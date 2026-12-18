<script setup lang="ts">
import AgendaEditor from '@/components/calendar/AgendaEditor.vue'
import AgendaSources from '@/components/calendar/AgendaSources.vue'
import AgendaMiniMonth from '@/components/calendar/AgendaMiniMonth.vue'
import { useAgenda } from '@/composables/useAgenda'
import { agendaDays, atMinute, lunarLabel, moveAgenda, newAgenda, overlaps, type BusySlot } from '@/utils/agenda'
import { providers, type AgendaItem, type Mutation } from '@/api/agenda'
import { fetchWorkdayRhythm } from '@/api/workdayRhythm'
import type { WorkdayRhythmBlock } from '@/utils/workdayRhythm'
import { vDialogFocus } from '@/utils/dialogFocus'
import { nowIso } from '@/utils/time'
import CalendarTaskPlanner from '@/components/calendar/CalendarTaskPlanner.vue'
import CountdownsView from '@/views/CountdownsView.vue'
import WaoButton from '@/components/ui/WaoButton.vue'
import PaneResizeHandle from '@/components/ui/PaneResizeHandle.vue'
import { vScrollIndicator } from '@/utils/scrollbar'
import { scheduleAtTime, timeLanes, validateSchedule } from '@/utils/calendarPlanning'
import { isTaskFinished } from '@/utils/projectCompletion'
import { moveTaskSchedule, sameSchedule, scheduleSnapshot, taskCalendarEntries, type TaskSchedule } from '@/utils/taskSchedule'
import { useTaskViewMemory, useTaskScrollMemory } from '@/composables/taskViewMemory'
import { useOverlayDismiss } from '@/composables/overlayDismiss'
import { createVisibilityPoller } from '@/composables/visibilityPolling'
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useDataStore } from '@/stores/data'
import { useSessionStore } from '@/stores/session'
import { useUiStore } from '@/stores/ui'
import { fetchAlternateWorkWeek, saveAlternateWorkWeek } from '@/api/workSchedule'
import {
  fetchHolidaySettings,
  saveHolidayReminder,
  saveHolidaySettings,
  type HolidayDayType,
  type HolidayEvent,
  type HolidaySettings,
} from '@/api/holiday'
import {
  createFamilyImportantDate,
  convertCalendarDate,
  deleteFamilyImportantDate,
  updateFamilyImportantDate,
  type FamilyImportantDate,
  type FamilyImportantDateEvent,
  type SaveFamilyImportantDate,
} from '@/api/importantDates'
import { toast } from '@/composables/toast'
import { usePreferenceStore } from '@/stores/preferences'
import SettingsDialogShell from '@/components/ui/SettingsDialogShell.vue'
import AttendancePanel from '@/components/calendar/AttendancePanel.vue'
import WeatherPanel from '@/components/calendar/WeatherPanel.vue'
import { useWeatherStore } from '@/stores/weather'
import { useCalendarSources } from '@/stores/calendarSources'
import { calendarHolidayRange, calendarIso as iso, calendarMonthRange, calendarVisibleRange, type CalendarMode } from '@/utils/calendarRange'
import { weatherAdvice, weatherName, weatherTemperature } from '@/utils/weather'
import type { AttendanceDay } from '@/api/attendance'
import { attendanceCaption, attendanceStatus, leaveDescription } from '@/utils/attendancePresentation'
import {
  defaultAlternateWorkWeek,
  parseAlternateWorkWeek,
  workWeekForDate,
  type AlternateWorkWeekSchedule,
} from '@/utils/workSchedule'
// 配置面板打开才需要，不进日历页首屏包。

/** 日历格子里的一条事件（任务截止 / 里程碑 / 考勤）。 */
interface CalEvt {
  agenda?: AgendaItem
  source?: string
  date: string
  title: string
  color: string
  completed?: boolean
  time?: string
  endTime?: string
  taskId?: string
  deadline?: boolean
  holidayDayType?: HolidayDayType
  holiday?: HolidayEvent
  importantDate?: FamilyImportantDateEvent
  kind?: string
  sourceLabel?: string
  sortOrder?: number
  attendanceSummary?: boolean
  go?: () => void
}

const data = useDataStore()
const session = useSessionStore()
const ui = useUiStore()
const preferences = usePreferenceStore()
const router = useRouter()
const route = useRoute()
const weather = useWeatherStore()
const weatherPanel = ref<InstanceType<typeof WeatherPanel> | null>(null)
const attendancePanel = ref<InstanceType<typeof AttendancePanel> | null>(null)
const sources = useCalendarSources()

const calendarMemory = useTaskViewMemory('calendar', () => ({ date:data.today, view:'week', plannerOpen:false }))
const sidebarWidth = ref(242)
const now = new Date(`${data.today}T00:00:00`)
const calY = ref(now.getFullYear())
const calM = ref(now.getMonth())
const calD = ref(now.getDate())
watch([calY, calM], ([year, month]) => {
  calD.value = Math.min(calD.value, new Date(year, month + 1, 0).getDate())
})
const viewMode = computed<CalendarMode>({ get:()=>['year','month','week','day'].includes(calendarMemory.value.view) ? calendarMemory.value.view as CalendarMode : 'month', set:value=>{calendarMemory.value.view=value} })
watch(()=>calendarMemory.value.date, value=>{ const date=new Date(`${value}T00:00:00`);if(!Number.isFinite(date.getTime()) || iso(date)!==value)return;calY.value=date.getFullYear();calM.value=date.getMonth();calD.value=date.getDate() },{immediate:true})
watch([calY,calM,calD],()=>{calendarMemory.value.date=iso(new Date(calY.value,calM.value,calD.value))})
const attendanceMode = ref(localStorage.getItem(`wao-attendance-mode:${session.currentUser.id}`) === 'true')
const attendanceDays = computed(() => {
  if (!attendanceMode.value || calendarMemberId.value !== session.userId) return []
  const view = sources.attendance.get(attendanceRange.value)?.data
  return (view?.config.status === 'UNCONFIGURED' ? view.days.filter(day => day.manualOverride) : view?.days) ?? []
})
const attendanceByDate = computed(() => new Map(attendanceDays.value.map(day => [day.date, day])))
function expectedAttendanceWorkday(day: AttendanceDay) {
  const holiday = holidayEvents.value.find(event => event.date === day.date && event.category === 'CHINA' && event.dayType !== 'FESTIVAL')
  return holiday ? holiday.dayType === 'ADJUSTED_WORKDAY' : day.expectedWorkday
}
function dayAttendance(date: string) {
  const day = attendanceMode.value ? attendanceByDate.value.get(date) : undefined
  if (!day) return { status: '', caption: '', detail: '' }
  const status = attendanceStatus(day, data.today, expectedAttendanceWorkday(day))
  const caption = attendanceCaption(day, status) ||
    (day.clockInAt ? day.clockInAt.slice(11, 16) + ' 上班' : day.clockOutAt ? day.clockOutAt.slice(11, 16) + ' 下班' :
      day.manualOverride ? '模拟' : '')
  const detail = day.leaves?.length ? day.leaves.map(leaveDescription).join('\n')
    : status === 'missing' ? (!day.clockInAt && !day.clockOutAt ? '未打卡' : !day.clockInAt ? '缺上班卡' : '缺下班卡')
    : day.anomaly || caption
  return { status, caption, detail }
}
const selectedAttendanceDate = ref<string | null>(null)
/** 日程只看当前登录用户本人。 */
const calendarMemberId = computed(() => session.currentUser.id)
watch(() => sources.owner, () => {
  const memberId = session.userId
  attendanceMode.value = localStorage.getItem(`wao-attendance-mode:${memberId}`) === 'true'
}, { immediate: true })
watch(attendanceMode, (enabled) => {
  localStorage.setItem(`wao-attendance-mode:${session.currentUser.id}`, String(enabled))
  if (!enabled) { selectedAttendanceDate.value = null; showAttendance.value = false }
})

const DOWS = computed(() => preferences.weekStart === '周日' ? ['日', '一', '二', '三', '四', '五', '六'] : ['一', '二', '三', '四', '五', '六', '日'])

// ---------- 大小周：成员级持久化配置 + 确定性日历标识 ----------
const workSchedule = ref<AlternateWorkWeekSchedule>(defaultAlternateWorkWeek(data.today))
const workScheduleLoading = ref(true)
const workScheduleLoadError = ref('')
const showWorkScheduleConfig = ref(false)
const workScheduleSaving = ref(false)
const workScheduleSaveError = ref('')
const workScheduleDraft = reactive<AlternateWorkWeekSchedule>(defaultAlternateWorkWeek(data.today))
const workScheduleDraftKey = computed(() => `wao-work-week-draft:${session.currentUser.id || 'anonymous'}`)
const showWorkWeek = ref(localStorage.getItem(`wao-calendar-work-week-visible:${session.currentUser.id}`) !== 'false')
watch(showWorkWeek, (visible) => localStorage.setItem(`wao-calendar-work-week-visible:${session.currentUser.id}`, String(visible)))
watch(() => session.currentUser.id, (memberId) => {
  showWorkWeek.value = localStorage.getItem(`wao-calendar-work-week-visible:${memberId}`) !== 'false'
})

const thisWeekInfo = computed(() => workWeekForDate(data.today, workSchedule.value))
const workScheduleState = computed(() => {
  if (workScheduleLoadError.value) return { label: '我的大小周 · 读取失败', dot: '#D9634C' }
  if (workScheduleLoading.value && !thisWeekInfo.value) return { label: '', dot: '#9A9DA9' }
  if (!thisWeekInfo.value) return { label: '设置我的大小周', dot: '#9A9DA9' }
  return {
    label: `本周 · ${thisWeekInfo.value.label} · ${thisWeekInfo.value.restLabel}`,
    dot: thisWeekInfo.value.type === 'big' ? '#D9634C' : '#2C8A5B',
  }
})

async function loadWorkSchedule() {
  const owner = sources.owner
  if (!owner) return
  workScheduleLoading.value = true
  workScheduleLoadError.value = ''
  try {
    const saved = await fetchAlternateWorkWeek(data.today)
    if (owner !== sources.owner) return
    workSchedule.value = saved
    if (showWorkScheduleConfig.value && !localStorage.getItem(workScheduleDraftKey.value)) {
      copyWorkSchedule(workScheduleDraft, workSchedule.value)
    }
  } catch (error) {
    if (owner === sources.owner) workScheduleLoadError.value = error instanceof Error ? error.message : '读取大小周配置失败'
  } finally {
    if (owner === sources.owner) workScheduleLoading.value = false
  }
}

function copyWorkSchedule(target: AlternateWorkWeekSchedule, source: AlternateWorkWeekSchedule) {
  target.enabled = source.enabled
  target.anchorWeek = source.anchorWeek
  target.anchorType = source.anchorType
}

function openWorkScheduleConfig() {
  workScheduleSaveError.value = ''
  const savedDraft = localStorage.getItem(workScheduleDraftKey.value)
  const restored = savedDraft ? parseAlternateWorkWeek(savedDraft) : null
  copyWorkSchedule(workScheduleDraft, restored ?? workSchedule.value)
  showWorkScheduleConfig.value = true
}

async function closeWorkScheduleConfig() {
  if (workScheduleSaving.value) return
  if (JSON.stringify(workScheduleDraft) !== JSON.stringify(workSchedule.value)) { await submitWorkSchedule(); return }
  localStorage.removeItem(workScheduleDraftKey.value)
  showWorkScheduleConfig.value = false
}

watch(workScheduleDraft, (value) => {
  if (showWorkScheduleConfig.value) localStorage.setItem(workScheduleDraftKey.value, JSON.stringify(value))
}, { deep: true })

async function retryLoadWorkSchedule() {
  await loadWorkSchedule()
  if (!workScheduleLoadError.value) copyWorkSchedule(workScheduleDraft, workSchedule.value)
}

async function submitWorkSchedule() {
  workScheduleSaving.value = true
  workScheduleSaveError.value = ''
  try {
    const saved = await saveAlternateWorkWeek({ ...workScheduleDraft })
    workSchedule.value = saved
    copyWorkSchedule(workScheduleDraft, saved)
    localStorage.removeItem(workScheduleDraftKey.value)
    showWorkScheduleConfig.value = false
    const info = workWeekForDate(data.today, saved)
    toast(info ? `大小周已保存：本周是${info.label}（${info.restLabel}）` : '大小周已关闭', 'ri-calendar-check-line')
  } catch (error) {
    workScheduleSaveError.value = error instanceof Error ? error.message : '保存大小周配置失败'
  } finally {
    workScheduleSaving.value = false
  }
}

// ---------- 日历数据 ----------
const legacyDateManager = ref(route.query.dates === '1')
watch(() => route.query.dates, value => { if (value === '1') legacyDateManager.value = true })

function visibleRange() {
  return calendarVisibleRange(calY.value, calM.value, calD.value, viewMode.value, preferences.weekStart === '周日')
}
const visibleDates = computed(() => {
  const { from, to } = visibleRange()
  return { from: iso(from), to: iso(to) }
})
const attendanceRange = computed(() => calendarMonthRange(calY.value, calM.value))
const holidayRange = computed(() => calendarHolidayRange(visibleDates.value, attendanceRange.value))
const holiday = computed(() => sources.holidays.get(holidayRange.value))
const holidayEvents = computed(() => holiday.value?.data?.events ?? [])
const holidayState = computed(() => holiday.value?.data ? 'ready' : holiday.value?.error ? 'error' : 'loading')

const dateRecords = computed(() => sources.dateRecords.get(visibleDates.value))
const routineDateEvents = computed(() => dateRecords.value?.data ?? [])
const routineDateError = computed(() => dateRecords.value?.error || '')

const importantDates = computed(() => sources.importantDates.get(visibleDates.value))
const importantDateItems = computed(() => importantDates.value?.data?.items ?? [])
const importantDateEvents = computed(() => importantDates.value?.data?.events ?? [])
const importantDateLoadError = computed(() => importantDates.value?.error || '')
const importantDateState = computed(() => importantDates.value?.data ? 'ready' : importantDateLoadError.value ? 'error' : 'loading')
const importantDateChannelAvailable = computed(() => Boolean(importantDates.value?.data?.reminderChannelAvailable))
const importantDateChannelHint = computed(() => importantDates.value?.data?.reminderChannelHint || '')
const importantDateGroupChannelAvailable = computed(() => Boolean(importantDates.value?.data?.groupChannelAvailable))
const importantDateGroupChannelHint = computed(() => importantDates.value?.data?.groupChannelHint || 'WAO 提醒通道暂不可用')

const showReadings = computed(() => weather.loaded && weather.prefs.readingsVisible && calendarMemberId.value === session.userId)
const readings = computed(() => showReadings.value ? sources.readings.get(visibleDates.value) : undefined)
const calendarReadings = computed(() => readings.value?.data ?? [])
const readingsError = computed(() => readings.value?.error || '')

function loadRoutineDates() { return sources.dateRecords.read(visibleDates.value) }
function loadHolidays() { return sources.holidays.read(holidayRange.value) }
function loadImportantDates() { return sources.importantDates.read(visibleDates.value) }
function loadCalendarReadings() {
  if (showReadings.value) return sources.readings.read(visibleDates.value)
}

function toggleAttendanceMode() {
  if (calendarMemberId.value !== session.currentUser.id) {
    toast('考勤是私密数据，请先切回“我的日程”', 'ri-lock-line')
    return
  }
  attendanceMode.value = !attendanceMode.value
}

async function toggleWeatherVisibility(field: 'calendarVisible' | 'readingsVisible') {
  const saved = await weather.setCalendarVisibility(field, !weather.prefs[field])
  if (!saved) toast(weather.error || '天气设置尚未读取，请稍后重试', 'ri-error-warning-line')
}

const warmReadAge = 5_000
watch([() => holidayRange.value.from, () => holidayRange.value.to, () => sources.owner], () => {
  void sources.holidays.read(holidayRange.value, warmReadAge)
}, { immediate: true })
watch([() => visibleDates.value.from, () => visibleDates.value.to, () => sources.owner], () => {
  void sources.importantDates.read(visibleDates.value, warmReadAge)
  void sources.dateRecords.read(visibleDates.value, warmReadAge)
}, { immediate: true })
watch([() => visibleDates.value.from, () => visibleDates.value.to, showReadings, () => sources.owner], () => {
  if (showReadings.value) void sources.readings.read(visibleDates.value, warmReadAge)
}, { immediate: true })

const calendarPoller = createVisibilityPoller(() => Promise.all([
  sources.holidays.read(holidayRange.value, 60_000),
  sources.importantDates.read(visibleDates.value, 60_000),
  sources.dateRecords.read(visibleDates.value, 60_000),
  showReadings.value ? sources.readings.read(visibleDates.value, warmReadAge) : undefined,
  attendanceMode.value && calendarMemberId.value === session.userId
    ? sources.attendance.read(attendanceRange.value, warmReadAge) : undefined,
]), () => 60_000)

onMounted(() => {
  void loadWorkSchedule()
  void loadHolidaySettings()
  calendarPoller.start(false)
})
onBeforeUnmount(calendarPoller.stop)
watch(() => sources.owner, () => {
  selectedAttendanceDate.value = null
  legacyDateManager.value = false
  showHolidaySettings.value = false
  activeHoliday.value = null
  showImportantDates.value = false
  importantDateEditorOpen.value = false
  holidaySettings.value = null
  workSchedule.value = defaultAlternateWorkWeek(data.today)
  showWorkScheduleConfig.value = false
  void loadWorkSchedule()
  void loadHolidaySettings()
})

// ---------- 图例：固定来源 ----------
const legend = computed(() => {
  const items = [
    { label: '执行安排', color: '#6957E6' },
    { label: '任务截止', color: '#B9821F' },
    { label: '里程碑', color: '#B9821F' },
    { label: '中国节假日', color: '#D9634C' },
  ]
  if ((holidaySettings.value?.selectedInternationalCategories.length ?? 0) > 0
      || holidayEvents.value.some((event) => event.category === 'INTERNATIONAL')) {
    items.push({ label: '国际节日', color: '#8A5BD9' })
  }
  if (holidayEvents.value.some((event) => event.dayType === 'ADJUSTED_WORKDAY')) {
    items.push({ label: '调休上班', color: '#79808F' })
  }
  if (importantDateItems.value.length || importantDateEvents.value.length) {
    items.push({ label: '提醒事项', color: '#D0527F' })
  }
  if (attendanceMode.value) items.push({ label: '我的考勤', color: '#2C8A5B' })
  return items
})

// ---------- 事件合并、已完成显隐与搜索 ----------
const showCompletedTasks = ref(true)
const planner = ref<InstanceType<typeof CalendarTaskPlanner>>()
const plannerOpen = computed({get:()=>calendarMemory.value.plannerOpen,set:value=>{calendarMemory.value.plannerOpen=value}})
const plannerIdentity = computed(() => [session.account?.accountId ?? '',session.userId,calendarMemberId.value].join(':'))
const planningTasks = computed(() => data.tasks.filter(task => task.owner === calendarMemberId.value && task.status !== '已放弃' && task.workItemType !== 'note' && !isTaskFinished(task)))
async function editCalendarTask(id: string) { sidebarOpen.value=true; plannerOpen.value = true; await nextTick(); await planner.value?.editTask(id) }

const agendaOwner = computed(() => calendarMemberId.value === session.userId ? session.readOwner || '' : '')
const { items: personal, editing, preview, manageFeeds, meetings, error: agendaError, loading: agendaLoading, feedsLoading,
  feedback, saving, incomplete, unavailable, feeds, feedErrors, refresh, refreshFeeds, updateFeed, mutate, undo, rollback } = useAgenda(agendaOwner, visibleDates)
