import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import type { AuthSession } from '@/api/auth'
import { http } from '@/api/http'
import * as im from '@/api/conversations'
import * as orcaRelay from '@/api/orcaRelay'
import { connectConversationEvents } from '@/api/conversationEvents'
import { buildTopicMentionCandidates } from '@/utils/chatMentions'
import CommunicationView from '@/views/CommunicationView.vue'
import RoomThread from '@/components/chat/RoomThread.vue'
import ChatImageViewer from '@/components/chat/ChatImageViewer.vue'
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
    document.body.replaceChildren()
    vi.restoreAllMocks()
  })

  it('属主在顶栏可见状态与增量同步按钮，低频自动转发/唤醒策略/常驻同步收拢在 ... 菜单中', async () => {
    const openBot = vi.fn().mockResolvedValue(true)
    window.waoOrcaBridge = {
      listBots: vi.fn(),
      send: vi.fn(),
      openBot,
    }
    const patchSpy = vi
      .spyOn(http, 'patch')
      .mockResolvedValueOnce({ data: { code: 0, data: makeTopicMeta({ status: 'needs_user' }) } })
      .mockResolvedValueOnce({ data: { code: 0, data: makeTopicMeta({ orcaAutoDispatch: false }) } })
      .mockResolvedValueOnce({ data: { code: 0, data: makeTopicMeta({ orcaTriggerPolicy: 'mention_only' }) } })
    const postSpy = vi
      .spyOn(http, 'post')
      .mockResolvedValueOnce({ data: { code: 0, data: { id: 'disp-1', status: 'queued' } } })

    const room = makeRoom({ id: TOPIC_ID, title: '样式修复', roomKind: 'topic', lastSeq: 6 })
    const topic = makeTopicMeta({ lastDispatchedSeq: 3 })
    const wrapper = mount(TopicContextBar, {
      attachTo: document.body,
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

    // 未展开 ... 菜单前，顶栏保持清爽不直接堆叠自动转发和唤醒策略
    expect(document.body.querySelector('select[aria-label="Orca 唤醒策略"]')).toBeNull()
    expect(document.body.querySelector('.topic-ctx-toggle')).toBeNull()

    // 存在增量消息时顶栏显示克制的同步按钮
    const syncBtn = wrapper.find('.topic-ctx-sync-btn')
    expect(syncBtn.exists()).toBe(true)
    await syncBtn.trigger('click')
    await flushPromises()
    expect(postSpy).toHaveBeenCalledWith(`/api/conversations/topics/${TOPIC_ID}/sync-orca`, {})

    // 点击 ... 展开管理 Popover，操作自动转发与唤醒策略
    const moreBtn = wrapper.find('button[aria-label="话题管理"]')
    expect(moreBtn.exists()).toBe(true)
    await moreBtn.trigger('click')
    await flushPromises()

    const autoToggle = document.body.querySelector<HTMLButtonElement>('.topic-ctx-toggle')!
    expect(autoToggle).toBeTruthy()
    autoToggle.click()
    await flushPromises()
    expect(patchSpy).toHaveBeenNthCalledWith(2, `/api/conversations/topics/${TOPIC_ID}`, {
      orcaAutoDispatch: false,
    })

    const policySelect = document.body.querySelector<HTMLSelectElement>('select[aria-label="Orca 唤醒策略"]')!
    expect(policySelect).toBeTruthy()
    policySelect.value = 'mention_only'
    policySelect.dispatchEvent(new Event('change'))
    await flushPromises()
    expect(patchSpy).toHaveBeenNthCalledWith(3, `/api/conversations/topics/${TOPIC_ID}`, {
      orcaTriggerPolicy: 'mention_only',
    })
    expect(document.body.querySelector('.topic-ctx-menu-sync')).toBeTruthy()
    wrapper.unmount()
  })

  it('无增量消息时隐藏顶栏同步按钮，非属主成员不可见 ... 菜单与同步按钮', () => {
    const syncedRoom = makeRoom({ id: TOPIC_ID, title: '已同步话题', roomKind: 'topic', lastSeq: 3 })
    const syncedTopic = makeTopicMeta({ orcaOwnerMemberId: 'wd', lastDispatchedSeq: 3 })
    const ownerWrapper = mount(TopicContextBar, {
      props: { room: syncedRoom, topic: syncedTopic, memberId: 'wd' },
    })
    expect(ownerWrapper.find('.topic-ctx-sync-btn').exists()).toBe(false)
    expect(ownerWrapper.find('button[aria-label="话题管理"]').exists()).toBe(true)
    ownerWrapper.unmount()

    const room = makeRoom({ id: TOPIC_ID, title: '共享话题', roomKind: 'topic', lastSeq: 8 })
    const topic = makeTopicMeta({ orcaOwnerMemberId: 'wd', lastDispatchedSeq: 2 })
    const wrapper = mount(TopicContextBar, {
      props: { room, topic, memberId: 'wg' },
    })

    expect(wrapper.find('select[aria-label="话题状态"]').exists()).toBe(true)
    expect(wrapper.find('button[aria-label="话题管理"]').exists()).toBe(false)
    expect(wrapper.find('select[aria-label="Orca 唤醒策略"]').exists()).toBe(false)
    expect(wrapper.find('.topic-ctx-toggle').exists()).toBe(false)
    expect(wrapper.find('.topic-ctx-sync-btn').exists()).toBe(false)
    wrapper.unmount()
  })
})

