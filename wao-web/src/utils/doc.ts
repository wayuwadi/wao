/** 文档块 ↔ 简化 Markdown 互转 —— 与原型 blocksToText / textToBlocks 一致。 */
import type { DocBlock } from '@/types'

const ARCHIVE_ATTACHMENT_LINE =
  /^附件 · (.+?)\s+(\/api\/conversations\/[A-Za-z0-9_-]+\/files\/\d+(?:\/\d+)?)$/
const ARCHIVE_IMAGE_EXT = /\.(?:png|jpe?g|gif|webp|bmp|avif)$/i

export interface ParsedArchiveAttachment {
  name: string
  path: string
  isImage: boolean
}

export function parseArchiveAttachmentLine(line: string): ParsedArchiveAttachment | null {
  const match = ARCHIVE_ATTACHMENT_LINE.exec(line.trim())
  if (!match) return null
  const name = match[1]!.trim()
  const path = match[2]!
  return { name, path, isImage: ARCHIVE_IMAGE_EXT.test(name) }
}

export function formatArchiveAttachmentText(text: string): string {
  if (!text.includes('附件 · ') || !text.includes('/api/conversations/')) return text
  return text
    .split('\n')
    .map((line) => {
      const parsed = parseArchiveAttachmentLine(line)
      if (!parsed) return line
      const safeLabel = parsed.name.replace(/[[\]]/g, '\\$&')
      return parsed.isImage ? `![${safeLabel}](${parsed.path})` : `[附件 · ${safeLabel}](${parsed.path})`
    })
    .join('\n')
}

/** 块数组 → Markdown 文本。 */
export function blocksToText(blocks: DocBlock[]): string {
  return (blocks || [])
    .map((b) =>
      b.h
        ? `${'#'.repeat(Math.min(6, Math.max(1, b.hLevel ?? 2)))} ${b.h}`
        : b.p
          ? formatArchiveAttachmentText(b.p)
          : b.call
            ? `!> ${b.call}`
            : b.q
              ? `> ${b.q[0]}${b.q[1] ? ` —— ${b.q[1]}` : ''}`
              : b.ul
                ? b.ul.map((x) => `- ${x}`).join('\n')
                : '',
    )
    .join('\n\n')
}

/** Markdown 文本 → 块数组。支持一至六级标题 / 列表 / 提示 / 引用。 */
export function textToBlocks(t: string): DocBlock[] {
  const out: DocBlock[] = []
  String(t || '')
    .split(/\n/)
    .forEach((line) => {
      const s = line.trim()
      if (!s) return
      const heading = /^(#{1,6})\s+(.+)$/.exec(s)
      if (heading) out.push({ h: heading[2]!, hLevel: heading[1]!.length })
      else if (s.startsWith('- ')) {
        const last = out[out.length - 1]
        if (last && last.ul) last.ul.push(s.slice(2))
        else out.push({ ul: [s.slice(2)] })
      } else if (s.startsWith('!> ')) out.push({ call: s.slice(3) })
      else if (s.startsWith('> ')) {
        const q = s.slice(2).split(' —— ')
        out.push({ q: [q[0] ?? '', q[1] ?? ''] })
      } else out.push({ p: s })
    })
  return out
}
