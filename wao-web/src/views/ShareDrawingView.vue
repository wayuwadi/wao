<script setup lang="ts">
import { computed, defineAsyncComponent, onBeforeUnmount, onMounted, reactive, ref, shallowRef, watch } from 'vue'
import { useRoute } from 'vue-router'
import type { ExcalidrawInitialDataState } from '@excalidraw/excalidraw/types'
import { readSharedDrawing, type SharedDrawing } from '@/api/publicDrawing'
import {
  isDrawioSceneJson,
  isSafePngDataUrl,
  parseDrawioEnvelope,
  svgToSafeDataUri,
} from '@/utils/drawioScene'
import WaoButton from '@/components/ui/WaoButton.vue'
import DrawingOverview from '@/components/drawings/DrawingOverview.vue'

const loadCanvas = () => import('@/components/drawings/SharedDrawingCanvas.vue').then((module) => module.default)
const SharedDrawingCanvas = defineAsyncComponent(loadCanvas)
const props = defineProps<{ standalone?: boolean }>()
const route = props.standalone ? undefined : useRoute()
const fragment = ref(location.hash)
function changeHash() { fragment.value = location.hash }
const token = computed(() => (route?.hash ?? fragment.value).slice(1))
const partial = ref(false)
let original: AbortController | undefined
const metadata = shallowRef<SharedDrawing>()
const scene = shallowRef<NonNullable<SharedDrawing['scene']>>()
const isDrawioScene = computed(() =>
  metadata.value?.engine === 'drawio' ||
  isDrawioSceneJson(scene.value as Record<string, unknown> | undefined),
)
const excalidrawScene = computed(() =>
  !isDrawioScene.value ? (scene.value as ExcalidrawInitialDataState | undefined) : undefined,
)
const drawioPreviewUrl = computed(() => {
  if (!isDrawioScene.value || !scene.value) return ''
  const envelope = parseDrawioEnvelope(scene.value as Record<string, unknown>)
  if (!envelope) return ''
  const svgUri = envelope.previewSvg ? svgToSafeDataUri(envelope.previewSvg) : ''
  return svgUri || (isSafePngDataUrl(envelope.previewPng) ? envelope.previewPng : '')
})
const drawioZoom = ref(1)
const drawioPan = reactive({ x: 0, y: 0 })
const drawioDragging = ref(false)
let drawioDragOrigin = { x: 0, y: 0, panX: 0, panY: 0 }

function resetDrawioView() {
  drawioZoom.value = 1
  drawioPan.x = 0
  drawioPan.y = 0
}
function stepDrawioZoom(delta: number) {
  const next = Math.min(5, Math.max(0.5, Math.round((drawioZoom.value + delta) * 100) / 100))
  drawioZoom.value = next
  if (next <= 1) {
    drawioPan.x = 0
    drawioPan.y = 0
  }
}
function onDrawioWheel(event: WheelEvent) {
  event.preventDefault()
  const factor = event.deltaY < 0 ? 1.15 : 0.87
  const next = Math.min(5, Math.max(0.5, Math.round(drawioZoom.value * factor * 100) / 100))
  drawioZoom.value = next
  if (next <= 1) {
    drawioPan.x = 0
    drawioPan.y = 0
  }
}
function onDrawioDoubleClick() {
  if (drawioZoom.value > 1.1) resetDrawioView()
  else drawioZoom.value = 2
}
function onDrawioPointerDown(event: PointerEvent) {
  if (event.button !== 0) return
  drawioDragging.value = true
  drawioDragOrigin = { x: event.clientX, y: event.clientY, panX: drawioPan.x, panY: drawioPan.y }
  ;(event.currentTarget as HTMLElement).setPointerCapture?.(event.pointerId)
}
function onDrawioPointerMove(event: PointerEvent) {
  if (!drawioDragging.value) return
  drawioPan.x = drawioDragOrigin.panX + (event.clientX - drawioDragOrigin.x)
  drawioPan.y = drawioDragOrigin.panY + (event.clientY - drawioDragOrigin.y)
}
function onDrawioPointerUp(event: PointerEvent) {
  if (!drawioDragging.value) return
  drawioDragging.value = false
  try { (event.currentTarget as HTMLElement).releasePointerCapture?.(event.pointerId) } catch { /* ignore */ }
}
const unavailable = ref(false)
const failed = ref(false)
const page = ref<HTMLElement>()
const fullscreen = ref(false)
const canFullscreen = computed(() => !!page.value && document.fullscreenEnabled)
let request: AbortController | undefined
let pollTimer: ReturnType<typeof setTimeout> | undefined
let expiryTimer: ReturnType<typeof setTimeout> | undefined

