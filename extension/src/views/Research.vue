<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { BookOpen, Check, ChevronDown, CircleAlert, Clock3, Globe, LoaderCircle, Search, Video } from '@lucide/vue';
import type { Step } from '../video/turns';

const props = defineProps<{ steps: Step[]; running: boolean; count: number; images: number }>();
const icons: Record<string, typeof Search> = {
  search_transcript: Search, inspect_video: Video, get_playback_context: Clock3, web_search: Globe,
};
const expanded = ref(props.running);
watch(() => props.running, running => { expanded.value = running; });
const failed = computed(() => props.steps.filter(step => step.failed).length);
const summary = computed(() => {
  if (props.running) return props.steps.some(step => step.pending) ? '正在查阅资料' : '正在整理回答';
  const parts = [];
  if (props.count) parts.push(`${props.count} 句原文`);
  if (props.images) parts.push(`${props.images} 张画面`);
  if (parts.length) return `已查阅 ${parts.join(' · ')}`;
  return `查阅过程 · ${props.steps.length} 步`;
});
</script>

<template>
  <section class="research" :class="{ running }">
    <button class="research-toggle" :aria-expanded="expanded" @click="expanded = !expanded">
      <LoaderCircle v-if="running" class="animate-spin" :size="15"/><BookOpen v-else :size="15"/>
      <span role="status">{{ summary }}</span>
      <span v-if="failed" class="research-failed">{{ failed }} 步未完成</span>
      <ChevronDown class="disclosure" :size="14"/>
    </button>
    <ol v-show="expanded" class="research-list">
      <li v-for="(step, index) in steps" :key="index" class="msg tool" :class="{ failed: step.failed }" :data-tool="step.name">
        <component :is="icons[step.name] ?? BookOpen" :size="14"/>
        <span>{{ step.text }}</span>
        <LoaderCircle v-if="step.pending" class="animate-spin" :size="13"/>
        <CircleAlert v-else-if="step.failed" :size="13"/><Check v-else :size="13"/>
      </li>
    </ol>
  </section>
</template>
