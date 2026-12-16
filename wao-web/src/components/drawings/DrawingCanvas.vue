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
import { nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useTheme } from '@/composables/theme'
import { toast } from '@/composables/toast'
import { drawingFontPreference } from '@/composables/drawingFontPreference'
import { canExtendFlow, createFlowNode, extendFlow, flowPresets, type FlowDirection, type FlowPreset } from '@/utils/drawingFlow'
import { appendMindMapTopic, createMindMap, mindMapTarget } from '@/utils/drawingMindMap'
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
const { effective } = useTheme()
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
  if (pageVisible.value && !appState.isLoading) viewport?.track(appState)
  if (focusedPage.value && (appState.activeEmbeddable?.state !== 'active' ||
      appState.activeEmbeddable.element.id !== focusedPage.value.id)) focusedPage.value = undefined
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

type CenterAction = 'alignHorizontallyCentered' | 'alignVerticallyCentered'

function canAlign(elements: readonly OrderedExcalidrawElement[]) {
  if (elements.length < 2 || elements.some(element => element.locked || element.type === 'frame' || element.type === 'magicframe')) return false
  const groups = new Set(elements.map(({ id, groupIds }) => groupIds[groupIds.length - 1] ?? id))
  return groups.size > 1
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
}

function insertNodes(api: ExcalidrawImperativeAPI, elements: readonly OrderedExcalidrawElement[], selectedId: string) {
  api.setActiveTool({ type: 'selection' })
  api.updateScene({ elements,
    appState: { selectedElementIds: { [selectedId]: true }, selectedGroupIds: {}, editingGroupId: null },
    captureUpdate: CaptureUpdateAction.IMMEDIATELY })
  host.value?.querySelector<HTMLElement>('.excalidraw')?.focus({ preventScroll: true })
}

