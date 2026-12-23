import { describe, expect, it } from 'vitest'
import type { Message } from '@/api/conversations'
import { buildMessageSegments } from '@/utils/chatMessageSegments'
import {
  buildChatNotePayload,
  buildChatTodoPayload,
  chatAttachmentKey,
  collectChatImageRefs,
  isGenericImageFileName,
} from '@/utils/chatNotePayload'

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

describe('chatNotePayload', () => {
  it('识别通用自动生成图片文件名并保留有业务意义的文件名', () => {
    for (const generic of [
      'image.png',
      'IMAGE (2).PNG',
      'photo.jpg',
      'photo-1.jpeg',
      'IMG_1234.JPG',
      'Screenshot 2026-12-20 at 18.37.png',
      'screen_shot_123.png',
      '截屏2026-12-20.png',
      '微信图片_20261220183700.jpg',
      'WAO截图-20261220.png',
      'clipboard.webp',
      'pasted image.png',
    ]) {
      expect(isGenericImageFileName(generic), generic).toBe(true)
    }

    for (const meaningful of [
      'design[v2].png',
      '架构图.png',
      '报销发票.jpg',
      '首页改版.png',
      'photo_release_plan.png',
      'report.pdf',
    ]) {
      expect(isGenericImageFileName(meaningful), meaningful).toBe(false)
    }
  })

  it('收集去重后的有效图片附件引用', () => {
    const refs = collectChatImageRefs(
      [
        makeMessage({ seq: 1 }),
        makeMessage({ seq: 2, recalled: true }),
        makeMessage({ seq: 0 }),
        makeMessage({ seq: 3 }),
      ],
      (m) =>
        m.seq === 1
          ? [
              { idx: 0, fileName: 'image.png', mediaType: 'image/png' },
              { idx: 0, fileName: 'image.png', mediaType: 'image/png' },
              { idx: 1, fileName: 'spec.pdf', mediaType: 'application/pdf' },
            ]
          : m.seq === 3
            ? [{ idx: 2, fileName: 'cover.webp', mediaType: 'application/octet-stream' }]
            : [{ idx: 0, fileName: 'ignored.png', mediaType: 'image/png' }],
    )
    expect(refs).toEqual([
      { seq: 1, idx: 0 },
      { seq: 3, idx: 2 },
    ])
  })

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

  it('富文本图文消息按段落顺序保留文字、表情、物化图片与非图附件', () => {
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
    const imageUrls = new Map([[chatAttachmentKey(12, 0), '/api/images/img12/raw']])
    const payload = buildChatNotePayload({
      roomId: 'room1',
      roomTitle: '娃弟',
      messages: [m],
      attachmentsFor: () => attachments,
      segmentsFor: () => segments,
      imageUrls,
    })
    expect(payload.markdown).toBe(
      '前文👍\n\n![shot.png](/api/images/img12/raw)\n\n后文\n\n[附件 · extra.pdf](/api/conversations/room1/files/12/1)',
    )
    expect(payload.title).toBe('前文 后文')
  })

  it('单条纯图和纯文件消息生成标准附件 Markdown 且通用名不污染小记标题', () => {
    const genericImg = buildChatNotePayload({
      roomId: 'room1',
      roomTitle: '娃弟',
      messages: [makeMessage({ seq: 7, body: '' })],
      attachmentsFor: () => [{ idx: 0, fileName: 'image.png', mediaType: 'image/png' }],
      imageUrls: new Map([[chatAttachmentKey(7, 0), '/api/images/img7/raw']]),
    })
    expect(genericImg.title).toBe('娃弟 · 图片小记')
    expect(genericImg.markdown).toBe('![image.png](/api/images/img7/raw)')

    const imgPayload = buildChatNotePayload({
      roomId: 'room1',
      roomTitle: '娃弟',
      messages: [makeMessage({ seq: 8, body: '' })],
      attachmentsFor: () => [{ idx: 0, fileName: 'design[v2].png', mediaType: 'image/png' }],
      imageUrls: new Map([[chatAttachmentKey(8, 0), '/api/images/img8/raw']]),
    })
    expect(imgPayload.title).toBe('design[v2].png')
    expect(imgPayload.markdown).toBe('![design\\[v2\\].png](/api/images/img8/raw)')

    const filePayload = buildChatNotePayload({
      roomId: 'room1',
      roomTitle: '娃弟',
      messages: [makeMessage({ seq: 9, body: '' })],
      attachmentsFor: () => [{ idx: 1, fileName: '报价单[最终版].pdf', mediaType: 'application/pdf' }],
    })
    expect(filePayload.title).toBe('报价单[最终版].pdf')
    expect(filePayload.markdown).toBe('[附件 · 报价单\\[最终版\\].pdf](/api/conversations/room1/files/9/1)')
  })

  it('多条消息过滤已撤回和无效 seq，纯图段落换行展示避免裸前缀拼接', () => {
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
      imageUrls: new Map([[chatAttachmentKey(3, 0), '/api/images/img3/raw']]),
    })
    expect(payload.title).toBe('项目群 · 讨论记录')
    expect(payload.markdown).toBe('[1] 娃哥 · 讨论一\n\n[3] 娃弟\n\n![a.png](/api/images/img3/raw)')
  })

  it('buildChatTodoPayload 支持单条图文、纯单图、纯多图与多选混排并保留非图附件', () => {
    const mixed = makeMessage({
      seq: 3658,
      body: '在聊天的时候，这一层我也是希望能够收起来的',
      createdAt: '2026-12-20T18:37:36.578979',
    })
    const mixedTodo = buildChatTodoPayload({
      roomId: 'room1',
      roomTitle: '娃弟',
      messages: [mixed],
      attachmentsFor: () => [{ idx: 0, fileName: 'image.png', mediaType: 'image/png' }],
      imageUrls: new Map([[chatAttachmentKey(3658, 0), '/api/images/img3658/raw']]),
    })
    expect(mixedTodo.title).toBe('在聊天的时候，这一层我也是希望能够收起来的')
    expect(mixedTodo.desc).toBe(
      '娃哥 · 2026-12-20T18:37:36.578979\n\n在聊天的时候，这一层我也是希望能够收起来的\n\n![image.png](/api/images/img3658/raw)',
    )

    const pureSingle = buildChatTodoPayload({
      roomId: 'room1',
      roomTitle: '娃弟',
      messages: [makeMessage({ seq: 10, body: '' })],
      attachmentsFor: () => [{ idx: 0, fileName: 'image.png', mediaType: 'image/png' }],
      imageUrls: new Map([[chatAttachmentKey(10, 0), '/api/images/img10/raw']]),
    })
    expect(pureSingle.title).toBe('娃弟 · 图片待办')
    expect(pureSingle.desc).toContain('![image.png](/api/images/img10/raw)')

    const pureMulti = buildChatTodoPayload({
      roomId: 'room1',
      roomTitle: '产品群',
      messages: [makeMessage({ seq: 11, body: '' })],
      attachmentsFor: () => [
        { idx: 0, fileName: 'image.png', mediaType: 'image/png' },
        { idx: 1, fileName: 'photo-2.jpg', mediaType: 'image/jpeg' },
      ],
      imageUrls: new Map([
        [chatAttachmentKey(11, 0), '/api/images/img11a/raw'],
        [chatAttachmentKey(11, 1), '/api/images/img11b/raw'],
      ]),
    })
    expect(pureMulti.title).toBe('产品群 · 图片待办（2 张）')
    expect(pureMulti.desc).toContain('![image.png](/api/images/img11a/raw)')
    expect(pureMulti.desc).toContain('![photo-2.jpg](/api/images/img11b/raw)')

    const multiMixed = buildChatTodoPayload({
      roomId: 'room1',
      roomTitle: '产品群',
      messages: [
        makeMessage({ seq: 20, body: '' }),
        makeMessage({ seq: 21, author: '娃弟', body: '附上说明和合同' }),
      ],
      attachmentsFor: (m) =>
        m.seq === 20
          ? [{ idx: 0, fileName: 'image.png', mediaType: 'image/png' }]
          : [{ idx: 0, fileName: '合同.pdf', mediaType: 'application/pdf' }],
      imageUrls: new Map([[chatAttachmentKey(20, 0), '/api/images/img20/raw']]),
    })
    expect(multiMixed.title).toBe('附上说明和合同')
    expect(multiMixed.desc).toContain('![image.png](/api/images/img20/raw)')
    expect(multiMixed.desc).toContain('[附件 · 合同.pdf](/api/conversations/room1/files/21)')
  })

  it('乱序且重复的消息按 seq 升序去重，多行长文在小记中独立换行，超长房间名安全截断', () => {
    const longRoom = '项目讨论群'.repeat(25)
    const m30 = makeMessage({ seq: 30, author: '娃弟', body: '# 小结\n第二段详情' })
    const m10 = makeMessage({ seq: 10, author: '娃哥', body: '第一条记录' })
    const m10Dup = makeMessage({ seq: 10, author: '娃哥', body: '重复记录' })
    const m20 = makeMessage({ seq: 20, author: '娃哥', body: '中间长文第一行\n中间长文第二行' })

    const refs = collectChatImageRefs([m30, m10, m10Dup, m20], (m) =>
      m.seq === 30
        ? [{ idx: 0, fileName: 'c.png', mediaType: 'image/png' }]
        : m.seq === 10
          ? [{ idx: 0, fileName: 'a.png', mediaType: 'image/png' }]
          : [],
    )
    expect(refs).toEqual([
      { seq: 10, idx: 0 },
      { seq: 30, idx: 0 },
    ])

    const note = buildChatNotePayload({
      roomId: 'room1',
      roomTitle: longRoom,
      messages: [m30, m10, m10Dup, m20],
      attachmentsFor: () => [],
    })
    expect(Array.from(note.title).length).toBeLessThanOrEqual(80)
    expect(note.markdown).toBe(
      '[10] 娃哥 · 第一条记录\n\n[20] 娃哥\n\n中间长文第一行\n中间长文第二行\n\n[30] 娃弟\n\n# 小结\n第二段详情',
    )

    const pureMultiImgs = buildChatNotePayload({
      roomId: 'room1',
      roomTitle: '娃弟',
      messages: [
        makeMessage({ seq: 42, body: '' }),
        makeMessage({ seq: 41, body: '' }),
      ],
      attachmentsFor: (m) => [{ idx: 0, fileName: m.seq === 41 ? 'image.png' : 'photo-2.jpg', mediaType: 'image/png' }],
      imageUrls: new Map([
        [chatAttachmentKey(41, 0), '/api/images/i41/raw'],
        [chatAttachmentKey(42, 0), '/api/images/i42/raw'],
      ]),
    })
    expect(pureMultiImgs.title).toBe('娃弟 · 图片小记（2 张）')
    expect(pureMultiImgs.markdown).toBe(
      '[41] 娃哥\n\n![image.png](/api/images/i41/raw)\n\n[42] 娃哥\n\n![photo-2.jpg](/api/images/i42/raw)',
    )

    const todo = buildChatTodoPayload({
      roomId: 'room1',
      roomTitle: longRoom,
      messages: [
        makeMessage({ seq: 52, body: '' }),
        makeMessage({ seq: 51, body: '' }),
      ],
      attachmentsFor: () => [{ idx: 0, fileName: 'image.png', mediaType: 'image/png' }],
      imageUrls: new Map([
        [chatAttachmentKey(51, 0), '/api/images/i51/raw'],
        [chatAttachmentKey(52, 0), '/api/images/i52/raw'],
      ]),
    })
    expect(Array.from(todo.title).length).toBeLessThanOrEqual(80)
    expect(todo.desc.indexOf('i51')).toBeLessThan(todo.desc.indexOf('i52'))
  })

  it('带 [图片 #N] 降级占位的图文消息转小记与转任务时，标题干净且正文不重复 [图片 #N]', () => {
    const m = makeMessage({
      seq: 66,
      body: '1. 登录页改版方案 [图片 #1] 请看顶栏留白\n2. 暗色对比 [图片 #2]',
      richBody:
        '<p>1. 登录页改版方案 <span data-chat-attachment="0" aria-label="a.png"></span> 请看顶栏留白</p>' +
        '<p>2. 暗色对比 <span data-chat-attachment="1" aria-label="b.png"></span></p>',
      fileName: 'a.png',
      mediaType: 'image/png',
    })
    const attachments = [
      { idx: 0, fileName: 'a.png', mediaType: 'image/png' },
      { idx: 1, fileName: 'b.png', mediaType: 'image/png' },
    ]
    const segments = buildMessageSegments({
      body: m.body,
      richBody: m.richBody,
      attachments: attachments.map((att) => ({
        ...att,
        source: `/api/conversations/room1/files/${m.seq}/${att.idx}`,
      })),
    })
    const imageUrls = new Map([
      [chatAttachmentKey(66, 0), '/api/images/i66a/raw'],
      [chatAttachmentKey(66, 1), '/api/images/i66b/raw'],
    ])
    const note = buildChatNotePayload({
      roomId: 'room1',
      roomTitle: '研发评审群',
      messages: [m],
      attachmentsFor: () => attachments,
      segmentsFor: () => segments,
      imageUrls,
    })
    expect(note.title).toBe('1. 登录页改版方案 请看顶栏留白')
    expect(note.title).not.toContain('[图片 #1]')
    expect(note.markdown).toContain('![a.png](/api/images/i66a/raw)')
    expect(note.markdown).toContain('![b.png](/api/images/i66b/raw)')
    expect(note.markdown).not.toContain('[图片 #1]')

    const todo = buildChatTodoPayload({
      roomId: 'room1',
      roomTitle: '研发评审群',
      messages: [m],
      attachmentsFor: () => attachments,
      segmentsFor: () => segments,
      imageUrls,
    })
    expect(todo.title).toBe('1. 登录页改版方案 请看顶栏留白')
    expect(todo.desc).not.toContain('[图片 #1]')
    expect(todo.desc).toContain('![a.png](/api/images/i66a/raw)')
  })
})
