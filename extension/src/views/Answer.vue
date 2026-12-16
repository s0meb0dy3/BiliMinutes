<script setup lang="ts">
import { computed } from 'vue';
import { ChevronDown, Play, Layers } from '@lucide/vue';
import { renderMarkdown } from '../lib/markdown.js';
import { formatTime, type Cue, type Labels } from '../types';

import type { AnswerPart, Frame } from '../video/turns';

const props = defineProps<{ parts: AnswerPart[]; frames: Frame[]; cues: Map<string, Cue>; speakers?: Labels }>();
const emit = defineEmits<{ seek: [ms: number] }>();

// 模型只给编号。时间、说话人和原文都从本视频取，不采信模型拼出的引文。
const answer = computed(() => {
  const sources = new Map<string, Cue>();
  const html = props.parts.map(part => renderMarkdown(part.text).replace(/\[\[cue:(\d+)\]\]/g, (_raw, id) => {
    const cue = props.cues.get(id);
    if (!cue || !part.ids.includes(id) || !Number.isFinite(cue.startMs)) return '';
    sources.set(id, cue);
    return `<button type="button" class="cue-ref" data-ms="${cue.startMs}" title="跳转到原视频">${formatTime(cue.startMs)}</button>`;
  })).join('');
  return { html, sources: [...sources.values()] };
});
function jump(event: MouseEvent) {
  const button = (event.target as Element).closest<HTMLElement>('.cue-ref');
  if (button) emit('seek', Number(button.dataset.ms));
}
</script>

<template>
  <div class="msg bot">
    <div class="answer-body" @click="jump" v-html="answer.html"></div>
    <details v-if="answer.sources.length || frames.length" class="answer-sources" open>
      <summary><Layers :size="15"/>视频依据
        <span v-if="answer.sources.length">{{ answer.sources.length }} 条原文</span>
        <span v-if="frames.length">{{ frames.length }} 张画面</span>
        <ChevronDown class="disclosure" :size="15"/>
      </summary>
      <div v-if="frames.length" class="video-evidence" aria-label="查阅画面">
        <button v-for="frame in frames" :key="frame.timeMs" class="frame-link" :data-time-ms="frame.timeMs" @click="emit('seek', frame.timeMs)">
          <img :src="`data:image/jpeg;base64,${frame.preview}`" :alt="`跳转到视频 ${formatTime(frame.timeMs)}`">
          <span><Play :size="10" fill="currentColor"/>{{ formatTime(frame.timeMs) }}</span>
        </button>
      </div>
      <button v-for="cue in answer.sources" :key="cue.id" class="source-row" :data-time-ms="cue.startMs" @click="emit('seek', cue.startMs)">
        <span><Play :size="11" fill="currentColor"/>{{ formatTime(cue.startMs) }}<b>{{ speakers?.[cue.speakerId] }}</b></span>
        {{ cue.text }}
      </button>
    </details>
  </div>
</template>
