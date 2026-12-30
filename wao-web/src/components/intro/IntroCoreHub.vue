<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { CORE_HUB_NODES, type IntroTheme } from '@/data/introLanding'

const props = defineProps<{
  reducedMotion: boolean
  theme: IntroTheme
}>()

const stageRef = ref<HTMLDivElement | null>(null)
const canvasRef = ref<HTMLCanvasElement | null>(null)
const coreRef = ref<HTMLButtonElement | null>(null)
const nodeRefs = ref<HTMLButtonElement[]>([])

const activeIndex = ref(0)
const isHolding = ref(false)
const hintText = ref('按住共鸣')

const currentNode = computed(() => CORE_HUB_NODES[activeIndex.value] ?? CORE_HUB_NODES[0]!)

let rafId = 0
let corePulse = 0
let hintTimer: ReturnType<typeof setTimeout> | null = null

function setNodeRef(el: unknown, idx: number) {
  if (el instanceof HTMLButtonElement) {
    nodeRefs.value[idx] = el
  }
}

function selectNode(idx: number) {
  activeIndex.value = idx
  if (props.reducedMotion) {
    drawBeams(0)
  }
}

function startHold() {
  isHolding.value = true
  hintText.value = '共鸣蓄能中...'
  if (hintTimer) {
    clearTimeout(hintTimer)
    hintTimer = null
  }
  if (props.reducedMotion) {
    corePulse = 1
    drawBeams(0)
  }
}

function releaseHold() {
  if (!isHolding.value) return
  isHolding.value = false
  corePulse = 1
  hintText.value = '已同步全部节点 ✓'
  if (hintTimer) clearTimeout(hintTimer)
  hintTimer = setTimeout(() => {
    hintText.value = '按住共鸣'
    hintTimer = null
  }, 1400)
  if (props.reducedMotion) {
    drawBeams(0)
  }
}

function onCoreKeydown(e: KeyboardEvent) {
  if (e.key === 'Enter' || e.key === ' ') {
    e.preventDefault()
    corePulse = 1
    hintText.value = '已同步全部节点 ✓'
    if (hintTimer) clearTimeout(hintTimer)
    hintTimer = setTimeout(() => {
      hintText.value = '按住共鸣'
      hintTimer = null
    }, 1400)
    if (props.reducedMotion) {
      drawBeams(0)
    }
  }
}

function readBeamColors() {
  const host = stageRef.value?.closest('.intro-page') ?? document.documentElement
  const styles = getComputedStyle(host)
  const accentRgb = styles.getPropertyValue('--wao-intro-canvas-accent-rgb').trim() || '91, 157, 255'
  const accent2Rgb =
    styles.getPropertyValue('--wao-intro-canvas-accent2-rgb').trim() || '99, 230, 190'
  const idleAlpha = parseFloat(styles.getPropertyValue('--wao-intro-canvas-line-idle').trim())
  const activeAlpha = parseFloat(styles.getPropertyValue('--wao-intro-canvas-line-active').trim())
  return {
    accentRgb,
    accent2Rgb,
    idleAlpha: Number.isFinite(idleAlpha) ? idleAlpha : 0.22,
    activeAlpha: Number.isFinite(activeAlpha) ? activeAlpha : 0.88,
  }
}

