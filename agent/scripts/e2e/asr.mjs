// 真实计费实验：对同一条公开短视频的两档原始 AAC 分别转写，不经过业务数据库。
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { selectASR } from '../../src/ai/asr/index.ts';
import { checkPublicVideo } from '../../src/video/public.ts';

const asr = selectASR(process.env);
const video = await checkPublicVideo('BV1mRsh6AETT:43738988856');
if (!video || video.duration > 90) throw new Error('样本不可用或超出 90 秒预算');
const headers = { Referer: 'https://www.bilibili.com/', 'User-Agent': 'Mozilla/5.0' };
const response = await fetch(`https://api.bilibili.com/x/player/playurl?bvid=${video.bvid}&cid=${video.cid}&fnval=4048&qn=80`, { headers });
const { data } = await response.json();
const tracks = data.dash.audio.filter(track => track.codecs.includes('mp4a')).sort((left, right) => left.bandwidth - right.bandwidth);
if (tracks[0]?.bandwidth === tracks.at(-1)?.bandwidth) throw new Error('缺少不同码率的 AAC 音轨');

const dir = await mkdtemp(join(tmpdir(), 'bili-asr-'));
try {
  console.log(asr.id, video.key, video.duration, '秒');
  for (const track of [tracks.at(-1), tracks[0]]) {
    const audio = await fetch(track.baseUrl || track.base_url, { headers, signal: AbortSignal.timeout(30000) });
    if (audio.status !== 200) throw new Error(`下载音轨 HTTP ${audio.status}`);
    const bytes = await audio.bytes();
    const path = join(dir, 'sample.m4a');
    await writeFile(path, bytes);
    const start = performance.now();
    const { cues } = await asr.transcribe(path);
    if (!cues.length) throw new Error('没有转写结果');
    const text = cues.map(cue => cue.text).join('');
    console.log({ kbps: Math.round(track.bandwidth / 1000), bytes: bytes.length, seconds: (performance.now() - start) / 1000,
      characters: text.length, speakers: new Set(cues.map(cue => cue.speakerId)).size, endMs: cues.at(-1).endMs });
    if (process.argv.includes('--text')) console.log(text);
  }
} finally {
  await rm(dir, { recursive: true, force: true });
}
