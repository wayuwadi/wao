let activeDetachCancel: (() => void) | null = null
const activeSuppressCleanups = new WeakMap<HTMLElement, () => void>()

/** Use pointer capture so a drop outside the WebView never exports a file or its ID. */
export function startDrawingDetach(event: PointerEvent, detach: () => void) {
  if (!window.waoDesktop?.drawingWindow || event.button !== 0 || event.ctrlKey ||
    event.pointerType === 'touch' || !(event.currentTarget instanceof HTMLElement)) return
  const button = event.currentTarget
  if (activeDetachCancel) activeDetachCancel()
  activeSuppressCleanups.get(button)?.()
  const { pointerId, clientX, clientY } = event
  button.setPointerCapture(pointerId)
  const controller = new AbortController()
  const options = { capture: true, signal: controller.signal }
  let suppressTimer: ReturnType<typeof setTimeout> | undefined
  let suppressListener: ((click: MouseEvent) => void) | undefined
  const clearSuppress = () => {
    if (suppressTimer !== undefined) {
      clearTimeout(suppressTimer)
      suppressTimer = undefined
    }
    if (suppressListener) {
      button.removeEventListener('click', suppressListener, true)
      suppressListener = undefined
    }
    if (activeSuppressCleanups.get(button) === clearSuppress) {
      activeSuppressCleanups.delete(button)
    }
  }
  const cancel = () => {
    if (activeDetachCancel === cancel) activeDetachCancel = null
    clearSuppress()
    controller.abort()
    button.removeAttribute('data-detaching')
    if (button.hasPointerCapture(pointerId)) button.releasePointerCapture(pointerId)
  }
  activeDetachCancel = cancel
  const outside = (e: PointerEvent) =>
    Math.hypot(e.clientX - clientX, e.clientY - clientY) > 6 &&
    (e.clientX < 0 || e.clientX >= window.innerWidth || e.clientY < 0 || e.clientY >= window.innerHeight ||
      Math.abs(e.clientY - clientY) > 44)
  window.addEventListener('pointermove', e => {
    if (e.pointerId === pointerId) button.toggleAttribute('data-detaching', outside(e))
  }, options)
  window.addEventListener('pointerup', e => {
    if (e.pointerId !== pointerId) return
    cancel()
    if (!outside(e)) return
    // Pointer capture also routes the subsequent click to the original button.
    const suppress = (click: MouseEvent) => {
      click.preventDefault()
      click.stopImmediatePropagation()
      clearSuppress()
    }
    suppressListener = suppress
    activeSuppressCleanups.set(button, clearSuppress)
    button.addEventListener('click', suppress, { capture: true, once: true })
    suppressTimer = setTimeout(clearSuppress, 0)
    detach()
  }, options)
  button.addEventListener('lostpointercapture', cancel, options)
  window.addEventListener('pointercancel', e => { if (e.pointerId === pointerId) cancel() }, options)
  window.addEventListener('blur', cancel, options)
  window.addEventListener('keydown', e => { if (e.key === 'Escape') cancel() }, options)
}
