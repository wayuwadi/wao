// A tab keeps its own draft even when the same room is open in a detached window.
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
export async function accessAttachmentDraft(roomKey: string, files?: File[]) {
  let tab = sessionStorage.getItem(tabKey)
  if (!tab) {
    tab = crypto.randomUUID()
    sessionStorage.setItem(tabKey, tab)
  }
  const key = tab + '.' + roomKey
  const db = await open()
  return new Promise<File[]>((resolve, reject) => {
    const tx = db.transaction('drafts', files ? 'readwrite' : 'readonly')
    const store = tx.objectStore('drafts')
    const request = files
      ? files.length
        ? store.put(files, key)
        : store.delete(key)
      : store.get(key)
    tx.oncomplete = () => resolve(files || request.result || [])
    tx.onerror = tx.onabort = () => reject(tx.error)
  })
}
