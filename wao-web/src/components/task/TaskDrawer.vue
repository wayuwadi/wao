<script setup lang="ts">
import { confirmDialog, confirmDiscard } from '@/composables/confirmAction'
import CommentComposerBox from './CommentComposerBox.vue'
import ChatShareDialog from '@/components/chat/ChatShareDialog.vue'
import type { ShareSource } from '@/utils/chatSnapshot'
import { DOCUMENT_EDITOR_FEATURES } from '@/config/documentEditor'
import { useTaskEditorUpload } from '@/composables/taskEditorUpload'
const uploadEditorFile = useTaskEditorUpload()
import { computed, defineAsyncComponent, nextTick, onBeforeUnmount, onMounted, ref, toRaw, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useCommentMentions } from '@/composables/commentMentions'
import { useUiStore } from '@/stores/ui'
import { useDataStore } from '@/stores/data'
import { useSessionStore } from '@/stores/session'
import { useDeco } from '@/composables/deco'
import { statusMeta, priorityMeta } from '@/utils/domain'
import { fmtDate } from '@/utils/domain'
import { toast } from '@/composables/toast'
// 异步加载：编辑器带着 ProseMirror（gzip 约 110KB），只有真正打开任务详情时才需要，
// 不该压在首屏包里。
const MarkdownEditor = defineAsyncComponent(() => import('@/components/ui/MarkdownEditor.vue'))
import InlineSubtasks from '@/components/task/InlineSubtasks.vue'
import TaskHashLabels from './TaskHashLabels.vue'
import TaskLabelEditor from '@/components/task/TaskLabelEditor.vue'
import TodoSourceMessagePill from '@/components/todo/TodoSourceMessagePill.vue'
import { commentParts } from '@/utils/taskCommentContent'
import TaskDetailLayout from '@/components/task/TaskDetailLayout.vue'
import ContextActionMenu from '@/components/ui/ContextActionMenu.vue'
import SettingsDialogShell from '@/components/ui/SettingsDialogShell.vue'
import WaoButton from '@/components/ui/WaoButton.vue'
import SubtaskProperties from '@/components/task/SubtaskProperties.vue'
import TaskProgressCircle from './TaskProgressCircle.vue'
import { projectStatusLabel, taskProgressStatus } from '@/utils/projectStatusPresentation'
import WorkItemIcon from '@/components/task/WorkItemIcon.vue'
import { AI_RUN_ENABLED, SELECTABLE_TASK_STATUSES } from '@/config/features'
import SaveHint from '@/components/ui/SaveHint.vue'
import { shareMarkdownUrl, shareUrl } from '@/utils/share'
import { copyToClipboard } from '@/utils/clipboard'
import { createAiRuns, fetchTaskAiRuns, pauseAiRun } from '@/api/ai'
import AiRunArchive from '@/components/ai/AiRunArchive.vue'
import AiRunLauncher from '@/components/ai/AiRunLauncher.vue'
import TaskRelationPicker from '@/components/task/TaskRelationPicker.vue'
import { engineLabel } from '@/composables/aiEngines'
import { useNow } from '@/composables/now'
import { absoluteTime, nowIso, relativeTime } from '@/utils/time'
import { formatTimeboxRange } from '@/utils/calendarPlanning'
import { activitySentence } from '@/utils/activity'
import { fileDisplayName } from '@/utils/files'
import { useFavoritesStore } from '@/stores/favorites'
import { nextTaskAiRunPollDelay, taskAiRunFingerprint } from '@/utils/taskAiRunPolling'
import { apiGetTask, apiUploadTaskCommentImage, notifyTaskManually } from '@/api/board'
import CellMenu from '@/components/task/CellMenu.vue'
import { subtaskRows, subtaskState, SUBTASK_STATES } from '@/utils/subtaskTree'
import type { AiEngine, AiRun, Comment, Priority, SubtaskState, TaskStatus, TaskStep } from '@/types'

const ui = useUiStore()
const data = useDataStore()
const session = useSessionStore()
const favorites = useFavoritesStore()
const router = useRouter()
const route = useRoute()
const { decoTask } = useDeco()

/** 复用任务已有的持久化自定义属性，不新增一套会漂移的验收数据模型。 */
const ACCEPTANCE_FIELD_NAMES = ['成功条件', '验收证据', '端到端耗时', '异常与恢复', '通知结果'] as const

const fullChildren = computed(() => {
  const list = data.tasks.filter(t => t.parentTaskId === ui.openTaskId)
  if (list.length < 2 || !list.some(t => typeof t.sortOrder === 'number' && Number.isFinite(t.sortOrder))) return list
  return [...list].sort((a, b) => (a.sortOrder ?? Infinity) - (b.sortOrder ?? Infinity))
})
const parentTask = computed(() => task.value?.parentTaskId ? data.taskById(task.value.parentTaskId) : undefined)
const task = computed(() => (ui.openTaskId ? data.taskById(ui.openTaskId) : undefined))
const tv = computed(() => (task.value ? decoTask(task.value) : null))
const acceptanceFieldsComplete = computed(() => Boolean(task.value)
  && ACCEPTANCE_FIELD_NAMES.every((name) => task.value!.custom.some((item) => item.name === name)))
const isAcceptanceField = (name: string) => (ACCEPTANCE_FIELD_NAMES as readonly string[]).includes(name)

const viewingServerTask = ref(false)
const serverTaskText = ref('')
async function viewServerTask() {
  if (!task.value) return
  try {
    const remote = await apiGetTask(task.value.id)
    serverTaskText.value = `${remote.title}\n状态：${remote.status} · 优先级：${remote.pr}\n执行：${remote.startAt ? `${remote.startAt} — ${remote.endAt}` : remote.start || '未安排'}\n截止：${remote.due || '无截止日期'}\n\n${remote.desc ?? ''}`
    viewingServerTask.value = true
  } catch { toast('服务器版本读取失败，请重试', 'ri-error-warning-line') }
}
async function loadServerTask() {
  if (!task.value || !(await confirmDiscard('放弃本机修改并载入服务器版？请先复制需要保留的本机内容。', '放弃本机修改'))) return
  if (!await data.useServerTask(task.value.id)) toast('读取失败或期间有新输入，本机内容已保留，请重试')
}
watch(() => ui.openTaskId, (id) => {
  viewingServerTask.value = false
  serverTaskText.value = ''
  if (id) void data.ensureDomainsLoaded?.(['files'])
}, { immediate: true })
async function copyLocalTask() {
  if (!task.value) return
  const ok = await copyToClipboard(JSON.stringify(task.value, null, 2))
  toast(ok ? '本机任务内容已复制' : '复制失败，请重试')
}

const menu = ref<'status' | 'pr' | 'owner' | 'participants' | 'prop' | 'share' | null>(null)
const propertyMenuAnchor = ref<HTMLElement | null>(null)
function togglePropertyMenu(kind: 'status' | 'pr' | 'owner', event: MouseEvent) {
  propertyMenuAnchor.value = event.currentTarget as HTMLElement
  menu.value = menu.value === kind ? null : kind
}
const commentText = ref('')
const composerExpanded = ref(false)
function leaveCommentSection(event: FocusEvent) {
  if (event.relatedTarget instanceof Node && !(event.currentTarget as HTMLElement).contains(event.relatedTarget)) {
    composerExpanded.value = false
  }
}
const commentImageUploading = ref(false)
async function uploadCommentImage(file: File) {
  if (commentImageUploading.value || !task.value) return
  const taskId = task.value.id, subId = openSubId.value
  commentImageUploading.value = true
  try {
    if (!file.type.startsWith('image/') || !file.size || file.size > 10 * 1024 * 1024) throw new Error('请选择不超过 10MB 的图片')
    const uploaded = await apiUploadTaskCommentImage(taskId, file)
    if (!uploaded) throw new Error('图片上传失败')
    if (task.value?.id !== taskId || openSubId.value !== subId) {
      toast('图片已上传，请回到原任务评论中添加', 'ri-error-warning-line')
      return
    }
    commentText.value += `${commentText.value ? '\n' : ''}![图片](${uploaded.url})`
  } catch (error) { toast(error instanceof Error ? error.message : '图片上传失败，请重试', 'ri-error-warning-line') }
  finally { commentImageUploading.value = false }
}
function chooseCommentImage(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (file) void uploadCommentImage(file)
}
function pasteCommentImage(event: ClipboardEvent) {
  const file = Array.from(event.clipboardData?.files ?? []).find(item => item.type.startsWith('image/'))
  if (file) { event.preventDefault(); void uploadCommentImage(file) }
}
const { compose, mentionPeople, chooseMention, findMention, dismissMention } = useCommentMentions(commentText, () => task.value?.id || '')
const sendingComment = ref(false)
const aiStarting = ref(false)
const aiLauncherOpen = ref(false)
const relationOpen = ref(false)
const attachmentInput = ref<HTMLInputElement | null>(null)
const attachmentUploading = ref(false)
/** 执行方式选择器当前是为哪条子任务打开的；null 表示整个任务。 */
const aiLauncherSubId = ref<string | null>(null)
const aiRuns = ref<AiRun[]>([])
const requestedRunId = computed(() => typeof route.query.run === 'string' ? route.query.run : '')
const aiRunsLoading = ref(false)
/** 首次打开可显示加载态；后续轮询不得反复推挤评论区。 */
const aiRunsLoaded = ref(false)
const pausingRunId = ref<string | null>(null)
const notifyingTask = ref(false)
let aiRunsTimer: ReturnType<typeof setTimeout> | null = null
let aiRunsUnchangedRounds = 0
let lastAiRunsFingerprint = ''
let aiRunsRequestTaskId: string | null = null
let aiRunsRequestGeneration = 0
let aiRunsPollingStopped = false
/** 当前在弹框里查看的子任务；为 null 时查看主任务。与 ui.openTaskSubId 同步，面包屑与列表都通过 ui.openTask 切换。 */
const openSubId = ref<string | null>(null)

function clearAiRunsTimer() {
  if (aiRunsTimer) clearTimeout(aiRunsTimer)
  aiRunsTimer = null
}

watch(
  () => ui.openTaskId,
  () => {
    menu.value = null
    commentText.value = ''
    dismissMention()
    openSubId.value = null
    aiLauncherOpen.value = false
    aiLauncherSubId.value = null
    relationOpen.value = false
    aiRuns.value = []
    aiRunsLoaded.value = false
    aiRunsUnchangedRounds = 0
    lastAiRunsFingerprint = ''
    clearAiRunsTimer()
  },
)

async function refreshTaskAiRuns() {
  const taskId = ui.openTaskId
  // AI Run 入口下线期间不再轮询运行档案，接口与逻辑保留，开关打开即恢复。
  if (!AI_RUN_ENABLED || !taskId) {
    aiRuns.value = []
    return
  }
  // 同一任务的慢请求尚未结束时不再叠一层；切换任务则允许新任务立即读取，旧响应会被代次丢弃。
  if (aiRunsRequestTaskId === taskId) return
  clearAiRunsTimer()
  const generation = ++aiRunsRequestGeneration
  aiRunsRequestTaskId = taskId
  aiRunsLoading.value = true
  let failed = false
  try {
    const next = await fetchTaskAiRuns(taskId)
    if (ui.openTaskId === taskId && generation === aiRunsRequestGeneration) {
      const fingerprint = taskAiRunFingerprint(next)
      aiRunsUnchangedRounds = fingerprint === lastAiRunsFingerprint
        ? aiRunsUnchangedRounds + 1
        : 0
      lastAiRunsFingerprint = fingerprint
      aiRuns.value = next
      data.applyAiRunStatuses(next)
    }
  } catch {
    failed = true
    aiRunsUnchangedRounds = 0
    // 保留上一帧，网络抖动不应让已展示的 AI 档案消失。
  } finally {
    if (generation === aiRunsRequestGeneration) {
      aiRunsRequestTaskId = null
    }
    if (ui.openTaskId === taskId && generation === aiRunsRequestGeneration) {
      aiRunsLoading.value = false
      // 请求失败同样结束首次加载态；下一轮会重试，但页面布局保持稳定。
      aiRunsLoaded.value = true
      // setTimeout 在本次请求结束后才启动，P95 超过轮询间隔时也不会堆积并发请求。
      if (!aiRunsPollingStopped && !document.hidden) {
        aiRunsTimer = setTimeout(
          () => void refreshTaskAiRuns(),
          nextTaskAiRunPollDelay(aiRuns.value, aiRunsUnchangedRounds, failed),
        )
      }
    }
  }
}

watch(() => ui.openTaskId, (taskId) => {
  void refreshTaskAiRuns()
  if (taskId) void data.ensureDocsLoaded()
}, { immediate: true })

watch(() => [ui.openTaskId, ui.openTaskSubId], () => {
  openSubId.value = ui.openTaskSubId ?? null
}, { flush: 'post', immediate: true })

const activeAiRun = computed(() => aiRuns.value.find((run) => ['queued', 'claimed', 'running'].includes(run.status)))
/** 已经单独派过 AI 工的子任务：行上标一下，分享给 AI 时它们也会被自动摘掉。 */
const dispatchedSubIds = computed(
  () => new Set(aiRuns.value.map((run) => run.subId).filter((id): id is string => !!id)),
)
/** 手机子任务详情里的派工状态与列表行共用同一份运行档案，避免出现两个可重复点击的入口。 */
const openSubDispatched = computed(() => !!openSubId.value && dispatchedSubIds.value.has(openSubId.value))
/** 子任务详情只展示属于当前子任务的真实运行，避免混入整条任务和其它子任务的档案。 */
const openSubAiRuns = computed(() => openSubId.value
  ? aiRuns.value.filter((run) => run.subId === openSubId.value)
  : [])

async function pauseRun(runId: string) {
  if (pausingRunId.value) return
  if (!(await confirmDialog({ title: '停止 AI 任务', description: '停止当前 AI 任务？执行电脑会终止当前进程，已产生的未提交结果可能丢失。', confirmLabel: '确认停止' }))) return
  pausingRunId.value = runId
  try {
    await pauseAiRun(runId)
    toast('已停止 AI 任务，执行电脑正在结束当前进程', 'ri-stop-circle-line')
    await refreshTaskAiRuns()
  } catch (error) {
    toast(error instanceof Error ? error.message : '停止失败，请重试', 'ri-error-warning-line')
  } finally {
    pausingRunId.value = null
  }
}

const stepsDone = computed(() => task.value?.steps.filter((s) => s.done).length ?? 0)
const stepsTotal = computed(() => task.value?.steps.length ?? 0)
const stepPct = computed(() => (stepsTotal.value ? Math.round((stepsDone.value / stepsTotal.value) * 100) : 0))

// 时间文案要随时间推移自己变新，否则抽屉一直开着就永远停在「刚刚」
const now = useNow()
const showTime = (t: string) => relativeTime(t, now.value)

/** 评论跟着当前查看的对象走：看子任务时是子任务自己的评论，否则是主任务的评论。 */
const commentSource = computed<Comment[]>(() => (openSub.value ? openSub.value.comments ?? [] : task.value?.comments ?? []))
const comments = computed(() =>
  commentSource.value.map((c, index) => {
    const m = session.memberById(c.who)
    return {
      comment: c, index, name: m.name, initial: m.initial, color: m.color,
      time: showTime(c.time), fullTime: absoluteTime(c.time), text: c.text,
      // 只有自己的评论能改能删，服务端同样会拦
      mine: c.who === session.currentUser.id,
    }
  }).reverse(),
)
// ---- 评论的修改 / 删除 ----
const editingComment = ref<{ index: number; original: Comment } | null>(null)
const editingText = ref('')

const commentEditors = ref<HTMLTextAreaElement[]>([])
const savingEdit = ref(false)
watch([() => ui.openTaskId, openSubId], () => {
  composerExpanded.value = false
  cancelEditComment()
})

