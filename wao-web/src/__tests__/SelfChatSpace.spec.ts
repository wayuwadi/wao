import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import type { AuthSession } from '@/api/auth'
import * as im from '@/api/conversations'
import CommunicationView from '@/views/CommunicationView.vue'
import SelfChatEmptyGuide from '@/components/chat/SelfChatEmptyGuide.vue'
import DirectRhythmBar from '@/components/chat/DirectRhythmBar.vue'
import { useConversations } from '@/stores/conversations'
import { useSessionStore } from '@/stores/session'

function createTestRouter() {
  return createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/', component: { template: '<div />' }, meta: { module: 'home' } },
      { path: '/communication', name: 'communication', component: { template: '<div />' }, meta: { module: 'communication' } },
      { path: '/communication/window', name: 'communication-window', component: { template: '<div />' }, meta: { module: 'communication' } },
    ],
  })
}

function makeRoom(overrides: Partial<im.Room> & Pick<im.Room, 'id' | 'title'>): im.Room {
  return {
    direct: true,
    isSelfChat: false,
    ownerId: 'me',
    lastSeq: 0,
    updatedAt: '2026-12-25T15:00:00Z',
    joinedSeq: 0,
    readSeq: 0,
    pinned: false,
    muted: false,
    preview: null,
    unread: 0,
    manualUnread: false,
    completed: false,
    ...overrides,
  }
}

