<script setup lang="ts">
import { isLocalHtml, readHtmlPage, renderSharedHtmlEmbed } from '@/utils/drawingHtml'
import { installDrawingZoom } from '@/utils/drawingZoom'
import { CaptureUpdateAction, Excalidraw, restore } from '@excalidraw/excalidraw'
import '@excalidraw/excalidraw/index.css'
import type { ExcalidrawEmbeddableElement } from '@excalidraw/excalidraw/element/types'
import type { AppState, ExcalidrawImperativeAPI, ExcalidrawInitialDataState } from '@excalidraw/excalidraw/types'
import { createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useTheme } from '@/composables/theme'

const props = defineProps<{ scene: ExcalidrawInitialDataState }>()
const host = ref<HTMLElement>()
const focusedPage = ref<{ id: string; title: string }>()
const pageScale = ref(100)
const { effective } = useTheme()
let disposeZoom: (() => void) | undefined
let root: Root | undefined
let api: ExcalidrawImperativeAPI | undefined
let ready = false
let appliedScene: ExcalidrawInitialDataState | undefined
let refreshFrame = 0

function getInitialData() {
  appliedScene = props.scene
  return { ...appliedScene, scrollToContent: true }
}

function focusPage(element: ExcalidrawEmbeddableElement) {
  const live = api?.getSceneElements().find(item => item.id === element.id)
  const page = live?.type === 'embeddable' ? readHtmlPage(live) : undefined
  if (!api || live?.type !== 'embeddable' || !page) return
  api.updateScene({
    appState: { activeEmbeddable: { element: live, state: 'active' } },
    captureUpdate: CaptureUpdateAction.NEVER,
  })
  pageScale.value = 100
  focusedPage.value = { id: live.id, title: page.name || 'HTML' }
}

function returnToCanvas() {
  focusedPage.value = undefined
  api?.updateScene({ appState: { activeEmbeddable: null }, captureUpdate: CaptureUpdateAction.NEVER })
  host.value?.querySelector<HTMLElement>('.excalidraw')?.focus({ preventScroll: true })
}

function updateCanvas() {
  if (!api || !ready || appliedScene === props.scene) return
  appliedScene = props.scene
  const { elements, files, appState } = restore(appliedScene, null, null, { repairBindings: true })
  api.addFiles(Object.values(files))
  let nextActiveEmbeddable: AppState['activeEmbeddable'] | undefined
  if (focusedPage.value) {
    const nextFocused = elements.find(item => item.id === focusedPage.value?.id && !item.isDeleted)
    const nextPage = nextFocused?.type === 'embeddable' ? readHtmlPage(nextFocused) : undefined
    if (nextFocused?.type === 'embeddable' && nextPage) {
      focusedPage.value = { id: nextFocused.id, title: nextPage.name || 'HTML' }
      nextActiveEmbeddable = { element: nextFocused, state: 'active' }
    } else {
      focusedPage.value = undefined
      nextActiveEmbeddable = null
    }
  }
  // Keep the viewer's zoom and scroll when applying a saved version.
  if (nextActiveEmbeddable === undefined) {
    api.updateScene({
      elements,
      appState: { viewBackgroundColor: appState.viewBackgroundColor },
      captureUpdate: CaptureUpdateAction.NEVER,
    })
  } else {
    api.updateScene({
      elements,
      appState: { viewBackgroundColor: appState.viewBackgroundColor, activeEmbeddable: nextActiveEmbeddable },
      captureUpdate: CaptureUpdateAction.NEVER,
    })
  }
}

function onFullscreenChange() {
  cancelAnimationFrame(refreshFrame)
  refreshFrame = requestAnimationFrame(() => {
    refreshFrame = 0
    api?.refresh()
  })
}

function render() {
  root?.render(createElement(Excalidraw, {
    initialData: getInitialData,
    excalidrawAPI: (value) => {
      disposeZoom?.()
      if (host.value) disposeZoom = installDrawingZoom(host.value, value)
      api = value
    },
    onChange: (elements, state) => {
      if (focusedPage.value && (state.activeEmbeddable?.state !== 'active' ||
          state.activeEmbeddable.element.id !== focusedPage.value.id)) {
        focusedPage.value = undefined
      }
      if (ready || state.isLoading) return
      ready = true
      updateCanvas()
      if (elements.length) api?.scrollToContent(elements, { fitToViewport: true, viewportZoomFactor: 0.94 })
    },
    viewModeEnabled: true,
    validateEmbeddable: (link: string) => isLocalHtml(link),
    renderEmbeddable: renderSharedHtmlEmbed,
    onLinkOpen: (element, event) => {
      if (element.type === 'embeddable' && isLocalHtml(element.link ?? '')) {
        event.preventDefault()
        focusPage(element)
      }
    },
    langCode: 'zh-CN',
    theme: effective.value,
    UIOptions: {
      canvasActions: {
        export: false,
        saveAsImage: false,
        saveToActiveFile: false,
        loadScene: false,
        toggleTheme: false,
      },
    },
  }))
}

