import { computed, getCurrentScope, onScopeDispose, ref } from 'vue'
import {
  fetchAutoEvolveCurrent,
  fetchAutoEvolveRuns,
  startAutoEvolveRun,
  stopAutoEvolveRun,
  type AutoEvolveConcurrency,
  type AutoEvolveCurrentResponse,
  type AutoEvolveLaneId,
  type AutoEvolveLaneMode,
  type AutoEvolveLaneStatus,
  type AutoEvolveQuotaHint,
  type AutoEvolveRun,
  type AutoEvolveScope,
  type AutoEvolveStatus,
  type StartAutoEvolvePayload,
} from '@/api/autoEvolve'
import { connectConversationEvents } from '@/api/conversationEvents'

export const AUTO_EVOLVE_GUARDRAILS = [
  '仅限个人 WAO',
  '必过单测与视觉门禁',
  '截止前 20–30 分钟自动收口',
  '随时一键急停与自动战报',
] as const

export const AUTO_EVOLVE_SCOPE_OPTIONS: Array<{ value: AutoEvolveScope; label: string; hint: string }> = [
  { value: 'all', label: 'WAO 全端（PC + iOS）', hint: '全仓库个人域协同演进' },
  { value: 'pc', label: '仅 PC', hint: 'wao-server / wao-web / Mac 客户端' },
  { value: 'ios', label: '仅 iOS', hint: 'wao-ios 浅色锁定与 5 Tab 护栏内' },
  { value: 'polish', label: '仅体验抛光与 Bug 清零', hint: '聚焦达芬奇留档 P1/P2 与测试债' },
]

export const AUTO_EVOLVE_CONCURRENCY_OPTIONS: Array<{
  value: AutoEvolveConcurrency
  label: string
  shortLabel: string
}> = [
  { value: 1, label: '1 单线稳健', shortLabel: '1 线程' },
  { value: 2, label: '2 双线均衡', shortLabel: '2 线程' },
  { value: 4, label: '4 四线加速', shortLabel: '4 线程' },
  { value: 6, label: '6 六线满载', shortLabel: '6 线程' },
]

export const AUTO_EVOLVE_LANE_MODE_OPTIONS: Array<{
  value: AutoEvolveLaneMode
  label: string
}> = [
  { value: 'auto', label: '智能自动分轨' },
  { value: 'custom', label: '自选方向' },
]

export const AUTO_EVOLVE_LANE_OPTIONS: Array<{
  id: AutoEvolveLaneId
  label: string
  exclusivePaths: string[]
}> = [
  {
    id: 'web_ux',
    label: 'Web 体验与减噪',
    exclusivePaths: ['wao-web/src/components/', 'wao-web/src/views/'],
  },
  {
    id: 'perf_stability',
    label: '性能与稳定性',
    exclusivePaths: ['wao-web/src/composables/', 'wao-web/src/utils/', 'wao-web/src/__tests__/perf*'],
  },
  {
    id: 'ios_native',
    label: 'iOS 原生端',
    exclusivePaths: ['wao-ios/'],
  },
  {
    id: 'mac_desktop',
    label: 'Mac 桌面端',
    exclusivePaths: ['wao-client/'],
  },
  {
    id: 'server_sync',
    label: '服务端与同步',
    exclusivePaths: ['wao-server/', 'docs/api.md'],
  },
  {
    id: 'knowledge_tools',
    label: '知识库与效率工具',
    exclusivePaths: [
      'wao-web/src/views/Knowledge*',
      'wao-web/src/views/Notes*',
      'wao-web/src/views/Todo*',
      'wao-web/src/components/knowledge/',
      'wao-web/src/components/notes/',
      'wao-web/src/components/todo/',
    ],
  },
]

const VALID_CONCURRENCIES = new Set<number>([1, 2, 4, 6])
const VALID_LANE_IDS = new Set<AutoEvolveLaneId>(AUTO_EVOLVE_LANE_OPTIONS.map((item) => item.id))

export function normalizeAutoEvolveConcurrency(raw: unknown): AutoEvolveConcurrency {
  const num = Number(raw)
  if (VALID_CONCURRENCIES.has(num)) return num as AutoEvolveConcurrency
  return 2
}

export function normalizeAutoEvolveLaneMode(raw: unknown): AutoEvolveLaneMode {
  return raw === 'custom' ? 'custom' : 'auto'
}

export function normalizeAutoEvolveLanes(raw: unknown): AutoEvolveLaneId[] {
  if (!Array.isArray(raw)) return []
  const seen = new Set<AutoEvolveLaneId>()
  const result: AutoEvolveLaneId[] = []
  for (const item of raw) {
    if (typeof item === 'string' && VALID_LANE_IDS.has(item as AutoEvolveLaneId)) {
      const id = item as AutoEvolveLaneId
      if (!seen.has(id)) {
        seen.add(id)
        result.push(id)
      }
    }
  }
  return result
}

