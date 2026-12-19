import { ref } from 'vue'
import { defineStore } from 'pinia'
import { useTaskViewMemory } from '@/composables/taskViewMemory'

// 旧版 /kb/:id 保活页面与 /knowledge 使用同一份窗口页签。
export const useDocumentTabs = defineStore('knowledge-document-tabs', () => {
  const memory = useTaskViewMemory('knowledge-documents', () => ({ ids: [] as string[] }))
  const closingTabId = ref<string | null>(null)
  const migratingDocFrom = ref<string | null>(null)

  function replaceId(oldId: string, newId: string) {
    if (!oldId || !newId || oldId === newId) return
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
    const ids = memory.value.ids
    if (!ids.includes(id)) return
    memory.value.ids = ids.filter(item => item !== id)
  }

  return { memory, closingTabId, migratingDocFrom, replaceId, removeTab }
})
