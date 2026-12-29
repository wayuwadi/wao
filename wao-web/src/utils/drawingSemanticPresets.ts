import { newElementWith } from '@excalidraw/excalidraw'
import type { OrderedExcalidrawElement as Element } from '@excalidraw/excalidraw/element/types'
import { isMindMapElement } from './drawingFlow'
import { formatTextRange, readTextStyle, safeTextHref, textStyleKey } from './drawingTextStyle.mjs'

export type DrawingSemanticPresetId = 'gray' | 'blue' | 'green' | 'amber' | 'red' | 'purple'

export interface DrawingSemanticPreset {
  id: DrawingSemanticPresetId
  label: string
  swatchVar: string
  ringVar: string
  /**
   * Light-calibrated Excalidraw element colors.
   * Under Excalidraw's dark/cyber `invert(93%) hue-rotate(180deg)` filter,
   * every pair keeps > 8.2:1 WCAG AAA text-to-fill contrast automatically.
   */
  canvas: {
    fill: string
    stroke: string
    text: string
  }
  /** Resolved visual tones across WAO's 3 themes for reference & verification. */
  themes: {
    light: { fill: string; stroke: string; text: string }
    dark: { fill: string; stroke: string; text: string }
    cyber: { fill: string; stroke: string; text: string }
  }
}

export const DRAWING_SEMANTIC_PRESETS: readonly DrawingSemanticPreset[] = [
  {
    id: 'gray',
    label: '默认灰',
    swatchVar: '--wao-drawing-tone-neutral',
    ringVar: '--wao-drawing-tone-neutral-ring',
    canvas: { fill: '#f1f5f9', stroke: '#64748b', text: '#1e293b' },
    themes: {
      light: { fill: '#f1f5f9', stroke: '#64748b', text: '#1e293b' },
      dark: { fill: '#181b1f', stroke: '#7f8ca0', text: '#c2ccdb' },
      cyber: { fill: '#181b1f', stroke: '#7f8ca0', text: '#c2ccdb' },
    },
  },
  {
    id: 'blue',
    label: '主色蓝',
    swatchVar: '--wao-drawing-tone-primary',
    ringVar: '--wao-drawing-tone-primary-ring',
    canvas: { fill: '#eef2ff', stroke: '#3b5bfd', text: '#1e3a8a' },
    themes: {
      light: { fill: '#eef2ff', stroke: '#3b5bfd', text: '#1e3a8a' },
      dark: { fill: '#191d28', stroke: '#7b97ff', text: '#a4bcff' },
      cyber: { fill: '#191d28', stroke: '#7b97ff', text: '#a4bcff' },
    },
  },
  {
    id: 'green',
    label: '成功绿',
    swatchVar: '--wao-drawing-tone-success',
    ringVar: '--wao-drawing-tone-success-ring',
    canvas: { fill: '#e8f7ee', stroke: '#1f8a58', text: '#14532d' },
    themes: {
      light: { fill: '#e8f7ee', stroke: '#1f8a58', text: '#14532d' },
      dark: { fill: '#121f18', stroke: '#48a479', text: '#8bc2a1' },
      cyber: { fill: '#121f18', stroke: '#48a479', text: '#8bc2a1' },
    },
  },
  {
    id: 'amber',
    label: '警示琥珀',
    swatchVar: '--wao-drawing-tone-warning',
    ringVar: '--wao-drawing-tone-warning-ring',
    canvas: { fill: '#fef5df', stroke: '#d4820a', text: '#78350f' },
    themes: {
      light: { fill: '#fef5df', stroke: '#d4820a', text: '#78350f' },
      dark: { fill: '#221a07', stroke: '#b56e07', text: '#e5ac8b' },
      cyber: { fill: '#221a07', stroke: '#b56e07', text: '#e5ac8b' },
    },
  },
  {
    id: 'red',
    label: '风险红',
    swatchVar: '--wao-drawing-tone-danger',
    ringVar: '--wao-drawing-tone-danger-ring',
    canvas: { fill: '#feeceb', stroke: '#d64545', text: '#7f1d1d' },
    themes: {
      light: { fill: '#feeceb', stroke: '#d64545', text: '#7f1d1d' },
      dark: { fill: '#2b1c1b', stroke: '#f97d7d', text: '#ffb0b0' },
      cyber: { fill: '#2b1c1b', stroke: '#f97d7d', text: '#ffb0b0' },
    },
  },
  {
    id: 'purple',
    label: '强调紫',
    swatchVar: '--wao-drawing-tone-accent',
    ringVar: '--wao-drawing-tone-accent-ring',
    canvas: { fill: '#f3ecff', stroke: '#7c4dff', text: '#4c1d95' },
    themes: {
      light: { fill: '#f3ecff', stroke: '#7c4dff', text: '#4c1d95' },
      dark: { fill: '#231d2e', stroke: '#ac84ff', text: '#ddb4ff' },
      cyber: { fill: '#231d2e', stroke: '#ac84ff', text: '#ddb4ff' },
    },
  },
] as const

const PRESET_MAP = new Map<DrawingSemanticPresetId, DrawingSemanticPreset>(
  DRAWING_SEMANTIC_PRESETS.map((preset) => [preset.id, preset]),
)

