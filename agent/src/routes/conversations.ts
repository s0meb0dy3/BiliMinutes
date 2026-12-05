// 会话路由：新建 / 列表 / 详情（+历史消息）。全部按当前用户隔离。
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { and, desc, eq, isNotNull } from "drizzle-orm";
import { db } from "../db/index.ts";
import { conversations, messages, videos } from "../db/schema.ts";
import { requireAuth } from "../middleware/auth.ts";

const createBody = z.object({
  title: z.string().optional(),
  videoId: z.string().uuid(),
});

export async function conversationsRoutes(app: FastifyInstance) {
  // 新建视频会话：同一用户、同一视频只保留一个会话
  app.post("/conversations", { preHandler: requireAuth }, async (req, reply) => {
    const parsed = createBody.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: { code: "invalid_body", message: "参数不合法" } });

    const [video] = await db.select({ id: videos.id, title: videos.title })
      .from(videos)
      .where(eq(videos.id, parsed.data.videoId))
      .limit(1);
    if (!video) return reply.code(404).send({ error: { code: "not_found", message: "视频不存在" } });

    const [existing] = await db.select({ id: conversations.id })
      .from(conversations)
      .where(and(
        eq(conversations.userId, req.userId!),
        eq(conversations.videoId, video.id),
      ))
      .orderBy(desc(conversations.updatedAt))
      .limit(1);
    if (existing) {
      return reply.send({ conversation: await conversationWithVideo(existing.id), created: false });
    }

    const [conv] = await db.insert(conversations).values({
      userId: req.userId!,
      title: parsed.data.title || video.title?.slice(0, 16) || "视频会话",
      videoId: video.id,
    }).returning();

    return reply.code(201).send({
      conversation: await conversationWithVideo(conv.id),
      created: true,
    });
  });

  // 会话列表（仅本人的视频会话，按更新时间倒序）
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
      .where(and(
        eq(conversations.userId, req.userId!),
        isNotNull(conversations.videoId),
      ))
      .orderBy(desc(conversations.updatedAt));
    // 历史数据可能对同一视频有多个会话，只展示最近一条；原数据保留
    const seenVideos = new Set<string>();
    const deduped = rows.filter((row) => {
      if (!row.videoId || seenVideos.has(row.videoId)) return false;
      seenVideos.add(row.videoId);
      return true;
    });
    return { conversations: deduped };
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
    const [conv] = await db.select({ id: conversations.id, videoId: conversations.videoId }).from(conversations)
      .where(and(eq(conversations.id, id), eq(conversations.userId, req.userId!)))
      .limit(1);
    if (!conv) return reply.code(404).send({ error: { code: "not_found", message: "会话不存在" } });

    // 删除视频会话时一并清理该视频的历史重复会话
    await db.delete(conversations).where(conv.videoId
      ? and(eq(conversations.userId, req.userId!), eq(conversations.videoId, conv.videoId))
      : eq(conversations.id, id));
    return reply.send({ ok: true });
  });
}

// 会话返回给前端时带上视频信息，恢复时不必再查一次视频
async function conversationWithVideo(id: string) {
  const [row] = await db.select({
    id: conversations.id,
    videoId: conversations.videoId,
    title: conversations.title,
    createdAt: conversations.createdAt,
    updatedAt: conversations.updatedAt,
    videoKey: videos.sourceKey,
    videoTitle: videos.title,
  }).from(conversations)
    .leftJoin(videos, eq(conversations.videoId, videos.id))
    .where(eq(conversations.id, id))
    .limit(1);
  return row;
}
