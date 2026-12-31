<script setup lang="ts">
import { vScrollIndicator } from '@/utils/scrollbar'
import { computed, nextTick, ref, watch } from 'vue'
import { useDataStore } from '@/stores/data'
import { useSessionStore } from '@/stores/session'
import { useUiStore } from '@/stores/ui'
import CommentComposerBox from './CommentComposerBox.vue'
import CommentImageThumbnail from './CommentImageThumbnail.vue'
import CommentImageDialog from './CommentImageDialog.vue'
import { commentParts } from '@/utils/taskCommentContent'
import {
  commentErrors as errors,
  commentRequests as requests,
  commentTaskSaveErrors as taskSaveErrors,
  useTaskCommentComposer,
} from '@/composables/taskCommentComposer'
import { useSaveBeforeRefresh } from '@/composables/saveBeforeRefresh'
import { useNow } from '@/composables/now'
import { absoluteTime, relativeTime } from '@/utils/time'
import type { Comment } from '@/types'
import type { ConfirmAction } from '@/composables/confirmAction'
import ConfirmActionDialog from '@/components/ui/ConfirmActionDialog.vue'
import WaoButton from '@/components/ui/WaoButton.vue'

const props = defineProps<{ taskId: string; subId?: string }>()
const data = useDataStore()
const session = useSessionStore()
const ui = useUiStore()
const now = useNow()
const {
  member,
  key,
  draft,
  comments,
  busy,
  imageUploading,
  awaitingTaskSave,
  hasTaskSaveError,
  errorMessage,
  compose,
  mentionPeople,
  chooseMention,
  findMention,
  dismissMention,
  chooseImage,
  pasteImage,
  send,
  onKey,
  retryTask,
  sourceAvailable,
  setComments,
} = useTaskCommentComposer(props.taskId, props.subId)
const newestFirst = computed(() => [...comments.value].reverse())
const previewImage = ref('')
watch(() => [session.account?.accountId, session.userId, props.taskId, props.subId], () => { previewImage.value = '' })

const editing = ref<Comment | null>(null)
const editingText = ref('')
const confirmation = ref<ConfirmAction | null>(null)
function isEditing(comment: Comment) {
  const previous = editing.value
  if (!previous) return false
  return previous.id ? previous.id === comment.id : previous.who === comment.who && previous.time === comment.time && previous.text === comment.text
}
const editingMissing = computed(() => !!editing.value && !comments.value.some(isEditing))
function locate(comment: Comment) {
  if (comment.id) return comments.value.findIndex(item => item.id === comment.id && item.who === comment.who && item.time === comment.time && item.text === comment.text)
  const matches = comments.value.map((item, index) => ({ item, index })).filter(({ item }) =>
    item.who === comment.who && item.time === comment.time && item.text === comment.text)
  return matches.length === 1 ? matches[0]!.index : -1
}
const commentEditors = ref<HTMLTextAreaElement[]>([])
function canEditComment(comment: Comment) {
  return comment.who === member && !editing.value && !busy.value
}
async function beginEdit(comment: Comment) {
  if (!canEditComment(comment)) return
  editing.value = { ...comment }
  editingText.value = comment.text
  errors.delete(key)
  await nextTick()
  commentEditors.value[0]?.focus()
}
async function saveEdit() {
  const comment = editing.value
  const text = editingText.value.trim()
  if (!comment || !text || busy.value || !sourceAvailable() || comment.who !== member) return
  if (data.movingTask || data.movingSubtasks) { errors.set(key, '任务正在移动，请稍后重试。'); return }
  const index = locate(comment)
  if (index < 0) { errors.set(key, '评论已变化，请重新选择后编辑。'); return }
  requests.add(key)
  errors.delete(key)
  try {
    setComments(comments.value.map((item, i) => i === index ? { ...item, text } : item), '修改了评论')
    if (comments.value[index]?.text !== text) throw new Error('评论未能更新，请重试。')
    if (data.taskDraftErrors[props.taskId]) editing.value = { ...comment, text }
    else editing.value = null
    await data.flushTask(props.taskId)
    if (sourceAvailable() && data.taskSaveState(props.taskId) === 'error') {
      taskSaveErrors.add(key)
      errors.set(key, data.taskDraftErrors[props.taskId] ? '修改仅保存在当前页面，请保持页面打开并重试保存任务。' : '修改已保存在任务草稿中，同步失败，请重试保存任务。')
    } else if (sourceAvailable() && data.taskSaveState(props.taskId) === 'saved') editing.value = null
  } catch {
    if (data.taskDraftErrors[props.taskId]) { taskSaveErrors.add(key); errors.set(key, '修改仅保存在当前页面，请保持页面打开并重试保存任务。') }
    else if (!editing.value) { taskSaveErrors.add(key); errors.set(key, '修改已保存在任务草稿中，同步失败，请重试保存任务。') }
    else errors.set(key, '评论修改失败，请重试。')
  }
  finally { requests.delete(key) }
}
useSaveBeforeRefresh(async () => {
  if (busy.value || imageUploading.value) throw new Error('评论正在保存或上传，请稍后再刷新')
  if (editing.value && editingText.value !== editing.value.text) {
    await saveEdit()
    if (editing.value) throw new Error(errors.get(key) || '评论修改尚未保存')
  }
  if (taskSaveErrors.has(key) || awaitingTaskSave.value) {
    await retryTask()
    if (taskSaveErrors.has(key) || awaitingTaskSave.value) throw new Error('评论尚未保存，请重试')
  }
})
function requestDelete(comment: Comment) {
  if (busy.value || comment.who !== member) return
  const snapshot = { ...comment }
  let removedLocally = false
  confirmation.value = {
    title: '删除评论', description: '确定删除这条评论？此操作不可恢复。',
    run: async () => {
      if (!sourceAvailable()) throw new Error('任务已不存在或账号已切换。')
      if (data.movingTask || data.movingSubtasks) throw new Error('任务正在移动，请稍后重试。')
      if (!removedLocally) {
        const index = locate(snapshot)
        if (index < 0) throw new Error('评论已变化，请关闭后重新选择。')
        setComments(comments.value.filter((_, i) => i !== index), '删除了评论')
        if (locate(snapshot) !== -1) throw new Error('评论未能删除，请重试。')
        removedLocally = true
      }
      await data.flushTask(props.taskId)
      if (data.taskSaveState(props.taskId) === 'error') {
        const message=data.taskDraftErrors[props.taskId]
          ? '删除仅保存在当前页面，请保持页面打开并重试保存。' : '删除已保留在任务草稿中，请重试保存。'
        taskSaveErrors.add(key);errors.set(key,message)
        throw new Error(message)
      }
    },
  }
}
</script>

