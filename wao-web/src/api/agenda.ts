import { http, type ApiResponse } from './http'
import type { CalendarRange } from '@/utils/calendarRange'

export interface AgendaEntry {
  title: string
  start: string
  end: string
  allDay: boolean
  location: string
  notes: string
  repeat: 'NONE' | 'DAILY' | 'WORKDAY' | 'WEEKLY'
  until: string | null
  remind: number | null
}
export interface Receipt {
  id: string
  revision: number
}
export interface AgendaItem extends Receipt {
  occurrence: string
  part: number
  entry: AgendaEntry
}
export interface Mutation extends AgendaItem {
  changeId: string
  action: 'SAVE' | 'DELETE' | 'UNDO'
  future: boolean
}

export const providers = {
  WECOM: '企业微信',
  FEISHU: '飞书',
  MICROSOFT: '微软工作日历 · Teams',
} as const
export type Provider = keyof typeof providers

export const allProviders = {
  ...providers,
  MAC_EVENTKIT: 'Mac 系统日历',
} as const
export type FeedProvider = keyof typeof allProviders

export type FeedSourceType = 'ICS_URL' | 'ICS_FILE' | 'MAC_EVENTKIT'

export const FEED_COLOR_PRESETS = [
  '#3370FF',
  '#6957E6',
  '#2C8A5B',
  '#0E8A78',
  '#D9634C',
  '#B9821F',
  '#D0527F',
  '#348498',
] as const

export function defaultFeedColor(provider: FeedProvider): string {
  switch (provider) {
    case 'FEISHU':
      return '#3370FF'
    case 'MICROSOFT':
      return '#6957E6'
    case 'MAC_EVENTKIT':
      return '#0E8A78'
    case 'WECOM':
    default:
      return '#2C8A5B'
  }
}

export interface Meeting extends Pick<
  AgendaEntry,
  'title' | 'start' | 'end' | 'allDay' | 'location'
> {
  key: string
  url: string | null
  busy: 'BUSY' | 'FREE' | 'UNKNOWN'
}

export interface LegacyAgendaFeed {
  provider: Provider
  revision: string
  file: boolean
  syncedAt: string | null
  events: Meeting[]
  error: string | null
}

export interface AgendaFeed {
  id: string
  provider: FeedProvider
  sourceType: FeedSourceType
  name: string
  color: string
  externalKey: string | null
  accountName: string
  enabled: boolean
  sortOrder: number
  hideTitle: boolean
  revision: string
  file: boolean
  syncedAt: string | null
  events: Meeting[]
  error: string | null
  localOnly?: boolean
}

export interface CreateFeedPayload {
  provider: FeedProvider
  sourceType?: FeedSourceType
  name: string
  color: string
  source?: string
  externalKey?: string | null
  accountName?: string
  enabled?: boolean
  sortOrder?: number
  hideTitle?: boolean
}

export interface UpdateFeedPayload {
  revision?: string | null
  provider?: FeedProvider
  sourceType?: FeedSourceType
  name?: string
  color?: string
  source?: string
  accountName?: string
  enabled?: boolean
  sortOrder?: number
  hideTitle?: boolean
}

export interface SnapshotEventPayload {
  uid: string
  key: string
  title: string
  start: string
  end: string
  allDay: boolean
  location: string
  url: string | null
  busy: 'BUSY' | 'FREE' | 'UNKNOWN'
}

export interface SnapshotUploadPayload {
  revision?: string | null
  windowFrom?: string
  windowTo?: string
  events: SnapshotEventPayload[]
}

const path = '/api/calendar/agenda'
const feedsPath = path + '/feeds'
const feedPath = (idOrProvider: string) => `${feedsPath}/${encodeURIComponent(idOrProvider)}`

export async function fetchAgenda(params: CalendarRange) {
  return (await http.get<ApiResponse<AgendaItem[]>>(path, { params })).data.data
}
export async function changeAgenda({ id, ...body }: Mutation) {
  return (await http.put<ApiResponse<Receipt>>(path + '/' + id, body)).data.data
}

// ---- 多来源外部日程 API ----

export async function fetchFeeds(params: CalendarRange) {
  return (await http.get<ApiResponse<AgendaFeed[]>>(feedsPath, { params })).data.data
}
export async function createFeed(body: CreateFeedPayload, params?: CalendarRange) {
  return (await http.post<ApiResponse<AgendaFeed>>(feedsPath, body, { params })).data.data
}
export async function updateFeed(id: string, body: UpdateFeedPayload, params?: CalendarRange) {
  return (await http.put<ApiResponse<AgendaFeed>>(feedPath(id), body, { params })).data.data
}
export async function uploadFeedSnapshot(
  id: string,
  body: SnapshotUploadPayload,
  params?: CalendarRange,
) {
  return (
    await http.put<ApiResponse<AgendaFeed>>(`${feedPath(id)}/snapshot`, body, { params })
  ).data.data
}
export async function deleteFeed(id: string, revision?: string) {
  await http.delete(feedPath(id), { params: revision ? { revision } : undefined })
}

// ---- 向下兼容旧版单平台接口 ----

export async function fetchFeed(provider: Provider, params: CalendarRange) {
  return (await http.get<ApiResponse<LegacyAgendaFeed | null>>(feedPath(provider), { params })).data
    .data
}
export async function connectFeed(
  provider: Provider,
  source: string,
  revision: string | null,
  params: CalendarRange,
) {
  return (
    await http.put<ApiResponse<LegacyAgendaFeed>>(
      feedPath(provider),
      { source, revision },
      { params },
    )
  ).data.data
}
export async function disconnectFeed(provider: Provider, revision: string) {
  await http.delete(feedPath(provider), { params: { revision } })
}
