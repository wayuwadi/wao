import { http, type ApiResponse } from './http'

export interface ChatMaterial {
  room: string
  seq: number
  idx: number
  name: string
  contentType: string
  author: string
  title: string
  createdAt: string
}

const chat = '/api/materials/chat'
export async function fetchChatMaterials(signal: AbortSignal) {
  const response = await http.get<ApiResponse<ChatMaterial[]>>(chat, { signal })
  if (!Array.isArray(response.data.data)) throw new Error('资料服务暂不可用')
  return response.data.data
}
export function chatLocation(url: string) {
  const match = /^\/api\/conversations\/([\w-]+)\/files\/(\d+)(?:\/(\d+))?$/.exec(url)
  return match ? chat + '/' + match[1] + '/' + match[2] + '/' + (match[3] ?? '0') : ''
}
export async function toggleChatMaterial(url: string, save: boolean) {
  const location = chatLocation(url)
  if (!location) throw new Error('无效的会话附件')
  const res = save
    ? await http.put<ApiResponse<null>>(location)
    : await http.delete<ApiResponse<null>>(location)
  check(res.data?.code === 0)
  window.dispatchEvent(new Event('wao-materials-changed'))
}

export interface VersionInfo {
  name: string
  revision: number
  byteSize: number
}
export interface PrivateFile extends VersionInfo {
  id: string
  trashed: boolean
  updatedAt: string
}
export interface ShareInfo {
  title: string
  followLatest: boolean
  expiresAt: string
}
export interface ManagedShare extends ShareInfo {
  token: string
  count: number
  downloads: number
  revoked: boolean
  expired: boolean
}
export interface SharedEntry extends VersionInfo {
  position: number
}
export interface Bundle extends ShareInfo {
  items: SharedEntry[]
}
export interface Challenge {
  challengeId: string
  question: string
  captchaEnabled: boolean
}

