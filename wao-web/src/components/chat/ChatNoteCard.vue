<script setup lang="ts">
import { computed, defineAsyncComponent, ref } from 'vue'
import { useRouter } from 'vue-router'
import type { ChatNote } from '@/utils/chatNote'
import type { NormalizedAttachment } from '@/utils/chatMessageSegments'
import { useMessageLinks } from '@/composables/messageLinks'
import { useDataStore } from '@/stores/data'
import ChatMessageCard from './ChatMessageCard.vue'
import WaoButton from '@/components/ui/WaoButton.vue'

const ChatFilePreview = defineAsyncComponent(() => import('./ChatFilePreview.vue'))
const props = defineProps<{ note: ChatNote; item: NormalizedAttachment; mine: boolean }>()
const router = useRouter()
const links = useMessageLinks()
const data = useDataStore()
const open = ref(false)
const hasOriginal = computed(() => props.mine || data.docById(props.note.id)?.id === props.note.id)

function locate() {
  const path = router.resolve({
    path: '/notes', query: { note: props.note.id, findRequest: crypto.randomUUID(), match: 'title' },
  }).fullPath
  open.value = false
  links.openSidebar({ kind: 'workspace', path, title: props.note.title, icon: 'ri-sticky-note-line' })
}
</script>

<template>
  <ChatMessageCard kind="note" :title="note.title" :excerpt="note.excerpt" context="发送时的副本"
    action="查看全文" :action-label="'预览小记 ' + note.title" @preview="open = true" />
  <ChatFilePreview v-if="open" :source="item.source" :name="note.title + '.txt'" kind="text" @close="open = false">
    <template #actions>
      <WaoButton v-if="hasOriginal" @click="locate">定位原小记</WaoButton>
      <span v-else class="hint">文字副本 · 不授予原文权限</span>
    </template>
  </ChatFilePreview>
</template>

<style scoped>
.hint { color: var(--wao-text-3); font-size: var(--wao-font-help); }
</style>
