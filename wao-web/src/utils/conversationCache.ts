import type { Inbox, Page } from '@/api/conversations'

export interface CachedConversationPage {
  roomId: string
  joinedSeq: number
  lastSeq: number
  page: Page
  fetchedAt: number
}

export interface CachedConversationAvatar {
  url: string
  blob: Blob
}

export interface LoadedConversationCache {
  inbox?: Inbox
  pages: CachedConversationPage[]
  avatars: CachedConversationAvatar[]
}

interface StoredInboxSnapshot {
  scope: string
  kind: 'inbox'
  inbox: Inbox
  savedAt: number
}

interface StoredPageSnapshot {
  scope: string
  kind: 'page'
  roomId: string
  joinedSeq: number
  lastSeq: number
  page: Page
  fetchedAt: number
}

interface StoredAvatarSnapshot {
  scope: string
  url: string
  blob: Blob
  savedAt: number
}

const DB_NAME = 'wao-conversation-cache'
const DB_VERSION = 1
const SNAPSHOTS_STORE = 'snapshots'
const AVATARS_STORE = 'avatars'
const MAX_CACHED_PAGES = 20
const MAX_CACHED_AVATARS = 128
const RETRYABLE = new Set(['AbortError', 'InvalidStateError', 'TimeoutError', 'UnknownError'])

let database: Promise<IDBDatabase> | undefined

function available(): boolean {
  return typeof indexedDB !== 'undefined'
}

function inboxKey(scope: string): string {
  return 'inbox:' + scope
}

function pageKey(scope: string, roomId: string): string {
  return 'page:' + scope + ':' + roomId
}

function avatarKey(scope: string, url: string): string {
  return scope + '\0' + url
}

// IndexedDB 结构化克隆不接受 Vue Proxy，写入前先转为纯 JSON 对象。
function clonePlain<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

function openDatabase(): Promise<IDBDatabase> {
  if (database) return database
  const opening = new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION)
    req.onupgradeneeded = () => {
      const db = req.result
      if (!db.objectStoreNames.contains(SNAPSHOTS_STORE)) {
        const snapshots = db.createObjectStore(SNAPSHOTS_STORE)
        snapshots.createIndex('scope', 'scope', { unique: false })
      }
      if (!db.objectStoreNames.contains(AVATARS_STORE)) {
        const avatars = db.createObjectStore(AVATARS_STORE)
        avatars.createIndex('scope', 'scope', { unique: false })
      }
    }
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
  }).catch((error) => {
    database = undefined
    throw error
  })
  database = opening
  return opening
}

async function runWithRetry<T>(task: (db: IDBDatabase) => Promise<T>): Promise<T> {
  for (const delay of [80, 240]) {
    try {
      const db = await openDatabase()
      return await task(db)
    } catch (error) {
      if (!(error instanceof DOMException) || !RETRYABLE.has(error.name)) throw error
      await new Promise((resolve) => setTimeout(resolve, delay))
    }
  }
  const db = await openDatabase()
  return task(db)
}

function txDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve()
    tx.onabort = () => reject(tx.error ?? new DOMException('Conversation cache aborted', 'AbortError'))
    tx.onerror = () => reject(tx.error ?? new DOMException('Conversation cache failed', 'UnknownError'))
  })
}

async function loadEntriesByScope<T>(
  store: IDBObjectStore,
  scope: string,
): Promise<Array<{ key: IDBValidKey; value: T }>> {
  const results: Array<{ key: IDBValidKey; value: T }> = []
  const source: IDBObjectStore | IDBIndex = store.indexNames.contains('scope')
    ? store.index('scope')
    : store
  const range = store.indexNames.contains('scope') ? IDBKeyRange.only(scope) : undefined
  await new Promise<void>((resolve, reject) => {
    const req = source.openCursor(range)
    req.onsuccess = () => {
      const cursor = req.result
      if (!cursor) {
        resolve()
        return
      }
      const value = cursor.value as { scope?: string } | undefined
      if (value?.scope === scope) {
        results.push({ key: cursor.primaryKey, value: value as T })
      }
      cursor.continue()
    }
    req.onerror = () => reject(req.error)
  })
  return results
}

export async function loadConversationCache(scope: string): Promise<LoadedConversationCache> {
  if (!available() || !scope) return { pages: [], avatars: [] }
  try {
    return await runWithRetry(async (db) => {
      const tx = db.transaction([SNAPSHOTS_STORE, AVATARS_STORE], 'readonly')
      const snapshotsStore = tx.objectStore(SNAPSHOTS_STORE)
      const avatarsStore = tx.objectStore(AVATARS_STORE)
      const [snapshotEntries, avatarEntries] = await Promise.all([
        loadEntriesByScope<StoredInboxSnapshot | StoredPageSnapshot>(snapshotsStore, scope),
        loadEntriesByScope<StoredAvatarSnapshot>(avatarsStore, scope),
      ])
      await txDone(tx)

      let inbox: Inbox | undefined
      const pages: CachedConversationPage[] = []
      for (const { value } of snapshotEntries) {
        if (value.kind === 'inbox' && value.inbox && Array.isArray(value.inbox.rooms)) {
          inbox = { ...value.inbox, calls: [], urgent: [] }
        } else if (
          value.kind === 'page' &&
          typeof value.roomId === 'string' &&
          value.page &&
          Array.isArray(value.page.messages)
        ) {
          pages.push({
            roomId: value.roomId,
            joinedSeq: Number(value.joinedSeq ?? 0),
            lastSeq: Number(value.lastSeq ?? 0),
            page: value.page,
            fetchedAt: Number(value.fetchedAt ?? 0),
          })
        }
      }
      pages.sort((a, b) => a.fetchedAt - b.fetchedAt)

      const avatars: CachedConversationAvatar[] = []
      for (const { value } of avatarEntries) {
        if (typeof value.url === 'string' && value.blob instanceof Blob && value.blob.size > 0) {
          avatars.push({ url: value.url, blob: value.blob })
        }
      }
      return { inbox, pages, avatars }
    })
  } catch {
    return { pages: [], avatars: [] }
  }
}

