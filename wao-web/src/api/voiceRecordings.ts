import { http, type ApiResponse } from './http'
import { VOICE_ANALYSIS_PREF_KEY, validateTemplatesPayload, type VoiceAnalysisTemplate } from '@/utils/voiceRecordingContent'

export interface VoiceRecordingFolder {
  id: string
  name: string
  sortOrder: number
  count: number
  createdAt?: string
  updatedAt?: string
}

export interface VoiceRecordingFoldersResponse {
  folders: VoiceRecordingFolder[]
  totalCount: number
  uncategorizedCount: number
}

export interface VoiceRecordingSummary {
  id: string
  folderId: string | null
  source: string
  externalVoiceId: string
  externalVersion: number
  title: string
  recordedAt: number
  durationMs: number
  excerpt: string
  hasRawHtml: boolean
  hasAnalysis: boolean
  userEdited: boolean
  waoTemplateId: string | null
  archivedDocId: string | null
  createdAt?: string
  updatedAt?: string
}

export interface VoiceRecordingDetail {
  id: string
  folderId: string | null
  source: string
  externalVoiceId: string
  externalVersion: number
  title: string
  recordedAt: number
  durationMs: number
  transcriptText: string
  rawHtml: string | null
  shareToken: string | null
  editableMarkdown: string | null
  userEdited: boolean
  waoAnalysisJson: string | null
  waoTemplateId: string | null
  archivedDocId: string | null
  createdAt?: string
  updatedAt?: string
}

export interface VoiceRecordingSyncRequest {
  source: string
  externalVoiceId: string
  externalVersion: number
  title: string
  recordedAt: number
  durationMs: number
  transcriptText: string
  rawHtml?: string | null
  shareToken?: string | null
}

export interface VoiceRecordingSyncResponse {
  id: string
  status: 'created' | 'updated' | 'unchanged'
  externalVersion: number
  userEditedProtected: boolean
  title: string
}

export interface CreateVoiceRecordingPayload {
  title: string
  transcriptText: string
  rawHtml?: string | null
  shareToken?: string | null
  folderId?: string | null
  source?: string
  externalVoiceId?: string
  externalVersion?: number
  recordedAt?: number
  durationMs?: number
}

export interface PatchVoiceRecordingPayload {
  title?: string
  folderId?: string | null
  clearFolder?: boolean
  editableMarkdown?: string
  waoAnalysisJson?: string
  waoTemplateId?: string
}

export interface AnalyzeVoiceRecordingPayload {
  templateId?: string
  promptText?: string
  applyResult?: boolean
}

export interface AnalyzeVoiceRecordingResponse {
  recording: VoiceRecordingDetail
  analysisJson: string
  templateId: string
  applied: boolean
}

export interface ConvertVoiceActionTodoResponse {
  taskId: string
  title: string
  alreadyConverted: boolean
  recording: VoiceRecordingDetail
}

export interface ArchiveVoiceRecordingPayload {
  kbId: string
  folderId?: string
  mode: 'editable' | 'analysis'
  title?: string
}

export interface ArchiveVoiceRecordingResponse {
  docId: string
  kbId: string
  folderId: string
  title: string
  kbUrl: string
  recording: VoiceRecordingDetail
}

export interface WaoVoiceSyncStatus {
  available?: boolean
  directoryFound?: boolean
  enabled: boolean
  totalFinal?: number
  availableCount?: number
  pendingCount?: number
  syncedCount?: number
  syncing?: boolean
  lastSyncAt?: number | null
  lastSyncedAt?: number | null
  error?: string
  message?: string
}

export interface NormalizedWaoVoiceSyncStatus {
  available: boolean
  directoryFound: boolean
  enabled: boolean
  totalFinal: number
  pendingCount: number
  syncing: boolean
  lastSyncAt: number | null
  error?: string
}

export interface WaoVoiceSyncImportResult {
  total?: number
  created?: number
  updated?: number
  skipped?: number
  failed?: number
  imported?: number
  unchanged?: number
}

