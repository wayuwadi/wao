<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue'
import WaoButton from '@/components/ui/WaoButton.vue'
import WaoEmptyState from '@/components/ui/WaoEmptyState.vue'
import {
  BUILTIN_VOICE_TEMPLATES,
  parseVoiceAnalysisJson,
  type VoiceAnalysisActionItem,
  type VoiceAnalysisData,
  type VoiceAnalysisTemplate,
} from '@/utils/voiceRecordingContent'

const props = defineProps<{
  title: string
  metaLine: string
  analysisJson: string | null
  selectedTemplateId: string
  customTemplates: VoiceAnalysisTemplate[]
  analyzing: boolean
  analyzeError: string
  savingInline: boolean
  convertingActionId: string
  userEdited: boolean
}>()

const emit = defineEmits<{
  'update:selectedTemplateId': [id: string]
  analyze: []
  openTemplates: []
  saveAnalysis: [nextJson: string]
  convertTodo: [action: VoiceAnalysisActionItem]
  openTodo: [taskId: string]
}>()

const allTemplates = computed<VoiceAnalysisTemplate[]>(() => [
  ...BUILTIN_VOICE_TEMPLATES,
  ...props.customTemplates,
])

const draft = ref<VoiceAnalysisData | null>(null)
const activeStepBySection = reactive<Record<string, number>>({})
const dirty = ref(false)

watch(
  () => props.analysisJson,
  (val) => {
    const parsed = parseVoiceAnalysisJson(val)
    draft.value = parsed ? JSON.parse(JSON.stringify(parsed)) : null
    dirty.value = false
  },
  { immediate: true },
)

function activeStepIndex(sectionId: string, total: number): number {
  const cur = activeStepBySection[sectionId] ?? 0
  return cur >= 0 && cur < total ? cur : 0
}

function selectStep(sectionId: string, idx: number) {
  activeStepBySection[sectionId] = idx
}

function commitInlineEdit() {
  if (!draft.value) return
  dirty.value = false
  emit('saveAnalysis', JSON.stringify(draft.value))
}

function onTextBlur(target: { text?: string; detail?: string; desc?: string; title?: string }, field: 'text' | 'detail' | 'desc' | 'title', event: FocusEvent) {
  const el = event.target as HTMLElement | null
  if (!el) return
  const nextVal = (el.textContent ?? '').trim()
  if (nextVal && target[field] !== nextVal) {
    target[field] = nextVal
    commitInlineEdit()
  }
}

function toggleActionDone(action: VoiceAnalysisActionItem) {
  action.done = !action.done
  commitInlineEdit()
}
</script>

