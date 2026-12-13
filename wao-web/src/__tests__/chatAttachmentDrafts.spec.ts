import { IDBFactory, IDBObjectStore } from 'fake-indexeddb'
import { isProxy, ref } from 'vue'
import { expect, it, vi } from 'vitest'
import { accessAttachmentDraft } from '@/utils/chatAttachmentDrafts'

it('附件草稿以普通对象落盘，短暂中断后重试且保持清空操作的顺序', async () => {
  vi.stubGlobal('indexedDB', new IDBFactory())
  const put = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementationOnce(() => {
    throw new DOMException('写入中断', 'AbortError')
  })
  const remove = vi.spyOn(IDBObjectStore.prototype, 'delete')
  try {
    const file = new File(['draft'], '截图.png', { type: 'image/png' })
    const attachments = ref([{ key: 'photo', file, inline: true }])
    const written = accessAttachmentDraft('room', attachments.value)
    const cleared = accessAttachmentDraft('room', [])
    await expect(written).resolves.toEqual([{ key: 'photo', file, inline: true }])
    await expect(cleared).resolves.toEqual([])
    expect(put).toHaveBeenCalledTimes(2)
    const snapshot = put.mock.calls[1]![0] as { file: File }[]
    expect(isProxy(snapshot)).toBe(false)
    expect(isProxy(snapshot[0])).toBe(false)
    expect(snapshot[0]?.file).toBe(file)
    expect(remove.mock.invocationCallOrder[0]).toBeGreaterThan(put.mock.invocationCallOrder[1]!)
    await expect(accessAttachmentDraft('room')).resolves.toEqual([])
  } finally {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    sessionStorage.clear()
  }
})

it('WebKit 拒绝存储文件对象时，用原始字节恢复图片及文件信息', async () => {
  vi.stubGlobal('indexedDB', new IDBFactory())
  vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementationOnce(() => {
    throw new DOMException('Blob 存储失败', 'UnknownError')
  })
  try {
    const file = new File(['abc'], '测试.png', { type: 'image/png', lastModified: 12 })
    await accessAttachmentDraft('room.edit.1', [{ key: 'new', file, inline: true }])
    const [restored] = await accessAttachmentDraft('room.edit.1')
    expect(restored).toMatchObject({ key: 'new', inline: true })
    expect(restored?.file).toMatchObject({ name: '测试.png', type: 'image/png', lastModified: 12, size: 3 })
    expect(await restored?.file.text()).toBe('abc')
  } finally {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    sessionStorage.clear()
  }
})
