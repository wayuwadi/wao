<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'

const props = defineProps<{
  open: boolean
  origin?: { x: number; y: number } | null
}>()

const emit = defineEmits<{ close: [] }>()

interface Star {
  x: number
  y: number
  radius: number
  alpha: number
  phase: number
  speed: number
  depth: number
  color: string
}

interface LoopParticle {
  t: number
  speed: number
  size: number
  alpha: number
  color: string
  spread: number
}

interface Shockwave {
  x: number
  y: number
  radius: number
  maxRadius: number
  alpha: number
  color: string
}

interface Spark {
  x: number
  y: number
  vx: number
  vy: number
  alpha: number
  size: number
  color: string
}

const UNIVERSE_MODULES = [
  { id: 'communication', name: '消息', desc: '即时协作', icon: 'ri-chat-3-line', dot: 'var(--wao-easter-dot-sky)' },
  { id: 'todo', name: '待办', desc: '清单与四象限', icon: 'ri-checkbox-circle-line', dot: 'var(--wao-easter-dot-mint)' },
  { id: 'notes', name: '小记', desc: '随手捕捉灵感', icon: 'ri-sticky-note-line', dot: 'var(--wao-easter-dot-amber)' },
  { id: 'knowledge', name: '知识库', desc: '文档 · 画板 · 表格', icon: 'ri-book-open-line', dot: 'var(--wao-easter-dot-violet)' },
  { id: 'calendar', name: '日程', desc: '时间与节奏', icon: 'ri-calendar-event-line', dot: 'var(--wao-easter-dot-coral)' },
  { id: 'files', name: '资料', desc: '文件与资产', icon: 'ri-folder-3-line', dot: 'var(--wao-easter-dot-indigo)' },
  { id: 'vault', name: '密码本', desc: '端侧加密守护', icon: 'ri-shield-keyhole-line', dot: 'var(--wao-easter-dot-cyan)' },
  { id: 'lookup', name: '查词', desc: '划词翻译与词本', icon: 'ri-translate-2', dot: 'var(--wao-easter-dot-pink)' },
  { id: 'ai', name: 'AI 协作', desc: '全链路同行', icon: 'ri-sparkling-2-line', dot: 'var(--wao-easter-dot-gold)' },
] as const

const PALETTE = ['#7c8eff', '#60b8ff', '#5ce0a8', '#b694ff', '#ffd479'] as const

const overlayRef = ref<HTMLElement | null>(null)
const canvasRef = ref<HTMLCanvasElement | null>(null)
const closeActionRef = ref<HTMLButtonElement | null>(null)

const reducedMotion = ref(false)
const pageHidden = ref(typeof document !== 'undefined' ? document.hidden : false)
const parallax = ref({ x: 0, y: 0 })

const stageTransform = computed(() =>
  reducedMotion.value
    ? undefined
    : {
        transform: `translate3d(${(parallax.value.x * -10).toFixed(2)}px, ${(parallax.value.y * -8).toFixed(2)}px, 0)`,
      },
)

let rafId = 0
let width = 0
let height = 0
let stars: Star[] = []
let loopMotes: LoopParticle[] = []
const waves: Shockwave[] = []
const sparks: Spark[] = []
let targetParallaxX = 0
let targetParallaxY = 0
let motionMedia: MediaQueryList | undefined
let lastPointerSparkAt = 0

function seedScene(w: number, h: number) {
  stars = Array.from({ length: 72 }, (_, index) => ({
    x: ((index * 137.508) % 100) * 0.01 * w,
    y: ((index * 213.73) % 100) * 0.01 * h,
    radius: 0.6 + (index % 4) * 0.35,
    alpha: 0.16 + (index % 5) * 0.08,
    phase: index * 0.9,
    speed: 0.0012 + (index % 4) * 0.0005,
    depth: 0.3 + (index % 3) * 0.35,
    color: PALETTE[index % PALETTE.length]!,
  }))
  loopMotes = Array.from({ length: 44 }, (_, index) => ({
    t: (index / 44) * Math.PI * 2,
    speed: 0.0045 + (index % 5) * 0.0011,
    size: 1.1 + (index % 3) * 0.65,
    alpha: 0.25 + (index % 4) * 0.14,
    color: PALETTE[index % PALETTE.length]!,
    spread: ((index % 7) - 3) * 3.5,
  }))
}