export function resolveAutoEvolveAutoLanes(concurrency: AutoEvolveConcurrency): AutoEvolveLaneId[] {
  switch (concurrency) {
    case 1:
      return ['web_ux']
    case 2:
      return ['web_ux', 'ios_native']
    case 4:
      return ['web_ux', 'perf_stability', 'ios_native', 'mac_desktop']
    case 6:
      return ['web_ux', 'perf_stability', 'ios_native', 'mac_desktop', 'server_sync', 'knowledge_tools']
  }
}

export function formatAutoEvolveLaneLabel(laneId: AutoEvolveLaneId | string): string {
  return AUTO_EVOLVE_LANE_OPTIONS.find((item) => item.id === laneId)?.label ?? String(laneId)
}

export function formatAutoEvolveLaneStatusLabel(status: AutoEvolveLaneStatus | string): string {
  switch (status) {
    case 'QUEUED':
      return '排队中'
    case 'RUNNING':
      return '运行中'
    case 'STOPPING':
      return '收口中'
    case 'STOPPED':
      return '已停止'
    case 'COMPLETED':
      return '已完成'
    case 'FAILED':
      return '异常中止'
    default:
      return status || '未知'
  }
}

export function isTerminalAutoEvolveLaneStatus(status: AutoEvolveLaneStatus | string): boolean {
  return status === 'STOPPED' || status === 'COMPLETED' || status === 'FAILED'
}

export function formatAutoEvolveConcurrencySummary(
  maxConcurrency: number | null | undefined,
  laneMode: AutoEvolveLaneMode | string | null | undefined,
  lanes?: AutoEvolveLaneId[] | null,
): string {
  const normalizedConcurrency = normalizeAutoEvolveConcurrency(maxConcurrency)
  const normalizedMode = normalizeAutoEvolveLaneMode(laneMode)
  const normalizedLanes = normalizeAutoEvolveLanes(lanes)
  if (normalizedMode === 'custom' && normalizedLanes.length > 0) {
    const effective = Math.min(normalizedConcurrency, normalizedLanes.length)
    return `${effective} 线程 · 自选 ${normalizedLanes.length} 方向`
  }
  return `${normalizedConcurrency} 线程 · 智能分轨`
}

export function formatAutoEvolveStopReason(reason: string | null | undefined): string {
  switch (reason) {
    case 'MANUAL_STOP':
      return '手动一键急停'
    case 'DEADLINE_REACHED':
      return '到达截止时刻自动收口'
    case 'MAX_ROUNDS_REACHED':
      return '达到最大演进轮次'
    case 'QUOTA_FLOOR_REACHED':
      return '触及剩余额度保护底线'
    case 'ORCA_OFFLINE':
      return '本机 Orca 桌面端离线'
    default:
      return reason || ''
  }
}

export function formatAutoEvolveScope(scope: AutoEvolveScope | string): string {
  return AUTO_EVOLVE_SCOPE_OPTIONS.find((item) => item.value === scope)?.label ?? 'WAO 全端（PC + iOS）'
}

export function formatAutoEvolveEventStage(stage: string | null | undefined): string {
  const clean = (stage ?? '').trim()
  if (!clean) return '进度更新'
  const roundMatch = clean.match(/^ROUND_(\d+)$/i)
  if (roundMatch) return `第 ${roundMatch[1]} 轮`
  switch (clean.toUpperCase()) {
    case 'STARTED':
      return '已启动'
    case 'HEARTBEAT':
      return '心跳上报'
    case 'STOPPING':
      return '正在停止'
    case 'STOPPED':
      return '已停止'
    case 'COMPLETED':
      return '已完成'
    case 'FAILED':
      return '异常中止'
    case 'MANUAL_STOP':
      return '一键急停'
    case 'DEADLINE_REACHED':
      return '到时收口'
    case 'MAX_ROUNDS_REACHED':
      return '满轮收口'
    case 'QUOTA_FLOOR_REACHED':
      return '额度刹车'
    case 'ORCA_OFFLINE':
      return '桌面离线'
    case 'BRAKE_STATUS':
      return '状态刹车'
    default:
      return clean
  }
}

export function parseAutoEvolveTime(raw: string | null | undefined): number {
  if (!raw) return Number.NaN
  const normalized = /(?:Z|[+-]\d{2}:\d{2})$/.test(raw) ? raw : `${raw}+08:00`
  return Date.parse(normalized)
}

export function formatRemainingShort(stopAt: string | null | undefined, nowMs: number): string {
  const end = parseAutoEvolveTime(stopAt)
  if (!Number.isFinite(end)) return '--'
  const diffMin = Math.max(0, Math.ceil((end - nowMs) / 60_000))
  if (diffMin >= 60) {
    const h = Math.floor(diffMin / 60)
    const m = diffMin % 60
    return m > 0 ? `${h}h${m}m` : `${h}h`
  }
  return `${diffMin}m`
}

