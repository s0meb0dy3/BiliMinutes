// 私人问答只能读取视频资料。
import type { AgentTool } from "@earendil-works/pi-agent-core";
import { ensureTranscript } from "../video/transcript.ts";
import { videoInfoTool } from "../video/context.ts";
import { evidenceTools } from "./evidence.ts";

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

export function createChatTools(videoId: string, requestAudio: () => Promise<boolean>): AgentTool[] {
  // 一轮对话只取一次底稿，多次检索只把命中的部分发送给模型。
  let transcript: ReturnType<typeof ensureTranscript> | undefined;
  const tools = evidenceTools(async () => {
    transcript ??= ensureTranscript(videoId, requestAudio);
    return (await transcript).cues;
  });
  return [...tools, videoInfoTool(videoId)];
}