export async function saveInboxCache(scope: string, inbox: Inbox): Promise<void> {
  if (!available() || !scope) return
  try {
    const plain = clonePlain<Inbox>({
      rooms: inbox.rooms,
      people: inbox.people,
      calls: [],
      urgent: [],
      latestClientVersion: inbox.latestClientVersion ?? null,
    })
    await runWithRetry(async (db) => {
      const tx = db.transaction(SNAPSHOTS_STORE, 'readwrite')
      const store = tx.objectStore(SNAPSHOTS_STORE)
      const payload: StoredInboxSnapshot = {
        scope,
        kind: 'inbox',
        inbox: plain,
        savedAt: Date.now(),
      }
      store.put(payload, inboxKey(scope))
      await txDone(tx)
    })
  } catch {
    /* 持久化缓存为可选增强能力。 */
  }
}

export async function savePageCache(
  scope: string,
  roomId: string,
  entry: { joinedSeq: number; lastSeq: number; page: Page; fetchedAt: number },
): Promise<void> {
  if (!available() || !scope || !roomId) return
  try {
    const plainPage = clonePlain(entry.page)
    await runWithRetry(async (db) => {
      const tx = db.transaction(SNAPSHOTS_STORE, 'readwrite')
      const store = tx.objectStore(SNAPSHOTS_STORE)
      const payload: StoredPageSnapshot = {
        scope,
        kind: 'page',
        roomId,
        joinedSeq: entry.joinedSeq,
        lastSeq: entry.lastSeq,
        page: plainPage,
        fetchedAt: entry.fetchedAt,
      }
      store.put(payload, pageKey(scope, roomId))
      const entries = await loadEntriesByScope<StoredInboxSnapshot | StoredPageSnapshot>(store, scope)
      const pages = entries
        .filter((item): item is { key: IDBValidKey; value: StoredPageSnapshot } => item.value.kind === 'page')
        .sort((a, b) => a.value.fetchedAt - b.value.fetchedAt)
      if (pages.length > MAX_CACHED_PAGES) {
        for (const stale of pages.slice(0, pages.length - MAX_CACHED_PAGES)) {
          store.delete(stale.key)
        }
      }
      await txDone(tx)
    })
  } catch {
    /* 持久化缓存为可选增强能力。 */
  }
}

export async function deletePageCache(scope: string, roomId: string): Promise<void> {
  if (!available() || !scope || !roomId) return
  try {
    await runWithRetry(async (db) => {
      const tx = db.transaction(SNAPSHOTS_STORE, 'readwrite')
      tx.objectStore(SNAPSHOTS_STORE).delete(pageKey(scope, roomId))
      await txDone(tx)
    })
  } catch {
    /* 持久化缓存为可选增强能力。 */
  }
}

export async function pruneRoomPages(
  scope: string,
  validJoinedSeqs: Map<string, number>,
): Promise<void> {
  if (!available() || !scope) return
  try {
    await runWithRetry(async (db) => {
      const tx = db.transaction(SNAPSHOTS_STORE, 'readwrite')
      const store = tx.objectStore(SNAPSHOTS_STORE)
      const entries = await loadEntriesByScope<StoredInboxSnapshot | StoredPageSnapshot>(store, scope)
      for (const item of entries) {
        if (item.value.kind !== 'page') continue
        const joinedSeq = validJoinedSeqs.get(item.value.roomId)
        if (joinedSeq === undefined || joinedSeq !== item.value.joinedSeq) {
          store.delete(item.key)
        }
      }
      await txDone(tx)
    })
  } catch {
    /* 持久化缓存为可选增强能力。 */
  }
}

export async function saveAvatarCache(scope: string, url: string, blob: Blob): Promise<void> {
  if (!available() || !scope || !url || !blob.size) return
  try {
    await runWithRetry(async (db) => {
      const tx = db.transaction(AVATARS_STORE, 'readwrite')
      const store = tx.objectStore(AVATARS_STORE)
      const payload: StoredAvatarSnapshot = {
        scope,
        url,
        blob,
        savedAt: Date.now(),
      }
      store.put(payload, avatarKey(scope, url))
      const entries = await loadEntriesByScope<StoredAvatarSnapshot>(store, scope)
      if (entries.length > MAX_CACHED_AVATARS) {
        entries.sort((a, b) => a.value.savedAt - b.value.savedAt)
        for (const stale of entries.slice(0, entries.length - MAX_CACHED_AVATARS)) {
          store.delete(stale.key)
        }
      }
      await txDone(tx)
    })
  } catch {
    /* 持久化缓存为可选增强能力。 */
  }
}

export async function clearConversationCache(scope: string): Promise<void> {
  if (!available() || !scope) return
  try {
    await runWithRetry(async (db) => {
      const tx = db.transaction([SNAPSHOTS_STORE, AVATARS_STORE], 'readwrite')
      const snapshotsStore = tx.objectStore(SNAPSHOTS_STORE)
      const avatarsStore = tx.objectStore(AVATARS_STORE)
      const [snapshotEntries, avatarEntries] = await Promise.all([
        loadEntriesByScope(snapshotsStore, scope),
        loadEntriesByScope(avatarsStore, scope),
      ])
      for (const item of snapshotEntries) snapshotsStore.delete(item.key)
      for (const item of avatarEntries) avatarsStore.delete(item.key)
      await txDone(tx)
    })
  } catch {
    /* 持久化缓存为可选增强能力。 */
  }
}
