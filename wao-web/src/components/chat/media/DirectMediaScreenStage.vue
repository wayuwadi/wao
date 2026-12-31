<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import {
  ANNOTATION_COLORS,
  STAGE_ZOOMS,
  useDirectMedia,
  type DirectMediaAnnotationColor,
  type DirectMediaAnnotationPoint,
  type StageFocus,
  type StageZoom,
} from '@/stores/directMedia'
import DirectMediaAnnotationLayer, {
  type DraftScreenAnnotation,
} from './DirectMediaAnnotationLayer.vue'
import DirectMediaDevicePopover from './DirectMediaDevicePopover.vue'
import DirectMediaFrameCapturePopover from './DirectMediaFrameCapturePopover.vue'
import DirectMediaLinkStatus from './DirectMediaLinkStatus.vue'
import DirectMediaPointerLayer from './DirectMediaPointerLayer.vue'
import DirectMediaReactionBar from './DirectMediaReactionBar.vue'
import DirectMediaReactionLayer from './DirectMediaReactionLayer.vue'
import DirectMediaVideo from './DirectMediaVideo.vue'
import type { DirectMediaScreenPreset } from '@/types/directMedia'
import { useStageTiles } from './stageTiles'
import './directMedia.css'

const CHROME_IDLE_MS = 2_500

type PipCorner = 'br' | 'bl' | 'tr' | 'tl'
type FullscreenElement = HTMLElement & {
  webkitRequestFullscreen?: () => Promise<void> | void
}
type FullscreenDocument = Document & {
  webkitFullscreenElement?: Element | null
  webkitExitFullscreen?: () => Promise<void> | void
}

const props = defineProps<{ roomId: string; peerName: string }>()
const media = useDirectMedia()
const stageEl = ref<HTMLElement>()
const viewport = ref<HTMLElement>()
const pipsEl = ref<HTMLElement>()
const deviceButton = ref<HTMLButtonElement>()
const captureButton = ref<HTMLButtonElement>()
const dragging = ref(false)
const diagOpen = ref(false)
const chromeVisible = ref(true)
const focusInChrome = ref(false)
const pipCorner = ref<PipCorner>('br')
const pipDragging = ref(false)
const pipDragPos = ref<{ x: number; y: number } | null>(null)
const screenVideoHasFrame = ref(false)
const capturingFrame = ref(false)
const draftAnnotation = ref<DraftScreenAnnotation | null>(null)
const captureState = ref<{
  previewUrl: string
  blob: Blob
  fileName: string
  capturedAt: number
} | null>(null)
let annotationPointerId: number | null = null
let dragStart: { x: number; y: number; panX: number; panY: number; pointerId: number } | null = null
let pipDrag: {
  pointerId: number
  startX: number
  startY: number
  dx: number
  dy: number
  moved: boolean
} | null = null
let suppressPipClick = false
let chromeTimer: ReturnType<typeof setTimeout> | undefined
let browserFullscreenOwned = false

const active = computed(() => media.isActiveRoom(props.roomId))
const owner = computed(() => (active.value ? media.screenOwner : null))
// 整个工作区收进悬浮小窗时释出聊天区，停靠舞台不再渲染。
const show = computed(() => owner.value !== null && !media.stageFloating)
const immersive = computed(() => show.value && media.stageFullscreen)
const chromePinned = computed(
  () =>
    !immersive.value ||
    media.devicePanelOpen ||
    media.chatDrawerOpen ||
    !!media.notice ||
    media.mutedSpeechHint ||
    diagOpen.value ||
    focusInChrome.value ||
    pipDragging.value ||
    !!captureState.value,
)
const chromeHidden = computed(() => immersive.value && !chromeVisible.value && !chromePinned.value)
const pipInlineStyle = computed(() =>
  immersive.value && pipDragPos.value
    ? {
        left: `${pipDragPos.value.x}px`,
        top: `${pipDragPos.value.y}px`,
        right: 'auto',
        bottom: 'auto',
      }
    : undefined,
)
const peerInitial = computed(() => props.peerName.slice(0, 1))
const { main, thumbs } = useStageTiles(media, () => props.peerName)
const screenFocused = computed(() => media.stageFocus === 'screen')
const title = computed(() => {
  if (owner.value === 'me') {
    const source = (media.screenSourceLabel || '屏幕').trim().replace(/\s*·\s*$/, '') || '屏幕'
    return `你正在共享：${source}`
  }
  return `${props.peerName}正在共享屏幕`
})
const screenLabel = computed(() => (owner.value === 'me' ? '我的屏幕' : `${props.peerName}的屏幕`))
const zoomed = computed(() => screenFocused.value && media.stageZoom > 100)
const pointerInteractive = computed(() => screenFocused.value && owner.value === 'peer' && media.pointerEnabled)
const annotationInteractive = computed(() => screenFocused.value && media.annotationTool !== 'none')
const showPointerOverlay = computed(
  () => screenFocused.value && (owner.value === 'peer' || media.allowRemotePointer),
)
const showAnnotationOverlay = computed(
  () => screenFocused.value && (owner.value === 'peer' || media.allowRemotePointer || media.annotationTool !== 'none' || media.annotations.length > 0),
)
const canCaptureFrame = computed(() => screenFocused.value && screenVideoHasFrame.value)
const ANNOTATION_COLOR_LABELS: Record<DirectMediaAnnotationColor, string> = {
  amber: '琥珀黄',
  coral: '珊瑚红',
  indigo: '靛青蓝',
}
const SCREEN_PRESETS: ReadonlyArray<{ id: DirectMediaScreenPreset; label: string; title: string }> = [
  { id: 'detail', label: '文档清晰', title: '优先保清晰度（15fps，看代码/文档字迹更锐利）' },
  { id: 'motion', label: '视频流畅', title: '优先保帧率（30fps，看视频/动效更丝滑）' },
]
const viewportLabel = computed(() => {
  if (!screenFocused.value) return `${main.value?.label ?? ''}（主画面），点击切回共享屏幕`
  if (annotationInteractive.value) {
    return media.annotationTool === 'stroke'
      ? `${screenLabel.value}，画笔批注已开启，按住拖动勾画`
      : `${screenLabel.value}，矩形框选已开启，按住拖动框选区域`
  }
  if (pointerInteractive.value) return `${screenLabel.value}，激光笔已开启，移动指向或点击标注`
  return zoomed.value ? `${screenLabel.value}，可用方向键或拖动查看细节` : screenLabel.value
})
const noticeIcon = computed(() =>
  media.notice?.tone === 'error'
    ? 'ri-error-warning-line'
    : media.notice?.tone === 'warning'
      ? 'ri-alert-line'
      : 'ri-information-line',
)

function setZoom(value: StageZoom) {
  media.setStageZoom(value)
  clampPan(media.stagePan.x, media.stagePan.y)
}

