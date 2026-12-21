<script setup lang="ts">
import { vDialogFocus } from '@/utils/dialogFocus'
import { useOverlayDismiss } from '@/composables/overlayDismiss'
import { computed, defineAsyncComponent, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import { useDataStore } from '@/stores/data'
import { useSessionStore } from '@/stores/session'
import { useUiStore } from '@/stores/ui'
import TaskHashLabels from '@/components/task/TaskHashLabels.vue'
import TaskCaptureFields from '@/components/task/TaskCaptureFields.vue'
import { capturePayload } from '@/utils/taskCapture'
import { useTaskLabelsStore } from '@/stores/taskLabels'
import { todayIso } from '@/utils/time'
import { toast } from '@/composables/toast'
// 异步加载，理由同 TaskDrawer：ProseMirror 不进首屏包。
const MarkdownEditor = defineAsyncComponent(() => import('@/components/ui/MarkdownEditor.vue'))
import type { Priority, WorkItemType } from '@/types'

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
  const d = new Date(`${todayIso()}T00:00:00`)
  const dow = d.getDay() || 7
  if (label === '明天') d.setDate(d.getDate() + 1)
  else if (label === '周日') d.setDate(d.getDate() + (7 - dow))
  else if (label === '下周一') d.setDate(d.getDate() + (8 - dow))
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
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
const dueOptions = computed(() => (ui.modalDue ? [ui.modalDue, ...QUICK_DUES] : QUICK_DUES))
const scheduleMode = ref<'deadline' | 'date' | 'range'>(
  ui.modalStartAt ? 'range' : ui.modalScheduleDate ? 'date' : draft.scheduleMode || 'deadline',
)
const start = ref(ui.modalScheduleDate || draft.start || '')
const startAt = ref(ui.modalStartAt || draft.startAt || '')
const endAt = ref(ui.modalEndAt || draft.endAt || '')
const taskSaved=ref(!!draft.taskSaved)
const titleInput = ref<HTMLInputElement>()
const tags=ref(draft.tags??'')
const labels=useTaskLabelsStore()
const capture=computed({get:()=>({project:project.value,pr:pr.value,due:dueDate(due.value),start:scheduleMode.value==='date'?start.value:'',startAt:scheduleMode.value==='range'?startAt.value:'',endAt:scheduleMode.value==='range'?endAt.value:'',tags:tags.value}),set:v=>{project.value=v.project;pr.value=v.pr;due.value=v.due;start.value=v.start;startAt.value=v.startAt;endAt.value=v.endAt;tags.value=v.tags;scheduleMode.value=v.startAt?'range':v.start?'date':'deadline'}})
const desc = ref(draft.desc ?? source?.desc ?? '')
const draftState = ref<'saving' | 'saved' | 'error'>('saved')
const createState = ref<'idle' | 'submitting' | 'error'>('idle')
const pendingTaskId = ref<string | null>(draft.pendingTaskId ?? null)
let createGeneration = 0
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
      taskSaved:taskSaved.value, tags:tags.value, title: title.value, project: project.value, owner: owner.value,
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

onBeforeUnmount(() => { createGeneration++; if (draftTimer) clearTimeout(draftTimer); ui.taskComposerLocked = false })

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
  try { capturePayload(capture.value) } catch(e) { toast(e instanceof Error?e.message:'属性无效','ri-error-warning-line'); return }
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
  taskSaved.value=true;saveDraft()
  if((tags.value.trim() || retryingLabels) && createdId) { try { if(!labels.ready)await labels.load();if(!active())return;if(!labels.ready)throw new Error('标签读取失败');await labels.save({...labels.get(createdId),tags:[...new Set(tags.value.split(/[,，]/).map(t=>t.trim()).filter(Boolean))]});if(!active())return } catch { if(!active())return;createState.value='error';toast('任务已保存，标签未保存，请重试','ri-error-warning-line');return } }
  try { localStorage.removeItem(DRAFT_KEY) } catch { /* 服务器已确认保存，不阻止关闭表单。 */ }
  ui.taskComposerLocked = false
  ui.closeModal()
  if (createdId && ui.modalOpenTaskAfterCreate) ui.openTask(createdId)
  toast(`任务「${name}」已创建`, 'ri-checkbox-circle-fill')
  ui.celebrate()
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
  <div v-dialog-focus class="modal task quick-task-popover" role="dialog" :aria-label="source ? '添加到待办' : '新建任务'">
    <div class="head">
      <div class="title">{{ source ? '添加到待办' : '新建任务' }}</div>
      <div class="spacer"></div>
      <button class="close" type="button" aria-label="收起任务，保留草稿" :disabled="createState === 'submitting'" @click="requestClose"><i class="ri-close-line"></i></button>
    </div>
    <div class="modal-body">
    <input
      ref="titleInput" v-model="title"
      class="title-input"
      enterkeyhint="done"
      placeholder="要完成什么？例如：整理证件盒"
      @keydown.enter.prevent="!$event.isComposing && create()" :disabled="taskSaved || createState==='submitting'" aria-label="任务名称"
    />
    <TaskHashLabels :anchor="titleInput" v-model:tags="tags" :disabled="taskSaved || createState==='submitting'" />
    <p v-if="legacyDraftAvailable" class="source-note">旧版草稿仍保存在此浏览器，因缺少账号标识未自动加载。
      <button type="button" :disabled="!!title || !!desc || !!pendingTaskId" @click="restoreLegacyDraft">恢复旧版草稿</button>
    </p>

    <p v-if="source" class="source-note">来自：<a v-if="source.sourceUrl" :href="source.sourceUrl" target="_blank" rel="noopener noreferrer">{{ source.sourceTitle }}</a><span v-else>{{ source.sourceTitle }}</span>。原文保留不变。</p>
    <label class="meta-field type-field"><span>类型</span><select v-model="workItemType" aria-label="工作项类型" class="compact-select" :disabled="taskSaved || createState==='submitting'"><option value="requirement">需求</option><option value="task">任务</option><option value="bug">缺陷</option></select></label>
    <TaskCaptureFields :projects="openProjects" v-model="capture" :saved="taskSaved" :title="title" :disabled="createState==='submitting'" @title="title=$event" />
    <div class="label">描述 <span class="label-hint">敲 ## 变标题、- 变列表；粘贴或拖入的截图会插在光标处</span></div>
    <div class="desc-wrap">
      <div v-if="pendingShot" class="source-note">
        待插入截图 · {{ Math.ceil(pendingShot.size / 1024) }} KB
        <button type="button" :disabled="!descriptionEditor" @click="insertPendingShot">上传并插入描述</button>
        <button type="button" @click="pendingShot = undefined">移除</button>
      </div>
      <MarkdownEditor
        ref="descriptionEditor"
        v-model="desc"
        :readonly="taskSaved || createState==='submitting'"
        advanced compact bare hide-toolbar allow-h1 disable-selection-menu
        placeholder="添加描述，输入 / 插入内容"
        :min-height="110"
        @upload-image="onUploadImage"
      />
    </div>
    </div>

    <div class="foot">
      <span v-if="createState === 'error'" class="create-error" role="alert"><i class="ri-error-warning-line"></i>{{ taskSaved ? '任务已保存，标签尚未同步，请重试' : data.taskSaveError(pendingTaskId ?? '') || '保存尚未确认，输入仍保留在当前窗口' }}</span>
      <span v-else-if="draftState === 'error'" class="draft-state" role="alert">草稿未能写入本机，请保持弹窗打开。<button type="button" @click="saveDraft">重试</button></span>
      <span v-else class="draft-state"><i :class="draftState === 'saving' ? 'ri-loader-4-line spin' : 'ri-checkbox-circle-line'"></i>{{ draftState === 'saving' ? '正在保存草稿' : '草稿已保存' }}</span>
      <div class="spacer"></div>
      <button class="btn-ghost" :disabled="createState === 'submitting'" @click="requestClose">收起</button>
      <button class="btn-primary" :disabled="!title.trim() || createState === 'submitting'" @click="create">
        <i v-if="createState === 'submitting'" class="ri-loader-4-line spin"></i>
        {{ createState === 'submitting' ? (taskSaved ? '保存标签中…' : '正在创建') : taskSaved ? '重试标签' : createState === 'error' ? '重试创建' : '创建任务' }}
      </button>
    </div>
  </div>
</template>

<style scoped>
.meta-row { display: flex; gap: 8px; align-items: end; margin-top: 12px; }
.meta-field { display: grid; gap: 5px; min-width: 0; flex: 1; color: var(--wao-text-3); font-size: var(--wao-font-caption); }
.type-field { flex: 0 0 110px; }
.schedule-details { margin-top: 12px; padding: 9px 10px; border: 1px solid var(--wao-line-control); border-radius: 8px; }
.schedule-details summary { display: flex; align-items: center; gap: 7px; color: var(--wao-text-2); font-size: var(--wao-font-help); cursor: pointer; list-style: none; }
.schedule-details summary::-webkit-details-marker { display: none; }
.schedule-details summary span { margin-left: auto; color: var(--wao-text-faint); }
.compact-select { width: 100%; min-width: 0; padding: 8px; border: 1px solid var(--wao-line); border-radius: 8px; background: var(--wao-bg-card); color: var(--wao-text); }
.source-note { margin: 8px 0 14px; font-size: var(--wao-font-caption); line-height: 1.6; color: var(--wao-text-weak); overflow-wrap: anywhere; }
.source-note a { color: var(--wao-primary-text); }
.modal {
  position: fixed;
  top: 64px;
  left: auto;
  right: 16px;
  box-sizing: border-box;
  width: min(460px, calc(100vw - 24px));
  max-height: calc(100dvh - 80px);
  display: flex;
  flex-direction: column;
  overflow: hidden;
  background: var(--wao-bg-card);
  border-radius: 14px;
  z-index: 1100;
  border: 1px solid var(--wao-line-control);
  box-shadow: var(--wao-shadow-modal);
  padding: 0;
}
.modal-body { min-height: 0; overflow-y: auto; padding: 0 14px 14px; }
.spacer {
  flex: 1;
}
.head {
  display: flex;
  align-items: center;
  flex: none;
  padding: 14px 14px 8px;
}
.title {
  font-size: var(--wao-font-card-title);
  font-weight: 700;
}
.close {
  width: 28px;
  height: 28px;
  border: none;
  background: none;
  border-radius: 7px;
  cursor: pointer;
  color: var(--wao-text-3);
  display: flex;
  align-items: center;
  justify-content: center;
}
.close:hover {
  background: var(--wao-bg-hover-2);
}
.close:disabled { cursor: wait; opacity: .45; }
.close i {
  font-size: 16px;
}
.title-input {
  margin-top: 14px;
  width: 100%;
  height: 40px;
  border: 1px solid var(--wao-line-control);
  border-radius: 9px;
  padding: 0 12px;
  font-size: var(--wao-font-body);
  background: var(--wao-bg-card);
  color: var(--wao-text);
  outline: none;
}
.title-input:focus {
  border-color: var(--wao-primary);
  box-shadow: 0 0 0 3px rgba(67, 88, 214, 0.12);
}
.label {
  margin-top: 14px;
  font-size: var(--wao-font-help);
  color: var(--wao-text-3);
}
.label-hint {
  margin-left: 6px;
  color: var(--wao-text-faint);
}
.desc-wrap {
  margin-top: 6px;
}
.img-grid {
  margin-top: 8px;
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(84px, 1fr));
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
.add-img {
  margin-top: 8px;
  height: 30px;
  padding: 0 12px;
  border: 1px dashed var(--wao-line-strong);
  background: none;
  border-radius: 8px;
  font-size: var(--wao-font-body);
  color: var(--wao-text-3);
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.add-img:hover {
  border-color: var(--wao-primary);
  color: var(--wao-primary-text);
}
.add-img i {
  font-size: 15px;
}
.pills {
  margin-top: 6px;
  display: flex;
  gap: 7px;
  flex-wrap: wrap;
}
.schedule-switch {
  display: inline-flex;
  margin-top: 6px;
  padding: 2px;
  border: 1px solid var(--wao-line-control);
  border-radius: 8px;
}
.schedule-switch button {
  height: 27px;
  padding: 0 11px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--wao-text-3);
  cursor: pointer;
}
.schedule-switch button.on { background: var(--wao-primary); color: #fff; }
.range-fields { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; margin-top: 8px; }
.range-fields label { display: grid; gap: 4px; font-size: var(--wao-font-help); color: var(--wao-text-3); }
.range-fields input {
  height: 36px;
  border: 1px solid var(--wao-line-control);
  border-radius: 8px;
  padding: 0 8px;
  color: var(--wao-text);
  background: var(--wao-bg-card);
}
.pill {
  height: 28px;
  padding: 0 11px;
  border: 1px solid var(--wao-line-control);
  background: var(--wao-bg-card);
  color: var(--wao-text-3);
  border-radius: 999px;
  font-size: var(--wao-font-caption);
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.pill.on {
  background: var(--wao-primary-soft);
  color: var(--wao-primary-text);
  border-color: #c7d0f1;
}
.pill .dot {
  width: 6px;
  height: 6px;
  border-radius: 2px;
}
.two-col {
  margin-top: 14px;
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 14px;
}
.seg-row {
  margin-top: 6px;
  display: flex;
  gap: 7px;
}
.seg {
  height: 30px;
  padding: 0 10px;
  border: 1px solid var(--wao-line-control);
  background: var(--wao-bg-card);
  color: var(--wao-text-3);
  border-radius: 8px;
  font-size: var(--wao-font-body);
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.seg.on {
  background: var(--wao-primary-soft);
  color: var(--wao-primary-text);
  border-color: #c7d0f1;
}
.seg.pr {
  font-size: var(--wao-font-caption);
}
.av {
  width: 18px;
  height: 18px;
  border-radius: 50%;
  background: #ccc;
  color: #fff;
  font-size: 9.5px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}
.foot {
  flex: none;
  margin-top: 0;
  display: flex;
  align-items: center;
  gap: 10px;
  min-height: 64px;
  padding: 10px 14px;
  border-top: 1px solid var(--wao-divider);
  background: var(--wao-bg-card);
}
.foot .create-error, .foot .draft-state { min-width: 0; overflow-wrap: anywhere; }
.draft-state {
  font-size: var(--wao-font-caption);
  color: var(--wao-success-strong);
  display: inline-flex;
  align-items: center;
  gap: 5px;
}
.create-error {
  color: var(--wao-danger);
  font-size: var(--wao-font-help);
  display: inline-flex;
  align-items: center;
  gap: 5px;
}
.spin {
  animation: waoSpin 0.9s linear infinite;
}
@keyframes waoSpin {
  to { transform: rotate(360deg); }
}
.btn-ghost {
  height: 34px;
  padding: 0 14px;
  border: 1px solid var(--wao-line-strong);
  background: var(--wao-bg-card);
  color: var(--wao-text-2);
  border-radius: 8px;
  font-size: var(--wao-font-body);
  cursor: pointer;
}
.btn-ghost:hover {
  background: var(--wao-bg-hover);
}
.btn-primary {
  height: 34px;
  padding: 0 16px;
  background: var(--wao-primary);
  color: #fff;
  border: none;
  border-radius: 8px;
  font-size: var(--wao-font-body);
  font-weight: 500;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
}
.btn-ghost:disabled,
.btn-primary:disabled { cursor: not-allowed; opacity: .58; }
.btn-primary:hover:not(:disabled) {
  background: var(--wao-primary-hover);
}
/* 与快速小记一致：窄屏留出边距，内容区滚动，操作区保持可见。 */
@media (max-width: 760px) {
  .modal {
    top: 12px;
    right: 12px;
    max-height: calc(100dvh - 24px);
  }
  .close { width: 44px; height: 44px; }
  .head {
    background: var(--wao-bg-card);
    padding: 14px 14px 8px;
  }
  .modal-body { padding: 0 14px 18px; }
  .type-field { flex-basis: 94px; }
  /* 16px 是 iOS Safari 不自动放大页面的下限，比美观重要 */
  .title-input {
    height: 46px;
    font-size: var(--wao-font-card-title);
  }
  .pill,
  .seg {
    height: 34px;
  }
  .range-fields { grid-template-columns: 1fr; }
  .foot {
    flex-wrap: wrap;
    gap: 8px;
    padding: 10px 14px calc(10px + env(safe-area-inset-bottom));
    background: var(--wao-bg-card);
    border-top: 1px solid var(--wao-divider);
  }
  .foot .spacer { display: none; }
  .draft-state,
  .create-error { width: 100%; }
  .btn-ghost,
  .btn-primary { flex: 1; height: 44px; font-size: var(--wao-font-body); }
}
</style>