const nowClock = ref(nowIso())
const sidebarOpen = ref(window.innerWidth > 960)
function closeNarrowSidebar() {
  if ((calendarRoot.value?.clientWidth || window.innerWidth) <= 960) sidebarOpen.value = false
}
function openAttendance() {
  if (!attendanceMode.value) toggleAttendanceMode()
  if (!attendanceMode.value) return
  closeNarrowSidebar()
  showAttendance.value = true
}
const displaySources = computed(() => ({
  ...(agendaOwner.value ? { personal: '我的日程' } : {}),
  ...(agendaOwner.value && !unavailable.value && Object.keys(feeds.value).length ? { external: '外部日程' } : {}),
  tasks: '待办执行',
  deadline: '任务截止',
  dates: '节日与日期',
  other: '其他信息',
}))
const sourceDotClass: Record<string, string> = {
  personal: 'dot-personal',
  external: 'dot-external',
  tasks: 'dot-tasks',
  deadline: 'dot-deadline',
  dates: 'dot-dates',
  other: 'dot-other',
}
const hiddenSources = useTaskViewMemory('agenda-sources', () => ({ hidden:[] as string[] }))
function toggleSource(key:string) {
  const shown = hiddenSources.value.hidden
  hiddenSources.value.hidden = shown.includes(key) ? shown.filter(s => s !== key) : [...shown,key]
}
const showRhythm = ref(false)
const rhythmBlocks = ref<WorkdayRhythmBlock[]>([])
const rhythmError = ref('')
let rhythmEpoch = 0
watch([agendaOwner, showRhythm, unavailable], async ([owner,show]) => {
  const key=++rhythmEpoch
  rhythmBlocks.value=[]
  rhythmError.value=''
  if (!owner || !show || unavailable.value) return
  try {
    const config=await fetchWorkdayRhythm()
    if (key===rhythmEpoch) rhythmBlocks.value=config.blocks
  } catch { if (key===rhythmEpoch) rhythmError.value='今日节奏读取失败，请重新勾选' }
})
function rhythmStyle(block:WorkdayRhythmBlock) {
  const top=minutes(block.start), end=minutes(block.end)
  return {top:top+'px',height:((end<=top ? 1440 : end)-top)+'px'}
}
function useBlock(day:string,block:WorkdayRhythmBlock) {
  const start=minutes(block.start), end=minutes(block.end)
  const item=newAgenda(day,start,end<=start ? end+1440 : end)
  item.entry.title=block.title
  editing.value=item
}
const allEvents = computed<CalEvt[]>(() => {
  const evs: CalEvt[] = []
  if (weather.prefs.calendarVisible) weather.days.forEach(day => {
    const event: CalEvt = { date: day.date, title: `${weatherName(day.code)} · ${weatherTemperature(day)}`, color: '#348498', kind: '天气', sourceLabel: `${weather.prefs.location?.name} · Open-Meteo 预报（北京时间）${weatherAdvice(day) ? ` · 出行提醒：${weatherAdvice(day)}` : ''}` }
    event.go = () => { searchPreview.value = event }; evs.push(event)
  })
  if (weather.prefs.readingsVisible && calendarMemberId.value === session.currentUser.id) calendarReadings.value.forEach(reading => {
    const event: CalEvt = { date: reading.date, title: `卦 · ${reading.primary.name}`, color: '#8A5BD9', kind: '每日卦象', sourceLabel: `我的已保存卦象 · 第 ${reading.primary.number} 卦${reading.relating ? ` · 之卦：${reading.relating.name}` : ''}` }
    event.go = () => { searchPreview.value = event }; evs.push(event)
  })
  const horizon = visibleRange()
  data.tasks
    .filter((t) => t.status!=='已放弃' && t.workItemType!=='note' && t.owner === calendarMemberId.value && (t.due || t.start || t.startAt)
      && (showCompletedTasks.value || !isTaskFinished(t)))
    .forEach((t) => taskCalendarEntries(t, iso(horizon.from), iso(horizon.to)).forEach(entry => evs.push({
      ...entry,
      title: `${entry.label} · ${t.title}` + (t.status === '已完成' && !isTaskFinished(t) ? ' · 仍有 ' + t.subs.filter(sub => !sub.done).length + ' 项子项未收尾' : ''),
      color: entry.deadline ? '#B9821F' : '#6957E6',
      completed: isTaskFinished(t),
      taskId: t.id,
      kind: '任务',
      sourceLabel: data.projectById(t.project)?.name ?? '个人事项',
      go: () => ui.openTask(t.id),
    })))
  data.projects.forEach((p) => {
    p.msDates.forEach((d, i) => {
      const name = p.milestones[i]?.name
      if (d && name) evs.push({ date: d, title: `里程碑 · ${name}`, color: '#B9821F', kind: '里程碑', sourceLabel: p.name, go: () => router.push(`/projects/${p.id}`) })
    })
  })
  holidayEvents.value.forEach((holiday) => {
    evs.push({
      date: holiday.date,
      title: holiday.name,
      color: holiday.dayType === 'ADJUSTED_WORKDAY'
        ? '#79808F'
        : holiday.category === 'CHINA' ? '#D9634C' : '#8A5BD9',
      holidayDayType: holiday.dayType,
      holiday,
      kind: holiday.name.startsWith('节气 · ') ? '二十四节气' : '节假日',
      sourceLabel: holiday.sourceName,
      go: () => openHolidayDetail(holiday),
    })
  })
  if (calendarMemberId.value === session.currentUser.id) routineDateEvents.value.forEach((item) => {
    evs.push({ date: item.date, title: `${item.emoji} ${item.name}`, color: '#D0527F', kind: '重要日期', go: () => { legacyDateManager.value = true } })
  })
  importantDateEvents.value.forEach((importantDate) => {
    evs.push({
      date: importantDate.date,
      title: importantDate.name,
      color: '#D0527F',
      time: importantDate.reminderEnabled && importantDate.reminderDaysBefore === 0
        ? importantDate.reminderTime ?? undefined : undefined,
      importantDate,
      kind: '提醒事项',
      sourceLabel: importantDate.calendarType === 'LUNAR' ? importantDate.lunarDateLabel : importantDate.solarDateLabel,
      go: () => openImportantDateEvent(importantDate),
    })
  })
  if (attendanceMode.value) attendanceDays.value.filter((day) => (day.expectedWorkday && day.date <= data.today) || day.clockInAt || day.clockOutAt || day.dayType === 'LEAVE' || day.manualOverride).forEach((day) => {
    const clockIn = day.clockInAt?.slice(11, 16)
    const clockOut = day.clockOutAt?.slice(11, 16)
    const sourceLabel = day.manualOverride ? '手工模拟' : 'Moka'
    const manualLabel = day.manualOverride ? ' · 模拟' : ''
    const openDay = () => { selectedAttendanceDate.value = day.date }
    const pushAttendance = (title: string, sortOrder: number, color: string, time?: string, attendanceSummary = false) => evs.push({
      date: day.date, title, color, time, sortOrder, attendanceSummary,
      kind: '考勤',
      sourceLabel,
      go: openDay,
    })
    if (day.dayType === 'LEAVE') {
      pushAttendance(`${attendanceCaption(day, 'leave')} · 不计日均`, 0, '#B9821F', undefined, true)
      if (clockIn) pushAttendance(`上班打卡${manualLabel}`, 1, '#2C8A5B', clockIn)
      if (clockOut) pushAttendance(`下班打卡${manualLabel}`, 2, '#2C8A5B', clockOut)
      return
    }
    if (day.dayType === 'REST' && !clockIn && !clockOut) {
      pushAttendance(`休息日${manualLabel}`, 0, '#79808F')
      return
    }
    const missing = attendanceStatus(day, data.today, expectedAttendanceWorkday(day)) === 'missing'
    if (clockIn || missing) pushAttendance(`${clockIn ? '上班打卡' : '上班 · 缺卡'}${clockIn && day.anomaly ? ` · ${day.anomaly}` : ''}${manualLabel}`, 0, clockIn ? (day.anomaly ? '#D9634C' : '#2C8A5B') : '#D9634C', clockIn)
    if (clockOut || missing) pushAttendance(`${clockOut ? '下班打卡' : '下班 · 缺卡'}${manualLabel}`, 1, clockOut ? '#2C8A5B' : '#D9634C', clockOut)
    if (day.workHours !== null) pushAttendance(`当日工时 · ${day.workHours.toFixed(2)} h${manualLabel}`, 2, '#4358D6', undefined, true)
  })
  for (const item of personal.value) {
    for (const part of agendaDays(item.entry,visibleDates.value)) {
      evs.push({...part, title:item.entry.title, color:'var(--wao-primary)', kind:'日程', source:'personal',
        sourceLabel:'我的日程', agenda:item, go:()=>{ editing.value=item }})
    }
  }
  for (const e of meetings.value) {
    for (const part of agendaDays(e,visibleDates.value)) {
      evs.push({...part, title:e.title, color:'var(--wao-success)', kind:'外部日程', source:'external',
        sourceLabel:e.providers.map(p=>providers[p]).join(' · '), go:()=>{preview.value=e}})
    }
  }
  return evs
})
const events = computed(()=>allEvents.value.filter(e=>{
  if (e.kind === '考勤') return true
  const source=e.source || (e.taskId ? e.deadline?'deadline':'tasks' : e.holiday || e.importantDate || e.kind==='重要日期' ? 'dates':'other')
  return !hiddenSources.value.hidden.includes(source)
}))
const markedDays = computed(()=>new Set(events.value.filter(e=>e.taskId || e.source).map(e=>e.date)))
const occupied = computed<BusySlot[]>(()=>{
  const slots:BusySlot[]=[]
  for(const i of personal.value) if(!i.entry.allDay) slots.push({...i.entry,id:i.id+':'+i.part+':'+i.occurrence})
  for(const e of meetings.value) if(e.busy==='BUSY') slots.push(e)
  for(const t of data.tasks) if(t.owner===calendarMemberId.value && t.status!=='已放弃' && t.workItemType!=='note' && t.startAt && t.endAt)
    slots.push({start:t.startAt,end:t.endAt,title:t.title,id:t.id})
  return slots
})
function sourceWarning(start: string, end: string) {
  return incomplete.value || agendaLoading.value || feedsLoading.value ||
    data.taskLoadState === 'error' || data.taskLoadState === 'loading' ||
    start.slice(0, 10) < visibleDates.value.from || end.slice(0, 16) > atMinute(visibleDates.value.to, 1440) ||
    overlaps(meetings.value.filter(e => e.busy === 'UNKNOWN'), start, end).length > 0
}

const calendarSearch = ref('')
const searchPreview = ref<CalEvt | null>(null)
const searchResults = computed(() => {
  const keyword = calendarSearch.value.trim().toLocaleLowerCase()
  if (!keyword) return []
  return events.value.filter((event) => [event.title, event.kind, event.sourceLabel, event.date]
    .some((value) => value?.toLocaleLowerCase().includes(keyword))).slice(0, 30)
})

async function selectSearchResult(event: CalEvt) {
  const item = event.importantDate && importantDateItems.value.find(value => value.id === event.importantDate?.importantDateId)
  const date = new Date(`${event.date}T00:00:00`)
  calY.value = date.getFullYear()
  calM.value = date.getMonth()
  calD.value = date.getDate()
  viewMode.value = 'day'
  calendarSearch.value = ''
  closeNarrowSidebar()
  await nextTick()
  if (item) {
    showImportantDates.value = true
    editImportantDate(item)
  } else if (event.go) event.go()
  else searchPreview.value = event
}

const month = computed(() => {
  const y = calY.value
  const m = calM.value
  const first = new Date(y, m, 1)
  const off = preferences.weekStart === '周日' ? first.getDay() : (first.getDay() + 6) % 7
  const dim = new Date(y, m + 1, 0).getDate()
  const prevDim = new Date(y, m, 0).getDate()
  const byDate: Record<string, CalEvt[]> = {}
  events.value.filter(event => !event.attendanceSummary && (event.kind !== '考勤' || showAttendance.value)).forEach((e) => (byDate[e.date] = byDate[e.date] || []).push(e))
  for (const k of Object.keys(byDate)) {
    byDate[k]!.sort((a, b) => {
      const attendancePriority = Number(a.kind !== '考勤') - Number(b.kind !== '考勤')
      const attendanceOrder = (a.sortOrder ?? 99) - (b.sortOrder ?? 99)
      const holidayPriority = Number(!a.holidayDayType) - Number(!b.holidayDayType)
      return (a.time ?? '99').localeCompare(b.time ?? '99') || attendancePriority || attendanceOrder || holidayPriority
    })
  }
  const total = Math.ceil((off + dim) / 7) * 7
  const cells: {
    iso: string; label: string; isToday: boolean; items: CalEvt[]; more: string
    dayMark: '' | '休' | '班'
    numBg: string; numColor: string; bg: string
    workWeek: ReturnType<typeof workWeekForDate>
  }[] = []
  for (let i = 0; i < total; i++) {
    const dnum = i - off + 1
    const d = new Date(y, m, dnum)
    const dayIso = iso(d)
    let label: number
    let inM: boolean
    if (dnum < 1) {
      label = prevDim + dnum
      inM = false
    } else if (dnum > dim) {
      label = dnum - dim
      inM = false
    } else {
      label = dnum
      inM = true
    }
    const all = byDate[dayIso] || []
    const isToday = dayIso === data.today
    const limit = monthLimit.value
    cells.push({
      iso: dayIso,
      label: String(label),
      isToday,
      items: all.length>limit ? all.slice(0,limit-1) : all,
      more: all.length>limit ? '还有 '+(all.length-limit+1)+' 项' : '',
      dayMark: all.some((event) => event.holidayDayType === 'ADJUSTED_WORKDAY')
        ? '班'
        : all.some((event) => event.holidayDayType === 'DAY_OFF') ? '休' : '',
      numBg: isToday ? 'var(--wao-primary)' : 'transparent',
      numColor: isToday ? 'var(--wao-on-primary)' : inM ? 'var(--wao-text)' : 'var(--wao-text-weak)',
      bg: inM ? 'var(--wao-bg-card)' : 'var(--wao-bg-sub)',
      workWeek: showWorkWeek.value && d.getDay() === 0 ? workWeekForDate(dayIso, workSchedule.value) : null,
    })
  }
  const weeks: (typeof cells)[] = []
  for (let i = 0; i < cells.length; i += 7) weeks.push(cells.slice(i, i + 7))
  return { title: `${y} 年 ${m + 1} 月`, weeks }
})

/** 根据实际可用高度预留「还有 N 项」入口。 */
const monthLimit=ref(4)
let monthObserver:ResizeObserver|undefined
let nowTimer:ReturnType<typeof setInterval>
onMounted(()=>{
  closeNarrowSidebar()
  nowTimer=setInterval(()=>{nowClock.value=nowIso()},30000)
  if(typeof ResizeObserver==='undefined') return
  monthObserver=new ResizeObserver(([entry])=>{
    if(entry && viewMode.value==='month') monthLimit.value=Math.max(2,Math.floor(((entry.contentRect.height-36)/month.value.weeks.length-42)/22))
  })
  const card=calendarRoot.value?.querySelector('.cal-card')
  if(card)monthObserver.observe(card)
})
onBeforeUnmount(()=>{monthObserver?.disconnect();clearInterval(nowTimer)})
function openDay(day:string){ selectedDate.value=day;viewMode.value='day' }
function pastEvent(event:CalEvt) {
  if(event.taskId && !event.completed && event.deadline)return false
  return event.date<nowClock.value.slice(0,10) || (event.date===nowClock.value.slice(0,10) && !!event.endTime && event.endTime<=nowClock.value.slice(11,16))
}
function shift(d: number) {
  if (viewMode.value === 'year') {
    calY.value += d
    calD.value = Math.min(calD.value, new Date(calY.value, calM.value + 1, 0).getDate())
    return
  }
  if (viewMode.value === 'day') {
    const date = new Date(calY.value, calM.value, calD.value + d)
    calY.value = date.getFullYear(); calM.value = date.getMonth(); calD.value = date.getDate()
    return
  }
  if (viewMode.value === 'week') {
    const date = new Date(calY.value, calM.value, calD.value + d * 7)
    calY.value = date.getFullYear(); calM.value = date.getMonth(); calD.value = date.getDate()
    return
  }
  let m = calM.value + d
  let y = calY.value
  if (m < 0) {
    m = 11
    y--
  }
  if (m > 11) {
    m = 0
    y++
  }
  calM.value = m
  calY.value = y
}
function goToday() {
  const d = new Date(`${data.today}T00:00:00`)
  calY.value = d.getFullYear()
  calM.value = d.getMonth()
  calD.value = d.getDate()
}

const weekDays = computed(() => {
  const pivot = new Date(calY.value, calM.value, calD.value)
  const offset = preferences.weekStart === '周日' ? pivot.getDay() : (pivot.getDay() + 6) % 7
  const start = new Date(pivot); start.setDate(pivot.getDate() - offset)
  return Array.from({ length: 7 }, (_, i) => {
    const date = new Date(start); date.setDate(start.getDate() + i)
    const day = iso(date)
    return {
      iso: day,
      dayNum: date.getDate(),
      label: `${date.getMonth() + 1}月${date.getDate()}日`,
      isToday: day === data.today,
      items: events.value.filter((event) => event.date === day),
      workWeek: showWorkWeek.value && date.getDay() === 0 ? workWeekForDate(day, workSchedule.value) : null,
    }
  })
})
const dayView = computed(() => {
  const date = new Date(calY.value, calM.value, calD.value)
  const day = iso(date)
  return [{
    iso: day,
    dayNum: date.getDate(),
    label: `${date.getMonth() + 1}月${date.getDate()}日`,
    isToday: day === data.today,
    items: events.value.filter((event) => event.date === day),
    workWeek: showWorkWeek.value ? workWeekForDate(day, workSchedule.value) : null,
  }]
})
const rangeTitle = computed(() => {
  if (viewMode.value === 'year') return `${calY.value}年`
  if (viewMode.value === 'month') return `${calY.value}年${calM.value + 1}月`
  if (viewMode.value === 'day') return `${calY.value}年${calM.value + 1}月${calD.value}日`
  const first = weekDays.value[0]
  const last = weekDays.value[6]
  if (!first || !last) return `${calY.value}年${calM.value + 1}月`
  const [y1, m1, d1] = first.iso.split('-').map(Number)
  const [, m2, d2] = last.iso.split('-').map(Number)
  return m1 === m2 ? `${y1}年${m1}月${d1}日 - ${d2}日` : `${y1}年${m1}月${d1}日 - ${m2}月${d2}日`
})
function formatMinuteClock(total: number): string {
  const clamped = Math.max(0, Math.min(1440, total))
  return `${String(Math.floor(clamped / 60)).padStart(2, '0')}:${String(clamped % 60).padStart(2, '0')}`
}
const timelineDays = computed(() => viewMode.value === 'day' ? dayView.value : weekDays.value)
const timelineLaneMap = computed(() => new Map(timelineDays.value.flatMap(day => [...timeLanes(day.items.filter(e=>!!e.endTime))])))
const hours = Array.from({ length: 24 }, (_, hour) => hour)
function minutes(value?: string) {
  if (!value) return 0
  const [hour, minute] = value.split(':').map(Number)
  return (hour || 0) * 60 + (minute || 0)
}
function eventStyle(event: CalEvt) {
  const start = minutes(event.time)
  const end = event.endTime ? minutes(event.endTime) : start + 45
  const lane = timelineLaneMap.value.get(event) ?? { lane: 0, count: 1 }
  return {
    left: `calc(${lane.lane / lane.count * 100}% + 3px)`,
    width: `calc(${100 / lane.count}% - 6px)`,
    right: 'auto',
    top: `${start}px`,
    height: `${Math.max(24, end - start)}px`,
    borderColor: event.color,
    background: `color-mix(in srgb, ${event.color} 12%, var(--wao-bg-card))`,
  }
}
const selecting = ref<{ day:string; from:number; to:number } | null>(null)
function slotMinute(event:MouseEvent,hour:number) {
  const rect=(event.currentTarget as HTMLElement).getBoundingClientRect()
  const offset=rect.height ? Math.max(0,Math.min(59,(event.clientY-rect.top)*60/rect.height)) : 0
  return hour*60+Math.floor(offset/15)*15
}
function startTimeSelection(day:string,hour:number,event:MouseEvent) {
  if (dragTaskId.value || event.button!==0) return
  const minute=slotMinute(event,hour)
  selecting.value={day,from:minute,to:minute}
}
function extendTimeSelection(day:string,hour:number,event:MouseEvent) {
  if (selecting.value?.day===day) selecting.value.to=slotMinute(event,hour)
}
function selectedSlot(day:string) {
  const s=selecting.value
  if(!s || s.day!==day)return
  const from=Math.min(s.from,s.to),to=s.from===s.to ? from+60 : Math.max(s.from,s.to)
  return {from,to}
}
function selectionStyle(day:string) {
  const slot=selectedSlot(day)
  return slot ? {top:slot.from+'px',height:(slot.to-slot.from)+'px'} : null
}
function createAt(day:string, from=540,to=from+60) {
  if(agendaOwner.value) editing.value=newAgenda(day,from,to)
  else openCreateChoice(day,atMinute(day,from),atMinute(day,to))
}
function finishTimeSelection(){
  const day=selecting.value?.day, slot=day && selectedSlot(day)
  selecting.value=null
  if(day && slot)createAt(day,slot.from,slot.to)
}
function cancelSelection(){selecting.value=null}
onMounted(()=>window.addEventListener('mouseup',cancelSelection))
onBeforeUnmount(()=>window.removeEventListener('mouseup',cancelSelection))
const yearMonths = computed(() => Array.from({ length: 12 }, (_, index) => {
  const prefix = `${calY.value}-${String(index + 1).padStart(2, '0')}`
  return { index, title: `${index + 1} 月`, count: events.value.filter((event) => event.date.startsWith(prefix)).length }
}))
function selectMonth() { viewMode.value = 'month' }

// ---------- 国际节日范围与节日详情提醒 ----------
const holidaySettings = ref<HolidaySettings | null>(null)
const holidaySettingsLoading = ref(false)
const holidaySettingsLoadError = ref('')
const showHolidaySettings = ref(false)
const holidaySettingsSaving = ref(false)
const holidaySettingsSaveError = ref('')
const holidayCategoryDraft = ref<string[]>([])
const holidaySettingsDraftKey = computed(() => `wao-holiday-settings-draft:${session.currentUser.id || 'anonymous'}`)
const missingHolidayYears = computed(() => holiday.value?.data?.years.filter(year => !year.officialScheduleAvailable) ?? [])

async function loadHolidaySettings() {
  const owner = sources.owner
  if (!owner) return
  holidaySettingsLoading.value = true
  holidaySettingsLoadError.value = ''
  try {
    const settings = await fetchHolidaySettings()
    if (owner === sources.owner) holidaySettings.value = settings
  } catch (error) {
    if (owner === sources.owner) holidaySettingsLoadError.value = error instanceof Error ? error.message : '读取节日设置失败'
  } finally {
    if (owner === sources.owner) holidaySettingsLoading.value = false
  }
}

function openHolidaySettings() {
  holidaySettingsSaveError.value = ''
  const stored = localStorage.getItem(holidaySettingsDraftKey.value)
  try {
    const parsed = stored ? JSON.parse(stored) : null
    holidayCategoryDraft.value = Array.isArray(parsed)
      ? parsed.filter((item): item is string => typeof item === 'string')
      : [...(holidaySettings.value?.selectedInternationalCategories ?? [])]
  } catch {
    holidayCategoryDraft.value = [...(holidaySettings.value?.selectedInternationalCategories ?? [])]
  }
  showHolidaySettings.value = true
}

async function closeHolidaySettings() {
  if (holidaySettingsSaving.value) return
  if (JSON.stringify([...holidayCategoryDraft.value].sort()) !== JSON.stringify([...(holidaySettings.value?.selectedInternationalCategories ?? [])].sort())) { await submitHolidaySettings(); return }
  localStorage.removeItem(holidaySettingsDraftKey.value)
  showHolidaySettings.value = false
}

