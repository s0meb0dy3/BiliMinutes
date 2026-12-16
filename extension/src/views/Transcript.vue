<script setup lang="ts">
import { computed, nextTick, ref, shallowRef, watch } from 'vue';
import { apiFetch, apiJson } from '../api';
import { formatTime, type Labels, type Transcript, type Quote } from '../types';
import { ChevronDown, ChevronUp, Languages, LocateFixed, MessageCircle, Play, Search, X } from '@lucide/vue';
import { useSearch } from '../video/useSearch';
import { initialAvatar } from '../lib/avatar.js';
import { paragraphize, activeCueAt } from '../lib/transcript.js';

const props = defineProps<{ videoId: string; transcript?: Transcript; time?: number; hidden: boolean }>();
const emit = defineEmits<{ seek: [ms: number]; error: [message: string]; ask: [quote: Quote] }>();
const reader = ref<HTMLElement>();
const follow = ref(true);
const bilingual = ref(false);
const translating = ref(false);
const translated = shallowRef<Labels>();
const translations = computed(() => translated.value ?? props.transcript?.translations?.['zh-CN']);
const paragraphs = computed(() => paragraphize(props.transcript?.cues ?? []));
const active = computed(() => props.time === undefined ? null : activeCueAt(props.transcript?.cues ?? [], props.time));
const avatars = ref<Labels>({});
const selected = ref<Quote>();
const { query, matches, cursor, move } = useSearch(reader, follow, () => [props.transcript, bilingual.value]);
const located = ref<string>();

// 从章节进入只改变阅读位置，不触发播放器跳转。
async function locate(cueId: string) {
  follow.value = false;
  located.value = cueId;
  await nextTick();
  const target = reader.value?.querySelector<HTMLElement>('.sentence.located');
  target?.scrollIntoView({ block: 'center' });
  target?.focus({ preventScroll: true });
}
defineExpose({ locate });
watch(query, () => { located.value = undefined; });
watch(follow, enabled => { if (enabled) located.value = undefined; });

// 双语开关会改变前面所有段落的高度。按原句与视口的距离复位，而非复用 scrollTop。
watch(bilingual, async () => {
  const area = reader.value;
  if (!area || props.hidden || query.value) return;
  const top = area.getBoundingClientRect().top;
  const anchor = [...area.querySelectorAll('.paragraph-text:not(.translation) .sentence')]
    .find(node => node.getBoundingClientRect().bottom > top);
  if (!anchor) return;
  const before = anchor.getBoundingClientRect().top;
  await nextTick();
  area.scrollTop += anchor.getBoundingClientRect().top - before;
});

// 仅提取句子里的选区，跨段时不带说话人和时间标签。
function selectText() {
  selected.value = undefined;
  const selection = window.getSelection();
  if (!selection?.rangeCount || selection.isCollapsed || !reader.value) return;
  const range = selection.getRangeAt(0);
  if (!reader.value.contains(range.commonAncestorContainer)) return;
  const parts = [...reader.value.querySelectorAll<HTMLElement>('.sentence')].filter(node => range.intersectsNode(node));
  if (!parts.length) return;
  const text = parts.map(node => {
    const slice = range.cloneRange();
    if (!node.contains(range.startContainer)) slice.setStartBefore(node);
    if (!node.contains(range.endContainer)) slice.setEndAfter(node);
    return slice.toString();
  }).join('').trim();
  if (!text) return;
  follow.value = false;
  selected.value = { text, cueIds: [...new Set(parts.map(node => node.dataset.cueId!))], startMs: Number(parts[0].dataset.timeMs) };
}

function ask() {
  emit('ask', selected.value!);
  window.getSelection()?.removeAllRanges();
  selected.value = undefined;
}
watch(() => props.hidden, () => { selected.value = undefined; });

// 人物发布时只更新署名和头像，不替换阅读容器。
const speakers = computed(() => {
  const ids = new Set(props.transcript?.cues.map(cue => cue.speakerId));
  return Object.fromEntries([...ids].map((id, index) => {
    const label = /^\d+$/.test(id) ? String(Number(id) + 1) : String.fromCharCode(65 + index % 26);
    const name = props.transcript?.speakers[id];
    return [id, { name: name || `说话人 ${label}`, avatar: initialAvatar(name?.trim()[0] || label, `speaker-${id}`) }];
  }));
});
watch(() => props.transcript?.avatars, (files, _, cleanup) => {
  const controller = new AbortController();
  cleanup(() => {
    controller.abort();
    Object.values(avatars.value).forEach(url => URL.revokeObjectURL(url));
    avatars.value = {};
  });
  for (const [id, file] of Object.entries(files ?? {})) {
    void apiFetch(`/videos/${props.videoId}/files/${file}`, { signal: controller.signal })
      .then(async result => {
        if (!result.ok) return;
        const blob = await result.blob();
        if (!controller.signal.aborted) avatars.value[id] = URL.createObjectURL(blob);
      }).catch(() => {});
  }
}, { immediate: true });

