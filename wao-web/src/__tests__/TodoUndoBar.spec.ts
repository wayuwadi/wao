import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { nextTick } from 'vue'
import TodoUndoBar from '@/components/todo/TodoUndoBar.vue'
import { useDataStore } from '@/stores/data'
import { UNDO_BAR_MS, useTodoUndoStore } from '@/stores/todoUndo'
import { clearToasts, useToastHost } from '@/composables/toast'
import { seedDataStore } from './helpers/seedDataStore'

const fetchTaskTime = vi.hoisted(() => vi.fn())
vi.mock('@/api/taskTime', () => ({ fetchTaskTime }))

describe('TODO 完成撤回条', () => {
  let data: ReturnType<typeof useDataStore>
  let undo: ReturnType<typeof useTodoUndoStore>
  let wrapper: VueWrapper | undefined
  let ids: string[]
  const bar = () => document.body.querySelector('.todo-undo-bar') as HTMLElement | null
  const button = (selector: string) => document.body.querySelector(selector) as HTMLButtonElement
  const press = (init: KeyboardEventInit, target: EventTarget = document.body) => {
    const event = new KeyboardEvent('keydown', { key: 'z', bubbles: true, cancelable: true, ...init })
    target.dispatchEvent(event)
    return event
  }
  const mountBar = () => { wrapper = mount(TodoUndoBar, { attachTo: document.body }) }

  beforeEach(() => {
    vi.useFakeTimers()
    localStorage.clear()
    clearToasts()
    fetchTaskTime.mockReset().mockResolvedValue({ nextTaskId: null })
    setActivePinia(createPinia())
    data = useDataStore()
    seedDataStore(data)
    undo = useTodoUndoStore()
    ids = data.tasks.filter(task => task.status !== '已完成').slice(0, 2).map(task => task.id)
  })
  afterEach(() => { wrapper?.unmount(); wrapper = undefined; document.body.innerHTML = ''; vi.useRealTimers() })

  it('完成任务弹出撤回条，点击撤回恢复原状态', async () => {
    mountBar()
    const task = data.taskById(ids[0]!)!
    const original = task.status
    data.toggleComplete(task.id)
    await nextTick()
    expect(bar()?.textContent).toContain(`已完成「${task.title}」`)
    button('.todo-undo-action').click()
    await flushPromises()
    expect(data.taskById(task.id)!.status).toBe(original)
    expect(data.taskById(task.id)!.completedAt ?? null).toBeNull()
    await nextTick()
    expect(bar()).toBeNull()
  })

  it('完成子任务同样可撤回，并恢复进行中等原状态', async () => {
    mountBar()
    const task = data.taskById(ids[0]!)!
    task.subs = [{ id: 's1', text: '子任务甲', done: false, status: '进行中' } as never, { id: 's2', text: '子任务乙', done: true } as never]
    data.setSubState(task.id, 's1', '已完成')
    await nextTick()
    expect(bar()?.textContent).toContain('已完成「子任务甲」')
    button('.todo-undo-action').click()
    await flushPromises()
    expect(task.subs[0]).toMatchObject({ done: false, status: '进行中' })
    expect(task.subs[1]!.done).toBe(true)
  })

  it('任务详情里勾选子任务（toggleStep）也进入撤回栈', async () => {
    const task = data.taskById(ids[0]!)!
    task.subs = [{ id: 's1', text: '子任务甲', done: false } as never]
    data.toggleStep(task.id, 0, 'subs')
    expect(undo.top).toMatchObject({ kind: 'sub', subId: 's1', title: '子任务甲' })
    await undo.undo()
    expect(task.subs[0]!.done).toBe(false)
  })

  it('连续完成多条按 LIFO 逐条撤回，不丢记录', async () => {
    mountBar()
    const [a, b] = ids.map(id => data.taskById(id)!)
    const statusA = a!.status, statusB = b!.status
    data.toggleComplete(a!.id); data.toggleComplete(b!.id)
    await nextTick()
    expect(bar()?.textContent).toContain(b!.title)
    button('.todo-undo-action').click()
    await flushPromises()
    expect(b!.status).toBe(statusB)
    expect(a!.status).toBe('已完成')
    expect(bar()?.textContent).toContain(a!.title)
    press({ ctrlKey: true })
    await flushPromises()
    expect(a!.status).toBe(statusA)
    expect(undo.entries).toHaveLength(0)
  })

  it('约 7 秒后自动收起；悬停与聚焦暂停倒计时，移出恢复', async () => {
    mountBar()
    data.toggleComplete(ids[0]!)
    await nextTick()
    vi.advanceTimersByTime(UNDO_BAR_MS - 1000)
    bar()!.dispatchEvent(new MouseEvent('mouseenter'))
    vi.advanceTimersByTime(60_000)
    await nextTick()
    expect(bar()).not.toBeNull()
    bar()!.dispatchEvent(new MouseEvent('mouseleave'))
    vi.advanceTimersByTime(999)
    expect(undo.entries).toHaveLength(1)
    vi.advanceTimersByTime(2)
    await nextTick()
    expect(bar()).toBeNull()

    data.toggleComplete(ids[1]!)
    await nextTick()
    bar()!.dispatchEvent(new FocusEvent('focusin', { bubbles: true }))
    vi.advanceTimersByTime(60_000)
    expect(undo.entries).toHaveLength(1)
    bar()!.dispatchEvent(new FocusEvent('focusout', { bubbles: true }))
    vi.advanceTimersByTime(UNDO_BAR_MS + 1)
    expect(undo.entries).toHaveLength(0)
  })

  it('关闭按钮收起撤回条', async () => {
    mountBar()
    data.toggleComplete(ids[0]!)
    await nextTick()
    button('.todo-undo-close').click()
    await nextTick()
    expect(bar()).toBeNull()
    expect(data.taskById(ids[0]!)!.status).toBe('已完成')
  })

  it('过长标题用省略号样式截断', async () => {
    mountBar()
    data.taskById(ids[0]!)!.title = '很长的标题'.repeat(40)
    data.toggleComplete(ids[0]!)
    await nextTick()
    const title = bar()!.querySelector('.todo-undo-title') as HTMLElement
    expect(title.title || bar()!.querySelector<HTMLElement>('.todo-undo-text')!.title).toContain('很长的标题')
  })

  describe('Ctrl/Cmd+Z 焦点守卫', () => {
    it('TODO 视图内、焦点在页面上时触发撤回并阻止默认行为', async () => {
      mountBar()
      data.toggleComplete(ids[0]!)
      const event = press({ ctrlKey: true })
      expect(event.defaultPrevented).toBe(true)
      await flushPromises()
      expect(data.taskById(ids[0]!)!.status).not.toBe('已完成')
    })

    it.each(['input', 'textarea', 'select', 'div[contenteditable]', 'div.ProseMirror'])('焦点在 %s 内不触发', async (tag) => {
      mountBar()
      data.toggleComplete(ids[0]!)
      const [name, attr] = tag.split(/[[\].]/)
      const el = document.createElement(name!)
      if (tag.includes('contenteditable')) el.setAttribute('contenteditable', 'true')
      if (tag.includes('ProseMirror')) el.className = 'ProseMirror'
      el.tabIndex = 0
      void attr
      document.body.appendChild(el)
      el.focus()
      const event = press({ ctrlKey: true }, el)
      expect(event.defaultPrevented).toBe(false)
      await flushPromises()
      expect(data.taskById(ids[0]!)!.status).toBe('已完成')
      el.remove()
    })

    it('Shift / Alt / 输入法组合 / 错误修饰键不触发', async () => {
      mountBar()
      data.toggleComplete(ids[0]!)
      press({ ctrlKey: true, shiftKey: true })
      press({ ctrlKey: true, altKey: true })
      press({ ctrlKey: true, isComposing: true })
      press({ metaKey: true })
      press({})
      press({ ctrlKey: true, key: 'x' })
      await flushPromises()
      expect(data.taskById(ids[0]!)!.status).toBe('已完成')
    })

    it('撤回栈为空时不拦截浏览器默认行为', () => {
      mountBar()
      expect(press({ ctrlKey: true }).defaultPrevented).toBe(false)
    })

    it('非 TODO 视图（撤回条未挂载或已卸载）不响应', async () => {
      data.toggleComplete(ids[0]!)
      press({ ctrlKey: true })
      await flushPromises()
      expect(data.taskById(ids[0]!)!.status).toBe('已完成')
      mountBar()
      wrapper!.unmount(); wrapper = undefined
      data.toggleComplete(ids[1]!)
      press({ ctrlKey: true })
      await flushPromises()
      expect(data.taskById(ids[1]!)!.status).toBe('已完成')
    })
  })

  it('请求撤回期间禁用重复点击，只提交一次', async () => {
    data.apiLive = true
    let release!: () => void
    const flush = vi.spyOn(data, 'flushTask').mockImplementation(() => new Promise<void>(resolve => { release = resolve }))
    vi.spyOn(data, 'taskSaveState').mockReturnValue('saved')
    mountBar()
    data.toggleComplete(ids[0]!)
    await nextTick()
    const action = button('.todo-undo-action')
    action.click(); action.click()
    press({ ctrlKey: true })
    await nextTick()
    expect(action.disabled).toBe(true)
    expect(flush).toHaveBeenCalledTimes(1)
    release()
    await flushPromises()
    expect(undo.entries).toHaveLength(0)
  })

  it('父任务完成只恢复本次新变成已完成的子任务，不动原本已完成的', async () => {
    const task = data.taskById(ids[0]!)!
    task.subs = [{ id: 's1', text: '原本未完成', done: false } as never, { id: 's2', text: '早已完成', done: true } as never]
    // 模拟「完成父任务时连带完成了未完成子任务」：patchTask 前后做差集快照。
    const patch = data.patchTask
    patch(task.id, { status: '已完成', subs: task.subs.map(sub => ({ ...sub, done: true })) as never })
    expect(undo.top!.cascaded).toEqual([{ subId: 's1', state: '未开始' }])
    await undo.undo()
    expect(task.status).not.toBe('已完成')
    expect(task.subs.map(sub => sub.done)).toEqual([false, true])
  })

  it('目标任务已删除：提示错误并清理栈项', async () => {
    data.toggleComplete(ids[0]!)
    data.tasks = data.tasks.filter(task => task.id !== ids[0])
    expect(await undo.undo()).toBe(false)
    expect(undo.entries).toHaveLength(0)
    expect(useToastHost().items.some(item => item.tone === 'error' && item.text.includes('已被删除'))).toBe(true)
  })

  it('重复任务已生成下一次：拒绝撤回，保持已完成并给出安全提示', async () => {
    data.apiLive = true
    fetchTaskTime.mockResolvedValue({ nextTaskId: 'next-1' })
    const flush = vi.spyOn(data, 'flushTask')
    data.toggleComplete(ids[0]!)
    expect(await undo.undo()).toBe(false)
    expect(data.taskById(ids[0]!)!.status).toBe('已完成')
    expect(flush).not.toHaveBeenCalled()
    expect(useToastHost().items.some(item => item.tone === 'error' && item.text.includes('重复任务'))).toBe(true)
    expect(undo.entries).toHaveLength(0)
  })

  it('无法确认重复规则时保守取消撤回', async () => {
    data.apiLive = true
    fetchTaskTime.mockRejectedValue(new Error('offline'))
    data.toggleComplete(ids[0]!)
    expect(await undo.undo()).toBe(false)
    expect(data.taskById(ids[0]!)!.status).toBe('已完成')
    expect(useToastHost().items.some(item => item.text.includes('已取消撤回'))).toBe(true)
  })

  it('接口保存失败：非阻塞错误提示并清理栈项', async () => {
    data.apiLive = true
    vi.spyOn(data, 'flushTask').mockResolvedValue(undefined)
    vi.spyOn(data, 'taskSaveState').mockReturnValue('error')
    data.toggleComplete(ids[0]!)
    expect(await undo.undo()).toBe(false)
    expect(undo.entries).toHaveLength(0)
    expect(useToastHost().items.some(item => item.tone === 'error' && item.text.includes('保存失败'))).toBe(true)
  })

  it('手动已重新打开的任务，撤回时给出提示而不是重复写入', async () => {
    data.toggleComplete(ids[0]!)
    data.toggleComplete(ids[0]!)
    expect(await undo.undo()).toBe(false)
    expect(undo.entries).toHaveLength(0)
  })
})
