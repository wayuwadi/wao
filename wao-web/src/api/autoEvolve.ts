import { http, type ApiResponse } from './http'

export type AutoEvolveStatus = 'RUNNING' | 'STOPPING' | 'STOPPED' | 'COMPLETED' | 'FAILED'
export type AutoEvolveScope = 'all' | 'pc' | 'ios' | 'polish'

export interface AutoEvolveQuotaHint {
  agyWeeklyRemainPct: number | null
  agyFiveHourRemainPct: number | null
  codexRemainPct: number | null
  agyWeeklyResetAt?: number | null
  agyFiveHourResetAt?: number | null
  codexResetAt?: number | null
  recommendedMinQuotaPct?: number | null
  recommendReason?: string | null
}

export interface AutoEvolveDeliveredPr {
  number: number
  title: string
  url: string
  sha: string
}

export interface AutoEvolveEvent {
  at: string
  stage: string
  summary: string
}

export interface AutoEvolveRun {
  id: string
  ownerMemberId: string
  status: AutoEvolveStatus
  scope: AutoEvolveScope
  focusPrompt: string | null
  autoDecide: boolean
  stopAt: string
  maxRounds: number
  currentRound: number
  minQuotaPct: number
  dispatchId: string | null
  stopReason: string | null
  deliveredPrs: AutoEvolveDeliveredPr[]
  events: AutoEvolveEvent[]
  summaryMarkdown: string | null
  startedAt: string
  endedAt: string | null
  updatedAt: string
  orcaOnline: boolean
  notice: string | null
}

export interface AutoEvolveCurrentResponse {
  active: AutoEvolveRun | null
  recent: AutoEvolveRun[]
  quotaHint: AutoEvolveQuotaHint
  orcaOnline: boolean
}

export interface StartAutoEvolvePayload {
  durationMinutes?: number
  stopAt?: string
  maxRounds: number
  minQuotaPct: number
  scope: AutoEvolveScope
  focusPrompt?: string
  autoDecide: boolean
}

export async function fetchAutoEvolveCurrent(): Promise<AutoEvolveCurrentResponse> {
  const { data } = await http.get<ApiResponse<AutoEvolveCurrentResponse>>('/api/auto-evolve/current')
  return data.data
}

export async function fetchAutoEvolveRuns(limit = 20): Promise<AutoEvolveRun[]> {
  const { data } = await http.get<ApiResponse<AutoEvolveRun[]>>('/api/auto-evolve/runs', {
    params: { limit },
  })
  return Array.isArray(data.data) ? data.data : []
}

export async function startAutoEvolveRun(payload: StartAutoEvolvePayload): Promise<AutoEvolveRun> {
  const { data } = await http.post<ApiResponse<AutoEvolveRun>>('/api/auto-evolve/runs', payload)
  return data.data
}

export async function stopAutoEvolveRun(runId: string): Promise<AutoEvolveRun> {
  const { data } = await http.post<ApiResponse<AutoEvolveRun>>(
    `/api/auto-evolve/runs/${encodeURIComponent(runId)}/stop`,
  )
  return data.data
}
