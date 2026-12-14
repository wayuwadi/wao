<script setup lang="ts">
import { computed, defineAsyncComponent, ref, watch } from 'vue'
import { useSessionStore } from '@/stores/session'
import { toast } from '@/composables/toast'
import QuadrantQuickAdd from '@/components/task/QuadrantQuickAdd.vue'
import NavQuickPanel from './NavQuickPanel.vue'

const NoteComposer = defineAsyncComponent(() => import('@/components/notes/NoteComposer.vue'))
const props = defineProps<{
  kind: 'notes' | 'todo'
  open: boolean
  anchorEl: HTMLElement | null
}>()
const emit = defineEmits<{
  close: []
  navigate: []
  'pointer-enter': []
  'pointer-leave': []
  'hold-change': [held: boolean]
  'busy-change': [busy: boolean]
}>()
const session = useSessionStore()
const note = props.kind === 'notes'
const title = note ? '快捷小记' : '快捷任务'
const loading = ref(note)
const focused = ref(false)
const saving = ref(false)
const fullscreen = ref(false)
const busy = computed(() => props.open && (saving.value || fullscreen.value))
watch(busy, value => emit('busy-change', value))
watch(() => props.open && (focused.value || busy.value), held => emit('hold-change', held))
watch(() => props.open, open => { if (!open) focused.value = false })
function saved() {
  if (!props.open) return
  toast(note ? '小记已保存' : '任务已添加', 'ri-checkbox-circle-line')
  emit('close')
}
</script>

<template>
  <NavQuickPanel :open="open" :anchor-el="anchorEl" :label="title" :title="title"
    :page="note ? '小记' : '待办'" :hint="note ? '⌘ / Ctrl + Enter 保存' : 'Enter 添加'"
    :busy="busy" @close="emit('close')" @navigate="emit('navigate')"
    @pointer-enter="emit('pointer-enter')" @pointer-leave="emit('pointer-leave')"
    @focus-change="focused = $event">
    <div class="nav-capture" :aria-busy="loading">
      <span v-if="loading" role="status">正在打开小记…</span>
      <NoteComposer v-if="note" @vue:mounted="loading = false" :draft-scope="'nav:' + session.account?.accountId" compact :active="open"
        @saving-change="saving = $event" @fullscreen-change="fullscreen = $event" @saved="saved" />
      <QuadrantQuickAdd v-else-if="open" navigation priority="P2" project-id="" label="快捷"
        @saving-change="saving = $event" @close="emit('close')" @saved="saved" />
    </div>
  </NavQuickPanel>
</template>

<style scoped>
.nav-capture {
  min-height: 0;
  overflow: auto;
  overscroll-behavior: contain;
  padding: 12px;
}
.nav-capture :deep(.note-composer:not(.fullscreen)) {
  border: 0;
  padding: 0;
}
.nav-capture :deep(.note-composer:not(.fullscreen) .composer-heading) {
  margin-bottom: var(--wao-space-1);
}
.nav-capture :deep(.note-composer:not(.fullscreen) .editor-space) {
  min-height: 136px;
  max-height: min(272px, 40dvh);
  overflow: auto;
}
</style>