watch(holidayCategoryDraft, (value) => {
  if (showHolidaySettings.value) localStorage.setItem(holidaySettingsDraftKey.value, JSON.stringify(value))
}, { deep: true })

async function submitHolidaySettings() {
  holidaySettingsSaving.value = true
  holidaySettingsSaveError.value = ''
  try {
    const owner = sources.owner
    const saved = await saveHolidaySettings(holidayCategoryDraft.value)
    if (!owner || owner !== sources.owner) return
    holidaySettings.value = saved
    localStorage.removeItem(holidaySettingsDraftKey.value)
    showHolidaySettings.value = false
    sources.holidays.invalidate(holidayRange.value)
    await loadHolidays()
    toast(holidayCategoryDraft.value.length
      ? `已订阅 ${holidayCategoryDraft.value.length} 类国际节日`
      : '已关闭国际节日，只保留中国节假日', 'ri-calendar-check-line')
  } catch (error) {
    holidaySettingsSaveError.value = error instanceof Error ? error.message : '保存节日设置失败'
  } finally {
    holidaySettingsSaving.value = false
  }
}

const activeHoliday = ref<HolidayEvent | null>(null)
const holidayReminderEnabled = ref(false)
const holidayReminderTime = ref('09:00')
const holidayReminderSaving = ref(false)
const holidayReminderSaveError = ref('')
const holidayReminderDraftKey = computed(() => activeHoliday.value
  ? `wao-holiday-reminder-draft:${session.currentUser.id || 'anonymous'}:${activeHoliday.value.code}`
  : '')

function openHolidayDetail(holiday: HolidayEvent) {
  activeHoliday.value = holiday
  holidayReminderSaveError.value = ''
  const key = `wao-holiday-reminder-draft:${session.currentUser.id || 'anonymous'}:${holiday.code}`
  try {
    const parsed = JSON.parse(localStorage.getItem(key) || 'null') as { enabled?: unknown; time?: unknown } | null
    holidayReminderEnabled.value = typeof parsed?.enabled === 'boolean' ? parsed.enabled : holiday.reminderEnabled
    holidayReminderTime.value = typeof parsed?.time === 'string' ? parsed.time : holiday.reminderTime ?? '09:00'
  } catch {
    holidayReminderEnabled.value = holiday.reminderEnabled
    holidayReminderTime.value = holiday.reminderTime ?? '09:00'
  }
}

async function closeHolidayDetail() {
  if (holidayReminderSaving.value) return
  if (activeHoliday.value && (holidayReminderEnabled.value !== activeHoliday.value.reminderEnabled
    || holidayReminderTime.value !== (activeHoliday.value.reminderTime || '09:00'))) { await submitHolidayReminder(); return }
  if (holidayReminderDraftKey.value) localStorage.removeItem(holidayReminderDraftKey.value)
  activeHoliday.value = null
}

watch([holidayReminderEnabled, holidayReminderTime], ([enabled, time]) => {
  if (activeHoliday.value && holidayReminderDraftKey.value) {
    localStorage.setItem(holidayReminderDraftKey.value, JSON.stringify({ enabled, time }))
  }
})

async function submitHolidayReminder() {
  const holiday = activeHoliday.value
  if (!holiday) return
  if (holidayReminderEnabled.value && !holidayReminderTime.value) {
    holidayReminderSaveError.value = '开启提醒后请选择提醒时间'
    return
  }
  holidayReminderSaving.value = true
  holidayReminderSaveError.value = ''
  try {
    const owner = sources.owner
    const draftKey = holidayReminderDraftKey.value
    const saved = await saveHolidayReminder(holiday.code, {
      enabled: holidayReminderEnabled.value,
      reminderTime: holidayReminderEnabled.value ? holidayReminderTime.value : null,
    })
    if (!owner || owner !== sources.owner) return
    localStorage.removeItem(draftKey)
    const range = holidayRange.value
    sources.holidays.invalidate(range)
    sources.holidays.update(range, value => ({
      ...value,
      events: value.events.map(event => event.code === holiday.code
        ? { ...event, reminderEnabled: saved.enabled, reminderTime: saved.reminderTime }
        : event),
    }))
    activeHoliday.value = null
    toast(saved.enabled ? `${holiday.name}提醒已设为 ${saved.reminderTime}` : `${holiday.name}提醒已关闭`,
      saved.enabled ? 'ri-notification-3-line' : 'ri-notification-off-line')
  } catch (error) {
    holidayReminderSaveError.value = error instanceof Error ? error.message : '保存提醒失败'
  } finally {
    holidayReminderSaving.value = false
  }
}

// ---------- 家庭重要日：成员级维护、年度日历事件与飞书提醒 ----------
const showImportantDates = ref(false)
const importantDateEditorOpen = ref(false)
const editingImportantDateId = ref<string | null>(null)
const importantDateSaving = ref(false)
const importantDateSaveError = ref('')
const importantDateDeletingId = ref<string | null>(null)
const importantDateDraft = reactive<SaveFamilyImportantDate>({
  eventKind: 'IMPORTANT', birthdaySubject: 'OTHER', homeReminderEnabled: true,
  name: '',
  eventDate: data.today,
  note: null,
  reminderEnabled: false,
  reminderDaysBefore: 0,
  reminderTime: '09:00',
  calendarType: 'SOLAR',
  lunarMonth: null,
  lunarDay: null,
  lunarLeapMonth: false,
  notificationType: 'DIRECT',
  chatId: null,
  chatName: null,
})
const lunarYear = ref(new Date(`${data.today}T00:00:00`).getFullYear())
const dateConversionLabel = ref('')
const dateConversionState = ref<'idle' | 'loading' | 'ready' | 'error'>('idle')
const dateConversionError = ref('')
let dateConversionSequence = 0
const importantDateDraftKey = computed(() =>
  `wao-family-important-date-draft:${session.currentUser.id || 'anonymous'}:${editingImportantDateId.value || 'new'}`)

function copyImportantDateDraft(value?: FamilyImportantDate) {
  importantDateDraft.eventKind = value?.eventKind ?? 'IMPORTANT'
  importantDateDraft.birthdaySubject = value?.birthdaySubject ?? 'OTHER'
  importantDateDraft.homeReminderEnabled = value?.homeReminderEnabled ?? true
  importantDateDraft.name = value?.name ?? ''
  importantDateDraft.eventDate = value?.eventDate ?? data.today
  importantDateDraft.note = value?.note ?? null
  importantDateDraft.reminderEnabled = value?.reminderEnabled ?? false
  importantDateDraft.reminderDaysBefore = value?.reminderDaysBefore ?? 0
  importantDateDraft.reminderTime = value?.reminderTime ?? '09:00'
  importantDateDraft.calendarType = value?.calendarType ?? 'SOLAR'
  importantDateDraft.lunarMonth = value?.lunarMonth ?? null
  importantDateDraft.lunarDay = value?.lunarDay ?? null
  importantDateDraft.lunarLeapMonth = value?.lunarLeapMonth ?? false
  importantDateDraft.notificationType = value?.notificationType ?? 'GROUP'
  importantDateDraft.chatId = value?.chatId ?? null
  importantDateDraft.chatName = value?.chatName ?? null
  lunarYear.value = new Date(`${value?.eventDate ?? data.today}T00:00:00`).getFullYear()
}

function restoreImportantDateDraft(value?: FamilyImportantDate) {
  copyImportantDateDraft(value)
  try {
    const parsed = JSON.parse(localStorage.getItem(importantDateDraftKey.value) || 'null') as (Partial<SaveFamilyImportantDate> & { lunarYear?: number }) | null
    if (!parsed) return
    if (['IMPORTANT','BIRTHDAY','ANNIVERSARY'].includes(parsed.eventKind ?? '')) importantDateDraft.eventKind = parsed.eventKind
    if (['SELF','FAMILY','OTHER'].includes(parsed.birthdaySubject ?? '')) importantDateDraft.birthdaySubject = parsed.birthdaySubject
    if (typeof parsed.homeReminderEnabled === 'boolean') importantDateDraft.homeReminderEnabled = parsed.homeReminderEnabled
    if (typeof parsed.name === 'string') importantDateDraft.name = parsed.name
    if (typeof parsed.eventDate === 'string') importantDateDraft.eventDate = parsed.eventDate
    if (typeof parsed.note === 'string' || parsed.note === null) importantDateDraft.note = parsed.note
    if (typeof parsed.reminderEnabled === 'boolean') importantDateDraft.reminderEnabled = parsed.reminderEnabled
    if (typeof parsed.reminderDaysBefore === 'number') importantDateDraft.reminderDaysBefore = parsed.reminderDaysBefore
    if (typeof parsed.reminderTime === 'string') importantDateDraft.reminderTime = parsed.reminderTime
    if (parsed.calendarType === 'SOLAR' || parsed.calendarType === 'LUNAR') importantDateDraft.calendarType = parsed.calendarType
    if (typeof parsed.lunarMonth === 'number') importantDateDraft.lunarMonth = parsed.lunarMonth
    if (typeof parsed.lunarDay === 'number') importantDateDraft.lunarDay = parsed.lunarDay
    if (typeof parsed.lunarLeapMonth === 'boolean') importantDateDraft.lunarLeapMonth = parsed.lunarLeapMonth
    if (parsed.notificationType === 'DIRECT' || parsed.notificationType === 'GROUP') importantDateDraft.notificationType = parsed.notificationType
    if (typeof parsed.chatId === 'string' || parsed.chatId === null) importantDateDraft.chatId = parsed.chatId
    if (typeof parsed.chatName === 'string' || parsed.chatName === null) importantDateDraft.chatName = parsed.chatName
    if (typeof parsed.lunarYear === 'number') lunarYear.value = parsed.lunarYear
  } catch {
    copyImportantDateDraft(value)
  }
}

function openImportantDateManager() {
  editingImportantDateId.value = null
  importantDateEditorOpen.value = false
  importantDateSaveError.value = ''
  showImportantDates.value = true
}

async function closeImportantDateManager() {
  if (importantDateSaving.value || importantDateDeletingId.value) return
  if (importantDateEditorOpen.value && importantDateDraft.name.trim()) {
    await submitImportantDate()
    if (importantDateEditorOpen.value) return
  } else if (importantDateEditorOpen.value && importantDateDraft.note?.trim()) {
    importantDateSaveError.value = '请填写名称后保存，输入已保留。'; return
  }
  showImportantDates.value = false
  editingImportantDateId.value = null
  importantDateEditorOpen.value = false
  importantDateSaveError.value = ''
}

function startNewImportantDate(presetDate?: string, presetTime?: string) {
  editingImportantDateId.value = null
  importantDateEditorOpen.value = true
  importantDateSaveError.value = ''
  restoreImportantDateDraft()
  if (typeof presetDate === 'string') importantDateDraft.eventDate = presetDate
  if (presetTime) importantDateDraft.reminderTime = presetTime
  void refreshDateConversion()
}

function editImportantDate(value: FamilyImportantDate) {
  editingImportantDateId.value = value.id
  importantDateEditorOpen.value = true
  importantDateSaveError.value = ''
  restoreImportantDateDraft(value)
  void refreshDateConversion()
}


async function refreshDateConversion() {
  const sequence = ++dateConversionSequence
  dateConversionState.value = 'loading'
  dateConversionError.value = ''
  try {
    const converted = importantDateDraft.calendarType === 'LUNAR'
      ? await convertCalendarDate({
          calendarType: 'LUNAR', lunarYear: lunarYear.value,
          lunarMonth: importantDateDraft.lunarMonth ?? undefined,
          lunarDay: importantDateDraft.lunarDay ?? undefined,
          lunarLeapMonth: importantDateDraft.lunarLeapMonth,
        })
      : await convertCalendarDate({ calendarType: 'SOLAR', solarDate: importantDateDraft.eventDate })
    if (sequence !== dateConversionSequence) return
    importantDateDraft.eventDate = converted.solarDate
    importantDateDraft.lunarMonth = converted.lunarMonth
    importantDateDraft.lunarDay = converted.lunarDay
    importantDateDraft.lunarLeapMonth = converted.lunarLeapMonth
    lunarYear.value = converted.lunarYear
    dateConversionLabel.value = importantDateDraft.calendarType === 'LUNAR'
      ? `对应公历：${converted.solarLabel}` : `对应农历：${converted.lunarLabel}`
    dateConversionState.value = 'ready'
  } catch (error) {
    if (sequence !== dateConversionSequence) return
    dateConversionLabel.value = ''
    dateConversionError.value = error instanceof Error ? error.message : '日期转换失败'
    dateConversionState.value = 'error'
  }
}

function switchCalendarType(type: 'SOLAR' | 'LUNAR') {
  importantDateDraft.calendarType = type
  void refreshDateConversion()
}

function openImportantDateEvent(event: FamilyImportantDateEvent) {
  showImportantDates.value = true
  const item = importantDateItems.value.find((value) => value.id === event.importantDateId)
  if (item) editImportantDate(item)
}

function backToImportantDateList() {
  if (importantDateSaving.value) return
  editingImportantDateId.value = null
  importantDateEditorOpen.value = false
  importantDateSaveError.value = ''
}

watch(importantDateDraft, (value) => {
  if (showImportantDates.value && importantDateEditorOpen.value) {
    localStorage.setItem(importantDateDraftKey.value, JSON.stringify({ ...value, lunarYear: lunarYear.value }))
  }
}, { deep: true })
watch(lunarYear, () => {
  if (showImportantDates.value && importantDateEditorOpen.value) {
    localStorage.setItem(importantDateDraftKey.value,
      JSON.stringify({ ...importantDateDraft, lunarYear: lunarYear.value }))
  }
})

async function submitImportantDate() {
  if (!importantDateDraft.name.trim()) {
    importantDateSaveError.value = '请填写重要日名称'
    return
  }
  if (!importantDateDraft.eventDate) {
    importantDateSaveError.value = '请选择日期'
    return
  }
  if (dateConversionState.value === 'loading' || dateConversionState.value === 'error') {
    importantDateSaveError.value = dateConversionState.value === 'loading' ? '请等待日期转换完成' : dateConversionError.value
    return
  }
  if (importantDateDraft.reminderEnabled && !importantDateDraft.reminderTime) {
    importantDateSaveError.value = '开启提醒后请选择时间'
    return
  }
  importantDateSaving.value = true
  importantDateSaveError.value = ''
  const owner = sources.owner
  const draftKey = importantDateDraftKey.value
  const payload: SaveFamilyImportantDate = {
    ...importantDateDraft,
    name: importantDateDraft.name.trim(),
    note: importantDateDraft.note?.trim() || null,
    reminderTime: importantDateDraft.reminderEnabled ? importantDateDraft.reminderTime : null,
  }
  try {
    if (editingImportantDateId.value) {
      await updateFamilyImportantDate(editingImportantDateId.value, payload)
    } else {
      await createFamilyImportantDate(payload)
    }
    if (owner !== sources.owner) return
    localStorage.removeItem(draftKey)
    const name = payload.name
    editingImportantDateId.value = null
    importantDateEditorOpen.value = false
    sources.importantDates.invalidate(visibleDates.value)
    await loadImportantDates()
    toast(`${name}已保存，并会每年显示在日程中`, 'ri-heart-3-line')
    window.dispatchEvent(new Event('wao-home-date-changed'))
  } catch (error) {
    importantDateSaveError.value = error instanceof Error ? error.message : '保存家庭重要日失败'
  } finally {
    importantDateSaving.value = false
  }
}

async function removeImportantDate(value: FamilyImportantDate) {
  if (!window.confirm(`删除“${value.name}”？日程事件和飞书提醒也会一并删除。`)) return
  const owner = sources.owner
  importantDateDeletingId.value = value.id
  importantDateSaveError.value = ''
  try {
    await deleteFamilyImportantDate(value.id)
    if (owner !== sources.owner) return
    localStorage.removeItem(`wao-family-important-date-draft:${session.currentUser.id || 'anonymous'}:${value.id}`)
    if (editingImportantDateId.value === value.id) {
      editingImportantDateId.value = null
      importantDateEditorOpen.value = false
    }
    sources.importantDates.invalidate(visibleDates.value)
    await loadImportantDates()
    toast(`${value.name}已删除`, 'ri-delete-bin-line')
    window.dispatchEvent(new Event('wao-home-date-changed'))
  } catch (error) {
    importantDateSaveError.value = error instanceof Error ? error.message : '删除家庭重要日失败'
  } finally {
    importantDateDeletingId.value = null
  }
}

function importantDateMonthDay(value: string) {
  const [, month, day] = value.split('-')
  return `${Number(month)} 月 ${Number(day)} 日`
}

function importantDateReminderLabel(value: FamilyImportantDate) {
  const home = value.homeReminderEnabled !== false ? '首页轻提醒' : ''
  if (!value.reminderEnabled) return home || '仅在日程显示'
  const before = value.reminderDaysBefore ? `提前 ${value.reminderDaysBefore} 天` : '当天'
  const target = value.notificationType === 'GROUP' ? 'WAO 通知中心' : '飞书私聊'
  return `${home ? home + ' · ' : ''}${before} ${value.reminderTime} ${target}提醒`
}

// 首页来源深链接只定位真实事项；已有编辑草稿不被自动替换。
let openedHomeSource = ''
function openHomeSource() {
  const date = typeof route.query.date === 'string' ? route.query.date : ''
  const id = typeof route.query.importantDateId === 'string' ? route.query.importantDateId : ''
  const code = typeof route.query.holidayCode === 'string' ? route.query.holidayCode : ''
  const key = `${date}:${id}:${code}`
  if (!date || (!id && !code) || key === openedHomeSource || showImportantDates.value || activeHoliday.value) return
  if (id && importantDateState.value === 'ready') {
    const item = importantDateItems.value.find(item => item.id === id)
    openedHomeSource = key
    if (item) { showImportantDates.value = true; editImportantDate(item) }
    else toast('这个提醒事项已修改或删除，仍可浏览对应日期', 'ri-calendar-line')
  } else if (code && holidayState.value === 'ready') {
    const event = holidayEvents.value.find(event => event.code === code && event.date === date)
    openedHomeSource = key
    if (event) openHolidayDetail(event)
  }
}
watch(() => [route.query.date, route.query.importantDateId, route.query.holidayCode], () => {
  const value = typeof route.query.date === 'string' ? route.query.date : ''
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return
  const date = new Date(`${value}T00:00:00`)
  if (!Number.isFinite(date.getTime()) || iso(date) !== value) return
  if (importantDateEditorOpen.value || activeHoliday.value) return
  calY.value = date.getFullYear(); calM.value = date.getMonth(); calD.value = date.getDate(); viewMode.value = 'day'
  void nextTick(openHomeSource)
}, { immediate: true })
watch([importantDateState, holidayState], () => { void nextTick(openHomeSource) })

const showCreateChoice = ref(false)
const createPreset = reactive({ day: data.today, startAt: '', endAt: '' })

/** 日历创建先选任务或提醒事项，避免把没有行动责任的纪念日塞进个人任务。 */
function openCreateChoice(dayIso: string, startAt = '', endAt = '') {
  createPreset.day = dayIso
  createPreset.startAt = startAt
  createPreset.endAt = endAt
  showCreateChoice.value = true
}

function quickCreate(dayIso: string) {
  openCreateChoice(dayIso)
}

function continueCreateTask() {
  showCreateChoice.value = false
  ui.openModal('task', '', '', createPreset.startAt, createPreset.endAt)
  ui.modalScheduleDate = createPreset.day
}

function continueCreateReminder() {
  showCreateChoice.value = false
  openImportantDateManager()
  startNewImportantDate(createPreset.day, createPreset.startAt?.slice(11, 16) || '09:00')
}

// 考勤统计默认收起，数据仍持续供日历事件使用。
const showAttendance = ref(false)
watch(selectedAttendanceDate, (date) => { if (date) showAttendance.value = true })
watch(() => sources.owner, () => { showAttendance.value = false })
const searchOpen = ref(false)
const searchInput = ref<HTMLInputElement | null>(null)
async function openSearch() {
  searchOpen.value = true
  await nextTick()
  searchInput.value?.focus()
}
function closeSearch() {
  calendarSearch.value = ''
  searchOpen.value = false
  searchInput.value?.blur()
}
const selectedDate = computed({
  get: () => `${calY.value}-${String(calM.value + 1).padStart(2, '0')}-${String(calD.value).padStart(2, '0')}`,
  set: (value: string) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return
    const [year, month, day] = value.split('-').map(Number)
    if (!year || !month || !day) return
    calY.value = year; calM.value = month - 1; calD.value = day
  },
})

