import { unlink } from "node:fs/promises";
import { join } from "node:path";
import { and, eq } from "drizzle-orm";
import { db } from "../db/index.ts";
import { files, transcripts, videos } from "../db/schema.ts";
import { config } from "../config.ts";
import { selectASR, type Cue } from "../ai/asr/index.ts";

type RequestAudio = () => Promise<boolean>;
const running = new Map<string, ReturnType<typeof loadTranscript>>();

// 分析和聊天共用整个过程：查缓存 → 等音频 → 转写 → 保存。
export function ensureTranscript(videoId: string, requestAudio?: RequestAudio) {
  const existing = running.get(videoId);
  if (existing) return existing;
  const task = loadTranscript(videoId, requestAudio).finally(() => running.delete(videoId));
  running.set(videoId, task);
  return task;
}

function result(cues: Cue[], fullText: string, cached: boolean) {
  const speakerIds = [...new Set(cues.map(cue => cue.speakerId))];
  return { cached, cues, fullText, speakerIds };
}

async function loadTranscript(videoId: string, requestAudio?: RequestAudio) {
  const [existing] = await db.select().from(transcripts).where(eq(transcripts.videoId, videoId));
  if (existing) return result(existing.cues as Cue[], existing.fullText ?? "", true);

  const findAudio = async () => {
    const [audio] = await db.select().from(files)
      .where(and(eq(files.videoId, videoId), eq(files.kind, "audio"))).limit(1);
    return audio;
  };
  let audio = await findAudio();
  if (!audio && await requestAudio?.()) audio = await findAudio();
  if (!audio) throw new Error("未获取到音频，请打开对应的视频页再试");

  const audioPath = join(config.dataDir, audio.path);
  await db.update(videos).set({ status: "transcribing", error: null }).where(eq(videos.id, videoId));
  try {
    const asr = selectASR(process.env);
    const { cues, language } = await asr.transcribe(audioPath);
    if (!cues.length) throw new Error("转写未返回句子，请检查音频和 ASR 模型");
    const fullText = cues.map(cue => cue.text).join("");
    await db.transaction(async tx => {
      await tx.insert(transcripts).values({ videoId, cues, fullText, language });
      await tx.delete(files).where(eq(files.id, audio.id));
      await tx.update(videos).set({ status: "ready" }).where(eq(videos.id, videoId));
    });
    // 数据提交成功后再清理原始音频，失败时保留音频供重试。
    await unlink(audioPath).catch(() => {});
    return result(cues, fullText, false);
  } catch (error) {
    await db.update(videos).set({ status: "failed", error: String(error) }).where(eq(videos.id, videoId));
    throw error;
  }
}