function clampPan(x: number, y: number) {
  const el = viewport.value
  const scale = media.stageZoom / 100
  if (!el || scale <= 1) {
    media.setStagePan(0, 0)
    return
  }
  const maxX = ((scale - 1) * el.clientWidth) / 2
  const maxY = ((scale - 1) * el.clientHeight) / 2
  media.setStagePan(Math.max(-maxX, Math.min(maxX, x)), Math.max(-maxY, Math.min(maxY, y)))
}

function normalizedViewportPoint(event: PointerEvent | MouseEvent): { x: number; y: number } | null {
  const el = viewport.value
  if (!el) return null
  const rect = el.getBoundingClientRect()
  if (rect.width <= 0 || rect.height <= 0) return null
  return {
    x: Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width)),
    y: Math.max(0, Math.min(1, (event.clientY - rect.top) / rect.height)),
  }
}

function onPointerDown(event: PointerEvent) {
  if (annotationInteractive.value && event.button === 0) {
    const pt = normalizedViewportPoint(event)
    if (!pt) return
    const kind = media.annotationTool === 'rect' ? 'rect' : 'stroke'
    viewport.value?.setPointerCapture?.(event.pointerId)
    annotationPointerId = event.pointerId
    draftAnnotation.value = {
      kind,
      color: media.annotationColor,
      points: kind === 'rect' ? [[pt.x, pt.y], [pt.x, pt.y]] : [[pt.x, pt.y]],
    }
    return
  }
  if (pointerInteractive.value && event.button === 0) {
    const pt = normalizedViewportPoint(event)
    if (pt) media.sendPointerEvent('pulse', pt.x, pt.y)
    return
  }
  if (!zoomed.value || event.button !== 0) return
  const el = viewport.value
  el?.setPointerCapture?.(event.pointerId)
  dragStart = {
    x: event.clientX,
    y: event.clientY,
    panX: media.stagePan.x,
    panY: media.stagePan.y,
    pointerId: event.pointerId,
  }
  dragging.value = true
}

function onPointerMove(event: PointerEvent) {
  if (annotationPointerId !== null && event.pointerId === annotationPointerId && draftAnnotation.value) {
    const pt = normalizedViewportPoint(event)
    if (!pt) return
    if (draftAnnotation.value.kind === 'rect') {
      const start = draftAnnotation.value.points[0]!
      draftAnnotation.value = {
        ...draftAnnotation.value,
        points: [start, [pt.x, pt.y]],
      }
      return
    }
    const prev = draftAnnotation.value.points[draftAnnotation.value.points.length - 1]
    if (!prev || Math.hypot(pt.x - prev[0], pt.y - prev[1]) >= 0.004) {
      draftAnnotation.value = {
        ...draftAnnotation.value,
        points: [...draftAnnotation.value.points, [pt.x, pt.y] as DirectMediaAnnotationPoint],
      }
    }
    return
  }
  if (pointerInteractive.value) {
    const pt = normalizedViewportPoint(event)
    if (pt) media.sendPointerEvent('move', pt.x, pt.y)
    return
  }
  if (!dragStart || event.pointerId !== dragStart.pointerId) return
  clampPan(dragStart.panX + event.clientX - dragStart.x, dragStart.panY + event.clientY - dragStart.y)
}

function onPointerLeave() {
  if (pointerInteractive.value) {
    media.sendPointerEvent('clear', 0, 0)
  }
}

function onPointerUp(event: PointerEvent) {
  if (annotationPointerId !== null && event.pointerId === annotationPointerId) {
    viewport.value?.releasePointerCapture?.(event.pointerId)
    const draft = draftAnnotation.value
    annotationPointerId = null
    draftAnnotation.value = null
    if (draft) {
      if (draft.kind === 'rect' && draft.points.length >= 2) {
        const [start, end] = [draft.points[0]!, draft.points[draft.points.length - 1]!]
        if (Math.abs(end[0] - start[0]) >= 0.005 || Math.abs(end[1] - start[1]) >= 0.005) {
          media.sendAnnotation('rect', [start, end], draft.color)
        }
      } else if (draft.kind === 'stroke' && draft.points.length >= 2) {
        media.sendAnnotation('stroke', draft.points, draft.color)
      }
    }
    return
  }
  if (!dragStart || event.pointerId !== dragStart.pointerId) return
  viewport.value?.releasePointerCapture?.(event.pointerId)
  dragStart = null
  dragging.value = false
}

function formatCaptureFileName(ts: number): string {
  const d = new Date(ts)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `wao-screen-${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}.png`
}

function closeCapturePopover() {
  if (captureState.value?.previewUrl) {
    try {
      URL.revokeObjectURL(captureState.value.previewUrl)
    } catch {
      /* ignore revoke error */
    }
  }
  captureState.value = null
}

function onMainVideoFrame() {
  if (main.value?.key !== 'screen') return
  screenVideoHasFrame.value = true
  if (owner.value === 'me') media.setLocalScreenReady(true)
}

function syncScreenVideoFrameState() {
  if (main.value?.key !== 'screen') {
    screenVideoHasFrame.value = false
    return
  }
  const video = viewport.value?.querySelector('video')
  screenVideoHasFrame.value = Boolean(video && video.videoWidth > 0 && video.videoHeight > 0)
}

async function onCaptureFrame() {
  if (!canCaptureFrame.value || capturingFrame.value) return
  const video = viewport.value?.querySelector('video')
  if (!video || video.videoWidth <= 0 || video.videoHeight <= 0) {
    screenVideoHasFrame.value = false
    return
  }
  capturingFrame.value = true
  try {
    const canvas = document.createElement('canvas')
    canvas.width = video.videoWidth
    canvas.height = video.videoHeight
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height)
    const blob = await new Promise<Blob | null>((resolve) => {
      canvas.toBlob((out) => resolve(out), 'image/png')
    })
    if (!blob) return
    closeCapturePopover()
    const capturedAt = Date.now()
    const previewUrl = URL.createObjectURL(blob)
    captureState.value = {
      previewUrl,
      blob,
      fileName: formatCaptureFileName(capturedAt),
      capturedAt,
    }
  } finally {
    capturingFrame.value = false
  }
}

function onKeydown(event: KeyboardEvent) {
  if (!screenFocused.value && (event.key === 'Enter' || event.key === ' ')) {
    event.preventDefault()
    media.setStageFocus('screen')
    return
  }
  if (!zoomed.value) return
  const step = event.shiftKey ? 80 : 32
  const moves: Record<string, [number, number]> = {
    ArrowLeft: [step, 0],
    ArrowRight: [-step, 0],
    ArrowUp: [0, step],
    ArrowDown: [0, -step],
  }
  const move = moves[event.key]
  if (!move) return
  event.preventDefault()
  clampPan(media.stagePan.x + move[0], media.stagePan.y + move[1])
}

