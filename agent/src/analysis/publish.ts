import { randomUUID } from "node:crypto";
import { mkdir, writeFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { and, eq, sql } from "drizzle-orm";
import { db } from "../db/index.ts";
import { files, transcripts, videos } from "../db/schema.ts";
import { config } from "../config.ts";
import type { AnalysisDraft } from "./tools.ts";

export async function publishAnalysis(videoId: string, draft: AnalysisDraft) {
  if (!draft.summary) throw new Error("分析未生成总结");
  // 文件名每次不同；事务提交引用前，读者仍只能看到原头像。
  const created: string[] = [];
  try {
    await db.transaction(async (tx) => {
      for (const [speakerId, avatar] of draft.avatars) {
        await tx.delete(files).where(and(eq(files.videoId, videoId), eq(files.kind, "avatar"), eq(files.label, speakerId)));
        if (!avatar) continue;
        const path = join(videoId, `${randomUUID()}.jpg`);
        const bytes = Buffer.from(avatar, "base64");
        await mkdir(join(config.dataDir, videoId), { recursive: true });
        created.push(join(config.dataDir, path));
        await writeFile(join(config.dataDir, path), bytes);
        await tx.insert(files).values({ videoId, kind: "avatar", path, label: speakerId, size: bytes.length });
      }
      await tx.update(transcripts).set({ speakers: sql`coalesce(${transcripts.speakers}, '{}'::jsonb) || ${JSON.stringify(draft.labels)}::jsonb` }).where(eq(transcripts.videoId, videoId));
      await tx.update(videos).set({
        summary: draft.summary, summaryFocus: draft.summaryFocus ?? null,
        highlights: draft.highlights, chapters: draft.chapters,
      }).where(eq(videos.id, videoId));
    });
  } catch (err) {
    await Promise.all(created.map((path) => rm(path, { force: true })));
    throw err;
  }
}