describe('MessageConversionBadges 飞书风内联话题摘要卡片渲染与跳转', () => {
  it('命中房间缓存时展示实时回复条数与最新回复摘要，点击直达话题房；未缓存时优雅降级', async () => {
    setActivePinia(createPinia())
    const store = useConversations()
    store.state = {
      rooms: [
        makeRoom({
          id: TOPIC_ID,
          title: '登录页样式排查',
          roomKind: 'topic',
          lastSeq: 4,
          preview: '已经定位到顶栏高度问题',
          topic: makeTopicMeta({
            roomId: TOPIC_ID,
            status: 'needs_user',
            orcaBotName: 'WAO负责人',
          }),
        }),
      ],
      people: [],
      calls: [],
    }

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

    const card = wrapper.find('button.im-topic-card')
    expect(card.exists()).toBe(true)
    expect(card.classes()).toContain('is-topic-needs_user')
    expect(card.text()).toContain('登录页样式排查')
    expect(card.text()).toContain('WAO负责人')
    expect(card.text()).toContain('待确认')
    expect(card.text()).toContain('3 条回复')
    expect(card.text()).toContain('已经定位到顶栏高度问题')
    expect(card.text()).toContain('查看话题')

    await card.trigger('click')
    expect(wrapper.emitted('open')).toEqual([[topicConversion]])
    wrapper.unmount()

    // 未缓存房间时优雅降级展示标题/Bot 标签与查看话题入口，进行中不堆砌状态胶囊
    const uncachedConversion: im.MessageConversion = {
      ...topicConversion,
      id: 'conv-topic-2',
      targetId: 'uncached-topic-id',
      targetTitle: '未缓存的新话题',
      targetStatus: 'open',
      targetRoute: '/communication?room=uncached-topic-id',
    }
    const fallbackWrapper = mount(MessageConversionBadges, {
      props: { items: [uncachedConversion], roomId: ROOM_ID },
    })
    const fallbackCard = fallbackWrapper.find('button.im-topic-card')
    expect(fallbackCard.exists()).toBe(true)
    expect(fallbackCard.text()).toContain('未缓存的新话题')
    expect(fallbackCard.text()).toContain('WAO负责人')
    expect(fallbackCard.text()).toContain('查看话题')
    expect(fallbackCard.text()).not.toContain('进行中')
    expect(fallbackCard.find('.im-topic-card-summary').exists()).toBe(false)
    await fallbackCard.trigger('click')
    expect(fallbackWrapper.emitted('open')).toEqual([[uncachedConversion]])
    fallbackWrapper.unmount()
  })
})

