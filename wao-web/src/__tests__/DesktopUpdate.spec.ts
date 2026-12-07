import { mount } from '@vue/test-utils'
import { expect, it, vi } from 'vitest'
import DesktopUpdate from '@/components/nav/DesktopUpdate.vue'

vi.mock('ant-design-vue', () => ({
  Popover: { template: '<div><slot/><slot name="content"/></div>' },
}))
it('顶栏只在验签完成后展示当前版本，关闭不会升级，重启显式触发', async () => {
  const restartUpdate = vi.fn()
  const host = { update: { phase: 'checking', version: '2.0.1', notes: '优化使用体验', message: '' }, restartUpdate } as unknown as NonNullable<Window['waoDesktop']>
  const view = mount(DesktopUpdate, { props: { host } })
  expect(view.find('button').exists()).toBe(false)
  await view.setProps({ host: { ...host, update: { ...host.update, phase: 'ready' } } })
  expect(view.get('.update-trigger').attributes('aria-expanded')).toBe('true')
  expect(view.text()).toContain('新版本已就绪')
  expect(view.text()).toContain('优化使用体验')
  await view.get('[aria-label="关闭更新提示"]').trigger('click')
  expect(view.get('.update-trigger').attributes('aria-expanded')).toBe('false')
  expect(restartUpdate).not.toHaveBeenCalled()
  await view.get('.restart').trigger('click')
  expect(restartUpdate).toHaveBeenCalledOnce()
  view.unmount()
})
