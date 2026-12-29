<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { NodeViewWrapper, type NodeViewProps } from '@tiptap/vue-3'
import { closeHistory } from '@tiptap/pm/history'
import DOMPurify from 'dompurify'
import WaoPopover from './WaoPopover.vue'
import {
  MERMAID_TEMPLATES,
  detectMermaidDiagramTitle,
  detectMermaidThemeMode,
  enhanceMermaidSvg,
  formatMermaidError,
  getMermaidThemeConfig,
  runMermaidSerialized,
  type MermaidTemplate,
  type MermaidThemeMode,
} from '@/utils/mermaidTheme'

const props = defineProps<NodeViewProps>()

const rootEl = ref<HTMLElement | null>(null)
const codeInputEl = ref<HTMLTextAreaElement | null>(null)
const templateTriggerEl = ref<HTMLButtonElement | null>(null)
const fullscreenTriggerEl = ref<HTMLButtonElement | null>(null)
const fullscreenCloseEl = ref<HTMLButtonElement | null>(null)

const svg = ref('')
const svgBaseWidth = ref<number | null>(null)
const error = ref('')
const rendering = ref(false)
const editing = ref(false)
const composing = ref(false)
const draft = ref(String(props.node.attrs.source ?? ''))
const zoom = ref(100)
const fullZoom = ref(100)
const fullscreenOpen = ref(false)
const templateMenuOpen = ref(false)
const exported = ref(false)
const themeMode = ref<MermaidThemeMode>(detectMermaidThemeMode())

const ZOOM_MIN = 50
const ZOOM_MAX = 200
const ZOOM_STEP = 25
const LIVE_DEBOUNCE_MS = 260

let renderSeq = 0
let debounceTimer: ReturnType<typeof setTimeout> | null = null
let exportResetTimer: ReturnType<typeof setTimeout> | null = null
let themeObserver: MutationObserver | null = null

const isEditable = computed(() => props.editor.isEditable)
const activeSource = computed(() => (editing.value ? draft.value : String(props.node.attrs.source ?? '')))
const diagramTitle = computed(() => detectMermaidDiagramTitle(activeSource.value))
const isDirty = computed(() => draft.value !== String(props.node.attrs.source ?? ''))

const previewSvgStyle = computed<Record<string, string | undefined>>(() => {
  const base = svgBaseWidth.value
  if (zoom.value === 100) {
    return base ? { width: `min(100%, ${Math.round(base)}px)` } : { width: '100%' }
  }
  if (base) {
    return { width: `${Math.round((base * zoom.value) / 100)}px` }
  }
  return { width: `${zoom.value}%` }
})

const fullscreenSvgStyle = computed<Record<string, string | undefined>>(() => {
  const base = Math.max(svgBaseWidth.value ?? 820, 820)
  const scaled = Math.round((base * fullZoom.value) / 100)
  if (fullZoom.value === 100) {
    return { width: `min(100%, ${scaled}px)` }
  }
  return { width: `${scaled}px` }
})

