import type { ExcalidrawTextElement } from '@excalidraw/excalidraw/element/types'

export interface TextColorRange { start: number; end: number; href?: string; color?: string; bold?: boolean; italic?: boolean; fontSize?: number }
export interface DrawingTextStyle { source: string; background?: string; keepTextColor?: boolean; runs: TextColorRange[] }
type TextContent = Pick<ExcalidrawTextElement, 'text' | 'originalText' | 'customData'>
export const textStyleKey: 'waoTextStyle'
export function textSource(element: TextContent): string
export function contrastingText(color: string): string
export function readTextStyle(element: TextContent): DrawingTextStyle
export function setTextRange(runs: TextColorRange[], start: number, end: number, color?: string): TextColorRange[]
export function textSegments(text: string, runs: TextColorRange[], offset?: number): Array<TextColorRange & { text: string }>
export function styleSvgText(node: SVGGElement, element: TextContent & Pick<ExcalidrawTextElement, 'width' | 'height' | 'fontSize'>, lines: string[]): void

export function safeTextHref(value: unknown): string | undefined
export function textLinkRange(runs: TextColorRange[], start: number, end: number): { start: number; end: number; href?: string }
export function formatTextRange(runs: TextColorRange[], start: number, end: number, patch: Partial<Omit<TextColorRange, 'start' | 'end'>>): TextColorRange[]
