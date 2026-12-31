<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import WaoButton from '@/components/ui/WaoButton.vue'
import SettingsDialogShell from '@/components/ui/SettingsDialogShell.vue'
import { useTheme } from '@/composables/theme'
import { fetchDrawingPhoto, startDrawingPhoto } from '@/api/drawings'
import { uploadReferenceImage } from '@/api/referenceImages'
import { createDrawingPhotoScene, parseDrawingPhotoPlan } from '@/utils/drawingPhotoScene'

const props = defineProps<{
  owner: string
  saveDrawing: (title: string, scene: string, requestId: string) => Promise<void>
  downloadDrawing: (title: string, scene: string) => void
}>()
const emit = defineEmits<{ close: [] }>()
const { effective } = useTheme()
type Draft = { referenceId: string; requestId: string; runId?: string }
const key = `wao:drawing-photo:${props.owner}`
const newRequestId = () => crypto.randomUUID().replace(/-/g, '')
const requests = new AbortController()
const file = shallowRef<File>()
const photoUrl = ref('')
const previewUrl = ref('')
const title = ref('')
const scene = ref('')
const status = ref('')
const error = ref('')
const uncertainties = ref<string[]>([])
const zoomed = ref(false)
const working = ref(false)
const saving = ref(false)
const restart = ref(false)
const uploadInput = ref<HTMLInputElement>()
const chooseTrigger = ref<HTMLButtonElement>()
const titleInput = ref<HTMLInputElement>()
const draft = ref<Draft>()
let pollTimer: number | undefined

const canRecognize = computed(() => !working.value && !saving.value && !!(file.value || draft.value))
const hasPreview = computed(() => !!scene.value && !!previewUrl.value)
const sourceUrl = computed(() => photoUrl.value ||
  (draft.value ? `/api/reference-images/${draft.value.referenceId}/raw` : ''))

function onKeydown(event: KeyboardEvent) {
  if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing || saving.value) return
  event.preventDefault()
  emit('close')
}

function clearPollTimer() {
  if (pollTimer !== undefined) {
    window.clearTimeout(pollTimer)
    pollTimer = undefined
  }
}

function waitPoll(signal: AbortSignal) {
  return new Promise<void>((resolve) => {
    clearPollTimer()
    const done = () => {
      clearPollTimer()
      signal.removeEventListener('abort', done)
      resolve()
    }
    if (signal.aborted) {
      resolve()
      return
    }
    signal.addEventListener('abort', done, { once: true })
    pollTimer = window.setTimeout(done, 2000)
  })
}

function remember(value?: Draft) {
  draft.value = value
  try {
    if (value) sessionStorage.setItem(key, JSON.stringify(value))
    else sessionStorage.removeItem(key)
  } catch { /* 识别仍可在当前弹窗继续。 */ }
}

function restoreJob() {
  try {
    const value = JSON.parse(sessionStorage.getItem(key) ?? 'null') as Draft | null
    if (value && /^[a-f0-9]{32}$/.test(value.referenceId) && /^[a-f0-9]{32}$/.test(value.requestId) &&
        (!value.runId || /^ac[a-f0-9]{24}$/.test(value.runId))) {
      draft.value = value
      void recognize()
    }
  } catch { /* 已失效的草稿不会影响选择新照片。 */ }
}

function clearPreview() {
  if (previewUrl.value) URL.revokeObjectURL(previewUrl.value)
  previewUrl.value = ''
  scene.value = ''
  uncertainties.value = []
  zoomed.value = false
}

function selectPhoto(event: Event) {
  const input = event.target as HTMLInputElement
  const selected = input.files?.[0]
  if (!selected || working.value || saving.value) return
  if (!/\.(?:jpe?g|png|webp)$/i.test(selected.name) || !selected.size || selected.size > 10 * 1024 * 1024) {
    error.value = '请选择 10 MB 以内的 JPG、PNG 或 WebP 照片。'
    input.value = ''
    return
  }
  remember()
  clearPreview()
  restart.value = false
  status.value = ''
  error.value = ''
  file.value = selected
  input.value = ''
  if (photoUrl.value) URL.revokeObjectURL(photoUrl.value)
  photoUrl.value = URL.createObjectURL(selected)
}

