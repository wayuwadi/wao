import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  clearThumbCache,
  ensureThumbOwner,
  peekCachedThumb,
  preloadThumbUrls,
  resolveThumbUrl,
  thumbCacheStats,
} from '@/utils/resourceThumbCache'

describe('resourceThumbCache', () => {
  const originalFetch = globalThis.fetch
  const originalCreateObjectURL = URL.createObjectURL
  const originalRevokeObjectURL = URL.revokeObjectURL
  let createdUrls: string[] = []
  let revokedUrls: string[] = []

  beforeEach(() => {
    clearThumbCache()
    createdUrls = []
    revokedUrls = []
    let seq = 0
    URL.createObjectURL = vi.fn(() => {
      const next = `blob:thumb-${++seq}`
      createdUrls.push(next)
      return next
    })
    URL.revokeObjectURL = vi.fn((url: string) => {
      revokedUrls.push(url)
    })
  })

  afterEach(() => {
    clearThumbCache()
    globalThis.fetch = originalFetch
    URL.createObjectURL = originalCreateObjectURL
    URL.revokeObjectURL = originalRevokeObjectURL
  })

  it('命中内存缓存后同步返回 blob 地址，不再重复发起请求', async () => {
    const fetchMock = vi.fn(async () =>
      new Response(new Blob(['png-bytes'], { type: 'image/png' }), {
        status: 200,
        headers: { 'content-type': 'image/png' },
      }),
    )
    globalThis.fetch = fetchMock as unknown as typeof fetch

    const first = await resolveThumbUrl('acc-1:u1', '/api/images/img1/preview', 'high')
    expect(first).toBe('blob:thumb-1')
    expect(fetchMock).toHaveBeenCalledTimes(1)

    expect(peekCachedThumb('acc-1:u1', '/api/images/img1/preview')).toBe('blob:thumb-1')
    const second = await resolveThumbUrl('acc-1:u1', '/api/images/img1/preview', 'high')
    expect(second).toBe('blob:thumb-1')
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('切换账号时立即清理并释放旧账号的缩略图缓存', async () => {
    globalThis.fetch = vi.fn(async () =>
      new Response(new Blob(['img'], { type: 'image/jpeg' }), {
        status: 200,
        headers: { 'content-type': 'image/jpeg' },
      }),
    ) as unknown as typeof fetch

    await resolveThumbUrl('acc-1:u1', '/api/images/a/preview', 'high')
    expect(thumbCacheStats().cached).toBe(1)

    ensureThumbOwner('acc-2:u2')
    expect(thumbCacheStats().cached).toBe(0)
    expect(peekCachedThumb('acc-2:u2', '/api/images/a/preview')).toBeNull()
    expect(revokedUrls).toEqual(['blob:thumb-1'])
  })

  it('后台预加载去重且失败不缓存，重试可恢复', async () => {
    let attempts = 0
    const fetchMock = vi.fn(async () => {
      attempts += 1
      if (attempts === 1) return new Response(null, { status: 503 })
      return new Response(new Blob(['ok'], { type: 'image/png' }), {
        status: 200,
        headers: { 'content-type': 'image/png' },
      })
    })
    globalThis.fetch = fetchMock as unknown as typeof fetch

    const failed = await resolveThumbUrl('acc-1:u1', '/api/images/retry/preview', 'high')
    expect(failed).toBeNull()
    expect(peekCachedThumb('acc-1:u1', '/api/images/retry/preview')).toBeNull()

    preloadThumbUrls('acc-1:u1', [
      '/api/images/retry/preview',
      '/api/images/retry/preview',
      'https://external.example.com/a.png',
    ])
    const recovered = await resolveThumbUrl('acc-1:u1', '/api/images/retry/preview', 'high')
    expect(recovered).toBe('blob:thumb-1')
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })
})
