import { apiJson, apiUpload } from '../api';
import { captureAudioBlob, findVideoTabId } from '../lib/page.js';
import { captureFrames } from './frames.js';
import type { MediaRequest } from '../types';

// 聊天和分析都可能请求音频。即使找不到标签页，也要结束本次等待。
export async function uploadAudio({ videoId, videoKey, requestId }: MediaRequest, tabId: number | undefined, signal: AbortSignal) {
  const path = `/videos/${videoId}/audio`;
  try {
    const target = tabId ?? await findVideoTabId(videoKey);
    if (!target) throw new Error('请先打开该视频页面');
    const blob = await captureAudioBlob(target, videoKey);
    await apiUpload(path, blob, 'audio/mp4', requestId, signal);
  } catch (error) {
    if (signal.aborted) return;
    await apiJson(`${path}/abort`, { method: 'POST', body: { requestId }, signal }).catch(() => {});
    throw error;
  }
}

// 一次采集只回调一次。请求过期或网络中断时，由服务端结束这一步，不打断回答流。
async function sendCapture(path: string, requestId: string, signal: AbortSignal, capture: () => Promise<unknown[]>) {
  const body = await capture().then(frames => ({ requestId, frames }), error => ({ requestId, error: String(error) }));
  if (signal.aborted) return;
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(10000)]);
  await apiJson(path, { method: 'POST', body, signal: deadline }).catch(() => {});
}

export async function captureFaces(request: MediaRequest & { startMs: number; endMs: number; batch: number }, tabId: number, signal: AbortSignal) {
  const { videoId, videoKey, requestId, startMs, endMs } = request;
  return sendCapture(`/videos/${videoId}/faces`, requestId, signal, async () => {
    const { detectAndCrop } = await import('../lib/face.js');
    const times = [];
    for (let ms = startMs; ms <= endMs && times.length < 21; ms += 1000) times.push(ms);
    const frames = await captureFrames(tabId, videoKey, times, 640);
    return (await detectAndCrop(frames, request.batch)).frames;
  });
}

// 聊天只使用提问时的标签页。大图用于本轮模型理解，历史只保存预览图。
export async function captureVideo(request: MediaRequest & { times: number[] }, tabId: number, signal: AbortSignal) {
  const { videoId, videoKey, requestId, times } = request;
  return sendCapture(`/videos/${videoId}/frames`, requestId, signal, async () => {
    const captured: { timeMs: number; dataUrl: string }[] = await captureFrames(tabId, videoKey, times, 1280);
    return Promise.all(captured.map(async ({ timeMs, dataUrl }) => {
      const image = new Image();
      image.src = dataUrl;
      await image.decode();
      const canvas = document.createElement('canvas');
      const scale = Math.min(1, 280 / Math.max(image.width, image.height));
      canvas.width = Math.round(image.width * scale);
      canvas.height = Math.round(image.height * scale);
      canvas.getContext('2d')!.drawImage(image, 0, 0, canvas.width, canvas.height);
      return { timeMs, image: dataUrl.split(',')[1], preview: canvas.toDataURL('image/jpeg', 0.75).split(',')[1] };
    }));
  });
}
