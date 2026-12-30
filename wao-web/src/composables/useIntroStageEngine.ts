import { onBeforeUnmount, onMounted, ref, type Ref } from 'vue'

export interface UseIntroStageEngineOptions {
  rootRef: Ref<HTMLElement | null>
  actCount: number
  isModalOpen: () => boolean
}

const DESKTOP_MIN_WIDTH = 1024
const SNAP_DURATION_MS = 720
const WHEEL_THRESHOLD_PX = 32
const WHEEL_RESET_MS = 160
const INERTIA_GAP_MS = 150
const INERTIA_SPIKE_RATIO = 1.48

function isEditableElement(el: Element | null): boolean {
  if (!el) return false
  const tag = el.tagName
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true
  return (el as HTMLElement).isContentEditable === true
}

function queryMedia(query: string): MediaQueryList | null {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return null
  return window.matchMedia(query)
}

function hasFinePointer(): boolean {
  const fine = queryMedia('(pointer: fine)')
  const coarse = queryMedia('(pointer: coarse)')
  if (fine?.matches) return true
  if (coarse?.matches) return false
  return true
}

export function useIntroStageEngine(options: UseIntroStageEngineOptions) {
  const activeActIndex = ref(0)
  const scrollProgress = ref(0)
  const scrollPercentLabel = ref('000%')
  const scrollSpeed = ref(0)
  const reducedMotion = ref(Boolean(queryMedia('(prefers-reduced-motion: reduce)')?.matches))
  const isDesktopViewport = ref(
    typeof window !== 'undefined' ? window.innerWidth >= DESKTOP_MIN_WIDTH : true,
  )

  let isAnimating = false
  let animEndAt = 0
  let animRafId = 0
  let wheelAcc = 0
  let wheelTimer: ReturnType<typeof setTimeout> | null = null
  let lastWheelAt = 0
  let lastDelta = 0
  let inertiaLock = false
  let lastScrollY = typeof window !== 'undefined' ? window.scrollY : 0
  let reducedMotionMql: MediaQueryList | null = null

  function getActElements(): HTMLElement[] {
    const root = options.rootRef.value
    if (!root) return []
    return Array.from(root.querySelectorAll<HTMLElement>('[data-act-index]'))
  }

  function canSnap(): boolean {
    if (typeof window === 'undefined') return false
    if (reducedMotion.value) return false
    if (options.isModalOpen()) return false
    if (window.innerWidth < DESKTOP_MIN_WIDTH) return false
    return hasFinePointer()
  }

  function smoothScrollTo(targetY: number, duration = SNAP_DURATION_MS) {
    if (typeof window === 'undefined') return
    if (animRafId) {
      cancelAnimationFrame(animRafId)
      animRafId = 0
    }
    const startY = window.scrollY
    const dist = targetY - startY
    if (Math.abs(dist) < 2) {
      isAnimating = false
      return
    }
    if (reducedMotion.value || duration <= 0) {
      isAnimating = false
      window.scrollTo(0, targetY)
      updateTelemetry()
      return
    }
    isAnimating = true
    inertiaLock = true
    const startTime = performance.now()
    animEndAt = startTime + duration

    const step = (now: number) => {
      const progress = Math.min(1, (now - startTime) / duration)
      const eased = 1 - Math.pow(1 - progress, 3)
      window.scrollTo(0, startY + dist * eased)
      if (progress < 1) {
        animRafId = requestAnimationFrame(step)
      } else {
        animRafId = 0
        isAnimating = false
      }
    }
    animRafId = requestAnimationFrame(step)
  }

  function jumpToAct(index: number) {
    const acts = getActElements()
    const maxIdx = Math.max(0, (acts.length || options.actCount) - 1)
    const clamped = Math.max(0, Math.min(maxIdx, index))
    activeActIndex.value = clamped
    const el = acts[clamped]
    if (!el || typeof window === 'undefined') return
    const top = Math.max(0, Math.round(el.getBoundingClientRect().top + window.scrollY))
    smoothScrollTo(top, SNAP_DURATION_MS)
  }

  function updateTelemetry() {
    if (typeof window === 'undefined') return
    const doc = document.documentElement
    const maxScroll = Math.max(1, doc.scrollHeight - window.innerHeight)
    const ratio = Math.max(0, Math.min(1, window.scrollY / maxScroll))
    scrollProgress.value = ratio
    scrollPercentLabel.value = `${String(Math.round(ratio * 100)).padStart(3, '0')}%`

    scrollSpeed.value = Math.min(28, Math.abs(window.scrollY - lastScrollY))
    lastScrollY = window.scrollY

    const acts = getActElements()
    if (!acts.length) return
    let best = 0
    let bestDist = Infinity
    const anchorOffset = window.innerHeight * 0.08
    for (let i = 0; i < acts.length; i++) {
      const rect = acts[i]!.getBoundingClientRect()
      const dist = Math.abs(rect.top - anchorOffset)
      if (dist < bestDist) {
        bestDist = dist
        best = i
      }
    }
    if (best !== activeActIndex.value) {
      activeActIndex.value = best
    }
  }

  function onWheel(e: WheelEvent) {
    if (!canSnap() || e.ctrlKey || e.shiftKey) return
    if (Math.abs(e.deltaX) > Math.abs(e.deltaY) * 0.85) return
    const target = e.target as Element | null
    if (target?.closest?.('.gallery-track, .showcase-tabs-scroll, [data-scroll-exempt]')) return

    const acts = getActElements()
    if (acts.length < 2) return

    const freeAct = acts.find((el) => el.dataset.actSnap === 'free') ?? acts[acts.length - 1]!
    const freeTop = freeAct.getBoundingClientRect().top + window.scrollY
    const y = window.scrollY
    const dir = e.deltaY > 0 ? 1 : e.deltaY < 0 ? -1 : 0
    if (dir === 0) return

    // Free scroll inside FAQ tail (only when layout coordinates are real)
    if (freeTop > 32) {
      if (y > freeTop + 8) return
      if (y >= freeTop - 16 && dir > 0) return
    }

    e.preventDefault()
    const now = performance.now()
    const dt = now - lastWheelAt
    const mag = Math.abs(e.deltaY)
    lastWheelAt = now

    if (inertiaLock) {
      const gapCleared = dt > INERTIA_GAP_MS && now > animEndAt
      const newFlick = now > animEndAt && mag > 20 && mag > lastDelta * INERTIA_SPIKE_RATIO
      lastDelta = mag
      if (gapCleared || newFlick) {
        inertiaLock = false
        wheelAcc = 0
      } else {
        return
      }
    }

    lastDelta = mag
    if (isAnimating || now < animEndAt) return

    if ((wheelAcc > 0 && dir < 0) || (wheelAcc < 0 && dir > 0)) {
      wheelAcc = 0
    }
    wheelAcc += e.deltaY
    if (wheelTimer) clearTimeout(wheelTimer)
    wheelTimer = setTimeout(() => {
      wheelAcc = 0
    }, WHEEL_RESET_MS)
    if (Math.abs(wheelAcc) < WHEEL_THRESHOLD_PX) return
    wheelAcc = 0

    let closest = 0
    let bestDist = Infinity
    for (let i = 0; i < acts.length; i++) {
      const dist = Math.abs(acts[i]!.getBoundingClientRect().top)
      if (dist < bestDist) {
        bestDist = dist
        closest = i
      }
    }
    const next = Math.max(0, Math.min(acts.length - 1, closest + dir))
    jumpToAct(next)
  }

  function onKeydown(e: KeyboardEvent) {
    if (!canSnap()) return
    if (isEditableElement(document.activeElement)) return
    if (e.metaKey || e.ctrlKey || e.altKey) return

    if (e.key === 'ArrowDown' || e.key === 'PageDown') {
      const acts = getActElements()
      const freeAct = acts.find((el) => el.dataset.actSnap === 'free')
      if (freeAct) {
        const freeTop = freeAct.getBoundingClientRect().top + window.scrollY
        if (freeTop > 32 && window.scrollY >= freeTop - 16) return
      }
      e.preventDefault()
      jumpToAct(activeActIndex.value + 1)
    } else if (e.key === 'ArrowUp' || e.key === 'PageUp') {
      const acts = getActElements()
      const freeAct = acts.find((el) => el.dataset.actSnap === 'free')
      if (freeAct) {
        const freeTop = freeAct.getBoundingClientRect().top + window.scrollY
        if (freeTop > 32 && window.scrollY > freeTop + 24) return
      }
      e.preventDefault()
      jumpToAct(activeActIndex.value - 1)
    } else if (e.key === 'Home') {
      e.preventDefault()
      jumpToAct(0)
    }
  }

  function onResize() {
    if (typeof window === 'undefined') return
    isDesktopViewport.value = window.innerWidth >= DESKTOP_MIN_WIDTH
    updateTelemetry()
  }

  function onReducedMotionChange(event: MediaQueryListEvent) {
    reducedMotion.value = event.matches
  }

  onMounted(() => {
    reducedMotionMql = queryMedia('(prefers-reduced-motion: reduce)')
    if (reducedMotionMql) {
      reducedMotion.value = reducedMotionMql.matches
      reducedMotionMql.addEventListener?.('change', onReducedMotionChange)
    }
    isDesktopViewport.value = window.innerWidth >= DESKTOP_MIN_WIDTH
    window.addEventListener('wheel', onWheel, { passive: false })
    window.addEventListener('keydown', onKeydown)
    window.addEventListener('scroll', updateTelemetry, { passive: true })
    window.addEventListener('resize', onResize, { passive: true })
    updateTelemetry()
  })

  onBeforeUnmount(() => {
    if (animRafId) cancelAnimationFrame(animRafId)
    if (wheelTimer) clearTimeout(wheelTimer)
    reducedMotionMql?.removeEventListener?.('change', onReducedMotionChange)
    window.removeEventListener('wheel', onWheel)
    window.removeEventListener('keydown', onKeydown)
    window.removeEventListener('scroll', updateTelemetry)
    window.removeEventListener('resize', onResize)
  })

  return {
    activeActIndex,
    scrollProgress,
    scrollPercentLabel,
    scrollSpeed,
    reducedMotion,
    isDesktopViewport,
    canSnap,
    jumpToAct,
    updateTelemetry,
  }
}
