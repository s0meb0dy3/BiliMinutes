// /chat：接 Agent，边跑边用 SSE 推 thinking/text/tool，结束后把新消息落库。
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { and, eq } from "drizzle-orm";
import { db } from "../db/index.ts";
import { conversations, messages } from "../db/schema.ts";
import { requireAuth } from "../middleware/auth.ts";
import { createAgent } from "../agent.ts";

const chatBody = z.object({ conversationId: z.string().uuid(), text: z.string().min(1) });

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

    // 读历史（每条 content 存的是一条完整消息对象）
    const historyRows = await db.select().from(messages)
      .where(eq(messages.conversationId, conversationId))
      .orderBy(messages.createdAt);
    const history = historyRows.map((r) => r.content as any);

    // 建 Agent，带上历史
    const agent = createAgent(history);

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
          const result = (event.result?.content ?? [])
            .filter((b: any) => b.type === "text")
            .map((b: any) => b.text)
            .join("");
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
      const newMessages = agent.state.messages.slice(1 + history.length) as any[];
      if (newMessages.length) {
        await db.insert(messages).values(newMessages.map((m) => ({ conversationId, role: m.role, content: m })));
      }
      await db.update(conversations).set({ updatedAt: new Date() }).where(eq(conversations.id, conversationId));

      reply.raw.end();
    }
  });
}
