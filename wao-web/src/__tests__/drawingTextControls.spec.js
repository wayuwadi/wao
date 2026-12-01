import { describe, expect, it, vi } from 'vitest'
import { installTextActions, removeTextPreview, syncTextPreview } from '../../node_modules/@excalidraw/excalidraw/dist/prod/wao-text-controls.mjs'

function setup() {
  const container = document.createElement('div')
  const editor = document.createElement('textarea')
  editor.className = 'excalidraw-wysiwyg'
  editor.value = '开发：待定'
  container.append(editor)
  const element = { id: 'text', type: 'text', text: editor.value, strokeColor: '#e03131', customData: { unrelated: true } }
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
    editor.setSelectionRange(3, 5)
    const shape = { id: 'shape', type: 'rectangle' }
    const result = stroke.perform([shape, element], state, { currentItemStrokeColor: '#1971c2' }, app)
    expect(result.elements[0]).toBe(shape)
    const changed = result.elements[1]
    expect(changed.strokeColor).toBe('#e03131')
    expect(changed.customData).toMatchObject({ unrelated: true, waoTextStyle: {
      source: editor.value, runs: [{ start: 3, end: 5, color: '#1971c2' }],
    } })
    syncTextPreview(editor, changed)
    expect(editor.nextElementSibling.querySelector('span').textContent).toBe('待定')
    removeTextPreview(editor)
    expect(editor.nextElementSibling).toBeNull()
    expect(editor.selectionStart).toBe(3)
  })

  it('只有光标或只打开色板时交回原生操作', () => {
    const { editor, element, state, app, nativeStroke, stroke } = setup()
    editor.setSelectionRange(3, 3)
    stroke.perform([element], state, { currentItemStrokeColor: '#1971c2' }, app)
    editor.setSelectionRange(3, 5)
    stroke.perform([element], state, { openPopup: 'elementStroke' }, app)
    expect(nativeStroke).toHaveBeenCalledTimes(2)
  })

  it('拖动预览可以超过 XL，松手时提交到原生撤销历史', () => {
    const { state, app, element, size } = setup()
    expect(size.perform([element], state, { preview: 107 }, app)).toEqual({ size: 107, captureUpdate: 'eventually' })
    expect(size.perform([element], state, 107, app)).toEqual({ size: 107, captureUpdate: 'immediate' })
  })
})
