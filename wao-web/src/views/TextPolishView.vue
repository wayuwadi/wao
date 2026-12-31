<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
const props = withDefaults(defineProps<{ settingsOnly?: boolean }>(), { settingsOnly: false })
import {
  fetchTextPolishWorkspace,
  runTextPolish,
  saveTextPolishPrompt,
  type TextPolishRecord,
} from '@/api/textPolish'
import { useSessionStore } from '@/stores/session'
import { newPolishRequestId } from '@/api/polishJobs'
import PolishProgress from '@/components/ui/PolishProgress.vue'

const session = useSessionStore()
const owner = ref('')
let generation = 0
const loading = ref(true)
const loadError = ref('')
const prompt = ref('')
const savedPrompt = ref('')
const promptState = ref<'idle' | 'saving' | 'saved' | 'error'>('idle')
const promptSaving = ref(false)
const promptError = ref('')
const originalText = ref('')
const running = ref(false)
const runProgress = ref('')
const preview = ref('')
const pendingJob = ref<{
  requestId: string
  original: string
  failed?: boolean
  startedAt?: number
} | null>(null)
function pendingKey() {
  return `wao-text-polish-pending-v1:${owner.value}`
}
function savePending() {
  try {
    if (pendingJob.value) localStorage.setItem(pendingKey(), JSON.stringify(pendingJob.value))
    else localStorage.removeItem(pendingKey())
  } catch {
    draftErrors.value.original = true
  }
}
const runError = ref('')
const result = ref<TextPolishRecord | null>(null)
const records = ref<TextPolishRecord[]>([])
const copyState = ref<'idle' | 'copied' | 'error'>('idle')
const initialized = ref(false)
const methodOpen = ref(false)
const methodSettings = ref<HTMLDetailsElement | null>(null)
const originalInput = ref<HTMLTextAreaElement | null>(null)
async function showMethod() {
  methodOpen.value = true
  await nextTick()
  methodSettings.value?.querySelector('summary')?.focus()
  methodSettings.value?.scrollIntoView({ block: 'nearest' })
}
const draftErrors = ref({ prompt: false, original: false })
const draftError = computed(() => draftErrors.value.prompt || draftErrors.value.original)
const promptDirty = computed(() => prompt.value.trim() !== savedPrompt.value)
const canRun = computed(
  () =>
    initialized.value &&
    originalText.value.trim().length > 0 &&
    prompt.value.trim().length > 0 &&
    !running.value &&
    !promptSaving.value,
)
const runLabel = computed(() =>
  running.value
    ? '正在润色…'
    : pendingJob.value && !pendingJob.value.failed
      ? '继续查看结果'
      : promptDirty.value
        ? '保存方法并润色'
        : '开始润色',
)
watch([promptDirty, promptError], ([dirty, error]) => {
  if (dirty || error) methodOpen.value = true
})

type DraftKind = 'prompt' | 'original'
function draftKey(kind: DraftKind) {
  return `wao-text-polish-${kind}-draft-v2:${encodeURIComponent(owner.value)}`
}
function readDraft(kind: DraftKind): string | null {
  if (!owner.value) return null
  try {
    return localStorage.getItem(draftKey(kind))
  } catch {
    draftErrors.value[kind] = true
    return null
  }
}
function writeDraft(kind: DraftKind, value: string | null) {
  if (!owner.value || owner.value !== session.userId) return
  try {
    if (value === null) localStorage.removeItem(draftKey(kind))
    else localStorage.setItem(draftKey(kind), value)
    draftErrors.value[kind] = false
  } catch {
    draftErrors.value[kind] = true
  }
}
function persistDrafts() {
  if (!initialized.value) return
  writeDraft('prompt', promptDirty.value ? prompt.value : null)
  if (!props.settingsOnly) writeDraft('original', originalText.value || null)
}
function current(version: number) {
  return version === generation && Boolean(owner.value) && owner.value === session.userId
}
function errorMessage(error: unknown, fallback: string) {
  return error instanceof Error && error.message ? error.message : fallback
}

