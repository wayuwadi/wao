import { describe, expect, it } from 'vitest'
import type { Message } from '@/api/conversations'
import { buildMessageSegments } from '@/utils/chatMessageSegments'
import { buildChatNotePayload } from '@/utils/chatNotePayload'

const makeMessage = (patch: Partial<Message> = {}): Message => ({
  seq: 1,
  author: '娃哥',
  senderId: 'wg',
  createdAt: '2026-12-20T09:00:00',
  revision: 0,
  recalled: false,
  body: '',
  replySeq: null,
  quote: null,
  fileName: null,
  mediaType: null,
  ...patch,
})

describe('buildChatNotePayload', () => {
  it('单条纯文字直接输出原文并截取首行作为标题', () => {
    const m = makeMessage({
      seq: 3055,
      body: '第一行结论总结非常长非常长非常长非常长非常长非常长非常长非常长非常长非常长\n第二行详细补充',
    })
    const payload = buildChatNotePayload({
      roomId: 'room1',
      roomTitle: '娃弟',
      messages: [m],
      attachmentsFor: () => [],
    })
    expect(payload.markdown).toBe(m.body)
    expect(payload.markdown).not.toContain('[3055] 娃哥')
    expect(Array.from(payload.title)).toHaveLength(31)
    expect(payload.title.endsWith('…')).toBe(true)
  })

  it('标题截断不会拆分 emoji 代理对', () => {
    const raw = '🚀'.repeat(35)
    const payload = buildChatNotePayload({
      roomId: 'room1',
      roomTitle: '娃弟',
      messages: [makeMessage({ body: raw })],
      attachmentsFor: () => [],
    })
    expect(payload.title).toBe(`${'🚀'.repeat(30)}…`)
  })

  it('富文本图文消息按段落顺序保留文字、表情和内联图片', () => {
    const m = makeMessage({
      seq: 12,
      body: '前文 后文',
      richBody:
        '<p>前文<span data-chat-emoji="THUMBSUP" aria-label="赞">[赞]</span></p>' +
        '<p><span data-chat-attachment="0"></span></p>' +
        '<p>后文</p>',
      fileName: 'shot.png',
      mediaType: 'image/png',
    })
    const attachments = [
      { idx: 0, fileName: 'shot.png', mediaType: 'image/png' },
      { idx: 1, fileName: 'extra.pdf', mediaType: 'application/pdf' },
    ]
    const segments = buildMessageSegments({
      body: m.body,
      richBody: m.richBody,
      attachments: attachments.map((att) => ({
        ...att,
        source: `/api/conversations/room1/files/${m.seq}/${att.idx}`,
      })),
    })
    const payload = buildChatNotePayload({
      roomId: 'room1',
      roomTitle: '娃弟',
      messages: [m],
      attachmentsFor: () => attachments,
      segmentsFor: () => segments,
    })
    expect(payload.markdown).toBe(
      '前文👍\n\n![shot.png](/api/conversations/room1/files/12)\n\n后文\n\n[附件 · extra.pdf](/api/conversations/room1/files/12/1)',
    )
    expect(payload.title).toBe('前文 后文')
  })

  it('单条纯图和纯文件消息生成标准附件 Markdown 且转义方括号', () => {
    const imgPayload = buildChatNotePayload({
      roomId: 'room1',
      roomTitle: '娃弟',
      messages: [makeMessage({ seq: 8, body: '' })],
      attachmentsFor: () => [{ idx: 0, fileName: 'design[v2].png', mediaType: 'image/png' }],
    })
    expect(imgPayload.title).toBe('design[v2].png')
    expect(imgPayload.markdown).toBe('![design\\[v2\\].png](/api/conversations/room1/files/8)')

    const filePayload = buildChatNotePayload({
      roomId: 'room1',
      roomTitle: '娃弟',
      messages: [makeMessage({ seq: 9, body: '' })],
      attachmentsFor: () => [{ idx: 1, fileName: '报价单[最终版].pdf', mediaType: 'application/pdf' }],
    })
    expect(filePayload.title).toBe('报价单[最终版].pdf')
    expect(filePayload.markdown).toBe('[附件 · 报价单\\[最终版\\].pdf](/api/conversations/room1/files/9/1)')
  })

  it('多条消息过滤已撤回和无效 seq 并保留作者与序号前缀', () => {
    const m1 = makeMessage({ seq: 1, author: '娃哥', body: '讨论一' })
    const m2 = makeMessage({ seq: 2, author: '娃弟', body: '已撤回', recalled: true })
    const m3 = makeMessage({ seq: 0, author: '娃弟', body: '未落库' })
    const m4 = makeMessage({ seq: 3, author: '娃弟', body: '' })
    const payload = buildChatNotePayload({
      roomId: 'room1',
      roomTitle: '项目群',
      messages: [m1, m2, m3, m4],
      attachmentsFor: (m) =>
        m.seq === 3 ? [{ idx: 0, fileName: 'a.png', mediaType: 'image/png' }] : [],
    })
    expect(payload.title).toBe('项目群 · 讨论记录')
    expect(payload.markdown).toBe(
      '[1] 娃哥 · 讨论一\n\n[3] 娃弟 · ![a.png](/api/conversations/room1/files/3)',
    )
  })
})
