<script setup lang="ts">
import { nextTick, ref } from 'vue';
import type { Conversation, User } from '../types';
import Brand from './Brand.vue';
import { PanelLeft, PanelLeftClose } from '@lucide/vue';

defineProps<{ user: User; conversations: Conversation[]; active?: string }>();
defineEmits<{ select: [conversation: Conversation]; remove: [id: string]; draft: []; logout: [] }>();
const collapsed = defineModel<boolean>({ required: true });
const collapse = ref<HTMLButtonElement>();
const expand = ref<HTMLButtonElement>();

async function toggle() {
  collapsed.value = !collapsed.value;
  await nextTick();
  (collapsed.value ? expand : collapse).value?.focus();
}
</script>

<template>
  <aside id="sidebar" class="sidebar" :inert="collapsed">
    <div class="sidebar-head">
      <Brand class="brand-sm" />
      <button id="sidebar-collapse" ref="collapse" class="sidebar-toggle" aria-controls="sidebar" :aria-expanded="!collapsed" title="收起侧栏" aria-label="收起侧栏" @click="toggle"><PanelLeftClose :size="16"/></button>
    </div>
    <button id="new-chat" class="new-chat" @click="$emit('draft')">＋ 新视频</button>
    <nav id="conv-list" class="conv-list" aria-label="会话列表">
      <p v-if="!conversations.length" class="muted p-2">还没有会话</p>
      <div v-for="item in conversations" :key="item.id" class="conv-row">
        <button class="conv-item" :class="{ active: item.id === active }" :title="item.title" @click="$emit('select', item)">{{ item.title }}</button>
        <button class="conv-del" title="删除会话" @click="$emit('remove', item.id)">×</button>
      </div>
    </nav>
    <div class="user-row">
      <span id="me-avatar" class="avatar">{{ user.email[0].toUpperCase() }}</span>
      <span id="me-email" class="user-email" :title="user.email">{{ user.email }}</span>
      <button id="logout" class="logout-icon" title="退出登录" aria-label="退出登录" @click="$emit('logout')">
        <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 3v9"/><path d="M6.6 6.6a8 8 0 1 0 10.8 0"/></svg>
      </button>
    </div>
  </aside>
  <button id="sidebar-expand" ref="expand" class="sidebar-expand" aria-controls="sidebar" :aria-expanded="!collapsed" :hidden="!collapsed" title="展开侧栏" aria-label="展开侧栏" @click="toggle"><PanelLeft :size="18"/></button>
</template>