function toggleCamera() {
  const peer = media.peers[props.roomId] ?? media.activePeer ?? undefined
  if (media.cameraOn) void media.stopCamera()
  else if (peer) void media.startCamera(props.roomId, peer)
}

function onViewportClick() {
  if (!screenFocused.value) media.setStageFocus('screen')
}

function focusTile(key: StageFocus) {
  if (suppressPipClick) {
    suppressPipClick = false
    return
  }
  media.setStageFocus(key)
}

function clearChromeTimer() {
  if (chromeTimer !== undefined) {
    clearTimeout(chromeTimer)
    chromeTimer = undefined
  }
}

function scheduleChromeHide() {
  clearChromeTimer()
  if (!immersive.value || chromePinned.value) return
  chromeTimer = setTimeout(() => {
    chromeTimer = undefined
    if (immersive.value && !chromePinned.value) chromeVisible.value = false
  }, CHROME_IDLE_MS)
}

function wakeChrome() {
  if (!immersive.value) return
  chromeVisible.value = true
  scheduleChromeHide()
}

function onChromeFocusIn() {
  focusInChrome.value = true
  chromeVisible.value = true
  clearChromeTimer()
}

function onChromeFocusOut(event: FocusEvent) {
  const next = event.relatedTarget as Node | null
  const stage = stageEl.value
  if (next && stage?.contains(next) && (next as HTMLElement).closest?.('.dm-stage-bar, .dm-stage-dock')) return
  focusInChrome.value = false
  scheduleChromeHide()
}

function onPipPointerDown(event: PointerEvent) {
  if (!immersive.value || event.button !== 0) return
  const el = pipsEl.value
  const stage = stageEl.value
  if (!el || !stage) return
  const rect = el.getBoundingClientRect()
  const stageRect = stage.getBoundingClientRect()
  pipDrag = {
    pointerId: event.pointerId,
    startX: event.clientX,
    startY: event.clientY,
    dx: event.clientX - (rect.left - stageRect.left),
    dy: event.clientY - (rect.top - stageRect.top),
    moved: false,
  }
}

function onPipPointerMove(event: PointerEvent) {
  if (!pipDrag || event.pointerId !== pipDrag.pointerId) return
  const el = pipsEl.value
  const stage = stageEl.value
  if (!el || !stage) return
  if (!pipDrag.moved) {
    if (Math.hypot(event.clientX - pipDrag.startX, event.clientY - pipDrag.startY) < 5) return
    pipDrag.moved = true
    pipDragging.value = true
    el.setPointerCapture?.(event.pointerId)
  }
  const margin = 14
  const maxX = Math.max(margin, stage.clientWidth - el.offsetWidth - margin)
  const maxY = Math.max(margin, stage.clientHeight - el.offsetHeight - margin)
  pipDragPos.value = {
    x: Math.round(Math.max(margin, Math.min(maxX, event.clientX - pipDrag.dx))),
    y: Math.round(Math.max(margin, Math.min(maxY, event.clientY - pipDrag.dy))),
  }
}

function onPipPointerUp(event: PointerEvent) {
  if (!pipDrag || event.pointerId !== pipDrag.pointerId) return
  const moved = pipDrag.moved
  const el = pipsEl.value
  const stage = stageEl.value
  if (moved && el && stage && pipDragPos.value) {
    el.releasePointerCapture?.(event.pointerId)
    const cx = pipDragPos.value.x + el.offsetWidth / 2
    const cy = pipDragPos.value.y + el.offsetHeight / 2
    const right = cx >= stage.clientWidth / 2
    const bottom = cy >= stage.clientHeight / 2
    pipCorner.value = bottom ? (right ? 'br' : 'bl') : right ? 'tr' : 'tl'
    suppressPipClick = true
    setTimeout(() => {
      suppressPipClick = false
    }, 0)
  }
  pipDrag = null
  pipDragging.value = false
  pipDragPos.value = null
}

function currentBrowserFullscreenElement(): Element | null {
  if (typeof document === 'undefined') return null
  const doc = document as FullscreenDocument
  return doc.fullscreenElement ?? doc.webkitFullscreenElement ?? null
}

function tryEnterBrowserFullscreen() {
  if (media.nativeWindowFullscreenSupported) return
  const el = stageEl.value as FullscreenElement | undefined
  if (!el || currentBrowserFullscreenElement() === el) return
  try {
    const req = el.requestFullscreen?.() ?? el.webkitRequestFullscreen?.()
    browserFullscreenOwned = true
    if (req && typeof (req as Promise<void>).catch === 'function') {
      void (req as Promise<void>).catch(() => {
        browserFullscreenOwned = false
      })
    }
  } catch {
    browserFullscreenOwned = false
  }
}

function tryExitBrowserFullscreen() {
  if (typeof document === 'undefined') return
  const doc = document as FullscreenDocument
  const current = currentBrowserFullscreenElement()
  if (!current || (!browserFullscreenOwned && current !== stageEl.value)) {
    browserFullscreenOwned = false
    return
  }
  browserFullscreenOwned = false
  try {
    const res = doc.exitFullscreen?.() ?? doc.webkitExitFullscreen?.()
    if (res && typeof (res as Promise<void>).catch === 'function') {
      void (res as Promise<void>).catch(() => undefined)
    }
  } catch {
    /* 浏览器已退出全屏 */
  }
}

function onToggleFullscreen() {
  const next = !immersive.value
  // 纯网页端必须在同步点击手势内请求浏览器全屏，被策略拒绝时仍保留 Teleport 影院铺满。
  if (next) tryEnterBrowserFullscreen()
  media.toggleStageFullscreen(next)
}

function onBrowserFullscreenChange() {
  const current = currentBrowserFullscreenElement()
  if (!current && browserFullscreenOwned) {
    browserFullscreenOwned = false
    if (immersive.value) media.toggleStageFullscreen(false)
  }
}

// 全屏看屏时 Esc 退出；其他浮层已处理的 Esc 不重复响应。
function onWindowKeydown(event: KeyboardEvent) {
  if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing || !immersive.value) return
  media.toggleStageFullscreen(false)
}

watch(immersive, (isImmersive) => {
  if (isImmersive) {
    chromeVisible.value = true
    scheduleChromeHide()
  } else {
    clearChromeTimer()
    chromeVisible.value = true
    focusInChrome.value = false
    pipDrag = null
    pipDragging.value = false
    pipDragPos.value = null
    tryExitBrowserFullscreen()
  }
  // Teleport 切换挂载父节点时，确保 WebKit/Chromium 中的视频保持播放不中断。
  void nextTick(() => {
    const videos = stageEl.value?.querySelectorAll('video')
    videos?.forEach((video) => {
      if (video.srcObject && video.paused) {
        void video.play?.().catch(() => undefined)
      }
    })
  })
})

