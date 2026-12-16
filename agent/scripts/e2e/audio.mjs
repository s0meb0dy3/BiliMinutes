// 独立测试当前网络出口能否以游客身份读取完整音轨，不加载 .env，不保存媒体或打印签名地址。
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { pipeline } from 'node:stream/promises';

const samples = ['BV1mRsh6AETT', 'BV1oW411h7Ea', 'BV1jzWL6NE4y'];
const decode = process.argv.includes('--decode');
const headers = { Referer: 'https://www.bilibili.com/', 'User-Agent': 'Mozilla/5.0' };

async function api(path) {
  const response = await fetch(`https://api.bilibili.com/x/${path}`, { headers, signal: AbortSignal.timeout(8000) });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const body = await response.json();
  if (body.code !== 0) throw new Error(`B 站 code=${body.code}`);
  return body.data;
}

// 可选的全程解码检查：只读取 ffmpeg 汇报的进度，不输出音频文件。
async function decodeSeconds(stream) {
  const child = spawn('ffmpeg', ['-v', 'error', '-xerror', '-progress', 'pipe:1', '-i', 'pipe:0', '-map', '0:a:0', '-f', 'null', '-'],
    { stdio: ['pipe', 'pipe', 'inherit'] });
  let progress = '';
  child.stdout.on('data', chunk => { progress += chunk; });
  const [[code]] = await Promise.all([once(child, 'close'), pipeline(stream, child.stdin)]);
  if (code !== 0) throw new Error(`ffmpeg 退出码 ${code}`);
  return Number([...progress.matchAll(/^out_time_us=(\d+)/gm)].at(-1)?.[1]) / 1e6;
}

for (const bvid of samples) {
  let stage = '视频资料';
  try {
    const view = await api(`web-interface/view?bvid=${bvid}`);
    const { cid, duration } = view.pages[0];
    stage = '游客播放';
    const play = await api(`player/playurl?bvid=${bvid}&cid=${cid}&fnval=4048&qn=80`);
    const track = play.dash?.audio?.filter(item => item.codecs.includes('mp4a')).sort((left, right) => right.bandwidth - left.bandwidth)[0];
    if (!track || play.is_preview || !(play.timelength >= duration * 1000 - 1000)) throw new Error('没有完整的 AAC 音轨');

    stage = '音轨下载';
    const response = await fetch(track.baseUrl || track.base_url, { headers, signal: AbortSignal.timeout(120_000) });
    if (response.status !== 200) throw new Error(`HTTP ${response.status}`);
    const hash = createHash('sha256');
    let bytes = 0;
    async function* chunks() {
      for await (const chunk of response.body) {
        bytes += chunk.length;
        hash.update(chunk);
        yield chunk;
      }
    }
    let seconds;
    if (decode) {
      stage = '音轨下载与解码';
      seconds = await decodeSeconds(chunks());
    } else {
      for await (const chunk of chunks()) { /* 只计数和校验，不保存文件 */ }
    }
    if (!bytes || bytes !== Number(response.headers.get('content-length'))) throw new Error('无法确认下载字节数');
    if (decode && !(Math.abs(seconds - duration) <= 2)) throw new Error(`解码 ${seconds}s，与视频 ${duration}s 不符`);
    console.log(`${bvid}:${cid} 视频 ${duration}s，下载 ${bytes} 字节，${decode ? `解码 ${seconds.toFixed(2)}s` : '未解码'}，SHA256 ${hash.digest('hex')}`);
  } catch (error) {
    console.error(`${bvid} ${stage}：${error.cause?.code ?? error.message}`);
    process.exitCode = 1;
  }
}