function stop() {
  clearTimeout(pollTimer)
  clearTimeout(expiryTimer)
  original?.abort()
  original = undefined
  partial.value = false
  request?.abort()
  request = undefined
}

function invalidate() {
  stop()
  metadata.value = undefined
  scene.value = undefined
  failed.value = false
  unavailable.value = true
}

function checkExpiry(expiresAt: string | null) {
  clearTimeout(expiryTimer)
  if (!expiresAt) return
  const remaining = Date.parse(expiresAt) - Date.now()
  if (remaining <= 0) invalidate()
  else if (remaining <= 2_147_000_000) expiryTimer = setTimeout(invalidate, remaining)
}

function denied(cause: unknown) {
  const error = cause as { status?: number; response?: { status?: number } }
  const status = error?.status ?? error?.response?.status
  return status === 404 || status === 410 || status === 403
}

// Keep permission polling independent of a potentially slow full-resolution transfer.
async function loadOriginal(revision: number) {
  if (original || !partial.value) return
  const active = new AbortController()
  original = active
  try {
    const full = await readSharedDrawing(token.value, 0, active.signal, true)
    if (active.signal.aborted || full.revision !== revision || !full.scene || full.partial) return
    scene.value = full.scene
    partial.value = false
    checkExpiry(full.expiresAt)
  } catch (cause) {
    if (!active.signal.aborted && denied(cause)) invalidate()
    // On transient failures the next successful poll retries while retaining the preview.
  } finally {
    if (original === active) original = undefined
  }
}

async function refresh() {
  if (request || unavailable.value || document.hidden) return
  clearTimeout(pollTimer)
  const active = new AbortController()
  request = active
  try {
    const latest = await readSharedDrawing(token.value, metadata.value?.revision ?? 0, active.signal)
    if (active.signal.aborted) return
    failed.value = false
    if (latest.scene) {
      original?.abort()
      original = undefined
      partial.value = !!latest.partial
      scene.value = latest.scene
    }
    metadata.value = latest
    checkExpiry(latest.expiresAt)
    void loadOriginal(latest.revision)
  } catch (cause) {
    if (active.signal.aborted) return
    if (denied(cause)) invalidate()
    else failed.value = true
  } finally {
    if (request === active) {
      request = undefined
      if (!document.hidden && !unavailable.value) pollTimer = setTimeout(refresh, 5000)
    }
  }
}

function openLink() {
  stop()
  scene.value = undefined
  metadata.value = undefined
  failed.value = false
  unavailable.value = !/^ds_[A-Za-z0-9_-]{43}$/.test(token.value)
  void refresh()
}

function visibilityChanged() {
  if (document.hidden) {
    clearTimeout(pollTimer)
    return
  }
  if (metadata.value) checkExpiry(metadata.value.expiresAt)
  void refresh()
}

async function toggleFullscreen() {
  try {
    if (document.fullscreenElement) await document.exitFullscreen()
    else await page.value?.requestFullscreen()
  } catch {
    fullscreenChanged()
  }
}

function fullscreenChanged() {
  fullscreen.value = document.fullscreenElement === page.value
}

onMounted(() => {
  openLink()
  document.addEventListener('visibilitychange', visibilityChanged)
  document.addEventListener('fullscreenchange', fullscreenChanged)
  if (props.standalone) window.addEventListener('hashchange', changeHash)
  window.addEventListener('online', refresh)
})
watch(token, openLink)
onBeforeUnmount(() => {
  stop()
  document.removeEventListener('visibilitychange', visibilityChanged)
  document.removeEventListener('fullscreenchange', fullscreenChanged)
  window.removeEventListener('hashchange', changeHash)
  window.removeEventListener('online', refresh)
})
</script>

