// 在 B 站页面 MAIN world 里读视频信息、抓音轨（带期望视频 key 校验，防止 A/B 串音频）。
// 用 chrome.scripting.executeScript 直接注入函数，省掉 content script + 消息中转。
// 页面是 SPA，每次都现读 location 和 window.__INITIAL_STATE__。

// 取当前活动标签页；若在 B 站视频页则返回 { context, tabId }
export async function getActiveVideoContext() {
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  if (!tab?.id || !tab.url || !/bilibili\.com\/video\//.test(tab.url)) return null;
  const [res] = await chrome.scripting.executeScript({
    target: { tabId: tab.id },
    world: "MAIN",
    func: () => {
      const m = location.pathname.match(/\/video\/(BV[\w]+)/);
      const bvid = m && m[1];
      const v = window.__INITIAL_STATE__ && window.__INITIAL_STATE__.videoData;
      if (!bvid || !v || v.bvid !== bvid) return null;
      const part = Number(new URL(location.href).searchParams.get("p") || 1);
      const page = (v.pages || []).find((p) => p.page === part);
      if (!page) return null;
      return {
        bvid,
        cid: String(page.cid),
        part,
        title: v.title,
        owner: (v.owner && v.owner.name) || "",
        key: `${bvid}:${page.cid}`,
        url: `https://www.bilibili.com/video/${bvid}`,
      };
    },
  });
  const context = res?.result;
  if (!context) return null;
  return { context, tabId: tab.id };
}

// 在页面里 fetch 音轨并缓存到 window.__vtAudio；expectedKey 用于核对“是不是同一个视频”
async function fetchAudioInfo(tabId, expectedKey) {
  const [res] = await chrome.scripting.executeScript({
    target: { tabId },
    world: "MAIN",
    args: [expectedKey || null],
    func: async (expectedKey) => {
      const readKey = () => {
        const m = location.pathname.match(/\/video\/(BV[\w]+)/);
        const bvid = m && m[1];
        const v = window.__INITIAL_STATE__ && window.__INITIAL_STATE__.videoData;
        const part = Number(new URL(location.href).searchParams.get("p") || 1);
        const page = v && (v.pages || []).find((p) => p.page === part);
        return bvid && page ? { bvid, cid: String(page.cid), key: `${bvid}:${page.cid}` } : null;
      };

      const cur = readKey();
      if (!cur) throw new Error("未找到视频信息，请确认在 B 站视频页");
      // 抓之前核对：页面视频必须是期望的那个（防止 A 的会话拿到 B 的音频）
      if (expectedKey && cur.key !== expectedKey) throw new Error(`页面视频已切换（期望 ${expectedKey}，实际 ${cur.key}）`);

      const api = new URL("https://api.bilibili.com/x/player/playurl");
      api.search = new URLSearchParams({ bvid: cur.bvid, cid: cur.cid, fnval: "4048", fnver: "0", qn: "80", fourk: "1" });
      const info = await fetch(api, { credentials: "include" });
      const j = await info.json();
      const audios = (j.data && j.data.dash && j.data.dash.audio) || [];
      const a = audios.filter((x) => /mp4a/.test(x.codecs || "")).sort((x, y) => y.bandwidth - x.bandwidth)[0] || audios[0];
      if (!a) throw new Error("当前视频没有可访问的音轨");
      const media = await fetch(a.baseUrl || a.base_url);
      if (!media.ok) throw new Error(`音频下载失败（HTTP ${media.status}）`);
      window.__vtAudio = new Uint8Array(await media.arrayBuffer());

      // 抓之后再核对一次：期间切走了就作废
      const after = readKey();
      if (expectedKey && (!after || after.key !== expectedKey)) throw new Error("音频获取期间视频已切换，已取消");
      return { type: media.headers.get("content-type") || "audio/mp4", size: window.__vtAudio.length };
    },
  });
  if (!res?.result) throw new Error("获取音频失败");
  return res.result;
}

// 从页面缓存里取一段（base64），分片避免单次消息过大
async function readChunk(tabId, offset, size) {
  const [res] = await chrome.scripting.executeScript({
    target: { tabId },
    world: "MAIN",
    args: [offset, size],
    func: (offset, size) => {
      const buf = window.__vtAudio;
      if (!buf) throw new Error("音频缓存已失效");
      const slice = buf.subarray(offset, offset + size);
      let bin = "";
      for (let i = 0; i < slice.length; i += 0x8000) bin += String.fromCharCode(...slice.subarray(i, i + 0x8000));
      return { base64: btoa(bin), done: offset + slice.length >= buf.length };
    },
  });
  if (!res?.result) throw new Error("读取音频分片失败");
  return res.result;
}

// 在页面取到完整音频 Blob；expectedKey 传入页面脚本核对
export async function captureAudioBlob(tabId, expectedKey) {
  const info = await fetchAudioInfo(tabId, expectedKey);
  const parts = [];
  let offset = 0;
  const CHUNK = 4 * 1024 * 1024;
  while (offset < info.size) {
    const { base64, done } = await readChunk(tabId, offset, CHUNK);
    const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
    if (!bytes.length) throw new Error("音频分片为空");
    parts.push(bytes);
    offset += bytes.length;
    if (done) break;
  }
  return new Blob(parts, { type: info.type });
}
