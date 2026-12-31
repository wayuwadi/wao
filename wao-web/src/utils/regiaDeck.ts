import { markRaw, ref, shallowRef } from 'vue'
import {
  aggregateOrcaBots,
  fetchOrcaNodes,
  ORCA_NODE_STATE_LABELS,
  type OrcaNodesResponse,
} from '@/api/orcaRelay'
import type {
  OrcaOpenWorkerRequest,
  RegiaBotDto,
  RegiaBotState,
  RegiaItemDto,
  RegiaItemStatus,
  RegiaOpenPrDto,
  RegiaSnapshotDto,
  RegiaSummaryDto,
  RegiaWorkerDto,
} from '@/utils/desktopHost'

export type {
  RegiaBotDto,
  RegiaBotState,
  RegiaItemDto,
  RegiaItemStatus,
  RegiaOpenPrDto,
  RegiaSnapshotDto,
  RegiaSummaryDto,
  RegiaWorkerDto,
}

export const REGIA_POLL_INTERVAL_MS = 8_000
export const REGIA_PREWARM_STALE_MS = 30_000
export const REGIA_CACHE_STORAGE_KEY = 'wao:regia-deck:snapshot:v2'
export const REGIA_CACHE_MAX_BYTES = 48_000
export const REGIA_MAX_BOTS = 20
export const REGIA_MAX_WORKERS_PER_BOT = 6
export const REGIA_MAX_WORKERS_TOTAL = 40
export const REGIA_MAX_ITEMS = 30
export const REGIA_MAX_PRS = 20
export const REGIA_MAX_TASK_CHARS = 120

export type RegiaQueueFilter = 'all' | 'needs_you' | 'in_progress' | 'waiting'
export type RegiaBadgeTone = 'needs_you' | 'working' | 'idle'
export type RegiaSourceMode = 'desktop' | 'browser-relay'

export interface RegiaHostGroup {
  key: string
  hostLabel: string
  environment?: string
  online: boolean
  needsYouCount: number
  workingCount: number
  workerCount: number
  bots: Array<{
    bot: RegiaBotDto
    workers: RegiaWorkerDto[]
    items: RegiaItemDto[]
  }>
}

/**
 * 共享全景监控台打开信号（供左下角 🔔「全景监控 ↗」与首页「指挥台」胶囊共用，绝不新增第三入口）。
 */
const regiaPanoramaOpenSignal = ref(0)

export function useRegiaPanoramaSignal() {
  return regiaPanoramaOpenSignal
}

export function requestOpenRegiaPanorama() {
  regiaPanoramaOpenSignal.value += 1
}

export function __resetRegiaPanoramaSignalForTest() {
  regiaPanoramaOpenSignal.value = 0
}

const BOT_STATE_RANK: Record<RegiaBotState, number> = {
  needs_you: 0,
  working: 1,
  idle: 2,
  paused: 3,
  offline: 4,
}

const ITEM_STATUS_RANK: Record<RegiaItemStatus, number> = {
  needs_you: 0,
  in_progress: 1,
  waiting: 2,
  planned: 3,
}

const VALID_BOT_STATES = new Set<RegiaBotState>([
  'working',
  'needs_you',
  'idle',
  'paused',
  'offline',
])

const VALID_ITEM_STATUSES = new Set<RegiaItemStatus>([
  'needs_you',
  'in_progress',
  'waiting',
  'planned',
])

export function hasDesktopRegiaBridge(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.waoOrcaBridge?.getRegiaSnapshot === 'function'
  )
}

export function hasAnyDesktopOrcaBridge(): boolean {
  return typeof window !== 'undefined' && Boolean(window.waoOrcaBridge)
}

export function sanitizeRegiaPrUrl(raw?: string | null): string | undefined {
  if (typeof raw !== 'string') return undefined
  const trimmed = raw.trim()
  if (!trimmed || trimmed.length > 2048) return undefined
  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol !== 'https:' || !parsed.hostname) return undefined
    return parsed.toString()
  } catch {
    return undefined
  }
}

export function openSafeRegiaPrUrl(raw?: string | null): boolean {
  const safeUrl = sanitizeRegiaPrUrl(raw)
  if (!safeUrl || typeof window === 'undefined') return false
  if (typeof window.waoOpenExternalLink === 'function') {
    void window.waoOpenExternalLink(safeUrl).catch(() => {})
    return true
  }
  window.open(safeUrl, '_blank', 'noopener,noreferrer')
  return true
}

