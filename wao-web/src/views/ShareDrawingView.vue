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
import { copyToClipboard } from '@/utils/clipboard'
import { toast } from '@/composables/toast'
import WaoLogo from '@/components/WaoLogo.vue'
import WaoButton from '@/components/ui/WaoButton.vue'
import DrawingOverview from '@/components/drawings/DrawingOverview.vue'

const loadCanvas = () => import('@/components/drawings/SharedDrawingCanvas.vue').then((module) => module.default)
const SharedDrawingCanvas = defineAsyncComponent(loadCanvas)
const props = defineProps<{ standalone?: boolean }>()
const route = props.standalone ? undefined : useRoute()
const fragment = ref(location.hash)
function changeHash() {
  fragment.value = location.hash
}
const token = computed(() => (route?.hash ?? fragment.value).slice(1))
const partial = ref(false)
let original: AbortController | undefined
const metadata = shallowRef<SharedDrawing>()
const scene = shallowRef<NonNullable<SharedDrawing['scene']>>()
const isDrawioScene = computed(
  () =>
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
  try {
    ;(event.currentTarget as HTMLElement).releasePointerCapture?.(event.pointerId)
  } catch {
    /* ignore */
  }
}
const unavailable = ref(false)
const failed = ref(false)
const copied = ref(false)
const page = ref<HTMLElement>()
const fullscreen = ref(false)
const canFullscreen = computed(() => !!page.value && document.fullscreenEnabled)
let request: AbortController | undefined
let pollTimer: ReturnType<typeof setTimeout> | undefined
let expiryTimer: ReturnType<typeof setTimeout> | undefined
let copyTimer: ReturnType<typeof setTimeout> | undefined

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

async function copyShareLink() {
  const ok = await copyToClipboard(window.location.href)
  if (ok) {
    copied.value = true
    clearTimeout(copyTimer)
    copyTimer = setTimeout(() => {
      copied.value = false
    }, 2000)
  }
  toast(ok ? '画板链接已复制' : '复制失败，请手动复制', 'ri-link')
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
  clearTimeout(copyTimer)
  document.removeEventListener('visibilitychange', visibilityChanged)
  document.removeEventListener('fullscreenchange', fullscreenChanged)
  window.removeEventListener('hashchange', changeHash)
  window.removeEventListener('online', refresh)
})
</script>

<template>
  <main ref="page" class="share-drawing-page" :class="{ 'is-fullscreen': fullscreen }">
    <header class="share-drawing-header">
      <div class="share-drawing-title">
        <WaoLogo wordmark />
        <span class="share-type-badge">画板分享</span>
        <template v-if="metadata">
          <h1 class="share-drawing-heading">{{ metadata.title }}</h1>
          <span class="share-meta-tag">
            只读 · 更新于 {{ new Date(metadata.updatedAt).toLocaleString() }}{{ partial ? ' · 正在加载原图' : '' }}
          </span>
        </template>
      </div>
      <div v-if="metadata" class="share-drawing-actions">
        <div v-if="isDrawioScene && drawioPreviewUrl" class="share-zoom-bar" role="group" aria-label="缩放预览">
          <button
            type="button"
            class="share-zoom-btn"
            aria-label="缩小"
            :disabled="drawioZoom <= 0.5"
            @click="stepDrawioZoom(-0.25)"
          >
            <i class="ri-subtract-line" aria-hidden="true" />
          </button>
          <button type="button" class="share-zoom-reset" title="恢复 100%" @click="resetDrawioView">
            {{ Math.round(drawioZoom * 100) }}%
          </button>
          <button
            type="button"
            class="share-zoom-btn"
            aria-label="放大"
            :disabled="drawioZoom >= 5"
            @click="stepDrawioZoom(0.25)"
          >
            <i class="ri-add-line" aria-hidden="true" />
          </button>
        </div>
        <WaoButton size="small" @click="copyShareLink">
          <i :class="copied ? 'ri-check-line' : 'ri-link'" aria-hidden="true" />
          {{ copied ? '已复制' : '复制链接' }}
        </WaoButton>
        <WaoButton v-if="scene && canFullscreen" variant="primary" size="small" @click="toggleFullscreen">
          {{ fullscreen ? '退出全屏' : '全屏' }}
        </WaoButton>
      </div>
    </header>

    <div v-if="failed" class="share-drawing-notice" role="status">
      <span>{{ scene ? '暂时无法同步，正在显示上次加载的版本。' : '暂时无法加载草图。' }}</span>
      <WaoButton size="small" @click="refresh">重试</WaoButton>
    </div>

    <section class="share-drawing-workspace">
      <div class="share-drawing-card">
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
            <p class="state-desc">该 Draw.io 画板暂无可展示的预览图。</p>
          </div>
        </div>

        <div v-else-if="excalidrawScene" class="share-drawing-body">
          <Suspense>
            <SharedDrawingCanvas :scene="excalidrawScene" />
            <template #fallback><DrawingOverview :scene="excalidrawScene" /></template>
          </Suspense>
        </div>

        <div v-else-if="unavailable" class="share-drawing-state" role="status">
          <i class="ri-link-unlink-m state-icon" aria-hidden="true" />
          <h1 class="state-title">草图链接已失效</h1>
          <p class="state-desc">请联系分享者获取新的链接。</p>
          <a class="share-secondary-link" href="/">返回 WAO</a>
        </div>

        <div v-else-if="!failed" class="share-drawing-state" role="status">
          <p class="state-desc">正在读取草图…</p>
        </div>
      </div>
    </section>
  </main>