export function formatQuotaResetCountdown(resetAtSec: number | null | undefined, nowMs: number): string {
  if (resetAtSec === null || resetAtSec === undefined || !Number.isFinite(resetAtSec) || resetAtSec <= 0) {
    return ''
  }
  const targetMs = resetAtSec * 1000
  const diffMs = targetMs - nowMs
  if (diffMs <= 0) return '即将刷新'

  const nowDate = new Date(nowMs)
  const targetDate = new Date(targetMs)
  const pad = (n: number) => String(n).padStart(2, '0')
  const hhmm = `${pad(targetDate.getHours())}:${pad(targetDate.getMinutes())}`

  const startOfToday = new Date(nowDate.getFullYear(), nowDate.getMonth(), nowDate.getDate()).getTime()
  const startOfTarget = new Date(targetDate.getFullYear(), targetDate.getMonth(), targetDate.getDate()).getTime()
  const dayDiff = Math.round((startOfTarget - startOfToday) / 86_400_000)

  let whenLabel: string
  if (dayDiff === 0) {
    whenLabel = targetDate.getHours() >= 18 ? `今晚 ${hhmm}` : `今日 ${hhmm}`
  } else if (dayDiff === 1) {
    whenLabel = targetDate.getHours() < 12 ? `明早 ${hhmm}` : `明日 ${hhmm}`
  } else {
    whenLabel = `${pad(targetDate.getMonth() + 1)}-${pad(targetDate.getDate())} ${hhmm}`
  }

  const totalMin = Math.max(1, Math.ceil(diffMs / 60_000))
  let remainLabel: string
  if (totalMin >= 24 * 60) {
    const days = Math.floor(totalMin / (24 * 60))
    const hours = Math.floor((totalMin % (24 * 60)) / 60)
    remainLabel = hours > 0 ? `${days}d ${hours}h` : `${days}d`
  } else if (totalMin >= 60) {
    const hours = Math.floor(totalMin / 60)
    const mins = totalMin % 60
    remainLabel = mins > 0 ? `${hours}h ${mins}m` : `${hours}h`
  } else {
    remainLabel = `${totalMin}m`
  }

  return `${whenLabel} 刷新 · 剩 ${remainLabel}`
}

export function formatQuotaResetClock(resetAtSec: number | null | undefined, nowMs: number): string {
  if (resetAtSec === null || resetAtSec === undefined || !Number.isFinite(resetAtSec) || resetAtSec <= 0) {
    return ''
  }
  const targetMs = resetAtSec * 1000
  if (targetMs - nowMs <= 0) return '即将刷新'

  const nowDate = new Date(nowMs)
  const targetDate = new Date(targetMs)
  const pad = (n: number) => String(n).padStart(2, '0')
  const hhmm = `${pad(targetDate.getHours())}:${pad(targetDate.getMinutes())}`

  const startOfToday = new Date(nowDate.getFullYear(), nowDate.getMonth(), nowDate.getDate()).getTime()
  const startOfTarget = new Date(targetDate.getFullYear(), targetDate.getMonth(), targetDate.getDate()).getTime()
  const dayDiff = Math.round((startOfTarget - startOfToday) / 86_400_000)

  if (dayDiff === 0) {
    return targetDate.getHours() >= 18 ? `今晚 ${hhmm} 刷新` : `今日 ${hhmm} 刷新`
  }
  if (dayDiff === 1) {
    return targetDate.getHours() < 12 ? `明早 ${hhmm} 刷新` : `明日 ${hhmm} 刷新`
  }
  return `${pad(targetDate.getMonth() + 1)}-${pad(targetDate.getDate())} ${hhmm} 刷新`
}

export function formatRunDuration(
  startedAt: string | null | undefined,
  endedAt: string | null | undefined,
  fallbackNowMs?: number,
): string {
  const start = parseAutoEvolveTime(startedAt)
  const end = endedAt ? parseAutoEvolveTime(endedAt) : (fallbackNowMs ?? Number.NaN)
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return '--'
  const totalMin = Math.round((end - start) / 60_000)
  if (totalMin < 1) return '< 1m'
  if (totalMin >= 60) {
    const h = Math.floor(totalMin / 60)
    const m = totalMin % 60
    return m > 0 ? `${h}h ${m}m` : `${h}h`
  }
  return `${totalMin}m`
}

export function formatAutoEvolveStatusLabel(status: AutoEvolveStatus | string): string {
  switch (status) {
    case 'RUNNING':
      return '运行中'
    case 'STOPPING':
      return '收口中'
    case 'COMPLETED':
      return '已完成'
    case 'STOPPED':
      return '已停止'
    case 'FAILED':
      return '异常中止'
    default:
      return status || '未知'
  }
}

export interface AutoEvolveSummarySegment {
  text: string
  bold?: boolean
  code?: boolean
}

