// 入口：登录门卫 → 主界面。单一聊天入口：直接跟 Agent 说话；
// 在视频页，第一条消息时才把「当前视频」绑定到会话，工具常驻、由 Agent 自己决定调用。
import { getToken, clearToken, apiFetch, apiJson, apiUpload, readEvents, Unauthorized } from "./api.js";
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
const rightTabs = document.querySelector("#right-tabs");
const tabActions = document.querySelector("#tab-actions");
const rightBody = document.querySelector("#right-body");
const logoutBtn = document.querySelector("#logout");
const tabChat = document.querySelector("#tab-chat");
const tabSummary = document.querySelector("#tab-summary");
const tabTranscript = document.querySelector("#tab-transcript");

let conversation = null; // 只有首次发送消息后才有私人会话
let readingVideo = null; // 阅读对象独立于会话，切换浏览器页面不改变它
let view = "chat";
let pageVideo = null; // 当前页面视频 { bvid,cid,title,key,url,... }
let currentTabId = null;

let convView;

// 点击句子/引用 → 跳到 B 站页面对应时间播放（先核对是不是同一个视频）
async function seekTo(ms) {
  if (!readingVideo) return;
  try {
    const r = await getActiveVideoContext();
    if (!r) throw new Error("请先切到该视频页面");
    if (readingVideo.videoKey && r.context.key !== readingVideo.videoKey) throw new Error("当前页面不是正在阅读的视频");
    await seekVideo(r.tabId, r.context.key, ms, true);
  } catch (err) {
    alert("跳转失败：" + err.message);
  }
}

// 服务端要采帧检测人脸 → 扩展在页面截帧、本地检测/裁头像后回传
async function captureFacesFor({ requestId, videoId, videoKey, startMs, endMs }, tabId) {
  try {
    const frames = await captureFrames(tabId, videoKey, startMs, endMs);
    const result = await detectAndCrop(frames);
    await apiJson(`/videos/${videoId}/faces`, { method: "POST", body: { requestId, frames: result.frames } });
  } catch (err) {
    await apiJson(`/videos/${videoId}/faces`, { method: "POST", body: { requestId, error: String(err?.message ?? err) } }).catch(() => {});
  }
}

async function getPageVideo() {
  const page = await getActiveVideoContext().catch(() => null);
  if (!page?.context) return null;
  currentTabId = page.tabId;
  const snap = await getVideoDetails(page.tabId, page.context.key).catch(() => page.context);
  const { video } = await apiJson("/videos", { method: "POST", body: { sourceUrl: snap.url, context: snap } });
  return { videoId: video.id, videoKey: snap.key, videoTitle: snap.title, tabId: page.tabId };
}

const chatView = createChatView({
  bodyEl: rightBody,
  onSeek: seekTo,
  // 草稿首条消息：现读一次页面并固定快照；在视频页则建/复用视频→建带 videoId 的会话
  onCreateConversation: async (title) => {
    const video = readingVideo ?? await getPageVideo();
    const label = !readingVideo && video?.videoTitle ? video.videoTitle.slice(0, 16) : title;
    conversation = await convView.create(label, video?.videoId);
    readingVideo = video;
    rightTabs.hidden = false;
    updateHint();
    return conversation;
  },
  // 服务端缺音频 → 扩展抓当前页面音频上传（带期望 key，抓取前/后核对，避免 A/B 串音频）
  onNeedAudio: uploadAudio,
});

async function uploadAudio(videoId, videoKey, tabId = currentTabId) {
    try {
      const blob = await captureAudioBlob(tabId, videoKey);
      await apiUpload(`/videos/${videoId}/audio`, blob, "audio/mp4");
    } catch (err) {
      await apiJson(`/videos/${videoId}/audio/abort`, { method: "POST" }).catch(() => {});
      throw err;
    }
}

async function startAnalysis() {
  try {
    const video = await getPageVideo();
    if (!video) throw new Error("请先打开对应的视频页");
    const res = await apiFetch(`/videos/${video.videoId}/analyze`, { method: "POST" });
    if (!res.ok) throw new Error(`启动分析失败（HTTP ${res.status}）`);
    if (conversation?.videoId !== video.videoId) conversation = null;
    readingVideo = video;
    showView("transcript");
    for await (const msg of readEvents(res)) {
      if (msg.type === "need_audio") await uploadAudio(msg.videoId, msg.videoKey, video.tabId).catch(() => {});
      if (msg.type === "capture_faces") await captureFacesFor(msg, video.tabId);
    }
  } catch (err) { alert(err.message); }
}

// 转写页视图（独立管理右栏内容）
const transcriptView = createTranscriptView({ bodyEl: rightBody, actionsEl: tabActions, onSeek: seekTo });

