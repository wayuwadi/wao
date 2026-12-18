import type { Word, Language } from '@/api/lookup'

export interface LookupInput {
  text: string
  action?: 'translate' | 'explain' | 'save'
  owner?: string
  anchor?: DOMRect
  context?: string
  word?: Word
  target?: Language
  translateOnly?: boolean
}
export function openLookup(input: LookupInput) {
  if (input.text.trim()) window.dispatchEvent(new CustomEvent('wao-lookup', { detail: input }))
}
export function lookupSentence(source: string, start: number, end: number) {
  const delimiter = /[。！？.!?\n]/
  const before =
    source
      .slice(Math.max(start - 300, 0), start)
      .split(delimiter)
      .pop() ?? ''
  const after = source.slice(end, end + 300).split(delimiter)[0] ?? ''
  const sentence = (before + source.slice(start, end) + after).trim()
  return sentence.length <= 1000 && sentence !== source.slice(start, end).trim() ? sentence : ''
}
export function defaultTarget(text: string): Language {
  return /[\u3400-\u9fff]/.test(text) ? 'EN' : 'ZH'
}
export function shortEnglish(text: string) {
  return (
    text.length <= 160 &&
    /^[a-z]+(?:[-’' \t]+[a-z]+)*$/i.test(text) &&
    text.split(/\s+/).length <= 8
  )
}
export function parseLookupDefinition(text: string) {
  const part = text.match(
    /^(?:adj|adv|n|v|vt|vi|prep|conj|pron|det|interj|num|phr)\.(?=\s|[\u3400-\u9fff])/i,
  )?.[0]
  const body = part ? text.slice(part.length).trimStart() : text
  const at = body.search(/(?:常用)?搭配[：:]/)
  return at > 0
    ? { part, meaning: body.slice(0, at).trimEnd(), example: body.slice(at) }
    : { part, meaning: body, example: '' }
}
export function readLookupSelection(): LookupInput | undefined {
  const el = document.activeElement
  if (el instanceof HTMLTextAreaElement && el.closest('.im-compose')) {
    const text = el.value.slice(el.selectionStart, el.selectionEnd).trim()
    if (text)
      return {
        text,
        anchor: el.getBoundingClientRect(),
        context: lookupSentence(el.value, el.selectionStart, el.selectionEnd),
      }
    return
  }
  const selection = window.getSelection()
  if (!selection || selection.isCollapsed || selection.rangeCount !== 1) return
  const range = selection.getRangeAt(0)
  const node = range.startContainer
  const origin = node instanceof Element ? node : node.parentElement
  const root = origin?.closest(
    '[data-lookup-reader],.im-bubble .im-formatted,.im-bubble .im-body,.im-compose [contenteditable="true"]',
  )
  if (
    !root ||
    !root.contains(range.endContainer) ||
    origin?.closest('button, input, [data-lookup-ignore]')
  )
    return
  const text = range.toString().trim()
  if (!text) return
  const context =
    node === range.endContainer && node.nodeType === Node.TEXT_NODE
      ? lookupSentence(node.textContent ?? '', range.startOffset, range.endOffset)
      : ''
  return { text, context, anchor: range.getBoundingClientRect() }
}
