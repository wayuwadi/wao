<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, useId, watch } from 'vue'

const props = defineProps<{
  active: boolean
  now: Date
}>()

interface TickLine {
  x1: number
  y1: number
  x2: number
  y2: number
  major: boolean
}

interface PrismRay {
  x1: number
  y1: number
  x2: number
  y2: number
  color: string
  opacity: number
}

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

const uid = useId()
const dialGlowId = computed(() => `wao-time-dial-glow-${uid}`)
const stageRef = ref<HTMLElement | null>(null)
const canvasRef = ref<HTMLCanvasElement | null>(null)

const cursorVisible = ref(false)
const cursorX = ref(-120)
const cursorY = ref(-120)
const reducedMotion = ref(false)
const pointerFine = ref(false)
const pageHidden = ref(typeof document !== 'undefined' ? document.hidden : false)

const PRISM_PALETTE = [
  'var(--wao-time-accent-bright)',
  'var(--wao-time-mint)',
  'var(--wao-time-amber)',
  'var(--wao-time-coral)',
  'var(--wao-time-violet)',
]
const CANVAS_PALETTE = ['#b8d8ff', '#7ee2b8', '#f4c06f', '#e88b84', '#c084fc']

const dialTicks: TickLine[] = Array.from({ length: 60 }, (_, index) => {
  const angle = (index * 6 - 90) * (Math.PI / 180)
  const major = index % 5 === 0
  const r1 = major ? 171 : 176
  const r2 = 183
  return {
    x1: 210 + Math.cos(angle) * r1,
    y1: 210 + Math.sin(angle) * r1,
    x2: 210 + Math.cos(angle) * r2,
    y2: 210 + Math.sin(angle) * r2,
    major,
  }
})

const prismRays: PrismRay[] = Array.from({ length: 42 }, (_, index) => {
  const angle = ((index * 360) / 42 - 90) * (Math.PI / 180)
  const inner = 54 + ((index * 7) % 19)
  const length = 14 + ((index * 11) % 34)
  return {
    x1: 210 + Math.cos(angle) * inner,
    y1: 210 + Math.sin(angle) * inner,
    x2: 210 + Math.cos(angle) * (inner + length),
    y2: 210 + Math.sin(angle) * (inner + length),
    color: PRISM_PALETTE[index % PRISM_PALETTE.length]!,
    opacity: 0.35 + ((index * 13) % 5) * 0.11,
  }
})

const secondAngle = computed(() => props.now.getSeconds() * 6)
const minuteAngle = computed(() => props.now.getMinutes() * 6 + props.now.getSeconds() * 0.1)
const hourAngle = computed(
  () => (props.now.getHours() % 12) * 30 + props.now.getMinutes() * 0.5,
)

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
  dust = Array.from({ length: 32 }, (_, index) => ({
    x: ((index * 137.5) % 100) * 0.01 * width,
    y: ((index * 213.7) % 100) * 0.01 * height,
    vx: (((index % 5) - 2) * 0.06) || 0.04,
    vy: -0.08 - (index % 4) * 0.03,
    radius: 0.9 + (index % 3) * 0.55,
    alpha: 0.2 + (index % 4) * 0.09,
    color: CANVAS_PALETTE[index % CANVAS_PALETTE.length]!,
  }))
}

function resizeCanvas() {
  const stage = stageRef.value
  const canvas = canvasRef.value
  if (!stage || !canvas) return
  const rect = stage.getBoundingClientRect()
  const width = Math.max(0, Math.floor(rect.width))
  const height = Math.max(0, Math.floor(rect.height))
  if (!width || !height) return
  canvasWidth = width
  canvasHeight = height
  const dpr = Math.min(window.devicePixelRatio || 1, 2)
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
}

function clearCanvas() {
  const canvas = canvasRef.value
  const ctx = canvas?.getContext?.('2d')
  if (ctx && canvas) {
    ctx.clearRect(0, 0, canvas.width, canvas.height)
  }
}

function renderFrame() {
  rafId = 0
  if (!props.active || reducedMotion.value || pageHidden.value) return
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
    ctx.lineWidth = 1.4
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
  if (props.active && !reducedMotion.value && !pageHidden.value) {
    resizeCanvas()
    if (!rafId) rafId = requestAnimationFrame(renderFrame)
  } else {
    stopLoop()
    if (!props.active) {
      ripples.length = 0
      sparks.length = 0
      clearCanvas()
    }
  }
}