watch(chromePinned, (pinned) => {
  if (pinned) {
    chromeVisible.value = true
    clearChromeTimer()
  } else if (immersive.value) {
    scheduleChromeHide()
  }
})

// 纯网页端处于元素级 Fullscreen Top Layer 时打开「边看边聊」，需先静默退出元素全屏
// （保留 stageFullscreen = true 的 Teleport 影院态），否则 Top Layer ::backdrop 会盖死右侧聊天抽屉。
watch(
  () => media.chatDrawerOpen,
  (open) => {
    if (open && immersive.value && browserFullscreenOwned) {
      tryExitBrowserFullscreen()
    }
  },
)

watch(
  () => [main.value?.key, main.value?.stream] as const,
  () => {
    screenVideoHasFrame.value = false
    draftAnnotation.value = null
    annotationPointerId = null
    closeCapturePopover()
    void nextTick(syncScreenVideoFrameState)
  },
)

onMounted(() => {
  window.addEventListener('keydown', onWindowKeydown)
  document.addEventListener('fullscreenchange', onBrowserFullscreenChange)
  document.addEventListener('webkitfullscreenchange', onBrowserFullscreenChange)
  void nextTick(syncScreenVideoFrameState)
})

onBeforeUnmount(() => {
  clearChromeTimer()
  closeCapturePopover()
  media.clearAnnotationVisuals()
  draftAnnotation.value = null
  annotationPointerId = null
  tryExitBrowserFullscreen()
  window.removeEventListener('keydown', onWindowKeydown)
  document.removeEventListener('fullscreenchange', onBrowserFullscreenChange)
  document.removeEventListener('webkitfullscreenchange', onBrowserFullscreenChange)
})
</script>

