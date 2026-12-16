// 会话路由：新建 / 列表 / 详情（+历史消息）。全部按当前用户隔离。
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { and, desc, eq, sql } from "drizzle-orm";
import { db } from "../db/index.ts";
import { conversations, messages, videos } from "../db/schema.ts";
import { requireAuth } from "../middleware/auth.ts";
import { accessibleVideo, denied, ensureConversation } from "../video/access.ts";

const createBody = z.object({
  title: z.string().optional(),
  videoId: z.string().uuid(),
});

export async function conversationsRoutes(app: FastifyInstance) {
  // 新建视频会话：同一用户、同一视频只保留一个会话
  app.post("/conversations", { preHandler: requireAuth }, async (req, reply) => {
    const parsed = createBody.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: { code: "invalid_body", message: "参数不合法" } });

    const video = await accessibleVideo(parsed.data.videoId, req.userId!);
    if (!video) return reply.code(403).send(denied);

    // 让数据库裁决并发创建，冲突时读取胜出的那一条。
    const created = await ensureConversation(req.userId!, video, parsed.data.title);
    const [conversation] = await db.select(fields).from(conversations)
      .innerJoin(videos, eq(conversations.videoId, videos.id))
      .where(and(eq(conversations.userId, req.userId!), eq(conversations.videoId, video.id)));
    return reply.code(created ? 201 : 200).send({ conversation, created });
  });

  // 会话列表（仅本人的视频会话，按更新时间倒序）
  app.get("/conversations", { preHandler: requireAuth }, async (req) => {
    const rows = await db.select(fields).from(conversations)
      .innerJoin(videos, eq(conversations.videoId, videos.id))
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
      .orderBy(messages.seq);

    return { conversation: conv, messages: msgs };
  });

  // 删除会话（messages 靠外键级联删除，共享视频资料保留）
  app.delete("/conversations/:id", { preHandler: requireAuth }, async (req, reply) => {
    const { id } = req.params as { id: string };
    if (!z.string().uuid().safeParse(id).success) {
      return reply.code(404).send({ error: { code: "not_found", message: "会话不存在" } });
    }
    const [conv] = await db.delete(conversations)
      .where(and(eq(conversations.id, id), eq(conversations.userId, req.userId!)))
      .returning({ id: conversations.id });
    if (!conv) return reply.code(404).send({ error: { code: "not_found", message: "会话不存在" } });

    return reply.send({ ok: true });
  });
}

// 会话返回给前端时带上视频信息，恢复时不必再查一次视频
const fields = {
  id: conversations.id,
  videoId: conversations.videoId,
  title: conversations.title,
  createdAt: conversations.createdAt,
  updatedAt: conversations.updatedAt,
  videoKey: videos.sourceKey,
  videoPart: sql<string>`${videos.context}->>'part'`,
  videoTitle: videos.title,
};
