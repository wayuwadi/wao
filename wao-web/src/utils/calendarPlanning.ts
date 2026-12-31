import type { TaskSchedule } from './taskSchedule'

const MINUTE = 60_000
/** Local wall-clock arithmetic; do not reinterpret Shanghai schedule values in the browser's timezone. */
export function scheduleAtTime(task: TaskSchedule, day: string, minute: number, grabbedDay?: string): TaskSchedule {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !Number.isFinite(minute) || minute < 0 || minute >= 1440) throw new Error('请选择有效的执行时间')
  const base = Date.parse(`${day}T00:00:00Z`)
  if (!Number.isFinite(base) || new Date(base).toISOString().slice(0, 10) !== day) throw new Error('请选择有效日期')
  const previousDuration = Date.parse(`${task.endAt}Z`) - Date.parse(`${task.startAt}Z`)
  const duration = previousDuration > 0 ? previousDuration : 60 * MINUTE
  const continuationOffset = grabbedDay && task.startAt && grabbedDay > task.startAt.slice(0, 10)
    ? Date.parse(`${grabbedDay}T00:00:00Z`) - Date.parse(`${task.startAt}Z`) : 0
  const start = base + Math.round(minute) * MINUTE - (Number.isFinite(continuationOffset) ? continuationOffset : 0)
  return { start: new Date(start).toISOString().slice(0, 10), startAt: new Date(start).toISOString().slice(0, 16), endAt: new Date(start + duration).toISOString().slice(0, 16), schedulePeriod: null }
}

export function validateSchedule(value: TaskSchedule): string {
  const date = (raw: string) => /^\d{4}-\d{2}-\d{2}$/.test(raw) && Number.isFinite(Date.parse(`${raw}T00:00:00Z`)) && new Date(`${raw}T00:00:00Z`).toISOString().slice(0, 10) === raw
  const time = (raw: string) => /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/.test(raw) && Number.isFinite(Date.parse(`${raw}Z`)) && new Date(`${raw}Z`).toISOString().slice(0, 16) === raw.slice(0, 16)
  if (value.start && !date(value.start)) return '请选择有效的执行日期'
  if (value.startAt || value.endAt) {
    if (!value.startAt || !value.endAt || !time(value.startAt) || !time(value.endAt)) return '请填写有效的开始和结束时间'
    if (Date.parse(`${value.endAt}Z`) <= Date.parse(`${value.startAt}Z`)) return '结束时间必须晚于开始时间'
    if (value.start && value.start !== value.startAt.slice(0, 10)) return '执行日期应与开始时间一致'
  }
  return ''
}

export function scheduleSummary(value: TaskSchedule): string {
  if (value.startAt && value.endAt) {
    const start = value.startAt.replace('T', ' ').slice(0, 16)
    const end = value.endAt.slice(0, 10) === value.startAt.slice(0, 10) ? value.endAt.slice(11, 16) : value.endAt.replace('T', ' ').slice(0, 16)
    return `${start}–${end}`
  }
  return value.start ? `${value.start} · ${value.schedulePeriod ? ({ MORNING: '早晨', AFTERNOON: '下午', EVENING: '晚上' } as const)[value.schedulePeriod] : '全天'}` : '未安排执行时间'
}

/** Greedy interval lanes: overlapping blocks stay separately reachable, including transitive overlap. */
export function timeLanes<T extends { time?: string; endTime?: string }>(events: T[]) {
  const minutes = (raw: string) => Number(raw.slice(0, 2)) * 60 + Number(raw.slice(3, 5))
  const values = events.filter(event => event.time).map(event => ({ event, start: minutes(event.time!), end: event.endTime ? minutes(event.endTime) : minutes(event.time!) + 45 }))
    .sort((a, b) => a.start - b.start || b.end - a.end)
  const result = new Map<T, { lane: number; count: number }>()
  let group: typeof values = [], end = -1
  function flush() {
    const laneEnds: number[] = []
    for (const item of group) {
      const available = laneEnds.findIndex(value => value <= item.start)
      const lane = available < 0 ? laneEnds.length : available
      laneEnds[lane] = Math.max(item.end, item.start + 24)
      result.set(item.event, { lane, count: 1 })
    }
    for (const item of group) result.get(item.event)!.count = laneEnds.length
    group = []
  }
  for (const item of values) {
    if (item.start >= end && group.length) flush()
    group.push(item); end = Math.max(group.length === 1 ? -1 : end, item.end, item.start + 24)
  }
  flush()
  return result
}

