import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { flushPromises, mount } from '@vue/test-utils'
import { createMemoryHistory, createRouter } from 'vue-router'
import GlobalQuickShortcutsPanel from '@/components/settings/GlobalQuickShortcutsPanel.vue'
import AppLayout from '@/layouts/AppLayout.vue'
import CommunicationView from '@/views/CommunicationView.vue'
import type {
  DesktopCustomShortcutId,
  DesktopCustomShortcutState,
  DesktopShortcutsSaveResult,
} from '@/utils/desktopHost'
import type { AuthSession } from '@/api/auth'
import * as im from '@/api/conversations'
import { useConversations } from '@/stores/conversations'
import { useDataStore } from '@/stores/data'
import { useSessionStore } from '@/stores/session'
import { useUiStore } from '@/stores/ui'
import { seedDataStore } from './helpers/seedDataStore'

vi.mock('@/components/WaoLogo.vue', () => ({ default: { template: '<span />' } }))
vi.mock('@/components/ui/MarkdownEditor.vue', () => ({
  __esModule: true,
  default: { name: 'MarkdownEditor', template: '<div class="markdown-editor-stub" />' },
}))
vi.mock('@/components/task/TaskDrawer.vue', () => ({
  __esModule: true,
  default: { name: 'TaskDrawer', template: '<div class="task-drawer-stub" />' },
}))

function createDefaultDesktopShortcuts(): DesktopCustomShortcutState[] {
  return [
    {
      id: 'home',
      label: '快速打开 WAO 首页',
      description: '从任意应用唤起 WAO 主窗口并切换到首页',
      scope: 'global',
      scopeLabel: '全局',
      defaultShortcut: 'CommandOrControl+Shift+1',
      route: '/',
      shortcut: 'CommandOrControl+Shift+1',
    },
    {
      id: 'reading',
      label: '快速进入阅读状态',
      description: '从任意应用唤起 WAO 主窗口并进入阅读书房',
      scope: 'global',
      scopeLabel: '全局',
      defaultShortcut: 'CommandOrControl+Shift+2',
      route: '/reading',
      shortcut: 'CommandOrControl+Shift+2',
    },
    {
      id: 'chat_latest',
      label: '聊天滚动到最新消息',
      description: '在主窗口聊天页或独立聊天窗口内快速滚动到最新消息（仅聊天窗口内生效）',
      scope: 'chat_window',
      scopeLabel: '仅聊天窗口内',
      defaultShortcut: 'CommandOrControl+0',
      shortcut: 'CommandOrControl+0',
    },
  ]
}

function createDesktopHostStub(
  extra?: Partial<NonNullable<Window['waoDesktop']>>,
): NonNullable<Window['waoDesktop']> {
  return {
    last: '',
    status: '',
    details: vi.fn(),
    update: { phase: 'idle', version: '', notes: '', message: '' },
    restartUpdate: vi.fn(),
    bindUpdateGuard: vi.fn(),
    open: vi.fn(),
    taskRecord: vi.fn(),
    ...extra,
  }
}

beforeEach(() => {
  localStorage.clear()
  sessionStorage.clear()
  delete window.waoDesktop
  delete window.waoPendingChatJumpLatest
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  delete window.waoDesktop
  delete window.waoPendingChatJumpLatest
  document.body.replaceChildren()
  localStorage.clear()
  sessionStorage.clear()
})

