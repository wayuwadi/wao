export type MusicItem = {
  kind: 'song' | 'playlist'
  id: string
  originalId: string
  name: string
  artist: string
}
export type Library = 'daily' | 'likes' | 'created' | 'collected'
export type Control = 'prev' | 'pause' | 'resume' | 'next'
export type MusicRequest = { offset?: number } & (
  | { op: 'check' | Library | Control }
  | { op: 'search'; term: string }
  | ({ op: 'play' | 'tracks' } & Pick<MusicItem, 'kind' | 'id' | 'originalId'>)
)
export type MusicResponse =
  | { status: 'install' }
  | { status: 'configure' | 'login'; key: string }
  | { status: 'ready'; key?: string; items?: MusicItem[]; nextOffset?: number }

declare global {
  interface Window {
    waoMusic?: (args: MusicRequest) => Promise<MusicResponse>
  }
}

export function musicLink(item: Pick<MusicItem, 'kind' | 'originalId'>) {
  return `https://music.163.com/#/${item.kind}?id=${item.originalId}`
}

// Rebuild shared links from public IDs. Never forward tracking parameters or arbitrary URLs.
export function musicTarget(input: string) {
  const text = input.trim()
  const match = text.match(/https?:\/\/[^\s，。]+/i)
  if (!match) return text ? `https://music.163.com/#/search/m/?s=${encodeURIComponent(text)}&type=1` : ''
  try {
    const link = new URL(match[0])
    if (!['music.163.com', 'y.music.163.com'].includes(link.hostname)) return ''
    const path = link.hash.startsWith('#/') ? new URL(link.hash.slice(1), link.origin) : link
    const kind = path.pathname.match(/^\/(?:m\/)?(song|playlist)\/?$/)?.[1]
    const originalId = path.searchParams.get('id') ?? ''
    if ((kind === 'song' || kind === 'playlist') && /^\d{1,20}$/.test(originalId)) {
      return musicLink({ kind, originalId })
    }
  } catch { /* Invalid share links stay in the field for correction. */ }
  return ''
}

export function setupCommand(status?: MusicResponse) {
  if (status?.status === 'install') return 'npm install -g @music163/ncm-cli@0.1.7'
  if (!status?.key || !/^[a-f0-9]{64}$/.test(status.key)) return ''
  const configure = status.status === 'configure' ? 'ncm-cli configure && ' : ''
  const action = status.status === 'ready' ? 'logout' : 'login'
  return `(export HOME="$HOME/.local/share/wao-music/${status.key}" && cd "$HOME" && ${configure}ncm-cli ${action})`
}
