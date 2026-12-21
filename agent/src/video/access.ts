import { and, eq } from "drizzle-orm";
import { db } from "../db/index.ts";
import { conversations, videos } from "../db/schema.ts";
import { publicVideo } from "./public.ts";

export const denied = { error: { message: "视频不可用，或当前账号无权读取这份资料" } };

// 共享资料核验中断时只允许已有会话继续阅读，不能凭一个视频 ID 加入。
export async function accessibleVideo(id: string, userId: string) {
  const [video] = await db.select({ id: videos.id, key: videos.sourceKey, title: videos.title })
    .from(videos).where(eq(videos.id, id));
  if (!video) return;
  const verified = await publicVideo(video.key);
  if (verified !== "unavailable") return verified ? video : undefined;
  const [existing] = await db.select({ id: conversations.id }).from(conversations)
    .where(and(eq(conversations.videoId, id), eq(conversations.userId, userId)));
  return existing ? video : undefined;
}

// 浏览器游客核验和普通会话入口复用同一条用户记录，不覆盖原会话标题和消息。
export async function ensureConversation(userId: string, video: { id: string; title: string | null }, title?: string) {
  const [created] = await db.insert(conversations).values({
    userId, videoId: video.id, title: title || video.title?.slice(0, 16) || "视频会话",
  }).onConflictDoNothing({ target: [conversations.userId, conversations.videoId] }).returning({ id: conversations.id });
  return Boolean(created);
}
