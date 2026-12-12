import { computed, ref, watch } from 'vue'
import { defineStore } from 'pinia'
import type { RouteLocationNormalizedLoaded } from 'vue-router'
import { externalAppItemId } from '@/config/nav'
import { NAVIGATION_CATALOG } from '@/config/navigationCatalog'
import { useSessionStore } from '@/stores/session'

const modules = new Set<string>(NAVIGATION_CATALOG.flatMap(group => group.items.map(item => item.id)))

export function workbenchRouteKey(route: Pick<RouteLocationNormalizedLoaded, 'meta' | 'params'>) {
  if (route.meta.tabKind === 'external' && route.params.appId) return externalAppItemId(String(route.params.appId))
  if (route.meta.tabKind === 'quick-link' && route.params.linkId) return 'link:' + route.params.linkId
  const id = String(route.meta.module || '')
  return modules.has(id) ? id : ''
}

// Recent launches are local to this device. Never store URLs, queries or document IDs.
export const useWorkbenchRecents = defineStore('workbench-recents', () => {
  const session = useSessionStore()
  const key = computed(() => session.account && session.userId
    ? 'wao-workbench-recent-v1:' + session.account.accountId + ':' + session.userId : '')
  const ids = ref<string[]>([])
  watch(key, value => {
    ids.value = []
    if (!value) return
    try {
      const saved: unknown = JSON.parse(localStorage.getItem(value) || '[]')
      if (Array.isArray(saved)) ids.value = [...new Set(saved.filter(id => typeof id === 'string'))].slice(0, 24)
    } catch { /* Local history is optional. */ }
  }, { immediate: true, flush: 'sync' })
  function remember(id: string) {
    if (!id || !key.value || ids.value[0] === id) return
    ids.value = [id, ...ids.value.filter(previous => previous !== id)].slice(0, 24)
    try { localStorage.setItem(key.value, JSON.stringify(ids.value)) } catch { /* In-memory only. */ }
  }
  return { ids, remember }
})
