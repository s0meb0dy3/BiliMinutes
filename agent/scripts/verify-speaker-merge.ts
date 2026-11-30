// 回归：并发调用两次 update_speaker（label），两个标签都应保留（原子合并）。
import { eq } from "drizzle-orm";
import { db } from "../src/db/index.ts";
import { videos, transcripts } from "../src/db/schema.ts";
import { createVideoTools } from "../src/tools.ts";

const key = `TEST:MERGE:${Date.now()}`;
const [v] = await db.insert(videos).values({ sourceKey: key, title: "merge", status: "ready" }).returning();
const cues = [
  { id: "1", speakerId: "0", startMs: 0, endMs: 1000, text: "a" },
  { id: "2", speakerId: "1", startMs: 1000, endMs: 2000, text: "b" },
];
await db.insert(transcripts).values({ videoId: v.id, cues: cues as any, fullText: "ab" });

const tool = createVideoTools(v.id).find((t) => t.name === "update_speaker")!;
await Promise.all([
  tool.execute("a", { speakerId: "0", label: "石悦（当年明月）" } as any),
  tool.execute("b", { speakerId: "1", label: "主持人" } as any),
]);
const [t] = await db.select().from(transcripts).where(eq(transcripts.videoId, v.id));
console.log("speakers:", JSON.stringify(t.speakers));
const s = (t.speakers ?? {}) as Record<string, string>;
console.log(s["0"] === "石悦（当年明月）" && s["1"] === "主持人" ? "✅ 两个标签都在" : "❌ 有标签丢失");

await db.delete(transcripts).where(eq(transcripts.videoId, v.id));
await db.delete(videos).where(eq(videos.id, v.id));
process.exit(0);
