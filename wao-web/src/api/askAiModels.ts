import { http, type ApiResponse } from './http'

export type AskAiModelStatus = 'available' | 'cooling_down'

export interface AskAiModelOption {
  key: string
  agent: string
  agentLabel: string
  modelId: string
  label: string
  description: string
  isDefault: boolean
  defaultEffort: string | null
  efforts: string[]
  status: AskAiModelStatus
  available: boolean
  cooldownUntil: string | null
  cooldownRemainingSeconds: number
  cooldownReason: string | null
}

export interface AskAiModelGroup {
  agent: string
  label: string
  isDefault: boolean
  models: AskAiModelOption[]
}

export interface AskAiModelCatalog {
  provider: 'orca' | 'codex' | string
  defaultSelection: string
  healthy: boolean
  stale: boolean
  updatedAt: string | null
  statusMessage: string
  groups: AskAiModelGroup[]
}

export interface AskAiExecutionMeta {
  requestedModel?: string | null
  usedAgent?: string | null
  usedModel?: string | null
  usedModelLabel?: string | null
  fallbackTriggered?: boolean
  fallbackReason?: string | null
  fallbackNotice?: string | null
}

export async function fetchAskAiModels(): Promise<AskAiModelCatalog> {
  return (
    await http.get<ApiResponse<AskAiModelCatalog>>('/api/assistant/ask-models', {
      headers: { 'Cache-Control': 'no-cache' },
    })
  ).data.data
}

export async function refreshAskAiModels(): Promise<AskAiModelCatalog> {
  return (
    await http.post<ApiResponse<AskAiModelCatalog>>('/api/assistant/ask-models/refresh', null, {
      timeout: 35_000,
    })
  ).data.data
}
