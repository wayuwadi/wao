<script setup lang="ts">
import { computed, defineAsyncComponent, ref, watch } from 'vue'
import { fetchNoteTags } from '@/api/board'
import { useDataStore } from '@/stores/data'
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
const data = useDataStore()
const tags = ref<string[]>([])
watch(() => note && props.open && data.apiLive && session.readOwner, async (owner, _, cleanup) => {
  if (!owner) return
  let current = true
  cleanup(() => { current = false })
  try {
    const names = await fetchNoteTags()
    if (current && owner === session.readOwner) tags.value = names
  } catch { /* 标签建议加载失败时仍可输入和保存正文。 */ }
}, { immediate: true })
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
  <NavQuickPanel :open="open" :anchor-el="anchorEl" :wide="note" :label="title" :title="title"
    :page="note ? '小记' : '待办'" :hint="note ? '⌘ / Ctrl + Enter 保存' : 'Enter 添加'"
    :busy="busy" @close="emit('close')" @navigate="emit('navigate')"
    @pointer-enter="emit('pointer-enter')" @pointer-leave="emit('pointer-leave')"
    @focus-change="focused = $event">
    <div class="nav-capture" :class="{ note }" :aria-busy="loading">
      <span v-if="loading" role="status">正在打开小记…</span>
      <NoteComposer v-if="note" @vue:mounted="loading = false" :draft-scope="'nav:' + session.account?.accountId" compact quick-layout :active="open"
        :tag-options="tags" @tag-created="tags.unshift($event)"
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
.nav-capture.note {
  height: 300px;
  padding: 0;
}
.nav-capture.note :deep(.quick-layout) {
  min-height: 232px;
}
</style>
