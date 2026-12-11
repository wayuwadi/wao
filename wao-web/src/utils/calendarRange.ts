export type CalendarMode = 'year' | 'month' | 'week' | 'day'
export interface CalendarRange { from: string; to: string }

export function calendarIso(date: Date) {
  const pad = (part: number) => String(part).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

export function calendarMonthRange(year: number, month: number): CalendarRange {
  return { from: calendarIso(new Date(year, month, 1)), to: calendarIso(new Date(year, month + 1, 0)) }
}

export function calendarVisibleRange(year: number, month: number, day: number, mode: CalendarMode, sundayFirst: boolean) {
  if (mode === 'year') return { from: new Date(year, 0, 1), to: new Date(year, 11, 31) }
  const pivot = new Date(year, month, mode === 'month' ? 1 : day)
  if (mode === 'day') return { from: pivot, to: pivot }
  const offset = (pivot.getDay() + (sundayFirst ? 0 : 6)) % 7
  const from = new Date(year, month, pivot.getDate() - offset)
  const days = mode === 'week' ? 7 : Math.ceil((offset + new Date(year, month + 1, 0).getDate()) / 7) * 7
  const to = new Date(from)
  to.setDate(from.getDate() + days - 1)
  return { from, to }
}

export function calendarHolidayRange(visible: CalendarRange, month: CalendarRange): CalendarRange {
  return { from: visible.from < month.from ? visible.from : month.from, to: visible.to > month.to ? visible.to : month.to }
}

export function calendarRangeKey(range: CalendarRange) {
  return `${range.from}:${range.to}`
}
