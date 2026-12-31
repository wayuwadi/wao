<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'

const props = defineProps<{
  active: boolean
  darkSurface?: boolean
  sky?: string
}>()

interface DustParticle {
  x: number
  y: number
  vx: number
  vy: number
  radius: number
  alpha: number
  color: string
}

interface RippleWave {
  x: number
  y: number
  radius: number
  maxRadius: number
  alpha: number
  color: string
}

interface SparkParticle {
  x: number
  y: number
  vx: number
  vy: number
  alpha: number
  size: number
  color: string
}

const stageRef = ref<HTMLElement | null>(null)
const canvasRef = ref<HTMLCanvasElement | null>(null)

const cursorVisible = ref(false)
const cursorX = ref(-120)
const cursorY = ref(-120)
const reducedMotion = ref(false)
const pointerFine = ref(false)
const pageHidden = ref(typeof document !== 'undefined' ? document.hidden : false)
const windowBlurred = ref(false)
const stagePaused = computed(() => pageHidden.value || windowBlurred.value)
const FRAME_INTERVAL_MS = 33
let lastFrameAt = 0

const CANVAS_PALETTE = ['#b8d8ff', '#7ee2b8', '#f4c06f', '#a4b0ff']
const rainSlots = Array.from({ length: 14 }, (_, index) => ({
  left: `${12 + ((index * 6.7) % 82)}%`,
  animationDelay: `${-(index * 0.37).toFixed(2)}s`,
}))
const showWeatherPrecip = computed(() => props.sky === 'rain' || props.sky === 'storm' || props.sky === 'snow')
const isSnow = computed(() => props.sky === 'snow')
const isNightVisual = computed(() => props.active || Boolean(props.darkSurface))

let rafId = 0
let motionMedia: MediaQueryList | undefined
let fineMedia: MediaQueryList | undefined
let resizeObserver: ResizeObserver | undefined
let dust: DustParticle[] = []
const ripples: RippleWave[] = []
const sparks: SparkParticle[] = []
let canvasWidth = 0
let canvasHeight = 0

function seedDust(width: number, height: number) {
  dust = Array.from({ length: 22 }, (_, index) => ({
    x: ((index * 137.5) % 100) * 0.01 * width,
    y: ((index * 213.7) % 100) * 0.01 * height,
    vx: (((index % 5) - 2) * 0.04) || 0.03,
    vy: -0.06 - (index % 4) * 0.02,
    radius: 0.8 + (index % 3) * 0.45,
    alpha: 0.14 + (index % 4) * 0.06,
    color: CANVAS_PALETTE[index % CANVAS_PALETTE.length]!,
  }))
}

function releaseCanvasBackingStore() {
  const canvas = canvasRef.value
  if (canvas) {
    canvas.width = 0
    canvas.height = 0
  }
  canvasWidth = 0
  canvasHeight = 0
}

function resizeCanvas() {
  if (!props.active || reducedMotion.value || stagePaused.value) return
  const stage = stageRef.value
  const canvas = canvasRef.value
  if (!stage || !canvas) return
  const rect = stage.getBoundingClientRect()
  const width = Math.max(0, Math.floor(rect.width))
  const height = Math.max(0, Math.floor(rect.height))
  if (!width || !height) return
  canvasWidth = width
  canvasHeight = height
  const dpr = Math.min(window.devicePixelRatio || 1, 1.5)
  canvas.width = Math.floor(width * dpr)
  canvas.height = Math.floor(height * dpr)
  const ctx = canvas.getContext?.('2d')
  if (ctx) ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  if (!dust.length) seedDust(width, height)
}

function stopLoop() {
  if (rafId) {
    cancelAnimationFrame(rafId)
    rafId = 0
  }
  lastFrameAt = 0
}

function renderFrame(timestamp = 0) {
  rafId = 0
  if (!props.active || reducedMotion.value || stagePaused.value) return
  if (timestamp && lastFrameAt && timestamp - lastFrameAt < FRAME_INTERVAL_MS) {
    rafId = requestAnimationFrame(renderFrame)
    return
  }
  lastFrameAt = timestamp
  const canvas = canvasRef.value
  const ctx = canvas?.getContext?.('2d')
  if (!canvas || !ctx || !canvasWidth || !canvasHeight) return

  ctx.clearRect(0, 0, canvasWidth, canvasHeight)

  for (const star of dust) {
    star.x += star.vx
    star.y += star.vy
    if (star.y < -4) star.y = canvasHeight + 4
    if (star.x < -4) star.x = canvasWidth + 4
    if (star.x > canvasWidth + 4) star.x = -4
    ctx.globalAlpha = star.alpha
    ctx.fillStyle = star.color
    ctx.beginPath()
    ctx.arc(star.x, star.y, star.radius, 0, Math.PI * 2)
    ctx.fill()
  }

  for (let i = ripples.length - 1; i >= 0; i--) {
    const wave = ripples[i]!
    wave.radius += (wave.maxRadius - wave.radius) * 0.08 + 1.2
    wave.alpha *= 0.945
    if (wave.alpha <= 0.015 || wave.radius >= wave.maxRadius) {
      ripples.splice(i, 1)
      continue
    }
    ctx.globalAlpha = wave.alpha
    ctx.strokeStyle = wave.color
    ctx.lineWidth = 1.2
    ctx.beginPath()
    ctx.arc(wave.x, wave.y, wave.radius, 0, Math.PI * 2)
    ctx.stroke()
  }

  for (let i = sparks.length - 1; i >= 0; i--) {
    const spark = sparks[i]!
    spark.x += spark.vx
    spark.y += spark.vy
    spark.vx *= 0.95
    spark.vy *= 0.95
    spark.alpha *= 0.94
    if (spark.alpha <= 0.02) {
      sparks.splice(i, 1)
      continue
    }
    ctx.globalAlpha = spark.alpha
    ctx.fillStyle = spark.color
    ctx.beginPath()
    ctx.arc(spark.x, spark.y, spark.size, 0, Math.PI * 2)
    ctx.fill()
  }

  ctx.globalAlpha = 1
  rafId = requestAnimationFrame(renderFrame)
}

