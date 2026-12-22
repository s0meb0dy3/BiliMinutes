// 在 DEV 中转写已上传的音频。未命中缓存时会调用计费模型并保存逐字稿。
// 用法：docker exec bili-minutes-dev-app-1 node scripts/verify-transcribe.ts <videoId>
import { ensureTranscript } from "../src/video/transcript.ts";
import { pool } from "../src/db/index.ts";

const videoId = process.argv[2];
if (!videoId) {
  console.error("用法: node scripts/verify-transcribe.ts <videoId>");
  process.exit(1);
}

try {
  const r = await ensureTranscript(videoId);
  console.log(`cached=${r.cached}  cues=${r.cues.length}  speakers=${JSON.stringify(r.speakerIds)}`);
  for (const c of r.cues.slice(0, 10)) {
    console.log(`  [spk${c.speakerId}] ${c.startMs}-${c.endMs}ms  ${c.text}`);
  }
} catch (e) {
  console.error("失败:", (e as Error).message);
  process.exitCode = 1;
} finally {
  await pool.end();
}