export async function openRegiaWorkerTarget(
  worker: Pick<RegiaWorkerDto, 'botId' | 'dispatchId' | 'chatId' | 'worktree' | 'environment'>,
  fallbackEnvironment?: string,
): Promise<boolean> {
  const bridge = typeof window !== 'undefined' ? window.waoOrcaBridge : undefined
  if (!bridge) return false
  const env = worker.environment || fallbackEnvironment
  const payload: OrcaOpenWorkerRequest = {
    ...(worker.dispatchId ? { dispatchId: worker.dispatchId } : {}),
    ...(worker.chatId ? { chatId: worker.chatId } : {}),
    ...(worker.worktree ? { worktree: worker.worktree } : {}),
    ...(worker.botId ? { botId: worker.botId } : {}),
    ...(env ? { environment: env } : {}),
  }
  if (typeof bridge.openWorker === 'function') {
    try {
      const ok = await bridge.openWorker(payload)
      if (ok) return true
    } catch {
      // 回退到 openBot，保障旧/异常桥接可用
    }
  }
  if (typeof bridge.openBot === 'function' && worker.botId) {
    try {
      return await bridge.openBot({
        botId: worker.botId,
        ...(worker.chatId ? { chatId: worker.chatId } : {}),
        ...(env ? { environment: env } : {}),
      })
    } catch {
      return false
    }
  }
  return false
}

export function truncateRegiaText(
  raw?: string | null,
  maxChars = REGIA_MAX_TASK_CHARS,
): string | undefined {
  if (typeof raw !== 'string') return undefined
  const collapsed = raw.replace(/\s+/g, ' ').trim()
  if (!collapsed) return undefined
  const chars = Array.from(collapsed)
  if (chars.length <= maxChars) return collapsed
  if (maxChars <= 1) return chars.slice(0, Math.max(0, maxChars)).join('')
  return `${chars.slice(0, maxChars - 1).join('').trimEnd()}…`
}

function toSafeCount(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 0
  return Math.max(0, Math.floor(value))
}

function toSafeTimestamp(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return undefined
  return value > 1e12 ? Math.floor(value) : Math.floor(value * 1000)
}

function toSafeString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

export function isRegiaPrOpen(state?: string | null): boolean {
  const normalized = toSafeString(state).toUpperCase()
  return normalized === '' || normalized === 'OPEN'
}

export function formatRegiaHostShort(hostName?: string | null, environment?: string | null): string {
  const cleanHost = toSafeString(hostName)
  if (cleanHost) return truncateRegiaText(cleanHost, 24) || '本机'
  const cleanEnv = toSafeString(environment)
  if (!cleanEnv || cleanEnv.toLowerCase() === 'local' || cleanEnv.toLowerCase() === 'default') {
    return '本机'
  }
  return truncateRegiaText(cleanEnv, 24) || '本机'
}

export function formatRegiaModelShort(model?: string | null): string {
  const raw = toSafeString(model)
  if (!raw) return ''
  const lower = raw.toLowerCase()
  if (lower.includes('neon')) return 'Neon'
  if (lower.includes('carbon')) return 'Carbon'
  if (lower.includes('opus')) return 'Opus'
  if (lower.includes('sonnet')) return 'Sonnet'
  if (lower.includes('codex')) return 'Codex'
  if (/gpt-[\d.]+/i.test(raw)) return raw.match(/gpt-[\d.]+/i)![0].toUpperCase()
  return truncateRegiaText(raw, 14) || ''
}

export function formatRegiaElapsed(
  elapsedSec?: number | null,
  startedAt?: number | null,
  nowMs = Date.now(),
): string {
  let sec = typeof elapsedSec === 'number' && Number.isFinite(elapsedSec) && elapsedSec >= 0
    ? Math.floor(elapsedSec)
    : -1
  if (sec < 0 && typeof startedAt === 'number' && Number.isFinite(startedAt) && startedAt > 0) {
    const startMs = startedAt > 1e12 ? startedAt : startedAt * 1000
    sec = Math.max(0, Math.floor((nowMs - startMs) / 1000))
  }
  if (sec < 0) return ''
  if (sec < 60) return '<1m'
  const mins = Math.floor(sec / 60)
  if (mins < 60) return `${mins}m`
  const hours = Math.floor(mins / 60)
  const remMin = mins % 60
  return remMin > 0 ? `${hours}h${remMin}m` : `${hours}h`
}

export function formatRegiaRelativeTime(timestamp?: number | string | null, nowMs = Date.now()): string {
  let ms = Number.NaN
  if (typeof timestamp === 'number' && Number.isFinite(timestamp) && timestamp > 0) {
    ms = timestamp > 1e12 ? timestamp : timestamp * 1000
  } else if (typeof timestamp === 'string' && timestamp.trim()) {
    ms = Date.parse(timestamp.trim())
  }
  if (!Number.isFinite(ms)) return ''
  const diffSec = Math.max(0, Math.floor((nowMs - ms) / 1000))
  if (diffSec < 60) return '刚刚'
  const diffMin = Math.floor(diffSec / 60)
  if (diffMin < 60) return `${diffMin}m 前`
  const diffHour = Math.floor(diffMin / 60)
  if (diffHour < 24) return `${diffHour}h 前`
  return `${Math.floor(diffHour / 24)}d 前`
}