<template>
  <Teleport to="body" :disabled="!immersive">
    <section
      v-if="show"
      ref="stageEl"
      class="dm-stage dm-ui"
      :class="{
        'is-immersive': immersive,
        'is-drawer-open': immersive && media.chatDrawerOpen,
        'is-chrome-hidden': chromeHidden,
      }"
      data-tauri-drag-region="false"
      aria-label="共享屏幕"
      data-testid="dm-stage"
      @pointermove="wakeChrome"
      @mousemove="wakeChrome"
      @keydown="wakeChrome"
    >
      <header
        class="dm-stage-bar"
        :class="{ 'is-owner-me': owner === 'me' }"
        @focusin="onChromeFocusIn"
        @focusout="onChromeFocusOut"
      >
        <div class="dm-stage-title">
          <span class="dm-live-dot" :class="owner === 'me' ? 'is-screen' : 'is-peer'" aria-hidden="true" />
          <span class="dm-stage-badge" :title="title">{{ title }}</span>
          <DirectMediaLinkStatus tone="dark" align="start" @diag-open-change="diagOpen = $event" />
        </div>
        <div class="dm-stage-tools">
          <div
            v-if="screenFocused && owner === 'me'"
            class="dm-preset-group"
            role="radiogroup"
            aria-label="共享画质模式"
            data-testid="dm-screen-preset"
          >
            <button
              v-for="item in SCREEN_PRESETS"
              :key="item.id"
              type="button"
              role="radio"
              class="dm-ctl on-dark dm-preset-option"
              :class="{ 'is-active': media.screenPreset === item.id }"
              :aria-checked="media.screenPreset === item.id"
              :title="item.title"
              :data-testid="`dm-screen-preset-${item.id}`"
              @click="media.setScreenPreset(item.id)"
            >
              {{ item.label }}
            </button>
          </div>
          <button
            v-if="screenFocused && owner === 'me'"
            type="button"
            class="dm-ctl on-dark dm-perm-toggle"
            :class="{ 'is-enabled': media.allowRemotePointer }"
            :aria-pressed="media.allowRemotePointer"
            title="允许对方在共享画面上使用激光笔与白板批注"
            data-testid="dm-allow-pointer-toggle"
            @click="media.toggleAllowRemotePointer()"
          >
            <span class="dm-perm-dot" aria-hidden="true" />
            <i :class="media.allowRemotePointer ? 'ri-focus-3-line' : 'ri-forbid-2-line'" aria-hidden="true" />
            <span class="dm-tool-label">允许对方标注</span>
          </button>
          <button
            v-if="screenFocused && owner === 'peer'"
            type="button"
            class="dm-ctl on-dark"
            :class="{ 'is-active': media.pointerEnabled }"
            :aria-pressed="media.pointerEnabled"
            title="开启激光笔在共享画面上实时指向与点击波纹标注"
            data-testid="dm-pointer-toggle"
            @click="media.togglePointerEnabled()"
          >
            <i class="ri-focus-3-line" aria-hidden="true" />
            <span class="dm-tool-label">激光笔</span>
          </button>
          <button
            v-if="screenFocused"
            type="button"
            class="dm-ctl on-dark"
            :class="{ 'is-active': media.annotationTool === 'stroke' }"
            :aria-pressed="media.annotationTool === 'stroke'"
            aria-label="画笔批注"
            title="画笔勾画临时批注（5 秒自动淡出）"
            data-testid="dm-annotate-stroke"
            @click="media.toggleAnnotationTool('stroke')"
          >
            <i class="ri-pencil-line" aria-hidden="true" />
            <span class="dm-tool-label">画笔</span>
          </button>
          <button
            v-if="screenFocused"
            type="button"
            class="dm-ctl on-dark"
            :class="{ 'is-active': media.annotationTool === 'rect' }"
            :aria-pressed="media.annotationTool === 'rect'"
            aria-label="矩形框选"
            title="矩形框选重点区域（5 秒自动淡出）"
            data-testid="dm-annotate-rect"
            @click="media.toggleAnnotationTool('rect')"
          >
            <i class="ri-shape-line" aria-hidden="true" />
            <span class="dm-tool-label">框选</span>
          </button>
          <div
            v-if="screenFocused && media.annotationTool !== 'none'"
            class="dm-annotate-colors"
            role="radiogroup"
            aria-label="批注颜色"
            data-testid="dm-annotate-colors"
          >
            <button
              v-for="color in ANNOTATION_COLORS"
              :key="color"
              type="button"
              role="radio"
              class="dm-annotate-swatch"
              :class="[`is-${color}`, { 'is-active': media.annotationColor === color }]"
              :aria-checked="media.annotationColor === color"
              :aria-label="ANNOTATION_COLOR_LABELS[color]"
              :title="ANNOTATION_COLOR_LABELS[color]"
              :data-testid="`dm-annotate-color-${color}`"
              @click="media.setAnnotationColor(color)"
            />
          </div>
          <button
            v-if="screenFocused && owner === 'me'"
            type="button"
            class="dm-ctl on-dark"
            aria-label="清空批注"
            title="立即清空双方画面上的全部临时批注"
            data-testid="dm-annotate-clear"
            @click="media.clearAnnotations(true)"
          >
            <i class="ri-eraser-line" aria-hidden="true" />
            <span class="dm-tool-label">清空批注</span>
          </button>
          <button
            v-if="screenFocused"
            ref="captureButton"
            type="button"
            class="dm-ctl on-dark"
            :class="{ 'is-active': !!captureState }"
            :disabled="!canCaptureFrame || capturingFrame"
            aria-label="截帧"
            :title="canCaptureFrame ? '截取当前共享画面（发私聊或存小记）' : '等待活跃视频帧后可截帧'"
            data-testid="dm-capture-frame"
            @click="onCaptureFrame"
          >
            <i class="ri-camera-line" aria-hidden="true" />
            <span class="dm-tool-label">截帧</span>
          </button>
          <div v-if="screenFocused" class="dm-zoom" role="radiogroup" aria-label="画面缩放">
            <button
              v-for="value in STAGE_ZOOMS"
              :key="value"
              type="button"
              role="radio"
              class="dm-ctl on-dark dm-zoom-option"
              :class="{ 'is-active': media.stageZoom === value }"
              :aria-checked="media.stageZoom === value"
              :data-testid="`dm-zoom-${value}`"
              @click="setZoom(value)"
            >
              {{ value }}%
            </button>
          </div>
          <button
            v-else
            type="button"
            class="dm-ctl on-dark"
            aria-label="当前为摄像头主画面，点击切回共享屏幕"
            title="点击切回共享屏幕"
            data-testid="dm-stage-focus-hint"
            @click="focusTile('screen')"
          >
            <i class="ri-arrow-go-back-line" aria-hidden="true" />
            <span class="dm-tool-label">摄像头主画面 · 点击切回共享屏幕</span>
          </button>
          <button
            type="button"
            class="dm-ctl on-dark"
            :aria-pressed="immersive"
            data-testid="dm-fullscreen"
            @click="onToggleFullscreen"
          >
            <i :class="immersive ? 'ri-fullscreen-exit-line' : 'ri-fullscreen-line'" aria-hidden="true" />
            <span class="dm-tool-label">{{ immersive ? '退出全屏' : '放大全屏' }}</span>
          </button>
          <button
            type="button"
            class="dm-ctl on-dark"
            aria-label="收起为悬浮小窗（可拖动，切换会话仍保持）"
            title="收起为可拖动的悬浮小窗，释出聊天区"
            data-testid="dm-stage-float"
            @click="media.toggleStageFloating(true)"
          >
            <i class="ri-picture-in-picture-2-line" aria-hidden="true" />
            <span class="dm-tool-label">悬浮小窗</span>
          </button>
          <button
            v-if="immersive"
            type="button"
            class="dm-ctl on-dark"
            :aria-pressed="media.chatDrawerOpen"
            data-testid="dm-chat-drawer"
            @click="media.toggleChatDrawer()"
          >
            <i :class="media.chatDrawerOpen ? 'ri-side-bar-fill' : 'ri-chat-3-line'" aria-hidden="true" />
            <span class="dm-tool-label">{{ media.chatDrawerOpen ? '收起聊天' : '边看边聊' }}</span>
          </button>
          <button
            v-if="owner === 'me'"
            type="button"
            class="dm-ctl on-dark is-stop"
            data-testid="dm-stop-screen"
            @click="media.stopScreenShare()"
          >
            <i class="ri-stop-circle-line" aria-hidden="true" />停止共享
          </button>
          <button
            v-else
            type="button"
            class="dm-ctl on-dark is-stop"
            title="挂断并退出观看"
            data-testid="dm-stage-hangup"
            @click="media.stopAll('user')"
          >
            <i class="ri-phone-fill" aria-hidden="true" />退出观看
          </button>
        </div>
      </header>

      <div
        v-if="media.notice"
        class="dm-stage-notice"
        :class="`is-${media.notice.tone}`"
        role="alert"
        data-testid="dm-stage-notice"
      >
        <i :class="noticeIcon" aria-hidden="true" />
        <span class="dm-stage-notice-text">{{ media.notice.text }}</span>
        <button
          v-if="media.notice.action === 'open-settings'"
          type="button"
          class="dm-ctl"
          @click="media.runNoticeAction()"
        >
          打开系统设置
        </button>
        <button type="button" class="dm-ctl is-icon" aria-label="关闭提示" title="关闭提示" @click="media.clearNotice()">
          <i class="ri-close-line" aria-hidden="true" />
        </button>
      </div>

      <div class="dm-stage-body" :class="{ 'has-pips': thumbs.length > 0 }">
        <div class="dm-stage-main">
          <div
            ref="viewport"
            class="dm-stage-viewport"
            :class="{
              'is-pannable': zoomed && !pointerInteractive && !annotationInteractive,
              'is-dragging': dragging,
              'is-swappable': !screenFocused,
              'is-pointer-active': pointerInteractive || annotationInteractive,
            }"
            tabindex="0"
            :role="screenFocused ? undefined : 'button'"
            :aria-label="viewportLabel"
            :title="screenFocused ? undefined : '点击切回共享屏幕'"
            :data-focus="media.stageFocus"
            data-testid="dm-stage-main"
            @pointerdown="onPointerDown"
            @pointermove="onPointerMove"
            @pointerup="onPointerUp"
            @pointercancel="onPointerUp"
            @pointerleave="onPointerLeave"
            @keydown="onKeydown"
            @click="onViewportClick"
          >
            <DirectMediaVideo
              v-if="main"
              :key="main.key"
              :stream="main.stream"
              :label="main.label"
              :fit="main.fit"
              :mirrored="main.mirrored"
              :show-mic="main.showMic"
              :mic-on="main.micOn"
              :speaking="main.speaking"
              :zoom="screenFocused ? media.stageZoom : 100"
              :pan="screenFocused ? media.stagePan : { x: 0, y: 0 }"
              :initial="main.key === 'screen' ? (owner === 'me' ? '我' : peerInitial) : main.initial"
              :placeholder="main.placeholder"
              @frame="onMainVideoFrame"
            />
            <DirectMediaPointerLayer
              v-if="showPointerOverlay"
              :dot="media.remotePointerDot"
              :pulses="media.pointerPulses"
            />
            <DirectMediaAnnotationLayer
              v-if="showAnnotationOverlay"
              :items="media.annotations"
              :draft="draftAnnotation"
            />
            <span
              v-if="screenFocused && owner === 'me'"
              class="dm-stage-chip"
              :class="{ 'is-live': media.localScreenReady }"
              data-testid="dm-local-preview-chip"
            >
              <span class="dm-stage-chip-dot" aria-hidden="true" />
              {{ media.localScreenReady ? '本地预览 · 实时' : '正在获取屏幕画面…' }}
            </span>
            <span v-if="!screenFocused" class="dm-stage-swap-tip" aria-hidden="true">
              <i class="ri-arrow-go-back-line" />点击切回共享屏幕
            </span>
          </div>
        </div>
        <div
          v-if="thumbs.length"
          ref="pipsEl"
          class="dm-stage-pips"
          :class="[`is-corner-${pipCorner}`, { 'is-pip-dragging': pipDragging }]"
          :style="pipInlineStyle"
          aria-label="可互换的画面"
          data-testid="dm-stage-pips"
          @pointerdown="onPipPointerDown"
          @pointermove="onPipPointerMove"
          @pointerup="onPipPointerUp"
          @pointercancel="onPipPointerUp"
        >
          <button
            v-for="tile in thumbs"
            :key="tile.key"
            type="button"
            class="dm-stage-pip"
            :class="`is-${tile.key}`"
            :aria-label="tile.action"
            :title="tile.action"
            :data-testid="`dm-stage-tile-${tile.key}`"
            @click="focusTile(tile.key)"
          >
            <DirectMediaVideo
              :stream="tile.stream"
              :label="tile.label"
              :initial="tile.initial"
              :fit="tile.fit"
              :mirrored="tile.mirrored"
              :show-mic="tile.showMic"
              :speaking="tile.speaking"
              :mic-on="tile.micOn"
              compact
            />
            <span class="dm-stage-pip-tip" aria-hidden="true">
              <i :class="tile.key === 'screen' ? 'ri-arrow-go-back-line' : 'ri-fullscreen-line'" />
              {{ tile.key === 'screen' ? '切回共享屏幕' : '切为主画面' }}
            </span>
          </button>
        </div>
      </div>

      <footer class="dm-stage-dock" @focusin="onChromeFocusIn" @focusout="onChromeFocusOut">
        <div class="dm-stage-dock-side">
          <button
            type="button"
            class="dm-ctl on-dark"
            :class="{ 'is-active': media.micOn }"
            :aria-pressed="media.micOn"
            :title="media.micOn ? '点击静音' : '默认静音，点击开麦'"
            data-testid="dm-stage-mic"
            @click="media.toggleMicrophone()"
          >
            <i :class="media.micOn ? 'ri-mic-line' : 'ri-mic-off-line'" aria-hidden="true" />
            <span class="dm-tool-label">{{ media.micOn ? '静音' : '开麦' }}</span>
          </button>
          <button
            type="button"
            class="dm-ctl on-dark"
            :aria-pressed="media.cameraOn"
            :disabled="media.busy === 'camera'"
            data-testid="dm-stage-camera"
            @click="toggleCamera"
          >
            <i :class="media.cameraOn ? 'ri-video-off-line' : 'ri-video-on-line'" aria-hidden="true" />
            <span class="dm-tool-label">{{ media.cameraOn ? '关闭摄像头' : '开启摄像头' }}</span>
          </button>
          <button
            ref="deviceButton"
            type="button"
            class="dm-ctl on-dark is-icon"
            :class="{ 'is-active': media.devicePanelOpen }"
            :aria-expanded="media.devicePanelOpen"
            aria-haspopup="dialog"
            aria-label="切换摄像头、麦克风与扬声器"
            title="切换设备"
            @click="media.setDevicePanel(!media.devicePanelOpen)"
          >
            <i class="ri-equalizer-2-line" aria-hidden="true" />
          </button>
        </div>
        <DirectMediaReactionBar tone="dark" />
        <div class="dm-stage-dock-side is-end">
          <span v-if="media.mutedSpeechHint" class="dm-stage-hint is-warning" role="status" data-testid="dm-stage-muted-hint">
            <i class="ri-mic-off-line" aria-hidden="true" />
            <span>你当前处于静音状态 · 点击开麦</span>
            <button type="button" class="dm-ctl" @click="media.toggleMicrophone()">开麦</button>
            <button type="button" class="dm-ctl is-icon" aria-label="忽略提醒" title="忽略" @click="media.dismissMutedHint()">
              <i class="ri-close-line" aria-hidden="true" />
            </button>
          </span>
          <span v-else-if="zoomed" class="dm-stage-hint">拖动画面查看细节</span>
        </div>
      </footer>
      <DirectMediaReactionLayer :reactions="media.reactions" />
      <DirectMediaDevicePopover
        v-if="media.devicePanelOpen && deviceButton"
        :anchor="deviceButton"
        @close="media.setDevicePanel(false)"
      />
      <DirectMediaFrameCapturePopover
        v-if="captureState && captureButton"
        :anchor="captureButton"
        :room-id="roomId"
        :peer-name="peerName"
        :preview-url="captureState.previewUrl"
        :blob="captureState.blob"
        :file-name="captureState.fileName"
        :captured-at="captureState.capturedAt"
        @close="closeCapturePopover"
      />
    </section>
  </Teleport>