function extractSvgWidth(rawSvg: string): number | null {
  const viewBoxMatch = /viewBox=["'][\d.\-]+\s+[\d.\-]+\s+([\d.]+)\s+([\d.]+)["']/i.exec(rawSvg)
  if (viewBoxMatch) {
    const parsed = Number.parseFloat(viewBoxMatch[1]!)
    if (Number.isFinite(parsed) && parsed > 40) return parsed
  }
  const widthMatch = /\bwidth=["']([\d.]+)(?:px)?["']/i.exec(rawSvg)
  if (widthMatch) {
    const parsed = Number.parseFloat(widthMatch[1]!)
    if (Number.isFinite(parsed) && parsed > 40) return parsed
  }
  return null
}

function normalizeRenderedSvg(cleanSvg: string, mode: MermaidThemeMode): string {
  return enhanceMermaidSvg(cleanSvg, mode)
}

async function renderSource(sourceText: string) {
  const seq = ++renderSeq
  const trimmed = sourceText.trim()
  if (!trimmed) {
    error.value = '请输入 Mermaid 图表源码'
    return
  }
  if (sourceText.length > 20_000) {
    error.value = '图形源码超过 20000 字符上限'
    return
  }

  rendering.value = true
  try {
    const mode = themeMode.value
    const rendered = await runMermaidSerialized(async () => {
      const mermaid = (await import('mermaid')).default
      const themeConfig = getMermaidThemeConfig(mode)
      mermaid.initialize({
        startOnLoad: false,
        securityLevel: 'strict',
        htmlLabels: false,
        suppressErrorRendering: true,
        maxTextSize: 20_000,
        maxEdges: 500,
        ...themeConfig,
      })
      const renderId = `wao-mermaid-${mode}-${seq}-${Math.random().toString(36).slice(2, 8)}`
      return mermaid.render(renderId, sourceText)
    })
    if (seq !== renderSeq) return
    const clean = DOMPurify.sanitize(rendered.svg, { USE_PROFILES: { svg: true, svgFilters: true } })
    svgBaseWidth.value = extractSvgWidth(clean)
    svg.value = normalizeRenderedSvg(clean, mode)
    error.value = ''
  } catch (cause) {
    if (seq !== renderSeq) return
    // 严格保留上一帧可用 SVG，绝不白屏或销毁上一帧图表。
    error.value = formatMermaidError(cause)
  } finally {
    if (seq === renderSeq) rendering.value = false
  }
}

function scheduleLiveRender() {
  if (composing.value) return
  if (debounceTimer) clearTimeout(debounceTimer)
  debounceTimer = setTimeout(() => {
    debounceTimer = null
    void renderSource(draft.value)
  }, LIVE_DEBOUNCE_MS)
}

function commitSource(nextSource: string) {
  if (!isEditable.value) return
  const current = String(props.node.attrs.source ?? '')
  if (nextSource === current) return
  const pos = typeof props.getPos === 'function' ? props.getPos() : undefined
  if (typeof pos === 'number' && props.editor?.view) {
    props.editor.view.dispatch(closeHistory(props.editor.state.tr))
    const tr = props.editor.state.tr.setNodeMarkup(pos, undefined, {
      ...props.node.attrs,
      source: nextSource,
    })
    props.editor.view.dispatch(tr)
    props.editor.view.dispatch(closeHistory(props.editor.state.tr))
    return
  }
  props.updateAttributes({ source: nextSource })
}

async function openEdit() {
  if (!isEditable.value) return
  draft.value = String(props.node.attrs.source ?? '')
  editing.value = true
  await nextTick()
  codeInputEl.value?.focus()
}

function applyAndClose() {
  if (debounceTimer) {
    clearTimeout(debounceTimer)
    debounceTimer = null
  }
  commitSource(draft.value)
  editing.value = false
  void renderSource(draft.value)
}

function cancelEdit() {
  if (debounceTimer) {
    clearTimeout(debounceTimer)
    debounceTimer = null
  }
  const original = String(props.node.attrs.source ?? '')
  draft.value = original
  editing.value = false
  void renderSource(original)
}

function onDraftInput() {
  scheduleLiveRender()
}

function onCompositionEnd() {
  composing.value = false
  scheduleLiveRender()
}

function onCodeKeydown(event: KeyboardEvent) {
  if (event.isComposing || event.keyCode === 229 || composing.value) return
  if (event.key === 'Escape') {
    event.preventDefault()
    event.stopPropagation()
    cancelEdit()
    return
  }
  if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
    event.preventDefault()
    event.stopPropagation()
    applyAndClose()
  }
}

function applyTemplate(template: MermaidTemplate) {
  templateMenuOpen.value = false
  draft.value = template.source
  commitSource(template.source)
  if (debounceTimer) {
    clearTimeout(debounceTimer)
    debounceTimer = null
  }
  void renderSource(template.source)
  if (editing.value) {
    void nextTick(() => codeInputEl.value?.focus())
  }
}

function stepZoom(delta: number, isFull = false) {
  const target = isFull ? fullZoom : zoom
  target.value = Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, target.value + delta))
}

function resetZoom(isFull = false) {
  if (isFull) fullZoom.value = 100
  else zoom.value = 100
}

