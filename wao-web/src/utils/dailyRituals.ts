import type { NavItemId } from '@/config/nav'
import type { Task } from '@/types'
import { personalWorkItems } from './personalWorkItems'
import { isTaskFinished } from './projectCompletion'
import { projectWorkItems } from './projectWorkItems'

export const DAILY_RITUALS_PREFERENCE_KEY = 'daily-rituals-v1'
export const DAILY_RITUALS_LOCAL_PREFIX = 'wao.dailyRituals.v1.'
export const DAILY_RITUALS_MAX_ITEMS = 5
export const DAILY_RITUALS_MAX_PREF_CHARS = 3900
export const DAILY_RITUALS_TRIGGER_DELAY_MS = 1500
export const DAILY_RITUALS_CAPSULE_AUTO_FADE_MS = 12_000
export const DAILY_RITUALS_SNOOZE_MS = 30 * 60_000
export const DAILY_RITUALS_ROUTE_DWELL_MS = 3000

export const DAILY_RITUAL_READY_EVENT = 'wao-daily-ritual-ready-checkin'
export const DAILY_RITUAL_TODO_ACTIVITY_EVENT = 'wao-daily-ritual-todo-activity'

const SHANGHAI_OFFSET_MS = 8 * 60 * 60_000
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/
const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/

export type DailyRitualTriggerMode = 'active-or-ready' | 'active' | 'ready'
export type DailyRitualTarget = '/todo' | '/notes' | '/calendar' | 'none'

export interface DailyRitualItem {
  id: string
  title: string
  message: string
  enabled: boolean
  preset?: boolean
  startTime: string
  endTime: string
  trigger: DailyRitualTriggerMode
  target: DailyRitualTarget
  workdaysOnly: boolean
}

export interface DailyRitualDayState {
  lastDoneDate?: string
  lastSkippedDate?: string
  snoozedDate?: string
  snoozedUntil?: number
  snoozeUsedDate?: string
}

export interface DailyRitualsConfig {
  version: 1
  items: DailyRitualItem[]
  states: Record<string, DailyRitualDayState>
}

export interface DailyRitualTodoSummary {
  overdue: number
  today: number
}

export const PRESET_DAILY_RITUALS: readonly DailyRitualItem[] = [
  {
    id: 'morning-todo',
    title: '晨间开工 · 整理今日 TODO',
    message: '早安，先花 2 分钟理一下今日 TODO？',
    enabled: true,
    preset: true,
    startTime: '06:00',
    endTime: '12:00',
    trigger: 'active-or-ready',
    target: '/todo',
    workdaysOnly: false,
  },
  {
    id: 'afternoon-check',
    title: '午后小憩 · 补水复核进度',
    message: '午后喝口水，顺手扫一眼下午的待办进度',
    enabled: false,
    preset: true,
    startTime: '14:00',
    endTime: '16:30',
    trigger: 'active',
    target: '/todo',
    workdaysOnly: false,
  },
  {
    id: 'evening-wrap',
    title: '晚间收工 · 复盘并清理明日 TODO',
    message: '收工前花 2 分钟复盘今天，顺手理好明日待办',
    enabled: false,
    preset: true,
    startTime: '17:30',
    endTime: '22:00',
    trigger: 'active',
    target: '/todo',
    workdaysOnly: false,
  },
] as const

const VALID_TRIGGERS = new Set<DailyRitualTriggerMode>(['active-or-ready', 'active', 'ready'])
const VALID_TARGETS = new Set<DailyRitualTarget>(['/todo', '/notes', '/calendar', 'none'])

function pad2(value: number): string {
  return String(value).padStart(2, '0')
}

function shanghaiShiftedDate(nowMs: number = Date.now()): Date {
  return new Date(nowMs + SHANGHAI_OFFSET_MS)
}

