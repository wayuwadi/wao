import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { computed, defineComponent, h, isReactive, nextTick, watch } from 'vue'
import RoomThread from '@/components/chat/RoomThread.vue'
import ChatMessageStream from '@/components/chat/ChatMessageStream.vue'
import ChatRichEditor from '@/components/chat/ChatRichEditor.vue'
import MessageReadReceipt from '@/components/chat/MessageReadReceipt.vue'
import CommunicationView from '@/views/CommunicationView.vue'
import * as api from '@/api/conversations'
import * as segmentsUtil from '@/utils/chatMessageSegments'
import { roomReadTarget, useConversations } from '@/stores/conversations'
import { useSessionStore } from '@/stores/session'
import { createChatMessageTimeFormatter, localDayBoundsForIso } from '@/utils/chatMessageTime'
import { syncCurrentDay } from '@/composables/now'
import type { AuthSession } from '@/api/auth'

function makeRoom(overrides: Partial<api.Room> = {}): api.Room {
  return {
    id: 'room-perf',
    direct: false,
    title: '性能优化回归群',
    ownerId: 'wg',
    lastSeq: 20,
    updatedAt: '2026-12-30T16:00:00+08:00',
    joinedSeq: 0,
    readSeq: 20,
    pinned: false,
    muted: false,
    preview: '最新消息',
    unread: 0,
    ...overrides,
  }
}

function makePeople(roomId = 'room-perf'): api.Participant[] {
  return [
    { roomId, memberId: 'wg', name: '娃哥', joinedSeq: 0, readSeq: 20, groupAdmin: true },
    { roomId, memberId: 'wd', name: '娃弟', joinedSeq: 0, readSeq: 18, groupAdmin: false },
    { roomId, memberId: 'xm', name: '小明', joinedSeq: 0, readSeq: 10, groupAdmin: false },
  ]
}

function makeMessage(seq: number, overrides: Partial<api.Message> = {}): api.Message {
  return {
    seq,
    senderId: seq % 2 === 0 ? 'wg' : 'wd',
    author: seq % 2 === 0 ? '娃哥' : '娃弟',
    body: `第 ${seq} 条聊天消息正文`,
    createdAt: `2026-12-30T10:${String(seq % 60).padStart(2, '0')}:00`,
    revision: 0,
    recalled: false,
    replySeq: null,
    quote: null,
    fileName: null,
    mediaType: null,
    ...overrides,
  }
}

function makePage(lo: number, hi: number): api.Page {
  return {
    messages: Array.from({ length: hi - lo + 1 }, (_, i) => makeMessage(lo + i)),
    reactions: [],
    attachments: [],
    conversions: [],
    aiAsks: [],
  }
}

function setupBrowserEnv() {
  vi.spyOn(Element.prototype, 'getClientRects').mockReturnValue([
    { width: 800, height: 600 },
  ] as unknown as DOMRectList)
  vi.stubGlobal(
    'matchMedia',
    vi.fn().mockReturnValue({
      matches: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }),
  )
  vi.spyOn(document, 'hasFocus').mockReturnValue(true)
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
  Element.prototype.scrollIntoView = vi.fn()
  if (!Range.prototype.getClientRects) {
    Object.defineProperty(Range.prototype, 'getClientRects', { configurable: true, value: () => [] })
  }
  if (!Range.prototype.getBoundingClientRect) {
    Object.defineProperty(Range.prototype, 'getBoundingClientRect', {
      configurable: true,
      value: () => new DOMRect(),
    })
  }
}

async function createChatRouter() {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/', name: 'home', component: { template: '<div />' } },
      { path: '/communication', name: 'communication', component: { template: '<div />' } },
    ],
  })
  await router.push('/communication')
  await router.isReady()
  return router
}

