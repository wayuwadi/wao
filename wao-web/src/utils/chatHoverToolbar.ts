export const HOVER_TOOLBAR_EDGE_PADDING = 8

export interface HoverToolbarPositionInput {
  clientX: number
  rowLeft: number
  rowWidth: number
  toolbarWidth: number
  padding?: number
}

export interface HoverToolbarClampInput {
  left: number
  rowWidth: number
  toolbarWidth: number
  padding?: number
}

/**
 * 将已定位的悬浮快捷栏横向坐标夹紧在消息行安全边界内，确保左右绝不溢出。
 */
export function clampHoverToolbarLeft(input: HoverToolbarClampInput): number {
  const padding = input.padding ?? HOVER_TOOLBAR_EDGE_PADDING
  const rowWidth = Math.max(0, input.rowWidth)
  const toolbarWidth = Math.max(0, input.toolbarWidth)
  const maxLeft = Math.max(padding, rowWidth - toolbarWidth - padding)
  return Math.round(Math.min(maxLeft, Math.max(padding, input.left)))
}

/**
 * 根据鼠标在消息行上的横向 clientX 计算悬浮快捷栏的居中锚点，并严格夹紧在
 * `[padding, Math.max(padding, rowWidth - toolbarWidth - padding)]` 范围内。
 */
export function computeHoverToolbarLeft(input: HoverToolbarPositionInput): number {
  const toolbarWidth = Math.max(0, input.toolbarWidth)
  const rawLeft = input.clientX - input.rowLeft - toolbarWidth / 2
  return clampHoverToolbarLeft({
    left: rawLeft,
    rowWidth: input.rowWidth,
    toolbarWidth,
    padding: input.padding,
  })
}
