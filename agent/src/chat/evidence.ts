import type { AgentTool } from "@earendil-works/pi-agent-core";
import type { Cue } from "../ai/asr/index.ts";
import { formatTranscript } from "../video/context.ts";

// 工具给模型看原文；侧栏和历史只需保存本次实际返回的句子编号。
export function evidenceTools(load: () => Promise<Cue[]>): AgentTool[] {
  function result(cues: Cue[], total: number, label: string) {
    const text = cues.length ? formatTranscript(cues) : "未命中。可换用更短的关键词或按时间阅读。";
    return {
      content: [{ type: "text" as const, text: `视频共 ${total} 句。${label}\n${text}` }],
      details: { label, cueIds: cues.map(cue => cue.id) },
    };
  }

  return [{
    name: "search_transcript",
    label: "搜索逐字稿",
    description: "用原文关键词搜索，不区分英文大小写。最多返回 12 个命中句，拿到编号后可继续查上下文。",
    parameters: {
      type: "object", required: ["keyword"], additionalProperties: false,
      properties: { keyword: { type: "string", minLength: 1 }, after: { type: "integer", minimum: 0, description: "跳过前多少条命中" } },
    },
    execute: async (_, params) => {
      const { keyword, after = 0 } = params as { keyword: string; after?: number };
      const term = keyword.trim().toLowerCase();
      if (!term) throw new Error("搜索词不能为空");
      const cues = await load();
      const hits = cues.filter(cue => cue.text.toLowerCase().includes(term));
      return result(hits.slice(after, after + 12), cues.length, `搜索「${keyword}」· 命中 ${hits.length} 句`);
    },
  }, {
    name: "read_transcript",
    label: "阅读片段",
    description: "围绕某句或某一秒阅读上下文。结尾用 cueId=last，开头用 cueId=1。两种定位方式只选一种。",
    parameters: {
      type: "object", additionalProperties: false,
      properties: {
        cueId: { type: "string", description: "句子编号或 last" },
        seconds: { type: "number", minimum: 0, description: "从视频开头算起的秒数" },
        radius: { type: "integer", minimum: 0, maximum: 15, description: "前后各读几句，默认各 3 句" },
      },
    },
    execute: async (_, params) => {
      const { cueId, seconds, radius = 3 } = params as { cueId?: string; seconds?: number; radius?: number };
      if ((cueId === undefined) === (seconds === undefined)) throw new Error("请指定句子编号或时间，二选一");
      const cues = await load();
      // 时间落在停顿中时，从紧接着的发言开始读。
      const center = seconds !== undefined ? cues.findIndex(cue => cue.endMs > seconds * 1000)
        : cueId === "last" ? cues.length - 1 : cues.findIndex(cue => cue.id === cueId);
      if (center < 0) throw new Error("该位置没有逐字稿，请检查时间或编号");
      const window = cues.slice(Math.max(0, center - radius), center + radius + 1);
      return result(window, cues.length, `阅读第 ${window[0].id}–${window.at(-1)!.id} 句`);
    },
  }, {
    name: "transcribe",
    label: "通读短视频",
    description: "仅限短视频全篇概括。超过 80 句时只返回总句数，改用章节目录、关键词搜索和分段阅读。",
    parameters: { type: "object", properties: {}, additionalProperties: false },
    execute: async () => {
      const cues = await load();
      if (cues.length > 80) return {
        content: [{ type: "text", text: `共 ${cues.length} 句。请用 get_video_info 查看章节，再分段阅读。` }],
        details: { label: `共 ${cues.length} 句，需分段阅读`, cueIds: [] },
      };
      return result(cues, cues.length, `通读全片 · ${cues.length} 句`);
    },
  }];
}
