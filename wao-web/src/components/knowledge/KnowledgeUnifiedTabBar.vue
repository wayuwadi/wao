<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { startDrawingDetach } from '@/components/drawings/detachDrawing'
import { useOverlayDismiss } from '@/composables/overlayDismiss'

export interface UnifiedNotesActions {
  todayCharacters: number
  todayCountLoading: boolean
  todayCountError: boolean
  loading: boolean
  refreshing: boolean
  canRead: boolean
}

export interface UnifiedTabItem {
  key: string
  kind: 'doc' | 'notes' | 'drawing'
  entityId: string
  title: string
  icon: string
  renamable?: boolean
  detachable?: boolean
  mutedIcon?: boolean
}

const props = withDefaults(defineProps<{
  tabs: UnifiedTabItem[]
  activeKey: string
  panelId: string
  busy?: boolean
  showGalleryHome?: boolean
  galleryHomeActive?: boolean
  showDrawingActions?: boolean
  canDetachDrawing?: boolean
  detachDisabled?: boolean
  notesActions?: UnifiedNotesActions | null
}>(), {
  busy: false,
  showGalleryHome: false,
  galleryHomeActive: false,
  showDrawingActions: false,
  canDetachDrawing: false,
  detachDisabled: false,
  notesActions: null,
})

const emit = defineEmits<{
  select: [key: string]
  close: [key: string]
  rename: [key: string, title: string]
  detach: [key: string]
  contextmenu: [event: MouseEvent, key: string]
  'gallery-home': []
  'drawing-share': [event: MouseEvent]
  'drawing-export': [event: MouseEvent]
  'drawing-fullscreen': []
  'drawing-more': [event: MouseEvent]
  'drawing-detach': []
  'notes-create': []
  'notes-read': []
  'notes-reload': []
  'notes-settings': []
  'notes-trash': []
}>()

const scrollEl = ref<HTMLElement | null>(null)
const notesMenuOpen = ref(false)
const notesMenuWrap = ref<HTMLElement | null>(null)
const notesMenuBtn = ref<HTMLButtonElement | null>(null)
function closeNotesMenu() {
  notesMenuOpen.value = false
  notesMenuBtn.value?.focus()
}
useOverlayDismiss(() => notesMenuOpen.value, closeNotesMenu, event => {
  if (!notesMenuWrap.value?.contains(event.target as Node)) notesMenuOpen.value = false
})
watch(() => props.notesActions, value => {
  if (!value) notesMenuOpen.value = false
})
const editingKey = ref('')
const editingTitle = ref('')
const renameInput = ref<HTMLInputElement[] | HTMLInputElement | null>(null)
const focusedKey = ref('')
const canScrollLeft = ref(false)
const canScrollRight = ref(false)

const tabStop = computed(() => {
  const preferred = focusedKey.value || props.activeKey
  return props.tabs.some(tab => tab.key === preferred) ? preferred : props.tabs[0]?.key ?? ''
})

let resizeObserver: ResizeObserver | undefined
let closingKey = ''

function updateOverflow() {
  const el = scrollEl.value
  if (!el) {
    canScrollLeft.value = false
    canScrollRight.value = false
    return
  }
  const maxScroll = Math.max(0, el.scrollWidth - el.clientWidth)
  canScrollLeft.value = el.scrollLeft > 2
  canScrollRight.value = maxScroll > 2 && el.scrollLeft < maxScroll - 2
}

function scrollByStep(direction: -1 | 1) {
  const el = scrollEl.value
  if (!el) return
  const step = Math.max(160, Math.round(el.clientWidth * 0.6))
  if (typeof el.scrollBy === 'function') {
    el.scrollBy({ left: direction * step, behavior: 'smooth' })
  } else {
    el.scrollLeft += direction * step
  }
  updateOverflow()
}

