import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import DesktopUpdate from '@/components/nav/DesktopUpdate.vue'
import ProjectNotificationSettingsPanel from '@/components/settings/ProjectNotificationSettingsPanel.vue'
import TianrenVisualCard from '@/components/tianren/TianrenVisualCard.vue'
import { useDataStore } from '@/stores/data'
import * as tianrenApi from '@/api/tianren'

vi.mock('ant-design-vue', () => ({
  Popover: {
    name: 'Popover',
    props: ['open'],
    template: '<div><slot /><slot v-if="open" name="content" /></div>',
  },
}))

vi.mock('@/api/tianren', () => ({
  fetchTianrenVisual: vi.fn(),
  fetchTianrenImage: vi.fn(),
  generateTianrenImage: vi.fn(),
}))

const TARGET_FILES = [
  '../QuickLinks.vue',
  '../DesktopUpdate.vue',
  '../../settings/ProjectNotificationSettingsPanel.vue',
  '../../tianren/TianrenVisualCard.vue',
  '../../../views/DesktopPetView.vue',
] as const

function readComponentSource(relativePath: string): string {
  return readFileSync(resolve(__dirname, relativePath), 'utf8')
}

function extractStyleBlocks(source: string): string {
  const matches = source.match(/<style\b[^>]*>[\s\S]*?<\/style>/gi) ?? []
  return matches.join('\n')
}

describe('E83 快捷导航、桌面更新、项目通知与桌宠小窗纯净守卫 (#NAVPET-01)', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
  })

  afterEach(() => {
    vi.clearAllMocks()
    vi.useRealTimers()
    document.body.innerHTML = ''
  })

  it('5 个目标组件源码严格满足 0 infinite、0 backdrop-filter 与 0 will-change', () => {
    for (const rel of TARGET_FILES) {
      const source = readComponentSource(rel)
      const style = extractStyleBlocks(source)

      expect(style, `${rel} 不得包含 infinite 动画`).not.toMatch(/\binfinite\b/i)
      expect(source, `${rel} 不得包含 backdrop-filter`).not.toMatch(/backdrop-filter/i)
      expect(style, `${rel} 不得包含 will-change`).not.toMatch(/will-change/i)
    }
  })

  it('已彻底清除 4 处历史无限动画 keyframes 与旋转类', () => {
    expect(readComponentSource('../QuickLinks.vue')).not.toContain('ql-spin')
    expect(readComponentSource('../DesktopUpdate.vue')).not.toContain('update-scan')
    expect(readComponentSource('../../settings/ProjectNotificationSettingsPanel.vue')).not.toContain('@keyframes spin')
    expect(readComponentSource('../../tianren/TianrenVisualCard.vue')).not.toContain('@keyframes spin')
  })

  it('DesktopUpdate 弹层提供单焦点主按钮与中性稍后按钮，可触发升级或收起', async () => {
    const restartUpdate = vi.fn()
    const host = {
      update: {
        phase: 'ready',
        current: '2.0.10',
        version: '2.0.11',
        behind: 1,
        changes: ['清零无限动画'],
        notes: '',
        message: '',
      },
      restartUpdate,
    } as unknown as NonNullable<Window['waoDesktop']>

    const wrapper = mount(DesktopUpdate, { props: { host, compact: false } })
    wrapper.getComponent({ name: 'Popover' }).vm.$emit('open-change', true)
    await wrapper.vm.$nextTick()

    const primary = wrapper.get('.update-action-primary')
    const later = wrapper.get('.update-action-later')
    expect(primary.text()).toBe('重启并升级')
    expect(later.text()).toBe('稍后')

    await later.trigger('click')
    expect(wrapper.find('[role="status"]').exists()).toBe(false)

    wrapper.getComponent({ name: 'Popover' }).vm.$emit('open-change', true)
    await wrapper.vm.$nextTick()
    await wrapper.get('.update-action-primary').trigger('click')
    expect(restartUpdate).toHaveBeenCalledOnce()
    wrapper.unmount()
  })

  it('ProjectNotificationSettingsPanel 单层清爽展示并移除冗长说教文案', async () => {
    const data = useDataStore()
    data.loadStates.projects = 'loaded'
    data.projects = [
      { id: 'p1', name: '核心研发', area: 'career', notifyEnabled: true },
      { id: 'p2', name: '个人复盘', area: 'growth', notifyEnabled: false },
    ] as typeof data.projects

    const wrapper = mount(ProjectNotificationSettingsPanel)
    await flushPromises()

    expect(wrapper.text()).toContain('1 / 2 通知中')
    expect(wrapper.text()).not.toContain('任一关闭都不会发送任务卡片')
    const switches = wrapper.findAll('button[role="switch"]')
    expect(switches).toHaveLength(2)
    expect(switches[0]!.attributes('aria-checked')).toBe('true')
    expect(switches[1]!.attributes('aria-checked')).toBe('false')
    wrapper.unmount()
  })

  it('TianrenVisualCard 生成中展示静态语义图标与进度条，不渲染旋转类', async () => {
    vi.useFakeTimers()
    vi.mocked(tianrenApi.fetchTianrenVisual).mockResolvedValue({
      interpretationRunId: 'run-1',
      state: 'RUNNING',
      title: '静以修身',
      change: '减少冗余动效',
      keep: '保持高对比清晰表达',
      imageAttemptId: null,
      message: '正在绘制当日配图',
      retryable: false,
    })

    const wrapper = mount(TianrenVisualCard, {
      props: { readingId: 'r1', today: true, visible: true, refreshKey: 0, interpreting: false },
    })
    await flushPromises()

    expect(wrapper.find('.spin').exists()).toBe(false)
    expect(wrapper.find('.ri-time-line').exists()).toBe(true)
    expect(wrapper.find('.visual-progress-bar').exists()).toBe(true)
    wrapper.unmount()
    expect(vi.getTimerCount()).toBe(0)
  })
})