export interface TimelineLayoutOptions {
  /**
   * 标题安全区阈值（分钟）：两张重叠日程开始时间差严格小于该值时视为并发并排，
   * 避免后开始的卡片把前一张卡片的标题行拦腰截断；大于等于该值才允许向右缩进层叠。
   * 默认 30。
   */
  nearStartMinutes?: number
  /** 每层层叠向右缩进像素。默认 8。 */
  indentStepPx?: number
  /** 最大向右缩进像素保护，避免多层叠压挤扁右侧。默认 32。 */
  maxIndentPx?: number
  /** 底层日程基础 z-index。默认 3。 */
  baseZIndex?: number
  /** 静态日程 z-index 上限，确保低于当前时间线与悬停/拖拽态。默认 19。 */
  maxZIndex?: number
  /** 极短日程的最小视觉占位分钟数（对应 min-height: 20px）。默认 24。 */
  minVisualMinutes?: number
}

export interface TimelineEventLayout {
  /** 所在分列区域内的列索引（0-based） */
  col: number
  /** 所在分列区域的并排列总数（>= 1） */
  colCount: number
  /** 层叠深度（0 为底层，1+ 为叠压在先开始日程之上） */
  stackDepth: number
  /** 基准列左起点百分比（0..100） */
  leftPct: number
  /** 基准列宽度百分比（0..100） */
  widthPct: number
  /** 层叠向右错位缩进像素（>= 0，已应用 maxIndentPx 保护） */
  leftOffsetPx: number
  /** 缩进作用范围：column 表示列内缩进，cluster 表示先缩进再在剩余宽度内并排 */
  indentMode: 'column' | 'cluster'
  /** 层叠 z-index（随层叠深度递增） */
  zIndex: number
}

/**
 * 苹果日历风时间轴重叠排布纯函数（含标题安全区防遮挡法则）：
 * 1. 同起或开始时间差 < nearStartMinutes（默认 30 分钟）的并发日程自动并排分列，保证标题不被拦腰截断；
 * 2. 错开 >= nearStartMinutes 开始的纵向重叠日程，在下方空白区域按活跃层级向右缩进层叠（默认每层 8px、上限 32px），早开始日程保留更宽可读面积，后开始日程递增 z-index 叠压其上；
 * 3. 当所有已有列均处于标题安全区内无法安全层叠时，自动扩展新列并排，彻底杜绝遮挡标题；
 * 4. 支持同起并排与后起层叠混合（列内独立层叠，或长日程之上并发子波次并排层叠）。
 */