function convertAgendaToTask(start:string,end:string){
  editing.value=undefined
  createPreset.day=start.slice(0,10)
  createPreset.startAt=start
  createPreset.endAt=end
  continueCreateTask()
}
async function reloadAgenda(){
  editing.value=undefined
  await refresh()
}
async function saveAgenda(change:Mutation){
  const owner=agendaOwner.value
  await mutate(change)
  if(owner!==agendaOwner.value || change.action!=='SAVE')return
  selectedDate.value=change.entry.start.slice(0,10)
  if(hiddenSources.value.hidden.includes('personal'))toggleSource('personal')
}
const calendarRoot = ref<HTMLElement|null>(null)
function timelinePosition(element:HTMLElement, minute:number) {
  const day=element.querySelector<HTMLElement>('.time-day')
  if(!day)return 0
  const sticky=(element.querySelector<HTMLElement>('.week-date')?.offsetHeight ?? 0)+(element.querySelector<HTMLElement>('.all-day-strip')?.offsetHeight ?? 0)
  const start=day.getBoundingClientRect().top-element.getBoundingClientRect().top+element.scrollTop-sticky
  return Math.max(0,start+minute)
}
function initialCalendarPosition(element:HTMLElement) {
  if(viewMode.value!=='week' && viewMode.value!=='day')return 0
  const now=nowIso(), minute=timelineDays.value.some(day=>day.iso===now.slice(0,10)) ? Math.max(0,minutes(now.slice(11,16))-120) : 480
  return timelinePosition(element,minute)
}
const rememberCalendarScroll=useTaskScrollMemory(calendarRoot,()=>`calendar:${viewMode.value}:${selectedDate.value}`,()=>[events.value.length,viewMode.value,selectedDate.value],initialCalendarPosition)
async function locateCalendarTime(kind:'now'|'work'|'schedule') {
  const identity=plannerIdentity.value
  let minute=480
  if(kind==='now'){const now=nowIso();selectedDate.value=now.slice(0,10);minute=Math.max(0,minutes(now.slice(11,16))-60)}
  if(kind==='schedule'){
    const task=scheduleChange.value && data.taskById(scheduleChange.value.id)
    if(!task?.startAt)return
    selectedDate.value=task.startAt.slice(0,10);minute=Math.max(0,minutes(task.startAt.slice(11,16))-60)
  }
  if(viewMode.value!=='week' && viewMode.value!=='day')viewMode.value='day'
  await nextTick();await nextTick()
  if(identity!==plannerIdentity.value)return
  const card=calendarRoot.value?.querySelector<HTMLElement>('[data-task-scroll="calendar-content"]')
  if(!card)return
  card.scrollTop=timelinePosition(card,minute)
  rememberCalendarScroll.rememberElement(card)
}

const dragTaskId = ref<string | null>(null)
const dragScheduleDay = ref<string | undefined>()
const dragOverDay = ref<string | null>(null)
const scheduleChange = ref<{ identity: string; id: string; before: TaskSchedule; after: TaskSchedule; version?: string; undone?: boolean } | null>(null)
const scheduleState = computed(() => scheduleChange.value ? data.taskSaveState(scheduleChange.value.id) : 'idle')
const scheduleChanged = computed(() => {
  const change = scheduleChange.value, task = change && data.taskById(change.id)
  return !!(change && (!task || (change.version && task.editVersion !== change.version)
    || !sameSchedule(task, change.undone ? change.before : change.after)))
})
const canUndoSchedule = computed(() => {
  const change = scheduleChange.value, task = change && data.taskById(change.id)
  return !!(change && change.identity === plannerIdentity.value && task && !change.undone && change.version && scheduleState.value === 'saved'
    && task.editVersion === change.version && sameSchedule(task, change.after))
})

async function saveSchedule() {
  const change = scheduleChange.value
  if (!change || change.identity !== plannerIdentity.value) return
  await data.flushTask(change.id)
  if (scheduleChange.value === change && data.taskSaveState(change.id) === 'saved') {
    change.version = data.taskById(change.id)?.editVersion
  }
}
async function undoSchedule() {
  if (!canUndoSchedule.value) return
  const change = scheduleChange.value!
  change.undone = true
  data.patchTask(change.id, change.before, '撤销了日程执行安排调整（截止日期不变）')
  await saveSchedule()
}

watch(plannerIdentity, () => { scheduleChange.value = null; dragTaskId.value = null; dragScheduleDay.value = undefined; dragOverDay.value = null })
async function applyTaskSchedule(id: string, after: TaskSchedule, expectedVersion: string | undefined, before: TaskSchedule): Promise<boolean> {
  const task = planningTasks.value.find(item => item.id === id)
  if (!task) throw new Error('任务已完成或不在当前成员范围内，请重新读取。')
  if (scheduleState.value === 'saving' || scheduleState.value === 'error') throw new Error('请先处理上一条安排的保存状态。')
  if (data.taskSaveState(id) === 'saving' || data.taskSaveState(id) === 'error' || data.taskConflicts[id]) throw new Error('任务有未保存或冲突的修改，请先打开任务处理。')
  if (task.editVersion !== expectedVersion || !sameSchedule(task, before)) throw new Error('任务已有后续修改，请重新读取。')
  const validation = validateSchedule(after)
  if (validation) throw new Error(validation)
  if (sameSchedule(task, after)) return true
  if (after.startAt && after.endAt) {
    const overlap=overlaps(occupied.value,after.startAt,after.endAt,id)
    if (overlap.length && !window.confirm('与 '+overlap.map(e=>e.title).join('、')+' 重叠，仍要安排吗？')) return false
  }
  const identity = plannerIdentity.value
  scheduleChange.value = { identity, id, before: scheduleSnapshot(task), after }
  data.patchTask(id, after, '通过日程调整执行安排（截止日期不变）')
  await saveSchedule()
  return identity === plannerIdentity.value && data.taskSaveState(id) === 'saved'
}
const draggingAgenda = ref<CalEvt>()
const resizing = ref<{ event:CalEvt; y:number; end:string; identity:string }>()
watch(plannerIdentity,()=>{
  draggingAgenda.value=undefined
  resizing.value=undefined
  selecting.value=null
  calendarSearch.value=''
  searchPreview.value=null
  showRhythm.value=false
})
function startEventDrag(e:CalEvt,event:DragEvent){
  if(e.agenda){
    draggingAgenda.value=e
    event.dataTransfer?.setData('text/plain',e.agenda.id)
  }else if(e.taskId) onDragStart(e.taskId,event,e.deadline?undefined:e.date)
}
async function adjust(item:AgendaItem){
  if(!agendaOwner.value || saving.value)return
  if(item.entry.repeat!=='NONE'||sourceWarning(item.entry.start,item.entry.end)||overlaps(occupied.value,item.entry.start,item.entry.end,item.id+':'+item.part+':'+item.occurrence).length){
    editing.value=item
    return
  }
  const owner=agendaOwner.value
  try { await saveAgenda({...item, action:'SAVE',changeId:crypto.randomUUID(),future:false}) }
  catch(e) {
    if(owner!==agendaOwner.value)return
    editing.value=item
    toast(e instanceof Error?e.message:'调整失败，请重试','ri-error-warning-line')
  }
}
function beginResize(e:CalEvt,event:PointerEvent){
  const end=e.agenda?.entry.end || (e.taskId && data.taskById(e.taskId)?.endAt)
  if (!end || !e.endTime)return
  resizing.value={event:e,y:event.clientY,end:end.slice(0,16),identity:plannerIdentity.value}
  ;(event.currentTarget as HTMLElement).setPointerCapture(event.pointerId)
}
function updateResize(event:PointerEvent){
  const r=resizing.value
  if(!r)return
  const end=minutes(r.event.endTime)+Math.round((event.clientY-r.y)/15)*15
  r.end=atMinute(r.event.date,Math.max(15,end))
}
async function finishResize(){
  const r=resizing.value
  resizing.value=undefined
  if(!r || r.identity!==plannerIdentity.value)return
  const e=r.event
  if(e.agenda){
    if(r.end>e.agenda.entry.start.slice(0,16) && r.end!==e.agenda.entry.end.slice(0,16))
      await adjust({...e.agenda,entry:{...e.agenda.entry,end:r.end}})
  } else if(e.taskId) {
    const task=data.taskById(e.taskId)
    if (!task)return
    try { await applyTaskSchedule(task.id,{...scheduleSnapshot(task),endAt:r.end},task.editVersion,scheduleSnapshot(task)) }
    catch (ex) { toast(ex instanceof Error ? ex.message : '调整失败','ri-error-warning-line') }
  }
}
function onDragStart(taskId: string, ev: DragEvent, scheduleDay?: string) {
  if (scheduleState.value === 'saving' || scheduleState.value === 'error' || data.taskSaveState(taskId) === 'saving' || data.taskSaveState(taskId) === 'error') { ev.preventDefault(); return }
  if (!planningTasks.value.some(task => task.id === taskId)) { ev.preventDefault(); return }
  selecting.value = null
  dragTaskId.value = taskId
  dragScheduleDay.value = scheduleDay
  ev.dataTransfer?.setData('text/plain', taskId)
  if (ev.dataTransfer) ev.dataTransfer.effectAllowed = 'move'
}
function onDragEnd() {
  draggingAgenda.value=undefined
  dragTaskId.value = null
  dragOverDay.value = null
}
async function onDropDay(dayIso: string) {
  const e=draggingAgenda.value
  if(e?.agenda){ onDragEnd();await adjust(moveAgenda(e.agenda,e.date,dayIso));return }
  const id = dragTaskId.value
  dragTaskId.value = null
  dragOverDay.value = null
  if (!id) return
  const t = data.taskById(id)
  if (!t || data.taskSaveState(id) === 'saving' || data.taskSaveState(id) === 'error') return
  const after = moveTaskSchedule(t, dayIso, dragScheduleDay.value)
  if (sameSchedule(t, after)) return
  try { await applyTaskSchedule(id, after, t.editVersion, scheduleSnapshot(t)) }
  catch (error) { toast(error instanceof Error ? error.message : '安排未保存，请重试', 'ri-error-warning-line') }
}
async function onDropTime(day: string, hour: number | null, event: DragEvent) {
  const bounds = (event.currentTarget as HTMLElement).getBoundingClientRect()
  const minute = hour === null
    ? Math.min(1425, Math.max(0, Math.floor((event.clientY - bounds.top) / 15) * 15))
    : slotMinute(event, hour)
  const e=draggingAgenda.value
  const id = dragTaskId.value
  onDragEnd()
  if(e?.agenda){ await adjust(moveAgenda(e.agenda,e.date,day,minute));return }
  if (!id) return
  const task = data.taskById(id)
  if (!task) return
  try { await applyTaskSchedule(id, scheduleAtTime(task, day, minute, dragScheduleDay.value), task.editVersion, scheduleSnapshot(task)) }
  catch (error) { toast(error instanceof Error ? error.message : '安排未保存，请重试', 'ri-error-warning-line') }
}
useOverlayDismiss(() => showWorkScheduleConfig.value, closeWorkScheduleConfig)
useOverlayDismiss(() => showHolidaySettings.value, closeHolidaySettings)
useOverlayDismiss(() => !!activeHoliday.value, closeHolidayDetail)
useOverlayDismiss(() => showImportantDates.value, closeImportantDateManager)
</script>