function isEditing(comment: Comment, index: number) {
  const edit = editingComment.value
  return edit?.original.id ? comment.id === edit.original.id : edit?.index === index
}
function canEditComment(comment: Comment) {
  return comment.who === session.currentUser.id && !editingComment.value && !savingEdit.value
}
async function startEditComment(comment: Comment, index: number) {
  if (!canEditComment(comment)) return
  editingComment.value = { index, original: { ...comment } }
  editingText.value = comment.text
  await nextTick()
  commentEditors.value[0]?.focus()
}
function cancelEditComment() {
  editingComment.value = null
  editingText.value = ''
}
/** 子任务评论随任务全文保存；只能改删自己的，与主任务评论同一规则。 */
function writeSubComments(next: Comment[]) {
  const t = task.value
  if (t && openSubId.value) data.updateSub(t.id, openSubId.value, { comments: next })
}
async function saveComment() {
  const t = task.value
  const edit = editingComment.value
  if (!t || !edit || savingEdit.value || !editingText.value.trim()) return
  const { original } = edit
  const index = original.id ? commentSource.value.findIndex(item => item.id === original.id) : edit.index
  const current = commentSource.value[index]
  if (!current || current.who !== session.currentUser.id || current.time !== original.time || current.text !== original.text) {
    toast('评论已变化，请重新选择后编辑', 'ri-error-warning-line')
    return
  }
  if (openSub.value) {
    const text = editingText.value.trim()
    if (text) writeSubComments(commentSource.value.map((item, i) => (i === index ? { ...item, text } : item)))
    cancelEditComment()
    return
  }
  savingEdit.value = true
  try {
    const ok = await data.updateTaskComment(t.id, index, editingText.value)
    if (ok && editingComment.value === edit) cancelEditComment()
    toast(ok ? '评论已更新' : '评论修改失败，请重试', ok ? 'ri-check-line' : 'ri-error-warning-line')
  } finally { savingEdit.value = false }
}
async function removeComment(index: number) {
  const t = task.value
  if (!t) return
  if (!(await confirmDialog({ title: '删除评论', description: '删除这条评论？此操作不可恢复。', confirmLabel: '确认删除' }))) return
  const target = commentSource.value[index]
  if (target && isEditing(target, index)) cancelEditComment()
  if (openSub.value) {
    writeSubComments(commentSource.value.filter((_, i) => i !== index))
    toast('评论已删除', 'ri-delete-bin-line')
    return
  }
  const ok = await data.deleteTaskComment(t.id, index)
  toast(ok ? '评论已删除' : '评论删除失败，请重试', ok ? 'ri-delete-bin-line' : 'ri-error-warning-line')
}

// ---- 删除任务 ----
const deleteTarget = ref<{ taskId: string; subId?: string; title: string } | null>(null)
const deletingCurrent = ref(false)
const deleteCurrentError = ref('')
const subtaskMenu = ref<InstanceType<typeof ContextActionMenu> | null>(null)
watch([() => ui.openTaskId, openSubId], () => {
  subtaskMenu.value?.close()
  if (!deletingCurrent.value) deleteTarget.value = null
})
function openSubtaskMenu(event: MouseEvent | KeyboardEvent, subId: string) {
  const taskId = task.value?.id
  const sub = taskId && data.subById(taskId, subId)
  if (!taskId || !sub) return
  void subtaskMenu.value?.openAt(event, sub.text, [{
    id: 'delete', label: '删除子任务', icon: 'ri-delete-bin-line', danger: true,
    disabled: data.movingSubtasks || deletingCurrent.value,
    run: () => {
      const current = data.subById(taskId, subId)
      if (!current) return
      deleteCurrentError.value = ''
      deleteTarget.value = { taskId, subId, title: current.text }
    },
  }])
}
function requestDeleteCurrent() {
  if (!task.value) return
  deleteCurrentError.value = ''
  deleteTarget.value = { taskId: task.value.id, ...(openSubId.value ? { subId: openSubId.value } : {}), title: openSub.value?.text ?? task.value.title }
}
async function confirmDeleteCurrent() {
  const target = deleteTarget.value
  if (!target || deletingCurrent.value) return
  deletingCurrent.value = true; deleteCurrentError.value = ''
  try {
    if (target.subId) {
      if (data.movingSubtasks) throw new Error('正在移动子任务，请稍后重试。')
      if (data.subById(target.taskId, target.subId)) data.removeSub(target.taskId, target.subId)
      await data.flushTask(target.taskId)
      if (data.apiLive && data.taskSaveState(target.taskId) !== 'saved') throw new Error('子任务删除尚未保存，请重试；本机修改已保留。')
      if (ui.openTaskId === target.taskId && ui.openTaskSubId === target.subId) backToTask()
    } else {
      if (!(await data.deleteTask(target.taskId))) throw new Error('任务删除失败，请重试。')
      if (ui.openTaskId === target.taskId) ui.closeTask()
    }
    deleteTarget.value = null
    toast(`已删除${target.subId ? '子任务' : '任务'}「${target.title}」`, 'ri-delete-bin-line')
  } catch (error) { deleteCurrentError.value = error instanceof Error ? error.message : '删除失败，请重试。' }
  finally { deletingCurrent.value = false }
}
/**
 * 活动时间线：时间转成相对描述，主语按「看的人是谁」现算。
 *
 * <p>正文里不再写死「你」——娃哥打开娃弟建的任务时，那条记录说的是娃弟干的事。
 */
const activities = computed(() =>
  (task.value?.activity ?? []).map((a) => ({
    ...a,
    text: activitySentence(a, session.currentUser.id, (id) => session.memberById(id).name),
    time: showTime(a.time),
    fullTime: absoluteTime(a.time),
  })),
)
const parts = computed(() =>
  (task.value?.parts ?? []).map((id) => {
    const m = session.memberById(id)
    return { initial: m.initial, color: m.color, name: m.name }
  }),
)
const linkTasks = computed(() =>
  (task.value?.linkTasks ?? []).map((l) => {
    const lt = data.taskById(l.id)
    const st = statusMeta(lt?.status ?? '待办')
    return { id: l.id, title: lt?.title ?? '', rel: l.rel, status: lt?.status ?? '', stBg: st.bg, stColor: st.color }
  }),
)
/** 关联文档跟着当前查看的对象走：子任务有自己的关联文档。 */
const currentDocIds = computed(() => (openSub.value ? openSub.value.docs ?? [] : task.value?.docs ?? []))
const linkedDocs = computed(() =>
  currentDocIds.value.flatMap((id) => {
    const document = data.docById(id)
    return document && !data.isDocArchived(id) ? [{ id, title: document.title }] : []
  }),
)
const manualHostedPages = computed(() => data.hostedPages.filter((page) =>
  (page.sourceType ?? (page.id.startsWith('run-report-') ? 'AI_RUN_REPORT' : 'MANUAL_UPLOAD')) === 'MANUAL_UPLOAD'))
const linkedHostedPages = computed(() => (task.value?.hostedPages ?? []).map((id) => {
  const page = data.hostedPages.find((item) => item.id === id)
  return { id, title: page?.title ?? 'HTML 已删除或暂不可见', url: page?.url ?? null }
}))
const relationDocs = computed(() => {
  if (!relationOpen.value) return []
  const kbNameById = new Map<string, string>()
  const kbNameByDocId = new Map<string, string>()
  for (const kb of toRaw(data.kbs)) {
    const rawKb = toRaw(kb)
    kbNameById.set(rawKb.id, rawKb.name)
    for (const folder of toRaw(rawKb.folders)) {
      for (const id of toRaw(toRaw(folder).docs)) {
        kbNameByDocId.set(id, rawKb.name)
      }
    }
  }
  return Object.values(toRaw(data.docs))
    .map(doc => toRaw(doc))
    .filter((doc) => !data.isDocArchived(doc.id))
    .map((doc) => ({
      id: doc.id,
      title: doc.title,
      kbName: (doc.kbId ? kbNameById.get(doc.kbId) : undefined) ?? kbNameByDocId.get(doc.id) ?? '知识文档',
      createdAt: doc.created,
    }))
})
const relationTasks = computed(() => {
  if (!relationOpen.value) return []
  const currentId = task.value?.id
  return toRaw(data.tasks)
    .map(item => toRaw(item))
    .filter((item) => item.id !== currentId && item.status !== '已完成')
    .map((item) => ({
      id: item.id,
      title: item.title,
      projectName: data.projectById(item.project)?.name ?? (item.project ? '未知清单' : '收集箱'),
      createdAt: item.createdAt,
    }))
})
// 没有稳定 id 的历史展示附件并不存在可下载正文，不能把它伪装成可关联文件。
const relationFiles = computed(() => {
  if (!relationOpen.value) return []
  return toRaw(data.files)
    .map(file => toRaw(file))
    .filter((file) => typeof file.id === 'string' && file.id.length > 0)
    .map((file) => ({
      id: file.id!, name: fileDisplayName(file), size: file.size, icon: file.icon, createdAt: file.createdAt,
    }))
})
const selectedFileIds = computed(() => (task.value?.files ?? [])
  .map((file) => file.id)
  .filter((id): id is string => !!id))
const taskFileDisplayName = (file: { id?: string | null; name: string }) => {
  const current = file.id ? data.files.find((item) => item.id === file.id) : undefined
  return current ? fileDisplayName(current) : file.name
}
async function openRelationPicker() {
  relationOpen.value = true
  await data.refreshHostedPages()
}
const saveState = computed(() => (task.value ? data.taskSaveState(task.value.id) : 'idle'))
/** 上一次写透成功的时刻，给「自动保存成功 14:32」用。 */
const savedAt = computed(() => (task.value ? data.taskSavedAt(task.value.id) : null))

const PR_OPTS: { key: Priority; sub: string }[] = [
  { key: 'P0', sub: '当天必须处理' },
  { key: 'P1', sub: '影响里程碑' },
  { key: 'P2', sub: '常规' },
  { key: 'P3', sub: '有空再说' },
]
const PROP_TYPES = ['文本', '数字', '单选', '链接']

function close() {
  clearSearchHighlight()
  const id = task.value?.id
  if (id && (saveState.value === 'saving' || saveState.value === 'error') && !data.taskConflicts[id]) {
    void data.flushTask(id)
    if (data.taskDraftErrors[id]) {
      toast('后台继续保存，完成前请勿退出应用', 'ri-error-warning-line')
    } else if (saveState.value === 'error') {
      toast('任务尚未保存到服务器，后台将继续重试', 'ri-error-warning-line')
    }
  }
  ui.closeTask()
}
/**
 * 弹框里的浏览足迹：从表格点开时为空；在弹框里点开下一级（子任务、子任务的子任务、关联任务）才入栈。
 * Esc 按足迹往回退一层——从表格直接点开的深层子任务按 Esc 回到表格；从子任务里再点开的下级，
 * 按 Esc 回到上一个子任务。点面包屑回到足迹里已有的一层时，视为后退，截掉之后的足迹。
 */
const visitTrail: { taskId: string; subId: string | null }[] = []
let steppingBack = false
watch(() => [ui.openTaskId, ui.openTaskSubId] as const, ([taskId, subId], [prevTaskId, prevSubId]) => {
  if (!taskId) {
    visitTrail.length = 0
    return
  }
  if (steppingBack) {
    steppingBack = false
    return
  }
  const at = visitTrail.findIndex((item) => item.taskId === taskId && item.subId === (subId ?? null))
  if (at >= 0) visitTrail.splice(at)
  else if (prevTaskId) visitTrail.push({ taskId: prevTaskId, subId: prevSubId ?? null })
})
/** Esc：先关弹出的菜单，再按足迹退回上一层，没有上一层才关闭弹框回到表格。 */
function onKey(e: KeyboardEvent) {
  if (e.key !== 'Escape' || !task.value || e.defaultPrevented || ui.chatOpen) return
  if (relationOpen.value) relationOpen.value = false
  else if (menu.value) menu.value = null
  else if (subStateOpen.value) subStateOpen.value = false
  else {
    const previous = visitTrail.pop()
    if (!previous) return close()
    if (previous.taskId !== ui.openTaskId || previous.subId !== (ui.openTaskSubId ?? null)) steppingBack = true
    if (previous.taskId !== ui.openTaskId) data.flushTask(ui.openTaskId!)
    ui.openTask(previous.taskId, previous.subId ?? undefined)
  }
}
function syncTaskAiRunsImmediately() {
  if (document.hidden || !ui.openTaskId) return
  aiRunsUnchangedRounds = 0
  clearAiRunsTimer()
  void refreshTaskAiRuns()
}
function onTaskAiRunsVisibilityChange() {
  if (document.hidden) clearAiRunsTimer()
  else syncTaskAiRunsImmediately()
}
onMounted(() => {
  aiRunsPollingStopped = false
  window.addEventListener('keydown', onKey)
  window.addEventListener('focus', syncTaskAiRunsImmediately)
  document.addEventListener('visibilitychange', onTaskAiRunsVisibilityChange)
})
onBeforeUnmount(() => {
  aiRunsPollingStopped = true
  aiRunsRequestGeneration += 1
  aiRunsRequestTaskId = null
  window.removeEventListener('keydown', onKey)
  window.removeEventListener('focus', syncTaskAiRunsImmediately)
  document.removeEventListener('visibilitychange', onTaskAiRunsVisibilityChange)
  clearAiRunsTimer()
  clearSearchHighlight()
})
function editTitle(e: Event) {
  if (task.value) data.patchTask(task.value.id, { title: (e.target as HTMLTextAreaElement).value })
  growTaskTitle()
}
const labelEditor = ref<InstanceType<typeof TaskLabelEditor>>()
const taskTitleArea = ref<HTMLTextAreaElement | null>(null)
function growTaskTitle() {
  const el = taskTitleArea.value
  if (!el) return
  el.style.height = 'auto'
  el.style.height = el.scrollHeight + 'px'
}
watch([() => ui.openTaskId, () => task.value?.title], () => nextTick(growTaskTitle), { immediate: true })
/** 任务描述（Markdown）。写回走 patchTask，编辑器只管文本。 */
const desc = computed({
  get: () => task.value?.desc ?? '',
  set: (v: string) => {
    if (task.value) data.patchTask(task.value.id, { desc: v })
  },
})

/**
 * 编辑器里粘贴 / 插入图片：存进图床，再把地址回传给编辑器内联到光标处。
 *
 * <p>图片不再进 `task.images` 附件区——它属于描述正文的一部分，位置由用户
 * 敲下 Ctrl+V 的地方决定。
 */
async function uploadInline(file: File, done: (url: string | null, name: string) => void, source: string) {
  if (file.size > data.MAX_IMAGE_BYTES) {
    toast('图片超过 10MB，已跳过', 'ri-error-warning-line')
    done(null, '')
    return
  }
  const ref = await data.uploadImage(file, source)
  if (!ref) toast('图片上传失败，请重试', 'ri-error-warning-line')
  done(ref?.url ?? null, ref?.name ?? file.name)
}
const onTaskImage = (file: File, done: (url: string | null, name: string) => void) =>
  uploadInline(file, done, `任务 · ${task.value?.title ?? ''}`)
const onContinueImage = (file: File, done: (url: string | null, name: string) => void) =>
  uploadInline(file, done, `AI 继续优化 · ${task.value?.title ?? ''}`)

function removeImage(idx: number) {
  const t = task.value
  if (!t?.images) return
  data.patchTask(t.id, { images: t.images.filter((_, i) => i !== idx) })
}
function viewImage(url: string) {
  window.open(url, '_blank')
}
function toggleStep(idx: number, kind: 'steps' | 'subs') {
  if (task.value) data.toggleStep(task.value.id, idx, kind)
}
// ---- 子任务详情：与主任务同一版式，在弹框主区展示 ----

/** 回到主任务视图。走 ui.openTask 而不是只改本地状态，再次点开同一子任务时才会响应。 */
function backToTask() {
  if (task.value) ui.openTask(task.value.id)
}
const openSub = computed(() =>
  task.value && openSubId.value ? data.subById(task.value.id, openSubId.value) : undefined,
)

/** 面包屑：主任务 → 各级父子任务 → 当前子任务，按 parentId 向上追溯。 */
const subChain = computed(() => {
  const t = task.value
  if (!t || !openSubId.value) return []
  const byId = new Map<string, TaskStep>(t.subs.map((sub, idx) => [data.subKey(t.id, sub, idx), sub]))
  const chain: { id: string; number?: number; text: string }[] = []
  const seen = new Set<string>()
  let id: string | null | undefined = openSubId.value
  while (id && byId.has(id) && !seen.has(id)) {
    seen.add(id)
    const sub: TaskStep = byId.get(id)!
    chain.unshift({ id, number: sub.number, text: sub.text })
    id = sub.parentId
  }
  return chain
})
/**
 * 子任务标题用自动撑高的 textarea：标题写长了要能整段看到，
 * 原来的单行 input 会把后半截截掉。
 */