export interface NormalizedWaoVoiceSyncImportResult {
  total: number
  created: number
  updated: number
  skipped: number
  failed: number
}

export interface WaoVoiceSyncImportProgress {
  done: number
  total: number
}

export interface WaoVoiceSyncEvent {
  id?: string
  title?: string
  status?: 'created' | 'updated' | 'unchanged'
  externalVersion?: number
  userEditedProtected?: boolean
  mode?: 'auto' | 'live' | 'manual'
  silent?: boolean
}

export interface WaoVoiceSyncBridge {
  getStatus(): Promise<WaoVoiceSyncStatus>
  setEnabled(enabled: boolean): Promise<WaoVoiceSyncStatus | boolean | void>
  importHistory(options?: { limit?: number }): Promise<WaoVoiceSyncImportResult>
  onSynced(cb: (event: WaoVoiceSyncEvent) => void): (() => void) | Promise<() => void>
  onImportProgress?(cb: (progress: WaoVoiceSyncImportProgress) => void): (() => void) | Promise<() => void>
}

export function normalizeVoiceSyncStatus(
  raw: WaoVoiceSyncStatus | null | undefined,
): NormalizedWaoVoiceSyncStatus {
  const directoryFound = Boolean(raw?.available ?? raw?.directoryFound)
  const totalFinal = raw?.totalFinal ?? raw?.availableCount ?? 0
  const pendingCount = raw?.pendingCount ?? Math.max(0, totalFinal - (raw?.syncedCount ?? 0))
  const syncing = Boolean(raw?.syncing)
  const lastSyncAt = raw?.lastSyncAt ?? raw?.lastSyncedAt ?? null
  const error = raw?.error ?? raw?.message
  return {
    available: directoryFound,
    directoryFound,
    enabled: Boolean(raw?.enabled),
    totalFinal,
    pendingCount,
    syncing,
    lastSyncAt,
    ...(error ? { error } : {}),
  }
}

export function normalizeVoiceImportResult(
  raw: WaoVoiceSyncImportResult | null | undefined,
): NormalizedWaoVoiceSyncImportResult {
  const created = raw?.created ?? raw?.imported ?? 0
  const updated = raw?.updated ?? 0
  const skipped = raw?.skipped ?? raw?.unchanged ?? 0
  const failed = raw?.failed ?? 0
  const total = raw?.total ?? created + updated + skipped + failed
  return { total, created, updated, skipped, failed }
}

declare global {
  interface Window {
    waoVoiceSync?: WaoVoiceSyncBridge
  }
}

export async function fetchVoiceRecordingFolders(): Promise<VoiceRecordingFoldersResponse> {
  const res = await http.get<ApiResponse<VoiceRecordingFoldersResponse>>('/api/voice-recordings/folders')
  return res.data.data
}

export async function createVoiceRecordingFolder(
  name: string,
  sortOrder?: number,
): Promise<VoiceRecordingFolder> {
  const res = await http.post<ApiResponse<VoiceRecordingFolder>>('/api/voice-recordings/folders', {
    name,
    ...(sortOrder !== undefined ? { sortOrder } : {}),
  })
  return res.data.data
}

export async function updateVoiceRecordingFolder(
  id: string,
  body: { name?: string; sortOrder?: number },
): Promise<VoiceRecordingFolder> {
  const res = await http.put<ApiResponse<VoiceRecordingFolder>>(
    `/api/voice-recordings/folders/${encodeURIComponent(id)}`,
    body,
  )
  return res.data.data
}

export async function deleteVoiceRecordingFolder(id: string): Promise<void> {
  await http.delete<ApiResponse<void>>(`/api/voice-recordings/folders/${encodeURIComponent(id)}`)
}

