export interface PreviewElement {
  id: string
  type: string
  x: number
  y: number
  width: number
  height: number
  angle?: number
  strokeColor?: string
  backgroundColor?: string
  strokeWidth?: number
  opacity?: number
  roundness?: { type: number; value?: number } | null
  points?: [number, number][]
  endArrowhead?: string | null
  startArrowhead?: string | null
  text?: string
  fontSize?: number
  lineHeight?: number
  textAlign?: string
  fileId?: string | null
}

export interface ParsedDrawingPreview {
  revision: number
  sceneJson: string
  elements: PreviewElement[]
  background: string
  files: Record<string, { dataURL?: string }>
  viewBox: string
  elementCount: number
  keywords: string[]
}

function safeColor(value: string | undefined, fallback = 'none'): string {
  if (!value || value === 'transparent') return fallback
  return /^#[0-9a-f]{3,8}$/i.test(value) ? value : fallback
}

export function parseDrawingPreview(sceneJson: string, revision: number): ParsedDrawingPreview {
  try {
    const raw = JSON.parse(sceneJson) as {
      elements?: Array<PreviewElement & { isDeleted?: boolean }>
      appState?: { viewBackgroundColor?: string }
      files?: Record<string, { dataURL?: string }>
    }
    const elements = (raw.elements ?? []).filter(
      el => el && !el.isDeleted && Number.isFinite(el.x) && Number.isFinite(el.y),
    )
    const seen = new Set<string>()
    const keywords: string[] = []
    const usedFiles: Record<string, { dataURL?: string }> = {}
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity

    for (const el of elements) {
      if (el.type === 'text' && el.text && keywords.length < 4) {
        const clean = el.text.replace(/\s+/g, ' ').trim()
        if (clean.length >= 2 && clean.length <= 26 && !seen.has(clean)) {
          seen.add(clean)
          keywords.push(clean)
        }
      }
      if (el.type === 'image' && el.fileId && raw.files?.[el.fileId]?.dataURL) {
        usedFiles[el.fileId] = { dataURL: raw.files[el.fileId]!.dataURL }
      }
      if (el.points?.length) {
        for (const [px, py] of el.points) {
          const ax = el.x + px
          const ay = el.y + py
          if (ax < minX) minX = ax
          if (ay < minY) minY = ay
          if (ax > maxX) maxX = ax
          if (ay > maxY) maxY = ay
        }
      } else {
        const x1 = Math.min(el.x, el.x + (el.width || 0))
        const y1 = Math.min(el.y, el.y + (el.height || 0))
        const x2 = Math.max(el.x, el.x + (el.width || 0))
        const y2 = Math.max(el.y, el.y + (el.height || 0))
        if (x1 < minX) minX = x1
        if (y1 < minY) minY = y1
        if (x2 > maxX) maxX = x2
        if (y2 > maxY) maxY = y2
      }
    }

    let viewBox = '0 0 320 200'
    if (elements.length && Number.isFinite(minX)) {
      const width = Math.max(40, maxX - minX)
      const height = Math.max(40, maxY - minY)
      const pad = Math.max(8, Math.round(Math.max(width, height) * 0.015))
      viewBox = `${minX - pad} ${minY - pad} ${width + pad * 2} ${height + pad * 2}`
    }

    return {
      revision,
      sceneJson,
      elements,
      background: safeColor(raw.appState?.viewBackgroundColor, '#ffffff'),
      files: usedFiles,
      viewBox,
      elementCount: elements.length,
      keywords,
    }
  } catch {
    return {
      revision,
      sceneJson,
      elements: [],
      background: '#ffffff',
      files: {},
      viewBox: '0 0 320 200',
      elementCount: 0,
      keywords: [],
    }
  }
}

const MAX_MEMORY_ENTRIES = 80
const memoryCache = new Map<string, ParsedDrawingPreview>()

function cacheKey(scope: string, id: string): string {
  return `${scope}\0${id}`
}

export function getCachedDrawingPreview(scope: string, id: string, revision?: number): ParsedDrawingPreview | undefined {
  const key = cacheKey(scope, id)
  const hit = memoryCache.get(key)
  if (!hit) return undefined
  if (revision != null && hit.revision !== revision) return undefined
  // Refresh LRU order
  memoryCache.delete(key)
  memoryCache.set(key, hit)
  return hit
}

export function setCachedDrawingPreview(scope: string, id: string, preview: ParsedDrawingPreview): ParsedDrawingPreview {
  const key = cacheKey(scope, id)
  if (memoryCache.has(key)) memoryCache.delete(key)
  memoryCache.set(key, preview)
  while (memoryCache.size > MAX_MEMORY_ENTRIES) {
    const oldest = memoryCache.keys().next().value
    if (oldest !== undefined) memoryCache.delete(oldest)
    else break
  }
  return preview
}

export function invalidateDrawingPreview(scope: string, id: string): void {
  memoryCache.delete(cacheKey(scope, id))
}

export function clearDrawingPreviewMemory(): void {
  memoryCache.clear()
}
