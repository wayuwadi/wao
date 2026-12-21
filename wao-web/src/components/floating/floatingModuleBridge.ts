import { http } from '@/api/http'
import { useSessionStore } from '@/stores/session'
import { useDataStore, type DataDomain } from '@/stores/data'
import type { AuthSession } from '@/api/auth'
import type { AxiosAdapter } from 'axios'

export type FloatingModuleId = 'todo' | 'calendar' | 'vault'

const ALLOWED_FORWARD_HEADERS = new Set([
  'x-wao-account-id',
  'idempotency-key',
  'if-match',
  'if-none-match',
])

export function filterForwardableHeaders(
  raw: unknown,
): Record<string, string> | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const source =
    typeof (raw as { toJSON?: () => Record<string, unknown> }).toJSON === 'function'
      ? (raw as { toJSON: () => Record<string, unknown> }).toJSON()
      : (raw as Record<string, unknown>)
  const out: Record<string, string> = {}
  for (const [key, value] of Object.entries(source)) {
    const lower = key.toLowerCase()
    if (!ALLOWED_FORWARD_HEADERS.has(lower)) continue
    if (typeof value === 'string' && value.length > 0 && value.length <= 256 && !/[\r\n]/.test(value)) {
      out[key] = value
    }
  }
  return Object.keys(out).length ? out : undefined
}

type RequestMessage = {
  type: 'request'
  id: string
  url: string
  method: string
  params?: Record<string, unknown>
  headers?: Record<string, string>
  body?: string
}
type SignalMessage = {
  type: 'ready' | 'failed' | 'dock' | 'hide' | 'context' | 'set_floating'
  floating?: boolean
}
type ResultMessage = { id: string; result?: unknown; error?: string; status?: number }
export type FloatingModuleContext = Pick<AuthSession, 'member' | 'accountId'> & {
  module: FloatingModuleId
  theme?: string
  waoTimeCyber?: boolean
  floating: boolean
}
export type FloatingModuleAction =
  | { type: 'refresh' }
  | { type: 'floating-changed'; floating: boolean }

function hasTraversal(url: string): boolean {
  const lower = url.toLowerCase()
  return lower.includes('..') || lower.includes('%2e') || lower.includes('\\')
}

export function isFloatingModuleApiAllowed(
  module: FloatingModuleId,
  method: string,
  url: string,
): boolean {
  const cleanMethod = method.toLowerCase()
  if (!['get', 'post', 'put', 'patch', 'delete'].includes(cleanMethod)) return false
  if (!url.startsWith('/api/') || hasTraversal(url)) return false
  const path = url.split('?')[0] || ''

  // Shared minimal read-only identity & preference endpoints
  if (
    cleanMethod === 'get' &&
    (path === '/api/auth/session' || path === '/api/members' || path === '/api/org')
  ) {
    return true
  }
  if (
    /^\/api\/preferences(?:\/[\w.-]+)+$/.test(path) &&
    ['get', 'put', 'post'].includes(cleanMethod)
  ) {
    return true
  }

  // Vault stays strictly isolated to /api/vault* plus shared identity/preferences.
  if (module === 'vault') {
    return /^\/api\/vault(?:\/[\w.-]+)*$/.test(path)
  }

  if (module === 'todo') {
    return (
      path === '/api/areas' ||
      /^\/api\/tasks(?:\/[\w.-]+)*$/.test(path) ||
      /^\/api\/projects(?:\/[\w.-]+)*$/.test(path) ||
      /^\/api\/todo(?:\/[\w.-]+)*$/.test(path) ||
      /^\/api\/routines(?:\/[\w.-]+)*$/.test(path) ||
      /^\/api\/focus(?:\/[\w.-]+)*$/.test(path) ||
      /^\/api\/task-[\w-]+(?:\/[\w.-]+)*$/.test(path) ||
      /^\/api\/labels(?:\/[\w.-]+)*$/.test(path) ||
      /^\/api\/tags(?:\/[\w.-]+)*$/.test(path) ||
      /^\/api\/docs(?:\/[\w.-]+)*$/.test(path) ||
      /^\/api\/kbs(?:\/[\w.-]+)*$/.test(path) ||
      /^\/api\/kb-groups(?:\/[\w.-]+)*$/.test(path) ||
      /^\/api\/files(?:\/[\w.-]+)*$/.test(path) ||
      /^\/api\/images(?:\/[\w.-]+)*$/.test(path) ||
      /^\/api\/comments(?:\/[\w.-]+)*$/.test(path)
    )
  }

  if (module === 'calendar') {
    return (
      path === '/api/areas' ||
      /^\/api\/calendar(?:\/[\w.-]+)*$/.test(path) ||
      /^\/api\/agenda(?:\/[\w.-]+)*$/.test(path) ||
      /^\/api\/schedule(?:\/[\w.-]+)*$/.test(path) ||
      /^\/api\/workday-rhythm(?:\/[\w.-]+)*$/.test(path) ||
      /^\/api\/attendance(?:\/[\w.-]+)*$/.test(path) ||
      /^\/api\/routines(?:\/[\w.-]+)*$/.test(path) ||
      /^\/api\/todo(?:\/[\w.-]+)*$/.test(path) ||
      /^\/api\/tasks(?:\/[\w.-]+)*$/.test(path) ||
      /^\/api\/projects(?:\/[\w.-]+)*$/.test(path) ||
      /^\/api\/weather(?:\/[\w.-]+)*$/.test(path) ||
      (cleanMethod === 'get' && (path === '/api/kbs' || path === '/api/kb-groups'))
    )
  }

  return false
}

