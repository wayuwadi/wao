import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import RoomThread from '@/components/chat/RoomThread.vue'
import * as api from '@/api/conversations'
import { useDataStore } from '@/stores/data'
import { useSessionStore } from '@/stores/session'
import { useToastHost } from '@/composables/toast'
import { clearQuickReactionCache } from '@/utils/chatQuickReactions'
import type { Task } from '@/types/domain'

const room: api.Room = {
  id: 'room-toggle-test',
  direct: true,
  title: '双人私聊',
  ownerId: 'wg',
  lastSeq: 2,
  updatedAt: '2026-12-30T16:00:00+08:00',
  joinedSeq: 0,
  readSeq: 2,
  pinned: false,
  muted: false,
  preview: null,
  unread: 0,
}

const people: api.Participant[] = [
  { roomId: room.id, memberId: 'wg', name: '娃哥', joinedSeq: 0, readSeq: 2, groupAdmin: true },
  { roomId: room.id, memberId: 'wd', name: '娃弟', joinedSeq: 0, readSeq: 2, groupAdmin: false },
]

function makeMessages(): api.Message[] {
  return [
    {
      seq: 1,
      senderId: 'wd',
      author: '娃弟',
      body: '下午三点一起核对发布清单',
      richBody: null,
      replySeq: null,
      quote: null,
      fileName: null,
      mediaType: null,
      createdAt: '2026-12-30T16:00:00+08:00',
      revision: 0,
      recalled: false,
    },
    {
      seq: 2,
      senderId: 'wg',
      author: '娃哥',
      body: '整理一份新版接口联调记录',
      richBody: null,
      replySeq: null,
      quote: null,
      fileName: null,
      mediaType: null,
      createdAt: '2026-12-30T16:01:00+08:00',
      revision: 0,
      recalled: false,
    },
  ]
}

function makeTask(id: string, title: string): Task {
  return {
    id,
    title,
    desc: '',
    status: '待办',
    pr: 'P2',
    owner: 'wg',
    project: '',
    due: '',
    waiting: '',
    parts: [],
    steps: [],
    subs: [],
    files: [],
    docs: [],
    linkTasks: [],
    comments: [],
    custom: [],
    activity: [],
  }
}

async function mountThread(initialConversions: api.MessageConversion[] = []) {
  vi.spyOn(api, 'messages').mockResolvedValue({
    messages: makeMessages(),
    reactions: [],
    attachments: [],
    conversions: initialConversions,
    aiAsks: [],
  })
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/communication', name: 'communication', component: { template: '<div />' } }],
  })
  await router.push('/communication')
  await router.isReady()

  const wrapper = mount(RoomThread, {
    props: {
      room,
      people,
      title: room.title,
      contacts: [],
      visible: true,
    },
    global: { plugins: [router] },
    attachTo: document.body,
  })
  await flushPromises()
  return wrapper
}

