<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
import type { PDFDocumentLoadingTask, PDFDocumentProxy, RenderTask } from 'pdfjs-dist'
import WaoButton from '@/components/ui/WaoButton.vue'

const props = defineProps<{ bytes: ArrayBuffer; initialPage?: number }>()
const canvas = ref<HTMLCanvasElement>()
const page = ref(1)
const pages = ref(0)
const loading = ref(true)
const error = ref('')
let document: PDFDocumentProxy | undefined
let task: PDFDocumentLoadingTask | undefined
let renderTask: RenderTask | undefined
let disposed = false

async function render(target: number) {
  if (!document || loading.value || target < 1 || target > pages.value) return
  loading.value = true
  error.value = ''
  try {
    const sheet = await document.getPage(target)
    if (disposed) return
    const base = sheet.getViewport({ scale: 1 })
    const viewport = sheet.getViewport({ scale: Math.min(1.5, 2000 / Math.max(base.width, base.height)) })
    await nextTick()
    if (disposed || !canvas.value) return
    canvas.value.width = Math.ceil(viewport.width)
    canvas.value.height = Math.ceil(viewport.height)
    // PDF.js uses animation frames for display rendering. Native windows can
    // suspend them while the file preview is being opened or a tab is hidden.
    renderTask = sheet.render({ canvas: canvas.value, viewport, intent: 'print' })
    await renderTask.promise
    if (!disposed) page.value = target
  } catch {
    if (!disposed) error.value = '此页暂时无法显示，请下载原文件。'
  } finally {
    if (!disposed) loading.value = false
  }
}

onMounted(async () => {
  try {
    const [pdf, { default: workerSrc }] = await Promise.all([
      import('pdfjs-dist/legacy/build/pdf.mjs'),
      import('pdfjs-dist/legacy/build/pdf.worker.min.mjs?url'),
    ])
    if (disposed) return
    pdf.GlobalWorkerOptions.workerSrc = workerSrc
    task = pdf.getDocument({ data: new Uint8Array(props.bytes.slice(0)), useWasm: false })
    document = await task.promise
    if (disposed) return
    pages.value = document.numPages
    loading.value = false
    await render(Math.max(1, Math.min(pages.value, props.initialPage || 1)))
  } catch {
    if (!disposed) {
      error.value = '此 PDF 暂时无法预览，请下载原文件。'
      loading.value = false
    }
  }
})
onBeforeUnmount(() => {
  disposed = true
  renderTask?.cancel()
  void task?.destroy().catch(() => {})
})
</script>

<template>
  <div class="chat-pdf" :aria-busy="loading">
    <nav v-if="pages > 1" aria-label="PDF 分页" class="pdf-navigation">
      <WaoButton :disabled="page === 1 || loading" @click="render(page - 1)">上一页</WaoButton>
      <span role="status">{{ page }} / {{ pages }}</span>
      <WaoButton :disabled="page === pages || loading" @click="render(page + 1)">下一页</WaoButton>
    </nav>
    <p v-if="loading" role="status" class="pdf-state">正在渲染 PDF…</p>
    <p v-else-if="error" role="alert" class="pdf-state">{{ error }}</p>
    <div class="pdf-sheet">
      <canvas ref="canvas" v-show="!loading && !error" :aria-label="'PDF 第 ' + page + ' 页'" />
    </div>
  </div>
</template>

<style scoped>
.chat-pdf { display: flex; flex-direction: column; min-height: 0; flex: 1; }
.pdf-navigation {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: center;
  gap: var(--wao-space-1);
  padding: var(--wao-space-1);
  border-bottom: 1px solid var(--wao-line);
}
.pdf-state { margin: var(--wao-space-2); text-align: center; color: var(--wao-text-3); }
.pdf-sheet { flex: 1; min-height: 0; overflow: auto; padding: var(--wao-space-1); text-align: center; }
.pdf-sheet canvas { display: block; margin: auto; max-width: 100%; height: auto; }
</style>
