import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { defineComponent } from 'vue'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import TaskNlCommandDialog from '@/components/task/TaskNlCommandDialog.vue'
import TaskTemplateSaveDialog from '@/components/task/TaskTemplateSaveDialog.vue'
import TaskQuickActionDialog from '@/components/task/TaskQuickActionDialog.vue'
import TaskAlarmDialog from '@/components/task/TaskAlarmDialog.vue'
import { useSessionStore } from '@/stores/session'
import { seedDataStore } from './helpers/seedDataStore'
import { alarmKey, localMinute, provideTaskAlarms } from '@/composables/taskAlarms'
import { saveTaskTemplate } from '@/api/taskTemplates'

const assistantApi = vi.hoisted(() => ({
  fetchAiCapabilities: vi.fn(),
}))

const queueMock = vi.hoisted(() => ({
  enqueue: vi.fn(),
  resolve: vi.fn(),
  retryInstruction: vi.fn(),
}))

vi.mock('@/api/assistant', () => ({
  fetchAiCapabilities: assistantApi.fetchAiCapabilities,
}))

vi.mock('@/api/taskNl', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/taskNl')>()
  return {
    ...actual,
    newTaskNlRequestId: () => 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
  }
})

vi.mock('@/api/taskTemplates', () => ({
  fetchTaskTemplates: vi.fn(),
  saveTaskTemplate: vi.fn(),
  deleteTaskTemplate: vi.fn(),
  createTaskFromTemplate: vi.fn(),
}))

vi.mock('@/stores/taskNlQueue', () => ({
  useTaskNlQueueStore: () => queueMock,
}))

enableAutoUnmount(afterEach)