export function layoutTimelineEvents<T extends { time?: string; endTime?: string }>(
  events: T[],
  options: TimelineLayoutOptions = {},
): Map<T, TimelineEventLayout> {
  const nearStartMinutes = options.nearStartMinutes ?? 30
  const indentStepPx = options.indentStepPx ?? 8
  const maxIndentPx = options.maxIndentPx ?? 32
  const baseZIndex = options.baseZIndex ?? 3
  const maxZIndex = options.maxZIndex ?? 19
  const minVisualMinutes = options.minVisualMinutes ?? 24

  const toMinutes = (raw: string) => Number(raw.slice(0, 2)) * 60 + Number(raw.slice(3, 5))
  const parsed = events
    .map((event, index) => {
      if (!event.time) return null
      const start = toMinutes(event.time)
      const rawEnd = event.endTime ? toMinutes(event.endTime) : start + 45
      const visualEnd = Math.max(rawEnd, start + minVisualMinutes)
      return { event, index, start, rawEnd, visualEnd }
    })
    .filter((item): item is NonNullable<typeof item> => item !== null)
    .sort((a, b) => a.start - b.start || (b.rawEnd - b.start) - (a.rawEnd - a.start) || a.index - b.index)

  const result = new Map<T, TimelineEventLayout>()
  if (!parsed.length) return result

  type ParsedItem = (typeof parsed)[number]
  interface PlacedItem {
    item: ParsedItem
    stackDepth: number
  }
  type PendingPlacement =
    | { mode: 'column'; event: T; col: number; stackDepth: number }
    | { mode: 'cluster'; event: T; col: number; colCount: number; stackDepth: number }

  const makeLayout = (
    col: number,
    colCount: number,
    stackDepth: number,
    indentMode: 'column' | 'cluster',
  ): TimelineEventLayout => ({
    col,
    colCount,
    stackDepth,
    leftPct: (col / colCount) * 100,
    widthPct: 100 / colCount,
    leftOffsetPx: Math.min(stackDepth * indentStepPx, maxIndentPx),
    indentMode,
    zIndex: Math.min(maxZIndex, baseZIndex + stackDepth),
  })

  const flushCluster = (cluster: ParsedItem[]) => {
    // 1. 将起始时间差 < nearStartMinutes 的并发事件聚为波次（以波次首事件为锚，防止链式漂移）
    const waves: ParsedItem[][] = []
    for (const item of cluster) {
      const currentWave = waves[waves.length - 1]
      if (currentWave && item.start - currentWave[0]!.start < nearStartMinutes) {
        currentWave.push(item)
      } else {
        waves.push([item])
      }
    }

    const firstWave = waves[0]!
    const columns: PlacedItem[][] = Array.from({ length: firstWave.length }, () => [])
    const placements: PendingPlacement[] = []

    const activeInCol = (colIndex: number, start: number) =>
      columns[colIndex]!.filter((placed) => placed.item.visualEnd > start)

    /** 返回该列在 start 时刻的活跃最大深度（空闲列返回 -1）以及是否满足标题安全区（不遮挡该列前卡标题）。 */
    const inspectCol = (colIndex: number, start: number) => {
      const active = activeInCol(colIndex, start)
      if (!active.length) return { depth: -1, safe: true }
      const maxDepth = Math.max(...active.map((placed) => placed.stackDepth))
      const latestActiveStart = Math.max(...active.map((placed) => placed.item.start))
      return { depth: maxDepth, safe: start - latestActiveStart >= nearStartMinutes }
    }

    // 首波次直接按列铺开，stackDepth = 0
    for (let i = 0; i < firstWave.length; i++) {
      const item = firstWave[i]!
      columns[i]!.push({ item, stackDepth: 0 })
      placements.push({ mode: 'column', event: item.event, col: i, stackDepth: 0 })
    }

    // 后续波次：空闲列优先复用，其次选标题安全的最浅层叠列；若无法避免遮挡标题则自动扩展新列并排
    for (let w = 1; w < waves.length; w++) {
      const wave = waves[w]!
      const waveStart = wave[0]!.start

      if (wave.length === 1) {
        const item = wave[0]!
        let bestCol = -1
        let bestDepth = Infinity
        for (let c = 0; c < columns.length; c++) {
          const info = inspectCol(c, item.start)
          if (info.safe && info.depth < bestDepth) {
            bestDepth = info.depth
            bestCol = c
          }
        }
        if (bestCol >= 0) {
          const stackDepth = bestDepth + 1
          columns[bestCol]!.push({ item, stackDepth })
          placements.push({ mode: 'column', event: item.event, col: bestCol, stackDepth })
        } else {
          // 所有列都在标题安全区内，新增一列并排避免截断标题
          const newCol = columns.length
          columns.push([{ item, stackDepth: 0 }])
          placements.push({ mode: 'column', event: item.event, col: newCol, stackDepth: 0 })
        }
        continue
      }

      // 并发波次（wave.length >= 2）
      const safeCols = columns
        .map((_, col) => ({ col, ...inspectCol(col, waveStart) }))
        .filter((entry) => entry.safe)
        .sort((a, b) => a.depth - b.depth || a.col - b.col)

      if (safeCols.length >= wave.length) {
        for (let i = 0; i < wave.length; i++) {
          const item = wave[i]!
          const target = safeCols[i]!
          const stackDepth = target.depth + 1
          columns[target.col]!.push({ item, stackDepth })
          placements.push({ mode: 'column', event: item.event, col: target.col, stackDepth })
        }
      } else if (columns.length === 1 && safeCols.length === 1) {
        // 单列长日程铺底且满足标题安全区：长日程保留满宽，并发子波次在缩进区内清晰并排
        const stackDepth = safeCols[0]!.depth + 1
        for (let i = 0; i < wave.length; i++) {
          const item = wave[i]!
          columns[0]!.push({ item, stackDepth })
          placements.push({ mode: 'cluster', event: item.event, col: i, colCount: wave.length, stackDepth })
        }
      } else {
        // 多列场景下安全列不足：先占用所有安全列，剩余并发日程自动扩展新列并排
        for (let i = 0; i < wave.length; i++) {
          const item = wave[i]!
          const target = safeCols[i]
          if (target) {
            const stackDepth = target.depth + 1
            columns[target.col]!.push({ item, stackDepth })
            placements.push({ mode: 'column', event: item.event, col: target.col, stackDepth })
          } else {
            const newCol = columns.length
            columns.push([{ item, stackDepth: 0 }])
            placements.push({ mode: 'column', event: item.event, col: newCol, stackDepth: 0 })
          }
        }
      }
    }

    const finalColCount = columns.length
    for (const entry of placements) {
      if (entry.mode === 'column') {
        result.set(entry.event, makeLayout(entry.col, finalColCount, entry.stackDepth, 'column'))
      } else {
        result.set(entry.event, makeLayout(entry.col, entry.colCount, entry.stackDepth, 'cluster'))
      }
    }
  }

  let cluster: ParsedItem[] = []
  let clusterEnd = -1
  for (const item of parsed) {
    if (cluster.length && item.start >= clusterEnd) {
      flushCluster(cluster)
      cluster = []
      clusterEnd = -1
    }
    cluster.push(item)
    clusterEnd = Math.max(clusterEnd, item.visualEnd)
  }
  if (cluster.length) flushCluster(cluster)

  return result
}

