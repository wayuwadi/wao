import { computed, getCurrentInstance, onBeforeUnmount, ref } from 'vue'
import type { DraftMediaItem } from '@/components/chat/ChatDraftMediaStrip.vue'
import { chatImageType, takeChatFiles } from '@/utils/chatImage'

export const CHAT_MEDIA_MAX_FILES = 20
export const CHAT_MEDIA_MAX_FILE_BYTES = 20 * 1024 * 1024
export const CHAT_MEDIA_MAX_TOTAL_BYTES = 60 * 1024 * 1024

const INTERNAL_DRAFT_DRAG_MIME = 'application/x-wao-draft-media-id'

export interface ChatMediaDraftItem {
  id: string
  file: File
  name: string
  mediaType: string
  isImage: boolean
  size: number
  previewUrl?: string
}

export interface UseChatMediaDraftOptions {
  maxFiles?: number
  maxFileBytes?: number
  maxTotalBytes?: number
}

function makeDraftItemId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID()
  }
  return `media_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`
}

function revokeUrlSafe(url?: string) {
  if (!url || typeof URL?.revokeObjectURL !== 'function') return
  try {
    URL.revokeObjectURL(url)
  } catch {
    /* 卸载回收容错 */
  }
}

export function useChatMediaDraft(options?: UseChatMediaDraftOptions) {
  const maxFiles = options?.maxFiles ?? CHAT_MEDIA_MAX_FILES
  const maxFileBytes = options?.maxFileBytes ?? CHAT_MEDIA_MAX_FILE_BYTES
  const maxTotalBytes = options?.maxTotalBytes ?? CHAT_MEDIA_MAX_TOTAL_BYTES

  const items = ref<ChatMediaDraftItem[]>([])
  const error = ref('')
  const dragging = ref(false)
  let dragDepth = 0
  const objectUrls = new Map<string, string>()

  const imageItems = computed(() => items.value.filter((item) => item.isImage))
  const fileItems = computed(() => items.value.filter((item) => !item.isImage))
  const totalBytes = computed(() => items.value.reduce((sum, item) => sum + item.size, 0))
  const hasItems = computed(() => items.value.length > 0)
  const canAddMore = computed(() => items.value.length < maxFiles)

  const draftMediaStripItems = computed<DraftMediaItem[]>(() =>
    imageItems.value.map((item, idx) => ({
      id: item.id,
      file: item.file,
      src: item.previewUrl,
      name: item.name,
      number: idx + 1,
    })),
  )

  function validateFile(
    file: File,
    currentCount = items.value.length,
    currentBytes = totalBytes.value,
  ): string {
    if (!file.size || file.size > maxFileBytes) {
      return '附件须非空且不超过 20 MB'
    }
    if (currentCount >= maxFiles) {
      return `单条消息最多添加 ${maxFiles} 个附件`
    }
    if (currentBytes + file.size > maxTotalBytes) {
      return '单条消息附件总大小不能超过 60 MB'
    }
    return ''
  }

  function addFiles(input: Iterable<File> | FileList | null | undefined): {
    added: ChatMediaDraftItem[]
    error: string
  } {
    const rawList = input ? Array.from(input) : []
    if (!rawList.length) return { added: [], error: '' }

    error.value = ''
    const added: ChatMediaDraftItem[] = []
    let nextCount = items.value.length
    let nextBytes = totalBytes.value
    let firstError = ''

    for (const raw of rawList) {
      const reason = validateFile(raw, nextCount, nextBytes)
      if (reason) {
        if (!firstError) firstError = reason
        continue
      }
      const detectedImageMime = chatImageType(raw.name, raw.type)
      const normalizedFile =
        detectedImageMime && detectedImageMime !== raw.type
          ? new File([raw], raw.name, { type: detectedImageMime, lastModified: raw.lastModified })
          : raw
      const isImage = Boolean(detectedImageMime)
      const id = makeDraftItemId()
      let previewUrl: string | undefined
      if (isImage && typeof URL?.createObjectURL === 'function') {
        try {
          previewUrl = URL.createObjectURL(normalizedFile)
          objectUrls.set(id, previewUrl)
        } catch {
          previewUrl = undefined
        }
      }
      const item: ChatMediaDraftItem = {
        id,
        file: normalizedFile,
        name: normalizedFile.name || '未命名附件',
        mediaType: normalizedFile.type || detectedImageMime || 'application/octet-stream',
        isImage,
        size: normalizedFile.size,
        ...(previewUrl ? { previewUrl } : {}),
      }
      added.push(item)
      nextCount += 1
      nextBytes += item.size
    }

    if (added.length) {
      items.value = [...items.value, ...added]
    }
    if (firstError) {
      error.value = firstError
    }
    return { added, error: firstError }
  }

  function removeItem(id: string) {
    const url = objectUrls.get(id)
    if (url) {
      revokeUrlSafe(url)
      objectUrls.delete(id)
    }
    const next = items.value.filter((item) => item.id !== id)
    if (next.length !== items.value.length) {
      items.value = next
    }
    if (!next.length) {
      error.value = ''
    }
  }

  function reorderItems(fromId: string, toId: string, position: 'before' | 'after') {
    if (!fromId || !toId || fromId === toId) return
    const list = [...items.value]
    const fromIdx = list.findIndex((item) => item.id === fromId)
    if (fromIdx < 0) return
    const [moved] = list.splice(fromIdx, 1)
    if (!moved) return
    const targetIdx = list.findIndex((item) => item.id === toId)
    if (targetIdx < 0) return
    const insertIdx = position === 'after' ? targetIdx + 1 : targetIdx
    list.splice(insertIdx, 0, moved)
    items.value = list
  }

  function clear() {
    for (const url of objectUrls.values()) {
      revokeUrlSafe(url)
    }
    objectUrls.clear()
    items.value = []
    error.value = ''
    dragDepth = 0
    dragging.value = false
  }

  function takeFiles(): File[] {
    return items.value.map((item) => item.file)
  }

  function onPaste(event: ClipboardEvent): boolean {
    const files = takeChatFiles(event)
    if (!files.length) return false
    addFiles(files)
    return true
  }

  function hasExternalFiles(event: DragEvent): boolean {
    const dt = event.dataTransfer
    if (!dt) return false
    const types = Array.from(dt.types ?? [])
    if (types.includes(INTERNAL_DRAFT_DRAG_MIME)) return false
    return types.includes('Files') || (dt.files?.length ?? 0) > 0
  }

  function onDragEnter(event: DragEvent) {
    if (!hasExternalFiles(event)) return
    event.preventDefault()
    dragDepth += 1
    dragging.value = true
  }

  function onDragOver(event: DragEvent) {
    if (!hasExternalFiles(event)) return
    event.preventDefault()
    if (event.dataTransfer) {
      event.dataTransfer.dropEffect = 'copy'
    }
  }

  function onDragLeave(event: DragEvent) {
    if (!dragging.value && !hasExternalFiles(event)) return
    dragDepth = Math.max(0, dragDepth - 1)
    if (dragDepth === 0) dragging.value = false
  }

  function onDrop(event: DragEvent): boolean {
    const types = Array.from(event.dataTransfer?.types ?? [])
    if (types.includes(INTERNAL_DRAFT_DRAG_MIME)) {
      dragDepth = 0
      dragging.value = false
      return false
    }
    dragDepth = 0
    dragging.value = false
    const files = takeChatFiles(event)
    if (!files.length) return false
    addFiles(files)
    return true
  }

  function dispose() {
    clear()
  }

  if (getCurrentInstance()) {
    onBeforeUnmount(dispose)
  }

  return {
    items,
    imageItems,
    fileItems,
    draftMediaStripItems,
    totalBytes,
    hasItems,
    canAddMore,
    error,
    dragging,
    validateFile,
    addFiles,
    removeItem,
    reorderItems,
    clear,
    takeFiles,
    onPaste,
    onDragEnter,
    onDragOver,
    onDragLeave,
    onDrop,
    dispose,
  }
}
