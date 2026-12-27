<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
import { usePreferenceStore } from '@/stores/preferences'
import NoteComposer from './NoteComposer.vue'
import type { QuickNoteBridge } from './quickNoteBridge'

const props = defineProps<{
  bridge: QuickNoteBridge
  control: (action: string) => Promise<void>
  openNotes?: (closeSelf: boolean) => Promise<void>
}>()
const preferences = usePreferenceStore()
const composer = ref<InstanceType<typeof NoteComposer>>()
const focusRequest = ref(0)
const tags = ref<string[]>([])
function refresh() {
  focusRequest.value++
  void props.bridge.context().then(context => {
    preferences.noteAiDefaults = context.defaults
    document.documentElement.dataset.theme = context.theme || 'light'
  }).catch(() => {})
  void props.bridge.tags().then(names => { tags.value = names }).catch(() => {})
}
function flushDraft() { return composer.value?.flushDraft() ?? false }
async function saveForUpgrade() {
  if (!composer.value) return false
  await composer.value.saveBeforeRefresh()
  return true
}
async function saved() {
  await nextTick()
  if (!composer.value?.dirty) await props.control('saved')
}
function hide() {
  flushDraft()
  void props.control('hide')
}
function openAllNotes(event: Event) {
  flushDraft()
  const detail = (event as CustomEvent<{ closeSelf?: boolean } | null>).detail
  const closeSelf = detail?.closeSelf !== false
  void Promise.resolve(props.openNotes?.(closeSelf)).catch(() => {})
}
onMounted(() => {
  window.addEventListener('wao-note-focus', refresh)
  window.addEventListener('wao-note-hide', flushDraft)
  window.addEventListener('wao-note-open-all', openAllNotes)
})
onBeforeUnmount(() => {
  window.removeEventListener('wao-note-focus', refresh)
  window.removeEventListener('wao-note-hide', flushDraft)
  window.removeEventListener('wao-note-open-all', openAllNotes)
})
defineExpose({ flushDraft, saveForUpgrade })
</script>

<template>
  <main class="quick-note-window">
    <NoteComposer ref="composer" compact autofocus draft-scope="mac-quick" :quick-bridge="bridge"
      :tag-options="tags" :focus-request="focusRequest" @saved="saved" @close="hide" @tag-created="tags.unshift($event)" />
  </main>
</template>

<style scoped>
.quick-note-window { height: 100dvh; color: var(--wao-text-1); background: var(--wao-bg-card); overflow: hidden; }
</style>
