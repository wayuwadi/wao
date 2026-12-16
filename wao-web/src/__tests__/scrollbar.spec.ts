import { mount } from '@vue/test-utils'
import { afterEach, expect, it, vi } from 'vitest'
import { vScrollIndicator } from '@/utils/scrollbar'

afterEach(() => { vi.useRealTimers() })

it('仅滚动的栏显示滑块，连续滚动时重新计时，卸载清理计时器', async () => {
  vi.useFakeTimers()
  const wrapper = mount({
    directives: { scrollIndicator: vScrollIndicator },
    template: '<div v-scroll-indicator><section v-scroll-indicator /></div>',
  })
  const pane = wrapper.get('section')
  const state = () => pane.attributes('data-scroll-indicator')
  await pane.trigger('mouseenter')
  expect(state()).toBe('idle')
  pane.element.dispatchEvent(new Event('scroll'))
  expect(state()).toBe('active')
  expect(wrapper.attributes('data-scroll-indicator')).toBe('idle')
  vi.advanceTimersByTime(500)
  pane.element.dispatchEvent(new Event('scroll'))
  vi.advanceTimersByTime(500)
  expect(state()).toBe('active')
  vi.advanceTimersByTime(200)
  expect(state()).toBe('idle')
  pane.element.dispatchEvent(new Event('scroll'))
  wrapper.unmount()
  expect(vi.getTimerCount()).toBe(0)
})
