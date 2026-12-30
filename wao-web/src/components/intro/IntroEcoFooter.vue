<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import SiteFooter from '@/components/SiteFooter.vue'
import { BRAND_LOGO_URL, type IntroTheme } from '@/data/introLanding'
import { drawPixelFrond, readEcoPalette } from '@/components/intro/introEcoCanvas'

const props = defineProps<{
  isAuthed: boolean
  reducedMotion: boolean
  theme: IntroTheme
  screensaverActive: boolean
}>()

const emit = defineEmits<{
  jumpTop: []
  previewScreensaver: []
}>()

const footerRef = ref<HTMLElement | null>(null)
const canvasRef = ref<HTMLCanvasElement | null>(null)

let rafId = 0

function renderFrame(timeMs: number) {
  const footer = footerRef.value
  const canvas = canvasRef.value
  if (!footer || !canvas) return
  const ctx = canvas.getContext('2d')
  if (!ctx) return

  const rect = footer.getBoundingClientRect()
  const w = Math.max(0, Math.floor(rect.width))
  const h = Math.max(0, Math.floor(rect.height))
  if (w === 0 || h === 0) return

  const dpr = Math.min(window.devicePixelRatio || 1, 2)
  const targetW = Math.floor(w * dpr)
  const targetH = Math.floor(h * dpr)
  if (canvas.width !== targetW || canvas.height !== targetH) {
    canvas.width = targetW
    canvas.height = targetH
  }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  ctx.clearRect(0, 0, w, h)

  const palette = readEcoPalette(footer, props.theme)
  const colors = [palette.kelp1, palette.kelp2, palette.kelp3]
  const animTime = props.reducedMotion ? 0 : timeMs

  const isMobile = w < 768
  const isCompactDesktop = w >= 768 && w < 1080
  const px = isMobile ? 5 : 6

  const leftFronds = isMobile
    ? [
        { x: 8, height: 52 },
        { x: 22, height: 36 },
      ]
    : isCompactDesktop
      ? [
          { x: 14, height: 112 },
          { x: 40, height: 142 },
          { x: 68, height: 84 },
        ]
      : [
          { x: 22, height: 132 },
          { x: 52, height: 172 },
          { x: 86, height: 108 },
          { x: 122, height: 76 },
        ]

  const rightFronds = leftFronds.map((item) => ({
    x: w - item.x - px,
    height: item.height,
  }))

  const alpha = isMobile ? 0.64 : 0.92
  leftFronds.forEach((f, idx) => {
    drawPixelFrond(ctx, f.x, h, f.height, px, idx * 1.15, animTime, colors[idx % colors.length]!, alpha)
  })
  rightFronds.forEach((f, idx) => {
    drawPixelFrond(
      ctx,
      f.x,
      h,
      f.height,
      px,
      idx * 1.35 + 2.1,
      animTime,
      colors[(idx + 1) % colors.length]!,
      alpha,
    )
  })
}

function stopLoop() {
  if (rafId) {
    cancelAnimationFrame(rafId)
    rafId = 0
  }
}

function tick(timeMs: number) {
  rafId = 0
  if (document.hidden || props.reducedMotion || props.screensaverActive) return
  renderFrame(timeMs)
  rafId = requestAnimationFrame(tick)
}

