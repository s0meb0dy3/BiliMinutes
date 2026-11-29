// 左栏：会话列表 + 新建会话。
import { apiJson } from "../api.js";

export function setupConversations({ onSelect }) {
  const listEl = document.querySelector("#conv-list");
  const newBtn = document.querySelector("#new-chat");

  let conversations = [];
  let currentId = null;

  function render() {
    listEl.replaceChildren();
    if (!conversations.length) {
      const p = document.createElement("p");
      p.className = "muted";
      p.style.padding = "8px";
      p.textContent = "还没有会话";
      listEl.append(p);
      return;
    }
    for (const c of conversations) {
      const item = document.createElement("button");
      item.type = "button";
      item.className = "conv-item" + (c.id === currentId ? " active" : "");
      item.textContent = c.title || "未命名对话";
      item.title = c.title || "未命名对话";
      item.onclick = () => select(c.id);
      listEl.append(item);
    }
  }

  function select(id) {
    const conv = conversations.find((c) => c.id === id);
    if (!conv) return;
    currentId = id;
    render();
    onSelect(conv);
  }

  async function load() {
    const data = await apiJson("/conversations");
    conversations = data.conversations ?? [];
    if (conversations.length && !conversations.some((c) => c.id === currentId)) {
      select(conversations[0].id);
    } else {
      render();
    }
  }

  newBtn.onclick = async () => {
    const title = "对话 " + new Date().toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" });
    const data = await apiJson("/conversations", { method: "POST", body: { title } });
    await load();
    select(data.conversation.id);
  };

  return { load };
}