<template>
  <section class="task-comments" aria-label="任务评论">
    <h3>评论 <span v-if="comments.length">{{ comments.length }}</span></h3>
    <CommentComposerBox class="comment-compose" :busy="busy" :uploading="imageUploading" :pending="awaitingTaskSave" :empty="!draft.trim()" @image="chooseImage" @send="send">
      <textarea ref="compose" v-model="draft" @input="findMention" @click="findMention" @keydown.esc="dismissMention" rows="1" aria-label="评论内容" placeholder="留下评论…" :disabled="busy || imageUploading || awaitingTaskSave" @keydown="onKey" @paste="pasteImage" />
      <div v-if="mentionPeople.length" class="comment-mentions" aria-label="提及成员">
        <button v-for="person in mentionPeople" :key="person.id" type="button" @mousedown.prevent @click="chooseMention(person.name)">@{{ person.name }}</button>
      </div>
    </CommentComposerBox>
    <div v-if="draft && commentParts(draft).some(part => part.image)" class="comment-draft-preview" aria-label="评论图片预览"><template v-for="(part, index) in commentParts(draft)" :key="index"><CommentImageThumbnail v-if="part.image" :src="part.image" @preview="previewImage = $event" /></template></div>
    <p v-if="draft" class="comment-help">Enter 发送 · Shift + Enter 换行 · @成员名 发送私聊提醒</p>
    <p v-if="errorMessage" class="comment-error" role="alert">{{ errorMessage }}</p>
    <WaoButton v-if="hasTaskSaveError" variant="ghost" :disabled="busy" @click="data.taskConflicts[taskId] ? ui.openTask(taskId, subId) : retryTask()">{{ data.taskConflicts[taskId] ? '查看保存问题' : '重试保存任务' }}</WaoButton>
    <div v-scroll-indicator v-if="comments.length" class="comment-list">
      <article v-for="(comment, index) in newestFirst" :key="comment.id ?? comments.length - 1 - index" class="comment">
        <div class="comment-heading">
          <div class="comment-meta">
            <strong>{{ session.memberById(comment.who).name }}</strong>
            <time :title="absoluteTime(comment.time)">{{ relativeTime(comment.time, now) }}</time>
          </div>
          <span v-if="comment.who === member && !editing" class="comment-actions">
            <button type="button" :disabled="busy" aria-label="修改评论" @click="beginEdit(comment)">编辑</button>
            <button type="button" class="comment-delete" :disabled="busy" aria-label="删除评论" @click="requestDelete(comment)">删除</button>
          </span>
        </div>
        <template v-if="isEditing(comment)">
          <textarea ref="commentEditors" v-model="editingText" aria-label="修改评论内容" rows="2" :disabled="busy" />
          <div class="comment-edit-actions"><WaoButton variant="ghost" :disabled="busy" @click="editing = null">取消</WaoButton><WaoButton variant="primary" :disabled="!editingText.trim() || busy" @click="saveEdit">保存</WaoButton></div>
        </template>
        <p v-else class="comment-body">
          <template v-for="(part, partIndex) in commentParts(comment.text)" :key="partIndex">
            <CommentImageThumbnail v-if="part.image" :src="part.image" @preview="previewImage = $event" />
            <span v-else :title="canEditComment(comment) ? '双击编辑评论' : undefined" @dblclick="beginEdit(comment)">{{ part.text }}</span>
          </template>
        </p>
      </article>
    </div>
    <div v-if="editingMissing" class="missing-comment-edit" role="status">
      <p>评论已变化或删除，编辑草稿仍保留在这里。</p>
      <textarea v-model="editingText" aria-label="修改评论内容" rows="2" />
      <WaoButton variant="ghost" @click="editing = null">关闭编辑</WaoButton>
    </div>
    <CommentImageDialog v-if="previewImage" :src="previewImage" @close="previewImage = ''" />
    <ConfirmActionDialog v-if="confirmation" :action="confirmation" @close="confirmation = null" />
  </section>
