import { toRaw } from 'vue'
import type { Doc, ImageRef, RichDocNode, TaskStep } from '@/types'
import { apiGetTask, apiShareTask, fetchDoc } from '@/api/board'
import { resolvedRichContent } from './richDoc'
import { chatCardLink } from './chatCard'

export type ShareSource = { kind: 'drawing'; id: string } | TextSource
type TextSource =
  | { kind: 'note' | 'document'; id: string }
  | { kind: 'task'; id: string; subId?: string; openOnly?: boolean }

export type SnapshotKind = TextSource['kind']

export interface ChatSnapshotV2Image {
  idx: number
  alt: string
  fileName: string
  width?: number
  height?: number
}

export interface ChatSnapshotV2Subtask {
  text: string
  done: boolean
  status?: string
  due?: string
  markdown?: string
}

export interface ChatSnapshotV2 {
  v: 2
  kind: SnapshotKind
  sourceId: string
  subId?: string
  title: string
  status?: string
  due?: string
  markdown: string
  images: ChatSnapshotV2Image[]
  subtasks: ChatSnapshotV2Subtask[]
  capturedAt: string
}

export interface SnapshotCompanionAttachment {
  idx: number
  fileName: string
  mediaType: string
  source: File | string
}

export interface SnapshotCard {
  version: 1 | 2
  kind: SnapshotKind
  id: string
  title: string
  excerpt: string
  label: string
  imageCount: number
  images?: SnapshotCompanionAttachment[]
}

export interface ParsedSnapshotContent {
  version: 1 | 2
  kind: SnapshotKind
  sourceId: string
  subId?: string
  title: string
  status?: string
  due?: string
  markdown: string
  images: ChatSnapshotV2Image[]
  subtasks: ChatSnapshotV2Subtask[]
  capturedAt?: string
}

const MAX_TOTAL_BYTES = 20 * 1024 * 1024
const MAX_SNAPSHOT_IMAGES = 19
const labels: Record<SnapshotKind, string> = { note: '小记', document: '文档', task: '待办' }
const acceptedPrefixes: Record<SnapshotKind, string[]> = {
  note: ['[小记] '],
  document: ['[文档] '],
  task: ['[待办] ', '[任务] '],
}
const validId = /^[a-zA-Z0-9_-]{1,128}$/
const v1NamePattern = /^wao-(note|document|task)-v1-([a-zA-Z0-9_-]{1,128})\.txt$/
const v2NamePattern = /^wao-(note|document|task)-v2-([a-zA-Z0-9_-]{1,128})\.json$/
const SAFE_CONVERSATION_FILE_RE = /^\/api\/conversations\/[A-Za-z0-9_-]+\/files\/\d+(?:\/\d+)?$/
const SNAP_IMG_SCHEME_RE = /^wao-snap-img:\/\/(\d+)$/
const MARKDOWN_IMAGE_RE = /!\[([^\]]*)\]\(([^)\s]+)(?:\s+(?:"[^"]*"|'[^']*'))?\)/g
const HTML_IMG_RE = /<img\b[^>]*\bsrc\s*=\s*(?:"([^"]+)"|'([^']+)')[^>]*>/gi
const BARE_KIND_LINES = new Set(['待办', '任务', '小记', '文档', '知识库'])

export function isSafeConversationAttachmentUrl(url: string): boolean {
  return SAFE_CONVERSATION_FILE_RE.test(url)
}

export function parseSnapImageIndex(url: string): number | null {
  const match = SNAP_IMG_SCHEME_RE.exec(url.trim())
  if (!match) return null
  const idx = Number(match[1])
  return Number.isInteger(idx) && idx >= 1 ? idx : null
}

/** 固定格式化为本地 +08:00 时区 ISO 时间戳。 */
export function formatCapturedAt(date: Date = new Date()): string {
  const offsetMinutes = 8 * 60
  const shifted = new Date(date.getTime() + offsetMinutes * 60 * 1000)
  const pad = (n: number) => String(n).padStart(2, '0')
  const y = shifted.getUTCFullYear()
  const m = pad(shifted.getUTCMonth() + 1)
  const d = pad(shifted.getUTCDate())
  const hh = pad(shifted.getUTCHours())
  const mm = pad(shifted.getUTCMinutes())
  const ss = pad(shifted.getUTCSeconds())
  return `${y}-${m}-${d}T${hh}:${mm}:${ss}+08:00`
}

