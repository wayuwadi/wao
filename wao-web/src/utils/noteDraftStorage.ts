/** 小记按成员、文档和浏览器页签保留草稿；新页签仍自动恢复最近一份。 */
const WINDOW_KEY = 'wao-note-draft-window-v2'
type Source = { owner: string; version: string }
type Stored = { raw: string; updatedAt: number; version?: string; sources?: Source[] }
const prefix = (key: string) => key + ':window-v2:'
const receipt = (key: string, owner: string) => key + ':saved-window-v3:' + owner
const versionOf = (row: Stored) => row.version ?? String(row.updatedAt)

function decode(value: string | null): Stored | null {
  if (!value) return null
  try {
    const row = JSON.parse(value) as Stored
    return typeof row.raw === 'string' && Number.isFinite(row.updatedAt) ? row : null
  } catch { return null }
}

function available(storage: Storage, key: string, owner: string) {
  const row = decode(storage.getItem(prefix(key) + owner))
  return row && storage.getItem(receipt(key, owner)) !== versionOf(row) ? row : null
}

function recoveredSources(row: Stored, owner: string): Source[] {
  return [...(row.sources ?? []).filter(source => source.owner !== owner), { owner, version: versionOf(row) }]
}
let identityError: Error | null = null

/** 页签锁只保护身份；不锁住正文，不阻止其他页签正常编辑。 */
export async function initializeNoteDraftIdentity(persistent: Storage, tab: Storage, locks?: LockManager) {
  if (!locks) throw new Error('当前浏览器无法保护小记页签草稿，请使用支持 Web Locks 的浏览器')
  const previous = tab.getItem(WINDOW_KEY)
  const claim = (id: string) => new Promise<boolean>((resolve, reject) => {
    void locks.request(`wao-note-draft:${id}`, { ifAvailable: true }, lock => {
      resolve(!!lock)
      // 浏览器在文档销毁时释放；刷新可沿用身份，复制页签不能领取同一身份。
      if (lock) return new Promise<void>(() => {})
    }).catch(reject)
  })
  if (previous && await claim(previous)) return previous
  const id = crypto.randomUUID()
  if (!await claim(id)) throw new Error('小记草稿页签身份无法独占')
  const copies: [string, string][] = []
  if (previous) {
    const suffix = `:window-v2:${previous}`
    for (let index = 0; index < persistent.length; index++) {
      const key = persistent.key(index)
      if (!key?.endsWith(suffix) || !/^(wao-note-edit-v1:|wao-quick-note-draft-v1:)/.test(key)) continue
      const base = key.slice(0, -suffix.length)
      const row = available(persistent, base, previous)
      if (row) copies.push([prefix(base) + id, JSON.stringify({ ...row, sources: recoveredSources(row, previous) })])
    }
  }
  // 完整复制后才切身份；失败保留原始副本，并让调用方明确显示存储异常。
  try {
    for (const [key, raw] of copies) persistent.setItem(key, raw)
    tab.setItem(WINDOW_KEY, id)
  } catch (error) {
    for (const [key] of copies) {
      try { persistent.removeItem(key) } catch { /* 来源未动；存储整体不可用时停止恢复操作。 */ }
    }
    throw error
  }
  return id
}

/** 在应用挂载前准备；失败不阻断其他页面，草稿操作由既有错误提示接住。 */
export async function prepareNoteDraftStorage() {
  try {
    await initializeNoteDraftIdentity(localStorage, sessionStorage, navigator.locks)
    identityError = null
    return true
  } catch {
    identityError = new Error('小记草稿保护暂不可用；请保留输入并检查浏览器存储或更新浏览器')
    return false
  }
}

