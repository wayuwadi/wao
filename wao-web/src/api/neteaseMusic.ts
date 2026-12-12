export type MusicAction = 'open' | 'status' | 'toggle' | 'prev' | 'next' | 'close'

export interface PlayerState {
  open: boolean
  failed?: boolean
  needsLogin?: boolean
  title?: string
  artist?: string
  time?: string
  playing?: boolean
}

declare global {
  interface Window {
    waoMusic?: (args: { op: MusicAction }) => Promise<PlayerState>
  }
}

export function musicProgress(time?: string) {
  const parts = time?.match(/^(\d+):(\d\d)\s*\/\s*(\d+):(\d\d)$/)
  if (!parts) return 0
  const duration = Number(parts[3]) * 60 + Number(parts[4])
  const elapsed = Number(parts[1]) * 60 + Number(parts[2])
  return duration ? Math.min(100, 100 * elapsed / duration) : 0
}
