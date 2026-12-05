// 扩展侧栏的交互状态：当前页面视频、视频会话、当前页签。
// 所有新会话都绑定视频，因此视频信息直接从会话派生。

const STORAGE_PREFIX = "uiState:";
const VIDEO_VIEWS = new Set(["summary", "transcript"]);

export const state = {
  user: null,          // /auth/me 返回的当前用户
  pageVideo: null,     // 当前活动 B 站标签页的视频，不持久化
  conversation: null,  // 当前视频会话
  view: "chat",
};

// 唯一的页面导航入口：更新状态并按用户保存快照
export function navigateState(patch, { persist = true } = {}) {
  Object.assign(state, patch);
  if (!state.conversation && state.view !== "chat") state.view = "chat";
  if (persist) saveUiState();
}

// 浏览器页面变化只更新草稿卡片，不影响当前会话
export function setPageVideo(video) {
  state.pageVideo = video ?? null;
}

export function resetState() {
  state.user = null;
  state.pageVideo = null;
  state.conversation = null;
  state.view = "chat";
}

export function setUser(user) {
  state.user = user ?? null;
}

export function videoUrlFor(videoKey) {
  const bvid = String(videoKey ?? "").split(":")[0];
  return bvid ? `https://www.bilibili.com/video/${bvid}` : null;
}

// 会话里的视频信息转成阅读视图需要的结构
export function videoFromConversation(conversation = state.conversation) {
  if (!conversation?.videoId) return null;
  return {
    videoId: conversation.videoId,
    videoKey: conversation.videoKey ?? null,
    videoTitle: conversation.videoTitle || "该视频",
    sourceUrl: videoUrlFor(conversation.videoKey),
  };
}

export function snapshotState() {
  return {
    conversationId: state.conversation?.id ?? null,
    view: state.view,
  };
}

// 按用户保存，换号时不会读到上一个账号的快照
export async function loadUiState(userId) {
  if (!userId) return null;
  const key = STORAGE_PREFIX + userId;
  const value = await chrome.storage.local.get(key);
  return value[key] ?? null;
}

export function saveUiState() {
  if (!state.user?.id) return;
  const key = STORAGE_PREFIX + state.user.id;
  void chrome.storage.local.set({ [key]: snapshotState() });
}

// 恢复最近打开的会话；会话不存在就回草稿
export function resolveUiState(snapshot, conversations) {
  const conversation = snapshot?.conversationId
    ? conversations.find((item) => item.id === snapshot.conversationId)
    : null;
  return {
    conversation: conversation ?? null,
    view: conversation && VIDEO_VIEWS.has(snapshot?.view) ? snapshot.view : "chat",
  };
}
