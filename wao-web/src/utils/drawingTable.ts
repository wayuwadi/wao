import { convertToExcalidrawElements, newElementWith } from '@excalidraw/excalidraw'
import type { OrderedExcalidrawElement as Element } from '@excalidraw/excalidraw/element/types'

export const tableThemes = [
  { name: '蓝色', header: '#dbeafe', stripe: '#f1f7ff', line: '#93b4da', ink: '#173e70' },
  { name: '绿色', header: '#ccefe5', stripe: '#f0faf7', line: '#87c5b3', ink: '#115647' },
  { name: '橙色', header: '#ffe6bd', stripe: '#fff8ed', line: '#e7b573', ink: '#764211' },
  { name: '灰色', header: '#e5e7eb', stripe: '#f7f8fa', line: '#a4abb6', ink: '#252c37' },
] as const

export const maxRows = 40
export const maxCols = 12
export type Cell = { id?: string; text: string }
export type TableData = { cells: Cell[][]; header: boolean; stripes: boolean; theme: number }
export const emptyRow = (cols: number): Cell[] => Array.from({ length: cols }, () => ({ text: '' }))
export function emptyTable(): TableData {
  return { cells: Array.from({ length: 4 }, () => emptyRow(3)), header: true, stripes: true, theme: 0 }
}

// Spreadsheet clipboard text uses tabs and can quote cells containing newlines.
export function pasteCells(grid: Cell[][], row: number, col: number, text: string) {
  const rows: string[][] = [[]]
  let value = '', quoted = false
  const input = text.replace(/\r\n?/g, '\n').replace(/\n$/, '')
  if (input.length > 64000) throw Error('粘贴内容过长，请分批粘贴')
  for (let i = 0; i < input.length; i++) {
    const ch = input[i]!
    if (ch === '"' && quoted && input[i + 1] === '"') { value += '"'; i++ }
    else if (ch === '"' && (quoted || (!value && input.indexOf('"', i + 1) >= 0))) quoted = !quoted
    else if (!quoted && (ch === '\t' || ch === '\n')) {
      rows[rows.length - 1]!.push(value)
      value = ''
      if (ch === '\n') rows.push([])
    } else value += ch
  }
  rows[rows.length - 1]!.push(value)
  const width = Math.max(...rows.map(r => r.length))
  if (row + rows.length > maxRows || col + width > maxCols) throw Error(`表格最多 ${maxRows} 行、${maxCols} 列，请缩小粘贴范围`)
  if (rows.some(r => r.some(v => v.length > 500))) throw Error('单元格最多 500 字，请缩短后重试')
  const replaceEmpty = row === 0 && col === 0 && grid.every(r => r.every(c => !c.text && !c.id))
  const cols = replaceEmpty ? width : Math.max(grid[0]!.length, col + width)
  return Array.from({ length: replaceEmpty ? rows.length : Math.max(grid.length, row + rows.length) }, (_, r) =>
    Array.from({ length: cols }, (_, c) => ({ id: grid[r]?.[c]?.id, text: rows[r - row]?.[c - col] ?? grid[r]?.[c]?.text ?? '' })))
}

export function tableGroup(element?: Element) {
  return element?.type === 'rectangle' && element.customData?.waoTable ? element.groupIds[0] : undefined
}

export function readTable(scene: readonly Element[], group: string) {
  const boxes = scene.filter(el => !el.isDeleted && tableGroup(el) === group)
  if (!boxes.length || boxes.length > maxRows * maxCols) return
  const ids = new Set(boxes.map(b => b.id))
  const labels = new Map<string, Element & { type: 'text' }>()
  for (const el of scene) {
    if (!el.isDeleted && el.type === 'text' && el.containerId && ids.has(el.containerId)) labels.set(el.containerId, el)
  }
  const members = [...boxes, ...labels.values()]
  if (members.some(e => e.locked || e.angle !== 0)) return
  const cells: Cell[][] = []
  for (const box of boxes) {
    const { row, col } = box.customData!.waoTable
    if (!Number.isInteger(row) || row < 0 || row >= maxRows || !Number.isInteger(col) || col < 0 || col >= maxCols) return
    const line = cells[row] ??= []
    if (line[col]) return
    const label = labels.get(box.id)
    line[col] = { id: box.id, text: label?.originalText ?? label?.text ?? '' }
  }
  if (!cells[0]?.length || cells.length * cells[0].length !== boxes.length ||
      Array.from(cells).some(r => !r || r.length !== cells[0]!.length || Array.from(r).some(c => !c))) return
  const first = boxes[0]!
  const { header, stripes, theme } = first.customData!.waoTable
  const data: TableData = { cells, header: !!header, stripes: !!stripes, theme: tableThemes[theme] ? theme : 0 }
  const version = JSON.stringify(members.map(e => [e.id, e.version, e.versionNonce]))
  return { data, group, members, version, labels, first, x: Math.min(...boxes.map(b => b.x)), y: Math.min(...boxes.map(b => b.y)) }
}

