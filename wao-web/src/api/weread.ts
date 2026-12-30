import { http, type ApiResponse } from './http'

export interface WeReadBinding {
  bound: boolean
  keyHint?: string | null
  shareReadingEnabled: boolean
  lastSyncedAt?: string | null
}

export interface SaveWeReadBindingPayload {
  apiKey?: string
  shareReadingEnabled?: boolean
}

export interface WeReadDailyBar {
  date: string
  label: string
  durationSec: number
}

export interface WeReadBook {
  bookId: string
  title: string
  author: string
  cover: string
  category: string
  progress: number
  readingTimeSec: number
  readUpdateTime: number
  finishReading: boolean
  isTop: boolean
  secret: number
  noteCount: number
  reviewCount: number
  bookmarkCount: number
  totalNoteCount: number
  readerLink: string
  deepLink: string
}

export interface WeReadOverview {
  stale: boolean
  error?: string | null
  weeklyDurationSec: number
  weeklyCompareSec: number
  weeklyActiveDays: number
  streakDays: number
  dailyBars: WeReadDailyBar[]
  shelfTotalCount: number
  ebookCount: number
  albumCount: number
  mpCount: number
  topBooks: WeReadBook[]
  books: WeReadBook[]
  syncedAt?: string | null
  cooldownRemainingSec?: number
}

export interface WeReadBookMeta {
  bookId: string
  title: string
  author: string
  cover: string
  progress: number
  readingTimeSec: number
  secret: number
  readerLink: string
}

export interface WeReadNoteItem {
  id: string
  type: 'highlight' | 'thought' | string
  markText: string
  thoughtText?: string | null
  createdAt: string
}

export interface WeReadChapterNotes {
  chapterUid: number
  chapterTitle: string
  items: WeReadNoteItem[]
}

export interface WeReadBookNotes {
  book: WeReadBookMeta
  chapters: WeReadChapterNotes[]
  stale?: boolean
  error?: string | null
}

export type WeReadImportSourceType = 'doc' | 'note' | 'voice_recording'

export interface WeReadImportFileResponse {
  ok: boolean
  title: string
}

export interface WeReadPeerReadingBook {
  title: string
  author: string
  progress: number
  updatedAt: string
}

export interface WeReadPeerReading {
  visible: boolean
  book?: WeReadPeerReadingBook | null
}

export interface ShareWeReadQuotePayload {
  roomId: string
  bookId: string
  bookTitle: string
  chapterTitle?: string
  quote: string
  thought?: string
}

export interface ShareWeReadQuoteResponse {
  ok: boolean
  roomId: string
  seq: number
}

function unwrap<T>(res: { data: ApiResponse<T> }): T {
  const body = res.data
  if (!body || body.code !== 0) {
    throw new Error(body?.message || '微信读书接口请求失败')
  }
  return body.data
}

export async function fetchWeReadBinding(): Promise<WeReadBinding> {
  return unwrap(await http.get<ApiResponse<WeReadBinding>>('/api/weread/binding'))
}

export async function saveWeReadBinding(payload: SaveWeReadBindingPayload): Promise<WeReadBinding> {
  return unwrap(await http.put<ApiResponse<WeReadBinding>>('/api/weread/binding', payload))
}

export async function deleteWeReadBinding(): Promise<void> {
  unwrap(await http.delete<ApiResponse<void>>('/api/weread/binding'))
}

export async function fetchWeReadOverview(refresh = false): Promise<WeReadOverview> {
  return unwrap(await http.get<ApiResponse<WeReadOverview>>('/api/weread/overview', { params: { refresh } }))
}

export async function fetchWeReadBookNotes(bookId: string, refresh = false): Promise<WeReadBookNotes> {
  return unwrap(
    await http.get<ApiResponse<WeReadBookNotes>>(`/api/weread/books/${encodeURIComponent(bookId)}/notes`, {
      params: { refresh },
    }),
  )
}

export async function importToWeRead(
  sourceType: WeReadImportSourceType,
  sourceId: string,
): Promise<WeReadImportFileResponse> {
  return unwrap(
    await http.post<ApiResponse<WeReadImportFileResponse>>('/api/weread/import-file', {
      sourceType,
      sourceId,
    }),
  )
}

export async function fetchWeReadPeerReading(memberId: string): Promise<WeReadPeerReading> {
  return unwrap(
    await http.get<ApiResponse<WeReadPeerReading>>(`/api/weread/peer/${encodeURIComponent(memberId)}/reading`),
  )
}

export async function shareWeReadQuote(payload: ShareWeReadQuotePayload): Promise<ShareWeReadQuoteResponse> {
  return unwrap(await http.post<ApiResponse<ShareWeReadQuoteResponse>>('/api/weread/share-quote', payload))
}

/** 将阅读时长（秒）格式化为小时小数（如 6.4h）或 Xh Ym。 */
export function formatWeReadHoursShort(seconds: number): string {
  const safe = Math.max(0, Math.round(seconds || 0))
  if (safe < 3600) {
    const mins = Math.max(0, Math.round(safe / 60))
    return `${mins}m`
  }
  const hours = safe / 3600
  return `${hours >= 10 ? Math.round(hours) : hours.toFixed(1)}h`
}

export function formatWeReadDurationLong(seconds: number): string {
  const safe = Math.max(0, Math.round(seconds || 0))
  const hours = Math.floor(safe / 3600)
  const mins = Math.floor((safe % 3600) / 60)
  if (hours > 0 && mins > 0) return `${hours}h ${mins}m`
  if (hours > 0) return `${hours}h`
  return `${mins}m`
}

export function formatWeReadDelta(seconds: number): string {
  if (!seconds) return '与上周持平'
  const sign = seconds > 0 ? '+' : '-'
  const abs = Math.abs(seconds)
  if (abs < 3600) {
    return `较上周 ${sign}${Math.max(1, Math.round(abs / 60))}m`
  }
  return `较上周 ${sign}${(abs / 3600).toFixed(1)}h`
}
