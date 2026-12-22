import { publicOrigin } from '@/utils/share'
import type { ExcalidrawInitialDataState } from '@excalidraw/excalidraw/types'
import type { DrawingEngine } from '@/types/drawingDirectory'
import type { DrawioEnvelope } from '@/utils/drawioScene'
import { http, type ApiResponse } from './http'

export type DrawingShareValidity = '1h' | '1d' | '7d' | 'permanent'

export interface DrawingShareLink {
  id: string
  createdAt: string
  expiresAt: string | null
  token: string | null
}

export interface SharedDrawing {
  title: string
  engine?: DrawingEngine
  revision: number
  updatedAt: string
  expiresAt: string | null
  partial?: boolean
  scene: ExcalidrawInitialDataState | DrawioEnvelope | null
}

const managementPath = (id: string) => `/api/drawings/${encodeURIComponent(id)}/public-shares`

export async function listDrawingShares(id: string, signal?: AbortSignal) {
  return (await http.get<ApiResponse<DrawingShareLink[]>>(managementPath(id), { signal })).data.data
}

export async function createDrawingShare(id: string, validity: DrawingShareValidity) {
  return (await http.post<ApiResponse<DrawingShareLink>>(managementPath(id), { validity })).data.data
}

export async function revokeDrawingShare(id: string, shareId: string) {
  await http.delete(`${managementPath(id)}/${encodeURIComponent(shareId)}`)
}

export function drawingShareUrl(token: string) {
  const url = new URL('/s/drawing', publicOrigin())
  url.hash = token
  return url.href
}
