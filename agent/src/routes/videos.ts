// 视频路由：提交（建/复用）、上传音频、查询状态与逐字稿、取文件。
// 视频分析全局共享（按 source_key 去重）；本文件只做 HTTP/存储，不跑转写/Agent。
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { and, eq } from "drizzle-orm";
import { createWriteStream, createReadStream } from "node:fs";
import { mkdir, stat, unlink } from "node:fs/promises";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import { db } from "../db/index.ts";
import { videos, transcripts, files } from "../db/schema.ts";
import { requireAuth } from "../middleware/auth.ts";
import { config } from "../config.ts";
import { resolveAudio, rejectAudio } from "../audio-broker.ts";
import { resolveFaces } from "../face-broker.ts";
import { translateTranscript } from "../translate.ts";
import { analyzeVideo, analysisStatus } from "../analysis.ts";

const createBody = z.object({
  sourceUrl: z.string().optional(),
  context: z.record(z.string(), z.any()).optional(),
});

// 视频唯一标识：优先 context.key，否则从 M 站链接解析 bvid（单 P 场景）
function sourceKeyOf(sourceUrl?: string, context?: Record<string, any>): string | null {
  if (typeof context?.key === "string" && context.key) return context.key;
  const m = (sourceUrl ?? "").match(/\/video\/(BV[\w]+)/);
  return m ? m[1] : null;
}

// 对外只暴露需要的字段
function pickVideo(v: typeof videos.$inferSelect) {
  return { id: v.id, sourceKey: v.sourceKey, title: v.title, status: v.status, summary: v.summary, error: v.error };
}

