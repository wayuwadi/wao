import type { Message } from '@/api/conversations'
import { ClipboardImageFetchError, readClipboardImage } from '@/api/imageClipboard'
import { toast } from '@/composables/toast'
import { nativeEmoji } from '@/utils/chatEmoji'
import {
  hasRichOrMarkdownFormat,
  htmlElementToPlainText,
  looksLikeMarkdown,
  renderChatMarkdown,
  safeChatHtml,
  toMarkdownSource,
  toPlainTextWithoutMarkdown,
} from '@/utils/chatFormatting'
import { normalizeChatFilePath } from '@/utils/chatImage'
import type { MessageSegment } from '@/utils/chatMessageSegments'
import { copyText } from '@/utils/clipboard'
import type { ChatCopyImageInput, ChatCopySegment } from '@/utils/desktopHost'
import {
  blobToBase64,
  blobToDataUrl,
  blobToPng,
  isNonRetryableNativeMediaError,
  normalizeCopyError,
  tryReadLoadedImagePng,
  tryReadLocalChatImageBlob,
} from '@/utils/imageClipboard'

export interface ChatCopyImageSource {
  idx: number
  fileName: string
  mediaType: string
  source: File | string
  resolvedSrc?: string
}

export type ChatCopyMode = 'rich' | 'image' | 'text' | 'filename' | 'none'

