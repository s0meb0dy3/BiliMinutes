// 右栏聊天：加载视频会话历史并发送消息（SSE 流式）。
import { apiFetch, apiJson, readEvents } from "../api.js";
import { renderMarkdown } from "../lib/markdown.js";

export function createChatView({
  bodyEl,
  onNeedAudio,
  onSeek,
  onError,
}) {
  let conv = null;
  let abort = null;
  let sending = false;
  let loading = false;
  let session = 0;
  let ui = null;
  let cueMap = new Map(); // 句子 id → 起始毫秒（用于 [[cue:id]] 点击跳转）

  const fmt = (ms) => {
    const s = Math.floor(ms / 1000);
    return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
  };

  // 把正文里的 [[cue:id]] 变成可点击的时间按钮（跳转原视频）
  function decorate(el) {
    if (!cueMap.size) return;
    el.innerHTML = el.innerHTML.replace(/\[\[cue:(\d+)\]\]/g, (m, id) => {
      const ms = cueMap.get(id);
      if (ms === undefined) return m;
      return `<button type="button" class="cue-ref" data-ms="${ms}" title="跳到 ${fmt(ms)}">${fmt(ms)}</button>`;
    });
  }

  // 拉取本会话视频的句子时间表；返回新 Map，避免旧请求覆盖新会话。
  async function loadCueMap(conversation) {
    const next = new Map();
    if (!conversation?.videoId) return next;
    try {
      const data = await apiJson(`/videos/${conversation.videoId}/transcript`);
      for (const c of data.transcript?.cues ?? []) next.set(String(c.id), c.startMs);
    } catch {
      /* 还没转写：引用就按原文显示 */
    }
    return next;
  }

  const blockText = (content) =>
    typeof content === "string"
      ? content
      : (content ?? []).filter((b) => b.type === "text").map((b) => b.text).join("");

  function addBubble(container, who, text, markdown = false) {
    const el = document.createElement("div");
    el.className = "msg " + who;
    if (markdown) {
      el.innerHTML = renderMarkdown(text);
      decorate(el);
    } else el.textContent = text;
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

  async function loadHistory(container, id, token) {
    try {
      const data = await apiJson(`/conversations/${id}`);
      if (token !== session || conv?.id !== id) return;
      for (const m of data.messages ?? []) renderStoredMessage(container, m.content);
      container.scrollTop = container.scrollHeight;
    } catch (err) {
      if (token === session && conv?.id === id) addBubble(container, "error", "加载历史失败：" + err.message);
    }
  }

  function syncComposer() {
    if (!ui) return;
    ui.input.disabled = loading;
    ui.sendBtn.disabled = sending || loading;
  }

  function resetSession() {
    session++;
    abort?.abort();
    abort = null;
    sending = false;
    loading = false;
    conv = null;
    cueMap = new Map();
    if (ui) {
      ui.messages.replaceChildren();
      ui.input.value = "";
      syncComposer();
    }
  }

  async function send(container, input, sendBtn) {
    const text = input.value.trim();
    if (!text || sending || loading || !conv) return;

    const token = session;
    sending = true;
    syncComposer();

    addBubble(container, "me", text);
    input.value = "";
    container.scrollTop = container.scrollHeight;

    const toolEls = new Map();
    let kind = null;
    let append = null;
    const startBlock = (k) => {
      if (k === "bot") {
        const el = document.createElement("div");
        el.className = "msg bot";
        container.append(el);
        let raw = "";
        append = (t) => { raw += t; el.innerHTML = renderMarkdown(raw); decorate(el); };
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
      container.scrollTop = container.scrollHeight;
    };

    abort = new AbortController();
    try {
      const res = await apiFetch("/chat", { method: "POST", body: { conversationId: conv.id, text }, signal: abort.signal });
      if (!res.ok) {
        const data = await res.json().catch(() => null);
        addBubble(container, "error", data?.error?.message ?? `发送失败（HTTP ${res.status}）`);
        return;
      }
      for await (const msg of readEvents(res)) {
        if (token !== session) return;
        if (msg.type === "thinking") chunk("think", msg.text);
        else if (msg.type === "text") chunk("bot", msg.text);
        else if (msg.type === "tool") toolEls.set(msg.toolCallId, addTool(container, msg.toolName, "参数：" + JSON.stringify(msg.args ?? {})));
        else if (msg.type === "tool_end") {
          const t = toolEls.get(msg.toolCallId);
          if (t) {
            t.s.textContent = `${msg.isError ? "⚠️" : "🔧"} ${msg.toolName}`;
            t.b.textContent = msg.result || (msg.isError ? "调用失败" : "完成");
          }
        } else if (msg.type === "need_audio") {
          // 服务端缺音频，请求扩展上传；异步处理，不阻塞读流
          const note = addBubble(container, "bot", "（正在获取音频…）");
          container.scrollTop = container.scrollHeight;
          void (async () => {
            try {
              await onNeedAudio?.(msg.videoId, msg.videoKey);
              note.textContent = "（音频已上传，正在转写…）";
            } catch (err) {
              note.className = "msg error";
              note.textContent = "（获取音频失败：" + err.message + "）";
            }
          })();
        } else if (msg.type === "error") addBubble(container, "error", msg.message);
      }
      if (token !== session) return;
      // 本轮可能刚生成逐字稿：补上句子时间表，再把正文里的 [[cue:id]] 变成可点击
      if (conv?.videoId) {
        const nextCueMap = await loadCueMap(conv);
        if (token !== session) return;
        cueMap = nextCueMap;
        for (const el of container.querySelectorAll(".msg.bot")) decorate(el);
      }
      container.scrollTop = container.scrollHeight;
    } catch (err) {
      if (token === session && err.name !== "AbortError") {
        addBubble(container, "error", "连接失败：" + err.message);
        onError?.(err);
      }
    } finally {
      if (token === session) {
        sending = false;
        abort = null;
        syncComposer();
      }
    }
  }

  function build() {
    if (ui) return ui;
    const root = document.createElement("div");
    root.className = "chat-view";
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
    root.append(messages, composer);
    bodyEl.replaceChildren(root);

    composer.onsubmit = (e) => { e.preventDefault(); send(messages, input, sendBtn); };
    // 点正文里的 [[cue:id]] 时间按钮 → 跳转播放
    messages.addEventListener("click", (e) => {
      const btn = e.target.closest(".cue-ref");
      if (btn) onSeek?.(Number(btn.dataset.ms));
    });
    input.onkeydown = (e) => {
      // 中文输入法选词时按 Enter 只确认候选词，不发送消息。
      if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
        e.preventDefault();
        composer.requestSubmit();
      }
    };
    ui = { root, messages, input, sendBtn };
    syncComposer();
    return ui;
  }

  async function open(conversation) {
    if (!conversation) return reset();
    const { messages, input } = build();
    show();
    if (conv?.id === conversation.id) return;

    resetSession();
    conv = conversation;
    const token = session;
    loading = true;
    syncComposer();

    const nextCueMap = await loadCueMap(conversation);
    if (token !== session) return;
    cueMap = nextCueMap;

    await loadHistory(messages, conversation.id, token);
    if (token !== session) return;
    loading = false;
    syncComposer();
    input.focus();
  }

  function show() {
    build();
    ui.root.hidden = false;
  }

  function hide() {
    if (ui) ui.root.hidden = true;
  }

  function reset() {
    resetSession();
    hide();
  }

  function hasUnsentText() {
    return Boolean(ui?.input.value.trim());
  }

  function isSending() {
    return sending || loading;
  }

  return {
    open,
    show,
    hide,
    reset,
    hasUnsentText,
    isSending,
  };
}