export function createRegiaOfflineSnapshot(
  error = '本机 Orca 暂未运行',
  installed = false,
  fetchedAt = Date.now(),
): RegiaSnapshotDto {
  return markRaw({
    fetchedAt: Number.isFinite(fetchedAt) ? fetchedAt : Date.now(),
    installed,
    running: false,
    error: truncateRegiaText(error, 180) || '本机 Orca 暂未运行',
    summary: {
      needsYou: 0,
      workingBots: 0,
      activeWorkers: 0,
      openPrs: 0,
    },
    bots: [],
    workers: [],
    items: [],
    openPrs: [],
  })
}

function normalizeBotState(raw: unknown): RegiaBotState {
  if (typeof raw === 'string' && VALID_BOT_STATES.has(raw as RegiaBotState)) {
    return raw as RegiaBotState
  }
  return 'offline'
}

function normalizeItemStatus(raw: unknown): RegiaItemStatus {
  if (typeof raw === 'string' && VALID_ITEM_STATUSES.has(raw as RegiaItemStatus)) {
    return raw as RegiaItemStatus
  }
  return 'waiting'
}

/**
 * 覆盖归一化 Regia 快照（兼容 regia-deck-v1 + 完整支持 regia-deck-v2 可选字段）：
 * 强制确定性排序 + 硬上限裁剪（bots<=20、单 Bot workers<=6、总 workers<=40、PR<=20、items<=30），
 * 仅放行 https:// PR 链接，并返回 markRaw 原始对象避免 Vue 深层 Proxy 膨胀。
 */
