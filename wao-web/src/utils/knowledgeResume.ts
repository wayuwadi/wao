import type { Router, RouteLocationNormalized, RouteLocationRaw } from 'vue-router'

export type KnowledgeDocLocation = { kb: string; doc: string }
export type KnowledgeSessionLocation =
  | { kind: 'notes' }
  | { kind: 'drawings'; drawing?: string }
  | { kind: 'kb'; kb: string; doc?: string }

const SESSION_KEY_PREFIX = 'wao-knowledge-session-location-v1:'
const LAST_DOC_KEY_PREFIX = 'wao-knowledge-last-document-v1:'

const fallbackSessionMemory = new Map<string, KnowledgeSessionLocation>()
const pendingResumedTargets = new Map<string, { kb: string; doc?: string }>()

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

export function lastKnowledgeSessionLocation(identity: string): KnowledgeSessionLocation | null {
  if (!identity) return null
  try {
    const raw = sessionStorage.getItem(SESSION_KEY_PREFIX + identity)
    if (!raw) return null
    return parseSessionLocation(JSON.parse(raw))
  } catch {
    return fallbackSessionMemory.get(identity) ?? null
  }
}

export function rememberKnowledgeSessionLocation(identity: string, location: KnowledgeSessionLocation) {
  if (!identity) return
  try {
    sessionStorage.setItem(SESSION_KEY_PREFIX + identity, JSON.stringify(location))
    fallbackSessionMemory.delete(identity)
  } catch {
    fallbackSessionMemory.set(identity, location)
  }
}

export function clearKnowledgeSessionLocation(identity: string) {
  if (!identity) return
  fallbackSessionMemory.delete(identity)
  pendingResumedTargets.delete(identity)
  try {
    sessionStorage.removeItem(SESSION_KEY_PREFIX + identity)
  } catch { /* Unavailable sessionStorage does not block navigation. */ }
}

/** 标记本次通过「知识库」主导航恢复的知识库目标，供数据异步加载完成后安全兜底回退到小记。 */
export function isResumedKnowledgeTarget(identity: string, kb: string, doc?: string): boolean {
  if (!identity || !kb) return false
  const pending = pendingResumedTargets.get(identity)
  if (!pending || pending.kb !== kb) return false
  return (pending.doc ?? '') === (doc ?? '')
}

export function clearResumedKnowledgeTarget(identity: string) {
  if (identity) pendingResumedTargets.delete(identity)
}

/**
 * 知识库主导航跳转策略：
 * 1. 首次冷启动（本会话尚未访问过任何知识库子页）进入 `/knowledge` 时，直接跳转「小记」(`/notes`)；
 * 2. 本会话已访问过小记 / 草图 / 某知识库首页 / 某篇文档后，切去其他模块再点「知识库」自动回到上次页面；
 * 3. 若记录的知识库或文档已删除 / 无权限，安全兜底回到「小记」；
 * 4. 显式携带 query/hash 或直接 URL 跳转始终优先，不被覆盖。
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
      pendingResumedTargets.set(id, { kb: saved.kb, doc: saved.doc })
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
      if (sessionLocation.kind !== 'kb') {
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

/** 移除或删除知识库后，清除指向该库的会话记忆与上次阅读文档记录。 */
export function forgetKnowledgeResume(identity: string, ids: ReadonlySet<string>) {
  if (!identity || !ids.size) return
  const pending = pendingResumedTargets.get(identity)
  if (pending && ids.has(pending.kb)) pendingResumedTargets.delete(identity)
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

/** 删除或归档文档后，清除指向该文档的会话记忆与上次阅读文档记录。 */
export function forgetKnowledgeDocument(identity: string, docId: string) {
  if (!identity || !docId) return
  const pending = pendingResumedTargets.get(identity)
  if (pending?.doc === docId) pendingResumedTargets.delete(identity)
  const savedSession = lastKnowledgeSessionLocation(identity)
  if (savedSession?.kind === 'kb' && savedSession.doc === docId) {
    clearKnowledgeSessionLocation(identity)
  }
  const key = LAST_DOC_KEY_PREFIX + identity
  try {
    const saved = JSON.parse(localStorage.getItem(key) || 'null')
    if (saved && saved.doc === docId) localStorage.removeItem(key)
  } catch { /* 不可用的浏览器存储不影响后续导航。 */ }
}
