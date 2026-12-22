import { http, type ApiResponse } from './http'
import type { Doc } from '@/types'
import type { LibraryItems } from '@excalidraw/excalidraw/types'

import type { DrawingEngine, DrawingFileSummary, DrawingFile, DrawingGroupIndex, DrawingGroup } from '../types/drawingDirectory'
export type { DrawingEngine, DrawingFileSummary, DrawingFile, DrawingGroupIndex, DrawingGroup } from '../types/drawingDirectory'

export interface DrawingFileVersion {
  revision: number
  createdAt: string
}

async function data<T>(request: Promise<{ data: ApiResponse<T> }>): Promise<T> {
  return (await request).data.data
}

export const fetchDrawings = () =>
  data(http.get<ApiResponse<DrawingFileSummary[]>>('/api/drawings'))

export const fetchDrawingLibrary = (signal?: AbortSignal) =>
  data(http.get<ApiResponse<LibraryItems>>('/api/drawings/library', { signal }))

export const updateDrawingLibrary = (upsert: LibraryItems, remove: string[], signal?: AbortSignal) =>
  data(http.patch<ApiResponse<LibraryItems>>('/api/drawings/library', { upsert, remove }, { signal }))

export interface FetchDrawingOptions {
  bypassLocalCache?: boolean
  resetLocal?: boolean
}

export async function fetchDrawing(
  id: string,
  signal?: AbortSignal,
  known?: Pick<DrawingFile, 'id' | 'revision' | 'sceneJson'>,
  options?: FetchDrawingOptions,
): Promise<DrawingFile> {
  const headers: Record<string, string> = {}
  if (options?.bypassLocalCache) headers['X-WAO-Bypass-Local-Cache'] = '1'
  if (options?.resetLocal) headers['X-WAO-Reset-Local'] = '1'
  const file = await data(http.get<ApiResponse<Omit<DrawingFile, 'sceneJson'> & { sceneJson?: string }>>(`/api/drawings/${id}`, {
    timeout: 120_000,
    signal,
    params: known ? { knownRevision: known.revision } : undefined,
    ...(Object.keys(headers).length ? { headers } : {}),
  }))
  if (typeof file.sceneJson === 'string') return { ...file, sceneJson: file.sceneJson }
  if (known?.id === id && file.id === id && known.revision === file.revision) {
    return { ...file, sceneJson: known.sceneJson }
  }
  throw new Error('草图文件缺少画布内容，请重试')
}

export const createDrawing = (
  title?: string, groupId?: string, initial?: { sceneJson?: string; requestId?: string; engine?: DrawingEngine },
) => data(http.post<ApiResponse<DrawingFile>>('/api/drawings', { title, groupId, ...initial }))

export interface DrawingAiJob {
  id: string
  status: 'queued' | 'running' | 'succeeded' | 'failed'
  result: string | null
  message: string | null
}

export const startDrawingPhoto = (referenceId: string, requestId: string, signal: AbortSignal) =>
  data(http.post<ApiResponse<DrawingAiJob>>('/api/drawings/photo-jobs', { referenceId, requestId }, { signal }))

export const fetchDrawingPhoto = (id: string, signal: AbortSignal) =>
  data(http.get<ApiResponse<DrawingAiJob>>(`/api/drawings/photo-jobs/${encodeURIComponent(id)}`, {
    signal, headers: { 'Cache-Control': 'no-cache' },
  }))

export const startDrawingLayout = (graph: string, requestId: string, signal: AbortSignal) =>
  data(http.post<ApiResponse<DrawingAiJob>>('/api/drawings/layout-jobs', { graph, requestId }, { signal }))

export const fetchDrawingLayout = (id: string, signal: AbortSignal) =>
  data(http.get<ApiResponse<DrawingAiJob>>(`/api/drawings/layout-jobs/${encodeURIComponent(id)}`, {
    signal, headers: { 'Cache-Control': 'no-cache' },
  }))

export const saveDrawing = (
  id: string,
  sceneJson: string,
  revision: number,
  options?: { bypassLocalCache?: boolean },
) =>
  data(
    http.put<ApiResponse<DrawingFile>>(
      `/api/drawings/${id}`,
      { sceneJson, revision },
      {
        timeout: 120_000,
        ...(options?.bypassLocalCache ? { headers: { 'X-WAO-Bypass-Local-Cache': '1' } } : {}),
      },
    ),
  )

export const fetchDrawingVersions = (id: string) =>
  data(http.get<ApiResponse<DrawingFileVersion[]>>(`/api/drawings/${id}/versions`))

export const restoreDrawingVersion = (id: string, version: number, revision: number) =>
  data(
    http.post<ApiResponse<DrawingFile>>(`/api/drawings/${id}/versions/${version}/restore`, {
      revision,
    }),
  )

export const renameDrawing = (id: string, title: string) =>
  data(http.patch<ApiResponse<DrawingFileSummary>>(`/api/drawings/${id}`, { title }))

export const collectDrawing = (id: string, target: { kbId: string; folderId: string; revision: number }) =>
  data(http.post<ApiResponse<Doc>>(`/api/drawings/${encodeURIComponent(id)}/knowledge`, target))

export const deleteDrawing = (id: string) =>
  data(http.post<ApiResponse<null>>(`/api/drawings/${id}/trash`))

export const fetchDrawingGroups = () => data(http.get<ApiResponse<DrawingGroupIndex>>('/api/drawings/groups'))
export const createDrawingGroup = (name: string) => data(http.post<ApiResponse<DrawingGroup>>('/api/drawings/groups', { name }))
export const renameDrawingGroup = (id: string, name: string) => data(http.patch<ApiResponse<void>>(`/api/drawings/groups/${encodeURIComponent(id)}`, { name }))
export const deleteDrawingGroup = (id: string) => data(http.delete<ApiResponse<void>>(`/api/drawings/groups/${encodeURIComponent(id)}`))
export const moveDrawing = (id: string, groupId: string | null) => data(http.put<ApiResponse<void>>(`/api/drawings/${encodeURIComponent(id)}/group`, { groupId }))
export const copyDrawing = (id: string) => data(http.post<ApiResponse<DrawingFile>>(`/api/drawings/${encodeURIComponent(id)}/copy`))

export const saveDrawingOrder = (order: string[], revision: number) => data(http.put<ApiResponse<number>>('/api/drawings/order', { order, revision }))