export function normalizeRegiaSnapshot(
  raw: unknown,
  nowMs = Date.now(),
): RegiaSnapshotDto {
  if (!raw || typeof raw !== 'object') {
    return createRegiaOfflineSnapshot('暂时无法读取 Orca 实时状态', false, nowMs)
  }
  const source = raw as Partial<RegiaSnapshotDto>
  const fetchedAt =
    typeof source.fetchedAt === 'number' && Number.isFinite(source.fetchedAt)
      ? source.fetchedAt
      : nowMs
  const installed = source.installed === undefined ? true : Boolean(source.installed)
  const running = Boolean(source.running)
  const error = truncateRegiaText(source.error, 180)

  const seenBotIds = new Set<string>()
  const normalizedBots: RegiaBotDto[] = []
  if (Array.isArray(source.bots)) {
    for (const entry of source.bots) {
      if (!entry || typeof entry !== 'object') continue
      const id = toSafeString(entry.id)
      if (!id || seenBotIds.has(id)) continue
      seenBotIds.add(id)
      const name = toSafeString(entry.name) || id
      const state = normalizeBotState(entry.state)
      const currentTask = truncateRegiaText(entry.currentTask, REGIA_MAX_TASK_CHARS)
      const environment = truncateRegiaText(entry.environment, 48)
      const hostName = truncateRegiaText(entry.hostName, 48)
      const model = truncateRegiaText(entry.model, 48)
      const updatedAt = toSafeTimestamp(entry.updatedAt)
      normalizedBots.push({
        id,
        name,
        state,
        ...(currentTask ? { currentTask } : {}),
        needsYouCount: toSafeCount(entry.needsYouCount),
        workerCount: toSafeCount(entry.workerCount),
        ...(environment ? { environment } : {}),
        ...(hostName ? { hostName } : {}),
        ...(model ? { model } : {}),
        ...(updatedAt ? { updatedAt } : {}),
      })
    }
  }
  normalizedBots.sort((a, b) => {
    const rankDiff = BOT_STATE_RANK[a.state] - BOT_STATE_RANK[b.state]
    if (rankDiff !== 0) return rankDiff
    if (b.needsYouCount !== a.needsYouCount) return b.needsYouCount - a.needsYouCount
    if (b.workerCount !== a.workerCount) return b.workerCount - a.workerCount
    return a.name.localeCompare(b.name, 'zh-Hans-CN')
  })
  const cappedBots = normalizedBots.slice(0, REGIA_MAX_BOTS)
  const allowedBotIds = new Set(cappedBots.map((bot) => bot.id))

  // 预先收集非 OPEN（MERGED / CLOSED 等）PR，防止从 Worker 内联字段回填已合并 PR
  const excludedPrUrls = new Set<string>()
  const excludedPrNumbers = new Set<number>()
  if (Array.isArray(source.openPrs)) {
    for (const entry of source.openPrs) {
      if (!entry || typeof entry !== 'object') continue
      if (isRegiaPrOpen(entry.state)) continue
      const safeUrl = sanitizeRegiaPrUrl(entry.url)
      if (safeUrl) excludedPrUrls.add(safeUrl)
      if (typeof entry.number === 'number' && Number.isFinite(entry.number) && entry.number > 0) {
        excludedPrNumbers.add(Math.floor(entry.number))
      }
    }
  }

  const workerCountByBot = new Map<string, number>()
  const seenWorkerIds = new Set<string>()
  const cappedWorkers: RegiaWorkerDto[] = []
  let workerPrCount = 0

  if (Array.isArray(source.workers)) {
    const sortedWorkers = [...source.workers].sort((a, b) => {
      const aRunning = a?.state === 'running' ? 0 : 1
      const bRunning = b?.state === 'running' ? 0 : 1
      if (aRunning !== bRunning) return aRunning - bRunning
      const aHasPr = a?.prNumber || a?.prUrl ? 0 : 1
      const bHasPr = b?.prNumber || b?.prUrl ? 0 : 1
      return aHasPr - bHasPr
    })
    for (const entry of sortedWorkers) {
      if (cappedWorkers.length >= REGIA_MAX_WORKERS_TOTAL) break
      if (!entry || typeof entry !== 'object') continue
      const id = toSafeString(entry.id)
      const botId = toSafeString(entry.botId)
      if (!id || !botId || seenWorkerIds.has(id)) continue
      if (allowedBotIds.size > 0 && !allowedBotIds.has(botId)) continue
      const perBot = workerCountByBot.get(botId) ?? 0
      if (perBot >= REGIA_MAX_WORKERS_PER_BOT) continue
      seenWorkerIds.add(id)
      workerCountByBot.set(botId, perBot + 1)

      const label = truncateRegiaText(entry.label, 64) || id
      const state: 'running' | 'idle' = entry.state === 'running' ? 'running' : 'idle'
      const branch = truncateRegiaText(entry.branch, 80)
      const rawPrNumber =
        typeof entry.prNumber === 'number' && Number.isFinite(entry.prNumber) && entry.prNumber > 0
          ? Math.floor(entry.prNumber)
          : undefined
      const safePrUrl = sanitizeRegiaPrUrl(entry.prUrl)
      const isExcludedPr =
        (safePrUrl !== undefined && excludedPrUrls.has(safePrUrl)) ||
        (rawPrNumber !== undefined && excludedPrNumbers.has(rawPrNumber))

      let prNumber: number | undefined
      let prUrl: string | undefined
      if (!isExcludedPr && (rawPrNumber !== undefined || safePrUrl) && workerPrCount < REGIA_MAX_PRS) {
        prNumber = rawPrNumber
        prUrl = safePrUrl
        workerPrCount++
      }

      const environment = truncateRegiaText(entry.environment, 48)
      const dispatchId = truncateRegiaText(entry.dispatchId, 80)
      const chatId = truncateRegiaText(entry.chatId, 80)
      const worktree = truncateRegiaText(entry.worktree, 120)
      const startedAt = toSafeTimestamp(entry.startedAt)
      const elapsedSec =
        typeof entry.elapsedSec === 'number' && Number.isFinite(entry.elapsedSec) && entry.elapsedSec >= 0
          ? Math.floor(entry.elapsedSec)
          : undefined
      const recentSummary = truncateRegiaText(entry.recentSummary, REGIA_MAX_TASK_CHARS)

      cappedWorkers.push({
        id,
        botId,
        label,
        state,
        ...(branch ? { branch } : {}),
        ...(prNumber !== undefined ? { prNumber } : {}),
        ...(prUrl ? { prUrl } : {}),
        ...(environment ? { environment } : {}),
        ...(dispatchId ? { dispatchId } : {}),
        ...(chatId ? { chatId } : {}),
        ...(worktree ? { worktree } : {}),
        ...(startedAt !== undefined ? { startedAt } : {}),
        ...(elapsedSec !== undefined ? { elapsedSec } : {}),
        ...(recentSummary ? { recentSummary } : {}),
      })
    }
  }

  // 顶层 openPrs 归一化：严格过滤仅保留 OPEN 状态（排除 MERGED / CLOSED），v1 无 openPrs 时由 Worker 自动合成
  const seenPrKeys = new Set<string>()
  const cappedOpenPrs: RegiaOpenPrDto[] = []
  const hasExplicitOpenPrs = Array.isArray(source.openPrs)
  if (hasExplicitOpenPrs) {
    for (const entry of source.openPrs!) {
      if (cappedOpenPrs.length >= REGIA_MAX_PRS) break
      if (!entry || typeof entry !== 'object') continue
      if (!isRegiaPrOpen(entry.state)) continue
      const safeUrl = sanitizeRegiaPrUrl(entry.url)
      const num =
        typeof entry.number === 'number' && Number.isFinite(entry.number) && entry.number > 0
          ? Math.floor(entry.number)
          : 0
      if (!safeUrl || !num) continue
      const repo = truncateRegiaText(entry.repo, 64)
      const dedupeKey = `${repo || ''}:${num}:${safeUrl}`
      if (seenPrKeys.has(dedupeKey)) continue
      seenPrKeys.add(dedupeKey)
      const title = truncateRegiaText(entry.title, REGIA_MAX_TASK_CHARS) || `PR #${num}`
      const branch = truncateRegiaText(entry.branch, 80)
      const botId = toSafeString(entry.botId) || undefined
      const workerId = toSafeString(entry.workerId) || undefined
      cappedOpenPrs.push({
        number: num,
        title,
        url: safeUrl,
        ...(repo ? { repo } : {}),
        ...(branch ? { branch } : {}),
        ...(botId ? { botId } : {}),
        ...(workerId ? { workerId } : {}),
        state: 'OPEN',
      })
    }
  }
  for (const worker of cappedWorkers) {
    if (cappedOpenPrs.length >= REGIA_MAX_PRS) break
    if (!worker.prUrl || !worker.prNumber) continue
    if (excludedPrUrls.has(worker.prUrl) || excludedPrNumbers.has(worker.prNumber)) continue
    const duplicate = cappedOpenPrs.some(
      (pr) => pr.url === worker.prUrl || (pr.number === worker.prNumber && (!pr.branch || pr.branch === worker.branch)),
    )
    if (duplicate) continue
    cappedOpenPrs.push({
      number: worker.prNumber,
      title: worker.recentSummary || worker.label || `PR #${worker.prNumber}`,
      url: worker.prUrl,
      ...(worker.branch ? { branch: worker.branch } : {}),
      botId: worker.botId,
      workerId: worker.id,
      state: 'OPEN',
    })
  }

  const seenItemUids = new Set<string>()
  const normalizedItems: RegiaItemDto[] = []
  if (Array.isArray(source.items)) {
    for (const entry of source.items) {
      if (!entry || typeof entry !== 'object') continue
      const uid = toSafeString(entry.uid)
      const botId = toSafeString(entry.botId)
      if (!uid || !botId || seenItemUids.has(uid)) continue
      seenItemUids.add(uid)
      const title = truncateRegiaText(entry.title, REGIA_MAX_TASK_CHARS) || `#${toSafeCount(entry.number)}`
      const botName = toSafeString(entry.botName) || botId
      const updatedAt = toSafeString(entry.updatedAt) || undefined
      const environment = truncateRegiaText(entry.environment, 48)
      const hostName = truncateRegiaText(entry.hostName, 48)
      normalizedItems.push({
        uid,
        number: toSafeCount(entry.number),
        botId,
        botName,
        title,
        status: normalizeItemStatus(entry.status),
        ...(updatedAt ? { updatedAt } : {}),
        ...(environment ? { environment } : {}),
        ...(hostName ? { hostName } : {}),
      })
    }
  }
  normalizedItems.sort((a, b) => {
    const rankDiff = ITEM_STATUS_RANK[a.status] - ITEM_STATUS_RANK[b.status]
    if (rankDiff !== 0) return rankDiff
    const timeDiff = (b.updatedAt || '').localeCompare(a.updatedAt || '')
    if (timeDiff !== 0) return timeDiff
    return b.number - a.number
  })
  const cappedItems = normalizedItems.slice(0, REGIA_MAX_ITEMS)

  const rawSummary = source.summary && typeof source.summary === 'object' ? source.summary : undefined
  const summary: RegiaSummaryDto = running
    ? {
        needsYou:
          rawSummary && typeof rawSummary.needsYou === 'number'
            ? toSafeCount(rawSummary.needsYou)
            : cappedItems.filter((item) => item.status === 'needs_you').length,
        workingBots:
          rawSummary && typeof rawSummary.workingBots === 'number'
            ? toSafeCount(rawSummary.workingBots)
            : cappedBots.filter((bot) => bot.state === 'working').length,
        activeWorkers:
          rawSummary && typeof rawSummary.activeWorkers === 'number'
            ? Math.min(REGIA_MAX_WORKERS_TOTAL, toSafeCount(rawSummary.activeWorkers))
            : cappedWorkers.filter((worker) => worker.state === 'running').length,
        openPrs: hasExplicitOpenPrs
          ? cappedOpenPrs.length
          : cappedOpenPrs.length > 0
            ? cappedOpenPrs.length
            : rawSummary && typeof rawSummary.openPrs === 'number'
              ? Math.min(REGIA_MAX_PRS, toSafeCount(rawSummary.openPrs))
              : workerPrCount,
      }
    : {
        needsYou: 0,
        workingBots: 0,
        activeWorkers: 0,
        openPrs: 0,
      }

  return markRaw({
    fetchedAt,
    installed,
    running,
    ...(error ? { error } : {}),
    summary,
    bots: running ? cappedBots : [],
    workers: running ? cappedWorkers : [],
    items: running ? cappedItems : [],
    openPrs: running ? cappedOpenPrs : [],
  })
}

