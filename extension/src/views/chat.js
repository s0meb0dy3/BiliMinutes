// 右栏聊天：草稿/历史渲染 + 发送（SSE 流式：思考/正文/工具）。
import { apiFetch, apiJson } from "../api.js";
import { renderMarkdown } from "../lib/markdown.js";

function makeTitle(text) {
  const t = text.replace(/\s+/g, " ").trim();
  if (!t) return "新对话";
  return t.length > 16 ? t.slice(0, 16) + "…" : t;
}

export function createChatView({ titleEl, bodyEl, onCreateConversation }) {
  let conv = null;
  let abort = null;
  let sending = false;

  const scrollBottom = (el) => { el.scrollTop = el.scrollHeight; };

  const blockText = (content) =>
    typeof content === "string"
      ? content
      : (content ?? []).filter((b) => b.type === "text").map((b) => b.text).join("");

  function addBubble(container, who, text, markdown = false) {
    const el = document.createElement("div");
    el.className = "msg " + who;
    if (markdown) el.innerHTML = renderMarkdown(text);
    else el.textContent = text;
    container.append(el);
    return el;
  }

  function addThink(container, text) {
    const d = document.createElement("details");
    d.className = "msg think";
    const s = document.createElement("summary");
    const b = document.createElement("div");
    b.className = "think-body";
    b.textContent = text;
    s.textContent = "思考 · " + text.slice(0, 24) + (text.length > 24 ? "…" : "");
    d.append(s, b);
    container.append(d);
  }

  function addTool(container, toolName, text) {
    const d = document.createElement("details");
    d.className = "msg tool";
    const s = document.createElement("summary");
    s.textContent = "🔧 " + toolName;
    const b = document.createElement("div");
    b.className = "tool-body";
    b.textContent = text || "";
    d.append(s, b);
    container.append(d);
    return { s, b };
  }

  function renderStoredMessage(container, msg) {
    if (!msg) return;
    if (msg.role === "user") return void addBubble(container, "me", blockText(msg.content));
    if (msg.role === "toolResult") return void addTool(container, msg.toolName || "工具", blockText(msg.content));
    for (const block of msg.content ?? []) {
      if (block.type === "thinking") addThink(container, block.thinking);
      else if (block.type === "text") addBubble(container, "bot", block.text, true);
      else if (block.type === "toolCall") addTool(container, block.name, JSON.stringify(block.arguments ?? {}));
    }
  }

  async function loadHistory(container, id) {
    try {
      const data = await apiJson(`/conversations/${id}`);
      for (const m of data.messages ?? []) renderStoredMessage(container, m.content);
      scrollBottom(container);
    } catch (err) {
      addBubble(container, "error", "加载历史失败：" + err.message);
    }
  }

  async function send(container, input, sendBtn) {
    const text = input.value.trim();
    if (!text || sending) return;
    sending = true;
    sendBtn.disabled = true;

    // 草稿：首次发送才创建会话（标题 = 首条消息前 16 字）
    if (!conv) {
      try {
        conv = await onCreateConversation(makeTitle(text));
        titleEl.textContent = conv.title || "新对话";
      } catch (err) {
        addBubble(container, "error", "创建会话失败：" + err.message);
        sending = false;
        sendBtn.disabled = false;
        return;
      }
    }

    addBubble(container, "me", text);
    input.value = "";
    scrollBottom(container);

    const toolEls = new Map();
    let kind = null;
    let append = null;
    const startBlock = (k) => {
      if (k === "bot") {
        const el = document.createElement("div");
        el.className = "msg bot";
        container.append(el);
        let raw = "";
        append = (t) => { raw += t; el.innerHTML = renderMarkdown(raw); };
      } else {
        const d = document.createElement("details");
        d.className = "msg think";
        const s = document.createElement("summary");
        const b = document.createElement("div");
        b.className = "think-body";
        d.append(s, b);
        container.append(d);
        append = (t) => {
          b.textContent += t;
          const p = b.textContent;
          s.textContent = "思考 · " + p.slice(0, 24) + (p.length > 24 ? "…" : "");
        };
      }
      kind = k;
    };
    const chunk = (k, t) => {
      if (kind !== k) startBlock(k);
      append(t);
      scrollBottom(container);
    };

    abort = new AbortController();
    try {
      const res = await apiFetch("/chat", { method: "POST", body: { conversationId: conv.id, text }, signal: abort.signal });
      if (!res.ok) {
        const data = await res.json().catch(() => null);
        addBubble(container, "error", data?.error?.message ?? `发送失败（HTTP ${res.status}）`);
        return;
      }
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let i;
        while ((i = buffer.indexOf("\n\n")) !== -1) {
          const frame = buffer.slice(0, i);
          buffer = buffer.slice(i + 2);
          const line = frame.split("\n").find((l) => l.startsWith("data:"));
          if (!line) continue;
          const msg = JSON.parse(line.slice(5).trim());
          if (msg.type === "thinking") chunk("think", msg.text);
          else if (msg.type === "text") chunk("bot", msg.text);
          else if (msg.type === "tool") toolEls.set(msg.toolCallId, addTool(container, msg.toolName, "参数：" + JSON.stringify(msg.args ?? {})));
          else if (msg.type === "tool_end") {
            const t = toolEls.get(msg.toolCallId);
            if (t) {
              t.s.textContent = `${msg.isError ? "⚠️" : "🔧"} ${msg.toolName}`;
              t.b.textContent = msg.result || (msg.isError ? "调用失败" : "完成");
            }
          } else if (msg.type === "error") addBubble(container, "error", msg.message);
        }
      }
      scrollBottom(container);
    } catch (err) {
      if (err.name !== "AbortError") addBubble(container, "error", "连接失败：" + err.message);
    } finally {
      sending = false;
      sendBtn.disabled = false;
      abort = null;
    }
  }

  // 构建消息区 + 输入框，返回 ui
  function build() {
    bodyEl.replaceChildren();
    const messages = document.createElement("div");
    messages.className = "chat-messages";
    const composer = document.createElement("form");
    composer.className = "chat-composer";
    const input = document.createElement("textarea");
    input.className = "chat-input";
    input.rows = 1;
    input.placeholder = "输入消息…";
    const sendBtn = document.createElement("button");
    sendBtn.type = "submit";
    sendBtn.className = "chat-send";
    sendBtn.textContent = "发送";
    composer.append(input, sendBtn);
    bodyEl.append(messages, composer);

    composer.onsubmit = (e) => { e.preventDefault(); send(messages, input, sendBtn); };
    input.onkeydown = (e) => {
      if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); composer.requestSubmit(); }
    };
    input.focus();
    return { messages, input };
  }

  function open(conversation) {
    close();
    conv = conversation;
    titleEl.textContent = conversation.title || "未命名对话";
    const { messages } = build();
    loadHistory(messages, conversation.id);
  }

  function openDraft() {
    close();
    conv = null;
    titleEl.textContent = "新对话";
    build();
  }

  function close() {
    abort?.abort();
    abort = null;
    conv = null;
    bodyEl.replaceChildren();
  }

  return { open, openDraft, close };
}
