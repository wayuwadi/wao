import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import * as im from '@/api/conversations'
import type { AuthSession } from '@/api/auth'
import SideNav from '@/components/nav/SideNav.vue'
import { useConversations } from '@/stores/conversations'
import { useSessionStore } from '@/stores/session'

vi.mock('@/components/WaoLogo.vue', () => ({ default: { template: '<span />' } }))
vi.mock('@/api/system', () => ({
  fetchExternalAppRegistry: vi.fn().mockResolvedValue({ apps: [] }),
}))

function createTestRouter() {
  return createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/', component: { template: '<div />' }, meta: { module: 'home' } },
      { path: '/todo', component: { template: '<div />' }, meta: { module: 'todo' } },
      { path: '/communication', component: { template: '<div />' }, meta: { module: 'communication' } },
    ],
  })
}

function seedUnreadConversations() {
  const session = useSessionStore()
  session.account = { accountId: 'acc-1', member: { id: 'me', name: '我' } } as AuthSession
  const store = useConversations()
  store.ready = true
  store.state = {
    rooms: [
      {
        id: 'room-older',
        direct: false,
        title: '产品群',
        ownerId: 'other',
        lastSeq: 8,
        updatedAt: '2026-12-10T10:00:00Z',
        joinedSeq: 0,
        readSeq: 7,
        pinned: false,
        muted: false,
        preview: '老会话消息',
        unread: 1,
      },
      {
        id: 'room-latest',
        direct: true,
        title: '娃弟',
        ownerId: 'wadi',
        lastSeq: 5,
        updatedAt: '2026-12-10T11:00:00Z',
        joinedSeq: 0,
        readSeq: 3,
        pinned: false,
        muted: false,
        preview: '请看一下这个待办',
        unread: 2,
      },
    ],
    people: [
      { roomId: 'room-latest', memberId: 'me', name: '我', joinedSeq: 0, readSeq: 3 },
      { roomId: 'room-latest', memberId: 'wadi', name: '娃弟', joinedSeq: 0, readSeq: 5 },
      { roomId: 'room-older', memberId: 'me', name: '我', joinedSeq: 0, readSeq: 7 },
      { roomId: 'room-older', memberId: 'other', name: '同事', joinedSeq: 0, readSeq: 8 },
    ],
    calls: [],
  }
  return { session, store }
}

