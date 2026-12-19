import { unzipSync } from 'fflate'

const textExtensions = /^(?:txt|log|mjs|cjs|jsonc|scss|bash|zsh|csv|tsv|jsonl?|xml|ya?ml|toml|ini|sql|css|js|jsx|ts|tsx|vue|py|java|kt|c|h|cpp|cs|go|rs|rb|sh|ps1|conf|properties|diff|patch)$/
const videoExtensions = /^(?:mp4|webm|mov|m4v|ogv)$/
const maxPreviewBytes = 2 * 1024 * 1024
const maxPackageBytes = 8 * 1024 * 1024

export type ChatFileKind = 'html' | 'markdown' | 'text' | 'pdf' | 'docx' | 'xlsx' | 'pptx' | 'video' | 'other'
export type ChatDocumentPreview = {
  kind: 'markdown' | 'text' | 'docx' | 'xlsx' | 'pptx'
  text: string
  truncated: boolean
} | { kind: 'html'; text: string } | { kind: 'pdf'; bytes: ArrayBuffer }

export function chatFileExtension(name: string) {
  return /\.([a-z0-9]{1,12})$/i.exec(name)?.[1]?.toLowerCase() ?? ''
}

export function isPlayableVideo(name: string, mediaType = ''): boolean {
  const mime = mediaType.split(';', 1)[0]?.trim().toLowerCase() ?? ''
  // iOS 语音消息可能使用 .mp4 后缀并携带 audio/mp4 MIME，不能误判为视频。
  if (mime.startsWith('audio/')) return false
  if (mime.startsWith('video/')) return true
  return videoExtensions.test(chatFileExtension(name))
}

export function videoMimeType(name: string, mediaType = ''): string {
  const mime = mediaType.split(';', 1)[0]?.trim().toLowerCase() ?? ''
  if (mime.startsWith('video/')) return mime
  const ext = chatFileExtension(name)
  if (ext === 'mov') return 'video/quicktime'
  if (ext === 'webm') return 'video/webm'
  if (ext === 'ogv') return 'video/ogg'
  return 'video/mp4'
}

export function isReadableText(name: string) {
  return ['markdown','text','html'].includes(chatFileKind(name,''))
}

export function chatFileKind(name: string, mediaType: string): ChatFileKind {
  const ext = chatFileExtension(name)
  if (ext === 'html' || ext === 'htm' || /^text\/html(?:;|$)/i.test(mediaType)) return 'html'
  if (ext === 'md' || ext === 'markdown' || mediaType === 'text/markdown') return 'markdown'
  if (ext === 'pdf' || mediaType === 'application/pdf') return 'pdf'
  if (ext === 'docx' || ext === 'xlsx' || ext === 'pptx') return ext
  if (isPlayableVideo(name, mediaType)) return 'video'
  if (textExtensions.test(ext) || mediaType.startsWith('text/')) return 'text'
  return 'other'
}

function nodes(root: Document | Element, tag: string) {
  return Array.from(root.getElementsByTagNameNS('*', tag))
}

function decodeText(bytes: Uint8Array) {
  const encoding = bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf-16le'
    : bytes[0] === 0xfe && bytes[1] === 0xff ? 'utf-16be' : 'utf-8'
  const text = new TextDecoder(encoding).decode(bytes)
  if (text.includes('\0')) throw new Error('文件内容无法按文本预览，请下载原文件。')
  return text
}

async function previewOffice(file: Blob, kind: 'docx' | 'xlsx' | 'pptx'): Promise<ChatDocumentPreview> {
  const matchPart = {
    docx: /^word\/document\.xml$/,
    xlsx: /^xl\/(?:worksheets\/sheet\d+|sharedStrings)\.xml$/,
    pptx: /^ppt\/slides\/slide\d+\.xml$/,
  }[kind]
  let decodedBytes = 0
  let partCount = 0
  let truncated = false
  const parts = unzipSync(new Uint8Array(await file.arrayBuffer()), {
    filter: (part) => {
      if (!matchPart.test(part.name)) return false
      if (++partCount > 120 || part.originalSize > maxPreviewBytes || decodedBytes + part.originalSize > maxPackageBytes) {
        truncated = true
        return false
      }
      decodedBytes += part.originalSize
      return true
    },
  })
  function xml(path: string) {
    const bytes = parts[path]
    if (!bytes) return undefined
    const source = decodeText(bytes)
    if (/<!DOCTYPE/i.test(source)) throw new Error('文件包含不支持的文档定义。')
    const result = new DOMParser().parseFromString(source, 'application/xml')
    if (result.querySelector('parsererror')) throw new Error('文件内容无法解析，请下载原文件。')
    return result
  }

  const paragraphs = (root: Document) => nodes(root, 'p')
    .map(paragraph => nodes(paragraph, 't').map(value => value.textContent).join(''))
    .join('\n')
  const paths = Object.keys(parts).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
  const lines: string[] = []
  if (kind === 'docx') {
    const body = xml('word/document.xml')
    if (body) lines.push(paragraphs(body))
  } else if (kind === 'pptx') {
    for (const path of paths) {
      const slide = xml(path)
      if (slide) lines.push('第 ' + /slide(\d+)\.xml$/.exec(path)?.[1] + ' 页\n' + paragraphs(slide))
    }
  } else {
    const shared = xml('xl/sharedStrings.xml')
    const names = shared ? nodes(shared, 'si').map(item => nodes(item, 't').map(value => value.textContent).join('')) : []
    for (const path of paths.filter(path => path.includes('/worksheets/'))) {
      const sheet = xml(path)
      if (!sheet) continue
      const rows = nodes(sheet, 'row')
      truncated ||= rows.length > 100
      lines.push('工作表 ' + /sheet(\d+)\.xml$/.exec(path)?.[1])
      for (const row of rows.slice(0, 100)) {
        const cells = nodes(row, 'c')
        truncated ||= cells.length > 25
        const values = cells.slice(0, 25).map(cell => {
          const type = cell.getAttribute('t')
          if (type === 'inlineStr') return nodes(cell, 't').map(value => value.textContent).join('')
          const value = nodes(cell, 'v')[0]?.textContent ?? ''
          return type === 's' && value ? names[Number(value)] ?? '' : value
        })
        lines.push(values.join('\t'))
      }
    }
  }
  if (!lines.length) throw new Error(truncated ? '文件内容超出预览范围，请下载原文件。' : '文件内容无法解析，请下载原文件。')
  const text = lines.join('\n\n')
  return { kind, text: text.slice(0, maxPreviewBytes), truncated: truncated || text.length > maxPreviewBytes }
}

export async function loadChatDocumentPreview(file: Blob, kind: Exclude<ChatFileKind, 'other' | 'video'>): Promise<ChatDocumentPreview> {
  if (kind === 'html') {
    if (file.size > 20 * 1024 * 1024) throw new Error('网页超过 20 MB，请下载原文件查看。')
    const text = decodeText(new Uint8Array(await file.arrayBuffer()))
    if (!text.trim()) throw new Error('网页内容为空。')
    return { kind, text }
  }
  if (kind === 'pdf') return { kind, bytes: await file.arrayBuffer() }
  if (kind === 'docx' || kind === 'xlsx' || kind === 'pptx') {
    try { return await previewOffice(file, kind) }
    catch {
      throw new Error('暂时无法预览此文档，请下载原文件。')
    }
  }
  const bytes = new Uint8Array(await file.slice(0, maxPreviewBytes).arrayBuffer())
  return { kind, text: decodeText(bytes), truncated: file.size > maxPreviewBytes }
}