/**
 * 纯浏览器模式：将既有 `fetchOrcaNodes()` 返回的远程中继节点适配为精简只读快照。
 */
export function adaptOrcaNodesToRegiaSnapshot(
  response: OrcaNodesResponse | null | undefined,
  nowMs = Date.now(),
): RegiaSnapshotDto {
  const nodes = Array.isArray(response?.nodes) ? response.nodes : []
  if (!nodes.length) {
    return createRegiaOfflineSnapshot('当前未检测到在线的远程 Orca 节点', false, nowMs)
  }
  const aggregated = aggregateOrcaBots(nodes)
  const anyOnline = nodes.some((node) => node.onlineState === 'online' && node.orcaRunning)
  const anyInstalled = nodes.some((node) => node.orcaInstalled)
  const bots: RegiaBotDto[] = aggregated.slice(0, REGIA_MAX_BOTS).map(({ bot, preferredNode }) => {
    let state: RegiaBotState = 'offline'
    if (bot.paused) state = 'paused'
    else if (preferredNode.onlineState === 'online' && preferredNode.orcaRunning) state = 'idle'
    const nodeStatus = ORCA_NODE_STATE_LABELS[preferredNode.onlineState] ?? '离线'
    const hostLabel = preferredNode.deviceLabel || preferredNode.deviceId || '远程节点'
    return {
      id: bot.id,
      name: bot.name || bot.id,
      state,
      hostName: hostLabel,
      environment: preferredNode.deviceId,
      currentTask: truncateRegiaText(`${hostLabel} · ${nodeStatus}`, REGIA_MAX_TASK_CHARS),
      needsYouCount: 0,
      workerCount: 0,
    }
  })

  return normalizeRegiaSnapshot(
    {
      fetchedAt: nowMs,
      installed: anyInstalled,
      running: anyOnline || bots.length > 0,
      error: anyOnline ? undefined : '远程中继节点当前离线或休眠',
      summary: {
        needsYou: 0,
        workingBots: 0,
        activeWorkers: 0,
        openPrs: 0,
      },
      bots,
      workers: [],
      items: [],
      openPrs: [],
    },
    nowMs,
  )
}