function drawBeams(timestamp: number) {
  const stage = stageRef.value
  const canvas = canvasRef.value
  const core = coreRef.value
  if (!stage || !canvas || !core) return

  const ctx = canvas.getContext('2d')
  if (!ctx) return

  const rect = stage.getBoundingClientRect()
  if (rect.width <= 0 || rect.height <= 0) return

  const dpr = Math.min(window.devicePixelRatio || 1, 2)
  const targetW = Math.floor(rect.width * dpr)
  const targetH = Math.floor(rect.height * dpr)
  if (canvas.width !== targetW || canvas.height !== targetH) {
    canvas.width = targetW
    canvas.height = targetH
  }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  ctx.clearRect(0, 0, rect.width, rect.height)

  const cRect = core.getBoundingClientRect()
  const cx = cRect.left - rect.left + cRect.width / 2
  const cy = cRect.top - rect.top + cRect.height / 2
  const cBottom = cy + cRect.height / 2 - 2

  const { accentRgb, accent2Rgb, idleAlpha, activeAlpha } = readBeamColors()

  if (!props.reducedMotion) {
    if (isHolding.value) {
      corePulse = Math.min(1, corePulse + 0.045)
    } else {
      corePulse = Math.max(0, corePulse - 0.018)
    }
  } else if (!isHolding.value) {
    corePulse = 0
  }

  // Soft ambient halo ring around the core
  ctx.beginPath()
  ctx.arc(cx, cy, cRect.width * 0.64, 0, Math.PI * 2)
  ctx.strokeStyle = `rgba(${accentRgb}, ${(0.18 + corePulse * 0.25).toFixed(3)})`
  ctx.lineWidth = 1
  ctx.stroke()

  // Resonance shockwave ripples on hold/release
  if (corePulse > 0.01) {
    const rippleRadius = 62 + (1 - corePulse) * 136
    ctx.beginPath()
    ctx.arc(cx, cy, rippleRadius, 0, Math.PI * 2)
    ctx.strokeStyle = `rgba(${accent2Rgb}, ${(corePulse * 0.55).toFixed(3)})`
    ctx.lineWidth = 2
    ctx.stroke()

    const outerRadius = 76 + (1 - corePulse) * 196
    ctx.beginPath()
    ctx.arc(cx, cy, outerRadius, 0, Math.PI * 2)
    ctx.strokeStyle = `rgba(${accentRgb}, ${(corePulse * 0.32).toFixed(3)})`
    ctx.lineWidth = 1.25
    ctx.stroke()
  }

  for (let i = 0; i < CORE_HUB_NODES.length; i++) {
    const btn = nodeRefs.value[i]
    if (!btn) continue
    const nRect = btn.getBoundingClientRect()
    const nx = nRect.left - rect.left + nRect.width / 2
    const ny = nRect.top - rect.top
    const isAct = i === activeIndex.value

    const spanY = Math.max(40, ny - cBottom)
    const cp1y = cBottom + spanY * 0.58
    const cp2y = ny - spanY * 0.42

    // Subtle soft glow under active beam
    if (isAct) {
      ctx.beginPath()
      ctx.moveTo(cx, cBottom)
      ctx.bezierCurveTo(cx, cp1y, nx, cp2y, nx, ny)
      ctx.strokeStyle = `rgba(${accentRgb}, 0.22)`
      ctx.lineWidth = 6
      ctx.stroke()
    }

    ctx.beginPath()
    ctx.moveTo(cx, cBottom)
    ctx.bezierCurveTo(cx, cp1y, nx, cp2y, nx, ny)
    const strokeAlpha = isAct
      ? Math.min(1, activeAlpha + corePulse * 0.14)
      : Math.min(0.68, idleAlpha + 0.08 + corePulse * 0.36)
    ctx.strokeStyle = `rgba(${accentRgb}, ${strokeAlpha.toFixed(3)})`
    ctx.lineWidth = isAct ? 2.2 : 1.25
    ctx.stroke()

    // Terminal anchor dot at node top
    ctx.beginPath()
    ctx.arc(nx, ny, isAct ? 3.5 : 2.2, 0, Math.PI * 2)
    ctx.fillStyle = isAct
      ? `rgba(${accent2Rgb}, 0.95)`
      : `rgba(${accentRgb}, ${(idleAlpha + 0.18).toFixed(3)})`
    ctx.fill()

    // Flowing luminous pulse particles along Bezier beam
    if (!props.reducedMotion) {
      const speed = isAct ? 0.00068 : 0.00038
      const u = (((timestamp * speed + i * 0.24) % 1) + 1) % 1
      const inv = 1 - u
      const bx =
        inv * inv * inv * cx +
        3 * inv * inv * u * cx +
        3 * inv * u * u * nx +
        u * u * u * nx
      const by =
        inv * inv * inv * cBottom +
        3 * inv * inv * u * cp1y +
        3 * inv * u * u * cp2y +
        u * u * u * ny

      ctx.beginPath()
      ctx.arc(bx, by, isAct ? 4.2 : 2.3, 0, Math.PI * 2)
      ctx.fillStyle = isAct
        ? `rgba(${accent2Rgb}, 0.98)`
        : `rgba(${accentRgb}, ${(0.42 + corePulse * 0.45).toFixed(3)})`
      ctx.fill()

      if (isAct || corePulse > 0.2) {
        ctx.beginPath()
        ctx.arc(bx, by, isAct ? 10 : 6, 0, Math.PI * 2)
        ctx.fillStyle = `rgba(${accent2Rgb}, ${isAct ? '0.26' : '0.16'})`
        ctx.fill()
      }
    }
  }
}

