// 侧栏入口：登录 → 草稿 → Minutes 视频会话。
// 一个视频只创建一个会话，分析、总结和转写都围绕这个会话。
import { getToken, clearToken, apiFetch, apiJson, apiUpload, readEvents, Unauthorized } from "./api.js";
import { setupAuth } from "./views/auth.js";
import { setupConversations } from "./views/conversations.js";
import { createChatView } from "./views/chat.js";
import { createDraftView } from "./views/draft.js";
import { createProgressView } from "./views/progress.js";
import { createSummaryView } from "./views/summary.js";
import { createTranscriptView } from "./views/transcript.js";
import {
  state,
  navigateState,
  setUser,
  setPageVideo,
  resetState,
  loadUiState,
  saveUiState,
  resolveUiState,
  videoFromConversation,
} from "./state.js";
import {
  getActiveVideoContext,
  getVideoDetails,
  getPlayback,
  captureAudioBlob,
  captureFrames,
  seekVideo,
  findVideoTabId,
  openVideoTab,
} from "./lib/page.js";
import { detectAndCrop } from "./lib/face.js";

const authEl = document.querySelector("#auth");
const appEl = document.querySelector("#app");
const sidebarEl = document.querySelector("#sidebar");
const sidebarCollapse = document.querySelector("#sidebar-collapse");
const sidebarExpand = document.querySelector("#sidebar-expand");
const logoutBtn = document.querySelector("#logout");
const meAvatar = document.querySelector("#me-avatar");
const meEmail = document.querySelector("#me-email");
const rightTabs = document.querySelector("#right-tabs");
const tabChat = document.querySelector("#tab-chat");
const tabSummary = document.querySelector("#tab-summary");
const tabTranscript = document.querySelector("#tab-transcript");
const summaryActions = document.querySelector("#summary-actions");
const transcriptActions = document.querySelector("#transcript-actions");
const readerNotice = document.querySelector("#reader-notice");
const readerNoticeText = document.querySelector("#reader-notice-text");
const readerNoticeOpen = document.querySelector("#reader-notice-open");
const jobProgress = document.querySelector("#job-progress");
const draftHost = document.querySelector("#draft-host");
const chatHost = document.querySelector("#chat-host");
const summaryHost = document.querySelector("#summary-host");
const transcriptHost = document.querySelector("#transcript-host");
const toastEl = document.querySelector("#toast");

let convView = null;
let authView = null;
let currentTabId = null;
let videoData = null;
let watchingVideoId = null;
let videoWatchToken = 0;
let draftBusy = false;
let toastTimer = null;
const analysisRuns = new Map(); // videoId → { controller }

// 收起/展开左侧会话栏；状态只存在当前页面，不写 storage。
function setSidebarCollapsed(collapsed, { focus = false } = {}) {
  const isCollapsed = Boolean(collapsed);
  appEl.classList.toggle("sidebar-collapsed", isCollapsed);
  sidebarEl.inert = isCollapsed;
  sidebarCollapse.setAttribute("aria-expanded", String(!isCollapsed));
  sidebarExpand.setAttribute("aria-expanded", String(!isCollapsed));
  sidebarExpand.hidden = !isCollapsed;
  if (focus) (isCollapsed ? sidebarExpand : sidebarCollapse).focus();
}

sidebarCollapse.onclick = () => setSidebarCollapsed(true, { focus: true });
sidebarExpand.onclick = () => setSidebarCollapsed(false, { focus: true });

function showToast(message) {
  toastEl.textContent = message;
  toastEl.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    toastEl.hidden = true;
  }, 3200);
}

function videoMismatch() {
  const video = videoFromConversation();
  return Boolean(
    video?.videoKey
    && state.pageVideo?.key
    && video.videoKey !== state.pageVideo.key,
  );
}

