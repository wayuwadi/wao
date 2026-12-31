import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { nextTick } from 'vue'
import { createMemoryHistory, createRouter } from 'vue-router'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import RoomThread from '@/components/chat/RoomThread.vue'
import ChatImage from '@/components/chat/ChatImage.vue'
import ChatAvatarImage from '@/components/chat/ChatAvatarImage.vue'
import { useConversations } from '@/stores/conversations'
import { useSessionStore } from '@/stores/session'
import type { AuthSession } from '@/api/auth'
import * as api from '@/api/conversations'

function makeRoom(id = 'room-mobile', lastSeq = 80): api.Room {
  return {
    id,
    title: '移动端滚动测试群',
    direct: false,
    ownerId: 'other',
    joinedSeq: 0,
    readSeq: lastSeq,
    lastSeq,
    updatedAt: '2026-12-31T10:00:00',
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
      createdAt: '2026-12-31T10:00:00',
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

class MockVisualViewport extends EventTarget {
  width = 390
  height = 844
  scale = 1
  offsetTop = 0
  offsetLeft = 0
  pageTop = 0
  pageLeft = 0
}

describe('Mobile Web 聊天框上下滑动防弹跳丝滑体验', () => {
  let wrapper: VueWrapper | undefined
  let resizeCallbacks: ResizeObserverCallback[] = []
  let disconnectSpy: ReturnType<typeof vi.fn<() => void>>
  let mockViewport: MockVisualViewport

  beforeEach(() => {
    setActivePinia(createPinia())
    localStorage.clear()
    sessionStorage.clear()
    api.clearConversationEtags()
    useSessionStore().account = {
      accountId: 'acc-mobile',
      member: { id: 'me', name: '娃弟' },
    } as AuthSession

    resizeCallbacks = []
    disconnectSpy = vi.fn()
    vi.stubGlobal(
      'ResizeObserver',
      class {
        private cb: ResizeObserverCallback
        constructor(cb: ResizeObserverCallback) {
          this.cb = cb
          resizeCallbacks.push(cb)
        }
        observe() {}
        unobserve() {}
        disconnect() {
          disconnectSpy()
        }
      },
    )

    mockViewport = new MockVisualViewport()
    vi.stubGlobal('visualViewport', mockViewport)
    vi.spyOn(Element.prototype, 'getClientRects').mockReturnValue([
      { width: 390, height: 640 },
    ] as unknown as DOMRectList)
    Element.prototype.scrollIntoView = vi.fn()
    vi.spyOn(document, 'hasFocus').mockReturnValue(true)
    vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
    vi.stubGlobal(
      'matchMedia',
      vi.fn().mockReturnValue({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() }),
    )
  })

  afterEach(() => {
    wrapper?.unmount()
    wrapper = undefined
    document.body.replaceChildren()
    vi.useRealTimers()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  async function mountThread(room: api.Room, pageData: api.Page) {
    const store = useConversations()
    store.state = { rooms: [room], people: [], calls: [] }
    store.ready = true
    vi.spyOn(api, 'messages').mockResolvedValue(pageData)

    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/communication', name: 'communication', component: { template: '<div />' } },
        { path: '/todo', name: 'todo', component: { template: '<div />' } },
      ],
    })
    await router.push({ name: 'communication' })
    await router.isReady()

    wrapper = mount(RoomThread, {
      attachTo: document.body,
      props: {
        room,
        people: [
          { roomId: room.id, memberId: 'me', name: '娃弟', joinedSeq: 0, readSeq: room.lastSeq, avatarVersion: 0 },
          { roomId: room.id, memberId: 'other', name: '对方', joinedSeq: 0, readSeq: room.lastSeq, avatarVersion: 0 },
        ],
        title: room.title,
        contacts: [],
        visible: true,
      },
      global: {
        plugins: [router],
      },
    })
    await flushPromises()
    return { wrapper, store }
  }

  function bindScrollGeometry(log: HTMLElement, rowHeight = 60, initialClientHeight = 360) {
    const state = {
      scrollTop: 0,
      clientHeight: initialClientHeight,
      extraHeight: 0,
      scrollTopWrites: 0,
    }
    const getScrollHeight = () => log.querySelectorAll('article[data-seq]').length * rowHeight + state.extraHeight
    Object.defineProperties(log, {
      scrollHeight: {
        get: getScrollHeight,
        configurable: true,
      },
      clientHeight: {
        get: () => state.clientHeight,
        configurable: true,
      },
      scrollTop: {
        get: () => state.scrollTop,
        set: (v: number) => {
          state.scrollTopWrites++
          const max = Math.max(0, getScrollHeight() - state.clientHeight)
          state.scrollTop = Math.max(0, Math.min(v, max))
        },
        configurable: true,
      },
    })
    return state
  }

  it('触摸拖动与松手惯性滑行期内，ResizeObserver、图片加载与 visualViewport 不得抢占 scrollTop', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-31T10:00:00Z'))
    const rafQueue: FrameRequestCallback[] = []
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      rafQueue.push(cb)
      return rafQueue.length
    })
    vi.stubGlobal('cancelAnimationFrame', vi.fn())

    const room = makeRoom('room-touch', 40)
    await mountThread(room, makePage(1, 40))

    const logWrapper = wrapper!.get<HTMLElement>('[role="log"]')
    const log = logWrapper.element
    const geo = bindScrollGeometry(log, 60, 360)

    // 先贴底建立 pinned 状态（scrollHeight = 2400, clientHeight = 360, maxScroll = 2040）
    geo.scrollTop = 2040
    await logWrapper.trigger('scroll')

    // 1. 手指按住并向上滑动（手指 clientY 增大），scrollTop 仅离开底部 40px（仍在 72px 阈值内）
    await logWrapper.trigger('touchstart', { touches: [{ clientY: 500 }] })
    await logWrapper.trigger('touchmove', { touches: [{ clientY: 540 }] })
    geo.scrollTop = 2000
    await logWrapper.trigger('scroll')
    const writesAfterUserMove = geo.scrollTopWrites

    // 模拟移动浏览器地址栏/键盘引发高度变化 + ResizeObserver + visualViewport + 图片解码
    geo.clientHeight = 320
    geo.extraHeight = 80
    for (const cb of resizeCallbacks) cb([], {} as ResizeObserver)
    mockViewport.height = 560
    mockViewport.dispatchEvent(new Event('resize'))
    const fakeImg = document.createElement('img')
    log.appendChild(fakeImg)
    fakeImg.dispatchEvent(new Event('load'))
    while (rafQueue.length) rafQueue.shift()!(16)
    await flushPromises()

    // 手指按住期间绝对禁止回弹到底部
    expect(geo.scrollTop).toBe(2000)
    expect(geo.scrollTopWrites).toBe(writesAfterUserMove)

    // 2. 松手进入惯性滑行保护窗口（380ms 内）
    await logWrapper.trigger('touchend')
    vi.advanceTimersByTime(150)
    geo.scrollTop = 1980
    await logWrapper.trigger('scroll')
    const writesDuringCoast = geo.scrollTopWrites

    for (const cb of resizeCallbacks) cb([], {} as ResizeObserver)
    mockViewport.height = 520
    mockViewport.dispatchEvent(new Event('resize'))
    while (rafQueue.length) rafQueue.shift()!(16)
    await flushPromises()

    expect(geo.scrollTop).toBe(1980)
    expect(geo.scrollTopWrites).toBe(writesDuringCoast)

    // 3. 惯性滑行持续上滑可延续保护，且不会触发自动弹底
    vi.advanceTimersByTime(180)
    geo.scrollTop = 1940
    await logWrapper.trigger('scroll')
    const writesAfterExtend = geo.scrollTopWrites
    for (const cb of resizeCallbacks) cb([], {} as ResizeObserver)
    while (rafQueue.length) rafQueue.shift()!(16)
    await flushPromises()
    expect(geo.scrollTop).toBe(1940)
    expect(geo.scrollTopWrites).toBe(writesAfterExtend)

    // 4. 离开保护窗口后且用户处于底部附近时，正常恢复跟随贴底
    vi.advanceTimersByTime(450)
    geo.scrollTop = 2158 // distanceToBottom = (2400 + 80) - 2158 - 320 = 2
    await logWrapper.trigger('scroll')
    geo.extraHeight = 140
    for (const cb of resizeCallbacks) cb([], {} as ResizeObserver)
    while (rafQueue.length) rafQueue.shift()!(16)
    await flushPromises()
    expect(geo.scrollTop).toBe(2400 + 140 - 320)
  })

  it('历史消息 prepend 单帧精确补偿 scrollHeight 增量，不弹顶也不弹底', async () => {
    const room = makeRoom('room-history', 120)
    // 初始加载 61..120（满页 60 条 -> hasOlder = true）
    await mountThread(room, makePage(61, 120))

    const logWrapper = wrapper!.get<HTMLElement>('[role="log"]')
    const log = logWrapper.element
    const geo = bindScrollGeometry(log, 60, 360)

    // 用户上滑到顶部附近（scrollTop = 30，阅读 seq=61）
    geo.scrollTop = 30
    await logWrapper.trigger('scroll')
    await nextTick()

    // 点击「查看更早消息」返回 1..60（新增 60 条 * 60px = 3600px）
    vi.mocked(api.messages).mockResolvedValueOnce(makePage(1, 60))
    const moreBtn = wrapper!.get('button.im-more')
    await moreBtn.trigger('click')
    await flushPromises()

    // scrollTop 必须精确补偿 +3600px（30 + 3600 = 3630），既不归零也不跳到底部（120*60 - 360 = 6840）
    expect(log.querySelectorAll('article[data-seq]').length).toBe(120)
    expect(geo.scrollTop).toBe(3630)
    expect(wrapper!.text()).toContain('回到最新')
  })

  it('软键盘 visualViewport 连续 resize 在单帧内 rAF 合并，双指缩放不触发跳底，卸载彻底清理监听', async () => {
    const rafCallbacks = new Map<number, FrameRequestCallback>()
    let nextRafId = 1
    const rafSpy = vi.fn((cb: FrameRequestCallback) => {
      const id = nextRafId++
      rafCallbacks.set(id, cb)
      return id
    })
    const cancelRafSpy = vi.fn((id: number) => {
      rafCallbacks.delete(id)
    })
    vi.stubGlobal('requestAnimationFrame', rafSpy)
    vi.stubGlobal('cancelAnimationFrame', cancelRafSpy)
    const addVpSpy = vi.spyOn(mockViewport, 'addEventListener')
    const removeVpSpy = vi.spyOn(mockViewport, 'removeEventListener')

    const room = makeRoom('room-kb', 30)
    await mountThread(room, makePage(1, 30))

    const logWrapper = wrapper!.get<HTMLElement>('[role="log"]')
    const log = logWrapper.element
    const geo = bindScrollGeometry(log, 60, 400)
    geo.scrollTop = 30 * 60 - 400
    await logWrapper.trigger('scroll')

    // 清空挂载阶段 rAF
    for (const [id, cb] of [...rafCallbacks.entries()]) {
      rafCallbacks.delete(id)
      cb(16)
    }
    rafSpy.mockClear()
    const writesBeforeKb = geo.scrollTopWrites

    // 同一帧内软键盘动画连续触发 4 次 visualViewport resize
    geo.clientHeight = 260
    mockViewport.height = 520
    mockViewport.dispatchEvent(new Event('resize'))
    mockViewport.height = 480
    mockViewport.dispatchEvent(new Event('resize'))
    mockViewport.height = 440
    mockViewport.dispatchEvent(new Event('resize'))
    mockViewport.height = 400
    mockViewport.dispatchEvent(new Event('resize'))

    // 合并后 rAF 回调不超过 2 个（editorSize + followLatest 各最多 1 个），绝不按 4 次成倍堆积
    expect(rafSpy.mock.calls.length).toBeLessThanOrEqual(2)
    for (const [id, cb] of [...rafCallbacks.entries()]) {
      rafCallbacks.delete(id)
      cb(32)
    }
    await flushPromises()
    expect(geo.scrollTop).toBe(30 * 60 - 260)
    expect(geo.scrollTopWrites - writesBeforeKb).toBe(1)

    // 双指缩放（scale > 1.01）不得触发底部滚动
    rafSpy.mockClear()
    mockViewport.scale = 1.5
    mockViewport.dispatchEvent(new Event('resize'))
    expect(rafSpy).not.toHaveBeenCalled()

    // 再次排队一个 rAF 后立即卸载，验证卸载清理 visualViewport 监听、ResizeObserver 与未执行 rAF
    mockViewport.scale = 1
    geo.clientHeight = 300
    mockViewport.dispatchEvent(new Event('resize'))
    expect(addVpSpy).toHaveBeenCalledWith('resize', expect.any(Function))
    wrapper!.unmount()
    wrapper = undefined

    expect(removeVpSpy).toHaveBeenCalledWith('resize', expect.any(Function))
    expect(disconnectSpy).toHaveBeenCalled()
    expect(cancelRafSpy).toHaveBeenCalled()
  })

  it('ChatImage 异步解码占位稳态、已缓存图立即可见，ChatAvatarImage 与 CSS 守卫齐备', async () => {
    const imgWrapper = mount(ChatImage, {
      props: { source: 'https://example.com/photo.png', name: 'photo.png' },
    })
    const btn = imgWrapper.get('button.im-image-open')
    const img = btn.get('img')
    expect(btn.classes()).toContain('is-loading')
    expect(img.attributes('decoding')).toBe('async')
    expect(img.attributes('loading')).toBeUndefined()

    await img.trigger('load')
    await nextTick()
    expect(btn.classes()).not.toContain('is-loading')
    expect(imgWrapper.emitted('load')).toHaveLength(1)
    imgWrapper.unmount()

    const avatarWrapper = mount(ChatAvatarImage, {
      props: { src: 'https://example.com/avatar.png', alt: '头像' },
    })
    const avatarImg = avatarWrapper.get('img')
    expect(avatarImg.attributes('width')).toBe('35')
    expect(avatarImg.attributes('height')).toBe('35')
    expect(avatarImg.attributes('loading')).toBe('lazy')
    expect(avatarImg.attributes('decoding')).toBe('async')
    avatarWrapper.unmount()

    const commCss = readFileSync(resolve(__dirname, '../styles/communication.css'), 'utf8')
    expect(commCss).toContain('overscroll-behavior-y: contain;')
    expect(commCss).toContain('overflow-anchor: none;')
    expect(commCss).toContain('contain: layout style;')
    expect(commCss).toContain('aspect-ratio: 4 / 3;')
    expect(commCss).toContain('aspect-ratio: 1 / 1;')
  })
})
