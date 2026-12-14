import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import ProjectDetailView from '@/views/ProjectDetailView.vue'
import { useDataStore } from '@/stores/data'
import { seedDataStore } from './helpers/seedDataStore'

enableAutoUnmount(afterEach)
vi.mock('@/api/favorites', async (original) => ({
  ...await original<typeof import('@/api/favorites')>(),
  fetchPreference: vi.fn().mockResolvedValue('[]'),
  savePreference: vi.fn().mockResolvedValue(undefined),
}))

async function open(view = 'list') {
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/projects/:id', component: { template: '<div />' } }] })
  await router.push(`/projects/p1?view=${view}`)
  return mount(ProjectDetailView, { global: { plugins: [router] }, attachTo: document.body })
}

describe('项目详情读取状态', () => {
  beforeEach(() => { localStorage.clear(); setActivePinia(createPinia()) })

  it('表格仅有收尾任务时解释隐藏原因，查看入口复用完成显示偏好', async () => {
    const data = seedDataStore()
    const task = data.tasksByProject('p1')[0]!
    task.status = '已完成'
    task.subs = []
    data.tasks = [task]
    const wrapper = await open()
    await flushPromises()
    expect(wrapper.text()).toContain('1 项任务已收尾并收起')
    await wrapper.findAll('button').find(button => button.text() === '查看已完成')!.trigger('click')
    expect(wrapper.text()).not.toContain('任务已收尾并收起')
    expect(wrapper.text()).toContain(task.title)
  })

  it('父任务已完成但还有未收尾子项不显示隐藏提示，读取失败也不声称已收尾', async () => {
    const data = seedDataStore()
    const task = data.tasksByProject('p1')[0]!
    task.status = '已完成'
    task.subs = [{ id: 'unfinished', text: '还有一步', done: false }]
    data.tasks = [task]
    const wrapper = await open()
    await flushPromises()
    expect(wrapper.text()).not.toContain('任务已收尾并收起')
    expect(wrapper.text()).toContain(task.title)
    task.subs = []
    data.taskLoadState = 'error'
    await flushPromises()
    expect(wrapper.text()).not.toContain('任务已收尾并收起')
  })

  it('初次加载、读取失败与确实不可访问分开，失败可重试', async () => {
    const data = useDataStore()
    const retry = vi.spyOn(data, 'hydrate').mockResolvedValue()
    const wrapper = await open()
    expect(wrapper.find('.wao-read-placeholder[aria-busy="true"]').exists()).toBe(true)
    expect(wrapper.text()).not.toContain('正在加载项目信息')
    expect(wrapper.text()).not.toContain('项目不存在')
    data.loadStates.projects = 'error'
    await flushPromises()
    expect(wrapper.get('[role="alert"]').text()).toContain('暂时无法确认项目是否可访问')
    await wrapper.get('.missing button').trigger('click')
    expect(retry).toHaveBeenCalledOnce()
    data.loadStates.projects = 'loaded'
    await flushPromises()
    expect(wrapper.text()).toContain('项目不存在或当前账号无权访问')
  })

  it.each(['list', 'board', 'group', 'quadrant'])('%s 首次任务失败不展示空视图或伪零值，恢复后显示真正空数据', async (view) => {
    const data = seedDataStore()
    data.tasks = []
    data.taskLoadState = 'error'
    const wrapper = await open(view)
    expect(wrapper.text()).toContain('暂时无法确认任务数量')
    expect(wrapper.get('.project-normal-tasks').isVisible()).toBe(false)
    expect(wrapper.get('.project-task-count').text()).toBe('任务 —')
    data.taskLoadState = 'loading'
    await flushPromises()
    expect(wrapper.find('.project-task-content[aria-busy="true"]').exists()).toBe(true)
    expect(wrapper.text()).not.toContain('正在加载任务')
    expect(wrapper.get('.project-normal-tasks').isVisible()).toBe(false)
    data.taskLoadState = 'loaded'
    await flushPromises()
    expect(wrapper.get('.project-normal-tasks').isVisible()).toBe(true)
    expect(wrapper.get('.project-task-count').text()).toBe('任务 0')
  })

  it('拖动列宽时捕获指针，失焦后撤销调整并停止跟随', async () => {
    seedDataStore()
    const wrapper = await open()
    const grip = wrapper.get<HTMLElement>('th[data-column-key="title"] .column-resize-handle')
    const width = Number(grip.attributes('aria-valuenow'))
    grip.element.setPointerCapture = vi.fn()
    grip.element.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 3, clientX: 120 }))
    expect(grip.element.setPointerCapture).toHaveBeenCalledWith(3)
    window.dispatchEvent(new PointerEvent('pointermove', { pointerId: 3, clientX: 160 }))
    await flushPromises()
    expect(Number(grip.attributes('aria-valuenow'))).toBe(width + 40)
    window.dispatchEvent(new Event('blur'))
    window.dispatchEvent(new PointerEvent('pointermove', { pointerId: 3, clientX: 180 }))
    await flushPromises()
    expect(Number(grip.attributes('aria-valuenow'))).toBe(width)
  })

  it('已有任务刷新失败保留原视图、快速新建输入和内容，恢复不重建视图', async () => {
    const data = seedDataStore()
    const wrapper = await open()
    const taskTitle = data.tasksByProject('p1')[0]!.title
    const table = wrapper.get('.project-normal-tasks').element
    await wrapper.get('[aria-label="快速新建任务"]').trigger('click')
    const draft = '.project-task-table input[placeholder^="任务标题"]'
    await wrapper.get(draft).setValue('保留草稿')
    data.taskLoadState = 'error'
    data.loadStates.projects = 'error'
    await flushPromises()
    expect(wrapper.text()).toContain('当前保留已读取的任务及未保存输入')
    expect(wrapper.text()).toContain('当前显示上次读取的项目信息')
    expect(wrapper.get<HTMLInputElement>(draft).element.value).toBe('保留草稿')
    await wrapper.get(draft).setValue('')
    expect(wrapper.get('.project-normal-tasks').element).toBe(table)
    expect(wrapper.get('.project-normal-tasks').isVisible()).toBe(true)
    expect(wrapper.text()).toContain(taskTitle)
    data.taskLoadState = 'loaded'
    data.loadStates.projects = 'loaded'
    await flushPromises()
    expect(wrapper.get('.project-normal-tasks').element).toBe(table)
    expect(wrapper.text()).not.toContain('刷新失败')
  })
})