/** 将 TimelineEventLayout 转为时间轴卡片的水平定位 CSS（left / width），带最大缩进百分比保护。 */
export function timelineEventBoxStyle(layout: TimelineEventLayout): { left: string; width: string } {
  const track = '(100% - 10px)'
  if (layout.leftOffsetPx <= 0) {
    return {
      left: `calc(2px + ${track} * ${layout.col / layout.colCount})`,
      width: `calc(${track} / ${layout.colCount} - 2px)`,
    }
  }
  if (layout.indentMode === 'cluster') {
    const indent = `min(${layout.leftOffsetPx}px, 42%)`
    const avail = `(100% - 10px - ${indent})`
    return {
      left: `calc(2px + ${indent} + ${avail} * ${layout.col / layout.colCount})`,
      width: `calc(${avail} / ${layout.colCount} - 2px)`,
    }
  }
  const maxIndentPct = Math.round(layout.widthPct * 0.42 * 100) / 100
  const indent = `min(${layout.leftOffsetPx}px, ${maxIndentPct}%)`
  return {
    left: `calc(2px + ${track} * ${layout.col / layout.colCount} + ${indent})`,
    width: `calc(${track} / ${layout.colCount} - ${indent} - 2px)`,
  }
}

export interface TimeboxBusyInterval {
  start: string
  end: string
  taskId?: string
}

export interface FreeTimeboxOptions {
  /** 当前本地墙钟 ISO（YYYY-MM-DDTHH:mm），当日已过此刻则从下一个半点开始扫描 */
  nowIso?: string
  /** 首选时长（分钟），默认 60；若空隙在 minDurationMin..preferredDurationMin 之间则自适应收缩 */
  preferredDurationMin?: number
  /** 最小可用槽位时长（分钟），默认 30 */
  minDurationMin?: number
  /** 扫描起始分钟（默认 09:00 = 540） */
  windowStartMin?: number
  /** 扫描截止分钟（默认 21:00 = 1260） */
  windowEndMin?: number
  /** 排除正在重新排期的同一任务 */
  excludeTaskId?: string
}

