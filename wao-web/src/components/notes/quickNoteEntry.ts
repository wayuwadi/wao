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
  window.addEventListener('pagehide', bridge.close, { once: true })
  const [context] = await Promise.all([bridge.context(), prepareNoteDraftStorage(), import('@/components/ui/MarkdownEditor.vue')])
  const pinia = createPinia()
  const app = createApp(QuickNoteWindow, { bridge, control, openNotes }).use(pinia)
  useSessionStore(pinia).accept({ accountId: context.accountId, member: context.member, identities: [], createdAt: '' })
  usePreferenceStore(pinia).noteAiDefaults = context.defaults
  document.documentElement.dataset.theme = context.theme || 'light'
  useDataStore(pinia).apiLive = true
  const panel = app.mount('#app') as InstanceType<typeof QuickNoteWindow>
  protect(async upgrade => upgrade ? panel.saveForUpgrade() : panel.flushDraft())
  await control('ready')
}