function syncLoop() {
  if (props.active && !reducedMotion.value && !stagePaused.value) {
    resizeCanvas()
    if (!rafId) rafId = requestAnimationFrame(renderFrame)
  } else {
    stopLoop()
    if (!props.active) {
      ripples.length = 0
      sparks.length = 0
    }
    releaseCanvasBackingStore()
  }
}

function burst(clientX: number, clientY: number) {
  if (!props.active || reducedMotion.value || stagePaused.value || !stageRef.value) return
  const rect = stageRef.value.getBoundingClientRect()
  const x = clientX - rect.left
  const y = clientY - rect.top
  if (x < 0 || y < 0 || x > rect.width || y > rect.height) return
  ripples.push({
    x,
    y,
    radius: 8,
    maxRadius: 110,
    alpha: 0.36,
    color: '#b8d8ff',
  })
  for (let i = 0; i < 10; i++) {
    const angle = (Math.PI * 2 * i) / 10 + ((i % 3) - 1) * 0.14
    const speed = 1.2 + (i % 4) * 0.5
    sparks.push({
      x,
      y,
      vx: Math.cos(angle) * speed,
      vy: Math.sin(angle) * speed,
      alpha: 0.62,
      size: 1.2 + (i % 2) * 0.6,
      color: CANVAS_PALETTE[i % CANVAS_PALETTE.length]!,
    })
  }
  syncLoop()
}

function moveCursor(clientX: number, clientY: number) {
  if (!props.active || reducedMotion.value || !pointerFine.value || !stageRef.value) return
  const rect = stageRef.value.getBoundingClientRect()
  cursorX.value = clientX - rect.left - 18
  cursorY.value = clientY - rect.top - 18
  cursorVisible.value = true
}

function leaveCursor() {
  cursorVisible.value = false
}

function onVisibilityChange() {
  pageHidden.value = document.hidden
  if (!document.hidden && typeof document.hasFocus === 'function') {
    windowBlurred.value = !document.hasFocus()
  }
  syncLoop()
}

function onWindowBlur() {
  windowBlurred.value = true
  syncLoop()
}

function onWindowFocus() {
  windowBlurred.value = false
  syncLoop()
}

function onMediaChange() {
  reducedMotion.value = Boolean(motionMedia?.matches)
  pointerFine.value = Boolean(fineMedia?.matches)
  syncLoop()
}

onMounted(() => {
  motionMedia = window.matchMedia?.('(prefers-reduced-motion: reduce)')
  fineMedia = window.matchMedia?.('(pointer: fine)')
  onMediaChange()
  motionMedia?.addEventListener?.('change', onMediaChange)
  fineMedia?.addEventListener?.('change', onMediaChange)
  document.addEventListener('visibilitychange', onVisibilityChange)
  window.addEventListener('blur', onWindowBlur)
  window.addEventListener('focus', onWindowFocus)
  if (typeof ResizeObserver !== 'undefined' && stageRef.value) {
    resizeObserver = new ResizeObserver(() => {
      if (props.active && !reducedMotion.value && !stagePaused.value) resizeCanvas()
    })
    resizeObserver.observe(stageRef.value)
  }
  syncLoop()
})

onBeforeUnmount(() => {
  stopLoop()
  releaseCanvasBackingStore()
  motionMedia?.removeEventListener?.('change', onMediaChange)
  fineMedia?.removeEventListener?.('change', onMediaChange)
  document.removeEventListener('visibilitychange', onVisibilityChange)
  window.removeEventListener('blur', onWindowBlur)
  window.removeEventListener('focus', onWindowFocus)
  resizeObserver?.disconnect()
})

watch(() => props.active, syncLoop)

defineExpose({ burst, moveCursor, leaveCursor })
</script>

