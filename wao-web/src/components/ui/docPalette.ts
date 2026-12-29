import { getStyleProperty } from '@tiptap/core'
import Highlight from '@tiptap/extension-highlight'
import { Color } from '@tiptap/extension-text-style'

/**
 * 文档划词 6 色。正文只保存稳定的十六进制原值（兼容飞书粘贴、旧文档和剪贴板），
 * 渲染时映射到 tokens.css 的三主题语义变量，深色与夜幕赛博下自动换成柔和深底。
 */
export type DocColorKey = 'gray' | 'blue' | 'green' | 'amber' | 'red' | 'purple'
export interface DocColorOption { key: DocColorKey; label: string; value: string; token: string }

export const DOC_TEXT_COLORS: readonly DocColorOption[] = [
  { key: 'gray', label: '灰色', value: '#646a73', token: '--wao-doc-text-gray' },
  { key: 'blue', label: '蓝色', value: '#245bdb', token: '--wao-doc-text-blue' },
  { key: 'green', label: '绿色', value: '#2ea121', token: '--wao-doc-text-green' },
  { key: 'amber', label: '琥珀', value: '#de7802', token: '--wao-doc-text-amber' },
  { key: 'red', label: '红色', value: '#d83931', token: '--wao-doc-text-red' },
  { key: 'purple', label: '紫色', value: '#6425d0', token: '--wao-doc-text-purple' },
]

export const DOC_HIGHLIGHT_COLORS: readonly DocColorOption[] = [
  { key: 'gray', label: '灰色', value: '#eff0f1', token: '--wao-doc-highlight-gray' },
  { key: 'blue', label: '蓝色', value: '#dbeafe', token: '--wao-doc-highlight-blue' },
  { key: 'green', label: '绿色', value: '#d9f5d6', token: '--wao-doc-highlight-green' },
  { key: 'amber', label: '琥珀', value: '#feead2', token: '--wao-doc-highlight-amber' },
  { key: 'red', label: '红色', value: '#fde2e2', token: '--wao-doc-highlight-red' },
  { key: 'purple', label: '紫色', value: '#ede2fe', token: '--wao-doc-highlight-purple' },
]

/** 旧版默认正文黑色等同于“默认文字”，跟随主题正文色。 */
const LEGACY_DEFAULT_TEXT = '#1f2329'

/** 粘贴清洗允许保留的颜色：6 色原值与旧版默认黑色。 */
export const DOC_PASTE_COLORS: ReadonlySet<string> = new Set([
  LEGACY_DEFAULT_TEXT,
  ...DOC_TEXT_COLORS.map(item => item.value),
  ...DOC_HIGHLIGHT_COLORS.map(item => item.value),
])

const SAFE_COLOR = /^(?:#[\da-f]{3,8}|rgba?\(\s*[\d.\s,%]+\)|var\(--wao-doc-(?:text|highlight)-[a-z]+(?:,\s*#[\da-f]{3,8})?\))$/i

/** 只接受纯颜色值，避免 data 属性把额外声明拼进 style。 */
export function safeDocColor(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim().replace(/['"]+/g, '')
  return SAFE_COLOR.test(trimmed) ? trimmed : null
}

function findOption(options: readonly DocColorOption[], value: string) {
  const normalized = value.trim().toLowerCase()
  return options.find(item => item.value === normalized || `var(${item.token})` === normalized)
}

/** 已保存的文字色 → 可随主题切换的 CSS 值；未知颜色保持原样。 */
export function themedTextColor(value: string): string {
  if (value.trim().toLowerCase() === LEGACY_DEFAULT_TEXT) return `var(--wao-text, ${LEGACY_DEFAULT_TEXT})`
  const option = findOption(DOC_TEXT_COLORS, value)
  return option ? `var(${option.token}, ${option.value})` : value
}

/** 已保存的高亮色 → 可随主题切换的 CSS 值；未知颜色保持原样。 */
export function themedHighlightColor(value: string): string {
  const option = findOption(DOC_HIGHLIGHT_COLORS, value)
  return option ? `var(${option.token}, ${option.value})` : value
}

/** 当前选区的 6 色键；用于色板按下态。 */
export function docColorKey(options: readonly DocColorOption[], value: unknown): DocColorKey | null {
  return typeof value === 'string' ? findOption(options, value)?.key ?? null : null
}

function canonicalColor(options: readonly DocColorOption[], value: string | null): string | null {
  if (!value) return null
  return findOption(options, value)?.value ?? value
}

/** 文字色：保存原值并输出 data-text-color，站内复制粘贴可无损往返。 */
export const ThemedColor = Color.extend({
  addGlobalAttributes() {
    return [{
      types: this.options.types,
      attributes: {
        color: {
          default: null,
          parseHTML: (element: HTMLElement) => canonicalColor(DOC_TEXT_COLORS,
            safeDocColor(element.getAttribute('data-text-color'))
            ?? safeDocColor(getStyleProperty(element, 'color') ?? element.style.color)),
          renderHTML: (attributes: Record<string, unknown>) => {
            const color = safeDocColor(attributes.color)
            return color ? { 'data-text-color': color, style: `color: ${themedTextColor(color)}` } : {}
          },
        },
      },
    }]
  },
})

/** 荧光高亮：多色模式下以 data-color 保存原值，背景跟随主题 token。 */
export const ThemedHighlight = Highlight.extend({
  addAttributes() {
    return {
      color: {
        default: null,
        parseHTML: (element: HTMLElement) => canonicalColor(DOC_HIGHLIGHT_COLORS,
          safeDocColor(element.getAttribute('data-color'))
          ?? safeDocColor(getStyleProperty(element, 'background-color') ?? element.style.backgroundColor)),
        renderHTML: (attributes: Record<string, unknown>) => {
          const color = safeDocColor(attributes.color)
          return color ? { 'data-color': color, style: `background-color: ${themedHighlightColor(color)}; color: inherit` } : {}
        },
      },
    }
  },
})