const subTitleArea = ref<HTMLTextAreaElement | null>(null)
function growSubTitle() {
  const el = subTitleArea.value
  if (!el) return
  el.style.height = 'auto'
  el.style.height = el.scrollHeight + 'px'
}
function editSubTitle(e: Event) {
  const t = task.value
  const v = (e.target as HTMLTextAreaElement).value
  if (t && openSubId.value) data.updateSub(t.id, openSubId.value, { text: v })
  growSubTitle()
}
// 换一个子任务 / 标题被别处改动时，重新按内容量一次高度
watch([openSubId, () => openSub.value?.text], () => nextTick(growSubTitle))
/** 子任务描述（Markdown）。 */
const subDesc = computed({
  get: () => openSub.value?.desc ?? '',
  set: (v: string) => {
    const t = task.value
    if (t && openSubId.value) data.updateSub(t.id, openSubId.value, { desc: v })
  },
})
/** 绑定当前任务/子任务 ID 的写回闭包，切换任务卸载旧编辑器时把去抖内容刷回原对象。 */
const updateCurrentDesc = computed(() => {
  const targetTaskId = task.value?.id
  const targetSubId = openSubId.value
  return (v: string) => {
    if (!targetTaskId) return
    if (targetSubId) data.updateSub(targetTaskId, targetSubId, { desc: v })
    else data.patchTask(targetTaskId, { desc: v })
  }
})
/** 分区布局仅保存浏览位置，业务输入继续走原有任务草稿。 */
const detailLayout = ref<InstanceType<typeof TaskDetailLayout>>()
const detailContextKey = computed(() => `${task.value?.id ?? ''}/${openSubId.value ?? ''}`)
const descFieldEl = ref<HTMLElement | null>(null)
const subtasksBlockEl = ref<HTMLElement | null>(null)
const commentList = ref<HTMLElement>()
const SEARCH_HIGHLIGHT_MS = 1800
type SearchHighlightTarget = 'description' | 'subtasks' | 'comments' | null
const searchHighlightTarget = ref<SearchHighlightTarget>(null)
const searchHighlightCommentKey = ref<string | null>(null)
let searchHighlightTimer: ReturnType<typeof setTimeout> | null = null
let searchHighlightGeneration = 0

function clearSearchHighlight() {
  searchHighlightGeneration += 1
  if (searchHighlightTimer) {
    clearTimeout(searchHighlightTimer)
    searchHighlightTimer = null
  }
  searchHighlightTarget.value = null
  searchHighlightCommentKey.value = null
}

function commentDomKey(comment: Comment, index: number): string {
  return comment.id ? `id:${comment.id}` : `idx:${index}`
}

function findSearchHighlightTarget(query: string): { target: SearchHighlightTarget; commentKey: string | null } {
  const kw = query.trim().toLowerCase()
  if (!kw || !task.value) return { target: null, commentKey: null }

  if (detailDescription.value.toLowerCase().includes(kw)) {
    return { target: 'description', commentKey: null }
  }

  const matchedSubtask = detailSubtasks.value.some(
    (row) => row.sub.text.toLowerCase().includes(kw) || (row.sub.desc ?? '').toLowerCase().includes(kw),
  ) || (!openSub.value && fullChildren.value.some(
    (child) => child.title.toLowerCase().includes(kw) || (child.desc ?? '').toLowerCase().includes(kw),
  ))
  if (matchedSubtask) {
    return { target: 'subtasks', commentKey: null }
  }

  const matchedComment = comments.value.find((cm) => cm.text.toLowerCase().includes(kw))
  if (matchedComment) {
    return { target: 'comments', commentKey: commentDomKey(matchedComment.comment, matchedComment.index) }
  }

  return { target: null, commentKey: null }
}

watch(
  [() => ui.openTaskId, openSubId, () => ui.openTaskHighlightVersion, () => ui.openTaskHighlightQuery, detailLayout],
  async ([taskId, _subId, _version, query, layout]) => {
    clearSearchHighlight()
    const trimmed = query.trim()
    if (!taskId || !trimmed || !layout || !task.value) return
    const { target, commentKey } = findSearchHighlightTarget(trimmed)
    if (!target) return

    const generation = ++searchHighlightGeneration
    await layout.selectSection('overview')
    await nextTick()
    if (generation !== searchHighlightGeneration || ui.openTaskId !== taskId) return

    searchHighlightTarget.value = target
    searchHighlightCommentKey.value = commentKey
    await nextTick()
    if (generation !== searchHighlightGeneration || ui.openTaskId !== taskId) return

    let element: HTMLElement | null = null
    if (target === 'description') {
      element = descFieldEl.value
    } else if (target === 'subtasks') {
      element = subtasksBlockEl.value
    } else if (target === 'comments' && commentKey && commentList.value) {
      element = Array.from(commentList.value.querySelectorAll<HTMLElement>('[data-comment-key]'))
        .find((item) => item.dataset.commentKey === commentKey) ?? null
    }
    element?.scrollIntoView?.({ block: 'center' })

    searchHighlightTimer = setTimeout(() => {
      searchHighlightTimer = null
      searchHighlightTarget.value = null
      searchHighlightCommentKey.value = null
    }, SEARCH_HIGHLIGHT_MS)
  },
  { flush: 'post', immediate: true },
)
const requestedCommentId = computed(() =>
  route.query.task === task.value?.id && (route.query.sub ?? null) === openSubId.value
    && typeof route.query.comment === 'string' ? route.query.comment : '',
)
const linkedComment = computed(() => commentSource.value.find(comment => comment.id === requestedCommentId.value))
watch([linkedComment, commentList, detailLayout], async ([comment, list, layout]) => {
  if (!comment || !list || !layout) return
  await layout.selectSection('overview')
  if (linkedComment.value !== comment) return
  const element = Array.from(list.querySelectorAll<HTMLElement>('[data-comment-id]'))
    .find(item => item.dataset.commentId === comment.id)
  element?.scrollIntoView({ block: 'nearest' })
  element?.focus({ preventScroll: true })
}, { flush: 'post' })
const detailIsNote=computed(()=>(openSub.value?.workItemType ?? task.value?.workItemType)==='note')
const detailDescription = computed(() => openSub.value ? subDesc.value : desc.value)
const detailImages = computed(() => (openSub.value ? openSub.value.images : task.value?.images) ?? [])
const detailSubtasks = computed(() => {
  if (!task.value) return []
  const rows = subtaskRows(task.value.id, task.value.subs)
  if (!openSubId.value) return rows
  const index = rows.findIndex(row => row.key === openSubId.value)
  if (index < 0) return []
  const parent = rows[index]!
  const children = []
  for (let i = index + 1; i < rows.length && rows[i]!.depth > parent.depth; i++) children.push(rows[i]!)
  return children
})
const detailSubtaskCount = computed(() => detailSubtasks.value.length + (openSub.value ? 0 : fullChildren.value.length))
const subStateOpen = ref(false)
const subStateAnchor = ref<HTMLElement | null>(null)
function setSubState(state: SubtaskState) {
  const t = task.value
  if (t && openSubId.value) data.setSubState(t.id, openSubId.value, state)
  subStateOpen.value = false
}
const subCreator = computed(() => (openSub.value?.createdBy ? session.memberById(openSub.value.createdBy) : null))
const onSubImage = (file: File, done: (url: string | null, name: string) => void) =>
  uploadInline(file, done, `子任务 · ${openSub.value?.text ?? ''}`)

function removeSubImage(idx: number) {
  const t = task.value
  if (t && openSubId.value) data.removeSubImage(t.id, openSubId.value, idx)
}

// ---- 分享链接 ----

/** 分享时是否过滤掉已完成的子任务（只对主任务链接有意义）。 */
const chatSource = ref<ShareSource>()
watch([() => ui.openTaskId, openSubId], () => { chatSource.value = undefined })
const shareOpenOnly = ref(false)
function openChatShare() {
  if (!task.value) return
  chatSource.value = { kind: 'task', id: task.value.id, subId: openSubId.value ?? undefined, openOnly: shareOpenOnly.value }
  menu.value = null
}
const shareDoneCount = computed(() => (task.value?.subs ?? []).filter((s) => s.done).length)

/** 复制当前上下文（任务或已展开的子任务）的分享链接。 */
async function copyShare(kind: 'page' | 'md') {
  const t = task.value
  if (!t) return
  const sub = openSubId.value
  const only = !sub && shareOpenOnly.value
  const url = kind === 'md' ? shareMarkdownUrl(t.id, sub, only) : shareUrl(t.id, sub, only)
  const what = sub ? '子任务' : '任务'
  const suffix = sub ? '（只含该子任务）' : only ? '（只含未完成的子任务）' : '（含全部子任务）'
  menu.value = null
  toast(
    (await copyToClipboard(url))
      ? `${what}${kind === 'md' ? ' Markdown 地址' : '链接'}已复制${suffix}`
      : '复制失败，请检查浏览器剪贴板权限',
    'ri-links-line',
  )
}

/** 复制任务的稳定标识，方便用户在对话里准确告诉 AI 要处理哪一条任务。 */
async function copyJobId() {
  const id = task.value?.id
  if (!id) return
  const copied = await copyToClipboard(id)
  toast(
    copied ? `JOBID ${id} 已复制` : `复制失败，请手动复制 JOBID：${id}`,
    copied ? 'ri-file-copy-line' : 'ri-error-warning-line',
  )
}

async function notifyTask() {
  const id = task.value?.id
  if (!id || notifyingTask.value) return
  notifyingTask.value = true
  try {
    const sent = await notifyTaskManually(id)
    toast(sent ? '任务已通知到 WAO' : '通知未发送，请检查通知策略和项目静音',
      sent ? 'ri-notification-3-line' : 'ri-error-warning-line')
  } catch (error) {
    toast(error instanceof Error ? error.message : '人工通知失败，请重试', 'ri-error-warning-line')
  } finally {
    notifyingTask.value = false
  }
}
async function runWithAi(engine: AiEngine, runnerId: string | null, accountId: string | null,
  model: string | null, reasoningEffort: string | null, planMode: boolean, goalMode: boolean) {
  const t = task.value
  if (!t || aiStarting.value) return
  // 子任务派工是独立的一条运行，任务整体正在跑也不该拦着
  const subId = aiLauncherSubId.value
  if (!subId && t.status === 'AI 进行中') return
  aiStarting.value = true
  try {
    const created = await createAiRuns([t.id], {
      subId, engine, runnerId, accountId, model: model || null, reasoningEffort: reasoningEffort || null,
      planMode, goalMode,
    })
    if (created.length) {
      // 接口响应本身就是已落库的真实运行，先显示它，再由轮询补齐后续状态。
      // 这样刚派工后不必等待第二次网络请求，慢网或短暂抖动下也不会出现“已派工但没有记录”。
      aiRuns.value = [...created, ...aiRuns.value.filter((run) => !created.some((item) => item.id === run.id))]
      const what = subId ? `子任务「${created[0]!.subTitle ?? ''}」` : '任务'
      data.patchTask(t.id, { status: 'AI 进行中' }, `已把${what}交给 ${engineLabel(engine)}`)
      toast(`已把${what}交给 ${engineLabel(engine)}，可在首页 AI 控制台查看运行状态`, 'ri-robot-2-line')
      aiLauncherOpen.value = false
      aiLauncherSubId.value = null
      void refreshTaskAiRuns()
    } else {
      toast(subId ? '这条子任务已经在 AI Run 队列中' : '这个任务已经在 AI Run 队列中', 'ri-information-line')
    }
  } catch (error) {
    toast(error instanceof Error ? error.message : 'AI Run 启动失败', 'ri-error-warning-line')
  } finally {
    aiStarting.value = false
  }
}

/** 给某条子任务单独派工：打开同一个执行方式选择器，只是这次带上 subId。 */
function runSubWithAi(key: string) {
  aiLauncherSubId.value = key
  aiLauncherOpen.value = true
}

function runOpenSubWithAi() {
  if (openSubId.value) runSubWithAi(openSubId.value)
}

/** 选择器上要写清楚这次到底跑什么，否则从子任务点开会以为要跑整个任务。 */
const aiLauncherScope = computed(() => {
  const key = aiLauncherSubId.value
  if (!key) return '整个任务'
  const sub = task.value ? data.subById(task.value.id, key) : undefined
  return `子任务「${sub?.text ?? ''}」（带主任务与已完成子任务历史）`
})
async function sendComment() {
  if (sendingComment.value || commentImageUploading.value) return
  const t = task.value
  const v = commentText.value.trim()
  if (!t || !v) return
  if (openSub.value) {
    writeSubComments([...commentSource.value, { id: `c${crypto.randomUUID().replace(/-/g, '')}`, who: session.currentUser.id, time: nowIso(), text: v }])
    commentText.value = ''
    return
  }
  sendingComment.value = true
  try {
    if (await data.addTaskComment(t.id, v)) commentText.value = ''
    else toast('评论发送失败，请重试', 'ri-error-warning-line')
  } finally {
    sendingComment.value = false
  }
}
function commentKey(e: KeyboardEvent) {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
    e.preventDefault()
    if (mentionPeople.value[0]) void chooseMention(mentionPeople.value[0].name)
    else void sendComment()
  }
}
function setStatus(s: TaskStatus) {
  const t = task.value
  if (!t) return
  if (taskProgressStatus(t.status) !== s) data.patchTask(t.id, { status: s }, `将状态改为「${projectStatusLabel(s)}」`)
  menu.value = null
}
function setPriority(p: Priority) {
  const t = task.value
  if (!t) return
  data.patchTask(t.id, { pr: p }, `将优先级改为 ${p}`)
  menu.value = null
}
function setOwner(id: string) {
  const t = task.value
  if (!t) return
  const m = session.memberById(id)
  data.patchTask(t.id, { owner: id }, `将负责人改为 ${m.name}`)
  menu.value = null
}

function toggleParticipant(id: string) {
  const t = task.value
  if (!t) return
  const currentParts = t.parts ?? []
  const selected = currentParts.includes(id)
  const memberName = session.memberById(id).name
  data.patchTask(t.id, {
    parts: selected ? currentParts.filter((memberId) => memberId !== id) : [...currentParts, id],
  }, `${selected ? '移除了' : '添加了'}参与人「${memberName}」`)
}

/**
 * 改开始 / 截止日期。
 *
 * <p>这两个字段以前只是属性栏里的一行只读文字：截止日期只能在新建弹窗里从「今天 / 明天 /
 * 周日 / 下周一」里挑一次，之后就再也改不动，排期一变只能重建任务。改成日期输入框后，
 * 清空（选空值）也是合法操作，表示这条暂时不排期。
 */
