import { workWeekForDate, type AlternateWorkWeekSchedule } from './workSchedule'

export type TimeAnchorKind = 'node' | 'deadline'
export type TimeAnchorTone = 'amber' | 'indigo' | 'mint' | 'violet'
export type TimeAnchorSchedule = 'workday' | 'daily' | 'custom'
export type IsoWeekday = 1 | 2 | 3 | 4 | 5 | 6 | 7

export interface TimeAnchor {
  id: string
  title: string
  /** HH:mm（00:00–23:59，北京时间墙上时间） */
  time: string
  kind: TimeAnchorKind
  tone: TimeAnchorTone
  schedule: TimeAnchorSchedule
  /** ISO 星期整数：1=周一 .. 7=周日 */
  customDays: IsoWeekday[]
  enabled: boolean
}

export interface TimeAnchorsConfig {
  version: 1
  enabled: boolean
  respectHolidayAndWorkWeek: boolean
  silenceOnLeave: boolean
  anchors: TimeAnchor[]
  /** anchorId -> "YYYY-MM-DD"（固定北京时间 Asia/Shanghai） */
  dismissed: Record<string, string>
}

export type TimeAnchorPhase = 'static' | 'calm' | 'approaching' | 'arrived' | 'passed-node' | 'overtime'

export interface TimeAnchorPhaseResult {
  phase: TimeAnchorPhase
  suffix: string
  /** 周视图等窄列模式使用的更紧凑尾缀（如「· 到线」「· 到点」）。 */
  compactSuffix: string
  lineOpacity: number
  pillOpacity: number
  isSolid: boolean
  hasSurface: boolean
  useActiveLine: boolean
  twilightArrived: boolean
}

export interface AnchorHolidayHint {
  date: string
  category?: string
  dayType?: string
}

export interface DayAnchorContext {
  dateIso: string
  todayIso: string
  holidays?: ReadonlyArray<AnchorHolidayHint>
  workSchedule?: AlternateWorkWeekSchedule | null
  attendanceStatus?: string
  isOwner?: boolean
  localVisible?: boolean
}

export interface TimelineAnchorLayoutItem {
  anchor: TimeAnchor
  minutes: number
  topPx: number
  pillTopPx: number
  offsetX: number
  offsetY: number
  overlapsEvent: boolean
  phase: TimeAnchorPhaseResult
}

export interface TimelineAnchorTwilight {
  anchor: TimeAnchor
  topPx: number
  arrived: boolean
  tone: TimeAnchorTone
}

export interface TimelineAnchorLayout {
  earlyAnchors: TimeAnchor[]
  twilight: TimelineAnchorTwilight | null
  items: TimelineAnchorLayoutItem[]
}

export const TIME_ANCHORS_PREFERENCE_KEY = 'calendar-time-anchors-v1'
export const TIME_ANCHORS_MAX_COUNT = 5
export const TIME_ANCHORS_MAX_TITLE_LENGTH = 12
export const TIME_ANCHORS_DISMISSED_TTL_DAYS = 7

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/
const HHMM_RE = /^([01]\d|2[0-3]):([0-5]\d)$/
const DAY_MS = 24 * 60 * 60 * 1000
const VALID_KINDS = new Set<TimeAnchorKind>(['node', 'deadline'])
const VALID_TONES = new Set<TimeAnchorTone>(['amber', 'indigo', 'mint', 'violet'])
const VALID_SCHEDULES = new Set<TimeAnchorSchedule>(['workday', 'daily', 'custom'])

export const ISO_WEEKDAY_LABELS: ReadonlyArray<{ value: IsoWeekday; short: string; label: string }> = [
  { value: 1, short: '一', label: '周一' },
  { value: 2, short: '二', label: '周二' },
  { value: 3, short: '三', label: '周三' },
  { value: 4, short: '四', label: '周四' },
  { value: 5, short: '五', label: '周五' },
  { value: 6, short: '六', label: '周六' },
  { value: 7, short: '日', label: '周日' },
]

export const TIME_ANCHOR_TONES: ReadonlyArray<{ value: TimeAnchorTone; label: string; tokenPrefix: string }> = [
  { value: 'amber', label: '暖琥珀', tokenPrefix: '--wao-anchor-ddl' },
  { value: 'indigo', label: '静谧靛蓝', tokenPrefix: '--wao-anchor-node' },
  { value: 'mint', label: '柔青绿', tokenPrefix: '--wao-anchor-mint' },
  { value: 'violet', label: '浅暮紫', tokenPrefix: '--wao-anchor-violet' },
]