</template>

<style scoped>
.dm-stage {
  position: relative;
  z-index: 3;
  display: flex;
  flex: none;
  flex-direction: column;
  gap: 8px;
  padding: 10px 14px;
  border-bottom: 1px solid var(--wao-dm-stage-line);
  background: var(--wao-dm-stage-bg);
  color: var(--wao-dm-stage-text);
  container: dm-stage / inline-size;
}

.dm-stage.is-immersive {
  --dm-drawer-width: min(360px, 40vw);
  position: fixed;
  inset: 0;
  z-index: 3200;
  width: 100vw;
  height: 100dvh;
  gap: 0;
  padding: 0;
  border-bottom: 0;
  background: var(--wao-dm-immersive-bg);
}

.dm-stage.is-immersive.is-drawer-open {
  right: var(--dm-drawer-width);
  width: calc(100vw - var(--dm-drawer-width));
  border-right: 1px solid var(--wao-line);
  box-shadow: var(--wao-dm-drawer-shadow);
}

.dm-stage-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.dm-stage-title {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  flex: 1 1 220px;
}

.dm-live-dot.is-peer {
  background: var(--wao-dm-stage-text-2);
  color: var(--wao-dm-stage-text-2);
}

.dm-live-dot.is-peer::after {
  display: none;
}

.dm-stage-badge {
  flex: 0 1 auto;
  max-width: clamp(180px, 38cqi, 360px);
  overflow: hidden;
  min-width: 0;
  color: var(--wao-dm-stage-text);
  font-size: var(--wao-font-help);
  font-weight: 600;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.dm-stage-bar.is-owner-me .dm-stage-badge {
  max-width: clamp(220px, 52cqi, 460px);
}

.dm-ui button.dm-ctl.on-dark.dm-perm-toggle.is-enabled[type='button'],
.dm-ui button.dm-ctl.on-dark.dm-perm-toggle.is-enabled[type='button']:not(:disabled):hover {
  border-color: color-mix(in srgb, var(--wao-primary) 64%, var(--wao-dm-stage-control-line));
  background: color-mix(in srgb, var(--wao-primary) 22%, transparent);
  color: var(--wao-dm-stage-text);
}

.dm-perm-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  flex: none;
  background: var(--wao-dm-stage-text-2);
  opacity: 0.55;
}