onMounted(() => {
  if (host.value) root = createRoot(host.value)
  document.addEventListener('fullscreenchange', onFullscreenChange)
  render()
})
watch(() => props.scene, updateCanvas)
watch(effective, render)
onBeforeUnmount(() => {
  cancelAnimationFrame(refreshFrame)
  document.removeEventListener('fullscreenchange', onFullscreenChange)
  disposeZoom?.()
  root?.unmount()
  api = undefined
})
</script>

<template>
  <div
    class="shared-drawing-stage"
    :class="{ 'page-focus': focusedPage }"
    :style="focusedPage ? { '--page-scale': pageScale / 100 } : undefined"
    @keydown.esc.capture="focusedPage && returnToCanvas()"
  >
    <div v-if="focusedPage" class="page-tools" role="group" aria-label="页面查看">
      <button type="button" @click="returnToCanvas"><span aria-hidden="true">←</span>返回画布</button>
      <strong :title="focusedPage.title">{{ focusedPage.title }}</strong>
      <button type="button" aria-label="缩小页面" :disabled="pageScale <= 50" @click="pageScale -= 10"><span aria-hidden="true">−</span></button>
      <button type="button" aria-label="重置页面比例" @click="pageScale = 100">{{ pageScale }}%</button>
      <button type="button" aria-label="放大页面" :disabled="pageScale >= 200" @click="pageScale += 10"><span aria-hidden="true">+</span></button>
    </div>
    <div ref="host" class="shared-drawing-canvas" aria-label="只读画布"></div>
  </div>
</template>

<style scoped>
.shared-drawing-stage {
  position: relative;
  width: 100%;
  height: 100%;
  min-width: 0;
  min-height: 0;
}
.shared-drawing-canvas { width: 100%; height: 100%; min-width: 0; min-height: 0; }
.shared-drawing-canvas :deep(.excalidraw-container:has(.excalidraw__embeddable-container)) { overflow: clip; }
.shared-drawing-canvas :deep(.excalidraw-hyperlinkContainer:has(a[href^="https://wao-html.invalid/page"])) { display: none; }
.shared-drawing-canvas :deep(.wao-html-hint) {
  display: grid;
  width: 100%;
  height: 100%;
  place-items: center;
  text-align: center;
  background: var(--wao-bg-input);
  color: var(--wao-text-3);
  overflow-wrap: anywhere;
}
.shared-drawing-canvas :deep(iframe.excalidraw__embeddable) { background: var(--wao-bg-input); }
.page-focus .shared-drawing-canvas :deep(.layer-ui__wrapper) { visibility: hidden; }
.page-focus .shared-drawing-canvas :deep(.excalidraw__embeddable__outer:has(.wao-html-active)) { overflow: hidden; }
.page-tools {
  position: absolute;
  inset: 0 0 auto;
  height: 44px;
  z-index: 22;
  display: flex;
  align-items: center;
  gap: var(--wao-space-1);
  padding-inline: var(--wao-space-2);
  background: var(--wao-bg-card);
  border-bottom: 1px solid var(--wao-line);
}
.page-tools strong {
  flex: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--wao-text-2);
}
.page-tools button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  height: 36px;
  min-width: 36px;
  padding: 0 var(--wao-space-1);
  border: 0;
  border-radius: var(--wao-radius-control);
  background: transparent;
  color: var(--wao-text-2);
  font: inherit;
  font-size: var(--wao-font-help);
  white-space: nowrap;
  cursor: pointer;
}
.page-tools span { pointer-events: none; font-size: var(--wao-font-reading); line-height: 1; }
.page-tools button:first-child { color: var(--wao-primary-text); }
.page-tools button:disabled { opacity: 0.45; cursor: default; }
.page-tools button:hover:not(:disabled) { background: var(--wao-primary-soft); color: var(--wao-primary-text); }
.page-focus .shared-drawing-canvas :deep(.excalidraw__embeddable-container:has(.wao-html-active)) {
  position: absolute;
  inset: 44px 0 0;
  z-index: 21;
  background: var(--wao-bg-card);
  transform: none !important;
  opacity: 1 !important;
}
.page-focus .shared-drawing-canvas :deep(.excalidraw__embeddable-container__inner:has(.wao-html-active)) {
  width: 100% !important;
  height: 100% !important;
  transform: none !important;
}
.page-focus .shared-drawing-canvas :deep(.wao-html-active) {
  transform-origin: top left;
  transform: scale(var(--page-scale));
  width: calc(100% / var(--page-scale));
  height: calc(100% / var(--page-scale));
  border-radius: 0;
}
</style>
