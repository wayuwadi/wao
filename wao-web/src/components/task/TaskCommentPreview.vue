<script setup lang="ts">
import { Popover } from 'ant-design-vue'
import { computed, nextTick, ref, useId, watch } from 'vue'
import { useSessionStore } from '@/stores/session'
import type { Comment } from '@/types'
import CommentImageThumbnail from './CommentImageThumbnail.vue'
import CommentImageDialog from './CommentImageDialog.vue'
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
const previews = computed(() => recent.value.map(({ comment, index }) => {
  const parts = commentParts(comment.text)
  return { comment, index, text: parts.map(part => part.text ?? '').join('').trim(), images: parts.flatMap(part => part.image ? [part.image] : []) }
}))
const open = ref(false)
const image = ref('')
const panel = ref<HTMLElement | null>(null)
let anchor: HTMLElement | null = null
const id = useId()
function rememberAnchor(event: Event) { anchor = event.currentTarget as HTMLElement }
function show(event: FocusEvent) { rememberAnchor(event); if (!image.value) open.value = true }
function close() { open.value = false }
function onBlur(event: FocusEvent) {
  if (!panel.value?.contains(event.relatedTarget as Node | null)) close()
}
function enterImages(event: KeyboardEvent) {
  const first = panel.value?.querySelector<HTMLButtonElement>('button')
  if (open.value && event.key === 'Tab' && !event.shiftKey && first) {
    event.preventDefault()
    first.focus()
  }
}
function leaveImages(event: KeyboardEvent) {
  if (event.key !== 'Tab') return
  const buttons = panel.value?.querySelectorAll('button')
  if (!buttons?.length) return
  const boundary = event.shiftKey ? buttons[0] : buttons[buttons.length - 1]
  if (event.target !== boundary) return
  if (event.shiftKey) event.preventDefault()
  anchor?.focus({ preventScroll: true })
  close()
}
function hoverChanged(value: boolean) {
  if (image.value || !value && (document.activeElement === anchor || panel.value?.contains(document.activeElement))) return
  open.value = value
}
function preview(src: string) { image.value = src; close() }
async function leavePreview() {
  image.value = ''
  await nextTick()
  if (anchor?.isConnected) anchor.focus({ preventScroll:true })
  close()
}
watch(() => [session.userId, session.account?.accountId, props.comments], () => { image.value = '' })
watch(hasComments, available => { if (!available) close() })
watch(open, (visible, _, onCleanup) => {
  if (!visible) return
  function dismiss(event: KeyboardEvent) {
    if (event.key === 'Escape') {
      if (panel.value?.contains(document.activeElement)) anchor?.focus({ preventScroll:true })
      close()
    }
  }
  document.addEventListener('keydown', dismiss)
  onCleanup(() => document.removeEventListener('keydown', dismiss))
})
</script>

<template>
  <Popover v-if="hasComments" :open="open" @update:open="hoverChanged" trigger="hover" placement="bottomLeft"
    :mouse-enter-delay="0.3" :arrow="false" destroy-tooltip-on-hide>
    <slot :trigger-attrs="{ 'aria-describedby': open ? id : undefined, onFocus: show, onBlur, onKeydown: enterImages, onMouseenter: rememberAnchor, onClick: close, onDragstart: close }" />
    <template #content>
      <div :id="id" ref="panel" class="comment-preview" @focusout="onBlur" @keydown="leaveImages">
        <strong>{{ title }}</strong>
        <ol aria-label="最近评论">
          <li v-for="{ comment, index, text, images } in previews" :key="comment.id ?? index">
            <div class="comment-meta">{{ session.memberById(comment.who).name }} · {{ absoluteTime(comment.time) || comment.time }}</div>
            <p v-if="text">{{ text }}</p>
            <div v-if="images.length" class="preview-images"><CommentImageThumbnail v-for="(src, i) in images" :key="i" :src="src" @preview="preview" /></div>
          </li>
        </ol>
      </div>
    </template>
  </Popover>
  <slot v-else :trigger-attrs="{ title }" />
  <CommentImageDialog v-if="image" :src="image" @close="leavePreview" />
</template>

<style scoped>
.comment-preview { width: min(320px, calc(100vw - 64px)); overflow-wrap: anywhere; font: 400 var(--wao-font-body)/1.6 var(--wao-font); }
.preview-images { display:flex; flex-wrap:wrap; }
.comment-preview strong, .comment-preview p { display: -webkit-box; -webkit-box-orient: vertical; overflow: hidden; }
.comment-preview strong { -webkit-line-clamp: 2; font-weight: var(--wao-weight-heading); }
.comment-preview ol { list-style: none; margin: 0; padding: 0; max-height: 58dvh; overflow-y: auto; }
.comment-preview li + li { margin-top: var(--wao-space-1); border-top: 1px solid var(--wao-line); padding-top: 4px; }
.comment-preview li:not(:only-child) p { -webkit-line-clamp: 3; }
.comment-meta { margin-block: 4px; font-size: var(--wao-font-caption); color: var(--wao-text-3); }
.comment-preview p { margin: 0; white-space: pre-wrap; -webkit-line-clamp: 6; }
</style>
