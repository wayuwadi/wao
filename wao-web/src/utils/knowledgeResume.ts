import type { Router, RouteLocationNormalized } from 'vue-router'

type Location = { kb: string; doc: string }
const validId = (value: unknown): value is string => typeof value === 'string' && /^[A-Za-z0-9_-]{1,120}$/.test(value)
function locationOf(route: RouteLocationNormalized): Location | null {
  if (route.path !== '/knowledge' && !route.path.startsWith('/kb/')) return null
  const kb = route.params.id || route.query.kb, doc = route.query.doc
  return validId(kb) && validId(doc) && kb !== 'kb-notes' ? { kb, doc } : null
}
export function lastKnowledgeDocument(identity: string): Location | null {
  if (!identity) return null
  try {
    const saved = JSON.parse(localStorage.getItem('wao-knowledge-last-document-v1:' + identity) || 'null')
    if (saved && validId(saved.kb) && validId(saved.doc) && saved.kb !== 'kb-notes')
      return { kb: saved.kb, doc: saved.doc }
  } catch { /* Invalid or unavailable browser memory does not block navigation. */ }
  return null
}

/** Store only identifiers, scoped to the signed-in account/member. Explicit links always win. */
export function installKnowledgeResume(router: Router, identity: () => string) {
  const key = () => identity() ? `wao-knowledge-last-document-v1:${identity()}` : ''
  const removeBefore = router.beforeEach(to => {
    if (to.path !== '/knowledge' || Object.keys(to.query).length || to.hash || !key()) return
    const saved = lastKnowledgeDocument(identity())
    if (saved) return { path: '/knowledge', query: saved, replace: true }
  })
  const removeAfter = router.afterEach((to, _from, failure) => {
    if (failure || !key()) return
    const location = locationOf(to)
    if (location) try { localStorage.setItem(key(), JSON.stringify(location)) } catch { /* Session remains usable. */ }
  })
  return () => { removeBefore(); removeAfter() }
}

/** 移除共享库后，普通导航不再自动打开该库上次阅读的文档。 */
export function forgetKnowledgeResume(identity: string, ids: ReadonlySet<string>) {
  if (!identity || !ids.size) return
  const key = 'wao-knowledge-last-document-v1:' + identity
  try {
    const saved = JSON.parse(localStorage.getItem(key) || 'null')
    if (saved && ids.has(saved.kb)) localStorage.removeItem(key)
  } catch { /* 不可用的浏览器存储不影响个人清单。 */ }
}
