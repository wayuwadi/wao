<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { fetchTianrenImage, fetchTianrenVisual, generateTianrenImage, type TianrenVisual } from '@/api/tianren'

const props = defineProps<{ readingId: string; today: boolean; visible: boolean; refreshKey: number; interpreting: boolean }>()
const visual = ref<TianrenVisual | null>(null), loading = ref(false), submitting = ref(false)
const error = ref(''), imageError = ref(''), imageUrl = ref(''), zoomed = ref(false)
const imageLoading = ref(false), pageVisible = ref(document.visibilityState !== 'hidden')
const zoomDialog = ref<HTMLElement | null>(null)
let generation = 0, imageGeneration = 0, disposed = false
let timer: ReturnType<typeof setTimeout> | undefined
let loadedAttempt: string | null = null, pendingRequest: { runId: string; requestId: string } | null = null
let zoomTrigger: HTMLElement | null = null
const active = computed(() => ['QUEUED', 'RUNNING'].includes(visual.value?.state ?? ''))
const canGenerate = computed(() => props.today && visual.value?.retryable && visual.value.interpretationRunId
  && !active.value && !submitting.value && !loading.value && !props.interpreting)
const stateMessage = computed(() => {
  if (props.interpreting) return '正在解读，保存后继续生成本次配图'
  if (loading.value && !visual.value) return '正在读取当日配图'
  if (!props.today && visual.value?.state === 'NOT_GENERATED') return '当日没有保存配图'
  return visual.value?.message || '解读保存后，在这里查看当日配图'
})

function stopPolling() { if (timer) clearTimeout(timer); timer = undefined }
function releaseImage() {
  imageGeneration++
  if (imageUrl.value) URL.revokeObjectURL(imageUrl.value)
  imageUrl.value = ''; loadedAttempt = null; imageLoading.value = false; zoomed.value = false
}
async function loadImage(attempt: string) {
  if (attempt === loadedAttempt && imageUrl.value) return
  const ticket = ++imageGeneration, readingId = props.readingId
  imageLoading.value = true; imageError.value = ''
  try {
    const blob = await fetchTianrenImage(readingId, attempt)
    if (disposed || ticket !== imageGeneration || props.readingId !== readingId) return
    const url = URL.createObjectURL(blob), previous = imageUrl.value
    imageUrl.value = url; loadedAttempt = attempt
    if (previous) URL.revokeObjectURL(previous)
  } catch (cause) {
    if (ticket === imageGeneration && !disposed) imageError.value = cause instanceof Error ? cause.message : '图片读取失败，请重试'
  } finally { if (ticket === imageGeneration) imageLoading.value = false }
}
function applyVisual(result: TianrenVisual) {
  if (visual.value?.interpretationRunId !== result.interpretationRunId) { releaseImage(); pendingRequest = null }
  visual.value = result
  if (result.imageAttemptId) void loadImage(result.imageAttemptId)
  else releaseImage()
}
function schedule() {
  stopPolling()
  if (!disposed && props.visible && pageVisible.value && active.value && !props.interpreting) timer = setTimeout(() => void load(), 5000)
}
async function load() {
  stopPolling()
  const ticket = ++generation, readingId = props.readingId
  loading.value = true; error.value = ''
  try {
    const result = await fetchTianrenVisual(readingId)
    if (disposed || ticket !== generation) return
    applyVisual(result)
  } catch (cause) {
    if (ticket === generation && !disposed) error.value = cause instanceof Error ? cause.message : '配图状态读取失败，请重试'
  } finally {
    if (ticket === generation && !disposed) { loading.value = false; schedule() }
  }
}
async function generate() {
  if (!canGenerate.value || !visual.value?.interpretationRunId) return
  const runId = visual.value.interpretationRunId, ticket = ++generation, readingId = props.readingId
  stopPolling(); submitting.value = true; error.value = ''
  if (pendingRequest?.runId !== runId) pendingRequest = { runId, requestId: crypto.randomUUID() }
  try {
    const result = await generateTianrenImage(readingId, runId, pendingRequest.requestId)
    if (disposed || ticket !== generation) return
    applyVisual(result); pendingRequest = null
  } catch (cause) {
    if (ticket !== generation || disposed) return
    error.value = cause instanceof Error ? cause.message : '配图请求未确认，请重试'
    const status = (cause as { status?: number; response?: { status?: number } })?.status ?? (cause as { response?: { status?: number } })?.response?.status
    if (status === 409) { pendingRequest = null; void load() }
  } finally { if (!disposed && props.readingId === readingId) { submitting.value = false; schedule() } }
}
function onVisibility() { pageVisible.value = document.visibilityState !== 'hidden'; if (pageVisible.value && props.visible) void load(); else stopPolling() }
function openZoom(event: MouseEvent) { zoomTrigger = event.currentTarget as HTMLElement; zoomed.value = true }
function closeZoom() { zoomed.value = false; zoomTrigger?.focus() }
function imageFailed() { loadedAttempt = null; imageError.value = '图片暂时无法显示，请重新读取图片' }
function trapZoom(event: KeyboardEvent) {
  if (event.key === 'Escape') { event.preventDefault(); closeZoom() }
  if (event.key === 'Tab') { event.preventDefault(); zoomDialog.value?.querySelector<HTMLButtonElement>('button')?.focus() }
}
watch(zoomed, value => { if (value) void Promise.resolve().then(() => zoomDialog.value?.querySelector<HTMLButtonElement>('button')?.focus()) })
watch(() => props.readingId, () => { generation++; stopPolling(); releaseImage(); visual.value = null; pendingRequest = null; error.value = ''; imageError.value = ''; submitting.value = false; void load() }, { immediate: true })
watch(() => props.refreshKey, () => { releaseImage(); visual.value = null; pendingRequest = null; void load() })
watch(() => [props.visible, props.interpreting], () => { if (props.visible && !props.interpreting && pageVisible.value) void load(); else stopPolling() })
onMounted(() => document.addEventListener('visibilitychange', onVisibility))
onBeforeUnmount(() => { disposed = true; generation++; stopPolling(); releaseImage(); document.removeEventListener('visibilitychange', onVisibility) })
</script>

