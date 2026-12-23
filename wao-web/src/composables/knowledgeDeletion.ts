import { onBeforeUnmount, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import type { ConfirmAction } from '@/composables/confirmAction'
import { toast } from '@/composables/toast'
import { useDataStore } from '@/stores/data'
import { useSessionStore } from '@/stores/session'
import { useTabsStore } from '@/stores/tabs'
import { useKnowledgeTabsStore } from '@/stores/knowledgeTabs'
import type { KnowledgeBase } from '@/types'
import { forgetKnowledgeResume } from '@/utils/knowledgeResume'

/** 知识库设置和右键菜单共用整库删除确认。 */
export function useKnowledgeDeletion(confirmAction: (action: ConfirmAction) => void) {
  const data = useDataStore(), session = useSessionStore(), tabs = useTabsStore()
  const route = useRoute(), router = useRouter()
  let generation = 0
  watch([() => session.account?.accountId, () => session.userId], () => { generation++ }, { flush: 'sync' })
  onBeforeUnmount(() => { generation++ })
  return (target: KnowledgeBase, onDeleted?: () => void) => {
    const { id, name } = target
    const current = generation
    confirmAction({
      title: '删除知识库',
      description: `将「${name}」及其中全部文档（包括已归档）移入回收站？这会影响所有成员，7 天内可恢复。`,
      confirmLabel: '移入回收站',
      run: async () => {
        if (current !== generation) return
        const kb = data.kbById(id)
        if (!kb || kb.notes || (kb.ownerId ? kb.ownerId !== session.userId : data.apiLive)) {
          throw new Error('知识库不存在或你已无权管理。')
        }
        try { await data.deleteKb(id) }
        catch { throw new Error('知识库删除失败，内容仍然保留，请重试。') }
        if (current !== generation) return
        forgetKnowledgeResume([session.account?.accountId, session.userId].join(':'), new Set([id]))
        useKnowledgeTabsStore().removeKbDocTabs(id)
        const next = tabs.close(`kb:${id}`)
        if ((route.params.id || route.query.kb) === id) {
          onDeleted?.()
          await router.replace(next?.path ?? '/knowledge?home=1')
        }
        toast(`已把「${name}」放进回收站，7 天内可恢复`, 'ri-delete-bin-line')
      },
    })
  }
}
