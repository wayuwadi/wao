import { toRaw } from 'vue'
import { mergeAttributes } from '@tiptap/core'
import Link from '@tiptap/extension-link'
import { isCodexThreadUrl, isWaoInternalUrl, parseWaoInternalUrl } from '@/utils/contentLinks'
import type { RichDocNode } from '@/types'

/** 自动识别只接受明确的网址；文件扩展名和表名不是裸域名。 */
export function shouldAutoLink(value: string): boolean {
  return /^(https?:\/\/|www\.)/i.test(value) || isCodexThreadUrl(value) || isWaoInternalUrl(value)
}

export const DocumentLink = Link.extend({
  parseMarkdown: (token, helpers) => {
    const content = helpers.parseInline(token.tokens || [])
    // Marked 的 GFM 裸域名识别也会把 sellin.py 当成网站。
    if (!/^(\[|<)/.test(token.raw ?? '') && !shouldAutoLink(token.raw ?? '')) return content
    return helpers.applyMark('link', content, { href: token.href, title: token.title || null })
  },
  renderHTML({ HTMLAttributes }) {
    const href = typeof HTMLAttributes.href === 'string' ? HTMLAttributes.href : ''
    const internal = parseWaoInternalUrl(href)
    if (internal) {
      const attrs = { ...this.options.HTMLAttributes, ...HTMLAttributes }
      delete attrs.target
      delete attrs.rel
      return ['a', mergeAttributes(attrs, {
        class: 'wao-wikilink-pill',
        'data-wao-link-type': internal.type,
        'data-wao-link-id': internal.id,
      }), 0]
    }
    return ['a', mergeAttributes(this.options.HTMLAttributes, HTMLAttributes), 0]
  },
})

/** 修正历史文件路径里的自动链接；独立网址与用户命名的链接保持原样。 */
export function repairFilePathLinks(node: RichDocNode): RichDocNode {
  const raw = node && typeof node === 'object' ? toRaw(node) : node
  const rawContent = raw.content ? toRaw(raw.content) : undefined
  if (!rawContent) return raw
  let preceding = ''
  let changed = false
  const content = rawContent.map(child => {
    const rawChild = child && typeof child === 'object' ? toRaw(child) : child
    let next = repairFilePathLinks(rawChild)
    if (rawChild.type === 'text') {
      const text = rawChild.text ?? ''
      const marks = rawChild.marks ? toRaw(rawChild.marks) : undefined
      if (/[\\/_]$/.test(preceding) && /^[\w.-]+\.(py|sql|js|ts|json|yaml|yml|md|txt|java|cs|sh)$/i.test(text) && marks?.length) {
        const pattern = new RegExp('^https?://' + text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '/?$', 'i')
        const filtered = marks.filter(mark => {
          const rawMark = toRaw(mark)
          const attrs = rawMark.attrs ? toRaw(rawMark.attrs) : undefined
          return rawMark.type !== 'link' || !pattern.test(String(attrs?.href ?? ''))
        })
        if (filtered.length !== marks.length) next = { ...next, marks: filtered }
      }
      preceding += text
    } else preceding = ''
    if (next !== rawChild) changed = true
    return next
  })
  return changed ? { ...raw, content } : raw
}
