<script setup lang="ts">
import { drawingImages } from '@/utils/drawingImages'
import DrawingTableDialog from './DrawingTableDialog.vue'
import { emptyTable, drawTable, readTable, tableGroup, type TableData } from '@/utils/drawingTable'
import DrawingHtmlDialog from './DrawingHtmlDialog.vue'
import { staticDesktopHtml, htmlAddress, isLocalHtml, persistedEmbed, readHtmlPage, renderHtmlEmbed, type HtmlInput } from '@/utils/drawingHtml'
import { installDrawingZoom } from '@/utils/drawingZoom'
import { CaptureUpdateAction, Excalidraw, convertToExcalidrawElements, newElementWith, serializeAsJSON, viewportCoordsToSceneCoords } from '@excalidraw/excalidraw'
import '@excalidraw/excalidraw/index.css'
import type {
  AppState,
  BinaryFiles,
  BinaryFileData,
  ExcalidrawImperativeAPI,
  ExcalidrawInitialDataState,
  LibraryItems,
  PointerDownState,
} from '@excalidraw/excalidraw/types'
import type { ExcalidrawEmbeddableElement, ExcalidrawTextElement, OrderedExcalidrawElement } from '@excalidraw/excalidraw/element/types'
import { createElement } from 'react'
import type { UIAppState } from '@excalidraw/excalidraw/types'
import { createRoot, type Root } from 'react-dom/client'
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { useTheme } from '@/composables/theme'
import { toast } from '@/composables/toast'
import { drawingFontPreference } from '@/composables/drawingFontPreference'
import {
  canExtendFlow,
  connectFlowNodes,
  createFlowNode,
  extendFlow,
  extendFlowInDirection,
  flowPresets,
  type FlowDirection,
  type FlowPoint,
  type FlowPreset,
  type FourWayDirection,
} from '@/utils/drawingFlow'
import {
  applySemanticPresetToSelection,
  applyUrlLinkToTextSelection,
  canShowSemanticPresetBar,
  detectActiveSemanticPreset,
  type DrawingSemanticPresetId,
} from '@/utils/drawingSemanticPresets'
import {
  copyPngBlobToClipboard,
  renderSelectionPngBlob,
  type DrawingExportThemeMode,
} from '@/utils/drawingImageExport'
import FlowOverlay from './FlowOverlay.vue'
import { createMindMap } from '@/utils/drawingMindMap'
import {
  addChild,
  addParent,
  addSiblingAfter,
  addSiblingBefore,
  beginSpacePress,
  countNodeDescendants,
  createImeGuardState,
  createSpacePressState,
  deleteNodeLiftChildren,
  deleteSubtree,
  detectLegacyMindMap,
  findMindMapDropTarget,
  findNodeWithParent,
  finishSpacePress,
  hitTestMindMapNode,
  insertSubtree,
  isStructuredMarkdownPaste,
  layoutMindMap,
  listMindMapsInScene,
  markSpacePointerMoved,
  moveMindMapOrigin,
  navigateNode,
  parseMarkdownToNodes,
  projectMindMapToScene,
  readMindMapFromScene,
  reconcileMindMapSceneIntegrity,
  reorderSibling,
  reparentNode,
  resolveMindMapKeyDown,
  serializeNodeToMarkdown,
  setColorMode,
  setStructure,
  toggleCollapse,
  toggleCollapseAll,
  updateNodeText,
  upgradeLegacyMindMap,
  type DropPosition,
  type LegacyMindMapDetection,
  type MindMapColorMode,
  type MindMapDocumentV2,
  type MindMapStructure,
} from '@/utils/mindmap'
import MindMapOverlay, { type DragPreviewState, type MindMapViewport } from './MindMapOverlay.vue'
import MindMapOutlineDrawer from './MindMapOutlineDrawer.vue'
import { sameJson } from '@/utils/mergeServerList'
import { drawingViewport } from '@/utils/drawingViewport'
import { usePageVisibility } from '@/composables/pageVisibility'
import type { DrawingSnapMode } from '@/composables/drawingSnapMode'
import { calculateDrawingTidy, type DrawingTidyCanvas } from '@/utils/drawingTidyClient'
import type { DrawingTidyRequest } from '@/utils/drawingTidy'
import { sameLibraryItem } from '@/stores/drawingLibrary'
import { formatTextRange, safeTextHref, textLinkRange, readTextStyle, textSource, textStyleKey, type DrawingTextStyle } from '@/utils/drawingTextStyle.mjs'
import DrawingTextLinkDialog from './DrawingTextLinkDialog.vue'
import DrawingTextStyleDialog from './DrawingTextStyleDialog.vue'

const props = defineProps<{
  sceneJson: string
  sceneKey: string
  viewportScope?: string
  fontScope?: string
  inactive?: boolean
  name: string
  snapMode: DrawingSnapMode
  libraryItems?: LibraryItems
  startWithPen?: boolean
  fitOnOpen?: boolean
}>()

const emit = defineEmits<{
  footprint: [bytes: number]
  change: [sceneJson: string]
  ready: [tidyCanvas?: DrawingTidyCanvas]
  save: []
  'update:snapMode': [mode: DrawingSnapMode]
  'library-change': [previous: LibraryItems, next: LibraryItems]
}>()

const host = ref<HTMLElement | null>(null)
const placing = ref<'思维导图' | '表格' | FlowPreset>()
const flowMenu = ref<HTMLElement>()
const flowOpen = ref(false)
const flowSourceId = ref('')
const direction = ref<FlowDirection | 'free'>('free')
const placement = ref<HTMLButtonElement>()
const textStyleEditor = ref<{ element: ExcalidrawTextElement; value: DrawingTextStyle; version: number; nonce: number }>()
type HitLink = { id: string; offset: number; href: string }
const linkPreview = ref<(HitLink & { left: number; top: number })>()
const linkEditor = ref<{ id: string; style: DrawingTextStyle; start: number; end: number }>()
function dismissLinks() { linkPreview.value = undefined; linkEditor.value = undefined }

// Mind map v2 interactive state (isolated to edit mode; never mounted in read-only/export)
const mindMapOverlayRef = ref<InstanceType<typeof MindMapOverlay> | null>(null)
const activeMindMap = ref<MindMapDocumentV2 | null>(null)
const activeMindMapNodeId = ref<string | null>(null)
const hoveredMindMapDoc = ref<MindMapDocumentV2 | null>(null)
const hoveredMindMapNodeId = ref<string | null>(null)
const editingMindMapNodeId = ref<string | null>(null)
const editingMindMapText = ref('')
const editingMindMapReplaceAll = ref(true)
const mindMapOutlineOpen = ref(false)
const legacyMindMapTarget = ref<LegacyMindMapDetection | null>(null)
const mindMapViewport = ref<MindMapViewport>({ scrollX: 0, scrollY: 0, zoom: 1 })
const mindMapBodyDragPreview = ref<DragPreviewState | null>(null)
const mindMapImeGuard = createImeGuardState()
const mindMapSpacePress = createSpacePressState()
let cleanupMindMapBodyDrag: (() => void) | null = null
let isInternalMindMapDrag = false
let reconcilingMindMap = false
let spaceKeyHeld = false
let lastMindMapNodeClick: { nodeId: string; at: number } | null = null

const overlayMindMapDoc = computed(() => activeMindMap.value ?? hoveredMindMapDoc.value)
const showMindMapOverlay = computed(
  () => !props.inactive && pageVisible.value && !focusedPage.value && Boolean(overlayMindMapDoc.value || legacyMindMapTarget.value),
)

// Batch 3: Flowchart 4-way '+' growth handles, magnetic snap connectors & 6 semantic preset bar
// Strictly excluded whenever MindMap V2 or legacy mindmap is active.
const flowOverlayElements = shallowRef<readonly OrderedExcalidrawElement[]>([])
const selectedFlowElement = shallowRef<OrderedExcalidrawElement | null>(null)
const showFlowPresetBar = ref(false)
const activeSemanticPresetId = ref<DrawingSemanticPresetId | null>(null)
const showFlowOverlay = computed(
  () =>
    !props.inactive &&
    pageVisible.value &&
    !focusedPage.value &&
    !activeMindMap.value &&
    !legacyMindMapTarget.value &&
    Boolean(selectedFlowElement.value || showFlowPresetBar.value),
)

function resetFlowOverlayState() {
  flowOverlayElements.value = []
  selectedFlowElement.value = null
  showFlowPresetBar.value = false
  activeSemanticPresetId.value = null
}

function syncFlowOverlayState(elements: readonly OrderedExcalidrawElement[], appState: AppState) {
  if (
    appState.viewModeEnabled ||
    appState.activeTool?.type !== 'selection' ||
    appState.editingTextElement ||
    appState.editingLinearElement ||
    appState.croppingElementId ||
    appState.newElement ||
    appState.selectedElementsAreBeingDragged ||
    appState.isResizing ||
    appState.isRotating ||
    activeMindMap.value ||
    legacyMindMapTarget.value
  ) {
    selectedFlowElement.value = null
    showFlowPresetBar.value = false
    activeSemanticPresetId.value = null
    return
  }
  const ids = appState.selectedElementIds ?? {}
  const selectedKeys = Object.keys(ids).filter((id) => ids[id])
  if (!selectedKeys.length) {
    selectedFlowElement.value = null
    showFlowPresetBar.value = false
    activeSemanticPresetId.value = null
    return
  }
  const selected = elements.filter((el) => !el.isDeleted && Boolean(ids[el.id]))
  flowOverlayElements.value = elements
  selectedFlowElement.value = selected.length === 1 && canExtendFlow(selected[0]) ? selected[0]! : null
  showFlowPresetBar.value = canShowSemanticPresetBar(selected)
  activeSemanticPresetId.value = showFlowPresetBar.value ? detectActiveSemanticPreset(selected) : null
}

function resetMindMapState() {
  cleanupMindMapBodyDrag?.()
  mindMapBodyDragPreview.value = null
  isInternalMindMapDrag = false
  lastMindMapNodeClick = null
  activeMindMap.value = null
  activeMindMapNodeId.value = null
  hoveredMindMapDoc.value = null
  hoveredMindMapNodeId.value = null
  editingMindMapNodeId.value = null
  editingMindMapText.value = ''
  mindMapOutlineOpen.value = false
  legacyMindMapTarget.value = null
}

function updateMindMapViewport(appState?: Partial<AppState>) {
  if (!appState) return
  const scrollX = typeof appState.scrollX === 'number' ? appState.scrollX : mindMapViewport.value.scrollX
  const scrollY = typeof appState.scrollY === 'number' ? appState.scrollY : mindMapViewport.value.scrollY
  const zoom = typeof appState.zoom?.value === 'number' ? appState.zoom.value : mindMapViewport.value.zoom
  if (scrollX !== mindMapViewport.value.scrollX || scrollY !== mindMapViewport.value.scrollY || zoom !== mindMapViewport.value.zoom) {
    mindMapViewport.value = { scrollX, scrollY, zoom }
  }
}

function syncMindMapSelection(elements: readonly OrderedExcalidrawElement[], appState: AppState) {
  if (appState.viewModeEnabled || appState.activeTool?.type !== 'selection') {
    activeMindMapNodeId.value = null
    editingMindMapNodeId.value = null
    legacyMindMapTarget.value = null
    if (!mindMapOutlineOpen.value) activeMindMap.value = null
    return
  }
  const ids = appState.selectedElementIds ?? {}
  const selectedKeys = Object.keys(ids).filter((id) => ids[id])
  if (selectedKeys.length === 1) {
    const selectedEl = elements.find((el) => el.id === selectedKeys[0] && !el.isDeleted)
    const resolved = readMindMapFromScene(elements, selectedEl)
    if (resolved) {
      const prevNode = activeMindMapNodeId.value
      activeMindMap.value = resolved.doc
      activeMindMapNodeId.value = resolved.nodeId
      legacyMindMapTarget.value = null
      if (editingMindMapNodeId.value && editingMindMapNodeId.value !== resolved.nodeId) {
        editingMindMapNodeId.value = null
      }
      if (prevNode !== resolved.nodeId && !editingMindMapNodeId.value && host.value?.contains(document.activeElement)) {
        mindMapOverlayRef.value?.focusProxy()
      }
      return
    }
    const legacy = detectLegacyMindMap(elements, selectedEl)
    if (legacy) {
      legacyMindMapTarget.value = legacy
      activeMindMap.value = null
      activeMindMapNodeId.value = null
      editingMindMapNodeId.value = null
      return
    }
  }
  legacyMindMapTarget.value = null
  activeMindMapNodeId.value = null
  editingMindMapNodeId.value = null
  if (mindMapOutlineOpen.value && activeMindMap.value) {
    const stillPresent = listMindMapsInScene(elements).find((m) => m.mapId === activeMindMap.value?.mapId)
    if (stillPresent) {
      activeMindMap.value = stillPresent.doc
    } else {
      activeMindMap.value = null
      mindMapOutlineOpen.value = false
    }
  } else {
    activeMindMap.value = null
  }
}
const { effective, cyberActive } = useTheme()
const pageVisible = usePageVisibility()
const fontPreference = props.fontScope ? drawingFontPreference(props.fontScope) : undefined
function setDefaultFont(event: Event) {
  fontPreference?.set((event as CustomEvent<unknown>).detail)
}
function fontState() {
  const family = fontPreference?.font.value
  return family ? { currentItemFontFamily: family } : {}
}
let disposeZoom: (() => void) | undefined
let root: Root | null = null
let canvasApi: ExcalidrawImperativeAPI | null = null
let additiveSelectionPointer: number | null = null
let ready = false
let mountedKey = ''
let viewport: ReturnType<typeof drawingViewport> | undefined
let pendingDrag: (() => void) | undefined
let dragTimer: ReturnType<typeof setTimeout> | undefined
function flushDrag() {
  clearTimeout(dragTimer)
  dragTimer = undefined
  const apply = pendingDrag
  pendingDrag = undefined
  apply?.()
}
function flushViewport() { flushDrag(); viewport?.flush() }
let images = drawingImages(bytes => emit('footprint', bytes))
let previousScene: {
  nonce: number | undefined
  elements: readonly OrderedExcalidrawElement[]
  background: string
  embeds: ExcalidrawEmbeddableElement[]
} | undefined
let lastContent = ''
let lastElements = ''
let lastSources: string[] = []
let lastFiles: BinaryFiles = {}
let sceneGridModeEnabled = false
let lastSnapMode: DrawingSnapMode | null = null
let canvasLibrary: LibraryItems = []

