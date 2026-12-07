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
  let animation: { from: View; start: number; x: number; y: number } | undefined
  let cached = false

  function finish() {
    cancelAnimationFrame(frame)
    clearTimeout(settle)
    frame = 0
    target = animation = undefined
    if (cached) api.updateScene({ appState: { shouldCacheIgnoreZoom: false } })
    cached = false
  }

  function paint(now: number) {
    frame = 0
    if (!target) return
    let view = target
    if (animation) {
      const { start, from, x, y } = animation
      const t = Math.min(1, Math.max(0, (now - start) / 145))
      if (t < 1) {
        const ratio = target.zoom.value / from.zoom.value
        view = anchored(from, from.zoom.value * ratio ** (1 - (1 - t) ** 3), x, y)
        frame = requestAnimationFrame(paint)
      }
    }
    // Only move the viewport. Reuse Excalidraw's rasterized elements until idle.
    cached = true
    api.updateScene({ appState: { ...view, shouldCacheIgnoreZoom: true } })
    if (!frame) {
      target = animation = undefined
      settle = setTimeout(finish, 105)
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
    clearTimeout(settle)
    target = anchored(base, next, x, y)
    animation = wheel || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
      ? undefined : { from: state, start: performance.now(), x, y }
    if (!frame) frame = requestAnimationFrame(paint)
  }

  function click(event: MouseEvent) {
    const button = event.target instanceof Element && event.target.closest('.zoom-button')
    if (!button) return
    if (button.matches('.zoom-in-button')) zoom(event, 'in')
    else if (button.matches('.zoom-out-button')) zoom(event, 'out')
    else if (button.matches('.reset-zoom-button')) zoom(event, 'reset')
  }
  function wheel(event: WheelEvent) {
    if ((event.metaKey || event.ctrlKey) && event.target instanceof HTMLCanvasElement && event.cancelable)
      zoom(event, 'wheel')
    else if (cached || frame) finish()
  }
  function interrupt(event: Event) {
    if (event.target instanceof Element && event.target.closest('.zoom-button')) return
    if (frame || cached) finish()
  }
  host.addEventListener('click', click, true)
  host.addEventListener('wheel', wheel, { capture: true, passive: false })
  host.addEventListener('pointerdown', interrupt, true)
  host.addEventListener('keydown', interrupt, true)
  return () => {
    cancelAnimationFrame(frame)
    clearTimeout(settle)
    host.removeEventListener('click', click, true)
    host.removeEventListener('wheel', wheel, true)
    host.removeEventListener('pointerdown', interrupt, true)
    host.removeEventListener('keydown', interrupt, true)
  }
}
