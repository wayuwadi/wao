import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import { renderChatAiMarkdown } from '@/utils/markdown'
import { connectConversationEvents } from '@/api/conversationEvents'
import ChatAiAnswerView from '@/components/chat/ChatAiAnswerView.vue'
import RoomThread from '@/components/chat/RoomThread.vue'
import * as im from '@/api/conversations'
import { useSessionStore } from '@/stores/session'

const toastMock = vi.hoisted(() => vi.fn())
const pollerDelayCapture = vi.hoisted(() => ({
  getDelay: null as null | (() => number),
  reschedule: vi.fn(),
  trigger: vi.fn().mockResolvedValue(undefined),
  start: vi.fn(),
  stop: vi.fn(),
}))

vi.mock('@/composables/toast', () => ({ toast: toastMock }))
vi.mock('@/composables/visibilityPolling', () => ({
  createVisibilityPoller: (_task: () => Promise<unknown>, delay: () => number) => {
    pollerDelayCapture.getDelay = delay
    return {
      start: pollerDelayCapture.start,
      trigger: pollerDelayCapture.trigger,
      reschedule: pollerDelayCapture.reschedule,
      stop: pollerDelayCapture.stop,
    }
  },
}))

class FakeEventSource {
  static instances: FakeEventSource[] = []
  listeners = new Map<string, Array<(e?: Event) => void>>()
  closed = false
  constructor(public url: string) {
    FakeEventSource.instances.push(this)
  }
  addEventListener(name: string, fn: (e?: Event) => void) {
    const list = this.listeners.get(name) ?? []
    list.push(fn)
    this.listeners.set(name, list)
  }
  removeEventListener(name: string, fn: (e?: Event) => void) {
    const list = this.listeners.get(name) ?? []
    this.listeners.set(name, list.filter(f => f !== fn))
  }
  emit(name: string, data?: string) {
    const evt = { data } as MessageEvent
    for (const fn of this.listeners.get(name) ?? []) fn(evt)
  }
  close() {
    this.closed = true
  }
}

describe('renderChatAiMarkdown', () => {
  it('renders headings, lists, tables, code blocks and safe http(s) links', () => {
    const html = renderChatAiMarkdown([
      '## 结论',
      '',
      '- 第一点',
      '- [OpenJDK](https://openjdk.org) 与 [HTTP 站点](http://example.com)',
      '',
      '| 项目 | 状态 |',
      '| --- | --- |',
      '| 联网 | 已开启 |',
      '',
      '```ts',
      'const ok = true',
      '```',
    ].join('\n'))

    expect(html).toContain('<h2>结论</h2>')
    expect(html).toContain('<ul>')
    expect(html).toContain('<table>')
    expect(html).toContain('<pre><code>')
    expect(html).toContain('href="https://openjdk.org"')
    expect(html).toContain('href="http://example.com"')
    expect(html).toContain('target="_blank"')
    expect(html).toContain('rel="noopener noreferrer"')
  })

  it('strips dangerous tags and blocks non-http(s) protocols', () => {
    const html = renderChatAiMarkdown([
      '![](https://evil.example/pixel.png)',
      '<img src="x" onerror="alert(1)">',
      '<script>alert(1)</script>',
      '<svg onload="alert(1)"></svg>',
      '<iframe src="https://evil.example"></iframe>',
      '<video src="https://evil.example/v.mp4"></video>',
      '<style>body{display:none}</style>',
      '[js](javascript:alert(1))',
      '[data](data:text/html,<script>alert(1)</script>)',
      '[file](file:///etc/passwd)',
      '[codex](codex://threads/123)',
    ].join('\n'))

    expect(html).not.toMatch(/<(img|script|svg|iframe|video|style)\b/i)
    expect(html).not.toMatch(/href\s*=\s*["']?(javascript:|data:|file:|codex:)/i)
  })
})

describe('connectConversationEvents message_updated', () => {
  const originalEventSource = globalThis.EventSource

  beforeEach(() => {
    FakeEventSource.instances = []
    vi.useFakeTimers()
    vi.stubGlobal('EventSource', FakeEventSource)
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
    if (originalEventSource) globalThis.EventSource = originalEventSource
  })

  it('debounces message_updated per room for 150ms', () => {
    const onMsg = vi.fn()
    const stop = connectConversationEvents(vi.fn(), undefined, onMsg)
    const stream = FakeEventSource.instances[0]!
    stream.emit('message_updated', JSON.stringify({ roomId: 'r1', seqs: [3] }))
    stream.emit('message_updated', JSON.stringify({ roomId: 'r1', seqs: [4, 3] }))
    vi.advanceTimersByTime(100)
    expect(onMsg).not.toHaveBeenCalled()
    vi.advanceTimersByTime(60)
    expect(onMsg).toHaveBeenCalledTimes(1)
    expect(onMsg).toHaveBeenCalledWith({ roomId: 'r1', seqs: [3, 4] })
    stop()
    expect(stream.closed).toBe(true)
  })

  it('skips EventSource under waochat protocol', () => {
    const originalLocation = window.location
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: { ...originalLocation, protocol: 'waochat:' },
    })
    try {
      const stop = connectConversationEvents(vi.fn(), undefined, vi.fn())
      expect(FakeEventSource.instances).toHaveLength(0)
      stop()
    } finally {
      Object.defineProperty(window, 'location', {
        configurable: true,
        value: originalLocation,
      })
    }
  })
})

