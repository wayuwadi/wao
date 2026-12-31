<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import ChatMaterialButton from './ChatMaterialButton.vue'
import ChatFileDownload from './ChatFileDownload.vue'
import ContextActionMenu from '@/components/ui/ContextActionMenu.vue'
import { copyOriginalImage, normalizeCopyError } from '@/utils/imageClipboard'
import { useConversations } from '@/stores/conversations'
import { emojiLabel, isChatEmoji } from '@/utils/chatEmoji'
import {
  buildPreviewTransform,
  clampPreviewPan,
  isQuarterTurn,
  measureImageRotatedFitScale,
  stepRotation,
  type PreviewRotation,
} from '@/utils/imagePreviewTransform'

export interface ChatPhoto {
  source: string | File
  fileName: string
  seq?: number
  idx: number
}
const props = defineProps<{
  images: ChatPhoto[]
  initial: ChatPhoto['source']
  older: boolean
  newer: boolean
  loadPage: (direction: number) => Promise<boolean>
}>()
const emit = defineEmits<{ close: []; locate: [seq: number, idx: number] }>()
const store = useConversations()
const dialog = ref<HTMLDialogElement>()
const photo = ref<HTMLImageElement>()
const nativeDownload = !!window.waoSaveChatFile
const menu = ref<InstanceType<typeof ContextActionMenu>>()
const selected = shallowRef(props.initial)
const index = computed(() => props.images.findIndex(item => item.source === selected.value))
const current = computed(() => props.images[index.value])
const label = computed(() => {
  const name = current.value?.fileName || ''
  return isChatEmoji(name) ? emojiLabel(name) : name
})
const local = ref('')
const src = computed(() => typeof selected.value === 'string' ? store.resolveChatImage(selected.value) : local.value)
watch(selected, (source, _, cleanup) => {
  if (typeof source === 'string' && store.pinChatImage) {
    store.pinChatImage(source)
    cleanup(() => store.unpinChatImage(source))
  }
}, { immediate: true })
const failed = ref(false)
const busy = ref(false)
const notice = ref('')
let alive = true
watch(index, value => { if (value < 0) emit('close') })
function more(direction: number) {
  return direction < 0 ? props.older : props.newer
}
function adjacent(direction: number) {
  return props.images[index.value + direction]
}
async function move(direction: number) {
  if (busy.value || !current.value) return
  menu.value?.close()
  notice.value = ''
  // Do not fetch the entire conversation when there are long gaps between photos.
  for (let page = 0; !adjacent(direction) && more(direction) && page < 5; page++) {
    busy.value = true
    const loaded = await props.loadPage(direction)
    await nextTick()
    if (!alive || !current.value) return
    busy.value = false
    if (!loaded) {
      notice.value = '暂时无法读取历史消息，请重试'
      return
    }
  }
  const next = adjacent(direction)
  if (next) selected.value = next.source
  else if (more(direction)) notice.value = '这段消息没有图片，再按一次继续查找'
  else notice.value = direction < 0 ? '已是第一张' : '已是最后一张'
}
function locate() {
  if (current.value?.seq) emit('locate', current.value.seq, current.value.idx)
}
const copying = ref(false)
const canCopy = computed(() => !!src.value && !failed.value && !copying.value)
async function copyPhoto() {
  if (!canCopy.value) return
  const source = selected.value
  copying.value = true
  notice.value = '正在复制…'
  try {
    await copyOriginalImage(source)
    if (selected.value === source) notice.value = '图片已复制'
  } catch (cause) {
    if (selected.value === source) notice.value = normalizeCopyError(cause, '图片复制失败，请重试').message
  } finally {
    copying.value = false
  }
}
function actions(event: MouseEvent) {
  if (!current.value) return
  void menu.value?.openAt(event, '图片', [
    { id: 'copy-image', label: '复制图片', icon: 'ri-file-copy-line', disabled: !canCopy.value, run: copyPhoto },
    ...(current.value.seq ? [{ id: 'locate', label: '定位到原消息', icon: 'ri-focus-3-line', run: locate }] : []),
    { id: 'fit', label: '适应窗口', icon: 'ri-fullscreen-line', run: reset },
    { id: 'save', label: '保存图片', icon: 'ri-download-2-line', disabled: !src.value, run: () => dialog.value?.querySelector<HTMLElement>('.save')?.click() },
  ])
}

