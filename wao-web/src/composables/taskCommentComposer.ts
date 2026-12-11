import { computed, reactive, ref, watch } from 'vue'
import { apiUploadTaskCommentImage } from '@/api/board'
import { useCommentMentions } from '@/composables/commentMentions'
import { useDataStore } from '@/stores/data'
import { useSessionStore } from '@/stores/session'
import type { Comment } from '@/types'
import { hasPendingCommentDraft, uploadingCommentImages, writeCommentDraft } from '@/utils/taskCommentDraftWrites'
import { nowIso } from '@/utils/time'

// 同一任务在详情抽屉和悬停快速评论浮层间切换时共用同一份草稿、请求与错误状态。
export const commentDrafts = reactive(new Map<string, string>())
export const commentRequests = reactive(new Set<string>())
export const commentErrors = reactive(new Map<string, string>())
export const commentTaskSaveErrors = reactive(new Set<string>())
const submittedDrafts = reactive(new Map<string, string>())
const cleanupWarnings = reactive(new Map<string, string>())

export function useTaskCommentComposer(taskId: string, subId?: string) {
  const data = useDataStore()
  const session = useSessionStore()
  const account = session.account?.accountId ?? ''
  const member = session.userId
  const key = `wao-task-comment:${account}:${member}:${taskId}:${subId ?? ''}`
  const storageWarning = ref(hasPendingCommentDraft(key) ? '评论草稿无法保存到本机，请保持页面打开。' : '')
  if (!commentDrafts.has(key)) {
    try {
      commentDrafts.set(key, localStorage.getItem(key) ?? '')
    } catch {
      commentDrafts.set(key, '')
      storageWarning.value = '无法读取本机评论草稿，请保持页面打开。'
    }
  }
  const draft = computed({
    get: () => commentDrafts.get(key) ?? '',
    set: (value: string) => {
      commentDrafts.set(key, value)
      commentErrors.delete(key)
      if (writeCommentDraft(key, value)) {
        storageWarning.value = ''
        cleanupWarnings.delete(key)
      } else {
        storageWarning.value = '评论草稿无法保存到本机，请保持页面打开。'
      }
    },
  })
  const comments = computed<Comment[]>(() =>
    subId
      ? data.subById(taskId, subId)?.comments ?? []
      : data.taskById(taskId)?.comments ?? [],
  )
  const busy = computed(() => commentRequests.has(key))
  const imageUploading = computed(() => uploadingCommentImages.has(key))
  const awaitingTaskSave = computed(() => submittedDrafts.has(key))
  const hasTaskSaveError = computed(() => commentTaskSaveErrors.has(key))
  const errorMessage = computed(() =>
    data.taskConflicts[taskId]
      ? data.taskDraftErrors[taskId]
        ? '任务已在别处更新，修改仅保存在当前页面，请保持页面打开并查看保存问题。'
        : '任务已在别处更新，请查看保存问题；本机修改仍保留。'
      : commentErrors.get(key) || storageWarning.value || cleanupWarnings.get(key) || '',
  )
  const { compose, mentionPeople, chooseMention, findMention, dismissMention } = useCommentMentions(draft, () => taskId)

  function sourceAvailable() {
    return account === (session.account?.accountId ?? '')
      && member === session.userId
      && !!data.taskById(taskId)
      && (!subId || !!data.subById(taskId, subId))
  }

  function setComments(next: Comment[], activity: string) {
    if (subId) data.updateSub(taskId, subId, { comments: next })
    else data.patchTask(taskId, { comments: next }, activity)
  }

  function clearSentDraft(value: string) {
    // 发起保存后若输入框里已有新内容，不得清空用户新输入的草稿。
    if (commentDrafts.get(key) !== value) return
    commentDrafts.set(key, '')
    if (writeCommentDraft(key, '', value)) cleanupWarnings.delete(key)
    else cleanupWarnings.set(key, '评论已提交，但无法清理本机草稿；刷新前请确认，避免重复发送。')
  }

  async function uploadImage(file: File) {
    if (imageUploading.value || busy.value || awaitingTaskSave.value || !sourceAvailable()) return
    if (!file.type.startsWith('image/') || !file.size || file.size > 10 * 1024 * 1024) {
      commentErrors.set(key, '请选择不超过 10MB 的图片')
      return
    }
    uploadingCommentImages.add(key)
    commentErrors.delete(key)
    try {
      const uploaded = await apiUploadTaskCommentImage(taskId, file)
      if (!sourceAvailable()) return
      if (!/^\/api\/images\/[A-Za-z0-9_-]+\/raw$/.test(uploaded.url)) throw new Error('图片地址无效，请重试上传')
      draft.value += `${draft.value ? '\n' : ''}![图片](${uploaded.url})`
    } catch (cause) {
      if (sourceAvailable()) commentErrors.set(key, cause instanceof Error ? cause.message : '图片上传失败，请重试')
    } finally {
      uploadingCommentImages.delete(key)
    }
  }

  function chooseImage(event: Event) {
    const input = event.target as HTMLInputElement
    const file = input.files?.[0]
    input.value = ''
    if (file) void uploadImage(file)
  }

  function pasteImage(event: ClipboardEvent) {
    const file = Array.from(event.clipboardData?.files ?? []).find(item => item.type.startsWith('image/'))
    if (file) {
      event.preventDefault()
      void uploadImage(file)
    }
  }

  async function send(): Promise<boolean> {
    const original = draft.value
    const text = original.trim()
    if (!text || busy.value || imageUploading.value || awaitingTaskSave.value || !sourceAvailable()) return false
    if (data.movingTask || data.movingSubtasks) {
      commentErrors.set(key, '任务正在移动，请稍后重试。')
      return false
    }
    commentRequests.add(key)
    commentErrors.delete(key)
    try {
      const id = `c${crypto.randomUUID().replace(/-/g, '')}`
      setComments([...comments.value, { id, who: member, time: nowIso(), text }], '添加了评论')
      if (!comments.value.some(comment => comment.id === id)) {
        throw new Error('评论未能添加，请稍后重试。')
      }
      // 已写入受保护草稿的评论改为走任务重试保存，避免重复写入同一条评论。
      if (data.taskDraftErrors[taskId]) {
        submittedDrafts.set(key, original)
        commentTaskSaveErrors.add(key)
        commentErrors.set(key, '评论暂存在当前页面中，请保持页面打开并重试保存。')
      } else {
        clearSentDraft(original)
      }
      await data.flushTask(taskId)
      if (sourceAvailable() && data.taskSaveState(taskId) === 'error') {
        commentTaskSaveErrors.add(key)
        if (!awaitingTaskSave.value) commentErrors.set(key, '评论已保存在任务草稿中，同步失败，请重试保存任务。')
        return false
      } else if (sourceAvailable() && data.taskSaveState(taskId) === 'saved') {
        if (submittedDrafts.has(key)) clearSentDraft(submittedDrafts.get(key)!)
        submittedDrafts.delete(key)
        commentTaskSaveErrors.delete(key)
        commentErrors.delete(key)
      }
      return true
    } catch (error) {
      if (awaitingTaskSave.value || !draft.value) {
        commentTaskSaveErrors.add(key)
        commentErrors.set(key, '评论已加入任务草稿，同步失败，请重试保存任务。')
      } else {
        commentErrors.set(key, error instanceof Error ? error.message : '评论发送失败，请重试。')
      }
      return false
    } finally {
      commentRequests.delete(key)
    }
  }

  function onKey(event: KeyboardEvent) {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
      event.preventDefault()
      if (mentionPeople.value[0]) void chooseMention(mentionPeople.value[0].name)
      else void send()
    }
  }

  async function retryTask() {
    if (busy.value || !sourceAvailable()) return
    commentRequests.add(key)
    try {
      await data.flushTask(taskId)
      if (!sourceAvailable()) return
      if (data.taskSaveState(taskId) === 'error') {
        commentErrors.set(key, '任务仍未保存，请查看保存问题。')
      } else if (data.taskSaveState(taskId) === 'saved') {
        if (submittedDrafts.has(key)) clearSentDraft(submittedDrafts.get(key)!)
        submittedDrafts.delete(key)
        commentTaskSaveErrors.delete(key)
        commentErrors.delete(key)
      }
    } catch {
      commentErrors.set(key, '任务仍未保存，请查看保存问题。')
    } finally {
      commentRequests.delete(key)
    }
  }

  watch(
    () => data.taskSaveState(taskId),
    state => {
      if (state !== 'saved' || !commentTaskSaveErrors.has(key) || !sourceAvailable()) return
      if (submittedDrafts.has(key)) clearSentDraft(submittedDrafts.get(key)!)
      submittedDrafts.delete(key)
      commentTaskSaveErrors.delete(key)
      commentErrors.delete(key)
    },
    { immediate: true },
  )

  return {
    account,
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
  }
}
