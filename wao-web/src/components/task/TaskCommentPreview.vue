<script setup lang="ts">
import { Popover } from 'ant-design-vue'
import { computed, nextTick, ref, useId, watch } from 'vue'
import { useDataStore } from '@/stores/data'
import { useSessionStore } from '@/stores/session'
import type { Comment } from '@/types'
import CommentImageThumbnail from './CommentImageThumbnail.vue'
import CommentImageDialog from './CommentImageDialog.vue'
import TaskCommentQuickComposer from './TaskCommentQuickComposer.vue'
import { commentParts } from '@/utils/taskCommentContent'
import { absoluteTime, parseTimestamp } from '@/utils/time'

const props = withDefaults(
  defineProps<{
    title: string
    comments?: Comment[] | null
    taskId?: string
    subId?: string
    triggerMode?: 'hover' | 'click'
    autoFocusComposer?: boolean
  }>(),
  {
    triggerMode: 'hover',
    autoFocusComposer: false,
  },
)

const data = useDataStore()
const session = useSessionStore()
const canComment = computed(
  () =>
    !!props.taskId &&
    !!data.taskById(props.taskId) &&
    (!props.subId || !!data.subById(props.taskId, props.subId)),
)
const liveComments = computed(() => {
  if (canComment.value && props.taskId) {
    return props.subId
      ? data.subById(props.taskId, props.subId)?.comments
      : data.taskById(props.taskId)?.comments
  }
  return props.comments
})
const hasComments = computed(() => !!liveComments.value?.length)
const allowEmpty = computed(() => props.triggerMode === 'click' && canComment.value)
const enabled = computed(() => hasComments.value || allowEmpty.value)

const recent = computed(() =>
  (liveComments.value ?? [])
    .map((comment, index) => ({
      comment,
      index,
      timestamp: parseTimestamp(comment.time)?.getTime() ?? Number.NEGATIVE_INFINITY,
    }))
    .sort((a, b) => (a.timestamp === b.timestamp ? b.index - a.index : b.timestamp - a.timestamp))
    .slice(0, 3),
)
const previews = computed(() =>
  recent.value.map(({ comment, index }) => {
    const parts = commentParts(comment.text)
    return {
      comment,
      index,
      text: parts.map(part => part.text ?? '').join('').trim(),
      images: parts.flatMap(part => (part.image ? [part.image] : [])),
    }
  }),
)

const open = ref(false)
const image = ref('')
const panel = ref<HTMLElement | null>(null)
const listRef = ref<HTMLElement | null>(null)
const pointerInPanel = ref(false)
const composerActive = ref(false)
const composerPending = ref(false)
let anchor: HTMLElement | null = null
const id = useId()

function rememberAnchor(event: Event) {
  anchor = event.currentTarget as HTMLElement
}
function show(event: FocusEvent) {
  rememberAnchor(event)
  if (props.triggerMode === 'hover' && !image.value) open.value = true
}
function close() {
  open.value = false
  pointerInPanel.value = false
}
function onTriggerClick(event: MouseEvent) {
  rememberAnchor(event)
  if (props.triggerMode === 'click') {
    event.stopPropagation()
    return
  }
  close()
}
function onBlur(event: FocusEvent) {
  const next = event.relatedTarget as Node | null
  if (panel.value?.contains(next) || next === anchor) return
  if (pointerInPanel.value || composerPending.value || composerActive.value) return
  if (props.triggerMode === 'hover') close()
}
function enterImages(event: KeyboardEvent) {
  const first = panel.value?.querySelector<HTMLElement>('button:not(:disabled), textarea:not(:disabled)')
  if (open.value && event.key === 'Tab' && !event.shiftKey && first) {
    event.preventDefault()
    first.focus()
  }
}
function onPanelKeydown(event: KeyboardEvent) {
  if (event.key === 'Escape') {
    event.stopPropagation()
    if (panel.value?.contains(document.activeElement)) anchor?.focus({ preventScroll: true })
    close()
    return
  }
  const target = event.target as HTMLElement | null
  if (target?.tagName === 'TEXTAREA' || target?.tagName === 'INPUT') {
    event.stopPropagation()
  }
  if (event.key !== 'Tab') return
  const focusables = panel.value?.querySelectorAll<HTMLElement>(
    'button:not(:disabled), textarea:not(:disabled), input:not([type="hidden"]):not(:disabled)',
  )
  if (!focusables?.length) return
  const boundary = event.shiftKey ? focusables[0] : focusables[focusables.length - 1]
  if (event.target !== boundary) return
  if (event.shiftKey) event.preventDefault()
  anchor?.focus({ preventScroll: true })
  close()
}
function openChanged(value: boolean) {
  if (image.value) return
  if (!value) {
    if (composerPending.value) return
    if (
      props.triggerMode === 'hover' &&
      (composerActive.value || document.activeElement === anchor || panel.value?.contains(document.activeElement))
    ) {
      return
    }
  }
  open.value = value
  if (!value) pointerInPanel.value = false
}
function preview(src: string) {
  image.value = src
  close()
}
async function leavePreview() {
  image.value = ''
  await nextTick()
  if (anchor?.isConnected) anchor.focus({ preventScroll: true })
  close()
}
function handleComposerSent() {
  if (listRef.value) listRef.value.scrollTop = 0
}

