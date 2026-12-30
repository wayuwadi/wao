<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type { IntroTheme } from '@/data/introLanding'
import {
  drawPixelFish,
  drawPixelFrond,
  drawPixelJelly,
  readEcoPalette,
} from '@/components/intro/introEcoCanvas'

const props = withDefaults(
  defineProps<{
    modelValue: boolean
    theme: IntroTheme
    reducedMotion: boolean
    paused?: boolean
    idleTimeoutMs?: number
    guardMs?: number
  }>(),
  {
    paused: false,
    idleTimeoutMs: 60_000,
    guardMs: 450,
  },
)

const emit = defineEmits<{
  'update:modelValue': [active: boolean]
}>()

const layerRef = ref<HTMLDivElement | null>(null)
const canvasRef = ref<HTMLCanvasElement | null>(null)

const DESKTOP_IDLE_MIN_WIDTH = 768
const POINTER_EXIT_THRESHOLD_PX = 6

const SCROLL_KEYS = new Set([
  'ArrowUp',
  'ArrowDown',
  'PageUp',
  'PageDown',
  ' ',
  'Spacebar',
  'Home',
  'End',
])

interface Bubble {
  x: number
  y: number
  v: number
}

interface Swimmer {
  x: number
  y: number
  vx: number
  phase: number
  kind: 'fish' | 'jelly'
}

interface PixelStar {
  x: number
  y: number
  phase: number
}

const frac = (n: number) => n - Math.floor(n)

const bubbles: Bubble[] = Array.from({ length: 32 }, (_, i) => ({
  x: frac(Math.sin((i + 1) * 19.13) * 43758.5453),
  y: frac(Math.sin((i + 1) * 73.91) * 24634.6345),
  v: 0.00018 + frac(Math.sin((i + 1) * 41.7) * 12345.67) * 0.00032,
}))

const swimmers: Swimmer[] = Array.from({ length: 8 }, (_, i) => ({
  x: frac(Math.sin((i + 3) * 29.7) * 31987.12),
  y: 0.18 + (i / 8) * 0.52,
  vx: (i % 2 === 0 ? 1 : -1) * (0.00015 + (i % 3) * 0.00006),
  phase: i * 1.17,
  kind: i % 3 === 0 ? 'jelly' : 'fish',
}))

const pixelStars: PixelStar[] = Array.from({ length: 28 }, (_, i) => ({
  x: frac(Math.sin((i + 5) * 14.37) * 51234.89),
  y: frac(Math.sin((i + 5) * 58.19) * 19483.42) * 0.54,
  phase: i * 0.85,
}))

let idleTimer: ReturnType<typeof setTimeout> | null = null
let rafId = 0
let enteredAt = 0
let savedScrollY = 0
let growth = 0
let lastPtrX = 0
let lastPtrY = 0
let ptrInitialized = false

function isEditableElement(el: Element | null): boolean {
  if (!el) return false
  const tag = el.tagName
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true
  return (el as HTMLElement).isContentEditable === true
}

function hasOpenModal(): boolean {
  if (typeof document === 'undefined') return false
  return Boolean(document.querySelector('[role="dialog"][aria-modal="true"]'))
}

function isFineDesktopPointer(): boolean {
  if (typeof window === 'undefined') return false
  if (window.innerWidth < DESKTOP_IDLE_MIN_WIDTH) return false
  if (typeof window.matchMedia !== 'function') return true
  const coarse = window.matchMedia('(pointer: coarse)')
  if (coarse.matches) return false
  const fine = window.matchMedia('(pointer: fine)')
  return fine.matches || !coarse.matches
}

function canAutoTriggerIdle(): boolean {
  if (typeof document === 'undefined') return false
  if (document.hidden) return false
  if (props.reducedMotion || props.paused) return false
  if (!isFineDesktopPointer()) return false
  if (isEditableElement(document.activeElement)) return false
  if (hasOpenModal()) return false
  return true
}

