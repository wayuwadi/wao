import type { IntroTheme } from '@/data/introLanding'

export interface EcoPalette {
  bgTop: string
  bgBot: string
  kelp1: string
  kelp2: string
  kelp3: string
  full1: string
  full2: string
  full3: string
  bubble: string
  swimmer: string
  jelly: string
  star: string
}

const FALLBACK_PALETTES: Record<IntroTheme, EcoPalette> = {
  dark: {
    bgTop: '#050a14',
    bgBot: '#091d2b',
    kelp1: 'rgba(52, 211, 153, 0.32)',
    kelp2: 'rgba(56, 189, 248, 0.28)',
    kelp3: 'rgba(86, 101, 233, 0.3)',
    full1: '#34d399',
    full2: '#38bdf8',
    full3: '#5665e9',
    bubble: 'rgba(125, 211, 252, 0.45)',
    swimmer: '#60a5fa',
    jelly: '#5eead4',
    star: 'rgba(224, 242, 254, 0.52)',
  },
  light: {
    bgTop: '#eef6fb',
    bgBot: '#d9edf5',
    kelp1: 'rgba(13, 148, 136, 0.34)',
    kelp2: 'rgba(37, 99, 235, 0.28)',
    kelp3: 'rgba(86, 101, 233, 0.28)',
    full1: '#0f766e',
    full2: '#2563eb',
    full3: '#4f5fe6',
    bubble: 'rgba(14, 116, 144, 0.36)',
    swimmer: '#2563eb',
    jelly: '#0d9488',
    star: 'rgba(15, 118, 110, 0.28)',
  },
  cyber: {
    bgTop: '#060516',
    bgBot: '#100b30',
    kelp1: 'rgba(56, 189, 248, 0.34)',
    kelp2: 'rgba(168, 85, 247, 0.3)',
    kelp3: 'rgba(52, 211, 153, 0.28)',
    full1: '#22d3ee',
    full2: '#a855f7',
    full3: '#34d399',
    bubble: 'rgba(192, 132, 252, 0.48)',
    swimmer: '#f472b6',
    jelly: '#38bdf8',
    star: 'rgba(233, 213, 255, 0.58)',
  },
}

export function readEcoPalette(host: Element | null, theme: IntroTheme): EcoPalette {
  const fallback = FALLBACK_PALETTES[theme]
  if (typeof window === 'undefined' || typeof getComputedStyle !== 'function') {
    return fallback
  }
  const el = host?.closest?.('.intro-page') ?? document.documentElement
  const styles = getComputedStyle(el)
  const get = (prop: string, def: string) => styles.getPropertyValue(prop).trim() || def
  return {
    bgTop: get('--wao-intro-eco-bg-top', fallback.bgTop),
    bgBot: get('--wao-intro-eco-bg-bot', fallback.bgBot),
    kelp1: get('--wao-intro-eco-kelp-1', fallback.kelp1),
    kelp2: get('--wao-intro-eco-kelp-2', fallback.kelp2),
    kelp3: get('--wao-intro-eco-kelp-3', fallback.kelp3),
    full1: get('--wao-intro-eco-full-1', fallback.full1),
    full2: get('--wao-intro-eco-full-2', fallback.full2),
    full3: get('--wao-intro-eco-full-3', fallback.full3),
    bubble: get('--wao-intro-eco-bubble', fallback.bubble),
    swimmer: get('--wao-intro-eco-swimmer', fallback.swimmer),
    jelly: get('--wao-intro-eco-jelly', fallback.jelly),
    star: get('--wao-intro-eco-star', fallback.star),
  }
}

export function drawPixelFrond(
  ctx: CanvasRenderingContext2D,
  baseX: number,
  baseY: number,
  height: number,
  px: number,
  phase: number,
  timeMs: number,
  color: string,
  alpha = 0.9,
) {
  if (height < px * 2) return
  const segs = Math.max(3, Math.floor(height / px))
  ctx.save()
  ctx.globalAlpha = alpha
  ctx.fillStyle = color
  const block = Math.max(2, px - 1)
  for (let i = 0; i < segs; i++) {
    const frac = i / segs
    const sway = Math.sin(timeMs * 0.0012 + phase + frac * 2.5) * (4 + frac * 14)
    const x = Math.round((baseX + sway) / px) * px
    const y = Math.round((baseY - i * px) / px) * px
    ctx.fillRect(x, y, block, block)
    if (i > 2 && i % 3 === 1) {
      const side = (i % 2 === 0 ? 1 : -1) * px
      ctx.fillRect(x + side, y, block, block)
    }
  }
  ctx.restore()
}

export function drawPixelFish(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  px: number,
  facingRight: boolean,
  color: string,
  alpha: number,
) {
  const gx = Math.round(x / px) * px
  const gy = Math.round(y / px) * px
  const b = Math.max(2, px - 1)
  ctx.save()
  ctx.globalAlpha = alpha
  ctx.fillStyle = color
  // 3x1 main body + dorsal fin
  ctx.fillRect(gx, gy, px * 3 - 1, b)
  ctx.fillRect(gx + px, gy - px, b, b)
  // Tail
  const tailX = facingRight ? gx - px : gx + px * 3
  ctx.fillRect(tailX, gy - px, b, b)
  ctx.fillRect(tailX, gy + px, b, b)
  ctx.restore()
}

export function drawPixelJelly(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  px: number,
  timeMs: number,
  phase: number,
  color: string,
  alpha: number,
) {
  const gx = Math.round(x / px) * px
  const gy = Math.round(y / px) * px
  const b = Math.max(2, px - 1)
  const drift = Math.sin(timeMs * 0.002 + phase) > 0 ? px : 0
  ctx.save()
  ctx.globalAlpha = alpha
  ctx.fillStyle = color
  // Dome
  ctx.fillRect(gx + px, gy - px, px * 2 - 1, b)
  ctx.fillRect(gx, gy, px * 4 - 1, b)
  // Tentacles
  ctx.globalAlpha = alpha * 0.72
  ctx.fillRect(gx + px * 0 + drift * 0.5, gy + px, b, b)
  ctx.fillRect(gx + px * 2 - drift * 0.5, gy + px, b, b)
  ctx.fillRect(gx + px * 3 + drift * 0.5, gy + px, b, b)
  ctx.fillRect(gx + px * 1, gy + px * 2, b, b)
  ctx.fillRect(gx + px * 3, gy + px * 2, b, b)
  ctx.restore()
}
