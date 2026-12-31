<script setup lang="ts">
import { vDialogFocus } from '@/utils/dialogFocus'
import { useOverlayDismiss } from '@/composables/overlayDismiss'
import { computed, defineAsyncComponent, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import { useDataStore } from '@/stores/data'
import { useSessionStore } from '@/stores/session'
import { useUiStore } from '@/stores/ui'
import TaskHashLabels from '@/components/task/TaskHashLabels.vue'
import TaskLabelChip from '@/components/task/TaskLabelChip.vue'
import { capturePayload, recognizeTaskTime, type CaptureFields } from '@/utils/taskCapture'
import { splitTaskTags } from '@/utils/taskLabelText'
import { useTaskLabelsStore } from '@/stores/taskLabels'
import { shiftDay } from '@/utils/taskDeadline'
import { isApplePlatform } from '@/utils/platform'
import { toast } from '@/composables/toast'
// 异步加载，理由同 TaskDrawer：ProseMirror 不进首屏包。
const MarkdownEditor = defineAsyncComponent(() => import('@/components/ui/MarkdownEditor.vue'))
import type { Priority, WorkItemType } from '@/types'

type AttrSection = 'project' | 'due' | 'priority' | 'schedule' | 'more'

const data = useDataStore()
const session = useSessionStore()
const ui = useUiStore()
const returnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null

/**
 * 快捷截止选项按真实「今天」推算：今天 / 明天 / 本周日 / 下周一；ISO 日期（日历双击带入）原样返回。
 * 未填写截止日期时保持空值；截止日期与执行安排独立。
 */
function dueDate(label: string): string {
  if (!label || label === '不设置') return ''
  if (/^\d{4}-\d{2}-\d{2}$/.test(label)) return label
  const today = data.today
  if (label === '今天') return today
  if (label === '明天') return shiftDay(today, 1)
  const dow = new Date(`${today}T00:00:00Z`).getUTCDay() || 7
  if (label === '周日') return shiftDay(today, 7 - dow)
  if (label === '下周一') return shiftDay(today, 8 - dow)
  return today
}

const route = useRoute()
const contextProject = ui.modalProject || (route?.name === 'project' ? String(route.params.id || '') : '')
const source = ui.modalTaskSeed
const LEGACY_DRAFT_KEY = source?.draftKey || (contextProject ? `wao-new-task-project-${contextProject}-draft-v1` : '') || (ui.modalPriority
  ? `wao-new-task-quadrant-${ui.modalPriority}-draft-v1` : 'wao-new-task-draft-v1')
const draftAccount = session.account?.accountId ?? session.userId
const DRAFT_KEY = `${LEGACY_DRAFT_KEY}:account:${draftAccount}`
const legacyDraftAvailable = ref(false)
try { legacyDraftAvailable.value = !!localStorage.getItem(LEGACY_DRAFT_KEY) } catch { /* Keep the current form usable. */ }
type Draft = {
  workItemType?: WorkItemType
  title: string; project: string; owner: string; pr: Priority; due: string; desc: string
  scheduleMode: 'deadline' | 'date' | 'range'; start?: string; startAt: string; endAt: string
  tags?: string; taskSaved?: boolean
  pendingTaskId?: string | null
}
function loadDraft(): Partial<Draft> {
  try { return JSON.parse(localStorage.getItem(DRAFT_KEY) || '{}') } catch { return {} }
}
const draft = loadDraft()
/**
 * 项目数据会在应用启动后由真实接口替换 fixtures，不能在弹窗创建时截取一份静态数组。
 * 否则首页入口被快速点击时，会继续显示并提交已经被替换掉的演示项目。
 */
const openProjects = computed(() => data.projects.filter((p) => p.status !== '已完成'))
const title = ref(draft.title ?? source?.title ?? '')
const identity = () => `${session.account?.accountId ?? ''}:${session.userId}`
const composerIdentity = identity()
const project = ref(draft.project ?? contextProject)
const unavailableProject = computed(() => !!project.value && !openProjects.value.some(item => item.id === project.value))
const owner = ref(draft.pendingTaskId ? draft.owner || session.currentUser.id : session.currentUser.id)
const workItemType = ref<WorkItemType>(draft.workItemType ?? 'task')
const pr = ref<Priority>(draft.pendingTaskId ? draft.pr || ui.modalPriority || 'P2' : ui.modalPriority || 'P2')
// 只有明确的截止预设才带入此字段；日历使用独立执行安排预设。
const QUICK_DUES = ['不设置', '今天', '明天', '周日', '下周一']
const due = ref(ui.modalDue || (draft.due === '不设置' ? '' : draft.due) || '')
const scheduleMode = ref<'deadline' | 'date' | 'range'>(
  ui.modalStartAt ? 'range' : ui.modalScheduleDate ? 'date' : draft.scheduleMode || 'deadline',
)
const start = ref(ui.modalScheduleDate || draft.start || '')
const startAt = ref(ui.modalStartAt || draft.startAt || '')
const endAt = ref(ui.modalEndAt || draft.endAt || '')
const taskSaved = ref(!!draft.taskSaved)
const titleInput = ref<HTMLInputElement>()
const tags = ref(draft.tags ?? '')
const labels = useTaskLabelsStore()

const capture = computed<CaptureFields>({
  get: () => ({
    project: project.value,
    pr: pr.value,
    due: dueDate(due.value),
    start: scheduleMode.value === 'date' ? start.value : '',
    startAt: scheduleMode.value === 'range' ? startAt.value : '',
    endAt: scheduleMode.value === 'range' ? endAt.value : '',
    tags: tags.value,
  }),
  set: (v) => {
    project.value = v.project
    pr.value = v.pr
    due.value = v.due
    start.value = v.start
    startAt.value = v.startAt
    endAt.value = v.endAt
    tags.value = v.tags
    scheduleMode.value = v.startAt ? 'range' : v.start ? 'date' : 'deadline'
  },
})

const desc = ref(draft.desc ?? source?.desc ?? '')
const draftState = ref<'saving' | 'saved' | 'error'>('saved')
const createState = ref<'idle' | 'submitting' | 'error'>('idle')
const pendingTaskId = ref<string | null>(draft.pendingTaskId ?? null)
let createGeneration = 0

const attrPanelOpen = ref(false)
const activeAttrSection = ref<AttrSection | null>(null)
const attrDetailsRef = ref<HTMLDetailsElement | null>(null)
const projectSelectRef = ref<HTMLSelectElement | null>(null)
const dueInputRef = ref<HTMLInputElement | null>(null)
const prioritySelectRef = ref<HTMLSelectElement | null>(null)
const startInputRef = ref<HTMLInputElement | null>(null)
const tagsInputRef = ref<HTMLInputElement | null>(null)

const dismissedTimeTitle = ref('')
const timePreview = computed(() =>
  dismissedTimeTitle.value === title.value ? null : recognizeTaskTime(title.value, data.today),
)
watch(title, (value) => {
  if (!value) dismissedTimeTitle.value = ''
})

const fieldsDisabled = computed(() => taskSaved.value || createState.value === 'submitting')
const tagList = computed(() => splitTaskTags(tags.value))
const submitShortcutLabel = computed(() => (isApplePlatform() ? '⌘↵' : 'Ctrl+↵'))

const WORK_ITEM_LABELS: Record<WorkItemType, string> = {
  requirement: '需求',
  task: '任务',
  bug: '缺陷',
  note: '记录',
}

function formatShortDate(iso: string): string {
  if (!iso) return ''
  if (iso === data.today) return '今天'
  if (iso === shiftDay(data.today, 1)) return '明天'
  return iso.length >= 10 ? iso.slice(5, 10) : iso
}

const projectPillLabel = computed(() => {
  if (!project.value) return '收集箱'
  const found = openProjects.value.find((item) => item.id === project.value)
  return found ? found.name : '清单不可用'
})

const duePillLabel = computed(() => {
  const iso = capture.value.due
  return iso ? `截止 ${formatShortDate(iso)}` : '截止日期'
})

const hasSchedule = computed(() => Boolean(capture.value.start || capture.value.startAt))

const schedulePillLabel = computed(() => {
  if (capture.value.startAt) {
    const startPart = capture.value.startAt.replace('T', ' ').slice(5, 16)
    const endPart = capture.value.endAt ? capture.value.endAt.slice(11, 16) : ''
    return endPart ? `${startPart}–${endPart}` : startPart
  }
  if (capture.value.start) return `执行 ${formatShortDate(capture.value.start)}`
  return '执行时段'
})

const morePillLabel = computed(() => {
  const parts: string[] = []
  if (workItemType.value !== 'task') parts.push(WORK_ITEM_LABELS[workItemType.value])
  if (tagList.value.length > 0) parts.push(`标签 ${tagList.value.length}`)
  return parts.length ? parts.join(' · ') : '类型与标签'
})

function updateCapture(key: keyof CaptureFields, event: Event) {
  if (createState.value === 'submitting' || (taskSaved.value && key !== 'tags')) return
  const value = (event.target as HTMLInputElement | HTMLSelectElement).value
  capture.value = { ...capture.value, [key]: value }
}

function setQuickDue(preset: '今天' | '明天' | '下周一' | '') {
  if (fieldsDisabled.value) return
  due.value = preset ? dueDate(preset) : ''
}

function removeTag(tag: string) {
  if (createState.value === 'submitting') return
  tags.value = tagList.value.filter((item) => item !== tag).join('，')
}

function applyTimePreview() {
  const result = timePreview.value
  if (!result || fieldsDisabled.value) return
  capture.value = {
    ...capture.value,
    start: result.start,
    startAt: result.startAt,
    endAt: result.endAt,
  }
  title.value = result.title || title.value
  dismissedTimeTitle.value = result.title || title.value
}

async function toggleAttrSection(section: AttrSection) {
  if (attrPanelOpen.value && activeAttrSection.value === section) {
    attrPanelOpen.value = false
    activeAttrSection.value = null
    return
  }
  attrPanelOpen.value = true
  activeAttrSection.value = section
  await nextTick()
  const target =
    section === 'project'
      ? projectSelectRef.value
      : section === 'due'
        ? dueInputRef.value
        : section === 'priority'
          ? prioritySelectRef.value
          : section === 'schedule'
            ? startInputRef.value
            : tagsInputRef.value
  if (target && !target.disabled) target.focus({ preventScroll: true })
}

function onAttrDetailsToggle() {
  const isOpen = Boolean(attrDetailsRef.value?.open)
  attrPanelOpen.value = isOpen
  if (!isOpen) activeAttrSection.value = null
}

function collapseAttrPanel() {
  attrPanelOpen.value = false
  activeAttrSection.value = null
}

watch(identity, () => { createGeneration++; if (createState.value === 'submitting') createState.value = 'error' }, { flush: 'sync' })
watch([createState, draftState], () => {
  ui.taskComposerLocked = createState.value === 'submitting' || draftState.value === 'error'
}, { flush: 'sync' })
let draftTimer: ReturnType<typeof setTimeout> | null = null

function saveDraft() {
  draftState.value = 'saving'
  if (draftTimer) clearTimeout(draftTimer)
  try {
    localStorage.setItem(DRAFT_KEY, JSON.stringify({
      taskSaved: taskSaved.value, tags: tags.value, title: title.value, project: project.value, owner: owner.value,
      workItemType: workItemType.value, pr: pr.value, due: due.value, desc: desc.value,
      scheduleMode: scheduleMode.value, start: start.value, startAt: startAt.value, endAt: endAt.value,
      pendingTaskId: pendingTaskId.value,
    } satisfies Draft))
  } catch {
    draftState.value = 'error'
    return
  }
  draftTimer = setTimeout(() => (draftState.value = 'saved'), 180)
}
function restoreLegacyDraft() {
  if (title.value || desc.value || pendingTaskId.value) return
  try {
    const old = JSON.parse(localStorage.getItem(LEGACY_DRAFT_KEY) || '{}') as Partial<Draft>
    title.value = typeof old.title === 'string' ? old.title : ''
    desc.value = typeof old.desc === 'string' ? old.desc : ''
    if (typeof old.project === 'string') project.value = old.project
    if (old.due && QUICK_DUES.includes(old.due)) due.value = old.due
    if (old.scheduleMode === 'range') scheduleMode.value = 'range'
    if (typeof old.startAt === 'string') startAt.value = old.startAt
    if (typeof old.endAt === 'string') endAt.value = old.endAt
    saveDraft()
    legacyDraftAvailable.value = false
  } catch { toast('旧版草稿无法读取，原记录仍保留', 'ri-error-warning-line') }
}
watch([tags, title, project, owner, workItemType, pr, due, desc, scheduleMode, start, startAt, endAt], saveDraft, { flush: 'sync', immediate: !!source })

onBeforeUnmount(() => {
  createGeneration++
  if (draftTimer) {
    clearTimeout(draftTimer)
    draftTimer = null
  }
  ui.taskComposerLocked = false
})

const descriptionEditor = ref<{ flush?: () => void; insertImages(files: File[]): void; hasPendingUploads(): boolean }>()
const pendingShot = ref<File>()
function acceptScreenshot(event: Event) {
  const detail = (event as CustomEvent<File | { file: File; brief: string }>).detail
  const file = detail instanceof File ? detail : detail?.file
  if (event.defaultPrevented || !(file instanceof File) || pendingShot.value || taskSaved.value || createState.value === 'submitting' || identity() !== composerIdentity) return
  if (!(detail instanceof File)) {
    const brief = detail.brief?.trim().replace(/\s+/g, ' ').slice(0, 500)
    if (!brief || title.value || desc.value || pendingTaskId.value || descriptionEditor.value?.hasPendingUploads?.()) return
    title.value = brief.slice(0, 80)
    // The brief is plain user input. Never interpret pasted Markdown links as remote images.
    const plain = brief.replace(/[\\`*_{}[\]()<>#!|~]/g, '\\$&')
    desc.value = [
      '## 需求与现状', plain,
      '## 复现步骤', '1. 打开截图中的页面，恢复图示状态。\n2. 按标注操作，记录实际结果。',
      '## 验收条件', '- [ ] ' + plain + '\n- [ ] 按复现步骤回归，确认相邻功能仍可使用。',
    ].join('\n\n')
  }
  event.preventDefault()
  pendingShot.value = file
}
function insertPendingShot() {
  if (!pendingShot.value || !descriptionEditor.value || taskSaved.value || identity() !== composerIdentity) return
  descriptionEditor.value.insertImages([pendingShot.value])
  pendingShot.value = undefined
}
onMounted(() => window.addEventListener('wao-task-screenshot', acceptScreenshot))
onBeforeUnmount(() => window.removeEventListener('wao-task-screenshot', acceptScreenshot))

/**
 * 编辑器里粘贴 / 插入的图片：存进图床，再把地址回传给编辑器内联到光标处，
 * 不再堆成底部的附件缩略图。
 */
async function onUploadImage(file: File, done: (url: string | null, name: string) => void) {
  if (file.size > data.MAX_IMAGE_BYTES) {
    toast('图片超过 10MB，已跳过', 'ri-error-warning-line')
    done(null, '')
    return
  }
  const ref = await data.uploadImage(file, '新建任务').catch(() => null)
  if (!ref && file.name.startsWith('WAO截图-') && !pendingShot.value) pendingShot.value = file
  if (!ref) toast('图片上传失败，请重试', 'ri-error-warning-line')
  done(ref?.url ?? null, ref?.name ?? file.name)
}

async function create() {
  descriptionEditor.value?.flush?.()
  if (pendingShot.value || descriptionEditor.value?.hasPendingUploads?.()) {
    toast('请先处理待插入的截图，或等待图片上传完成。', 'ri-information-line')
    return
  }
  if (createState.value === 'submitting') return
  if ((session.account?.accountId ?? session.userId) !== draftAccount || identity() !== composerIdentity) {
    toast('登录账号已变化，请切回原账号继续处理草稿', 'ri-error-warning-line')
    return
  }
  try { capturePayload(capture.value) } catch (e) { toast(e instanceof Error ? e.message : '属性无效', 'ri-error-warning-line'); return }
  const name = title.value.trim()
  if (!name) return
  if (!taskSaved.value && unavailableProject.value) {
    toast('所选清单暂不可用，请重新选择或存入收集箱', 'ri-error-warning-line')
    return
  }
  if (scheduleMode.value === 'range' && (!startAt.value || !endAt.value || endAt.value <= startAt.value)) {
    toast('结束时间必须晚于开始时间', 'ri-error-warning-line')
    return
  }
  if (scheduleMode.value === 'date' && !start.value) {
    toast('请选择执行日期，或选择不安排', 'ri-error-warning-line')
    return
  }
  const payload = {
    title: name, project: project.value, workItemType: workItemType.value, pr: pr.value, owner: project.value ? owner.value : session.userId,
    due: dueDate(due.value),
    start: scheduleMode.value === 'range' ? startAt.value.slice(0, 10) : scheduleMode.value === 'date' ? start.value : '',
    startAt: scheduleMode.value === 'range' ? startAt.value : null,
    endAt: scheduleMode.value === 'range' ? endAt.value : null,
    desc: desc.value.trim(), images: [],
    docs: source?.sourceDocId ? [source.sourceDocId] : [],
  }
  createState.value = 'submitting'
  const retryingLabels = taskSaved.value
  const attempt = createGeneration
  const active = () => identity() === composerIdentity && attempt === createGeneration
  let persisted = taskSaved.value
  let createdId = pendingTaskId.value
  if (taskSaved.value) { /* Retry labels without overwriting the confirmed task. */
  } else if (pendingTaskId.value && data.taskById(pendingTaskId.value)) {
    // 首次写入失败后复用同一条本地任务，不重复插入；失败后改过的内容也一起补写。
    data.patchTask(pendingTaskId.value, payload)
    await data.flushTask(pendingTaskId.value)
    if (!active()) return
    persisted = data.taskSaveState(pendingTaskId.value) === 'saved'
  } else {
    pendingTaskId.value ??= `t${crypto.randomUUID().replace(/-/g, '').slice(0, 31)}`
    saveDraft()
    if (draftState.value === 'error') {
      createState.value = 'error'
      toast('草稿无法写入本机，本次尚未创建，请保持弹窗打开', 'ri-error-warning-line')
      return
    }
    const result = await data.addTask(payload, pendingTaskId.value)
    if (!active()) return
    createdId = result.task.id
    pendingTaskId.value = result.task.id
    saveDraft()
    persisted = result.persisted
  }
  if (!persisted) {
    createState.value = 'error'
    toast(data.taskSaveError(pendingTaskId.value ?? '') || '保存尚未确认，输入已保留，请检查网络后重试', 'ri-error-warning-line')
    return
  }
  if (!active()) return
  taskSaved.value = true; saveDraft()
  if ((tags.value.trim() || retryingLabels) && createdId) {
    try {
      if (!labels.ready) await labels.load()
      if (!active()) return
      if (!labels.ready) throw new Error('标签读取失败')
      await labels.save({
        ...labels.get(createdId),
        tags: [...new Set(tags.value.split(/[,，]/).map(t => t.trim()).filter(Boolean))],
      })
      if (!active()) return
    } catch {
      if (!active()) return
      createState.value = 'error'
      toast('任务已保存，标签未保存，请重试', 'ri-error-warning-line')
      return
    }
  }
  try { localStorage.removeItem(DRAFT_KEY) } catch { /* 服务器已确认保存，不阻止关闭表单。 */ }
  ui.taskComposerLocked = false
  ui.closeModal()
  if (createdId && ui.modalOpenTaskAfterCreate) ui.openTask(createdId)
  toast(`任务「${name}」已创建`, 'ri-checkbox-circle-fill')
  ui.celebrate()
}

function onModalKeydown(event: KeyboardEvent) {
  if (event.isComposing || event.keyCode === 229) return
  if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
    event.preventDefault()
    void create()
  }
}

/** 收起只保存草稿；只有明确提交才创建任务，存储失败时保留当前表单。 */
function requestClose() {
  if (createState.value === 'submitting') return
  saveDraft()
  if (draftState.value === 'error') return
  ui.closeModal()
  void nextTick(() => returnFocus?.isConnected && returnFocus.focus())
}
useOverlayDismiss(() => true, requestClose)
</script>

<template>
  <div
    v-dialog-focus
    class="modal task quick-task-popover"
    role="dialog"
    :aria-label="source ? '添加到待办' : '新建任务'"
    @keydown="onModalKeydown"
  >
    <div class="head">
      <div class="title">{{ source ? '添加到待办' : '新建任务' }}</div>
      <div class="spacer"></div>
      <button
        class="close"
        type="button"
        aria-label="收起任务，保留草稿"
        :disabled="createState === 'submitting'"
        @click="requestClose"
      >
        <i class="ri-close-line" aria-hidden="true"></i>
      </button>
    </div>

    <div class="modal-body">
      <div class="task-hero">
        <input
          ref="titleInput"
          v-model="title"
          class="title-input"
          enterkeyhint="done"
          placeholder="要完成什么？例如：整理证件盒"
          :disabled="fieldsDisabled"
          aria-label="任务名称"
          @keydown.enter.prevent="!$event.isComposing && create()"
        />
        <TaskHashLabels
          :anchor="titleInput"
          v-model:tags="tags"
          :disabled="fieldsDisabled"
        />

        <div class="desc-wrap">
          <MarkdownEditor
            ref="descriptionEditor"
            v-model="desc"
            :readonly="fieldsDisabled"
            advanced
            compact
            bare
            hide-toolbar
            hide-image-button
            hide-character-count
            allow-h1
            disable-selection-menu
            placeholder="添加描述… 支持 Markdown（## 标题、- 列表）、粘贴或拖入截图"
            :min-height="112"
            @upload-image="onUploadImage"
          />
        </div>
      </div>

      <div v-if="timePreview && !taskSaved" class="task-soft-strip task-soft-strip--accent" role="status">
        <i class="ri-sparkling-line" aria-hidden="true"></i>
        <span class="strip-text">
          识别到排期：{{ timePreview.startAt.replace('T', ' ') || timePreview.start }}
        </span>
        <div class="strip-actions">
          <button type="button" class="strip-btn strip-btn--primary" :disabled="fieldsDisabled" @click="applyTimePreview">
            采用
          </button>
          <button type="button" class="strip-btn" :disabled="fieldsDisabled" @click="dismissedTimeTitle = title">
            忽略
          </button>
        </div>
      </div>

      <div v-if="pendingShot" class="task-soft-strip source-note">
        <i class="ri-image-add-line" aria-hidden="true"></i>
        <span class="strip-text">待插入截图 · {{ Math.ceil(pendingShot.size / 1024) }} KB</span>
        <div class="strip-actions">
          <button type="button" class="strip-btn strip-btn--primary" :disabled="!descriptionEditor" @click="insertPendingShot">
            上传并插入描述
          </button>
          <button type="button" class="strip-btn" @click="pendingShot = undefined">移除</button>
        </div>
      </div>

      <div v-if="source" class="task-soft-strip source-note">
        <i class="ri-links-line" aria-hidden="true"></i>
        <span class="strip-text">
          来自：<a v-if="source.sourceUrl" :href="source.sourceUrl" target="_blank" rel="noopener noreferrer">{{ source.sourceTitle }}</a><span v-else>{{ source.sourceTitle }}</span> · 原文保留不变
        </span>
      </div>

      <div v-if="legacyDraftAvailable" class="task-soft-strip source-note">
        <i class="ri-history-line" aria-hidden="true"></i>
        <span class="strip-text">旧版草稿仍保存在此浏览器，因缺少账号标识未自动加载。</span>
        <div class="strip-actions">
          <button type="button" class="strip-btn strip-btn--primary" :disabled="!!title || !!desc || !!pendingTaskId" @click="restoreLegacyDraft">
            恢复旧版草稿
          </button>
        </div>
      </div>

      <div v-if="taskSaved" class="task-soft-strip" role="status">
        <i class="ri-information-line" aria-hidden="true"></i>
        <span class="strip-text">任务已保存，可调整标签后重试同步，其他属性可在任务详情中修改。</span>
      </div>

      <div class="task-attr-section">
        <div class="task-attr-bar" role="toolbar" aria-label="任务属性">
          <button
            type="button"
            class="task-pill"
            :class="{ 'is-active': !!project, 'is-open': attrPanelOpen && activeAttrSection === 'project' }"
            :aria-expanded="attrPanelOpen && activeAttrSection === 'project'"
            title="所属项目 / 清单"
            @click="toggleAttrSection('project')"
          >
            <i :class="project ? 'ri-folder-3-line' : 'ri-inbox-line'" aria-hidden="true"></i>
            <span class="task-pill-text">{{ projectPillLabel }}</span>
          </button>

          <button
            type="button"
            class="task-pill"
            :class="{ 'is-active': !!capture.due, 'is-open': attrPanelOpen && activeAttrSection === 'due' }"
            :aria-expanded="attrPanelOpen && activeAttrSection === 'due'"
            title="截止日期"
            @click="toggleAttrSection('due')"
          >
            <i class="ri-calendar-event-line" aria-hidden="true"></i>
            <span class="task-pill-text">{{ duePillLabel }}</span>
          </button>

          <button
            type="button"
            class="task-pill"
            :class="[`is-pr-${pr.toLowerCase()}`, { 'is-open': attrPanelOpen && activeAttrSection === 'priority' }]"
            :aria-expanded="attrPanelOpen && activeAttrSection === 'priority'"
            title="优先级"
            @click="toggleAttrSection('priority')"
          >
            <i class="ri-flag-fill" aria-hidden="true"></i>
            <span class="task-pill-text">{{ pr }}</span>
          </button>

          <button
            type="button"
            class="task-pill"
            :class="{ 'is-active': hasSchedule, 'is-open': attrPanelOpen && activeAttrSection === 'schedule' }"
            :aria-expanded="attrPanelOpen && activeAttrSection === 'schedule'"
            title="执行日期与时段"
            @click="toggleAttrSection('schedule')"
          >
            <i class="ri-time-line" aria-hidden="true"></i>
            <span class="task-pill-text">{{ schedulePillLabel }}</span>
          </button>

          <button
            type="button"
            class="task-pill"
            :class="{
              'is-active': workItemType !== 'task' || tagList.length > 0,
              'is-open': attrPanelOpen && activeAttrSection === 'more',
            }"
            :aria-expanded="attrPanelOpen && activeAttrSection === 'more'"
            title="工作项类型与标签"
            @click="toggleAttrSection('more')"
          >
            <i class="ri-price-tag-3-line" aria-hidden="true"></i>
            <span class="task-pill-text">{{ morePillLabel }}</span>
          </button>
        </div>

        <div v-if="tagList.length" class="task-tags-row">
          <TaskLabelChip
            v-for="tag in tagList"
            :key="tag"
            :tag="tag"
            removable
            :disabled="createState === 'submitting'"
            @remove="removeTag(tag)"
          />
        </div>

        <details
          ref="attrDetailsRef"
          class="task-attr-details"
          :open="attrPanelOpen"
          @toggle="onAttrDetailsToggle"
        >
          <summary class="sr-only">清单、日期、优先级与排期</summary>
          <div class="task-attr-panel">
            <div class="task-quick-due-row">
              <span class="task-quick-due-label">快捷截止</span>
              <button
                type="button"
                class="task-mini-chip"
                :class="{ 'is-selected': capture.due === dueDate('今天') }"
                :disabled="fieldsDisabled"
                @click="setQuickDue('今天')"
              >
                今天
              </button>
              <button
                type="button"
                class="task-mini-chip"
                :class="{ 'is-selected': capture.due === dueDate('明天') }"
                :disabled="fieldsDisabled"
                @click="setQuickDue('明天')"
              >
                明天
              </button>
              <button
                type="button"
                class="task-mini-chip"
                :class="{ 'is-selected': capture.due === dueDate('下周一') }"
                :disabled="fieldsDisabled"
                @click="setQuickDue('下周一')"
              >
                下周一
              </button>
              <button
                v-if="capture.due"
                type="button"
                class="task-mini-chip task-mini-chip--clear"
                :disabled="fieldsDisabled"
                @click="setQuickDue('')"
              >
                清除
              </button>
              <button
                type="button"
                class="task-mini-chip task-mini-chip--collapse"
                aria-label="收起属性面板"
                @click="collapseAttrPanel"
              >
                收起
              </button>
            </div>

            <div class="task-attr-grid">
              <label class="task-attr-field">
                <span>所属清单</span>
                <select
                  ref="projectSelectRef"
                  aria-label="所属清单"
                  :value="capture.project"
                  :disabled="fieldsDisabled"
                  @input="updateCapture('project', $event)"
                >
                  <option value="">收集箱</option>
                  <option v-if="unavailableProject" :value="capture.project">当前清单暂不可用</option>
                  <option v-for="p in openProjects" :key="p.id" :value="p.id">{{ p.name }}</option>
                </select>
              </label>

              <label class="task-attr-field">
                <span>优先级</span>
                <select
                  ref="prioritySelectRef"
                  aria-label="优先级"
                  :value="capture.pr"
                  :disabled="fieldsDisabled"
                  @input="updateCapture('pr', $event)"
                >
                  <option v-for="level in ['P0', 'P1', 'P2', 'P3']" :key="level" :value="level">
                    {{ level }}
                  </option>
                </select>
              </label>

              <label class="task-attr-field">
                <span>截止日期</span>
                <input
                  ref="dueInputRef"
                  aria-label="截止日期"
                  type="date"
                  :value="capture.due"
                  :disabled="fieldsDisabled"
                  @input="updateCapture('due', $event)"
                />
              </label>

              <label class="task-attr-field">
                <span>执行日期</span>
                <input
                  ref="startInputRef"
                  aria-label="执行日期"
                  type="date"
                  :value="capture.start"
                  :disabled="fieldsDisabled || !!capture.startAt"
                  @input="updateCapture('start', $event)"
                />
              </label>

              <label class="task-attr-field">
                <span>开始时间</span>
                <input
                  aria-label="开始时间"
                  type="datetime-local"
                  :value="capture.startAt"
                  :disabled="fieldsDisabled"
                  @input="updateCapture('startAt', $event)"
                />
              </label>

              <label class="task-attr-field">
                <span>结束时间</span>
                <input
                  aria-label="结束时间"
                  type="datetime-local"
                  :value="capture.endAt"
                  :disabled="fieldsDisabled"
                  @input="updateCapture('endAt', $event)"
                />
              </label>

              <label class="task-attr-field">
                <span>工作项类型</span>
                <select
                  v-model="workItemType"
                  aria-label="工作项类型"
                  :disabled="fieldsDisabled"
                >
                  <option value="requirement">需求</option>
                  <option value="task">任务</option>
                  <option value="bug">缺陷</option>
                </select>
              </label>

              <label class="task-attr-field">
                <span>标签</span>
                <input
                  ref="tagsInputRef"
                  :value="capture.tags"
                  placeholder="用逗号分隔"
                  :disabled="createState === 'submitting'"
                  maxlength="820"
                  @input="updateCapture('tags', $event)"
                />
              </label>
            </div>

            <p class="task-attr-footnote">执行安排与截止日期独立，按上海时间记录。</p>
          </div>
        </details>
      </div>
    </div>

    <div class="foot">
      <span v-if="createState === 'error'" class="create-error" role="alert">
        <i class="ri-error-warning-line" aria-hidden="true"></i>
        {{ taskSaved ? '任务已保存，标签尚未同步，请重试' : data.taskSaveError(pendingTaskId ?? '') || '保存尚未确认，输入仍保留在当前窗口' }}
      </span>
      <span v-else-if="draftState === 'error'" class="draft-state" role="alert">
        草稿未能写入本机，请保持弹窗打开。
        <button type="button" class="draft-retry-btn" @click="saveDraft">重试</button>
      </span>
      <span v-else class="draft-state">
        <i :class="draftState === 'saving' ? 'ri-time-line' : 'ri-checkbox-circle-line'" aria-hidden="true"></i>
        {{ draftState === 'saving' ? '正在保存草稿' : '草稿已保存' }}
      </span>
      <div class="spacer"></div>
      <button type="button" class="btn-ghost" :disabled="createState === 'submitting'" @click="requestClose">
        收起
      </button>
      <button
        type="button"
        class="btn-primary"
        :title="`快捷提交 (${submitShortcutLabel})`"
        :disabled="!title.trim() || createState === 'submitting'"
        @click="create"
      >
        <i v-if="createState === 'submitting'" class="ri-time-line" aria-hidden="true"></i>
        <template v-if="createState === 'submitting'">
          {{ taskSaved ? '保存标签中…' : '正在创建' }}
        </template>
        <template v-else-if="taskSaved">重试标签</template>
        <template v-else-if="createState === 'error'">重试创建</template>
        <template v-else>
          <span>创建任务</span>
          <kbd class="task-kbd" aria-hidden="true">{{ submitShortcutLabel }}</kbd>
        </template>
      </button>
    </div>
  </div>
</template>

<style scoped>
.modal {
  position: fixed;
  top: 64px;
  left: auto;
  right: 16px;
  box-sizing: border-box;
  width: min(500px, calc(100vw - 24px));
  max-height: calc(100dvh - 80px);
  display: flex;
  flex-direction: column;
  overflow: hidden;
  background: var(--wao-bg-card);
  border-radius: var(--wao-radius-modal);
  z-index: var(--wao-z-dropdown);
  border: 1px solid var(--wao-line);
  box-shadow: var(--wao-shadow-modal);
  color: var(--wao-text);
  padding: 0;
}

.head {
  display: flex;
  align-items: center;
  flex: none;
  padding: var(--wao-space-2) var(--wao-space-2) 6px 18px;
}

.title {
  font-size: var(--wao-font-section);
  font-weight: var(--wao-weight-heading);
  line-height: var(--wao-line-heading);
  color: var(--wao-text);
}

.spacer {
  flex: 1;
}

.close {
  width: 30px;
  height: 30px;
  border: 0;
  background: transparent;
  border-radius: var(--wao-radius-control);
  cursor: pointer;
  color: var(--wao-text-3);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: var(--wao-font-section);
  transition:
    background-color 0.14s ease,
    color 0.14s ease;
}

.close:hover:not(:disabled) {
  background: var(--wao-bg-hover);
  color: var(--wao-text);
}

.close:disabled {
  cursor: wait;
  opacity: 0.45;
}

.modal-body {
  min-height: 0;
  overflow-y: auto;
  padding: 4px 18px var(--wao-space-2);
  display: flex;
  flex-direction: column;
  gap: 12px;
  scrollbar-width: thin;
  scrollbar-color: transparent transparent;
}

.modal-body:hover {
  scrollbar-color: var(--wao-line-strong) transparent;
}

/* 绝对主角：无套娃的标题 + 描述书写区 */
.task-hero {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.title-input {
  box-sizing: border-box;
  width: 100%;
  padding: 6px 2px 10px;
  border: 0;
  border-bottom: 1px solid var(--wao-divider);
  border-radius: 0;
  font-family: inherit;
  font-size: var(--wao-font-card-title);
  font-weight: var(--wao-weight-heading);
  line-height: var(--wao-line-heading);
  background: transparent;
  color: var(--wao-text);
  outline: none;
  transition: border-color 0.14s ease;
}

.title-input::placeholder {
  color: var(--wao-text-3);
  font-weight: var(--wao-weight-body);
}

.title-input:focus {
  border-bottom-color: var(--wao-primary);
}

.title-input:disabled {
  opacity: 0.65;
}

.desc-wrap {
  margin-top: 2px;
}

.desc-wrap :deep(.md-editor-wrap.block-controls) {
  margin-inline-start: 0;
}

.desc-wrap :deep(.block-controls .md-body) {
  padding-inline-start: 2px;
}

.desc-wrap :deep(.block-drag-handle) {
  display: none;
}

/* 1 层柔和浅底轻条（待插入截图 / 来源 / 识别排期 / 旧草稿） */
.task-soft-strip {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--wao-space-1);
  padding: 8px 12px;
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-sub);
  color: var(--wao-text-2);
  font-size: var(--wao-font-caption);
  line-height: 1.5;
  overflow-wrap: anywhere;
}

.task-soft-strip--accent {
  background: var(--wao-bg-sub);
  border-color: var(--wao-line-control);
  color: var(--wao-text);
}

.task-soft-strip > i {
  flex-shrink: 0;
  font-size: var(--wao-font-body);
  color: var(--wao-text-2);
}

.strip-text {
  flex: 1 1 180px;
  min-width: 0;
}

.strip-text a {
  color: var(--wao-primary-text);
  text-decoration: none;
}

.strip-text a:hover {
  text-decoration: underline;
}

.strip-actions {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
  margin-left: auto;
}

.strip-btn {
  padding: 3px 9px;
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-card);
  color: var(--wao-text-2);
  font: inherit;
  font-size: var(--wao-font-caption);
  cursor: pointer;
  transition:
    background-color 0.12s ease,
    border-color 0.12s ease,
    color 0.12s ease;
}

.strip-btn:hover:not(:disabled) {
  background: var(--wao-bg-hover);
  border-color: var(--wao-line-strong);
  color: var(--wao-text);
}

.strip-btn--primary {
  background: var(--wao-bg-card);
  border-color: var(--wao-line-strong);
  color: var(--wao-text);
  font-weight: var(--wao-weight-heading);
}

.strip-btn--primary:hover:not(:disabled) {
  background: var(--wao-bg-hover-2);
}

.strip-btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

/* 紧凑底栏属性胶囊与按需展开 1 层轻面板 */
.task-attr-section {
  display: flex;
  flex-direction: column;
  gap: var(--wao-space-1);
}

.task-attr-bar {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
}

.task-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  max-width: 100%;
  height: 28px;
  padding: 0 10px;
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-pill);
  background: var(--wao-bg-sub);
  color: var(--wao-text-2);
  font-family: inherit;
  font-size: var(--wao-font-caption);
  line-height: 1.3;
  cursor: pointer;
  transition:
    background-color 0.14s ease,
    border-color 0.14s ease,
    color 0.14s ease,
    box-shadow 0.14s ease;
}

.task-pill:hover {
  background: var(--wao-bg-hover);
  border-color: var(--wao-line-strong);
  color: var(--wao-text);
}

.task-pill.is-active {
  background: var(--wao-bg-card);
  border-color: var(--wao-line-strong);
  color: var(--wao-text);
  font-weight: var(--wao-weight-heading);
}

.task-pill.is-pr-p0,
.task-pill.is-pr-p1,
.task-pill.is-pr-p2 {
  background: var(--wao-bg-sub);
  border-color: var(--wao-line-control);
  color: var(--wao-text);
  font-weight: var(--wao-weight-heading);
}

.task-pill.is-pr-p3 {
  background: var(--wao-bg-sub);
  border-color: var(--wao-line-control);
  color: var(--wao-text-2);
}

.task-pill.is-pr-p0 > i {
  color: var(--wao-p0);
}

.task-pill.is-pr-p1 > i {
  color: var(--wao-p1);
}

.task-pill.is-pr-p2 > i {
  color: var(--wao-p2);
}

.task-pill.is-pr-p3 > i {
  color: var(--wao-p3);
}

.task-pill.is-open {
  background: var(--wao-bg-card);
  border-color: var(--wao-line-strong);
  color: var(--wao-text);
  box-shadow: var(--wao-focus-ring);
}

.task-pill > i {
  flex-shrink: 0;
  font-size: var(--wao-font-help);
}

.task-pill-text {
  max-width: 132px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.task-tags-row {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.task-attr-details {
  margin: 0;
}

.sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: -1px;
  overflow: hidden;
  clip: rect(0, 0, 0, 0);
  white-space: nowrap;
  border: 0;
}

.task-attr-panel {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px 12px;
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-card);
  background: var(--wao-bg-sub);
}

.task-quick-due-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
}

.task-quick-due-label {
  font-size: var(--wao-font-caption);
  color: var(--wao-text-3);
  margin-right: 2px;
}

.task-mini-chip {
  height: 24px;
  padding: 0 9px;
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-pill);
  background: var(--wao-bg-card);
  color: var(--wao-text-2);
  font-family: inherit;
  font-size: var(--wao-font-caption);
  white-space: nowrap;
  cursor: pointer;
  transition:
    background-color 0.12s ease,
    border-color 0.12s ease,
    color 0.12s ease;
}

.task-mini-chip:hover:not(:disabled) {
  background: var(--wao-bg-hover);
  border-color: var(--wao-line-strong);
  color: var(--wao-text);
}

.task-mini-chip.is-selected {
  background: var(--wao-bg-hover-2);
  border-color: var(--wao-line-strong);
  color: var(--wao-text);
  font-weight: var(--wao-weight-heading);
}

.task-mini-chip--clear {
  border-color: transparent;
  background: transparent;
  color: var(--wao-text-3);
}

.task-mini-chip--collapse {
  margin-left: auto;
  flex-shrink: 0;
  border-color: transparent;
  background: transparent;
  color: var(--wao-text-3);
}

.task-mini-chip:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.task-attr-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--wao-space-1);
}

.task-attr-field {
  display: grid;
  gap: 4px;
  min-width: 0;
  font-size: var(--wao-font-caption);
  color: var(--wao-text-3);
}

.task-attr-field input,
.task-attr-field select {
  box-sizing: border-box;
  width: 100%;
  min-width: 0;
  height: 32px;
  padding: 0 8px;
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-card);
  color: var(--wao-text);
  font-family: inherit;
  font-size: var(--wao-font-help);
  outline: none;
  transition:
    border-color 0.14s ease,
    box-shadow 0.14s ease;
}

.task-attr-field select {
  padding-right: 28px;
}

:global(html[data-theme='dark']) .task-attr-field input[type='date'],
:global(html[data-theme='dark']) .task-attr-field input[type='datetime-local'],
:global(html[data-theme='dark']) .task-attr-field select {
  color-scheme: dark;
}

.task-attr-field input::-webkit-calendar-picker-indicator {
  opacity: 0.85;
  cursor: pointer;
}

.task-attr-field input:focus,
.task-attr-field select:focus {
  border-color: var(--wao-primary);
  box-shadow: var(--wao-focus-ring);
}

.task-attr-field input:disabled,
.task-attr-field select:disabled {
  opacity: 0.58;
  cursor: not-allowed;
}

.task-attr-footnote {
  margin: 0;
  font-size: var(--wao-font-caption);
  color: var(--wao-text-3);
  line-height: 1.4;
}

/* 底栏 */
.foot {
  flex: none;
  margin-top: 0;
  display: flex;
  align-items: center;
  gap: 10px;
  min-height: 54px;
  padding: 10px 18px;
  border-top: 1px solid var(--wao-divider);
  background: var(--wao-bg-card);
}

.foot .create-error,
.foot .draft-state {
  min-width: 0;
  overflow-wrap: anywhere;
}

.draft-state {
  font-size: var(--wao-font-caption);
  color: var(--wao-success-strong);
  display: inline-flex;
  align-items: center;
  gap: 5px;
}

.draft-retry-btn {
  padding: 2px 8px;
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-card);
  color: var(--wao-text);
  font: inherit;
  cursor: pointer;
}

.create-error {
  color: var(--wao-danger-strong);
  font-size: var(--wao-font-help);
  display: inline-flex;
  align-items: center;
  gap: 5px;
}

.btn-ghost {
  height: 34px;
  padding: 0 14px;
  border: 1px solid var(--wao-line-control);
  background: var(--wao-bg-card);
  color: var(--wao-text-2);
  border-radius: var(--wao-radius-control);
  font-family: inherit;
  font-size: var(--wao-font-body);
  cursor: pointer;
  white-space: nowrap;
  transition:
    background-color 0.14s ease,
    border-color 0.14s ease,
    color 0.14s ease;
}

.btn-ghost:hover:not(:disabled) {
  background: var(--wao-bg-hover);
  border-color: var(--wao-line-strong);
  color: var(--wao-text);
}

.btn-primary {
  height: 34px;
  padding: 0 14px;
  background: var(--wao-primary);
  color: var(--wao-on-primary);
  border: 0;
  border-radius: var(--wao-radius-control);
  font-family: inherit;
  font-size: var(--wao-font-body);
  font-weight: var(--wao-weight-heading);
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  white-space: nowrap;
  transition: background-color 0.14s ease;
}

.btn-ghost:disabled,
.btn-primary:disabled {
  cursor: not-allowed;
  opacity: 0.58;
}

.btn-primary:hover:not(:disabled) {
  background: var(--wao-primary-hover);
}

.task-kbd {
  padding: 1px 5px;
  border-radius: var(--wao-radius-checkbox);
  border: 1px solid var(--wao-kbd-border);
  background: transparent;
  color: currentColor;
  font-family: var(--wao-font-mono);
  font-size: var(--wao-font-caption);
  line-height: 1.3;
}

:focus-visible {
  outline: 2px solid var(--wao-primary);
  outline-offset: 2px;
}

/* 与快速小记一致：窄屏留出边距，内容区滚动，操作区保持可见。 */
@media (max-width: 760px) {
  .modal {
    top: 12px;
    right: 12px;
    max-height: calc(100dvh - 24px);
  }

  .close {
    width: 44px;
    height: 44px;
  }

  .head {
    padding: 12px 14px 6px;
  }

  .modal-body {
    padding: 4px 14px 16px;
  }

  .title-input {
    font-size: var(--wao-font-card-title);
  }

  .task-attr-grid {
    grid-template-columns: minmax(0, 1fr);
  }

  .foot {
    flex-wrap: wrap;
    gap: var(--wao-space-1);
    padding: 10px 14px calc(10px + env(safe-area-inset-bottom));
  }

  .foot .spacer {
    display: none;
  }

  .draft-state,
  .create-error {
    width: 100%;
  }

  .btn-ghost,
  .btn-primary {
    flex: 1;
    height: 44px;
    font-size: var(--wao-font-body);
  }

  .task-kbd {
    display: none;
  }
}

@media (pointer: coarse) {
  .task-pill,
  .task-attr-field input,
  .task-attr-field select {
    min-height: 36px;
  }
}
</style>
