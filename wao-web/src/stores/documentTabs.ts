import { defineStore } from 'pinia'
import { useTaskViewMemory } from '@/composables/taskViewMemory'

// 旧版 /kb/:id 保活页面与 /knowledge 使用同一份窗口页签。
export const useDocumentTabs = defineStore('knowledge-document-tabs', () => ({
  memory: useTaskViewMemory('knowledge-documents', () => ({ ids: [] as string[] })),
}))