function onWheel(event: WheelEvent) {
  const el = scrollEl.value
  if (!el || event.ctrlKey || event.metaKey) return
  if (el.scrollWidth <= el.clientWidth + 2) return
  const delta = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY
  if (!delta) return
  event.preventDefault()
  el.scrollLeft += delta
  updateOverflow()
}

function tabButton(key: string) {
  return Array.from(scrollEl.value?.querySelectorAll<HTMLButtonElement>('[role="tab"]') ?? [])
    .find(item => item.dataset.unifiedTab === key)
}

function revealTab(key: string) {
  if (!key) return
  const button = tabButton(key)
  button?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
  updateOverflow()
}

function focusTab(key: string) {
  const button = tabButton(key)
  button?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
  button?.focus()
}

function close(key: string) {
  if (props.busy) return
  if (editingKey.value === key) editingKey.value = ''
  closingKey = scrollEl.value?.contains(document.activeElement) ? key : ''
  emit('close', key)
}

function startRename(tab: UnifiedTabItem) {
  if (!tab.renamable || props.busy) return
  editingKey.value = tab.key
  editingTitle.value = tab.title
  void nextTick(() => {
    const el = Array.isArray(renameInput.value) ? renameInput.value[0] : renameInput.value
    el?.focus()
    el?.select()
  })
}

function commitRename(tab: UnifiedTabItem) {
  if (editingKey.value !== tab.key) return
  const next = editingTitle.value.trim()
  editingKey.value = ''
  if (next && next !== tab.title) emit('rename', tab.key, next)
}

function cancelRename() {
  editingKey.value = ''
}

function onKeydown(event: KeyboardEvent, index: number, key: string) {
  if (event.altKey || event.ctrlKey || event.metaKey || event.isComposing) return
  const count = props.tabs.length
  if (!count) return
  switch (event.key) {
    case 'ArrowLeft': index = (index + count - 1) % count; break
    case 'ArrowRight': index = (index + 1) % count; break
    case 'Home': index = 0; break
    case 'End': index = count - 1; break
    case 'Delete': event.preventDefault(); close(key); return
    default: return
  }
  event.preventDefault()
  const target = props.tabs[index]
  if (target) focusTab(target.key)
}

watch(
  [() => props.activeKey, () => props.tabs.map(tab => tab.key).join('\0')],
  async ([active]) => {
    await nextTick()
    if (active) revealTab(active)
    updateOverflow()
  },
  { flush: 'post' },
)

watch(() => props.tabs, async (nextTabs, previous) => {
  if (!closingKey || nextTabs.some(tab => tab.key === closingKey)) return
  const closedIndex = previous.findIndex(tab => tab.key === closingKey)
  closingKey = ''
  await nextTick()
  if (document.activeElement !== document.body) return
  const neighbor = nextTabs[Math.min(closedIndex, nextTabs.length - 1)]
  if (neighbor) focusTab(neighbor.key)
})

onMounted(() => {
  updateOverflow()
  if (scrollEl.value && typeof ResizeObserver !== 'undefined') {
    resizeObserver = new ResizeObserver(updateOverflow)
    resizeObserver.observe(scrollEl.value)
  }
})

onBeforeUnmount(() => resizeObserver?.disconnect())
</script>