async function recognize() {
  if (!canRecognize.value) return
  const { signal } = requests
  working.value = true
  error.value = ''
  let failedResult = false
  try {
    let current = draft.value
    if (!current && file.value) {
      status.value = '正在上传照片…'
      const image = await uploadReferenceImage(file.value, signal)
      signal.throwIfAborted()
      current = { referenceId: image.id, requestId: newRequestId() }
      remember(current)
    }
    if (!current) return
    if (restart.value) {
      current = { referenceId: current.referenceId, requestId: newRequestId() }
      remember(current)
      restart.value = false
    }
    status.value = '正在读取识别任务…'
    let job = current.runId
      ? await fetchDrawingPhoto(current.runId, signal)
      : await startDrawingPhoto(current.referenceId, current.requestId, signal)
    signal.throwIfAborted()
    remember({ ...current, runId: job.id })
    while (job.status === 'queued' || job.status === 'running') {
      status.value = job.status === 'queued' ? '等待本机 Codex 处理…' : '正在识别内容并分析分区和连线…'
      await waitPoll(signal)
      signal.throwIfAborted()
      job = await fetchDrawingPhoto(job.id, signal)
    }
    signal.throwIfAborted()
    if (job.status !== 'succeeded' || !job.result) {
      failedResult = true
      throw new Error(job.message || '识别未完成，请重试。')
    }
    status.value = '正在排版并生成预览…'
    failedResult = true
    const plan = parseDrawingPhotoPlan(job.result)
    const { sceneJson: nextScene, uncertainties: reviewItems } = await createDrawingPhotoScene(plan)
    failedResult = false
    const { renderDrawingImage } = await import('@/utils/drawingImageExport')
    const blob = await renderDrawingImage(nextScene, 'png', 3400)
    signal.throwIfAborted()
    clearPreview()
    scene.value = nextScene
    previewUrl.value = URL.createObjectURL(blob)
    title.value = plan.title
    uncertainties.value = reviewItems
  } catch (cause) {
    if (signal.aborted) return
    restart.value = failedResult
    error.value = cause instanceof Error ? cause.message : '无法生成预览，请重试。'
  } finally {
    working.value = false
    status.value = ''
  }
}

async function save() {
  const current = draft.value
  if (!hasPreview.value || !title.value.trim() || !current || saving.value) return
  saving.value = true
  error.value = ''
  try {
    await props.saveDrawing(title.value.trim(), scene.value, current.requestId)
    remember()
    emit('close')
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '保存失败，可重试或下载草图。'
  } finally {
    saving.value = false
  }
}

watch(hasPreview, async (ready) => {
  if (!ready) return
  await nextTick()
  titleInput.value?.focus()
})

onMounted(async () => {
  window.addEventListener('keydown', onKeydown)
  restoreJob()
  await nextTick()
  if (hasPreview.value) titleInput.value?.focus()
  else chooseTrigger.value?.focus()
})

onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKeydown)
  clearPollTimer()
  requests.abort()
  if (photoUrl.value) URL.revokeObjectURL(photoUrl.value)
  if (previewUrl.value) URL.revokeObjectURL(previewUrl.value)
})
</script>

<template>
  <SettingsDialogShell
    title="拍照转草图"
    :width="hasPreview ? '1120px' : '600px'"
    :theme="effective"
    height="auto"
    appearance="compact"
    :close-disabled="saving"
    @close="emit('close')"
  >
    <div class="photo-body">
      <button
        v-if="!hasPreview"
        ref="chooseTrigger"
        type="button"
        class="choose-surface"
        autofocus
        :disabled="working || saving"
        @click="uploadInput?.click()"
      >
        <i class="ri-image-add-line" aria-hidden="true"></i>
        <strong>{{ file || draft ? '换一张照片' : '选择白板或手绘照片' }}</strong>
        <span>JPG / PNG / WebP，最大 10 MB</span>
      </button>
      <input ref="uploadInput" type="file" accept=".jpg,.jpeg,.png,.webp" hidden @change="selectPhoto" />
      <div v-if="hasPreview" class="preview-controls">
        <label>
          <span>草图名称</span>
          <input ref="titleInput" v-model="title" maxlength="128" :disabled="saving" />
        </label>
        <WaoButton variant="secondary" @click="zoomed = !zoomed">
          {{ zoomed ? '适应窗口' : '放大查看' }}
        </WaoButton>
      </div>
      <div v-if="sourceUrl || previewUrl" class="previews" :class="{ 'has-both': sourceUrl && previewUrl }">
        <figure v-if="sourceUrl">
          <figcaption>原照片</figcaption>
          <div class="preview-frame"><img :src="sourceUrl" alt="原始白板或手绘图" /></div>
        </figure>
        <figure v-if="previewUrl">
          <figcaption>草图预览{{ uncertainties.length ? ` · ${uncertainties.length} 处待核对` : '' }}</figcaption>
          <div class="preview-frame" :class="{ zoomed }" tabindex="0">
            <img :src="previewUrl" alt="识别生成的可编辑草图预览" />
          </div>
        </figure>
      </div>
      <details v-if="uncertainties.length" class="photo-uncertainties">
        <summary>查看待核对内容（{{ uncertainties.length }}）</summary>
        <ul><li v-for="(item, index) in uncertainties" :key="index">{{ item }}</li></ul>
      </details>
      <p v-if="status" class="photo-status" role="status">{{ status }}</p>
      <p v-if="error" class="photo-error" role="alert">{{ error }}</p>
    </div>
    <template #footer>
      <div class="photo-actions">
        <template v-if="hasPreview">
          <WaoButton variant="secondary" :disabled="saving" @click="uploadInput?.click()">换一张照片</WaoButton>
          <WaoButton variant="secondary" :disabled="saving" @click="downloadDrawing(title.trim(), scene)">下载草图</WaoButton>
          <WaoButton variant="primary" :loading="saving" :disabled="!title.trim()" @click="save">保存为新草图</WaoButton>
        </template>
        <template v-else>
          <WaoButton variant="secondary" @click="emit('close')">{{ working && draft ? '稍后查看' : '关闭' }}</WaoButton>
          <WaoButton variant="primary" :disabled="!canRecognize" :loading="working" @click="recognize">
            {{ restart ? '重新识别' : draft ? '继续识别' : '识别并预览' }}
          </WaoButton>
        </template>
      </div>
    </template>
  </SettingsDialogShell>