/**
 * 按主机/环境分组 Bot 及其下挂 Worker 与待决事项（供全景拓扑台第二层直接渲染）。
 */
export function groupRegiaBotsByHost(snapshot: RegiaSnapshotDto): RegiaHostGroup[] {
  const workersByBot = new Map<string, RegiaWorkerDto[]>()
  for (const worker of snapshot.workers) {
    const list = workersByBot.get(worker.botId)
    if (list) list.push(worker)
    else workersByBot.set(worker.botId, [worker])
  }

  const itemsByBot = new Map<string, RegiaItemDto[]>()
  for (const item of snapshot.items) {
    const list = itemsByBot.get(item.botId)
    if (list) list.push(item)
    else itemsByBot.set(item.botId, [item])
  }

  const groupMap = new Map<string, RegiaHostGroup>()
  for (const bot of snapshot.bots) {
    const hostLabel = formatRegiaHostShort(bot.hostName, bot.environment)
    const rawEnv = toSafeString(bot.environment)
    const key = rawEnv ? rawEnv.toLowerCase() : hostLabel.toLowerCase()
    let group = groupMap.get(key)
    if (!group) {
      group = {
        key,
        hostLabel,
        ...(rawEnv ? { environment: rawEnv } : {}),
        online: false,
        needsYouCount: 0,
        workingCount: 0,
        workerCount: 0,
        bots: [],
      }
      groupMap.set(key, group)
    }
    const botWorkers = workersByBot.get(bot.id) ?? []
    const botItems = itemsByBot.get(bot.id) ?? []
    if (bot.state !== 'offline') group.online = true
    group.needsYouCount += bot.needsYouCount
    if (bot.state === 'working') group.workingCount += 1
    group.workerCount += Math.max(bot.workerCount, botWorkers.length)
    group.bots.push({
      bot,
      workers: botWorkers,
      items: botItems,
    })
  }

  return Array.from(groupMap.values()).sort((a, b) => {
    const aLocal = a.hostLabel === '本机' || a.key === 'local' ? 0 : 1
    const bLocal = b.hostLabel === '本机' || b.key === 'local' ? 0 : 1
    if (aLocal !== bLocal) return aLocal - bLocal
    if (b.needsYouCount !== a.needsYouCount) return b.needsYouCount - a.needsYouCount
    if (b.workingCount !== a.workingCount) return b.workingCount - a.workingCount
    return a.hostLabel.localeCompare(b.hostLabel, 'zh-Hans-CN')
  })
}

export function resolveRegiaBadgeTone(
  summary: Pick<RegiaSummaryDto, 'needsYou' | 'workingBots'>,
  running: boolean,
): RegiaBadgeTone {
  if (!running) return 'idle'
  if (summary.needsYou > 0) return 'needs_you'
  if (summary.workingBots > 0) return 'working'
  return 'idle'
}

export function formatRegiaSyncAge(fetchedAt: number, nowMs = Date.now()): string {
  if (!Number.isFinite(fetchedAt) || fetchedAt <= 0) return '刚刚同步'
  const diffSec = Math.max(0, Math.floor((nowMs - fetchedAt) / 1000))
  if (diffSec < 5) return '刚刚更新'
  if (diffSec < 60) return `${diffSec} 秒前`
  const diffMin = Math.floor(diffSec / 60)
  return `${diffMin} 分钟前`
}