describe('ChatAiAnswerView', () => {
  const baseAsk: im.AiAsk = {
    id: 'ask-1',
    targetSeq: 1,
    answerSeq: 2,
    requesterId: 'wg',
    requesterName: '娃哥',
    status: 'failed',
    webSearch: true,
    modelLabel: 'gpt-6-luna',
    errorMessage: '超时，请重试',
    attemptCount: 1,
    canRetry: true,
    canCancel: false,
  }

  it('emits retry, cancel and followup events by status and never renders AskAiModelPicker', async () => {
    const failedWrapper = mount(ChatAiAnswerView, {
      props: { body: 'AI 暂时未能回答', ask: baseAsk },
    })
    expect(failedWrapper.find('[aria-label="切换问答模型"]').exists()).toBe(false)
    expect(failedWrapper.text()).not.toContain('自动优选')
    await failedWrapper.get('button.im-ai-btn-primary').trigger('click')
    expect(failedWrapper.emitted('retry')?.[0]).toEqual([baseAsk])

    const runningAsk: im.AiAsk = { ...baseAsk, status: 'running', errorMessage: null, canRetry: false, canCancel: true }
    const runningWrapper = mount(ChatAiAnswerView, {
      props: { body: '正在思考并联网查找答案…', ask: runningAsk },
    })
    expect(runningWrapper.find('.im-ai-skeleton').exists()).toBe(true)
    await runningWrapper.get('button.im-ai-btn').trigger('click')
    expect(runningWrapper.emitted('cancel')?.[0]).toEqual([runningAsk])

    const doneAsk: im.AiAsk = { ...baseAsk, status: 'succeeded', errorMessage: null, canRetry: false, canCancel: false }
    const doneWrapper = mount(ChatAiAnswerView, {
      props: { body: '## 答案\n详见 [来源](https://example.com)', ask: doneAsk },
    })
    expect(doneWrapper.find('[aria-label="切换问答模型"]').exists()).toBe(false)
    expect(doneWrapper.find('.im-ai-md h2').text()).toBe('答案')
    const branchBtn = doneWrapper.findAll('button.im-ai-btn').find((b) => b.text().includes('分支回复'))
    expect(branchBtn).toBeTruthy()
    await branchBtn!.trigger('click')
    expect(doneWrapper.emitted('followup')).toHaveLength(1)
    expect(doneWrapper.emitted('branch')).toHaveLength(1)
  })
})