<template>
  <div class="knowledge-unified-bar" data-tauri-drag-region="deep" role="region" aria-label="知识库统一页签栏">
    <button
      v-if="showGalleryHome"
      type="button"
      class="gallery-home-tab"
      :class="{ selected: galleryHomeActive }"
      :aria-pressed="galleryHomeActive"
      title="返回画板墙预览"
      @click="emit('gallery-home')"
    >
      <i class="ri-layout-grid-line" aria-hidden="true" />
      <span>画板墙</span>
    </button>

    <button
      v-if="canScrollLeft"
      type="button"
      class="tab-scroll-btn"
      aria-label="向左滚动页签"
      title="向左滚动页签"
      @click="scrollByStep(-1)"
    >
      <i class="ri-arrow-left-s-line" aria-hidden="true" />
    </button>

    <div
      ref="scrollEl"
      class="unified-tab-scroll knowledge-tabs"
      role="tablist"
      aria-label="知识库工作区页签"
      @wheel="onWheel"
      @scroll.passive="updateOverflow"
      @focusout="!scrollEl?.contains($event.relatedTarget as Node | null) && (focusedKey = '')"
    >
      <div
        v-for="(tab, index) in tabs"
        :key="tab.key"
        class="unified-tab"
        role="presentation"
        :class="{
          selected: activeKey === tab.key,
          editing: editingKey === tab.key,
          'is-notes': tab.kind === 'notes',
          'is-drawing': tab.kind === 'drawing',
        }"
        :data-tab-kind="tab.kind"
      >
        <div v-if="editingKey === tab.key" class="tab-rename-wrap">
          <i class="unified-tab-icon" :class="[tab.icon, { 'muted-icon': tab.mutedIcon }]" aria-hidden="true" />
          <input
            ref="renameInput"
            v-model="editingTitle"
            class="tab-rename-input"
            aria-label="修改名称"
            maxlength="128"
            @pointerdown.stop
            @click.stop
            @blur="commitRename(tab)"
            @keydown.enter.stop.prevent="commitRename(tab)"
            @keydown.esc.stop.prevent="cancelRename"
          />
        </div>
        <button
          v-else
          :id="`${panelId}-${tab.key}`"
          type="button"
          role="tab"
          class="tab-trigger"
          :data-unified-tab="tab.key"
          :data-tab-entity="tab.entityId"
          :title="tab.renamable ? `${tab.title}（双击修改名称）` : tab.title"
          :aria-selected="activeKey === tab.key"
          :aria-controls="panelId"
          :aria-disabled="busy || undefined"
          :tabindex="tabStop === tab.key ? 0 : -1"
          aria-keyshortcuts="Delete"
          @pointerdown="tab.detachable && !busy && startDrawingDetach($event, () => emit('detach', tab.key))"
          @focus="focusedKey = tab.key"
          @keydown="onKeydown($event, index, tab.key)"
          @click="!busy && emit('select', tab.key)"
          @contextmenu.prevent.stop="emit('contextmenu', $event, tab.key)"
          @dblclick.stop="startRename(tab)"
        >
          <i class="unified-tab-icon" :class="[tab.icon, { 'muted-icon': tab.mutedIcon }]" aria-hidden="true" />
          <span class="tab-label">{{ tab.title }}</span>
        </button>
        <button
          type="button"
          class="tab-close"
          tabindex="-1"
          :aria-disabled="busy || undefined"
          :aria-label="`关闭 ${tab.title}`"
          :title="`关闭 ${tab.title}`"
          @click.stop="close(tab.key)"
        >
          <i class="ri-close-line" aria-hidden="true" />
        </button>
      </div>
    </div>

    <button
      v-if="canScrollRight"
      type="button"
      class="tab-scroll-btn"
      aria-label="向右滚动页签"
      title="向右滚动页签"
      @click="scrollByStep(1)"
    >
      <i class="ri-arrow-right-s-line" aria-hidden="true" />
    </button>

    <div v-if="showDrawingActions" class="unified-bar-actions drawing-bar-actions">
      <button
        type="button"
        class="bar-action-btn bar-action-secondary"
        title="分享草图"
        aria-label="分享草图"
        @click="emit('drawing-share', $event)"
      >
        <i class="ri-share-forward-line" aria-hidden="true" />
      </button>
      <button
        type="button"
        class="bar-action-btn bar-action-secondary"
        title="导出草图"
        aria-label="导出草图"
        @click="emit('drawing-export', $event)"
      >
        <i class="ri-download-2-line" aria-hidden="true" />
      </button>
      <button
        type="button"
        class="bar-action-btn bar-action-secondary"
        title="全屏演示"
        aria-label="全屏演示"
        @click="emit('drawing-fullscreen')"
      >
        <i class="ri-fullscreen-line" aria-hidden="true" />
      </button>
      <button
        type="button"
        class="bar-action-btn"
        title="更多操作"
        aria-label="更多操作"
        @click="emit('drawing-more', $event)"
      >
        <i class="ri-more-line" aria-hidden="true" />
      </button>
      <button
        type="button"
        class="bar-action-btn bar-action-secondary"
        title="在独立窗口打开（也可直接拖出上方页签）"
        aria-label="在独立窗口打开草图"
        :disabled="busy || detachDisabled"
        @pointerdown="canDetachDrawing && !busy && !detachDisabled && startDrawingDetach($event, () => emit('drawing-detach'))"
        @click="emit('drawing-detach')"
      >
        <i class="ri-picture-in-picture-line" aria-hidden="true" />
      </button>
    </div>

    <div v-if="notesActions" class="unified-bar-actions notes-unified-actions">
      <span v-if="notesActions.todayCountError" class="daily-note-count error" role="alert">
        <i class="ri-error-warning-line" aria-hidden="true" />今日统计失败
        <button type="button" class="daily-retry-btn" @click="emit('notes-reload')">重试</button>
      </span>
      <span
        v-else-if="!notesActions.todayCountLoading"
        class="daily-note-count"
        title="今日新建小记的正文字符数，不含空白、格式标记和图片"
      >
        <i class="ri-quill-pen-line" aria-hidden="true" />
        <span class="daily-count-label">今日写字 </span>{{ notesActions.todayCharacters.toLocaleString('zh-CN') }} 字
      </span>
      <button
        type="button"
        class="bar-action-btn"
        aria-label="新建小记"
        title="新建小记"
        @click="emit('notes-create')"
      >
        <i class="ri-quill-pen-line" aria-hidden="true" />
      </button>
      <div ref="notesMenuWrap" class="notes-actions-menu-wrap">
        <button
          ref="notesMenuBtn"
          type="button"
          class="bar-action-btn"
          aria-label="小记更多操作"
          aria-haspopup="true"
          :aria-expanded="notesMenuOpen"
          @click="notesMenuOpen = !notesMenuOpen"
        >
          <i class="ri-more-line" aria-hidden="true" />
        </button>
        <div v-show="notesMenuOpen" class="notes-actions-panel" data-tauri-drag-region="false" role="group" aria-label="小记更多操作">
          <button
            type="button"
            aria-label="阅读模式"
            :disabled="!notesActions.canRead"
            @click="closeNotesMenu(); emit('notes-read')"
          >
            <i class="ri-book-open-line" aria-hidden="true" />阅读模式
          </button>
          <button
            type="button"
            aria-label="刷新小记清单"
            :disabled="notesActions.loading || notesActions.refreshing"
            :aria-busy="notesActions.loading || notesActions.refreshing"
            @click="emit('notes-reload')"
          >
            <i :class="notesActions.loading || notesActions.refreshing ? 'ri-loader-4-line spin' : 'ri-refresh-line'" aria-hidden="true" />
            {{ notesActions.refreshing ? '刷新中…' : '刷新清单' }}
          </button>
          <button type="button" aria-label="小记设置" @click="closeNotesMenu(); emit('notes-settings')">
            <i class="ri-settings-3-line" aria-hidden="true" />小记设置
          </button>
          <button type="button" aria-label="小记回收站" @click="closeNotesMenu(); emit('notes-trash')">
            <i class="ri-delete-bin-line" aria-hidden="true" />回收站
          </button>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.knowledge-unified-bar {
  position: relative;
  z-index: var(--wao-z-sticky);
  display: flex;
  align-items: center;
  flex: 0 0 auto;
  min-width: 0;
  height: 38px;
  padding: 0 var(--wao-space-1);
  gap: 4px;
  border-bottom: 1px solid var(--wao-line);
  background: var(--wao-bg-sub);
  overflow: visible;
}

