import { describe, expect, it, vi } from 'vitest'
import { paintStyledText, pickTextLink } from '@/utils/drawingTextStyle.mjs'
import { createTextInput } from '../../node_modules/@excalidraw/excalidraw/dist/prod/wao-rich-input.mjs'
import { installTextActions, removeTextPreview, syncTextPreview } from '../../node_modules/@excalidraw/excalidraw/dist/prod/wao-text-controls.mjs'

function setup() {
  const container = document.createElement('div')
  const element = { id: 'text', type: 'text', originalText: '开发：待定', text: '开发：待定', fontSize: 24, strokeColor: '#e03131', customData: { unrelated: true } }
  const editor = createTextInput(element)
  editor.className = 'excalidraw-wysiwyg'
  editor.value = '开发：待定'
  container.append(editor)
  const state = { editingTextElement: element }
  const app = { excalidrawContainerRef: { current: container } }
  const nativeStroke = vi.fn(() => false)
  const stroke = { perform: nativeStroke }
  const size = { perform: vi.fn((_items, _state, size) => ({ size, captureUpdate: 'immediate' })) }
  installTextActions(stroke, size, (item, changes) => ({ ...item, ...changes }), { IMMEDIATELY: 'immediate', EVENTUALLY: 'eventually' })
  return { editor, element, state, app, nativeStroke, stroke, size }
}

describe('画布原生文字操作', () => {
  it('色板只修改正在编辑的文字选区，保留容器和相邻文字，预览可以清理', () => {
    const { editor, element, state, app, stroke } = setup()
    editor.selectionStart = 3
    editor.selectionEnd = 5
    const shape = { id: 'shape', type: 'rectangle' }
    const result = stroke.perform([shape, element], state, { currentItemStrokeColor: '#1971c2' }, app)
    expect(result.elements[0]).toBe(shape)
    const changed = result.elements[1]
    expect(changed.strokeColor).toBe('#e03131')
    expect(changed.customData).toMatchObject({ unrelated: true, waoTextStyle: {
      source: editor.value, runs: [{ start: 3, end: 5, color: '#1971c2' }],
    } })
    syncTextPreview(editor, changed)
    expect(editor.querySelector('span').textContent).toBe('待定')
    expect(editor.selectionStart).toBe(3)
    removeTextPreview(editor)
  })

  it('跨行选区可以叠加、切换或单独清除格式', () => {
    const { editor, element, state, app, size } = setup()
    editor.value = element.originalText = element.text = '开发：待定\n第二行'
    editor.selectionStart = 3
    editor.selectionEnd = 7
    let current = element
    function apply(value) {
      current = size.perform([current], state, value, app).elements[0]
      return current.customData.waoTextStyle?.runs
    }
    apply({ format: 'bold' })
    apply({ format: 'italic' })
    expect(apply(80)).toEqual([{ start: 3, end: 7, bold: true, italic: true, fontSize: 80 }])
    editor.selectionStart = 4
    expect(apply({ format: 'bold' })[1]).toEqual({ start: 4, end: 7, italic: true, fontSize: 80 })
    expect(apply({ format: 'clear' })).toEqual([{ start: 3, end: 4, bold: true, italic: true, fontSize: 80 }])
    removeTextPreview(editor)
  })

  it('只有光标或只打开色板时交回原生操作', () => {
    const { editor, element, state, app, nativeStroke, stroke } = setup()
    editor.selectionStart = 3
    editor.selectionEnd = 3
    stroke.perform([element], state, { currentItemStrokeColor: '#1971c2' }, app)
    editor.selectionStart = 3
    editor.selectionEnd = 5
    stroke.perform([element], state, { openPopup: 'elementStroke' }, app)
    expect(nativeStroke).toHaveBeenCalledTimes(2)
  })

  it('拖动预览可以超过 XL，松手时提交到原生撤销历史', () => {
    const { state, app, element, size } = setup()
    expect(size.perform([element], state, { preview: 107 }, app)).toEqual({ size: 107, captureUpdate: 'eventually' })
    expect(size.perform([element], state, 107, app)).toEqual({ size: 107, captureUpdate: 'immediate' })
  })
})

it('根据实际换行与居中位置点击绑定文字，拖动和未链接的文字不会打开链接', () => {
  const href = 'https://example.com/topic'
  const text = { id: 'label', type: 'text', text: '甲乙\n丙丁', originalText: '甲乙丙丁', fontSize: 20, lineHeight: 1.25,
    textAlign: 'center', width: 60, height: 50, angle: 0, strokeColor: '#000000',
    customData: { waoTextStyle: { source: '甲乙丙丁', runs: [{ start: 1, end: 3, href }] } } }
  const context = { font: '20px sans-serif', save() {}, restore() {}, fillRect() {}, fillText() {},
    measureText: value => ({ width: value.length * 10 }) }
  paintStyledText(context, text, text.text.split('\n'), 30, 25, 20, false)
  const app = { scene: { getNonDeletedElementsMap: () => new Map([[text.id, text]]) } }
  const down = { hit: { element: { type: 'rectangle', boundElements: [{ type: 'text', id: text.id }] } },
    drag: { hasOccurred: false }, boxSelection: { hasOccurred: false }, resize: {}, origin: { x: 125, y: 235 } }
  const pick = () => pickTextLink(app, down, () => [100, 200])
  expect(pick()).toEqual({ id: text.id, offset: 2, href })
  down.origin.x = 135
  expect(pick()).toBeUndefined()
  down.origin.y = 210
  expect(pick()).toEqual({ id: text.id, offset: 1, href })
  down.drag.hasOccurred = true
  expect(pick()).toBeUndefined()
})