function exportSvg() {
  if (!svg.value || typeof document === 'undefined' || typeof URL.createObjectURL !== 'function') return
  const blob = new Blob([svg.value], { type: 'image/svg+xml;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  try {
    const link = document.createElement('a')
    link.href = url
    link.download = `wao-${diagramTitle.value}.svg`
    document.body.appendChild(link)
    link.click()
    link.remove()
    exported.value = true
    if (exportResetTimer) clearTimeout(exportResetTimer)
    exportResetTimer = setTimeout(() => {
      exported.value = false
    }, 1800)
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }
}

async function openFullscreen() {
  if (!svg.value) return
  fullZoom.value = zoom.value
  fullscreenOpen.value = true
  await nextTick()
  fullscreenCloseEl.value?.focus()
}

function closeFullscreen() {
  if (!fullscreenOpen.value) return
  fullscreenOpen.value = false
  void nextTick(() => fullscreenTriggerEl.value?.focus({ preventScroll: true }))
}

function onFullscreenKeydown(event: KeyboardEvent) {
  if (!fullscreenOpen.value) return
  if (event.key === 'Escape') {
    event.preventDefault()
    event.stopPropagation()
    closeFullscreen()
  }
}

function resolveRootElement(): Element | null {
  const raw = rootEl.value as unknown
  if (raw instanceof Element) return raw
  if (raw && typeof raw === 'object' && '$el' in raw) {
    const el = (raw as { $el?: unknown }).$el
    if (el instanceof Element) return el
  }
  return null
}

function syncThemeMode() {
  const next = detectMermaidThemeMode(resolveRootElement())
  if (next !== themeMode.value) {
    themeMode.value = next
  }
}

watch(
  () => props.node.attrs.source,
  (next) => {
    const value = String(next ?? '')
    if (!editing.value || value !== draft.value) {
      draft.value = value
    }
    void renderSource(value)
  },
)

watch(themeMode, () => {
  void renderSource(activeSource.value)
})

onMounted(() => {
  syncThemeMode()
  void renderSource(String(props.node.attrs.source ?? ''))
  // TipTap VueNodeViewRenderer 在插入文档树前触发 onMounted；微任务后再同步一次作用域主题。
  void nextTick(syncThemeMode)
  if (typeof MutationObserver !== 'undefined' && typeof document !== 'undefined') {
    themeObserver = new MutationObserver(syncThemeMode)
    themeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme', 'data-wao-time', 'data-wao-theme'],
    })
  }
  if (typeof window !== 'undefined') {
    window.addEventListener('keydown', onFullscreenKeydown)
  }
})

onBeforeUnmount(() => {
  if (debounceTimer) clearTimeout(debounceTimer)
  if (exportResetTimer) clearTimeout(exportResetTimer)
  themeObserver?.disconnect()
  if (typeof window !== 'undefined') {
    window.removeEventListener('keydown', onFullscreenKeydown)
  }
})
</script>

