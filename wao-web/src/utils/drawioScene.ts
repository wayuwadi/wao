import type { DrawingEngine } from '@/types/drawingDirectory'

export type { DrawingEngine }

export interface DrawioStats {
  nodeCount: number
  edgeCount: number
  pageCount: number
}

export interface DrawioMetadata extends DrawioStats {
  extractedText: string[]
  keywords: string[]
}

export interface DrawioEnvelope {
  type: 'wao-drawio'
  version: 1
  xml: string
  previewSvg: string
  previewPng: string
  stats: DrawioStats
  extractedText: string[]
  appState: {
    viewBackgroundColor: string
  }
  elements: []
  files: Record<string, never>
}

export type NormalizeDrawioXmlResult =
  | { ok: true; xml: string }
  | { ok: false; error: string }

export const MAX_DRAWIO_XML_BYTES = 10 * 1024 * 1024
export const MAX_DRAWIO_PREVIEW_SVG_BYTES = 2 * 1024 * 1024
export const MAX_DRAWIO_TEXT_ITEMS = 500
export const MAX_DRAWIO_TEXT_BYTES = 32 * 1024

export const DRAWIO_DEFAULT_FONTS = [
  'PingFang SC',
  'Hiragino Sans GB',
  'Microsoft YaHei',
  'Noto Sans SC',
  'Helvetica Neue',
  'Arial',
  'sans-serif',
] as const

export const EMPTY_DRAWIO_XML =
  '<mxfile host="wao" compressed="false"><diagram id="page-1" name="Page-1"><mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/></root></mxGraphModel></diagram></mxfile>'

export const EMPTY_DRAWIO_SCENE =
  '{"type":"wao-drawio","version":1,"xml":"<mxfile host=\\"wao\\" compressed=\\"false\\"><diagram id=\\"page-1\\" name=\\"Page-1\\"><mxGraphModel><root><mxCell id=\\"0\\"/><mxCell id=\\"1\\" parent=\\"0\\"/></root></mxGraphModel></diagram></mxfile>","previewSvg":"","previewPng":"","stats":{"nodeCount":0,"edgeCount":0,"pageCount":1},"extractedText":[],"appState":{"viewBackgroundColor":"#ffffff"},"elements":[],"files":{}}'

const XXE_PATTERN = /<!\s*(?:DOCTYPE|ENTITY)\b/i
const HEX_COLOR_PATTERN = /^#[0-9a-f]{3,8}$/i
const SAFE_PNG_DATA_URL_PATTERN = /^data:image\/png;base64,[A-Za-z0-9+/=\s]+$/i
const SAFE_RASTER_DATA_URL_PATTERN = /^data:image\/(?:png|jpeg|jpg|webp|gif|bmp|avif);base64,[A-Za-z0-9+/=\s]+$/i

const FORBIDDEN_SVG_TAGS = new Set([
  'script',
  'iframe',
  'object',
  'embed',
  'applet',
  'base',
  'meta',
  'link',
  'handler',
  'listener',
  'set',
  'animate',
  'animatemotion',
  'animatetransform',
])

const URL_ATTRIBUTES = new Set([
  'href',
  'xlink:href',
  'src',
  'action',
  'formaction',
  'poster',
  'background',
])

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  mdash: '—',
  ndash: '–',
  hellip: '…',
  times: '×',
  divide: '÷',
  rarr: '→',
  larr: '←',
  copy: '©',
}

function utf8ByteLength(text: string): number {
  return new TextEncoder().encode(text).byteLength
}

export function createEmptyDrawioScene(): string {
  return EMPTY_DRAWIO_SCENE
}

export function resolveDrawioEmbedUrl(options?: { dark?: boolean }): string {
  const dark = Boolean(options?.dark)
  const rawBase = import.meta.env.BASE_URL || '/'
  const base = rawBase.endsWith('/') ? rawBase : `${rawBase}/`
  return `${base}drawio/index.html?embed=1&proto=json&offline=1&stealth=1&local=1&spin=1&ui=min&lang=zh&autosave=1&compressed=0&noSaveBtn=0&saveAndExit=0&noExitBtn=1&configure=1&dark=${dark ? '1' : '0'}`
}

export function isSafePngDataUrl(value: unknown): value is string {
  return typeof value === 'string' && SAFE_PNG_DATA_URL_PATTERN.test(value.trim())
}