</template>

<style scoped>
.comment-mentions { position: absolute; z-index: 2; bottom: 100%; left: 0; display: grid; max-height: 12rem; overflow: auto; background: var(--wao-bg-card); border: 1px solid var(--wao-line); box-shadow: var(--wao-shadow-pop-2); }
.comment-mentions button { padding: 6px 12px; text-align: left; border: 0; background: transparent; color: var(--wao-text); cursor: pointer; }
.comment-mentions button:hover, .comment-mentions button:focus-visible { background: var(--wao-primary-soft); }

.task-comments { margin-block: var(--wao-space-1); }
.comment-compose :deep(.send:not(:disabled)) { background: var(--wao-primary); color: var(--wao-on-primary); }
.comment-compose :deep(.send:not(:disabled):hover) { background: var(--wao-primary-hover); }
h3 { margin: 0 0 var(--wao-space-1); color: var(--wao-text-2); font-size: var(--wao-font-help); font-weight: var(--wao-weight-heading); }
h3 span, .comment-help { color: var(--wao-text-3); font-size: var(--wao-font-help); font-weight: 400; }
.comment-list { margin-top: var(--wao-space-2); max-height: 38dvh; overflow-y: auto; display: flex; flex-direction: column; gap: var(--wao-space-2); }
.comment { padding-bottom: var(--wao-space-2); border-bottom: 1px solid var(--wao-divider); }
.comment:last-child { padding-bottom: 0; border-bottom: 0; }
.comment-heading { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: var(--wao-space-1); }
.comment-meta { display: inline-flex; align-items: baseline; flex-wrap: wrap; gap: var(--wao-space-1); min-width: 0; }
.comment-meta strong { color: var(--wao-text); font-size: var(--wao-font-body); font-weight: var(--wao-weight-heading); }
.comment-meta time { color: var(--wao-text-3); font-size: var(--wao-font-caption); font-weight: 400; }
.comment-actions { display: inline-flex; align-items: center; gap: 2px; margin-left: auto; }
.comment-actions button { padding: 2px 6px; border: 0; border-radius: var(--wao-radius-control-inner); background: transparent; color: var(--wao-text-3); font-size: var(--wao-font-caption); line-height: 1.4; cursor: pointer; }
.comment-actions button:hover:not(:disabled) { background: var(--wao-bg-hover); color: var(--wao-text); }
.comment-actions .comment-delete:hover:not(:disabled) { background: var(--wao-danger-bg); color: var(--wao-danger-strong); }
.comment p { margin: 4px 0 0; color: var(--wao-text); white-space: pre-wrap; overflow-wrap: anywhere; line-height: var(--wao-line-body); }
.comment-draft-preview { display: flex; flex-wrap: wrap; gap: var(--wao-space-1); margin-top: var(--wao-space-1); }
.comment textarea, .missing-comment-edit textarea { box-sizing: border-box; width: 100%; min-width: 0; min-height: 42px; padding: var(--wao-space-1); resize: vertical; border: 1px solid var(--wao-line-control); border-radius: var(--wao-radius-control); background: var(--wao-bg-card); color: var(--wao-text); font: 400 var(--wao-font-body)/1.7 var(--wao-font); }
.comment textarea:focus-visible, .missing-comment-edit textarea:focus-visible { outline: none; border-color: var(--wao-line-strong); }
button:focus-visible { outline: 2px solid var(--wao-primary); outline-offset: 2px; }

.comment-help, .comment-error { margin: var(--wao-space-1) 0 0; }
.comment-error { color: var(--wao-danger-strong); font-size: var(--wao-font-help); }
.comment-edit-actions { display: flex; justify-content: flex-end; gap: var(--wao-space-1); }
.missing-comment-edit p { color: var(--wao-text-3); }
@media (max-width: 760px) { textarea { font-size: var(--wao-font-card-title); } }
@media (pointer: coarse) { .comment-heading button { min-height: 44px; } }
</style>
