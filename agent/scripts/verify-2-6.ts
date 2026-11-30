// 验证 2-6：face-broker 单测 + update_speaker / inspect_faces 工具走一遍（不依赖模型与扩展）。
import { eq } from "drizzle-orm";
import { db } from "../src/db/index.ts";
import { videos, transcripts, files } from "../src/db/schema.ts";
import { createVideoTools } from "../src/tools.ts";
import { waitForFaces, resolveFaces } from "../src/face-broker.ts";

// 1) face-broker：正常回传 / 超时
const ok = await waitForFaces("rid-1", () => {
  setTimeout(() => resolveFaces("rid-1", { status: "ok", frames: [{ timeMs: 1000, image: "eA==", faces: [] }] }), 10);
}, 2000);
console.log("broker ok:", ok.status);

const to = await waitForFaces("rid-2", () => {}, 50);
console.log("broker timeout:", to.status, to.reason);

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
const tools = createVideoTools(v.id, hooks as any);
const byName = (n: string) => tools.find((t) => t.name === n)!;

// 3) 标签
console.log("label:", (await byName("update_speaker").execute("t1", { speakerId: "0", label: "主持人" } as any)).content[0].text);
const [t1] = await db.select().from(transcripts).where(eq(transcripts.videoId, v.id));
console.log("speakers:", t1.speakers);

try {
  await byName("update_speaker").execute("t2", { speakerId: "9", label: "x" } as any);
  console.log("invalid speaker: 没抛错(错)");
} catch (e: any) {
  console.log("invalid speaker reject:", e.message);
}

// 4) inspect_faces 返回 文本 + 图片
const ins = await byName("inspect_faces").execute("t3", { startMs: 0, endMs: 3000 } as any);
console.log("inspect content types:", ins.content.map((b: any) => b.type));
console.log("inspect text:", ins.content[0].text.replace(/\n/g, " | "));

// 5) 选头像 → 写盘 + files
console.log("avatar:", (await byName("update_speaker").execute("t4", { speakerId: "1", candidateId: "c1" } as any)).content[0].text);
const fsRows = await db.select().from(files).where(eq(files.videoId, v.id));
console.log("files:", fsRows.map((f) => ({ kind: f.kind, label: f.label, size: f.size })));

try {
  await byName("update_speaker").execute("t5", { speakerId: "0", candidateId: "c9" } as any);
  console.log("unshown: 没抛错(错)");
} catch (e: any) {
  console.log("unshown reject:", e.message);
}
try {
  await byName("update_speaker").execute("t6", { speakerId: "0", candidateId: "c1" } as any);
  console.log("dup: 没抛错(错)");
} catch (e: any) {
  console.log("dup reject:", e.message);
}
try {
  await byName("inspect_faces").execute("t7", { startMs: 0, endMs: 30000 } as any);
  console.log("range: 没抛错(错)");
} catch (e: any) {
  console.log("range reject:", e.message);
}

// 6) 移除头像
await byName("update_speaker").execute("t8", { speakerId: "1", candidateId: null } as any);
const after = await db.select().from(files).where(eq(files.videoId, v.id));
console.log("files after remove:", after.length);

// 清理
await db.delete(files).where(eq(files.videoId, v.id));
await db.delete(transcripts).where(eq(transcripts.videoId, v.id));
await db.delete(videos).where(eq(videos.id, v.id));
console.log("done");
process.exit(0);
