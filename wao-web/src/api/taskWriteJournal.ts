import { desktopHost } from '@/utils/desktopHost'

export class TaskWriteStorageUnavailable extends Error {
  constructor() { super('暂时无法记录本次修改，本次尚未发送') }
}

// Resolve only after transaction commit. Request success alone can precede a quota abort.
async function browserRecord(key: string, value?: string): Promise<string | null> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('wao-task-operations', 1)
    request.onupgradeneeded = () => request.result.createObjectStore('pending')
    request.onerror = () => reject(request.error)
    request.onblocked = () => reject(new TaskWriteStorageUnavailable())
    request.onsuccess = () => resolve(request.result)
  })
  try {
    return await new Promise<string | null>((resolve, reject) => {
      const tx = db.transaction('pending', value === undefined ? 'readonly' : 'readwrite')
      const store = tx.objectStore('pending')
      const read = value === undefined ? store.get(key) : null
      if (value !== undefined) {
        if (value) store.put(value, key)
        else store.delete(key)
      }
      tx.oncomplete = () => resolve(read?.result ?? null)
      tx.onabort = () => reject(tx.error)
    })
  } finally { db.close() }
}

/** Existing operation IDs must be reconciled even after an upgrade. Web Locks serialize per account/task. */
export function taskWriteJournal(account: string, key: string, storage?: Storage) {
  const native = desktopHost()
  const legacy = () => storage ?? window.localStorage
  const record = async (value?: string): Promise<string | null> => {
    try {
      if (!storage && native?.taskRecord) return await native.taskRecord(account, key, value)
      if (!storage && typeof indexedDB !== 'undefined') return await browserRecord(key, value)
      if (value === undefined) return legacy().getItem(key)
      if (value) legacy().setItem(key, value)
      else legacy().removeItem(key)
      return null
    } catch { throw new TaskWriteStorageUnavailable() }
  }
  let old = false
  return {
    async read() {
      let raw: string | null
      try { raw = legacy().getItem(key) } catch { throw new TaskWriteStorageUnavailable() }
      old = !!raw
      return raw || await record()
    },
    async write(raw: string) {
      await record(raw)
      old = false
    },
    async clear(operation: string) {
      if (!old && !storage && native?.taskRecord && native.clearTaskRecord) {
        await native.clearTaskRecord(account, key, operation)
        return
      }
      const raw = old ? legacy().getItem(key) : await record()
      if (!raw || JSON.parse(raw).operation !== operation) return
      if (old) legacy().removeItem(key)
      else await record('')
    },
  }
}