watch(
  () => [session.userId, session.account?.accountId, props.comments, props.taskId, props.subId],
  () => {
    image.value = ''
  },
)
watch(enabled, available => {
  if (!available) close()
})
watch(open, (visible, _, onCleanup) => {
  if (!visible) return
  function dismissKey(event: KeyboardEvent) {
    if (event.key === 'Escape' && !event.defaultPrevented) {
      if (panel.value?.contains(document.activeElement)) anchor?.focus({ preventScroll: true })
      close()
    }
  }
  function dismissPointer(event: PointerEvent) {
    if (composerPending.value) return
    const target = event.target as Node | null
    if (!target) return
    if (panel.value?.contains(target) || anchor?.contains(target)) return
    close()
  }
  document.addEventListener('keydown', dismissKey)
  document.addEventListener('pointerdown', dismissPointer, true)
  onCleanup(() => {
    document.removeEventListener('keydown', dismissKey)
    document.removeEventListener('pointerdown', dismissPointer, true)
  })
})

const triggerAttrs = computed(() =>
  props.triggerMode === 'click'
    ? {
        'aria-describedby': open.value ? id : undefined,
        'aria-expanded': open.value,
        onClick: onTriggerClick,
        onDragstart: close,
      }
    : {
        'aria-describedby': open.value ? id : undefined,
        onFocus: show,
        onBlur,
        onKeydown: enterImages,
        onMouseenter: rememberAnchor,
        onClick: onTriggerClick,
        onDragstart: close,
      },
)
</script>

<template>
  <Popover
    v-if="enabled"
    :open="open"
    :trigger="triggerMode"
    placement="bottomLeft"
    :mouse-enter-delay="triggerMode === 'hover' ? 0.3 : 0"
    :arrow="false"
    destroy-tooltip-on-hide
    @update:open="openChanged"
  >
    <slot :trigger-attrs="triggerAttrs" />
    <template #content>
      <div
        :id="id"
        ref="panel"
        class="comment-preview"
        :class="{ 'comment-preview--quick': canComment }"
        @click.stop
        @pointerenter="pointerInPanel = true"
        @pointerleave="pointerInPanel = false"
        @focusout="onBlur"
        @keydown="onPanelKeydown"
      >
        <strong>{{ title }}</strong>
        <ol v-if="previews.length" ref="listRef" aria-label="最近评论">
          <li v-for="{ comment, index, text, images } in previews" :key="comment.id ?? index">
            <div class="comment-meta">
              {{ session.memberById(comment.who).name }} · {{ absoluteTime(comment.time) || comment.time }}
            </div>
            <p v-if="text">{{ text }}</p>
            <div v-if="images.length" class="preview-images">
              <CommentImageThumbnail v-for="(src, i) in images" :key="i" :src="src" @preview="preview" />
            </div>
          </li>
        </ol>
        <p v-else class="comment-empty">暂无评论，写条跟进吧</p>
        <TaskCommentQuickComposer
          v-if="canComment && taskId"
          :key="`${taskId}:${subId ?? ''}`"
          :task-id="taskId"
          :sub-id="subId"
          :auto-focus="autoFocusComposer"
          @active-change="composerActive = $event"
          @pending-change="composerPending = $event"
          @preview-image="preview"
          @open-detail="close"
          @sent="handleComposerSent"
        />
      </div>
    </template>
  </Popover>
  <slot v-else :trigger-attrs="{ title }" />
  <CommentImageDialog v-if="image" :src="image" @close="leavePreview" />
</template>

<style scoped>
.comment-preview {
  width: min(320px, calc(100vw - 64px));
  overflow-wrap: anywhere;
  font: 400 var(--wao-font-body)/1.6 var(--wao-font);
}
.comment-preview.comment-preview--quick {
  width: min(352px, calc(100vw - 64px));
}
.preview-images {
  display: flex;
  flex-wrap: wrap;
}
.comment-preview strong,
.comment-preview li p {
  display: -webkit-box;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
.comment-preview strong {
  -webkit-line-clamp: 2;
  font-weight: var(--wao-weight-heading);
}
.comment-preview ol {
  list-style: none;
  margin: 0;
  padding: 0;
  max-height: 58dvh;
  overflow-y: auto;
}
.comment-preview.comment-preview--quick ol {
  max-height: 44dvh;
}
.comment-preview li + li {
  margin-top: var(--wao-space-1);
  border-top: 1px solid var(--wao-line);
  padding-top: 4px;
}
.comment-preview li:not(:only-child) p {
  -webkit-line-clamp: 3;
}
.comment-meta {
  margin-block: 4px;
  font-size: var(--wao-font-caption);
  color: var(--wao-text-3);
}
.comment-preview li p {
  margin: 0;
  white-space: pre-wrap;
  -webkit-line-clamp: 6;
}
.comment-empty {
  margin: var(--wao-space-1) 0 0;
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
}
</style>
