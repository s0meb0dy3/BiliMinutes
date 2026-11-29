// 百炼转写：读库缓存 → 没有就上传音频跑 ASR → 归一化为句子 → 落库 → 删除音频。
// 这是 transcribe 工具的核心；同一个视频并发调用只跑一次（内存去重）。
import { randomUUID } from "node:crypto";
import { readFile, unlink } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { and, eq } from "drizzle-orm";
import { db } from "./db/index.ts";
import { videos, transcripts, files } from "./db/schema.ts";
import { config } from "./config.ts";

const API = "https://dashscope.aliyuncs.com/api/v1";

// 句子级 cue
export interface Cue {
  id: string;
  speakerId: string;
  startMs: number;
  endMs: number;
  text: string;
}

export interface TranscribeResult {
  cached: boolean;
  cues: Cue[];
  fullText: string;
  speakerIds: string[];
}

// 百炼原始结果 transcripts[].sentences[] → 句子级 cues（按时间排序、id 用稳定序号）
export function normalizeTranscript(raw: any): Cue[] {
  const sentences: any[] = (raw?.transcripts ?? []).flatMap((t: any) => t.sentences ?? []);
  return sentences
    .map((s) => ({
      startMs: s.begin_time,
      endMs: s.end_time,
      text: String(s.text ?? ""),
      speakerId: s.speaker_id == null || s.speaker_id === "" ? "unknown" : String(s.speaker_id),
    }))
    .sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs)
    .map((c, i) => ({ id: String(i + 1), ...c }));
}

function uniqSpeakers(cues: Cue[]): string[] {
  return Array.from(new Set(cues.map((c) => c.speakerId)));
}

const authHeader = (key: string) => ({ Authorization: `Bearer ${key}` });

// 1) 取上传凭证
async function getUploadPolicy(apiKey: string): Promise<any> {
  const r = await fetch(`${API}/uploads?action=getPolicy&model=${encodeURIComponent(config.bailianModel)}`, { headers: authHeader(apiKey) });
  if (!r.ok) throw new Error(`百炼上传凭证失败 HTTP ${r.status}`);
  const j: any = await r.json();
  const p = j.data;
  if (!p?.upload_host || !p?.upload_dir || !p?.oss_access_key_id || !p?.signature || !p?.policy) throw new Error("百炼上传授权数据不完整");
  return p;
}

// 2) 表单上传到 OSS，返回 oss://<key>
async function uploadAudio(apiKey: string, audioPath: string): Promise<string> {
  const p = await getUploadPolicy(apiKey);
  const key = `${String(p.upload_dir).replace(/\/$/, "")}/${randomUUID()}.m4a`;
  const buf = await readFile(audioPath);
  const form = new FormData();
  const fields: Record<string, string> = {
    OSSAccessKeyId: p.oss_access_key_id,
    Signature: p.signature,
    policy: p.policy,
    key,
    success_action_status: "200",
    "x-oss-object-acl": p.x_oss_object_acl ?? "private",
    "x-oss-forbid-overwrite": p.x_oss_forbid_overwrite ?? "true",
  };
  for (const [k, v] of Object.entries(fields)) form.append(k, v);
  form.append("file", new Blob([buf], { type: "audio/mp4" }), "audio.m4a");
  const r = await fetch(p.upload_host, { method: "POST", body: form });
  if (!r.ok) throw new Error(`上传音频到 OSS 失败 HTTP ${r.status}`);
  return key;
}

// 3) 提交异步转写任务
async function submitTask(apiKey: string, ossKey: string): Promise<string> {
  const r = await fetch(`${API}/services/audio/asr/transcription`, {
    method: "POST",
    headers: {
      ...authHeader(apiKey),
      "Content-Type": "application/json",
      "X-DashScope-Async": "enable",
      "X-DashScope-OssResourceResolve": "enable",
    },
    body: JSON.stringify({
      model: config.bailianModel,
      input: { file_urls: [`oss://${ossKey}`] },
      parameters: { channel_id: [0], diarization_enabled: true },
    }),
  });
  if (!r.ok) throw new Error(`提交转写任务失败 HTTP ${r.status}`);
  const j: any = await r.json();
  const taskId = j.output?.task_id;
  if (!taskId) throw new Error("转写服务未返回 task_id");
  return taskId;
}