export function regiaBotStateLabel(state: RegiaBotState): string {
  switch (state) {
    case 'needs_you':
      return '待决定'
    case 'working':
      return '工作中'
    case 'paused':
      return '已暂停'
    case 'offline':
      return '离线'
    default:
      return '待命'
  }
}

export function regiaItemStatusLabel(status: RegiaItemStatus): string {
  switch (status) {
    case 'needs_you':
      return '待我决定'
    case 'in_progress':
      return '进行中'
    case 'planned':
      return '计划中'
    default:
      return '等待中'
  }
}

interface PersistedRegiaCacheEnvelope {
  version: 2
  mode: RegiaSourceMode
  savedAt: number
  relayOnlineCount: number
  snapshot: RegiaSnapshotDto
}

const regiaCachedSnapshot = shallowRef<RegiaSnapshotDto | null>(null)
const regiaCachedMode = ref<RegiaSourceMode | null>(null)
const regiaCachedRelayOnlineCount = ref(0)
const regiaRefreshing = ref(false)

let regiaInFlight: Promise<RegiaSnapshotDto | null> | null = null
let regiaInFlightMode: RegiaSourceMode | null = null
let regiaInFlightForced = false
let regiaFetchGen = 0

function utf8ByteLength(text: string): number {
  if (typeof TextEncoder !== 'undefined') {
    return new TextEncoder().encode(text).length
  }
  return text.length * 2
}

function writeRegiaStorageCache(
  mode: RegiaSourceMode,
  snap: RegiaSnapshotDto,
  relayOnlineCount: number,
) {
  if (typeof window === 'undefined' || !window.localStorage) return
  if (!snap.running && snap.bots.length === 0) return

  const buildEnvelope = (candidate: RegiaSnapshotDto): PersistedRegiaCacheEnvelope => ({
    version: 2,
    mode,
    savedAt: Date.now(),
    relayOnlineCount,
    snapshot: candidate,
  })

  try {
    let serialized = JSON.stringify(buildEnvelope(snap))
    if (utf8ByteLength(serialized) > REGIA_CACHE_MAX_BYTES) {
      const compact: RegiaSnapshotDto = {
        ...snap,
        items: snap.items.slice(0, 10),
        workers: snap.workers.map(({ recentSummary: _summary, ...rest }) => rest),
      }
      serialized = JSON.stringify(buildEnvelope(compact))
    }
    if (utf8ByteLength(serialized) > REGIA_CACHE_MAX_BYTES) {
      const minimal: RegiaSnapshotDto = {
        ...snap,
        items: [],
        bots: snap.bots.map(({ currentTask: _task, ...rest }) => rest),
        workers: snap.workers.map(({ recentSummary: _summary, ...rest }) => rest),
      }
      serialized = JSON.stringify(buildEnvelope(minimal))
    }
    if (utf8ByteLength(serialized) > REGIA_CACHE_MAX_BYTES) return
    window.localStorage.setItem(REGIA_CACHE_STORAGE_KEY, serialized)
  } catch {
    // 忽略隐私模式、配额溢出或禁用 storage 异常
  }
}

function readRegiaStorageCache(
  expectedMode: RegiaSourceMode,
): { snapshot: RegiaSnapshotDto; relayOnlineCount: number } | null {
  if (typeof window === 'undefined' || !window.localStorage) return null
  try {
    const raw = window.localStorage.getItem(REGIA_CACHE_STORAGE_KEY)
    if (!raw || raw.length > REGIA_CACHE_MAX_BYTES * 2) return null
    const parsed = JSON.parse(raw) as Partial<PersistedRegiaCacheEnvelope> | null
    if (
      !parsed ||
      typeof parsed !== 'object' ||
      parsed.version !== 2 ||
      parsed.mode !== expectedMode ||
      !parsed.snapshot ||
      typeof parsed.snapshot !== 'object'
    ) {
      return null
    }
    const baseTs =
      typeof parsed.snapshot.fetchedAt === 'number' && Number.isFinite(parsed.snapshot.fetchedAt)
        ? parsed.snapshot.fetchedAt
        : typeof parsed.savedAt === 'number' && Number.isFinite(parsed.savedAt)
          ? parsed.savedAt
          : Date.now()
    const normalized = normalizeRegiaSnapshot(parsed.snapshot, baseTs)
    if (!normalized.running && normalized.bots.length === 0) return null
    return {
      snapshot: normalized,
      relayOnlineCount: toSafeCount(parsed.relayOnlineCount),
    }
  } catch {
    return null
  }
}

export function resolveRegiaSourceMode(): RegiaSourceMode {
  return hasDesktopRegiaBridge() ? 'desktop' : 'browser-relay'
}

/**
 * 同步命中模块级 shallowRef 或有界 localStorage 缓存，实现 0ms 秒开。
 */