const scale = ref(1)
const x = ref(0)
const y = ref(0)
const rotation = ref<PreviewRotation>(0)
const fitScale = ref(1)
const canRotate = computed(() => !!src.value && !failed.value)
const effectiveScale = computed(() => scale.value * fitScale.value)
const transform = computed(() =>
  buildPreviewTransform({
    x: x.value,
    y: y.value,
    scale: scale.value,
    fitScale: fitScale.value,
    rotation: rotation.value,
    includeIdentity: true,
  })!,
)
let drag: { id: number; startX: number; startY: number; x: number; y: number } | undefined
let moved = false
function updateFitScale() {
  if (!isQuarterTurn(rotation.value)) {
    fitScale.value = 1
    return
  }
  if (!photo.value || !dialog.value) {
    fitScale.value = 1
    return
  }
  const padX = Number.parseFloat(getComputedStyle(dialog.value).getPropertyValue('--wao-space-4')) || 32
  const availableWidth = Math.max(1, dialog.value.clientWidth - padX)
  const availableHeight = Math.max(1, dialog.value.clientHeight - 144)
  fitScale.value = measureImageRotatedFitScale(photo.value, availableWidth, availableHeight, rotation.value)
}
function onPhotoLoad() {
  updateFitScale()
  pan(x.value, y.value)
}
function resetZoom() {
  drag = undefined
  scale.value = 1
  x.value = y.value = 0
}
function reset() {
  resetZoom()
  rotation.value = 0
  fitScale.value = 1
}
function handleResize() {
  resetZoom()
  updateFitScale()
}
function rotate(delta: number) {
  if (!canRotate.value) return
  menu.value?.close()
  drag = undefined
  rotation.value = stepRotation(rotation.value, delta)
  x.value = y.value = 0
  updateFitScale()
}
watch(selected, (source, _, cleanup) => {
  reset()
  failed.value = false
  notice.value = ''
  if (typeof source !== 'string') {
    const url = URL.createObjectURL(source)
    local.value = url
    cleanup(() => URL.revokeObjectURL(url))
  }
}, { immediate: true })
function pan(left: number, top: number) {
  const image = photo.value
  if (!image || !dialog.value) return
  const clamped = clampPreviewPan(left, top, {
    rotation: rotation.value,
    baseWidth: image.offsetWidth,
    baseHeight: image.offsetHeight,
    effectiveScale: effectiveScale.value,
    viewportWidth: dialog.value.clientWidth,
    viewportHeight: dialog.value.clientHeight,
  })
  x.value = clamped.x
  y.value = clamped.y
}
function zoom(factor: number, event?: MouseEvent) {
  if (!photo.value || !dialog.value) return
  const prior = scale.value
  scale.value = Math.max(0.1, Math.min(16, prior * factor))
  const ratio = scale.value / prior
  // The fitted photo and the dialog share a center. Keep the pixel under the pointer in place.
  const dx = event ? event.clientX - dialog.value.clientWidth / 2 : 0
  const dy = event ? event.clientY - dialog.value.clientHeight / 2 : 0
  pan(dx + (x.value - dx) * ratio, dy + (y.value - dy) * ratio)
}
function wheel(event: WheelEvent) {
  const delta = event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? 200 : 1)
  zoom(Math.exp(-Math.max(-200, Math.min(200, delta)) * (event.ctrlKey ? 0.01 : 0.002)), event)
}
function start(event: PointerEvent) {
  if (!event.isPrimary || event.button !== 0) return
  moved = false
  drag = { id: event.pointerId, startX: event.clientX, startY: event.clientY, x: x.value, y: y.value }
  photo.value?.setPointerCapture?.(event.pointerId)
}
function slide(event: PointerEvent) {
  if (drag?.id !== event.pointerId) return
  const dx = event.clientX - drag.startX, dy = event.clientY - drag.startY
  if (Math.hypot(dx, dy) > 4) moved = true
  if (moved) pan(drag.x + dx, drag.y + dy)
}
function end(event: PointerEvent) {
  if (drag?.id !== event.pointerId) return
  const dx = event.clientX - drag.startX
  if (event.pointerType === 'touch' && scale.value <= 1 && Math.abs(dx) > Math.max(50, Math.abs(event.clientY - drag.startY))) {
    moved = true
    void move(dx > 0 ? -1 : 1)
  }
  drag = undefined
}
function toggle(event: MouseEvent) {
  if (moved) return
  if (scale.value === 1) zoom(2, event)
  else resetZoom()
}
function keydown(event: KeyboardEvent) {
  if (event.isComposing || event.defaultPrevented || event.altKey ||
      (event.target instanceof Element && event.target.closest('[role="menu"]'))) return
  if (event.ctrlKey || event.metaKey) {
    if (event.key.toLowerCase() === 'c' && !event.shiftKey) {
      event.preventDefault()
      if (!event.repeat) void copyPhoto()
    }
    return
  }
  switch (event.key) {
    case 'ArrowLeft': case 'ArrowUp': void move(-1); break
    case 'ArrowRight': case 'ArrowDown': void move(1); break
    case '+': case '=': zoom(1.25); break
    case '-': zoom(0.8); break
    case '0': reset(); break
    case 'r': case 'R': rotate(event.shiftKey ? -90 : 90); break
    case 'l': case 'L':
      if (!event.shiftKey) rotate(-90)
      else return
      break
    case '[': rotate(-90); break
    case ']': rotate(90); break
    case 'Escape': emit('close'); break
    default: return
  }
  event.preventDefault()
}
function onWindowKeydown(event: KeyboardEvent) {
  if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing || !dialog.value?.open) return
  if (event.target instanceof Element && event.target.closest('[role="menu"]')) return
  event.preventDefault()
  emit('close')
}
// macOS 的「编辑 → 复制」可能只触发 copy，未向 WebView 派发按键。
function nativeCopy(event: ClipboardEvent) {
  if (!dialog.value?.open || event.defaultPrevented) return
  event.preventDefault()
  void copyPhoto()
}
let resizeObserver: ResizeObserver | undefined
onMounted(() => {
  dialog.value?.showModal()
  document.addEventListener('copy', nativeCopy)
  window.addEventListener('keydown', onWindowKeydown)
  window.addEventListener('resize', handleResize)
  if (dialog.value && typeof ResizeObserver !== 'undefined') {
    resizeObserver = new ResizeObserver(handleResize)
    resizeObserver.observe(dialog.value)
  }
})
onBeforeUnmount(() => {
  alive = false
  resizeObserver?.disconnect()
  resizeObserver = undefined
  document.removeEventListener('copy', nativeCopy)
  window.removeEventListener('keydown', onWindowKeydown)
  window.removeEventListener('resize', handleResize)
  if (dialog.value?.open) dialog.value.close()
})
</script>