function persistedContent(sceneJson: string) {
  try {
    const scene = JSON.parse(sceneJson) as {
      elements?: unknown[]
      appState?: { viewBackgroundColor?: string }
      files?: Record<string, unknown>
    }
    return JSON.stringify({
      elements: scene.elements ?? [],
      viewBackgroundColor: scene.appState?.viewBackgroundColor ?? '#ffffff',
      files: scene.files ?? {},
    })
  } catch {
    return sceneJson
  }
}

function initialData(): ExcalidrawInitialDataState {
  let scene: ExcalidrawInitialDataState | null = null
  try {
    scene = JSON.parse(props.sceneJson) as ExcalidrawInitialDataState | null
  } catch {
    // An unreadable scene still opens a blank editor with the member's preference.
  }
  sceneGridModeEnabled = scene?.appState?.gridModeEnabled === true
  return {
    ...scene,
    libraryItems: props.libraryItems === undefined ? scene?.libraryItems : undefined,
    scrollToContent: !viewport?.initial,
    appState: { ...scene?.appState, shouldCacheIgnoreZoom: false, ...viewport?.initial, ...fontState(), ...snapState(props.snapMode) },
  }
}

function snapState(mode: DrawingSnapMode) {
  return { objectsSnapModeEnabled: mode === 'objects', gridModeEnabled: mode === 'grid' }
}

function applySnapMode(mode: DrawingSnapMode) {
  if (!ready || props.inactive || mode === lastSnapMode) return
  canvasApi?.updateScene({ appState: snapState(mode), captureUpdate: CaptureUpdateAction.NEVER })
}

function changed(
  elements: readonly OrderedExcalidrawElement[],
  appState: AppState,
  files: BinaryFiles,
  nonce?: number,
  flush = false,
) {
  if (props.inactive) return
  updateMindMapViewport(appState)
  if (pageVisible.value && !appState.isLoading) viewport?.track(appState)
  if (focusedPage.value && (appState.activeEmbeddable?.state !== 'active' ||
      appState.activeEmbeddable.element.id !== focusedPage.value.id)) focusedPage.value = undefined
  if (isInternalMindMapDrag) return
  // Layer 2: Scene integrity safeguard — keep projected V2 mind map nodes, labels, underlines
  // and curves locked to their `waoMindMapV2` SSOT so individual text/nodes can never tear away.
  if (ready && !reconcilingMindMap && canvasApi && typeof canvasApi.updateScene === 'function') {
    const allElements = canvasApi.getSceneElementsIncludingDeleted?.() ?? elements
    const fontFamily = fontPreference?.font.value ?? appState.currentItemFontFamily ?? 2
    const integrity = reconcileMindMapSceneIntegrity(allElements, fontFamily, {
      isDragging: Boolean(appState.selectedElementsAreBeingDragged),
    })
    if (integrity) {
      reconcilingMindMap = true
      try {
        if (activeMindMap.value) {
          const updated = integrity.updatedDocs.get(activeMindMap.value.mapId)
          if (updated) activeMindMap.value = updated
        }
        if (hoveredMindMapDoc.value) {
          const updated = integrity.updatedDocs.get(hoveredMindMapDoc.value.mapId)
          if (updated) hoveredMindMapDoc.value = updated
        }
        canvasApi.updateScene({
          elements: integrity.elements,
          captureUpdate:
            integrity.restoredMapIds.length > 0
              ? CaptureUpdateAction.NEVER
              : CaptureUpdateAction.IMMEDIATELY,
        })
      } finally {
        reconcilingMindMap = false
      }
      if (integrity.restoredMapIds.length > 0) {
        syncMindMapSelection(integrity.elements, appState)
        syncFlowOverlayState(integrity.elements, appState)
        return
      }
    }
  }
  if (ready) {
    syncMindMapSelection(elements, appState)
    syncFlowOverlayState(elements, appState)
  }
  // Coalesce intermediate drag frames. Pointer release always sends the final
  // state synchronously, even if no new scene nonce was issued on release.
  if (!flush && ready && nonce !== undefined && appState.selectedElementsAreBeingDragged) {
    pendingDrag = () => changed(elements, appState, files, nonce, true)
    dragTimer ??= setTimeout(flushDrag, 120)
    return
  }
  if (pendingDrag) {
    pendingDrag = undefined
    clearTimeout(dragTimer)
    dragTimer = undefined
  }
  const mode = appState.gridModeEnabled ? 'grid' : appState.objectsSnapModeEnabled ? 'objects' : 'off'
  const fileContent = Object.fromEntries(Object.entries(files).map(([id, file]) => [id, { ...file, lastRetrieved: undefined }]))
  // Excalidraw mutates elements in place, but signals scene updates with a new
  // nonce. Older builds without the hook always use the full comparison below.
  if (ready && nonce !== undefined && previousScene?.nonce === nonce &&
      previousScene.elements === elements && previousScene.background === appState.viewBackgroundColor &&
      mode === lastSnapMode && sameJson(fileContent, lastFiles) &&
      previousScene.embeds.every((el, i) => el.customData?.waoHtml?.source === lastSources[i])) {
    images.schedule()
    return
  }
  images.update(elements)
  const embeds: ExcalidrawEmbeddableElement[] = []
  // Excalidraw exports its grid flag. Retain the file's original value so preferences stay local.
  const snapshot = elements.map(element => {
    if (element.type === 'embeddable') return persistedEmbed(element)
    if (element.type !== 'text' || !element.customData?.[textStyleKey]) return element
    return { ...element, customData: { ...element.customData, [textStyleKey]: readTextStyle(element) } }
  })
  // Panning, zoom and selection must not encode all embedded images. Track
  // the actual elements (including in-place edits) and flat binary file records.
  // Keep large HTML strings out of the per-frame JSON comparison, but detect
  // same-length replacements, including in-place edits without a version bump.
  const sources: string[] = []
  const comparable = snapshot.map(el => {
    if (el.type !== 'embeddable' || typeof el.customData?.waoHtml?.source !== 'string') return el
    const page = el.customData.waoHtml
    embeds.push(el)
    sources.push(page.source)
    return { ...el, customData: { ...el.customData, waoHtml: { ...page, source: null } } }
  })
  previousScene = { nonce, elements, background: appState.viewBackgroundColor, embeds }
  const elementsKey = JSON.stringify([comparable, appState.viewBackgroundColor ?? '#ffffff'])
  if (ready && mode === lastSnapMode && elementsKey === lastElements && sameJson(sources, lastSources) && sameJson(fileContent, lastFiles)) return
  const sceneJson = serializeAsJSON(snapshot, { ...appState, gridModeEnabled: sceneGridModeEnabled }, files, 'local')
  lastElements = elementsKey
  lastFiles = fileContent
  lastSources = sources
  if (!ready) {
    // Excalidraw calls onChange after loading and normalizing initialData.
    // Its API callback runs earlier, before that normalization has completed.
    lastContent = persistedContent(sceneJson)
    ready = true
    lastSnapMode = mode
    applySnapMode(props.snapMode)
    syncMindMapSelection(elements, appState)
    syncFlowOverlayState(elements, appState)
    if (props.fitOnOpen && !viewport?.initial && canvasApi && elements.length) {
      const api = canvasApi
      requestAnimationFrame(() => {
        if (canvasApi === api) api.scrollToContent(elements, { fitToViewport: true, viewportZoomFactor: 0.82 })
      })
    }
    if (props.startWithPen) canvasApi?.setActiveTool({ type: 'freedraw' })
    emit('ready', tidyCanvas)
    return
  }
  if (mode !== lastSnapMode) {
    lastSnapMode = mode
    if (mode !== props.snapMode) emit('update:snapMode', mode)
  }
  // Viewport-only events are frequent. Compare against the previous normalized
  // content without reparsing its elements and image payloads on every pan.
  const content = persistedContent(sceneJson)
  if (content === lastContent) return
  lastContent = content
  emit('change', sceneJson)
}

function setCanvasApi(api: ExcalidrawImperativeAPI) {
  disposeZoom?.()
  if (host.value) disposeZoom = installDrawingZoom(host.value, api)
  canvasApi = api
  syncCanvasLibrary(true)
}

function libraryChanged(next: LibraryItems) {
  const previous = canvasLibrary
  canvasLibrary = next
  if (props.libraryItems !== undefined) emit('library-change', previous, next)
}

function syncCanvasLibrary(force = false) {
  const api = canvasApi
  const desired = props.libraryItems
  if (!api || desired === undefined || props.inactive || !pageVisible.value) return
  if (!force && canvasLibrary.length === desired.length &&
      canvasLibrary.every((item, index) => sameLibraryItem(item, desired[index]!))) return
  void api.updateLibrary({
    merge: false,
    libraryItems: (current) => {
      if (canvasApi !== api || props.inactive) return current
      // Excalidraw batches library notifications. Record edits queued ahead of this load.
      libraryChanged(current)
      canvasLibrary = props.libraryItems ?? desired
      return canvasLibrary
    },
  }).catch((cause: unknown) => console.warn('Unable to load account drawing library', cause))
}

function editableCanvas() {
  if (!canvasApi || !ready || !pageVisible.value || !host.value || host.value.closest('[inert]')) return null
  const state = canvasApi.getAppState()
  if (state.viewModeEnabled || state.isLoading || state.editingTextElement ||
      state.editingLinearElement || state.croppingElementId || state.newElement ||
      state.selectedElementsAreBeingDragged || state.isResizing || state.isRotating) return null
  return canvasApi
}

function selectedIds(api: ExcalidrawImperativeAPI | null) {
  return Object.entries(api?.getAppState().selectedElementIds ?? {}).filter(([, selected]) => selected).map(([id]) => id)
}

function selectedElements(ids: AppState['selectedElementIds']) {
  if (!Object.keys(ids).length) return []
  return canvasApi?.getSceneElementsIncludingDeleted().filter(element => ids[element.id] && !element.isDeleted) ?? []
}

function selectedText(selection: readonly OrderedExcalidrawElement[]) {
  const selected = selection[0]
  if (!canvasApi || selection.length !== 1 || !selected || selected.locked) return
  const elements = canvasApi.getSceneElementsIncludingDeleted()
  const text = selected.type === 'text' ? selected : elements.find(element => element.type === 'text' && element.containerId === selected.id && !element.isDeleted && !element.locked)
  if (text?.type === 'text' && textSource(text).trim()) return text
}

type AlignAction =
  | 'alignLeft'
  | 'alignHorizontallyCentered'
  | 'alignRight'
  | 'alignTop'
  | 'alignVerticallyCentered'
  | 'alignBottom'
  | 'distributeHorizontally'
  | 'distributeVertically'

function alignUnitCount(elements: readonly OrderedExcalidrawElement[]) {
  if (elements.some(element => element.locked || element.type === 'frame' || element.type === 'magicframe')) return 0
  return new Set(elements.map(({ id, groupIds }) => groupIds[groupIds.length - 1] ?? id)).size
}

function canAlign(elements: readonly OrderedExcalidrawElement[]) {
  return elements.length >= 2 && alignUnitCount(elements) >= 2
}

function canDistribute(elements: readonly OrderedExcalidrawElement[]) {
  return elements.length >= 3 && alignUnitCount(elements) >= 3
}

function currentExportThemeMode(): DrawingExportThemeMode {
  return cyberActive.value ? 'cyber' : effective.value
}

let copyingPng = false
async function copySelectionAsPng() {
  if (copyingPng || props.inactive || !pageVisible.value || host.value?.closest('[inert]')) return
  const api = canvasApi
  if (!api || !ready) return
  const state = api.getAppState()
  if (state.isLoading || state.editingTextElement || editingMindMapNodeId.value) return
  const selection = selectedElements(state.selectedElementIds)
  if (!selection.length) {
    toast('请先选中要复制的画板元素', 'ri-information-line')
    return
  }
  copyingPng = true
  try {
    const blob = await renderSelectionPngBlob({
      elements: api.getSceneElements(),
      selectedElementIds: state.selectedElementIds,
      appState: state,
      files: api.getFiles(),
      themeMode: currentExportThemeMode(),
      scale: 2,
      padding: 24,
    })
    const outcome = await copyPngBlobToClipboard(blob, props.name)
    if (outcome === 'clipboard') {
      toast('已复制高清 PNG，可直接粘贴到聊天或文档', 'ri-image-line')
    } else {
      toast('剪贴板写入受限，已自动下载高清 @2x PNG', 'ri-download-2-line')
    }
  } catch (error) {
    toast(error instanceof Error ? error.message : '复制选区图片失败，请稍后重试', 'ri-error-warning-line')
  } finally {
    copyingPng = false
  }
}

function scrollFlowElementIntoView(api: ExcalidrawImperativeAPI, target: OrderedExcalidrawElement) {
  const state = api.getAppState()
  if (!state.width || !state.height || !state.zoom?.value) return
  const left = -state.scrollX
  const top = -state.scrollY
  const right = left + state.width / state.zoom.value
  const bottom = top + state.height / state.zoom.value
  const margin = 48 / state.zoom.value
  if (
    target.x < left + margin ||
    target.y < top + margin ||
    target.x + target.width > right - margin ||
    target.y + target.height > bottom - margin
  ) {
    api.scrollToContent(target, { animate: true })
  }
}

function enterSelectedFlowNodeTextEdit() {
  void nextTick(() => {
    const excalidrawEl = host.value?.querySelector<HTMLElement>('.excalidraw')
    if (!excalidrawEl) return
    excalidrawEl.focus({ preventScroll: true })
    excalidrawEl.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true }),
    )
    requestAnimationFrame(() => {
      const editor = host.value?.querySelector<HTMLElement & { select?: () => void }>('.excalidraw-wysiwyg')
      editor?.select?.()
    })
  })
}

function handleFlowGrow(direction: FourWayDirection, targetCenter?: FlowPoint) {
  const api = editableCanvas()
  const current = selectedFlowElement.value
  if (!api || !current) return
  const elements = api.getSceneElementsIncludingDeleted()
  const source = elements.find((el) => el.id === current.id)
  if (!source || !canExtendFlow(source)) return
  const next = extendFlowInDirection(
    elements,
    source,
    direction,
    fontPreference?.font.value ?? api.getAppState().currentItemFontFamily ?? 2,
    targetCenter ? { targetCenter } : undefined,
  )
  insertNodes(api, next.elements, next.selectedId)
  const child = next.elements.find((el) => el.id === next.selectedId)
  if (child) scrollFlowElementIntoView(api, child)
  enterSelectedFlowNodeTextEdit()
}

