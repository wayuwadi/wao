<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type { IntroTheme } from '@/data/introLanding'

const props = defineProps<{
  progress: number
  scrollSpeed: number
  reducedMotion: boolean
  theme: IntroTheme
}>()

const canvasRef = ref<HTMLCanvasElement | null>(null)
const haloRef = ref<HTMLDivElement | null>(null)
const haloVisible = ref(false)
const haloHot = ref(false)

interface StarParticle {
  x: number
  y: number
  z: number
  r: number
}

const STAR_COUNT = 54
const stars: StarParticle[] = Array.from({ length: STAR_COUNT }, (_, idx) => {
  // Deterministic Halton-like distribution so first paint looks evenly composed
  const seedA = Math.sin((idx + 1) * 12.9898) * 43758.5453
  const seedB = Math.sin((idx + 1) * 78.233) * 24634.6345
  const seedC = Math.sin((idx + 1) * 39.425) * 19283.1234
  const frac = (n: number) => n - Math.floor(n)
  return {
    x: frac(seedA),
    y: frac(seedB),
    z: 0.32 + frac(seedC) * 0.85,
    r: 0.7 + frac(seedA + seedB) * 1.25,
  }
})

let rafId = 0
let speedDecay = 0
let mx = -360
let my = -360
let hx = -360
let hy = -360
let isFinePointer = true

function readCanvasTokens(): { accentRgb: string; alphaScale: number } {
  const host = canvasRef.value?.closest('.intro-page') ?? document.documentElement
  const styles = getComputedStyle(host)
  const accentRgb = styles.getPropertyValue('--wao-intro-canvas-accent-rgb').trim() || '91, 157, 255'
  const alphaRaw = parseFloat(styles.getPropertyValue('--wao-intro-canvas-star-alpha').trim())
  return {
    accentRgb,
    alphaScale: Number.isFinite(alphaRaw) ? alphaRaw : 0.4,
  }
}

function resizeCanvas() {
  const canvas = canvasRef.value
  if (!canvas) return
  const ctx = canvas.getContext('2d')
  if (!ctx) return
  const dpr = Math.min(window.devicePixelRatio || 1, 2)
  const w = window.innerWidth
  const h = window.innerHeight
  canvas.width = Math.floor(w * dpr)
  canvas.height = Math.floor(h * dpr)
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  if (props.reducedMotion) {
    drawStars(ctx, w, h, false)
  }
}

function drawStars(ctx: CanvasRenderingContext2D, w: number, h: number, animate: boolean) {
  ctx.clearRect(0, 0, w, h)
  const { accentRgb, alphaScale } = readCanvasTokens()
  speedDecay = Math.max(speedDecay * 0.9, props.scrollSpeed)
  speedDecay *= 0.92

  for (let i = 0; i < stars.length; i++) {
    const s = stars[i]!
    if (animate) {
      s.y -= (0.00016 + speedDecay * 0.000075) * s.z
      if (s.y < -0.02) {
        s.y = 1.02
        s.x = (s.x + 0.371) % 1
      }
    }
    const px = s.x * w
    const py = s.y * h
    const alpha = Math.min(0.65, (0.28 + s.z * 0.52) * alphaScale)
    ctx.beginPath()
    ctx.arc(px, py, s.r, 0, Math.PI * 2)
    ctx.fillStyle = `rgba(${accentRgb}, ${alpha.toFixed(3)})`
    ctx.fill()
  }
}

function renderOnceStatic() {
  const canvas = canvasRef.value
  if (!canvas) return
  const ctx = canvas.getContext('2d')
  if (!ctx) return
  drawStars(ctx, window.innerWidth, window.innerHeight, false)
}

function stopLoop() {
  if (rafId) {
    cancelAnimationFrame(rafId)
    rafId = 0
  }
}

function tick() {
  rafId = 0
  if (document.hidden || props.reducedMotion) return
  const canvas = canvasRef.value
  if (canvas) {
    const ctx = canvas.getContext('2d')
    if (ctx) {
      drawStars(ctx, window.innerWidth, window.innerHeight, true)
    }
  }
  if (haloRef.value && haloVisible.value && isFinePointer && window.innerWidth >= 1024) {
    hx += (mx - hx) * 0.14
    hy += (my - hy) * 0.14
    haloRef.value.style.transform = `translate3d(${hx}px, ${hy}px, 0)`
  }
  rafId = requestAnimationFrame(tick)
}

