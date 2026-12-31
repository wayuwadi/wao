import { toRaw } from 'vue'
import { marked } from 'marked'
import type { RichDocContent, RichDocNode } from '@/types'

export interface NotePreviewImage { src: string; alt: string; derived?: boolean; sourceRev?: number; current?: boolean; outline?: string; questions?: string[] }

/** Only WAO's immutable image URLs have a small list preview. */
export function notePreviewSource(src: string): string {
  return src.replace(/^(?:(https:\/\/wao\.wayuwa\.cn))?(\/api\/images\/[A-Za-z0-9_-]+)\/raw$/, (_match, origin: string | undefined, path: string) =>
    `${origin ?? ''}${path}/preview`)
}

function imageSource(value: unknown): value is string {
  return typeof value === 'string' && (/^https?:\/\//i.test(value) || /^\/(?!\/)/.test(value))
}

/** 富文本结构是主数据；旧小记没有结构时再从 Markdown 提取图片。 */
export function notePreviewImages(content: RichDocContent): NotePreviewImage[] {
  const images: NotePreviewImage[] = []
  const rawContent = toRaw(content)
  const rawDoc = rawContent.document ? toRaw(rawContent.document) : null
  if (rawDoc?.type === 'doc') {
    const visit = (node: RichDocNode) => {
      const rawNode = toRaw(node)
      const attrs = rawNode.attrs ? toRaw(rawNode.attrs) : undefined
      if (rawNode.type === 'image' && imageSource(attrs?.src)) {
        images.push({ src: attrs.src, alt: typeof attrs.alt === 'string' ? attrs.alt : '' })
      }
      const children = rawNode.content ? toRaw(rawNode.content) : undefined
      children?.forEach(visit)
    }
    visit(rawDoc)
    return images
  }

  // marked 的词法树包含列表、引用、表格等嵌套 token，按正文顺序递归即可覆盖旧数据。
  const visit = (value: unknown) => {
    if (!value || typeof value !== 'object') return
    if (Array.isArray(value)) { value.forEach(visit); return }
    const token = value as Record<string, unknown>
    if (token.type === 'image' && imageSource(token.href)) {
      images.push({ src: token.href, alt: typeof token.text === 'string' ? token.text : '' })
      return
    }
    for (const key of ['tokens', 'items', 'header', 'rows']) visit(token[key])
  }
  visit(marked.lexer(rawContent.markdown))
  return images
}