function clearIdleTimer() {
  if (idleTimer !== null) {
    clearTimeout(idleTimer)
    idleTimer = null
  }
}

function scheduleIdleTimer() {
  clearIdleTimer()
  if (props.modelValue) return
  if (!canAutoTriggerIdle()) return
  idleTimer = setTimeout(() => {
    idleTimer = null
    if (!props.modelValue && canAutoTriggerIdle()) {
      emit('update:modelValue', true)
    }
  }, props.idleTimeoutMs)
}

function stopLoop() {
  if (rafId) {
    cancelAnimationFrame(rafId)
    rafId = 0
  }
}

function drawScene(timeMs: number, animate: boolean) {
  const canvas = canvasRef.value
  if (!canvas) return
  const ctx = canvas.getContext('2d')
  if (!ctx) return

  const w = window.innerWidth
  const h = window.innerHeight
  if (w <= 0 || h <= 0) return

  const dpr = Math.min(window.devicePixelRatio || 1, 2)
  const targetW = Math.floor(w * dpr)
  const targetH = Math.floor(h * dpr)
  if (canvas.width !== targetW || canvas.height !== targetH) {
    canvas.width = targetW
    canvas.height = targetH
  }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0)

  const palette = readEcoPalette(layerRef.value, props.theme)
  const grad = ctx.createLinearGradient(0, 0, 0, h)
  grad.addColorStop(0, palette.bgTop)
  grad.addColorStop(1, palette.bgBot)
  ctx.fillStyle = grad
  ctx.fillRect(0, 0, w, h)

  if (animate) {
    growth = Math.min(1, growth + 0.022)
  } else {
    growth = 1
  }
  const easedGrowth = 1 - Math.pow(1 - growth, 3)

  // Upper pixel starlight
  for (let i = 0; i < pixelStars.length; i++) {
    const s = pixelStars[i]!
    const twinkle = animate ? 0.45 + 0.55 * Math.sin(timeMs * 0.0018 + s.phase) : 0.72
    ctx.save()
    ctx.globalAlpha = twinkle * easedGrowth
    ctx.fillStyle = palette.star
    const sx = Math.round((s.x * w) / 4) * 4
    const sy = Math.round((s.y * h) / 4) * 4
    ctx.fillRect(sx, sy, 4, 4)
    ctx.restore()
  }

  // Full-width growing pixel kelp forest (taller near left/right edges)
  const stepX = 44
  const cols = Math.floor(w / stepX)
  const kelpPalette = [palette.full1, palette.full2, palette.full3]
  for (let i = 0; i <= cols; i++) {
    const bx = i * stepX + (i % 3) * 6
    const edgeBoost = i < 4 || i > cols - 4 ? 1.38 : 0.76
    const targetH = (116 + ((i * 53) % 184)) * edgeBoost * easedGrowth
    drawPixelFrond(
      ctx,
      bx,
      h,
      targetH,
      8,
      i * 0.72,
      animate ? timeMs : 0,
      kelpPalette[i % kelpPalette.length]!,
      0.56,
    )
  }

  // Rising pixel micro-bubbles
  for (let i = 0; i < bubbles.length; i++) {
    const b = bubbles[i]!
    if (animate) {
      b.y -= b.v * 16
      if (b.y < -0.05) {
        b.y = 1.05
        b.x = (b.x + 0.317) % 1
      }
    }
    const px = Math.round((b.x * w) / 6) * 6
    const py = Math.round((b.y * h) / 6) * 6
    ctx.fillStyle = palette.bubble
    ctx.fillRect(px, py, 5, 5)
  }

  // Drifting pixel fish & jellyfish
  for (let i = 0; i < swimmers.length; i++) {
    const sw = swimmers[i]!
    if (animate) {
      sw.x += sw.vx * 16
      if (sw.x > 1.08) sw.x = -0.08
      if (sw.x < -0.08) sw.x = 1.08
    }
    const sx = sw.x * w
    const sy = sw.y * h + Math.sin((animate ? timeMs : 0) * 0.0018 + sw.phase) * 14
    if (sw.kind === 'jelly') {
      drawPixelJelly(ctx, sx, sy, 6, animate ? timeMs : 0, sw.phase, palette.jelly, 0.74 * easedGrowth)
    } else {
      drawPixelFish(ctx, sx, sy, 6, sw.vx > 0, palette.swimmer, 0.76 * easedGrowth)
    }
  }
}

