<script setup lang="ts">
import { Popover } from 'ant-design-vue'
import { computed, ref, useId, watch } from 'vue'
import { useSessionStore } from '@/stores/session'
import type { Comment } from '@/types'
import { commentParts } from '@/utils/taskCommentContent'
import { absoluteTime } from '@/utils/time'

const props = defineProps<{ title: string; comments?: Comment[] | null }>()
const session = useSessionStore()
const latest = computed(() => props.comments?.[props.comments.length - 1])
const excerpt = computed(() => commentParts(latest.value?.text ?? '')
  .map(part => part.image ? '［图片］' : part.text).join(''))
const open = ref(false)
const id = useId()
function show() { open.value = true }
function close() { open.value = false }
watch(latest, comment => { if (!comment) close() })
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
  <Popover v-if="latest" v-model:open="open" trigger="hover" placement="bottomLeft"
    :mouse-enter-delay="0.3" :arrow="false" destroy-tooltip-on-hide>
    <slot :trigger-attrs="{ 'aria-describedby': open ? id : undefined, onFocus: show, onBlur: close, onClick: close, onDragstart: close }" />
    <template #content>
      <div :id="id" class="comment-preview">
        <strong>{{ title }}</strong>
        <div class="comment-meta">最新评论 · {{ session.memberById(latest.who).name }} · {{ absoluteTime(latest.time) || latest.time }}</div>
        <p>{{ excerpt }}</p>
      </div>
    </template>
  </Popover>
  <slot v-else :trigger-attrs="{ title }" />
</template>

<style scoped>
.comment-preview { width: min(320px, calc(100vw - 64px)); overflow-wrap: anywhere; font: 400 var(--wao-font-body)/1.6 var(--wao-font); }
.comment-preview strong, .comment-preview p { display: -webkit-box; -webkit-box-orient: vertical; overflow: hidden; }
.comment-preview strong { -webkit-line-clamp: 2; font-weight: var(--wao-weight-heading); }
.comment-meta { margin-block: 4px; font-size: var(--wao-font-caption); color: var(--wao-text-3); }
.comment-preview p { margin: 0; white-space: pre-wrap; -webkit-line-clamp: 6; }
</style>
