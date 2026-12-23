<script setup lang="ts">
import { usePreferenceStore } from '@/stores/preferences'
import { computed, provide, ref, watch } from 'vue'
import { pageKey as contentPageKey } from '@/composables/contentTabClose'
import { pageFloatingKey, pageVisibleKey } from '@/composables/pageVisibility'
import { useFloatingDrag } from '@/composables/floatingDrag'
import { useDrawingWindow } from '@/stores/drawingWindow'
import { useFloatingTabsStore } from '@/stores/floatingTabs'

const props = defineProps<{ pageKey: string; label: string; floating: boolean; visible: boolean }>()
provide(contentPageKey, props.pageKey)
provide(pageVisibleKey, computed(() => props.visible))
provide(pageFloatingKey, computed(() => props.floating))
defineEmits<{ dock: [] }>()
const windows = useFloatingTabsStore()
const drawings = useDrawingWindow()
const preferences = usePreferenceStore()
const canDetach = computed(() => (props.pageKey === 'communication' && !!window.waoDesktop?.openCommunication)
  || (props.pageKey === 'drawings' && !!window.waoDesktop?.drawingWindow))
const opening = ref(false)
const openFailed = ref(false)
const { elementRef, style, dragging, onPointerDown } = useFloatingDrag(
  `wao-tab-window-${props.pageKey}`,
  detach,
)
async function detach() {
  const host = window.waoDesktop
  if (!props.floating || !canDetach.value || opening.value) return
  const room = elementRef.value?.querySelector<HTMLElement>('[data-active-room]')?.dataset.activeRoom
  opening.value = true
  openFailed.value = false
  try {
    if (props.pageKey === 'drawings') await drawings.open()
    else if (host?.openCommunication) {
      await host.openCommunication(room)
      windows.dock(props.pageKey)
    }
  } catch {
    openFailed.value = true
  } finally {
    opening.value = false
  }
}
const windowStyle = computed(() =>
  props.floating
    ? {
        ...style.value,
        zIndex: windows.front === props.pageKey ? 112 : 111,
        maxWidth: `calc(100vw - ${style.value?.left || '24px'} - 8px)`,
        maxHeight: `calc(100dvh - ${style.value?.top || '90px'} - 8px)`,
      }
    : undefined,
)
watch(
  () => props.floating,
  (floating) => {
    if (!floating && elementRef.value) {
      elementRef.value.style.removeProperty('width')
      elementRef.value.style.removeProperty('height')
    }
  },
  { flush: 'post' },
)
function startDrag(event: PointerEvent) {
  if (!props.floating || !(event.target instanceof Element)) return
  windows.front = props.pageKey
  if (event.target.closest('button') || !event.target.closest('.window-title')) return
  onPointerDown(event)
}
</script>

<template>
  <Teleport to="body" :disabled="!floating">
    <section
      ref="elementRef"
      :inert="pageKey === 'drawings' && drawings.moving"
      v-show="visible"
      class="tab-page-window"
      :data-wao-page="pageKey"
      :data-page-layout="preferences.pageLayoutStyle"
      :class="{ floating, dragging, 'tab-visible': visible }"
      :style="windowStyle"
      :aria-label="floating ? `${label}悬浮窗口` : undefined"
      :role="floating ? 'dialog' : undefined"
      @pointerdown="startDrag"
    >
      <header v-if="floating" class="window-title">
        <i class="ri-drag-move-2-line" aria-hidden="true"></i>
        <span :title="label">{{ label }}</span>
        <button v-if="canDetach" type="button" :disabled="opening" @click="detach">在独立窗口打开</button>
        <button type="button" title="收回主窗口，保留页面内容" @click="$emit('dock')">
          <i class="ri-login-box-line"></i>收回主窗口
        </button>
      </header>
      <p v-if="floating && openFailed" role="status">独立窗口打开失败，可重试。</p>
      <div class="window-content"><slot /></div>
    </section>
  </Teleport>
</template>

<style scoped>
.tab-page-window {
  min-width: 0;
  min-height: 0;
  height: 100%;
}
.window-content {
  min-width: 0;
  min-height: 0;
  height: 100%;
}
/* 普通页签撑满父容器，避免页面内容较少或绝对定位时按内容宽度收缩。 */
.tab-page-window:not(.floating) { flex: 1; width: 100%; }
.window-content:has(.quadrant-view, .bounded-workspace, .drawings-page) { display: flex; flex-direction: column; }
.floating {
  position: fixed;
  top: 90px;
  left: 24px;
  width: min(640px, calc(100vw - 32px));
  height: min(640px, calc(100dvh - 110px));
  min-width: min(320px, calc(100vw - 16px));
  min-height: 160px;
  max-width: calc(100vw - 16px);
  max-height: calc(100dvh - 16px);
  display: flex;
  flex-direction: column;
  resize: both;
  overflow: hidden;
  border: 1px solid var(--wao-line-control);
  border-radius: 12px;
  background: var(--wao-bg-card);
  box-shadow: var(--wao-shadow-modal);
}
.floating .window-content {
  container: app-main / inline-size;
  flex: 1;
  overflow: auto;
  padding: 14px;
}
.floating .window-content:has(> .wao-page-frame, > .bounded-workspace) {
  padding: 0;
}
.window-title {
  flex: 0 0 42px;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 0 10px;
  border-bottom: 1px solid var(--wao-line);
  cursor: move;
  touch-action: none;
  user-select: none;
}
.window-title span {
  flex: 1;
  min-width: 0;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.window-title button {
  flex-shrink: 0;
  border: 0;
  background: var(--wao-bg);
  color: var(--wao-text);
  border-radius: 6px;
  padding: 5px 8px;
  cursor: pointer;
}
.dragging {
  user-select: none;
}
@media (max-width: 760px) {
  .floating {
    top: 64px;
    left: 8px;
    width: calc(100vw - 16px);
    height: 55dvh;
  }
}
</style>

<style scoped>
.window-content:has(.bounded-workspace) { overflow:hidden; }
</style>
