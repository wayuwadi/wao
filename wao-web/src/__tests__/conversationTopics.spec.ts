import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import type { AuthSession } from '@/api/auth'
import { http } from '@/api/http'
import * as im from '@/api/conversations'
import { connectConversationEvents } from '@/api/conversationEvents'
import CommunicationView from '@/views/CommunicationView.vue'
import TopicContextBar from '@/components/chat/TopicContextBar.vue'
import MessageConversionBadges from '@/components/chat/MessageConversionBadges.vue'
import OrcaHandoffDialog from '@/components/chat/OrcaHandoffDialog.vue'
import { useConversations } from '@/stores/conversations'
import { useSessionStore } from '@/stores/session'
import { extractChatOrcaPayload } from '@/utils/chatOrcaHandoff'

const ROOM_ID = '0123456789abcdef0123456789abcdef'
const TOPIC_ID = 'fedcba9876543210fedcba9876543210'

function makeTopicMeta(overrides: Partial<im.TopicMetaDto> = {}): im.TopicMetaDto {
  return {
    roomId: TOPIC_ID,
    parentRoomId: ROOM_ID,
    parentRoomTitle: '娃哥',
    sourceSeqs: [12],
    status: 'open',
    visibility: 'shared',
    createdBy: 'wd',
    orcaOwnerMemberId: 'wd',
    orcaBotId: 'bot-wao',
    orcaBotName: 'WAO负责人',
    orcaNodeId: 'mac-home',
    orcaChatId: 'chat-uuid-1',
    orcaAutoDispatch: true,
    orcaTriggerPolicy: 'owner_only',
    lastDispatchedSeq: 3,
    createdAt: '2026-12-20T10:00:00',
    updatedAt: '2026-12-20T10:05:00',
    resolvedAt: null,
    ...overrides,
  }
}

function makeRoom(overrides: Partial<im.Room> & Pick<im.Room, 'id' | 'title'>): im.Room {
  return {
    direct: false,
    roomKind: 'group',
    ownerId: 'wd',
    lastSeq: 10,
    updatedAt: '2026-12-20T18:30:00Z',
    joinedSeq: 0,
    readSeq: 10,
    pinned: false,
    muted: false,
    preview: '最新消息',
    unread: 0,
    manualUnread: false,
    completed: false,
    ...overrides,
  }
}