.gallery-home-tab {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  flex: none;
  height: 28px;
  padding: 0 9px;
  border: 1px solid transparent;
  border-radius: var(--wao-radius-control);
  background: transparent;
  color: var(--wao-text-2);
  font: inherit;
  font-size: var(--wao-font-help);
  cursor: pointer;
  white-space: nowrap;
  transition: background-color 0.12s ease, border-color 0.12s ease, color 0.12s ease;
}

.gallery-home-tab:hover {
  background: var(--wao-bg-hover);
  color: var(--wao-text);
}

.gallery-home-tab.selected {
  border-color: var(--wao-line);
  background: var(--wao-bg-card);
  color: var(--wao-primary-text);
  font-weight: var(--wao-weight-heading);
  box-shadow: var(--wao-shadow-sm);
}

.tab-scroll-btn {
  display: inline-grid;
  place-items: center;
  flex: none;
  width: 24px;
  height: 28px;
  padding: 0;
  border: 0;
  border-radius: var(--wao-radius-control);
  background: transparent;
  color: var(--wao-text-3);
  cursor: pointer;
}

.tab-scroll-btn:hover {
  background: var(--wao-bg-hover);
  color: var(--wao-text);
}

.unified-tab-scroll {
  display: flex;
  align-items: center;
  flex: 1 1 auto;
  min-width: 0;
  gap: 4px;
  overflow-x: auto;
  overflow-y: hidden;
  scroll-behavior: smooth;
  scrollbar-width: none;
}

