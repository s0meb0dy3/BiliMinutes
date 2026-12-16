<script setup lang="ts">
import { computed, ref } from 'vue';
import { BookOpenText, Check, Copy, ListVideo, Sparkles, Play, AudioLines } from '@lucide/vue';
import { formatTime, type Video } from '../types';

const props = defineProps<{ video?: Video; hidden: boolean; cueMap: Map<string, number>; time?: number }>();
defineEmits<{ retry: []; seek: [ms: number]; read: [cueId: string] }>();
// 只用本视频逐字稿的时间轴，旧视频没有章节时继续展示原摘要。
const chapters = computed(() => props.video?.chapters?.flatMap(chapter => {
  const ms = props.cueMap.get(chapter.cueId);
  return ms === undefined ? [] : [{ ...chapter, ms }];
}) ?? []);
const playing = computed(() => {
  const time = props.time;
  if (time === undefined) return;
  for (let index = chapters.value.length - 1; index >= 0; index--) {
    if (chapters.value[index].ms <= time) return chapters.value[index].cueId;
  }
});
const copyLabel = ref('复制笔记');
async function copyNotes() {
  const outline = chapters.value.map(chapter => `${formatTime(chapter.ms)}  ${chapter.title}`).join('\n');
  try {
    await navigator.clipboard.writeText([props.video?.summary, outline].filter(Boolean).join('\n\n'));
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
      <button v-if="video && !video.summary" class="tb-btn primary" :disabled="running" @click="$emit('retry')">
        {{ running ? '生成中…' : failed ? '重试生成' : '继续生成' }}
      </button>
    </Teleport>
    <div class="reader summary">
      <section v-if="video?.summary" class="overview">
        <header class="reader-heading">
          <h2 class="reader-title"><Sparkles :size="17"/>视频总结</h2>
          <button class="reading-link" title="复制总结和带时间的章节" @click="copyNotes"><component :is="copyLabel === '已复制' ? Check : Copy" :size="14"/><span aria-live="polite">{{ copyLabel }}</span></button>
        </header>
        <p class="reader-text">{{ video.summary }}</p>
      </section>
      <div v-else-if="failed" class="summary-error">{{ video?.error || '上次生成失败，可以重试。' }}</div>
      <div v-else class="right-empty">{{ !video ? '读取中…' : running ? '总结生成中…' : '这个视频还没有总结' }}</div>
      <section v-if="chapters.length" class="chapters">
        <h2 class="reader-title"><ListVideo :size="18"/>视频章节 <small>{{ chapters.length }}</small></h2>
        <div v-for="chapter in chapters" :key="chapter.cueId" class="chapter-row" :aria-current="chapter.cueId === playing ? 'time' : undefined">
          <button class="chapter" :data-time-ms="chapter.ms" :title="`从 ${formatTime(chapter.ms)} 播放`" @click="$emit('seek', chapter.ms)">
            <time><component :is="chapter.cueId === playing ? AudioLines : Play" :size="12"/>{{ formatTime(chapter.ms) }}</time>
            <span>{{ chapter.title }}</span>
          </button>
          <button class="reading-link read-chapter" :aria-label="`看原文：${chapter.title}`" @click="$emit('read', chapter.cueId)"><BookOpenText :size="14"/>看原文</button>
        </div>
      </section>
    </div>
  </div>
</template>
