import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import * as im from '@/api/conversations'
import type { AuthSession } from '@/api/auth'
import SideNav from '@/components/nav/SideNav.vue'
import CommunicationView from '@/views/CommunicationView.vue'
import { useConversations } from '@/stores/conversations'
import { useConversationOutbox } from '@/stores/conversationOutbox'
import { clearToasts, runToastAction, useToastHost } from '@/composables/toast'
import { useDataStore } from '@/stores/data'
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
      { path: '/knowledge', component: { template: '<div />' }, meta: { module: 'knowledge' } },
      { path: '/notes', component: { template: '<div />' }, meta: { module: 'notes' } },
      { path: '/todo', component: { template: '<div />' }, meta: { module: 'todo' } },
      { path: '/communication', name: 'communication', component: { template: '<div />' }, meta: { module: 'communication' } },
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
    sessionStorage.clear()
    clearToasts()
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
    vi.unstubAllGlobals()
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

  it.each([true, false])('快捷发送悬浮框彻底移除「提醒喝水」入口（有未读 %s）', async (unread) => {
    const router = createTestRouter()
    await router.push('/todo')
    const { store } = seedUnreadConversations()
    if (!unread) {
      store.state = { ...store.state, rooms: store.state.rooms.map((room) => ({ ...room, unread: 0 })) }
    }
    vi.spyOn(im, 'messages').mockResolvedValue({ messages: [], reactions: [] })
    vi.spyOn(im, 'inbox').mockImplementation(async () => store.state)
    const wrapper = mount(SideNav, { global: { plugins: [router] } })
    try {
      await wrapper.get(unread ? '[aria-label="消息，3 条未读"]' : '[aria-label="消息"]').trigger('mouseenter')
      await vi.advanceTimersByTimeAsync(180)
      await flushPromises()
      const dialog = document.querySelector<HTMLElement>('.nav-quick-popover[data-active]')!
      expect(dialog).not.toBeNull()
      expect(dialog.querySelectorAll('.nav-chat-water')).toHaveLength(0)
      expect(dialog.textContent).not.toContain('提醒喝水')
    } finally {
      wrapper.unmount()
    }
  })

  it('快捷发送悬浮框过滤已屏蔽（muted）与已完成（completed）会话，全部过滤后不弹出', async () => {
    const router = createTestRouter()
    await router.push('/todo')
    const { store } = seedUnreadConversations()
    store.state = {
      ...store.state,
      rooms: [
        ...store.state.rooms.map((room) => ({ ...room, unread: 0 })),
        {
          id: 'room-muted',
          direct: false,
          title: '消息通知群',
          ownerId: 'other',
          lastSeq: 12,
          updatedAt: '2026-12-10T12:00:00Z',
          joinedSeq: 0,
          readSeq: 12,
          pinned: false,
          muted: true,
          preview: '通知',
          unread: 0,
        },
        {
          id: 'room-completed',
          direct: false,
          title: '项目设置成员验收（临时）',
          ownerId: 'other',
          lastSeq: 15,
          updatedAt: '2026-12-10T12:30:00Z',
          joinedSeq: 0,
          readSeq: 15,
          pinned: false,
          muted: false,
          completed: true,
          preview: '已归档',
          unread: 0,
        },
      ],
    }
    const wrapper = mount(SideNav, { global: { plugins: [router] } })
    try {
      await wrapper.get('[aria-label="消息"]').trigger('mouseenter')
      await vi.advanceTimersByTimeAsync(160)
      await flushPromises()
      const dialog = document.body.querySelector<HTMLElement>('[aria-label="最近会话与快捷发送"]')!
      expect(dialog).not.toBeNull()
      const names = [...dialog.querySelectorAll('.nav-chat-room-name')].map((el) => el.textContent?.trim())
      expect(names).toEqual(['娃弟', '产品群'])
      expect(names).not.toContain('消息通知群')
      expect(names).not.toContain('项目设置成员验收（临时）')

      // 当所有会话都被屏蔽或完成时，悬停不再弹出浮层
      store.state = {
        ...store.state,
        rooms: store.state.rooms.map((room) => ({ ...room, completed: true })),
      }
      await flushPromises()
      expect(document.body.querySelector('.nav-quick-popover[data-active]')).toBeNull()
    } finally {
      wrapper.unmount()
    }
  })

  it('自我对话（self 会话）复用本人头像、本人姓名与「我」徽标，不再显示「私聊」', async () => {
    const router = createTestRouter()
    await router.push('/todo')
    const { session, store } = seedUnreadConversations()
    session.account = { accountId: 'acc-1', member: { id: 'me', name: '娃哥' } } as AuthSession
    store.state = {
      ...store.state,
      rooms: [
        {
          id: 'room-self',
          direct: true,
          isSelfChat: true,
          title: '',
          ownerId: 'me',
          lastSeq: 2,
          updatedAt: '2026-12-10T13:00:00Z',
          joinedSeq: 0,
          readSeq: 2,
          pinned: false,
          muted: false,
          preview: '记一条灵感',
          unread: 0,
        },
        ...store.state.rooms.map((room) => ({ ...room, unread: 0 })),
      ],
      people: [
        ...store.state.people,
        {
          roomId: 'room-self',
          memberId: 'me',
          name: '娃哥',
          avatarVersion: 7,
          joinedSeq: 0,
          readSeq: 2,
        },
      ],
    }
    vi.spyOn(store, 'resolveAvatar').mockImplementation((url) => url)
    const wrapper = mount(SideNav, { global: { plugins: [router] } })
    try {
      await wrapper.get('[aria-label="消息"]').trigger('mouseenter')
      await vi.advanceTimersByTimeAsync(160)
      await flushPromises()
      const dialog = document.body.querySelector<HTMLElement>('[aria-label="最近会话与快捷发送"]')!
      const selfRow = dialog.querySelectorAll<HTMLElement>('.nav-chat-room')[0]!
      expect(selfRow.querySelector('.nav-chat-room-name')?.textContent?.trim()).toBe('娃哥')
      expect(selfRow.querySelector('.nav-chat-self-badge')?.textContent?.trim()).toBe('我')
      expect(selfRow.textContent).not.toContain('私聊')
      expect(selfRow.querySelector('.nav-chat-avatar img')?.getAttribute('src')).toContain('/api/conversations/avatars/me?v=7')
    } finally {
      wrapper.unmount()
    }
  })

  it('零未读时可选最近会话发消息，新未读不切走输入也不被标为已读', async () => {
    const router = createTestRouter()
    await router.push('/todo')
    const { store } = seedUnreadConversations()
    store.state = {
      ...store.state,
      rooms: store.state.rooms.map((room) => ({ ...room, unread: 0, readSeq: room.lastSeq })),
    }
    const detail = vi.spyOn(im, 'messages')
    const send = vi.spyOn(im, 'send').mockResolvedValue(9)
    const read = vi.spyOn(im, 'read').mockResolvedValue()
    vi.spyOn(im, 'inbox').mockImplementation(async () => store.state)
    const wrapper = mount(SideNav, { global: { plugins: [router] } })
    await wrapper.get('[aria-label="消息"]').trigger('mouseenter')
    await vi.advanceTimersByTimeAsync(160)
    const dialog = document.body.querySelector<HTMLElement>('[aria-label="最近会话与快捷发送"]')!
    expect(dialog.textContent).not.toContain('标为已读')
    expect(dialog.querySelector('[data-reply-input="room-latest"]')).not.toBeNull()
    expect(detail).not.toHaveBeenCalled()
    dialog.querySelector<HTMLButtonElement>('[title="发送给 产品群"]')!.click()
    await flushPromises()
    const input = dialog.querySelector<HTMLTextAreaElement>('[data-reply-input="room-older"]')!
    expect(document.activeElement).toBe(input)
    input.value = '整理好了'
    input.dispatchEvent(new Event('input'))
    store.state = {
      ...store.state,
      rooms: store.state.rooms.map((room, idx) => (idx === 1 ? { ...room, unread: 1 } : room)),
    }
    await flushPromises()
    expect(document.activeElement).toBe(input)
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    await flushPromises()
    expect(send.mock.calls[0]?.[0]).toBe('room-older')
    expect(send.mock.calls[0]?.[1]).toMatchObject({ body: '整理好了' })
    expect(read).not.toHaveBeenCalled()
    expect(store.unread).toBe(1)
    expect(router.currentRoute.value.path).toBe('/todo')
    wrapper.unmount()
  })

  it('悬停快捷任务不抢焦点，收起保留草稿，保存失败后原地重试到个人收集箱', async () => {
    const router = createTestRouter()
    await router.push('/')
    seedUnreadConversations()
    const data = useDataStore()
    const add = vi.spyOn(data, 'addTask')
      .mockRejectedValueOnce(new Error('暂时断网'))
      .mockResolvedValueOnce({ persisted: true, task: data.tasks[0]! })
    const wrapper = mount(SideNav, { attachTo: document.body, global: { plugins: [router] } })
    try {
      const button = wrapper.get('[aria-label="待办"]')
      await button.trigger('mouseenter')
      await vi.advanceTimersByTimeAsync(160)
      const input = () => document.querySelector<HTMLInputElement>('[aria-label="快捷任务名称"]')!
      expect(input()).toBeTruthy()
      expect(document.activeElement).not.toBe(input())
      input().value = '准备演示'
      input().dispatchEvent(new Event('input'))
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
      await flushPromises()
      expect(input()).toBeNull()
      await button.trigger('keydown', { key: 'ArrowDown' })
      expect(document.activeElement).toBe(input())
      expect(input().value).toBe('准备演示')
      for (const attempt of [1, 2]) {
        input().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
        await flushPromises()
        if (attempt === 1) expect(document.querySelector('[role=alert]')?.textContent).toContain('暂时断网')
      }
      expect(add.mock.calls[0]?.[0]).toMatchObject({ title: '准备演示', owner: 'me', project: '', pr: 'P2' })
      expect(add.mock.calls[1]?.[1]).toBe(add.mock.calls[0]?.[1])
      expect(input()).toBeNull()
      expect(router.currentRoute.value.path).toBe('/')
    } finally { wrapper.unmount() }
  })

  it('知识库主入口只导航，任意页面悬停和方向键都不打开快写框', async () => {
    const router = createTestRouter()
    await router.push('/')
    seedUnreadConversations()
    const wrapper = mount(SideNav, { attachTo: document.body, global: { plugins: [router] } })
    try {
      expect(wrapper.find('[aria-label="小记"]').exists()).toBe(false)
      const button = wrapper.get('[aria-label="知识库"]')
      await button.trigger('mouseenter')
      await vi.advanceTimersByTimeAsync(160)
      await button.trigger('keydown', {key:'ArrowDown'})
      expect(document.querySelector('.nav-quick-popover[data-active]')).toBeNull()
      await button.trigger('click')
      await flushPromises()
      expect(router.currentRoute.value.path).toBe('/knowledge')
      await flushPromises()
      expect(button.attributes('aria-current')).toBe('page')
      await button.trigger('mouseenter')
      await button.trigger('keydown', { key: 'ArrowDown' })
      await vi.advanceTimersByTimeAsync(160)
      expect(document.querySelector('.nav-quick-popover[data-active]')).toBeNull()
      expect(button.attributes('aria-haspopup')).toBeUndefined()
    } finally { wrapper.unmount() }
  })

  it.each([['微笑', 'SMILE'], ['我来了（闲了）', 'WAO_HERE']])(
    '快捷回复用%s替换选区，截图回传只添加一次，按发送前不会投递', async (label, key) => {
    stubPreviews()
    const router = createTestRouter()
    await router.push('/')
    const { store } = seedUnreadConversations()
    vi.spyOn(im, 'messages').mockResolvedValue({ messages: [], reactions: [] })
    vi.spyOn(im, 'inbox').mockImplementation(async () => store.state)
    vi.spyOn(im, 'read').mockResolvedValue()
    const send = vi.spyOn(im, 'send').mockResolvedValue(6)
    const image = new File(['demo'], '截图.png', { type: 'image/png' })
    vi.stubGlobal('waoCaptureChat', async (_: string, __: unknown, accept: (file: File) => string) => {
      expect(accept(image)).toBe('')
      return image
    })
    const wrapper = mount(SideNav, { global: { plugins: [router] } })
    try {
      await wrapper.get('[aria-label="消息，3 条未读"]').trigger('mouseenter')
      await vi.advanceTimersByTimeAsync(160)
      const input = document.querySelector<HTMLTextAreaElement>('.nav-chat-input')!
      input.value = '前中后'
      input.dispatchEvent(new Event('input'))
      input.setSelectionRange(1, 2)
      document.querySelector<HTMLButtonElement>('[aria-label="表情"]')!.click()
      await vi.dynamicImportSettled()
      document.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)!.click()
      await flushPromises()
      expect(document.querySelector(`[data-chat-emoji="${key}"]`)).toBeTruthy()
      expect(document.querySelector('.im-emoji-picker')).toBeNull()
      document.querySelector<HTMLButtonElement>('[aria-label="截图"]')!.click()
      await flushPromises()
      expect(document.querySelectorAll('.nav-chat-photo')).toHaveLength(1)
      expect(send).not.toHaveBeenCalled()
      document.querySelector<HTMLButtonElement>('.nav-chat-send')!.click()
      await flushPromises()
      expect(send).toHaveBeenCalledWith('room-latest', expect.objectContaining({
        body: `前[${label}]后`, richBody: expect.stringContaining(`data-chat-emoji="${key}"`),
      }), [image])
    } finally { wrapper.unmount() }
  })

  it('空粘贴事件回读剪贴板，保留普通文字粘贴，切换会话丢弃迟到的截图', async () => {
    stubPreviews()
    const router = createTestRouter()
    await router.push('/')
    const { store } = seedUnreadConversations()
    for (const room of store.state.rooms) room.unread = 0
    const read = vi.fn().mockResolvedValue([{ types: ['image/png'], getType: async () => new Blob(['image']) }])
    vi.stubGlobal('navigator', { clipboard: { read }, platform: 'MacIntel', userAgent: 'test' })
    const wrapper = mount(SideNav, { global: { plugins: [router] } })
    try {
      await wrapper.get('[aria-label="消息"]').trigger('mouseenter')
      await vi.advanceTimersByTimeAsync(160)
      function paste(text: string) {
        const event = new Event('paste', { bubbles: true, cancelable: true })
        Object.defineProperty(event, 'clipboardData', { value: { getData: () => text } })
        document.querySelector('.nav-chat-input')!.dispatchEvent(event)
        return event.defaultPrevented
      }
      expect(paste('普通文字')).toBe(false)
      expect(read).not.toHaveBeenCalled()
      expect(paste('')).toBe(true)
      await flushPromises()
      expect(document.querySelectorAll('.nav-chat-photo')).toHaveLength(1)
      let finish!: (value: unknown[]) => void
      read.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
      document.querySelector<HTMLButtonElement>('[aria-label="粘贴图片"]')!.click()
      document.querySelector<HTMLButtonElement>('[title="发送给 产品群"]')!.click()
      await flushPromises()
      finish([{ types: ['image/png'], getType: async () => new Blob(['image']) }])
      await flushPromises()
      expect(document.querySelector('.nav-chat-photo')).toBeNull()
    } finally { wrapper.unmount() }
  })

  function stubPreviews() {
    vi.stubGlobal('URL', class extends URL {
      static override createObjectURL = vi.fn(() => 'blob:quick-preview')
      static override revokeObjectURL = vi.fn()
    })
  }

  it('可粘贴纯图片，切换会话及重新打开保留草稿，失败后带原图重试且不标已读', async () => {
    stubPreviews()
    const router = createTestRouter()
    await router.push('/todo')
    const { store } = seedUnreadConversations()
    for (const room of store.state.rooms) room.unread = 0
    const send = vi.spyOn(im, 'send').mockRejectedValueOnce(new Error('上传中断')).mockResolvedValue(6)
    const read = vi.spyOn(im, 'read').mockResolvedValue()
    vi.spyOn(im, 'inbox').mockImplementation(async () => store.state)
    const wrapper = mount(SideNav, { global: { plugins: [router] } })
    const open = async () => {
      await wrapper.get('[aria-label="消息"]').trigger('mouseenter')
      await vi.advanceTimersByTimeAsync(160)
      await flushPromises()
    }
    await open()
    const input = document.querySelector<HTMLTextAreaElement>('[data-reply-input="room-latest"]')!
    const image = new File(['demo'], '截图.png', { type: 'image/png' })
    const paste = new Event('paste', { bubbles: true, cancelable: true })
    Object.defineProperty(paste, 'clipboardData', { value: { items: [{ kind: 'file', getAsFile: () => image }] } })
    input.dispatchEvent(paste)
    await flushPromises()
    expect(paste.defaultPrevented).toBe(true)
    expect(document.querySelector('.nav-chat-photo img')?.getAttribute('alt')).toBe(image.name)
    document.querySelector<HTMLButtonElement>('[title="发送给 产品群"]')!.click()
    await flushPromises()
    expect(document.querySelector('.nav-chat-photo')).toBeNull()
    expect(document.querySelector<HTMLButtonElement>('.nav-chat-send')!.disabled).toBe(true)
    document.querySelector<HTMLButtonElement>('[title="发送给 娃弟"]')!.click()
    await flushPromises()
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    await flushPromises()
    expect(URL.revokeObjectURL).toHaveBeenCalled()
    await open()
    expect(document.querySelector('.nav-chat-photo img')).toBeTruthy()
    document.querySelector<HTMLButtonElement>('.nav-chat-send')!.click()
    await flushPromises()
    expect(send).toHaveBeenCalledWith('room-latest', { body: '', nonce: expect.any(String) }, [image])
    const alert = useToastHost().items.find(item => item.text.includes('上传中断'))!
    await runToastAction(alert.id)
    await flushPromises()
    expect(send.mock.calls[1]).toEqual(send.mock.calls[0])
    expect(read).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('快捷发送限制图片数量，重新加入会话后清空原有图文草稿', async () => {
    stubPreviews()
    const router = createTestRouter()
    await router.push('/todo')
    const { store } = seedUnreadConversations()
    for (const room of store.state.rooms) room.unread = 0
    vi.spyOn(im, 'inbox').mockImplementation(async () => store.state)
    const wrapper = mount(SideNav, { global: { plugins: [router] } })
    await wrapper.get('[aria-label="消息"]').trigger('mouseenter')
    await vi.advanceTimersByTimeAsync(160)
    await flushPromises()
    const input = document.querySelector<HTMLTextAreaElement>('.nav-chat-input')!
    input.value = '旧草稿'
    input.dispatchEvent(new Event('input'))
    const image = new File(['demo'], '截图.png', { type: 'image/png' })
    for (const count of [1, 20]) {
      const drop = new Event('drop', { bubbles: true, cancelable: true })
      Object.defineProperty(drop, 'dataTransfer', { value: { files: Array(count).fill(image) } })
      input.dispatchEvent(drop)
    }
    await flushPromises()
    expect(document.querySelector('.nav-chat-error')?.textContent).toContain('20 个附件')
    expect(document.querySelectorAll('.nav-chat-photo')).toHaveLength(1)
    store.state = {
      ...store.state,
      rooms: store.state.rooms.map((room) => ({ ...room, joinedSeq: 5 })),
    }
    await flushPromises()
    expect(document.querySelector('.nav-chat-photo')).toBeNull()
    expect(input.value).toBe('')
    expect(document.querySelector<HTMLButtonElement>('.nav-chat-send')!.disabled).toBe(true)
    wrapper.unmount()
  })

  it('未读回复支持选择、拖入和移除图片，过滤无效附件后随文字发送', async () => {
    stubPreviews()
    const router = createTestRouter()
    await router.push('/todo')
    const { store } = seedUnreadConversations()
    vi.spyOn(im, 'inbox').mockImplementation(async () => store.state)
    vi.spyOn(im, 'messages').mockResolvedValue({ messages: [], reactions: [] })
    const send = vi.spyOn(im, 'send').mockResolvedValue(6)
    const read = vi.spyOn(im, 'read').mockResolvedValue()
    const wrapper = mount(SideNav, { global: { plugins: [router] } })
    await wrapper.get('[aria-label="消息，3 条未读"]').trigger('mouseenter')
    await vi.advanceTimersByTimeAsync(160)
    await flushPromises()
    const input = document.querySelector<HTMLTextAreaElement>('.nav-chat-input')!
    const picker = document.querySelector<HTMLInputElement>('.nav-chat-attach input')!
    const pick = (files: File[]) => {
      Object.defineProperty(picker, 'files', { value: files, configurable: true })
      picker.dispatchEvent(new Event('change'))
    }
    pick([new File(['text'], 'file.txt')])
    await flushPromises()
    expect(document.querySelector('.nav-chat-error')?.textContent).toContain('PNG')
    const image = new File(['demo'], '插图.jpg', { type: 'image/jpeg' })
    pick([image, new File(['x'], '删除.png')])
    await flushPromises()
    expect(document.querySelector('.nav-chat-error')).toBeNull()
    document.querySelector<HTMLButtonElement>('[aria-label="移除图片 删除.png"]')!.click()
    const extra = new File(['extra'], '附件.png', { type: 'image/png' })
    const drop = new Event('drop', { bubbles: true, cancelable: true })
    Object.defineProperty(drop, 'dataTransfer', { value: { files: [extra] } })
    input.dispatchEvent(drop)
    input.value = '附图'
    input.dispatchEvent(new Event('input'))
    await flushPromises()
    expect(document.querySelectorAll('.nav-chat-photo')).toHaveLength(2)
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    await flushPromises()
    expect(send).toHaveBeenCalledWith('room-latest', { body: '附图', nonce: expect.any(String) }, [image, extra])
    expect(read).toHaveBeenCalledWith('room-latest', 5)
    wrapper.unmount()
  })

  it('快捷回复在慢响应下马上让出输入区，确认后再同步已读，输入法组合态不误发送', async () => {
    vi.spyOn(im, 'messages').mockResolvedValue({ messages: [], reactions: [] })
    let confirm!: (seq: number) => void
    const sendSpy = vi.spyOn(im, 'send').mockReturnValue(new Promise(resolve => { confirm = resolve }))
    const readSpy = vi.spyOn(im, 'read').mockResolvedValue()
    const router = createTestRouter()
    await router.push('/todo')
    const { store } = seedUnreadConversations()
    vi.spyOn(im, 'inbox').mockImplementation(async () => store.state)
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
    expect(readSpy).not.toHaveBeenCalled()
    expect(wrapper.find('[aria-label="消息，1 条未读"]').exists()).toBe(true)
    expect(document.body.querySelector('[data-reply-input="room-latest"]')).toBeNull()
    expect(document.body.querySelector('[data-reply-input="room-older"]')).not.toBeNull()
    expect(useConversationOutbox().entries[0]).toMatchObject({ status: 'sending' })
    expect(router.currentRoute.value.path).toBe('/todo')

    // 新到的一条消息不在快捷回复所确认的序号范围内。
    store.state = {
      ...store.state,
      rooms: store.state.rooms.map((room, idx) =>
        idx === 1 ? { ...room, lastSeq: 7, latestUnreadSeq: 7, unread: 3 } : room,
      ),
    }
    confirm(6)
    await flushPromises()
    expect(readSpy).toHaveBeenCalledWith('room-latest', 5)
    expect(store.visibleRooms[1]!.latestUnreadSeq).toBe(7)
    expect(store.visibleRooms[1]!.unread).toBeGreaterThan(0)
    wrapper.unmount()
  })

  it('后台发送失败恢复红点并保留原消息，失败提示可以用同一 nonce 重试', async () => {
    vi.spyOn(im, 'messages').mockResolvedValue({ messages: [], reactions: [] })
    const sendSpy = vi
      .spyOn(im, 'send')
      .mockRejectedValueOnce(new Error('网络超时'))
      .mockResolvedValueOnce(6)
    vi.spyOn(im, 'read').mockResolvedValue()
    const router = createTestRouter()
    await router.push('/todo')
    const { session, store } = seedUnreadConversations()
    vi.spyOn(im, 'inbox').mockImplementation(async () => store.state)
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
    document.body.querySelector<HTMLButtonElement>('.nav-chat-send')!.click()
    await flushPromises()

    expect(wrapper.find('[aria-label="消息，3 条未读"]').exists()).toBe(true)
    const failed = useConversationOutbox().entries[0]!
    expect(failed).toMatchObject({ status: 'failed', draft: { body: '重试内容' } })
    const alert = useToastHost().items.find(item => item.text.includes('网络超时'))!
    expect(alert.action?.label).toBe('重试发送')
    await runToastAction(alert.id)
    await flushPromises()
    expect(sendSpy).toHaveBeenCalledTimes(2)
    expect(sendSpy.mock.calls[1]![1].nonce).toBe(failed.draft.nonce)

    session.account = { accountId: 'acc-2', member: { id: 'other', name: '乙' } } as AuthSession
    await flushPromises()
    expect(document.body.querySelector('[aria-label="未读消息预览与快捷回复"]')).toBeNull()
    expect(useConversationOutbox().entries).toEqual([])
    wrapper.unmount()
  })

  it('点开另一个会话时两个入口的未读数立即更新，回执失败后恢复其未读', async () => {
    vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
    const { store } = seedUnreadConversations()
    vi.spyOn(im, 'inbox').mockImplementation(async () => store.state)
    let fail!: (error: Error) => void
    const read = vi.spyOn(im, 'read').mockReturnValue(new Promise((_, reject) => { fail = reject }))
    const router = createTestRouter()
    await router.push('/communication')
    const wrapper = mount(CommunicationView, {
      global: { plugins: [router], stubs: { RoomThread: true } },
    })
    await flushPromises()

    const older = wrapper.findAll('.im-contact').find(item => item.text().includes('产品群'))!
    expect(older.find('.im-badge').text()).toBe('1')
    await older.trigger('click')
    expect(read).toHaveBeenCalledWith('room-older', 8)
    expect(older.find('.im-badge').exists()).toBe(false)
    expect(store.unread).toBe(2)

    fail(new Error('暂时断网'))
    await flushPromises()
    expect(older.find('.im-badge').text()).toBe('1')
    expect(store.unread).toBe(3)
    wrapper.unmount()
  })

  it('支持直接标为已读与点击进入指定会话', async () => {
    vi.spyOn(im, 'messages').mockResolvedValue({ messages: [], reactions: [] })
    const readSpy = vi.spyOn(im, 'read').mockResolvedValue()
    const router = createTestRouter()
    await router.push('/todo')
    const { store } = seedUnreadConversations()
    vi.spyOn(im, 'inbox').mockImplementation(async () => store.state)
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
    expect(router.currentRoute.value.fullPath).toBe('/communication?room=room-older')
    wrapper.unmount()
  })

  it('房间全部消息被删空（preview 为 null 且 unread 为 0）时不误显示「新消息」', async () => {
    vi.spyOn(im, 'messages').mockResolvedValue({ messages: [], reactions: [] })
    const router = createTestRouter()
    await router.push('/todo')
    const { store } = seedUnreadConversations()
    store.state = {
      ...store.state,
      rooms: [
        {
          id: 'room-empty',
          direct: true,
          title: '娃弟',
          ownerId: 'wadi',
          lastSeq: 0,
          updatedAt: '2026-12-10T11:00:00Z',
          joinedSeq: 0,
          readSeq: 0,
          pinned: false,
          muted: false,
          manualUnread: true,
          preview: null,
          unread: 0,
        },
      ],
    }
    const wrapper = mount(SideNav, { global: { plugins: [router] } })
    try {
      await wrapper.get('[aria-label="消息，1 条未读"]').trigger('mouseenter')
      await vi.advanceTimersByTimeAsync(160)
      await flushPromises()
      const popover = document.body.querySelector('[aria-label="未读消息预览与快捷回复"]')!
      expect(popover).not.toBeNull()
      expect(popover.querySelector('.nav-chat-messages')).toBeNull()
      expect(popover.textContent).not.toContain('新消息')
    } finally {
      wrapper.unmount()
    }
  })
})
