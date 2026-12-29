<script setup lang="ts">
import { startDrawingDetach } from '@/components/drawings/detachDrawing'
import { ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { usePageVisibility } from '@/composables/pageVisibility'
import { useSessionStore } from '@/stores/session'
import type { ContextAction } from '@/types/contextAction'
import ContextActionMenu from '@/components/ui/ContextActionMenu.vue'
import { useDrawingWindow } from '@/stores/drawingWindow'
import { useFloatingTabsStore } from '@/stores/floatingTabs'
import { useTabsStore } from '@/stores/tabs'
import { useKnowledgeTabsStore } from '@/stores/knowledgeTabs'
import { moduleTab } from '@/config/nav'

defineProps<{ shortcuts: readonly { id: 'notes' | 'drawings' | 'voice-recordings' | 'reading'; label: string; icon: string }[] }>()
const emit = defineEmits<{ navigate: [] }>()
const session = useSessionStore(), router = useRouter(), route = useRoute()
const libraryMenu = ref<InstanceType<typeof ContextActionMenu> | null>(null)
watch([usePageVisibility(), () => route.fullPath], () => libraryMenu.value?.close())
async function openSection(id: 'notes' | 'drawings' | 'voice-recordings' | 'reading') {
  emit('navigate')
  if (id === 'voice-recordings' || id === 'reading') {
    void router.push({ name: id })
    return
  }
  if (id === 'notes') {
    if (route.name === 'notes') {
      useKnowledgeTabsStore().openNotesTab()
      return
    }
    if (useFloatingTabsStore().keys.includes(id)) {
      useFloatingTabsStore().float(id)
      return
    }
    const failure = await router.push({ name: 'notes' })
    if (!failure && router.currentRoute.value.name === 'notes') {
      useKnowledgeTabsStore().openNotesTab()
    }
    return
  }
  if (id === 'drawings' && useDrawingWindow().detached) return void useDrawingWindow().show()
  if (useFloatingTabsStore().keys.includes(id)) return useFloatingTabsStore().float(id)
  void router.push({ name: id })
}
function detachDrawing() {
  const drawings = useDrawingWindow()
  if (drawings.detached) return drawings.show()
  const path = useTabsStore().tabs.find(tab => tab.key === 'drawings')?.path
  const requested = path && router.resolve(path).query.drawing
  return drawings.open(typeof requested === 'string' ? requested : undefined)
}
async function openFloatingDrawing() {
  const drawings = useDrawingWindow(), windows = useFloatingTabsStore(), tabs = useTabsStore()
  emit('navigate')
  if (drawings.detached) return drawings.show()
  if (windows.keys.includes('drawings')) return windows.float('drawings')
  if (window.waoDesktop?.drawingWindow) {
    const account = session.account
    try { return await detachDrawing() }
    catch { if (session.account !== account) return }
  }
  tabs.ensureBackground(moduleTab('drawings'))
  windows.float('drawings')
}
function drawingMenu(event: MouseEvent | KeyboardEvent) {
  event.preventDefault()
  const drawings = useDrawingWindow(), windows = useFloatingTabsStore()
  const actions: ContextAction[] = [{
    id: 'float', icon: 'ri-picture-in-picture-line', disabled: drawings.moving,
    label: drawings.detached ? '显示独立窗口' : windows.keys.includes('drawings') ? '显示悬浮窗口' : '设为悬浮',
    run: openFloatingDrawing,
  }]
  if (drawings.detached) actions.push({ id: 'dock', icon: 'ri-login-box-line', label: '收回主窗口',
    run: () => drawings.show({ type: 'close' }) })
  void libraryMenu.value?.openAt(event, '草图', actions)
}
</script>

<template>
  <div v-for="item in shortcuts" :key="item.id" class="quick-row" :class="{ active: route.name === item.id }">
    <button :aria-label="item.label" type="button" class="library-row quick-section"
      :class="{ active: route.name === item.id }" :aria-current="route.name === item.id ? 'page' : undefined"
      @pointerdown="item.id === 'drawings' && startDrawingDetach($event, () => detachDrawing().catch(() => {}))"
      @click="openSection(item.id)" @contextmenu.stop="item.id === 'drawings' && drawingMenu($event)"
      @keydown.shift.f10.stop="item.id === 'drawings' && drawingMenu($event)">
      <i :class="item.icon" aria-hidden="true" /><span>{{ item.label }}</span>
    </button>
    <button
      v-if="item.id === 'drawings'"
      type="button"
      class="quick-float-btn"
      :title="useDrawingWindow().detached ? '显示独立草图窗口' : '独立悬浮窗口打开草图'"
      :aria-label="`${item.label}独立悬浮窗口`"
      :disabled="useDrawingWindow().moving"
      @click.stop="openFloatingDrawing"
    >
      <i class="ri-picture-in-picture-line" aria-hidden="true" />
    </button>
  </div>
  <ContextActionMenu ref="libraryMenu" />
</template>

<style scoped>
.quick-row {
  position: relative;
  display: flex;
  align-items: center;
  border-radius: var(--wao-radius-control);
}
.quick-row:hover { background: var(--wao-bg-hover); }
.quick-row.active { background: var(--wao-bg-hover-2); }
.quick-row .library-row { flex: 1; min-width: 0; }
.quick-row .library-row:hover,
.quick-row .library-row.active { background: transparent; }
.quick-float-btn {
  display: inline-grid;
  place-items: center;
  flex: none;
  width: 26px;
  height: 26px;
  margin-right: 4px;
  padding: 0;
  border: 0;
  border-radius: var(--wao-radius-control);
  background: transparent;
  color: var(--wao-text-3);
  cursor: pointer;
  opacity: .65;
  transition: opacity .12s ease, background-color .12s ease, color .12s ease;
}
.quick-row:is(:hover, :focus-within) .quick-float-btn,
.quick-float-btn:hover {
  opacity: 1;
}
.quick-float-btn:hover:not(:disabled) {
  background: var(--wao-bg-hover-2);
  color: var(--wao-primary-text);
}
@media (pointer: coarse) {
  .quick-float-btn { width: 44px; height: 44px; margin-right: 0; opacity: 1; }
}
</style>
