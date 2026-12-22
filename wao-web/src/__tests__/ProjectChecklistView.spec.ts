import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DOMWrapper, enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { ref } from 'vue'
import { pageVisibleKey } from '@/composables/pageVisibility'
import { createPinia, setActivePinia } from 'pinia'
import { useDataStore } from '@/stores/data'
import { useSessionStore } from '@/stores/session'
import { savePreference } from '@/api/favorites'
import { useUiStore } from '@/stores/ui'
import { projectWorkItems } from '@/utils/projectWorkItems'
import ProjectChecklistView from '@/components/task/ProjectChecklistView.vue'
import { seedDataStore } from './helpers/seedDataStore'

vi.mock('@/api/favorites', async original => ({ ...await original<object>(), fetchPreference: vi.fn().mockResolvedValue(''), savePreference: vi.fn().mockResolvedValue(undefined) }))
enableAutoUnmount(afterEach)
beforeEach(() => { localStorage.clear(); sessionStorage.clear(); setActivePinia(createPinia()); seedDataStore() })
function setup(error = false, realEditor = false, attach = false, visible = ref(true)) {
  const data = useDataStore()
  data.tasks = [{ ...data.tasks[0]!, id: 'parent', title: '父任务', desc: '父正文', status: '待办', subs: [
    { id: 'child', text: '子任务', desc: '子正文', done: false },
  ] }]
  if (error) {
    vi.spyOn(data, 'taskSaveState').mockReturnValue('error')
    vi.spyOn(data, 'taskSaveError').mockReturnValue('服务器已有新版本')
  }
  const projection = projectWorkItems(data.tasks)
  const wrapper = mount(ProjectChecklistView, {
    attachTo: attach ? document.body : undefined,
    props: { items: projection.items, contextItems: projection.items, itemRefs: projection.refs, showDone: false, collapsed: [], query: '' },
    global: { provide: { [pageVisibleKey as symbol]: visible }, stubs: { RouterLink: { name: 'RouterLink', props: ['to'], template: '<a><slot /></a>' }, TaskDocuments: true, CellMenu: { template: '<div><slot /></div>' }, MarkdownEditor: realEditor ? false : { name: 'MarkdownEditor', props: { modelValue: String, bare: Boolean, disableSelectionMenu: Boolean }, template: '<div>{{ modelValue }}</div>' } } },
  })
  return { data, wrapper }
}
describe('项目清单详情', () => {
  it('输入框和收起后的添加按钮都排在首条子任务之前', async () => {
    const { data, wrapper } = setup(false, false, true)
    const parent = data.tasks[0]!
    parent.subs.unshift({ id:'first', text:'完成一', done:true })
    parent.subs.push({ id:'last', text:'完成二', done:true })
    const projection = projectWorkItems(data.tasks)
    await wrapper.setProps({ items:projection.items, contextItems:projection.items, itemRefs:projection.refs })
    const order = () => wrapper.findAll('.detail-subtask, .child-composer, .add-child-button')
      .map(row => row.find('.child-title').exists() ? row.get('.child-title').text() : '添加入口')
    expect(order()).toEqual(['添加入口','子任务','完成一','完成二'])
    await wrapper.get('[aria-label="子任务名称"]').trigger('keydown', { key:'Escape' })
    expect(order()).toEqual(['添加入口','子任务','完成一','完成二'])
    await wrapper.get('.add-child-button').trigger('click')
    await flushPromises()
    expect(document.activeElement).toBe(wrapper.get('[aria-label="子任务名称"]').element)
  })
  it('通过行菜单添加子任务打开已收起的详情，直接聚焦对应子任务输入框', async () => {
    const { wrapper } = setup(false, false, true)
    await wrapper.get('[aria-label="收起任务详情"]').trigger('click')
    expect(wrapper.find('[aria-label$=" 添加子任务"]').exists()).toBe(false)
    await wrapper.get('[aria-label="任务操作 子任务"]').trigger('click')
    await flushPromises()
    document.querySelector<HTMLButtonElement>('[role="menuitem"][aria-label="添加子任务"]')!.click()
    await flushPromises()
    const input = wrapper.get('[aria-label="子任务名称"]')
    expect(input.isVisible()).toBe(true)
    expect(document.activeElement).toBe(input.element)
  })
  it('真实编辑器在收起、全屏和页签隐藏后保留同一个实例与评论草稿', async () => {
    const visible = ref(true)
    const { wrapper } = setup(false, true, true, visible)
    await vi.dynamicImportSettled(); await flushPromises()
    const component = wrapper.getComponent((await import('@/components/ui/MarkdownEditor.vue')).default)
    const editor = (component.vm as unknown as { editor: import('@tiptap/core').Editor }).editor
    const editorElement = wrapper.get('.tiptap').element
    expect(component.find('.image-actions').exists()).toBe(false)
    expect(component.find('input[type="file"]').exists()).toBe(true)
    expect(wrapper.get('.detail-scroll').element.lastElementChild).toBe(wrapper.get('[aria-label="任务评论"]').element)
    await wrapper.get('[aria-label="评论内容"]').setValue('分享前的评论草稿')
    await wrapper.get('[aria-label="收起任务详情"]').trigger('click')
    await wrapper.get('[aria-label="展开任务详情"]').trigger('click')
    await wrapper.get('[aria-label="全屏任务详情"]').trigger('click')
    expect(document.querySelector('.detail-fullscreen .tiptap')).toBe(editorElement)
    expect(document.querySelector('.detail-fullscreen .detail-scroll')?.lastElementChild?.getAttribute('aria-label')).toBe('任务评论')
    visible.value = false
    await flushPromises()
    expect(document.querySelector('.detail-fullscreen')).toBeNull()
    expect(wrapper.get('.tiptap').element).toBe(editorElement)
    expect(editor.isDestroyed).toBe(false)
    expect(wrapper.get<HTMLTextAreaElement>('[aria-label="评论内容"]').element.value).toBe('分享前的评论草稿')
    expect(document.body.style.overflow).toBe('')
  }, 15000)

  it('收起后保留详情编辑器、标题草稿与选中项，展开和点击任务都能恢复', async () => {
    const { wrapper } = setup(false, false, true)
    const title = wrapper.get<HTMLTextAreaElement>('[aria-label="任务标题"]')
    const editor = wrapper.getComponent({ name: 'MarkdownEditor' }).vm
    await title.setValue('分享前整理的标题')
    await wrapper.get('[aria-label="收起任务详情"]').trigger('click')
    expect(wrapper.get('.checklist-layout').attributes('style')).toContain('minmax(0, 1fr)')
    expect(wrapper.get('.task-detail-host').isVisible()).toBe(false)
    expect(wrapper.get('.checklist-divider').isVisible()).toBe(false)
    expect(wrapper.get('[data-task-id="parent"]').classes()).toContain('selected')
    await wrapper.get('[aria-label="展开任务详情"]').trigger('click')
    expect(wrapper.get('.task-detail-host').isVisible()).toBe(true)
    expect(wrapper.getComponent({ name: 'MarkdownEditor' }).vm).toBe(editor)
    expect(wrapper.get<HTMLTextAreaElement>('[aria-label="任务标题"]').element).toBe(title.element)
    expect(title.element.value).toBe('分享前整理的标题')
    expect(document.activeElement).toBe(wrapper.get('[aria-label="收起任务详情"]').element)
    await wrapper.get('[aria-label="收起任务详情"]').trigger('click')
    await wrapper.get('[data-task-id="sub:parent:child"] .task-select').trigger('click')
    expect(wrapper.get('.task-detail-host').isVisible()).toBe(true)
    expect(title.element.value).toBe('子任务')
  })

  it('全屏移动同一个详情节点，Esc 返回并恢复焦点，保留配色和失败重试', async () => {
    const { data, wrapper } = setup(true, false, true)
    await wrapper.setProps({ palette: 'midnight' })
    const title = wrapper.get<HTMLTextAreaElement>('[aria-label="任务标题"]')
    const editor = wrapper.getComponent({ name: 'MarkdownEditor' }).vm
    const flush = vi.spyOn(data, 'flushTask').mockResolvedValue(undefined)
    const originalOverflow = document.body.style.overflow
    await wrapper.get('[aria-label="全屏任务详情"]').trigger('click')
    const fullscreen = new DOMWrapper(document.body.querySelector<HTMLElement>('[aria-label="任务详情全屏"]')!)
    expect(fullscreen.element.parentElement).toBe(document.body)
    expect(fullscreen.attributes('data-todo-palette')).toBe('midnight')
    expect(fullscreen.find('.checklist-list-pane').exists()).toBe(false)
    expect(fullscreen.get<HTMLTextAreaElement>('[aria-label="任务标题"]').element).toBe(title.element)
    expect(document.body.style.overflow).toBe('hidden')
    expect(document.activeElement).toBe(fullscreen.get('[aria-label="退出任务详情全屏"]').element)
    expect(fullscreen.text()).toContain('服务器已有新版本')
    await fullscreen.get('[aria-label="任务标题"]').trigger('keydown', { key: 'Escape', isComposing: true })
    expect(document.body.querySelector('.detail-fullscreen')).not.toBeNull()
    await fullscreen.get('[aria-label="退出任务详情全屏"]').trigger('keydown', { key: 'Escape' })
    expect(document.body.querySelector('.detail-fullscreen')).toBeNull()
    expect(wrapper.getComponent({ name: 'MarkdownEditor' }).vm).toBe(editor)
    expect(document.activeElement).toBe(wrapper.get('[aria-label="全屏任务详情"]').element)
    expect(document.body.style.overflow).toBe(originalOverflow)
    expect(flush).not.toHaveBeenCalled()
  })

  it('全屏可直接收起，并在账号切换或卸载时释放全屏和滚动锁', async () => {
    const { wrapper } = setup(false, false, true)
    await wrapper.get('[aria-label="全屏任务详情"]').trigger('click')
    await new DOMWrapper(document.body.querySelector('[aria-label="收起任务详情"]')!).trigger('click')
    expect(wrapper.get('.task-detail-host').isVisible()).toBe(false)
    await wrapper.get('[aria-label="展开任务详情"]').trigger('click')
    await wrapper.get('[aria-label="全屏任务详情"]').trigger('click')
    useSessionStore().account = { accountId: 'next-account', member: { id: 'next-member' } } as never
    await flushPromises()
    expect(document.body.querySelector('.detail-fullscreen')).toBeNull()
    expect(document.body.style.overflow).toBe('')
    await wrapper.get('[aria-label="全屏任务详情"]').trigger('click')
    wrapper.unmount()
    expect(document.body.querySelector('.detail-fullscreen')).toBeNull()
    expect(document.body.style.overflow).toBe('')
  })

  it('直接点击子任务日期打开日历，保存到该子项且保持当前详情', async () => {
    const { data, wrapper } = setup()
    data.tasks[0]!.subs[0]!.due = '2026-11-01'
    const originalDue = data.tasks[0]!.due
    const projection = projectWorkItems(data.tasks)
    await wrapper.setProps({ items: projection.items, contextItems: projection.items, itemRefs: projection.refs })
    const update = vi.spyOn(data, 'updateSub')
    vi.spyOn(data, 'flushTask').mockResolvedValue()
    vi.spyOn(data, 'taskSaveState').mockReturnValue('saved')
    const row = wrapper.get('[data-task-id="sub:parent:child"]')
    await row.get('[aria-label="修改 子任务 的截止日期"]').trigger('click')
    await row.get('[aria-label="2026-11-13"]').trigger('click')
    await row.findAll('button').find(button => button.text() === '确定')!.trigger('click')
    await flushPromises()
    expect(update).toHaveBeenCalledWith('parent', 'child', { due: '2026-11-13' })
    expect(data.tasks[0]!.due).toBe(originalDue)
    expect(wrapper.get<HTMLTextAreaElement>('[aria-label="任务标题"]').element.value).toBe('父任务')
  })
  it('详情子任务日期支持清除，取消日历保留原日期', async () => {
    const { data, wrapper } = setup()
    data.tasks[0]!.subs[0]!.due = '2026-11-01'
    const projection = projectWorkItems(data.tasks)
    await wrapper.setProps({ items: projection.items, contextItems: projection.items, itemRefs: projection.refs })
    const update = vi.spyOn(data, 'updateSub')
    vi.spyOn(data, 'flushTask').mockResolvedValue()
    vi.spyOn(data, 'taskSaveState').mockReturnValue('saved')
    const child = wrapper.get('.detail-subtask')
    await child.get('.due-trigger').trigger('click')
    await child.findAll('button').find(button => button.text() === '取消')!.trigger('click')
    expect(update).not.toHaveBeenCalled()
    await child.get('.due-trigger').trigger('click')
    await child.findAll('button').find(button => button.text() === '清除')!.trigger('click')
    await flushPromises()
    expect(update).toHaveBeenCalledWith('parent', 'child', { due: '' })
  })
  it('标题输入法确认保持编辑焦点，普通回车才结束编辑', async () => {
    const { wrapper } = setup()
    const input = wrapper.get<HTMLTextAreaElement>('[aria-label="任务标题"]')
    const blur = vi.spyOn(input.element, 'blur')
    await input.trigger('keydown', { key: 'Enter', isComposing: true })
    await input.trigger('keydown', { key: 'Enter', keyCode: 229 })
    await input.trigger('compositionstart')
    await input.trigger('keydown', { key: 'Enter' })
    expect(blur).not.toHaveBeenCalled()
    await input.trigger('compositionend')
    await input.trigger('keydown', { key: 'Enter' })
    expect(blur).toHaveBeenCalledTimes(1)
  })
  it('清单、详情与子任务的圆圈按优先级着色，勾选和撤销不改变原进度', async () => {
    const { data, wrapper } = setup()
    const task = data.tasks[0]!
    task.pr = 'P0'
    task.status = '待验证'
    task.subs[0]!.status = '进行中'
    task.subs[0]!.pr = 'P2'
    const p = projectWorkItems(data.tasks)
    await wrapper.setProps({ items: p.items, contextItems: p.items, itemRefs: p.refs })
    const row = wrapper.get('[data-task-id="parent"]')
    expect(row.get('.task-progress-circle').attributes('title')).toBe('待验证 · P0 · 最高优先级')
    expect(row.find('.ri-progress-6-line').exists()).toBe(true)
    expect(wrapper.find('.detail-completion .ri-progress-6-line').exists()).toBe(true)
    expect(wrapper.find('.detail-subtask .ri-progress-4-line').exists()).toBe(true)
    expect(wrapper.get('[data-task-id="sub:parent:child"] .task-progress-circle').attributes('title')).toBe('进行中 · P2 · 中优先级')
    await row.get('input[type=checkbox]').setValue(true)
    expect(row.find('.ri-checkbox-circle-fill').exists()).toBe(true)
    await wrapper.get('.detail-completion input').setValue(false)
    expect(row.find('.ri-progress-6-line').exists()).toBe(true)
    expect(task.status).toBe('待验证')
  })
  it('单个更多菜单保留子任务状态操作并保存到真实子项', async () => {
    const { data, wrapper } = setup()
    const update = vi.spyOn(data, 'setSubState')
    const flush = vi.spyOn(data, 'flushTask').mockResolvedValue(undefined)
    expect(wrapper.find('.row-quick-fields').exists()).toBe(false)
    expect(wrapper.find('.row-status').exists()).toBe(false)
    await wrapper.get('[data-task-id="sub:parent:child"] .row-more').trigger('click')
    await flushPromises()
    expect(document.querySelector('[role=menuitemradio][aria-label="已完成"]')).toBeNull()
    const option = document.querySelector('[role=menuitemradio][aria-label="进行中"]')!
    await new DOMWrapper(option).trigger('click')
    await flushPromises()
    expect(update).toHaveBeenCalledWith('parent', 'child', '进行中')
    expect(flush).toHaveBeenCalledWith('parent')
    expect((wrapper.get('[aria-label="任务标题"]').element as HTMLTextAreaElement).value).toBe('子任务')
  })
  it('右键完成后从详情菜单改状态会取消延迟完成', async () => {
    vi.useFakeTimers()
    const { data, wrapper } = setup()
    const patch = vi.spyOn(data, 'patchTask')
    vi.spyOn(data, 'flushTask').mockResolvedValue()
    try {
      await wrapper.get('[data-task-id="parent"]').trigger('contextmenu')
      await flushPromises()
      document.querySelector<HTMLButtonElement>('[role=menu] [aria-label="完成任务"]')!.click()
      await flushPromises()
      expect(patch).not.toHaveBeenCalled()
      await wrapper.get('.more-actions').trigger('click')
      await flushPromises()
      expect(document.querySelector('[role=menu] [aria-label="重新打开任务"]')).toBeTruthy()
      document.querySelector<HTMLButtonElement>('[role=menu] [aria-label="待验证"]')!.click()
      await vi.advanceTimersByTimeAsync(3500)
      expect(patch).toHaveBeenCalledExactlyOnceWith('parent', { status: '待验证' })
    } finally { vi.useRealTimers() }
  })
  it('行内完成沿用可撤销等待，保存失败原位重试', async () => {
    vi.useFakeTimers()
    const { data, wrapper } = setup()
    const patch = vi.spyOn(data, 'patchTask')
    const flush = vi.spyOn(data, 'flushTask').mockResolvedValue(undefined)
    try {
      await wrapper.get('[data-task-id="parent"] input[type=checkbox]').setValue(true)
      expect(patch).not.toHaveBeenCalled()
      expect(wrapper.get('[data-task-id="parent"] input[type=checkbox]').element).toHaveProperty('checked', true)
      await wrapper.get('[data-task-id="parent"] input[type=checkbox]').setValue(false)
      await vi.advanceTimersByTimeAsync(3100)
      expect(patch).not.toHaveBeenCalled()
      vi.spyOn(data, 'taskSaveState').mockReturnValue('error')
      await wrapper.setProps({ query: '父' })
      await wrapper.get('[aria-label="重试保存 父任务"]').trigger('click')
      expect(flush).toHaveBeenCalledWith('parent')
    } finally { wrapper.unmount(); vi.useRealTimers() }
  })

  it('右键子任务同步选中该项和详情，保留浮层菜单', async () => {
    const { wrapper } = setup()
    await wrapper.get('[data-task-id="sub:parent:child"]').trigger('contextmenu')
    await flushPromises()
    expect(wrapper.get('[data-task-id="sub:parent:child"]').classes()).toContain('selected')
    expect((wrapper.get('[aria-label="任务标题"]').element as HTMLTextAreaElement).value).toBe('子任务')
    expect(document.querySelector('[role="menu"]')?.getAttribute('aria-label')).toBe('任务：子任务的操作')
  })
  it('所有子项完成后隐藏箭头，未完成后代恢复箭头且完成项仍可在详情查看', async () => {
    const { data, wrapper } = setup()
    data.tasks[0]!.subs[0]!.done = true
    let p = projectWorkItems(data.tasks)
    await wrapper.setProps({ items:p.items, contextItems:p.items, itemRefs:p.refs, collapsed:['parent'] })
    expect(wrapper.find('[data-task-id="parent"] .tree-toggle').exists()).toBe(false)
    expect(wrapper.get('[aria-label="直属子任务"]').text()).toContain('子任务')
    data.tasks[0]!.subs.push({id:'grand',parentId:'child',text:'未完成后代',done:false})
    p = projectWorkItems(data.tasks)
    await wrapper.setProps({ items:p.items, contextItems:p.items, itemRefs:p.refs })
    expect(wrapper.find('[data-task-id="parent"] .tree-toggle').exists()).toBe(true)
  })
  it('搜索包含已完成子孙任务，清空搜索恢复隐藏规则', async () => {
    const { data, wrapper } = setup()
    data.tasks[0]!.subs.push({ id: 'done-search', parentId: 'child', text: '历史归档验收', done: true })
    const p = projectWorkItems(data.tasks)
    await wrapper.setProps({ items: p.items, contextItems: p.items, itemRefs: p.refs })
    const row = '[data-task-id="sub:parent:done-search"]'
    expect(wrapper.find(row).exists()).toBe(false)
    await wrapper.setProps({ query: '历史归档' })
    expect(wrapper.find(row).exists()).toBe(true)
    expect(wrapper.get(row + ' input[type=checkbox]').element).toHaveProperty('checked', true)
    await wrapper.setProps({ query: '' })
    expect(wrapper.find(row).exists()).toBe(false)
    await wrapper.setProps({ query: '   ' })
    expect(wrapper.find(row).exists()).toBe(false)
  })
  async function clickBodyButton(label: string) {
    const button = [...document.querySelectorAll<HTMLButtonElement>('button')].find(item => item.textContent?.trim() === label)
    expect(button).toBeTruthy()
    button!.click()
    await flushPromises()
  }

  it('右键删除目标任务，取消不写入，失败可重试且不打开完整详情', async () => {
    const { data, wrapper } = setup()
    const remove = vi.spyOn(data, 'deleteTask').mockResolvedValueOnce(false).mockResolvedValueOnce(true)
    const open = vi.spyOn(useUiStore(), 'openTask')
    await wrapper.get('[data-task-id="parent"]').trigger('contextmenu')
    await clickBodyButton('删除任务')
    expect(remove).not.toHaveBeenCalled()
    await clickBodyButton('取消')
    expect(remove).not.toHaveBeenCalled()
    await wrapper.get('[data-task-id="parent"] .task-select').trigger('keydown', { key: 'F10', shiftKey: true })
    await clickBodyButton('删除任务')
    await clickBodyButton('确认删除')
    expect(document.body.textContent).toContain('删除失败，任务已保留')
    await clickBodyButton('重试删除')
    expect(remove).toHaveBeenNthCalledWith(1, 'parent')
    expect(remove).toHaveBeenNthCalledWith(2, 'parent')
    expect(document.querySelector('[role="dialog"]')).toBeNull()
    expect(open).not.toHaveBeenCalled()
  })

  it('详情已完成子任务可右键删除，保留其他子项，保存失败后按原始 ID 重试', async () => {
    const { data, wrapper } = setup()
    data.tasks[0]!.subs[0]!.done = true
    data.tasks[0]!.subs.push({ id: 'nested', parentId: 'child', text: '保留的下级', done: false })
    const sync = async () => {
      const p = projectWorkItems(data.tasks)
      await wrapper.setProps({ items: p.items, contextItems: p.items, itemRefs: p.refs })
    }
    await sync()
    const remove = vi.spyOn(data, 'removeSub')
    const state = vi.spyOn(data, 'taskSaveState').mockReturnValue('saved')
    const flush = vi.spyOn(data, 'flushTask').mockImplementationOnce(async () => { state.mockReturnValue('error') }).mockImplementationOnce(async () => { state.mockReturnValue('saved') })
    await wrapper.get('.detail-subtask input').trigger('contextmenu')
    await clickBodyButton('删除子任务')
    await clickBodyButton('确认删除')
    expect(remove).toHaveBeenCalledWith('parent', 'child')
    expect(data.tasks[0]!.subs.map(sub => sub.id)).toEqual(['nested'])
    expect(data.tasks[0]!.subs[0]!.parentId).toBeNull()
    expect(document.body.textContent).toContain('子任务删除尚未保存')
    await sync()
    await clickBodyButton('重试删除')
    expect(remove).toHaveBeenCalledTimes(1)
    expect(flush).toHaveBeenNthCalledWith(2, 'parent')
    expect(document.querySelector('[role="dialog"]')).toBeNull()
  })

  it('删除处理中不重复提交，切换成员清除确认框', async () => {
    const { data, wrapper } = setup()
    let finish!: (value: boolean) => void
    const remove = vi.spyOn(data, 'deleteTask').mockImplementation(() => new Promise(resolve => { finish = resolve }))
    await wrapper.get('[data-task-id="parent"]').trigger('contextmenu')
    await clickBodyButton('删除任务')
    await clickBodyButton('确认删除')
    const confirm = [...document.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent?.trim() === '确认删除')!
    expect(confirm.disabled).toBe(true)
    confirm.click()
    expect(remove).toHaveBeenCalledTimes(1)
    useSessionStore().accept({ accountId: 'test', member: { id: 'another-member', name: '乙', initial: '乙', role: '', color: '' }, identities: [], createdAt: '' })
    await flushPromises()
    expect(document.querySelector('[role="dialog"]')).toBeNull()
    finish(true)
    await flushPromises()
  })

  it('删除前取消该任务尚未提交的完成计时器', async () => {
    vi.useFakeTimers()
    const { data, wrapper } = setup()
    const status = vi.spyOn(data, 'patchTask')
    vi.spyOn(data, 'deleteTask').mockResolvedValue(true)
    try {
      await wrapper.get('[data-task-id="parent"] input[type=checkbox]').setValue(true)
      await wrapper.get('[data-task-id="parent"]').trigger('contextmenu')
      await clickBodyButton('删除任务')
      await clickBodyButton('确认删除')
      await vi.advanceTimersByTimeAsync(3500)
      expect(status).not.toHaveBeenCalled()
    } finally { wrapper.unmount(); vi.useRealTimers() }
  })

  it('完成保存及失败时只保留本次完成的行，重试成功后不再随正文保存出现', async () => {
    vi.useFakeTimers()
    const { data, wrapper } = setup()
    data.tasks[0]!.subs.push({ id: 'old', text: '早已完成', done: true })
    let phase: 'saved' | 'saving' | 'error' = 'saved'
    vi.spyOn(data, 'taskSaveState').mockImplementation(() => phase)
    const sync = async () => {
      const p = projectWorkItems(data.tasks)
      await wrapper.setProps({ items: p.items, contextItems: p.items, itemRefs: p.refs })
    }
    let finish!: () => void
    vi.spyOn(data, 'flushTask').mockResolvedValueOnce().mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve }))
    vi.spyOn(data, 'setSubState').mockImplementation(() => {
      data.tasks[0]!.subs[0]!.done = true
      phase = 'saving'
    })
    try {
      await sync()
      await wrapper.get('[aria-label="完成 子任务"]').setValue(true)
      await vi.advanceTimersByTimeAsync(3000); await sync()
      expect(wrapper.find('[data-task-id="sub:parent:child"]').exists()).toBe(true)
      expect(wrapper.find('[data-task-id="sub:parent:old"]').exists()).toBe(false)
      phase = 'error'; finish(); await flushPromises(); await sync()
      expect(wrapper.find('[data-task-id="sub:parent:child"]').exists()).toBe(true)
      expect(wrapper.find('[data-task-id="sub:parent:old"]').exists()).toBe(false)
      phase = 'saved'; await sync(); await flushPromises()
      expect(wrapper.find('[data-task-id="sub:parent:child"]').exists()).toBe(false)
      phase = 'saving'; await sync()
      expect(wrapper.find('[data-task-id="sub:parent:child"]').exists()).toBe(false)
    } finally { wrapper.unmount(); vi.useRealTimers() }
  })

  it('编辑父子任务正文时，共享保存状态不显示已完成的子孙任务', async () => {
    const { data, wrapper } = setup()
    data.tasks[0]!.subs.push(
      { id: 'done', text: '已完成子任务', done: true },
      { id: 'grandchild', parentId: 'child', text: '已完成孙任务', done: true },
    )
    const state = vi.spyOn(data, 'taskSaveState').mockReturnValue('saved')
    const sync = async () => {
      const p = projectWorkItems(data.tasks)
      await wrapper.setProps({ items: p.items, contextItems: p.items, itemRefs: p.refs })
    }
    await sync(); await flushPromises()
    for (const id of ['parent', 'sub:parent:child']) {
      await wrapper.get(`[data-task-id="${id}"] .task-select`).trigger('click')
      wrapper.findComponent({ name: 'MarkdownEditor' }).vm.$emit('update:modelValue', '修改正文')
      for (const phase of ['saving', 'error', 'saving', 'saved'] as const) {
        state.mockReturnValue(phase)
        await sync()
        expect(wrapper.find('[data-task-id="sub:parent:done"]').exists()).toBe(false)
        expect(wrapper.find('[data-task-id="sub:parent:grandchild"]').exists()).toBe(false)
      }
    }
    await wrapper.setProps({ showDone: true })
    expect(wrapper.find('[data-task-id="sub:parent:done"]').exists()).toBe(true)
    expect(wrapper.find('[data-task-id="sub:parent:grandchild"]').exists()).toBe(true)
  })

  it('任务复选框右键打开功能菜单，不切换完成状态', async () => {
    const { wrapper, data } = setup()
    const checkbox = wrapper.get('[data-task-id="parent"] input[type=checkbox]')
    const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true })
    checkbox.element.dispatchEvent(event)
    await flushPromises()
    expect(event.defaultPrevented).toBe(true)
    expect(document.body.textContent).toContain('添加子任务')
    expect(data.tasks[0]!.status).toBe('待办')
  })

  it('任务详情不再显示番茄专注入口', async () => {
    const { wrapper } = setup()
    await wrapper.get('[data-task-id="parent"] .task-select').trigger('click')
    expect(wrapper.text()).not.toContain('开始专注')
  })
  it('右键父任务添加子任务，键盘及详情子项可继续添加下级并展开父级', async () => {
    const { data, wrapper } = setup()
    const flush = vi.spyOn(data, 'flushTask').mockResolvedValue()
    vi.spyOn(data, 'taskSaveState').mockReturnValue('saved')
    const add = vi.spyOn(data, 'addSub')
    await wrapper.setProps({ collapsed: ['parent'] })
    await wrapper.get('[data-task-id="parent"]').trigger('contextmenu', { clientX: 100, clientY: 100 })
    await flushPromises()
    const chooseAdd = async () => {
      const button = Array.from(document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')).find(b => b.textContent === '添加子任务')!
      expect(button).toBeTruthy()
      button.click(); await flushPromises()
    }
    await chooseAdd()
    await wrapper.get('[aria-label="子任务名称"]').setValue('新子任务')
    await wrapper.get('.child-composer').trigger('submit')
    await flushPromises()
    expect(add).toHaveBeenCalledWith('parent', '新子任务', undefined)
    expect(flush).toHaveBeenCalledWith('parent')
    expect(wrapper.emitted('toggle')).toContainEqual(['parent'])
    expect(data.tasks[0]!.subs.some(sub => sub.text === '新子任务')).toBe(true)
    await wrapper.get('.detail-subtask .child-title').trigger('keydown', { key:'F10', shiftKey:true })
    await chooseAdd()
    await wrapper.get('[aria-label="子任务名称"]').setValue('再下一层')
    await wrapper.get('.child-composer').trigger('submit'); await flushPromises()
    expect(add).toHaveBeenLastCalledWith('parent', '再下一层', 'child')
    expect(data.tasks[0]!.subs.find(sub => sub.text === '再下一层')?.parentId).toBe('child')
  })

  it('添加输入草稿按父级恢复，空白不提交，失败保留新增项且不重复创建', async () => {
    const { data, wrapper } = setup()
    const add = vi.spyOn(data, 'addSub')
    vi.spyOn(data, 'flushTask').mockRejectedValue(new Error('离线'))
    await wrapper.get('[aria-label="子任务名称"]').setValue('未完成输入')
    await wrapper.findAll('.task-select')[1]!.trigger('click')
    expect((wrapper.get('[aria-label="子任务名称"]').element as HTMLInputElement).value).toBe('')
    await wrapper.findAll('.task-select')[0]!.trigger('click')
    expect((wrapper.get('[aria-label="子任务名称"]').element as HTMLInputElement).value).toBe('未完成输入')
    await wrapper.get('[aria-label="子任务名称"]').setValue('  ')
    await wrapper.get('.child-composer').trigger('submit')
    expect(add).not.toHaveBeenCalled()
    await wrapper.get('[aria-label="子任务名称"]').setValue('保留的子任务')
    await wrapper.get('.child-composer').trigger('submit'); await flushPromises()
    await wrapper.get('.child-composer').trigger('submit'); await flushPromises()
    expect(add).toHaveBeenCalledTimes(1)
    expect(data.tasks[0]!.subs.some(sub => sub.text === '保留的子任务')).toBe(true)
  })

  it('详情直接输入并连续回车创建子任务，输入法确认不会提交', async () => {
    const { data, wrapper } = setup()
    const releases: Array<() => void> = []
    vi.spyOn(data, 'flushTask').mockImplementation(() => new Promise<void>(resolve => { releases.push(resolve) }))
    const add = vi.spyOn(data, 'addSub')
    const input = wrapper.get('[aria-label="子任务名称"]')
    await input.setValue('第一项')
    await input.trigger('keydown', { key:'Enter', isComposing:true })
    expect(add).not.toHaveBeenCalled()
    await input.trigger('keydown', { key:'Enter', keyCode:229 })
    await input.trigger('compositionstart')
    await input.trigger('keydown', { key:'Escape' })
    await wrapper.get('.child-composer').trigger('submit')
    expect(add).not.toHaveBeenCalled()
    expect(wrapper.find('.child-composer').exists()).toBe(true)
    await input.trigger('compositionend')
    await input.trigger('keydown', { key:'Enter' })
    await input.setValue('第二项')
    await input.trigger('keydown', { key:'Enter' })
    expect(add).toHaveBeenCalledTimes(2)
    expect(data.tasks[0]!.subs.map(sub => sub.text)).toEqual(expect.arrayContaining(['第一项', '第二项']))
    releases.forEach(release => release())
  })
  it('子任务保存期间移到标题继续编辑，回执不抢回输入焦点', async () => {
    const { data, wrapper } = setup(false, false, true)
    let finish!: () => void
    vi.spyOn(data, 'flushTask').mockReturnValue(new Promise<void>(resolve => { finish = resolve }))
    const input = wrapper.get<HTMLInputElement>('[aria-label="子任务名称"]')
    await input.setValue('后台保存的子任务'); input.element.focus()
    await input.trigger('keydown', { key: 'Enter' })
    const title = wrapper.get<HTMLTextAreaElement>('[aria-label="任务标题"]')
    title.element.focus()
    finish(); await flushPromises()
    expect(document.activeElement).toBe(title.element)
    expect(data.tasks[0]!.subs.some(sub => sub.text === '后台保存的子任务')).toBe(true)
  })
  it('子任务保存失败后保持连续输入焦点，同成员跨账号的迟到回执不回焦点或显示错误', async () => {
    const session = useSessionStore()
    session.account = { accountId: 'first', member: { id: 'same-member' } } as never
    const { data, wrapper } = setup(false, false, true)
    const releases: Array<() => void> = []
    vi.spyOn(data, 'flushTask').mockImplementation(() => new Promise<void>(resolve => { releases.push(resolve) }))
    vi.spyOn(data, 'taskSaveState').mockReturnValue('error')
    const input = wrapper.get<HTMLInputElement>('[aria-label="子任务名称"]')
    await input.setValue('第一项'); input.element.focus()
    await input.trigger('keydown', { key: 'Enter' }); input.element.blur()
    releases.shift()!(); await flushPromises()
    expect(document.activeElement).toBe(input.element)
    expect(wrapper.get('.child-draft-error').text()).toContain('保存失败')
    await input.setValue('第二项')
    await input.trigger('keydown', { key: 'Enter' }); input.element.blur()
    session.account = { accountId: 'second', member: { id: 'same-member' } } as never
    releases.shift()!(); await flushPromises()
    expect(document.activeElement).not.toBe(input.element)
    expect(wrapper.find('.child-draft-error').exists()).toBe(false)
  })
  it('恢复已选任务时，即使任务稍后加载也直接显示子任务输入', async () => {
    const data = useDataStore()
    data.tasks = [{ ...data.tasks[0]!, id:'late-parent', title:'稍后加载', subs:[] }]
    data.taskLoadState = 'loading'
    sessionStorage.setItem('wao-task-view-v1:::late-test', JSON.stringify({selectedId:'late-parent'}))
    const wrapper = mount(ProjectChecklistView, {
      props:{ stateKey:'late-test', items:[], contextItems:[], itemRefs:{}, showDone:false, collapsed:[], query:'' },
      global:{ stubs:{ RouterLink:true, TaskDocuments:true, MarkdownEditor:true } },
    })
    const projection = projectWorkItems(data.tasks)
    data.taskLoadState = 'loaded'
    await wrapper.setProps({ items:projection.items, contextItems:projection.items, itemRefs:projection.refs })
    expect(wrapper.get('[aria-label="任务标题"]').element).toHaveProperty('value','稍后加载')
    expect(wrapper.find('[aria-label="子任务名称"]').exists()).toBe(true)
  })

  it('真实清单编辑器支持斜线、标题层级及随编辑更新的目录跳转', async () => {
    const { data, wrapper } = setup(false, true)
    await vi.dynamicImportSettled(); await flushPromises()
    const component = wrapper.findComponent((await import('@/components/ui/MarkdownEditor.vue')).default)
    const editor = (component.vm as unknown as { editor: import('@tiptap/core').Editor }).editor
    vi.spyOn(editor.view, 'coordsAtPos').mockReturnValue({ top: 100, bottom: 120, left: 100, right: 100 })
    editor.commands.setContent('<p></p>')
    editor.commands.insertContent('/h1')
    await flushPromises()
    expect(wrapper.find('.slash-menu').exists() || document.querySelector('.slash-menu') !== null).toBe(true)
    await wrapper.get('.tiptap').trigger('keydown', { key: 'Enter' })
    editor.commands.insertContent('一级验收')
    ;(component.vm as unknown as { flush?: () => void }).flush?.()
    await flushPromises()
    expect(wrapper.get('.tiptap h1').text()).toBe('一级验收')
    expect(data.tasks[0]!.desc).toContain('# 一级验收')
    editor.commands.setContent('<h1>重复标题</h1><h2>重复标题</h2>')
    await flushPromises()
    const trigger = wrapper.get('.detail-header .outline-trigger')
    expect(trigger.text()).toContain('大纲')
    expect(wrapper.find('.detail-secondary-actions .outline-trigger').exists()).toBe(false)
    await trigger.trigger('mouseenter')
    expect(trigger.attributes('aria-expanded')).toBe('true')
    await wrapper.get('.description-outline-anchor').trigger('mouseleave')
    expect(trigger.attributes('aria-expanded')).toBe('false')
    await trigger.trigger('click')
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    await flushPromises()
    expect(trigger.attributes('aria-expanded')).toBe('false')
    await trigger.trigger('mouseenter')
    await trigger.trigger('click')
    const links = wrapper.findAll('nav[aria-label="任务描述目录"] button')
    expect(links.map(link => link.text())).toEqual(['重复标题', '重复标题'])
    const target = wrapper.get('.tiptap h2').element as HTMLElement
    target.scrollIntoView = vi.fn()
    await links[1]!.trigger('click')
    expect(target.scrollIntoView).toHaveBeenCalled()
    expect(wrapper.find('nav[aria-label="任务描述目录"]').exists()).toBe(false)
    editor.commands.setContent('<p>没有标题</p>')
    await flushPromises()
    expect(wrapper.find('[aria-label="任务描述目录"]').exists()).toBe(false)
  }, 30000)

  it('右侧标题实时同步列表，子事项编辑正确落点，空标题不覆盖内容', async () => {
    const { data, wrapper } = setup()
    vi.spyOn(data, 'flushTask').mockResolvedValue()
    const patch = vi.spyOn(data, 'patchTask').mockImplementation((id, values) => Object.assign(data.taskById(id)!, values))
    const update = vi.spyOn(data, 'updateSub').mockImplementation((id, child, values) => Object.assign(data.subById(id, child)!, values))
    await wrapper.get('[aria-label="任务标题"]').setValue('新的父标题')
    const sync = async () => { const p = projectWorkItems(data.tasks); await wrapper.setProps({ items:p.items, contextItems:p.items, itemRefs:p.refs }) }
    await sync()
    expect(wrapper.findAll('.task-select')[0]!.text()).toContain('新的父标题')
    expect(patch).toHaveBeenCalledWith('parent', { title:'新的父标题' })
    await wrapper.get('[aria-label="任务标题"]').setValue(' ')
    await wrapper.get('[aria-label="任务标题"]').trigger('blur')
    expect(data.tasks[0]!.title).toBe('新的父标题')
    await wrapper.findAll('.task-select')[1]!.trigger('click')
    await wrapper.get('[aria-label="任务标题"]').setValue('新的子标题')
    await sync()
    expect(update).toHaveBeenCalledWith('parent', 'child', { text:'新的子标题' })
    expect(wrapper.findAll('.task-select')[1]!.text()).toContain('新的子标题')
    expect(data.tasks[0]!.title).toBe('新的父标题')
  })
  it('离开清单串行提交同源子事项，等待期间正文保存不阻止取消', async () => {
    const { data, wrapper } = setup()
    data.tasks[0]!.subs.push({ id:'second', text:'第二子任务', done:false })
    const projection = projectWorkItems(data.tasks)
    await wrapper.setProps({ items:projection.items, contextItems:projection.items, itemRefs:projection.refs })
    let saving = false
    vi.spyOn(data, 'taskSaveState').mockImplementation(() => saving ? 'saving' : 'saved')
    vi.spyOn(data, 'flushTask').mockImplementation(async () => { await Promise.resolve(); saving = false })
    const state = vi.spyOn(data, 'setSubState').mockImplementation(() => { saving = true })
    await wrapper.get('[aria-label="完成 子任务"]').setValue(true)
    saving = true
    await wrapper.setProps({ query:'' })
    expect(wrapper.get('[aria-label="完成 子任务"]').attributes('disabled')).toBeUndefined()
    saving = false
    await wrapper.get('[aria-label="完成 第二子任务"]').setValue(true)
    wrapper.unmount(); await flushPromises()
    expect(state).toHaveBeenCalledWith('parent', 'child', '已完成')
    expect(state).toHaveBeenCalledWith('parent', 'second', '已完成')
  })
  it('taskSaveState 为 saving 期间触发 3 秒延迟完成不丢勾选且正常落盘', async () => {
    vi.useFakeTimers()
    const { data, wrapper } = setup()
    vi.spyOn(data, 'taskSaveState').mockReturnValue('saving')
    const flush = vi.spyOn(data, 'flushTask').mockResolvedValue()
    const patch = vi.spyOn(data, 'patchTask').mockImplementation((id, values) => Object.assign(data.taskById(id)!, values))
    const subState = vi.spyOn(data, 'setSubState').mockImplementation((taskId, subId, state) => {
      const sub = data.subById(taskId, subId)
      if (sub) { sub.done = state === '已完成'; sub.status = state === '已完成' || state === '未开始' ? undefined : state }
    })
    try {
      const parentCheck = wrapper.get('[aria-label="完成 父任务"]')
      const childCheck = wrapper.get('[aria-label="完成 子任务"]')
      expect(parentCheck.attributes('disabled')).toBeUndefined()
      expect(childCheck.attributes('disabled')).toBeUndefined()
      await parentCheck.setValue(true)
      await childCheck.setValue(true)
      await vi.advanceTimersByTimeAsync(3000)
      await flushPromises()
      expect(patch).toHaveBeenCalledWith('parent', { status: '已完成' })
      expect(subState).toHaveBeenCalledWith('parent', 'child', '已完成')
      expect(flush).toHaveBeenCalledWith('parent')
    } finally { wrapper.unmount(); vi.useRealTimers() }
  })
  it('标题输入框聚焦期间外部标题变化不覆写正在输入的内容，且详情编辑器禁用选区浮条', async () => {
    const { data, wrapper } = setup(false, false, true)
    const editorStub = wrapper.getComponent({ name: 'MarkdownEditor' })
    expect(editorStub.props('disableSelectionMenu')).toBe(true)
    const input = wrapper.get<HTMLTextAreaElement>('[aria-label="任务标题"]')
    input.element.focus()
    await input.setValue('')
    data.tasks[0]!.title = '外部回包标题'
    await flushPromises()
    expect(input.element.value).toBe('')
    await input.trigger('blur')
    await flushPromises()
    expect(input.element.value).toBe('外部回包标题')
    input.element.focus()
    await input.setValue('正在编辑的新标题')
    data.tasks[0]!.title = '再次外部同步标题'
    await flushPromises()
    expect(input.element.value).toBe('正在编辑的新标题')
    await wrapper.get('[data-task-id="sub:parent:child"] .task-select').trigger('click')
    await flushPromises()
    expect(input.element.value).toBe('子任务')
  })
  it('完成保留三秒，可再次点击取消且不改原状态；到期才保存并隐藏', async () => {
    vi.useFakeTimers()
    const { data, wrapper } = setup()
    data.tasks[0]!.subs = []
    const sync = async () => {
      const projection = projectWorkItems(data.tasks)
      await wrapper.setProps({ items:projection.items, contextItems:projection.items, itemRefs:projection.refs })
    }
    await sync()
    vi.spyOn(data, 'flushTask').mockResolvedValue()
    const patch = vi.spyOn(data, 'patchTask').mockImplementation((id, values) => { Object.assign(data.taskById(id)!, values) })
    try {
      await wrapper.get('[aria-label="完成 父任务"]').setValue(true)
      await vi.advanceTimersByTimeAsync(2000)
      expect(wrapper.find('.checklist-row').exists()).toBe(true)
      expect(patch).not.toHaveBeenCalled()
      await wrapper.get('[aria-label="完成 父任务"]').setValue(false)
      await vi.advanceTimersByTimeAsync(1500)
      expect(patch).not.toHaveBeenCalled()
      expect(data.tasks[0]!.status).toBe('待办')
      await wrapper.get('[aria-label="完成 父任务"]').setValue(true)
      await vi.advanceTimersByTimeAsync(2999)
      expect(patch).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(1); await sync()
      expect(patch).toHaveBeenCalledWith('parent', { status:'已完成' })
      expect(wrapper.find('.checklist-row').exists()).toBe(false)
      await wrapper.setProps({ showDone:true })
      expect(wrapper.find('.checklist-row').exists()).toBe(true)
    } finally { wrapper.unmount(); vi.useRealTimers() }
  })
  it('宽度键盘调整保存到成员偏好，重新挂载恢复，切换成员隔离', async () => {
    const session = useSessionStore()
    session.accept({ accountId: 'test', member: { id: 'one', name: '甲', initial: '甲', role: '', color: '' }, identities: [], createdAt: '' })
    const { wrapper } = setup()
    await flushPromises()
    const divider = wrapper.get('[role=separator]')
    await divider.trigger('keydown', { key: 'ArrowRight' }); await flushPromises()
    expect(savePreference).toHaveBeenCalledWith('project-checklist-split-v1', expect.any(String))
    const saved = [...vi.mocked(savePreference).mock.calls].reverse().find(call => call[0] === 'project-checklist-split-v1')
    expect(Number(saved?.[1])).toBeCloseTo(.57)
    expect(divider.attributes('aria-valuenow')).toBe('57')
    wrapper.unmount()
    const restored = setup().wrapper
    await flushPromises()
    expect(restored.get('[role=separator]').attributes('aria-valuenow')).toBe('57')
    session.accept({ accountId: 'test', member: { id: 'two', name: '乙', initial: '乙', role: '', color: '' }, identities: [], createdAt: '' })
    await flushPromises()
    expect(restored.get('[role=separator]').attributes('aria-valuenow')).toBe('55')
    await restored.get('[role=separator]').trigger('keydown', { key: 'End' }); await flushPromises()
    expect(Number(restored.get('[role=separator]').attributes('aria-valuenow'))).toBeLessThanOrEqual(75)
  })
  it('旗标优先级保存到当前任务，详情底部显示直属子项并可切换', async () => {
    const { data, wrapper } = setup()
    const patch = vi.spyOn(data, 'patchTask').mockImplementation(() => undefined)
    const update = vi.spyOn(data, 'updateSub').mockImplementation(() => undefined)
    vi.spyOn(data, 'flushTask').mockResolvedValue(undefined)
    await wrapper.get('[aria-label="任务优先级"]').trigger('click')
    await wrapper.findAll('[role=menuitemradio]').find(b => b.text().includes('P0'))!.trigger('click')
    expect(patch).toHaveBeenCalledWith('parent', { pr: 'P0' })
    expect(wrapper.get('[aria-label="直属子任务"]').text()).toContain('子任务')
    await wrapper.setProps({ collapsed: ['parent'] })
    await wrapper.get('.child-title').trigger('click')
    expect((wrapper.get('[aria-label="任务标题"]').element as HTMLTextAreaElement).value).toBe('子任务')
    expect(wrapper.emitted('toggle')).toContainEqual(['parent'])
    await wrapper.setProps({ collapsed:[] })
    expect(wrapper.get('.checklist-row.selected').text()).toContain('子任务')
    expect(wrapper.find('.parent-task-link').exists()).toBe(false)
    expect(wrapper.find('[aria-label="直属子任务"]').exists()).toBe(false)
    await wrapper.get('[aria-label="任务优先级"]').trigger('click')
    await wrapper.findAll('[role=menuitemradio]').find(b => b.text().includes('P1'))!.trigger('click')
    expect(update).toHaveBeenCalledWith('parent', 'child', { pr: 'P1' })
    await wrapper.setProps({ collapsed: ['parent'], items: [...wrapper.props('items')] })
    expect((wrapper.get('[aria-label="任务标题"]').element as HTMLTextAreaElement).value).toBe('子任务')
    await wrapper.get('[data-task-id="parent"] .task-select').trigger('click')
    expect((wrapper.get('[aria-label="任务标题"]').element as HTMLTextAreaElement).value).toBe('父任务')
  })
  it('顶部隐藏旧分组，主任务和子事项保留可用状态', async () => {
    const { data, wrapper } = setup()
    data.projectById(data.tasks[0]!.project)!.taskGroups = [{ id: 'g1', name: '工作' }, { id: 'g2', name: '生活' }]
    const move = vi.spyOn(data, 'moveTaskToGroup').mockImplementation(() => undefined)
    const flush = vi.spyOn(data, 'flushTask').mockResolvedValue(undefined)
    const patch = vi.spyOn(data, 'patchTask').mockImplementation(() => undefined)
    await flushPromises()
    expect(wrapper.find('[aria-label="任务分组"]').exists()).toBe(false)
    expect(move).not.toHaveBeenCalled()
    await wrapper.get('[aria-label="任务状态"]').trigger('click')
    await wrapper.findAll('[role=menuitemradio]').find(b => b.text() === '进行中')!.trigger('click')
    expect(patch).toHaveBeenCalledWith('parent', { status: '进行中' })
    expect(flush).toHaveBeenCalledWith('parent')
    expect(wrapper.get('[aria-label="任务状态"]').text()).not.toContain('已完成')
    await wrapper.findAll('.task-select')[1]!.trigger('click')
    expect(wrapper.find('[aria-label="任务分组"]').exists()).toBe(false)
    await wrapper.get('[aria-label="任务状态"]').trigger('click')
    expect(wrapper.findAll('[role=menuitemradio]')).toHaveLength(3)
  })
  it('侧栏详情只保留标签入口，不显示旧分组和提醒、AI 快捷操作', async () => {
    const { data, wrapper } = setup()
    data.projectById(data.tasks[0]!.project)!.taskGroups = [{ id:'g1', name:'工作' }]
    await wrapper.setProps({ hideGroups:true })
    expect(wrapper.find('.group-chip').exists()).toBe(false)
    const bar = wrapper.get('.detail-secondary-actions')
    expect(bar.find('[aria-label="编辑任务标签"]').exists()).toBe(true)
    expect(bar.text()).not.toMatch(/闹钟|重复与提醒|AI 更新/)
  })
  it('点击子任务只切换右侧卡片，Markdown 写入真实子事项而非父正文', async () => {
    const { data, wrapper } = setup()
    const update = vi.spyOn(data, 'updateSub').mockImplementation(() => undefined)
    const patch = vi.spyOn(data, 'patchTask').mockImplementation(() => undefined)
    await wrapper.findAll('.task-select')[1]!.trigger('click')
    await flushPromises()
    expect((wrapper.get('[aria-label="任务标题"]').element as HTMLTextAreaElement).value).toBe('子任务')
    expect(useUiStore().openTaskId).toBeFalsy()
    wrapper.findComponent({ name: 'MarkdownEditor' }).vm.$emit('update:modelValue', '## 子任务记录')
    await flushPromises()
    expect(update).toHaveBeenCalledWith('parent', 'child', { desc: '## 子任务记录' })
    expect(patch).not.toHaveBeenCalled()
    await wrapper.findAll('.task-select')[0]!.trigger('click')
    expect(wrapper.find('[aria-label="评论内容"]').exists()).toBe(true)
  })
  it('查找子任务保留父级，折叠和筛选移除当前选择后不会展示旧详情', async () => {
    const { wrapper } = setup()
    await wrapper.setProps({ query: '子正文', collapsed: ['parent'] })
    expect(wrapper.findAll('.task-select')).toHaveLength(2)
    await wrapper.findAll('.task-select')[1]!.trigger('click')
    await wrapper.setProps({ query: '', collapsed: ['parent'] })
    expect(wrapper.findAll('.task-select')).toHaveLength(1)
    expect((wrapper.get('[aria-label="任务标题"]').element as HTMLTextAreaElement).value).toBe('父任务')
    await wrapper.setProps({ query: '不存在' })
    expect(wrapper.find('h2').exists()).toBe(false)
    expect(wrapper.text()).toContain('没有匹配的任务')
  })
  it('保存错误保留内容并提供原任务冲突处理入口', async () => {
    const { wrapper } = setup(true)
    await wrapper.setProps({ query: '父' })
    await flushPromises()
    expect(wrapper.text()).toContain('服务器已有新版本')
    await wrapper.findAll('button').find(b => b.text() === '查看保存问题')!.trigger('click')
    expect(useUiStore().openTaskId).toBe('parent')
  })

  it('待办清单将折叠进度胶囊置于标题后，消除左侧占位，以树形引导线与轻权重呈现子任务', async () => {
    const { data, wrapper } = setup()
    data.tasks[0]!.subs = [
      { id: 's1', text: '未完成子项', done: false, pr: 'P2' },
      { id: 's2', text: '已完成子项', done: true, pr: 'P1' },
    ]
    const p = projectWorkItems(data.tasks)
    await wrapper.setProps({ items: p.items, contextItems: p.items, itemRefs: p.refs, showDone: true })
    expect(wrapper.find('.tree-spacer').exists()).toBe(false)
    const parentRow = wrapper.get('[data-task-id="parent"]')
    const lineChildren = Array.from(parentRow.get('.checklist-title-line').element.children).map(el => el.className)
    expect(lineChildren[0]).toContain('task-select')
    expect(lineChildren[1]).toContain('tree-toggle')
    const toggle = parentRow.get('.tree-toggle')
    expect(toggle.attributes('aria-expanded')).toBe('true')
    expect(toggle.text()).toBe('1/2')
    expect(parentRow.classes()).toContain('is-expanded-parent')
    expect(parentRow.find('.parent-tree-stem').exists()).toBe(true)

    const s1Row = wrapper.get('[data-task-id="sub:parent:s1"]')
    const s2Row = wrapper.get('[data-task-id="sub:parent:s2"]')
    expect(parentRow.find('.checklist-check-slot .task-progress-circle.is-md').exists()).toBe(true)
    expect(s1Row.classes()).toEqual(expect.arrayContaining(['is-subtask', 'is-parent-selected']))
    expect(s2Row.classes()).toEqual(expect.arrayContaining(['is-subtask', 'is-parent-selected', 'is-last-in-family']))
    expect(s1Row.find('.checklist-check-slot .task-progress-circle.is-sm').exists()).toBe(true)
    expect(s1Row.find('.subtask-guide.is-branch').exists()).toBe(true)
    expect(s2Row.find('.subtask-guide.is-last').exists()).toBe(true)
    expect(s1Row.text()).not.toContain('↳')

    // 二级嵌套与批量选择复选框共用固定宽槽位，保证多轨树线 0px 居中对齐
    data.tasks[0]!.subs.push({ id: 'g1', parentId: 's1', text: '二级孙子项', done: false, pr: 'P2' })
    const p2 = projectWorkItems(data.tasks)
    await wrapper.setProps({ items: p2.items, contextItems: p2.items, itemRefs: p2.refs, showDone: true })
    const g1Row = wrapper.get('[data-task-id="sub:parent:g1"]')
    expect(g1Row.find('.checklist-check-slot .task-progress-circle.is-sm').exists()).toBe(true)
    expect(g1Row.findAll('.subtask-guide').map(g => g.classes())).toEqual([
      ['subtask-guide', 'is-continue'],
      ['subtask-guide', 'is-last'],
    ])
    await wrapper.setProps({ selectionMode: true })
    expect(parentRow.find('.checklist-check-slot input[type="checkbox"]').exists()).toBe(true)
    expect(g1Row.find('.checklist-check-slot input[type="checkbox"]').exists()).toBe(true)

    await toggle.trigger('click')
    expect(wrapper.emitted('toggle')).toEqual([['parent']])
  })
})
