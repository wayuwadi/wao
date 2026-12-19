import { fetchTextAsset } from '@/api/board'
import { readConversationFile } from '@/api/conversations'
import { readMaterial } from '@/api/materials'
import { chatFileKind, loadChatDocumentPreview } from './chatFilePreview'
import type { Material } from './materials'

export interface Match {
  excerpt: string
  page?: number
}
export interface MaterialMatches {
  hits: Match[]
  partial: boolean
}

export function matchText(text: string, query: string, page?: number): Match[] {
  const source = text.normalize('NFKC').replace(/\s+/g, ' ')
  const needle = query.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase()
  if (!needle) return []
  const hits: Match[] = []
  const normalized = source.toLowerCase()
  for (
    let at = normalized.indexOf(needle);
    at >= 0 && hits.length < 4;
    at = normalized.indexOf(needle, at + needle.length)
  ) {
    hits.push({
      page,
      excerpt:
        (at > 48 ? '…' : '') +
        source.slice(Math.max(0, at - 48), at + needle.length + 72) +
        (at + needle.length + 72 < source.length ? '…' : ''),
    })
  }
  return hits
}

export function documentKind(item: Material) {
  if (item.kind === 'private') return chatFileKind(item.name, '')
  if (item.kind === 'file') return chatFileKind(item.file.name, item.file.contentType || '')
  if (item.kind === 'chat') return chatFileKind(item.name, item.chat.contentType || '')
  return 'other'
}
export async function materialBlob(item: Material, signal: AbortSignal) {
  if (item.kind === 'private') return readMaterial(item.url, item.personal.byteSize, signal)
  if (item.kind === 'file' && item.file.id) return fetchTextAsset(item.file.id, signal)
  if (item.kind === 'chat') return readConversationFile(item.url, signal)
  throw new Error('原件不可用')
}
const maxSize = 32 * 1024 * 1024
export async function searchDocument(
  item: Material,
  query: string,
  signal: AbortSignal,
): Promise<MaterialMatches> {
  const kind = documentKind(item)
  if (kind === 'other' || kind === 'video') throw new Error('格式不支持正文查找')
  if ((item.bytes || 0) > maxSize) throw new Error('文件超过 32 MB')
  const file = await materialBlob(item, signal)
  signal.throwIfAborted()
  if (file.size > maxSize) throw new Error('文件超过 32 MB')
  if (kind !== 'pdf') {
    const doc = await loadChatDocumentPreview(file, kind === 'html' ? 'text' : kind)
    if (!('text' in doc)) throw new Error('无法读取正文')
    return { hits: matchText(doc.text, query), partial: 'truncated' in doc && doc.truncated }
  }
  const [pdf, { default: workerSrc }] = await Promise.all([
    import('pdfjs-dist/legacy/build/pdf.mjs'),
    import('pdfjs-dist/legacy/build/pdf.worker.min.mjs?url'),
  ])
  pdf.GlobalWorkerOptions.workerSrc = workerSrc
  const bytes = await file.arrayBuffer()
  signal.throwIfAborted()
  const task = pdf.getDocument({ data: new Uint8Array(bytes), useWasm: false })
  const release = () => {
    void task.destroy().catch(() => {})
  }
  signal.addEventListener('abort', release, { once: true })
  try {
    const doc = await task.promise
    const hits: Match[] = []
    const pages = Math.min(100, doc.numPages)
    let readable = false
    for (let i = 1; i <= pages; i++) {
      signal.throwIfAborted()
      const page = await doc.getPage(i)
      const content = await page.getTextContent()
      const text = content.items
        .map((v) => ('str' in v ? v.str + (v.hasEOL ? ' ' : '') : ''))
        .join('')
      page.cleanup()
      if (text.trim()) readable = true
      hits.push(...matchText(text, query, i))
      if (hits.length >= 4) return { hits: hits.slice(0, 4), partial: i < doc.numPages }
    }
    if (!readable) throw new Error('未读取到文字，可能是扫描件')
    return { hits, partial: pages < doc.numPages }
  } finally {
    signal.removeEventListener('abort', release)
    if (!signal.aborted) release()
  }
}
