import { computed, ref } from 'vue'

export type WaoAppIconPresetId = 'classic' | 'indigo' | 'obsidian' | 'aurora' | 'ink'

export interface WaoAppIconApplyPayload {
  mode: 'preset' | 'custom'
  presetId: WaoAppIconPresetId
  /**
   * 512x512 PNG 的纯 base64 字符串（不含 data:image/png;base64, 前缀）；
   * 已含 macOS HIG 安全留白与 squircle 圆角及微阴影。
   * 当 mode === 'preset' && presetId === 'classic' 时可为 null，表示还原系统默认签名图标。
   */
  pngBase64?: string | null
}

export interface WaoAppIconPersisted {
  mode: 'preset' | 'custom'
  presetId: WaoAppIconPresetId
  hasCustomFile: boolean
}

export interface WaoAppIconBridge {
  applyIcon(payload: WaoAppIconApplyPayload): Promise<{ applied: boolean }>
  resetIcon(): Promise<void>
  getPersistedIcon(): Promise<WaoAppIconPersisted>
}

declare global {
  interface Window {
    waoAppIcon?: WaoAppIconBridge
  }
}

export interface AppIconPreset {
  id: WaoAppIconPresetId
  name: string
  badge: string
  desc: string
  bgStart: string
  bgEnd: string
  stroke: string
}

export const APP_ICON_STORAGE_KEY = 'wao-app-icon-v1'
export const APP_ICON_MAX_FILE_BYTES = 5 * 1024 * 1024
export const APP_ICON_ALLOWED_MIME = ['image/png', 'image/jpeg', 'image/webp'] as const

export const APP_ICON_PRESETS: readonly AppIconPreset[] = [
  {
    id: 'classic',
    name: '经典白底蓝标',
    badge: '默认',
    desc: '温润白底微渐变 + 品牌蓝柔环，与官方签名图标同源',
    bgStart: '#ffffff',
    bgEnd: '#eef2fb',
    stroke: '#5665e9',
  },
  {
    id: 'indigo',
    name: '品牌蓝底白标',
    badge: '高辨识',
    desc: '饱满 WAO 品牌蓝底 + 纯白柔环，浅/深色 Dock 一眼锁定',
    bgStart: '#6270f5',
    bgEnd: '#3f4ed4',
    stroke: '#ffffff',
  },
  {
    id: 'obsidian',
    name: '暗黑极客夜幕',
    badge: '暗黑',
    desc: '深邃碳黑底 + 柔和亮蓝柔环，融入深色与极客桌面',
    bgStart: '#1a2030',
    bgEnd: '#0d1018',
    stroke: '#8694ff',
  },
  {
    id: 'aurora',
    name: '柔彩极光',
    badge: '灵动',
    desc: '克制靛蓝到薄荷青柔彩渐变 + 纯白柔环，轻盈通透',
    bgStart: '#4f46e5',
    bgEnd: '#14b8a6',
    stroke: '#ffffff',
  },
  {
    id: 'ink',
    name: '纸墨极简',
    badge: '克制',
    desc: '暖雾米纸底 + 深墨炭线柔环，安静温润的书写感',
    bgStart: '#f7f4ee',
    bgEnd: '#e7e2d7',
    stroke: '#1e2433',
  },
] as const

interface StoredAppIconState {
  version: 1
  mode: 'preset' | 'custom'
  presetId: WaoAppIconPresetId
  customPreviewDataUrl?: string | null
  customFaviconDataUrl?: string | null
  customFileName?: string | null
}

const VALID_PRESET_IDS = new Set<string>(APP_ICON_PRESETS.map((p) => p.id))

export function isValidPresetId(value: unknown): value is WaoAppIconPresetId {
  return typeof value === 'string' && VALID_PRESET_IDS.has(value)
}

export function getPresetById(id: WaoAppIconPresetId): AppIconPreset {
  return APP_ICON_PRESETS.find((item) => item.id === id) ?? APP_ICON_PRESETS[0]!
}

