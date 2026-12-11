import { computed, watch } from 'vue'
import { defineStore } from 'pinia'
import { fetchAttendance, type AttendanceView } from '@/api/attendance'
import { fetchHolidayEvents, type HolidayCalendar } from '@/api/holiday'
import { fetchFamilyImportantDates, type FamilyImportantDateCalendar } from '@/api/importantDates'
import { fetchRoutineDateEvents, type RoutineDateEvent } from '@/api/personalRoutines'
import { fetchCalendarTianrenReadings, type TianrenReading } from '@/api/tianren'
import {
  calendarHolidayRange, calendarIso, calendarMonthRange, calendarRangeKey, calendarVisibleRange,
  type CalendarMode, type CalendarRange,
} from '@/utils/calendarRange'
import { createReadSnapshots } from '@/utils/readSnapshots'
import { useSessionStore } from './session'
import { useWeatherStore } from './weather'

export const useCalendarSources = defineStore('calendarSources', () => {
  const session = useSessionStore()
  const owner = computed(() => session.readOwner)
  const identity = () => owner.value

  function source<T>(fetch: (from: string, to: string) => Promise<T>, failure: string) {
    const snapshots = createReadSnapshots<T>(identity)
    return {
      get: (range: CalendarRange) => snapshots.get(calendarRangeKey(range)),
      read: (range: CalendarRange, maxAge = 0) => snapshots.read(calendarRangeKey(range), () => fetch(range.from, range.to), failure, maxAge),
      update: (range: CalendarRange, transform: (previous: T) => T) => snapshots.update(calendarRangeKey(range), transform),
      invalidate: (range?: CalendarRange) => snapshots.invalidate(range && calendarRangeKey(range)),
    }
  }

  const attendance = source<AttendanceView>(fetchAttendance, '读取考勤失败')
  const holidays = source<HolidayCalendar>(fetchHolidayEvents, '节假日加载失败')
  const importantDates = source<FamilyImportantDateCalendar>(fetchFamilyImportantDates, '读取家庭重要日失败')
  const dateRecords = source<RoutineDateEvent[]>(fetchRoutineDateEvents, '日期记录读取失败')
  const readings = source<TianrenReading[]>(fetchCalendarTianrenReadings, '卦名读取失败')

  watch(owner, () => {
    for (const source of [attendance, holidays, importantDates, dateRecords, readings]) source.invalidate()
  }, { flush: 'sync' })

  function warm(date: string, mode: CalendarMode, sundayFirst: boolean) {
    if (!owner.value) return
    const pivot = new Date(`${date}T00:00:00`)
    if (!Number.isFinite(pivot.getTime())) return
    const [year, month] = [pivot.getFullYear(), pivot.getMonth()]
    const range = calendarVisibleRange(year, month, pivot.getDate(), mode, sundayFirst)
    const visible = { from: calendarIso(range.from), to: calendarIso(range.to) }
    const monthly = calendarMonthRange(year, month)
    const maxAge = 15_000
    void holidays.read(calendarHolidayRange(visible, monthly), maxAge)
    void importantDates.read(visible, maxAge)
    void dateRecords.read(visible, maxAge)
    if (localStorage.getItem(`wao-attendance-mode:${session.userId}`) === 'true') void attendance.read(monthly, maxAge)
    const weather = useWeatherStore()
    if (weather.loaded && weather.prefs.readingsVisible) void readings.read(visible, maxAge)
  }

  return { owner, attendance, holidays, importantDates, dateRecords, readings, warm }
})
