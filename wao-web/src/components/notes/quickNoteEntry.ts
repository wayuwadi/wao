import 'remixicon/fonts/remixicon.css'
import '@/styles/tokens.css'
import '@/styles/action-icons.css'
import '@/assets/base.css'
import { createApp } from 'vue'
import { createPinia } from 'pinia'
import { prepareNoteDraftStorage } from '@/utils/noteDraftStorage'
import { useSessionStore } from '@/stores/session'
import { useDataStore } from '@/stores/data'
import { usePreferenceStore } from '@/stores/preferences'
import { connectQuickNote } from './quickNoteBridge'
import QuickNoteWindow from './QuickNoteWindow.vue'

export async function mountQuickNote(token: string, control: (action: string) => Promise<void>,
  protect: (save: (upgrade: boolean) => Promise<boolean>) => void,
  openNotes?: (closeSelf: boolean) => Promise<void>) {
  const bridge = connectQuickNote(token)
  let closed = false
  let mountedApp: ReturnType<typeof createApp> | null = null
  const cleanup = () => {
    if (closed) return
    closed = true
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
  window.addEventListener('pagehide', cleanup, { once: true })
  const [context] = await Promise.all([bridge.context(), prepareNoteDraftStorage(), import('@/components/ui/MarkdownEditor.vue')])
  if (closed) return
  const pinia = createPinia()
  const app = createApp(QuickNoteWindow, { bridge, control, openNotes }).use(pinia)
  useSessionStore(pinia).accept({ accountId: context.accountId, member: context.member, identities: [], createdAt: '' })
  usePreferenceStore(pinia).noteAiDefaults = context.defaults
  document.documentElement.dataset.theme = context.theme || 'light'
  useDataStore(pinia).apiLive = true
  const panel = app.mount('#app') as InstanceType<typeof QuickNoteWindow>
  mountedApp = app
  protect(async upgrade => upgrade ? panel.saveForUpgrade() : panel.flushDraft())
  await control('ready')
}
