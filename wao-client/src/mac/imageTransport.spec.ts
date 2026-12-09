// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest'
import axios, { type AxiosAdapter } from '../../../wao-web/node_modules/axios/index.js'
import { installTransport, type Host } from './transport'

afterEach(() => vi.unstubAllGlobals())

it('桌面代理收到完整图片、文件名、来源和匹配的 multipart 边界', async () => {
  vi.stubGlobal('navigator', { onLine: true })
  const host = { account: { accountId: 'a', member: { id: 'm' } }, online: true } as Host
  const http = axios.create()
  const network: AxiosAdapter = async config => {
    expect(config.data).toBeInstanceOf(ArrayBuffer)
    const data = await new Response(config.data, {
      headers: { 'Content-Type': String(config.headers.getContentType()) },
    }).formData()
    const file = data.get('file') as File
    expect([file.name, file.type, await file.text()]).toEqual(['草图.png', 'image/png', 'image-bytes'])
    expect(data.get('source')).toBe('小记')
    return { config, status: 200, statusText: 'OK', headers: {}, data: { code: 0 } }
  }
  installTransport(http, host, network)
  const form = new FormData()
  form.append('file', new File(['image-bytes'], '草图.png', { type: 'image/png' }))
  form.append('source', '小记')
  await http.post('/api/images', form)
})