export function createNoteDraftStorage(persistent: Storage, tab: Storage, owner?: string) {
  function windowId() {
    if (owner) return owner
    let id = tab.getItem(WINDOW_KEY)
    if (!id) { id = crypto.randomUUID(); tab.setItem(WINDOW_KEY, id) }
    return id
  }
  const target = (key: string) => prefix(key) + windowId()
  const initialized = (key: string) => `${key}:initialized-v2`
  function matchingSources(key: string, row: Stored) {
    const sources = new Map(row.sources?.map(source => [source.owner, source.version]))
    const known = new Map(sources).set(windowId(), versionOf(row))
    // Include identical pre-upgrade copies, before an editor normalizes their rich text.
    for (let i = 0; i < persistent.length; i++) {
      const k = persistent.key(i)
      if (!k?.startsWith(prefix(key)) || k === target(key)) continue
      const other = k.slice(prefix(key).length)
      const candidate = available(persistent, key, other)
      if (!candidate || sources.has(other)) continue
      const uneditedCopy = candidate.sources?.some(source => known.get(source.owner) === source.version && candidate.version === source.version)
      if (uneditedCopy || !candidate.version && candidate.raw === row.raw) sources.set(other, versionOf(candidate))
    }
    return [...sources].map(([owner, version]) => ({ owner, version }))
  }
  function reclaim(key: string, source: Source) {
    const mark = receipt(key, source.owner)
    if (persistent.getItem(mark) !== source.version) return
    const k = prefix(key) + source.owner
    const row = decode(persistent.getItem(k))
    if (row && versionOf(row) === source.version) persistent.removeItem(k)
    persistent.removeItem(mark)
  }
  function store(key: string, raw: string, sources?: Source[], updatedAt = Date.now(), version: string = crypto.randomUUID()) {
    persistent.setItem(target(key), JSON.stringify({ raw, updatedAt, version, sources } satisfies Stored))
    tab.setItem(initialized(key), 'true')
  }
  function write(key: string, raw: string) {
    const own = available(persistent, key, windowId())
    if (own?.version && own.raw === raw) return
    const sources = own && !own.version ? matchingSources(key, own) : own?.sources
    const updatedAt = Math.max(Date.now(), (own?.updatedAt ?? 0) + 1)
    store(key, raw, sources, updatedAt)
  }
  function read(key: string): string | null {
    const own = available(persistent, key, windowId())
    if (own) return own.raw
    const retired = persistent.getItem(receipt(key, windowId()))
    if (retired) reclaim(key, { owner: windowId(), version: retired })
    // 本页签已保存/清空后，不接管另一页签仍未提交的输入。
    if (tab.getItem(initialized(key)) === 'true') return null
    let latest: Stored | null = null
    let latestOwner = ''
    for (let index = 0; index < persistent.length; index++) {
      const candidate = persistent.key(index)
      if (!candidate?.startsWith(prefix(key))) continue
      const candidateOwner = candidate.slice(prefix(key).length)
      const row = available(persistent, key, candidateOwner)
      if (row && (!latest || row.updatedAt > latest.updatedAt)) {
        latest = row
        latestOwner = candidateOwner
      }
    }
    const legacy = persistent.getItem(key)
    const raw = latest?.raw ?? legacy
    if (raw !== null) {
      // 先复制到自己的持久键；其他窗口此后改写不会影响已恢复的草稿。
      const sources = latest ? matchingSources(key, { ...latest, sources: recoveredSources(latest, latestOwner) }) : undefined
      store(key, raw, sources, latest?.updatedAt, latest ? versionOf(latest) : undefined)
      if (raw === legacy && persistent.getItem(key) === legacy) persistent.removeItem(key)
    } else tab.setItem(initialized(key), 'true')
    return raw
  }
  function remove(key: string, expected?: string | null) {
    const own = available(persistent, key, windowId())
    if (expected !== undefined && own?.raw !== expected) return
    if (own && expected != null) {
      for (const source of matchingSources(key, own)) {
        const row = available(persistent, key, source.owner)
        if (!row || versionOf(row) !== source.version) continue
        // Mark the exact snapshot, then reclaim its bytes only while the owner is inactive.
        persistent.setItem(receipt(key, source.owner), source.version)
        void navigator.locks?.request(`wao-note-draft:${source.owner}`, { ifAvailable: true }, lock => {
          if (lock) reclaim(key, source)
        }).catch(() => { /* Its next owner read can reclaim the acknowledged snapshot. */ })
      }
    }
    persistent.removeItem(target(key))
    tab.setItem(initialized(key), 'true')
  }
  return { read, write, remove }
}

const current = () => {
  if (identityError) throw identityError
  return createNoteDraftStorage(localStorage, sessionStorage)
}
export const readNoteDraft = (key: string) => current().read(key)
export const writeNoteDraft = (key: string, raw: string) => current().write(key, raw)
export const removeNoteDraft = (key: string, expected?: string | null) => current().remove(key, expected)