function burst(clientX: number, clientY: number) {
  if (!props.active || reducedMotion.value || pageHidden.value || !stageRef.value) return
  const rect = stageRef.value.getBoundingClientRect()
  const x = clientX - rect.left
  const y = clientY - rect.top
  if (x < 0 || y < 0 || x > rect.width || y > rect.height) return
  ripples.push({
    x,
    y,
    radius: 8,
    maxRadius: 120,
    alpha: 0.42,
    color: '#b8d8ff',
  })
  for (let i = 0; i < 14; i++) {
    const angle = (Math.PI * 2 * i) / 14 + ((i % 3) - 1) * 0.14
    const speed = 1.4 + (i % 4) * 0.65
    sparks.push({
      x,
      y,
      vx: Math.cos(angle) * speed,
      vy: Math.sin(angle) * speed,
      alpha: 0.72,
      size: 1.4 + (i % 2) * 0.7,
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
  if (typeof ResizeObserver !== 'undefined' && stageRef.value) {
    resizeObserver = new ResizeObserver(() => resizeCanvas())
    resizeObserver.observe(stageRef.value)
  }
  syncLoop()
})

onBeforeUnmount(() => {
  stopLoop()
  motionMedia?.removeEventListener?.('change', onMediaChange)
  fineMedia?.removeEventListener?.('change', onMediaChange)
  document.removeEventListener('visibilitychange', onVisibilityChange)
  resizeObserver?.disconnect()
})

watch(() => props.active, syncLoop)

defineExpose({ burst, moveCursor, leaveCursor })
</script>

<template>
  <div v-if="active" ref="stageRef" class="wao-time-stage" aria-hidden="true">
    <div class="wao-time-sky" />
    <div class="wao-time-zenith" />
    <div class="wao-time-grid" />
    <canvas ref="canvasRef" class="wao-time-canvas" />

    <div class="wao-time-dial-wrap">
      <svg class="wao-time-dial" viewBox="0 0 420 420">
        <defs>
          <radialGradient :id="dialGlowId" cx="50%" cy="50%" r="50%">
            <stop offset="0%" class="dial-core-inner" />
            <stop offset="65%" class="dial-core-mid" />
            <stop offset="100%" class="dial-core-edge" />
          </radialGradient>
        </defs>

        <circle cx="210" cy="210" r="196" class="dial-ring-soft" />
        <circle cx="210" cy="210" r="183" class="dial-ring" />
        <circle cx="210" cy="210" r="158" class="dial-orbit" />
        <circle cx="210" cy="210" r="128" class="dial-ring-soft" />
        <circle cx="210" cy="210" r="96" :fill="`url(#${dialGlowId})`" />

        <g class="dial-ticks">
          <line
            v-for="(tick, idx) in dialTicks"
            :key="idx"
            :x1="tick.x1"
            :y1="tick.y1"
            :x2="tick.x2"
            :y2="tick.y2"
            :class="{ major: tick.major }"
          />
        </g>

        <g class="dial-prism-rays">
          <line
            v-for="(ray, idx) in prismRays"
            :key="idx"
            :x1="ray.x1"
            :y1="ray.y1"
            :x2="ray.x2"
            :y2="ray.y2"
            :stroke="ray.color"
            :stroke-opacity="ray.opacity"
          />
        </g>

        <rect x="242" y="196" width="24" height="28" rx="6" class="dial-jewel-cap" />

        <g :transform="`rotate(${hourAngle} 210 210)`">
          <line x1="210" y1="218" x2="210" y2="144" class="dial-hand-hour" />
        </g>
        <g :transform="`rotate(${minuteAngle} 210 210)`">
          <line x1="210" y1="222" x2="210" y2="112" class="dial-hand-minute" />
        </g>
        <g :transform="`rotate(${secondAngle} 210 210)`">
          <line x1="210" y1="230" x2="210" y2="86" class="dial-hand-second" />
        </g>

        <circle cx="210" cy="210" r="18" class="dial-center-halo" />
        <circle cx="210" cy="210" r="5" class="dial-center-pin" />
      </svg>
    </div>

    <div
      v-if="pointerFine && !reducedMotion"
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
  background: var(--wao-time-bg);
}
.wao-time-sky {
  position: absolute;
  inset: 0;
  background: var(--wao-time-bg-radial);
}
.wao-time-zenith {
  position: absolute;
  inset: 0;
  background: var(--wao-time-zenith-glow);
  animation: waoTimeBreathing 9s ease-in-out infinite;
}
.wao-time-grid {
  position: absolute;
  inset: 0;
  background-image:
    linear-gradient(to right, var(--wao-time-grid-line) 1px, transparent 1px),
    linear-gradient(to bottom, var(--wao-time-grid-line) 1px, transparent 1px);
  background-size: 64px 64px;
  mask-image: radial-gradient(ellipse 88% 82% at 54% 45%, currentColor 18%, transparent 88%);
  -webkit-mask-image: radial-gradient(ellipse 88% 82% at 54% 45%, currentColor 18%, transparent 88%);
}
.wao-time-canvas {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  display: block;
}
.wao-time-dial-wrap {
  position: absolute;
  left: 58%;
  top: 48%;
  width: min(440px, 56vw);
  aspect-ratio: 1;
  transform: translate(-50%, -50%);
  opacity: 0.74;
}
.wao-time-dial {
  width: 100%;
  height: 100%;
  display: block;
  overflow: visible;
}
.dial-core-inner {
  stop-color: var(--wao-time-dial-core);
  stop-opacity: 0.85;
}
.dial-core-mid {
  stop-color: var(--wao-time-accent-soft);
  stop-opacity: 0.35;
}
.dial-core-edge {
  stop-color: var(--wao-time-bg);
  stop-opacity: 0;
}
.dial-ring {
  fill: none;
  stroke: var(--wao-time-dial-ring);
  stroke-width: 1;
}
.dial-ring-soft {
  fill: none;
  stroke: var(--wao-time-dial-ring-soft);
  stroke-width: 1;
}
.dial-orbit {
  fill: none;
  stroke: var(--wao-time-accent);
  stroke-opacity: 0.32;
  stroke-width: 1.25;
  stroke-dasharray: 24 14 5 14;
  transform-origin: 210px 210px;
  animation: waoTimeOrbitCW 64s linear infinite;
}
.dial-ticks line {
  stroke: var(--wao-time-text-3);
  stroke-opacity: 0.32;
  stroke-width: 1;
  stroke-linecap: round;
}
.dial-ticks line.major {
  stroke: var(--wao-time-accent-bright);
  stroke-opacity: 0.65;
  stroke-width: 1.5;
}
.dial-prism-rays {
  transform-origin: 210px 210px;
  animation: waoTimeOrbitCCW 96s linear infinite;
}
.dial-prism-rays line {
  stroke-width: 1.6;
  stroke-linecap: round;
}
.dial-jewel-cap {
  fill: var(--wao-time-accent);
  fill-opacity: 0.72;
}
.dial-hand-hour {
  stroke: var(--wao-time-text);
  stroke-opacity: 0.9;
  stroke-width: 5.5;
  stroke-linecap: round;
}
.dial-hand-minute {
  stroke: var(--wao-time-accent-bright);
  stroke-opacity: 0.82;
  stroke-width: 3.4;
  stroke-linecap: round;
}
.dial-hand-second {
  stroke: var(--wao-time-amber);
  stroke-opacity: 0.9;
  stroke-width: 1.4;
  stroke-linecap: round;
}
.dial-center-halo {
  fill: var(--wao-time-dial-core);
  stroke: var(--wao-time-border-strong);
  stroke-width: 1;
}
.dial-center-pin {
  fill: var(--wao-time-accent-bright);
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
  will-change: transform;
}
.wao-time-cursor-halo.visible {
  opacity: 1;
}
@keyframes waoTimeOrbitCW {
  from {
    transform: rotate(0deg);
  }
  to {
    transform: rotate(360deg);
  }
}
@keyframes waoTimeOrbitCCW {
  from {
    transform: rotate(360deg);
  }
  to {
    transform: rotate(0deg);
  }
}
@keyframes waoTimeBreathing {
  0%,
  100% {
    opacity: 0.72;
  }
  50% {
    opacity: 1;
  }
}
@media (max-width: 960px) {
  .wao-time-dial-wrap {
    left: 50%;
    top: 56%;
    width: min(320px, 76vw);
    opacity: 0.56;
  }
}
@media (prefers-reduced-motion: reduce) {
  .wao-time-zenith,
  .dial-orbit,
  .dial-prism-rays {
    animation: none;
  }
  .wao-time-cursor-halo {
    display: none;
  }
}
</style>
