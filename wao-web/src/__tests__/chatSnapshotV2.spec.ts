import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { apiGetTask, fetchDoc } from '@/api/board'
import { buildMessageSegments } from '@/utils/chatMessageSegments'
import {
  chatSnapshotCard,
  cleanLegacyV1SnapshotText,
  formatCapturedAt,
  loadChatSnapshot,
  naturalExcerpt,
  parseChatSnapshotPayload,
  serializeRichDocToMarkdown,
  type ChatSnapshotV2,
} from '@/utils/chatSnapshot'
import type { Doc } from '@/types'

vi.mock('@/api/board', async (original) => ({
  ...(await original<object>()),
  fetchDoc: vi.fn(),
  apiGetTask: vi.fn(),
  apiShareTask: vi.fn(),
}))

const ONE_PIXEL_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2dIAAAAASUVORK5CYII='

async function readFileAsText(file: File): Promise<string> {
  if (typeof file.text === 'function') return file.text()
  const buf = await file.slice(0, file.size).arrayBuffer()
  return new TextDecoder('utf-8').decode(buf)
}

describe('chat-snapshot-v2 无损序列化与多附件协议', () => {
  beforeEach(() => {
    vi.resetAllMocks()
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('无损保留标题、段落、--- 分割线、内嵌截图与 1. 2. 3. 编号列表，不把 base64 塞进 JSON', async () => {
    const pngBytes = Uint8Array.from(atob(ONE_PIXEL_PNG_BASE64), (c) => c.charCodeAt(0))
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      blob: async () => new Blob([pngBytes], { type: 'image/png' }),
    })
    vi.stubGlobal('fetch', fetchMock)

    const richDesc = [
      '出发前统一核对证件、充电装备与行程确认单。',
      '',
      '---',
      '',
      '![行前检查表](/api/images/img-1.png)',
      '',
      '1. 身份证、护照及电子行程单离线备份。',
      '2. 氮化镓多口充电器与随身充电宝。',
      '3. 常用应急药品与雨具分装。',
    ].join('\n')

    vi.mocked(apiGetTask).mockResolvedValue({
      id: 'task-42',
      title: 'Q1 家庭出行与装备清单整理',
      status: '进行中',
      due: '2026-12-31',
      desc: richDesc,
      images: [{ name: '补充行李图.png', url: `data:image/png;base64,${ONE_PIXEL_PNG_BASE64}` }],
      subs: [
        {
          id: 'sub-1',
          text: '核对往返航班',
          done: true,
          due: '2026-12-30',
          desc: '已确认起降时刻',
        },
        {
          id: 'sub-2',
          text: '称重随身行李',
          done: false,
          desc: '控制在 7kg 以内',
          images: [{ name: '秤重图.png', url: '/api/images/sub-2.png' }],
        },
      ],
    } as never)

    const snap = await loadChatSnapshot({ kind: 'task', id: 'task-42' }, 'me')
    if (snap.kind === 'drawing') throw new Error('expected text snapshot')

    expect(snap.file.name).toBe('wao-task-v2-task-42.json')
    expect(snap.file.type).toBe('application/json')
    expect(snap.files).toHaveLength(4) // idx=0 json + 3 real binary images
    expect(snap.files[1]?.type).toBe('image/png')
    expect(snap.files[2]?.type).toBe('image/png')
    expect(snap.files[3]?.type).toBe('image/png')

    const rawJson = await readFileAsText(snap.file)
    expect(rawJson).not.toContain('data:image/')
    expect(rawJson).not.toContain(ONE_PIXEL_PNG_BASE64)

    const payload = JSON.parse(rawJson) as ChatSnapshotV2
    expect(payload.v).toBe(2)
    expect(payload.kind).toBe('task')
    expect(payload.sourceId).toBe('task-42')
    expect(payload.title).toBe('Q1 家庭出行与装备清单整理')
    expect(payload.status).toBe('进行中')
    expect(payload.due).toBe('2026-12-31')
    expect(payload.capturedAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\+08:00$/)
    expect(payload.markdown).toContain('---')
    expect(payload.markdown).toContain('![行前检查表](wao-snap-img://1)')
    expect(payload.markdown).toContain('![补充行李图.png](wao-snap-img://2)')
    expect(payload.markdown).toContain('1. 身份证、护照及电子行程单离线备份。')
    expect(payload.markdown).toContain('3. 常用应急药品与雨具分装。')
    expect(payload.images).toHaveLength(3)
    expect(payload.subtasks).toHaveLength(2)
    expect(payload.subtasks[1]?.markdown).toContain('wao-snap-img://3')
    expect(snap.body).toMatch(/^\[待办\] Q1 家庭出行与装备清单整理\n/)
  })

  it('自然截断摘要不劈断英文单词，并剥离 Markdown 标记与图片语法', () => {
    const md = '# 标题\n\n请检查 `ConfigurationManager` 以及 **AuthenticationMiddleware** 在 production environment 中的表现 ![截图](wao-snap-img://1) ---'
    const excerpt = naturalExcerpt(md, 42)
    expect(excerpt).not.toContain('![')
    expect(excerpt).not.toContain('**')
    expect(excerpt).not.toContain('---')
    // 不得把 AuthenticationMiddleware 拦腰劈成半截
    expect(excerpt).not.toMatch(/Authenti…$/)
    expect(excerpt.endsWith('…')).toBe(true)
  })

  it('serializeRichDocToMarkdown 无损还原分割线、有序列表、勾选框、代码块与图片', () => {
    const md = serializeRichDocToMarkdown({
      type: 'doc',
      content: [
        { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: '小节标题' }] },
        { type: 'paragraph', content: [{ type: 'text', text: '第一段', marks: [{ type: 'bold' }] }] },
        { type: 'horizontalRule' },
        { type: 'image', attrs: { src: '/api/images/demo.png', alt: '示例图' } },
        {
          type: 'orderedList',
          content: [
            { type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: '步骤一' }] }] },
            { type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: '步骤二' }] }] },
          ],
        },
        {
          type: 'taskList',
          content: [
            { type: 'taskItem', attrs: { checked: true }, content: [{ type: 'paragraph', content: [{ type: 'text', text: '已核对' }] }] },
          ],
        },
      ],
    })
    expect(md).toContain('## 小节标题')
    expect(md).toContain('**第一段**')
    expect(md).toContain('---')
    expect(md).toContain('![示例图](/api/images/demo.png)')
    expect(md).toContain('1. 步骤一')
    expect(md).toContain('2. 步骤二')
    expect(md).toContain('- [x] 已核对')
  })

  it('buildMessageSegments 消费 v2 JSON 与配套图片附件，不在气泡下方重复吐出散图，并 100% 兼容历史 v1 .txt', () => {
    const v2Segments = buildMessageSegments({
      body: '[待办] 装备清单\n出发前统一核对证件与行程单',
      attachments: [
        { idx: 0, fileName: 'wao-task-v2-t1.json', mediaType: 'application/octet-stream', source: '/api/conversations/r1/files/10' },
        { idx: 1, fileName: 'snap-1.png', mediaType: 'image/png', source: '/api/conversations/r1/files/10/1' },
        { idx: 2, fileName: 'snap-2.jpg', mediaType: 'image/jpeg', source: '/api/conversations/r1/files/10/2' },
      ],
    })
    expect(v2Segments).toHaveLength(1)
    expect(v2Segments[0]?.kind).toBe('snapshot')
    if (v2Segments[0]?.kind === 'snapshot') {
      expect(v2Segments[0].card.version).toBe(2)
      expect(v2Segments[0].card.imageCount).toBe(2)
      expect(v2Segments[0].card.images).toHaveLength(2)
    }

    const v1Segments = buildMessageSegments({
      body: '[任务] 历史待办\n旧版文本摘要',
      attachments: [
        { idx: 0, fileName: 'wao-task-v1-old1.txt', mediaType: 'text/plain', source: '/api/conversations/r1/files/2' },
      ],
    })
    expect(v1Segments).toHaveLength(1)
    expect(v1Segments[0]?.kind).toBe('snapshot')
    if (v1Segments[0]?.kind === 'snapshot') {
      expect(v1Segments[0].card.version).toBe(1)
      expect(v1Segments[0].card.kind).toBe('task')
      expect(v1Segments[0].card.label).toBe('待办')
    }
  })

  it('历史 v1 .txt 副本自动剥离首行重复标题与紧随的裸类型行', () => {
    const cleaned = cleanLegacyV1SnapshotText('季度目标复盘\n\n待办\n\n第一行真实正文\n第二行正文', '季度目标复盘')
    expect(cleaned).toBe('第一行真实正文\n第二行正文')

    const card = chatSnapshotCard('[小记] 午后随笔\n阳光很好', 'wao-note-v1-n1.txt')!
    const parsed = parseChatSnapshotPayload('午后随笔\n小记\n\n阳光很好，喝杯咖啡', card)
    expect(parsed.version).toBe(1)
    expect(parsed.markdown).toBe('阳光很好，喝杯咖啡')
  })

  it('超过 20 MiB 上限时明确报错而不静默丢图', async () => {
    const hugeBlob = new Blob([new Uint8Array(21 * 1024 * 1024)], { type: 'image/png' })
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        blob: async () => hugeBlob,
      }),
    )
    const doc: Doc = {
      id: 'd-huge',
      title: '超大图文档',
      author: 'me',
      kbId: 'kb-notes',
      rev: 1,
      blocks: [],
      links: [],
      backlinks: [],
      created: '',
      updated: '',
      content: { version: 1, document: null, markdown: '正文\n\n![超大图](/api/images/huge.png)' },
    }
    vi.mocked(fetchDoc).mockResolvedValue(doc)
    await expect(loadChatSnapshot({ kind: 'note', id: 'd-huge' }, 'me')).rejects.toThrow('20 MiB')
  })

  it('formatCapturedAt 固定输出 +08:00 时区时间戳', () => {
    const ts = formatCapturedAt(new Date('2026-12-31T09:15:00Z'))
    expect(ts).toBe('2026-12-31T17:15:00+08:00')
  })
})
