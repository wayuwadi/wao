import { mount } from '@vue/test-utils'
import { afterEach, expect, it, vi } from 'vitest'
import DesktopUpdate from '@/components/nav/DesktopUpdate.vue'

vi.mock('ant-design-vue', () => ({
  Popover: { name: 'Popover', props: ['open'], template: '<div><slot/><slot v-if="open" name="content"/></div>' },
}))
afterEach(() => { vi.useRealTimers() })

it('新版本就绪才显示侧栏按钮，提示自动收起后仍可一键升级', async () => {
  vi.useFakeTimers()
  const restartUpdate = vi.fn()
  const host = { update: { phase: 'checking', version: '2.0.1', notes: '优化使用体验', message: '' }, restartUpdate } as unknown as NonNullable<Window['waoDesktop']>
  const view = mount(DesktopUpdate, { props: { host, compact: true } })
  expect(view.find('button').exists()).toBe(false)
  await view.setProps({ host: { ...host, update: { ...host.update, phase: 'ready' } } })
  expect(view.text()).toContain('优化使用体验')
  const trigger = view.get('button')
  expect(trigger.attributes('aria-label')).toBe('重启并升级到 2.0.1')
  expect(trigger.text()).toBe('')
  await vi.advanceTimersByTimeAsync(8000)
  expect(view.find('[role="status"]').exists()).toBe(false)
  expect(restartUpdate).not.toHaveBeenCalled()
  await trigger.trigger('click')
  expect(restartUpdate).toHaveBeenCalledOnce()
  await view.setProps({ compact: false })
  expect(trigger.text()).toBe('重启并升级')
  await view.setProps({ host: { ...host, update: { ...host.update, phase: 'installing' } } })
  expect(view.find('button').exists()).toBe(false)
  view.unmount()
})

it('同一个版本更新提示文案时保留原箭头，换版本后重新提示', async () => {
  const host = { update: { phase: 'ready', version: '2.0.1', notes: '', message: '' }, restartUpdate: vi.fn() } as unknown as NonNullable<Window['waoDesktop']>
  const view = mount(DesktopUpdate, { props: { host, compact: false } })
  const arrow = view.get('button svg').element
  await view.setProps({ host: { ...host, update: { ...host.update, notes: '已有更新' } } })
  expect(view.get('button svg').element).toBe(arrow)
  await view.setProps({ host: { ...host, update: { ...host.update, version: '2.0.2' } } })
  expect(view.get('button svg').element).not.toBe(arrow)
  expect(view.findAll('button')).toHaveLength(1)
  expect(host.restartUpdate).not.toHaveBeenCalled()
  view.unmount()
})

it('界面热更复用保存入口并显示资源版本', async () => {
  const restartUpdate = vi.fn()
  const host = { update: { kind: 'ui', phase: 'ready', version: 'UI 43', notes: '界面更新已就绪', message: '' }, restartUpdate } as unknown as NonNullable<Window['waoDesktop']>
  const view = mount(DesktopUpdate, { props: { host, compact: false } })
  expect(view.get('button').attributes('aria-label')).toBe('保存并刷新到 UI 43')
  await view.get('button').trigger('click')
  expect(restartUpdate).toHaveBeenCalledOnce()
  view.unmount()
})

it.each([1, 2, 100])('收起侧栏时只显示箭头，展开和聚焦仍可查看落后的 %i 个版本', async (behind) => {
  const host = {
    update: { phase: 'available', version: '2.0.1', behind, notes: '', message: '' },
    restartUpdate: vi.fn(),
  } as unknown as NonNullable<Window['waoDesktop']>
  const view = mount(DesktopUpdate, { props: { host, compact: true } })
  const button = view.get('button')
  expect(button.find('svg').exists()).toBe(true)
  expect(button.text()).toBe('')
  expect(button.attributes('aria-label')).toContain(`落后 ${behind} 个版本`)
  await view.setProps({ compact: false })
  expect(button.text()).toBe(`立即升级 · ${behind} 个版本`)
  expect(host.restartUpdate).not.toHaveBeenCalled()
  view.unmount()
})

it('可在按下升级前查看版本差距和更新列表，构建中不重复触发', async () => {
  const restartUpdate = vi.fn()
  const update = { phase: 'available', current: '2.0.0-alpha.10', version: '2.0.0-alpha.12', behind: 2,
    changes: ['优化小记工具', '修复聊天滚动'], notes: '', message: '' }
  const host = { update, restartUpdate } as unknown as NonNullable<Window['waoDesktop']>
  const view = mount(DesktopUpdate, { props: { host, compact: true } })
  view.getComponent({ name:'Popover' }).vm.$emit('open-change', true)
  await view.vm.$nextTick()
  expect(view.text()).toContain('后台准备中 · 落后 2 个版本')
  expect(view.findAll('li').map(item => item.text())).toEqual(update.changes)
  expect(restartUpdate).not.toHaveBeenCalled()
  await view.get('button').trigger('click')
  await view.setProps({ host: { ...host, update: { ...update, phase: 'building' } } })
  expect(view.get('button').attributes('aria-busy')).toBe('true')
  await view.get('button').trigger('click')
  expect(restartUpdate).toHaveBeenCalledOnce()
  view.unmount()
})

