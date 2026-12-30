// 分析工具仅修改本轮草稿，成功后由 publish 统一提交。
import type { AgentTool } from "@earendil-works/pi-agent-core";
import type { FaceRange, InspectFacesResult } from "../media/requests.ts";
import { fmtTime, videoInfoTool } from "../video/context.ts";

type CaptureFaces = (range: FaceRange) => Promise<InspectFacesResult>;

interface Summary {
  summary: string;
  summaryFocus?: string;
  highlights: { text: string; cueId: string }[];
  chapters: { title: string; cueId: string }[];
}

export interface AnalysisDraft extends Partial<Summary> {
  summary: string;
  cueIds?: string[];
  speakerIds: string[];
  labels: Record<string, string>;
  avatars: Map<string, string | null>;
}

export function createAnalysisTools(videoId: string, draft: AnalysisDraft, captureFaces: CaptureFaces): AgentTool[] {
  const candidateAvatars = new Map<string, string>(); // 只登记已展示的候选
  let captureBatch = 0;
  const speakerFaces = new Map<string, string>(); // 同一个候选不能分给两人
  const updateSummary: AgentTool = {
    name: "update_summary",
    label: "更新摘要",
    description: "提交中文概述、核心看点和章节。看点和章节分别按逐字稿顺序引用真实句子编号。第一章从首句开始。",
    parameters: {
      type: "object",
      additionalProperties: false,
      required: ["summary", "highlights", "chapters"],
      properties: {
        summary: { type: "string", minLength: 1, maxLength: 60, description: "用 30～60 字概括主线和关键发现，短片可以更短" },
        summaryFocus: { type: "string", description: "直接摘自概述的一处短语，最多 16 字" },
        highlights: { type: "array", maxItems: 4, description: "通常 3 条，信息不足可留空", items: {
          type: "object", required: ["text", "cueId"], additionalProperties: false,
          properties: {
            text: { type: "string", minLength: 1, maxLength: 36, description: "一句具体看点，尽量在 24 字内" },
            cueId: { type: "string", description: "支撑该看点的原话起始句编号" },
          },
        } },
        chapters: { type: "array", minItems: 1, maxItems: 20, items: {
          type: "object", required: ["title", "cueId"], additionalProperties: false,
          properties: { title: { type: "string", minLength: 1 }, cueId: { type: "string" } },
        } },
      },
    },
    execute: async (_toolCallId, params) => {
      const input = params as Summary;
      const summary = input.summary.trim();
      const focus = input.summaryFocus?.trim();
      const { chapters, highlights } = input;
      const length = [...summary].length;
      if (!length || length > 60) {
        throw new Error(`概述当前为 ${length} 字，请用 1～60 字写清主线和关键发现`);
      }
      // 先验证两组引用，全部有效才更新草稿。看点可以落在章节中间。
      if (!Array.isArray(highlights) || highlights.length > 4) throw new Error("请提供 0～4 条核心看点");
      let previous = -1;
      for (const point of highlights) {
        const index = draft.cueIds?.indexOf(point.cueId) ?? -1;
        if (!point.text.trim() || [...point.text].length > 36 || index <= previous) {
          throw new Error("看点须在 36 字内，按顺序引用已有且不重复的句子编号");
        }
        previous = index;
      }
      previous = -1;
      if (!chapters?.length) throw new Error("请提供章节");
      for (const chapter of chapters) {
        const index = draft.cueIds?.indexOf(chapter.cueId) ?? -1;
        if (!chapter.title.trim() || index <= previous || (previous === -1 && index !== 0)) {
          throw new Error("章节必须有标题，从第 1 句开始，按顺序引用已有句子编号");
        }
        previous = index;
      }
      draft.chapters = chapters;
      draft.summary = summary;
      draft.summaryFocus = focus && [...focus].length <= 16 && summary.includes(focus) ? focus : undefined;
      draft.highlights = highlights;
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
      const nextLabel = label?.trim();
      if (nextLabel === "") throw new Error("label 不能为空");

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
      // 头像校验失败时，不应留下本次提交的标签。
      if (nextLabel) draft.labels[speakerId] = nextLabel;
      return { content: [{ type: "text", text: "已更新说话人" }], details: { speakerId, label, candidateId } };
    },
  };

  // 检查一小段画面里的人脸：扩展截帧+检测+裁头像，服务端把候选头像存内存、把带框图给模型
  const inspectFaces: AgentTool = {
    name: "inspect_faces",
    label: "检查画面人物",
    // 串行采帧，避免多个解码器和人脸检测同时占用资源。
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
      const batch = ++captureBatch;
      const r = await captureFaces({ startMs, endMs, batch });
      const frames = (r?.frames ?? []).filter((f) => f.image && f.faces?.length);
      if (r?.status !== "ok" || !frames.length) {
        return { content: [{ type: "text", text: `未取到可用画面（${r?.reason ?? "no_faces"}）` }], details: { status: "unavailable" } };
      }
      const lines: string[] = [];
      const content: any[] = [];
      frames.forEach((f, i) => {
        for (const face of f.faces) {
          // 侧栏换人后局部编号会从 c1 重新开始，批次由整次分析统一分配。
          const id = batch + '-' + face.candidateId;
          candidateAvatars.set(id, face.avatar);
          lines.push(`${id}：第 ${i + 1} 张图（${fmtTime(f.timeMs)}）`);
        }
        content.push({ type: "image", data: f.image, mimeType: "image/jpeg" });
      });
      content.unshift({ type: "text", text: `检测到 ${lines.length} 张人脸：\n${lines.join("\n")}` });
      return { content, details: { count: lines.length, frameCount: frames.length } };
    },
  };

  return [videoInfoTool(videoId), updateSummary, updateSpeaker, inspectFaces];
}
