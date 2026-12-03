// 回归：并发调用两次 update_speaker（label），两个标签都应保留（原子合并）。
import { eq } from "drizzle-orm";
import { db } from "../src/db/index.ts";
import { videos, transcripts } from "../src/db/schema.ts";
import { createChatTools, createAnalysisTools } from "../src/tools.ts";
import { publishAnalysis, analyzeVideo, analysisStatus } from "../src/analysis.ts";
import assert from "node:assert/strict";

const key = `TEST:MERGE:${Date.now()}`;
const [v] = await db.insert(videos).values({ sourceKey: key, title: "merge", status: "ready" }).returning();
const cues = [
  { id: "1", speakerId: "0", startMs: 0, endMs: 1000, text: "a" },
  { id: "2", speakerId: "1", startMs: 1000, endMs: 2000, text: "b" },
];
await db.insert(transcripts).values({ videoId: v.id, cues: cues as any, fullText: "ab" });

assert.deepEqual(createChatTools(v.id, async () => {}).map((tool) => tool.name), ["transcribe", "get_video_info"]);
const draft = { summary: "", labels: {}, speakerIds: ["0", "1"], avatars: new Map() };
const tool = createAnalysisTools(v.id, draft, async () => ({ status: "unavailable" })).find((t) => t.name === "update_speaker")!;
await Promise.all([
  tool.execute("a", { speakerId: "0", label: "石悦（当年明月）" } as any),
  tool.execute("b", { speakerId: "1", label: "主持人" } as any),
]);
await assert.rejects(publishAnalysis(v.id, draft), /未生成总结/);
const [unpublished] = await db.select().from(transcripts).where(eq(transcripts.videoId, v.id));
assert.equal(unpublished.speakers, null);
draft.summary = "测试摘要";
await publishAnalysis(v.id, draft);
// 旧结果直接复用；并发请求共享 Promise，不需要音频、模型或浏览器。
const cached = analyzeVideo(v.id, key, () => assert.fail("不应请求媒体"));
assert.equal(analyzeVideo(v.id, key, () => assert.fail()), cached);
await cached;
assert.equal(analysisStatus(v.id, draft.summary), "ready");
const [t] = await db.select().from(transcripts).where(eq(transcripts.videoId, v.id));
console.log("speakers:", JSON.stringify(t.speakers));
const s = (t.speakers ?? {}) as Record<string, string>;
assert.deepEqual(s, { "0": "石悦（当年明月）", "1": "主持人" });

await db.delete(transcripts).where(eq(transcripts.videoId, v.id));
await db.delete(videos).where(eq(videos.id, v.id));
process.exit(0);
