import { ref } from 'vue'
import { useDataStore } from '@/stores/data'
import { taskDropAfter } from '@/utils/taskDrop'
import type { ProjectItemRefs } from '@/utils/projectWorkItems'

export const SUBTASK_REORDER_DRAG_TYPE = 'application/x-wao-subtask-reorder'

export type SubtaskReorderIdentity =
  | { kind: 'embedded'; itemKey: string; taskId: string; subId: string; parentSubId: string | null; groupKey: string }
  | { kind: 'child-task'; itemKey: string; parentTaskId: string; childId: string; groupKey: string }

/** 判断事件目标是否落在交互控件上，避免拖拽误伤勾选、评论、菜单、添加、标题编辑等操作。 */
export function isSubtaskInteractiveControl(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false
  return Boolean(
    target.closest(
      'input, textarea, select, [contenteditable="true"], .quadrant-complete, .quadrant-more, .add-subtask, .quick-comment, .follow-up-trigger, .quadrant-branch-toggle, .quadrant-select, .child-more, .row-more, .row-description, .row-status-retry, .task-due-date, .due-trigger, .tree-toggle, .sub-state, .sub-priority, .member-trigger, .row-tool, .sub-alarm, .quadrant-parent',
    ),
  )
}

/** 计算同父级拖拽重排后的 ID 序列；若实际顺序未变化返回 null，避免无意义的写请求。 */
export function computeReorderedSiblingIds(
  siblingIds: readonly string[],
  sourceId: string,
  targetId: string,
  after: boolean,
): string[] | null {
  if (!sourceId || !targetId || sourceId === targetId) return null
  const unique = [...new Set(siblingIds)]
  const from = unique.indexOf(sourceId)
  const to = unique.indexOf(targetId)
  if (from < 0 || to < 0) return null
  const next = unique.filter(id => id !== sourceId)
  const insertAt = next.indexOf(targetId) + (after ? 1 : 0)
  next.splice(insertAt, 0, sourceId)
  if (next.length === unique.length && next.every((id, idx) => id === unique[idx])) return null
  return next
}

/** 根据视图投影映射解析子任务身份（内嵌子任务 vs 独立子任务）；顶层任务返回 null。 */
export function resolveSubtaskIdentity(
  itemKey: string,
  refs: ProjectItemRefs | undefined,
  data: ReturnType<typeof useDataStore>,
): SubtaskReorderIdentity | null {
  const refEntry = refs?.[itemKey]
  if (refEntry?.subId) {
    const sub = data.subById(refEntry.taskId, refEntry.subId)
    if (!sub) return null
    const parentSubId = sub.parentId || null
    return {
      kind: 'embedded',
      itemKey,
      taskId: refEntry.taskId,
      subId: refEntry.subId,
      parentSubId,
      groupKey: `embedded:${refEntry.taskId}:${parentSubId ?? ''}`,
    }
  }
  const task = data.taskById(refEntry?.taskId ?? itemKey)
  if (task?.parentTaskId) {
    return {
      kind: 'child-task',
      itemKey,
      parentTaskId: task.parentTaskId,
      childId: task.id,
      groupKey: `child:${task.parentTaskId}`,
    }
  }
  return null
}

/** 判断两个子任务是否属于同一父级且同类型，严格拦截跨父级/跨象限/循环嵌套。 */
export function isSameParentSibling(
  source: SubtaskReorderIdentity | null,
  target: SubtaskReorderIdentity | null,
): boolean {
  if (!source || !target) return false
  if (source.kind !== target.kind) return false
  if (source.groupKey !== target.groupKey) return false
  return source.itemKey !== target.itemKey
}

/** 从 DragEvent 读取子任务重排负载（兼容无法在 dragover 读取 getData 的浏览器）。 */
export function readSubtaskReorderPayload(event: DragEvent): SubtaskReorderIdentity | null {
  try {
    const raw = event.dataTransfer?.getData(SUBTASK_REORDER_DRAG_TYPE)
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<SubtaskReorderIdentity> | null
    if (!parsed || typeof parsed.itemKey !== 'string' || typeof parsed.groupKey !== 'string') return null
    if (parsed.kind === 'embedded' && typeof parsed.taskId === 'string' && typeof parsed.subId === 'string') {
      return {
        kind: 'embedded',
        itemKey: parsed.itemKey,
        taskId: parsed.taskId,
        subId: parsed.subId,
        parentSubId: typeof parsed.parentSubId === 'string' && parsed.parentSubId ? parsed.parentSubId : null,
        groupKey: parsed.groupKey,
      }
    }
    if (parsed.kind === 'child-task' && typeof parsed.parentTaskId === 'string' && typeof parsed.childId === 'string') {
      return {
        kind: 'child-task',
        itemKey: parsed.itemKey,
        parentTaskId: parsed.parentTaskId,
        childId: parsed.childId,
        groupKey: parsed.groupKey,
      }
    }
    return null
  } catch {
    return null
  }
}

export interface UseSubtaskDragReorderOptions {
  refs?: () => ProjectItemRefs | undefined
  /** 返回当前视图中同父级兄弟的展示顺序 itemKey 列表。 */
  siblingKeys: (identity: SubtaskReorderIdentity) => string[]
  /** 禁用条件（如批量选择、忙碌、冲突等）。 */
  disabled?: (itemKey: string) => boolean
}

