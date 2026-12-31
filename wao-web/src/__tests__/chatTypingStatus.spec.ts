import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { flushPromises, mount } from '@vue/test-utils'
import { nextTick } from 'vue'
import { createMemoryHistory, createRouter } from 'vue-router'
import {
  createNativeTypingPoller,
  createTypingSender,
  formatTypingText,
  TYPING_IDLE_STOP_MS,
  TYPING_LOCAL_EXPIRY_MS,
  TYPING_NATIVE_POLL_MS,
  TYPING_RENEW_INTERVAL_MS,
} from '@/utils/chatTyping'
import type { Inbox, Page, Participant, Room, TypingEvent, TypingMember } from '@/api/conversations'

const mocks = vi.hoisted(() => ({
  inbox: vi.fn<() => Promise<Inbox>>(),
  messages: vi.fn<() => Promise<Page>>(),
  contacts: vi.fn<() => Promise<unknown[]>>(),
  sendTyping: vi.fn<(...args: unknown[]) => Promise<unknown>>(),
  fetchRoomTyping: vi.fn<(...args: unknown[]) => Promise<{ roomId: string; typers: TypingMember[] }>>(),
  groupBots: vi.fn<() => Promise<unknown[]>>(),
  fetchWeReadPeerReading: vi.fn<() => Promise<null>>(),
  isNativeProtocol: false,
  sseHandlers: null as {
    onTyping?: (event: TypingEvent) => void
  } | null,
}))

vi.mock('@/api/conversations', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/conversations')>()
  return {
    ...actual,
    inbox: (...args: unknown[]) => mocks.inbox(...(args as [])),
    messages: (...args: unknown[]) => mocks.messages(...(args as [])),
    contacts: (...args: unknown[]) => mocks.contacts(...(args as [])),
    sendTyping: (...args: unknown[]) => mocks.sendTyping(...args),
    fetchRoomTyping: (...args: unknown[]) => mocks.fetchRoomTyping(...args),
    groupBots: (...args: unknown[]) => mocks.groupBots(...(args as [])),
    read: vi.fn().mockResolvedValue(undefined),
    send: vi.fn().mockResolvedValue(11),
  }
})

vi.mock('@/api/conversationEvents', () => ({
  isNativeChatProtocol: () => mocks.isNativeProtocol,
  connectConversationEvents: (
    _onBatch: unknown,
    _onReconnect: unknown,
    handlers?: { onTyping?: (event: TypingEvent) => void },
  ) => {
    mocks.sseHandlers = handlers ?? null
    return () => {
      mocks.sseHandlers = null
    }
  },
}))

vi.mock('@/api/weread', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/weread')>()
  return {
    ...actual,
    fetchWeReadPeerReading: (...args: unknown[]) => mocks.fetchWeReadPeerReading(...(args as [])),
  }
})

import { useSessionStore } from '@/stores/session'
import { useConversations } from '@/stores/conversations'
import CommunicationView from '@/views/CommunicationView.vue'
import RoomThread from '@/components/chat/RoomThread.vue'

function makeRoom(partial: Partial<Room> & { id: string }): Room {
  return {
    id: partial.id,
    direct: partial.direct ?? true,
    isSelfChat: partial.isSelfChat ?? false,
    title: partial.title ?? '',
    ownerId: partial.ownerId ?? 'alice',
    lastSeq: partial.lastSeq ?? 5,
    updatedAt: partial.updatedAt ?? '2026-12-30T08:00:00',
    joinedSeq: partial.joinedSeq ?? 0,
    readSeq: partial.readSeq ?? 5,
    pinned: partial.pinned ?? false,
    muted: partial.muted ?? false,
    preview: partial.preview ?? '早上好呀',
    unread: partial.unread ?? 0,
  }
}

function makePerson(roomId: string, memberId: string, name: string): Participant {
  return {
    roomId,
    memberId,
    name,
    joinedSeq: 0,
    readSeq: 5,
  }
}