function handleFlowConnect(
  sourceId: string,
  targetId: string,
  exitSide: FourWayDirection,
  entrySide: FourWayDirection,
) {
  const api = editableCanvas()
  if (!api) return
  const elements = api.getSceneElementsIncludingDeleted()
  const source = elements.find((el) => el.id === sourceId)
  const target = elements.find((el) => el.id === targetId)
  if (!source || !target || !canExtendFlow(source) || !canExtendFlow(target)) return
  const next = connectFlowNodes(
    elements,
    source,
    target,
    exitSide,
    fontPreference?.font.value ?? api.getAppState().currentItemFontFamily ?? 2,
    entrySide,
  )
  insertNodes(api, next.elements, next.arrowId)
}

function handleApplySemanticPreset(presetId: DrawingSemanticPresetId) {
  const api = editableCanvas()
  if (!api) return
  const state = api.getAppState()
  const elements = api.getSceneElementsIncludingDeleted()
  const result = applySemanticPresetToSelection(elements, state.selectedElementIds, presetId)
  if (!result.changedCount) return
  api.updateScene({
    elements: result.elements,
    captureUpdate: CaptureUpdateAction.IMMEDIATELY,
  })
  activeSemanticPresetId.value = presetId
}

function handleWysiwygUrlPaste(event: ClipboardEvent): boolean {
  if (props.inactive || !pageVisible.value || host.value?.closest('[inert]')) return false
  const api = canvasApi
  if (!api || !ready) return false
  const state = api.getAppState()
  if (state.viewModeEnabled || !state.editingTextElement) return false
  const target = event.target instanceof Element ? event.target.closest('.excalidraw-wysiwyg') : null
  if (!target) return false
  const input = target as HTMLElement & { value?: string; selectionStart?: number; selectionEnd?: number }
  const start = input.selectionStart
  const end = input.selectionEnd
  const currentSource = input.value
  if (typeof start !== 'number' || typeof end !== 'number' || start >= end || typeof currentSource !== 'string') {
    return false
  }
  const pasted = event.clipboardData?.getData('text/plain') ?? ''
  if (!pasted) return false
  const elements = api.getSceneElementsIncludingDeleted()
  const live = elements.find((el) => el.id === state.editingTextElement!.id && !el.isDeleted)
  if (!live) return false
  const applied = applyUrlLinkToTextSelection(live, currentSource, start, end, pasted)
  if (!applied) return false
  event.preventDefault()
  event.stopPropagation()
  api.updateScene({
    elements: elements.map((el) =>
      el.id === live.id && el.type === 'text'
        ? newElementWith(el, { originalText: currentSource, customData: applied.customData })
        : el,
    ),
    captureUpdate: CaptureUpdateAction.IMMEDIATELY,
  })
  const richInput = input as HTMLElement & { oninput?: ((ev: Event) => void) | null }
  if (typeof richInput.oninput === 'function') {
    richInput.oninput(new Event('input'))
  }
  toast('已将选中文字转为链接', 'ri-link')
  return true
}

function onHostPaste(event: ClipboardEvent) {
  if (activeMindMap.value && activeMindMapNodeId.value && !editingMindMapNodeId.value) {
    handleProxyPaste(event)
    return
  }
  handleWysiwygUrlPaste(event)
}

function openFlow() {
  const api = editableCanvas()
  if (!api) return
  const selected = selectedElements(api.getAppState().selectedElementIds)
  const source = selected.length === 1 ? selected[0] : undefined
  flowSourceId.value = source && canExtendFlow(source) ? source.id : ''
  direction.value = 'free'
  flowOpen.value = true
  void nextTick(() => flowMenu.value?.focus({ preventScroll: true }))
}

function chooseFlow(preset: FlowPreset) {
  flowOpen.value = false
  const api = editableCanvas()
  if (!api) return
  if (direction.value === 'free') {
    beginPlacement(preset)
    return
  }
  const elements = api.getSceneElementsIncludingDeleted()
  const source = elements.find(e => e.id === flowSourceId.value)
  if (!source || !canExtendFlow(source) || !api.getAppState().selectedElementIds[source.id]) return
  const next = extendFlow(elements, source, preset, direction.value, fontPreference?.font.value ?? 2)
  insertNodes(api, next.elements, next.selectedId)
  const child = next.elements.find(e => e.id === next.selectedId)!
  const state = api.getAppState()
  if (child.x + child.width > state.width / state.zoom.value - state.scrollX ||
      child.y + child.height > state.height / state.zoom.value - state.scrollY) api.scrollToContent(child)
}

type TableEditor = {
  data: TableData; x: number; y: number; start: [number, number]
  group?: string; version?: string; error: string
}
const tableEditor = ref<TableEditor>()

function editTable(group: string, start: [number, number] = [0, 0]) {
  const api = editableCanvas()
  if (!api) return
  const table = readTable(api.getSceneElementsIncludingDeleted(), group)
  if (!table) {
    toast('请先解锁表格、恢复水平角度，并确认单元格完整', 'ri-information-line')
    return
  }
  const { x, y, data, version } = table
  tableEditor.value = { x, y, data, group, version, start, error: '' }
}

function doubleClickCell(event: MouseEvent) {
  if (!(event.target instanceof HTMLCanvasElement)) return
  const api = editableCanvas()
  if (!api || api.getAppState().activeTool.type !== 'selection') return
  const { x, y } = viewportCoordsToSceneCoords(event, api.getAppState())
  const elements = api.getSceneElementsIncludingDeleted()
  const mindMapHit = hitTestMindMapNode(elements, x, y)
  if (mindMapHit) {
    event.preventDefault()
    event.stopPropagation()
    if (editingMindMapNodeId.value !== mindMapHit.node.node.id) {
      startMindMapEdit(mindMapHit.doc, mindMapHit.node.node.id, undefined, true)
    }
    return
  }
  for (let i = elements.length - 1; i >= 0; i--) {
    const el = elements[i]!
    if (el.isDeleted || (el.type === 'text' && el.containerId) || el.type === 'frame' ||
        x < el.x || y < el.y || x > el.x + el.width || y > el.y + el.height) continue
    const group = tableGroup(el)
    if (!group || el.locked || el.angle) return
    event.preventDefault()
    event.stopPropagation()
    const { row, col } = el.customData!.waoTable
    editTable(group, [row, col])
    return
  }
}

function applyTable(data: TableData) {
  const editor = tableEditor.value
  const api = editableCanvas()
  if (!editor) return
  if (!api) { editor.error = '画板暂不可编辑，请稍后重试'; return }
  const scene = api.getSceneElementsIncludingDeleted()
  const existing = editor.group ? readTable(scene, editor.group) : undefined
  if (editor.group && existing?.version !== editor.version) {
    editor.error = '编辑期间表格已变化，请复制需要保留的内容后重新打开'
    return
  }
  try {
    const { elements, selectedElementIds, selectedGroupIds } = drawTable(scene, data, editor, existing)
    api.setActiveTool({ type: 'selection' })
    api.updateScene({ elements, appState: { selectedElementIds, selectedGroupIds, editingGroupId: null },
      captureUpdate: CaptureUpdateAction.IMMEDIATELY })
    tableEditor.value = undefined
    void nextTick(() => host.value?.querySelector<HTMLElement>('.excalidraw')?.focus({ preventScroll: true }))
  } catch {
    editor.error = '表格未能写入画板，内容已保留，请重试'
  }
}

let takingShot = false
async function insertScreenshot() {
  const api = editableCanvas()
  if (!api || takingShot) return
  takingShot = true
  try {
    const { useScreenshotCapture } = await import('@/composables/screenshotCapture')
    const file = await useScreenshotCapture().captureForFile()
    if (!file) return
    const dataURL = await new Promise<BinaryFileData['dataURL']>((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => resolve(reader.result as BinaryFileData['dataURL'])
      reader.onerror = () => reject(Error('无法读取截图'))
      reader.readAsDataURL(file)
    })
    const image = new Image()
    image.src = dataURL
    await image.decode()
    if (editableCanvas() !== api || props.inactive) throw Error('画板已切换，未插入截图')
    const state = api.getAppState()
    const { x, y } = viewportCoordsToSceneCoords({
      clientX: state.offsetLeft + state.width / 2, clientY: state.offsetTop + state.height / 2,
    }, state)
    const scale = Math.min(1, 0.75 * state.width / image.width, 0.75 * state.height / image.height) / state.zoom.value
    const width = image.width * scale, height = image.height * scale
    const fileId = crypto.randomUUID() as BinaryFileData['id']
    const [element] = convertToExcalidrawElements([{
      type: 'image', x: x - width / 2, y: y - height / 2, width, height, fileId, status: 'saved',
    }])
    if (!element) throw Error('未能创建图片元素')
    api.addFiles([{ id: fileId, dataURL, mimeType: 'image/png', created: Date.now() }])
    insertNodes(api, [...api.getSceneElementsIncludingDeleted(), element], element.id)
  } catch (error) {
    if (!(error instanceof DOMException && error.name === 'NotAllowedError')) {
      toast(String(error).replace(/^SCREEN_PERMISSION_REQUIRED:/, ''), 'ri-error-warning-line')
    }
  } finally { takingShot = false }
}

function beginPlacement(item: '思维导图' | '表格' | FlowPreset) {
  if (!editableCanvas()) return
  placing.value = item
  void nextTick(() => placement.value?.focus({ preventScroll: true }))
}

function placeObject(event: MouseEvent) {
  const item = placing.value
  if (!item) return
  placing.value = undefined
  const api = editableCanvas()
  if (!api) return
  const state = api.getAppState()
  const point = event.detail ? event : { clientX: state.offsetLeft + state.width / 2, clientY: state.offsetTop + state.height / 2 }
  const { x, y } = viewportCoordsToSceneCoords(point, state)
  if (item === '表格') {
    tableEditor.value = { data: emptyTable(), x, y, start: [0, 0], error: '' }
    return
  }
  const object = item === '思维导图' ? createMindMap(x, y, state.currentItemFontFamily)
    : createFlowNode(item, { x, y }, fontPreference?.font.value ?? 2)
  insertNodes(api, [...api.getSceneElementsIncludingDeleted(), ...object.elements], object.selectedId)
  if (item === '思维导图' && 'doc' in object) {
    activeMindMap.value = object.doc
    activeMindMapNodeId.value = object.selectedId
    void nextTick(() => mindMapOverlayRef.value?.focusProxy())
  }
}

function insertNodes(api: ExcalidrawImperativeAPI, elements: readonly OrderedExcalidrawElement[], selectedId: string) {
  api.setActiveTool({ type: 'selection' })
  api.updateScene({ elements,
    appState: { selectedElementIds: { [selectedId]: true }, selectedGroupIds: {}, editingGroupId: null },
    captureUpdate: CaptureUpdateAction.IMMEDIATELY })
  host.value?.querySelector<HTMLElement>('.excalidraw')?.focus({ preventScroll: true })
}

function scrollMindMapNodeIntoView(api: ExcalidrawImperativeAPI, elements: readonly OrderedExcalidrawElement[], nodeId: string) {
  const target = elements.find((el) => el.id === nodeId && !el.isDeleted)
  if (!target) return
  const state = api.getAppState()
  if (!state.width || !state.height || !state.zoom?.value) return
  const left = -state.scrollX
  const top = -state.scrollY
  const right = left + state.width / state.zoom.value
  const bottom = top + state.height / state.zoom.value
  const margin = 48 / state.zoom.value
  if (
    target.x < left + margin ||
    target.y < top + margin ||
    target.x + target.width > right - margin ||
    target.y + target.height > bottom - margin
  ) {
    api.scrollToContent(target, { animate: true })
  }
}

function commitMindMapDoc(
  api: ExcalidrawImperativeAPI,
  nextDoc: MindMapDocumentV2,
  focusNodeId: string,
  options?: { startEdit?: boolean; initialText?: string; replaceAll?: boolean; scrollIntoView?: boolean },
) {
  const state = api.getAppState()
  const fontFamily = fontPreference?.font.value ?? state.currentItemFontFamily ?? 2
  const { elements } = projectMindMapToScene(api.getSceneElementsIncludingDeleted(), nextDoc, fontFamily)
  api.setActiveTool({ type: 'selection' })
  api.updateScene({
    elements,
    appState: {
      selectedElementIds: { [focusNodeId]: true },
      selectedGroupIds: {},
      editingGroupId: null,
    },
    captureUpdate: CaptureUpdateAction.IMMEDIATELY,
  })
  activeMindMap.value = nextDoc
  activeMindMapNodeId.value = focusNodeId
  legacyMindMapTarget.value = null
  if (options?.scrollIntoView !== false) {
    scrollMindMapNodeIntoView(api, elements, focusNodeId)
  }
  if (options?.startEdit) {
    const found = findNodeWithParent(nextDoc.root, focusNodeId)
    editingMindMapNodeId.value = focusNodeId
    editingMindMapText.value = options.initialText !== undefined ? options.initialText : (found?.node.text ?? '')
    editingMindMapReplaceAll.value = options.replaceAll ?? true
  } else {
    editingMindMapNodeId.value = null
    void nextTick(() => mindMapOverlayRef.value?.focusProxy())
  }
}

function startMindMapEdit(doc: MindMapDocumentV2, nodeId: string, initialText?: string, replaceAll = true) {
  const api = editableCanvas()
  if (!api) return
  const found = findNodeWithParent(doc.root, nodeId)
  if (!found) return
  activeMindMap.value = doc
  activeMindMapNodeId.value = nodeId
  api.updateScene({
    appState: { selectedElementIds: { [nodeId]: true }, selectedGroupIds: {}, editingGroupId: null },
    captureUpdate: CaptureUpdateAction.NEVER,
  })
  editingMindMapNodeId.value = nodeId
  editingMindMapText.value = initialText !== undefined ? initialText : found.node.text
  editingMindMapReplaceAll.value = replaceAll
}

function getLiveMindMapDoc(api: ExcalidrawImperativeAPI): { doc: MindMapDocumentV2; nodeId: string } | null {
  const elements = api.getSceneElementsIncludingDeleted()
  const nodeId = activeMindMapNodeId.value ?? activeMindMap.value?.root.id
  if (nodeId) {
    const resolved = readMindMapFromScene(elements, nodeId)
    if (resolved) return { doc: resolved.doc, nodeId: resolved.nodeId }
  }
  if (activeMindMap.value) {
    const found = listMindMapsInScene(elements).find((m) => m.mapId === activeMindMap.value?.mapId)
    if (found) return { doc: found.doc, nodeId: activeMindMapNodeId.value ?? found.doc.root.id }
  }
  return null
}