describe('B1-2 自我对话空间', () => {
  let wrapper: VueWrapper | undefined

  beforeEach(() => {
    localStorage.clear()
    sessionStorage.clear()
    setActivePinia(createPinia())
    vi.stubGlobal('matchMedia', vi.fn().mockReturnValue({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }))
    vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
    vi.spyOn(document, 'hasFocus').mockReturnValue(true)
    vi.spyOn(Element.prototype, 'getClientRects').mockReturnValue([{ width: 300, height: 500 }] as unknown as DOMRectList)
    if (!Range.prototype.getClientRects) {
      Object.defineProperty(Range.prototype, 'getClientRects', { configurable: true, value: () => [] })
    }
    if (!Range.prototype.getBoundingClientRect) {
      Object.defineProperty(Range.prototype, 'getBoundingClientRect', { configurable: true, value: () => new DOMRect() })
    }
    Element.prototype.scrollIntoView = vi.fn()
    vi.spyOn(im, 'messages').mockResolvedValue({ messages: [], reactions: [] })
    vi.spyOn(im, 'contacts').mockResolvedValue([])
    vi.spyOn(im, 'read').mockResolvedValue()
    vi.spyOn(im, 'filteredRooms').mockResolvedValue([])
    vi.spyOn(im, 'groupBots').mockResolvedValue([])
  })

  afterEach(() => {
    wrapper?.unmount()
    wrapper = undefined
    vi.restoreAllMocks()
  })

  it('SelfChatEmptyGuide 展示克制温暖的个人空间引导并支持触发接入数字分身', async () => {
    const guide = mount(SelfChatEmptyGuide, {
      props: { name: '林晨', twinCount: 0 },
    })
    expect(guide.text()).toContain('林晨')
    expect(guide.text()).toContain('我')
    expect(guide.text()).toContain('起草消息、随手记灵感、暂存链接与文件，或随时 @ 我的分身')
    expect(guide.text()).toContain('接入我的 Orca 分身')

    await guide.find('button').trigger('click')
    expect(guide.emitted('open-bots')).toHaveLength(1)

    await guide.setProps({ twinCount: 2 })
    expect(guide.text()).toContain('已接入 2 个数字分身 · 管理')
    guide.unmount()
  })

  it('会话列表在尚未建房时提供直达入口，点击调用 ensureSelfRoom 并进入自我空间', async () => {
    const session = useSessionStore()
    session.account = { accountId: 'acc-1', member: { id: 'me', name: '林晨' } } as AuthSession
    const store = useConversations()
    const pairRoom = makeRoom({ id: 'pair-1', title: '', direct: true, isSelfChat: false, preview: '晚上一起吃饭吗' })
    const selfRoom = makeRoom({ id: 'self-1', title: '', direct: true, isSelfChat: true, preview: null })

    store.ready = true
    store.state = {
      rooms: [pairRoom],
      people: [
        { roomId: 'pair-1', memberId: 'me', name: '林晨', joinedSeq: 0, readSeq: 0 },
        { roomId: 'pair-1', memberId: 'peer', name: '娃弟', joinedSeq: 0, readSeq: 0 },
      ],
      calls: [],
    }

    let selfCreated = false
    const ensureSpy = vi.spyOn(im, 'ensureSelfRoom').mockImplementation(async () => {
      selfCreated = true
      return 'self-1'
    })
    vi.spyOn(im, 'inbox').mockImplementation(async () => ({
      rooms: selfCreated ? [selfRoom, pairRoom] : [pairRoom],
      people: selfCreated
        ? [
            { roomId: 'self-1', memberId: 'me', name: '林晨', joinedSeq: 0, readSeq: 0 },
            { roomId: 'pair-1', memberId: 'me', name: '林晨', joinedSeq: 0, readSeq: 0 },
            { roomId: 'pair-1', memberId: 'peer', name: '娃弟', joinedSeq: 0, readSeq: 0 },
          ]
        : [
            { roomId: 'pair-1', memberId: 'me', name: '林晨', joinedSeq: 0, readSeq: 0 },
            { roomId: 'pair-1', memberId: 'peer', name: '娃弟', joinedSeq: 0, readSeq: 0 },
          ],
      calls: [],
    }))

    const router = createTestRouter()
    await router.push('/communication')
    await router.isReady()

    wrapper = mount(CommunicationView, {
      global: { plugins: [router] },
    })
    await flushPromises()

    const selfEntry = wrapper.find('button.im-contact-self')
    expect(selfEntry.exists()).toBe(true)
    expect(selfEntry.attributes('aria-label')).toBe('林晨（我）')
    expect(selfEntry.find('.im-self-badge').text()).toBe('我')

    await selfEntry.trigger('click')
    await flushPromises()

    expect(ensureSpy).toHaveBeenCalledTimes(1)
    expect(wrapper.findAll('button.im-contact-self')).toHaveLength(1)
    expect(wrapper.findComponent(SelfChatEmptyGuide).exists()).toBe(true)
    expect(wrapper.findComponent(DirectRhythmBar).exists()).toBe(false)
    expect(im.groupBots).toHaveBeenCalledWith('self-1')
  })

  it('自我空间隐藏双人 DirectRhythmBar 并可在空态一键打开紧凑数字分身弹窗（零大抽屉）', async () => {
    const session = useSessionStore()
    session.account = { accountId: 'acc-1', member: { id: 'me', name: '林晨' } } as AuthSession
    const store = useConversations()
    const selfRoom = makeRoom({ id: 'self-1', title: '', direct: true, isSelfChat: true, preview: null })

    store.ready = true
    store.state = {
      rooms: [selfRoom],
      people: [{ roomId: 'self-1', memberId: 'me', name: '林晨', joinedSeq: 0, readSeq: 0 }],
      calls: [],
    }
    vi.spyOn(im, 'inbox').mockResolvedValue(store.state)

    const router = createTestRouter()
    await router.push({ name: 'communication', query: { room: 'self-1' } })
    await router.isReady()

    wrapper = mount(CommunicationView, {
      global: { plugins: [router] },
    })
    await flushPromises()

    expect(wrapper.findComponent(DirectRhythmBar).exists()).toBe(false)
    const guide = wrapper.findComponent(SelfChatEmptyGuide)
    expect(guide.exists()).toBe(true)

    await guide.find('button').trigger('click')
    await flushPromises()

    expect(wrapper.find('.im-drawer').exists()).toBe(false)
    const dialog = document.body.querySelector('[role="dialog"]')
    expect(dialog).not.toBeNull()
    expect(dialog?.textContent).toContain('我的数字分身')
  })
})