export function isDrawioSceneJson(
  sceneJson: string | Record<string, unknown> | null | undefined,
): boolean {
  if (!sceneJson) return false
  if (typeof sceneJson === 'object') {
    return sceneJson.type === 'wao-drawio'
  }
  if (typeof sceneJson !== 'string') return false
  if (!sceneJson.includes('wao-drawio')) return false
  try {
    const parsed = JSON.parse(sceneJson) as { type?: unknown } | null
    return Boolean(parsed && typeof parsed === 'object' && parsed.type === 'wao-drawio')
  } catch {
    return false
  }
}

function safeBackgroundColor(value: unknown): string {
  return typeof value === 'string' && HEX_COLOR_PATTERN.test(value) ? value : '#ffffff'
}

export function parseDrawioEnvelope(
  sceneJson: string | Record<string, unknown> | null | undefined,
): DrawioEnvelope | null {
  if (!sceneJson) return null
  let raw: Record<string, unknown> | null = null
  if (typeof sceneJson === 'string') {
    if (!sceneJson.includes('wao-drawio')) return null
    try {
      raw = JSON.parse(sceneJson) as Record<string, unknown>
    } catch {
      return null
    }
  } else if (typeof sceneJson === 'object') {
    raw = sceneJson
  }
  if (!raw || raw.type !== 'wao-drawio') return null

  const xml = typeof raw.xml === 'string' && raw.xml.trim() ? raw.xml : EMPTY_DRAWIO_XML
  const previewSvg = typeof raw.previewSvg === 'string' ? raw.previewSvg : ''
  const previewPng = isSafePngDataUrl(raw.previewPng) ? raw.previewPng.trim() : ''
  const rawStats = (raw.stats && typeof raw.stats === 'object' ? raw.stats : {}) as Partial<DrawioStats>
  const stats: DrawioStats = {
    nodeCount: Number.isFinite(rawStats.nodeCount) ? Math.max(0, Number(rawStats.nodeCount)) : 0,
    edgeCount: Number.isFinite(rawStats.edgeCount) ? Math.max(0, Number(rawStats.edgeCount)) : 0,
    pageCount: Number.isFinite(rawStats.pageCount) ? Math.max(1, Number(rawStats.pageCount)) : 1,
  }
  const extractedText = Array.isArray(raw.extractedText)
    ? raw.extractedText.filter((item): item is string => typeof item === 'string' && item.length > 0)
    : []
  const rawAppState = (raw.appState && typeof raw.appState === 'object'
    ? raw.appState
    : {}) as { viewBackgroundColor?: unknown }

  return {
    type: 'wao-drawio',
    version: 1,
    xml,
    previewSvg,
    previewPng,
    stats,
    extractedText,
    appState: {
      viewBackgroundColor: safeBackgroundColor(rawAppState.viewBackgroundColor),
    },
    elements: [],
    files: {},
  }
}

export interface BuildDrawioEnvelopeInput {
  xml: string
  previewSvg?: string
  previewPng?: string
  stats?: Partial<DrawioStats>
  extractedText?: string[]
  viewBackgroundColor?: string
  appState?: { viewBackgroundColor?: string }
}

export function buildDrawioEnvelope(input: BuildDrawioEnvelopeInput): string {
  const xml = input.xml?.trim() ? input.xml : EMPTY_DRAWIO_XML
  const computed =
    input.stats && input.extractedText ? null : extractDrawioMetadataSync(xml)
  const stats: DrawioStats = {
    nodeCount: input.stats?.nodeCount ?? computed?.nodeCount ?? 0,
    edgeCount: input.stats?.edgeCount ?? computed?.edgeCount ?? 0,
    pageCount: Math.max(1, input.stats?.pageCount ?? computed?.pageCount ?? 1),
  }
  const extractedText = input.extractedText ?? computed?.extractedText ?? []
  const previewSvg = input.previewSvg ? sanitizeDrawioPreviewSvg(input.previewSvg) : ''
  const previewPng = isSafePngDataUrl(input.previewPng) ? input.previewPng.trim() : ''
  const viewBackgroundColor = safeBackgroundColor(
    input.viewBackgroundColor ?? input.appState?.viewBackgroundColor,
  )

  const envelope: DrawioEnvelope = {
    type: 'wao-drawio',
    version: 1,
    xml,
    previewSvg,
    previewPng,
    stats,
    extractedText,
    appState: { viewBackgroundColor },
    elements: [],
    files: {},
  }
  return JSON.stringify(envelope)
}