export function anchorToneTokenPrefix(tone: TimeAnchorTone): string {
  switch (tone) {
    case 'amber':
      return '--wao-anchor-ddl'
    case 'mint':
      return '--wao-anchor-mint'
    case 'violet':
      return '--wao-anchor-violet'
    case 'indigo':
    default:
      return '--wao-anchor-node'
  }
}

export function anchorToneCssVars(tone: TimeAnchorTone): Record<string, string> {
  const prefix = anchorToneTokenPrefix(tone)
  return {
    '--anchor-line': `var(${prefix}-line)`,
    '--anchor-line-active': `var(${prefix}-line-active)`,
    '--anchor-text': `var(${prefix}-text)`,
    '--anchor-pill-bg': `var(${prefix}-pill-bg)`,
    '--anchor-pill-border': `var(${prefix}-pill-border)`,
    '--anchor-twilight': `var(${prefix}-twilight)`,
    '--anchor-twilight-edge': `var(${prefix}-twilight-edge)`,
  }
}

export function defaultTimeAnchorsConfig(): TimeAnchorsConfig {
  return {
    version: 1,
    enabled: false,
    respectHolidayAndWorkWeek: true,
    silenceOnLeave: true,
    anchors: [],
    dismissed: {},
  }
}

export function recommendedTimeAnchors(): TimeAnchor[] {
  return [
    {
      id: 'leave-home',
      title: '最晚出门',
      time: '09:30',
      kind: 'node',
      tone: 'indigo',
      schedule: 'workday',
      customDays: [1, 2, 3, 4, 5],
      enabled: true,
    },
    {
      id: 'off-work-ddl',
      title: '下班 DDL',
      time: '22:00',
      kind: 'deadline',
      tone: 'amber',
      schedule: 'workday',
      customDays: [1, 2, 3, 4, 5],
      enabled: true,
    },
  ]
}

export function quickSuggestionTimeAnchors(): TimeAnchor[] {
  return [
    {
      id: 'lunch-end',
      title: '午休收尾',
      time: '13:30',
      kind: 'node',
      tone: 'mint',
      schedule: 'workday',
      customDays: [1, 2, 3, 4, 5],
      enabled: true,
    },
    {
      id: 'night-stop',
      title: '晚间停工',
      time: '23:00',
      kind: 'deadline',
      tone: 'violet',
      schedule: 'daily',
      customDays: [1, 2, 3, 4, 5, 6, 7],
      enabled: true,
    },
  ]
}

export function cloneTimeAnchorsConfig(config: TimeAnchorsConfig): TimeAnchorsConfig {
  return {
    version: 1,
    enabled: config.enabled,
    respectHolidayAndWorkWeek: config.respectHolidayAndWorkWeek,
    silenceOnLeave: config.silenceOnLeave,
    anchors: config.anchors.map((a) => ({ ...a, customDays: [...a.customDays] })),
    dismissed: { ...config.dismissed },
  }
}

export function parseTimeMinutes(time: string): number | null {
  const match = HHMM_RE.exec(time.trim())
  if (!match) return null
  return Number(match[1]) * 60 + Number(match[2])
}

export function epochDayOfIso(dateIso: string): number | null {
  if (!ISO_DATE_RE.test(dateIso)) return null
  const [year, month, day] = dateIso.split('-').map(Number)
  const ts = Date.UTC(year!, month! - 1, day!)
  const date = new Date(ts)
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month! - 1 || date.getUTCDate() !== day) {
    return null
  }
  return Math.floor(ts / DAY_MS)
}

/** ISO 星期：1=周一 .. 7=周日 */
export function isoWeekdayOfDate(dateIso: string): IsoWeekday | null {
  const day = epochDayOfIso(dateIso)
  if (day == null) return null
  const utcDay = new Date(day * DAY_MS).getUTCDay()
  return (utcDay === 0 ? 7 : utcDay) as IsoWeekday
}

export function normalizeCustomDays(days: unknown): IsoWeekday[] {
  if (!Array.isArray(days)) return [1, 2, 3, 4, 5]
  const unique = new Set<IsoWeekday>()
  for (const raw of days) {
    const num = typeof raw === 'number' ? Math.trunc(raw) : Number.NaN
    if (num >= 1 && num <= 7) unique.add(num as IsoWeekday)
  }
  return Array.from(unique).sort((a, b) => a - b)
}

