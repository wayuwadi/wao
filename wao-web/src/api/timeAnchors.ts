import { http, type ApiResponse } from './http'
import { todayIso } from '@/utils/time'
import {
  TIME_ANCHORS_PREFERENCE_KEY,
  defaultTimeAnchorsConfig,
  normalizeTimeAnchorsConfig,
  parseTimeAnchorsConfig,
  serializeTimeAnchorsConfig,
  type TimeAnchorsConfig,
} from '@/utils/timeAnchors'

export interface TimeAnchorsPreferenceResult {
  config: TimeAnchorsConfig
  raw: string
}

export interface TimeAnchorsDraftRecord {
  baseRaw: string
  config: TimeAnchorsConfig
  updatedAt: string
}

export function isTimeAnchorsConflictError(error: unknown): boolean {
  return Boolean(error && typeof error === 'object' && (error as { status?: unknown }).status === 409)
}

export function timeAnchorsDraftKey(memberId: string): string {
  return `wao-time-anchors-draft:${memberId || 'anonymous'}`
}

export function timeAnchorsSnapshotKey(memberId: string): string {
  return `wao-time-anchors-snapshot:${memberId || 'anonymous'}`
}

export function timeAnchorsVisibleKey(memberId: string): string {
  return `wao-calendar-time-anchors-visible:${memberId || 'anonymous'}`
}

export function readTimeAnchorsLocalVisible(memberId: string): boolean {
  try {
    return localStorage.getItem(timeAnchorsVisibleKey(memberId)) !== 'false'
  } catch {
    return true
  }
}

export function writeTimeAnchorsLocalVisible(memberId: string, visible: boolean): void {
  try {
    localStorage.setItem(timeAnchorsVisibleKey(memberId), String(visible))
  } catch {
    /* ignore storage quota errors */
  }
}

export function readTimeAnchorsSnapshot(memberId: string, today = todayIso()): TimeAnchorsPreferenceResult | null {
  try {
    const raw = localStorage.getItem(timeAnchorsSnapshotKey(memberId))
    if (raw == null) return null
    if (raw === '') return { config: defaultTimeAnchorsConfig(), raw: '' }
    const parsed = parseTimeAnchorsConfig(raw, today)
    return parsed ? { config: parsed, raw } : null
  } catch {
    return null
  }
}

export function writeTimeAnchorsSnapshot(memberId: string, raw: string): void {
  try {
    localStorage.setItem(timeAnchorsSnapshotKey(memberId), raw)
  } catch {
    /* ignore storage quota errors */
  }
}

export function readTimeAnchorsDraft(memberId: string, today = todayIso()): TimeAnchorsDraftRecord | null {
  try {
    const raw = localStorage.getItem(timeAnchorsDraftKey(memberId))
    if (!raw) return null
    const parsed = JSON.parse(raw) as { baseRaw?: unknown; config?: unknown; updatedAt?: unknown } | null
    if (!parsed || typeof parsed !== 'object' || typeof parsed.baseRaw !== 'string') return null
    const config = parseTimeAnchorsConfig(JSON.stringify(parsed.config), today)
    if (!config) return null
    return {
      baseRaw: parsed.baseRaw,
      config,
      updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : '',
    }
  } catch {
    return null
  }
}

export function writeTimeAnchorsDraft(memberId: string, draft: TimeAnchorsDraftRecord): void {
  try {
    localStorage.setItem(timeAnchorsDraftKey(memberId), JSON.stringify(draft))
  } catch {
    /* ignore storage quota errors */
  }
}

export function clearTimeAnchorsDraft(memberId: string): void {
  try {
    localStorage.removeItem(timeAnchorsDraftKey(memberId))
  } catch {
    /* ignore storage errors */
  }
}

/** 读取当前登录成员的个人时间锚点配置（返回解析对象与原始版本串供 CAS expected 使用）。 */
export async function fetchTimeAnchorsPreference(today = todayIso()): Promise<TimeAnchorsPreferenceResult> {
  const res = await http.get<ApiResponse<{ value: string }>>(
    `/api/preferences/${TIME_ANCHORS_PREFERENCE_KEY}`,
  )
  const raw = res.data.data?.value ?? ''
  if (!raw) {
    return { config: defaultTimeAnchorsConfig(), raw: '' }
  }
  const parsed = parseTimeAnchorsConfig(raw, today)
  return {
    config: parsed ?? defaultTimeAnchorsConfig(),
    raw,
  }
}

/** 带 expected 乐观锁 CAS 写入个人时间锚点配置；写入前自动按北京时间清理 7 天前过期 dismissed。 */
export async function saveTimeAnchorsPreference(
  config: TimeAnchorsConfig,
  expected: string,
  today = todayIso(),
): Promise<TimeAnchorsPreferenceResult> {
  const normalized = normalizeTimeAnchorsConfig(config, today)
  const value = serializeTimeAnchorsConfig(normalized, today)
  await http.put<ApiResponse<void>>(`/api/preferences/${TIME_ANCHORS_PREFERENCE_KEY}`, {
    value,
    expected,
  })
  return { config: normalized, raw: value }
}
