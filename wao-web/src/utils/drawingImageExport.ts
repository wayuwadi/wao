import type { AppState, BinaryFiles } from '@excalidraw/excalidraw/types'
import type { OrderedExcalidrawElement as Element } from '@excalidraw/excalidraw/element/types'
import {
  dataUrlToBlob,
  isDrawioSceneJson,
  isSafePngDataUrl,
  parseDrawioEnvelope,
  rasterizeSvgToPngBlob,
} from './drawioScene'

export type DrawingImageFormat = 'png' | 'jpg' | 'svg'
export type DrawingExportThemeMode = 'light' | 'dark' | 'cyber'

export async function renderDrawingSnapshotBlob(
  sceneJson: string,
  options?: { skipEmptyExcalidraw?: boolean; maxDimension?: number },
): Promise<Blob | null> {
  if (isDrawioSceneJson(sceneJson)) {
    const envelope = parseDrawioEnvelope(sceneJson)
    if (!envelope) return null
    if (envelope.previewPng && isSafePngDataUrl(envelope.previewPng)) {
      return dataUrlToBlob(envelope.previewPng)
    }
    if (envelope.previewSvg) {
      return rasterizeSvgToPngBlob(envelope.previewSvg, {
        maxDimension: options?.maxDimension ?? 1600,
        background: envelope.appState?.viewBackgroundColor || '#ffffff',
      })
    }
    return null
  }

  const scene = JSON.parse(sceneJson) as {
    elements?: unknown[]
    appState?: Record<string, unknown>
    viewBackgroundColor?: string
    files?: Record<string, unknown>
  }
  if (options?.skipEmptyExcalidraw && !scene.elements?.length) return null
  const { exportToBlob } = await import('@excalidraw/excalidraw')
  return exportToBlob({
    elements: (scene.elements ?? []) as never,
    appState: {
      ...scene.appState,
      viewBackgroundColor:
        scene.viewBackgroundColor ?? scene.appState?.viewBackgroundColor ?? '#ffffff',
      exportBackground: true,
    } as never,
    files: (scene.files ?? {}) as never,
    mimeType: 'image/png',
  })
}

export async function renderDrawingImage(sceneJson: string, format: DrawingImageFormat, maxWidthOrHeight = 4096) {
  const { exportToBlob, exportToSvg, restore } = await import('@excalidraw/excalidraw')
  const { elements, appState, files } = restore(JSON.parse(sceneJson), null, null)
  if (!elements.some((element) => !element.isDeleted)) {
    throw new Error('草图还没有可导出的内容')
  }

  const options = {
    elements,
    files,
    appState: {
      viewBackgroundColor: appState.viewBackgroundColor,
      exportBackground: true,
      exportEmbedScene: false,
    },
  }
  if (format === 'svg') {
    const svg = await exportToSvg({ ...options, renderEmbeddables: false })
    return new Blob([new XMLSerializer().serializeToString(svg)], { type: 'image/svg+xml' })
  }

  const mimeType = format === 'jpg' ? 'image/jpeg' : 'image/png'
  const blob = await exportToBlob({
    ...options,
    mimeType,
    quality: 0.92,
    maxWidthOrHeight,
  })
  if (blob.type !== mimeType) throw new Error('当前浏览器不支持此图片格式')
  return blob
}

/**
 * Collects selected elements plus any bound text/frame children in original z-order
 * so exporting a selected shape always includes its bound label.
 */
export function collectSelectionExportElements(
  elements: readonly Element[],
  selectedElementIds: Readonly<Record<string, boolean>>,
): Element[] {
  const pickedIds = new Set<string>()
  for (const el of elements) {
    if (!el.isDeleted && selectedElementIds[el.id]) {
      pickedIds.add(el.id)
    }
  }
  if (!pickedIds.size) return []

  // Pull in bound text labels inside selected shapes/arrows and children inside selected frames
  for (const el of elements) {
    if (el.isDeleted) continue
    if (el.type === 'text' && el.containerId && pickedIds.has(el.containerId)) {
      pickedIds.add(el.id)
    } else if (el.frameId && pickedIds.has(el.frameId)) {
      pickedIds.add(el.id)
    }
  }

  return elements.filter((el) => !el.isDeleted && pickedIds.has(el.id))
}

