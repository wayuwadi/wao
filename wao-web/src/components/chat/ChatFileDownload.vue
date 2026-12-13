<script setup lang="ts">
import { onBeforeUnmount, ref, watch } from 'vue'
import { readConversationFile } from '@/api/conversations'
import { toast } from '@/composables/toast'

const props = defineProps<{ url: string; name: string }>()
const saveFile = window.waoSaveChatFile
const saving = ref(false)
let request: AbortController | undefined
watch(() => props.url, () => request?.abort())
onBeforeUnmount(() => request?.abort())

async function download() {
  if (saving.value) return
  saving.value = true
  try {
    if (saveFile) {
      if (await saveFile(props.url, props.name)) toast('文件已保存')
      return
    }
    request = new AbortController()
    const original = await readConversationFile(props.url, request.signal)
    request.signal.throwIfAborted()
    const objectUrl = URL.createObjectURL(original.slice(0, original.size, 'application/octet-stream'))
    const link = document.createElement('a')
    link.href = objectUrl
    link.download = props.name
    document.body.append(link)
    try { link.click() } finally {
      link.remove()
      window.setTimeout(() => URL.revokeObjectURL(objectUrl), 60_000)
    }
  } catch (cause) {
    if (request?.signal.aborted) return
    const message = typeof cause === 'string' ? cause : cause instanceof Error ? cause.message : '文件下载失败，请重试'
    toast(message, 'ri-error-warning-line')
  } finally {
    request = undefined
    saving.value = false
  }
}
</script>

<template>
  <button v-if="saveFile || /\.html?$/i.test(name)" type="button" :disabled="saving" :aria-label="'下载 ' + name" @click="download">
    <slot :saving="saving" />
  </button>
  <a v-else :href="url" :download="name" :aria-label="'下载 ' + name">
    <slot :saving="false" />
  </a>
</template>
