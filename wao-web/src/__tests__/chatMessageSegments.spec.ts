import { describe, expect, it } from 'vitest'
import {
  buildBubbleSegments,
  buildMessageSegments,
  buildPlainBodyWithImagePlaceholders,
  draftAttachmentKeys,
  hasOnlyInlineImages,
  prepareForwardPayload,
  serializeRichAttachments,
  stripImagePlaceholders,
} from '@/utils/chatMessageSegments'

describe('聊天图文混排消息段', () => {
  it('按编辑器出现顺序收集图片并生成稳定的附件索引', () => {
    const f1 = new File(['a'], 'first.png', { type: 'image/png' })
    const f2 = new File(['b'], 'second.png', { type: 'image/png' })
    const doc = new File(['c'], 'notes.txt', { type: 'text/plain' })
    const html =
      '<p>前段<span data-chat-attachment-key="k2"></span><span data-chat-attachment-key="missing"></span><span data-chat-attachment-key="k1"></span>后段</p>'
    const map = new Map([
      ['k1', f1],
      ['k2', f2],
    ])
    const serialized = serializeRichAttachments(html, map, [doc])
    expect(serialized.files).toEqual([f2, f1, doc])
    expect(serialized.html).toContain('data-chat-attachment="0"')
    expect(serialized.html).toContain('data-chat-attachment="1"')
    expect(serialized.html).not.toContain('data-chat-attachment-key')
    expect(serialized.html).not.toContain('missing')
  })

  it('支持按顶部缩略图顺序分配 idx 并确保非图片文件排在图片之后', () => {
    const f1 = new File(['1'], 'a.png', { type: 'image/png' })
    const f2 = new File(['2'], 'b.png', { type: 'image/png' })
    const pdf = new File(['p'], 'spec.pdf', { type: 'application/pdf' })
    const html =
      '<p>第一行 <span data-chat-attachment-key="k1"></span></p>' +
      '<p>第二行 <span data-chat-attachment-key="k2"></span></p>'
    const map = new Map([
      ['k1', f1],
      ['k2', f2],
    ])
    // 顶部缩略图拖拽重排为 [k2, k1]
    const serialized = serializeRichAttachments(html, map, [pdf], 0, ['k2', 'k1'])
    expect(serialized.files).toEqual([f2, f1, pdf])
    expect(serialized.keyToIndex.get('k2')).toBe(0)
    expect(serialized.keyToIndex.get('k1')).toBe(1)
    expect(serialized.html).toContain('data-chat-attachment="1"')
    expect(serialized.html).toContain('aria-label="a.png"')
    expect(serialized.html).toContain('data-chat-attachment="0"')
    expect(serialized.html).toContain('aria-label="b.png"')
    expect(serialized.html.indexOf('data-chat-attachment="1"')).toBeLessThan(
      serialized.html.indexOf('data-chat-attachment="0"'),
    )
  })

  it('提取当前编辑器仍在使用的附件键并合并连续图片段', () => {
    const keys = draftAttachmentKeys(
      '<p>Hi <span data-chat-attachment-key="a"></span><span data-chat-attachment-key="b"></span></p>',
    )
    expect(Array.from(keys)).toEqual(['a', 'b'])

    const segments = buildMessageSegments({
      body: '前段后段',
      richBody:
        '<p>前段<span data-chat-attachment="0"></span><span data-chat-attachment="1"></span>后段</p>',
      attachments: [
        { idx: 0, fileName: 'a.png', mediaType: 'image/png', source: '/files/1' },
        { idx: 1, fileName: 'b.png', mediaType: 'image/png', source: '/files/1/1' },
        { idx: 2, fileName: 'spec.pdf', mediaType: 'application/octet-stream', source: '/files/1/2' },
      ],
    })
    expect(segments.map((s) => s.kind)).toEqual(['html', 'images', 'html', 'file'])
    expect(segments[0]).toEqual({ kind: 'html', html: '<p>前段</p>' })
    expect(segments[1]?.kind === 'images' ? segments[1].items.map((i) => i.idx) : []).toEqual([0, 1])
    expect(segments[2]).toEqual({ kind: 'html', html: '<p>后段</p>' })
    expect(segments[3]?.kind === 'file' ? segments[3].item.fileName : '').toBe('spec.pdf')
  })

  it('buildPlainBodyWithImagePlaceholders 图文混排保留 [图片 #N] 且纯图返回空串', () => {
    const mixed =
      '<p>1.这是第一张图<span data-chat-attachment="0"></span>重点看红框</p>' +
      '<p>2. 这是第二张图 <span data-chat-attachment="1"></span></p>'
    const numMap = new Map([
      [0, 1],
      [1, 2],
    ])
    expect(buildPlainBodyWithImagePlaceholders(mixed, numMap)).toBe(
      '1.这是第一张图 [图片 #1] 重点看红框\n2. 这是第二张图 [图片 #2]',
    )
    expect(stripImagePlaceholders('1.这是第一张图 [图片 #1] 重点看红框')).toBe('1.这是第一张图 重点看红框')

    const pureImages = '<p><span data-chat-attachment="0"></span><span data-chat-attachment="1"></span></p>'
    expect(hasOnlyInlineImages(pureImages)).toBe(true)
    expect(buildPlainBodyWithImagePlaceholders(pureImages, numMap)).toBe('')
  })

  it('方案 A buildBubbleSegments 按段落聚合不断句并生成带编号的紧凑图段，纯图保持经典形态', () => {
    const attachments = [
      { idx: 0, fileName: 'one.png', mediaType: 'image/png', source: '/files/1' },
      { idx: 1, fileName: 'two.png', mediaType: 'image/png', source: '/files/1/1' },
      { idx: 2, fileName: 'three.png', mediaType: 'image/png', source: '/files/1/2' },
    ]
    const mixedSegments = buildBubbleSegments({
      body: '1. 第一段 [图片 #1] 末尾补充\n2. 第二段 [图片 #2] [图片 #3]',
      richBody:
        '<p>1. 第一段 <span data-chat-attachment="0" aria-label="one.png"></span> 末尾补充</p>' +
        '<p>2. 第二段 <span data-chat-attachment="1" aria-label="two.png"></span> <span data-chat-attachment="2" aria-label="three.png"></span></p>',
      attachments,
    })
    expect(mixedSegments.map((s) => s.kind)).toEqual(['html', 'images', 'html', 'images'])
    expect(mixedSegments[0]).toMatchObject({ kind: 'html' })
    if (mixedSegments[0]?.kind === 'html') {
      expect(mixedSegments[0].html).toContain('1. 第一段')
      expect(mixedSegments[0].html).toContain('末尾补充')
      expect(mixedSegments[0].html).toContain('data-chat-attachment="0"')
      expect(mixedSegments[0].html).toContain('aria-label="1:one.png"')
    }
    if (mixedSegments[1]?.kind === 'images') {
      expect(mixedSegments[1].compact).toBe(true)
      expect(mixedSegments[1].items.map((i) => i.idx)).toEqual([0])
      expect(mixedSegments[1].numbers?.get(0)).toBe(1)
    }
    if (mixedSegments[3]?.kind === 'images') {
      expect(mixedSegments[3].compact).toBe(true)
      expect(mixedSegments[3].items.map((i) => i.idx)).toEqual([1, 2])
      expect(mixedSegments[3].numbers?.get(1)).toBe(2)
      expect(mixedSegments[3].numbers?.get(2)).toBe(3)
    }

    // 纯图消息不开启 compact 模式
    const pureSegments = buildBubbleSegments({
      body: '',
      richBody: null,
      attachments: attachments.slice(0, 2),
    })
    expect(pureSegments).toHaveLength(1)
    expect(pureSegments[0]?.kind).toBe('images')
    if (pureSegments[0]?.kind === 'images') {
      expect(pureSegments[0].compact).toBeUndefined()
      expect(pureSegments[0].items).toHaveLength(2)
    }
  })

  it('prepareForwardPayload 清理悬空 data-chat-attachment 节点并给出省略说明', () => {
    const result = prepareForwardPayload(
      {
        body: '看图 [图片 #1] 和 [图片 #2]',
        richBody:
          '<p>看图 <span data-chat-attachment="0" aria-label="a.png"></span> 和 <span data-chat-attachment="1" aria-label="b.png"></span></p>',
      },
      [0, 1],
    )
    expect(result.omittedImageCount).toBe(2)
    expect(result.richBody).not.toContain('data-chat-attachment')
    expect(result.richBody).toContain('[图片 #1 · 转发已省略]')
    expect(result.richBody).toContain('[图片 #2 · 转发已省略]')
    expect(result.body).toBe('看图 [图片 #1] 和 [图片 #2]')
  })
})