.dm-perm-toggle.is-enabled .dm-perm-dot {
  background: var(--wao-dm-live-camera);
  opacity: 1;
}

.dm-stage-title :deep(.dm-link:not(.is-nat-failed):not(.is-failed):not(.is-disconnected)) {
  flex: none;
}

.dm-stage-wait,
.dm-stage-hint {
  color: var(--wao-dm-stage-text-2);
  font-size: var(--wao-font-caption);
  white-space: nowrap;
}

.dm-stage-hint {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.dm-stage-hint.is-warning {
  gap: 6px;
  padding: 2px 4px 2px 10px;
  border: 1px solid var(--wao-warning-line);
  border-radius: var(--wao-radius-pill);
  background: var(--wao-warning-bg);
  color: var(--wao-warning-strong);
}

.dm-stage-notice {
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 36px;
  padding: 4px 12px;
  border: 1px solid var(--wao-warning-line);
  border-radius: var(--wao-radius-control);
  background: var(--wao-warning-bg);
  color: var(--wao-warning-strong);
  font-size: var(--wao-font-help);
}

.dm-stage-notice.is-error {
  border-color: var(--wao-danger-line);
  background: var(--wao-danger-bg);
  color: var(--wao-danger-strong);
}

.dm-stage-notice.is-info {
  border-color: var(--wao-primary-line);
  background: var(--wao-primary-soft);
  color: var(--wao-primary-text);
}

.dm-stage-notice-text {
  flex: 1;
  min-width: 0;
}

.dm-stage-tools {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: flex-end;
  gap: 6px;
}

.dm-zoom,
.dm-preset-group,
.dm-annotate-colors {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 2px;
  border: 1px solid var(--wao-dm-stage-control-line);
  border-radius: var(--wao-radius-control);
  background: var(--wao-dm-stage-control-bg);
}

.dm-annotate-colors {
  gap: 5px;
  padding: 3px 6px;
}

.dm-ui .dm-annotate-colors > button.dm-annotate-swatch[type='button'] {
  width: 14px;
  height: 14px;
  min-width: 14px;
  min-height: 14px;
  padding: 0;
  border: 2px solid transparent;
  border-radius: 50%;
  cursor: pointer;
  transition: transform 0.14s ease, border-color 0.14s ease;
}

.dm-ui .dm-annotate-colors > button.dm-annotate-swatch.is-amber[type='button'] {
  background: var(--wao-warning);
}

.dm-ui .dm-annotate-colors > button.dm-annotate-swatch.is-coral[type='button'] {
  background: var(--wao-danger);
}

.dm-ui .dm-annotate-colors > button.dm-annotate-swatch.is-indigo[type='button'] {
  background: var(--wao-primary);
}

.dm-ui .dm-annotate-colors > button.dm-annotate-swatch.is-active[type='button'] {
  border-color: var(--wao-dm-stage-text);
  transform: scale(1.12);
}

.dm-ui .dm-annotate-colors > button.dm-annotate-swatch[type='button']:focus-visible {
  outline: 2px solid var(--wao-dm-stage-text);
  outline-offset: 2px;
}

.dm-ui .dm-zoom > button.dm-zoom-option[type='button'],
.dm-ui .dm-preset-group > button.dm-preset-option[type='button'] {
  min-height: 22px;
  padding: 0 8px;
  border-color: transparent;
  border-radius: var(--wao-radius-control-inner);
  background: transparent;
  font-variant-numeric: tabular-nums;
}

.dm-ui .dm-zoom > button.dm-zoom-option[type='button']:not(:disabled):hover,
.dm-ui .dm-preset-group > button.dm-preset-option[type='button']:not(:disabled):hover {
  border-color: transparent;
}

.dm-ui .dm-zoom > button.dm-zoom-option.is-active[type='button'],
.dm-ui .dm-zoom > button.dm-zoom-option.is-active[type='button']:not(:disabled):hover,
.dm-ui .dm-preset-group > button.dm-preset-option.is-active[type='button'],
.dm-ui .dm-preset-group > button.dm-preset-option.is-active[type='button']:not(:disabled):hover {
  border-color: var(--wao-dm-stage-segment-active-line);
  background: var(--wao-dm-stage-segment-active-bg);
  color: var(--wao-dm-stage-segment-active-text);
  font-weight: 600;
}

.dm-stage-body {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 10px;
  min-height: 0;
}

.dm-stage-body.has-pips {
  grid-template-columns: minmax(0, 1fr) 168px;
}

.dm-stage-main {
  display: flex;
  justify-content: center;
  min-width: 0;
  min-height: 0;
}

.dm-stage-viewport {
  position: relative;
  overflow: hidden;
  width: min(100%, calc(42vh * 16 / 9));
  aspect-ratio: 16 / 9;
  border-radius: var(--wao-radius-card);
  background: var(--wao-dm-stage-surface);
  box-shadow: var(--wao-dm-stage-shadow);
  touch-action: none;
}

.dm-stage-viewport:focus-visible {
  outline: 2px solid var(--wao-dm-stage-text);
  outline-offset: 2px;
}

.dm-stage-viewport.is-pannable {
  cursor: grab;
}

.dm-stage-viewport.is-dragging {
  cursor: grabbing;
}

.dm-stage-viewport.is-pointer-active {
  cursor: crosshair;
}

.dm-stage-viewport :deep(.dm-video) {
  border-color: var(--wao-dm-stage-line);
  box-shadow: none;
}

.dm-stage-viewport :deep(.dm-video-media) {
  transition: transform 0.16s ease;
}

.dm-stage-viewport.is-dragging :deep(.dm-video-media) {
  transition: none;
}

.dm-stage-pips {
  display: flex;
  flex-direction: column;
  justify-content: center;
  gap: 8px;
}

.dm-stage-pip {
  position: relative;
  width: 168px;
  height: 94px;
}

.dm-ui .dm-stage-pips > button.dm-stage-pip[type='button'] {
  flex: none;
  padding: 0;
  border: 0;
  border-radius: var(--wao-radius-card);
  background: transparent;
  cursor: pointer;
}

.dm-ui .dm-stage-pips > button.dm-stage-pip[type='button']:focus-visible {
  outline: 2px solid var(--wao-dm-stage-text);
  outline-offset: 2px;
}

.dm-stage-pip:hover :deep(.dm-video),
.dm-stage-pip:focus-visible :deep(.dm-video) {
  border-color: var(--wao-dm-stage-text-2);
}

.dm-stage-pip-tip,
.dm-stage-swap-tip {
  position: absolute;
  top: 6px;
  right: 6px;
  z-index: 3;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 8px;
  border-radius: var(--wao-radius-pill);
  background: var(--wao-dm-label-bg);
  color: var(--wao-dm-label-text);
  font-size: var(--wao-font-caption);
  line-height: 1.5;
  white-space: nowrap;
  pointer-events: none;
  opacity: 0;
  transition: opacity 0.16s ease;
}

.dm-stage-pip:hover .dm-stage-pip-tip,
.dm-stage-pip:focus-visible .dm-stage-pip-tip,
.dm-stage-viewport.is-swappable:hover .dm-stage-swap-tip,
.dm-stage-viewport.is-swappable:focus-visible .dm-stage-swap-tip {
  opacity: 1;
}

.dm-stage-viewport.is-swappable {
  cursor: pointer;
}

.dm-stage-chip {
  position: absolute;
  top: 8px;
  left: 8px;
  z-index: 3;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 2px 10px;
  border-radius: var(--wao-radius-pill);
  background: var(--wao-dm-label-bg);
  color: var(--wao-dm-label-text);
  font-size: var(--wao-font-caption);
  line-height: 1.5;
  pointer-events: none;
}

.dm-stage-chip-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--wao-dm-stage-text-2);
}