function formatClockMinutes(totalMinutes: number): string {
  const clamped = Math.max(0, Math.min(24 * 60, Math.round(totalMinutes)))
  const hours = Math.floor(clamped / 60)
  const minutes = clamped % 60
  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`
}

function parseDayMinutes(isoValue: string, day: string, isEnd: boolean): number | null {
  if (!isoValue || isoValue.length < 10) return null
  const valueDay = isoValue.slice(0, 10)
  if (valueDay < day) return isEnd ? null : 0
  if (valueDay > day) return isEnd ? 1440 : null
  if (isoValue.length < 16 || isoValue[10] !== 'T') return null
  const hh = Number(isoValue.slice(11, 13))
  const mm = Number(isoValue.slice(14, 16))
  if (!Number.isFinite(hh) || !Number.isFinite(mm)) return null
  return Math.max(0, Math.min(1440, hh * 60 + mm))
}

/**
 * 扫描指定日期 09:00–21:00（可配置）内的现有日程与已排时间块，
 * 寻找最近 1 个不冲突的 30–60 分钟空闲时间槽；若当日已过当前时刻，从下一个半点开始。
 */
export function findNextFreeTimeboxSlot(
  day: string,
  occupied: ReadonlyArray<TimeboxBusyInterval>,
  options: FreeTimeboxOptions = {},
): TaskSchedule | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return null
  const windowStartMin = options.windowStartMin ?? 9 * 60
  const windowEndMin = options.windowEndMin ?? 21 * 60
  const preferredDurationMin = options.preferredDurationMin ?? 60
  const minDurationMin = options.minDurationMin ?? 30
  if (windowEndMin - windowStartMin < minDurationMin) return null

  let searchStartMin = windowStartMin
  if (options.nowIso && options.nowIso.slice(0, 10) === day && options.nowIso.length >= 16) {
    const nowHh = Number(options.nowIso.slice(11, 13))
    const nowMm = Number(options.nowIso.slice(14, 16))
    if (Number.isFinite(nowHh) && Number.isFinite(nowMm)) {
      const nowMin = nowHh * 60 + nowMm
      if (nowMin >= windowStartMin) {
        const nextHalfHour = Math.ceil((nowMin + 1) / 30) * 30
        searchStartMin = Math.max(windowStartMin, nextHalfHour)
      }
    }
  }
  if (searchStartMin + minDurationMin > windowEndMin) return null

  const busyIntervals: Array<{ start: number; end: number }> = []
  for (const slot of occupied) {
    if (options.excludeTaskId && slot.taskId === options.excludeTaskId) continue
    const startMin = parseDayMinutes(slot.start, day, false)
    const endMin = parseDayMinutes(slot.end, day, true)
    if (startMin === null || endMin === null || endMin <= startMin) continue
    const clippedStart = Math.max(searchStartMin, startMin)
    const clippedEnd = Math.min(windowEndMin, endMin)
    if (clippedEnd > clippedStart) busyIntervals.push({ start: clippedStart, end: clippedEnd })
  }

  busyIntervals.sort((a, b) => a.start - b.start || a.end - b.end)
  const merged: Array<{ start: number; end: number }> = []
  for (const interval of busyIntervals) {
    const last = merged[merged.length - 1]
    if (last && interval.start <= last.end) {
      last.end = Math.max(last.end, interval.end)
    } else {
      merged.push({ ...interval })
    }
  }

  let cursor = searchStartMin
  for (const busy of merged) {
    if (busy.end <= cursor) continue
    if (busy.start > cursor) {
      const gap = Math.min(busy.start, windowEndMin) - cursor
      if (gap >= minDurationMin) {
        const duration = Math.min(preferredDurationMin, gap)
        return {
          start: day,
          startAt: `${day}T${formatClockMinutes(cursor)}`,
          endAt: `${day}T${formatClockMinutes(cursor + duration)}`,
          schedulePeriod: null,
        }
      }
    }
    cursor = Math.max(cursor, busy.end)
    if (cursor + minDurationMin > windowEndMin) return null
  }

  if (windowEndMin - cursor >= minDurationMin) {
    const duration = Math.min(preferredDurationMin, windowEndMin - cursor)
    return {
      start: day,
      startAt: `${day}T${formatClockMinutes(cursor)}`,
      endAt: `${day}T${formatClockMinutes(cursor + duration)}`,
      schedulePeriod: null,
    }
  }

  return null
}

/** 格式化待办详情回显胶囊文案：MM-DD HH:mm–HH:mm */
export function formatTimeboxRange(value: Pick<TaskSchedule, 'startAt' | 'endAt'>): string {
  if (!value.startAt || !value.endAt) return ''
  const startDay = value.startAt.slice(5, 10)
  const startTime = value.startAt.slice(11, 16)
  const endDay = value.endAt.slice(5, 10)
  const endTime = value.endAt.slice(11, 16)
  return startDay === endDay ? `${startDay} ${startTime}–${endTime}` : `${startDay} ${startTime}–${endDay} ${endTime}`
}
