import type { Rect, AnnotationTool, AnnotationItem } from './types'
import type { ResizeHandle } from './geometry'
import { clampRect } from './geometry'

export function fitRatio(rect: Rect, ratio: number, bounds: Rect, handle: ResizeHandle = 'se') {
  if (!ratio || !Number.isFinite(ratio) || ratio <= 0) return clampRect(rect, bounds)
  const width = Math.min(bounds.width, bounds.height * ratio,
    handle === 'n' || handle === 's' ? rect.height * ratio : rect.width)
  const height = width / ratio
  return clampRect({
    x: rect.x + (handle.includes('w') ? rect.width - width : 0),
    y: rect.y + (handle.includes('n') ? rect.height - height : 0),
    width, height,
  }, bounds)
}

export const bindings = {
  zoom: ['局部放大', 'z'], erase: ['橡皮擦', 'k'], polyline: ['折线', 'p'], cover: ['遮挡', 'j'],
  last: ['上次区域', 'r'], active: ['前台窗口', 'w'], refresh: ['刷新画面', 'f5'],
  size: ['截图选项', 'd'], history: ['历史中心', 'h'], scroll: ['滚动截图', 'l'],
  gif: ['区域录屏', 'g'], ocr: ['识别文字和条码', 'o'], pick: ['复制颜色', 'c'],
  number: ['序号', 'n'], pen: ['画笔', 'b'], arrow: ['箭头', 'a'], text: ['文字', 't'],
  rect: ['矩形', 'm'], ellipse: ['椭圆', 'e'], line: ['直线', 'i'],
  blur: ['模糊', 'u'], marker: ['荧光笔', 'y'], mosaic: ['马赛克', 'x'], select: ['选择', 'v'],
} as const
export type Command = keyof typeof bindings
export const tools: Partial<Record<Command, AnnotationTool>> = {
  zoom: 'zoom', erase: 'erase', polyline: 'polyline', cover: 'cover', number: 'step', pen: 'brush', arrow: 'arrow', text: 'text', rect: 'rect', ellipse: 'ellipse',
  line: 'line', blur: 'blur', marker: 'marker', mosaic: 'mosaic', select: 'select',
}
export function defaults() {
  return Object.fromEntries(Object.entries(bindings).map(([name, [,key]]) => [name, key])) as Record<Command,string>
}
export interface SnapPreference {
  autoHover: boolean
}
export const DEFAULT_SNAP_PREFERENCE: SnapPreference = { autoHover: true }
export function preference<T extends object>(key: string, fallback: T): T {
  try {
    return { ...fallback, ...JSON.parse(localStorage.getItem('wao-studio-' + key) || '{}') }
  } catch { return fallback }
}
export function remember(key: string, value: object) {
  try { localStorage.setItem('wao-studio-' + key, JSON.stringify(value)); return true }
  catch { return false }
}

export function blankBoard(width: number, height: number, transparent: boolean) {
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')
  if (!ctx) throw Error('白板过大')
  if (!transparent) {
    ctx.fillStyle = '#fff'
    ctx.fillRect(0, 0, width, height)
  }
  return canvas.toDataURL()
}

// macOS WebKit may remap Shift + vertical wheel into a horizontal delta.
export function inkWheelDelta(event: Pick<WheelEvent, 'deltaX' | 'deltaY' | 'deltaMode' | 'shiftKey'>) {
  const delta = event.deltaY || (event.shiftKey ? event.deltaX : 0)
  return event.deltaMode ? Math.sign(delta) * 20 : delta
}

export function adjustInk(item: AnnotationItem, delta: number, scaleObject = false): AnnotationItem {
  const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v))
  if (scaleObject || item.tool === 'cover') return { ...item, zoom: clamp((item.zoom || 1) * Math.pow(1.1, delta), 0.2, 5) }
  if (item.tool === 'text') return { ...item, fontSize: clamp(item.fontSize + delta * 2, 10, 96) }
  if (item.tool === 'step') return { ...item, radius: clamp(item.radius + delta, 5, 80) }
  if (item.tool === 'zoom' && item.ink) return { ...item, ink: { ...item.ink, magnification: clamp(item.ink.magnification + delta * 0.5, 1.5, 6) } }
  return { ...item, strokeWidth: clamp(item.strokeWidth + delta, 1, 40) }
}

export function inkSummary(item: AnnotationItem, scaleObject: boolean) {
  if (scaleObject || item.tool === 'cover') return '大小 ' + Math.round((item.zoom || 1) * 100) + '%'
  if (item.tool === 'text') return '字号 ' + Math.round(item.fontSize)
  if (item.tool === 'step') return '序号直径 ' + Math.round(item.radius * 2)
  if (item.tool === 'zoom' && item.ink) return '放大 ' + item.ink.magnification + '×'
  const label = item.tool === 'mosaic' ? '颗粒' : item.tool === 'blur' ? '模糊' : '粗细'
  return label + ' ' + Math.round(item.strokeWidth)
}

export function differenceMap(a: Uint8ClampedArray, b: Uint8ClampedArray, threshold: number) {
  if (a.length !== b.length || a.length % 4) throw Error('对比像素尺寸不同')
  let count = 0
  for (let i=0;i<a.length;i+=4) {
    if (Math.max(Math.abs(a[i]!-b[i]!),Math.abs(a[i+1]!-b[i+1]!),Math.abs(a[i+2]!-b[i+2]!),Math.abs(a[i+3]!-b[i+3]!)) > threshold) {
      count++
      a[i]=255; a[i+1]=48; a[i+2]=86; a[i+3]=255
    } else a[i+3]=a[i+3]!/2
  }
  return count
}
