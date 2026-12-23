import type { Router, RouteLocationNormalized, RouteLocationRaw } from 'vue-router'

export type KnowledgeDocLocation = { kb: string; doc: string }
export type KnowledgeSessionLocation =
  | { kind: 'notes' }
  | { kind: 'drawings'; drawing?: string }
  | { kind: 'kb'; kb: string; doc?: string }

type PendingResumedTarget =
  | { kind: 'kb'; kb: string; doc?: string }
  | { kind: 'drawings'; drawing: string }

const LOCATION_KEY_PREFIX = 'wao-knowledge-last-location-v1:'
const LEGACY_SESSION_KEY_PREFIX = 'wao-knowledge-session-location-v1:'
const LAST_DOC_KEY_PREFIX = 'wao-knowledge-last-document-v1:'

const parsedLocationCache = new Map<string, { raw: string; location: KnowledgeSessionLocation }>()
const fallbackLocationMemory = new Map<string, KnowledgeSessionLocation>()
const pendingResumedTargets = new Map<string, PendingResumedTarget>()

const validId = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9_-]{1,120}$/.test(value)

function parseSessionLocation(raw: unknown): KnowledgeSessionLocation | null {
  if (!raw || typeof raw !== 'object') return null
  const candidate = raw as Record<string, unknown>
  if (candidate.kind === 'notes') return { kind: 'notes' }
  if (candidate.kind === 'drawings') {
    return validId(candidate.drawing)
      ? { kind: 'drawings', drawing: candidate.drawing }
      : { kind: 'drawings' }
  }
  if (candidate.kind === 'kb' && validId(candidate.kb) && candidate.kb !== 'kb-notes') {
    return validId(candidate.doc)
      ? { kind: 'kb', kb: candidate.kb, doc: candidate.doc }
      : { kind: 'kb', kb: candidate.kb }
  }
  return null
}

function docLocationOf(route: RouteLocationNormalized): KnowledgeDocLocation | null {
  if (route.path !== '/knowledge' && !route.path.startsWith('/kb/')) return null
  const kb = route.params.id || route.query.kb
  const doc = route.query.doc
  return validId(kb) && validId(doc) && kb !== 'kb-notes' ? { kb, doc } : null
}

export function sessionLocationOf(route: RouteLocationNormalized): KnowledgeSessionLocation | null {
  if (route.path === '/notes') return { kind: 'notes' }
  if (route.path === '/drawings') {
    return validId(route.query.drawing)
      ? { kind: 'drawings', drawing: route.query.drawing }
      : { kind: 'drawings' }
  }
  if (route.path === '/knowledge' || route.path.startsWith('/kb/')) {
    const kb = route.params.id || route.query.kb
    const doc = route.query.doc
    if (validId(kb) && kb !== 'kb-notes') {
      return validId(doc) ? { kind: 'kb', kb, doc } : { kind: 'kb', kb }
    }
  }
  return null
}

function toRouteTarget(location: KnowledgeSessionLocation): RouteLocationRaw {
  if (location.kind === 'notes') return { path: '/notes', replace: true }
  if (location.kind === 'drawings') {
    return location.drawing
      ? { path: '/drawings', query: { drawing: location.drawing }, replace: true }
      : { path: '/drawings', replace: true }
  }
  return {
    path: '/knowledge',
    query: location.doc ? { kb: location.kb, doc: location.doc } : { kb: location.kb },
    replace: true,
  }
}

export function lastKnowledgeDocument(identity: string): KnowledgeDocLocation | null {
  if (!identity) return null
  try {
    const saved = JSON.parse(localStorage.getItem(LAST_DOC_KEY_PREFIX + identity) || 'null')
    if (saved && validId(saved.kb) && validId(saved.doc) && saved.kb !== 'kb-notes') {
      return { kb: saved.kb, doc: saved.doc }
    }
  } catch { /* Invalid or unavailable browser memory does not block navigation. */ }
  return null
}