function tick(timeMs: number) {
  rafId = 0
  if (!props.modelValue || document.hidden || props.reducedMotion) return
  drawScene(timeMs, true)
  rafId = requestAnimationFrame(tick)
}

function startLoop() {
  stopLoop()
  if (!props.modelValue || document.hidden) return
  if (props.reducedMotion) {
    drawScene(0, false)
    return
  }
  rafId = requestAnimationFrame(tick)
}

function restoreScrollPosition() {
  if (typeof window === 'undefined') return
  if (window.scrollY !== savedScrollY) {
    window.scrollTo(0, savedScrollY)
  }
}

function tryExitScreensaver() {
  if (!props.modelValue) return
  if (performance.now() - enteredAt < props.guardMs) return
  emit('update:modelValue', false)
  restoreScrollPosition()
  requestAnimationFrame(restoreScrollPosition)
}

function onPointerMove(e: PointerEvent) {
  if (!props.modelValue) {
    lastPtrX = e.clientX
    lastPtrY = e.clientY
    ptrInitialized = true
    scheduleIdleTimer()
    return
  }
  if (!ptrInitialized) {
    lastPtrX = e.clientX
    lastPtrY = e.clientY
    ptrInitialized = true
    return
  }
  const dist = Math.hypot(e.clientX - lastPtrX, e.clientY - lastPtrY)
  if (dist > POINTER_EXIT_THRESHOLD_PX) {
    lastPtrX = e.clientX
    lastPtrY = e.clientY
    tryExitScreensaver()
  }
}

function onPointerDown() {
  if (props.modelValue) {
    tryExitScreensaver()
  } else {
    scheduleIdleTimer()
  }
}

function onTouchStart() {
  if (props.modelValue) {
    tryExitScreensaver()
  } else {
    scheduleIdleTimer()
  }
}

function onWheel(e: WheelEvent) {
  if (props.modelValue) {
    e.preventDefault()
    tryExitScreensaver()
  } else {
    scheduleIdleTimer()
  }
}

function onKeydown(e: KeyboardEvent) {
  if (props.modelValue) {
    if (SCROLL_KEYS.has(e.key)) {
      e.preventDefault()
    }
    tryExitScreensaver()
  } else {
    scheduleIdleTimer()
  }
}

function onScroll() {
  if (props.modelValue) {
    restoreScrollPosition()
  } else {
    scheduleIdleTimer()
  }
}

function onFocusIn(e: FocusEvent) {
  if (isEditableElement(e.target as Element | null)) {
    clearIdleTimer()
  }
}

function onFocusOut() {
  if (!props.modelValue) {
    scheduleIdleTimer()
  }
}

function onVisibilityChange() {
  if (document.hidden) {
    stopLoop()
    clearIdleTimer()
  } else if (props.modelValue) {
    startLoop()
  } else {
    scheduleIdleTimer()
  }
}

function onResize() {
  if (props.modelValue) {
    drawScene(props.reducedMotion ? 0 : performance.now(), !props.reducedMotion)
  } else {
    scheduleIdleTimer()
  }
}

watch(
  () => props.modelValue,
  (active, prev) => {
    if (active && !prev) {
      enteredAt = performance.now()
      savedScrollY = typeof window !== 'undefined' ? window.scrollY : 0
      growth = props.reducedMotion ? 1 : 0.08
      clearIdleTimer()
      startLoop()
    } else if (!active && prev) {
      stopLoop()
      restoreScrollPosition()
      scheduleIdleTimer()
    }
  },
)

