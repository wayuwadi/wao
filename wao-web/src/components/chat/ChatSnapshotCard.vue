<script setup lang="ts">
import { computed, defineAsyncComponent, ref } from 'vue'
import type { SnapshotCard } from '@/utils/chatSnapshot'
import type { NormalizedAttachment } from '@/utils/chatMessageSegments'
import ChatMessageCard from './ChatMessageCard.vue'

const ChatSnapshotReaderModal = defineAsyncComponent(() => import('./ChatSnapshotReaderModal.vue'))
const props = defineProps<{ card: SnapshotCard; item: NormalizedAttachment; mine: boolean }>()
const open = ref(false)
const isNote = computed(() => props.card.kind === 'note')
const imageCount = computed(() => props.card.imageCount || props.card.images?.length || 0)
const cardContext = computed(() => (imageCount.value > 0 ? `含 ${imageCount.value} 张图` : undefined))
</script>

<template>
  <ChatMessageCard
    :kind="card.kind"
    :title="isNote ? undefined : card.title"
    :hide-heading="isNote"
    :excerpt="card.excerpt"
    :context="cardContext"
    action="查看全文"
    :action-label="isNote ? '查看小记全文' : '查看' + card.label + ' ' + card.title"
    @preview="open = true"
  />
  <ChatSnapshotReaderModal
    v-if="open"
    :card="card"
    :item="item"
    :mine="mine"
    @close="open = false"
  />
</template>