function readRawLocation(identity: string): { raw: string | null; fromLegacy: boolean } {
  const raw = localStorage.getItem(LOCATION_KEY_PREFIX + identity)
  if (raw !== null) return { raw, fromLegacy: false }
  try {
    const legacy = sessionStorage.getItem(LEGACY_SESSION_KEY_PREFIX + identity)
    if (legacy !== null) return { raw: legacy, fromLegacy: true }
  } catch { /* Unavailable sessionStorage does not block reading localStorage. */ }
  return { raw: null, fromLegacy: false }
}

export function lastKnowledgeSessionLocation(identity: string): KnowledgeSessionLocation | null {
  if (!identity) return null
  try {
    const { raw, fromLegacy } = readRawLocation(identity)
    if (!raw) {
      parsedLocationCache.delete(identity)
      return null
    }
    const cached = parsedLocationCache.get(identity)
    if (cached && cached.raw === raw) return cached.location
    const parsed = parseSessionLocation(JSON.parse(raw))
    if (!parsed) {
      parsedLocationCache.delete(identity)
      return null
    }
    parsedLocationCache.set(identity, { raw, location: parsed })
    if (fromLegacy) {
      try {
        localStorage.setItem(LOCATION_KEY_PREFIX + identity, raw)
      } catch { /* Best-effort migration from legacy sessionStorage. */ }
    }
    return parsed
  } catch {
    return fallbackLocationMemory.get(identity) ?? null
  }
}

export function rememberKnowledgeSessionLocation(identity: string, location: KnowledgeSessionLocation) {
  if (!identity) return
  const normalized = parseSessionLocation(location)
  if (!normalized) return
  const raw = JSON.stringify(normalized)
  parsedLocationCache.set(identity, { raw, location: normalized })
  try {
    localStorage.setItem(LOCATION_KEY_PREFIX + identity, raw)
    fallbackLocationMemory.delete(identity)
  } catch {
    fallbackLocationMemory.set(identity, normalized)
  }
}

export function clearKnowledgeSessionLocation(identity: string) {
  if (!identity) return
  parsedLocationCache.delete(identity)
  fallbackLocationMemory.delete(identity)
  pendingResumedTargets.delete(identity)
  try {
    localStorage.removeItem(LOCATION_KEY_PREFIX + identity)
  } catch { /* Unavailable localStorage does not block navigation. */ }
  try {
    sessionStorage.removeItem(LEGACY_SESSION_KEY_PREFIX + identity)
  } catch { /* Unavailable sessionStorage does not block navigation. */ }
}

/** 标记本次通过「知识库」主导航恢复的知识库目标，供数据异步加载完成后安全兜底回退到小记。 */
export function isResumedKnowledgeTarget(identity: string, kb: string, doc?: string): boolean {
  if (!identity || !kb) return false
  const pending = pendingResumedTargets.get(identity)
  if (!pending || pending.kind !== 'kb' || pending.kb !== kb) return false
  return (pending.doc ?? '') === (doc ?? '')
}

/** 标记本次通过「知识库」主导航恢复的具体画板目标，供画板列表异步加载完成后安全兜底回退到小记。 */
export function isResumedKnowledgeDrawing(identity: string, drawingId: string): boolean {
  if (!identity || !drawingId) return false
  const pending = pendingResumedTargets.get(identity)
  return pending?.kind === 'drawings' && pending.drawing === drawingId
}

export function clearResumedKnowledgeTarget(identity: string) {
  if (identity) pendingResumedTargets.delete(identity)
}

/**
 * 知识库主导航跳转策略（按账号持久化到 localStorage + 内存缓存）：
 * 1. 从其他主菜单切回「知识库」或冷启动重启后首次进入 `/knowledge` 时，自动回到上次打开的精确位置
 *    （具体文档、具体画板、画板墙、知识库首页或小记）；
 * 2. 仅在首次全新使用（无任何历史记录）或上次记录的文档/画板/知识库已删除/无权限时，安全回退到「小记」；
 * 3. 显式携带 query/hash 或直接 URL 跳转始终优先，不被覆盖。
 */
