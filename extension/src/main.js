// 入口：登录门卫 → 主界面。单一聊天入口：直接跟 Agent 说话；
// 在视频页，第一条消息时才把「当前视频」绑定到会话，工具常驻、由 Agent 自己决定调用。
import { getToken, clearToken, apiJson, apiUpload, Unauthorized } from "./api.js";
import { setupAuth } from "./views/auth.js";
import { setupConversations } from "./views/conversations.js";
import { createChatView } from "./views/chat.js";
import { createTranscriptView } from "./views/transcript.js";
import { getActiveVideoContext, getVideoDetails, getPlayback, captureAudioBlob, captureFrames, seekVideo } from "./lib/page.js";
import { detectAndCrop } from "./lib/face.js";

const authEl = document.querySelector("#auth");
const appEl = document.querySelector("#app");
const meAvatar = document.querySelector("#me-avatar");
const meEmail = document.querySelector("#me-email");
const rightTitle = document.querySelector("#right-title");
const rightVideo = document.querySelector("#right-video");
const rightTabs = document.querySelector("#right-tabs");
const rightBody = document.querySelector("#right-body");
const logoutBtn = document.querySelector("#logout");
const tabChat = document.querySelector("#tab-chat");
const tabSummary = document.querySelector("#tab-summary");
const tabTranscript = document.querySelector("#tab-transcript");

let current = null; // 当前打开的会话（草稿时为 null）
let view = "chat";
let pageVideo = null; // 当前页面视频 { bvid,cid,title,key,url,... }
let pageVideoKey = null;
let currentTabId = null;

let convView;

// 点击句子/引用 → 跳到 B 站页面对应时间播放（先核对是不是同一个视频）
async function seekTo(ms) {
  if (!current?.videoId) return;
  try {
    const r = await getActiveVideoContext();
    if (!r) throw new Error("请先切到该视频页面");
    if (current.videoKey && r.context.key !== current.videoKey) throw new Error("当前页面不是本会话的视频");
    await seekVideo(r.tabId, current.videoKey || r.context.key, ms, true);
  } catch (err) {
    alert("跳转失败：" + err.message);
  }
}

// 服务端要采帧检测人脸 → 扩展在页面截帧、本地检测/裁头像后回传
async function captureFacesFor({ requestId, videoId, videoKey, startMs, endMs }) {
  try {
    if (!currentTabId) throw new Error("没有可用的标签页");
    const frames = await captureFrames(currentTabId, videoKey, startMs, endMs);
    const result = await detectAndCrop(frames);
    await apiJson(`/videos/${videoId}/faces`, { method: "POST", body: { requestId, frames: result.frames } });
  } catch (err) {
    await apiJson(`/videos/${videoId}/faces`, { method: "POST", body: { requestId, error: String(err?.message ?? err) } }).catch(() => {});
  }
}

const chatView = createChatView({
  titleEl: rightTitle,
  bodyEl: rightBody,
  onSeek: seekTo,
  onCaptureFaces: captureFacesFor,
  // 草稿首条消息：现读一次页面并固定快照；在视频页则建/复用视频→建带 videoId 的会话
  onCreateConversation: async (title) => {
    const fresh = await getActiveVideoContext().catch(() => null);
    if (fresh?.context) {
      currentTabId = fresh.tabId;
      // 建会话时抓一次更全的视频详情（含 UP 简介/认证），供 get_video_info 使用
      const snap = await getVideoDetails(fresh.tabId, fresh.context.key).catch(() => fresh.context);
      pageVideo = snap;
      pageVideoKey = snap.key;
      const { video } = await apiJson("/videos", { method: "POST", body: { sourceUrl: snap.url, context: snap } });
      const data = await apiJson("/conversations", {
        method: "POST",
        body: { videoId: video.id, title: (snap.title || title).slice(0, 16) },
      });
      const conv = { ...data.conversation, videoKey: snap.key, videoTitle: snap.title };
      current = conv;
      rightTabs.hidden = false;
      await convView.refresh();
      convView.setActive(conv.id);
      updateHint();
      return conv;
    }
    // 非视频页 / 读取失败 → 普通会话
    const conv = await convView.create(title);
    current = conv;
    rightTabs.hidden = false;
    updateHint();
    return conv;
  },
  // 服务端缺音频 → 扩展抓当前页面音频上传（带期望 key，抓取前/后核对，避免 A/B 串音频）
  onNeedAudio: async (videoId, videoKey) => {
    if (!currentTabId) {
      await apiJson(`/videos/${videoId}/audio/abort`, { method: "POST" }).catch(() => {});
      throw new Error("当前没有可用的标签页");
    }
    try {
      const blob = await captureAudioBlob(currentTabId, videoKey);
      await apiUpload(`/videos/${videoId}/audio`, blob, "audio/mp4");
    } catch (err) {
      await apiJson(`/videos/${videoId}/audio/abort`, { method: "POST" }).catch(() => {});
      throw err;
    }
  },
});

// 转写页视图（独立管理右栏内容）
const transcriptView = createTranscriptView({ bodyEl: rightBody, onSeek: seekTo });

convView = setupConversations({
  onSelect: (conv) => {
    current = conv;
    showView("chat");
    updateHint();
  },
  onNew: () => startNewChat(),
});

function showAuth() {
  appEl.hidden = true;
  authEl.hidden = false;
}

function showEmpty(text) {
  rightBody.replaceChildren();
  const div = document.createElement("div");
  div.className = "right-empty";
  div.textContent = text;
  rightBody.append(div);
}

function showText(text) {
  rightBody.replaceChildren();
  const div = document.createElement("div");
  div.className = "reader";
  div.textContent = text;
  rightBody.append(div);
}

