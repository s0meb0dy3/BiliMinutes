// 验证 2-6：face-broker 单测 + update_speaker / inspect_faces 工具走一遍（不依赖模型与扩展）。
import { eq } from "drizzle-orm";
import { db } from "../src/db/index.ts";
import { videos, transcripts, files } from "../src/db/schema.ts";
import { createAnalysisTools } from "../src/analysis/tools.ts";
import { publishAnalysis } from "../src/analysis/publish.ts";
import assert from "node:assert/strict";
import { connectMedia, requestFaces, claimRequest } from "../src/media/requests.ts";

// 1) 只有收到请求的分析连接可以回传采帧结果。
const disconnect = connectMedia({ userId: "user", videoId: "video", videoKey: "test", analysis: true,
  send(event) {
    const { requestId } = event as { requestId: string };
    claimRequest(requestId, "user", "video", "capture_faces")!({ status: "ok", frames: [] });
  },
});
const range = { startMs: 0, endMs: 1000, batch: 1 };
const ok = await requestFaces("video", range);
assert.equal(ok.status, "ok");
disconnect();
assert.equal((await requestFaces("video", range)).status, "unavailable");

// 2) 造一个视频 + 逐字稿
const key = `TEST:2-6:${Date.now()}`;
const [v] = await db.insert(videos).values({ sourceKey: key, title: "测试视频", status: "ready" }).returning();
const cues = [
  { id: "1", speakerId: "0", startMs: 0, endMs: 1000, text: "大家好，我是主持人。" },
  { id: "2", speakerId: "0", startMs: 1000, endMs: 2000, text: "今天我们聊视频理解。" },
  { id: "3", speakerId: "1", startMs: 2000, endMs: 3000, text: "我是嘉宾。" },
];
await db.insert(transcripts).values({ videoId: v.id, cues: cues as any, fullText: cues.map((c) => c.text).join("") });

const avatarB64 = Buffer.from("fake-jpeg-bytes").toString("base64");
const hooks = {
  inspectFaces: async ({ startMs }: { startMs: number }) => ({
    status: "ok" as const,
    frames: [{ timeMs: startMs, image: "ZmFrZQ==", faces: [{ candidateId: "c1", box: [0.1, 0.1, 0.2, 0.2], score: 0.9, avatar: avatarB64 }] }],
  }),
};
const draft = { summary: "测试摘要", labels: {}, speakerIds: ["0", "1"], avatars: new Map() };
const tools = createAnalysisTools(v.id, draft, hooks.inspectFaces);
const byName = (n: string) => tools.find((t) => t.name === n)!;

// 3) 标签
console.log("label:", (await byName("update_speaker").execute("t1", { speakerId: "0", label: "主持人" } as any)).content[0].text);
const [t1] = await db.select().from(transcripts).where(eq(transcripts.videoId, v.id));
assert.equal(t1.speakers, null);

await assert.rejects(byName("update_speaker").execute("t2", { speakerId: "9", label: "x" }), /无效的说话人/);

// 4) inspect_faces 返回 文本 + 图片
const ins = await byName("inspect_faces").execute("t3", { startMs: 0, endMs: 3000 } as any);
console.log("inspect content types:", ins.content.map((b: any) => b.type));
console.log("inspect text:", ins.content[0].text.replace(/\n/g, " | "));

// 5) 选头像 → 写盘 + files
console.log("avatar:", (await byName("update_speaker").execute("t4", { speakerId: "1", candidateId: "1-c1" } as any)).content[0].text);
assert.equal((await db.select().from(files).where(eq(files.videoId, v.id))).length, 0);
await publishAnalysis(v.id, draft);
const fsRows = await db.select().from(files).where(eq(files.videoId, v.id));
assert.equal(fsRows.length, 1);
console.log("files:", fsRows.map((f) => ({ kind: f.kind, label: f.label, size: f.size })));

await assert.rejects(byName("update_speaker").execute("t5", { speakerId: "0", candidateId: "c9" }), /已展示/);
await assert.rejects(byName("update_speaker").execute("t6", { speakerId: "0", candidateId: "1-c1" }), /不能分给两位/);
await assert.rejects(byName("inspect_faces").execute("t7", { startMs: 0, endMs: 30000 }), /区间/);

// 6) 移除头像
await byName("update_speaker").execute("t8", { speakerId: "1", candidateId: null } as any);
const after = await db.select().from(files).where(eq(files.videoId, v.id));
assert.equal(after.length, 1); // 未提交的新草稿不改变已发布头像。

// 清理
await db.delete(files).where(eq(files.videoId, v.id));
await db.delete(transcripts).where(eq(transcripts.videoId, v.id));
await db.delete(videos).where(eq(videos.id, v.id));
console.log("done");
process.exit(0);