function resizeCanvas() {
  const canvas = canvasRef.value
  if (!canvas) return
  const nextW = Math.max(1, window.innerWidth)
  const nextH = Math.max(1, window.innerHeight)
  width = nextW
  height = nextH
  const dpr = Math.min(window.devicePixelRatio || 1, 2)
  canvas.width = Math.floor(nextW * dpr)
  canvas.height = Math.floor(nextH * dpr)
  const ctx = canvas.getContext?.('2d')
  if (ctx) ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  if (!stars.length) seedScene(nextW, nextH)
}

function emitBurst(x: number, y: number, count: number, maxRadius: number) {
  if (reducedMotion.value) return
  waves.push({
    x,
    y,
    radius: 6,
    maxRadius,
    alpha: 0.65,
    color: PALETTE[waves.length % PALETTE.length]!,
  })
  waves.push({
    x,
    y,
    radius: 2,
    maxRadius: maxRadius * 0.68,
    alpha: 0.42,
    color: '#5ce0a8',
  })
  for (let i = 0; i < count; i++) {
    const angle = (i / count) * Math.PI * 2 + (i % 3) * 0.18
    const speed = 1.4 + (i % 6) * 0.85
    sparks.push({
      x,
      y,
      vx: Math.cos(angle) * speed,
      vy: Math.sin(angle) * speed,
      alpha: 0.9,
      size: 1.2 + (i % 3) * 0.7,
      color: PALETTE[i % PALETTE.length]!,
    })
  }
  if (sparks.length > 260) sparks.splice(0, sparks.length - 260)
}

function stopLoop() {
  if (rafId) {
    cancelAnimationFrame(rafId)
    rafId = 0
  }
}

function renderStaticFrame() {
  const canvas = canvasRef.value
  const ctx = canvas?.getContext?.('2d')
  if (!canvas || !ctx || !width || !height) return
  ctx.clearRect(0, 0, width, height)
  for (const star of stars) {
    ctx.globalAlpha = star.alpha
    ctx.fillStyle = star.color
    ctx.beginPath()
    ctx.arc(star.x, star.y, star.radius, 0, Math.PI * 2)
    ctx.fill()
  }
  ctx.globalAlpha = 1
}