function makeRouter(initialPath = '/communication') {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/communication', name: 'communication', component: { template: '<div />' } },
      { path: '/communication/window', name: 'communication-window', component: { template: '<div />' } },
    ],
  })
  void router.push(initialPath)
  return router
}

describe('chatTyping utilities (sending throttle, idle stop, native 2s polling, formatting)', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-30T08:00:00.000Z'))
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('formats direct and group typing labels consistently across header and list', () => {
    const one: TypingMember[] = [{ memberId: 'bob', memberName: '娃弟', expiresAt: 1000 }]
    const multi: TypingMember[] = [
      { memberId: 'bob', memberName: '娃弟', expiresAt: 1000 },
      { memberId: 'carol', memberName: '小助手', expiresAt: 1500 },
      { memberId: 'dave', memberName: '小明', expiresAt: 2000 },
    ]
    expect(formatTypingText([], { direct: true, placement: 'header' })).toBe('')
    expect(formatTypingText(one, { direct: true, placement: 'header' })).toBe('对方正在输入...')
    expect(formatTypingText(one, { direct: true, placement: 'list' })).toBe('正在输入...')

    expect(formatTypingText(one, { direct: false, placement: 'header' })).toBe('娃弟正在输入...')
    expect(formatTypingText(one, { direct: false, placement: 'list' })).toBe('娃弟正在输入...')

    expect(formatTypingText(multi, { direct: false, placement: 'header' })).toBe('娃弟等 3 人正在输入...')
    expect(formatTypingText(multi, { direct: false, placement: 'list' })).toBe('娃弟等 3 人正在输入...')
  })

  it('sends immediately on first char, renews every 3000ms, stops after 3500ms idle or on clear/stop/keepalive', async () => {
    const calls: Array<{ typing: boolean; keepalive?: boolean }> = []
    let enabled = true
    const sender = createTypingSender({
      enabled: () => enabled,
      send: (typing, opts) => {
        calls.push({ typing, keepalive: opts?.keepalive })
        return Promise.reject(new Error('network down')) // silently ignored
      },
    })

    // First char -> immediate true
    sender.onDraftChanged(true)
    expect(calls).toEqual([{ typing: true, keepalive: undefined }])

    // Within 3000ms -> throttled
    vi.advanceTimersByTime(1500)
    sender.onDraftChanged(true)
    expect(calls).toHaveLength(1)

    // At 3000ms -> renewed
    vi.advanceTimersByTime(TYPING_RENEW_INTERVAL_MS - 1500)
    sender.onDraftChanged(true)
    expect(calls).toHaveLength(2)
    expect(calls[1]).toEqual({ typing: true, keepalive: undefined })

    // Idle for 3500ms -> automatically sends false
    vi.advanceTimersByTime(TYPING_IDLE_STOP_MS - 1)
    expect(calls).toHaveLength(2)
    vi.advanceTimersByTime(1)
    expect(calls).toHaveLength(3)
    expect(calls[2]).toEqual({ typing: false, keepalive: undefined })

    // Stopping again while already inactive -> no-op
    sender.stop()
    expect(calls).toHaveLength(3)

    // Draft cleared -> immediate false
    sender.onDraftChanged(true)
    expect(calls).toHaveLength(4)
    sender.onDraftChanged(false)
    expect(calls).toHaveLength(5)
    expect(calls[4]).toEqual({ typing: false, keepalive: undefined })

    // Keepalive stop (beforeunload/pagehide) even if enabled flips false
    sender.onDraftChanged(true)
    enabled = false
    sender.stop({ keepalive: true })
    expect(calls[6]).toEqual({ typing: false, keepalive: true })

    // Self-chat / disabled -> never sends
    sender.onDraftChanged(true)
    sender.stop()
    expect(calls).toHaveLength(7)
    await flushPromises()
  })

  it('polls GET /typing every 2000ms on native protocol only while enabled and stops immediately on blur/hide', async () => {
    let active = true
    const fetched: TypingMember[][] = []
    const fetchMock = vi
      .fn<() => Promise<TypingMember[]>>()
      .mockResolvedValue([{ memberId: 'bob', memberName: '娃弟', expiresAt: Date.now() + 6000 }])

    const poller = createNativeTypingPoller({
      enabled: () => active,
      fetch: fetchMock,
      onResult: (list) => fetched.push(list),
    })

    poller.sync()
    await flushPromises()
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(fetched).toHaveLength(1)

    vi.advanceTimersByTime(TYPING_NATIVE_POLL_MS)
    await flushPromises()
    expect(fetchMock).toHaveBeenCalledTimes(2)

    // Blur / hide / switch -> stops immediately
    active = false
    poller.sync()
    vi.advanceTimersByTime(TYPING_NATIVE_POLL_MS * 3)
    await flushPromises()
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })
})