<template>
  <NodeViewWrapper
    ref="rootEl"
    class="mermaid-node"
    :class="{ 'is-editing': editing, 'has-error': Boolean(error) }"
    :data-mermaid-theme="themeMode"
    contenteditable="false"
  >
    <div class="mermaid-head">
      <div class="mermaid-title-group">
        <i class="ri-flow-chart mermaid-title-icon" aria-hidden="true" />
        <b class="mermaid-title">{{ diagramTitle }}</b>
        <span v-if="editing" class="mermaid-mode-pill">左码右图</span>
      </div>

      <div class="mermaid-toolbar" role="toolbar" aria-label="Mermaid 图表操作">
        <button
          v-if="isEditable"
          ref="templateTriggerEl"
          type="button"
          class="mermaid-tool-btn"
          aria-label="切换图表模板"
          title="选择常用 Mermaid 模板"
          aria-haspopup="menu"
          :aria-expanded="templateMenuOpen"
          @click.stop="templateMenuOpen = !templateMenuOpen"
        >
          <i class="ri-layout-grid-line" aria-hidden="true" />
          <span>模板</span>
          <i class="ri-arrow-down-s-line" aria-hidden="true" />
        </button>

        <div class="mermaid-zoom-group" role="group" aria-label="图表缩放">
          <button
            type="button"
            class="mermaid-icon-btn"
            aria-label="缩小图表"
            title="缩小"
            :disabled="!svg || zoom <= ZOOM_MIN"
            @click="stepZoom(-ZOOM_STEP)"
          >
            <i class="ri-subtract-line" aria-hidden="true" />
          </button>
          <button
            type="button"
            class="mermaid-zoom-readout"
            aria-label="重置缩放为 100%"
            title="点击重置为 100%"
            :disabled="!svg"
            @click="resetZoom()"
          >
            {{ zoom }}%
          </button>
          <button
            type="button"
            class="mermaid-icon-btn"
            aria-label="放大图表"
            title="放大"
            :disabled="!svg || zoom >= ZOOM_MAX"
            @click="stepZoom(ZOOM_STEP)"
          >
            <i class="ri-add-line" aria-hidden="true" />
          </button>
        </div>

        <button
          type="button"
          class="mermaid-tool-btn"
          aria-label="导出 SVG"
          title="导出为 SVG 文件"
          :disabled="!svg"
          @click="exportSvg"
        >
          <i :class="exported ? 'ri-check-line' : 'ri-download-2-line'" aria-hidden="true" />
          <span>{{ exported ? '已导出' : '导出 SVG' }}</span>
        </button>

        <button
          ref="fullscreenTriggerEl"
          type="button"
          class="mermaid-tool-btn"
          aria-label="全屏查看图表"
          title="全屏查看"
          :disabled="!svg"
          @click="openFullscreen"
        >
          <i class="ri-fullscreen-line" aria-hidden="true" />
          <span>全屏</span>
        </button>

        <template v-if="isEditable">
          <button
            v-if="!editing"
            type="button"
            class="mermaid-tool-btn is-primary"
            aria-label="编辑 Mermaid 源码"
            @click="openEdit"
          >
            <i class="ri-code-s-slash-line" aria-hidden="true" />
            <span>编辑</span>
          </button>
          <template v-else>
            <button
              type="button"
              class="mermaid-tool-btn"
              aria-label="取消源码修改"
              @click="cancelEdit"
            >
              取消
            </button>
            <button
              type="button"
              class="mermaid-tool-btn is-primary"
              aria-label="应用并完成编辑"
              :title="isDirty ? '保存改动并收起代码（⌘/Ctrl+Enter）' : '收起代码'"
              @click="applyAndClose"
            >
              <i class="ri-check-line" aria-hidden="true" />
              <span>完成</span>
            </button>
          </template>
        </template>
      </div>
    </div>

    <div class="mermaid-body" :class="{ 'is-split': editing }">
      <div v-if="editing" class="mermaid-code-pane">
        <textarea
          ref="codeInputEl"
          v-model="draft"
          class="mermaid-code-input"
          aria-label="Mermaid 源码"
          rows="10"
          spellcheck="false"
          placeholder="输入 Mermaid 语法，例如 flowchart LR ..."
          @input="onDraftInput"
          @compositionstart="composing = true"
          @compositionend="onCompositionEnd"
          @keydown="onCodeKeydown"
        />
        <div class="mermaid-code-foot">
          <span>实时防抖预览 · ⌘/Ctrl+Enter 完成 · Esc 取消</span>
          <span v-if="rendering" class="mermaid-rendering-hint">渲染中…</span>
        </div>
      </div>

      <div class="mermaid-preview-pane">
        <div v-if="error" class="mermaid-error-banner" role="alert">
          <i class="ri-error-warning-line" aria-hidden="true" />
          <div class="mermaid-error-copy">
            <strong>语法待修正{{ svg ? '（已保留上一帧可用预览）' : '' }}</strong>
            <span>{{ error }}</span>
          </div>
        </div>

        <div v-if="svg" class="mermaid-canvas" :class="{ 'is-zoomed': zoom !== 100 }">
          <div class="mermaid-svg" :style="previewSvgStyle" v-html="svg" />
        </div>
        <pre v-else class="mermaid-fallback-code"><code>{{ activeSource }}</code></pre>
      </div>
    </div>

    <WaoPopover
      v-if="templateMenuOpen && templateTriggerEl"
      :anchor="templateTriggerEl"
      width="244px"
      :offset="6"
      align-start
      class="mermaid-template-popover"
      aria-label="选择 Mermaid 图表模板"
      @close="templateMenuOpen = false"
    >
      <div class="mermaid-template-list" role="menu">
        <div class="mermaid-template-heading">插入常用模板</div>
        <button
          v-for="tpl in MERMAID_TEMPLATES"
          :key="tpl.id"
          type="button"
          role="menuitem"
          class="mermaid-template-item"
          @click="applyTemplate(tpl)"
        >
          <i :class="tpl.icon" aria-hidden="true" />
          <span class="mermaid-template-meta">
            <b>{{ tpl.label }}</b>
            <small>{{ tpl.description }}</small>
          </span>
        </button>
      </div>
    </WaoPopover>

    <Teleport to="body">
      <div
        v-if="fullscreenOpen"
        class="mermaid-fullscreen-backdrop"
        role="dialog"
        aria-modal="true"
        :aria-label="`${diagramTitle}全屏预览`"
        @click.self="closeFullscreen"
      >
        <div class="mermaid-fullscreen-shell">
          <header class="mermaid-fullscreen-head">
            <div class="mermaid-title-group">
              <i class="ri-flow-chart mermaid-title-icon" aria-hidden="true" />
              <b class="mermaid-title">{{ diagramTitle }} · 全屏查看</b>
            </div>
            <div class="mermaid-toolbar">
              <div class="mermaid-zoom-group" role="group" aria-label="全屏图表缩放">
                <button
                  type="button"
                  class="mermaid-icon-btn"
                  aria-label="全屏缩小"
                  :disabled="fullZoom <= ZOOM_MIN"
                  @click="stepZoom(-ZOOM_STEP, true)"
                >
                  <i class="ri-subtract-line" aria-hidden="true" />
                </button>
                <button
                  type="button"
                  class="mermaid-zoom-readout"
                  aria-label="全屏重置为 100%"
                  @click="resetZoom(true)"
                >
                  {{ fullZoom }}%
                </button>
                <button
                  type="button"
                  class="mermaid-icon-btn"
                  aria-label="全屏放大"
                  :disabled="fullZoom >= ZOOM_MAX"
                  @click="stepZoom(ZOOM_STEP, true)"
                >
                  <i class="ri-add-line" aria-hidden="true" />
                </button>
              </div>
              <button
                type="button"
                class="mermaid-tool-btn"
                aria-label="全屏导出 SVG"
                @click="exportSvg"
              >
                <i :class="exported ? 'ri-check-line' : 'ri-download-2-line'" aria-hidden="true" />
                <span>{{ exported ? '已导出' : '导出 SVG' }}</span>
              </button>
              <button
                ref="fullscreenCloseEl"
                type="button"
                class="mermaid-tool-btn"
                aria-label="关闭全屏预览"
                @click="closeFullscreen"
              >
                <i class="ri-close-line" aria-hidden="true" />
                <span>关闭</span>
              </button>
            </div>
          </header>
          <div class="mermaid-fullscreen-stage">
            <div class="mermaid-svg" :style="fullscreenSvgStyle" v-html="svg" />
          </div>
        </div>
      </div>
    </Teleport>
  </NodeViewWrapper>
