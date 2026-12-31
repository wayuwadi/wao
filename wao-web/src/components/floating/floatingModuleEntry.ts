import 'remixicon/fonts/remixicon.css'
import '@/styles/tokens.css'
import '@/styles/action-icons.css'
import '@/assets/base.css'
import { createApp, h } from 'vue'
import { createPinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import { applyPersonalActionIcons } from '@/config/actionIcons'
import { http } from '@/api/http'
import { useSessionStore } from '@/stores/session'
import { usePreferenceStore } from '@/stores/preferences'
import { useDataStore } from '@/stores/data'
import FloatingModuleShell from './FloatingModuleShell.vue'
import { connectFloatingModuleWindow, type FloatingModuleId } from './floatingModuleBridge'

function applyFloatingAppearance(payload?: { theme?: string; waoTimeCyber?: boolean }) {
  const theme = payload?.theme === 'dark' ? 'dark' : 'light'
  document.documentElement.dataset.theme = theme
  document.documentElement.dataset.waoTheme = theme
  if (payload?.waoTimeCyber) {
    document.documentElement.dataset.waoTime = 'cyber'
  } else {
    delete document.documentElement.dataset.waoTime
  }
}

export async function mountFloatingModuleWindow(
  module: FloatingModuleId,
  token: string,
  protect: (save: (upgrade?: boolean) => Promise<boolean>) => void,
) {
  let refreshData = () => {}
  const bridge = connectFloatingModuleWindow(module, token, (action) => {
    if (action.type === 'refresh') refreshData()
  })

  const onAppearanceSync = (event: Event) => {
    const detail = (event as CustomEvent<{ theme?: string; waoTimeCyber?: boolean } | undefined>)
      .detail
    if (detail && (detail.theme === 'dark' || detail.theme === 'light')) {
      applyFloatingAppearance(detail)
    }
  }
  const onThemeStorage = (event: StorageEvent) => {
    if (event.key !== 'wao-theme' && event.key !== 'wao-theme-mode-v1') return
    const stored = localStorage.getItem('wao-theme')
    if (stored === 'dark' || stored === 'light') {
      applyFloatingAppearance({
        theme: stored,
        waoTimeCyber: document.documentElement.dataset.waoTime === 'cyber',
      })
    }
  }
  let closed = false
  let mountedApp: ReturnType<typeof createApp> | null = null
  const cleanup = () => {
    if (closed) return
    closed = true
    window.removeEventListener('wao-appearance-sync', onAppearanceSync)
    window.removeEventListener('storage', onThemeStorage)
    window.removeEventListener('pagehide', cleanup)
    try {
      mountedApp?.unmount()
    } catch {
      // ignore unmount errors during pagehide
    }
    mountedApp = null
    try {
      bridge.close()
    } catch {
      // ignore bridge close errors during pagehide
    }
  }
  window.addEventListener('wao-appearance-sync', onAppearanceSync)
  window.addEventListener('storage', onThemeStorage)
  window.addEventListener('pagehide', cleanup, { once: true })

  const context = await bridge.context()
  if (closed) return
  http.defaults.adapter = bridge.adapter
  applyPersonalActionIcons(document.documentElement.style)
  applyFloatingAppearance({ theme: context.theme, waoTimeCyber: context.waoTimeCyber })

  const pinia = createPinia()
  const routePath =
    module === 'todo' ? '/todo' : module === 'calendar' ? '/calendar' : '/vault'
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/', redirect: routePath },
      { path: '/todo', name: 'todo', component: { render: () => null }, meta: { module: 'todo' } },
      {
        path: '/calendar',
        name: 'calendar',
        component: { render: () => null },
        meta: { module: 'calendar' },
      },
      { path: '/vault', name: 'vault', component: { render: () => null }, meta: { module: 'vault' } },
    ],
  })

  const app = createApp(() =>
    h(FloatingModuleShell, {
      module,
      initialFloating: context.floating,
      onDock: () => bridge.signal({ type: 'dock' }),
      onHide: () => bridge.signal({ type: 'hide' }),
      onToggleFloating: (floating: boolean) => bridge.signal({ type: 'set_floating', floating }),
    }),
  )
  app.use(pinia)
  app.use(router)

  useSessionStore(pinia).accept({
    accountId: context.accountId,
    member: context.member,
    identities: [],
    createdAt: '',
  })
  const preferences = usePreferenceStore(pinia)
  preferences.prepareForMember(context.member.id)
  void preferences.load().catch(() => {})

  const data = useDataStore(pinia)
  data.apiLive = true
  refreshData = () => {
    if (module === 'vault') {
      // Strictly fetch /api/vault only — never trigger EAGER_DATA_DOMAINS (areas/projects/tasks/knowledge).
      void data.reloadVault().catch(() => {})
    } else {
      void data.hydrate(['areas', 'tasks', 'projects']).catch(() => {})
    }
  }
  refreshData()

  await router.replace(routePath)
  if (closed) return
  document.title =
    module === 'todo'
      ? 'WAO · 待办'
      : module === 'calendar'
        ? 'WAO · 日程'
        : 'WAO · 密码本'
  const root = document.getElementById('app')
  if (root) root.style.height = '100dvh'
  app.mount('#app')
  mountedApp = app
  protect(async () => true)
  bridge.signal({ type: 'ready' })
}
