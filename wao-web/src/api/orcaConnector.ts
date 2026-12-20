import { http, type ApiResponse } from './http'

export interface ConnectorTokenDto {
  id: string
  name: string
  tokenPrefix: string
  scopes: string[]
  createdAt: string
  lastUsedAt?: string | null
  lastVerifiedAt?: string | null
}

export interface CreateConnectorTokenRequest {
  name: string
}

export interface CreatedConnectorTokenDto {
  token: ConnectorTokenDto
  secret: string
}

export interface ConnectorWebhookDto {
  id: string
  botId: string
  botName: string
  urlHint: string
  enabled: boolean
  lastDeliveredAt?: string | null
  lastError?: string | null
  updatedAt?: string | null
}

export interface UpsertConnectorWebhookRequest {
  botName: string
  webhookUrl?: string
  enabled?: boolean
}

const base = '/api/orca/connector'

async function unwrap<T>(request: Promise<{ data: ApiResponse<T> }>): Promise<T> {
  return (await request).data.data
}

export const listConnectorTokens = () =>
  unwrap<ConnectorTokenDto[]>(http.get(`${base}/tokens`))

export const createConnectorToken = (input: CreateConnectorTokenRequest) =>
  unwrap<CreatedConnectorTokenDto>(http.post(`${base}/tokens`, input))

export const revokeConnectorToken = (id: string) =>
  unwrap<void>(http.delete(`${base}/tokens/${encodeURIComponent(id)}`))

export const listConnectorWebhooks = () =>
  unwrap<ConnectorWebhookDto[]>(http.get(`${base}/webhooks`))

export const upsertConnectorWebhook = (botId: string, input: UpsertConnectorWebhookRequest) =>
  unwrap<ConnectorWebhookDto>(http.put(`${base}/webhooks/${encodeURIComponent(botId)}`, input))

export const deleteConnectorWebhook = (botId: string) =>
  unwrap<void>(http.delete(`${base}/webhooks/${encodeURIComponent(botId)}`))
