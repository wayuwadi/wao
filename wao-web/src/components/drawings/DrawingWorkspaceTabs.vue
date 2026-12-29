<script setup lang="ts">
import { startDrawingDetach } from './detachDrawing'
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'

const props = defineProps<{
  tabs: { id: string; title: string; icon?: string }[]
  label?: string
  activeId: string
  panelId: string
  busy: boolean
  detachable?: boolean
  renamable?: boolean
}>()
const emit = defineEmits<{ select: [id: string]; close: [id: string]; detach: [id: string]; rename: [id: string, title: string]; contextmenu: [event: MouseEvent, id: string] }>()
const strip = ref<HTMLElement>()
const editingId = ref('')
const editingTitle = ref('')
const renameInput = ref<HTMLInputElement[] | HTMLInputElement | null>(null)
const focusedId = ref('')
const width = ref(0)
const start = ref(0)
const capacity = computed(() => {
  if (!width.value || props.tabs.length * 128 <= width.value) return props.tabs.length
  // Account for both paging buttons, their gaps, and the close button inside each tab.
  return Math.max(1, Math.floor((width.value - 96) / 128))
})
const lastStart = computed(() => Math.max(0, props.tabs.length - capacity.value))
const visibleTabs = computed(() => props.tabs.slice(start.value, start.value + capacity.value))
const tabStop = computed(() => {
  const preferred = focusedId.value || props.activeId
  return visibleTabs.value.some(tab => tab.id === preferred) ? preferred : visibleTabs.value[0]?.id
})
let observer: ResizeObserver | undefined
onMounted(() => {
  if (!strip.value || typeof ResizeObserver === 'undefined') return
  observer = new ResizeObserver(([entry]) => {
    if (entry?.contentRect.width) width.value = entry.contentRect.width
  })
  observer.observe(strip.value)
})
onBeforeUnmount(() => observer?.disconnect())
let closingId = ''

function button(id: string) {
  return Array.from(strip.value?.querySelectorAll<HTMLButtonElement>('[role="tab"]') ?? [])
    .find(tab => tab.dataset.drawingTab === id)
}

function reveal(id: string) {
  const index = props.tabs.findIndex(tab => tab.id === id)
  const first = Math.min(start.value, lastStart.value)
  start.value = index < 0 ? first : Math.max(index - capacity.value + 1, Math.min(first, index))
}
function page(direction: number) {
  start.value = Math.max(0, Math.min(lastStart.value, start.value + direction * capacity.value))
}
let lastScroll = -Infinity
function onWheel(event: WheelEvent) {
  const delta = event.deltaX || (event.shiftKey ? event.deltaY : 0)
  if (!lastStart.value || !delta || event.ctrlKey || event.metaKey) return
  event.preventDefault()
  if (event.timeStamp - lastScroll < 220) return
  lastScroll = event.timeStamp
  page(Math.sign(delta))
}
function focusTab(id: string) {
  const previous = start.value
  reveal(id)
  if (previous === start.value) button(id)?.focus()
  else void nextTick(() => button(id)?.focus())
}

function close(id: string) {
  if (props.busy) return
  if (editingId.value === id) editingId.value = ''
  closingId = strip.value?.contains(document.activeElement) ? id : ''
  emit('close', id)
}

function startRename(tab: { id: string; title: string }) {
  if (!props.renamable || props.busy) return
  editingId.value = tab.id
  editingTitle.value = tab.title
  void nextTick(() => {
    const el = Array.isArray(renameInput.value) ? renameInput.value[0] : renameInput.value
    el?.focus()
    el?.select()
  })
}

function commitRename(tab: { id: string; title: string }) {
  if (editingId.value !== tab.id) return
  const next = editingTitle.value.trim()
  editingId.value = ''
  if (next && next !== tab.title) emit('rename', tab.id, next)
}

function cancelRename() {
  editingId.value = ''
}

function onKeydown(event: KeyboardEvent, index: number, id: string) {
  if (event.altKey || event.ctrlKey || event.metaKey || event.isComposing) return
  const count = props.tabs.length
  switch (event.key) {
    case 'ArrowLeft': index = (index + count - 1) % count; break
    case 'ArrowRight': index = (index + 1) % count; break
    case 'Home': index = 0; break
    case 'End': index = count - 1; break
    case 'Delete': event.preventDefault(); close(id); return
    default: return
  }
  event.preventDefault()
  focusTab(props.tabs[index]!.id)
}

watch([() => props.activeId, capacity, () => props.tabs.map(tab => tab.id).join('\0')],
  ([id], [previous]) => reveal(id === previous ? focusedId.value || id : id))
watch(() => props.tabs, async (tabs, previous) => {
  if (!closingId || tabs.some(tab => tab.id === closingId)) return
  const closedIndex = previous.findIndex(tab => tab.id === closingId)
  closingId = ''
  await nextTick()
  if (document.activeElement !== document.body) return
  const next = tabs[Math.min(closedIndex, tabs.length - 1)]
  if (next) focusTab(next.id)
})
</script>