async function openOriginal() {
  const video = videoFromConversation();
  if (!video?.sourceUrl) {
    showToast("没有该视频的打开地址");
    return;
  }
  try {
    await openVideoTab(video.sourceUrl);
  } catch (err) {
    showToast("打开视频失败：" + err.message);
  }
}

// 点击句子/引用 → 跳到当前 B 站页面对应时间
async function seekTo(ms) {
  const video = videoFromConversation();
  if (!video) return;
  try {
    // 优先复用当前页面视频的标签页，避免每次点击都注入脚本重新查询活动页。
    let tabId = state.pageVideo?.key === video.videoKey ? currentTabId : null;
    if (!tabId) {
      // 只有缓存缺失时才重新读取活动页，并继续校验是不是正在阅读的视频。
      const page = await getActiveVideoContext();
      if (!page) throw new Error("请先打开该视频页面");
      if (page.context.key !== video.videoKey) {
        throw new Error(`当前页面不是正在阅读的视频，请先打开《${video.videoTitle || "该视频"}》`);
      }
      tabId = page.tabId;
    }
    if (!tabId) throw new Error(`请先打开《${video.videoTitle || "该视频"}》页面`);
    await seekVideo(tabId, video.videoKey, ms, true);
  } catch (err) {
    showToast("跳转失败：" + err.message);
  }
}

// 服务端要采帧 → 扩展在指定视频标签页截帧、检测头像后回传
async function captureFacesFor({ requestId, videoId, videoKey, startMs, endMs }, tabId) {
  try {
    const frames = await captureFrames(tabId, videoKey, startMs, endMs);
    const result = await detectAndCrop(frames);
    await apiJson(`/videos/${videoId}/faces`, {
      method: "POST",
      body: { requestId, frames: result.frames },
    });
  } catch (err) {
    await apiJson(`/videos/${videoId}/faces`, {
      method: "POST",
      body: { requestId, error: String(err?.message ?? err) },
    }).catch(() => {});
  }
}

// 读取当前页面视频，并确保后端已有对应的共享视频记录
async function getPageVideo() {
  const page = await getActiveVideoContext().catch(() => null);
  if (!page?.context) return null;
  currentTabId = page.tabId;
  const snap = await getVideoDetails(page.tabId, page.context.key).catch(() => page.context);
  const { video } = await apiJson("/videos", {
    method: "POST",
    body: { sourceUrl: snap.url, context: snap },
  });
  return {
    videoId: video.id,
    videoKey: snap.key,
    videoTitle: snap.title,
    sourceUrl: snap.url,
    tabId: page.tabId,
  };
}

// 缺音频时优先用分析任务的标签页，否则按视频 key 找已打开的标签页
async function uploadAudio(videoId, videoKey, tabId) {
  const targetTab = tabId ?? await findVideoTabId(videoKey);
  if (!targetTab) throw new Error("请先打开该视频页面");
  try {
    const blob = await captureAudioBlob(targetTab, videoKey);
    await apiUpload(`/videos/${videoId}/audio`, blob, "audio/mp4");
  } catch (err) {
    await apiJson(`/videos/${videoId}/audio/abort`, { method: "POST" }).catch(() => {});
    throw err;
  }
}

const chatView = createChatView({
  bodyEl: chatHost,
  onNeedAudio: uploadAudio,
  onSeek: seekTo,
  onError: showToast,
});

const summaryView = createSummaryView({
  bodyEl: summaryHost,
  actionsEl: summaryActions,
  onRetry: () => void retryVideo(),
});

const transcriptView = createTranscriptView({
  bodyEl: transcriptHost,
  actionsEl: transcriptActions,
  onSeek: seekTo,
  onError: showToast,
});

const draftView = createDraftView({
  bodyEl: draftHost,
  onStart: () => void startMinutes(),
});

const progressView = createProgressView({
  bodyEl: jobProgress,
  onRetry: () => void retryVideo(),
});

convView = setupConversations({
  onSelect: selectConversation,
  onNew: openDraft,
});