const dueHint = computed(() => {
  // 日期框只显示绝对日期，紧迫感（逾期 / 今天 / 明天）由这行小字补上，不改也不遮输入框
  const t = task.value
  if (!t?.due || !tv.value) return ''
  return tv.value.dueStr === fmtDate(t.due) ? '' : tv.value.dueStr
})
function setDate(field: 'start' | 'due', event: Event) {
  const t = task.value
  if (!t) return
  const value = (event.target as HTMLInputElement).value
  const label = field === 'start' ? '开始日期' : '截止日期'
  if ((t[field] ?? '') === value) return
  const activity = value ? `将${label}改为 ${fmtDate(value)}` : `清空了${label}`
  data.patchTask(t.id, field === 'start' ? { start: value, startAt: null, endAt: null } : { due: value }, activity)
}
function setDateTime(field: 'startAt' | 'endAt', event: Event) {
  const t = task.value
  if (!t) return
  const value = (event.target as HTMLInputElement).value
  if (!value) {
    data.patchTask(t.id, { startAt: null, endAt: null }, '清空了任务时间段')
    return
  }
  if (field === 'endAt' && !t.startAt) {
    toast('请先填写时间段开始时间', 'ri-error-warning-line')
    ;(event.target as HTMLInputElement).value = ''
    return
  }
  const other = field === 'startAt' ? t.endAt : t.startAt
  if (value && other && (field === 'startAt' ? value >= other : value <= other)) {
    toast('结束时间必须晚于开始时间', 'ri-error-warning-line')
    ;(event.target as HTMLInputElement).value = t[field] ?? ''
    return
  }
  const label = field === 'startAt' ? '时间段开始' : '时间段结束'
  const automaticEnd = field === 'startAt' && !t.endAt ? addHour(value) : t.endAt
  data.patchTask(t.id, {
    [field]: value || null,
    ...(field === 'startAt' ? { endAt: automaticEnd } : {}),
    ...(field === 'startAt' && value ? { start: value.slice(0, 10) } : {}),
  }, value ? `将${label}改为 ${value.replace('T', ' ')}` : `清空了${label}`)
}
function addHour(value: string) {
  const date = new Date(value)
  date.setHours(date.getHours() + 1)
  const p = (number: number) => String(number).padStart(2, '0')
  return `${date.getFullYear()}-${p(date.getMonth() + 1)}-${p(date.getDate())}T${p(date.getHours())}:${p(date.getMinutes())}`
}
function addCustom(type: string) {
  const t = task.value
  if (!t) return
  data.patchTask(t.id, { custom: [...t.custom, { name: `未命名属性（${type}）`, value: '—' }] }, '添加了自定义属性')
  menu.value = null
}
function addAcceptanceFields() {
  const t = task.value
  if (!t) return
  const existing = new Set(t.custom.map((item) => item.name))
  const missing = ACCEPTANCE_FIELD_NAMES.filter((name) => !existing.has(name))
  if (!missing.length) return
  data.patchTask(t.id, {
    custom: [...t.custom, ...missing.map((name) => ({ name, value: '' }))],
  }, '补齐了任务验收记录字段')
  toast(`已补齐 ${missing.length} 个验收字段，请按真实结果填写`, 'ri-clipboard-line')
}
function updateCustom(index: number, field: 'name' | 'value', event: Event) {
  const t = task.value
  if (!t) return
  const value = (event.target as HTMLInputElement).value.trim()
  const current = t.custom[index]
  if (!current || (field === 'name' && !value) || value === current[field]) return
  const custom = t.custom.map((item, i) => i === index ? { ...item, [field]: value } : item)
  data.patchTask(t.id, { custom }, '修改了自定义属性')
}
async function removeCustom(index: number) {
  const t = task.value
  const item = t?.custom[index]
  if (!t || !item) return
  if (!(await confirmDialog({ title: '删除自定义属性', description: `删除自定义属性「${item.name}」？`, confirmLabel: '确认删除' }))) return
  data.patchTask(t.id, { custom: t.custom.filter((_, i) => i !== index) }, '删除了自定义属性')
}
function gotoProject() {
  const pid = task.value?.project
  close()
  if (pid) router.push(`/projects/${pid}`)
  else router.push({ path:'/todo', query:{scope:'inbox'} })
}
function resolveLinkedDocFindQuery(docId: string): string {
  const activeQuery = ui.openTaskHighlightQuery.trim()
  const subTitle = openSub.value?.text?.trim() ?? ''
  const taskTitle = task.value?.title?.trim() ?? ''
  const primaryCandidates = [activeQuery, subTitle, taskTitle].filter(Boolean)
  if (!primaryCandidates.length) return ''

  const doc = data.docById(docId)
  const docText = doc && doc.bodyLoaded !== false ? data.docOf(docId).text : ''
  if (docText) {
    const lowerText = docText.toLowerCase()
    for (const candidate of primaryCandidates) {
      if (lowerText.includes(candidate.toLowerCase())) return candidate
    }
    for (const candidate of primaryCandidates) {
      const tokens = candidate
        .split(/[\s:：·—\-/、，,。()（）【】[\]「」『』]+/)
        .map((part) => part.trim())
        .filter((part) => part.length >= 2)
      for (const token of tokens) {
        if (lowerText.includes(token.toLowerCase())) return token
      }
    }
  }

  return primaryCandidates[0]!.slice(0, 60)
}
function openDoc(id: string) {
  const k = data.kbs.find((kk) => kk.folders.some((f) => f.docs.includes(id)))
  const find = resolveLinkedDocFindQuery(id)
  close()
  if (k) {
    router.push({
      path: `/kb/${k.id}`,
      query: find
        ? { doc: id, find, findRequest: String(Date.now()) }
        : { doc: id },
    })
  } else {
    router.push('/knowledge')
  }
}
function openLinkTask(id: string) {
  ui.openTask(id)
}
const taskTimeboxRange = computed(() => task.value ? formatTimeboxRange(task.value) : '')
function openTimeboxInCalendar() {
  const t = task.value
  if (!t?.startAt) return
  close()
  void router.push({ path: '/calendar', query: { date: t.startAt.slice(0, 10), focusTask: t.id } })
}
function openLinkedFile(id: string | null | undefined) {
  if (!id) return
  close()
  router.push(`/f/${encodeURIComponent(id)}`)
}
function openHostedPage(url: string | null) {
  if (!url) return
  window.open(url, '_blank', 'noopener,noreferrer')
}
function removeAttachedFile(index: number) {
  const t = task.value
  const file = t?.files[index]
  if (!t || !file) return
  data.patchTask(t.id, { files: t.files.filter((_, itemIndex) => itemIndex !== index) },
    `取消关联了文件「${taskFileDisplayName(file)}」`)
}
function toggleRelation(type: 'doc' | 'task' | 'file' | 'page', id: string) {
  const t = task.value
  if (!t) return
  if (type === 'doc' && openSub.value && openSubId.value) {
    const docs = openSub.value.docs ?? []
    const selected = docs.includes(id)
    data.updateSub(t.id, openSubId.value, { docs: selected ? docs.filter((item) => item !== id) : [...docs, id] })
    return
  }
  if (type === 'doc') {
    const selected = t.docs.includes(id)
    const title = data.docById(id)?.title || '未命名文档'
    data.patchTask(t.id, { docs: selected ? t.docs.filter((item) => item !== id) : [...t.docs, id] },
      `${selected ? '取消关联' : '关联了'}知识文档「${title}」`)
    return
  }
  if (type === 'task') {
    const selected = t.linkTasks.some((item) => item.id === id)
    const title = data.taskById(id)?.title ?? id
    data.patchTask(t.id, {
      linkTasks: selected ? t.linkTasks.filter((item) => item.id !== id) : [...t.linkTasks, { id, rel: '相关任务' }],
    }, `${selected ? '取消关联' : '关联了'}任务「${title}」`)
    return
  }
  if (type === 'page') {
    const selected = (t.hostedPages ?? []).includes(id)
    const title = data.hostedPages.find((item) => item.id === id)?.title ?? 'HTML'
    data.patchTask(t.id, {
      hostedPages: selected
        ? (t.hostedPages ?? []).filter((item) => item !== id)
        : [...(t.hostedPages ?? []), id],
    }, `${selected ? '取消关联' : '关联了'} HTML「${title}」`)
    return
  }
  const file = data.files.find((item) => item.id === id)
  if (!file) return
  const selected = t.files.some((item) => item.id === id)
  const displayName = fileDisplayName(file)
  data.patchTask(t.id, {
    files: selected
      ? t.files.filter((item) => item.id !== id)
      : [...t.files, { id, name: displayName, size: file.size, icon: file.icon }],
  }, `${selected ? '取消关联' : '关联了'}文件「${displayName}」`)
}
async function uploadAttachment(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  const t = task.value
  if (!file || !t || attachmentUploading.value) return
  if (file.size > data.MAX_FILE_BYTES) return toast('文件超过 200MB，无法上传', 'ri-error-warning-line')
  attachmentUploading.value = true
  try {
    const uploaded = await data.uploadFile(file)
    if (!uploaded?.id) return toast('文件上传失败，请重试', 'ri-error-warning-line')
    if (!t.files.some((item) => item.id === uploaded.id)) {
      data.patchTask(t.id, {
        files: [...t.files, { id: uploaded.id, name: uploaded.name, size: uploaded.size, icon: uploaded.icon }],
      }, `上传并关联了文件「${uploaded.name}」`)
    }
    toast('文件已上传并关联到任务', 'ri-check-line')
  } finally {
    attachmentUploading.value = false
  }
}
</script>

