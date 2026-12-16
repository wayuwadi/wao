import { computed, onScopeDispose, ref, watch } from 'vue'
import { useDataStore } from '@/stores/data'
import { useSessionStore } from '@/stores/session'
import { fetchChatMaterials, type ChatMaterial } from '@/api/materials'
import { decodeLibrary, materialRows } from '@/utils/materials'
import { useOrganizationPreference } from './taskOrganizationPreference'

export function useMaterials() {
  const data = useDataStore(),
    session = useSessionStore()
  const prefs = useOrganizationPreference('material-library-v1', decodeLibrary)
  const chat = ref<ChatMaterial[]>([])
  const chatState = ref<'idle' | 'error' | 'ready' | 'pending'>('idle')
  let active: AbortController | undefined
  async function refreshChat() {
    active?.abort()
    const owner = session.readOwner
    if (!owner) return
    const next = new AbortController()
    active = next
    chatState.value = 'pending'
    try {
      const result = await fetchChatMaterials(next.signal)
      if (next.signal.aborted || owner !== session.readOwner) return
      chat.value = result
      chatState.value = 'ready'
    } catch {
      if (next.signal.aborted || owner !== session.readOwner) return
      chat.value = []
      chatState.value = 'error'
    }
  }
  watch(
    () => session.readOwner,
    () => {
      active?.abort()
      chat.value = []
      chatState.value = 'idle'
      void refreshChat()
    },
    { immediate: true, flush: 'sync' },
  )
  function refresh() {
    void data.refreshFiles()
    void data.refreshImages()
    void data.refreshHostedPages()
    void refreshChat()
    if (!prefs.error.value) void prefs.load()
  }
  window.addEventListener('wao-materials-changed', refreshChat)
  onScopeDispose(() => {
    active?.abort()
    window.removeEventListener('wao-materials-changed', refreshChat)
  })
  const rows = computed(() =>
    materialRows(
      data.files,
      data.imgs,
      data.hostedPages,
      chat.value,
      prefs.value.value.links,
      new Map(data.projects.map((p) => [p.id, p.name])),
      new Map([...session.members, session.currentUser].filter(Boolean).map((m) => [m.id, m.name])),
    ),
  )
  const ready = computed(
    () =>
      [data.fileLoadState, data.loadStates.images, data.hostedPageLoadState].every(
        (s) => s === 'loaded' || s === 'error',
      ) &&
      chatState.value !== 'pending' &&
      prefs.state.value !== 'loading',
  )
  const failures = computed(() =>
    [
      data.fileLoadState === 'error' && '文件',
      data.loadStates.images === 'error' && '图片',
      data.hostedPageLoadState === 'error' && '网页',
      chatState.value === 'error' && '消息附件',
    ]
      .filter(Boolean)
      .join('、'),
  )
  return { rows, prefs, ready, failures, refresh, refreshChat, chatState }
}