function startLoopIfAllowed() {
  stopLoop()
  if (props.reducedMotion) {
    renderFrame(0)
    return
  }
  if (!document.hidden && !props.screensaverActive) {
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

function onResize() {
  renderFrame(props.reducedMotion ? 0 : performance.now())
}

watch(
  () => [props.reducedMotion, props.screensaverActive, props.theme],
  () => {
    if (props.reducedMotion) {
      stopLoop()
      requestAnimationFrame(() => renderFrame(0))
    } else if (props.screensaverActive) {
      stopLoop()
    } else {
      startLoopIfAllowed()
    }
  },
)

onMounted(() => {
  window.addEventListener('resize', onResize, { passive: true })
  document.addEventListener('visibilitychange', onVisibilityChange)
  startLoopIfAllowed()
})

onBeforeUnmount(() => {
  stopLoop()
  window.removeEventListener('resize', onResize)
  document.removeEventListener('visibilitychange', onVisibilityChange)
})
</script>

<template>
  <footer ref="footerRef" class="eco-footer" data-testid="intro-eco-footer">
    <canvas
      ref="canvasRef"
      class="eco-footer-canvas"
      aria-hidden="true"
      data-testid="eco-footer-canvas"
    />

    <div class="eco-footer-content">
      <div class="eco-footer-top">
        <div class="eco-brand-col">
          <div class="eco-brand-line">
            <img
              :src="BRAND_LOGO_URL"
              alt=""
              class="eco-footer-logo"
              width="20"
              height="20"
              aria-hidden="true"
            />
            <span class="eco-brand-title">WAO Life OS · 克制、本质、常伴左右</span>
          </div>
          <p class="eco-brand-desc">
            把沟通、知识、导图与 AI 织进一座安静克制的个人空间。页面静置 60 秒后，两侧光草将自然生长为像素海底星海屏保。
          </p>
        </div>

        <nav class="eco-footer-nav" aria-label="页脚导航">
          <button
            type="button"
            class="eco-footer-action"
            data-testid="footer-top-btn"
            @click="emit('jumpTop')"
          >
            回到顶部
          </button>
          <RouterLink to="/download" class="eco-footer-link" data-testid="nav-download-cta">
            桌面端下载
          </RouterLink>
          <RouterLink to="/breathe" class="eco-footer-link" data-testid="footer-breathe-link">
            呼吸片刻
          </RouterLink>
          <RouterLink :to="isAuthed ? '/' : '/login'" class="eco-footer-link">
            {{ isAuthed ? '返回工作台' : '登录' }}
          </RouterLink>
          <button
            type="button"
            class="eco-preview-pill"
            data-testid="footer-preview-screensaver"
            @click.stop="emit('previewScreensaver')"
          >
            预览屏保 ✦
          </button>
        </nav>
      </div>

      <div class="eco-site-footer-wrap">
        <SiteFooter show-copyright-on-mobile />
      </div>
    </div>
  </footer>
</template>

<style scoped>
.eco-footer {
  position: relative;
  width: 100%;
  min-height: 278px;
  margin-top: 52px;
  border-top: 1px solid var(--wao-intro-border);
  padding: 54px 28px 18px;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: space-between;
  overflow: hidden;
}

.eco-footer-canvas {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  pointer-events: none;
  z-index: 0;
}

.eco-footer-content {
  position: relative;
  z-index: 2;
  width: 100%;
  max-width: 780px;
  flex: 1;
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  gap: 36px;
}

.eco-footer-top {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  justify-content: space-between;
  gap: 24px;
}

.eco-brand-col {
  max-width: 420px;
  display: flex;
  flex-direction: column;
  gap: 8px;
  text-align: left;
}

.eco-brand-line {
  display: inline-flex;
  align-items: center;
  gap: 8px;
}

.eco-footer-logo {
  width: 20px;
  height: 20px;
  flex-shrink: 0;
}

.eco-brand-title {
  font-size: var(--wao-intro-text-sm);
  font-weight: 700;
  color: var(--wao-intro-text);
}

.eco-brand-desc {
  margin: 0;
  font-size: var(--wao-intro-text-xs);
  color: var(--wao-intro-text-2);
  line-height: 1.68;
}

.eco-footer-nav {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 14px;
}

.eco-footer-link,
.eco-footer-action {
  border: 0;
  background: transparent;
  padding: 4px 0;
  min-height: 32px;
  display: inline-flex;
  align-items: center;
  color: var(--wao-intro-text-2);
  text-decoration: none;
  font-size: var(--wao-intro-text-xs);
  font-weight: 500;
  cursor: pointer;
}

.eco-footer-link:hover,
.eco-footer-action:hover {
  color: var(--wao-intro-brand-text);
  text-decoration: underline;
}

.eco-preview-pill {
  min-height: 32px;
  padding: 0 12px;
  border-radius: var(--wao-intro-radius-pill);
  border: 1px solid var(--wao-intro-brand-line);
  background: var(--wao-intro-brand-soft);
  color: var(--wao-intro-brand-text);
  font-size: var(--wao-intro-text-xs);
  font-weight: 600;
  cursor: pointer;
  white-space: nowrap;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  transition:
    background-color 0.18s ease,
    border-color 0.18s ease,
    transform 0.18s ease;
}

.eco-preview-pill:hover {
  border-color: var(--wao-intro-border-hover);
  background: var(--wao-intro-surface-hover);
  color: var(--wao-intro-text);
  transform: translateY(-1px);
}

.eco-site-footer-wrap {
  --wao-text-faint: var(--wao-intro-text-3);
  --wao-text-3: var(--wao-intro-text-3);
  --wao-primary: var(--wao-intro-brand-text);
  --wao-line-strong: var(--wao-intro-border-strong);
  border-top: 1px solid var(--wao-intro-border);
  padding-top: 8px;
}

@media (max-width: 767px) {
  .eco-footer {
    min-height: 224px;
    padding: 36px 20px 14px;
  }

  .eco-footer-top {
    flex-direction: column;
    gap: 18px;
  }

  .eco-footer-nav {
    gap: 12px;
  }
}

@media (prefers-reduced-motion: reduce) {
  .eco-preview-pill {
    transition: none;
  }
}
</style>