describe('conversations store typing state (SSE, 6.5s fallback expiry, self-exclusion, message clear, inbox hydration)', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-30T08:00:00.000Z'))
    setActivePinia(createPinia())
    mocks.isNativeProtocol = false
    mocks.sseHandlers = null
    mocks.inbox.mockReset()
    mocks.messages.mockReset()
    mocks.contacts.mockResolvedValue([])
    mocks.sendTyping.mockResolvedValue({ roomId: 'dm-1', typing: true, expiresAt: Date.now() + 6000 })
    mocks.fetchRoomTyping.mockResolvedValue({ roomId: 'dm-1', typers: [] })
    mocks.groupBots.mockResolvedValue([])
    mocks.fetchWeReadPeerReading.mockResolvedValue(null)
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('excludes current user, expires after 6500ms, clears on incoming message, and hydrates from inbox typingByRoom', async () => {
    const session = useSessionStore()
    session.account = {
      accountId: 'acc-1',
      member: { id: 'alice', name: '娃哥', initial: '哥', color: '#4358d6', role: 'admin' },
    } as never
    session.recoveryRequired = false

    const dmRoom = makeRoom({ id: 'dm-1', direct: true, lastSeq: 5 })
    const grpRoom = makeRoom({ id: 'grp-1', direct: false, title: '产品讨论', lastSeq: 8 })
    mocks.inbox.mockResolvedValue({
      rooms: [dmRoom, grpRoom],
      people: [
        makePerson('dm-1', 'alice', '娃哥'),
        makePerson('dm-1', 'bob', '娃弟'),
        makePerson('grp-1', 'alice', '娃哥'),
        makePerson('grp-1', 'bob', '娃弟'),
        makePerson('grp-1', 'carol', '小助手'),
      ],
      calls: [],
      typingByRoom: {
        'dm-1': [
          { memberId: 'alice', memberName: '娃哥', expiresAt: Date.now() + 6000 }, // self -> must be excluded
          { memberId: 'bob', memberName: '娃弟', expiresAt: Date.now() + 6000 },
        ],
      },
    })

    const store = useConversations()
    await store.refresh()

    // Hydrated Bob in dm-1, excluded Alice
    expect(store.typingForRoom('dm-1')).toHaveLength(1)
    expect(store.typingForRoom('dm-1')[0]?.memberId).toBe('bob')

    // Local 6500ms fallback expiry clears Bob automatically
    vi.advanceTimersByTime(TYPING_LOCAL_EXPIRY_MS - 1)
    expect(store.typingForRoom('dm-1')).toHaveLength(1)
    vi.advanceTimersByTime(1)
    expect(store.typingForRoom('dm-1')).toHaveLength(0)

    // SSE typing event for self is ignored; SSE typing event for peer updates immediately
    mocks.sseHandlers?.onTyping?.({
      roomId: 'dm-1',
      memberId: 'alice',
      memberName: '娃哥',
      typing: true,
      expiresAt: Date.now() + 6000,
    })
    expect(store.typingForRoom('dm-1')).toHaveLength(0)

    mocks.sseHandlers?.onTyping?.({
      roomId: 'dm-1',
      memberId: 'bob',
      memberName: '娃弟',
      typing: true,
      expiresAt: Date.now() + 6000,
    })
    expect(store.typingForRoom('dm-1')).toHaveLength(1)

    // Receiving a new message from Bob immediately clears his typing state
    store.rememberPage(dmRoom, {
      messages: [
        {
          seq: 6,
          senderId: 'bob',
          author: '娃弟',
          body: '来啦',
          replySeq: null,
          quote: null,
          fileName: null,
          mediaType: null,
          createdAt: '2026-12-30T08:01:00',
          revision: 0,
          recalled: false,
        },
      ],
      reactions: [],
    })
    expect(store.typingForRoom('dm-1')).toHaveLength(0)
  })
})

