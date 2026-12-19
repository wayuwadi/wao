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
  /** 视为同起并发并排的最大开始时间差（分钟，严格小于该值才并排）。默认 15。 */
  nearStartMinutes?: number
  /** 每层层叠向右缩进像素。默认 10。 */
  indentStepPx?: number
  /** 最大向右缩进像素保护，避免多层叠压挤扁右侧。默认 40。 */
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
 * 苹果日历风时间轴重叠排布纯函数：
 * 1. 同起或开始时间差 < nearStartMinutes 的并发日程清晰并排分列；
 * 2. 错开开始时间的纵向重叠日程按活跃深度逐级向右小幅缩进层叠，早开始日程保留更宽可读面积，后开始日程递增 z-index 叠压其上；
 * 3. 支持同起并排与后起层叠混合（列内独立层叠，或长日程之上并发子波次并排层叠）。
 */
export function layoutTimelineEvents<T extends { time?: string; endTime?: string }>(
  events: T[],
  options: TimelineLayoutOptions = {},
): Map<T, TimelineEventLayout> {
  const nearStartMinutes = options.nearStartMinutes ?? 15
  const indentStepPx = options.indentStepPx ?? 10
  const maxIndentPx = options.maxIndentPx ?? 40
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
    const baseColCount = firstWave.length
    const columns: PlacedItem[][] = Array.from({ length: baseColCount }, () => [])

    const activeInCol = (colIndex: number, start: number) =>
      columns[colIndex]!.filter((placed) => placed.item.visualEnd > start)

    const maxActiveDepthInCol = (colIndex: number, start: number) => {
      const active = activeInCol(colIndex, start)
      if (!active.length) return -1
      return Math.max(...active.map((placed) => placed.stackDepth))
    }

    const maxActiveDepthAll = (start: number) => {
      let maxDepth = -1
      for (let c = 0; c < columns.length; c++) {
        maxDepth = Math.max(maxDepth, maxActiveDepthInCol(c, start))
      }
      return maxDepth
    }

    // 首波次直接按列铺开，stackDepth = 0
    for (let i = 0; i < firstWave.length; i++) {
      const item = firstWave[i]!
      columns[i]!.push({ item, stackDepth: 0 })
      result.set(item.event, makeLayout(i, baseColCount, 0, 'column'))
    }

    // 后续波次：空闲列优先复用，全忙时按最浅列层叠或作为并发子波次整体缩进并排
    for (let w = 1; w < waves.length; w++) {
      const wave = waves[w]!
      const waveStart = wave[0]!.start

      if (wave.length === 1) {
        const item = wave[0]!
        // 寻找最浅层叠深度的列（空闲列深度为 -1，自动优先）
        let bestCol = 0
        let bestDepth = maxActiveDepthInCol(0, item.start)
        for (let c = 1; c < columns.length; c++) {
          const depth = maxActiveDepthInCol(c, item.start)
          if (depth < bestDepth) {
            bestDepth = depth
            bestCol = c
          }
        }
        const stackDepth = bestDepth + 1
        columns[bestCol]!.push({ item, stackDepth })
        result.set(item.event, makeLayout(bestCol, baseColCount, stackDepth, 'column'))
        continue
      }

      // 并发波次（wave.length >= 2）
      const freeCols: number[] = []
      for (let c = 0; c < columns.length; c++) {
        if (maxActiveDepthInCol(c, waveStart) < 0) freeCols.push(c)
      }

      if (freeCols.length >= wave.length) {
        // 空闲列充足，直接并排落入空闲列
        for (let i = 0; i < wave.length; i++) {
          const item = wave[i]!
          const col = freeCols[i]!
          columns[col]!.push({ item, stackDepth: 0 })
          result.set(item.event, makeLayout(col, baseColCount, 0, 'column'))
        }
      } else if (baseColCount === 1 || wave.length > baseColCount) {
        // 单列底层或并发数超过基准列数：在当前最高活跃层叠之上整体缩进一级，并在剩余宽度内清晰并排
        const stackDepth = maxActiveDepthAll(waveStart) + 1
        for (let i = 0; i < wave.length; i++) {
          const item = wave[i]!
          // 记录到对应列中，确保后续更晚开始的重叠日程能感知到该层深度
          columns[i % baseColCount]!.push({ item, stackDepth })
          result.set(item.event, makeLayout(i, wave.length, stackDepth, 'cluster'))
        }
      } else {
        // 多基准列且并发数 <= 基准列数：按当前最浅活跃深度顺序分配到不同基准列，保证标题互不遮挡
        const colOrder = Array.from({ length: baseColCount }, (_, c) => ({
          col: c,
          depth: maxActiveDepthInCol(c, waveStart),
        })).sort((a, b) => a.depth - b.depth || a.col - b.col)

        for (let i = 0; i < wave.length; i++) {
          const item = wave[i]!
          const target = colOrder[i]!
          const stackDepth = target.depth + 1
          columns[target.col]!.push({ item, stackDepth })
          result.set(item.event, makeLayout(target.col, baseColCount, stackDepth, 'column'))
        }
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
