<script setup lang="ts">
import { computed, defineAsyncComponent, onBeforeUnmount, onMounted, ref } from 'vue'
import { ConfigProvider, theme as antTheme } from 'ant-design-vue'
import { useTheme } from '@/composables/theme'
import { useUiStore } from '@/stores/ui'
import { useDataStore } from '@/stores/data'
import ToastHost from '@/components/ui/ToastHost.vue'
import ConfirmActionHost from '@/components/ui/ConfirmActionHost.vue'
import type { FloatingModuleId } from './floatingModuleBridge'

const TodoView = defineAsyncComponent(() => import('@/views/TodoView.vue'))
const CalendarView = defineAsyncComponent(() => import('@/views/CalendarView.vue'))
const VaultView = defineAsyncComponent(() => import('@/views/VaultView.vue'))
const TaskDrawer = defineAsyncComponent(() => import('@/components/task/TaskDrawer.vue'))
const NewTaskModal = defineAsyncComponent(() => import('@/components/overlays/NewTaskModal.vue'))
const NewProjectModal = defineAsyncComponent(() => import('@/components/overlays/NewProjectModal.vue'))

const props = defineProps<{
  module: FloatingModuleId
  initialFloating: boolean
  onDock: () => void
  onHide: () => void
  onToggleFloating: (floating: boolean) => void
}>()

const { effective } = useTheme()
const ui = useUiStore()
const data = useDataStore()
const pinned = ref(props.initialFloating)
const syncedTheme = ref<'light' | 'dark' | null>(
  document.documentElement.dataset.theme === 'dark'
    ? 'dark'
    : document.documentElement.dataset.theme === 'light'
      ? 'light'
      : null,
)

const meta = computed(() => {
  if (props.module === 'todo') return { label: '任务（待办）', icon: 'ri-checkbox-line' }
  if (props.module === 'calendar') return { label: '日程（日历）', icon: 'ri-calendar-event-line' }
  return { label: '密码本', icon: 'ri-lock-password-line' }
})

const componentTheme = computed(() => {
  const mode = syncedTheme.value ?? effective.value
  return {
    algorithm: mode === 'dark' ? antTheme.darkAlgorithm : antTheme.defaultAlgorithm,
  }
})

function onAppearanceSync(event: Event) {
  const detail = (event as CustomEvent<{ theme?: string } | undefined>).detail
  if (detail?.theme === 'dark' || detail?.theme === 'light') {
    syncedTheme.value = detail.theme
  }
}

function togglePin() {
  pinned.value = !pinned.value
  props.onToggleFloating(pinned.value)
}

function refreshDomain() {
  if (props.module === 'vault') {
    void data.reloadVault().catch(() => {})
  } else {
    void data.hydrate(['areas', 'tasks', 'projects']).catch(() => {})
  }
}

function onCloseShortcut(event: Event) {
  event.preventDefault()
  props.onHide()
}

onMounted(() => {
  refreshDomain()
  window.addEventListener('focus', refreshDomain)
  window.addEventListener('wao-close-active-tab', onCloseShortcut)
  window.addEventListener('wao-appearance-sync', onAppearanceSync)
})

onBeforeUnmount(() => {
  window.removeEventListener('focus', refreshDomain)
  window.removeEventListener('wao-close-active-tab', onCloseShortcut)
  window.removeEventListener('wao-appearance-sync', onAppearanceSync)
})
</script>

<template>
  <ConfigProvider :theme="componentTheme">
    <div class="floating-module-shell">
      <header class="floating-header" data-tauri-drag-region>
        <div class="floating-title" data-tauri-drag-region>
          <i :class="meta.icon" aria-hidden="true" />
          <span>{{ meta.label }}</span>
        </div>
        <div class="floating-spacer" data-tauri-drag-region />
        <div class="floating-actions">
          <button
            type="button"
            class="header-btn"
            :class="{ active: pinned }"
            :aria-pressed="pinned"
            :title="pinned ? '取消窗口置顶' : '保持窗口置顶'"
            @click="togglePin"
          >
            <i :class="pinned ? 'ri-pushpin-fill' : 'ri-pushpin-line'" aria-hidden="true" />
            <span>{{ pinned ? '已置顶' : '置顶' }}</span>
          </button>
          <button
            type="button"
            class="header-btn"
            title="在主窗口中打开此模块"
            @click="onDock"
          >
            <i class="ri-login-box-line" aria-hidden="true" />
            <span>主窗口打开</span>
          </button>
        </div>
      </header>
      <main class="floating-body">
        <TodoView v-if="module === 'todo'" />
        <CalendarView v-else-if="module === 'calendar'" />
        <VaultView v-else />
      </main>
      <TaskDrawer v-if="module === 'todo' && ui.openTaskId" />
      <NewTaskModal v-if="ui.modal === 'task'" />
      <NewProjectModal v-if="ui.modal === 'project'" />
      <ToastHost />
      <ConfirmActionHost />
    </div>
  </ConfigProvider>
</template>

<style scoped>
.floating-module-shell {
  display: flex;
  flex-direction: column;
  height: 100dvh;
  width: 100%;
  overflow: hidden;
  background: var(--wao-bg-page);
  color: var(--wao-text);
  font-family: var(--wao-font);
  font-size: var(--wao-font-body);
}
.floating-header {
  flex: 0 0 auto;
  display: flex;
  align-items: center;
  gap: var(--wao-space-1);
  min-height: 42px;
  padding: 0 12px 0 78px;
  border-bottom: 1px solid var(--wao-line);
  background: var(--wao-bg-sub);
  user-select: none;
}
.floating-title {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: var(--wao-font-body);
  font-weight: var(--wao-weight-heading);
  color: var(--wao-text);
}
.floating-title i {
  color: var(--wao-primary-text);
}
.floating-spacer {
  flex: 1;
  min-height: 28px;
}
.floating-actions {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.header-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 4px 10px;
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-card);
  color: var(--wao-text-2);
  font: inherit;
  font-size: var(--wao-font-caption);
  line-height: 1.4;
  cursor: pointer;
}
.header-btn:hover {
  background: var(--wao-bg-hover);
  color: var(--wao-text);
}
.header-btn.active {
  border-color: var(--wao-primary-line);
  background: var(--wao-primary-soft);
  color: var(--wao-primary-text);
}
.floating-body {
  flex: 1;
  min-height: 0;
  min-width: 0;
  overflow: auto;
  display: flex;
  flex-direction: column;
  container: app-main / inline-size;
}
</style>
