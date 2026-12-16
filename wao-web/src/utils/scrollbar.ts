import type { ObjectDirective } from 'vue'

const cleanup = new WeakMap<HTMLElement, () => void>()

/** Keep each pane's native scrollbar gutter stable, even while its thumb is hidden. */
export const vScrollIndicator: ObjectDirective<HTMLElement> = {
  mounted(el) {
    let timeout: number | undefined
    const idle = () => { el.dataset.scrollIndicator = 'idle' }
    function onScroll() {
      el.dataset.scrollIndicator = 'active'
      window.clearTimeout(timeout)
      timeout = window.setTimeout(idle, 650)
    }
    idle()
    el.addEventListener('scroll', onScroll, { passive: true })
    cleanup.set(el, () => {
      window.clearTimeout(timeout)
      el.removeEventListener('scroll', onScroll)
      delete el.dataset.scrollIndicator
    })
  },
  unmounted(el) {
    cleanup.get(el)?.()
    cleanup.delete(el)
  },
}