function addMindMapTopic() {
  const api = editableCanvas()
  if (!api) return
  const state = api.getAppState()
  const selected = selectedElements(state.selectedElementIds)
  const elements = api.getSceneElementsIncludingDeleted()
  const target = selected.length === 1 && mindMapTarget(elements, selected[0]!)
  if (!target) return
  const next = appendMindMapTopic(elements, target, state.currentItemFontFamily)
  api.updateScene({ elements: next.elements, appState: { selectedElementIds: { [next.selectedId]: true } },
    captureUpdate: CaptureUpdateAction.IMMEDIATELY })
  const child = next.elements.find(e => e.id === next.selectedId)!
  const left = -state.scrollX, top = -state.scrollY
  if (child.x < left || child.y < top || child.x + child.width > left + state.width / state.zoom.value ||
      child.y + child.height > top + state.height / state.zoom.value) api.scrollToContent(child)
  host.value?.querySelector<HTMLElement>('.excalidraw')?.focus({ preventScroll: true })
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

function renderSelectionTools(mobile: boolean, state: UIAppState, execute?: (name: CenterAction | 'bindText' | 'wrapTextInContainer') => void) {
  if (state.viewModeEnabled || state.editingTextElement) return null
  const button = (label: string, icon: string, title: string, onClick: () => void, compact = false) =>
    createElement('button', { type: 'button', className: 'wao-drawing-text-format', 'aria-label': label, title, onClick },
      createElement('i', { className: icon, 'aria-hidden': 'true' }), compact ? null : createElement('span', null, label))
  const selection = selectedElements(state.selectedElementIds)
  const group = tableGroup(selection.find(el => tableGroup(el)))
  if (group && selection.every(el => el.groupIds.includes(group))) {
    return createElement('div', { className: 'wao-drawing-selection-tools' },
      button('编辑表格', 'ri-table-2', '修改表格内容、行列和配色', () => editTable(group), mobile))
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
      button(missing ? '导入 HTML' : '编辑 HTML', 'ri-code-box-line', '更换页面或修改页内定位', () => openHtml(embed), mobile))
  }
  const target = canvasApi && selection.length === 1 && mindMapTarget(canvasApi.getSceneElementsIncludingDeleted(), selection[0]!)
  if (target) return createElement('div', { className: 'wao-drawing-selection-tools' },
    button('添加子主题', 'ri-node-tree', '为当前主题添加分支', addMindMapTopic, mobile),
    selectedText(selection) && button('文字高亮', 'ri-mark-pen-line', '文字高亮', openTextStyle, true),
    selectedText(selection) && button('文字链接', 'ri-link', '编辑文字链接', () => openTextLink(), true))
  const flow = button('流程图', 'ri-flow-chart', '插入流程节点或连接下一步', openFlow, mobile)
  const text = selectedText(selection)
  if (text) return createElement('div', { className: 'wao-drawing-selection-tools' },
    !text.containerId && execute
      ? button('文字加框', 'ri-shape-line', '在文字外创建绑定方框', () => execute('wrapTextInContainer'), mobile)
      : flow,
    button('文字高亮', 'ri-mark-pen-line', '文字高亮', openTextStyle, mobile),
    button('文字链接', 'ri-link', '编辑文字链接', () => openTextLink(), true))
  if (!execute || !canAlign(selection)) return createElement('div', { className: 'wao-drawing-selection-tools' },
    button('截图', 'ri-scissors-cut-line', '截图并插入画板', () => void insertScreenshot(), mobile),
    button('表格', 'ri-table-2', '在画布上放置可编辑表格', () => beginPlacement('表格'), mobile),
    flow, button('思维导图', 'ri-node-tree', '在画布上放置思维导图', () => beginPlacement('思维导图'), mobile),
    button('嵌入 HTML', 'ri-code-box-line', '嵌入本机 HTML 或网页', () => openHtml(), mobile))
  const bindable = selection.length === 2 && selection.some(e => e.type === 'text' && !e.containerId) &&
    selection.some(e => ['rectangle', 'diamond', 'ellipse'].includes(e.type) && !e.boundElements?.some(b => b.type === 'text'))
  const align = (action: CenterAction) => {
    const api = editableCanvas()
    if (api && canAlign(selectedElements(api.getAppState().selectedElementIds))) execute(action)
  }
  return createElement('div', { role: 'group', 'aria-label': '选区对齐', className: 'wao-drawing-selection-tools' },
    bindable && button('绑定文字', 'ri-link', '将文字绑定到图形中央', () => execute('bindText'), mobile),
    button('列居中', 'ri-align-center', '列居中（对齐到同一竖线）', () => align('alignHorizontallyCentered'), bindable || mobile),
    button('行居中', 'ri-align-vertically', '行居中（对齐到同一横线）', () => align('alignVerticallyCentered'), bindable || mobile))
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

function onCanvasPointerDown(event: PointerEvent) {
  additiveSelectionPointer = null
  if (event.button !== 0 || !(event.target instanceof HTMLCanvasElement) ||
      !event.target.matches('.excalidraw__canvas.interactive')) return

  // Touch and pen presses may leave focus in the previous field.
  if (canvasShortcutTarget(event.target) && !host.value?.contains(document.activeElement)) {
    event.target.closest<HTMLElement>('.excalidraw')?.focus({ preventScroll: true })
  }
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
      onScrollChange: () => { linkPreview.value = undefined },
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
      target.closest('[inert]') || !target.closest('.excalidraw')) return false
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

function canvasShortcut(event: KeyboardEvent) {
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
  render()
})
onBeforeUnmount(() => {
  setCanvasFocus(false)
  images.dispose()
  disposeZoom?.()
  flushViewport()
  viewport = undefined
  window.removeEventListener('wao-flush-drawing', flushViewport)
  window.removeEventListener('pagehide', flushViewport)
  window.removeEventListener('keydown', preventBrowserSave, true)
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
      @pointerdown.capture="linkPreview = undefined" />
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
.drawing-host :deep(.wao-drawing-selection-tools) { display: flex; align-items: center; gap: 2px; }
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
@container drawing-surface (max-width: 1020px) {
  .drawing-host :deep(.App-menu_top:has(.shapes-section) .layer-ui__wrapper__top-right:has(.wao-drawing-selection-tools)) {
    position: absolute; top: 52px; right: 0;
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