describe('RoomThread 飞书话题首帖卡片与回复分隔线', () => {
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
    Element.prototype.scrollIntoView = vi.fn()
  })

  afterEach(() => {
    wrapper?.unmount()
    wrapper = undefined
    document.body.replaceChildren()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('话题房顶部渲染飞书首帖卡片、N 条回复分隔线、Bot 徽标与「回复话题...」占位符', async () => {
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [{ path: '/communication', name: 'communication', component: { template: '<div />' } }],
    })
    await router.push({ name: 'communication', query: { room: TOPIC_ID } })
    await router.isReady()

    const session = useSessionStore()
    session.account = {
      accountId: 'acc-topic-thread',
      member: { id: 'wd', name: '娃弟' },
    } as AuthSession
    const store = useConversations()
    const topicRoom = makeRoom({
      id: TOPIC_ID,
      title: '飞书样式升级讨论',
      roomKind: 'topic',
      lastSeq: 3,
      topic: makeTopicMeta({ roomId: TOPIC_ID, parentRoomTitle: '娃哥' }),
    })
    store.ready = true
    store.state = {
      rooms: [topicRoom],
      people: [
        { roomId: TOPIC_ID, memberId: 'wd', name: '娃弟', joinedSeq: 0, readSeq: 3 },
        { roomId: TOPIC_ID, memberId: 'wg', name: '娃哥', joinedSeq: 0, readSeq: 3 },
      ],
      calls: [],
    }
    const topicPage: im.Page = {
      messages: [
        {
          seq: 1,
          senderId: 'wg',
          author: '娃哥',
          body: '请把话题页升级为飞书线程风格',
          richBody: null,
          replySeq: null,
          quote: null,
          fileName: null,
          mediaType: null,
          createdAt: '2026-12-20T10:00:00',
          revision: 0,
          recalled: false,
        },
        {
          seq: 2,
          senderId: 'bot:orca-wao',
          author: 'WAO负责人',
          body: '收到，开始重构首帖卡片与回复流',
          richBody: null,
          replySeq: null,
          quote: null,
          fileName: null,
          mediaType: null,
          createdAt: '2026-12-20T10:01:00',
          revision: 0,
          recalled: false,
        },
        {
          seq: 3,
          senderId: 'wd',
          author: '娃弟',
          body: '好的，我看一下效果',
          richBody: null,
          replySeq: null,
          quote: null,
          fileName: null,
          mediaType: null,
          createdAt: '2026-12-20T10:02:00',
          revision: 0,
          recalled: false,
        },
      ],
      reactions: [],
      attachments: [],
      conversions: [],
    }
    store.rememberPage(topicRoom, topicPage)
    vi.spyOn(http, 'get').mockResolvedValue({ data: { code: 0, data: topicPage } })

    wrapper = mount(RoomThread, {
      global: { plugins: [router] },
      props: {
        room: topicRoom,
        title: topicRoom.title,
        people: store.state.people,
        contacts: [],
        visible: true,
      },
    })
    await flushPromises()

    const starterCard = wrapper.find('.im-topic-starter-card')
    expect(starterCard.exists()).toBe(true)
    expect(starterCard.text()).toContain('娃哥')
    expect(starterCard.text()).toContain('请把话题页升级为飞书线程风格')
    expect(starterCard.text()).toContain('源自「娃哥」')

    const divider = wrapper.find('.im-topic-replies-divider')
    expect(divider.exists()).toBe(true)
    expect(divider.text()).toBe('2 条回复')

    const replyRows = wrapper.findAll('.im-message')
    expect(replyRows).toHaveLength(2)
    expect(replyRows[0]!.find('.im-bot-badge').exists()).toBe(true)
    expect(replyRows[0]!.text()).toContain('收到，开始重构首帖卡片与回复流')

    const composer = wrapper.find('textarea[aria-label="发送消息"]')
    expect(composer.exists()).toBe(true)
    expect(composer.attributes('placeholder')).toBe('回复话题...')
  })

  it('原会话源消息气泡下方挂载飞书风内联话题卡片，待办胶囊仍留在气泡内', async () => {
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [{ path: '/communication', name: 'communication', component: { template: '<div />' } }],
    })
    await router.push({ name: 'communication', query: { room: ROOM_ID } })
    await router.isReady()

    const session = useSessionStore()
    session.account = {
      accountId: 'acc-topic-parent',
      member: { id: 'wd', name: '娃弟' },
    } as AuthSession
    const store = useConversations()
    const parentRoom = makeRoom({ id: ROOM_ID, title: '娃哥', direct: true, roomKind: 'direct', lastSeq: 12 })
    const cachedTopic = makeRoom({
      id: TOPIC_ID,
      title: '导航栏重叠排查',
      roomKind: 'topic',
      lastSeq: 5,
      preview: '已经提交了修复',
      topic: makeTopicMeta({ roomId: TOPIC_ID, orcaBotName: 'WAO负责人' }),
    })
    store.ready = true
    store.state = {
      rooms: [parentRoom, cachedTopic],
      people: [
        { roomId: ROOM_ID, memberId: 'wd', name: '娃弟', joinedSeq: 0, readSeq: 12 },
        { roomId: ROOM_ID, memberId: 'wg', name: '娃哥', joinedSeq: 0, readSeq: 12 },
      ],
      calls: [],
    }
    const parentPage: im.Page = {
      messages: [
        {
          seq: 12,
          senderId: 'wg',
          author: '娃哥',
          body: '导航栏有点重叠',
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
      reactions: [],
      attachments: [],
      conversions: [
        {
          id: 'conv-topic-12',
          seq: 12,
          kind: 'topic',
          status: 'active',
          creatorId: 'wd',
          creatorName: '娃弟',
          mine: true,
          accessible: true,
          targetId: TOPIC_ID,
          targetTitle: '导航栏重叠排查',
          targetStatus: 'open',
          targetRoute: `/communication?room=${TOPIC_ID}`,
          meta: { label: 'WAO负责人' },
        },
        {
          id: 'conv-todo-12',
          seq: 12,
          kind: 'todo',
          status: 'active',
          creatorId: 'wd',
          creatorName: '娃弟',
          mine: true,
          accessible: true,
          targetId: 't-12',
          targetTitle: '修导航栏',
          targetStatus: '待办',
          targetRoute: '/todo?task=t-12',
        },
      ],
    }
    store.rememberPage(parentRoom, parentPage)
    vi.spyOn(http, 'get').mockResolvedValue({ data: { code: 0, data: parentPage } })

    wrapper = mount(RoomThread, {
      global: { plugins: [router] },
      props: {
        room: parentRoom,
        title: parentRoom.title,
        people: store.state.people,
        contacts: [],
        visible: true,
      },
    })
    await flushPromises()

    // 待办胶囊保留在气泡内，话题卡片挂在气泡下方
    expect(wrapper.find('.im-bubble .im-conv-chip.is-todo').exists()).toBe(true)
    expect(wrapper.find('.im-bubble .im-topic-card').exists()).toBe(false)
    const inlineCard = wrapper.find('.im-bubble-topic-cards .im-topic-card')
    expect(inlineCard.exists()).toBe(true)
    expect(inlineCard.text()).toContain('导航栏重叠排查')
    expect(inlineCard.text()).toContain('4 条回复')
    expect(inlineCard.text()).toContain('已经提交了修复')
    expect(inlineCard.text()).toContain('查看话题')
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
    // 进行中话题保持清爽不展示「进行中」状态胶囊，待确认话题展示克制状态标与柔和来源摘要
    const allTexts = wrapper.findAll('.im-contact').map((n) => n.text())
    const openRowText = allTexts.find((t) => t.includes('待修登录页'))!
    expect(openRowText).toBeTruthy()
    expect(openRowText).not.toContain('进行中')
    expect(openRowText).toContain('来自「娃哥」 · 最新消息')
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
    expect(needsRows[0]).toContain('待确认')

    // 切换状态子筛选到「已完成」
    const doneBtn = wrapper.findAll('.im-topic-status-pill').find((b) => b.text() === '已完成')!
    await doneBtn.trigger('click')
    await flushPromises()
    const doneRows = wrapper.findAll('.im-contact').map((n) => n.text())
    expect(doneRows).toHaveLength(1)
    expect(doneRows[0]).toContain('已完成迁移')
    expect(doneRows[0]).toContain('已完成')
  })
})

