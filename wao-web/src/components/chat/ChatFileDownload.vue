<script setup lang="ts">
import { ref } from 'vue'
import { toast } from '@/composables/toast'

const props = defineProps<{ url: string; name: string }>()
const saveFile = window.waoSaveChatFile
const saving = ref(false)
async function download() {
  if (!saveFile || saving.value) return
  saving.value = true
  try {
    if (await saveFile(props.url, props.name)) toast('文件已保存')
  } catch (cause) {
    const message = typeof cause === 'string' ? cause : cause instanceof Error ? cause.message : '文件下载失败，请重试'
    toast(message, 'ri-error-warning-line')
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <button v-if="saveFile" type="button" :disabled="saving" :aria-label="'下载 ' + name" @click="download">
    <slot :saving="saving" />
  </button>
  <a v-else :href="url" :download="name" :aria-label="'下载 ' + name">
    <slot :saving="false" />
  </a>
</template>
