import type { Message } from '@/api/conversations'

export function selectionKey(messages: Pick<Message, 'seq' | 'revision'>[]) {
  return messages.map((m) => m.seq + '.' + m.revision).join(',')
}

interface Draft {
  key: string
  text: string
  id: string
}

export function conversationNoteDrafts(owner: string, room: string, joinedSeq: number) {
  const storageKey = 'wao.im.noteDrafts.' + JSON.stringify([owner, room, joinedSeq])
  function all(): Draft[] {
    try {
      const items = JSON.parse(sessionStorage.getItem(storageKey) || '[]')
      return Array.isArray(items)
        ? items.filter(
            (d) =>
              d &&
              typeof d.key === 'string' &&
              typeof d.text === 'string' &&
              typeof d.id === 'string',
          )
        : []
    } catch {
      return []
    }
  }
  function write(items: Draft[]) {
    try {
      if (items.length) sessionStorage.setItem(storageKey, JSON.stringify(items.slice(-6)))
      else sessionStorage.removeItem(storageKey)
    } catch {
      /* Storage can be disabled by the browser. */
    }
  }
  return {
    get: (key: string) => all().find((d) => d.key === key),
    save: (entry: Draft) => write([...all().filter((d) => d.key !== entry.key), entry]),
    remove: (key: string) => write(all().filter((d) => d.key !== key)),
  }
}