const VOLATILE_MXFILE_ATTRS = new Set([
  'modified',
  'etag',
  'agent',
  'useragent',
  'version',
  'host',
  'editor',
  'type',
])

/** 规范化 <mxfile> 顶层易变属性（modified/etag/agent/version/host 等）与属性顺序，仅保留真实图形语义。 */
export function canonicalizeDrawioXml(xml: string): string {
  if (typeof xml !== 'string') return ''
  const trimmed = xml.trim()
  if (!trimmed) return ''
  const openMatch = /^<mxfile(\s[^>]*?)?(\/?)>/i.exec(trimmed)
  if (!openMatch) return trimmed
  const rawAttrs = openMatch[1] ?? ''
  const selfClosing = openMatch[2] ?? ''
  const attrs: Array<[string, string]> = []
  const attrRe = /([A-Za-z_:][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g
  let m: RegExpExecArray | null
  while ((m = attrRe.exec(rawAttrs)) !== null) {
    const name = m[1]!
    if (VOLATILE_MXFILE_ATTRS.has(name.toLowerCase())) continue
    const value = m[2] ?? m[3] ?? ''
    attrs.push([name, value])
  }
  attrs.sort((a, b) => a[0].toLowerCase().localeCompare(b[0].toLowerCase()) || a[0].localeCompare(b[0]))
  const serializedAttrs = attrs.map(([k, v]) => ` ${k}="${v}"`).join('')
  return `<mxfile${serializedAttrs}${selfClosing}>${trimmed.slice(openMatch[0].length)}`
}

export function sameDrawioXml(left: string, right: string): boolean {
  if (left === right) return true
  return canonicalizeDrawioXml(left) === canonicalizeDrawioXml(right)
}

export function sameDrawioScene(left: string, right: string): boolean {
  if (left === right) return true
  const a = parseDrawioEnvelope(left)
  const b = parseDrawioEnvelope(right)
  if (!a || !b) return false
  return (
    sameDrawioXml(a.xml, b.xml) &&
    a.previewSvg === b.previewSvg &&
    a.previewPng === b.previewPng &&
    a.appState.viewBackgroundColor === b.appState.viewBackgroundColor
  )
}

function stripMarkdownFences(raw: string): string {
  const trimmed = raw.replace(/^\uFEFF/, '').trim()
  const fenceRegex = /```(?:xml|drawio|svg|mxfile|html)?[ \t]*\r?\n?([\s\S]*?)```/gi
  const matches = Array.from(trimmed.matchAll(fenceRegex))
  if (matches.length > 0) {
    const preferred = matches.find((m) =>
      /<(?:mxfile|mxGraphModel|diagram|svg)\b/i.test(m[1] ?? ''),
    )
    return (preferred?.[1] ?? matches[0]?.[1] ?? trimmed).trim()
  }
  return trimmed
}

function parseXmlDocument(xml: string, mimeType: DOMParserSupportedType = 'application/xml'): Document | null {
  if (typeof DOMParser === 'undefined') return null
  const parser = new DOMParser()
  const doc = parser.parseFromString(xml, mimeType)
  if (
    !doc ||
    !doc.documentElement ||
    doc.documentElement.nodeName.toLowerCase() === 'parsererror' ||
    doc.getElementsByTagName('parsererror').length > 0
  ) {
    return null
  }
  return doc
}

export function normalizeDrawioXml(raw: string): NormalizeDrawioXmlResult {
  if (typeof raw !== 'string' || !raw.trim()) {
    return { ok: false, error: '请输入或选择 Draw.io XML 内容' }
  }
  if (utf8ByteLength(raw) > MAX_DRAWIO_XML_BYTES) {
    return { ok: false, error: '文件体积超过 10 MB 限制，请精简后再导入' }
  }

  const stripped = stripMarkdownFences(raw)
  if (!stripped) {
    return { ok: false, error: '请输入或选择 Draw.io XML 内容' }
  }
  if (XXE_PATTERN.test(stripped)) {
    return { ok: false, error: '检测到不安全的 XML 声明（DOCTYPE/ENTITY），已拒绝导入' }
  }

  // 支持 .drawio.svg：从根 <svg content="..."> 属性提取 Draw.io XML
  const withoutXmlDecl = stripped.replace(/^<\?xml[\s\S]*?\?>\s*/i, '').trim()
  if (/^<svg\b/i.test(withoutXmlDecl)) {
    const svgDoc = parseXmlDocument(stripped, 'image/svg+xml')
    if (!svgDoc || svgDoc.documentElement.localName.toLowerCase() !== 'svg') {
      return { ok: false, error: 'SVG 文件解析失败，请确认文件完整有效' }
    }
    const embedded = svgDoc.documentElement.getAttribute('content')
    if (!embedded || !embedded.trim()) {
      return { ok: false, error: '该 SVG 文件不包含 Draw.io 源文件数据（缺少 content 属性）' }
    }
    return normalizeDrawioXml(embedded)
  }

  let candidate = withoutXmlDecl
  if (/^<mxGraphModel\b/i.test(candidate)) {
    candidate = `<mxfile host="wao" compressed="false"><diagram id="page-1" name="Page-1">${candidate}</diagram></mxfile>`
  } else if (/^<diagram\b/i.test(candidate)) {
    candidate = `<mxfile host="wao" compressed="false">${candidate}</mxfile>`
  }

  if (XXE_PATTERN.test(candidate)) {
    return { ok: false, error: '检测到不安全的 XML 声明（DOCTYPE/ENTITY），已拒绝导入' }
  }
  if (utf8ByteLength(candidate) > MAX_DRAWIO_XML_BYTES) {
    return { ok: false, error: '整理后的 XML 体积超过 10 MB 限制，请精简后再导入' }
  }

  const doc = parseXmlDocument(candidate, 'application/xml')
  if (!doc) {
    return { ok: false, error: 'XML 格式解析失败，请检查标签是否闭合或存在非法字符' }
  }
  if (doc.documentElement.localName.toLowerCase() !== 'mxfile') {
    return { ok: false, error: '内容不是有效的 Draw.io 格式（需要 <mxfile> 或 <mxGraphModel>）' }
  }
  const diagrams = doc.getElementsByTagName('diagram')
  if (diagrams.length === 0) {
    return { ok: false, error: 'Draw.io 文件中未找到画布页面（<diagram>）' }
  }

  return { ok: true, xml: candidate }
}

function decodeHtmlEntities(input: string): string {
  return input.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, entity: string) => {
    const lower = entity.toLowerCase()
    if (lower.startsWith('#x')) {
      const code = Number.parseInt(lower.slice(2), 16)
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match
    }
    if (lower.startsWith('#')) {
      const code = Number.parseInt(lower.slice(1), 10)
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match
    }
    return NAMED_ENTITIES[lower] ?? match
  })
}

