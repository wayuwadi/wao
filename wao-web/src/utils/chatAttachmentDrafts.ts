// A tab keeps its own draft even when the same room is open in a detached window.
export interface StoredAttachmentDraft {
  key: string
  file: File
  inline: boolean
}

const tabKey = 'wao.im.draftTab'
let database: Promise<IDBDatabase> | undefined
function open() {
  return (database ??= new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open('wao-chat-attachment-drafts', 1)
    req.onupgradeneeded = () => req.result.createObjectStore('drafts')
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => {
      database = undefined
      reject(req.error)
    }
  }))
}

function normalizeDrafts(raw: unknown): StoredAttachmentDraft[] {
  if (!Array.isArray(raw)) return []
  const result: StoredAttachmentDraft[] = []
  for (const item of raw) {
    if (item instanceof File) {
      result.push({ key: crypto.randomUUID(), file: item, inline: false })
    } else if (
      item &&
      typeof item === 'object' &&
      'file' in item &&
      item.file instanceof File &&
      typeof (item as { key?: unknown }).key === 'string'
    ) {
      const typed = item as { key: string; file: File; inline?: boolean }
      result.push({ key: typed.key, file: typed.file, inline: !!typed.inline })
    }
  }
  return result
}

export async function accessAttachmentDraft(
  roomKey: string,
  entries?: StoredAttachmentDraft[],
): Promise<StoredAttachmentDraft[]> {
  let tab = sessionStorage.getItem(tabKey)
  if (!tab) {
    tab = crypto.randomUUID()
    sessionStorage.setItem(tabKey, tab)
  }
  const key = tab + '.' + roomKey
  const db = await open()
  return new Promise<StoredAttachmentDraft[]>((resolve, reject) => {
    const tx = db.transaction('drafts', entries ? 'readwrite' : 'readonly')
    const store = tx.objectStore('drafts')
    const request = entries
      ? entries.length
        ? store.put(entries.map(({ key, file, inline }) => ({ key, file, inline })), key)
        : store.delete(key)
      : store.get(key)
    tx.oncomplete = () => resolve(entries || normalizeDrafts(request.result))
    tx.onerror = tx.onabort = () => reject(tx.error)
  })
}