/**
 * 可复用的同父级子任务拖拽排序 composable：
 * - 四象限 / 清单列表 / 详情面板共用同一套事件隔离、WKWebView 兼容与持久化逻辑；
 * - 严禁绑定 mousedown.prevent，dragstart 必写 text/plain + 专属 MIME，并严格 stopPropagation。
 */
export function useSubtaskDragReorder(options: UseSubtaskDragReorderOptions) {
  const data = useDataStore()
  const dragging = ref<SubtaskReorderIdentity | null>(null)
  const over = ref<{ itemKey: string; after: boolean } | null>(null)

  function resolve(itemKey: string): SubtaskReorderIdentity | null {
    return resolveSubtaskIdentity(itemKey, options.refs?.(), data)
  }

  function canDragItem(itemKey: string): boolean {
    if (options.disabled?.(itemKey)) return false
    if (data.movingTask || data.movingSubtasks) return false
    const identity = resolve(itemKey)
    if (!identity) return false
    if (identity.kind === 'embedded' && data.taskConflicts[identity.taskId]) return false
    const siblings = options.siblingKeys(identity)
    return siblings.length > 1
  }

  function isSubtaskDragEvent(event: DragEvent): boolean {
    if (dragging.value) return true
    const types = event.dataTransfer?.types
    return Boolean(types && Array.from(types).includes(SUBTASK_REORDER_DRAG_TYPE))
  }

  function onDragStart(event: DragEvent, itemKey: string): boolean {
    if (isSubtaskInteractiveControl(event.target) || !canDragItem(itemKey)) {
      return false
    }
    const identity = resolve(itemKey)
    if (!identity) return false
    event.stopPropagation()
    dragging.value = identity
    over.value = null
    if (event.dataTransfer) {
      event.dataTransfer.effectAllowed = 'move'
      // WKWebView / WebKit 必须写入 text/plain 才会启动完整 HTML5 拖拽链。
      event.dataTransfer.setData('text/plain', identity.itemKey)
      event.dataTransfer.setData(SUBTASK_REORDER_DRAG_TYPE, JSON.stringify(identity))
    }
    return true
  }

  function onDragOver(event: DragEvent, targetKey: string): boolean {
    if (!isSubtaskDragEvent(event)) return false
    // 只要是子任务拖拽，一律隔离冒泡，绝不误触父任务卡片或象限容器高亮。
    event.stopPropagation()
    const source = dragging.value
    const target = resolve(targetKey)
    if (!isSameParentSibling(source, target)) {
      if (over.value?.itemKey === targetKey) over.value = null
      return true
    }
    event.preventDefault()
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'move'
    over.value = { itemKey: targetKey, after: taskDropAfter(event) }
    return true
  }

  function onDragLeave(event: DragEvent, targetKey: string) {
    if (!isSubtaskDragEvent(event)) return
    event.stopPropagation()
    const currentTarget = event.currentTarget as HTMLElement | null
    const related = event.relatedTarget as Node | null
    if (currentTarget && related && currentTarget.contains(related)) return
    if (over.value?.itemKey === targetKey) over.value = null
  }

  function onDragEnd(event?: DragEvent) {
    event?.stopPropagation()
    dragging.value = null
    over.value = null
  }

  async function onDrop(event: DragEvent, targetKey: string): Promise<boolean> {
    if (!isSubtaskDragEvent(event)) return false
    event.preventDefault()
    event.stopPropagation()
    const source = dragging.value ?? readSubtaskReorderPayload(event)
    const after = over.value?.itemKey === targetKey ? over.value.after : taskDropAfter(event)
    dragging.value = null
    over.value = null
    const target = resolve(targetKey)
    if (!source || !target || !isSameParentSibling(source, target)) return true

    const siblingKeys = options.siblingKeys(source)
    if (source.kind === 'embedded' && target.kind === 'embedded') {
      const siblingSubIds = siblingKeys
        .map(key => resolve(key))
        .filter((item): item is Extract<SubtaskReorderIdentity, { kind: 'embedded' }> => item?.kind === 'embedded' && item.groupKey === source.groupKey)
        .map(item => item.subId)
      const nextOrder = computeReorderedSiblingIds(siblingSubIds, source.subId, target.subId, after)
      if (nextOrder) {
        await data.reorderSubtasks(source.taskId, nextOrder, source.parentSubId)
      }
      return true
    }

    if (source.kind === 'child-task' && target.kind === 'child-task') {
      const siblingChildIds = siblingKeys
        .map(key => resolve(key))
        .filter((item): item is Extract<SubtaskReorderIdentity, { kind: 'child-task' }> => item?.kind === 'child-task' && item.groupKey === source.groupKey)
        .map(item => item.childId)
      const nextOrder = computeReorderedSiblingIds(siblingChildIds, source.childId, target.childId, after)
      if (nextOrder) {
        await data.reorderChildTasks(source.parentTaskId, nextOrder)
      }
      return true
    }

    return true
  }

  return {
    dragging,
    over,
    canDragItem,
    isSubtaskDragEvent,
    onDragStart,
    onDragOver,
    onDragLeave,
    onDragEnd,
    onDrop,
  }
}
