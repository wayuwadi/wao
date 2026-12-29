import { ref } from 'vue'
import { taskDropAfter } from '@/utils/taskDrop'

export const KB_SPACE_REORDER_DRAG_TYPE = 'application/x-wao-kb-space-reorder'
export const KB_SPACE_DRAG_THRESHOLD_PX = 6

/**
 * 确定性知识库排序合并规则（与服务端 KnowledgeService.mergeKbOrder 保持完全一致）：
 * 1. 保留用户偏好序中当前仍存在且可见的 spaceId（自动去重、自动忽略已删除/无权限/空白旧 ID）；
 * 2. 新增或不在偏好序中的知识库按既有默认顺序追加到末尾。
 */
export function mergeKbSpaceOrder(
  availableIds: readonly string[],
  preferredIds: readonly string[],
): string[] {
  const available = new Set(availableIds.filter(id => typeof id === 'string' && id.trim().length > 0))
  const seen = new Set<string>()
  const merged: string[] = []
  for (const raw of preferredIds) {
    if (typeof raw !== 'string') continue
    const id = raw.trim()
    if (!id || !available.has(id) || seen.has(id)) continue
    seen.add(id)
    merged.push(id)
  }
  for (const raw of availableIds) {
    if (typeof raw !== 'string') continue
    const id = raw.trim()
    if (!id || seen.has(id)) continue
    seen.add(id)
    merged.push(id)
  }
  return merged
}

/** 计算拖拽放置后的知识库顺序；若实际顺序未变化返回 null，避免无意义的写请求。 */
export function computeReorderedKbIds(
  visibleIds: readonly string[],
  sourceId: string,
  targetId: string,
  after: boolean,
): string[] | null {
  if (!sourceId || !targetId || sourceId === targetId) return null
  const unique = [...new Set(visibleIds.filter(id => typeof id === 'string' && id.length > 0))]
  const from = unique.indexOf(sourceId)
  const to = unique.indexOf(targetId)
  if (from < 0 || to < 0) return null
  const next = unique.filter(id => id !== sourceId)
  const insertAt = next.indexOf(targetId) + (after ? 1 : 0)
  next.splice(insertAt, 0, sourceId)
  if (next.length === unique.length && next.every((id, idx) => id === unique[idx])) return null
  return next
}

/** 判断事件目标是否落在行内辅助操作控件上（如更多菜单按钮或表单输入框），避免拖拽误触。 */
export function isKbSpaceInteractiveControl(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false
  return Boolean(
    target.closest('.library-more, input, textarea, select, [contenteditable="true"]'),
  )
}

/** 从 DragEvent 读取知识库排序拖拽负载。 */
export function readKbSpaceReorderPayload(event: DragEvent): string | null {
  try {
    const raw = event.dataTransfer?.getData(KB_SPACE_REORDER_DRAG_TYPE)?.trim()
    return raw || null
  } catch {
    return null
  }
}

export interface UseKbSpaceDragReorderOptions {
  /** 当前「我的知识库」可见空间 ID 顺序。 */
  visibleIds: () => string[]
  /** 禁用条件（如正在持久化排序）。 */
  disabled?: () => boolean
  /** 拖拽阈值（像素），默认 6px。 */
  thresholdPx?: number
  /** 提交新顺序（内部负责乐观更新与失败回滚）。 */
  onReorder: (orderedIds: string[]) => Promise<boolean> | boolean
}

interface PointerOrigin {
  kbId: string
  x: number
  y: number
  pointerType: string
  moved: boolean
}

/**
 * 知识库左侧「我的知识库」拖拽排序 composable：
 * - 严格使用专属 MIME 与内部状态标志，绝不干扰文档/小记拖入知识库等其他拖拽流；
 * - 严禁绑定 mousedown.prevent，dragstart 必写 text/plain + 专属 MIME，兼容桌面浏览器与 Mac WKWebView；
 * - 内置拖拽位移阈值与拖拽后短时点击抑制，防止轻微抖动误排或松手误切换知识库；触控端静默不干扰。
 */
