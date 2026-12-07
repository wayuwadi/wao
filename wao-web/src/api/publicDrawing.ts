import type { SharedDrawing } from './drawingShare'
import type { ApiResponse } from './http'
export type { SharedDrawing } from './drawingShare'

// Public links use no account cookies, session recovery, local cache or cross-origin routing.
async function download(token: string, revision: number, controller: AbortController, full: boolean) {
  const params = new URLSearchParams({ knownRevision: String(revision) })
  if (!full) params.set('preview', 'true')
  const timer = setTimeout(() => controller.abort(), full ? 120_000 : 30_000)
  try {
    const response = await fetch('/api/share/drawings/current?' + params, {
      headers: { 'X-Drawing-Share-Token': token },
      credentials: 'omit', cache: 'no-store', redirect: 'error', referrerPolicy: 'no-referrer',
      signal: controller.signal,
    })
    if (!response.ok) throw Object.assign(new Error('无法读取草图'), { status: response.status })
    const result: ApiResponse<SharedDrawing> = await response.json()
    if (result.code !== 0 || !result.data) throw new Error('无法读取草图')
    return result.data
  } finally {
    clearTimeout(timer)
  }
}

let first: { token: string; controller: AbortController; result: Promise<SharedDrawing> } | undefined

declare global {
  interface Window { waoFirstDrawing?: typeof first }
}

export function preloadDrawing() {
  if (window.waoFirstDrawing) return
  const token = location.hash.slice(1)
  if (document.hidden || !/^ds_[A-Za-z0-9_-]{43}$/.test(token)) return
  const controller = new AbortController()
  const result = download(token, 0, controller, false)
  void result.catch(() => {}) // The view consumes the same rejection after its code arrives.
  const pending = { token, controller, result }
  first = pending
  setTimeout(() => {
    if (first === pending) {
      first = undefined
      controller.abort()
    }
  }, 5000)
}

export async function readSharedDrawing(token: string, revision: number, signal: AbortSignal, full = false) {
  const pending = window.waoFirstDrawing ?? first
  delete window.waoFirstDrawing
  first = undefined
  const reuse = pending?.token === token && !revision && !full
  if (!reuse) pending?.controller.abort()
  const controller = reuse ? pending.controller : new AbortController()
  const cancel = () => controller.abort()
  signal.addEventListener('abort', cancel, { once: true })
  try {
    return await (reuse ? pending.result : download(token, revision, controller, full))
  } finally {
    signal.removeEventListener('abort', cancel)
  }
}