/** 自动清理 7 天之前的 dismissed 过期条目（按北京时间 YYYY-MM-DD 比较）。 */
export function pruneDismissedDates(
  dismissed: Record<string, string>,
  todayIso: string,
  maxAgeDays = TIME_ANCHORS_DISMISSED_TTL_DAYS,
): Record<string, string> {
  const todayDay = epochDayOfIso(todayIso)
  const out: Record<string, string> = {}
  for (const [id, dateIso] of Object.entries(dismissed)) {
    if (!id || typeof dateIso !== 'string') continue
    const entryDay = epochDayOfIso(dateIso)
    if (entryDay == null) continue
    if (todayDay != null && todayDay - entryDay > maxAgeDays) continue
    out[id] = dateIso
  }
  return out
}

export function sortTimeAnchors(anchors: ReadonlyArray<TimeAnchor>): TimeAnchor[] {
  return [...anchors].sort((a, b) => {
    const am = parseTimeMinutes(a.time) ?? 24 * 60
    const bm = parseTimeMinutes(b.time) ?? 24 * 60
    return am - bm
  })
}

export function defaultToneForKind(kind: TimeAnchorKind): TimeAnchorTone {
  return kind === 'deadline' ? 'amber' : 'indigo'
}

export function parseTimeAnchorsConfig(raw: string, todayIso?: string): TimeAnchorsConfig | null {
  if (!raw || !raw.trim()) return null
  try {
    const parsed = JSON.parse(raw) as Partial<TimeAnchorsConfig> | null
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
    if (parsed.version !== undefined && parsed.version !== 1) return null

    const anchors: TimeAnchor[] = []
    if (Array.isArray(parsed.anchors)) {
      const seenIds = new Set<string>()
      for (const item of parsed.anchors.slice(0, TIME_ANCHORS_MAX_COUNT)) {
        if (!item || typeof item !== 'object') continue
        const rawItem = item as Partial<TimeAnchor>
        const id = typeof rawItem.id === 'string' && rawItem.id.trim() ? rawItem.id.trim() : ''
        const title = typeof rawItem.title === 'string' ? rawItem.title.trim().slice(0, TIME_ANCHORS_MAX_TITLE_LENGTH) : ''
        const time = typeof rawItem.time === 'string' && parseTimeMinutes(rawItem.time) !== null ? rawItem.time.trim() : ''
        if (!id || seenIds.has(id) || !title || !time) continue
        seenIds.add(id)
        const kind: TimeAnchorKind = VALID_KINDS.has(rawItem.kind as TimeAnchorKind) ? (rawItem.kind as TimeAnchorKind) : 'node'
        const tone: TimeAnchorTone = VALID_TONES.has(rawItem.tone as TimeAnchorTone)
          ? (rawItem.tone as TimeAnchorTone)
          : defaultToneForKind(kind)
        const schedule: TimeAnchorSchedule = VALID_SCHEDULES.has(rawItem.schedule as TimeAnchorSchedule)
          ? (rawItem.schedule as TimeAnchorSchedule)
          : 'workday'
        const customDays = normalizeCustomDays(rawItem.customDays)
        anchors.push({
          id,
          title,
          time,
          kind,
          tone,
          schedule,
          customDays: customDays.length ? customDays : [1, 2, 3, 4, 5],
          enabled: typeof rawItem.enabled === 'boolean' ? rawItem.enabled : true,
        })
      }
    }

    const rawDismissed: Record<string, string> = {}
    if (parsed.dismissed && typeof parsed.dismissed === 'object' && !Array.isArray(parsed.dismissed)) {
      for (const [k, v] of Object.entries(parsed.dismissed)) {
        if (typeof v === 'string' && epochDayOfIso(v) != null) rawDismissed[k] = v
      }
    }

    return {
      version: 1,
      enabled: typeof parsed.enabled === 'boolean' ? parsed.enabled : false,
      respectHolidayAndWorkWeek:
        typeof parsed.respectHolidayAndWorkWeek === 'boolean' ? parsed.respectHolidayAndWorkWeek : true,
      silenceOnLeave: typeof parsed.silenceOnLeave === 'boolean' ? parsed.silenceOnLeave : true,
      anchors: sortTimeAnchors(anchors),
      dismissed: todayIso ? pruneDismissedDates(rawDismissed, todayIso) : rawDismissed,
    }
  } catch {
    return null
  }
}