export function hydrateRegiaSnapshotCache(
  mode: RegiaSourceMode = resolveRegiaSourceMode(),
): RegiaSnapshotDto | null {
  if (regiaCachedSnapshot.value && regiaCachedMode.value === mode) {
    return regiaCachedSnapshot.value
  }
  const persisted = readRegiaStorageCache(mode)
  if (!persisted) return null
  regiaCachedSnapshot.value = persisted.snapshot
  regiaCachedMode.value = mode
  regiaCachedRelayOnlineCount.value = persisted.relayOnlineCount
  return persisted.snapshot
}

export function isRegiaSnapshotStale(
  maxAgeMs = REGIA_PREWARM_STALE_MS,
  mode: RegiaSourceMode = resolveRegiaSourceMode(),
  nowMs = Date.now(),
): boolean {
  const snap = hydrateRegiaSnapshotCache(mode)
  if (!snap) return true
  if (!Number.isFinite(snap.fetchedAt) || snap.fetchedAt <= 0) return true
  return nowMs - snap.fetchedAt > maxAgeMs
}

export function useRegiaSnapshotCache() {
  return {
    cachedSnapshot: regiaCachedSnapshot,
    cachedMode: regiaCachedMode,
    cachedRelayOnlineCount: regiaCachedRelayOnlineCount,
    refreshing: regiaRefreshing,
  }
}

/**
 * 单飞静默 SWR 刷新：
 * - 绝不清空已展示快照；
 * - 同模式并发请求自动复用单飞 Promise；
 * - 成功后原地平滑替换 shallowRef 并回写有界 localStorage。
 */
export function refreshRegiaSnapshot(options?: {
  force?: boolean
  mode?: RegiaSourceMode
}): Promise<RegiaSnapshotDto | null> {
  const force = Boolean(options?.force)
  const mode = options?.mode ?? resolveRegiaSourceMode()

  if (regiaInFlight && regiaInFlightMode === mode && (!force || regiaInFlightForced)) {
    return regiaInFlight
  }

  const gen = ++regiaFetchGen
  regiaRefreshing.value = true
  regiaInFlightMode = mode
  regiaInFlightForced = force

  const run = (async (): Promise<RegiaSnapshotDto | null> => {
    try {
      const bridge = typeof window !== 'undefined' ? window.waoOrcaBridge : undefined
      let next: RegiaSnapshotDto
      let relayOnline = 0

      if (mode === 'desktop' && typeof bridge?.getRegiaSnapshot === 'function') {
        const raw = await bridge.getRegiaSnapshot({ force })
        if (gen !== regiaFetchGen) return regiaCachedSnapshot.value
        next = normalizeRegiaSnapshot(raw, Date.now())
      } else {
        const nodesResp = await fetchOrcaNodes()
        if (gen !== regiaFetchGen) return regiaCachedSnapshot.value
        const nodes = Array.isArray(nodesResp?.nodes) ? nodesResp.nodes : []
        relayOnline = nodes.filter(
          (node) => node.onlineState === 'online' && node.orcaRunning,
        ).length
        next = adaptOrcaNodesToRegiaSnapshot(nodesResp, Date.now())
      }

      regiaCachedSnapshot.value = next
      regiaCachedMode.value = mode
      regiaCachedRelayOnlineCount.value = relayOnline
      writeRegiaStorageCache(mode, next, relayOnline)
      return next
    } catch (cause) {
      if (gen !== regiaFetchGen) return regiaCachedSnapshot.value
      const existing =
        regiaCachedMode.value === mode ? regiaCachedSnapshot.value : hydrateRegiaSnapshotCache(mode)
      if (existing) {
        return existing
      }
      const fallback = createRegiaOfflineSnapshot(
        cause instanceof Error ? cause.message : '读取 Orca 实时状态失败',
        hasDesktopRegiaBridge(),
        Date.now(),
      )
      regiaCachedSnapshot.value = fallback
      regiaCachedMode.value = mode
      regiaCachedRelayOnlineCount.value = 0
      return fallback
    } finally {
      if (gen === regiaFetchGen) {
        regiaRefreshing.value = false
        regiaInFlight = null
        regiaInFlightMode = null
        regiaInFlightForced = false
      }
    }
  })()

  regiaInFlight = run
  return run
}

export function clearRegiaSnapshotCache(options?: { clearStorage?: boolean }) {
  regiaFetchGen++
  regiaInFlight = null
  regiaInFlightMode = null
  regiaInFlightForced = false
  regiaRefreshing.value = false
  regiaCachedSnapshot.value = null
  regiaCachedMode.value = null
  regiaCachedRelayOnlineCount.value = 0
  if (options?.clearStorage && typeof window !== 'undefined' && window.localStorage) {
    try {
      window.localStorage.removeItem(REGIA_CACHE_STORAGE_KEY)
    } catch {
      // ignore
    }
  }
}

export function __resetRegiaCacheForTest() {
  clearRegiaSnapshotCache({ clearStorage: true })
}
