import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import CalendarView from '@/views/CalendarView.vue'
vi.mock('@/api/agenda', async importOriginal => ({
  ...await importOriginal<typeof import('@/api/agenda')>(),
  fetchAgenda: vi.fn(async () => []), fetchFeeds: vi.fn(async () => []), fetchFeed: vi.fn(async () => null), changeAgenda: vi.fn(),
}))
vi.mock('@/api/workdayRhythm', () => ({ fetchWorkdayRhythm: vi.fn(async () => ({ blocks: [] })) }))
import type { AgendaItem } from '@/api/agenda'
import { fetchAlternateWorkWeek, saveAlternateWorkWeek } from '@/api/workSchedule'
import { useDataStore } from '@/stores/data'
import { useSessionStore } from '@/stores/session'
import { useUiStore } from '@/stores/ui'
import { useCalendarSources } from '@/stores/calendarSources'
import { useWeatherStore } from '@/stores/weather'
import {
  fetchHolidayEvents,
  fetchHolidaySettings,
  saveHolidayReminder,
  saveHolidaySettings,
  type HolidayCalendar,
  type HolidayEvent,
  type HolidaySettings,
} from '@/api/holiday'
import type { Task } from '@/types'
import type { AlternateWorkWeekSchedule } from '@/utils/workSchedule'
import {
  createFamilyImportantDate,
  convertCalendarDate,
  deleteFamilyImportantDate,
  fetchFamilyImportantDates,
  updateFamilyImportantDate,
  type FamilyImportantDate,
  type FamilyImportantDateCalendar,
  type SaveFamilyImportantDate,
} from '@/api/importantDates'
import { fetchFeishuChats } from '@/api/system'
import { fetchAttendance, syncAttendance } from '@/api/attendance'
import { fetchVault, apiPutTask } from '@/api/board'

vi.mock('@/api/board', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/api/board')>(),
  fetchVault: vi.fn(),
  apiPutTask: vi.fn(),
}))

vi.mock('@/api/caldav', () => ({
  fetchCaldavAccounts: vi.fn<() => Promise<never[]>>(async () => []),
  fetchCaldavEvents: vi.fn<() => Promise<never[]>>(async () => []),
}))

vi.mock('@/api/workSchedule', () => ({
  fetchAlternateWorkWeek: vi.fn<(today: string) => Promise<AlternateWorkWeekSchedule>>(async (today) => ({ enabled: false, anchorWeek: today, anchorType: 'small' })),
  saveAlternateWorkWeek: vi.fn<(value: AlternateWorkWeekSchedule) => Promise<AlternateWorkWeekSchedule>>(async (value) => value),
}))

vi.mock('@/api/holiday', () => ({
  fetchHolidayEvents: vi.fn<() => Promise<HolidayCalendar>>(),
  fetchHolidaySettings: vi.fn<() => Promise<HolidaySettings>>(),
  saveHolidaySettings: vi.fn<(selected: string[]) => Promise<HolidaySettings>>(),
  saveHolidayReminder: vi.fn<(code: string, value: { enabled: boolean; reminderTime: string | null }) => Promise<{
    holidayCode: string; enabled: boolean; reminderTime: string | null
  }>>(),
}))

vi.mock('@/api/importantDates', () => ({
  fetchFamilyImportantDates: vi.fn<() => Promise<FamilyImportantDateCalendar>>(),
  createFamilyImportantDate: vi.fn<(value: SaveFamilyImportantDate) => Promise<FamilyImportantDate>>(),
  updateFamilyImportantDate: vi.fn<(id: string, value: SaveFamilyImportantDate) => Promise<FamilyImportantDate>>(),
  deleteFamilyImportantDate: vi.fn<(id: string) => Promise<void>>(),
  convertCalendarDate: vi.fn(),
}))

vi.mock('@/api/system', () => ({
  fetchFeishuChats: vi.fn(async () => [{ chatId: 'oc_family', name: '家人群' }]),
}))

vi.mock('@/api/attendance', () => ({
  fetchAttendance: vi.fn(),
  syncAttendance: vi.fn(),
  saveAttendanceConfig: vi.fn(),
  saveAttendanceDay: vi.fn(),
  clearAttendanceDay: vi.fn(),
}))

const emptyHolidayCalendar: HolidayCalendar = { events: [], years: [] }
const defaultHolidaySettings: HolidaySettings = {
  selectedInternationalCategories: [],
  availableInternationalCategories: [
    { code: 'FAMILY', name: '亲情关怀', description: '母亲节、父亲节' },
    { code: 'WESTERN_POPULAR', name: '国际流行', description: '情人节、愚人节、万圣节' },
  ],
  reminderChannelAvailable: true,
  reminderChannelHint: '提醒将私聊飞书',
}
const emptyImportantDates: FamilyImportantDateCalendar = {
  items: [], events: [], reminderChannelAvailable: true, reminderChannelHint: '提醒将私聊飞书',
  groupChannelAvailable: true, groupChannelHint: '提醒将发到所选群并 @ 我',
}

function holiday(patch: Partial<HolidayEvent>): HolidayEvent {
  return {
    id: 'h1', code: 'china.spring-festival', date: '2026-08-14', year: 2026,
    name: '春节', category: 'CHINA', dayType: 'DAY_OFF', internationalCategory: null,
    sourceName: '2026年国务院办公厅节假日安排', sourceUrl: 'https://www.gov.cn/',
    remindable: true, reminderEnabled: false, reminderTime: null,
    ...patch,
  }
}

let router: ReturnType<typeof createRouter>

enableAutoUnmount(afterEach)
let pinia: ReturnType<typeof createPinia>