export interface ChatMessageCopyPlan {
  mode: ChatCopyMode
  label: string
  plainText: string
  markdownText: string
  hasFormattedText: boolean
  fileName: string
  segments: ChatCopySegment[]
  images: ChatCopyImageSource[]
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function extractCleanHtmlAndText(rawHtml: string): { text: string; html: string } {
  const safe = safeChatHtml(rawHtml)
  const root = document.createElement('div')
  root.innerHTML = safe
  root.querySelectorAll('[data-chat-attachment], [data-chat-attachment-key]').forEach((node) => node.remove())
  root.querySelectorAll<HTMLElement>('span[data-chat-emoji]').forEach((node) => {
    const key = node.getAttribute('data-chat-emoji') || ''
    const label = node.getAttribute('aria-label') || node.textContent?.replace(/^\[|\]$/g, '') || ''
    node.replaceWith(nativeEmoji[key] || (label ? `[${label}]` : ''))
  })

  const text = htmlElementToPlainText(root)
  const html = text ? root.innerHTML.trim() : ''
  return { text, html }
}

function plainTextToHtml(text: string): string {
  return text
    .split('\n')
    .map((line) => `<p>${escapeHtml(line)}</p>`)
    .join('')
}

export function extractChatMessageCopyPlan(input: {
  message: Pick<Message, 'body' | 'richBody' | 'recalled' | 'taskCommentMention'>
  segments: MessageSegment[]
  resolveSrc?: (src: string) => string
}): ChatMessageCopyPlan {
  const { message, segments, resolveSrc } = input
  if (message.recalled) {
    return {
      mode: 'none',
      label: '',
      plainText: '',
      markdownText: '',
      hasFormattedText: false,
      fileName: '',
      segments: [],
      images: [],
    }
  }
  if (message.taskCommentMention) {
    const plainText = message.body.trim()
    return {
      mode: plainText ? 'text' : 'none',
      label: plainText ? '复制文字' : '',
      plainText,
      markdownText: plainText,
      hasFormattedText: false,
      fileName: '',
      segments: plainText ? [{ kind: 'text', text: plainText }] : [],
      images: [],
    }
  }

  const images: ChatCopyImageSource[] = []
  const copySegments: ChatCopySegment[] = []
  const textParts: string[] = []
  let firstFileName = ''

  for (const seg of segments) {
    if (seg.kind === 'images') {
      for (const item of seg.items) {
        if (!item.source) continue
        const imageIndex = images.length
        const resolvedSrc = typeof item.source === 'string'
          ? (resolveSrc?.(item.source) || item.source)
          : undefined
        images.push({
          idx: item.idx,
          fileName: item.fileName || `image-${imageIndex + 1}.png`,
          mediaType: item.mediaType || '',
          source: item.source,
          resolvedSrc,
        })
        copySegments.push({ kind: 'image', imageIndex })
      }
    } else if (seg.kind === 'text') {
      const text = seg.text.trim()
      if (text) {
        if (looksLikeMarkdown(seg.text)) {
          const cleanText = toPlainTextWithoutMarkdown({ body: seg.text })
          const renderedHtml = renderChatMarkdown(seg.text)
          textParts.push(cleanText)
          copySegments.push({ kind: 'text', text: cleanText, html: renderedHtml })
        } else {
          textParts.push(seg.text)
          copySegments.push({ kind: 'text', text: seg.text })
        }
      }
    } else if (seg.kind === 'html') {
      const { text, html } = extractCleanHtmlAndText(seg.html)
      if (text) {
        textParts.push(text)
        copySegments.push({ kind: 'text', text, html })
      }
    } else if (seg.kind === 'bot') {
      const { text, html } = extractCleanHtmlAndText(seg.html)
      const combined = [seg.title.trim(), text].filter(Boolean).join('\n').trim()
      if (combined) {
        const botHtml = seg.title.trim()
          ? `<p><strong>${escapeHtml(seg.title.trim())}</strong></p>${html}`
          : html
        textParts.push(combined)
        copySegments.push({ kind: 'text', text: combined, html: botHtml })
      }
    } else if (seg.kind === 'link') {
      const text = message.body.trim() || [seg.link.title, seg.link.href].filter(Boolean).join(' ').trim()
      if (text) {
        textParts.push(text)
        copySegments.push({ kind: 'text', text })
      }
    } else if (seg.kind === 'snapshot') {
      const text = message.body.trim() || [seg.card.title, seg.card.excerpt].filter(Boolean).join('\n').trim()
      if (text) {
        textParts.push(text)
        copySegments.push({ kind: 'text', text })
      }
    } else if (seg.kind === 'file') {
      if (!firstFileName && seg.item.fileName) firstFileName = seg.item.fileName
    }
  }

  const hasFormattedText = hasRichOrMarkdownFormat(message)
  let plainText = ''
  if (!message.richBody) {
    if (hasFormattedText && message.body.trim()) {
      plainText = toPlainTextWithoutMarkdown({ body: message.body })
    } else {
      plainText = message.body.trim() ? message.body : textParts.join('\n').trim()
    }
  } else {
    plainText = textParts.join('\n').trim() || toPlainTextWithoutMarkdown(message)
  }

  const markdownText = hasFormattedText ? toMarkdownSource(message) : plainText

  const hasImages = images.length > 0
  const hasText = plainText.trim().length > 0

  if (hasImages && hasText) {
    if (!copySegments.some((seg) => seg.kind === 'text')) {
      copySegments.push({ kind: 'text', text: plainText })
    }
    return {
      mode: 'rich',
      label: '复制图文',
      plainText,
      markdownText,
      hasFormattedText,
      fileName: firstFileName,
      segments: copySegments,
      images,
    }
  }
  if (hasImages) {
    return {
      mode: 'image',
      label: '复制图片',
      plainText: '',
      markdownText: '',
      hasFormattedText: false,
      fileName: firstFileName,
      segments: copySegments.filter((seg) => seg.kind === 'image'),
      images,
    }
  }
  if (hasText) {
    return {
      mode: 'text',
      label: hasFormattedText ? '复制纯文本（去符号）' : '复制文字',
      plainText,
      markdownText,
      hasFormattedText,
      fileName: firstFileName,
      segments: copySegments,
      images: [],
    }
  }
  if (firstFileName) {
    return {
      mode: 'filename',
      label: '复制文件名',
      plainText: '',
      markdownText: '',
      hasFormattedText: false,
      fileName: firstFileName,
      segments: [],
      images: [],
    }
  }
  return {
    mode: 'none',
    label: '',
    plainText: '',
    markdownText: '',
    hasFormattedText: false,
    fileName: '',
    segments: [],
    images: [],
  }
}

export function buildRichClipboardHtml(
  segments: ChatCopySegment[],
  imageDataUrls: string[],
  imageFileNames: string[],
): string {
  const parts: string[] = ['<meta charset="utf-8"><div>']
  for (const seg of segments) {
    if (seg.kind === 'text') {
      if (seg.html) parts.push(seg.html)
      else if (seg.text) parts.push(plainTextToHtml(seg.text))
    } else if (seg.kind === 'image') {
      const dataUrl = imageDataUrls[seg.imageIndex]
      if (!dataUrl) continue
      const alt = escapeHtml(imageFileNames[seg.imageIndex] || `image-${seg.imageIndex + 1}.png`)
      parts.push(`<p><img src="${dataUrl}" alt="${alt}" style="max-width:100%;height:auto;" /></p>`)
    }
  }
  parts.push('</div>')
  return parts.join('')
}

async function readSourceImageBlob(item: ChatCopyImageSource): Promise<Blob> {
  if (item.source instanceof File) {
    if (!item.source.size || !item.source.type.startsWith('image/')) {
      throw new Error('图片内容读取失败，请重试')
    }
    return item.source
  }
  const canonical = item.source
  const chatPath = normalizeChatFilePath(canonical)
  if (chatPath) {
    try {
      return await readClipboardImage(chatPath)
    } catch (cause) {
      if (cause instanceof ClipboardImageFetchError && cause.retryable) {
        const local = await tryReadLocalChatImageBlob(chatPath, item.resolvedSrc)
        if (local) return local
      }
      throw normalizeCopyError(cause, '原图读取失败，请重试')
    }
  }
  const target = item.resolvedSrc || canonical
  try {
    return await readClipboardImage(target)
  } catch (cause) {
    if (cause instanceof ClipboardImageFetchError && cause.retryable) {
      const fromDom = await tryReadLoadedImagePng(
        item.resolvedSrc ? [canonical, item.resolvedSrc] : [canonical],
      )
      if (fromDom) return fromDom
    }
    throw normalizeCopyError(cause, '原图读取失败，请重试')
  }
}

function isNotAllowedError(cause: unknown): boolean {
  return Boolean(cause && typeof cause === 'object' && 'name' in cause && cause.name === 'NotAllowedError')
}

async function writeViaNativeBridge(plan: ChatMessageCopyPlan): Promise<void> {
  const bridge = window.waoCopyChatMedia!
  const prepared = await Promise.all(
    plan.images.map(async (item): Promise<{ item: ChatCopyImageSource; input: ChatCopyImageInput; chatPath: string | null }> => {
      const chatPath = typeof item.source === 'string' ? normalizeChatFilePath(item.source) : null
      if (chatPath) {
        return {
          item,
          chatPath,
          input: {
            path: chatPath,
            fileName: item.fileName,
            mediaType: item.mediaType,
          },
        }
      }
      const blob = await readSourceImageBlob(item)
      const dataBase64 = await blobToBase64(blob)
      return {
        item,
        chatPath: null,
        input: {
          dataBase64,
          fileName: item.fileName,
          mediaType: blob.type || item.mediaType || 'image/png',
        },
      }
    }),
  )
  const mode = plan.mode === 'rich' ? 'rich' : 'image'
  const text = plan.mode === 'rich' ? plan.plainText : ''
  try {
    await bridge({
      mode,
      text,
      segments: plan.segments,
      images: prepared.map((entry) => entry.input),
    })
    return
  } catch (cause) {
    const err = normalizeCopyError(cause, mode === 'rich' ? '图文复制失败，请重试' : '图片复制失败，请重试')
    if (isNonRetryableNativeMediaError(err.message) || !prepared.some((entry) => entry.chatPath)) {
      throw err
    }
    const fallbackImages: ChatCopyImageInput[] = []
    for (const entry of prepared) {
      if (!entry.chatPath) {
        fallbackImages.push(entry.input)
        continue
      }
      const local = await tryReadLocalChatImageBlob(entry.chatPath, entry.item.resolvedSrc)
      if (!local) throw err
      fallbackImages.push({
        dataBase64: await blobToBase64(local),
        fileName: entry.item.fileName,
        mediaType: local.type || entry.item.mediaType || 'image/png',
      })
    }
    try {
      await bridge({
        mode,
        text,
        segments: plan.segments,
        images: fallbackImages,
      })
    } catch (retryCause) {
      throw normalizeCopyError(retryCause, mode === 'rich' ? '图文复制失败，请重试' : '图片复制失败，请重试')
    }
  }
}

async function loadBrowserAssets(plan: ChatMessageCopyPlan) {
  const blobs = await Promise.all(plan.images.map((item) => readSourceImageBlob(item)))
  const pngBlobs = await Promise.all(blobs.map((blob) => blobToPng(blob)))
  const dataUrls = await Promise.all(
    blobs.map((blob, idx) => blobToDataUrl(blob.type === 'image/webp' ? pngBlobs[idx]! : blob)),
  )
  const fileNames = plan.images.map((item) => item.fileName)
  const html = buildRichClipboardHtml(plan.segments, dataUrls, fileNames)
  return {
    primaryPng: pngBlobs[0]!,
    htmlBlob: new Blob([html], { type: 'text/html' }),
    textBlob: new Blob([plan.plainText], { type: 'text/plain' }),
  }
}

export async function copyChatMessagePlan(plan: ChatMessageCopyPlan): Promise<void> {
  if (plan.mode === 'none') throw new Error('这条消息没有可复制的内容')
  if (plan.mode === 'text') {
    await copyText(plan.plainText)
    return
  }
  if (plan.mode === 'filename') {
    await copyText(plan.fileName)
    return
  }

  if (typeof window !== 'undefined' && typeof window.waoCopyChatMedia === 'function') {
    await writeViaNativeBridge(plan)
    return
  }

  if (!navigator.clipboard?.write || typeof ClipboardItem === 'undefined') {
    throw new Error('当前浏览器不支持复制图片，请在 HTTPS 或本机浏览器中重试')
  }

  if (plan.mode === 'image' && plan.images.length === 1) {
    const pngPromise = readSourceImageBlob(plan.images[0]!).then((blob) => blobToPng(blob))
    let loadError: unknown
    void pngPromise.catch((cause) => { loadError = cause })
    try {
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': pngPromise })])
      return
    } catch (cause) {
      if (loadError instanceof Error) throw loadError
      if (isNotAllowedError(cause)) throw new Error('浏览器未允许复制图片，请保持页面在前台后重试')
      throw new Error('图片复制失败，请重试')
    }
  }

  const assetsPromise = loadBrowserAssets(plan)
  let loadError: unknown
  void assetsPromise.catch((cause) => { loadError = cause })

  if (plan.mode === 'image') {
    try {
      await navigator.clipboard.write([
        new ClipboardItem({
          'image/png': assetsPromise.then((a) => a.primaryPng),
          'text/html': assetsPromise.then((a) => a.htmlBlob),
        }),
      ])
      return
    } catch (cause) {
      if (loadError instanceof Error) throw loadError
      if (isNotAllowedError(cause)) throw new Error('浏览器未允许复制图片，请保持页面在前台后重试')
      const assets = await assetsPromise
      try {
        await navigator.clipboard.write([new ClipboardItem({ 'image/png': assets.primaryPng })])
      } catch (fallbackCause) {
        if (isNotAllowedError(fallbackCause)) throw new Error('浏览器未允许复制图片，请保持页面在前台后重试')
        throw new Error('图片复制失败，请重试')
      }
      return
    }
  }

  try {
    await navigator.clipboard.write([
      new ClipboardItem({
        'text/html': assetsPromise.then((a) => a.htmlBlob),
        'image/png': assetsPromise.then((a) => a.primaryPng),
        'text/plain': assetsPromise.then((a) => a.textBlob),
      }),
    ])
  } catch (cause) {
    if (loadError instanceof Error) throw loadError
    if (isNotAllowedError(cause)) throw new Error('浏览器未允许复制图文，请保持页面在前台后重试')
    const assets = await assetsPromise
    try {
      await navigator.clipboard.write([
        new ClipboardItem({
          'text/html': assets.htmlBlob,
          'text/plain': assets.textBlob,
        }),
      ])
    } catch (fallbackCause) {
      if (isNotAllowedError(fallbackCause)) throw new Error('浏览器未允许复制图文，请保持页面在前台后重试')
      throw new Error('图文复制失败，请重试')
    }
  }
}

export async function copyChatMessageWithToast(plan: ChatMessageCopyPlan): Promise<void> {
  if (plan.mode === 'text' || plan.mode === 'filename') {
    await copyChatMessagePlan(plan)
    return
  }
  try {
    await copyChatMessagePlan(plan)
    toast(plan.mode === 'rich' ? '图文已复制' : '图片已复制', 'ri-file-copy-line')
  } catch (cause) {
    toast(
      normalizeCopyError(cause, plan.mode === 'rich' ? '图文复制失败，请重试' : '图片复制失败，请重试').message,
      'ri-error-warning-line',
    )
  }
}

export async function copyChatPlainTextWithToast(plan: ChatMessageCopyPlan): Promise<void> {
  if (!plan.plainText.trim()) {
    toast('这条消息没有可复制的纯文本内容', 'ri-error-warning-line')
    return
  }
  await copyText(plan.plainText)
  toast('已复制纯文本（去符号）', 'ri-file-text-line')
}

export async function copyChatMarkdownWithToast(plan: ChatMessageCopyPlan): Promise<void> {
  const source = plan.markdownText || plan.plainText
  if (!source.trim()) {
    toast('这条消息没有可复制的 Markdown 内容', 'ri-error-warning-line')
    return
  }
  await copyText(source)
  toast('已复制 Markdown 原文', 'ri-markdown-line')
}
