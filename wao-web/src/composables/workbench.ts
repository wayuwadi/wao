import { computed } from 'vue'
import { useRouter } from 'vue-router'
import { externalAppItemId, type NavItemId } from '@/config/nav'
import { matchesFunction, NAVIGATION_CATALOG } from '@/config/navigationCatalog'
import { quickLinkPath } from '@/config/quickLinks'
import { useQuickLinks } from '@/composables/quickLinks'
import { useNavStore } from '@/stores/nav'

export interface WorkbenchEntry {
  id: string
  label: string
  icon: string
  group: string
  description: string
  preview?: 'planned' | 'demo'
  path: string
  newPage?: string
  matches: (query: string) => boolean
}

export const defaultCommon = ['home', 'communication', 'notes', 'todo', 'calendar', 'knowledge', 'files', 'drawings']
export function decodeCommon(raw: string | null): string[] {
  try {
    const ids: unknown = JSON.parse(raw || 'null')
    if (Array.isArray(ids) && ids.every(id => typeof id === 'string')) return [...new Set(ids)]
  } catch { /* Use defaults when the saved preference cannot be parsed. */ }
  return [...defaultCommon]
}

export function useWorkbenchCatalog() {
  const router = useRouter()
  const nav = useNavStore()
  const links = useQuickLinks()
  const entries = computed(() => {
    const list: WorkbenchEntry[] = []
    function add(id: NavItemId, group: string, description: string, keywords = '', preview?: WorkbenchEntry['preview']) {
      const meta = nav.itemMeta(id)
      if (!meta?.path) return
      const label = id === 'home' ? '今日首页' : meta.label
      list.push({
        id, label, icon: meta.icon, group, description, preview, path: meta.path,
        newPage: meta.openMode === 'NEW_PAGE' ? meta.newPagePath ?? router.resolve(meta.path).href : undefined,
        matches: q => matchesFunction(id, label + ' ' + keywords, q),
      })
    }
    for (const section of NAVIGATION_CATALOG) {
      for (const item of section.items) add(item.id, section.id, item.description, '', item.preview)
    }
    for (const app of nav.externalApps) {
      add(externalAppItemId(app.id), 'links', app.openMode === 'NEW_PAGE' ? '在新窗口打开应用' : '在 WAO 页签中打开应用',
        [app.appUrl, app.group, '应用 外部应用'].join(' '))
    }
    for (const link of links.links.value) {
      if (link.id === 'wao-jenkins') continue
      const words = [link.label, link.subtitle, link.url, ...link.keywords].join(' ').toLowerCase()
      list.push({
        id: 'link:' + link.id, label: link.label, icon: link.icon, group: 'links',
        description: link.subtitle || '快捷链接', path: quickLinkPath(link.id),
        newPage: link.openMode === 'NEW_PAGE' ? link.url : undefined,
        matches: q => q.toLowerCase().split(/\s+/).every(word => words.includes(word)),
      })
    }
    return list
  })
  const byId = computed(() => new Map(entries.value.map(item => [item.id, item])))
  function resolve(ids: string[]) {
    return ids.flatMap(id => byId.value.get(id) ?? [])
  }
  return { entries, resolve, links, nav }
}