describe('WAO 聊天打字性能 6 项根因修复回归套件', () => {
  let wrapper: VueWrapper | undefined

  beforeEach(() => {
    localStorage.clear()
    sessionStorage.clear()
    setActivePinia(createPinia())
    const session = useSessionStore()
    session.account = {
      accountId: 'acc-perf',
      member: { id: 'wg', name: '娃哥', initial: '娃', color: '#4358d6', role: 'OWNER' },
      identities: [],
      createdAt: '2026-01-01T00:00:00Z',
    } as AuthSession
    setupBrowserEnv()
    vi.spyOn(api, 'groupBots').mockResolvedValue([])
    vi.spyOn(api, 'fetchConversions').mockResolvedValue([])
    vi.spyOn(api, 'read').mockResolvedValue()
    vi.spyOn(api, 'sendTyping').mockResolvedValue({ roomId: 'room-perf', typing: true, expiresAt: Date.now() + 6000 })
  })

  afterEach(() => {
    wrapper?.unmount()
    wrapper = undefined
    document.body.innerHTML = ''
    vi.useRealTimers()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('P0-1: 打字（draft / richBody / subject）与同行 pointermove 零触发 ChatMessageStream 消息行重渲染，persist 300ms 防抖且关键节点同步刷盘', async () => {
    vi.useFakeTimers()
    const router = await createChatRouter()
    const room = makeRoom({ lastSeq: 20, readSeq: 20 })
    const people = makePeople(room.id)
    vi.spyOn(api, 'messages').mockResolvedValue(makePage(1, 20))
    const sendSpy = vi.spyOn(api, 'send').mockResolvedValue(21)
    const setItemSpy = vi.spyOn(Storage.prototype, 'setItem')
    const uuidSpy = vi.spyOn(crypto, 'randomUUID')

    let streamUpdateCount = 0
    wrapper = mount(RoomThread, {
      attachTo: document.body,
      props: { room, title: room.title, people, contacts: [], visible: true },
      global: {
        plugins: [router],
      },
    })
    await flushPromises()

    expect(wrapper.findAll('article.im-message')).toHaveLength(20)
    const streamInst = wrapper.getComponent(ChatMessageStream).vm.$ as unknown as {
      u: Array<() => void> | null
    }
    ;(streamInst.u ??= []).push(() => {
      streamUpdateCount++
    })
    streamUpdateCount = 0
    setItemSpy.mockClear()
    uuidSpy.mockClear()

    // 1. 连续纯文本打字 10 次：0 次触发 ChatMessageStream 重渲染，0 次同步 sessionStorage.setItem，0 次同步 randomUUID
    const textarea = wrapper.get<HTMLTextAreaElement>('textarea[aria-label="发送消息"]')
    const draftKeyPrefix = 'wao.im.draft.'
    for (let i = 1; i <= 10; i++) {
      await textarea.setValue(`正在连续快速输入第${i}个字`)
    }
    await nextTick()
    expect(streamUpdateCount).toBe(0)
    const draftWritesBeforeDebounce = setItemSpy.mock.calls.filter(([k]) => String(k).startsWith(draftKeyPrefix))
    expect(draftWritesBeforeDebounce).toHaveLength(0)
    expect(uuidSpy).toHaveBeenCalledTimes(0)

    // 推进 300ms 防抖窗口 -> 仅合并写入 1 次草稿并生成 1 个 nonce
    await vi.advanceTimersByTimeAsync(320)
    const draftWritesAfterDebounce = setItemSpy.mock.calls.filter(([k]) => String(k).startsWith(draftKeyPrefix))
    expect(draftWritesAfterDebounce).toHaveLength(1)
    expect(uuidSpy).toHaveBeenCalledTimes(1)

    // 2. 在同一行高频 pointermove：通过 rAF 更新 CSS 自定义属性，不触发 ChatMessageStream 重渲染
    const row1 = wrapper.get('article[data-seq="1"]')
    const row1El = row1.element as HTMLElement
    vi.spyOn(row1El, 'getBoundingClientRect').mockReturnValue(new DOMRect(100, 120, 800, 64))
    row1El.dispatchEvent(new MouseEvent('pointerenter', { bubbles: false, clientX: 200 }))
    await flushPromises()
    streamUpdateCount = 0
    for (let x = 220; x <= 600; x += 20) {
      row1El.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: x }))
    }
    await vi.advanceTimersByTimeAsync(32)
    await flushPromises()
    expect(streamUpdateCount).toBe(0)
    expect(row1El.style.getPropertyValue('--im-hover-left')).toMatch(/^\d+px$/)

    // 3. 快速继续输入后未满 300ms 立即触发 beforeunload -> 同步 flush 保证 0 草稿丢失
    setItemSpy.mockClear()
    await textarea.setValue('离开前最后一刻的草稿')
    window.dispatchEvent(new Event('beforeunload'))
    const draftWritesOnUnload = setItemSpy.mock.calls.filter(([k]) => String(k).startsWith(draftKeyPrefix))
    expect(draftWritesOnUnload).toHaveLength(1)
    expect(JSON.parse(sessionStorage.getItem(String(draftWritesOnUnload[0]![0])) || '{}').body).toBe(
      '离开前最后一刻的草稿',
    )

    // 4. 切换富文本模式并修改标题与真实富文本正文（subject / richBody）均 0 次触发 ChatMessageStream 重渲染
    await wrapper.get('button[aria-label="展开编辑器"]').trigger('click')
    await flushPromises()
    streamUpdateCount = 0
    const subjectInput = wrapper.get<HTMLInputElement>('input[aria-label="消息标题"]')
    await subjectInput.setValue('富文本标题')
    await nextTick()
    expect(streamUpdateCount).toBe(0)
    const richComp = wrapper.getComponent(ChatRichEditor)
    richComp.vm.$emit('change', '富文本正文内容', '<p><strong>富文本正文内容</strong></p>')
    await vi.advanceTimersByTimeAsync(32)
    await nextTick()
    expect(streamUpdateCount).toBe(0)

    // 5. 发送消息时同步携带有效 nonce 且同步清理 sessionStorage 草稿，且 300ms 后不再触发多余的空态 removeItem（P2-3）
    const removeItemSpy = vi.spyOn(Storage.prototype, 'removeItem')
    removeItemSpy.mockClear()
    await wrapper.get('button[aria-label="发送"]').trigger('click')
    await flushPromises()
    expect(sendSpy).toHaveBeenCalledTimes(1)
    expect(sendSpy.mock.calls[0]![1].nonce).toBeTruthy()
    expect(sessionStorage.getItem(String(draftWritesOnUnload[0]![0]))).toBeNull()
    const removeCountAfterSend = removeItemSpy.mock.calls.filter(([k]) => String(k).startsWith(draftKeyPrefix)).length
    expect(removeCountAfterSend).toBe(1)
    await vi.advanceTimersByTimeAsync(400)
    const removeCountAfterDebounce = removeItemSpy.mock.calls.filter(([k]) => String(k).startsWith(draftKeyPrefix)).length
    expect(removeCountAfterDebounce).toBe(1)
  })

  it('BlindReview P1-1: 多行文本删回单行及多行/折行消息发送后，输入框正确缩回单行高度不卡死', async () => {
    const router = await createChatRouter()
    const room = makeRoom({ lastSeq: 5, readSeq: 5 })
    vi.spyOn(api, 'messages').mockResolvedValue(makePage(1, 5))
    vi.spyOn(api, 'send').mockResolvedValue(6)

    wrapper = mount(RoomThread, {
      attachTo: document.body,
      props: { room, title: room.title, people: makePeople(room.id), contacts: [], visible: true },
      global: { plugins: [router] },
    })
    await flushPromises()

    const textarea = wrapper.get<HTMLTextAreaElement>('textarea[aria-label="发送消息"]')
    const el = textarea.element
    // 模拟真实浏览器 textarea 行为：el.style.height = 'auto' 时 scrollHeight 反映真实内容高度；否则 >= 当前固定盒高
    let intrinsicHeight = 24
    Object.defineProperty(el, 'scrollHeight', {
      configurable: true,
      get() {
        const explicit = el.style.height && el.style.height !== 'auto' ? Number.parseInt(el.style.height, 10) : 0
        return Math.max(intrinsicHeight, explicit)
      },
    })

    // 路径 A1：输入 4 行多行文本 -> 增高至 96px，随后删回单行 "a" -> 必须触发 height='auto' 并缩回 24px
    intrinsicHeight = 96
    await textarea.setValue('a\nb\nc\nd')
    await flushPromises()
    expect(el.style.height).toBe('96px')

    intrinsicHeight = 24
    await textarea.setValue('a')
    await new Promise((r) => requestAnimationFrame(r))
    await flushPromises()
    expect(el.style.height).toBe('24px')

    // 路径 A2：再次输入 4 行多行文本 -> 96px，随后全选清空回空态（composeMultiline true->false） -> 同步缩回 24px
    intrinsicHeight = 96
    await textarea.setValue('1\n2\n3\n4')
    await new Promise((r) => requestAnimationFrame(r))
    await flushPromises()
    expect(el.style.height).toBe('96px')

    intrinsicHeight = 24
    await textarea.setValue('')
    await flushPromises()
    expect(el.style.height).toBe('24px')

    // 路径 B：单行长文本触发自动折行（multilineWrapped=true, 96px），点击发送后 -> 必须缩回 24px
    intrinsicHeight = 96
    await textarea.setValue('这是一段非常长的会自动折行到多行的单行纯文本消息内容')
    await new Promise((r) => requestAnimationFrame(r))
    await flushPromises()
    expect(el.style.height).toBe('96px')

    intrinsicHeight = 24
    await wrapper.get('button[aria-label="发送"]').trigger('click')
    await flushPromises()
    expect(el.style.height).toBe('24px')
  })

  it('P0-2a: N 条消息常驻时 MessageHoverToolbar 懒挂载实例数 <= 1，且悬停/聚焦/表情面板正常挂载与卸载', async () => {
    const router = await createChatRouter()
    const room = makeRoom({ lastSeq: 30, readSeq: 30 })
    const people = makePeople(room.id)
    vi.spyOn(api, 'messages').mockResolvedValue(makePage(1, 30))

    wrapper = mount(RoomThread, {
      attachTo: document.body,
      props: { room, title: room.title, people, contacts: [], visible: true },
      global: { plugins: [router] },
    })
    await flushPromises()

    expect(wrapper.findAll('article.im-message')).toHaveLength(30)
    // 空闲态 0 个实例
    expect(wrapper.findAll('.im-hover-tools')).toHaveLength(0)

    // 鼠标悬停第 5 条 -> 仅 1 个实例
    const row5 = wrapper.get('article[data-seq="5"]')
    await row5.trigger('pointerenter')
    await flushPromises()
    expect(wrapper.findAll('.im-hover-tools')).toHaveLength(1)
    expect(row5.find('.im-hover-tools').exists()).toBe(true)

    // 切到第 12 条 -> 仍仅有 1 个实例
    const row12 = wrapper.get('article[data-seq="12"]')
    await row12.trigger('pointerenter')
    await flushPromises()
    expect(wrapper.findAll('.im-hover-tools')).toHaveLength(1)
    expect(row5.find('.im-hover-tools').exists()).toBe(false)
    expect(row12.find('.im-hover-tools').exists()).toBe(true)

    // 移出后卸载回 0
    await row12.trigger('pointerleave')
    await flushPromises()
    expect(wrapper.findAll('.im-hover-tools')).toHaveLength(0)

    // 键盘 focusin 聚焦第 8 条 -> 正常懒挂载 1 个实例；鼠标移出（pointerleave）不误卸载聚焦态工具栏且 R 快捷键仍生效
    const row8 = wrapper.get('article[data-seq="8"]')
    const row8El = row8.element as HTMLElement
    vi.spyOn(row8El, 'getBoundingClientRect').mockReturnValue(new DOMRect(100, 120, 800, 64))
    await row8.trigger('focusin')
    await flushPromises()
    expect(wrapper.findAll('.im-hover-tools')).toHaveLength(1)
    expect(row8.find('.im-hover-tools').exists()).toBe(true)

    await row8.trigger('pointerleave')
    await flushPromises()
    expect(row8.find('.im-hover-tools').exists()).toBe(true)

    // 聚焦在消息行内（鼠标已移出）按 R 快捷键仍可打开表情面板
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'r', bubbles: true }))
    await flushPromises()
    expect(document.body.querySelector('.im-reaction-palette')).not.toBeNull()
    document.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }))
    await flushPromises()
    expect(document.body.querySelector('.im-reaction-palette')).toBeNull()
    expect(row8.find('.im-hover-tools').exists()).toBe(true)

    // 行内焦点转移（bubble -> 工具栏按钮）不卸载；focusout 离开消息行后彻底卸载并清理 --im-hover-*
    const toolbarBtn = row8.get('.im-hover-tools button').element
    row8El.dispatchEvent(new FocusEvent('focusout', { relatedTarget: toolbarBtn }))
    await flushPromises()
    expect(row8.find('.im-hover-tools').exists()).toBe(true)

    const composerEl = wrapper.get('textarea[aria-label="发送消息"]').element
    row8El.dispatchEvent(new FocusEvent('focusout', { relatedTarget: composerEl }))
    await flushPromises()
    expect(wrapper.findAll('.im-hover-tools')).toHaveLength(0)
    expect(row8El.style.getPropertyValue('--im-hover-left')).toBe('')

    // 窗口 blur（leaveWindow）清理无锁态悬浮工具栏与行内 CSS 变量
    await row5.trigger('pointerenter')
    await flushPromises()
    expect(wrapper.findAll('.im-hover-tools')).toHaveLength(1)
    window.dispatchEvent(new Event('blur'))
    await flushPromises()
    expect(wrapper.findAll('.im-hover-tools')).toHaveLength(0)
    expect((row5.element as HTMLElement).style.getPropertyValue('--im-hover-left')).toBe('')
  })

  it('BlindReview P2-1: 待发消息（seq=0）打开右键/更多菜单时，移出鼠标仍保持工具栏挂载直到菜单关闭', async () => {
    const router = await createChatRouter()
    const room = makeRoom({ lastSeq: 1, readSeq: 1 })
    vi.spyOn(api, 'messages').mockResolvedValue(makePage(1, 1))
    let resolveSend!: (seq: number) => void
    vi.spyOn(api, 'send').mockReturnValue(new Promise<number>((r) => (resolveSend = r)))

    wrapper = mount(RoomThread, {
      attachTo: document.body,
      props: { room, title: room.title, people: makePeople(room.id), contacts: [], visible: true },
      global: { plugins: [router] },
    })
    await flushPromises()

    await wrapper.get<HTMLTextAreaElement>('textarea[aria-label="发送消息"]').setValue('待发消息测试')
    await wrapper.get('button[aria-label="发送"]').trigger('click')
    await flushPromises()

    const pendingRow = wrapper.get('article[data-outgoing="sending"]')
    await pendingRow.trigger('pointerenter')
    await flushPromises()
    await pendingRow.get('.im-hover-tools button[aria-label="更多操作"]').trigger('click')
    await flushPromises()
    await pendingRow.trigger('pointerleave')
    await flushPromises()
    // contextMenuSeq 匹配 pending.draft.nonce，工具栏保持挂载
    expect(pendingRow.find('.im-hover-tools').exists()).toBe(true)

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    await flushPromises()
    expect(pendingRow.find('.im-hover-tools').exists()).toBe(false)
    resolveSend(2)
    await flushPromises()
  })

  it('P0-2b: MessageReadReceipt 关闭态 Popover 实例数为 0，点击打开，外部点击 / Escape / 切房均干净关闭', async () => {
    const people = makePeople('room-a')
    wrapper = mount(MessageReadReceipt, {
      attachTo: document.body,
      props: { people, sender: 'wg', seq: 15, roomId: 'room-a' },
    })

    // 1. 关闭态：0 个 Popover / dialog DOM
    expect(document.body.querySelectorAll('.wao-popover, .im-receipt-members')).toHaveLength(0)
    expect(wrapper.get('button.im-receipt').attributes('aria-expanded')).toBe('false')

    // 2. 点击打开 -> 懒挂载 1 个 Popover 且宽度使用 max-content 避免与 .im-receipt-members 冲突产生水平滚动条（P2-2）
    await wrapper.get('button.im-receipt').trigger('click')
    await flushPromises()
    const popoverEl = document.body.querySelector<HTMLElement>('.wao-popover')!
    expect(document.body.querySelectorAll('.wao-popover')).toHaveLength(1)
    expect(popoverEl.style.width).toBe('max-content')
    expect(document.body.querySelector('.im-receipt-members')?.textContent).toContain('1 已读')
    expect(document.body.querySelector('.im-receipt-members')?.textContent).toContain('1 未读')

    // 3. 点击外部关闭
    document.body.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }))
    await flushPromises()
    expect(document.body.querySelectorAll('.wao-popover')).toHaveLength(0)

    // 4. 再次打开后按 Escape 关闭
    await wrapper.get('button.im-receipt').trigger('click')
    await flushPromises()
    expect(document.body.querySelectorAll('.wao-popover')).toHaveLength(1)
    document.body.querySelector('.wao-popover')!.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
    )
    await flushPromises()
    expect(document.body.querySelectorAll('.wao-popover')).toHaveLength(0)

    // 5. 再次打开后切换 roomId 干净关闭
    await wrapper.get('button.im-receipt').trigger('click')
    await flushPromises()
    expect(document.body.querySelectorAll('.wao-popover')).toHaveLength(1)
    await wrapper.setProps({ roomId: 'room-b' })
    await flushPromises()
    expect(document.body.querySelectorAll('.wao-popover')).toHaveLength(0)
  })

  it('P0-2c: time(s) 正确处理本地时区与 UTC Z 跨日边界，缓存命中零重复解析，并随本地午夜自动翻转', async () => {
    const formatter = createChatMessageTimeFormatter()
    const todayIso = '2026-12-31'
    const bounds = localDayBoundsForIso(todayIso)

    // 构造精确的本地 2026-12-31 00:05 与 2026-12-30 23:55 的 UTC ISO 字符串（带 Z，在东八区等正偏移时区跨越 UTC 日期边界）
    const justAfterLocalMidnight = new Date(2026, 11, 31, 0, 5, 0)
    const justBeforeLocalMidnight = new Date(2026, 11, 30, 23, 55, 0)
    const afterUtcIso = justAfterLocalMidnight.toISOString()
    const beforeUtcIso = justBeforeLocalMidnight.toISOString()

    // 本地当日 00:05 -> 仅显示 HH:mm（绝不被 UTC 日期前缀 2026-12-30 误判为昨天）
    expect(formatter.format(afterUtcIso, bounds)).toBe('00:05')
    // 本地前日 23:55 -> 显示 MM-DD HH:mm
    expect(formatter.format(beforeUtcIso, bounds)).toBe('12-30 23:55')
    // 无时区后缀的本地 ISO 串同样准确
    expect(formatter.format('2026-12-31T09:18:00', bounds)).toBe('09:18')
    expect(formatter.format('2026-12-30T09:18:00', bounds)).toBe('12-30 09:18')

    // 缓存命中验证：二次格式化同一时间戳不再调用 Date.parse
    const parseSpy = vi.spyOn(Date, 'parse')
    expect(formatter.format(afterUtcIso, bounds)).toBe('00:05')
    expect(formatter.format('2026-12-31T09:18:00', bounds)).toBe('09:18')
    expect(parseSpy).not.toHaveBeenCalled()
    parseSpy.mockRestore()

    // 本地午夜自动翻转集成验证
    vi.useFakeTimers()
    vi.setSystemTime(new Date(2026, 11, 30, 23, 59, 50))
    syncCurrentDay()
    const router = await createChatRouter()
    const room = makeRoom({ lastSeq: 1, readSeq: 1 })
    vi.spyOn(api, 'messages').mockResolvedValue({
      messages: [
        makeMessage(1, {
          createdAt: '2026-12-30T23:50:00',
        }),
      ],
      reactions: [],
    })
    wrapper = mount(RoomThread, {
      attachTo: document.body,
      props: { room, title: room.title, people: makePeople(room.id), contacts: [], visible: true },
      global: { plugins: [router] },
    })
    await flushPromises()
    expect(wrapper.get('article[data-seq="1"]').attributes('aria-label')).toContain('23:50')
    expect(wrapper.get('article[data-seq="1"]').attributes('aria-label')).not.toContain('12-30 23:50')

    // 跨过本地午夜到 2026-12-31 00:00:05
    vi.setSystemTime(new Date(2026, 11, 31, 0, 0, 5))
    syncCurrentDay()
    await flushPromises()
    expect(wrapper.get('article[data-seq="1"]').attributes('aria-label')).toContain('12-30 23:50')
  })

  it('P1-1: 发送消息与清草稿绝不清空历史消息段缓存', async () => {
    const router = await createChatRouter()
    const room = makeRoom({ lastSeq: 8, readSeq: 8 })
    const initialPage = makePage(1, 8)
    const afterSendPage = makePage(1, 9)
    const afterClearPage = makePage(1, 10)
    const messagesSpy = vi
      .spyOn(api, 'messages')
      .mockResolvedValueOnce(initialPage)
      .mockResolvedValueOnce(afterSendPage)
      .mockResolvedValueOnce(afterClearPage)
    vi.spyOn(api, 'send').mockResolvedValue(9)
    const segSpy = vi.spyOn(segmentsUtil, 'buildMessageSegments')
    const bubbleSegSpy = vi.spyOn(segmentsUtil, 'buildBubbleSegments')

    wrapper = mount(RoomThread, {
      attachTo: document.body,
      props: { room, title: room.title, people: makePeople(room.id), contacts: [], visible: true },
      global: { plugins: [router] },
    })
    await flushPromises()
    expect(segSpy).toHaveBeenCalledTimes(8)
    expect(bubbleSegSpy).toHaveBeenCalledTimes(8)

    segSpy.mockClear()
    bubbleSegSpy.mockClear()

    // 1. 发送新消息（内部走 send()，不再清空历史消息段缓存）
    const textarea = wrapper.get<HTMLTextAreaElement>('textarea[aria-label="发送消息"]')
    await textarea.setValue('测试不误清缓存')
    await wrapper.get('button[aria-label="发送"]').trigger('click')
    await flushPromises()

    // 刷新得到 seq 1..9：历史 seq 1..8 全部命中缓存，仅新增 seq 9 被解析
    await wrapper.setProps({ room: { ...room, lastSeq: 9, readSeq: 9 } })
    await flushPromises()
    expect(messagesSpy).toHaveBeenCalledTimes(2)
    const rebuiltHistoricalAfterSend = segSpy.mock.calls.filter(([input]) =>
      /^第 [1-8] 条聊天消息正文$/.test(input.body),
    )
    const rebuiltHistoricalBubbleAfterSend = bubbleSegSpy.mock.calls.filter(([input]) =>
      /^第 [1-8] 条聊天消息正文$/.test(input.body),
    )
    expect(rebuiltHistoricalAfterSend).toHaveLength(0)
    expect(rebuiltHistoricalBubbleAfterSend).toHaveLength(0)
    expect(segSpy.mock.calls.some(([input]) => input.body === '第 9 条聊天消息正文')).toBe(true)

    // 2. 清空草稿（clearComposerDraft）同样不清空历史消息段缓存（显式断言存在，杜绝可选链假绿）
    segSpy.mockClear()
    bubbleSegSpy.mockClear()
    const clearComposerDraft = (wrapper.vm as unknown as { clearComposerDraft?: () => void }).clearComposerDraft
    expect(typeof clearComposerDraft).toBe('function')
    clearComposerDraft!()
    await wrapper.setProps({ room: { ...room, lastSeq: 10, readSeq: 10 } })
    await flushPromises()
    expect(messagesSpy).toHaveBeenCalledTimes(3)
    expect(segSpy).toHaveBeenCalledTimes(1)
    expect(bubbleSegSpy).toHaveBeenCalledTimes(1)
    expect(segSpy.mock.calls[0]?.[0].body).toBe('第 10 条聊天消息正文')
  })

  it('P1-2: 贴底且 rows.length > 180 时自动裁剪至 120 并设 hasOlder=true；离底 / 距底 50px / hasNewer / focusMessage / 多选 / 编辑态绝不裁剪', async () => {
    const router = await createChatRouter()
    const room = makeRoom({ lastSeq: 190, readSeq: 190 })
    vi.spyOn(api, 'messages').mockImplementation(async (_roomId, before) => {
      if (before === undefined) return makePage(131, 190)
      if (before === 131) return makePage(71, 130)
      if (before === 71) return makePage(11, 70)
      if (before === 11) return makePage(1, 10)
      return makePage(1, 0)
    })

    wrapper = mount(RoomThread, {
      attachTo: document.body,
      props: { room, title: room.title, people: makePeople(room.id), contacts: [], visible: true },
      global: { plugins: [router] },
    })
    await flushPromises()
    expect(wrapper.findAll('article.im-message')).toHaveLength(60)

    const vm = wrapper.vm as unknown as {
      away: boolean
      choosing: boolean
      editing: api.Message | undefined
      hasOlder: boolean
      jumpToBottom: () => void
      trimBottomRowsIfNeeded: () => boolean
    }
    const logEl = wrapper.get<HTMLElement>('[role="log"]').element
    Object.defineProperty(logEl, 'scrollHeight', { value: 4000, configurable: true })
    Object.defineProperty(logEl, 'clientHeight', { value: 600, configurable: true })
    Object.defineProperty(logEl, 'scrollTop', { value: 500, writable: true, configurable: true })
    await wrapper.get('[role="log"]').trigger('scroll')
    await flushPromises()
    expect(vm.away).toBe(true)

    // 1. 离底态连续加载更早历史直至累积 190 条 -> 离底态绝不裁剪
    for (let i = 0; i < 3; i++) {
      await wrapper.get('button.im-more').trigger('click')
      await flushPromises()
    }
    expect(vm.away).toBe(true)
    expect(wrapper.findAll('article.im-message')).toHaveLength(190)
    expect(vm.hasOlder).toBe(false)

    // 2. 滚到距底 50px（4 < 50 <= 72）：away 虽变为 false 但尚未真正贴底 -> 绝不裁剪也不强拉到底部
    logEl.scrollTop = 3350
    await wrapper.get('[role="log"]').trigger('scroll')
    await flushPromises()
    expect(vm.away).toBe(false)
    expect(wrapper.findAll('article.im-message')).toHaveLength(190)
    expect(logEl.scrollTop).toBe(3350)

    // 3. hasNewer=true 或 focusMessage 非空时，即使贴底也绝不裁剪（与 canFollowBottom 守卫对齐）
    await wrapper.setProps({ room: { ...room, lastSeq: 205 }, focusMessage: 150 })
    await flushPromises()
    expect(vm.trimBottomRowsIfNeeded()).toBe(false)
    expect(wrapper.findAll('article.im-message')).toHaveLength(190)

    // 仅保留 focusMessage（恢复 lastSeq=190）仍绝不裁剪
    await wrapper.setProps({ room: { ...room, lastSeq: 190 }, focusMessage: 150 })
    await flushPromises()
    expect(vm.trimBottomRowsIfNeeded()).toBe(false)
    expect(wrapper.findAll('article.im-message')).toHaveLength(190)

    // 清除 focusMessage 后切入多选态，即使真正贴底（distanceToBottom = 0）也不裁剪
    await wrapper.setProps({ focusMessage: undefined })
    await flushPromises()
    vm.choosing = true
    logEl.scrollTop = 3400
    await wrapper.get('[role="log"]').trigger('scroll')
    await flushPromises()
    expect(wrapper.findAll('article.im-message')).toHaveLength(190)

    // 4. 编辑态下即使贴底也不裁剪
    vm.choosing = false
    vm.editing = makeMessage(190)
    await wrapper.get('[role="log"]').trigger('scroll')
    await flushPromises()
    expect(wrapper.findAll('article.im-message')).toHaveLength(190)

    // 5. 退出编辑态并真正贴底（distanceToBottom <= 4） -> 带滚动守卫自动裁剪至最新 120 条并置 hasOlder = true
    vm.editing = undefined
    logEl.scrollTop = 3400
    await wrapper.get('[role="log"]').trigger('scroll')
    await flushPromises()
    const remaining = wrapper.findAll('article.im-message')
    expect(remaining).toHaveLength(120)
    expect(remaining[0]!.attributes('data-seq')).toBe('71')
    expect(remaining[119]!.attributes('data-seq')).toBe('190')
    expect(vm.hasOlder).toBe(true)
    expect(vm.away).toBe(false)
    expect(wrapper.find('button.im-more').text()).toContain('查看更早消息')
  })

  it('P1-3: upsertTypingMember 相同 memberId 与 memberName 重复续期时 typingByRoom 引用不变并正常延长超时', async () => {
    vi.useFakeTimers()
    const store = useConversations()

    store.applyRoomTypingSnapshot('room-typing', [
      { memberId: 'wd', memberName: '娃弟', expiresAt: Date.now() + 6000 },
    ])
    expect(store.typingForRoom('room-typing')).toHaveLength(1)
    const refAfterFirst = store.typingByRoom

    // 2s 后相同成员重复续期：引用严格不变，零响应式重渲染
    await vi.advanceTimersByTimeAsync(2000)
    store.applyRoomTypingSnapshot('room-typing', [
      { memberId: 'wd', memberName: '娃弟', expiresAt: Date.now() + 6000 },
    ])
    expect(store.typingByRoom).toBe(refAfterFirst)

    // 原始 6s 窗口过去后（距首帧 6.5s，距续期 4.5s）仍存活，证明定时器确实被续期
    await vi.advanceTimersByTimeAsync(4500)
    expect(store.typingForRoom('room-typing')).toHaveLength(1)

    // 昵称变更时正常替换引用并更新文案
    store.applyRoomTypingSnapshot('room-typing', [
      { memberId: 'wd', memberName: '娃弟·新昵称', expiresAt: Date.now() + 6000 },
    ])
    expect(store.typingByRoom).not.toBe(refAfterFirst)
    expect(store.typingForRoom('room-typing')[0]?.memberName).toBe('娃弟·新昵称')
  })

  it('P0-3: conversations.state 为 shallowRef（非深层 Proxy）且变更路径响应正常；CommunicationView currentPeople 成员未变时引用稳定', async () => {
    const store = useConversations()
    const roomA = makeRoom({ id: 'room-a', title: '会话 A', unread: 0, lastSeq: 5, readSeq: 5 })
    const roomB = makeRoom({ id: 'room-b', title: '会话 B', unread: 1, lastSeq: 3, readSeq: 2 })
    const peopleA = makePeople('room-a')
    const peopleB = makePeople('room-b')

    vi.spyOn(api, 'inbox').mockResolvedValueOnce({
      rooms: [roomA, roomB],
      people: [...peopleA, ...peopleB],
      calls: [],
      urgent: [{ roomId: 'room-a', seq: 5, sender: '娃弟', roomTitle: '会话 A', preview: '加急' }],
    })
    await store.refresh()

    // 1. shallowRef 验证：rooms 数组本身不再被 Vue 深层 reactive Proxy 包装
    expect(isReactive(store.state)).toBe(false)
    expect(isReactive(store.state.rooms)).toBe(false)

    // 2. 各变更路径正常触发 computed / watch
    const unreadCount = computed(() => store.unread)
    expect(unreadCount.value).toBe(1)

    const presenceHits: string[] = []
    watch(
      () => store.presenceFor('wd'),
      (val) => {
        if (val) presenceHits.push(val)
      },
    )
    store.applyPresenceEvent({
      memberId: 'wd',
      hidden: false,
      version: 1,
      presence: {
        memberId: 'wd',
        online: true,
        activity: 'WAO',
        devices: [],
        onlineSince: '2026-12-30T10:00:00Z',
        previousOnlineAt: null,
        lastOnlineAt: '2026-12-30T10:00:00Z',
        lastPlatform: 'mac',
      },
    })
    await nextTick()
    expect(presenceHits).toEqual(['WAO'])

    vi.spyOn(api, 'read').mockResolvedValue()
    await store.confirmRoomRead({ ...roomReadTarget(roomB, 3), manual: false })
    expect(unreadCount.value).toBe(0)

    vi.spyOn(api, 'acknowledgeUrgent').mockResolvedValue()
    await store.confirmUrgent('room-a', 5)
    expect(store.state.urgent).toEqual([])

    store.confirmRecall(roomA, makeMessage(5, { senderId: 'wg', author: '娃哥', body: '原正文' }))
    expect(store.recalledText(roomA, 5)).toBe('原正文')
    expect(store.state.rooms.find((r) => r.id === 'room-a')?.preview).toBe('消息已撤回')

    // 3. CommunicationView currentPeople 引用稳定性验证
    const router = await createChatRouter()
    const receivedPeopleRefs: api.Participant[][] = []
    const ThreadStub = defineComponent({
      name: 'RoomThreadStub',
      props: {
        room: { type: Object, required: true },
        people: { type: Array, required: true },
      },
      setup(props) {
        watch(
          () => props.people,
          (list) => {
            receivedPeopleRefs.push(list as api.Participant[])
          },
          { immediate: true },
        )
        return () => h('div', { class: 'room-thread-stub' })
      },
    })

    // 复用既有 inbox 状态，避免 mount 时触发真实网络请求
    vi.spyOn(api, 'inbox').mockResolvedValue({
      rooms: [roomA, roomB],
      people: [...peopleA, ...peopleB],
      calls: [],
    })
    wrapper = mount(CommunicationView, {
      attachTo: document.body,
      global: {
        plugins: [router],
        stubs: {
          RoomThread: ThreadStub,
        },
      },
    })
    await flushPromises()
    expect(receivedPeopleRefs.length).toBeGreaterThanOrEqual(1)
    const stableRef = receivedPeopleRefs[receivedPeopleRefs.length - 1]!

    // 刷新另一个房间未读数 + 深拷贝 room-a 的相同成员对象 -> room-a 的 :people 数组引用必须严格复用
    store.state = {
      ...store.state,
      rooms: [roomA, { ...roomB, unread: 5, lastSeq: 8 }],
      people: [...peopleA.map((p) => ({ ...p })), ...peopleB.map((p) => ({ ...p }))],
    }
    await flushPromises()
    expect(receivedPeopleRefs[receivedPeopleRefs.length - 1]).toBe(stableRef)

    // 当 room-a 成员 readSeq 实际变化时 -> 必须产出新数组并通知 RoomThread
    store.state = {
      ...store.state,
      people: [
        peopleA[0]!,
        { ...peopleA[1]!, readSeq: 20 },
        peopleA[2]!,
        ...peopleB,
      ],
    }
    await flushPromises()
    expect(receivedPeopleRefs[receivedPeopleRefs.length - 1]).not.toBe(stableRef)
    expect(receivedPeopleRefs[receivedPeopleRefs.length - 1]![1]?.readSeq).toBe(20)
  })
})