async function load() {
  const version = ++generation
  loading.value = true
  loadError.value = ''
  if (!owner.value) {
    loading.value = false
    loadError.value = '请先登录后使用润色'
    return
  }
  try {
    const workspace = await fetchTextPolishWorkspace()
    if (!current(version)) return
    const localPrompt = readDraft('prompt')
    const localOriginal = props.settingsOnly ? null : readDraft('original')
    savedPrompt.value = workspace.prompt.trim()
    prompt.value = localPrompt ?? savedPrompt.value
    originalText.value = localOriginal ?? ''
    records.value = workspace.records
    initialized.value = true
    try {
      const pending = JSON.parse(localStorage.getItem(pendingKey()) ?? 'null')
      if (
        pending &&
        /^[a-f0-9]{32}$/.test(pending.requestId) &&
        typeof pending.original === 'string'
      ) {
        pendingJob.value = pending
        if (!pending.failed && !props.settingsOnly) void continueJob(version)
      }
    } catch {
      /* 无效缓存不影响已保存的原文和方法。 */
    }
  } catch (error) {
    if (current(version)) loadError.value = errorMessage(error, '润色工作台加载失败')
  } finally {
    if (current(version)) loading.value = false
  }
}

async function savePrompt() {
  if (!initialized.value || promptSaving.value) return false
  const version = generation
  const input = prompt.value
  const value = input.trim()
  if (!value) {
    promptState.value = 'error'
    promptError.value = '润色提示词不能为空'
    return false
  }
  promptSaving.value = true
  promptState.value = 'saving'
  promptError.value = ''
  try {
    const saved = (await saveTextPolishPrompt(value)).trim()
    if (!current(version)) return false
    savedPrompt.value = saved
    // 只规范化这次实际提交的文本，保存期间的新编辑保留为未保存草稿。
    if (prompt.value === input) prompt.value = saved
    writeDraft('prompt', promptDirty.value ? prompt.value : null)
    promptState.value = promptDirty.value ? 'idle' : 'saved'
    return true
  } catch (error) {
    if (current(version)) {
      promptState.value = 'error'
      promptError.value = errorMessage(error, '提示词保存失败，请重试')
    }
    return false
  } finally {
    if (current(version)) promptSaving.value = false
  }
}

async function run() {
  if (!canRun.value) return
  const version = generation
  const original = originalText.value.trim()
  running.value = true
  runError.value = ''
  copyState.value = 'idle'
  try {
    if (pendingJob.value && !pendingJob.value.failed) {
      await continueJob(version)
      return
    }
    if (promptDirty.value && !(await savePrompt())) return
    if (!current(version)) return
    if (promptDirty.value) {
      runError.value = '提示词在保存期间发生了修改，请确认后重新润色；当前输入已保留。'
      return
    }
    runProgress.value = '正在提交润色任务…'
    pendingJob.value = { requestId: newPolishRequestId(), original, startedAt: Date.now() }
    savePending()
    await continueJob(version)
  } catch (error) {
    if (current(version)) runError.value = errorMessage(error, '润色失败，请稍后重试')
  } finally {
    if (current(version)) running.value = false
  }
}

async function continueJob(version: number) {
  preview.value = ''
  const pending = pendingJob.value
  if (!pending) return
  running.value = true
  runError.value = ''
  try {
    const record = await runTextPolish(pending.original, {
      requestId: pending.requestId,
      isActive: () => current(version),
      onProgress: (job) => {
        if (!current(version)) return
        preview.value = job.preview ?? ''
        runProgress.value = job.message
        pending.failed = job.status === 'FAILED'
        savePending()
      },
    })
    if (!current(version)) return
    result.value = record
    records.value = [record, ...records.value.filter((item) => item.id !== record.id)]
    pendingJob.value = null
    savePending()
  } catch (error) {
    if (current(version)) runError.value = errorMessage(error, '暂时无法读取结果，请继续查看原任务')
  } finally {
    if (current(version)) running.value = false
  }
}