function handleMindMapAddChild(parentId?: string) {
  const api = editableCanvas()
  if (!api) return
  const live = getLiveMindMapDoc(api) ?? (hoveredMindMapDoc.value ? { doc: hoveredMindMapDoc.value, nodeId: parentId ?? hoveredMindMapDoc.value.root.id } : null)
  if (!live) return
  const targetId = parentId ?? live.nodeId
  const result = addChild(live.doc, targetId)
  if (!result) return
  commitMindMapDoc(api, result.doc, result.newNodeId, { startEdit: true, replaceAll: true })
}

function handleMindMapAddSibling(nodeId?: string, before = false) {
  const api = editableCanvas()
  if (!api) return
  const live = getLiveMindMapDoc(api)
  if (!live) return
  const targetId = nodeId ?? live.nodeId
  const result = before ? addSiblingBefore(live.doc, targetId) : addSiblingAfter(live.doc, targetId)
  if (!result) return
  commitMindMapDoc(api, result.doc, result.newNodeId, { startEdit: true, replaceAll: true })
}

function handleMindMapAddParent(nodeId?: string) {
  const api = editableCanvas()
  if (!api) return
  const live = getLiveMindMapDoc(api)
  if (!live) return
  const targetId = nodeId ?? live.nodeId
  const result = addParent(live.doc, targetId)
  if (!result) {
    toast('中心主题不能再插入父主题', 'ri-information-line')
    return
  }
  commitMindMapDoc(api, result.doc, result.newNodeId, { startEdit: true, replaceAll: true })
}

function handleMindMapDelete(liftChildren = false) {
  const api = editableCanvas()
  if (!api) return
  const live = getLiveMindMapDoc(api)
  if (!live) return
  const result = liftChildren ? deleteNodeLiftChildren(live.doc, live.nodeId) : deleteSubtree(live.doc, live.nodeId)
  if (!result) {
    toast('根节点不可单删，请框选整张导图删除', 'ri-information-line')
    return
  }
  commitMindMapDoc(api, result.doc, result.nextFocusId)
}

function handleMindMapToggleCollapse(nodeId?: string) {
  const api = editableCanvas()
  if (!api) return
  const live = getLiveMindMapDoc(api) ?? (hoveredMindMapDoc.value ? { doc: hoveredMindMapDoc.value, nodeId: nodeId ?? hoveredMindMapDoc.value.root.id } : null)
  if (!live) return
  const targetId = nodeId ?? live.nodeId
  const nextDoc = toggleCollapse(live.doc, targetId)
  if (!nextDoc) return
  commitMindMapDoc(api, nextDoc, targetId, { scrollIntoView: false })
}

function handleMindMapToggleCollapseAll() {
  const api = editableCanvas()
  if (!api) return
  const live = getLiveMindMapDoc(api)
  if (!live) return
  const nextDoc = toggleCollapseAll(live.doc)
  commitMindMapDoc(api, nextDoc, live.doc.root.id)
}

function handleMindMapStructure(structure: MindMapStructure) {
  const api = editableCanvas()
  if (!api) return
  const live = getLiveMindMapDoc(api)
  if (!live) return
  commitMindMapDoc(api, setStructure(live.doc, structure), live.nodeId)
}

function handleMindMapColor(colorMode: MindMapColorMode) {
  const api = editableCanvas()
  if (!api) return
  const live = getLiveMindMapDoc(api)
  if (!live) return
  commitMindMapDoc(api, setColorMode(live.doc, colorMode), live.nodeId, { scrollIntoView: false })
}

function handleMindMapCenter() {
  const api = editableCanvas()
  if (!api) return
  const live = getLiveMindMapDoc(api)
  if (!live) return
  const mapEls = api
    .getSceneElements()
    .filter((el) => !el.isDeleted && el.customData?.waoMindMap?.mapId === live.doc.mapId)
  if (mapEls.length) {
    api.scrollToContent(mapEls, { fitToViewport: true, viewportZoomFactor: 0.82, animate: true })
  }
}

function handleMindMapReparent(nodeId: string, targetId: string, position: DropPosition) {
  const api = editableCanvas()
  if (!api) return
  const live = getLiveMindMapDoc(api) ?? (hoveredMindMapDoc.value ? { doc: hoveredMindMapDoc.value, nodeId } : null)
  if (!live) return
  const nextDoc = reparentNode(live.doc, nodeId, targetId, position)
  if (!nextDoc) return
  commitMindMapDoc(api, nextDoc, nodeId)
}

function handleMindMapCommitEdit(nodeId: string, text: string, andAddChild: boolean) {
  const api = editableCanvas()
  editingMindMapNodeId.value = null
  if (!api) return
  const live = getLiveMindMapDoc(api)
  if (!live) return
  const updated = updateNodeText(live.doc, nodeId, text)
  if (!updated) return
  if (andAddChild) {
    const added = addChild(updated, nodeId)
    if (added) {
      commitMindMapDoc(api, added.doc, added.newNodeId, { startEdit: true, replaceAll: true })
      return
    }
  }
  commitMindMapDoc(api, updated, nodeId)
}

function handleMindMapDirectImeEdit(nodeId: string, initialText: string) {
  const api = editableCanvas()
  if (!api) return
  const live = getLiveMindMapDoc(api)
  if (!live) return
  editingMindMapNodeId.value = nodeId
  editingMindMapText.value = initialText
  editingMindMapReplaceAll.value = false
}

function handleOutlineSelect(nodeId: string) {
  const api = editableCanvas()
  if (!api || !activeMindMap.value) return
  const elements = api.getSceneElementsIncludingDeleted()
  api.updateScene({
    appState: { selectedElementIds: { [nodeId]: true }, selectedGroupIds: {}, editingGroupId: null },
    captureUpdate: CaptureUpdateAction.NEVER,
  })
  activeMindMapNodeId.value = nodeId
  scrollMindMapNodeIntoView(api, elements, nodeId)
}

function handleOutlineRename(nodeId: string, text: string) {
  const api = editableCanvas()
  if (!api) return
  const live = getLiveMindMapDoc(api)
  if (!live) return
  const nextDoc = updateNodeText(live.doc, nodeId, text)
  if (!nextDoc) return
  commitMindMapDoc(api, nextDoc, nodeId, { scrollIntoView: false })
}

function handleMindMapPasteMarkdown(rawText: string) {
  const api = editableCanvas()
  if (!api) return
  const live = getLiveMindMapDoc(api)
  if (!live) return
  const parsed = parseMarkdownToNodes(rawText)
  if (!parsed.length) return
  const inserted = insertSubtree(live.doc, live.nodeId, parsed)
  if (!inserted) return
  commitMindMapDoc(api, inserted.doc, inserted.firstInsertedId)
  toast(`已解析粘贴 ${parsed.length} 组导图分支`, 'ri-node-tree')
}

function handleMindMapCopyMarkdown() {
  const api = editableCanvas()
  if (!api) return
  const live = getLiveMindMapDoc(api)
  if (!live) return
  const found = findNodeWithParent(live.doc.root, live.nodeId)
  if (!found) return
  const md = serializeNodeToMarkdown(found.node)
  if (navigator.clipboard?.writeText) {
    void navigator.clipboard.writeText(md).then(
      () => toast('已复制为 Markdown 缩进清单', 'ri-file-copy-line'),
      () => toast('复制失败，请检查剪贴板权限', 'ri-error-warning-line'),
    )
  }
}

function handleProxyPaste(event: ClipboardEvent) {
  const text = event.clipboardData?.getData('text/plain') ?? ''
  if (!isStructuredMarkdownPaste(text)) return
  event.preventDefault()
  event.stopPropagation()
  handleMindMapPasteMarkdown(text)
}

function handleProxyCopy(event: ClipboardEvent) {
  const api = editableCanvas()
  if (!api) return
  const live = getLiveMindMapDoc(api)
  if (!live) return
  const found = findNodeWithParent(live.doc.root, live.nodeId)
  if (!found) return
  const md = serializeNodeToMarkdown(found.node)
  event.clipboardData?.setData('text/plain', md)
  event.preventDefault()
  event.stopPropagation()
  toast('已复制为 Markdown 缩进清单', 'ri-file-copy-line')
}

function upgradeCurrentLegacyMindMap() {
  const api = editableCanvas()
  const legacy = legacyMindMapTarget.value
  if (!api || !legacy) return
  const state = api.getAppState()
  const fontFamily = fontPreference?.font.value ?? state.currentItemFontFamily ?? 2
  const upgraded = upgradeLegacyMindMap(api.getSceneElementsIncludingDeleted(), legacy, fontFamily)
  api.setActiveTool({ type: 'selection' })
  api.updateScene({
    elements: upgraded.elements,
    appState: {
      selectedElementIds: { [upgraded.selectedId]: true },
      selectedGroupIds: {},
      editingGroupId: null,
    },
    captureUpdate: CaptureUpdateAction.IMMEDIATELY,
  })
  legacyMindMapTarget.value = null
  activeMindMap.value = upgraded.doc
  activeMindMapNodeId.value = upgraded.selectedId
  toast('已无损升级为新版导图，支持 Cmd/Ctrl+Z 撤销', 'ri-sparkling-line')
  void nextTick(() => mindMapOverlayRef.value?.focusProxy())
}

function onCanvasPointerMove(event: PointerEvent) {
  if (mindMapSpacePress.active) {
    markSpacePointerMoved(mindMapSpacePress)
  }
  const api = editableCanvas()
  if (!api || editingMindMapNodeId.value) return
  const state = api.getAppState()
  if (state.activeTool?.type !== 'selection') {
    hoveredMindMapNodeId.value = null
    hoveredMindMapDoc.value = null
    return
  }
  const elements = api.getSceneElements()
  const maps = listMindMapsInScene(elements)
  if (!maps.length) {
    hoveredMindMapNodeId.value = null
    hoveredMindMapDoc.value = null
    return
  }
  const pt = viewportCoordsToSceneCoords(event, state)
  const padX = 36 / Math.max(0.5, state.zoom.value)
  const padBottom = 26 / Math.max(0.5, state.zoom.value)
  for (const entry of maps) {
    const layout = layoutMindMap(entry.doc)
    if (
      pt.x < layout.bounds.minX - padX ||
      pt.x > layout.bounds.maxX + padX ||
      pt.y < layout.bounds.minY - 8 ||
      pt.y > layout.bounds.maxY + padBottom
    ) {
      continue
    }
    for (const item of layout.orderedNodes) {
      if (
        pt.x >= item.x - padX &&
        pt.x <= item.x + item.width + padX &&
        pt.y >= item.y - 6 &&
        pt.y <= item.y + item.height + padBottom
      ) {
        hoveredMindMapDoc.value = entry.doc
        hoveredMindMapNodeId.value = item.node.id
        return
      }
    }
  }
  hoveredMindMapNodeId.value = null
  hoveredMindMapDoc.value = null
}

function onCanvasPointerLeave() {
  hoveredMindMapNodeId.value = null
  hoveredMindMapDoc.value = null
}

const htmlEditor = ref<{ id?: string; initial: HtmlInput; file?: File }>()
const focusedPage = ref<{ id: string; title: string }>()
const pageScale = ref(100)

function interactWithPage(element: ExcalidrawEmbeddableElement, expand: boolean) {
  // Excalidraw checks reference equality when routing pointer events to the frame.
  const live = canvasApi?.getSceneElements().find(item => item.id === element.id)
  if (!canvasApi || live?.type !== 'embeddable') return
  canvasApi.updateScene({
    appState: { activeEmbeddable: { element: live, state: 'active' } },
    captureUpdate: CaptureUpdateAction.NEVER,
  })
  if (expand) {
    pageScale.value = 100
    focusedPage.value = { id: element.id, title: readHtmlPage(element)?.name || element.link || 'HTML' }
  }
}

function returnToCanvas() {
  focusedPage.value = undefined
  canvasApi?.updateScene({ appState: { activeEmbeddable: null }, captureUpdate: CaptureUpdateAction.NEVER })
  host.value?.querySelector<HTMLElement>('.excalidraw')?.focus()
}

function openHtml(element?: ExcalidrawEmbeddableElement, file?: File) {
  if (!editableCanvas()) return
  const initial = element?.type === 'embeddable'
    ? { link: htmlAddress(element.link ?? ''), page: readHtmlPage(element) } : { link: '' }
  htmlEditor.value = { id: element?.id, initial, file }
}

function dropHtml(event: DragEvent) {
  const file = event.dataTransfer?.files[0]
  if (!file || !/\.html?$/i.test(file.name)) return
  event.preventDefault()
  event.stopPropagation()
  openHtml(undefined, file)
}

function applyHtml({ link, page }: HtmlInput) {
  const api = editableCanvas()
  if (!api || !htmlEditor.value) return
  const { id } = htmlEditor.value
  const elements = api.getSceneElementsIncludingDeleted()
  if (id) {
    insertNodes(api, elements.map(el => {
      if (el.id !== id || el.type !== 'embeddable') return el
      const customData = { ...el.customData }
      if (page) customData.waoHtml = page
      else delete customData.waoHtml
      return newElementWith(el, { link, customData })
    }), id)
  } else {
    const state = api.getAppState()
    const { x, y } = viewportCoordsToSceneCoords({
      clientX: state.offsetLeft + state.width / 2, clientY: state.offsetTop + state.height / 2,
    }, state)
    const width = Math.min(960, state.width * 0.8 / state.zoom.value)
    const height = Math.min(640, state.height * 0.68 / state.zoom.value)
    // The skeleton API has no embeddable constructor. Reuse its base geometry and generated id.
    const [base] = convertToExcalidrawElements([{ type: 'rectangle', width, height,
      x: x - width / 2, y: y - height / 2, roughness: 0, link, customData: page ? { waoHtml: page } : {} }])
    if (!base || base.type !== 'rectangle') return
    const embed = { ...base, type: 'embeddable' as const }
    insertNodes(api, [...elements, embed], embed.id)
  }
  htmlEditor.value = undefined
}