function stopLoop() {
  if (rafId) {
    cancelAnimationFrame(rafId)
    rafId = 0
  }
}

function loop(timestamp: number) {
  rafId = 0
  if (document.hidden || props.reducedMotion) return
  drawBeams(timestamp)
  rafId = requestAnimationFrame(loop)
}

function startLoopIfAllowed() {
  stopLoop()
  if (props.reducedMotion) {
    drawBeams(0)
    return
  }
  if (!document.hidden) {
    rafId = requestAnimationFrame(loop)
  }
}

function onVisibilityChange() {
  if (document.hidden) {
    stopLoop()
  } else {
    startLoopIfAllowed()
  }
}

function onResize() {
  drawBeams(performance.now())
}

watch(
  () => props.reducedMotion,
  () => {
    startLoopIfAllowed()
  },
)

watch(
  () => props.theme,
  () => {
    requestAnimationFrame(() => drawBeams(performance.now()))
  },
)

onMounted(() => {
  window.addEventListener('pointerup', releaseHold)
  window.addEventListener('pointercancel', releaseHold)
  window.addEventListener('resize', onResize, { passive: true })
  document.addEventListener('visibilitychange', onVisibilityChange)
  startLoopIfAllowed()
})

onBeforeUnmount(() => {
  stopLoop()
  if (hintTimer) clearTimeout(hintTimer)
  window.removeEventListener('pointerup', releaseHold)
  window.removeEventListener('pointercancel', releaseHold)
  window.removeEventListener('resize', onResize)
  document.removeEventListener('visibilitychange', onVisibilityChange)
})
</script>

