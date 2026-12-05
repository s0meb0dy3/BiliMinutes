// 「转写」页：按说话人段落化（头像/名字/时间戳）+ 点击跳转 + 播放跟随高亮 + 翻译（简体中文）双语显示。
import { apiJson, apiFetch } from "../api.js";
import { paragraphize, activeCueAt } from "../lib/transcript.js";
import { initialAvatar } from "../lib/avatar.js";

function fmtTime(ms) {
  const s = Math.floor(ms / 1000);
  return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
}

// 数字说话人取「+1」，其它按索引给字母，作为默认头像文字
function avatarLabel(speakerId, index) {
  const n = Number(speakerId);
  return Number.isInteger(n) && n >= 0 ? String(n + 1) : String.fromCharCode(65 + (index % 26));
}

function personName(speakerId, index, speakers) {
  const label = speakers?.[speakerId];
  if (label && label.trim()) return label.trim();
  return `说话人 ${avatarLabel(speakerId, index)}`;
}

// 每位说话人的头像地址：有真实头像就取文件（带 token），否则用默认数字彩色头像
async function resolveAvatars(videoId, ids, avatarsBySpeaker) {
  const map = {};
  for (let i = 0; i < ids.length; i++) {
    const id = ids[i];
    const fileId = avatarsBySpeaker?.[id];
    if (fileId) {
      try {
        const res = await apiFetch(`/videos/${videoId}/files/${fileId}`);
        if (res.ok) {
          map[id] = URL.createObjectURL(await res.blob());
          continue;
        }
      } catch {
        /* 取不到就退回默认头像 */
      }
    }
    map[id] = initialAvatar(avatarLabel(id, i), `speaker-${id}`);
  }
  return map;
}