async function translate() {
  if (translations.value) {
    bilingual.value = !bilingual.value;
    return;
  }
  translating.value = true;
  try {
    const result = await apiJson(`/videos/${props.videoId}/translate`, { method: 'POST', body: {} });
    translated.value = result.translations;
    bilingual.value = true;
  } catch (error) { emit('error', `翻译失败：${error}`); }
  finally { translating.value = false; }
}

// 只在命中句子变化时滚动。用户手动阅读时不抢位置。
watch([active, follow, () => props.hidden], async () => {
  if (!follow.value || props.hidden || located.value) return;
  await nextTick();
  const area = reader.value;
  const node = area?.querySelector('.sentence.active');
  if (!area || !node) return;
  const sentence = node.getBoundingClientRect();
  const view = area.getBoundingClientRect();
  if (sentence.top < view.top + 40 || sentence.bottom > view.bottom - 40) {
    area.scrollBy({ top: sentence.top - view.top - area.clientHeight / 3, behavior: 'smooth' });
  }
});
function jump(event: MouseEvent) {
  if (!window.getSelection()?.isCollapsed) return;
  const node = (event.target as Element).closest<HTMLElement>('[data-time-ms]');
  if (node) {
    located.value = undefined;
    emit('seek', Number(node.dataset.timeMs));
  }
}
</script>

<template>
  <div id="transcript-host" class="view-host" :hidden="hidden">
    <div v-if="transcript" class="reading-tools">
      <div class="search-box" @keydown.esc.stop="query = ''">
        <Search :size="15"/>
        <input v-model="query" aria-label="搜索逐字稿" placeholder="搜索逐字稿" @keydown.enter="!$event.isComposing && move($event.shiftKey ? -1 : 1)">
        <template v-if="query">
          <span aria-live="polite">{{ matches.length ? `${cursor + 1}/${matches.length}` : '无结果' }}</span>
          <button class="icon-btn" aria-label="上一个" :disabled="!matches.length" @click="move(-1)"><ChevronUp :size="16"/></button>
          <button class="icon-btn" aria-label="下一个" :disabled="!matches.length" @click="move(1)"><ChevronDown :size="16"/></button>
          <button class="icon-btn" aria-label="清空搜索" @click="query = ''"><X :size="15"/></button>
        </template>
      </div>
      <div v-show="!query" id="transcript-actions" class="tab-action-group">
        <button class="tb-btn" :class="{ active: follow }" :aria-pressed="follow" title="跟随播放" @click="follow = !follow"><LocateFixed :size="15"/>跟随<span class="sr-only">播放：{{ follow ? '开' : '关' }}</span></button>
        <button class="tb-btn" :disabled="translating" :class="{ active: bilingual }" @click="translate"><Languages :size="16"/>{{ translating ? '翻译中…' : !translations ? '翻译' : bilingual ? '隐藏译文' : '显示译文' }}</button>
      </div>
    </div>
    <div v-if="transcript" ref="reader" class="reader transcript" @wheel.passive="follow = false" @touchmove.passive="follow = false" @click="jump" @mouseup="selectText" @keyup="selectText">
      <article v-for="part in paragraphs" :key="part.id" class="paragraph" :class="{ 'active-paragraph': part.cues.some(cue => cue.id === active) }">
        <div class="paragraph-meta">
          <span class="avatar"><img class="avatar-image" alt="" :src="avatars[part.speakerId] || speakers[part.speakerId].avatar"></span>
          <span class="person-name">{{ speakers[part.speakerId].name }}</span>
          <button class="timestamp" :data-time-ms="part.startMs" :title="`从 ${formatTime(part.startMs)} 播放`"><Play :size="11" fill="currentColor"/>{{ formatTime(part.startMs) }}</button>
        </div>
        <p v-for="line in bilingual ? 2 : 1" :key="line" class="paragraph-text" :class="{ translation: line === 2 }">
          <span v-for="cue in part.cues" :key="cue.id" class="sentence" :class="{ active: cue.id === active, located: line === 1 && cue.id === located }"
            :tabindex="line === 1 && cue.id === located ? -1 : undefined"
            :data-cue-id="cue.id" :data-time-ms="cue.startMs" :title="`点击从 ${formatTime(cue.startMs)} 播放`">{{ line === 1 ? cue.text : translations?.[cue.id] }}</span>
        </p>
      </article>
    </div>
    <button v-if="selected" class="ask-selection" @mousedown.prevent @click="ask"><MessageCircle :size="16"/>引用追问 · {{ formatTime(selected.startMs) }}</button>
    <button v-else-if="!follow && active && !query" class="resume-follow" @click="follow = true"><LocateFixed :size="15"/>回到播放位置</button>
  </div>
</template>

<style>
::highlight(matches) { background-color: #ffedaa; color: var(--ink); }
::highlight(current-match) { background-color: #ffc56f; color: var(--ink); }
</style>