const SHAPE_TYPES = new Set(['rectangle', 'diamond', 'ellipse'])
const PRESET_ELIGIBLE_TYPES = new Set(['rectangle', 'diamond', 'ellipse', 'text'])

export function getDrawingSemanticPreset(id: DrawingSemanticPresetId): DrawingSemanticPreset {
  return PRESET_MAP.get(id) ?? DRAWING_SEMANTIC_PRESETS[0]!
}

export function isSemanticPresetTarget(element: Element | undefined): element is Element {
  if (!element || element.isDeleted || element.locked) return false
  if (isMindMapElement(element) || element.customData?.waoTable) return false
  return PRESET_ELIGIBLE_TYPES.has(element.type)
}

export function canShowSemanticPresetBar(selection: readonly Element[]): boolean {
  if (!selection.length) return false
  // Never show preset bar if any selected element belongs to mind map V2, table, or embed
  if (selection.some((el) => isMindMapElement(el) || Boolean(el.customData?.waoTable) || el.type === 'embeddable')) {
    return false
  }
  return selection.some((el) => isSemanticPresetTarget(el))
}

export function detectActiveSemanticPreset(selection: readonly Element[]): DrawingSemanticPresetId | null {
  const targets = selection.filter((el) => isSemanticPresetTarget(el))
  if (!targets.length) return null
  const matched = new Set<DrawingSemanticPresetId>()
  for (const el of targets) {
    const tagged = el.customData?.waoSemanticPreset as DrawingSemanticPresetId | undefined
    if (tagged && PRESET_MAP.has(tagged)) {
      matched.add(tagged)
      continue
    }
    const byColor = DRAWING_SEMANTIC_PRESETS.find((preset) => {
      if (SHAPE_TYPES.has(el.type)) {
        return (
          el.backgroundColor?.toLowerCase() === preset.canvas.fill &&
          el.strokeColor?.toLowerCase() === preset.canvas.stroke
        )
      }
      return el.strokeColor?.toLowerCase() === preset.canvas.text
    })
    if (!byColor) return null
    matched.add(byColor.id)
  }
  return matched.size === 1 ? [...matched][0]! : null
}

export function applySemanticPresetToSelection(
  elements: readonly Element[],
  selectedIds: Readonly<Record<string, boolean>>,
  presetId: DrawingSemanticPresetId,
): { elements: Element[]; changedCount: number } {
  const preset = getDrawingSemanticPreset(presetId)
  const selectedShapeIds = new Set<string>()
  const selectedTextIds = new Set<string>()

  for (const el of elements) {
    if (!selectedIds[el.id] || !isSemanticPresetTarget(el)) continue
    if (SHAPE_TYPES.has(el.type)) selectedShapeIds.add(el.id)
    else if (el.type === 'text') selectedTextIds.add(el.id)
  }

  if (!selectedShapeIds.size && !selectedTextIds.size) {
    return { elements: [...elements], changedCount: 0 }
  }

  let changedCount = 0
  const next = elements.map((el) => {
    if (el.isDeleted || el.locked || isMindMapElement(el)) return el
    if (selectedShapeIds.has(el.id)) {
      changedCount++
      return newElementWith(el, {
        strokeColor: preset.canvas.stroke,
        backgroundColor: preset.canvas.fill,
        fillStyle: 'solid',
        customData: { ...el.customData, waoSemanticPreset: preset.id },
      })
    }
    if (
      el.type === 'text' &&
      (selectedTextIds.has(el.id) || (el.containerId && selectedShapeIds.has(el.containerId)))
    ) {
      changedCount++
      const customData = { ...el.customData, waoSemanticPreset: preset.id }
      return newElementWith(el, {
        strokeColor: preset.canvas.text,
        customData,
      })
    }
    return el
  })

  return { elements: next, changedCount }
}

/**
 * Validates that pasted clipboard text is a clean single-line http:// or https:// URL.
 */
export function parseSingleLineHttpUrl(raw: string): string | undefined {
  if (typeof raw !== 'string') return undefined
  const trimmed = raw.trim()
  if (!trimmed || /[\r\n]/.test(trimmed)) return undefined
  return safeTextHref(trimmed)
}

/**
 * Applies a clickable hyperlink run to the selected range of a drawing text element
 * without overwriting the user's selected text.
 */
export function applyUrlLinkToTextSelection(
  element: Element,
  currentSource: string,
  start: number,
  end: number,
  rawUrl: string,
): { href: string; customData: Record<string, unknown> } | null {
  if (element.type !== 'text' || element.isDeleted || element.locked) return null
  if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end <= start || end > currentSource.length) {
    return null
  }
  const href = parseSingleLineHttpUrl(rawUrl)
  if (!href) return null
  const style = readTextStyle({ ...element, originalText: currentSource })
  const runs = formatTextRange(style.runs, start, end, { href })
  if (runs.length > 256) return null
  const customData: Record<string, unknown> = {
    ...element.customData,
    [textStyleKey]: { ...style, source: currentSource, runs },
  }
  return { href, customData }
}
