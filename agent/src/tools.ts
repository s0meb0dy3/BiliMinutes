// 工具定义：所有 Agent 工具都集中在这里。
// - 通用工具（静态）：get_weather / web_search，供纯聊天使用
// - 视频工具（工厂）：createVideoTools(videoId)，按会话绑定视频，含 transcribe / update_summary
import type { AgentTool } from "@earendil-works/pi-agent-core";
import { eq } from "drizzle-orm";
import { db } from "./db/index.ts";
import { videos } from "./db/schema.ts";
import { transcribeVideo, type Cue } from "./transcribe.ts";

// ============ 通用工具 ============

// 一个模拟的天气工具：不联网，直接返回假数据。
export const getWeatherTool: AgentTool = {
  name: "get_weather",
  label: "查天气",
  description: "查询某个城市今天的天气（模拟数据，不联网）。",
  parameters: {
    type: "object",
    properties: {
      city: { type: "string", description: "城市名，例如 北京" },
    },
    required: ["city"],
    additionalProperties: false,
  },
  execute: async (_toolCallId, params) => {
    const { city } = params as { city: string };
    return {
      content: [{ type: "text", text: `${city}今天晴，25°C（模拟数据）。` }],
      details: { city, weather: "晴", temperature: 25, mock: true },
    };
  },
};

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
export const tools: AgentTool[] = [getWeatherTool, webSearchTool];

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
function formatTranscript(cues: Cue[]): string {
  const lines = cues.map((c) => `[${c.id}] ${fmtTime(c.startMs)}-${fmtTime(c.endMs)} spk${c.speakerId}: ${c.text}`);
  return `共 ${cues.length} 句。\n${lines.join("\n")}`;
}

// 视频会话的工具集：绑定某个 videoId；hooks.ensureAudio 在缺音频时触发（改由扩展上传）
export interface VideoToolHooks {
  ensureAudio?: () => Promise<void>;
}

export function createVideoTools(videoId: string, hooks: VideoToolHooks = {}): AgentTool[] {
  const transcribe: AgentTool = {
    name: "transcribe",
    label: "获取逐字稿",
    description:
      "获取当前视频的逐字稿（每句带 id、时间戳、说话人编号），已转写过则直接返回缓存。回答任何关于视频内容的问题前，必须先调用本工具。",
    parameters: { type: "object", properties: {}, additionalProperties: false },
    execute: async () => {
      // 没有逐字稿也没音频时，这里会让扩展上传音频（服务端已实现等待/唤醒）
      await hooks.ensureAudio?.();
      const r = await transcribeVideo(videoId);
      return {
        content: [{ type: "text", text: formatTranscript(r.cues) }],
        details: { cached: r.cached, cueCount: r.cues.length, speakerIds: r.speakerIds },
      };
    },
  };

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
      await db.update(videos).set({ summary }).where(eq(videos.id, videoId));
      return { content: [{ type: "text", text: "已保存摘要" }], details: { saved: true } };
    },
  };

  return [transcribe, updateSummary];
}
