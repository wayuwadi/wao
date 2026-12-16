import { computed, shallowRef } from 'vue'
import { chatEmojiPack } from '@/utils/chatEmoji'

type Entry = [string, number]
type Kind = 'composer' | 'reaction'
export interface EmojiHistoryRequest {
  scope: string
  kind: Kind
  seed: Entry[]
  pick?: string
}
const items = new Map(chatEmojiPack.items.map(item => [item.key, item]))
const memory = new Map<string, Entry[]>()
const latest = new Map<string, EmojiHistoryRequest>()
let writes = Promise.resolve()

function read(key: string) {
  try { return JSON.parse(localStorage.getItem(key) ?? 'null') as unknown }
  catch { return null }
}

function normalize(value: unknown, kind: Kind): Entry[] {
  const found = new Map<string, number>()
  if (Array.isArray(value)) for (const entry of value) {
    const [id, count] = Array.isArray(entry) ? entry : [entry, 1]
    if (typeof id !== 'string' || !items.has(id) || (kind === 'composer' && items.get(id)?.daily)) continue
    if (!found.has(id)) found.set(id, Number.isSafeInteger(count) && count > 0 ? Math.min(count, 1_000_000) : 1)
  }
  const entries = [...found.entries()]
  return kind === 'composer' ? entries.slice(0, 8) : entries.sort((a, b) => b[1] - a[1])
}

// Older reaction palettes stored labels in the value. Keep their counts even
// if the displayed name changes, and retain entries outside the top fourteen.
function previousReactions(member: string) {
  const key = 'wao.im.reactions.' + member
  const recent = read(key)
  const counts = read(key + '.count')
  const usage = counts && typeof counts === 'object' ? counts as Record<string, unknown> : {}
  return [...(Array.isArray(recent) ? recent : []), ...Object.keys(usage)]
    .filter((value): value is string => typeof value === 'string' && value.startsWith('fs|'))
    .map(value => [value.split('|')[1], usage[value] ?? 1])
}

export function useChatEmojiHistory(scope: string | undefined, kind: Kind, member?: string) {
  const key = kind === 'composer' ? 'wao.im.composer-emoji.' + scope : 'wao.im.reactions.v2.' + scope
  function local() {
    if (!scope) return []
    const saved = memory.get(key) ?? read(key) ?? (member ? previousReactions(member) : [])
    return normalize(saved, kind)
  }
  const entries = shallowRef<Entry[]>(local())
  function store(value: Entry[]) {
    entries.value = value
    try {
      localStorage.setItem(key, JSON.stringify(kind === 'composer' ? value.map(([id]) => id) : value))
      memory.delete(key)
    } catch { memory.set(key, value) }
  }
  // The main window and the Mac chat helper have separate WebKit stores.
  // Submit individual picks in order, never replace another window's history.
  function sync(seed: Entry[], pick?: string) {
    const native = window.waoChatEmojiHistory
    if (!scope || !native) return
    const request = { scope, kind, seed, pick }
    latest.set(key, request)
    writes = writes.then(async () => {
      const result = await native(request)
      if (latest.get(key) === request && Array.isArray(result)) store(normalize(result, kind))
    }).catch(() => { /* Older desktop versions can still use local history. */ }).finally(() => {
      if (latest.get(key) === request) latest.delete(key)
    })
  }
  sync(entries.value)
  function remember(id: string) {
    if (!scope || !items.has(id) || (kind === 'composer' && items.get(id)?.daily)) return
    const seed = local()
    const count = seed.find(([name]) => name === id)?.[1] ?? 0
    const next: Entry[] = [[id, count + 1], ...seed.filter(([name]) => name !== id)]
    store(normalize(next, kind))
    sync(seed, id)
  }
  const recent = computed(() => entries.value.slice(0, kind === 'composer' ? 8 : 14).map(([id]) => items.get(id)!))
  return { recent, remember }
}
