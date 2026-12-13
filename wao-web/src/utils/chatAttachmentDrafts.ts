// A tab keeps its own draft even when the same room is open in a detached window.
export interface StoredAttachmentDraft {
  key: string
  file: File
  inline: boolean
}

const tabKey = 'wao.im.draftTab'
const pending = new Map<string, Promise<StoredAttachmentDraft[]>>()
const retryable = new Set(['AbortError', 'InvalidStateError', 'TimeoutError', 'UnknownError'])
let database: Promise<IDBDatabase> | undefined
function open() {
  if (database) return database
  const opening = new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open('wao-chat-attachment-drafts', 1)
    req.onupgradeneeded = () => req.result.createObjectStore('drafts')
    req.onsuccess = () => {
      const db = req.result
      const forget = () => {
        if (database === opening) database = undefined
      }
      db.onclose = forget
      db.onversionchange = () => {
        db.close()
        forget()
      }
      resolve(db)
    }
    req.onerror = () => reject(req.error)
  }).catch(error => {
    database = undefined
    throw error
  })
  database = opening
  return opening
}

function normalizeDrafts(raw: unknown): StoredAttachmentDraft[] {
  if (!Array.isArray(raw)) return []
  const result: StoredAttachmentDraft[] = []
  for (const item of raw) {
    if (item instanceof File) {
      result.push({ key: crypto.randomUUID(), file: item, inline: false })
    } else if (ArrayBuffer.isView(item?.bytes) && typeof item.name === 'string' && typeof item.key === 'string') {
      const file = new File([item.bytes], item.name, { type: item.type, lastModified: item.lastModified })
      result.push({ key: item.key, inline: !!item.inline, file })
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

async function runTransaction(key: string, entries?: StoredAttachmentDraft[], asBytes = false) {
  // Some WebKit stores reject Blob/File values. Read bytes before opening a short-lived transaction.
  const records = asBytes && entries ? await Promise.all(entries.map(async ({ key, inline, file }) => ({
    key, inline, name: file.name, type: file.type, lastModified: file.lastModified, bytes: new Uint8Array(await file.arrayBuffer()),
  }))) : entries
  const db = await open()
  return new Promise<StoredAttachmentDraft[]>((resolve, reject) => {
    const tx = db.transaction('drafts', entries ? 'readwrite' : 'readonly')
    const store = tx.objectStore('drafts')
    const request = entries
      ? entries.length
        ? store.put(records, key)
        : store.delete(key)
      : store.get(key)
    tx.oncomplete = () => resolve(entries || normalizeDrafts(request.result))
    tx.onabort = () => reject(tx.error ?? new DOMException('Attachment draft transaction aborted', 'AbortError'))
  })
}

async function runWithRetry(key: string, entries?: StoredAttachmentDraft[]) {
  for (const delay of [100, 300]) {
    try {
      return await runTransaction(key, entries)
    } catch (error) {
      if (!(error instanceof DOMException)) throw error
      if (entries?.length && (error.name === 'UnknownError' || error.name === 'DataCloneError'))
        return runTransaction(key, entries, true)
      if (!retryable.has(error.name)) throw error
      await new Promise(resolve => setTimeout(resolve, delay))
    }
  }
  return runTransaction(key, entries)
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
  // IndexedDB needs plain objects. Keep edits and clears ordered even during a retry or remount.
  const snapshot = entries?.map(({ key, file, inline }) => ({ key, file, inline }))
  const operation = Promise.resolve(pending.get(key)).catch(() => undefined)
    .then(() => runWithRetry(key, snapshot))
  pending.set(key, operation)
  try {
    return await operation
  } finally {
    if (pending.get(key) === operation) pending.delete(key)
  }
}
