<script setup lang="ts">
defineProps<{ page?: { title: string; owner: string } | null; busy: boolean }>();
defineEmits<{ start: [] }>();
</script>

<template>
  <section class="draft">
    <article v-if="page" class="draft-card">
      <span class="draft-kicker"><i></i>当前视频</span>
      <h2 class="draft-title">{{ page.title }}</h2>
      <p class="draft-meta">{{ page.owner ? `${page.owner} · ` : '' }}B 站视频</p>
      <div class="draft-features">
        <div class="draft-feature"><b>逐字稿</b><span>自动分段，标注说话人</span></div>
        <div class="draft-feature"><b>总结</b><span>提炼关键观点和细节</span></div>
        <div class="draft-feature"><b>对话</b><span>围绕视频继续提问</span></div>
      </div>
      <button class="draft-cta" :disabled="busy" @click="$emit('start')">{{ busy ? '正在打开…' : 'Minutes it!' }}</button>
      <p class="draft-tip">生成逐字稿、总结和说话人，过程中可以先聊天</p>
    </article>
    <div v-else class="draft-empty">
      <span class="draft-empty-icon">▶</span><h2>打开一个 B 站视频</h2>
      <p>侧栏会自动识别当前视频，然后可以生成 Minutes。</p>
    </div>
  </section>
</template>
