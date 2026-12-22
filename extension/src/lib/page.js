// 在 B 站页面 MAIN world 里读视频信息、抓音轨（带期望视频 key 校验，防止 A/B 串音频）。
// 用 chrome.scripting.executeScript 直接注入函数，省掉 content script + 消息中转。
// 页面是 SPA，每次都现读 location 和 window.__INITIAL_STATE__。

// 取当前活动标签页；若在 B 站视频页则返回 { context, tabId }
export async function getActiveVideoContext() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id || !tab.url || !/bilibili\.com\/video\//.test(tab.url)) return null;
  return readVideoContext(tab.id);
}

async function readVideoContext(tabId) {
  const [res] = await chrome.scripting.executeScript({
    target: { tabId },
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
        url: `https://www.bilibili.com/video/${bvid}${part > 1 ? `?p=${part}` : ""}`,
      };
    },
  });
  const context = res?.result;
  if (!context) return null;
  return { context, tabId };
}

// 按视频 key 找已打开的 B 站标签页，不要求它是当前活动页。
export async function findVideoTabId(videoKey) {
  const bvid = String(videoKey ?? "").split(":")[0];
  if (!bvid) return null;
  const tabs = await chrome.tabs.query({ currentWindow: true, url: `https://www.bilibili.com/video/${bvid}*` });
  // 同一 BV 可以同时打开多个分 P，必须按完整的 BV:CID 选择。
  for (const tab of tabs) {
    const page = await readVideoContext(tab.id).catch(() => null);
    if (page?.context.key === videoKey) return tab.id;
  }
  return null;
}

// 聚焦已打开的原始视频；没有就新开一个标签页。
export async function openVideoTab(videoKey, part) {
  const tabId = await findVideoTabId(videoKey);
  if (tabId) {
    await chrome.tabs.update(tabId, { active: true });
    return;
  }
  const bvid = videoKey.split(":")[0];
  const suffix = part > 1 ? "?p=" + Number(part) : "";
  await chrome.tabs.create({ url: "https://www.bilibili.com/video/" + bvid + suffix });
}

// 读当前播放进度（毫秒），用于转写页高亮跟随；expectedKey 核对同一个视频
export async function getPlayback(tabId, expectedKey) {
  try {
    const [res] = await chrome.scripting.executeScript({
      target: { tabId },
      world: "MAIN",
      args: [expectedKey || null],
      func: (expectedKey) => {
        const m = location.pathname.match(/\/video\/(BV[\w]+)/);
        const bvid = m && m[1];
        const v = window.__INITIAL_STATE__ && window.__INITIAL_STATE__.videoData;
        const part = Number(new URL(location.href).searchParams.get("p") || 1);
        const page = v && (v.pages || []).find((p) => p.page === part);
        const key = bvid && page ? `${bvid}:${String(page.cid)}` : null;
        if (!key || v.bvid !== bvid || (expectedKey && key !== expectedKey)) return null;
        const video = document.querySelector(".bpx-player-video-wrap video") || document.querySelector("video");
        if (!video) return null;
        return { timeMs: Math.round(video.currentTime * 1000), paused: video.paused };
      },
    });
    return res?.result ?? null;
  } catch {
    return null;
  }
}

// 同一个标签页可以并行分析不同视频。分片、清理只操作本次采集的缓存。
async function fetchAudioInfo(tabId, expectedKey, cacheKey) {
  const [res] = await chrome.scripting.executeScript({
    target: { tabId },
    world: "MAIN",
    args: [expectedKey, cacheKey, import.meta.env.VITE_AUDIO_QUALITY === 'high'],
    func: async (expectedKey, cacheKey, highQuality) => {
      const readKey = () => {
        const m = location.pathname.match(/\/video\/(BV[\w]+)/);
        const bvid = m && m[1];
        const v = window.__INITIAL_STATE__ && window.__INITIAL_STATE__.videoData;
        const part = Number(new URL(location.href).searchParams.get("p") || 1);
        const page = v && (v.pages || []).find((p) => p.page === part);
        return bvid && v?.bvid === bvid && page ? { bvid, cid: String(page.cid), key: `${bvid}:${page.cid}` } : null;
      };

      const cur = readKey();
      if (!cur) throw new Error("未找到视频信息，请确认在 B 站视频页");
      // 抓之前核对：页面视频必须是期望的那个（防止 A 的会话拿到 B 的音频）
      if (expectedKey && cur.key !== expectedKey) throw new Error(`页面视频已切换（期望 ${expectedKey}，实际 ${cur.key}）`);

      const api = new URL("https://api.bilibili.com/x/player/playurl");
      api.search = new URLSearchParams({ bvid: cur.bvid, cid: cur.cid, fnval: "4048", fnver: "0", qn: "80", fourk: "1" });
      // 与后端的游客可播放性检查一致，不用个人会员权限获取共享音轨。
      const info = await fetch(api, { credentials: "omit" });
      const j = await info.json();
      const audios = (j.data && j.data.dash && j.data.dash.audio) || [];
      const tracks = audios.filter(track => /mp4a/.test(track.codecs || '')).sort((left, right) => left.bandwidth - right.bandwidth);
      // 语音默认选至少 64 kbps 的最小 AAC，保留高音质构建开关。
      const track = (!highQuality && tracks.find(item => item.bandwidth >= 64000)) || tracks.at(-1);
      if (!track || j.data.is_preview) throw new Error("当前视频没有完整的游客音轨");
      const media = await fetch(track.baseUrl || track.base_url, { credentials: 'omit' });
      if (media.status !== 200) throw new Error(`音频下载失败（HTTP ${media.status}）`);
      const bytes = new Uint8Array(await media.arrayBuffer());

      // 抓之后再核对一次：期间切走了就作废
      const after = readKey();
      if (expectedKey && (!after || after.key !== expectedKey)) throw new Error("音频获取期间视频已切换，已取消");
      window[cacheKey] = bytes;
      return { type: media.headers.get("content-type") || "audio/mp4", size: bytes.length };
    },
  });
  if (!res?.result) throw new Error("获取音频失败");
  return res.result;
}

