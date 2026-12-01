/** 保存到同一份小记草稿，含恢复插入位置和创建画板的幂等标识。 */
export interface NoteSketchDraft {
  requestId: string
  position: number
  scene: string
  attempted?: boolean
  initialScene?: string
  baseRevision?: number
}

export function hasSketchInk(scene: string) {
  try {
    const { elements } = JSON.parse(scene)
    return Array.isArray(elements) && elements.some((el: { isDeleted?: boolean }) => el && !el.isDeleted)
  } catch { return false }
}