describe('聊天消息快捷「转待办 / 转小记」二次点击取消（Toggle）', () => {
  let wrapper: VueWrapper | undefined

  beforeEach(() => {
    localStorage.clear()
    clearQuickReactionCache()
    setActivePinia(createPinia())
    const session = useSessionStore()
    session.account = {
      accountId: 'acc-toggle',
      member: { id: 'wg', name: '娃哥', initial: '娃', color: '#4358d6', role: 'OWNER' },
      identities: [],
      createdAt: '2026-01-01T00:00:00Z',
    }
    vi.spyOn(Element.prototype, 'getClientRects').mockReturnValue({
      length: 1,
      item: () => new DOMRect(0, 0, 800, 600),
      0: new DOMRect(0, 0, 800, 600),
      [Symbol.iterator]: function* () {
        yield new DOMRect(0, 0, 800, 600)
      },
    } as unknown as DOMRectList)
    vi.stubGlobal(
      'matchMedia',
      vi.fn().mockReturnValue({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }),
    )
    Element.prototype.scrollIntoView = vi.fn()
  })

  afterEach(() => {
    wrapper?.unmount()
    wrapper = undefined
    document.body.innerHTML = ''
    useToastHost().items.splice(0)
    vi.restoreAllMocks()
  })

  it('转待办支持首次创建、二次取消与第三次重新创建，按钮激活态/Tooltip/徽标/本地缓存与轻提示同步更新', async () => {
    const data = useDataStore()
    let taskSeq = 0
    const addTaskSpy = vi.spyOn(data, 'addTask').mockImplementation(async (input) => {
      const id = `todo-${++taskSeq}`
      const task = makeTask(id, input.title)
      data.tasks.push(task)
      return { task, persisted: true }
    })
    const evictTaskSpy = vi.spyOn(data, 'evictDeletedTaskLocal')
    vi.spyOn(api, 'recordConversionsBatch').mockImplementation(async (_roomId, input) => [
      {
        id: `conv-${input.targetId}`,
        seq: input.seqs[0]!,
        kind: 'todo',
        status: 'active',
        creatorId: 'wg',
        creatorName: '娃哥',
        mine: true,
        accessible: true,
        targetId: input.targetId,
        targetTitle: '下午三点一起核对发布清单',
        targetStatus: '待办',
        targetRoute: `/todo?task=${input.targetId}`,
        meta: null,
        createdAt: '2026-12-30T16:02:00+08:00',
        updatedAt: '2026-12-30T16:02:00+08:00',
      },
    ])
    const deleteConvSpy = vi.spyOn(api, 'deleteConversion').mockResolvedValue()

    wrapper = await mountThread()
    const row1 = wrapper.get('article[data-seq="1"]')
    await row1.trigger('pointerenter')
    await flushPromises()

    // 1. 首次点击：创建待办 -> 展示徽标、激活按钮态、Tooltip 切为取消待办 (A)、轻提示「任务已添加到我的收集箱」
    const todoBtn = () => row1.get('.im-hover-tools button[aria-label="转待办"], .im-hover-tools button[aria-label="取消待办"]')
    expect(todoBtn().attributes('aria-label')).toBe('转待办')
    expect(todoBtn().attributes('aria-pressed')).toBe('false')
    expect(todoBtn().classes()).not.toContain('is-converted-todo')

    await todoBtn().trigger('click')
    await flushPromises()

    expect(addTaskSpy).toHaveBeenCalledTimes(1)
    expect(data.tasks.some((t) => t.id === 'todo-1')).toBe(true)
    expect(row1.find('.im-conv-chip.is-todo').exists()).toBe(true)
    expect(todoBtn().attributes('aria-label')).toBe('取消待办')
    expect(todoBtn().attributes('aria-pressed')).toBe('true')
    expect(todoBtn().classes()).toContain('is-converted-todo')
    expect(todoBtn().get('.im-ht-tip').text()).toContain('取消待办')
    expect(todoBtn().get('.im-ht-kbd').text()).toBe('A')
    expect(useToastHost().items.map((i) => i.text)).toContain('任务已添加到我的收集箱')

    // 2. 二次点击：取消待办 -> deleteConversion(deleteTarget=true)、清理本地缓存、移除徽标、恢复未激活态、轻提示「已取消待办」
    await todoBtn().trigger('click')
    await flushPromises()

    expect(deleteConvSpy).toHaveBeenCalledTimes(1)
    expect(deleteConvSpy).toHaveBeenCalledWith(room.id, 1, 'conv-todo-1', { deleteTarget: true })
    expect(evictTaskSpy).toHaveBeenCalledWith('todo-1')
    expect(data.tasks.some((t) => t.id === 'todo-1')).toBe(false)
    expect(row1.find('.im-conv-chip.is-todo').exists()).toBe(false)
    expect(todoBtn().attributes('aria-label')).toBe('转待办')
    expect(todoBtn().attributes('aria-pressed')).toBe('false')
    expect(todoBtn().classes()).not.toContain('is-converted-todo')
    expect(useToastHost().items.map((i) => i.text)).toContain('已取消待办')

    // 3. 第三次点击：正常重新创建新待办
    await todoBtn().trigger('click')
    await flushPromises()

    expect(addTaskSpy).toHaveBeenCalledTimes(2)
    expect(data.tasks.some((t) => t.id === 'todo-2')).toBe(true)
    expect(row1.find('.im-conv-chip.is-todo').exists()).toBe(true)
    expect(todoBtn().attributes('aria-label')).toBe('取消待办')
  })

  it('转小记支持首次创建、二次取消与第三次重新创建，并同步清理小记本地缓存', async () => {
    const data = useDataStore()
    let noteSeq = 0
    const addNoteSpy = vi.spyOn(data, 'addNote').mockImplementation(async () => `note-${++noteSeq}`)
    const evictDocSpy = vi.spyOn(data, 'evictDeletedDocLocal')
    vi.spyOn(api, 'fetchConversions').mockResolvedValue([])
    vi.spyOn(api, 'recordConversionsBatch').mockImplementation(async (_roomId, input) => [
      {
        id: `conv-${input.targetId}`,
        seq: input.seqs[0]!,
        kind: 'note',
        status: 'active',
        creatorId: 'wg',
        creatorName: '娃哥',
        mine: true,
        accessible: true,
        targetId: input.targetId,
        targetTitle: '整理一份新版接口联调记录',
        targetStatus: null,
        targetRoute: `/notes?note=${input.targetId}`,
        meta: null,
        createdAt: '2026-12-30T16:02:00+08:00',
        updatedAt: '2026-12-30T16:02:00+08:00',
      },
    ])
    const deleteConvSpy = vi.spyOn(api, 'deleteConversion').mockResolvedValue()

    wrapper = await mountThread()
    const row2 = wrapper.get('article[data-seq="2"]')
    await row2.trigger('pointerenter')
    await flushPromises()
    const noteBtn = () => row2.get('.im-hover-tools button[aria-label="转小记"], .im-hover-tools button[aria-label="取消小记"]')

    // 1. 首次点击：创建小记
    expect(noteBtn().attributes('aria-label')).toBe('转小记')
    await noteBtn().trigger('click')
    await flushPromises()

    expect(addNoteSpy).toHaveBeenCalledTimes(1)
    expect(row2.find('.im-conv-chip.is-note').exists()).toBe(true)
    expect(noteBtn().attributes('aria-label')).toBe('取消小记')
    expect(noteBtn().attributes('aria-pressed')).toBe('true')
    expect(noteBtn().classes()).toContain('is-converted-note')
    expect(useToastHost().items.map((i) => i.text)).toContain('已保存到小记')

    // 2. 二次点击：取消小记
    await noteBtn().trigger('click')
    await flushPromises()

    expect(deleteConvSpy).toHaveBeenCalledTimes(1)
    expect(deleteConvSpy).toHaveBeenCalledWith(room.id, 2, 'conv-note-1', { deleteTarget: true })
    expect(evictDocSpy).toHaveBeenCalledWith('note-1')
    expect(row2.find('.im-conv-chip.is-note').exists()).toBe(false)
    expect(noteBtn().attributes('aria-label')).toBe('转小记')
    expect(noteBtn().attributes('aria-pressed')).toBe('false')
    expect(useToastHost().items.map((i) => i.text)).toContain('已取消小记')

    // 3. 第三次点击：正常重新创建小记
    await noteBtn().trigger('click')
    await flushPromises()

    expect(addNoteSpy).toHaveBeenCalledTimes(2)
    expect(row2.find('.im-conv-chip.is-note').exists()).toBe(true)
    expect(noteBtn().attributes('aria-label')).toBe('取消小记')
  })

  it('快捷键 A 支持对悬停消息执行「创建 → 取消 → 重新创建」完整 Toggle', async () => {
    const data = useDataStore()
    let taskSeq = 0
    const addTaskSpy = vi.spyOn(data, 'addTask').mockImplementation(async (input) => {
      const id = `todo-kb-${++taskSeq}`
      const task = makeTask(id, input.title)
      data.tasks.push(task)
      return { task, persisted: true }
    })
    vi.spyOn(api, 'recordConversionsBatch').mockImplementation(async (_roomId, input) => [
      {
        id: `conv-${input.targetId}`,
        seq: input.seqs[0]!,
        kind: 'todo',
        status: 'active',
        creatorId: 'wg',
        creatorName: '娃哥',
        mine: true,
        accessible: true,
        targetId: input.targetId,
        targetTitle: '下午三点一起核对发布清单',
        targetStatus: '待办',
        targetRoute: `/todo?task=${input.targetId}`,
        meta: null,
        createdAt: '2026-12-30T16:02:00+08:00',
        updatedAt: '2026-12-30T16:02:00+08:00',
      },
    ])
    const deleteConvSpy = vi.spyOn(api, 'deleteConversion').mockResolvedValue()

    wrapper = await mountThread()
    const row1 = wrapper.get('article[data-seq="1"]')
    row1.element.dispatchEvent(new MouseEvent('pointerenter', { bubbles: false, clientX: 200 }))
    await flushPromises()

    // 第一次按 A -> 创建
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true }))
    await flushPromises()
    expect(addTaskSpy).toHaveBeenCalledTimes(1)
    expect(row1.find('.im-conv-chip.is-todo').exists()).toBe(true)

    // 第二次按 A -> 取消
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true }))
    await flushPromises()
    expect(deleteConvSpy).toHaveBeenCalledTimes(1)
    expect(row1.find('.im-conv-chip.is-todo').exists()).toBe(false)

    // 第三次按 A -> 再创建
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true }))
    await flushPromises()
    expect(addTaskSpy).toHaveBeenCalledTimes(2)
    expect(row1.find('.im-conv-chip.is-todo').exists()).toBe(true)
  })

  it('目标已在模块内被手工删除（服务端幂等 200 或 404）时，二次点击仍顺滑解除徽标不报错卡死', async () => {
    const deleteConvSpy = vi
      .spyOn(api, 'deleteConversion')
      .mockRejectedValueOnce(Object.assign(new Error('Not Found'), { response: { status: 404 } }))

    wrapper = await mountThread([
      {
        id: 'conv-stale-todo',
        seq: 1,
        kind: 'todo',
        status: 'active',
        creatorId: 'wg',
        creatorName: '娃哥',
        mine: true,
        accessible: true,
        targetId: 'todo-manually-deleted',
        targetTitle: '已手工删除的待办',
        targetStatus: '待办',
        targetRoute: '/todo?task=todo-manually-deleted',
        meta: null,
        createdAt: '2026-12-30T16:02:00+08:00',
        updatedAt: '2026-12-30T16:02:00+08:00',
      },
    ])

    const row1 = wrapper.get('article[data-seq="1"]')
    expect(row1.find('.im-conv-chip.is-todo').exists()).toBe(true)
    await row1.trigger('pointerenter')
    await flushPromises()

    await row1.trigger('pointerenter')
    await flushPromises()
    await row1.get('.im-hover-tools button[aria-label="取消待办"]').trigger('click')
    await flushPromises()

    expect(deleteConvSpy).toHaveBeenCalledWith(room.id, 1, 'conv-stale-todo', { deleteTarget: true })
    expect(row1.find('.im-conv-chip.is-todo').exists()).toBe(false)
    expect(row1.find('.im-hover-tools button[aria-label="转待办"]').exists()).toBe(true)
    expect(useToastHost().items.map((i) => i.text)).toContain('已取消待办')
    expect(useToastHost().items.some((i) => i.tone === 'error')).toBe(false)
  })

  it('同消息同类型请求进行中触发防连点竞态锁，阻止双击按钮或双击快捷键 A 重复提交', async () => {
    let resolveDelete!: () => void
    const deleteConvSpy = vi.spyOn(api, 'deleteConversion').mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          resolveDelete = resolve
        }),
    )

    wrapper = await mountThread([
      {
        id: 'conv-lock-1',
        seq: 1,
        kind: 'todo',
        status: 'active',
        creatorId: 'wg',
        creatorName: '娃哥',
        mine: true,
        accessible: true,
        targetId: 'todo-lock-1',
        targetTitle: '防连点测试待办',
        targetStatus: '待办',
        targetRoute: '/todo?task=todo-lock-1',
        meta: null,
        createdAt: '2026-12-30T16:02:00+08:00',
        updatedAt: '2026-12-30T16:02:00+08:00',
      },
    ])

    const row1 = wrapper.get('article[data-seq="1"]')
    row1.element.dispatchEvent(new MouseEvent('pointerenter', { bubbles: false, clientX: 200 }))
    await flushPromises()

    // 连续触发点击 + 快捷键 A，在首个请求尚未完成前必须只发出 1 次请求
    const cancelBtn = row1.get('.im-hover-tools button[aria-label="取消待办"]')
    await cancelBtn.trigger('click')
    await cancelBtn.trigger('click')
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true }))
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true }))

    expect(deleteConvSpy).toHaveBeenCalledTimes(1)
    expect(cancelBtn.attributes('disabled')).toBeDefined()

    resolveDelete()
    await flushPromises()

    expect(row1.find('.im-conv-chip.is-todo').exists()).toBe(false)
    expect(deleteConvSpy).toHaveBeenCalledTimes(1)
  })

  it('他人创建的待办/小记徽标不激活当前用户按钮，点击只为本人新建且不误删他人记录', async () => {
    const data = useDataStore()
    const addTaskSpy = vi.spyOn(data, 'addTask').mockImplementation(async (input) => {
      const task = makeTask('todo-mine-1', input.title)
      data.tasks.push(task)
      return { task, persisted: true }
    })
    const deleteConvSpy = vi.spyOn(api, 'deleteConversion').mockResolvedValue()
    vi.spyOn(api, 'recordConversionsBatch').mockResolvedValue([
      {
        id: 'conv-other-todo',
        seq: 1,
        kind: 'todo',
        status: 'active',
        creatorId: 'wd',
        creatorName: '娃弟',
        mine: false,
        accessible: false,
        targetId: null,
        targetTitle: null,
        targetStatus: null,
        targetRoute: null,
        meta: null,
        createdAt: '2026-12-30T16:00:30+08:00',
        updatedAt: '2026-12-30T16:00:30+08:00',
      },
      {
        id: 'conv-mine-todo',
        seq: 1,
        kind: 'todo',
        status: 'active',
        creatorId: 'wg',
        creatorName: '娃哥',
        mine: true,
        accessible: true,
        targetId: 'todo-mine-1',
        targetTitle: '下午三点一起核对发布清单',
        targetStatus: '待办',
        targetRoute: '/todo?task=todo-mine-1',
        meta: null,
        createdAt: '2026-12-30T16:02:00+08:00',
        updatedAt: '2026-12-30T16:02:00+08:00',
      },
    ])

    wrapper = await mountThread([
      {
        id: 'conv-other-todo',
        seq: 1,
        kind: 'todo',
        status: 'active',
        creatorId: 'wd',
        creatorName: '娃弟',
        mine: false,
        accessible: false,
        targetId: null,
        targetTitle: null,
        targetStatus: null,
        targetRoute: null,
        meta: null,
        createdAt: '2026-12-30T16:00:30+08:00',
        updatedAt: '2026-12-30T16:00:30+08:00',
      },
    ])

    const row1 = wrapper.get('article[data-seq="1"]')
    await row1.trigger('pointerenter')
    await flushPromises()
    const btn = row1.get('.im-hover-tools button[aria-label="转待办"]')
    expect(btn.attributes('aria-pressed')).toBe('false')
    expect(btn.classes()).not.toContain('is-converted-todo')

    await btn.trigger('click')
    await flushPromises()

    expect(deleteConvSpy).not.toHaveBeenCalled()
    expect(addTaskSpy).toHaveBeenCalledTimes(1)
  })
})
