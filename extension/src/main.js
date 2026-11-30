// 入口：登录门卫 → 主界面。单一聊天入口：直接跟 Agent 说话；
// 在视频页，第一条消息时才把「当前视频」绑定到会话，工具常驻、由 Agent 自己决定调用。
import { getToken, clearToken, apiJson, apiUpload, Unauthorized } from "./api.js";
import { setupAuth } from "./views/auth.js";
import { setupConversations } from "./views/conversations.js";
import { createChatView } from "./views/chat.js";
import { getActiveVideoContext, captureAudioBlob } from "./lib/page.js";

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

const chatView = createChatView({
  titleEl: rightTitle,
  bodyEl: rightBody,
  // 草稿首条消息：现读一次页面并固定快照；在视频页则建/复用视频→建带 videoId 的会话
  onCreateConversation: async (title) => {
    const fresh = await getActiveVideoContext().catch(() => null);
    const snap = fresh?.context ?? null;
    if (snap) {
      currentTabId = fresh.tabId;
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

function fmtTime(ms) {
  const s = Math.floor(ms / 1000);
  return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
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
  if (!current?.videoId) return showEmpty("这个会话没有关联视频");
  let data;
  try {
    data = await apiJson(`/videos/${current.videoId}/transcript`);
  } catch {
    return showEmpty("逐字稿还没生成（分析中…）");
  }
  const { cues = [], speakers = {} } = data.transcript ?? {};
  rightBody.replaceChildren();
  const wrap = document.createElement("div");
  wrap.className = "reader transcript";
  for (const c of cues) {
    const row = document.createElement("div");
    row.className = "cue";
    const time = document.createElement("span");
    time.className = "cue-time";
    time.textContent = fmtTime(c.startMs);
    const spk = document.createElement("span");
    spk.className = "cue-spk";
    spk.textContent = speakers[c.speakerId] || `说话人${Number(c.speakerId) + 1}`;
    const txt = document.createElement("span");
    txt.className = "cue-text";
    txt.textContent = c.text;
    row.append(time, spk, txt);
    wrap.append(row);
  }
  rightBody.append(wrap);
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
