// /chat：接 Agent，边跑边用 SSE 推 thinking/text/tool；视频会话缺音频时发 need_audio 让扩展上传。
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { and, eq } from "drizzle-orm";
import { db } from "../db/index.ts";
import { conversations, messages, videos, transcripts, files } from "../db/schema.ts";
import { requireAuth } from "../middleware/auth.ts";
import { createAgent } from "../agent.ts";
import { tools as baseTools, createVideoTools } from "../tools.ts";
import { waitForAudio } from "../audio-broker.ts";

const chatBody = z.object({ conversationId: z.string().uuid(), text: z.string().min(1) });

function videoSystemPrompt(title: string, summary: string): string {
  return [
    "你是视频理解助手，回答关于这个 B 站视频的问题。",
    `视频标题：《${title || "未知"}》。`,
    summary ? `已有摘要（可能不完整）：${summary}` : "",
    "规则：",
    "1) 回答任何涉及视频内容的问题前，必须先调用 transcribe 获取逐字稿，不要凭空回答。",
    "2) 引用视频里的观点时，在句末用 [[cue:句子id]] 标注依据（用逐字稿里的真实 id）。",
    "3) 逐字稿没提到的，就说不确定或没提到。",
    "4) 理解视频内容后，调用 update_summary 保存一段 100~200 字的中文摘要。",
  ].filter(Boolean).join("\n");
}

export async function chatRoutes(app: FastifyInstance) {
  app.post("/chat", { preHandler: requireAuth }, async (req, reply) => {
    const parsed = chatBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: { code: "invalid_body", message: "需要 conversationId 和 text" } });
    const { conversationId, text } = parsed.data;

    // 校验会话属于当前用户
    const [conv] = await db.select().from(conversations)
      .where(and(eq(conversations.id, conversationId), eq(conversations.userId, req.userId!)))
      .limit(1);
    if (!conv) return reply.code(404).send({ error: { code: "not_found", message: "会话不存在" } });

    // 视频信息（会话若绑定了视频）
    let systemPrompt: string | undefined;
    if (conv.videoId) {
      const [video] = await db.select().from(videos).where(eq(videos.id, conv.videoId)).limit(1);
      systemPrompt = videoSystemPrompt(video?.title ?? "", video?.summary ?? "");
    }

    // 读历史
    const historyRows = await db.select().from(messages)
      .where(eq(messages.conversationId, conversationId))
      .orderBy(messages.createdAt);
    const history = historyRows.map((r) => r.content as any);

    // 接管响应，开始 SSE（send 要先定义：视频工具会用它发 need_audio）
    reply.hijack();
    reply.raw.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache",
      Connection: "keep-alive",
    });
    const send = (payload: unknown) => reply.raw.write(`data: ${JSON.stringify(payload)}\n\n`);

    // 视频工具：缺音频时发 need_audio 让扩展上传，并挂起等待
    let agentTools: any[] | undefined;
    if (conv.videoId) {
      const videoId = conv.videoId;
      const ensureAudio = async () => {
        const [t] = await db.select({ id: transcripts.id }).from(transcripts).where(eq(transcripts.videoId, videoId)).limit(1);
        if (t) return; // 已有逐字稿，无需音频
        const [a] = await db.select({ id: files.id }).from(files)
          .where(and(eq(files.videoId, videoId), eq(files.kind, "audio"))).limit(1);
        if (a) return; // 已有音频
        const [video] = await db.select({ sourceKey: videos.sourceKey }).from(videos).where(eq(videos.id, videoId)).limit(1);
        // single-flight：只有第一个请求会发 need_audio；其余共享同一等待；超时放宽到 5 分钟（够长视频上传）
        const ok = await waitForAudio(videoId, () => send({ type: "need_audio", videoId, videoKey: video?.sourceKey }), 300_000);
        if (!ok) throw new Error("未获取到音频（可能页面已切走、上传超时或抓取失败）");
      };
      agentTools = [...baseTools, ...createVideoTools(videoId, { ensureAudio })];
    }

    const agent = createAgent(history, { systemPrompt, tools: agentTools });

    const unsubscribe = agent.subscribe((event) => {
      switch (event.type) {
        case "message_update": {
          const part = event.assistantMessageEvent;
          if (part.type === "thinking_delta") send({ type: "thinking", text: part.delta });
          else if (part.type === "text_delta") send({ type: "text", text: part.delta });
          break;
        }
        case "tool_execution_start":
          send({ type: "tool", toolCallId: event.toolCallId, toolName: event.toolName, args: event.args });
          break;
        case "tool_execution_end": {
          let result: string;
          if (event.toolName === "transcribe") {
            const d: any = event.result?.details ?? {};
            result = d.cached ? `已获取逐字稿（缓存，${d.cueCount ?? 0} 句）` : `已转写 ${d.cueCount ?? 0} 句`;
          } else {
            result = (event.result?.content ?? [])
              .filter((b: any) => b.type === "text")
              .map((b: any) => b.text)
              .join("");
          }
          send({ type: "tool_end", toolCallId: event.toolCallId, toolName: event.toolName, isError: event.isError, durationMs: event.durationMs, result });
          break;
        }
      }
    });

    try {
      await agent.prompt(text);
      send({ type: "done" });
    } catch (err: any) {
      send({ type: "error", message: String(err?.message ?? err) });
    } finally {
      unsubscribe();

      // 落库新增消息；transcribe 的完整逐字稿不进历史，只存标记
      const newMessages = agent.state.messages.slice(1 + history.length) as any[];
      const toStore = newMessages.map((m) =>
        m.role === "toolResult" && m.toolName === "transcribe"
          ? { ...m, content: [{ type: "text", text: "[逐字稿已获取，正文见 transcripts 表]" }] }
          : m,
      );
      if (toStore.length) {
        await db.insert(messages).values(toStore.map((m) => ({ conversationId, role: m.role, content: m })));
      }
      await db.update(conversations).set({ updatedAt: new Date() }).where(eq(conversations.id, conversationId));

      reply.raw.end();
    }
  });
}