<template>
  <template v-if="task && tv">
    <div class="mask" @click="close"></div>
    <aside class="drawer" role="dialog" aria-modal="true" :aria-label="openSub ? `子任务 ${openSub.text}` : `任务 ${task.title}`" :inert="data.movingSubtasks || deletingCurrent">
      <!-- 顶栏 -->
      <div class="dhead">
        <nav class="crumbs" aria-label="任务层级">
          <button class="proj-link" @click="gotoProject">
            <span class="pdot" :style="{ background: tv.projColor }"></span>
            <span class="ellip">{{ tv.projName }}</span>
          </button>
          <i class="ri-arrow-right-s-line sep"></i>
          <button class="crumb-item" :class="{ current: !openSub }" :title="task.title" @click="backToTask">
            <WorkItemIcon :kind="task.workItemType || 'task'" /><span class="wao-tabular">#{{ task.number ?? '…' }}</span>
          </button>
          <template v-for="item in subChain" :key="item.id">
            <i class="ri-arrow-right-s-line sep"></i>
            <button class="crumb-item" :class="{ current: item.id === openSubId }" :title="item.text" @click="ui.openTask(task.id, item.id)">
              <WorkItemIcon kind="subtask" /><span class="wao-tabular">#{{ item.number ?? '…' }}</span>
            </button>
          </template>
        </nav>
        <span v-if="task.waiting" class="wait-badge">{{ task.waiting }}</span>
        <div class="spacer"></div>
        <template v-if="AI_RUN_ENABLED">
        <div class="ai-run-wrap">
          <button
            class="ai-run-btn"
            :class="{ running: task.status === 'AI 进行中' }"
            :disabled="aiStarting || task.status === 'AI 进行中'"
            title="选择电脑和 AI 工具后自动执行"
            @click="aiLauncherOpen = !aiLauncherOpen"
          >
            <i :class="aiStarting ? 'ri-loader-4-line spin' : task.status === 'AI 进行中' ? 'ri-loader-2-line spin' : 'ri-robot-2-line'"></i>
            {{ task.status === 'AI 进行中' ? 'AI 运行中' : 'AI run' }}
            <i v-if="task.status !== 'AI 进行中'" class="ri-arrow-down-s-line caret"></i>
          </button>
          <AiRunLauncher
            v-if="aiLauncherOpen && (aiLauncherSubId || task.status !== 'AI 进行中')"
            :project-id="task.project"
            :starting="aiStarting"
            :scope="aiLauncherScope"
            @close="aiLauncherOpen = false; aiLauncherSubId = null"
            @start="runWithAi"
          />
        </div>
        <button
          v-if="activeAiRun"
          class="pause-ai-btn"
          type="button"
          :disabled="pausingRunId === activeAiRun.id"
          title="停止当前 AI 任务"
          @click="pauseRun(activeAiRun.id)"
        >
          <i :class="pausingRunId === activeAiRun.id ? 'ri-loader-4-line spin' : 'ri-stop-circle-line'"></i>
          {{ pausingRunId === activeAiRun.id ? '停止中' : '停止 AI' }}
        </button>
        </template>
        <button
          class="icon-btn"
          :class="{ faved: favorites.isFav('task', task.id) }"
          :title="favorites.isFav('task', task.id) ? '取消收藏' : '收藏到左侧菜单'"
          @click="favorites.toggle('task', task.id, task.title, task.project)"
        >
          <i :class="favorites.isFav('task', task.id) ? 'ri-star-fill' : 'ri-star-line'"></i>
        </button>
        <button class="icon-btn" :disabled="notifyingTask" title="通知到 WAO" @click="notifyTask">
          <i :class="notifyingTask ? 'ri-loader-4-line spin' : 'ri-notification-2-line'"></i>
        </button>
        <button type="button" class="icon-btn" aria-label="分享到聊天" title="分享到聊天" aria-haspopup="dialog" @click="openChatShare"><i class="ri-chat-forward-line"></i></button>
        <div class="share-wrap">
          <button class="icon-btn" title="复制分享链接" @click="menu = menu === 'share' ? null : 'share'"><i class="ri-links-line"></i></button>
          <div v-if="menu === 'share'" class="menu-mask" @click="menu = null"></div>
          <div v-if="menu === 'share'" class="share-menu">
            <div class="share-scope">
              {{ openSubId ? '分享范围：当前子任务' : shareOpenOnly ? '分享范围：本任务 + 还没人做的子任务' : '分享范围：本任务 + 全部子任务' }}
            </div>
            <label v-if="!openSubId && (shareDoneCount || (AI_RUN_ENABLED && dispatchedSubIds.size))" class="share-filter">
              <input v-model="shareOpenOnly" type="checkbox" />
              <span class="share-filter-main">
                <b>只分享还没人做的子任务</b>
                <em>过滤掉已完成的 {{ shareDoneCount }} 条{{ AI_RUN_ENABLED && dispatchedSubIds.size ? `和已单独派给 AI 的 ${dispatchedSubIds.size} 条` : '' }}，避免重复派工</em>
              </span>
            </label>
            <button class="share-item" @click="openChatShare">
              <i class="ri-chat-forward-line"></i>
              <span class="share-main"><b>分享到聊天</b><em>会话成员可以直接阅读所选范围的文字副本</em></span>
            </button>
            <button class="share-item" @click="copyShare('page')">
              <i class="ri-external-link-line"></i>
              <span class="share-main"><b>复制分享页链接</b><em>公开只读页面，给人看</em></span>
            </button>
            <button class="share-item" @click="copyShare('md')">
              <i class="ri-robot-2-line"></i>
              <span class="share-main"><b>复制 Markdown 地址</b><em>一次 GET 即全文，给 AI 用</em></span>
            </button>
          </div>
        </div>
        <button class="icon-btn delete-current" type="button" :aria-label="openSub ? '删除当前子任务' : '删除当前任务'" :title="openSub ? '删除当前子任务' : '删除当前任务'" @click="requestDeleteCurrent"><i class="ri-delete-bin-line" aria-hidden="true"></i></button>
        <button class="icon-btn" title="关闭（Esc）" @click="close"><i class="ri-close-line"></i></button>
      </div>

      <div v-if="data.taskDraftErrors[task.id]" class="task-save-conflict" role="alert">
        本机草稿暂未写入，可以关闭详情。后台会继续尝试保存，完成前请勿退出应用。
        <button v-if="saveState === 'error' && !data.taskRetrying(task.id) && !data.taskConflicts[task.id]" type="button" @click="data.flushTask(task.id)">重试服务器保存</button>
        <button type="button" @click="copyLocalTask">复制本机内容</button>
      </div>
      <div v-if="data.taskConflicts[task.id]" class="task-save-conflict" role="alert">
        任务已在其他窗口更新，本机内容已保留，自动保存已暂停。
        <button type="button" @click="viewServerTask">查看服务器版</button>
        <button type="button" @click="copyLocalTask">复制本机内容</button>
        <button type="button" @click="loadServerTask">放弃本机修改并载入服务器版</button>
        <pre v-if="viewingServerTask">{{ serverTaskText }}</pre>
      </div>
      <div v-if="!openSub && parentTask" class="task-hierarchy-links">
        <div v-if="parentTask">父任务：<button @click="ui.openTask(parentTask.id)">#{{ parentTask.number ?? '…' }} {{ parentTask.title }}</button></div>
      </div>
      <TaskDetailLayout
        ref="detailLayout"
        :context-key="detailContextKey"
        :description="detailDescription"
        :image-count="detailImages.length"
        :subtask-count="detailSubtaskCount"
      >
        <template #heading>
          <TodoSourceMessagePill v-if="!openSub" :task-id="task.id" @navigate="close" />
          <div class="main detail-title">
            <textarea v-if="openSub" ref="subTitleArea" class="title-input" :class="{ done: openSub.done }" rows="1" :value="openSub.text" aria-label="子任务名称" placeholder="子任务名称" @input="editSubTitle" @keydown.enter.prevent></textarea>
            <textarea v-else ref="taskTitleArea" class="title-input" rows="1" :value="task.title" aria-label="任务名称" @input="editTitle"></textarea>
            <TaskHashLabels :key="detailContextKey" :anchor="openSub ? subTitleArea : taskTitleArea" :editor="labelEditor" />
          </div>
        </template>
        <template #tools>
            <div class="detail-kicker">
              <div v-if="openSub" class="type-line"><WorkItemIcon kind="subtask" :size="18" />子任务</div>
              <TaskLabelEditor ref="labelEditor" :key="task.id + (openSubId ?? '')" :task-id="task.id" :sub-id="openSubId ?? undefined" inline />
            </div>
        </template>
        <template #summary="{ propertiesOpen }">
          <button v-if="!propertiesOpen && !detailIsNote" type="button" class="detail-meta" aria-label="编辑状态" @click="detailLayout?.openProperties()">{{ openSub ? subtaskState(openSub) : projectStatusLabel(task.status) }}</button>
          <button v-if="!propertiesOpen" type="button" class="detail-meta" aria-label="编辑优先级" @click="detailLayout?.openProperties()">{{ openSub ? openSub.pr || '未设置优先级' : task.pr }}</button>
          <button v-if="!propertiesOpen" type="button" class="detail-meta" aria-label="编辑负责人" @click="detailLayout?.openProperties()">负责人 {{ session.memberById(openSub ? openSub.owner || '' : task.owner).name || '未设置' }}</button>
          <span v-if="data.taskRetrying(task.id)" role="status">{{ data.taskSaveError(task.id) }}</span>
          <span v-else-if="data.localSaved.has(task.id) && (saveState === 'saving' || data.taskRetrying(task.id))" role="status">已保存到本机，后台同步中</span>
          <SaveHint v-else :saving="saveState === 'saving'" :saved-at="savedAt" :failed="saveState === 'error' && !data.taskDraftErrors[task.id]" :error-message="data.taskSaveError(task.id)" />
          <button v-if="saveState === 'error' && !data.taskConflicts[task.id] && !data.taskRetrying(task.id) && !data.taskDraftErrors[task.id]" type="button" class="text-btn small" @click="data.flushTask(task.id)">重试保存</button>
        </template>
        <template #description="{ compact }">
          <template v-if="openSub">
            <div ref="descFieldEl" class="field" :class="{ 'search-hit-flash': searchHighlightTarget === 'description' }">
              <div v-if="!compact" class="field-headline">
                <div class="field-label">描述</div>
              </div>
              <MarkdownEditor
                :key="`${task.id}:${openSubId ?? 'root'}`"
                hide-image-button markdown-layout v-bind="DOCUMENT_EDITOR_FEATURES" hide-toolbar bare disable-selection-menu
                :model-value="subDesc"
                @update:model-value="updateCurrentDesc"
                slash-commands
                placeholder="添加描述，输入 / 插入内容"
                :min-height="compact ? 144 : 240"
                :hide-character-count="compact"
                @upload-image="onSubImage"
                @upload-file="uploadEditorFile"
              />
            </div>

            <!-- 历史数据里挂在子任务上的图片；新粘贴的图现在直接进描述正文 -->
            <div v-if="openSub.images?.length" class="field">
              <div class="field-label">图片</div>
              <div class="img-grid">
                <div v-for="(im, i) in openSub.images" :key="i" class="img-cell">
                  <img :src="im.url" :alt="im.name" @click="viewImage(im.url)" />
                  <button class="img-del" title="移除" @click="removeSubImage(i)"><i class="ri-close-line"></i></button>
                </div>
              </div>
            </div>

          </template>
          <template v-else>
            <div ref="descFieldEl" class="field" :class="{ 'search-hit-flash': searchHighlightTarget === 'description' }">
              <div v-if="!compact" class="field-headline">
                <div class="field-label">描述</div>
              </div>
              <MarkdownEditor
                :key="`${task.id}:${openSubId ?? 'root'}`"
                hide-image-button markdown-layout v-bind="DOCUMENT_EDITOR_FEATURES" hide-toolbar bare disable-selection-menu
                :model-value="desc"
                @update:model-value="updateCurrentDesc"
                slash-commands
                placeholder="添加描述，输入 / 插入内容"
                :min-height="compact ? 144 : 240"
                :hide-character-count="compact"
                @upload-image="onTaskImage"
                @upload-file="uploadEditorFile"
              />
            </div>

            <div v-if="task.images && task.images.length" class="field">
              <div class="field-label">图片</div>
              <div class="img-grid">
                <div v-for="(im, i) in task.images" :key="i" class="img-cell">
                  <img :src="im.url" :alt="im.name" @click="viewImage(im.url)" />
                  <button class="img-del" title="移除" @click="removeImage(i)"><i class="ri-close-line"></i></button>
                </div>
              </div>
            </div>

            <div v-if="stepsTotal" class="field">
              <div class="steps-head">
                <div class="field-label nomb">步骤</div>
                <span class="steps-count wao-tabular">{{ stepsDone }} / {{ stepsTotal }}</span>
                <span class="steps-bar"><span class="steps-fill" :style="{ width: stepPct + '%' }"></span></span>
              </div>
              <div>
                <div v-for="(sp, i) in task.steps" :key="i" class="check-row" @click="toggleStep(i, 'steps')">
                  <span class="cbox sq" :class="{ done: sp.done }"><i class="ri-check-line"></i></span>
                  <span class="check-text" :class="{ done: sp.done }">{{ sp.text }}</span>
                </div>
              </div>
            </div>

            <div v-if="task.files.length" class="field">
              <div class="field-label">附件</div>
              <div class="attach-list">
                <div
                  v-for="(f, i) in task.files"
                  :key="f.id ?? i"
                  class="attach"
                  :class="{ legacy: !f.id }"
                >
                  <button
                    type="button"
                    class="attach-open"
                    :disabled="!f.id"
                    :title="f.id ? '打开真实文件下载页' : '历史附件没有可下载的文件正文'"
                    @click="openLinkedFile(f.id)"
                  >
                    <i :class="f.icon"></i>
                    <span class="attach-name ellip">{{ taskFileDisplayName(f) }}</span>
                    <span class="attach-size">{{ f.id ? f.size : `${f.size} · 仅历史记录` }}</span>
                    <i :class="f.id ? 'ri-arrow-right-s-line dl' : 'ri-information-line dl'"></i>
                  </button>
                  <button class="relation-unlink" :aria-label="`取消关联文件 ${taskFileDisplayName(f)}`" title="取消关联" @click="removeAttachedFile(i)"><i class="ri-link-unlink-m"></i></button>
                </div>
              </div>
              <button class="text-btn" :disabled="attachmentUploading" @click="attachmentInput?.click()">
                <i :class="attachmentUploading ? 'ri-loader-4-line spin' : 'ri-upload-2-line'"></i>
                {{ attachmentUploading ? '上传中…' : '上传并关联附件' }}
              </button>
              <input ref="attachmentInput" type="file" hidden @change="uploadAttachment" />
            </div>

          </template>
        </template>
        <template #subtasks>
          <div v-if="!openSub && fullChildren.length" class="full-child-tasks">
            <div class="field-label">下级任务</div>
            <button v-for="child in fullChildren" :key="child.id" type="button" class="full-child-link" @click="ui.openTask(child.id)"><WorkItemIcon v-if="child.workItemType==='note'" kind="note" /><TaskProgressCircle v-else :status="child.status" :priority="child.pr" /><span>#{{ child.number ?? '…' }} {{ child.title }}</span></button>
          </div>
          <div ref="subtasksBlockEl" class="main detail-subtasks" :class="{ 'search-hit-flash': searchHighlightTarget === 'subtasks' }">
            <KeepAlive :max="30"><InlineSubtasks v-if="!detailIsNote" hide-alarms :key="detailContextKey" :task-id="task.id" :parent-id="openSubId" @menu="openSubtaskMenu" /></KeepAlive>
          </div>
        </template>
        <template #activity>
          <AiRunArchive
            v-if="AI_RUN_ENABLED"
            :class="{ 'sub-ai-archive': openSub }"
            :runs="openSub ? openSubAiRuns : aiRuns"
            :loading="aiRunsLoading"
            :loaded="aiRunsLoaded"
            :requested-run-id="requestedRunId"
            :show-scope="!openSub"
            @refresh="refreshTaskAiRuns"
            @upload-image="onContinueImage"
          />
        </template>
        <template #comments>
          <!-- 评论：跟着当前查看的任务 / 子任务 -->
          <div class="task-comments" :class="{ 'composer-expanded': composerExpanded || commentText.length > 0 }" @focusout="leaveCommentSection">
            <h3 class="comments-title">评论<span v-if="comments.length" class="side-count wao-tabular">{{ comments.length }}</span></h3>
            <CommentComposerBox class="comment-input" :busy="sendingComment" :uploading="commentImageUploading" :empty="!commentText.trim()"
              @focusin="composerExpanded = true" @image="chooseCommentImage" @send="sendComment">
                <textarea ref="compose" v-model="commentText" rows="1" aria-label="评论内容" :disabled="sendingComment" placeholder="留下评论…" @focus="findMention" @input="findMention" @click="findMention" @keydown.esc="dismissMention" @keydown="commentKey" @paste="pasteCommentImage"></textarea>
                <div v-if="mentionPeople.length" class="mention-menu">
                  <button v-for="member in mentionPeople" :key="member.id" type="button" @mousedown.prevent @click="chooseMention(member.name)">
                    <span :style="{ background: member.color }">{{ member.initial }}</span>{{ member.name }}
                  </button>
                </div>
            </CommentComposerBox>
            <p class="comment-help">Enter 发送 · Shift + Enter 换行<span> · @成员名 通知对方</span></p>
            <div v-if="comments.length" ref="commentList" class="comment-list">
              <div v-for="cm in comments" :key="cm.comment.id ?? cm.index" class="comment"
                :data-comment-id="cm.comment.id"
                :data-comment-key="commentDomKey(cm.comment, cm.index)"
                :class="{
                  'comment-linked': !!linkedComment && cm.comment.id === linkedComment.id,
                  'search-hit-flash': searchHighlightTarget === 'comments' && searchHighlightCommentKey === commentDomKey(cm.comment, cm.index),
                }"
                :tabindex="linkedComment && cm.comment.id === linkedComment.id ? -1 : undefined">
                <span class="c-av" :style="{ background: cm.color }">{{ cm.initial }}</span>
                <div class="c-main">
                  <div class="c-head">
                    <b>{{ cm.name }}</b><span class="c-time" :title="cm.fullTime">{{ cm.time }}</span>
                    <span class="spacer"></span>
                    <template v-if="cm.mine && !isEditing(cm.comment, cm.index)">
                      <button type="button" class="c-op" title="修改评论" aria-label="修改评论" :disabled="!canEditComment(cm.comment)" @click="startEditComment(cm.comment, cm.index)"><i class="ri-edit-line"></i></button>
                      <button type="button" class="c-op danger" title="删除评论" aria-label="删除评论" :disabled="savingEdit" @click="removeComment(cm.index)"><i class="ri-delete-bin-line"></i></button>
                    </template>
                  </div>
                  <div v-if="isEditing(cm.comment, cm.index)" class="c-edit">
                    <textarea ref="commentEditors" v-model="editingText" aria-label="编辑评论内容" :readonly="savingEdit" class="c-edit-input" rows="2" @keydown.esc.stop="!savingEdit && cancelEditComment()"></textarea>
                    <div class="c-edit-ops">
                      <button class="text-btn small" :disabled="savingEdit" @click="cancelEditComment">取消</button>
                      <button class="text-btn small primary" :disabled="savingEdit || !editingText.trim()" @click="saveComment">保存</button>
                    </div>
                  </div>
                  <div v-else class="c-text">
                    <template v-for="(part, partIndex) in commentParts(cm.text)" :key="partIndex">
                      <img v-if="part.image" :src="part.image" alt="评论图片" loading="lazy" />
                      <span v-else :title="canEditComment(cm.comment) ? '双击编辑评论' : undefined" @dblclick="startEditComment(cm.comment, cm.index)">{{ part.text }}</span>
                    </template>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </template>
        <template #properties>
        <!-- 子任务属性：与任务属性栏同一位置、同一版式 -->
        <div v-if="openSub" class="props">
          <div class="prop-row">
            <span class="prop-key">编号</span>
            <span class="prop-val wao-tabular">#{{ openSub.number ?? '…' }}</span>
          </div>
          <div v-if="!detailIsNote" class="prop-row">
            <span class="prop-key">状态</span>
            <button
              ref="subStateAnchor"
              class="state-pill"
              aria-haspopup="menu"
              :aria-expanded="subStateOpen"
              @click="subStateOpen = !subStateOpen"
            >
              <TaskProgressCircle :status="subtaskState(openSub)" :priority="openSub.pr" />{{ subtaskState(openSub) }}<i class="ri-arrow-down-s-line"></i>
            </button>
            <CellMenu v-if="subStateOpen" :anchor="subStateAnchor" :min-width="110" @close="subStateOpen = false">
              <button v-for="state in SUBTASK_STATES" :key="state" role="menuitemradio" :aria-checked="subtaskState(openSub) === state" :class="{ on: subtaskState(openSub) === state }" @click="setSubState(state)">
                <TaskProgressCircle :status="state" :priority="openSub.pr" />{{ state }}
                <i v-if="subtaskState(openSub) === state" class="ri-check-line"></i>
              </button>
            </CellMenu>
          </div>
          <div class="prop-row">
            <span class="prop-key">所属任务</span>
            <button class="proj-btn" :title="task.title" @click="backToTask"><WorkItemIcon :kind="task.workItemType || 'task'" :size="14" /><span class="ellip">{{ task.title }}</span></button>
          </div>
          <SubtaskProperties v-if="!detailIsNote" :task-id="task.id" :sub-id="openSubId!" />
          <div class="prop-row">
            <span class="prop-key">创建者</span>
            <span class="prop-val">
              <template v-if="subCreator"><span class="mini-av" :style="{ background: subCreator.color }">{{ subCreator.initial }}</span>{{ subCreator.name }}</template>
              <span v-else class="parts-empty">历史子任务未记录</span>
            </span>
          </div>
          <div v-if="openSub.createdAt" class="prop-row">
            <span class="prop-key">创建日期</span>
            <span class="prop-val wao-tabular">{{ openSub.createdAt.slice(0, 10).replace(/-/g, '/') }}</span>
          </div>
          <!-- 关联：任务与子任务都能关联文档，放在属性栏里随手可见 -->
          <div class="prop-section side-relations">
            <h4 class="relation-title">关联</h4>
            <div class="attach-list">
              <div v-for="ld in linkedDocs" :key="ld.id" class="attach link" @click="openDoc(ld.id)">
                <i class="ri-book-2-line" style="color: #7a5cc6"></i>
                <span class="attach-name ellip">{{ ld.title }}</span>
                <button class="relation-unlink" :aria-label="`取消关联知识文档 ${ld.title}`" title="取消关联" @click.stop="toggleRelation('doc', ld.id)"><i class="ri-link-unlink-m"></i></button>
              </div>
              <template v-if="!openSub">
                <div v-for="lk in linkTasks" :key="lk.id" class="attach link" @click="openLinkTask(lk.id)">
                  <i class="ri-checkbox-circle-line" style="color: #5a5e6b"></i>
                  <span class="attach-name ellip">{{ lk.title }}</span>
                  <span class="mini" :style="{ background: lk.stBg, color: lk.stColor }">{{ lk.status }}</span>
                  <button class="relation-unlink" :aria-label="`取消关联任务 ${lk.title}`" title="取消关联" @click.stop="toggleRelation('task', lk.id)"><i class="ri-link-unlink-m"></i></button>
                </div>
                <div v-for="page in linkedHostedPages" :key="page.id" class="attach link" :class="{ legacy: !page.url }" @click="openHostedPage(page.url)">
                  <i class="ri-html5-line" style="color: #d55c22"></i>
                  <span class="attach-name ellip">{{ page.title }}</span>
                  <button class="relation-unlink" :aria-label="`取消关联 HTML ${page.title}`" title="取消关联" @click.stop="toggleRelation('page', page.id)"><i class="ri-link-unlink-m"></i></button>
                </div>
              </template>
            </div>
            <button class="text-btn small" @click="openRelationPicker"><i class="ri-links-line"></i>{{ openSub ? '关联知识文档' : '关联知识、任务、文件或 HTML' }}</button>
          </div>


          <div v-if="AI_RUN_ENABLED && !openSub.done" class="prop-section">
            <button v-if="openSubDispatched" class="sub-detail-action" type="button" disabled>
              <i class="ri-robot-2-line"></i>已派给 AI
            </button>
            <button v-else class="sub-detail-action" type="button" @click="runOpenSubWithAi">
              <i class="ri-robot-2-line"></i>交给 AI 跑
            </button>
          </div>
        </div>

                <!-- 属性栏 -->
        <div v-else class="props">
          <div v-if="menu && menu !== 'share'" class="menu-mask" @click="menu = null"></div>

          <div class="prop-row">
            <span class="prop-key">编号</span>
            <button class="job-id-copy" type="button" :title="`与子任务一样显示井号编号；点击复制 JOBID ${task.id}`" @click="copyJobId">
              <span class="wao-tabular">#{{ task.number ?? '…' }}</span><i class="ri-file-copy-line"></i>
            </button>
          </div>

          <div v-if="!detailIsNote" class="prop-row" data-companion-action>
            <span class="prop-key">状态</span>
            <button class="pill" data-companion-anchor aria-haspopup="menu" :aria-expanded="menu === 'status'" @click="togglePropertyMenu('status', $event)"><TaskProgressCircle :status="task.status" :priority="task.pr" />{{ projectStatusLabel(task.status) }}<i class="ri-arrow-down-s-line"></i></button>
            <CellMenu v-if="menu === 'status'" :anchor="propertyMenuAnchor" :min-width="150" @close="menu = null">
              <button v-for="o in SELECTABLE_TASK_STATUSES" :key="o" class="pmenu-item" :aria-pressed="taskProgressStatus(task.status) === o" @click="setStatus(o)">
                <TaskProgressCircle :status="o" :priority="task.pr" />{{ projectStatusLabel(o) }}
                <span class="spacer"></span>
                <i v-if="taskProgressStatus(task.status) === o" class="ri-check-line chk"></i>
              </button>
            </CellMenu>
          </div>

          <div v-if="!detailIsNote" class="prop-row">
            <span class="prop-key">优先级</span>
            <button class="pill sq" aria-haspopup="menu" :aria-expanded="menu === 'pr'" @click="togglePropertyMenu('pr', $event)"><i class="value-icon ri-flag-fill" :style="{ color: tv.prColor }" aria-hidden="true"></i>{{ tv.pr }}<i class="ri-arrow-down-s-line"></i></button>
            <CellMenu v-if="menu === 'pr'" :anchor="propertyMenuAnchor" :min-width="190" @close="menu = null">
              <button v-for="o in PR_OPTS" :key="o.key" class="pmenu-item" :aria-pressed="task.pr === o.key" @click="setPriority(o.key)">
                <span class="mini" :style="{ background: priorityMeta(o.key).bg, color: priorityMeta(o.key).color }">{{ o.key }}</span>
                <span class="pmenu-sub">{{ o.sub }}</span>
                <i v-if="task.pr === o.key" class="ri-check-line chk"></i>
              </button>
            </CellMenu>
          </div>

          <div class="prop-row">
            <span class="prop-key">负责人</span>
            <button class="owner-btn" aria-haspopup="menu" :aria-expanded="menu === 'owner'" @click="togglePropertyMenu('owner', $event)">
              <span class="mini-av" :style="{ background: tv.ownerColor }">{{ tv.ownerInitial }}</span><span class="ellip" :title="tv.ownerName">{{ tv.ownerName }}</span><i class="ri-arrow-down-s-line"></i>
            </button>
            <CellMenu v-if="menu === 'owner'" :anchor="propertyMenuAnchor" :min-width="150" @close="menu = null">
              <button v-for="m in session.members" :key="m.id" class="pmenu-item" :aria-pressed="task.owner === m.id" @click="setOwner(m.id)">
                <span class="mini-av" :style="{ background: m.color }">{{ m.initial }}</span>
                <span class="pmenu-name">{{ m.name }}</span>
                <i v-if="task.owner === m.id" class="ri-check-line chk"></i>
              </button>
            </CellMenu>
          </div>

          <h4 v-if="!detailIsNote" class="property-section-title">排期</h4>
          <div v-if="!detailIsNote" class="prop-row">
            <span class="prop-key">截止</span>
            <input
              class="date-input due"
              aria-label="截止日期"
              type="date"
              :value="task.due || ''"
              :style="{ color: tv.dueColor }"
              title="截止日期，留空表示无截止日期"
              @change="setDate('due', $event)"
            />
            <span v-if="dueHint" class="due-hint" :style="{ color: tv.dueColor }">{{ dueHint }}</span>
          </div>
          <h4 class="property-section-title">归属</h4>
          <div class="prop-row">
            <span class="prop-key">所属清单</span>
            <button class="proj-btn" :title="tv.projName" @click="gotoProject"><i class="value-icon ri-folder-3-fill" :style="{ color: tv.projColor }" aria-hidden="true"></i><span class="ellip">{{ tv.projName }}</span><i class="ri-arrow-right-s-line" aria-hidden="true"></i></button>
          </div>
          <!-- 关联：任务与子任务都能关联文档，放在属性栏里随手可见 -->
          <div class="prop-section side-relations">
            <h4 class="relation-title">关联</h4>
            <div class="attach-list">
              <div v-for="ld in linkedDocs" :key="ld.id" class="attach link" @click="openDoc(ld.id)">
                <i class="ri-book-2-line" style="color: #7a5cc6"></i>
                <span class="attach-name ellip">{{ ld.title }}</span>
                <button class="relation-unlink" :aria-label="`取消关联知识文档 ${ld.title}`" title="取消关联" @click.stop="toggleRelation('doc', ld.id)"><i class="ri-link-unlink-m"></i></button>
              </div>
              <template v-if="!openSub">
                <div v-for="lk in linkTasks" :key="lk.id" class="attach link" @click="openLinkTask(lk.id)">
                  <i class="ri-checkbox-circle-line" style="color: #5a5e6b"></i>
                  <span class="attach-name ellip">{{ lk.title }}</span>
                  <span class="mini" :style="{ background: lk.stBg, color: lk.stColor }">{{ lk.status }}</span>
                  <button class="relation-unlink" :aria-label="`取消关联任务 ${lk.title}`" title="取消关联" @click.stop="toggleRelation('task', lk.id)"><i class="ri-link-unlink-m"></i></button>
                </div>
                <div v-for="page in linkedHostedPages" :key="page.id" class="attach link" :class="{ legacy: !page.url }" @click="openHostedPage(page.url)">
                  <i class="ri-html5-line" style="color: #d55c22"></i>
                  <span class="attach-name ellip">{{ page.title }}</span>
                  <button class="relation-unlink" :aria-label="`取消关联 HTML ${page.title}`" title="取消关联" @click.stop="toggleRelation('page', page.id)"><i class="ri-link-unlink-m"></i></button>
                </div>
              </template>
            </div>
            <button class="text-btn small" @click="openRelationPicker"><i class="ri-links-line"></i>{{ openSub ? '关联知识文档' : '关联知识、任务、文件或 HTML' }}</button>
          </div>

          <details class="optional-props"><summary>更多属性 · 参与人、排期与自定义</summary>
          <div class="prop-row">
            <span class="prop-key">参与人</span>
            <button
              class="add-part"
              type="button"
              title="管理参与人"
              aria-label="管理参与人"
              :aria-expanded="menu === 'participants'"
              @click="menu = menu === 'participants' ? null : 'participants'"
            >
              <span class="parts">
                <span v-for="(p, i) in parts" :key="i" class="mini-av bordered" :title="p.name" :style="{ background: p.color }">{{ p.initial }}</span>
                <span v-if="parts.length === 0" class="parts-empty">未添加</span>
              </span>
              <i class="ri-add-line" aria-hidden="true"></i>
            </button>
            <div v-if="menu === 'participants'" class="pmenu w190 participant-menu">
              <div v-if="session.members.length === 0" class="pmenu-empty">没有可选成员</div>
              <button
                v-for="m in session.members"
                :key="m.id"
                class="pmenu-item"
                type="button"
                :aria-pressed="(task.parts ?? []).includes(m.id)"
                @click="toggleParticipant(m.id)"
              >
                <span class="mini-av" :style="{ background: m.color }">{{ m.initial }}</span>
                <span class="pmenu-name">{{ m.name }}</span>
                <i v-if="(task.parts ?? []).includes(m.id)" class="ri-check-line chk"></i>
              </button>
            </div>
          </div>

          <div v-if="taskTimeboxRange" class="prop-row timebox-row">
            <button
              type="button"
              class="timebox-calendar-pill"
              :aria-label="`在日历中查看已排时间块 ${taskTimeboxRange}`"
              @click="openTimeboxInCalendar"
            >
              <i class="ri-time-line" aria-hidden="true" />
              <span>已排时间块：{{ taskTimeboxRange }} · 看日历</span>
              <i class="ri-arrow-right-s-line" aria-hidden="true" />
            </button>
          </div>
          <div class="prop-row">
            <span class="prop-key">执行日期</span>
            <input
              class="date-input"
              type="date"
              :value="task.start || ''"
              aria-label="执行日期（不指定时间）"
              title="开始日期，修改后按无具体时间安排，截止日期不变"
              @change="setDate('start', $event)"
            />
          </div>
          <div class="prop-row">
            <span class="prop-key">时段开始</span>
            <input class="datetime-input" aria-label="执行时段开始" type="datetime-local" :value="task.startAt || ''" @change="setDateTime('startAt', $event)" />
          </div>
          <div class="prop-row">
            <span class="prop-key">时段结束</span>
            <input class="datetime-input" aria-label="执行时段结束" type="datetime-local" :value="task.endAt || ''" :min="task.startAt || undefined" @change="setDateTime('endAt', $event)" />
          </div>
          <button type="button" class="text-btn small" @click="data.patchTask(task.id, { start: '', startAt: null, endAt: null }, '清空了执行安排（截止日期不变）')">清除执行安排</button>
          <div class="prop-row">
            <span class="prop-key">可见范围</span>
            <span class="prop-val"><i class="ri-eye-line"></i>项目成员可见</span>
          </div>

          <div class="prop-section">
            <div class="props-label sm acceptance-head">
              <span>自定义属性</span>
              <button
                class="acceptance-template-btn"
                :disabled="acceptanceFieldsComplete"
                title="补齐成功条件、验收证据、端到端耗时、异常与恢复、通知结果"
                @click="addAcceptanceFields"
              ><i class="ri-clipboard-line"></i>{{ acceptanceFieldsComplete ? '验收字段已齐' : '补齐验收记录' }}</button>
            </div>
            <div v-for="(cp, i) in task.custom" :key="i" class="custom-row">
              <input class="custom-name" :value="cp.name" aria-label="属性名称" @change="updateCustom(i, 'name', $event)" />
              <input class="custom-val" :value="cp.value" :placeholder="isAcceptanceField(cp.name) ? '待填写真实结果' : ''" aria-label="属性值" @change="updateCustom(i, 'value', $event)" />
              <button class="custom-delete" title="删除属性" @click="removeCustom(i)"><i class="ri-delete-bin-line"></i></button>
            </div>
            <button class="text-btn small" @click="menu = menu === 'prop' ? null : 'prop'"><i class="ri-add-line"></i>添加属性</button>
            <div v-if="menu === 'prop'" class="pmenu w130 up">
              <button v-for="o in PROP_TYPES" :key="o" class="pmenu-item plain" @click="addCustom(o)">{{ o }}</button>
            </div>
          </div>

          <div class="prop-section">
            <div class="props-label sm">活动</div>
            <div class="act-wrap">
              <div class="act-line"></div>
              <div v-for="(av, i) in activities" :key="i" class="act-row">
                <span class="act-dot"></span>
                <div class="act-main">
                  <div class="act-text">{{ av.text }}</div>
                  <div class="act-time" :title="av.fullTime">{{ av.time }}</div>
                </div>
              </div>
            </div>
          </div>

          </details>

        </div>
        </template>
      </TaskDetailLayout>
    </aside>
    <ContextActionMenu ref="subtaskMenu" />
    <SettingsDialogShell v-if="deleteTarget" :title="deleteTarget.subId ? '删除子任务' : '删除任务'" width="480px" height="auto" @close="!deletingCurrent && (deleteTarget = null)">
      <div class="delete-confirm-body"><p>确认删除「{{ deleteTarget.title }}」？</p><p>此操作不可撤销，请确认当前对象。</p><p v-if="deleteCurrentError" role="alert">{{ deleteCurrentError }}</p></div>
      <template #footer><WaoButton variant="secondary" :disabled="deletingCurrent" @click="deleteTarget = null">取消</WaoButton><WaoButton variant="danger" :disabled="deletingCurrent" :loading="deletingCurrent" @click="confirmDeleteCurrent">确认删除</WaoButton></template>
    </SettingsDialogShell>
    <TaskRelationPicker
      v-if="relationOpen"
      :docs="relationDocs"
      :tasks="openSub ? [] : relationTasks"
      :files="openSub ? [] : relationFiles"
      :pages="openSub ? [] : manualHostedPages"
      :selected-doc-ids="currentDocIds"
      :selected-task-ids="task.linkTasks.map((item) => item.id)"
      :selected-file-ids="selectedFileIds"
      :selected-page-ids="task.hostedPages ?? []"
      :page-load-state="data.hostedPageLoadState"
      :page-load-error="data.hostedPageLoadError"
      @toggle="toggleRelation"
      @retry-pages="data.refreshHostedPages"
      @close="relationOpen = false"
    />
    <ChatShareDialog v-if="chatSource" :source="chatSource" @close="chatSource = undefined" />
  </template>