describe('话题 API 与 SSE 监听封装', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('调用话题 CRUD、手动同步与筛选接口', async () => {
    const meta = makeTopicMeta()
    const detail: im.TopicDetailDto = {
      roomId: TOPIC_ID,
      title: '排查样式问题',
      topic: meta,
      anchorSeq: 1,
      dispatch: null,
      conversions: [],
    }
    const postSpy = vi
      .spyOn(http, 'post')
      .mockResolvedValueOnce({ data: { code: 0, data: detail } })
      .mockResolvedValueOnce({ data: { code: 0, data: { id: 'disp-1', status: 'queued' } } })
    const getSpy = vi
      .spyOn(http, 'get')
      .mockResolvedValueOnce({ data: { code: 0, data: [{ roomId: TOPIC_ID, title: '排查样式问题', topic: meta }] } })
      .mockResolvedValueOnce({ data: { code: 0, data: meta } })
      .mockResolvedValueOnce({ data: { code: 0, data: [TOPIC_ID] } })
    const patchSpy = vi
      .spyOn(http, 'patch')
      .mockResolvedValueOnce({ data: { code: 0, data: { ...meta, status: 'needs_user' } } })

    const created = await im.createTopic({ nonce: 'nonce_12345678', title: '排查样式问题' })
    expect(postSpy).toHaveBeenNthCalledWith(1, '/api/conversations/topics', {
      nonce: 'nonce_12345678',
      title: '排查样式问题',
    })
    expect(created.roomId).toBe(TOPIC_ID)

    const listed = await im.listTopics({ status: 'open', parentRoomId: ROOM_ID, limit: 20 })
    expect(getSpy).toHaveBeenNthCalledWith(1, '/api/conversations/topics', {
      params: { status: 'open', parentRoomId: ROOM_ID, limit: 20 },
    })
    expect(listed).toHaveLength(1)

    const fetched = await im.getTopic(TOPIC_ID)
    expect(getSpy).toHaveBeenNthCalledWith(2, `/api/conversations/topics/${TOPIC_ID}`)
    expect(fetched.roomId).toBe(TOPIC_ID)

    const filtered = await im.filteredRooms('topics')
    expect(getSpy).toHaveBeenNthCalledWith(3, '/api/conversations/filters/topics')
    expect(filtered).toEqual([TOPIC_ID])

    const updated = await im.updateTopic(TOPIC_ID, { status: 'needs_user' })
    expect(patchSpy).toHaveBeenCalledWith(`/api/conversations/topics/${TOPIC_ID}`, {
      status: 'needs_user',
    })
    expect(updated.status).toBe('needs_user')

    await im.syncTopicToOrca(TOPIC_ID, { instruction: '请查一下' })
    expect(postSpy).toHaveBeenNthCalledWith(2, `/api/conversations/topics/${TOPIC_ID}/sync-orca`, {
      instruction: '请查一下',
    })
  })

  it('SSE 正确派发 topic_changed 并兼容 orca_dispatch_queued 不报错', () => {
    const listeners = new Map<string, (ev?: Event) => void>()
    const closeSpy = vi.fn()
    class FakeEventSource {
      addEventListener(type: string, cb: (ev?: Event) => void) {
        listeners.set(type, cb)
      }
      removeEventListener(type: string) {
        listeners.delete(type)
      }
      close = closeSpy
    }
    vi.stubGlobal('EventSource', FakeEventSource)

    const onTopicChanged = vi.fn()
    const onOrcaDispatchQueued = vi.fn()
    const stop = connectConversationEvents(vi.fn(), undefined, {
      onTopicChanged,
      onOrcaDispatchQueued,
    })

    listeners.get('topic_changed')?.(
      new MessageEvent('topic_changed', {
        data: JSON.stringify({ roomId: TOPIC_ID, parentRoomId: ROOM_ID, action: 'updated', version: 2 }),
      }),
    )
    listeners.get('orca_dispatch_queued')?.(
      new MessageEvent('orca_dispatch_queued', {
        data: JSON.stringify({ dispatchId: 'd1', dispatchKind: 'topic_turn' }),
      }),
    )

    expect(onTopicChanged).toHaveBeenCalledWith({
      roomId: TOPIC_ID,
      parentRoomId: ROOM_ID,
      action: 'updated',
      version: 2,
    })
    expect(onOrcaDispatchQueued).toHaveBeenCalledWith({
      dispatchId: 'd1',
      dispatchKind: 'topic_turn',
    })
    stop()
    expect(closeSpy).toHaveBeenCalled()
  })
})

