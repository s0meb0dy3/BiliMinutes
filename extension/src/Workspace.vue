<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, shallowRef, watch } from 'vue';
import { AlignLeft, MessageCircle, Plus, Sparkles, VideoOff } from '@lucide/vue';
import { apiJson } from './api';
import { findVideoTabId, openVideoTab } from './lib/page.js';
import type { User, Conversation, View, Quote } from './types';
import { usePlayback } from './video/usePlayback';
import { useVideo } from './video/useVideo';
import { submitVideo } from './video/submit';
import Sidebar from './views/Sidebar.vue';
import Progress from './views/Progress.vue';
import Draft from './views/Draft.vue';
import Chat from './views/Chat.vue';
import TranscriptView from './views/Transcript.vue';
import Summary from './views/Summary.vue';

const props = defineProps<{ user: User }>();
const environment = import.meta.env.MODE;
const apiBase = import.meta.env.VITE_API_BASE;
defineEmits<{ logout: [] }>();
const tabs = { transcript: ['转写', AlignLeft], summary: ['总结', Sparkles], chat: ['聊天', MessageCircle] } as const;
const snapshotKey = `uiState:${props.user.id}`;
const current = shallowRef<Conversation | null>(null);
const conversations = shallowRef<Conversation[]>([]);
const view = ref<View>('chat');
const narrow = matchMedia('(max-width: 599px)');
const collapsed = ref(narrow.matches);
const drawer = ref(narrow.matches);
function resize() {
  drawer.value = narrow.matches;
  collapsed.value = narrow.matches;
}
narrow.addEventListener('change', resize);
onUnmounted(() => narrow.removeEventListener('change', resize));
const busy = ref(false);
const loaded = ref(false);
const chats = ref<InstanceType<typeof Chat>[]>([]);
const retained = ref(new Set<string>());
const openChats = computed(() => conversations.value.filter(item => item.id === current.value?.id || retained.value.has(item.id)));
let navigation = 0;
let listRequest = 0;
const lifetime = new AbortController();
const toast = ref('');
let timer: number;
function notify(message: string) {
  toast.value = message;
  clearTimeout(timer);
  timer = window.setTimeout(() => { toast.value = ''; }, 3200);
}

const { page, context, position, seek, sync } = usePlayback();
const { video, transcript, speakers, analyze, refresh, readError } = useVideo(current, notify);
const transcriptView = ref<InstanceType<typeof TranscriptView>>();
function readChapter(cueId: string) {
  navigate(current.value, 'transcript');
  void transcriptView.value?.locate(cueId);
}
const mismatch = computed(() => current.value && page.value !== undefined && context.value?.key !== current.value.videoKey);
const time = computed(() => position.value?.key === current.value?.videoKey ? position.value?.ms : undefined);

// 导航只决定显示什么，不中断其他会话的分析、回答或草稿。
function navigate(conversation: Conversation | null, tab: View = 'chat') {
  navigation++;
  if (drawer.value) collapsed.value = true;
  current.value = conversation;
  view.value = tab;
  void chrome.storage.local.set({ [snapshotKey]: { conversationId: conversation?.id ?? null, view: tab } });
}

function ask(quote: Quote) {
  navigate(current.value, 'chat');
  chats.value.find(chat => chat.id === current.value?.id)?.attach(quote);
}

async function loadList() {
  const request = ++listRequest;
  const data = await apiJson('/conversations', { signal: lifetime.signal });
  if (request === listRequest) conversations.value = data.conversations;
}

onMounted(async () => {
  try {
    await loadList();
    const snapshot = (await chrome.storage.local.get(snapshotKey))[snapshotKey] as { conversationId: string; view: View } | undefined;
    const restored = conversations.value.find(item => item.id === snapshot?.conversationId);
    if (restored && !navigation && !lifetime.signal.aborted) navigate(restored, snapshot?.view);
  } catch (error) { notify(String(error)); }
  finally { loaded.value = true; }
});
onUnmounted(() => { lifetime.abort(); clearTimeout(timer); });

function draft() {
  navigate(null);
}

async function remove(id: string) {
  if (!confirm('删除这个会话？')) return;
  try {
    await apiJson(`/conversations/${id}`, { method: 'DELETE' });
    retained.value.delete(id);
    await loadList();
    if (current.value?.id === id) navigate(conversations.value[0] ?? null);
  } catch (error) { notify(String(error)); }
}