<template>
  <Teleport to="body">
    <dialog ref="dialog" class="chat-photo" :aria-label="label" @cancel.prevent="emit('close')" @click.self="emit('close')"
      @keydown.stop="keydown" @wheel.stop.prevent="wheel" @contextmenu.prevent.stop="actions">
      <button class="close" type="button" aria-label="关闭原图" title="关闭原图 (Esc)" autofocus @click="emit('close')">
        <i class="ri-close-line" />
      </button>
      <img v-if="src && !failed" ref="photo" :key="src" :src="src" :data-original-src="typeof selected === 'string' ? selected : undefined" :alt="label" draggable="false" :data-rotation="rotation" :style="{ transform }"
        :class="{ zoomed: scale > 1 }" @load="onPhotoLoad" @error="failed = true" @pointerdown="start" @pointermove="slide"
        @pointerup="end" @pointercancel="drag = undefined" @click="toggle">
      <p v-else-if="failed" role="alert">图片加载失败 <button type="button" @click="failed = false; reset()">重试</button></p>
      <p v-else role="status">正在读取图片…</p>
      <footer>
        <span v-if="busy || notice" class="notice" role="status">{{ busy ? '正在查找图片…' : notice }}</span>
        <div class="tools">
          <button type="button" aria-label="上一张图片" title="上一张图片 (← / ↑)" :aria-disabled="busy || (!index && !older)" @click="move(-1)">
            <i class="ri-arrow-left-s-line" />
          </button>
          <span class="count" aria-live="polite" title="当前图片 / 已加载图片">{{ index + 1 }} / {{ images.length }}</span>
          <button type="button" aria-label="下一张图片" title="下一张图片 (→ / ↓)" :aria-disabled="busy || (index === images.length - 1 && !newer)" @click="move(1)">
            <i class="ri-arrow-right-s-line" />
          </button>
          <span class="divider" />
          <button type="button" aria-label="缩小图片" title="缩小图片 (−)" :disabled="scale <= 0.1" @click="zoom(0.8)"><i class="ri-zoom-out-line" /></button>
          <button type="button" class="ratio" aria-label="适应窗口" title="适应窗口并重置旋转 (0)" @click="reset">{{ Math.round(scale * 100) }}%</button>
          <button type="button" aria-label="放大图片" title="放大图片 (+)" :disabled="scale >= 16" @click="zoom(1.25)"><i class="ri-zoom-in-line" /></button>
          <span class="divider" />
          <button type="button" class="rotate-left" aria-label="向左旋转 90°" title="向左旋转 90° (L / Shift+R)" :disabled="!canRotate" @click="rotate(-90)"><i class="ri-anticlockwise-2-line" aria-hidden="true" /></button>
          <button type="button" class="rotate-right" aria-label="向右旋转 90°" title="向右旋转 90° (R)" :disabled="!canRotate" @click="rotate(90)"><i class="ri-clockwise-2-line" aria-hidden="true" /></button>
          <span class="divider" />
          <button v-if="current?.seq" class="locate" type="button" aria-label="定位到原消息" title="定位到原消息" @click="locate"><i class="ri-focus-3-line" /></button>
          <button class="copy" type="button" aria-label="复制图片" title="复制图片 (⌘C / Ctrl+C)" :disabled="!canCopy" @click="copyPhoto"><i class="ri-file-copy-line" /></button>
          <ChatMaterialButton v-if="current && typeof current.source === 'string'" class="material" :url="current.source" />
          <ChatFileDownload v-if="nativeDownload && current && typeof current.source === 'string'"
            class="save" :url="current.source" :name="current.fileName" aria-label="保存图片" title="保存图片">
            <i class="ri-download-2-line" />
          </ChatFileDownload>
          <a v-else-if="src" class="save" :href="src" :download="current?.fileName" aria-label="保存图片" title="保存图片"><i class="ri-download-2-line" /></a>
        </div>
      </footer>
      <ContextActionMenu ref="menu" />
    </dialog>
  </Teleport>
