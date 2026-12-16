// 百炼文件转写：上传音频、轮询任务，并转换成统一的毫秒时间轴。
import { randomUUID } from "node:crypto";
import { openAsBlob } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import type { Cue } from "./index.ts";

const API = "https://dashscope.aliyuncs.com/api/v1";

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

const authHeader = (key: string) => ({ Authorization: `Bearer ${key}` });

// 1) 取上传凭证
async function getUploadPolicy(apiKey: string, model: string): Promise<any> {
  const r = await fetch(`${API}/uploads?action=getPolicy&model=${encodeURIComponent(model)}`, { headers: authHeader(apiKey) });
  if (!r.ok) throw new Error(`百炼上传凭证失败 HTTP ${r.status}`);
  const j: any = await r.json();
  const p = j.data;
  if (!p?.upload_host || !p?.upload_dir || !p?.oss_access_key_id || !p?.signature || !p?.policy) throw new Error("百炼上传授权数据不完整");
  return p;
}

// 2) 表单上传到 OSS，返回 oss://<key>
async function uploadAudio(apiKey: string, audioPath: string, model: string): Promise<string> {
  const p = await getUploadPolicy(apiKey, model);
  const key = `${String(p.upload_dir).replace(/\/$/, "")}/${randomUUID()}.m4a`;
  // 按需从文件读取，避免在小内存服务器上同时保留整份 Buffer 和 Blob。
  const audio = await openAsBlob(audioPath, { type: "audio/mp4" });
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
  form.append("file", audio, "audio.m4a");
  const r = await fetch(p.upload_host, { method: "POST", body: form });
  if (!r.ok) throw new Error(`上传音频到 OSS 失败 HTTP ${r.status}`);
  return key;
}

// 3) 提交异步转写任务
async function submitTask(apiKey: string, ossKey: string, model: string): Promise<string> {
  const r = await fetch(`${API}/services/audio/asr/transcription`, {
    method: "POST",
    headers: {
      ...authHeader(apiKey),
      "Content-Type": "application/json",
      "X-DashScope-Async": "enable",
      "X-DashScope-OssResourceResolve": "enable",
    },
    body: JSON.stringify({
      model,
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

// 上传授权和创建任务必须使用同一个模型。
export async function transcribeBailian(audioPath: string, model: string, apiKey: string) {
  const ossKey = await uploadAudio(apiKey, audioPath, model);
  const taskId = await submitTask(apiKey, ossKey, model);
  const url = await pollTask(apiKey, taskId);
  return { cues: normalizeTranscript(await downloadResult(url)) };
}