describe('TopicContextBar 属主权限与状态切换', () => {
  afterEach(() => {
    delete window.waoOrcaBridge
    vi.restoreAllMocks()
  })

  it('属主可见自动转发、唤醒策略与手动同步按钮，支持直达 Orca 与更新状态', async () => {
    const openBot = vi.fn().mockResolvedValue(true)
    window.waoOrcaBridge = {
      listBots: vi.fn(),
      send: vi.fn(),
      openBot,
    }
    const patchSpy = vi
      .spyOn(http, 'patch')
      .mockResolvedValueOnce({ data: { code: 0, data: makeTopicMeta({ status: 'needs_user' }) } })
      .mockResolvedValueOnce({ data: { code: 0, data: makeTopicMeta({ orcaTriggerPolicy: 'mention_only' }) } })
    const postSpy = vi
      .spyOn(http, 'post')
      .mockResolvedValueOnce({ data: { code: 0, data: { id: 'disp-1', status: 'queued' } } })

    const room = makeRoom({ id: TOPIC_ID, title: '样式修复', roomKind: 'topic', lastSeq: 6 })
    const topic = makeTopicMeta({ lastDispatchedSeq: 3 })
    const wrapper = mount(TopicContextBar, {
      props: { room, topic, memberId: 'wd' },
    })

    // 点击来源会话回跳
    await wrapper.find('.topic-ctx-link').trigger('click')
    expect(wrapper.emitted('open-parent')).toEqual([[ROOM_ID, 12]])

    // 点击 Orca Bot 胶囊直达对应持久会话
    await wrapper.find('.topic-ctx-orca-pill').trigger('click')
    expect(openBot).toHaveBeenCalledWith({
      botId: 'bot-wao',
      botName: 'WAO负责人',
      chatId: 'chat-uuid-1',
    })

    // 切换话题状态
    const statusSelect = wrapper.find('select[aria-label="话题状态"]')
    await statusSelect.setValue('needs_user')
    await flushPromises()
    expect(patchSpy).toHaveBeenNthCalledWith(1, `/api/conversations/topics/${TOPIC_ID}`, {
      status: 'needs_user',
    })

    // 属主可见唤醒策略与手动同步按钮
    const policySelect = wrapper.find('select[aria-label="Orca 唤醒策略"]')
    expect(policySelect.exists()).toBe(true)
    await policySelect.setValue('mention_only')
    await flushPromises()
    expect(patchSpy).toHaveBeenNthCalledWith(2, `/api/conversations/topics/${TOPIC_ID}`, {
      orcaTriggerPolicy: 'mention_only',
    })

    const syncBtn = wrapper.find('.topic-ctx-sync-btn')
    expect(syncBtn.exists()).toBe(true)
    await syncBtn.trigger('click')
    await flushPromises()
    expect(postSpy).toHaveBeenCalledWith(`/api/conversations/topics/${TOPIC_ID}/sync-orca`, {})
  })

  it('非属主成员不可见自动转发、唤醒策略与同步给 Orca 按钮', () => {
    const room = makeRoom({ id: TOPIC_ID, title: '共享话题', roomKind: 'topic', lastSeq: 8 })
    const topic = makeTopicMeta({ orcaOwnerMemberId: 'wd', lastDispatchedSeq: 2 })
    const wrapper = mount(TopicContextBar, {
      props: { room, topic, memberId: 'wg' },
    })

    expect(wrapper.find('select[aria-label="话题状态"]').exists()).toBe(true)
    expect(wrapper.find('select[aria-label="Orca 唤醒策略"]').exists()).toBe(false)
    expect(wrapper.find('.topic-ctx-toggle').exists()).toBe(false)
    expect(wrapper.find('.topic-ctx-sync-btn').exists()).toBe(false)
  })
})

describe('MessageConversionBadges 话题胶囊渲染与跳转', () => {
  it('渲染 kind=topic 胶囊并点击直达话题房', async () => {
    const topicConversion: im.MessageConversion = {
      id: 'conv-topic-1',
      seq: 12,
      kind: 'topic',
      status: 'active',
      creatorId: 'wd',
      creatorName: '娃弟',
      mine: true,
      accessible: true,
      targetId: TOPIC_ID,
      targetTitle: '登录页样式排查',
      targetStatus: 'needs_user',
      targetRoute: `/communication?room=${TOPIC_ID}`,
      meta: { label: 'WAO负责人' },
    }
    const wrapper = mount(MessageConversionBadges, {
      props: { items: [topicConversion], roomId: ROOM_ID },
    })

    const chip = wrapper.find('button.im-conv-chip.is-topic')
    expect(chip.exists()).toBe(true)
    expect(chip.classes()).toContain('is-topic-needs_user')
    expect(chip.text()).toContain('话题 · WAO负责人')

    await chip.trigger('click')
    expect(wrapper.emitted('open')).toEqual([[topicConversion]])
  })
})

