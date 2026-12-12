<script setup lang="ts">
import { computed, defineAsyncComponent, ref } from 'vue'
import { useRouter } from 'vue-router'
import type { ChatNote } from '@/utils/chatNote'
import type { NormalizedAttachment } from '@/utils/chatMessageSegments'
import { useMessageLinks } from '@/composables/messageLinks'
import { useDataStore } from '@/stores/data'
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
  <button type="button" class="note-card" aria-haspopup="dialog" :aria-label="'预览小记 ' + note.title" @click.stop="open = true">
    <span class="label"><i class="ri-sticky-note-line" aria-hidden="true" /> 小记</span>
    <strong>{{ note.title }}</strong>
    <span class="excerpt">{{ note.excerpt }}</span>
    <span class="hint">预览发送时的正文 <i class="ri-arrow-right-s-line" aria-hidden="true" /></span>
  </button>
  <ChatFilePreview v-if="open" :source="item.source" :name="note.title + '.txt'" kind="text" @close="open = false">
    <template #actions>
      <WaoButton v-if="hasOriginal" @click="locate">定位原小记</WaoButton>
      <span v-else class="hint">文字副本 · 不授予原文权限</span>
    </template>
  </ChatFilePreview>
</template>

<style scoped>
button.note-card {
  display: grid;
  gap: var(--wao-space-2);
  width: min(18rem, 100%);
  height: auto;
  padding: var(--wao-space-1);
  text-align: start;
  white-space: normal;
  color: var(--wao-text);
  overflow-wrap: anywhere;
}
.label, .hint { display: flex; align-items: center; gap: var(--wao-space-1); font-size: var(--wao-font-help); }
.label { color: var(--wao-primary-text); }
.hint { color: var(--wao-text-3); }
.excerpt, strong { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; overflow: hidden; }
.excerpt { color: var(--wao-text-2); line-height: 1.5; -webkit-line-clamp: 3; }
.note-card:focus-visible { outline: 2px solid var(--wao-primary); }
</style>