export function normalizeTimeAnchorsConfig(config: TimeAnchorsConfig, todayIso: string): TimeAnchorsConfig {
  const anchors = sortTimeAnchors(
    config.anchors.slice(0, TIME_ANCHORS_MAX_COUNT).map((anchor) => {
      const kind: TimeAnchorKind = VALID_KINDS.has(anchor.kind) ? anchor.kind : 'node'
      const tone: TimeAnchorTone = VALID_TONES.has(anchor.tone) ? anchor.tone : defaultToneForKind(kind)
      const schedule: TimeAnchorSchedule = VALID_SCHEDULES.has(anchor.schedule) ? anchor.schedule : 'workday'
      const customDays = normalizeCustomDays(anchor.customDays)
      return {
        id: anchor.id.trim(),
        title: anchor.title.trim(),
        time: anchor.time.trim(),
        kind,
        tone,
        schedule,
        customDays: schedule === 'custom' ? customDays : customDays.length ? customDays : [1, 2, 3, 4, 5],
        enabled: Boolean(anchor.enabled),
      }
    }),
  )
  const validIds = new Set(anchors.map((a) => a.id))
  const pruned = pruneDismissedDates(config.dismissed, todayIso)
  const filteredDismissed: Record<string, string> = {}
  for (const [id, dateIso] of Object.entries(pruned)) {
    if (validIds.has(id)) filteredDismissed[id] = dateIso
  }
  return {
    version: 1,
    enabled: Boolean(config.enabled),
    respectHolidayAndWorkWeek: Boolean(config.respectHolidayAndWorkWeek),
    silenceOnLeave: Boolean(config.silenceOnLeave),
    anchors,
    dismissed: filteredDismissed,
  }
}

export function serializeTimeAnchorsConfig(config: TimeAnchorsConfig, todayIso: string): string {
  return JSON.stringify(normalizeTimeAnchorsConfig(config, todayIso))
}

function effectiveDaySet(anchor: Pick<TimeAnchor, 'schedule' | 'customDays'>): Set<IsoWeekday> {
  if (anchor.schedule === 'daily') return new Set<IsoWeekday>([1, 2, 3, 4, 5, 6, 7])
  if (anchor.schedule === 'workday') return new Set<IsoWeekday>([1, 2, 3, 4, 5])
  return new Set<IsoWeekday>(normalizeCustomDays(anchor.customDays))
}

export function anchorSchedulesOverlap(
  a: Pick<TimeAnchor, 'schedule' | 'customDays'>,
  b: Pick<TimeAnchor, 'schedule' | 'customDays'>,
): boolean {
  const daysA = effectiveDaySet(a)
  const daysB = effectiveDaySet(b)
  for (const day of daysA) {
    if (daysB.has(day)) return true
  }
  return false
}

export interface TimeAnchorsValidationResult {
  valid: boolean
  globalError: string
  fieldErrors: Record<string, { title?: string; time?: string; customDays?: string }>
}

export function validateTimeAnchorsConfig(config: TimeAnchorsConfig): TimeAnchorsValidationResult {
  const fieldErrors: Record<string, { title?: string; time?: string; customDays?: string }> = {}
  let globalError = ''

  if (config.anchors.length > TIME_ANCHORS_MAX_COUNT) {
    globalError = `最多设置 ${TIME_ANCHORS_MAX_COUNT} 个时间锚点，保持时间轴清爽`
  }

  const setFieldError = (id: string, field: 'title' | 'time' | 'customDays', message: string) => {
    if (!fieldErrors[id]) fieldErrors[id] = {}
    if (!fieldErrors[id]![field]) fieldErrors[id]![field] = message
  }

  for (const anchor of config.anchors) {
    const title = anchor.title.trim()
    if (!title) {
      setFieldError(anchor.id, 'title', '请输入锚点名称')
    } else if ([...title].length > TIME_ANCHORS_MAX_TITLE_LENGTH) {
      setFieldError(anchor.id, 'title', `名称最多 ${TIME_ANCHORS_MAX_TITLE_LENGTH} 个字`)
    }

    if (parseTimeMinutes(anchor.time) === null) {
      setFieldError(anchor.id, 'time', '请输入有效时刻（00:00–23:59）')
    }

    if (anchor.schedule === 'custom' && normalizeCustomDays(anchor.customDays).length === 0) {
      setFieldError(anchor.id, 'customDays', '请至少选择一天')
    }
  }

  // 禁止「同分钟 + 生效日重叠」重复
  for (let i = 0; i < config.anchors.length; i++) {
    const current = config.anchors[i]!
    const currentMin = parseTimeMinutes(current.time)
    if (currentMin === null) continue
    for (let j = i + 1; j < config.anchors.length; j++) {
      const other = config.anchors[j]!
      const otherMin = parseTimeMinutes(other.time)
      if (otherMin === null || otherMin !== currentMin) continue
      if (anchorSchedulesOverlap(current, other)) {
        const msg = `已有锚点设在 ${current.time.trim()}，请调整时间避免重叠`
        setFieldError(other.id, 'time', msg)
      }
    }
  }

  const hasFieldError = Object.keys(fieldErrors).length > 0
  return {
    valid: !globalError && !hasFieldError,
    globalError,
    fieldErrors,
  }
}

