export interface LocalDayBounds {
  dayKey: string
  start: number
  end: number
}

const MAX_CACHE_ENTRIES = 2048

function pad2(value: number): string {
  return value < 10 ? '0' + value : String(value)
}

function pad3(value: number): string {
  return value < 10 ? '00' + value : value < 100 ? '0' + value : String(value)
}

/**
 * 按本机本地时区格式化为与服务端 LocalDateTime 同口径的 ISO 字符串（YYYY-MM-DDTHH:mm:ss.SSS，无 UTC `Z`），
 * 避免乐观消息使用 `new Date().toISOString()` 写入 UTC 时间导致东八区出现 8 小时偏移。
 */
export function formatChatLocalIso(input: Date | number = new Date()): string {
  const date = input instanceof Date ? input : new Date(input)
  if (Number.isNaN(date.getTime())) return ''
  return (
    `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}` +
    `T${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())}.${pad3(date.getMilliseconds())}`
  )
}

/** 将任意 ISO 时间戳（无偏移 LocalDateTime / UTC Z / 带偏移量）按本机时区格式化为 YYYY-MM-DD HH:mm。 */
export function formatChatDateTime(createdAt: string): string {
  if (!createdAt) return ''
  const ts = Date.parse(createdAt)
  if (!Number.isFinite(ts)) {
    return createdAt.slice(0, 16).replace('T', ' ')
  }
  const date = new Date(ts)
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${pad2(date.getHours())}:${pad2(date.getMinutes())}`
}

/** 按本地日历 YYYY-MM-DD 构造当日 [00:00:00.000, 次日 00:00:00.000) 毫秒边界。 */
export function localDayBoundsForIso(dayIso: string): LocalDayBounds {
  const parts = dayIso.split('-')
  const year = Number(parts[0])
  const month = Number(parts[1])
  const day = Number(parts[2])
  if (!Number.isFinite(year) || !Number.isFinite(month) || !Number.isFinite(day)) {
    const now = new Date()
    const start = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0, 0).getTime()
    const end = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 0, 0, 0, 0).getTime()
    return { dayKey: dayIso, start, end }
  }
  const start = new Date(year, month - 1, day, 0, 0, 0, 0).getTime()
  const end = new Date(year, month - 1, day + 1, 0, 0, 0, 0).getTime()
  return { dayKey: dayIso, start, end }
}

interface ParsedMessageTime {
  ts: number
  hhmm: string
  mmddHhmm: string
}

export interface ChatMessageTimeFormatter {
  format(createdAt: string, bounds: LocalDayBounds): string
  parseTimestamp(createdAt: string): number
  clear(): void
}

/**
 * 创建带缓存的聊天消息时间格式化器：
 * - 每条唯一 createdAt 仅解析一次时间戳与本地 MM-DD HH:mm / HH:mm；
 * - 同日判断基于本地午夜边界 [start, end)，严格兼容 UTC `Z` 跨日与本地时区切换；
 * - 按当前自然日 dayKey 缓存最终展示字符串，重渲染零 Date 构造、零 gettimeofday。
 */
export function createChatMessageTimeFormatter(): ChatMessageTimeFormatter {
  const parsedCache = new Map<string, ParsedMessageTime>()
  let cachedDayKey = ''
  const formattedCache = new Map<string, string>()

  function parseEntry(createdAt: string): ParsedMessageTime {
    const cached = parsedCache.get(createdAt)
    if (cached) return cached
    const ts = createdAt ? Date.parse(createdAt) : Number.NaN
    let entry: ParsedMessageTime
    if (Number.isFinite(ts)) {
      const date = new Date(ts)
      const hhmm = `${pad2(date.getHours())}:${pad2(date.getMinutes())}`
      const mmddHhmm = `${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${hhmm}`
      entry = { ts, hhmm, mmddHhmm }
    } else {
      const fallback = createdAt ? createdAt.slice(5, 16).replace('T', ' ') : ''
      entry = { ts: Number.NaN, hhmm: fallback, mmddHhmm: fallback }
    }
    if (parsedCache.size >= MAX_CACHE_ENTRIES) {
      const oldest = parsedCache.keys().next().value
      if (oldest !== undefined) parsedCache.delete(oldest)
    }
    parsedCache.set(createdAt, entry)
    return entry
  }

  return {
    parseTimestamp(createdAt: string): number {
      return parseEntry(createdAt).ts
    },
    format(createdAt: string, bounds: LocalDayBounds): string {
      if (!createdAt) return ''
      if (cachedDayKey !== bounds.dayKey) {
        cachedDayKey = bounds.dayKey
        formattedCache.clear()
      }
      const hit = formattedCache.get(createdAt)
      if (hit !== undefined) return hit
      const entry = parseEntry(createdAt)
      const isToday = Number.isFinite(entry.ts) && entry.ts >= bounds.start && entry.ts < bounds.end
      const result = isToday ? entry.hhmm : entry.mmddHhmm
      if (formattedCache.size >= MAX_CACHE_ENTRIES) {
        const oldest = formattedCache.keys().next().value
        if (oldest !== undefined) formattedCache.delete(oldest)
      }
      formattedCache.set(createdAt, result)
      return result
    },
    clear() {
      parsedCache.clear()
      formattedCache.clear()
      cachedDayKey = ''
    },
  }
}
