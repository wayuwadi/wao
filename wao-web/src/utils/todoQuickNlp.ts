import type { Priority } from '@/types'

export interface TodoQuickNlpDateMatch {
  /** 输入框中实际命中的原文片段 */
  raw: string
  /** 胶囊展示文案（如「明天」「下周一」「5月12日」） */
  label: string
  /** 解析得到的 YYYY-MM-DD 截止日期 */
  due: string
  start: number
  end: number
}

export interface TodoQuickNlpPriorityMatch {
  /** 输入框中实际命中的原文片段 */
  raw: string
  /** 胶囊展示文案（如「P0」「P1」「P2」「P3」） */
  label: Priority
  priority: Priority
  start: number
  end: number
}

export interface TodoQuickNlpDismissed {
  dateRaw?: string | null
  priorityRaw?: string | null
}

export interface TodoQuickNlpResult {
  date: TodoQuickNlpDateMatch | null
  priority: TodoQuickNlpPriorityMatch | null
  /** 剔除已采纳修饰词后的任务标题；若剔除后为空则回退原非空文本 */
  cleanedTitle: string
}

const WEEKDAY_MAP: Record<string, number> = {
  一: 1,
  二: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  日: 7,
  天: 7,
}

const RELATIVE_OFFSETS: Record<string, number> = {
  今天: 0,
  明天: 1,
  后天: 2,
  大后天: 3,
}

const pad = (value: number) => String(value).padStart(2, '0')

function toIso(date: Date): string {
  return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`
}

function parseBaseDate(today: string): Date | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(today)) return null
  const date = new Date(`${today}T00:00:00Z`)
  return Number.isNaN(date.getTime()) ? null : date
}

function addDays(base: Date, offset: number): string {
  const next = new Date(base.getTime())
  next.setUTCDate(next.getUTCDate() + offset)
  return toIso(next)
}

function resolveMonthDay(base: Date, today: string, month: number, day: number): string | null {
  if (month < 1 || month > 12 || day < 1 || day > 31) return null
  const build = (year: number): string | null => {
    const candidate = new Date(Date.UTC(year, month - 1, day))
    if (
      candidate.getUTCFullYear() !== year
      || candidate.getUTCMonth() !== month - 1
      || candidate.getUTCDate() !== day
    ) {
      return null
    }
    return toIso(candidate)
  }
  const year = base.getUTCFullYear()
  const current = build(year)
  if (!current) return null
  if (current < today) {
    return build(year + 1) ?? current
  }
  return current
}

const DATE_PATTERN = /(大后天|今天|明天|后天|下周[一二三四五六日天]|下周(?![一二三四五六日天])|(?<![上下])周[一二三四五六日天]|(?<!\d)\d{1,2}月\d{1,2}[日号](?!\d)|(?<![\d/.-])\d{1,2}\/\d{1,2}(?![\d/.-]))/g

function matchDate(text: string, base: Date, today: string): TodoQuickNlpDateMatch | null {
  DATE_PATTERN.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = DATE_PATTERN.exec(text)) !== null) {
    const raw = match[1]!
    const start = match.index
    const end = start + raw.length
    if (raw in RELATIVE_OFFSETS) {
      return { raw, label: raw, due: addDays(base, RELATIVE_OFFSETS[raw]!), start, end }
    }
    const currentWeekday = base.getUTCDay() || 7
    if (raw === '下周') {
      return { raw, label: '下周', due: addDays(base, 8 - currentWeekday), start, end }
    }
    if (raw.startsWith('下周')) {
      const target = WEEKDAY_MAP[raw.slice(-1)]
      if (target) {
        return { raw, label: raw.replace('天', '日'), due: addDays(base, 7 + target - currentWeekday), start, end }
      }
    }
    if (raw.startsWith('周')) {
      const target = WEEKDAY_MAP[raw.slice(-1)]
      if (target) {
        const delta = (target - currentWeekday + 7) % 7
        return { raw, label: raw.replace('天', '日'), due: addDays(base, delta), start, end }
      }
    }
    const mdMatch = /^(\d{1,2})(?:月|\/)(\d{1,2})[日号]?$/.exec(raw)
    if (mdMatch) {
      const month = Number(mdMatch[1])
      const day = Number(mdMatch[2])
      const due = resolveMonthDay(base, today, month, day)
      if (due) {
        return { raw, label: `${month}月${day}日`, due, start, end }
      }
    }
  }
  return null
}

const PRIORITY_PATTERN = /(?<![A-Za-z0-9])(P[0-3])(?![A-Za-z0-9])|(紧急|高优|重要)/gi

function matchPriority(text: string, dateRange?: { start: number; end: number } | null): TodoQuickNlpPriorityMatch | null {
  PRIORITY_PATTERN.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = PRIORITY_PATTERN.exec(text)) !== null) {
    const raw = match[0]
    const start = match.index
    const end = start + raw.length
    if (dateRange && start < dateRange.end && end > dateRange.start) continue
    const code = match[1]?.toUpperCase() as Priority | undefined
    if (code) {
      return { raw, label: code, priority: code, start, end }
    }
    const keyword = match[2]
    if (keyword === '紧急') return { raw, label: 'P0', priority: 'P0', start, end }
    if (keyword === '高优' || keyword === '重要') return { raw, label: 'P1', priority: 'P1', start, end }
  }
  return null
}

function stripRanges(text: string, ranges: { start: number; end: number }[]): string {
  if (!ranges.length) return text.trim()
  const sorted = [...ranges].sort((a, b) => a.start - b.start)
  let out = ''
  let cursor = 0
  for (const range of sorted) {
    if (range.start > cursor) out += text.slice(cursor, range.start)
    cursor = Math.max(cursor, range.end)
  }
  if (cursor < text.length) out += text.slice(cursor)
  return out.replace(/\s{2,}/g, ' ').trim()
}

/**
 * 轻量实时自然语言解析：识别日期词与优先级词，并支持按单项撤销。
 * 被撤销的关键词回归普通标题文本，不再从提交标题中剥离。
 */
export function parseTodoQuickNlp(
  text: string,
  today: string,
  dismissed?: TodoQuickNlpDismissed,
): TodoQuickNlpResult {
  const trimmed = text.trim()
  if (!trimmed) return { date: null, priority: null, cleanedTitle: '' }
  const base = parseBaseDate(today)
  const rawDate = base ? matchDate(text, base, today) : null
  const date = rawDate && dismissed?.dateRaw === rawDate.raw ? null : rawDate
  const rawPriority = matchPriority(text, rawDate)
  const priority = rawPriority && dismissed?.priorityRaw === rawPriority.raw ? null : rawPriority
  const ranges: { start: number; end: number }[] = []
  if (date) ranges.push({ start: date.start, end: date.end })
  if (priority) ranges.push({ start: priority.start, end: priority.end })
  const cleaned = stripRanges(text, ranges)
  return {
    date,
    priority,
    cleanedTitle: cleaned || trimmed,
  }
}
