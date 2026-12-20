import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import type { AuthSession } from '@/api/auth'
import * as im from '@/api/conversations'
import CommunicationView from '@/views/CommunicationView.vue'
import RoomThread from '@/components/chat/RoomThread.vue'
import { useConversations } from '@/stores/conversations'
import { useSessionStore } from '@/stores/session'

function createTestRouter() {
  return createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/', component: { template: '<div />' }, meta: { module: 'home' } },
      {
        path: '/communication',
        name: 'communication',
        component: { template: '<div />' },
        meta: { module: 'communication' },
      },
      {
        path: '/communication/window',
        name: 'communication-window',
        component: { template: '<div />' },
        meta: { module: 'communication' },
      },
    ],
  })
}

function makeRoom(overrides: Partial<im.Room> & Pick<im.Room, 'id' | 'title'>): im.Room {
  return {
    direct: true,
    ownerId: 'me',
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

function seedSessionAndRooms(options?: {
  memberId?: string
  accountId?: string
  rooms?: im.Room[]
  people?: im.Participant[]
}) {
  const memberId = options?.memberId ?? 'me'
  const accountId = options?.accountId ?? 'acc-1'
  const session = useSessionStore()
  session.account = {
    accountId,
    member: { id: memberId, name: memberId === 'me' ? '我' : '另一成员' },
  } as AuthSession
  const store = useConversations()
  const rooms = options?.rooms ?? [
    makeRoom({ id: 'room-1', title: '娃弟', direct: true, unread: 0 }),
    makeRoom({
      id: 'room-2',
      title: '消息通知群',
      direct: false,
      ownerId: 'other',
      unread: 0,
    }),
  ]
  const people = options?.people ?? [
    { roomId: 'room-1', memberId, name: '我', joinedSeq: 0, readSeq: 10 },
    { roomId: 'room-1', memberId: 'wadi', name: '娃弟', joinedSeq: 0, readSeq: 10 },
    { roomId: 'room-2', memberId, name: '我', joinedSeq: 0, readSeq: 10 },
    { roomId: 'room-2', memberId: 'other', name: '同事', joinedSeq: 0, readSeq: 10 },
  ]
  store.ready = true
  store.state = { rooms, people, calls: [] }
  return { session, store }
}

describe('聊天界面会话列表栏收起与展开', () => {
  let wrapper: VueWrapper | undefined

  beforeEach(() => {
    localStorage.clear()
    sessionStorage.clear()
    setActivePinia(createPinia())
    vi.stubGlobal(
      'matchMedia',
      vi.fn().mockReturnValue({
        matches: false,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      }),
    )
    vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
    vi.spyOn(document, 'hasFocus').mockReturnValue(true)
    vi.spyOn(Element.prototype, 'getClientRects').mockReturnValue([
      { width: 300, height: 500 },
    ] as unknown as DOMRectList)
    if (!Range.prototype.getClientRects) {
      Object.defineProperty(Range.prototype, 'getClientRects', {
        configurable: true,
        value: () => [],
      })
    }
    if (!Range.prototype.getBoundingClientRect) {
      Object.defineProperty(Range.prototype, 'getBoundingClientRect', {
        configurable: true,
        value: () => new DOMRect(),
      })
    }
    Element.prototype.scrollIntoView = vi.fn()
    vi.spyOn(im, 'inbox').mockImplementation(async () => useConversations().state)
    vi.spyOn(im, 'messages').mockResolvedValue({ messages: [], reactions: [] })
    vi.spyOn(im, 'contacts').mockResolvedValue([])
    vi.spyOn(im, 'read').mockResolvedValue()
    vi.spyOn(im, 'filteredRooms').mockResolvedValue([])
  })

  afterEach(() => {
    wrapper?.unmount()
    wrapper = undefined
    document.body.replaceChildren()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  async function mountCommunication(path = '/communication') {
    const router = createTestRouter()
    await router.push(path)
    await router.isReady()
    wrapper = mount(CommunicationView, {
      attachTo: document.body,
      global: { plugins: [router] },
    })
    await flushPromises()
    return { wrapper, router }
  }

  it('保留分组侧栏切换功能，并支持通过头部按钮收起与展开会话列表栏', async () => {
    seedSessionAndRooms()
    const { wrapper } = await mountCommunication('/communication?room=room-1')

    // 点击「消息」左侧图标按钮仍控制消息分组侧栏，不收起会话列表
    expect(wrapper.find('#im-groups').exists()).toBe(false)
    await wrapper.get('.im-inbox-title').trigger('click')
    await flushPromises()
    expect(wrapper.find('#im-groups').exists()).toBe(true)
    expect(wrapper.get('.im').classes()).not.toContain('im-folded')
    expect(localStorage.getItem('wao.im.me.groupsOpen')).toBe('true')

    // 点击头部最右侧「收起会话列表」按钮
    const foldBtn = wrapper.get('[aria-label="收起会话列表"]')
    expect(foldBtn.attributes('aria-controls')).toBe('im-inbox')
    expect(foldBtn.attributes('aria-expanded')).toBe('true')
    await foldBtn.trigger('click')
    await flushPromises()

    expect(wrapper.get('.im').classes()).toContain('im-folded')
    expect(wrapper.find('.im-list-rail').exists()).toBe(false)
    expect(wrapper.find('#im-groups').exists()).toBe(false)
    expect(localStorage.getItem('wao.im.me.folded')).toBe('true')

    // 右侧聊天头部左侧展示展开按钮
    const unfoldBtn = wrapper.get('.im-top .im-unfold')
    expect(unfoldBtn.attributes('aria-label')).toBe('展开会话列表')
    expect(unfoldBtn.attributes('aria-controls')).toBe('im-inbox')
    expect(unfoldBtn.attributes('aria-expanded')).toBe('false')

    // 点击展开按钮恢复会话列表与原分组侧栏状态
    await unfoldBtn.trigger('click')
    await flushPromises()
    expect(wrapper.get('.im').classes()).not.toContain('im-folded')
    expect(wrapper.find('.im-top .im-unfold').exists()).toBe(false)
    expect(wrapper.find('#im-groups').exists()).toBe(true)
    expect(localStorage.getItem('wao.im.me.folded')).toBe('false')
  })

  it('将收起偏好持久化到 localStorage，刷新恢复并按成员隔离', async () => {
    localStorage.setItem('wao.im.me.folded', 'true')
    const { session, store } = seedSessionAndRooms()
    const { wrapper } = await mountCommunication('/communication?room=room-1')

    expect(wrapper.get('.im').classes()).toContain('im-folded')
    expect(wrapper.find('.im-top .im-unfold').exists()).toBe(true)

    // 切换成员后不应沿用上一个成员的收起态
    session.account = {
      accountId: 'acc-2',
      member: { id: 'other-user', name: '其他成员' },
    } as AuthSession
    store.ready = true
    store.state = {
      rooms: [makeRoom({ id: 'room-x', title: '新会话', ownerId: 'other-user' })],
      people: [
        { roomId: 'room-x', memberId: 'other-user', name: '其他成员', joinedSeq: 0, readSeq: 10 },
      ],
      calls: [],
    }
    await flushPromises()

    expect(wrapper.get('.im').classes()).not.toContain('im-folded')
    expect(wrapper.find('.im-top .im-unfold').exists()).toBe(false)
    expect(localStorage.getItem('wao.im.me.folded')).toBe('true')
  })

  it('收起态下在展开按钮上准确提示其他会话未读数量、99+ 与免打扰圆点', async () => {
    localStorage.setItem('wao.im.me.folded', 'true')
    const { store } = seedSessionAndRooms({
      rooms: [
        makeRoom({ id: 'room-1', title: '当前私聊', unread: 5 }),
        makeRoom({ id: 'room-2', title: '未读群', direct: false, unread: 3 }),
        makeRoom({ id: 'room-3', title: '标记未读群', direct: false, unread: 0, manualUnread: true }),
      ],
      people: [
        { roomId: 'room-1', memberId: 'me', name: '我', joinedSeq: 0, readSeq: 5 },
        { roomId: 'room-1', memberId: 'wadi', name: '娃弟', joinedSeq: 0, readSeq: 10 },
      ],
    })
    const { wrapper } = await mountCommunication('/communication?room=room-1')

    // 当前会话未读 5 不计入；其他未静音会话 3 + manualUnread(1) = 4
    let badge = wrapper.get('.im-top .im-unfold-badge')
    expect(badge.text()).toBe('4')
    expect(badge.classes()).not.toContain('is-dot')
    expect(wrapper.get('.im-top .im-unfold').attributes('aria-label')).toContain('4 条未读消息')

    // 超过 99 显示 99+
    store.state = {
      ...store.state,
      rooms: [
        makeRoom({ id: 'room-1', title: '当前私聊', unread: 5 }),
        makeRoom({ id: 'room-2', title: '大群', direct: false, unread: 120 }),
      ],
    }
    await flushPromises()
    badge = wrapper.get('.im-top .im-unfold-badge')
    expect(badge.text()).toBe('99+')
    expect(wrapper.get('.im-top .im-unfold').attributes('aria-label')).toContain('120 条未读消息')

    // 仅免打扰会话有未读时显示圆点
    store.state = {
      ...store.state,
      rooms: [
        makeRoom({ id: 'room-1', title: '当前私聊', unread: 0 }),
        makeRoom({ id: 'room-2', title: '免打扰群', direct: false, muted: true, unread: 2 }),
      ],
    }
    await flushPromises()
    badge = wrapper.get('.im-top .im-unfold-badge')
    expect(badge.classes()).toContain('is-dot')
    expect(badge.text()).toBe('')
    expect(wrapper.get('.im-top .im-unfold').attributes('aria-label')).toContain(
      '免打扰会话有未读消息',
    )

    // 仅当前会话有未读时不显示未读提示
    store.state = {
      ...store.state,
      rooms: [
        makeRoom({ id: 'room-1', title: '当前私聊', unread: 5 }),
        makeRoom({ id: 'room-2', title: '已读群', direct: false, unread: 0 }),
      ],
    }
    await flushPromises()
    expect(wrapper.find('.im-top .im-unfold-badge').exists()).toBe(false)
    expect(wrapper.get('.im-top .im-unfold').attributes('aria-label')).toBe('展开会话列表')
  })

  it('无选中会话时自动展示会话列表并保留原折叠偏好', async () => {
    localStorage.setItem('wao.im.me.folded', 'true')
    const { store } = seedSessionAndRooms({ rooms: [], people: [] })
    const { wrapper } = await mountCommunication('/communication')

    expect(wrapper.get('.im').classes()).not.toContain('im-folded')
    expect(wrapper.get('#im-inbox').isVisible()).toBe(true)
    expect(wrapper.find('.im-fold').exists()).toBe(false)
    expect(wrapper.text()).toContain('发起会话')
    expect(localStorage.getItem('wao.im.me.folded')).toBe('true')

    // 已有会话折叠后，若筛选导致当前会话变空，应退出折叠态避免空白死锁
    store.state = {
      rooms: [makeRoom({ id: 'room-1', title: '娃弟' })],
      people: [
        { roomId: 'room-1', memberId: 'me', name: '我', joinedSeq: 0, readSeq: 10 },
        { roomId: 'room-1', memberId: 'wadi', name: '娃弟', joinedSeq: 0, readSeq: 10 },
      ],
      calls: [],
    }
    await flushPromises()
    expect(wrapper.get('.im').classes()).toContain('im-folded')

    await wrapper.get('.im-top .im-unfold').trigger('click')
    await flushPromises()
    await wrapper.get('.im-inbox-title').trigger('click')
    await flushPromises()
    await wrapper.get('[aria-label="收起会话列表"]').trigger('click')
    await flushPromises()
    expect(wrapper.get('.im').classes()).toContain('im-folded')

    store.state = { rooms: [], people: [], calls: [] }
    await flushPromises()
    expect(wrapper.get('.im').classes()).not.toContain('im-folded')
    expect(localStorage.getItem('wao.im.me.folded')).toBe('true')
  })

  it('独立聊天窗口与独立挂载的 RoomThread 不显示收起或展开按钮', async () => {
    localStorage.setItem('wao.im.me.folded', 'true')
    seedSessionAndRooms()
    const { wrapper: detachedWrapper } = await mountCommunication(
      '/communication/window?room=room-1',
    )

    expect(detachedWrapper.get('.im').classes()).toContain('im-detached')
    expect(detachedWrapper.get('.im').classes()).not.toContain('im-folded')
    expect(detachedWrapper.find('.im-fold').exists()).toBe(false)
    expect(detachedWrapper.find('.im-top .im-unfold').exists()).toBe(false)

    detachedWrapper.unmount()
    wrapper = undefined

    const router = createTestRouter()
    await router.push('/communication/window?room=room-1')
    const room = makeRoom({ id: 'room-1', title: '娃弟' })
    wrapper = mount(RoomThread, {
      attachTo: document.body,
      global: { plugins: [router] },
      props: { room, title: '娃弟', people: [], contacts: [], visible: true },
    })
    await flushPromises()
    expect(wrapper.find('.im-unfold').exists()).toBe(false)
  })

  it('窄屏返回列表态不与折叠冲突，且样式通过命名容器查询与返回按钮严格互斥', async () => {
    localStorage.setItem('wao.im.me.folded', 'true')
    seedSessionAndRooms()
    const { wrapper } = await mountCommunication('/communication?room=room-1')

    expect(wrapper.get('.im').classes()).toContain('im-folded')
    await wrapper.get('.im-back').trigger('click')
    await flushPromises()

    expect(wrapper.get('.im').classes()).toContain('im-list')
    expect(wrapper.get('.im').classes()).not.toContain('im-folded')
    expect(wrapper.find('.im-top .im-unfold').exists()).toBe(false)
    expect(localStorage.getItem('wao.im.me.folded')).toBe('true')

    // 再次点击会话后恢复桌面折叠态
    await wrapper.findAll('.im-contact')[0]!.trigger('click')
    await flushPromises()
    expect(wrapper.get('.im').classes()).not.toContain('im-list')
    expect(wrapper.get('.im').classes()).toContain('im-folded')

    const css = readFileSync(resolve(import.meta.dirname, '../styles/communication.css'), 'utf8')
    expect(css).not.toContain('.im-list-rail')
    expect(css).not.toMatch(/@container\s*\(min-width:\s*681px\)/)
    expect(css).toMatch(/\.im\s+\.im-fold,\s*\.im\s+\.im-unfold\s*\{\s*display:\s*none;\s*\}/)
    expect(css).toMatch(
      /@container\s+im-workspace\s*\(min-width:\s*681px\)\s*\{[\s\S]*?\.im-folded\s+\.im-inbox\s*\{\s*display:\s*none;\s*\}[\s\S]*?\.im\s+\.im-fold,\s*\.im\s+\.im-unfold\s*\{\s*display:\s*inline-grid;\s*\}/,
    )
    expect(css).toMatch(
      /@container\s+im-workspace\s*\(max-width:\s*680px\)\s*\{[\s\S]*?\.im\s+button\.im-back\s*\{\s*display:\s*inline-grid;\s*\}/,
    )
  })
})