export interface AutoEvolveSummaryBlock {
  type: 'heading' | 'bullet' | 'paragraph'
  segments: AutoEvolveSummarySegment[]
}

const RAW_ENUM_TOKEN_RE =
  /\b(COMPLETED|RUNNING|STOPPING|STOPPED|FAILED|MANUAL_STOP|DEADLINE_REACHED|MAX_ROUNDS_REACHED|QUOTA_FLOOR_REACHED|ORCA_OFFLINE)\b/g

function translateAutoEvolveRawEnum(token: string): string {
  switch (token) {
    case 'COMPLETED':
    case 'RUNNING':
    case 'STOPPING':
    case 'STOPPED':
    case 'FAILED':
      return formatAutoEvolveStatusLabel(token)
    case 'MANUAL_STOP':
    case 'DEADLINE_REACHED':
    case 'MAX_ROUNDS_REACHED':
    case 'QUOTA_FLOOR_REACHED':
    case 'ORCA_OFFLINE':
      return formatAutoEvolveStopReason(token)
    default:
      return token
  }
}

export function normalizeAutoEvolveSummaryText(raw: string): string {
  let out = raw.replace(RAW_ENUM_TOKEN_RE, (m) => translateAutoEvolveRawEnum(m))
  out = out.replace(
    /((?:范围|进化范围|scope)\*{0,2}\s*[:：]\s*\*{0,2})(all|pc|ios|polish)\b/gi,
    (_m, prefix: string, scopeVal: string) => `${prefix}${formatAutoEvolveScope(scopeVal.toLowerCase())}`,
  )
  out = out.replace(
    /([（(]\s*)(all|pc|ios|polish)(\s*[）)])/gi,
    (_m, open: string, scopeVal: string, close: string) =>
      `${open}${formatAutoEvolveScope(scopeVal.toLowerCase())}${close}`,
  )
  out = out.replace(
    /(·\s*)(all|pc|ios|polish)(?=\s*(?:·|$|[，。,；;]))/gi,
    (_m, sep: string, scopeVal: string) => `${sep}${formatAutoEvolveScope(scopeVal.toLowerCase())}`,
  )
  return out
}

function parseInlineSummarySegments(line: string): AutoEvolveSummarySegment[] {
  const normalized = normalizeAutoEvolveSummaryText(line)
  const segments: AutoEvolveSummarySegment[] = []
  const tokenRe = /\*\*([^*]+)\*\*|`([^`]+)`/g
  let lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = tokenRe.exec(normalized)) !== null) {
    if (match.index > lastIndex) {
      const plain = normalized.slice(lastIndex, match.index).replace(/\*\*/g, '')
      if (plain) segments.push({ text: plain })
    }
    if (match[1] !== undefined) {
      segments.push({ text: match[1], bold: true })
    } else if (match[2] !== undefined) {
      segments.push({ text: match[2], code: true })
    }
    lastIndex = match.index + match[0].length
  }
  if (lastIndex < normalized.length) {
    const rest = normalized.slice(lastIndex).replace(/\*\*/g, '')
    if (rest) segments.push({ text: rest })
  }
  if (!segments.length && normalized.trim()) {
    segments.push({ text: normalized.replace(/\*\*/g, '') })
  }
  return segments
}

export function parseAutoEvolveSummaryMarkdown(markdown: string | null | undefined): AutoEvolveSummaryBlock[] {
  if (!markdown) return []
  const blocks: AutoEvolveSummaryBlock[] = []
  for (const rawLine of markdown.split(/\r?\n/)) {
    const trimmed = rawLine.trim()
    if (!trimmed) continue
    const headingMatch = trimmed.match(/^#{1,6}\s*(.+)$/)
    if (headingMatch?.[1]) {
      blocks.push({
        type: 'heading',
        segments: parseInlineSummarySegments(headingMatch[1].trim()),
      })
      continue
    }
    const bulletMatch = trimmed.match(/^[-*•]\s+(.+)$/)
    if (bulletMatch?.[1]) {
      blocks.push({
        type: 'bullet',
        segments: parseInlineSummarySegments(bulletMatch[1].trim()),
      })
      continue
    }
    blocks.push({
      type: 'paragraph',
      segments: parseInlineSummarySegments(trimmed),
    })
  }
  return blocks
}

export function formatRunArchiveMarkdown(run: AutoEvolveRun): string {
  const lines: string[] = []
  const startDate = parseAutoEvolveTime(run.startedAt)
  const dateLabel = Number.isFinite(startDate)
    ? new Date(startDate).toLocaleString('zh-CN', {
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      })
    : run.startedAt
  lines.push(`# WAO 自进化战报 · ${dateLabel}`)
  lines.push('')
  lines.push(`- **状态**：${formatAutoEvolveStatusLabel(run.status)}${run.stopReason ? `（${formatAutoEvolveStopReason(run.stopReason)}）` : ''}`)
  lines.push(`- **范围**：${formatAutoEvolveScope(run.scope)}`)
  lines.push(`- **耗时**：${formatRunDuration(run.startedAt, run.endedAt)} · **轮次**：${run.currentRound}/${run.maxRounds} 轮 · **保护底线**：≤${run.minQuotaPct}%`)
  if (run.focusPrompt) {
    lines.push(`- **焦点**：${run.focusPrompt}`)
  }
  lines.push('')
  lines.push(`## 交付 PR（${run.deliveredPrs.length}）`)
  if (run.deliveredPrs.length) {
    for (const pr of run.deliveredPrs) {
      const shaText = pr.sha ? ` (\`${pr.sha.slice(0, 7)}\`)` : ''
      const linkText = pr.url ? `[#${pr.number} ${pr.title}](${pr.url})` : `#${pr.number} ${pr.title}`
      lines.push(`- ${linkText}${shaText}`)
    }
  } else {
    lines.push('- 本次未合入新 PR')
  }
  if (run.events.length) {
    lines.push('')
    lines.push('## 轮次时间线')
    for (const ev of run.events) {
      const t = parseAutoEvolveTime(ev.at)
      const clock = Number.isFinite(t)
        ? new Date(t).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false })
        : ev.at
      lines.push(`- ${clock} [${formatAutoEvolveEventStage(ev.stage)}] ${ev.summary}`)
    }
  }
  if (run.summaryMarkdown?.trim()) {
    lines.push('')
    lines.push('## 收口摘要')
    lines.push(run.summaryMarkdown.trim())
  }
  return lines.join('\n')
}