<template>
  <div class="voice-analysis">
    <!-- Template Toolbar -->
    <div class="analysis-toolbar">
      <label class="tpl-picker">
        <span class="tpl-label">分析模板</span>
        <select
          class="tpl-select"
          :value="selectedTemplateId"
          :disabled="analyzing"
          aria-label="选择 WAO 定制分析模板"
          @change="emit('update:selectedTemplateId', ($event.target as HTMLSelectElement).value)"
        >
          <option v-for="tpl in allTemplates" :key="tpl.id" :value="tpl.id">
            {{ tpl.name }}{{ tpl.builtin ? '' : '（自定义）' }}
          </option>
        </select>
      </label>

      <div class="toolbar-actions">
        <WaoButton variant="ghost" size="small" :disabled="analyzing" @click="emit('openTemplates')">
          <i class="ri-sliders-horizontal" aria-hidden="true" />管理模板
        </WaoButton>
        <WaoButton variant="primary" size="small" :loading="analyzing" @click="emit('analyze')">
          <i v-if="!analyzing" class="ri-sparkling-2-line" aria-hidden="true" />
          {{ analyzing ? '分析生成中…' : draft ? '重新分析' : '生成定制分析' }}
        </WaoButton>
      </div>
    </div>

    <!-- Error notice (never wipes existing analysis/transcript) -->
    <div v-if="analyzeError" class="analysis-error" role="alert">
      <div class="analysis-error-text">
        <i class="ri-error-warning-line" aria-hidden="true" />
        <span>{{ analyzeError }}（转写原文与已有手改内容已完整保留）</span>
      </div>
      <WaoButton variant="secondary" size="small" :disabled="analyzing" @click="emit('analyze')">
        重试分析
      </WaoButton>
    </div>

    <!-- Loading skeleton -->
    <div v-if="analyzing" class="analysis-skeleton" aria-busy="true" aria-label="正在生成 WAO 定制分析">
      <div class="skeleton-bar skeleton-wide" />
      <div class="skeleton-card">
        <div class="skeleton-bar skeleton-mid" />
        <div class="skeleton-bar" />
        <div class="skeleton-bar skeleton-short" />
      </div>
      <div class="skeleton-card">
        <div class="skeleton-bar skeleton-mid" />
        <div class="skeleton-bar" />
      </div>
    </div>

    <!-- Empty state -->
    <WaoEmptyState
      v-else-if="!draft"
      icon="ri-sparkling-2-line"
      title="按你的专属视角提炼 5 类结构化卡片"
      description="基于完整转写原文生成要点编号卡、横向流程步骤条、角色分工卡、指标对比条与可转待办的行动项。点击任意文字即可原位微调。"
    >
      <template #actions>
        <WaoButton variant="primary" @click="emit('analyze')">
          <i class="ri-sparkling-2-line" aria-hidden="true" />立即生成 WAO 定制分析
        </WaoButton>
      </template>
    </WaoEmptyState>

    <!-- Structured 5-Card Modular Document -->
    <article v-else class="mod-doc">
      <header class="mod-hero">
        <div class="mod-hero-badges">
          <span class="cat-pill">{{ draft.category }}</span>
          <span v-if="savingInline" class="save-pill">保存中…</span>
          <span v-else-if="userEdited" class="protect-pill">
            <i class="ri-shield-keyhole-line" aria-hidden="true" />已开启手改防覆盖保护
          </span>
        </div>
        <h2 class="mod-title">{{ title }}</h2>
        <p v-if="draft.summary" class="mod-summary">{{ draft.summary }}</p>
        <p class="mod-sub">{{ metaLine }}</p>
      </header>

      <section v-for="(sec, sIdx) in draft.sections" :key="sec.id" class="mod-section">
        <div class="chap-head">
          <span class="chap-num">{{ sIdx + 1 }}</span>
          <h3 class="chap-title">{{ sec.title }}</h3>
          <span class="inline-edit-hint">点击文字可原位修改</span>
        </div>

        <!-- 1. Keypoints Card -->
        <div v-if="sec.type === 'keypoints' && sec.items?.length" class="info-card">
          <div class="num-list">
            <div v-for="(item, idx) in sec.items" :key="item.id" class="num-row">
              <span class="num-dot">{{ idx + 1 }}</span>
              <div
                class="editable-span"
                contenteditable="true"
                role="textbox"
                :aria-label="`要点 ${idx + 1}`"
                @blur="onTextBlur(item, 'text', $event)"
              >
                {{ item.text }}
              </div>
            </div>
          </div>
        </div>

        <!-- 2. Horizontal Interactive Steps Strip -->
        <div v-else-if="sec.type === 'steps' && sec.steps?.length" class="info-card">
          <div class="flow-strip" role="tablist" :aria-label="sec.title">
            <button
              v-for="(st, idx) in sec.steps"
              :key="st.id"
              type="button"
              role="tab"
              class="fstep"
              :class="{ active: activeStepIndex(sec.id, sec.steps.length) === idx }"
              :aria-selected="activeStepIndex(sec.id, sec.steps.length) === idx"
              @click="selectStep(sec.id, idx)"
            >
              <span class="fstep-n">STEP {{ String(idx + 1).padStart(2, '0') }}</span>
              <span class="fstep-t">{{ st.label.replace(/^0?\d+\s*/, '') || st.label }}</span>
            </button>
          </div>
          <div
            v-if="sec.steps[activeStepIndex(sec.id, sec.steps.length)]"
            class="fstep-pane editable-span"
            contenteditable="true"
            role="textbox"
            aria-label="当前步骤详细说明"
            @blur="onTextBlur(sec.steps[activeStepIndex(sec.id, sec.steps.length)]!, 'detail', $event)"
          >
            {{ sec.steps[activeStepIndex(sec.id, sec.steps.length)]!.detail }}
          </div>
        </div>

        <!-- 3. Multi-column Role / System Cards -->
        <div v-else-if="sec.type === 'columns' && sec.columns?.length" class="role-grid">
          <div v-for="col in sec.columns" :key="col.id" class="role-card">
            <div class="role-head">
              <span class="role-name">{{ col.name }}</span>
              <span v-if="col.tag" class="role-tag">{{ col.tag }}</span>
            </div>
            <p
              class="role-desc editable-span"
              contenteditable="true"
              role="textbox"
              :aria-label="`${col.name}职责说明`"
              @blur="onTextBlur(col, 'desc', $event)"
            >
              {{ col.desc }}
            </p>
          </div>
        </div>

        <!-- 4. Lightweight Metric Comparison Bars -->
        <div v-else-if="sec.type === 'metrics' && sec.metrics?.length" class="info-card">
          <div class="bar-list">
            <div v-for="m in sec.metrics" :key="m.id" class="bar-row">
              <span class="bar-label">{{ m.label }}</span>
              <div class="bar-track" aria-hidden="true">
                <div class="bar-fill" :style="{ width: `${Math.max(4, Math.min(100, m.pct))}%` }" />
              </div>
              <strong class="bar-val">{{ m.value }}</strong>
            </div>
          </div>
        </div>

        <!-- 5. Checkable Action Items + One-Click WAO Todo Conversion -->
        <div v-else-if="sec.type === 'actions' && sec.actions?.length" class="info-card">
          <div class="action-list">
            <div v-for="act in sec.actions" :key="act.id" class="action-row">
              <label class="action-check-wrap">
                <input
                  type="checkbox"
                  class="action-checkbox"
                  :checked="act.done"
                  :aria-label="`标记行动项完成：${act.text}`"
                  @change="toggleActionDone(act)"
                />
              </label>
              <div
                class="action-text editable-span"
                :class="{ done: act.done }"
                contenteditable="true"
                role="textbox"
                aria-label="行动项内容"
                @blur="onTextBlur(act, 'text', $event)"
              >
                {{ act.text }}
              </div>
              <button
                v-if="act.todoTaskId"
                type="button"
                class="todo-convert-btn converted"
                @click="emit('openTodo', act.todoTaskId)"
              >
                <i class="ri-check-line" aria-hidden="true" />已转待办
              </button>
              <button
                v-else
                type="button"
                class="todo-convert-btn"
                :disabled="convertingActionId === act.id"
                @click="emit('convertTodo', act)"
              >
                <i
                  :class="convertingActionId === act.id ? 'ri-loader-4-line' : 'ri-add-line'"
                  aria-hidden="true"
                />
                {{ convertingActionId === act.id ? '创建中…' : '转为 WAO 待办' }}
              </button>
            </div>
          </div>
        </div>
      </section>
    </article>
  </div>
