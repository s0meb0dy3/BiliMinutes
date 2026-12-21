import { parseModel } from "../../config.ts";
import { transcribeBailian } from "./bailian.ts";

// 所有转写服务统一返回句子 ID、说话人和毫秒级起止时间。
export interface Cue {
  id: string;
  speakerId: string;
  startMs: number;
  endMs: number;
  text: string;
}

type Transcribe = (path: string, model: string, key: string) => Promise<{ cues: Cue[]; language?: string }>;
const providers = new Map<string, Transcribe>([["bailian", transcribeBailian]]);

export function selectASR(env: NodeJS.ProcessEnv) {
  // 老部署只有 BAILIAN_MODEL，显式指定 ASR_MODEL 时以新配置为准。
  const legacy = env.BAILIAN_MODEL || "qwen-audio-3.1-asr-flash-filetrans";
  const { provider, id } = parseModel("ASR_MODEL", env.ASR_MODEL ?? `bailian:${legacy}`);
  const transcribe = providers.get(provider);
  if (!transcribe) throw new Error(`ASR_MODEL 未接入该服务商：${provider}`);
  const keyName = `${provider.toUpperCase()}_API_KEY`;
  const key = env[keyName];
  if (!key?.trim()) throw new Error(`未配置 ${keyName}`);
  return { provider, id, transcribe: (path: string) => transcribe(path, id, key) };
}