<template>
  <div ref="strip" @wheel="onWheel" class="drawing-tabs" data-tauri-drag-region="deep" role="tablist" :aria-label="label || '草图页签'"
    @focusout="!strip?.contains($event.relatedTarget as Node | null) && (focusedId = '')">
    <button v-if="lastStart" type="button" class="tab-page" aria-label="上一组页签" title="上一组页签"
      :disabled="!start" @click="page(-1)"><i class="ri-arrow-left-s-line" aria-hidden="true" /></button>
    <div v-for="(tab, index) in visibleTabs" :key="tab.id" class="drawing-tab" role="presentation"
      :class="{ selected: activeId === tab.id, editing: editingId === tab.id }">
      <div v-if="editingId === tab.id" class="tab-rename-wrap">
        <i :class="tab.icon || 'ri-artboard-line'" aria-hidden="true"></i>
        <input
          ref="renameInput"
          v-model="editingTitle"
          class="tab-rename-input"
          aria-label="修改草图名称"
          maxlength="128"
          @pointerdown.stop
          @click.stop
          @blur="commitRename(tab)"
          @keydown.enter.stop.prevent="commitRename(tab)"
          @keydown.esc.stop.prevent="cancelRename"
        />
      </div>
      <button v-else :id="`${panelId}-${tab.id}`" type="button" role="tab" :data-drawing-tab="tab.id"
        :title="renamable ? `${tab.title}（双击修改名称）` : tab.title" :aria-selected="activeId === tab.id" :aria-controls="panelId" :aria-disabled="busy || undefined"
        :tabindex="tabStop === tab.id ? 0 : -1" aria-keyshortcuts="Delete"
        @pointerdown="detachable && !busy && startDrawingDetach($event, () => emit('detach', tab.id))"
        @focus="focusedId = tab.id" @keydown="onKeydown($event, start + index, tab.id)"
        @click="!busy && emit('select', tab.id)"
        @contextmenu.prevent.stop="emit('contextmenu', $event, tab.id)"
        @dblclick.stop="startRename(tab)">
        <i :class="tab.icon || 'ri-artboard-line'" aria-hidden="true"></i><span>{{ tab.title }}</span>
      </button>
      <button type="button" class="tab-close" tabindex="-1" :aria-disabled="busy || undefined"
        :aria-label="`关闭 ${tab.title}`" :title="`关闭 ${tab.title}`" @click="close(tab.id)">
        <i class="ri-close-line" aria-hidden="true"></i>
      </button>
    </div>
    <button v-if="lastStart" type="button" class="tab-page" aria-label="下一组页签" title="下一组页签"
      :disabled="start >= lastStart" @click="page(1)"><i class="ri-arrow-right-s-line" aria-hidden="true" /></button>
  </div>
</template>

<style scoped>
.drawing-tabs {
  display: flex;
  align-items: center;
  flex-shrink: 0;
  gap: 4px;
  padding: 4px var(--wao-space-1);
  border-bottom: 1px solid var(--wao-line);
  background: var(--wao-bg-sub);
  min-inline-size: 0;
  overflow: hidden;
}
.tab-page {
  flex: none;
  inline-size: 28px;
  min-block-size: 28px;
  padding: 0;
  border: 0;
  border-radius: var(--wao-radius-control);
  background: transparent;
  color: var(--wao-text-2);
  cursor: pointer;
}
.tab-page:last-child { margin-inline-start: auto; }
.tab-page:disabled { color: var(--wao-text-3); opacity: .5; cursor: default; }
.tab-page:hover:enabled { background: var(--wao-bg-hover); }
.drawing-tab {
  display: flex;
  align-items: center;
  min-inline-size: 0;
  flex: 0 1 auto;
  max-inline-size: 16rem;
  border: 1px solid transparent;
  border-radius: var(--wao-radius-control);
  color: var(--wao-text-2);
  transition: background-color .12s ease, border-color .12s ease, color .12s ease;
}
.drawing-tab:hover:not(.selected) {
  background: var(--wao-bg-hover);
  color: var(--wao-text);
}
.drawing-tab.selected {
  border-color: var(--wao-line);
  background: var(--wao-bg-card);
  color: var(--wao-primary-text);
  font-weight: var(--wao-weight-heading);
  box-shadow: var(--wao-shadow-card);
}
.tab-rename-wrap {
  display: flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
  padding: 0 4px 0 8px;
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
.drawing-tab button {
  display: flex;
  align-items: center;
  gap: 6px;
  min-inline-size: 0;
  min-block-size: 28px;
  padding: 0 6px 0 var(--wao-space-1);
  border: 0;
  border-radius: var(--wao-radius-control);
  background: transparent;
  color: inherit;
  font: inherit;
  font-size: var(--wao-font-help);
  cursor: pointer;
}
.drawing-tab [role="tab"] { flex: 1 1 auto; overflow: hidden; }
.drawing-tab i { flex: none; font-size: var(--wao-font-help); }
.drawing-tab button[data-detaching] { cursor: grabbing; background: var(--wao-primary-soft); }
.drawing-tab button:focus-visible { outline: 2px solid var(--wao-primary); outline-offset: -2px; }
.drawing-tab button[aria-disabled='true'] { cursor: wait; }
.drawing-tab span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.drawing-tab .tab-close {
  flex-shrink: 0;
  justify-content: center;
  inline-size: 24px;
  min-block-size: 24px;
  margin-right: 2px;
  padding: 0;
  color: var(--wao-text-3);
}
.drawing-tab .tab-close:hover { background: var(--wao-bg-hover-2); color: var(--wao-text); }
@media (hover: hover) and (pointer: fine) {
  .drawing-tab:not(.selected):not(:hover):not(:focus-within) .tab-close { opacity: 0; }
}
@media (pointer: coarse) {
  .tab-page { inline-size: 44px; }
  .drawing-tab button { min-block-size: 44px; }
  .drawing-tab .tab-close { inline-size: 44px; }
}
</style>
