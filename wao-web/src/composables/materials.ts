import { computed, onScopeDispose, ref, shallowRef, watch } from 'vue'
import { useDataStore } from '@/stores/data'
import { useSessionStore } from '@/stores/session'
import { fetchChatMaterials, fetchPrivateFiles } from '@/api/materials'
import { decodeLibrary, materialRows } from '@/utils/materials'
import { useOrganizationPreference } from './taskOrganizationPreference'

function useList<T>(fetchList: (signal: AbortSignal) => Promise<T[]>, event: string) {
  const session = useSessionStore()
  const list = shallowRef<T[]>([])
  const state = ref<'idle' | 'pending' | 'ready' | 'error'>('idle')
  let active: AbortController | undefined
  async function refresh() {
    active?.abort()
    const owner = session.readOwner
    if (!owner) return
    const next = new AbortController()
    active = next
    state.value = 'pending'
    try {
      const result = await fetchList(next.signal)
      if (next.signal.aborted || owner !== session.readOwner) return
      list.value = result
      state.value = 'ready'
    } catch {
      if (next.signal.aborted || owner !== session.readOwner) return
      list.value = []
      state.value = 'error'
    }
  }
  watch(
    () => session.readOwner,
    () => {
      list.value = []
      state.value = 'idle'
      void refresh()
    },
    { immediate: true, flush: 'sync' },
  )
  window.addEventListener(event, refresh)
  onScopeDispose(() => {
    active?.abort()
    window.removeEventListener(event, refresh)
  })
  return { list, state, refresh }
}

export function useMaterials() {
  const data = useDataStore(),
    session = useSessionStore()
  const prefs = useOrganizationPreference('material-library-v1', decodeLibrary)
  const {
    list: chat,
    state: chatState,
    refresh: refreshChat,
  } = useList(fetchChatMaterials, 'wao-materials-changed')
  const {
    list: personal,
    state: privateState,
    refresh: refreshPrivate,
  } = useList(fetchPrivateFiles, 'wao-private-materials-changed')
  const trash = computed(() => personal.value.filter((f) => f.trashed))
  function refresh(full = true) {
    void data.refreshFiles()
    void data.refreshImages()
    void data.refreshHostedPages()
    if (!full) return
    void refreshChat()
    void refreshPrivate()
    if (!prefs.error.value) void prefs.load()
  }
  const rows = computed(() =>
    materialRows(
      data.files,
      data.imgs,
      data.hostedPages,
      chat.value,
      prefs.value.value.links,
      new Map(data.projects.map((p) => [p.id, p.name])),
      new Map([...session.members, session.currentUser].filter(Boolean).map((m) => [m.id, m.name])),
      personal.value,
    ),
  )
  const ready = computed(
    () =>
      [data.fileLoadState, data.loadStates.images, data.hostedPageLoadState].every(
        (s) => s === 'loaded' || s === 'error',
      ) &&
      privateState.value !== 'pending' &&
      chatState.value !== 'pending' &&
      prefs.state.value !== 'loading',
  )
  const failures = computed(() =>
    [
      data.fileLoadState === 'error' && '文件',
      data.loadStates.images === 'error' && '图片',
      data.hostedPageLoadState === 'error' && '网页',
      privateState.value === 'error' && '个人资料',
      chatState.value === 'error' && '消息附件',
    ]
      .filter(Boolean)
      .join('、'),
  )
  return { rows, prefs, ready, failures, refresh, trash, privateState, chatState }
}
