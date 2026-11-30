// /chat：接 Agent，边跑边用 SSE 推 thinking/text/tool；视频会话缺音频时发 need_audio 让扩展上传。
import type { FastifyInstance } from "fastify";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { and, eq } from "drizzle-orm";
import { db } from "../db/index.ts";
import { conversations, messages, videos, transcripts, files } from "../db/schema.ts";
import { requireAuth } from "../middleware/auth.ts";
import { createAgent } from "../agent.ts";
import { tools as baseTools, createVideoTools } from "../tools.ts";
import { waitForAudio } from "../audio-broker.ts";
import { waitForFaces } from "../face-broker.ts";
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
  "- update_speaker：更新某位说话人的姓名/角色标签，或为其指定头像。",
  "- inspect_faces：截取某个时间区间的画面并检测人脸，返回带编号框的候选头像。",
  "- update_summary：保存 100~200 字中文摘要。",
  "- web_search：需要外部最新信息或不确定的事实时联网搜索。",
  "",
  "说话人与头像：",
  "1. 先 transcribe，依据自我介绍、称呼和对话关系，推断每个 speakerId 是谁。",
  "2. 有把握时用 update_speaker 写标签：能确定姓名就写姓名，只确定身份就写角色；不确定就保持默认，不要瞎猜。",
  "3. 需要给某位说话人配头像时，请围绕“TA 正在发言的那句/那几句”的时间段调用 inspect_faces（尽量贴近发言、区间尽量短），并可在 TA 发言的不同位置多调用几次，把多次截取的画面综合起来判断：",
  "   - 画面里的人不一定就是正在说话的人：可能是画外音、反打/反应镜头，也可能多人同框。请结合说话人轮次、发言的先后顺序、人物在画面中的位置、以及多次截取里是否始终是同一张脸等因素，自己判断这个候选是不是这位说话人。",
  "   - 判断有把握时，用 update_speaker 绑定候选编号（c1、c2…）；只能用已展示的候选编号，且同一个候选不能分给两位说话人。",
  "   - 实在拿不准就不要绑定（宁可留空）。",
  "4. 标签和头像都是推断，宁可留空也不要编造。",
  "",
  "回答规则：",
  "- 基于视频内容回答时，在相关观点句末用 [[cue:句子id]] 标注依据（用逐字稿里真实存在的 id，不要编造）。",
  "- 逐字稿没提到的，就说不确定或没提到。",
  "- 理解内容后，调用 update_summary 保存一段 100~200 字中文摘要。",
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

      const ensureAudio = async () => {
        const [t] = await db.select({ id: transcripts.id }).from(transcripts).where(eq(transcripts.videoId, videoId)).limit(1);
        if (t) return; // 已有逐字稿，无需音频
        const [a] = await db.select({ id: files.id }).from(files)
          .where(and(eq(files.videoId, videoId), eq(files.kind, "audio"))).limit(1);
        if (a) return; // 已有音频
        // single-flight：只有第一个请求会发 need_audio；其余共享同一等待；超时放宽到 5 分钟（够长视频上传）
        const ok = await waitForAudio(videoId, () => send({ type: "need_audio", videoId, videoKey }), 300_000);
        if (!ok) throw new Error("未获取到音频（可能页面已切走、上传超时或抓取失败）");
      };

      // 请扩展在区间内截帧+检测人脸，等它 POST /videos/:id/faces 回传
      const inspectFaces = async ({ startMs, endMs }: { startMs: number; endMs: number }) => {
        const requestId = randomUUID();
        return waitForFaces(
          requestId,
          () => send({ type: "capture_faces", requestId, videoId, videoKey, startMs, endMs }),
          30_000,
        );
      };

      agentTools = [...baseTools, ...createVideoTools(videoId, { ensureAudio, inspectFaces })];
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

      // 落库新增消息：transcribe 的完整逐字稿、inspect_faces 的图片都不进历史（省空间）
      const newMessages = agent.state.messages.slice(1 + history.length) as any[];
      const toStore = newMessages.map((m) => {
        if (m.role !== "toolResult") return m;
        if (m.toolName === "transcribe") return { ...m, content: [{ type: "text", text: "[逐字稿已获取，正文见 transcripts 表]" }] };
        if (Array.isArray(m.content) && m.content.some((b: any) => b.type === "image")) {
          return { ...m, content: m.content.filter((b: any) => b.type === "text") };
        }
        return m;
      }).filter((m) => !(m.role === "assistant" && Array.isArray(m.content) && m.content.length === 0));
      // 空 assistant（通常是请求报错）不落库，避免污染历史
      if (toStore.length) {
        await db.insert(messages).values(toStore.map((m) => ({ conversationId, role: m.role, content: m })));
      }
      await db.update(conversations).set({ updatedAt: new Date() }).where(eq(conversations.id, conversationId));

      reply.raw.end();
    }
  });
}
