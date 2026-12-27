import { createMindMapId, type MindMapNodeData } from './types'

interface ParsedLine {
  level: number
  text: string
  isHeading: boolean
}

function leadingIndentWidth(line: string): number {
  let width = 0
  for (const ch of line) {
    if (ch === '\t') width += 2
    else if (ch === ' ') width += 1
    else break
  }
  return width
}

function stripListPrefix(trimmed: string): string {
  return trimmed
    .replace(/^[-*+]\s+\[[ xX]\]\s+/, '')
    .replace(/^[-*+]\s+/, '')
    .replace(/^\d+[.)]\s+/, '')
    .trim()
}

export function isStructuredMarkdownPaste(raw: string): boolean {
  const normalized = raw.replace(/\r\n?/g, '\n').trim()
  if (!normalized) return false
  const lines = normalized.split('\n').filter((line) => line.trim().length > 0)
  if (lines.length > 1) return true
  const single = lines[0]!.trim()
  return /^#{1,6}\s+\S/.test(single) || /^[-*+]\s+\S/.test(single) || /^\d+[.)]\s+\S/.test(single)
}

/**
 * Parse Markdown headings (`#`/`##`), bullet/numbered lists (`- `, `* `, `1. `),
 * and Tab/space-indented plain text into a multi-level MindMapNodeData forest.
 */
export function parseMarkdownToNodes(raw: string): MindMapNodeData[] {
  const lines = raw.replace(/\r\n?/g, '\n').split('\n')
  const parsed: ParsedLine[] = []
  let activeHeadingLevel = 0
  let indentUnit = 2

  const nonZeroIndents: number[] = []
  for (const line of lines) {
    if (!line.trim()) continue
    if (/^\s*#{1,6}\s+/.test(line)) continue
    const w = leadingIndentWidth(line)
    if (w > 0) nonZeroIndents.push(w)
  }
  if (nonZeroIndents.length > 0) {
    indentUnit = Math.max(1, Math.min(...nonZeroIndents))
  }

  for (const rawLine of lines) {
    const trimmed = rawLine.trim()
    if (!trimmed) continue

    const headingMatch = trimmed.match(/^(#{1,6})\s+(.+)$/)
    if (headingMatch) {
      const level = headingMatch[1]!.length - 1
      activeHeadingLevel = level + 1
      parsed.push({ level, text: headingMatch[2]!.trim(), isHeading: true })
      continue
    }

    const indentW = leadingIndentWidth(rawLine)
    const indentLevel = Math.floor(indentW / indentUnit)
    const text = stripListPrefix(trimmed)
    if (!text) continue
    parsed.push({
      level: activeHeadingLevel + indentLevel,
      text,
      isHeading: false,
    })
  }

  if (parsed.length === 0) return []

  const roots: MindMapNodeData[] = []
  const stack: Array<{ level: number; node: MindMapNodeData }> = []

  for (const entry of parsed) {
    const node: MindMapNodeData = {
      id: createMindMapId(),
      text: entry.text,
      children: [],
    }
    while (stack.length > 0 && stack[stack.length - 1]!.level >= entry.level) {
      stack.pop()
    }
    if (stack.length === 0) {
      roots.push(node)
    } else {
      stack[stack.length - 1]!.node.children.push(node)
    }
    stack.push({ level: entry.level, node })
  }

  return roots
}

export function serializeNodeToMarkdown(node: MindMapNodeData, depth = 0): string {
  const indent = '  '.repeat(depth)
  const cleanText = (node.text || '未命名主题').replace(/\r\n?/g, '\n').replace(/\n+/g, ' / ')
  const lines = [`${indent}- ${cleanText}`]
  for (const child of node.children) {
    lines.push(serializeNodeToMarkdown(child, depth + 1))
  }
  return lines.join('\n')
}