</template>

<style scoped>
.voice-analysis {
  max-width: 820px;
  margin-inline: auto;
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.analysis-toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--wao-space-1);
  padding: 10px 14px;
  border-radius: var(--wao-radius-card);
  background: var(--wao-bg-card);
  border: 1px solid var(--wao-line);
}

.tpl-picker {
  display: inline-flex;
  align-items: center;
  gap: var(--wao-space-1);
  min-width: 0;
}

.tpl-label {
  font-size: var(--wao-font-help);
  color: var(--wao-text-3);
  white-space: nowrap;
}

.tpl-select {
  min-height: 32px;
  padding: 4px 10px;
  border-radius: var(--wao-radius-control);
  border: 1px solid var(--wao-line-control);
  background: var(--wao-bg-card);
  color: var(--wao-text);
  font-size: var(--wao-font-help);
  font-weight: var(--wao-weight-heading);
  cursor: pointer;
}

.tpl-select:focus-visible {
  outline: 2px solid var(--wao-primary);
  outline-offset: 1px;
}

.toolbar-actions {
  display: inline-flex;
  align-items: center;
  gap: var(--wao-space-1);
}

.analysis-error {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--wao-space-1);
  padding: 10px 14px;
  border-radius: var(--wao-radius-control);
  background: var(--wao-danger-bg);
  border: 1px solid var(--wao-danger-line);
  color: var(--wao-danger-strong);
  font-size: var(--wao-font-help);
}

