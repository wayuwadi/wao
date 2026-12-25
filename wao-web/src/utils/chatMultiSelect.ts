export const MAX_MULTI_SELECT_MESSAGES = 60

export type RangeSelectDirection = 'up' | 'down'

export interface MultiSelectItem {
  seq: number
  selectable: boolean
}

export interface RangeAnchorInfo {
  direction: RangeSelectDirection
  anchorSeq: number
}

export interface RangeSelectionResult {
  next: number[]
  addedCount: number
  truncated: boolean
}

export function rangeSelectLabel(direction: RangeSelectDirection): string {
  return direction === 'up' ? '↑ 选择到这里' : '↓ 选择到这里'
}

/**
 * 计算悬停或聚焦到目标消息时，「选择到这里」胶囊的方向与起点序号。
 * - 目标在已选区间下方（targetSeq > maxSelected）：显示「↑ 选择到这里」，连选 [maxSelected .. targetSeq]
 * - 目标在已选区间上方（targetSeq < minSelected）：显示「↓ 选择到这里」，连选 [minSelected .. targetSeq]
 * - 目标位于已选区间内部且未选中：以 lastAnchorSeq（若有效）或 minSelected 为起点决定方向
 */
export function resolveSelectToHereAnchor(
  selected: readonly number[],
  targetSeq: number,
  lastAnchorSeq?: number | null,
): RangeAnchorInfo | null {
  if (!selected.length || !(targetSeq > 0) || selected.includes(targetSeq)) return null
  let min = selected[0]!
  let max = selected[0]!
  for (let i = 1; i < selected.length; i++) {
    const seq = selected[i]!
    if (seq < min) min = seq
    if (seq > max) max = seq
  }
  if (targetSeq > max) {
    return { direction: 'up', anchorSeq: max }
  }
  if (targetSeq < min) {
    return { direction: 'down', anchorSeq: min }
  }
  const anchorSeq =
    lastAnchorSeq != null && selected.includes(lastAnchorSeq) ? lastAnchorSeq : min
  return {
    direction: anchorSeq < targetSeq ? 'up' : 'down',
    anchorSeq,
  }
}

export function rangeSelectHint(
  selected: readonly number[],
  targetSeq: number,
  lastAnchorSeq?: number | null,
): RangeSelectDirection | null {
  return resolveSelectToHereAnchor(selected, targetSeq, lastAnchorSeq)?.direction ?? null
}

/**
 * 连选 anchorSeq 到 targetSeq 之间所有有效消息（跳过已撤回、待发送等不可选项），
 * 严格遵守 maxCount（默认 60 条）上限，超限时保留前 maxCount 条并标记 truncated。
 */
export function selectRangeBetween(
  items: readonly MultiSelectItem[],
  selected: readonly number[],
  anchorSeq: number,
  targetSeq: number,
  maxCount = MAX_MULTI_SELECT_MESSAGES,
): RangeSelectionResult {
  const anchorIdx = items.findIndex((item) => item.seq === anchorSeq)
  const targetIdx = items.findIndex((item) => item.seq === targetSeq)
  if (anchorIdx < 0 || targetIdx < 0) {
    return { next: [...selected], addedCount: 0, truncated: false }
  }
  const next = [...selected]
  const seen = new Set(next)
  const step = anchorIdx <= targetIdx ? 1 : -1
  let addedCount = 0
  let truncated = false
  for (let i = anchorIdx; ; i += step) {
    const item = items[i]
    if (item && item.selectable && item.seq > 0 && !seen.has(item.seq)) {
      if (next.length >= maxCount) {
        truncated = true
      } else {
        next.push(item.seq)
        seen.add(item.seq)
        addedCount++
      }
    }
    if (i === targetIdx) break
  }
  return { next, addedCount, truncated }
}

export function applySelectToHere(
  items: readonly MultiSelectItem[],
  selected: readonly number[],
  targetSeq: number,
  lastAnchorSeq?: number | null,
  maxCount = MAX_MULTI_SELECT_MESSAGES,
): RangeSelectionResult {
  const info = resolveSelectToHereAnchor(selected, targetSeq, lastAnchorSeq)
  if (!info) return { next: [...selected], addedCount: 0, truncated: false }
  return selectRangeBetween(items, selected, info.anchorSeq, targetSeq, maxCount)
}

export function applyShiftClickSelect(
  items: readonly MultiSelectItem[],
  selected: readonly number[],
  lastAnchorSeq: number | null,
  targetSeq: number,
  maxCount = MAX_MULTI_SELECT_MESSAGES,
): RangeSelectionResult {
  if (lastAnchorSeq != null && items.some((item) => item.seq === lastAnchorSeq)) {
    return selectRangeBetween(items, selected, lastAnchorSeq, targetSeq, maxCount)
  }
  if (selected.includes(targetSeq)) {
    return {
      next: selected.filter((seq) => seq !== targetSeq),
      addedCount: 0,
      truncated: false,
    }
  }
  if (selected.length >= maxCount) {
    return { next: [...selected], addedCount: 0, truncated: true }
  }
  return { next: [...selected, targetSeq], addedCount: 1, truncated: false }
}

/**
 * 复选框列按住指针上下拖拽扫选的纯计算：
 * 基于拖拽起点之前的 baseSelected，将 [startSeq .. currentSeq] 区间统一置为 targetChecked（勾选或取消）。
 */
export function computeDragSweepSelection(
  items: readonly MultiSelectItem[],
  baseSelected: readonly number[],
  startSeq: number,
  currentSeq: number,
  targetChecked: boolean,
  maxCount = MAX_MULTI_SELECT_MESSAGES,
): RangeSelectionResult {
  const startIdx = items.findIndex((item) => item.seq === startSeq)
  const currentIdx = items.findIndex((item) => item.seq === currentSeq)
  if (startIdx < 0 || currentIdx < 0) {
    return { next: [...baseSelected], addedCount: 0, truncated: false }
  }
  if (targetChecked) {
    return selectRangeBetween(items, baseSelected, startSeq, currentSeq, maxCount)
  }
  const from = Math.min(startIdx, currentIdx)
  const to = Math.max(startIdx, currentIdx)
  const toRemove = new Set<number>()
  for (let i = from; i <= to; i++) {
    const item = items[i]
    if (item && item.selectable && item.seq > 0) toRemove.add(item.seq)
  }
  return {
    next: baseSelected.filter((seq) => !toRemove.has(seq)),
    addedCount: 0,
    truncated: false,
  }
}
