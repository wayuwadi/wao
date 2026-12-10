import { describe, expect, it } from 'vitest'
import {
  buildMessageSegments,
  draftAttachmentKeys,
  serializeRichAttachments,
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
})