</template>

<style scoped>
.mermaid-node {
  margin: var(--wao-space-2) 0;
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-card);
  background: var(--wao-bg-card);
  color: var(--wao-text);
  overflow: hidden;
  container-type: inline-size;
}

.mermaid-node.ProseMirror-selectednode {
  outline: 2px solid var(--wao-primary);
  outline-offset: 1px;
}

.mermaid-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--wao-space-1);
  padding: var(--wao-space-1) 12px;
  background: var(--wao-bg-sub);
  border-bottom: 1px solid var(--wao-line);
}

.mermaid-title-group {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.mermaid-title-icon {
  color: var(--wao-primary-text);
  font-size: var(--wao-font-section);
  flex: none;
}

.mermaid-title {
  font-size: var(--wao-font-help);
  font-weight: var(--wao-weight-heading);
  color: var(--wao-text);
  white-space: nowrap;
}

.mermaid-mode-pill {
  padding: 2px 7px;
  border-radius: var(--wao-radius-pill);
  background: var(--wao-primary-soft);
  color: var(--wao-primary-text);
  font-size: var(--wao-font-caption);
  font-weight: 500;
  white-space: nowrap;
}

.mermaid-toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px;
}

.mermaid-zoom-group {
  display: inline-flex;
  align-items: center;
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-card);
  overflow: hidden;
}

