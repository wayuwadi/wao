import type { SubtaskState, TaskStep } from '@/types'

export const SUBTASK_DRAG_TYPE = 'application/x-wao-subtask'
/** 深度优先展示，原始下标仍用于兼容历史键；损坏的孤节点也可见。 */
export function subtaskRows(taskId: string, subs: TaskStep[], order: readonly string[] = []) {
  const result: { sub: TaskStep; idx: number; key: string; depth: number }[] = []
  const visited = new Set<string>()
  const children = new Map<string | null, number[]>()
  subs.forEach((sub, idx) => {
    const parent = sub.parentId || null
    const indices = children.get(parent) ?? []
    indices.push(idx)
    children.set(parent, indices)
  })
  // 持久化 sortOrder 优先；历史未重排数据回落到旧个人顺序、创建时间与编号。
  const persistedOrder = (index: number) => {
    const value = subs[index]!.sortOrder
    return typeof value === 'number' && Number.isFinite(value) ? value : Infinity
  }
  const ranks = new Map(order.map((key, index) => [key, index]))
  const rank = (index: number) => ranks.get(subs[index]!.id || `${taskId}#${index}`) ?? Infinity
  for (const siblings of children.values()) {
    if (siblings.length < 2) continue
    const times = siblings.map(i => Date.parse(subs[i]!.createdAt ?? ''))
    // 旧客户端使用头插。没有完整时间时用固定编号，缺少依据时保持原序。
    const dated = times.every(Number.isFinite)
    const numbered = siblings.every(i => (subs[i]!.number ?? 0) > 0)
    const values = new Map(siblings.map((i, pos) => [i, dated ? times[pos]! : numbered ? subs[i]!.number! : 0]))
    siblings.sort((a, b) => persistedOrder(a) - persistedOrder(b) || rank(a) - rank(b) || values.get(a)! - values.get(b)! || a - b)
  }
  function visit(parent: string | null, depth: number) {
    for (const idx of children.get(parent) ?? []) {
      const sub = subs[idx]!
      const key = sub.id || `${taskId}#${idx}`
      if (visited.has(key)) continue
      visited.add(key)
      result.push({ sub, idx, key, depth })
      visit(key, depth + 1)
    }
  }
  visit(null, 0)
  subs.forEach((sub, idx) => {
    const key = sub.id || `${taskId}#${idx}`
    if (!visited.has(key)) { visited.add(key); result.push({ sub, idx, key, depth: 0 }); visit(key, 1) }
  })
  return result
}

/** 拖拽负载只记录身份，不从浏览器接收任意任务正文。 */
export function readSubtaskDrag(event: DragEvent): { taskId: string; subId: string } | null {
  try {
    const value = JSON.parse(event.dataTransfer?.getData(SUBTASK_DRAG_TYPE) || 'null')
    return typeof value?.taskId === 'string' && typeof value?.subId === 'string' ? value : null
  } catch { return null }
}

/** 子任务四态：完成态以 done 为准，未完成时区分「进行中」「待验证」。 */
export function subtaskState(sub: Pick<TaskStep, 'done' | 'status'>): SubtaskState {
  if (sub.done) return '已完成'
  return sub.status === '已放弃' || sub.status === '进行中' || sub.status === '待验证' ? sub.status : '未开始'
}

export const SUBTASK_STATES: SubtaskState[] = ['未开始', '进行中', '待验证', '已完成']

/** 子任务四态的描边颜色，与主任务表格的状态胶囊同一套色。 */
export const SUBTASK_STATE_COLOR: Record<SubtaskState, string> = {
  已放弃: 'var(--wao-text-3)',
  未开始: '#338fe5',
  进行中: '#f08c00',
  待验证: '#8b5cf6',
  已完成: '#3fb96f',
}
