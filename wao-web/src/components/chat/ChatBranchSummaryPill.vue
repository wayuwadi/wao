<script setup lang="ts">
import { computed } from 'vue'
import type { ThreadSummary } from '@/api/conversations'

const props = defineProps<{
  summary: ThreadSummary
  active?: boolean
  unread?: boolean
}>()

const emit = defineEmits<{
  open: []
}>()

const summaryText = computed(() => {
  const count = props.summary.replyCount
  const names = (props.summary.participantNames || []).filter((n) => n && n.trim())
  const lead = names[0] || props.summary.boundTwinName || (props.summary.boundAi ? 'WAO AI' : '成员')
  if (count <= 0 && props.summary.generating) {
    return `${lead} 正在生成分支回复`
  }
  if (names.length > 1 || count > 1) {
    return `${lead} 等 ${count} 条分支回复`
  }
  return `${lead} 的 ${count} 条分支回复`
})
</script>

<template>
  <button
    type="button"
    class="im-branch-pill"
    :class="{ 'is-active': active, 'is-generating': summary.generating, 'is-unread': unread && !active }"
    :aria-expanded="Boolean(active)"
    data-testid="chat-branch-summary-pill"
    @click.stop="emit('open')"
  >
    <span v-if="summary.generating" class="im-branch-pill-dot" aria-hidden="true" />
    <span
      v-else-if="unread && !active"
      class="im-branch-pill-unread-dot"
      data-testid="branch-pill-unread-dot"
      aria-label="有新分支回复"
    />
    <i v-else class="ri-chat-3-line im-branch-pill-icon" aria-hidden="true" />
    <span class="im-branch-pill-text">{{ summaryText }}</span>
    <span v-if="summary.generating" class="im-branch-pill-thinking">思考中…</span>
    <i class="ri-arrow-right-s-line im-branch-pill-arrow" aria-hidden="true" />
  </button>
</template>
