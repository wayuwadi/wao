// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest'
import axios, { type AxiosAdapter } from '../../../wao-web/node_modules/axios/index.js'
import { installTransport, type Host } from './transport'

afterEach(() => vi.unstubAllGlobals())

it.each([
  ['/api/images', { source: '小记' }],
  ['/api/conversations/room/files', { nonce: 'retry-id', body: '图文', reply: '7' }],
] as const)('桌面代理收到完整图片、文件名和所有字段 %s', async (path, fields) => {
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
    for (const [key, value] of Object.entries(fields)) expect(data.get(key)).toBe(value)
    return { config, status: 200, statusText: 'OK', headers: {}, data: { code: 0 } }
  }
  installTransport(http, host, network)
  const form = new FormData()
  form.append('file', new File(['image-bytes'], '草图.png', { type: 'image/png' }))
  for (const [key, value] of Object.entries(fields)) form.append(key, value)
  await http.post(path, form)
})