function cleanDrawioLabel(raw: string): string {
  if (!raw) return ''
  const withBreaks = raw.replace(/<(?:br\s*\/?|\/(?:div|p|li|tr|h[1-6]))>/gi, ' ')
  const stripped = withBreaks.replace(/<[^>]+>/g, '')
  const decoded = decodeHtmlEntities(stripped)
  return decoded.replace(/\s+/g, ' ').trim()
}

function extractKeywordsFromText(extractedText: string[]): string[] {
  const keywords: string[] = []
  for (const text of extractedText) {
    if (text.length >= 2 && text.length <= 26) {
      keywords.push(text)
      if (keywords.length >= 4) break
    }
  }
  return keywords
}

function collectModelMetadata(
  model: Element,
  state: {
    nodeCount: number
    edgeCount: number
    extractedText: string[]
    seen: Set<string>
    textBytes: number
  },
): void {
  const walker = (node: Element) => {
    const tag = node.localName || node.tagName
    if (tag === 'mxCell') {
      if (node.getAttribute('vertex') === '1') state.nodeCount++
      if (node.getAttribute('edge') === '1') state.edgeCount++
      const id = node.getAttribute('id')
      if (id !== '0' && id !== '1') {
        const value = node.getAttribute('value')
        if (value) pushExtractedText(cleanDrawioLabel(value), state)
      }
    } else if (tag === 'object' || tag === 'UserObject') {
      const label = node.getAttribute('label')
      if (label) pushExtractedText(cleanDrawioLabel(label), state)
    }
    for (let i = 0; i < node.children.length; i++) {
      const child = node.children[i]
      if (child) walker(child)
    }
  }
  walker(model)
}