<template>
  <div
    ref="stageRef"
    class="wao-time-stage"
    :class="{ 'is-night': isNightVisual, 'is-active': active, 'is-paused': stagePaused }"
    aria-hidden="true"
  >
    <div class="stage-ambient" />
    <div v-if="active" class="wao-time-zenith" />

    <div class="stage-rings-wrap">
      <svg class="stage-rings" viewBox="0 0 420 420">
        <circle cx="210" cy="210" r="196" class="ring ring-outer" />
        <circle cx="210" cy="210" r="154" class="ring ring-mid" />
        <circle cx="210" cy="210" r="112" class="ring ring-inner" />
        <circle cx="210" cy="210" r="70" class="ring ring-core" />
      </svg>
    </div>

    <div v-if="showWeatherPrecip" class="stage-precip" :class="{ snow: isSnow }">
      <i v-for="(slot, idx) in rainSlots" :key="idx" :style="slot" />
    </div>

    <canvas v-if="active" ref="canvasRef" class="wao-time-canvas" />

    <div
      v-if="active && pointerFine && !reducedMotion"
      class="wao-time-cursor-halo"
      :class="{ visible: cursorVisible }"
      :style="{ transform: `translate3d(${cursorX}px, ${cursorY}px, 0)` }"
    />
  </div>
</template>

<style scoped>
.wao-time-stage {
  position: absolute;
  inset: 0;
  z-index: 0;
  pointer-events: none;
  overflow: hidden;
  background: var(--wao-home-day-bg);
  transition: background-color 0.35s ease;
}
.wao-time-stage.is-night {
  background: var(--wao-time-bg);
}
.stage-ambient {
  position: absolute;
  inset: 0;
  background: var(--wao-home-day-radial);
}
.wao-time-stage.is-night .stage-ambient {
  background: var(--wao-time-bg-radial);
}
.wao-time-zenith {
  position: absolute;
  inset: 0;
  background: var(--wao-time-zenith-glow);
  animation: homeStageBreathing 9s ease-in-out infinite;
}
.stage-rings-wrap {
  position: absolute;
  left: 65%;
  top: 52%;
  width: min(460px, 54vw);
  aspect-ratio: 1;
  transform: translate(-50%, -50%);
  opacity: 0.92;
  animation: homeRingsPulse 11s ease-in-out infinite;
}
.stage-rings {
  width: 100%;
  height: 100%;
  display: block;
  overflow: visible;
}
.ring {
  fill: none;
  stroke: var(--wao-home-ring-stroke);
  stroke-width: 1.2;
}
.wao-time-stage.is-night .ring {
  stroke: var(--wao-time-dial-ring);
}
.ring-outer {
  opacity: 0.48;
}
.ring-mid {
  opacity: 0.68;
}
.ring-inner {
  opacity: 0.85;
}
.ring-core {
  opacity: 1;
  stroke-width: 1.5;
}
.stage-precip {
  position: absolute;
  inset: 0;
  overflow: hidden;
  opacity: 0.72;
}
.stage-precip i {
  position: absolute;
  top: -24px;
  width: 1px;
  height: 18px;
  background: var(--wao-home-rain-color);
  transform: rotate(12deg);
  animation: homeRainFall 3.4s linear infinite;
}
.stage-precip.snow i {
  width: 3px;
  height: 3px;
  border-radius: 50%;
  transform: none;
  animation-duration: 7.5s;
}
.wao-time-canvas {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  display: block;
}
.wao-time-cursor-halo {
  position: absolute;
  left: 0;
  top: 0;
  width: 36px;
  height: 36px;
  border-radius: 50%;
  border: 1px solid var(--wao-time-halo-border);
  background: var(--wao-time-halo-bg);
  box-shadow: var(--wao-time-halo-shadow);
  opacity: 0;
  transition: opacity 0.25s ease;
}
.wao-time-cursor-halo.visible {
  opacity: 1;
}
@keyframes homeStageBreathing {
  0%,
  100% {
    opacity: 0.72;
  }
  50% {
    opacity: 1;
  }
}
@keyframes homeRingsPulse {
  0%,
  100% {
    transform: translate(-50%, -50%) scale(0.985);
    opacity: 0.84;
  }
  50% {
    transform: translate(-50%, -50%) scale(1.015);
    opacity: 1;
  }
}
@keyframes homeRainFall {
  to {
    transform: translate(-36px, 105vh) rotate(12deg);
  }
}
@media (max-width: 960px) {
  .stage-rings-wrap {
    left: 50%;
    top: 62%;
    width: min(320px, 76vw);
    opacity: 0.68;
  }
}
.wao-time-stage.is-paused .wao-time-zenith,
.wao-time-stage.is-paused .stage-rings-wrap,
.wao-time-stage.is-paused .stage-precip i,
:global(html.wao-window-blurred) .wao-time-zenith,
:global(html.wao-window-blurred) .stage-rings-wrap,
:global(html.wao-window-blurred) .stage-precip i,
:global(html.wao-window-inactive) .wao-time-zenith,
:global(html.wao-window-inactive) .stage-rings-wrap,
:global(html.wao-window-inactive) .stage-precip i {
  animation-play-state: paused;
}
@media (prefers-reduced-motion: reduce) {
  .wao-time-zenith,
  .stage-rings-wrap,
  .stage-precip i {
    animation: none;
  }
  .wao-time-cursor-halo {
    display: none;
  }
}
</style>
