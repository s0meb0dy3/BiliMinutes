<script setup lang="ts">
import { computed, nextTick, onUnmounted, ref, watch } from 'vue';
import { apiFetch, apiJson, readEvents } from '../api';
import Answer from './Answer.vue';
import Research from './Research.vue';
import { appendText, createTurn, finishStep, startStep, type Step, type Turn } from '../video/turns';
import { captureVideo, uploadAudio } from '../video/media';
import { getActiveVideoContext, getPlayback } from '../lib/page.js';
import { formatTime, type Conversation, type Quote, type Transcript } from '../types';
import { X, MessageCircle, LoaderCircle, Video } from '@lucide/vue';

const props = defineProps<{ conversation: Conversation; active: boolean; visible: boolean; transcript?: Transcript; time?: number }>();
const includeVideo = ref(true);
const emit = defineEmits<{ seek: [ms: number]; refresh: []; retain: [keep: boolean] }>();
const cues = computed(() => new Map(props.transcript?.cues.map(cue => [cue.id, cue])));
const turns = ref<Turn[]>([]);
const historyError = ref('');
const input = ref<HTMLTextAreaElement>();
const list = ref<HTMLElement>();
const history = ref<'idle' | 'loading' | 'ready'>('idle');
const loading = computed(() => history.value !== 'ready');
const sending = ref(false);
const lifetime = new AbortController();
let turn: AbortController | undefined;
function stop() { turn?.abort(); }
onUnmounted(() => { lifetime.abort(); stop(); });
const quote = ref<Quote>();
const draft = ref('');
// 草稿、引用和正在生成的回答随会话保留，空闲时允许工作区释放组件。
watch(() => sending.value || !!draft.value || !!quote.value, keep => emit('retain', keep));
function attach(selection: Quote) {
  quote.value = selection;
  void nextTick(() => input.value?.focus());
}
defineExpose({ attach, id: props.conversation.id });

async function scroll(force = false) {
  const area = list.value;
  if (!area || !props.visible || (!force && area.scrollHeight - area.clientHeight - area.scrollTop > 50)) return;
  await nextTick();
  area.scrollTop = area.scrollHeight;
}

// 首次打开聊天才取历史；切页签保留输入、回答流和已展开的工具卡片。
watch(() => props.visible, async visible => {
  if (!visible || history.value !== 'idle') return;
  history.value = 'loading';
  const { signal } = lifetime;
  try {
    const data = await apiJson(`/conversations/${props.conversation.id}`, { signal });
    for (const { content: message } of data.messages) {
      const blocks = typeof message.content === 'string' ? [{ type: 'text', text: message.content }] : message.content;
      const text = blocks.filter((block: { type: string }) => block.type === 'text').map((block: { text: string }) => block.text).join('');
      if (message.role === 'user') { turns.value.push(createTurn(text)); continue; }
      const current = turns.value.at(-1);
      if (!current) continue;
      if (message.role === 'toolResult') {
        const card = startStep(current, message.toolName);
        // 旧版只有通读记录，句子编号从 1 开始连续分配。
        const legacyIds = message.toolName === 'transcribe' && message.details?.cueCount
          ? Array.from({ length: message.details.cueCount }, (_, index) => String(index + 1)) : [];
        finishStep(current, card, message.details?.label, message.details?.cueIds ?? legacyIds, message.isError, message.details?.frames);
      } else if (message.role === 'assistant') appendText(current, text, true);
    }
  } catch (error) { if (!signal.aborted) historyError.value = `加载历史失败：${error}`; }
  finally { history.value = 'ready'; }
  await scroll(true);
  if (props.visible) input.value?.focus();
}, { immediate: true });

