import type { AppState } from '@excalidraw/excalidraw/types'

type Viewport = Pick<AppState, 'scrollX' | 'scrollY' | 'zoom'>

function valid(view: Viewport | null): view is Viewport {
  return !!view && Number.isFinite(view.scrollX) && Number.isFinite(view.scrollY) &&
    Number.isFinite(view.zoom?.value) && view.zoom.value >= 0.1 && view.zoom.value <= 30
}

export function drawingViewport(scope: string) {
  const key = 'wao:drawing-viewport:' + scope
  let last: Viewport | undefined
  try {
    const raw = window.waoDesktop
      ? localStorage.getItem(key) ?? sessionStorage.getItem(key)
      : sessionStorage.getItem(key) ?? localStorage.getItem(key)
    const stored = JSON.parse(raw ?? 'null')
    if (valid(stored)) last = { scrollX: stored.scrollX, scrollY: stored.scrollY, zoom: { value: stored.zoom.value } }
  } catch { /* A missing or unreadable preference uses the normal initial view. */ }
  const initial = last
  let pending: ReturnType<typeof setTimeout> | undefined

  function flush() {
    if (pending === undefined) return
    clearTimeout(pending)
    pending = undefined
    const raw = JSON.stringify(last)
    try { localStorage.setItem(key, raw) } catch { /* optional across windows */ }
    try { sessionStorage.setItem(key, raw) } catch { /* Drawing remains available without storage. */ }
  }

  function track(view: Viewport) {
    if (!valid(view) || (last?.scrollX === view.scrollX && last.scrollY === view.scrollY && last.zoom.value === view.zoom.value)) return
    last = { scrollX: view.scrollX, scrollY: view.scrollY, zoom: { value: view.zoom.value } }
    pending ??= setTimeout(flush, 150)
  }

  return { initial, track, flush }
}
