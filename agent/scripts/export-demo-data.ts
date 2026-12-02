// 导出演示数据：从库中取 3 个视频的逐字稿/说话人/头像/总结/翻译，写成落地页用的 JSON + 复制头像。
// 用法：node --env-file-if-exists=../.env scripts/export-demo-data.ts [outDir]
import { eq } from "drizzle-orm";
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { db } from "../src/db/index.ts";
import { videos, transcripts, files } from "../src/db/schema.ts";
import { config } from "../src/config.ts";
import { translateTranscript } from "../src/translate.ts";

const OUT = process.argv[2] || join(process.env.HOME ?? ".", "projects/bili-minutes");

const DEMOS = [
  { bvid: "BV1oW411h7Ea", file: "videos/BV1oW411h7Ea.mp4" },
  { bvid: "BV1zJ1szvEm7", file: "videos/BV1zJ1szvEm7.mp4" },
  { bvid: "BV1nV4y1M7W2", file: "videos/BV1nV4y1M7W2.mp4" },
];

await mkdir(join(OUT, "data"), { recursive: true });
await mkdir(join(OUT, "avatars"), { recursive: true });

const manifest: any[] = [];

for (const d of DEMOS) {
  const all = await db.select().from(videos);
  const v = all.filter((x) => String(x.sourceKey).startsWith(d.bvid + ":"))[0];
  if (!v) { console.log("缺视频", d.bvid); continue; }
  const [t] = await db.select().from(transcripts).where(eq(transcripts.videoId, v.id)).limit(1);
  if (!t) { console.log("缺逐字稿", d.bvid); continue; }

  const cues = (t.cues ?? []) as any[];

  // 翻译：没有 zh-CN 就现跑并落库
  let trMap: Record<string, string> = ((t.translations ?? {})["zh-CN"] as any) ?? {};
  if (!Object.keys(trMap).length) {
    console.log(`翻译 ${d.bvid} 共 ${cues.length} 句…`);
    trMap = await translateTranscript(cues.map((c) => ({ id: String(c.id), text: c.text })));
    await db.update(transcripts).set({ translations: { ...(t.translations ?? {} as any), "zh-CN": trMap } }).where(eq(transcripts.id, t.id));
  }

  // 头像：files(kind=avatar) → 复制到 avatars/<bvid>-<label>.jpg
  const avatarRows = (await db.select().from(files).where(eq(files.videoId, v.id))).filter((f) => f.kind === "avatar" && f.label);
  const avatars: Record<string, string> = {};
  for (const f of avatarRows) {
    const ext = (f.path.split(".").pop() || "jpg").toLowerCase();
    const rel = `avatars/${d.bvid}-${f.label}.${ext}`;
    await copyFile(join(config.dataDir, f.path), join(OUT, rel));
    avatars[String(f.label)] = rel;
  }

  const durationSec = Number((v.context as any)?.duration) || Math.round((cues.at(-1)?.endMs ?? 0) / 1000);
  const firstId = String(cues[0]?.id ?? "1");
  const midId = String(cues[Math.floor(cues.length / 2)]?.id ?? firstId);

  const data = {
    id: d.bvid,
    title: v.title,
    durationSec,
    video: d.file,
    summary: v.summary ?? "",
    speakers: (t.speakers ?? {}) as Record<string, string>,
    avatars,
    cues: cues.map((c) => ({
      id: String(c.id),
      speakerId: String(c.speakerId),
      startMs: c.startMs,
      endMs: c.endMs,
      text: c.text,
      ...(trMap[String(c.id)] ? { translation: trMap[String(c.id)] } : {}),
    })),
    chats: v.summary
      ? [
          { q: "这个视频讲了什么？", a: `${v.summary}\n\n（例：可以点 [[cue:${firstId}]] 或 [[cue:${midId}]] 回到原片对应位置。）` },
        ]
      : [],
  };
  await writeFile(join(OUT, "data", `${d.bvid}.json`), JSON.stringify(data, null, 2), "utf8");
  manifest.push({ id: d.bvid, title: v.title, video: d.file, data: `data/${d.bvid}.json`, durationSec });
  console.log(`✓ ${d.bvid} | cues ${cues.length} | avatars ${Object.keys(avatars).length} | summary ${v.summary ? "有" : "无"}`);
}

await writeFile(join(OUT, "data", "manifest.json"), JSON.stringify(manifest, null, 2), "utf8");
console.log("完成，输出目录：", OUT);
process.exit(0);
