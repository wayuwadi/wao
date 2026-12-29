import { describe, expect, it, vi, beforeEach } from 'vitest'
import { mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import { nextTick } from 'vue'
import SideNav from '@/components/nav/SideNav.vue'
import CommunicationView from '@/views/CommunicationView.vue'
import RoomThread from '@/components/chat/RoomThread.vue'
import TodoListHeader from '@/components/todo/TodoListHeader.vue'
import KnowledgeUnifiedTabBar from '@/components/knowledge/KnowledgeUnifiedTabBar.vue'
import FloatingModuleShell from '@/components/floating/FloatingModuleShell.vue'
import PaneResizeHandle from '@/components/ui/PaneResizeHandle.vue'
import WaoPopover from '@/components/ui/WaoPopover.vue'
import { defaultTodoView, decodeTodoDisplay } from '@/utils/todoViewSettings'
import { useConversations } from '@/stores/conversations'
import { useSessionStore } from '@/stores/session'
import { useNavStore } from '@/stores/nav'
import type { Room, Participant } from '@/api/conversations'

vi.mock('@/api/conversations', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/conversations')>()
  return {
    ...actual,
    messages: vi.fn(async () => ({
      messages: [
        {
          seq: 1,
          roomId: 'room-1',
          senderId: 'wg',
          author: '娃哥',
          body: '测试消息文本，应保持可选中',
          createdAt: '2026-12-29T15:51:00+08:00',
          revision: 0,
        },
      ],
      reactions: [],
      attachments: [],
      conversions: [],
      aiAsks: [],
      hasOlder: false,
    })),
    contacts: vi.fn(async () => []),
    groupBots: vi.fn(async () => []),
    rooms: vi.fn(async () => ({ rooms: [], people: [] })),
    markRead: vi.fn(async () => {}),
  }
})

/**
 * Mirrors Tauri 2.13.0's injected `src/window/scripts/drag.js` logic exactly so
 * regression tests validate real macOS overlay-titlebar drag & maximize behavior.
 */
const TAURI_DRAG_REGION_ATTR = 'data-tauri-drag-region'
const CLICKABLE_TAGS = new Set(['A', 'BUTTON', 'INPUT', 'SELECT', 'TEXTAREA', 'LABEL', 'SUMMARY'])
const INTERACTIVE_ROLES = new Set([
  'button',
  'link',
  'menuitem',
  'tab',
  'checkbox',
  'radio',
  'switch',
  'option',
])

function isClickableElement(el: HTMLElement): boolean {
  return (
    CLICKABLE_TAGS.has(el.tagName) ||
    (el.hasAttribute('contenteditable') && el.getAttribute('contenteditable') !== 'false') ||
    (el.hasAttribute('tabindex') && el.getAttribute('tabindex') !== '-1') ||
    INTERACTIVE_ROLES.has(el.getAttribute('role') ?? '')
  )
}

function composedPathOf(target: Element): EventTarget[] {
  const path: EventTarget[] = []
  let current: Node | null = target
  while (current) {
    path.push(current)
    current = current.parentNode
  }
  path.push(window)
  return path
}

function isTauriDragRegion(target: Element): boolean {
  const path = composedPathOf(target)
  for (const el of path) {
    if (!(el instanceof HTMLElement)) continue
    const attr = el.getAttribute(TAURI_DRAG_REGION_ATTR)
    if (isClickableElement(el) && attr === null) return false
    if (attr === null) continue
    if (attr === 'false') return false
    if (attr === 'deep') return true
    if (attr === '' || attr === 'true') return el === path[0]
  }
  return false
}

function simulateTauriMacDrag(
  target: Element,
  { button = 0, detail = 1, movedOnUp = false }: { button?: number; detail?: number; movedOnUp?: boolean } = {},
): 'start_dragging' | 'internal_toggle_maximize' | null {
  if (button !== 0 || (detail !== 1 && detail !== 2)) return null
  if (!isTauriDragRegion(target)) return null
  if (detail === 1) return 'start_dragging'
  if (movedOnUp) return null
  return isTauriDragRegion(target) ? 'internal_toggle_maximize' : null
}

