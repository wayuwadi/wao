import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import * as imApi from '@/api/conversations'
import { useConversations } from '@/stores/conversations'
import { useSessionStore } from '@/stores/session'
import OrcaTwinMessageView from '@/components/chat/OrcaTwinMessageView.vue'
import ChatAiAnswerView from '@/components/chat/ChatAiAnswerView.vue'
import ChatBranchSummaryPill from '@/components/chat/ChatBranchSummaryPill.vue'
import ChatBranchDrawer from '@/components/chat/ChatBranchDrawer.vue'
import MessageHoverToolbar from '@/components/chat/MessageHoverToolbar.vue'
import RoomThread from '@/components/chat/RoomThread.vue'

describe('chat-branch-v1 UI & SSE isolation', () => {
  let wrapper: VueWrapper | null = null

  beforeEach(() => {
    setActivePinia(createPinia())
    vi.restoreAllMocks()
  })

  afterEach(() => {
    wrapper?.unmount()
    wrapper = null
  })

  it('OrcaTwinMessageView & ChatAiAnswerView 保留精致卡片底栏并清除纯净上下文等工程技术标签', async () => {
    wrapper = mount(OrcaTwinMessageView, {
      props: {
        body: '已完成线上核验，2 项改动均已收敛。',
        canOperate: true,
        meta: {
          kind: 'orca_twin',
          state: 'succeeded',
          dispatchId: 'disp_1',
          botName: '娃哥（分身）',
          charCount: 24,
          collapsible: false,
        },
      },
    })
    expect(wrapper.text()).not.toContain('纯净上下文')
    expect(wrapper.text()).not.toContain('已仅继承本分支上下文')
    const branchBtn = wrapper.findAll('button').find((b) => b.text().includes('分支回复'))
    expect(branchBtn).toBeTruthy()
    await branchBtn!.trigger('click')
    expect(wrapper.emitted('branch')).toHaveLength(1)
    wrapper.unmount()

    // 抽屉内渲染：不渲染「已仅继承本分支上下文」技术标签，也不重复渲染「分支回复」按钮
    wrapper = mount(OrcaTwinMessageView, {
      props: {
        body: 'Mac 本机包号为 2.0.0-alpha.1976。',
        canOperate: true,
        inBranch: true,
        meta: {
          kind: 'orca_twin',
          state: 'succeeded',
          dispatchId: 'disp_2',
          botName: '娃哥（分身）',
          branchContextIsolated: true,
        },
      },
    })
    expect(wrapper.text()).not.toContain('纯净上下文')
    expect(wrapper.text()).not.toContain('已仅继承本分支上下文')
    expect(wrapper.findAll('button').some((b) => b.text().includes('分支回复'))).toBe(false)
    wrapper.unmount()

    // ChatAiAnswerView 主聊与抽屉态
    const ask: imApi.AiAsk = {
      id: 'ask-1',
      targetSeq: 10,
      answerSeq: 11,
      requesterId: 'wg',
      requesterName: '娃哥',
      status: 'succeeded',
      webSearch: true,
      modelLabel: 'Gemini',
      attemptCount: 1,
      canRetry: false,
      canCancel: false,
    }
    wrapper = mount(ChatAiAnswerView, {
      props: { body: '0 新建房间 + 上下文隔离。', ask },
    })
    expect(wrapper.text()).not.toContain('纯净上下文')
    const aiBranchBtn = wrapper.findAll('button').find((b) => b.text().includes('分支回复'))
    expect(aiBranchBtn).toBeTruthy()
    await aiBranchBtn!.trigger('click')
    expect(wrapper.emitted('branch')).toHaveLength(1)
    wrapper.unmount()

    wrapper = mount(ChatAiAnswerView, {
      props: { body: '仅扩展 1 列 thread_root_seq。', ask, inBranch: true },
    })
    expect(wrapper.text()).not.toContain('已仅继承本分支上下文')
    expect(wrapper.findAll('button').some((b) => b.text().includes('分支回复'))).toBe(false)
  })

  it('ChatBranchSummaryPill 渲染企微风摘要胶囊与 generating 呼吸态', async () => {
    wrapper = mount(ChatBranchSummaryPill, {
      props: {
        summary: {
          rootSeq: 101,
          replyCount: 4,
          participantNames: ['娃哥（分身）', '娃哥'],
          boundTwinBotId: 'twin-1',
          boundTwinName: '娃哥（分身）',
          boundAi: false,
          generating: false,
        },
      },
    })
    expect(wrapper.text()).toContain('娃哥（分身） 等 4 条分支回复')
    expect(wrapper.find('.im-branch-pill-dot').exists()).toBe(false)
    await wrapper.trigger('click')
    expect(wrapper.emitted('open')).toHaveLength(1)

    await wrapper.setProps({
      active: true,
      summary: {
        rootSeq: 101,
        replyCount: 5,
        participantNames: ['娃哥（分身）', '娃哥'],
        boundTwinBotId: 'twin-1',
        boundTwinName: '娃哥（分身）',
        boundAi: false,
        generating: true,
      },
    })
    expect(wrapper.classes()).toContain('is-active')
    expect(wrapper.classes()).toContain('is-generating')
    expect(wrapper.find('.im-branch-pill-dot').exists()).toBe(true)
    expect(wrapper.text()).toContain('思考中…')
  })

  it('MessageHoverToolbar 提供普通消息分支回复入口', async () => {
    wrapper = mount(MessageHoverToolbar, {
      props: {
        quickReactions: [],
        canQuote: true,
        canBranch: true,
      },
    })
    const branchBtn = wrapper.get('button.im-quick-branch')
    expect(branchBtn.attributes('aria-label')).toBe('分支回复')
    await branchBtn.trigger('click')
    expect(wrapper.emitted('branch')).toHaveLength(1)
  })

  it('ChatBranchDrawer 支持免 @ 自动续聊、一键切回仅人工讨论、同款精致分身卡、失败保留草稿与 SSE 实时增量', async () => {
    const rootCard: imApi.Message = {
      seq: 101,
      senderId: 'bot:twin-1',
      author: '娃哥（分身）',
      body: '全部 2 项改动均已收敛。',
      replySeq: 100,
      quote: null,
      fileName: null,
      mediaType: null,
      createdAt: '2026-12-30T17:12:00Z',
      revision: 0,
      recalled: false,
      meta: {
        kind: 'orca_twin',
        state: 'succeeded',
        groupBotId: 'twin-1',
        botName: '娃哥（分身）',
      },
    }
    const originQ: imApi.Message = {
      seq: 100,
      senderId: 'wg',
      author: '娃哥',
      body: '@娃哥（分身） 核查一下今日 PR 收敛状态',
      replySeq: null,
      quote: null,
      fileName: null,
      mediaType: null,
      createdAt: '2026-12-30T17:11:00Z',
      revision: 0,
      recalled: false,
    }
    const threadResp: imApi.ThreadPage = {
      rootMessage: rootCard,
      originQuestion: originQ,
      messages: [
        {
          seq: 105,
          senderId: 'wg',
          author: '娃哥',
          body: 'Mac 构建版本号确认一下',
          replySeq: null,
          quote: null,
          fileName: null,
          mediaType: null,
          createdAt: '2026-12-30T17:13:00Z',
          revision: 0,
          recalled: false,
          threadRootSeq: 101,
        },
        {
          seq: 106,
          senderId: 'bot:twin-1',
          author: '娃哥（分身）',
          body: 'Mac 本机包号为 **2.0.0-alpha.1976**。',
          replySeq: 105,
          quote: null,
          fileName: null,
          mediaType: null,
          createdAt: '2026-12-30T17:13:15Z',
          revision: 0,
          recalled: false,
          threadRootSeq: 101,
          meta: {
            kind: 'orca_twin',
            state: 'succeeded',
            groupBotId: 'twin-1',
            botName: '娃哥（分身）',
            branchContextIsolated: true,
          },
        },
      ],
      hasMore: false,
      threadSummary: {
        rootSeq: 101,
        replyCount: 2,
        participantNames: ['娃哥（分身）', '娃哥'],
        boundTwinBotId: 'twin-1',
        boundTwinName: '娃哥（分身）',
        boundAi: false,
        generating: false,
      },
      aiAsks: [],
    }
    vi.spyOn(imApi, 'threadMessages').mockResolvedValue(threadResp)
    const sendSpy = vi.spyOn(imApi, 'send').mockResolvedValue(107)

    wrapper = mount(ChatBranchDrawer, {
      props: {
        roomId: 'r1',
        rootSeq: 101,
        me: 'wg',
        people: [
          { roomId: 'r1', memberId: 'wg', name: '娃哥', joinedSeq: 0, readSeq: 106 },
          { roomId: 'r1', memberId: 'wd', name: '娃弟', joinedSeq: 0, readSeq: 106 },
        ],
        initialRootMessage: rootCard,
      },
    })
    await flushPromises()

    // 1. 顶部固定原提问 + 固定精致根卡 + 零绿色技术横幅 + 抽屉内同款精致分身卡 + 点击根卡回跳原文
    expect(wrapper.get('[data-testid="branch-root-pin"]').text()).toContain('原提问 · 娃哥')
    expect(wrapper.get('[data-testid="branch-pinned-root-card"]').text()).toContain('首答卡')
    expect(wrapper.find('[data-testid="branch-context-bar"]').exists()).toBe(false)
    expect(wrapper.text()).not.toContain('纯净上下文')
    expect(wrapper.text()).not.toContain('隔离态')
    expect(wrapper.findAllComponents(OrcaTwinMessageView).length).toBeGreaterThanOrEqual(1)
    await wrapper.get('[data-testid="branch-root-pin"]').trigger('click')
    expect(wrapper.emitted('locateRoot')).toEqual([[101]])

    // 2. 默认免 @ 自动续聊
    expect(wrapper.get('[data-testid="branch-auto-bar"]').text()).toContain('免重复 @，自动续聊 娃哥（分身）')
    const textarea = wrapper.get('textarea.im-branch-input')
    await textarea.setValue('iOS 是否也同步好了？')
    await wrapper.get('[data-testid="branch-send-btn"]').trigger('click')
    await flushPromises()
    expect(sendSpy).toHaveBeenLastCalledWith(
      'r1',
      expect.objectContaining({
        body: 'iOS 是否也同步好了？',
        threadRootSeq: 101,
        autoContinueTarget: 'twin',
        autoContinueTwinBotId: 'twin-1',
      }),
    )

    // 3. 1 键切换为「仅人工讨论」，发送携带 autoContinueTarget: 'none'
    await wrapper.get('[data-testid="branch-auto-toggle"]').trigger('click')
    expect(wrapper.get('[data-testid="branch-auto-bar"]').text()).toContain('仅人工讨论')
    sendSpy.mockResolvedValueOnce(108)
    await textarea.setValue('先由我们两个人核对一下')
    await wrapper.get('[data-testid="branch-send-btn"]').trigger('click')
    await flushPromises()
    expect(sendSpy).toHaveBeenLastCalledWith(
      'r1',
      expect.objectContaining({
        body: '先由我们两个人核对一下',
        threadRootSeq: 101,
        autoContinueTarget: 'none',
      }),
    )

    // 4. 发送失败保护草稿不丢失
    sendSpy.mockRejectedValueOnce(new Error('网络波动'))
    await textarea.setValue('需要保留的草稿')
    await wrapper.get('[data-testid="branch-send-btn"]').trigger('click')
    await flushPromises()
    expect((textarea.element as HTMLTextAreaElement).value).toBe('需要保留的草稿')
    expect(wrapper.text()).toContain('网络波动')

    // 5. SSE thread_message 实时追加至抽屉消息流
    const store = useConversations()
    store.threadMessageHint = {
      roomId: 'r1',
      rootSeq: 101,
      message: {
        seq: 109,
        senderId: 'bot:twin-1',
        author: '娃哥（分身）',
        body: 'SSE 实时推送的分身卡片回答。',
        replySeq: 107,
        quote: null,
        fileName: null,
        mediaType: null,
        createdAt: '2026-12-30T17:15:00Z',
        revision: 0,
        recalled: false,
        threadRootSeq: 101,
        meta: {
          kind: 'orca_twin',
          state: 'succeeded',
          groupBotId: 'twin-1',
          botName: '娃哥（分身）',
          branchContextIsolated: true,
        },
      },
      tick: 1,
    }
    await flushPromises()
    expect(wrapper.text()).toContain('SSE 实时推送的分身卡片回答')

    // 6. Esc 关闭抽屉
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    expect(wrapper.emitted('close')).toHaveLength(1)
  })

  it('RoomThread 消费 thread_summary SSE 实时更新胶囊且主聊零污染，普通消息可一键打开分支抽屉', async () => {
    const pinia = createPinia()
    setActivePinia(pinia)
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [{ path: '/communication', component: { template: '<div />' } }],
    })
    await router.push('/communication')
    await router.isReady()

    const session = useSessionStore()
    session.account = {
      accountId: 'acc-wg',
      displayName: '娃哥',
      member: { id: 'wg', name: '娃哥', initial: '哥', color: '#4358d6', role: '成员' },
    } as never

    const room: imApi.Room = {
      id: 'r1',
      direct: false,
      title: '研发群',
      ownerId: 'wg',
      lastSeq: 12,
      updatedAt: '2026-12-30T17:10:00Z',
      joinedSeq: 0,
      readSeq: 12,
      pinned: false,
      muted: false,
      preview: '主聊消息',
      unread: 0,
    }
    const people: imApi.Participant[] = [
      { roomId: 'r1', memberId: 'wg', name: '娃哥', joinedSeq: 0, readSeq: 12 },
      { roomId: 'r1', memberId: 'wd', name: '娃弟', joinedSeq: 0, readSeq: 12 },
    ]
    const plainMsg: imApi.Message = {
      seq: 10,
      senderId: 'wd',
      author: '娃弟',
      body: '普通消息也支持右键分支回复',
      replySeq: null,
      quote: null,
      fileName: null,
      mediaType: null,
      createdAt: '2026-12-30T17:10:00Z',
      revision: 0,
      recalled: false,
    }
    const twinMsg: imApi.Message = {
      seq: 11,
      senderId: 'bot:twin-1',
      author: '娃哥（分身）',
      body: '已完成核验，主聊保留精致分身卡。',
      replySeq: 10,
      quote: null,
      fileName: null,
      mediaType: null,
      createdAt: '2026-12-30T17:11:00Z',
      revision: 0,
      recalled: false,
      meta: {
        kind: 'orca_twin',
        state: 'succeeded',
        groupBotId: 'twin-1',
        botName: '娃哥（分身）',
      },
      threadSummary: {
        rootSeq: 11,
        replyCount: 2,
        participantNames: ['娃哥（分身）', '娃哥'],
        boundTwinBotId: 'twin-1',
        boundTwinName: '娃哥（分身）',
        boundAi: false,
        generating: false,
      },
    }

    const page: imApi.Page = {
      messages: [plainMsg, twinMsg],
      reactions: [],
      attachments: [],
      conversions: [],
      aiAsks: [],
    }
    vi.spyOn(imApi, 'messages').mockResolvedValue(page)
    vi.spyOn(imApi, 'groupBots').mockResolvedValue([])
    vi.spyOn(imApi, 'groupInfo').mockResolvedValue({ announcement: null, links: [] })
    vi.spyOn(imApi, 'read').mockResolvedValue(undefined)
    const store = useConversations()
    vi.spyOn(store, 'recentPage').mockReturnValue({ page } as never)
    vi.spyOn(store, 'fetchLatestPage').mockResolvedValue(page)
    vi.spyOn(store, 'warmRoomImages').mockResolvedValue(undefined)
    vi.spyOn(imApi, 'threadMessages').mockResolvedValue({
      rootMessage: plainMsg,
      originQuestion: null,
      messages: [],
      hasMore: false,
      threadSummary: {
        rootSeq: 10,
        replyCount: 0,
        participantNames: [],
        boundTwinBotId: null,
        boundTwinName: null,
        boundAi: false,
        generating: false,
      },
      aiAsks: [],
    })

    wrapper = mount(RoomThread, {
      props: {
        room,
        title: room.title,
        people,
        contacts: [],
        visible: true,
      },
      global: {
        plugins: [pinia, router],
        stubs: {
          GroupConversationTabs: true,
          ChatRichEditor: true,
          ChatEmojiPicker: true,
          WaoTimeStatusPill: true,
        },
      },
    })
    const vm = wrapper.vm as unknown as { reload?: () => Promise<void> }
    await vm.reload?.()
    await flushPromises()

    // 主聊仅 2 条消息，且展示摘要胶囊
    expect(wrapper.findAll('article.im-message')).toHaveLength(2)
    expect(wrapper.get('[data-testid="chat-branch-summary-pill"]').text()).toContain('娃哥（分身） 等 2 条分支回复')

    // SSE 推送 thread_summary（generating=true, replyCount=3）+ thread_message -> 胶囊实时更新，主聊消息条数仍严格为 2！
    store.threadMessageHint = {
      roomId: 'r1',
      rootSeq: 11,
      message: {
        seq: 13,
        senderId: 'wg',
        author: '娃哥',
        body: '这是一条绝不污染主聊的分支消息',
        replySeq: null,
        quote: null,
        fileName: null,
        mediaType: null,
        createdAt: '2026-12-30T17:12:00Z',
        revision: 0,
        recalled: false,
        threadRootSeq: 11,
      },
      tick: 1,
    }
    store.threadSummaryHint = {
      roomId: 'r1',
      rootSeq: 11,
      threadSummary: {
        rootSeq: 11,
        replyCount: 3,
        participantNames: ['娃哥（分身）', '娃哥'],
        boundTwinBotId: 'twin-1',
        boundTwinName: '娃哥（分身）',
        boundAi: false,
        generating: true,
      },
      tick: 1,
    }
    await flushPromises()

    expect(wrapper.findAll('article.im-message')).toHaveLength(2)
    expect(wrapper.find('.im-stream').text()).not.toContain('这是一条绝不污染主聊的分支消息')
    expect(wrapper.get('[data-testid="chat-branch-summary-pill"]').text()).toContain('3 条分支回复')
    expect(wrapper.get('[data-testid="chat-branch-summary-pill"]').text()).toContain('思考中…')

    // 点击普通消息悬停工具条的「分支回复」按钮打开右侧抽屉
    await wrapper.findAll('article.im-message')[0]!.trigger('pointerenter')
    await flushPromises()
    await wrapper.findAll('button.im-quick-branch')[0]!.trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-testid="chat-branch-drawer"]').exists()).toBe(true)

    // 点击抽屉顶部根消息卡片回跳主聊原文并轻高亮
    Element.prototype.scrollIntoView = vi.fn()
    await wrapper.get('[data-testid="branch-root-pin"]').trigger('click')
    await flushPromises()
    expect(Element.prototype.scrollIntoView).toHaveBeenCalled()
  })

  it('普通分支乐观回复使用本地 ISO 时间戳，杜绝东八区 8 小时偏移（15:58 vs 07:59）', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-31T15:59:00+08:00'))
    try {
      const rootMsg: imApi.Message = {
        seq: 6330,
        senderId: 'wd',
        author: '娃弟',
        body: '服务端本地时间 15:58 的根消息',
        replySeq: null,
        quote: null,
        fileName: null,
        mediaType: null,
        createdAt: '2026-12-31T15:58:00.123456',
        revision: 0,
        recalled: false,
      }
      vi.spyOn(imApi, 'threadMessages').mockResolvedValue({
        rootMessage: rootMsg,
        originQuestion: null,
        messages: [],
        hasMore: false,
        threadSummary: {
          rootSeq: 6330,
          replyCount: 0,
          participantNames: [],
          boundTwinBotId: null,
          boundTwinName: null,
          boundAi: false,
          generating: false,
        },
        aiAsks: [],
      })
      vi.spyOn(imApi, 'send').mockResolvedValue(6331)

      wrapper = mount(ChatBranchDrawer, {
        props: {
          roomId: 'r1',
          rootSeq: 6330,
          me: 'wg',
          people: [
            { roomId: 'r1', memberId: 'wg', name: '娃哥', joinedSeq: 0, readSeq: 6330 },
            { roomId: 'r1', memberId: 'wd', name: '娃弟', joinedSeq: 0, readSeq: 6330 },
          ],
          initialRootMessage: rootMsg,
        },
      })
      await flushPromises()

      expect(wrapper.get('.im-branch-root-time').text()).toBe('15:58')
      await wrapper.get('textarea.im-branch-input').setValue('刚发的普通分支回复')
      await wrapper.get('[data-testid="branch-send-btn"]').trigger('click')
      await flushPromises()

      const replyTime = wrapper.get('[data-branch-seq="6331"] .im-branch-time').text()
      expect(replyTime).toBe('15:59')
      expect(replyTime).not.toBe('07:59')
      const summaryEmits = wrapper.emitted('summaryUpdated') ?? []
      const lastSummary = summaryEmits[summaryEmits.length - 1]?.[1] as imApi.ThreadSummary | undefined
      expect(lastSummary?.latestReplyAt).toMatch(/^2026-12-31T15:59:00/)
      expect(lastSummary?.latestReplyAt).not.toContain('Z')
    } finally {
      vi.useRealTimers()
    }
  })
})
