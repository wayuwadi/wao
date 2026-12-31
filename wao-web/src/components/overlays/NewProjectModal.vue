<script setup lang="ts">
import { vDialogFocus } from '@/utils/dialogFocus'
import { useOverlayDismiss } from '@/composables/overlayDismiss'
import { ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { useDataStore } from '@/stores/data'
import { useUiStore } from '@/stores/ui'
import { useProjectListLayoutStore } from '@/stores/projectListLayout'
import { toast } from '@/composables/toast'
import { onBeforeUnmount } from 'vue'
import { useSessionStore } from '@/stores/session'

const data = useDataStore()
const ui = useUiStore()
const projectLayout = useProjectListLayoutStore()
const router = useRouter()
const session = useSessionStore()

const name = ref('')
const area = ref('career')
const goal = ref('')
const vis = ref('仅自己可见')
const draftError = ref('')
const restored = ref(false)
let restoring = false
const identity = () => `${session.account?.accountId ?? ''}:${session.userId}`
const draftKey = () => `wao-new-project-draft-v1:${identity()}`
const hasInput = () => !!(name.value.trim() || goal.value.trim() || area.value !== 'career' || vis.value !== '仅自己可见')
function rememberDraft() {
  try {
    if (hasInput()) sessionStorage.setItem(draftKey(), JSON.stringify({ name: name.value, area: area.value, goal: goal.value, vis: vis.value }))
    else sessionStorage.removeItem(draftKey())
    draftError.value = ''
    return true
  } catch { draftError.value = '浏览器未能保存草稿，请保持窗口打开，或点击创建清单保存到服务器。'; return false }
}
watch(identity, () => {
  restoring = true
  name.value = ''; area.value = 'career'; goal.value = ''; vis.value = '仅自己可见'
  restored.value = false; draftError.value = ''
  try {
    const raw = sessionStorage.getItem(draftKey())
    if (raw) {
      const draft = JSON.parse(raw) as Record<string, unknown>
      if (typeof draft.name !== 'string' || typeof draft.goal !== 'string' || typeof draft.area !== 'string'
        || !['仅自己可见', '全部成员可见'].includes(String(draft.vis))) throw new Error('invalid draft')
      name.value = draft.name; goal.value = draft.goal; area.value = draft.area; vis.value = String(draft.vis)
      restored.value = true
    }
  } catch { draftError.value = '草稿暂时无法恢复，原副本仍保留；重新输入后可保存新草稿。' }
  finally { restoring = false }
}, { immediate: true, flush: 'sync' })
watch([name, area, goal, vis], () => { if (!restoring) rememberDraft() }, { flush: 'sync' })

const VIS_OPTS = [
  { label: '仅自己可见', desc: '创建后再邀请成员', icon: 'ri-lock-line' },
  { label: '全部成员可见', desc: '组织内成员可查看', icon: 'ri-team-line' },
]

const saving = ref(false), error = ref('')
async function create() {
  if (!name.value.trim() || saving.value) return
  saving.value = true; error.value = ''
  const owner = identity(), key = draftKey()
  try {
  const p = await data.addProject({
    name: name.value.trim(), area: area.value, goal: goal.value.trim(), visAll: vis.value === '全部成员可见',
  })
  try { sessionStorage.removeItem(key) } catch { /* 项目已创建，不能因本机清理失败重复提交。 */ }
  if (identity() !== owner) return
  await projectLayout.consumeCreateGroupTarget(p.id)
  ui.closeModal()
  toast(`清单「${p.name}」已创建`, 'ri-checkbox-circle-fill')
  ui.celebrate()
  router.push(`/projects/${p.id}`)
  } catch { error.value = '保存失败，输入已保留，请重试。' }
  finally { saving.value = false }
}
async function requestClose() {
  if (saving.value) return
  if (hasInput() && !rememberDraft()) return
  ui.closeModal()
}
function onModalKeydown(event: KeyboardEvent) {
  if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
    if (!name.value.trim() || saving.value) return
    event.preventDefault()
    void create()
  }
}
useOverlayDismiss(() => true, requestClose)
onBeforeUnmount(() => projectLayout.clearCreateGroupTarget())
</script>