describe('左侧消息红点悬停预览与快捷回复', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    localStorage.clear()
    setActivePinia(createPinia())
    window.matchMedia = vi.fn().mockReturnValue({
      matches: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    document.body.innerHTML = ''
  })

  it('在非消息页悬停有未读红点的消息入口时弹出预览并默认展开最新会话输入框', async () => {
    vi.spyOn(im, 'messages').mockImplementation(async (roomId) => ({
      messages:
        roomId === 'room-latest'
          ? [
              {
                seq: 4,
                senderId: 'wadi',
                author: '娃弟',
                body: '我在待办整理东西',
                replySeq: null,
                quote: null,
                fileName: null,
                mediaType: null,
                createdAt: '2026-12-10T10:59:00Z',
                revision: 1,
                recalled: false,
              },
              {
                seq: 5,
                senderId: 'wadi',
                author: '娃弟',
                body: '请看一下这个待办',
                replySeq: null,
                quote: null,
                fileName: null,
                mediaType: null,
                createdAt: '2026-12-10T11:00:00Z',
                revision: 1,
                recalled: false,
              },
            ]
          : [],
      reactions: [],
    }))
    const router = createTestRouter()
    await router.push('/todo')
    seedUnreadConversations()
    const wrapper = mount(SideNav, { global: { plugins: [router] } })

    const chatBtn = wrapper.get('[aria-label="消息，3 条未读"]')
    await chatBtn.trigger('mouseenter')
    await vi.advanceTimersByTimeAsync(160)
    await flushPromises()

    const popover = document.body.querySelector('[aria-label="未读消息预览与快捷回复"]')!
    expect(popover).not.toBeNull()
    expect(popover.textContent).toContain('娃弟')
    expect(popover.textContent).toContain('我在待办整理东西')
    expect(popover.textContent).toContain('请看一下这个待办')
    expect(popover.querySelector('[data-reply-input="room-latest"]')).not.toBeNull()
    expect(popover.querySelector('[data-reply-input="room-older"]')).toBeNull()
    wrapper.unmount()
  })

  it('已在消息页或未读数为零时悬停不弹出预览浮层', async () => {
    const router = createTestRouter()
    await router.push('/communication')
    const { store } = seedUnreadConversations()
    const wrapper = mount(SideNav, { global: { plugins: [router] } })

    await wrapper.get('[aria-label="消息，3 条未读"]').trigger('mouseenter')
    await vi.advanceTimersByTimeAsync(200)
    await flushPromises()
    expect(document.body.querySelector('[aria-label="未读消息预览与快捷回复"]')).toBeNull()

    await router.push('/todo')
    store.state = { ...store.state, rooms: [] }
    await flushPromises()
    await wrapper.get('[aria-label="消息"]').trigger('mouseenter')
    await vi.advanceTimersByTimeAsync(200)
    await flushPromises()
    expect(document.body.querySelector('[aria-label="未读消息预览与快捷回复"]')).toBeNull()
    wrapper.unmount()
  })

  it('输入快捷回复按 Enter 发送并标已读且不切走当前页面，输入法组合态不误发送', async () => {
    vi.spyOn(im, 'messages').mockResolvedValue({ messages: [], reactions: [] })
    const sendSpy = vi.spyOn(im, 'send').mockResolvedValue(6)
    const readSpy = vi.spyOn(im, 'read').mockResolvedValue()
    const router = createTestRouter()
    await router.push('/todo')
    const { store } = seedUnreadConversations()
    const receiptSpy = vi.spyOn(store, 'receiptConfirmed').mockImplementation(() => {})
    const wrapper = mount(SideNav, { global: { plugins: [router] } })

    await wrapper.get('[aria-label="消息，3 条未读"]').trigger('mouseenter')
    await vi.advanceTimersByTimeAsync(160)
    await flushPromises()

    const textarea = document.body.querySelector<HTMLTextAreaElement>(
      '[data-reply-input="room-latest"]',
    )!
    textarea.value = '马上处理'
    textarea.dispatchEvent(new Event('input'))
    await flushPromises()

    // 中文输入法组合态按 Enter 不得发送
    textarea.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true }),
    )
    await flushPromises()
    expect(sendSpy).not.toHaveBeenCalled()

    // 非组合态按 Enter 发送
    textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    await flushPromises()

    expect(sendSpy).toHaveBeenCalledTimes(1)
    expect(sendSpy.mock.calls[0]![0]).toBe('room-latest')
    expect(sendSpy.mock.calls[0]![1]).toMatchObject({ body: '马上处理' })
    expect(readSpy).toHaveBeenCalledWith('room-latest', 6)
    expect(receiptSpy).toHaveBeenCalledTimes(1)
    expect(router.currentRoute.value.path).toBe('/todo')
    wrapper.unmount()
  })

  it('发送失败保留草稿并显示错误提示，重试复用同一 nonce；切换账号关闭浮层并清草稿', async () => {
    vi.spyOn(im, 'messages').mockResolvedValue({ messages: [], reactions: [] })
    const sendSpy = vi
      .spyOn(im, 'send')
      .mockRejectedValueOnce(new Error('网络超时'))
      .mockResolvedValueOnce(6)
    vi.spyOn(im, 'read').mockResolvedValue()
    const router = createTestRouter()
    await router.push('/todo')
    const { session, store } = seedUnreadConversations()
    vi.spyOn(store, 'refresh').mockResolvedValue()
    const wrapper = mount(SideNav, { global: { plugins: [router] } })

    await wrapper.get('[aria-label="消息，3 条未读"]').trigger('mouseenter')
    await vi.advanceTimersByTimeAsync(160)
    await flushPromises()

    const textarea = document.body.querySelector<HTMLTextAreaElement>(
      '[data-reply-input="room-latest"]',
    )!
    textarea.value = '重试内容'
    textarea.dispatchEvent(new Event('input'))
    await flushPromises()

    const sendBtn = document.body.querySelector<HTMLButtonElement>('.nav-chat-send')!
    sendBtn.click()
    await flushPromises()

    const popover = document.body.querySelector('[aria-label="未读消息预览与快捷回复"]')!
    expect(popover.querySelector('[role="alert"]')?.textContent).toContain('网络超时')
    expect(textarea.value).toBe('重试内容')
    const firstNonce = sendSpy.mock.calls[0]![1].nonce

    // 鼠标移开时不因离开而丢草稿关框
    await wrapper.get('[aria-label="消息，3 条未读"]').trigger('mouseleave')
    await vi.advanceTimersByTimeAsync(300)
    await flushPromises()
    expect(document.body.querySelector('[aria-label="未读消息预览与快捷回复"]')).not.toBeNull()

    // 点击重试复用相同 nonce
    sendBtn.click()
    await flushPromises()
    expect(sendSpy).toHaveBeenCalledTimes(2)
    expect(sendSpy.mock.calls[1]![1].nonce).toBe(firstNonce)

    // 切换账号后立即关闭并清除草稿
    session.account = { accountId: 'acc-2', member: { id: 'other', name: '乙' } } as AuthSession
    await flushPromises()
    expect(document.body.querySelector('[aria-label="未读消息预览与快捷回复"]')).toBeNull()
    wrapper.unmount()
  })

  it('支持直接标为已读与点击进入指定会话', async () => {
    vi.spyOn(im, 'messages').mockResolvedValue({ messages: [], reactions: [] })
    const readSpy = vi.spyOn(im, 'read').mockResolvedValue()
    const router = createTestRouter()
    await router.push('/todo')
    const { store } = seedUnreadConversations()
    vi.spyOn(store, 'refresh').mockResolvedValue()
    const wrapper = mount(SideNav, { global: { plugins: [router] } })

    await wrapper.get('[aria-label="消息，3 条未读"]').trigger('mouseenter')
    await vi.advanceTimersByTimeAsync(160)
    await flushPromises()

    const readButtons = Array.from(document.body.querySelectorAll<HTMLButtonElement>('.nav-chat-tool'))
      .filter((btn) => btn.textContent?.trim() === '标为已读')
    readButtons[0]!.click()
    await flushPromises()
    expect(readSpy).toHaveBeenCalledWith('room-latest', 5)

    const enterBtn = document.body.querySelector<HTMLButtonElement>('.nav-chat-link')!
    enterBtn.click()
    await flushPromises()
    expect(router.currentRoute.value.fullPath).toBe('/communication?room=room-latest')
    wrapper.unmount()
  })
})