function applyTabs() {
  const hasVideo = Boolean(state.conversation?.videoId);
  rightTabs.hidden = !hasVideo;
  tabSummary.hidden = !hasVideo;
  tabTranscript.hidden = !hasVideo;
  tabChat.classList.toggle("active", state.view === "chat");
  tabSummary.classList.toggle("active", state.view === "summary");
  tabTranscript.classList.toggle("active", state.view === "transcript");
}

function updateVideoNotice() {
  const visible = videoMismatch();
  readerNotice.hidden = !visible;
  if (!visible) return;
  readerNoticeText.textContent =
    `当前页面《${state.pageVideo.title || state.pageVideo.key}》｜正在阅读《${videoFromConversation()?.videoTitle || "该视频"}》`;
}

// 所有页面切换都从这里进入
function navigate(patch, { persist = true } = {}) {
  const previousVideoId = state.conversation?.videoId ?? null;
  navigateState(patch, { persist });
  const nextVideoId = state.conversation?.videoId ?? null;
  if (nextVideoId !== previousVideoId) ensureVideoWatch({ reset: true });

  const hasConversation = Boolean(state.conversation);
  const video = videoFromConversation();
  convView.setActive(state.conversation?.id ?? null);
  applyTabs();

  draftHost.hidden = hasConversation;
  chatHost.hidden = !hasConversation || state.view !== "chat";
  summaryHost.hidden = !hasConversation || state.view !== "summary";
  transcriptHost.hidden = !hasConversation || state.view !== "transcript";
  summaryActions.hidden = !hasConversation || state.view !== "summary";
  transcriptActions.hidden = !hasConversation || state.view !== "transcript";

  if (!hasConversation) {
    chatView.reset();
    summaryView.reset();
    transcriptView.reset();
    progressView.reset();
    draftView.setVideo(state.pageVideo);
  } else {
    if (state.view === "chat") void chatView.open(state.conversation);
    else chatView.hide();
    if (video) summaryView.setVideo(video);
  }

  updateVideoNotice();
}

function ensureVideoWatch({ restart = false, reset = false } = {}) {
  const videoId = state.conversation?.videoId ?? null;
  if (!videoId) {
    videoWatchToken++;
    watchingVideoId = null;
    videoData = null;
    summaryView.reset();
    transcriptView.reset();
    progressView.reset();
    return;
  }

  if (!restart && watchingVideoId === videoId) return;
  const changed = watchingVideoId !== videoId;
  watchingVideoId = videoId;
  const token = ++videoWatchToken;

  if (reset || changed) {
    videoData = null;
    summaryView.setVideo(videoFromConversation());
    transcriptView.reset();
    progressView.reset();
  }
  void watchVideo(token);
}

// 轮询只更新页面，不切页签，也不影响分析/聊天任务
async function watchVideo(token) {
  const videoId = state.conversation?.videoId;
  if (!videoId) return;
  let phase = "";

  try {
    while (token === videoWatchToken && state.conversation?.videoId === videoId) {
      const { video } = await apiJson(`/videos/${videoId}`);
      if (token !== videoWatchToken || state.conversation?.videoId !== videoId) return;

      videoData = video;
      const running = analysisRuns.has(videoId) || video.analysisStatus === "running";
      const info = videoFromConversation();
      summaryView.update(info, video, running);
      progressView.render(running ? { ...video, analysisStatus: "running" } : video);

      const nextPhase = [
        video.hasTranscript,
        video.analysisStatus,
        video.summary ?? "",
        video.error ?? "",
      ].join(":");

      if (nextPhase !== phase) {
        if (video.hasTranscript) {
          await transcriptView.load(
            info,
            () => token === videoWatchToken && state.conversation?.videoId === videoId,
            Boolean(phase),
          );
        }
        phase = nextPhase;
      }

      if (!running) break;
      await new Promise((resolve) => setTimeout(resolve, 1200));
    }
  } catch (err) {
    if (token !== videoWatchToken || state.conversation?.videoId !== videoId) return;
    if (err instanceof Unauthorized) return;
    showToast("读取视频状态失败：" + err.message);
  }
}

