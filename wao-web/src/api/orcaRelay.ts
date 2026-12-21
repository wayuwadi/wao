import { http, type ApiResponse } from './http'
import type { MessageConversion } from './conversations'
import type { OrcaSendMode } from '@/utils/desktopHost'

export type OrcaNodeOnlineState = 'online' | 'sleeping_or_stale' | 'offline'

export const ORCA_NODE_STATE_LABELS: Record<OrcaNodeOnlineState, string> = {
  online: '在线',
  sleeping_or_stale: '可能休眠',
  offline: '离线',
}

const ORCA_PLATFORM_LABELS: Record<string, string> = {
  windows: 'Windows',
  win32: 'Windows',
  macos: 'macOS',
  darwin: 'macOS',
  linux: 'Linux',
}

export function formatOrcaPlatformLabel(platform?: string | null): string {
  const clean = (platform ?? '').trim()
  if (!clean) return '未知平台'
  return ORCA_PLATFORM_LABELS[clean.toLowerCase()] || clean
}

export interface OrcaNodeBot {
  id: string
  name: string
  agent: string
  paused: boolean
  specialty: string
  hasHomeChat: boolean
}

export interface OrcaNode {
  deviceId: string
  deviceLabel: string
  platform: string
  appVersion: string
  orcaInstalled: boolean
  orcaRunning: boolean
  onlineState: OrcaNodeOnlineState
  lastSeenAt: string
  bots: OrcaNodeBot[]
}

export interface OrcaAggregatedBot {
  bot: OrcaNodeBot
  preferredNode: OrcaNode
  hostNodes: OrcaNode[]
}

function nodeOnlineRank(state: OrcaNodeOnlineState): number {
  if (state === 'online') return 3
  if (state === 'sleeping_or_stale') return 2
  return 1
}

function compareHostCandidate(
  a: { node: OrcaNode; bot: OrcaNodeBot; order: number },
  b: { node: OrcaNode; bot: OrcaNodeBot; order: number },
): number {
  if (a.bot.paused !== b.bot.paused) return a.bot.paused ? 1 : -1
  const rankDiff = nodeOnlineRank(b.node.onlineState) - nodeOnlineRank(a.node.onlineState)
  if (rankDiff !== 0) return rankDiff
  const seenDiff = (b.node.lastSeenAt || '').localeCompare(a.node.lastSeenAt || '')
  if (seenDiff !== 0) return seenDiff
  return a.order - b.order
}

export function aggregateOrcaBots(nodes: OrcaNode[]): OrcaAggregatedBot[] {
  const byBotId = new Map<
    string,
    { firstOrder: number; candidates: Array<{ node: OrcaNode; bot: OrcaNodeBot; order: number }> }
  >()
  let seq = 0
  for (const node of nodes) {
    for (const bot of node.bots ?? []) {
      if (!bot?.id) continue
      const existing = byBotId.get(bot.id)
      const item = { node, bot, order: seq++ }
      if (existing) {
        if (!existing.candidates.some((c) => c.node.deviceId === node.deviceId)) {
          existing.candidates.push(item)
        }
      } else {
        byBotId.set(bot.id, { firstOrder: item.order, candidates: [item] })
      }
    }
  }
  const aggregated: Array<{ entry: OrcaAggregatedBot; order: number }> = []
  for (const group of byBotId.values()) {
    const sorted = [...group.candidates].sort(compareHostCandidate)
    const best = sorted[0]!
    aggregated.push({
      entry: {
        bot: best.bot,
        preferredNode: best.node,
        hostNodes: sorted.map((c) => c.node),
      },
      order: group.firstOrder,
    })
  }
  aggregated.sort((a, b) =>
    compareHostCandidate(
      { node: a.entry.preferredNode, bot: a.entry.bot, order: a.order },
      { node: b.entry.preferredNode, bot: b.entry.bot, order: b.order },
    ),
  )
  return aggregated.map((item) => item.entry)
}

export interface OrcaNodesResponse {
  serverNow: string
  nodes: OrcaNode[]
}

export interface OrcaBotDirectoryItem {
  botId: string
  botName: string
  nodeId: string
  nodeLabel: string
  platform: string
  onlineState: OrcaNodeOnlineState
  paused: boolean
  specialty: string
  hasHomeChat: boolean
}

export type OrcaDispatchStatus =
  | 'queued'
  | 'running'
  | 'succeeded'
  | 'failed'
  | 'cancelled'
  | 'expired'

export interface OrcaDispatch {
  id: string
  targetNodeId?: string | null
  claimedNodeId?: string | null
  botId: string
  botName: string
  mode: OrcaSendMode
  dispatchKind?: 'handoff' | 'topic_turn' | string
  targetChatId?: string | null
  resultChatId?: string | null
  roomId: string
  seqs: number[]
  includeQuotes: boolean
  selectedAttachments?: string[] | null
  status: OrcaDispatchStatus
  errorCode?: string | null
  errorMessage?: string | null
  createdAt: string
  updatedAt: string
  expiresAt: string
  finishedAt?: string | null
}

export interface CreateOrcaDispatchInput {
  clientRequestId: string
  targetNodeId?: string | null
  botId: string
  botName: string
  mode: OrcaSendMode
  roomId: string
  seqs: number[]
  includeQuotes: boolean
  selectedAttachments?: string[] | null
  instruction?: string
}

export interface CreateOrcaDispatchResponse {
  dispatch: OrcaDispatch
  conversions: MessageConversion[]
}

export interface OrcaRelayToken {
  id: string
  name: string
  tokenPrefix: string
  scopes: string[]
  createdAt: string
  lastUsedAt?: string | null
}

export interface CreatedOrcaRelayToken {
  token: OrcaRelayToken
  secret: string
}

const base = '/api/orca'

async function unwrap<T>(request: Promise<{ data: ApiResponse<T> }>): Promise<T> {
  return (await request).data.data
}

export const fetchOrcaNodes = () => unwrap<OrcaNodesResponse>(http.get(`${base}/nodes`))

export const fetchOrcaBots = () => unwrap<OrcaBotDirectoryItem[]>(http.get(`${base}/bots`))

export const deleteOrcaRelayNode = (deviceId: string) =>
  unwrap<null>(http.delete(`${base}/nodes/${encodeURIComponent(deviceId)}`))

export const fetchOrcaRelayTokens = () =>
  unwrap<OrcaRelayToken[]>(http.get(`${base}/relay-tokens`))

export const createOrcaRelayToken = (name: string) =>
  unwrap<CreatedOrcaRelayToken>(http.post(`${base}/relay-tokens`, { name }))

export const revokeOrcaRelayToken = (id: string) =>
  unwrap<null>(http.delete(`${base}/relay-tokens/${encodeURIComponent(id)}`))

export const createOrcaDispatch = (input: CreateOrcaDispatchInput) =>
  unwrap<CreateOrcaDispatchResponse>(http.post(`${base}/dispatches`, input))

export const listOrcaDispatches = (roomId?: string, limit = 20) =>
  unwrap<OrcaDispatch[]>(
    http.get(`${base}/dispatches`, {
      params: roomId ? { roomId, limit } : { limit },
    }),
  )

export const cancelOrcaDispatch = (id: string) =>
  unwrap<OrcaDispatch>(http.post(`${base}/dispatches/${encodeURIComponent(id)}/cancel`))

export function generateOrcaClientRequestId(): string {
  const raw =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID().replace(/-/g, '')
      : `${Date.now().toString(16)}${Math.random().toString(16).slice(2)}`.padEnd(32, '0')
  return `web_${raw.slice(0, 32)}`
}