/** 严格按 7 大豁免优先级判定某天是否为工作日。 */
export function isWorkdayForAnchorDate(
  dateIso: string,
  respectHolidayAndWorkWeek: boolean,
  holidays?: ReadonlyArray<AnchorHolidayHint>,
  workSchedule?: AlternateWorkWeekSchedule | null,
): boolean {
  const dow = isoWeekdayOfDate(dateIso)
  if (dow == null) return false

  if (respectHolidayAndWorkWeek) {
    // 优先级 3：法定节假日与调休（仅识别中国法定调休 DAY_OFF / ADJUSTED_WORKDAY）
    const chinaRule = holidays?.find(
      (event) =>
        event.date === dateIso &&
        (!event.category || event.category === 'CHINA') &&
        (event.dayType === 'DAY_OFF' || event.dayType === 'ADJUSTED_WORKDAY'),
    )
    if (chinaRule?.dayType === 'DAY_OFF') return false
    if (chinaRule?.dayType === 'ADJUSTED_WORKDAY') return true

    // 优先级 4：大小周（大周周日生效，小周双休隐藏）
    if (workSchedule?.enabled) {
      if (dow <= 5) return true
      if (dow === 6) return false
      return workWeekForDate(dateIso, workSchedule)?.type === 'big'
    }
  }

  // 优先级 5：普通周末（周一至周五生效，周六日隐藏）
  return dow <= 5
}

/** 判定单条锚点在某日期是否应显示（严格遵循 7 大状态豁免优先级）。 */
export function isAnchorActiveOnDate(
  anchor: TimeAnchor,
  config: TimeAnchorsConfig,
  ctx: DayAnchorContext,
): boolean {
  if (ctx.isOwner === false || ctx.localVisible === false) return false
  if (!config.enabled || !anchor.enabled) return false

  // 优先级 1：今天先忽略（最高优先级，覆盖一切规则）
  if (config.dismissed[anchor.id] === ctx.dateIso) return false

  if (anchor.schedule === 'daily') return true
  if (anchor.schedule === 'custom') {
    const dow = isoWeekdayOfDate(ctx.dateIso)
    return dow != null && normalizeCustomDays(anchor.customDays).includes(dow)
  }

  // 以下仅作用于 workday 锚点
  // 优先级 2：Moka 请假静默
  if (config.silenceOnLeave && ctx.attendanceStatus === 'leave') return false

  // 优先级 3–5：法定节假日 > 大小周 > 普通周末
  return isWorkdayForAnchorDate(
    ctx.dateIso,
    config.respectHolidayAndWorkWeek,
    ctx.holidays,
    ctx.workSchedule,
  )
}

/** 返回某日期全部活跃时间锚点（按时刻自动升序）。 */
export function activeAnchorsForDate(
  config: TimeAnchorsConfig,
  ctx: DayAnchorContext,
): TimeAnchor[] {
  if (ctx.isOwner === false || ctx.localVisible === false || !config.enabled) return []
  return sortTimeAnchors(config.anchors.filter((anchor) => isAnchorActiveOnDate(anchor, config, ctx)))
}

/** 返回今天被「今天先忽略」隐藏的锚点列表。 */
export function dismissedAnchorsForDate(config: TimeAnchorsConfig, dateIso: string): TimeAnchor[] {
  return config.anchors.filter((anchor) => config.dismissed[anchor.id] === dateIso)
}

