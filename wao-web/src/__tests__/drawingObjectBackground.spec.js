import { describe, it, expect, vi } from 'vitest'
import { installObjectBackground, displayedBackground, frameBackdrop, svgFrameBackdrop } from '../../node_modules/@excalidraw/excalidraw/dist/prod/wao-object-background.mjs'
import { textForeground, readTextStyle } from '../utils/drawingTextStyle.mjs'

function setup(elements, selected) {
  const native = vi.fn()
  const action = { perform: native }
  const state = { selectedElementIds: Object.fromEntries(selected.map(id => [id, true])) }
  installObjectBackground(action, (el, changes) => ({ ...el, ...changes }), type => ['rectangle', 'ellipse', 'diamond'].includes(type), { IMMEDIATELY: 'now' })
  return color => action.perform(elements, state, { currentItemBackgroundColor: color }, {})
}

describe('对象背景色', () => {
  it('文字底色独立于字色和选区格式，并可单独清除', () => {
    const runs = [{ start: 0, end: 2, color: '#1971c2', bold: true, italic: true, fontSize: 48 }]
    const el = { id: 'a', type: 'text', text: '文字示例', strokeColor: '#e03131', backgroundColor: '#abcdef', customData: { other: 1, waoTextStyle: { source: '文字示例', runs } } }
    expect(displayedBackground(el)).toBe('transparent')
    const [updated] = setup([el], ['a'])('#fff3bf').elements
    expect(displayedBackground(updated)).toBe('#fff3bf')
    expect(textForeground(updated.strokeColor, readTextStyle(updated))).toBe(el.strokeColor)
    expect(updated.customData.waoTextStyle.runs).toEqual(runs)
    const [cleared] = setup([updated], ['a'])('transparent').elements
    expect(displayedBackground(cleared)).toBe('transparent')
    expect(cleared.customData).toEqual(el.customData)
  })

  it('画框、图形批量着色，保留画框内容、绑定标签和锁定对象', () => {
    const models = [
      { id: 'f', type: 'frame' }, { id: 'r', type: 'rectangle' }, { id: 'e', type: 'ellipse' }, { id: 'd', type: 'diamond' },
      { id: 'c', type: 'rectangle', frameId: 'f' }, { id: 'l', type: 'text', containerId: 'r' }, { id: 'k', type: 'diamond', locked: true },
    ]
    const result = setup(models, models.map(el => el.id))('#d3f9d8')
    expect(result.elements.slice(0, 4).map(displayedBackground)).toEqual(Array(4).fill('#d3f9d8'))
    models.slice(4).forEach((el, i) => expect(result.elements[i + 4]).toBe(el))
    expect(result.captureUpdate).toBe('now')
  })

  it('画框底色在第一个子元素之前绘制且只生成一次，导出保留偏移和透明度', () => {
    const frame = { id: 'f', type: 'frame', backgroundColor: '#d0ebff', x: 10, y: 12, width: 140, height: 60, opacity: 50 }
    const items = new Map([[frame.id, frame]])
    const painted = new Set()
    expect(frameBackdrop({ id: 'before' }, items, painted)).toBeNull()
    expect(frameBackdrop({ frameId: 'f' }, items, painted)).toBe(frame)
    expect(frameBackdrop(frame, items, painted)).toBeNull()
    expect(frameBackdrop({ ...frame, backgroundColor: 'transparent' }, items, new Set())).toBeNull()
    const root = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
    svgFrameBackdrop(root, frame, { offsetX: -5, offsetY: 10 }, 8)
    const rect = root.firstElementChild
    expect(['x', 'y', 'fill', 'opacity'].map(key => rect.getAttribute(key))).toEqual(['5', '22', '#d0ebff', '0.5'])
  })
})
