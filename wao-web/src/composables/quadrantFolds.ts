import { computed, shallowRef, watch } from 'vue'
import { useSessionStore } from '@/stores/session'

export function useQuadrantFolds(scope: () => string) {
  const session = useSessionStore()
  const key = computed(() => 'wao-quadrant-folds-v1:' + JSON.stringify([session.account?.accountId, session.userId, scope()]))
  const folded = shallowRef(new Set<string>())
  watch(key, value => {
    try {
      const saved = JSON.parse(localStorage.getItem(value) ?? '[]')
      folded.value = new Set(Array.isArray(saved) ? saved.filter(id => typeof id === 'string') : [])
    } catch { folded.value = new Set() }
  }, { immediate: true, flush: 'sync' })

  function toggleFold(id: string) {
    const next = new Set(folded.value)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    folded.value = next
    try {
      if (next.size) localStorage.setItem(key.value, JSON.stringify([...next]))
      else localStorage.removeItem(key.value)
    } catch { /* 本机存储不可用时仍允许在当前视图内折叠。 */ }
  }
  return { folded, toggleFold }
}
