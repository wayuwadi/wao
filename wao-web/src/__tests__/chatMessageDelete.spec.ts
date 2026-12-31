import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { nextTick } from 'vue'
import RoomThread from '@/components/chat/RoomThread.vue'
import ChatHistoryPanel from '@/components/chat/ChatHistoryPanel.vue'
import ConfirmActionHost from '@/components/ui/ConfirmActionHost.vue'
import { useConversations } from '@/stores/conversations'
import { useConversationOutbox } from '@/stores/conversationOutbox'
import { useSessionStore } from '@/stores/session'
import { cancelAllConfirms } from '@/composables/confirmAction'
import { clearToasts, useToastHost } from '@/composables/toast'
import type { AuthSession } from '@/api/auth'
import * as api from '@/api/conversations'
import { http } from '@/api/http'
import { connectConversationEvents } from '@/api/conversationEvents'

function makeRoom(overrides: Partial<api.Room> = {}): api.Room {
  return {
    id: 'room-1',
    title: '娃哥',
    direct: true,
    ownerId: 'peer',
    joinedSeq: 0,
    readSeq: 3,
    lastSeq: 3,
    updatedAt: '2026-12-28T10:00:00',
    unread: 0,
    muted: false,
    pinned: false,
    preview: '消息3',
    ...overrides,
  }
}

function makeMsg(seq: number, overrides: Partial<api.Message> = {}): api.Message {
  return {
    seq,
    senderId: 'peer',
    author: '娃哥',
    body: `消息${seq}`,
    replySeq: null,
    quote: null,
    fileName: null,
    mediaType: null,
    createdAt: '2026-12-28T10:00:00',
    revision: 0,
    recalled: false,
    ...overrides,
  }
}

function makeRouter() {
  return createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/communication', name: 'communication', component: { template: '<div />' } },
      { path: '/todo', name: 'todo', component: { template: '<div />' } },
    ],
  })
}

class FakeEventSource {
  static instances: FakeEventSource[] = []
  listeners = new Map<string, Set<(event: Event) => void>>()
  closed = false
  url: string
  constructor(url: string) {
    this.url = url
    FakeEventSource.instances.push(this)
  }
  addEventListener(type: string, cb: (event: Event) => void) {
    const set = this.listeners.get(type) ?? new Set()
    set.add(cb)
    this.listeners.set(type, set)
  }
  removeEventListener(type: string, cb: (event: Event) => void) {
    this.listeners.get(type)?.delete(cb)
  }
  emit(type: string, data: unknown) {
    const event = new MessageEvent(type, { data: typeof data === 'string' ? data : JSON.stringify(data) })
    for (const cb of this.listeners.get(type) ?? []) cb(event)
  }
  close() {
    this.closed = true
  }
}

