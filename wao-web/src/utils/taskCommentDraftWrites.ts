import { reactive } from 'vue'

export const uploadingCommentImages = reactive(new Set<string>())

// Failed writes must survive navigation away from the task that owns the editor.
const pending = new Map<string, { value: string; sentText?: string }>()

export function hasPendingCommentDraft(key: string) {
  return pending.has(key)
}

export function writeCommentDraft(key: string, value: string, sentText?: string) {
  try {
    if (value) localStorage.setItem(key, value)
    else if (sentText === undefined || localStorage.getItem(key) === sentText) localStorage.removeItem(key)
    pending.delete(key)
    return true
  } catch {
    pending.set(key, { value, sentText })
    return false
  }
}

export function retryPendingCommentDrafts() {
  if (uploadingCommentImages.size) throw new Error('评论图片正在上传，请稍后再刷新')
  for (const [key, { value, sentText }] of pending) {
    if (!writeCommentDraft(key, value, sentText)) throw new Error('评论草稿无法保存到本机，请稍后再刷新')
  }
}
