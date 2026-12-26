import { clockTime, parseTimestamp, relativeTime } from './time'
import type { Activity, DevicePresence, MemberPresence, PresencePlatform } from '@/api/presence'

const DEVICE_ID_STORAGE_KEY = 'wao.presence.device-id.v1'
let fallbackDeviceId = ''

export function isDesktopClientEnvironment(): boolean {
  if (typeof window === 'undefined') return false
  const protocol = window.location?.protocol ?? ''
  if (protocol === 'tauri:' || protocol === 'wao:' || protocol === 'waochat:') return true
  const w = window as unknown as Record<string, unknown>
  return (
    typeof w.waoDesktopIdleSeconds === 'function' ||
    Boolean(w.waoDesktop) ||
    Boolean(w.__TAURI__) ||
    Boolean(w.__TAURI_INTERNALS__)
  )
}

export function detectClientPlatform(): PresencePlatform {
  if (typeof window === 'undefined') return 'web'
  if (isDesktopClientEnvironment()) {
    const ua = (typeof navigator !== 'undefined' ? navigator.userAgent : '') || ''
    const navPlatform = (typeof navigator !== 'undefined' ? navigator.platform : '') || ''
    const combined = `${ua} ${navPlatform}`.toLowerCase()
    if (combined.includes('win')) return 'windows'
    return 'mac'
  }
  return 'web'
}

function randomId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID()
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}

/**
 * 按浏览器/桌面端实例持久化稳定 deviceId（localStorage）：
 * - 同浏览器多标签页共享同一 deviceId，服务端按 (deviceId, window) 追踪并聚合为单条设备展示，避免重复条目；
 * - 每个标签页独立携带 per-tab window UUID，关闭单个标签页只注销该 window 槽位，不误踢其他标签页离线。
 */
export function getPresenceDeviceId(): string {
  const platform = detectClientPlatform()
  if (typeof localStorage !== 'undefined') {
    try {
      const existing = localStorage.getItem(DEVICE_ID_STORAGE_KEY)?.trim()
      if (existing && /^[A-Za-z0-9._:-]{6,64}$/.test(existing)) {
        return existing
      }
      const created = `${platform}-${randomId()}`.slice(0, 64)
      localStorage.setItem(DEVICE_ID_STORAGE_KEY, created)
      return created
    } catch {
      /* 隐私模式或受限环境退回内存级实例 ID。 */
    }
  }
  if (!fallbackDeviceId) {
    fallbackDeviceId = `${platform}-${randomId()}`.slice(0, 64)
  }
  return fallbackDeviceId
}

export function presenceRequestHeaders(windowId?: string): Record<string, string> {
  const headers: Record<string, string> = {
    'X-WAO-Device-Id': getPresenceDeviceId(),
    'X-WAO-Client-Platform': detectClientPlatform(),
  }
  if (windowId) {
    headers['X-WAO-Window-Id'] = windowId
  }
  return headers
}

export function platformShortLabel(platform?: PresencePlatform | null): string {
  switch (platform) {
    case 'ios':
    case 'android':
      return '手机'
    case 'mac':
    case 'windows':
      return '电脑'
    case 'web':
      return '网页'
    default:
      return ''
  }
}

export function platformFullLabel(platform?: PresencePlatform | null): string {
  switch (platform) {
    case 'ios':
      return 'iOS 手机'
    case 'android':
      return 'Android 手机'
    case 'mac':
      return 'Mac 电脑'
    case 'windows':
      return 'Windows 电脑'
    case 'web':
      return '网页'
    default:
      return '未知设备'
  }
}

export function platformIcon(platform?: PresencePlatform | null): string {
  switch (platform) {
    case 'ios':
    case 'android':
      return 'ri-smartphone-line'
    case 'mac':
    case 'windows':
      return 'ri-computer-line'
    case 'web':
      return 'ri-global-line'
    default:
      return 'ri-device-line'
  }
}

export function activityShortLabel(activity?: Activity | null): string {
  switch (activity) {
    case 'WAO':
      return '正在使用 WAO'
    case 'COMPUTER':
      return '电脑活跃'
    case 'MOBILE':
      return '手机前台'
    case 'IDLE':
      return '暂时空闲'
    case 'AWAY':
      return '已离开'
    case 'ONLINE':
      return '在线'
    case 'OFFLINE':
      return '离线'
    default:
      return '在线'
  }
}

export function summarizeOnlineDevices(
  devices?: readonly DevicePresence[] | null,
  fallbackActivity?: Activity,
): string {
  const categories: string[] = []
  if (devices && devices.length > 0) {
    for (const dev of devices) {
      const short = platformShortLabel(dev.platform)
      if (short && !categories.includes(short)) {
        categories.push(short)
      }
    }
  }
  if (categories.length > 0) {
    return `${categories.join(' · ')}在线`
  }
  if (fallbackActivity === 'MOBILE') return '手机在线'
  if (fallbackActivity === 'COMPUTER' || fallbackActivity === 'IDLE' || fallbackActivity === 'AWAY') {
    return '电脑在线'
  }
  return '在线'
}

