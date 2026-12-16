<script setup lang="ts">
import { computed } from 'vue';
import type { Video } from '../types';

const props = defineProps<{ video?: Video }>();
defineEmits<{ retry: [] }>();
const steps = ['获取音频', '转写', '总结与说话人'];
const failed = computed(() => props.video?.analysisStatus === 'failed' || props.video?.status === 'failed');
const stage = computed(() => {
  if (props.video?.hasTranscript) return 2;
  return props.video?.status === 'awaiting_audio' ? 0 : 1;
});
</script>

<template>
  <div id="job-progress" class="job-progress" :class="{ error: failed }" :hidden="!failed && video?.analysisStatus !== 'running'">
    <div class="job-head">
      <span class="job-title">{{ failed ? '视频处理失败' : '正在准备这个视频' }}</span>
      <button v-if="failed" class="job-retry" @click="$emit('retry')">重试</button>
      <span v-else class="job-hint">也可以继续聊天</span>
    </div>
    <div class="job-steps">
      <span v-for="(step, index) in steps" :key="step" class="job-step" :class="{ done: index < stage, now: index === stage }">
        <i class="job-dot">{{ index < stage ? '✓' : index + 1 }}</i>{{ step }}
      </span>
    </div>
    <p v-if="failed && video?.error" class="job-error">{{ video.error }}</p>
  </div>
</template>