</template>

<style scoped>
.delete-current { color: var(--wao-danger); }
.delete-confirm-body { padding: var(--wao-space-3); overflow-wrap: anywhere; }
.detail-title, .detail-subtasks { min-width: 0; }
.detail-meta { border: 0; padding: 4px 8px; border-radius: var(--wao-radius-control); background: var(--wao-bg-sub); color: var(--wao-text-3); font-size: var(--wao-font-body); cursor: pointer; }
.detail-meta:hover { color: var(--wao-primary-text); background: var(--wao-primary-soft); }
.full-child-tasks { margin-bottom: var(--wao-space-2); }
.full-child-link { display: flex; align-items: center; gap: var(--wao-space-1); width: 100%; padding: 10px 0; text-align: left; border: 0; border-bottom: 1px solid var(--wao-line); background: transparent; color: var(--wao-primary-text); cursor: pointer; }
.full-child-link span { min-width: 0; overflow-wrap: anywhere; }
@media (pointer: coarse) { .detail-meta { min-height: 44px; } }

.task-save-conflict { padding: 12px 20px; color: var(--wao-danger-strong); background: var(--wao-danger-bg); }
.task-save-conflict button { margin-left: 10px; }
.task-save-conflict pre { max-height: 180px; overflow: auto; white-space: pre-wrap; }
.optional-props > summary { padding: 12px 0; font-size: var(--wao-font-help); color: var(--wao-text-3); cursor: pointer; }
/* 评论操作 / 编辑态 */
.c-op {
  width: 32px;
  height: 32px;
  border: none;
  background: none;
  border-radius: 6px;
  color: var(--wao-text-faint);
  cursor: pointer;
  opacity: 0;
  transition: opacity 0.12s;
}
.comment-linked {
  background: var(--wao-primary-soft);
  border-radius: var(--wao-radius-control);
}
.field,
.detail-subtasks,
.comment {
  transition: background-color 0.25s ease, outline-color 0.25s ease;
}
.search-hit-flash {
  background-color: var(--wao-primary-soft);
  border-radius: var(--wao-radius-control);
  outline: 1px solid var(--wao-primary);
  outline-offset: -1px;
}
.comment:hover .c-op {
  opacity: 1;
}
.c-op:hover {
  background: var(--wao-bg-hover-2);
  color: var(--wao-text-2);
}
.c-op.danger:hover {
  color: var(--wao-danger-strong);
}
.c-op i {
  font-size: 13px;
}
.c-edit {
  margin-top: 4px;
}
.c-edit-input {
  width: 100%;
  box-sizing: border-box;
  border: 1px solid var(--wao-line-control);
  border-radius: 8px;
  padding: 7px 9px;
  font-size: var(--wao-font-body);
  line-height: 1.7;
  resize: vertical;
  outline: none;
  font-family: inherit;
}
.c-edit-input:focus { border-color: var(--wao-line-strong); }
.c-edit-ops {
  margin-top: 4px;
  display: flex;
  gap: 6px;
}
.text-btn.primary {
  color: var(--wao-primary-text);
}
.text-btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.mask {
  position: fixed;
  inset: 0;
  background: var(--wao-mask-bg);
  z-index: 80;
}
/* 居中弹框（参照 ONES 工作项详情）：任务与子任务都在这里打开 */
.drawer {
  position: fixed;
  top: 50%;
  left: 50%;
  transform: translate(-50%, -50%);
  width: min(1120px, calc(100vw - 64px));
  height: min(820px, calc(100dvh - 48px));
  font: 400 var(--wao-font-body)/1.6 var(--wao-font);
  background: var(--wao-bg-card);
  z-index: 81;
  border-radius: var(--wao-radius-modal);
  overflow: hidden;
  box-shadow: var(--wao-shadow-modal);
  display: flex;
  flex-direction: column;
  animation: waoTaskModal 0.18s ease;
}
@keyframes waoTaskModal {
  from { opacity: 0; transform: translate(-50%, calc(-50% + 12px)); }
  to { opacity: 1; transform: translate(-50%, -50%); }
}
@media (prefers-reduced-motion: reduce) {
  .drawer { animation: none; }
}
.crumbs {
  display: flex;
  align-items: center;
  gap: 2px;
  min-width: 0;
  overflow: hidden;
}
.crumb-item {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  border: none;
  background: none;
  padding: 4px 6px;
  border-radius: 6px;
  font-size: var(--wao-font-body);
  color: var(--wao-primary-text);
  cursor: pointer;
  flex-shrink: 0;
}
.crumb-item:hover {
  background: var(--wao-bg-hover-2);
}
.crumb-item.current {
  color: var(--wao-text);
  cursor: default;
}
.crumb-item.current:hover {
  background: none;
}
.type-line {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: var(--wao-font-caption);
  color: var(--wao-text-weak);
  margin-bottom: 6px;
  min-width: 0;
}
.type-parent {
  margin-left: 6px;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.type-parent button {
  border: none;
  background: none;
  padding: 0;
  font: inherit;
  color: var(--wao-primary-text);
  cursor: pointer;
}
.title-input.done {
  color: var(--wao-text-faint);
  text-decoration: line-through;
}
.state-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 22px;
  padding: 0 9px;
  border: 1px solid #338fe5;
  border-radius: 11px;
  background: none;
  color: #338fe5;
  font-size: var(--wao-font-caption);
  cursor: pointer;
}
.state-pill.completed {
  border-color: #3fb96f;
  color: #3fb96f;
}
.state-pill i {
  font-size: 11px;
  opacity: 0.7;
}
.spacer {
  flex: 1;
}
.ellip {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.dhead {
  height: 50px;
  border-bottom: 1px solid var(--wao-divider);
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 0 14px;
  flex-shrink: 0;
}
.proj-link {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  border: none;
  background: none;
  color: var(--wao-text-3);
  font-size: var(--wao-font-body);
  cursor: pointer;
  padding: 4px 7px;
  border-radius: 6px;
  max-width: 280px;
}
.proj-link:hover {
  background: var(--wao-bg-hover-2);
  color: var(--wao-primary-text);
}
.pdot {
  width: 6px;
  height: 6px;
  border-radius: 2px;
  flex-shrink: 0;
}
.sep {
  color: var(--wao-text-faint-2);
  font-size: var(--wao-font-body);
}
.wait-badge {
  font-size: var(--wao-font-caption);
  background: var(--wao-warning-bg);
  color: var(--wao-warning-strong);
  border-radius: 5px;
  padding: 1.5px 7px;
}
.icon-btn {
  width: 30px;
  height: 30px;
  border: none;
  background: none;
  border-radius: 7px;
  cursor: pointer;
  color: var(--wao-text-3);
  display: flex;
  align-items: center;
  justify-content: center;
}
.icon-btn:hover {
  background: var(--wao-bg-hover-2);
}
.icon-btn i {
  font-size: 15px;
}
.icon-btn.faved,
.icon-btn.faved:hover {
  color: var(--wao-warning-strong);
}

.title-input {
  box-sizing: border-box;
  width: 100%;
  border: none;
  outline: none;
  font-size: var(--wao-font-title);
  font-weight: 600;
  color: var(--wao-text);
  background: none;
  padding: 2px 0;
  border-radius: var(--wao-radius-control);
  resize: none;
  overflow: hidden;
  line-height: 1.4;
  font-family: inherit;
}
.title-input:focus {
  background: var(--wao-bg-sub);
  box-shadow: 0 0 0 3px var(--wao-bg-sub);
}
.field {
  margin-top: 16px;
}
.field-headline {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}
.field-label {
  font-size: var(--wao-font-help);
  color: var(--wao-text-3);
  letter-spacing: 1px;
  margin-bottom: 6px;
}
.field-label.nomb {
  margin-bottom: 0;
}
/* 分享菜单 */
.share-wrap {
  position: relative;
}
.ai-run-wrap {
  position: relative;
}
.ai-run-btn .caret {
  margin-left: -2px;
  opacity: .6;
}
.ai-run-engine {
  flex: 0 0 auto;
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
}
.ai-run-btn {
  height: 30px;
  padding: 0 11px;
  border: 1px solid var(--wao-primary-line);
  border-radius: 8px;
  background: linear-gradient(135deg, var(--wao-primary-soft), var(--wao-bg-card));
  color: var(--wao-primary-text);
  font-size: var(--wao-font-body);
  font-weight: 650;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.ai-run-btn:hover:not(:disabled) {
  border-color: var(--wao-primary);
  box-shadow: 0 3px 10px rgba(67, 88, 214, 0.14);
}
.ai-run-btn.running {
  color: var(--wao-warning-strong);
  border-color: var(--wao-warning-line);
  background: var(--wao-warning-bg);
}
.ai-run-btn:disabled {
  cursor: default;
}
.pause-ai-btn {
  height: 30px;
  padding: 0 10px;
  border: 1px solid var(--wao-danger-line);
  border-radius: 8px;
  background: var(--wao-danger-bg);
  color: var(--wao-danger-strong);
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: var(--wao-font-body);
}
.pause-ai-btn:hover:not(:disabled) { background: var(--wao-danger-bg); border-color: var(--wao-danger-line); }
.pause-ai-btn:disabled { cursor: default; opacity: .7; }
.spin {
  display: inline-block;
  animation: spin 0.9s linear infinite;
}
@keyframes spin {
  to { transform: rotate(360deg); }
}
.share-menu {
  font: 400 var(--wao-font-body)/1.5 var(--wao-font);
  position: absolute;
  right: 0;
  top: 34px;
  z-index: 89;
  width: 236px;
  background: var(--wao-bg-card);
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-control);
  box-shadow: var(--wao-shadow-pop);
  padding: 4px;
  animation: waoPop 0.14s ease;
}
.share-scope {
  font-size: var(--wao-font-help);
  color: var(--wao-text-3);
  padding: 5px 8px 6px;
  border-bottom: 1px solid var(--wao-divider);
  margin-bottom: 3px;
}
.share-filter {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 7px 8px;
  margin-bottom: 3px;
  border-radius: 7px;
  cursor: pointer;
}
.share-filter:hover {
  background: var(--wao-bg-hover-2);
}
.share-filter input {
  margin-top: 2px;
  cursor: pointer;
  flex-shrink: 0;
}
.share-filter-main {
  display: flex;
  flex-direction: column;
  gap: 1px;
}
.share-filter-main b {
  font: inherit;
  color: var(--wao-text);
}
.share-filter-main em {
  font-size: var(--wao-font-caption);
  font-style: normal;
  color: var(--wao-text-weak);
  line-height: 1.5;
}
.share-item {
  font: inherit;
  color: var(--wao-text-2);
  width: 100%;
  display: flex;
  align-items: flex-start;
  gap: 9px;
  border: none;
  background: none;
  border-radius: 7px;
  padding: 8px;
  cursor: pointer;
  text-align: left;
}
.share-item:hover {
  background: var(--wao-bg-hover-2);
}
.share-item > i {
  font-size: 15px;
  color: var(--wao-text-3);
  margin-top: 1px;
}
.share-main {
  display: flex;
  flex-direction: column;
  gap: 1px;
}
.share-main b {
  font: inherit;
  color: var(--wao-text);
}
.share-main em {
  font-size: var(--wao-font-caption);
  font-style: normal;
  color: var(--wao-text-weak);
}

.steps-head {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-bottom: 8px;
}
.steps-count {
  font-size: var(--wao-font-caption);
  color: var(--wao-text-3);
}
.steps-bar {
  flex: 1;
  max-width: 140px;
  height: 4px;
  border-radius: 99px;
  background: var(--wao-divider);
  overflow: hidden;
}
.steps-fill {
  display: block;
  height: 100%;
  border-radius: 99px;
  background: var(--wao-primary);
}
.check-row {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 6px 8px;
  margin: 0 -8px;
  border-radius: 7px;
  cursor: pointer;
}
.check-row:hover {
  background: var(--wao-bg-hover);
}
.cbox {
  width: 16px;
  height: 16px;
  border: 1.5px solid var(--wao-line-control);
  background: var(--wao-bg-card);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}
.cbox.sq {
  border-radius: 5px;
}
.cbox i {
  font-size: 11px;
  color: #fff;
  opacity: 0;
}
.cbox.done {
  background: var(--wao-primary);
  border-color: var(--wao-primary);
}
.cbox.done i {
  opacity: 1;
}
.check-text {
  font-size: var(--wao-font-body);
  color: var(--wao-text-2);
}
.check-text.done {
  color: var(--wao-text-weak);
  text-decoration: line-through;
}
.cbox.big {
  width: 18px;
  height: 18px;
  padding: 0;
  cursor: pointer;
  margin-top: 4px;
}

.img-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(88px, 1fr));
  gap: 8px;
}
.img-cell {
  position: relative;
  aspect-ratio: 1;
  border: 1px solid var(--wao-line);
  border-radius: 8px;
  overflow: hidden;
  background: var(--wao-divider);
}
.img-cell img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
  cursor: zoom-in;
}
.img-del {
  position: absolute;
  top: 3px;
  right: 3px;
  width: 18px;
  height: 18px;
  border: none;
  border-radius: 5px;
  background: rgba(23, 25, 35, 0.6);
  color: #fff;
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
}
.img-del i {
  font-size: 12px;
}
.attach-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.attach {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 9px;
  border: 1px solid var(--wao-divider);
  border-radius: 9px;
  padding: 8px 11px;
  background: var(--wao-bg-card);
  color: inherit;
  font: inherit;
  text-align: left;
  cursor: pointer;
}
.attach-open {
  min-width: 0; flex: 1; display: flex; align-items: center; gap: 9px; padding: 0; border: 0;
  background: transparent; color: inherit; font: inherit; text-align: left; cursor: pointer;
}
.attach-open:disabled { cursor: default; }
.attach:hover {
  border-color: var(--wao-line);
  background: var(--wao-bg-sub);
}
.attach.link:hover {
  border-color: var(--wao-primary-line);
  background: var(--wao-primary-tint);
}
.attach.legacy { cursor: default; opacity: .72; }
.attach.legacy:hover { border-color: var(--wao-divider); background: var(--wao-bg-card); }
.attach > i, .attach-open > i {
  font-size: 15px;
  color: var(--wao-text-3);
}
.attach-name {
  flex: 1;
  min-width: 0;
  font-size: var(--wao-font-body);
  color: var(--wao-text);
}
.attach-size {
  font-size: var(--wao-font-caption);
  color: var(--wao-text-weak);
}
.attach .dl {
  font-size: var(--wao-font-body);
  color: var(--wao-text-faint-2);
}
.relation-unlink {
  width: 30px; height: 30px; flex: 0 0 30px; display: grid; place-items: center;
  border: 1px solid transparent; border-radius: 8px; background: transparent;
  color: var(--wao-text-weak); cursor: pointer;
}
.relation-unlink:hover, .relation-unlink:focus-visible {
  border-color: var(--wao-danger-line); background: var(--wao-danger-bg); color: var(--wao-danger-strong);
}
.rel {
  font-size: var(--wao-font-caption);
  color: var(--wao-warning-strong);
  background: var(--wao-warning-bg);
  border-radius: 5px;
  padding: 1px 6px;
}
.mini {
  font-size: var(--wao-font-caption);
  border-radius: 5px;
  padding: 1px 6px;
  flex-shrink: 0;
}
.text-btn {
  margin-top: 6px;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  border: none;
  background: none;
  color: var(--wao-text-3);
  font-size: var(--wao-font-body);
  cursor: pointer;
  padding: 4px 0;
}
.text-btn:hover {
  color: var(--wao-primary-text);
}
.text-btn i {
  font-size: 13px;
}
.text-btn.small {
  padding: 5px 0;
}

