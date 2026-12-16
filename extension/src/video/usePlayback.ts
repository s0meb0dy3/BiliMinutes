import { computed, onUnmounted, shallowRef } from 'vue';
import { getActiveVideoContext, seekVideo, getPlayback } from '../lib/page.js';

// 浏览器换页只更新当前页面，不改变正在阅读的会话。
export function usePlayback() {
  const page = shallowRef<Awaited<ReturnType<typeof getActiveVideoContext>>>();
  const position = shallowRef<{ key: string; ms: number }>();
  const context = computed(() => page.value?.context);
  let revision = 0;
  let reading = 0;
  async function update() {
    const request = ++revision;
    const active = await getActiveVideoContext().catch(() => null);
    if (request !== revision) return null;
    if (active?.tabId !== page.value?.tabId || active?.context.key !== context.value?.key) {
      reading++;
      position.value = undefined;
    }
    page.value = active;
    return active;
  }
  // 页面卸载或 SPA 切 P 时，先撤掉旧快照，再异步识别新页面。
  function changed() {
    reading++;
    page.value = undefined;
    position.value = undefined;
    void update();
  }
  function updated(_id: number, info: { url?: string; status?: string }, tab: chrome.tabs.Tab) {
    if (tab.active && (info.url || info.status === 'loading')) changed();
    else if (tab.active && info.status === 'complete') void update();
  }
  function removed(id: number) {
    if (page.value?.tabId === id) changed();
  }
  void update();
  const poll = window.setInterval(() => { if (!document.hidden) void update(); }, 1500);
  chrome.tabs.onActivated.addListener(changed);
  chrome.tabs.onUpdated.addListener(updated);
  chrome.tabs.onRemoved.addListener(removed);
  onUnmounted(() => {
    clearInterval(poll);
    chrome.tabs.onActivated.removeListener(changed);
    chrome.tabs.onUpdated.removeListener(updated);
    chrome.tabs.onRemoved.removeListener(removed);
  });

  async function seek(key: string, ms: number) {
    const active = await getActiveVideoContext();
    if (active?.context.key !== key) throw new Error('请先打开正在阅读的视频');
    await seekVideo(active.tabId, key, ms, true);
  }

  async function sync(key: string) {
    const request = ++reading;
    const active = page.value;
    if (!active || key !== active.context.key) return;
    const progress = await getPlayback(active.tabId, key);
    if (request === reading) position.value = progress ? { key, ms: progress.timeMs } : undefined;
  }
  return { page, context, position, seek, sync };
}
