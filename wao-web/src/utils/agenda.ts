import {
  allProviders,
  defaultFeedColor,
  type AgendaEntry,
  type AgendaFeed,
  type AgendaItem,
  type FeedProvider,
  type Meeting,
} from '@/api/agenda'
import type { CalendarRange } from './calendarRange'

export const atMinute = (day: string, minute: number) =>
  new Date(Date.parse(day + 'T00:00:00Z') + minute * 60000).toISOString().slice(0, 16)
export const shiftTime = (value: string, delta: number) =>
  new Date(Date.parse(value + 'Z') + delta).toISOString().slice(0, 16)
export function newAgenda(day: string, minute = 540, end = minute + 60): AgendaItem {
  return {
    id: crypto.randomUUID(),
    revision: 0,
    occurrence: day,
    part: 0,
    entry: {
      title: '',
      location: '',
      notes: '',
      start: atMinute(day, minute),
      end: atMinute(day, end),
      allDay: false,
      repeat: 'NONE',
      until: null,
      remind: null,
    },
  }
}
export function moveAgenda(item: AgendaItem, grabbedDay: string, date: string, minute?: number) {
  const e = item.entry
  const original =
    grabbedDay + 'T' + (grabbedDay === e.start.slice(0, 10) ? e.start.slice(11, 16) : '00:00')
  const target = minute === undefined ? date + original.slice(10) : atMinute(date, minute)
  const offset = Date.parse(target + 'Z') - Date.parse(original + 'Z')
  const start = shiftTime(e.start, offset)
  return {
    ...item,
    entry: {
      ...e,
      allDay: e.allDay && minute === undefined,
      start,
      end: e.allDay && minute !== undefined ? shiftTime(start, 3600000) : shiftTime(e.end, offset),
    },
  }
}

type Period = Pick<AgendaEntry, 'start' | 'end' | 'allDay'>
export function agendaDays(e: Period, range: CalendarRange) {
  const start = e.start.slice(0, 10),
    end = e.end.slice(0, 10)
  const rows: { date: string; time?: string; endTime?: string }[] = []
  for (
    let date = start < range.from ? range.from : start;
    date <= range.to && date <= end;
    date = atMinute(date, 1440).slice(0, 10)
  ) {
    if (date === end && date !== start && e.end.slice(11, 16) === '00:00') break
    if (e.allDay) rows.push({ date })
    else
      rows.push({
        date,
        time: date === start ? e.start.slice(11, 16) : '00:00',
        endTime: e.start === e.end ? undefined : date === end ? e.end.slice(11, 16) : '24:00',
      })
  }
  return rows
}

export interface ExternalMeeting extends Meeting {
  feedId: string
  feedName: string
  color: string
  accountName: string
  providers: FeedProvider[]
  sourceIds: string[]
  sourceNames: string[]
  sourceColors: Record<string, string>
  duplicate?: boolean
}

export function mergeFeeds(feeds: AgendaFeed[]) {
  const map = new Map<string, ExternalMeeting>()
  const byId = new Map<string, ExternalMeeting>()
  const similar = new Map<string, ExternalMeeting>()
  for (const feed of feeds) {
    if (!feed || feed.enabled === false) continue
    const feedId = feed.id || feed.provider
    const feedName = feed.name?.trim() || allProviders[feed.provider] || feed.provider
    const color = feed.color?.trim() || defaultFeedColor(feed.provider)
    const accountName = feed.accountName?.trim() || ''
    for (const e of feed.events || []) {
      const signature = [e.key, e.start, e.end, e.allDay].join('|')
      const exact = map.get(signature)
      if (exact) {
        if (!exact.providers.includes(feed.provider)) exact.providers.push(feed.provider)
        if (!exact.sourceIds.includes(feedId)) exact.sourceIds.push(feedId)
        if (!exact.sourceNames.includes(feedName)) exact.sourceNames.push(feedName)
        exact.sourceColors[feedId] = color
        if (exact.busy !== e.busy) exact.busy = 'UNKNOWN'
        continue
      }
      const meeting: ExternalMeeting = {
        ...e,
        feedId,
        feedName,
        color,
        accountName,
        providers: [feed.provider],
        sourceIds: [feedId],
        sourceNames: [feedName],
        sourceColors: { [feedId]: color },
      }
      const label = [e.title, e.start, e.end].join('|')
      const prior = byId.get(e.key)
      const other = similar.get(label)
      if (other || prior) {
        meeting.duplicate = true
        if (other) other.duplicate = true
        if (prior) prior.duplicate = true
      }
      similar.set(label, meeting)
      map.set(signature, meeting)
      byId.set(e.key, meeting)
    }
  }
  return [...map.values()]
}

export interface BusySlot {
  start: string
  end: string
  title: string
  id?: string
}
export function overlaps(slots: BusySlot[], start: string, end: string, ignore?: string) {
  return slots.filter(
    (s) =>
      (!ignore || s.id !== ignore) &&
      s.start.slice(0, 16) < end.slice(0, 16) &&
      s.end.slice(0, 16) > start.slice(0, 16),
  )
}
function lunarDayName(day: number): string {
  if (day === 1) return '初一'
  if (day === 10) return '初十'
  if (day === 20) return '二十'
  if (day === 30) return '三十'
  if (day > 1 && day < 30) return ['初', '十', '廿'][Math.floor(day / 10)]! + '日一二三四五六七八九'[day % 10]!
  return ''
}

function lunarMonthName(raw: string): string {
  if (raw === '十一月') return '冬月'
  if (raw === '十二月') return '腊月'
  if (raw === '闰十一月') return '闰冬月'
  if (raw === '闰十二月') return '闰腊月'
  return raw
}

export function lunarLabel(date: string) {
  const parts = lunar.formatToParts(new Date(date + 'T00:00:00Z'))
  const n = Number(parts.find((p) => p.type === 'day')?.value)
  if (n === 1) return lunarMonthName(parts.find((p) => p.type === 'month')?.value ?? '')
  return lunarDayName(n)
}

/** 完整干支阴历日期（例如「丙午年冬月初八」），用于日视图标题与详情面板。 */
export function lunarFullLabel(date: string): string {
  const parts = lunarFull.formatToParts(new Date(date + 'T00:00:00Z'))
  const yearName = parts.find((p) => (p.type as string) === 'yearName')?.value ?? ''
  const month = lunarMonthName(parts.find((p) => p.type === 'month')?.value ?? '')
  const day = lunarDayName(Number(parts.find((p) => p.type === 'day')?.value))
  return `${yearName ? `${yearName}年` : ''}${month}${day}`
}

const lunar = new Intl.DateTimeFormat('zh-CN-u-ca-chinese', {
  month: 'long',
  day: 'numeric',
  timeZone: 'UTC',
})
const lunarFull = new Intl.DateTimeFormat('zh-CN-u-ca-chinese', {
  year: 'numeric',
  month: 'long',
  day: 'numeric',
  timeZone: 'UTC',
})
