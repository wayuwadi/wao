import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import ReleaseUpdatesTab from '@/components/release/ReleaseUpdatesTab.vue'
import type { ReleaseEdition } from '@/types/featureExplorer'

const { loadReleaseHistory, currentEdition, archivedEditions } = vi.hoisted(() => {
  const currentEdition: ReleaseEdition = {
    id: 'current-2026-12-19',
    publishedOn: '2026-12-19',
    title: '通知与交互优化',
    intro: '通知中心直达与更新记录精简。',
    highlights: [
      {
        id: 'h1',
        featureId: 'drawings',
        eyebrow: '体验修复',
        title: '修复主窗口草图内按 ⌘W 关闭整个模块页签的问题',
        summary: '在画板内按快捷键只关闭当前草图页签。',
        points: ['优先关闭当前画板', '不误关外层知识库模块'],
        steps: ['打开草图并按 ⌘W 即可验证'],
      },
      {
        id: 'h2',
        featureId: 'notes',
        eyebrow: '性能优化',
        title: '首屏按需加载历史更新档案',
        summary: '减少首屏主包体积，查看更新时再按需读取。',
        points: [],
      },
    ],
  }

  const archivedEditions: ReleaseEdition[] = Array.from({ length: 7 }, (_, index) => ({
    id: `history-${index + 1}`,
    publishedOn: `2026-12-0${Math.min(9, index + 1)}`,
    title: `历史批次 ${index + 1}`,
    intro: `历史说明 ${index + 1}`,
    highlights: [
      {
        id: `hh-${index + 1}`,
        featureId: 'todo',
        eyebrow: index % 2 === 0 ? '新功能' : '体验修复',
        title: `历史更新条目 ${index + 1}`,
        summary: `历史条目摘要 ${index + 1}`,
        points: [`历史细节 ${index + 1}`],
      },
    ],
  }))

  return {
    loadReleaseHistory: vi.fn<() => Promise<ReleaseEdition[]>>(),
    currentEdition,
    archivedEditions,
  }
})

vi.mock('@/data/featureCatalog', () => ({
  CURRENT_RELEASE: currentEdition,
  loadReleaseHistory: () => loadReleaseHistory(),
}))

async function mountTab(props: Record<string, unknown> = {}) {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/', component: { template: '<div />' } },
      { path: '/features', component: { template: '<div />' } },
      { path: '/notes', component: { template: '<div />' } },
      { path: '/todo', component: { template: '<div />' } },
      { path: '/drawings', component: { template: '<div />' } },
    ],
  })
  await router.push('/')
  await router.isReady()
  return mount(ReleaseUpdatesTab, {
    props,
    global: { plugins: [router] },
  })
}

describe('通知中心更新标签页', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    loadReleaseHistory.mockReset().mockResolvedValue([currentEdition, ...archivedEditions])
  })

  it('采用紧凑头部并直接列出多条本次更新，按需加载历史记录与分页展开', async () => {
    const wrapper = await mountTab()
    await flushPromises()

    expect(wrapper.find('.arrival-callout').exists()).toBe(false)
    expect(wrapper.find('.arrival-hero').exists()).toBe(false)
    expect(wrapper.find('.current-header').text()).toContain('本次更新')
    expect(wrapper.find('.current-header').text()).toContain('2026-12-19')

    const currentItems = wrapper.findAll('.edition-section .update-entry')
    expect(currentItems).toHaveLength(2)
    expect(currentItems[0]!.find('.category-tag').classes()).toContain('tone-fix')
    expect(currentItems[1]!.find('.category-tag').classes()).toContain('tone-improve')
    expect(wrapper.text()).toContain('修复主窗口草图内按 ⌘W 关闭整个模块页签的问题')
    expect(wrapper.text()).toContain('首屏按需加载历史更新档案')

    await currentItems[0]!.get('.entry-action-btn').trigger('click')
    expect(wrapper.text()).toContain('优先关闭当前画板')
    expect(wrapper.text()).toContain('怎么用')

    expect(loadReleaseHistory).toHaveBeenCalledOnce()
    expect(wrapper.findAll('.history-section .update-entry')).toHaveLength(5)
    expect(wrapper.find('.load-more-btn').exists()).toBe(true)

    await wrapper.get('.load-more-btn').trigger('click')
    expect(wrapper.findAll('.history-section .update-entry')).toHaveLength(7)
    expect(wrapper.find('.load-more-btn').exists()).toBe(false)
    wrapper.unmount()
  })

  it('检测到新版本时展示紧凑更新条并支持触发更新与展示错误', async () => {
    const upcoming: ReleaseEdition = {
      ...currentEdition,
      id: 'upcoming-v2',
      publishedOn: '2026-12-20',
      highlights: [currentEdition.highlights[0]!],
    }
    const wrapper = await mountTab({
      availableVersion: 'v2',
      upcoming,
      saveError: '草稿保存失败，请重试',
    })
    await flushPromises()

    expect(wrapper.find('.upcoming-strip').text()).toContain('发现新版本')
    expect(wrapper.find('.inline-alert').text()).toContain('草稿保存失败，请重试')
    await wrapper.get('.upcoming-action').trigger('click')
    expect(wrapper.emitted('update')).toHaveLength(1)
    wrapper.unmount()
  })

  it('前端防御：过滤纯 iOS 提交、替换旧占位文案并省略空使用步骤区块', async () => {
    const upcoming: ReleaseEdition = {
      id: 'upcoming-mixed',
      publishedOn: '2026-12-30',
      attention: 'feature',
      title: '本次发布的全部变化',
      intro: '以下汇总从上次发布到当前构建的全部功能变化；维护记录保留在「最近更新」。',
      highlights: [
        {
          id: 'ios-pr-414',
          sourceSubject: 'feat(ios): 重构待办多级子任务树 (#414)',
          featureId: 'changelog',
          eyebrow: '功能改进',
          title: '重构待办多级子任务树',
          summary: '这项变化尚未附带功能介绍和使用步骤。',
          points: [],
        },
        {
          id: 'web-pr-413',
          sourceSubject: 'feat(chat): 落地聊天分支回复协议 (#413)',
          featureId: 'changelog',
          eyebrow: '功能改进',
          title: '落地聊天分支回复协议',
          summary: '这项变化尚未附带功能介绍和使用步骤。',
          points: [],
          steps: [],
        },
      ],
    }

    const wrapper = await mountTab({
      availableVersion: 'v3',
      upcoming,
    })
    await flushPromises()

    const entries = wrapper.findAll('.edition-section .update-entry')
    expect(entries).toHaveLength(1)
    expect(wrapper.text()).toContain('落地聊天分支回复协议')
    expect(wrapper.text()).toContain('已落地聊天分支回复协议。')
    expect(wrapper.text()).not.toContain('重构待办多级子任务树')
    expect(wrapper.text()).not.toContain('这项变化尚未附带功能介绍和使用步骤。')
    expect(wrapper.find('.edition-section .detail-steps').exists()).toBe(false)
    expect(wrapper.find('.edition-section .entry-action-btn').exists()).toBe(false)
    wrapper.unmount()
  })
})
