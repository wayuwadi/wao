import { afterEach, describe, expect, it, vi } from 'vitest'
import * as board from '@/api/board'
import * as im from '@/api/conversations'
import { materializeChatAttachments } from '@/utils/chatImageMaterialize'

const makeMessage = (seq: number): im.Message => ({
  seq,
  author: '娃哥',
  senderId: 'wg',
  createdAt: '2026-12-20T18:00:00',
  revision: 0,
  recalled: false,
  body: '',
  replySeq: null,
  quote: null,
  fileName: null,
  mediaType: null,
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('materializeChatAttachments', () => {
  it('纯文字和非图附件消息不触发物化请求', async () => {
    const spy = vi.spyOn(im, 'materializeChatImages')
    const map = await materializeChatAttachments({
      roomId: 'room1',
      target: 'todo',
      messages: [makeMessage(1)],
      attachmentsFor: () => [{ idx: 0, fileName: 'doc.pdf', mediaType: 'application/pdf' }],
    })
    expect(map.size).toBe(0)
    expect(spy).not.toHaveBeenCalled()
  })

  it('主路径批量物化并支持重试缓存复用', async () => {
    const spy = vi.spyOn(im, 'materializeChatImages').mockResolvedValueOnce([
      {
        seq: 5,
        idx: 0,
        id: 'img_a',
        url: '/api/images/img_a/raw',
        previewUrl: '/api/images/img_a/preview',
        name: 'image.png',
      },
      {
        seq: 5,
        idx: 1,
        id: 'img_b',
        url: '/api/images/img_b/raw',
        previewUrl: '/api/images/img_b/preview',
        name: 'photo.jpg',
      },
    ])
    const cache = new Map<string, string>()
    const attachmentsFor = () => [
      { idx: 0, fileName: 'image.png', mediaType: 'image/png' },
      { idx: 1, fileName: 'photo.jpg', mediaType: 'image/jpeg' },
    ]
    const first = await materializeChatAttachments({
      roomId: 'room1',
      target: 'note',
      messages: [makeMessage(5)],
      attachmentsFor,
      cache,
    })
    expect(spy).toHaveBeenCalledWith('room1', {
      target: 'note',
      attachments: [
        { seq: 5, idx: 0 },
        { seq: 5, idx: 1 },
      ],
    })
    expect(first.get('5:0')).toBe('/api/images/img_a/raw')
    expect(first.get('5:1')).toBe('/api/images/img_b/raw')

    // 重试时全部命中缓存，不重复物化上传
    const second = await materializeChatAttachments({
      roomId: 'room1',
      target: 'note',
      messages: [makeMessage(5)],
      attachmentsFor,
      cache,
    })
    expect(spy).toHaveBeenCalledTimes(1)
    expect(second.get('5:0')).toBe('/api/images/img_a/raw')
  })

  it('旧服务端返回 404/405 时回退为逐张下载原图后上传图床', async () => {
    vi.spyOn(im, 'materializeChatImages')
      .mockRejectedValueOnce({ response: { status: 404 } })
      .mockRejectedValueOnce({ status: 405 })
    const readSpy = vi
      .spyOn(im, 'readConversationFile')
      .mockResolvedValue(new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])]))
    const uploadSpy = vi.spyOn(board, 'apiUploadImage').mockResolvedValue({
      id: 'img_fb',
      name: 'image.png',
      size: '8 B',
      time: '刚刚',
      from: '任务 · 聊天转存',
      url: '/api/images/img_fb/raw',
      c1: '#fff',
      c2: '#eee',
    })

    const map404 = await materializeChatAttachments({
      roomId: 'room1',
      target: 'todo',
      messages: [makeMessage(8)],
      attachmentsFor: () => [{ idx: 0, fileName: 'image.png', mediaType: 'image/png' }],
    })
    expect(readSpy).toHaveBeenCalledWith('/api/conversations/room1/files/8', expect.any(AbortSignal))
    expect(uploadSpy).toHaveBeenCalledWith(
      expect.any(File),
      '任务 · 聊天转存',
      undefined,
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    )
    expect(map404.get('8:0')).toBe('/api/images/img_fb/raw')

    const map405 = await materializeChatAttachments({
      roomId: 'room1',
      target: 'note',
      messages: [makeMessage(9)],
      attachmentsFor: () => [{ idx: 0, fileName: 'image.png', mediaType: 'application/octet-stream' }],
    })
    expect(uploadSpy).toHaveBeenLastCalledWith(
      expect.any(File),
      '小记 · 聊天转存',
      undefined,
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    )
    expect(map405.get('9:0')).toBe('/api/images/img_fb/raw')
  })

  it('非 404/405 错误或返回不完整时直接抛出错误', async () => {
    vi.spyOn(im, 'materializeChatImages').mockRejectedValueOnce(new Error('权限不足'))
    await expect(
      materializeChatAttachments({
        roomId: 'room1',
        target: 'todo',
        messages: [makeMessage(3)],
        attachmentsFor: () => [{ idx: 0, fileName: 'image.png', mediaType: 'image/png' }],
      }),
    ).rejects.toThrow('权限不足')

    vi.spyOn(im, 'materializeChatImages').mockResolvedValueOnce([])
    await expect(
      materializeChatAttachments({
        roomId: 'room1',
        target: 'todo',
        messages: [makeMessage(4)],
        attachmentsFor: () => [{ idx: 0, fileName: 'image.png', mediaType: 'image/png' }],
      }),
    ).rejects.toThrow('部分聊天图片转存失败')
  })

  it('超过 50 张图片时自动按 50 张分批物化，并缓存已成功批次供重试与 404 回退复用', async () => {
    const messages = Array.from({ length: 55 }, (_, i) => makeMessage(i + 1))
    const attachmentsFor = () => [{ idx: 0, fileName: 'image.png', mediaType: 'image/png' }]
    const cache = new Map<string, string>()

    const materializeSpy = vi
      .spyOn(im, 'materializeChatImages')
      .mockImplementationOnce(async (_room, req) =>
        req.attachments.map((att) => ({
          seq: att.seq,
          idx: att.idx,
          id: `img_${att.seq}`,
          url: `/api/images/img_${att.seq}/raw`,
          previewUrl: `/api/images/img_${att.seq}/preview`,
          name: 'image.png',
        })),
      )
      .mockRejectedValueOnce(new Error('第二批网络中断'))
      .mockImplementationOnce(async (_room, req) =>
        req.attachments.map((att) => ({
          seq: att.seq,
          idx: att.idx,
          id: `img_${att.seq}`,
          url: `/api/images/img_${att.seq}/raw`,
          previewUrl: `/api/images/img_${att.seq}/preview`,
          name: 'image.png',
        })),
      )

    await expect(
      materializeChatAttachments({
        roomId: 'room1',
        target: 'note',
        messages,
        attachmentsFor,
        cache,
      }),
    ).rejects.toThrow('第二批网络中断')
    expect(materializeSpy).toHaveBeenCalledTimes(2)
    expect(materializeSpy.mock.calls[0]?.[1].attachments).toHaveLength(50)
    expect(materializeSpy.mock.calls[1]?.[1].attachments).toHaveLength(5)
    expect(cache.size).toBe(50)

    const retried = await materializeChatAttachments({
      roomId: 'room1',
      target: 'note',
      messages,
      attachmentsFor,
      cache,
    })
    expect(materializeSpy).toHaveBeenCalledTimes(3)
    expect(materializeSpy.mock.calls[2]?.[1].attachments).toHaveLength(5)
    expect(retried.size).toBe(55)

    // 当第二批返回 404 时，回退上传只处理尚未物化的 5 张图片。
    const cache404 = new Map<string, string>()
    materializeSpy
      .mockImplementationOnce(async (_room, req) =>
        req.attachments.map((att) => ({
          seq: att.seq,
          idx: att.idx,
          id: `ok_${att.seq}`,
          url: `/api/images/ok_${att.seq}/raw`,
          previewUrl: `/api/images/ok_${att.seq}/preview`,
          name: 'image.png',
        })),
      )
      .mockRejectedValueOnce({ response: { status: 404 } })
    const readSpy = vi
      .spyOn(im, 'readConversationFile')
      .mockResolvedValue(new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])]))
    const uploadSpy = vi.spyOn(board, 'apiUploadImage').mockImplementation(async (_file, _source) => ({
      id: 'fb',
      name: 'image.png',
      size: '8 B',
      time: '刚刚',
      from: '小记 · 聊天转存',
      url: '/api/images/img_fb/raw',
      c1: '#fff',
      c2: '#eee',
    }))

    const mixed = await materializeChatAttachments({
      roomId: 'room1',
      target: 'note',
      messages,
      attachmentsFor,
      cache: cache404,
    })
    expect(mixed.size).toBe(55)
    expect(readSpy).toHaveBeenCalledTimes(5)
    expect(uploadSpy).toHaveBeenCalledTimes(5)
  })
})