export function createTranscriptView({ bodyEl, actionsEl, onSeek, onError }) {
  let state = null;         // { videoId, cues, speakers, indexById, cuesById }
  let avatarUrls = {};
  let objectUrls = [];
  let translations = null;  // cueId → 译文
  let bilingual = false;    // 是否显示译文
  let follow = true;        // 是否跟随播放自动滚动
  let cueNodes = new Map();       // cueId → [span]
  let paragraphNodes = new Map(); // paragraphId → article
  let activeCue = null;
  let activeParagraph = null;
  let scrollEl = null;

  function revokeAvatars() {
    for (const url of objectUrls) URL.revokeObjectURL(url);
    objectUrls = [];
  }

  function reset() {
    revokeAvatars();
    bodyEl.replaceChildren();
    actionsEl.replaceChildren();
    state = null;
    translations = null;
    bilingual = false;
    follow = true;
    cueNodes = new Map();
    paragraphNodes = new Map();
    activeCue = null;
    activeParagraph = null;
    scrollEl = null;
  }

  function empty(text) {
    bodyEl.replaceChildren();
    if (actionsEl) actionsEl.replaceChildren();
    const div = document.createElement("div");
    div.className = "right-empty";
    div.textContent = text;
    bodyEl.append(div);
  }

  function renderParagraph(p) {
    const article = document.createElement("article");
    article.className = "paragraph";
    article.dataset.paragraphId = p.id;
    article.dataset.speakerId = p.speakerId;
    const index = state.indexById.get(p.speakerId) ?? 0;

    const meta = document.createElement("div");
    meta.className = "paragraph-meta";
    const avatar = document.createElement("span");
    avatar.className = "avatar";
    const img = document.createElement("img");
    img.className = "avatar-image";
    img.alt = "";
    img.src = avatarUrls[p.speakerId];
    avatar.append(img);

    const name = document.createElement("span");
    name.className = "person-name";
    name.textContent = personName(p.speakerId, index, state.speakers);

    const time = document.createElement("button");
    time.type = "button";
    time.className = "timestamp";
    time.textContent = fmtTime(p.startMs);
    time.dataset.cueId = String(p.cues[0].id);
    time.dataset.timeMs = String(p.startMs);
    meta.append(avatar, name, time);

    const text = document.createElement("p");
    text.className = "paragraph-text";
    for (const cue of p.cues) {
      const sentence = document.createElement("span");
      sentence.className = "sentence";
      sentence.dataset.cueId = String(cue.id);
      sentence.dataset.paragraphId = p.id;
      sentence.dataset.timeMs = String(cue.startMs);
      sentence.textContent = cue.text;
      sentence.title = `点击从 ${fmtTime(cue.startMs)} 播放`;
      text.append(sentence);
      const nodes = cueNodes.get(String(cue.id)) || [];
      nodes.push(sentence);
      cueNodes.set(String(cue.id), nodes);
    }
    article.append(meta, text);

    // 译文（双语）：按句渲染，和原文同 cueId，可点击播放、与原文同步高亮
    if (bilingual && translations) {
      const tr = document.createElement("p");
      tr.className = "paragraph-text translation";
      for (const cue of p.cues) {
        const text = translations[String(cue.id)];
        if (!text) continue;
        const span = document.createElement("span");
        span.className = "sentence";
        span.dataset.cueId = String(cue.id);
        span.dataset.paragraphId = p.id;
        span.dataset.timeMs = String(cue.startMs);
        span.textContent = text;
        span.title = `点击从 ${fmtTime(cue.startMs)} 播放`;
        tr.append(span);
        const nodes = cueNodes.get(String(cue.id)) || [];
        nodes.push(span);
        cueNodes.set(String(cue.id), nodes);
      }
      article.append(tr);
    }

    paragraphNodes.set(p.id, article);
    return article;
  }

  function render() {
    bodyEl.replaceChildren();
    if (actionsEl) actionsEl.replaceChildren();
    if (!state) return;
    cueNodes = new Map();
    paragraphNodes = new Map();
    activeCue = null;
    activeParagraph = null;

    // 工具栏按钮（跟随播放 + 翻译）放到 tab 行右侧
    const followBtn = document.createElement("button");
    followBtn.type = "button";
    followBtn.className = "tb-btn" + (follow ? " active" : "");
    followBtn.textContent = follow ? "跟随播放：开" : "跟随播放：关";
    followBtn.onclick = () => {
      follow = !follow;
      followBtn.textContent = follow ? "跟随播放：开" : "跟随播放：关";
      followBtn.classList.toggle("active", follow);
      if (follow) scrollToActive();
    };
    const trBtn = document.createElement("button");
    trBtn.type = "button";
    trBtn.className = "tb-btn";
    trBtn.textContent = translations ? (bilingual ? "隐藏译文" : "显示译文") : "翻译";
    trBtn.onclick = () => {
      if (translations) {
        bilingual = !bilingual;
        render();
      } else {
        void doTranslate(trBtn);
      }
    };
    if (actionsEl) actionsEl.append(followBtn, trBtn);

    scrollEl = document.createElement("div");
    scrollEl.className = "reader transcript";
    // 用户手动滚动 → 暂停跟随
    const pauseFollow = () => {
      if (!follow) return;
      follow = false;
      followBtn.textContent = "跟随播放：关";
      followBtn.classList.remove("active");
    };
    scrollEl.addEventListener("wheel", pauseFollow, { passive: true });
    scrollEl.addEventListener("touchmove", pauseFollow, { passive: true });
    // 整个转写区只挂一个点击监听，长视频下不再为每个句子创建闭包和监听器。
    scrollEl.addEventListener("click", (e) => {
      const target = e.target.closest?.("[data-time-ms]");
      if (!target || !scrollEl.contains(target)) return;
      const ms = Number(target.dataset.timeMs);
      if (!Number.isFinite(ms)) return;
      // 先高亮被点击的句子，再异步通知播放器，避免等待轮询造成“点了没反应”。
      if (target.dataset.cueId) setActive(String(target.dataset.cueId), { scroll: false });
      onSeek?.(ms);
    });

    const paragraphs = paragraphize(state.cues);
    const fragment = document.createDocumentFragment();
    for (const p of paragraphs) fragment.append(renderParagraph(p));
    scrollEl.append(fragment);

    bodyEl.append(scrollEl);
  }

  async function doTranslate(btn) {
    if (!state) return;
    const videoId = state.videoId;
    btn.disabled = true;
    btn.textContent = "翻译中…";
    try {
      const data = await apiJson(`/videos/${videoId}/translate`, { method: "POST", body: {} });
      // 返回时如果已经换了视频，不把旧译文画到新页面上。
      if (state?.videoId !== videoId) return;
      translations = data.translations ?? {};
      bilingual = true;
      render();
    } catch (err) {
      if (state?.videoId !== videoId) return;
      btn.disabled = false;
      btn.textContent = "翻译";
      onError?.("翻译失败：" + err.message);
    }
  }

  function scrollToActive() {
    if (!follow || !scrollEl || !activeCue) return;
    const node = (cueNodes.get(activeCue) || [])[0];
    if (!node) return;
    const target = node.getBoundingClientRect();
    const view = scrollEl.getBoundingClientRect();
    if (target.top < view.top + 40 || target.bottom > view.bottom - 40) {
      scrollEl.scrollTo({ top: scrollEl.scrollTop + target.top - view.top - scrollEl.clientHeight / 3, behavior: "smooth" });
    }
  }

  function setActive(cueId, { scroll = true } = {}) {
    if (activeCue === cueId) return;
    for (const node of cueNodes.get(activeCue) || []) node.classList.remove("active");
    if (activeParagraph) paragraphNodes.get(activeParagraph)?.classList.remove("active-paragraph");
    const nodes = cueNodes.get(cueId) || [];
    for (const node of nodes) node.classList.add("active");
    activeCue = cueId;
    activeParagraph = nodes[0]?.dataset.paragraphId ?? null;
    if (activeParagraph) paragraphNodes.get(activeParagraph)?.classList.add("active-paragraph");
    if (scroll) scrollToActive();
  }

  // 由播放进度驱动高亮
  function setActiveTime(timeMs) {
    if (!state) return;
    setActive(activeCueAt(state.cues, timeMs));
  }

  async function load(conversation, isCurrent = () => true, refresh = false) {
    const keepReader = refresh && state?.videoId === conversation?.videoId && bodyEl.contains(scrollEl);
    if (!keepReader) {
      reset();
    }
    if (!conversation?.videoId) return empty("这个会话没有关联视频");

    let data;
    try {
      data = await apiJson(`/videos/${conversation.videoId}/transcript`);
    } catch {
      if (isCurrent()) empty("逐字稿还没生成");
      return;
    }
    if (!isCurrent()) return;
    const t = data.transcript ?? {};
    const cues = t.cues ?? [];
    if (!cues.length) return empty("还没有逐字稿");

    const ids = Array.from(new Set(cues.map((c) => c.speakerId)));
    const urls = await resolveAvatars(conversation.videoId, ids, t.avatars ?? {});
    if (!isCurrent()) {
      for (const url of Object.values(urls)) if (url.startsWith("blob:")) URL.revokeObjectURL(url);
      return;
    }
    revokeAvatars();
    avatarUrls = urls;
    for (const url of Object.values(avatarUrls)) if (url.startsWith("blob:")) objectUrls.push(url);

    if (keepReader) {
      // 只替换段落署名和头像，不重建正文或改变跟随、翻译与滚动位置。
      state.speakers = t.speakers ?? {};
      for (const article of scrollEl.querySelectorAll(".paragraph")) {
        const id = article.dataset.speakerId;
        article.querySelector(".avatar-image").src = urls[id];
        article.querySelector(".person-name").textContent = personName(id, state.indexById.get(id), state.speakers);
      }
      return;
    }
    translations = t.translations?.["zh-CN"] ?? null;
    state = {
      videoId: conversation.videoId,
      cues,
      speakers: t.speakers ?? {},
      indexById: new Map(ids.map((id, i) => [id, i])),
    };
    render();
  }

  return { load, setActiveTime, reset };
}
