import { http, type ApiResponse } from './http'

export type Activity = 'WAO' | 'COMPUTER' | 'MOBILE' | 'IDLE' | 'AWAY' | 'ONLINE' | 'OFFLINE'
export type PresenceMode = 'FULL' | 'WAO' | 'ONLINE' | 'HIDDEN'
export type PresencePlatform = 'ios' | 'android' | 'mac' | 'windows' | 'web'

export interface PresencePolicy {
  mode: PresenceMode
  revision: string
}

export interface DevicePresence {
  deviceId: string
  platform: PresencePlatform
  label: string
  activity: Activity
  onlineSince: string | null
  lastSeenAt: string | null
}

export interface MemberPresence {
  memberId: string
  online: boolean
  activity: Activity
  devices: DevicePresence[]
  onlineSince: string | null
  previousOnlineAt: string | null
  lastOnlineAt: string | null
  lastPlatform: PresencePlatform | null
}

export interface PresenceChangedEvent {
  memberId: string
  hidden: boolean
  presence: MemberPresence | null
  version: number
}

export interface PresenceClientMeta {
  deviceId?: string
  platform?: PresencePlatform
}

export interface OfflinePresencePayload {
  member: string
  window?: string
  deviceId?: string
  platform?: PresencePlatform
  reason?: string
}

const path = '/api/conversations/presence'
const offlinePath = '/api/conversations/presence/offline'
type Response = ApiResponse<PresencePolicy>

export async function readPresence() {
  return (await http.get<Response>(path)).data.data
}

export async function changePresence(member: string, mode: PresenceMode, revision: string) {
  return (await http.put<Response>(path, { member, mode, revision })).data.data
}

export async function reportPresence(
  member: string,
  window: string,
  state: Activity,
  revision: string,
  meta?: PresenceClientMeta,
) {
  const headers: Record<string, string> = { 'X-WAO-Window-Id': window }
  if (meta?.deviceId) headers['X-WAO-Device-Id'] = meta.deviceId
  if (meta?.platform) headers['X-WAO-Client-Platform'] = meta.platform
  const payload = {
    member,
    window,
    state,
    revision,
    ...(meta?.deviceId ? { deviceId: meta.deviceId } : {}),
    ...(meta?.platform ? { platform: meta.platform } : {}),
  }
  return (await http.post<Response>(path, payload, { headers })).data.data
}

/**
 * 显式上报离线：
 * - 页面卸载（pagehide / beforeunload）优先使用 fetch(..., { keepalive: true, credentials: 'include' })
 *   以携带完整 JSON 与 X-WAO-* 请求头，失败或不支持时自动降级到 navigator.sendBeacon；
 * - 切后台超时等常规场景走标准 http.post。
 */
export async function reportPresenceOffline(
  payload: OfflinePresencePayload,
  options: { beacon?: boolean } = {},
): Promise<void> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' }
  if (payload.deviceId) headers['X-WAO-Device-Id'] = payload.deviceId
  if (payload.platform) headers['X-WAO-Client-Platform'] = payload.platform
  if (payload.window) headers['X-WAO-Window-Id'] = payload.window
  const serialized = JSON.stringify(payload)

  if (options.beacon) {
    if (typeof fetch === 'function') {
      try {
        void fetch(offlinePath, {
          method: 'POST',
          credentials: 'include',
          keepalive: true,
          headers,
          body: serialized,
        }).catch(() => {})
        return
      } catch {
        /* 同步异常时回落到 sendBeacon。 */
      }
    }
    if (typeof navigator !== 'undefined' && typeof navigator.sendBeacon === 'function') {
      try {
        const blob = new Blob([serialized], { type: 'application/json' })
        navigator.sendBeacon(offlinePath, blob)
      } catch {
        /* 页面卸载阶段忽略信标异常。 */
      }
    }
    return
  }

  try {
    await http.post<ApiResponse<null>>(offlinePath, payload, { headers })
  } catch {
    /* 离线信标失败时仍由服务端 TTL 兜底淘汰。 */
  }
}