.dm-stage-chip.is-live .dm-stage-chip-dot {
  background: var(--wao-dm-live-screen);
}

.dm-stage-dock {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr);
  align-items: center;
  gap: 10px;
  padding: 6px 8px;
  border: 1px solid var(--wao-dm-stage-line);
  border-radius: var(--wao-radius-control);
  background: var(--wao-dm-stage-surface);
}

.dm-stage-dock-side {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.dm-stage-dock-side.is-end {
  justify-content: flex-end;
}

/* 全屏看屏：纯黑 100% 铺满视口，顶底工具条悬浮叠加自动隐藏，摄像头改为可拖拽角标。 */
.dm-stage.is-immersive .dm-stage-bar {
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
  z-index: 6;
  padding: 14px 18px 28px;
  background: var(--wao-dm-immersive-bar-scrim);
  transition: opacity 0.22s ease;
}

.dm-stage.is-immersive .dm-stage-notice {
  position: absolute;
  top: 56px;
  left: 18px;
  right: 18px;
  z-index: 7;
}

.dm-stage.is-immersive .dm-stage-dock {
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  z-index: 6;
  padding: 24px 18px 14px;
  border: 0;
  border-radius: 0;
  background: var(--wao-dm-immersive-dock-scrim);
  transition: opacity 0.22s ease;
}

.dm-stage.is-immersive.is-chrome-hidden .dm-stage-bar,
.dm-stage.is-immersive.is-chrome-hidden .dm-stage-dock {
  opacity: 0;
  pointer-events: none;
}

.dm-stage.is-immersive .dm-stage-body {
  position: relative;
  flex: 1;
  width: 100%;
  height: 100%;
  gap: 0;
}

.dm-stage.is-immersive .dm-stage-body.has-pips {
  grid-template-columns: minmax(0, 1fr);
}

.dm-stage.is-immersive .dm-stage-main {
  align-items: center;
  width: 100%;
  height: 100%;
}

.dm-stage.is-immersive .dm-stage-viewport {
  width: 100%;
  height: 100%;
  aspect-ratio: auto;
  border-radius: 0;
  background: var(--wao-dm-immersive-bg);
  box-shadow: none;
}

.dm-stage.is-immersive .dm-stage-viewport :deep(.dm-video) {
  border: 0;
  border-radius: 0;
  background: var(--wao-dm-immersive-bg);
}

.dm-stage.is-immersive .dm-stage-viewport :deep(.dm-video.is-contain .dm-video-media) {
  background: var(--wao-dm-immersive-bg);
}

.dm-stage.is-immersive .dm-stage-pips {
  position: absolute;
  z-index: 5;
  flex-direction: column;
  gap: 8px;
  cursor: grab;
  touch-action: none;
  user-select: none;
}

.dm-stage.is-immersive .dm-stage-pips.is-pip-dragging {
  cursor: grabbing;
}

.dm-stage.is-immersive .dm-stage-pips.is-corner-br {
  right: 18px;
  bottom: 72px;
}

.dm-stage.is-immersive .dm-stage-pips.is-corner-bl {
  left: 18px;
  bottom: 72px;
}

.dm-stage.is-immersive .dm-stage-pips.is-corner-tr {
  top: 64px;
  right: 18px;
}

.dm-stage.is-immersive .dm-stage-pips.is-corner-tl {
  top: 64px;
  left: 18px;
}

.dm-stage.is-immersive.is-chrome-hidden .dm-stage-pips.is-corner-br,
.dm-stage.is-immersive.is-chrome-hidden .dm-stage-pips.is-corner-bl {
  bottom: 18px;
}

.dm-stage.is-immersive.is-chrome-hidden .dm-stage-pips.is-corner-tr,
.dm-stage.is-immersive.is-chrome-hidden .dm-stage-pips.is-corner-tl {
  top: 18px;
}

.dm-stage.is-immersive .dm-stage-pip {
  width: 180px;
  height: 101px;
  box-shadow: var(--wao-dm-immersive-pip-shadow);
}

.dm-stage.is-immersive .dm-stage-chip {
  top: 56px;
  left: 18px;
}

.dm-stage.is-immersive.is-chrome-hidden .dm-stage-chip {
  top: 16px;
}

@container dm-stage (max-width: 820px) {
  .dm-tool-label {
    display: none;
  }
}

@container dm-stage (max-width: 680px) {
  .dm-stage-body.has-pips {
    grid-template-columns: minmax(0, 1fr);
  }
  .dm-stage-pips {
    position: absolute;
    right: 22px;
    bottom: 64px;
    z-index: 4;
    flex-direction: row;
  }
  .dm-stage-pip {
    width: 112px;
    height: 63px;
  }
  .dm-stage-dock {
    grid-template-columns: auto auto;
    justify-content: space-between;
  }
  .dm-stage-dock-side.is-end {
    display: none;
  }
}

@media (prefers-reduced-motion: reduce) {
  .dm-stage-viewport :deep(.dm-video-media),
  .dm-stage-pip-tip,
  .dm-stage-swap-tip,
  .dm-stage.is-immersive .dm-stage-bar,
  .dm-stage.is-immersive .dm-stage-dock,
  .dm-ui .dm-annotate-colors > button.dm-annotate-swatch[type='button'] {
    transition: none;
  }
  .dm-ui .dm-annotate-colors > button.dm-annotate-swatch.is-active[type='button'] {
    transform: none;
  }
}
</style>