</template>

<style scoped>
.share-drawing-page {
  box-sizing: border-box;
  width: 100%;
  display: flex;
  flex-direction: column;
  height: 100dvh;
  overflow-x: clip;
  background: var(--wao-bg-sub);
  color: var(--wao-text);
}
.share-drawing-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--wao-space-2);
  padding: var(--wao-space-1) var(--wao-space-3);
  background: var(--wao-bg-card);
  border-bottom: 1px solid var(--wao-line);
  flex-wrap: wrap;
}
.share-drawing-title {
  display: flex;
  align-items: center;
  gap: var(--wao-space-1);
  min-width: 0;
  flex: 1 1 280px;
  flex-wrap: wrap;
}
.share-drawing-title :deep(.wao-logo-symbol) {
  width: 24px;
  height: 24px;
}
.share-drawing-title :deep(.wao-logo-name) {
  font-size: var(--wao-font-body);
}
.share-type-badge,
.share-meta-tag {
  display: inline-flex;
  align-items: center;
  padding: 2px 10px;
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-pill);
  background: var(--wao-bg-sub);
  color: var(--wao-text-2);
  font-size: var(--wao-font-caption);
  line-height: 1.5;
  white-space: nowrap;
}
.share-drawing-heading {
  margin: 0;
  font-size: var(--wao-font-card-title);
  font-weight: 600;
  line-height: 1.4;
  color: var(--wao-text);
  overflow-wrap: anywhere;
}
.share-drawing-actions {
  display: inline-flex;
  align-items: center;
  gap: var(--wao-space-1);
  flex-shrink: 0;
  flex-wrap: wrap;
}
.share-drawing-notice {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--wao-space-2);
  padding: var(--wao-space-1) var(--wao-space-3);
  background: var(--wao-bg-card);
  border-bottom: 1px solid var(--wao-line);
  color: var(--wao-text-2);
  font-size: var(--wao-font-help);
}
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
  height: 24px;
  border: 0;
  border-radius: var(--wao-radius-control-inner);
  background: transparent;
  color: var(--wao-text-2);
  font-family: inherit;
  font-size: var(--wao-font-caption);
  cursor: pointer;
}
.share-zoom-btn {
  display: inline-grid;
  place-items: center;
  width: 24px;
  padding: 0;
}
.share-zoom-reset {
  min-width: 44px;
  padding: 0 6px;
  font-variant-numeric: tabular-nums;
}
.share-zoom-btn:hover:not(:disabled),
.share-zoom-reset:hover {
  background: var(--wao-bg-hover);
  color: var(--wao-text);
}
.share-zoom-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}
.share-drawing-workspace {
  flex: 1;
  min-height: 0;
  min-width: 0;
  padding: var(--wao-space-2);
  display: flex;
}
.share-drawing-page.is-fullscreen .share-drawing-workspace {
  padding: 0;
}
.share-drawing-card {
  flex: 1;
  min-height: 0;
  min-width: 0;
  display: flex;
  background: var(--wao-bg-card);
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-card);
  overflow: hidden;
}
.share-drawing-page.is-fullscreen .share-drawing-card {
  border: 0;
  border-radius: 0;
}
.share-drawing-body {
  flex: 1;
  min-height: 0;
  min-width: 0;
  display: flex;
}
.share-drawio-stage {
  flex: 1;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
  padding: var(--wao-space-2);
  background: var(--wao-bg-card);
  cursor: grab;
  user-select: none;
}
.share-drawio-stage.dragging {
  cursor: grabbing;
}
.share-drawio-viewport {
  width: 100%;
  height: 100%;
  display: grid;
  place-items: center;
  transform-origin: center center;
  transition: transform 0.08s ease-out;
}
.share-drawio-stage.dragging .share-drawio-viewport {
  transition: none;
}
.share-drawio-img {
  display: block;
  max-width: 100%;
  max-height: 100%;
  object-fit: contain;
}
.share-drawing-state {
  margin: auto;
  padding: var(--wao-space-4) var(--wao-space-2);
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: var(--wao-space-1);
  text-align: center;
}
.state-icon {
  font-size: var(--wao-font-stat);
  color: var(--wao-danger-strong);
}
.state-title {
  margin: 0;
  font-size: var(--wao-font-card-title);
  font-weight: 600;
  color: var(--wao-text);
  line-height: 1.4;
}
.state-desc {
  margin: 0;
  color: var(--wao-text-3);
  font-size: var(--wao-font-help);
  line-height: 1.6;
}
.share-secondary-link {
  margin-top: var(--wao-space-1);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: 28px;
  padding: 3px 12px;
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-card);
  color: var(--wao-text);
  font-size: var(--wao-font-caption);
  text-decoration: none;
}
.share-secondary-link:hover,
.share-secondary-link:focus-visible {
  background: var(--wao-bg-hover);
  color: var(--wao-text);
}
@media (max-width: 640px) {
  .share-drawing-header {
    padding: var(--wao-space-1) var(--wao-space-2);
  }
  .share-drawing-workspace {
    padding: var(--wao-space-1);
  }
}
@media (pointer: coarse) {
  .share-drawing-page button {
    min-height: 44px;
  }
}
</style>