/**
 * Resolves the pre-filter viewBackgroundColor for Excalidraw export so the exported PNG
 * matches WAO's light / dark / cyber theme surfaces cleanly.
 */
export function resolveSelectionExportBackground(
  sceneBackground: string | undefined,
  themeMode: DrawingExportThemeMode,
): { viewBackgroundColor: string; exportWithDarkMode: boolean } {
  const normalized = (sceneBackground ?? '').trim().toLowerCase()
  const isDefaultWhite = !normalized || normalized === '#ffffff' || normalized === '#fff' || normalized === 'transparent'
  if (themeMode === 'light') {
    return {
      viewBackgroundColor: isDefaultWhite ? '#ffffff' : sceneBackground!,
      exportWithDarkMode: false,
    }
  }
  if (!isDefaultWhite) {
    return { viewBackgroundColor: sceneBackground!, exportWithDarkMode: true }
  }
  // Pre-filter values calibrated for Excalidraw's invert(93%) hue-rotate(180deg):
  // #f8f8f8 -> #181818 (WAO dark); #ebf4ff -> #161d27 (WAO night cyber)
  return {
    viewBackgroundColor: themeMode === 'cyber' ? '#ebf4ff' : '#f8f8f8',
    exportWithDarkMode: true,
  }
}

export async function renderSelectionPngBlob(options: {
  elements: readonly Element[]
  selectedElementIds: Readonly<Record<string, boolean>>
  appState: Partial<AppState>
  files: BinaryFiles
  themeMode: DrawingExportThemeMode
  scale?: number
  padding?: number
}): Promise<Blob> {
  const targetElements = collectSelectionExportElements(options.elements, options.selectedElementIds)
  if (!targetElements.length) {
    throw new Error('请先选中要复制的画板元素')
  }
  const { viewBackgroundColor, exportWithDarkMode } = resolveSelectionExportBackground(
    options.appState.viewBackgroundColor,
    options.themeMode,
  )
  const { exportToBlob } = await import('@excalidraw/excalidraw')
  const blob = await exportToBlob({
    elements: targetElements as never,
    files: options.files as never,
    exportPadding: options.padding ?? 24,
    mimeType: 'image/png',
    appState: {
      ...options.appState,
      viewBackgroundColor,
      exportBackground: true,
      exportWithDarkMode,
      exportScale: options.scale ?? 2,
      exportEmbedScene: false,
    } as never,
  })
  if (blob.type && blob.type !== 'image/png') {
    throw new Error('当前浏览器不支持 PNG 图片导出')
  }
  return blob
}

export async function copyPngBlobToClipboard(
  blob: Blob,
  fallbackFilename: string,
): Promise<'clipboard' | 'downloaded'> {
  if (
    typeof navigator !== 'undefined' &&
    typeof navigator.clipboard?.write === 'function' &&
    typeof ClipboardItem !== 'undefined'
  ) {
    try {
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })])
      return 'clipboard'
    } catch {
      // Fall through to clean download fallback when clipboard permission is restricted
    }
  }
  if (typeof document !== 'undefined' && typeof URL.createObjectURL === 'function') {
    const safeName = (fallbackFilename || '画板选区').replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
    const url = URL.createObjectURL(blob)
    try {
      const link = document.createElement('a')
      link.href = url
      link.download = `${safeName}-2x.png`
      document.body.appendChild(link)
      link.click()
      link.remove()
    } finally {
      setTimeout(() => URL.revokeObjectURL(url), 1000)
    }
    return 'downloaded'
  }
  throw new Error('当前环境限制了剪贴板与下载权限，请检查浏览器权限设置')
}
