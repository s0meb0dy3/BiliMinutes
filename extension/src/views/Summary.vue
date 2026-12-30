<script setup lang="ts">
import { computed, ref, watchPostEffect } from 'vue';
import { AudioLines, BookOpenText, Bookmark, Check, Clock3, Copy, ListVideo, Play } from '@lucide/vue';
import { formatTime, type Cue, type Speakers, type Video } from '../types';
import { observePreviews } from '../video/preview';

const props = defineProps<{
  videoKey: string; video?: Video; cues?: Cue[]; speakers: Speakers; time?: number; hidden: boolean;
}>();
defineEmits<{ retry: []; seek: [ms: number]; read: [cueId: string] }>();

// 强调短语仍是概述里的原文，分段渲染，复制时直接使用完整的纯文本。
const lead = computed(() => {
  const text = props.video?.summary ?? '';
  const focus = props.video?.summaryFocus;
  const at = focus ? text.indexOf(focus) : -1;
  if (!focus || at < 0) return { before: text };
  return { before: text.slice(0, at), focus, after: text.slice(at + focus.length) };
});
// 总结只列已识别的署名，完整的说话人编号保留在转写里。
const people = computed(() => Object.values(props.speakers).filter(person => person.named));
const duration = computed(() => props.video?.durationMs ?? props.cues?.at(-1)?.endMs ?? 0);

// 看点从原话开始播放，章节从首句开始播放，两者都沿用同一份逐字稿。
const cueMap = computed(() => new Map(props.cues?.map(cue => [cue.id, cue])));
const points = computed(() => props.video?.highlights?.flatMap(point => {
  const cue = cueMap.value.get(point.cueId);
  return cue ? [{ ...point, ms: cue.startMs, endMs: cue.endMs }] : [];
}) ?? []);
const chapters = computed(() => {
  const rows = props.video?.chapters?.flatMap(chapter => {
    const cue = cueMap.value.get(chapter.cueId);
    return cue ? [{ ...chapter, ms: cue.startMs }] : [];
  }) ?? [];
  return rows.map((row, i) => ({ ...row, endMs: rows[i + 1]?.ms ?? duration.value }));
});
function playing(start: number, end: number) {
  return props.time !== undefined && props.time >= start && props.time < end;
}
function progress(start: number, end: number) {
  const ratio = ((props.time ?? 0) - start) / Math.max(1, end - start);
  return Math.max(0, Math.min(1, ratio)) * 100 + '%';
}

// 播放进度只影响高亮，不触发重新取图。
const chapterList = ref<HTMLElement>();
watchPostEffect(cleanup => {
  if (!chapterList.value) return;
  const canvases = Array.from(chapterList.value.querySelectorAll('canvas'));
  const pointTimes = points.value.map(point => (point.ms + point.endMs) / 2);
  cleanup(observePreviews(props.videoKey, chapters.value, pointTimes, canvases));
});

const copyLabel = ref('复制笔记');
async function copyNotes() {
  const notes = [props.video?.summary];
  if (points.value.length) {
    notes.push('核心看点\n' + points.value.map(p => `${formatTime(p.ms)}  ${p.text}`).join('\n'));
  }
  if (chapters.value.length) {
    const outline = chapters.value.map(c => `${formatTime(c.ms)}  ${c.title}`).join('\n');
    notes.push(points.value.length ? '视频章节\n' + outline : outline);
  }
  try {
    await navigator.clipboard.writeText(notes.join('\n\n'));
    copyLabel.value = '已复制';
  } catch { copyLabel.value = '复制失败'; }
  window.setTimeout(() => { copyLabel.value = '复制笔记'; }, 1800);
}
const running = computed(() => props.video?.analysisStatus === 'running');
const failed = computed(() => props.video?.analysisStatus === 'failed' || props.video?.status === 'failed');
</script>