function startLoopIfAllowed() {
  stopLoop()
  if (props.reducedMotion) {
    renderOnceStatic()
    return
  }
  if (!document.hidden) {
    rafId = requestAnimationFrame(tick)
  }
}

function onVisibilityChange() {
  if (document.hidden) {
    stopLoop()
  } else {
    startLoopIfAllowed()
  }
}

function onPointerMove(e: PointerEvent) {
  if (props.reducedMotion || !isFinePointer || window.innerWidth < 1024) {
    haloVisible.value = false
    return
  }
  if (e.pointerType && e.pointerType !== 'mouse' && e.pointerType !== 'pen') {
    haloVisible.value = false
    return
  }
  mx = e.clientX
  my = e.clientY
  if (!haloVisible.value) {
    hx = mx
    hy = my
    haloVisible.value = true
  }
  const target = e.target as Element | null
  haloHot.value = Boolean(
    target?.closest?.(
      'button, a, summary, .hub-core, .showcase-tab-pill, .todo-row, .flow-item',
    ),
  )
}

function onPointerLeave() {
  haloVisible.value = false
  haloHot.value = false
}

watch(
  () => props.reducedMotion,
  (isReduced) => {
    if (isReduced) {
      haloVisible.value = false
      stopLoop()
      renderOnceStatic()
    } else {
      startLoopIfAllowed()
    }
  },
)

watch(
  () => props.theme,
  () => {
    if (props.reducedMotion) {
      requestAnimationFrame(renderOnceStatic)
    }
  },
)

onMounted(() => {
  if (typeof window.matchMedia === 'function') {
    const coarse = window.matchMedia('(pointer: coarse)')
    const fine = window.matchMedia('(pointer: fine)')
    isFinePointer = fine.matches || !coarse.matches
  }
  resizeCanvas()
  window.addEventListener('resize', resizeCanvas, { passive: true })
  window.addEventListener('pointermove', onPointerMove, { passive: true })
  document.documentElement.addEventListener('pointerleave', onPointerLeave, { passive: true })
  document.addEventListener('visibilitychange', onVisibilityChange)
  startLoopIfAllowed()
})

onBeforeUnmount(() => {
  stopLoop()
  window.removeEventListener('resize', resizeCanvas)
  window.removeEventListener('pointermove', onPointerMove)
  document.documentElement.removeEventListener('pointerleave', onPointerLeave)
  document.removeEventListener('visibilitychange', onVisibilityChange)
})
</script>

<template>
  <div class="ambient-root" aria-hidden="true">
    <div
      class="scroll-beam"
      data-testid="intro-scroll-beam"
      :style="{ transform: `scaleX(${progress})` }"
    />
    <canvas ref="canvasRef" class="starfield-canvas" data-testid="intro-starfield-canvas" />
    <div
      v-if="!reducedMotion"
      ref="haloRef"
      class="cursor-halo"
      :class="{ visible: haloVisible, hot: haloHot }"
      data-testid="intro-cursor-halo"
    />
  </div>
</template>

<style scoped>
.ambient-root {
  pointer-events: none;
}

.scroll-beam {
  position: fixed;
  top: 0;
  left: 0;
  right: 0;
  height: 2px;
  z-index: var(--wao-z-dropdown);
  background: var(--wao-intro-beam-bg);
  box-shadow: var(--wao-intro-beam-shadow);
  transform-origin: left center;
  will-change: transform;
  pointer-events: none;
}

.starfield-canvas {
  position: fixed;
  inset: 0;
  width: 100%;
  height: 100%;
  z-index: 0;
  pointer-events: none;
}

.cursor-halo {
  position: fixed;
  top: 0;
  left: 0;
  width: 340px;
  height: 340px;
  margin: -170px 0 0 -170px;
  border-radius: 50%;
  background: var(--wao-intro-halo-bg);
  pointer-events: none;
  z-index: 1;
  opacity: 0;
  will-change: transform;
  transition:
    opacity 0.35s ease,
    width 0.35s cubic-bezier(0.22, 1, 0.36, 1),
    height 0.35s cubic-bezier(0.22, 1, 0.36, 1),
    margin 0.35s cubic-bezier(0.22, 1, 0.36, 1);
}

.cursor-halo.visible {
  opacity: 1;
}

.cursor-halo.hot {
  width: 420px;
  height: 420px;
  margin: -210px 0 0 -210px;
  background: var(--wao-intro-halo-hot-bg);
}

@media (max-width: 1023px), (pointer: coarse), (prefers-reduced-motion: reduce) {
  .cursor-halo {
    display: none;
  }
}
</style>
