import { computed, onUnmounted, ref, shallowRef, watch, type Ref } from 'vue';
import { apiFetch, apiJson, readEvents } from '../api';
import type { Conversation, Transcript, Video } from '../types';
import { captureFaces, uploadAudio } from './media';

// 分析连接可以跨会话继续工作，只有当前阅读的视频需要轮询。
export function useVideo(current: Ref<Conversation | null>, notify: (message: string) => void) {
  const runs = new Map<string, AbortController>();
  const video = shallowRef<Video>();
  const readError = ref('');
  const transcript = shallowRef<Transcript>();
  const cueMap = computed(() => new Map(transcript.value?.cues.map(cue => [cue.id, cue.startMs])));
  const revision = ref(0);
  const videoId = computed(() => current.value?.videoId);
  const refresh = () => { revision.value++; };

  watch(videoId, () => {
    video.value = undefined;
    readError.value = '';
    transcript.value = undefined;
  }, { flush: 'sync' });

  watch([videoId, revision], ([id], _, cleanup) => {
    if (!id) return;
    const controller = new AbortController();
    const { signal } = controller;
    let timer: number;
    let failures = 0;
    cleanup(() => { controller.abort(); clearTimeout(timer); });

    const poll = async () => {
      try {
        const path = `/videos/${id}`;
        const data: Video = (await apiJson(path, { signal })).video;
        if (signal.aborted) return;
        const running = runs.has(id) || data.analysisStatus === 'running';
        // 仅在逐字稿首次可用、或说话人信息发布后加载。聊天也使用这份索引。
        if (data.hasTranscript && (!transcript.value || data.summary !== video.value?.summary)) {
          const latest: Transcript = (await apiJson(`${path}/transcript`, { signal })).transcript;
          if (signal.aborted) return;
          transcript.value = latest;
        }
        failures = 0;
        readError.value = '';
        video.value = running ? { ...data, analysisStatus: 'running' } : data;
        if (running) timer = window.setTimeout(poll, 1200);
      } catch (error) {
        if (signal.aborted) return;
        const status = (error as { status?: number }).status;
        if (status && status < 500) { readError.value = (error as Error).message; return; }
        readError.value = '连接中断，正在重新获取视频状态…';
        timer = window.setTimeout(poll, Math.min(1000 * 2 ** failures++, 15000));
      }
    }
    void poll();
  }, { immediate: true });

  async function analyze(id: string, tabId: number) {
    if (runs.has(id)) return;
    const controller = new AbortController();
    const { signal } = controller;
    const report = (message: string) => { if (!signal.aborted && videoId.value === id) notify(message); };
    runs.set(id, controller);
    if (id === videoId.value) refresh();
    try {
      const response = await apiFetch(`/videos/${id}/analyze`, { method: 'POST', signal: controller.signal });
      for await (const event of readEvents(response)) {
        if (event.type === 'need_audio') await uploadAudio(event, tabId, signal).catch(error => report(String(error)));
        if (event.type === 'capture_faces') await captureFaces(event, tabId, signal);
        if (event.type === 'error') report(event.message);
      }
    } catch (error) {
      report(`分析失败：${error}`);
    } finally {
      runs.delete(id);
      if (id === videoId.value) refresh();
    }
  }

  onUnmounted(() => runs.forEach(controller => controller.abort()));
  return { video, transcript, cueMap, analyze, refresh, readError };
}
