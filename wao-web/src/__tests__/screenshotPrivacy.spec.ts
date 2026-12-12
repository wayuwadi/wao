import { expect, it } from 'vitest'
import { privacyAreas, privacyMarks } from '@/utils/screenshot/privacy'

const selection = { x: 20, y: 100, width: 400, height: 180 }
const box = { x: 0.2, y: 0.5, width: 0.3, height: 0.1 }
const line = { ...box, confidence: 1, text: 'sample@example.test' }
it('建议只保留类别和相对选区的位置，不保留识别文字，应用时跳过未勾选项', () => {
  const areas = privacyAreas({ text: '', lines: [line, { ...line, text: 'hello' },
    { ...line, text: 'code', barcode: true }], faces: [box] }, selection)
  expect(areas.map(area => area.kind)).toEqual(['邮箱', '二维码或条码', '人脸'])
  expect(areas[0]?.rect).toEqual({ x: 96, y: 186, width: 128, height: 26 })
  areas[1]!.checked = false
  const marks = privacyMarks(areas)
  expect(marks).toHaveLength(2)
  expect(marks.every(mark => mark.tool === 'cover' && mark.color === '#000000')).toBe(true)
  expect(JSON.stringify([marks, areas])).not.toContain(line.text)
})
it('过滤越界候选并裁到选区边界，识别常见敏感字段', () => {
  const lines = ['138 0000 0000', '验证码 1010', 'API_KEY = example', '银行卡', '收件人'].map(text => ({ ...line, text, x: 0, y: 0 }))
  const areas = privacyAreas({ text: '', lines, faces: [{ ...box, x: 2 }, { ...box, y: NaN }] }, selection)
  expect(areas.map(a => a.kind)).toEqual(['电话', '凭证', '凭证', '证件或卡号', '个人信息'])
  expect(areas[0]?.rect).toMatchObject({ x: 20, y: 100 })
})
