import type { Priority, Task } from '@/types'
import { withProjectAncestors } from './projectWorkItems'
import { taskTreeRows } from './taskHierarchy'

/** 象限归属以可见的最上层主任务为准；不修改子任务自身的业务优先级。 */
export function taskQuadrantRows(tasks: Task[], context: Task[] = tasks) {
  const families = new Map<string, { rootId: string; quadrantPriority: Priority }>()
  return taskTreeRows(withProjectAncestors(tasks, context), []).map(({ task, depth }) => {
    const family = (task.parentTaskId && families.get(task.parentTaskId)) || { rootId: task.id, quadrantPriority: task.pr }
    families.set(task.id, family)
    return { task, depth, ...family }
  })
}

/** 用户确认：四象限直接对应现有优先级，不从截止日期推断。 */
export const TASK_QUADRANTS: { priority: Priority; label: string; hint: string; color: string }[] = [
  { priority: 'P0', label: '重要紧急', hint: '优先处理', color: 'var(--wao-p0)' },
  { priority: 'P1', label: '重要不紧急', hint: '安排计划', color: 'var(--wao-p1)' },
  { priority: 'P2', label: '不重要紧急', hint: '协调处理', color: 'var(--wao-p2)' },
  { priority: 'P3', label: '不重要不紧急', hint: '有空再做', color: 'var(--wao-success-strong)' },
]

export type TodoTaskView = 'list' | 'board' | 'quadrant'
export function readTodoTaskView(): TodoTaskView {
  try {
    const view = localStorage.getItem('wao-todo-view-v1')
    return view === 'board' || view === 'quadrant' ? view : 'list'
  } catch { return 'list' }
}

// 按树的先序排列计算分支范围。日视图里不属于当天的祖先也参与分界，但不计入隐藏数。
export function foldQuadrantRows<T extends { id: string; depth: number }>(
  rows: T[],
  folded: ReadonlySet<string>,
  included: (row: T) => boolean = () => true,
  isDone: (row: T) => boolean = () => false,
) {
  const visible: (T & { descendantCount: number; doneDescendantCount: number; collapsed: boolean })[] = []
  const branches: { item: (typeof visible)[number]; start: number; doneStart: number }[] = []
  let total = 0
  let doneTotal = 0
  function finishBranches(depth: number) {
    while (branches.length && branches[branches.length - 1]!.item.depth >= depth) {
      const { item, start, doneStart } = branches.pop()!
      item.descendantCount = total - start
      item.doneDescendantCount = doneTotal - doneStart
    }
  }
  for (const row of rows) {
    finishBranches(row.depth)
    if (!included(row)) continue
    total++
    if (isDone(row)) doneTotal++
    if (branches[branches.length - 1]?.item.collapsed) continue
    const item = { ...row, descendantCount: 0, doneDescendantCount: 0, collapsed: folded.has(row.id) }
    visible.push(item)
    branches.push({ item, start: total, doneStart: doneTotal })
  }
  finishBranches(0)
  return visible
}
