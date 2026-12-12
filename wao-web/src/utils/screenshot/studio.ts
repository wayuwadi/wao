import type { Rect, AnnotationTool } from './types'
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