function renderSelectionTools(mobile: boolean, state: UIAppState, execute?: (name: AlignAction | 'bindText' | 'wrapTextInContainer') => void) {
  if (state.editingTextElement) return null
  const button = (label: string, icon: string, title: string, onClick: () => void, compact = false, disabled = false) =>
    createElement('button', { type: 'button', className: 'wao-drawing-text-format', 'aria-label': label, title, onClick, disabled },
      createElement('i', { className: icon, 'aria-hidden': 'true' }), compact ? null : createElement('span', null, label))
  const sep = () => createElement('span', { className: 'wao-drawing-tools-sep', 'aria-hidden': 'true' })
  const copyPngBtn = (compact = mobile) =>
    button('复制为图', 'ri-image-line', '复制选中元素为高清 @2x PNG（Cmd/Ctrl+Shift+C）', () => void copySelectionAsPng(), compact)
  const selection = selectedElements(state.selectedElementIds)
  if (state.viewModeEnabled) {
    if (!selection.length) return null
    return createElement('div', { className: 'wao-drawing-selection-tools' }, copyPngBtn(mobile))
  }
  const group = tableGroup(selection.find(el => tableGroup(el)))
  if (group && selection.every(el => el.groupIds.includes(group))) {
    return createElement('div', { className: 'wao-drawing-selection-tools' },
      button('编辑表格', 'ri-table-2', '修改表格内容、行列和配色', () => editTable(group), mobile),
      sep(),
      copyPngBtn(mobile))
  }
  const embed = selection.length === 1 ? selection[0] : undefined
  if (embed?.type === 'embeddable') {
    const missing = isLocalHtml(embed.link ?? '') && !readHtmlPage(embed)
    const interactive = !missing && !staticDesktopHtml() && !!htmlAddress(embed.link ?? '')
    const active = state.activeEmbeddable?.state === 'active' && state.activeEmbeddable.element.id === embed.id
    return createElement('div', { className: 'wao-drawing-selection-tools wao-page-actions' },
      interactive && (active
        ? button('返回画板', 'ri-cursor-line', '退出页面操作，继续绘图', returnToCanvas, mobile)
        : button('操作页面', 'ri-play-circle-line', '在画板内操作，也可以双击页面', () => interactWithPage(embed, false), mobile)),
      interactive && button('放大查看', 'ri-expand-diagonal-line', '铺满画布并操作页面', () => interactWithPage(embed, true), mobile),
      button(missing ? '导入 HTML' : '编辑 HTML', 'ri-code-box-line', '更换页面或修改页内定位', () => openHtml(embed), mobile),
      sep(),
      copyPngBtn(true))
  }
  const v2Target = canvasApi && selection.length === 1 && readMindMapFromScene(canvasApi.getSceneElementsIncludingDeleted(), selection[0]!)
  if (v2Target) return createElement('div', { className: 'wao-drawing-selection-tools' },
    button('子主题', 'ri-node-tree', '插入子主题 (Tab)', () => handleMindMapAddChild(v2Target.nodeId), mobile),
    button('同级', 'ri-git-branch-line', '插入同级主题 (Enter)', () => handleMindMapAddSibling(v2Target.nodeId), mobile),
    button('大纲', 'ri-list-check-2', '打开或收起右侧轻量大纲', () => { mindMapOutlineOpen.value = !mindMapOutlineOpen.value }, mobile),
    sep(),
    copyPngBtn(mobile))
  const legacyTarget = canvasApi && selection.length === 1 && detectLegacyMindMap(canvasApi.getSceneElementsIncludingDeleted(), selection[0]!)
  if (legacyTarget) return createElement('div', { className: 'wao-drawing-selection-tools wao-page-actions' },
    button('升级为新版导图', 'ri-sparkling-line', '原地无损升级并移除旧外框（可 Cmd/Ctrl+Z 撤销）', () => {
      legacyMindMapTarget.value = legacyTarget
      upgradeCurrentLegacyMindMap()
    }, mobile))
  const flow = button('流程图', 'ri-flow-chart', '插入流程节点或连接下一步', openFlow, mobile)
  const text = selectedText(selection)
  if (text) return createElement('div', { className: 'wao-drawing-selection-tools' },
    !text.containerId && execute
      ? button('文字加框', 'ri-shape-line', '在文字外创建绑定方框', () => execute('wrapTextInContainer'), mobile)
      : flow,
    button('文字高亮', 'ri-mark-pen-line', '文字高亮', openTextStyle, mobile),
    button('文字链接', 'ri-link', '编辑文字链接', () => openTextLink(), true),
    sep(),
    copyPngBtn(mobile))
  if (!execute || !canAlign(selection)) {
    if (selection.length > 0) {
      return createElement('div', { className: 'wao-drawing-selection-tools' },
        flow,
        sep(),
        copyPngBtn(mobile))
    }
    return createElement('div', { className: 'wao-drawing-selection-tools' },
      button('截图', 'ri-scissors-cut-line', '截图并插入画板', () => void insertScreenshot(), mobile),
      button('表格', 'ri-table-2', '在画布上放置可编辑表格', () => beginPlacement('表格'), mobile),
      flow, button('思维导图', 'ri-node-tree', '在画布上放置思维导图', () => beginPlacement('思维导图'), mobile),
      button('嵌入 HTML', 'ri-code-box-line', '嵌入本机 HTML 或网页', () => openHtml(), mobile))
  }
  const bindable = selection.length === 2 && selection.some(e => e.type === 'text' && !e.containerId) &&
    selection.some(e => ['rectangle', 'diamond', 'ellipse'].includes(e.type) && !e.boundElements?.some(b => b.type === 'text'))
  const distributable = canDistribute(selection)
  const align = (action: AlignAction) => {
    const api = editableCanvas()
    if (!api) return
    const currentSelection = selectedElements(api.getAppState().selectedElementIds)
    const isDistribute = action === 'distributeHorizontally' || action === 'distributeVertically'
    if (isDistribute ? canDistribute(currentSelection) : canAlign(currentSelection)) execute(action)
  }
  return createElement('div', { role: 'group', 'aria-label': '选区对齐与分布', className: 'wao-drawing-selection-tools wao-drawing-align-tools' },
    bindable && button('绑定文字', 'ri-link', '将文字绑定到图形中央', () => execute('bindText'), mobile),
    button('左对齐', 'ri-align-item-left-line', '左对齐（贴齐最左侧边缘）', () => align('alignLeft'), true),
    button('列居中', 'ri-align-item-horizontal-center-line', '列居中（对齐到同一竖线）', () => align('alignHorizontallyCentered'), true),
    button('右对齐', 'ri-align-item-right-line', '右对齐（贴齐最右侧边缘）', () => align('alignRight'), true),
    button('顶对齐', 'ri-align-item-top-line', '顶对齐（贴齐最顶部边缘）', () => align('alignTop'), true),
    button('行居中', 'ri-align-item-vertical-center-line', '行居中（对齐到同一横线）', () => align('alignVerticallyCentered'), true),
    button('底对齐', 'ri-align-item-bottom-line', '底对齐（贴齐最底部边缘）', () => align('alignBottom'), true),
    sep(),
    button(
      '水平等距分布',
      'ri-expand-width-line',
      distributable ? '水平等距分布（Option/Alt+H）' : '水平等距分布（需选中至少 3 个图形）',
      () => align('distributeHorizontally'),
      true,
      !distributable,
    ),
    button(
      '垂直等距分布',
      'ri-expand-height-line',
      distributable ? '垂直等距分布（Option/Alt+V）' : '垂直等距分布（需选中至少 3 个图形）',
      () => align('distributeVertically'),
      true,
      !distributable,
    ),
    sep(),
    copyPngBtn(mobile))
}

function openTextLink(hit?: HitLink) {
  const api = canvasApi
  if (!api || !ready || !pageVisible.value || props.inactive || host.value?.closest('[inert]')) return
  const state = api.getAppState()
  if (state.viewModeEnabled || state.isLoading) return
  const id = hit?.id ?? state.editingTextElement?.id
  const element = id ? api.getSceneElements().find(e => e.id === id) : selectedText(selectedElements(state.selectedElementIds))
  if (element?.type !== 'text' || element.locked) return
  const style = readTextStyle(element)
  const input = state.editingTextElement && host.value?.querySelector<HTMLTextAreaElement>('.excalidraw-wysiwyg')
  const start = hit?.offset ?? input?.selectionStart ?? 0
  const end = hit?.offset ?? input?.selectionEnd ?? style.source.length
  const range = textLinkRange(style.runs, start, end)
  if (range.start === range.end) { toast('请先选中要添加链接的文字。'); return }
  linkPreview.value = undefined
  linkEditor.value = { id: element.id, style, start: range.start, end: range.end }
}

function saveTextLink(start: number, end: number, href?: string) {
  const pending = linkEditor.value
  const api = canvasApi
  if (!api || !pending || !pageVisible.value || props.inactive || host.value?.closest('[inert]')) return
  const elements = api.getSceneElementsIncludingDeleted()
  const element = elements.find(e => e.id === pending.id && !e.isDeleted)
  const style = element?.type === 'text' ? readTextStyle(element) : undefined
  if (!style || element?.type !== 'text' || element.locked || api.getAppState().viewModeEnabled || style.source !== pending.style.source ||
      JSON.stringify(style.runs) !== JSON.stringify(pending.style.runs)) {
    dismissLinks()
    toast('文字已发生变化，请重新选中后编辑链接。')
    return
  }
  const runs = formatTextRange(style.runs, start, end, { href })
  if (runs.length > 256) { toast('文字格式分段已达上限，请缩小选区或清除部分格式。'); return }
  const customData = { ...element.customData }
  if (runs.length || style.background) customData[textStyleKey] = { ...style, runs }
  else delete customData[textStyleKey]
  api.updateScene({ elements: elements.map(e => e === element ? newElementWith(e, { customData }) : e),
    captureUpdate: CaptureUpdateAction.IMMEDIATELY })
  dismissLinks()
}

function showClickedLink(tool: AppState['activeTool'], down: PointerDownState, event?: PointerEvent, pick?: () => HitLink | undefined) {
  if (!host.value || !event || event.button !== 0 || tool.type !== 'selection' || down.drag.hasOccurred ||
      props.inactive || !pageVisible.value || canvasApi?.getAppState().editingTextElement || linkEditor.value) return
  const hit = pick?.()
  if (!hit || !safeTextHref(hit.href)) return
  const rect = host.value.getBoundingClientRect()
  linkPreview.value = { ...hit, left: Math.max(0, Math.min(event.clientX - rect.left, rect.width - 180)),
    top: Math.max(0, Math.min(event.clientY - rect.top + 12, rect.height - 48)) }
}

function openTextStyle() {
  const api = editableCanvas()
  const element = api && selectedText(selectedElements(api.getAppState().selectedElementIds))
  if (element) textStyleEditor.value = { element, value: readTextStyle(element), version: element.version, nonce: element.versionNonce }
}

function applyTextStyle(style: DrawingTextStyle) {
  const pending = textStyleEditor.value
  const api = editableCanvas()
  const elements = api?.getSceneElementsIncludingDeleted()
  const current = elements?.find(element => element.id === pending?.element.id)
  if (!api || !elements || !pending || current?.type !== 'text' || current.isDeleted || current.locked ||
      current.version !== pending.version || current.versionNonce !== pending.nonce) {
    textStyleEditor.value = undefined
    toast('文字已发生变化，请重新选中后设置高亮。', 'ri-information-line')
    return
  }
  const customData = { ...current.customData }
  if (style.background || style.runs.length) customData[textStyleKey] = style
  else delete customData[textStyleKey]
  api.updateScene({
    elements: elements.map(element => element === current ? newElementWith(current, { customData }) : element),
    captureUpdate: CaptureUpdateAction.IMMEDIATELY,
  })
  textStyleEditor.value = undefined
}

async function prepareTidy(request: DrawingTidyRequest, signal: AbortSignal) {
  const api = editableCanvas()
  if (!api) throw new Error('请先结束当前编辑，再整理草图。')
  const elements = api.getSceneElementsIncludingDeleted()
  // Keep immutable versions separately because the editor can mutate a scene element in place.
  const fingerprint = (items: readonly OrderedExcalidrawElement[]) =>
    JSON.stringify(items.map(({ id, version, versionNonce }) => [id, version, versionNonce]))
  const version = fingerprint(elements)
  const input = { elements, selectedIds: selectedIds(api), request }
  const ensureCurrent = () => {
    signal.throwIfAborted()
    if (editableCanvas() !== api || fingerprint(api.getSceneElementsIncludingDeleted()) !== version) {
      throw new Error('草图已发生变化，请重新整理。')
    }
  }
  let aiSummary: string | undefined
  if (request.mode === 'ai') {
    const [{ describeDrawingForAi }, { requestDrawingAiGuidance }] = await Promise.all([
      import('@/utils/drawingTidy'), import('@/utils/drawingAiLayoutModel'),
    ])
    ensureCurrent()
    const guidance = await requestDrawingAiGuidance(describeDrawingForAi(input), signal)
    ensureCurrent()
    aiSummary = guidance.summary
    input.request = { ...request, mode: 'layout', guidance }
  }
  const result = await calculateDrawingTidy(input, signal)
  ensureCurrent()
  const changes = new Map(result.changed.map((element) => [element.id, element]))
  const lanes = result.lanes ?? []
  const frames = lanes.length ? convertToExcalidrawElements(lanes.map(({ name, bounds }) =>
    ({ type: 'frame', name, children: [], ...bounds }))) : []
  const currentElements = new Map(elements.map((element) => [element.id, element]))
  lanes.forEach(({ units }, index) => {
    const frameId = frames[index]!.id
    for (const id of units) {
      const element = changes.get(id) ?? currentElements.get(id)
      if (element && !element.isDeleted && !element.locked) changes.set(id, { ...element, frameId })
    }
  })
  const preview = [...elements.map((element) => changes.get(element.id) ?? element), ...frames]
  const includePreview = request.mode !== 'light' && changes.size > 0
  const before = includePreview ? serializeAsJSON(elements, api.getAppState(), api.getFiles(), 'local') : ''
  const after = includePreview ? serializeAsJSON(preview, api.getAppState(), api.getFiles(), 'local') : ''
  return {
    moved: result.moved, routed: result.routed, skipped: result.skipped, changed: changes.size,
    laneCount: lanes.length, mainCount: result.mainCount, sections: result.sections, images: result.images, captions: result.captions,
    aiSummary,
    crossings: result.crossings, canExpandFrames: result.canExpandFrames, limited: result.limited, before, after,
    apply() {
      ensureCurrent()
      if (!changes.size) return
      api.updateScene({
        elements: [...api.getSceneElementsIncludingDeleted().map((element) => {
          const candidate = changes.get(element.id)
          return candidate ? newElementWith(element, candidate) : element
        }), ...frames],
        captureUpdate: CaptureUpdateAction.IMMEDIATELY,
      })
      requestAnimationFrame(() => {
        if (canvasApi === api) host.value?.querySelector<HTMLElement>('.excalidraw')?.focus({ preventScroll: true })
      })
    },
  }
}

