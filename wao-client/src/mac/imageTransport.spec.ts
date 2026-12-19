// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest'
import axios, { type AxiosAdapter } from '../../../wao-web/node_modules/axios/index.js'
import { installTransport, type Host } from './transport'

afterEach(() => vi.unstubAllGlobals())

it.each([
  ['/api/images', { source: '小记' }],
  ['/api/reference-images', {}],
  ['/api/materials/files', {}],
  ['/api/materials/files/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/versions', {}],
  ['/api/tasks/task-1/comments/images', {}],
  ['/api/conversations/room/messages/2/images', { revision: '1', body: '修改', richBody: '<p>修改</p>' }],
  ['/api/conversations/room/files', { nonce: 'retry-id', body: '图文', reply: '7' }],
] as const)('桌面代理收到完整图片、文件名和所有字段 %s', async (path, fields) => {
  vi.stubGlobal('navigator', { onLine: true })
  const host = { account: { accountId: 'a', member: { id: 'm' } }, online: true, sync: async () => {} } as Host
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

it('桌面代理支持单条消息上传多个文件并保留全部文件顺序', async () => {
  vi.stubGlobal('navigator', { onLine: true })
  const host = { account: { accountId: 'a', member: { id: 'm' } }, online: true } as Host
  const http = axios.create()
  const network: AxiosAdapter = async config => {
    expect(config.data).toBeInstanceOf(ArrayBuffer)
    const data = await new Response(config.data, {
      headers: { 'Content-Type': String(config.headers.getContentType()) },
    }).formData()
    const files = data.getAll('file') as File[]
    expect(files.map(f => f.name)).toEqual(['图1.png', '图2.png'])
    expect(data.get('nonce')).toBe('multi-nonce')
    return { config, status: 200, statusText: 'OK', headers: {}, data: { code: 0 } }
  }
  installTransport(http, host, network)
  const form = new FormData()
  form.append('nonce', 'multi-nonce')
  form.append('body', '图文')
  form.append('file', new File(['1'], '图1.png', { type: 'image/png' }))
  form.append('file', new File(['2'], '图2.png', { type: 'image/png' }))
  await http.post('/api/conversations/room/files', form)
})

it('桌面代理透传编辑换图时的多个 removeAttachments 字段与新图片', async () => {
  vi.stubGlobal('navigator', { onLine: true })
  const host = { account: { accountId: 'a', member: { id: 'm' } }, online: true } as Host
  const http = axios.create()
  const network: AxiosAdapter = async config => {
    expect(config.data).toBeInstanceOf(ArrayBuffer)
    const data = await new Response(config.data, {
      headers: { 'Content-Type': String(config.headers.getContentType()) },
    }).formData()
    expect(data.getAll('removeAttachments')).toEqual(['0', '2'])
    expect(data.get('revision')).toBe('3')
    expect(data.get('body')).toBe('已换图')
    const file = data.get('file') as File
    expect([file.name, file.type, await file.text()]).toEqual(['新图.png', 'image/png', 'new-bytes'])
    return { config, status: 200, statusText: 'OK', headers: {}, data: { code: 0 } }
  }
  installTransport(http, host, network)
  const form = new FormData()
  form.append('revision', '3')
  form.append('body', '已换图')
  form.append('richBody', '<p><span data-chat-attachment="3"></span>已换图</p>')
  form.append('removeAttachments', '0')
  form.append('removeAttachments', '2')
  form.append('file', new File(['new-bytes'], '新图.png', { type: 'image/png' }))
  await http.post('/api/conversations/room/messages/2/images', form)
})
