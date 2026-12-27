/** 筛选隐藏父任务时将匹配的子任务提升显示，避免结果凭空消失。 */
export function taskTreeRows<T extends { id: string; parentTaskId?: string | null; sortOrder?: number | null }>(tasks: T[], collapsed: string[]) {
  const ids = new Set(tasks.map(t => t.id))
  const children = new Map<string, T[]>()
  const roots: T[] = []
  for (const task of tasks) {
    if (task.parentTaskId && ids.has(task.parentTaskId)) {
      const siblings = children.get(task.parentTaskId) ?? []
      siblings.push(task)
      children.set(task.parentTaskId, siblings)
    } else roots.push(task)
  }
  // 同一父级存在显式持久化 sortOrder 时按 sortOrder 稳定升序，避免旧视图偏好覆盖持久化子任务顺序。
  for (const siblings of children.values()) {
    if (siblings.length < 2) continue
    if (!siblings.some(item => typeof item.sortOrder === 'number' && Number.isFinite(item.sortOrder))) continue
    const originalIndex = new Map(siblings.map((item, idx) => [item.id, idx]))
    siblings.sort((a, b) => {
      const ao = typeof a.sortOrder === 'number' && Number.isFinite(a.sortOrder) ? a.sortOrder : Infinity
      const bo = typeof b.sortOrder === 'number' && Number.isFinite(b.sortOrder) ? b.sortOrder : Infinity
      return ao - bo || (originalIndex.get(a.id) ?? 0) - (originalIndex.get(b.id) ?? 0)
    })
  }
  const rows: { task: T; depth: number }[] = []
  const visited = new Set<string>()
  const visit = (task: T, depth: number) => {
    if (visited.has(task.id)) return
    visited.add(task.id)
    rows.push({ task, depth })
    if (!collapsed.includes(task.id)) for (const child of children.get(task.id) ?? []) visit(child, depth + 1)
  }
  roots.forEach(task => visit(task, 0))
  return rows
}

export interface TreeGuideSegment {
  level: number
  kind: 'continue' | 'branch' | 'last'
}

export interface TreeRowMeta {
  hasVisibleChildren: boolean
  isLastInFamily: boolean
  isLastSibling: boolean
  guides: TreeGuideSegment[]
}

/** 为先序树形行列表补充父子连接线与分组圆角元信息。 */
export function annotateTreeRows<T extends { depth: number }>(rows: readonly T[]): (T & TreeRowMeta)[] {
  const n = rows.length
  return rows.map((row, i) => {
    const depth = row.depth
    const next = rows[i + 1]
    const hasVisibleChildren = !!next && next.depth > depth
    const isLastInFamily = depth > 0 && (!next || next.depth === 0)
    const hasNextSiblingAt = (level: number) => {
      for (let j = i + 1; j < n; j++) {
        const d = rows[j]!.depth
        if (d < level) return false
        if (d === level) return true
      }
      return false
    }
    const isLastSibling = depth > 0 && !hasNextSiblingAt(depth)
    const guides: TreeGuideSegment[] = []
    const clamped = Math.min(depth, 6)
    for (let level = 0; level < clamped - 1; level++) {
      if (hasNextSiblingAt(level + 1)) guides.push({ level, kind: 'continue' })
    }
    if (clamped > 0) {
      guides.push({ level: clamped - 1, kind: isLastSibling ? 'last' : 'branch' })
    }
    return { ...row, hasVisibleChildren, isLastInFamily, isLastSibling, guides }
  })
}

/** 统计先序树形列表中每个节点在当前集合下的后代总数与已完成数。 */
export function countTreeBranchStats<T extends { task: { id: string }; depth: number }>(
  rows: readonly T[],
  isDone: (row: T) => boolean,
): Map<string, { total: number; done: number }> {
  const stats = new Map<string, { total: number; done: number }>()
  const stack: { id: string; depth: number; startTotal: number; startDone: number }[] = []
  let total = 0
  let done = 0
  function closeAbove(depth: number) {
    while (stack.length && stack[stack.length - 1]!.depth >= depth) {
      const top = stack.pop()!
      const count = total - top.startTotal
      if (count > 0) stats.set(top.id, { total: count, done: done - top.startDone })
    }
  }
  for (const row of rows) {
    closeAbove(row.depth)
    total++
    if (isDone(row)) done++
    stack.push({ id: row.task.id, depth: row.depth, startTotal: total, startDone: done })
  }
  closeAbove(0)
  return stats
}

/** 中间一半是父子归属，顶部/底部四分之一保留排序手势。 */
export function taskDropIsNesting(clientY: number, top: number, height: number) {
  return height <= 0 || (clientY >= top + height * .25 && clientY <= top + height * .75)
}
