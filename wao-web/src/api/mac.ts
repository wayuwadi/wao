import { http, type ApiResponse } from './http'
import type { AuthSession } from './auth'

const uid = () => crypto.randomUUID().replace(/-/g, '')
const part = 1024 * 1024
async function sha(bytes: ArrayBuffer) {
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
  return Array.from(hash, n => n.toString(16).padStart(2, '0')).join('')
}
interface Library { id: string; title: string; version: string; status: string; shared: boolean; folder: string }
interface Page { items: Library[]; more: boolean; total: number }
interface Receipt { operation: string; id: string; version: string; folder: string; error?: string }

export function macSession(session: AuthSession) {
  const identity = { account: session.accountId, member: session.member.id, device: uid() }
  async function post<T>(path: string, args: object = {}) {
    const { data } = await http.post<ApiResponse<T>>('/api/' + path, { ...identity, ...args }, { timeout: 60000 })
    if (data.code !== 0) throw Error(data.message)
    return data.data
  }
  async function libraries() {
    const known: Record<string, string> = {}
    const rows = new Map<string, Library>()
    for (;;) {
      const page = await post<Page>('sync/pull', { kind: 'kb', known })
      for (const item of page.items) {
        rows.set(item.id, item)
        known[item.id] = item.version
      }
      if (!page.more) return [...rows.values()]
    }
  }
  async function write(value: object, base?: Library) {
    const operation = uid()
    const [receipt] = await post<Receipt[]>('sync/push', { changes: [{ operation, value, base }] })
    if (!receipt || receipt.operation !== operation || receipt.error) throw Error('知识库有变化或无权编辑，请重新检查')
    return receipt
  }
  async function createPair(title: string, partner: string) {
    const item = { kind: 'kb', id: 'local-' + uid(), title, body: '', shared: false }
    const saved = await write(item)
    const base = (await libraries()).find(k => k.id === saved.id)
    if (!base || base.version !== saved.version || base.status !== '仅自己') throw Error('已新建，请在知识库中检查权限')
    await write({ ...base, status: '双人:' + partner }, base)
    const visible = (await libraries()).find(k => k.id === saved.id)
    if (visible?.status !== '双人:' + partner) throw Error('未确认共享，请重新检查')
    return visible
  }
  async function verifyBackup(file: File) {
    const m = /^WAO-([a-f0-9]{32})-\d+-([a-f0-9]{64})\.waobak$/.exec(file.name)
    if (!m || file.size > 64 * part || file.size < 4096) throw Error('请选择不超过 64 MiB 的原始 WAO 加密备份')
    const digest = m[2]
    const source = await file.arrayBuffer()
    if (await sha(source) !== digest) throw Error('文件摘要不匹配')
    const count = Math.ceil(file.size / part)
    for (let index = 0; index < count; index++) {
      const bytes = new Uint8Array(source.slice(index * part, (index + 1) * part))
      let data = ''
      for (let i = 0; i < bytes.length; i += 8192) data += String.fromCharCode(...bytes.subarray(i, i + 8192))
      await post('backups/put', { digest, index, data: btoa(data) })
    }
    if (await post<string>('backups/finish', { digest, index: count - 1 }) !== digest) throw Error('发布失败')
    const copy = new Uint8Array(file.size)
    for (let index = 0; index < count; index++) {
      const bytes = atob(await post<string>('backups/get', { digest, index }))
      copy.set(Uint8Array.from(bytes, c => c.charCodeAt(0)), index * part)
    }
    if (await sha(copy.buffer) !== digest) throw Error('回读校验失败')
    return digest
  }
  return { status: () => post<{ partner: string }>('sync/status'), libraries, createPair, verifyBackup,
    revoke: (base: Library) => write({ ...base, status: '仅自己' }, base),
    backups: () => post<unknown[]>('backups') }
}