const tidyCanvas: DrawingTidyCanvas = {
  hasSelection: () => selectedIds(editableCanvas()).length > 0,
  prepare: prepareTidy,
}

function useAdditiveSelection(event: PointerEvent) {
  // Excalidraw uses Shift for additive selection and Cmd/Ctrl for entering groups.
  Object.defineProperties(event, {
    shiftKey: { value: true, configurable: true },
    metaKey: { value: false, configurable: true },
    ctrlKey: { value: false, configurable: true },
  })
}

function tryStartMindMapBodyPointer(event: PointerEvent): boolean {
  if (
    props.inactive ||
    !pageVisible.value ||
    focusedPage.value ||
    editingMindMapNodeId.value ||
    spaceKeyHeld ||
    mindMapSpacePress.active ||
    event.button !== 0 ||
    event.shiftKey ||
    event.metaKey ||
    event.ctrlKey
  ) {
    return false
  }
  if (event.target instanceof Element && event.target.closest('.mm-overlay-root, .mm-outline-drawer')) {
    return false
  }
  const api = editableCanvas()
  if (!api) return false
  const state = api.getAppState()
  if (state.activeTool?.type !== 'selection') return false

  const elements = api.getSceneElementsIncludingDeleted?.() ?? api.getSceneElements?.() ?? []
  if (!elements.length || listMindMapsInScene(elements).length === 0) return false

  const pt = viewportCoordsToSceneCoords(event, state)
  const hit = hitTestMindMapNode(elements, pt.x, pt.y)
  if (!hit) return false

  // Preserve Excalidraw whole-map multi-selection dragging (e.g. Cmd+A or full-map marquee + shapes)
  const selectedKeys = Object.keys(state.selectedElementIds ?? {}).filter((id) => state.selectedElementIds[id])
  if (selectedKeys.length > 1) {
    const wholeMapSelected = hit.layout.orderedNodes.every((item) => Boolean(state.selectedElementIds[item.node.id]))
    if (wholeMapSelected) return false
  }

  // Capture-phase intercept: prevent Excalidraw native single-element drag from pulling text/nodes apart
  linkPreview.value = undefined
  event.preventDefault()
  event.stopPropagation()

  cleanupMindMapBodyDrag?.()

  const startDoc = hit.doc
  const startLayout = hit.layout
  const startNode = hit.node
  const nodeId = startNode.node.id
  const isRoot = startNode.depth === 0
  const descendantCount = countNodeDescendants(startNode.node)
  const pointerId = event.pointerId
  const startClientX = event.clientX
  const startClientY = event.clientY
  const startSceneX = pt.x
  const startSceneY = pt.y
  const startSceneElements = elements

  updateMindMapViewport(state)
  activeMindMap.value = startDoc
  hoveredMindMapDoc.value = startDoc
  hoveredMindMapNodeId.value = nodeId

  if (!host.value?.contains(document.activeElement)) {
    host.value?.querySelector<HTMLElement>('.excalidraw')?.focus({ preventScroll: true })
  }

  let moved = false
  let lastDx = 0
  let lastDy = 0

  const teardown = () => {
    window.removeEventListener('pointermove', onMove)
    window.removeEventListener('pointerup', onUp)
    window.removeEventListener('pointercancel', onCancel)
    window.removeEventListener('keydown', onKeyDown, true)
    cleanupMindMapBodyDrag = null
  }

  const cancelDrag = () => {
    teardown()
    mindMapBodyDragPreview.value = null
    if (isRoot && moved && canvasApi === api) {
      isInternalMindMapDrag = true
      try {
        api.updateScene({
          elements: startSceneElements,
          appState: {
            selectedElementIds: { [nodeId]: true },
            selectedGroupIds: {},
            editingGroupId: null,
          },
          captureUpdate: CaptureUpdateAction.NEVER,
        })
        activeMindMap.value = startDoc
        activeMindMapNodeId.value = nodeId
      } finally {
        isInternalMindMapDrag = false
      }
    }
  }

  const onKeyDown = (keyEvent: KeyboardEvent) => {
    if (keyEvent.key !== 'Escape') return
    keyEvent.preventDefault()
    keyEvent.stopPropagation()
    cancelDrag()
  }

  const onMove = (moveEvent: PointerEvent) => {
    if (moveEvent.pointerId !== pointerId) return
    if (canvasApi !== api || props.inactive) {
      cancelDrag()
      return
    }
    const dist = Math.hypot(moveEvent.clientX - startClientX, moveEvent.clientY - startClientY)
    if (!moved) {
      if (dist < 5) return
      moved = true
      lastMindMapNodeClick = null
    }
    const liveState = api.getAppState()
    updateMindMapViewport(liveState)
    const currScene = viewportCoordsToSceneCoords(moveEvent, liveState)

    if (isRoot) {
      const dx = Math.round(currScene.x - startSceneX)
      const dy = Math.round(currScene.y - startSceneY)
      if (dx === lastDx && dy === lastDy) return
      lastDx = dx
      lastDy = dy
      const movedDoc = moveMindMapOrigin(startDoc, dx, dy)
      const fontFamily = fontPreference?.font.value ?? liveState.currentItemFontFamily ?? 2
      const { elements: previewElements } = projectMindMapToScene(startSceneElements, movedDoc, fontFamily)
      isInternalMindMapDrag = true
      try {
        activeMindMap.value = movedDoc
        activeMindMapNodeId.value = nodeId
        api.updateScene({
          elements: previewElements,
          appState: {
            selectedElementIds: { [nodeId]: true },
            selectedGroupIds: {},
            editingGroupId: null,
          },
          captureUpdate: CaptureUpdateAction.NEVER,
        })
      } finally {
        isInternalMindMapDrag = false
      }
    } else {
      const rect = host.value?.getBoundingClientRect()
      const px = rect ? moveEvent.clientX - rect.left : moveEvent.clientX
      const py = rect ? moveEvent.clientY - rect.top : moveEvent.clientY
      const dropTarget = findMindMapDropTarget(
        startDoc,
        startLayout,
        nodeId,
        currScene.x,
        currScene.y,
        liveState.zoom?.value ?? 1,
      )
      mindMapBodyDragPreview.value = {
        nodeId,
        nodeText: startNode.node.text || '未命名主题',
        descendantCount,
        pointerX: px,
        pointerY: py,
        moved: true,
        dropTarget,
      }
    }
  }

  const onCancel = (cancelEvent: PointerEvent) => {
    if (cancelEvent.pointerId !== pointerId) return
    cancelDrag()
  }

  const onUp = (upEvent: PointerEvent) => {
    if (upEvent.pointerId !== pointerId) return
    teardown()
    if (canvasApi !== api || props.inactive) {
      mindMapBodyDragPreview.value = null
      return
    }

    if (!moved) {
      mindMapBodyDragPreview.value = null
      const now = performance.now()
      if (lastMindMapNodeClick && lastMindMapNodeClick.nodeId === nodeId && now - lastMindMapNodeClick.at < 320) {
        lastMindMapNodeClick = null
        startMindMapEdit(startDoc, nodeId, undefined, true)
        return
      }
      lastMindMapNodeClick = { nodeId, at: now }
      activeMindMap.value = startDoc
      activeMindMapNodeId.value = nodeId
      legacyMindMapTarget.value = null
      api.updateScene({
        appState: {
          selectedElementIds: { [nodeId]: true },
          selectedGroupIds: {},
          editingGroupId: null,
        },
        captureUpdate: CaptureUpdateAction.NEVER,
      })
      void nextTick(() => mindMapOverlayRef.value?.focusProxy())
      return
    }

    if (isRoot) {
      if (lastDx !== 0 || lastDy !== 0) {
        const liveState = api.getAppState()
        const finalDoc = moveMindMapOrigin(startDoc, lastDx, lastDy)
        const fontFamily = fontPreference?.font.value ?? liveState.currentItemFontFamily ?? 2
        const { elements: finalElements } = projectMindMapToScene(startSceneElements, finalDoc, fontFamily)
        // Reset Excalidraw snapshot to pre-drag baseline (NEVER) silently, then commit final
        // position (IMMEDIATELY) so Cmd/Ctrl+Z reverts the entire drag in one single step.
        isInternalMindMapDrag = true
        try {
          api.updateScene({
            elements: startSceneElements,
            captureUpdate: CaptureUpdateAction.NEVER,
          })
        } finally {
          isInternalMindMapDrag = false
        }
        activeMindMap.value = finalDoc
        activeMindMapNodeId.value = nodeId
        api.updateScene({
          elements: finalElements,
          appState: {
            selectedElementIds: { [nodeId]: true },
            selectedGroupIds: {},
            editingGroupId: null,
          },
          captureUpdate: CaptureUpdateAction.IMMEDIATELY,
        })
        void nextTick(() => mindMapOverlayRef.value?.focusProxy())
      }
      return
    }

    const finished = mindMapBodyDragPreview.value
    mindMapBodyDragPreview.value = null
    if (finished?.dropTarget) {
      handleMindMapReparent(nodeId, finished.dropTarget.nodeId, finished.dropTarget.position)
    } else {
      activeMindMap.value = startDoc
      activeMindMapNodeId.value = nodeId
      api.updateScene({
        appState: {
          selectedElementIds: { [nodeId]: true },
          selectedGroupIds: {},
          editingGroupId: null,
        },
        captureUpdate: CaptureUpdateAction.NEVER,
      })
      void nextTick(() => mindMapOverlayRef.value?.focusProxy())
    }
  }

  cleanupMindMapBodyDrag = teardown
  window.addEventListener('pointermove', onMove)
  window.addEventListener('pointerup', onUp)
  window.addEventListener('pointercancel', onCancel)
  window.addEventListener('keydown', onKeyDown, true)
  return true
}

function onCanvasPointerDown(event: PointerEvent) {
  additiveSelectionPointer = null
  if (event.button !== 0 || !(event.target instanceof HTMLCanvasElement) ||
      !event.target.matches('.excalidraw__canvas.interactive')) return

  const wasEditingMindMap = Boolean(editingMindMapNodeId.value)
  // Touch and pen presses may leave focus in the previous field.
  if (canvasShortcutTarget(event.target) && !host.value?.contains(document.activeElement)) {
    event.target.closest<HTMLElement>('.excalidraw')?.focus({ preventScroll: true })
  }
  if (!wasEditingMindMap && tryStartMindMapBodyPointer(event)) return
  if (event.pointerType !== 'mouse' || event.altKey || !(event.metaKey || event.ctrlKey)) return
  const state = canvasApi?.getAppState()
  if (state?.activeTool.type !== 'selection' || state.viewModeEnabled) return
  if (state.editingTextElement || state.editingLinearElement || state.croppingElementId) return

  additiveSelectionPointer = event.pointerId
  useAdditiveSelection(event)
}

function finishAdditiveSelection(event: PointerEvent) {
  if (event.pointerId !== additiveSelectionPointer) return
  additiveSelectionPointer = null
  if (event.type === 'pointerup' && event.button === 0) useAdditiveSelection(event)
}

function render() {
  if (!host.value) return
  if (!root) root = createRoot(host.value)
  if (mountedKey !== props.sceneKey) {
    disposeZoom?.()
    canvasApi = null
    canvasLibrary = []
    additiveSelectionPointer = null
    flushViewport()
    viewport = props.viewportScope ? drawingViewport(props.viewportScope) : undefined
    placing.value = undefined; flowOpen.value = false
    dismissLinks()
    htmlEditor.value = undefined
    focusedPage.value = undefined
    tableEditor.value = undefined
    resetMindMapState()
    resetFlowOverlayState()
    images.dispose()
    images = drawingImages(bytes => emit('footprint', bytes))
    images.pause(Boolean(props.inactive || !pageVisible.value))
    previousScene = undefined
    mountedKey = props.sceneKey
    ready = false
    lastContent = ''
    lastElements = ''
    lastSources = []
    lastFiles = {}
    textStyleEditor.value = undefined
  }
  const key = mountedKey
  root.render(
    createElement(Excalidraw, {
      key: props.sceneKey,
      initialData: initialData(),
      langCode: 'zh-CN',
      name: props.name,
      theme: effective.value,
      autoFocus: pageVisible.value && !props.inactive,
      excalidrawAPI: setCanvasApi,
      onChange: Object.assign((...args: Parameters<typeof changed>) => {
        if (key === mountedKey) changed(...args)
      }, { waoImages: images.attach }),
      validateEmbeddable: (link: string) => Boolean(htmlAddress(link)),
      renderEmbeddable: renderHtmlEmbed,
      onLinkOpen: (element, event) => {
        if (element.type === 'embeddable' && isLocalHtml(element.link ?? '')) {
          event.preventDefault()
          openHtml(element)
        }
      },
      onPointerUp: showClickedLink,
      onScrollChange: (scrollX: number, scrollY: number, zoom: { value: number }) => {
        linkPreview.value = undefined
        mindMapViewport.value = { scrollX, scrollY, zoom: zoom.value }
      },
      renderTopRightUI: renderSelectionTools,
      onLibraryChange: (items: LibraryItems) => {
        if (canvasApi && mountedKey === key) libraryChanged(items)
      },
      libraryReturnUrl: new URL('/drawings', location.origin).href,
    }),
  )
}

watch(() => [props.sceneKey, props.name, effective.value], render)
watch(() => props.snapMode, applySnapMode)
if (fontPreference) watch(fontPreference.font, (family) => {
  if (family) canvasApi?.updateScene({ appState: { currentItemFontFamily: family }, captureUpdate: CaptureUpdateAction.NEVER })
})
watch(() => props.libraryItems, () => syncCanvasLibrary())
watch(() => Boolean(props.inactive || !pageVisible.value), paused => images.pause(paused))
watch(() => props.inactive, (inactive) => {
  if (inactive && focusedPage.value) returnToCanvas()
  if (inactive) { htmlEditor.value = undefined; placing.value = undefined; flowOpen.value = false; textStyleEditor.value = undefined; dismissLinks() }
  else {
    applySnapMode(props.snapMode)
    syncCanvasLibrary()
  }
})
watch(pageVisible, (visible) => { if (visible) syncCanvasLibrary(true) })
watch(pageVisible, (visible) => { if (!visible) { placing.value = undefined; flowOpen.value = false; textStyleEditor.value = undefined; dismissLinks() } })
// An empty editor still contains a trailing <br>. The rich editor also emits
// select for edits such as undo that don't fire a native input event.
function syncEmptyCaret({ target }: Event) {
  if (target instanceof HTMLElement && target.matches('.excalidraw-wysiwyg')) {
    target.toggleAttribute('data-wao-empty', !target.textContent)
  }
}