function applyTabs() {
  tabChat.classList.toggle("active", view === "chat");
  tabSummary.classList.toggle("active", view === "summary");
  tabTranscript.classList.toggle("active", view === "transcript");
}

async function renderSummary() {
  rightTitle.textContent = "总结";
  if (!current?.videoId) return showEmpty("这个会话没有关联视频");
  try {
    const { video } = await apiJson(`/videos/${current.videoId}`);
    if (video.summary) return showText(video.summary);
    showEmpty(video.status === "failed" ? "分析失败：" + (video.error || "") : "视频分析中…（完成后再点一次「总结」）");
  } catch (err) {
    showEmpty("读取失败：" + err.message);
  }
}

async function renderTranscript() {
  rightTitle.textContent = "转写";
  await transcriptView.load(current);
}

function showView(next) {
  view = next;
  applyTabs();
  if (!current) {
    rightTabs.hidden = true;
    if (next === "chat") {
      chatView.openDraft();
      return updateHint();
    }
    chatView.close();
    rightTitle.textContent = "选择一个会话";
    return showEmpty("从左侧选择或新建一个会话");
  }
  rightTabs.hidden = false;
  if (next === "chat") return chatView.open(current);
  chatView.close();
  if (next === "summary") return void renderSummary();
  renderTranscript();
}

// 右栏标题旁的“本会话视频”小徽章（不一致时让位给下方琥珀胶囊，避免重复）
function renderHeaderBadge() {
  if (!rightVideo) return;
  const mismatch = current && current.videoId && pageVideo && current.videoKey && pageVideo.key !== current.videoKey;
  if (current && current.videoId && !mismatch) {
    const t = current.videoTitle || current.title || "视频";
    rightVideo.textContent = "🎬 " + t;
    rightVideo.title = "本会话视频：" + t;
    rightVideo.hidden = false;
  } else {
    rightVideo.hidden = true;
  }
}

// 新建对话（草稿，首条消息按当前页面绑定）
function startNewChat() {
  current = null;
  view = "chat";
  applyTabs();
  rightTabs.hidden = true;
  chatView.openDraft();
  updateHint();
}

// 输入框上方胶囊：草稿=蓝（将对当前视频对话 + 分析按钮）；页面≠会话=琥珀（提示 + 开新对话）；其余隐藏
function updateHint() {
  renderHeaderBadge();
  if (!current && pageVideo) {
    chatView.setHint({
      variant: "info",
      text: `将对视频《${pageVideo.title || pageVideo.key}》对话`,
      actionLabel: "分析这个视频",
      action: () => chatView.sendPrompt("帮我转写并总结这个视频。"),
    });
    return;
  }
  if (current && current.videoId && pageVideo && current.videoKey && pageVideo.key !== current.videoKey) {
    chatView.setHint({
      variant: "warn",
      text: `本会话是《${current.videoTitle || "该视频"}》｜当前页面《${pageVideo.title || pageVideo.key}》`,
      actionLabel: "用当前视频开新对话",
      action: () => startNewChat(),
    });
    return;
  }
  chatView.setHint({ variant: "info", text: "", actionLabel: "", action: null });
}

// 轮询当前页面视频（只更新“当前视频”信息，不切换会话）
async function pollCurrentVideo() {
  if (document.hidden || appEl.hidden) return;
  let r = null;
  try {
    r = await getActiveVideoContext();
  } catch {
    r = null;
  }
  const ctx = r?.context ?? null;
  currentTabId = r?.tabId ?? null;
  const changed = (ctx?.key ?? null) !== pageVideoKey;
  pageVideo = ctx;
  pageVideoKey = ctx?.key ?? null;
  if (changed) updateHint();
}

async function showApp() {
  const { user } = await apiJson("/auth/me");
  meAvatar.textContent = user.email.trim().charAt(0).toUpperCase();
  meEmail.textContent = user.email;
  meEmail.title = user.email;
  authEl.hidden = true;
  appEl.hidden = false;
  current = null;
  view = "chat";
  applyTabs();
  rightTabs.hidden = true;
  chatView.openDraft();
  await convView.refresh();
  await pollCurrentVideo();
  updateHint();
}

setupAuth({
  onSuccess: async () => {
    try {
      await showApp();
    } catch {
      showAuth();
    }
  },
});

logoutBtn.onclick = async () => {
  chatView.close();
  await clearToken();
  showAuth();
};
tabChat.onclick = () => showView("chat");
tabSummary.onclick = () => showView("summary");
tabTranscript.onclick = () => showView("transcript");

// 轮询兜住 SPA 切视频；切页/切标签也触发一次
setInterval(pollCurrentVideo, 1500);
// 转写页可见时，按播放进度高亮当前句（约 350ms 一次）
let playbackBusy = false;
setInterval(async () => {
  if (view !== "transcript" || !current?.videoId || !currentTabId || playbackBusy) return;
  if (current.videoKey && pageVideoKey !== current.videoKey) return;
  playbackBusy = true;
  try {
    const s = await getPlayback(currentTabId, current.videoKey);
    if (s) transcriptView.setActiveTime(s.timeMs);
  } catch {
    /* ignore */
  } finally {
    playbackBusy = false;
  }
}, 350);
chrome.tabs.onActivated.addListener(() => pollCurrentVideo());
chrome.tabs.onUpdated.addListener((_id, info) => {
  if (info.url || info.status === "complete") pollCurrentVideo();
});
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) pollCurrentVideo();
});

// 启动
(async () => {
  const token = await getToken();
  if (!token) return showAuth();
  try {
    await showApp();
  } catch (err) {
    if (err instanceof Unauthorized) return showAuth();
    showAuth();
  }
})();
