import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { nextTick } from 'vue'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import LifeReviewView from '@/views/LifeReviewView.vue'
import ReferenceImagesView from '@/views/ReferenceImagesView.vue'
import { fetchAssistantStatus } from '@/api/assistant'
import {
  fetchLifeReview,
  fetchLifeReviewHistory,
  generateLifeReview,
  type LifeReview,
} from '@/api/lifeReview'
import { listReferenceImages, uploadReferenceImage } from '@/api/referenceImages'

vi.mock('@/api/assistant', () => ({
  fetchAssistantStatus: vi.fn<(typeof import('@/api/assistant'))['fetchAssistantStatus']>(),
  createAssistantConversation: vi.fn(),
  streamChat: vi.fn(),
}))
vi.mock('@/api/lifeReview', () => ({
  fetchLifeReview: vi.fn<(typeof import('@/api/lifeReview'))['fetchLifeReview']>(),
  fetchLifeReviewHistory: vi.fn<(typeof import('@/api/lifeReview'))['fetchLifeReviewHistory']>(),
  generateLifeReview: vi.fn<(typeof import('@/api/lifeReview'))['generateLifeReview']>(),
}))
vi.mock('@/api/referenceImages', () => ({
  listReferenceImages: vi.fn<(typeof import('@/api/referenceImages'))['listReferenceImages']>(),
  uploadReferenceImage: vi.fn<(typeof import('@/api/referenceImages'))['uploadReferenceImage']>(),
}))
vi.mock('@/stores/session', () => ({
  useSessionStore: () => ({ userId: 'member-e21' }),
}))
vi.mock('@/utils/clipboard', () => ({
  copyText: vi.fn<(typeof import('@/utils/clipboard'))['copyText']>().mockResolvedValue(undefined),
}))

enableAutoUnmount(afterEach)

const pastWeekReview: LifeReview = {
  period: 'WEEK',
  periodKey: '2026-W32',
  periodLabel: '2026-08-03 至 2026-08-09',
  startDate: '2026-08-03',
  endDate: '2026-08-09',
  taskCount: 3,
  assistantConversationCount: 2,
  chatDayCount: 4,
  sources: [
    {
      id: 'S1',
      type: '已完成任务',
      title: '完成权限重构',
      date: '2026-08-05',
      url: '/projects/p1?task=t1',
    },
  ],
  report: {
    pastActions: '完成权限重构 [S1]',
    meaningfulTopics: '梳理了主线目标 [S1]',
    trajectory: '持续收拢范围后交付更稳定 [S1]',
    nextFocus: '- 下一阶段优先清理什么？',
  },
  generatedAt: '2026-08-10T09:30:00+08:00',
  coverageMessage: '已核对 3 项已完成任务、2 段 WAO AI 对话和 4 天飞书聊天归档',
}

const sampleImages = [
  {
    id: 'img-e21-1',
    name: '工作台卡片布局.png',
    contentType: 'image/png',
    byteSize: 2048,
    createdAt: '2026-12-30T10:00:00',
    url: '/api/reference-images/img-e21-1/raw',
  },
  {
    id: 'img-e21-2',
    name: '移动端导航栏.png',
    contentType: 'image/png',
    byteSize: 1024,
    createdAt: '2026-12-30T11:00:00',
    url: '/api/reference-images/img-e21-2/raw',
  },
]

