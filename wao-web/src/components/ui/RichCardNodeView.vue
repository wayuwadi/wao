<script setup lang="ts">
import { computed, defineAsyncComponent, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { NodeViewWrapper, type NodeViewProps } from '@tiptap/vue-3'
import { closeHistory } from '@tiptap/pm/history'
import { fetchDrawing, renameDrawing } from '@/api/drawings'
import { renderDrawingSnapshotBlob } from '@/utils/drawingImageExport'
import SettingsDialogShell from './SettingsDialogShell.vue'
import WaoButton from './WaoButton.vue'
import { apiUploadImage } from '@/api/board'
import { http } from '@/api/http'
import { isPlayableVideo } from '@/utils/chatFilePreview'
import VideoPreviewPlayer from '@/components/files/VideoPreviewPlayer.vue'
import {
  DRAWING_CARD_HEIGHT_DEFAULT,
  DRAWING_CARD_HEIGHT_MAX,
  DRAWING_CARD_HEIGHT_MIN,
  parseDrawingCardHeight,
} from './tableCellStyle'

const DrawingsView = defineAsyncComponent(() => import('@/views/DrawingsView.vue').then(module => module.default))
const editing = ref(false), closing = ref(false), closeError = ref('')
const canvasView = ref<{ flush: () => Promise<void> }>()
async function finishDrawing() {
  if (closing.value) return
  closing.value = true; closeError.value = ''
  try {
    if (!canvasView.value) throw new Error('画板仍在加载，请稍后重试')
    await canvasView.value.flush()
    await refreshDrawingSnapshot(true)
    editing.value = false
  } catch (cause) { closeError.value = cause instanceof Error ? cause.message : '保存失败，画板已保留' }
  finally { closing.value = false }
}
const props = defineProps<NodeViewProps>()
const inNote = computed(() => {
  const attrs = props.editor.options?.editorProps?.attributes
  return typeof attrs === 'object' && attrs['data-note-drawings'] === 'true'
})
const drawingZoom = ref(false)
const fullscreenTriggerEl = ref<HTMLButtonElement | null>(null)
const drawingPreviewEl = ref<HTMLElement | null>(null)
const attrs = computed(() => props.node.attrs)
const kind = computed(() => props.node.type.name)
const icon = computed(() => ({
  fileCard: 'ri-attachment-2', mediaCard: attrs.value.mime?.startsWith('video/') ? 'ri-video-line' : 'ri-volume-up-line',
  linkCard: 'ri-links-line', drawingCard: 'ri-shape-line',
}[kind.value] ?? 'ri-file-line'))
const liveTitle = ref(''), liveSnapshot = ref(''), linkedDocument = ref(false)
const label = computed(() => liveTitle.value || attrs.value.title || attrs.value.name || (kind.value === 'drawingCard' ? '未命名画板' : attrs.value.url))
const previewImageSrc = computed(() => liveSnapshot.value || String(attrs.value.snapshot || ''))
const href = computed(() => {
  // 分享页没有登录态，也不应直接内嵌受保护的音视频流；统一落到带确认的文件下载页。
  if (!props.editor.isEditable && kind.value === 'mediaCard' && attrs.value.id) {
    return `/files/${encodeURIComponent(attrs.value.id)}`
  }
  return attrs.value.url || (attrs.value.id ? `/files/${encodeURIComponent(attrs.value.id)}` : '#')
})

const persistedHeight = computed(() => parseDrawingCardHeight(attrs.value.height))
const draggingHeight = ref<number | null>(null)
const resizing = ref(false)
const displayHeight = computed(() => draggingHeight.value ?? persistedHeight.value)
const stageHeightStyle = computed<Record<string, string | undefined>>(() =>
  displayHeight.value ? { height: `${displayHeight.value}px` } : {},
)
const effectiveHeightValue = computed(() => displayHeight.value ?? DRAWING_CARD_HEIGHT_DEFAULT)

function clampHeight(raw: number): number {
  return Math.max(DRAWING_CARD_HEIGHT_MIN, Math.min(DRAWING_CARD_HEIGHT_MAX, Math.round(raw)))
}

function commitHeight(nextHeight: number | null) {
  if (!props.editor.isEditable) return
  const normalized = nextHeight === null ? null : clampHeight(nextHeight)
  if (normalized === persistedHeight.value) return
  const pos = typeof props.getPos === 'function' ? props.getPos() : undefined
  if (typeof pos === 'number' && props.editor?.view) {
    props.editor.view.dispatch(closeHistory(props.editor.state.tr))
    const tr = props.editor.state.tr.setNodeMarkup(pos, undefined, {
      ...props.node.attrs,
      height: normalized,
    })
    props.editor.view.dispatch(tr)
    props.editor.view.dispatch(closeHistory(props.editor.state.tr))
    return
  }
  props.updateAttributes({ height: normalized })
}

let resizeStartY = 0
let resizeStartHeight = DRAWING_CARD_HEIGHT_DEFAULT

function onResizePointerMove(event: PointerEvent) {
  if (!resizing.value) return
  draggingHeight.value = clampHeight(resizeStartHeight + (event.clientY - resizeStartY))
}

function stopResize(commit: boolean) {
  if (!resizing.value) return
  resizing.value = false
  window.removeEventListener('pointermove', onResizePointerMove)
  window.removeEventListener('pointerup', onResizePointerUp)
  window.removeEventListener('pointercancel', onResizePointerCancel)
  const finalHeight = draggingHeight.value
  draggingHeight.value = null
  if (commit && finalHeight !== null) {
    commitHeight(finalHeight)
  }
}

function onResizePointerUp() {
  stopResize(true)
}

function onResizePointerCancel() {
  stopResize(false)
}

function startResize(event: PointerEvent) {
  if (!props.editor.isEditable) return
  if (event.pointerType === 'mouse' && event.button !== 0) return
  const measured = drawingPreviewEl.value?.getBoundingClientRect().height || 0
  resizeStartHeight = persistedHeight.value ?? (measured >= DRAWING_CARD_HEIGHT_MIN ? Math.round(measured) : DRAWING_CARD_HEIGHT_DEFAULT)
  resizeStartY = event.clientY
  draggingHeight.value = resizeStartHeight
  resizing.value = true
  window.addEventListener('pointermove', onResizePointerMove)
  window.addEventListener('pointerup', onResizePointerUp)
  window.addEventListener('pointercancel', onResizePointerCancel)
}

function onResizeHandleKeydown(event: KeyboardEvent) {
  if (!props.editor.isEditable) return
  if (event.key === 'ArrowDown') {
    event.preventDefault()
    commitHeight(effectiveHeightValue.value + 24)
  } else if (event.key === 'ArrowUp') {
    event.preventDefault()
    commitHeight(effectiveHeightValue.value - 24)
  } else if (event.key === 'Home') {
    event.preventDefault()
    commitHeight(null)
  }
}

function resetHeight() {
  if (!props.editor.isEditable) return
  commitHeight(null)
}

const previewOpen = ref(false), previewLoading = ref(false), previewError = ref(''), previewText = ref(''), previewUrl = ref('')
const previewKind = computed(() => {
  const name = String(attrs.value.name || attrs.value.title || '').toLowerCase()
  const mime = String(attrs.value.mime || '').toLowerCase()
  if (name.endsWith('.docx') || mime.includes('wordprocessingml')) return 'docx'
  if (name.endsWith('.pdf') || mime === 'application/pdf') return 'pdf'
  if (isPlayableVideo(name, mime)) return 'video'
  if (mime.startsWith('image/')) return 'image'
  if (mime.startsWith('text/') || /\.(txt|md|csv|json|log)$/i.test(name)) return 'text'
  return 'unsupported'
})
function closePreview() {
  previewOpen.value = false
  if (previewUrl.value) URL.revokeObjectURL(previewUrl.value)
  previewUrl.value = ''; previewText.value = ''
}
async function openPreview() {
  previewOpen.value = true; previewError.value = ''; previewText.value = ''; previewLoading.value = false
  try {
    if (previewKind.value === 'unsupported' || previewKind.value === 'video') return
    previewLoading.value = true
    const response = await http.get<Blob>(`/api/files/${encodeURIComponent(attrs.value.id)}/download`, { responseType: 'blob', timeout: 120_000 })
    if (!previewOpen.value) return
    if (previewKind.value === 'docx') {
      const mammoth = await import('mammoth')
      previewText.value = (await mammoth.extractRawText({ arrayBuffer: await response.data.arrayBuffer() })).value
    } else if (previewKind.value === 'text') previewText.value = await response.data.text()
    else previewUrl.value = URL.createObjectURL(new Blob([response.data], { type: previewKind.value === 'pdf' ? 'application/pdf' : attrs.value.mime }))
  } catch { previewError.value = '预览加载失败，请检查权限或重试。' }
  finally { previewLoading.value = false }
}
const refreshing = ref(false)
const refreshError = ref('')
let refreshPromise: Promise<void> | null = null
let disposed = false
let objectUrl = ''
async function refreshDrawingSnapshot(persist = false) {
  if (refreshPromise) await refreshPromise
  if (disposed) return
  refreshPromise = renderDrawing(persist)
  try { await refreshPromise } finally { refreshPromise = null }
}
async function renderDrawing(persist: boolean) {
  if (!attrs.value.id) return
  const id = String(attrs.value.id)
  refreshing.value = true
  refreshError.value = ''
  try {
    const drawing = await fetchDrawing(id)
    if (disposed || String(attrs.value.id) !== id) return
    liveTitle.value = drawing.title
    linkedDocument.value = !!drawing.docId
    const blob = await renderDrawingSnapshotBlob(drawing.sceneJson)
    if (disposed || String(attrs.value.id) !== id) return
    if (!blob) {
      if (objectUrl) { URL.revokeObjectURL(objectUrl); objectUrl = '' }
      liveSnapshot.value = ''
      if (persist) props.updateAttributes({ title: drawing.title })
      return
    }
    const previous = objectUrl
    objectUrl = URL.createObjectURL(blob)
    liveSnapshot.value = objectUrl
    if (previous) URL.revokeObjectURL(previous)
    if (persist) {
      const uploaded = await apiUploadImage(new File([blob], `${drawing.title || '画板'}.png`, { type: 'image/png' }), '文档画板快照')
      if (!disposed && String(attrs.value.id) === id) props.updateAttributes({ snapshot: uploaded.url, title: drawing.title })
    }
  } catch {
    refreshError.value = '最新预览加载失败，暂时显示已保存的快照'
    if (persist) throw new Error('画板已保存，预览更新失败，请重试完成')
  } finally {
    refreshing.value = false
  }
}
watch(() => `${kind.value}:${String(attrs.value.id ?? '')}`, () => {
  liveTitle.value = ''; liveSnapshot.value = ''; linkedDocument.value = false
  if (kind.value === 'drawingCard' && props.editor.isEditable) void refreshDrawingSnapshot()
}, { immediate: true })
onBeforeUnmount(() => {
  disposed = true
  stopResize(false)
  if (objectUrl) URL.revokeObjectURL(objectUrl)
  closePreview()
})
const naming = ref(false), renaming = ref(false), titleDraft = ref(''), titleError = ref('')
const titleInput = ref<HTMLInputElement>()
async function editTitle() {
  titleDraft.value = String(label.value); titleError.value = ''; naming.value = true
  await nextTick(); titleInput.value?.focus(); titleInput.value?.select()
}
async function saveTitle() {
  if (!naming.value || renaming.value) return
  const title = titleDraft.value.trim(), id = String(attrs.value.id)
  if (!title) { titleError.value = '草图名称不能为空'; return }
  renaming.value = true; titleError.value = ''
  try {
    const saved = await renameDrawing(id, title)
    if (!disposed && String(attrs.value.id) === id) {
      liveTitle.value = saved.title; props.updateAttributes({ title: saved.title }); naming.value = false
    }
  } catch { titleError.value = '名称保存失败，请重试' }
  finally { renaming.value = false; if (titleError.value) { await nextTick(); titleInput.value?.focus() } }
}
function showDrawingPreview() { if (inNote.value && !props.editor.isEditable && previewImageSrc.value) drawingZoom.value = true }
function openDrawingFullscreen() { if (previewImageSrc.value) drawingZoom.value = true }
function closeDrawingFullscreen() {
  drawingZoom.value = false
  void nextTick(() => fullscreenTriggerEl.value?.focus({ preventScroll: true }))
}
function openDrawing() { if (props.editor.isEditable) editing.value = true }
</script>

<template>
  <NodeViewWrapper class="rich-card" :class="[kind, { 'is-resizing': resizing }]" contenteditable="false">
    <template v-if="kind === 'drawingCard'">
      <div class="drawing-stage">
        <div
          ref="drawingPreviewEl"
          class="drawing-preview"
          :class="{ 'has-custom-height': Boolean(displayHeight) }"
          :style="stageHeightStyle"
          :role="props.editor.isEditable || inNote && previewImageSrc ? 'button' : undefined"
          :tabindex="props.editor.isEditable || inNote && previewImageSrc ? 0 : undefined"
          :aria-label="props.editor.isEditable ? `画板：${label}，双击编辑` : `查看画板：${label}`"
          :title="props.editor.isEditable ? '双击编辑画板' : undefined"
          @click.stop="showDrawingPreview"
          @dblclick.stop="openDrawing"
          @keydown.enter.prevent="props.editor.isEditable ? openDrawing() : showDrawingPreview()"
          @keydown.space.prevent="props.editor.isEditable ? openDrawing() : showDrawingPreview()"
        >
          <img v-if="previewImageSrc" :src="previewImageSrc" :alt="label" draggable="false" />
          <div v-else class="drawing-placeholder"><i :class="icon" />{{ refreshing ? '' : '空白画板' }}</div>
        </div>

        <div
          v-if="props.editor.isEditable || previewImageSrc"
          class="drawing-hover-capsule"
          role="toolbar"
          aria-label="画板快捷操作"
          @click.stop
          @dblclick.stop
        >
          <button
            v-if="props.editor.isEditable"
            type="button"
            class="drawing-capsule-btn"
            aria-label="快速编辑画板"
            title="快速编辑"
            @pointerdown.stop
            @click.stop="openDrawing"
          >
            <i class="ri-edit-line" aria-hidden="true" />
            <span>快速编辑</span>
          </button>
          <button
            v-if="previewImageSrc"
            ref="fullscreenTriggerEl"
            type="button"
            class="drawing-capsule-btn"
            aria-label="全屏放大画板"
            title="全屏放大"
            @pointerdown.stop
            @click.stop="openDrawingFullscreen"
          >
            <i class="ri-fullscreen-line" aria-hidden="true" />
            <span>全屏放大</span>
          </button>
          <button
            v-if="props.editor.isEditable && attrs.id"
            type="button"
            class="drawing-capsule-btn"
            aria-label="刷新画板预览"
            title="刷新"
            :disabled="refreshing"
            @pointerdown.stop
            @click.stop="refreshDrawingSnapshot(false)"
          >
            <i class="ri-refresh-line" :class="{ 'is-spinning': refreshing }" aria-hidden="true" />
            <span>刷新</span>
          </button>
        </div>

        <span v-if="resizing && displayHeight" class="drawing-height-badge" aria-live="polite">
          {{ displayHeight }} px
        </span>
      </div>

      <div
        v-if="props.editor.isEditable"
        class="drawing-resize-handle"
        role="separator"
        aria-orientation="horizontal"
        aria-label="拖拽调整画板卡片高度"
        :aria-valuemin="DRAWING_CARD_HEIGHT_MIN"
        :aria-valuemax="DRAWING_CARD_HEIGHT_MAX"
        :aria-valuenow="effectiveHeightValue"
        title="按住上下拖拽调整高度，双击恢复默认"
        tabindex="0"
        draggable="false"
        @pointerdown.stop="startResize"
        @dblclick.stop="resetHeight"
        @keydown="onResizeHandleKeydown"
      >
        <span class="drawing-resize-pill" aria-hidden="true" />
      </div>

      <div class="drawing-caption">
        <input v-if="naming" ref="titleInput" v-model="titleDraft" aria-label="草图名称" maxlength="128" :disabled="renaming" @blur="saveTitle" @keydown.enter.prevent="!$event.isComposing && saveTitle()" @keydown.esc.stop.prevent="naming = false" />
        <button v-else-if="props.editor.isEditable && !linkedDocument" type="button" title="点击修改草图名称" @click="editTitle">{{ label }}</button>
        <span v-else>{{ label }}</span>
        <button v-if="inNote && props.editor.isEditable" type="button" @pointerdown.stop @click.stop="openDrawing">继续画</button>
        <small v-if="titleError" role="alert">{{ titleError }}</small>
      </div>
    </template>
    <div v-else class="rich-card-main">
      <i :class="icon"></i>
      <div><b>{{ label }}</b><small>{{ attrs.size || attrs.mime || href }}</small></div>
      <template v-if="kind === 'fileCard' && attrs.id && props.editor.isEditable">
        <button type="button" @click="openPreview">预览</button>
        <a :href="`/api/files/${encodeURIComponent(attrs.id)}/download`" download @click.stop>下载</a>
      </template>
      <a v-else :href="href" target="_blank" rel="noopener noreferrer">{{ props.editor.isEditable ? '打开' : '确认下载' }}</a>
    </div>
    <audio v-if="props.editor.isEditable && kind === 'mediaCard' && attrs.mime?.startsWith('audio/')" :src="href" controls preload="metadata"></audio>
    <video v-else-if="props.editor.isEditable && kind === 'mediaCard' && attrs.mime?.startsWith('video/')" :src="href" controls playsinline preload="metadata"></video>
    <SettingsDialogShell v-if="previewOpen" :title="String(label)" description="附件预览" width="1000px" height="min(760px, calc(100dvh - 32px))" @close="closePreview">
      <div v-if="previewLoading" class="file-preview-state" aria-busy="true"></div>
      <div v-else-if="previewError" class="file-preview-state" role="alert">{{ previewError }} <button type="button" @click="openPreview">重试</button></div>
      <div v-else-if="previewKind === 'unsupported'" class="file-preview-state">此格式暂不支持在线预览，请下载后打开。</div>
      <VideoPreviewPlayer
        v-else-if="previewKind === 'video' && attrs.id"
        :source="`/api/files/${encodeURIComponent(attrs.id)}/stream`"
        :name="String(label)"
        :media-type="String(attrs.mime || '')"
      >
        <template #fallback-actions>
          <a :href="`/api/files/${encodeURIComponent(attrs.id)}/download`" download>下载原文件</a>
        </template>
      </VideoPreviewPlayer>
      <pre v-else-if="previewKind === 'text' || previewKind === 'docx'" class="file-preview-text">{{ previewText || '文件没有可显示的文字' }}</pre>
      <img v-else-if="previewKind === 'image' && previewUrl" class="file-preview-image" :src="previewUrl" :alt="String(label)" />
      <iframe v-else-if="previewUrl" class="file-preview-frame" :src="previewUrl" :title="String(label)" sandbox="allow-scripts allow-same-origin"></iframe>
      <template #footer><span v-if="previewKind === 'docx'">Word 文件显示文字内容，完整排版请下载查看。</span><a :href="`/api/files/${encodeURIComponent(attrs.id)}/download`" download>下载原文件</a></template>
    </SettingsDialogShell>
    <SettingsDialogShell v-if="drawingZoom" :title="String(label)" width="1080px" @close="closeDrawingFullscreen">
      <img class="file-preview-image" :src="previewImageSrc" :alt="String(label)" />
    </SettingsDialogShell>
    <SettingsDialogShell v-if="editing" :title="String(label)" description="在正文中编辑画板，完成后保存并更新预览" width="1400px" height="calc(100dvh - 32px)" :close-disabled="closing" @close="finishDrawing">
      <DrawingsView ref="canvasView" :drawing-id="String(attrs.id)" embedded />
      <template #footer><span v-if="closeError" role="alert">{{ closeError }}</span><WaoButton :loading="closing" @click="finishDrawing">完成并返回正文</WaoButton></template>
    </SettingsDialogShell>
    <small v-if="refreshError" class="snapshot-error">{{ refreshError }}</small>
  </NodeViewWrapper>
</template>

<style scoped>
.file-preview-state { padding:var(--wao-space-3); color:var(--wao-text-3); }
.file-preview-text { white-space:pre-wrap; overflow-wrap:anywhere; padding:var(--wao-space-3); font:inherit; }
.file-preview-frame { display:block; width:100%; height:100%; min-height:50vh; border:0; }
.file-preview-image { display:block; max-width:100%; max-height:60vh; margin:auto; object-fit:contain; }
.rich-card.fileCard { display:inline-block; vertical-align:top; width:min(100%, 360px); margin:4px 8px 4px 0; }
.fileCard .rich-card-main { padding:var(--wao-space-1); gap:var(--wao-space-1); }
.drawing-stage {
  position: relative;
  background-color: var(--wao-drawing-card-canvas-bg);
  background-image: radial-gradient(var(--wao-drawing-card-dot) 1px, transparent 1px);
  background-size: 18px 18px;
}
.drawing-preview {
  cursor: default;
  display: flex;
  align-items: center;
  justify-content: center;
  min-height: 180px;
  padding: var(--wao-space-1);
  box-sizing: border-box;
  overflow: hidden;
}
.drawing-preview[role=button] { cursor: pointer; }
.drawing-preview:focus-visible { outline: 2px solid var(--wao-primary); outline-offset: -2px; }
.drawing-preview img {
  display: block;
  width: 100%;
  max-height: 320px;
  object-fit: contain;
  border-radius: var(--wao-radius-control);
}
.drawing-preview.has-custom-height img {
  height: 100%;
  max-height: none;
}
.drawing-placeholder { display: grid; place-content: center; gap: 6px; min-height: 140px; color: var(--wao-text-3); }
.drawing-hover-capsule {
  position: absolute;
  top: 10px;
  right: 10px;
  z-index: 4;
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 2px;
  max-width: calc(100% - 20px);
  padding: 3px;
  border: 1px solid var(--wao-drawing-card-capsule-border);
  border-radius: var(--wao-radius-pill);
  background: var(--wao-drawing-card-capsule-bg);
  box-shadow: var(--wao-shadow-pop);
  backdrop-filter: blur(8px);
  opacity: 0;
  transform: translateY(-2px);
  transition: opacity 0.14s ease, transform 0.14s ease;
}
.rich-card.drawingCard:hover .drawing-hover-capsule,
.rich-card.drawingCard:focus-within .drawing-hover-capsule,
.rich-card.drawingCard.is-resizing .drawing-hover-capsule {
  opacity: 1;
  transform: translateY(0);
}
@media (hover: none), (pointer: coarse) {
  .drawing-hover-capsule {
    opacity: 1;
    transform: none;
  }
}
.drawing-capsule-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 26px;
  padding: 0 9px;
  border: 0;
  border-radius: var(--wao-radius-pill);
  background: transparent;
  color: var(--wao-text-2);
  font-family: var(--wao-font);
  font-size: var(--wao-font-caption);
  line-height: 1;
  cursor: pointer;
  white-space: nowrap;
  transition: background-color 0.12s ease, color 0.12s ease;
}
.drawing-capsule-btn:hover:not(:disabled) {
  background: var(--wao-primary-soft);
  color: var(--wao-primary-text);
}
.drawing-capsule-btn:focus-visible {
  outline: none;
  box-shadow: var(--wao-focus-ring);
}
.drawing-capsule-btn:disabled {
  opacity: 0.5;
  cursor: wait;
}
.drawing-capsule-btn .is-spinning {
  animation: drawingSpin 0.9s linear infinite;
}
@keyframes drawingSpin {
  to { transform: rotate(360deg); }
}
.drawing-height-badge {
  position: absolute;
  left: 50%;
  bottom: 8px;
  transform: translateX(-50%);
  z-index: 4;
  padding: 2px 9px;
  border-radius: var(--wao-radius-pill);
  background: var(--wao-doc-toast-bg);
  color: var(--wao-doc-toast-text);
  font-family: var(--wao-font-mono);
  font-size: var(--wao-font-caption);
  font-variant-numeric: tabular-nums;
  pointer-events: none;
}
.drawing-resize-handle {
  display: flex;
  align-items: center;
  justify-content: center;
  height: 14px;
  border-top: 1px solid var(--wao-line);
  background: var(--wao-drawing-card-handle-bg);
  cursor: ns-resize;
  touch-action: none;
  user-select: none;
  transition: background-color 0.14s ease;
}
.drawing-resize-handle:hover,
.drawing-resize-handle:focus-visible,
.rich-card.is-resizing .drawing-resize-handle {
  background: var(--wao-drawing-card-handle-hover);
  outline: none;
}
.drawing-resize-pill {
  width: 36px;
  height: 4px;
  border-radius: var(--wao-radius-pill);
  background: var(--wao-drawing-card-grip-bar);
  transition: background-color 0.14s ease, width 0.14s ease;
}
.drawing-resize-handle:hover .drawing-resize-pill,
.drawing-resize-handle:focus-visible .drawing-resize-pill,
.rich-card.is-resizing .drawing-resize-pill {
  width: 48px;
  background: var(--wao-primary);
}
.drawing-caption { display: flex; flex-direction: column; align-items: center; padding: var(--wao-space-1) var(--wao-space-2); text-align: center; border-top: 1px solid var(--wao-line); background: var(--wao-bg-card); }
.drawing-caption button,.drawing-caption input { max-width: 100%; border: 0; border-radius: var(--wao-radius-control); background: transparent; color: var(--wao-text); font: inherit; text-align: center; padding: var(--wao-space-1); }
.drawing-caption button { cursor: text; overflow-wrap: anywhere; }
.drawing-caption button:hover { background: var(--wao-bg-hover); }
.drawing-caption input { width: min(100%, 420px); outline: 1px solid var(--wao-primary); }
.drawing-caption small { color: var(--wao-danger-strong); }
.rich-card{margin:12px 0;border:1px solid var(--wao-line-control);border-radius:12px;background:var(--wao-bg-card);overflow:hidden}.rich-card.ProseMirror-selectednode{outline:2px solid var(--wao-primary);outline-offset:2px}.rich-card>img{display:block;width:100%;max-height:320px;object-fit:contain;background:var(--wao-bg-soft)}.rich-card-main{display:flex;align-items:center;gap:11px;padding:11px 13px}.rich-card-main>i{font-size:22px;color:var(--wao-primary-text)}.rich-card-main>div{min-width:0;flex:1;display:flex;flex-direction:column}.rich-card-main b{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.rich-card-main small{color:var(--wao-text-weak);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.rich-card-main a{color:var(--wao-primary-text);text-decoration:none}.rich-card-main button{border:0;border-radius:6px;padding:5px 8px;background:var(--wao-primary-soft);color:var(--wao-primary-text);cursor:pointer}.rich-card-main button:disabled{opacity:.55}audio,video{display:block;width:calc(100% - 26px);margin:0 13px 13px;max-height:360px}.snapshot-error{display:block;margin:0 13px 10px;color:var(--wao-danger-strong)}
</style>
