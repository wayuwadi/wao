import { onScopeDispose, ref, watch } from 'vue'
import { useSessionStore } from '@/stores/session'
import { recentMaterials } from '@/api/materials'

export function useMaterialRecent() {
  const session = useSessionStore()
  const recent = ref<string[]>([])
  const failed = ref(false),
    loading = ref(false)
  let controller = new AbortController()
  let chain = Promise.resolve()
  let pending = 0
  function sync(key?: string) {
    const owner = session.readOwner,
      signal = controller.signal
    if (!owner || signal.aborted) return
    pending++
    loading.value = true
    chain = chain.then(async () => {
      if (signal.aborted || session.readOwner !== owner) return
      try {
        const result = await recentMaterials(signal, key)
        if (signal.aborted || session.readOwner !== owner) return
        recent.value = result
        failed.value = false
      } catch {
        if (!signal.aborted) failed.value = true
      } finally {
        if (!signal.aborted) loading.value = --pending > 0
      }
    })
  }
  watch(
    () => session.readOwner,
    () => {
      controller.abort()
      controller = new AbortController()
      recent.value = []
      failed.value = loading.value = false
      pending = 0
      chain = Promise.resolve()
    },
    { flush: 'sync' },
  )
  onScopeDispose(() => controller.abort())
  return { recent, failed, loading, sync }
}
