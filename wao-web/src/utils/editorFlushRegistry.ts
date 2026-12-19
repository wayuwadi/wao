/** 全局已挂载富文本编辑器的立即刷新登记表，供工作区切页/升级/重载前统一 flush。 */
const activeFlushers = new Set<() => void>()

export function registerEditorFlush(flush: () => void): () => void {
  activeFlushers.add(flush)
  return () => {
    activeFlushers.delete(flush)
  }
}

export function flushActiveEditors(): void {
  for (const flush of Array.from(activeFlushers)) {
    try {
      flush()
    } catch {
      /* 单个编辑器已销毁时跳过，继续刷新其余实例。 */
    }
  }
}