function canvasShortcutTarget(target: EventTarget | null): target is HTMLElement {
  if (!(target instanceof HTMLElement) || props.inactive || !pageVisible.value ||
      target.closest('[inert]')) return false
  if (target.matches('.mm-ime-proxy')) return true
  if (!target.closest('.excalidraw')) return false
  return target.matches('.excalidraw-wysiwyg') ||
    !target.closest('input, textarea, select, iframe, [contenteditable], [role="textbox"], .excalidraw [role="dialog"]')
}

// AppKit normally handles Cmd+A/Z before the focused WebView gets keydown.
let ownsShortcuts = false
function setCanvasFocus(focused: boolean) {
  if (ownsShortcuts === focused) return
  ownsShortcuts = focused
  window.waoDrawingFocus?.(focused)
}
function onCanvasFocus(event: FocusEvent) {
  syncEmptyCaret(event)
  setCanvasFocus(canvasShortcutTarget(event.target))
}
watch([pageVisible, () => props.inactive], () => {
  const active = document.activeElement
  setCanvasFocus(!!host.value?.contains(active) && canvasShortcutTarget(active))
})

function handleMindMapFocusKeyDown(event: KeyboardEvent): boolean {
  if (editingMindMapNodeId.value) return false
  const api = editableCanvas()
  if (!api || !activeMindMap.value || !activeMindMapNodeId.value) return false
  const state = api.getAppState()
  if (state.activeTool?.type !== 'selection') return false

  // Space short press (<200ms without drag) enters edit; hold/drag stays Excalidraw canvas pan
  if (event.key === ' ' && !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey) {
    if (!event.repeat) {
      beginSpacePress(mindMapSpacePress, performance.now())
      if (event.target instanceof HTMLElement && event.target.matches('.mm-ime-proxy')) {
        const excalidrawEl = host.value?.querySelector<HTMLElement>('.excalidraw')
        excalidrawEl?.focus({ preventScroll: true })
        excalidrawEl?.dispatchEvent(
          new KeyboardEvent('keydown', { key: ' ', code: 'Space', bubbles: true, cancelable: true }),
        )
      }
    }
    return true
  }

  const decision = resolveMindMapKeyDown(
    'focus',
    {
      key: event.key,
      keyCode: event.keyCode,
      ctrlKey: event.ctrlKey,
      metaKey: event.metaKey,
      shiftKey: event.shiftKey,
      altKey: event.altKey,
      repeat: event.repeat,
      isComposing: event.isComposing,
      now: performance.now(),
    },
    mindMapImeGuard,
  )

  if (decision.action === 'passthrough') return false

  event.preventDefault()
  event.stopPropagation()

  switch (decision.action) {
    case 'exit-focus': {
      activeMindMapNodeId.value = null
      editingMindMapNodeId.value = null
      api.updateScene({
        appState: { selectedElementIds: {}, selectedGroupIds: {}, editingGroupId: null },
        captureUpdate: CaptureUpdateAction.NEVER,
      })
      host.value?.querySelector<HTMLElement>('.excalidraw')?.focus({ preventScroll: true })
      return true
    }
    case 'add-child':
      handleMindMapAddChild(activeMindMapNodeId.value)
      return true
    case 'add-sibling-after':
      handleMindMapAddSibling(activeMindMapNodeId.value, false)
      return true
    case 'add-sibling-before':
      handleMindMapAddSibling(activeMindMapNodeId.value, true)
      return true
    case 'add-parent':
      handleMindMapAddParent(activeMindMapNodeId.value)
      return true
    case 'enter-edit':
      startMindMapEdit(
        activeMindMap.value,
        activeMindMapNodeId.value,
        decision.initialChar !== undefined ? decision.initialChar : undefined,
        decision.initialChar === undefined,
      )
      return true
    case 'delete-subtree':
      handleMindMapDelete(false)
      return true
    case 'delete-lift-children':
      handleMindMapDelete(true)
      return true
    case 'toggle-collapse':
      handleMindMapToggleCollapse(activeMindMapNodeId.value)
      return true
    case 'toggle-collapse-all':
      handleMindMapToggleCollapseAll()
      return true
    case 'reorder': {
      const live = getLiveMindMapDoc(api)
      if (!live) return true
      const reordered = reorderSibling(live.doc, live.nodeId, decision.delta)
      if (reordered) commitMindMapDoc(api, reordered, live.nodeId)
      return true
    }
    case 'navigate': {
      const live = getLiveMindMapDoc(api)
      if (!live) return true
      const nextId = navigateNode(live.doc, live.nodeId, decision.direction)
      if (nextId) {
        activeMindMapNodeId.value = nextId
        api.updateScene({
          appState: { selectedElementIds: { [nextId]: true }, selectedGroupIds: {}, editingGroupId: null },
          captureUpdate: CaptureUpdateAction.NEVER,
        })
        scrollMindMapNodeIntoView(api, api.getSceneElements(), nextId)
      }
      return true
    }
  }
  return false
}

function handleMindMapSpaceKeyUp(event: KeyboardEvent) {
  if (event.key === ' ') {
    spaceKeyHeld = false
  }
  if (event.key !== ' ' || !mindMapSpacePress.active) return
  const shouldEdit = finishSpacePress(mindMapSpacePress, performance.now())
  if (shouldEdit && activeMindMap.value && activeMindMapNodeId.value && !editingMindMapNodeId.value) {
    event.preventDefault()
    event.stopPropagation()
    startMindMapEdit(activeMindMap.value, activeMindMapNodeId.value, undefined, true)
  }
}

function handleWindowSpaceKeyDown(event: KeyboardEvent) {
  if (event.key !== ' ' || event.ctrlKey || event.metaKey || event.altKey) return
  const target = event.target
  if (
    target instanceof Element &&
    target.closest('input, textarea:not(.mm-ime-proxy), select, [contenteditable], .excalidraw-wysiwyg')
  ) {
    return
  }
  spaceKeyHeld = true
}

function resetSpaceKeyHeld() {
  spaceKeyHeld = false
}

function onProxyKeyDown(event: KeyboardEvent) {
  if (handleMindMapFocusKeyDown(event)) return
  // Forward Undo/Redo & Select All from hidden IME proxy to Excalidraw
  if ((event.ctrlKey || event.metaKey) && !event.altKey) {
    const key = event.key.toLowerCase()
    if (key === 'z' || (key === 'a' && !event.shiftKey)) {
      const excalidrawEl = host.value?.querySelector<HTMLElement>('.excalidraw')
      if (excalidrawEl) {
        event.preventDefault()
        event.stopPropagation()
        excalidrawEl.focus({ preventScroll: true })
        excalidrawEl.dispatchEvent(
          new KeyboardEvent('keydown', {
            key: event.key,
            code: event.code,
            ctrlKey: true,
            metaKey: true,
            shiftKey: event.shiftKey,
            bubbles: true,
            cancelable: true,
          }),
        )
      }
    }
  }
}

function canvasShortcut(event: KeyboardEvent) {
  if (!event.defaultPrevented && canvasShortcutTarget(event.target) && !event.target.matches('.excalidraw-wysiwyg')) {
    if (handleMindMapFocusKeyDown(event)) return
  }
  if (event.defaultPrevented || event.isComposing || event.altKey || event.ctrlKey === event.metaKey) return
  const key = event.key.toLowerCase()
  if (key !== 'z' && !(key === 'a' && !event.shiftKey)) return
  const target = event.target
  if (!canvasShortcutTarget(target)) return

  if (target.matches('.excalidraw-wysiwyg')) {
    if (key !== 'a') return
    // The inline editor exposes select() for its own ProseMirror document.
    event.preventDefault()
    event.stopPropagation()
    const editor = target as HTMLElement & { select(): void }
    editor.select()
    return
  }

  // Excalidraw checks only the platform modifier. Let its local key handler
  // own selection, undo and redo, including the current scene's history.
  Object.defineProperty(event, event.ctrlKey ? 'metaKey' : 'ctrlKey', { value: true, configurable: true })
}

function preventBrowserSave(event: KeyboardEvent) {
  if (!pageVisible.value || host.value?.closest('[inert]')) return
  if (event.target instanceof Element && host.value && !(host.value.closest('.drawings-page') ?? host.value).contains(event.target)) return
  if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && !event.isComposing && event.key.toLowerCase() === 'k' &&
      event.target instanceof Element && event.target.closest('.excalidraw-wysiwyg') && host.value?.contains(event.target)) {
    event.preventDefault()
    event.stopImmediatePropagation()
    openTextLink()
    return
  }
  if (event.key === 'Escape') linkPreview.value = undefined
  if (
    (event.ctrlKey || event.metaKey) &&
    event.shiftKey &&
    !event.altKey &&
    !event.isComposing &&
    event.keyCode !== 229 &&
    event.key.toLowerCase() === 'c'
  ) {
    const target = event.target
    const inTextInput =
      target instanceof Element &&
      Boolean(target.closest('input, textarea:not(.mm-ime-proxy), select, [contenteditable], .excalidraw-wysiwyg'))
    const state = canvasApi?.getAppState()
    if (
      !props.inactive &&
      !inTextInput &&
      canvasApi &&
      ready &&
      state &&
      !state.editingTextElement &&
      !editingMindMapNodeId.value &&
      selectedElements(state.selectedElementIds).length > 0
    ) {
      event.preventDefault()
      event.stopImmediatePropagation()
      void copySelectionAsPng()
      return
    }
  }
  if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === 's') {
    event.preventDefault()
    event.stopImmediatePropagation()
    flushDrag()
    emit('save')
  }
}
onMounted(() => {
  window.addEventListener('wao-flush-drawing', flushViewport)
  window.addEventListener('pagehide', flushViewport)
  window.addEventListener('keydown', preventBrowserSave, true)
  window.addEventListener('keydown', handleWindowSpaceKeyDown, true)
  window.addEventListener('keyup', handleMindMapSpaceKeyUp, true)
  window.addEventListener('blur', resetSpaceKeyHeld)
  render()
})
onBeforeUnmount(() => {
  cleanupMindMapBodyDrag?.()
  setCanvasFocus(false)
  images.dispose()
  disposeZoom?.()
  flushViewport()
  viewport = undefined
  window.removeEventListener('wao-flush-drawing', flushViewport)
  window.removeEventListener('pagehide', flushViewport)
  window.removeEventListener('keydown', preventBrowserSave, true)
  window.removeEventListener('keydown', handleWindowSpaceKeyDown, true)
  window.removeEventListener('keyup', handleMindMapSpaceKeyUp, true)
  window.removeEventListener('blur', resetSpaceKeyHeld)
  root?.unmount()
  root = null
  canvasApi = null
})
</script>

<template>
  <div
    class="drawing-canvas"
    :class="{ 'page-focus': focusedPage }"
    :style="focusedPage ? { '--page-scale': pageScale / 100 } : undefined"
    @keydown.esc.capture="focusedPage && returnToCanvas()"
    :data-wao-font-preference="fontPreference ? '' : undefined"
    @wao-default-font="setDefaultFont"
    @pointerdown.capture="onCanvasPointerDown"
    @pointermove.passive="onCanvasPointerMove"
    @pointerleave="onCanvasPointerLeave"
    @pointerup.capture="finishAdditiveSelection"
    @pointercancel.capture="finishAdditiveSelection"
  >
    <div v-if="focusedPage" class="page-tools" role="group" aria-label="页面查看">
      <button type="button" @click="returnToCanvas"><i class="ri-arrow-left-line" aria-hidden="true" />返回画板</button>
      <strong :title="focusedPage.title">{{ focusedPage.title }}</strong>
      <button type="button" aria-label="缩小页面" :disabled="pageScale <= 50" @click="pageScale -= 10"><i class="ri-subtract-line" /></button>
      <button type="button" aria-label="重置页面比例" @click="pageScale = 100">{{ pageScale }}%</button>
      <button type="button" aria-label="放大页面" :disabled="pageScale >= 200" @click="pageScale += 10"><i class="ri-add-line" /></button>
    </div>
    <DrawingTableDialog v-if="tableEditor && pageVisible && !inactive" v-model="tableEditor.data"
      :editing="!!tableEditor.group" :start="tableEditor.start" :error="tableEditor.error"
      @close="tableEditor = undefined" @apply="applyTable" />
    <DrawingHtmlDialog v-if="htmlEditor" :initial="htmlEditor.initial" :file="htmlEditor.file"
      @close="htmlEditor = undefined" @apply="applyHtml" />
    <div ref="host" class="drawing-host" @keydown.capture="canvasShortcut"
      @focusin.capture="onCanvasFocus"
      @focusout.capture="setCanvasFocus(false)" @input.capture="syncEmptyCaret" @select.capture="syncEmptyCaret"
      @dblclick.capture="doubleClickCell" @drop.capture="dropHtml" @wao-edit-text-link="openTextLink()"
      @paste.capture="onHostPaste"
      @copy.capture="activeMindMap && activeMindMapNodeId && !editingMindMapNodeId && handleProxyCopy($event)"
      @pointerdown.capture="linkPreview = undefined" />
    <FlowOverlay
      v-if="showFlowOverlay"
      :elements="flowOverlayElements"
      :viewport="mindMapViewport"
      :selected-flow-element="selectedFlowElement"
      :show-preset-bar="showFlowPresetBar"
      :active-preset-id="activeSemanticPresetId"
      @grow="handleFlowGrow($event)"
      @grow-at="(dir, center) => handleFlowGrow(dir, center)"
      @connect="handleFlowConnect"
      @apply-preset="handleApplySemanticPreset"
    />
    <MindMapOverlay
      v-if="showMindMapOverlay"
      ref="mindMapOverlayRef"
      :doc="overlayMindMapDoc"
      :viewport="mindMapViewport"
      :selected-node-id="activeMindMapNodeId"
      :hovered-node-id="hoveredMindMapNodeId"
      :editing-node-id="editingMindMapNodeId"
      :editing-initial-text="editingMindMapText"
      :editing-replace-all="editingMindMapReplaceAll"
      :outline-open="mindMapOutlineOpen"
      :legacy-detected="Boolean(legacyMindMapTarget)"
      :ime-guard="mindMapImeGuard"
      :external-drag-preview="mindMapBodyDragPreview"
      @add-child="handleMindMapAddChild"
      @add-sibling="handleMindMapAddSibling"
      @toggle-collapse="handleMindMapToggleCollapse"
      @toggle-structure="handleMindMapStructure"
      @toggle-color="handleMindMapColor"
      @center-map="handleMindMapCenter"
      @toggle-outline="mindMapOutlineOpen = !mindMapOutlineOpen"
      @upgrade-legacy="upgradeCurrentLegacyMindMap"
      @reparent="handleMindMapReparent"
      @commit-edit="handleMindMapCommitEdit"
      @direct-ime-edit="handleMindMapDirectImeEdit"
      @editor-keydown="onProxyKeyDown"
      @proxy-paste="handleProxyPaste"
      @proxy-copy="handleProxyCopy"
    />
    <MindMapOutlineDrawer
      v-if="mindMapOutlineOpen && activeMindMap && !inactive && pageVisible && !focusedPage"
      :doc="activeMindMap"
      :selected-node-id="activeMindMapNodeId"
      @close="mindMapOutlineOpen = false"
      @select="handleOutlineSelect"
      @rename="handleOutlineRename"
      @toggle-collapse="handleMindMapToggleCollapse"
      @paste-markdown="handleMindMapPasteMarkdown"
      @copy-markdown="handleMindMapCopyMarkdown"
    />
    <div v-if="linkPreview" class="drawing-link-popover" :style="{ left: linkPreview.left + 'px', top: linkPreview.top + 'px' }">
      <a :href="linkPreview.href" :title="linkPreview.href" target="_blank" rel="noopener noreferrer">打开链接 ↗</a>
      <button type="button" @click="openTextLink(linkPreview)">编辑链接</button>
    </div>
    <DrawingTextLinkDialog v-if="linkEditor" :style-value="linkEditor.style" :start="linkEditor.start" :end="linkEditor.end"
      @close="dismissLinks" @apply="saveTextLink" />
    <div v-if="flowOpen" class="map-placement" @pointerdown.self="flowOpen = false" @keydown.esc.stop.prevent="flowOpen = false">
      <section ref="flowMenu" class="flow-menu" role="dialog" aria-label="流程图节点" tabindex="-1" @keydown.stop @keydown.esc="flowOpen = false">
        <header><strong>流程图</strong><button type="button" aria-label="关闭流程图" @click="flowOpen = false"><i class="ri-close-line" /></button></header>
        <div v-if="flowSourceId" class="flow-direction">
          <button type="button" :aria-pressed="direction === 'free'" @click="direction = 'free'">自由放置</button>
          <button type="button" :aria-pressed="direction === 'right'" @click="direction = 'right'">向右连接</button>
          <button type="button" :aria-pressed="direction === 'down'" @click="direction = 'down'">向下连接</button>
        </div>
        <div class="flow-options">
          <button v-for="preset in flowPresets" :key="preset.kind" type="button" @click="chooseFlow(preset)">
            <span aria-hidden="true" :class="['flow-shape', preset.kind]" :style="{ backgroundColor: preset.fill, borderColor: preset.stroke }" />
            {{ preset.title }}
          </button>
        </div>
        <span class="flow-tip">双击节点改字，拖动时文字随框移动</span>
      </section>
    </div>
    <div v-if="placing" class="map-placement" @keydown.esc.stop.prevent="placing = undefined">
      <button ref="placement" type="button" class="map-placement-area" :aria-label="`放置${typeof placing === 'string' ? placing : placing.title}，按回车放在画布中央`" @click="placeObject"></button>
      <div class="map-placement-hint"><span>点击画布放置{{ typeof placing === 'string' ? placing : placing.title }}</span><button type="button" @click="placing = undefined">取消</button></div>
    </div>
    <DrawingTextStyleDialog v-if="textStyleEditor" :value="textStyleEditor.value" :stroke-color="textStyleEditor.element.strokeColor"
      @close="textStyleEditor = undefined" @apply="applyTextStyle" />
  </div>
