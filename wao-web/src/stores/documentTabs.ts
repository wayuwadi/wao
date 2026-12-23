import { ref } from 'vue'
import { defineStore } from 'pinia'
import { useTaskViewMemory } from '@/composables/taskViewMemory'
import { useKnowledgeTabsStore } from '@/stores/knowledgeTabs'

// 旧版 /kb/:id 保活页面与知识库统一顶部页签共享关闭/迁移状态。
export const useDocumentTabs = defineStore('knowledge-document-tabs', () => {
  const memory = useTaskViewMemory('knowledge-documents', () => ({ ids: [] as string[] }))
  const closingTabId = ref<string | null>(null)
  const migratingDocFrom = ref<string | null>(null)

  function replaceId(oldId: string, newId: string) {
    if (!oldId || !newId || oldId === newId) return
    useKnowledgeTabsStore().replaceDocId(oldId, newId)
    const ids = memory.value.ids
    if (!ids.includes(oldId)) return
    const next: string[] = []
    for (const id of ids) {
      const mapped = id === oldId ? newId : id
      if (!next.includes(mapped)) next.push(mapped)
    }
    memory.value.ids = next
  }

  function removeTab(id: string) {
    if (!id) return
    useKnowledgeTabsStore().removeDocTab(id)
    const ids = memory.value.ids
    if (!ids.includes(id)) return
    memory.value.ids = ids.filter(item => item !== id)
  }

  return { memory, closingTabId, migratingDocFrom, replaceId, removeTab }
})