export function buildPresetSvgDataUrl(presetId: WaoAppIconPresetId): string {
  const preset = getPresetById(presetId)
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><defs><linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="${preset.bgStart}"/><stop offset="100%" stop-color="${preset.bgEnd}"/></linearGradient><mask id="cross"><rect width="100" height="100" fill="white"/><path d="M44 40.4 L56 62.5" fill="none" stroke="black" stroke-width="12.5"/></mask></defs><rect width="100" height="100" fill="url(#bg)"/><g transform="translate(8, 8) scale(0.84)"><path d="M22 22 C13 22 11 32 16 45 L25 69 C29 80 36 79 41 68 L60 33 C65 24 71 22 78 22 C87 22 89 32 84 45 L75 69 C71 80 64 79 59 68 L40 33 C35 24 29 22 22 22 Z" fill="none" stroke="${preset.stroke}" stroke-width="7.6" stroke-linejoin="round" stroke-linecap="round" mask="url(#cross)"/><path d="M44 40.4 L56 62.5" fill="none" stroke="${preset.stroke}" stroke-width="7.6" stroke-linecap="butt"/></g></svg>`
  return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg)
}

export function stripDataUrlPrefix(dataUrl: string): string {
  return dataUrl.replace(/^data:image\/[^;]+;base64,/, '')
}

function drawSquirclePath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  size: number,
  radius: number,
) {
  const r = Math.min(radius, size / 2)
  ctx.beginPath()
  ctx.moveTo(x + r, y)
  ctx.lineTo(x + size - r, y)
  ctx.quadraticCurveTo(x + size, y, x + size, y + r)
  ctx.lineTo(x + size, y + size - r)
  ctx.quadraticCurveTo(x + size, y + size, x + size - r, y + size)
  ctx.lineTo(x + r, y + size)
  ctx.quadraticCurveTo(x, y + size, x, y + size - r)
  ctx.lineTo(x, y + r)
  ctx.quadraticCurveTo(x, y, x + r, y)
  ctx.closePath()
}

function traceSoftLoopPath(ctx: CanvasRenderingContext2D) {
  ctx.beginPath()
  ctx.moveTo(22, 22)
  ctx.bezierCurveTo(13, 22, 11, 32, 16, 45)
  ctx.lineTo(25, 69)
  ctx.bezierCurveTo(29, 80, 36, 79, 41, 68)
  ctx.lineTo(60, 33)
  ctx.bezierCurveTo(65, 24, 71, 22, 78, 22)
  ctx.bezierCurveTo(87, 22, 89, 32, 84, 45)
  ctx.lineTo(75, 69)
  ctx.bezierCurveTo(71, 80, 64, 79, 59, 68)
  ctx.lineTo(40, 33)
  ctx.bezierCurveTo(35, 24, 29, 22, 22, 22)
  ctx.closePath()
}

function drawPresetArtwork(
  ctx: CanvasRenderingContext2D,
  preset: AppIconPreset,
  x: number,
  y: number,
  size: number,
) {
  const grad = ctx.createLinearGradient(x, y, x + size, y + size)
  grad.addColorStop(0, preset.bgStart)
  grad.addColorStop(1, preset.bgEnd)
  ctx.fillStyle = grad
  ctx.fillRect(x, y, size, size)

  // Draw the wao-soft-loop-v4 crossing mark on a scratch canvas so destination-out only masks the loop stroke.
  const loopCanvas = document.createElement('canvas')
  loopCanvas.width = Math.max(1, Math.round(size))
  loopCanvas.height = Math.max(1, Math.round(size))
  const loopCtx = loopCanvas.getContext('2d')
  const scale = size / 100

  if (loopCtx) {
    loopCtx.save()
    loopCtx.scale(scale, scale)
    loopCtx.translate(8, 8)
    loopCtx.scale(0.84, 0.84)
    traceSoftLoopPath(loopCtx)
    loopCtx.strokeStyle = preset.stroke
    loopCtx.lineWidth = 7.6
    loopCtx.lineJoin = 'round'
    loopCtx.lineCap = 'round'
    loopCtx.stroke()

    loopCtx.globalCompositeOperation = 'destination-out'
    loopCtx.beginPath()
    loopCtx.moveTo(44, 40.4)
    loopCtx.lineTo(56, 62.5)
    loopCtx.strokeStyle = '#000000'
    loopCtx.lineWidth = 12.5
    loopCtx.lineCap = 'butt'
    loopCtx.stroke()

    loopCtx.globalCompositeOperation = 'source-over'
    loopCtx.beginPath()
    loopCtx.moveTo(44, 40.4)
    loopCtx.lineTo(56, 62.5)
    loopCtx.strokeStyle = preset.stroke
    loopCtx.lineWidth = 7.6
    loopCtx.lineCap = 'butt'
    loopCtx.stroke()
    loopCtx.restore()
    ctx.drawImage(loopCanvas, x, y, size, size)
    return
  }

  ctx.save()
  ctx.translate(x, y)
  ctx.scale(scale, scale)
  ctx.translate(8, 8)
  ctx.scale(0.84, 0.84)
  traceSoftLoopPath(ctx)
  ctx.strokeStyle = preset.stroke
  ctx.lineWidth = 7.6
  ctx.lineJoin = 'round'
  ctx.lineCap = 'round'
  ctx.stroke()
  ctx.restore()
}

function drawCroppedSquare(
  ctx: CanvasRenderingContext2D,
  source: CanvasImageSource,
  srcWidth: number,
  srcHeight: number,
  dx: number,
  dy: number,
  dSize: number,
) {
  const minSide = Math.min(srcWidth, srcHeight)
  const sx = (srcWidth - minSide) / 2
  const sy = (srcHeight - minSide) / 2
  ctx.drawImage(source, sx, sy, minSide, minSide, dx, dy, dSize, dSize)
}

function renderSquircleCanvas(
  size: number,
  insetRatio: number,
  withShadow: boolean,
  paint: (ctx: CanvasRenderingContext2D, x: number, y: number, innerSize: number) => void,
): string | null {
  if (typeof document === 'undefined') return null
  const canvas = document.createElement('canvas')
  canvas.width = size
  canvas.height = size
  const ctx = canvas.getContext('2d')
  if (!ctx) return null

  const inset = Math.round(size * insetRatio)
  const innerSize = size - inset * 2
  const radius = Math.round(innerSize * 0.2237)

  if (withShadow) {
    ctx.save()
    ctx.shadowColor = 'rgba(15, 23, 42, 0.24)'
    ctx.shadowBlur = Math.round(size * 0.036)
    ctx.shadowOffsetX = 0
    ctx.shadowOffsetY = Math.round(size * 0.016)
    ctx.fillStyle = '#000000'
    drawSquirclePath(ctx, inset, inset, innerSize, radius)
    ctx.fill()
    ctx.restore()
  }

  ctx.save()
  drawSquirclePath(ctx, inset, inset, innerSize, radius)
  ctx.clip()
  paint(ctx, inset, inset, innerSize)
  ctx.restore()

  return canvas.toDataURL('image/png')
}

export function renderPresetFaviconDataUrl(presetId: WaoAppIconPresetId): string {
  const preset = getPresetById(presetId)
  const png = renderSquircleCanvas(64, 0, false, (ctx, x, y, inner) => {
    drawPresetArtwork(ctx, preset, x, y, inner)
  })
  return png || buildPresetSvgDataUrl(presetId)
}

export function renderPresetMacPngBase64(presetId: WaoAppIconPresetId): string {
  const preset = getPresetById(presetId)
  // macOS Big Sur+ HIG: ~10% transparent safe inset on each side + continuous squircle + subtle drop shadow.
  const png = renderSquircleCanvas(512, 0.0975, true, (ctx, x, y, inner) => {
    drawPresetArtwork(ctx, preset, x, y, inner)
  })
  return png ? stripDataUrlPrefix(png) : ''
}

export function renderImageSourceToIcons(
  source: CanvasImageSource,
  width: number,
  height: number,
): { faviconDataUrl: string; previewDataUrl: string; macPngBase64: string } {
  const faviconDataUrl =
    renderSquircleCanvas(64, 0, false, (ctx, x, y, inner) => {
      drawCroppedSquare(ctx, source, width, height, x, y, inner)
    }) ?? ''

  const previewDataUrl =
    renderSquircleCanvas(192, 0, false, (ctx, x, y, inner) => {
      drawCroppedSquare(ctx, source, width, height, x, y, inner)
    }) ?? faviconDataUrl

  const macDataUrl =
    renderSquircleCanvas(512, 0.0975, true, (ctx, x, y, inner) => {
      drawCroppedSquare(ctx, source, width, height, x, y, inner)
    }) ?? ''

  return {
    faviconDataUrl,
    previewDataUrl,
    macPngBase64: stripDataUrlPrefix(macDataUrl),
  }
}

export function validateCustomIconFile(file: File | null | undefined): string | null {
  if (!file) return '请选择要上传的图片文件'
  const mime = (file.type || '').toLowerCase()
  if (!APP_ICON_ALLOWED_MIME.includes(mime as (typeof APP_ICON_ALLOWED_MIME)[number])) {
    return '仅支持 PNG / JPG / WebP 格式图片，已保留当前图标'
  }
  if (file.size > APP_ICON_MAX_FILE_BYTES) {
    return '图片体积超过 5MB 上限，请压缩后重试，已保留当前图标'
  }
  return null
}

function decodeImageFile(file: File): Promise<{ image: HTMLImageElement; width: number; height: number }> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = () => reject(new Error('无法读取该图片文件，请换一张重试，已保留当前图标'))
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : ''
      if (!result) {
        reject(new Error('图片内容为空或已损坏，请换一张重试，已保留当前图标'))
        return
      }
      const img = new Image()
      img.onload = () => {
        const width = img.naturalWidth || img.width
        const height = img.naturalHeight || img.height
        if (width <= 0 || height <= 0) {
          reject(new Error('图片已损坏或尺寸无效，请换一张重试，已保留当前图标'))
          return
        }
        resolve({ image: img, width, height })
      }
      img.onerror = () => reject(new Error('图片文件已损坏或无法解析，请换一张重试，已保留当前图标'))
      img.src = result
    }
    reader.readAsDataURL(file)
  })
}

export function applyDocumentFavicon(href: string) {
  if (typeof document === 'undefined' || !href) return
  const existing = Array.from(document.head.querySelectorAll<HTMLLinkElement>('link[rel="icon"]'))
  let primary = existing[0]
  if (!primary) {
    primary = document.createElement('link')
    primary.rel = 'icon'
    document.head.appendChild(primary)
  }
  for (let i = 1; i < existing.length; i += 1) {
    existing[i]?.remove()
  }
  primary.type = href.startsWith('data:image/svg+xml') ? 'image/svg+xml' : 'image/png'
  primary.setAttribute('sizes', '64x64')
  primary.href = href
}

function loadStoredState(): StoredAppIconState {
  const fallback: StoredAppIconState = { version: 1, mode: 'preset', presetId: 'classic' }
  if (typeof localStorage === 'undefined') return fallback
  try {
    const raw = localStorage.getItem(APP_ICON_STORAGE_KEY)
    if (!raw) return fallback
    const parsed = JSON.parse(raw) as Partial<StoredAppIconState>
    const presetId = isValidPresetId(parsed.presetId) ? parsed.presetId : 'classic'
    if (
      parsed.mode === 'custom' &&
      typeof parsed.customPreviewDataUrl === 'string' &&
      parsed.customPreviewDataUrl.startsWith('data:image/')
    ) {
      return {
        version: 1,
        mode: 'custom',
        presetId,
        customPreviewDataUrl: parsed.customPreviewDataUrl,
        customFaviconDataUrl:
          typeof parsed.customFaviconDataUrl === 'string' && parsed.customFaviconDataUrl.startsWith('data:image/')
            ? parsed.customFaviconDataUrl
            : parsed.customPreviewDataUrl,
        customFileName: typeof parsed.customFileName === 'string' ? parsed.customFileName : '',
      }
    }
    return { version: 1, mode: 'preset', presetId }
  } catch {
    return fallback
  }
}

function saveStoredState(next: StoredAppIconState) {
  if (typeof localStorage === 'undefined') return
  try {
    localStorage.setItem(APP_ICON_STORAGE_KEY, JSON.stringify(next))
  } catch {
    /* localStorage quota exceeded or unavailable; keep in-memory state */
  }
}

async function syncBridgeForPreset(presetId: WaoAppIconPresetId) {
  const bridge = typeof window !== 'undefined' ? window.waoAppIcon : undefined
  if (!bridge) return
  try {
    if (presetId === 'classic') {
      if (typeof bridge.resetIcon === 'function') {
        await bridge.resetIcon()
      } else if (typeof bridge.applyIcon === 'function') {
        await bridge.applyIcon({ mode: 'preset', presetId: 'classic', pngBase64: null })
      }
      return
    }
    if (typeof bridge.applyIcon === 'function') {
      const pngBase64 = renderPresetMacPngBase64(presetId)
      await bridge.applyIcon({ mode: 'preset', presetId, pngBase64 })
    }
  } catch {
    /* Desktop bridge errors should never break web settings UI */
  }
}

async function syncBridgeForCustom(presetId: WaoAppIconPresetId, pngBase64: string) {
  const bridge = typeof window !== 'undefined' ? window.waoAppIcon : undefined
  if (!bridge || typeof bridge.applyIcon !== 'function') return
  try {
    await bridge.applyIcon({ mode: 'custom', presetId, pngBase64 })
  } catch {
    /* Desktop bridge errors should never break web settings UI */
  }
}

const initial = loadStoredState()
const mode = ref<'preset' | 'custom'>(initial.mode)
const presetId = ref<WaoAppIconPresetId>(initial.presetId)
const customPreviewDataUrl = ref<string | null>(initial.customPreviewDataUrl ?? null)
const customFaviconDataUrl = ref<string | null>(initial.customFaviconDataUrl ?? null)
const customFileName = ref<string>(initial.customFileName ?? '')
const errorMessage = ref<string>('')
const busy = ref<boolean>(false)

function persistCurrentState() {
  saveStoredState({
    version: 1,
    mode: mode.value,
    presetId: presetId.value,
    customPreviewDataUrl: mode.value === 'custom' ? customPreviewDataUrl.value : null,
    customFaviconDataUrl: mode.value === 'custom' ? customFaviconDataUrl.value : null,
    customFileName: mode.value === 'custom' ? customFileName.value : null,
  })
}

function refreshFaviconFromState() {
  if (mode.value === 'custom' && customFaviconDataUrl.value) {
    applyDocumentFavicon(customFaviconDataUrl.value)
    return
  }
  applyDocumentFavicon(renderPresetFaviconDataUrl(presetId.value))
}

export async function initAppIcon(): Promise<void> {
  const stored = loadStoredState()
  mode.value = stored.mode
  presetId.value = stored.presetId
  customPreviewDataUrl.value = stored.customPreviewDataUrl ?? null
  customFaviconDataUrl.value = stored.customFaviconDataUrl ?? null
  customFileName.value = stored.customFileName ?? ''
  errorMessage.value = ''

  // Apply Favicon synchronously on startup to avoid flash.
  if (stored.mode === 'custom' || stored.presetId !== 'classic') {
    refreshFaviconFromState()
  }

  const bridge = typeof window !== 'undefined' ? window.waoAppIcon : undefined
  if (!bridge || typeof bridge.getPersistedIcon !== 'function') return
  try {
    const persisted = await bridge.getPersistedIcon()
    if (!persisted || !isValidPresetId(persisted.presetId)) return
    if (persisted.mode === 'preset') {
      if (mode.value !== 'preset' || presetId.value !== persisted.presetId) {
        mode.value = 'preset'
        presetId.value = persisted.presetId
        customPreviewDataUrl.value = null
        customFaviconDataUrl.value = null
        customFileName.value = ''
        persistCurrentState()
        refreshFaviconFromState()
      }
    } else if (persisted.mode === 'custom' && !persisted.hasCustomFile && mode.value === 'custom') {
      mode.value = 'preset'
      presetId.value = persisted.presetId
      customPreviewDataUrl.value = null
      customFaviconDataUrl.value = null
      customFileName.value = ''
      persistCurrentState()
      refreshFaviconFromState()
    }
  } catch {
    /* Ignore bridge alignment failures on startup */
  }
}

export function resetAppIconStateForTest() {
  mode.value = 'preset'
  presetId.value = 'classic'
  customPreviewDataUrl.value = null
  customFaviconDataUrl.value = null
  customFileName.value = ''
  errorMessage.value = ''
  busy.value = false
}

export function useAppIcon() {
  const activePreset = computed(() => getPresetById(presetId.value))
  const activePresetIndex = computed(() =>
    Math.max(0, APP_ICON_PRESETS.findIndex((item) => item.id === presetId.value)),
  )
  const isCustom = computed(() => mode.value === 'custom' && !!customPreviewDataUrl.value)
  const previewUrl = computed(() =>
    isCustom.value && customPreviewDataUrl.value
      ? customPreviewDataUrl.value
      : buildPresetSvgDataUrl(presetId.value),
  )

  async function selectPreset(nextId: WaoAppIconPresetId) {
    errorMessage.value = ''
    mode.value = 'preset'
    presetId.value = nextId
    customPreviewDataUrl.value = null
    customFaviconDataUrl.value = null
    customFileName.value = ''
    persistCurrentState()
    refreshFaviconFromState()
    await syncBridgeForPreset(nextId)
  }

  async function cyclePreset(delta: number) {
    const total = APP_ICON_PRESETS.length
    const nextIndex = (activePresetIndex.value + delta + total) % total
    const next = APP_ICON_PRESETS[nextIndex]
    if (next) {
      await selectPreset(next.id)
    }
  }

  async function uploadCustomFile(file: File | null | undefined): Promise<boolean> {
    const validationError = validateCustomIconFile(file)
    if (validationError) {
      errorMessage.value = validationError
      return false
    }
    busy.value = true
    errorMessage.value = ''
    try {
      const { image, width, height } = await decodeImageFile(file!)
      const rendered = renderImageSourceToIcons(image, width, height)
      if (!rendered.faviconDataUrl || !rendered.previewDataUrl) {
        errorMessage.value = '图标渲染失败，请重试，已保留当前图标'
        return false
      }
      mode.value = 'custom'
      customPreviewDataUrl.value = rendered.previewDataUrl
      customFaviconDataUrl.value = rendered.faviconDataUrl
      customFileName.value = file!.name
      persistCurrentState()
      refreshFaviconFromState()
      await syncBridgeForCustom(presetId.value, rendered.macPngBase64)
      return true
    } catch (err) {
      errorMessage.value =
        err instanceof Error ? err.message : '图片文件已损坏或无法解析，请换一张重试，已保留当前图标'
      return false
    } finally {
      busy.value = false
    }
  }

  async function removeCustomIcon() {
    await selectPreset(presetId.value)
  }

  function clearError() {
    errorMessage.value = ''
  }

  return {
    mode,
    presetId,
    activePreset,
    activePresetIndex,
    isCustom,
    customFileName,
    previewUrl,
    presets: APP_ICON_PRESETS,
    errorMessage,
    busy,
    selectPreset,
    cyclePreset,
    uploadCustomFile,
    removeCustomIcon,
    clearError,
  }
}