.comments {
  margin-top: 18px;
  border-top: 1px solid var(--wao-divider);
  padding-top: 14px;
}
.comment-list {
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.comment {
  display: flex;
  gap: 10px;
}
.c-av {
  width: 26px;
  height: 26px;
  border-radius: 50%;
  color: #fff;
  font-size: 11px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}
.c-main {
  flex: 1;
  min-width: 0;
}
.c-head {
  display: flex;
  align-items: baseline;
  gap: 8px;
}
.c-head b {
  font-size: var(--wao-font-body);
}
.c-time {
  font-size: var(--wao-font-caption);
  color: var(--wao-text-3);
}
.c-text {
  margin-top: 3px;
  font-size: var(--wao-font-body);
  color: var(--wao-text-2);
  line-height: 1.7;
}
.mention-menu { font: 400 var(--wao-font-body)/1.5 var(--wao-font); position: absolute; z-index: 8; left: 0; right: 62px; bottom: 38px; background: var(--wao-bg-card); border: 1px solid var(--wao-line-control); border-radius: 8px; box-shadow: var(--wao-shadow-pop); padding: 4px; }
.mention-menu button { font: inherit; color: var(--wao-text-2); min-height: 34px; width: 100%; border: 0; background: transparent; text-align: left; padding: 6px; display:flex; align-items:center; gap: 7px; border-radius: 6px; cursor:pointer; }
.mention-menu button:hover { background: var(--wao-primary-soft); }
.mention-menu span { width: 20px; height:20px; border-radius:50%; color:#fff; display:inline-flex; align-items:center; justify-content:center; font-size:var(--wao-font-body); }

/* 属性栏：关联与评论也在这里，比原来宽一点 */
.props {
  width: 100%;
  padding: 0;
  border: 0;
  overflow: visible;
  background: transparent;
}
.menu-mask {
  position: fixed;
  inset: 0;
  z-index: 88;
}
.props-label {
  font-size: var(--wao-font-help);
  color: var(--wao-text-3);
  letter-spacing: 1.5px;
  margin-bottom: 4px;
}
.props-label.sm {
  margin-bottom: 2px;
}
.prop-row {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 7px 0;
  position: relative;
}
.prop-key {
  width: 60px;
  font-size: var(--wao-font-caption);
  color: var(--wao-text-weak);
  flex-shrink: 0;
}
.prop-val {
  font-size: var(--wao-font-body);
  color: var(--wao-text-2);
  display: inline-flex;
  align-items: center;
  gap: 5px;
}
.prop-val i {
  font-size: 13px;
  color: var(--wao-text-weak);
}
.prop-val.due i {
  color: inherit;
}
.job-id-copy {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  max-width: calc(100% - 68px);
  padding: 3px 7px;
  border: 1px solid transparent;
  border-radius: 6px;
  background: transparent;
  color: var(--wao-text-2);
  cursor: pointer;
}
.job-id-copy:hover,
.job-id-copy:focus-visible {
  border-color: var(--wao-line-control);
  background: var(--wao-primary-soft);
}
.job-id-copy code {
  overflow: hidden;
  font-size: var(--wao-font-body);
  text-overflow: ellipsis;
  white-space: nowrap;
}
.job-id-copy i {
  flex-shrink: 0;
  color: var(--wao-text-weak);
}
/* 日期看着仍像一行属性文字，鼠标移上去才显出可点的边框——属性栏不该被输入框撑成表单 */
.date-input,
.datetime-input {
  flex: 1;
  min-width: 0;
  font: inherit;
  font-size: var(--wao-font-help);
  color: var(--wao-text-2);
  background: none;
  border: 1px solid transparent;
  border-radius: 6px;
  padding: 2px 6px;
  margin-left: -6px;
  cursor: pointer;
}
.due-hint {
  font-size: var(--wao-font-help);
  flex-shrink: 0;
}
.date-input:hover,
.datetime-input:hover {
  border-color: var(--wao-line-control);
}
.date-input:focus,
.datetime-input:focus {
  outline: none;
  border-color: var(--wao-primary);
  box-shadow: 0 0 0 3px rgba(67, 88, 214, .12);
}
.date-input::-webkit-calendar-picker-indicator,
.datetime-input::-webkit-calendar-picker-indicator {
  cursor: pointer;
  opacity: .5;
}
.date-input:hover::-webkit-calendar-picker-indicator,
.datetime-input:hover::-webkit-calendar-picker-indicator {
  opacity: 1;
}
.pill {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: var(--wao-font-caption);
  border: none;
  border-radius: 999px;
  padding: 3px 10px;
  cursor: pointer;
}
.pill.sq {
  border-radius: 6px;
  padding: 3px 9px;
}
.pill i {
  font-size: 13px;
}
.timebox-row {
  padding-block: 4px;
}
.timebox-calendar-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  max-width: 100%;
  padding: 5px 10px;
  border: 1px solid var(--wao-primary-line);
  border-radius: var(--wao-radius-pill);
  background: var(--wao-primary-soft);
  color: var(--wao-primary-text);
  font: 500 var(--wao-font-caption)/1.4 var(--wao-font);
  cursor: pointer;
}
.timebox-calendar-pill:hover {
  background: var(--wao-primary-soft-2);
}
.timebox-calendar-pill:focus-visible {
  outline: 2px solid var(--wao-primary);
  outline-offset: 2px;
}
.owner-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: var(--wao-font-body);
  color: var(--wao-text);
  border: none;
  background: none;
  padding: 2px 6px;
  margin-left: -6px;
  border-radius: 7px;
  cursor: pointer;
}
.owner-btn:hover {
  background: var(--wao-bg-tab);
}
.owner-btn i {
  font-size: 13px;
  color: var(--wao-text-weak);
}
.mini-av {
  width: 20px;
  height: 20px;
  border-radius: 50%;
  color: #fff;
  font-size: 10px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}
