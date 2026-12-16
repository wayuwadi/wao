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
export const providers = { WECOM: '企业微信', FEISHU: '飞书', MICROSOFT: '微软工作日历 · Teams' }
export type Provider = keyof typeof providers
export interface Meeting extends Pick<
  AgendaEntry,
  'title' | 'start' | 'end' | 'allDay' | 'location'
> {
  key: string
  url: string | null
  busy: 'BUSY' | 'FREE' | 'UNKNOWN'
}
export interface AgendaFeed {
  provider: Provider
  revision: string
  file: boolean
  syncedAt: string | null
  events: Meeting[]
  error: string | null
}
const path = '/api/calendar/agenda'
const feedPath = (p: Provider) => path + '/feeds/' + p
export async function fetchAgenda(params: CalendarRange) {
  return (await http.get<ApiResponse<AgendaItem[]>>(path, { params })).data.data
}
export async function changeAgenda({ id, ...body }: Mutation) {
  return (await http.put<ApiResponse<Receipt>>(path + '/' + id, body)).data.data
}
export async function fetchFeed(provider: Provider, params: CalendarRange) {
  return (await http.get<ApiResponse<AgendaFeed | null>>(feedPath(provider), { params })).data.data
}
export async function connectFeed(
  provider: Provider,
  source: string,
  revision: string | null,
  params: CalendarRange,
) {
  return (
    await http.put<ApiResponse<AgendaFeed>>(feedPath(provider), { source, revision }, { params })
  ).data.data
}
export async function disconnectFeed(provider: Provider, revision: string) {
  await http.delete(feedPath(provider), { params: { revision } })
}