async function runAnalysis(video, tabId) {
  if (!video?.videoId || analysisRuns.has(video.videoId)) return;

  const controller = new AbortController();
  analysisRuns.set(video.videoId, { controller });

  if (state.conversation?.videoId === video.videoId) {
    videoData = {
      ...(videoData ?? { hasTranscript: false }),
      status: videoData?.status ?? "awaiting_audio",
      analysisStatus: "running",
      error: null,
    };
    summaryView.update(videoFromConversation(), videoData, true);
    progressView.render(videoData);
    ensureVideoWatch({ restart: true });
  }

  try {
    const res = await apiFetch(`/videos/${video.videoId}/analyze`, {
      method: "POST",
      signal: controller.signal,
    });
    if (!res.ok) throw new Error(`启动分析失败（HTTP ${res.status}）`);

    for await (const msg of readEvents(res)) {
      if (msg.type === "need_audio") {
        await uploadAudio(msg.videoId, msg.videoKey, tabId).catch((err) => {
          showToast("获取音频失败：" + err.message);
        });
      } else if (msg.type === "capture_faces") {
        await captureFacesFor(msg, tabId);
      } else if (msg.type === "error") {
        showToast(msg.message || "视频分析失败");
      }
    }
  } catch (err) {
    if (err.name !== "AbortError" && !(err instanceof Unauthorized)) {
      showToast("分析失败：" + err.message);
    }
  } finally {
    analysisRuns.delete(video.videoId);
    if (state.conversation?.videoId === video.videoId) {
      ensureVideoWatch({ restart: true });
    }
  }
}

// Minutes it!：创建/复用视频会话，进入三页签并启动分析
async function startMinutes() {
  if (draftBusy) return;
  draftBusy = true;
  draftView.setBusy(true);

  let video = null;
  try {
    video = await getPageVideo();
  } catch (err) {
    if (!(err instanceof Unauthorized)) showToast(err.message);
  }
  if (!video) {
    draftBusy = false;
    draftView.setBusy(false);
    showToast("请先打开对应的视频页");
    return;
  }

  try {
    const label = video.videoTitle?.slice(0, 16) || "视频会话";
    const conversation = await convView.create(label, video.videoId);
    if (!conversation) throw new Error("没有返回会话");
    draftBusy = false;
    draftView.setBusy(false);
    navigate({ conversation, view: "transcript" });
    void runAnalysis(conversation, video.tabId);
  } catch (err) {
    draftBusy = false;
    draftView.setBusy(false);
    if (!(err instanceof Unauthorized)) showToast("创建会话失败：" + err.message);
  }
}

// 重试/继续生成：始终以当前会话的视频为目标
async function retryVideo() {
  const video = videoFromConversation();
  if (!video?.videoId || analysisRuns.has(video.videoId)) return;

  let tabId = state.pageVideo?.key === video.videoKey ? currentTabId : null;
  tabId = tabId ?? await findVideoTabId(video.videoKey);
  if (!tabId) {
    showToast(`请先打开《${video.videoTitle || "该视频"}》页面`);
    return;
  }
  void runAnalysis(video, tabId);
}

function selectConversation(conversation) {
  if (!conversation) {
    openDraft();
    return;
  }
  if (state.conversation?.id === conversation.id) {
    if (state.view !== "chat") navigate({ view: "chat" });
    return;
  }
  navigate({ conversation, view: "chat" });
}

function openDraft() {
  if (chatView.isSending() || chatView.hasUnsentText()) {
    if (!confirm("当前对话还没结束，确定离开？")) return;
  }
  chatView.reset();
  navigate({ conversation: null, view: "chat" });
}