describe('OrcaHandoffDialog 默认建立跟踪话题与切回单向模式', () => {
  let wrapper: VueWrapper | undefined
  const payload = extractChatOrcaPayload({
    room: { id: ROOM_ID, direct: true },
    roomTitle: '娃哥',
    messages: [
      {
        seq: 5,
        senderId: 'wg',
        author: '娃哥',
        body: '排查一下导航栏重叠',
        richBody: null,
        replySeq: null,
        quote: null,
        fileName: null,
        mediaType: null,
        createdAt: '2026-12-20T10:00:00',
        revision: 0,
        recalled: false,
      },
    ],
    pageAttachments: [],
    allRows: [],
  })

  beforeEach(() => {
    localStorage.clear()
    vi.stubGlobal(
      'matchMedia',
      vi.fn().mockReturnValue({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }),
    )
  })

  afterEach(() => {
    wrapper?.unmount()
    wrapper = undefined
    delete window.waoOrcaBridge
    document.body.replaceChildren()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('默认勾选建立跟踪话题，提交调用 POST /api/conversations/topics 并默认 owner_only 与 shared', async () => {
    const sendSpy = vi.fn()
    window.waoOrcaBridge = {
      listBots: vi.fn().mockResolvedValue({
        installed: true,
        running: true,
        bots: [
          {
            id: 'bot-wao',
            name: 'WAO负责人',
            agent: 'antigravity',
            paused: false,
            specialty: '开发维护',
            hasHomeChat: true,
            chatCount: 1,
          },
        ],
      }),
      send: sendSpy,
      openBot: vi.fn(),
    }
    const postSpy = vi.spyOn(http, 'post').mockResolvedValueOnce({
      data: {
        code: 0,
        data: {
          roomId: TOPIC_ID,
          title: '排查一下导航栏重叠',
          topic: makeTopicMeta(),
          anchorSeq: 1,
          dispatch: null,
          conversions: [],
        },
      },
    })

    wrapper = mount(OrcaHandoffDialog, {
      attachTo: document.body,
      props: { payload, memberId: 'wd' },
    })
    await flushPromises()

    const checkbox = document.body.querySelector<HTMLInputElement>('.orca-topic-check input[type="checkbox"]')!
    expect(checkbox.checked).toBe(true)

    const submitBtn = Array.from(document.body.querySelectorAll<HTMLButtonElement>('button')).find((b) =>
      b.textContent?.includes('建立话题并转交 Orca'),
    )!
    submitBtn.click()
    await flushPromises()

    expect(postSpy).toHaveBeenCalledWith(
      '/api/conversations/topics',
      expect.objectContaining({
        parentRoomId: ROOM_ID,
        sourceSeqs: [5],
        visibility: 'shared',
        orcaBotId: 'bot-wao',
        orcaBotName: 'WAO负责人',
        orcaAutoDispatch: true,
        orcaTriggerPolicy: 'owner_only',
      }),
    )
    expect(sendSpy).not.toHaveBeenCalled()
    expect(wrapper.emitted('topic-created')).toHaveLength(1)
  })

  it('取消勾选跟踪话题后切回原单向转交逻辑', async () => {
    const sendSpy = vi.fn().mockResolvedValue({
      ok: true,
      botId: 'bot-wao',
      botName: 'WAO负责人',
      mode: 'home',
      handoffId: 'h1',
    })
    window.waoOrcaBridge = {
      listBots: vi.fn().mockResolvedValue({
        installed: true,
        running: true,
        bots: [
          {
            id: 'bot-wao',
            name: 'WAO负责人',
            agent: 'antigravity',
            paused: false,
            specialty: '开发维护',
            hasHomeChat: true,
            chatCount: 1,
          },
        ],
      }),
      send: sendSpy,
      openBot: vi.fn(),
    }

    wrapper = mount(OrcaHandoffDialog, {
      attachTo: document.body,
      props: { payload, memberId: 'wd' },
    })
    await flushPromises()

    const checkbox = document.body.querySelector<HTMLInputElement>('.orca-topic-check input[type="checkbox"]')!
    checkbox.checked = false
    checkbox.dispatchEvent(new Event('change'))
    await flushPromises()

    const submitBtn = Array.from(document.body.querySelectorAll<HTMLButtonElement>('button')).find((b) =>
      b.textContent?.includes('发送到 Orca'),
    )!
    submitBtn.click()
    await flushPromises()

    expect(sendSpy).toHaveBeenCalledTimes(1)
    expect(wrapper.emitted('sent')).toHaveLength(1)
  })
})

describe('CommunicationView 主列表话题渲染与状态子筛选', () => {
  let wrapper: VueWrapper | undefined

  beforeEach(() => {
    localStorage.clear()
    setActivePinia(createPinia())
    vi.stubGlobal(
      'matchMedia',
      vi.fn().mockReturnValue({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }),
    )
    vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
    vi.spyOn(document, 'hasFocus').mockReturnValue(true)
    vi.spyOn(Element.prototype, 'getClientRects').mockReturnValue([
      { width: 300, height: 500 },
    ] as unknown as DOMRectList)
    Element.prototype.scrollIntoView = vi.fn()
  })

  afterEach(() => {
    wrapper?.unmount()
    wrapper = undefined
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('主列表展示进行中/待确认话题，已完成话题自动收进已完成分组，话题筛选支持状态子筛选', async () => {
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/communication', name: 'communication', component: { template: '<div />' } },
      ],
    })
    await router.push('/communication')
    await router.isReady()

    const session = useSessionStore()
    session.account = {
      accountId: 'acc-1',
      member: { id: 'wd', name: '娃弟' },
    } as AuthSession
    const store = useConversations()
    store.ready = true
    store.state = {
      rooms: [
        makeRoom({ id: ROOM_ID, title: '娃哥', direct: true, roomKind: 'direct' }),
        makeRoom({
          id: 'topic-open',
          title: '待修登录页',
          roomKind: 'topic',
          topic: makeTopicMeta({ roomId: 'topic-open', status: 'open', orcaBotName: 'WAO负责人' }),
        }),
        makeRoom({
          id: 'topic-needs',
          title: '确认配色方案',
          roomKind: 'topic',
          topic: makeTopicMeta({ roomId: 'topic-needs', status: 'needs_user', orcaBotName: '娃弟' }),
        }),
        makeRoom({
          id: 'topic-done',
          title: '已完成迁移',
          roomKind: 'topic',
          completed: true,
          topic: makeTopicMeta({ roomId: 'topic-done', status: 'resolved' }),
        }),
      ],
      people: [
        { roomId: ROOM_ID, memberId: 'wd', name: '娃弟', joinedSeq: 0, readSeq: 10 },
        { roomId: ROOM_ID, memberId: 'wg', name: '娃哥', joinedSeq: 0, readSeq: 10 },
      ],
      calls: [],
    }

    vi.spyOn(im, 'filteredRooms').mockResolvedValue(['topic-open', 'topic-needs', 'topic-done'])
    vi.spyOn(im, 'messages').mockResolvedValue({ messages: [], reactions: [], attachments: [], conversions: [] })
    vi.spyOn(im, 'inbox').mockResolvedValue(store.state)

    wrapper = mount(CommunicationView, {
      global: { plugins: [router], stubs: { RoomThread: true } },
    })
    await flushPromises()

    // 主列表（全部）包含私聊、进行中话题、待确认话题，不包含已完成话题
    const allTexts = wrapper.findAll('.im-contact').map((n) => n.text())
    expect(allTexts.some((t) => t.includes('待修登录页') && t.includes('进行中'))).toBe(true)
    expect(allTexts.some((t) => t.includes('确认配色方案') && t.includes('待确认'))).toBe(true)
    expect(allTexts.some((t) => t.includes('已完成迁移'))).toBe(false)

    // 切换到「话题」筛选
    const topicTab = wrapper.findAll('.im-quick-filter-pill').find((b) => b.text().includes('话题'))!
    await topicTab.trigger('click')
    await flushPromises()

    expect(wrapper.findAll('.im-contact')).toHaveLength(3)

    // 切换状态子筛选到「待确认」
    const needsBtn = wrapper.findAll('.im-topic-status-pill').find((b) => b.text() === '待确认')!
    await needsBtn.trigger('click')
    await flushPromises()
    const needsRows = wrapper.findAll('.im-contact').map((n) => n.text())
    expect(needsRows).toHaveLength(1)
    expect(needsRows[0]).toContain('确认配色方案')

    // 切换状态子筛选到「已完成」
    const doneBtn = wrapper.findAll('.im-topic-status-pill').find((b) => b.text() === '已完成')!
    await doneBtn.trigger('click')
    await flushPromises()
    const doneRows = wrapper.findAll('.im-contact').map((n) => n.text())
    expect(doneRows).toHaveLength(1)
    expect(doneRows[0]).toContain('已完成迁移')
  })
})