<template>
  <section class="visual-card" aria-label="当日卦意配图" :aria-busy="active || submitting">
    <header><span><i class="ri-image-2-line" aria-hidden="true"></i> 卦意配图</span><small>变与不变，一眼照见</small></header>
    <button v-if="imageUrl && !interpreting" class="image-button" type="button" aria-label="放大查看卦意配图" @click="openZoom">
      <img :src="imageUrl" :alt="visual?.title || '当日卦意配图'" @error="imageFailed" />
      <span class="zoom-hint"><i class="ri-zoom-in-line" aria-hidden="true"></i> 放大</span>
    </button>
    <div v-else class="image-placeholder" role="status">
      <i :class="active || interpreting || loading ? 'ri-time-line' : 'ri-landscape-line'" aria-hidden="true"></i>
      <span>{{ imageError || error || stateMessage }}</span>
      <div v-if="active || interpreting || loading" class="visual-progress" aria-hidden="true"><span class="visual-progress-bar"></span></div>
      <small v-if="active">关闭页面后仍会继续，重新打开可查看结果</small>
    </div>
    <div v-if="visual?.title && !interpreting" class="visual-title">{{ visual.title }}</div>
    <div v-if="visual?.change && visual?.keep && !interpreting" class="meaning">
      <div><strong>变 · 调整行动</strong><p>{{ visual.change }}</p></div><div class="keep"><strong>不变 · 保持原则</strong><p>{{ visual.keep }}</p></div>
    </div>
    <footer><span role="status">{{ submitting ? '正在提交配图请求' : imageLoading ? '正在读取图片' : stateMessage }}</span><button v-if="canGenerate" type="button" class="visual-action" @click="generate">{{ visual?.state === 'FAILED' ? '仅重试配图' : visual?.imageAttemptId ? '重新配图' : '生成配图' }}</button></footer>
    <div v-if="error || imageError" class="visual-error" role="alert"><span>{{ error || imageError }}</span><button v-if="imageError && visual?.imageAttemptId" type="button" :disabled="imageLoading" @click="loadImage(visual.imageAttemptId)">重新读取图片</button><button v-else type="button" :disabled="loading" @click="load">重新读取状态</button></div>
    <Teleport to="body"><div v-if="zoomed && imageUrl" class="zoom-overlay" @click.self="closeZoom"><section ref="zoomDialog" class="zoom-dialog" role="dialog" aria-modal="true" aria-label="卦意配图大图" @keydown="trapZoom"><header><strong>{{ visual?.title || '卦意配图' }}</strong><button type="button" aria-label="关闭大图" @click="closeZoom"><i class="ri-close-line" aria-hidden="true"></i></button></header><img :src="imageUrl" :alt="visual?.title || '当日卦意配图'" /><p>配图用于理解本次解读中的变与不变。</p></section></div></Teleport>
  </section>