.mini-av.bordered {
  border: 1.5px solid var(--wao-bg-sub-2);
  margin-right: -4px;
}
.parts {
  display: flex;
  flex-wrap: wrap;
  min-width: 0;
  align-items: center;
}
.parts-empty { color: var(--wao-text-3); font-size: var(--wao-font-help); }
.add-part {
  display: inline-flex;
  align-items: center;
  cursor: pointer;
}
.proj-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  border: none;
  background: none;
  color: var(--wao-primary-text);
  font-size: var(--wao-font-body);
  cursor: pointer;
  padding: 2px 6px;
  margin-left: -6px;
  border-radius: 6px;
  max-width: 190px;
}
.proj-btn:hover {
  background: var(--wao-primary-soft);
}
.pmenu {
  font: 400 var(--wao-font-body)/1.5 var(--wao-font);
  position: absolute;
  left: 60px;
  top: 34px;
  z-index: 89;
  background: var(--wao-bg-card);
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-control);
  box-shadow: var(--wao-shadow-pop);
  padding: 4px;
  animation: waoPop 0.14s ease;
}
.pmenu.w150 {
  width: 150px;
}
.pmenu.w190 {
  width: 190px;
}
.pmenu.w130 {
  width: 130px;
}
.pmenu.up {
  top: auto;
  bottom: 34px;
  left: 0;
}
.pmenu-item {
  font: inherit;
  color: var(--wao-text-2);
  min-height: 34px;
  width: 100%;
  display: flex;
  align-items: center;
  gap: 8px;
  border: none;
  background: none;
  border-radius: 7px;
  padding: 6px 8px;
  cursor: pointer;
}
.pmenu-item:hover {
  background: var(--wao-bg-hover);
}
.pmenu-item[aria-pressed="true"] { background: var(--wao-primary-soft); color: var(--wao-primary-text); }
.pmenu-item:focus-visible { outline: 2px solid var(--wao-primary); outline-offset: -2px; }
.pmenu-item .mini { font: inherit; }
@media (pointer: coarse) { .pmenu-item { min-height: 44px; } }
.pmenu-empty { padding: 8px; color: var(--wao-text-3); font-size: var(--wao-font-help); text-align: center; }
.pmenu-item.plain {
  font: inherit;
  color: var(--wao-text);
}
.pill-mini {
  border-radius: 999px;
  padding: 2px 9px;
}
.pmenu-sub {
  flex: 1;
  text-align: left;
  font: inherit;
  color: var(--wao-text-3);
}
.pmenu-name {
  flex: 1;
  text-align: left;
  font: inherit;
}
.chk {
  font-size: var(--wao-font-body);
  color: var(--wao-primary-text);
}

.prop-section {
  margin-top: 10px;
  border-top: 1px solid var(--wao-divider);
  padding-top: 10px;
  position: relative;
}
.sub-detail-action {
  width: 100%;
  min-height: 36px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 7px;
  border: 1px solid var(--wao-primary-line);
  border-radius: 9px;
  background: var(--wao-primary-soft);
  color: var(--wao-primary-text);
  font-size: var(--wao-font-body);
  font-weight: 600;
  cursor: pointer;
}
.sub-detail-action:hover {
  border-color: var(--wao-primary);
  background: var(--wao-primary-soft);
}
.sub-detail-action:focus-visible {
  outline: 3px solid rgba(67, 88, 214, .16);
  outline-offset: 1px;
}
.custom-row {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 0;
}
.acceptance-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.acceptance-template-btn {
  min-height: 28px;
  padding: 0 8px;
  border: 1px solid var(--wao-line-control);
  border-radius: 7px;
  background: var(--wao-bg-card);
  color: var(--wao-primary-text);
  font-size: var(--wao-font-body);
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  gap: 4px;
}
.acceptance-template-btn:hover:not(:disabled) { background: var(--wao-primary-soft); }
.acceptance-template-btn:disabled { color: var(--wao-text-faint); cursor: default; }
.custom-name {
  width: 82px;
  font-size: var(--wao-font-body);
  color: var(--wao-text-3);
  flex-shrink: 0;
}
.custom-val {
  flex: 1;
  min-width: 0;
  font-size: var(--wao-font-body);
  color: var(--wao-text-2);
  border: 0;
  background: transparent;
  padding: 3px;
}
.custom-name { border: 0; background: transparent; padding: 3px; min-width: 0; }
.custom-name:focus, .custom-val:focus { outline: 1px solid var(--wao-primary); border-radius: 4px; background: var(--wao-bg-card); }
.custom-delete { border: 0; background: transparent; color: var(--wao-text-faint); cursor: pointer; padding: 3px; }
.custom-delete:hover { color: var(--wao-danger); }

.act-wrap {
  position: relative;
}
.act-line {
  position: absolute;
  left: 6px;
  top: 8px;
  bottom: 8px;
  width: 2px;
  background: var(--wao-divider);
}
.act-row {
  display: flex;
  gap: 10px;
  padding: 5px 0;
  position: relative;
}
.act-dot {
  width: 14px;
  height: 14px;
  border-radius: 50%;
  background: var(--wao-bg-sub-2);
  border: 2px solid var(--wao-line);
  flex-shrink: 0;
  z-index: 1;
  margin-top: 2px;
}
.act-main {
  flex: 1;
  min-width: 0;
}
.act-text {
  font-size: var(--wao-font-body);
  color: var(--wao-text-2);
  line-height: 1.6;
}
.act-time {
  font-size: var(--wao-font-caption);
  color: var(--wao-text-3);
}
@keyframes waoSubPage {
  from { transform: translateX(14px); opacity: 0.4; }
}

@media (max-width: 760px) {
  /* 分区外壳负责正文与属性的窄屏切换，任务浮层占满可用视口。 */
  .drawer {
    width: 100%;
    max-width: none;
    height: 100dvh;
    border-radius: 0;
  }
  .crumb-item {
    padding-inline: 4px;
  }
  .dhead {
    height: 52px;
    gap: 4px;
    padding: 0 8px;
  }
  .proj-link {
    max-width: min(42vw, 180px);
    padding-inline: 5px;
  }
  .wait-badge {
    display: none;
  }
  .ai-run-btn {
    width: 30px;
    padding: 0;
    justify-content: center;
    font-size: 0;
  }
  .ai-run-btn > i:first-child {
    font-size: 16px;
  }
  .ai-run-btn .caret {
    display: none;
  }
  .pause-ai-btn { width: 30px; padding: 0; justify-content: center; font-size: 0; }
  .pause-ai-btn i { font-size: 16px; }
  .share-menu {
    width: min(236px, calc(100vw - 16px));
  }
  .title-input {
    font-size: var(--wao-font-title);
  }
  .check-row {
    min-height: 32px;
  }

}
.side-relations .attach-list { margin: 4px 0 2px; }
.side-relations .attach { padding: 6px 8px; }
.detail-kicker { display: flex; flex-wrap: wrap; align-items: center; gap: 2px; min-width: 0; }
.detail-kicker .type-line { margin: 0; flex-shrink: 0; font-size: var(--wao-font-body); color: var(--wao-text-3); }
.detail-kicker :deep(.task-labels) { flex: 0 1 auto; min-width: 0; margin: 0; flex-wrap: wrap; }
.detail-kicker :deep(.task-labels > button) { color: var(--wao-text-3); }
.detail-kicker :deep(.label-chip) { font-size: var(--wao-font-help, 13px); }
.detail-kicker :deep(.task-labels > button) {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  min-height: 32px;
  padding: 0 var(--wao-space-1);
  border: 0;
  border-radius: var(--wao-radius-control);
  background: transparent;
  color: var(--wao-text-2);
  font: inherit;
  white-space: nowrap;
}
.detail-kicker :deep(button:is(:hover, :focus-visible, [aria-expanded="true"])) {
  background: var(--wao-bg-hover);
  color: var(--wao-primary-text);
}
.comments-title { display: flex; align-items: center; gap: var(--wao-space-1); margin: 0 0 var(--wao-space-1); font-size: var(--wao-font-section); font-weight: 600; }
.side-count { color: var(--wao-text-3); font-size: var(--wao-font-body); font-weight: 400; }
.task-comments .comment-list { margin-top: var(--wao-space-2); gap: var(--wao-space-2); max-height: 38dvh; overflow-y: auto; }
.task-comments .c-head { flex-wrap: wrap; align-items: center; }
.task-comments .c-head b { font-size: var(--wao-font-body); }
.task-comments .c-time { font-size: var(--wao-font-help, 13px); color: var(--wao-text-3); }
.task-comments .c-text img { display: block; max-width: min(100%, 360px); max-height: 360px; object-fit: contain; }
.task-comments .c-text { font-size: var(--wao-font-body); line-height: 1.7; overflow-wrap: anywhere; white-space: pre-wrap; }
.task-comments .c-av { width: 32px; height: 32px; font-size: var(--wao-font-help, 13px); }
.task-comments .mention-menu { right: 0; bottom: 100%; max-height: 200px; overflow: auto; }
.comment-help { margin: var(--wao-space-1) 0 0; color: var(--wao-text-3); font-size: var(--wao-font-help, 13px); }
.task-comments:not(.composer-expanded) .comment-help { display: none; }
.comment:focus-within .c-op { opacity: 1; }
.c-op:focus-visible { outline: 2px solid var(--wao-primary); outline-offset: 2px; }
.c-edit-input { color: var(--wao-text); background: var(--wao-bg-card); font-size: var(--wao-font-body); }
.props-label, .prop-key, .optional-props > summary { color: var(--wao-text-3); font-size: var(--wao-font-help, 13px); letter-spacing: normal; }
.prop-row { display: grid; grid-template-columns: 60px minmax(0, 1fr); justify-items: start; min-height: 40px; padding: 4px 0; }
.prop-row > button, .prop-val { min-width: 0; max-width: 100%; }
.prop-row .date-input, .prop-row .datetime-input { box-sizing: border-box; width: 100%; font-size: var(--wao-font-body); }
.prop-row:has(.due-hint) { row-gap: 0; }
.prop-row .due-hint { grid-column: 2; padding-inline: var(--wao-space-1); font-size: var(--wao-font-help, 13px); }
.property-section-title, .relation-title {
  margin: 0 0 4px;
  color: var(--wao-text-2);
  font-size: var(--wao-font-help);
  font-weight: var(--wao-weight-heading);
}
.property-section-title {
  margin-top: var(--wao-space-1);
  padding-top: var(--wao-space-1);
  border-top: 1px solid var(--wao-divider);
}
.props .prop-row { min-height: 36px; padding-block: 2px; }
.props .prop-row > :is(.owner-btn, .proj-btn, .add-part, .pill, .job-id-copy, .date-input, .datetime-input, .state-pill, .prop-val) {
  box-sizing: border-box;
  width: 100%;
  min-width: 0;
  max-width: 100%;
  min-height: 32px;
  margin-inline: 0;
  padding: 2px var(--wao-space-1);
  border: 0;
  border-radius: var(--wao-radius-control);
  background: transparent;
  color: var(--wao-text);
  font-size: var(--wao-font-body);
  font-weight: 500;
  justify-content: flex-start;
  gap: var(--wao-space-1);
}
.props .prop-row > :is(.pill, .state-pill) { font-weight: var(--wao-weight-heading); }
.props .prop-row .value-icon, .props .prop-row .mini-av {
  display: inline-grid;
  place-items: center;
  flex: 0 0 20px;
}
.props .prop-row .ri-circle-fill { font-size: var(--wao-font-caption); }
.props .prop-row .ri-flag-fill { font-size: var(--wao-font-section); }
.props .prop-row :is(.ri-arrow-down-s-line, .ri-arrow-right-s-line, .ri-add-line), .props .job-id-copy i {
  margin-inline-start: auto;
  color: var(--wao-text-3);
}
.props .prop-row > .job-id-copy { color: var(--wao-text-2); }
.props .prop-row > :is(button, input):hover, .props .prop-row > button[aria-expanded="true"] { background-color: var(--wao-bg-hover); }
.props .prop-row > :is(button, input):focus-visible { outline: 2px solid var(--wao-primary); outline-offset: 1px; }
.props :deep(.subtask-properties label), .props :deep(.subtask-properties summary) { font-size: var(--wao-font-help, 13px); color: var(--wao-text-3); }
.props :deep(.subtask-properties input), .props :deep(.subtask-properties select) { min-height: 32px; font-size: var(--wao-font-body); }
.field-label { color: var(--wao-text); font-size: var(--wao-font-section); font-weight: 600; letter-spacing: normal; }
.detail-subtasks :deep(.inline-subs) { border: 0; border-radius: 0; }
.detail-subtasks :deep(.list-head) { background: transparent; padding: 0 0 var(--wao-space-1); height: auto; min-height: 36px; flex-wrap: wrap; }
.detail-subtasks :deep(.list-title) { font-size: var(--wao-font-section); }
.detail-subtasks :deep(.inline-sub) { min-height: 44px; }
.detail-subtasks :deep(.sub-open) { font-size: var(--wao-font-body); white-space: normal; overflow-wrap: anywhere; text-align: left; padding-block: var(--wao-space-1); }
.detail-subtasks :deep(.sub-open.done), .detail-subtasks :deep(.done-switch), .detail-subtasks :deep(.list-count), .detail-subtasks :deep(.empty), .detail-subtasks :deep(.number) { color: var(--wao-text-3); }
.detail-subtasks :deep(.done-switch), .detail-subtasks :deep(.list-count), .detail-subtasks :deep(.empty) { font-size: var(--wao-font-help, 13px); }
.detail-subtasks :deep(form input) { font: inherit; min-height: 36px; }
.detail-subtasks :deep(form input::placeholder) { color: var(--wao-text-3); }
.comments-title, .field-label, .detail-subtasks :deep(.list-title) { line-height: var(--wao-line-heading); font-weight: var(--wao-weight-heading); }
@media (max-width: 760px) {
  .detail-subtasks :deep(.inline-sub) { flex-wrap: wrap; row-gap: 0; padding-block: var(--wao-space-1); }
  .detail-subtasks :deep(.grip) { display: none; }
  .detail-subtasks :deep(.sub-open) { flex: 1 1 calc(100% - 32px); min-height: 44px; }
  .detail-subtasks :deep(.number), .detail-subtasks :deep(.flag), .detail-subtasks :deep(.due), .detail-subtasks :deep(.sub-av), .detail-subtasks :deep(.sub-state) { order: 1; }
  .detail-subtasks :deep(.number) { margin-left: var(--wao-space-3); }
}
@media (pointer: coarse) {
  .detail-kicker :deep(button), .props .prop-row > :is(button, input) { min-height: 44px; }
  .c-op { opacity: 1; min-width: 44px; min-height: 44px; }
  .detail-kicker :deep(.task-labels > button), .props button, .props :deep(select), .props :deep(input), .detail-subtasks :deep(button), .detail-subtasks :deep(form input) { min-height: 44px; }
}
.state-pill.sm { cursor: inherit; }
.task-hierarchy-links { padding: 8px 24px; border-bottom: 1px solid var(--wao-line); font-size: var(--wao-font-body); }
.task-hierarchy-links button { border: 0; background: none; color: var(--wao-primary-text); cursor: pointer; margin: 4px 8px 4px 0; text-align: left; }
</style>
