import {
  dataUrlToBlob,
  isDrawioSceneJson,
  isSafePngDataUrl,
  parseDrawioEnvelope,
  rasterizeSvgToPngBlob,
} from './drawioScene'

export type DrawingImageFormat = 'png' | 'jpg' | 'svg'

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