async function copyResult() {
  if (!result.value) return
  const version = generation
  try {
    await navigator.clipboard.writeText(result.value.polishedText)
    if (current(version)) copyState.value = 'copied'
  } catch {
    if (current(version)) copyState.value = 'error'
  }
}
async function clearOriginal() {
  if (running.value) return
  originalText.value = ''
  runError.value = ''
  await nextTick()
  originalInput.value?.focus()
}
async function refillFromResult() {
  if (!result.value || running.value) return
  originalText.value = result.value.polishedText
  runError.value = ''
  copyState.value = 'idle'
  await nextTick()
  originalInput.value?.focus()
}
function onOriginalKeydown(event: KeyboardEvent) {
  if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
    if (!canRun.value) return
    event.preventDefault()
    void run()
  }
}
async function reuse(record: TextPolishRecord) {
  originalText.value = record.originalText
  result.value = record
  runError.value = ''
  copyState.value = 'idle'
  window.scrollTo({ top: 0, behavior: 'smooth' })
  await nextTick()
  originalInput.value?.focus()
}
function formatTime(value: string) {
  return new Intl.DateTimeFormat('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }).format(new Date(value))
}

watch(
  prompt,
  (value) => {
    if (!initialized.value) return
    if (!promptSaving.value) promptState.value = 'idle'
    promptError.value = ''
    writeDraft('prompt', value.trim() === savedPrompt.value ? null : value)
  },
  { flush: 'sync' },
)
watch(
  originalText,
  (value) => {
    if (initialized.value && !props.settingsOnly) writeDraft('original', value || null)
  },
  { flush: 'sync' },
)
watch(
  () => session.userId,
  (member) => {
    // 在读取新成员前清空可见数据；旧异步请求从此失效。
    generation++
    initialized.value = false
    owner.value = member
    prompt.value = ''
    savedPrompt.value = ''
    originalText.value = ''
    result.value = null
    records.value = []
    promptSaving.value = false
    promptState.value = 'idle'
    promptError.value = ''
    runError.value = ''
    running.value = false
    pendingJob.value = null
    runProgress.value = ''
    copyState.value = 'idle'
    methodOpen.value = false
    draftErrors.value = { prompt: false, original: false }
    void load()
  },
  { immediate: true, flush: 'sync' },
)
onBeforeUnmount(() => {
  generation++
})
</script>

<template>
  <component
    :is="settingsOnly ? 'section' : 'main'"
    class="polish-page"
    :class="settingsOnly ? 'embedded-settings' : 'wao-page-frame'"
  >
    <header v-if="!settingsOnly" class="page-header">
      <h1><i class="ri-magic-line"></i> 润色</h1>
      <button type="button" class="header-action" @click="showMethod">
        <i class="ri-sliders-horizontal"></i>
        <span>{{ promptDirty ? '润色方法（未保存）' : '润色方法' }}</span>
      </button>
    </header>

    <section v-if="loading" class="state-card" aria-busy="true"></section>
    <section v-else-if="loadError" class="state-card error-state">
      <i class="ri-error-warning-line"></i>
      <strong>润色工作台加载失败</strong>
      <span>{{ loadError }}</span>
      <button @click="load"><i class="ri-refresh-line"></i> 重试</button>
    </section>

    <template v-else>
      <div v-if="draftError" class="inline-error" role="alert">
        <span>本机草稿保存不可用，请保持页面打开或复制原文备份。</span>
        <button @click="persistDrafts">重试保存草稿</button>
      </div>
      <section v-if="!settingsOnly" class="workbench-grid">
        <article class="editor-card">
          <div class="section-title compact">
            <h2 class="pane-title">润色前</h2>
            <div class="pane-actions">
              <small class="char-count">{{ originalText.length }} / 12000</small>
              <button
                v-if="originalText.length > 0 && !running"
                type="button"
                class="pane-action-button clear-button"
                @click="clearOriginal"
              >
                <i class="ri-delete-bin-line"></i> 清空
              </button>
            </div>
          </div>
          <textarea
            ref="originalInput"
            v-model="originalText"
            maxlength="12000"
            aria-label="待润色原文"
            placeholder="粘贴或输入待润色原文（⌘/Ctrl + Enter 开始润色）"
            @keydown="onOriginalKeydown"
          ></textarea>
          <div v-if="runError" class="inline-error">
            <i class="ri-error-warning-line"></i><span>{{ runError }}</span>
            <button :disabled="running" @click="run">重试</button>
          </div>
          <button type="button" class="run-button" :disabled="!canRun" @click="run">
            <i :class="running ? 'ri-loader-4-line spin' : 'ri-sparkling-2-line'"></i>
            <span>{{ runLabel }}</span>
            <kbd v-if="!running" class="run-shortcut">⌘/Ctrl + Enter</kbd>
          </button>
          <p v-if="promptDirty" class="method-notice">
            润色方法有未保存修改；开始时会先保存，并用于后续润色。<button
              type="button"
              @click="showMethod"
            >
              查看修改
            </button>
          </p>
        </article>

        <article class="result-card">
          <div class="section-title compact">
            <h2 class="pane-title">润色后</h2>
            <div v-if="result && !running" class="pane-actions">
              <button
                type="button"
                class="pane-action-button refill-button"
                @click="refillFromResult"
              >
                <i class="ri-arrow-left-up-line"></i> 填入原文继续改
              </button>
              <button type="button" class="pane-action-button copy-button" @click="copyResult">
                <i :class="copyState === 'copied' ? 'ri-check-line' : 'ri-file-copy-line'"></i>
                {{ copyState === 'copied' ? '已复制' : copyState === 'error' ? '复制失败' : '复制' }}
              </button>
            </div>
          </div>
          <div v-if="running && preview">
            <small class="stream-hint">正在生成，完成后可复制</small>
            <pre class="result-text">{{ preview }} ▍</pre>
          </div>
          <div v-else-if="running" class="result-empty active">
            <PolishProgress :message="runProgress" :started-at="pendingJob?.startedAt" />
            <span>可以切换页面，回来后继续查看结果。</span>
          </div>
          <pre v-else-if="result" class="result-text">{{ result.polishedText }}</pre>
          <div v-else class="result-empty">
            <i class="ri-quill-pen-line"></i><strong>还没有润色结果</strong
            ><span>输入原文后开始润色，这里不会填充演示内容。</span>
          </div>
        </article>
      </section>

      <details
        ref="methodSettings"
        class="prompt-card method-settings"
        :open="settingsOnly || methodOpen"
        @toggle="methodOpen = ($event.target as HTMLDetailsElement).open"
      >
        <summary>
          润色方法<span>{{ promptDirty ? '有未保存修改' : '沿用已保存的方法' }}</span>
        </summary>
        <div class="section-title compact">
          <h2 class="pane-title">润色方法</h2>
          <div class="save-status" :class="promptState">
            <template v-if="promptState === 'saving'"
              ><i class="ri-loader-4-line spin"></i> 保存中</template
            >
            <template v-else-if="promptState === 'saved'"
              ><i class="ri-checkbox-circle-line"></i> 已保存</template
            >
            <template v-else-if="promptDirty"><i class="ri-edit-circle-line"></i> 未保存</template>
            <template v-else><i class="ri-cloud-line"></i> 已同步</template>
          </div>
        </div>
        <textarea
          v-model="prompt"
          maxlength="4000"
          aria-label="润色提示词"
          placeholder="写下偏好的语气、结构或风格，如“先给结论，表达简洁”"
        ></textarea>
        <div class="prompt-actions">
          <span>{{ prompt.length }} / 4000</span>
          <button
            type="button"
            class="secondary-button"
            :disabled="!promptDirty || promptSaving || running"
            @click="savePrompt"
          >
            {{ promptState === 'saving' ? '正在保存…' : '保存润色方法' }}
          </button>
        </div>
        <div v-if="promptError" class="inline-error">
          <i class="ri-error-warning-line"></i><span>{{ promptError }}</span>
          <button :disabled="promptSaving || running" @click="savePrompt">重试</button>
        </div>
      </details>

      <section v-if="!settingsOnly" class="history-card">
        <div class="section-title compact">
          <h2 class="pane-title">历史记录</h2>
          <small>最近 {{ records.length }} 条</small>
        </div>
        <div v-if="records.length === 0" class="history-empty">
          <i class="ri-history-line"></i><strong>还没有润色记录</strong
          ><span>首次成功润色后会自动保存在这里。</span>
        </div>
        <div v-else class="history-list">
          <details v-for="record in records" :key="record.id">
            <summary>
              <span
                ><time>{{ formatTime(record.createdAt) }}</time
                ><b>{{ record.originalText }}</b></span
              >
              <i class="ri-arrow-down-s-line"></i>
            </summary>
            <div class="history-compare">
              <article>
                <span>润色前</span>
                <pre>{{ record.originalText }}</pre>
              </article>
              <article>
                <span>润色后</span>
                <pre>{{ record.polishedText }}</pre>
              </article>
            </div>
            <div class="history-prompt">
              <i class="ri-command-line"></i><span>{{ record.promptSnapshot }}</span>
            </div>
            <button class="reuse-button" @click="reuse(record)">
              <i class="ri-restart-line"></i> 再次使用这段原文
            </button>
          </details>
        </div>
      </section>
    </template>
  </component>
</template>

<style scoped>
.polish-page.embedded-settings {
  max-width: none;
  padding: 20px 24px;
  margin: 0;
}
.embedded-settings .prompt-card {
  margin: 0;
  border: 0;
  box-shadow: none;
  padding: 0;
}
.embedded-settings .method-settings > summary {
  display: none;
}
@media (max-width: 650px) {
  .polish-page.embedded-settings {
    padding: 16px;
  }
}
</style>

<style scoped>
.method-notice {
  font-size: var(--wao-font-help);
  color: var(--wao-text-3);
  line-height: 1.65;
  margin: 10px 0 0;
}
.method-settings {
  margin-top: 14px;
}
.method-settings > summary {
  cursor: pointer;
  font-size: var(--wao-font-body);
  font-weight: 600;
  line-height: 1.6;
  color: var(--wao-text);
}
.method-settings > summary span {
  margin-left: 10px;
  font-size: var(--wao-font-help);
  font-weight: 400;
  color: var(--wao-text-3);
}
.method-settings[open] > summary {
  margin-bottom: 14px;
}
.method-notice button {
  border: 0;
  background: transparent;
  color: var(--wao-primary-text);
  cursor: pointer;
  text-decoration: underline;
  font: inherit;
}
.method-settings > summary:focus-visible,
.method-notice button:focus-visible,
.header-action:focus-visible,
.pane-action-button:focus-visible,
.secondary-button:focus-visible,
.reuse-button:focus-visible,
.run-button:focus-visible {
  outline: 2px solid var(--wao-primary-text);
  outline-offset: 2px;
}
.polish-page {
  max-width: none;
  margin: 0 auto;
  padding: 22px 28px 64px;
  color: var(--wao-text);
}
.page-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  margin-bottom: 16px;
}
h1 {
  margin: 0;
  font-size: var(--wao-font-title);
  line-height: 1.3;
  display: inline-flex;
  align-items: center;
  gap: 8px;
}
h1 i {
  color: var(--wao-primary-text);
}
.header-action {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 6px 11px;
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-card);
  color: var(--wao-text-2);
  font-size: var(--wao-font-help);
  font-weight: 500;
  cursor: pointer;
  white-space: nowrap;
}
.header-action:hover {
  background: var(--wao-bg-hover);
  color: var(--wao-text);
}
.prompt-card,
.editor-card,
.result-card,
.history-card,
.state-card {
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-card);
  background: var(--wao-bg-card);
  box-shadow: none;
}
.prompt-card,
.editor-card,
.result-card,
.history-card {
  padding: 16px 18px;
}
.editor-card,
.result-card {
  display: flex;
  flex-direction: column;
  min-width: 0;
}
.section-title {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  min-height: 30px;
}
.pane-title {
  margin: 0;
  font-size: var(--wao-font-section);
  font-weight: 600;
  color: var(--wao-text);
  line-height: 1.35;
  white-space: nowrap;
}
.pane-actions {
  display: inline-flex;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
  flex-wrap: wrap;
}
.section-title small,
.char-count,
.stream-hint {
  color: var(--wao-text-3);
  font-size: var(--wao-font-help);
  font-variant-numeric: tabular-nums;
}
.save-status {
  color: var(--wao-text-3);
  font-size: var(--wao-font-help);
}
.save-status.saving,
.save-status.saved {
  color: var(--wao-primary-text);
}
.save-status.error {
  color: var(--wao-danger-strong);
}
.prompt-card textarea,
.editor-card textarea {
  width: 100%;
  box-sizing: border-box;
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-nav);
  outline: 0;
  resize: vertical;
  background: var(--wao-bg-sub);
  color: var(--wao-text);
  font-family: inherit;
  font-size: var(--wao-font-body);
  line-height: 1.7;
}
.prompt-card textarea {
  min-height: 140px;
  margin-top: 12px;
  padding: 13px 14px;
}
.editor-card textarea {
  flex: 1;
  min-height: 320px;
  margin-top: 12px;
  padding: 14px 15px;
}
textarea:focus {
  border-color: color-mix(in srgb, var(--wao-primary) 55%, var(--wao-line));
  box-shadow: none;
}
.prompt-actions {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-top: 10px;
}
.prompt-actions > span {
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
  font-variant-numeric: tabular-nums;
}
button {
  font: inherit;
}
.secondary-button,
.pane-action-button,
.reuse-button,
.state-card button {
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-card);
  color: var(--wao-text-2);
  cursor: pointer;
}
.secondary-button:hover:not(:disabled),
.pane-action-button:hover:not(:disabled),
.reuse-button:hover:not(:disabled),
.state-card button:hover:not(:disabled) {
  background: var(--wao-bg-hover);
  color: var(--wao-text);
}
.secondary-button {
  min-width: 102px;
  padding: 7px 12px;
  font-size: var(--wao-font-body);
}
.secondary-button:disabled {
  opacity: 0.4;
  cursor: default;
}
.pane-action-button {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 4px 10px;
  font-size: var(--wao-font-help);
  line-height: 1.4;
  white-space: nowrap;
}
.clear-button {
  border-color: transparent;
  background: transparent;
  color: var(--wao-text-3);
  padding: 4px 8px;
}
.clear-button:hover:not(:disabled) {
  border-color: var(--wao-line);
  background: var(--wao-bg-hover);
  color: var(--wao-text);
}
.workbench-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 14px;
}
.compact {
  align-items: center;
}
.run-button {
  width: 100%;
  min-height: 42px;
  margin-top: 12px;
  border: 0;
  border-radius: var(--wao-radius-nav);
  background: var(--wao-primary);
  color: var(--wao-on-primary);
  cursor: pointer;
  font-weight: 700;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
}
.run-button:hover:not(:disabled) {
  background: var(--wao-primary-hover);
}
.run-button:disabled {
  opacity: 0.45;
  cursor: default;
}
.run-shortcut {
  font-family: var(--wao-font-mono);
  font-size: var(--wao-font-caption);
  font-weight: 500;
  opacity: 0.82;
}
.result-text {
  flex: 1;
  min-height: 320px;
  max-height: 520px;
  box-sizing: border-box;
  margin: 12px 0 0;
  padding: 14px 15px;
  overflow: auto;
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-nav);
  background: var(--wao-bg-sub);
  color: var(--wao-text);
  font-family: inherit;
  font-size: var(--wao-font-body);
  line-height: 1.72;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.result-empty {
  flex: 1;
  min-height: 320px;
  margin-top: 12px;
  border: 1px dashed var(--wao-line);
  border-radius: var(--wao-radius-nav);
  display: grid;
  place-items: center;
  align-content: center;
  gap: 7px;
  color: var(--wao-text-3);
  text-align: center;
}
.result-empty i {
  font-size: 27px;
  color: var(--wao-primary-text);
}
.result-empty strong {
  color: var(--wao-text-2);
  font-size: var(--wao-font-help);
}
.result-empty span {
  max-width: 320px;
  font-size: var(--wao-font-help);
}
.result-empty.active i {
  animation: breathe 1.5s ease-in-out infinite;
}
.inline-error {
  margin-top: 9px;
  padding: 9px 10px;
  border-radius: 8px;
  background: var(--wao-danger-bg);
  color: var(--wao-danger-strong);
  display: flex;
  align-items: center;
  gap: 7px;
  font-size: var(--wao-font-help);
}
.inline-error span {
  flex: 1;
}
.inline-error button {
  border: 0;
  background: transparent;
  color: inherit;
  cursor: pointer;
  font-weight: 700;
}
.history-card {
  margin-top: 14px;
}
.history-empty,
.state-card {
  min-height: 200px;
  display: grid;
  place-items: center;
  align-content: center;
  gap: 7px;
  color: var(--wao-text-weak);
  text-align: center;
}
.history-empty i,
.state-card > i {
  color: var(--wao-primary-text);
  font-size: 25px;
}
.history-empty strong,
.state-card strong {
  color: var(--wao-text-2);
  font-size: var(--wao-font-caption);
}
.history-empty span,
.state-card span {
  font-size: var(--wao-font-caption);
}
.history-list {
  margin-top: 14px;
  display: grid;
  gap: 8px;
}
.history-list details {
  border: 1px solid var(--wao-line);
  border-radius: 10px;
  background: var(--wao-bg-sub);
  overflow: hidden;
}
.history-list summary {
  padding: 11px 13px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  cursor: pointer;
  list-style: none;
}
.history-list summary::-webkit-details-marker {
  display: none;
}
.history-list summary span {
  min-width: 0;
}
.history-list time,
.history-list b {
  display: block;
}
.history-list time {
  color: var(--wao-primary-text);
  font-size: var(--wao-font-caption);
}
.history-list b {
  margin-top: 3px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--wao-text-2);
  font-size: var(--wao-font-caption);
  font-weight: 600;
}
.history-list details[open] summary > i {
  transform: rotate(180deg);
}
.history-compare {
  padding: 0 12px 11px;
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 8px;
}
.history-compare article {
  min-width: 0;
  padding: 11px;
  border: 1px solid var(--wao-line);
  border-radius: 8px;
  background: var(--wao-bg-card);
}
.history-compare article > span {
  color: var(--wao-primary-text);
  font-size: var(--wao-font-caption);
  font-weight: 750;
}
.history-compare pre {
  max-height: 220px;
  margin: 7px 0 0;
  overflow: auto;
  color: var(--wao-text-2);
  font: 10px/1.65 inherit;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.history-prompt {
  margin: 0 12px 10px;
  padding: 9px 10px;
  border-radius: 8px;
  background: color-mix(in srgb, var(--wao-primary) 6%, var(--wao-bg-card));
  display: flex;
  gap: 7px;
  color: var(--wao-text-weak);
  font-size: var(--wao-font-caption);
}
.history-prompt span {
  white-space: pre-wrap;
}
.reuse-button {
  margin: 0 12px 12px;
  padding: 7px 9px;
  font-size: var(--wao-font-body);
}
.error-state button {
  margin-top: 4px;
  padding: 7px 11px;
}
.spin {
  animation: spin 1s linear infinite;
}
@keyframes spin {
  to {
    transform: rotate(360deg);
  }
}
@keyframes breathe {
  50% {
    transform: scale(1.12);
    opacity: 0.65;
  }
}
@container app-main (max-width: 760px) {
  .polish-page {
    padding: 18px 14px 64px;
  }
  .workbench-grid,
  .history-compare {
    grid-template-columns: 1fr;
  }
  .editor-card textarea,
  .result-text,
  .result-empty {
    min-height: 250px;
  }
}
</style>