.mermaid-icon-btn,
.mermaid-zoom-readout,
.mermaid-tool-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  height: 28px;
  border: 1px solid transparent;
  background: transparent;
  color: var(--wao-text-2);
  font-family: var(--wao-font);
  font-size: var(--wao-font-caption);
  line-height: 1;
  cursor: pointer;
  white-space: nowrap;
  transition: background-color 0.12s ease, color 0.12s ease, border-color 0.12s ease;
}

.mermaid-icon-btn {
  width: 26px;
  padding: 0;
  border-radius: 0;
}

.mermaid-zoom-readout {
  min-width: 44px;
  padding: 0 6px;
  border-radius: 0;
  border-left: 1px solid var(--wao-line);
  border-right: 1px solid var(--wao-line);
  font-variant-numeric: tabular-nums;
}

.mermaid-tool-btn {
  padding: 0 8px;
  border-radius: var(--wao-radius-control);
  border-color: var(--wao-line-control);
  background: var(--wao-bg-card);
}

.mermaid-tool-btn:hover:not(:disabled),
.mermaid-icon-btn:hover:not(:disabled),
.mermaid-zoom-readout:hover:not(:disabled) {
  background: var(--wao-bg-hover);
  color: var(--wao-text);
}

.mermaid-tool-btn[aria-expanded='true'] {
  background: var(--wao-primary-soft);
  border-color: var(--wao-primary-line);
  color: var(--wao-primary-text);
}

.mermaid-tool-btn.is-primary {
  background: var(--wao-primary-soft);
  border-color: var(--wao-primary-line);
  color: var(--wao-primary-text);
  font-weight: 500;
}

.mermaid-tool-btn.is-primary:hover:not(:disabled) {
  background: var(--wao-primary-soft-2);
}

.mermaid-tool-btn:disabled,
.mermaid-icon-btn:disabled,
.mermaid-zoom-readout:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.mermaid-tool-btn:focus-visible,
.mermaid-icon-btn:focus-visible,
.mermaid-zoom-readout:focus-visible {
  outline: none;
  box-shadow: var(--wao-focus-ring);
}

.mermaid-body {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
}

.mermaid-body.is-split {
  grid-template-columns: minmax(220px, 38%) minmax(0, 1fr);
}

@container (max-width: 620px) {
  .mermaid-body.is-split {
    grid-template-columns: minmax(0, 1fr);
  }
  .mermaid-code-pane {
    border-right: 0;
    border-bottom: 1px solid var(--wao-line);
  }
}

.mermaid-code-pane {
  display: flex;
  flex-direction: column;
  background: var(--wao-mermaid-code-bg);
  border-right: 1px solid var(--wao-line);
  min-width: 0;
}

.mermaid-code-input {
  flex: 1;
  width: 100%;
  min-height: 210px;
  box-sizing: border-box;
  border: 0;
  padding: 12px;
  resize: none;
  background: transparent;
  color: var(--wao-text);
  font-family: var(--wao-font-mono);
  font-size: var(--wao-font-caption);
  line-height: 1.65;
  tab-size: 2;
}

.mermaid-code-input:focus {
  outline: none;
}

.mermaid-code-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 12px;
  border-top: 1px solid var(--wao-line);
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
}

.mermaid-rendering-hint {
  color: var(--wao-primary-text);
  flex: none;
}

.mermaid-preview-pane {
  display: flex;
  flex-direction: column;
  min-width: 0;
  background: var(--wao-mermaid-canvas-bg);
}

.mermaid-error-banner {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  margin: 10px 12px 0;
  padding: 8px 10px;
  border: 1px solid var(--wao-mermaid-error-border);
  border-radius: var(--wao-radius-control);
  background: var(--wao-mermaid-error-bg);
  color: var(--wao-danger-strong);
  font-size: var(--wao-font-caption);
  line-height: 1.5;
}

