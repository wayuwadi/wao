import { http, type ApiResponse } from './http'
import type { MessageConversion } from './conversations'
import type { OrcaSendMode } from '@/utils/desktopHost'

export type OrcaNodeOnlineState = 'online' | 'sleeping_or_stale' | 'offline'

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

export interface OrcaNodesResponse {
  serverNow: string
  nodes: OrcaNode[]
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
