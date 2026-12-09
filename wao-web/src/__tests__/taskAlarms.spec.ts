import { createPinia, setActivePinia } from 'pinia'
import { defineComponent } from 'vue'
import { mount, flushPromises, type VueWrapper } from '@vue/test-utils'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useSessionStore } from '@/stores/session'
import { useDataStore } from '@/stores/data'
import { seedDataStore } from './helpers/seedDataStore'
import { alarmKey, localMinute, provideTaskAlarms } from '@/composables/taskAlarms'
import { clearToasts, useToastHost } from '@/composables/toast'
import TaskAlarmButton from '@/components/task/TaskAlarmButton.vue'
import TaskAlarmDialog from '@/components/task/TaskAlarmDialog.vue'

let host: ReturnType<typeof provideTaskAlarms>, wrapper: VueWrapper
const parent = alarmKey('parent'), child = alarmKey('parent', 'child')
const first = new Date(2031, 2, 2, 10, 15).getTime()
const second = first + 60000
const start = async () => {
  wrapper = mount(defineComponent({
    components: { TaskAlarmButton, TaskAlarmDialog },
    setup() { host = provideTaskAlarms() },
    template: '<TaskAlarmButton task-id="parent"/><TaskAlarmButton task-id="parent" sub-id="child" compact/><TaskAlarmDialog/>',
  }), { global: { stubs: { teleport: true } } })
  await flushPromises()
}
async function set(key: string, time: number) {
  host.show(key)
  host.editor.value!.value = localMinute(time)
  await host.save()
  await flushPromises()
}
beforeEach(() => {
  localStorage.clear()
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
  vi.setSystemTime(first - 60000)
  setActivePinia(createPinia())
  useSessionStore().account = { accountId: 'a', member: { id: 'me' } } as never
  const data = seedDataStore()
  data.tasks = [{ ...data.tasks[0]!, id: 'parent', title: '项目', status: '待办',
    subs: [{ id: 'child', text: '校对', done: false }] }]
})
afterEach(() => {
  wrapper.unmount()
  clearToasts()
  delete window.waoDesktop
  vi.useRealTimers()
})
it('子任务行直接设闹钟，独立改期、恢复、取消，主任务到点仅提醒一次', async () => {
  await start()
  await wrapper.get('[aria-label="设置闹钟 · 校对"]').trigger('click')
  await wrapper.get('input').setValue('1015')
  await wrapper.findAll('button').find(b => b.text() === '保存闹钟')!.trigger('click')
  await flushPromises()
  expect(host.items.value[child]).toBe(first)
  await set(parent, first)
  await set(child, second)
  wrapper.unmount()
  await start()
  expect(host.items.value).toEqual({ [parent]: first, [child]: second })
  host.show(child)
  await host.save(true)
  expect(host.items.value).toEqual({ [parent]: first })
  await vi.advanceTimersByTimeAsync(125000)
  expect(useToastHost().items.filter(t => t.text.startsWith('闹钟 ·')).map(t => t.text)).toEqual(['闹钟 · 项目'])
})
it('拒绝过去时间，另一窗口修改后保留最新结果', async () => {
  await start()
  await set(parent, first - 120000)
  expect(host.error.value).toContain('未来')
  await set(parent, first)
  host.show(parent)
  localStorage.setItem(localStorage.key(0)!, JSON.stringify({ [parent]: second }))
  await host.save(true)
  expect(host.error.value).toContain('变化')
  expect(host.items.value[parent]).toBe(second)
})
it('Mac 权限拒绝保留输入，重试、双击只提交一次，系统接管后无网页重复提醒', async () => {
  const taskAlarm = vi.fn().mockResolvedValueOnce({ items: {} }).mockResolvedValueOnce({ error: '请允许通知' })
    .mockResolvedValue({ items: { [child]: second } })
  window.waoDesktop = { taskAlarm } as never
  await start()
  await set(child, second)
  expect(host.error.value).toContain('允许通知')
  host.close()
  host.show(child)
  expect(host.editor.value?.value).toBe(localMinute(second))
  await Promise.all([host.save(), host.save()])
  expect(taskAlarm).toHaveBeenCalledTimes(3)
  expect(taskAlarm).toHaveBeenLastCalledWith('a', 'me', { key: child, child: true, title: '校对', at: second, expected: 0 })
  await vi.advanceTimersByTimeAsync(130000)
  expect(host.items.value).toEqual({})
  expect(useToastHost().items).toHaveLength(0)
})
it('未加载时保留系统闹钟，子任务完成和主任务删除后分别撤销', async () => {
  const data = useDataStore()
  data.loadStates.tasks = 'loading'
  const taskAlarm = vi.fn().mockResolvedValueOnce({ items: { [child]: first, [parent]: second } })
    .mockResolvedValueOnce({ items: { [parent]: second } }).mockResolvedValue({ items: {} })
  window.waoDesktop = { taskAlarm } as never
  await start()
  data.tasks[0]!.subs[0]!.done = true
  await flushPromises()
  expect(taskAlarm).toHaveBeenCalledTimes(1)
  data.loadStates.tasks = 'loaded'
  await flushPromises()
  expect(taskAlarm).toHaveBeenLastCalledWith('a','me', expect.objectContaining({ key: child, at: 0, expected: first }))
  data.tasks = []
  await flushPromises()
  expect(taskAlarm).toHaveBeenLastCalledWith('a','me', expect.objectContaining({ key: parent, at: 0, expected: second }))
})
it('切换账号隐藏原账号闹钟和编辑内容', async () => {
  await start()
  await set(parent, first)
  host.show(parent)
  useSessionStore().account!.accountId = 'b'
  await flushPromises()
  expect(host.editor.value).toBeUndefined()
  expect(host.items.value).toEqual({})
})

