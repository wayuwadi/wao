import { describe, expect, it } from 'vitest'
import { blocksToText } from '@/utils/doc'
import { resolvedRichContent } from '@/utils/richDoc'

describe('WAO 私聊备份附件预览', () => {
  it('把历史纯文本图片附件转为 Markdown 图片，非图片转为链接', () => {
    const md = blocksToText([
      { p: '08:09:30  娃弟\n看看截图' },
      { p: '附件 · photo.jpg  /api/conversations/room1/files/1962/0' },
      { p: '附件 · image.png /api/conversations/room1/files/1970/0' },
      { p: '附件 · report.pdf  /api/conversations/room1/files/1971/0' },
    ])

    expect(md).toContain('![photo.jpg](/api/conversations/room1/files/1962/0)')
    expect(md).toContain('![image.png](/api/conversations/room1/files/1970/0)')
    expect(md).toContain('[附件 · report.pdf](/api/conversations/room1/files/1971/0)')
  })

  it('已保存为 rich content 的历史备份文档也会升级图片节点', () => {
    const content = resolvedRichContent({
      blocks: [],
      content: {
        version: 1,
        markdown: '附件 · screen.webp  /api/conversations/room1/files/99/0',
        document: {
          type: 'doc',
          content: [
            {
              type: 'paragraph',
              content: [{ type: 'text', text: '附件 · screen.webp  /api/conversations/room1/files/99/0' }],
            },
          ],
        },
      },
    })

    expect(content.markdown).toBe('![screen.webp](/api/conversations/room1/files/99/0)')
    expect(content.document?.content?.[0]).toEqual({
      type: 'image',
      attrs: { src: '/api/conversations/room1/files/99/0', alt: 'screen.webp' },
    })
  })
})
