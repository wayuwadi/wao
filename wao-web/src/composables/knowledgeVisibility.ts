import { computed, onBeforeUnmount, onMounted, watch } from 'vue'
import { useRoute } from 'vue-router'
import { usePageVisibility } from '@/composables/pageVisibility'
import { useMemberPreference } from '@/composables/memberPreference'
import { useDataStore } from '@/stores/data'
import { useSessionStore } from '@/stores/session'
import { forgetKnowledgeResume } from '@/utils/knowledgeResume'
import type { KnowledgeBase } from '@/types'

function decodeIds(raw: string | null): string[] {
  try {
    const ids = JSON.parse(raw || '[]')
    return Array.isArray(ids) ? ids.filter(id => typeof id === 'string' && id) : []
  } catch { return [] }
}

/** 仅过滤个人导航。共享链接、正文、草稿和权限仍由原知识库管理。 */
export function useKnowledgeVisibility() {
  const data = useDataStore(), session = useSessionStore()
  const pageVisible = usePageVisibility(), route = useRoute()
  const preference = useMemberPreference('knowledge-hidden-v1', decodeIds, JSON.stringify)
  const identity = computed(() => [session.account?.accountId, session.userId].join(':'))
  const hidden = computed(() => new Set(preference.value.value))
  const isHidden = (kb: KnowledgeBase) => kb.ownerId !== session.userId && hidden.value.has(kb.id)
  const libraries = computed(() => data.kbs.filter(kb => !kb.notes && !isHidden(kb)))
  const removed = computed(() => data.kbs.filter(kb => !kb.notes && isHidden(kb)))
  const busy = computed(() => ['loading', 'saving'].includes(preference.state.value))
  let generation = 0
  watch(identity, () => { generation++ }, { flush: 'sync' })
  // 允许从分享链接直接打开，但不把已移除的库设为下次默认入口。
  watch([identity, hidden, () => route.fullPath], ([member, ids]) => forgetKnowledgeResume(member, ids), { immediate: true })
  function refresh() {
    if (pageVisible.value && preference.state.value === 'saved') void preference.load()
  }
  watch(pageVisible, refresh)
  onMounted(() => window.addEventListener('focus', refresh))
  onBeforeUnmount(() => {
    generation++
    window.removeEventListener('focus', refresh)
  })

  async function change(id: string, hide: boolean) {
    const current = generation
    if (busy.value || !session.userId || preference.hasPending()) return false
    // 合并其他窗口此前移除的库，读取失败时不拿空列表覆盖账号偏好。
    await preference.load()
    if (generation !== current || preference.state.value !== 'saved') return false
    const kb = data.kbById(id)
    if (!kb || kb.notes || kb.ownerId === session.userId) return false
    if (hidden.value.has(id) === hide) return true
    const next = new Set(hidden.value)
    if (hide) next.add(id)
    else next.delete(id)
    await preference.set([...next])
    return current === generation
  }

  return { libraries, removed, busy, change, retry: preference.retry, error: preference.error }
}
