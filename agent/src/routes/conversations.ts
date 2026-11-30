// 会话路由：新建 / 列表 / 详情（+历史消息）。全部按当前用户隔离。
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { and, desc, eq } from "drizzle-orm";
import { db } from "../db/index.ts";
import { conversations, messages, videos } from "../db/schema.ts";
import { requireAuth } from "../middleware/auth.ts";

const createBody = z.object({
  title: z.string().optional(),
  videoId: z.string().uuid().optional(), // 关联视频；不传 = 纯聊天
});

export async function conversationsRoutes(app: FastifyInstance) {
  // 新建会话
  app.post("/conversations", { preHandler: requireAuth }, async (req, reply) => {
    const parsed = createBody.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: { code: "invalid_body", message: "参数不合法" } });

    const [conv] = await db.insert(conversations).values({
      userId: req.userId!,
      title: parsed.data.title,
      videoId: parsed.data.videoId,
    }).returning();

    return reply.code(201).send({ conversation: conv });
  });

  // 会话列表（仅本人，按更新时间倒序）；带视频 key/标题，方便前端按“当前页面视频”匹配
  app.get("/conversations", { preHandler: requireAuth }, async (req) => {
    const rows = await db.select({
      id: conversations.id,
      videoId: conversations.videoId,
      title: conversations.title,
      createdAt: conversations.createdAt,
      updatedAt: conversations.updatedAt,
      videoKey: videos.sourceKey,
      videoTitle: videos.title,
    }).from(conversations)
      .leftJoin(videos, eq(conversations.videoId, videos.id))
      .where(eq(conversations.userId, req.userId!))
      .orderBy(desc(conversations.updatedAt));
    return { conversations: rows };
  });

  // 会话详情 + 历史消息（校验归属）
  app.get("/conversations/:id", { preHandler: requireAuth }, async (req, reply) => {
    const { id } = req.params as { id: string };
    if (!z.string().uuid().safeParse(id).success) {
      return reply.code(404).send({ error: { code: "not_found", message: "会话不存在" } });
    }

    const [conv] = await db.select().from(conversations)
      .where(and(eq(conversations.id, id), eq(conversations.userId, req.userId!)))
      .limit(1);
    if (!conv) return reply.code(404).send({ error: { code: "not_found", message: "会话不存在" } });

    const msgs = await db.select().from(messages)
      .where(eq(messages.conversationId, id))
      .orderBy(messages.createdAt);

    return { conversation: conv, messages: msgs };
  });

  // 删除会话（校验归属；messages/transcripts/files 靠外键级联删除）
  app.delete("/conversations/:id", { preHandler: requireAuth }, async (req, reply) => {
    const { id } = req.params as { id: string };
    if (!z.string().uuid().safeParse(id).success) {
      return reply.code(404).send({ error: { code: "not_found", message: "会话不存在" } });
    }
    const [conv] = await db.select({ id: conversations.id }).from(conversations)
      .where(and(eq(conversations.id, id), eq(conversations.userId, req.userId!)))
      .limit(1);
    if (!conv) return reply.code(404).send({ error: { code: "not_found", message: "会话不存在" } });

    await db.delete(conversations).where(eq(conversations.id, id));
    return reply.send({ ok: true });
  });
}