describe('话题渲染防退化与 @ Orca 机器人补全', () => {
  let wrapper: VueWrapper | undefined

  beforeEach(() => {
    setActivePinia(createPinia())
    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      configurable: true,
      value: vi.fn().mockImplementation((query: string) => ({
        matches: false,
        media: query,
        onchange: null,
        addListener: vi.fn(),
        removeListener: vi.fn(),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        dispatchEvent: vi.fn(),
      })),
    })
  })

  afterEach(() => {
    wrapper?.unmount()
    wrapper = undefined
    delete (window as { waoOrcaBridge?: unknown }).waoOrcaBridge
    vi.restoreAllMocks()
  })

  it('buildTopicMentionCandidates 在话题中合并去重本机与多节点 Orca Bot，普通群聊严格隔离', () => {
    const recipients: im.Participant[] = [
      { roomId: TOPIC_ID, memberId: 'wg', name: '娃哥', joinedSeq: 0, readSeq: 2 },
    ]
    const localBots = [
      { id: 'bot-wao', name: 'WAO负责人', agent: 'antigravity', paused: false, specialty: 'WAO 全栈', hasHomeChat: true, chatCount: 1 },
      { id: 'bot-paused', name: '已暂停Bot', agent: 'codex', paused: true, specialty: '', hasHomeChat: false, chatCount: 0 },
    ]
    const remoteNodes: orcaRelay.OrcaNode[] = [
      {
        deviceId: 'mac-home',
        deviceLabel: '娃弟 Mac',
        platform: 'macos',
        appVersion: '1.1.10',
        orcaInstalled: true,
        orcaRunning: true,
        onlineState: 'online',
        lastSeenAt: '2026-12-21T12:00:00',
        bots: [
          { id: 'bot-wao', name: 'WAO负责人', agent: 'antigravity', paused: false, specialty: 'WAO 全栈', hasHomeChat: true },
          { id: 'bot-wd', name: '娃弟', agent: 'codex', paused: false, specialty: '个人助理', hasHomeChat: true },
        ],
      },
    ]

    const allInTopic = buildTopicMentionCandidates({
      isTopic: true,
      query: '',
      recipients,
      localBots,
      remoteNodes,
      boundTopic: null,
    })
    expect(allInTopic.map((item) => item.name)).toEqual(['娃哥', 'WAO负责人', '娃弟'])
    expect(allInTopic.filter((item) => item.kind === 'orca_bot').map((item) => item.botId)).toEqual([
      'bot-wao',
      'bot-wd',
    ])

    const filteredWao = buildTopicMentionCandidates({
      isTopic: true,
      query: 'wao',
      recipients,
      localBots,
      remoteNodes,
      boundTopic: null,
    })
    expect(filteredWao).toHaveLength(1)
    expect(filteredWao[0]?.name).toBe('WAO负责人')

    // 非话题房间绝不出现 Orca Bot
    const inGroup = buildTopicMentionCandidates({
      isTopic: false,
      query: '',
      recipients,
      localBots,
      remoteNodes,
      boundTopic: null,
    })
    expect(inGroup.map((item) => item.name)).toEqual(['娃哥'])
    expect(inGroup.every((item) => item.kind === 'member')).toBe(true)
  })

  it('RoomThread 在 topic 存在但 roomKind 缺失或 topic 延迟补全时仍按话题渲染，且 @ 弹出 Orca Bot 并附带结构化信息发送', async () => {
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/', component: { template: '<div />' } },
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

    const unboundMeta = makeTopicMeta({
      roomId: TOPIC_ID,
      orcaOwnerMemberId: null,
      orcaBotId: null,
      orcaBotName: null,
      orcaNodeId: null,
      orcaChatId: null,
      orcaAutoDispatch: false,
      lastDispatchedSeq: 0,
    })

    // 即使缓存里 roomKind 缺失但携带 topic，也必须走话题分支而非普通群聊
    const room = makeRoom({
      id: TOPIC_ID,
      title: '我的Orca邮件：wadi@wayuwa.cn',
      roomKind: undefined,
      lastSeq: 2,
      topic: unboundMeta,
    })
    const store = useConversations()
    store.ready = true
    store.state = {
      rooms: [room],
      people: [
        { roomId: TOPIC_ID, memberId: 'wd', name: '娃弟', joinedSeq: 0, readSeq: 2 },
        { roomId: TOPIC_ID, memberId: 'wg', name: '娃哥', joinedSeq: 0, readSeq: 2 },
      ],
      calls: [],
    }

    const topicPage: im.Page = {
      messages: [
        {
          seq: 1,
          senderId: 'wd',
          author: '娃弟',
          body: '【源自会话：娃哥】\n> 娃弟：我的Orca邮件：wadi@wayuwa.cn',
          replySeq: null,
          quote: null,
          fileName: null,
          mediaType: null,
          createdAt: '2026-12-21T09:45:00',
          revision: 0,
          recalled: false,
        },
        {
          seq: 2,
          senderId: 'wd',
          author: '娃弟',
          body: '测试一下话题',
          replySeq: null,
          quote: null,
          fileName: null,
          mediaType: null,
          createdAt: '2026-12-21T09:46:00',
          revision: 0,
          recalled: false,
        },
      ],
      reactions: [],
      attachments: [],
      conversions: [],
      aiAsks: [],
    }
    store.rememberPage(room, topicPage)
    vi.spyOn(im, 'messages').mockResolvedValue(topicPage)
    vi.spyOn(im, 'inbox').mockResolvedValue(store.state)
    const sendSpy = vi.spyOn(im, 'send').mockResolvedValue(3)
    vi.spyOn(orcaRelay, 'fetchOrcaNodes').mockResolvedValue({
      serverNow: '2026-12-21T12:00:00',
      nodes: [
        {
          deviceId: 'mac-home',
          deviceLabel: '娃弟 Mac',
          platform: 'macos',
          appVersion: '1.1.10',
          orcaInstalled: true,
          orcaRunning: true,
          onlineState: 'online',
          lastSeenAt: '2026-12-21T12:00:00',
          bots: [
            { id: 'bot-wao', name: 'WAO负责人', agent: 'antigravity', paused: false, specialty: 'WAO', hasHomeChat: true },
            { id: 'bot-wd', name: '娃弟', agent: 'codex', paused: false, specialty: '助理', hasHomeChat: true },
          ],
        },
      ],
    })

    wrapper = mount(RoomThread, {
      props: {
        room,
        people: store.state.people,
        title: room.title,
        contacts: [],
        visible: true,
      },
      global: { plugins: [router] },
    })
    await flushPromises()

    // 确认严格按话题渲染，绝不退化为群聊
    expect(wrapper.find('.im-topic-avatar').exists()).toBe(true)
    expect(wrapper.find('.im-member-count').exists()).toBe(false)
    expect(wrapper.find('.im-group-thread').exists()).toBe(false)
    expect(wrapper.findComponent(TopicContextBar).exists()).toBe(true)
    expect(wrapper.find('.im-topic-starter-card').exists()).toBe(true)
    expect(wrapper.find('.im-topic-replies-divider').text()).toContain('1 条回复')

    // 输入 @ 弹出真人成员「娃哥」+ Orca Bot「WAO负责人」「娃弟」
    const textarea = wrapper.find('textarea[aria-label="发送消息"]')
    const el = textarea.element as HTMLTextAreaElement
    await textarea.setValue('@')
    el.setSelectionRange(1, 1)
    await textarea.trigger('input')
    await flushPromises()

    const options = wrapper.findAll('.im-mention-picker [role="option"]')
    expect(options.map((n) => n.find('.im-mention-name').text())).toEqual(['娃哥', 'WAO负责人', '娃弟'])
    expect(options[1]!.find('.im-mention-orca-badge').text()).toContain('Orca')

    // 点选 WAO负责人 并补充文本发送
    await options[1]!.trigger('click')
    await flushPromises()
    expect((textarea.element as HTMLTextAreaElement).value).toBe('@WAO负责人 ')

    await textarea.setValue('@WAO负责人 请排查一下')
    await wrapper.find('button.im-send').trigger('click')
    await flushPromises()

    expect(sendSpy).toHaveBeenCalledWith(
      TOPIC_ID,
      expect.objectContaining({
        body: '@WAO负责人 请排查一下',
        mentionOrcaBotId: 'bot-wao',
        mentionOrcaBotName: 'WAO负责人',
      }),
      undefined,
    )
  })

  it('话题首帖卡片内的单图与多图附件遵守缩略图尺寸约束且保留点击查看大图', async () => {
    const css = readFileSync(resolve(process.cwd(), 'src/styles/communication.css'), 'utf8')
    expect(css).toContain('.im-topic-starter-body :is(.im-image-open img, audio)')
    expect(css).toContain('.im-topic-starter-body .im-image-open img')
    expect(css).toContain('max-width: min(340px, max(0px, calc(100cqi - 24px)))')
    expect(css).toContain('border: 1px solid var(--wao-line)')
    expect(css).toContain('.im-topic-starter-body > .im-image-open')
    expect(css).toContain('.im-topic-starter-body .im-image-open.is-loading')

    const router = createRouter({
      history: createMemoryHistory(),
      routes: [{ path: '/communication', name: 'communication', component: { template: '<div />' } }],
    })
    await router.push({ name: 'communication', query: { room: TOPIC_ID } })
    await router.isReady()

    const session = useSessionStore()
    session.account = {
      accountId: 'acc-topic-img',
      member: { id: 'wd', name: '娃弟' },
    } as AuthSession
    const store = useConversations()
    const topicRoom = makeRoom({
      id: TOPIC_ID,
      title: '草图的分组目前创建了之后只可以 rename',
      direct: false,
      roomKind: 'topic',
      lastSeq: 1,
      readSeq: 1,
      topic: makeTopicMeta({ lastDispatchedSeq: 1 }),
    })
    store.ready = true
    store.state = {
      rooms: [topicRoom],
      people: [
        { roomId: TOPIC_ID, memberId: 'wd', name: '娃弟', joinedSeq: 0, readSeq: 1 },
        { roomId: TOPIC_ID, memberId: 'wg', name: '娃哥', joinedSeq: 0, readSeq: 1 },
      ],
      calls: [],
    }
    const singleImagePage: im.Page = {
      messages: [
        {
          seq: 1,
          senderId: 'wg',
          author: '娃哥',
          body: '【源自会话：娃哥】\n> 娃弟：草图的分组目前创建了之后只可以 rename',
          richBody: null,
          replySeq: null,
          quote: null,
          fileName: 'desktop-screenshot.png',
          mediaType: 'image/png',
          createdAt: '2026-12-21T13:54:00',
          revision: 0,
          recalled: false,
        },
      ],
      reactions: [],
      attachments: [],
      conversions: [],
      aiAsks: [],
    }
    store.rememberPage(topicRoom, singleImagePage)
    vi.spyOn(im, 'messages').mockResolvedValue(singleImagePage)
    vi.spyOn(im, 'inbox').mockResolvedValue(store.state)

    wrapper = mount(RoomThread, {
      global: { plugins: [router] },
      props: {
        room: topicRoom,
        title: topicRoom.title,
        people: store.state.people,
        contacts: [],
        visible: true,
      },
    })
    await flushPromises()

    const starterImgBtn = wrapper.find('.im-topic-starter-card .im-topic-starter-body > button.im-image-open')
    expect(starterImgBtn.exists()).toBe(true)
    expect(starterImgBtn.classes()).toContain('is-loading')
    await starterImgBtn.get('img').trigger('load')
    await flushPromises()
    expect(starterImgBtn.classes()).not.toContain('is-loading')

    // jsdom 未实现 HTMLDialogElement.showModal/close，补齐以验证 ChatImageViewer 挂载
    if (!HTMLDialogElement.prototype.showModal) {
      HTMLDialogElement.prototype.showModal = function () { this.setAttribute('open', '') }
    }
    if (!HTMLDialogElement.prototype.close) {
      HTMLDialogElement.prototype.close = function () { this.removeAttribute('open') }
    }

    // 点击首帖卡片缩略图应正常打开原图预览 Lightbox
    await starterImgBtn.trigger('click')
    await flushPromises()
    expect(wrapper.findComponent(ChatImageViewer).exists()).toBe(true)

    wrapper.unmount()

    // 多图附件在首帖卡片中渲染为 .im-image-group
    const multiImagePage: im.Page = {
      ...singleImagePage,
      messages: [
        {
          ...singleImagePage.messages[0]!,
          fileName: 'shot-1.png',
        },
      ],
      attachments: [
        { seq: 1, idx: 1, fileName: 'shot-2.png', mediaType: 'image/png' },
      ],
    }
    store.rememberPage(topicRoom, multiImagePage)
    vi.spyOn(im, 'messages').mockResolvedValue(multiImagePage)

    wrapper = mount(RoomThread, {
      global: { plugins: [router] },
      props: {
        room: topicRoom,
        title: topicRoom.title,
        people: store.state.people,
        contacts: [],
        visible: true,
      },
    })
    await flushPromises()

    const groupBtns = wrapper.findAll('.im-topic-starter-card .im-topic-starter-body .im-image-group button.im-image-open')
    expect(groupBtns).toHaveLength(2)
  })
})