export function useKbSpaceDragReorder(options: UseKbSpaceDragReorderOptions) {
  const threshold = options.thresholdPx ?? KB_SPACE_DRAG_THRESHOLD_PX
  const dragging = ref<string | null>(null)
  const over = ref<{ kbId: string; after: boolean } | null>(null)

  let pointerOrigin: PointerOrigin | null = null
  let didCrossThreshold = false
  let suppressClickUntil = 0

  function canDragItem(kbId: string): boolean {
    if (!kbId || options.disabled?.()) return false
    const ids = options.visibleIds()
    return ids.length > 1 && ids.includes(kbId)
  }

  function isKbSpaceDragEvent(event: DragEvent): boolean {
    if (dragging.value) return true
    const types = event.dataTransfer?.types
    return Boolean(types && Array.from(types).includes(KB_SPACE_REORDER_DRAG_TYPE))
  }

  function hasCrossedThreshold(event: DragEvent): boolean {
    if (!pointerOrigin) return true
    if (pointerOrigin.moved || didCrossThreshold) return true
    // 合成 DragEvent（如部分测试或无障碍模拟）坐标为 (0, 0) 时放行。
    if (event.clientX === 0 && event.clientY === 0) return true
    const dist = Math.hypot(event.clientX - pointerOrigin.x, event.clientY - pointerOrigin.y)
    if (dist >= threshold) {
      pointerOrigin.moved = true
      didCrossThreshold = true
      return true
    }
    return false
  }

  function onPointerDown(event: PointerEvent, kbId: string) {
    if (event.button !== 0 || isKbSpaceInteractiveControl(event.target)) {
      pointerOrigin = null
      return
    }
    pointerOrigin = {
      kbId,
      x: event.clientX,
      y: event.clientY,
      pointerType: event.pointerType || 'mouse',
      moved: false,
    }
  }

  function onPointerMove(event: PointerEvent) {
    if (!pointerOrigin || pointerOrigin.moved) return
    if (Math.hypot(event.clientX - pointerOrigin.x, event.clientY - pointerOrigin.y) >= threshold) {
      pointerOrigin.moved = true
    }
  }

  function onPointerUp() {
    if (!dragging.value) {
      pointerOrigin = null
    }
  }

  function onPointerCancel() {
    if (!dragging.value) {
      pointerOrigin = null
    }
  }

  function onDragStart(event: DragEvent, kbId: string): boolean {
    if (pointerOrigin?.pointerType === 'touch') {
      event.preventDefault()
      pointerOrigin = null
      return false
    }
    if (isKbSpaceInteractiveControl(event.target) || !canDragItem(kbId)) {
      return false
    }
    event.stopPropagation()
    dragging.value = kbId
    over.value = null
    didCrossThreshold = Boolean(pointerOrigin?.moved)
    if (event.dataTransfer) {
      event.dataTransfer.effectAllowed = 'move'
      // WKWebView / WebKit 必须写入 text/plain 才会启动完整 HTML5 拖拽链。
      event.dataTransfer.setData('text/plain', kbId)
      event.dataTransfer.setData(KB_SPACE_REORDER_DRAG_TYPE, kbId)
    }
    return true
  }

  function onDragOver(event: DragEvent, targetId: string): boolean {
    if (!isKbSpaceDragEvent(event)) return false
    event.stopPropagation()
    const sourceId = dragging.value
    if (!sourceId || sourceId === targetId) {
      if (over.value?.kbId === targetId) over.value = null
      return true
    }
    if (!hasCrossedThreshold(event)) {
      if (over.value?.kbId === targetId) over.value = null
      return true
    }
    event.preventDefault()
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'move'
    over.value = { kbId: targetId, after: taskDropAfter(event) }
    return true
  }

  function onDragLeave(event: DragEvent, targetId: string): boolean {
    if (!isKbSpaceDragEvent(event)) return false
    event.stopPropagation()
    const currentTarget = event.currentTarget as HTMLElement | null
    const related = event.relatedTarget as Node | null
    if (currentTarget && related && currentTarget.contains(related)) return true
    if (over.value?.kbId === targetId) over.value = null
    return true
  }

  async function onDrop(event: DragEvent, targetId: string): Promise<boolean> {
    if (!isKbSpaceDragEvent(event)) return false
    event.preventDefault()
    event.stopPropagation()
    const crossed = hasCrossedThreshold(event)
    const sourceId = dragging.value ?? readKbSpaceReorderPayload(event)
    const after = over.value?.kbId === targetId ? over.value.after : taskDropAfter(event)
    dragging.value = null
    over.value = null
    pointerOrigin = null
    didCrossThreshold = false

    if (!crossed || !sourceId || sourceId === targetId) return true
    suppressClickUntil = Date.now() + 180
    const nextOrder = computeReorderedKbIds(options.visibleIds(), sourceId, targetId, after)
    if (nextOrder) {
      await options.onReorder(nextOrder)
    }
    return true
  }

  function onDragEnd(event?: DragEvent) {
    event?.stopPropagation()
    if (didCrossThreshold) {
      suppressClickUntil = Date.now() + 180
    }
    dragging.value = null
    over.value = null
    pointerOrigin = null
    didCrossThreshold = false
  }

  function shouldSuppressClick(): boolean {
    return Date.now() < suppressClickUntil
  }

  function reset() {
    dragging.value = null
    over.value = null
    pointerOrigin = null
    didCrossThreshold = false
    suppressClickUntil = 0
  }

  return {
    dragging,
    over,
    canDragItem,
    isKbSpaceDragEvent,
    onPointerDown,
    onPointerMove,
    onPointerUp,
    onPointerCancel,
    onDragStart,
    onDragOver,
    onDragLeave,
    onDrop,
    onDragEnd,
    shouldSuppressClick,
    reset,
  }
}