function pushExtractedText(
  text: string,
  state: { extractedText: string[]; seen: Set<string>; textBytes: number },
): void {
  if (!text || state.seen.has(text)) return
  if (state.extractedText.length >= MAX_DRAWIO_TEXT_ITEMS) return
  const bytes = utf8ByteLength(text)
  if (state.textBytes + bytes > MAX_DRAWIO_TEXT_BYTES) return
  state.seen.add(text)
  state.extractedText.push(text)
  state.textBytes += bytes
}

async function inflateDrawioDiagramText(encoded: string): Promise<string | null> {
  const cleaned = encoded.trim()
  if (!cleaned || cleaned.startsWith('<')) return null
  if (typeof DecompressionStream === 'undefined' || typeof atob === 'undefined') return null
  try {
    const binary = atob(cleaned)
    const bytes = new Uint8Array(binary.length)
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i)
    }
    const stream = new ReadableStream<BufferSource>({
      start(controller) {
        controller.enqueue(bytes)
        controller.close()
      },
    }).pipeThrough(new DecompressionStream('deflate-raw'))

    const reader = stream.getReader()
    const chunks: Uint8Array[] = []
    let total = 0
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      if (value) {
        total += value.byteLength
        if (total > MAX_DRAWIO_XML_BYTES) {
          await reader.cancel()
          return null
        }
        chunks.push(value)
      }
    }
    const merged = new Uint8Array(total)
    let offset = 0
    for (const chunk of chunks) {
      merged.set(chunk, offset)
      offset += chunk.byteLength
    }
    const raw = new TextDecoder().decode(merged)
    try {
      return decodeURIComponent(raw)
    } catch {
      return raw
    }
  } catch {
    return null
  }
}

export function extractDrawioMetadataSync(xml: string): DrawioMetadata {
  const state = {
    nodeCount: 0,
    edgeCount: 0,
    extractedText: [] as string[],
    seen: new Set<string>(),
    textBytes: 0,
  }
  if (!xml || XXE_PATTERN.test(xml)) {
    return { nodeCount: 0, edgeCount: 0, pageCount: 1, extractedText: [], keywords: [] }
  }
  const doc = parseXmlDocument(xml, 'application/xml')
  if (!doc) {
    return { nodeCount: 0, edgeCount: 0, pageCount: 1, extractedText: [], keywords: [] }
  }
  const diagrams = Array.from(doc.getElementsByTagName('diagram'))
  if (diagrams.length === 0) {
    const directModel = doc.getElementsByTagName('mxGraphModel')[0]
    if (directModel) collectModelMetadata(directModel, state)
    return {
      nodeCount: state.nodeCount,
      edgeCount: state.edgeCount,
      pageCount: 1,
      extractedText: state.extractedText,
      keywords: extractKeywordsFromText(state.extractedText),
    }
  }
  for (const diagram of diagrams) {
    const model = diagram.getElementsByTagName('mxGraphModel')[0]
    if (model) collectModelMetadata(model, state)
  }
  return {
    nodeCount: state.nodeCount,
    edgeCount: state.edgeCount,
    pageCount: diagrams.length,
    extractedText: state.extractedText,
    keywords: extractKeywordsFromText(state.extractedText),
  }
}