</template>

<style scoped>
.visual-card { min-width: 0; overflow: hidden; border: 1px solid var(--wao-line); background: var(--wao-bg-card); color: var(--wao-text); border-radius: var(--wao-radius-card); }
header, footer { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 10px 12px; font-size: var(--wao-font-caption); }
header { border-bottom: 1px solid var(--wao-divider); color: var(--wao-text); font-weight: 500; }
header small, footer { color: var(--wao-text-3); font-size: var(--wao-font-help); font-weight: 400; }
footer { border-top: 1px solid var(--wao-divider); flex-wrap: wrap; }
button { cursor: pointer; color: var(--wao-text); background: var(--wao-bg-sub); border: 1px solid var(--wao-line); border-radius: 7px; padding: 4px 10px; font: inherit; font-size: var(--wao-font-help); }
button:hover { background: var(--wao-bg-hover); }
button:focus-visible { outline: 2px solid var(--wao-primary); outline-offset: 2px; }
.visual-action { background: var(--wao-primary); border-color: var(--wao-primary); color: var(--wao-on-primary); font-weight: 500; }
.visual-action:hover { background: var(--wao-primary-hover); border-color: var(--wao-primary-hover); }
.image-button { display: block; position: relative; border: 0; border-radius: 0; padding: 0; width: 100%; background: var(--wao-bg-sub); }
.image-button img { display: block; width: 100%; aspect-ratio: 2 / 1; object-fit: contain; }
.zoom-hint { position: absolute; bottom: 8px; right: 8px; padding: 3px 8px; background: var(--wao-bg-card); color: var(--wao-text); border: 1px solid var(--wao-line); border-radius: 6px; font-size: var(--wao-font-help); }
.image-placeholder { aspect-ratio: 2 / 1; box-sizing: border-box; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 10px; padding: 16px; background: var(--wao-bg-sub); color: var(--wao-text-2); font-size: var(--wao-font-caption); text-align: center; }
.image-placeholder i { font-size: var(--wao-font-stat); color: var(--wao-primary-text); }
.image-placeholder small { font-size: var(--wao-font-help); color: var(--wao-text-3); }
.visual-progress { width: 120px; height: 4px; border-radius: var(--wao-radius-pill); background: var(--wao-line); overflow: hidden; }
.visual-progress-bar { display: block; width: 55%; height: 100%; border-radius: inherit; background: var(--wao-primary); }
.visual-title { font-weight: 600; font-size: 15px; color: var(--wao-text); padding: 10px 12px 0; overflow-wrap: anywhere; }
.meaning { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; padding: 12px; font-size: var(--wao-font-caption); line-height: 1.65; color: var(--wao-text-2); }
.meaning strong { color: var(--wao-warning-strong); }
.meaning .keep strong { color: var(--wao-success-strong, var(--wao-primary-text)); }
.meaning p { margin: 4px 0 0; overflow-wrap: anywhere; }
.visual-error { padding: 10px 12px; color: var(--wao-danger-strong); background: var(--wao-danger-bg); font-size: var(--wao-font-caption); display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.zoom-overlay { position: fixed; inset: 0; z-index: 1200; display: flex; align-items: center; justify-content: center; padding: 16px; background: var(--wao-mask-bg); }
.zoom-dialog { width: min(100%, 1000px); max-height: calc(100dvh - 32px); overflow: auto; background: var(--wao-bg-card); color: var(--wao-text); border: 1px solid var(--wao-line); border-radius: 14px; padding: 12px; box-sizing: border-box; }
.zoom-dialog img { width: 100%; display: block; border-radius: 8px; }
.zoom-dialog p { font-size: var(--wao-font-caption); color: var(--wao-text-3); }
</style>
