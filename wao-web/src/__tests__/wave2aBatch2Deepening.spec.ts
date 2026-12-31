import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import * as imApi from '@/api/conversations'
import { http } from '@/api/http'
import { useWeReadStore } from '@/stores/weread'
import { useDataStore } from '@/stores/data'
import ChatBranchDrawer from '@/components/chat/ChatBranchDrawer.vue'
import ChatBranchSummaryPill from '@/components/chat/ChatBranchSummaryPill.vue'
import WeReadStudyView from '@/views/WeReadStudyView.vue'
import NotificationFeedPanel from '@/components/notifications/NotificationFeedPanel.vue'
import {
  __resetBranchUnreadForTest,
  hasBranchUnread,
  markBranchSeen,
  recordBranchIncoming,
} from '@/utils/chatBranchUnread'
import type { NotificationCenterSnapshot } from '@/api/notificationCenter'

describe('Wave 2A Batch 2 闭环深化', () => {
  let wrapper: VueWrapper | null = null

  beforeEach(() => {
    setActivePinia(createPinia())
    vi.restoreAllMocks()
    __resetBranchUnreadForTest()
    window.localStorage.clear()
  })

  afterEach(() => {
    wrapper?.unmount()
    wrapper = null
  })

  it('1. 分支抽屉：同时发送到主会话（默认未勾 + 发完复位）与分支内转待办二次取消', async () => {
    const sendSpy = vi.spyOn(imApi, 'send').mockResolvedValue(22)
    vi.spyOn(imApi, 'threadMessages').mockResolvedValue({
      rootMessage: {
        seq: 10,
        senderId: 'wage',
        author: '娃哥',
        body: '讨论 Wave 2A 闭环',
        replySeq: null,
        quote: null,
        fileName: null,
        mediaType: null,
        createdAt: '2026-12-30T10:00:00+08:00',
        revision: 0,
        recalled: false,
      },
      messages: [
        {
          seq: 21,
          senderId: 'wadi',
          author: '娃弟',
          body: '今天把分支转待办补齐',
          replySeq: null,
          quote: null,
          fileName: null,
          mediaType: null,
          createdAt: '2026-12-30T10:02:00+08:00',
          revision: 0,
          recalled: false,
          threadRootSeq: 10,
        },
      ],
      hasMore: false,
      threadSummary: {
        rootSeq: 10,
        replyCount: 1,
        participantNames: ['娃弟'],
        boundAi: false,
        generating: false,
      },
    })

    const converted = new Set<number>()
    wrapper = mount(ChatBranchDrawer, {
      props: {
        roomId: 'room-1',
        rootSeq: 10,
        me: 'wage',
        people: [{ roomId: 'room-1', memberId: 'wage', name: '娃哥', joinedSeq: 0, readSeq: 10 }],
        isTodoConverted: (seq: number) => converted.has(seq),
      },
    })
    await flushPromises()

    // 1a. 默认未勾选「同时发送到主会话」
    const syncCheckbox = wrapper.find<HTMLInputElement>('[data-testid="branch-also-send-main"]')
    expect(syncCheckbox.exists()).toBe(true)
    expect(syncCheckbox.element.checked).toBe(false)

    // 勾选后发送，校验 alsoSendToMain: true 透传，且发送后自动复位
    await syncCheckbox.setValue(true)
    await wrapper.find('textarea').setValue('同步主聊结论')
    await wrapper.find('[data-testid="branch-send-btn"]').trigger('click')
    await flushPromises()

    expect(sendSpy).toHaveBeenCalledWith(
      'room-1',
      expect.objectContaining({
        body: '同步主聊结论',
        threadRootSeq: 10,
        alsoSendToMain: true,
      }),
    )
    expect(syncCheckbox.element.checked).toBe(false)
    expect(wrapper.emitted('syncedMain')).toHaveLength(1)

    // 1b. 分支内未转换消息 0 常驻按钮，悬停后单实例轻操作条触发转待办，已转换态留极简微标支持二次取消
    expect(wrapper.find('[data-testid="branch-msg-todo-btn"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="branch-msg-note-btn"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="branch-msg-converted-badges"]').exists()).toBe(false)

    const msgRow = wrapper.get('[data-branch-seq="21"]')
    await msgRow.trigger('mouseenter')
    expect(wrapper.findAll('[data-testid="branch-msg-hover-bar"]')).toHaveLength(1)
    const todoBtn = wrapper.get('[data-testid="branch-msg-todo-btn"]')
    expect(todoBtn.text()).toContain('转待办')
    await todoBtn.trigger('click')
    expect(wrapper.emitted('toggleTodo')?.length).toBe(1)

    converted.add(21)
    await wrapper.setProps({ isTodoConverted: (seq: number) => converted.has(seq) })
    await msgRow.trigger('mouseleave')
    expect(wrapper.find('[data-testid="branch-msg-hover-bar"]').exists()).toBe(false)
    const todoBadge = wrapper.get('[data-testid="branch-msg-todo-badge"]')
    expect(todoBadge.text()).toContain('已转待办')
    await todoBadge.trigger('click')
    expect(wrapper.emitted('toggleTodo')?.length).toBe(2)
  })

  it('2. 分支未读微点：未打开抽屉收到新回复亮品牌蓝微点，打开后清零', async () => {
    expect(hasBranchUnread('room-1', 10)).toBe(false)
    expect(recordBranchIncoming('room-1', 10, 25)).toBe(true)
    expect(hasBranchUnread('room-1', 10)).toBe(true)

    wrapper = mount(ChatBranchSummaryPill, {
      props: {
        summary: {
          rootSeq: 10,
          replyCount: 2,
          participantNames: ['娃弟'],
          boundAi: false,
          generating: false,
        },
        active: false,
        unread: hasBranchUnread('room-1', 10),
      },
    })
    expect(wrapper.find('[data-testid="branch-pill-unread-dot"]').exists()).toBe(true)
    expect(wrapper.classes()).toContain('is-unread')

    // 打开分支后清零
    markBranchSeen('room-1', 10, 25)
    expect(hasBranchUnread('room-1', 10)).toBe(false)
    await wrapper.setProps({ unread: hasBranchUnread('room-1', 10), active: true })
    expect(wrapper.find('[data-testid="branch-pill-unread-dot"]').exists()).toBe(false)
  })

  it('3. 微信读书书房二期：书内搜索过滤 + 整章/全书存小记 + 分享金句记忆上次会话', async () => {
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/reading', component: { template: '<div />' } },
        { path: '/settings', component: { template: '<div />' } },
      ],
    })
    await router.push('/reading')
    await router.isReady()

    const wereadStore = useWeReadStore()
    const mockBinding = {
      bound: true,
      maskedKey: 'wr_****',
      status: 'active',
      updatedAt: '2026-12-30T10:00:00+08:00',
    } as never
    const mockOverview = {
      shelfTotalCount: 2,
      ebookCount: 2,
      albumCount: 0,
      mpCount: 0,
      stale: false,
      books: [
        {
          bookId: 'b1',
          title: '系统思考',
          author: '德内拉',
          cover: '',
          category: '思维',
          progress: 68,
          readingTimeSec: 3600,
          totalNoteCount: 2,
          readUpdateTime: 1000,
          secret: 0,
        },
        {
          bookId: 'b2',
          title: '私密日记',
          author: '匿名',
          cover: '',
          category: '私密',
          progress: 20,
          readingTimeSec: 300,
          totalNoteCount: 1,
          readUpdateTime: 900,
          secret: 1,
        },
      ],
      albums: [],
    } as never
    vi.spyOn(wereadStore, 'loadBinding').mockImplementation(async () => {
      wereadStore.binding = mockBinding
      wereadStore.bindingLoaded = true
      return mockBinding
    })
    vi.spyOn(wereadStore, 'loadOverview').mockImplementation(async () => {
      wereadStore.overview = mockOverview
      return mockOverview
    })

    const httpGetSpy = vi.spyOn(http, 'get').mockImplementation(async (url: string) => {
      if (url.includes('/notes')) {
        return {
          data: {
            code: 0,
            message: 'ok',
            data: {
              book: { bookId: 'b1', title: '系统思考', secret: 0 },
              chapters: [
                {
                  chapterUid: 1,
                  chapterTitle: '第一章 反馈回路',
                  items: [
                    { id: 'n1', markText: '增强回路会放大系统变化', thoughtText: '复利效应的核心', createdAt: '2026-12-30' },
                  ],
                },
                {
                  chapterUid: 2,
                  chapterTitle: '第二章 杠杆点',
                  items: [
                    {
                      id: 'n2',
                      markText: '改变系统目标是最高杠杆点 <img src=x onerror=alert(1)>',
                      thoughtText: '杠杆点需要结合实践复盘',
                      createdAt: '2026-12-30',
                    },
                  ],
                },
              ],
            },
          },
        } as never
      }
      if (url === '/api/conversations') {
        return {
          data: {
            code: 0,
            message: 'ok',
            data: {
              rooms: [
                { id: 'r-first', title: '日常群', direct: false },
                { id: 'r-book', title: '读书会群', direct: false },
              ],
              people: [],
              calls: [],
            },
          },
        } as never
      }
      return { data: { code: 0, message: 'ok', data: {} } } as never
    })
    const httpPostSpy = vi.spyOn(http, 'post').mockResolvedValue({
      data: { code: 0, message: 'ok', data: {} },
    } as never)

    const dataStore = useDataStore()
    const addNoteSpy = vi.spyOn(dataStore, 'addNote').mockResolvedValue('note-created-1')

    wrapper = mount(WeReadStudyView, {
      global: { plugins: [router], stubs: { Teleport: true } },
    })
    await flushPromises()
    expect(httpGetSpy).toHaveBeenCalled()

    // 3a. 书内笔记即时关键词搜索 + XSS 安全 <mark> 高亮（划线正文与想法文本）
    expect(wrapper.findAll('[data-testid="weread-note-item"]')).toHaveLength(2)
    await wrapper.find('[data-testid="weread-note-search-input"]').setValue('杠杆点')
    expect(wrapper.findAll('[data-testid="weread-note-item"]')).toHaveLength(1)
    expect(wrapper.find('[data-testid="weread-note-search-count"]').text()).toContain('命中 1 / 2 条')
    const marks = wrapper.findAll('[data-testid="weread-note-mark"]')
    expect(marks).toHaveLength(2)
    expect(marks[0]!.element.tagName).toBe('MARK')
    expect(marks[0]!.text()).toBe('杠杆点')
    expect(marks[1]!.text()).toBe('杠杆点')
    // XSS 安全校验：原文含 <img onerror=...> 时绝不注入真实 img DOM 节点
    await wrapper.find('[data-testid="weread-note-search-input"]').setValue('<img src=x')
    expect(wrapper.find('[data-testid="weread-note-quote"] img').exists()).toBe(false)
    expect(wrapper.find('[data-testid="weread-note-mark"]').text()).toBe('<img src=x')
    await wrapper.find('[data-testid="weread-note-search-clear"]').trigger('click')
    expect(wrapper.findAll('[data-testid="weread-note-item"]')).toHaveLength(2)
    expect(wrapper.findAll('[data-testid="weread-note-mark"]')).toHaveLength(0)

    // 3b. 整章存小记 & 全书存小记
    await wrapper.find('[data-testid="weread-save-chapter-notes-btn"]').trigger('click')
    await flushPromises()
    expect(addNoteSpy).toHaveBeenCalledWith(
      expect.stringContaining('增强回路会放大系统变化'),
      expect.stringContaining('第一章 反馈回路'),
      undefined,
      undefined,
      ['阅读'],
    )

    await wrapper.find('[data-testid="weread-save-book-notes-btn"]').trigger('click')
    await flushPromises()
    expect(addNoteSpy).toHaveBeenCalledWith(
      expect.stringContaining('改变系统目标是最高杠杆点'),
      '全书书摘 · 《系统思考》',
      undefined,
      undefined,
      ['阅读'],
    )

    // 3c. 分享金句记住上次成功分享的 roomId（书摘 5 常驻按钮已收敛至单实例菜单）
    window.localStorage.setItem('wao.weread.lastShareRoomId.v1', 'r-book')
    await wrapper.get('[data-testid="weread-note-item"]').trigger('mouseenter')
    await wrapper.get('[data-testid="weread-action-more"]').trigger('click')
    await flushPromises()
    const shareMenuItem = wrapper.findAll('[role="menuitem"]').find((b) => b.text().includes('发金句'))
    expect(shareMenuItem).toBeTruthy()
    await shareMenuItem!.trigger('click')
    await flushPromises()
    const select = wrapper.find<HTMLSelectElement>('#weread-share-room')
    expect(select.element.value).toBe('r-book')

    await select.setValue('r-first')
    const confirmBtn = wrapper.findAll('button').find((b) => b.text().includes('发送金句卡'))
    await confirmBtn!.trigger('click')
    await flushPromises()
    expect(httpPostSpy).toHaveBeenCalledWith(
      '/api/weread/share-quote',
      expect.objectContaining({ roomId: 'r-first' }),
    )
    expect(window.localStorage.getItem('wao.weread.lastShareRoomId.v1')).toBe('r-first')
  })

  it('4. 通知中心 5 项来源筛选精准联动并聚焦 Orca 桶', async () => {
    const snapshot: NotificationCenterSnapshot = {
      unreadCount: 4,
      readAt: null,
      loginUsage: [],
      events: [
        {
          id: 'chat-1',
          type: 'INTERNAL',
          title: '娃弟在群聊提到了你',
          detail: '分支回复有新消息',
          actorName: '娃弟',
          occurredAt: '2026-12-30T10:05:00+08:00',
          targetPath: '/communication?room=r1',
          severity: 'INFO',
        },
        {
          id: 'task-created:t1',
          type: 'TASK_CREATED',
          title: '完成 Wave 2A 验收',
          detail: '新建待办任务',
          actorName: '娃哥',
          occurredAt: '2026-12-30T10:04:00+08:00',
          targetPath: '/projects/p1?task=t1',
          severity: 'INFO',
        },
        {
          id: 'ai-run:1',
          type: 'AI_RUN',
          title: 'Orca 分身调研完成',
          detail: '已回写结论卡片',
          actorName: '娃哥（分身）',
          occurredAt: '2026-12-30T10:03:00+08:00',
          targetPath: '/dashboard',
          severity: 'SUCCESS',
        },
        {
          id: 'study-1',
          type: 'INTERNAL',
          title: '微信读书划线已同步',
          detail: '《系统思考》新增 3 条笔记',
          actorName: null,
          occurredAt: '2026-12-30T10:02:00+08:00',
          targetPath: '/reading',
          severity: 'INFO',
        },
      ],
    }

    wrapper = mount(NotificationFeedPanel, {
      props: {
        snapshot,
        loading: false,
        refreshing: false,
        markingRead: false,
        loadError: '',
        readError: '',
        unreadCount: 4,
        unreadLabel: '4',
        hasUnread: true,
        isEventUnread: () => true,
        chatUnreadCount: 3,
      },
      slots: {
        priority: '<div data-testid="mock-orca-bucket">Orca 待决桶</div>',
      },
    })

    // 默认全部来源：4 条事件 + Orca 桶 + 未读聊天条，且无多余「5 项来源筛选」标题文案
    expect(wrapper.text()).not.toContain('5 项来源筛选')
    expect(wrapper.findAll('.event-row')).toHaveLength(4)
    expect(wrapper.find('[data-testid="mock-orca-bucket"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="chat-unread-strip"]').exists()).toBe(true)

    // 切换 Orca：置顶聚焦 Orca 桶，仅保留 AI/Orca 事件，隐藏聊天条
    await wrapper.find('[data-testid="source-filter-orca"]').trigger('click')
    expect(wrapper.find('[data-testid="orca-priority-slot"]').classes()).toContain('is-focused')
    expect(wrapper.find('[data-testid="mock-orca-bucket"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="chat-unread-strip"]').exists()).toBe(false)
    expect(wrapper.findAll('.event-row')).toHaveLength(1)
    expect(wrapper.text()).toContain('Orca 分身调研完成')

    // 切换 聊天：显示聊天条与聊天事件，隐藏 Orca 桶
    await wrapper.find('[data-testid="source-filter-chat"]').trigger('click')
    expect(wrapper.find('[data-testid="mock-orca-bucket"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="chat-unread-strip"]').exists()).toBe(true)
    expect(wrapper.findAll('.event-row')).toHaveLength(1)
    expect(wrapper.text()).toContain('娃弟在群聊提到了你')

    // 切换 待办
    await wrapper.find('[data-testid="source-filter-todo"]').trigger('click')
    expect(wrapper.findAll('.event-row')).toHaveLength(1)
    expect(wrapper.text()).toContain('完成 Wave 2A 验收')

    // 切换 书房与知识
    await wrapper.find('[data-testid="source-filter-study"]').trigger('click')
    expect(wrapper.findAll('.event-row')).toHaveLength(1)
    expect(wrapper.text()).toContain('微信读书划线已同步')
  })

  it('5. @分身 / 问 AI 透传 includeRecentContext 与 alsoSendToMain 向后兼容契约', async () => {
    const httpModule = await import('@/api/http')
    const postSpy = vi.spyOn(httpModule.http, 'post').mockResolvedValue({
      data: { code: 0, message: 'ok', data: 99 },
    } as never)

    await imApi.send('room-1', {
      nonce: 'n-ctx-1',
      body: '@分身 帮我总结',
      includeRecentContext: true,
    })
    expect(postSpy).toHaveBeenCalledWith(
      '/api/conversations/room-1/messages',
      expect.objectContaining({ includeRecentContext: true }),
    )

    await imApi.askAi('room-1', 12, {
      clientRequestId: 'ai_req_12345678',
      webSearch: true,
      includeRecentContext: true,
    })
    expect(postSpy).toHaveBeenCalledWith(
      '/api/conversations/room-1/messages/12/ask-ai',
      expect.objectContaining({ includeRecentContext: true }),
    )
  })
})