// 从页面缓存里取一段（base64），分片避免单次消息过大
async function readChunk(tabId, cacheKey, offset, size) {
  const [res] = await chrome.scripting.executeScript({
    target: { tabId },
    world: "MAIN",
    args: [cacheKey, offset, size],
    func: (cacheKey, offset, size) => {
      const buf = window[cacheKey];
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

// 释放页面里缓存的音频字节（上传/读取完成后调用，避免整段音频长期占页面内存）
async function releaseAudio(tabId, cacheKey) {
  try {
    await chrome.scripting.executeScript({
      target: { tabId },
      world: "MAIN",
      args: [cacheKey],
      func: key => { delete window[key]; },
    });
  } catch {
    /* 页面可能已切走，忽略 */
  }
}

// 在页面取到完整音频 Blob；expectedKey 传入页面脚本核对
export async function captureAudioBlob(tabId, expectedKey) {
  const cacheKey = `__vtAudio_${crypto.randomUUID()}`;
  const info = await fetchAudioInfo(tabId, expectedKey, cacheKey);
  const parts = [];
  try {
    let offset = 0;
    const CHUNK = 4 * 1024 * 1024;
    while (offset < info.size) {
      const { base64, done } = await readChunk(tabId, cacheKey, offset, CHUNK);
      const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
      if (!bytes.length) throw new Error("音频分片为空");
      parts.push(bytes);
      offset += bytes.length;
      if (done) break;
    }
  } finally {
    // 读完就释放页面里的整段音频，别让它一直占着标签页内存
    await releaseAudio(tabId, cacheKey);
  }
  const blob = new Blob(parts, { type: info.type });
  if (!blob.size || blob.size !== info.size) throw new Error('音频分片不完整');
  return blob;
}

// 点击转写句子/引用时，让 B 站页面跳到指定时间播放；先核对页面视频是不是同一个
export async function seekVideo(tabId, expectedKey, milliseconds, play = true) {
  const [res] = await chrome.scripting.executeScript({
    target: { tabId },
    world: "MAIN",
    args: [expectedKey || null, milliseconds, play],
    func: (expectedKey, milliseconds, play) => {
      const m = location.pathname.match(/\/video\/(BV[\w]+)/);
      const bvid = m && m[1];
      const v = window.__INITIAL_STATE__ && window.__INITIAL_STATE__.videoData;
      const part = Number(new URL(location.href).searchParams.get("p") || 1);
      const page = v && (v.pages || []).find((p) => p.page === part);
      const key = bvid && page ? `${bvid}:${String(page.cid)}` : null;
      if (!key || v.bvid !== bvid) throw new Error("当前不是 B 站视频页");
      if (expectedKey && key !== expectedKey) throw new Error("当前页面不是该会话的视频");
      const video = document.querySelector(".bpx-player-video-wrap video") || document.querySelector("video");
      if (!video) throw new Error("播放器尚未就绪");
      const seconds = milliseconds / 1000;
      // B 站播放器内部维护了缓冲和跳转状态，优先走它自己的 seek。
      if (window.player && typeof window.player.seek === "function") {
        window.player.seek(seconds);
        if (play && typeof window.player.play === "function") window.player.play();
      } else {
        video.currentTime = seconds;
        if (play) video.play().catch(() => {});
      }
      return true;
    },
  });
  if (!res?.result) throw new Error("跳转失败");
  return res.result;
}

