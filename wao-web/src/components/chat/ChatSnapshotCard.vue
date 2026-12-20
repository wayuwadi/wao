<script setup lang="ts">
import { computed, defineAsyncComponent, ref } from 'vue'
import { useRouter } from 'vue-router'
import type { SnapshotCard } from '@/utils/chatSnapshot'
import type { NormalizedAttachment } from '@/utils/chatMessageSegments'
import { useMessageLinks } from '@/composables/messageLinks'
import { useDataStore } from '@/stores/data'
import ChatMessageCard from './ChatMessageCard.vue'
import WaoButton from '@/components/ui/WaoButton.vue'

const ChatFilePreview = defineAsyncComponent(() => import('./ChatFilePreview.vue'))
const props = defineProps<{ card: SnapshotCard; item: NormalizedAttachment; mine: boolean }>()
const router = useRouter()
const links = useMessageLinks()
const data = useDataStore()
const open = ref(false)
const isNote = computed(() => props.card.kind === 'note')
const hasOriginal = computed(() => props.mine || data.docById(props.card.id)?.id === props.card.id)

function locate() {
  const path = router.resolve({
    path: '/notes', query: { note: props.card.id, findRequest: crypto.randomUUID(), match: 'title' },
  }).fullPath
  open.value = false
  links.openSidebar({ kind: 'workspace', path, title: props.card.title, icon: 'ri-sticky-note-line' })
}
</script>

<template>
  <ChatMessageCard :kind="card.kind" :title="isNote ? undefined : card.title" :hide-heading="isNote"
    :excerpt="card.excerpt" context="发送时的副本" action="查看全文"
    :action-label="isNote ? '预览小记正文' : '预览' + card.label + ' ' + card.title" @preview="open = true" />
  <ChatFilePreview v-if="open" :source="item.source" :name="isNote ? '小记.txt' : card.title + '.txt'"
    :dialog-title="isNote ? '小记 · 发送时的副本' : undefined" :strip-prefix="isNote ? card.title : undefined"
    kind="text" @close="open = false">
    <template #actions>
      <WaoButton v-if="isNote && hasOriginal" @click="locate">定位原小记</WaoButton>
      <span v-else class="hint">仅供阅读 · 发送时的文字副本</span>
    </template>
  </ChatFilePreview>
</template>

<style scoped>
.hint { color: var(--wao-text-3); font-size: var(--wao-font-help); }
</style>
