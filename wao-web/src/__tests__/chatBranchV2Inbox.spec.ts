import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import * as imApi from '@/api/conversations'
import type { Inbox, Room, ThreadInboxItem } from '@/api/conversations'
import { useConversations } from '@/stores/conversations'
import { useSessionStore } from '@/stores/session'
import { clearToasts, useToastHost, runToastAction } from '@/composables/toast'
import CommunicationView from '@/views/CommunicationView.vue'
import ChatBranchDrawer from '@/components/chat/ChatBranchDrawer.vue'

function makeRoom(overrides: Partial<Room> = {}): Room {
  return {
    id: 'room-group-1',
    direct: false,
    title: 'WAO 产品研发群',
    ownerId: 'wg',
    lastSeq: 50,
    updatedAt: '2027-01-02T10:30:00+08:00',
    joinedSeq: 0,
    readSeq: 48,
    pinned: false,
    muted: false,
    flagged: false,
    manualUnread: false,
    completed: false,
    preview: '主聊最新消息',
    unread: 2,
    ...overrides,
  }
}

function makeThread(overrides: Partial<ThreadInboxItem> = {}): ThreadInboxItem {
  return {
    roomId: 'room-group-1',
    roomTitle: 'WAO 产品研发群',
    roomDirect: false,
    rootSeq: 12,
    rootAuthor: '娃哥',
    rootPreview: '分支回复 PR 3 核对清单',
    title: '分支体验升级核对',
    lastSeq: 18,
    replyCount: 4,
    latestPreview: '我刚补完了暗黑态对比度检查',
    latestSenderName: '蛙弟',
    updatedAt: '2027-01-02T11:20:00+08:00',
    readSeq: 15,
    unread: 3,
    manualUnread: false,
    pinned: false,
    muted: false,
    flagged: false,
    completed: false,
    archived: false,
    relatedToMe: true,
    boundAi: false,
    generating: false,
    ...overrides,
  }
}

function makeInbox(): Inbox {
  const roomGroup = makeRoom({
    id: 'room-group-1',
    direct: false,
    title: 'WAO 产品研发群',
    updatedAt: '2027-01-02T11:10:00+08:00',
    unread: 2,
  })
  const roomDirect = makeRoom({
    id: 'room-dm-1',
    direct: true,
    title: '娃哥',
    updatedAt: '2027-01-02T10:50:00+08:00',
    unread: 0,
    preview: '私聊最新消息',
  })
  const roomDone = makeRoom({
    id: 'room-done-1',
    direct: false,
    title: '已收尾旧需求群',
    updatedAt: '2027-01-02T09:00:00+08:00',
    completed: true,
    unread: 5,
    preview: '已全部归档',
  })
  const roomMuted = makeRoom({
    id: 'room-muted-1',
    direct: false,
    title: '免打扰播报群',
    updatedAt: '2027-01-02T09:30:00+08:00',
    muted: true,
    unread: 7,
    preview: 'CI 播报',
  })

  const threads: ThreadInboxItem[] = [
    // 1. 置顶群聊分支（relatedToMe）
    makeThread({
      roomId: 'room-group-1',
      rootSeq: 12,
      title: '置顶专项讨论',
      pinned: true,
      unread: 3,
      updatedAt: '2027-01-02T10:40:00+08:00',
    }),
    // 2. 私聊活跃分支（replyCount >= 1，即使 relatedToMe=false 也必须显示）
    makeThread({
      roomId: 'room-dm-1',
      roomTitle: '娃哥',
      roomDirect: true,
      rootSeq: 20,
      title: null,
      rootPreview: '周末发布窗口安排',
      latestSenderName: '娃哥',
      latestPreview: '周六上午 10 点合并',
      replyCount: 2,
      relatedToMe: false,
      unread: 1,
      updatedAt: '2027-01-02T11:25:00+08:00',
    }),
    // 3. 群聊无关分支（!relatedToMe && !pinned && !flagged && !manualUnread -> 主列表默认隐藏，全部群分支可见）
    makeThread({
      roomId: 'room-group-1',
      rootSeq: 30,
      title: '无关路人分支',
      roomDirect: false,
      replyCount: 5,
      relatedToMe: false,
      pinned: false,
      flagged: false,
      manualUnread: false,
      unread: 0,
      updatedAt: '2027-01-02T11:28:00+08:00',
    }),
    // 4. 免打扰活跃分支（不计入全局未读）
    makeThread({
      roomId: 'room-group-1',
      rootSeq: 35,
      title: '免打扰日志分支',
      roomDirect: false,
      replyCount: 2,
      relatedToMe: true,
      muted: true,
      unread: 4,
      updatedAt: '2027-01-02T10:15:00+08:00',
    }),
    // 5. 已完成分支（仅在已完成分组与底部折叠条显示，不计入全局未读）
    makeThread({
      roomId: 'room-group-1',
      rootSeq: 40,
      title: '已完成需求评审',
      completed: true,
      archived: false,
      unread: 2,
      updatedAt: '2027-01-02T09:10:00+08:00',
    }),
    // 6. 已归档分支（带已归档标签，不计入全局未读）
    makeThread({
      roomId: 'room-group-1',
      rootSeq: 45,
      title: '历史归档讨论',
      completed: false,
      archived: true,
      unread: 3,
      updatedAt: '2027-01-02T08:50:00+08:00',
    }),
  ]

  return {
    rooms: [roomGroup, roomDirect, roomDone, roomMuted],
    threads,
    people: [
      { roomId: 'room-group-1', memberId: 'wd', name: '蛙弟', joinedSeq: 0, readSeq: 50 },
      { roomId: 'room-group-1', memberId: 'wg', name: '娃哥', joinedSeq: 0, readSeq: 50 },
      { roomId: 'room-dm-1', memberId: 'wd', name: '蛙弟', joinedSeq: 0, readSeq: 20 },
      { roomId: 'room-dm-1', memberId: 'wg', name: '娃哥', joinedSeq: 0, readSeq: 20 },
      { roomId: 'room-done-1', memberId: 'wd', name: '蛙弟', joinedSeq: 0, readSeq: 10 },
      { roomId: 'room-muted-1', memberId: 'wd', name: '蛙弟', joinedSeq: 0, readSeq: 10 },
    ],
    calls: [],
  }
}

