// 左栏：视频会话列表 + 新建 + 删除。
import { apiJson } from "../api.js";

export function setupConversations({ onSelect, onNew }) {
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
      const row = document.createElement("div");
      row.className = "conv-row";

      const item = document.createElement("button");
      item.type = "button";
      item.className = "conv-item" + (c.id === currentId ? " active" : "");
      item.textContent = c.title || "未命名对话";
      item.title = c.title || "未命名对话";
      item.onclick = () => select(c.id);

      const del = document.createElement("button");
      del.type = "button";
      del.className = "conv-del";
      del.title = "删除会话";
      del.textContent = "×";
      del.onclick = (e) => { e.stopPropagation(); remove(c.id); };

      row.append(item, del);
      listEl.append(row);
    }
  }

  function select(id) {
    const conv = conversations.find((c) => c.id === id);
    if (!conv) return;
    currentId = id;
    render();
    onSelect(conv);
  }

  function setActive(id) {
    currentId = id;
    render();
  }

  async function fetchList() {
    const data = await apiJson("/conversations");
    conversations = data.conversations ?? [];
  }

  // 重新拉取并渲染（不改当前选中）
  async function refresh() {
    await fetchList();
    render();
    return conversations;
  }

  // 创建或复用视频会话，直接返回会话对象；后端保证同一视频只有一个会话
  async function create(title, videoId) {
    const data = await apiJson("/conversations", { method: "POST", body: { title, videoId } });
    await fetchList();
    render();
    return data.conversation;
  }

  async function remove(id) {
    if (!confirm("删除这个会话？")) return;
    await apiJson(`/conversations/${id}`, { method: "DELETE" });
    const wasCurrent = id === currentId;
    if (wasCurrent) currentId = null;
    await fetchList();
    if (wasCurrent) {
      if (conversations.length) select(conversations[0].id);
      else { render(); onSelect(null); }
    } else {
      render();
    }
  }

  function reset() {
    conversations = [];
    currentId = null;
    listEl.replaceChildren();
  }

  newBtn.onclick = () => onNew();

  return { create, setActive, refresh, reset };
}