<template>
  <div ref="calendarRoot" @scroll.capture="rememberCalendarScroll" class="cal wao-page-frame" :class="`cal-${viewMode}`">
    <div v-if="feedback || (!unavailable && (agendaError || incomplete))" class="schedule-feedback" role="status">
      <span v-if="feedback">{{ feedback }}</span>
      <button v-if="undo" :disabled="saving" @click="rollback">撤销日程操作</button>
      <button v-if="feedback" @click="feedback='';undo=undefined">关闭</button>
      <button v-if="agendaError" @click="refresh">{{ agendaError }} · 重试</button>
      <button v-if="Object.keys(feedErrors).length || Object.values(feeds).some(f=>f?.error)" @click="manageFeeds=true">外部日程不完整 · 查看来源</button>
    </div>
    <div v-if="scheduleChange" class="schedule-feedback" role="status">
      <span v-if="scheduleState === 'saving'">正在保存执行安排…</span>
      <span v-else-if="scheduleState === 'error'">保存失败，执行安排已保留在本机。{{ data.taskSaveError(scheduleChange.id) }}</span>
      <span v-else-if="scheduleChanged">任务已有后续更新，本次安排不能再撤销。</span>
      <span v-else>{{ scheduleChange.undone ? '已撤销执行安排调整' : '执行安排已保存' }} · 截止日期不变</span>
      <button v-if="scheduleState === 'error' && !data.taskConflicts[scheduleChange.id]" @click="saveSchedule">重试保存安排</button>
      <button v-if="canUndoSchedule" @click="undoSchedule">撤销本次安排</button>
      <button v-if="data.taskById(scheduleChange.id)?.startAt" @click="locateCalendarTime('schedule')">查看时段</button>
      <button @click="ui.openTask(scheduleChange.id)">打开任务</button>
    </div>
    <div class="cal-top">
      <div class="cal-heading-row">
        <button v-if="!weather.loaded && weather.error" class="weather-visibility-retry" type="button" @click="weather.load()">天气设置读取失败 · 重试</button>
        <button v-if="holiday?.error" class="holiday-status error" @click="loadHolidays"><i class="ri-refresh-line"></i>节假日加载失败 · 重试</button>
        <WaoButton variant="ghost" aria-label="日程侧栏" :aria-expanded="sidebarOpen" @click="sidebarOpen=!sidebarOpen"><i class="ri-menu-line" /></WaoButton>
        <div class="date-navigation" aria-label="日期导航">
          <button class="today-btn" @click="goToday">今天</button>
          <button class="nav-btn" aria-label="上一时间段" @click="shift(-1)"><i class="ri-arrow-left-s-line"></i></button>
          <button class="nav-btn" aria-label="下一时间段" @click="shift(1)"><i class="ri-arrow-right-s-line"></i></button>
          <span class="range-title">{{ rangeTitle }}</span>
          <input v-model="selectedDate" class="date-picker" type="date" aria-label="选择日程日期" />
        </div>
        <div v-if="viewMode==='week' || viewMode==='day'" class="timeline-locate">
          <button type="button" class="locate-chip" @click="locateCalendarTime('now')">当前时间</button>
          <button type="button" class="locate-chip" @click="locateCalendarTime('work')">08:00</button>
        </div>
        <div class="spacer"></div>
        <div class="view-switch"><button :class="{ on: viewMode === 'year' }" @click="viewMode = 'year'">年</button><button :class="{ on: viewMode === 'month' }" @click="viewMode = 'month'">月</button><button :class="{ on: viewMode === 'week' }" @click="viewMode = 'week'">周</button><button :class="{ on: viewMode === 'day' }" @click="viewMode = 'day'">日</button></div>
        <WaoButton v-if="agendaOwner" variant="primary" class="new-agenda" @click="createAt(selectedDate)"><i class="ri-add-line" />创建日程</WaoButton>
        <WaoButton v-else class="calendar-create" variant="primary" :aria-label="`在 ${selectedDate} 新建任务或提醒事项`" :title="`在 ${selectedDate} 创建`" @click="quickCreate(selectedDate)"><i class="ri-add-line" aria-hidden="true"></i><span>创建</span></WaoButton>
        <details name="calendar-toolbar-menu" class="calendar-menu calendar-settings-menu"><summary aria-label="日程设置"><i class="ri-settings-3-line" aria-hidden="true"></i><span>日程设置</span></summary><div class="calendar-menu-popover">
          <button type="button" @click="quickCreate(selectedDate)"><i class="ri-task-line"></i><span><b>新建任务 / 提醒</b><small>{{ selectedDate }}</small></span></button>
          <button class="mobile-day-records" type="button" @click="router.push({ path: '/todo', query: { date: selectedDate } })"><i class="ri-calendar-check-line"></i><span><b>查看当天记录</b><small>{{ selectedDate }}</small></span></button>
          <button type="button" @click="plannerOpen = true"><i class="ri-calendar-todo-line"></i><span><b>任务排期</b><small>将待办安排到日程时段</small></span></button>
          <button type="button" @click="weatherPanel?.openSettings()"><i class="ri-sun-line"></i><span><b>天气位置</b><small>选择或更换天气城市</small></span></button>
          <button class="holiday-settings-entry" type="button" @click="openHolidaySettings"><i class="ri-earth-line"></i><span><b>节日设置</b><small v-if="holidaySettings">{{ holidaySettings.selectedInternationalCategories.length }} 类国际节日</small></span></button>
          <button type="button" @click="legacyDateManager = true"><i class="ri-calendar-event-line"></i><span><b>日期记录</b><small>倒数日、纪念日与生日</small></span></button>
          <button class="important-date-entry" type="button" @click="openImportantDateManager"><i class="ri-heart-3-line"></i><span><b>提醒事项</b><small v-if="importantDateState === 'error'">读取失败</small><small v-else-if="importantDateState === 'ready'">{{ importantDateItems.length }} 个</small></span></button>
          <button class="work-schedule" type="button" @click="openWorkScheduleConfig"><span class="cd-dot" :style="{ background: workScheduleState.dot }"></span><span><b>大小周配置</b><small>{{ workScheduleState.label }}</small></span></button>
        </div></details>
      </div>

    </div>


    <p v-if="readingsError" class="holiday-status error" role="alert">{{ readingsError }} <button @click="loadCalendarReadings">重试读取卦名</button></p>
    <div class="cal-body" :class="{ 'has-planner':sidebarOpen }">
      <div v-show="sidebarOpen" class="agenda-sidebar-pane" :style="{ width: `${sidebarWidth}px` }">
      <aside v-scroll-indicator class="agenda-sidebar" aria-label="日程导航">
        <AgendaMiniMonth :selected="selectedDate" :today="data.today" :days="markedDays" :labels="DOWS" @select="selectedDate=$event;closeNarrowSidebar()" />
        <div class="calendar-search" :class="{ expanded: searchOpen || calendarSearch }" @focusout="!calendarSearch && (searchOpen = false)"><button class="search-toggle" type="button" aria-label="展开日程搜索" :aria-expanded="searchOpen || !!calendarSearch" @click="openSearch"><i class="ri-search-line"></i></button><input ref="searchInput" v-model="calendarSearch" type="search" aria-label="搜索日程事项" placeholder="搜索日程、任务、节日…" @keydown.esc="closeSearch" /><div v-if="calendarSearch.trim()" class="calendar-search-results"><button v-for="(result, index) in searchResults" :key="`${result.date}-${result.title}-${index}`" type="button" @click="selectSearchResult(result)"><span class="search-result-date">{{ result.date }}</span><span><b>{{ result.title }}</b><small>{{ result.kind }}<template v-if="result.sourceLabel"> · {{ result.sourceLabel }}</template></small></span></button><div v-if="!searchResults.length" class="calendar-search-empty">没有找到匹配事项</div></div></div>
        <div class="source-list">
          <div class="source-heading">我的日历</div>
          <label v-for="(label,key) in displaySources" :key="key" class="source-check">
            <input type="checkbox" :checked="!hiddenSources.hidden.includes(key)" @change="toggleSource(key)" />
            <span class="source-dot" :class="sourceDotClass[key]" aria-hidden="true" />
            <span>{{ label }}</span>
          </label>
          <button v-if="unavailable && agendaOwner" type="button" class="local-sync-hint" title="服务端日程接口尚未发布，当前日程保存在本机；点击可重试连接" @click="refresh">
            <i class="ri-computer-line" aria-hidden="true" />
            <span>本机日程模式 · 点击重试同步</span>
          </button>
          <button class="calendar-visibility-toggle completed-toggle" type="button" role="switch" aria-label="显示已完成任务" :aria-checked="showCompletedTasks" title="显示或隐藏已完成任务" @click="showCompletedTasks = !showCompletedTasks"><span>显示已完成</span><span class="visibility-track" aria-hidden="true"></span></button>
        </div>
        <details class="calendar-auxiliary">
          <summary>天气与辅助工具<i class="ri-arrow-down-s-line" aria-hidden="true"></i><span v-if="weather.error || (weather.prefs.calendarVisible && (weather.forecastError || weather.stale))" class="auxiliary-status" role="status">天气暂不可用</span></summary>
          <div class="calendar-auxiliary-content">
            <div class="calendar-visibility" role="group" aria-label="日程显示内容">
              <button class="calendar-visibility-toggle" type="button" role="switch" aria-label="显示日程天气" :aria-checked="weather.prefs.calendarVisible" :disabled="!weather.loaded || weather.saving" title="显示或隐藏日程天气" @click="toggleWeatherVisibility('calendarVisible')"><span>天气</span><span class="visibility-track" aria-hidden="true"></span></button>
              <button class="calendar-visibility-toggle" type="button" role="switch" aria-label="显示已保存卦名" :aria-checked="weather.prefs.readingsVisible" :disabled="!weather.loaded || weather.saving" title="显示或隐藏已保存卦名" @click="toggleWeatherVisibility('readingsVisible')"><span>卦名</span><span class="visibility-track" aria-hidden="true"></span></button>
              <button class="calendar-visibility-toggle work-week-visibility" type="button" role="switch" aria-label="显示大小周标记" :aria-checked="showWorkWeek" title="只控制日程标记，不关闭大小周配置" @click="showWorkWeek = !showWorkWeek"><span>大小周</span><span class="visibility-track" aria-hidden="true"></span></button>
              <button class="calendar-visibility-toggle attendance-toggle" type="button" role="switch" aria-label="显示我的考勤" :aria-checked="attendanceMode" title="显示或隐藏我的考勤" @click="toggleAttendanceMode"><span>考勤</span><span class="visibility-track" aria-hidden="true"></span></button>
            </div>
            <label v-if="agendaOwner && !unavailable" class="rhythm-check"><input v-model="showRhythm" type="checkbox" /> 今日节奏参考</label>
            <small v-if="rhythmError">{{ rhythmError }}</small>
            <div class="aux-links">
              <WaoButton class="moka-entry" variant="ghost" :aria-expanded="showAttendance" @click="openAttendance"><i class="ri-time-line" />Moka 考勤 · 工时统计</WaoButton>
              <WaoButton v-if="agendaOwner && !unavailable" variant="ghost" @click="manageFeeds=true"><i class="ri-links-line" />管理外部日程</WaoButton>
            </div>
            <WeatherPanel ref="weatherPanel" surface="calendar" :date="data.today" toolbar />
          </div>
        </details>
      </aside>
      <PaneResizeHandle
        :storage-key="`wao:calendar-sidebar-width:${session.currentUser.id}`"
        label="调整日程导航宽度"
        :default-width="242"
        :min="196"
        :max="340"
        @resize="sidebarWidth = $event"
      />
      </div>
      <div v-scroll-indicator class="cal-card" data-task-scroll="calendar-content" tabindex="0" aria-label="日程内容，可滚动查看">
        <div v-if="viewMode === 'month' || viewMode === 'year'" class="cal-head">
          <div class="month-title">{{ viewMode === 'year' ? `${calY} 年` : month.title }}</div>
          <small v-if="viewMode === 'month'" class="calendar-scroll-hint">左右滑动查看日期，上下滑动查看各周</small>
        </div>
        <template v-if="viewMode === 'month'"><div class="dows">
          <div v-for="d in DOWS" :key="d" class="dow">{{ d }}</div>
        </div>
        <div v-for="(wk, wi) in month.weeks" :key="wi" class="week">
          <div
            v-for="dy in wk"
            :key="dy.iso"
            :data-date="dy.iso"
            class="day"
            :class="{ 'drop-target': dragTaskId, 'drop-over': dragOverDay === dy.iso, 'attendance-missing': dayAttendance(dy.iso).status === 'missing', 'attendance-anomaly': dayAttendance(dy.iso).status === 'anomaly', 'attendance-leave': dayAttendance(dy.iso).status === 'leave' }"
            :style="{ background: dy.bg }"
            title="双击空白处新建日程"
            @dblclick.self="createAt(dy.iso)"
            @dragover.prevent="dragOverDay = dy.iso"
            @dragleave="dragOverDay === dy.iso && (dragOverDay = null)"
            @drop.prevent="onDropDay(dy.iso)"
          >
            <div class="day-heading">
              <button type="button" class="day-num" :aria-label="`查看 ${dy.iso} 日程`" @click="openDay(dy.iso)" :style="{ background: dy.numBg, color: dy.numColor }">{{ dy.label }}</button><span class="lunar">{{ lunarLabel(dy.iso) }}</span>
              <button v-if="dayAttendance(dy.iso).caption" class="day-attendance wao-tabular" :class="dayAttendance(dy.iso).status" :title="dayAttendance(dy.iso).detail" :aria-label="`${dy.iso} ${dayAttendance(dy.iso).caption}，查看考勤详情`" @click="selectedAttendanceDate = dy.iso">{{ dayAttendance(dy.iso).caption }}</button>
              <span v-if="dy.dayMark" class="day-mark" :class="dy.dayMark === '班' ? 'work' : 'rest'">{{ dy.dayMark }}</span>
            </div>
            <div v-if="dy.workWeek" class="work-week-mark" :class="dy.workWeek.type">
              {{ dy.workWeek.label }} · {{ dy.workWeek.restLabel }}
            </div>
            <div class="day-events" @dblclick.self="createAt(dy.iso)">
              <button
                v-for="(ev, ei) in dy.items"
                :key="ei"
                class="event"
                :class="{ past: pastEvent(ev), completed: ev.completed, 'task-execution': ev.taskId && !ev.deadline, 'task-deadline': ev.taskId && ev.deadline }"
                :aria-label="(ev.time ? ev.time + ' ' : '') + ev.title"
                :title="(ev.time ? `${ev.time} ${ev.title}` : ev.title) + (ev.taskId ? '（拖动只调整执行安排）' : '')"
                :draggable="!resizing && (!!ev.agenda || !!ev.taskId && !ev.completed)"
                @contextmenu="ev.taskId && ($event.preventDefault(), editCalendarTask(ev.taskId))"
                @click="ev.go?.()"
                @dragstart="startEventDrag(ev,$event)"
                @dragend="onDragEnd"
              >
                <span class="ev-dot" :style="{ background: ev.color }"></span>
                <span v-if="ev.time" class="ev-time wao-tabular">{{ ev.time }}</span>
                <span class="ev-title">{{ ev.title }}</span>
              </button>
              <button v-if="dy.more" class="day-more" @click="openDay(dy.iso)">{{ dy.more }}</button>
            </div>
          </div>
        </div></template>
        <template v-else-if="viewMode === 'week' || viewMode === 'day'">
          <div class="timeline" :class="{ single: viewMode === 'day' }" @mouseup="finishTimeSelection">
            <div class="time-axis-head">GMT+8</div>
            <div v-for="(day, index) in timelineDays" :key="`head-${day.iso}`" class="week-date" role="button" tabindex="0" @keydown.enter="openDay(day.iso)" @keydown.space.prevent="openDay(day.iso)" @click="openDay(day.iso)" :class="{ today: day.isToday }">
              <span class="week-dow">{{ viewMode === 'week' ? `周${DOWS[index]}` : day.label }}</span>
              <span class="week-day-num wao-tabular" :class="{ today: day.isToday }">{{ day.dayNum }}</span>
              <span v-if="day.workWeek" class="timeline-work-week" :class="day.workWeek.type">{{ day.workWeek.label }}</span>
            </div>
            <div class="all-day-axis">全天</div>
            <div v-for="day in timelineDays" :key="`all-day-${day.iso}`" class="all-day-strip" :class="{ 'all-day-drop':dragTaskId }" @dragover.prevent @drop.stop.prevent="onDropDay(day.iso)">
              <small v-if="dragTaskId">拖到这里设为当日执行</small>
              <button v-if="dayAttendance(day.iso).caption" class="day-attendance" :class="dayAttendance(day.iso).status" @click="selectedAttendanceDate=day.iso">考勤 · {{ dayAttendance(day.iso).caption }}</button>
              <button v-for="(event, eventIndex) in day.items.filter((item) => (!item.time || !item.endTime) && item.kind!=='考勤')" :key="eventIndex" :class="{ past: pastEvent(event), completed: event.completed, 'task-execution': event.taskId && !event.deadline, 'task-deadline': event.taskId && event.deadline }"
                :draggable="!resizing && (!!event.agenda || !!event.taskId && !event.completed)"
                :title="event.taskId ? '拖动安排执行时间；右键精确安排；点击打开任务' : event.title"
                @dragstart="startEventDrag(event,$event)" @dragend="onDragEnd"
                @contextmenu="event.taskId && ($event.preventDefault(),editCalendarTask(event.taskId))" @click="event.go?.()">{{ event.time }} {{ event.title }}</button>
            </div>
            <div class="time-axis">
              <span v-for="hour in hours" :key="hour" :style="{ top: `${hour * 60}px` }">{{ String(hour).padStart(2, '0') }}:00</span>
            </div>
            <div
              v-for="day in timelineDays"
              :key="day.iso"
              :data-time-day="day.iso"
              class="time-day"
              @dragover.prevent @drop.stop.prevent="onDropTime(day.iso,null,$event)"
            >
              <div
                v-for="hour in hours"
                :key="hour"
                class="time-slot"
                :data-hour="hour"
                :class="{ 'slot-drop-over':dragOverDay===day.iso+':'+hour }"
                @dragover.prevent="dragTaskId && (dragOverDay=day.iso+':'+hour)"
                @dragleave="dragOverDay=null"
                @drop.stop.prevent="onDropTime(day.iso,hour,$event)"
                :style="{ top: `${hour * 60}px` }"
                :title="`${day.iso} ${String(hour).padStart(2, '0')}:00，拖拽选择时间段`"
                @mousedown.prevent="startTimeSelection(day.iso, hour,$event)"
                @mousemove="extendTimeSelection(day.iso,hour,$event)"
                @mouseenter="extendTimeSelection(day.iso, hour,$event)"
              ></div>
              <div v-for="block in rhythmBlocks" :key="block.id" class="rhythm-bg" :style="rhythmStyle(block)">
                <button type="button" :title="block.start+'–'+block.end+' · 创建日程'" @click="useBlock(day.iso,block)">＋ {{ block.title }}</button>
              </div>
              <div v-if="day.iso===nowClock.slice(0,10)" class="now-line" :style="{top:minutes(nowClock.slice(11,16))+'px'}"><time>{{ nowClock.slice(11,16) }}</time></div>
              <div v-if="resizing?.event.date===day.iso" class="resize-mark" :style="{top:minutes(resizing.end.slice(11,16))+'px'}">{{ resizing.end.slice(11,16) }}</div>
              <div v-if="selectionStyle(day.iso)" class="time-selection" :style="selectionStyle(day.iso)!">
                <span>新建日程, {{ formatMinuteClock(selectedSlot(day.iso)!.from) }} - {{ formatMinuteClock(selectedSlot(day.iso)!.to) }}</span>
              </div>
              <button
                v-for="(event, eventIndex) in day.items.filter((item) => item.time && item.endTime)"
                :key="eventIndex"
                class="timeline-event" :aria-label="`${event.time}–${event.endTime} ${event.title}`" :data-short="minutes(event.endTime)-minutes(event.time)<42"
                :class="{ past: pastEvent(event), completed: event.completed, 'is-agenda': !!event.agenda, 'task-execution': event.taskId && !event.deadline, 'task-deadline': event.taskId && event.deadline }"
                :style="eventStyle(event)"
                :draggable="!resizing && (!!event.agenda || !!event.taskId && !event.completed)"
                :title="event.taskId ? '拖动调整执行时间；右键精确安排；点击打开任务' : `${event.title}（${event.time} - ${event.endTime}）`"
                @dragstart="startEventDrag(event,$event)"
                @dragend="onDragEnd"
                @contextmenu="event.taskId && ($event.preventDefault(),editCalendarTask(event.taskId))"
                @mousedown.stop
                @click="event.go?.()"
              >
                <span class="ev-card-title">{{ event.title }}<i v-if="event.agenda && event.agenda.entry.repeat !== 'NONE'" class="ri-repeat-line ev-repeat-ico" aria-hidden="true" /></span>
                <b class="wao-tabular">{{ event.time }}<time v-if="event.endTime"> - {{ event.endTime }}</time></b>
                <i v-if="(event.agenda || event.taskId && !event.completed) && event.endTime!=='24:00'" class="duration-grip"
                  title="拖动调整结束时间" @click.stop @pointerdown.stop.prevent="beginResize(event,$event)"
                  @pointermove.stop="updateResize" @pointerup.stop.prevent="finishResize" @pointercancel="resizing=undefined" />
              </button>

            </div>
          </div>
        </template>
        <template v-else><div class="year-view"><button v-for="item in yearMonths" :key="item.index" class="year-month" @click="calM = item.index; selectMonth()"><b>{{ item.title }}</b><span>{{ item.count ? `${item.count} 项日程` : '暂无日程' }}</span></button></div></template>
      </div>

      <aside v-show="attendanceMode" class="attendance-sidebar" :class="{ folded: !showAttendance }">
        <button class="attendance-sidebar-toggle" type="button" :aria-expanded="showAttendance" :aria-label="showAttendance ? '收起我的考勤' : '展开我的考勤'" :title="showAttendance ? '收起我的考勤' : '展开我的考勤'" @click="showAttendance = !showAttendance; selectedAttendanceDate = null">
          <i class="ri-calendar-check-line"></i><span>Moka 考勤 · 工时统计</span><i :class="showAttendance ? 'ri-arrow-right-s-line' : 'ri-arrow-left-s-line'"></i>
        </button>
        <div v-show="showAttendance" class="attendance-sidebar-content">
          <button v-if="attendanceMode" class="attendance-resync" type="button" :disabled="!attendancePanel?.canSync" :title="attendancePanel?.canSync ? '重新同步当前范围的 Moka 考勤' : '启用 Moka 考勤并等待当前同步完成后即可重试'" @click="attendancePanel?.sync()"><i :class="attendancePanel?.syncing ? 'ri-loader-4-line spinning' : 'ri-refresh-line'"></i>{{ attendancePanel?.syncing ? '同步中…' : '重新同步' }}</button>
          <AttendancePanel
            :key="sources.owner"
            ref="attendancePanel"
            :active="attendanceMode"
            :holidays="holidayEvents"
            :holiday-state="holidayState"
            :from="attendanceRange.from"
            :to="attendanceRange.to"
            :selected-date="selectedAttendanceDate"
            @close-day="selectedAttendanceDate = null"
          />
        </div>
      </aside>
    </div>

    <SettingsDialogShell v-if="plannerOpen" title="任务排期" width="440px" height="auto" appearance="compact" @close="plannerOpen = false">
      <CalendarTaskPlanner ref="planner" :tasks="planningTasks" :projects="data.projects" :identity="plannerIdentity" :date="selectedDate" :loading="data.taskLoadState==='loading'" :load-error="data.taskLoadState==='error'" :save="applyTaskSchedule" @drag="onDragStart" @dragend="onDragEnd" @open="ui.openTask($event)" @retry="data.hydrate()" @close="plannerOpen=false" />
    </SettingsDialogShell>
    <AgendaEditor v-if="editing && agendaOwner" :key="agendaOwner" :identity="plannerIdentity" :item="editing" :slots="occupied"
      :saving="saving" :save="saveAgenda" :incomplete="sourceWarning"
      @close="editing=undefined" @reload="reloadAgenda" @task="convertAgendaToTask" />
    <AgendaSources v-if="manageFeeds && agendaOwner" :key="agendaOwner" :feeds="feeds" :errors="feedErrors" :range="visibleDates"
      @close="manageFeeds=false" @reload="refreshFeeds" @update="updateFeed" />
    <SettingsDialogShell v-if="preview" :title="preview.title" width="480px" height="auto" appearance="compact" @close="preview=undefined">
      <div class="meeting-preview">
        <p>{{ preview.providers.map(p=>providers[p]).join('、') }} · 只读</p>
        <p v-if="preview.allDay">{{ preview.start.slice(0,10) }} 至 {{ atMinute(preview.end.slice(0,10),-1).slice(0,10) }} · 全天</p>
        <p v-else>{{ preview.start.replace('T',' ').slice(0,16) }} – {{ preview.end.replace('T',' ').slice(0,16) }} · 北京时间</p>
        <p><template v-if="preview.location">{{ preview.location }} · </template>{{ preview.busy==='BUSY'?'忙碌':preview.busy==='FREE'?'空闲':'忙闲未知' }}</p>
        <p v-if="preview.duplicate">可能与其他来源重复，已保留两条记录。</p>
        <a v-if="preview.url" :href="preview.url" target="_blank" rel="noopener noreferrer">打开来源链接 ↗</a>
      </div>
    </SettingsDialogShell>
    <SettingsDialogShell v-if="showCreateChoice" :title="`在 ${createPreset.day} 创建`" width="520px" height="auto" appearance="compact" @close="showCreateChoice = false">
      <div class="create-choice-modal">
        <div class="create-choice-grid">
          <WaoButton @click="continueCreateTask"><i class="ri-checkbox-circle-line" aria-hidden="true"></i><b>任务</b><span>有负责人、项目和完成状态，继续进入个人事项。</span></WaoButton>
          <WaoButton @click="continueCreateReminder"><i class="ri-notification-3-line" aria-hidden="true"></i><b>提醒事项</b><span>独立保存在日程提醒中，不进入个人任务列表。</span></WaoButton>
        </div>
      </div>
    </SettingsDialogShell>

    <SettingsDialogShell v-if="searchPreview" :title="searchPreview.title" width="520px" height="auto" appearance="compact" @close="searchPreview = null">
      <div class="search-preview-modal">
        <dl class="holiday-facts">
          <div><dt>日期</dt><dd>{{ searchPreview.date }}</dd></div>
          <div><dt>类型</dt><dd>{{ searchPreview.kind || '日程事项' }}</dd></div>
          <div v-if="searchPreview.time"><dt>时间</dt><dd>{{ searchPreview.time }}<template v-if="searchPreview.endTime">–{{ searchPreview.endTime }}</template></dd></div>
          <div v-if="searchPreview.sourceLabel"><dt>来源</dt><dd>{{ searchPreview.sourceLabel }}</dd></div>
        </dl>
      </div>
    </SettingsDialogShell>

    <!-- 大小周配置浮层 -->
    <template v-if="showWorkScheduleConfig">
      <div class="cd-mask" @click="closeWorkScheduleConfig"></div>
      <div class="work-schedule-modal" role="dialog" aria-modal="true" aria-labelledby="work-schedule-title">
        <div class="cd-head">
          <div id="work-schedule-title" class="cd-title">我的大小周</div>
        <div class="spacer"></div>
          <button class="cd-close" aria-label="关闭大小周配置" :disabled="workScheduleSaving" @click="closeWorkScheduleConfig"><i class="ri-close-line"></i></button>
        </div>
        <div class="work-schedule-body">
          <div v-if="workScheduleLoading" class="work-schedule-state" aria-busy="true"></div>
          <div v-else-if="workScheduleLoadError" class="work-schedule-state error">
            <span>读取失败：{{ workScheduleLoadError }}</span>
            <button type="button" @click="retryLoadWorkSchedule">重新读取</button>
          </div>
          <form v-else :inert="workScheduleSaving" @submit.prevent="submitWorkSchedule">
            <label class="work-schedule-toggle">
              <span><b>启用大小周</b><small>大周周日上班，小周周六、周日双休</small></span>
              <input v-model="workScheduleDraft.enabled" type="checkbox" />
            </label>
            <fieldset :disabled="!workScheduleDraft.enabled || workScheduleSaving">
              <legend>选择一个已知周作为轮换参照</legend>
              <label class="work-schedule-field">
                <span>参照周内任意一天</span>
                <input v-model="workScheduleDraft.anchorWeek" type="date" required />
              </label>
              <label class="work-schedule-field">
                <span>这一周是</span>
                <select v-model="workScheduleDraft.anchorType">
                  <option value="small">小周（双休）</option>
                  <option value="big">大周（周日上班）</option>
                </select>
              </label>
            </fieldset>
            <p class="work-schedule-help">保存后，日程会按自然周自动向前、向后交替标记；不会创建或修改任何日程。</p>
            <div v-if="workScheduleSaveError" class="work-schedule-state error compact">保存失败：{{ workScheduleSaveError }}。草稿仍在，可直接重试。</div>
            <div class="work-schedule-actions">
              <button type="button" class="work-schedule-cancel" :disabled="workScheduleSaving" @click="closeWorkScheduleConfig">完成并关闭</button>
              <button type="submit" class="work-schedule-save" :disabled="workScheduleSaving">
                <i v-if="workScheduleSaving" class="ri-loader-4-line spinning"></i>{{ workScheduleSaving ? '保存中…' : workScheduleSaveError ? '重试保存' : '保存设置' }}
              </button>
            </div>
          </form>
        </div>
      </div>
    </template>

    <div v-if="routineDateError" role="alert">{{ routineDateError }} <button type="button" @click="loadRoutineDates">重试</button></div>
    <SettingsDialogShell v-if="legacyDateManager" title="日期记录" @close="legacyDateManager = false; loadRoutineDates()">
      <CountdownsView />
    </SettingsDialogShell>
    <!-- 日程提醒事项维护浮层 -->
    <template v-if="showImportantDates">
      <div class="cd-mask" @click="closeImportantDateManager"></div>
      <div v-dialog-focus class="important-date-modal" role="dialog" aria-modal="true" aria-labelledby="important-date-title">
        <div class="cd-head">
          <button v-if="importantDateEditorOpen" class="important-date-back" type="button" :disabled="importantDateSaving" @click="backToImportantDateList">
            <i class="ri-arrow-left-line"></i><span>返回</span>
          </button>
          <div id="important-date-title" class="cd-title">{{ importantDateEditorOpen ? (editingImportantDateId ? '编辑提醒事项' : '新增提醒事项') : '日程提醒事项' }}</div>
        <div class="spacer"></div>
          <button class="cd-close" aria-label="关闭日程提醒事项" :disabled="importantDateSaving || !!importantDateDeletingId" @click="closeImportantDateManager"><i class="ri-close-line"></i></button>
        </div>
        <div class="important-date-body">
          <form v-if="importantDateEditorOpen" class="important-date-form" :inert="importantDateSaving" @submit.prevent="submitImportantDate">
            <p class="important-date-intro">事项独立保存在日程中，不进入个人任务；按所选公历或农历日期每年显示，并可提前通知。</p>
            <label class="important-date-field">
              <span>名称</span>
              <input v-model="importantDateDraft.name" type="text" maxlength="64" required placeholder="例如：妈妈生日、合同续费日" :disabled="importantDateSaving" />
            </label>
            <div class="important-date-reminder-fields">
              <label class="important-date-field"><span>事项类型</span><select v-model="importantDateDraft.eventKind"><option value="IMPORTANT">重要事项</option><option value="BIRTHDAY">生日</option><option value="ANNIVERSARY">纪念日</option></select></label>
              <label v-if="importantDateDraft.eventKind === 'BIRTHDAY'" class="important-date-field"><span>谁的生日</span><select v-model="importantDateDraft.birthdaySubject"><option value="SELF">我的生日</option><option value="FAMILY">家人的生日</option><option value="OTHER">其他人的生日</option></select></label>
            </div>
            <div class="calendar-type-switch" role="group" aria-label="录入历法">
              <button type="button" :class="{ on: importantDateDraft.calendarType === 'SOLAR' }" @click="switchCalendarType('SOLAR')">公历录入</button>
              <button type="button" :class="{ on: importantDateDraft.calendarType === 'LUNAR' }" @click="switchCalendarType('LUNAR')">农历录入</button>
            </div>
            <label v-if="importantDateDraft.calendarType === 'SOLAR'" class="important-date-field">
              <span>公历日期</span>
              <input v-model="importantDateDraft.eventDate" type="date" required :disabled="importantDateSaving" @change="refreshDateConversion" />
              <small>从所选年份起按公历月日每年重复；2 月 29 日只在闰年显示。</small>
            </label>
            <div v-else class="lunar-date-fields">
              <label class="important-date-field"><span>农历年</span><input v-model.number="lunarYear" type="number" min="1900" max="2100" required @change="refreshDateConversion" /></label>
              <label class="important-date-field"><span>月</span><select v-model.number="importantDateDraft.lunarMonth" required @change="refreshDateConversion"><option :value="null" disabled>请选择</option><option v-for="monthNumber in 12" :key="monthNumber" :value="monthNumber">{{ monthNumber }} 月</option></select></label>
              <label class="important-date-field"><span>日</span><select v-model.number="importantDateDraft.lunarDay" required @change="refreshDateConversion"><option :value="null" disabled>请选择</option><option v-for="dayNumber in 30" :key="dayNumber" :value="dayNumber">{{ dayNumber }} 日</option></select></label>
              <label class="lunar-leap-toggle"><input v-model="importantDateDraft.lunarLeapMonth" type="checkbox" @change="refreshDateConversion" />闰月</label>
            </div>
            <div class="date-conversion" :class="dateConversionState">
              <i :class="dateConversionState === 'loading' ? 'ri-loader-4-line spinning' : dateConversionState === 'error' ? 'ri-error-warning-line' : 'ri-swap-line'"></i>
              {{ dateConversionState === 'loading' ? '正在换算另一种历法…' : dateConversionState === 'error' ? dateConversionError : dateConversionLabel }}
            </div>
            <label class="important-date-field">
              <span>备注（可选）</span>
              <textarea v-model="importantDateDraft.note" maxlength="200" rows="3" placeholder="例如：喜欢百合花，记得提前订餐" :disabled="importantDateSaving"></textarea>
            </label>
            <label class="important-date-reminder-toggle">
              <span><b>首页轻提醒</b><small>进入首页时由伙伴捎话，生日和纪念日有小仪式；不需要绑定飞书。</small></span>
              <input v-model="importantDateDraft.homeReminderEnabled" type="checkbox" aria-label="首页轻提醒" :disabled="importantDateSaving" />
            </label>
            <label class="important-date-reminder-toggle">
              <span><b>提醒通知</b><small>{{ importantDateDraft.notificationType === 'GROUP' ? importantDateGroupChannelHint : importantDateChannelHint }}</small></span>
              <input v-model="importantDateDraft.reminderEnabled" type="checkbox" aria-label="提醒通知" :disabled="importantDateSaving || (!(importantDateDraft.notificationType === 'GROUP' ? importantDateGroupChannelAvailable : importantDateChannelAvailable) && !importantDateDraft.reminderEnabled)" />
            </label>
            <div class="calendar-type-switch notification-type" role="group" aria-label="通知方式">
              <button type="button" :class="{ on: importantDateDraft.notificationType === 'DIRECT' }" @click="importantDateDraft.notificationType = 'DIRECT'">私聊我</button>
              <button type="button" :class="{ on: importantDateDraft.notificationType === 'GROUP' }" @click="importantDateDraft.notificationType = 'GROUP'">WAO 内部提醒</button>
            </div>
            <div class="important-date-reminder-fields">
              <label class="important-date-field">
                <span>提前天数</span>
                <input v-model.number="importantDateDraft.reminderDaysBefore" type="number" min="0" max="30" required :disabled="importantDateSaving || (!importantDateDraft.reminderEnabled && !importantDateDraft.homeReminderEnabled)" />
                <small>首页可在提前日和当天各提醒一次，最多提前 30 天。</small>
              </label>
              <label class="important-date-field">
                <span>提醒时间</span>
                <input v-model="importantDateDraft.reminderTime" type="time" required :disabled="importantDateSaving || !importantDateDraft.reminderEnabled" />
                <small>按上海时区发送。</small>
              </label>
            </div>
            <div v-if="importantDateDraft.reminderEnabled && !(importantDateDraft.notificationType === 'GROUP' ? importantDateGroupChannelAvailable : importantDateChannelAvailable)" class="work-schedule-state error compact">{{ importantDateDraft.notificationType === 'GROUP' ? importantDateGroupChannelHint : importantDateChannelHint }}</div>
            <div v-if="importantDateSaveError" class="work-schedule-state error compact">保存失败：{{ importantDateSaveError }}。草稿已保留，可直接重试。</div>
            <div class="work-schedule-actions">
              <button type="button" class="work-schedule-cancel" :disabled="importantDateSaving" @click="backToImportantDateList">返回列表</button>
              <button type="submit" class="work-schedule-save" :disabled="importantDateSaving || dateConversionState === 'loading' || (importantDateDraft.reminderEnabled && !(importantDateDraft.notificationType === 'GROUP' ? importantDateGroupChannelAvailable : importantDateChannelAvailable))">
                <i v-if="importantDateSaving" class="ri-loader-4-line spinning"></i>{{ importantDateSaving ? '保存中…' : importantDateSaveError ? '重试保存' : '保存提醒事项' }}
              </button>
            </div>
          </form>
          <template v-else>
            <div class="important-date-list-head">
              <div>
                <b>单独管理无需完成状态的日期提醒</b>
                <span>这里只维护当前账号的提醒事项，任务仍在个人事项中。</span>
              </div>
              <button type="button" @click="startNewImportantDate()"><i class="ri-add-line"></i>新增提醒事项</button>
            </div>
            <div v-if="importantDateState === 'loading'" aria-busy="true"></div>
            <div v-else-if="importantDateState === 'error'" class="work-schedule-state error">
              <span>读取失败：{{ importantDateLoadError }}</span>
              <button type="button" @click="loadImportantDates">重新读取</button>
            </div>
            <div v-else-if="!importantDateItems.length" class="important-date-empty">
              <i class="ri-heart-add-line"></i>
              <b>还没有提醒事项</b>
              <span>新增后会按所选公历或农历日期每年显示在日程里。</span>
              <button type="button" @click="startNewImportantDate()">新增第一个提醒事项</button>
            </div>
            <div v-else class="important-date-list">
              <article v-for="item in importantDateItems" :key="item.id" class="important-date-item">
                <button class="important-date-main" type="button" @click="editImportantDate(item)">
                  <span class="important-date-icon"><i class="ri-heart-3-line"></i></span>
                  <span class="important-date-copy">
                    <b>{{ item.name }}</b>
                    <small>{{ item.calendarType === 'LUNAR' ? item.lunarDateLabel : importantDateMonthDay(item.eventDate) }} · {{ importantDateReminderLabel(item) }}</small>
                    <em v-if="item.note">{{ item.note }}</em>
                  </span>
                  <i class="ri-arrow-right-s-line"></i>
                </button>
                <button class="important-date-delete" type="button" :disabled="!!importantDateDeletingId" :aria-label="`删除${item.name}`" @click="removeImportantDate(item)">
                  <i :class="importantDateDeletingId === item.id ? 'ri-loader-4-line spinning' : 'ri-delete-bin-line'"></i>
                </button>
              </article>
            </div>
            <div v-if="importantDateSaveError" class="work-schedule-state error compact">操作失败：{{ importantDateSaveError }}，请重试。</div>
          </template>
        </div>
      </div>
    </template>

    <!-- 国际节日范围配置 -->
    <template v-if="showHolidaySettings">
      <div class="cd-mask" @click="closeHolidaySettings"></div>
      <div class="holiday-modal" role="dialog" aria-modal="true" aria-labelledby="holiday-settings-title">
        <div class="cd-head">
          <div id="holiday-settings-title" class="cd-title">我的国际节日</div>
        <div class="spacer"></div>
          <button class="cd-close" aria-label="关闭节日设置" :disabled="holidaySettingsSaving" @click="closeHolidaySettings"><i class="ri-close-line"></i></button>
        </div>
        <div class="holiday-modal-body">
          <div v-if="holidaySettingsLoading" class="work-schedule-state" aria-busy="true"></div>
          <div v-else-if="holidaySettingsLoadError || !holidaySettings" class="work-schedule-state error">
            <span>读取失败：{{ holidaySettingsLoadError || '没有拿到节日设置' }}</span>
            <button type="button" @click="loadHolidaySettings">重新读取</button>
          </div>
          <form v-else :inert="holidaySettingsSaving" @submit.prevent="submitHolidaySettings">
            <p class="holiday-setting-intro">中国节假日始终显示；国际节日默认不添加，请只选择你真正关心的范围。</p>
            <div class="holiday-category-list">
              <label v-for="category in holidaySettings.availableInternationalCategories" :key="category.code" class="holiday-category">
                <input v-model="holidayCategoryDraft" type="checkbox" :value="category.code" :disabled="holidaySettingsSaving" />
                <span><b>{{ category.name }}</b><small>{{ category.description }}</small></span>
              </label>
            </div>
            <p v-for="year in missingHolidayYears" :key="year.year" class="holiday-setting-note">
              {{ year.year }} 年调休安排待收录。
              <a :href="year.sourceUrl" target="_blank" rel="noopener">查看历法来源</a>
            </p>
            <p class="holiday-setting-note">关闭类别会同时关闭该类别下已经设置的提醒，避免隐藏的节日仍然发送通知。</p>
            <div v-if="holidaySettingsSaveError" class="work-schedule-state error compact">保存失败：{{ holidaySettingsSaveError }}。选择草稿仍在，可直接重试。</div>
            <div class="work-schedule-actions">
              <button type="button" class="work-schedule-cancel" :disabled="holidaySettingsSaving" @click="closeHolidaySettings">完成并关闭</button>
              <button type="submit" class="work-schedule-save" :disabled="holidaySettingsSaving">
                <i v-if="holidaySettingsSaving" class="ri-loader-4-line spinning"></i>{{ holidaySettingsSaving ? '保存中…' : holidaySettingsSaveError ? '重试保存' : '保存范围' }}
              </button>
            </div>
          </form>
        </div>
      </div>
    </template>

    <!-- 节日详情与个人提醒 -->
    <template v-if="activeHoliday">
      <div class="cd-mask" @click="closeHolidayDetail"></div>
      <div class="holiday-modal holiday-detail-modal" role="dialog" aria-modal="true" aria-labelledby="holiday-detail-title">
        <div class="cd-head">
          <div id="holiday-detail-title" class="cd-title">{{ activeHoliday.name }}</div>
        <div class="spacer"></div>
          <button class="cd-close" aria-label="关闭节日详情" :disabled="holidayReminderSaving" @click="closeHolidayDetail"><i class="ri-close-line"></i></button>
        </div>
        <div class="holiday-modal-body">
          <dl class="holiday-facts">
            <div><dt>日期</dt><dd>{{ activeHoliday.date }}</dd></div>
            <div><dt>性质</dt><dd>{{ activeHoliday.dayType === 'DAY_OFF' ? '法定休息日' : activeHoliday.dayType === 'ADJUSTED_WORKDAY' ? '调休上班日' : '普通纪念日' }}</dd></div>
            <div><dt>年份</dt><dd>{{ activeHoliday.year }} 年数据</dd></div>
            <div><dt>来源</dt><dd><a v-if="activeHoliday.sourceUrl" :href="activeHoliday.sourceUrl" target="_blank" rel="noopener">{{ activeHoliday.sourceName }}</a><span v-else>{{ activeHoliday.sourceName }}</span></dd></div>
          </dl>
          <form v-if="activeHoliday.remindable" class="holiday-reminder-form" :inert="holidayReminderSaving" @submit.prevent="submitHolidayReminder">
            <label class="work-schedule-toggle">
              <span><b>每年提醒我</b><small>{{ holidaySettings?.reminderChannelHint || '提醒将通过当前账号的飞书身份发送' }}</small></span>
              <input v-model="holidayReminderEnabled" type="checkbox" :disabled="holidayReminderSaving || (!holidaySettings?.reminderChannelAvailable && !activeHoliday.reminderEnabled)" />
            </label>
            <label class="work-schedule-field">
              <span>节日当天提醒时间</span>
              <input v-model="holidayReminderTime" type="time" required :disabled="!holidayReminderEnabled || holidayReminderSaving" />
            </label>
            <div v-if="holidayReminderEnabled && !holidaySettings?.reminderChannelAvailable" class="work-schedule-state error compact">{{ holidaySettings?.reminderChannelHint || '提醒通道暂不可用' }}</div>
            <div v-if="holidayReminderSaveError" class="work-schedule-state error compact">保存失败：{{ holidayReminderSaveError }}。草稿仍在，可直接重试。</div>
            <div class="work-schedule-actions">
              <button type="button" class="work-schedule-cancel" :disabled="holidayReminderSaving" @click="closeHolidayDetail">完成并关闭</button>
              <button type="submit" class="work-schedule-save" :disabled="holidayReminderSaving || (holidayReminderEnabled && !holidaySettings?.reminderChannelAvailable)">
                <i v-if="holidayReminderSaving" class="ri-loader-4-line spinning"></i>{{ holidayReminderSaving ? '保存中…' : holidayReminderSaveError ? '重试保存' : holidayReminderEnabled ? '保存提醒' : activeHoliday.reminderEnabled ? '关闭提醒' : '保存' }}
              </button>
            </div>
          </form>
          <div v-else class="holiday-reminder-unavailable"><i class="ri-information-line"></i>{{ activeHoliday.name.startsWith('节气 · ') ? '这是历法数据中的二十四节气节点；如需通知，可在日程上创建独立提醒事项并选择提前天数与目标群。' : '这是调休上班或假期延展日；提醒请在对应节日本日设置，避免同一假期重复通知。' }}</div>
        </div>
      </div>
    </template>
  </div>