watch(
  () => [props.paused, props.reducedMotion],
  () => {
    if (props.reducedMotion) {
      clearIdleTimer()
      if (props.modelValue) {
        stopLoop()
        drawScene(0, false)
      }
      return
    }
    if (props.paused) {
      clearIdleTimer()
    } else if (!props.modelValue) {
      scheduleIdleTimer()
    }
  },
)

watch(
  () => props.theme,
  () => {
    if (props.modelValue) {
      requestAnimationFrame(() =>
        drawScene(props.reducedMotion ? 0 : performance.now(), !props.reducedMotion),
      )
    }
  },
)

onMounted(() => {
  window.addEventListener('pointermove', onPointerMove, { passive: true })
  window.addEventListener('pointerdown', onPointerDown, { passive: true })
  window.addEventListener('touchstart', onTouchStart, { passive: true })
  window.addEventListener('wheel', onWheel, { passive: false })
  window.addEventListener('keydown', onKeydown)
  window.addEventListener('scroll', onScroll, { passive: true })
  window.addEventListener('resize', onResize, { passive: true })
  document.addEventListener('focusin', onFocusIn, true)
  document.addEventListener('focusout', onFocusOut, true)
  document.addEventListener('visibilitychange', onVisibilityChange)
  scheduleIdleTimer()
})

onBeforeUnmount(() => {
  clearIdleTimer()
  stopLoop()
  window.removeEventListener('pointermove', onPointerMove)
  window.removeEventListener('pointerdown', onPointerDown)
  window.removeEventListener('touchstart', onTouchStart)
  window.removeEventListener('wheel', onWheel)
  window.removeEventListener('keydown', onKeydown)
  window.removeEventListener('scroll', onScroll)
  window.removeEventListener('resize', onResize)
  document.removeEventListener('focusin', onFocusIn, true)
  document.removeEventListener('focusout', onFocusOut, true)
  document.removeEventListener('visibilitychange', onVisibilityChange)
})
</script>

<template>
  <div
    ref="layerRef"
    class="screensaver-layer"
    :class="{ active: modelValue }"
    :aria-hidden="!modelValue"
    :data-screensaver-theme="theme"
    data-testid="intro-idle-screensaver"
  >
    <canvas
      ref="canvasRef"
      class="screensaver-canvas"
      data-testid="intro-screensaver-canvas"
    />
    <div class="screensaver-caption wao-mono" data-testid="screensaver-caption">
      移动鼠标或按任意键返回
    </div>
  </div>
</template>

<style scoped>
.screensaver-layer {
  position: fixed;
  inset: 0;
  z-index: var(--wao-z-modal);
  background: var(--wao-intro-eco-bg-top);
  opacity: 0;
  pointer-events: none;
  transition: opacity 0.28s cubic-bezier(0.22, 1, 0.36, 1);
}

.screensaver-layer.active {
  opacity: 1;
  pointer-events: auto;
}

.screensaver-canvas {
  width: 100%;
  height: 100%;
  display: block;
}

.screensaver-caption {
  position: absolute;
  left: 50%;
  bottom: 30px;
  transform: translateX(-50%);
  padding: 7px 18px;
  border-radius: var(--wao-intro-radius-pill);
  background: var(--wao-intro-saver-caption-bg);
  color: var(--wao-intro-saver-caption-fg);
  border: 1px solid var(--wao-intro-saver-caption-border);
  box-shadow: var(--wao-intro-saver-caption-shadow);
  backdrop-filter: blur(10px);
  font-size: var(--wao-intro-text-xs);
  letter-spacing: 0.12em;
  white-space: nowrap;
  pointer-events: none;
}

@media (prefers-reduced-motion: reduce) {
  .screensaver-layer {
    transition: none;
  }
}
</style>