<template>
  <main ref="page" class="share-drawing-page">
    <header v-if="metadata" class="share-drawing-header">
      <div class="share-drawing-title">
        <h1>{{ metadata.title }}</h1>
        <p>只读 · 更新于 {{ new Date(metadata.updatedAt).toLocaleString() }}{{ partial ? ' · 正在加载原图' : '' }}</p>
      </div>
      <div class="share-drawing-actions">
        <div v-if="isDrawioScene && drawioPreviewUrl" class="share-zoom-bar" role="group" aria-label="缩放预览">
          <button type="button" class="share-zoom-btn" aria-label="缩小" :disabled="drawioZoom <= 0.5" @click="stepDrawioZoom(-0.25)">
            <i class="ri-subtract-line" aria-hidden="true" />
          </button>
          <button type="button" class="share-zoom-reset" title="恢复 100%" @click="resetDrawioView">
            {{ Math.round(drawioZoom * 100) }}%
          </button>
          <button type="button" class="share-zoom-btn" aria-label="放大" :disabled="drawioZoom >= 5" @click="stepDrawioZoom(0.25)">
            <i class="ri-add-line" aria-hidden="true" />
          </button>
        </div>
        <WaoButton v-if="scene && canFullscreen" variant="ghost" @click="toggleFullscreen">
          {{ fullscreen ? '退出全屏' : '全屏' }}
        </WaoButton>
      </div>
    </header>
    <div v-if="failed" class="share-drawing-notice" role="status">
      {{ scene ? '暂时无法同步，正在显示上次加载的版本。' : '暂时无法加载草图。' }}
      <WaoButton variant="ghost" @click="refresh">重试</WaoButton>
    </div>
    <div v-if="scene && isDrawioScene" class="share-drawing-body">
      <div
        v-if="drawioPreviewUrl"
        class="share-drawio-stage"
        :class="{ dragging: drawioDragging }"
        aria-label="Draw.io 只读预览"
        @wheel="onDrawioWheel"
        @dblclick="onDrawioDoubleClick"
        @pointerdown="onDrawioPointerDown"
        @pointermove="onDrawioPointerMove"
        @pointerup="onDrawioPointerUp"
        @pointercancel="onDrawioPointerUp"
      >
        <div
          class="share-drawio-viewport"
          :style="{ transform: `translate(${drawioPan.x}px, ${drawioPan.y}px) scale(${drawioZoom})` }"
        >
          <img
            class="share-drawio-img"
            :src="drawioPreviewUrl"
            :alt="metadata?.title || 'Draw.io 画板预览'"
            draggable="false"
          />
        </div>
      </div>
      <div v-else class="share-drawing-state" role="status">
        <p>该 Draw.io 画板暂无可展示的预览图。</p>
      </div>
    </div>
    <div v-else-if="excalidrawScene" class="share-drawing-body">
      <Suspense>
        <SharedDrawingCanvas :scene="excalidrawScene" />
        <template #fallback><DrawingOverview :scene="excalidrawScene" /></template>
      </Suspense>
    </div>
    <div v-else-if="unavailable" class="share-drawing-state" role="status">
      <h1>草图链接已失效</h1>
      <p>请联系分享者获取新的链接。</p>
    </div>
    <p v-else-if="!failed" class="share-drawing-state" role="status">正在读取草图…</p>
  </main>
</template>

<style scoped>
.share-drawing-page {
  display: flex;
  flex-direction: column;
  height: 100dvh;
  background: var(--wao-bg-page);
  color: var(--wao-text);
}
.share-drawing-header, .share-drawing-notice {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--wao-space-1);
  padding: var(--wao-space-1) var(--wao-space-2);
  border-bottom: 1px solid var(--wao-line);
}
.share-drawing-title { min-width: 0; }
.share-drawing-actions { display: inline-flex; align-items: center; gap: var(--wao-space-1); flex-shrink: 0; }
.share-zoom-bar {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 2px;
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-sub);
}
.share-zoom-btn,
.share-zoom-reset {
  height: 28px;
  border: 0;
  border-radius: var(--wao-radius-control);
  background: transparent;
  color: var(--wao-text-2);
  font: inherit;
  font-size: var(--wao-font-caption);
  cursor: pointer;
}
.share-zoom-btn { display: inline-grid; place-items: center; width: 28px; padding: 0; }
.share-zoom-reset { min-width: 48px; padding: 0 6px; font-variant-numeric: tabular-nums; }
.share-zoom-btn:hover:not(:disabled),
.share-zoom-reset:hover { background: var(--wao-bg-hover); color: var(--wao-text); }
.share-zoom-btn:disabled { opacity: 0.45; cursor: not-allowed; }
h1 { margin: 0; font-size: var(--wao-font-title); line-height: 1.4; overflow-wrap: anywhere; }
p { margin: 0; color: var(--wao-text-3); font-size: var(--wao-font-help); }
.share-drawing-body { flex: 1; min-height: 0; min-width: 0; display: flex; }
.share-drawio-stage {
  flex: 1;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
  padding: var(--wao-space-2);
  background: var(--wao-bg-sub);
  cursor: grab;
  user-select: none;
}
.share-drawio-stage.dragging { cursor: grabbing; }
.share-drawio-viewport {
  width: 100%;
  height: 100%;
  display: grid;
  place-items: center;
  transform-origin: center center;
  transition: transform 0.08s ease-out;
}
.share-drawio-stage.dragging .share-drawio-viewport { transition: none; }
.share-drawio-img {
  display: block;
  max-width: 100%;
  max-height: 100%;
  object-fit: contain;
}
.share-drawing-state { margin: auto; padding: var(--wao-space-2); text-align: center; }
@media (pointer: coarse) { .share-drawing-page button { min-height: 44px; } }
</style>