.unified-tab-scroll::-webkit-scrollbar {
  display: none;
}

.unified-tab {
  display: flex;
  align-items: center;
  flex: 0 0 auto;
  min-width: 0;
  max-width: 220px;
  border: 1px solid transparent;
  border-radius: var(--wao-radius-control);
  color: var(--wao-text-2);
  transition: background-color 0.12s ease, border-color 0.12s ease, color 0.12s ease;
}

.unified-tab:hover:not(.selected) {
  background: var(--wao-bg-hover);
  color: var(--wao-text);
}

.unified-tab.selected {
  border-color: var(--wao-line);
  background: var(--wao-bg-card);
  color: var(--wao-primary-text);
  font-weight: var(--wao-weight-heading);
  box-shadow: var(--wao-shadow-sm);
}

.tab-trigger {
  display: flex;
  align-items: center;
  gap: 6px;
  flex: 1 1 auto;
  min-width: 0;
  height: 28px;
  padding: 0 6px 0 var(--wao-space-1);
  border: 0;
  border-radius: var(--wao-radius-control);
  background: transparent;
  color: inherit;
  font: inherit;
  font-size: var(--wao-font-help);
  cursor: pointer;
  overflow: hidden;
}

.tab-trigger[data-detaching] {
  cursor: grabbing;
  background: var(--wao-primary-soft);
}

.tab-trigger:focus-visible,
.tab-close:focus-visible,
.bar-action-btn:focus-visible,
.gallery-home-tab:focus-visible,
.tab-scroll-btn:focus-visible {
  outline: 2px solid var(--wao-primary);
  outline-offset: -2px;
}

.tab-trigger[aria-disabled='true'],
.tab-close[aria-disabled='true'] {
  cursor: wait;
}

.unified-tab-icon {
  flex: none;
  font-size: var(--wao-font-help);
  color: var(--wao-text-3);
}

.unified-tab.selected .unified-tab-icon:not(.muted-icon) {
  color: var(--wao-primary-text);
}

.unified-tab-icon.muted-icon {
  color: var(--wao-text-3);
}

