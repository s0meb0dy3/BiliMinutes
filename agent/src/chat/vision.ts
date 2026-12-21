import type { AgentTool } from "@earendil-works/pi-agent-core";
import { requestVideo, type Client } from "../media/requests.ts";
import { fmtTime } from "../video/context.ts";

export interface Playback { timeMs: number; paused: boolean }

// 固定提问瞬间的位置，避免模型调用工具时视频已经向前播放了几秒。
export function visionTools(client: Client, playback: Playback, supportsImages: boolean): AgentTool[] {
  const context: AgentTool = {
    name: "get_playback_context", label: "查看播放位置",
    description: "获取用户点击发送时的视频时间和播放状态。用户说这里、现在、刚才时先调用它。",
    parameters: { type: "object", properties: {}, additionalProperties: false },
    execute: async () => {
      const label = `提问位置 ${fmtTime(playback.timeMs)} · ${playback.paused ? '已暂停' : '播放中'}`;
      return { content: [{ type: "text", text: label }], details: { label } };
    },
  };
  if (!supportsImages) return [context];

  const inspect: AgentTool = {
    name: "inspect_video", label: "查看视频画面", executionMode: "sequential",
    description: "查看视频原始画面，不包含网页、弹幕或播放器控件。默认取提问时的画面，也可以指定 1~3 个秒数。",
    parameters: { type: "object", additionalProperties: false, properties: {
      seconds: { type: "array", minItems: 1, maxItems: 3, items: { type: "number", minimum: 0 } },
    } },
    execute: async (_, params) => {
      const { seconds } = params as { seconds?: number[] };
      const times = seconds ? [...new Set(seconds.map(time => Math.round(time * 1000)))] : [playback.timeMs];
      const result = await requestVideo(client, times);
      if (!result.frames?.length) throw new Error("未取得视频画面，不能确认画面内容");
      const content = result.frames.flatMap(frame => [
        { type: "text" as const, text: `视频原帧 ${fmtTime(frame.timeMs)}` },
        { type: "image" as const, data: frame.image, mimeType: "image/jpeg" },
      ]);
      const frames = result.frames.map(({ timeMs, preview }) => ({ timeMs, preview }));
      return { content, details: { label: `查看了 ${frames.length} 张视频画面`, frames } };
    },
  };
  return [context, inspect];
}
