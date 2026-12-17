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
import { moduleTab } from '@/config/nav'

defineProps<{ shortcuts: readonly { id: 'notes' | 'drawings'; label: string; icon: string }[] }>()
const emit = defineEmits<{ navigate: [] }>()
const session = useSessionStore(), router = useRouter(), route = useRoute()
const libraryMenu = ref<InstanceType<typeof ContextActionMenu> | null>(null)
watch([usePageVisibility(), () => route.fullPath], () => libraryMenu.value?.close())
function openSection(id: 'notes' | 'drawings') {
  emit('navigate')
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
function drawingMenu(event: MouseEvent | KeyboardEvent) {
  event.preventDefault()
  const drawings = useDrawingWindow(), windows = useFloatingTabsStore(), tabs = useTabsStore()
  const actions: ContextAction[] = [{
    id: 'float', icon: 'ri-picture-in-picture-line', disabled: drawings.moving,
    label: drawings.detached ? '显示独立窗口' : windows.keys.includes('drawings') ? '显示悬浮窗口' : '设为悬浮',
    run: async () => {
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
    },
  }]
  if (drawings.detached) actions.push({ id: 'dock', icon: 'ri-login-box-line', label: '收回主窗口',
    run: () => drawings.show({ type: 'close' }) })
  void libraryMenu.value?.openAt(event, '草图', actions)
}
</script>

<template>
  <button v-for="item in shortcuts" :key="item.id" :aria-label="item.label" type="button" class="library-row quick-section"
    :class="{ active: route.name === item.id }" :aria-current="route.name === item.id ? 'page' : undefined"
    @pointerdown="item.id === 'drawings' && startDrawingDetach($event, () => detachDrawing().catch(() => {}))"
    @click="openSection(item.id)" @contextmenu.stop="item.id === 'drawings' && drawingMenu($event)"
    @keydown.shift.f10.stop="item.id === 'drawings' && drawingMenu($event)">
    <i :class="item.icon" aria-hidden="true" /><span>{{ item.label }}</span>
  </button>
  <ContextActionMenu ref="libraryMenu" />
</template>