function renderFrame(now: number) {
  rafId = 0
  if (!props.open || reducedMotion.value || pageHidden.value) return
  const canvas = canvasRef.value
  const ctx = canvas?.getContext?.('2d')
  if (!canvas || !ctx || !width || !height) return

  parallax.value = {
    x: parallax.value.x + (targetParallaxX - parallax.value.x) * 0.08,
    y: parallax.value.y + (targetParallaxY - parallax.value.y) * 0.08,
  }

  ctx.clearRect(0, 0, width, height)

  for (const star of stars) {
    const twinkle = 0.55 + 0.45 * Math.sin(now * star.speed + star.phase)
    const sx = star.x + parallax.value.x * 16 * star.depth
    const sy = star.y + parallax.value.y * 12 * star.depth
    ctx.globalAlpha = star.alpha * twinkle
    ctx.fillStyle = star.color
    ctx.beginPath()
    ctx.arc(sx, sy, star.radius, 0, Math.PI * 2)
    ctx.fill()
  }

  const cx = width * 0.5 + parallax.value.x * 8
  const cy = height * 0.3 + parallax.value.y * 6
  const rx = Math.min(width * 0.36, 360)
  const ry = Math.min(height * 0.16, 128)
  for (const mote of loopMotes) {
    mote.t += mote.speed
    const denom = 1 + Math.sin(mote.t) ** 2
    const px = cx + (rx * Math.cos(mote.t)) / denom + Math.cos(mote.t * 2) * mote.spread
    const py =
      cy + (ry * Math.sin(mote.t) * Math.cos(mote.t)) / denom + Math.sin(mote.t * 2) * mote.spread
    ctx.globalAlpha = mote.alpha
    ctx.fillStyle = mote.color
    ctx.beginPath()
    ctx.arc(px, py, mote.size, 0, Math.PI * 2)
    ctx.fill()
  }

  for (let i = waves.length - 1; i >= 0; i--) {
    const wave = waves[i]!
    wave.radius += (wave.maxRadius - wave.radius) * 0.065 + 1.8
    wave.alpha *= 0.955
    if (wave.alpha <= 0.015 || wave.radius >= wave.maxRadius) {
      waves.splice(i, 1)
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
    spark.vx *= 0.968
    spark.vy *= 0.968
    spark.alpha *= 0.965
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
  stopLoop()
  if (!props.open) return
  if (reducedMotion.value) {
    renderStaticFrame()
    return
  }
  if (!pageHidden.value) {
    rafId = requestAnimationFrame(renderFrame)
  }
}

function onPointerMove(event: PointerEvent) {
  if (reducedMotion.value || !width || !height) return
  targetParallaxX = (event.clientX / width - 0.5) * 2
  targetParallaxY = (event.clientY / height - 0.5) * 2
  const now = performance.now()
  if (now - lastPointerSparkAt > 36) {
    lastPointerSparkAt = now
    sparks.push({
      x: event.clientX,
      y: event.clientY,
      vx: (Math.random() - 0.5) * 0.9,
      vy: -0.35 - Math.random() * 0.65,
      alpha: 0.55,
      size: 1.15,
      color: PALETTE[sparks.length % PALETTE.length]!,
    })
  }
}

function onStageClick(event: MouseEvent) {
  const target = event.target as HTMLElement | null
  if (target?.closest('button')) return
  emitBurst(event.clientX, event.clientY, 22, Math.min(width || 800, 340))
}

function onKeydown(event: KeyboardEvent) {
  if (props.open && event.key === 'Escape' && !event.isComposing) {
    event.preventDefault()
    event.stopPropagation()
    emit('close')
  }
}

function onVisibilityChange() {
  pageHidden.value = document.hidden
  syncLoop()
}

function onMotionChange(event: MediaQueryListEvent) {
  reducedMotion.value = event.matches
  syncLoop()
}

watch(
  () => props.open,
  async (open) => {
    if (!open) {
      stopLoop()
      waves.length = 0
      sparks.length = 0
      parallax.value = { x: 0, y: 0 }
      targetParallaxX = 0
      targetParallaxY = 0
      return
    }
    await nextTick()
    resizeCanvas()
    const originX = props.origin?.x ?? Math.round((width || window.innerWidth) * 0.5)
    const originY = props.origin?.y ?? Math.round((height || window.innerHeight) * 0.32)
    emitBurst(originX, originY, 36, Math.max(width || 900, height || 700) * 0.55)
    syncLoop()
    closeActionRef.value?.focus()
  },
  { immediate: true },
)

onMounted(() => {
  motionMedia = window.matchMedia?.('(prefers-reduced-motion: reduce)')
  reducedMotion.value = Boolean(motionMedia?.matches)
  motionMedia?.addEventListener?.('change', onMotionChange)
  window.addEventListener('resize', resizeCanvas)
  window.addEventListener('keydown', onKeydown, true)
  document.addEventListener('visibilitychange', onVisibilityChange)
})

onBeforeUnmount(() => {
  stopLoop()
  motionMedia?.removeEventListener?.('change', onMotionChange)
  window.removeEventListener('resize', resizeCanvas)
  window.removeEventListener('keydown', onKeydown, true)
  document.removeEventListener('visibilitychange', onVisibilityChange)
})
</script>

<template>
  <Teleport to="body">
    <Transition name="wao-easter">
      <div
        v-if="open"
        ref="overlayRef"
        class="easter-overlay"
        data-wao-easter="all-in-wao"
        role="dialog"
        aria-modal="true"
        aria-labelledby="wao-easter-title"
        @pointermove="onPointerMove"
        @click="onStageClick"
      >
        <div class="easter-aurora easter-aurora-one" aria-hidden="true" />
        <div class="easter-aurora easter-aurora-two" aria-hidden="true" />
        <div class="easter-grid" aria-hidden="true" />
        <canvas ref="canvasRef" class="easter-canvas" aria-hidden="true" />

        <button
          type="button"
          class="easter-close"
          aria-label="关闭彩蛋"
          title="按 Esc 退出"
          @click="emit('close')"
        >
          <i class="ri-close-line" aria-hidden="true" />
        </button>

        <div class="easter-stage" :style="stageTransform">
          <div class="emblem-wrap" aria-hidden="true">
            <div class="orb-ring orb-ring-outer" />
            <div class="orb-ring orb-ring-inner" />
            <div class="emblem-core">
              <svg class="emblem-svg" viewBox="0 0 100 100" focusable="false">
                <defs>
                  <linearGradient id="wao-easter-loop-grad" x1="8%" y1="15%" x2="92%" y2="85%">
                    <stop offset="0%" stop-color="var(--wao-easter-dot-indigo)" />
                    <stop offset="52%" stop-color="var(--wao-easter-dot-sky)" />
                    <stop offset="100%" stop-color="var(--wao-easter-dot-mint)" />
                  </linearGradient>
                  <mask id="wao-easter-cross-mask">
                    <rect width="100" height="100" fill="white" />
                    <path
                      d="M44 40.4 L56 62.5"
                      fill="none"
                      stroke="black"
                      stroke-width="12.5"
                    />
                  </mask>
                </defs>
                <g mask="url(#wao-easter-cross-mask)">
                  <path
                    class="loop-base"
                    d="M22 22 C13 22 11 32 16 45 L25 69 C29 80 36 79 41 68 L60 33 C65 24 71 22 78 22 C87 22 89 32 84 45 L75 69 C71 80 64 79 59 68 L40 33 C35 24 29 22 22 22 Z"
                    fill="none"
                    stroke="url(#wao-easter-loop-grad)"
                    stroke-width="7.2"
                    stroke-linejoin="round"
                    stroke-linecap="round"
                  />
                  <path
                    class="loop-beam"
                    d="M22 22 C13 22 11 32 16 45 L25 69 C29 80 36 79 41 68 L60 33 C65 24 71 22 78 22 C87 22 89 32 84 45 L75 69 C71 80 64 79 59 68 L40 33 C35 24 29 22 22 22 Z"
                    fill="none"
                    stroke="var(--wao-easter-text)"
                    stroke-width="3.2"
                    stroke-linejoin="round"
                    stroke-linecap="round"
                  />
                </g>
                <path
                  class="loop-bridge"
                  d="M44 40.4 L56 62.5"
                  fill="none"
                  stroke="url(#wao-easter-loop-grad)"
                  stroke-width="7.2"
                  stroke-linecap="butt"
                />
              </svg>
            </div>
          </div>

          <div class="eyebrow">
            <span class="eyebrow-dot" aria-hidden="true" />
            <span>WAO LIFE OS · EVERYTHING IN ONE LOOP</span>
          </div>

          <h1 id="wao-easter-title" class="headline">ALL IN WAO</h1>

          <p class="manifesto">
            把沟通、待办、小记、知识库、日程与 AI 放进同一处<br />
            一次打开，让事务有序，让生活留白。
          </p>

          <ul class="constellation" aria-label="WAO 全栈能力">
            <li
              v-for="(item, index) in UNIVERSE_MODULES"
              :key="item.id"
              class="module-chip"
              :style="{ '--reveal-index': index }"
            >
              <span class="chip-dot" :style="{ background: item.dot }" aria-hidden="true" />
              <i :class="item.icon" aria-hidden="true" />
              <span class="chip-name">{{ item.name }}</span>
              <span class="chip-desc">{{ item.desc }}</span>
            </li>
          </ul>

          <div class="easter-footer">
            <span class="signature">ONE LOOP · MAC · WEB · iOS</span>
            <button ref="closeActionRef" type="button" class="return-btn" @click="emit('close')">
              <span>回到 WAO</span>
              <i class="ri-arrow-right-up-line" aria-hidden="true" />
            </button>
            <span class="hint">点击星空释放光波 · 按 Esc 退出</span>
          </div>
        </div>
      </div>
    </Transition>
  </Teleport>
</template>

<style scoped>
.easter-overlay {
  position: fixed;
  inset: 0;
  z-index: 4200;
  display: grid;
  place-items: center;
  padding: var(--wao-space-3);
  overflow-y: auto;
  overflow-x: hidden;
  background: var(--wao-easter-bg);
  color: var(--wao-easter-text);
  font-family: var(--wao-font);
  user-select: none;
}

.easter-aurora {
  position: fixed;
  inset: -12%;
  pointer-events: none;
  filter: blur(26px);
  animation: waoEasterBreath 11s ease-in-out infinite alternate;
}

.easter-aurora-one {
  background: var(--wao-easter-aurora-1);
}

.easter-aurora-two {
  background: var(--wao-easter-aurora-2);
  animation-delay: -5.5s;
}

.easter-grid {
  position: fixed;
  inset: 0;
  pointer-events: none;
  background-image:
    linear-gradient(to right, var(--wao-easter-grid) 1px, transparent 1px),
    linear-gradient(to bottom, var(--wao-easter-grid) 1px, transparent 1px);
  background-size: 64px 64px;
  mask-image: radial-gradient(circle at 50% 42%, currentColor 22%, transparent 78%);
}

.easter-canvas {
  position: fixed;
  inset: 0;
  width: 100%;
  height: 100%;
  pointer-events: none;
}

.easter-close {
  position: fixed;
  top: var(--wao-space-3);
  right: var(--wao-space-3);
  z-index: 3;
  display: inline-grid;
  place-items: center;
  width: var(--wao-control-height);
  height: var(--wao-control-height);
  padding: 0;
  border: 1px solid var(--wao-easter-border);
  border-radius: var(--wao-radius-pill);
  background: var(--wao-easter-surface);
  color: var(--wao-easter-text-2);
  backdrop-filter: blur(16px);
  cursor: pointer;
  transition:
    background-color 0.2s ease,
    border-color 0.2s ease,
    transform 0.2s ease,
    color 0.2s ease;
}

.easter-close i {
  font-size: var(--wao-font-section);
}

.easter-close:hover {
  background: var(--wao-easter-surface-hover);
  border-color: var(--wao-easter-border-strong);
  color: var(--wao-easter-text);
  transform: scale(1.06);
}

.easter-stage {
  position: relative;
  z-index: 2;
  width: min(920px, 100%);
  display: flex;
  flex-direction: column;
  align-items: center;
  text-align: center;
  gap: var(--wao-space-2);
  padding: var(--wao-space-2) 0;
  will-change: transform;
}

.emblem-wrap {
  position: relative;
  width: 152px;
  height: 152px;
  display: grid;
  place-items: center;
  margin-bottom: var(--wao-space-1);
}

.orb-ring {
  position: absolute;
  border-radius: 50%;
  pointer-events: none;
}

.orb-ring-outer {
  inset: 0;
  border: 1px dashed var(--wao-easter-ring);
  animation: waoEasterSpin 26s linear infinite;
}

.orb-ring-inner {
  inset: 14px;
  border: 1px solid var(--wao-easter-ring-soft);
  animation: waoEasterSpinReverse 18s linear infinite;
}

.emblem-core {
  position: relative;
  width: 108px;
  height: 108px;
  display: grid;
  place-items: center;
  border-radius: 50%;
  border: 1px solid var(--wao-easter-border-strong);
  background: var(--wao-easter-emblem-bg);
  box-shadow: var(--wao-easter-glow);
  backdrop-filter: blur(20px);
}

.emblem-svg {
  width: 64px;
  height: 64px;
  overflow: visible;
}

.loop-base {
  stroke-dasharray: 420;
  stroke-dashoffset: 0;
  animation: waoEasterDraw 1.05s cubic-bezier(0.22, 1, 0.36, 1) both;
}

.loop-beam {
  opacity: 0.72;
  stroke-dasharray: 56 364;
  stroke-dashoffset: 0;
  animation: waoEasterBeam 3.6s linear infinite;
}

.loop-bridge {
  animation: waoEasterBridge 0.7s ease-out both;
}

.eyebrow {
  display: inline-flex;
  align-items: center;
  gap: var(--wao-space-1);
  padding: 5px 14px;
  border: 1px solid var(--wao-easter-border);
  border-radius: var(--wao-radius-pill);
  background: var(--wao-easter-surface);
  color: var(--wao-easter-text-2);
  font-size: var(--wao-font-caption);
  letter-spacing: 0.16em;
  font-weight: var(--wao-weight-heading);
  backdrop-filter: blur(14px);
  animation: waoEasterRise 0.6s cubic-bezier(0.22, 1, 0.36, 1) 0.08s both;
}

.eyebrow-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--wao-easter-dot-mint);
  animation: waoPulse 2.4s ease-in-out infinite;
}

