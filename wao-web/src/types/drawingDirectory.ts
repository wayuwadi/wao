export type DrawingEngine = 'excalidraw' | 'drawio'

export interface DrawingFileSummary {
  kbId?: string | null
  docId?: string | null
  id: string
  title: string
  engine?: DrawingEngine
  revision: number
  createdAt: string
  updatedAt: string
}

export interface DrawingFile extends DrawingFileSummary {
  sceneJson: string
  canShare?: boolean
  syncedFromRevision?: number
}

export interface DrawingGroup { id: string; name: string }
export interface DrawingGroupIndex { groups: DrawingGroup[]; assignments: { fileId: string; groupId: string }[]; order?: string[]; revision?: number }