</template>

<style scoped>
.photo-body {
  display: grid;
  gap: var(--wao-space-2);
  padding: var(--wao-space-2) var(--wao-space-3) var(--wao-space-3);
}
.photo-body p {
  margin: 0;
}
.photo-status {
  color: var(--wao-text-2);
  font-size: var(--wao-font-help);
}
.photo-error {
  color: var(--wao-danger-strong);
  font-size: var(--wao-font-help);
}
.choose-surface {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: var(--wao-space-1);
  width: 100%;
  min-height: 156px;
  padding: var(--wao-space-3);
  border: 1px dashed var(--wao-line-strong);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-sub);
  color: var(--wao-text-2);
  font: inherit;
  cursor: pointer;
  transition: border-color 0.15s ease, background-color 0.15s ease;
}
.choose-surface:hover:not(:disabled) {
  border-color: var(--wao-text-3);
  background: var(--wao-bg-hover);
  color: var(--wao-text);
}
.choose-surface:focus-visible {
  outline: 2px solid var(--wao-primary);
  outline-offset: 2px;
}
.choose-surface:disabled {
  opacity: 0.6;
  cursor: not-allowed;
}
.choose-surface i {
  font-size: var(--wao-font-stat);
  color: var(--wao-text-2);
}
.choose-surface strong {
  font-size: var(--wao-font-body);
  font-weight: var(--wao-weight-heading);
  color: var(--wao-text);
}
.choose-surface span {
  font-size: var(--wao-font-caption);
  color: var(--wao-text-3);
}
.preview-controls,
.photo-actions {
  display: flex;
  align-items: center;
  gap: var(--wao-space-1);
  flex-wrap: wrap;
}
.preview-controls label {
  display: flex;
  align-items: center;
  gap: var(--wao-space-1);
  flex: 1;
  font-size: var(--wao-font-caption);
  font-weight: var(--wao-weight-heading);
  color: var(--wao-text-2);
}
.preview-controls input {
  min-width: 0;
  flex: 1;
  min-height: var(--wao-control-height);
  padding: 0 var(--wao-space-1);
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-card);
  color: var(--wao-text);
  font: inherit;
  font-size: var(--wao-font-body);
}
.preview-controls input:focus-visible {
  outline: 2px solid var(--wao-primary);
  outline-offset: 1px;
}
.photo-actions {
  justify-content: flex-end;
}
.previews {
  display: grid;
  gap: var(--wao-space-2);
  min-width: 0;
}
.previews.has-both {
  grid-template-columns: minmax(0, 1fr) minmax(0, 1.6fr);
}
figure {
  margin: 0;
  min-width: 0;
}
figcaption {
  margin-bottom: var(--wao-space-1);
  font-size: var(--wao-font-caption);
  font-weight: var(--wao-weight-heading);
  color: var(--wao-text-2);
}
.preview-frame {
  overflow: auto;
  max-height: min(48dvh, 540px);
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-sub);
}
img {
  display: block;
  width: 100%;
  max-height: min(48dvh, 540px);
  object-fit: contain;
}
.zoomed img {
  width: auto;
  max-height: none;
}
.photo-uncertainties {
  color: var(--wao-text-2);
  font-size: var(--wao-font-help);
}
summary {
  cursor: pointer;
}
ul {
  margin-bottom: 0;
}
@media (max-width: 650px) {
  .previews.has-both {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