describe('E21 LifeReviewView & ReferenceImagesView purity and keyboard shortcuts', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    localStorage.clear()
    vi.mocked(fetchAssistantStatus).mockResolvedValue({ configured: true, message: '可用' })
    vi.mocked(fetchLifeReview).mockResolvedValue(pastWeekReview)
    vi.mocked(fetchLifeReviewHistory).mockResolvedValue([])
    vi.mocked(generateLifeReview).mockResolvedValue(pastWeekReview)
    vi.mocked(listReferenceImages).mockResolvedValue(sampleImages)
    vi.mocked(uploadReferenceImage).mockResolvedValue(sampleImages[0]!)
  })

  it('LifeReviewView 移除顶部说教横幅、eyebrow 与副标题，保留证据链接和本地时间戳', async () => {
    const wrapper = mount(LifeReviewView)
    await flushPromises()

    expect(wrapper.find('.guardrail').exists()).toBe(false)
    expect(wrapper.find('.eyebrow').exists()).toBe(false)
    expect(wrapper.find('.hero p').exists()).toBe(false)
    expect(wrapper.text()).not.toContain('证据优先，不算命')
    expect(wrapper.text()).not.toContain('PERSONAL REVIEW')
    expect(wrapper.text()).not.toContain('从真实任务与对话里回看走过的路')

    expect(wrapper.get('.hero h1').text()).toBe('人生回顾')
    expect(wrapper.get('.period-tabs button.active').attributes('aria-pressed')).toBe('true')
    expect(wrapper.get('.source-row').attributes('href')).toBe('/projects/p1?task=t1')
    expect(wrapper.get('.report-card time').text()).toContain('2026')
  })

  it('LifeReviewView 支持非输入态 [ / ] 切换上一/下一周期，遵循 LIFE 与 canGoNext 边界并在卸载后清理监听器', async () => {
    const wrapper = mount(LifeReviewView, { attachTo: document.body })
    await flushPromises()
    expect(fetchLifeReview).toHaveBeenCalledTimes(1)

    // 按 [ 切换到上一个周期
    window.dispatchEvent(new KeyboardEvent('keydown', { key: '[' }))
    await flushPromises()
    expect(fetchLifeReview).toHaveBeenLastCalledWith('WEEK', '2026-08-02')

    // 按 ] 切换到下一个周期（endDate 早于今天，允许前进）
    window.dispatchEvent(new KeyboardEvent('keydown', { key: ']' }))
    await flushPromises()
    expect(fetchLifeReview).toHaveBeenLastCalledWith('WEEK', '2026-08-10')

    // 输入态不触发
    const input = document.createElement('input')
    document.body.appendChild(input)
    input.focus()
    const countBeforeInput = vi.mocked(fetchLifeReview).mock.calls.length
    input.dispatchEvent(new KeyboardEvent('keydown', { key: '[', bubbles: true }))
    await flushPromises()
    expect(fetchLifeReview).toHaveBeenCalledTimes(countBeforeInput)
    input.remove()

    // 边界 1：endDate 为未来/今天时 canGoNext 为 false，] 不触发
    vi.mocked(fetchLifeReview).mockResolvedValueOnce({
      ...pastWeekReview,
      startDate: '2099-01-01',
      endDate: '2099-01-07',
    })
    window.dispatchEvent(new KeyboardEvent('keydown', { key: '[' }))
    await flushPromises()
    const countAtLatest = vi.mocked(fetchLifeReview).mock.calls.length
    window.dispatchEvent(new KeyboardEvent('keydown', { key: ']' }))
    await flushPromises()
    expect(fetchLifeReview).toHaveBeenCalledTimes(countAtLatest)

    // 边界 2：切换至 LIFE 周期后，[ 与 ] 均不触发
    vi.mocked(fetchLifeReview).mockResolvedValueOnce({
      ...pastWeekReview,
      period: 'LIFE',
      periodKey: 'LIFE',
    })
    await wrapper.findAll('.period-tabs button')[3]!.trigger('click')
    await flushPromises()
    const countAtLife = vi.mocked(fetchLifeReview).mock.calls.length
    window.dispatchEvent(new KeyboardEvent('keydown', { key: '[' }))
    window.dispatchEvent(new KeyboardEvent('keydown', { key: ']' }))
    await flushPromises()
    expect(fetchLifeReview).toHaveBeenCalledTimes(countAtLife)

    // 卸载后彻底清理监听器
    wrapper.unmount()
    window.dispatchEvent(new KeyboardEvent('keydown', { key: '[' }))
    await flushPromises()
    expect(fetchLifeReview).toHaveBeenCalledTimes(countAtLife)
  })

  it('ReferenceImagesView 移除多余 eyebrow/副标题与废话，且全页仅主上传按钮使用实心品牌蓝', async () => {
    const wrapper = mount(ReferenceImagesView)
    await flushPromises()

    expect(wrapper.find('.eyebrow').exists()).toBe(false)
    expect(wrapper.find('.page-head p').exists()).toBe(false)
    expect(wrapper.text()).not.toContain('看见就收，想用就发')
    expect(wrapper.text()).not.toContain('把好图留给下一次灵感')
    expect(wrapper.text()).not.toContain('收图时无需填写资料')
    expect(wrapper.text()).not.toContain('不写文字也可以发送')

    expect(wrapper.get('.page-head h1').text()).toBe('参考图库')
    const primaryButtons = wrapper.findAll('.primary-button')
    expect(primaryButtons).toHaveLength(1)
    expect(primaryButtons[0]!.text()).toContain('收进截图')
    expect(wrapper.get('.compose-row button').classes()).not.toContain('primary-button')
  })

  it('ReferenceImagesView 支持非输入态 / 聚焦搜索与 Esc 清空搜索，且卸载后清理监听器', async () => {
    const wrapper = mount(ReferenceImagesView, { attachTo: document.body })
    await flushPromises()

    const searchInput = wrapper.get<HTMLInputElement>('.search-label input')
    const textarea = wrapper.get<HTMLTextAreaElement>('textarea')

    // 非输入态按 / 聚焦搜索框
    window.dispatchEvent(new KeyboardEvent('keydown', { key: '/' }))
    await nextTick()
    expect(document.activeElement).toBe(searchInput.element)

    // 输入搜索词后过滤，按 Esc 清空搜索
    await searchInput.setValue('导航栏')
    expect(wrapper.findAll('.image-card')).toHaveLength(1)
    searchInput.element.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await nextTick()
    expect(searchInput.element.value).toBe('')
    expect(wrapper.findAll('.image-card')).toHaveLength(2)

    // 在 textarea 输入态按 / 不抢焦点，按 Esc 不清空搜索
    await searchInput.setValue('工作台')
    textarea.element.focus()
    textarea.element.dispatchEvent(new KeyboardEvent('keydown', { key: '/', bubbles: true }))
    await nextTick()
    expect(document.activeElement).toBe(textarea.element)
    textarea.element.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await nextTick()
    expect(searchInput.element.value).toBe('工作台')

    // 卸载后 / 不再尝试触发
    const focusSpy = vi.spyOn(searchInput.element, 'focus')
    wrapper.unmount()
    window.dispatchEvent(new KeyboardEvent('keydown', { key: '/' }))
    await nextTick()
    expect(focusSpy).not.toHaveBeenCalled()
  })

  it('两页源码严守 0 backdrop-filter、0 静态 will-change、周期 Tab 中性态与单焦点品牌蓝主按钮', () => {
    const lifeSfc = readFileSync(resolve(__dirname, '../views/LifeReviewView.vue'), 'utf8')
    const refSfc = readFileSync(resolve(__dirname, '../views/ReferenceImagesView.vue'), 'utf8')

    for (const sfc of [lifeSfc, refSfc]) {
      expect(sfc).not.toMatch(/backdrop-filter/i)
      expect(sfc).not.toContain('will-change:')
      const primaryBgMatches = sfc.match(/background:\s*var\(--wao-primary\)/g) ?? []
      expect(primaryBgMatches).toHaveLength(1)
    }

    expect(lifeSfc).not.toContain('guardrail')
    expect(lifeSfc).toMatch(/\.period-tabs button\.active\s*\{[^}]*var\(--wao-bg-hover\)/)
    expect(lifeSfc).not.toMatch(/\.period-tabs button\.active\s*\{[^}]*var\(--wao-primary/)
  })
})