describe('GlobalQuickShortcutsPanel 桌面端 3 项可自定义快捷键', () => {
  it('渲染 3 项与作用域徽标，支持录制暂停/恢复、保存、清空、单项与全部恢复默认及冲突错误提示', async () => {
    let state = createDefaultDesktopShortcuts()
    const cloneStates = (
      errors: Partial<Record<DesktopCustomShortcutId, string>> = {},
    ): DesktopCustomShortcutState[] =>
      state.map((item) => ({
        ...item,
        ...(errors[item.id] ? { error: errors[item.id] } : {}),
      }))

    const setRecordingPaused = vi.fn(async () => {})
    const save = vi.fn(
      async (
        patch: Partial<Record<DesktopCustomShortcutId, string>>,
      ): Promise<DesktopShortcutsSaveResult> => {
        if (patch.reading === 'CommandOrControl+Shift+1') {
          const msg = '与「快速打开 WAO 首页」快捷键（⌘ ⇧ 1）冲突'
          return {
            ok: false,
            items: cloneStates({ reading: msg }),
            errors: { reading: msg },
            message: msg,
          }
        }
        state = state.map((item) =>
          item.id in patch ? { ...item, shortcut: patch[item.id] ?? '' } : item,
        )
        return {
          ok: true,
          items: cloneStates(),
          errors: {},
          message: '',
        }
      },
    )
    const reset = vi.fn(
      async (id?: DesktopCustomShortcutId): Promise<DesktopShortcutsSaveResult> => {
        state = state.map((item) =>
          !id || item.id === id ? { ...item, shortcut: item.defaultShortcut } : item,
        )
        return {
          ok: true,
          items: cloneStates(),
          errors: {},
          message: '',
        }
      },
    )

    window.waoDesktop = createDesktopHostStub({
      desktopShortcuts: {
        read: () => cloneStates(),
        save,
        reset,
        setRecordingPaused,
      },
    })

    const wrapper = mount(GlobalQuickShortcutsPanel, { attachTo: document.body })
    await flushPromises()

    const rows = wrapper.findAll('.desktop-shortcut-item')
    expect(rows).toHaveLength(3)
    expect(rows.map((row) => row.attributes('data-desktop-shortcut-id'))).toEqual([
      'home',
      'reading',
      'chat_latest',
    ])

    // 作用域徽标核验
    const homeBadge = wrapper.get('[data-desktop-shortcut-id="home"] .scope-badge')
    const readingBadge = wrapper.get('[data-desktop-shortcut-id="reading"] .scope-badge')
    const chatBadge = wrapper.get('[data-desktop-shortcut-id="chat_latest"] .scope-badge')
    expect(homeBadge.text()).toBe('全局')
    expect(homeBadge.classes()).toContain('global')
    expect(readingBadge.text()).toBe('全局')
    expect(readingBadge.classes()).toContain('global')
    expect(chatBadge.text()).toBe('仅聊天窗口内')
    expect(chatBadge.classes()).toContain('chat-window')

    // 录制按键：开始调 setRecordingPaused(true)，Esc 取消调 setRecordingPaused(false)
    const homeBtn = wrapper.get('[aria-label="录制快速打开 WAO 首页快捷键"]')
    expect(homeBtn.text()).toBe('⌘ ⇧ 1')
    await homeBtn.trigger('click')
    expect(setRecordingPaused).toHaveBeenLastCalledWith(true)
    await homeBtn.trigger('keydown', { key: 'Escape' })
    await flushPromises()
    expect(setRecordingPaused).toHaveBeenLastCalledWith(false)

    // 录制保存新按键：保存结束后恢复 setRecordingPaused(false)
    setRecordingPaused.mockClear()
    await homeBtn.trigger('click')
    expect(setRecordingPaused).toHaveBeenCalledWith(true)
    await homeBtn.trigger('keydown', { code: 'Digit3', key: '3', metaKey: true, shiftKey: true })
    await flushPromises()
    expect(save).toHaveBeenCalledWith({ home: 'CommandOrControl+Shift+3' })
    expect(setRecordingPaused).toHaveBeenLastCalledWith(false)
    expect(homeBtn.text()).toBe('⌘ ⇧ 3')

    // 冲突错误提示展示
    const readingBtn = wrapper.get('[aria-label="录制快速进入阅读状态快捷键"]')
    await readingBtn.trigger('click')
    await readingBtn.trigger('keydown', { code: 'Digit1', key: '1', metaKey: true, shiftKey: true })
    await flushPromises()
    expect(wrapper.get('[data-desktop-shortcut-id="reading"] .row-error').text()).toContain(
      '与「快速打开 WAO 首页」快捷键（⌘ ⇧ 1）冲突',
    )
    expect(setRecordingPaused).toHaveBeenLastCalledWith(false)

    // 清空/停用聊天跳最新快捷键
    const chatBtn = wrapper.get('[aria-label="录制聊天滚动到最新消息快捷键"]')
    expect(chatBtn.text()).toBe('⌘ 0')
    await wrapper.get('[aria-label="清空聊天滚动到最新消息快捷键"]').trigger('click')
    await flushPromises()
    expect(save).toHaveBeenLastCalledWith({ chat_latest: '' })
    expect(chatBtn.text()).toContain('未启用')

    // 单项恢复默认
    await wrapper.get('[aria-label="恢复聊天滚动到最新消息默认"]').trigger('click')
    await flushPromises()
    expect(reset).toHaveBeenLastCalledWith('chat_latest')
    expect(chatBtn.text()).toBe('⌘ 0')

    // 全部恢复默认（恢复之前修改的 home）
    const resetAllBtn = wrapper
      .findAll('.desktop-shortcuts-section button')
      .find((btn) => btn.text().includes('恢复全部默认'))!
    await resetAllBtn.trigger('click')
    await flushPromises()
    expect(reset).toHaveBeenLastCalledWith()
    expect(homeBtn.text()).toBe('⌘ ⇧ 1')

    // 卸载时若处于录制中，必须调用 setRecordingPaused(false)
    setRecordingPaused.mockClear()
    await chatBtn.trigger('click')
    expect(setRecordingPaused).toHaveBeenLastCalledWith(true)
    wrapper.unmount()
    await flushPromises()
    expect(setRecordingPaused).toHaveBeenLastCalledWith(false)
  })

  it('纯浏览器无 desktopShortcuts 时优雅隐藏桌面端 3 项区块且不报错', async () => {
    const wrapper = mount(GlobalQuickShortcutsPanel)
    await flushPromises()
    expect(wrapper.find('.desktop-shortcuts-section').exists()).toBe(false)
    expect(wrapper.findAll('.desktop-shortcut-item')).toHaveLength(0)
    expect(wrapper.findAll('.shortcut-item')).toHaveLength(7)
    wrapper.unmount()
  })
})

