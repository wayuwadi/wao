export interface DrawingDraft {
  id: string
  memberId: string
  revision: number
  sceneJson: string
  pendingSave?: { sceneJson: string; revision: number }
  updatedAt: number
}

const DB_NAME = 'wao-drawing-drafts'
const STORE_NAME = 'member-drafts'
const SCENE_STORE = 'last-open-scenes'
const DB_VERSION = 2

function database(name = DB_NAME, version = DB_VERSION, store = STORE_NAME): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(name, version)
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(store)) {
        request.result.createObjectStore(store, { keyPath: 'key' })
      }
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error ?? new Error('打开草图本机草稿失败'))
  })
}

function requestResult<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error ?? new Error('草图本机草稿操作失败'))
  })
}

const key = (memberId: string, id: string) => JSON.stringify([memberId, id])

function completed(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve()
    transaction.onerror = transaction.onabort = () =>
      reject(transaction.error ?? new Error('本机草稿未能写入'))
  })
}

export async function readDrawingDraft(
  memberId: string,
  id: string,
  allowLegacy: boolean | Promise<boolean> = false,
): Promise<DrawingDraft | null> {
  const db = await database()
  try {
    const row = await requestResult(
      db.transaction(STORE_NAME).objectStore(STORE_NAME).get(key(memberId, id)),
    )
    if (row) return row
    // Only a successfully authorized personal drawing establishes the owner of a
    // legacy draft. Shared drawings must never adopt another member's old draft.
    if (db.objectStoreNames.contains('drafts') && await allowLegacy) {
      const legacy = await requestResult(db.transaction('drafts').objectStore('drafts').get(id))
      if (legacy) {
        const draft = { ...legacy, memberId }
        const transaction = db.transaction([STORE_NAME, 'drafts'], 'readwrite')
        const done = completed(transaction)
        transaction.objectStore(STORE_NAME).put({ ...draft, key: key(memberId, id) })
        transaction.objectStore('drafts').delete(id)
        await done
        return draft
      }
    }
    return null
  } finally {
    db.close()
  }
}

export async function writeDrawingDraft(draft: DrawingDraft): Promise<void> {
  const db = await database()
  try {
    const transaction = db.transaction(STORE_NAME, 'readwrite')
    const done = completed(transaction)
    transaction.objectStore(STORE_NAME).put({ ...draft, key: key(draft.memberId, draft.id) })
    await done
  } finally {
    db.close()
  }
}

export async function removeDrawingDraft(memberId: string, id: string): Promise<void> {
  const db = await database()
  try {
    const transaction = db.transaction(STORE_NAME, 'readwrite')
    const done = completed(transaction)
    transaction.objectStore(STORE_NAME).delete(key(memberId, id))
    await done
  } finally {
    db.close()
  }
}

// Only a server-confirmed scene goes here. Drafts keep their own optimistic revision.
// Keep one snapshot per account/member so the cache does not grow with every opened file.
export type DrawingSnapshot = { id: string; revision: number; sceneJson: string }
export async function readDrawingSnapshot(scope: string, id: string): Promise<DrawingSnapshot | undefined> {
  const db = await database('wao-drawing-cache', 1, SCENE_STORE)
  try {
    const row = await requestResult(db.transaction(SCENE_STORE).objectStore(SCENE_STORE).get(scope))
    return row?.id === id && typeof row.sceneJson === 'string' && Number.isInteger(row.revision) ? row : undefined
  } finally { db.close() }
}

export async function writeDrawingSnapshot(scope: string, file: DrawingSnapshot) {
  const db = await database('wao-drawing-cache', 1, SCENE_STORE)
  try {
    const tx = db.transaction(SCENE_STORE, 'readwrite')
    const done = completed(tx)
    tx.objectStore(SCENE_STORE).put({ key: scope, id: file.id, revision: file.revision, sceneJson: file.sceneJson })
    await done
  } finally { db.close() }
}

export async function forgetDrawingSnapshot(scope: string, id: string) {
  const db = await database('wao-drawing-cache', 1, SCENE_STORE)
  try {
    const tx = db.transaction(SCENE_STORE, 'readwrite')
    const done = completed(tx)
    const store = tx.objectStore(SCENE_STORE)
    const read = store.get(scope)
    read.onsuccess = () => { if (read.result?.id === id) store.delete(scope) }
    await done
  } finally { db.close() }
}
