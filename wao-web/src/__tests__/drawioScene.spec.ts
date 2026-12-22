import { deflateRawSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import {
  buildDrawioEnvelope,
  canonicalizeDrawioXml,
  createEmptyDrawioScene,
  EMPTY_DRAWIO_SCENE,
  EMPTY_DRAWIO_XML,
  extractDrawioMetadata,
  isDrawioSceneJson,
  normalizeDrawioXml,
  parseDrawioEnvelope,
  resolveDrawioEmbedUrl,
  sameDrawioScene,
  sameDrawioXml,
  sanitizeDrawioPreviewSvg,
  svgToSafeDataUri,
} from '@/utils/drawioScene'
import { sameDrawingContent } from '@/utils/drawingScene'
import { parseDrawingPreview } from '@/utils/drawingPreviewCache'

const SAMPLE_MODEL = `<mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/><mxCell id="2" value="订单网关&lt;br&gt;&lt;b&gt;入口&lt;/b&gt;" vertex="1" parent="1"><mxGeometry x="20" y="20" width="120" height="60" as="geometry"/></mxCell><UserObject label="风控&amp;nbsp;审核&lt;/div&gt;节点" id="3"><mxCell vertex="1" parent="1"><mxGeometry x="200" y="20" width="120" height="60" as="geometry"/></mxCell></UserObject><object label="订单网关 入口" id="4"><mxCell vertex="1" parent="1"><mxGeometry x="380" y="20" width="120" height="60" as="geometry"/></mxCell></object><mxCell id="5" value="异步回调" edge="1" source="2" target="3" parent="1"><mxGeometry relative="1" as="geometry"/></mxCell></root></mxGraphModel>`

describe('drawioScene 工具与安全管线', () => {
  it('空画板契约与同源嵌入地址严格一致且不含第三方域名', () => {
    expect(createEmptyDrawioScene()).toBe(EMPTY_DRAWIO_SCENE)
    const parsed = JSON.parse(EMPTY_DRAWIO_SCENE)
    expect(parsed).toEqual({
      type: 'wao-drawio',
      version: 1,
      xml: EMPTY_DRAWIO_XML,
      previewSvg: '',
      previewPng: '',
      stats: { nodeCount: 0, edgeCount: 0, pageCount: 1 },
      extractedText: [],
      appState: { viewBackgroundColor: '#ffffff' },
      elements: [],
      files: {},
    })

    const lightUrl = resolveDrawioEmbedUrl({ dark: false })
    const darkUrl = resolveDrawioEmbedUrl({ dark: true })
    expect(lightUrl).toContain('drawio/index.html?')
    expect(lightUrl).toContain('embed=1')
    expect(lightUrl).toContain('proto=json')
    expect(lightUrl).toContain('offline=1')
    expect(lightUrl).toContain('stealth=1')
    expect(lightUrl).toContain('local=1')
    expect(lightUrl).toContain('compressed=0')
    expect(lightUrl).toContain('configure=1')
    expect(lightUrl).toContain('dark=0')
    expect(darkUrl).toContain('dark=1')
    expect(lightUrl).not.toMatch(/https?:\/\/|diagrams\.net/i)
  })

  it('支持剥离 Markdown 围栏、包装裸 mxGraphModel 与还原 .drawio.svg', () => {
    const fenced = `以下是生成的架构图：\n\`\`\`xml\n${SAMPLE_MODEL}\n\`\`\`\n请查收。`
    const normalized = normalizeDrawioXml(fenced)
    expect(normalized.ok).toBe(true)
    if (normalized.ok) {
      expect(normalized.xml).toContain('<mxfile host="wao" compressed="false">')
      expect(normalized.xml).toContain('<diagram id="page-1" name="Page-1">')
      expect(normalized.xml).toContain('<mxGraphModel>')
    }

    const drawioFence = `\`\`\`drawio\n${EMPTY_DRAWIO_XML}\n\`\`\``
    expect(normalizeDrawioXml(drawioFence).ok).toBe(true)

    const escaped = EMPTY_DRAWIO_XML.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    const drawioSvg = `<svg xmlns="http://www.w3.org/2000/svg" content="${escaped}"><rect width="10" height="10"/></svg>`
    const fromSvg = normalizeDrawioXml(drawioSvg)
    expect(fromSvg.ok).toBe(true)
    if (fromSvg.ok) expect(fromSvg.xml).toContain('<mxfile')
  })

  it('拒绝 DOCTYPE / ENTITY 防 XXE，校验语法错误与 10MB 限制', () => {
    const xxe = '<!DOCTYPE foo [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><mxfile><diagram>&xxe;</diagram></mxfile>'
    const r1 = normalizeDrawioXml(xxe)
    expect(r1.ok).toBe(false)
    if (!r1.ok) expect(r1.error).toContain('不安全的 XML')

    const broken = '<mxfile><diagram><mxGraphModel></diagram></mxfile>'
    const r2 = normalizeDrawioXml(broken)
    expect(r2.ok).toBe(false)
    if (!r2.ok) expect(r2.error).toContain('解析失败')

    const tooLarge = `<mxfile><diagram>${'a'.repeat(10 * 1024 * 1024 + 10)}</diagram></mxfile>`
    const r3 = normalizeDrawioXml(tooLarge)
    expect(r3.ok).toBe(false)
    if (!r3.ok) expect(r3.error).toContain('10 MB')
  })

  it('解析未压缩与压缩 diagram 元数据，提取去重文本与关键词，损坏压缩安全回退', async () => {
    const xml = `<mxfile host="wao" compressed="false"><diagram id="p1" name="Page-1">${SAMPLE_MODEL}</diagram></mxfile>`
    const meta = await extractDrawioMetadata(xml)
    expect(meta.pageCount).toBe(1)
    expect(meta.nodeCount).toBe(3)
    expect(meta.edgeCount).toBe(1)
    expect(meta.extractedText).toEqual(['订单网关 入口', '风控 审核 节点', '异步回调'])
    expect(meta.keywords).toEqual(['订单网关 入口', '风控 审核 节点', '异步回调'])

    const encoded = deflateRawSync(Buffer.from(encodeURIComponent(SAMPLE_MODEL), 'utf-8')).toString('base64')
    const compressedXml = `<mxfile host="app.diagrams.net"><diagram id="c1" name="Compressed">${encoded}</diagram><diagram id="c2" name="Corrupt">!!!not-valid-base64!!!</diagram></mxfile>`
    const compressedMeta = await extractDrawioMetadata(compressedXml)
    expect(compressedMeta.pageCount).toBe(2)
    expect(compressedMeta.nodeCount).toBe(3)
    expect(compressedMeta.edgeCount).toBe(1)
    expect(compressedMeta.extractedText).toContain('风控 审核 节点')
  })

  it('SVG 净化移除脚本、事件属性、javascript: 与外部链接，同时保留 foreignObject 中文排版', () => {
    const dirtySvg = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" onload="alert(1)" width="240" height="120">
      <script>alert('xss')</script>
      <a href="javascript:alert(2)" xlink:href="https://evil.example/a"><rect width="100" height="40" onclick="steal()" /></a>
      <image href="http://evil.example/p.png" xlink:href="https://evil.example/p2.png" width="20" height="20" />
      <foreignObject x="10" y="10" width="180" height="60">
        <div xmlns="http://www.w3.org/1999/xhtml" style="font-family: PingFang SC; color: #1a1c23;" onmouseover="evil()">中文架构节点</div>
      </foreignObject>
    </svg>`
    const clean = sanitizeDrawioPreviewSvg(dirtySvg)
    expect(clean).not.toMatch(/<script/i)
    expect(clean).not.toMatch(/onload|onclick|onmouseover/i)
    expect(clean).not.toMatch(/javascript:/i)
    expect(clean).not.toMatch(/evil\.example/i)
    expect(clean).toContain('foreignObject')
    expect(clean).toContain('中文架构节点')

    const uri = svgToSafeDataUri(dirtySvg)
    expect(uri.startsWith('data:image/svg+xml;charset=utf-8,')).toBe(true)

    const oversizedSvg = `<svg xmlns="http://www.w3.org/2000/svg"><text>${'x'.repeat(2 * 1024 * 1024 + 100)}</text></svg>`
    expect(sanitizeDrawioPreviewSvg(oversizedSvg)).toBe('')
  })

  it('buildDrawioEnvelope、sameDrawioScene、sameDrawingContent 与 drawingPreviewCache 协同工作', () => {
    const xml = `<mxfile host="wao" compressed="false"><diagram id="p1" name="Page-1">${SAMPLE_MODEL}</diagram></mxfile>`
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="60"><rect width="100" height="60"/></svg>'
    const s1 = buildDrawioEnvelope({ xml, previewSvg: svg })
    const s2 = buildDrawioEnvelope({ xml, previewSvg: svg })
    const s3 = buildDrawioEnvelope({ xml, previewSvg: svg, viewBackgroundColor: '#191919' })

    expect(isDrawioSceneJson(s1)).toBe(true)
    expect(parseDrawioEnvelope(s1)?.stats).toEqual({ nodeCount: 3, edgeCount: 1, pageCount: 1 })
    expect(sameDrawioScene(s1, s2)).toBe(true)
    expect(sameDrawioScene(s1, s3)).toBe(false)
    expect(sameDrawingContent(s1, s2)).toBe(true)
    expect(sameDrawingContent(s1, s3)).toBe(false)

    const preview = parseDrawingPreview(s1, 4)
    expect(preview.engine).toBe('drawio')
    expect(preview.previewImageUrl?.startsWith('data:image/svg+xml;charset=utf-8,')).toBe(true)
    expect(preview.elementCount).toBe(4)
    expect(preview.searchableText).toContain('异步回调')
    expect(preview.keywords).toContain('订单网关 入口')
  })

  it('sameDrawioXml 与 sameDrawioScene 忽略 <mxfile> 易变属性与属性顺序，仅比对真实图形内容', () => {
    const baseXml = `<mxfile host="wao" compressed="false"><diagram id="p1" name="Page-1">${SAMPLE_MODEL}</diagram></mxfile>`
    const mutatedAttrsXml = `<mxfile version="33.0.7" agent="Mozilla/5.0 (Macintosh)" modified="2026-12-22T06:40:12.345Z" etag="abc-999" host="tauri.localhost" type="embed" compressed="false"><diagram id="p1" name="Page-1">${SAMPLE_MODEL}</diagram></mxfile>`
    const changedNodeXml = mutatedAttrsXml.replace('订单网关', '支付网关')

    expect(canonicalizeDrawioXml(baseXml)).toBe(canonicalizeDrawioXml(mutatedAttrsXml))
    expect(sameDrawioXml(baseXml, mutatedAttrsXml)).toBe(true)
    expect(sameDrawioXml(baseXml, changedNodeXml)).toBe(false)

    const envA = buildDrawioEnvelope({ xml: baseXml })
    const envB = buildDrawioEnvelope({ xml: mutatedAttrsXml })
    const envC = buildDrawioEnvelope({ xml: changedNodeXml })
    expect(sameDrawioScene(envA, envB)).toBe(true)
    expect(sameDrawingContent(envA, envB)).toBe(true)
    expect(sameDrawioScene(envA, envC)).toBe(false)
    expect(sameDrawingContent(envA, envC)).toBe(false)
  })
})