</template>

<style scoped>
.cal-body.has-planner { gap:var(--wao-space-2); }
.cal-body.has-planner .cal-card { flex:1; min-width:0; }
.planner-toggle { flex-shrink:0; }
.slot-drop-over { background:var(--wao-primary-soft); outline:2px solid var(--wao-primary); z-index:2; }
.all-day-drop { min-height:44px; background:var(--wao-primary-soft); outline:1px dashed var(--wao-primary); }
.all-day-strip { max-height:120px; min-height:36px; overflow:auto; align-self:stretch; background:var(--wao-bg-card); border-left:1px solid var(--wao-divider); border-bottom:1px solid var(--wao-divider); }
.all-day-axis { position:sticky; top:48px; z-index:4; align-self:stretch; padding-block:4px; background:var(--wao-bg-sub); color:var(--wao-text-3); text-align:center; font-size:var(--wao-font-caption); }
.all-day-strip small { font-size:var(--wao-font-caption); color:var(--wao-primary-text); }
@media(max-width:900px) { .cal-body.has-planner { flex-direction:column; overflow:auto; } .cal-body.has-planner .cal-card { flex:1 0 400px; max-height:70dvh; } }

.cal {
  padding: 0;
  height: 100%;
  box-sizing: border-box;
  min-height: 0;
  display: flex;
  flex-direction: column;
  max-width: none;
  margin: 0;
  background: var(--wao-bg-card);
  animation: waoFadeUp 0.25s ease;
}
.cal-top {
  display: grid;
  gap: 8px;
  padding: 8px 14px;
  border: 0;
  border-bottom: 1px solid var(--wao-line);
  border-radius: 0;
  background: var(--wao-bg-card);
}
.range-title {
  font-size: var(--wao-font-section);
  font-weight: 600;
  color: var(--wao-text);
  margin-left: 6px;
  white-space: nowrap;
}
.date-navigation {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.date-picker {
  width: 28px;
  height: 28px;
  padding: 0 2px;
  border: 1px solid transparent;
  border-radius: var(--wao-radius-control);
  background: transparent;
  color: var(--wao-text-3);
  cursor: pointer;
}
.date-picker:hover {
  background: var(--wao-bg-hover);
}
.locate-chip {
  height: 26px;
  padding: 0 9px;
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-pill);
  background: var(--wao-bg-sub);
  color: var(--wao-text-2);
  font-size: var(--wao-font-caption);
  cursor: pointer;
}
.locate-chip:hover {
  background: var(--wao-bg-hover);
  color: var(--wao-text);
}
.view-switch { display: inline-flex; padding: 2px; border: 1px solid var(--wao-line-control); border-radius: var(--wao-radius-control); background: var(--wao-bg-sub); }
.view-switch button { border: 0; border-radius: var(--wao-radius-checkbox); padding: 4px 10px; background: transparent; color: var(--wao-text-3); cursor: pointer; font-size: var(--wao-font-help); }
.view-switch button.on { background: var(--wao-bg-card); color: var(--wao-text); font-weight: 600; box-shadow: var(--wao-shadow-card-hover); }
.jump-select { height: 30px; border: 1px solid var(--wao-line-control); border-radius: var(--wao-radius-control); background: var(--wao-bg-card); color: var(--wao-text-2); padding: 0 5px; }
.timeline {
  display: grid;
  grid-template-columns: 58px repeat(7, minmax(110px, 1fr));
  min-width: 828px;
  overflow: visible;
  align-items: start;
}
.timeline.single {
  grid-template-columns: 58px minmax(0, 1fr);
  min-width: 0;
}
.time-axis-head, .week-date {
  position: sticky;
  top: 0;
  z-index: 6;
  height: 60px;
  background: var(--wao-bg-card);
  border-bottom: 1px solid var(--wao-divider);
}
.time-axis-head {
  display: flex;
  align-items: flex-end;
  justify-content: center;
  padding-bottom: 8px;
  font-size: var(--wao-font-caption);
  color: var(--wao-text-faint);
}
.week-date {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  justify-content: center;
  gap: 2px;
  padding: 6px 10px;
  font-size: var(--wao-font-caption);
  color: var(--wao-text-3);
  border-left: 1px solid var(--wao-divider);
}
.week-dow {
  font-size: var(--wao-font-caption);
  font-weight: 500;
}
.week-day-num {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 28px;
  height: 28px;
  border-radius: 50%;
  font-size: var(--wao-font-title);
  font-weight: 600;
  color: var(--wao-text);
}
.week-date.today .week-dow {
  color: var(--wao-primary-text);
}
.week-day-num.today {
  background: var(--wao-primary);
  color: var(--wao-on-primary);
}
.all-day-axis { position:sticky; top:60px; z-index:4; align-self:stretch; padding-block:6px; background:var(--wao-bg-card); color:var(--wao-text-3); text-align:center; font-size:var(--wao-font-caption); border-bottom:1px solid var(--wao-divider); }
.all-day-strip { position: sticky; top: 60px; z-index: 4; display: grid; gap: 2px; padding: 4px; max-height: 108px; min-height: 30px; overflow: auto; align-self: stretch; background: var(--wao-bg-card); border-left: 1px solid var(--wao-divider); border-bottom: 1px solid var(--wao-divider); }
.time-axis {
  position: relative;
  height: 1440px;
  background: var(--wao-bg-card);
}
.time-axis span {
  position: absolute;
  left: 4px;
  right: 8px;
  transform: translateY(-7px);
  text-align: right;
  color: var(--wao-text-faint);
  font-size: var(--wao-font-caption);
}
.time-day {
  position: relative;
  height: 1440px;
  border-left: 1px solid var(--wao-divider);
  background: var(--wao-bg-card);
}
.time-slot {
  position: absolute;
  left: 0;
  right: 0;
  height: 60px;
  border-top: 1px solid var(--wao-divider-2);
  cursor: pointer;
}
.time-slot:hover { background: var(--wao-primary-tint); }
.time-selection {
  position: absolute;
  left: 3px;
  right: 3px;
  z-index: 4;
  padding: 4px 8px;
  border-left: 3px solid var(--wao-primary);
  border-radius: var(--wao-radius-control);
  background: var(--wao-primary-soft);
  color: var(--wao-primary-text);
  font-size: var(--wao-font-caption);
  font-weight: 500;
  pointer-events: none;
  overflow: hidden;
}
.timeline-event {
  position: absolute;
  left: 4px;
  right: 4px;
  z-index: 3;
  min-height: 24px;
  overflow: hidden;
  padding: 4px 7px;
  border: 0;
  border-left: 3px solid;
  border-radius: var(--wao-radius-control);
  text-align: left;
  color: var(--wao-text);
  cursor: pointer;
  transition: box-shadow 0.14s ease, filter 0.14s ease;
}
.timeline-event:hover {
  box-shadow: var(--wao-shadow-card-hover);
  z-index: 5;
}
.timeline-event .ev-card-title {
  display: flex;
  align-items: center;
  gap: 4px;
  font-size: var(--wao-font-caption);
  font-weight: 600;
  line-height: 1.35;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.ev-repeat-ico {
  flex: none;
  font-size: var(--wao-font-caption);
  opacity: 0.72;
}
.timeline-event b {
  display: block;
  margin-top: 1px;
  font-size: var(--wao-font-caption);
  font-weight: 400;
  color: var(--wao-text-2);
  line-height: 1.25;
}
.timeline-event.completed .ev-card-title {
  color: var(--wao-text-weak);
  text-decoration: line-through;
}
.all-day-strip button {
  border: 0;
  border-radius: var(--wao-radius-checkbox);
  background: var(--wao-primary-soft);
  color: var(--wao-primary-text);
  font-size: var(--wao-font-caption);
  padding: 3px 6px;
  text-align: left;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.all-day-strip button.completed {
  color: var(--wao-text-weak);
  text-decoration: line-through;
}
.year-view { display: grid; grid-template-columns: repeat(4, 1fr); gap: 12px; padding: 14px; }.year-month { min-height: 100px; border: 1px solid var(--wao-line); border-radius: 9px; background: var(--wao-bg-card); color: var(--wao-text); text-align: left; padding: 12px; cursor: pointer; display: flex; flex-direction: column; gap: 8px; }.year-month span { color: var(--wao-text-weak); font-size: var(--wao-font-caption); }.year-month:hover { border-color: var(--wao-primary); }
.spacer {
  flex: 1;
}
.cal-heading-row { position: relative; display: flex; align-items: center; flex-wrap: wrap; gap: 9px; min-width: 0; }
.calendar-create { flex-shrink: 0; white-space: nowrap; }
.calendar-visibility { display: flex; flex: 0 0 380px; max-width: 100%; min-width: 0; align-items: center; gap: 3px; overflow-x: auto; padding: 2px; border: 1px solid var(--wao-line-control); border-radius: 8px; background: var(--wao-bg-card); scrollbar-width: thin; }
.calendar-visibility-toggle { display: inline-flex; flex: 1 0 88px; height: 26px; align-items: center; justify-content: space-between; gap: 4px; padding: 0 5px; border: 0; border-radius: 6px; background: transparent; color: var(--wao-text-3); font-size: var(--wao-font-caption); white-space: nowrap; cursor: pointer; }
.calendar-visibility-toggle:hover { background: var(--wao-bg-hover); }
.calendar-visibility-toggle[aria-checked="true"] { background: var(--wao-primary-soft); color: var(--wao-primary-text); }
.calendar-visibility-toggle:disabled { opacity: .55; cursor: wait; }
.calendar-visibility-toggle:focus-visible { outline: 2px solid var(--wao-primary); outline-offset: -2px; }
.attendance-resync { display: inline-flex; flex: 0 0 auto; height: 26px; align-items: center; gap: 4px; padding: 0 8px; border: 1px solid var(--wao-line-control); border-radius: 6px; background: var(--wao-bg-card); color: var(--wao-text-2); font-size: var(--wao-font-caption); white-space: nowrap; cursor: pointer; }
.attendance-resync:disabled { opacity: .55; cursor: wait; }
.visibility-track { position: relative; flex: 0 0 24px; height: 14px; border-radius: 10px; background: var(--wao-text-weak); opacity: .65; transition: background .16s ease; }
.visibility-track::after { position: absolute; top: 2px; left: 2px; width: 10px; height: 10px; border-radius: 50%; background: #fff; content: ''; transition: transform .16s ease; }
.calendar-visibility-toggle[aria-checked="true"] .visibility-track { background: var(--wao-primary); opacity: 1; }
.calendar-visibility-toggle[aria-checked="true"] .visibility-track::after { transform: translateX(10px); }
.weather-visibility-retry { border: 0; background: transparent; color: var(--wao-danger); font-size: var(--wao-font-caption); cursor: pointer; }
.legend {
  display: flex;
  gap: 12px;
  flex-wrap: wrap;
}
.leg {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: var(--wao-font-caption);
  color: var(--wao-text-3);
}
.leg-dot {
  width: 7px;
  height: 7px;
  border-radius: 2px;
}
.holiday-status {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  border: 0;
  background: transparent;
  color: var(--wao-text-3);
  font-size: var(--wao-font-help);
}
button.holiday-status { cursor: pointer; }
.holiday-status.error { color: var(--wao-danger); }
.holiday-status .spin { display: inline-block; animation: holiday-spin .9s linear infinite; }
@keyframes holiday-spin { to { transform: rotate(360deg); } }
.cd-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
}
.calendar-menu { position: relative; }
.calendar-menu summary { display: inline-flex; height: 30px; align-items: center; gap: 6px; padding: 0 10px; border: 1px solid var(--wao-line-control); border-radius: 8px; background: var(--wao-bg-card); color: var(--wao-text-2); font-size: var(--wao-font-help); cursor: pointer; list-style: none; }
.calendar-menu summary::-webkit-details-marker { display: none; }
.calendar-menu[open] summary { border-color: var(--wao-primary); color: var(--wao-primary-text); background: var(--wao-primary-soft); }
.calendar-menu-popover { position: absolute; z-index: 30; top: 36px; right: 0; display: grid; width: min(310px, calc(100vw - 32px)); padding: 6px; border: 1px solid var(--wao-line); border-radius: 11px; background: var(--wao-bg-card); box-shadow: var(--wao-shadow-modal); }
.calendar-menu-popover button { display: grid; grid-template-columns: 20px minmax(0,1fr) auto; align-items: center; gap: 8px; width: 100%; padding: 9px; border: 0; border-radius: 8px; background: transparent; color: var(--wao-text-2); text-align: left; cursor: pointer; }
.calendar-menu-popover button:hover { background: var(--wao-bg-hover); }
.calendar-menu-popover button > i { color: var(--wao-text-weak); }
.calendar-menu-popover button > span { min-width: 0; }
.calendar-menu-popover button b, .calendar-menu-popover button small { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.calendar-menu-popover button b { font-size: var(--wao-font-body); }
.calendar-menu-popover button small { margin-top: 2px; color: var(--wao-text-3); font-size: var(--wao-font-help); }
.calendar-menu-popover button em { color: var(--wao-text-3); font-size: var(--wao-font-body); font-style: normal; }
.calendar-menu-popover button.on em { color: var(--wao-primary-text); }
.member-calendar {
  height: 30px;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 0 7px;
  border: 1px solid var(--wao-line-control);
  border-radius: 8px;
  color: var(--wao-text-3);
  background: var(--wao-bg-card);
}
.member-calendar select {
  max-width: 150px;
  border: 0;
  outline: 0;
  background: transparent;
  color: var(--wao-text-2);
  font-size: var(--wao-font-body);
}
.nav-btn {
  width: 28px;
  height: 28px;
  border: 1px solid var(--wao-line-control);
  background: var(--wao-bg-card);
  border-radius: 7px;
  cursor: pointer;
  color: var(--wao-text-3);
  display: flex;
  align-items: center;
  justify-content: center;
}
.nav-btn:hover {
  background: var(--wao-bg-hover);
}
.nav-btn i {
  font-size: 15px;
}
.today-btn {
  height: 28px;
  white-space: nowrap;
  padding: 0 10px;
  border: 1px solid var(--wao-line-control);
  background: var(--wao-bg-card);
  border-radius: 7px;
  cursor: pointer;
  color: var(--wao-text-2);
  font-size: var(--wao-font-body);
}
.today-btn:hover {
  background: var(--wao-bg-hover);
}

.cal-body {
  display: flex;
  gap: 14px;
  margin-top: 10px;
  align-items: stretch;
  flex: 1;
  min-height: 0;
}
.cal-card {
  flex: 1;
  min-width: 0;
  background: var(--wao-bg-card);
  border: 1px solid var(--wao-line);
  border-radius: 12px;
  overflow: auto;
  min-height: 0;
  overscroll-behavior: contain;
}
.cal-head {
  display: flex;
  align-items: center;
  padding: 12px 16px;
}
.month-title {
  font-size: var(--wao-font-body);
  font-weight: 600;
}
.cal-hint {
  margin-left: 8px;
  font-size: var(--wao-font-help);
  color: var(--wao-text-3);
}
.dows {
  display: grid;
  grid-template-columns: repeat(7, 1fr);
  border-top: 1px solid var(--wao-divider);
  background: var(--wao-bg-sub);
}
.dow {
  padding: 6px 8px;
  font-size: var(--wao-font-caption);
  color: var(--wao-text-weak);
  text-align: center;
}
.week {
  display: grid;
  grid-template-columns: repeat(7, 1fr);
  border-top: 1px solid var(--wao-divider);
}
.day {
  min-height: 104px;
  padding: 6px;
  border-right: 1px solid var(--wao-divider-2);
  overflow: hidden;
}
.day.drop-target {
  outline: 1px dashed var(--wao-line-control);
  outline-offset: -3px;
}
.day.drop-over {
  outline: 2px dashed #4358d6;
  background: var(--wao-primary-tint);
}
.day-num {
  width: 22px;
  height: 22px;
  border-radius: 50%;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 12px;
}
.day-heading {
  display: flex;
  align-items: center;
  gap: 4px;
}
.day-num { flex-shrink: 0; }
.day-attendance { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; border: 0; background: transparent; color: var(--wao-primary-text); font-size: 11px; padding: 2px; cursor: pointer; }
.day-attendance.leave { color: var(--wao-warning-strong); }
.day-attendance.missing, .day-attendance.anomaly { color: var(--wao-danger-strong); background:var(--wao-danger-bg); border-radius:var(--wao-radius-control); }
.day-mark {
  min-width: 17px;
  height: 17px;
  border-radius: 5px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: var(--wao-font-caption);
  font-weight: 700;
}
.day-mark.rest { color: var(--wao-danger-strong); background: var(--wao-danger-bg); }
.day-mark.work { color: var(--wao-text-3); background: var(--wao-bg-sub-2); }
.work-week-mark {
  width: fit-content;
  max-width: 100%;
  margin-top: 3px;
  padding: 1px 5px;
  border-radius: 999px;
  background: var(--wao-success-bg);
  color: var(--wao-success-strong);
  font-size: var(--wao-font-caption);
  line-height: 1.5;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.work-week-mark.big, .timeline-work-week.big { background: var(--wao-danger-bg); color: var(--wao-danger-strong); }
.timeline-work-week {
  display: block;
  width: fit-content;
  max-width: 100%;
  margin: 2px auto 0;
  padding: 0 4px;
  border-radius: 999px;
  background: var(--wao-success-bg);
  color: var(--wao-success-strong);
  font-size: var(--wao-font-caption);
  line-height: 1.4;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.day-events {
  margin-top: 3px;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.event {
  display: flex;
  align-items: center;
  gap: 5px;
  border: none;
  background: var(--wao-bg-hover);
  border-radius: 5px;
  padding: 2px 6px;
  font-size: var(--wao-font-caption);
  color: var(--wao-text-2);
  cursor: pointer;
  width: 100%;
  overflow: hidden;
}
.event:hover {
  background: var(--wao-bg-hover);
}
.event[draggable='true'] {
  cursor: grab;
}
.ev-dot {
  width: 6px;
  height: 6px;
  border-radius: 2px;
  flex-shrink: 0;
}
.ev-time {
  color: var(--wao-text-weak);
  flex-shrink: 0;
}
.ev-title {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.event.completed .ev-title {
  color: var(--wao-text-weak);
  text-decoration: line-through;
}
.day-more {
  font-size: var(--wao-font-caption);
  color: var(--wao-text-weak);
  padding: 0 6px;
  border: none;
  background: none;
  cursor: pointer;
  text-align: left;
}
.day-more:hover {
  color: var(--wao-text-2);
}


.cd-mask {
  position: fixed;
  inset: 0;
  background: rgba(23, 25, 35, 0.32);
  z-index: 100;
  animation: waoFade 0.15s ease;
}
.cd-modal {
  position: fixed;
  top: 9vh;
  left: 0;
  right: 0;
  margin-inline: auto;
  width: min(620px, calc(100vw - 40px));
  max-height: 80vh;
  display: flex;
  flex-direction: column;
  background: var(--wao-bg-page);
  border-radius: 14px;
  z-index: 101;
  box-shadow: var(--wao-shadow-modal);
  animation: waoPop 0.16s ease;
  overflow: hidden;
}
.work-schedule-modal {
  position: fixed;
  top: 50%;
  left: 50%;
  width: min(480px, calc(100vw - 32px));
  max-height: min(720px, calc(100vh - 32px));
  z-index: 101;
  overflow: auto;
  transform: translate(-50%, -50%);
  border-radius: 14px;
  background: var(--wao-bg-page);
  box-shadow: var(--wao-shadow-modal);
  animation: waoFade 0.15s ease;
}
.work-schedule-body { padding: 4px 20px 20px; }
.work-schedule-state {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  min-height: 120px;
  color: var(--wao-text-3);
  font-size: var(--wao-font-help);
}
.work-schedule-state.error { flex-wrap: wrap; color: var(--wao-danger-strong); }
.work-schedule-state.error button {
  border: 1px solid var(--wao-danger-line);
  border-radius: 7px;
  padding: 5px 9px;
  background: var(--wao-danger-bg);
  color: var(--wao-danger-strong);
  cursor: pointer;
}
.work-schedule-state.compact { justify-content: flex-start; min-height: 0; margin-top: 12px; }
.work-schedule-toggle {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  padding: 12px;
  border: 1px solid var(--wao-line);
  border-radius: 10px;
  background: var(--wao-bg-card);
}
.work-schedule-toggle span, .work-schedule-toggle small { display: block; }
.work-schedule-toggle b { font-size: var(--wao-font-body); }
.work-schedule-toggle small { margin-top: 3px; color: var(--wao-text-3); font-size: var(--wao-font-help); }
.work-schedule-toggle input { width: 18px; height: 18px; accent-color: var(--wao-primary); }
.work-schedule-body fieldset { margin: 16px 0 0; padding: 12px; border: 1px solid var(--wao-line); border-radius: 10px; }
.work-schedule-body fieldset:disabled { opacity: .48; }
.work-schedule-body legend { padding: 0 5px; color: var(--wao-text-3); font-size: var(--wao-font-help); }
.work-schedule-field { display: grid; grid-template-columns: 135px 1fr; align-items: center; gap: 10px; margin-top: 10px; color: var(--wao-text-2); font-size: var(--wao-font-caption); }
.work-schedule-field:first-of-type { margin-top: 2px; }
.work-schedule-field input, .work-schedule-field select {
  width: 100%;
  height: 34px;
  border: 1px solid var(--wao-line-control);
  border-radius: 8px;
  padding: 0 9px;
  background: var(--wao-bg-card);
  color: var(--wao-text-1);
}
.work-schedule-help { margin: 12px 2px 0; color: var(--wao-text-3); font-size: var(--wao-font-help); line-height: 1.6; }
.work-schedule-actions { display: flex; justify-content: flex-end; gap: 8px; margin-top: 18px; }
.work-schedule-actions button { height: 34px; border-radius: 8px; padding: 0 14px; cursor: pointer; }
.work-schedule-actions button:disabled { cursor: not-allowed; opacity: .6; }
.work-schedule-cancel { border: 1px solid var(--wao-line-control); background: var(--wao-bg-card); color: var(--wao-text-2); }
.work-schedule-save { border: 0; background: var(--wao-primary); color: #fff; }
.spinning { display: inline-block; animation: waoSpin .8s linear infinite; }
@keyframes waoSpin { to { transform: rotate(360deg); } }
.cd-head {
  display: flex;
  align-items: center;
  padding: 16px 20px 10px;
  flex-shrink: 0;
}
.cd-title {
  font-size: var(--wao-font-card-title);
  font-weight: 700;
}
.cd-close {
  width: 28px;
  height: 28px;
  border: none;
  background: none;
  border-radius: 7px;
  cursor: pointer;
  color: var(--wao-text-3);
  display: flex;
  align-items: center;
  justify-content: center;
}
.cd-close:hover {
  background: var(--wao-bg-hover-2);
}
.cd-close i {
  font-size: 16px;
}
.cd-body {
  padding: 0 20px 20px;
  overflow-y: auto;
}

.holiday-modal {
  position: fixed;
  top: 50%;
  left: 50%;
  width: min(520px, calc(100vw - 32px));
  max-height: min(760px, calc(100vh - 32px));
  z-index: 101;
  overflow: auto;
  transform: translate(-50%, -50%);
  border-radius: 14px;
  background: var(--wao-bg-page);
  box-shadow: var(--wao-shadow-modal);
  animation: waoFade 0.15s ease;
}
.holiday-modal-body { padding: 4px 20px 20px; }
.holiday-setting-intro, .holiday-setting-note {
  margin: 2px 0 12px;
  color: var(--wao-text-3);
  font-size: var(--wao-font-help);
  line-height: 1.6;
}
.holiday-setting-note { margin: 12px 2px 0; font-size: var(--wao-font-caption); }
.holiday-category-list { display: grid; gap: 8px; }
.holiday-category {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 11px 12px;
  border: 1px solid var(--wao-line);
  border-radius: 10px;
  background: var(--wao-bg-card);
  cursor: pointer;
}
.holiday-category:has(input:checked) { border-color: var(--wao-primary); background: var(--wao-primary-soft); }
.holiday-category input { width: 17px; height: 17px; accent-color: var(--wao-primary); }
.holiday-category span, .holiday-category small { display: block; }
.holiday-category b { font-size: var(--wao-font-body); color: var(--wao-text-1); }
.holiday-category small { margin-top: 2px; color: var(--wao-text-3); font-size: var(--wao-font-help); }
.holiday-facts { margin: 0; display: grid; gap: 1px; overflow: hidden; border: 1px solid var(--wao-line); border-radius: 10px; }
.holiday-facts div { display: grid; grid-template-columns: 76px 1fr; gap: 8px; padding: 9px 11px; background: var(--wao-bg-card); }
.holiday-facts dt { color: var(--wao-text-3); font-size: var(--wao-font-help); }
.holiday-facts dd { margin: 0; color: var(--wao-text-2); font-size: var(--wao-font-caption); }
.holiday-facts a { color: var(--wao-primary-text); }
.holiday-reminder-form { margin-top: 14px; }
.holiday-reminder-form .work-schedule-field { margin-top: 12px; }
.holiday-reminder-unavailable {
  display: flex;
  gap: 7px;
  margin-top: 14px;
  padding: 10px;
  border-radius: 8px;
  background: var(--wao-bg-sub);
  color: var(--wao-text-3);
  font-size: var(--wao-font-body);
  line-height: 1.6;
}
.important-date-modal {
  position: fixed;
  top: 50%;
  left: 50%;
  width: min(600px, calc(100vw - 32px));
  max-height: min(780px, calc(100dvh - 32px));
  z-index: 101;
  overflow: auto;
  transform: translate(-50%, -50%);
  border-radius: 14px;
  background: var(--wao-bg-page);
  box-shadow: var(--wao-shadow-modal);
  animation: waoFade 0.15s ease;
}
.important-date-body { padding: 4px 20px 20px; }
.important-date-back {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  margin-right: 8px;
  padding: 4px 6px;
  border: 0;
  border-radius: 7px;
  background: transparent;
  color: var(--wao-text-3);
  cursor: pointer;
}
.important-date-back:hover { background: var(--wao-bg-hover); }
.important-date-intro { margin: 2px 0 14px; color: var(--wao-text-3); font-size: var(--wao-font-caption); line-height: 1.6; }
.important-date-form { display: grid; gap: 12px; }
.important-date-field { display: grid; gap: 6px; color: var(--wao-text-2); font-size: var(--wao-font-caption); }
.important-date-field input, .important-date-field textarea, .important-date-field select {
  width: 100%;
  border: 1px solid var(--wao-line-control);
  border-radius: 8px;
  padding: 8px 10px;
  background: var(--wao-bg-card);
  color: var(--wao-text-1);
  font: inherit;
}
.important-date-field input, .important-date-field select { height: 36px; }
.important-date-field textarea { resize: vertical; line-height: 1.5; }
.important-date-field small { color: var(--wao-text-3); font-size: var(--wao-font-caption); line-height: 1.5; }
.important-date-reminder-toggle {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  padding: 12px;
  border: 1px solid var(--wao-line);
  border-radius: 10px;
  background: var(--wao-bg-card);
}
.important-date-reminder-toggle span, .important-date-reminder-toggle small { display: block; }
.important-date-reminder-toggle b { font-size: var(--wao-font-help); }
.important-date-reminder-toggle small { margin-top: 3px; color: var(--wao-text-3); font-size: var(--wao-font-caption); line-height: 1.45; }
.important-date-reminder-toggle input { width: 18px; height: 18px; accent-color: #d0527f; flex-shrink: 0; }
.important-date-reminder-fields { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }
.important-date-list-head { display: flex; align-items: center; justify-content: space-between; gap: 14px; margin: 2px 0 14px; }
.important-date-list-head div, .important-date-list-head span { display: block; }
.important-date-list-head b { color: var(--wao-text-1); font-size: var(--wao-font-help); }
.important-date-list-head span { margin-top: 3px; color: var(--wao-text-3); font-size: var(--wao-font-caption); }
.important-date-list-head button, .important-date-empty button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  flex-shrink: 0;
  min-height: 34px;
  padding: 0 12px;
  border: 0;
  border-radius: 8px;
  background: #d0527f;
  color: #fff;
  cursor: pointer;
}
.important-date-list { display: grid; gap: 8px; }
.important-date-item { display: flex; align-items: stretch; border: 1px solid var(--wao-line); border-radius: 10px; background: var(--wao-bg-card); overflow: hidden; }
.important-date-item:hover { border-color: #df9db5; }
.important-date-main { display: flex; align-items: center; gap: 10px; min-width: 0; flex: 1; padding: 11px 12px; border: 0; background: transparent; text-align: left; cursor: pointer; }
.important-date-icon { display: inline-flex; align-items: center; justify-content: center; width: 32px; height: 32px; flex-shrink: 0; border-radius: 9px; background: var(--wao-primary-soft); color: var(--wao-area-growth); }
.important-date-copy { display: block; min-width: 0; flex: 1; }
.important-date-copy b, .important-date-copy small, .important-date-copy em { display: block; }
.important-date-copy b { color: var(--wao-text-1); font-size: var(--wao-font-help); }
.important-date-copy small { margin-top: 3px; color: var(--wao-text-3); font-size: var(--wao-font-caption); }
.important-date-copy em { margin-top: 4px; overflow: hidden; color: var(--wao-text-3); font-size: var(--wao-font-caption); font-style: normal; text-overflow: ellipsis; white-space: nowrap; }
.important-date-delete { width: 42px; flex-shrink: 0; border: 0; border-left: 1px solid var(--wao-divider); background: transparent; color: var(--wao-text-weak); cursor: pointer; }
.important-date-delete:hover { background: var(--wao-danger-bg); color: var(--wao-danger); }
.important-date-delete:disabled { cursor: not-allowed; opacity: .6; }
.important-date-empty { display: flex; min-height: 240px; align-items: center; justify-content: center; flex-direction: column; gap: 7px; color: var(--wao-text-weak); text-align: center; }
.important-date-empty > i { font-size: 34px; color: #d0527f; }
.important-date-empty b { color: var(--wao-text-2); font-size: var(--wao-font-body); }
.important-date-empty span { font-size: var(--wao-font-caption); }
.important-date-empty button { margin-top: 8px; }
.calendar-search { position: relative; width: min(240px, 100%); height: 30px; }
.calendar-search > i { position: absolute; z-index: 1; left: 9px; top: 7px; color: var(--wao-text-weak); }
.calendar-search > input { width: 100%; height: 30px; padding: 0 9px 0 28px; border: 1px solid var(--wao-line-control); border-radius: 8px; background: var(--wao-bg-card); color: var(--wao-text-1); }
.calendar-search-results { position: absolute; z-index: 20; top: 35px; right: 0; width: min(420px, calc(100vw - 28px)); max-height: 360px; overflow: auto; padding: 5px; border: 1px solid var(--wao-line); border-radius: 10px; background: var(--wao-bg-card); box-shadow: var(--wao-shadow-modal); }
.calendar-search-results button { display: grid; grid-template-columns: 84px 1fr; gap: 8px; width: 100%; padding: 8px; border: 0; border-radius: 7px; background: transparent; color: var(--wao-text-2); text-align: left; cursor: pointer; }
.calendar-search-results button:hover { background: var(--wao-bg-hover); }
.calendar-search-results b, .calendar-search-results small { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.calendar-search-results b { font-size: var(--wao-font-body); }.calendar-search-results small, .search-result-date { color: var(--wao-text-3); font-size: var(--wao-font-caption); }
.calendar-search-empty { padding: 16px; color: var(--wao-text-3); font-size: var(--wao-font-help); text-align: center; }
.create-choice-modal, .search-preview-modal { min-width: 0; }
.create-choice-grid { display: grid; grid-template-columns: 1fr 1fr; gap: var(--wao-space-2); padding: var(--wao-space-1) var(--wao-space-3) var(--wao-space-3); }
.create-choice-grid button { display: grid; justify-items: start; gap: var(--wao-space-1); padding: var(--wao-space-2); border: 1px solid var(--wao-line); border-radius: var(--wao-radius-control); background: var(--wao-bg-card); color: var(--wao-text-2); text-align: left; cursor: pointer; }
.create-choice-grid button:hover { border-color: var(--wao-primary); background: var(--wao-primary-soft); }
.create-choice-grid i { font-size: var(--wao-font-title); color: var(--wao-primary-text); }.create-choice-grid b { font-size: var(--wao-font-body); }.create-choice-grid span { color: var(--wao-text-3); font-size: var(--wao-font-help); line-height: 1.55; }
.search-preview-modal .holiday-facts { margin: var(--wao-space-1) var(--wao-space-3) var(--wao-space-3); }
.search-preview-modal dd { min-width: 0; overflow-wrap: anywhere; }
.calendar-type-switch { display: inline-flex; width: fit-content; padding: 2px; border: 1px solid var(--wao-line-control); border-radius: 8px; background: var(--wao-bg-card); }
.calendar-type-switch button { min-width: 90px; height: 30px; border: 0; border-radius: 6px; background: transparent; color: var(--wao-text-3); cursor: pointer; }
.calendar-type-switch button.on { background: var(--wao-primary); color: #fff; }
.notification-type { opacity: 1; }.notification-type button { min-width: 110px; }
.lunar-date-fields { display: grid; grid-template-columns: 1.2fr 1fr 1fr auto; align-items: end; gap: 8px; }
.lunar-leap-toggle { display: inline-flex; height: 36px; align-items: center; gap: 5px; color: var(--wao-text-2); font-size: 12px; }
.date-conversion { display: flex; align-items: center; gap: 6px; min-height: 34px; padding: 7px 10px; border-radius: 8px; background: var(--wao-primary-soft); color: var(--wao-primary-text); font-size: var(--wao-font-caption); }
.date-conversion.error { background: var(--wao-danger-bg); color: var(--wao-danger); }
.field-error { color: var(--wao-danger) !important; }.field-error button { padding: 0; border: 0; background: transparent; color: var(--wao-primary-text); cursor: pointer; }
@container app-main (max-width: 640px) {
  .cal { padding-inline: 12px; }
  .calendar-visibility { flex-basis: 100%; }
  .cal-heading-row { position: relative; }
  .calendar-menu { position: static; }
  .calendar-menu-popover { top: calc(100% + 6px); left: 0; right: auto; width: 100%; box-sizing: border-box; max-height: 60dvh; overflow-y: auto; }
  .calendar-search { width: 100%; }
}
@media (max-width: 640px) {
  .holiday-modal-body { padding-inline: 14px; }
  .holiday-facts div { grid-template-columns: 58px 1fr; }
  .holiday-reminder-form .work-schedule-field { grid-template-columns: 1fr; }
  .important-date-body { padding-inline: 14px; }
  .important-date-reminder-fields { grid-template-columns: 1fr; }
  .important-date-list-head { align-items: flex-start; }
  .important-date-list-head span { max-width: 190px; }
  .create-choice-grid { grid-template-columns: 1fr; }
  .lunar-date-fields { grid-template-columns: 1fr 1fr; }
}
/* 月视图均分剩余高度；时间轴只由 cal-card 滚动。 */
.cal-month .cal-card { display: flex; flex-direction: column; overflow: hidden; }
.cal-head, .dows { flex-shrink: 0; }
.cal-head { gap: 12px; flex-wrap: wrap; padding: 12px 16px; }
.cal-month .week { flex: 1; min-height: 0; }
.cal-month .day { min-height: 0; display: flex; flex-direction: column; padding: 4px 6px; }
.cal-month .day-events { min-height: 0; overflow-y: auto; }
.cal-month .day-heading, .cal-month .work-week-mark, .cal-month .day-events > * { flex-shrink: 0; }
.cal-heading-row { gap: 9px; }
.cal-heading-row > .spacer { min-width: 0; }
.member-calendar { max-width: 190px; }
.member-calendar select { min-width: 0; width: 100%; }
.date-navigation { display: flex; align-items: center; flex-shrink: 0; border: 1px solid var(--wao-line-control); border-radius: 8px; }
.date-navigation button { border: 0; }
.day-records-btn { flex-shrink: 0; padding: 5px; background: transparent; color: var(--wao-text-2); white-space: nowrap; font-size: 11px; cursor: pointer; }
.date-picker { width: 122px; height: 28px; padding: 0 3px; border: 0; color: var(--wao-text-2); background: transparent; font: inherit; font-size: var(--wao-font-caption); }
.calendar-search { flex: 0 0 30px; width:30px; }
.search-toggle { position: relative; z-index: 2; width: 30px; height: 30px; border: 1px solid var(--wao-line-control); border-radius: 8px; background: var(--wao-bg-card); color: var(--wao-text-2); cursor: pointer; }
.calendar-search > input { position: absolute; z-index: 1; right: 0; top: 0; width: 100%; opacity: 0; pointer-events: none; }
.calendar-search:hover > input, .calendar-search:focus-within > input, .calendar-search.expanded > input { width: min(300px, calc(100vw - 64px)); opacity: 1; pointer-events: auto; padding-left: 10px; padding-right: 36px; box-shadow: var(--wao-shadow-modal); }
.attendance-sidebar { position:absolute; inset:0 0 0 auto; width:min(380px,100%); z-index:18; box-shadow:var(--wao-shadow-modal); min-height: 0; border: 1px solid var(--wao-line); border-radius: 12px; background: var(--wao-bg-card); display: flex; flex-direction: column; overflow: hidden; }
.attendance-sidebar.folded { display:none; }
.attendance-sidebar-content > .attendance-resync { margin:0 var(--wao-space-2) var(--wao-space-1); }
.attendance-sidebar-toggle { display: flex; align-items: center; gap: 8px; flex-shrink: 0; width: 100%; min-height: 38px; padding: 8px 10px; border: 0; background: transparent; color: var(--wao-text-2); cursor: pointer; }
.attendance-sidebar-toggle > i:last-child { margin-left: auto; }

.attendance-sidebar-content { min-height: 0; overflow-y: auto; }
.attendance-sidebar :deep(.attendance-panel) { grid-template-columns: minmax(0, 1fr); }
.attendance-sidebar :deep(.attendance-metrics), .attendance-sidebar :deep(.attendance-actions), .attendance-sidebar :deep(.attendance-goals), .attendance-sidebar :deep(.attendance-weeks) { grid-column: 1; grid-row: auto; }
.attendance-sidebar :deep(.attendance-goals), .attendance-sidebar :deep(.attendance-weeks) { grid-template-columns: 1fr; }
.attendance-sidebar :deep(.attendance-metrics) { gap: 14px; }
.attendance-sidebar :deep(.attendance-actions) { flex-wrap: wrap; }
.attendance-sidebar :deep(.attendance-history) { flex-wrap: wrap; }
@media (max-width: 1100px) {
  .cal-head .legend { display: none; }
}
@container app-main (max-width: 900px) {
  .cal-month .day { padding: 3px; }
}
@container app-main (max-width: 640px) {
  .calendar-search { position: static; }
  .calendar-search > input { top: calc(100% + 6px); right: 0; }
  .calendar-search:hover > input, .calendar-search:focus-within > input, .calendar-search.expanded > input { width: 100%; padding-right: 10px; }
  .calendar-search-results { top: calc(100% + 40px); width: 100%; right: 0; box-sizing: border-box; }
}
.calendar-scroll-hint { display: none; }
.cal-month .cal-card { overflow: hidden; }
.cal-month .week { flex: 1; min-height: 0; }
.cal-month .day { min-height: 0; }
@container app-main (max-width: 640px) {
  .cal { overflow-y: auto; }
  .cal-top { flex-shrink: 0; }
  .cal-body { flex: 1 0 420px; min-height: 420px; }
  .cal-month .dows, .cal-month .week { min-width: 490px; }
  .cal-month .day-heading:has(.day-attendance) { gap:0; }
  .cal-month .week { flex: 0 0 auto; min-height: 96px; }
  .calendar-scroll-hint { display: block; color: var(--wao-text-3); font-size: var(--wao-font-help); font-weight: 400; }
}
@container app-main (max-width: 900px) {
  .cal-body.has-planner { flex-direction: column; overflow: auto; }
  .cal-body.has-planner .cal-card { flex: 1 0 400px; max-height: 70dvh; }
}
@container app-main (max-width: 640px) {
  .cal-body.has-planner { flex: 0 0 auto; min-height: 0; overflow: visible; }
  .cal-month .cal-card { overflow: auto; }
  .calendar-search { position: static; }
  .calendar-search > input { top: calc(100% + 6px); right: 0; }
  .calendar-search:hover > input, .calendar-search:focus-within > input, .calendar-search.expanded > input { width: 100%; padding-right: 10px; }
  .calendar-search-results { top: calc(100% + 40px); width: 100%; right: 0; box-sizing: border-box; }
}
.schedule-feedback { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; padding: 8px 12px; background: var(--wao-bg-soft); font-size: var(--wao-font-help); }
.schedule-feedback button { border: 1px solid var(--wao-border); border-radius: 6px; background: var(--wao-bg); padding: 5px 8px; cursor: pointer; }

/* 折叠只影响布局，不修改已保存的显示偏好。 */
.completed-toggle { flex: 0 0 88px; border: 1px solid var(--wao-line-control); }
.calendar-auxiliary { margin-block:var(--wao-space-1); }
.agenda-sidebar .calendar-auxiliary .calendar-visibility { display:grid; grid-template-columns:1fr 1fr; width:100%; }
.calendar-auxiliary > summary { display: flex; align-items: center; gap: 6px; width: fit-content; min-height: 30px; color: var(--wao-text-3); font-size: var(--wao-font-help); cursor: pointer; list-style: none; }
.calendar-auxiliary > summary::-webkit-details-marker { display: none; }
.calendar-auxiliary[open] > summary i { transform: rotate(180deg); }
.auxiliary-status { color: var(--wao-text-3); font-size: var(--wao-font-help); }
.calendar-auxiliary-content { padding: 6px 0; }
.calendar-auxiliary .calendar-visibility { width: min(380px, 100%); box-sizing: border-box; }
.calendar-auxiliary > summary:focus-visible, .event:focus-visible, .timeline-event:focus-visible, .all-day-strip button:focus-visible { outline: 2px solid var(--wao-primary); outline-offset: 2px; }
.event.task-execution, .all-day-strip .task-execution { border-left: 3px solid #6957E6; background: color-mix(in srgb, #6957E6 10%, var(--wao-bg-card)); color: var(--wao-text-2); }
.event.task-deadline, .all-day-strip .task-deadline { border-left: 3px dashed #B9821F; background: color-mix(in srgb, #B9821F 12%, var(--wao-bg-card)); color: var(--wao-text-2); }
.timeline-event.task-deadline { border-left-style: dashed; }
@media (max-width: 600px) {
  .calendar-auxiliary > summary, .calendar-visibility-toggle { min-height: 40px; }
  .calendar-auxiliary .calendar-visibility { flex-wrap: wrap; }
  .calendar-visibility-toggle { flex-basis: 140px; }
  .completed-toggle { flex-basis: 88px; }
}
@container app-main (max-width:1100px) { .cal-head .legend { display:none; } }
.timeline-locate { display:flex; align-items:center; gap:var(--wao-space-1); margin-left:auto; }
@container app-main (max-width:640px) {
  .cal-head { padding:8px; gap:6px; }
  .timeline-locate { gap:0; }
}
.calendar-menu-popover .mobile-day-records { display: none; }
@container app-main (max-width: 640px) {
  /* 三行保留主要操作；次要入口收进原有菜单，给日程内容留出高度。 */
  .cal-top { gap: var(--wao-space-1); padding: var(--wao-space-1); }
  .cal-heading-row { display: grid; grid-template-columns: 88px minmax(0, 1fr) 44px 44px; gap: calc(var(--wao-space-1) / 2); }
  .cal-heading-row > .spacer { display: none; }
  .cal-heading-row > .holiday-status,
  .cal-heading-row > .weather-visibility-retry { grid-column: 1 / -1; min-height: 44px; }
  .view-switch { grid-row: 1; grid-column: 1 / 3; min-width: 0; padding: 0; }
  .view-switch button { flex: 1; min-width: 0; min-height: 44px; padding: 0; }
  .planner-toggle { grid-row: 1; grid-column: 3; min-height: 44px; padding-inline: 0; }
  .calendar-create { grid-row: 1; grid-column: 4; min-height: 44px; padding-inline: 0; }
  .calendar-create > span { display: none; }
  .date-navigation { grid-row: 2; grid-column: 1 / -1; display: grid; grid-template-columns: 44px minmax(0, 1fr) 44px 44px; width: 100%; min-width: 0; box-sizing: border-box; }
  .date-navigation .nav-btn, .date-navigation .today-btn { width: 44px; height: 44px; padding: 0; }
  .date-picker { min-width: 0; width: 100%; height: 44px; box-sizing: border-box; font-size: var(--wao-font-reading); }
  .date-navigation .day-records-btn { display: none; }
  .completed-toggle { min-height: 44px; }
  .member-calendar { min-width: 0; max-width: 100%; height: 44px; padding-inline: calc(var(--wao-space-1) / 2); box-sizing: border-box; }
  .member-calendar select { max-width: 100%; height: 100%; font-size: var(--wao-font-reading); }
  .calendar-search { width: 44px; height: 44px; }
  .search-toggle { width: 44px; height: 44px; }
  .calendar-search > input { height: 44px; font-size: var(--wao-font-reading); }
  .calendar-search-results { top: calc(100% + 54px); }
  .cal-heading-row > [aria-label="日程侧栏"] { grid-row:1; grid-column:3; padding:0; min-height:44px; }
  .cal-heading-row .new-agenda { grid-row:3; grid-column:1 / 4; min-height:44px; white-space:nowrap; }
  .calendar-settings-menu { grid-row: 3; grid-column: 4; }
  .calendar-settings-menu > summary { width: 44px; height: 44px; justify-content: center; padding: 0; box-sizing: border-box; }
  .calendar-settings-menu > summary span { display: none; }
  .calendar-menu-popover .mobile-day-records { display: grid; }
  .calendar-auxiliary { margin-top: 0; }
  .calendar-auxiliary > summary { min-height: 44px; width: 100%; flex-wrap: wrap; }
}

.agenda-sidebar-pane { position:relative; flex:none; display:flex; min-height:0; border-right:1px solid var(--wao-line); background:var(--wao-bg-sub); }
.agenda-sidebar { flex:1; width:100%; min-width:0; padding:12px; overflow:auto; background:var(--wao-bg-sub); }
.source-heading { font-size:var(--wao-font-caption); font-weight:600; color:var(--wao-text-3); padding:2px 2px 4px; }
.source-check { display:flex; align-items:center; gap:7px; padding:4px 4px; border-radius:var(--wao-radius-control); cursor:pointer; font-size:var(--wao-font-help); color:var(--wao-text-2); }
.source-check:hover { background:var(--wao-bg-hover); }
.source-dot { width:8px; height:8px; border-radius:50%; flex:none; }
.source-dot.dot-personal { background:var(--wao-primary); }
.source-dot.dot-external { background:var(--wao-success); }
.source-dot.dot-tasks { background:var(--wao-area-career); }
.source-dot.dot-deadline { background:var(--wao-warning); }
.source-dot.dot-dates { background:var(--wao-danger); }
.source-dot.dot-other { background:var(--wao-text-3); }
.local-sync-hint { display:inline-flex; align-items:center; gap:6px; margin-top:4px; padding:5px 8px; border:1px solid var(--wao-line); border-radius:var(--wao-radius-control); background:var(--wao-bg-card); color:var(--wao-text-3); font-size:var(--wao-font-caption); cursor:pointer; }
.local-sync-hint:hover { background:var(--wao-bg-hover); color:var(--wao-text); }
.rhythm-check { display:flex; align-items:center; gap:6px; margin-top:8px; font-size:var(--wao-font-help); color:var(--wao-text-2); cursor:pointer; }
.aux-links { display:grid; gap:4px; margin-top:8px; }
.now-line::before { content:''; position:absolute; left:-4px; top:-5px; width:8px; height:8px; border-radius:50%; background:var(--wao-danger); }
.agenda-sidebar .calendar-search, .agenda-sidebar .calendar-search > input { position:relative; top:0; right:auto; width:100%; opacity:1; pointer-events:auto; }
.agenda-sidebar .calendar-search > input, .agenda-sidebar .calendar-search:focus-within > input, .agenda-sidebar .calendar-search:hover > input { padding-inline:32px 8px; box-shadow:none; }
.agenda-sidebar .calendar-search .search-toggle { position:absolute; left:0; border:none; background:transparent; }
.agenda-sidebar .calendar-search-results { top:34px; width:100%; left:0; }
.agenda-sidebar :deep(.calendar-task-planner) { width:100%; padding:var(--wao-space-1) 0; border:none; max-height:none; }
.source-list { display:grid; gap:var(--wao-space-1); margin:var(--wao-space-2) 0; padding:var(--wao-space-2) 0; border-block:1px solid var(--wao-divider); font-size:var(--wao-font-body); }
.source-list label { display:flex; gap:var(--wao-space-1); align-items:center; }
.source-list input { accent-color:var(--wao-primary); }
.source-list button { justify-self:start; }
.day-heading .day-num { border:0; cursor:pointer; font-size:var(--wao-font-body); font-weight:600; }
.lunar { margin-left:auto; font-size:var(--wao-font-caption); color:var(--wao-text-3); white-space:nowrap; }
.cal-month .event { background:transparent; height:20px; padding:0 2px; }
.cal-month .event:hover { background:var(--wao-bg-hover); }
.cal-month .ev-dot { border-radius:50%; }
.ev-time { color:var(--wao-text-2); }
.past { opacity:.65; }
.cal-month .week { grid-template-columns:repeat(7,minmax(0,1fr)); }
.cal-month .day { min-width:0; container: agenda-date / inline-size; }
@container agenda-date (max-width: 110px) {
  .day-heading:has(.day-attendance) .lunar, .event .ev-time { display:none; }
  .cal-month .event { gap:2px; padding-inline:0; }
}
.week-date { cursor:pointer; }
.time-slot { border-top-color:var(--wao-divider); }
.time-slot::after { content:''; position:absolute; top:50%; width:100%; left:0; border-top:1px dashed var(--wao-divider-2); pointer-events:none; }
.timeline-event[data-short=true] { display:flex; align-items:center; gap:4px; white-space:nowrap; }
.timeline-event { container: agenda-event / inline-size; }
.timeline-event[data-short=true] b { flex-shrink:0; }
@container agenda-event (max-width: 125px) {
  .timeline-event[data-short=true] b, .timeline-event b time { display:none; }
}
.duration-grip { position:absolute; height:7px; bottom:0; left:0; right:0; cursor:ns-resize; touch-action:none; }
.duration-grip:hover { background:var(--wao-primary-line); }
.now-line,.resize-mark { position:absolute; inset-inline:0; z-index:4; border-top:2px solid var(--wao-danger); color:var(--wao-danger-strong); pointer-events:none; font-size:var(--wao-font-caption); }
.now-line time { position:absolute; right:0; bottom:0; background:var(--wao-bg-card); }
.resize-mark { border-color:var(--wao-primary); color:var(--wao-primary-text); }
.rhythm-bg { position:absolute; inset-inline:0; pointer-events:none; background:var(--wao-primary-tint); border-left:2px dashed var(--wao-primary-line); }
.rhythm-bg button { pointer-events:auto; position:absolute; right:1px; max-width:100%; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; cursor:pointer; border:0; color:var(--wao-text-3); background:transparent; font-size:var(--wao-font-caption); }
.meeting-preview { padding:var(--wao-space-3); overflow-wrap:anywhere; }
.cal .cal-body { position:relative; gap:0; margin-top:0; }
.cal .cal-card { border-radius:0; border:0; }
.cal .cal-head { padding:var(--wao-space-1) var(--wao-space-2); }
.cal .cal-head .legend { display:none; }
@container app-main (max-width: 960px) {
  .cal .agenda-sidebar-pane { position:absolute; inset:0 auto 0 0; width:min(290px,90%) !important; z-index:16; box-shadow:var(--wao-shadow-modal); }
  .cal .agenda-sidebar-pane :deep(.pane-resize-handle) { display:none; }
  .cal .cal-body.has-planner { flex:1 0 420px; flex-direction:row; overflow:hidden; }
  .cal .cal-body.has-planner .cal-card { flex:1; max-height:none; }
  .cal .source-list label, .cal .moka-entry, .attendance-sidebar-toggle { min-height:44px; }
  .agenda-sidebar .planner-toggle { padding-inline:var(--wao-space-2); }
  .agenda-sidebar :deep(.mini-grid button) { width:100%; min-height:36px; }
  .agenda-sidebar :deep(.mini-head button) { min-width:44px; min-height:44px; }
}
</style>