/** 4 阶段弱感知状态机（仅对 today 生效；历史/未来日期始终保持安静静态参考线 opacity ~0.42）。 */
export function evaluateAnchorPhase(
  anchor: TimeAnchor,
  nowMinutes: number,
  isToday: boolean,
): TimeAnchorPhaseResult {
  if (!isToday) {
    return {
      phase: 'static',
      suffix: '',
      compactSuffix: '',
      lineOpacity: 0.42,
      pillOpacity: 0.56,
      isSolid: false,
      hasSurface: false,
      useActiveLine: false,
      twilightArrived: false,
    }
  }

  const anchorMin = parseTimeMinutes(anchor.time) ?? 0
  const diff = nowMinutes - anchorMin

  // ① 平时态：now < T - 30m
  if (diff < -30) {
    return {
      phase: 'calm',
      suffix: '',
      compactSuffix: '',
      lineOpacity: anchor.kind === 'deadline' ? 0.42 : 0.38,
      pillOpacity: anchor.kind === 'deadline' ? 0.65 : 0.62,
      isSolid: false,
      hasSurface: false,
      useActiveLine: false,
      twilightArrived: false,
    }
  }

  // ② 临近态：T - 30m <= now < T
  if (diff < 0) {
    const left = -diff
    return {
      phase: 'approaching',
      suffix: `· ${left}m`,
      compactSuffix: `· ${left}m`,
      lineOpacity: anchor.kind === 'deadline' ? 0.82 : 0.75,
      pillOpacity: 1,
      isSolid: false,
      hasSurface: true,
      useActiveLine: true,
      twilightArrived: false,
    }
  }

  // ③ 到达态：T <= now <= T + 15m
  if (diff <= 15) {
    const suffix =
      anchor.kind === 'deadline'
        ? anchor.title.includes('下班')
          ? '· 已到下班线'
          : '· 已到线'
        : anchor.title.includes('出门')
          ? '· 该出门了'
          : '· 已到时刻'
    return {
      phase: 'arrived',
      suffix,
      compactSuffix: anchor.kind === 'deadline' ? '· 到线' : '· 到点',
      lineOpacity: 0.92,
      pillOpacity: 1,
      isSolid: true,
      hasSurface: true,
      useActiveLine: true,
      twilightArrived: anchor.kind === 'deadline',
    }
  }

  // ④ 已过 / 超时态：now > T + 15m
  if (anchor.kind === 'node') {
    return {
      phase: 'passed-node',
      suffix: '',
      compactSuffix: '',
      lineOpacity: 0.28,
      pillOpacity: 0.42,
      isSolid: false,
      hasSurface: false,
      useActiveLine: false,
      twilightArrived: false,
    }
  }

  const over = diff >= 120 ? `+${Math.floor(diff / 60)}h` : `+${diff}m`
  return {
    phase: 'overtime',
    suffix: `· ${over}`,
    compactSuffix: `· ${over}`,
    lineOpacity: 0.65,
    pillOpacity: 0.92,
    isSolid: false,
    hasSurface: true,
    useActiveLine: false,
    twilightArrived: true,
  }
}

export function earliestActiveDeadlineAnchor(anchors: ReadonlyArray<TimeAnchor>): TimeAnchor | null {
  const sorted = sortTimeAnchors(anchors)
  return sorted.find((anchor) => anchor.kind === 'deadline') ?? null
}

export interface TimelineAnchorLayoutOptions {
  hourPx: number
  timelineStartMin: number
  timelineEndMin: number
  isToday: boolean
  nowMinutes: number
  showNowLine: boolean
  /** 周视图等窄列模式：禁止横向左移穿入邻列，改为垂直安全避让并让位重叠日程文字。 */
  compactColumn?: boolean
  /** 当日可见时间日程的分钟区间，用于窄列让位避免压盖日程标题与时间文字。 */
  occupiedRanges?: ReadonlyArray<{ startMin: number; endMin: number }>
}

const NOW_LINE_AVOID_MINUTES = 12
const NOW_LINE_DIRECT_MINUTES = 4
const NOW_LINE_SHIFT_X = -56
const ADJACENT_ANCHOR_MIN_MINUTES = 25
const ADJACENT_ANCHOR_MIN_PX = 22

/**
 * 计算日/周时间轴某一列的时间锚点布局：
 * - 00:00–06:59 折叠到 07:00 顶部芯片
 * - 同日多条底线型仅从最早活跃底线铺设一层暮色区（严禁双层叠黑）
 * - 与 .now-line 距 ±12m 自动左移避让（正中重合时附加垂直错位）
 * - 相邻锚点距 < 25m 或 < 22px 时后一条微标签轻量下移
 */