function unwrap<T>(value: T): T {
  return value && typeof value === 'object' ? toRaw(value) : value
}

function serializeInlineMarks(node: RichDocNode): string {
  const raw = unwrap(node)
  let text = raw.text ?? ''
  const marks = unwrap(raw.marks) ?? []
  for (const mark of marks) {
    const rawMark = unwrap(mark)
    const type = rawMark.type
    if (type === 'code') text = `\`${text}\``
    else if (type === 'bold' || type === 'strong') text = `**${text}**`
    else if (type === 'italic' || type === 'em') text = `*${text}*`
    else if (type === 'strike') text = `~~${text}~~`
    else if (type === 'link') {
      const href = String(unwrap(rawMark.attrs)?.href ?? '').trim()
      if (href) text = `[${text}](${href})`
    }
  }
  return text
}

function serializeInlineChildren(nodes?: RichDocNode[]): string {
  if (!nodes?.length) return ''
  return nodes
    .map((child) => {
      const raw = unwrap(child)
      if (raw.type === 'text') return serializeInlineMarks(raw)
      if (raw.type === 'hardBreak') return '  \n'
      if (raw.type === 'image') {
        const attrs = unwrap(raw.attrs) ?? {}
        const src = String(attrs.src ?? '').trim()
        const alt = String(attrs.alt ?? '').trim()
        return src ? `![${alt}](${src})` : ''
      }
      return serializeInlineChildren(unwrap(raw.content))
    })
    .join('')
}

/** 将 TipTap RichDocNode 无损序列化为完整 Markdown，保留分割线、列表、勾选框、代码块、表格与图片。 */
export function serializeRichDocToMarkdown(node: RichDocNode, depth = 0): string {
  const raw = unwrap(node)
  const children = unwrap(raw.content) ?? []
  const attrs = unwrap(raw.attrs) ?? {}

  switch (raw.type) {
    case 'doc':
      return children
        .map((child) => serializeRichDocToMarkdown(child, depth))
        .filter((part) => part.length > 0)
        .join('\n\n')
        .trim()
    case 'paragraph':
      return serializeInlineChildren(children)
    case 'heading': {
      const level = Math.max(1, Math.min(6, Number(attrs.level) || 2))
      return `${'#'.repeat(level)} ${serializeInlineChildren(children)}`
    }
    case 'horizontalRule':
      return '---'
    case 'image': {
      const src = String(attrs.src ?? '').trim()
      const alt = String(attrs.alt ?? '').trim()
      return src ? `![${alt}](${src})` : ''
    }
    case 'blockquote': {
      const inner = children
        .map((child) => serializeRichDocToMarkdown(child, depth))
        .filter(Boolean)
        .join('\n\n')
      return inner
        .split('\n')
        .map((line) => `> ${line}`)
        .join('\n')
    }
    case 'codeBlock': {
      const lang = String(attrs.language ?? '').trim()
      const code = children.map((child) => unwrap(child).text ?? '').join('')
      return `\`\`\`${lang}\n${code}\n\`\`\``
    }
    case 'bulletList':
      return children
        .map((item) => {
          const itemChildren = unwrap(unwrap(item).content) ?? []
          const body = itemChildren
            .map((child) => serializeRichDocToMarkdown(child, depth + 1))
            .filter(Boolean)
            .join('\n')
          const indent = '  '.repeat(depth)
          return `${indent}- ${body.replace(/\n/g, `\n${indent}  `)}`
        })
        .join('\n')
    case 'orderedList': {
      const start = Number(attrs.start) || 1
      return children
        .map((item, idx) => {
          const itemChildren = unwrap(unwrap(item).content) ?? []
          const body = itemChildren
            .map((child) => serializeRichDocToMarkdown(child, depth + 1))
            .filter(Boolean)
            .join('\n')
          const indent = '  '.repeat(depth)
          return `${indent}${start + idx}. ${body.replace(/\n/g, `\n${indent}   `)}`
        })
        .join('\n')
    }
    case 'taskList':
      return children
        .map((item) => {
          const rawItem = unwrap(item)
          const checked = Boolean(unwrap(rawItem.attrs)?.checked)
          const itemChildren = unwrap(rawItem.content) ?? []
          const body = itemChildren
            .map((child) => serializeRichDocToMarkdown(child, depth + 1))
            .filter(Boolean)
            .join('\n')
          const indent = '  '.repeat(depth)
          return `${indent}- [${checked ? 'x' : ' '}] ${body.replace(/\n/g, `\n${indent}  `)}`
        })
        .join('\n')
    case 'table': {
      const rows = children.map((row) => {
        const cells = unwrap(unwrap(row).content) ?? []
        return cells.map((cell) =>
          (unwrap(unwrap(cell).content) ?? [])
            .map((c) => serializeRichDocToMarkdown(c, depth))
            .join(' ')
            .replace(/\|/g, '\\|')
            .trim(),
        )
      })
      if (!rows.length) return ''
      const header = rows[0]!
      const sep = header.map(() => '---')
      const lines = [
        `| ${header.join(' | ')} |`,
        `| ${sep.join(' | ')} |`,
        ...rows.slice(1).map((r) => `| ${r.join(' | ')} |`),
      ]
      return lines.join('\n')
    }
    case 'callout': {
      const inner = children
        .map((child) => serializeRichDocToMarkdown(child, depth))
        .filter(Boolean)
        .join('\n\n')
      return inner
        .split('\n')
        .map((line) => `> ${line}`)
        .join('\n')
    }
    default:
      if (raw.text !== undefined) return serializeInlineMarks(raw)
      return children
        .map((child) => serializeRichDocToMarkdown(child, depth))
        .filter(Boolean)
        .join('\n\n')
  }
}