.analysis-error-text {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.analysis-skeleton {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.skeleton-card {
  padding: 16px;
  border-radius: var(--wao-radius-card);
  background: var(--wao-bg-card);
  border: 1px solid var(--wao-line);
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.skeleton-bar {
  height: 14px;
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-hover-2);
  animation: waoPulse 1.4s ease-in-out infinite;
}

.skeleton-wide {
  width: 60%;
  height: 20px;
}

.skeleton-mid {
  width: 40%;
}

.skeleton-short {
  width: 72%;
}

.mod-doc {
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.mod-hero {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.mod-hero-badges {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--wao-space-1);
}

.cat-pill {
  display: inline-flex;
  align-items: center;
  padding: 2px 10px;
  border-radius: var(--wao-radius-pill);
  background: var(--wao-primary-soft);
  color: var(--wao-primary-text);
  font-size: var(--wao-font-caption);
  font-weight: var(--wao-weight-heading);
}

.protect-pill {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 10px;
  border-radius: var(--wao-radius-pill);
  background: var(--wao-warning-bg);
  border: 1px solid var(--wao-warning-line);
  color: var(--wao-warning-strong);
  font-size: var(--wao-font-caption);
  font-weight: var(--wao-weight-heading);
}

.save-pill {
  font-size: var(--wao-font-caption);
  color: var(--wao-text-3);
}

.mod-title {
  margin: 0;
  font-size: var(--wao-font-title);
  font-weight: var(--wao-weight-heading);
  line-height: var(--wao-line-heading);
  color: var(--wao-text);
}

.mod-summary {
  margin: 0;
  font-size: var(--wao-font-body);
  line-height: var(--wao-line-body);
  color: var(--wao-text-2);
}

.mod-sub {
  margin: 0;
  font-size: var(--wao-font-caption);
  color: var(--wao-text-3);
}

.mod-section {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.chap-head {
  display: flex;
  align-items: center;
  gap: var(--wao-space-1);
  padding-bottom: 6px;
  border-bottom: 1px solid var(--wao-line);
}

.chap-num {
  width: 22px;
  height: 22px;
  border-radius: var(--wao-radius-checkbox);
  background: var(--wao-primary);
  color: var(--wao-on-primary);
  font-size: var(--wao-font-caption);
  font-weight: var(--wao-weight-heading);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  font-variant-numeric: tabular-nums;
}

.chap-title {
  margin: 0;
  font-size: var(--wao-font-section);
  font-weight: var(--wao-weight-heading);
  line-height: var(--wao-line-heading);
  color: var(--wao-text);
}

.inline-edit-hint {
  margin-left: auto;
  padding: 2px 8px;
  border-radius: var(--wao-radius-pill);
  background: var(--wao-bg-sub-2);
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
}

.info-card {
  background: var(--wao-bg-card);
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-card);
  padding: 14px 16px;
}

.num-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.num-row {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  font-size: var(--wao-font-body);
  line-height: var(--wao-line-body);
  color: var(--wao-text);
}

.num-dot {
  width: 20px;
  height: 20px;
  border-radius: 50%;
  background: var(--wao-primary-soft);
  color: var(--wao-primary-text);
  font-size: var(--wao-font-caption);
  font-weight: var(--wao-weight-heading);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  margin-top: 2px;
  font-variant-numeric: tabular-nums;
}

.editable-span {
  flex: 1;
  min-width: 0;
  border-radius: var(--wao-radius-checkbox);
  padding: 2px 4px;
  outline: none;
  transition: background-color 0.12s ease;
}

.editable-span:hover {
  background: var(--wao-bg-hover);
}

.editable-span:focus {
  background: var(--wao-primary-soft);
  box-shadow: var(--wao-focus-ring);
}

.flow-strip {
  display: flex;
  flex-wrap: wrap;
  align-items: stretch;
  gap: var(--wao-space-1);
  margin-bottom: 10px;
}

.fstep {
  flex: 1 1 130px;
  display: flex;
  flex-direction: column;
  gap: 3px;
  padding: 10px 12px;
  border-radius: var(--wao-radius-control);
  border: 1px solid var(--wao-line-control);
  background: var(--wao-bg-sub);
  color: var(--wao-text);
  text-align: left;
  cursor: pointer;
  transition: border-color 0.12s ease, background-color 0.12s ease;
}

.fstep:hover {
  background: var(--wao-bg-hover);
}

.fstep.active {
  background: var(--wao-primary-soft);
  border-color: var(--wao-primary);
}

.fstep-n {
  font-size: var(--wao-font-caption);
  font-weight: var(--wao-weight-heading);
  color: var(--wao-primary-text);
  font-variant-numeric: tabular-nums;
}

.fstep-t {
  font-size: var(--wao-font-body);
  font-weight: var(--wao-weight-heading);
  color: var(--wao-text);
}

.fstep-pane {
  padding: 10px 12px;
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-sub);
  border: 1px solid var(--wao-line);
  font-size: var(--wao-font-body);
  line-height: var(--wao-line-body);
  color: var(--wao-text-2);
}

.role-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(190px, 1fr));
  gap: 10px;
}

