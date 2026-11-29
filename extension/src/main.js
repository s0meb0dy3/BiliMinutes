// 入口：登录门卫 → 主界面（左栏会话 + 右栏聊天/总结/转写）。
import { getToken, clearToken, apiJson, Unauthorized } from "./api.js";
import { setupAuth } from "./views/auth.js";
import { setupConversations } from "./views/conversations.js";
import { createChatView } from "./views/chat.js";

const authEl = document.querySelector("#auth");
const appEl = document.querySelector("#app");
const meAvatar = document.querySelector("#me-avatar");
const meEmail = document.querySelector("#me-email");
const rightTitle = document.querySelector("#right-title");
const rightTabs = document.querySelector("#right-tabs");
const rightBody = document.querySelector("#right-body");
const logoutBtn = document.querySelector("#logout");
const tabChat = document.querySelector("#tab-chat");
const tabSummary = document.querySelector("#tab-summary");
const tabTranscript = document.querySelector("#tab-transcript");

let current = null; // 当前会话
let view = "chat"; // chat | summary | transcript

let convView;

const chatView = createChatView({
  titleEl: rightTitle,
  bodyEl: rightBody,
  onCreateConversation: async (title) => {
    const conv = await convView.create(title);
    current = conv;
    rightTabs.hidden = false;
    return conv;
  },
});

convView = setupConversations({
  onSelect: (conv) => {
    current = conv;
    showView("chat");
  },
  onNew: () => {
    current = null;
    view = "chat";
    applyTabs();
    rightTabs.hidden = true;
    chatView.openDraft();
  },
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

function applyTabs() {
  tabChat.classList.toggle("active", view === "chat");
  tabSummary.classList.toggle("active", view === "summary");
  tabTranscript.classList.toggle("active", view === "transcript");
}

function showView(next) {
  view = next;
  applyTabs();
  if (!current) {
    chatView.close();
    rightTabs.hidden = true;
    rightTitle.textContent = "选择一个会话";
    return showEmpty("从左侧选择或新建一个会话");
  }
  rightTabs.hidden = false;
  if (next === "chat") return chatView.open(current);
  chatView.close();
  if (next === "summary") {
    rightTitle.textContent = "总结";
    return showEmpty("需要视频分析后才有摘要（MVP-2）");
  }
  rightTitle.textContent = "转写";
  showEmpty("需要视频分析后才有逐字稿（MVP-2）");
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
  chatView.close();
  rightTitle.textContent = "选择一个会话";
  showEmpty("从左侧选择或新建一个会话");
  await convView.load();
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