export function formatRunShareSummary(run: AutoEvolveRun): string {
  const parts: string[] = []
  parts.push(`【WAO 自进化战报】${formatAutoEvolveStatusLabel(run.status)} · ${formatAutoEvolveScope(run.scope)}`)
  parts.push(
    `耗时 ${formatRunDuration(run.startedAt, run.endedAt)} · ${run.currentRound}/${run.maxRounds} 轮 · 交付 ${run.deliveredPrs.length} PR${run.stopReason ? ` · ${formatAutoEvolveStopReason(run.stopReason)}` : ''}`,
  )
  if (run.deliveredPrs.length) {
    for (const pr of run.deliveredPrs.slice(0, 6)) {
      parts.push(`- #${pr.number} ${pr.title}${pr.url ? ` ${pr.url}` : ''}`)
    }
  }
  if (run.focusPrompt) {
    parts.push(`焦点：${run.focusPrompt}`)
  }
  return parts.join('\n')
}

export interface AutoEvolveLastConfig {
  scope: AutoEvolveScope
  durationMinutes: number
  maxRounds: number
  minQuotaPct: number
  focusPrompt: string
  autoDecide: boolean
  maxConcurrency: AutoEvolveConcurrency
  laneMode: AutoEvolveLaneMode
  lanes: AutoEvolveLaneId[]
  source: 'recent' | 'local'
}

const LAST_CONFIG_STORAGE_KEY = 'wao_auto_evolve_last_config_v1'
const VALID_SCOPES = new Set<AutoEvolveScope>(['all', 'pc', 'ios', 'polish'])

function normalizeDurationMinutes(raw: number): number {
  if (!Number.isFinite(raw)) return 120
  const clamped = Math.max(15, Math.min(720, Math.round(raw)))
  for (const preset of [60, 120, 240]) {
    if (Math.abs(clamped - preset) <= 3) return preset
  }
  return clamped
}

