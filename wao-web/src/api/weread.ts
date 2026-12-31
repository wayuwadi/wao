import { http, type ApiResponse } from './http'
import { desktopHost, type WaoWeReadOpenOptions, type WaoWeReadReaderBridge } from '@/utils/desktopHost'

export type { WaoWeReadOpenOptions, WaoWeReadReaderBridge }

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

export interface WeReadAlbum {
  albumId: string
  title: string
  author: string
  cover: string
  secret: number
  readerLink: string
  deepLink: string
  readUpdateTime: number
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
  albums?: WeReadAlbum[]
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
  bookId?: string | null
  cover?: string | null
  readerLink?: string | null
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

export const PEER_READING_CACHE_TTL_MS = 5 * 60 * 1000
export const PEER_READING_CACHE_MAX_ENTRIES = 20

interface PeerReadingCacheEntry {
  data: WeReadPeerReading
  cachedAt: number
}

const peerReadingCache = new Map<string, PeerReadingCacheEntry>()

export function getCachedWeReadPeerReading(
  memberId: string,
  now = Date.now(),
): { data: WeReadPeerReading; fresh: boolean } | null {
  const key = (memberId || '').trim()
  if (!key) return null
  const entry = peerReadingCache.get(key)
  if (!entry) return null
  // 命中时刷新 LRU 位置，保持最近访问的私聊对象留在有界缓存中
  peerReadingCache.delete(key)
  peerReadingCache.set(key, entry)
  return {
    data: entry.data,
    fresh: now - entry.cachedAt < PEER_READING_CACHE_TTL_MS,
  }
}

export function setCachedWeReadPeerReading(
  memberId: string,
  data: WeReadPeerReading,
  now = Date.now(),
): void {
  const key = (memberId || '').trim()
  if (!key) return
  if (peerReadingCache.has(key)) {
    peerReadingCache.delete(key)
  }
  peerReadingCache.set(key, { data, cachedAt: now })
  while (peerReadingCache.size > PEER_READING_CACHE_MAX_ENTRIES) {
    const oldestKey = peerReadingCache.keys().next().value
    if (oldestKey === undefined) break
    peerReadingCache.delete(oldestKey)
  }
}

export function clearWeReadPeerReadingCache(): void {
  peerReadingCache.clear()
}

export function getWeReadPeerReadingCacheSize(): number {
  return peerReadingCache.size
}

/** 将后端返回的 `yyyy-MM-dd HH:mm` 或 ISO 阅读更新时间格式化为自然相对描述。 */
export function formatWeReadRelativeUpdatedAt(raw?: string | null, now: Date = new Date()): string {
  const trimmed = (raw || '').trim()
  if (!trimmed) return ''
  let parsed: Date | null = null
  const localMatch = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?$/.exec(trimmed)
  if (localMatch) {
    const year = Number(localMatch[1])
    const month = Number(localMatch[2]) - 1
    const day = Number(localMatch[3])
    const hour = Number(localMatch[4])
    const minute = Number(localMatch[5])
    const second = Number(localMatch[6] ?? 0)
    const candidate = new Date(year, month, day, hour, minute, second)
    if (!Number.isNaN(candidate.getTime())) parsed = candidate
  } else {
    const candidate = new Date(trimmed)
    if (!Number.isNaN(candidate.getTime())) parsed = candidate
  }
  if (!parsed) return trimmed

  const diffMs = now.getTime() - parsed.getTime()
  if (diffMs < 0) {
    return `${parsed.getMonth() + 1}月${parsed.getDate()}日`
  }
  const mins = Math.floor(diffMs / 60000)
  if (mins < 5) return '刚刚读过'
  if (mins < 60) return `${mins} 分钟前`
  if (
    parsed.getFullYear() === now.getFullYear()
    && parsed.getMonth() === now.getMonth()
    && parsed.getDate() === now.getDate()
  ) {
    return `${Math.floor(mins / 60)} 小时前`
  }
  const pad = (n: number) => String(n).padStart(2, '0')
  const yesterday = new Date(now)
  yesterday.setDate(now.getDate() - 1)
  if (
    parsed.getFullYear() === yesterday.getFullYear()
    && parsed.getMonth() === yesterday.getMonth()
    && parsed.getDate() === yesterday.getDate()
  ) {
    return `昨天 ${pad(parsed.getHours())}:${pad(parsed.getMinutes())}`
  }
  return `${parsed.getMonth() + 1}月${parsed.getDate()}日`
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

/** 归一化书籍封面地址：将 `//` 与 `http://` 升级为 `https://`，过滤非法协议避免 Mixed Content。 */
export function normalizeWeReadCoverUrl(raw?: string | null): string {
  const trimmed = (raw || '').trim()
  if (!trimmed) return ''
  if (trimmed.startsWith('//')) return `https:${trimmed}`
  if (/^http:\/\//i.test(trimmed)) return `https://${trimmed.slice(7)}`
  if (/^https:\/\//i.test(trimmed)) return trimmed
  return ''
}

/** 归一化微信读书阅读链接：保留 `https://` 与 `weread://`，将 `http://`/`//` 升级为 `https://`。 */
export function normalizeWeReadReaderUrl(raw?: string | null): string {
  const trimmed = (raw || '').trim()
  if (!trimmed) return ''
  if (trimmed.startsWith('//')) return `https:${trimmed}`
  if (/^http:\/\//i.test(trimmed)) return `https://${trimmed.slice(7)}`
  if (/^(?:https|weread):\/\//i.test(trimmed)) return trimmed
  return ''
}

/** 若官方接口未返回直链，优雅构造微信读书 Web 检索/首页兜底链接。 */
export function buildWeReadFallbackUrl(book?: { bookId?: string | null; title?: string | null } | null): string {
  const title = (book?.title || '').trim()
  if (title) {
    return `https://weread.qq.com/web/search/books?keyword=${encodeURIComponent(title)}`
  }
  return 'https://weread.qq.com/'
}

export interface WeReadLinkTarget {
  bookId?: string | null
  title?: string | null
  readerLink?: string | null
  deepLink?: string | null
}

/** 解析「继续阅读」目标 URL：官方 readerLink > deepLink > 微信读书 Web 兜底链接。 */
export function resolveWeReadReaderUrl(
  book?: WeReadLinkTarget | null,
  extraReaderLink?: string | null,
): string {
  return (
    normalizeWeReadReaderUrl(extraReaderLink)
    || normalizeWeReadReaderUrl(book?.readerLink)
    || normalizeWeReadReaderUrl(book?.deepLink)
    || buildWeReadFallbackUrl(book)
  )
}

/** 校验原生阅读窗桥接白名单：仅允许 `https://weread.qq.com/*` 与 `https://*.weread.qq.com/*`。 */
export function isAllowedWeReadBridgeUrl(raw?: string | null): boolean {
  const trimmed = (raw || '').trim()
  if (!trimmed || !/^https:\/\//i.test(trimmed)) return false
  try {
    const parsed = new URL(trimmed)
    const host = parsed.hostname.toLowerCase()
    return parsed.protocol === 'https:' && (host === 'weread.qq.com' || host.endsWith('.weread.qq.com'))
  } catch {
    return false
  }
}

/** 构造手机微信读书原版 AI 朗读接力链接：优先官方 deepLink，其次官方网页直链或检索兜底。 */
export function buildWeReadMobileRelayLink(
  book?: WeReadLinkTarget | null,
  extraReaderLink?: string | null,
): string {
  return (
    normalizeWeReadReaderUrl(book?.deepLink)
    || normalizeWeReadReaderUrl(extraReaderLink)
    || normalizeWeReadReaderUrl(book?.readerLink)
    || buildWeReadFallbackUrl(book)
  )
}

export interface OpenWeReadBookOptions {
  mode?: 'read' | 'audio'
  dockBesideMain?: boolean
}

/**
 * 统一打开微信读书电子书或官方有声书：
 * - Mac 原生阅读窗桥接（`window.waoWeReadReader`）可用时优先直开原生阅读/听书窗（严格限制 `https://weread.qq.com/*` 白名单）；
 * - 若桥接缺失、返回 `{ opened: false }` 或异常，则优雅降级复用桌面外链桥接（`desktopHost.openExternal` / `window.waoOpenExternalLink`）；
 * - 若桌面外链桥接拒绝自定义协议（如 `weread://`）则自动回退到 https 兜底链接；
 * - 纯浏览器环境优雅回退 `window.open(url, '_blank', 'noopener,noreferrer')`。
 */
export async function openWeReadBook(
  book?: WeReadLinkTarget | null,
  extraReaderLink?: string | null,
  options?: OpenWeReadBookOptions,
): Promise<string> {
  const targetUrl = resolveWeReadReaderUrl(book, extraReaderLink)
  const fallbackWebUrl = buildWeReadFallbackUrl(book)
  const mode = options?.mode ?? 'read'

  const readerBridge = window.waoWeReadReader
  if (readerBridge && typeof readerBridge.open === 'function') {
    const bridgeUrl = isAllowedWeReadBridgeUrl(targetUrl) ? targetUrl : fallbackWebUrl
    try {
      const result = await readerBridge.open({
        bookId: (book?.bookId || '').trim(),
        title: (book?.title || '').trim() || '微信读书',
        url: bridgeUrl,
        mode,
        dockBesideMain: options?.dockBesideMain,
      })
      if (result?.opened) {
        return bridgeUrl
      }
    } catch {
      // 桥接异常时自动降级到桌面外链或浏览器新标签页
    }
  }

  const externalOpener = desktopHost()?.openExternal ?? window.waoOpenExternalLink

  if (typeof externalOpener === 'function') {
    try {
      await externalOpener(targetUrl)
      return targetUrl
    } catch {
      if (!/^https:\/\//i.test(targetUrl) && fallbackWebUrl && fallbackWebUrl !== targetUrl) {
        try {
          await externalOpener(fallbackWebUrl)
          return fallbackWebUrl
        } catch {
          // 继续回退到浏览器 window.open
        }
      }
    }
  }

  const browserUrl = /^https:\/\//i.test(targetUrl) ? targetUrl : targetUrl || fallbackWebUrl
  window.open(browserUrl, '_blank', 'noopener,noreferrer')
  return browserUrl
}