async function send() {
  const question = input.value!.value.trim();
  if (!question || sending.value || loading.value) return;
  // 引文作为用户消息的一部分保存，后续追问和重开会话都能看到上下文。
  const source = quote.value;
  const text = source ? `引用 ${formatTime(source.startMs)}（句 ${source.cueIds.join('、')}）：「${source.text}」\n\n${question}` : question;
  quote.value = undefined;
  sending.value = true;
  turn = new AbortController();
  const { signal } = turn;
  draft.value = '';
  input.value!.value = '';
  turns.value.push(createTurn(text));
  const current = turns.value.at(-1)!;
  void scroll(true);
  const tools = new Map<string, Step>();
  let newPart = true;
  try {
    // 快照和后续采帧固定到同一标签页，换视频后不从其他页面取图。
    const videoKey = props.conversation.videoKey;
    const page = includeVideo.value && props.time !== undefined ? await getActiveVideoContext().catch(() => null) : null;
    const progress = page?.context.key === videoKey ? await getPlayback(page.tabId, videoKey) : null;
    const playback = progress ? { videoKey, timeMs: progress.timeMs, paused: progress.paused } : undefined;
    const response = await apiFetch('/chat', { method: 'POST', body: { conversationId: props.conversation.id, text, playback }, signal });
    for await (const event of readEvents(response)) {
      if (event.type === 'text') {
        appendText(current, event.text, newPart);
        newPart = false;
      } else if (event.type === 'tool') {
        tools.set(event.toolCallId, startStep(current, event.toolName));
        newPart = true;
      } else if (event.type === 'tool_end') {
        const card = tools.get(event.toolCallId);
        if (card) finishStep(current, card, event.result, event.cueIds, event.isError, event.frames);
        newPart = true;
        if (event.cueIds && !props.transcript) emit('refresh');
      } else if (event.type === 'capture_video' && page && playback && event.videoKey === videoKey && event.videoId === props.conversation.videoId) {
        await captureVideo(event, page.tabId, signal);
      } else if (event.type === 'need_audio') {
        const note = startStep(current, 'upload');
        void uploadAudio(event, undefined, signal).then(() => finishStep(current, note, '音频已上传', [], signal.aborted))
          .catch(() => finishStep(current, note, undefined, [], true));
      } else if (event.type === 'error') current.error = event.message;
      void scroll();
    }
  } catch (error) {
    if (!lifetime.signal.aborted) current.error = signal.aborted ? '已停止生成' : String(error);
  }
  finally {
    for (const card of current.steps) if (card.pending) finishStep(current, card, undefined, [], true);
    sending.value = false;
    void scroll();
  }
}
function enter(event: KeyboardEvent) {
  if (event.shiftKey || event.isComposing) return;
  event.preventDefault();
  void send();
}
</script>

<template>
  <div :id="active ? 'chat-host' : undefined" class="view-host" :hidden="!visible">
    <div class="chat-view">
      <div ref="list" class="chat-messages">
        <div v-if="historyError" class="msg error" role="alert">{{ historyError }}</div>
        <div v-else-if="!loading && !turns.length && !quote" class="chat-empty"><MessageCircle :size="24"/>可以直接提问，也可以选中逐字稿里的文字追问。</div>
        <article v-for="(item, index) in turns" :key="index" class="chat-turn">
          <div class="msg me">{{ item.question }}</div>
          <Research v-if="item.steps.length" :steps="item.steps" :count="item.ids.size" :images="item.frames.length"
            :running="sending && index === turns.length - 1"/>
          <div v-else-if="sending && index === turns.length - 1 && !item.parts.length" class="answer-wait" role="status"><LoaderCircle class="animate-spin" :size="14"/>正在准备回答</div>
          <Answer v-if="item.parts.length || item.frames.length" :parts="item.parts" :frames="item.frames" :cues="cues" :speakers="transcript?.speakers" @seek="emit('seek', $event)" />
          <div v-if="item.error" class="msg error" role="status">{{ item.error }}</div>
        </article>
      </div>
      <div v-if="quote" class="quote-preview">
        <button class="cue-ref" @click="emit('seek', quote.startMs)">{{ formatTime(quote.startMs) }}</button>
        <span>{{ quote.text }}</span>
        <button class="icon-btn" aria-label="移除引用" @click="quote = undefined"><X :size="15"/></button>
      </div>
      <button v-if="time !== undefined" class="playback-context" :aria-pressed="includeVideo" :disabled="sending" title="开启后，问答可读取当前进度，并按需查看视频原帧" @click="includeVideo = !includeVideo">
        <Video :size="14"/>{{ includeVideo ? `关联视频 · ${formatTime(time)}` : '关联视频已关闭' }}<X v-if="includeVideo" :size="12"/>
      </button>
      <form class="chat-composer" @submit.prevent="send">
        <textarea ref="input" v-model="draft" class="chat-input" :placeholder="quote ? '关于这段话，你想问什么？' : '询问视频内容…'" rows="1" :disabled="loading" @keydown.enter="enter"></textarea>
        <button v-if="sending" type="button" class="chat-send" aria-label="停止生成" @click="stop">停止</button>
        <button v-else class="chat-send" :disabled="loading">发送</button>
      </form>
    </div>
  </div>
</template>
