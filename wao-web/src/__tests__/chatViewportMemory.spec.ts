import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { computed, nextTick, ref } from 'vue'
import { createMemoryHistory, createRouter } from 'vue-router'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import CommunicationView from '@/views/CommunicationView.vue'
import { useConversations } from '@/stores/conversations'
import { useSessionStore } from '@/stores/session'
import { pageVisibleKey } from '@/composables/pageVisibility'
import type { AuthSession } from '@/api/auth'
import * as api from '@/api/conversations'

function makeRoom(id: string, title: string, lastSeq = 30): api.Room {
  return {
    id,
    title,
    direct: false,
    ownerId: 'other',
    joinedSeq: 0,
    readSeq: lastSeq,
    lastSeq,
    updatedAt: '2026-12-23T09:00:00',
    unread: 0,
    muted: false,
    pinned: false,
    preview: `消息${lastSeq}`,
  }
}

function makePage(lo: number, hi: number): api.Page {
  return {
    messages: Array.from({ length: hi - lo + 1 }, (_, i) => ({
      seq: lo + i,
      author: '对方',
      senderId: 'other',
      createdAt: lo + i <= 10 ? '2026-12-20T10:00:00' : '2026-12-22T19:53:00',
      revision: 0,
      recalled: false,
      body: `消息${lo + i}`,
      replySeq: null,
      quote: null,
      fileName: null,
      mediaType: null,
    })),
    reactions: [],
  }
}

