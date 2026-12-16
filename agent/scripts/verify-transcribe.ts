// 验证 2-2：直接对某个已上传音频的视频跑百炼转写，打印前几句。
// 用法：cd agent && BAILIAN_API_KEY=... node --env-file-if-exists=../.env scripts/verify-transcribe.ts <videoId>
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