export async function extractDrawioMetadata(xml: string): Promise<DrawioMetadata> {
  const state = {
    nodeCount: 0,
    edgeCount: 0,
    extractedText: [] as string[],
    seen: new Set<string>(),
    textBytes: 0,
  }
  if (!xml || XXE_PATTERN.test(xml)) {
    return { nodeCount: 0, edgeCount: 0, pageCount: 1, extractedText: [], keywords: [] }
  }
  const doc = parseXmlDocument(xml, 'application/xml')
  if (!doc) {
    return { nodeCount: 0, edgeCount: 0, pageCount: 1, extractedText: [], keywords: [] }
  }
  const diagrams = Array.from(doc.getElementsByTagName('diagram'))
  if (diagrams.length === 0) {
    const directModel = doc.getElementsByTagName('mxGraphModel')[0]
    if (directModel) collectModelMetadata(directModel, state)
    return {
      nodeCount: state.nodeCount,
      edgeCount: state.edgeCount,
      pageCount: 1,
      extractedText: state.extractedText,
      keywords: extractKeywordsFromText(state.extractedText),
    }
  }
  for (const diagram of diagrams) {
    const inlineModel = diagram.getElementsByTagName('mxGraphModel')[0]
    if (inlineModel) {
      collectModelMetadata(inlineModel, state)
      continue
    }
    const text = diagram.textContent?.trim()
    if (!text) continue
    const inflated = await inflateDrawioDiagramText(text)
    if (!inflated || XXE_PATTERN.test(inflated)) continue
    const modelDoc = parseXmlDocument(inflated, 'application/xml')
    const inflatedModel =
      modelDoc?.documentElement.localName === 'mxGraphModel'
        ? modelDoc.documentElement
        : modelDoc?.getElementsByTagName('mxGraphModel')[0]
    if (inflatedModel) collectModelMetadata(inflatedModel, state)
  }
  return {
    nodeCount: state.nodeCount,
    edgeCount: state.edgeCount,
    pageCount: diagrams.length,
    extractedText: state.extractedText,
    keywords: extractKeywordsFromText(state.extractedText),
  }
}

function isSafeSvgUrl(value: string): boolean {
  const normalized = value.replace(/[\u0000-\u0020]+/g, '').trim()
  if (!normalized) return false
  if (normalized.startsWith('#')) return true
  return SAFE_RASTER_DATA_URL_PATTERN.test(normalized)
}