</template>

<style scoped>
.chat-photo {
  position: fixed;
  inset: 0;
  box-sizing: border-box;
  width: 100vw;
  height: 100dvh;
  max-width: none;
  max-height: none;
  margin: 0;
  padding: 0;
  overflow: hidden;
  background: transparent;
  border: 0;
  color: var(--wao-text);
  user-select: none;
  overscroll-behavior: none;
}
.chat-photo[open] { display: grid; place-items: center; grid-template: minmax(0, 1fr) / minmax(0, 1fr); }
.chat-photo::backdrop { background: color-mix(in srgb, var(--wao-mask-bg) 30%, var(--wao-time-bg) 70%); }
img {
  max-width: calc(100% - var(--wao-space-4));
  max-height: calc(100% - 144px);
  transform-origin: center;
  touch-action: none;
  cursor: zoom-in;
}
img.zoomed { cursor: grab; }
img.zoomed:active { cursor: grabbing; }
.close, .tools, .notice, p {
  background: var(--wao-bg-card);
  color: var(--wao-text);
  border: 1px solid var(--wao-line-strong);
  border-radius: var(--wao-radius-pill);
  box-shadow: var(--wao-shadow-pop);
}
button, a {
  display: inline-grid; place-items: center;
  color: inherit; background: transparent; border: 0;
  font: inherit; font-size: var(--wao-font-section);
  padding: 0;
  width: 40px; height: 40px;
  border-radius: var(--wao-radius-pill);
  cursor: pointer;
  text-decoration: none;
}
button:disabled, button[aria-disabled="true"] { color: var(--wao-text-3); opacity: .52; cursor: default; }
button:enabled:not([aria-disabled="true"]):hover, a:hover { color: var(--wao-primary-text); background: var(--wao-primary-soft); }
button.close:enabled:hover { color: var(--wao-text); background: var(--wao-bg-hover); }
button:focus-visible, a:focus-visible { outline: 2px solid var(--wao-primary); outline-offset: 2px; }
.close { position: absolute; z-index: 1; top: var(--wao-space-2); right: var(--wao-space-2); }
footer {
  position: absolute; bottom: max(var(--wao-space-2), env(safe-area-inset-bottom));
  display: grid; justify-items: center; gap: var(--wao-space-1);
  max-width: calc(100% - var(--wao-space-2));
}
.tools { display: flex; padding: 4px; align-items: center; justify-content: center; max-width: 100%; }
.divider { width: 1px; height: 18px; margin-inline: 6px; background: var(--wao-line-control); }
.count, .ratio { font-size: var(--wao-font-help); font-variant-numeric: tabular-nums; white-space: nowrap; }
.count { min-width: 54px; text-align: center; color: var(--wao-text-2); }
.ratio { width: 60px; color: var(--wao-primary-text); font-weight: 600; }
.notice, p { padding: var(--wao-space-1) var(--wao-space-2); font-size: var(--wao-font-help); }
@media (max-width: 600px) {
  .tools {
    flex-wrap: wrap;
    max-width: 100%;
    overflow-x: auto;
    border-radius: var(--wao-radius-modal);
  }
  .tools .save,
  .tools .locate,
  .tools .copy,
  .tools :deep(.material) {
    position: fixed;
    top: var(--wao-space-2);
    z-index: 1;
    background: var(--wao-bg-card);
    border: 1px solid var(--wao-line-control);
    box-shadow: var(--wao-shadow-pop);
  }
  .save { right: calc(var(--wao-space-2) + 52px); }
  .copy { right: calc(var(--wao-space-2) + 104px); }
  .locate { right: calc(var(--wao-space-2) + 156px); }
  .tools :deep(.material) { right: calc(var(--wao-space-2) + 208px); }
  .divider { display: none; }
  .count { min-width: 42px; }
  .ratio { width: 50px; }
  button, a { height: 44px; }
  button:not(.ratio), a { width: 44px; }
}
</style>
