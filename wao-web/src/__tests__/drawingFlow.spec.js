import { expect, it } from 'vitest'
import { insideFlowShape } from '../../scripts/excalidraw-flow.mjs'

const shape = { x: 0, y: 0, angle: 0, width: 300, height: 120, type: 'rectangle' }

it('双击透明方框偏离中心的内部位置仍绑定标签，旋转后沿用图形坐标', () => {
  expect(insideFlowShape(shape, 30, 20)).toBe(true)
  expect(insideFlowShape({ ...shape, angle: Math.PI / 2 }, 30, 20)).toBe(false)
  expect(insideFlowShape({ ...shape, angle: Math.PI / 2 }, 154, 194)).toBe(true)
})

it('菱形和椭圆外的空白及箭头保留原有双击逻辑', () => {
  for (const type of ['diamond', 'ellipse']) {
    expect(insideFlowShape({ ...shape, type }, 12, 10)).toBe(false)
    expect(insideFlowShape({ ...shape, type }, 100, 60)).toBe(true)
  }
  expect(insideFlowShape({ ...shape, type: 'arrow' }, 150, 60)).toBe(false)
})
