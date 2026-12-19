import { afterEach, describe, expect, it, vi } from 'vitest'
import type { MessageSegment } from '@/utils/chatMessageSegments'
import {
  buildRichClipboardHtml,
  copyChatMessagePlan,
  copyChatMessageWithToast,
  extractChatMessageCopyPlan,
} from '@/utils/chatMessageClipboard'
import { copyOriginalImage } from '@/utils/imageClipboard'

const { toastMock, copyTextMock } = vi.hoisted(() => ({
  toastMock: vi.fn(),
  copyTextMock: vi.fn().mockResolvedValue(undefined),
}))

vi.mock('@/composables/toast', () => ({ toast: toastMock }))
vi.mock('@/utils/clipboard', () => ({ copyText: copyTextMock }))

const roomPath = '/api/conversations/0123456789abcdef0123456789abcdef/files/12'
const secondPath = '/api/conversations/0123456789abcdef0123456789abcdef/files/12/1'

class FakeClipboardItem {
  constructor(public values: Record<string, Blob | Promise<Blob>>) {}
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  delete window.waoCopyChatMedia
  toastMock.mockReset()
  copyTextMock.mockReset().mockResolvedValue(undefined)
})

describe('chatMessageClipboard', () => {
  it('按纯文字、纯单图、纯多图、图文混合、文件和撤回状态生成正确复制计划', () => {
    const textPlan = extractChatMessageCopyPlan({
      message: { body: '你好世界', richBody: null, recalled: false },
      segments: [{ kind: 'text', text: '你好世界' }],
    })
    expect(textPlan.mode).toBe('text')
    expect(textPlan.label).toBe('复制文字')
    expect(textPlan.plainText).toBe('你好世界')

    const singleImgPlan = extractChatMessageCopyPlan({
      message: { body: '', richBody: null, recalled: false },
      segments: [{
        kind: 'images',
        items: [{ idx: 0, fileName: 'shot.png', mediaType: 'image/png', source: roomPath }],
      }],
    })
    expect(singleImgPlan.mode).toBe('image')
    expect(singleImgPlan.label).toBe('复制图片')
    expect(singleImgPlan.plainText).toBe('')
    expect(singleImgPlan.images).toHaveLength(1)

    const multiImgPlan = extractChatMessageCopyPlan({
      message: { body: '', richBody: null, recalled: false },
      segments: [{
        kind: 'images',
        items: [
          { idx: 0, fileName: 'a.png', mediaType: 'image/png', source: roomPath },
          { idx: 1, fileName: 'b.jpg', mediaType: 'image/jpeg', source: secondPath },
        ],
      }],
    })
    expect(multiImgPlan.mode).toBe('image')
    expect(multiImgPlan.label).toBe('复制图片')
    expect(multiImgPlan.plainText).toBe('')
    expect(multiImgPlan.images).toHaveLength(2)

    const richSegments: MessageSegment[] = [
      { kind: 'html', html: '<p>第一段<span data-chat-emoji="SMILE" aria-label="微笑"></span></p>' },
      { kind: 'images', items: [{ idx: 0, fileName: 'one.png', mediaType: 'image/png', source: roomPath }] },
      { kind: 'html', html: '<p>第二段</p>' },
      { kind: 'images', items: [{ idx: 1, fileName: 'two.png', mediaType: 'image/png', source: secondPath }] },
    ]
    const richPlan = extractChatMessageCopyPlan({
      message: { body: '第一段\n第二段', richBody: '<p>rich</p>', recalled: false },
      segments: richSegments,
    })
    expect(richPlan.mode).toBe('rich')
    expect(richPlan.label).toBe('复制图文')
    expect(richPlan.plainText).toBe('第一段😊\n第二段')
    expect(richPlan.plainText).not.toContain('[图片]')
    expect(richPlan.segments.map((s) => s.kind)).toEqual(['text', 'image', 'text', 'image'])
    expect(richPlan.images).toHaveLength(2)

    const filePlan = extractChatMessageCopyPlan({
      message: { body: '', richBody: null, recalled: false },
      segments: [{ kind: 'file', item: { idx: 0, fileName: 'doc.pdf', mediaType: 'application/pdf', source: roomPath } }],
    })
    expect(filePlan.mode).toBe('filename')
    expect(filePlan.label).toBe('复制文件名')
    expect(filePlan.fileName).toBe('doc.pdf')

    const recalledPlan = extractChatMessageCopyPlan({
      message: { body: '旧消息', richBody: null, recalled: true },
      segments: [],
    })
    expect(recalledPlan.mode).toBe('none')
  })

  it('Mac 原生桥接存在时透传原图路径或本地文件 base64，失败时报错不写假文本', async () => {
    const bridge = vi.fn().mockResolvedValue({ imageCount: 2, hasText: true })
    window.waoCopyChatMedia = bridge

    const richPlan = extractChatMessageCopyPlan({
      message: { body: '看图', richBody: null, recalled: false },
      segments: [
        { kind: 'images', items: [
          { idx: 0, fileName: 'one.png', mediaType: 'image/png', source: roomPath },
          { idx: 1, fileName: 'two.png', mediaType: 'image/png', source: secondPath },
        ] },
        { kind: 'text', text: '看图' },
      ],
    })
    await copyChatMessageWithToast(richPlan)
    expect(bridge).toHaveBeenCalledWith({
      mode: 'rich',
      text: '看图',
      segments: [
        { kind: 'image', imageIndex: 0 },
        { kind: 'image', imageIndex: 1 },
        { kind: 'text', text: '看图' },
      ],
      images: [
        { path: roomPath, fileName: 'one.png', mediaType: 'image/png' },
        { path: secondPath, fileName: 'two.png', mediaType: 'image/png' },
      ],
    })
    expect(toastMock).toHaveBeenCalledWith('图文已复制', 'ri-file-copy-line')

    bridge.mockClear()
    toastMock.mockClear()
    const localFile = new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], 'local.png', { type: 'image/png' })
    const localPlan = extractChatMessageCopyPlan({
      message: { body: '', richBody: null, recalled: false },
      segments: [{ kind: 'images', items: [{ idx: 0, fileName: 'local.png', mediaType: 'image/png', source: localFile }] }],
    })
    await copyChatMessagePlan(localPlan)
    expect(bridge).toHaveBeenCalledWith({
      mode: 'image',
      text: '',
      segments: [{ kind: 'image', imageIndex: 0 }],
      images: [{ dataBase64: 'iVBORw==', fileName: 'local.png', mediaType: 'image/png' }],
    })

    bridge.mockRejectedValueOnce(new Error('附件已撤回或访问权限已变化'))
    await copyChatMessageWithToast(richPlan)
    expect(copyTextMock).not.toHaveBeenCalled()
    expect(toastMock).toHaveBeenCalledWith('附件已撤回或访问权限已变化', 'ri-error-warning-line')
  })

  it('copyOriginalImage 在 Mac 原生桥接下优先走真实文件剪贴板', async () => {
    const bridge = vi.fn().mockResolvedValue({ imageCount: 1, hasText: false })
    window.waoCopyChatMedia = bridge
    await copyOriginalImage(roomPath)
    expect(bridge).toHaveBeenCalledExactlyOnceWith({
      mode: 'image',
      text: '',
      segments: [{ kind: 'image', imageIndex: 0 }],
      images: [{ path: roomPath, fileName: 'image.png', mediaType: '' }],
    })
  })

  it('浏览器兜底纯图仅写入 image/png，不写入 [图片] 纯文本', async () => {
    const pngBlob = new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])], { type: 'image/png' })
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, blob: async () => pngBlob }))
    vi.stubGlobal('ClipboardItem', FakeClipboardItem)
    const write = vi.fn().mockResolvedValue(undefined)
    vi.stubGlobal('navigator', { clipboard: { write } })

    const plan = extractChatMessageCopyPlan({
      message: { body: '', richBody: null, recalled: false },
      segments: [{ kind: 'images', items: [{ idx: 0, fileName: 'shot.png', mediaType: 'image/png', source: roomPath }] }],
    })
    await copyChatMessagePlan(plan)
    expect(write).toHaveBeenCalledOnce()
    const item = write.mock.calls[0]![0][0] as FakeClipboardItem
    expect(Object.keys(item.values)).toEqual(['image/png'])
    expect(await item.values['image/png']).toBe(pngBlob)
  })

  it('浏览器兜底图文混合写入 text/html、image/png 与干净 text/plain，不含 [图片]', async () => {
    const pngBlob = new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])], { type: 'image/png' })
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, blob: async () => pngBlob }))
    vi.stubGlobal('ClipboardItem', FakeClipboardItem)
    const write = vi.fn().mockResolvedValue(undefined)
    vi.stubGlobal('navigator', { clipboard: { write } })

    const plan = extractChatMessageCopyPlan({
      message: { body: '请核对这张截图', richBody: null, recalled: false },
      segments: [
        { kind: 'images', items: [{ idx: 0, fileName: 'check.png', mediaType: 'image/png', source: roomPath }] },
        { kind: 'text', text: '请核对这张截图' },
      ],
    })
    await copyChatMessagePlan(plan)
    expect(write).toHaveBeenCalledOnce()
    const item = write.mock.calls[0]![0][0] as FakeClipboardItem
    expect(Object.keys(item.values).sort()).toEqual(['image/png', 'text/html', 'text/plain'])
    const html = await (await item.values['text/html']!).text()
    const text = await (await item.values['text/plain']!).text()
    expect(html).toContain('data:image/png;base64,')
    expect(html).toContain('请核对这张截图')
    expect(html).not.toContain('[图片]')
    expect(text).toBe('请核对这张截图')
    expect(text).not.toContain('[图片]')
  })

  it('浏览器不支持同时写 image/png 与 text/html 时降级保留 data:image HTML 和干净正文', async () => {
    const pngBlob = new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])], { type: 'image/png' })
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, blob: async () => pngBlob }))
    vi.stubGlobal('ClipboardItem', FakeClipboardItem)
    const write = vi.fn()
      .mockRejectedValueOnce(new Error('type combination unsupported'))
      .mockResolvedValueOnce(undefined)
    vi.stubGlobal('navigator', { clipboard: { write } })

    const plan = extractChatMessageCopyPlan({
      message: { body: '图文说明', richBody: null, recalled: false },
      segments: [
        { kind: 'text', text: '图文说明' },
        { kind: 'images', items: [{ idx: 0, fileName: 'mix.png', mediaType: 'image/png', source: roomPath }] },
      ],
    })
    await copyChatMessagePlan(plan)
    expect(write).toHaveBeenCalledTimes(2)
    const fallbackItem = write.mock.calls[1]![0][0] as FakeClipboardItem
    expect(Object.keys(fallbackItem.values).sort()).toEqual(['text/html', 'text/plain'])
    expect(await (fallbackItem.values['text/html'] as Blob).text()).toContain('data:image/png;base64,')
    expect(await (fallbackItem.values['text/plain'] as Blob).text()).toBe('图文说明')
  })

  it('拉取原图失败或被拒绝时直接报错且不降级写入假文本', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false }))
    vi.stubGlobal('ClipboardItem', FakeClipboardItem)
    const write = vi.fn(async (items: FakeClipboardItem[]) => {
      await Promise.all(Object.values(items[0]!.values))
    })
    vi.stubGlobal('navigator', { clipboard: { write } })

    const plan = extractChatMessageCopyPlan({
      message: { body: '图文说明', richBody: null, recalled: false },
      segments: [
        { kind: 'text', text: '图文说明' },
        { kind: 'images', items: [{ idx: 0, fileName: 'gone.png', mediaType: 'image/png', source: roomPath }] },
      ],
    })
    await expect(copyChatMessagePlan(plan)).rejects.toThrow('原图读取失败')
    expect(write).toHaveBeenCalledTimes(1)

    const builtHtml = buildRichClipboardHtml(
      [{ kind: 'text', text: '<a>&"' }, { kind: 'image', imageIndex: 0 }],
      ['data:image/png;base64,AAAA'],
      ['a"b.png'],
    )
    expect(builtHtml).toContain('&lt;a&gt;&amp;&quot;')
    expect(builtHtml).toContain('alt="a&quot;b.png"')
    expect(builtHtml).not.toContain('[图片]')
  })
})
