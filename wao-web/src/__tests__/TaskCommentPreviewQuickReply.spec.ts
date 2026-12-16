import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import TaskQuadrantView from '@/components/task/TaskQuadrantView.vue'
import ProjectChecklistView from '@/components/task/ProjectChecklistView.vue'
import TaskComments from '@/components/task/TaskComments.vue'
import { apiPutTask } from '@/api/board'
import { useDataStore } from '@/stores/data'
import { useSessionStore } from '@/stores/session'
import { useUiStore } from '@/stores/ui'
import { seedDataStore } from './helpers/seedDataStore'
import { projectWorkItems } from '@/utils/projectWorkItems'

vi.mock('@/api/board', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/api/board')>(),
  apiPutTask: vi.fn(async (_id: string, task: import('@/types').Task) => JSON.parse(JSON.stringify(task))),
}))

enableAutoUnmount(afterEach)

let serial = 0

describe('任务预览浮层与跟进标签快速评论', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
    localStorage.clear()
    sessionStorage.clear()
    document.body.innerHTML = ''
    setActivePinia(createPinia())
    const session = useSessionStore()
    session.accept({
      accountId: `quick-comment-${++serial}`,
      member: { id: 'me', name: '本人', initial: '本', role: '', color: '' },
      identities: [],
      createdAt: '',
    })
    const data = seedDataStore()
    data.apiLive = true
    const project = data.projects[0]!
    session.members = [
      session.currentUser,
      { id: 'peer', name: '娃哥', initial: '娃', role: '', color: '' },
    ]
    project.owner = 'me'
    project.members = ['me', 'peer']
    const source = data.tasks[0]!
    data.tasks = [
      {
        ...source,
        id: `t-has-${serial}`,
        project: project.id,
        title: '有评论任务',
        pr: 'P0',
        owner: 'me',
        parts: [],
        status: '待办',
        comments: [{ id: 'c0', who: 'peer', time: '2020-01-01T10:00:00+08:00', text: '旧进展' }],
        subs: [
          {
            id: `sub-${serial}`,
            text: '需要跟进的子任务',
            done: false,
            comments: [{ id: 'sc0', who: 'peer', time: '2026-12-10T09:00:00+08:00', text: '子任务旧评论' }],
          },
        ],
      },
      {
        ...source,
        id: `t-empty-${serial}`,
        project: project.id,
        title: '零评论任务',
        pr: 'P1',
        owner: 'me',
        parts: [],
        status: '待办',
        comments: [],
        subs: [],
      },
    ]
  })

  it('悬停评论标记可直接回车发送快速评论且不打开任务详情', async () => {
    const data = useDataStore()
    const ui = useUiStore()
    const flushSpy = vi.spyOn(data, 'flushTask')
    const wrapper = mount(TaskQuadrantView, {
      attachTo: document.body,
      props: { tasks: data.tasks, selectedIds: [], showDone: false },
    })

    const label = wrapper.get('article .follow-up-trigger')
    await label.trigger('mouseenter')
    await vi.waitFor(() => expect(document.body.querySelector('[aria-label="快速评论"]')).not.toBeNull())

    const textarea = document.body.querySelector<HTMLTextAreaElement>('[aria-label="快速评论"]')!
    textarea.value = '马上对齐数开'
    textarea.dispatchEvent(new Event('input'))
    await flushPromises()
    textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    await flushPromises()

    expect(flushSpy).toHaveBeenCalledWith(`t-has-${serial}`)
    expect(data.taskById(`t-has-${serial}`)?.comments.map(c => c.text)).toEqual(['旧进展', '马上对齐数开'])
    expect(ui.openTaskId).toBeNull()
    expect(document.body.querySelector('.comment-preview')?.textContent).toContain('马上对齐数开')
  })

  it('输入草稿期间移出鼠标浮层保持打开，Esc 与点击外部可关闭且草稿与详情页互通', async () => {
    const data = useDataStore()
    const wrapper = mount(TaskQuadrantView, {
      attachTo: document.body,
      props: { tasks: data.tasks, selectedIds: [], showDone: false },
    })

    const label = wrapper.get('article .follow-up-trigger')
    await label.trigger('mouseenter')
    await vi.waitFor(() => expect(document.body.querySelector('[aria-label="快速评论"]')).not.toBeNull())

    const textarea = document.body.querySelector<HTMLTextAreaElement>('[aria-label="快速评论"]')!
    textarea.focus()
    textarea.dispatchEvent(new FocusEvent('focus', { bubbles: true }))
    textarea.value = '正在写半截的草稿'
    textarea.dispatchEvent(new Event('input'))
    await flushPromises()

    await label.trigger('mouseleave')
    await flushPromises()
    expect(document.body.querySelector('[aria-label="快速评论"]')).not.toBeNull()

    // 验证同任务在详情页 TaskComments 能共享同一份草稿
    const detail = mount(TaskComments, { props: { taskId: `t-has-${serial}` } })
    expect((detail.get('[aria-label="评论内容"]').element as HTMLTextAreaElement).value).toBe('正在写半截的草稿')

    // 点击外部空白应关闭浮层且保留草稿
    document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))
    await flushPromises()
    await vi.waitFor(() => expect(document.body.querySelector('.comment-preview')).toBeNull())
    expect((detail.get('[aria-label="评论内容"]').element as HTMLTextAreaElement).value).toBe('正在写半截的草稿')
  })

  it('零评论也能从行内入口直接写第一条评论，Esc 只关闭评论', async () => {
    const data = useDataStore()
    const wrapper = mount(TaskQuadrantView, {
      attachTo: document.body,
      props: { tasks: data.tasks, selectedIds: [], showDone: false },
    })
    const row = wrapper.get('#quadrant-item-t-empty-' + serial)
    await row.get('.quadrant-title').trigger('click')
    const button = row.get('.quick-comment')
    await button.trigger('mouseenter')
    await new Promise(resolve => setTimeout(resolve, 350))
    expect(document.querySelector('.comment-preview')).toBeNull()
    await button.trigger('click')
    await vi.waitFor(() => expect(document.activeElement?.getAttribute('aria-label')).toBe('快速评论'))
    const box = document.activeElement as HTMLTextAreaElement
    box.value = '第一条反馈'
    box.dispatchEvent(new Event('input'))
    box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    await vi.waitFor(() => expect(data.tasks[1]!.comments[0]?.text).toBe('第一条反馈'))
    expect(row.get('.follow-up').text()).toBe('今天有评论')
    box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await vi.waitFor(() => expect(document.querySelector('.comment-preview')).toBeNull())
    expect(wrapper.find('.quadrant-detail').exists()).toBe(true)
    expect(useUiStore().openTaskId).toBeNull()
  })

  it('无评论时隐藏标签，点击已有评论的标签自动聚焦，发送后标签变为今天有评论', async () => {
    const data = useDataStore()
    const ui = useUiStore()
    const wrapper = mount(TaskQuadrantView, {
      attachTo: document.body,
      props: { tasks: data.tasks, selectedIds: [], showDone: false },
    })

    expect(wrapper.find(`#quadrant-item-t-empty-${serial} .follow-up`).exists()).toBe(false)
    const followButton = wrapper.get(`#quadrant-item-t-has-${serial} button.follow-up-trigger`)
    expect(followButton.text()).toBe('有评论')
    await followButton.trigger('click')
    await flushPromises()

    await vi.waitFor(() => {
      const box = document.body.querySelector<HTMLTextAreaElement>('[aria-label="快速评论"]')
      expect(box).not.toBeNull()
      expect(document.activeElement).toBe(box)
    })

    const box = document.body.querySelector<HTMLTextAreaElement>('[aria-label="快速评论"]')!
    box.value = '补上一条进展'
    box.dispatchEvent(new Event('input'))
    await flushPromises()
    document.body.querySelector<HTMLButtonElement>('[aria-label="发送评论"]')!.click()
    await flushPromises()

    expect(data.taskById(`t-has-${serial}`)?.comments.map(c => c.text)).toContain('补上一条进展')
    expect(wrapper.get(`#quadrant-item-t-has-${serial} .follow-up`).text()).toBe('今天有评论')
    expect(ui.openTaskId).toBeNull()
  })

  it('清单标题不弹出评论，悬停标记保留焦点，点击才聚焦输入框', async () => {
    const projected = projectWorkItems(useDataStore().tasks)
    const wrapper = mount(ProjectChecklistView, {
      attachTo: document.body,
      props: {
        items: projected.items, contextItems: projected.items, itemRefs: projected.refs,
        showDone: false, collapsed: [], query: '', hideGroups: true,
      },
    })
    const row = wrapper.get('.checklist-row')
    const title = row.get<HTMLButtonElement>('.task-select')
    title.element.focus()
    await title.trigger('mouseenter')
    await new Promise(resolve => setTimeout(resolve, 400))
    expect(document.querySelector('.comment-preview')).toBeNull()
    await title.trigger('mouseleave')
    const label = row.get('.follow-up-trigger')
    await label.trigger('mouseenter')
    await vi.waitFor(() => expect(document.querySelector('.comment-preview')?.textContent).toContain('旧进展'))
    expect(document.activeElement).toBe(title.element)
    await label.trigger('mouseleave')
    await vi.waitFor(() => expect(document.querySelector('.comment-preview')).toBeNull())
    await label.trigger('mouseenter')
    await vi.waitFor(() => expect(document.querySelector('.comment-preview')).not.toBeNull())
    await label.trigger('click')
    await vi.waitFor(() => expect(document.activeElement?.getAttribute('aria-label')).toBe('快速评论'))
  })

  it('子任务与 @提及 Esc 交互：按 Esc 先收起提及菜单，且子任务快速评论写入对应子项', async () => {
    const data = useDataStore()
    const task = data.taskById(`t-has-${serial}`)!
    const projected = projectWorkItems([task])
    const wrapper = mount(ProjectChecklistView, {
      attachTo: document.body,
      props: {
        items: projected.items,
        contextItems: projected.items,
        itemRefs: projected.refs,
        showDone: false,
        collapsed: [],
        query: '',
        hideGroups: true,
      },
    })

    const subRow = wrapper.get(`[data-task-id="sub:${task.id}:${task.subs[0]!.id}"]`)
    await subRow.get('button.quick-comment').trigger('click')
    await vi.waitFor(() => expect(document.body.querySelector('[aria-label="快速评论"]')).not.toBeNull())

    const box = document.body.querySelector<HTMLTextAreaElement>('[aria-label="快速评论"]')!
    box.focus()
    box.value = '@'
    box.setSelectionRange(1, 1)
    box.dispatchEvent(new Event('input'))
    await flushPromises()

    expect(document.body.querySelector('[aria-label="提及成员"]')).not.toBeNull()
    // 按一次 Esc 仅关闭 @提及 菜单，不关闭评论浮层
    box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await flushPromises()
    expect(document.body.querySelector('[aria-label="提及成员"]')).toBeNull()
    expect(document.body.querySelector('[aria-label="快速评论"]')).not.toBeNull()

    box.value = '子任务进展已同步'
    box.dispatchEvent(new Event('input'))
    await flushPromises()
    box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    await flushPromises()

    expect(document.querySelector('.comment-preview ol')).toBeNull()
    expect(task.subs[0]!.comments?.map(c => c.text)).toEqual(['子任务旧评论', '子任务进展已同步'])
    expect(task.comments.map(c => c.text)).toEqual(['旧进展'])
  })

  it('保存失败时在浮层展示告警与重试保存按钮，重试成功不重复添加评论', async () => {
    const data = useDataStore()
    vi.mocked(apiPutTask)
      .mockRejectedValueOnce(new Error('网络抖动'))
      .mockImplementationOnce(async (_id, snapshot) => JSON.parse(JSON.stringify(snapshot)))
    const wrapper = mount(TaskQuadrantView, {
      attachTo: document.body,
      props: { tasks: data.tasks, selectedIds: [], showDone: false },
    })

    await wrapper.get('article .follow-up-trigger').trigger('mouseenter')
    await vi.waitFor(() => expect(document.body.querySelector('[aria-label="快速评论"]')).not.toBeNull())

    const box = document.body.querySelector<HTMLTextAreaElement>('[aria-label="快速评论"]')!
    box.value = '失败重试测试'
    box.dispatchEvent(new Event('input'))
    await flushPromises()
    box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    await flushPromises()

    expect(document.body.querySelector('.comment-preview [role="alert"]')?.textContent).toContain('重试保存')
    const retryBtn = Array.from(document.body.querySelectorAll<HTMLButtonElement>('.comment-preview button'))
      .find(btn => btn.textContent?.includes('重试保存任务'))!
    expect(retryBtn).toBeTruthy()
    retryBtn.click()
    await flushPromises()

    expect(data.taskById(`t-has-${serial}`)?.comments.filter(c => c.text === '失败重试测试')).toHaveLength(1)
    expect(document.body.querySelector('.comment-preview [role="alert"]')).toBeNull()
  })
})