describe('E34 待办快捷指令与模板弹窗组单焦点减噪与键盘闭环', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    localStorage.clear()
    sessionStorage.clear()
    setActivePinia(createPinia())
    useSessionStore().accept({
      accountId: 'acc1',
      member: { id: 'me', name: '成员', initial: '成', role: '', color: '' },
      identities: [],
      createdAt: '',
    })
    const data = seedDataStore()
    data.tasks = [
      {
        ...data.tasks[0]!,
        id: 't1',
        number: 18,
        title: '接口联调与验收',
        status: '待办',
        pr: 'P2',
        subs: [{ id: 's1', text: '补齐单测', done: false }],
        comments: [],
      },
    ]
    assistantApi.fetchAiCapabilities.mockResolvedValue([
      {
        id: 'local-codex',
        label: '本机 Codex',
        provider: 'codex',
        executionMode: 'LOCAL_CODEX',
        available: true,
        message: '已就绪',
      },
    ])
  })

  afterEach(() => {
    document.body.innerHTML = ''
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('TaskNlCommandDialog 移除冗余副标题并折叠示例，支持自动聚焦、Cmd/Ctrl+Enter、Esc 与卸载清理', async () => {
    const addSpy = vi.spyOn(window, 'addEventListener')
    const removeSpy = vi.spyOn(window, 'removeEventListener')

    const wrapper = mount(TaskNlCommandDialog, {
      attachTo: document.body,
      props: { mode: 'CREATE', defaultProjectId: 'p1', defaultProjectName: '产品迭代' },
      global: { stubs: { Teleport: true } },
    })
    await flushPromises()

    expect(wrapper.text()).not.toContain('描述你想做的事、时间或步骤')
    expect(wrapper.text()).not.toContain('若指令里提到具体清单会自动匹配')
    expect(wrapper.find('details.examples-fold').exists()).toBe(true)
    expect(wrapper.findAll('.wao-button--primary')).toHaveLength(1)

    const textarea = wrapper.get('textarea').element as HTMLTextAreaElement
    expect(document.activeElement).toBe(textarea)

    await wrapper.get('textarea').setValue('明天上午10点评审方案')
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, cancelable: true }))
    await flushPromises()
    expect(queueMock.enqueue).toHaveBeenCalledTimes(1)
    expect(wrapper.emitted('close')).toHaveLength(1)

    // Esc 关闭
    const wrapper2 = mount(TaskNlCommandDialog, {
      attachTo: document.body,
      props: { mode: 'UPDATE', taskId: 't1' },
      global: { stubs: { Teleport: true } },
    })
    await flushPromises()
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }))
    expect(wrapper2.emitted('close')).toHaveLength(1)

    const keydownAdds = addSpy.mock.calls.filter(([type]) => type === 'keydown').length
    wrapper.unmount()
    wrapper2.unmount()
    const keydownRemoves = removeSpy.mock.calls.filter(([type]) => type === 'keydown').length
    expect(keydownRemoves).toBeGreaterThanOrEqual(keydownAdds)
  })

  it('TaskTemplateSaveDialog 移除冗余说明，仅主按钮为品牌蓝，支持自动聚焦、Cmd/Ctrl+Enter、Esc 与卸载清理', async () => {
    const addSpy = vi.spyOn(window, 'addEventListener')
    const removeSpy = vi.spyOn(window, 'removeEventListener')
    vi.mocked(saveTaskTemplate).mockImplementation(async (id, content) => ({ id, content }))

    const wrapper = mount(TaskTemplateSaveDialog, {
      attachTo: document.body,
      props: { taskId: 't1' },
      global: { stubs: { Teleport: true } },
    })
    await flushPromises()

    expect(wrapper.text()).not.toContain('新任务负责人设为自己')
    expect(wrapper.findAll('.wao-button--primary')).toHaveLength(1)

    const input = wrapper.get('[aria-label="模板名称"]').element as HTMLInputElement
    expect(document.activeElement).toBe(input)

    // Esc 关闭
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }))
    expect(wrapper.emitted('close')).toHaveLength(1)

    // Cmd + Enter 快捷保存
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', metaKey: true, cancelable: true }))
    await flushPromises()
    expect(saveTaskTemplate).toHaveBeenCalledTimes(1)
    expect(wrapper.emitted('close')).toHaveLength(2)

    const keydownAdds = addSpy.mock.calls.filter(([type]) => type === 'keydown').length
    wrapper.unmount()
    const keydownRemoves = removeSpy.mock.calls.filter(([type]) => type === 'keydown').length
    expect(keydownRemoves).toBeGreaterThanOrEqual(keydownAdds)
  })

  it('TaskQuickActionDialog 在子任务与优先级模式均统一单焦点品牌蓝主按钮，支持自动聚焦、Ctrl+Enter 与 Esc', async () => {
    const addSpy = vi.spyOn(window, 'addEventListener')
    const removeSpy = vi.spyOn(window, 'removeEventListener')

    // child 模式
    const childWrapper = mount(TaskQuickActionDialog, {
      attachTo: document.body,
      props: { taskId: 't1', mode: 'child' },
      global: { stubs: { Teleport: true } },
    })
    await flushPromises()
    expect(childWrapper.findAll('.wao-button--primary')).toHaveLength(1)
    expect(document.activeElement).toBe(childWrapper.get('input').element)
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }))
    expect(childWrapper.emitted('close')).toHaveLength(1)
    childWrapper.unmount()

    // priority 模式
    const data = seedDataStore()
    data.tasks = [
      {
        ...data.tasks[0]!,
        id: 't1',
        number: 18,
        title: '接口联调与验收',
        status: '待办',
        pr: 'P2',
        subs: [{ id: 's1', text: '补齐单测', done: false }],
        comments: [],
      },
    ]
    const flushSpy = vi.spyOn(data, 'flushTask').mockResolvedValue(undefined)
    const priorityWrapper = mount(TaskQuickActionDialog, {
      attachTo: document.body,
      props: { taskId: 't1', mode: 'priority' },
      global: { stubs: { Teleport: true } },
    })
    await flushPromises()
    expect(priorityWrapper.findAll('.wao-button--primary')).toHaveLength(1)
    expect(document.activeElement).toBe(priorityWrapper.get('select').element)
    await priorityWrapper.get('select').setValue('P0')
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, cancelable: true }))
    await flushPromises()
    expect(flushSpy).toHaveBeenCalledWith('t1')
    expect(priorityWrapper.emitted('close')).toHaveLength(1)

    const keydownAdds = addSpy.mock.calls.filter(([type]) => type === 'keydown').length
    priorityWrapper.unmount()
    const keydownRemoves = removeSpy.mock.calls.filter(([type]) => type === 'keydown').length
    expect(keydownRemoves).toBeGreaterThanOrEqual(keydownAdds)
  })

  it('TaskAlarmDialog 移除冗余说明长句，支持自动聚焦时间框、Cmd/Ctrl+Enter 保存、Esc 关闭与卸载清理', async () => {
    const addSpy = vi.spyOn(window, 'addEventListener')
    const removeSpy = vi.spyOn(window, 'removeEventListener')
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    const future = new Date(2031, 4, 10, 14, 30).getTime()
    vi.setSystemTime(future - 120000)

    let host!: ReturnType<typeof provideTaskAlarms>
    const wrapper = mount(
      defineComponent({
        components: { TaskAlarmDialog },
        setup() {
          host = provideTaskAlarms()
          return {}
        },
        template: '<TaskAlarmDialog />',
      }),
      { attachTo: document.body, global: { stubs: { Teleport: true } } },
    )
    await flushPromises()

    const key = alarmKey('t1')
    host.show(key)
    await flushPromises()

    expect(wrapper.text()).not.toContain('请保持页面打开')
    expect(wrapper.text()).not.toContain('允许系统通知后')
    expect(wrapper.findAll('.wao-button--primary')).toHaveLength(1)

    const timeInput = wrapper.get('input').element as HTMLInputElement
    expect(document.activeElement).toBe(timeInput)

    // Ctrl + Enter 保存闹钟
    host.editor.value!.value = localMinute(future)
    await flushPromises()
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, cancelable: true }))
    await flushPromises()
    expect(host.items.value[key]).toBe(future)
    expect(host.editor.value).toBeUndefined()

    // 重新打开后 Esc 关闭
    host.show(key)
    await flushPromises()
    expect(host.editor.value).toBeDefined()
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }))
    await flushPromises()
    expect(host.editor.value).toBeUndefined()

    const keydownAdds = addSpy.mock.calls.filter(([type]) => type === 'keydown').length
    wrapper.unmount()
    const keydownRemoves = removeSpy.mock.calls.filter(([type]) => type === 'keydown').length
    expect(keydownRemoves).toBeGreaterThanOrEqual(keydownAdds)
  })

  it('4 枚待办弹窗源码严守 0 backdrop-filter 与 0 infinite 无限动画红线', () => {
    const files = [
      'components/task/TaskNlCommandDialog.vue',
      'components/task/TaskTemplateSaveDialog.vue',
      'components/task/TaskQuickActionDialog.vue',
      'components/task/TaskAlarmDialog.vue',
    ]
    for (const rel of files) {
      const src = readFileSync(resolve(__dirname, '..', rel), 'utf8')
      expect(src, `${rel} 不得包含 backdrop-filter`).not.toMatch(/backdrop-filter/i)
      expect(src, `${rel} 不得包含 infinite 动画`).not.toMatch(/\binfinite\b/i)
    }
  })
})
