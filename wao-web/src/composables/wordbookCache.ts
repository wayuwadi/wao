import type { Word } from '@/api/lookup'

// Keep a few pages in this workspace only. Never persist private translations in browser storage.
const pages = new Map<string, Word[]>()
let account = ''
export function invalidateWordbook(owner: string) {
  if (account === owner) pages.clear()
}
export function wordbookCache(owner: string) {
  if (account !== owner) {
    pages.clear()
    account = owner
  }
  return {
    read(key: string) {
      if (owner && account === owner) return pages.get(key)
    },
    write(key: string, words: Word[]) {
      if (!owner || account !== owner) return
      pages.delete(key)
      pages.set(key, words)
      if (pages.size > 8) pages.delete(pages.keys().next().value!)
    },
    clear: () => invalidateWordbook(owner),
  }
}