export async function fetchVoiceRecordings(params?: {
  folderId?: string
  keyword?: string
}): Promise<VoiceRecordingSummary[]> {
  const res = await http.get<ApiResponse<VoiceRecordingSummary[]>>('/api/voice-recordings', {
    params: {
      ...(params?.folderId ? { folderId: params.folderId } : {}),
      ...(params?.keyword ? { keyword: params.keyword } : {}),
    },
  })
  return res.data.data
}

export async function fetchVoiceRecordingDetail(id: string): Promise<VoiceRecordingDetail> {
  const res = await http.get<ApiResponse<VoiceRecordingDetail>>(
    `/api/voice-recordings/${encodeURIComponent(id)}`,
  )
  return res.data.data
}

export async function createVoiceRecording(
  body: CreateVoiceRecordingPayload,
): Promise<VoiceRecordingDetail> {
  const res = await http.post<ApiResponse<VoiceRecordingDetail>>('/api/voice-recordings', body)
  return res.data.data
}

export async function patchVoiceRecording(
  id: string,
  body: PatchVoiceRecordingPayload,
): Promise<VoiceRecordingDetail> {
  const res = await http.patch<ApiResponse<VoiceRecordingDetail>>(
    `/api/voice-recordings/${encodeURIComponent(id)}`,
    body,
  )
  return res.data.data
}

export async function deleteVoiceRecording(id: string): Promise<void> {
  await http.delete<ApiResponse<void>>(`/api/voice-recordings/${encodeURIComponent(id)}`)
}

export async function analyzeVoiceRecording(
  id: string,
  body: AnalyzeVoiceRecordingPayload,
): Promise<AnalyzeVoiceRecordingResponse> {
  const res = await http.post<ApiResponse<AnalyzeVoiceRecordingResponse>>(
    `/api/voice-recordings/${encodeURIComponent(id)}/analyze`,
    body,
    { timeout: 120_000 },
  )
  return res.data.data
}

export async function convertVoiceActionToTodo(
  recordingId: string,
  actionId: string,
  body?: { text?: string; dueDate?: string; pr?: string },
): Promise<ConvertVoiceActionTodoResponse> {
  const res = await http.post<ApiResponse<ConvertVoiceActionTodoResponse>>(
    `/api/voice-recordings/${encodeURIComponent(recordingId)}/actions/${encodeURIComponent(actionId)}/todo`,
    body ?? {},
  )
  return res.data.data
}

export async function archiveVoiceRecording(
  recordingId: string,
  body: ArchiveVoiceRecordingPayload,
): Promise<ArchiveVoiceRecordingResponse> {
  const res = await http.post<ApiResponse<ArchiveVoiceRecordingResponse>>(
    `/api/voice-recordings/${encodeURIComponent(recordingId)}/archive`,
    body,
  )
  return res.data.data
}

export async function fetchVoiceAnalysisTemplates(): Promise<VoiceAnalysisTemplate[]> {
  try {
    const res = await http.get<ApiResponse<{ value: string }>>(
      `/api/preferences/${VOICE_ANALYSIS_PREF_KEY}`,
    )
    const raw = res.data.data?.value?.trim()
    if (!raw) return []
    const parsed = JSON.parse(raw) as unknown
    if (!Array.isArray(parsed)) return []
    return parsed
      .filter(
        (item): item is VoiceAnalysisTemplate =>
          Boolean(item) &&
          typeof item === 'object' &&
          typeof (item as VoiceAnalysisTemplate).id === 'string' &&
          typeof (item as VoiceAnalysisTemplate).name === 'string' &&
          typeof (item as VoiceAnalysisTemplate).prompt === 'string',
      )
      .slice(0, 8)
  } catch {
    return []
  }
}

export async function saveVoiceAnalysisTemplates(
  templates: VoiceAnalysisTemplate[],
): Promise<void> {
  const check = validateTemplatesPayload(templates)
  if (!check.ok) {
    throw new Error(check.error)
  }
  await http.put<ApiResponse<void>>(`/api/preferences/${VOICE_ANALYSIS_PREF_KEY}`, {
    value: check.serialized,
  })
}
