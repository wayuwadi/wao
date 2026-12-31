<script setup lang="ts">
import { confirmDialog } from '@/composables/confirmAction'
import AgendaEditor from '@/components/calendar/AgendaEditor.vue'
import AgendaSources from '@/components/calendar/AgendaSources.vue'
import AgendaMiniMonth from '@/components/calendar/AgendaMiniMonth.vue'
import { useAgenda } from '@/composables/useAgenda'
import { agendaDays, atMinute, lunarFullLabel, lunarLabel, moveAgenda, newAgenda, overlaps, type BusySlot, type ExternalMeeting } from '@/utils/agenda'
import { allProviders, type AgendaItem, type Mutation } from '@/api/agenda'
import { fetchWorkdayRhythm } from '@/api/workdayRhythm'
import type { WorkdayRhythmBlock } from '@/utils/workdayRhythm'
import { nowIso } from '@/utils/time'
import CalendarTaskPlanner from '@/components/calendar/CalendarTaskPlanner.vue'
import CountdownsView from '@/views/CountdownsView.vue'
import WaoButton from '@/components/ui/WaoButton.vue'
import WaoPopover from '@/components/ui/WaoPopover.vue'
import WaoSwitch from '@/components/ui/WaoSwitch.vue'
import TimeAnchorSettingsModal from '@/components/calendar/TimeAnchorSettingsModal.vue'
import { useTimeAnchorsStore } from '@/stores/timeAnchors'
import {
  activeAnchorsForDate,
  anchorRelativeDescription,
  anchorScheduleSummary,
  anchorToneCssVars,
  computeTimelineAnchorLayout,
  dismissedAnchorsForDate,
  parseTimeMinutes,
  summarizeTimeAnchorsMenuCaption,
  type TimeAnchor,
} from '@/utils/timeAnchors'
import PaneResizeHandle from '@/components/ui/PaneResizeHandle.vue'
import { vScrollIndicator } from '@/utils/scrollbar'
import {
  layoutTimelineEvents,
  scheduleAtTime,
  timelineEventBoxStyle,
  validateSchedule,
  type TimelineEventLayout,
} from '@/utils/calendarPlanning'
import { isTaskFinished } from '@/utils/projectCompletion'
import { moveTaskSchedule, sameSchedule, scheduleSnapshot, taskCalendarEntries, type TaskSchedule } from '@/utils/taskSchedule'
import { useTaskViewMemory, useTaskScrollMemory } from '@/composables/taskViewMemory'
import { useNarrowWorkspace } from '@/composables/viewport'
import { useOverlayDismiss } from '@/composables/overlayDismiss'
import { createVisibilityPoller } from '@/composables/visibilityPolling'
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useDataStore } from '@/stores/data'
import type { Task } from '@/types'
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
  meeting?: ExternalMeeting
  source?: string
  externalSourceIds?: string[]
  externalSourceColors?: Record<string, string>
  date: string
  title: string
  tooltip?: string
  dueSameDay?: boolean
  color: string
  completed?: boolean
  time?: string
  endTime?: string
  taskId?: string
  deadline?: boolean
  holidayDayType?: HolidayDayType
  holiday?: HolidayEvent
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
const timeAnchors = useTimeAnchorsStore()
const showTimeAnchorsConfig = ref(false)
const timeAnchorEditId = ref<string | null>(null)
const activeAnchorPopover = ref<{ anchor: TimeAnchor; dayIso: string; anchorEl: HTMLElement } | null>(null)
const hoveredEventRange = ref<{ dayIso: string; startMin: number; endMin: number } | null>(null)

const timeAnchorsMenuCaption = computed(() =>
  summarizeTimeAnchorsMenuCaption(timeAnchors.config, timeAnchors.loadError, timeAnchors.loading),
)
const dismissedTodayAnchors = computed(() =>
  agendaOwner.value ? dismissedAnchorsForDate(timeAnchors.config, data.today) : [],
)

function openTimeAnchorsConfig(expandId: string | null = null, event?: Event) {
  ;(event?.currentTarget as HTMLElement | null)?.closest('details')?.removeAttribute('open')
  activeAnchorPopover.value = null
  timeAnchorEditId.value = expandId
  showTimeAnchorsConfig.value = true
}

function openAnchorPopover(anchor: TimeAnchor, dayIso: string, event: Event) {
  const el = event.currentTarget as HTMLElement | null
  if (!el) return
  if (
    activeAnchorPopover.value &&
    activeAnchorPopover.value.anchor.id === anchor.id &&
    activeAnchorPopover.value.dayIso === dayIso
  ) {
    activeAnchorPopover.value = null
    return
  }
  activeAnchorPopover.value = { anchor, dayIso, anchorEl: el }
}

async function dismissAnchorToday(anchorId: string) {
  activeAnchorPopover.value = null
  await timeAnchors.dismissForDate(anchorId, data.today)
}

async function restoreDismissedTodayAnchors() {
  await timeAnchors.restoreDismissedForDate(data.today)
}

function dayAnchorList(dateIso: string): TimeAnchor[] {
  if (!agendaOwner.value) return []
  return activeAnchorsForDate(timeAnchors.config, {
    dateIso,
    todayIso: data.today,
    holidays: holidayEvents.value,
    workSchedule: workSchedule.value,
    attendanceStatus: dayAttendance(dateIso).status,
    isOwner: Boolean(agendaOwner.value),
    localVisible: timeAnchors.localVisible,
  })
}

const timelineAnchorLayouts = computed(() => {
  const map = new Map<string, ReturnType<typeof computeTimelineAnchorLayout>>()
  if (!agendaOwner.value || (viewMode.value !== 'day' && viewMode.value !== 'week')) return map
  const compactColumn = viewMode.value === 'week'
  for (const day of timelineDays.value) {
    const anchors = dayAnchorList(day.iso)
    const occupiedRanges = compactColumn
      ? day.items.filter(isTimelineEventVisible).map((ev) => {
          const r = visibleEventRange(ev)
          return { startMin: r.start, endMin: r.end }
        })
      : undefined
    map.set(
      day.iso,
      computeTimelineAnchorLayout(anchors, {
        hourPx: hourPx.value,
        timelineStartMin: TIMELINE_START_MIN,
        timelineEndMin: TIMELINE_END_MIN,
        isToday: day.isToday,
        nowMinutes: nowMinutes.value,
        showNowLine: showNowLine.value,
        compactColumn,
        occupiedRanges,
      }),
    )
  }
  return map
})

function isAnchorOverlappedByHoveredEvent(dayIso: string, anchorMin: number): boolean {
  const hovered = hoveredEventRange.value
  if (!hovered || hovered.dayIso !== dayIso) return false
  return anchorMin >= hovered.startMin - 20 && anchorMin <= hovered.endMin + 20
}

function onTimelineEventMouseEnter(event: CalEvt) {
  const range = visibleEventRange(event)
  hoveredEventRange.value = { dayIso: event.date, startMin: range.start, endMin: range.end }
}

function onTimelineEventMouseLeave() {
  hoveredEventRange.value = null
}

const dayInspectorAnchors = computed(() => {
  const day = dayInspectorDay.value
  if (!day || !agendaOwner.value) return []
  return dayAnchorList(day.iso)
})

async function scrollToAnchorTime(hhmm: string) {
  const mins = parseTimeMinutes(hhmm)
  if (mins === null) return
  if (viewMode.value !== 'week' && viewMode.value !== 'day') viewMode.value = 'day'
  await nextTick()
  const card = calendarRoot.value?.querySelector<HTMLElement>('[data-task-scroll="calendar-content"]')
  if (!card) return
  const targetMin = Math.max(TIMELINE_START_MIN, mins - 60)
  const fitsWithoutScroll = card.clientHeight > 0 && card.scrollHeight <= card.clientHeight + 1
  card.scrollTop = fitsWithoutScroll ? 0 : timelinePosition(card, targetMin)
  rememberCalendarScroll.rememberElement(card)
}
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

let workScheduleLoadSeq = 0