function makeRouter(initialPath = '/communication') {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/', name: 'home', component: { template: '<div />' }, meta: { module: 'home' } },
      { path: '/communication', name: 'communication', component: { template: '<div />' }, meta: { module: 'communication' } },
      { path: '/todo', name: 'todo', component: { template: '<div />' }, meta: { module: 'todo' } },
      { path: '/knowledge', name: 'knowledge', component: { template: '<div />' }, meta: { module: 'knowledge' } },
      { path: '/files', name: 'files', component: { template: '<div />' }, meta: { module: 'files' } },
      { path: '/vault', name: 'vault', component: { template: '<div />' }, meta: { module: 'vault' } },
      { path: '/calendar', name: 'calendar', component: { template: '<div />' }, meta: { module: 'calendar' } },
      { path: '/lookup', name: 'lookup', component: { template: '<div />' }, meta: { module: 'lookup' } },
      { path: '/navigation', name: 'navigation', component: { template: '<div />' }, meta: { module: 'navigation' } },
    ],
  })
  void router.push(initialPath)
  return router
}

function seedDirectRoom(): { room: Room; people: Participant[] } {
  const room: Room = {
    id: 'room-1',
    title: '娃哥',
    direct: true,
    ownerId: 'wd',
    joinedSeq: 0,
    readSeq: 1,
    lastSeq: 1,
    unread: 0,
    manualUnread: false,
    flagged: false,
    pinned: false,
    muted: false,
    completed: false,
    preview: '测试消息',
    updatedAt: '2026-12-29T15:56:00+08:00',
  }
  const people: Participant[] = [
    { roomId: 'room-1', memberId: 'wd', name: '娃弟', joinedSeq: 0, readSeq: 1 },
    { roomId: 'room-1', memberId: 'wg', name: '娃哥', joinedSeq: 0, readSeq: 1 },
  ]
  return { room, people }
}

