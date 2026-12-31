import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import CalendarTaskPlanner from '@/components/calendar/CalendarTaskPlanner.vue'
import { findNextFreeTimeboxSlot, formatTimeboxRange } from '@/utils/calendarPlanning'
import type { Task } from '@/types'
const task = (patch: Partial<Task> = {}): Task => ({ id: 't1', title: '虚构排期任务', owner: 'me', project: '', pr: 'P2', start: '', due: '2026-11-10', startAt: null, endAt: null, editVersion: 'v1', ...patch } as Task)
enableAutoUnmount(afterEach)
beforeEach(() => localStorage.clear())
function setup(tasks = [task()]) {
  const save = vi.fn(async () => true)
  return { save, wrapper: mount(CalendarTaskPlanner, { props: { tasks, projects: [], identity: 'account:me', date: '2026-11-06', loading: false, loadError: false, save } }) }
}
describe('日历并列任务安排', () => {
  it('精确编辑提交执行安排、版本与旧快照，不修改截止日期', async () => {
    const { wrapper, save } = setup()
    await wrapper.findAll('button').find(b => b.text() === '自选时间')!.trigger('click')
    await wrapper.get('.planner-editor input[type=date]').setValue('2026-11-08')
    await wrapper.findAll('.planner-actions button').find(b => b.text() === '保存安排')!.trigger('click')
    await flushPromises()
    expect(save).toHaveBeenCalledWith('t1', { start: '2026-11-08', startAt: null, endAt: null, schedulePeriod: null }, 'v1', { start: '', startAt: null, endAt: null, schedulePeriod: null })
    expect(wrapper.find('.planner-editor').exists()).toBe(false)
  })
  it('时间区间验证与保存失败保留输入，再打开恢复草稿', async () => {
    const { wrapper, save } = setup()
    await wrapper.findAll('button').find(b => b.text() === '自选时间')!.trigger('click')
    await wrapper.get('.planner-editor select').setValue('time')
    const inputs = wrapper.findAll('.planner-editor input[type=datetime-local]')
    await inputs[0]!.setValue('2026-11-06T23:00'); await inputs[1]!.setValue('2026-11-06T22:00')
    const apply = wrapper.findAll('.planner-actions button').find(b => b.text() === '保存安排')!
    await apply.trigger('click'); expect(save).not.toHaveBeenCalled(); expect(wrapper.text()).toContain('结束时间必须晚于开始时间')
    await inputs[1]!.setValue('2026-11-07T02:00'); save.mockResolvedValue(false)
    await apply.trigger('click'); await flushPromises()
    expect(wrapper.get('.planner-editor').text()).toContain('执行安排尚未保存')
    expect(wrapper.findAll('.planner-editor input')[1]!.element).toHaveProperty('value', '2026-11-07T02:00')
    await wrapper.findAll('.planner-actions button').find(b => b.text() === '收起')!.trigger('click')
    await wrapper.findAll('button').find(b => b.text() === '自选时间')!.trigger('click')
    expect(wrapper.text()).toContain('已恢复本机未提交安排')
  })
  it('并发更新阻止覆盖，重新读取后才能应用；账号切换不带走旧草稿', async () => {
    const { wrapper, save } = setup()
    await wrapper.findAll('button').find(b => b.text() === '自选时间')!.trigger('click')
    await wrapper.get('.planner-editor input[type=date]').setValue('2026-11-08')
    await wrapper.setProps({ tasks: [task({ start: '2026-11-09', editVersion: 'v2' })] })
    expect(wrapper.get('.planner-editor').text()).toContain('任务已被其他操作修改')
    expect(wrapper.findAll('.planner-actions button')[0]!.attributes('disabled')).toBeDefined()
    await wrapper.findAll('.planner-editor button').find(b => b.text() === '重新读取')!.trigger('click')
    expect(wrapper.get('.planner-editor input[type=date]').element).toHaveProperty('value', '2026-11-09')
    await wrapper.setProps({ identity: 'account:someone-else' })
    expect(wrapper.find('.planner-editor').exists()).toBe(false)
    expect(save).not.toHaveBeenCalled()
  })
  it('账号切走再切回后，旧保存结果不能关闭新编辑或解除新保存状态', async () => {
    const { wrapper, save } = setup()
    let first!: (value: boolean) => void, second!: (value: boolean) => void
    save.mockImplementationOnce(() => new Promise<boolean>(resolve => { first = resolve }))
      .mockImplementationOnce(() => new Promise<boolean>(resolve => { second = resolve }))
    const arrange = () => wrapper.findAll('button').find(b => b.text() === '自选时间')!
    await arrange().trigger('click')
    await wrapper.get('.planner-editor input[type=date]').setValue('2026-11-08')
    await wrapper.findAll('.planner-actions button')[0]!.trigger('click')
    await wrapper.setProps({ identity:'account:other', date:'2026-12-01' })
    await wrapper.setProps({ identity:'account:me' })
    await arrange().trigger('click')
    await wrapper.get('.planner-editor input[type=date]').setValue('2026-12-03')
    await wrapper.findAll('.planner-actions button')[0]!.trigger('click')
    first(true); await flushPromises()
    expect(wrapper.find('.planner-editor').exists()).toBe(true)
    expect(wrapper.findAll('.planner-actions button')[0]!.text()).toBe('保存中…')
    expect(wrapper.get('.planner-editor input[type=date]').element).toHaveProperty('value','2026-12-03')
    second(true); await flushPromises()
    expect(wrapper.find('.planner-editor').exists()).toBe(false)
    expect((save.mock.calls as unknown[][])[0]?.[1]).toEqual({start:'2026-11-08',startAt:null,endAt:null,schedulePeriod:null})
  })
  it('未排期不以截止日期判断，搜索及分批显示不丢任务', async () => {
    const { wrapper } = setup(Array.from({ length: 65 }, (_, i) => task({ id: `t${i}`, title: `虚构任务${i}` })).concat(task({ id: 'scheduled', start: '2026-11-06' })))
    expect(wrapper.findAll('.planner-task')).toHaveLength(50)
    await wrapper.findAll('button').find(b => b.text() === '继续显示 15 项')!.trigger('click')
    expect(wrapper.findAll('.planner-task')).toHaveLength(65)
    await wrapper.get('input[type=search]').setValue('虚构任务64')
    expect(wrapper.findAll('.planner-task')).toHaveLength(1)
    expect(wrapper.get('.planner-task').text()).toContain('截止 2026-11-10')
  })

  it('findNextFreeTimeboxSlot 扫描 09:00–21:00 空闲槽位并避开已过时刻与冲突日程', () => {
    expect(findNextFreeTimeboxSlot('2026-12-31', [
      { start: '2026-12-31T09:00', end: '2026-12-31T10:30' },
      { start: '2026-12-31T11:15', end: '2026-12-31T12:00' },
    ], { nowIso: '2026-12-31T09:10' })).toEqual({
      start: '2026-12-31',
      startAt: '2026-12-31T10:30',
      endAt: '2026-12-31T11:15',
      schedulePeriod: null,
    })

    // 若已过当前时刻 14:05，则从下一个半点 14:30 开始扫描
    expect(findNextFreeTimeboxSlot('2026-12-31', [], { nowIso: '2026-12-31T14:05' })).toEqual({
      start: '2026-12-31',
      startAt: '2026-12-31T14:30',
      endAt: '2026-12-31T15:30',
      schedulePeriod: null,
    })

    // 09:00–21:00 全满时返回 null
    expect(findNextFreeTimeboxSlot('2026-12-31', [
      { start: '2026-12-31T09:00', end: '2026-12-31T21:00' },
    ])).toBeNull()

    expect(formatTimeboxRange({ startAt: '2026-12-31T14:30', endAt: '2026-12-31T15:30' })).toBe('12-31 14:30–15:30')
  })

  it('今日与逾期默认高亮置顶逾期项，一键排入空闲并支持立即撤销', async () => {
    const save = vi.fn(async () => true)
    const tasks = [
      task({ id: 'today-1', title: '今日评审任务', due: '2026-12-31' }),
      task({ id: 'overdue-3', title: '逾期三天任务', due: '2026-12-28' }),
      task({ id: 'future-1', title: '下周排期任务', due: '2027-01-05' }),
    ]
    const wrapper = mount(CalendarTaskPlanner, {
      props: {
        tasks,
        projects: [],
        identity: 'account:me',
        date: '2026-12-31',
        today: '2026-12-31',
        nowTime: '2026-12-31T10:05',
        busySlots: [{ start: '2026-12-31T10:30', end: '2026-12-31T11:30' }],
        loading: false,
        loadError: false,
        save,
      },
    })

    // 默认选中「今日与逾期」，逾期项排在最前并标注逾期天数
    expect(wrapper.get('[data-planner-scope="todayOverdue"]').classes()).toContain('active')
    const rows = wrapper.findAll('.planner-task')
    expect(rows).toHaveLength(2)
    expect(rows[0]!.text()).toContain('逾期三天任务')
    expect(rows[0]!.text()).toContain('逾期 3 天')
    expect(rows[1]!.text()).toContain('今日评审任务')
    expect(rows[1]!.text()).toContain('今日到期')

    // 点击「排入空闲」：跳过 10:30–11:30 冲突，落入 11:30–12:30
    await rows[0]!.get('.quick-slot-btn').trigger('click')
    await flushPromises()
    expect(save).toHaveBeenCalledWith(
      'overdue-3',
      { start: '2026-12-31', startAt: '2026-12-31T11:30', endAt: '2026-12-31T12:30', schedulePeriod: null },
      'v1',
      { start: '', startAt: null, endAt: null, schedulePeriod: null },
    )
    expect(wrapper.get('.planner-quick-notice').text()).toContain('已排入 11:30–12:30')
    expect(wrapper.emitted('scheduled')).toEqual([[{
      taskId: 'overdue-3',
      startAt: '2026-12-31T11:30',
      endAt: '2026-12-31T12:30',
    }]])

    // 点击立即撤销：恢复原排期
    await wrapper.get('.notice-undo').trigger('click')
    await flushPromises()
    expect(save).toHaveBeenCalledTimes(2)
    expect(wrapper.find('.planner-quick-notice').exists()).toBe(false)
  })

  it('已排期任务显示「重排空闲」与状态圆点，并与「自选时间」区分', () => {
    const scheduledTask = task({
      id: 'scheduled-1',
      title: '已排期评审',
      due: '2026-12-31',
      start: '2026-12-31',
      startAt: '2026-12-31T14:00',
      endAt: '2026-12-31T15:00',
    })
    const wrapper = mount(CalendarTaskPlanner, {
      props: {
        tasks: [scheduledTask],
        projects: [],
        identity: 'account:me',
        date: '2026-12-31',
        today: '2026-12-31',
        loading: false,
        loadError: false,
        save: vi.fn(async () => true),
      },
    })
    const quickBtn = wrapper.get('.quick-slot-btn')
    expect(quickBtn.text()).toContain('重排空闲')
    expect(quickBtn.classes()).toContain('is-scheduled')
    expect(quickBtn.find('.scheduled-dot').exists()).toBe(true)
    expect(wrapper.findAll('.planner-task-actions button').map(b => b.text())).toContain('自选时间')
  })
})