function sanitizeCssText(css: string): string {
  return css
    .replace(/@import[^;]*;?/gi, '')
    .replace(/expression\s*\([^)]*\)/gi, '')
    .replace(/-moz-binding\s*:[^;]+;?/gi, '')
    .replace(/javascript\s*:/gi, '')
    .replace(/url\s*\(\s*(['"]?)([^)'"]+)\1\s*\)/gi, (match, _quote: string, target: string) => {
      return isSafeSvgUrl(target) ? match : 'none'
    })
}

function sanitizeSvgTree(root: Element): void {
  const elements = [root, ...Array.from(root.getElementsByTagName('*'))]
  for (const el of elements) {
    if (!el.parentNode && el !== root) continue
    const tag = (el.localName || el.tagName).toLowerCase()
    if (FORBIDDEN_SVG_TAGS.has(tag)) {
      el.remove()
      continue
    }
    if (tag === 'style' && el.textContent) {
      el.textContent = sanitizeCssText(el.textContent)
    }
    const attrs = Array.from(el.attributes)
    for (const attr of attrs) {
      const name = attr.name.toLowerCase()
      const localName = (attr.localName || attr.name).toLowerCase()
      if (name.startsWith('on') || localName.startsWith('on')) {
        el.removeAttribute(attr.name)
        continue
      }
      if (URL_ATTRIBUTES.has(name) || URL_ATTRIBUTES.has(localName)) {
        if (!isSafeSvgUrl(attr.value)) {
          el.removeAttribute(attr.name)
        }
        continue
      }
      if (name === 'style') {
        el.setAttribute('style', sanitizeCssText(attr.value))
        continue
      }
      if (/javascript\s*:/i.test(attr.value.replace(/[\u0000-\u0020]+/g, ''))) {
        el.removeAttribute(attr.name)
      }
    }
  }
}

function sanitizeSvgCore(svg: string, enforceSizeLimit: boolean): string {
  if (typeof svg !== 'string' || !svg.trim()) return ''
  let source = svg.trim()
  if (/^data:image\/svg\+xml/i.test(source)) {
    source = decodeSvgDataUri(source)
  }
  if (!source || !source.includes('<svg') || XXE_PATTERN.test(source)) return ''
  const doc = parseXmlDocument(source, 'image/svg+xml')
  if (!doc || doc.documentElement.localName.toLowerCase() !== 'svg') return ''
  sanitizeSvgTree(doc.documentElement)
  if (!doc.documentElement.getAttribute('xmlns')) {
    doc.documentElement.setAttribute('xmlns', 'http://www.w3.org/2000/svg')
  }
  const serialized = new XMLSerializer().serializeToString(doc.documentElement)
  if (enforceSizeLimit && utf8ByteLength(serialized) > MAX_DRAWIO_PREVIEW_SVG_BYTES) {
    return ''
  }
  return serialized
}

export function decodeSvgDataUri(dataUri: string): string {
  const comma = dataUri.indexOf(',')
  if (comma < 0) return ''
  const meta = dataUri.slice(0, comma).toLowerCase()
  const payload = dataUri.slice(comma + 1)
  if (meta.includes(';base64')) {
    try {
      const binary = atob(payload)
      const bytes = new Uint8Array(binary.length)
      for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
      return new TextDecoder().decode(bytes)
    } catch {
      return ''
    }
  }
  try {
    return decodeURIComponent(payload)
  } catch {
    return payload
  }
}

export function sanitizeDrawioPreviewSvg(svg: string): string {
  return sanitizeSvgCore(svg, true)
}

export function svgToSafeDataUri(svg: string): string {
  const clean = sanitizeDrawioPreviewSvg(svg)
  if (!clean) return ''
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(clean)}`
}

function parseSvgDimensions(svg: string): { width: number; height: number } {
  const doc = parseXmlDocument(svg, 'image/svg+xml')
  const el = doc?.documentElement
  if (!el) return { width: 960, height: 600 }
  const parseLen = (val: string | null) => {
    if (!val) return 0
    const n = Number.parseFloat(val)
    return Number.isFinite(n) && n > 0 ? n : 0
  }
  let width = parseLen(el.getAttribute('width'))
  let height = parseLen(el.getAttribute('height'))
  if (!width || !height) {
    const vb = (el.getAttribute('viewBox') || '').trim().split(/[\s,]+/).map(Number)
    if (vb.length === 4 && vb[2]! > 0 && vb[3]! > 0) {
      width = width || vb[2]!
      height = height || vb[3]!
    }
  }
  return { width: width || 960, height: height || 600 }
}

export async function rasterizeSvgToPngBlob(
  svg: string,
  options?: { maxDimension?: number; background?: string },
): Promise<Blob> {
  const clean = sanitizeSvgCore(svg, false)
  if (!clean) throw new Error('无效的 SVG 预览内容')
  const maxDimension = Math.max(64, options?.maxDimension ?? 1600)
  const dataUri = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(clean)}`
  const fallbackSize = parseSvgDimensions(clean)

  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const image = new Image()
    const timer = window.setTimeout(() => reject(new Error('SVG 渲染超时')), 5000)
    image.onload = () => {
      window.clearTimeout(timer)
      resolve(image)
    }
    image.onerror = () => {
      window.clearTimeout(timer)
      reject(new Error('SVG 预览图加载失败'))
    }
    image.src = dataUri
  })

  const rawW = img.naturalWidth || fallbackSize.width
  const rawH = img.naturalHeight || fallbackSize.height
  const scale = Math.min(1, maxDimension / Math.max(rawW, rawH))
  const width = Math.max(1, Math.round(rawW * scale))
  const height = Math.max(1, Math.round(rawH * scale))

  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('浏览器不支持 Canvas 2D 渲染')
  if (options?.background) {
    ctx.fillStyle = safeBackgroundColor(options.background)
    ctx.fillRect(0, 0, width, height)
  }
  ctx.drawImage(img, 0, 0, width, height)

  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'))
  if (!blob) throw new Error('PNG 导出失败')
  return blob
}

export async function rasterizeSvgToPngDataUrl(
  svg: string,
  options?: { maxDimension?: number; background?: string },
): Promise<string> {
  const blob = await rasterizeSvgToPngBlob(svg, options)
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : ''
      if (isSafePngDataUrl(result)) resolve(result)
      else reject(new Error('PNG Data URL 生成失败'))
    }
    reader.onerror = () => reject(reader.error ?? new Error('PNG 读取失败'))
    reader.readAsDataURL(blob)
  })
}

export function dataUrlToBlob(dataUrl: string): Blob {
  const comma = dataUrl.indexOf(',')
  if (comma < 0) throw new Error('无效的 Data URL')
  const header = dataUrl.slice(0, comma)
  const payload = dataUrl.slice(comma + 1)
  const mimeMatch = /^data:([^;,]+)/i.exec(header)
  const mime = mimeMatch?.[1] || 'application/octet-stream'
  if (header.toLowerCase().includes(';base64')) {
    const binary = atob(payload)
    const bytes = new Uint8Array(binary.length)
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
    return new Blob([bytes], { type: mime })
  }
  return new Blob([decodeURIComponent(payload)], { type: mime })
}