<template>
  <div ref="stageRef" class="hub-stage" data-testid="intro-core-hub">
    <canvas ref="canvasRef" class="hub-beams-canvas" aria-hidden="true" />

    <!-- Top: Luminous Central WAO Core -->
    <div class="hub-core-wrap">
      <button
        ref="coreRef"
        type="button"
        class="hub-core"
        :class="{ holding: isHolding }"
        data-testid="hub-core-button"
        aria-label="按住体验 WAO Core 光核共鸣"
        @pointerdown="startHold"
        @keydown="onCoreKeydown"
      >
        <span class="hub-core-title">WAO</span>
        <span class="hub-core-hint wao-mono" data-testid="hub-core-hint">{{ hintText }}</span>
      </button>
    </div>

    <!-- Middle: Unobstructed Bezier Beam Runway + 4 Capability Nodes -->
    <div class="hub-nodes" role="tablist" aria-label="WAO 核心能力节点">
      <button
        v-for="(node, idx) in CORE_HUB_NODES"
        :key="node.id"
        :ref="(el) => setNodeRef(el, idx)"
        type="button"
        role="tab"
        class="hub-node"
        :class="{ active: activeIndex === idx }"
        :aria-selected="activeIndex === idx"
        :data-testid="`hub-node-${node.id}`"
        @mouseenter="selectNode(idx)"
        @focus="selectNode(idx)"
        @click="selectNode(idx)"
      >
        <span class="node-orb" aria-hidden="true">
          <svg v-if="node.id === 'twin'" class="node-svg" viewBox="0 0 18 18">
            <path
              d="M9.8 2 4 10h4.5L8.2 16 14 8H9.5L9.8 2Z"
              fill="none"
              stroke="currentColor"
              stroke-width="1.5"
              stroke-linejoin="round"
            />
          </svg>
          <svg v-else-if="node.id === 'docs'" class="node-svg" viewBox="0 0 18 18">
            <rect
              x="2.5"
              y="3"
              width="5.5"
              height="5.5"
              rx="1.5"
              fill="none"
              stroke="currentColor"
              stroke-width="1.5"
            />
            <rect
              x="10"
              y="9.5"
              width="5.5"
              height="5.5"
              rx="1.5"
              fill="none"
              stroke="currentColor"
              stroke-width="1.5"
            />
            <path
              d="M8 5.8h4.5V9.5M5.2 8.5v3.7H10"
              fill="none"
              stroke="currentColor"
              stroke-width="1.4"
              stroke-linecap="round"
            />
          </svg>
          <svg v-else-if="node.id === 'voice'" class="node-svg" viewBox="0 0 18 18">
            <rect
              x="6.7"
              y="2.2"
              width="4.6"
              height="8"
              rx="2.3"
              fill="none"
              stroke="currentColor"
              stroke-width="1.5"
            />
            <path
              d="M4 8.5a5 5 0 0 0 10 0M9 13.5v2.3M6.5 15.8h5"
              fill="none"
              stroke="currentColor"
              stroke-width="1.5"
              stroke-linecap="round"
            />
          </svg>
          <svg v-else class="node-svg" viewBox="0 0 18 18">
            <path
              d="M2.5 3.8h4.8c1.1 0 1.7.5 1.7 1.4v9c-.6-.5-1.4-.7-2.4-.7H2.5V3.8Zm13 0h-4.8c-1.1 0-1.7.5-1.7 1.4v9c.6-.5 1.4-.7 2.4-.7h4.1V3.8Z"
              fill="none"
              stroke="currentColor"
              stroke-width="1.5"
              stroke-linejoin="round"
            />
          </svg>
        </span>
        <span class="node-name">{{ node.name }}</span>
      </button>
    </div>

    <!-- Bottom: Clean Value Readout Bar -->
    <div class="hub-readout" data-testid="hub-readout">
      <div class="hub-readout-main">
        <span class="hub-readout-tag wao-mono">{{ currentNode.tag }}</span>
        <h3 class="hub-readout-title">{{ currentNode.title }}</h3>
        <p class="hub-readout-desc">{{ currentNode.description }}</p>
      </div>
      <div class="hub-readout-chips">
        <span v-for="chip in currentNode.chips" :key="chip" class="hub-chip">{{ chip }}</span>
      </div>
    </div>
  </div>
</template>

<style scoped>
.hub-stage {
  margin-top: 24px;
  width: 100%;
  max-width: 920px;
  min-height: 454px;
  position: relative;
  border-radius: var(--wao-intro-radius-xl);
  background: var(--wao-intro-bg-elev);
  border: 1px solid var(--wao-intro-border-strong);
  box-shadow: var(--wao-intro-shadow-window);
  backdrop-filter: blur(20px);
  overflow: hidden;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: space-between;
  padding: 28px 28px 22px;
}

.hub-beams-canvas {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  pointer-events: none;
  z-index: 1;
}

.hub-core-wrap {
  position: relative;
  z-index: 2;
  display: flex;
  flex-direction: column;
  align-items: center;
}

.hub-core {
  width: 118px;
  height: 118px;
  border-radius: 50%;
  border: 1px solid var(--wao-intro-core-border);
  background: var(--wao-intro-core-bg);
  box-shadow: var(--wao-intro-core-shadow);
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  user-select: none;
  transition:
    transform 0.28s cubic-bezier(0.34, 1.56, 0.64, 1),
    box-shadow 0.35s ease;
}

.hub-core:hover {
  transform: scale(1.05);
  box-shadow: var(--wao-intro-core-shadow-hover);
}