async function createTestRouter() {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/communication', name: 'communication', component: { template: '<div />' } },
      { path: '/communication-window', name: 'communication-window', component: { template: '<div />' } },
    ],
  })
  await router.push('/communication')
  await router.isReady()
  return router
}

describe('chat-branch-v2 PR 3：聊天列表混排、分支捷径、底部折叠已完成、右键 8 项与未读 0 重复', () => {
  let wrapper: VueWrapper | null = null

  beforeEach(() => {
    setActivePinia(createPinia())
    localStorage.clear()
    clearToasts()
    vi.restoreAllMocks()
    Element.prototype.scrollIntoView = vi.fn()
    vi.spyOn(imApi, 'inbox').mockResolvedValue(makeInbox())
    vi.spyOn(imApi, 'contacts').mockResolvedValue([])
    vi.spyOn(imApi, 'organizeThread').mockResolvedValue(undefined)
    vi.spyOn(imApi, 'markThreadRead').mockResolvedValue(undefined)
    vi.spyOn(imApi, 'updateThreadMeta').mockResolvedValue(undefined)
  })

  afterEach(() => {
    wrapper?.unmount()
    wrapper = null
    clearToasts()
    document.body.replaceChildren()
  })

  async function mountCommunicationView() {
    const session = useSessionStore()
    session.account = {
      accountId: 'acc-1',
      member: { id: 'wd', name: '蛙弟' },
    } as typeof session.account
    const store = useConversations()
    await store.refresh()
    const router = await createTestRouter()
    const reopenBranchSpy = vi.fn()
    const reopenMessageSpy = vi.fn()
    const closeBranchSpy = vi.fn()
    const RoomThreadStub = {
      name: 'RoomThread',
      props: ['room', 'title', 'focusMessage', 'focusBranchRoot', 'focusBranchMessage'],
      emits: ['back', 'group', 'contacts', 'expand-sidebar', 'located-message', 'located-branch', 'branch-change'],
      setup(_props: unknown, { expose }: { expose: (api: Record<string, unknown>) => void }) {
        expose({
          openLatest: vi.fn(),
          jumpToLatest: vi.fn(),
          focusComposer: vi.fn(),
          reopenMessage: reopenMessageSpy,
          reopenBranch: reopenBranchSpy,
          closeBranch: closeBranchSpy,
        })
        return {}
      },
      template: '<div data-testid="room-thread-stub" :data-room="room.id" :data-branch="focusBranchRoot ?? \'\'" :data-msg="focusMessage ?? \'\'" />',
    }
    wrapper = mount(CommunicationView, {
      global: {
        plugins: [router],
        stubs: {
          RoomThread: RoomThreadStub,
          GroupAvatar: { template: '<span class="im-group-avatar-stub" />' },
          ChatAvatarImage: { template: '<span class="im-avatar-img-stub"><slot /></span>' },
          PresenceBadge: { template: '<span />' },
        },
      },
      attachTo: document.body,
    })
    await flushPromises()
    return { wrapper, store, reopenBranchSpy, reopenMessageSpy, closeBranchSpy }
  }

  it('主列表混排排序（pinned DESC, updatedAt DESC）、默认过滤规则、[草稿] 预览与 0 重复全局未读', async () => {
    // 为私聊分支 20 写入本地草稿
    localStorage.setItem('wao.im.branchDraft.wd.room-dm-1.20', '待发送的分支草稿')
    const { wrapper: w, store } = await mountCommunicationView()

    // 全局未读 = 未完成非免打扰主聊 (room-group-1: 2) + 活跃非免打扰分支 (12: 3 + 20: 1) = 6
    // 排除：room-done-1(completed), room-muted-1(muted), thread 35(muted), thread 40(completed), thread 45(archived)
    expect(store.unread).toBe(6)

    // 主列表条目顺序：置顶分支 12 -> 私聊分支 20(11:25) -> 群聊 room-group-1(11:10) -> 私聊 room-dm-1(10:50) -> 免打扰分支 35(10:15) -> 免打扰群 room-muted-1(09:30)
    // 无关群分支 30、已完成分支 40、已归档分支 45 不应出现在主列表
    const mainRows = w.findAll('.im-inbox-list > .im-contact')
    const keys = mainRows.map((el) => el.attributes('data-thread-key') ?? `room:${el.attributes('data-room-id')}`)
    expect(keys).toEqual([
      'room-group-1:12',
      'room-dm-1:20',
      'room:room-group-1',
      'room:room-dm-1',
      'room-group-1:35',
      'room:room-muted-1',
    ])

    // 验证分支角标与草稿前缀
    const dmThreadRow = w.find('[data-thread-key="room-dm-1:20"]')
    expect(dmThreadRow.find('.im-branch-avatar-badge .ri-git-branch-line').exists()).toBe(true)
    expect(dmThreadRow.text()).toContain('[草稿]')
    expect(dmThreadRow.text()).toContain('待发送的分支草稿')

    // 无草稿分支显示 父会话名 · 最新发送人: 最新预览
    const pinnedThreadRow = w.find('[data-thread-key="room-group-1:12"]')
    expect(pinnedThreadRow.text()).toContain('WAO 产品研发群 · 蛙弟: 我刚补完了暗黑态对比度检查')
    expect(pinnedThreadRow.find('.im-flag-pin').exists()).toBe(true)
    expect(pinnedThreadRow.find('.im-badge').text()).toBe('3')
  })

  it('左侧「分支」捷径、与我相关/全部群分支切换、空态文案、已完成分组与搜索覆盖分支', async () => {
    const { wrapper: w, store } = await mountCommunicationView()

    // 展开左侧分组侧栏
    await w.find('.im-inbox-title').trigger('click')
    await flushPromises()
    const filterButtons = w.findAll('#im-groups .im-filter')
    const branchFilterBtn = filterButtons.find((b) => b.text().includes('分支'))
    expect(branchFilterBtn).toBeTruthy()
    await branchFilterBtn!.trigger('click')
    await flushPromises()

    // 默认「与我相关」不包含无关群分支 30
    expect(w.find('[data-testid="branch-scope-switcher"]').exists()).toBe(true)
    expect(w.find('[data-thread-key="room-group-1:30"]').exists()).toBe(false)

    // 切换到「全部群分支」后显示无关群分支 30
    await w.find('[data-testid="branch-scope-all"]').trigger('click')
    await flushPromises()
    expect(w.find('[data-thread-key="room-group-1:30"]').exists()).toBe(true)

    // 切到「已完成」分组：收纳已完成主会话、已完成分支与已归档分支（含已归档标签）
    const doneFilterBtn = filterButtons.find((b) => b.text().includes('已完成'))
    await doneFilterBtn!.trigger('click')
    await flushPromises()
    expect(w.find('[data-room-id="room-done-1"]').exists()).toBe(true)
    expect(w.find('[data-thread-key="room-group-1:40"]').exists()).toBe(true)
    const archivedRow = w.find('[data-thread-key="room-group-1:45"]')
    expect(archivedRow.exists()).toBe(true)
    expect(archivedRow.find('[data-testid="thread-archived-tag"]').text()).toBe('已归档')

    // 切回「全部」并搜索分支关键词
    const allFilterBtn = filterButtons.find((b) => b.text().includes('消息'))
    await allFilterBtn!.trigger('click')
    await w.find('button[aria-label="切换搜索"]').trigger('click')
    await w.find('input[aria-label="搜索会话"]').setValue('周末发布窗口')
    await flushPromises()
    expect(w.findAll('[data-testid="inbox-thread-item"]')).toHaveLength(1)
    expect(w.find('[data-thread-key="room-dm-1:20"]').exists()).toBe(true)

    // 清空分支测试「分支」分组空态文案
    await w.find('input[aria-label="搜索会话"]').setValue('')
    store.state = { ...store.state, threads: [] }
    await branchFilterBtn!.trigger('click')
    await flushPromises()
    const emptyBox = w.find('[data-testid="branch-filter-empty"]')
    expect(emptyBox.exists()).toBe(true)
    expect(emptyBox.text()).toContain('暂无进行中的分支讨论')
    expect(emptyBox.text()).toContain('在任意消息上点「分支回复」即可展开专项讨论')
  })

  it('底部默认折叠「已完成（N）▸」、点击分支打开抽屉、分支右键 8 项菜单与 4 秒撤销 Toast', async () => {
    const { wrapper: w, store, reopenBranchSpy, reopenMessageSpy } = await mountCommunicationView()

    // 底部默认折叠已完成条：1 个已完成会话 + 2 个已完成/已归档分支 = 3
    const foldToggle = w.find('[data-testid="inbox-completed-fold-toggle"]')
    expect(foldToggle.exists()).toBe(true)
    expect(foldToggle.text()).toContain('已完成（3）')
    expect(foldToggle.text()).toContain('▸')
    expect(w.find('[data-testid="inbox-completed-fold-list"]').exists()).toBe(false)

    // 点击展开
    await foldToggle.trigger('click')
    await flushPromises()
    expect(foldToggle.text()).toContain('▾')
    expect(w.find('[data-testid="inbox-completed-fold-list"]').exists()).toBe(true)
    expect(w.find('[data-testid="inbox-completed-fold-list"] [data-thread-key="room-group-1:45"]').text()).toContain('已归档')

    // 点击置顶分支 12：高亮该分支、切到父会话 room-group-1 并触发展开抽屉
    const threadRow = w.find('[data-thread-key="room-group-1:12"]')
    await threadRow.trigger('click')
    await flushPromises()
    expect(threadRow.attributes('aria-pressed')).toBe('true')
    expect(w.find('[data-testid="room-thread-stub"]').attributes('data-room')).toBe('room-group-1')
    expect(w.find('[data-testid="room-thread-stub"]').attributes('data-branch')).toBe('12')

    // 同一父会话下再次点击该分支，直接调用 reopenBranch
    await threadRow.trigger('click')
    await flushPromises()
    expect(reopenBranchSpy).toHaveBeenCalledWith(12)

    // 右键菜单全 8 项验证
    await threadRow.trigger('contextmenu')
    await flushPromises()
    const menuItems = Array.from(document.querySelectorAll('[role="menuitem"]')).map((el) =>
      (el.textContent || '').trim(),
    )
    expect(menuItems).toEqual([
      '取消置顶',
      '标为已读',
      '标记',
      '消息免打扰',
      '重命名分支',
      '完成分支',
      '归档',
      '定位到主聊原消息',
    ])

    // 点击「完成分支」-> 调用 organizeThread 并弹出 4 秒撤销 Toast
    const completeItem = Array.from(document.querySelectorAll<HTMLElement>('[role="menuitem"]')).find((el) =>
      el.textContent?.includes('完成分支'),
    )!
    completeItem.click()
    await flushPromises()
    expect(imApi.organizeThread).toHaveBeenCalledWith('room-group-1', 12, { completed: true })
    const toasts = useToastHost().items
    expect(toasts.some((t) => t.text.includes('分支已标记完成') && t.action?.label === '撤销')).toBe(true)

    // 点撤销恢复分支
    const undoToast = toasts.find((t) => t.text.includes('分支已标记完成'))!
    await runToastAction(undoToast.id)
    await flushPromises()
    expect(imApi.organizeThread).toHaveBeenLastCalledWith('room-group-1', 12, { completed: false })

    // 右键 -> 重命名分支（行内表单提交）
    await w.find('[data-thread-key="room-group-1:12"]').trigger('contextmenu')
    await flushPromises()
    const renameItem = Array.from(document.querySelectorAll<HTMLElement>('[role="menuitem"]')).find((el) =>
      el.textContent?.includes('重命名分支'),
    )!
    renameItem.click()
    await flushPromises()
    const renameInput = w.find('[data-testid="thread-rename-input"]')
    expect(renameInput.exists()).toBe(true)
    await renameInput.setValue('新分支名称')
    await w.find('[data-testid="thread-rename-form"]').trigger('submit')
    await flushPromises()
    expect(imApi.updateThreadMeta).toHaveBeenCalledWith('room-group-1', 12, { title: '新分支名称' })
    expect(store.threads.find((t) => t.roomId === 'room-group-1' && t.rootSeq === 12)?.title).toBe('新分支名称')

    // 右键 -> 定位到主聊原消息
    await w.find('[data-thread-key="room-group-1:12"]').trigger('contextmenu')
    await flushPromises()
    const locateItem = Array.from(document.querySelectorAll<HTMLElement>('[role="menuitem"]')).find((el) =>
      el.textContent?.includes('定位到主聊原消息'),
    )!
    locateItem.click()
    await flushPromises()
    expect(reopenMessageSpy).toHaveBeenCalledWith(12)
  })

  it('ChatBranchDrawer 内点击完成/恢复时实时同步 store.threads 并弹出 4 秒撤销 Toast', async () => {
    vi.spyOn(imApi, 'threadMessages').mockResolvedValue({
      rootMessage: {
        seq: 12,
        senderId: 'wg',
        author: '娃哥',
        body: '分支根消息',
        replySeq: null,
        quote: null,
        fileName: null,
        mediaType: null,
        createdAt: '2027-01-02T10:00:00+08:00',
        revision: 0,
        recalled: false,
      },
      originQuestion: null,
      title: '置顶专项讨论',
      completed: false,
      archived: false,
      participants: [],
      messages: [],
      hasMore: false,
    })
    const session = useSessionStore()
    session.account = {
      accountId: 'acc-1',
      member: { id: 'wd', name: '蛙弟' },
    } as typeof session.account
    const store = useConversations()
    await store.refresh()

    wrapper = mount(ChatBranchDrawer, {
      props: {
        roomId: 'room-group-1',
        rootSeq: 12,
        me: 'wd',
        people: [
          { roomId: 'room-group-1', memberId: 'wd', name: '蛙弟', joinedSeq: 0, readSeq: 50 },
          { roomId: 'room-group-1', memberId: 'wg', name: '娃哥', joinedSeq: 0, readSeq: 50 },
        ],
        roomTitle: 'WAO 产品研发群',
        roomDirect: false,
      },
      attachTo: document.body,
    })
    await flushPromises()

    await wrapper.find('[data-testid="branch-complete-btn"]').trigger('click')
    await flushPromises()
    expect(store.threads.find((t) => t.roomId === 'room-group-1' && t.rootSeq === 12)?.completed).toBe(true)
    expect(useToastHost().items.some((t) => t.text.includes('分支已标记完成') && t.action?.label === '撤销')).toBe(true)
  })

  it('三零硬红线与 PR 2 可选 P2 暗黑复选框守卫', () => {
    const commViewSrc = readFileSync(resolve(__dirname, '../views/CommunicationView.vue'), 'utf8')
    const drawerSrc = readFileSync(resolve(__dirname, '../components/chat/ChatBranchDrawer.vue'), 'utf8')
    const commCssSrc = readFileSync(resolve(__dirname, '../styles/communication.css'), 'utf8')

    for (const [name, src] of [
      ['CommunicationView.vue', commViewSrc],
      ['ChatBranchDrawer.vue', drawerSrc],
    ] as const) {
      expect(src, `${name} 不得含 backdrop-filter: blur`).not.toMatch(/backdrop-filter\s*:\s*[^;{}]*blur\s*\(/i)
      expect(src, `${name} 不得含 will-change`).not.toMatch(/will-change\s*:/i)
      expect(src, `${name} 不得含 infinite 动画`).not.toMatch(/animation(?:-iteration-count)?\s*:[^;{}]*\binfinite\b/i)
    }

    const infiniteMatches = commCssSrc.match(/animation(?:-iteration-count)?\s*:[^;{}]*\binfinite\b/gi) ?? []
    expect(infiniteMatches.length).toBeLessThanOrEqual(6)

    // P2 暗黑复选框：accent-color + dark color-scheme
    expect(commCssSrc).toMatch(/\.im-branch-sync-check[\s\S]*accent-color\s*:\s*var\(--accent/)
    expect(commCssSrc).toMatch(/:root\[data-theme='dark'\]\s+\.im-branch-sync-check[\s\S]*color-scheme\s*:\s*dark/)
  })
})
