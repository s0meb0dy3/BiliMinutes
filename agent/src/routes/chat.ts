// /chat：接 Agent，边跑边用 SSE 推 thinking/text/tool，结束后把新消息落库。
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { and, eq } from "drizzle-orm";
import { db } from "../db/index.ts";
import { conversations, messages, videos } from "../db/schema.ts";
import { requireAuth } from "../middleware/auth.ts";
import { createAgent } from "../agent.ts";
import { tools as baseTools, createVideoTools } from "../tools.ts";

const chatBody = z.object({ conversationId: z.string().uuid(), text: z.string().min(1) });

// 视频会话的系统提示词：带视频标题/摘要，并要求先取逐字稿再回答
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

    // 视频会话：加载视频信息，带上 transcribe 工具 + 视频提示词
    let systemPrompt: string | undefined;
    let agentTools: any[] | undefined;
    if (conv.videoId) {
      const [video] = await db.select().from(videos).where(eq(videos.id, conv.videoId)).limit(1);
      systemPrompt = videoSystemPrompt(video?.title ?? "", video?.summary ?? "");
      agentTools = [...baseTools, ...createVideoTools(conv.videoId)];
    }

    // 读历史（每条 content 存的是一条完整消息对象）
    const historyRows = await db.select().from(messages)
      .where(eq(messages.conversationId, conversationId))
      .orderBy(messages.createdAt);
    const history = historyRows.map((r) => r.content as any);

    // 建 Agent，带上历史
    const agent = createAgent(history, { systemPrompt, tools: agentTools });

    // 接管原始响应，开始 SSE
    reply.hijack();
    reply.raw.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache",
      Connection: "keep-alive",
    });
    const send = (payload: unknown) => reply.raw.write(`data: ${JSON.stringify(payload)}\n\n`);

    // 订阅 Agent 事件 → SSE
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
          // transcribe 的完整逐字稿只给模型，不往 SSE 推整段（否则前端收到几万字）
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

      // 落库新增消息：state.messages = [system, ...history, ...new]
      // transcribe 的完整逐字稿不进消息历史（体积大），只存简短标记；下轮需要再调（缓存命中）。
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
