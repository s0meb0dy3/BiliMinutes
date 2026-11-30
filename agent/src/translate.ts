// 逐句翻译成简体中文：按批切分 → 并发调 DeepSeek → 合并成 { cueId: 译文 }。
// 固定管线（不经过 Agent 工具），结果由调用方落库。
import { config } from "./config.ts";

const API = "https://api.deepseek.com/chat/completions";
const MAX_BATCH_CUES = 40;   // 每批最多条数
const MAX_BATCH_BYTES = 16_000; // 每批最多字节
const CONCURRENCY = 8;       // 并发批次数

const SYSTEM = [
  "把用户提供的转写逐句译成自然、准确的简体中文。",
  "按输入顺序理解上下文，但每条独立输出，不合并、不拆分条目。",
  "原本就是简体中文的条目保持原意，不增补、不改写内容。",
  '只输出 JSON 对象，例如 {"translations":[{"id":"1","text":"你好。"}]}。',
  "每个输入 id 必须原样出现一次，不能遗漏、增加或修改。",
].join("\n");

export interface TranslationCue { id: string; text: string }

// 按条数和字节数切批（单条不能超一批上限）
function translationBatches(cues: TranslationCue[]): TranslationCue[][] {
  const batches: TranslationCue[][] = [];
  let batch: TranslationCue[] = [];
  let bytes = 2;
  for (const cue of cues) {
    const size = Buffer.byteLength(JSON.stringify(cue));
    if (batch.length >= MAX_BATCH_CUES || (batch.length && bytes + 1 + size > MAX_BATCH_BYTES)) {
      batches.push(batch);
      batch = [];
      bytes = 2;
    }
    batch.push(cue);
    bytes += size + (batch.length > 1 ? 1 : 0);
  }
  if (batch.length) batches.push(batch);
  return batches;
}

// 调一批，校验返回的 id 与输入一一对应
async function translateBatch(batch: TranslationCue[]): Promise<[string, string][]> {
  if (!config.deepseekApiKey) throw new Error("未配置 DEEPSEEK_API_KEY");
  const res = await fetch(API, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${config.deepseekApiKey}` },
    body: JSON.stringify({
      model: "deepseek-flash",
      response_format: { type: "json_object" },
      max_tokens: 8192,
      messages: [
        { role: "system", content: SYSTEM },
        { role: "user", content: JSON.stringify(batch) },
      ],
    }),
  });
  if (!res.ok) throw new Error(`翻译请求失败 HTTP ${res.status}`);
  const data: any = await res.json();
  const text = data.choices?.[0]?.message?.content ?? "";
  let parsed: any;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error("翻译结果不是合法 JSON");
  }
  const items: any[] = Array.isArray(parsed?.translations) ? parsed.translations : [];
  const expected = new Set(batch.map((c) => c.id));
  if (items.length !== expected.size) throw new Error("翻译结果条数不匹配");
  const out: [string, string][] = [];
  for (const item of items) {
    if (!item || !expected.delete(String(item.id)) || typeof item.text !== "string") throw new Error("翻译结果未对齐");
    out.push([String(item.id), item.text]);
  }
  return out;
}

// 全量翻译：分批并发，合并结果
export async function translateTranscript(cues: TranslationCue[]): Promise<Record<string, string>> {
  const batches = translationBatches(cues);
  const result: Record<string, string> = {};
  let next = 0;
  const worker = async () => {
    for (;;) {
      const idx = next++;
      if (idx >= batches.length) return;
      const pairs = await translateBatch(batches[idx]);
      for (const [id, text] of pairs) result[id] = text;
    }
  };
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, batches.length) }, worker));
  return result;
}