describe('RoomThread ask-ai integration', () => {
  const room: im.Room = {
    id: 'r1',
    direct: true,
    title: '娃弟',
    ownerId: 'wg',
    lastSeq: 2,
    updatedAt: '2026-12-20T12:00:00Z',
    joinedSeq: 0,
    readSeq: 2,
    pinned: false,
    muted: false,
    preview: '测试问题',
    unread: 0,
  }
  const people: im.Participant[] = [
    { roomId: 'r1', memberId: 'wg', name: '娃哥', joinedSeq: 0, readSeq: 2 },
    { roomId: 'r1', memberId: 'wd', name: '娃弟', joinedSeq: 0, readSeq: 2 },
  ]
  const questionMsg: im.Message = {
    seq: 1,
    senderId: 'wd',
    author: '娃弟',
    body: 'Java 25 有什么变化？',
    replySeq: null,
    quote: null,
    fileName: null,
    mediaType: null,
    createdAt: '2026-12-20T12:00:00Z',
    revision: 0,
    recalled: false,
  }
  const aiMsg: im.Message = {
    seq: 2,
    senderId: 'bot:wao-ai',
    author: 'WAO AI',
    body: '正在思考并联网查找答案…',
    replySeq: 1,
    quote: 'Java 25 有什么变化？',
    fileName: null,
    mediaType: null,
    createdAt: '2026-12-20T12:00:01Z',
    revision: 3,
    recalled: false,
  }

  beforeEach(() => {
    toastMock.mockClear()
    pollerDelayCapture.getDelay = null
    pollerDelayCapture.reschedule.mockClear()
    pollerDelayCapture.trigger.mockClear()
    vi.restoreAllMocks()
    HTMLElement.prototype.getClientRects = () => [{} as DOMRect] as unknown as DOMRectList
    HTMLElement.prototype.scrollIntoView = vi.fn()
  })

  it('hides edited badge for bot:wao-ai, tightens polling to 1.5s while active, and prevents double-click on ask-ai', async () => {
    const activeAsk: im.AiAsk = {
      id: 'ask-live',
      targetSeq: 1,
      answerSeq: 2,
      requesterId: 'wg',
      requesterName: '娃哥',
      status: 'running',
      webSearch: true,
      modelLabel: 'gpt-6-luna',
      attemptCount: 1,
      canRetry: false,
      canCancel: true,
    }
    const messagesSpy = vi.spyOn(im, 'messages').mockResolvedValue({
      messages: [questionMsg, aiMsg],
      reactions: [],
      attachments: [],
      conversions: [],
      aiAsks: [activeAsk],
    })
    let resolveAsk!: (value: im.AskAiResponse) => void
    const askSpy = vi.spyOn(im, 'askAi').mockImplementation(() => new Promise((resolve) => { resolveAsk = resolve }))

    const pinia = createPinia()
    setActivePinia(pinia)
    const session = useSessionStore()
    session.account = {
      accountId: 'acc-1',
      member: { id: 'wg', name: '娃哥', initial: '哥', color: '#4358d6', role: '管理员' },
    } as typeof session.account
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [{ path: '/communication', name: 'communication', component: { template: '<div />' } }],
    })
    await router.push('/communication')

    const askMenuItems: Array<{ label: string; run: () => unknown }> = []
    const wrapper = mount(RoomThread, {
      props: { room, people, contacts: [], title: '娃弟', visible: true },
      global: {
        plugins: [pinia, router],
        stubs: {
          ContextActionMenu: {
            template: '<div />',
            methods: {
              close() {},
              openAt(_ev: unknown, _label: string, items: Array<{ label: string; run: () => unknown }>) {
                askMenuItems.splice(0, askMenuItems.length, ...items)
              },
            },
          },
          ChatAvatarImage: true,
          ChatRichEditor: true,
          GroupConversationTabs: true,
          GroupMembers: true,
          GroupProfile: true,
          GroupAvatar: true,
          GroupBots: true,
          ConversationDailyArchiveSettings: true,
          WaterMessageEffect: true,
          DirectRhythmBar: true,
          DirectWaterStatus: true,
          DirectReadyStatus: true,
          WaoTimeStatusPill: true,
          MessageReadReceipt: true,
          ChatHistoryPanel: true,
          ChatEmojiPicker: true,
          ChatImageViewer: true,
          ChatShareDialog: true,
          ConfirmActionDialog: true,
          SettingsDialogShell: true,
        },
      },
    })

    // 触发一次加载（poller 在测试中被 mock）
    const vm = wrapper.vm as unknown as { reload?: () => Promise<void> }
    await vm.reload?.()
    await flushPromises()

    // bot:wao-ai 即使 revision=3 也不显示「已编辑」
    const aiRow = wrapper.get('[data-seq="2"]')
    expect(aiRow.text()).not.toContain('已编辑')
    expect(aiRow.find('.im-avatar-ai').exists()).toBe(true)

    // 有进行中 AI 任务时轮询周期收紧到 1500ms
    expect(pollerDelayCapture.getDelay?.()).toBe(1500)

    // 点击悬浮「更多」菜单中的「问 AI」，防连点：第二次点击不重复发请求，且不传旧版 model 参数
    await wrapper.get('[data-seq="1"]').trigger('pointerenter')
    await flushPromises()
    await wrapper.get('[data-seq="1"] .im-hover-tools button[aria-label="更多操作"]').trigger('click')
    await flushPromises()
    const askItem = askMenuItems.find((item) => item.label === '问 AI')
    expect(askItem).toBeTruthy()
    void askItem!.run()
    void askItem!.run()
    await flushPromises()
    expect(askSpy).toHaveBeenCalledTimes(1)
    expect(askSpy).toHaveBeenCalledWith('r1', 1, expect.objectContaining({ webSearch: true, forceNew: false }))
    expect(askSpy.mock.calls[0]?.[2]).not.toHaveProperty('model')

    resolveAsk({
      askId: 'ask-live',
      answerSeq: 2,
      status: 'running',
      alreadyExists: true,
      ask: activeAsk,
    })
    await flushPromises()

    // 完成后恢复 4500ms 常规轮询并调用 reschedule
    messagesSpy.mockResolvedValue({
      messages: [questionMsg, { ...aiMsg, body: '完成答案' }],
      reactions: [],
      attachments: [],
      conversions: [],
      aiAsks: [{ ...activeAsk, status: 'succeeded', canCancel: false }],
    })
    await vm.reload?.()
    await flushPromises()
    expect(pollerDelayCapture.getDelay?.()).toBe(4500)
    expect(pollerDelayCapture.reschedule).toHaveBeenCalled()
    expect(wrapper.get('[data-seq="2"]').text()).not.toContain('已编辑')
  })

  it('retries legacy failed WAO AI card via twin relay without model picker and surfaces offline twin guidance', async () => {
    const failedAsk: im.AiAsk = {
      id: 'ask-legacy-failed',
      targetSeq: 1,
      answerSeq: 2,
      requesterId: 'wg',
      requesterName: '娃哥',
      status: 'failed',
      webSearch: true,
      modelLabel: 'gpt-6-luna',
      errorMessage: 'Orca 模型池当前无可用模型',
      attemptCount: 1,
      canRetry: true,
      canCancel: false,
    }
    vi.spyOn(im, 'messages').mockResolvedValue({
      messages: [questionMsg, { ...aiMsg, body: 'AI 暂时未能回答：Orca 模型池当前无可用模型' }],
      reactions: [],
      attachments: [],
      conversions: [],
      aiAsks: [failedAsk],
    })
    const offlineMsg = '当前没有在线数字分身，请保持电脑端 WAO 在线并绑定分身后再使用'
    const retrySpy = vi.spyOn(im, 'retryAiAsk')
      .mockRejectedValueOnce(new Error(offlineMsg))
      .mockResolvedValueOnce({
        askId: 'dispatch-twin-1',
        answerSeq: 3,
        status: 'queued',
        alreadyExists: false,
        ask: {
          ...failedAsk,
          id: 'dispatch-twin-1',
          answerSeq: 3,
          status: 'queued',
          modelLabel: '娃哥·分身',
          canRetry: false,
          canCancel: true,
        },
      })

    const pinia = createPinia()
    setActivePinia(pinia)
    const session = useSessionStore()
    session.account = {
      accountId: 'acc-1',
      member: { id: 'wg', name: '娃哥', initial: '哥', color: '#4358d6', role: '管理员' },
    } as typeof session.account
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [{ path: '/communication', name: 'communication', component: { template: '<div />' } }],
    })
    await router.push('/communication')

    const wrapper = mount(RoomThread, {
      props: { room, people, contacts: [], title: '娃弟', visible: true },
      global: {
        plugins: [pinia, router],
        stubs: {
          ContextActionMenu: { template: '<div />', methods: { close() {}, openAt() {} } },
          ChatAvatarImage: true,
          ChatRichEditor: true,
          GroupConversationTabs: true,
          GroupMembers: true,
          GroupProfile: true,
          GroupAvatar: true,
          GroupBots: true,
          ConversationDailyArchiveSettings: true,
          WaterMessageEffect: true,
          DirectRhythmBar: true,
          DirectWaterStatus: true,
          DirectReadyStatus: true,
          WaoTimeStatusPill: true,
          MessageReadReceipt: true,
          ChatHistoryPanel: true,
          ChatEmojiPicker: true,
          ChatImageViewer: true,
          ChatShareDialog: true,
          ConfirmActionDialog: true,
          SettingsDialogShell: true,
        },
      },
    })

    const vm = wrapper.vm as unknown as { reload?: () => Promise<void> }
    await vm.reload?.()
    await flushPromises()

    // 历史失败 WAO AI 卡片不渲染模型选择下拉
    expect(wrapper.find('[aria-label="切换问答模型"]').exists()).toBe(false)

    // 第一次点击重试：无在线分身 → 清晰中文引导 toast
    await wrapper.get('[data-seq="2"] button.im-ai-btn-primary').trigger('click')
    await flushPromises()
    expect(retrySpy).toHaveBeenNthCalledWith(1, 'r1', 'ask-legacy-failed')
    expect(toastMock).toHaveBeenCalledWith(
      offlineMsg,
      'ri-error-warning-line',
      expect.objectContaining({ tone: 'error' }),
    )

    // 第二次点击重试：分身在线 → 走数字分身中继成功
    await wrapper.get('[data-seq="2"] button.im-ai-btn-primary').trigger('click')
    await flushPromises()
    expect(retrySpy).toHaveBeenNthCalledWith(2, 'r1', 'ask-legacy-failed')
    expect(toastMock).toHaveBeenCalledWith('已转交数字分身重新回答', 'ri-sparkling-2-line')
  })
})
