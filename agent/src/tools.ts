// 私人问答只读视频；后台分析可以填写待发布的草稿。
import type { AgentTool } from "@earendil-works/pi-agent-core";
import { eq } from "drizzle-orm";
import { db } from "./db/index.ts";
import { videos } from "./db/schema.ts";
import { transcribeVideo, type Cue } from "./transcribe.ts";
import type { InspectFacesResult } from "./face-broker.ts";

// ============ 通用工具 ============

// 联网搜索工具：调用 Tavily 的 /search 接口（官方文档：https://docs.tavily.com）。
export const webSearchTool: AgentTool = {
  name: "web_search",
  label: "联网搜索",
  description: "用 Tavily 联网搜索，返回若干条结果的标题、链接和摘要。需要最新信息或你不确定的事实时用它。",
  parameters: {
    type: "object",
    properties: {
      query: { type: "string", description: "搜索关键词或问题" },
      max_results: { type: "integer", description: "返回条数，默认 5", minimum: 1, maximum: 10 },
    },
    required: ["query"],
    additionalProperties: false,
  },
  execute: async (_toolCallId, params) => {
    const { query, max_results = 5 } = params as { query: string; max_results?: number };
    const apiKey = process.env.TAVILY_API_KEY;
    if (!apiKey) throw new Error("缺少环境变量 TAVILY_API_KEY");

    const response = await fetch("https://api.tavily.com/search", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({ query, max_results, search_depth: "basic" }),
    });
    if (!response.ok) throw new Error(`Tavily 搜索失败（HTTP ${response.status}）`);

    const data = (await response.json()) as {
      results?: Array<{ title: string; url: string; content: string }>;
    };
    const results = data.results ?? [];
    const text = results.length
      ? results.map((r, i) => `${i + 1}. ${r.title}\n${r.url}\n${r.content}`).join("\n\n")
      : "没有找到结果。";

    return {
      content: [{ type: "text", text }],
      details: { query, count: results.length, results },
    };
  },
};

// 纯聊天默认工具集
export const tools: AgentTool[] = [webSearchTool];

// ============ 视频工具 ============

