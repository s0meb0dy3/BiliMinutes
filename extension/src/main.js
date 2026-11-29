// 入口：登录门卫 → 主界面（左栏会话 + 右栏聊天/总结/转写）。
import { getToken, clearToken, apiJson, Unauthorized } from "./api.js";
import { setupAuth } from "./views/auth.js";
import { setupConversations } from "./views/conversations.js";
import { createChatView } from "./views/chat.js";

const authEl = document.querySelector("#auth");
const appEl = document.querySelector("#app");
const meEmail = document.querySelector("#me-email");
const rightTitle = document.querySelector("#right-title");
const rightBody = document.querySelector("#right-body");
const logoutBtn = document.querySelector("#logout");
const tabSummary = document.querySelector("#tab-summary");
const tabTranscript = document.querySelector("#tab-transcript");

let current = null; // 当前会话
let view = "chat"; // chat | summary | transcript

let convView; // 稍后赋值（chatView 用它的 create）

const chatView = createChatView({
  titleEl: rightTitle,
  bodyEl: rightBody,
  // 草稿首次发送时创建会话（标题=首条消息前 16 字）
  onCreateConversation: async (title) => {
    const conv = await convView.create(title);
    current = conv;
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
  tabSummary.classList.toggle("active", view === "summary");
  tabTranscript.classList.toggle("active", view === "transcript");
}

function showView(next) {
  view = next;
  applyTabs();
  if (!current) {
    chatView.close();
    rightTitle.textContent = "选择一个会话";
    return showEmpty("从左侧选择或新建一个会话");
  }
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
  meEmail.textContent = user.email;
  meEmail.title = user.email;
  authEl.hidden = true;
  appEl.hidden = false;
  current = null;
  view = "chat";
  applyTabs();
  chatView.close();
  showEmpty("从左侧选择或新建一个会话");
  rightTitle.textContent = "选择一个会话";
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
