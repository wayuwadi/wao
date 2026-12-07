import { afterEach, expect, it, vi } from 'vitest'
import { preloadDrawing, readSharedDrawing } from '@/api/publicDrawing'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  history.replaceState(null, '', '/')
})

it('首屏只请求一次，不经会话或外部重定向发送令牌，完整读取单独鉴权', async () => {
  const token = 'ds_' + 'b'.repeat(43)
  history.replaceState(null, '', '/s/drawing#' + token)
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
  const fetch = vi.fn().mockResolvedValueOnce({ ok: true, json: async () => ({ code: 0, data: { partial: true } }) })
    .mockResolvedValueOnce({ ok: false, status: 404 })
  vi.stubGlobal('fetch', fetch)
  preloadDrawing()
  const signal = new AbortController().signal
  await expect(readSharedDrawing(token, 0, signal)).resolves.toEqual({ partial: true })
  expect(fetch).toHaveBeenCalledTimes(1)
  expect(fetch).toHaveBeenCalledWith('/api/share/drawings/current?knownRevision=0&preview=true',
    expect.objectContaining({ headers: { 'X-Drawing-Share-Token': token }, credentials: 'omit',
      cache: 'no-store', redirect: 'error', referrerPolicy: 'no-referrer' }))
  await expect(readSharedDrawing(token, 0, signal, true)).rejects.toMatchObject({ status: 404 })
  expect(fetch).toHaveBeenLastCalledWith('/api/share/drawings/current?knownRevision=0', expect.anything())
})