// 毫秒 → mm:ss.mmm
function fmtTime(ms: number): string {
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

type CaptureFaces = (range: { startMs: number; endMs: number }) => Promise<InspectFacesResult>;

export interface AnalysisDraft {
  summary: string;
  speakerIds: string[];
  labels: Record<string, string>;
  avatars: Map<string, string | null>;
}

export function createChatTools(videoId: string, ensureAudio: () => Promise<void>): AgentTool[] {
  const transcribe: AgentTool = {
    name: "transcribe",
    label: "获取逐字稿",
    description:
      "获取当前视频的逐字稿（每句带 id、时间戳、说话人编号），已转写过则直接返回缓存。回答任何关于视频内容的问题前，必须先调用本工具。",
    parameters: { type: "object", properties: {}, additionalProperties: false },
    execute: async () => {
      // 没有逐字稿也没音频时，这里会让扩展上传音频（服务端已实现等待/唤醒）
      await ensureAudio();
      const r = await transcribeVideo(videoId);
      return {
        content: [{ type: "text", text: formatTranscript(r.cues) }],
        details: { cached: r.cached, cueCount: r.cues.length, speakerIds: r.speakerIds },
      };
    },
  };

  return [transcribe, videoInfoTool(videoId)];
}

export function createAnalysisTools(videoId: string, draft: AnalysisDraft, captureFaces: CaptureFaces): AgentTool[] {
  const candidateAvatars = new Map<string, string>(); // 只登记已展示的候选
  const speakerFaces = new Map<string, string>(); // 同一个候选不能分给两人
  const updateSummary: AgentTool = {
    name: "update_summary",
    label: "更新摘要",
    description: "把当前视频的中文摘要保存下来（供“总结”页展示）。理解视频内容后调用一次，100~200 字。",
    parameters: {
      type: "object",
      additionalProperties: false,
      required: ["summary"],
      properties: { summary: { type: "string", minLength: 1 } },
    },
    execute: async (_toolCallId, params) => {
      const summary = String((params as any).summary ?? "").trim();
      if (!summary) throw new Error("summary 不能为空");
      draft.summary = summary;
      return { content: [{ type: "text", text: "已保存摘要" }], details: { saved: true } };
    },
  };

  // 更新说话人：写标签（姓名/角色）或从候选里选头像
  const updateSpeaker: AgentTool = {
    name: "update_speaker",
    label: "更新说话人",
    description:
      "更新某位说话人的姓名/角色标签，或为 TA 指定头像。省略的字段保持不变；candidateId 为 null 表示移除头像。",
    parameters: {
      type: "object",
      additionalProperties: false,
      required: ["speakerId"],
      properties: {
        speakerId: { type: "string", description: "逐字稿里已有的说话人编号" },
        label: { type: "string", minLength: 1, description: "姓名或角色，如 主持人 / 罗翔" },
        candidateId: { anyOf: [{ type: "string", minLength: 1 }, { type: "null" }], description: "inspect_faces 返回的候选编号" },
      },
    },
    execute: async (_toolCallId, params) => {
      const { speakerId, label, candidateId } = params as { speakerId: string; label?: string; candidateId?: string | null };
      if (!draft.speakerIds.includes(speakerId)) throw new Error(`无效的说话人编号：${speakerId}`);
      if (label === undefined && candidateId === undefined) throw new Error("需要提供 label 或 candidateId");

      // 标签和候选头像只进入本次草稿，分析完成前不对用户可见。
      if (label !== undefined) {
        const next = String(label).trim();
        if (!next) throw new Error("label 不能为空");
        draft.labels[speakerId] = next;
      }

      if (candidateId !== undefined) {
        if (candidateId === null) {
          draft.avatars.set(speakerId, null);
          speakerFaces.delete(speakerId);
        } else {
          for (const [sid, cid] of speakerFaces) if (sid !== speakerId && cid === candidateId) throw new Error("同一个头像候选不能分给两位说话人");
          const avatar = candidateAvatars.get(candidateId);
          if (!avatar) throw new Error("只能引用已展示的 candidateId");
          draft.avatars.set(speakerId, avatar);
          speakerFaces.set(speakerId, candidateId);
        }
      }
      return { content: [{ type: "text", text: "已更新说话人" }], details: { speakerId, label, candidateId } };
    },
  };

  // 检查一小段画面里的人脸：扩展截帧+检测+裁头像，服务端把候选头像存内存、把带框图给模型
  const inspectFaces: AgentTool = {
    name: "inspect_faces",
    label: "检查画面人物",
    // 采帧要操作播放器、且扩展同一时刻只能截一个区间，必须串行
    executionMode: "sequential",
    description:
      "截取当前视频某一小段（毫秒，区间不超过 20 秒）的画面并检测人脸，返回最多 3 张带编号框的图片和候选头像。用于给说话人配头像；候选编号见图片上的标注，仅本次分析有效。",
    parameters: {
      type: "object",
      additionalProperties: false,
      required: ["startMs", "endMs"],
      properties: {
        startMs: { type: "integer", minimum: 0 },
        endMs: { type: "integer", minimum: 0 },
      },
    },
    execute: async (_toolCallId, params) => {
      const { startMs, endMs } = params as { startMs: number; endMs: number };
      if (!(endMs > startMs) || endMs - startMs > 20_000) throw new Error("采帧区间必须为正且不超过 20 秒");
      const r = await captureFaces({ startMs, endMs });
      const frames = (r?.frames ?? []).filter((f) => f.image && f.faces?.length);
      if (r?.status !== "ok" || !frames.length) {
        return { content: [{ type: "text", text: `未取到可用画面（${r?.reason ?? "no_faces"}）` }], details: { status: "unavailable" } };
      }
      const lines: string[] = [];
      const content: any[] = [];
      frames.forEach((f, i) => {
        for (const face of f.faces) {
          candidateAvatars.set(face.candidateId, face.avatar);
          lines.push(`${face.candidateId}：第 ${i + 1} 张图（${fmtTime(f.timeMs)}）`);
        }
        content.push({ type: "image", data: f.image, mimeType: "image/jpeg" });
      });
      content.unshift({ type: "text", text: `检测到 ${lines.length} 张人脸：\n${lines.join("\n")}` });
      return { content, details: { count: lines.length, frameCount: frames.length } };
    },
  };

  return [videoInfoTool(videoId), updateSummary, updateSpeaker, inspectFaces];
}

// 两个 Agent 都能读取同一份视频背景信息。
export function videoInfoTool(videoId: string): AgentTool {
  return {
    name: "get_video_info",
    label: "视频信息",
    description: "获取当前视频的背景信息：标题、UP 主（名称/简介/认证）、视频简介、时长、分P标题等。需要这些背景时调用。",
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
      ].filter(Boolean);
      return { content: [{ type: "text", text: lines.join("\n") }], details: info };
    },
  };

}