describe('AppLayout wao-local-quick 响应 home 与 reading 路由', () => {
  function createAppRouter() {
    return createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/', name: 'home', meta: { module: 'home' }, component: { template: '<div />' } },
        {
          path: '/reading',
          name: 'reading',
          meta: { module: 'knowledge' },
          component: { template: '<div />' },
        },
        {
          path: '/todo',
          name: 'todo',
          meta: { module: 'todo' },
          component: { template: '<div />' },
        },
        { path: '/:pathMatch(.*)*', component: { template: '<div />' } },
      ],
    })
  }

  it('收到 home / reading 载荷时导航到目标路由并调用 syncActiveModule', async () => {
    setActivePinia(createPinia())
    seedDataStore()
    vi.spyOn(useDataStore(), 'hydrate').mockResolvedValue(undefined as never)

    const syncActiveModule = vi.fn()
    vi.stubGlobal('waoDesktop', createDesktopHostStub({ syncActiveModule }))

    const router = createAppRouter()
    await router.push('/todo')
    await router.isReady()

    const wrapper = mount(AppLayout, {
      global: {
        plugins: [router],
        stubs: {
          TaskDrawer: true,
          NewTaskModal: true,
          NewProjectModal: true,
          QuickNoteModal: true,
          GlobalSearch: true,
          ShortcutsHelp: true,
          Celebration: true,
          NotificationCenter: true,
          FloatingChat: true,
          RouterView: true,
          PageSectionNav: { template: '<div class="page-section-nav-stub" />' },
        },
      },
    })

    const ui = useUiStore()
    ui.openSearch()
    ui.toggleHelp()

    window.dispatchEvent(
      new CustomEvent('wao-local-quick', {
        detail: { kind: 'reading', route: '/reading', floating: false },
      }),
    )
    await flushPromises()
    expect(router.currentRoute.value.path).toBe('/reading')
    expect(ui.searchOpen).toBe(false)
    expect(ui.helpOpen).toBe(false)
    expect(syncActiveModule).toHaveBeenLastCalledWith({
      module: 'knowledge',
      path: '/reading',
    })

    window.dispatchEvent(
      new CustomEvent('wao-local-quick', {
        detail: { kind: 'home', route: '/', floating: false },
      }),
    )
    await flushPromises()
    expect(router.currentRoute.value.path).toBe('/')
    expect(syncActiveModule).toHaveBeenLastCalledWith({
      module: 'home',
      path: '/',
    })

    wrapper.unmount()
  })
})

