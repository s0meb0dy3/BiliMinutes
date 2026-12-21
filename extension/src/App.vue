<script setup lang="ts">
import { ref, onMounted, onUnmounted } from 'vue';
import { apiJson, setToken, getToken, clearToken, TOKEN_KEY, Unauthorized } from './api';
import type { User } from './types';
import Workspace from './Workspace.vue';
import Brand from './views/Brand.vue';

const user = ref<User>();
const busy = ref(true);
const register = ref(false);
const error = ref('');
const startupError = ref('');

// 所有窗口都以扩展存储为准，先卸载旧工作区，再恢复新用户。
let revision = 0;
function sessionChanged(changes: Record<string, chrome.storage.StorageChange>) {
  if (!changes[TOKEN_KEY]) return;
  revision++;
  user.value = undefined;
  register.value = false;
  error.value = '';
  busy.value = false;
  if (changes[TOKEN_KEY].newValue) void connect();
}

async function connect() {
  const started = ++revision;
  busy.value = true;
  startupError.value = '';
  try {
    const health = await apiJson('/health', { signal: AbortSignal.timeout(8000) });
    if (started !== revision) return;
    if (health.apiVersion !== 2) {
      startupError.value = '插件与后端版本不匹配，请更新后端或加载配套的插件。';
      return;
    }
    if (!await getToken() || started !== revision) return;
    const data = await apiJson('/auth/me');
    if (started === revision) user.value = data.user;
  } catch (reason) {
    if (started === revision && !(reason instanceof Unauthorized)) startupError.value = String(reason);
  } finally { if (started === revision) busy.value = false; }
}
onMounted(() => {
  chrome.storage.local.onChanged.addListener(sessionChanged);
  void connect();
});
onUnmounted(() => chrome.storage.local.onChanged.removeListener(sessionChanged));

async function submit(event: Event) {
  const started = revision;
  const form = new FormData(event.target as HTMLFormElement);
  const email = String(form.get('email')).trim();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return error.value = '请输入正确的邮箱';
  if (String(form.get('password')).length < 8) return error.value = '密码至少 8 位';
  busy.value = true;
  error.value = '';
  try {
    const result = await apiJson(register.value ? '/auth/register' : '/auth/login', {
      method: 'POST', body: { email, password: form.get('password') },
    });
    if (started === revision) await setToken(result.token);
  } catch (reason) {
    if (started === revision) error.value = (reason as Error).message;
  } finally { if (started === revision) busy.value = false; }
}
</script>

<template>
  <Workspace v-if="user" :key="user.id" :user="user" @logout="clearToken" />
  <section v-else id="auth" class="auth">
    <Brand />
    <div v-if="startupError" class="auth-body">
      <p role="alert">{{ startupError }}</p>
      <button class="btn-primary" @click="connect">重新连接</button>
    </div>
    <div v-else class="auth-body">
      <h1 id="auth-title">{{ register ? '注册' : '登录' }}</h1>
      <p class="auth-sub">登录后开始分析视频</p>
      <form id="auth-form" novalidate @submit.prevent="submit">
        <label class="field"><span>邮箱</span><input id="email" name="email" type="email" autocomplete="email" placeholder="you@example.com" required></label>
        <label class="field"><span>密码</span><input id="password" name="password" type="password" :autocomplete="register ? 'new-password' : 'current-password'" placeholder="至少 8 位" required></label>
        <button id="auth-submit" class="btn-primary" :disabled="busy">{{ busy ? '请稍候…' : register ? '注册' : '登录' }}</button>
        <p v-if="error" id="auth-error" class="form-error" role="alert">{{ error }}</p>
      </form>
      <button id="auth-switch" class="link-btn" :disabled="busy" @click="register = !register; error = ''">{{ register ? '已有账号？去登录' : '还没有账号？去注册' }}</button>
    </div>
  </section>
</template>