describe('日历成员隔离、清单与时间轴', () => {
  beforeEach(() => {
    localStorage.clear()
    sessionStorage.clear()
    pinia = createPinia()
    setActivePinia(pinia)
    router = createRouter({
      history: createMemoryHistory(),
      routes: [{ path: '/:pathMatch(.*)*', component: { template: '<div />' } }],
    })
    vi.mocked(fetchAlternateWorkWeek).mockImplementation(async (today) => ({ enabled: false, anchorWeek: today, anchorType: 'small' }))
    vi.mocked(saveAlternateWorkWeek).mockImplementation(async (value) => value)
    vi.mocked(fetchHolidayEvents).mockReset().mockResolvedValue(emptyHolidayCalendar)
    vi.mocked(fetchHolidaySettings).mockReset().mockResolvedValue(defaultHolidaySettings)
    vi.mocked(saveHolidaySettings).mockReset().mockImplementation(async (selected) => ({
      ...defaultHolidaySettings, selectedInternationalCategories: selected,
    }))
    vi.mocked(saveHolidayReminder).mockReset().mockImplementation(async (holidayCode, value) => ({
      holidayCode, enabled: value.enabled, reminderTime: value.reminderTime,
    }))
    vi.mocked(fetchFamilyImportantDates).mockReset().mockResolvedValue(emptyImportantDates)
    vi.mocked(createFamilyImportantDate).mockReset()
    vi.mocked(updateFamilyImportantDate).mockReset()
    vi.mocked(deleteFamilyImportantDate).mockReset().mockResolvedValue()
    vi.mocked(fetchFeishuChats).mockReset().mockResolvedValue([{ chatId: 'oc_family', name: '家人群' }])
    vi.mocked(convertCalendarDate).mockReset().mockImplementation(async (value) => ({
      solarDate: value.solarDate ?? '2026-02-17',
      lunarYear: value.lunarYear ?? 2026,
      lunarMonth: value.lunarMonth ?? 1,
      lunarDay: value.lunarDay ?? 1,
      lunarLeapMonth: Boolean(value.lunarLeapMonth),
      solarLabel: value.solarDate ?? '2026-02-17',
      lunarLabel: '农历二〇二六年正月初一',
    }))
    vi.mocked(fetchAttendance).mockReset()
    vi.mocked(syncAttendance).mockReset()
    vi.mocked(fetchVault).mockReset().mockResolvedValue([])
    vi.mocked(apiPutTask).mockReset()
  })

  it('未排期任务通过排期浮层拖入时段保留截止，支持精确跨日调整及撤销', async () => {
    const data = useDataStore(pinia), session = useSessionStore(pinia)
    const me = { id: 'wg', name: '验收', initial: '验', color: '#4358D6', role: '管理员' }
    session.accept({ accountId: 'a1', member: me, identities: [], createdAt: '2026-01-01T00:00:00' }); session.members = [me]
    data.tasks = [{ ...data.tasks[0]!, id: 'unplanned', title: '虚构周报', owner: me.id, status: '待办', start: '', due: '2026-11-10', startAt: null, endAt: null, editVersion: 'v0', subs: [], activity: [] }]
    let version = 0
    vi.mocked(apiPutTask).mockImplementation(async (_id, task) => ({ ...task, editVersion: `v${++version}` }))
    const w = mount(CalendarView, { global: { plugins: [pinia, router], stubs: { teleport: true } } })
    await w.get('[aria-label="选择日程日期"]').setValue('2026-11-06')
    await w.find('.view-switch button:last-child').trigger('click')
    await w.findAll('.calendar-menu-popover button').find(b => b.text().includes('任务排期'))!.trigger('click')
    await flushPromises()
    await w.get('[data-planner-task="unplanned"]').trigger('dragstart')
    await w.get('[data-time-day="2026-11-06"] [data-hour="23"]').trigger('drop')
    await flushPromises()
    expect(data.tasks[0]).toMatchObject({ startAt: '2026-11-06T23:00', endAt: '2026-11-07T00:00', due: '2026-11-10' })
    await w.get('[data-planner-scope="unplanned"]').trigger('click')
    expect(w.find('[data-planner-task="unplanned"]').exists()).toBe(false)
    expect(w.get('.schedule-feedback').text()).toContain('执行安排已保存')
    await w.get('.timeline-event').trigger('contextmenu')
    await flushPromises()
    const times = w.findAll('.planner-editor input[type=datetime-local]')
    await times[1]!.setValue('2026-11-07T02:30')
    await w.findAll('.planner-actions button').find(b => b.text() === '保存安排')!.trigger('click')
    await flushPromises()
    expect(data.tasks[0]!.endAt).toBe('2026-11-07T02:30')
    await w.findAll('.schedule-feedback button').find(b => b.text() === '撤销本次安排')!.trigger('click')
    await flushPromises()
    expect(data.tasks[0]).toMatchObject({ endAt: '2026-11-07T00:00', due: '2026-11-10' })
  })

  it('日历任务可检索，切换账号清空排期编辑与撤销入口，且只看本人日程', async () => {
    const data = useDataStore(pinia), session = useSessionStore(pinia)
    const me = { id: 'wg', name: '验收', initial: '验', color: '#4358D6', role: '管理员' }
    const other = { ...me, id: 'wd', name: '另一账号' }
    session.accept({ accountId: 'a1', member: me, identities: [], createdAt: '2026-01-01T00:00:00' }); session.members = [me, other]
    data.tasks = [{ ...data.tasks[0]!, id: 'lookup', title: '虚构检索任务', owner: me.id, status: '待办', start: '2026-11-06', due: '', startAt: null, endAt: null, editVersion: 'v0', subs: [], activity: [] }]
    const w = mount(CalendarView, { global: { plugins: [pinia, router], stubs: { teleport: true } } })
    await w.findAll('.view-switch button')[1]!.trigger('click')
    await w.get('[aria-label="选择日程日期"]').setValue('2026-11-06')
    await w.get('[aria-label="搜索日程事项"]').setValue('虚构检索任务')
    expect(w.get('.calendar-search-results').text()).toContain('虚构检索任务')
    expect(w.find('.member-calendar').exists()).toBe(false)
    await w.get('.event').trigger('contextmenu')
    await flushPromises()
    expect(w.find('.planner-editor').exists()).toBe(true)
    session.accept({ accountId: 'a2', member: other, identities: [], createdAt: '2026-01-01T00:00:00' })
    await flushPromises()
    expect(w.find('.planner-editor').exists()).toBe(false)
    expect(w.find('.schedule-feedback').exists()).toBe(false)
    expect(w.text()).not.toContain('虚构检索任务')
  })

  it('23点拖选创建使用次日零点，避免无效24:00输入', async () => {
    const ui = useUiStore(pinia), data = useDataStore(pinia)
    const w = mount(CalendarView, { global: { plugins: [pinia, router] } })
    await w.find('.view-switch button:last-child').trigger('click')
    await w.get('[data-hour="23"]').trigger('mousedown')
    await w.get('.timeline').trigger('mouseup')
    await flushPromises()
    const next = new Date(Date.parse(`${data.today}T00:00:00Z`) + 86400000).toISOString().slice(0, 10)
    expect(ui.modalStartAt).toBe(`${data.today}T23:00`)
    expect(ui.modalEndAt).toBe(`${next}T00:00`)
  })

  it('离开再返回恢复日历日期与视图状态，侧栏不常驻任务排期', async () => {
    const first = mount(CalendarView, { global: { plugins: [pinia, router] } })
    expect(first.find('.agenda-sidebar .calendar-task-planner').exists()).toBe(false)
    await first.get('[aria-label="选择日程日期"]').setValue('2026-12-17')
    await first.findAll('.view-switch button')[1]!.trigger('click')
    await flushPromises()
    first.unmount()
    const second = mount(CalendarView, { global: { plugins: [pinia, router] } })
    await flushPromises()
    expect(second.get('[aria-label="选择日程日期"]').element).toHaveProperty('value', '2026-12-17')
    expect(second.get('.view-switch .on').text()).toBe('月')
    expect(second.find('.calendar-task-planner').exists()).toBe(false)
  })

  it('首次日视图直接从07:00顶部展示，加载事件和返回视图保留用户位置，不渲染冗余07:00按钮', async () => {
    const rect=vi.spyOn(HTMLElement.prototype,'getBoundingClientRect').mockImplementation(function(this:HTMLElement){return new DOMRect(0,this.classList.contains('time-day')?-(this.closest('.cal-card')?.scrollTop??0):0,600,400)})
    const data=useDataStore(pinia)
    const w=mount(CalendarView,{global:{plugins:[pinia,router]}})
    await w.get('[aria-label="选择日程日期"]').setValue('2026-12-17')
    await w.find('.view-switch button:last-child').trigger('click');await flushPromises()
    const card=w.get('.cal-card').element as HTMLElement
    expect(card.scrollTop).toBe(0)
    expect(w.findAll('.timeline-locate button').map(b=>b.text())).toEqual(['当前时间'])
    card.scrollTop=520;await w.get('.cal-card').trigger('scroll')
    data.tasks.push({...data.tasks[0]!,id:'late-calendar',owner:useSessionStore(pinia).currentUser.id,start:'2026-12-17',due:'2026-12-17'})
    await flushPromises();expect(card.scrollTop).toBe(520)
    await w.findAll('.view-switch button')[1]!.trigger('click');await flushPromises()
    await w.find('.view-switch button:last-child').trigger('click');await flushPromises()
    expect(card.scrollTop).toBe(520)
    card.scrollTop=0;await w.get('.cal-card').trigger('scroll')
    await w.findAll('.view-switch button')[1]!.trigger('click');await flushPromises()
    await w.find('.view-switch button:last-child').trigger('click');await flushPromises()
    expect(card.scrollTop).toBe(0)
    rect.mockRestore()
  })
  it('当天首次周视图默认从07:00顶部展示，当前时间入口按07:00起算重新定位', async () => {
    const clock=vi.spyOn(Date,'now').mockReturnValue(Date.parse('2026-11-06T06:30:00Z'))
    const rect=vi.spyOn(HTMLElement.prototype,'getBoundingClientRect').mockImplementation(function(this:HTMLElement){return new DOMRect(0,this.classList.contains('time-day')?-(this.closest('.cal-card')?.scrollTop??0):0,600,400)})
    const w=mount(CalendarView,{global:{plugins:[pinia,router]}})
    await w.get('[aria-label="选择日程日期"]').setValue('2026-11-06')
    await w.findAll('.view-switch button')[2]!.trigger('click');await flushPromises()
    expect((w.get('.cal-card').element as HTMLElement).scrollTop).toBe(0)
    await w.findAll('.timeline-locate button').find(b=>b.text()==='当前时间')!.trigger('click');await flushPromises()
    expect((w.get('.cal-card').element as HTMLElement).scrollTop).toBe(299)
    rect.mockRestore();clock.mockRestore()
  })
  it('默认周视图并支持在时间格直接创建每天重复日程（服务端 404 时本地可用）', async () => {
    const { fetchAgenda } = await import('@/api/agenda')
    vi.mocked(fetchAgenda).mockRejectedValueOnce(Object.assign(new Error('404'), { status: 404 }))
    const session = useSessionStore(pinia)
    const me = { id: 'wg', name: '娃弟', initial: '弟', color: '#4358D6', role: '管理员' }
    session.accept({ accountId: 'a1', member: me, identities: [], createdAt: '2026-01-01T00:00:00' })
    session.members = [me]
    const w = mount(CalendarView, { global: { plugins: [pinia, router], stubs: { teleport: true } } })
    await flushPromises()
    expect(w.get('.view-switch .on').text()).toBe('周')
    expect(w.find('.agenda-sidebar .calendar-task-planner').exists()).toBe(false)

    await w.get('.new-agenda').trigger('click')
    await flushPromises()
    await w.get('.agenda-editor input[aria-label="日程主题"]').setValue('每日复盘')
    await w.get('.agenda-editor button[aria-label="重复规则"]').trigger('click')
    await w.findAll('[role="option"]').find(o => o.text().includes('每天重复'))!.trigger('click')
    await w.get('.agenda-editor').trigger('submit')
    await flushPromises()

    expect(w.findAll('.timeline-event').filter(e => e.text().includes('每日复盘')).length).toBeGreaterThanOrEqual(1)
  })

  it('日历页不再展示旧版日程提醒事项入口与浮层', async () => {
    const session = useSessionStore(pinia)
    const me = { id: 'wg', name: '验收', initial: '验', color: '#4358D6', role: '成员' }
    session.accept({ accountId: 'a1', member: me, identities: [], createdAt: '2026-01-01T00:00:00' })
    session.members = [me]
    const wrapper = mount(CalendarView, { global: { plugins: [pinia, router] } })
    await flushPromises()
    expect(wrapper.find('.important-date-entry').exists()).toBe(false)
    expect(wrapper.find('.important-date-modal').exists()).toBe(false)
  })

  it('默认只看当前人，移除待安排清单并保留时间段创建', async () => {
    const data = useDataStore(pinia)
    const session = useSessionStore(pinia)
    const ui = useUiStore(pinia)
    const me = { id: 'wg', name: '娃哥', initial: '哥', color: '#4358D6', role: '管理员' }
    const other = { id: 'wd', name: '娃弟', initial: '弟', color: '#2C8A5B', role: '成员' }
    session.accept({ accountId: 'a1', member: me, identities: [], createdAt: '2026-01-01T00:00:00' })
    session.members = [me, other]
    const base = data.tasks[0]!
    const task = (patch: Partial<Task>): Task => ({
      ...base,
      id: crypto.randomUUID(),
      parts: [], steps: [], subs: [], files: [], docs: [], linkTasks: [],
      comments: [], custom: [], activity: [], images: [],
      ...patch,
    })
    data.tasks = [
      task({ title: '我的已排期 P2', owner: session.currentUser.id, pr: 'P2', due: data.today }),
      task({ title: '我的未排期 P0', owner: session.currentUser.id, pr: 'P0', due: '' }),
      task({ title: '我的逾期 P1', owner: session.currentUser.id, pr: 'P1', due: '2026-07-01' }),
      task({ title: '他人的任务', owner: other.id, pr: 'P0', due: data.today }),
    ]

    const wrapper = mount(CalendarView, { global: { plugins: [pinia, router] } })
    await flushPromises()

    expect(wrapper.find('.backlog').exists()).toBe(false)
    expect(wrapper.text()).toContain('我的已排期 P2')
    expect(wrapper.text()).not.toContain('他人的任务')
    expect(wrapper.find('.attendance-sidebar').isVisible()).toBe(false)
    expect(wrapper.find('.calendar-display-menu').exists()).toBe(false)
    expect(wrapper.findAll('.calendar-visibility [role="switch"]')).toHaveLength(4)
    const auxiliary = wrapper.get('.calendar-auxiliary')
    expect(auxiliary.attributes('open')).toBeUndefined()
    expect(wrapper.get('.completed-toggle').element.closest('details')).toBeNull()

    await wrapper.find('.view-switch button:last-child').trigger('click')
    const slots = wrapper.findAll('.time-day .time-slot')
    expect(slots).toHaveLength(17)
    expect(slots[0]!.attributes('data-hour')).toBe('7')
    expect(slots[slots.length - 1]!.attributes('data-hour')).toBe('23')
    await wrapper.get('.time-day [data-hour="9"]').trigger('mousedown')
    await wrapper.get('.time-day [data-hour="10"]').trigger('mouseenter')
    await wrapper.find('.timeline').trigger('mouseup')

    expect(document.querySelector('.agenda-editor')).not.toBeNull()
    document.querySelector<HTMLButtonElement>('.agenda-editor footer button')!.click()
    await flushPromises()
    expect(ui.modal).toBe('task')
    expect(ui.modalStartAt).toBe(`${data.today}T09:00`)
    expect(ui.modalEndAt).toBe(`${data.today}T10:00`)
  })

  it('日程设置保留所选日期的当天记录入口，且仅展示本人日程', async () => {
    const session = useSessionStore(pinia)
    const me = { id: 'wg', name: '验收', initial: '验', color: '#4358D6', role: '成员' }
    const other = { ...me, id: 'wd', name: '另一成员' }
    session.accept({ accountId: 'a1', member: me, identities: [], createdAt: '2026-01-01T00:00:00' })
    session.members = [me, other]
    await router.push('/calendar')
    const wrapper = mount(CalendarView, { global: { plugins: [pinia, router] } })
    await flushPromises()
    await wrapper.get('.date-picker').setValue('2026-10-08')
    expect(wrapper.get('.calendar-settings-menu > summary').attributes('aria-label')).toBe('日程设置')
    expect(wrapper.get('.mobile-day-records').text()).toContain('2026-10-08')
    expect(wrapper.find('.member-calendar').exists()).toBe(false)
    await wrapper.get('.mobile-day-records').trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.path).toBe('/todo')
    expect(router.currentRoute.value.query.date).toBe('2026-10-08')
  })

  it('移动跨日执行安排保留截止，失败保留并重试，撤销不覆盖后续修改', async () => {
    const data = useDataStore(pinia), session = useSessionStore(pinia)
    const me = { id: 'wg', name: '验收', initial: '验', color: '#4358D6', role: '管理员' }
    session.accept({ accountId: 'a1', member: me, identities: [], createdAt: '2026-01-01T00:00:00' }); session.members = [me]
    data.tasks = [{ ...data.tasks[0]!, id: 'schedule', title: '周三执行周五截止', owner: me.id, status: '待办',
      start: '2026-10-07', due: '2026-10-09', startAt: '2026-10-07T23:00', endAt: '2026-10-08T02:00', editVersion: 'v0', subs: [], activity: [] }]
    let version = 0
    vi.mocked(apiPutTask).mockImplementation(async (_id, task) => ({ ...task, editVersion: `v${++version}` }))
    const w = mount(CalendarView, { global: { plugins: [pinia, router] } })
    await w.findAll('.view-switch button')[1]!.trigger('click')
    await w.get('[aria-label="选择日程日期"]').setValue('2026-10-07')
    await flushPromises()
    async function drag(from: string, to: string) {
      await w.get(`[data-date="${from}"] .event`).trigger('dragstart')
      await w.get(`[data-date="${to}"]`).trigger('drop')
      await flushPromises()
    }
    await drag('2026-10-07', '2026-10-08')
    expect(data.tasks[0]).toMatchObject({ due: '2026-10-09', startAt: '2026-10-08T23:00', endAt: '2026-10-09T02:00:00' })
    expect(w.get('.schedule-feedback').text()).toContain('已保存')
    await w.findAll('.schedule-feedback button').find(b => b.text() === '撤销本次安排')!.trigger('click')
    await flushPromises()
    expect(data.tasks[0]!.startAt).toBe('2026-10-07T23:00')
    vi.mocked(apiPutTask).mockRejectedValueOnce(new Error('专用故障'))
    await drag('2026-10-07', '2026-10-08')
    expect(w.get('.schedule-feedback').text()).toContain('保存失败')
    expect(data.tasks[0]!.due).toBe('2026-10-09')
    await w.findAll('.schedule-feedback button').find(b => b.text() === '重试保存安排')!.trigger('click')
    await flushPromises()
    expect(w.get('.schedule-feedback').text()).toContain('撤销本次安排')
    data.tasks[0]!.editVersion = 'remote-newer'
    await flushPromises()
    expect(w.get('.schedule-feedback').text()).not.toContain('撤销本次安排')
    expect(apiPutTask).toHaveBeenCalledTimes(4)
  })

  it('合并日期选择后跨月自动收敛到有效日期，搜索可点击展开', async () => {
    const wrapper = mount(CalendarView, { global: { plugins: [pinia, router] } })
    await wrapper.findAll('.view-switch button')[1]!.trigger('click')
    await flushPromises()
    await wrapper.get('[aria-label="选择日程日期"]').setValue('2026-01-31')
    await wrapper.get('[aria-label="下一时间段"]').trigger('click')
    expect((wrapper.get('[aria-label="选择日程日期"]').element as HTMLInputElement).value).toBe('2026-02-28')
    await wrapper.get('.search-toggle').trigger('click')
    expect(wrapper.get('.search-toggle').attributes('aria-expanded')).toBe('true')
  })

  it('工具栏按所选日期直接打开新建任务弹窗', async () => {
    const wrapper = mount(CalendarView, { attachTo: document.body, global: { plugins: [pinia, router] } })
    await flushPromises()
    await wrapper.get('[aria-label="选择日程日期"]').setValue('2030-10-15')
    const trigger = wrapper.get<HTMLButtonElement>('.calendar-create')
    expect(trigger.attributes('aria-label')).toContain('2030-10-15')
    await trigger.trigger('click'); await flushPromises()
    expect(useUiStore(pinia).modal).toBe('task')
    expect(useUiStore(pinia).modalScheduleDate).toBe('2030-10-15')
    expect(useUiStore(pinia).modalStartAt).toBe('')
  })

  it('天气预览复用可关闭的对话框，Esc 返回日历原事项', async () => {
    const wrapper = mount(CalendarView, { attachTo: document.body, global: { plugins: [pinia, router] } })
    await wrapper.findAll('.view-switch button')[1]!.trigger('click')
    await flushPromises()
    const weather = useWeatherStore(pinia), today = useDataStore(pinia).today
    weather.forecast = { fetchedAt: new Date().toISOString(), days: [{ date: today, code: 0, low: 10, high: 20, rain: 0, wind: 0 }] }
    weather.stale = false
    await flushPromises()
    const event = wrapper.findAll<HTMLButtonElement>('.event').find(button => button.text().includes('晴'))!
    event.element.focus()
    await event.trigger('click'); await flushPromises()
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!
    expect(dialog.textContent).toContain('晴 · 10～20℃')
    expect(dialog.querySelector('.search-preview-modal')?.textContent).toContain('天气')
    dialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    await flushPromises()
    expect(document.querySelector('.search-preview-modal')).toBeNull()
    expect(document.activeElement).toBe(event.element)
  })

  it('关闭已完成后月、周、日仍保留未收尾子项，独立下级任务不级联改写父状态', async () => {
    const data = useDataStore(pinia), session = useSessionStore(pinia)
    const me = { id: 'wg', name: '验收', initial: '验', color: '#4358D6', role: '管理员' }
    session.accept({ accountId: 'a1', member: me, identities: [], createdAt: '2026-01-01T00:00:00' }); session.members = [me]
    const source = { ...data.tasks[0]!, owner: me.id, due: data.today, parts: [], steps: [], subs: [], files: [], docs: [], linkTasks: [], comments: [], custom: [], activity: [], images: [] }
    data.tasks = [
      { ...source, id: 'pending-sub', title: '父完成子待验', status: '已完成', startAt: `${data.today}T09:00`, endAt: `${data.today}T10:00`, subs: [{ text: '待验证', done: false }] },
      { ...source, id: 'closed', title: '全部收尾', status: '已完成' },
      { ...source, id: 'child', parentTaskId: 'closed', title: '独立下级待验证', status: '待验证' },
    ]
    const wrapper = mount(CalendarView, { global: { plugins: [pinia, router] } }); await flushPromises()
    await wrapper.get('.completed-toggle').trigger('click')
    for (const index of [1, 2, 3]) {
      await wrapper.findAll('.view-switch button')[index]!.trigger('click')
      expect(wrapper.text()).toContain('父完成子待验 · 仍有 1 项子项未收尾')
      expect(wrapper.text()).toContain('独立下级待验证')
      expect(wrapper.text()).not.toContain('全部收尾')
    }
    expect(data.tasks[0]!.status).toBe('已完成')
    data.tasks[0]!.subs[0]!.done = true; await flushPromises()
    expect(wrapper.text()).not.toContain('父完成子待验')
    data.tasks[0]!.status = '待办'; await flushPromises()
    expect(wrapper.text()).toContain('父完成子待验')
  })

  it('已完成任务保留在原日期，月视图和时间轴均以删除线显示', async () => {
    const data = useDataStore(pinia)
    const session = useSessionStore(pinia)
    const me = { id: 'wg', name: '娃哥', initial: '哥', color: '#4358D6', role: '管理员' }
    session.accept({ accountId: 'a1', member: me, identities: [], createdAt: '2026-01-01T00:00:00' })
    session.members = [me]
    const base = data.tasks[0]!
    data.tasks = [{
      ...base,
      id: 'done-calendar-task',
      title: '已完成的时间段任务',
      owner: me.id,
      status: '已完成',
      due: data.today,
      startAt: `${data.today}T09:00`,
      endAt: `${data.today}T10:00`,
      parts: [], steps: [], subs: [], files: [], docs: [], linkTasks: [],
      comments: [], custom: [], activity: [], images: [],
    }, {
      ...base,
      id: 'done-all-day-task',
      title: '已完成的截止任务',
      owner: me.id,
      status: '已完成',
      due: data.today,
      startAt: null,
      endAt: null,
      parts: [], steps: [], subs: [], files: [], docs: [], linkTasks: [],
      comments: [], custom: [], activity: [], images: [],
    }]

    const wrapper = mount(CalendarView, { global: { plugins: [pinia, router] } })
    await wrapper.findAll('.view-switch button')[1]!.trigger('click')
    await flushPromises()

    const monthEvents = wrapper.findAll('.event.completed')
    expect(monthEvents).toHaveLength(2)
    expect(monthEvents.map((event) => event.text())).toEqual(expect.arrayContaining([
      expect.stringContaining('已完成的时间段任务'),
      expect.stringContaining('已完成的截止任务'),
    ]))
    expect(wrapper.findAll('.bl-item')).toHaveLength(0)

    await wrapper.find('.completed-toggle').trigger('click')
    expect(wrapper.findAll('.event.completed')).toHaveLength(0)
    expect(wrapper.find('.completed-toggle').attributes('aria-checked')).toBe('false')
    await wrapper.find('.completed-toggle').trigger('click')

    await wrapper.findAll('.view-switch button')[3]!.trigger('click')
    const timelineEvent = wrapper.find('.timeline-event.completed')
    expect(timelineEvent.exists()).toBe(true)
    expect(timelineEvent.text()).toContain('已完成的时间段任务')
    expect(wrapper.find('.week-date .all-day-item').exists()).toBe(false)
    const allDayEvent = wrapper.find('.all-day-row .all-day-item.completed')
    expect(allDayEvent.exists()).toBe(true)
    expect(allDayEvent.text()).toContain('已完成的截止任务')
  })

  it('保存本周双休基准后，月视图可查询交替的大小周并持久化成员偏好', async () => {
    const data = useDataStore(pinia)
    const session = useSessionStore(pinia)
    const me = { id: 'wg', name: '娃哥', initial: '哥', color: '#4358D6', role: '管理员' }
    session.accept({ accountId: 'a1', member: me, identities: [], createdAt: '2026-01-01T00:00:00' })
    session.members = [me]
    vi.mocked(fetchAlternateWorkWeek).mockResolvedValue({
      enabled: true,
      anchorWeek: data.today,
      anchorType: 'small',
    })

    const wrapper = mount(CalendarView, { global: { plugins: [pinia, router] } })
    await wrapper.findAll('.view-switch button')[1]!.trigger('click')
    await flushPromises()

    expect(wrapper.find('.work-schedule').text()).toContain('本周 · 小周 · 双休')
    const marks = wrapper.findAll('.work-week-mark').map((mark) => mark.text())
    expect(marks).toContain('小周 · 双休')
    expect(marks).toContain('大周 · 周日上班')

    await wrapper.find('.work-week-visibility').trigger('click')
    expect(wrapper.findAll('.work-week-mark')).toHaveLength(0)
    expect(wrapper.find('.work-week-visibility').attributes('aria-checked')).toBe('false')
    expect(localStorage.getItem('wao-calendar-work-week-visible:wg')).toBe('false')

    await wrapper.find('.work-schedule').trigger('click')
    expect(wrapper.find('.work-schedule-modal').exists()).toBe(true)
    await wrapper.find('.work-schedule-field input').setValue(data.today)
    await wrapper.find('.work-schedule-field select').setValue('small')
    await wrapper.find('.work-schedule-modal form').trigger('submit')
    await flushPromises()

    expect(saveAlternateWorkWeek).toHaveBeenCalledWith({
      enabled: true,
      anchorWeek: data.today,
      anchorType: 'small',
    })
    expect(wrapper.find('.work-schedule-modal').exists()).toBe(false)
  })

  it('大小周保存失败时保留浮层与草稿，并提供原位重试', async () => {
    const data = useDataStore(pinia)
    const session = useSessionStore(pinia)
    const me = { id: 'wg', name: '娃哥', initial: '哥', color: '#4358D6', role: '管理员' }
    session.accept({ accountId: 'a1', member: me, identities: [], createdAt: '2026-01-01T00:00:00' })
    session.members = [me]
    vi.mocked(saveAlternateWorkWeek).mockRejectedValueOnce(new Error('网络暂不可用'))

    const wrapper = mount(CalendarView, { global: { plugins: [pinia, router] } })
    await flushPromises()
    await wrapper.find('.work-schedule').trigger('click')
    await wrapper.find('.work-schedule-toggle input').setValue(true)
    await wrapper.find('.work-schedule-field input').setValue(data.today)
    await wrapper.find('.work-schedule-modal form').trigger('submit')
    await flushPromises()

    expect(wrapper.find('.work-schedule-modal').exists()).toBe(true)
    expect(wrapper.find('.work-schedule-state.error').text()).toContain('网络暂不可用')
    expect(wrapper.find('.work-schedule-field input').element).toHaveProperty('value', data.today)
    expect(wrapper.find('.work-schedule-save').text()).toContain('重试保存')
  })

  it('合并展示中国与国际节日，并与大小周共同标记法定休息日和调休上班日', async () => {
    const data = useDataStore(pinia)
    const session = useSessionStore(pinia)
    const me = { id: 'wg', name: '娃哥', initial: '哥', color: '#4358D6', role: '管理员' }
    session.accept({ accountId: 'a1', member: me, identities: [], createdAt: '2026-01-01T00:00:00' })
    session.members = [me]
    vi.mocked(fetchAlternateWorkWeek).mockResolvedValue({
      enabled: true,
      anchorWeek: data.today,
      anchorType: 'small',
    })
    vi.mocked(fetchHolidayEvents).mockResolvedValue({ events: [
      holiday({ id: 'h1', date: data.today }),
      holiday({ id: 'h2', code: 'international.mothers-day', date: data.today, name: '母亲节',
        category: 'INTERNATIONAL', dayType: 'FESTIVAL', internationalCategory: 'FAMILY',
        sourceName: 'WAO 稳定公历规则', sourceUrl: null }),
      holiday({ id: 'h3', date: data.today, name: '春节调休上班', dayType: 'ADJUSTED_WORKDAY', remindable: false }),
    ], years: [{ year: 2026, officialScheduleAvailable: true,
      sourceName: '2026年国务院办公厅节假日安排', sourceUrl: 'https://www.gov.cn/',
      message: '该年度法定放假与调休安排已收录' }] })

    const wrapper = mount(CalendarView, { global: { plugins: [pinia, router] } })
    await wrapper.findAll('.view-switch button')[1]!.trigger('click')
    await flushPromises()

    expect(wrapper.text()).toContain('春节')
    expect(wrapper.text()).toContain('母亲节')
    expect(wrapper.text()).toContain('春节调休上班')
    expect(wrapper.find('.day-mark.work').text()).toBe('班')
    expect(wrapper.findAll('.work-week-mark').length).toBeGreaterThan(0)
  })

  it('跨年补位不占用日历视图，调休来源留在节日设置', async () => {
    const session = useSessionStore(pinia)
    const member = { id: 'u', name: '测试', initial: '测', color: '#4358D6', role: '管理员' }
    session.accept({ accountId: 'a1', member, identities: [], createdAt: '2026-01-01T00:00:00' })
    vi.mocked(fetchHolidayEvents).mockResolvedValue({
      events: [],
      years: [{ year: 2027, officialScheduleAvailable: false, sourceName: '测试来源', sourceUrl: 'https://example.test/calendar', message: '' }],
    })
    const wrapper = mount(CalendarView, { global: { plugins: [pinia, router] } })
    await wrapper.get('[aria-label="选择日程日期"]').setValue('2026-12-15')
    await flushPromises()
    expect(wrapper.text()).not.toContain('调休安排')
    await wrapper.get('.holiday-settings-entry').trigger('click')
    expect(wrapper.get('.holiday-modal').text()).toContain('2027 年调休安排待收录')
    expect(wrapper.get('.holiday-modal a').attributes('href')).toBe('https://example.test/calendar')
  })

  it('复用已预读的考勤，换月与后台刷新保持正确月份，旧账号响应不回流', async () => {
    const session = useSessionStore(pinia)
    const member = { id: 'u', name: '测试', initial: '测', color: '#4358D6', role: '管理员' }
    const login = (accountId: string) => session.accept({ accountId, member, identities: [], createdAt: '2026-01-01T00:00:00' })
    login('a1')
    localStorage.setItem('wao-attendance-mode:u', 'true')
    sessionStorage.setItem('wao-task-view-v1:a1:u:calendar', JSON.stringify({ date: '2026-12-15', view: 'month' }))
    const sources = useCalendarSources(pinia)
    const december = { from: '2026-12-01', to: '2026-12-31' }
    const accountData: Awaited<ReturnType<typeof fetchAttendance>> = {
      ...december, totalHours: 23, monthDailyAverageHours: 11.5, validDays: 2, weeks: [], days: [],
      config: {
        enabled: true, username: null, vaultItemId: null, status: 'OK', lastSyncedAt: null, lastError: null,
        historySyncedFrom: null, historyTargetFrom: '2025-12-01', historyComplete: false,
      },
    }
    vi.mocked(fetchAttendance).mockResolvedValueOnce(accountData)
    sources.warm('2026-12-15', 'month', false)
    await flushPromises()
    const wrapper = mount(CalendarView, { global: { plugins: [pinia, router] } })
    await wrapper.get('.attendance-sidebar-toggle').trigger('click')
    expect(wrapper.get('.attendance-metrics').text()).toContain('23.00')
    expect(fetchAttendance).toHaveBeenCalledOnce()

    let resolveJanuary!: (value: typeof accountData) => void
    vi.mocked(fetchAttendance).mockImplementationOnce(() => new Promise(resolve => { resolveJanuary = resolve }))
    await wrapper.get('[aria-label="下一时间段"]').trigger('click')
    expect(wrapper.find('.attendance-metrics').exists()).toBe(false)
    expect(wrapper.text()).not.toContain('正在读取我的考勤')
    await wrapper.get('[aria-label="上一时间段"]').trigger('click')
    expect(wrapper.get('.attendance-metrics').text()).toContain('23.00')
    resolveJanuary({ ...accountData, totalHours: 90 })
    await flushPromises()
    expect(wrapper.get('.attendance-metrics').text()).toContain('23.00')

    let resolveRefresh!: (value: typeof accountData) => void
    vi.mocked(fetchAttendance).mockImplementationOnce(() => new Promise(resolve => { resolveRefresh = resolve }))
    const refreshing = sources.attendance.read(december)
    await flushPromises()
    expect(wrapper.get('.attendance-metrics').text()).toContain('23.00')
    vi.mocked(fetchAttendance).mockImplementation(() => new Promise(() => {}))
    login('a2')
    resolveRefresh({ ...accountData, totalHours: 77 })
    await refreshing
    await flushPromises()
    expect(sources.attendance.get(december)?.data).toBeUndefined()
    expect(wrapper.find('.attendance-metrics').exists()).toBe(false)
  })

  it('节假日加载失败时给出可用的重试入口', async () => {
    const session = useSessionStore(pinia)
    const me = { id: 'wg', name: '娃哥', initial: '哥', color: '#4358D6', role: '管理员' }
    session.accept({ accountId: 'a1', member: me, identities: [], createdAt: '2026-01-01T00:00:00' })
    session.members = [me]
    vi.mocked(fetchHolidayEvents)
      .mockRejectedValueOnce(new Error('网络失败'))
      .mockResolvedValueOnce(emptyHolidayCalendar)

    const wrapper = mount(CalendarView, { global: { plugins: [pinia, router] } })
    await flushPromises()
    const retry = wrapper.find('button.holiday-status.error')
    expect(retry.text()).toContain('节假日加载失败')

    await retry.trigger('click')
    await flushPromises()
    expect(wrapper.find('button.holiday-status.error').exists()).toBe(false)
    expect(fetchHolidayEvents).toHaveBeenCalledTimes(2)
  })

  it('国际节日默认不添加，用户可主动订阅类别并从节日详情创建和关闭提醒', async () => {
    const data = useDataStore(pinia)
    const session = useSessionStore(pinia)
    const me = { id: 'wg', name: '娃哥', initial: '哥', color: '#4358D6', role: '管理员' }
    session.accept({ accountId: 'a1', member: me, identities: [], createdAt: '2026-01-01T00:00:00' })
    session.members = [me]
    const mothersDay = holiday({
      id: 'mother', code: 'international.mothers-day', date: data.today, name: '母亲节',
      category: 'INTERNATIONAL', dayType: 'FESTIVAL', internationalCategory: 'FAMILY',
      sourceName: 'WAO 稳定公历规则', sourceUrl: null,
    })
    vi.mocked(fetchHolidayEvents)
      .mockResolvedValueOnce(emptyHolidayCalendar)
      .mockResolvedValueOnce({ events: [mothersDay], years: [] })

    sessionStorage.setItem('wao-task-view-v1:a1:wg:calendar', JSON.stringify({ date: data.today, view: 'month' }))
    const wrapper = mount(CalendarView, { global: { plugins: [pinia, router] } })
    await flushPromises()
    expect(wrapper.text()).not.toContain('母亲节')
    expect(wrapper.find('.holiday-settings-entry').text()).toContain('0 类')

    await wrapper.find('.holiday-settings-entry').trigger('click')
    const family = wrapper.find('.holiday-category input[value="FAMILY"]')
    await family.setValue(true)
    await wrapper.find('.holiday-modal form').trigger('submit')
    await flushPromises()

    expect(saveHolidaySettings).toHaveBeenCalledWith(['FAMILY'])
    expect(wrapper.text()).toContain('母亲节')
    await wrapper.findAll('.event').find((event) => event.text().includes('母亲节'))!.trigger('click')
    expect(wrapper.find('.holiday-detail-modal').exists()).toBe(true)
    expect(wrapper.text()).toContain('2026 年数据')

    await wrapper.find('.holiday-reminder-form input[type="checkbox"]').setValue(true)
    await wrapper.find('.holiday-reminder-form input[type="time"]').setValue('08:30')
    await wrapper.find('.holiday-reminder-form').trigger('submit')
    await flushPromises()
    expect(saveHolidayReminder).toHaveBeenCalledWith('international.mothers-day', {
      enabled: true, reminderTime: '08:30',
    })

    const updated = { ...mothersDay, reminderEnabled: true, reminderTime: '08:30' }
    vi.mocked(fetchHolidayEvents).mockResolvedValue({ events: [updated], years: [] })
    await wrapper.findAll('.event').find((event) => event.text().includes('母亲节'))!.trigger('click')
    await wrapper.find('.holiday-reminder-form input[type="checkbox"]').setValue(false)
    await wrapper.find('.holiday-reminder-form').trigger('submit')
    await flushPromises()
    expect(saveHolidayReminder).toHaveBeenLastCalledWith('international.mothers-day', {
      enabled: false, reminderTime: null,
    })
  })

  it('考勤模式可独立开关，并在日历分开显示上下班与两位小数工时', async () => {
    const data = useDataStore(pinia)
    const session = useSessionStore(pinia)
    const me = { id: 'wg', name: '娃哥', initial: '哥', color: '#4358D6', role: '管理员' }
    session.accept({ accountId: 'a1', member: me, identities: [], createdAt: '2026-01-01T00:00:00' })
    session.members = [me]
    const previousDate = new Date(`${data.today}T12:00:00Z`)
    previousDate.setUTCDate(previousDate.getUTCDate() - 1)
    const previous = previousDate.toISOString().slice(0, 10)
    const attendance = {
      from: `${data.today.slice(0, 7)}-01`, to: data.today,
      config: { enabled: true, username: 's008500@nl-ds.cn', vaultItemId: 'vi1', status: 'OK', lastSyncedAt: `${data.today}T09:05:00`, lastError: null, historySyncedFrom: '2026-08-01', historyTargetFrom: '2025-10-01', historyComplete: false },
      days: [
        ...Array.from({ length: 28 }, (_, index) => `${data.today.slice(0, 7)}-${String(index + 1).padStart(2, '0')}`)
          .filter(date => date !== previous && date !== data.today).slice(0, 17)
          .map(date => ({ date, clockInAt: null, clockOutAt: null, dayType: 'WORKDAY', anomaly: null, manualOverride: false, workHours: null, expectedWorkday: true, workWeekLabel: '工作日' })),
        { date: previous, clockInAt: `${previous}T09:00:00`, clockOutAt: `${previous}T18:00:00`, dayType: 'WORKDAY', anomaly: null, manualOverride: false, workHours: 8, expectedWorkday: true, workWeekLabel: '大周 · 周日上班' },
        { date: data.today, clockInAt: `${data.today}T09:00:00`, clockOutAt: `${data.today}T21:00:00`, dayType: 'WORKDAY', anomaly: null, manualOverride: false, workHours: 11, expectedWorkday: true, workWeekLabel: '大周 · 周日上班' },
      ],
      totalHours: 19, monthDailyAverageHours: 9.5, validDays: 2,
      weeks: [{ from: previous, to: data.today, label: '大周 · 周日上班', averageHours: 9.5, validDays: 2 }],
    } as const
    vi.mocked(fetchAttendance).mockResolvedValue(attendance as never)

    const wrapper = mount(CalendarView, { global: { plugins: [pinia, router] } })
    await wrapper.findAll('.view-switch button')[1]!.trigger('click')
    await flushPromises()
    expect(wrapper.text()).not.toContain('11.00 h')
    await wrapper.find('.attendance-toggle').trigger('click')
    await flushPromises()
    expect(fetchAttendance).toHaveBeenCalled()
    expect(wrapper.get('.attendance-sidebar').classes()).toContain('folded')
    expect(wrapper.get('.attendance-sidebar-content').attributes('style')).toContain('display: none')
    expect(wrapper.get(`[data-date="${data.today}"] .day-heading`).text()).toContain('11.00 h')
    expect(wrapper.findAll('.event').some(e => e.text().includes('上班打卡'))).toBe(false)
    await wrapper.get('.moka-entry').trigger('click')
    expect(wrapper.get('.attendance-sidebar-toggle').attributes('aria-expanded')).toBe('true')
    expect(wrapper.text()).toContain('11.00 h')
    const attendanceEvents = wrapper.findAll('.event').map((event) => event.text())
    expect(attendanceEvents).toContain('09:00上班打卡')
    expect(attendanceEvents).toContain('21:00下班打卡')
    expect(attendanceEvents).not.toContain('当日工时 · 11.00 h')
    expect(wrapper.get(`[data-date="${data.today}"] .day-heading`).text()).toContain('11.00 h')
    await wrapper.get(`[data-date="${data.today}"] .day-attendance`).trigger('click')
    expect(wrapper.find('.day-modal').text()).toContain('有效工时')
    expect(wrapper.find('.attendance-goals').text()).toContain('9.50 / 10.00 h')
    expect(wrapper.find('.attendance-goals').text()).toContain('1 / 3 天')
    expect(wrapper.find('.attendance-goals').text()).toContain('本月还可使用 2 天')
    expect(wrapper.find('.attendance-goals').text()).toContain('已满足 19:30 最低下班要求')
    expect(wrapper.find('.attendance-history').text()).toContain('已回溯至 2026-08-01')
    expect(wrapper.find('.attendance-history').text()).toContain('失败后从原进度续跑')
    await wrapper.find('.attendance-toggle').trigger('click')
    expect(wrapper.find('.attendance-panel').exists()).toBe(false)
  })

  it('首次配置考勤时自动启用表单并忽略旧的禁用草稿', async () => {
    const data = useDataStore(pinia)
    const session = useSessionStore(pinia)
    const me = { id: 'wg', name: '娃哥', initial: '哥', color: '#4358D6', role: '管理员' }
    session.accept({ accountId: 'a1', member: me, identities: [], createdAt: '2026-01-01T00:00:00' })
    session.members = [me]
    localStorage.setItem('wao-attendance-config-draft:wg', JSON.stringify({
      enabled: false, username: '', vaultItemId: '',
    }))
    vi.mocked(fetchAttendance).mockResolvedValue({
      from: data.today, to: data.today,
      config: { enabled: false, username: null, vaultItemId: null, status: 'UNCONFIGURED', lastSyncedAt: null, lastError: null, historySyncedFrom: null, historyTargetFrom: '2025-10-01', historyComplete: false },
      days: [], totalHours: 0, monthDailyAverageHours: 0, validDays: 0, weeks: [],
    })

    vi.mocked(fetchVault).mockResolvedValue([{
      id: 'vg1', group: '工作', items: [{
        id: 'vi1', name: '摩卡-工时登录系统', icon: 'ri-key-line', user: 's008500@nl-ds.cn',
        site: 'https://core.mokahr.com', note: '', updated: '刚刚', hasSecret: true,
      }],
    }])
    const wrapper = mount(CalendarView, { global: { plugins: [pinia, router] } })
    await flushPromises()
    await wrapper.find('.attendance-toggle').trigger('click')
    await flushPromises()
    await wrapper.findAll('.attendance-actions button').find((button) => button.text().includes('设置'))!.trigger('click')

    expect((wrapper.find('.attendance-modal .toggle input').element as HTMLInputElement).checked).toBe(true)
    expect(wrapper.find('.attendance-modal fieldset').attributes('disabled')).toBeUndefined()
    expect((wrapper.find('.attendance-modal input[type="email"]').element as HTMLInputElement).disabled).toBe(false)
    expect((wrapper.find('.attendance-modal select').element as HTMLSelectElement).disabled).toBe(false)
    await flushPromises()
    await wrapper.find('.attendance-modal select').setValue('vi1')
    await flushPromises()

    const email = wrapper.find('.attendance-modal input[type="email"]')
    expect(email.attributes('readonly')).toBeDefined()
    expect((email.element as HTMLInputElement).value).toBe('s008500@nl-ds.cn')
  })

  it('周视图拖拽日程实时展示占位残影与时间预览，支持跨日移动、松手乐观保存及失败回滚', async () => {
    const { fetchAgenda, changeAgenda } = await import('@/api/agenda')
    const agendaItem: AgendaItem = {
      id: 'ag-drag-1',
      revision: 1,
      occurrence: '2026-12-16',
      part: 0,
      entry: {
        title: '吃饭休息时间',
        location: '',
        notes: '',
        start: '2026-12-16T10:45',
        end: '2026-12-16T12:45',
        allDay: false,
        repeat: 'NONE',
        until: null,
        remind: null,
      },
    }
    let serverItems: AgendaItem[] = [agendaItem]
    vi.mocked(fetchAgenda).mockImplementation(async () => serverItems.map((item) => ({ ...item, entry: { ...item.entry } })))
    vi.mocked(changeAgenda).mockReset()

    const session = useSessionStore(pinia)
    const me = { id: 'wg', name: '验收', initial: '验', color: '#4358D6', role: '管理员' }
    session.accept({ accountId: 'a1', member: me, identities: [], createdAt: '2026-01-01T00:00:00' })
    session.members = [me]

    const makePointer = (type: string, clientX: number, clientY: number) => {
      const Ctor = typeof PointerEvent === 'function' ? PointerEvent : MouseEvent
      const ev = new Ctor(type, { bubbles: true, cancelable: true, button: 0, clientX, clientY })
      if (!('pointerId' in ev)) Object.defineProperty(ev, 'pointerId', { value: 1 })
      return ev
    }

    const rectSpy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const day = this.dataset?.timeDay
      if (day) {
        const index = ['2026-12-14', '2026-12-15', '2026-12-16', '2026-12-17', '2026-12-18', '2026-12-19', '2026-12-20'].indexOf(day)
        if (index >= 0) return new DOMRect(100 + index * 120, 0, 120, 1104)
      }
      return new DOMRect(0, 0, 120, 46)
    })

    try {
      const w = mount(CalendarView, { global: { plugins: [pinia, router], stubs: { teleport: true } } })
      await w.get('[aria-label="选择日程日期"]').setValue('2026-12-16')
      await w.findAll('.view-switch button')[2]!.trigger('click')
      await flushPromises()

      const card = w.get('[data-time-day="2026-12-16"] .timeline-event')
      expect(card.text()).toContain('10:45 - 12:45')

      // 移动小于阈值（3px）不进入拖拽预览
      card.element.dispatchEvent(makePointer('pointerdown', 360, 200))
      window.dispatchEvent(makePointer('pointermove', 360, 203))
      await flushPromises()
      expect(w.find('[data-drag-preview="true"]').exists()).toBe(false)
      expect(card.classes()).not.toContain('is-drag-origin')
      window.dispatchEvent(makePointer('pointerup', 360, 203))
      await flushPromises()
      expect(changeAgenda).not.toHaveBeenCalled()

      // 向下拖动 165 分钟（46px/h -> 126.5px）并跨日拖到周四（2026-12-17，x=480）
      let resolveSave!: (value: { id: string; revision: number }) => void
      vi.mocked(changeAgenda).mockImplementationOnce((change) => new Promise((resolve) => {
        if (change.action === 'SAVE') {
          serverItems = [{ ...agendaItem, revision: 2, occurrence: change.entry.start.slice(0, 10), entry: { ...change.entry } }]
        }
        resolveSave = resolve
      }))

      card.element.dispatchEvent(makePointer('pointerdown', 360, 200))
      window.dispatchEvent(makePointer('pointermove', 480, 200 + (165 / 60) * 46))
      await flushPromises()

      expect(card.classes()).toContain('is-drag-origin')
      const preview = w.get('[data-time-day="2026-12-17"] [data-drag-preview="true"]')
      expect(preview.text()).toContain('吃饭休息时间')
      expect(preview.text()).toContain('13:30 - 15:30')

      // 松手立即乐观更新，无需等待服务端返回
      window.dispatchEvent(makePointer('pointerup', 480, 200 + (165 / 60) * 46))
      await flushPromises()
      expect(w.find('[data-drag-preview="true"]').exists()).toBe(false)
      expect(w.get('[data-time-day="2026-12-17"] .timeline-event').text()).toContain('13:30 - 15:30')
      expect(changeAgenda).toHaveBeenCalledTimes(1)
      resolveSave({ id: 'ag-drag-1', revision: 2 })
      await flushPromises()

      // 再次拖动但服务端保存失败时回滚到原时间
      vi.mocked(changeAgenda).mockRejectedValueOnce(new Error('网络异常'))
      const movedCard = w.get('[data-time-day="2026-12-17"] .timeline-event')
      movedCard.element.dispatchEvent(makePointer('pointerdown', 480, 300))
      window.dispatchEvent(makePointer('pointermove', 480, 300 + 46))
      await flushPromises()
      window.dispatchEvent(makePointer('pointerup', 480, 300 + 46))
      await flushPromises()
      expect(w.get('[data-time-day="2026-12-17"] .timeline-event').text()).toContain('13:30 - 15:30')
    } finally {
      rectSpy.mockRestore()
    }
  })

  it('拖拽上边缘与下边缘实时联动卡片面积与时间，遵守最小15分钟步长并支持Esc取消，外部只读日程不可拖拽缩放', async () => {
    const { fetchAgenda, fetchFeeds, changeAgenda } = await import('@/api/agenda')
    let serverItems: AgendaItem[] = [{
      id: 'ag-resize-1',
      revision: 1,
      occurrence: '2026-12-16',
      part: 0,
      entry: {
        title: '吃午饭',
        location: '',
        notes: '',
        start: '2026-12-16T13:15',
        end: '2026-12-16T13:45',
        allDay: false,
        repeat: 'NONE',
        until: null,
        remind: null,
      },
    }]
    vi.mocked(fetchAgenda).mockImplementation(async () => serverItems.map((item) => ({ ...item, entry: { ...item.entry } })))
    vi.mocked(fetchFeeds).mockImplementation(async () => [{
      id: 'feed-feishu-1',
      provider: 'FEISHU',
      sourceType: 'ICS_URL',
      name: '飞书日历',
      color: '#3370FF',
      externalKey: null,
      accountName: '',
      enabled: true,
      sortOrder: 0,
      hideTitle: false,
      revision: 'r1',
      file: false,
      syncedAt: '2026-12-16T08:00:00',
      error: null,
      events: [{
        key: 'ext-1',
        title: '外部只读会议',
        start: '2026-12-16T16:00',
        end: '2026-12-16T17:00',
        allDay: false,
        busy: 'BUSY',
        location: '',
        url: null,
      }],
    }])
    vi.mocked(changeAgenda).mockReset().mockImplementation(async (change) => {
      if (change.action === 'SAVE') {
        serverItems = [{ ...serverItems[0]!, revision: serverItems[0]!.revision + 1, entry: { ...change.entry } }]
      }
      return { id: change.id, revision: serverItems[0]!.revision }
    })

    const session = useSessionStore(pinia)
    const me = { id: 'wg', name: '验收', initial: '验', color: '#4358D6', role: '管理员' }
    session.accept({ accountId: 'a1', member: me, identities: [], createdAt: '2026-01-01T00:00:00' })
    session.members = [me]

    const makePointer = (type: string, clientY: number) => {
      const Ctor = typeof PointerEvent === 'function' ? PointerEvent : MouseEvent
      const ev = new Ctor(type, { bubbles: true, cancelable: true, button: 0, clientX: 200, clientY })
      if (!('pointerId' in ev)) Object.defineProperty(ev, 'pointerId', { value: 2 })
      return ev
    }

    const w = mount(CalendarView, { global: { plugins: [pinia, router], stubs: { teleport: true } } })
    await w.get('[aria-label="选择日程日期"]').setValue('2026-12-16')
    await w.find('.view-switch button:last-child').trigger('click')
    await flushPromises()

    // 外部只读日程没有缩放手柄且不可拖拽
    const allCards = w.findAll('.timeline-event')
    const readonlyCard = allCards.find((c) => c.text().includes('外部只读会议'))!
    expect(readonlyCard.classes()).not.toContain('is-editable')
    expect(readonlyCard.find('[data-resize-edge="start"]').exists()).toBe(false)
    expect(readonlyCard.find('[data-resize-edge="end"]').exists()).toBe(false)

    // 下边缘向下拖动 60 分钟（46px） -> 13:15 - 14:45，卡片高度实时增大且无孤立细线
    const card = allCards.find((c) => c.text().includes('吃午饭'))!
    const initialHeight = parseInt((card.element as HTMLElement).style.height, 10)
    const bottomGrip = card.get('[data-resize-edge="end"]')
    bottomGrip.element.dispatchEvent(makePointer('pointerdown', 400))
    window.dispatchEvent(makePointer('pointermove', 446))
    await flushPromises()

    expect(w.find('.resize-mark').exists()).toBe(false)
    expect(card.classes()).toContain('is-resizing')
    expect(card.text()).toContain('13:15 - 14:45')
    expect(parseInt((card.element as HTMLElement).style.height, 10)).toBeGreaterThan(initialHeight)

    // Esc 取消本次下边缘缩放，恢复原状且不保存
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    await flushPromises()
    expect(card.classes()).not.toContain('is-resizing')
    expect(card.text()).toContain('13:15 - 13:45')
    expect(changeAgenda).not.toHaveBeenCalled()

    // 再次下边缘拖动 60 分钟并松手保存
    bottomGrip.element.dispatchEvent(makePointer('pointerdown', 400))
    window.dispatchEvent(makePointer('pointermove', 446))
    await flushPromises()
    window.dispatchEvent(makePointer('pointerup', 446))
    await flushPromises()
    expect(changeAgenda).toHaveBeenCalledTimes(1)
    expect(serverItems[0]!.entry).toMatchObject({ start: '2026-12-16T13:15', end: '2026-12-16T14:45' })

    // 上边缘向下过度拖动（超过结束时间）应被限制在最小 15 分钟（14:30 - 14:45）
    const refreshedCard = w.findAll('.timeline-event').find((c) => c.text().includes('吃午饭'))!
    const topGrip = refreshedCard.get('[data-resize-edge="start"]')
    const beforeTop = parseInt((refreshedCard.element as HTMLElement).style.top, 10)
    topGrip.element.dispatchEvent(makePointer('pointerdown', 300))
    window.dispatchEvent(makePointer('pointermove', 600))
    await flushPromises()
    expect(refreshedCard.text()).toContain('14:30 - 14:45')
    expect(parseInt((refreshedCard.element as HTMLElement).style.top, 10)).toBeGreaterThan(beforeTop)

    window.dispatchEvent(makePointer('pointerup', 600))
    await flushPromises()
    expect(changeAgenda).toHaveBeenCalledTimes(2)
    expect(serverItems[0]!.entry).toMatchObject({ start: '2026-12-16T14:30', end: '2026-12-16T14:45' })
  })

  it('拖拽时不给目标列加高亮，保存后浮层居中展示绿色「保存成功」且自动淡出，外部日程异常收敛在工具栏不顶动页面', async () => {
    vi.useFakeTimers()
    try {
      const { fetchAgenda, fetchFeeds, changeAgenda } = await import('@/api/agenda')
      let serverItems: AgendaItem[] = [{
        id: 'ag-toast-1',
        revision: 1,
        occurrence: '2026-12-16',
        part: 0,
        entry: {
          title: '视觉验收',
          location: '',
          notes: '',
          start: '2026-12-16T13:45',
          end: '2026-12-16T16:45',
          allDay: false,
          repeat: 'NONE',
          until: null,
          remind: null,
        },
      }]
      vi.mocked(fetchAgenda).mockImplementation(async () => serverItems.map((item) => ({ ...item, entry: { ...item.entry } })))
      vi.mocked(fetchFeeds).mockImplementation(async () => [{
        id: 'feed-feishu-err',
        provider: 'FEISHU',
        sourceType: 'ICS_URL',
        name: '飞书日历',
        color: '#3370FF',
        externalKey: null,
        accountName: '',
        enabled: true,
        sortOrder: 0,
        hideTitle: false,
        revision: 'r1',
        file: false,
        syncedAt: null,
        error: '同步失败',
        events: [],
      }])
      vi.mocked(changeAgenda).mockReset().mockImplementation(async (change) => {
        if (change.action === 'SAVE') {
          serverItems = [{ ...serverItems[0]!, revision: 2, occurrence: change.entry.start.slice(0, 10), entry: { ...change.entry } }]
        }
        return { id: change.id, revision: 2 }
      })

      const session = useSessionStore(pinia)
      const me = { id: 'wg', name: '验收', initial: '验', color: '#4358D6', role: '管理员' }
      session.accept({ accountId: 'a1', member: me, identities: [], createdAt: '2026-01-01T00:00:00' })
      session.members = [me]

      const makePointer = (type: string, clientX: number, clientY: number) => {
        const Ctor = typeof PointerEvent === 'function' ? PointerEvent : MouseEvent
        const ev = new Ctor(type, { bubbles: true, cancelable: true, button: 0, clientX, clientY })
        if (!('pointerId' in ev)) Object.defineProperty(ev, 'pointerId', { value: 3 })
        return ev
      }

      const rectSpy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
        const day = this.dataset?.timeDay
        if (day) {
          const index = ['2026-12-14', '2026-12-15', '2026-12-16', '2026-12-17', '2026-12-18', '2026-12-19', '2026-12-20'].indexOf(day)
          if (index >= 0) return new DOMRect(100 + index * 120, 0, 120, 1104)
        }
        return new DOMRect(0, 0, 120, 46)
      })

      try {
        const w = mount(CalendarView, { global: { plugins: [pinia, router], stubs: { teleport: true } } })
        await w.get('[aria-label="选择日程日期"]').setValue('2026-12-16')
        await w.findAll('.view-switch button')[2]!.trigger('click')
        await flushPromises()

        // 外部日程异常收敛到工具栏内安静的图标按钮，不渲染流式顶部条
        expect(w.find('.cal-top [aria-label="外部日程不完整 · 查看来源"]').exists()).toBe(true)
        expect(w.find('.schedule-feedback').exists()).toBe(false)

        const card = w.get('[data-time-day="2026-12-16"] .timeline-event')
        expect(card.text()).toContain('13:45 - 16:45')

        // 拖拽过程中不给任何列加 is-drag-target-day 高亮
        card.element.dispatchEvent(makePointer('pointerdown', 360, 200))
        window.dispatchEvent(makePointer('pointermove', 480, 246))
        await flushPromises()
        expect(w.find('[data-drag-preview="true"]').exists()).toBe(true)
        expect(w.findAll('.time-day.is-drag-target-day')).toHaveLength(0)

        // 松手保存后，浮层容器内出现绿色「保存成功」提示，并在约 2.3s 后自动淡出
        window.dispatchEvent(makePointer('pointerup', 480, 246))
        await flushPromises()
        const toastEl = w.get('.cal-floating-feedback [data-save-toast="true"]')
        expect(toastEl.text()).toBe('保存成功')
        expect(toastEl.find('.cal-toast-icon').exists()).toBe(true)

        vi.advanceTimersByTime(2400)
        await flushPromises()
        expect(w.find('[data-save-toast="true"]').exists()).toBe(false)
      } finally {
        rectSpy.mockRestore()
      }
    } finally {
      vi.useRealTimers()
    }
  })

  it('侧栏采用飞书式可折叠分组与圆角方形复选框，「显示已完成」融入分组并支持折叠与切换', async () => {
    const session = useSessionStore(pinia)
    const me = { id: 'wg', name: '验收', initial: '验', color: '#4358D6', role: '管理员' }
    session.accept({ accountId: 'a1', member: me, identities: [], createdAt: '2026-01-01T00:00:00' })
    session.members = [me]

    const w = mount(CalendarView, { global: { plugins: [pinia, router] } })
    await flushPromises()

    const groupHead = w.get('.source-list .sidebar-group-head')
    const groupList = w.get('.source-list .sidebar-group-list')
    expect(groupHead.text()).toContain('我的日历')
    expect(groupHead.attributes('aria-expanded')).toBe('true')
    expect(groupList.isVisible()).toBe(true)

    // 折叠与重新展开分组
    await groupHead.trigger('click')
    expect(groupHead.attributes('aria-expanded')).toBe('false')
    expect(groupList.attributes('style')).toContain('display: none')
    await groupHead.trigger('click')
    expect(groupHead.attributes('aria-expanded')).toBe('true')
    expect(groupList.attributes('style') ?? '').not.toContain('display: none')

    // 复选框为飞书圆角方形样式，且「显示已完成」使用同款勾选样式并可正常切换
    const completedBtn = w.get('.source-list .completed-toggle')
    expect(completedBtn.find('.feishu-check-box.checked').exists()).toBe(true)
    expect(completedBtn.attributes('aria-checked')).toBe('true')
    await completedBtn.trigger('click')
    expect(completedBtn.attributes('aria-checked')).toBe('false')
    expect(completedBtn.find('.feishu-check-box.checked').exists()).toBe(false)

    // 来源勾选可正常切换
    const firstSource = w.findAll('.source-list label.source-check')[0]!
    expect(firstSource.find('.feishu-check-box.checked').exists()).toBe(true)
    await firstSource.get('input[type="checkbox"]').trigger('change')
    expect(firstSource.find('.feishu-check-box.checked').exists()).toBe(false)
  })

  it('周视图与日视图时间轴仅展示07:00至23:00刻度，无00:00–06:00网格', async () => {
    const w = mount(CalendarView, { global: { plugins: [pinia, router] } })
    await w.get('[aria-label="选择日程日期"]').setValue('2026-12-16')

    for (const viewIndex of [2, 3]) {
      await w.findAll('.view-switch button')[viewIndex]!.trigger('click')
      await flushPromises()
      const labels = w.findAll('.time-axis span').map((el) => el.text())
      expect(labels).toHaveLength(17)
      expect(labels[0]).toBe('07:00')
      expect(labels[labels.length - 1]).toBe('23:00')
      expect(labels).not.toContain('00:00')
      expect(labels).not.toContain('06:00')
      expect((w.get('.time-axis').element as HTMLElement).style.height).toBe('782px')
      expect((w.get('.time-day').element as HTMLElement).style.height).toBe('782px')
      expect((w.get('.time-day [data-hour="7"]').element as HTMLElement).style.top).toBe('0px')
      expect((w.get('.time-day [data-hour="23"]').element as HTMLElement).style.top).toBe('736px')
      expect(w.find('[data-hour="6"]').exists()).toBe(false)
    }
  })

  it('日程定位、拖拽移动、边缘缩放均从07:00起算并钳制在可见时间轴内', async () => {
    const { fetchAgenda, changeAgenda } = await import('@/api/agenda')
    let serverItems: AgendaItem[] = [{
      id: 'ag-bounds-1',
      revision: 1,
      occurrence: '2026-12-16',
      part: 0,
      entry: {
        title: '晨会',
        location: '',
        notes: '',
        start: '2026-12-16T09:00',
        end: '2026-12-16T10:30',
        allDay: false,
        repeat: 'NONE',
        until: null,
        remind: null,
      },
    }]
    vi.mocked(fetchAgenda).mockImplementation(async () => serverItems.map((item) => ({ ...item, entry: { ...item.entry } })))
    vi.mocked(changeAgenda).mockReset().mockImplementation(async (change) => {
      if (change.action === 'SAVE') {
        serverItems = [{ ...serverItems[0]!, revision: serverItems[0]!.revision + 1, entry: { ...change.entry } }]
      }
      return { id: change.id, revision: serverItems[0]!.revision }
    })

    const session = useSessionStore(pinia)
    const me = { id: 'wg', name: '验收', initial: '验', color: '#4358D6', role: '管理员' }
    session.accept({ accountId: 'a1', member: me, identities: [], createdAt: '2026-01-01T00:00:00' })
    session.members = [me]

    const makePointer = (type: string, clientY: number) => {
      const Ctor = typeof PointerEvent === 'function' ? PointerEvent : MouseEvent
      const ev = new Ctor(type, { bubbles: true, cancelable: true, button: 0, clientX: 200, clientY })
      if (!('pointerId' in ev)) Object.defineProperty(ev, 'pointerId', { value: 7 })
      return ev
    }

    const w = mount(CalendarView, { global: { plugins: [pinia, router], stubs: { teleport: true } } })
    await w.get('[aria-label="选择日程日期"]').setValue('2026-12-16')
    await w.find('.view-switch button:last-child').trigger('click')
    await flushPromises()

    // 09:00–10:30 距离 07:00 为 120 分钟 -> top = 92px，时长 90 分钟 -> height = 69px
    const card = w.get('.timeline-event')
    expect((card.element as HTMLElement).style.top).toBe('92px')
    expect((card.element as HTMLElement).style.height).toBe('69px')

    // 向上过度拖拽移动，钳制在 07:00，不出现负 top
    card.element.dispatchEvent(makePointer('pointerdown', 400))
    window.dispatchEvent(makePointer('pointermove', 0))
    await flushPromises()
    const preview = w.get('[data-drag-preview="true"]')
    expect((preview.element as HTMLElement).style.top).toBe('0px')
    expect(preview.text()).toContain('07:00 - 08:30')
    window.dispatchEvent(makePointer('pointerup', 0))
    await flushPromises()
    expect(serverItems[0]!.entry).toMatchObject({ start: '2026-12-16T07:00', end: '2026-12-16T08:30' })

    // 向下拖动上边缘缩放后，再向上过度拖动，最小仍钳制在 07:00
    const movedCard = w.get('.timeline-event')
    expect((movedCard.element as HTMLElement).style.top).toBe('0px')
    const topGrip = movedCard.get('[data-resize-edge="start"]')
    topGrip.element.dispatchEvent(makePointer('pointerdown', 200))
    window.dispatchEvent(makePointer('pointermove', 200 - 200))
    await flushPromises()
    expect(movedCard.text()).toContain('07:00 - 08:30')
    expect((movedCard.element as HTMLElement).style.top).toBe('0px')
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    await flushPromises()
  })

  it('完全落在00:00–07:00的日程不渲染在网格中，跨07:00日程从顶部安全裁剪并保留真实时间显示', async () => {
    const { fetchAgenda } = await import('@/api/agenda')
    vi.mocked(fetchAgenda).mockReset().mockResolvedValue([
      {
        id: 'ag-early-hidden',
        revision: 1,
        occurrence: '2026-12-16',
        part: 0,
        entry: {
          title: '凌晨维护',
          location: '',
          notes: '',
          start: '2026-12-16T05:00',
          end: '2026-12-16T06:30',
          allDay: false,
          repeat: 'NONE',
          until: null,
          remind: null,
        },
      },
      {
        id: 'ag-early-boundary',
        revision: 1,
        occurrence: '2026-12-16',
        part: 0,
        entry: {
          title: '七点整结束',
          location: '',
          notes: '',
          start: '2026-12-16T06:00',
          end: '2026-12-16T07:00',
          allDay: false,
          repeat: 'NONE',
          until: null,
          remind: null,
        },
      },
      {
        id: 'ag-cross-7',
        revision: 1,
        occurrence: '2026-12-16',
        part: 0,
        entry: {
          title: '早班交接',
          location: '',
          notes: '',
          start: '2026-12-16T06:30',
          end: '2026-12-16T08:30',
          allDay: false,
          repeat: 'NONE',
          until: null,
          remind: null,
        },
      },
    ])

    const session = useSessionStore(pinia)
    const me = { id: 'wg', name: '验收', initial: '验', color: '#4358D6', role: '管理员' }
    session.accept({ accountId: 'a1', member: me, identities: [], createdAt: '2026-01-01T00:00:00' })
    session.members = [me]

    const w = mount(CalendarView, { global: { plugins: [pinia, router], stubs: { teleport: true } } })
    await w.get('[aria-label="选择日程日期"]').setValue('2026-12-16')
    await w.find('.view-switch button:last-child').trigger('click')
    await flushPromises()

    const cards = w.findAll('.timeline-event')
    expect(cards).toHaveLength(1)
    const card = cards[0]!
    expect(card.text()).toContain('早班交接')
    expect(card.text()).toContain('06:30 - 08:30')
    expect((card.element as HTMLElement).style.top).toBe('0px')
    expect((card.element as HTMLElement).style.height).toBe('69px')
    expect(card.find('[data-resize-edge="start"]').exists()).toBe(false)
    expect(card.find('[data-resize-edge="end"]').exists()).toBe(true)
  })

  it('当前时间红线在07:00前不越界渲染，在07:00后按07:00起算精确定位', async () => {
    // 2026-11-05T22:30:00Z = 北京时间 2026-11-06 06:30
    const earlyClock = vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-11-05T22:30:00Z'))
    try {
      const wEarly = mount(CalendarView, { global: { plugins: [pinia, router] } })
      await wEarly.get('[aria-label="选择日程日期"]').setValue('2026-11-06')
      await wEarly.find('.view-switch button:last-child').trigger('click')
      await flushPromises()
      expect(wEarly.find('.now-line').exists()).toBe(false)
    } finally {
      earlyClock.mockRestore()
    }

    // 2026-11-06T01:30:00Z = 北京时间 2026-11-06 09:30 -> 距 07:00 为 150 分钟 -> top = 115px
    const dayClock = vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-11-06T01:30:00Z'))
    try {
      const wDay = mount(CalendarView, { global: { plugins: [pinia, router] } })
      await wDay.get('[aria-label="选择日程日期"]').setValue('2026-11-06')
      await wDay.find('.view-switch button:last-child').trigger('click')
      await flushPromises()
      const line = wDay.get('.now-line')
      expect(line.text()).toBe('09:30')
      expect((line.element as HTMLElement).style.top).toBe('115px')
    } finally {
      dayClock.mockRestore()
    }
  })

  it('日期表头与全天区彻底分离，5条全天任务默认折叠为2条+还有3项，支持点击展开与左侧箭头收起，且标题精简无冗余前缀', async () => {
    const data = useDataStore(pinia)
    const session = useSessionStore(pinia)
    const me = { id: 'wg', name: '验收', initial: '验', color: '#4358D6', role: '管理员' }
    session.accept({ accountId: 'a1', member: me, identities: [], createdAt: '2026-01-01T00:00:00' })
    session.members = [me]
    const base = data.tasks[0]!
    const targetDay = '2026-12-19'
    data.tasks = [
      { ...base, id: 'ad-1', title: '今天 3', owner: me.id, status: '待办', due: targetDay, start: '', startAt: null, endAt: null, subs: [] },
      { ...base, id: 'ad-2', title: '今天 2', owner: me.id, status: '待办', due: targetDay, start: '', startAt: null, endAt: null, subs: [] },
      { ...base, id: 'ad-3', title: '今天 1', owner: me.id, status: '待办', due: targetDay, start: '', startAt: null, endAt: null, subs: [] },
      { ...base, id: 'ad-4', title: '今天', owner: me.id, status: '待办', due: targetDay, start: '', startAt: null, endAt: null, subs: [] },
      { ...base, id: 'ad-5', title: '测试 2，完成', owner: me.id, status: '待办', due: targetDay, start: targetDay, startAt: null, endAt: null, subs: [] },
    ]

    const w = mount(CalendarView, { global: { plugins: [pinia, router] } })
    await w.get('[aria-label="选择日程日期"]').setValue(targetDay)
    await w.findAll('.view-switch button')[2]!.trigger('click')
    await flushPromises()

    // 表头单元格绝不混入任何全天/任务条
    expect(w.findAll('.week-date .all-day-item')).toHaveLength(0)
    expect(w.findAll('.week-date .head-pill:not(.day-attendance)')).toHaveLength(0)

    const satCell = w.get(`.all-day-cell[data-all-day-date="${targetDay}"]`)
    const collapsedItems = satCell.findAll('.all-day-item')
    expect(collapsedItems).toHaveLength(2)
    // 主文本精简展示清晰标题，不含「截止 · 」「执行 · 当天截止 · 」前缀，tooltip 保留完整信息
    expect(collapsedItems[0]!.get('.all-day-item-main').text()).toBe('今天 3')
    expect(collapsedItems[0]!.get('.all-day-item-main').attributes('title')).toContain('任务截止 · 今天 3')
    expect(collapsedItems[1]!.get('.all-day-item-main').text()).toBe('今天 2')

    const moreBtn = satCell.get('.all-day-more')
    expect(moreBtn.text()).toBe('还有 3 项')

    const toggleBtn = w.get('.all-day-toggle-btn')
    expect(toggleBtn.attributes('aria-expanded')).toBe('false')

    // 点击「还有 3 项」展开全部 5 条（其中同日执行+截止任务已合并为 1 条，共 5 条）
    await moreBtn.trigger('click')
    await flushPromises()
    expect(w.get('.all-day-row').classes()).toContain('is-expanded')
    expect(toggleBtn.attributes('aria-expanded')).toBe('true')
    const expandedItems = satCell.findAll('.all-day-item')
    expect(expandedItems).toHaveLength(5)
    expect(expandedItems[4]!.get('.all-day-item-main').text()).toBe('测试 2，完成')
    expect(expandedItems[4]!.get('.all-day-item-main').attributes('title')).toContain('执行 · 当天截止 · 测试 2，完成')
    expect(satCell.get('.all-day-collapse').text()).toBe('收起')

    // 点击左侧折叠箭头收起回默认 2 条
    await toggleBtn.trigger('click')
    await flushPromises()
    expect(w.get('.all-day-row').classes()).not.toContain('is-expanded')
    expect(satCell.findAll('.all-day-item')).toHaveLength(2)
    expect(satCell.get('.all-day-more').text()).toBe('还有 3 项')

    // 切换到日视图同样支持分离与 2 条折叠
    await w.findAll('.view-switch button')[3]!.trigger('click')
    await flushPromises()
    const dayCell = w.get(`.all-day-cell[data-all-day-date="${targetDay}"]`)
    expect(dayCell.findAll('.all-day-item')).toHaveLength(2)
    expect(dayCell.get('.all-day-more').text()).toBe('还有 3 项')
  })

  it('全天任务条支持左侧圆圈直接勾选完成而不误开详情，点击主体打开详情，且拖拽排期不回归', async () => {
    const data = useDataStore(pinia)
    const session = useSessionStore(pinia)
    const ui = useUiStore(pinia)
    const openTaskSpy = vi.spyOn(ui, 'openTask').mockImplementation(() => {})
    const me = { id: 'wg', name: '验收', initial: '验', color: '#4358D6', role: '管理员' }
    session.accept({ accountId: 'a1', member: me, identities: [], createdAt: '2026-01-01T00:00:00' })
    session.members = [me]
    const base = data.tasks[0]!
    data.tasks = [
      { ...base, id: 'chk-1', title: '核对发票', owner: me.id, status: '待办', due: '2026-12-19', start: '', startAt: null, endAt: null, parts: [], steps: [], subs: [], files: [], docs: [], linkTasks: [], comments: [], custom: [], activity: [], images: [] },
      { ...base, id: 'drag-1', title: '整理周报', owner: me.id, status: '待办', due: '2026-12-19', start: '', startAt: null, endAt: null, parts: [], steps: [], subs: [], files: [], docs: [], linkTasks: [], comments: [], custom: [], activity: [], images: [] },
    ]
    vi.spyOn(data, 'flushTask').mockResolvedValue(undefined)

    const w = mount(CalendarView, { global: { plugins: [pinia, router] } })
    await w.get('[aria-label="选择日程日期"]').setValue('2026-12-19')
    await w.findAll('.view-switch button')[2]!.trigger('click')
    await flushPromises()

    const items = w.findAll('.all-day-cell[data-all-day-date="2026-12-19"] .all-day-item')
    expect(items).toHaveLength(2)
    const checkBtn = items[0]!.get('.all-day-task-check')
    expect(checkBtn.attributes('aria-pressed')).toBe('false')

    // 点击圆圈完成任务，不触发 openTask
    await checkBtn.trigger('click')
    await flushPromises()
    expect(data.taskById('chk-1')?.status).toBe('已完成')
    expect(openTaskSpy).not.toHaveBeenCalled()
    expect(w.findAll('.all-day-cell[data-all-day-date="2026-12-19"] .all-day-item')[0]!.classes()).toContain('completed')
    expect(w.findAll('.all-day-cell[data-all-day-date="2026-12-19"] .all-day-task-check')[0]!.attributes('aria-pressed')).toBe('true')

    // 再次点击取消完成
    await w.findAll('.all-day-cell[data-all-day-date="2026-12-19"] .all-day-task-check')[0]!.trigger('click')
    await flushPromises()
    expect(data.taskById('chk-1')?.status).toBe('待办')

    // 点击任务条主体正常打开任务详情
    await w.findAll('.all-day-cell[data-all-day-date="2026-12-19"] .all-day-item-main')[0]!.trigger('click')
    expect(openTaskSpy).toHaveBeenCalledWith('chk-1')

    // 拖拽全天任务到另一天全天区仍可正常调整执行日期
    const draggableItem = w.findAll('.all-day-cell[data-all-day-date="2026-12-19"] .all-day-item')[1]!
    await draggableItem.trigger('dragstart')
    await w.get('.all-day-cell[data-all-day-date="2026-12-20"]').trigger('drop')
    await flushPromises()
    expect(data.taskById('drag-1')?.start).toBe('2026-12-20')
  })

  it('周视图时间轴行高按容器可用高度自适应填满07:00至23:00，正常桌面窗口不产生多余纵向溢出，极矮窗口保底28px', async () => {
    const callbacks: ResizeObserverCallback[] = []
    const OrigResizeObserver = globalThis.ResizeObserver
    class MockResizeObserver {
      constructor(cb: ResizeObserverCallback) { callbacks.push(cb) }
      observe() {}
      unobserve() {}
      disconnect() {}
    }
    vi.stubGlobal('ResizeObserver', MockResizeObserver)

    try {
      const w = mount(CalendarView, { global: { plugins: [pinia, router] } })
      await w.get('[aria-label="选择日程日期"]').setValue('2026-12-19')
      await w.findAll('.view-switch button')[2]!.trigger('click')
      await flushPromises()

      const cardEl = w.get('.cal-card').element as HTMLElement
      const weekDateEl = w.get('.week-date').element as HTMLElement
      const allDayRowEl = w.get('.all-day-row').element as HTMLElement
      Object.defineProperty(weekDateEl, 'offsetHeight', { configurable: true, value: 58 })
      Object.defineProperty(allDayRowEl, 'offsetHeight', { configurable: true, value: 74 })

      const fireResize = (height: number) => {
        Object.defineProperty(cardEl, 'clientHeight', { configurable: true, value: height })
        for (const cb of callbacks) {
          cb([{ target: cardEl, contentRect: { height } } as unknown as ResizeObserverEntry], {} as ResizeObserver)
        }
      }

      // 模拟常见 14/15 寸笔记本窗口：cal-card 高度 750px -> 可用 750 - 58 - 74 - 2 = 616px -> floor(616 / 17) = 36px/h
      // 总高 17 * 36 = 612px <= 616px，消除纵向滚动条
      const flushFrame = () => new Promise<void>((resolve) => {
        if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => resolve())
        else setTimeout(resolve, 20)
      })
      fireResize(750)
      await flushFrame()
      await flushPromises()
      expect((w.get('.time-axis').element as HTMLElement).style.height).toBe('612px')
      expect((w.get('.time-day').element as HTMLElement).style.height).toBe('612px')
      expect((w.get('.time-day [data-hour="23"]').element as HTMLElement).style.top).toBe('576px')

      // 模拟极矮窗口：cal-card 高度 420px -> 保底 28px/h -> 总高 17 * 28 = 476px
      fireResize(420)
      await flushFrame()
      await flushPromises()
      expect((w.get('.time-axis').element as HTMLElement).style.height).toBe('476px')
      expect((w.get('.time-day').element as HTMLElement).style.height).toBe('476px')
    } finally {
      if (OrigResizeObserver) vi.stubGlobal('ResizeObserver', OrigResizeObserver)
      else vi.unstubAllGlobals()
    }
  })

  it('侧栏外部日历按账号/邮箱与飞书聚合展示并一键控制显隐，网格外部日程渲染对应自定义颜色并保持只读', async () => {
    const { fetchAgenda, fetchFeeds } = await import('@/api/agenda')
    vi.mocked(fetchAgenda).mockResolvedValue([])
    vi.mocked(fetchFeeds).mockResolvedValue([
      {
        id: 'ext-feishu',
        provider: 'MAC_EVENTKIT',
        sourceType: 'MAC_EVENTKIT',
        name: '日历',
        color: '#3370FF',
        externalKey: 'cal-feishu',
        accountName: 'caldav.feishu.cn',
        enabled: true,
        sortOrder: 0,
        hideTitle: false,
        revision: 'r1',
        file: false,
        syncedAt: '2026-12-16T08:00:00Z',
        error: null,
        events: [
          {
            key: 'k-fs',
            title: '飞书站会',
            start: '2026-12-16T09:00',
            end: '2026-12-16T10:00',
            allDay: false,
            location: '',
            url: null,
            busy: 'BUSY',
          },
        ],
      },
      {
        id: 'ext-feishu-holiday',
        provider: 'MAC_EVENTKIT',
        sourceType: 'MAC_EVENTKIT',
        name: '中国 节假日',
        color: '#8F959E',
        externalKey: 'cal-feishu-hol',
        accountName: 'caldav.feishu.cn',
        enabled: true,
        sortOrder: 1,
        hideTitle: false,
        revision: 'r1b',
        file: false,
        syncedAt: '2026-12-16T08:00:00Z',
        error: null,
        events: [],
      },
      {
        id: 'ext-teams-a',
        provider: 'MAC_EVENTKIT',
        sourceType: 'MAC_EVENTKIT',
        name: 'Calendar',
        color: '#D9634C',
        externalKey: 'cal-teams-a',
        accountName: 'shangyx@yungoal.com',
        enabled: true,
        sortOrder: 2,
        hideTitle: false,
        revision: 'r2',
        file: false,
        syncedAt: '2026-12-16T08:00:00Z',
        error: null,
        events: [
          {
            key: 'k-ta',
            title: 'Teams 架构评审',
            start: '2026-12-16T11:00',
            end: '2026-12-16T12:00',
            allDay: false,
            location: '',
            url: null,
            busy: 'BUSY',
          },
        ],
      },
    ])

    const session = useSessionStore(pinia)
    const me = { id: 'wg', name: '验收', initial: '验', color: '#4358D6', role: '管理员' }
    session.accept({ accountId: 'a1', member: me, identities: [], createdAt: '2026-01-01T00:00:00' })
    session.members = [me]

    const w = mount(CalendarView, { global: { plugins: [pinia, router], stubs: { teleport: true } } })
    await w.get('[aria-label="选择日程日期"]').setValue('2026-12-16')
    await w.find('.view-switch button:last-child').trigger('click')
    await flushPromises()

    // 同一账号下的多个子日历聚合为 1 项，仅展示「飞书」与对应邮箱
    const extGroup = w.get('.external-calendar-group')
    const extLabels = extGroup.findAll('.source-check')
    expect(extLabels).toHaveLength(2)
    expect(extLabels[0]!.text()).toContain('飞书')
    expect(extLabels[0]!.attributes('style')).toContain('#3370FF')
    expect(extLabels[1]!.text()).toContain('shangyx@yungoal.com')
    expect(extLabels[1]!.attributes('style')).toContain('#D9634C')

    const cardsBefore = w.findAll('.timeline-event')
    const fsCard = cardsBefore.find((c) => c.text().includes('飞书站会'))!
    const taCard = cardsBefore.find((c) => c.text().includes('Teams 架构评审'))!
    expect(fsCard.attributes('style')).toContain('#3370FF')
    expect(taCard.attributes('style')).toContain('#D9634C')
    expect(fsCard.classes()).not.toContain('is-editable')

    // 取消勾选「飞书」，一键隐藏该账号全部事件，保留邮箱账号事件
    await extLabels[0]!.get('input[type="checkbox"]').trigger('change')
    await flushPromises()
    const cardsAfter = w.findAll('.timeline-event')
    expect(cardsAfter.some((c) => c.text().includes('飞书站会'))).toBe(false)
    expect(cardsAfter.some((c) => c.text().includes('Teams 架构评审'))).toBe(true)
  })

  it('周视图与日视图按苹果日历风渲染层叠与同起并排，支持悬停/聚焦置顶与缩放后重算', async () => {
    const data = useDataStore(pinia)
    const session = useSessionStore(pinia)
    const me = { id: 'wg', name: '验收', initial: '验', color: '#4358D6', role: '管理员' }
    session.accept({ accountId: 'a1', member: me, identities: [], createdAt: '2026-01-01T00:00:00' })
    session.members = [me]
    const base = data.tasks[0]!
    const makeTask = (id: string, title: string, startAt: string, endAt: string): Task => ({
      ...base,
      id,
      title,
      owner: me.id,
      status: '待办',
      start: startAt.slice(0, 10),
      due: startAt.slice(0, 10),
      startAt,
      endAt,
      editVersion: 'v0',
      parts: [],
      steps: [],
      subs: [],
      files: [],
      docs: [],
      linkTasks: [],
      comments: [],
      custom: [],
      activity: [],
      images: [],
    })
    data.tasks = [
      // 错开开始时间的 3 层叠压
      makeTask('stack-0', '底层长日程', '2026-12-17T09:00', '2026-12-17T13:00'),
      makeTask('stack-1', '中层插播', '2026-12-17T10:00', '2026-12-17T12:00'),
      makeTask('stack-2', '顶层短会', '2026-12-17T11:00', '2026-12-17T11:45'),
      // 近时间并发并排 2 列（相差 15 分钟 < 30 分钟标题安全区）
      makeTask('peer-0', '并排日程甲', '2026-12-17T15:00', '2026-12-17T16:00'),
      makeTask('peer-1', '并排日程乙', '2026-12-17T15:15', '2026-12-17T16:00'),
    ]

    const w = mount(CalendarView, { global: { plugins: [pinia, router], stubs: { teleport: true } } })
    await w.get('[aria-label="选择日程日期"]').setValue('2026-12-17')
    await flushPromises()

    const assertStacking = () => {
      const cards = w.findAll('.timeline-event')
      const baseCard = cards.find((c) => c.text().includes('底层长日程'))!
      const midCard = cards.find((c) => c.text().includes('中层插播'))!
      const topCard = cards.find((c) => c.text().includes('顶层短会'))!
      const peerA = cards.find((c) => c.text().includes('并排日程甲'))!
      const peerB = cards.find((c) => c.text().includes('并排日程乙'))!

      expect(baseCard.attributes('data-stack-depth')).toBe('0')
      expect(midCard.attributes('data-stack-depth')).toBe('1')
      expect(topCard.attributes('data-stack-depth')).toBe('2')
      expect(midCard.classes()).toContain('is-stacked')
      expect(topCard.classes()).toContain('is-stacked')
      expect(baseCard.attributes('style')).toContain('--ev-z: 3')
      expect(midCard.attributes('style')).toContain('--ev-z: 4')
      expect(topCard.attributes('style')).toContain('--ev-z: 5')
      expect(midCard.attributes('style')).toContain('8px')
      expect(topCard.attributes('style')).toContain('16px')

      expect(peerA.attributes('data-col-count')).toBe('2')
      expect(peerB.attributes('data-col-count')).toBe('2')
      expect(peerA.attributes('data-stack-depth')).toBe('0')
      expect(peerB.attributes('data-stack-depth')).toBe('0')
      return { baseCard, midCard, topCard }
    }

    // 默认周视图验证
    expect(w.get('.view-switch .on').text()).toBe('周')
    const { baseCard } = assertStacking()

    // 悬停底层日程时不改变层级、不置顶覆盖上层日程
    await baseCard.trigger('mouseenter')
    expect(baseCard.classes()).not.toContain('is-elevated')
    expect(baseCard.classes()).not.toContain('is-selected')
    expect(baseCard.attributes('style')).toContain('--ev-z: 3')
    await baseCard.trigger('mouseleave')

    // 切到日视图同样保持层叠与并排规则
    await w.find('.view-switch button:last-child').trigger('click')
    await flushPromises()
    assertStacking()

    // 修改时间后（中层移到不重叠时段），层叠排布立即重算
    data.tasks[1]!.startAt = '2026-12-17T17:00'
    data.tasks[1]!.endAt = '2026-12-17T18:00'
    await flushPromises()
    const updatedMid = w.findAll('.timeline-event').find((c) => c.text().includes('中层插播'))!
    const updatedTop = w.findAll('.timeline-event').find((c) => c.text().includes('顶层短会'))!
    expect(updatedMid.attributes('data-stack-depth')).toBe('0')
    expect(updatedTop.attributes('data-stack-depth')).toBe('1')
  })

  it('周/日视图展示阴历日期，日视图右侧展示当日详情并支持为外部只读日程保存本机个人备注', async () => {
    const { fetchFeeds, changeAgenda } = await import('@/api/agenda')
    vi.mocked(changeAgenda).mockClear()
    vi.mocked(fetchFeeds).mockResolvedValue([
      {
        id: 'ext-feishu-note',
        provider: 'MAC_EVENTKIT',
        sourceType: 'MAC_EVENTKIT',
        name: '飞书日历',
        color: '#3370FF',
        externalKey: 'cal-feishu-note',
        accountName: 'Feishu',
        enabled: true,
        sortOrder: 0,
        hideTitle: false,
        revision: 'r1',
        file: false,
        syncedAt: '2026-12-16T08:00:00Z',
        error: null,
        events: [
          {
            key: 'ext-meeting-1',
            title: '客户方案同步会',
            start: '2026-12-16T14:00',
            end: '2026-12-16T15:30',
            allDay: false,
            location: '3楼会议室',
            url: 'https://example.test/meeting/1',
            busy: 'BUSY',
          },
        ],
      },
    ])

    const session = useSessionStore(pinia)
    const me = { id: 'wg', name: '验收', initial: '验', color: '#4358D6', role: '管理员' }
    const other = { ...me, id: 'wd', name: '另一账号' }
    session.accept({ accountId: 'a1', member: me, identities: [], createdAt: '2026-01-01T00:00:00' })
    session.members = [me, other]

    const w = mount(CalendarView, { global: { plugins: [pinia, router], stubs: { teleport: true } } })
    await w.get('[aria-label="选择日程日期"]').setValue('2026-12-16')
    await flushPromises()

    // 周视图顶部日期行与表头均展示阴历（2026-12-16 为丙午年冬月初八）且不展示日视图详情面板
    expect(w.get('.toolbar-lunar').text()).toBe('丙午年冬月')
    expect(w.findAll('.week-lunar').some((el) => el.text() === '初八')).toBe(true)
    expect(w.find('.day-inspector').exists()).toBe(false)
    // 点击顶部日期标题弹出苹果风迷你月历浮层，点击日期可直接跳转并关闭
    await w.get('button.range-picker').trigger('click')
    expect(w.find('.range-picker-popover').exists()).toBe(true)
    await w.get('.range-picker-popover button[aria-label="2026-12-16"]').trigger('click')
    expect(w.find('.range-picker-popover').exists()).toBe(false)
    // 侧栏「我的日历」不再展示「节日与日期」「其他信息」，且不渲染侧栏天气卡片
    expect(w.find('.agenda-sidebar').text()).not.toContain('节日与日期')
    expect(w.find('.agenda-sidebar').text()).not.toContain('其他信息')
    expect(w.find('.sidebar-weather-card').exists()).toBe(false)

    // 切到日视图：顶部日期行、表头与右侧详情面板均展示完整干支阴历（丙午年冬月初八）
    await w.find('.view-switch button:last-child').trigger('click')
    await flushPromises()
    expect(w.get('.toolbar-lunar').text()).toBe('丙午年冬月初八')
    expect(w.get('.week-lunar.is-full').text()).toBe('丙午年冬月初八')
    const inspector = w.get('.day-inspector')
    expect(inspector.text()).toContain('丙午年冬月初八')
    expect(inspector.text()).toContain('客户方案同步会')

    // 单击外部日程，右侧详情面板展示完整信息与仅本机保存的备注输入框
    const extCard = w.findAll('.timeline-event').find((c) => c.text().includes('客户方案同步会'))!
    await extCard.trigger('click')
    await flushPromises()
    expect(extCard.classes()).toContain('is-selected')
    expect(inspector.text()).toContain('3楼会议室')
    expect(inspector.text()).toContain('仅保存在本机 · 不反向同步')

    const noteInput = inspector.get<HTMLTextAreaElement>('.ext-note-input')
    await noteInput.setValue('提前准备架构图与报价表')
    expect(changeAgenda).not.toHaveBeenCalled()

    // 切换账号后备注隔离（新账号切到日视图查看）
    session.accept({ accountId: 'a2', member: other, identities: [], createdAt: '2026-01-01T00:00:00' })
    await flushPromises()
    await w.get('[aria-label="选择日程日期"]').setValue('2026-12-16')
    await w.find('.view-switch button:last-child').trigger('click')
    await flushPromises()
    const extCardOther = w.findAll('.timeline-event').find((c) => c.text().includes('客户方案同步会'))!
    await extCardOther.trigger('click')
    await flushPromises()
    expect((w.get('.day-inspector .ext-note-input').element as HTMLTextAreaElement).value).toBe('')

    // 切回原账号后本机备注自动恢复
    session.accept({ accountId: 'a1', member: me, identities: [], createdAt: '2026-01-01T00:00:00' })
    await flushPromises()
    const extCardBack = w.findAll('.timeline-event').find((c) => c.text().includes('客户方案同步会'))!
    await extCardBack.trigger('click')
    await flushPromises()
    expect((w.get('.day-inspector .ext-note-input').element as HTMLTextAreaElement).value).toBe('提前准备架构图与报价表')

    // 日视图双击外部日程也不弹模态框，始终在右侧查看和编辑
    await extCardBack.trigger('dblclick')
    await flushPromises()
    expect(w.find('.meeting-preview').exists()).toBe(false)
  })

  it('日视图个人日程不弹模态框，直接在右侧详情栏原位快速编辑并保存', async () => {
    const { fetchAgenda, fetchFeeds, changeAgenda } = await import('@/api/agenda')
    vi.mocked(fetchFeeds).mockResolvedValue([])
    const agendaItem: AgendaItem = {
      id: 'ag-inline-1',
      revision: 1,
      occurrence: '2026-12-16T10:00',
      part: 0,
      entry: {
        title: '产品需求对齐',
        start: '2026-12-16T10:00',
        end: '2026-12-16T11:00',
        allDay: false,
        location: '线上会议',
        notes: '初始备注',
        repeat: 'NONE',
        until: null,
        remind: null,
      },
    }
    vi.mocked(fetchAgenda).mockResolvedValue([agendaItem])
    vi.mocked(changeAgenda).mockReset().mockImplementation(async (change) => ({
      id: change.id,
      revision: change.revision + 1,
    }))

    const session = useSessionStore(pinia)
    const me = { id: 'wg', name: '验收', initial: '验', color: '#4358D6', role: '管理员' }
    session.accept({ accountId: 'a1', member: me, identities: [], createdAt: '2026-01-01T00:00:00' })
    session.members = [me]

    const w = mount(CalendarView, { global: { plugins: [pinia, router], stubs: { teleport: true } } })
    await w.get('[aria-label="选择日程日期"]').setValue('2026-12-16')
    await w.find('.view-switch button:last-child').trigger('click')
    await flushPromises()

    const card = w.findAll('.timeline-event').find((c) => c.text().includes('产品需求对齐'))!
    await card.trigger('click')
    await card.trigger('dblclick')
    await flushPromises()

    // 不弹 AgendaEditor 模态框，直接在右侧展示原位编辑表单
    expect(w.find('.agenda-editor').exists()).toBe(false)
    const form = w.get('.day-inspector-form')
    await form.get('input[aria-label="快速编辑日程标题"]').setValue('产品需求评审（已改）')
    await form.get('textarea[aria-label="快速编辑日程备注"]').setValue('右侧快速补充结论')
    await form.trigger('submit')
    await flushPromises()

    expect(changeAgenda).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'ag-inline-1',
        action: 'SAVE',
        entry: expect.objectContaining({
          title: '产品需求评审（已改）',
          notes: '右侧快速补充结论',
        }),
      }),
    )
  })

  it('源码永久红线：CalendarView.vue 0 backdrop-filter、0 will-change、0 无限阴影脉冲动画', () => {
    const src = readFileSync(resolve(__dirname, '../views/CalendarView.vue'), 'utf8')
    expect(src).not.toMatch(/backdrop-filter\s*:/i)
    expect(src).not.toMatch(/will-change\s*:/i)
    const keyframes = src.match(/@keyframes\s+[\w-]+\s*\{[\s\S]*?\}\s*\}/g) ?? []
    for (const block of keyframes) {
      expect(block).not.toMatch(/\bbox-shadow\s*:/i)
    }
  })

  it('侧栏搜索展示本地日期与时间，点击回跳呈现 1.5s 轻高亮且支持可重入与卸载清理', async () => {
    vi.useFakeTimers()
    try {
      const data = useDataStore(pinia)
      const session = useSessionStore(pinia)
      const me = { id: 'wg', name: '验收', initial: '验', color: '#4358D6', role: '管理员' }
      session.accept({ accountId: 'a1', member: me, identities: [], createdAt: '2026-01-01T00:00:00' })
      session.members = [me]
      data.tasks = [
        {
          ...data.tasks[0]!,
          id: 'search-hit-1',
          title: '虚构架构评审',
          owner: me.id,
          status: '待办',
          start: '2026-12-16',
          due: '',
          startAt: '2026-12-16T09:30',
          endAt: '2026-12-16T10:30',
          editVersion: 'v0',
          subs: [],
          activity: [],
        },
        {
          ...data.tasks[0]!,
          id: 'search-hit-2',
          title: '虚构复盘对齐',
          owner: me.id,
          status: '待办',
          start: '2026-12-17',
          due: '',
          startAt: '2026-12-17T14:00',
          endAt: '2026-12-17T15:00',
          editVersion: 'v0',
          subs: [],
          activity: [],
        },
      ]

      const w = mount(CalendarView, { attachTo: document.body, global: { plugins: [pinia, router], stubs: { teleport: true } } })
      await w.get('[aria-label="选择日程日期"]').setValue('2026-12-16')
      await w.findAll('.view-switch button')[2]!.trigger('click')
      await flushPromises()

      // 搜索第一项：校验列表展示准确本地日期与时间
      await w.get('[aria-label="搜索日程事项"]').setValue('虚构架构评审')
      const resultsText = w.get('.calendar-search-results').text()
      expect(resultsText).toContain('2026-12-16')
      expect(resultsText).toContain('09:30–10:30')
      expect(resultsText).toContain('虚构架构评审')

      // 点击回跳：下拉收起、命中 DOM 卡片获得 1.5s 轻高亮
      await w.get('.calendar-search-results button').trigger('click')
      await flushPromises()
      expect(w.find('.calendar-search-results').exists()).toBe(false)
      expect(w.findAll('.timeline-event.is-search-highlight').some((el) => el.text().includes('虚构架构评审'))).toBe(true)

      // 推进 1000ms 时仍高亮，触发第二项搜索回跳应清除旧定时器并重新计时 1500ms
      vi.advanceTimersByTime(1000)
      await flushPromises()
      expect(w.findAll('.timeline-event.is-search-highlight').some((el) => el.text().includes('虚构架构评审'))).toBe(true)

      await w.get('[aria-label="搜索日程事项"]').setValue('虚构复盘对齐')
      await w.get('.calendar-search-results button').trigger('click')
      await flushPromises()
      expect((w.get('[aria-label="选择日程日期"]').element as HTMLInputElement).value).toBe('2026-12-17')
      expect(w.findAll('.timeline-event.is-search-highlight').some((el) => el.text().includes('虚构复盘对齐'))).toBe(true)

      // 超过第一次的 1500ms（再过 600ms）第二项仍保持高亮
      vi.advanceTimersByTime(600)
      await flushPromises()
      expect(w.findAll('.timeline-event.is-search-highlight').some((el) => el.text().includes('虚构复盘对齐'))).toBe(true)

      // 再过 950ms（累计 1550ms）自动清除高亮
      vi.advanceTimersByTime(950)
      await flushPromises()
      expect(w.find('.is-search-highlight').exists()).toBe(false)

      // 再次触发后立即卸载，验证卸载清理定时器无异常
      await w.get('[aria-label="搜索日程事项"]').setValue('虚构复盘对齐')
      await w.get('.calendar-search-results button').trigger('click')
      await flushPromises()
      expect(w.find('.is-search-highlight').exists()).toBe(true)
      w.unmount()
      vi.advanceTimersByTime(2000)
    } finally {
      vi.useRealTimers()
    }
  })

  it('非输入态支持 /、t、[、] 键盘导航，输入态与弹窗打开时不拦截，卸载彻底移除监听', async () => {
    const data = useDataStore(pinia)
    const ui = useUiStore(pinia)
    const w = mount(CalendarView, { attachTo: document.body, global: { plugins: [pinia, router], stubs: { teleport: true } } })
    await flushPromises()

    await w.get('[aria-label="选择日程日期"]').setValue('2026-12-16')
    await w.find('.view-switch button:last-child').trigger('click')
    await flushPromises()

    // ] 切换下一天，[ 切换上一天
    window.dispatchEvent(new KeyboardEvent('keydown', { key: ']', bubbles: true, cancelable: true }))
    await flushPromises()
    expect((w.get('[aria-label="选择日程日期"]').element as HTMLInputElement).value).toBe('2026-12-17')

    window.dispatchEvent(new KeyboardEvent('keydown', { key: '[', bubbles: true, cancelable: true }))
    await flushPromises()
    expect((w.get('[aria-label="选择日程日期"]').element as HTMLInputElement).value).toBe('2026-12-16')

    // t 一键回到今天
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 't', bubbles: true, cancelable: true }))
    await flushPromises()
    expect((w.get('[aria-label="选择日程日期"]').element as HTMLInputElement).value).toBe(data.today)

    // 先收起侧栏，再按 / 应自动展开侧栏并聚焦搜索框
    const sidebarBtn = w.get('.sidebar-btn')
    if (sidebarBtn.attributes('aria-expanded') === 'true') {
      await sidebarBtn.trigger('click')
      await flushPromises()
    }
    expect(sidebarBtn.attributes('aria-expanded')).toBe('false')
    window.dispatchEvent(new KeyboardEvent('keydown', { key: '/', bubbles: true, cancelable: true }))
    await flushPromises()
    expect(sidebarBtn.attributes('aria-expanded')).toBe('true')
    expect(document.activeElement).toBe(w.get('[aria-label="搜索日程事项"]').element)

    // 输入态（焦点在搜索框 input 中）按 ] / [ / t 不应触发日期跳转
    await w.get('[aria-label="选择日程日期"]').setValue('2026-12-16')
    const searchEl = w.get('[aria-label="搜索日程事项"]').element as HTMLInputElement
    searchEl.focus()
    searchEl.dispatchEvent(new KeyboardEvent('keydown', { key: ']', bubbles: true, cancelable: true }))
    searchEl.dispatchEvent(new KeyboardEvent('keydown', { key: 't', bubbles: true, cancelable: true }))
    await flushPromises()
    expect((w.get('[aria-label="选择日程日期"]').element as HTMLInputElement).value).toBe('2026-12-16')
    searchEl.blur()

    // 模态弹窗打开时不触发快捷键
    ui.openModal('task')
    await flushPromises()
    window.dispatchEvent(new KeyboardEvent('keydown', { key: ']', bubbles: true, cancelable: true }))
    await flushPromises()
    expect((w.get('[aria-label="选择日程日期"]').element as HTMLInputElement).value).toBe('2026-12-16')
    ui.closeModal()
    await flushPromises()

    // 卸载时移除监听
    const removeSpy = vi.spyOn(window, 'removeEventListener')
    w.unmount()
    expect(removeSpy).toHaveBeenCalledWith('keydown', expect.any(Function))
    removeSpy.mockRestore()
  })
})