function domainsForModule(module: FloatingModuleId): DataDomain[] {
  if (module === 'vault') return ['vault']
  return ['tasks', 'projects']
}

export function serveFloatingModuleWindow(
  module: FloatingModuleId,
  token: string,
  initialFloating: boolean,
  onSignal: (signal: SignalMessage) => void,
) {
  const session = useSessionStore()
  const data = useDataStore()
  const owner = session.readOwner
  if (!owner || !session.account) throw Error('请先解锁工作区')

  const channel = new BroadcastChannel(`wao-floating-${module}-${token}`)
  let closed = false
  let currentFloating = initialFloating
  const active = () => !closed && session.readOwner === owner && !!session.account

  channel.onmessage = async ({ data: msg }: MessageEvent<RequestMessage | SignalMessage>) => {
    if (!active()) return
    if (msg.type === 'context') {
      const { id, name, initial, color, role } = session.currentUser
      channel.postMessage({
        id: 'context',
        result: {
          module,
          accountId: session.account!.accountId,
          member: { id, name, initial, color, role },
          theme: document.documentElement.dataset.theme || 'light',
          waoTimeCyber: document.documentElement.dataset.waoTime === 'cyber',
          floating: currentFloating,
        } satisfies FloatingModuleContext,
      })
      return
    }
    if (msg.type === 'request') {
      try {
        if (!isFloatingModuleApiAllowed(module, msg.method, msg.url)) {
          throw Error('当前悬浮窗口无权访问此接口')
        }
        const safeHeaders = filterForwardableHeaders(msg.headers)
        const response = await http.request({
          method: msg.method,
          url: msg.url,
          params: msg.params,
          ...(safeHeaders ? { headers: safeHeaders } : {}),
          data: typeof msg.body === 'string' && msg.body.length > 0 ? JSON.parse(msg.body) : undefined,
          timeout: 60000,
        })
        if (!active()) return
        if (msg.method.toLowerCase() !== 'get') {
          if (module === 'vault') {
            void data.reloadVault().catch(() => {})
          } else {
            void data.hydrate(domainsForModule(module)).catch(() => {})
          }
        }
        try {
          channel.postMessage({ id: msg.id, result: response.data })
        } catch {
          channel.postMessage({
            id: msg.id,
            result: JSON.parse(JSON.stringify(response.data)),
          })
        }
      } catch (error) {
        const cause = error as Error & { status?: number; response?: { status?: number } }
        if (active()) {
          channel.postMessage({
            id: msg.id,
            error: cause.message || '请求失败，请重试',
            status: cause.status ?? cause.response?.status,
          })
        }
      }
      return
    }
    if (msg.type === 'set_floating' && typeof msg.floating === 'boolean') {
      currentFloating = msg.floating
    }
    onSignal(msg)
  }

  return {
    send(action: FloatingModuleAction) {
      if (active()) channel.postMessage(action)
    },
    close() {
      closed = true
      channel.close()
    },
  }
}

export function connectFloatingModuleWindow(
  module: FloatingModuleId,
  token: string,
  handle: (action: FloatingModuleAction) => void,
) {
  const channel = new BroadcastChannel(`wao-floating-${module}-${token}`)
  const pending = new Map<string, (result: ResultMessage) => void>()

  channel.onmessage = ({ data }: MessageEvent<ResultMessage | FloatingModuleAction>) => {
    if ('id' in data) pending.get(data.id)?.(data)
    else handle(data)
  }

  function call<T>(message: RequestMessage | { type: 'context' }): Promise<T> {
    return new Promise((resolve, reject) => {
      const id = message.type === 'context' ? 'context' : message.id
      const timer = window.setTimeout(
        () => finish({ id, error: '工作区未响应，请重试' }),
        id === 'context' ? 10000 : 65000,
      )
      function finish(reply: ResultMessage) {
        clearTimeout(timer)
        pending.delete(id)
        if (reply.error) reject(Object.assign(Error(reply.error), { status: reply.status }))
        else resolve(reply.result as T)
      }
      pending.set(id, finish)
      try {
        channel.postMessage(message)
      } catch {
        finish({ id, error: '无法传递数据，请重试' })
      }
    })
  }

  const adapter: AxiosAdapter = async (config) => {
    const body =
      config.data === undefined || config.data === null
        ? undefined
        : typeof config.data === 'string'
          ? config.data
          : JSON.stringify(config.data)
    const headers = filterForwardableHeaders(config.headers)
    const data = await call({
      type: 'request',
      id: crypto.randomUUID(),
      method: config.method || 'get',
      url: config.url || '',
      params: config.params as Record<string, unknown> | undefined,
      ...(headers ? { headers } : {}),
      body,
    })
    return { config, data, status: 200, statusText: 'OK', headers: {} }
  }

  return {
    adapter,
    context: () => call<FloatingModuleContext>({ type: 'context' }),
    signal(message: SignalMessage) {
      channel.postMessage(message)
    },
    close() {
      channel.close()
      pending.forEach((finish, id) => finish({ id, error: '悬浮窗口已关闭' }))
    },
  }
}