.hub-core.holding {
  transform: scale(0.94);
  box-shadow: var(--wao-intro-core-shadow-hold);
}

.hub-core-title {
  font-weight: 800;
  font-size: var(--wao-intro-text-xl);
  letter-spacing: 0.08em;
  color: var(--wao-intro-core-fg);
}

.hub-core-hint {
  font-size: var(--wao-intro-text-2xs);
  color: var(--wao-intro-core-hint);
  margin-top: 3px;
}

.hub-nodes {
  position: relative;
  z-index: 2;
  margin-top: 86px;
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 14px;
  width: 100%;
  max-width: 740px;
}

.hub-node {
  border: 1px solid var(--wao-intro-border-strong);
  background: var(--wao-intro-surface);
  border-radius: var(--wao-intro-radius-md);
  padding: 12px 10px;
  cursor: pointer;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 7px;
  color: var(--wao-intro-text-2);
  transition:
    transform 0.24s cubic-bezier(0.22, 1, 0.36, 1),
    border-color 0.22s ease,
    background-color 0.22s ease,
    color 0.22s ease,
    box-shadow 0.22s ease;
}

.node-orb {
  width: 34px;
  height: 34px;
  border-radius: 50%;
  border: 1px solid var(--wao-intro-border-strong);
  background: var(--wao-intro-surface-2);
  color: var(--wao-intro-brand-text);
  display: grid;
  place-items: center;
}

.node-svg {
  width: 17px;
  height: 17px;
}

.node-name {
  font-size: var(--wao-intro-text-sm);
  font-weight: 600;
  color: inherit;
  white-space: nowrap;
}

.hub-node:hover,
.hub-node.active {
  border-color: var(--wao-intro-selected-border);
  background: var(--wao-intro-brand-soft);
  color: var(--wao-intro-text);
  transform: translateY(-2px);
  box-shadow: var(--wao-intro-shadow-node-active);
}

.hub-node.active .node-orb {
  border-color: var(--wao-intro-brand-line);
  background: var(--wao-intro-surface);
}

.hub-readout {
  position: relative;
  z-index: 2;
  margin-top: 16px;
  width: 100%;
  max-width: 840px;
  padding: 14px 20px;
  border-radius: var(--wao-intro-radius-md);
  background: var(--wao-intro-surface);
  border: 1px solid var(--wao-intro-border);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 20px;
  text-align: left;
}

.hub-readout-main {
  display: grid;
  gap: 3px;
  min-width: 0;
}

.hub-readout-tag {
  font-size: var(--wao-intro-text-2xs);
  color: var(--wao-intro-brand-text);
  letter-spacing: 0.1em;
  font-weight: 600;
}

.hub-readout-title {
  margin: 0;
  font-size: var(--wao-intro-text-md);
  font-weight: 700;
  color: var(--wao-intro-text);
  line-height: 1.35;
}

.hub-readout-desc {
  margin: 0;
  font-size: var(--wao-intro-text-xs);
  color: var(--wao-intro-text-2);
  line-height: 1.55;
}

.hub-readout-chips {
  display: flex;
  flex-wrap: nowrap;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
  flex-shrink: 0;
}

.hub-chip {
  padding: 3px 9px;
  border-radius: var(--wao-intro-radius-pill);
  border: 1px solid var(--wao-intro-border);
  background: var(--wao-intro-surface-2);
  color: var(--wao-intro-text-2);
  font-size: var(--wao-intro-text-2xs);
  white-space: nowrap;
}

@media (max-width: 1023px) {
  .hub-readout {
    flex-direction: column;
    align-items: flex-start;
  }

  .hub-readout-chips {
    flex-wrap: wrap;
    justify-content: flex-start;
  }
}

@media (max-width: 760px) {
  .hub-stage {
    min-height: 0;
    padding: 24px 16px 18px;
  }

  .hub-nodes {
    margin-top: 44px;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 10px;
  }
}

@media (prefers-reduced-motion: reduce) {
  .hub-core,
  .hub-node {
    transition: none;
  }
}
</style>
