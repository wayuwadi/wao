/** Use pointer capture so a drop outside the WebView never exports a file or its ID. */
export function startDrawingDetach(event: PointerEvent, detach: () => void) {
  if (!window.waoDesktop?.drawingWindow || event.button !== 0 || event.ctrlKey ||
    event.pointerType === 'touch' || !(event.currentTarget instanceof HTMLElement)) return
  const button = event.currentTarget
  const { pointerId, clientX, clientY } = event
  button.setPointerCapture(pointerId)
  const controller = new AbortController()
  const options = { capture: true, signal: controller.signal }
  const cancel = () => {
    controller.abort()
    button.removeAttribute('data-detaching')
    if (button.hasPointerCapture(pointerId)) button.releasePointerCapture(pointerId)
  }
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
    const suppress = (click: MouseEvent) => { click.preventDefault(); click.stopImmediatePropagation() }
    button.addEventListener('click', suppress, { capture: true, once: true })
    setTimeout(() => button.removeEventListener('click', suppress, true), 0)
    detach()
  }, options)
  button.addEventListener('lostpointercapture', cancel, options)
  window.addEventListener('pointercancel', e => { if (e.pointerId === pointerId) cancel() }, options)
  window.addEventListener('blur', cancel, options)
  window.addEventListener('keydown', e => { if (e.key === 'Escape') cancel() }, options)
}