export function installKnowledgeResume(
  router: Router,
  identity: () => string,
  isLocationValid?: (location: KnowledgeSessionLocation) => boolean,
) {
  const removeBefore = router.beforeEach((to) => {
    if (to.path !== '/knowledge' || Object.keys(to.query).length || to.hash) return
    const id = identity()
    if (!id) return
    const saved = lastKnowledgeSessionLocation(id)
    if (!saved) {
      pendingResumedTargets.delete(id)
      return { path: '/notes', replace: true }
    }
    if (isLocationValid && !isLocationValid(saved)) {
      clearKnowledgeSessionLocation(id)
      return { path: '/notes', replace: true }
    }
    if (saved.kind === 'kb') {
      pendingResumedTargets.set(id, { kind: 'kb', kb: saved.kb, doc: saved.doc })
    } else if (saved.kind === 'drawings' && saved.drawing) {
      pendingResumedTargets.set(id, { kind: 'drawings', drawing: saved.drawing })
    } else {
      pendingResumedTargets.delete(id)
    }
    return toRouteTarget(saved)
  })

  const removeAfter = router.afterEach((to, _from, failure) => {
    if (failure) return
    const id = identity()
    if (!id) return
    const sessionLocation = sessionLocationOf(to)
    if (sessionLocation) {
      rememberKnowledgeSessionLocation(id, sessionLocation)
      if (sessionLocation.kind === 'notes' || (sessionLocation.kind === 'drawings' && !sessionLocation.drawing)) {
        pendingResumedTargets.delete(id)
      }
    }
    const docLocation = docLocationOf(to)
    if (docLocation) {
      try {
        localStorage.setItem(LAST_DOC_KEY_PREFIX + id, JSON.stringify(docLocation))
      } catch { /* Session remains usable. */ }
    }
  })

  return () => {
    removeBefore()
    removeAfter()
  }
}

/** 移除或删除知识库后，清除指向该库的持久化记忆与上次阅读文档记录。 */
export function forgetKnowledgeResume(identity: string, ids: ReadonlySet<string>) {
  if (!identity || !ids.size) return
  const pending = pendingResumedTargets.get(identity)
  if (pending?.kind === 'kb' && ids.has(pending.kb)) pendingResumedTargets.delete(identity)
  const savedSession = lastKnowledgeSessionLocation(identity)
  if (savedSession?.kind === 'kb' && ids.has(savedSession.kb)) {
    clearKnowledgeSessionLocation(identity)
  }
  const key = LAST_DOC_KEY_PREFIX + identity
  try {
    const saved = JSON.parse(localStorage.getItem(key) || 'null')
    if (saved && ids.has(saved.kb)) localStorage.removeItem(key)
  } catch { /* 不可用的浏览器存储不影响个人清单。 */ }
}

/** 仅清除上次阅读文档快捷记录，保留知识库首页等位置记忆。 */
export function forgetLastKnowledgeDocument(identity: string, docId: string) {
  if (!identity || !docId) return
  const pending = pendingResumedTargets.get(identity)
  if (pending?.kind === 'kb' && pending.doc === docId) pendingResumedTargets.delete(identity)
  const key = LAST_DOC_KEY_PREFIX + identity
  try {
    const saved = JSON.parse(localStorage.getItem(key) || 'null')
    if (saved && saved.doc === docId) localStorage.removeItem(key)
  } catch { /* 不可用的浏览器存储不影响后续导航。 */ }
}

/** 删除或归档文档后，清除指向该文档的持久化记忆与上次阅读文档记录。 */
export function forgetKnowledgeDocument(identity: string, docId: string) {
  if (!identity || !docId) return
  forgetLastKnowledgeDocument(identity, docId)
  const savedSession = lastKnowledgeSessionLocation(identity)
  if (savedSession?.kind === 'kb' && savedSession.doc === docId) {
    clearKnowledgeSessionLocation(identity)
  }
}

/** 删除画板或画板不可访问后，清除指向该画板的持久化记忆。 */
export function forgetKnowledgeDrawing(identity: string, drawingId: string) {
  if (!identity || !drawingId) return
  const pending = pendingResumedTargets.get(identity)
  if (pending?.kind === 'drawings' && pending.drawing === drawingId) pendingResumedTargets.delete(identity)
  const savedSession = lastKnowledgeSessionLocation(identity)
  if (savedSession?.kind === 'drawings' && savedSession.drawing === drawingId) {
    clearKnowledgeSessionLocation(identity)
  }
}

