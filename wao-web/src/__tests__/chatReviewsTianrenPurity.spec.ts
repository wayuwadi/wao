import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import ChatReviewsView from '@/views/ChatReviewsView.vue'
import TianrenView from '@/views/TianrenView.vue'
import {
  fetchChatReview,
  fetchChatReviewConfig,
  fetchChatReviews,
  type ChatReviewConfig,
  type ChatReviewRunDetail,
  type ChatReviewRunSummary,
} from '@/api/chatReviews'
import {
  fetchTianrenAiStatus,
  fetchTianrenHistory,
  fetchTianrenVisual,
  fetchTodayTianrenReading,
  streamTianrenInterpretation,
  type TianrenReading,
} from '@/api/tianren'
import { fetchAssistantConversation } from '@/api/assistant'

vi.mock('@/components/tianren/TianrenAiSettingsDialog.vue', () => ({
  default: {
    props: ['readingId', 'interpreting'],
    emits: ['close', 'saved'],
    template: '<section class="settings-dialog-stub" role="dialog"><button @click="$emit(\'close\')">关闭</button></section>',
  },
}))

vi.mock('@/api/chatReviews', () => ({
  createChatReview: vi.fn(),
  fetchChatReview: vi.fn(),
  fetchChatReviewConfig: vi.fn(),
  fetchChatReviews: vi.fn(),
  rerunChatReview: vi.fn(),
  retryChatReview: vi.fn(),
  saveChatReviewConfig: vi.fn(),
}))

vi.mock('@/utils/clipboard', () => ({
  copyText: vi.fn().mockResolvedValue(undefined),
  copyToClipboard: vi.fn().mockResolvedValue(true),
}))

vi.mock('@/composables/toast', () => ({
  toast: vi.fn(),
}))

vi.mock('@/api/tianren', () => ({
  fetchTianrenVisual: vi.fn(),
  fetchTianrenImage: vi.fn(),
  generateTianrenImage: vi.fn(),
  fetchTianrenAiStatus: vi.fn(),
  createTodayTianrenReading: vi.fn(),
  createTianrenShareLink: vi.fn(),
  fetchTianrenHistory: vi.fn(),
  fetchTodayTianrenReading: vi.fn(),
  streamTianrenInterpretation: vi.fn(),
}))

vi.mock('@/api/assistant', () => ({
  fetchAssistantConversation: vi.fn(),
}))

const configured: ChatReviewConfig = {
  chatConfigured: true,
  configured: true,
  chatId: 'oc-chat',
  chatName: '娃屋日常',
  availableSpeakers: [
    { id: 'ou-1', name: '娃哥' },
    { id: 'ou-2', name: '娃弟' },
  ],
  selectedSpeakers: [
    { id: 'ou-1', name: '娃哥' },
    { id: 'ou-2', name: '娃弟' },
  ],
  message: '',
}

const sampleRunSummary: ChatReviewRunSummary = {
  id: 'run-1',
  sourceKind: 'FEISHU_ARCHIVE',
  rangeKind: null,
  rangeValue: null,
  startDate: '2026-12-20',
  endDate: '2026-12-26',
  focus: '复盘架构演进',
  stage: 'SUCCEEDED',
  progressCurrent: 7,
  progressTotal: 7,
  currentDate: null,
  failedStage: null,
  failedDate: null,
  error: null,
  messageCount: 36,
  createdById: 'm1',
  createdByName: '娃哥',
  reportUrl: null,
  knowledgeUrl: null,
  createdAt: '2026-12-26T10:00:00+08:00',
  startedAt: '2026-12-26T10:00:01+08:00',
  finishedAt: '2026-12-26T10:05:00+08:00',
}

const sampleRunDetail: ChatReviewRunDetail = {
  ...sampleRunSummary,
  chatId: 'oc-chat',
  chatName: '娃屋日常',
  speakers: configured.selectedSpeakers,
  aiRunId: 'ai-1',
  sources: [
    {
      id: 'S1',
      date: '2026-12-22',
      kbId: 'kb-chat',
      documentId: 'doc-1',
      url: '/kb/kb-chat?doc=doc-1',
      messageCount: 36,
    },
  ],
  report: {
    discussionProcess: '先回顾节点，再对齐重点 [S1]',
    discussionDirections: '聚焦稳定性和可读性 [S1]',
    conclusions: '先收口关键路径 [S1]',
    recommendations: '下周复查剩余项。',
  },
}

const sampleReading: TianrenReading = {
  id: 'tr-purity-1',
  date: new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai' }).format(new Date()),
  lines: [9, 7, 7, 8, 8, 8],
  changingLines: [1],
  primary: {
    number: 11,
    name: '泰',
    symbol: '䷊',
    upper: { name: '坤', nature: '地', symbol: '☷' },
    lower: { name: '乾', nature: '天', symbol: '☰' },
  },
  relating: {
    number: 46,
    name: '升',
    symbol: '䷭',
    upper: { name: '坤', nature: '地', symbol: '☷' },
    lower: { name: '巽', nature: '风', symbol: '☴' },
  },
  conversationId: null,
  createdAt: '2026-12-31T08:00:00',
}

const wrappers: VueWrapper[] = []