<template>
  <div id="summary-host" class="view-host" :hidden="hidden">
    <Teleport defer to="#summary-actions">
      <button v-if="video?.summary" class="reading-link copy-notes" title="复制概述、看点和带时间的章节" @click="copyNotes">
        <component :is="copyLabel === '已复制' ? Check : Copy" :size="14"/><span aria-live="polite">{{ copyLabel }}</span>
      </button>
      <button v-else-if="video" class="tb-btn primary" :disabled="running" @click="$emit('retry')">
        {{ running ? '生成中…' : failed ? '重试生成' : '继续生成' }}
      </button>
    </Teleport>
    <div class="reader summary">
      <section v-if="video?.summary" class="overview" aria-label="视频总结">
        <p class="reader-text" :class="{ 'short-lead': video.highlights != null }">{{ lead.before }}<mark v-if="lead.focus">{{ lead.focus }}</mark>{{ lead.after }}</p>
        <div v-if="people.length || duration" class="summary-meta">
          <div v-if="people.length <= 2" class="summary-people">
            <span v-for="(person, i) in people" :key="i" class="summary-speaker">
              <img :src="person.avatar" alt=""><span :title="person.name">{{ person.name }}</span>
            </span>
          </div>
          <div v-else class="summary-people" :title="people.map(p => p.name).join('、')">
            <span class="speaker-stack"><img v-for="(person, i) in people.slice(0, 4)" :key="i" :src="person.avatar" :alt="person.name"></span>
            <span class="speaker-names">{{ people[0].name }}、{{ people[1].name }}</span>
            <span class="speaker-count">等 {{ people.length }} 人</span>
          </div>
          <span v-if="duration" class="summary-duration"><Clock3 :size="13"/>{{ formatTime(duration) }}</span>
        </div>
      </section>
      <div v-else-if="failed" class="summary-error">{{ video?.error || '上次生成失败，可以重试。' }}</div>
      <div v-else class="right-empty">{{ !video ? '读取中…' : running ? '总结生成中…' : '这个视频还没有总结' }}</div>

      <section v-if="points.length" class="summary-points">
        <h2 class="reader-title"><Bookmark :size="16"/>核心看点</h2>
        <button v-for="point in points" :key="point.cueId" class="summary-point" :data-time-ms="point.ms"
          :aria-current="playing(point.ms, point.endMs) ? 'time' : undefined"
          :title="`从 ${formatTime(point.ms)} 播放`" @click="$emit('seek', point.ms)">
          <time><component :is="playing(point.ms, point.endMs) ? AudioLines : Play" :size="12"/>{{ formatTime(point.ms) }}</time>
          <span>{{ point.text }}</span>
        </button>
      </section>
      <section v-if="chapters.length" ref="chapterList" class="chapters">
        <h2 class="reader-title"><ListVideo :size="17"/>视频章节</h2>
        <div class="chapter-timeline" aria-hidden="true">
          <span v-for="chapter in chapters" :key="chapter.cueId" :style="{ flexGrow: chapter.endMs - chapter.ms }">
            <i :style="{ width: progress(chapter.ms, chapter.endMs) }"></i>
          </span>
        </div>
        <div v-for="chapter in chapters" :key="chapter.cueId" class="chapter-row" :aria-current="playing(chapter.ms, chapter.endMs) ? 'time' : undefined">
          <button class="chapter" :data-time-ms="chapter.ms" :title="`从 ${formatTime(chapter.ms)} 播放`" @click="$emit('seek', chapter.ms)">
            <span class="chapter-preview">
              <canvas width="224" height="126" aria-hidden="true"></canvas>
              <time><component :is="playing(chapter.ms, chapter.endMs) ? AudioLines : Play" :size="12"/>{{ formatTime(chapter.ms) }}</time>
            </span>
            <span>{{ chapter.title }}</span>
          </button>
          <button class="reading-link read-chapter" :aria-label="`看原文：${chapter.title}`" @click="$emit('read', chapter.cueId)"><BookOpenText :size="14"/>看原文</button>
        </div>
      </section>
    </div>
  </div>
</template>