describe('CommunicationView wao-chat-jump-latest 与 waoPendingChatJumpLatest 兼容回归', () => {
  const sampleRoom: im.Room = {
    id: 'room-1',
    direct: false,
    ownerId: 'other',
    lastSeq: 12,
    updatedAt: '2026-12-30T10:00:00Z',
    joinedSeq: 0,
    readSeq: 12,
    pinned: false,
    muted: false,
    preview: '最新一条消息',
    unread: 0,
    manualUnread: false,
    completed: false,
    title: '联调群',
  }

  function setupChatEnv() {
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
    Element.prototype.scrollIntoView = vi.fn()

    const session = useSessionStore()
    session.account = {
      accountId: 'acc-1',
      member: { id: 'me', name: '我' },
    } as AuthSession
    const store = useConversations()
    store.ready = true
    store.state = {
      rooms: [sampleRoom],
      people: [
        { roomId: 'room-1', memberId: 'me', name: '我', joinedSeq: 0, readSeq: 12 },
        { roomId: 'room-1', memberId: 'other', name: '同事', joinedSeq: 0, readSeq: 12 },
      ],
      calls: [],
    }

    vi.spyOn(im, 'inbox').mockImplementation(async () => store.state)
    vi.spyOn(im, 'messages').mockResolvedValue({ messages: [], reactions: [] })
    vi.spyOn(im, 'contacts').mockResolvedValue([])
    vi.spyOn(im, 'read').mockResolvedValue()
    vi.spyOn(im, 'filteredRooms').mockResolvedValue([])
  }

  function createChatRouter() {
    return createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/', name: 'home', component: { template: '<div />' }, meta: { module: 'home' } },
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

  it('主窗口聊天页收到 wao-chat-jump-latest 时消费事件并滚动到最新消息', async () => {
    setupChatEnv()
    const jumpToLatest = vi.fn()
    const focusComposer = vi.fn(async () => {})
    const router = createChatRouter()
    await router.push('/communication?room=room-1')
    await router.isReady()

    const wrapper = mount(CommunicationView, {
      attachTo: document.body,
      global: {
        plugins: [router],
        stubs: {
          RoomThread: {
            template: '<div class="room-thread-stub" />',
            methods: { jumpToLatest, focusComposer, reopenMessage: vi.fn() },
          },
          ContextActionMenu: { template: '<div />' },
        },
      },
    })
    await flushPromises()

    window.waoPendingChatJumpLatest = true
    window.dispatchEvent(new CustomEvent('wao-chat-jump-latest'))
    await flushPromises()

    expect(window.waoPendingChatJumpLatest).toBeUndefined()
    expect(jumpToLatest).toHaveBeenCalledTimes(1)
    expect(focusComposer).toHaveBeenCalledWith({ showMessages: true })

    wrapper.unmount()
  })

  it('独立聊天窗口挂载前存在 window.waoPendingChatJumpLatest 时，挂载后立即消费并跳最新', async () => {
    setupChatEnv()
    const jumpToLatest = vi.fn()
    const focusComposer = vi.fn(async () => {})
    const router = createChatRouter()
    await router.push('/communication/window?room=room-1')
    await router.isReady()

    window.waoPendingChatJumpLatest = true
    const wrapper = mount(CommunicationView, {
      attachTo: document.body,
      global: {
        plugins: [router],
        stubs: {
          RoomThread: {
            template: '<div class="room-thread-stub" />',
            methods: { jumpToLatest, focusComposer, reopenMessage: vi.fn() },
          },
          ContextActionMenu: { template: '<div />' },
        },
      },
    })
    await flushPromises()

    expect(window.waoPendingChatJumpLatest).toBeUndefined()
    expect(jumpToLatest).toHaveBeenCalledTimes(1)
    expect(focusComposer).toHaveBeenCalledWith({ showMessages: true })

    wrapper.unmount()
  })
})