const files = '/api/materials/files'
const shares = '/api/materials/shares'
const validToken = (token: string) => /^[a-f0-9]{64}$/.test(token)
function check(ok: unknown): asserts ok {
  if (!ok) throw new Error('未收到资料服务确认，请刷新核对后重试')
}
function version(v: VersionInfo) {
  return (
    typeof v?.name === 'string' &&
    Number.isSafeInteger(v.revision) &&
    v.revision > 0 &&
    Number.isSafeInteger(v.byteSize) &&
    v.byteSize > 0
  )
}
function validFile(f: PrivateFile) {
  return (
    version(f) &&
    /^[a-f0-9]{32}$/.test(f.id) &&
    typeof f.trashed === 'boolean' &&
    typeof f.updatedAt === 'string'
  )
}
function versions(id: string) {
  return files + '/' + encodeURIComponent(id) + '/versions'
}
export function versionUrl(f: PrivateFile) {
  return versions(f.id) + '/' + f.revision
}
export async function fetchPrivateFiles(signal?: AbortSignal, id?: string) {
  const {
    data: { data },
  } = await http.get<ApiResponse<PrivateFile[]>>(id ? versions(id) : files, { signal })
  check(Array.isArray(data) && data.every(validFile))
  return data
}
export function privateChanged() {
  window.dispatchEvent(new Event('wao-private-materials-changed'))
}
export async function uploadPrivate(
  file: File,
  signal: AbortSignal,
  onProgress?: (p: { loaded: number; total?: number }) => void,
  current?: PrivateFile,
) {
  const body = new FormData()
  body.append('file', file)
  const {
    data: { data },
  } = await http.post<ApiResponse<PrivateFile>>(current ? versions(current.id) : files, body, {
    params: current ? { expected: current.revision } : undefined,
    signal,
    timeout: 300000,
    onUploadProgress: onProgress,
  })
  check(
    validFile(data) &&
      (!current || (data.id === current.id && data.revision === current.revision + 1)),
  )
  return data
}
export async function trashPrivate(f: PrivateFile) {
  const result = await http.put<ApiResponse<null>>(files + '/' + f.id + '/trash', null, {
    params: { expected: f.revision, trash: !f.trashed },
  })
  check(result.data.code === 0)
  privateChanged()
}
export async function restoreVersion(f: PrivateFile, prior: PrivateFile) {
  const {
    data: { data },
  } = await http.post<ApiResponse<PrivateFile>>(versionUrl(prior) + '/restore', null, {
    params: { expected: f.revision },
  })
  check(validFile(data) && data.id === f.id && data.revision === f.revision + 1)
  privateChanged()
}
export async function fetchShares(fileId?: string, signal?: AbortSignal) {
  const {
    data: { data },
  } = await http.get<ApiResponse<ManagedShare[]>>(shares, { params: { fileId }, signal })
  check(
    Array.isArray(data) &&
      data.every(
        (s) =>
          validToken(s?.token) &&
          typeof s.title === 'string' &&
          typeof s.expiresAt === 'string' &&
          typeof s.revoked === 'boolean' &&
          typeof s.expired === 'boolean',
      ),
  )
  return data
}
export async function createShare(
  title: string,
  days: number,
  followLatest: boolean,
  items: PrivateFile[],
) {
  const {
    data: { data },
  } = await http.post<ApiResponse<{ token: string }>>(shares, {
    title,
    days,
    followLatest,
    items: items.map(({ id, revision }) => ({ id, revision })),
  })
  check(validToken(data?.token))
  return data.token
}
export async function revokeShare(token: string) {
  check(validToken(token))
  const result = await http.delete<ApiResponse<null>>(shares + '/' + token)
  check(result.data.code === 0)
}
function publicPath(token: string, entry?: SharedEntry) {
  check(validToken(token))
  return (
    '/api/share/materials/' + token + (entry ? '/' + entry.position + '/' + entry.revision : '')
  )
}
export async function fetchBundle(token: string, signal: AbortSignal) {
  const {
    data: { data },
  } = await http.get<ApiResponse<Bundle>>(publicPath(token), { signal })
  check(
    typeof data?.title === 'string' &&
      typeof data.expiresAt === 'string' &&
      Array.isArray(data.items) &&
      data.items.length &&
      data.items.every((e) => version(e) && Number.isSafeInteger(e.position)),
  )
  return data
}
export async function challenge(token: string, item: SharedEntry, signal: AbortSignal) {
  const {
    data: { data },
  } = await http.post<ApiResponse<Challenge>>(publicPath(token, item) + '/challenge', null, {
    signal,
  })
  check(data?.challengeId && typeof data.captchaEnabled === 'boolean')
  return data
}
export async function issueTicket(
  token: string,
  item: SharedEntry,
  challengeId: string,
  answer: string,
  signal: AbortSignal,
) {
  const url = publicPath(token, item)
  const {
    data: { data },
  } = await http.post<ApiResponse<{ ticket: string }>>(
    url + '/ticket',
    { challengeId, answer },
    { signal },
  )
  check(data?.ticket)
  return url + '?ticket=' + encodeURIComponent(data.ticket)
}
export async function readMaterial(url: string, byteSize: number, signal: AbortSignal) {
  const response = await http.get<Blob>(url, { responseType: 'blob', signal, timeout: 300000 })
  check(
    response.data instanceof Blob &&
      response.data.size === byteSize &&
      response.data.type.split(';')[0] === 'application/octet-stream',
  )
  return response.data
}
export function saveMaterial(original: Blob, name: string) {
  const url = URL.createObjectURL(original)
  const link = document.createElement('a')
  link.href = url
  link.download = name
  document.body.append(link)
  try {
    link.click()
  } finally {
    link.remove()
    window.setTimeout(() => URL.revokeObjectURL(url), 60000)
  }
}

export async function recentMaterials(signal: AbortSignal, key?: string) {
  const url = '/api/materials/recent'
  const response =
    key === undefined
      ? await http.get<ApiResponse<string[]>>(url, { signal })
      : key
        ? await http.put<ApiResponse<string[]>>(url, { key }, { signal })
        : await http.delete<ApiResponse<null>>(url, { signal })
  check(response.data.code === 0)
  if (key === '') return []
  const items = response.data.data
  check(Array.isArray(items) && items.every((k) => typeof k === 'string'))
  return items
}