async function pollCurrentVideo(force = false) {
  if (!force && (document.hidden || appEl.hidden)) return;
  let page = null;
  try {
    page = await getActiveVideoContext();
  } catch {
    page = null;
  }

  const context = page?.context ?? null;
  currentTabId = page?.tabId ?? null;
  const changed = context?.key !== state.pageVideo?.key;
  setPageVideo(context);
  if (!changed) return;

  if (!state.conversation) draftView.setVideo(context);
  updateVideoNotice();
}

async function showApp() {
  // 换号时先清空上一个账号的视图，再读取当前用户快照
  convView.reset();
  chatView.reset();
  summaryView.reset();
  transcriptView.reset();
  draftView.reset();
  progressView.reset();
  videoData = null;
  watchingVideoId = null;
  videoWatchToken++;

  const { user } = await apiJson("/auth/me");
  const snapshot = await loadUiState(user.id);
  setUser(user);

  meAvatar.textContent = user.email.trim().charAt(0).toUpperCase();
  meEmail.textContent = user.email;
  meEmail.title = user.email;

  const conversations = await convView.refresh();
  const restored = resolveUiState(snapshot, conversations);
  await pollCurrentVideo(true);

  authEl.hidden = true;
  appEl.hidden = false;
  navigate(restored, { persist: false });
  saveUiState();
}

function showAuth() {
  appEl.hidden = true;
  authEl.hidden = false;
}

function resetToLogin() {
  for (const run of analysisRuns.values()) run.controller.abort();
  analysisRuns.clear();
  draftBusy = false;
  currentTabId = null;
  videoWatchToken++;
  watchingVideoId = null;
  videoData = null;

  chatView.reset();
  summaryView.reset();
  transcriptView.reset();
  draftView.reset();
  progressView.reset();
  convView.reset();
  resetState();
  setSidebarCollapsed(false);

  readerNotice.hidden = true;
  rightTabs.hidden = true;
  toastEl.hidden = true;
  showAuth();
  authView.reset();
}

readerNoticeOpen.onclick = () => {
  void openOriginal();
};

tabChat.onclick = () => {
  if (state.view !== "chat") navigate({ view: "chat" });
};
tabSummary.onclick = () => {
  if (state.conversation && state.view !== "summary") navigate({ view: "summary" });
};
tabTranscript.onclick = () => {
  if (state.conversation && state.view !== "transcript") navigate({ view: "transcript" });
};

logoutBtn.onclick = async () => {
  await clearToken();
  resetToLogin();
};

window.addEventListener("vt:unauthorized", resetToLogin);

authView = setupAuth({
  onSuccess: async () => {
    try {
      await showApp();
    } catch {
      resetToLogin();
    }
  },
});

// 轮询兜住 B 站 SPA 切视频；页面变化只更新草稿和提示
setInterval(() => {
  void pollCurrentVideo();
}, 1500);

// 转写页可见时，按播放进度高亮当前句
let playbackBusy = false;
setInterval(async () => {
  if (state.view !== "transcript" || !state.conversation || !currentTabId || playbackBusy) return;
  const video = videoFromConversation();
  if (!video || (video.videoKey && state.pageVideo?.key !== video.videoKey)) return;
  playbackBusy = true;
  try {
    const progress = await getPlayback(currentTabId, video.videoKey);
    if (progress) transcriptView.setActiveTime(progress.timeMs);
  } catch {
    /* ignore */
  } finally {
    playbackBusy = false;
  }
}, 350);

chrome.tabs.onActivated.addListener(() => {
  void pollCurrentVideo();
});
chrome.tabs.onUpdated.addListener((_id, info) => {
  if (info.url || info.status === "complete") void pollCurrentVideo();
});
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) void pollCurrentVideo();
});

// 启动
(async () => {
  const token = await getToken();
  if (!token) return showAuth();
  try {
    await showApp();
  } catch {
    resetToLogin();
  }
})();
