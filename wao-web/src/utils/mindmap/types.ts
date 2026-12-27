export type MindMapStructure = 'logic-right' | 'balanced'
export type MindMapColorMode = 'rainbow' | 'mono'
export type MindMapSide = 'center' | 'right' | 'left'
export type MindMapElementRole = 'node' | 'label' | 'edge' | 'underline'

export interface MindMapNodeData {
  id: string
  text: string
  collapsed?: boolean
  children: MindMapNodeData[]
  customWidth?: number
}

export interface MindMapDocumentV2 {
  version: 2
  mapId: string
  structure: MindMapStructure
  colorMode: MindMapColorMode
  origin: { x: number; y: number }
  root: MindMapNodeData
}

export interface MindMapElementMeta {
  mapId: string
  nodeId: string
  role: MindMapElementRole
  depth?: number
  parentId?: string
  bezier?: [number, number, number, number, number, number]
  taper?: [number, number]
}

export interface BranchPaletteEntry {
  stroke: string
  bg: string
  border: string
  text: string
}

export const MINDMAP_MAX_TEXT_WIDTH = 280
export const MINDMAP_H_GAP_ROOT = 64
export const MINDMAP_H_GAP_CHILD = 52
export const MINDMAP_V_GAP_SIBLING = 14
export const MINDMAP_V_GAP_BRANCH = 22

export const MINDMAP_RAINBOW_PALETTE: readonly BranchPaletteEntry[] = [
  { stroke: '#4358d6', bg: '#eef2ff', border: '#b8c4f4', text: '#1e293b' },
  { stroke: '#2c8a5b', bg: '#ecfdf5', border: '#9ce0be', text: '#1e293b' },
  { stroke: '#c88424', bg: '#fffbeb', border: '#f3d189', text: '#1e293b' },
  { stroke: '#7a5cc6', bg: '#f5f3ff', border: '#cec0f2', text: '#1e293b' },
  { stroke: '#c05d8e', bg: '#fdf2f8', border: '#eebbd4', text: '#1e293b' },
  { stroke: '#14748a', bg: '#ecfeff', border: '#95d6e3', text: '#1e293b' },
] as const

export const MINDMAP_MONO_BRANCH: BranchPaletteEntry = {
  stroke: '#526074',
  bg: '#f1f5f9',
  border: '#cbd5e1',
  text: '#1e293b',
}

/**
 * Root capsule colors chosen for high contrast in BOTH light mode AND Excalidraw's
 * invert(93%) hue-rotate(180deg) dark/cyber canvas mode.
 */
export const MINDMAP_ROOT_PALETTE = {
  rainbow: { stroke: '#4358d6', bg: '#e4eaff', text: '#1c2659' },
  mono: { stroke: '#475569', bg: '#eef2f6', text: '#1e293b' },
} as const

export function getBranchPalette(colorMode: MindMapColorMode, branchIndex: number): BranchPaletteEntry {
  if (colorMode === 'mono') return MINDMAP_MONO_BRANCH
  const safeIndex = ((branchIndex % MINDMAP_RAINBOW_PALETTE.length) + MINDMAP_RAINBOW_PALETTE.length) %
    MINDMAP_RAINBOW_PALETTE.length
  return MINDMAP_RAINBOW_PALETTE[safeIndex]!
}

export function edgeStrokeWidthForDepth(depth: number): number {
  if (depth <= 1) return 3
  if (depth === 2) return 2
  return 1.5
}

export function edgeTaperForDepth(depth: number): [number, number] {
  if (depth <= 1) return [3.4, 2.0]
  if (depth === 2) return [2.2, 1.5]
  return [1.6, 1.3]
}

export function createMindMapId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID()
  }
  return `mm-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}

export function isMindMapMeta(value: unknown): value is MindMapElementMeta {
  if (!value || typeof value !== 'object') return false
  const meta = value as Record<string, unknown>
  return (
    typeof meta.mapId === 'string' &&
    typeof meta.nodeId === 'string' &&
    (meta.role === 'node' || meta.role === 'label' || meta.role === 'edge' || meta.role === 'underline')
  )
}

export function isMindMapDocumentV2(value: unknown): value is MindMapDocumentV2 {
  if (!value || typeof value !== 'object') return false
  const doc = value as Record<string, unknown>
  return (
    doc.version === 2 &&
    typeof doc.mapId === 'string' &&
    (doc.structure === 'logic-right' || doc.structure === 'balanced') &&
    (doc.colorMode === 'rainbow' || doc.colorMode === 'mono') &&
    typeof doc.origin === 'object' &&
    doc.origin !== null &&
    typeof (doc.origin as Record<string, unknown>).x === 'number' &&
    typeof (doc.origin as Record<string, unknown>).y === 'number' &&
    typeof doc.root === 'object' &&
    doc.root !== null &&
    typeof (doc.root as Record<string, unknown>).id === 'string'
  )
}
