// 视频路由：提交（建/复用）、查询状态与逐字稿、取文件。
// 视频资料按 BV:CID 共享，聊天按用户隔离。
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { and, eq } from "drizzle-orm";
import { createReadStream } from "node:fs";
import { join } from "node:path";
import { db } from "../db/index.ts";
import { videos, transcripts, files, conversations } from "../db/schema.ts";
import { requireAuth } from "../middleware/auth.ts";
import { config } from "../config.ts";
import { connectMedia } from "../media/requests.ts";
import { publicVideo, videoContext } from "../video/public.ts";
import { accessibleVideo, denied, ensureConversation } from "../video/access.ts";
import { translateTranscript } from "../translate.ts";
import { traceRun } from "../tracing.ts";
import { analyzeVideo, analysisStatus } from "../analysis/pipeline.ts";

// 同一视频只翻译一次，等译文写入数据库后再释放任务。
const translating = new Map<string, Promise<Record<string, string>>>();

// 对外只暴露需要的字段
function pickVideo(v: typeof videos.$inferSelect) {
  const { id, sourceKey, title, status, summary, summaryFocus, highlights, chapters, error } = v;
  const duration = (v.context as { duration?: number } | null)?.duration;
  return { id, sourceKey, title, status, summary, summaryFocus, highlights, chapters, error,
    durationMs: duration ? duration * 1000 : undefined };
}