describe('CommunicationView 聊天离开位置记忆与旧深链不回弹', () => {
  let wrapper: VueWrapper | undefined

  beforeEach(() => {
    setActivePinia(createPinia())
    localStorage.clear()
    sessionStorage.clear()
    api.clearConversationEtags()
    useSessionStore().account = {
      accountId: 'acc-1',
      member: { id: 'me', name: '娃弟' },
    } as AuthSession
    vi.spyOn(Element.prototype, 'getClientRects').mockReturnValue([
      { width: 400, height: 600 },
    ] as unknown as DOMRectList)
    Element.prototype.scrollIntoView = vi.fn()
    vi.spyOn(document, 'hasFocus').mockReturnValue(true)
    vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
    vi.stubGlobal(
      'matchMedia',
      vi.fn().mockReturnValue({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }),
    )
  })

  afterEach(() => {
    wrapper?.unmount()
    wrapper = undefined
    document.body.replaceChildren()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('从旧日期深链进入后上翻，切到其他房间再切回不会重放旧 message 参数跳回 12-20，而是恢复离开位置', async () => {
    const roomA = makeRoom('room-a', '娃哥', 30)
    const roomB = makeRoom('room-b', '消息通知群', 15)
    const store = useConversations()
    store.state = { rooms: [roomA, roomB], people: [], calls: [] }
    store.ready = true
    vi.spyOn(store, 'refresh').mockResolvedValue()
    vi.spyOn(api, 'messages').mockImplementation(async (id) =>
      id === 'room-a' ? makePage(1, 30) : makePage(1, 15),
    )

    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/communication', name: 'communication', component: { template: '<div />' } },
        { path: '/todo', name: 'todo', component: { template: '<div />' } },
      ],
    })
    // 路由携带历史深链 ?room=room-a&message=2（12 月 20 日消息）
    await router.push({ name: 'communication', query: { room: 'room-a', message: '2' } })
    await router.isReady()

    const visible = ref(true)
    wrapper = mount(CommunicationView, {
      attachTo: document.body,
      global: {
        plugins: [router],
        provide: {
          [pageVisibleKey as symbol]: computed(() => visible.value),
        },
      },
    })
    await flushPromises()

    // 首次进入正确定位一次 seq=2
    expect(Element.prototype.scrollIntoView).toHaveBeenCalledTimes(1)
    vi.mocked(Element.prototype.scrollIntoView).mockClear()

    // 绑定可控滚动容器几何，用户滚到 seq=20（12-22 位置，scrollTop = 19 * 60 + 10 = 1150）
    const rowHeight = 60
    const scrollState = new Map<HTMLElement, number>()
    const bindLog = (log: HTMLElement) => {
      scrollState.set(log, 0)
      Object.defineProperties(log, {
        scrollHeight: {
          get: () => log.querySelectorAll('article[data-seq]').length * rowHeight,
          configurable: true,
        },
        clientHeight: { value: 300, configurable: true },
        scrollTop: {
          get: () => scrollState.get(log) ?? 0,
          set: (v: number) => {
            const max = Math.max(0, log.querySelectorAll('article[data-seq]').length * rowHeight - 300)
            scrollState.set(log, Math.max(0, Math.min(v, max)))
          },
          configurable: true,
        },
      })
    }
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this.getAttribute('role') === 'log') return new DOMRect(0, 100, 400, 300)
      const seq = Number(this.dataset.seq)
      if (seq > 0) {
        const log = this.closest<HTMLElement>('[role="log"]')
        const top = log ? (scrollState.get(log) ?? 0) : 0
        return new DOMRect(0, 100 + (seq - 1) * rowHeight - top, 360, rowHeight)
      }
      return new DOMRect()
    })

    const logA1 = wrapper.get<HTMLElement>('[role="log"]').element
    bindLog(logA1)
    logA1.scrollTop = 19 * rowHeight + 10
    await wrapper.get('[role="log"]').trigger('scroll')
    await new Promise((resolve) => setTimeout(resolve, 180))
    expect(store.getRoomViewport(roomA)).toMatchObject({ mode: 'anchor', seq: 20, offsetTop: -10 })

    // 切换到房间 B，再切回房间 A（此时 URL query 仍残留 room=room-a&message=2）
    const roomButtons = wrapper.findAll('button.im-contact')
    await roomButtons[1]!.trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-active-room="room-b"]').exists()).toBe(true)

    ;(roomButtons[0]!.element as HTMLButtonElement).click()
    await nextTick()
    const logA2 = wrapper.get<HTMLElement>('[role="log"]').element
    bindLog(logA2)
    await flushPromises()

    // 不得重放旧深链 jump(2)，也不得归零或跳底，必须精准回到 seq=20 (-10px) -> 1150
    expect(Element.prototype.scrollIntoView).not.toHaveBeenCalled()
    expect(scrollState.get(logA2)).toBe(19 * rowHeight + 10)
    expect(wrapper.text()).toContain('回到最新')

    // 模拟切换主菜单隐藏再显示且 WebKit 将 scrollTop 重置为 0
    visible.value = false
    await flushPromises()
    scrollState.set(logA2, 0)
    visible.value = true
    await flushPromises()
    expect(scrollState.get(logA2)).toBe(19 * rowHeight + 10)
    expect(wrapper.text()).toContain('回到最新')
  })

  it('⌘⇧L 派发 wao-chat-jump-latest 时清除旧 anchor 跳回最新消息，且指令一次性消费不干扰后续主动上翻', async () => {
    const roomA = makeRoom('room-a', '娃哥', 30)
    const store = useConversations()
    store.state = { rooms: [roomA], people: [], calls: [] }
    store.ready = true
    vi.spyOn(store, 'refresh').mockResolvedValue()
    vi.spyOn(api, 'messages').mockResolvedValue(makePage(1, 30))

    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/communication', name: 'communication', component: { template: '<div />' } },
        { path: '/todo', name: 'todo', component: { template: '<div />' } },
      ],
    })
    await router.push({ name: 'communication' })
    await router.isReady()

    const visible = ref(true)
    const rafCallbacks: FrameRequestCallback[] = []
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      rafCallbacks.push(cb)
      return rafCallbacks.length
    })
    vi.stubGlobal('cancelAnimationFrame', vi.fn())

    wrapper = mount(CommunicationView, {
      attachTo: document.body,
      global: {
        plugins: [router],
        provide: {
          [pageVisibleKey as symbol]: computed(() => visible.value),
        },
      },
    })
    await flushPromises()

    const rowHeight = 60
    const log = wrapper.get<HTMLElement>('[role="log"]').element
    let scrollTop = 0
    let extraHeight = 0
    Object.defineProperties(log, {
      scrollHeight: {
        get: () => log.querySelectorAll('article[data-seq]').length * rowHeight + extraHeight,
        configurable: true,
      },
      clientHeight: { value: 300, configurable: true },
      scrollTop: {
        get: () => scrollTop,
        set: (v: number) => {
          const max = Math.max(0, log.querySelectorAll('article[data-seq]').length * rowHeight + extraHeight - 300)
          scrollTop = Math.max(0, Math.min(v, max))
        },
        configurable: true,
      },
    })
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this === log) return new DOMRect(0, 100, 400, 300)
      const seq = Number(this.dataset.seq)
      if (seq > 0) return new DOMRect(0, 100 + (seq - 1) * rowHeight - scrollTop, 360, rowHeight)
      return new DOMRect()
    })

    // 1. 用户先上滚停在旧消息处（anchor 态），显示「回到最新 ↓」
    scrollTop = 6 * rowHeight
    await wrapper.get('[role="log"]').trigger('scroll')
    await new Promise((resolve) => setTimeout(resolve, 180))
    expect(store.getRoomViewport(roomA)?.mode).toBe('anchor')
    expect(wrapper.text()).toContain('回到最新')

    // 2. 模拟切离再以 ⌘⇧L 唤起聊天（先恢复 visible，再派发一次性 wao-chat-jump-latest）
    visible.value = false
    await flushPromises()
    scrollTop = 0
    visible.value = true
    window.waoPendingChatJumpLatest = true
    window.dispatchEvent(new CustomEvent('wao-chat-jump-latest'))
    await flushPromises()

    // 模拟图片异步撑高后 rAF 补齐一次落底
    extraHeight = 240
    while (rafCallbacks.length) {
      const cb = rafCallbacks.shift()!
      cb(16)
    }
    await flushPromises()

    expect(window.waoPendingChatJumpLatest).toBeUndefined()
    expect(store.getRoomViewport(roomA)?.mode).toBe('bottom')
    expect(scrollTop).toBe(30 * rowHeight + 240 - 300)
    expect(wrapper.text()).not.toContain('回到最新')

    // 3. 指令已一次性消费：随后用户主动上翻，绝不被拉回底部
    await wrapper.get('[role="log"]').trigger('wheel')
    scrollTop = 4 * rowHeight
    await wrapper.get('[role="log"]').trigger('scroll')
    await new Promise((resolve) => setTimeout(resolve, 180))
    await flushPromises()
    expect(scrollTop).toBe(4 * rowHeight)
    expect(store.getRoomViewport(roomA)?.mode).toBe('anchor')
    expect(wrapper.text()).toContain('回到最新')

    // 4. 常规切走切回（非快捷键路径）仍保留该 anchor，不被强跳底部
    visible.value = false
    await flushPromises()
    scrollTop = 0
    visible.value = true
    await flushPromises()
    expect(scrollTop).toBe(4 * rowHeight)
    expect(store.getRoomViewport(roomA)?.mode).toBe('anchor')
    expect(wrapper.text()).toContain('回到最新')
  })

  it('⌘⇧L 从旧历史分页（hasNewer）与独立悬浮窗切回最新一页并贴底，且加载中排队消费一次', async () => {
    const longRoom = makeRoom('room-long', '娃哥', 180)
    const store = useConversations()
    store.state = { rooms: [longRoom], people: [], calls: [] }
    store.ready = true
    // 预置旧历史分页 anchor（仅加载 1..60，pageEnd=60，跨多页落后于 lastSeq=180）
    store.saveRoomViewport(longRoom, {
      mode: 'anchor',
      seq: 25,
      offsetTop: 0,
      scrollTop: 1440,
      pageEnd: 60,
      snapshot: { page: makePage(1, 60), hasOlder: false, pageEnd: 60 },
    })
    vi.spyOn(store, 'refresh').mockResolvedValue()
    const messagesSpy = vi.spyOn(api, 'messages').mockImplementation(async (_id, before) => {
      if (before && before <= 61) return makePage(1, 60)
      return makePage(121, 180)
    })

    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/communication/window', name: 'communication-window', component: { template: '<div />' } },
      ],
    })
    await router.push({ name: 'communication-window' })
    await router.isReady()

    wrapper = mount(CommunicationView, {
      attachTo: document.body,
      global: { plugins: [router] },
    })
    await flushPromises()

    const rowHeight = 60
    const log = wrapper.get<HTMLElement>('[role="log"]').element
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
    expect(wrapper.find('[data-seq="25"]').exists()).toBe(true)
    expect(wrapper.find('[data-seq="180"]').exists()).toBe(false)
    expect(wrapper.text()).toContain('回到最新')

    // 模拟独立悬浮窗收到 ⌘⇧L 派发的 wao-chat-jump-latest
    messagesSpy.mockClear()
    window.waoPendingChatJumpLatest = true
    window.dispatchEvent(new CustomEvent('wao-chat-jump-latest'))
    await flushPromises()

    expect(messagesSpy).toHaveBeenCalledWith('room-long')
    expect(wrapper.find('[data-seq="180"]').exists()).toBe(true)
    expect(wrapper.find('[data-seq="25"]').exists()).toBe(false)
    expect(store.getRoomViewport(longRoom)?.mode).toBe('bottom')
    expect(scrollTop).toBe(60 * rowHeight - 300)
    expect(wrapper.text()).not.toContain('回到最新')

    // 验证空房间/加载中先收到 wao-chat-jump-latest：加载完成后消费一次，之后用户上滚不被拉回
    wrapper.unmount()
    store.state = { rooms: [], people: [], calls: [] }
    store.ready = false
    store.saveRoomViewport(longRoom, {
      mode: 'anchor',
      seq: 70,
      offsetTop: 0,
      scrollTop: 540,
    })
    window.waoPendingChatJumpLatest = true
    wrapper = mount(CommunicationView, {
      attachTo: document.body,
      global: { plugins: [router] },
    })
    await flushPromises()
    expect(window.waoPendingChatJumpLatest).toBeUndefined()

    // 房间加载完成后消费待执行标记，清除旧 anchor 并贴底
    store.state = { rooms: [longRoom], people: [], calls: [] }
    store.ready = true
    await flushPromises()
    expect(store.getRoomViewport(longRoom)?.mode).toBe('bottom')
  })

  it('隐藏/后台期间新消息到达或异步图片撑高不误将 bottom 改写为 anchor，切回可见仍贴底', async () => {
    const roomA = makeRoom('room-a', '娃哥', 30)
    const store = useConversations()
    store.state = { rooms: [roomA], people: [], calls: [] }
    store.ready = true
    vi.spyOn(store, 'refresh').mockResolvedValue()
    let latestSeq = 30
    vi.spyOn(api, 'messages').mockImplementation(async () => makePage(1, latestSeq))

    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/communication', name: 'communication', component: { template: '<div />' } },
      ],
    })
    await router.push({ name: 'communication' })
    await router.isReady()

    const visible = ref(true)
    let hidden = false
    vi.spyOn(document, 'hidden', 'get').mockImplementation(() => hidden)

    wrapper = mount(CommunicationView, {
      attachTo: document.body,
      global: {
        plugins: [router],
        provide: {
          [pageVisibleKey as symbol]: computed(() => visible.value),
        },
      },
    })
    await flushPromises()

    const rowHeight = 60
    const log = wrapper.get<HTMLElement>('[role="log"]').element
    let scrollTop = 30 * rowHeight - 300
    let extraImageHeight = 0
    Object.defineProperties(log, {
      scrollHeight: {
        get: () => log.querySelectorAll('article[data-seq]').length * rowHeight + extraImageHeight,
        configurable: true,
      },
      clientHeight: { value: 300, configurable: true },
      scrollTop: {
        get: () => scrollTop,
        set: (v: number) => {
          const max = Math.max(0, log.querySelectorAll('article[data-seq]').length * rowHeight + extraImageHeight - 300)
          scrollTop = Math.max(0, Math.min(v, max))
        },
        configurable: true,
      },
    })
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this === log) return new DOMRect(0, 100, 400, 300)
      const seq = Number(this.dataset.seq)
      if (seq > 0) return new DOMRect(0, 100 + (seq - 1) * rowHeight - scrollTop, 360, rowHeight)
      return new DOMRect()
    })

    // 初始贴底：触发一次 bottom 态滚动，确认 viewport = bottom
    scrollTop = 30 * rowHeight - 300
    await wrapper.get('[role="log"]').trigger('scroll')
    await new Promise((resolve) => setTimeout(resolve, 180))
    expect(store.getRoomViewport(roomA)?.mode).toBe('bottom')

    // 1. 窗口隐藏期间（document.hidden=true）有新消息到达（unread=0 如自己发喝水），同时图片异步撑高 260px
    hidden = true
    document.dispatchEvent(new Event('visibilitychange'))
    extraImageHeight = 260
    latestSeq = 35
    store.state = {
      ...store.state,
      rooms: [{ ...roomA, lastSeq: 35, readSeq: 35, unread: 0, preview: '[喝水]我喝水了!' }],
    }
    await flushPromises()
    // 即使隐藏状态下收到 scroll 抖动，也不能改写为 anchor
    await wrapper.get('[role="log"]').trigger('scroll')
    expect(store.getRoomViewport(roomA)?.mode).toBe('bottom')

    // 2. 切离主菜单（v-show=false）：即使此时 hasNewer=true 且图片已撑高，也不得误写入 anchor
    visible.value = false
    await flushPromises()
    expect(store.getRoomViewport(roomA)?.mode).toBe('bottom')

    // 3. 切回主菜单并取消隐藏：模拟 WebKit 将 scrollTop 归零且在 post flush 前冒出一个 scroll=0 事件
    hidden = false
    scrollTop = 0
    visible.value = true
    await wrapper.get('[role="log"]').trigger('scroll')
    await flushPromises()

    expect(wrapper.find('[data-seq="35"]').exists()).toBe(true)
    expect(store.getRoomViewport(roomA)?.mode).toBe('bottom')
    expect(scrollTop).toBe(35 * rowHeight + 260 - 300)
    expect(wrapper.text()).not.toContain('回到最新')
  })

  it('贴底状态下展开/收起 Aa 工具栏或输入区增高（含先 scroll 后 ResizeObserver 竞态）仍保持贴底且不误弹回到最新', async () => {
    const roomA = makeRoom('room-a', '娃哥', 30)
    const store = useConversations()
    store.state = { rooms: [roomA], people: [], calls: [] }
    store.ready = true
    vi.spyOn(store, 'refresh').mockResolvedValue()
    vi.spyOn(api, 'messages').mockResolvedValue(makePage(1, 30))

    const resizeCallbacks: ResizeObserverCallback[] = []
    class MockResizeObserver {
      private cb: ResizeObserverCallback
      constructor(cb: ResizeObserverCallback) {
        this.cb = cb
        resizeCallbacks.push(cb)
      }
      observe() {}
      unobserve() {}
      disconnect() {}
      trigger() {
        this.cb([], this as unknown as ResizeObserver)
      }
    }
    vi.stubGlobal('ResizeObserver', MockResizeObserver)

    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/communication', name: 'communication', component: { template: '<div />' } },
      ],
    })
    await router.push({ name: 'communication' })
    await router.isReady()

    const visible = ref(true)
    wrapper = mount(CommunicationView, {
      attachTo: document.body,
      global: {
        plugins: [router],
        provide: {
          [pageVisibleKey as symbol]: computed(() => visible.value),
        },
      },
    })
    await flushPromises()

    const rowHeight = 60
    const log = wrapper.get<HTMLElement>('[role="log"]').element
    let clientHeight = 500
    let scrollTop = 30 * rowHeight - clientHeight // 1300
    Object.defineProperties(log, {
      scrollHeight: {
        get: () => log.querySelectorAll('article[data-seq]').length * rowHeight,
        configurable: true,
      },
      clientHeight: {
        get: () => clientHeight,
        configurable: true,
      },
      scrollTop: {
        get: () => scrollTop,
        set: (v: number) => {
          const max = Math.max(0, log.querySelectorAll('article[data-seq]').length * rowHeight - clientHeight)
          scrollTop = Math.max(0, Math.min(v, max))
        },
        configurable: true,
      },
    })
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this === log) return new DOMRect(0, 100, 400, clientHeight)
      const seq = Number(this.dataset.seq)
      if (seq > 0) return new DOMRect(0, 100 + (seq - 1) * rowHeight - scrollTop, 360, rowHeight)
      return new DOMRect()
    })

    // 模拟用户曾上翻又手动滚回最底部（历史上 pinnedTop 曾被清空）
    scrollTop = 600
    await wrapper.get('[role="log"]').trigger('scroll')
    expect(wrapper.text()).toContain('回到最新')

    scrollTop = 30 * rowHeight - clientHeight // 1300
    await wrapper.get('[role="log"]').trigger('scroll')
    await new Promise((resolve) => setTimeout(resolve, 180))
    expect(store.getRoomViewport(roomA)?.mode).toBe('bottom')
    expect(wrapper.text()).not.toContain('回到最新')

    // 1. 点击 Aa 展开富文本格式工具栏：.im-stream 高度缩小 140px（500 -> 360），且浏览器先触发 scroll 再触发 ResizeObserver
    const formatBtn = wrapper.get('button[aria-label="文本格式"]')
    await formatBtn.trigger('click')
    clientHeight = 360 // distanceToBottom 骤增为 140 > 72
    await wrapper.get('[role="log"]').trigger('scroll')
    for (const cb of resizeCallbacks) cb([], {} as ResizeObserver)
    await flushPromises()

    expect(scrollTop).toBe(30 * rowHeight - 360)
    expect(wrapper.text()).not.toContain('回到最新')
    expect(store.getRoomViewport(roomA)?.mode).toBe('bottom')

    // 2. 再次点击 Aa 收起工具栏：.im-stream 恢复 500px，浏览器把 scrollTop 回夹到 1300 并触发 scroll
    await formatBtn.trigger('click')
    clientHeight = 500
    scrollTop = 30 * rowHeight - 500
    await wrapper.get('[role="log"]').trigger('scroll')
    for (const cb of resizeCallbacks) cb([], {} as ResizeObserver)
    await flushPromises()

    expect(scrollTop).toBe(30 * rowHeight - 500)
    expect(wrapper.text()).not.toContain('回到最新')
    expect(store.getRoomViewport(roomA)?.mode).toBe('bottom')

    // 3. 收起后再次缩高（如窗口缩放或富文本换行增高，不经按钮点击）：仍先 scroll 后 ResizeObserver，依旧贴底
    clientHeight = 340
    await wrapper.get('[role="log"]').trigger('scroll')
    for (const cb of resizeCallbacks) cb([], {} as ResizeObserver)
    await flushPromises()

    expect(scrollTop).toBe(30 * rowHeight - 340)
    expect(wrapper.text()).not.toContain('回到最新')
    expect(store.getRoomViewport(roomA)?.mode).toBe('bottom')

    // 4. 在未达最末像素但处于贴底阈值内（distanceToBottom = 20 <= 72，非 away）时再次缩高，仍跟随贴底
    clientHeight = 500
    scrollTop = 30 * rowHeight - 500 - 20
    await wrapper.get('[role="log"]').trigger('scroll')
    expect(wrapper.text()).not.toContain('回到最新')

    clientHeight = 350
    await wrapper.get('[role="log"]').trigger('scroll')
    for (const cb of resizeCallbacks) cb([], {} as ResizeObserver)
    await flushPromises()

    expect(scrollTop).toBe(30 * rowHeight - 350)
    expect(wrapper.text()).not.toContain('回到最新')
    expect(store.getRoomViewport(roomA)?.mode).toBe('bottom')
  })

  it('贴底状态下输入多行换行增高（含 textarea height=auto 临时回弹）仍保持贴底不误弹回到最新', async () => {
    const roomA = makeRoom('room-a', '娃哥', 30)
    const store = useConversations()
    store.state = { rooms: [roomA], people: [], calls: [] }
    store.ready = true
    vi.spyOn(store, 'refresh').mockResolvedValue()
    vi.spyOn(api, 'messages').mockResolvedValue(makePage(1, 30))

    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/communication', name: 'communication', component: { template: '<div />' } },
      ],
    })
    await router.push({ name: 'communication' })
    await router.isReady()

    wrapper = mount(CommunicationView, {
      attachTo: document.body,
      global: { plugins: [router] },
    })
    await flushPromises()

    const rowHeight = 60
    const log = wrapper.get<HTMLElement>('[role="log"]').element
    let clientHeight = 500
    let scrollTop = 30 * rowHeight - clientHeight
    Object.defineProperties(log, {
      scrollHeight: {
        get: () => log.querySelectorAll('article[data-seq]').length * rowHeight,
        configurable: true,
      },
      clientHeight: {
        get: () => clientHeight,
        configurable: true,
      },
      scrollTop: {
        get: () => scrollTop,
        set: (v: number) => {
          const max = Math.max(0, log.querySelectorAll('article[data-seq]').length * rowHeight - clientHeight)
          scrollTop = Math.max(0, Math.min(v, max))
        },
        configurable: true,
      },
    })
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this === log) return new DOMRect(0, 100, 400, clientHeight)
      const seq = Number(this.dataset.seq)
      if (seq > 0) return new DOMRect(0, 100 + (seq - 1) * rowHeight - scrollTop, 360, rowHeight)
      return new DOMRect()
    })

    // 先在贴底态确认 bottom
    await wrapper.get('[role="log"]').trigger('scroll')
    await new Promise((resolve) => setTimeout(resolve, 180))
    expect(store.getRoomViewport(roomA)?.mode).toBe('bottom')

    // 模拟多行输入触发 syncEditorSize：height='auto' 读取 scrollHeight 时 .im-stream 临时缩高并产生 scrollTop 夹紧与缩高竞态
    const textarea = wrapper.get<HTMLTextAreaElement>('textarea[aria-label="发送消息"]')
    Object.defineProperty(textarea.element, 'scrollHeight', {
      get: () => {
        clientHeight = 360
        return 144
      },
      configurable: true,
    })
    await textarea.setValue('第一行\n第二行\n第三行\n第四行\n第五行')
    await flushPromises()
    await wrapper.get('[role="log"]').trigger('scroll')

    expect(scrollTop).toBe(30 * rowHeight - 360)
    expect(wrapper.text()).not.toContain('回到最新')
    expect(store.getRoomViewport(roomA)?.mode).toBe('bottom')
  })

  it('非贴底（手滚上翻看历史）状态下展开 Aa 工具栏或输入区增高，不被强行拉回底部', async () => {
    const roomA = makeRoom('room-a', '娃哥', 30)
    const store = useConversations()
    store.state = { rooms: [roomA], people: [], calls: [] }
    store.ready = true
    vi.spyOn(store, 'refresh').mockResolvedValue()
    vi.spyOn(api, 'messages').mockResolvedValue(makePage(1, 30))

    const resizeCallbacks: ResizeObserverCallback[] = []
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(cb: ResizeObserverCallback) {
          resizeCallbacks.push(cb)
        }
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    )

    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/communication', name: 'communication', component: { template: '<div />' } },
      ],
    })
    await router.push({ name: 'communication' })
    await router.isReady()

    wrapper = mount(CommunicationView, {
      attachTo: document.body,
      global: { plugins: [router] },
    })
    await flushPromises()

    const rowHeight = 60
    const log = wrapper.get<HTMLElement>('[role="log"]').element
    let clientHeight = 500
    let scrollTop = 30 * rowHeight - clientHeight
    Object.defineProperties(log, {
      scrollHeight: {
        get: () => log.querySelectorAll('article[data-seq]').length * rowHeight,
        configurable: true,
      },
      clientHeight: {
        get: () => clientHeight,
        configurable: true,
      },
      scrollTop: {
        get: () => scrollTop,
        set: (v: number) => {
          const max = Math.max(0, log.querySelectorAll('article[data-seq]').length * rowHeight - clientHeight)
          scrollTop = Math.max(0, Math.min(v, max))
        },
        configurable: true,
      },
    })
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this === log) return new DOMRect(0, 100, 400, clientHeight)
      const seq = Number(this.dataset.seq)
      if (seq > 0) return new DOMRect(0, 100 + (seq - 1) * rowHeight - scrollTop, 360, rowHeight)
      return new DOMRect()
    })

    // 用户手滚上翻查看历史消息（seq=8，scrollTop = 420）
    await wrapper.get('[role="log"]').trigger('wheel')
    scrollTop = 7 * rowHeight
    await wrapper.get('[role="log"]').trigger('scroll')
    await new Promise((resolve) => setTimeout(resolve, 180))
    expect(store.getRoomViewport(roomA)?.mode).toBe('anchor')
    expect(wrapper.text()).toContain('回到最新')

    // 展开 Aa 工具栏导致 .im-stream 缩高，绝不能把用户拉回底部
    await wrapper.get('button[aria-label="文本格式"]').trigger('click')
    clientHeight = 360
    await wrapper.get('[role="log"]').trigger('scroll')
    for (const cb of resizeCallbacks) cb([], {} as ResizeObserver)
    await flushPromises()

    expect(scrollTop).toBe(7 * rowHeight)
    expect(store.getRoomViewport(roomA)?.mode).toBe('anchor')
    expect(wrapper.text()).toContain('回到最新')
  })

  it('处于旧历史分页（hasNewer = true）时展开 Aa 工具栏不强拉到底部', async () => {
    const longRoom = makeRoom('room-long', '娃哥', 180)
    const store = useConversations()
    store.state = { rooms: [longRoom], people: [], calls: [] }
    store.ready = true
    store.saveRoomViewport(longRoom, {
      mode: 'anchor',
      seq: 25,
      offsetTop: 0,
      scrollTop: 24 * 60,
      pageEnd: 60,
      snapshot: { page: makePage(1, 60), hasOlder: false, pageEnd: 60 },
    })
    vi.spyOn(store, 'refresh').mockResolvedValue()
    vi.spyOn(api, 'messages').mockImplementation(async (_id, before) => {
      if (before && before <= 61) return makePage(1, 60)
      return makePage(121, 180)
    })

    const resizeCallbacks: ResizeObserverCallback[] = []
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(cb: ResizeObserverCallback) {
          resizeCallbacks.push(cb)
        }
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    )

    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/communication', name: 'communication', component: { template: '<div />' } },
      ],
    })
    await router.push({ name: 'communication' })
    await router.isReady()

    wrapper = mount(CommunicationView, {
      attachTo: document.body,
      global: { plugins: [router] },
    })
    await flushPromises()

    const rowHeight = 60
    const log = wrapper.get<HTMLElement>('[role="log"]').element
    let clientHeight = 500
    let scrollTop = 24 * rowHeight
    Object.defineProperties(log, {
      scrollHeight: {
        get: () => log.querySelectorAll('article[data-seq]').length * rowHeight,
        configurable: true,
      },
      clientHeight: {
        get: () => clientHeight,
        configurable: true,
      },
      scrollTop: {
        get: () => scrollTop,
        set: (v: number) => {
          const max = Math.max(0, log.querySelectorAll('article[data-seq]').length * rowHeight - clientHeight)
          scrollTop = Math.max(0, Math.min(v, max))
        },
        configurable: true,
      },
    })
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this === log) return new DOMRect(0, 100, 400, clientHeight)
      const seq = Number(this.dataset.seq)
      if (seq > 0) return new DOMRect(0, 100 + (seq - 1) * rowHeight - scrollTop, 360, rowHeight)
      return new DOMRect()
    })

    // 先完成初始 anchor 恢复，再将用户滚到旧分页末尾（seq=60，但 hasNewer 仍为 true）
    for (const cb of resizeCallbacks) cb([], {} as ResizeObserver)
    await flushPromises()
    await wrapper.get('[role="log"]').trigger('wheel')
    scrollTop = 60 * rowHeight - clientHeight // 3100
    await wrapper.get('[role="log"]').trigger('scroll')
    const scrollTopBefore = scrollTop

    // 在旧历史分页展开 Aa 工具栏导致 .im-stream 高度缩小：不得强拉到底部，也不得退出历史分页
    await wrapper.get('button[aria-label="文本格式"]').trigger('click')
    clientHeight = 360
    await wrapper.get('[role="log"]').trigger('scroll')
    for (const cb of resizeCallbacks) cb([], {} as ResizeObserver)
    await flushPromises()

    expect(scrollTop).toBe(scrollTopBefore)
    expect(wrapper.find('[data-seq="60"]').exists()).toBe(true)
    expect(wrapper.find('[data-seq="180"]').exists()).toBe(false)
  })
})