// Estimate before layout. Excalidraw measures the wrapped labels below.
function cellWidth(text: string) {
  const widths = text.split('\n').map(line =>
    Array.from(line).reduce((width, ch) => width + (ch.charCodeAt(0) < 128 ? 10 : 17), 0))
  return Math.min(320, 32 + Math.max(...widths))
}

type Existing = NonNullable<ReturnType<typeof readTable>>
export function drawTable(scene: readonly Element[], data: TableData, center: { x: number; y: number }, old?: Existing) {
  const { cells, theme, header, stripes } = data
  const palette = tableThemes[theme]!
  const group = old?.group ?? crypto.randomUUID()
  const groupIds = old?.first.groupIds ?? [group]
  const frameId = old?.first.frameId ?? null
  const scale = old ? old.first.width / (old.first.customData!.waoTable.baseWidth || old.first.width) : 1
  const widths = cells[0]!.map((_, col) => Math.max(132, ...cells.map(row => cellWidth(row[col]!.text))))
  const skeletons = cells.flatMap((line, row) => line.map((cell, col) => ({
    type: 'rectangle' as const, id: cell.id ?? crypto.randomUUID(), groupIds, frameId, x: 0, y: 0,
    width: widths[col]! * scale, height: 44 * scale, roughness: 0, fillStyle: 'solid' as const,
    strokeWidth: 1, strokeColor: palette.line, roundness: null,
    backgroundColor: header && !row ? palette.header : stripes && (row + Number(header)) % 2 ? palette.stripe : '#ffffff',
    customData: { waoTable: { row, col, theme, header, stripes, baseWidth: widths[col] } },
    label: cell.text.trim() ? { text: cell.text, fontSize: 16 * scale, fontFamily: 2,
      strokeColor: header && !row ? palette.ink : '#243447', groupIds, frameId } : undefined,
  })))
  const created = convertToExcalidrawElements(skeletons, { regenerateIds: false })
  const boxes = created.filter(e => e.type === 'rectangle')
  const labels = new Map(created.filter(e => e.type === 'text').map(e => [e.containerId, e]))
  const heights = cells.map(() => 44 * scale)
  const sizes = widths.map(w => w * scale)
  for (const box of boxes) {
    const { row, col } = box.customData!.waoTable
    heights[row] = Math.max(heights[row]!, box.height, (labels.get(box.id)?.height ?? 0) + 16 * scale)
    sizes[col] = Math.max(sizes[col]!, box.width)
  }
  const offsets = (sizes: number[], start: number) => sizes.map(size => { const at = start; start += size; return at })
  const xs = offsets(sizes, old?.x ?? center.x - sizes.reduce((a, b) => a + b) / 2)
  const ys = offsets(heights, old?.y ?? center.y - heights.reduce((a, b) => a + b) / 2)
  const previous = new Map(old?.members.map(e => [e.id, e]))
  const next = new Map<string, Element>()
  const selectedElementIds: Record<string, true> = {}
  for (const box of boxes) {
    const { row, col } = box.customData!.waoTable
    const x = xs[col]!, y = ys[row]!, width = sizes[col]!, height = heights[row]!
    const before = previous.get(box.id)
    const label = labels.get(box.id)
    const prior = old?.labels.get(box.id)
    const boundElements = before?.boundElements?.filter(b => b.type !== 'text') ?? []
    if (label) boundElements.push({ type: 'text', id: prior?.id ?? label.id })
    const rect = newElementWith(before ?? box, { x, y, width, height, boundElements,
      customData: { ...before?.customData, ...box.customData }, backgroundColor: box.backgroundColor, strokeColor: box.strokeColor })
    next.set(rect.id, rect)
    selectedElementIds[rect.id] = true
    if (label) {
      const text = newElementWith(prior ?? label, {
        x: x + (width - label.width) / 2, y: y + (height - label.height) / 2,
        width: label.width, height: label.height, text: label.text, originalText: label.originalText,
        fontSize: label.fontSize, fontFamily: label.fontFamily, strokeColor: label.strokeColor, groupIds, frameId,
      })
      next.set(text.id, text)
    }
  }
  // Preserve cell identifiers, links, connectors and stacking order across edits.
  const elements = scene.map(e => {
    if (!previous.has(e.id)) return e
    const updated = next.get(e.id)
    next.delete(e.id)
    return updated ?? newElementWith(e, { isDeleted: true })
  })
  elements.push(...next.values())
  return { elements, selectedElementIds, selectedGroupIds: { [group]: true } }
}