/** 严格基于 Asia/Shanghai (UTC+8) 返回 YYYY-MM-DD。 */
export function shanghaiDateString(nowMs: number = Date.now()): string {
  const d = shanghaiShiftedDate(nowMs)
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`
}

/** 严格基于 Asia/Shanghai (UTC+8) 返回当天已过分钟数 [0, 1439]。 */
export function shanghaiTimeMinutes(nowMs: number = Date.now()): number {
  const d = shanghaiShiftedDate(nowMs)
  return d.getUTCHours() * 60 + d.getUTCMinutes()
}

/** 严格基于 Asia/Shanghai (UTC+8) 返回 HH:mm。 */
export function shanghaiTimeString(nowMs: number = Date.now()): string {
  const d = shanghaiShiftedDate(nowMs)
  return `${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}`
}

/** 严格基于 Asia/Shanghai (UTC+8) 返回星期（0=周日 .. 6=周六）。 */
export function shanghaiWeekday(nowMs: number = Date.now()): number {
  return shanghaiShiftedDate(nowMs).getUTCDay()
}

/** 上海时区周一至周五视为工作日。 */
export function isShanghaiWorkday(nowMs: number = Date.now()): boolean {
  const day = shanghaiWeekday(nowMs)
  return day >= 1 && day <= 5
}

export function parseTimeMinutes(value: string): number | null {
  const match = TIME_RE.exec(value.trim())
  if (!match) return null
  return Number(match[1]) * 60 + Number(match[2])
}

export function normalizeTimeString(value: unknown, fallback: string): string {
  if (typeof value !== 'string') return fallback
  const trimmed = value.trim()
  return TIME_RE.test(trimmed) ? trimmed : fallback
}

/** 判断某分钟数是否处于 [startTime, endTime] 生效窗口内（支持跨午夜）。 */
export function isTimeInWindow(nowMinutes: number, startTime: string, endTime: string): boolean {
  const start = parseTimeMinutes(startTime)
  const end = parseTimeMinutes(endTime)
  if (start === null || end === null) return false
  if (start <= end) {
    return nowMinutes >= start && nowMinutes <= end
  }
  return nowMinutes >= start || nowMinutes <= end
}

export function createDefaultDailyRitualsConfig(): DailyRitualsConfig {
  return {
    version: 1,
    items: PRESET_DAILY_RITUALS.map((item) => ({ ...item })),
    states: {},
  }
}

export function sanitizeDailyRitualItem(raw: unknown, fallbackId: string): DailyRitualItem | null {
  if (!raw || typeof raw !== 'object') return null
  const obj = raw as Record<string, unknown>
  const idRaw = typeof obj.id === 'string' && obj.id.trim() ? obj.id.trim().slice(0, 48) : fallbackId
  const title = typeof obj.title === 'string' ? obj.title.trim().slice(0, 40) : ''
  const message = typeof obj.message === 'string' ? obj.message.trim().slice(0, 80) : ''
  if (!title) return null
  const trigger: DailyRitualTriggerMode = VALID_TRIGGERS.has(obj.trigger as DailyRitualTriggerMode)
    ? (obj.trigger as DailyRitualTriggerMode)
    : 'active'
  const target: DailyRitualTarget = VALID_TARGETS.has(obj.target as DailyRitualTarget)
    ? (obj.target as DailyRitualTarget)
    : '/todo'
  return {
    id: idRaw,
    title,
    message: message || title,
    enabled: Boolean(obj.enabled),
    ...(obj.preset ? { preset: true } : {}),
    startTime: normalizeTimeString(obj.startTime, '06:00'),
    endTime: normalizeTimeString(obj.endTime, '12:00'),
    trigger,
    target,
    workdaysOnly: Boolean(obj.workdaysOnly),
  }
}

function sanitizeDayState(raw: unknown): DailyRitualDayState | null {
  if (!raw || typeof raw !== 'object') return null
  const obj = raw as Record<string, unknown>
  const next: DailyRitualDayState = {}
  if (typeof obj.lastDoneDate === 'string' && DATE_RE.test(obj.lastDoneDate)) {
    next.lastDoneDate = obj.lastDoneDate
  }
  if (typeof obj.lastSkippedDate === 'string' && DATE_RE.test(obj.lastSkippedDate)) {
    next.lastSkippedDate = obj.lastSkippedDate
  }
  if (typeof obj.snoozedDate === 'string' && DATE_RE.test(obj.snoozedDate)) {
    next.snoozedDate = obj.snoozedDate
  }
  if (typeof obj.snoozedUntil === 'number' && Number.isFinite(obj.snoozedUntil) && obj.snoozedUntil > 0) {
    next.snoozedUntil = Math.floor(obj.snoozedUntil)
  }
  if (typeof obj.snoozeUsedDate === 'string' && DATE_RE.test(obj.snoozeUsedDate)) {
    next.snoozeUsedDate = obj.snoozeUsedDate
  }
  return Object.keys(next).length ? next : null
}

export function decodeDailyRitualsConfig(raw: string | null | undefined): DailyRitualsConfig {
  if (!raw || !raw.trim()) return createDefaultDailyRitualsConfig()
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>
    if (!parsed || typeof parsed !== 'object') return createDefaultDailyRitualsConfig()
    const seen = new Set<string>()
    const rawItems = Array.isArray(parsed.items) ? parsed.items : []
    const items: DailyRitualItem[] = []
    for (let i = 0; i < rawItems.length && items.length < DAILY_RITUALS_MAX_ITEMS; i++) {
      const sanitized = sanitizeDailyRitualItem(rawItems[i], `custom-${i + 1}`)
      if (!sanitized || seen.has(sanitized.id)) continue
      seen.add(sanitized.id)
      items.push(sanitized)
    }
    const finalItems = items.length ? items : PRESET_DAILY_RITUALS.map((item) => ({ ...item }))
    const validIds = new Set(finalItems.map((item) => item.id))
    const rawStates =
      parsed.states && typeof parsed.states === 'object'
        ? (parsed.states as Record<string, unknown>)
        : {}
    const states: Record<string, DailyRitualDayState> = {}
    for (const [id, entry] of Object.entries(rawStates)) {
      if (!validIds.has(id)) continue
      const clean = sanitizeDayState(entry)
      if (clean) states[id] = clean
    }
    return { version: 1, items: finalItems, states }
  } catch {
    return createDefaultDailyRitualsConfig()
  }
}

/** 序列化成员偏好 JSON，裁剪过期的延后记录与孤立状态，严格保证长度 < 4000 字符。 */
export function encodeDailyRitualsConfig(
  config: DailyRitualsConfig,
  todayDate: string = shanghaiDateString(),
): string {
  const items = config.items.slice(0, DAILY_RITUALS_MAX_ITEMS).map((item) => ({
    id: item.id.slice(0, 48),
    title: item.title.trim().slice(0, 40),
    message: (item.message.trim() || item.title.trim()).slice(0, 80),
    enabled: Boolean(item.enabled),
    ...(item.preset ? { preset: true } : {}),
    startTime: normalizeTimeString(item.startTime, '06:00'),
    endTime: normalizeTimeString(item.endTime, '12:00'),
    trigger: VALID_TRIGGERS.has(item.trigger) ? item.trigger : 'active',
    target: VALID_TARGETS.has(item.target) ? item.target : '/todo',
    workdaysOnly: Boolean(item.workdaysOnly),
  }))
  const validIds = new Set(items.map((item) => item.id))
  const states: Record<string, DailyRitualDayState> = {}
  for (const [id, entry] of Object.entries(config.states ?? {})) {
    if (!validIds.has(id) || !entry) continue
    const compact: DailyRitualDayState = {}
    if (entry.lastDoneDate && DATE_RE.test(entry.lastDoneDate) && entry.lastDoneDate >= todayDate) {
      compact.lastDoneDate = entry.lastDoneDate
    }
    if (entry.lastSkippedDate && DATE_RE.test(entry.lastSkippedDate) && entry.lastSkippedDate >= todayDate) {
      compact.lastSkippedDate = entry.lastSkippedDate
    }
    if (entry.snoozedDate === todayDate && typeof entry.snoozedUntil === 'number' && entry.snoozedUntil > 0) {
      compact.snoozedDate = todayDate
      compact.snoozedUntil = Math.floor(entry.snoozedUntil)
    }
    if (entry.snoozeUsedDate === todayDate) {
      compact.snoozeUsedDate = todayDate
    }
    if (Object.keys(compact).length) states[id] = compact
  }
  const payload: DailyRitualsConfig = { version: 1, items, states }
  const json = JSON.stringify(payload)
  if (json.length <= DAILY_RITUALS_MAX_PREF_CHARS) return json
  // 极端兜底：仅保留今日最新日期状态并截断文案，绝不超出后端 4000 字符上限
  const trimmed: DailyRitualsConfig = {
    version: 1,
    items: items.map((item) => ({
      ...item,
      title: item.title.slice(0, 28),
      message: item.message.slice(0, 48),
    })),
    states,
  }
  return JSON.stringify(trimmed).slice(0, DAILY_RITUALS_MAX_PREF_CHARS)
}

function maxDate(a?: string, b?: string): string | undefined {
  if (!a) return b
  if (!b) return a
  return a >= b ? a : b
}

/** 合并本机与远端偏好：优先合并最新完成/跳过日期，确保跨端零重复打扰。 */
export function mergeDailyRitualsConfigs(
  local: DailyRitualsConfig,
  remote: DailyRitualsConfig,
  preferLocalItems = false,
): DailyRitualsConfig {
  const items = (preferLocalItems ? local.items : remote.items).map((item) => ({ ...item }))
  const states: Record<string, DailyRitualDayState> = {}
  for (const item of items) {
    const ls = local.states[item.id]
    const rs = remote.states[item.id]
    if (!ls && !rs) continue
    const merged: DailyRitualDayState = {}
    const done = maxDate(ls?.lastDoneDate, rs?.lastDoneDate)
    const skipped = maxDate(ls?.lastSkippedDate, rs?.lastSkippedDate)
    const snoozeUsed = maxDate(ls?.snoozeUsedDate, rs?.snoozeUsedDate)
    if (done) merged.lastDoneDate = done
    if (skipped) merged.lastSkippedDate = skipped
    if (snoozeUsed) merged.snoozeUsedDate = snoozeUsed
    // 取最新的延后记录
    const lDate = ls?.snoozedDate ?? ''
    const rDate = rs?.snoozedDate ?? ''
    if (lDate > rDate && ls?.snoozedDate && ls.snoozedUntil) {
      merged.snoozedDate = ls.snoozedDate
      merged.snoozedUntil = ls.snoozedUntil
    } else if (rDate > lDate && rs?.snoozedDate && rs.snoozedUntil) {
      merged.snoozedDate = rs.snoozedDate
      merged.snoozedUntil = rs.snoozedUntil
    } else if (lDate && lDate === rDate) {
      const until = Math.max(ls?.snoozedUntil ?? 0, rs?.snoozedUntil ?? 0)
      if (until > 0) {
        merged.snoozedDate = lDate
        merged.snoozedUntil = until
      }
    }
    if (Object.keys(merged).length) states[item.id] = merged
  }
  return { version: 1, items, states }
}

export function routeMatchesRitualTarget(routePath: string, target: DailyRitualTarget): boolean {
  if (target === 'none') return false
  if (target === '/todo') return routePath === '/todo' || routePath.startsWith('/todo/')
  if (target === '/notes') return routePath === '/notes' || routePath.startsWith('/notes/')
  if (target === '/calendar') return routePath === '/calendar' || routePath.startsWith('/calendar/')
  return false
}

export function targetToNavItemId(target: DailyRitualTarget): NavItemId | null {
  if (target === '/todo') return 'todo'
  if (target === '/notes') return 'knowledge'
  if (target === '/calendar') return 'calendar'
  return null
}

export function ritualActionLabel(target: DailyRitualTarget): string {
  if (target === '/todo') return '去整理'
  if (target === '/notes') return '去小记'
  if (target === '/calendar') return '看日程'
  return '知道了'
}

export function ritualTriggerLabel(trigger: DailyRitualTriggerMode): string {
  if (trigger === 'active-or-ready') return '时段首次活跃或就位后'
  if (trigger === 'ready') return '就位打卡后'
  return '时段首次活跃'
}

export function ritualTargetLabel(target: DailyRitualTarget): string {
  if (target === '/todo') return '待办（今日视图）'
  if (target === '/notes') return '小记'
  if (target === '/calendar') return '日程'
  return '仅提示（不跳转）'
}

export function evaluateEligibleRitual(
  config: DailyRitualsConfig,
  source: 'active' | 'ready' | 'snooze-due',
  nowMs: number,
  currentRoutePath = '',
  presentedIds?: ReadonlySet<string>,
): DailyRitualItem | null {
  const today = shanghaiDateString(nowMs)
  const nowMinutes = shanghaiTimeMinutes(nowMs)
  const workday = isShanghaiWorkday(nowMs)

  for (const item of config.items) {
    if (!item.enabled) continue
    if (item.workdaysOnly && !workday) continue
    if (!isTimeInWindow(nowMinutes, item.startTime, item.endTime)) continue
    if (routeMatchesRitualTarget(currentRoutePath, item.target)) continue

    const state = config.states[item.id]
    if (state?.lastDoneDate === today) continue
    if (state?.lastSkippedDate === today) continue

    if (source === 'snooze-due') {
      if (
        state?.snoozedDate !== today ||
        typeof state.snoozedUntil !== 'number' ||
        nowMs < state.snoozedUntil
      ) {
        continue
      }
      return item
    }

    // 当日已延后且未到期时不再重复触发
    if (
      state?.snoozedDate === today &&
      typeof state.snoozedUntil === 'number' &&
      nowMs < state.snoozedUntil
    ) {
      continue
    }

    // 非延后补提时，当日已经弹出并自然退隐过的节奏不再反复弹出胶囊
    if (presentedIds?.has(item.id)) continue

    if (item.trigger === 'ready' && source !== 'ready') continue
    if (item.trigger === 'active' && source !== 'active') continue

    return item
  }

  return null
}

/** 计算个人未完成待办的「昨日遗留」与「今日」轻量数字摘要。 */
export function computePersonalTodoSummary(
  tasks: readonly Task[],
  memberId: string,
  today: string,
): DailyRitualTodoSummary {
  if (!memberId || !tasks.length) return { overdue: 0, today: 0 }
  const projected = projectWorkItems([...tasks])
  const personal = personalWorkItems(projected.items, projected.refs, memberId)
  let overdue = 0
  let todayCount = 0
  for (const task of personal) {
    if (isTaskFinished(task) || task.workItemType === 'note') continue
    const due = task.due || ''
    const scheduled = task.startAt?.slice(0, 10) || task.start || ''
    if (due && due < today) {
      overdue += 1
    } else if (due === today || scheduled === today) {
      todayCount += 1
    }
  }
  return { overdue, today: todayCount }
}

export function formatTodoSummaryLabel(summary: DailyRitualTodoSummary): string {
  const parts: string[] = []
  if (summary.overdue > 0) parts.push(`昨日遗留 ${summary.overdue}`)
  if (summary.today > 0) parts.push(`今日 ${summary.today}`)
  return parts.join(' · ')
}

function isElementVisiblyShown(node: HTMLElement): boolean {
  let current: HTMLElement | null = node
  while (current) {
    if (current.hidden || current.getAttribute('aria-hidden') === 'true') return false
    if (current.style.display === 'none' || current.style.visibility === 'hidden') return false
    if (typeof window !== 'undefined' && typeof window.getComputedStyle === 'function') {
      const style = window.getComputedStyle(current)
      if (style.display === 'none' || style.visibility === 'hidden') return false
    }
    current = current.parentElement
  }
  return true
}

/** 检测是否存在可见的全屏模态弹窗，用于在弹窗期间顺延节奏胶囊浮现。 */
export function hasBlockingFullscreenModal(doc: Document | undefined = typeof document !== 'undefined' ? document : undefined): boolean {
  if (!doc) return false
  const selectors = [
    '.settings-dialog-mask:not(.embedded)',
    '[role="dialog"][aria-modal="true"]',
    '.ant-modal-wrap',
  ]
  for (const selector of selectors) {
    const nodes = doc.querySelectorAll<HTMLElement>(selector)
    for (const node of nodes) {
      if (node.closest('.daily-ritual-host')) continue
      if (!isElementVisiblyShown(node)) continue
      return true
    }
  }
  return false
}