.role-card {
  background: var(--wao-bg-card);
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-card);
  padding: 12px 14px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.role-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--wao-space-1);
}

.role-name {
  font-size: var(--wao-font-body);
  font-weight: var(--wao-weight-heading);
  color: var(--wao-text);
}

.role-tag {
  padding: 1px 8px;
  border-radius: var(--wao-radius-pill);
  background: var(--wao-success-bg);
  color: var(--wao-success-strong);
  font-size: var(--wao-font-caption);
  font-weight: var(--wao-weight-heading);
  white-space: nowrap;
}

.role-desc {
  margin: 0;
  font-size: var(--wao-font-help);
  line-height: 1.6;
  color: var(--wao-text-2);
}

.bar-list {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.bar-row {
  display: grid;
  grid-template-columns: minmax(90px, 150px) minmax(0, 1fr) 64px;
  align-items: center;
  gap: 12px;
  font-size: var(--wao-font-help);
}

.bar-label {
  color: var(--wao-text-2);
  font-weight: var(--wao-weight-heading);
}

.bar-track {
  height: 8px;
  border-radius: var(--wao-radius-pill);
  background: var(--wao-bg-hover-2);
  overflow: hidden;
}

.bar-fill {
  height: 100%;
  border-radius: var(--wao-radius-pill);
  background: var(--wao-primary);
}

.bar-val {
  text-align: right;
  color: var(--wao-primary-text);
  font-variant-numeric: tabular-nums;
}

.action-list {
  display: flex;
  flex-direction: column;
  gap: var(--wao-space-1);
}

.action-row {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 8px 12px;
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-sub);
  border: 1px solid var(--wao-line);
}

.action-check-wrap {
  display: inline-flex;
  align-items: center;
  cursor: pointer;
}

.action-checkbox {
  width: 16px;
  height: 16px;
  accent-color: var(--wao-primary);
  cursor: pointer;
}

.action-text {
  font-size: var(--wao-font-body);
  line-height: 1.5;
  color: var(--wao-text);
}

.action-text.done {
  text-decoration: line-through;
  color: var(--wao-text-3);
}

.todo-convert-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 4px 10px;
  border-radius: var(--wao-radius-pill);
  border: 1px solid var(--wao-primary-line);
  background: var(--wao-primary-soft);
  color: var(--wao-primary-text);
  font-size: var(--wao-font-caption);
  font-weight: var(--wao-weight-heading);
  white-space: nowrap;
  cursor: pointer;
  flex-shrink: 0;
  transition: opacity 0.14s ease, background-color 0.14s ease, border-color 0.14s ease, color 0.14s ease;
}

.todo-convert-btn:not(.converted) {
  opacity: 0;
  pointer-events: none;
}

.action-row:hover .todo-convert-btn:not(.converted),
.action-row:focus-within .todo-convert-btn:not(.converted),
.todo-convert-btn:not(.converted):disabled {
  opacity: 1;
  pointer-events: auto;
}

@media (hover: none), (pointer: coarse) {
  .todo-convert-btn:not(.converted) {
    opacity: 1;
    pointer-events: auto;
  }
}

.todo-convert-btn:hover:not(:disabled) {
  background: var(--wao-primary);
  border-color: var(--wao-primary);
  color: var(--wao-on-primary);
}

.todo-convert-btn.converted {
  background: var(--wao-success-bg);
  border-color: var(--wao-success-line);
  color: var(--wao-success-strong);
}

.todo-convert-btn.converted:hover {
  background: var(--wao-success-bg);
  border-color: var(--wao-success-strong);
  color: var(--wao-success-strong);
}

.todo-convert-btn:disabled {
  opacity: 0.6;
  cursor: not-allowed;
}
</style>