// 4) 轮询直到完成，返回 transcription_url
async function pollTask(apiKey: string, taskId: string): Promise<string> {
  for (;;) {
    await sleep(3000);
    const r = await fetch(`${API}/tasks/${encodeURIComponent(taskId)}`, { headers: authHeader(apiKey) });
    if (!r.ok) throw new Error(`查询转写任务失败 HTTP ${r.status}`);
    const o: any = (await r.json()).output;
    const st = o?.task_status;
    if (st === "SUCCEEDED") {
      const res = o.results?.[0];
      if (res?.subtask_status === "FAILED" || !res?.transcription_url) throw new Error(`转写失败：${res?.code ?? ""} ${res?.message ?? ""}`);
      return res.transcription_url;
    }
    if (st !== "PENDING" && st !== "RUNNING") throw new Error(`转写任务状态异常：${st}`);
  }
}

// 5) 下载结果 JSON（只接受百炼/OSS 的 https 地址）
async function downloadResult(url: string): Promise<any> {
  const u = new URL(url);
  if (u.protocol !== "https:" || !(u.hostname === "aliyuncs.com" || u.hostname.endsWith(".aliyuncs.com"))) throw new Error("转写结果地址非法");
  const r = await fetch(url);
  if (!r.ok) throw new Error(`下载转写结果失败 HTTP ${r.status}`);
  return r.json();
}

// 端到端：音频文件 → 原始结果 JSON
async function runBailian(apiKey: string, audioPath: string): Promise<any> {
  const ossKey = await uploadAudio(apiKey, audioPath);
  const taskId = await submitTask(apiKey, ossKey);
  const url = await pollTask(apiKey, taskId);
  return downloadResult(url);
}

// 单视频去重锁：并发调用共享同一个 Promise
const locks = new Map<string, Promise<TranscribeResult>>();

export async function transcribeVideo(videoId: string): Promise<TranscribeResult> {
  // 1) 读库缓存
  const [existing] = await db.select().from(transcripts).where(eq(transcripts.videoId, videoId)).limit(1);
  if (existing) {
    const cues = (existing.cues ?? []) as Cue[];
    return { cached: true, cues, fullText: existing.fullText ?? "", speakerIds: uniqSpeakers(cues) };
  }
  // 2) 并发去重
  const running = locks.get(videoId);
  if (running) return running;
  const p = doTranscribe(videoId).finally(() => locks.delete(videoId));
  locks.set(videoId, p);
  return p;
}

async function doTranscribe(videoId: string): Promise<TranscribeResult> {
  const apiKey = config.bailianApiKey;
  if (!apiKey) throw new Error("未配置 BAILIAN_API_KEY");

  const [audio] = await db.select().from(files)
    .where(and(eq(files.videoId, videoId), eq(files.kind, "audio"))).limit(1);
  if (!audio) throw new Error("该视频还没有上传音频");
  const audioPath = join(config.dataDir, audio.path);

  await db.update(videos).set({ status: "transcribing", error: null }).where(eq(videos.id, videoId));
  try {
    const raw = await runBailian(apiKey, audioPath);
    const cues = normalizeTranscript(raw);
    const fullText = cues.map((c) => c.text).join("");

    await db.insert(transcripts).values({ videoId, cues: cues as any, fullText, language: null, speakers: null });

    // 转写成功：删除音频文件与记录
    await db.delete(files).where(eq(files.id, audio.id));
    await unlink(audioPath).catch(() => {});
    await db.update(videos).set({ status: "ready" }).where(eq(videos.id, videoId));

    return { cached: false, cues, fullText, speakerIds: uniqSpeakers(cues) };
  } catch (e) {
    await db.update(videos).set({ status: "failed", error: String((e as Error)?.message ?? e) }).where(eq(videos.id, videoId));
    throw e;
  }
}
