export type OrderedListSeparator = '.' | '、' | '．'

export interface OrderedListPrefixMatch {
  indent: string
  number: number
  separator: OrderedListSeparator
  afterSpace: string
  prefixLength: number
  prefix: string
  nextPrefix: string
}

export interface OrderedListTextEdit {
  kind: 'continue' | 'clear-prefix'
  replaceFrom: number
  replaceTo: number
  insertText: string
  nextCaret: number
}

// 匹配行首可选缩进 + 正整数(1..9999) + 常见序号分隔符：
// - 英文点号 "."：后必须跟至少一个空白，避免误伤小数(1.5元)与日期(2026.12.25)
// - 中文顿号 "、"：兼容不加空格(1、第一条)与加空格(1、 第一条)
// - 全角点号 "．"：后跟至少一个空白时触发
const ORDERED_LIST_PREFIX_RE =
  /^([ \t]*)([1-9]\d{0,3})(?:(\.)([ \t]+)|(\u3001)([ \t]*)|(\uFF0E)([ \t]+))/

export function matchOrderedListPrefix(lineText: string): OrderedListPrefixMatch | null {
  const m = ORDERED_LIST_PREFIX_RE.exec(lineText)
  if (!m) return null
  const indent = m[1] ?? ''
  const num = Number(m[2])
  if (!Number.isInteger(num) || num < 1 || num > 9999) return null

  let separator: OrderedListSeparator
  let afterSpace: string
  if (m[3] === '.') {
    separator = '.'
    afterSpace = m[4] ?? ''
  } else if (m[5] === '、') {
    separator = '、'
    afterSpace = m[6] ?? ''
  } else {
    separator = '．'
    afterSpace = m[8] ?? ''
  }

  const prefix = m[0]
  return {
    indent,
    number: num,
    separator,
    afterSpace,
    prefixLength: prefix.length,
    prefix,
    nextPrefix: `${indent}${num + 1}${separator}${afterSpace}`,
  }
}

export function computeOrderedListEnterForText(
  value: string,
  selectionStart: number,
  selectionEnd: number,
): OrderedListTextEdit | null {
  const lineStart = value.lastIndexOf('\n', Math.max(0, selectionStart) - 1) + 1
  const nextNewline = value.indexOf('\n', selectionEnd)
  const lineEnd = nextNewline === -1 ? value.length : nextNewline
  const lineText = value.slice(lineStart, lineEnd)
  const match = matchOrderedListPrefix(lineText)
  if (!match) return null

  const prefixEnd = lineStart + match.prefixLength
  // 光标位于序号前缀之前或前缀内部：仅普通换行不续号
  if (selectionStart < prefixEnd) return null

  // 空序号行（行内仅剩序号前缀，且光标在前缀末尾）：再次换行清除空序号，优雅退出
  if (
    selectionStart === selectionEnd &&
    selectionStart === prefixEnd &&
    lineText.length === match.prefixLength
  ) {
    return {
      kind: 'clear-prefix',
      replaceFrom: lineStart,
      replaceTo: prefixEnd,
      insertText: '',
      nextCaret: lineStart,
    }
  }

  const insertText = `\n${match.nextPrefix}`
  return {
    kind: 'continue',
    replaceFrom: selectionStart,
    replaceTo: selectionEnd,
    insertText,
    nextCaret: selectionStart + insertText.length,
  }
}

export function computeOrderedListBackspaceForText(
  value: string,
  selectionStart: number,
  selectionEnd: number,
): OrderedListTextEdit | null {
  if (selectionStart !== selectionEnd) return null
  const lineStart = value.lastIndexOf('\n', Math.max(0, selectionStart) - 1) + 1
  const nextNewline = value.indexOf('\n', selectionEnd)
  const lineEnd = nextNewline === -1 ? value.length : nextNewline
  const lineText = value.slice(lineStart, lineEnd)
  const match = matchOrderedListPrefix(lineText)
  if (!match) return null

  const prefixEnd = lineStart + match.prefixLength
  if (selectionStart !== prefixEnd || lineText.length !== match.prefixLength) return null

  return {
    kind: 'clear-prefix',
    replaceFrom: lineStart,
    replaceTo: prefixEnd,
    insertText: '',
    nextCaret: lineStart,
  }
}

export function applyOrderedListEditToTextarea(
  el: HTMLTextAreaElement,
  edit: OrderedListTextEdit,
): string {
  const prevValue = el.value
  const expectedValue =
    prevValue.slice(0, edit.replaceFrom) + edit.insertText + prevValue.slice(edit.replaceTo)

  el.focus()
  el.setSelectionRange(edit.replaceFrom, edit.replaceTo)

  let applied = false
  try {
    if (typeof document.execCommand === 'function') {
      applied = edit.insertText
        ? document.execCommand('insertText', false, edit.insertText)
        : document.execCommand('delete')
    }
  } catch {
    applied = false
  }

  if (!applied || el.value !== expectedValue) {
    el.setRangeText(edit.insertText, edit.replaceFrom, edit.replaceTo, 'end')
  }

  el.setSelectionRange(edit.nextCaret, edit.nextCaret)
  return el.value
}
