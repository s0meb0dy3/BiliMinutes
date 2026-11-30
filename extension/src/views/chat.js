// 右栏聊天：草稿/历史渲染 + 发送（SSE 流式：思考/正文/工具/要音频）。
import { apiFetch, apiJson } from "../api.js";
import { renderMarkdown } from "../lib/markdown.js";

function makeTitle(text) {
  const t = text.replace(/\s+/g, " ").trim();
  if (!t) return "新对话";
  return t.length > 16 ? t.slice(0, 16) + "…" : t;
}

export function createChatView({ titleEl, bodyEl, onCreateConversation, onNeedAudio, onSeek, onCaptureFaces }) {
  let conv = null;
  let abort = null;
  let sending = false;
  let ui = null;
  let cueMap = new Map(); // 句子 id → 起始毫秒（用于 [[cue:id]] 点击跳转）
  let hint = { variant: "info", text: "", actionLabel: "", action: null }; // 输入框上方胶囊（蓝=正常 / 琥珀=页面不一致）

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

  // 拉取本会话视频的句子时间表，供引用点击
  async function ensureCueMap(conversation) {
    cueMap = new Map();
    if (!conversation?.videoId) return;
    try {
      const data = await apiJson(`/videos/${conversation.videoId}/transcript`);
      for (const c of data.transcript?.cues ?? []) cueMap.set(String(c.id), c.startMs);
    } catch {
      /* 还没转写：引用就按原文显示 */
    }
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

  async function loadHistory(container, id) {
    try {
      const data = await apiJson(`/conversations/${id}`);
      for (const m of data.messages ?? []) renderStoredMessage(container, m.content);
      container.scrollTop = container.scrollHeight;
    } catch (err) {
      addBubble(container, "error", "加载历史失败：" + err.message);
    }
  }

  // 渲染输入框上方的胶囊（图标 + 文本 + 可选按钮），颜色按 variant
  function renderHint() {
    if (!ui) return;
    ui.hintEl.replaceChildren();
    if (!hint.text) {
      ui.hintEl.hidden = true;
      return;
    }
    ui.hintEl.hidden = false;
    ui.hintEl.className = "chat-hint " + (hint.variant === "warn" ? "warn" : "info");
    const icon = document.createElement("span");
    icon.className = "chat-hint-icon";
    icon.textContent = hint.variant === "warn" ? "⚠" : "🎬";
    const span = document.createElement("span");
    span.className = "chat-hint-text";
    span.textContent = hint.text;
    span.title = hint.text;
    ui.hintEl.append(icon, span);
    if (hint.actionLabel && hint.action) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "chat-hint-btn";
      b.textContent = hint.actionLabel;
      b.onclick = () => hint.action();
      ui.hintEl.append(b);
    }
  }

  function setHint(next) {
    hint = {
      variant: next?.variant === "warn" ? "warn" : "info",
      text: next?.text ?? "",
      actionLabel: next?.actionLabel ?? "",
      action: typeof next?.action === "function" ? next.action : null,
    };
    renderHint();
  }

  async function send(container, input, sendBtn) {
    const text = input.value.trim();
    if (!text || sending) return;
    sending = true;
    sendBtn.disabled = true;

    if (!conv) {
      try {
        conv = await onCreateConversation(makeTitle(text));
        if (titleEl) titleEl.textContent = conv.title || "新对话";
        await ensureCueMap(conv);
      } catch (err) {
        addBubble(container, "error", "创建会话失败：" + err.message);
        sending = false;
        sendBtn.disabled = false;
        return;
      }
    }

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
          } else if (msg.type === "capture_faces") {
            // 服务端要采帧检测人脸，请求扩展在页面截帧并回传
            const note = addBubble(container, "bot", "（正在画面里识别说话人…）");
            container.scrollTop = container.scrollHeight;
            void (async () => {
              try {
                await onCaptureFaces?.(msg);
                note.textContent = "（画面已采集）";
              } catch (err) {
                note.className = "msg error";
                note.textContent = "（采帧失败：" + err.message + "）";
              }
            })();
          } else if (msg.type === "error") addBubble(container, "error", msg.message);
        }
      }
      // 本轮可能刚生成逐字稿：补上句子时间表，再把正文里的 [[cue:id]] 变成可点击
      if (conv?.videoId) {
        await ensureCueMap(conv);
        for (const el of container.querySelectorAll(".msg.bot")) decorate(el);
      }
      container.scrollTop = container.scrollHeight;
    } catch (err) {
      if (err.name !== "AbortError") addBubble(container, "error", "连接失败：" + err.message);
    } finally {
      sending = false;
      sendBtn.disabled = false;
      abort = null;
    }
  }

  function build() {
    bodyEl.replaceChildren();
    const messages = document.createElement("div");
    messages.className = "chat-messages";
    const hintEl = document.createElement("div");
    hintEl.className = "chat-hint";
    hintEl.hidden = true;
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
    bodyEl.append(messages, hintEl, composer);

    composer.onsubmit = (e) => { e.preventDefault(); send(messages, input, sendBtn); };
    // 点正文里的 [[cue:id]] 时间按钮 → 跳转播放
    messages.addEventListener("click", (e) => {
      const btn = e.target.closest(".cue-ref");
      if (btn) onSeek?.(Number(btn.dataset.ms));
    });
    input.onkeydown = (e) => {
      if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); composer.requestSubmit(); }
    };
    input.focus();
    ui = { messages, input, sendBtn, hintEl };
    renderHint();
    return ui;
  }

  function sendPrompt(text) {
    if (!ui) return;
    ui.input.value = text;
    send(ui.messages, ui.input, ui.sendBtn);
  }

  async function open(conversation) {
    close();
    conv = conversation;
    if (titleEl) titleEl.textContent = conversation.title || "未命名对话";
    await ensureCueMap(conversation);
    const { messages } = build();
    loadHistory(messages, conversation.id);
  }

  function openDraft() {
    close();
    conv = null;
    if (titleEl) titleEl.textContent = "新对话";
    build();
  }

  function close() {
    abort?.abort();
    abort = null;
    conv = null;
    ui = null;
    bodyEl.replaceChildren();
  }

  return { open, openDraft, setHint, sendPrompt, close };
}