export function computeTimelineAnchorLayout(
  dayAnchors: ReadonlyArray<TimeAnchor>,
  options: TimelineAnchorLayoutOptions,
): TimelineAnchorLayout {
  const sorted = sortTimeAnchors(dayAnchors)
  const earlyAnchors: TimeAnchor[] = []
  const visible: Array<{ anchor: TimeAnchor; minutes: number }> = []

  const minuteToTop = (min: number) => Math.round(((min - options.timelineStartMin) * options.hourPx) / 60)
  const totalHeightPx = Math.round(((options.timelineEndMin - options.timelineStartMin) * options.hourPx) / 60)

  for (const anchor of sorted) {
    const mins = parseTimeMinutes(anchor.time)
    if (mins === null) continue
    if (mins < options.timelineStartMin) {
      earlyAnchors.push(anchor)
    } else if (mins <= options.timelineEndMin) {
      visible.push({ anchor, minutes: mins })
    }
  }

  // 多底线规则：仅从当日最早活跃底线开始铺设一层暮色区
  const earliestDDL = earliestActiveDeadlineAnchor(sorted)
  let twilight: TimelineAnchorTwilight | null = null
  if (earliestDDL) {
    const ddlMin = parseTimeMinutes(earliestDDL.time)
    if (ddlMin !== null && ddlMin < options.timelineEndMin) {
      const topPx = Math.max(0, minuteToTop(Math.max(options.timelineStartMin, ddlMin)))
      const ddlPhase = evaluateAnchorPhase(earliestDDL, options.nowMinutes, options.isToday)
      twilight = {
        anchor: earliestDDL,
        topPx,
        arrived: ddlPhase.twilightArrived,
        tone: earliestDDL.tone,
      }
    }
  }

  const items: TimelineAnchorLayoutItem[] = []
  let prevMin: number | null = null
  let prevPillTopPx: number | null = null

  for (const entry of visible) {
    const topPx = minuteToTop(entry.minutes)
    const phase = evaluateAnchorPhase(entry.anchor, options.nowMinutes, options.isToday)

    let offsetX = 0
    let pillTopPx = topPx
    const overlappingEvent = (options.occupiedRanges ?? []).find(
      (range) => entry.minutes >= range.startMin - 8 && entry.minutes <= range.endMin + 4,
    )

    if (options.compactColumn) {
      // 周视图窄列：绝不向左偏移（offsetX 恒为 0，杜绝穿入左侧邻列）；优先垂直错位避让日程文字与红线
      const nearNowLine =
        options.isToday &&
        options.showNowLine &&
        Math.abs(options.nowMinutes - entry.minutes) <= NOW_LINE_AVOID_MINUTES

      if (overlappingEvent) {
        const cardTopPx = minuteToTop(Math.max(options.timelineStartMin, overlappingEvent.startMin))
        const cardBottomPx = minuteToTop(Math.min(options.timelineEndMin, overlappingEvent.endMin))
        const belowCardPx = cardBottomPx + 10
        if (cardBottomPx - topPx <= 32 && belowCardPx <= totalHeightPx - 12) {
          // 日程卡刚好跨过锚点（如 21:30–22:30 跨 22:00）：让位到卡片底缘下方，零遮挡标题与时间文字
          pillTopPx = Math.max(topPx + 16, belowCardPx)
        } else if (topPx < cardTopPx + 34 && topPx + 18 <= totalHeightPx - 12) {
          // 超长日程的顶部标题/时间安全区内：向下轻移避让文字
          pillTopPx = Math.min(totalHeightPx - 12, Math.max(topPx + 16, cardTopPx + 38))
        } else if (nearNowLine) {
          pillTopPx = topPx + 16 <= totalHeightPx - 12 ? topPx + 16 : Math.max(12, topPx - 16)
        }
      } else if (nearNowLine) {
        // .now-line 的时间戳位于红线上方，向下错位 16px 即可同时避开红线与时间戳
        pillTopPx = topPx + 16 <= totalHeightPx - 12 ? topPx + 16 : Math.max(12, topPx - 16)
      }
    } else if (options.isToday && options.showNowLine) {
      // 日视图宽列：与 .now-line 距 ±12m 平滑左移避让，正中重合附加垂直错位
      const dist = Math.abs(options.nowMinutes - entry.minutes)
      if (dist <= NOW_LINE_AVOID_MINUTES) {
        offsetX = NOW_LINE_SHIFT_X
        if (dist <= NOW_LINE_DIRECT_MINUTES) {
          const nudge = options.nowMinutes >= entry.minutes ? -14 : 14
          pillTopPx = Math.max(12, Math.min(totalHeightPx - 12, topPx + nudge))
        }
      }
    }

    // 相邻锚点避让（< 25m 或 < 22px 时后一条下移）
    if (prevMin !== null && prevPillTopPx !== null) {
      const minGap = entry.minutes - prevMin
      const pxGap = pillTopPx - prevPillTopPx
      if ((minGap < ADJACENT_ANCHOR_MIN_MINUTES || pxGap < ADJACENT_ANCHOR_MIN_PX) && pxGap < ADJACENT_ANCHOR_MIN_PX) {
        pillTopPx = Math.min(totalHeightPx - 10, prevPillTopPx + ADJACENT_ANCHOR_MIN_PX)
      }
    }

    items.push({
      anchor: entry.anchor,
      minutes: entry.minutes,
      topPx,
      pillTopPx,
      offsetX,
      offsetY: pillTopPx - topPx,
      overlapsEvent: Boolean(overlappingEvent),
      phase,
    })

    prevMin = entry.minutes
    prevPillTopPx = pillTopPx
  }

  return { earlyAnchors, twilight, items }
}

