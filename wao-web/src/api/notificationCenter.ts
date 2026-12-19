import { http, type ApiResponse } from './http'

export type NotificationEventType = 'TASK_CREATED' | 'TASK_COMPLETED' | 'AI_RUN' | 'LOGIN' | 'INTERNAL'

export interface NotificationEvent {
  id: string
  type: NotificationEventType
  title: string
  detail: string
  actorName: string | null
  occurredAt: string
  targetPath: string | null
  severity: 'INFO' | 'SUCCESS' | 'WARNING'
}

export interface MemberLoginUsage {
  memberId: string
  memberName: string
  color: string
  count7Days: number
  count30Days: number
  lastLoginAt: string | null
}

export interface NotificationCenterSnapshot {
  events: NotificationEvent[]
  loginUsage: MemberLoginUsage[]
  unreadCount: number
  readAt: string | null
}

let notificationCenterEtag = ''

function responseEtag(headers: unknown): string | undefined {
  if (!headers || typeof headers !== 'object') return undefined
  const record = headers as Record<string, unknown> & { get?: (key: string) => unknown }
  const raw = typeof record.get === 'function' ? record.get('etag') : (record.etag ?? record.ETag)
  return typeof raw === 'string' && raw.trim() ? raw.trim() : undefined
}

export function resetNotificationCenterEtag() {
  notificationCenterEtag = ''
}

export async function fetchNotificationCenter(conditional = false): Promise<NotificationCenterSnapshot | null> {
  const etag = conditional ? notificationCenterEtag : ''
  const response = await http.get<ApiResponse<NotificationCenterSnapshot>>(
    '/api/notification-center',
    {
      params: { includeInternal: true },
      headers: etag ? { 'If-None-Match': etag } : undefined,
      validateStatus: (status) => (status >= 200 && status < 300) || status === 304,
    },
  )
  const nextEtag = responseEtag(response.headers)
  if (nextEtag) notificationCenterEtag = nextEtag
  if (response.status === 304) return null
  return response.data.data
}

export async function markNotificationCenterRead() {
  notificationCenterEtag = ''
  const response = await http.put<ApiResponse<string>>('/api/notification-center/read')
  return response.data.data
}