describe('Mac overlay titlebar window drag regions', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    localStorage.clear()
    const session = useSessionStore()
    session.accept({
      accountId: 'acc-1',
      member: { id: 'wd', name: '娃弟', initial: '弟', color: '#4358D6', role: 'member' },
      identities: [],
      createdAt: '',
    })
  })

  it('drags on SideNav blank chrome and blocks buttons, resize handle, menu scrollbar, and popovers', async () => {
    const router = makeRouter('/communication')
    await router.isReady()
    const nav = useNavStore()
    nav.collapsed = true

    const wrapper = mount(SideNav, {
      global: { plugins: [router] },
      attachTo: document.body,
    })
    await nextTick()

    // Blank sidebar areas trigger single-click drag & double-click maximize
    const heading = wrapper.find('.side-heading').element
    const itemsGap = wrapper.find('.items').element
    const menuSpacer = wrapper.find('.menu-drag-spacer').element
    expect(simulateTauriMacDrag(heading)).toBe('start_dragging')
    expect(simulateTauriMacDrag(itemsGap)).toBe('start_dragging')
    expect(simulateTauriMacDrag(menuSpacer)).toBe('start_dragging')
    expect(simulateTauriMacDrag(menuSpacer, { detail: 2 })).toBe('internal_toggle_maximize')
    expect(simulateTauriMacDrag(menuSpacer, { detail: 2, movedOnUp: true })).toBeNull()

    // Non-primary mouse buttons never drag
    expect(simulateTauriMacDrag(menuSpacer, { button: 2 })).toBeNull()
    expect(simulateTauriMacDrag(menuSpacer, { button: 1 })).toBeNull()

    // Interactive controls & scrollbar container never drag
    expect(simulateTauriMacDrag(wrapper.find('.side-brand').element)).toBeNull()
    expect(simulateTauriMacDrag(wrapper.find('button.item').element)).toBeNull()
    expect(simulateTauriMacDrag(wrapper.find('.pane-resize-handle').element)).toBeNull()
    expect(simulateTauriMacDrag(wrapper.find('nav.menu').element)).toBeNull()

    wrapper.unmount()
  })

  it('blocks dragging inside native WaoPopover even when nested inside a deep drag ancestor', async () => {
    const proto = HTMLElement.prototype as { showPopover?: () => void }
    const originalShowPopover = proto.showPopover
    proto.showPopover = vi.fn()
    const host = document.createElement('div')
    host.setAttribute('data-tauri-drag-region', 'deep')
    const anchor = document.createElement('button')
    host.appendChild(anchor)
    document.body.appendChild(host)

    try {
      const wrapper = mount(WaoPopover, {
        props: { anchor, width: '240px' },
        slots: { default: '<div class="popover-blank">内容空白</div>' },
        attachTo: host,
      })
      await nextTick()

      const popoverEl = wrapper.find('.wao-popover').element
      const blankInside = wrapper.find('.popover-blank').element
      expect(host.contains(popoverEl)).toBe(true)
      expect(popoverEl.getAttribute('data-tauri-drag-region')).toBe('false')
      expect(simulateTauriMacDrag(popoverEl)).toBeNull()
      expect(simulateTauriMacDrag(blankInside)).toBeNull()

      wrapper.unmount()
    } finally {
      if (originalShowPopover === undefined) Reflect.deleteProperty(proto, 'showPopover')
      else proto.showPopover = originalShowPopover
      host.remove()
    }
  })

  it('drags on CommunicationView group/inbox headers and bottom blank spacers while protecting controls and scrollbars', async () => {
    const router = makeRouter('/communication')
    await router.isReady()
    localStorage.setItem('wao.im.wd.groupsOpen', 'true')
    const { room, people } = seedDirectRoom()
    const conversations = useConversations()
    conversations.ready = true
    conversations.state = { rooms: [room], people, calls: [] }

    const wrapper = mount(CommunicationView, {
      global: {
        plugins: [router],
        stubs: { RoomThread: true },
      },
      attachTo: document.body,
    })
    await nextTick()

    // 「分组」列顶栏空白区 & 列表下方空白区
    const groupHeader = wrapper.find('#im-groups header').element
    const groupSpacer = wrapper.find('#im-groups header .im-grow').element
    const groupBottomSpacer = wrapper.find('#im-groups .im-drag-spacer').element
    expect(simulateTauriMacDrag(groupHeader)).toBe('start_dragging')
    expect(simulateTauriMacDrag(groupSpacer)).toBe('start_dragging')
    expect(simulateTauriMacDrag(groupBottomSpacer)).toBe('start_dragging')
    expect(simulateTauriMacDrag(groupHeader, { detail: 2 })).toBe('internal_toggle_maximize')

    // 「分组」列按钮与滚动容器本身不误触发
    expect(simulateTauriMacDrag(wrapper.find('#im-groups .im-inbox-title').element)).toBeNull()
    expect(simulateTauriMacDrag(wrapper.find('#im-groups button[aria-label="分组设置"]').element)).toBeNull()
    expect(simulateTauriMacDrag(wrapper.find('#im-groups button.im-filter').element)).toBeNull()
    expect(simulateTauriMacDrag(wrapper.find('#im-groups').element)).toBeNull()

    // 「消息」列表顶栏空白区 & 列表下方空白区
    const inboxHeader = wrapper.find('.im-inbox-header').element
    const inboxHeaderSpacer = wrapper.find('.im-inbox-header .im-grow').element
    const inboxBottomSpacer = wrapper.find('.im-inbox-list .im-drag-spacer').element
    expect(simulateTauriMacDrag(inboxHeader)).toBe('start_dragging')
    expect(simulateTauriMacDrag(inboxHeaderSpacer)).toBe('start_dragging')
    expect(simulateTauriMacDrag(inboxBottomSpacer)).toBe('start_dragging')

    // 「消息」列按钮、会话行与滚动容器本身不误触发
    expect(simulateTauriMacDrag(wrapper.find('.im-inbox-header .im-inbox-title').element)).toBeNull()
    expect(simulateTauriMacDrag(wrapper.find('.im-inbox-header button[aria-label="切换搜索"]').element)).toBeNull()
    expect(simulateTauriMacDrag(wrapper.find('.im-inbox-header button[aria-label="发起会话"]').element)).toBeNull()
    expect(simulateTauriMacDrag(wrapper.find('.im-inbox-list button.im-contact').element)).toBeNull()
    expect(simulateTauriMacDrag(wrapper.find('.im-inbox-list').element)).toBeNull()

    wrapper.unmount()
  })

  it('drags on RoomThread header blank space while protecting presence/rhythm pills and message text selection', async () => {
    const router = makeRouter('/communication')
    await router.isReady()
    const { room, people } = seedDirectRoom()
    const conversations = useConversations()
    conversations.ready = true
    conversations.state = { rooms: [room], people, calls: [] }

    const wrapper = mount(RoomThread, {
      props: {
        room,
        title: '娃哥',
        people,
        contacts: [],
        visible: true,
      },
      global: { plugins: [router] },
      attachTo: document.body,
    })
    await nextTick()

    // 聊天详情顶栏大片空白区域可拖拽、双击可最大化，右键不拖拽
    const header = wrapper.find('header.im-top').element
    const titleWrapBlank = wrapper.find('.im-title-wrap').element
    expect(simulateTauriMacDrag(header)).toBe('start_dragging')
    expect(simulateTauriMacDrag(titleWrapBlank)).toBe('start_dragging')
    expect(simulateTauriMacDrag(titleWrapBlank, { detail: 2 })).toBe('internal_toggle_maximize')
    expect(simulateTauriMacDrag(titleWrapBlank, { button: 2 })).toBeNull()

    // 顶栏所有交互按钮与状态胶囊必须受保护
    expect(simulateTauriMacDrag(wrapper.find('button.im-name').element)).toBeNull()
    expect(simulateTauriMacDrag(wrapper.find('[data-testid="direct-presence-pill"]').element)).toBeNull()
    expect(simulateTauriMacDrag(wrapper.find('[data-testid="rhythm-pill-water"]').element)).toBeNull()
    expect(simulateTauriMacDrag(wrapper.find('[data-testid="rhythm-pill-meditate"]').element)).toBeNull()
    expect(simulateTauriMacDrag(wrapper.find('[data-testid="rhythm-pill-ready"]').element)).toBeNull()
    expect(simulateTauriMacDrag(wrapper.find('.wao-time-pill').element)).toBeNull()
    expect(simulateTauriMacDrag(wrapper.find('header.im-top button[aria-label="会话设置"]').element)).toBeNull()

    // 聊天消息正文流绝对不能触发窗口拖拽（保护文字选中与划选）
    expect(simulateTauriMacDrag(wrapper.find('.im-stream').element)).toBeNull()

    wrapper.unmount()
  })

  it('drags on TodoListHeader, KnowledgeUnifiedTabBar, and FloatingModuleShell blank headers while protecting controls', async () => {
    const todoWrapper = mount(TodoListHeader, {
      props: {
        heading: '今天',
        count: 3,
        selection: 'today',
        navigationCollapsed: false,
        creating: false,
        error: '',
        view: defaultTodoView(),
        display: decodeTodoDisplay(null),
        syncError: '',
        destination: '收集箱',
        quick: '',
      },
      global: { stubs: { RouterLink: true } },
      attachTo: document.body,
    })
    expect(simulateTauriMacDrag(todoWrapper.find('header').element)).toBe('start_dragging')
    expect(simulateTauriMacDrag(todoWrapper.find('.heading-line').element)).toBe('start_dragging')
    expect(simulateTauriMacDrag(todoWrapper.find('input[aria-label="搜索任务"]').element)).toBeNull()
    expect(simulateTauriMacDrag(todoWrapper.find('button.completed-toggle').element)).toBeNull()
    todoWrapper.unmount()

    const tabWrapper = mount(KnowledgeUnifiedTabBar, {
      props: {
        tabs: [{ key: 'doc:1', kind: 'doc', entityId: '1', title: '测试文档', icon: 'ri-file-text-line' }],
        activeKey: 'doc:1',
        panelId: 'panel-1',
        notesActions: {
          todayCharacters: 120,
          todayCountLoading: false,
          todayCountError: false,
          loading: false,
          refreshing: false,
          canRead: true,
        },
      },
      attachTo: document.body,
    })
    expect(simulateTauriMacDrag(tabWrapper.find('.knowledge-unified-bar').element)).toBe('start_dragging')
    expect(simulateTauriMacDrag(tabWrapper.find('.unified-tab-scroll').element)).toBe('start_dragging')
    expect(simulateTauriMacDrag(tabWrapper.find('button.tab-trigger').element)).toBeNull()
    expect(simulateTauriMacDrag(tabWrapper.find('button.tab-close').element)).toBeNull()
    expect(simulateTauriMacDrag(tabWrapper.find('.notes-actions-panel').element)).toBeNull()
    tabWrapper.unmount()

    const floatWrapper = mount(FloatingModuleShell, {
      props: {
        module: 'todo',
        initialFloating: true,
        onDock: vi.fn(),
        onHide: vi.fn(),
        onToggleFloating: vi.fn(),
      },
      global: { stubs: { TodoView: true } },
      attachTo: document.body,
    })
    expect(simulateTauriMacDrag(floatWrapper.find('.floating-header').element)).toBe('start_dragging')
    expect(simulateTauriMacDrag(floatWrapper.find('.floating-title span').element)).toBe('start_dragging')
    expect(simulateTauriMacDrag(floatWrapper.find('.floating-spacer').element)).toBe('start_dragging')
    expect(simulateTauriMacDrag(floatWrapper.find('button.header-btn').element)).toBeNull()
    floatWrapper.unmount()

    const handleWrapper = mount(PaneResizeHandle, {
      props: { label: '调整宽度', storageKey: 'test-width', defaultWidth: 200 },
      attachTo: document.body,
    })
    expect(handleWrapper.find('.pane-resize-handle').attributes('data-tauri-drag-region')).toBe('false')
    handleWrapper.unmount()
  })
})