it('构建时显示实际阶段和累计时间，提示收起后重开不会重复请求，结束后停止计时', async () => {
  vi.useFakeTimers()
  const restartUpdate = vi.fn()
  const host = { update: {
    phase: 'building', buildStartedAt: Date.now() - 61_000, buildStage: 'sync',
    current: '2.0.1', version: '2.0.2', behind: 1, notes: '', message: '',
  }, restartUpdate } as unknown as NonNullable<Window['waoDesktop']>
  const view = mount(DesktopUpdate, { props: { host, compact: true } })
  const trigger = view.get('button')
  expect(trigger.text()).toContain('同步中')
  expect(trigger.text()).toContain('01:01')
  expect(view.get('[aria-current="step"]').text()).toBe('同步')
  expect(view.find('.ri-loader-4-line').exists()).toBe(false)
  await vi.advanceTimersByTimeAsync(5000)
  expect(view.find('[role="status"]').exists()).toBe(false)
  expect(trigger.text()).toContain('01:06')
  await view.setProps({ host: { ...host, update: { ...host.update, buildStage: 'check' } } })
  expect(trigger.text()).toContain('检查中')
  expect(view.find('[role="status"]').exists()).toBe(false)
  await trigger.trigger('click')
  for (const buildStage of ['waiting', 'check', 'package', 'verify'] as const) {
    await view.setProps({ host: { ...host, update: { ...host.update, buildStage } } })
    if (buildStage === 'waiting') {
      expect(view.get('[role="status"]').text()).toContain('等待已有构建')
      expect(view.find('ol').exists()).toBe(false)
    } else {
      expect(view.findAll('[aria-current="step"]')).toHaveLength(1)
      expect(view.findAll('.done')).toHaveLength({ check: 1, package: 2, verify: 3 }[buildStage])
    }
    expect(view.text()).not.toContain('%')
  }
  expect(restartUpdate).not.toHaveBeenCalled()
  await trigger.trigger('keydown.esc')
  expect(view.find('[role="status"]').exists()).toBe(false)
  await view.setProps({ host: { ...host, update: { ...host.update, phase: 'available', problem: '构建失败' } } })
  expect(view.get('[role="alert"]').text()).toBe('构建失败')
  expect(view.find('.elapsed').exists()).toBe(false)
  await trigger.trigger('click')
  expect(restartUpdate).toHaveBeenCalledOnce()
  view.unmount()
  expect(vi.getTimerCount()).toBe(0)
})

it('后台准备好后展示可直接重启，不会主动安装', async () => {
  const restartUpdate = vi.fn()
  const update = { phase: 'available', current: '2.0.0-alpha.10', version: '2.0.0-alpha.12', behind: 2, notes: '', message: '' }
  const host = { update, restartUpdate } as unknown as NonNullable<Window['waoDesktop']>
  const view = mount(DesktopUpdate, { props: { host, compact: true } })
  await view.setProps({ host: { ...host, update: { ...host.update, phase: 'ready' } } })
  view.getComponent({ name: 'Popover' }).vm.$emit('open-change', true)
  await view.vm.$nextTick()
  expect(view.text()).toContain('更新已就绪')
  expect(view.text()).toContain('点击后直接关闭并升级重启，无需等待构建。')
  expect(view.text()).not.toContain('点击后保存当前工作并重启')
  expect(view.get('button').attributes('aria-label')).toContain('重启并升级')
  expect(restartUpdate).not.toHaveBeenCalled()
  await view.get('button').trigger('click')
  expect(restartUpdate).toHaveBeenCalledOnce()
  view.unmount()
})

it('每条更新带 commit 时间和作者时采用双列对齐展示（含娃哥/娃弟映射），无元信息时保持纯列表', async () => {
  vi.useFakeTimers()
  const now = new Date(2026, 11, 18, 22, 16)
  vi.setSystemTime(now)
  const sameYearSec = Math.floor(new Date(2026, 11, 18, 21, 50).getTime() / 1000)
  const lastYearSec = Math.floor(new Date(2025, 11, 30, 9, 15).getTime() / 1000)
  const host = {
    update: {
      phase: 'ready',
      current: '2.0.0-alpha.1720',
      version: '2.0.0-alpha.1725',
      behind: 3,
      changes: ['升级首页为方向 A 昼夜留白布局', '精简飞书风格日程编辑卡片', '开源贡献者优化'],
      changeTimes: [sameYearSec, lastYearSec, sameYearSec],
      changeAuthors: ['wage', '娃弟', 'alice'],
      notes: '',
      message: '',
    },
    restartUpdate: vi.fn(),
  } as unknown as NonNullable<Window['waoDesktop']>
  const view = mount(DesktopUpdate, { props: { host, compact: true } })
  view.getComponent({ name: 'Popover' }).vm.$emit('open-change', true)
  await view.vm.$nextTick()

  const list = view.get('ul[aria-label="最近更新"]')
  expect(list.classes()).toContain('with-times')
  const times = list.findAll('time.change-time')
  expect(times).toHaveLength(3)
  expect(times[0]!.text()).toBe('12-18 21:50')
  expect(times[0]!.attributes('title')).toBe('2026-12-18 21:50')
  expect(times[1]!.text()).toBe('25-12-30')
  expect(times[1]!.attributes('title')).toBe('2025-12-30 09:15')

  const authors = list.findAll('.change-author')
  expect(authors.map(node => node.text())).toEqual(['娃哥', '娃弟', 'alice'])
  expect(authors[0]!.attributes('title')).toBe('wage')

  expect(list.findAll('.change-title').map(node => node.text())).toEqual([
    '升级首页为方向 A 昼夜留白布局',
    '精简飞书风格日程编辑卡片',
    '开源贡献者优化',
  ])

  await view.setProps({
    host: { ...host, update: { ...host.update, changeTimes: undefined, changeAuthors: undefined } },
  })
  expect(view.get('ul[aria-label="最近更新"]').classes()).not.toContain('with-times')
  expect(view.find('time.change-time').exists()).toBe(false)
  expect(view.find('.change-author').exists()).toBe(false)
  view.unmount()
})
