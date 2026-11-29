<script setup lang="ts">
import { Popover } from 'ant-design-vue'
import { computed, ref, useId, watch } from 'vue'
import { useSessionStore } from '@/stores/session'
import type { Comment } from '@/types'
import { commentParts } from '@/utils/taskCommentContent'
import { absoluteTime, parseTimestamp } from '@/utils/time'

const props = defineProps<{ title: string; comments?: Comment[] | null }>()
const session = useSessionStore()
const hasComments = computed(() => !!props.comments?.length)
const recent = computed(() => (props.comments ?? [])
  .map((comment, index) => ({
    comment, index,
    timestamp: parseTimestamp(comment.time)?.getTime() ?? Number.NEGATIVE_INFINITY,
  }))
  .sort((a, b) => a.timestamp === b.timestamp ? b.index - a.index : b.timestamp - a.timestamp)
  .slice(0, 3))
function excerpt(text: string) {
  return commentParts(text).map(part => part.image ? '［图片］' : part.text).join('')
}
const open = ref(false)
const id = useId()
function show() { open.value = true }
function close() { open.value = false }
watch(hasComments, available => { if (!available) close() })
watch(open, (visible, _, onCleanup) => {
  if (!visible) return
  function dismiss(event: KeyboardEvent) {
    if (event.key === 'Escape') close()
  }
  document.addEventListener('keydown', dismiss)
  onCleanup(() => document.removeEventListener('keydown', dismiss))
})
</script>

<template>
  <Popover v-if="hasComments" v-model:open="open" trigger="hover" placement="bottomLeft"
    :mouse-enter-delay="0.3" :arrow="false" destroy-tooltip-on-hide>
    <slot :trigger-attrs="{ 'aria-describedby': open ? id : undefined, onFocus: show, onBlur: close, onClick: close, onDragstart: close }" />
    <template #content>
      <div :id="id" class="comment-preview">
        <strong>{{ title }}</strong>
        <ol aria-label="最近评论">
          <li v-for="{ comment, index } in recent" :key="comment.id ?? index">
            <div class="comment-meta">{{ session.memberById(comment.who).name }} · {{ absoluteTime(comment.time) || comment.time }}</div>
            <p>{{ excerpt(comment.text) }}</p>
          </li>
        </ol>
      </div>
    </template>
  </Popover>
  <slot v-else :trigger-attrs="{ title }" />
</template>

<style scoped>
.comment-preview { width: min(320px, calc(100vw - 64px)); overflow-wrap: anywhere; font: 400 var(--wao-font-body)/1.6 var(--wao-font); }
.comment-preview strong, .comment-preview p { display: -webkit-box; -webkit-box-orient: vertical; overflow: hidden; }
.comment-preview strong { -webkit-line-clamp: 2; font-weight: var(--wao-weight-heading); }
.comment-preview ol { list-style: none; margin: 0; padding: 0; max-height: 58dvh; overflow-y: auto; }
.comment-preview li + li { margin-top: var(--wao-space-1); border-top: 1px solid var(--wao-line); padding-top: 4px; }
.comment-preview li:not(:only-child) p { -webkit-line-clamp: 3; }
.comment-meta { margin-block: 4px; font-size: var(--wao-font-caption); color: var(--wao-text-3); }
.comment-preview p { margin: 0; white-space: pre-wrap; -webkit-line-clamp: 6; }
</style>
