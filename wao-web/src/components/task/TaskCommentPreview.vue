<script setup lang="ts">
import { Popover } from 'ant-design-vue'
import { computed, nextTick, onBeforeUnmount, ref, useId, watch } from 'vue'
import { useDataStore } from '@/stores/data'
import { useSessionStore } from '@/stores/session'
import type { Comment } from '@/types'
import CommentImageThumbnail from './CommentImageThumbnail.vue'
import CommentImageDialog from './CommentImageDialog.vue'
import TaskCommentQuickComposer from './TaskCommentQuickComposer.vue'
import { commentParts } from '@/utils/taskCommentContent'
import { absoluteTime, parseTimestamp } from '@/utils/time'

const props = defineProps<{
  title: string
  comments?: Comment[] | null
  taskId?: string
  subId?: string
}>()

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
const enabled = computed(() => canComment.value || !!liveComments.value?.length)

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
const composeOnly = ref(false)
const image = ref('')
const panel = ref<HTMLElement | null>(null)
const listRef = ref<HTMLElement | null>(null)
const pointerInPanel = ref(false)
const composerActive = ref(false)
const composerPending = ref(false)
const composer = ref<InstanceType<typeof TaskCommentQuickComposer>>()
const focusRequested = ref(false)
let anchor: HTMLElement | null = null
const id = useId()

function rememberAnchor(event: Event) {
  anchor = event.currentTarget as HTMLElement
}
// 标记与快捷入口共享同一个浮层，只有标记可触发悬停预览。
let hoverTimer: ReturnType<typeof setTimeout> | undefined
onBeforeUnmount(() => clearTimeout(hoverTimer))
function hoverLabel(event: MouseEvent) {
  clearTimeout(hoverTimer)
  if (open.value || image.value || !enabled.value) return
  rememberAnchor(event)
  hoverTimer = setTimeout(() => { composeOnly.value = false; open.value = true }, 300)
}
function leaveLabel() {
  clearTimeout(hoverTimer)
  hoverTimer = setTimeout(() => {
    if (!pointerInPanel.value) openChanged(false)
  }, 150)
}
function show(event: FocusEvent) {
  clearTimeout(hoverTimer)
  rememberAnchor(event)
  if (!image.value) { composeOnly.value = false; open.value = true }
}
function close() {
  clearTimeout(hoverTimer)
  open.value = false
  focusRequested.value = false
  pointerInPanel.value = false
}
function onTriggerClick(event: MouseEvent, quick = false) {
  composeOnly.value = quick
  clearTimeout(hoverTimer)
  event.stopPropagation()
  rememberAnchor(event)
  open.value = true
  focusRequested.value = canComment.value
}
// 浮层第一次挂载时仍可能被定位容器隐藏，等布局完成再聚焦。
watch([composer, focusRequested], ([box, requested], _, onCleanup) => {
  if (!box || !requested) return
  const frame = requestAnimationFrame(() => {
    if (open.value) box.focus()
    focusRequested.value = false
  })
  onCleanup(() => cancelAnimationFrame(frame))
}, { flush: 'post' })
function onBlur(event: FocusEvent) {
  const next = event.relatedTarget as Node | null
  if (panel.value?.contains(next) || next === anchor) return
  if (pointerInPanel.value || composerPending.value || composerActive.value) return
  close()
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
    if (event.isComposing || event.keyCode === 229) return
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
  if (value) open.value = true
  else if (!composerPending.value && !composerActive.value && document.activeElement !== anchor &&
    !panel.value?.contains(document.activeElement)) close()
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
  [() => session.userId, () => session.account?.accountId, () => props.taskId, () => props.subId],
  () => {
    image.value = ''
    close()
  },
)
watch(() => props.comments, () => { image.value = '' })
watch(enabled, available => {
  if (!available) close()
})
watch(open, (visible, _, onCleanup) => {
  if (!visible) return
  function dismissKey(event: KeyboardEvent) {
    if (event.key === 'Escape' && !event.defaultPrevented && !event.isComposing) {
      event.preventDefault()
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

const composeAttrs = computed(() => ({
  'aria-describedby': open.value && composeOnly.value ? id : undefined,
  'aria-expanded': open.value && composeOnly.value,
  onBlur,
  onKeydown: enterImages,
  onClick: (event: MouseEvent) => onTriggerClick(event, true),
  onDragstart: close,
}))
const triggerAttrs = computed(() => ({
  ...composeAttrs.value,
  'aria-describedby': open.value && !composeOnly.value ? id : undefined,
  'aria-expanded': open.value && !composeOnly.value,
  onClick: (event: MouseEvent) => onTriggerClick(event),
  onFocus: show,
  onMouseenter: hoverLabel,
  onMouseleave: leaveLabel,
}))
</script>

<template>
  <Popover
    v-if="enabled"
    :open="open"
    :trigger="[]"
    placement="bottomLeft"
    :arrow="false"
    destroy-tooltip-on-hide
    @update:open="openChanged"
  >
    <slot :trigger-attrs="triggerAttrs" :compose-attrs="composeAttrs" :can-comment="canComment" />
    <template #content>
      <div
        :id="id"
        ref="panel"
        class="comment-preview"
        :class="{ 'comment-preview--quick': canComment }"
        @click.stop
        @pointerenter="pointerInPanel = true"
        @pointerleave="pointerInPanel = false; leaveLabel()"
        @focusout="onBlur"
        @keydown="onPanelKeydown"
      >
        <strong>{{ title }}</strong>
        <ol v-if="!composeOnly && previews.length" ref="listRef" aria-label="最近评论">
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
        <TaskCommentQuickComposer
          v-if="canComment && taskId"
          :key="`${taskId}:${subId ?? ''}`"
          :task-id="taskId"
          :sub-id="subId"
          ref="composer"
          @active-change="composerActive = $event"
          @pending-change="composerPending = $event"
          @preview-image="preview"
          @open-detail="close"
          @sent="handleComposerSent"
        />
      </div>
    </template>
  </Popover>
  <slot v-else :trigger-attrs="{ title }" :compose-attrs="composeAttrs" :can-comment="false" />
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
</style>
