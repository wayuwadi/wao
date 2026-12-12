import type { OcrResult, Rect, ShapeAnnotation } from './types'

export interface PrivacyArea {
  kind: string
  rect: Rect
  checked: boolean
}

function classify(value: string) {
  const text = value.normalize('NFKC')
  if (/密码|验证码|密钥|口令|password|secret|token|api[-_ ]?key|bearer\s|sk-[\w-]{10}/i.test(text)) return '凭证'
  if (/\S+@\S+\.\S+/.test(text)) return '邮箱'
  const compact = text.replace(/[\s()-]/g, '')
  if (/\d{15,}|身份证|银行卡|护照/.test(compact)) return '证件或卡号'
  if (/1[3-9]\d{9}|0\d{9,11}|\+\d{8,14}|手机号|电话/.test(compact)) return '电话'
  if (/姓名|收件人|家庭住址|收货地址/.test(text)) return '个人信息'
}

// Keep neither OCR text nor barcode values in the proposal or the undo stack.
export function privacyAreas(result: OcrResult, selection: Rect): PrivacyArea[] {
  const areas: PrivacyArea[] = []
  function add(box: Rect, kind?: string) {
    if (!kind || !(box.width > 0 && box.height > 0)) return
    const pad = kind === '人脸' ? Math.max(4, box.height * selection.height * 0.18) : 4
    const left = Math.max(0, box.x * selection.width - pad)
    const top = Math.max(0, box.y * selection.height - pad)
    const width = Math.min(selection.width, (box.x + box.width) * selection.width + pad) - left
    const height = Math.min(selection.height, (box.y + box.height) * selection.height + pad) - top
    if (width > 0 && height > 0) areas.push({ kind, checked: true, rect: { x: left + selection.x, y: top + selection.y, width, height } })
  }
  for (const line of result.lines) add(line, line.barcode ? '二维码或条码' : classify(line.text))
  for (const face of result.faces ?? []) add(face, '人脸')
  return areas
}

export function privacyMarks(areas: PrivacyArea[]): ShapeAnnotation[] {
  return areas.filter(area => area.checked).map(({ rect }) => ({
    id: crypto.randomUUID(), tool: 'cover', color: '#000000', strokeWidth: 1,
    rect, start: { x: rect.x, y: rect.y }, end: { x: rect.x + rect.width, y: rect.y + rect.height },
  }))
}
