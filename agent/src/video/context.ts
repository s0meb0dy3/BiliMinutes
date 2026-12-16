import type { AgentTool } from "@earendil-works/pi-agent-core";
import { eq } from "drizzle-orm";
import { db } from "../db/index.ts";
import { videos } from "../db/schema.ts";
import type { Cue } from "../ai/asr/index.ts";

// 毫秒 → mm:ss.mmm
export function fmtTime(ms: number): string {
  const s = Math.floor(ms / 1000);
  const mm = String(Math.floor(s / 60)).padStart(2, "0");
  const ss = String(s % 60).padStart(2, "0");
  const mmm = String(ms % 1000).padStart(3, "0");
  return `${mm}:${ss}.${mmm}`;
}

// 把逐字稿格式化成模型易读、可引用的文本（保留句子 id / 时间 / 说话人）
export function formatTranscript(cues: Cue[]): string {
  const lines = cues.map((c) => `[${c.id}] ${fmtTime(c.startMs)}-${fmtTime(c.endMs)} speakerId=${c.speakerId}: ${c.text}`);
  return `共 ${cues.length} 句。\n${lines.join("\n")}`;
}

// 两个 Agent 都能读取同一份视频背景信息。
export function videoInfoTool(videoId: string): AgentTool {
  return {
    name: "get_video_info",
    label: "视频信息",
    description: "获取视频标题、UP 主、简介、时长、分 P 标题，以及已生成的章节目录和起始句编号。",
    parameters: { type: "object", properties: {}, additionalProperties: false },
    execute: async () => {
      const [v] = await db.select().from(videos).where(eq(videos.id, videoId)).limit(1);
      if (!v) throw new Error("视频不存在");
      const c = (v.context ?? {}) as Record<string, any>;
      const info = {
        title: v.title ?? c.title ?? null,
        owner: {
          name: c.owner ?? c.uploader?.name ?? null,
          mid: c.ownerMid ?? null,
          bio: c.ownerBio ?? null,
          verification: c.ownerVerify ?? null,
        },
        description: c.description ?? null,
        durationSec: c.duration ?? null,
        part: c.partTitle ?? (c.part ? `P${c.part}` : null),
      };
      const lines = [
        `标题：${info.title ?? "暂无"}`,
        `UP主：${info.owner.name ?? "暂无"}`,
        info.owner.bio ? `UP主简介：${info.owner.bio}` : "",
        info.owner.verification ? `UP主认证：${info.owner.verification}` : "",
        info.description ? `视频简介：${info.description}` : "视频简介：暂无",
        info.durationSec ? `时长：${Math.round(info.durationSec)} 秒` : "",
        info.part ? `分P：${info.part}` : "",
        ...(v.chapters ?? []).map(chapter => `章节 [${chapter.cueId}] ${chapter.title}`),
      ].filter(Boolean);
      return { content: [{ type: "text", text: lines.join("\n") }], details: info };
    },
  };

}