async function loadWorkSchedule() {
  const owner = sources.owner
  if (!owner) return
  const seq = ++workScheduleLoadSeq
  workScheduleLoading.value = true
  workScheduleLoadError.value = ''
  try {
    const saved = await fetchAlternateWorkWeek(data.today)
    if (seq !== workScheduleLoadSeq || owner !== sources.owner) return
    workSchedule.value = saved
    if (showWorkScheduleConfig.value && !localStorage.getItem(workScheduleDraftKey.value)) {
      copyWorkSchedule(workScheduleDraft, workSchedule.value)
    }
  } catch (error) {
    if (seq === workScheduleLoadSeq && owner === sources.owner) workScheduleLoadError.value = error instanceof Error ? error.message : '读取大小周配置失败'
  } finally {
    if (seq === workScheduleLoadSeq && owner === sources.owner) workScheduleLoading.value = false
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
  if (workScheduleSaving.value) return
  const owner = sources.owner
  workScheduleSaving.value = true
  workScheduleSaveError.value = ''
  try {
    const saved = await saveAlternateWorkWeek({ ...workScheduleDraft })
    if (!owner || owner !== sources.owner) return
    workSchedule.value = saved
    copyWorkSchedule(workScheduleDraft, saved)
    localStorage.removeItem(workScheduleDraftKey.value)
    showWorkScheduleConfig.value = false
    const info = workWeekForDate(data.today, saved)
    toast(info ? `大小周已保存：本周是${info.label}（${info.restLabel}）` : '大小周已关闭', 'ri-calendar-check-line')
  } catch (error) {
    if (owner === sources.owner) workScheduleSaveError.value = error instanceof Error ? error.message : '保存大小周配置失败'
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

const showReadings = computed(() => weather.loaded && weather.prefs.readingsVisible && calendarMemberId.value === session.userId)
const readings = computed(() => showReadings.value ? sources.readings.get(visibleDates.value) : undefined)
const calendarReadings = computed(() => readings.value?.data ?? [])
const readingsError = computed(() => readings.value?.error || '')

function loadRoutineDates() { return sources.dateRecords.read(visibleDates.value) }
function loadHolidays() { return sources.holidays.read(holidayRange.value) }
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
  void sources.dateRecords.read(visibleDates.value, warmReadAge)
}, { immediate: true })
watch([() => visibleDates.value.from, () => visibleDates.value.to, showReadings, () => sources.owner], () => {
  if (showReadings.value) void sources.readings.read(visibleDates.value, warmReadAge)
}, { immediate: true })

const calendarPoller = createVisibilityPoller(() => Promise.all([
  sources.holidays.read(holidayRange.value, 60_000),
  sources.dateRecords.read(visibleDates.value, 60_000),
  showReadings.value ? sources.readings.read(visibleDates.value, warmReadAge) : undefined,
  attendanceMode.value && calendarMemberId.value === session.userId
    ? sources.attendance.read(attendanceRange.value, warmReadAge) : undefined,
]), () => 60_000)

onMounted(() => {
  void loadWorkSchedule()
  void loadHolidaySettings()
  void timeAnchors.load()
  calendarPoller.start(false)
})
onBeforeUnmount(() => {
  workScheduleLoadSeq++
  holidaySettingsLoadSeq++
  calendarPoller.stop()
})
watch(() => sources.owner, () => {
  selectedAttendanceDate.value = null
  legacyDateManager.value = false
  showHolidaySettings.value = false
  activeHoliday.value = null
  holidaySettings.value = null
  workSchedule.value = defaultAlternateWorkWeek(data.today)
  showWorkScheduleConfig.value = false
  showTimeAnchorsConfig.value = false
  timeAnchorEditId.value = null
  activeAnchorPopover.value = null
  hoveredEventRange.value = null
  void loadWorkSchedule()
  void loadHolidaySettings()
  void timeAnchors.load(true)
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
  if (attendanceMode.value) items.push({ label: '我的考勤', color: '#2C8A5B' })
  return items
})

// ---------- 事件合并、已完成显隐与搜索 ----------
const showCompletedTasks = ref(true)
const planner = ref<InstanceType<typeof CalendarTaskPlanner>>()
const plannerOpen = computed({get:()=>calendarMemory.value.plannerOpen,set:value=>{calendarMemory.value.plannerOpen=value}})
const plannerIdentity = computed(() => [session.account?.accountId ?? '',session.userId,calendarMemberId.value].join(':'))
const belongsToCalendarMember = (task: Task) =>
  task.owner === calendarMemberId.value || (!task.project && !!task.sharedMembers?.includes(calendarMemberId.value))
const planningTasks = computed(() => data.tasks.filter(task => belongsToCalendarMember(task) && task.status !== '已放弃' && task.workItemType !== 'note' && !isTaskFinished(task)))
async function editCalendarTask(id: string) { sidebarOpen.value=true; plannerOpen.value = true; await nextTick(); await planner.value?.editTask(id) }

const agendaOwner = computed(() => calendarMemberId.value === session.userId ? session.readOwner || '' : '')
const {
  items: personal,
  editing,
  preview,
  manageFeeds,
  meetings,
  error: agendaError,
  loading: agendaLoading,
  feedsLoading,
  feedback,
  saving,
  incomplete,
  unavailable,
  feeds,
  feedErrors,
  feedsNotice,
  hasFeedError,
  serverFeedsUnsupported,
  hasMacCalendar,
  macAuthStatus,
  macCalendars,
  macSelections,
  macSyncing,
  macSyncStatus,
  macError,
  refresh,
  refreshFeeds,
  refreshMacAuthAndCalendars,
  requestMacCalendarPermission,
  openMacCalendarSystemSettings,
  refreshMacCalendarEvents,
  saveMacSelections,
  addExternalFeed,
  editExternalFeed,
  removeExternalFeed,
  mutate,
  undo,
  rollback,
} = useAgenda(agendaOwner, visibleDates)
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
  tasks: '待办执行',
  deadline: '任务截止',
}))
const enabledExternalFeeds = computed(() => feeds.value.filter((f) => f.enabled !== false))
interface ExternalAccountGroup {
  key: string
  label: string
  color: string
  feedIds: string[]
  title: string
}
function externalAccountLabel(feed: { accountName?: string | null; name: string }): string {
  const raw = feed.accountName?.trim() || ''
  if (!raw) return feed.name
  if (/feishu|lark/i.test(raw)) return '飞书'
  return raw
}
const externalAccountGroups = computed<ExternalAccountGroup[]>(() => {
  const map = new Map<string, { label: string; color: string; hasPrimaryColor: boolean; feedIds: string[]; subNames: string[]; rawAccounts: string[] }>()
  const secondaryPattern = /节假|holiday|birthday|生日/i
  for (const feed of enabledExternalFeeds.value) {
    const label = externalAccountLabel(feed)
    const key = label.toLocaleLowerCase()
    const isPrimary = !secondaryPattern.test(feed.name)
    const existing = map.get(key)
    if (!existing) {
      map.set(key, {
        label,
        color: feed.color,
        hasPrimaryColor: isPrimary,
        feedIds: [feed.id],
        subNames: [feed.name],
        rawAccounts: feed.accountName?.trim() ? [feed.accountName.trim()] : [],
      })
    } else {
      existing.feedIds.push(feed.id)
      if (!existing.subNames.includes(feed.name)) existing.subNames.push(feed.name)
      if (!existing.hasPrimaryColor && isPrimary) {
        existing.color = feed.color
        existing.hasPrimaryColor = true
      }
      const raw = feed.accountName?.trim()
      if (raw && !existing.rawAccounts.includes(raw)) existing.rawAccounts.push(raw)
    }
  }
  return Array.from(map.entries()).map(([key, item]) => ({
    key,
    label: item.label,
    color: item.color,
    feedIds: item.feedIds,
    title: `${item.rawAccounts[0] || item.label}（${item.subNames.join('、')}）`,
  }))
})
function isExternalGroupVisible(group: ExternalAccountGroup): boolean {
  const hidden = hiddenSources.value.hidden
  return group.feedIds.some((id) => !hidden.includes(`ext:${id}`))
}
function toggleExternalGroup(group: ExternalAccountGroup) {
  const keys = group.feedIds.map((id) => `ext:${id}`)
  const visible = isExternalGroupVisible(group)
  const rest = hiddenSources.value.hidden.filter((k) => !keys.includes(k))
  hiddenSources.value.hidden = visible ? [...rest, ...keys] : rest
}
const canManageExternalFeeds = computed(() =>
  Boolean(agendaOwner.value && (!unavailable.value || hasMacCalendar.value)),
)
const sourceDotClass: Record<string, string> = {
  personal: 'dot-personal',
  external: 'dot-external',
  tasks: 'dot-tasks',
  deadline: 'dot-deadline',
  dates: 'dot-dates',
  other: 'dot-other',
}
const myCalendarOpen = ref(true)
const externalCalendarOpen = ref(true)
const hasExternalFeedIssue = computed(() => hasFeedError.value)
async function refreshMacAll() {
  await refreshMacAuthAndCalendars()
  await refreshMacCalendarEvents(true)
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
const visibleRhythmBlocks = computed(() =>
  rhythmBlocks.value.filter((block) => {
    const start = minutes(block.start)
    const rawEnd = minutes(block.end)
    const end = rawEnd <= start ? TIMELINE_END_MIN : rawEnd
    return end > TIMELINE_START_MIN && start < TIMELINE_END_MIN
  }),
)
function rhythmStyle(block:WorkdayRhythmBlock) {
  const rawStart=minutes(block.start), rawEnd=minutes(block.end)
  const end=Math.min(TIMELINE_END_MIN, rawEnd<=rawStart ? TIMELINE_END_MIN : rawEnd)
  const start=Math.max(TIMELINE_START_MIN, rawStart)
  return {top:minuteToTopPx(start)+'px',height:durationToPx(Math.max(0,end-start))+'px'}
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
    .filter((t) => t.status!=='已放弃' && t.workItemType!=='note' && belongsToCalendarMember(t) && (t.due || t.start || t.startAt)
      && (showCompletedTasks.value || !isTaskFinished(t)))
    .forEach((t) => taskCalendarEntries(t, iso(horizon.from), iso(horizon.to)).forEach(entry => {
      const pendingSubs = t.status === '已完成' && !isTaskFinished(t)
        ? ` · 仍有 ${t.subs.filter(sub => !sub.done).length} 项子项未收尾`
        : ''
      const prefix = entry.deadline ? '任务截止' : entry.label
      evs.push({
        ...entry,
        title: `${t.title}${pendingSubs}`,
        tooltip: `${prefix} · ${t.title}${pendingSubs}`,
        dueSameDay: !entry.deadline && entry.date === t.due,
        color: entry.deadline ? '#B9821F' : '#6957E6',
        completed: isTaskFinished(t),
        taskId: t.id,
        kind: '任务',
        sourceLabel: data.projectById(t.project)?.name ?? '个人事项',
        go: () => ui.openTask(t.id),
      })
    }))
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
      evs.push({
        ...part,
        title: e.title,
        color: e.color || 'var(--wao-success)',
        kind: '外部日程',
        source: 'external',
        meeting: e,
        externalSourceIds: e.sourceIds,
        externalSourceColors: e.sourceColors,
        sourceLabel: e.sourceNames.join(' · ') || e.providers.map((p) => allProviders[p]).join(' · '),
        go: () => { preview.value = e },
      })
    }
  }
  return evs
})
const events = computed(() => {
  const hidden = hiddenSources.value.hidden
  const out: CalEvt[] = []
  for (const e of allEvents.value) {
    if (e.kind === '考勤') {
      out.push(e)
      continue
    }
    if (e.externalSourceIds?.length) {
      const visibleIds = e.externalSourceIds.filter((id) => !hidden.includes(`ext:${id}`))
      if (!visibleIds.length) continue
      const activeColor = visibleIds[0] ? e.externalSourceColors?.[visibleIds[0]] : undefined
      out.push(activeColor && activeColor !== e.color ? { ...e, color: activeColor } : e)
      continue
    }
    const source = e.source || (e.taskId ? (e.deadline ? 'deadline' : 'tasks') : '')
    if (!source || !hidden.includes(source)) out.push(e)
  }
  return out
})
const markedDays = computed(()=>new Set(events.value.filter(e=>e.taskId || e.source).map(e=>e.date)))
const occupied = computed<BusySlot[]>(()=>{
  const slots:BusySlot[]=[]
  for(const i of personal.value) if(!i.entry.allDay) slots.push({...i.entry,id:i.id+':'+i.part+':'+i.occurrence})
  for(const e of meetings.value) if(e.busy==='BUSY') slots.push(e)
  for(const t of data.tasks) if(belongsToCalendarMember(t) && t.status!=='已放弃' && t.workItemType!=='note' && t.startAt && t.endAt)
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
const highlightedSearchEventKey = ref('')
let searchHighlightTimer: ReturnType<typeof setTimeout> | undefined

function clearSearchHighlight() {
  if (searchHighlightTimer !== undefined) {
    clearTimeout(searchHighlightTimer)
    searchHighlightTimer = undefined
  }
  highlightedSearchEventKey.value = ''
}

function triggerSearchHighlight(key: string) {
  if (searchHighlightTimer !== undefined) {
    clearTimeout(searchHighlightTimer)
    searchHighlightTimer = undefined
  }
  highlightedSearchEventKey.value = key
  searchHighlightTimer = setTimeout(() => {
    searchHighlightTimer = undefined
    if (highlightedSearchEventKey.value === key) {
      highlightedSearchEventKey.value = ''
    }
  }, 1500)
}

const searchResults = computed(() => {
  const keyword = calendarSearch.value.trim().toLocaleLowerCase()
  if (!keyword) return []
  return events.value.filter((event) => [event.title, event.tooltip, event.kind, event.sourceLabel, event.date]
    .some((value) => value?.toLocaleLowerCase().includes(keyword))).slice(0, 30)
})

function findSearchHighlightElement(key: string): HTMLElement | null {
  const root = calendarRoot.value
  if (!root) return null
  const candidates = root.querySelectorAll<HTMLElement>('[data-search-event-key]')
  for (const el of candidates) {
    if (el.dataset.searchEventKey === key) return el
  }
  return null
}

async function selectSearchResult(event: CalEvt) {
  const parts = event.date.split('-').map(Number)
  if (parts.length === 3 && parts.every(Number.isFinite)) {
    calY.value = parts[0]!
    calM.value = parts[1]! - 1
    calD.value = parts[2]!
  } else {
    const date = new Date(`${event.date}T00:00:00`)
    calY.value = date.getFullYear()
    calM.value = date.getMonth()
    calD.value = date.getDate()
  }
  if (viewMode.value === 'year') viewMode.value = 'day'
  calendarSearch.value = ''
  searchOpen.value = false
  searchInput.value?.blur()
  closeNarrowSidebar()
  const key = eventKey(event)
  await nextTick()
  let targetEl = findSearchHighlightElement(key)
  if (!targetEl && viewMode.value === 'month') {
    viewMode.value = 'day'
    await nextTick()
    targetEl = findSearchHighlightElement(key)
  }
  if (!targetEl && (viewMode.value === 'day' || viewMode.value === 'week') && !allDayExpanded.value) {
    allDayExpanded.value = true
    await nextTick()
    targetEl = findSearchHighlightElement(key)
  }
  if (targetEl) {
    if (event.time && (viewMode.value === 'day' || viewMode.value === 'week')) {
      await scrollToAnchorTime(event.time)
    }
    if (typeof targetEl.scrollIntoView === 'function') {
      targetEl.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'nearest' })
    }
    triggerSearchHighlight(key)
    return
  }
  if (event.go) event.go()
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

/** 根据实际可用高度预留「还有 N 项」入口，并自适应 07:00–23:00 的 17 小时行高以消除常见桌面窗口纵向滚动条。 */
const calendarRoot = ref<HTMLElement|null>(null)
const MIN_HOUR_PX = 28
const MOBILE_MIN_HOUR_PX = 52
const MAX_HOUR_PX = 80
const ALL_DAY_COLLAPSED_LIMIT = 2
const monthLimit=ref(4)
const hourPx = ref(46)
const isCompactCalendar = useNarrowWorkspace(calendarRoot, 760)
const hasManualTimelineScroll = ref(false)
const allDayExpanded = ref(false)
let monthObserver:ResizeObserver|undefined
let nowTimer:ReturnType<typeof setInterval>|undefined
let windowBlurred = false
let hourPxRaf = 0
let hourPxQueued = false
let lastCalCardHeight = -1

const syncNowClock = () => {
  if (!document.hidden && !windowBlurred) nowClock.value = nowIso()
}
const onCalendarWindowBlur = () => {
  windowBlurred = true
}
const onCalendarWindowFocus = () => {
  windowBlurred = false
  syncNowClock()
}

function recalcHourPx(cardOverride?: HTMLElement | null, explicitHeight?: number) {
  if (viewMode.value !== 'week' && viewMode.value !== 'day') return
  const card = cardOverride ?? calendarRoot.value?.querySelector<HTMLElement>('.cal-card')
  if (!card) return
  const cardHeight = explicitHeight ?? card.clientHeight
  if (cardHeight <= 200) return
  const headerHeight = card.querySelector<HTMLElement>('.week-date')?.offsetHeight ?? 58
  const allDayHeight = card.querySelector<HTMLElement>('.all-day-row')?.offsetHeight ?? 0
  const avail = Math.floor(cardHeight - headerHeight - allDayHeight - 2)
  if (avail <= 0) return
  const compact = isCompactCalendar.value || (card.clientWidth > 0 && card.clientWidth <= 760)
  const minHourPx = compact ? MOBILE_MIN_HOUR_PX : MIN_HOUR_PX
  const nextPx = Math.max(minHourPx, Math.min(MAX_HOUR_PX, Math.floor(avail / TIMELINE_HOURS)))
  if (nextPx !== hourPx.value) {
    hourPx.value = nextPx
    if (!hasManualTimelineScroll.value) {
      void nextTick(() => {
        const fitsWithoutScroll = card.clientHeight > 0 && card.scrollHeight <= card.clientHeight + 1
        card.scrollTop = fitsWithoutScroll ? 0 : timelinePosition(card, TIMELINE_START_MIN)
      })
    }
  }
}
watch(isCompactCalendar, () => {
  void nextTick(() => recalcHourPx())
})

onMounted(()=>{
  closeNarrowSidebar()
  windowBlurred = false
  window.addEventListener('blur', onCalendarWindowBlur)
  window.addEventListener('focus', onCalendarWindowFocus)
  document.addEventListener('visibilitychange', syncNowClock)
  nowTimer=setInterval(syncNowClock,30000)
  void nextTick(() => recalcHourPx())
  if(typeof ResizeObserver==='undefined') return
  monthObserver=new ResizeObserver(([entry])=>{
    if(!entry) return
    if(viewMode.value==='month') {
      monthLimit.value=Math.max(2,Math.floor(((entry.contentRect.height-36)/month.value.weeks.length-42)/22))
      return
    }
    if(viewMode.value==='week' || viewMode.value==='day') {
      const card = entry.target as HTMLElement
      const nextHeight = entry.contentRect.height || card.clientHeight
      if (Math.abs(nextHeight - lastCalCardHeight) < 1) return
      lastCalCardHeight = nextHeight
      if (hourPxQueued) return
      const run = () => {
        hourPxQueued = false
        hourPxRaf = 0
        recalcHourPx(card, lastCalCardHeight)
      }
      if (typeof requestAnimationFrame === 'function') {
        hourPxQueued = true
        const id = requestAnimationFrame(run)
        if (hourPxQueued) hourPxRaf = id
      } else {
        run()
      }
    }
  })
  const card=calendarRoot.value?.querySelector('.cal-card')
  if(card)monthObserver.observe(card)
})
onBeforeUnmount(()=>{
  hourPxQueued=false
  if(hourPxRaf)cancelAnimationFrame(hourPxRaf)
  monthObserver?.disconnect()
  if(nowTimer)clearInterval(nowTimer)
  nowTimer=undefined
  window.removeEventListener('blur', onCalendarWindowBlur)
  window.removeEventListener('focus', onCalendarWindowFocus)
  document.removeEventListener('visibilitychange', syncNowClock)
})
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
const fullRangeTitle = computed(() => {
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
const compactRangeTitle = computed(() => {
  if (viewMode.value === 'year') return `${calY.value}年`
  if (viewMode.value === 'month') return `${calY.value}/${calM.value + 1}`
  if (viewMode.value === 'day') return `${calM.value + 1}/${calD.value}`
  const first = weekDays.value[0]
  const last = weekDays.value[6]
  if (!first || !last) return `${calY.value}/${calM.value + 1}`
  const [, m1, d1] = first.iso.split('-').map(Number)
  const [, m2, d2] = last.iso.split('-').map(Number)
  return m1 === m2 ? `${m1}/${d1}–${d2}` : `${m1}/${d1}–${m2}/${d2}`
})
const rangeTitle = computed(() => (isCompactCalendar.value ? compactRangeTitle.value : fullRangeTitle.value))
const toolbarLunarLabel = computed(() => {
  const full = lunarFullLabel(selectedDate.value)
  if (!full) return ''
  if (viewMode.value === 'day') return full
  // 年/月/周视图展示干支年与农历月（例如「丙午年冬月」），日视图展示完整阴历
  const match = full.match(/^(.+年(?:闰)?(?:正|冬|腊|[一二三四五六七八九十]+)月)/)
  return match ? match[1]! : full
})
function formatMinuteClock(total: number): string {
  const clamped = Math.max(0, Math.min(1440, total))
  return `${String(Math.floor(clamped / 60)).padStart(2, '0')}:${String(clamped % 60).padStart(2, '0')}`
}
const TIMELINE_START_HOUR = 7
const TIMELINE_END_HOUR = 24
const TIMELINE_START_MIN = TIMELINE_START_HOUR * 60
const TIMELINE_END_MIN = TIMELINE_END_HOUR * 60
const TIMELINE_HOURS = TIMELINE_END_HOUR - TIMELINE_START_HOUR
const timelineDays = computed(() => viewMode.value === 'day' ? dayView.value : weekDays.value)
const hours = Array.from({ length: TIMELINE_HOURS }, (_, index) => TIMELINE_START_HOUR + index)
const durationToPx = (value: number) => Math.round((value * hourPx.value) / 60)
const minuteToTopPx = (value: number) => Math.round(((value - TIMELINE_START_MIN) * hourPx.value) / 60)
function minutes(value?: string) {
  if (!value) return 0
  const [hour, minute] = value.split(':').map(Number)
  return (hour || 0) * 60 + (minute || 0)
}
const nowMinutes = computed(() => minutes(nowClock.value.slice(11, 16)))
const showNowLine = computed(() => nowMinutes.value >= TIMELINE_START_MIN && nowMinutes.value <= TIMELINE_END_MIN)

function dayAllDayItems(day: { items: CalEvt[] }): CalEvt[] {
  return day.items.filter((item) => (!item.time || !item.endTime) && item.kind !== '考勤' && item.kind !== '天气')
}
function visibleAllDayItems(day: { items: CalEvt[] }): CalEvt[] {
  const items = dayAllDayItems(day)
  if (allDayExpanded.value || items.length <= ALL_DAY_COLLAPSED_LIMIT) return items
  return items.slice(0, ALL_DAY_COLLAPSED_LIMIT)
}
function hiddenAllDayCount(day: { items: CalEvt[] }): number {
  if (allDayExpanded.value) return 0
  return Math.max(0, dayAllDayItems(day).length - ALL_DAY_COLLAPSED_LIMIT)
}
const hasOverflowAllDay = computed(() =>
  timelineDays.value.some((day) => dayAllDayItems(day).length > ALL_DAY_COLLAPSED_LIMIT),
)
function toggleCalendarTaskComplete(taskId: string) {
  if (!data.taskById(taskId)) return
  data.toggleComplete(taskId)
}
function allDayItemClass(ev: CalEvt) {
  return {
    past: pastEvent(ev),
    completed: ev.completed,
    'is-task': !!ev.taskId,
    'task-execution': !!ev.taskId && !ev.deadline,
    'task-deadline': !!ev.taskId && !!ev.deadline,
    'is-due-same-day': !!ev.dueSameDay,
    'is-agenda': ev.source === 'personal',
    'is-external': ev.source === 'external',
    'is-date': !!ev.holiday || ev.kind === '重要日期',
    'is-other': !ev.taskId && ev.source !== 'personal' && ev.source !== 'external' && !ev.holiday && ev.kind !== '重要日期',
  }
}
watch([viewMode, () => visibleDates.value.from, () => visibleDates.value.to], () => {
  allDayExpanded.value = false
})
watch([viewMode, allDayExpanded, () => timelineDays.value.map((d) => dayAllDayItems(d).length).join(',')], () => {
  void nextTick(() => recalcHourPx())
})
function isTimelineEventVisible(event: CalEvt): boolean {
  if (!event.time || !event.endTime) return false
  const { start, end } = liveEventRange(event)
  return end > TIMELINE_START_MIN && start < TIMELINE_END_MIN
}
function visibleEventRange(event: CalEvt): { start: number; end: number } {
  const { start, end } = liveEventRange(event)
  const clampedStart = Math.max(TIMELINE_START_MIN, Math.min(TIMELINE_END_MIN, start))
  const clampedEnd = Math.max(clampedStart, Math.min(TIMELINE_END_MIN, end))
  return { start: clampedStart, end: clampedEnd }
}
const DEFAULT_TIMELINE_LAYOUT: TimelineEventLayout = {
  col: 0,
  colCount: 1,
  stackDepth: 0,
  leftPct: 0,
  widthPct: 100,
  leftOffsetPx: 0,
  indentMode: 'column',
  zIndex: 3,
}
const timelineLayoutMap = computed(
  () => new Map(timelineDays.value.flatMap((day) => [...layoutTimelineEvents(day.items.filter(isTimelineEventVisible))])),
)
const selectedDayEventKey = ref<string | null>(null)
function eventLayout(event: CalEvt): TimelineEventLayout {
  return timelineLayoutMap.value.get(event) ?? DEFAULT_TIMELINE_LAYOUT
}
function isEventSelected(event: CalEvt): boolean {
  if (viewMode.value === 'day' && selectedDayEventKey.value === eventKey(event)) return true
  if (event.agenda && editing.value && editing.value.id === event.agenda.id && editing.value.occurrence === event.agenda.occurrence) {
    return true
  }
  return false
}
const dayInspectorDay = computed(() => dayView.value[0])
const dayInspectorWeekday = computed(() => {
  const date = new Date(calY.value, calM.value, calD.value)
  return `星期${['日', '一', '二', '三', '四', '五', '六'][date.getDay()]}`
})
const dayInspectorTimedEvents = computed(() => {
  const day = dayInspectorDay.value
  if (!day) return []
  return day.items
    .filter((item) => item.time && item.endTime && item.kind !== '考勤' && item.kind !== '天气')
    .sort((a, b) => (a.time ?? '').localeCompare(b.time ?? '') || (a.endTime ?? '').localeCompare(b.endTime ?? ''))
})
const dayInspectorAllDayEvents = computed(() => {
  const day = dayInspectorDay.value
  return day ? dayAllDayItems(day) : []
})
const dayInspectorWeather = computed(() =>
  dayInspectorDay.value?.items.find((item) => item.kind === '天气') ?? null,
)
const selectedDayEvent = computed<CalEvt | null>(() => {
  if (viewMode.value !== 'day' || !selectedDayEventKey.value) return null
  const day = dayInspectorDay.value
  if (!day) return null
  return day.items.find((item) => eventKey(item) === selectedDayEventKey.value) ?? null
})
function formatDurationLabel(event: CalEvt): string {
  if (!event.time || !event.endTime) return '全天'
  const diff = Math.max(0, minutes(event.endTime) - minutes(event.time))
  const hoursCount = Math.floor(diff / 60)
  const minsCount = diff % 60
  if (hoursCount && minsCount) return `${hoursCount} 小时 ${minsCount} 分钟`
  if (hoursCount) return `${hoursCount} 小时`
  return `${minsCount} 分钟`
}
function selectDayEvent(event: CalEvt) {
  selectedDayEventKey.value = eventKey(event)
}
function onAllDayItemClick(event: CalEvt) {
  if (viewMode.value === 'day') {
    selectDayEvent(event)
    return
  }
  event.go?.()
}

// ---------- 外部行程本地个人备注（按账号隔离，仅本机保存，不反向同步外部日历） ----------
const externalNotes = ref<Record<string, string>>({})
const externalNotesStorageKey = computed(() => `wao-calendar-ext-notes:${plannerIdentity.value || 'anonymous'}`)
function externalMeetingNoteKey(meeting: ExternalMeeting): string {
  return meeting.key || `${meeting.start}|${meeting.end}|${meeting.title}`
}
function loadExternalNotes() {
  try {
    const raw = localStorage.getItem(externalNotesStorageKey.value)
    const parsed = raw ? JSON.parse(raw) : null
    externalNotes.value = parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? Object.fromEntries(Object.entries(parsed).filter((entry): entry is [string, string] => typeof entry[1] === 'string'))
      : {}
  } catch {
    externalNotes.value = {}
  }
}
function getExternalNote(meeting: ExternalMeeting): string {
  return externalNotes.value[externalMeetingNoteKey(meeting)] ?? ''
}
function setExternalNote(meeting: ExternalMeeting, value: string) {
  const key = externalMeetingNoteKey(meeting)
  const next = { ...externalNotes.value }
  if (value.trim()) next[key] = value
  else delete next[key]
  externalNotes.value = next
  try {
    localStorage.setItem(externalNotesStorageKey.value, JSON.stringify(next))
  } catch { /* ignore storage quota errors */ }
}
watch(externalNotesStorageKey, loadExternalNotes, { immediate: true })

// ---------- 日视图右侧原位快速编辑个人日程（不弹模态框） ----------
interface DayAgendaDraft {
  title: string
  date: string
  allDay: boolean
  startTime: string
  endTime: string
  location: string
  repeat: AgendaItem['entry']['repeat']
  notes: string
}
const dayAgendaDraft = ref<DayAgendaDraft | null>(null)
const dayAgendaError = ref('')
const dayAgendaConfirmDelete = ref(false)
const dayAgendaDirty = computed(() => {
  const item = selectedDayEvent.value?.agenda
  const draft = dayAgendaDraft.value
  if (!item || !draft) return false
  const orig = item.entry
  return (
    draft.title !== orig.title ||
    draft.allDay !== orig.allDay ||
    draft.date !== orig.start.slice(0, 10) ||
    (!draft.allDay && (draft.startTime !== orig.start.slice(11, 16) || draft.endTime !== orig.end.slice(11, 16))) ||
    draft.location !== orig.location ||
    draft.repeat !== orig.repeat ||
    draft.notes !== orig.notes
  )
})
function syncDayAgendaDraft(item?: AgendaItem) {
  dayAgendaError.value = ''
  dayAgendaConfirmDelete.value = false
  if (!item) {
    dayAgendaDraft.value = null
    return
  }
  dayAgendaDraft.value = {
    title: item.entry.title,
    date: item.entry.start.slice(0, 10),
    allDay: item.entry.allDay,
    startTime: item.entry.start.slice(11, 16) || '09:00',
    endTime: item.entry.end.slice(11, 16) || '10:00',
    location: item.entry.location ?? '',
    repeat: item.entry.repeat,
    notes: item.entry.notes ?? '',
  }
}
watch(
  () => selectedDayEvent.value?.agenda,
  (item) => syncDayAgendaDraft(item),
  { immediate: true },
)
async function saveDayAgendaInline() {
  const item = selectedDayEvent.value?.agenda
  const draft = dayAgendaDraft.value
  if (!item || !draft || saving.value) return
  const title = draft.title.trim()
  if (!title) {
    dayAgendaError.value = '请填写日程标题'
    return
  }
  if (!draft.date) {
    dayAgendaError.value = '请选择日期'
    return
  }
  const start = draft.allDay ? `${draft.date}T00:00` : `${draft.date}T${draft.startTime || '09:00'}`
  const end = draft.allDay
    ? atMinute(draft.date, 1440)
    : `${draft.date}T${draft.endTime || '10:00'}`
  if (!draft.allDay && end <= start) {
    dayAgendaError.value = '结束时间需晚于开始时间'
    return
  }
  dayAgendaError.value = ''
  try {
    await saveAgenda({
      ...item,
      entry: {
        ...item.entry,
        title,
        allDay: draft.allDay,
        start,
        end,
        location: draft.location.trim(),
        repeat: draft.repeat,
        notes: draft.notes,
      },
      action: 'SAVE',
      changeId: crypto.randomUUID(),
      future: false,
    })
  } catch (e) {
    dayAgendaError.value = e instanceof Error ? e.message : '保存失败，请重试'
  }
}
async function deleteDayAgendaInline() {
  const item = selectedDayEvent.value?.agenda
  if (!item || saving.value) return
  if (!dayAgendaConfirmDelete.value) {
    dayAgendaConfirmDelete.value = true
    return
  }
  dayAgendaError.value = ''
  try {
    await saveAgenda({
      ...item,
      action: 'DELETE',
      changeId: crypto.randomUUID(),
      future: false,
    })
    selectedDayEventKey.value = null
  } catch (e) {
    dayAgendaError.value = e instanceof Error ? e.message : '删除失败，请重试'
  }
}
function onDayEventDblClick(event: CalEvt) {
  if (viewMode.value === 'day') {
    selectDayEvent(event)
    return
  }
  event.go?.()
}
function eventKey(event: CalEvt): string {
  if (event.agenda) return `agenda:${event.agenda.id}:${event.agenda.occurrence}:${event.agenda.part}:${event.date}`
  if (event.taskId) return `task:${event.taskId}:${event.deadline ? 'due' : 'exec'}:${event.date}:${event.time ?? ''}`
  return `other:${event.date}:${event.time ?? ''}:${event.title}`
}
function isEventEditable(event: CalEvt): boolean {
  return Boolean(event.agenda || (event.taskId && !event.completed))
}
function eventRawStart(event: CalEvt): string | undefined {
  return event.agenda?.entry.start || (event.taskId ? data.taskById(event.taskId)?.startAt ?? undefined : undefined)
}
function eventRawEnd(event: CalEvt): string | undefined {
  return event.agenda?.entry.end || (event.taskId ? data.taskById(event.taskId)?.endAt ?? undefined : undefined)
}
function canResizeStart(event: CalEvt): boolean {
  if (!isEventEditable(event) || !event.time || !event.endTime) return false
  if (minutes(event.time) < TIMELINE_START_MIN) return false
  const rawStart = eventRawStart(event)
  return !rawStart || rawStart.slice(0, 10) === event.date
}
function canResizeEnd(event: CalEvt): boolean {
  if (!isEventEditable(event) || !event.time || !event.endTime) return false
  if (minutes(event.endTime) > TIMELINE_END_MIN) return false
  const rawEnd = eventRawEnd(event)
  if (!rawEnd) return event.endTime !== '24:00'
  const endDay = rawEnd.slice(0, 10)
  if (endDay === event.date) return true
  return rawEnd.slice(11, 16) === '00:00' && endDay === atMinute(event.date, 1440).slice(0, 10)
}
function liveEventRange(event: CalEvt): { start: number; end: number } {
  const activeResize = resizing.value
  if (activeResize && activeResize.eventKey === eventKey(event)) {
    return { start: activeResize.startMin, end: activeResize.endMin }
  }
  const start = minutes(event.time)
  const end = event.endTime ? minutes(event.endTime) : start + 45
  return { start, end }
}
function displayEventStart(event: CalEvt): string {
  const activeResize = resizing.value
  if (activeResize && activeResize.eventKey === eventKey(event)) {
    return formatMinuteClock(activeResize.startMin)
  }
  return event.time ?? ''
}
function displayEventEnd(event: CalEvt): string {
  const activeResize = resizing.value
  if (activeResize && activeResize.eventKey === eventKey(event)) {
    return formatMinuteClock(activeResize.endMin)
  }
  return event.endTime ?? ''
}
function isShortTimelineEvent(event: CalEvt): boolean {
  const range = visibleEventRange(event)
  const duration = range.end - range.start
  return duration < 50 || durationToPx(duration) < 36
}
function eventStyle(event: CalEvt) {
  const { start, end } = visibleEventRange(event)
  const layout = eventLayout(event)
  const box = timelineEventBoxStyle(layout)
  const isSearchHit = highlightedSearchEventKey.value === eventKey(event)
  return {
    left: box.left,
    width: box.width,
    right: 'auto',
    top: `${minuteToTopPx(start)}px`,
    height: `${Math.max(20, durationToPx(end - start))}px`,
    borderColor: isSearchHit ? 'var(--wao-primary)' : event.color,
    background: isSearchHit
      ? 'color-mix(in srgb, var(--wao-primary) 16%, var(--wao-bg-card))'
      : `color-mix(in srgb, ${event.color} 15%, var(--wao-bg-card))`,
    '--ev-color': event.color,
    '--ev-z': String(layout.zIndex),
  }
}
function dragPreviewStyle() {
  const drag = pointerDrag.value
  if (!drag?.active) return {}
  const start = Math.max(TIMELINE_START_MIN, Math.min(TIMELINE_END_MIN, drag.targetStartMin))
  const end = Math.max(start, Math.min(TIMELINE_END_MIN, drag.targetEndMin))
  return {
    top: `${minuteToTopPx(start)}px`,
    height: `${Math.max(20, durationToPx(end - start))}px`,
    borderColor: drag.event.color,
    background: `color-mix(in srgb, ${drag.event.color} 14%, var(--wao-bg-card))`,
  }
}
const selecting = ref<{ day:string; from:number; to:number } | null>(null)
function slotMinute(event:MouseEvent,hour:number) {
  const rect=(event.currentTarget as HTMLElement).getBoundingClientRect()
  const offset=rect.height ? Math.max(0,Math.min(59,(event.clientY-rect.top)*60/rect.height)) : 0
  return hour*60+Math.floor(offset/15)*15
}
function startTimeSelection(day:string,hour:number,event:MouseEvent) {
  if (dragTaskId.value || pointerDrag.value || resizing.value || event.button!==0) return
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
  return slot ? {top:minuteToTopPx(slot.from)+'px',height:Math.max(18,durationToPx(slot.to-slot.from))+'px'} : null
}
function createAt(day:string, from=540,to=from+60) {
  if(agendaOwner.value) editing.value=newAgenda(day,from,to)
  else quickCreate(day,atMinute(day,from),atMinute(day,to))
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

let holidaySettingsLoadSeq = 0

async function loadHolidaySettings() {
  const owner = sources.owner
  if (!owner) return
  const seq = ++holidaySettingsLoadSeq
  holidaySettingsLoading.value = true
  holidaySettingsLoadError.value = ''
  try {
    const settings = await fetchHolidaySettings()
    if (seq === holidaySettingsLoadSeq && owner === sources.owner) holidaySettings.value = settings
  } catch (error) {
    if (seq === holidaySettingsLoadSeq && owner === sources.owner) holidaySettingsLoadError.value = error instanceof Error ? error.message : '读取节日设置失败'
  } finally {
    if (seq === holidaySettingsLoadSeq && owner === sources.owner) holidaySettingsLoading.value = false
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
  if (holidaySettingsSaving.value) return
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
  if (!holiday || holidayReminderSaving.value) return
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

// 首页来源深链接只定位真实节假日。
let openedHomeSource = ''
const focusedTaskId = ref('')
let focusedTaskTimer: ReturnType<typeof setTimeout> | undefined

function highlightFocusedTask(taskId: string, timeHhmm?: string) {
  if (!taskId) return
  clearTimeout(focusedTaskTimer)
  focusedTaskId.value = taskId
  if (timeHhmm) void scrollToAnchorTime(timeHhmm)
  focusedTaskTimer = setTimeout(() => {
    if (focusedTaskId.value === taskId) focusedTaskId.value = ''
  }, 5000)
}

function focusRouteTask() {
  const targetTaskId = typeof route.query.focusTask === 'string' ? route.query.focusTask.trim() : ''
  if (!targetTaskId) return
  if (viewMode.value !== 'day' && viewMode.value !== 'week') viewMode.value = 'day'
  const task = data.taskById(targetTaskId)
  const hhmm = task?.startAt?.length && task.startAt.length >= 16 ? task.startAt.slice(11, 16) : undefined
  highlightFocusedTask(targetTaskId, hhmm)
}

function onPlannerScheduled(payload: { taskId: string; startAt: string; endAt: string }) {
  if (viewMode.value !== 'day' && viewMode.value !== 'week') viewMode.value = 'day'
  highlightFocusedTask(payload.taskId, payload.startAt.slice(11, 16))
}

onBeforeUnmount(() => clearTimeout(focusedTaskTimer))

function openHomeSource() {
  const date = typeof route.query.date === 'string' ? route.query.date : ''
  const code = typeof route.query.holidayCode === 'string' ? route.query.holidayCode : ''
  const key = `${date}:${code}`
  if (!date || !code || key === openedHomeSource || activeHoliday.value) return
  if (holidayState.value === 'ready') {
    const event = holidayEvents.value.find(event => event.code === code && event.date === date)
    openedHomeSource = key
    if (event) openHolidayDetail(event)
  }
}
watch(() => [route.query.date, route.query.holidayCode, route.query.focusTask], () => {
  const value = typeof route.query.date === 'string' ? route.query.date : ''
  const focusTask = typeof route.query.focusTask === 'string' ? route.query.focusTask.trim() : ''
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    const date = new Date(`${value}T00:00:00`)
    if (Number.isFinite(date.getTime()) && iso(date) === value && !activeHoliday.value) {
      calY.value = date.getFullYear(); calM.value = date.getMonth(); calD.value = date.getDate(); viewMode.value = 'day'
      void nextTick(openHomeSource)
    }
  }
  if (focusTask) void nextTick(focusRouteTask)
}, { immediate: true })
watch(() => data.tasks.length, () => {
  if (typeof route.query.focusTask === 'string' && route.query.focusTask.trim()) void nextTick(focusRouteTask)
})
watch(holidayState, () => { void nextTick(openHomeSource) })

const createPreset = reactive({ day: data.today, startAt: '', endAt: '' })

function quickCreate(dayIso: string, startAt = '', endAt = '') {
  createPreset.day = dayIso
  createPreset.startAt = startAt
  createPreset.endAt = endAt
  continueCreateTask()
}

function continueCreateTask() {
  ui.openModal('task', '', '', createPreset.startAt, createPreset.endAt)
  ui.modalScheduleDate = createPreset.day
}

// 考勤统计默认收起，数据仍持续供日历事件使用。
const showAttendance = ref(false)
watch(selectedAttendanceDate, (date) => { if (date) showAttendance.value = true })
watch(() => sources.owner, () => { showAttendance.value = false })
const searchOpen = ref(false)
const searchInput = ref<HTMLInputElement | null>(null)
async function openSearch() {
  if (!sidebarOpen.value) sidebarOpen.value = true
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
function timelinePosition(element:HTMLElement, minute:number) {
  const day=element.querySelector<HTMLElement>('.time-day')
  if(!day)return 0
  const headerHeight=element.querySelector<HTMLElement>('.week-date')?.offsetHeight ?? 0
  const allDayHeight=element.querySelector<HTMLElement>('.all-day-row')?.offsetHeight ?? 0
  const sticky=headerHeight+allDayHeight
  const start=day.getBoundingClientRect().top-element.getBoundingClientRect().top+element.scrollTop-sticky
  const clamped=Math.max(TIMELINE_START_MIN, Math.min(TIMELINE_END_MIN, minute))
  return Math.max(0,start+minuteToTopPx(clamped))
}
function initialCalendarPosition(element:HTMLElement) {
  if(viewMode.value!=='week' && viewMode.value!=='day')return 0
  if(element.clientHeight > 0 && element.scrollHeight <= element.clientHeight + 1) return 0
  return timelinePosition(element, TIMELINE_START_MIN)
}
const rememberCalendarScroll=useTaskScrollMemory(calendarRoot,()=>`calendar:${viewMode.value}:${selectedDate.value}`,()=>[events.value.length,viewMode.value,selectedDate.value],initialCalendarPosition)
async function locateCalendarTime(kind:'now'|'schedule') {
  const identity=plannerIdentity.value
  let minute=TIMELINE_START_MIN
  if(kind==='now'){const now=nowIso();selectedDate.value=now.slice(0,10);minute=Math.max(TIMELINE_START_MIN,minutes(now.slice(11,16))-60)}
  if(kind==='schedule'){
    const task=scheduleChange.value && data.taskById(scheduleChange.value.id)
    if(!task?.startAt)return
    selectedDate.value=task.startAt.slice(0,10);minute=Math.max(TIMELINE_START_MIN,minutes(task.startAt.slice(11,16))-60)
  }
  if(viewMode.value!=='week' && viewMode.value!=='day')viewMode.value='day'
  await nextTick();await nextTick()
  if(identity!==plannerIdentity.value)return
  const card=calendarRoot.value?.querySelector<HTMLElement>('[data-task-scroll="calendar-content"]')
  if(!card)return
  recalcHourPx(card)
  await nextTick()
  const fitsWithoutScroll = card.clientHeight > 0 && card.scrollHeight <= card.clientHeight + 1
  card.scrollTop = fitsWithoutScroll ? 0 : timelinePosition(card, minute)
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
async function applyTaskSchedule(
  id: string,
  after: TaskSchedule,
  expectedVersion: string | undefined,
  before: TaskSchedule,
  options?: { skipOverlapConfirm?: boolean },
): Promise<boolean> {
  const task = planningTasks.value.find(item => item.id === id)
  if (!task) throw new Error('任务已完成或不在当前成员范围内，请重新读取。')
  if (scheduleState.value === 'saving' || scheduleState.value === 'error') throw new Error('请先处理上一条安排的保存状态。')
  if (data.taskSaveState(id) === 'saving' || data.taskSaveState(id) === 'error' || data.taskConflicts[id]) throw new Error('任务有未保存或冲突的修改，请先打开任务处理。')
  if (task.editVersion !== expectedVersion || !sameSchedule(task, before)) throw new Error('任务已有后续修改，请重新读取。')
  const validation = validateSchedule(after)
  if (validation) throw new Error(validation)
  if (sameSchedule(task, after)) return true
  if (!options?.skipOverlapConfirm && after.startAt && after.endAt) {
    const overlap=overlaps(occupied.value,after.startAt,after.endAt,id)
    if (overlap.length && !(await confirmDialog({ title: '日程时间重叠', description: '与 '+overlap.map(e=>e.title).join('、')+' 重叠，仍要安排吗？', confirmLabel: '仍要安排', danger: false }))) return false
  }
  const identity = plannerIdentity.value
  scheduleChange.value = { identity, id, before: scheduleSnapshot(task), after }
  data.patchTask(id, after, '通过日程调整执行安排（截止日期不变）')
  await saveSchedule()
  return identity === plannerIdentity.value && data.taskSaveState(id) === 'saved'
}
interface PointerDragState {
  event: CalEvt
  eventKey: string
  pointerId: number
  originX: number
  originY: number
  originScrollTop: number
  origStartMin: number
  origEndMin: number
  durationMin: number
  active: boolean
  targetDay: string
  targetStartMin: number
  targetEndMin: number
  identity: string
}
interface ResizeState {
  event: CalEvt
  eventKey: string
  edge: 'start' | 'end'
  pointerId: number
  originY: number
  originScrollTop: number
  origStartMin: number
  origEndMin: number
  startMin: number
  endMin: number
  identity: string
}
const DRAG_THRESHOLD_PX = 5
const draggingAgenda = ref<CalEvt>()
const pointerDrag = ref<PointerDragState | null>(null)
const resizing = ref<ResizeState>()
let suppressNextClick = false
let suppressClickTimer: ReturnType<typeof setTimeout> | undefined

function markSuppressClick() {
  suppressNextClick = true
  if (suppressClickTimer) clearTimeout(suppressClickTimer)
  suppressClickTimer = setTimeout(() => {
    suppressNextClick = false
    suppressClickTimer = undefined
  }, 150)
}
function onTimelineEventClick(event: CalEvt) {
  if (suppressNextClick) {
    suppressNextClick = false
    return
  }
  if (viewMode.value === 'day') {
    selectDayEvent(event)
    return
  }
  event.go?.()
}
function calendarScrollContainer(): HTMLElement | null {
  return calendarRoot.value?.querySelector<HTMLElement>('[data-task-scroll="calendar-content"]') ?? null
}
function resolveTargetDay(clientX: number, clientY: number, fallbackDay: string): string {
  const columns = Array.from(calendarRoot.value?.querySelectorAll<HTMLElement>('.time-day[data-time-day]') ?? [])
  if (columns.length > 1) {
    const rects = columns.map((el) => ({ iso: el.dataset.timeDay || '', rect: el.getBoundingClientRect() })).filter((c) => c.iso && c.rect.width > 0)
    if (rects.length) {
      for (const col of rects) {
        if (clientX >= col.rect.left && clientX <= col.rect.right) return col.iso
      }
      if (clientX < rects[0]!.rect.left) return rects[0]!.iso
      if (clientX > rects[rects.length - 1]!.rect.right) return rects[rects.length - 1]!.iso
    }
  }
  if (typeof document.elementFromPoint === 'function') {
    const hit = document.elementFromPoint(clientX, clientY)?.closest<HTMLElement>('[data-time-day]')
    if (hit?.dataset.timeDay) return hit.dataset.timeDay
  }
  return fallbackDay
}

function detachPointerDragListeners() {
  window.removeEventListener('pointermove', onPointerDragMove)
  window.removeEventListener('pointerup', onPointerDragUp)
  window.removeEventListener('pointercancel', cancelPointerDrag)
}
function cancelPointerDrag() {
  detachPointerDragListeners()
  pointerDrag.value = null
}
function beginEventPointerDrag(calEvt: CalEvt, ev: PointerEvent) {
  if (ev.button !== 0 || resizing.value || !isEventEditable(calEvt) || !calEvt.time || !calEvt.endTime) return
  if (calEvt.agenda && saving.value) return
  if (calEvt.taskId) {
    if (scheduleState.value === 'saving' || scheduleState.value === 'error' || data.taskSaveState(calEvt.taskId) === 'saving' || data.taskSaveState(calEvt.taskId) === 'error') return
    if (!planningTasks.value.some((task) => task.id === calEvt.taskId)) return
  }
  const origStartMin = minutes(calEvt.time)
  const origEndMin = minutes(calEvt.endTime)
  const durationMin = Math.max(15, origEndMin - origStartMin)
  pointerDrag.value = {
    event: calEvt,
    eventKey: eventKey(calEvt),
    pointerId: ev.pointerId,
    originX: ev.clientX,
    originY: ev.clientY,
    originScrollTop: calendarScrollContainer()?.scrollTop ?? 0,
    origStartMin,
    origEndMin,
    durationMin,
    active: false,
    targetDay: calEvt.date,
    targetStartMin: origStartMin,
    targetEndMin: Math.min(1440, origStartMin + durationMin),
    identity: plannerIdentity.value,
  }
  window.addEventListener('pointermove', onPointerDragMove)
  window.addEventListener('pointerup', onPointerDragUp)
  window.addEventListener('pointercancel', cancelPointerDrag)
}
function onPointerDragMove(ev: PointerEvent) {
  const drag = pointerDrag.value
  if (!drag || ev.pointerId !== drag.pointerId) return
  if (!drag.active) {
    if (Math.hypot(ev.clientX - drag.originX, ev.clientY - drag.originY) < DRAG_THRESHOLD_PX) return
    drag.active = true
    selecting.value = null
  }
  const scrollDelta = (calendarScrollContainer()?.scrollTop ?? 0) - drag.originScrollTop
  const effectiveDeltaY = ev.clientY - drag.originY + scrollDelta
  const deltaMin = Math.round(((effectiveDeltaY * 60) / hourPx.value) / 15) * 15
  const maxStart = Math.max(TIMELINE_START_MIN, TIMELINE_END_MIN - Math.min(drag.durationMin, TIMELINE_END_MIN - TIMELINE_START_MIN))
  const nextStart = Math.max(TIMELINE_START_MIN, Math.min(maxStart, Math.round((drag.origStartMin + deltaMin) / 15) * 15))
  drag.targetStartMin = nextStart
  drag.targetEndMin = Math.min(TIMELINE_END_MIN, nextStart + drag.durationMin)
  drag.targetDay = resolveTargetDay(ev.clientX, ev.clientY, drag.targetDay)
}
async function onPointerDragUp(ev: PointerEvent) {
  const drag = pointerDrag.value
  if (!drag || ev.pointerId !== drag.pointerId) return
  detachPointerDragListeners()
  pointerDrag.value = null
  if (!drag.active) return
  markSuppressClick()
  if (drag.identity !== plannerIdentity.value) return
  if (drag.targetDay === drag.event.date && drag.targetStartMin === drag.origStartMin) return
  if (drag.event.agenda) {
    await adjust(moveAgenda(drag.event.agenda, drag.event.date, drag.targetDay, drag.targetStartMin))
  } else if (drag.event.taskId) {
    const task = data.taskById(drag.event.taskId)
    if (!task) return
    try {
      await applyTaskSchedule(
        task.id,
        scheduleAtTime(task, drag.targetDay, drag.targetStartMin, drag.event.date),
        task.editVersion,
        scheduleSnapshot(task),
        { skipOverlapConfirm: true },
      )
    } catch (error) {
      toast(error instanceof Error ? error.message : '安排未保存，请重试', 'ri-error-warning-line')
    }
  }
}

function detachResizeListeners() {
  window.removeEventListener('pointermove', updateResize)
  window.removeEventListener('pointerup', finishResize)
  window.removeEventListener('pointercancel', cancelResize)
}
function cancelResize() {
  detachResizeListeners()
  resizing.value = undefined
}
function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  if (target.isContentEditable) return true
  const tag = target.tagName
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true
  return Boolean(target.closest('[contenteditable="true"], [contenteditable=""], [role="textbox"]'))
}

function hasOpenCalendarModal(): boolean {
  if (
    ui.modal ||
    ui.openTaskId ||
    ui.searchOpen ||
    ui.helpOpen ||
    ui.assistantOpen ||
    plannerOpen.value ||
    editing.value ||
    manageFeeds.value ||
    preview.value ||
    searchPreview.value ||
    showWorkScheduleConfig.value ||
    legacyDateManager.value ||
    showTimeAnchorsConfig.value ||
    showHolidaySettings.value ||
    activeHoliday.value ||
    rangePickerOpen.value ||
    activeAnchorPopover.value
  ) {
    return true
  }
  return Boolean(document.querySelector('[role="dialog"][aria-modal="true"]'))
}

async function jumpTodayFromShortcut() {
  goToday()
  if (viewMode.value !== 'week' && viewMode.value !== 'day') return
  await nextTick()
  await nextTick()
  const card = calendarRoot.value?.querySelector<HTMLElement>('[data-task-scroll="calendar-content"]')
  if (!card) return
  recalcHourPx(card)
  await nextTick()
  const fitsWithoutScroll = card.clientHeight > 0 && card.scrollHeight <= card.clientHeight + 1
  const targetTop = fitsWithoutScroll ? 0 : timelinePosition(card, Math.max(TIMELINE_START_MIN, nowMinutes.value - 60))
  if (typeof card.scrollTo === 'function') {
    card.scrollTo({ top: targetTop, behavior: 'smooth' })
  } else {
    card.scrollTop = targetTop
  }
  rememberCalendarScroll.rememberElement(card)
}

function onTimelineKeydown(event: KeyboardEvent) {
  if (event.key === 'Escape') {
    if (pointerDrag.value) {
      event.preventDefault()
      cancelPointerDrag()
    }
    if (resizing.value) {
      event.preventDefault()
      cancelResize()
    }
    if (selecting.value) {
      event.preventDefault()
      selecting.value = null
    }
    return
  }
  if (event.metaKey || event.ctrlKey || event.altKey || event.isComposing) return
  if (isEditableTarget(event.target) || isEditableTarget(document.activeElement)) return
  if (hasOpenCalendarModal()) return
  if (event.key === '/') {
    event.preventDefault()
    void openSearch()
    return
  }
  if (event.key === 't' || event.key === 'T') {
    event.preventDefault()
    void jumpTodayFromShortcut()
    return
  }
  if (event.key === '[') {
    event.preventDefault()
    shift(-1)
    return
  }
  if (event.key === ']') {
    event.preventDefault()
    shift(1)
  }
}
onMounted(() => window.addEventListener('keydown', onTimelineKeydown))
onBeforeUnmount(() => {
  window.removeEventListener('keydown', onTimelineKeydown)
  detachPointerDragListeners()
  detachResizeListeners()
  if (suppressClickTimer) clearTimeout(suppressClickTimer)
  clearSearchHighlight()
})
watch([viewMode, selectedDate], () => {
  cancelPointerDrag()
  cancelResize()
  selecting.value = null
  selectedDayEventKey.value = null
  activeAnchorPopover.value = null
  hoveredEventRange.value = null
})
watch(plannerIdentity,()=>{
  draggingAgenda.value=undefined
  cancelPointerDrag()
  cancelResize()
  selecting.value=null
  selectedDayEventKey.value = null
  calendarSearch.value=''
  searchPreview.value=null
  clearSearchHighlight()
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
  const owner=agendaOwner.value
  try { await saveAgenda({...item, action:'SAVE',changeId:crypto.randomUUID(),future:false}) }
  catch(e) {
    if(owner!==agendaOwner.value)return
    toast(e instanceof Error?e.message:'调整失败，请重试','ri-error-warning-line')
  }
}
function beginResize(e:CalEvt,edge:'start'|'end',event:PointerEvent){
  if (event.button !== 0 || pointerDrag.value) return
  if (edge === 'start' ? !canResizeStart(e) : !canResizeEnd(e)) return
  if (!e.time || !e.endTime) return
  if (e.agenda && saving.value) return
  if (e.taskId) {
    if (scheduleState.value === 'saving' || scheduleState.value === 'error' || data.taskSaveState(e.taskId) === 'saving' || data.taskSaveState(e.taskId) === 'error') return
    if (!planningTasks.value.some((task) => task.id === e.taskId)) return
  }
  const origStartMin = minutes(e.time)
  const origEndMin = minutes(e.endTime)
  resizing.value = {
    event: e,
    eventKey: eventKey(e),
    edge,
    pointerId: event.pointerId,
    originY: event.clientY,
    originScrollTop: calendarScrollContainer()?.scrollTop ?? 0,
    origStartMin,
    origEndMin,
    startMin: origStartMin,
    endMin: origEndMin,
    identity: plannerIdentity.value,
  }
  try {
    ;(event.currentTarget as HTMLElement).setPointerCapture?.(event.pointerId)
  } catch { /* pointer capture unsupported in synthetic environments */ }
  window.addEventListener('pointermove', updateResize)
  window.addEventListener('pointerup', finishResize)
  window.addEventListener('pointercancel', cancelResize)
}
function updateResize(event:PointerEvent){
  const r=resizing.value
  if(!r || event.pointerId !== r.pointerId)return
  const scrollDelta = (calendarScrollContainer()?.scrollTop ?? 0) - r.originScrollTop
  const effectiveDeltaY = event.clientY - r.originY + scrollDelta
  const deltaMin=Math.round(((effectiveDeltaY*60)/hourPx.value)/15)*15
  if (r.edge === 'start') {
    r.startMin = Math.max(TIMELINE_START_MIN, Math.min(r.origEndMin - 15, r.origStartMin + deltaMin))
    r.endMin = r.origEndMin
  } else {
    r.startMin = r.origStartMin
    r.endMin = Math.max(Math.max(r.origStartMin + 15, TIMELINE_START_MIN + 15), Math.min(TIMELINE_END_MIN, r.origEndMin + deltaMin))
  }
}
async function finishResize(event?: PointerEvent){
  const r=resizing.value
  if(!r || (event && event.pointerId !== r.pointerId))return
  detachResizeListeners()
  resizing.value=undefined
  markSuppressClick()
  if(r.identity!==plannerIdentity.value)return
  if(r.startMin===r.origStartMin && r.endMin===r.origEndMin)return
  const e=r.event
  const nextStart = atMinute(e.date, r.startMin)
  const nextEnd = atMinute(e.date, r.endMin)
  if(e.agenda){
    const entry = r.edge === 'start'
      ? { ...e.agenda.entry, start: nextStart }
      : { ...e.agenda.entry, end: nextEnd }
    if (entry.end > entry.start) await adjust({ ...e.agenda, entry })
  } else if(e.taskId) {
    const task=data.taskById(e.taskId)
    if (!task)return
    const after: TaskSchedule = r.edge === 'start'
      ? { ...scheduleSnapshot(task), start: nextStart.slice(0, 10), startAt: nextStart }
      : { ...scheduleSnapshot(task), endAt: nextEnd }
    try { await applyTaskSchedule(task.id, after, task.editVersion, scheduleSnapshot(task), { skipOverlapConfirm: true }) }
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
    ? Math.min(TIMELINE_END_MIN - 15, Math.max(TIMELINE_START_MIN, TIMELINE_START_MIN + Math.floor(((event.clientY - bounds.top) * 60 / hourPx.value) / 15) * 15))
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
const rangePickerOpen = ref(false)
const rangePickerWrap = ref<HTMLElement | null>(null)
function onRangePickerOutside(event: MouseEvent) {
  if (!rangePickerOpen.value) return
  if (rangePickerWrap.value && !rangePickerWrap.value.contains(event.target as Node)) {
    rangePickerOpen.value = false
  }
}
onMounted(() => window.addEventListener('mousedown', onRangePickerOutside))
onBeforeUnmount(() => window.removeEventListener('mousedown', onRangePickerOutside))
useOverlayDismiss(() => rangePickerOpen.value, () => { rangePickerOpen.value = false })
useOverlayDismiss(() => showWorkScheduleConfig.value, closeWorkScheduleConfig)
useOverlayDismiss(() => showHolidaySettings.value, closeHolidaySettings)
useOverlayDismiss(() => !!activeHoliday.value, closeHolidayDetail)
</script>

<template>
  <div ref="calendarRoot" @scroll.capture="rememberCalendarScroll" class="cal wao-page-frame" :class="`cal-${viewMode}`">
    <div class="cal-body" :class="{ 'has-planner':sidebarOpen }">
      <div v-show="sidebarOpen" class="agenda-sidebar-pane" :style="{ width: `${sidebarWidth}px` }">
      <aside v-scroll-indicator class="agenda-sidebar" aria-label="日程导航">
        <AgendaMiniMonth :selected="selectedDate" :today="data.today" :days="markedDays" :labels="DOWS" @select="selectedDate=$event;closeNarrowSidebar()" />
        <div class="calendar-search" :class="{ expanded: searchOpen || calendarSearch }" @focusout="!calendarSearch && (searchOpen = false)"><button class="search-toggle" type="button" aria-label="展开日程搜索" title="搜索日程 (/)" :aria-expanded="searchOpen || !!calendarSearch" @click="openSearch"><i class="ri-search-line"></i></button><input ref="searchInput" v-model="calendarSearch" type="search" aria-label="搜索日程事项" placeholder="搜索日程、任务、节日…" @keydown.esc="closeSearch" /><div v-if="calendarSearch.trim()" class="calendar-search-results"><button v-for="(result, index) in searchResults" :key="`${result.date}-${result.title}-${index}`" type="button" @click="selectSearchResult(result)"><span class="search-result-date wao-tabular">{{ result.date }}</span><span><b>{{ result.title }}</b><small><template v-if="result.time"><span class="wao-tabular">{{ result.time }}<template v-if="result.endTime">–{{ result.endTime }}</template></span> · </template>{{ result.kind }}<template v-if="result.sourceLabel"> · {{ result.sourceLabel }}</template></small></span></button><div v-if="!searchResults.length" class="calendar-search-empty">没有找到匹配事项</div></div></div>
        <div class="source-list sidebar-group">
          <button
            type="button"
            class="sidebar-group-head"
            aria-label="展开或收起我的日历"
            :class="{ collapsed: !myCalendarOpen }"
            :aria-expanded="myCalendarOpen"
            @click="myCalendarOpen = !myCalendarOpen"
          >
            <i class="ri-arrow-down-s-fill sidebar-group-caret" aria-hidden="true" />
            <span>我的日历</span>
          </button>
          <div v-show="myCalendarOpen" class="sidebar-group-list">
            <label v-for="(label,key) in displaySources" :key="key" class="source-check" :class="sourceDotClass[key]">
              <input class="feishu-check-input" type="checkbox" :checked="!hiddenSources.hidden.includes(key)" @change="toggleSource(key)" />
              <span class="feishu-check-box" :class="{ checked: !hiddenSources.hidden.includes(key) }" aria-hidden="true"><i class="ri-check-line" /></span>
              <span class="source-label">{{ label }}</span>
            </label>
            <button
              class="source-check completed-toggle dot-completed"
              type="button"
              role="switch"
              aria-label="显示已完成任务"
              :aria-checked="showCompletedTasks"
              title="显示或隐藏已完成任务"
              @click="showCompletedTasks = !showCompletedTasks"
            >
              <span class="feishu-check-box" :class="{ checked: showCompletedTasks }" aria-hidden="true"><i class="ri-check-line" /></span>
              <span class="source-label">显示已完成</span>
            </button>
            <button v-if="unavailable && agendaOwner" type="button" class="local-sync-hint" aria-label="本机日程模式，点击重试同步" title="服务端日程接口尚未发布，当前日程保存在本机；点击可重试连接" @click="refresh">
              <i class="ri-computer-line" aria-hidden="true" />
              <span>本机日程模式 · 点击重试同步</span>
            </button>
          </div>
        </div>
        <div v-if="canManageExternalFeeds" class="source-list sidebar-group external-calendar-group">
          <div class="sidebar-group-row">
            <button
              type="button"
              class="sidebar-group-head"
              aria-label="展开或收起外部日历"
              :class="{ collapsed: !externalCalendarOpen }"
              :aria-expanded="externalCalendarOpen"
              @click="externalCalendarOpen = !externalCalendarOpen"
            >
              <i class="ri-arrow-down-s-fill sidebar-group-caret" aria-hidden="true" />
              <span>外部日历</span>
            </button>
            <button
              type="button"
              class="sidebar-group-action"
              title="管理外部日程"
              aria-label="管理外部日程"
              @click="manageFeeds = true"
            >
              <i class="ri-add-line" aria-hidden="true" />
            </button>
          </div>
          <div v-show="externalCalendarOpen" class="sidebar-group-list">
            <label
              v-for="group in externalAccountGroups"
              :key="group.key"
              class="source-check"
              :style="{ '--cal-check-color': group.color }"
              :title="group.title"
            >
              <input
                class="feishu-check-input"
                type="checkbox"
                :checked="isExternalGroupVisible(group)"
                @change="toggleExternalGroup(group)"
              />
              <span
                class="feishu-check-box"
                :class="{ checked: isExternalGroupVisible(group) }"
                aria-hidden="true"
              >
                <i class="ri-check-line" />
              </span>
              <span class="source-label">{{ group.label }}</span>
            </label>
            <button
              v-if="!externalAccountGroups.length"
              type="button"
              class="external-empty-entry"
              :aria-label="hasMacCalendar ? '接入 Mac 系统日历或订阅' : '添加外部日历订阅'"
              @click="manageFeeds = true"
            >
              <i class="ri-links-line" aria-hidden="true" />
              <span>{{ hasMacCalendar ? '接入 Mac 系统日历或订阅' : '添加外部日历订阅' }}</span>
            </button>
          </div>
        </div>
        <details class="calendar-auxiliary sidebar-group">
          <summary class="sidebar-group-head">
            <i class="ri-arrow-down-s-fill sidebar-group-caret" aria-hidden="true" />
            <span>天气与辅助工具</span>
            <span v-if="weather.error || (weather.prefs.calendarVisible && (weather.forecastError || weather.stale))" class="auxiliary-status" role="status">天气暂不可用</span>
          </summary>
          <div class="calendar-auxiliary-content">
            <div class="calendar-visibility" role="group" aria-label="日程显示内容">
              <button class="calendar-visibility-toggle dot-weather" type="button" role="switch" aria-label="显示日程天气" :aria-checked="weather.prefs.calendarVisible" :disabled="!weather.loaded || weather.saving" title="显示或隐藏日程天气" @click="toggleWeatherVisibility('calendarVisible')"><span class="feishu-check-box" :class="{ checked: weather.prefs.calendarVisible }" aria-hidden="true"><i class="ri-check-line" /></span><span class="source-label">天气</span></button>
              <button class="calendar-visibility-toggle dot-readings" type="button" role="switch" aria-label="显示已保存卦名" :aria-checked="weather.prefs.readingsVisible" :disabled="!weather.loaded || weather.saving" title="显示或隐藏已保存卦名" @click="toggleWeatherVisibility('readingsVisible')"><span class="feishu-check-box" :class="{ checked: weather.prefs.readingsVisible }" aria-hidden="true"><i class="ri-check-line" /></span><span class="source-label">卦名</span></button>
              <button class="calendar-visibility-toggle work-week-visibility dot-workweek" type="button" role="switch" aria-label="显示大小周标记" :aria-checked="showWorkWeek" title="只控制日程标记，不关闭大小周配置" @click="showWorkWeek = !showWorkWeek"><span class="feishu-check-box" :class="{ checked: showWorkWeek }" aria-hidden="true"><i class="ri-check-line" /></span><span class="source-label">大小周</span></button>
              <button class="calendar-visibility-toggle attendance-toggle dot-attendance" type="button" role="switch" aria-label="显示我的考勤" :aria-checked="attendanceMode" title="显示或隐藏我的考勤" @click="toggleAttendanceMode"><span class="feishu-check-box" :class="{ checked: attendanceMode }" aria-hidden="true"><i class="ri-check-line" /></span><span class="source-label">考勤</span></button>
            </div>
            <label v-if="agendaOwner" class="source-check anchor-sidebar-toggle">
              <span class="source-label">时间锚点</span>
              <WaoSwitch
                :model-value="timeAnchors.localVisible"
                aria-label="显示时间锚点"
                @update:model-value="timeAnchors.setLocalVisible($event)"
              />
            </label>
            <div v-if="dismissedTodayAnchors.length > 0" class="anchor-sidebar-dismissed">
              <span>今天已忽略 {{ dismissedTodayAnchors.length }} 项</span>
              <button type="button" class="anchor-sidebar-restore" @click="restoreDismissedTodayAnchors">恢复显示</button>
            </div>
            <label v-if="agendaOwner && !unavailable" class="source-check rhythm-check dot-personal">
              <input v-model="showRhythm" class="feishu-check-input" type="checkbox" />
              <span class="feishu-check-box" :class="{ checked: showRhythm }" aria-hidden="true"><i class="ri-check-line" /></span>
              <span class="source-label">今日节奏参考</span>
            </label>
            <small v-if="rhythmError">{{ rhythmError }}</small>
            <div class="aux-links">
              <WaoButton class="moka-entry" variant="ghost" aria-label="Moka 考勤与工时统计" :aria-expanded="showAttendance" @click="openAttendance"><i class="ri-time-line" aria-hidden="true" />Moka 考勤 · 工时统计</WaoButton>
              <WaoButton v-if="canManageExternalFeeds" variant="ghost" aria-label="管理外部日程" @click="manageFeeds=true"><i class="ri-links-line" aria-hidden="true" />管理外部日程</WaoButton>
            </div>
          </div>
        </details>
        <div v-show="false" aria-hidden="true">
          <WeatherPanel ref="weatherPanel" surface="calendar" :date="data.today" toolbar />
        </div>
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

      <div class="cal-main">
        <div class="cal-floating-feedback" aria-live="polite">
          <Transition name="cal-toast-fade">
            <div v-if="feedback" class="cal-save-toast" data-save-toast="true" role="status">
              <i class="ri-checkbox-circle-fill cal-toast-icon" aria-hidden="true" />
              <span class="cal-toast-text">{{ feedback }}</span>
              <button v-if="undo && feedback !== '保存成功'" type="button" class="cal-toast-action" :disabled="saving" @click="rollback">撤销</button>
            </div>
          </Transition>
          <div v-if="scheduleChange" class="schedule-feedback" :class="{ 'is-saved': scheduleState === 'saved' && !scheduleChanged, 'is-error': scheduleState === 'error' }" role="status">
            <i v-if="scheduleState === 'saved' && !scheduleChanged" class="ri-checkbox-circle-fill cal-toast-icon" aria-hidden="true" />
            <span v-if="scheduleState === 'saving'">正在保存执行安排…</span>
            <span v-else-if="scheduleState === 'error'">保存失败，执行安排已保留在本机。{{ data.taskSaveError(scheduleChange.id) }}</span>
            <span v-else-if="scheduleChanged">任务已有后续更新，本次安排不能再撤销。</span>
            <span v-else>{{ scheduleChange.undone ? '已撤销执行安排调整' : '执行安排已保存' }} · 截止日期不变</span>
            <button v-if="scheduleState === 'error' && !data.taskConflicts[scheduleChange.id]" @click="saveSchedule">重试保存安排</button>
            <button v-if="canUndoSchedule" @click="undoSchedule">撤销本次安排</button>
            <button v-if="data.taskById(scheduleChange.id)?.startAt" @click="locateCalendarTime('schedule')">查看时段</button>
            <button @click="ui.openTask(scheduleChange.id)">打开任务</button>
          </div>
        </div>
        <div class="cal-top" data-tauri-drag-region="deep">
          <div class="cal-heading-row">
            <WaoButton variant="ghost" class="sidebar-btn" aria-label="日程侧栏" :aria-expanded="sidebarOpen" @click="sidebarOpen=!sidebarOpen"><i class="ri-menu-line" /></WaoButton>
            <div class="date-navigation" aria-label="日期导航">
              <button class="today-btn" aria-label="回到今天" title="回到今天 (T)" @click="goToday">今天</button>
              <button class="nav-btn" aria-label="上一时间段" title="上一时间段 ([)" @click="shift(-1)"><i class="ri-arrow-left-s-line"></i></button>
              <button class="nav-btn" aria-label="下一时间段" title="下一时间段 (])" @click="shift(1)"><i class="ri-arrow-right-s-line"></i></button>
              <div ref="rangePickerWrap" class="range-picker-wrap">
                <button
                  type="button"
                  class="range-picker"
                  :title="`${fullRangeTitle} · 点击快速跳转日期`"
                  :aria-label="`切换日期范围：${fullRangeTitle}`"
                  :aria-expanded="rangePickerOpen"
                  @click="rangePickerOpen = !rangePickerOpen"
                >
                  <span class="range-title">{{ rangeTitle }}</span>
                  <i class="ri-arrow-down-s-line range-caret" aria-hidden="true" />
                </button>
                <input v-model="selectedDate" class="date-picker" type="date" aria-label="选择日程日期" tabindex="-1" />
                <div v-if="rangePickerOpen" class="range-picker-popover" data-tauri-drag-region="false" role="dialog" aria-label="快速选择日期">
                  <AgendaMiniMonth
                    :selected="selectedDate"
                    :today="data.today"
                    :days="markedDays"
                    :labels="DOWS"
                    @select="selectedDate = $event; rangePickerOpen = false"
                  />
                </div>
              </div>
            </div>
            <span v-if="toolbarLunarLabel" class="toolbar-lunar" :title="toolbarLunarLabel">{{ toolbarLunarLabel }}</span>
            <div v-if="viewMode==='week' || viewMode==='day'" class="timeline-locate">
              <button type="button" class="locate-chip" aria-label="定位到当前时间" @click="locateCalendarTime('now')">当前时间</button>
            </div>
            <div class="spacer"></div>
            <button v-if="!weather.loaded && weather.error" class="weather-visibility-retry" type="button" @click="weather.load()">天气设置读取失败 · 重试</button>
            <button v-if="holiday?.error" class="holiday-status error" @click="loadHolidays"><i class="ri-refresh-line"></i>节假日加载失败 · 重试</button>
            <button v-if="agendaError" type="button" class="toolbar-status-icon is-error" :title="`${agendaError} · 点击重试`" :aria-label="`${agendaError} · 重试`" @click="refresh"><i class="ri-refresh-line" aria-hidden="true" /></button>
            <button v-if="hasExternalFeedIssue" type="button" class="toolbar-status-icon" title="外部日程不完整 · 点击查看来源" aria-label="外部日程不完整 · 查看来源" @click="manageFeeds=true"><i class="ri-error-warning-line" aria-hidden="true" /></button>
            <button v-if="readingsError" type="button" class="toolbar-status-icon is-error" role="alert" :title="`${readingsError} · 点击重试读取卦名`" aria-label="重试读取卦名" @click="loadCalendarReadings"><i class="ri-refresh-line" aria-hidden="true" /></button>
            <div class="view-switch" role="group" aria-label="日程视图切换"><button type="button" aria-label="年视图" :class="{ on: viewMode === 'year' }" @click="viewMode = 'year'">年</button><button type="button" aria-label="月视图" :class="{ on: viewMode === 'month' }" @click="viewMode = 'month'">月</button><button type="button" aria-label="周视图" :class="{ on: viewMode === 'week' }" @click="viewMode = 'week'">周</button><button type="button" aria-label="日视图" :class="{ on: viewMode === 'day' }" @click="viewMode = 'day'">日</button></div>
            <WaoButton v-if="agendaOwner" variant="primary" class="new-agenda" aria-label="创建日程" @click="createAt(selectedDate)"><i class="ri-add-line" aria-hidden="true" />创建日程</WaoButton>
            <WaoButton v-else class="calendar-create" variant="primary" :aria-label="`在 ${selectedDate} 新建任务或提醒事项`" :title="`在 ${selectedDate} 创建`" @click="quickCreate(selectedDate)"><i class="ri-add-line" aria-hidden="true"></i><span>创建</span></WaoButton>
            <details name="calendar-toolbar-menu" class="calendar-menu calendar-settings-menu"><summary aria-label="日程设置"><i class="ri-settings-3-line" aria-hidden="true"></i><span>日程设置</span></summary><div class="calendar-menu-popover" data-tauri-drag-region="false">
              <button type="button" aria-label="新建任务" @click="quickCreate(selectedDate)"><i class="ri-task-line" aria-hidden="true"></i><span><b>新建任务</b><small>{{ selectedDate }}</small></span></button>
              <button class="mobile-day-records" type="button" aria-label="查看当天记录" @click="router.push({ path: '/todo', query: { date: selectedDate } })"><i class="ri-calendar-check-line" aria-hidden="true"></i><span><b>查看当天记录</b><small>{{ selectedDate }}</small></span></button>
              <button type="button" aria-label="任务排期" @click="plannerOpen = true"><i class="ri-calendar-todo-line" aria-hidden="true"></i><span><b>任务排期</b><small>将待办安排到日程时段</small></span></button>
              <button type="button" aria-label="天气位置设置" @click="weatherPanel?.openSettings()"><i class="ri-sun-line" aria-hidden="true"></i><span><b>天气位置</b><small>选择或更换天气城市</small></span></button>
              <button class="holiday-settings-entry" type="button" aria-label="节日设置" @click="openHolidaySettings"><i class="ri-earth-line" aria-hidden="true"></i><span><b>节日设置</b><small v-if="holidaySettings">{{ holidaySettings.selectedInternationalCategories.length }} 类国际节日</small></span></button>
              <button type="button" aria-label="日期记录管理" @click="legacyDateManager = true"><i class="ri-calendar-event-line" aria-hidden="true"></i><span><b>日期记录</b><small>倒数日、纪念日与生日</small></span></button>
              <button class="work-schedule" type="button" aria-label="大小周工作制配置" @click="openWorkScheduleConfig"><span class="cd-dot" :style="{ background: workScheduleState.dot }"></span><span><b>大小周配置</b><small>{{ workScheduleState.label }}</small></span></button>
              <button v-if="agendaOwner" class="time-anchors-menu-entry" type="button" aria-label="时间锚点配置" @click="openTimeAnchorsConfig(null, $event)"><i class="ri-compass-3-line" aria-hidden="true"></i><span><b>时间锚点</b><small>{{ timeAnchorsMenuCaption }}</small></span></button>
            </div></details>
          </div>
        </div>
        <div v-scroll-indicator class="cal-card" data-task-scroll="calendar-content" tabindex="0" aria-label="日程内容，可滚动查看" @wheel="hasManualTimelineScroll = true" @pointerdown="hasManualTimelineScroll = true">
        <template v-if="viewMode === 'month'"><div class="dows">
          <div v-for="d in DOWS" :key="d" class="dow">{{ d }}</div>
        </div>
        <div v-for="(wk, wi) in month.weeks" :key="wi" class="week">
          <div
            v-for="dy in wk"
            :key="dy.iso"
            :data-date="dy.iso"
            class="day"
            :class="{ 'drop-target': dragTaskId || draggingAgenda, 'drop-over': dragOverDay === dy.iso, 'attendance-missing': dayAttendance(dy.iso).status === 'missing', 'attendance-anomaly': dayAttendance(dy.iso).status === 'anomaly', 'attendance-leave': dayAttendance(dy.iso).status === 'leave' }"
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
                :data-search-event-key="eventKey(ev)"
                :class="{ past: pastEvent(ev), completed: ev.completed, 'task-execution': ev.taskId && !ev.deadline, 'task-deadline': ev.taskId && ev.deadline, 'is-search-highlight': highlightedSearchEventKey === eventKey(ev) }"
                :aria-label="(ev.time ? ev.time + ' ' : '') + ev.title"
                :title="(ev.time ? `${ev.time} ${ev.tooltip || ev.title}` : (ev.tooltip || ev.title)) + (ev.taskId ? '（拖动只调整执行安排）' : '')"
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
          <div class="timeline" :class="{ single: viewMode === 'day', 'is-dragging-event': !!pointerDrag?.active, 'is-resizing-event': !!resizing }" @mouseup="finishTimeSelection">
            <div class="time-axis-head">GMT+8</div>
            <div
              v-for="(day, index) in timelineDays"
              :key="`head-${day.iso}`"
              class="week-date"
              role="button"
              tabindex="0"
              :class="{ today: day.isToday }"
              @keydown.enter="openDay(day.iso)"
              @keydown.space.prevent="openDay(day.iso)"
              @click="openDay(day.iso)"
              @dragover.prevent
              @drop.stop.prevent="onDropDay(day.iso)"
            >
              <div class="week-head-top">
                <span class="week-dow">{{ viewMode === 'week' ? `周${DOWS[index]}` : day.label }}</span>
                <button
                  v-for="(w, wi) in day.items.filter((item) => item.kind === '天气')"
                  :key="`w-${wi}`"
                  type="button"
                  class="week-weather"
                  :title="w.sourceLabel || w.title"
                  @click.stop="w.go?.()"
                >
                  {{ w.title }}
                </button>
              </div>
              <div class="week-head-bottom">
                <span class="week-day-num wao-tabular" :class="{ today: day.isToday }">{{ day.dayNum }}</span>
                <span class="week-lunar" :class="{ 'is-full': viewMode === 'day' }">{{ viewMode === 'day' ? lunarFullLabel(day.iso) : lunarLabel(day.iso) }}</span>
                <span v-if="day.workWeek" class="timeline-work-week" :class="day.workWeek.type">{{ day.workWeek.label }}</span>
                <button
                  v-if="dayAttendance(day.iso).caption"
                  type="button"
                  class="head-pill day-attendance"
                  :class="dayAttendance(day.iso).status"
                  @click.stop="selectedAttendanceDate = day.iso"
                >
                  {{ dayAttendance(day.iso).caption }}
                </button>
              </div>
            </div>
            <div class="all-day-row" :class="{ 'is-expanded': allDayExpanded }">
              <div class="all-day-row-grid">
                <div class="all-day-axis-cell">
                  <button
                    v-if="hasOverflowAllDay || allDayExpanded"
                    type="button"
                    class="all-day-toggle-btn"
                    :class="{ expanded: allDayExpanded }"
                    :aria-expanded="allDayExpanded"
                    :aria-label="allDayExpanded ? '收起全天事项' : '展开全部全天事项'"
                    :title="allDayExpanded ? '收起全天事项' : '展开全部全天事项'"
                    @click="allDayExpanded = !allDayExpanded"
                  >
                    <i :class="allDayExpanded ? 'ri-arrow-up-s-line' : 'ri-arrow-down-s-line'" aria-hidden="true" />
                  </button>
                </div>
                <div
                  v-for="day in timelineDays"
                  :key="`allday-${day.iso}`"
                  class="all-day-cell"
                  :data-all-day-date="day.iso"
                  :class="{ 'is-drop-ready': dragTaskId || draggingAgenda, 'is-drop-over': dragOverDay === `allday:${day.iso}` }"
                  @dragover.prevent="(dragTaskId || draggingAgenda) && (dragOverDay = `allday:${day.iso}`)"
                  @dragleave="dragOverDay === `allday:${day.iso}` && (dragOverDay = null)"
                  @drop.stop.prevent="onDropDay(day.iso)"
                >
                  <div
                    v-for="(ev, ei) in visibleAllDayItems(day)"
                    :key="`ad-${eventKey(ev)}-${ei}`"
                    class="all-day-item"
                    :data-search-event-key="eventKey(ev)"
                    :class="[allDayItemClass(ev), { 'is-search-highlight': highlightedSearchEventKey === eventKey(ev) }]"
                    :style="ev.source === 'external' ? { '--ext-color': ev.color } : undefined"
                    :draggable="!resizing && (!!ev.agenda || (!!ev.taskId && !ev.completed))"
                    @contextmenu="ev.taskId && ($event.preventDefault(), editCalendarTask(ev.taskId))"
                    @dragstart="startEventDrag(ev, $event)"
                    @dragend="onDragEnd"
                  >
                    <button
                      v-if="ev.taskId"
                      type="button"
                      class="all-day-task-check"
                      :class="{ checked: ev.completed }"
                      :aria-label="ev.completed ? `取消完成任务：${ev.title}` : `完成任务：${ev.title}`"
                      :aria-pressed="!!ev.completed"
                      :title="ev.completed ? '取消完成' : '标记完成'"
                      @mousedown.stop
                      @click.stop="toggleCalendarTaskComplete(ev.taskId)"
                    >
                      <i v-if="ev.completed" class="ri-check-line" aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      class="all-day-item-main"
                      :title="ev.tooltip || ev.title"
                      @click.stop="onAllDayItemClick(ev)"
                      @dblclick.stop="onDayEventDblClick(ev)"
                    >
                      {{ ev.title }}
                    </button>
                  </div>
                  <button
                    v-if="hiddenAllDayCount(day) > 0"
                    type="button"
                    class="all-day-more"
                    @click.stop="allDayExpanded = true"
                  >
                    还有 {{ hiddenAllDayCount(day) }} 项
                  </button>
                  <button
                    v-else-if="allDayExpanded && dayAllDayItems(day).length > ALL_DAY_COLLAPSED_LIMIT"
                    type="button"
                    class="all-day-more all-day-collapse"
                    @click.stop="allDayExpanded = false"
                  >
                    收起
                  </button>
                </div>
              </div>
            </div>
            <div class="time-axis" :style="{ height: `${TIMELINE_HOURS * hourPx}px` }">
              <span v-for="hour in hours" :key="hour" :style="{ top: `${(hour - TIMELINE_START_HOUR) * hourPx}px` }">{{ String(hour).padStart(2, '0') }}:00</span>
            </div>
            <div
              v-for="day in timelineDays"
              :key="day.iso"
              :data-time-day="day.iso"
              class="time-day"
              :style="{ height: `${TIMELINE_HOURS * hourPx}px` }"
              @dragover.prevent @drop.stop.prevent="onDropTime(day.iso,null,$event)"
            >
              <div
                v-for="hour in hours"
                :key="hour"
                class="time-slot"
                :data-hour="hour"
                :class="{ 'slot-drop-over':dragOverDay===day.iso+':'+hour }"
                @dragover.prevent="(dragTaskId || draggingAgenda) && (dragOverDay=day.iso+':'+hour)"
                @dragleave="dragOverDay=null"
                @drop.stop.prevent="onDropTime(day.iso,hour,$event)"
                :style="{ top: `${(hour - TIMELINE_START_HOUR) * hourPx}px`, height: `${hourPx}px` }"
                :title="`${day.iso} ${String(hour).padStart(2, '0')}:00，拖拽选择时间段`"
                @mousedown.prevent="startTimeSelection(day.iso, hour,$event)"
                @mousemove="extendTimeSelection(day.iso,hour,$event)"
                @mouseenter="extendTimeSelection(day.iso, hour,$event)"
              ></div>
              <div v-for="block in visibleRhythmBlocks" :key="block.id" class="rhythm-bg" :style="rhythmStyle(block)">
                <button type="button" :title="block.start+'–'+block.end+' · 创建日程'" @click="useBlock(day.iso,block)">＋ {{ block.title }}</button>
              </div>
              <template v-if="timelineAnchorLayouts.get(day.iso)">
                <div
                  v-if="timelineAnchorLayouts.get(day.iso)!.twilight"
                  class="anchor-twilight"
                  :class="{ 'is-arrived': timelineAnchorLayouts.get(day.iso)!.twilight!.arrived }"
                  :style="{
                    top: `${timelineAnchorLayouts.get(day.iso)!.twilight!.topPx}px`,
                    ...anchorToneCssVars(timelineAnchorLayouts.get(day.iso)!.twilight!.tone),
                  }"
                  aria-hidden="true"
                />
                <div
                  v-for="item in timelineAnchorLayouts.get(day.iso)!.items"
                  :key="`anchor-line-${day.iso}-${item.anchor.id}`"
                  class="anchor-line"
                  :class="[`phase-${item.phase.phase}`, { 'is-solid': item.phase.isSolid }]"
                  :style="{
                    top: `${item.topPx}px`,
                    '--anchor-line-opacity': String(item.phase.lineOpacity),
                    ...anchorToneCssVars(item.anchor.tone),
                  }"
                  aria-hidden="true"
                />
                <div
                  v-if="timelineAnchorLayouts.get(day.iso)!.earlyAnchors.length && (viewMode === 'day' || day.isToday)"
                  class="anchor-early-rail"
                >
                  <button
                    v-for="early in timelineAnchorLayouts.get(day.iso)!.earlyAnchors"
                    :key="`anchor-early-${day.iso}-${early.id}`"
                    type="button"
                    class="anchor-early-chip"
                    :data-anchor-id="early.id"
                    :style="anchorToneCssVars(early.tone)"
                    :title="`${early.time} ${early.title} · 早于 07:00 时间轴起点，点击管理`"
                    @mousedown.stop
                    @click.stop="openAnchorPopover(early, day.iso, $event)"
                  >
                    <span class="anchor-early-arrow" aria-hidden="true">↑</span>
                    <span class="wao-tabular">{{ early.time }}</span>
                    <span class="anchor-pill-title">{{ early.title }}</span>
                  </button>
                </div>
                <template v-for="item in timelineAnchorLayouts.get(day.iso)!.items" :key="`anchor-pill-${day.iso}-${item.anchor.id}`">
                  <button
                    v-if="viewMode === 'day' || day.isToday"
                    type="button"
                    class="anchor-pill"
                    :class="[
                      `phase-${item.phase.phase}`,
                      {
                        'has-surface': item.phase.hasSurface,
                        'is-event-hovered': isAnchorOverlappedByHoveredEvent(day.iso, item.minutes),
                        'is-compact-col': viewMode === 'week',
                        'is-event-yielded': viewMode === 'week' && item.overlapsEvent,
                      },
                    ]"
                    :data-anchor-id="item.anchor.id"
                    :data-anchor-phase="item.phase.phase"
                    :aria-expanded="activeAnchorPopover?.anchor.id === item.anchor.id && activeAnchorPopover?.dayIso === day.iso"
                    :title="`${item.anchor.time} ${item.anchor.title} · ${anchorScheduleSummary(item.anchor)} · ${anchorRelativeDescription(item.anchor, nowMinutes, day.isToday)}`"
                    :style="{
                      top: `${item.pillTopPx}px`,
                      '--anchor-shift-x': `${-item.offsetX}px`,
                      '--anchor-pill-opacity': String(item.phase.pillOpacity),
                      ...anchorToneCssVars(item.anchor.tone),
                    }"
                    @mousedown.stop
                    @click.stop="openAnchorPopover(item.anchor, day.iso, $event)"
                  >
                    <span class="anchor-pill-dot" aria-hidden="true" />
                    <span v-if="viewMode === 'day'" class="anchor-pill-time wao-tabular">{{ item.anchor.time }}</span>
                    <span class="anchor-pill-title">{{ item.anchor.title }}</span>
                    <span
                      v-if="viewMode === 'day' ? item.phase.suffix : item.phase.compactSuffix"
                      class="anchor-pill-suffix wao-tabular"
                    >{{ viewMode === 'day' ? item.phase.suffix : item.phase.compactSuffix }}</span>
                  </button>
                  <span
                    v-else
                    class="anchor-week-tick"
                    :style="{
                      top: `${item.topPx}px`,
                      ...anchorToneCssVars(item.anchor.tone),
                    }"
                    :title="`${item.anchor.time} ${item.anchor.title}（${anchorScheduleSummary(item.anchor)}）`"
                  />
                </template>
              </template>
              <div v-if="day.iso===nowClock.slice(0,10) && showNowLine" class="now-line" :style="{top:minuteToTopPx(nowMinutes)+'px'}"><time>{{ nowClock.slice(11,16) }}</time></div>
              <div v-if="selectionStyle(day.iso)" class="time-selection" :style="selectionStyle(day.iso)!">
                <span class="sel-title">添加日程</span>
                <span class="sel-time wao-tabular">{{ formatMinuteClock(selectedSlot(day.iso)!.from) }} - {{ formatMinuteClock(selectedSlot(day.iso)!.to) }}</span>
              </div>
              <button
                v-for="(event, eventIndex) in day.items.filter(isTimelineEventVisible)"
                :key="eventIndex"
                class="timeline-event"
                :data-search-event-key="eventKey(event)"
                :aria-label="`${displayEventStart(event)}–${displayEventEnd(event)} ${event.title}`"
                :data-short="isShortTimelineEvent(event)"
                :data-stack-depth="eventLayout(event).stackDepth"
                :data-col="eventLayout(event).col"
                :data-col-count="eventLayout(event).colCount"
                :class="{
                  past: pastEvent(event),
                  completed: event.completed,
                  'is-agenda': !!event.agenda,
                  'is-editable': isEventEditable(event),
                  'is-stacked': eventLayout(event).stackDepth > 0,
                  'is-selected': isEventSelected(event),
                  'is-focused-timebox': Boolean(focusedTaskId && event.taskId === focusedTaskId && !event.deadline),
                  'is-search-highlight': highlightedSearchEventKey === eventKey(event),
                  'is-drag-origin': pointerDrag?.active && pointerDrag.eventKey === eventKey(event),
                  'is-resizing': resizing?.eventKey === eventKey(event),
                  'task-execution': event.taskId && !event.deadline,
                  'task-deadline': event.taskId && event.deadline,
                }"
                :style="eventStyle(event)"
                :title="event.taskId ? '拖动调整执行时间；右键精确安排；点击打开任务' : `${event.title}（${displayEventStart(event)} - ${displayEventEnd(event)}）`"
                @contextmenu="event.taskId && ($event.preventDefault(),editCalendarTask(event.taskId))"
                @mouseenter="onTimelineEventMouseEnter(event)"
                @mouseleave="onTimelineEventMouseLeave"
                @mousedown.stop
                @pointerdown.stop="beginEventPointerDrag(event, $event)"
                @click="onTimelineEventClick(event)"
                @dblclick.stop="onDayEventDblClick(event)"
              >
                <i
                  v-if="canResizeStart(event)"
                  class="duration-grip duration-grip-top"
                  data-resize-edge="start"
                  title="拖动调整开始时间"
                  @click.stop
                  @pointerdown.stop.prevent="beginResize(event, 'start', $event)"
                />
                <span class="ev-card-title"><span class="ev-card-title-text">{{ event.title }}</span><i v-if="event.agenda && event.agenda.entry.repeat !== 'NONE'" class="ri-repeat-line ev-repeat-ico" aria-hidden="true" /></span>
                <b class="wao-tabular"><i class="ri-time-line ev-time-ico" aria-hidden="true" />{{ displayEventStart(event) }}<time v-if="displayEventEnd(event)"> - {{ displayEventEnd(event) }}</time></b>
                <i
                  v-if="canResizeEnd(event)"
                  class="duration-grip duration-grip-bottom"
                  data-resize-edge="end"
                  title="拖动调整结束时间"
                  @click.stop
                  @pointerdown.stop.prevent="beginResize(event, 'end', $event)"
                />
              </button>
              <div
                v-if="pointerDrag?.active && pointerDrag.targetDay === day.iso"
                class="timeline-event timeline-event-preview"
                :class="{
                  'is-agenda': !!pointerDrag.event.agenda,
                  'task-execution': pointerDrag.event.taskId && !pointerDrag.event.deadline,
                  'task-deadline': pointerDrag.event.taskId && pointerDrag.event.deadline,
                }"
                data-drag-preview="true"
                :data-short="pointerDrag.targetEndMin - pointerDrag.targetStartMin < 50"
                :style="dragPreviewStyle()"
                aria-hidden="true"
              >
                <span class="ev-card-title">{{ pointerDrag.event.title }}</span>
                <b class="wao-tabular">{{ formatMinuteClock(pointerDrag.targetStartMin) }}<time> - {{ formatMinuteClock(pointerDrag.targetEndMin) }}</time></b>
              </div>

            </div>
          </div>
        </template>
        <template v-else><div class="year-view"><button v-for="item in yearMonths" :key="item.index" class="year-month" @click="calM = item.index; selectMonth()"><b>{{ item.title }}</b><span>{{ item.count ? `${item.count} 项日程` : '暂无日程' }}</span></button></div></template>
        </div>
      </div>

      <aside v-if="viewMode === 'day' && dayInspectorDay" v-scroll-indicator class="day-inspector" aria-label="当日详情">
        <div class="day-inspector-summary">
          <div class="day-inspector-date-row">
            <strong class="day-inspector-date">{{ dayInspectorDay.label }}</strong>
            <span class="day-inspector-dow">{{ dayInspectorWeekday }}</span>
          </div>
          <div class="day-inspector-lunar">{{ lunarFullLabel(dayInspectorDay.iso) }}</div>
          <div class="day-inspector-meta">
            <span>{{ dayInspectorTimedEvents.length }} 项时间日程</span>
            <span v-if="dayInspectorAllDayEvents.length">· {{ dayInspectorAllDayEvents.length }} 项全天事项</span>
            <span v-if="dayInspectorWeather">· {{ dayInspectorWeather.title }}</span>
            <button
              v-for="anchor in dayInspectorAnchors"
              :key="`ins-anchor-${anchor.id}`"
              type="button"
              class="day-inspector-anchor-note"
              :style="anchorToneCssVars(anchor.tone)"
              :title="`定位到 ${anchor.time} ${anchor.title}`"
              @click="scrollToAnchorTime(anchor.time)"
            >
              · {{ anchor.title }} <span class="wao-tabular">{{ anchor.time }}</span>
            </button>
          </div>
        </div>

        <div v-if="selectedDayEvent" class="day-inspector-detail">
          <div class="day-inspector-detail-head">
            <span class="day-inspector-accent" :style="{ background: selectedDayEvent.color }" aria-hidden="true" />
            <div class="day-inspector-detail-title-wrap">
              <h3 class="day-inspector-detail-title">{{ selectedDayEvent.title }}</h3>
              <span class="day-inspector-kind">{{ selectedDayEvent.kind || '日程' }}<template v-if="selectedDayEvent.sourceLabel"> · {{ selectedDayEvent.sourceLabel }}</template></span>
            </div>
            <button type="button" class="day-inspector-clear" aria-label="返回当日列表" title="返回当日列表" @click="selectedDayEventKey = null">
              <i class="ri-close-line" aria-hidden="true" />
            </button>
          </div>

          <form v-if="selectedDayEvent.agenda && dayAgendaDraft" class="day-inspector-form" @submit.prevent="saveDayAgendaInline">
            <label class="inspector-field">
              <span>标题</span>
              <input v-model="dayAgendaDraft.title" class="inspector-input" type="text" aria-label="快速编辑日程标题" placeholder="输入日程标题" />
            </label>
            <div class="inspector-row">
              <label class="inspector-field">
                <span>日期</span>
                <input v-model="dayAgendaDraft.date" class="inspector-input wao-tabular" type="date" aria-label="快速编辑日程日期" />
              </label>
              <label class="inspector-check">
                <input v-model="dayAgendaDraft.allDay" type="checkbox" />
                <span>全天</span>
              </label>
            </div>
            <div v-if="!dayAgendaDraft.allDay" class="inspector-row inspector-time-row">
              <label class="inspector-field">
                <span>开始</span>
                <input v-model="dayAgendaDraft.startTime" class="inspector-input wao-tabular" type="time" aria-label="快速编辑开始时间" />
              </label>
              <label class="inspector-field">
                <span>结束</span>
                <input v-model="dayAgendaDraft.endTime" class="inspector-input wao-tabular" type="time" aria-label="快速编辑结束时间" />
              </label>
            </div>
            <label class="inspector-field">
              <span>地点</span>
              <input v-model="dayAgendaDraft.location" class="inspector-input" type="text" aria-label="快速编辑日程地点" placeholder="添加地点（可选）" />
            </label>
            <label class="inspector-field">
              <span>重复</span>
              <select v-model="dayAgendaDraft.repeat" class="inspector-input" aria-label="快速编辑重复规则">
                <option value="NONE">不重复</option>
                <option value="DAILY">每天重复</option>
                <option value="WORKDAY">工作日重复</option>
                <option value="WEEKLY">每周重复</option>
              </select>
            </label>
            <label class="inspector-field">
              <span>备注</span>
              <textarea v-model="dayAgendaDraft.notes" class="ext-note-input" rows="4" aria-label="快速编辑日程备注" placeholder="添加备注…" />
            </label>
            <p v-if="dayAgendaError" class="day-inspector-error" role="alert">{{ dayAgendaError }}</p>
            <div class="day-inspector-actions">
              <WaoButton type="submit" variant="primary" :disabled="saving || !dayAgendaDirty">
                {{ saving ? '保存中…' : '保存修改' }}
              </WaoButton>
              <WaoButton type="button" variant="ghost" :disabled="saving" @click="deleteDayAgendaInline">
                {{ dayAgendaConfirmDelete ? '确认删除' : '删除' }}
              </WaoButton>
            </div>
          </form>

          <template v-else>
            <dl class="day-inspector-facts">
              <div>
                <dt>日期</dt>
                <dd class="wao-tabular">{{ selectedDayEvent.date }}（{{ lunarFullLabel(selectedDayEvent.date) }}）</dd>
              </div>
              <div>
                <dt>时间</dt>
                <dd class="wao-tabular">
                  <template v-if="selectedDayEvent.time">
                    {{ selectedDayEvent.time }}<template v-if="selectedDayEvent.endTime"> - {{ selectedDayEvent.endTime }}</template>
                    <small>（{{ formatDurationLabel(selectedDayEvent) }}）</small>
                  </template>
                  <template v-else>全天</template>
                </dd>
              </div>
              <div v-if="selectedDayEvent.meeting?.location">
                <dt>地点</dt>
                <dd>{{ selectedDayEvent.meeting.location }}</dd>
              </div>
              <div v-if="selectedDayEvent.meeting">
                <dt>状态</dt>
                <dd>{{ selectedDayEvent.meeting.busy === 'BUSY' ? '忙碌' : selectedDayEvent.meeting.busy === 'FREE' ? '空闲' : '忙闲未知' }}<template v-if="selectedDayEvent.meeting.accountName"> · {{ selectedDayEvent.meeting.accountName }}</template></dd>
              </div>
              <div v-if="selectedDayEvent.meeting?.url">
                <dt>链接</dt>
                <dd><a :href="selectedDayEvent.meeting.url" target="_blank" rel="noopener noreferrer">打开来源链接 ↗</a></dd>
              </div>
            </dl>

            <div v-if="selectedDayEvent.meeting" class="ext-note-box">
              <label class="ext-note-label" :for="`inspector-ext-note-${externalMeetingNoteKey(selectedDayEvent.meeting)}`">
                <span>我的备注</span>
                <small>仅保存在本机 · 不反向同步</small>
              </label>
              <textarea
                :id="`inspector-ext-note-${externalMeetingNoteKey(selectedDayEvent.meeting)}`"
                class="ext-note-input"
                rows="4"
                placeholder="记录你的个人备注、准备事项或会后要点…"
                :value="getExternalNote(selectedDayEvent.meeting)"
                @input="setExternalNote(selectedDayEvent.meeting, ($event.target as HTMLTextAreaElement).value)"
              />
            </div>

            <div v-if="!selectedDayEvent.meeting" class="day-inspector-actions">
              <template v-if="selectedDayEvent.taskId">
                <WaoButton variant="primary" @click="selectedDayEvent.go?.()">打开任务</WaoButton>
                <WaoButton variant="ghost" @click="editCalendarTask(selectedDayEvent.taskId)">调整排期</WaoButton>
                <WaoButton variant="ghost" @click="toggleCalendarTaskComplete(selectedDayEvent.taskId)">
                  {{ selectedDayEvent.completed ? '取消完成' : '标记完成' }}
                </WaoButton>
              </template>
              <WaoButton v-else-if="selectedDayEvent.holiday" variant="primary" @click="selectedDayEvent.go?.()">查看节日与提醒</WaoButton>
              <WaoButton v-else-if="selectedDayEvent.go" variant="ghost" @click="selectedDayEvent.go?.()">查看详情</WaoButton>
            </div>
          </template>
        </div>

        <div v-else class="day-inspector-list-wrap">
          <div v-if="!dayInspectorTimedEvents.length && !dayInspectorAllDayEvents.length" class="day-inspector-empty">
            当日暂无日程安排
          </div>
          <template v-else>
            <div class="day-inspector-hint">点击日程在右侧查看或快速编辑</div>
            <div v-if="dayInspectorAllDayEvents.length" class="day-inspector-section">
              <div class="day-inspector-section-title">全天事项</div>
              <button
                v-for="(item, idx) in dayInspectorAllDayEvents"
                :key="`ins-ad-${eventKey(item)}-${idx}`"
                type="button"
                class="day-inspector-item"
                :data-search-event-key="eventKey(item)"
                :class="{ 'is-search-highlight': highlightedSearchEventKey === eventKey(item) }"
                @click="selectDayEvent(item)"
              >
                <span class="day-inspector-dot" :style="{ background: item.color }" />
                <span class="day-inspector-item-body">
                  <b>{{ item.title }}</b>
                  <small>全天<template v-if="item.sourceLabel"> · {{ item.sourceLabel }}</template></small>
                </span>
              </button>
            </div>
            <div v-if="dayInspectorTimedEvents.length" class="day-inspector-section">
              <div class="day-inspector-section-title">今日日程</div>
              <button
                v-for="(item, idx) in dayInspectorTimedEvents"
                :key="`ins-tm-${eventKey(item)}-${idx}`"
                type="button"
                class="day-inspector-item"
                :data-search-event-key="eventKey(item)"
                :class="{ 'is-search-highlight': highlightedSearchEventKey === eventKey(item) }"
                @click="selectDayEvent(item)"
              >
                <span class="day-inspector-dot" :style="{ background: item.color }" />
                <span class="day-inspector-item-body">
                  <b>{{ item.title }}</b>
                  <small class="wao-tabular">{{ item.time }} - {{ item.endTime }}<template v-if="item.sourceLabel"> · {{ item.sourceLabel }}</template></small>
                </span>
              </button>
            </div>
          </template>
        </div>
      </aside>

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
      <CalendarTaskPlanner ref="planner" :tasks="planningTasks" :projects="data.projects" :identity="plannerIdentity" :date="selectedDate" :today="data.today" :busy-slots="occupied" :loading="data.taskLoadState==='loading'" :load-error="data.taskLoadState==='error'" :save="applyTaskSchedule" @drag="onDragStart" @dragend="onDragEnd" @open="ui.openTask($event)" @retry="data.hydrate()" @scheduled="onPlannerScheduled" @close="plannerOpen=false" />
    </SettingsDialogShell>
    <AgendaEditor v-if="editing && agendaOwner" :key="agendaOwner" :identity="plannerIdentity" :item="editing" :slots="occupied"
      :saving="saving" :save="saveAgenda" :incomplete="sourceWarning"
      @close="editing=undefined" @reload="reloadAgenda" @task="convertAgendaToTask" />
    <AgendaSources
      v-if="manageFeeds && agendaOwner"
      :key="agendaOwner"
      :feeds="feeds"
      :errors="feedErrors"
      :notice="feedsNotice"
      :server-unsupported="serverFeedsUnsupported"
      :has-mac-calendar="hasMacCalendar"
      :mac-auth-status="macAuthStatus"
      :mac-calendars="macCalendars"
      :mac-selections="macSelections"
      :mac-syncing="macSyncing"
      :mac-sync-status="macSyncStatus"
      :mac-error="macError"
      :add-feed="addExternalFeed"
      :edit-feed="editExternalFeed"
      :remove-feed="removeExternalFeed"
      :save-mac-selections="saveMacSelections"
      :request-mac-permission="requestMacCalendarPermission"
      :refresh-mac="refreshMacAll"
      :open-mac-settings="openMacCalendarSystemSettings"
      @close="manageFeeds = false"
      @reload="refreshFeeds"
    />
    <SettingsDialogShell v-if="preview" :title="preview.title" width="480px" height="auto" appearance="compact" @close="preview=undefined">
      <div class="meeting-preview">
        <p>{{ (preview.sourceNames.length ? preview.sourceNames : preview.providers.map(p=>allProviders[p])).join('、') }}<template v-if="preview.accountName">（{{ preview.accountName }}）</template> · 只读</p>
        <p v-if="preview.allDay">{{ preview.start.slice(0,10) }} 至 {{ atMinute(preview.end.slice(0,10),-1).slice(0,10) }} · 全天</p>
        <p v-else>{{ preview.start.replace('T',' ').slice(0,16) }} – {{ preview.end.replace('T',' ').slice(0,16) }} · 北京时间</p>
        <p><template v-if="preview.location">{{ preview.location }} · </template>{{ preview.busy==='BUSY'?'忙碌':preview.busy==='FREE'?'空闲':'忙闲未知' }}</p>
        <p v-if="preview.duplicate">可能与其他来源重复，已保留两条记录。</p>
        <a v-if="preview.url" :href="preview.url" target="_blank" rel="noopener noreferrer">打开来源链接 ↗</a>
        <div class="ext-note-box">
          <label class="ext-note-label" :for="`preview-ext-note-${externalMeetingNoteKey(preview)}`">
            <span>我的备注</span>
            <small>仅保存在本机 · 不反向同步</small>
          </label>
          <textarea
            :id="`preview-ext-note-${externalMeetingNoteKey(preview)}`"
            class="ext-note-input"
            rows="4"
            placeholder="记录你的个人备注、准备事项或会后要点…"
            :value="getExternalNote(preview)"
            @input="setExternalNote(preview, ($event.target as HTMLTextAreaElement).value)"
          />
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
              <WaoSwitch v-model="workScheduleDraft.enabled" aria-label="启用大小周" />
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

    <WaoPopover
      v-if="activeAnchorPopover"
      :anchor="activeAnchorPopover.anchorEl"
      width="220px"
      aria-label="时间锚点操作"
      @close="activeAnchorPopover = null"
    >
      <div class="anchor-popover-card" :style="anchorToneCssVars(activeAnchorPopover.anchor.tone)">
        <div class="anchor-popover-head">
          <span class="anchor-popover-title">
            <span class="anchor-pill-dot" aria-hidden="true" />
            <span class="anchor-popover-time wao-tabular">{{ activeAnchorPopover.anchor.time }}</span>
            <span class="anchor-popover-name" :title="activeAnchorPopover.anchor.title">{{ activeAnchorPopover.anchor.title }}</span>
          </span>
          <span class="anchor-popover-badge">
            {{ activeAnchorPopover.anchor.kind === 'deadline' ? '底线型' : '节点型' }}
          </span>
        </div>
        <p class="anchor-popover-meta">
          {{ anchorScheduleSummary(activeAnchorPopover.anchor) }} ·
          {{ anchorRelativeDescription(activeAnchorPopover.anchor, nowMinutes, activeAnchorPopover.dayIso === data.today) }}
        </p>
        <div class="anchor-popover-actions">
          <button
            v-if="activeAnchorPopover.dayIso === data.today"
            type="button"
            class="anchor-pop-btn"
            @click="dismissAnchorToday(activeAnchorPopover.anchor.id)"
          >
            <i class="ri-eye-off-line" aria-hidden="true" />今天先忽略
          </button>
          <button
            type="button"
            class="anchor-pop-btn"
            @click="openTimeAnchorsConfig(activeAnchorPopover.anchor.id)"
          >
            <i class="ri-edit-line" aria-hidden="true" />编辑此锚点
          </button>
          <button
            type="button"
            class="anchor-pop-btn"
            @click="openTimeAnchorsConfig(null)"
          >
            <i class="ri-settings-3-line" aria-hidden="true" />管理全部锚点
          </button>
        </div>
      </div>
    </WaoPopover>

    <TimeAnchorSettingsModal
      v-if="showTimeAnchorsConfig"
      :initial-expand-id="timeAnchorEditId"
      :work-schedule-enabled="workSchedule.enabled"
      :today="data.today"
      @close="showTimeAnchorsConfig = false; timeAnchorEditId = null"
    />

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
              <WaoSwitch v-model="holidayReminderEnabled" aria-label="每年提醒我" :disabled="holidayReminderSaving || (!holidaySettings?.reminderChannelAvailable && !activeHoliday.reminderEnabled)" />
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
  font-family: var(--wao-cal-font);
  -webkit-font-smoothing: antialiased;
  -moz-osx-font-smoothing: grayscale;
  font-variant-numeric: tabular-nums;
  animation: waoFadeUp 0.25s ease;
}
.cal-main {
  position: relative;
  display: flex;
  flex-direction: column;
  flex: 1;
  min-width: 0;
  min-height: 0;
}
.cal-floating-feedback {
  position: absolute;
  top: 10px;
  left: 50%;
  transform: translateX(-50%);
  z-index: 40;
  pointer-events: none;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
  max-width: calc(100% - 32px);
}
.cal-save-toast {
  pointer-events: auto;
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 8px 18px;
  border: 1px solid var(--wao-cal-toast-border);
  border-radius: var(--wao-radius-control);
  background: var(--wao-cal-toast-bg);
  color: var(--wao-cal-toast-text);
  font-size: var(--wao-font-body);
  font-weight: 500;
  line-height: 1.4;
  box-shadow: var(--wao-cal-toast-shadow);
  white-space: nowrap;
}
.cal-toast-icon {
  color: var(--wao-cal-toast-icon);
  font-size: var(--wao-font-card-title);
  line-height: 1;
  flex-shrink: 0;
}
.cal-toast-action {
  margin-left: 4px;
  padding: 0 4px;
  border: 0;
  background: transparent;
  color: var(--wao-primary-text);
  font-size: var(--wao-font-help);
  cursor: pointer;
}
.cal-toast-action:hover {
  text-decoration: underline;
}
.cal-toast-fade-enter-active,
.cal-toast-fade-leave-active {
  transition: opacity 0.2s ease, transform 0.2s ease;
}
.cal-toast-fade-enter-from,
.cal-toast-fade-leave-to {
  opacity: 0;
  transform: translateY(-6px);
}
.toolbar-status-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 26px;
  padding: 0;
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-checkbox);
  background: var(--wao-bg-card);
  color: var(--wao-warning-strong);
  cursor: pointer;
  flex-shrink: 0;
}
.toolbar-status-icon:hover {
  background: var(--wao-bg-hover);
}
.toolbar-status-icon.is-error {
  color: var(--wao-danger);
}
.cal-top {
  display: flex;
  align-items: center;
  min-height: 46px;
  padding: 6px 14px;
  border: 0;
  border-bottom: 1px solid var(--wao-line);
  border-radius: 0;
  background: var(--wao-bg-card);
  flex-shrink: 0;
}
.cal-top .cal-heading-row {
  flex: 1;
}
.cal-top .sidebar-btn {
  padding: 4px 6px;
  min-height: 28px;
}
.cal-top .new-agenda,
.cal-top .calendar-create {
  min-height: 30px;
  padding: 0 12px;
  font-size: var(--wao-font-help);
}
.range-picker {
  position: relative;
  display: inline-flex;
  align-items: center;
  gap: 2px;
  height: 30px;
  padding: 0 8px;
  margin-left: 4px;
  border: 0;
  background: transparent;
  border-radius: var(--wao-radius-control);
  cursor: pointer;
}
.range-picker:hover {
  background: var(--wao-bg-hover);
}
.range-title {
  font-size: var(--wao-font-body);
  font-weight: 500;
  color: var(--wao-cal-text);
  white-space: nowrap;
}
.range-caret {
  color: var(--wao-text-3);
  font-size: var(--wao-font-body);
}
.date-navigation {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.date-picker {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  opacity: 0;
  cursor: pointer;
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
  z-index: 8;
  height: 58px;
  box-sizing: border-box;
  align-self: stretch;
  background: var(--wao-bg-card);
  border-bottom: 1px solid var(--wao-divider);
}
.time-axis-head {
  display: flex;
  align-items: flex-end;
  justify-content: center;
  padding-bottom: 8px;
  font-size: var(--wao-cal-time-size);
  color: var(--wao-cal-time-text);
}
.week-date {
  display: flex;
  flex-direction: column;
  justify-content: flex-start;
  gap: 2px;
  padding: 8px 10px 6px;
  font-size: var(--wao-font-caption);
  color: var(--wao-cal-text-muted);
  border-left: 1px solid var(--wao-divider);
  min-width: 0;
  overflow: hidden;
}
.week-head-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  min-width: 0;
  flex: none;
}
.week-head-bottom {
  display: flex;
  align-items: center;
  flex-wrap: nowrap;
  gap: 5px;
  min-width: 0;
  overflow: hidden;
}
.all-day-row {
  grid-column: 1 / -1;
  position: sticky;
  top: 58px;
  z-index: 7;
  background: var(--wao-bg-card);
  border-bottom: 1px solid var(--wao-divider);
}
.all-day-row.is-expanded {
  max-height: 220px;
  overflow-y: auto;
}
.all-day-row-grid {
  display: grid;
  grid-template-columns: 58px repeat(7, minmax(110px, 1fr));
  align-items: stretch;
}
.timeline.single .all-day-row-grid {
  grid-template-columns: 58px minmax(0, 1fr);
}
.all-day-axis-cell {
  display: flex;
  align-items: flex-end;
  justify-content: center;
  padding: 4px 0;
  background: var(--wao-bg-card);
}
.all-day-toggle-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  padding: 0;
  border: 0;
  border-radius: var(--wao-radius-checkbox);
  background: transparent;
  color: var(--wao-cal-text-muted);
  font-size: var(--wao-font-card-title);
  cursor: pointer;
}
.all-day-toggle-btn:hover {
  background: var(--wao-cal-sidebar-hover);
  color: var(--wao-cal-text);
}
.all-day-toggle-btn:focus-visible {
  outline: 2px solid var(--wao-primary);
  outline-offset: 1px;
}
.all-day-cell {
  display: flex;
  flex-direction: column;
  gap: 3px;
  min-width: 0;
  min-height: 28px;
  padding: 4px 6px;
  box-sizing: border-box;
  border-left: 1px solid var(--wao-divider);
  background: var(--wao-bg-card);
}
.all-day-cell.is-drop-ready {
  background: color-mix(in srgb, var(--wao-primary) 3%, var(--wao-bg-card));
}
.all-day-cell.is-drop-over {
  background: var(--wao-primary-soft);
  outline: 1px dashed var(--wao-primary);
  outline-offset: -1px;
}
.all-day-item {
  display: flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
  height: 22px;
  padding: 0 6px;
  border-radius: var(--wao-radius-checkbox);
  border-left: 3px solid var(--wao-text-3);
  background: var(--wao-bg-sub);
  color: var(--wao-cal-text);
  font-size: var(--wao-cal-event-title-size);
  line-height: 1.25;
  box-sizing: border-box;
  transition: background 0.12s ease, opacity 0.12s ease;
}
.all-day-item[draggable='true'] {
  cursor: grab;
}
.all-day-item.task-execution {
  border-left-color: var(--wao-area-finance);
  background: color-mix(in srgb, var(--wao-area-finance) 12%, var(--wao-bg-card));
}
.all-day-item.task-execution:hover {
  background: color-mix(in srgb, var(--wao-area-finance) 18%, var(--wao-bg-card));
}
.all-day-item.task-deadline {
  border-left-color: var(--wao-warning);
  background: color-mix(in srgb, var(--wao-warning) 15%, var(--wao-bg-card));
}
.all-day-item.task-deadline:hover {
  background: color-mix(in srgb, var(--wao-warning) 22%, var(--wao-bg-card));
}
.all-day-item.is-agenda {
  border-left-color: var(--wao-primary);
  background: color-mix(in srgb, var(--wao-primary) 12%, var(--wao-bg-card));
}
.all-day-item.is-agenda:hover {
  background: color-mix(in srgb, var(--wao-primary) 18%, var(--wao-bg-card));
}
.all-day-item.is-external {
  border-left-color: var(--ext-color, var(--wao-success));
  background: color-mix(in srgb, var(--ext-color, var(--wao-success)) 13%, var(--wao-bg-card));
}
.all-day-item.is-external:hover {
  background: color-mix(in srgb, var(--ext-color, var(--wao-success)) 19%, var(--wao-bg-card));
}
.all-day-item.is-date {
  border-left-color: var(--wao-danger);
  background: color-mix(in srgb, var(--wao-danger) 11%, var(--wao-bg-card));
}
.all-day-item.is-date:hover {
  background: color-mix(in srgb, var(--wao-danger) 17%, var(--wao-bg-card));
}
.all-day-item.completed {
  opacity: 0.72;
}
.all-day-task-check {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 13px;
  height: 13px;
  padding: 0;
  flex-shrink: 0;
  border: 1.5px solid var(--wao-area-finance);
  border-radius: 50%;
  background: var(--wao-bg-card);
  color: var(--wao-on-primary);
  font-size: var(--wao-cal-time-size);
  line-height: 1;
  cursor: pointer;
  box-sizing: border-box;
  transition: background 0.12s ease, border-color 0.12s ease;
}
.all-day-item.task-deadline .all-day-task-check {
  border-color: var(--wao-warning-strong);
}
.all-day-task-check:hover {
  background: color-mix(in srgb, var(--wao-success) 14%, var(--wao-bg-card));
  border-color: var(--wao-success);
}
.all-day-task-check.checked {
  border-color: var(--wao-success);
  background: var(--wao-success);
  color: var(--wao-on-primary);
}
.all-day-task-check:focus-visible {
  outline: 2px solid var(--wao-primary);
  outline-offset: 1px;
}
.all-day-item-main {
  flex: 1;
  min-width: 0;
  height: 100%;
  padding: 0;
  border: 0;
  background: transparent;
  color: inherit;
  font: inherit;
  text-align: left;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  cursor: pointer;
}
.all-day-item-main:focus-visible {
  outline: 2px solid var(--wao-primary);
  outline-offset: -1px;
  border-radius: var(--wao-radius-checkbox);
}
.all-day-item.completed .all-day-item-main {
  color: var(--wao-text-weak);
  text-decoration: line-through;
}
.all-day-more {
  align-self: flex-start;
  height: 20px;
  padding: 0 4px;
  border: 0;
  border-radius: var(--wao-radius-checkbox);
  background: transparent;
  color: var(--wao-cal-text-muted);
  font-size: var(--wao-cal-event-title-size);
  line-height: 20px;
  cursor: pointer;
}
.all-day-more:hover {
  background: var(--wao-cal-sidebar-hover);
  color: var(--wao-cal-text);
}
.all-day-more:focus-visible {
  outline: 2px solid var(--wao-primary);
  outline-offset: 1px;
}
.week-dow {
  flex: none;
  font-size: var(--wao-font-caption);
  font-weight: 400;
  color: var(--wao-cal-text-muted);
}
.week-weather {
  min-width: 0;
  border: 0;
  border-radius: var(--wao-radius-checkbox);
  background: transparent;
  padding: 1px 4px;
  color: var(--wao-cal-text-muted);
  font: inherit;
  font-size: var(--wao-font-caption);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  cursor: pointer;
}
.week-weather:hover {
  background: var(--wao-bg-hover);
  color: var(--wao-text);
}
.week-day-num {
  display: inline-flex;
  align-items: center;
  justify-content: flex-start;
  min-width: 24px;
  height: 26px;
  border-radius: 50%;
  font-size: var(--wao-cal-date-size);
  font-weight: 500;
  line-height: 1.25;
  color: var(--wao-cal-text);
}
.week-date.today .week-dow {
  color: var(--wao-primary-text);
  font-weight: 500;
}
.week-day-num.today {
  background: transparent;
  color: var(--wao-primary-text);
}
.head-pill {
  max-width: 100%;
  border: 0;
  border-radius: var(--wao-radius-checkbox);
  background: var(--wao-bg-sub);
  color: var(--wao-text-2);
  font: inherit;
  font-size: var(--wao-font-caption);
  padding: 1px 5px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  cursor: pointer;
}
.head-pill:hover {
  background: var(--wao-bg-hover);
}
.head-pill.completed {
  color: var(--wao-text-weak);
  text-decoration: line-through;
}
.time-axis {
  position: relative;
  height: 782px;
  background: var(--wao-bg-card);
}
.time-axis span {
  position: absolute;
  left: 4px;
  right: 8px;
  transform: translateY(-7px);
  text-align: right;
  color: var(--wao-cal-time-text);
  font-size: var(--wao-cal-time-size);
  font-variant-numeric: tabular-nums;
}
.time-axis span:first-child {
  transform: translateY(2px);
}
.time-day {
  position: relative;
  z-index: 1;
  height: 782px;
  box-sizing: border-box;
  border-left: 1px solid var(--wao-divider);
  border-bottom: 1px solid var(--wao-divider);
  background: var(--wao-bg-card);
}
.time-slot {
  position: absolute;
  left: 0;
  right: 0;
  height: 42px;
  border-top: 1px solid var(--wao-divider-2);
  cursor: pointer;
}
.time-slot:hover { background: color-mix(in srgb, var(--wao-text) 2.5%, transparent); }
.time-selection {
  position: absolute;
  left: 2px;
  right: 14px;
  z-index: 8;
  padding: 5px 8px;
  border: 1px solid color-mix(in srgb, var(--wao-primary) 55%, transparent);
  border-left: 2px solid var(--wao-primary);
  border-radius: var(--wao-radius-control);
  background: color-mix(in srgb, var(--wao-primary) 12%, var(--wao-bg-card));
  box-shadow: var(--wao-shadow-pop);
  color: var(--wao-primary-text);
  font-size: var(--wao-font-caption);
  line-height: 1.4;
  pointer-events: none;
  overflow: hidden;
  display: flex;
  flex-direction: column;
  gap: 1px;
}
.time-selection .sel-title {
  font-weight: 600;
}
.time-selection .sel-time {
  font-weight: 400;
  opacity: 0.85;
}
.timeline.is-dragging-event {
  cursor: grabbing;
  user-select: none;
}
.timeline.is-dragging-event .time-slot:hover {
  background: transparent;
}
.timeline.is-resizing-event {
  cursor: ns-resize;
  user-select: none;
}
.timeline-event {
  position: absolute;
  left: 4px;
  right: 4px;
  z-index: calc(var(--ev-z, 3) + 2);
  display: flex;
  flex-direction: column;
  justify-content: flex-start;
  align-items: stretch;
  min-height: 20px;
  overflow: hidden;
  padding: 2px 6px;
  border: 0;
  border-left: 3px solid;
  border-radius: var(--wao-radius-checkbox);
  box-shadow: var(--wao-cal-event-shadow);
  text-align: left;
  color: color-mix(in srgb, var(--ev-color, var(--wao-primary)) 58%, var(--wao-cal-text));
  cursor: pointer;
  transition: box-shadow 0.14s ease, opacity 0.14s ease, left 0.14s ease, width 0.14s ease;
}
.timeline-event.is-editable {
  cursor: grab;
  touch-action: none;
}
.timeline-event.is-drag-origin {
  opacity: 0.35;
  pointer-events: none;
  box-shadow: none;
}
.timeline-event.is-resizing {
  box-shadow: var(--wao-shadow-pop);
  outline: 1px solid color-mix(in srgb, var(--wao-primary) 55%, transparent);
  z-index: 40;
}
.timeline-event-preview {
  left: 2px;
  right: 10px;
  z-index: 40;
  pointer-events: none;
  box-shadow: var(--wao-shadow-pop);
  outline: 1px solid color-mix(in srgb, var(--wao-primary) 50%, transparent);
}
.timeline-event.is-agenda .ev-card-title {
  color: var(--wao-primary-text);
}
.timeline-event.is-agenda b {
  color: color-mix(in srgb, var(--wao-primary-text) 78%, var(--wao-text-3));
}
.timeline-event:hover {
  box-shadow: var(--wao-cal-event-hover-shadow);
}
.timeline-event.is-selected {
  box-shadow: var(--wao-cal-event-hover-shadow);
  outline: 1.5px solid color-mix(in srgb, var(--ev-color, var(--wao-primary)) 65%, transparent);
  outline-offset: -1.5px;
}
.timeline-event.is-focused-timebox {
  outline: 2px solid var(--wao-primary);
  outline-offset: 1px;
  box-shadow: var(--wao-shadow-pop);
  z-index: 22;
}
.timeline-event.is-search-highlight,
.all-day-item.is-search-highlight,
.event.is-search-highlight,
.day-inspector-item.is-search-highlight {
  outline: 2px solid color-mix(in srgb, var(--wao-primary) 78%, transparent);
  outline-offset: 1px;
  background: color-mix(in srgb, var(--wao-primary) 16%, var(--wao-bg-card));
  box-shadow: var(--wao-focus-ring);
  transition: outline-color 0.24s ease, background-color 0.24s ease, box-shadow 0.24s ease;
  z-index: 23;
}
.timeline-event .ev-card-title {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 4px;
  font-size: var(--wao-cal-event-title-size);
  font-weight: 600;
  line-height: 1.25;
  min-width: 0;
}
.ev-card-title-text {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.ev-repeat-ico {
  flex: none;
  font-size: var(--wao-cal-event-time-size);
  opacity: 0.72;
}
.ev-time-ico {
  flex: none;
  margin-right: 2px;
  font-size: var(--wao-cal-event-time-size);
  opacity: 0.78;
}
.timeline-event b {
  display: flex;
  align-items: center;
  margin-top: 1px;
  font-size: var(--wao-cal-event-time-size);
  font-weight: 500;
  color: color-mix(in srgb, var(--ev-color, var(--wao-primary)) 46%, var(--wao-cal-text-muted));
  line-height: 1.25;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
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
.schedule-feedback {
  pointer-events: auto;
  display: inline-flex;
  flex-wrap: wrap;
  gap: 8px;
  align-items: center;
  padding: 7px 14px;
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-card);
  color: var(--wao-cal-text);
  font-size: var(--wao-font-help);
  box-shadow: var(--wao-cal-toast-shadow);
}
.schedule-feedback.is-saved {
  border-color: var(--wao-cal-toast-border);
  background: var(--wao-cal-toast-bg);
  color: var(--wao-cal-toast-text);
}
.schedule-feedback.is-error {
  border-color: var(--wao-danger-line);
  background: var(--wao-danger-bg);
  color: var(--wao-danger-strong);
}
.schedule-feedback button {
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-checkbox);
  background: var(--wao-bg-card);
  color: var(--wao-cal-text);
  padding: 3px 8px;
  font-size: var(--wao-font-caption);
  cursor: pointer;
}
.schedule-feedback button:hover {
  background: var(--wao-bg-hover);
}