</template>

<style scoped>
.drawing-host :deep(.excalidraw-wysiwyg[data-wao-empty]:focus) { caret-color: transparent; }
.drawing-host :deep(.excalidraw-wysiwyg[data-wao-empty]:focus::before) {
  content: '';
  display: inline-block;
  width: 2px;
  height: 1lh;
  vertical-align: top;
  background: currentColor;
  pointer-events: none;
}
.drawing-host :deep(.excalidraw:has(.wao-html-active) .selected-shape-actions),
.drawing-host :deep(.excalidraw-hyperlinkContainer:has(a[href^="https://wao-html.invalid/page"])) { display: none; }
.drawing-host :deep(.wao-html-hint) { display: grid; width: 100%; height: 100%; place-items: center; text-align: center; background: var(--wao-bg-input); color: var(--wao-text-3); overflow-wrap: anywhere; }
.drawing-host :deep(iframe.excalidraw__embeddable) { background: var(--wao-bg-input); }
.drawing-canvas { position: relative; container: drawing-surface / inline-size; }
.drawing-link-popover { position: absolute; z-index: 5; display: flex; align-items: center; gap: var(--wao-space-1); padding: var(--wao-space-1); border: 1px solid var(--wao-line); border-radius: var(--wao-radius-control); background: var(--wao-bg-card); box-shadow: var(--wao-shadow-sm); }
.drawing-link-popover a, .drawing-link-popover button { padding: var(--wao-space-1); border: 0; background: transparent; color: var(--wao-primary-text); font: inherit; cursor: pointer; }
.flow-menu {
  position: absolute; top: 68px; right: var(--wao-space-2); width: min(300px, calc(100% - 32px));
  max-height: calc(100% - 84px); overflow: auto; box-sizing: border-box; outline: none;
  display: grid; gap: var(--wao-space-2); padding: var(--wao-space-2);
  border: 1px solid var(--wao-line); border-radius: var(--wao-radius-card);
  color: var(--wao-text); background: var(--wao-bg-card); box-shadow: var(--wao-shadow-sm);
}
.flow-menu header, .flow-direction { display: flex; align-items: center; justify-content: space-between; }
.flow-menu button { background: transparent; color: inherit; cursor: pointer; border: 0; font: inherit; padding: var(--wao-space-1); border-radius: var(--wao-radius-control); }
.flow-menu button:hover, .flow-menu button[aria-pressed="true"] { background: var(--wao-primary-soft); color: var(--wao-primary-text); }
.flow-options { display: grid; grid-template-columns: repeat(3, 1fr); gap: var(--wao-space-1); }
.flow-options button { display: grid; justify-items: center; align-items: center; grid-template-rows: 38px auto; gap: var(--wao-space-1); white-space: nowrap; }
.flow-shape { box-sizing: border-box; width: 48px; height: 24px; border: 1px solid; border-radius: var(--wao-radius-control); }
.flow-shape.terminal { border-radius: 50%; }
.flow-shape.label { height: 16px; border-radius: var(--wao-radius-pill); }
.flow-shape.decision { width: 24px; border-radius: var(--wao-radius-checkbox); transform: rotate(45deg); }
.flow-shape.database { width: 32px; height: 30px; position: relative; border-radius: var(--wao-radius-control); }
.flow-shape.database::before { content: ''; position: absolute; inset: -1px -1px auto; height: 9px; border: 1px solid; border-color: inherit; border-radius: 50%; }
.flow-tip { color: var(--wao-text-weak); font-size: var(--wao-font-caption); }
.map-placement { position: absolute; inset: 0; z-index: 5; }
.map-placement-area { position: absolute; inset: 0; width: 100%; height: 100%; border: 0; background: transparent; cursor: crosshair; }
.map-placement-hint { position: absolute; top: var(--wao-space-2); left: 50%; transform: translateX(-50%); display: flex; align-items: center; gap: var(--wao-space-2); padding: var(--wao-space-1) var(--wao-space-2); border: 1px solid var(--wao-line); border-radius: var(--wao-radius-control); background: var(--wao-bg-card); color: var(--wao-text); white-space: nowrap; }
.map-placement-hint button { padding: var(--wao-space-1); border: 0; background: transparent; color: var(--wao-primary-text); font: inherit; cursor: pointer; }

.drawing-host :deep(.wao-font-picker), .drawing-host :deep(.wao-font-default) {
  font: inherit;
  color: var(--wao-text);
  cursor: pointer;
}
.drawing-host :deep(.wao-font-picker) {
  display: flex;
  align-items: center;
  justify-content: space-between;
  width: 100%;
  padding: var(--wao-space-1);
  background: var(--wao-bg-input);
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-control);
}
.drawing-host :deep(.wao-font-default) {
  background: transparent;
  border: 0;
  padding: var(--wao-space-1) 0;
  color: var(--wao-primary);
  text-align: start;
}

.drawing-canvas, .drawing-host {
  width: 100%;
  height: 100%;
  min-width: 0;
  min-height: 0;
}
.drawing-host :deep(.excalidraw-container:has(.excalidraw__embeddable-container)) { overflow: clip; }
.page-focus .drawing-host :deep(.layer-ui__wrapper) { visibility: hidden; }
.page-focus .drawing-host :deep(.excalidraw__embeddable__outer:has(.wao-html-active)) { overflow: hidden; }
.page-tools i { pointer-events: none; }
/* Keep the same sandbox mounted so form values, page navigation and scroll survive. */
.page-tools {
  position: absolute; inset: 0 0 auto; height: 44px; z-index: 22; display: flex; align-items: center;
  gap: var(--wao-space-1); padding-inline: var(--wao-space-2); background: var(--wao-bg-card);
  border-bottom: 1px solid var(--wao-line);
}
.page-tools strong { flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--wao-text-2); }
.page-focus .drawing-host :deep(.excalidraw__embeddable-container:has(.wao-html-active)) {
  position: absolute; inset: 44px 0 0; z-index: 21; background: var(--wao-bg-card);
  transform: none !important; opacity: 1 !important;
}
.page-focus .drawing-host :deep(.excalidraw__embeddable-container__inner:has(.wao-html-active)) {
  width: 100% !important; height: 100% !important; transform: none !important;
}
.page-focus .drawing-host :deep(.wao-html-active) {
  transform-origin: top left; transform: scale(var(--page-scale));
  width: calc(100% / var(--page-scale)); height: calc(100% / var(--page-scale)); border-radius: 0;
}
.drawing-host :deep(.layer-ui__wrapper__top-right:has(.wao-drawing-selection-tools)) {
  display: flex; width: max-content; align-items: center; gap: 0; padding: 3px; box-sizing: border-box;
  background: var(--wao-bg-card); border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-card); box-shadow: var(--wao-shadow-sm);
}
.drawing-host :deep(.wao-drawing-selection-tools) { display: flex; align-items: center; gap: 2px; flex-wrap: nowrap; }
.drawing-host :deep(.wao-drawing-tools-sep) { width: 1px; height: 16px; margin: 0 2px; background: var(--wao-divider); flex-shrink: 0; }
.drawing-host :deep(.wao-drawing-text-format:disabled) { opacity: 0.38; cursor: not-allowed; pointer-events: auto; }
.drawing-host :deep(.wao-drawing-text-format:disabled:hover) { background: transparent; color: var(--wao-text-2); }
.page-tools button, .drawing-host :deep(.wao-drawing-text-format),
.drawing-host :deep(.wao-drawing-selection-tools + .sidebar-trigger__label-element .default-sidebar-trigger) {
  display: inline-flex; align-items: center; justify-content: center; gap: 4px; height: 36px; min-width: 36px;
  padding: 0 var(--wao-space-1); border: 0; border-radius: var(--wao-radius-control);
  background: transparent; color: var(--wao-text-2); font: inherit; font-size: var(--wao-font-help); white-space: nowrap; cursor: pointer;
}
.drawing-host :deep(.wao-drawing-selection-tools + .sidebar-trigger__label-element) { display: inline-flex; align-items: center; height: 36px; }
.drawing-host :deep(.wao-page-actions .wao-drawing-text-format:first-child) { color: var(--wao-primary-text); background: var(--wao-primary-soft); }
.drawing-host :deep(.wao-drawing-text-format i), .page-tools i { font-size: var(--wao-font-reading); }
.page-tools button:first-child { color: var(--wao-primary-text); }
.page-tools button:disabled { opacity: .45; cursor: default; }
.page-tools button:hover, .drawing-host :deep(.wao-drawing-text-format:hover),
.drawing-host :deep(.wao-drawing-selection-tools + label .default-sidebar-trigger:is(:hover, .selected)),
.drawing-host :deep(.wao-drawing-selection-tools + label:has(input:checked) .default-sidebar-trigger) {
  background: var(--wao-primary-soft); color: var(--wao-primary-text);
}
.drawing-host :deep(.wao-drawing-text-format:focus-visible) { outline: 2px solid var(--wao-primary); }
@media (pointer: fine) {
  .drawing-host :deep(.wao-drawing-text-format),
  .drawing-host :deep(.wao-drawing-selection-tools + .sidebar-trigger__label-element),
  .drawing-host :deep(.wao-drawing-selection-tools + .sidebar-trigger__label-element .default-sidebar-trigger) {
    min-width: 30px;
    height: 30px;
    padding-inline: 4px;
  }
}
@container drawing-surface (max-width: 1350px) {
  .drawing-host :deep(.wao-drawing-text-format span), .drawing-host :deep(.wao-drawing-selection-tools + label .sidebar-trigger__label) { display: none; }
}
@container drawing-surface (min-width: 1100px) and (max-width: 1350px) {
  .drawing-host :deep(.wao-page-actions .wao-drawing-text-format:first-child span) { display: inline; }
}
@container drawing-surface (max-width: 1200px) {
  .drawing-host :deep(.App-menu_top:has(.shapes-section) .layer-ui__wrapper__top-right:has(.wao-drawing-align-tools)) {
    position: absolute; top: 52px; right: 0; max-width: calc(100cqi - 16px); overflow-x: auto; scrollbar-width: none;
  }
  .drawing-host :deep(.App-menu_top:has(.wao-drawing-align-tools) .App-toolbar .HintViewer) {
    translate: 0 44px;
  }
}
@container drawing-surface (max-width: 1020px) {
  .drawing-host :deep(.App-menu_top:has(.shapes-section) .layer-ui__wrapper__top-right:has(.wao-drawing-selection-tools)) {
    position: absolute; top: 52px; right: 0; max-width: calc(100cqi - 16px); overflow-x: auto; scrollbar-width: none;
  }
  .drawing-host :deep(.App-menu_top:has(.wao-drawing-selection-tools) .App-toolbar .HintViewer) {
    translate: 0 44px;
  }
  .flow-menu { top: 118px; max-height: calc(100% - 132px); z-index: 6; }
}
@container drawing-surface (max-width: 315px) {
  .flow-options { grid-template-columns: repeat(2, 1fr); }
  .flow-direction { flex-wrap: wrap; }
}
</style>
