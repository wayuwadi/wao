<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { avatarPng } from '@/utils/chatAvatar'
import { avatarUrl, avatarVersion, saveAvatar } from '@/api/conversations'
import { useSessionStore } from '@/stores/session'
import { useConversations } from '@/stores/conversations'
const session = useSessionStore(),
  conversations = useConversations()
const version = ref<number | null>(null),
  busy = ref(false),
  error = ref(''),
  input = ref<HTMLInputElement>()
onMounted(async () => {
  try {
    version.value = await avatarVersion()
  } catch (e) {
    error.value = String(e)
  }
})
async function choose(event: Event) {
  const element = event.target as HTMLInputElement
  const file = element.files?.[0]
  element.value = ''
  if (!file || busy.value) return
  const account = session.userId
  busy.value = true
  error.value = ''
  try {
    const png = await avatarPng(file)
    const bytes = Uint8Array.from(atob(png), char => char.charCodeAt(0)).buffer
    if (account !== session.userId) return
    version.value = await saveAvatar(bytes)
    await conversations.refresh()
  } catch (e) {
    error.value = '头像保存失败：' + String(e)
  } finally {
    busy.value = false
  }
}
</script>
<template>
  <div class="personal-avatar-control">
    <button
      type="button"
      aria-label="更换个人头像"
      title="更换个人头像"
      :disabled="busy"
      @click="input?.click()"
    >
      <img v-if="version" :src="conversations.resolveAvatar(avatarUrl(session.userId, version))" alt="个人头像" decoding="async" /><span v-else>{{
        session.currentUser.initial
      }}</span>
    </button>
    <input
      ref="input"
      type="file"
      hidden
      accept="image/png,image/jpeg,image/webp,image/gif"
      @change="choose"
    />
    <small v-if="busy" role="status">保存中…</small
    ><small v-if="error" role="alert">{{ error }}</small>
  </div>
</template>
<style scoped>
.personal-avatar-control button {
  width: 36px;
  height: 36px;
  padding: 0;
  overflow: hidden;
  border-radius: var(--wao-radius-pill);
  background: var(--wao-primary-soft);
  color: var(--wao-primary-text);
  border: 1px solid var(--wao-line);
  cursor: pointer;
}
.personal-avatar-control img {
  width: 100%;
  height: 100%;
  object-fit: cover;
}
</style>