.headline {
  margin: 0;
  font-size: var(--wao-easter-hero-size);
  line-height: 1.04;
  letter-spacing: 0.08em;
  font-weight: 700;
  background: var(--wao-easter-headline-bg);
  background-size: 180% 180%;
  -webkit-background-clip: text;
  background-clip: text;
  color: transparent;
  animation:
    waoEasterRise 0.7s cubic-bezier(0.22, 1, 0.36, 1) 0.14s both,
    waoEasterSheen 8s ease-in-out infinite alternate;
}

.manifesto {
  margin: 0;
  max-width: 620px;
  font-size: var(--wao-easter-lead-size);
  line-height: 1.7;
  color: var(--wao-easter-text-2);
  animation: waoEasterRise 0.7s cubic-bezier(0.22, 1, 0.36, 1) 0.22s both;
}

.constellation {
  list-style: none;
  margin: var(--wao-space-1) 0 0;
  padding: 0;
  width: 100%;
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 10px;
}

.module-chip {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 11px 14px;
  border-radius: var(--wao-radius-card);
  border: 1px solid var(--wao-easter-border);
  background: var(--wao-easter-surface);
  box-shadow: var(--wao-easter-card-shadow);
  backdrop-filter: blur(18px);
  text-align: left;
  transition:
    transform 0.22s ease,
    border-color 0.22s ease,
    background-color 0.22s ease;
  animation: waoEasterRise 0.55s cubic-bezier(0.22, 1, 0.36, 1) calc(var(--reveal-index) * 45ms + 240ms) both;
}