it('内联选月、日期与时分，不弹出系统日历，跨月保存后能改期', async () => {
  await start()
  host.show(child)
  await flushPromises()
  expect(wrapper.find('input[type="datetime-local"]').exists()).toBe(false)
  const click = (label: string) => wrapper.get('[aria-label="' + label + '"]').trigger('click')
  expect(wrapper.get('[aria-label="2031-03-01"]').attributes('disabled')).toBeDefined()
  await click('下个月')
  await click('2031-04-06')
  await click('8时')
  await click('7分')
  expect(host.editor.value?.value).toBe('2031-04-06T08:07')
  await wrapper.get('input').trigger('keydown', { key: 'Enter' })
  await flushPromises()
  expect(host.items.value[child]).toBe(new Date(2031, 3, 6, 8, 7).getTime())
  host.show(child)
  await flushPromises()
  expect(wrapper.get('[aria-label="2031-04-06"]').attributes('aria-pressed')).toBe('true')
  await wrapper.findAll('button').find(b => b.text() === '明早 9 点')!.trigger('click')
  expect(host.editor.value?.value).toBe('2031-03-03T09:00')
})

it('跨年快捷提醒同步日期与时钟，非法时间不能写入', async () => {
  vi.setSystemTime(new Date(2031, 11, 31, 23, 56))
  await start()
  host.show(parent)
  await flushPromises()
  await wrapper.get('input').setValue('2562')
  await wrapper.get('input').trigger('keydown', { key: 'Enter' })
  expect(host.items.value).toEqual({})
  await wrapper.findAll('button').find(b => b.text() === '30 分钟后')!.trigger('click')
  expect(host.editor.value?.value).toBe('2032-01-01T00:26')
  expect(wrapper.get('[aria-label="2032-01-01"]').attributes('aria-pressed')).toBe('true')
})

it('AI 明确指定北京时间时设置独立子任务闹钟，重复回执幂等，保护原有时间', async () => {
  await start()
  const time = '2032-03-02T10:15'
  await host.scheduleFromTask('parent', 'child', time)
  await host.scheduleFromTask('parent', 'child', time)
  expect(host.items.value[child]).toBe(Date.parse(time + ':00+08:00'))
  expect(host.items.value[parent]).toBeUndefined()
  await expect(host.scheduleFromTask('parent', 'child', '2032-03-02T11:15')).rejects.toThrow('保留原闹钟')
  await expect(host.scheduleFromTask('parent', null, '2020-03-02T09:00')).rejects.toThrow('已过')
})

it('桌面升级后继续提示原设备闹钟，改期成功后才交给系统', async () => {
  const scope = 'wao-alarms:' + JSON.stringify(['a', 'me'])
  localStorage.setItem(scope, JSON.stringify({ [child]: first, [parent]: first }))
  const taskAlarm = vi.fn().mockResolvedValueOnce({ items: {} })
    .mockResolvedValueOnce({ error: '通知未允许' }).mockResolvedValue({ items: { [child]: second } })
  window.waoDesktop = { taskAlarm } as never
  await start()
  expect(host.items.value[child]).toBe(first)
  await set(child, second)
  expect(JSON.parse(localStorage.getItem(scope)!)[child]).toBe(first)
  await set(child, second)
  expect(taskAlarm).toHaveBeenLastCalledWith('a', 'me', expect.objectContaining({ expected: 0, at: second }))
  expect(JSON.parse(localStorage.getItem(scope)!)).toEqual({ [parent]: first })
  await vi.advanceTimersByTimeAsync(60000)
  await flushPromises()
  expect(useToastHost().items.filter(t => t.text.startsWith('闹钟 ·')).map(t => t.text)).toEqual(['闹钟 · 项目'])
  expect(host.items.value[child]).toBe(second)
})