/** 文档跨知识库移动后，同步更新持久化记忆中的知识库 ID。 */
export function updateKnowledgeDocumentKb(identity: string, docId: string, targetKbId: string) {
  if (!identity || !validId(docId) || !validId(targetKbId) || targetKbId === 'kb-notes') return
  const pending = pendingResumedTargets.get(identity)
  if (pending?.kind === 'kb' && pending.doc === docId) {
    pendingResumedTargets.set(identity, { kind: 'kb', kb: targetKbId, doc: docId })
  }
  const savedSession = lastKnowledgeSessionLocation(identity)
  if (savedSession?.kind === 'kb' && savedSession.doc === docId) {
    rememberKnowledgeSessionLocation(identity, { kind: 'kb', kb: targetKbId, doc: docId })
  }
  const key = LAST_DOC_KEY_PREFIX + identity
  try {
    const saved = JSON.parse(localStorage.getItem(key) || 'null')
    if (saved && saved.doc === docId) {
      localStorage.setItem(key, JSON.stringify({ kb: targetKbId, doc: docId }))
    }
  } catch { /* 不可用的浏览器存储不影响后续导航。 */ }
}

/** 本地离线 ID 收敛为远端 ID 时同步更新持久化记忆。 */
export function replaceKnowledgeDocId(identity: string, localId: string, remoteId: string) {
  if (!identity || !validId(localId) || !validId(remoteId) || localId === remoteId) return
  const pending = pendingResumedTargets.get(identity)
  if (pending?.kind === 'kb' && pending.doc === localId) {
    pendingResumedTargets.set(identity, { kind: 'kb', kb: pending.kb, doc: remoteId })
  }
  const savedSession = lastKnowledgeSessionLocation(identity)
  if (savedSession?.kind === 'kb' && savedSession.doc === localId) {
    rememberKnowledgeSessionLocation(identity, { kind: 'kb', kb: savedSession.kb, doc: remoteId })
  }
  const key = LAST_DOC_KEY_PREFIX + identity
  try {
    const saved = JSON.parse(localStorage.getItem(key) || 'null')
    if (saved && saved.doc === localId) {
      localStorage.setItem(key, JSON.stringify({ kb: saved.kb, doc: remoteId }))
    }
  } catch { /* ignore */ }
}

export function replaceKnowledgeKbId(identity: string, localId: string, remoteId: string) {
  if (!identity || !validId(localId) || !validId(remoteId) || localId === remoteId) return
  const pending = pendingResumedTargets.get(identity)
  if (pending?.kind === 'kb' && pending.kb === localId) {
    pendingResumedTargets.set(identity, { kind: 'kb', kb: remoteId, doc: pending.doc })
  }
  const savedSession = lastKnowledgeSessionLocation(identity)
  if (savedSession?.kind === 'kb' && savedSession.kb === localId) {
    rememberKnowledgeSessionLocation(identity, { kind: 'kb', kb: remoteId, doc: savedSession.doc })
  }
  const key = LAST_DOC_KEY_PREFIX + identity
  try {
    const saved = JSON.parse(localStorage.getItem(key) || 'null')
    if (saved && saved.kb === localId) {
      localStorage.setItem(key, JSON.stringify({ kb: remoteId, doc: saved.doc }))
    }
  } catch { /* ignore */ }
}

export function replaceKnowledgeDrawingId(identity: string, localId: string, remoteId: string) {
  if (!identity || !validId(localId) || !validId(remoteId) || localId === remoteId) return
  const pending = pendingResumedTargets.get(identity)
  if (pending?.kind === 'drawings' && pending.drawing === localId) {
    pendingResumedTargets.set(identity, { kind: 'drawings', drawing: remoteId })
  }
  const savedSession = lastKnowledgeSessionLocation(identity)
  if (savedSession?.kind === 'drawings' && savedSession.drawing === localId) {
    rememberKnowledgeSessionLocation(identity, { kind: 'drawings', drawing: remoteId })
  }
}
