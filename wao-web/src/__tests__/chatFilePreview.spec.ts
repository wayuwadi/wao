import { describe, expect, it } from 'vitest'
import { strToU8, zipSync } from 'fflate'
import { chatFileKind, loadChatDocumentPreview } from '@/utils/chatFilePreview'
import { renderChatFileMarkdown } from '@/utils/markdown'

function office(parts: Record<string, string>) {
  const bytes = zipSync(Object.fromEntries(Object.entries(parts).map(([path, contents]) => [path, strToU8(contents)])))
  return new Blob([new Uint8Array(bytes)])
}

describe('聊天附件预览', () => {
  it('从历史附件的八位字节类型识别 Markdown，并移除会自动联网的内容', async () => {
    expect(chatFileKind('对账.MD', 'application/octet-stream')).toBe('markdown')
    const file = new Blob(['# 对账\n\n| 文件 |\n| --- |\n| 结果 |\n\n![跟踪](https://example.test/pixel)\n[x](https://example.test)'])
    const preview = await loadChatDocumentPreview(file, 'markdown')
    expect(preview.kind).toBe('markdown')
    const html = renderChatFileMarkdown(preview.kind !== 'pdf' ? preview.text : '')
    expect(html).toContain('<h1>对账</h1>')
    expect(html).toContain('<table>')
    expect(html).not.toContain('example.test')
  })

  it('有界读取 Office 正文，保持 XLSX 的共享字符串及值', async () => {
    const xlsx = office({
      'xl/sharedStrings.xml': '<sst><si><t>收入</t></si></sst>',
      'xl/worksheets/sheet1.xml': '<worksheet><sheetData><row><c t="s"><v>0</v></c><c><v>42</v></c></row></sheetData></worksheet>',
    })
    const preview = await loadChatDocumentPreview(xlsx, 'xlsx')
    expect(preview).toMatchObject({ text: expect.stringContaining('收入\t42'), truncated: false })
    const docx = office({ 'word/document.xml': '<document><p><r><t>合同条款</t></r></p></document>' })
    expect(await loadChatDocumentPreview(docx, 'docx')).toMatchObject({ text: '合同条款' })
    const pptx = office({ 'ppt/slides/slide2.xml': '<sld><p><t>次页内容</t></p></sld>' })
    expect(await loadChatDocumentPreview(pptx, 'pptx')).toMatchObject({ text: expect.stringContaining('次页内容') })
  })

  it('单文件 HTML 保留 2 MB 后的内容，按附件上限拒绝超大文件', async () => {
    expect(chatFileKind('页面.HTM', 'application/octet-stream')).toBe('html')
    expect(chatFileKind('页面', 'text/html; charset=utf-8')).toBe('html')
    const source = '<body>' + 'a'.repeat(2 * 1024 * 1024) + '<p>最后一页</p></body>'
    expect(await loadChatDocumentPreview(new Blob([source]), 'html')).toEqual({ kind: 'html', text: source })
    await expect(loadChatDocumentPreview(new Blob([new Uint8Array(20 * 1024 * 1024 + 1)]), 'html')).rejects.toThrow('20 MB')
  })

  it('大文档只显示预览范围，损坏和不支持的文件仍走原件下载入口', async () => {
    const file = new Blob(['a'.repeat(2 * 1024 * 1024 + 10)])
    const preview = await loadChatDocumentPreview(file, 'text')
    expect(preview).toMatchObject({ truncated: true, text: 'a'.repeat(2 * 1024 * 1024) })
    await expect(loadChatDocumentPreview(new Blob(['坏文档']), 'docx')).rejects.toThrow('请下载原文件')
    expect(chatFileKind('数据.7z', 'application/octet-stream')).toBe('other')
  })
})