async function start() {
  const target = page.value;
  if (!target || busy.value) return;
  const startedAt = navigation;
  busy.value = true;
  try {
    const { video } = await submitVideo(target.context.key, lifetime.signal);
    const { conversation } = await apiJson('/conversations', { method: 'POST', body: { videoId: video.id }, signal: lifetime.signal });
    if (lifetime.signal.aborted) return;
    listRequest++;
    conversations.value = [conversation, ...conversations.value.filter(item => item.id !== conversation.id)];
    if (startedAt === navigation && context.value?.key === target.context.key) navigate(conversation, 'transcript');
    void analyze(video.id, target.tabId);
  } catch (error) { if (!lifetime.signal.aborted && startedAt === navigation) notify((error as Error).message); }
  finally { busy.value = false; }
}

async function retry() {
  const item = current.value!;
  const tab = await findVideoTabId(item.videoKey);
  if (current.value?.id !== item.id || lifetime.signal.aborted) return;
  if (!tab) return notify('请先打开正在阅读的视频');
  void analyze(item.videoId, tab);
}
function openOriginal() {
  const item = current.value!;
  void openVideoTab(item.videoKey, item.videoPart).catch(error => notify(String(error)));
}
function jump(ms: number) {
  void seek(current.value!.videoKey, ms).catch(error => notify(String(error)));
}

watch([view, current], ([tab, item], _, cleanup) => {
  if (!item) return;
  void sync(item.videoKey);
  const interval = setInterval(() => void sync(item.videoKey), tab === 'transcript' ? 350 : 1000);
  cleanup(() => clearInterval(interval));
});
</script>

<template>
  <section id="app" class="app" :class="{ 'sidebar-collapsed': collapsed }" @keydown.esc="drawer && (collapsed = true)">
    <button v-if="drawer && !collapsed" class="drawer-shade" aria-label="关闭历史会话" @click="collapsed = true"></button>
    <Sidebar v-model="collapsed" :user="user" :conversations="conversations" :active="current?.id"
      @select="navigate" @draft="draft" @remove="remove" @logout="$emit('logout')" />
    <main class="right" :inert="drawer && !collapsed">
      <header class="video-bar">
        <span v-if="environment !== 'production'" class="env-label" :title="apiBase">{{ environment === 'development' ? 'DEV' : 'E2E' }}</span>
        <strong :title="current?.videoTitle">{{ current?.videoTitle || 'Bili Minutes' }}</strong>
        <button v-if="current" class="icon-btn" title="新视频" aria-label="新视频" @click="draft"><Plus :size="18"/></button>
      </header>
      <div id="right-tabs" class="right-tabs" :hidden="!current">
        <div class="segmented" role="tablist">
          <button v-for="([label, icon], tab) in tabs" :id="`tab-${tab}`" :key="tab" class="seg" role="tab"
            :aria-selected="view === tab" :class="{ active: view === tab }" @click="navigate(current, tab)"><component :is="icon" :size="15"/>{{ label }}</button>
        </div>
        <div id="tab-actions" class="tab-actions">
          <div id="summary-actions" class="tab-action-group" :hidden="view !== 'summary'"></div>
        </div>
      </div>
      <div id="right-body" class="right-body">
        <div v-if="readError" class="reader-notice" role="status">
          <span class="reader-notice-text">{{ readError }}</span>
          <button class="notice-btn" @click="refresh">重新加载</button>
        </div>
        <Progress v-else :video="video" @retry="retry" />
        <div v-if="mismatch" id="reader-notice" class="reader-notice disconnected">
          <VideoOff class="reader-notice-icon" :size="15"/>
          <span class="reader-notice-text">{{ context ? `当前页面《${context.title}》｜正在阅读《${current?.videoTitle}》` : '未关联播放器，仍可阅读和提问' }}</span>
          <button id="reader-notice-open" class="notice-btn" @click="openOriginal">打开原视频</button>
        </div>
        <Chat v-for="item in openChats" :key="item.id" ref="chats" :conversation="item" :active="current?.id === item.id"
          :visible="item.id === current?.id && view === 'chat'" :transcript="item.id === current?.id ? transcript : undefined"
          :time="item.id === current?.id ? time : undefined" @seek="jump" @refresh="item.id === current?.id && refresh()"
          @retain="keep => keep ? retained.add(item.id) : retained.delete(item.id)" />
        <template v-if="current" :key="current.id">
          <Summary :hidden="view !== 'summary'" :video-key="current.videoKey" :video="video" :cues="transcript?.cues" :speakers="speakers" :time="time"
            @read="readChapter" @seek="jump" @retry="retry" />
          <TranscriptView ref="transcriptView" :hidden="view !== 'transcript'" :video-id="current.videoId" :transcript="transcript" :speakers="speakers"
            :time="time" @seek="jump" @error="notify" @ask="ask" />
        </template>
        <div v-else-if="loaded" id="draft-host" class="view-host"><Draft :page="context" :busy="busy" @start="start" /></div>
      </div>
    </main>
    <div id="toast" class="toast" :hidden="!toast" role="status">{{ toast }}</div>
  </section>
</template>
