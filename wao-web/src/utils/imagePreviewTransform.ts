export type PreviewRotation = 0 | 90 | 180 | 270

export interface FitScaleInput {
  rotation: number
  baseWidth: number
  baseHeight: number
  naturalWidth?: number
  naturalHeight?: number
  availableWidth: number
  availableHeight: number
}

export interface PanBounds {
  rotation: number
  baseWidth: number
  baseHeight: number
  effectiveScale: number
  viewportWidth: number
  viewportHeight: number
}

export interface PreviewTransformOptions {
  x?: number
  y?: number
  scale?: number
  fitScale?: number
  rotation?: number
  includeIdentity?: boolean
}

export function normalizeRotation(degrees: number): PreviewRotation {
  if (!Number.isFinite(degrees)) return 0
  const snapped = ((Math.round(degrees / 90) * 90) % 360 + 360) % 360
  return snapped as PreviewRotation
}

export function stepRotation(current: number, delta: number): PreviewRotation {
  return normalizeRotation(current + delta)
}

export function isQuarterTurn(rotation: number): boolean {
  return normalizeRotation(rotation) % 180 === 90
}

export function computeRotatedFitScale(input: FitScaleInput): number {
  if (!isQuarterTurn(input.rotation)) return 1
  const {
    baseWidth,
    baseHeight,
    naturalWidth,
    naturalHeight,
    availableWidth,
    availableHeight,
  } = input
  if (
    !Number.isFinite(baseWidth) ||
    !Number.isFinite(baseHeight) ||
    !Number.isFinite(availableWidth) ||
    !Number.isFinite(availableHeight) ||
    baseWidth <= 0 ||
    baseHeight <= 0 ||
    availableWidth <= 0 ||
    availableHeight <= 0
  ) {
    return 1
  }
  const viewportLimit = Math.min(availableWidth / baseHeight, availableHeight / baseWidth)
  const naturalLimit =
    naturalWidth &&
    naturalHeight &&
    Number.isFinite(naturalWidth) &&
    Number.isFinite(naturalHeight) &&
    naturalWidth > 0 &&
    naturalHeight > 0
      ? Math.min(naturalWidth / baseWidth, naturalHeight / baseHeight)
      : 1
  const fit = Math.min(viewportLimit, naturalLimit)
  return Number.isFinite(fit) && fit > 0 ? fit : 1
}

export function measureImageRotatedFitScale(
  image: HTMLImageElement,
  availableWidth: number,
  availableHeight: number,
  rotation: number,
): number {
  return computeRotatedFitScale({
    rotation,
    baseWidth: image.offsetWidth,
    baseHeight: image.offsetHeight,
    naturalWidth: image.naturalWidth,
    naturalHeight: image.naturalHeight,
    availableWidth,
    availableHeight,
  })
}

export function clampPreviewPan(
  left: number,
  top: number,
  bounds: PanBounds,
): { x: number; y: number } {
  const quarter = isQuarterTurn(bounds.rotation)
  const visualWidth = (quarter ? bounds.baseHeight : bounds.baseWidth) * bounds.effectiveScale
  const visualHeight = (quarter ? bounds.baseWidth : bounds.baseHeight) * bounds.effectiveScale
  const maxX = Math.max(0, (visualWidth - bounds.viewportWidth) / 2)
  const maxY = Math.max(0, (visualHeight - bounds.viewportHeight) / 2)
  return {
    x: Math.max(-maxX, Math.min(maxX, left)),
    y: Math.max(-maxY, Math.min(maxY, top)),
  }
}

export function buildPreviewTransform(options: PreviewTransformOptions): string | undefined {
  const x = options.x ?? 0
  const y = options.y ?? 0
  const effectiveScale = (options.scale ?? 1) * (options.fitScale ?? 1)
  const rotation = normalizeRotation(options.rotation ?? 0)
  if (!options.includeIdentity && x === 0 && y === 0 && effectiveScale === 1 && rotation === 0) {
    return undefined
  }
  const base = `translate(${x}px, ${y}px) scale(${effectiveScale})`
  return rotation ? `${base} rotate(${rotation}deg)` : base
}
