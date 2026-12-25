import DOMPurify from 'dompurify'
import { isSameLookupWord, splitLookupTokens } from './lookupTokens'

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function unescapeBasicHtml(text: string): string {
  return text
    .replace(/&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&gt;/g, '>')
    .replace(/&lt;/g, '<')
    .replace(/&amp;/g, '&')
}

/**
 * 将查词释义中的受控行内 Markdown（加粗、斜体、行内代码、换行）渲染为安全 HTML。
 * 仅允许 strong / em / code / br，所有属性均由 DOMPurify 剥离。
 */
export function renderLookupInlineMarkdown(raw: string): string {
  if (!raw) return ''
  const codeSpans: string[] = []
  let text = escapeHtml(raw.replace(/\r\n/g, '\n'))

  // 去掉行首 Markdown 标题符号（如 ### ），保留纯文本语义
  text = text.replace(/^[ \t]*#{1,6}[ \t]+/gm, '')

  // 先提取行内代码，避免内部星号被误解析为加粗或斜体
  text = text.replace(/`([^`\n]+)`/g, (_match, content: string) => {
    const token = `\u0000CODE${codeSpans.length}\u0000`
    codeSpans.push(`<code>${content}</code>`)
    return token
  })

  // 加粗 **...** 与 __...__
  text = text.replace(/\*\*([^*\n]+?)\*\*/g, '<strong>$1</strong>')
  text = text.replace(/__([^_\n]+?)__/g, '<strong>$1</strong>')

  // 斜体 *...*（不吞掉成对星号或列表项开头的 "* "）
  text = text.replace(/(?<!\*)\*(?!\s)([^*\n]+?)(?<!\s)\*(?!\*)/g, '<em>$1</em>')

  // 还原行内代码并处理换行
  text = text.replace(/\u0000CODE(\d+)\u0000/g, (_match, idx: string) => codeSpans[Number(idx)] ?? '')
  text = text.replace(/\n/g, '<br>')

  return DOMPurify.sanitize(text, {
    ALLOWED_TAGS: ['strong', 'em', 'code', 'br'],
    ALLOWED_ATTR: [],
  })
}

/**
 * 渲染查词搭配/例句中的受控行内 Markdown，并将英文词元包装为可点击下钻节点。
 * 若传入 skipWord（当前已处于单词态时的词头），则跳过与之一致的英文词元。
 */
export function renderLookupInteractiveMarkdown(raw: string, skipWord?: string): string {
  const baseHtml = renderLookupInlineMarkdown(raw)
  if (!baseHtml) return ''
  const parts = baseHtml.split(/(<[^>]+>)/g)
  const rebuilt = parts
    .map((part) => {
      if (!part || part.startsWith('<')) return part
      const plain = unescapeBasicHtml(part)
      return splitLookupTokens(plain)
        .map((seg) => {
          const safeText = escapeHtml(seg.text)
          if (!seg.word || (skipWord && isSameLookupWord(seg.word, skipWord))) {
            return safeText
          }
          const safeWord = escapeHtml(seg.word)
          return `<span class="lookup-tok" data-lookup-word="${safeWord}" title="点击查「${safeWord}」">${safeText}</span>`
        })
        .join('')
    })
    .join('')

  return DOMPurify.sanitize(rebuilt, {
    ALLOWED_TAGS: ['strong', 'em', 'code', 'br', 'span'],
    ALLOWED_ATTR: ['class', 'data-lookup-word', 'title'],
  })
}

/**
 * 剥离查词摘要中的原始 Markdown 标记符号，用于单词本列表纯文本展示。
 */
export function stripLookupMarkdown(raw: string): string {
  if (!raw) return ''
  return raw
    .replace(/\r\n/g, '\n')
    .replace(/^[ \t]*#{1,6}[ \t]+/gm, '')
    .replace(/`([^`\n]+)`/g, '$1')
    .replace(/\*\*([^*\n]+?)\*\*/g, '$1')
    .replace(/__([^_\n]+?)__/g, '$1')
    .replace(/(?<!\*)\*(?!\s)([^*\n]+?)(?<!\s)\*(?!\*)/g, '$1')
    .trim()
}
