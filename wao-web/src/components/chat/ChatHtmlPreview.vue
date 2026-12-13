<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import WaoButton from '@/components/ui/WaoButton.vue'
import { htmlDocument } from '@/utils/htmlDocument'

const props = defineProps<{ source: string; name: string }>()
const expanded = defineModel<boolean>('expanded')
const mode = ref<'preview' | 'interactive' | 'source'>('preview')
const frame = ref<HTMLIFrameElement>()
const desktop = ['tauri:', 'waochat:'].includes(location.protocol)
const interactive = computed(() => mode.value === 'interactive')
const shell = computed(() => desktop && interactive.value)
const nonce = ref('')
const documentHtml = computed(() => htmlDocument(props.source, interactive.value, ''))

// The desktop app forbids inline scripts. Send a trusted attachment only to
// its isolated frame via the one-time port, never to a navigated window.
function ready(event: MessageEvent) {
  if (!shell.value || !frame.value || event.source !== frame.value.contentWindow ||
      !nonce.value || event.data?.drawingFrame !== nonce.value || !event.ports[0]) return
  window.removeEventListener('message', ready)
  event.ports[0].postMessage({ html: documentHtml.value })
  event.ports[0].close()
}
watch(() => props.source, () => { mode.value = 'preview' }, { flush: 'sync' })
watch(shell, active => {
  window.removeEventListener('message', ready)
  if (active) {
    nonce.value = crypto.getRandomValues(new Uint32Array(4)).join('-')
    window.addEventListener('message', ready)
  }
})
onBeforeUnmount(() => window.removeEventListener('message', ready))
</script>

<template>
  <div class="html-actions">
    <WaoButton variant="ghost" :aria-pressed="mode === 'preview'" @click="mode = 'preview'">网页预览</WaoButton>
    <WaoButton variant="ghost" :aria-pressed="mode === 'source'" @click="mode = 'source'">源码</WaoButton>
    <WaoButton v-if="mode !== 'source'" :aria-pressed="interactive" variant="ghost"
      @click="mode = interactive ? 'preview' : 'interactive'">{{ interactive ? '停止交互' : '启用交互' }}</WaoButton>
    <WaoButton class="expand" variant="ghost" @click="expanded = !expanded">{{ expanded ? '还原' : '放大' }}</WaoButton>
  </div>
  <pre v-if="mode === 'source'" class="html-source">{{ source }}</pre>
  <template v-else>
    <p class="html-notice">{{ interactive ? '正在运行网页内嵌脚本，外部资源受限。' : '默认不运行脚本。仅对可信文件启用交互。' }}</p>
    <iframe v-if="shell" ref="frame" :title="name" sandbox="allow-scripts" referrerpolicy="no-referrer"
      :src="'/_wao/chat-html-frame#' + nonce" />
    <iframe v-else :key="mode" :title="name" :sandbox="interactive ? 'allow-scripts' : ''"
      referrerpolicy="no-referrer" :srcdoc="documentHtml" />
  </template>
</template>

<style scoped>
.html-actions { display: flex; flex-wrap: wrap; padding: 0 var(--wao-space-1); }
.html-actions button { padding-inline: var(--wao-space-1); min-height: 44px; }
.html-actions [aria-pressed="true"] { color: var(--wao-primary-text); background: var(--wao-primary-soft); }
.expand { margin-inline-start: auto; }
.html-notice { margin: 0; padding: var(--wao-space-1) var(--wao-space-2); font-size: var(--wao-font-help); color: var(--wao-text-3); }
.html-source { margin: 0; padding: var(--wao-space-2); overflow: auto; white-space: pre-wrap; overflow-wrap: anywhere; user-select: text; }
iframe { display: block; flex: 1; min-height: 0; width: 100%; border: 0; background: Canvas; color-scheme: light; }
</style>