/* 折叠只影响布局，不修改已保存的显示偏好。 */
.calendar-auxiliary { margin: 8px 0 0; padding: 8px 0 0; border-top: 1px solid var(--wao-divider); }
.agenda-sidebar .calendar-auxiliary .calendar-visibility {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 1px 4px;
  width: 100%;
  padding: 0;
  border: 0;
  background: transparent;
}
.agenda-sidebar .calendar-auxiliary .calendar-visibility-toggle {
  display: flex;
  flex: none;
  justify-content: flex-start;
  align-items: center;
  gap: 8px;
  height: 30px;
  padding: 0 8px 0 18px;
  border: 0;
  border-radius: var(--wao-radius-checkbox);
  background: transparent;
  color: var(--wao-cal-text);
  font-size: var(--wao-font-help);
  font-weight: 400;
}
.agenda-sidebar .calendar-auxiliary .calendar-visibility-toggle:hover {
  background: var(--wao-cal-sidebar-hover);
}
.agenda-sidebar .calendar-auxiliary .calendar-visibility-toggle[aria-checked="true"] {
  background: transparent;
  color: var(--wao-cal-text);
}
.agenda-sidebar .calendar-auxiliary .calendar-visibility-toggle[aria-checked="true"]:hover {
  background: var(--wao-cal-sidebar-hover);
}
.calendar-auxiliary > summary { list-style: none; }
.calendar-auxiliary > summary::-webkit-details-marker { display: none; }
.calendar-auxiliary:not([open]) > summary .sidebar-group-caret { transform: rotate(-90deg); }
.auxiliary-status { margin-left: auto; color: var(--wao-text-3); font-size: var(--wao-font-caption); font-weight: 400; }
.calendar-auxiliary-content { padding: 4px 0 2px; }
.calendar-auxiliary > summary:focus-visible, .sidebar-group-head:focus-visible, .event:focus-visible, .timeline-event:focus-visible, .all-day-strip button:focus-visible { outline: 2px solid var(--wao-primary); outline-offset: 2px; }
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
@container app-main (max-width: 760px) {
  /* 三行保留主要操作；紧凑日期区间与农历不右溢裁切。 */
  .cal-top { gap: var(--wao-space-1); padding: var(--wao-space-1); overflow: hidden; }
  .cal-heading-row { display: grid; grid-template-columns: minmax(0, 1fr) auto 44px 44px; gap: calc(var(--wao-space-1) / 2); align-items: center; }
  .cal-heading-row > .spacer { display: none; }
  .cal-heading-row > .holiday-status,
  .cal-heading-row > .weather-visibility-retry { grid-column: 1 / -1; min-height: 44px; }
  .view-switch { grid-row: 1; grid-column: 1 / 3; min-width: 0; padding: 0; }
  .view-switch button { flex: 1; min-width: 0; min-height: 44px; padding: 0; font-size: var(--wao-font-body); }
  .planner-toggle { grid-row: 1; grid-column: 3; min-height: 44px; padding-inline: 0; }
  .calendar-create { grid-row: 3; grid-column: 1 / 3; min-height: 44px; padding-inline: var(--wao-space-2); }
  .cal-heading-row > [aria-label="日程侧栏"] { grid-row: 1; grid-column: 3; padding: 0; min-height: 44px; width: 44px; }
  .calendar-settings-menu { grid-row: 1; grid-column: 4; }
  .calendar-settings-menu > summary { width: 44px; height: 44px; justify-content: center; padding: 0; box-sizing: border-box; }
  .calendar-settings-menu > summary span { display: none; }
  .date-navigation {
    grid-row: 2;
    grid-column: 1 / 3;
    display: flex;
    align-items: center;
    width: 100%;
    min-width: 0;
    overflow: hidden;
    box-sizing: border-box;
  }
  .date-navigation .today-btn { flex: 0 0 auto; min-width: 44px; height: 40px; padding: 0 var(--wao-space-1); white-space: nowrap; font-size: var(--wao-font-body); }
  .date-navigation .nav-btn { flex: 0 0 34px; width: 34px; height: 40px; padding: 0; }
  .date-navigation .range-picker-wrap { flex: 1 1 auto; min-width: 0; overflow: hidden; }
  .date-navigation .range-picker { width: 100%; min-width: 0; height: 40px; padding: 0 6px; overflow: hidden; font-size: var(--wao-font-body); }
  .date-navigation .range-title { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .toolbar-lunar {
    grid-row: 2;
    grid-column: 3 / 5;
    justify-self: end;
    max-width: 100%;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    padding-left: 0;
    text-align: right;
  }
  .date-picker { min-width: 0; width: 100%; height: 40px; box-sizing: border-box; font-size: var(--wao-font-reading); }
  .date-navigation .day-records-btn { display: none; }
  .completed-toggle { min-height: 44px; }
  .member-calendar { min-width: 0; max-width: 100%; height: 44px; padding-inline: calc(var(--wao-space-1) / 2); box-sizing: border-box; }
  .member-calendar select { max-width: 100%; height: 100%; font-size: var(--wao-font-reading); }
  .calendar-search { width: 44px; height: 44px; }
  .search-toggle { width: 44px; height: 44px; }
  .calendar-search > input { height: 44px; font-size: var(--wao-font-reading); }
  .calendar-search-results { top: calc(100% + 54px); }
  .cal-heading-row .new-agenda { grid-row: 3; grid-column: 1 / 3; min-height: 44px; white-space: nowrap; }
  .timeline-locate { grid-row: 3; grid-column: 3 / 5; justify-self: end; margin-left: 0; }
  .timeline-locate .locate-chip { min-height: 40px; white-space: nowrap; font-size: var(--wao-font-caption); }
  .calendar-menu-popover .mobile-day-records { display: grid; }
  .calendar-auxiliary { margin-top: 0; }
  .calendar-auxiliary > summary { min-height: 44px; width: 100%; flex-wrap: wrap; }
}
@media (max-width: 760px) {
  .cal-top .range-picker { min-width: 0; overflow: hidden; }
  .cal-top .range-title { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .cal-top .toolbar-lunar { min-width: 0; max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .timeline-event {
    font-size: var(--wao-cal-event-title-size);
    line-height: 1.25;
    padding: 3px 5px;
  }
  .timeline-event .ev-card-title {
    font-size: var(--wao-cal-event-title-size);
    line-height: 1.3;
  }
  .timeline-event b {
    font-size: var(--wao-cal-event-time-size);
    line-height: 1.25;
  }
}

.agenda-sidebar-pane { position:relative; flex:none; display:flex; min-height:0; border-right:1px solid var(--wao-line); background:var(--wao-bg-sub); }
.agenda-sidebar { flex:1; width:100%; min-width:0; padding:6px 10px 12px; overflow:auto; background:var(--wao-bg-sub); }
.sidebar-group-head {
  display: flex;
  align-items: center;
  gap: 4px;
  width: 100%;
  height: 28px;
  padding: 0 4px;
  border: 0;
  border-radius: var(--wao-radius-checkbox);
  background: transparent;
  color: var(--wao-cal-text);
  font-size: var(--wao-font-help);
  font-weight: 500;
  text-align: left;
  cursor: pointer;
}
.sidebar-group-head:hover { background: var(--wao-cal-sidebar-hover); }
.sidebar-group-row {
  display: flex;
  align-items: center;
  gap: 2px;
}
.sidebar-group-row .sidebar-group-head {
  flex: 1;
  min-width: 0;
}
.sidebar-group-action {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  padding: 0;
  border: 0;
  border-radius: var(--wao-radius-checkbox);
  background: transparent;
  color: var(--wao-cal-text-muted);
  font-size: var(--wao-font-body);
  cursor: pointer;
  flex-shrink: 0;
}
.sidebar-group-action:hover {
  background: var(--wao-cal-sidebar-hover);
  color: var(--wao-cal-text);
}
.external-empty-entry {
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  height: 28px;
  padding: 0 8px 0 18px;
  border: 0;
  border-radius: var(--wao-radius-checkbox);
  background: transparent;
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
  text-align: left;
  cursor: pointer;
}
.external-empty-entry:hover {
  background: var(--wao-cal-sidebar-hover);
  color: var(--wao-text);
}
.sidebar-group-caret {
  font-size: var(--wao-font-body);
  color: var(--wao-cal-text-muted);
  transition: transform 0.16s ease;
  flex-shrink: 0;
}
.sidebar-group-head.collapsed .sidebar-group-caret { transform: rotate(-90deg); }
.sidebar-group-list {
  display: flex;
  flex-direction: column;
  gap: 1px;
  margin-top: 2px;
}
.source-check {
  position: relative;
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  height: 30px;
  padding: 0 8px 0 18px;
  border: 0;
  border-radius: var(--wao-radius-checkbox);
  background: transparent;
  cursor: pointer;
  font-size: var(--wao-font-help);
  font-weight: 400;
  color: var(--wao-cal-text);
  text-align: left;
  box-sizing: border-box;
}
.source-check:hover { background: var(--wao-cal-sidebar-hover); }
.source-label {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.feishu-check-input {
  position: absolute;
  opacity: 0;
  width: 1px;
  height: 1px;
  margin: 0;
  pointer-events: none;
}
.feishu-check-box {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 15px;
  height: 15px;
  flex-shrink: 0;
  border: 1.5px solid var(--wao-cal-checkbox-border);
  border-radius: var(--wao-radius-checkbox);
  background: var(--wao-bg-card);
  color: var(--wao-cal-checkbox-check);
  font-size: var(--wao-cal-time-size);
  line-height: 1;
  transition: background 0.14s ease, border-color 0.14s ease;
  box-sizing: border-box;
}
.feishu-check-box i {
  opacity: 0;
  transform: scale(0.75);
  transition: opacity 0.12s ease, transform 0.12s ease;
}
.feishu-check-box.checked {
  border-color: var(--cal-check-color, var(--wao-primary));
  background: var(--cal-check-color, var(--wao-primary));
}
.feishu-check-box.checked i {
  opacity: 1;
  transform: scale(1);
}
.source-check:focus-within .feishu-check-box,
.source-check:focus-visible .feishu-check-box {
  outline: 2px solid var(--wao-primary);
  outline-offset: 1px;
}
.dot-personal { --cal-check-color: var(--wao-primary); }
.dot-external { --cal-check-color: var(--wao-success); }
.dot-tasks { --cal-check-color: var(--wao-area-finance); }
.dot-deadline { --cal-check-color: var(--wao-warning); }
.dot-dates { --cal-check-color: var(--wao-danger); }
.dot-other { --cal-check-color: var(--wao-text-3); }
.dot-completed { --cal-check-color: var(--wao-success); }
.dot-weather { --cal-check-color: var(--wao-link); }
.dot-readings { --cal-check-color: var(--wao-area-finance); }
.dot-workweek { --cal-check-color: var(--wao-warning); }
.dot-attendance { --cal-check-color: var(--wao-primary); }
.local-sync-hint { display:inline-flex; align-items:center; gap:6px; margin-top:4px; margin-left:18px; padding:5px 8px; border:1px solid var(--wao-line); border-radius:var(--wao-radius-control); background:var(--wao-bg-card); color:var(--wao-text-3); font-size:var(--wao-font-caption); cursor:pointer; }
.local-sync-hint:hover { background:var(--wao-bg-hover); color:var(--wao-text); }
.rhythm-check { margin-top: 2px; }
.aux-links {
  display: flex;
  flex-direction: column;
  gap: 2px;
  margin-top: 6px;
  padding-top: 6px;
  border-top: 1px solid var(--wao-divider);
}
.agenda-sidebar .aux-links :deep(button) {
  width: 100%;
  height: 30px;
  min-height: 30px;
  padding: 0 8px 0 18px;
  justify-content: flex-start;
  gap: 8px;
  border: 0;
  border-radius: var(--wao-radius-checkbox);
  background: transparent;
  color: var(--wao-text-2);
  font-size: var(--wao-font-help);
  font-weight: 400;
}
.agenda-sidebar .aux-links :deep(button:hover) {
  background: var(--wao-cal-sidebar-hover);
  color: var(--wao-cal-text);
}
.agenda-sidebar .aux-links :deep(button i) {
  color: var(--wao-text-3);
  font-size: var(--wao-font-body);
}
.agenda-sidebar .sidebar-weather-card {
  margin: 8px 4px 2px 12px;
  border: 1px solid var(--wao-divider);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-sub);
  overflow: hidden;
}
.agenda-sidebar .sidebar-weather-card:empty {
  display: none;
}
.agenda-sidebar .sidebar-weather-card :deep(.weather-panel.weather-toolbar) {
  display: flex;
  flex-direction: column;
  align-items: stretch;
  gap: 6px;
  margin: 0 !important;
  padding: 10px 10px 8px !important;
  border: 0 !important;
  background: transparent !important;
  font-size: var(--wao-font-caption);
  color: var(--wao-text-2);
}
.agenda-sidebar .calendar-auxiliary-content :deep(.weather-panel.weather-toolbar header) {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  width: 100%;
}
.agenda-sidebar .calendar-auxiliary-content :deep(.weather-panel.weather-toolbar header strong) {
  font-size: var(--wao-font-caption);
  font-weight: var(--wao-weight-heading);
  color: var(--wao-text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.agenda-sidebar .calendar-auxiliary-content :deep(.weather-panel.weather-toolbar header button) {
  flex: none;
  padding: 2px 6px;
  border: 0;
  border-radius: var(--wao-radius-checkbox);
  background: transparent;
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
  line-height: 1.4;
}
.agenda-sidebar .calendar-auxiliary-content :deep(.weather-panel.weather-toolbar header button:hover) {
  background: var(--wao-bg-hover);
  color: var(--wao-primary-text);
}
.agenda-sidebar .calendar-auxiliary-content :deep(.weather-panel.weather-toolbar .weather-two-days) {
  display: grid;
  grid-template-columns: 1fr auto;
  align-items: center;
  gap: 4px 8px;
  width: 100%;
  margin: 0;
}
.agenda-sidebar .calendar-auxiliary-content :deep(.weather-panel.weather-toolbar .weather-two-days > span) {
  grid-column: 1 / -1;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: var(--wao-font-caption);
  color: var(--wao-text-2);
  line-height: 1.5;
}
.agenda-sidebar .calendar-auxiliary-content :deep(.weather-panel.weather-toolbar .weather-two-days > span b) {
  color: var(--wao-text-weak);
  font-weight: 400;
}
.agenda-sidebar .calendar-auxiliary-content :deep(.weather-panel.weather-toolbar .weather-two-days button) {
  grid-column: 2;
  grid-row: 3;
  justify-self: end;
  padding: 2px 6px;
  border: 0;
  border-radius: var(--wao-radius-checkbox);
  background: transparent;
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
}
.agenda-sidebar .calendar-auxiliary-content :deep(.weather-panel.weather-toolbar .weather-two-days button:hover) {
  background: var(--wao-bg-hover);
  color: var(--wao-primary-text);
}
.agenda-sidebar .calendar-auxiliary-content :deep(.weather-panel.weather-toolbar .weather-two-days a) {
  grid-column: 1;
  grid-row: 3;
  justify-self: start;
  font-size: var(--wao-cal-time-size);
  color: var(--wao-text-weak);
  text-decoration: none;
  opacity: 0.8;
}
.agenda-sidebar .calendar-auxiliary-content :deep(.weather-panel.weather-toolbar .weather-two-days a:hover) {
  color: var(--wao-text-2);
  text-decoration: underline;
}
.now-line::before { content:''; position:absolute; left:-4px; top:-5px; width:8px; height:8px; border-radius:50%; background:var(--wao-danger); }
.agenda-sidebar .calendar-search, .agenda-sidebar .calendar-search > input { position:relative; top:0; right:auto; width:100%; opacity:1; pointer-events:auto; }
.agenda-sidebar .calendar-search > input, .agenda-sidebar .calendar-search:focus-within > input, .agenda-sidebar .calendar-search:hover > input { padding-inline:32px 8px; box-shadow:none; }
.agenda-sidebar .calendar-search .search-toggle { position:absolute; left:0; border:none; background:transparent; }
.agenda-sidebar .calendar-search-results { top:34px; width:100%; left:0; }
.agenda-sidebar :deep(.calendar-task-planner) { width:100%; padding:var(--wao-space-1) 0; border:none; max-height:none; }
.source-list { display:flex; flex-direction:column; margin:10px 0 0; padding:10px 0 0; border-top:1px solid var(--wao-divider); }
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
.time-slot::after { content:''; position:absolute; top:50%; width:100%; left:0; border-top:1px dashed var(--wao-divider-2); opacity:.22; pointer-events:none; }
.timeline-event[data-short=true] { flex-direction:row; align-items:center; gap:5px; padding:2px 6px; white-space:nowrap; }
.timeline-event[data-short=true] .ev-time-ico { display:none; }
.timeline-event { container: agenda-event / inline-size; }
.timeline-event[data-short=true] b { margin-top:0; flex-shrink:0; }
@container agenda-event (max-width: 72px) {
  .timeline-event:not(.is-resizing):not(.timeline-event-preview)[data-short=true] b,
  .timeline-event:not(.is-resizing):not(.timeline-event-preview) b time { display:none; }
}
.duration-grip { position:absolute; height:6px; left:0; right:0; cursor:ns-resize; touch-action:none; z-index:2; transition:background 0.12s ease; }
.duration-grip-top { top:0; }
.duration-grip-bottom { bottom:0; }
.timeline-event[data-short=true] .duration-grip { height:4px; }
.duration-grip::after { content:''; position:absolute; left:50%; top:50%; width:24px; height:2px; border-radius:var(--wao-radius-pill); background:var(--wao-primary); opacity:0; transform:translate(-50%, -50%); transition:opacity 0.12s ease; }
.duration-grip:hover::after, .timeline-event.is-resizing .duration-grip::after { opacity:0.85; }
.duration-grip:hover { background:color-mix(in srgb, var(--wao-primary) 16%, transparent); }
.now-line { position:absolute; inset-inline:0; z-index:22; border-top:2px solid var(--wao-danger); color:var(--wao-danger-strong); pointer-events:none; font-size:var(--wao-font-caption); }
.now-line time { position:absolute; right:0; bottom:0; background:var(--wao-bg-card); }
.rhythm-bg { position:absolute; inset-inline:0; pointer-events:none; background:var(--wao-primary-tint); border-left:2px dashed var(--wao-primary-line); }
.rhythm-bg button { pointer-events:auto; position:absolute; right:1px; max-width:100%; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; cursor:pointer; border:0; color:var(--wao-text-3); background:transparent; font-size:var(--wao-font-caption); }
.meeting-preview { padding:var(--wao-space-3); overflow-wrap:anywhere; }
.range-picker-wrap {
  position: relative;
  display: inline-flex;
  align-items: center;
}
.range-picker-wrap .date-picker {
  position: absolute;
  inset: 0;
  width: 1px;
  height: 1px;
  opacity: 0;
  pointer-events: none;
}
.range-picker-popover {
  position: absolute;
  top: calc(100% + 8px);
  left: 0;
  z-index: 60;
  width: 248px;
  padding: 12px 14px 14px;
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-card);
  background: var(--wao-bg-card);
  box-shadow: var(--wao-shadow-pop);
}
.toolbar-lunar {
  font-size: var(--wao-font-caption);
  color: var(--wao-text-3);
  white-space: nowrap;
  padding-left: 4px;
}
.week-lunar {
  font-size: var(--wao-cal-time-size);
  color: var(--wao-text-3);
  font-weight: 400;
  white-space: nowrap;
}
.week-lunar.is-full {
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
  margin-left: 4px;
}
.day-inspector {
  width: clamp(300px, 30%, 380px);
  flex: none;
  display: flex;
  flex-direction: column;
  gap: var(--wao-space-2);
  padding: var(--wao-space-2);
  border-left: 1px solid var(--wao-line);
  background: var(--wao-bg-sub);
  overflow-y: auto;
  min-height: 0;
}
.day-inspector-summary {
  padding-bottom: var(--wao-space-2);
  border-bottom: 1px solid var(--wao-divider);
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.day-inspector-date-row {
  display: flex;
  align-items: baseline;
  gap: var(--wao-space-1);
}
.day-inspector-date {
  font-size: var(--wao-font-card-title);
  font-weight: var(--wao-weight-heading);
  color: var(--wao-text);
}
.day-inspector-dow {
  font-size: var(--wao-font-help);
  color: var(--wao-text-3);
}
.day-inspector-lunar {
  font-size: var(--wao-font-help);
  color: var(--wao-text-2);
}
.day-inspector-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  font-size: var(--wao-font-caption);
  color: var(--wao-text-weak);
  margin-top: 2px;
}
.day-inspector-detail {
  display: flex;
  flex-direction: column;
  gap: var(--wao-space-2);
  padding: var(--wao-space-2);
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-card);
}
.day-inspector-detail-head {
  display: flex;
  align-items: flex-start;
  gap: var(--wao-space-1);
}
.day-inspector-accent {
  width: 4px;
  min-height: 36px;
  align-self: stretch;
  border-radius: var(--wao-radius-pill);
  flex: none;
}
.day-inspector-detail-title-wrap {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.day-inspector-detail-title {
  margin: 0;
  font-size: var(--wao-font-body);
  font-weight: var(--wao-weight-heading);
  color: var(--wao-text);
  line-height: 1.4;
  overflow-wrap: anywhere;
}
.day-inspector-kind {
  font-size: var(--wao-font-caption);
  color: var(--wao-text-3);
}
.day-inspector-clear {
  flex: none;
  width: 24px;
  height: 24px;
  border: 0;
  border-radius: var(--wao-radius-checkbox);
  background: transparent;
  color: var(--wao-text-3);
  cursor: pointer;
  display: grid;
  place-items: center;
}
.day-inspector-clear:hover {
  background: var(--wao-bg-hover);
  color: var(--wao-text);
}
.day-inspector-facts {
  margin: 0;
  display: flex;
  flex-direction: column;
  gap: var(--wao-space-1);
  font-size: var(--wao-font-help);
}
.day-inspector-facts > div {
  display: grid;
  grid-template-columns: 40px minmax(0, 1fr);
  gap: var(--wao-space-1);
  align-items: baseline;
}
.day-inspector-facts dt {
  color: var(--wao-text-weak);
  font-size: var(--wao-font-caption);
}
.day-inspector-facts dd {
  margin: 0;
  color: var(--wao-text-2);
  overflow-wrap: anywhere;
}
.day-inspector-facts dd small {
  color: var(--wao-text-weak);
  font-size: var(--wao-font-caption);
}
.day-inspector-facts a {
  color: var(--wao-link);
  text-decoration: none;
}
.day-inspector-facts a:hover {
  text-decoration: underline;
}
.day-inspector-notes {
  white-space: pre-wrap;
  line-height: 1.5;
}
.day-inspector-actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--wao-space-1);
  padding-top: var(--wao-space-1);
  border-top: 1px solid var(--wao-divider);
}
.ext-note-box {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding-top: var(--wao-space-1);
  border-top: 1px solid var(--wao-divider);
}
.ext-note-label {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: var(--wao-space-1);
  font-size: var(--wao-font-caption);
  font-weight: var(--wao-weight-heading);
  color: var(--wao-text-2);
}
.ext-note-label small {
  font-weight: var(--wao-weight-body);
  color: var(--wao-text-weak);
}
.ext-note-input {
  width: 100%;
  min-height: 76px;
  padding: var(--wao-space-1);
  border: 1px solid transparent;
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-sub);
  color: var(--wao-text);
  font: inherit;
  font-size: var(--wao-font-help);
  line-height: 1.5;
  resize: vertical;
  outline: none;
  transition: border-color 0.14s ease, background 0.14s ease;
}
.ext-note-input:hover {
  background: var(--wao-bg-hover);
}
.ext-note-input:focus {
  outline: none;
  border-color: var(--wao-primary-line);
  background: var(--wao-bg-card);
}
.day-inspector-form {
  display: flex;
  flex-direction: column;
  gap: var(--wao-space-1);
}
.inspector-field {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
  flex: 1;
}
.inspector-field > span {
  font-size: var(--wao-font-caption);
  color: var(--wao-text-weak);
}
.inspector-input {
  width: 100%;
  min-height: 32px;
  padding: 5px 8px;
  border: 1px solid transparent;
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-sub);
  color: var(--wao-text);
  font: inherit;
  font-size: var(--wao-font-help);
  outline: none;
  transition: border-color 0.14s ease, background 0.14s ease;
}
.inspector-input:hover {
  background: var(--wao-bg-hover);
}
.inspector-input:focus {
  outline: none;
  border-color: var(--wao-primary-line);
  background: var(--wao-bg-card);
}
.inspector-row {
  display: flex;
  align-items: flex-end;
  gap: var(--wao-space-1);
}
.inspector-time-row {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
}
.inspector-check {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 32px;
  padding-inline: 4px;
  font-size: var(--wao-font-help);
  color: var(--wao-text-2);
  cursor: pointer;
  flex: none;
}
.day-inspector-error {
  margin: 0;
  font-size: var(--wao-font-caption);
  color: var(--wao-danger-strong);
}
.day-inspector-list-wrap {
  display: flex;
  flex-direction: column;
  gap: var(--wao-space-2);
}
.day-inspector-empty {
  padding: var(--wao-space-3) var(--wao-space-1);
  text-align: center;
  color: var(--wao-text-weak);
  font-size: var(--wao-font-help);
}
.day-inspector-hint {
  font-size: var(--wao-font-caption);
  color: var(--wao-text-weak);
}
.day-inspector-section {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.day-inspector-section-title {
  font-size: var(--wao-font-caption);
  font-weight: var(--wao-weight-heading);
  color: var(--wao-text-3);
}
.day-inspector-item {
  display: flex;
  align-items: flex-start;
  gap: var(--wao-space-1);
  padding: var(--wao-space-1);
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-card);
  text-align: left;
  cursor: pointer;
  color: var(--wao-text);
  transition: border-color 0.12s ease, background 0.12s ease;
}
.day-inspector-item:hover {
  border-color: var(--wao-primary-line);
  background: var(--wao-bg-hover);
}
.day-inspector-dot {
  width: 8px;
  height: 8px;
  margin-top: 5px;
  border-radius: 50%;
  flex: none;
}
.day-inspector-item-body {
  min-width: 0;
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.day-inspector-item-body b {
  font-size: var(--wao-font-help);
  font-weight: var(--wao-weight-heading);
  color: var(--wao-text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.day-inspector-item-body small {
  font-size: var(--wao-font-caption);
  color: var(--wao-text-3);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.cal .cal-body { position:relative; gap:0; margin-top:0; }
.cal .cal-card { border-radius:0; border:0; }
.cal .cal-head { padding:var(--wao-space-1) var(--wao-space-2); }
.cal .cal-head .legend { display:none; }
@container app-main (max-width: 960px) {
  .cal .day-inspector { display:none; }
  .cal .agenda-sidebar-pane { position:absolute; inset:0 auto 0 0; width:min(290px,90%) !important; z-index:16; box-shadow:var(--wao-shadow-modal); }
  .cal .agenda-sidebar-pane :deep(.pane-resize-handle) { display:none; }
  .cal .cal-body.has-planner { flex:1 0 420px; flex-direction:row; overflow:hidden; }
  .cal .cal-body.has-planner .cal-card { flex:1; max-height:none; }
  .cal .source-list label, .cal .moka-entry, .attendance-sidebar-toggle { min-height:44px; }
  .agenda-sidebar .planner-toggle { padding-inline:var(--wao-space-2); }
  .agenda-sidebar :deep(.mini-grid button) { width:100%; min-height:36px; }
  .agenda-sidebar :deep(.mini-head button) { min-width:44px; min-height:44px; }
}

/* ---------- 个人时间锚点与底线轻暮区（纯画布弱感知，全部复用 tokens.css 语义变量） ---------- */
.anchor-sidebar-toggle {
  justify-content: space-between;
  margin-top: 4px;
  padding-right: 8px;
}
.anchor-sidebar-dismissed {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--wao-space-1);
  padding: 4px 8px 4px 18px;
  font-size: var(--wao-font-caption);
  color: var(--wao-text-3);
}
.anchor-sidebar-restore {
  border: 0;
  padding: 2px 6px;
  border-radius: var(--wao-radius-checkbox);
  background: transparent;
  color: var(--wao-primary-text);
  font-size: var(--wao-font-caption);
  cursor: pointer;
}
.anchor-sidebar-restore:hover {
  background: var(--wao-primary-soft);
}
.anchor-twilight {
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  z-index: 2;
  pointer-events: none;
  background: var(--anchor-twilight);
  transition: opacity 0.25s ease, background-color 0.25s ease;
}
.anchor-twilight.is-arrived::before {
  content: '';
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
  height: 12px;
  background: linear-gradient(180deg, var(--anchor-twilight-edge), transparent);
}
.anchor-line {
  position: absolute;
  left: 0;
  right: 0;
  z-index: 4;
  pointer-events: none;
  border-top: 1px dashed var(--anchor-line);
  opacity: var(--anchor-line-opacity, 0.42);
  transition: opacity 0.25s ease, border-color 0.25s ease;
}
.anchor-line.phase-approaching,
.anchor-line.phase-arrived {
  border-top-color: var(--anchor-line-active);
}
.anchor-line.is-solid {
  border-top-style: solid;
  border-top-width: 1.5px;
}
.anchor-early-rail {
  position: absolute;
  top: 4px;
  right: 8px;
  z-index: 16;
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: 4px;
  max-width: calc(100% - 16px);
  pointer-events: none;
}
.anchor-early-chip {
  pointer-events: auto;
  position: relative;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  max-width: 100%;
  padding: 1px 8px;
  border: 1px solid var(--anchor-pill-border);
  border-radius: var(--wao-radius-pill);
  background: var(--anchor-pill-bg);
  color: var(--anchor-text);
  font-size: var(--wao-cal-event-time-size);
  font-weight: 500;
  line-height: 1.45;
  cursor: pointer;
}
.anchor-early-chip:hover,
.anchor-early-chip:focus-visible {
  border-color: var(--anchor-line-active);
  outline: none;
}
.anchor-early-arrow {
  font-weight: var(--wao-weight-heading);
}
.anchor-pill {
  --anchor-pill-right: 8px;
  --anchor-shift-x: 0px;
  position: absolute;
  right: calc(var(--anchor-pill-right) + var(--anchor-shift-x));
  z-index: 16;
  transform: translateY(-50%);
  display: inline-flex;
  align-items: center;
  gap: 4px;
  max-width: calc(100% - var(--anchor-pill-right) - var(--anchor-shift-x) - 4px);
  padding: 2px 8px;
  border: 1px solid transparent;
  border-radius: var(--wao-radius-pill);
  background: transparent;
  color: var(--anchor-text);
  font-size: var(--wao-cal-event-time-size);
  font-weight: 500;
  line-height: 1.4;
  white-space: nowrap;
  cursor: pointer;
  opacity: var(--anchor-pill-opacity, 0.65);
  transition: opacity 0.22s ease, right 0.22s ease, top 0.22s ease, background-color 0.22s ease, border-color 0.22s ease;
}
.timeline:not(.single) .anchor-pill {
  --anchor-pill-right: 4px;
  gap: 3px;
  max-width: calc(100% - var(--anchor-pill-right) - var(--anchor-shift-x) - 4px);
  padding: 1px 6px;
}
.anchor-pill.has-surface {
  background: var(--anchor-pill-bg);
  border-color: var(--anchor-pill-border);
}
.anchor-pill.is-event-hovered {
  opacity: 0.25;
}
.anchor-pill:hover,
.anchor-pill:focus-visible {
  opacity: 1;
  background: var(--anchor-pill-bg);
  border-color: var(--anchor-pill-border);
  outline: none;
}
.anchor-pill:focus-visible {
  box-shadow: var(--wao-focus-ring);
}
.anchor-pill-dot {
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: var(--anchor-line-active);
  flex-shrink: 0;
}
.anchor-pill-time {
  font-weight: var(--wao-weight-heading);
  flex-shrink: 0;
}
.anchor-pill-title {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
}
.anchor-pill-suffix {
  flex-shrink: 0;
  opacity: 0.92;
}
.anchor-week-tick {
  position: absolute;
  right: 2px;
  z-index: 6;
  transform: translateY(-50%);
  width: 10px;
  height: 10px;
  border-radius: 50%;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}
.anchor-week-tick::after {
  content: '';
  width: 4px;
  height: 4px;
  border-radius: 50%;
  background: var(--anchor-line-active);
  opacity: 0.6;
}
.day-inspector-anchor-note {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding: 0 3px;
  border: 0;
  border-radius: var(--wao-radius-checkbox);
  background: transparent;
  color: var(--anchor-text);
  font-size: var(--wao-font-caption);
  cursor: pointer;
  opacity: 0.85;
}
.day-inspector-anchor-note:hover {
  opacity: 1;
  background: var(--anchor-pill-bg);
}
.anchor-popover-card {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.anchor-popover-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}
.anchor-popover-title {
  flex: 1;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
  font-size: var(--wao-font-help);
  font-weight: var(--wao-weight-heading);
  color: var(--wao-text);
}
.anchor-popover-time {
  flex-shrink: 0;
}
.anchor-popover-name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.anchor-popover-badge {
  flex-shrink: 0;
  padding: 1px 6px;
  border: 1px solid var(--anchor-pill-border);
  border-radius: var(--wao-radius-pill);
  background: var(--anchor-pill-bg);
  color: var(--anchor-text);
  font-size: var(--wao-font-caption);
}
.anchor-popover-meta {
  margin: 0;
  font-size: var(--wao-font-caption);
  color: var(--wao-text-3);
  line-height: 1.45;
}
.anchor-popover-actions {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding-top: 4px;
  border-top: 1px solid var(--wao-divider);
}
.anchor-pop-btn {
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  min-height: 32px;
  padding: 4px 8px;
  border: 0;
  border-radius: var(--wao-radius-control-inner);
  background: transparent;
  color: var(--wao-text-2);
  font-size: var(--wao-font-help);
  text-align: left;
  cursor: pointer;
}
.anchor-pop-btn:hover {
  background: var(--wao-bg-hover);
  color: var(--wao-text);
}
@media (max-width: 760px) {
  .anchor-pill {
    max-width: min(176px, calc(100% - 16px));
    padding: 2px 7px;
  }
  .anchor-pill::after,
  .anchor-early-chip::after {
    content: '';
    position: absolute;
    inset: -11px -4px;
  }
  .anchor-pill-title {
    max-width: 6em;
  }
}
@media (prefers-reduced-motion: reduce) {
  .anchor-twilight,
  .anchor-line,
  .anchor-pill {
    transition: none;
  }
}
</style>