export async function videosRoutes(app: FastifyInstance) {
  // 旧视频也要确认公开性。媒体回调由独立路由核对一次性请求。
  app.addHook("preHandler", requireAuth);
  app.addHook("preHandler", async (req, reply) => {
    const { id } = req.params as { id?: string };
    if (!id) return;
    if (!z.uuid().safeParse(id).success) return reply.code(404).send();
    if (!await accessibleVideo(id, req.userId!)) return reply.code(403).send(denied);
  });

  app.post("/videos", async (req, reply) => {
    const body = z.object({ context: z.object({ key: z.string().regex(/^BV[\w]{10}:\d+$/) }),
      guest: z.object({ view: z.unknown(), play: z.unknown() }).optional() }).safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: { message: "需要 context.key（BV:CID）" } });
    const { context: { key }, guest } = body.data;
    const userId = req.userId!;
    const verified = await publicVideo(key);
    if (!verified) return reply.code(403).send(denied);
    if (verified === "unavailable" && !guest) {
      const [existing] = await db.select({ video: videos }).from(videos).innerJoin(conversations, eq(videos.id, conversations.videoId))
        .where(and(eq(videos.sourceKey, key), eq(conversations.userId, userId)));
      if (existing) return { video: pickVideo(existing.video) };
      return reply.code(503).send({ error: { code: "guest_check_required", message: "请更新扩展，在浏览器确认游客播放权限" } });
    }
    const context = verified === "unavailable" ? videoContext(key, guest?.view, guest?.play) : verified;
    if (!context) return reply.code(403).send(denied);
    // 并发提交只创建一份资料，后续浏览器提交不能覆盖已有内容。
    const [created] = await db.insert(videos).values({
      sourceKey: key, sourceUrl: context.url, title: context.title, context, status: "awaiting_audio",
    }).onConflictDoNothing({ target: videos.sourceKey }).returning();
    const saved = created ?? (await db.select().from(videos).where(eq(videos.sourceKey, key)))[0];
    // 游客核验只为当前账号建立会话，不写入全局公开性缓存。
    if (verified === "unavailable") await ensureConversation(userId, saved);
    return reply.code(created ? 202 : 200).send({ video: pickVideo(saved) });
  });

  // 分析流只对扩展发媒体请求，不转发 Agent 的对话或工具轨迹。
  app.post("/videos/:id/analyze", async (req, reply) => {
    const { id } = req.params as { id: string };
    if (req.body != null) return reply.code(400).send({ error: { message: "分析只接受视频标识" } });
    const [video] = await db.select().from(videos).where(eq(videos.id, id));
    if (!video) return reply.code(404).send();
    if (reply.raw.destroyed) return;
    reply.hijack();
    reply.raw.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache", "X-Accel-Buffering": "no" });
    reply.raw.flushHeaders();
    const send = (event: unknown) => { if (!reply.raw.destroyed) reply.raw.write(`data: ${JSON.stringify(event)}\n\n`); };
    const disconnect = connectMedia({ userId: req.userId!, videoId: id, videoKey: video.sourceKey, send, analysis: true });
    reply.raw.once("close", disconnect);
    try {
      await analyzeVideo(id, video.sourceKey);
      send({ type: "done" });
    } catch (err) {
      req.log.error(err, "视频分析失败");
      send({ type: "error", message: "视频分析失败，请重试" });
    } finally { reply.raw.end(); }
  });

  // 逐字稿可用和分析完成是两个不同的时点。
  app.get("/videos/:id", async (req, reply) => {
    const { id } = req.params as { id: string };
    const [video] = await db.select().from(videos).where(eq(videos.id, id)).limit(1);
    if (!video) return reply.code(404).send({ error: { code: "not_found", message: "视频不存在" } });
    const [t] = await db.select({ id: transcripts.id }).from(transcripts).where(eq(transcripts.videoId, id)).limit(1);
    return { video: { ...pickVideo(video), hasTranscript: Boolean(t), analysisStatus: analysisStatus(id, video.summary) } };
  });

  // 逐字稿（含说话人标签与头像文件映射）
  app.get("/videos/:id/transcript", async (req, reply) => {
    const { id } = req.params as { id: string };
    const [t] = await db.select().from(transcripts).where(eq(transcripts.videoId, id)).limit(1);
    if (!t) return reply.code(409).send({ error: { code: "not_ready", message: "逐字稿尚未生成" } });

    const avatarRows = await db.select().from(files).where(and(eq(files.videoId, id), eq(files.kind, "avatar")));
    const avatars: Record<string, string> = {};
    for (const f of avatarRows) if (f.label) avatars[f.label] = f.id;

    return { transcript: { cues: t.cues, fullText: t.fullText, language: t.language, speakers: (t.speakers ?? {}) as any, translations: (t.translations ?? {}) as any, avatars } };
  });

  // 翻译逐字稿为简体中文（固定管线；有缓存直接返回，全部翻译后落库）
  app.post("/videos/:id/translate", async (req, reply) => {
    const { id } = req.params as { id: string };
    const [t] = await db.select().from(transcripts).where(eq(transcripts.videoId, id)).limit(1);
    if (!t) return reply.code(409).send({ error: { code: "not_ready", message: "逐字稿尚未生成" } });

    const current = (t.translations ?? {}) as Record<string, Record<string, string>>;
    if (current["zh-CN"]) return { translations: current["zh-CN"], cached: true };

    let task = translating.get(id);
    if (!task) {
      const cues = (t.cues as Array<{ id: string; text: string }>).map(({ id, text }) => ({ id, text }));
      task = traceRun("video.translate", { cueCount: cues.length }, { videoId: id, userId: req.userId }, async () => {
        const zh = await translateTranscript(cues);
        await db.update(transcripts).set({ translations: { ...current, "zh-CN": zh } }).where(eq(transcripts.id, t.id));
        return zh;
      }).finally(() => translating.delete(id));
      translating.set(id, task);
    }
    return { translations: await task, cached: false };
  });

  // 只对外展示头像，原始音频是转写过程的临时文件。
  app.get("/videos/:id/files/:fileId", async (req, reply) => {
    const { id, fileId } = req.params as { id: string; fileId: string };
    if (!z.string().uuid().safeParse(id).success || !z.string().uuid().safeParse(fileId).success) {
      return reply.code(404).send({ error: { code: "not_found", message: "文件不存在" } });
    }
    const [f] = await db.select().from(files).where(and(eq(files.id, fileId), eq(files.videoId, id), eq(files.kind, "avatar"))).limit(1);
    if (!f) return reply.code(404).send({ error: { code: "not_found", message: "文件不存在" } });
    return reply.type("image/jpeg").send(createReadStream(join(config.dataDir, f.path)));
  });
}