/** 去除 Markdown 标记与图片语法，提取干净可读纯文本（用于摘要与分享弹窗轻量预览）。 */
export function markdownToReadableText(markdown: string): string {
  if (!markdown) return ''
  return markdown
    .replace(MARKDOWN_IMAGE_RE, '')
    .replace(HTML_IMG_RE, '')
    .replace(/^```[^\n]*\n?([\s\S]*?)^```[ \t]*$/gm, '$1')
    .replace(/^ {0,3}(?:---+|\*\*\*+|___+)[ \t]*$/gm, '')
    .replace(/^ {0,3}#{1,6}[ \t]+/gm, '')
    .replace(/^ {0,3}>[ \t]?/gm, '')
    .replace(/^ {0,3}(?:[-*+][ \t]+\[[ xX]\][ \t]+|[-*+][ \t]+|\d+\.[ \t]+)/gm, '')
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, '$1')
    .replace(/(`+)([^`]+)\1/g, '$2')
    .replace(/(\*\*|__)(.*?)\1/g, '$2')
    .replace(/(\*|_)(.*?)\1/g, '$2')
    .replace(/~~(.*?)~~/g, '$1')
    .replace(/\r\n?/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

/**
 * 自然截断摘要：剔除 Markdown 标记与图片占位，按词/行自然截断，绝不把英文单词拦腰劈断。
 */
export function naturalExcerpt(markdown: string, maxChars = 96): string {
  const plain = markdownToReadableText(markdown).replace(/\s+/g, ' ').trim()
  if (!plain) return ''
  const chars = Array.from(plain)
  if (chars.length <= maxChars) return plain
  let cut = maxChars
  const isWordChar = (ch: string | undefined) => Boolean(ch && /[A-Za-z0-9_-]/.test(ch))
  if (isWordChar(chars[cut - 1]) && isWordChar(chars[cut])) {
    let back = cut - 1
    while (back > 0 && isWordChar(chars[back - 1])) back--
    if (back > Math.floor(maxChars * 0.45)) {
      cut = back
    }
  }
  const head = chars.slice(0, cut).join('').replace(/[\s,.;:!?，。；：！？、-]+$/u, '').trim()
  return (head || chars.slice(0, maxChars).join('').trim()) + '…'
}

function resolveDocMarkdown(doc: Doc): string {
  const content = resolvedRichContent(toRaw(doc))
  if (content.markdown?.trim()) return content.markdown.trim()
  if (content.document) return serializeRichDocToMarkdown(content.document).trim()
  return ''
}

function inferImageMeta(url: string, mime?: string): { ext: string; mime: string } {
  const cleanMime = (mime || '').split(';')[0]?.trim().toLowerCase() || ''
  if (cleanMime === 'image/png') return { ext: 'png', mime: 'image/png' }
  if (cleanMime === 'image/jpeg' || cleanMime === 'image/jpg') return { ext: 'jpg', mime: 'image/jpeg' }
  if (cleanMime === 'image/webp') return { ext: 'webp', mime: 'image/webp' }
  if (cleanMime === 'image/gif') return { ext: 'gif', mime: 'image/gif' }
  const cleanUrl = url.split(/[?#]/)[0]?.toLowerCase() || ''
  if (cleanUrl.endsWith('.jpg') || cleanUrl.endsWith('.jpeg')) return { ext: 'jpg', mime: 'image/jpeg' }
  if (cleanUrl.endsWith('.webp')) return { ext: 'webp', mime: 'image/webp' }
  if (cleanUrl.endsWith('.gif')) return { ext: 'gif', mime: 'image/gif' }
  return { ext: 'png', mime: 'image/png' }
}

function decodeDataUrlToBlob(dataUrl: string): Blob {
  const match = /^data:([^;,]+)?(;base64)?,(.*)$/i.exec(dataUrl)
  if (!match) throw new Error('图片数据格式无效')
  const mime = match[1] || 'image/png'
  const isBase64 = Boolean(match[2])
  const data = match[3] || ''
  if (isBase64) {
    const bin = atob(data)
    const bytes = new Uint8Array(bin.length)
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
    return new Blob([bytes], { type: mime })
  }
  return new Blob([decodeURIComponent(data)], { type: mime })
}

async function fetchImageBlob(url: string): Promise<Blob> {
  if (/^data:image\//i.test(url)) {
    return decodeDataUrlToBlob(url)
  }
  if (typeof fetch !== 'function') {
    throw new Error('当前环境无法读取内嵌图片')
  }
  const target =
    url.startsWith('/') && typeof location !== 'undefined' && location.origin && location.origin !== 'null'
      ? new URL(url, location.origin).href
      : url
  const response = await fetch(target, { credentials: 'same-origin' })
  if (!response.ok) {
    throw new Error(`无法读取内嵌图片（HTTP ${response.status}）`)
  }
  const blob = await response.blob()
  if (!blob.size) throw new Error('内嵌图片为空')
  return blob
}

async function compressImageFileIfPossible(file: File, maxEdge = 1920): Promise<File> {
  if (typeof document === 'undefined' || typeof createImageBitmap !== 'function') return file
  if (file.type === 'image/gif') return file
  try {
    const bitmap = await createImageBitmap(file)
    try {
      const scale = Math.min(1, maxEdge / Math.max(bitmap.width, bitmap.height))
      const width = Math.max(1, Math.round(bitmap.width * scale))
      const height = Math.max(1, Math.round(bitmap.height * scale))
      const canvas = document.createElement('canvas')
      canvas.width = width
      canvas.height = height
      const ctx = canvas.getContext('2d')
      if (!ctx) return file
      ctx.drawImage(bitmap, 0, 0, width, height)
      const blob = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob(resolve, 'image/jpeg', 0.84),
      )
      if (!blob || blob.size >= file.size) return file
      const name = file.name.replace(/\.[a-z0-9]+$/i, '') + '.jpg'
      return new File([blob], name, { type: 'image/jpeg' })
    } finally {
      bitmap.close?.()
    }
  } catch {
    return file
  }
}

interface ExtractedImagesResult {
  markdown: string
  subtasks: ChatSnapshotV2Subtask[]
  images: ChatSnapshotV2Image[]
  files: File[]
}

async function materializeSnapshotImages(
  rawMarkdown: string,
  extraImages: ImageRef[] | undefined,
  rawSubtasks: Array<{
    text: string
    done: boolean
    status?: string
    due?: string
    markdown?: string
    images?: ImageRef[]
  }>,
): Promise<ExtractedImagesResult> {
  const urlToIdx = new Map<string, number>()
  const collected: Array<{ idx: number; url: string; alt: string }> = []

  const registerUrl = (rawUrl: string, rawAlt: string): number => {
    const url = rawUrl.trim()
    const existing = urlToIdx.get(url)
    if (existing !== undefined) return existing
    if (collected.length >= MAX_SNAPSHOT_IMAGES) {
      throw new Error(`单条分享最多支持 ${MAX_SNAPSHOT_IMAGES} 张内嵌图片，请精简后重试`)
    }
    const idx = collected.length + 1
    urlToIdx.set(url, idx)
    collected.push({ idx, url, alt: rawAlt.trim() || `图片 ${idx}` })
    return idx
  }

  const rewriteMarkdown = (md: string): string => {
    let next = md.replace(MARKDOWN_IMAGE_RE, (_full, alt: string, url: string) => {
      if (parseSnapImageIndex(url) !== null) return `![${alt}](${url})`
      const idx = registerUrl(url, alt)
      return `![${alt}](wao-snap-img://${idx})`
    })
    next = next.replace(HTML_IMG_RE, (full, src1: string | undefined, src2: string | undefined) => {
      const url = (src1 || src2 || '').trim()
      if (!url) return full
      const altMatch = /\balt\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(full)
      const alt = (altMatch?.[1] || altMatch?.[2] || '').trim()
      const idx = registerUrl(url, alt)
      return `![${alt}](wao-snap-img://${idx})`
    })
    return next
  }

  let markdown = rewriteMarkdown(rawMarkdown)
  const appendedMain: string[] = []
  for (const img of extraImages ?? []) {
    if (!img?.url?.trim()) continue
    const alreadyReferenced = urlToIdx.has(img.url.trim())
    const idx = registerUrl(img.url, img.name || '')
    if (!alreadyReferenced) {
      appendedMain.push(`![${(img.name || `图片 ${idx}`).trim()}](wao-snap-img://${idx})`)
    }
  }
  if (appendedMain.length) {
    markdown = [markdown.trim(), appendedMain.join('\n\n')].filter(Boolean).join('\n\n')
  }

  const subtasks: ChatSnapshotV2Subtask[] = rawSubtasks.map((sub) => {
    let subMd = sub.markdown ? rewriteMarkdown(sub.markdown) : ''
    const appendedSub: string[] = []
    for (const img of sub.images ?? []) {
      if (!img?.url?.trim()) continue
      const alreadyReferenced = urlToIdx.has(img.url.trim())
      const idx = registerUrl(img.url, img.name || '')
      if (!alreadyReferenced) {
        appendedSub.push(`![${(img.name || `图片 ${idx}`).trim()}](wao-snap-img://${idx})`)
      }
    }
    if (appendedSub.length) {
      subMd = [subMd.trim(), appendedSub.join('\n\n')].filter(Boolean).join('\n\n')
    }
    return {
      text: sub.text,
      done: sub.done,
      ...(sub.status ? { status: sub.status } : {}),
      ...(sub.due ? { due: sub.due } : {}),
      ...(subMd.trim() ? { markdown: subMd.trim() } : {}),
    }
  })

  const images: ChatSnapshotV2Image[] = []
  const files: File[] = []
  for (const entry of collected) {
    const blob = await fetchImageBlob(entry.url)
    const meta = inferImageMeta(entry.url, blob.type)
    const fileName = `snap-${entry.idx}.${meta.ext}`
    const file = new File([blob], fileName, { type: meta.mime })
    files.push(file)
    images.push({ idx: entry.idx, alt: entry.alt, fileName })
  }

  return { markdown, subtasks, images, files }
}

function buildSnapshotV2(params: {
  kind: SnapshotKind
  id: string
  subId?: string
  rawTitle: string
  status?: string
  due?: string
  markdown: string
  images?: ChatSnapshotV2Image[]
  imageFiles?: File[]
  subtasks?: ChatSnapshotV2Subtask[]
  previewText?: string
  capturedAt?: string
}) {
  const label = labels[params.kind]
  const title = params.rawTitle.replace(/\s+/g, ' ').trim() || '未命名' + label
  if (!validId.test(params.id)) throw new Error('请先保存并同步后重试')
  const markdown = params.markdown.trim()
  const subtasks = params.subtasks ?? []
  const images = params.images ?? []
  const imageFiles = params.imageFiles ?? []
  const hasSubtaskContent = subtasks.length > 0
  if (!markdown && !hasSubtaskContent && !images.length) {
    throw new Error('这篇' + label + '没有可分享的正文内容')
  }

  const payload: ChatSnapshotV2 = {
    v: 2,
    kind: params.kind,
    sourceId: params.id,
    ...(params.subId ? { subId: params.subId } : {}),
    title,
    ...(params.status ? { status: params.status } : {}),
    ...(params.due ? { due: params.due } : {}),
    markdown,
    images,
    subtasks,
    capturedAt: params.capturedAt ?? formatCapturedAt(),
  }

  const jsonString = JSON.stringify(payload)
  const file = new File([jsonString], `wao-${params.kind}-v2-${params.id}.json`, {
    type: 'application/json',
  })
  const files = [file, ...imageFiles]
  const totalBytes = files.reduce((sum, item) => sum + item.size, 0)
  if (totalBytes > MAX_TOTAL_BYTES) {
    throw new Error('分享内容与内嵌图片超过聊天附件的 20 MiB 限制，请精简图片后重试')
  }

  const textParts = [
    params.previewText ?? markdownToReadableText(markdown),
    ...subtasks.map((s) => [s.text, s.markdown ? markdownToReadableText(s.markdown) : ''].filter(Boolean).join('\n')),
  ].filter(Boolean)
  const text = textParts.join('\n\n').trim() || (images.length ? `[含 ${images.length} 张图片]` : title)
  const excerptSource = markdownToReadableText(markdown) || text
  const excerpt = naturalExcerpt(excerptSource, 96) || (images.length ? `含 ${images.length} 张图片` : title)
  const body = '[' + label + '] ' + Array.from(title).slice(0, 160).join('') + '\n' + excerpt

  return {
    kind: params.kind,
    title,
    text,
    markdown,
    images,
    payload,
    file,
    files,
    body,
  }
}

export type ChatSnapshot =
  | ReturnType<typeof buildSnapshotV2>
  | {
      kind: 'drawing'
      title: string
      body: string
      file: File
      files?: File[]
      text?: never
      images?: never
    }

/** 同步构造纯文档 v2 快照（不含异步拉图）；需要带图分享请使用 loadChatSnapshot。 */
export function documentSnapshot(doc: Doc) {
  if (doc.bodyLoaded === false || (doc.pageType && doc.pageType !== 'document')) {
    throw new Error('仅支持已保存的文字文档')
  }
  const markdown = resolveDocMarkdown(doc)
  return buildSnapshotV2({
    kind: doc.kbId === 'kb-notes' ? 'note' : 'document',
    id: doc.id,
    rawTitle: doc.title,
    markdown,
  })
}

async function ensureWithinTotalLimit(jsonSize: number, imageFiles: File[]): Promise<File[]> {
  let current = imageFiles
  const sum = (list: File[]) => jsonSize + list.reduce((acc, f) => acc + f.size, 0)
  if (sum(current) <= MAX_TOTAL_BYTES) return current
  const compressed: File[] = []
  for (const file of current) {
    compressed.push(await compressImageFileIfPossible(file, 1920))
  }
  current = compressed
  if (sum(current) <= MAX_TOTAL_BYTES) return current
  const tighter: File[] = []
  for (const file of current) {
    tighter.push(await compressImageFileIfPossible(file, 1280))
  }
  return tighter
}

function stepStatusLabel(step: TaskStep): string | undefined {
  if (step.done) return '已完成'
  return step.status || undefined
}

// 仅从发送人的已保存版本提取快照内容，不序列化评论、草稿或关联私有权限。
export async function loadChatSnapshot(source: ShareSource, member: string): Promise<ChatSnapshot> {
  if (!member || !validId.test(source.id)) throw new Error('请先登录并选择已保存的内容')
  if (source.kind === 'drawing') {
    const { fetchDrawing } = await import('@/api/drawings')
    const drawing = await fetchDrawing(source.id)
    if (drawing.id !== source.id || !(drawing.canShare ?? !drawing.docId)) {
      throw new Error('没有分享此草图的权限')
    }
    const { renderDrawingImage } = await import('./drawingImageExport')
    const image = await renderDrawingImage(drawing.sceneJson, 'png')
    if (image.size > MAX_TOTAL_BYTES) throw new Error('草图图片超过聊天附件的 20 MiB 限制')
    const title = drawing.title.replace(/\s+/g, ' ').trim() || '未命名草图'
    const file = new File([image], '草图.png', { type: 'image/png' })
    return { kind: 'drawing', title, body: '[草图] ' + title, file, files: [file] }
  }

  if (source.kind !== 'task') {
    const doc = await fetchDoc(source.id)
    if (doc.id !== source.id || (source.kind === 'note' && doc.kbId !== 'kb-notes')) {
      throw new Error('找不到要分享的内容')
    }
    if (doc.kbId === 'kb-notes' && doc.author !== member) {
      throw new Error('只能分享自己已保存的小记')
    }
    if (doc.bodyLoaded === false || (doc.pageType && doc.pageType !== 'document')) {
      throw new Error('仅支持已保存的文字文档')
    }
    const rawMarkdown = resolveDocMarkdown(doc)
    const extracted = await materializeSnapshotImages(rawMarkdown, undefined, [])
    const sizedFiles = await ensureWithinTotalLimit(rawMarkdown.length * 2 + 512, extracted.files)
    const images = extracted.images.map((img, i) => ({
      ...img,
      fileName: sizedFiles[i]?.name || img.fileName,
    }))
    return buildSnapshotV2({
      kind: doc.kbId === 'kb-notes' ? 'note' : 'document',
      id: doc.id,
      rawTitle: doc.title,
      markdown: extracted.markdown,
      images,
      imageFiles: sizedFiles,
    })
  }

  const task = await apiGetTask(source.id)
  if (task.id !== source.id) throw new Error('找不到要分享的任务')

  if (source.subId) {
    const sub = task.subs.find((s, i) => (s.id || task.id + '#' + i) === source.subId)
    if (!sub) throw new Error('找不到要分享的子任务')
    const rawMd = (sub.desc ?? '').trim()
    const extracted = await materializeSnapshotImages(rawMd, sub.images, [])
    const sizedFiles = await ensureWithinTotalLimit(rawMd.length * 2 + 512, extracted.files)
    const images = extracted.images.map((img, i) => ({
      ...img,
      fileName: sizedFiles[i]?.name || img.fileName,
    }))
    const status = stepStatusLabel(sub)
    const previewParts = [status || '未完成', sub.due || '', markdownToReadableText(extracted.markdown)].filter(Boolean)
    return buildSnapshotV2({
      kind: 'task',
      id: task.id,
      subId: sub.id || source.subId,
      rawTitle: sub.text,
      status,
      due: sub.due || undefined,
      markdown: extracted.markdown,
      images,
      imageFiles: sizedFiles,
      previewText: previewParts.join('\n'),
    })
  }

  const saved = source.openOnly ? await apiShareTask(task.id, true) : task
  const rawMd = (saved.desc ?? '').trim()
  const rawSubtasks = (saved.subs ?? []).map((s) => ({
    text: s.text,
    done: Boolean(s.done),
    status: stepStatusLabel(s),
    due: s.due || undefined,
    markdown: (s.desc ?? '').trim() || undefined,
    images: s.images,
  }))
  const extracted = await materializeSnapshotImages(rawMd, saved.images, rawSubtasks)
  const sizedFiles = await ensureWithinTotalLimit(rawMd.length * 2 + 1024, extracted.files)
  const images = extracted.images.map((img, i) => ({
    ...img,
    fileName: sizedFiles[i]?.name || img.fileName,
  }))
  return buildSnapshotV2({
    kind: 'task',
    id: task.id,
    rawTitle: saved.title,
    status: saved.status || undefined,
    due: saved.due || undefined,
    markdown: extracted.markdown,
    images,
    imageFiles: sizedFiles,
    subtasks: extracted.subtasks,
  })
}

// 只有单独发送的站内内容链接可选择附带快照副本。限时令牌链接保留原有有效期。
export function sourceForChatLink(body: string, safeHtml: string): ShareSource | undefined {
  const link = chatCardLink(body, safeHtml)
  if (!link) return
  const url = new URL(link.href)
  if (link.kind === 'task') {
    return {
      kind: 'task',
      id: link.taskId,
      subId: link.subId,
      openOnly: url.searchParams.get('openOnly') === 'true',
    }
  }
  if (link.kind === 'note') return { kind: 'note', id: url.searchParams.get('note')! }
  if (link.kind === 'document' && url.pathname.startsWith('/kb/')) {
    return { kind: 'document', id: url.searchParams.get('doc')! }
  }
}

/** 识别 v2 JSON 快照与历史 v1 .txt 快照卡片；文件名仅用于识别，读取一律走会话附件权限。 */
export function chatSnapshotCard(body: string, fileName: string): SnapshotCard | undefined {
  const v2 = v2NamePattern.exec(fileName)
  const v1 = v2 ? null : v1NamePattern.exec(fileName)
  const match = v2 || v1
  if (!match) return
  const version: 1 | 2 = v2 ? 2 : 1
  const kind = match[1] as SnapshotKind
  const id = match[2]!
  const prefix = acceptedPrefixes[kind].find((p) => body.startsWith(p))
  if (!prefix) return
  const [title, excerpt, extra] = body.slice(prefix.length).split('\n')
  if (title && excerpt && extra === undefined) {
    return {
      version,
      kind,
      id,
      title,
      excerpt,
      label: labels[kind],
      imageCount: 0,
    }
  }
}

/** 剥离历史 v1 .txt 副本开头的重复标题与紧随的裸类型行（如单独一行「待办」/「小记」/「文档」）。 */
export function cleanLegacyV1SnapshotText(rawText: string, title?: string): string {
  let text = rawText.replace(/\r\n?/g, '\n')
  const trimmedTitle = title?.trim()
  if (trimmedTitle) {
    if (text.startsWith(trimmedTitle + '\n\n')) {
      text = text.slice(trimmedTitle.length + 2)
    } else if (text.startsWith(trimmedTitle + '\n')) {
      text = text.slice(trimmedTitle.length + 1)
    }
  }
  const lines = text.split('\n')
  while (lines.length && !lines[0]!.trim()) lines.shift()
  if (lines.length && BARE_KIND_LINES.has(lines[0]!.trim())) {
    lines.shift()
    while (lines.length && !lines[0]!.trim()) lines.shift()
  }
  return lines.join('\n').trim()
}

/** 解析会话附件文本为统一阅读结构（v2 JSON 或历史 v1 .txt）。 */
export function parseChatSnapshotPayload(rawText: string, card: SnapshotCard): ParsedSnapshotContent {
  if (card.version === 2) {
    try {
      const parsed = JSON.parse(rawText) as Partial<ChatSnapshotV2>
      if (parsed && parsed.v === 2 && typeof parsed.markdown === 'string') {
        return {
          version: 2,
          kind: parsed.kind === 'note' || parsed.kind === 'document' || parsed.kind === 'task'
            ? parsed.kind
            : card.kind,
          sourceId: typeof parsed.sourceId === 'string' && parsed.sourceId ? parsed.sourceId : card.id,
          subId: typeof parsed.subId === 'string' ? parsed.subId : undefined,
          title: typeof parsed.title === 'string' && parsed.title.trim() ? parsed.title.trim() : card.title,
          status: typeof parsed.status === 'string' && parsed.status.trim() ? parsed.status.trim() : undefined,
          due: typeof parsed.due === 'string' && parsed.due.trim() ? parsed.due.trim() : undefined,
          markdown: parsed.markdown,
          images: Array.isArray(parsed.images)
            ? parsed.images.filter(
                (img): img is ChatSnapshotV2Image =>
                  Boolean(img && typeof img.idx === 'number' && Number.isInteger(img.idx) && img.idx >= 1),
              )
            : [],
          subtasks: Array.isArray(parsed.subtasks)
            ? parsed.subtasks.filter(
                (sub): sub is ChatSnapshotV2Subtask =>
                  Boolean(sub && typeof sub.text === 'string'),
              )
            : [],
          capturedAt: typeof parsed.capturedAt === 'string' ? parsed.capturedAt : undefined,
        }
      }
    } catch {
      // 回落为纯文本解析，防止损坏附件白屏
    }
  }
  return {
    version: 1,
    kind: card.kind,
    sourceId: card.id,
    title: card.title,
    markdown: cleanLegacyV1SnapshotText(rawText, card.title),
    images: [],
    subtasks: [],
  }
}
