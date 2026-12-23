<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { storeToRefs } from 'pinia'
import { useDocumentTabs } from '@/stores/documentTabs'
import { useRoute, useRouter } from 'vue-router'
import { useContentTabClose } from '@/composables/contentTabClose'
import { usePageVisibility } from '@/composables/pageVisibility'
import { useDataStore } from '@/stores/data'
import { useSessionStore } from '@/stores/session'
import { forgetKnowledgeResume } from '@/utils/knowledgeResume'
import { useIsMobile } from '@/composables/viewport'
import DrawingWorkspaceTabs from '@/components/drawings/DrawingWorkspaceTabs.vue'

const props = defineProps<{ panelId: string; hidden?: boolean }>()
const isMobile = useIsMobile()
const data = useDataStore(), session = useSessionStore()
const router = useRouter(), route = useRoute(), visible = usePageVisibility()
const docTabs = useDocumentTabs()
const { memory } = storeToRefs(docTabs)
const active = computed(() => typeof route.query.doc === 'string' ? route.query.doc : '')
const busy = ref(false)
const resolved = computed(() => data.loadStates.docs === 'loaded' && data.loadStates.knowledge === 'loaded')
function available(id: string) {
  const doc = data.docById(id)
  return !!doc?.kbId && doc.kbId !== 'kb-notes' && !!data.kbById(doc.kbId) && !data.isDocArchived(id)
}
const tabs = computed(() => memory.value.ids.filter(available).map(id => {
  const doc = data.docById(id)!
  return {
    id, title: (data.docEdits[id]?.title ?? doc.title) || '未命名文档',
    icon: { drawing: 'ri-artboard-line', spreadsheet: 'ri-table-line', document: 'ri-file-text-line' }[doc.pageType ?? 'document'],
  }
}))
watch([visible, active, resolved, () => data.docById(active.value)?.kbId, () => tabs.value.map(tab => tab.id)], () => {
  if (!visible.value) return
  const ids = memory.value.ids
  const next = resolved.value ? ids.filter(available) : [...ids]
  if (active.value && available(active.value) && !next.includes(active.value)) next.push(active.value)
  if (next.length !== ids.length || next.some((id, i) => id !== ids[i])) memory.value.ids = next
}, { immediate: true })

async function navigate(id: string) {
  const kb = id ? data.docById(id)?.kbId : String(route.params.id || route.query.kb || '')
  if (!kb || busy.value || id === active.value) return false
  busy.value = true
  try {
    const failure = await router.push({ path: '/knowledge', query: id ? { kb, doc: id } : { kb } })
    return !failure
  } finally { busy.value = false }
}
async function close(id: string) {
  const state = memory.value
  if (busy.value) return
  if (active.value === id) {
    const list = tabs.value, index = list.findIndex(tab => tab.id === id)
    const neighbor = list[index + 1] ?? list[index - 1]
    const kb = data.docById(id)?.kbId
    docTabs.closingTabId = id
    try {
      if (!await navigate(neighbor?.id ?? '') || memory.value !== state) return
    } finally {
      if (docTabs.closingTabId === id) docTabs.closingTabId = null
    }
    if (!neighbor && kb) forgetKnowledgeResume([session.account?.accountId, session.userId].join(':'), new Set([kb]))
  }
  state.ids = state.ids.filter(item => item !== id)
}
useContentTabClose(() => {
  if (!active.value || !tabs.value.some(tab => tab.id === active.value)) return false
  void close(active.value)
  return true
})
const showTabs = computed(() => !props.hidden && tabs.value.length >= (isMobile.value ? 2 : 1))
</script>

<template>
  <DrawingWorkspaceTabs v-if="showTabs" class="knowledge-tabs" label="知识库文档页签" :panel-id="panelId"
    :tabs="tabs" :active-id="active" :busy="busy" @select="navigate" @close="close" />
</template>