export function anchorScheduleSummary(anchor: Pick<TimeAnchor, 'schedule' | 'customDays'>): string {
  if (anchor.schedule === 'workday') return '工作日'
  if (anchor.schedule === 'daily') return '每天'
  const days = normalizeCustomDays(anchor.customDays)
  if (!days.length) return '未选日期'
  if (days.length === 7) return '每天'
  if (days.length === 5 && days.every((d, i) => d === i + 1)) return '周一至周五'
  if (days.length === 2 && days[0] === 6 && days[1] === 7) return '周末'
  return `周${days.map((d) => ISO_WEEKDAY_LABELS[d - 1]!.short).join('、')}`
}

export function anchorRelativeDescription(anchor: TimeAnchor, nowMinutes: number, isToday: boolean): string {
  if (!isToday) return `${anchor.time} · ${anchorScheduleSummary(anchor)}`
  const mins = parseTimeMinutes(anchor.time) ?? 0
  const diff = nowMinutes - mins
  if (diff < 0) {
    const left = -diff
    if (left >= 60) {
      const h = Math.floor(left / 60)
      const m = left % 60
      return m ? `距今还有 ${h} 小时 ${m} 分钟` : `距今还有 ${h} 小时`
    }
    return `距今还有 ${left} 分钟`
  }
  if (diff === 0) return '就是现在'
  if (diff >= 60) {
    const h = Math.floor(diff / 60)
    const m = diff % 60
    return m ? `已过去 ${h} 小时 ${m} 分钟` : `已过去 ${h} 小时`
  }
  return `已过去 ${diff} 分钟`
}

export function summarizeTimeAnchorsMenuCaption(
  config: TimeAnchorsConfig,
  loadError = '',
  loading = false,
): string {
  if (loadError) return '读取失败'
  if (loading && !config.anchors.length && !config.enabled) return ''
  if (!config.enabled || !config.anchors.length) return '未开启 · 可设下班 DDL / 出门时间'
  const active = sortTimeAnchors(config.anchors).filter((a) => a.enabled)
  if (!active.length) return `已配置 ${config.anchors.length} 项 · 当前均暂停`
  const times = active.slice(0, 3).map((a) => a.time).join(' / ')
  return `已开启 ${active.length} 项 · ${times}`
}

export function createCustomTimeAnchor(existing: ReadonlyArray<TimeAnchor>): TimeAnchor {
  const existingTimes = new Set(existing.map((a) => a.time))
  const candidates = ['18:30', '12:00', '13:30', '20:00', '21:00', '23:00', '08:30']
  const time = candidates.find((t) => !existingTimes.has(t)) ?? '19:00'
  const id = `anchor-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`
  return {
    id,
    title: '新时间锚点',
    time,
    kind: 'node',
    tone: 'indigo',
    schedule: 'workday',
    customDays: [1, 2, 3, 4, 5],
    enabled: true,
  }
}