.tab-label {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.tab-rename-wrap {
  display: flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
  height: 28px;
  padding: 0 4px 0 var(--wao-space-1);
}

.tab-rename-input {
  width: 136px;
  min-width: 72px;
  height: 22px;
  padding: 0 5px;
  border: 1px solid var(--wao-primary);
  border-radius: var(--wao-radius-checkbox);
  background: var(--wao-bg-card);
  color: var(--wao-text);
  font: inherit;
  font-size: var(--wao-font-help);
  outline: none;
}

.tab-close {
  display: inline-grid;
  place-items: center;
  flex: none;
  width: 22px;
  height: 22px;
  margin-right: 2px;
  padding: 0;
  border: 0;
  border-radius: var(--wao-radius-control);
  background: transparent;
  color: var(--wao-text-3);
  font-size: var(--wao-font-help);
  cursor: pointer;
}

.tab-close:hover {
  background: var(--wao-bg-hover-2);
  color: var(--wao-text);
}

@media (hover: hover) and (pointer: fine) {
  .unified-tab:not(.selected):not(:hover):not(:focus-within) .tab-close {
    opacity: 0;
  }
}

.unified-bar-actions {
  display: inline-flex;
  align-items: center;
  flex: none;
  gap: 2px;
}

.notes-unified-actions {
  gap: 4px;
}

.daily-note-count {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 6px;
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
  white-space: nowrap;
}

.daily-note-count i {
  color: var(--wao-primary-text);
}

.daily-note-count.error {
  color: var(--wao-danger-strong);
}

.daily-note-count.error i {
  color: inherit;
}

.daily-retry-btn {
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--wao-primary-text);
  font: inherit;
  text-decoration: underline;
  cursor: pointer;
}

.notes-actions-menu-wrap {
  position: relative;
}

.notes-actions-panel {
  position: absolute;
  top: calc(100% + 6px);
  right: 0;
  z-index: var(--wao-z-popover);
  display: grid;
  width: 160px;
  padding: 6px;
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-card);
  box-shadow: var(--wao-shadow-pop);
}

.notes-actions-panel button {
  display: flex;
  align-items: center;
  gap: var(--wao-space-1);
  width: 100%;
  min-height: 36px;
  padding: 6px var(--wao-space-1);
  border: 0;
  border-radius: var(--wao-radius-control);
  background: transparent;
  color: var(--wao-text);
  font: inherit;
  font-size: var(--wao-font-help);
  text-align: left;
  cursor: pointer;
}

.notes-actions-panel button:hover:not(:disabled) {
  background: var(--wao-bg-hover);
  color: var(--wao-primary-text);
}

.notes-actions-panel button:disabled {
  opacity: 0.5;
  cursor: default;
}

.bar-action-btn {
  display: inline-grid;
  place-items: center;
  width: 28px;
  height: 28px;
  padding: 0;
  border: 0;
  border-radius: var(--wao-radius-control);
  background: transparent;
  color: var(--wao-text-2);
  font-size: var(--wao-font-body);
  cursor: pointer;
}

.bar-action-btn:hover:not(:disabled) {
  background: var(--wao-bg-hover);
  color: var(--wao-text);
}

.bar-action-btn:disabled {
  opacity: 0.45;
  cursor: default;
}

@media (max-width: 640px) {
  .daily-count-label {
    display: none;
  }
  .gallery-home-tab span {
    display: none;
  }
  .gallery-home-tab {
    padding: 0 var(--wao-space-1);
  }
  .bar-action-secondary {
    display: none;
  }
}

@media (pointer: coarse) {
  .knowledge-unified-bar {
    height: 46px;
  }
  .tab-trigger,
  .gallery-home-tab {
    height: 36px;
  }
  .tab-close,
  .bar-action-btn {
    width: 36px;
    height: 36px;
  }
  .tab-scroll-btn {
    width: 28px;
    height: 36px;
  }
}

@media (max-width: 480px) {
  .knowledge-unified-bar {
    gap: 2px;
    padding: 0 4px;
  }
  .tab-scroll-btn {
    width: 24px;
  }
  .unified-tab {
    max-width: 150px;
  }
}
</style>