<template>
  <div class="mask" @click="requestClose"></div>
  <div v-dialog-focus class="modal" role="dialog" aria-modal="true" aria-label="新建清单" :inert="saving || undefined" @keydown="onModalKeydown"><p v-if="error || draftError" role="alert">{{ error || draftError }}</p>
    <div class="head">
      <div class="title">新建清单</div>
      <div class="spacer"></div>
      <button class="close" aria-label="保留草稿并关闭" @click="requestClose"><i class="ri-close-line"></i></button>
    </div>
    <input v-model="name" class="title-input" autofocus placeholder="清单名称，例如「阳台花园改造」" @keydown.enter.exact.prevent="create" />
    <p v-if="restored" class="foot-tip" role="status">已恢复当前页签草稿，点击创建清单后才会保存到服务器。</p>

    <div class="label">所属领域</div>
    <div class="pills">
      <button v-for="a in data.areas" :key="a.id" class="pill" :class="{ on: area === a.id }" @click="area = a.id">
        <span class="dot" :style="{ background: a.color }"></span>{{ a.name }}
      </button>
    </div>

    <div class="label">一句话目标</div>
    <textarea v-model="goal" class="goal" rows="2" placeholder="这个项目做成了，会是什么样？"></textarea>

    <div class="label">可见范围</div>
    <div class="vis-grid">
      <button v-for="v in VIS_OPTS" :key="v.label" class="vis" :class="{ on: vis === v.label }" @click="vis = v.label">
        <div class="vis-label"><i :class="v.icon"></i>{{ v.label }}</div>
        <div class="vis-desc">{{ v.desc }}</div>
      </button>
    </div>

    <div class="foot">
      <div class="spacer"></div>
      <button class="btn-ghost" @click="requestClose">保留草稿并关闭</button>
      <button class="btn-primary" :disabled="!name.trim() || saving" @click="create">{{ saving ? '创建中…' : '创建清单' }}</button>
    </div>
  </div>
</template>

<style scoped>
.mask {
  position: fixed;
  inset: 0;
  background: rgba(23, 25, 35, 0.32);
  z-index: 100;
  animation: waoFade 0.15s ease;
}
.modal {
  position: fixed;
  top: 10vh;
  /* 用 margin 居中而不是 transform：waoPop 动画也动 transform，
     两者叠在一起时居中位移会被覆盖，卡片先偏右出现再跳回中间。 */
  left: 0;
  right: 0;
  margin-inline: auto;
  width: min(560px, calc(100vw - 40px));
  max-height: 80vh;
  overflow-y: auto;
  background: var(--wao-bg-card);
  border-radius: 14px;
  z-index: 101;
  box-shadow: var(--wao-shadow-modal);
  animation: waoPop 0.16s ease;
  padding: 20px 22px;
}
.spacer {
  flex: 1;
}
.head {
  display: flex;
  align-items: center;
  gap: 10px;
}
.title {
  font-size: var(--wao-font-card-title);
  font-weight: 700;
}
.head-tip {
  font-size: var(--wao-font-help);
  color: var(--wao-text-3);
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
.pills {
  margin-top: 6px;
  display: flex;
  gap: 7px;
  flex-wrap: wrap;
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
  background: var(--wao-bg-hover-2);
  color: var(--wao-text);
  border-color: var(--wao-line-strong);
  font-weight: 600;
}
.pill .dot {
  width: 6px;
  height: 6px;
  border-radius: 2px;
}
.goal {
  margin-top: 6px;
  width: 100%;
  border: 1px solid var(--wao-line-control);
  border-radius: 9px;
  padding: 8px 12px;
  font-size: var(--wao-font-body);
  line-height: 1.7;
  background: var(--wao-bg-card);
  color: var(--wao-text);
  outline: none;
  resize: none;
}
.goal:focus {
  border-color: var(--wao-primary);
  box-shadow: 0 0 0 3px rgba(67, 88, 214, 0.12);
}
.vis-grid {
  margin-top: 6px;
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 10px;
}
.vis {
  border: 1px solid var(--wao-line-control);
  background: var(--wao-bg-card);
  border-radius: 10px;
  padding: 11px 12px;
  cursor: pointer;
  text-align: left;
}
.vis.on {
  border-color: var(--wao-line-strong);
  background: var(--wao-bg-hover-2);
}
.vis.on .vis-label i {
  color: var(--wao-text);
}
.vis-label {
  display: flex;
  align-items: center;
  gap: 7px;
  font-size: var(--wao-font-help);
  font-weight: 600;
  color: var(--wao-text);
}
.vis-label i {
  font-size: 14px;
  color: var(--wao-text-3);
}
.vis-desc {
  margin-top: 3px;
  font-size: var(--wao-font-help);
  color: var(--wao-text-3);
}
.foot {
  margin-top: 20px;
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}
.foot-tip {
  font-size: var(--wao-font-help);
  color: var(--wao-text-3);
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
}
.btn-primary:hover:not(:disabled) {
  background: var(--wao-primary-hover);
}
.btn-primary:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}

@media (max-width: 760px) {
  .modal { top: 12px; width: calc(100vw - 24px); max-height: calc(100dvh - 24px); }
  .modal-head, .modal-body, .modal-foot { padding-left: 14px; padding-right: 14px; }
  .two-col { grid-template-columns: 1fr; }
}
</style>