function readStoredLastConfig(): Omit<AutoEvolveLastConfig, 'source'> | null {
  if (typeof window === 'undefined' || !window.localStorage) return null
  try {
    const raw = window.localStorage.getItem(LAST_CONFIG_STORAGE_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<Omit<AutoEvolveLastConfig, 'source'>>
    if (!parsed || typeof parsed !== 'object') return null
    const scope: AutoEvolveScope = VALID_SCOPES.has(parsed.scope as AutoEvolveScope)
      ? (parsed.scope as AutoEvolveScope)
      : 'all'
    const durationMinutes = normalizeDurationMinutes(Number(parsed.durationMinutes ?? 120))
    const maxRounds = Math.max(1, Math.min(10, Math.round(Number(parsed.maxRounds ?? 5)) || 5))
    const minQuotaPct = Math.max(0, Math.min(80, Math.round(Number(parsed.minQuotaPct ?? 15))))
    const focusPrompt = typeof parsed.focusPrompt === 'string' ? parsed.focusPrompt.slice(0, 500) : ''
    const autoDecide = parsed.autoDecide !== false
    const maxConcurrency = normalizeAutoEvolveConcurrency(parsed.maxConcurrency)
    const lanes = normalizeAutoEvolveLanes(parsed.lanes)
    const laneMode: AutoEvolveLaneMode =
      normalizeAutoEvolveLaneMode(parsed.laneMode) === 'custom' && lanes.length > 0 ? 'custom' : 'auto'
    return {
      scope,
      durationMinutes,
      maxRounds,
      minQuotaPct,
      focusPrompt,
      autoDecide,
      maxConcurrency,
      laneMode,
      lanes: laneMode === 'custom' ? lanes : [],
    }
  } catch {
    return null
  }
}

function writeStoredLastConfig(config: Omit<AutoEvolveLastConfig, 'source'>): void {
  if (typeof window === 'undefined' || !window.localStorage) return
  try {
    window.localStorage.setItem(LAST_CONFIG_STORAGE_KEY, JSON.stringify(config))
  } catch {
    // ignore storage quota / privacy mode errors
  }
}

function configFromRun(run: AutoEvolveRun): AutoEvolveLastConfig {
  const startMs = parseAutoEvolveTime(run.startedAt)
  const stopMs = parseAutoEvolveTime(run.stopAt)
  const rawMinutes = Number.isFinite(startMs) && Number.isFinite(stopMs) && stopMs > startMs
    ? (stopMs - startMs) / 60_000
    : 120
  const maxConcurrency = normalizeAutoEvolveConcurrency(run.maxConcurrency)
  const lanes = normalizeAutoEvolveLanes(run.lanes)
  const laneMode: AutoEvolveLaneMode =
    normalizeAutoEvolveLaneMode(run.laneMode) === 'custom' && lanes.length > 0 ? 'custom' : 'auto'
  return {
    scope: VALID_SCOPES.has(run.scope) ? run.scope : 'all',
    durationMinutes: normalizeDurationMinutes(rawMinutes),
    maxRounds: Math.max(1, Math.min(10, run.maxRounds || 5)),
    minQuotaPct: Math.max(0, Math.min(80, run.minQuotaPct ?? 15)),
    focusPrompt: (run.focusPrompt ?? '').trim(),
    autoDecide: Boolean(run.autoDecide),
    maxConcurrency,
    laneMode,
    lanes: laneMode === 'custom' ? lanes : [],
    source: 'recent',
  }
}

const modalOpen = ref(false)
const activeRun = ref<AutoEvolveRun | null>(null)
const recentRuns = ref<AutoEvolveRun[]>([])
const archiveRuns = ref<AutoEvolveRun[]>([])
const archiveLoading = ref(false)
const archiveLoaded = ref(false)
const storedLastConfig = ref<Omit<AutoEvolveLastConfig, 'source'> | null>(readStoredLastConfig())
const quotaHint = ref<AutoEvolveQuotaHint>({
  agyWeeklyRemainPct: null,
  agyFiveHourRemainPct: null,
  codexRemainPct: null,
  agyWeeklyResetAt: null,
  agyFiveHourResetAt: null,
  codexResetAt: null,
  recommendedMinQuotaPct: null,
  recommendReason: null,
})
const orcaOnline = ref(false)
const loading = ref(false)
const loaded = ref(false)
const submitting = ref(false)
const stopping = ref(false)
const error = ref('')
const notice = ref('')
const nowMs = ref(Date.now())

let activeConsumers = 0
let clockDesired = false
let tickTimer: ReturnType<typeof setInterval> | null = null
let visibilityBound = false
let sseCleanup: (() => void) | null = null
let inflightRefresh: Promise<AutoEvolveCurrentResponse | null> | null = null

function isDocumentHidden(): boolean {
  if (typeof document === 'undefined') return false
  return document.hidden === true || document.visibilityState === 'hidden'
}

function clearClockTimer() {
  if (tickTimer) {
    clearInterval(tickTimer)
    tickTimer = null
  }
}

function startClockTimer() {
  if (tickTimer || typeof window === 'undefined' || isDocumentHidden()) return
  tickTimer = setInterval(() => {
    if (isDocumentHidden()) {
      clearClockTimer()
      return
    }
    if (!modalOpen.value && !activeRun.value) return
    nowMs.value = Date.now()
  }, 15_000)
}

function handleVisibilityChange() {
  if (!clockDesired) {
    clearClockTimer()
    return
  }
  if (isDocumentHidden()) {
    clearClockTimer()
    return
  }
  if (modalOpen.value || activeRun.value) {
    nowMs.value = Date.now()
  }
  startClockTimer()
}

function bindVisibilityListener() {
  if (visibilityBound || typeof document === 'undefined') return
  visibilityBound = true
  document.addEventListener('visibilitychange', handleVisibilityChange)
}

function unbindVisibilityListener() {
  if (!visibilityBound || typeof document === 'undefined') return
  visibilityBound = false
  document.removeEventListener('visibilitychange', handleVisibilityChange)
}

function teardownRuntime() {
  clockDesired = false
  clearClockTimer()
  unbindVisibilityListener()
  if (sseCleanup) {
    sseCleanup()
    sseCleanup = null
  }
}

function ensureClockRunning() {
  if (typeof window === 'undefined') return
  clockDesired = true
  bindVisibilityListener()
  if (isDocumentHidden()) {
    clearClockTimer()
    return
  }
  startClockTimer()
}

function ensureSseSubscribed() {
  if (sseCleanup || typeof window === 'undefined') return
  sseCleanup = connectConversationEvents(
    () => undefined,
    () => {
      if (modalOpen.value || Boolean(activeRun.value)) {
        void refresh(true)
      }
    },
    {
      onAutoEvolveUpdated: () => {
        if (modalOpen.value || Boolean(activeRun.value) || loaded.value) {
          void refresh(true)
        }
      },
    },
  )
}

function extractErrorMessage(err: unknown, fallback: string): string {
  if (err && typeof err === 'object') {
    const responseMsg = (err as { response?: { data?: { message?: string } } }).response?.data?.message
    if (typeof responseMsg === 'string' && responseMsg.trim()) return responseMsg.trim()
    const msg = (err as { message?: string }).message
    if (typeof msg === 'string' && msg.trim()) return msg.trim()
  }
  return fallback
}

async function refresh(silent = false): Promise<AutoEvolveCurrentResponse | null> {
  if (inflightRefresh) return inflightRefresh
  if (!silent) loading.value = true
  error.value = ''
  const task = fetchAutoEvolveCurrent()
    .then((res) => {
      activeRun.value = res.active ?? null
      recentRuns.value = Array.isArray(res.recent) ? res.recent : []
      if (!archiveLoaded.value) {
        archiveRuns.value = res.active
          ? [res.active, ...recentRuns.value.filter((item) => item.id !== res.active?.id)]
          : [...recentRuns.value]
      }
      quotaHint.value = res.quotaHint ?? {
        agyWeeklyRemainPct: null,
        agyFiveHourRemainPct: null,
        codexRemainPct: null,
        agyWeeklyResetAt: null,
        agyFiveHourResetAt: null,
        codexResetAt: null,
        recommendedMinQuotaPct: null,
        recommendReason: null,
      }
      orcaOnline.value = Boolean(res.orcaOnline)
      if (res.active?.notice) {
        notice.value = res.active.notice
      } else if (!res.active) {
        notice.value = ''
      }
      loaded.value = true
      nowMs.value = Date.now()
      return res
    })
    .catch((err) => {
      error.value = extractErrorMessage(err, '读取自进化状态失败，请稍后重试')
      return null
    })
    .finally(() => {
      loading.value = false
      inflightRefresh = null
    })
  inflightRefresh = task
  return task
}

async function loadArchive(limit = 20): Promise<AutoEvolveRun[]> {
  archiveLoading.value = true
  try {
    const runs = await fetchAutoEvolveRuns(limit)
    archiveRuns.value = runs
    archiveLoaded.value = true
    return runs
  } catch {
    const fallback = activeRun.value
      ? [activeRun.value, ...recentRuns.value.filter((item) => item.id !== activeRun.value?.id)]
      : [...recentRuns.value]
    archiveRuns.value = fallback
    return fallback
  } finally {
    archiveLoading.value = false
  }
}

async function start(payload: StartAutoEvolvePayload): Promise<AutoEvolveRun | null> {
  if (submitting.value) return null
  submitting.value = true
  error.value = ''
  notice.value = ''
  try {
    const run = await startAutoEvolveRun(payload)
    activeRun.value = run
    orcaOnline.value = Boolean(run.orcaOnline)
    notice.value = run.notice ?? ''
    loaded.value = true
    nowMs.value = Date.now()
    const savedConcurrency = normalizeAutoEvolveConcurrency(payload.maxConcurrency ?? run.maxConcurrency)
    const savedLanes = normalizeAutoEvolveLanes(payload.lanes ?? run.lanes)
    const savedLaneMode: AutoEvolveLaneMode =
      normalizeAutoEvolveLaneMode(payload.laneMode ?? run.laneMode) === 'custom' && savedLanes.length > 0
        ? 'custom'
        : 'auto'
    const savedCfg: Omit<AutoEvolveLastConfig, 'source'> = {
      scope: payload.scope,
      durationMinutes: normalizeDurationMinutes(
        payload.durationMinutes ??
          (payload.stopAt ? (parseAutoEvolveTime(payload.stopAt) - Date.now()) / 60_000 : 120),
      ),
      maxRounds: payload.maxRounds,
      minQuotaPct: payload.minQuotaPct,
      focusPrompt: (payload.focusPrompt ?? '').trim(),
      autoDecide: payload.autoDecide,
      maxConcurrency: savedConcurrency,
      laneMode: savedLaneMode,
      lanes: savedLaneMode === 'custom' ? savedLanes : [],
    }
    storedLastConfig.value = savedCfg
    writeStoredLastConfig(savedCfg)
    return run
  } catch (err) {
    error.value = extractErrorMessage(err, '启动自进化失败，请稍后重试')
    return null
  } finally {
    submitting.value = false
  }
}

async function stop(): Promise<AutoEvolveRun | null> {
  const current = activeRun.value
  if (!current || stopping.value) return null
  stopping.value = true
  error.value = ''
  const previousRun = current
  // 乐观更新：点击一键急停立即将非终态泳道切换为「收口中」，无需等待网络往返
  activeRun.value = {
    ...current,
    status: 'STOPPING',
    stopReason: current.stopReason ?? 'MANUAL_STOP',
    laneStates: Array.isArray(current.laneStates)
      ? current.laneStates.map((lane) =>
          isTerminalAutoEvolveLaneStatus(lane.status)
            ? lane
            : { ...lane, status: 'STOPPING' as AutoEvolveLaneStatus },
        )
      : current.laneStates,
  }
  try {
    const updated = await stopAutoEvolveRun(current.id)
    if (updated.status === 'RUNNING' || updated.status === 'STOPPING') {
      activeRun.value = updated
    } else {
      activeRun.value = null
      recentRuns.value = [updated, ...recentRuns.value.filter((item) => item.id !== updated.id)].slice(0, 20)
      archiveRuns.value = [updated, ...archiveRuns.value.filter((item) => item.id !== updated.id)].slice(0, 20)
    }
    notice.value = updated.notice ?? ''
    nowMs.value = Date.now()
    return updated
  } catch (err) {
    activeRun.value = previousRun
    error.value = extractErrorMessage(err, '触发一键急停失败，请立即重试')
    return null
  } finally {
    stopping.value = false
  }
}

function openModal() {
  ensureClockRunning()
  ensureSseSubscribed()
  modalOpen.value = true
  void refresh(loaded.value)
}

function closeModal() {
  modalOpen.value = false
}

function resetAutoEvolveStateForTest() {
  modalOpen.value = false
  activeRun.value = null
  recentRuns.value = []
  archiveRuns.value = []
  archiveLoading.value = false
  archiveLoaded.value = false
  storedLastConfig.value = readStoredLastConfig()
  quotaHint.value = {
    agyWeeklyRemainPct: null,
    agyFiveHourRemainPct: null,
    codexRemainPct: null,
    agyWeeklyResetAt: null,
    agyFiveHourResetAt: null,
    codexResetAt: null,
    recommendedMinQuotaPct: null,
    recommendReason: null,
  }
  orcaOnline.value = false
  loading.value = false
  loaded.value = false
  submitting.value = false
  stopping.value = false
  error.value = ''
  notice.value = ''
  nowMs.value = Date.now()
  activeConsumers = 0
  teardownRuntime()
  inflightRefresh = null
}

const lastReusableConfig = computed<AutoEvolveLastConfig | null>(() => {
  const latest = recentRuns.value[0]
  if (latest) return configFromRun(latest)
  if (storedLastConfig.value) {
    return { ...storedLastConfig.value, source: 'local' }
  }
  return null
})

const isActive = computed(
  () => activeRun.value !== null && (activeRun.value.status === 'RUNNING' || activeRun.value.status === 'STOPPING'),
)
const isStopping = computed(() => activeRun.value?.status === 'STOPPING')
const deliveredPrCount = computed(() => activeRun.value?.deliveredPrs?.length ?? 0)
const remainingLabel = computed(() =>
  activeRun.value ? formatRemainingShort(activeRun.value.stopAt, nowMs.value) : '',
)
const compactCapsuleLabel = computed(() => {
  if (!isActive.value || !activeRun.value) return '自进化'
  if (isStopping.value) return '自进化 · 收口中'
  const prCount = deliveredPrCount.value
  if (prCount <= 0) {
    return `自进化 · 剩 ${remainingLabel.value} · 进行中`
  }
  return `自进化 · 剩 ${remainingLabel.value} · ${prCount} PR`
})

export function useAutoEvolve() {
  ensureClockRunning()
  ensureSseSubscribed()
  if (getCurrentScope()) {
    activeConsumers += 1
    onScopeDispose(() => {
      activeConsumers = Math.max(0, activeConsumers - 1)
      if (activeConsumers === 0) {
        teardownRuntime()
      }
    })
  }
  return {
    modalOpen,
    activeRun,
    recentRuns,
    archiveRuns,
    archiveLoading,
    archiveLoaded,
    lastReusableConfig,
    quotaHint,
    orcaOnline,
    loading,
    loaded,
    submitting,
    stopping,
    error,
    notice,
    nowMs,
    isActive,
    isStopping,
    deliveredPrCount,
    remainingLabel,
    compactCapsuleLabel,
    openModal,
    closeModal,
    refresh,
    loadArchive,
    start,
    stop,
  }
}

export { resetAutoEvolveStateForTest }
