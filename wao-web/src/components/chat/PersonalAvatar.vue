<script setup lang="ts">
import { onMounted, ref } from 'vue'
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
  if (file.size > 20 * 1024 * 1024) {
    error.value = '请选择 20 MB 以内的图片'
    return
  }
  const url = URL.createObjectURL(file),
    account = session.userId
  busy.value = true
  error.value = ''
  try {
    const img = new Image()
    img.src = url
    await img.decode()
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = 256
    const side = Math.min(img.naturalWidth, img.naturalHeight)
    canvas
      .getContext('2d')!
      .drawImage(
        img,
        (img.naturalWidth - side) / 2,
        (img.naturalHeight - side) / 2,
        side,
        side,
        0,
        0,
        256,
        256,
      )
    const png = await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob((b) => (b ? resolve(b) : reject(Error('头像转换失败'))), 'image/png'),
    )
    const bytes = await png.arrayBuffer()
    if (account !== session.userId) return
    version.value = await saveAvatar(bytes)
    await conversations.refresh()
  } catch (e) {
    error.value = '头像保存失败：' + String(e)
  } finally {
    URL.revokeObjectURL(url)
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
      <img v-if="version" :src="avatarUrl(session.userId, version)" alt="个人头像" /><span v-else>{{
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