convView = setupConversations({
  onSelect: (conv) => {
    conversation = conv;
    readingVideo = conv?.videoId ? { videoId: conv.videoId, videoKey: conv.videoKey, videoTitle: conv.videoTitle } : null;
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
  div.className = "reader summary";

  // 总结页的轻量标题层：品牌小字 + 内容标题
  const head = document.createElement("header");
  head.className = "reader-head";
  const eyebrow = document.createElement("span");
  eyebrow.className = "reader-eyebrow";
  eyebrow.textContent = "Bili Minutes";
  const title = document.createElement("h2");
  title.className = "reader-title";
  title.textContent = "视频总结";
  head.append(eyebrow, title);

  const body = document.createElement("p");
  body.className = "reader-text";
  body.textContent = text;
  div.append(head, body);
  rightBody.append(div);
}

function applyTabs() {
  tabChat.classList.toggle("active", view === "chat");
  tabSummary.classList.toggle("active", view === "summary");
  tabTranscript.classList.toggle("active", view === "transcript");
}

let readerVersion = 0;
// 只在阅读页轮询；状态变化才取全文，离开页面后旧请求不能覆盖新视图。
async function watchReader(version) {
  const target = readingVideo;
  if (!target?.videoId) return showEmpty("这个会话没有关联视频");
  let previous = "";
  try {
    do {
      const { video } = await apiJson(`/videos/${target.videoId}`);
      if (version !== readerVersion) return;
      const phase = `${video.hasTranscript}:${video.analysisStatus}`;
      if (phase !== previous) {
        if (view === "transcript" && video.hasTranscript) await transcriptView.load(target, () => version === readerVersion, !!previous);
        else if (view === "summary" && video.summary) showText(video.summary);
        else showEmpty(video.analysisStatus === "running" ? (view === "summary" ? "总结生成中…" : "正在转写…") : "尚无结果");
        if (version !== readerVersion) return;
        if (["idle", "failed"].includes(video.analysisStatus)) {
          const button = document.createElement("button");
          button.textContent = video.analysisStatus === "failed" ? "分析失败，重试" : "分析这个视频";
          button.onclick = () => { if (pageVideo?.key === target.videoKey) void startAnalysis(); else alert("请先打开对应的视频页"); };
          tabActions.append(button);
        }
        previous = phase;
      }
      if (video.analysisStatus !== "running") break;
      await new Promise((resolve) => setTimeout(resolve, 1200));
    } while (version === readerVersion);
  } catch (err) { if (version === readerVersion) showEmpty("读取失败：" + err.message); }
}

function clearTabActions() {
  tabActions.replaceChildren();
}

function showView(next) {
  const version = ++readerVersion;
  view = next;
  applyTabs();
  clearTabActions();
  rightTabs.hidden = !readingVideo && !conversation;
  if (next === "chat") {
    if (conversation) return chatView.open(conversation);
    chatView.openDraft();
    return updateHint();
  }
  chatView.close();
  showEmpty("读取中…");
  void watchReader(version);
}

// 新建对话（草稿，首条消息按当前页面绑定）
function startNewChat() {
  readingVideo = null;
  conversation = null;
  convView.setActive(null);
  showView("chat");
}

// 输入框上方胶囊：草稿=蓝（将对当前视频对话 + 分析按钮）；页面≠会话=琥珀（提示 + 开新对话）；其余隐藏
function updateHint() {
  if (!conversation && !readingVideo && pageVideo) {
    chatView.setHint({
      variant: "info",
      text: `将对视频《${pageVideo.title || pageVideo.key}》对话`,
      actionLabel: "分析这个视频",
      action: startAnalysis,
    });
    return;
  }
  if (readingVideo?.videoKey && pageVideo && pageVideo.key !== readingVideo.videoKey) {
    chatView.setHint({
      variant: "warn",
      text: `正在阅读《${readingVideo.videoTitle || "该视频"}》｜当前页面《${pageVideo.title || pageVideo.key}》`,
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
  const changed = ctx?.key !== pageVideo?.key;
  pageVideo = ctx;
  if (changed) updateHint();
}

async function showApp() {
  const { user } = await apiJson("/auth/me");
  meAvatar.textContent = user.email.trim().charAt(0).toUpperCase();
  meEmail.textContent = user.email;
  meEmail.title = user.email;
  authEl.hidden = true;
  appEl.hidden = false;
  startNewChat();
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
  readerVersion++;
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
  if (view !== "transcript" || !readingVideo || !currentTabId || playbackBusy) return;
  if (readingVideo.videoKey && pageVideo?.key !== readingVideo.videoKey) return;
  playbackBusy = true;
  try {
    const s = await getPlayback(currentTabId, readingVideo.videoKey);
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
