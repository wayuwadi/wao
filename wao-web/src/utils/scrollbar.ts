import type { ObjectDirective } from 'vue'

const cleanup = new WeakMap<HTMLElement, () => void>()

/** Keep each pane's native scrollbar gutter stable, even while its thumb is hidden. */
export const vScrollIndicator: ObjectDirective<HTMLElement, number | undefined> = {
  mounted(el, binding) {
    let timeout: number | undefined
    const delay = typeof binding.value === 'number' && binding.value > 0 ? binding.value : 650
    const idle = () => { el.dataset.scrollIndicator = 'idle' }
    function onScroll() {
      el.dataset.scrollIndicator = 'active'
      window.clearTimeout(timeout)
      timeout = window.setTimeout(idle, delay)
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