describe('E24 聊天复盘与天人一卦去技术自嗨与说教减噪', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    localStorage.clear()
    setActivePinia(createPinia())
    vi.mocked(fetchChatReviewConfig).mockResolvedValue(configured)
    vi.mocked(fetchChatReviews).mockResolvedValue({
      activeRun: null,
      history: [
        sampleRunSummary,
        { ...sampleRunSummary, id: 'run-2', startDate: '2026-12-10', endDate: '2026-12-16', focus: '年度收尾' },
      ],
    })
    vi.mocked(fetchChatReview).mockResolvedValue(sampleRunDetail)

    vi.mocked(fetchTianrenAiStatus).mockResolvedValue({ configured: true, message: '已连接本地 Codex' })
    vi.mocked(fetchTianrenVisual).mockResolvedValue({
      interpretationRunId: null,
      state: 'NOT_GENERATED',
      title: null,
      change: null,
      keep: null,
      imageAttemptId: null,
      message: '尚未生成配图',
      retryable: false,
    })
    vi.mocked(fetchTodayTianrenReading).mockResolvedValue(null)
    vi.mocked(fetchTianrenHistory).mockResolvedValue([])
    vi.mocked(streamTianrenInterpretation).mockImplementation(async function* () {})
    vi.mocked(fetchAssistantConversation).mockResolvedValue({
      conversation: { id: 'cv-1', title: '天人一卦', updatedAt: '' },
      messages: [],
    })
  })

  afterEach(() => {
    while (wrappers.length) wrappers.pop()!.unmount()
  })

  it('ChatReviewsView 移除英文 eyebrow 与 guardrail 声明条，顶栏紧凑单行并支持 / 快捷键过滤', async () => {
    const wrapper = mount(ChatReviewsView, {
      attachTo: document.body,
      global: { stubs: { RouterLink: { template: '<a><slot /></a>' } } },
    })
    wrappers.push(wrapper)
    await flushPromises()

    expect(wrapper.find('.eyebrow').exists()).toBe(false)
    expect(wrapper.find('.guardrail').exists()).toBe(false)
    expect(wrapper.text()).not.toContain('SHARED CHAT REVIEW')
    expect(wrapper.text()).not.toContain('证据优先')
    expect(wrapper.get('.hero h1').text()).toBe('聊天复盘')
    expect(wrapper.find('.copy-button').exists()).toBe(true)

    const searchInput = wrapper.get<HTMLInputElement>('.history-search input')
    expect(document.activeElement).not.toBe(searchInput.element)
    window.dispatchEvent(new KeyboardEvent('keydown', { key: '/', bubbles: true }))
    expect(document.activeElement).toBe(searchInput.element)

    await searchInput.setValue('年度收尾')
    expect(wrapper.findAll('.history-list > button')).toHaveLength(1)
    expect(wrapper.get('.history-list > button').text()).toContain('年度收尾')

    await searchInput.trigger('keydown', { key: 'Escape' })
    expect(searchInput.element.value).toBe('')
    expect(wrapper.findAll('.history-list > button')).toHaveLength(2)
  })

  it('TianrenView 空态与已起卦态均无技术黑话，正常态不渲染 sync-pill，失败态显示 sync-pill，设置弹窗支持 Esc 关闭', async () => {
    // 1. 空态检查
    const emptyWrapper = mount(TianrenView, { global: { stubs: { RouterLink: true } } })
    wrappers.push(emptyWrapper)
    await flushPromises()

    expect(emptyWrapper.find('.sync-pill').exists()).toBe(false)
    expect(emptyWrapper.text()).not.toContain('服务端会模拟')
    expect(emptyWrapper.text()).not.toContain('6、7、8、9；今天再次打开仍是同一卦')
    expect(emptyWrapper.get('.cast-button').text()).toContain('起出今日一卦')

    // 2. 已起卦态检查 + Esc 关闭设置弹窗
    vi.mocked(fetchTodayTianrenReading).mockResolvedValue(sampleReading)
    vi.mocked(fetchTianrenHistory).mockResolvedValue([sampleReading])
    const activeWrapper = mount(TianrenView, { global: { stubs: { RouterLink: true } } })
    wrappers.push(activeWrapper)
    await flushPromises()

    expect(activeWrapper.find('.sync-pill').exists()).toBe(false)
    expect(activeWrapper.text()).not.toContain('卦象是服务端事实')
    expect(activeWrapper.text()).not.toContain('AI 分层标注')

    await activeWrapper.get('.ai-settings-button').trigger('click')
    expect(activeWrapper.find('.settings-dialog-stub').exists()).toBe(true)
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await flushPromises()
    expect(activeWrapper.find('.settings-dialog-stub').exists()).toBe(false)

    // 3. 同步失败态显示 sync-pill
    vi.mocked(fetchTodayTianrenReading).mockRejectedValueOnce(new Error('网络异常'))
    const errWrapper = mount(TianrenView, { global: { stubs: { RouterLink: true } } })
    wrappers.push(errWrapper)
    await flushPromises()
    expect(errWrapper.get('.sync-pill').classes()).toContain('error')
    expect(errWrapper.get('.sync-pill').text()).toBe('同步失败')
  })

  it('源码门禁：两页零 backdrop-filter、零无限 pulse 动画、卸载清理监听', () => {
    const chatRevSrc = readFileSync(resolve(__dirname, '../views/ChatReviewsView.vue'), 'utf8')
    const tianrenSrc = readFileSync(resolve(__dirname, '../views/TianrenView.vue'), 'utf8')

    expect(chatRevSrc).not.toMatch(/backdrop-filter\s*:/i)
    expect(tianrenSrc).not.toMatch(/backdrop-filter\s*:/i)
    expect(chatRevSrc).not.toContain('@keyframes pulse')
    expect(chatRevSrc).toContain("window.removeEventListener('keydown', onKeydown)")
    expect(tianrenSrc).toContain("window.removeEventListener('keydown', onKeydown)")
  })
})
