import type { FastifyInstance } from "fastify";
import { createWriteStream } from "node:fs";
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "../db/index.ts";
import { files, videos } from "../db/schema.ts";
import { config } from "../config.ts";
import { requireAuth } from "../middleware/auth.ts";
import { claimRequest, claimUpload } from "./requests.ts";

const denied = { error: { message: "媒体请求无效或已结束" } };
const callback = z.object({ requestId: z.uuid(), error: z.string().optional(),
  frames: z.array(z.object({ timeMs: z.number(), image: z.string(),
    faces: z.array(z.object({ candidateId: z.string(), avatar: z.string() })) })).max(3).optional() });

export async function mediaRoutes(app: FastifyInstance) {
  app.post<{ Params: { id: string } }>("/videos/:id/audio", { preHandler: requireAuth }, async (req, reply) => {
    const videoId = req.params.id;
    const requestId = String(req.headers["x-media-request"] ?? "");
    const upload = claimUpload(requestId, req.userId!, videoId);
    if (!upload) return reply.code(403).send(denied);
    // 每次写入独立文件，收到完整音频后才允许转写任务读取。
    const path = join(videoId, `${requestId}.m4a`);
    const target = join(config.dataDir, path);
    try {
      await mkdir(join(config.dataDir, videoId), { recursive: true });
      const stream = createWriteStream(target);
      await pipeline(req.body as NodeJS.ReadableStream, stream, { signal: upload.signal });
      const size = stream.bytesWritten;
      if (!size) throw new Error("音频为空");
      upload.beginCommit();
      await db.transaction(async tx => {
        await tx.insert(files).values({ videoId, kind: "audio", path, size });
        await tx.update(videos).set({ status: "audio_ready" }).where(eq(videos.id, videoId));
      });
      upload.finish({ status: "ok" });
      return reply.code(202).send({ received: true, size });
    } catch (error) {
      upload.finish({ status: "unavailable" });
      await rm(target, { force: true });
      if (upload.signal.aborted && (error as Error).name === 'AbortError') return reply.code(408).send(denied);
      throw error;
    }
  });

  // 私人画面和公共人脸请求分开领取；只接受最多三帧 JPEG 和对应预览图。
  const jpeg = z.string().startsWith('/9j/').regex(/^[A-Za-z0-9+/]+=*$/);
  const videoCallback = z.object({
    requestId: z.uuid(), error: z.string().optional(),
    frames: z.array(z.object({ timeMs: z.int().nonnegative(), image: jpeg.max(2_000_000), preview: jpeg.max(100_000) })).min(1).max(3).optional(),
  });
  app.post<{ Params: { id: string } }>("/videos/:id/frames", { preHandler: requireAuth, bodyLimit: 7_000_000 }, async (req, reply) => {
    const parsed = videoCallback.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send(denied);
    const { requestId, frames, error } = parsed.data;
    const finish = claimRequest(requestId, req.userId!, req.params.id, "capture_video");
    if (!finish) return reply.code(403).send(denied);
    finish(frames && !error ? { status: "ok", frames: frames.map(frame => ({ ...frame, faces: [] })) } : { status: "unavailable", reason: error });
    return { ok: true };
  });

  for (const action of ["audio/abort", "faces"]) {
    app.post<{ Params: { id: string } }>(`/videos/:id/${action}`, { preHandler: requireAuth }, async (req, reply) => {
      const parsed = callback.safeParse(req.body);
      if (!parsed.success) return reply.code(400).send(denied);
      const { requestId, frames, error } = parsed.data;
      const isFaces = action === "faces";
      const finish = claimRequest(requestId, req.userId!, req.params.id, isFaces ? "capture_faces" : "need_audio");
      if (!finish) return reply.code(403).send(denied);
      finish(isFaces && !error ? { status: "ok", frames } : { status: "unavailable", reason: error });
      return { ok: true };
    });
  }
}
