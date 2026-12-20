import { apiUploadImage } from '@/api/board'
import * as im from '@/api/conversations'
import { chatImageType, detectImageMime } from '@/utils/chatImage'
import {
  chatAttachmentKey,
  collectChatImageRefs,
  type ChatNoteAttachment,
} from '@/utils/chatNotePayload'

const MATERIALIZED_IMAGE_URL_RE = /^\/api\/images\/[A-Za-z0-9_-]+\/raw$/
const MATERIALIZE_BATCH_LIMIT = 50

function errorStatus(error: unknown): number | undefined {
  if (!error || typeof error !== 'object') return undefined
  const record = error as { status?: number; response?: { status?: number } }
  return record.response?.status ?? record.status
}

function defaultSource(target: im.ChatImageMaterializeTarget): string {
  return target === 'note' ? '小记 · 聊天转存' : '任务 · 聊天转存'
}

export async function materializeChatAttachments(input: {
  roomId: string
  target: im.ChatImageMaterializeTarget
  messages: im.Message[]
  attachmentsFor: (m: im.Message) => ChatNoteAttachment[]
  cache?: Map<string, string>
  signal?: AbortSignal
}): Promise<Map<string, string>> {
  const refs = collectChatImageRefs(input.messages, input.attachmentsFor)
  const result = new Map<string, string>()
  const missing: im.MaterializeChatImageRef[] = []

  for (const ref of refs) {
    const key = chatAttachmentKey(ref.seq, ref.idx)
    const cached = input.cache?.get(key)
    if (cached && MATERIALIZED_IMAGE_URL_RE.test(cached)) {
      result.set(key, cached)
    } else {
      missing.push(ref)
    }
  }

  if (!missing.length) return result

  let fallbackNeeded = false
  for (let start = 0; start < missing.length; start += MATERIALIZE_BATCH_LIMIT) {
    const chunk = missing.slice(start, start + MATERIALIZE_BATCH_LIMIT)
    try {
      const materialized = await im.materializeChatImages(input.roomId, {
        target: input.target,
        attachments: chunk,
      })
      for (const item of materialized) {
        if (item && MATERIALIZED_IMAGE_URL_RE.test(item.url)) {
          const key = chatAttachmentKey(item.seq, item.idx)
          result.set(key, item.url)
          input.cache?.set(key, item.url)
        }
      }
      for (const ref of chunk) {
        const key = chatAttachmentKey(ref.seq, ref.idx)
        if (!result.has(key)) {
          throw new Error('部分聊天图片转存失败，请重试')
        }
      }
    } catch (error) {
      const status = errorStatus(error)
      if (status !== 404 && status !== 405) {
        throw error
      }
      fallbackNeeded = true
      break
    }
  }
  if (!fallbackNeeded) return result

  // 兼容尚未部署物化接口的旧服务端：逐张下载原图后独立上传图床（仅处理尚未物化的条目）。
  const attByKey = new Map<string, ChatNoteAttachment>()
  for (const m of input.messages) {
    if (m.recalled || m.seq <= 0) continue
    for (const att of input.attachmentsFor(m)) {
      attByKey.set(chatAttachmentKey(m.seq, att.idx), att)
    }
  }
  const source = defaultSource(input.target)
  const signal = input.signal ?? new AbortController().signal

  for (const ref of missing) {
    const key = chatAttachmentKey(ref.seq, ref.idx)
    if (result.has(key)) continue
    const att = attByKey.get(key)
    const blob = await im.readConversationFile(im.fileUrl(input.roomId, ref.seq, ref.idx), signal)
    const headBytes = new Uint8Array(await blob.slice(0, 12).arrayBuffer())
    const mime =
      chatImageType(att?.fileName || '', blob.type || att?.mediaType) ||
      detectImageMime(headBytes) ||
      'image/png'
    const fileName = att?.fileName?.trim() || 'image.png'
    const uploaded = await apiUploadImage(new File([blob], fileName, { type: mime }), source, undefined, {
      signal,
    })
    if (!uploaded?.url || !MATERIALIZED_IMAGE_URL_RE.test(uploaded.url)) {
      throw new Error('图片上传未返回有效地址，请重试')
    }
    result.set(key, uploaded.url)
    input.cache?.set(key, uploaded.url)
  }

  return result
}
