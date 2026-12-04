// /chat：接 Agent，边跑边用 SSE 推 thinking/text/tool；视频会话缺音频时发 need_audio 让扩展上传。
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { and, eq } from "drizzle-orm";
import { db } from "../db/index.ts";
import { conversations, messages, videos } from "../db/schema.ts";
import { requireAuth } from "../middleware/auth.ts";
import { createAgent } from "../agent.ts";
import { traceRun } from "../tracing.ts";
import { tools as baseTools, createChatTools } from "../tools.ts";
import { ensureVideoAudio } from "../analysis.ts";
import { normalizeHistory } from "../history.ts";

const chatBody = z.object({ conversationId: z.string().uuid(), text: z.string().min(1) });

// 视频会话的 system prompt（完全静态：不含视频标题/摘要等变量，便于前缀缓存命中）。
// 动态信息（标题/UP主/简介等）由 get_video_info 工具按需提供。
const VIDEO_SYSTEM_PROMPT = [
  "你是视频理解助手，帮用户理解 B 站视频并回答问题。",
  "",
  "可用工具：",
  "- transcribe：获取逐字稿（每句带 id、时间戳、说话人编号 speakerId）。回答任何涉及视频内容的问题前，必须先调用它，不要凭空回答。",
  "- get_video_info：获取视频标题、UP 主（名称/简介/认证）、视频简介、时长等背景信息。需要这些背景时调用。",
  "- web_search：需要外部最新信息或不确定的事实时联网搜索。",
  "",
  "",
  "回答规则：",
  "- 基于视频内容回答时，在相关观点句末用 [[cue:句子id]] 标注依据（用逐字稿里真实存在的 id，不要编造）。",
  "- 逐字稿没提到的，就说不确定或没提到。",
  "- 个性化总结只在当前对话中回答，不修改共享资料。",
  "- 最后用自然、简洁的中文回答，可用 Markdown 排版。",
].join("\n");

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

    // 视频会话用静态 system prompt（不含标题/摘要，便于前缀缓存；动态信息走 get_video_info 工具）
    const systemPrompt = conv.videoId ? VIDEO_SYSTEM_PROMPT : undefined;

    // 读历史
    const historyRows = await db.select().from(messages)
      .where(eq(messages.conversationId, conversationId))
      .orderBy(messages.seq);
    // 重排/修复历史，保证 toolResult 紧跟在对应 tool_calls 之后（否则接口 400）
    const history = normalizeHistory(historyRows);

    // 接管响应，开始 SSE（send 要先定义：视频工具会用它发 need_audio）
    reply.hijack();
    reply.raw.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache",
      Connection: "keep-alive",
    });
    const send = (payload: unknown) => reply.raw.write(`data: ${JSON.stringify(payload)}\n\n`);

    // 视频工具：缺音频时发 need_audio 让扩展上传；采帧时发 capture_faces 让扩展截帧检测
    let agentTools: any[] | undefined;
    if (conv.videoId) {
      const videoId = conv.videoId;
      const [videoRow] = await db.select({ sourceKey: videos.sourceKey }).from(videos).where(eq(videos.id, videoId)).limit(1);
      const videoKey = videoRow?.sourceKey;

      const ensureAudio = () => ensureVideoAudio(videoId, videoKey!, send);
      agentTools = [...baseTools, ...createChatTools(videoId, ensureAudio)];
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
      await traceRun("chat.turn", text, { sessionId: conversationId, videoId: conv.videoId, userId: req.userId, metadata: { route: "chat" } }, async () => {
      await agent.prompt(text);
      if (agent.state.errorMessage) throw new Error(agent.state.errorMessage);
      // 历史只记逐字稿引用，不重复保存全文。
      const newMessages = agent.state.messages.slice(1 + history.length) as any[];
      const toStore = newMessages.map((m) => {
        if (m.role !== "toolResult") return m;
        if (m.toolName === "transcribe") return { ...m, content: [{ type: "text", text: "[逐字稿已获取，正文见 transcripts 表]" }] };
        return m;
      }).filter((m) => !(m.role === "assistant" && Array.isArray(m.content) && m.content.length === 0));
      // 空 assistant（通常是请求报错）不落库，避免污染历史
      await db.transaction(async (tx) => {
        if (toStore.length) await tx.insert(messages).values(toStore.map((m) => ({ conversationId, role: m.role, content: m })));
        await tx.update(conversations).set({ updatedAt: new Date() }).where(eq(conversations.id, conversationId));
      });
      return agent.state.messages.at(-1)?.content;
      });
      send({ type: "done" });
    } catch (err: any) {
      send({ type: "error", message: String(err?.message ?? err) });
    } finally {
      unsubscribe();
      reply.raw.end();
    }
  });
}
