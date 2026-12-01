import { expect, it } from 'vitest'
import { contrastingText, readTextStyle, setTextRange, styleSvgText } from '@/utils/drawingTextStyle.mjs'

it('重叠选区只替换选中的字符，清除后保留邻近颜色', () => {
  const runs = setTextRange([], 0, 6, '#c92a2a')
  const mixed = setTextRange(runs, 2, 4, '#245eb5')
  expect(setTextRange(mixed, 3, 5)).toEqual([
    { start: 0, end: 2, color: '#c92a2a' }, { start: 2, end: 3, color: '#245eb5' },
    { start: 5, end: 6, color: '#c92a2a' },
  ])
})

it('SVG 为多行中文匹配局部颜色，保留全部文字和高对比背景', () => {
  const element = { text: '商品\n库存预警', originalText: '商品库存预警', fontSize: 20, width: 90, height: 50,
    customData: { waoTextStyle: { source: '商品库存预警', background: '#243a70', runs: [{ start: 2, end: 4, color: '#fff0a8' }] } },
  }
  const namespace = 'http://www.w3.org/2000/svg'
  const node = document.createElementNS(namespace, 'g')
  const lines = element.text.split('\n')
  for (const line of lines) {
    const text = document.createElementNS(namespace, 'text')
    text.textContent = line
    node.append(text)
  }
  styleSvgText(node, element, lines)
  expect(node.firstElementChild?.getAttribute('fill')).toBe('#243a70')
  expect(node.querySelector('text')?.getAttribute('fill')).toBe('#ffffff')
  expect(node.querySelector('tspan')?.textContent).toBe('库存')
  expect(node.querySelector('tspan')?.getAttribute('fill')).toBe('#fff0a8')
  expect(node.textContent).toBe('商品库存预警')
  expect(contrastingText('#fff0a8')).toBe('#000000')
})

it('原生文字编辑后迁移不受影响的高亮范围，丢弃失效样式', () => {
  const element = { text: '新增：库存预警', originalText: '新增：库存预警', customData: {
    waoTextStyle: { source: '库存预警', background: { toString: null }, runs: [{ start: 2, end: 4, color: '#c92a2a' }] },
  } }
  expect(readTextStyle(element)).toEqual({
    source: '新增：库存预警', background: undefined, runs: [{ start: 5, end: 7, color: '#c92a2a' }],
  })
})

it('局部大字在 SVG 中与相邻文字共用基线，并为下一行留出行高', () => {
  const element = { originalText: '开发：待定\n下一行', text: '开发：待定\n下一行', fontSize: 20, lineHeight: 1.25, width: 220, height: 125,
    customData: { waoTextStyle: { source: '开发：待定\n下一行', runs: [{ start: 3, end: 5, fontSize: 80, bold: true, italic: true }] } } }
  const node = document.createElementNS('http://www.w3.org/2000/svg', 'g')
  for (const line of element.text.split('\n')) {
    const child = document.createElementNS(node.namespaceURI, 'text')
    child.setAttribute('y', '20')
    child.textContent = line
    node.append(child)
  }
  styleSvgText(node, element, element.text.split('\n'))
  const span = node.querySelector('tspan')!
  expect([span.textContent, span.getAttribute('font-weight'), span.getAttribute('font-style'), span.getAttribute('font-size')]).toEqual(['待定', 'bold', 'italic', '80px'])
  expect([...node.querySelectorAll('text')].map(line => line.getAttribute('y'))).toEqual(['80', '120'])
})