describe('聊天消息单条与多选软删除（Item 117）', () => {
  let wrapper: VueWrapper | undefined
  let hostWrapper: VueWrapper | undefined

  beforeEach(async () => {
    setActivePinia(createPinia())
    localStorage.clear()
    sessionStorage.clear()
    clearToasts()
    cancelAllConfirms()
    api.clearConversationEtags()
    FakeEventSource.instances = []
    useSessionStore().account = {
      accountId: 'acc-1',
      member: { id: 'me', name: '娃弟' },
    } as AuthSession
    vi.spyOn(Element.prototype, 'getClientRects').mockReturnValue([
      { width: 420, height: 600 },
    ] as unknown as DOMRectList)
    Element.prototype.scrollIntoView = vi.fn()
    vi.spyOn(document, 'hasFocus').mockReturnValue(true)
    vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
    vi.stubGlobal(
      'matchMedia',
      vi.fn().mockReturnValue({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }),
    )
    vi.spyOn(api, 'inbox').mockResolvedValue({ rooms: [], people: [], calls: [] })
    vi.spyOn(api, 'groupBots').mockResolvedValue([])
  })

  afterEach(() => {
    wrapper?.unmount()
    wrapper = undefined
    hostWrapper?.unmount()
    hostWrapper = undefined
    cancelAllConfirms()
    clearToasts()
    document.body.replaceChildren()
    vi.useRealTimers()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  async function mountThread(room: api.Room, page: api.Page, people: api.Participant[] = []) {
    const store = useConversations()
    store.state = { rooms: [room], people, calls: [] }
    store.ready = true
    vi.spyOn(api, 'messages').mockResolvedValue(page)
    const router = makeRouter()
    await router.push({ name: 'communication', query: { room: room.id } })
    await router.isReady()
    hostWrapper = mount(ConfirmActionHost, { attachTo: document.body })
    wrapper = mount(RoomThread, {
      attachTo: document.body,
      props: {
        room,
        title: room.title,
        people,
        contacts: [],
        visible: true,
      },
      global: { plugins: [router] },
    })
    await flushPromises()
    return { store, router }
  }

  it('右键菜单最底部显示红字「删除」（含他人消息、群聊他人消息、已撤回占位行；发送中 pending 不可删且悬浮栏无删除按钮）', async () => {
    const groupRoom = makeRoom({ id: 'grp-1', title: '测试群', direct: false, ownerId: 'owner-1', lastSeq: 3 })
    const page: api.Page = {
      messages: [
        makeMsg(1, { senderId: 'peer', author: '娃哥', body: '他人消息' }),
        makeMsg(2, { senderId: 'me', author: '娃弟', body: '我的消息' }),
        makeMsg(3, { senderId: 'peer', author: '娃哥', body: '', recalled: true }),
      ],
      reactions: [],
    }
    await mountThread(groupRoom, page, [
      { roomId: 'grp-1', memberId: 'me', name: '娃弟', joinedSeq: 0, readSeq: 3 },
      { roomId: 'grp-1', memberId: 'peer', name: '娃哥', joinedSeq: 0, readSeq: 3 },
    ])

    // 悬停消息后悬浮工具栏仍不含删除按钮
    await wrapper!.get('article[data-seq="1"]').trigger('pointerenter')
    await flushPromises()
    expect(wrapper!.find('.im-hover-tools [aria-label="删除"]').exists()).toBe(false)
    expect(wrapper!.find('.im-hover-tools .ri-delete-bin-line').exists()).toBe(false)

    // 1. 群聊普通成员右键他人消息 -> 最底部红字「删除」+ 上方分隔线
    await wrapper!.get('article[data-seq="1"]').trigger('contextmenu', { clientX: 80, clientY: 120 })
    await flushPromises()
    let menu = document.body.querySelector<HTMLElement>('[role="menu"]')!
    let items = [...menu.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')]
    const lastOther = items[items.length - 1]!
    expect(lastOther.textContent?.trim()).toBe('删除')
    expect(lastOther.classList.contains('danger')).toBe(true)
    expect(lastOther.querySelector('i.ri-delete-bin-line')).toBeTruthy()
    expect(lastOther.previousElementSibling?.matches('[role="separator"]')).toBe(true)

    // 2. 右键已撤回占位行 -> 显示「多选」与红字「删除」
    await wrapper!.get('article[data-seq="3"].im-recalled').trigger('contextmenu', { clientX: 80, clientY: 120 })
    await flushPromises()
    menu = document.body.querySelector<HTMLElement>('[role="menu"]')!
    items = [...menu.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')]
    expect(items.map((el) => el.textContent?.trim())).toEqual(['多选', '删除'])
    expect(items[1]!.classList.contains('danger')).toBe(true)

    // 3. 发送中 pending 消息不可删
    let resolveSend!: (seq: number) => void
    vi.spyOn(api, 'send').mockReturnValue(new Promise((resolve) => { resolveSend = resolve }))
    const outbox = useConversationOutbox()
    outbox.enqueue(groupRoom, { nonce: 'n-pending', body: '发送中草稿' })
    await flushPromises()
    const pendingRow = wrapper!.get('article[data-outgoing="sending"]')
    await pendingRow.trigger('contextmenu', { clientX: 80, clientY: 120 })
    await flushPromises()
    menu = document.body.querySelector<HTMLElement>('[role="menu"]')!
    expect(menu.querySelector('[role="menuitem"][aria-label="删除"]')).toBeNull()
    resolveSend(4)
  })

  it('单条与多选删除支持纯图片/文件/已撤回消息、confirmDialog 取消与确认路径及私聊/群聊文案', async () => {
    const dmRoom = makeRoom({ id: 'dm-1', title: '娃哥', direct: true, lastSeq: 4 })
    const page: api.Page = {
      messages: [
        makeMsg(1, { senderId: 'peer', author: '娃哥', body: '文本消息' }),
        makeMsg(2, { senderId: 'peer', author: '娃哥', body: '', fileName: 'photo.png', mediaType: 'image/png' }),
        makeMsg(3, { senderId: 'me', author: '娃弟', body: '', fileName: 'spec.pdf', mediaType: 'application/pdf' }),
        makeMsg(4, { senderId: 'peer', author: '娃哥', body: '', recalled: true }),
      ],
      reactions: [],
    }
    const { store } = await mountThread(dmRoom, page)
    vi.mocked(api.inbox).mockResolvedValue({
      rooms: [{ ...dmRoom, lastSeq: 1, preview: '文本消息' }],
      people: [],
      calls: [],
    })
    const deleteSpy = vi.spyOn(api, 'deleteMessages').mockResolvedValue({
      roomId: 'dm-1',
      deletedSeqs: [2, 3, 4],
      alreadyDeletedSeqs: [],
      latestVisibleSeq: 1,
    })

    // 1. 单条右键删除 -> 点取消不调用接口
    await wrapper!.get('article[data-seq="1"]').trigger('contextmenu', { clientX: 80, clientY: 120 })
    await flushPromises()
    document.body.querySelector<HTMLButtonElement>('[role="menuitem"][aria-label="删除"]')!.click()
    await flushPromises()

    let dialog = document.body.querySelector<HTMLElement>('.settings-dialog-shell, [role="dialog"]')!
    expect(dialog).toBeTruthy()
    expect(dialog.textContent).toContain('删除消息')
    expect(dialog.textContent).toContain('删除后，该消息将从双方聊天界面中不再显示，原始记录仍会在服务端保留。')
    const cancelBtn = [...dialog.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.trim() === '取消')!
    cancelBtn.click()
    await flushPromises()
    expect(deleteSpy).not.toHaveBeenCalled()
    expect(wrapper!.find('article[data-seq="1"]').exists()).toBe(true)

    // 2. 多选纯图片(2)、纯文件(3)与已撤回占位(4)，触发多选栏红字「删除 (3)」
    await wrapper!.get('article[data-seq="2"]').trigger('contextmenu', { clientX: 80, clientY: 120 })
    await flushPromises()
    document.body.querySelector<HTMLButtonElement>('[role="menuitem"][aria-label="多选"]')!.click()
    await flushPromises()
    await wrapper!.get('article[data-seq="3"] .im-select-check').trigger('click')
    await wrapper!.get('article[data-seq="4"] .im-select-check').trigger('click')
    await flushPromises()

    const deleteBarBtn = wrapper!.findAll('footer.im-choose-bar button').find((b) => b.text().includes('删除 (3)'))!
    expect(deleteBarBtn).toBeTruthy()
    expect(deleteBarBtn.classes()).toContain('wao-button--danger')
    await deleteBarBtn.trigger('click')
    await flushPromises()

    dialog = document.body.querySelector<HTMLElement>('.settings-dialog-shell, [role="dialog"]')!
    expect(dialog.textContent).toContain('删除选中的消息')
    expect(dialog.textContent).toContain('确定删除选中的 3 条消息？删除后将在双方聊天界面中不再显示，原始记录仍会在服务端保留。')
    const confirmBtn = [...dialog.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.trim() === '删除 3 条消息')!
    expect(confirmBtn).toBeTruthy()
    confirmBtn.click()
    await flushPromises()

    expect(deleteSpy).toHaveBeenCalledWith('dm-1', [2, 3, 4])
    expect(wrapper!.find('article[data-seq="1"]').exists()).toBe(true)
    expect(wrapper!.find('article[data-seq="2"]').exists()).toBe(false)
    expect(wrapper!.find('article[data-seq="3"]').exists()).toBe(false)
    expect(wrapper!.find('article[data-seq="4"]').exists()).toBe(false)
    expect(wrapper!.find('footer.im-choose-bar').exists()).toBe(false)
    expect(store.state.rooms[0]?.lastSeq).toBe(1)
  })

  it('群聊删除确认文案使用「群内所有成员的聊天界面」，且旧服务端 404 时不假删并给出清晰错误提示', async () => {
    const groupRoom = makeRoom({ id: 'grp-404', title: '协作群', direct: false, lastSeq: 2 })
    const page: api.Page = {
      messages: [makeMsg(1), makeMsg(2)],
      reactions: [],
    }
    await mountThread(groupRoom, page)
    vi.spyOn(api, 'deleteMessages').mockRejectedValueOnce(
      Object.assign(new Error('Request failed with status code 404'), { status: 404 }),
    )

    await wrapper!.get('article[data-seq="2"]').trigger('contextmenu', { clientX: 80, clientY: 120 })
    await flushPromises()
    document.body.querySelector<HTMLButtonElement>('[role="menuitem"][aria-label="删除"]')!.click()
    await flushPromises()

    const dialog = document.body.querySelector<HTMLElement>('.settings-dialog-shell, [role="dialog"]')!
    expect(dialog.textContent).toContain('群内所有成员的聊天界面')
    const confirmBtn = [...dialog.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.trim() === '确认删除')!
    confirmBtn.click()
    await flushPromises()

    // 404 失败时不得假删，原消息必须完整保留
    expect(wrapper!.find('article[data-seq="2"]').exists()).toBe(true)
    expect(wrapper!.find('.im-failure').text()).toContain('当前服务端暂不支持删除消息')
    expect(useToastHost().items.some((t) => t.text.includes('删除消息失败'))).toBe(true)
  })

  it('reload 尾消息被删时不早退不复活，且入群首条被删时 hasOlder 不误判', async () => {
    const room = makeRoom({ id: 'room-reload', lastSeq: 3, joinedSeq: 0 })
    const messagesSpy = vi
      .spyOn(api, 'messages')
      .mockResolvedValueOnce({
        messages: [makeMsg(1), makeMsg(2), makeMsg(3)],
        reactions: [],
      })
      .mockResolvedValueOnce({
        // 尾消息 3 和首条消息 1 均被软删，仅剩 [2]
        messages: [makeMsg(2)],
        reactions: [],
      })

    const store = useConversations()
    store.state = { rooms: [room], people: [], calls: [] }
    store.ready = true
    const router = makeRouter()
    await router.push({ name: 'communication', query: { room: room.id } })
    await router.isReady()
    wrapper = mount(RoomThread, {
      attachTo: document.body,
      props: { room, title: room.title, people: [], contacts: [], visible: true },
      global: { plugins: [router] },
    })
    await flushPromises()
    expect(wrapper.find('article[data-seq="3"]').exists()).toBe(true)

    // 模拟 waochat 无 SSE 轮询：room.lastSeq 回落到 2，触发 reload() 且 last(2) < lastLoaded(3)
    await wrapper.setProps({ room: { ...room, lastSeq: 2 } })
    await flushPromises()

    expect(messagesSpy).toHaveBeenCalledTimes(2)
    expect(wrapper.find('article[data-seq="3"]').exists()).toBe(false)
    expect(wrapper.find('article[data-seq="1"]').exists()).toBe(false)
    expect(wrapper.find('article[data-seq="2"]').exists()).toBe(true)
    // 首条 1 被删导致 first=2 > joinedSeq+1=1，但 length=1 < 60，不应误判 hasOlder
    expect(wrapper.text()).not.toContain('查看更早消息')
    expect(store.recentPage(room)?.lastSeq).toBe(2)
  })

  it('SSE action=deleted 在 150ms 防抖窗口内绝不被后续 edited 吞掉，并实时移除消息、更新引用、退出编辑与提示草稿引用已删', async () => {
    vi.useFakeTimers()
    vi.stubGlobal('EventSource', FakeEventSource)

    // 先直接验证 connectConversationEvents 分桶防抖不被吞
    const deletedEvents: Array<{ roomId: string; seqs: number[] }> = []
    const updatedEvents: Array<{ roomId: string; seqs: number[]; action?: string }> = []
    const closeStandalone = connectConversationEvents(
      () => {},
      undefined,
      {
        onMessagesDeleted: (e) => deletedEvents.push(e),
        onMessageUpdated: (e) => updatedEvents.push(e),
      },
    )
    const standaloneSource = FakeEventSource.instances[FakeEventSource.instances.length - 1]!
    standaloneSource.emit('message_updated', { roomId: 'r-sse', seqs: [10], action: 'deleted', version: 1 })
    standaloneSource.emit('message_updated', { roomId: 'r-sse', seqs: [11], action: 'edited', version: 2 })
    await vi.advanceTimersByTimeAsync(160)
    expect(deletedEvents).toEqual([{ roomId: 'r-sse', seqs: [10] }])
    expect(updatedEvents).toEqual([
      { roomId: 'r-sse', seqs: [10], action: 'deleted' },
      { roomId: 'r-sse', seqs: [11], action: 'edited' },
    ])
    closeStandalone()

    // 再端到端挂载 RoomThread，验证 SSE action=deleted 触发实时收敛
    setActivePinia(createPinia())
    useSessionStore().account = {
      accountId: 'acc-1',
      member: { id: 'me', name: '娃弟' },
    } as AuthSession
    const room = makeRoom({ id: 'room-sse', lastSeq: 3 })
    const page: api.Page = {
      messages: [
        makeMsg(1, { senderId: 'me', author: '娃弟', body: '正在编辑的消息' }),
        makeMsg(2, { senderId: 'peer', author: '娃哥', body: '带图被引用消息', fileName: 'a.png', mediaType: 'image/png' }),
        makeMsg(3, {
          senderId: 'me',
          author: '娃弟',
          body: '回复了2',
          replySeq: 2,
          quote: '带图被引用消息',
          quoteAuthor: '娃哥',
          quoteFileName: 'a.png',
          quoteMediaType: 'image/png',
          quoteFileIdx: 0,
        }),
      ],
      reactions: [],
    }
    await mountThread(room, page)

    // 进入编辑消息 1，同时草稿引用消息 2
    await wrapper!.get('article[data-seq="1"]').trigger('contextmenu', { clientX: 80, clientY: 120 })
    await flushPromises()
    document.body.querySelector<HTMLButtonElement>('[role="menuitem"][aria-label="编辑消息"]')!.click()
    await flushPromises()
    expect(wrapper!.find('.im-inline-editor').exists()).toBe(true)

    await wrapper!.get('article[data-seq="2"]').trigger('pointerenter')
    await flushPromises()
    await wrapper!.get('article[data-seq="2"] .im-quick-reply').trigger('click')
    await flushPromises()
    expect(wrapper!.get('.im-quote-compose .im-quote-excerpt').text()).toBe('带图被引用消息')

    // 服务端在 deleted [1,2] + edited [3] 之后的最新页仅剩消息 3（带 quoteDeleted=true 与编辑后正文）
    vi.mocked(api.messages).mockResolvedValue({
      messages: [
        makeMsg(3, {
          senderId: 'me',
          author: '娃弟',
          body: '回复了2（已编辑）',
          revision: 1,
          replySeq: 2,
          quote: '原消息已删除',
          quoteDeleted: true,
          quoteAuthor: '娃哥',
          quoteFileName: null,
          quoteMediaType: null,
          quoteFileIdx: null,
        }),
      ],
      reactions: [],
    })

    // 通过 SSE 同一防抖窗口推送 deleted [1, 2] 与 edited [3]
    const storeSource = FakeEventSource.instances[FakeEventSource.instances.length - 1]!
    storeSource.emit('message_updated', { roomId: 'room-sse', seqs: [1, 2], action: 'deleted', version: 10 })
    storeSource.emit('message_updated', { roomId: 'room-sse', seqs: [3], action: 'edited', version: 11 })
    await vi.advanceTimersByTimeAsync(160)
    await flushPromises()

    // 消息 1、2 被立即移除；消息 3 的编辑更新亦同步落盘；正在编辑的消息 1 自动退出编辑态；草稿引用提示更新为「原消息已删除」
    expect(wrapper!.find('article[data-seq="1"]').exists()).toBe(false)
    expect(wrapper!.find('article[data-seq="2"]').exists()).toBe(false)
    expect(wrapper!.get('article[data-seq="3"]').text()).toContain('回复了2（已编辑）')
    expect(wrapper!.find('.im-inline-editor').exists()).toBe(false)
    expect(wrapper!.get('.im-quote-compose .im-quote-excerpt').text()).toBe('原消息已删除')

    // 消息 3 的引用块切换为「原消息已删除」，无缩略图，点击轻提示而不跳转/不报红条错误
    const quoteBtn = wrapper!.get('article[data-seq="3"] .im-quote-link')
    expect(quoteBtn.text()).toContain('原消息已删除')
    expect(quoteBtn.find('.im-quote-thumb').exists()).toBe(false)
    await quoteBtn.trigger('click')
    await flushPromises()
    expect(wrapper!.find('.im-failure').exists()).toBe(false)
    expect(useToastHost().items.some((t) => t.text === '原消息已删除')).toBe(true)
  })

  it('历史回看时删除上方消息以首个未删可见消息为锚点补偿 scrollTop，不跳屏且更新失效视口锚点', async () => {
    const room = makeRoom({ id: 'room-scroll', lastSeq: 20, readSeq: 20 })
    const page: api.Page = {
      messages: Array.from({ length: 20 }, (_, i) => makeMsg(i + 1)),
      reactions: [],
    }
    const { store } = await mountThread(room, page)

    const rowHeight = 60
    const log = wrapper!.get<HTMLElement>('[role="log"]').element
    let scrollTop = 0
    Object.defineProperties(log, {
      scrollHeight: {
        get: () => log.querySelectorAll('article[data-seq]').length * rowHeight,
        configurable: true,
      },
      clientHeight: { value: 300, configurable: true },
      scrollTop: {
        get: () => scrollTop,
        set: (v: number) => {
          const max = Math.max(0, log.querySelectorAll('article[data-seq]').length * rowHeight - 300)
          scrollTop = Math.max(0, Math.min(v, max))
        },
        configurable: true,
      },
    })
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this === log) return new DOMRect(0, 100, 400, 300)
      const seq = Number(this.dataset.seq)
      if (seq > 0) {
        const all = [...log.querySelectorAll<HTMLElement>('article[data-seq]')]
        const idx = all.indexOf(this)
        if (idx >= 0) return new DOMRect(0, 100 + idx * rowHeight - scrollTop, 360, rowHeight)
      }
      return new DOMRect()
    })

    // 用户滚到历史位置：seq=10 位于视口顶部（scrollTop = 9 * 60 = 540），等待 150ms 防抖落盘
    scrollTop = 9 * rowHeight
    await wrapper!.get('[role="log"]').trigger('scroll')
    await new Promise((resolve) => setTimeout(resolve, 180))
    expect(store.getRoomViewport(room)).toMatchObject({ mode: 'anchor', seq: 10 })

    // 删除 seq=8, 9, 10（包含当前视口记忆锚点 10），首个未删可见消息为 seq=11（原在 offsetTop = +60px）
    store.applyDeletedMessages('room-scroll', [8, 9, 10])
    await flushPromises()
    await nextTick()

    // 删除 3 条后，seq=11 现在是第 8 条（idx=7，原 idx=10），为了保持 offsetTop=+60px，scrollTop 应补偿为 7*60 - 60 = 360
    expect(scrollTop).toBe(360)
    expect(store.getRoomViewport(room)).toMatchObject({ mode: 'anchor', seq: 10 + 1 })
  })

  it('ChatHistoryPanel dayEnd 二分遇已删 seq 空洞与连续空页不早退不死循环，且实时剔除已删命中项', async () => {
    const room = makeRoom({ id: 'room-hist', lastSeq: 120, joinedSeq: 0 })
    const store = useConversations()
    store.state = { rooms: [room], people: [], calls: [] }
    store.ready = true

    // 模拟 1..120 中：1..40 全删，41..59 为 2026-12-20（其中 60 恰好是二分首中点且已被删！），61..120 为 2026-12-25
    const allLive: api.Message[] = [
      ...Array.from({ length: 19 }, (_, i) =>
        makeMsg(41 + i, { createdAt: '2026-12-20T12:00:00', body: `旧日消息${41 + i}` }),
      ),
      ...Array.from({ length: 60 }, (_, i) =>
        makeMsg(61 + i, { createdAt: '2026-12-25T12:00:00', body: `今日消息${61 + i}` }),
      ),
    ]
    const messagesSpy = vi.spyOn(api, 'messages').mockImplementation(async (_id, before) => {
      const filtered = allLive.filter((m) => (before === undefined ? true : m.seq < before))
      return { messages: filtered.slice(-60), reactions: [] }
    })

    const panel = mount(ChatHistoryPanel, {
      props: {
        room,
        people: [],
        rows: allLive.slice(-60),
        member: 'me',
      },
    })
    await flushPromises()

    // 选择日期 2026-12-20：首中点 mid=60 已被删除（last.seq=59 < 60），二分不得早退，应准确命中 41..59
    messagesSpy.mockClear()
    const dateInput = panel.get<HTMLInputElement>('input[type="date"]')
    await dateInput.setValue('2026-12-20')
    await flushPromises()

    expect(panel.text()).toContain('旧日消息59')
    expect(panel.text()).not.toContain('今日消息61')
    // 二分查询次数应为对数级，绝无全量扫表或死循环
    expect(messagesSpy.mock.calls.length).toBeLessThan(12)

    // 再查完全落入已删空页区间 2026-12-18：空页推动 low = mid 正常终止且不死循环
    messagesSpy.mockClear()
    await dateInput.setValue('2026-12-18')
    await flushPromises()
    expect(panel.text()).toContain('没有匹配的聊天记录')
    expect(messagesSpy.mock.calls.length).toBeLessThan(12)

    // 切回 2026-12-20，收到删除信号 [59] 后立刻从命中列表中剔除
    await dateInput.setValue('2026-12-20')
    await flushPromises()
    expect(panel.text()).toContain('旧日消息59')
    store.applyDeletedMessages('room-hist', [59])
    await flushPromises()
    expect(panel.text()).not.toContain('旧日消息59')
    expect(panel.text()).toContain('旧日消息58')

    panel.unmount()
  })

  it('api.deleteMessages 超过 100 条自动分批调用并聚合结果', async () => {
    const postSpy = vi
      .spyOn(http, 'post')
      .mockResolvedValueOnce({
        data: {
          data: {
            roomId: 'room-big',
            deletedSeqs: Array.from({ length: 100 }, (_, i) => i + 1),
            alreadyDeletedSeqs: [],
            latestVisibleSeq: 120,
          },
        },
      })
      .mockResolvedValueOnce({
        data: {
          data: {
            roomId: 'room-big',
            deletedSeqs: Array.from({ length: 15 }, (_, i) => i + 101),
            alreadyDeletedSeqs: [116, 117, 118, 119, 120],
            latestVisibleSeq: 0,
          },
        },
      })

    const seqs = Array.from({ length: 120 }, (_, i) => 120 - i)
    const res = await api.deleteMessages('room-big', seqs)
    expect(postSpy).toHaveBeenCalledTimes(2)
    expect((postSpy.mock.calls[0]![1] as { seqs: number[] }).seqs).toHaveLength(100)
    expect((postSpy.mock.calls[1]![1] as { seqs: number[] }).seqs).toHaveLength(20)
    expect(res.deletedSeqs).toHaveLength(115)
    expect(res.alreadyDeletedSeqs).toEqual([116, 117, 118, 119, 120])
    expect(res.latestVisibleSeq).toBe(0)
  })
})
