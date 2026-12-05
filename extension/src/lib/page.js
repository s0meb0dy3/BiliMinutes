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

// 按视频 key 找已打开的 B 站标签页，不要求它是当前活动页。
export async function findVideoTabId(videoKey) {
  const bvid = String(videoKey ?? "").split(":")[0];
  if (!bvid) return null;
  const tabs = await chrome.tabs.query({ url: `https://www.bilibili.com/video/${bvid}*` });
  return tabs[0]?.id ?? null;
}

// 聚焦已打开的原始视频；没有就新开一个标签页。
export async function openVideoTab(sourceUrl) {
  if (!sourceUrl) return;
  const bvid = sourceUrl.match(/\/video\/(BV[\w]+)/)?.[1];
  if (bvid) {
    const tabs = await chrome.tabs.query({ url: `https://www.bilibili.com/video/${bvid}*` });
    if (tabs[0]?.id) {
      await chrome.tabs.update(tabs[0].id, { active: true });
      return;
    }
  }
  await chrome.tabs.create({ url: sourceUrl });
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
        if (!key || (expectedKey && key !== expectedKey)) return null;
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

// 建会话时抓一次视频详情（含 UP 简介/认证），供后端 get_video_info 使用；轮询不要用它（会联网）
export async function getVideoDetails(tabId, expectedKey) {
  const [res] = await chrome.scripting.executeScript({
    target: { tabId },
    world: "MAIN",
    args: [expectedKey || null],
    func: async (expectedKey) => {
      const m = location.pathname.match(/\/video\/(BV[\w]+)/);
      const bvid = m && m[1];
      const v = window.__INITIAL_STATE__ && window.__INITIAL_STATE__.videoData;
      if (!bvid || !v || v.bvid !== bvid) throw new Error("未找到视频信息，请确认在 B 站视频页");
      const part = Number(new URL(location.href).searchParams.get("p") || 1);
      const page = (v.pages || []).find((p) => p.page === part);
      if (!page) throw new Error("未找到分P信息");
      const key = `${bvid}:${String(page.cid)}`;
      if (expectedKey && key !== expectedKey) throw new Error("页面视频已切换");
      const owner = v.owner || {};
      const out = {
        bvid,
        cid: String(page.cid),
        part,
        title: v.title,
        owner: owner.name || "",
        ownerMid: owner.mid ? String(owner.mid) : null,
        description: v.desc || "",
        duration: Number(page.duration) || Number(v.duration) || null,
        partTitle: page.part || "",
        key,
        url: `https://www.bilibili.com/video/${bvid}`,
      };
      // UP 主简介 / 认证（失败就跳过，不影响其它字段）
      if (owner.mid) {
        try {
          const r = await fetch(`https://api.bilibili.com/x/web-interface/card?mid=${encodeURIComponent(owner.mid)}`, { credentials: "include" });
          const j = await r.json();
          const card = j && j.data && j.data.card;
          if (card) {
            out.ownerBio = card.sign || "";
            out.ownerVerify = (card.Official && card.Official.title) || (card.official && card.official.title) || "";
          }
        } catch {
          /* ignore */
        }
      }
      return out;
    },
  });
  if (!res?.result) throw new Error("获取视频详情失败");
  return res.result;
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

// 释放页面里缓存的音频字节（上传/读取完成后调用，避免整段音频长期占页面内存）
export async function releaseAudio(tabId) {
  try {
    await chrome.scripting.executeScript({
      target: { tabId },
      world: "MAIN",
      func: () => {
        window.__vtAudio = null;
      },
    });
  } catch {
    /* 页面可能已切走，忽略 */
  }
}

// 在页面取到完整音频 Blob；expectedKey 传入页面脚本核对
export async function captureAudioBlob(tabId, expectedKey) {
  const info = await fetchAudioInfo(tabId, expectedKey);
  const parts = [];
  try {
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
  } finally {
    // 读完就释放页面里的整段音频，别让它一直占着标签页内存
    await releaseAudio(tabId);
  }
  return new Blob(parts, { type: info.type });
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
      if (!key) throw new Error("当前不是 B 站视频页");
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

// 在区间内每 1 秒截一帧（最多 21 帧），返回 [{ timeMs, dataUrl }]；sentinel 核对页面视频
export async function captureFrames(tabId, expectedKey, startMs, endMs) {
  const times = [];
  for (let t = startMs; t <= endMs && times.length < 21; t += 1000) times.push(Math.round(t));

  const [res] = await chrome.scripting.executeScript({
    target: { tabId },
    world: "MAIN",
    args: [expectedKey || null, times],
    func: async (expectedKey, times) => {
      const readKey = () => {
        const m = location.pathname.match(/\/video\/(BV[\w]+)/);
        const bvid = m && m[1];
        const v = window.__INITIAL_STATE__ && window.__INITIAL_STATE__.videoData;
        const part = Number(new URL(location.href).searchParams.get("p") || 1);
        const page = v && (v.pages || []).find((p) => p.page === part);
        return bvid && page ? { bvid, cid: String(page.cid), key: `${bvid}:${String(page.cid)}` } : null;
      };
      const cur = readKey();
      if (!cur) throw new Error("当前不是 B 站视频页");
      if (expectedKey && cur.key !== expectedKey) throw new Error("页面视频已切换");

      const video = document.querySelector(".bpx-player-video-wrap video") || document.querySelector("video");
      if (!video || !video.videoWidth || !Number.isFinite(video.duration)) throw new Error("播放器尚未就绪");

      const resume = { time: video.currentTime, paused: video.paused };
      video.pause();
      const canvas = document.createElement("canvas");
      const w = Math.min(video.videoWidth, 640);
      canvas.width = w;
      canvas.height = Math.round((video.videoHeight * w) / video.videoWidth);
      const ctx = canvas.getContext("2d");

      const seek = (seconds) =>
        new Promise((resolve, reject) => {
          if (!video.seeking && Math.abs(video.currentTime - seconds) <= 0.01) return resolve();
          const cleanup = () => {
            clearTimeout(timer);
            video.removeEventListener("seeked", done);
          };
          const done = () => { cleanup(); resolve(); };
          const timer = setTimeout(() => { cleanup(); reject(new Error("画面定位超时")); }, 4000);
          video.addEventListener("seeked", done, { once: true });
          video.currentTime = seconds;
        });

      const frames = [];
      const last = Math.max(0, video.duration - 0.05);
      try {
        for (const ms of times) {
          try {
            await seek(Math.min(ms / 1000, last));
          } catch {
            continue;
          }
          ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
          frames.push({ timeMs: Math.round(video.currentTime * 1000), dataUrl: canvas.toDataURL("image/jpeg", 0.72) });
        }
      } finally {
        const after = readKey();
        if (after && (!expectedKey || after.key === expectedKey)) {
          video.currentTime = resume.time;
          if (!resume.paused) video.play().catch(() => {});
        }
      }
      return frames;
    },
  });
  if (!Array.isArray(res?.result)) throw new Error("采帧失败");
  return res.result;
}