.mermaid-error-banner i {
  font-size: var(--wao-font-body);
  flex: none;
  margin-top: 1px;
}

.mermaid-error-copy {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
  word-break: break-word;
}

.mermaid-canvas {
  flex: 1;
  min-height: 220px;
  padding: var(--wao-space-2);
  overflow: auto;
  display: flex;
  align-items: center;
  justify-content: center;
}

.mermaid-canvas.is-zoomed {
  justify-content: flex-start;
}

.mermaid-svg {
  flex: 0 0 auto;
  max-width: 100%;
  margin: 0 auto;
}

.mermaid-canvas.is-zoomed .mermaid-svg {
  max-width: none;
}

.mermaid-svg :deep(svg) {
  display: block;
  width: 100%;
  max-width: 100%;
  height: auto;
}

.mermaid-canvas.is-zoomed .mermaid-svg :deep(svg) {
  max-width: none;
}

.mermaid-svg :deep(.edgeLabel rect),
.mermaid-svg :deep(.edgeLabel .background),
.mermaid-svg :deep(.edgeLabel .labelBkg) {
  fill: var(--wao-mermaid-canvas-bg);
  background-color: var(--wao-mermaid-canvas-bg);
  opacity: 1;
  fill-opacity: 1;
}

.mermaid-svg :deep(.edgeLabel text),
.mermaid-svg :deep(.edgeLabel tspan) {
  paint-order: stroke;
  stroke: var(--wao-mermaid-canvas-bg);
  stroke-width: 5px;
  stroke-linejoin: round;
}

.mermaid-fallback-code {
  margin: 0;
  padding: var(--wao-space-2);
  overflow: auto;
  color: var(--wao-text-2);
  font-family: var(--wao-font-mono);
  font-size: var(--wao-font-caption);
  line-height: 1.6;
}

.mermaid-template-list {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.mermaid-template-heading {
  padding: 4px 8px 6px;
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
  font-weight: var(--wao-weight-heading);
}

.mermaid-template-item {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  width: 100%;
  padding: 7px 8px;
  border: 0;
  border-radius: var(--wao-radius-control-inner);
  background: transparent;
  color: var(--wao-text);
  font-family: var(--wao-font);
  text-align: left;
  cursor: pointer;
  transition: background-color 0.12s ease;
}

.mermaid-template-item:hover,
.mermaid-template-item:focus-visible {
  background: var(--wao-bg-hover);
  outline: none;
}

.mermaid-template-item i {
  flex: none;
  margin-top: 2px;
  color: var(--wao-primary-text);
  font-size: var(--wao-font-body);
}

.mermaid-template-meta {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.mermaid-template-meta b {
  font-size: var(--wao-font-help);
  font-weight: var(--wao-weight-heading);
  color: var(--wao-text);
}

.mermaid-template-meta small {
  font-size: var(--wao-font-caption);
  color: var(--wao-text-3);
  line-height: 1.4;
}

.mermaid-fullscreen-backdrop {
  position: fixed;
  inset: 0;
  z-index: var(--wao-z-modal);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: var(--wao-space-2);
  background: var(--wao-mask-bg);
}

.mermaid-fullscreen-shell {
  display: flex;
  flex-direction: column;
  width: min(1240px, 100%);
  height: min(86dvh, 840px);
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-modal);
  background: var(--wao-bg-card);
  color: var(--wao-text);
  box-shadow: var(--wao-shadow-modal);
  overflow: hidden;
}

.mermaid-fullscreen-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--wao-space-1);
  padding: 10px var(--wao-space-2);
  background: var(--wao-bg-sub);
  border-bottom: 1px solid var(--wao-line);
}

.mermaid-fullscreen-stage {
  flex: 1;
  min-height: 0;
  overflow: auto;
  padding: var(--wao-space-3);
  background: var(--wao-mermaid-canvas-bg);
  display: flex;
  align-items: center;
  justify-content: center;
}

@media (pointer: coarse) {
  .mermaid-tool-btn,
  .mermaid-icon-btn,
  .mermaid-zoom-readout {
    min-height: 36px;
  }
}
</style>
