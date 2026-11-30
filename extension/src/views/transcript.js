// 「转写」页：按说话人段落化展示，每段带头像 + 姓名/角色 + 时间戳；句子可点击跳转播放。
import { apiJson, apiFetch } from "../api.js";
import { paragraphize } from "../lib/transcript.js";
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

function renderParagraph(p, indexById, avatarUrls, speakers, onSeek) {
  const article = document.createElement("article");
  article.className = "paragraph";
  const index = indexById.get(p.speakerId) ?? 0;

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
  name.textContent = personName(p.speakerId, index, speakers);

  const time = document.createElement("button");
  time.type = "button";
  time.className = "timestamp";
  time.textContent = fmtTime(p.startMs);
  time.title = `跳转到 ${fmtTime(p.startMs)}`;
  time.onclick = () => onSeek?.(p.startMs);

  meta.append(avatar, name, time);

  const text = document.createElement("p");
  text.className = "paragraph-text";
  for (const cue of p.cues) {
    const sentence = document.createElement("span");
    sentence.className = "sentence";
    sentence.textContent = cue.text;
    sentence.title = `点击从 ${fmtTime(cue.startMs)} 播放`;
    sentence.onclick = () => onSeek?.(cue.startMs);
    text.append(sentence);
  }
  article.append(meta, text);
  return article;
}

export function createTranscriptView({ bodyEl, onSeek }) {
  let objectUrls = []; // 头像 blob URL，重渲染前要 revoke，避免泄漏

  function revokeAvatars() {
    for (const url of objectUrls) URL.revokeObjectURL(url);
    objectUrls = [];
  }

  function empty(text) {
    bodyEl.replaceChildren();
    const div = document.createElement("div");
    div.className = "right-empty";
    div.textContent = text;
    bodyEl.append(div);
  }

  async function load(conversation) {
    revokeAvatars();
    bodyEl.replaceChildren();
    if (!conversation?.videoId) return empty("这个会话没有关联视频");
    let data;
    try {
      data = await apiJson(`/videos/${conversation.videoId}/transcript`);
    } catch {
      return empty("逐字稿还没生成（分析中…）");
    }
    const { cues = [], speakers = {}, avatars = {} } = data.transcript ?? {};
    if (!cues.length) return empty("还没有逐字稿");

    const ids = Array.from(new Set(cues.map((c) => c.speakerId)));
    const indexById = new Map(ids.map((id, i) => [id, i]));
    const avatarUrls = await resolveAvatars(conversation.videoId, ids, avatars);
    for (const url of Object.values(avatarUrls)) if (url.startsWith("blob:")) objectUrls.push(url);
    const paragraphs = paragraphize(cues);

    const wrap = document.createElement("div");
    wrap.className = "reader transcript";
    for (const p of paragraphs) wrap.append(renderParagraph(p, indexById, avatarUrls, speakers, onSeek));
    bodyEl.append(wrap);
  }

  return { load };
}
