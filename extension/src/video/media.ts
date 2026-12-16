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

export async function captureFaces(request: MediaRequest & { startMs: number; endMs: number }, tabId: number, signal: AbortSignal) {
  const { videoId, videoKey, requestId, startMs, endMs } = request;
  const path = `/videos/${videoId}/faces`;
  try {
    const { detectAndCrop } = await import('../lib/face.js');
    const times = [];
    for (let ms = startMs; ms <= endMs && times.length < 21; ms += 1000) times.push(ms);
    const frames = await captureFrames(tabId, videoKey, times, 640);
    const result = await detectAndCrop(frames);
    await apiJson(path, { method: 'POST', body: { requestId, frames: result.frames }, signal });
  } catch (error) {
    if (!signal.aborted) await apiJson(path, { method: 'POST', body: { requestId, error: String(error) }, signal });
  }
}

// 聊天只使用提问时的标签页。大图用于本轮模型理解，历史只保存预览图。
export async function captureVideo(request: MediaRequest & { times: number[] }, tabId: number, signal: AbortSignal) {
  const { videoId, videoKey, requestId, times } = request;
  const path = `/videos/${videoId}/frames`;
  try {
    const captured: { timeMs: number; dataUrl: string }[] = await captureFrames(tabId, videoKey, times, 1280);
    const frames = await Promise.all(captured.map(async ({ timeMs, dataUrl }) => {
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
    await apiJson(path, { method: 'POST', body: { requestId, frames }, signal });
  } catch (error) {
    if (!signal.aborted) await apiJson(path, { method: 'POST', body: { requestId, error: String(error) }, signal });
  }
}
