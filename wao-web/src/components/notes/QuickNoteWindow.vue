<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
import { usePreferenceStore } from '@/stores/preferences'
import NoteComposer from './NoteComposer.vue'
import type { QuickNoteBridge } from './quickNoteBridge'

const props = defineProps<{ bridge: QuickNoteBridge; control: (action: string) => Promise<void> }>()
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
async function saved() {
  await nextTick()
  if (!composer.value?.dirty) await props.control('saved')
}
function hide() {
  flushDraft()
  void props.control('hide')
}
onMounted(() => {
  window.addEventListener('wao-note-focus', refresh)
  window.addEventListener('wao-note-hide', flushDraft)
})
onBeforeUnmount(() => {
  window.removeEventListener('wao-note-focus', refresh)
  window.removeEventListener('wao-note-hide', flushDraft)
})
defineExpose({ flushDraft })
</script>

<template>
  <main class="quick-note-window">
    <NoteComposer ref="composer" compact autofocus draft-scope="mac-quick" :quick-bridge="bridge"
      :tag-options="tags" :focus-request="focusRequest" @saved="saved" @close="hide" @tag-created="tags.unshift($event)" />
  </main>
</template>

<style scoped>
.quick-note-window { height: 100dvh; color: var(--wao-text-1); background: var(--wao-bg-card); overflow: hidden; }
.quick-note-window :deep(.note-composer) { height: 100%; padding: 10px 14px; border: 0; border-radius: 0; }
.quick-note-window :deep(.composer-tags) { flex-wrap: nowrap; overflow-x: auto; flex: none; margin: 0; }
.quick-note-window :deep(.composer-tags button) { flex: none; min-height: 26px; }
.quick-note-window :deep(.composer-tags > i) { display: none; }
.quick-note-window :deep(.composer-tags .quick-insert),
.quick-note-window :deep(.composer-tags .add-tag) {
  order: -2; display: grid; place-items: center; min-width: 30px; height: 30px; padding: 0;
  font-size: var(--wao-font-card-title); border-radius: var(--wao-radius-control);
  background: transparent; color: var(--wao-text-2);
}
.quick-note-window :deep(.composer-tags button:hover) { background: var(--wao-primary-soft); color: var(--wao-primary-text); }
.quick-note-window :deep(.inline-tag-create) { order: -1; }
.quick-note-window :deep(.composer-footer) { margin-top: 6px; padding-top: 6px; }
.quick-note-window :deep(.composer-footer-row) { display: flex; align-items: center; justify-content: space-between; }
.quick-note-window :deep(.composer-feedback) { flex: 1; min-width: 0; }
.quick-note-window :deep(.note-save-options) { flex: none; }
.quick-note-window :deep(.save-note) { min-height: 32px; }
</style>