export async function videosRoutes(app: FastifyInstance) {
  // 提交视频：按 source_key 查，存在则复用，否则新建，等待扩展上传音频
  app.post("/videos", { preHandler: requireAuth }, async (req, reply) => {
    const parsed = createBody.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: { code: "invalid_body", message: "需要 context 或 sourceUrl" } });
    const { sourceUrl, context } = parsed.data;
    const sourceKey = sourceKeyOf(sourceUrl, context);
    if (!sourceKey) return reply.code(400).send({ error: { code: "invalid_body", message: "无法确定视频标识（需要 context.key 或 B 站链接）" } });

    const [existing] = await db.select().from(videos).where(eq(videos.sourceKey, sourceKey)).limit(1);
    if (existing) {
      // 老视频可能缺简介/UP 资料：本次带了更全字段就合并补写 context
      const extra = context ?? {};
      const hasNew = ["description", "ownerMid", "ownerBio", "ownerVerify", "duration", "partTitle"]
        .some((k) => extra[k] != null && extra[k] !== "");
      if (hasNew) {
        const merged = { ...((existing.context ?? {}) as Record<string, any>), ...extra };
        const [updated] = await db.update(videos).set({ context: merged as any }).where(eq(videos.id, existing.id)).returning();
        return reply.code(200).send({ video: pickVideo(updated) });
      }
      return reply.code(200).send({ video: pickVideo(existing) });
    }

    const [created] = await db.insert(videos).values({
      sourceKey,
      sourceUrl,
      context: (context ?? {}) as any,
      title: typeof context?.title === "string" ? context.title : null,
      status: "awaiting_audio",
    }).onConflictDoNothing({ target: videos.sourceKey }).returning();
    if (!created) {
      const [shared] = await db.select().from(videos).where(eq(videos.sourceKey, sourceKey));
      return reply.send({ video: pickVideo(shared) });
    }
    return reply.code(202).send({ video: pickVideo(created) });
  });

  // 上传音频：原始二进制（audio/mp4），流式写入 data/<videoId>/audio.m4a
  app.post("/videos/:id/audio", { preHandler: requireAuth, bodyLimit: 512 * 1024 * 1024 }, async (req, reply) => {
    const { id } = req.params as { id: string };
    if (!z.string().uuid().safeParse(id).success) return reply.code(404).send({ error: { code: "not_found", message: "视频不存在" } });
    const [video] = await db.select().from(videos).where(eq(videos.id, id)).limit(1);
    if (!video) return reply.code(404).send({ error: { code: "not_found", message: "视频不存在" } });

    const body = req.body as NodeJS.ReadableStream | undefined;
    if (!body || typeof (body as any).pipe !== "function") return reply.code(400).send({ error: { code: "invalid_body", message: "缺少音频数据（Content-Type: audio/mp4）" } });

    const relPath = join(id, "audio.m4a");
    const absPath = join(config.dataDir, relPath);
    await mkdir(join(config.dataDir, id), { recursive: true });
    await pipeline(body, createWriteStream(absPath));

    const { size } = await stat(absPath);
    if (!size) {
      await unlink(absPath).catch(() => {});
      return reply.code(400).send({ error: { code: "empty_audio", message: "音频为空" } });
    }

    // 同视频重复上传则替换旧音频记录
    await db.delete(files).where(and(eq(files.videoId, id), eq(files.kind, "audio")));
    await db.insert(files).values({ videoId: id, kind: "audio", path: relPath, size });
    await db.update(videos).set({ status: "audio_ready" }).where(eq(videos.id, id));

    resolveAudio(id); // 唤醒正在等音频的 transcribe 工具

    return reply.code(202).send({ received: true, size });
  });

  // 扩展告知“取音频失败/页面已切走”：让等待中的 transcribe 立即失败，别干等超时
  app.post("/videos/:id/audio/abort", { preHandler: requireAuth }, async (req, reply) => {
    const { id } = req.params as { id: string };
    if (!z.string().uuid().safeParse(id).success) return reply.code(404).send({ error: { code: "not_found", message: "视频不存在" } });
    rejectAudio(id);
    return reply.send({ ok: true });
  });

  // 分析流只对扩展发媒体请求，不转发 Agent 的对话或工具轨迹。
  app.post("/videos/:id/analyze", { preHandler: requireAuth }, async (req, reply) => {
    const { id } = req.params as { id: string };
    if (req.body != null) return reply.code(400).send({ error: { message: "分析只接受视频标识" } });
    if (!z.string().uuid().safeParse(id).success) return reply.code(404).send();
    const [video] = await db.select().from(videos).where(eq(videos.id, id));
    if (!video) return reply.code(404).send();
    reply.hijack();
    reply.raw.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache", "X-Accel-Buffering": "no" });
    reply.raw.flushHeaders();
    const send = (event: unknown) => { if (!reply.raw.destroyed) reply.raw.write(`data: ${JSON.stringify(event)}\n\n`); };
    try {
      await analyzeVideo(id, video.sourceKey, send);
      send({ type: "done" });
    } catch (err) {
      req.log.error(err, "视频分析失败");
      send({ type: "error", message: "视频分析失败，请重试" });
    } finally { reply.raw.end(); }
  });

  // 逐字稿可用和分析完成是两个不同的时点。
  app.get("/videos/:id", { preHandler: requireAuth }, async (req, reply) => {
    const { id } = req.params as { id: string };
    if (!z.string().uuid().safeParse(id).success) return reply.code(404).send({ error: { code: "not_found", message: "视频不存在" } });
    const [video] = await db.select().from(videos).where(eq(videos.id, id)).limit(1);
    if (!video) return reply.code(404).send({ error: { code: "not_found", message: "视频不存在" } });
    const [t] = await db.select({ id: transcripts.id }).from(transcripts).where(eq(transcripts.videoId, id)).limit(1);
    return { video: { ...pickVideo(video), hasTranscript: Boolean(t), analysisStatus: analysisStatus(id, video.summary) } };
  });

  // 逐字稿（含说话人标签与头像文件映射）
  app.get("/videos/:id/transcript", { preHandler: requireAuth }, async (req, reply) => {
    const { id } = req.params as { id: string };
    if (!z.string().uuid().safeParse(id).success) return reply.code(404).send({ error: { code: "not_found", message: "视频不存在" } });
    const [t] = await db.select().from(transcripts).where(eq(transcripts.videoId, id)).limit(1);
    if (!t) return reply.code(409).send({ error: { code: "not_ready", message: "逐字稿尚未生成" } });

    const avatarRows = await db.select().from(files).where(and(eq(files.videoId, id), eq(files.kind, "avatar")));
    const avatars: Record<string, string> = {};
    for (const f of avatarRows) if (f.label) avatars[f.label] = f.id;

    return { transcript: { cues: t.cues, fullText: t.fullText, language: t.language, speakers: (t.speakers ?? {}) as any, translations: (t.translations ?? {}) as any, avatars } };
  });

  // 翻译逐字稿为简体中文（固定管线；有缓存直接返回，全部翻译后落库）
  app.post("/videos/:id/translate", { preHandler: requireAuth }, async (req, reply) => {
    const { id } = req.params as { id: string };
    if (!z.string().uuid().safeParse(id).success) return reply.code(404).send({ error: { code: "not_found", message: "视频不存在" } });
    const [t] = await db.select().from(transcripts).where(eq(transcripts.videoId, id)).limit(1);
    if (!t) return reply.code(409).send({ error: { code: "not_ready", message: "逐字稿尚未生成" } });

    const current = (t.translations ?? {}) as Record<string, Record<string, string>>;
    if (current["zh-CN"]) return { translations: current["zh-CN"], cached: true };

    const cues = ((t.cues ?? []) as Array<{ id: string; text: string }>).map((c) => ({ id: c.id, text: c.text }));
    const zh = await translateTranscript(cues);
    await db.update(transcripts).set({ translations: { ...current, "zh-CN": zh } }).where(eq(transcripts.id, t.id));
    return { translations: zh, cached: false };
  });

  // 扩展回传采帧结果：按 requestId 唤醒正在等待的 inspect_faces
  app.post("/videos/:id/faces", { preHandler: requireAuth }, async (req, reply) => {
    const { id } = req.params as { id: string };
    if (!z.string().uuid().safeParse(id).success) return reply.code(404).send({ error: { code: "not_found", message: "视频不存在" } });
    const body = (req.body ?? {}) as { requestId?: string; frames?: unknown; error?: string };
    if (!body.requestId) return reply.code(400).send({ error: { code: "invalid_body", message: "缺少 requestId" } });
    if (body.error) {
      resolveFaces(body.requestId, { status: "unavailable", reason: body.error });
      return reply.send({ ok: true });
    }
    const frames = Array.isArray(body.frames) ? (body.frames as any[]) : [];
    resolveFaces(body.requestId, { status: "ok", frames });
    return reply.send({ ok: true });
  });

  // 取文件二进制（音频/头像）；按 video 校验，登录即可读该视频产物
  app.get("/videos/:id/files/:fileId", { preHandler: requireAuth }, async (req, reply) => {
    const { id, fileId } = req.params as { id: string; fileId: string };
    if (!z.string().uuid().safeParse(id).success || !z.string().uuid().safeParse(fileId).success) {
      return reply.code(404).send({ error: { code: "not_found", message: "文件不存在" } });
    }
    const [f] = await db.select().from(files).where(and(eq(files.id, fileId), eq(files.videoId, id))).limit(1);
    if (!f) return reply.code(404).send({ error: { code: "not_found", message: "文件不存在" } });
    const type = f.kind === "avatar" ? "image/jpeg" : f.kind === "audio" ? "audio/mp4" : "application/octet-stream";
    return reply.type(type).send(createReadStream(join(config.dataDir, f.path)));
  });
}