export function formatPresenceClock(iso?: string | null, now: Date = new Date()): string {
  if (!iso) return ''
  const parsed = parseTimestamp(iso)
  if (!parsed) return ''
  const sameDay =
    parsed.getFullYear() === now.getFullYear() &&
    parsed.getMonth() === now.getMonth() &&
    parsed.getDate() === now.getDate()
  if (sameDay) return clockTime(parsed)
  const yesterday = new Date(now)
  yesterday.setDate(now.getDate() - 1)
  const isYesterday =
    parsed.getFullYear() === yesterday.getFullYear() &&
    parsed.getMonth() === yesterday.getMonth() &&
    parsed.getDate() === yesterday.getDate()
  if (isYesterday) return `昨天 ${clockTime(parsed)}`
  if (parsed.getFullYear() === now.getFullYear()) {
    return `${parsed.getMonth() + 1}/${parsed.getDate()} ${clockTime(parsed)}`
  }
  return `${parsed.getFullYear()}/${parsed.getMonth() + 1}/${parsed.getDate()} ${clockTime(parsed)}`
}

export function formatPresenceDetailTime(iso?: string | null, now: Date = new Date()): string {
  if (!iso) return '暂无记录'
  const parsed = parseTimestamp(iso)
  if (!parsed) return '暂无记录'
  const sameDay =
    parsed.getFullYear() === now.getFullYear() &&
    parsed.getMonth() === now.getMonth() &&
    parsed.getDate() === now.getDate()
  if (sameDay) return `今天 ${clockTime(parsed)}`
  const yesterday = new Date(now)
  yesterday.setDate(now.getDate() - 1)
  const isYesterday =
    parsed.getFullYear() === yesterday.getFullYear() &&
    parsed.getMonth() === yesterday.getMonth() &&
    parsed.getDate() === yesterday.getDate()
  if (isYesterday) return `昨天 ${clockTime(parsed)}`
  if (parsed.getFullYear() === now.getFullYear()) {
    return `${parsed.getMonth() + 1}月${parsed.getDate()}日 ${clockTime(parsed)}`
  }
  return `${parsed.getFullYear()}年${parsed.getMonth() + 1}月${parsed.getDate()}日 ${clockTime(parsed)}`
}

export function formatPresenceRelative(iso?: string | null, now: Date = new Date()): string {
  if (!iso) return ''
  const parsed = parseTimestamp(iso)
  if (!parsed) return ''
  return relativeTime(iso, now)
}

export interface PresenceHeaderSummary {
  status: 'online' | 'offline' | 'unknown'
  primaryText: string
  secondaryText: string
  compactOfflineText: string
  tooltip: string
}

export function formatPresenceHeaderSummary(
  presence?: MemberPresence | null,
  fallbackActivity?: Activity,
  now: Date = new Date(),
): PresenceHeaderSummary {
  const isOnline = presence ? presence.online : Boolean(fallbackActivity && fallbackActivity !== 'OFFLINE')
  const isOffline = presence ? !presence.online : fallbackActivity === 'OFFLINE'

  if (isOnline) {
    const primaryText = summarizeOnlineDevices(presence?.devices, presence?.activity ?? fallbackActivity)
    const sinceClock = formatPresenceClock(presence?.onlineSince, now)
    const secondaryText = sinceClock ? `${sinceClock} 上线` : ''
    const parts = [primaryText]
    if (presence?.onlineSince) parts.push(`本次上线 ${formatPresenceDetailTime(presence.onlineSince, now)}`)
    if (presence?.previousOnlineAt) parts.push(`上次在线 ${formatPresenceDetailTime(presence.previousOnlineAt, now)}`)
    return {
      status: 'online',
      primaryText,
      secondaryText,
      compactOfflineText: '',
      tooltip: parts.join(' · '),
    }
  }

  if (isOffline) {
    const rel = formatPresenceRelative(presence?.lastOnlineAt, now)
    const lastPlatformShort = platformShortLabel(presence?.lastPlatform)
    const secondaryText = rel ? `上次在线 ${rel}` : ''
    const compactOfflineText = rel ? `离线 · ${rel}` : '离线'
    const parts = ['离线']
    if (presence?.lastOnlineAt) {
      parts.push(`最后在线 ${formatPresenceDetailTime(presence.lastOnlineAt, now)}`)
    }
    if (lastPlatformShort) {
      parts.push(`最后设备 ${platformFullLabel(presence?.lastPlatform)}`)
    }
    return {
      status: 'offline',
      primaryText: '离线',
      secondaryText,
      compactOfflineText,
      tooltip: parts.join(' · '),
    }
  }

  return {
    status: 'unknown',
    primaryText: '状态未知',
    secondaryText: '',
    compactOfflineText: '状态未知',
    tooltip: '暂未收到可共享的在线状态',
  }
}
