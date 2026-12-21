import { http } from '@/api/http'
import { useSessionStore } from '@/stores/session'
import { useDataStore } from '@/stores/data'
import type { AuthSession } from '@/api/auth'
import type { AxiosAdapter } from 'axios'

type Request = {
  type: 'request'
  id: string
  url: string
  method: string
  body?: string | File
  revision?: number
}
type Capture = { type: 'capture'; id: string }
type Result = { id: string; result?: unknown; error?: string; status?: number }
type Context = Pick<AuthSession, 'member' | 'accountId'> & { drawing?: string; sidebar?: boolean }
type Signal = { type: 'ready' | 'failed' | 'dock' | 'context' }
export type DrawingRevisionSync = Record<string, { revision: number; syncedFromRevision?: number }>
export type DrawingAction =
  | { type: 'show' | 'new' | 'close' | 'retry'; drawing?: string }
  | { type: 'revisions'; revisions: DrawingRevisionSync }

// Keep the vault, offline write queue and the network session in the main window.
// Never forward an arbitrary Axios configuration or accept a URL outside drawing operations.
async function requestDrawing({ method, url, body, revision }: Request, active: () => boolean) {
  if (method === 'post' && url === '/api/reference-images' && body instanceof File) {
    const form = new FormData()
    form.append('file', body)
    return (await http.post(url, form)).data
  }
  if (method === 'delete' && /^\/api\/docs\/[\w-]+$/.test(url)) {
    const docId = url.slice('/api/docs/'.length)
    const { fetchDrawings } = await import('@/api/drawings')
    if (!(await fetchDrawings()).some(file => file.docId === docId) || !active()) throw Error('关联画板已失效')
    await useDataStore().deleteDoc(docId, { requirePersisted: true })
    return { code: 0, data: null }
  }
  const permitted = /^\/api\/drawings(?:\/[\w-]+)*$/.test(url)
    || (method === 'get' && url === '/api/trash?type=drawing')
    || (method === 'post' && /^\/api\/trash\/drawing\/[\w-]+\/restore$/.test(url))
  if (!permitted || !['get', 'post', 'put', 'patch', 'delete'].includes(method)) throw Error('草图窗口无权访问此资源')
  const params = typeof revision === 'number' ? { knownRevision: revision } : undefined
  return (await http.request({ method, url, params, data: typeof body === 'string' ? JSON.parse(body) : undefined, timeout: 120000 })).data
}

export function serveDrawingWindow(token: string, initial: Pick<Context, 'drawing' | 'sidebar'>,
  signal: (event: Signal['type']) => void) {
  const session = useSessionStore()
  const owner = session.readOwner
  if (!owner) throw Error('请先解锁工作区')
  const channel = new BroadcastChannel('wao-drawings-' + token)
  let closed = false
  const active = () => !closed && session.readOwner === owner
  channel.onmessage = async ({ data }: MessageEvent<Request | Capture | Signal>) => {
    if (!active()) return
    if (data.type === 'context') {
      const { id, name, initial: letter, color, role } = session.currentUser
      channel.postMessage({ id: 'context', result: { ...initial, accountId: session.account!.accountId,
        member: { id, name, initial: letter, color, role } } })
    } else if (data.type === 'request' || data.type === 'capture') {
      try {
        const result = data.type === 'capture'
          ? await window.waoDesktop?.startScreenshot?.({ target: 'return', filename: '截图.png' })
          : await requestDrawing(data, active)
        if (!active()) return
        try { channel.postMessage({ id: data.id, result }) }
        catch { channel.postMessage({ id: data.id, result: JSON.parse(JSON.stringify(result)) }) }
      } catch (error) {
        const cause = error as Error & { status?: number; response?: { status?: number } }
        if (active()) channel.postMessage({ id: data.id, error: cause.message || '草图操作失败', status: cause.status ?? cause.response?.status })
      }
    } else signal(data.type)
  }
  const onRevisions = (event: Event) => {
    if (!active()) return
    const revisions = (event as CustomEvent<DrawingRevisionSync>).detail
    if (revisions && typeof revisions === 'object') {
      channel.postMessage({ type: 'revisions', revisions })
    }
  }
  window.addEventListener('wao-drawing-revisions', onRevisions)
  return {
    send(action: DrawingAction) { if (active()) channel.postMessage(action) },
    close() {
      closed = true
      window.removeEventListener('wao-drawing-revisions', onRevisions)
      channel.close()
    },
  }
}

export function connectDrawingWindow(token: string, handle: (action: DrawingAction) => void) {
  const channel = new BroadcastChannel('wao-drawings-' + token)
  const pending = new Map<string, (result: Result) => void>()
  channel.onmessage = ({ data }: MessageEvent<Result | DrawingAction>) => {
    if ('id' in data) pending.get(data.id)?.(data)
    else handle(data)
  }
  function call<T>(message: Request | Capture | { type: 'context' }): Promise<T> {
    return new Promise((resolve, reject) => {
      const id = message.type === 'context' ? 'context' : message.id
      const timer = window.setTimeout(() => finish({ id, error: '工作区未响应，请重试' }), id === 'context' ? 10000 : 130000)
      function finish(reply: Result) {
        clearTimeout(timer)
        pending.delete(id)
        if (reply.error) reject(Object.assign(Error(reply.error), { status: reply.status }))
        else resolve(reply.result as T)
      }
      pending.set(id, finish)
      try { channel.postMessage(message) }
      catch { finish({ id, error: '无法传递草图内容' }) }
    })
  }
  const adapter: AxiosAdapter = async config => {
    const data = await call({ type: 'request', id: crypto.randomUUID(), method: config.method || 'get',
      url: config.url || '', revision: config.params?.knownRevision,
      body: config.data instanceof FormData ? config.data.get('file') : config.data })
    return { config, data, status: 200, statusText: 'OK', headers: {} }
  }
  return {
    adapter,
    capture: () => call<File | null>({ type: 'capture', id: crypto.randomUUID() }),
    context: () => call<Context>({ type: 'context' }),
    signal(type: 'ready' | 'dock') { channel.postMessage({ type }) },
    close() {
      channel.close()
      pending.forEach((finish, id) => finish({ id, error: '草图窗口已关闭' }))
    },
  }
}