describe('CommunicationView & RoomThread typing UI (main window + standalone window + blur/switch/send)', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-30T08:00:00.000Z'))
    setActivePinia(createPinia())
    mocks.isNativeProtocol = false
    mocks.sseHandlers = null
    mocks.sendTyping.mockReset().mockResolvedValue({ roomId: 'dm-1', typing: true, expiresAt: Date.now() + 6000 })
    mocks.fetchRoomTyping.mockReset().mockResolvedValue({ roomId: 'dm-1', typers: [] })
    mocks.groupBots.mockResolvedValue([])
    mocks.fetchWeReadPeerReading.mockResolvedValue(null)
    mocks.contacts.mockResolvedValue([])
    mocks.messages.mockResolvedValue({ messages: [], reactions: [], attachments: [], conversions: [], aiAsks: [] })
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('renders direct and group multi-typer labels across list and header (without duplicate composer indicator) in both main and standalone windows', async () => {
    const session = useSessionStore()
    session.account = {
      accountId: 'acc-1',
      member: { id: 'alice', name: '娃哥', initial: '哥', color: '#4358d6', role: 'admin' },
    } as never
    session.recoveryRequired = false

    const dmRoom = makeRoom({ id: 'dm-1', direct: true, preview: '午饭吃什么' })
    const grpRoom = makeRoom({ id: 'grp-1', direct: false, title: 'WAO 研发群', preview: '今晚发版' })
    const selfRoom = makeRoom({ id: 'self-1', direct: true, isSelfChat: true, preview: '备忘录' })
    mocks.inbox.mockResolvedValue({
      rooms: [dmRoom, grpRoom, selfRoom],
      people: [
        makePerson('dm-1', 'alice', '娃哥'),
        makePerson('dm-1', 'bob', '娃弟'),
        makePerson('grp-1', 'alice', '娃哥'),
        makePerson('grp-1', 'bob', '娃弟'),
        makePerson('grp-1', 'carol', '小助手'),
        makePerson('self-1', 'alice', '娃哥'),
      ],
      calls: [],
      onlineByMember: { bob: true },
      activityByMember: { bob: 'WAO' },
    })

    const router = makeRouter('/communication')
    await router.isReady()
    const store = useConversations()
    await store.refresh()

    const wrapper = mount(CommunicationView, {
      global: { plugins: [router] },
    })
    await flushPromises()

    // Direct chat: Bob starts typing -> left list and header pill update; no duplicate composer indicator
    store.applyTypingEvent({
      roomId: 'dm-1',
      memberId: 'bob',
      memberName: '娃弟',
      typing: true,
      expiresAt: Date.now() + 6000,
    })
    await nextTick()

    expect(wrapper.find('[data-testid="room-list-typing"]').text()).toContain('正在输入...')
    expect(wrapper.find('[data-testid="direct-header-typing"]').text()).toContain('对方正在输入...')
    expect(wrapper.find('[data-testid="composer-typing-slot"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="composer-typing-indicator"]').exists()).toBe(false)

    // Bob stops typing -> restores preview and online status
    store.applyTypingEvent({
      roomId: 'dm-1',
      memberId: 'bob',
      memberName: '娃弟',
      typing: false,
      expiresAt: 0,
    })
    await nextTick()

    expect(wrapper.find('[data-testid="room-list-typing"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="direct-header-typing"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="composer-typing-slot"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="composer-typing-indicator"]').exists()).toBe(false)
    expect(wrapper.text()).toContain('午饭吃什么')

    // Group chat multi-typer -> switch to grp-1 in standalone window route
    await router.push({ name: 'communication-window', query: { room: 'grp-1' } })
    await flushPromises()

    store.applyTypingEvent({
      roomId: 'grp-1',
      memberId: 'bob',
      memberName: '娃弟',
      typing: true,
      expiresAt: Date.now() + 6000,
    })
    store.applyTypingEvent({
      roomId: 'grp-1',
      memberId: 'carol',
      memberName: '小助手',
      typing: true,
      expiresAt: Date.now() + 6000,
    })
    await nextTick()

    expect(wrapper.find('[data-testid="room-list-typing"]').text()).toContain('娃弟等 2 人正在输入...')
    expect(wrapper.find('[data-testid="group-header-typing"]').text()).toContain('娃弟等 2 人正在输入...')
    expect(wrapper.find('[data-testid="composer-typing-slot"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="composer-typing-indicator"]').exists()).toBe(false)

    wrapper.unmount()
  })

  it('wires RoomThread draft input, blur, visibilitychange, self-chat suppression, and native protocol 2s polling', async () => {
    mocks.isNativeProtocol = true
    const session = useSessionStore()
    session.account = {
      accountId: 'acc-1',
      member: { id: 'alice', name: '娃哥', initial: '哥', color: '#4358d6', role: 'admin' },
    } as never
    session.recoveryRequired = false

    const dmRoom = makeRoom({ id: 'dm-1', direct: true })
    const selfRoom = makeRoom({ id: 'self-1', direct: true, isSelfChat: true })
    const people = [makePerson('dm-1', 'alice', '娃哥'), makePerson('dm-1', 'bob', '娃弟')]
    const router = makeRouter('/communication')
    await router.isReady()

    mocks.fetchRoomTyping.mockResolvedValue({
      roomId: 'dm-1',
      typers: [{ memberId: 'bob', memberName: '娃弟', expiresAt: Date.now() + 6000 }],
    })

    const hasFocusSpy = vi.spyOn(document, 'hasFocus').mockReturnValue(true)
    const wrapper = mount(RoomThread, {
      props: {
        room: dmRoom,
        people,
        title: '娃弟',
        contacts: [],
        visible: true,
      },
      global: { plugins: [router] },
    })
    await flushPromises()

    // Native protocol immediately polls GET /typing and renders Bob typing
    expect(mocks.fetchRoomTyping).toHaveBeenCalledWith('dm-1')
    await nextTick()
    expect(wrapper.find('[data-testid="direct-header-typing"]').text()).toContain('对方正在输入...')

    // Typing in textarea sends typing=true immediately
    const textarea = wrapper.find('textarea')
    await textarea.setValue('你好')
    await flushPromises()
    expect(mocks.sendTyping).toHaveBeenCalledWith('dm-1', true, undefined)

    // Window blur stops typing and pauses native polling
    const pollsBeforeBlur = mocks.fetchRoomTyping.mock.calls.length
    window.dispatchEvent(new Event('blur'))
    await flushPromises()
    expect(mocks.sendTyping).toHaveBeenCalledWith('dm-1', false, undefined)

    vi.advanceTimersByTime(TYPING_NATIVE_POLL_MS * 3)
    await flushPromises()
    expect(mocks.fetchRoomTyping).toHaveBeenCalledTimes(pollsBeforeBlur)

    wrapper.unmount()
    hasFocusSpy.mockRestore()

    // Self-chat never sends typing or polls GET /typing
    mocks.sendTyping.mockClear()
    mocks.fetchRoomTyping.mockClear()
    const selfWrapper = mount(RoomThread, {
      props: {
        room: selfRoom,
        people: [makePerson('self-1', 'alice', '娃哥')],
        title: '娃哥',
        contacts: [],
        visible: true,
      },
      global: { plugins: [router] },
    })
    await flushPromises()
    const selfTextarea = selfWrapper.find('textarea')
    await selfTextarea.setValue('记个灵感')
    await flushPromises()
    expect(mocks.sendTyping).not.toHaveBeenCalled()
    expect(mocks.fetchRoomTyping).not.toHaveBeenCalled()
    selfWrapper.unmount()
  })
})