.module-chip:hover {
  transform: translateY(-2px);
  border-color: var(--wao-easter-border-strong);
  background: var(--wao-easter-surface-hover);
}

.chip-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  flex: none;
}

.module-chip i {
  font-size: var(--wao-font-section);
  color: var(--wao-easter-text);
  flex: none;
}

.chip-name {
  font-size: var(--wao-font-body);
  font-weight: var(--wao-weight-heading);
  color: var(--wao-easter-text);
  flex: none;
}

.chip-desc {
  margin-left: auto;
  font-size: var(--wao-font-caption);
  color: var(--wao-easter-text-3);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.easter-footer {
  margin-top: var(--wao-space-2);
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 10px;
  animation: waoEasterRise 0.7s cubic-bezier(0.22, 1, 0.36, 1) 0.55s both;
}

.signature {
  font-size: var(--wao-font-caption);
  letter-spacing: 0.22em;
  color: var(--wao-easter-text-3);
}

.return-btn {
  display: inline-flex;
  align-items: center;
  gap: var(--wao-space-1);
  padding: 10px 24px;
  border: 1px solid var(--wao-easter-border-strong);
  border-radius: var(--wao-radius-pill);
  background: var(--wao-easter-btn-bg);
  color: var(--wao-easter-text);
  box-shadow: var(--wao-easter-btn-shadow);
  font-size: var(--wao-font-body);
  font-weight: var(--wao-weight-heading);
  cursor: pointer;
  backdrop-filter: blur(16px);
  transition:
    background 0.2s ease,
    transform 0.2s ease,
    border-color 0.2s ease;
}

.return-btn:hover {
  background: var(--wao-easter-btn-hover);
  transform: translateY(-1px);
}

.hint {
  font-size: var(--wao-font-caption);
  color: var(--wao-easter-text-3);
}

.wao-easter-enter-active,
.wao-easter-leave-active {
  transition:
    opacity 0.38s cubic-bezier(0.22, 1, 0.36, 1),
    transform 0.38s cubic-bezier(0.22, 1, 0.36, 1);
}

.wao-easter-enter-from,
.wao-easter-leave-to {
  opacity: 0;
  transform: scale(0.985);
}

@media (max-width: 820px) {
  .constellation {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

@media (max-width: 540px) {
  .easter-overlay {
    padding: var(--wao-space-2);
    align-items: start;
  }
  .constellation {
    grid-template-columns: 1fr;
  }
  .emblem-wrap {
    width: 120px;
    height: 120px;
  }
  .emblem-core {
    width: 88px;
    height: 88px;
  }
  .emblem-svg {
    width: 52px;
    height: 52px;
  }
}

@media (prefers-reduced-motion: reduce) {
  .easter-aurora,
  .orb-ring,
  .loop-base,
  .loop-beam,
  .loop-bridge,
  .eyebrow,
  .eyebrow-dot,
  .headline,
  .manifesto,
  .module-chip,
  .easter-footer {
    animation: none !important;
  }
  .wao-easter-enter-active,
  .wao-easter-leave-active,
  .module-chip,
  .return-btn,
  .easter-close {
    transition: none !important;
  }
}

@keyframes waoEasterSpin {
  to {
    transform: rotate(360deg);
  }
}

@keyframes waoEasterSpinReverse {
  to {
    transform: rotate(-360deg);
  }
}

@keyframes waoEasterBreath {
  from {
    transform: scale(1) translate3d(0, 0, 0);
  }
  to {
    transform: scale(1.06) translate3d(1.5%, -1.5%, 0);
  }
}

@keyframes waoEasterDraw {
  from {
    stroke-dashoffset: 420;
  }
  to {
    stroke-dashoffset: 0;
  }
}

@keyframes waoEasterBeam {
  to {
    stroke-dashoffset: -420;
  }
}

@keyframes waoEasterBridge {
  from {
    opacity: 0;
  }
  to {
    opacity: 1;
  }
}

@keyframes waoEasterRise {
  from {
    opacity: 0;
    transform: translateY(14px);
  }
  to {
    opacity: 1;
    transform: translateY(0);
  }
}

@keyframes waoEasterSheen {
  from {
    background-position: 0% 50%;
  }
  to {
    background-position: 100% 50%;
  }
}
</style>
