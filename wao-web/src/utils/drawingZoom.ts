import './drawingZoom.css'
import type { AppState, ExcalidrawImperativeAPI } from '@excalidraw/excalidraw/types'

type View = Pick<AppState, 'scrollX' | 'scrollY' | 'zoom'>
const clamp = (value: number) => Math.max(0.1, Math.min(30, Math.round(value * 1e6) / 1e6))

// Preserve the scene point under the cursor, including when several wheel events
// with different anchors are received before the browser paints a frame.
function anchored(view: View, next: number, x: number, y: number): View {
  const shift = 1 / next - 1 / view.zoom.value
  return { zoom: { value: next as AppState['zoom']['value'] },
    scrollX: view.scrollX + x * shift, scrollY: view.scrollY + y * shift }
}

export function installDrawingZoom(host: HTMLElement, api: ExcalidrawImperativeAPI) {
  let frame = 0
  let settle: ReturnType<typeof setTimeout> | undefined
  let target: View | undefined
  let start: View | undefined
  let pinch: { value: number; x: number; y: number } | undefined
  let layer: HTMLCanvasElement | null = null
  let hitArea: HTMLCanvasElement | null = null
  let label: HTMLElement | null = null
  let animated = false
  let embeds: HTMLElement[] = []

  function finish(commit = true) {
    cancelAnimationFrame(frame)
    clearTimeout(settle)
    frame = 0
    const final = target
    target = start = pinch = undefined
    if (layer) {
      layer.style.removeProperty('transition')
      layer.style.removeProperty('transform')
      layer.style.removeProperty('transform-origin')
      layer.style.removeProperty('will-change')
    }
    for (const embed of embeds) {
      embed.style.removeProperty('translate')
      embed.style.removeProperty('scale')
      embed.style.removeProperty('transition')
    }
    embeds = []
    hitArea?.style.removeProperty('opacity')
    label?.removeAttribute('data-wao-zoom')
    layer = hitArea = label = null
    // Never pass the full AppState or elements through the editor for a viewport change.
    if (commit && final) api.updateScene({ appState: { ...final, shouldCacheIgnoreZoom: false } })
  }

  function paint() {
    frame = 0
    if (!target || !start) return
    if (!layer) {
      layer = host.querySelector('canvas.excalidraw__canvas.static')
      if (!layer) return finish()
      embeds = Array.from(host.querySelectorAll<HTMLElement>('.excalidraw__embeddable-container'))
      hitArea = host.querySelector('canvas.excalidraw__canvas.interactive')
      label = host.querySelector('.reset-zoom-button')
      // Keep the original pointer surface in place even when zooming out.
      if (hitArea) hitArea.style.opacity = '0'
      layer.style.transformOrigin = '0 0'
      layer.style.willChange = 'transform'
    }
    const z = target.zoom.value
    const dx = (target.scrollX - start.scrollX) * z
    const dy = (target.scrollY - start.scrollY) * z
    layer.style.transition = animated ? 'transform 130ms ease-out' : 'none'
    layer.style.transform = `translate3d(${dx}px,${dy}px,0) scale(${z / start.zoom.value})`
    // Individual transforms compose before the editor's own translate/scale.
    // Avoid replacing its transform or reloading a running iframe during a pinch.
    for (const embed of embeds) {
      embed.style.transition = animated ? 'translate 130ms ease-out, scale 130ms ease-out' : 'none'
      embed.style.translate = dx + 'px ' + dy + 'px'
      embed.style.scale = String(z / start.zoom.value)
    }
    label?.setAttribute('data-wao-zoom', Math.round(z * 100) + '%')
    // A native WebKit pinch has its own end event. Keep a watchdog for cancelled gestures.
    settle = setTimeout(finish, pinch ? 1200 : animated ? 145 : 85)
  }

  function queue(base: View, next: number, x: number, y: number, animate: boolean) {
    if (![next, x, y, base.scrollX, base.scrollY, base.zoom.value].every(Number.isFinite) || base.zoom.value <= 0) return
    clearTimeout(settle)
    start ??= { scrollX: base.scrollX, scrollY: base.scrollY, zoom: base.zoom }
    target = anchored(base, next, x, y)
    animated = animate && !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    if (!frame) frame = requestAnimationFrame(paint)
  }

  // WKWebView sends GestureEvents instead of the ctrl-wheel stream used by Chromium.
  function gesture(event: Event) {
    const e = event as MouseEvent & { scale: number }
    if (e.type === 'gesturestart') {
      if (!(e.target instanceof HTMLCanvasElement) || navigator.maxTouchPoints > 1) return
      const state = api.getAppState()
      if (state.isLoading || state.editingTextElement || state.newElement) return
      if (!Number.isFinite(e.clientX) || !Number.isFinite(e.clientY)) return
      pinch = { value: (target ?? state).zoom.value, x: e.clientX - state.offsetLeft, y: e.clientY - state.offsetTop }
    }
    if (!pinch) return
    e.preventDefault()
    e.stopPropagation()
    if (e.type === 'gestureend') return finish()
    if (e.type === 'gesturechange' && Number.isFinite(e.scale) && e.scale > 0) {
      queue(target ?? api.getAppState(), clamp(pinch.value * e.scale), pinch.x, pinch.y, false)
    }
  }

  function zoom(event: MouseEvent, action: 'in' | 'out' | 'reset' | 'wheel') {
    const state = api.getAppState()
    if (state.isLoading || state.editingTextElement || state.newElement || event.buttons) return
    const wheel = action === 'wheel'
    const x = wheel ? event.clientX - state.offsetLeft : state.width / 2
    const y = wheel ? event.clientY - state.offsetTop : state.height / 2
    const base = target ?? state
    const z = base.zoom.value
    const delta = wheel ? (event as WheelEvent).deltaY : 0
    const next = clamp(wheel
      ? z - Math.sign(delta) * (Math.min(10, Math.abs(delta)) / 100 +
          Math.log10(Math.max(1, z)) * Math.min(1, Math.abs(delta) / 20))
      : action === 'reset' ? 1 : z + (action === 'in' ? 0.1 : -0.1))
    event.preventDefault()
    event.stopPropagation()
    if (next === z) return
    queue(base, next, x, y, !wheel)
  }

  function click(event: MouseEvent) {
    const button = event.target instanceof Element && event.target.closest('.zoom-button')
    if (!button) return
    if (button.matches('.zoom-in-button')) zoom(event, 'in')
    else if (button.matches('.zoom-out-button')) zoom(event, 'out')
    else if (button.matches('.reset-zoom-button')) zoom(event, 'reset')
  }
  function wheel(event: WheelEvent) {
    if (pinch) {
      event.preventDefault()
      event.stopPropagation()
      return
    }
    if ((event.metaKey || event.ctrlKey) && event.target instanceof HTMLCanvasElement && event.cancelable)
      zoom(event, 'wheel')
    else if (target) finish()
  }
  function interrupt(event: Event) {
    if (event.target instanceof Element && event.target.closest('.zoom-button')) return
    if (target) finish()
  }
  const gestures = ['gesturestart', 'gesturechange', 'gestureend']
  for (const type of gestures) host.addEventListener(type, gesture, { capture: true, passive: false })
  host.addEventListener('click', click, true)
  host.addEventListener('wheel', wheel, { capture: true, passive: false })
  host.addEventListener('pointerdown', interrupt, true)
  host.addEventListener('keydown', interrupt, true)
  return () => {
    finish(false)
    for (const type of gestures) host.removeEventListener(type, gesture, true)
    host.removeEventListener('click', click, true)
    host.removeEventListener('wheel', wheel, true)
    host.removeEventListener('pointerdown', interrupt, true)
    host.removeEventListener('keydown', interrupt, true)
  }
}
