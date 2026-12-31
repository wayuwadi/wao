<script setup lang="ts">
import { inkWheelDelta, adjustInk, inkSummary, bindings, defaults, fitRatio, blankBoard, tools, preference, remember, DEFAULT_SNAP_PREFERENCE, type Command } from '@/utils/screenshot/studio'
import { privacyAreas, privacyMarks, type PrivacyArea } from '@/utils/screenshot/privacy'
import CaptureHistory from './CaptureHistory.vue'
import CaptureCompare from './CaptureCompare.vue'
import WaoPopover from '@/components/ui/WaoPopover.vue'
import RegionCapture from './RegionCapture.vue'
import CaptureIcon from './CaptureIcon.vue'
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import {
  clampRect,
  hitsAnnotation, itemCenter, itemBounds, scaleAnnotation,
  translateItem,
  formatPixelColor,
  hitTestHandle,
  moveRect,
  normalizeRect,
  placeMagnifier,
  placeSizeBadge,
  placeToast,
  placeToolbar,
  pointInRect,
  resizeCursor,
  resizeRectByHandle,
  HoverStabilizer,
  buildSelectionHierarchy,
  pickCoarseViewTarget,
  rectIntersectionArea,
  rectIoU,
  type ResizeHandle,
} from '@/utils/screenshot/geometry'
import {
  drawMagnifierCanvas,
  readSourcePixel,
  exportCroppedPng,
  renderOverlayScene,
  MAGNIFIER_WIDTH,
  MAGNIFIER_HEIGHT,
  type OverlayThemeColors,
} from '@/utils/screenshot/renderer'
import type {
  AnnotationItem, Ink, Artwork,
  AnnotationTool,
  ColorFormatMode,
  DesktopOverlayBridge,
  OcrResult,
  Point,
  Rect,
  ScreenshotFinishAction,
  ScreenshotSessionInfo,
  SnapElementNode,
  SnapElementRect,
  SnapHierarchyNode,
  SnapTarget,
  TextAnnotation,
} from '@/utils/screenshot/types'

const props = withDefaults(
  defineProps<{
    mode?: 'desktop' | 'web'
    desktopBridge?: DesktopOverlayBridge
    editingPin?: boolean
    artwork?: Artwork
    webSession?: {
      width: number
      height: number
      imageSrc: string
      targetMode: 'free' | 'return' | 'reference' | 'note'
    }
  }>(),
  { mode: 'desktop' },
)

const emit = defineEmits<{
  finish: [
    payload: {
      artwork?: Artwork
      action: ScreenshotFinishAction
      brief?: string
      blob: Blob
      base64: string
      pixelWidth: number
      pixelHeight: number
      rect: Rect
    },
  ]
  cancel: []
}>()

const PALETTE = [
  '#E5484D',
  '#F76B15',
  '#F5D90A',
  '#30A46C',
  '#0090FF',
  '#4358D6',
  '#FFFFFF',
  '#1A1C23',
]



const TOOLS: Array<{ id: AnnotationTool; label: string }> = [
  { id: 'select', label: '选区/调整' },
  { id: 'rect', label: '矩形' },
  { id: 'ellipse', label: '椭圆' },
  { id: 'arrow', label: '箭头' },
  { id: 'brush', label: '画笔' },
  { id: 'marker', label: '荧光笔' },
  { id: 'text', label: '文字' },
  { id: 'step', label: '序号' },
  { id: 'mosaic', label: '马赛克' },
  { id: 'blur', label: '模糊' },
  { id: 'line', label: '直线' },
  { id: 'zoom', label: '局部放大' },
  { id: 'polyline', label: '折线' },
  { id: 'erase', label: '橡皮擦' },
  { id: 'cover', label: '实色遮挡' },
]

const MASK_TOOLS = new Set<AnnotationTool>(['mosaic', 'blur'])
const TOOL_COMMANDS: Partial<Record<AnnotationTool, Command>> = Object.fromEntries(
  (Object.entries(tools) as Array<[Command, AnnotationTool]>).map(([cmd, tool]) => [tool, cmd]),
)

const region = ref<InstanceType<typeof RegionCapture>>()
const regionMode = ref<'gif' | 'scroll' | null>(null)
let initialMode: ScreenshotSessionInfo['initialMode']
const moreOpen = ref(false)
const moreButton = ref<HTMLButtonElement>()
const barViewport = reactive({ width: window.innerWidth, height: window.innerHeight })
function resizeBar() {
  barViewport.width = window.innerWidth
  barViewport.height = window.innerHeight
  moreOpen.value = false
  hideFastTip()
}
const compact = computed(() => barViewport.width < 850)
const narrow = computed(() => barViewport.width < 550)
const showAdvLabels = computed(() => !compact.value && barViewport.width >= 960)
const foldedTools = computed(() => TOOLS.filter(({ id }) =>
  ['line', 'zoom', 'polyline', 'erase', 'cover'].includes(id) ||
  (compact.value && ['ellipse', 'marker', 'step', 'blur'].includes(id)) ||
  (narrow.value && ['arrow', 'mosaic'].includes(id))))
const visibleTools = computed(() => TOOLS.filter(tool => !foldedTools.value.includes(tool)))
const annotationTools = computed(() => visibleTools.value.filter(tool => !MASK_TOOLS.has(tool.id)))
const maskTools = computed(() => visibleTools.value.filter(tool => MASK_TOOLS.has(tool.id)))
const canRecord = computed(() => props.desktopBridge?.region && !props.editingPin && historyIndex.value < 0)

interface FastTipState {
  label: string
  key: string
  left: number
  top: number
  above: boolean
}
const fastTip = ref<FastTipState | null>(null)
let fastTipTimer: number | undefined
function hideFastTip() {
  if (fastTipTimer !== undefined) {
    window.clearTimeout(fastTipTimer)
    fastTipTimer = undefined
  }
  if (fastTip.value) fastTip.value = null
}
function toolShortcut(id: AnnotationTool): string {
  const cmd = TOOL_COMMANDS[id]
  return cmd ? keymap[cmd].toUpperCase() : ''
}
function showFastTip(event: Event, label: string, key = '') {
  hideFastTip()
  const el = event.currentTarget as HTMLElement | null
  if (!el || moreOpen.value || panel.value || regionMode.value) return
  fastTipTimer = window.setTimeout(() => {
    fastTipTimer = undefined
    if (!el.isConnected || moreOpen.value || panel.value || regionMode.value) return
    const r = el.getBoundingClientRect()
    const above = r.bottom + 42 > barViewport.height && r.top > 42
    const centerX = r.left + r.width / 2
    fastTip.value = {
      label,
      key,
      left: Math.max(72, Math.min(barViewport.width - 72, centerX)),
      top: above ? r.top - 8 : r.bottom + 8,
      above,
    }
  }, 80)
}
function chooseTool(id: AnnotationTool) {
  endLine()
  if (textDraft.value.open) commitTextAnnotation()
  if (id !== 'select') restoreStyle(id)
  if (id === 'polyline') showNotice('单击添加折点，回车完成')
  if (id === 'select') showNotice('按住 Shift 多选或框选标注')
  activeTool.value = id
  scheduleDraw()
  selectedId.value = ''
  moreOpen.value = false
}
const toolbar = ref<HTMLElement | null>(null)
const manualPosition = ref<Point>()
let grip: Point | undefined
const barSize = reactive({ width: 830, height: 40 })
let observer: ResizeObserver | undefined
watch(toolbar, el => {
  observer?.disconnect()
  if (el && typeof ResizeObserver !== 'undefined') {
    observer = new ResizeObserver(() => {
      barSize.width = el.offsetWidth
      barSize.height = el.offsetHeight
    })
    observer.observe(el)
  }
})
function grab(event: PointerEvent) {
  if (!toolbarPos.value) return
  ;(event.currentTarget as HTMLElement).setPointerCapture(event.pointerId)
  grip = { x: event.clientX - toolbarPos.value.x, y: event.clientY - toolbarPos.value.y }
}
function moveBar(event: PointerEvent) {
  if (!grip) return
  manualPosition.value = { x: event.clientX - grip.x, y: event.clientY - grip.y }
}

function configure(mode: 'scroll' | 'gif') {
  if (!selection.value || !props.desktopBridge?.region || busy.value || props.editingPin) return
  if (historyIndex.value >= 0) return showNotice('请先退出历史回看')
  if (annotations.value.length) return showNotice('请先撤销标注，再采集实时画面')
  if (board.value) return showNotice('请先恢复屏幕底图')
  if (selection.value.width < 32 || selection.value.height < 32) return showNotice('请框选至少 32 × 32 的区域')
  moreOpen.value = false
  ocrState.value.open = false
  regionMode.value = mode
}

const rootEl = ref<HTMLElement | null>(null)
const mainCanvas = ref<HTMLCanvasElement | null>(null)
const magnifierCanvas = ref<HTMLCanvasElement | null>(null)
const textInputEl = ref<HTMLTextAreaElement | null>(null)

const session = ref<ScreenshotSessionInfo | null>(null)
const loadError = ref('')
const statusMessage = ref('')
const busy = ref(false)

const viewport = reactive({ width: window.innerWidth || 1280, height: window.innerHeight || 800 })
const sourcePixels = reactive({ width: 1280, height: 800 })
const selection = ref<Rect | null>(null)
const hoverTarget = ref<SnapTarget | null>(null)
const hoverFineLeaf = ref<SnapElementNode | null>(null)
const preferWindow = ref(false)
const lastElementHit = ref<SnapElementRect | null>(null)
const snapPrefs = reactive(preference('snap', DEFAULT_SNAP_PREFERENCE))
const hoverStabilizer = new HoverStabilizer()
const selectionChain = ref<SnapHierarchyNode[]>([])
const selectionChainIndex = ref(0)
const selectionFineDrill = ref<SnapHierarchyNode | null>(null)
const selectionDrilledFine = ref(false)
const hitTopBoundary = ref(false)
const sizeBadgeEl = ref<HTMLElement | null>(null)
const sizeBadgeWidth = ref(260)
let badgeObserver: ResizeObserver | undefined
const toastEl = ref<HTMLElement | null>(null)
const toastWidth = ref(220)
let toastObserver: ResizeObserver | undefined
watch(sizeBadgeEl, el => {
  badgeObserver?.disconnect()
  if (el && typeof ResizeObserver !== 'undefined') {
    badgeObserver = new ResizeObserver(() => {
      sizeBadgeWidth.value = el.getBoundingClientRect().width || el.offsetWidth || 260
    })
    badgeObserver.observe(el)
    sizeBadgeWidth.value = el.getBoundingClientRect().width || el.offsetWidth || 260
  } else if (el) {
    sizeBadgeWidth.value = el.getBoundingClientRect().width || el.offsetWidth || 260
  }
})
watch(toastEl, el => {
  toastObserver?.disconnect()
  if (el && typeof ResizeObserver !== 'undefined') {
    toastObserver = new ResizeObserver(() => {
      toastWidth.value = el.getBoundingClientRect().width || el.offsetWidth || 220
    })
    toastObserver.observe(el)
    toastWidth.value = el.getBoundingClientRect().width || el.offsetWidth || 220
  } else if (el) {
    toastWidth.value = el.getBoundingClientRect().width || el.offsetWidth || 220
  }
})
let hoverCandidate: SnapTarget | null = null
let hoverDwellTimer: number | undefined
let hoverStopTimer: number | undefined
let wheelAnchor: Rect | null = null
let selectionBaseRole: string | undefined
let selectionBaseSubrole: string | undefined
let selectionBaseKind: 'element' | 'window' | 'screen' = 'element'
let selectionBaseLabel = '选区'
let prefetchTimer: number | undefined
let prefetchPromise: Promise<void> | null = null
let prefetchSeq = 0
let spaceProbeSeq = 0
let shiftAlone = false
let rectAnim: { from: Rect; to: Rect; start: number; duration: number; kind: 'selection' | 'hover' } | null = null
let pulseAnim: { start: number; duration: number } | null = null
watch(snapPrefs, () => {
  remember('snap', snapPrefs)
  if (!selection.value) {
    if (!snapPrefs.autoHover) {
      clearHoverTimers()
      hoverStabilizer.reset()
      hoverCandidate = null
      hoverTarget.value = null
      hoverFineLeaf.value = null
    } else {
      updateHoverSnap(true)
      scheduleElementHit()
    }
    scheduleDraw()
  }
})

const cursor = reactive<Point>({ x: 0, y: 0 })
const hasPointer = ref(false)
const colorMode = ref<ColorFormatMode>('hex')
const currentColorText = ref('#000000')

const panel = ref<'size' | 'keys' | 'history' | 'style' | 'compare' | 'privacy' | 'devtask' | null>(null)
watch([moreOpen, panel, regionMode], () => hideFastTip())
const frame = reactive({ radius: 0, border: 0, shadow: false })
const ratio = ref(0)
const board = ref<'white' | 'transparent' | null>(null)
const lens = reactive(preference('lens', { cells: 11, grid: false, visible: true }))
const keymap = reactive(preference('keys', defaults()))
const units = ref<'px' | 'pt'>('px')
const dimensions = reactive({ w: 0, h: 0 })
const factor = computed(() => units.value === 'pt' ? 1 : sourcePixels.width / viewport.width)
function sizePanel() {
  moreOpen.value = false
  panel.value = 'size'
  const r = selection.value ?? hoverTarget.value ?? viewport
  dimensions.w = Math.round(r.width * factor.value)
  dimensions.h = Math.round(r.height * factor.value)
}
function bindKey(name: Command, event: KeyboardEvent) {
  if (event.key === 'Tab' || event.key === 'Escape') return
  event.preventDefault()
  const key = event.key.toLowerCase()
  if (event.metaKey || event.altKey || event.ctrlKey || !/^[a-z0-9]$|^f(?:[5-9]|1\d|20)$/.test(key)) return showNotice('使用字母、数字或 F5–F20')
  const other = (Object.keys(keymap) as Command[]).find(k => keymap[k] === key)
  if (other) keymap[other] = keymap[name]
  keymap[name] = key
  if (!remember('keys', keymap)) showNotice('无法保存按键')
}
watch(lens, () => { remember('lens', lens); nextTick(scheduleDraw) })
function applySize() {
  const width = dimensions.w / factor.value
  const height = dimensions.h / factor.value
  if (!(width >= 1 && height >= 1 && width <= viewport.width && height <= viewport.height)) return showNotice('尺寸超出屏幕范围')
  const rect = { x: selection.value?.x ?? (viewport.width - width) / 2, y: selection.value?.y ?? (viewport.height - height) / 2, width, height }
  selection.value = fitRatio(rect, ratio.value, { x: 0, y: 0, ...viewport })
  bindSelectionHierarchy(selection.value, { source: 'adjust' })
  panel.value = null
  scheduleDraw()
}
async function background(mode: 'white' | 'transparent' | null) {
  if (busy.value || !session.value || historyIndex.value >= 0) return
  busy.value = true
  try {
    await loadImage(mode ? blankBoard(sourcePixels.width, sourcePixels.height, mode === 'transparent') : session.value.imageUrl)
    board.value = mode
    panel.value = null
    scheduleDraw()
  } catch (e) { showNotice(String(e)) } finally { busy.value = false }
}
function preset(mode: 'last' | 'active') {
  const s = session.value
  if (!s || historyIndex.value >= 0 || annotations.value.length) return showNotice('请先返回当前屏幕并清空标注')
  const rect = mode === 'last' ? s.lastRect : s.windows.find(w => w.active)
  if (!rect) return showNotice(mode === 'last' ? '此屏幕还没有上次选区' : '未找到前台窗口')
  selection.value = clampRect(rect, { x: 0, y: 0, ...viewport })
  bindSelectionHierarchy(selection.value, {
    source: 'preset',
    baseKind: mode === 'active' ? 'window' : 'element',
    baseLabel: mode === 'active' ? (s.windows.find(w => w.active)?.owner || s.windows.find(w => w.active)?.title || '应用窗口') : '上次选区',
  })
  panel.value = null
  scheduleDraw()
}
async function refresh(delay = 0) {
  const s = session.value
  if (!s || !props.desktopBridge?.refresh || busy.value || historyIndex.value >= 0) return
  panel.value = null
  busy.value = true
  try {
    s.windows = await props.desktopBridge.refresh(s.sessionId, s.displayIndex, delay)
    s.imageUrl = s.imageUrl.split('?')[0] + '?refresh=' + Date.now()
    await loadImage(s.imageUrl)
    board.value = null
    lastElementHit.value = null
    hoverStabilizer.reset()
    hoverCandidate = null
    hoverFineLeaf.value = null
    if (selection.value) bindSelectionHierarchy(selection.value, { source: 'adjust' })
    else updateHoverSnap(true)
    scheduleDraw()
  } catch (e) { showNotice(String(e)) } finally { busy.value = false }
}
let level = 0
let lastWheel = 0
let wheelAt = -Infinity
let wheelItems: AnnotationItem[] | undefined
let wheelGroup = ''
let wheelDelta = 0
function adjustWheel(event: WheelEvent) {
  if (event.ctrlKey || event.metaKey || busy.value || panel.value || textDraft.value.open) return
  const delta = inkWheelDelta(event)
  if (!delta) return
  const point = localPoint(event)
  const hit = [...annotations.value].reverse().find(item => hitsAnnotation(item, point))
  const ids = selected.value.length ? selected.value : hit ? [hit.id] : []
  const group = ids.join(',') + ':' + event.shiftKey + activeTool.value
  const continuing = event.timeStamp - wheelAt < 420 && group === wheelGroup && annotations.value === wheelItems
  const first = event.timeStamp - wheelAt >= 420 || group !== wheelGroup
  if (first) wheelDelta = 0
  wheelDelta += delta
  wheelAt = event.timeStamp
  wheelGroup = group
  const next = first || Math.abs(wheelDelta) >= 8 ? -Math.sign(wheelDelta) : 0
  if (!next) { if (!continuing) wheelItems = undefined; return }
  wheelDelta = 0
  if (ids.length) {
    if (!continuing) checkpoint()
    annotations.value = annotations.value.map(i => ids.includes(i.id) ? adjustInk(i, next, event.shiftKey) : i)
    const changed = annotations.value.find(i => i.id === ids[ids.length - 1])!
    if (activeTool.value === changed.tool || activeTool.value === 'select') {
      restoreStyle(changed.tool, changed)
      saveStyle()
    }
    showNotice(ids.length > 1 ? '已调整 ' + ids.length + ' 项' : inkSummary(changed, event.shiftKey))
    scheduleDraw()
  } else if (!['select', 'erase'].includes(activeTool.value)) {
    if (activeTool.value === 'text') activeFontSize.value = Math.min(96, Math.max(10, activeFontSize.value + 2 * next))
    else if (activeTool.value === 'zoom') ink.magnification = Math.min(6, Math.max(1.5, ink.magnification + next / 2))
    else activeStroke.value = Math.max(1, Math.min(40, activeStroke.value + next))
    saveStyle()
    showNotice(activeTool.value === 'text' ? '字号 ' + activeFontSize.value : activeTool.value === 'zoom' ? '放大 ' + ink.magnification + '×' : '粗细 ' + activeStroke.value)
  }
  wheelItems = annotations.value
}
function cycleSnap(event: WheelEvent) {
  if (selection.value) { adjustWheel(event); return }
  if (!event.deltaY) return
  if (event.timeStamp - lastWheel < 90) return
  lastWheel = event.timeStamp
  const hit = lastElementHit.value
  const count = hit?.parents?.length ?? 0
  level = Math.min(count + 1, Math.max(0, level + Math.sign(event.deltaY)))
  wheelAnchor = hoverTarget.value ? { x: hoverTarget.value.x, y: hoverTarget.value.y, width: hoverTarget.value.width, height: hoverTarget.value.height } : null
  updateHoverSnap(true)
  scheduleDraw()
}

const activeTool = ref<AnnotationTool>('select')
const activeColor = ref('#E5484D')
const activeStroke = ref(4)
const activeFontSize = ref(18)

const annotations = ref<AnnotationItem[]>([])
const undoStack = ref<AnnotationItem[][]>([])
const redoStack = ref<AnnotationItem[][]>([])
const defaultInk: Ink = { pattern: 'solid', arrow: 'solid', radius: 0, oval: false, alpha: 1,
  background: '', outline: '#ffffff', outlineWidth: 0, magnification: 2 }
const ink = reactive({ ...defaultInk })
const selected = ref<string[]>([])
const selectedId = computed({
  get: () => selected.value[selected.value.length - 1] ?? '',
  set: (id: string) => { selected.value = id ? [id] : [] },
})
const chosen = computed(() => annotations.value.find(i => i.id === selectedId.value))
const toolKind = computed(() => chosen.value?.tool ?? activeTool.value)
const styleSaved = reactive(preference<Record<string, { ink: Ink; color: string; stroke: number; size: number }>>('styles', {}))
const palette = reactive(preference('palette', { colors: [...PALETTE], tips: [2,4,8] }))
watch(palette, () => { if (!remember('palette', palette)) showNotice('色板保存失败') })
const keepLayers = ref(false)
const linePoints = ref<Point[]>([])
function endLine() {
  linePoints.value = []
  if (draftAnnotation.value?.tool === 'polyline') {
    if (draftAnnotation.value.points.length > 1) pushAnnotation(draftAnnotation.value)
    draftAnnotation.value = null
    scheduleDraw()
  }
}
function restoreStyle(id: AnnotationTool, item?: AnnotationItem) {
  const saved = styleSaved[id]
  Object.assign(ink, defaultInk, item ? item.ink : saved?.ink)
  activeColor.value = item?.color ?? saved?.color ?? (id === 'cover' ? '#1A1C23' : PALETTE[0]!)
  activeStroke.value = item?.strokeWidth ?? saved?.stroke ?? 4
  activeFontSize.value = item?.tool === 'text' ? item.fontSize : saved?.size ?? 18
}
function saveStyle() {
  if (activeTool.value === 'select') return
  styleSaved[activeTool.value] = { ink: { ...ink }, color: activeColor.value, stroke: activeStroke.value, size: activeFontSize.value }
  if (!remember('styles', styleSaved)) showNotice('无法记住工具设置')
}
function transformPicked(action: 'clone' | 'rotate' | 'grow' | 'shrink') {
  if (!selected.value.length) return
  checkpoint()
  const has = (item: AnnotationItem) => selected.value.includes(item.id)
  if (action === 'clone') {
    const copies = annotations.value.filter(has).map(item => ({ ...translateItem(item, 12, 12), id: crypto.randomUUID() }))
    annotations.value = annotations.value.concat(copies)
    selected.value = copies.map(i => i.id)
  } else {
    annotations.value = annotations.value.map(item => {
      if (!has(item)) return item
      if (action === 'rotate') return { ...item, angle: ((item.angle ?? 0) + 15) % 360 }
      return { ...item, zoom: Math.min(5, Math.max(0.2, (item.zoom ?? 1) * (action === 'grow' ? 1.2 : 1/1.2))) }
    })
  }
  scheduleDraw()
}
function changeText(event: Event) {
  const text = (event.target as HTMLTextAreaElement).value
  if (!text.trim()) return
  checkpoint()
  annotations.value = annotations.value.map(i => i.id === selectedId.value && i.tool === 'text' ? { ...i, text } : i)
  scheduleDraw()
}
function eraseAt(pt: Point) {
  const hit = [...annotations.value].reverse().find(i => hitsAnnotation(i, pt))
  if (hit) {
    annotations.value = annotations.value.filter(i => i !== hit)
    scheduleDraw()
  }
}
async function editable(rect: Rect): Promise<Artwork | undefined> {
  if (!keepLayers.value || !sourceImage || !annotations.value.length) return
  if (annotations.value.some(item => item.tool === 'cover')) return
  const base = await exportCroppedPng(sourceImage, sourcePixels, viewport, rect, [])
  if (base.blob.size > 12 * 1024 * 1024) throw Error('选区底图超过 12 MiB，请缩小或关闭图层保留')
  return { original: base.base64, width: rect.width, height: rect.height,
    items: annotations.value.map(i => translateItem(i, -rect.x, -rect.y)) }
}
function restoreArtwork(saved: Artwork) {
  annotations.value = saved.items.map(item => scaleAnnotation(item, viewport.width / saved.width, viewport.height / saved.height))
  keepLayers.value = true
}

const historyIndex = ref(-1)
let stopPin: (() => void) | undefined
let disposed = false
function resetArtwork() {
  annotations.value = []
  draftAnnotation.value = null
  cancelTextEditor()
  linePoints.value = []
  redoStack.value = []
  undoStack.value = []
  selectedId.value = ''
}
const compareImages = ref<Blob[]>([])
function openHistory() {
  moreOpen.value = false
  if (!props.desktopBridge?.library) return void browseHistory(1)
  panel.value = 'history'
}
async function compareHistory(indices: number[]) {
  if (!props.desktopBridge?.history || busy.value) return
  busy.value = true
  try {
    const images = await Promise.all(indices.map(async i => new Blob([await props.desktopBridge!.history!(i)],{type:'image/png'})))
    compareImages.value = images
    panel.value = 'compare'
  } catch (e) { showNotice(String(e)) } finally { busy.value = false }
}
watch(panel, next => { if (next !== 'compare') compareImages.value = [] })
async function browseHistory(delta: number) {
  const info = session.value
  if (!info || !props.desktopBridge?.history || busy.value) return
  if (annotations.value.length) return showNotice('请先完成标注，或右键取消选区')
  const index = historyIndex.value + delta
  if (index < -1 || index >= (info.historyCount ?? 0)) return showNotice('没有更多截图')
  busy.value = true
  let url = ''
  try {
    if (index >= 0) {
      const bytes = await props.desktopBridge.history(index)
      url = URL.createObjectURL(new Blob([bytes], { type: 'image/png' }))
    }
    await loadImage(url || info.imageUrl)
    board.value = null
    keepLayers.value = false
    historyIndex.value = index
    const ratio = Math.min(info.width / sourcePixels.width, info.height / sourcePixels.height)
    viewport.width = index < 0 ? info.width : sourcePixels.width * ratio
    viewport.height = index < 0 ? info.height : sourcePixels.height * ratio
    selection.value = index < 0 ? null : { x: 0, y: 0, ...viewport }
    resetArtwork()
    activeTool.value = 'select'
    showNotice(index < 0 ? '当前屏幕' : `历史截图 ${index + 1} / ${info.historyCount} · 按句号返回`)
    scheduleDraw()
  } catch (error) { showNotice(String(error)) }
  finally {
    if (url) URL.revokeObjectURL(url)
    busy.value = false
  }
}
const draftAnnotation = ref<AnnotationItem | null>(null)
const nextStepNumber = computed(() => {
  const maxStep = annotations.value.reduce(
    (max, item) => (item.tool === 'step' ? Math.max(max, item.number) : max),
    0,
  )
  return maxStep + 1
})

const textDraft = ref<{
  open: boolean
  editingId: string
  point: Point
  value: string
  composing: boolean
}>({
  open: false,
  editingId: '',
  point: { x: 0, y: 0 },
  value: '',
  composing: false,
})

function findHitTextAnnotation(pt: Point, excludeId = ''): TextAnnotation | null {
  for (let i = annotations.value.length - 1; i >= 0; i--) {
    const item = annotations.value[i]!
    if (item.tool === 'text' && item.id !== excludeId && hitsAnnotation(item, pt)) {
      return item
    }
  }
  return null
}

const ocrState = ref<{
  open: boolean
  loading: boolean
  error: string
  result: OcrResult | null
}>({
  open: false,
  loading: false,
  error: '',
  result: null,
})

let sourceImage: HTMLImageElement | null = null
let offscreenCanvas: HTMLCanvasElement | null = null
let offscreenCtx: CanvasRenderingContext2D | null = null
let hitTimer: number | undefined
let hitInFlight = false
let lastHitQuery = { x: -1, y: -1 }
let statusTimer: number | undefined
let rafId = 0

type DragMode =
  | { kind: 'none' }
  | { kind: 'annotation'; start: Point; items: AnnotationItem[]; moved: boolean }
  | { kind: 'erase' }
  | { kind: 'marquee'; start: Point; end: Point }
  | { kind: 'create'; start: Point }
  | { kind: 'move'; start: Point; origin: Rect }
  | { kind: 'resize'; handle: ResizeHandle; start: Point; origin: Rect }
  | { kind: 'draw'; start: Point }

const drag = ref<DragMode>({ kind: 'none' })
const resizeHandle = computed(() => {
  if (drag.value.kind === 'resize') return drag.value.handle
  if (drag.value.kind !== 'none' || !selection.value || !hasPointer.value ||
      busy.value || panel.value || textDraft.value.open) return null
  return hitTestHandle(cursor, selection.value, 9)
})
const hoveredTextAnnotation = computed(() => {
  if (drag.value.kind !== 'none' || !selection.value || !hasPointer.value ||
      busy.value || panel.value || resizeHandle.value) return null
  if (activeTool.value !== 'select' && activeTool.value !== 'text') return null
  if (!pointInRect(cursor, selection.value)) return null
  const editingId = textDraft.value.open ? textDraft.value.editingId : ''
  return findHitTextAnnotation(cursor, editingId)
})
const canvasCursor = computed(() => {
  if (resizeHandle.value) return resizeCursor[resizeHandle.value]
  if (drag.value.kind === 'move' || drag.value.kind === 'annotation') return 'grabbing'
  if (busy.value || panel.value) return 'default'
  if (hoveredTextAnnotation.value) return 'move'
  if (textDraft.value.open) return 'default'
  if (drag.value.kind === 'none' && selection.value && pointInRect(cursor, selection.value)) {
    if (activeTool.value === 'select') return 'grab'
    if (activeTool.value === 'text') return 'text'
  }
  return 'crosshair'
})

function leaveCanvas() {
  if (drag.value.kind !== 'none') return
  hasPointer.value = false
  scheduleDraw()
}
function cancelDrag() {
  const current = drag.value
  if (current.kind === 'none') return
  if (current.kind === 'resize' || current.kind === 'move') selection.value = current.origin
  if (current.kind === 'draw') draftAnnotation.value = null
  drag.value = { kind: 'none' }
  leaveCanvas()
}

const showMagnifier = computed(
  () =>
    hasPointer.value &&
    !ocrState.value.open &&
    !textDraft.value.open &&
    (selection.value === null || drag.value.kind === 'create' || drag.value.kind === 'resize'),
)

const magnifierPos = computed(() =>
  placeMagnifier(cursor, viewport, { width: MAGNIFIER_WIDTH, height: MAGNIFIER_HEIGHT }),
)

const toolbarPos = computed(() => {
  if (!selection.value || drag.value.kind === 'create') return null
  const bounds = barViewport
  const pos = manualPosition.value
  if (pos) return {
    x: Math.max(8, Math.min(pos.x, bounds.width - barSize.width - 8)),
    y: Math.max(8, Math.min(pos.y, bounds.height - barSize.height - 8)),
  }
  return placeToolbar(selection.value, bounds, barSize, 12)
})

const paletteStyle = computed(() => {
  const pos = toolbarPos.value
  if (!pos || !selection.value) return {}
  const index = visibleTools.value.findIndex(tool => tool.id === activeTool.value)
  const center = pos.x + (index < 0 ? barSize.width - 215 : 48 + index * 36)
  const width = Math.min(barViewport.width - 20, toolKind.value === 'text' ? 510 : 390)
  const space = barViewport.width < 470 ? 100 : 52
  const above = pos.y < selection.value.y || pos.y + barSize.height + space > barViewport.height
  return {
    left: Math.max(10, Math.min(center - width / 2, barViewport.width - width - 10)) + 'px',
    ...(above && pos.y >= space ? { bottom: barViewport.height - pos.y + 6 + 'px' } : { top: pos.y + barSize.height + 6 + 'px' }),
  }
})

const activeHoverRect = computed(() => (selection.value ? null : hoverTarget.value))

const activeChainNode = computed(() => {
  if (!selection.value) return null
  if (selectionDrilledFine.value && selectionFineDrill.value) return selectionFineDrill.value
  return selectionChain.value[selectionChainIndex.value] ?? null
})

const sizeBadgeText = computed(() => {
  const r = selection.value ?? hoverTarget.value
  if (!r) return ''
  const w = Math.round(r.width * (sourcePixels.width / Math.max(1, viewport.width)))
  const h = Math.round(r.height * (sourcePixels.height / Math.max(1, viewport.height)))
  if (selection.value) {
    const tag = activeChainNode.value?.label || '选区'
    const total = selectionChain.value.length
    if (total > 1 && !props.editingPin && historyIndex.value < 0) {
      const step = selectionDrilledFine.value ? '细' : `${selectionChainIndex.value + 1}/${total}`
      return `${w} × ${h} · ${tag} · ${step}`
    }
    return `${w} × ${h} · ${tag}`
  }
  const tag = hoverTarget.value?.kind === 'element'
    ? (hoverTarget.value.label || '区块')
    : hoverTarget.value?.kind === 'window'
      ? (hoverTarget.value.label || '窗口')
      : '全屏'
  return `${w} × ${h} · ${tag}`
})

const badgeHint = computed<Array<{ kbd: string; text: string }> | null>(() => {
  if (props.editingPin || historyIndex.value >= 0 || regionMode.value || panel.value || ocrState.value.open || textDraft.value.open || moreOpen.value || drag.value.kind !== 'none') {
    return null
  }
  if (!selection.value) {
    if (hasPointer.value && (!hoverTarget.value || hoverTarget.value.kind === 'screen')) {
      return [{ kbd: '空格', text: '选区块' }]
    }
    return null
  }
  if (activeTool.value !== 'select') return null
  const total = selectionChain.value.length
  if (total <= 1 && !selectionFineDrill.value) return null
  if (hitTopBoundary.value || selectionChainIndex.value >= total - 1) {
    return [{ kbd: '', text: '已到最外层' }, { kbd: '⇧空格', text: '退回' }]
  }
  if (selectionDrilledFine.value) {
    return [{ kbd: '空格', text: '回到区块' }]
  }
  if (selectionChainIndex.value > 0) {
    return [{ kbd: '空格', text: '扩大' }, { kbd: '⇧空格', text: '退回' }]
  }
  if (annotations.value.length > 0) return null
  if (selectionFineDrill.value) {
    return [{ kbd: '空格', text: '扩大' }, { kbd: '⇧空格', text: '细选' }]
  }
  return [{ kbd: '空格', text: '扩大' }]
})

const sizeBadgePlacement = computed(() => {
  const r = selection.value ?? hoverTarget.value
  if (!r) return null
  return placeSizeBadge(r, viewport, sizeBadgeWidth.value || 260)
})

const sizeBadgeStyle = computed(() => {
  const p = sizeBadgePlacement.value
  if (!p) return {}
  return {
    left: `${p.left}px`,
    top: `${p.top}px`,
    transform: p.inside ? undefined : 'translateY(-100%)',
  }
})

const toastStyle = computed(() => {
  const p = sizeBadgeText.value && !loadError.value && !regionMode.value ? sizeBadgePlacement.value : null
  const badgeRect = p
    ? {
        x: p.left,
        y: p.inside ? p.top : p.top - 28,
        width: sizeBadgeWidth.value || 260,
        height: 28,
      }
    : null
  const pos = placeToast(viewport, { width: toastWidth.value || 220, height: 32 }, badgeRect)
  return { left: `${pos.left}px`, top: `${pos.top}px` }
})

watch([sizeBadgeText, badgeHint, () => session.value?.permissions.accessibility], async () => {
  await nextTick()
  if (sizeBadgeEl.value) {
    sizeBadgeWidth.value = sizeBadgeEl.value.getBoundingClientRect().width || sizeBadgeEl.value.offsetWidth || 260
  }
})

watch(statusMessage, async (msg) => {
  if (!msg) return
  await nextTick()
  if (toastEl.value) {
    toastWidth.value = toastEl.value.getBoundingClientRect().width || toastEl.value.offsetWidth || 220
  }
})

const returnActionLabel = computed(() => {
  const mode = session.value?.targetMode ?? props.webSession?.targetMode ?? 'free'
  if (props.editingPin) return '应用标注'
  if (mode === 'return') return '完成插入'
  if (mode === 'reference') return '存入参考图'
  if (mode === 'note') return '插入小记'
  return ''
})

function showNotice(msg: string) {
  statusMessage.value = msg
  if (statusTimer) window.clearTimeout(statusTimer)
  statusTimer = window.setTimeout(() => {
    statusMessage.value = ''
  }, 2400)
}

function readThemeColors(): OverlayThemeColors {
  const target = rootEl.value ?? document.documentElement
  const cs = getComputedStyle(target)
  const val = (name: string, fallback: string) => cs.getPropertyValue(name).trim() || fallback
  return {
    mask: val('--wao-shot-mask', 'rgba(12, 16, 28, 0.46)'),
    selectionRing: val('--wao-shot-selection-ring', '#4358d6'),
    handleBg: val('--wao-shot-handle-bg', '#ffffff'),
    handleBorder: val('--wao-shot-handle-border', '#4358d6'),
    badgeBg: val('--wao-shot-hud-bg', 'rgba(255, 255, 255, 0.94)'),
    badgeText: val('--wao-shot-hud-text', '#1a1c23'),
    badgeMuted: val('--wao-shot-hud-muted', '#5a5e6b'),
    hudBorder: val('--wao-shot-hud-border', 'rgba(26, 28, 35, 0.12)'),
  }
}

function scheduleDraw() {
  if (rafId) return
  rafId = window.requestAnimationFrame(() => {
    rafId = 0
    drawScene()
  })
}

function prefersReducedMotion(): boolean {
  return Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches)
}

function startRectAnim(from: Rect | null, to: Rect | null, duration: number, kind: 'selection' | 'hover') {
  if (!from || !to || prefersReducedMotion() || duration <= 0) {
    rectAnim = null
    return
  }
  if (kind === 'hover') {
    const fcx = from.x + from.width / 2, fcy = from.y + from.height / 2
    const tcx = to.x + to.width / 2, tcy = to.y + to.height / 2
    if (Math.hypot(fcx - tcx, fcy - tcy) > 300) {
      rectAnim = null
      return
    }
  }
  rectAnim = { from: { ...from }, to: { ...to }, start: performance.now(), duration, kind }
}

function startTopPulse() {
  if (prefersReducedMotion()) {
    pulseAnim = null
    return
  }
  pulseAnim = { start: performance.now(), duration: 140 }
}

function drawScene() {
  const canvas = mainCanvas.value
  if (!canvas || !sourceImage) return
  const dpr = Math.max(1, window.devicePixelRatio || 1)
  const targetW = Math.round(viewport.width * dpr)
  const targetH = Math.round(viewport.height * dpr)
  if (canvas.width !== targetW || canvas.height !== targetH) {
    canvas.width = targetW
    canvas.height = targetH
  }
  const ctx = canvas.getContext('2d')
  if (!ctx) return
  const now = performance.now()
  let needsNextFrame = false
  let drawSelection: Rect | null = selection.value
  let drawHover: Rect | null = activeHoverRect.value
  if (rectAnim) {
    const rawT = (now - rectAnim.start) / rectAnim.duration
    if (rawT >= 1) {
      rectAnim = null
    } else {
      const k = 1 - Math.pow(1 - Math.max(0, rawT), 3)
      const lerped: Rect = {
        x: rectAnim.from.x + (rectAnim.to.x - rectAnim.from.x) * k,
        y: rectAnim.from.y + (rectAnim.to.y - rectAnim.from.y) * k,
        width: rectAnim.from.width + (rectAnim.to.width - rectAnim.from.width) * k,
        height: rectAnim.from.height + (rectAnim.to.height - rectAnim.from.height) * k,
      }
      if (rectAnim.kind === 'selection' && selection.value) drawSelection = lerped
      else if (rectAnim.kind === 'hover' && activeHoverRect.value) drawHover = lerped
      needsNextFrame = true
    }
  }
  let ringWidth: number | undefined
  if (pulseAnim) {
    const t = (now - pulseAnim.start) / pulseAnim.duration
    if (t >= 1) {
      pulseAnim = null
    } else {
      ringWidth = 1 + 1.5 * Math.sin(Math.max(0, t) * Math.PI)
      needsNextFrame = true
    }
  }
  ctx.save()
  ctx.scale(dpr, dpr)
  const theme = readThemeColors()
  const editingTextId = textDraft.value.open ? textDraft.value.editingId : ''
  const visibleAnnotations = editingTextId
    ? annotations.value.filter(i => i.id !== editingTextId)
    : annotations.value
  renderOverlayScene(
    ctx,
    viewport,
    sourceImage,
    sourcePixels,
    drawSelection,
    drawHover,
    visibleAnnotations,
    draftAnnotation.value,
    theme,
    resizeHandle.value,
    ringWidth,
  )
  if (panel.value === 'privacy') {
    ctx.save()
    ctx.font = 'bold 13px sans-serif'
    suggestions.value.forEach(({ checked, rect }, i) => {
      if (!checked) return
      ctx.fillStyle = '#000'
      ctx.fillRect(rect.x, rect.y, rect.width, rect.height)
      ctx.fillStyle = '#fff'
      ctx.fillText(String(i + 1), rect.x + 3, rect.y + 14)
    })
    ctx.restore()
  }
  if (selected.value.length || drag.value.kind === 'marquee') {
    ctx.strokeStyle = theme.selectionRing
    ctx.setLineDash([4,3])
    for (const i of visibleAnnotations) {
      if (!selected.value.includes(i.id)) continue
      const r = itemBounds(i), c = itemCenter(i), z = i.zoom ?? 1
      ctx.save()
      ctx.translate(c.x, c.y)
      ctx.rotate((i.angle ?? 0) * Math.PI / 180)
      ctx.strokeRect(-r.width * z / 2 - 4, -r.height * z / 2 - 4, r.width * z + 8, r.height * z + 8)
      ctx.restore()
    }
    if (drag.value.kind === 'marquee') {
      const r = normalizeRect(drag.value.start, drag.value.end)
      ctx.strokeRect(r.x, r.y, r.width, r.height)
    }
  }
  ctx.restore()

  if (showMagnifier.value && magnifierCanvas.value) {
    const mCanvas = magnifierCanvas.value
    const mTargetW = Math.round(MAGNIFIER_WIDTH * dpr)
    const mTargetH = Math.round(MAGNIFIER_HEIGHT * dpr)
    if (mCanvas.width !== mTargetW || mCanvas.height !== mTargetH) {
      mCanvas.width = mTargetW
      mCanvas.height = mTargetH
    }
    const mctx = mCanvas.getContext('2d')
    if (mctx) {
      mctx.save()
      mctx.scale(dpr, dpr)
      currentColorText.value = drawMagnifierCanvas(
        mctx,
        sourceImage,
        sourcePixels,
        offscreenCtx,
        cursor,
        viewport,
        colorMode.value,
        theme, lens,
      )
      mctx.restore()
    }
  }
  if (needsNextFrame) scheduleDraw()
}

function clearHoverTimers() {
  if (hoverDwellTimer) { window.clearTimeout(hoverDwellTimer); hoverDwellTimer = undefined }
  if (hoverStopTimer) { window.clearTimeout(hoverStopTimer); hoverStopTimer = undefined }
}

function clearSelectionHierarchy() {
  if (prefetchTimer) { window.clearTimeout(prefetchTimer); prefetchTimer = undefined }
  prefetchSeq++
  prefetchPromise = null
  selectionChain.value = []
  selectionChainIndex.value = 0
  selectionFineDrill.value = null
  selectionDrilledFine.value = false
  hitTopBoundary.value = false
  selectionBaseRole = undefined
  selectionBaseSubrole = undefined
  selectionBaseKind = 'element'
  selectionBaseLabel = '选区'
}

function currentCoarseCandidate(mode: 'hover' | 'space-grab' = 'hover') {
  const vp = { x: 0, y: 0, width: viewport.width, height: viewport.height }
  const windows = historyIndex.value < 0 ? session.value?.windows ?? [] : []
  if (mode === 'hover' && level > 0) {
    const parentNode = lastElementHit.value?.parents?.[level - 1] ?? null
    if (parentNode) {
      return pickCoarseViewTarget(cursor, vp, windows, { ...parentNode, parents: [] }, preferWindow.value, 'hover')
    }
  }
  return pickCoarseViewTarget(cursor, vp, windows, lastElementHit.value, preferWindow.value, mode)
}

function applyHoverTarget(next: SnapTarget | null, animate = true) {
  const prev = hoverTarget.value
  const changed = Boolean(prev) !== Boolean(next) || (Boolean(prev && next) && rectIoU(prev!, next!) < 0.995)
  hoverTarget.value = next
  if (changed) {
    if (animate && prev && next) startRectAnim(prev, next, 75, 'hover')
    else rectAnim = null
    scheduleDraw()
  }
}

function updateHoverSnap(forceImmediate = false) {
  if (selection.value) return
  if (!snapPrefs.autoHover) {
    clearHoverTimers()
    hoverStabilizer.reset()
    hoverCandidate = null
    hoverFineLeaf.value = null
    applyHoverTarget(null, false)
    return
  }
  const windows = historyIndex.value < 0 ? session.value?.windows ?? [] : []
  const picked = currentCoarseCandidate('hover')
  hoverCandidate = picked.target
  hoverFineLeaf.value = picked.fineLeaf

  if (forceImmediate) {
    clearHoverTimers()
    hoverStabilizer.reset()
    const evalOut = hoverStabilizer.evaluateHover({
      cursor,
      nowMs: 0,
      candidate: hoverCandidate,
      windows,
      hitInFlight,
      autoSnapEnabled: true,
    })
    const committed = evalOut.target ?? hoverStabilizer.evaluateHover({
      cursor,
      nowMs: hoverStabilizer.opts.coldCommitMs + 1,
      candidate: hoverCandidate,
      windows,
      hitInFlight,
      autoSnapEnabled: true,
    }).target
    applyHoverTarget(committed ?? picked.target, false)
    return
  }

  const out = hoverStabilizer.evaluateHover({
    cursor,
    nowMs: performance.now(),
    candidate: hoverCandidate,
    windows,
    hitInFlight,
    autoSnapEnabled: true,
  })
  if (out.changed) {
    applyHoverTarget(out.target, true)
  }
  if (hoverDwellTimer) { window.clearTimeout(hoverDwellTimer); hoverDwellTimer = undefined }
  if (out.recheckAfterMs !== null) {
    hoverDwellTimer = window.setTimeout(() => {
      hoverDwellTimer = undefined
      if (!selection.value) updateHoverSnap(false)
    }, Math.max(16, Math.ceil(out.recheckAfterMs)))
  }
}

function startSelectionPrefetch(rect: Rect, seq: number): Promise<void> {
  if (
    props.mode !== 'desktop' ||
    historyIndex.value >= 0 ||
    board.value ||
    !session.value?.permissions.accessibility ||
    !props.desktopBridge
  ) {
    return Promise.resolve()
  }
  const s = session.value
  const bridge = props.desktopBridge
  const vp = { x: 0, y: 0, width: viewport.width, height: viewport.height }
  const windows = s.windows ?? []
  const task = (async () => {
    const probes: Point[] = [
      { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 },
      { x: rect.x + rect.width / 3, y: rect.y + rect.height / 3 },
    ]
    for (const pt of probes) {
      let hit: SnapElementRect | null = null
      try {
        hit = await bridge.hitElement(s.sessionId, s.displayIndex, pt.x, pt.y)
      } catch {
        hit = null
      }
      if (disposed || seq !== prefetchSeq || !selection.value) return
      if (!hit) continue
      const rebuilt = buildSelectionHierarchy(rect, hit, windows, vp, {
        baseKind: selectionBaseKind,
        baseLabel: selectionBaseLabel,
        baseRole: selectionBaseRole,
        baseSubrole: selectionBaseSubrole,
      })
      const hasAxLayer = rebuilt.chain.some((node, idx) => idx > 0 && node.kind === 'element')
      if (hasAxLayer || pt === probes[probes.length - 1]) {
        if (selectionChainIndex.value === 0 && !selectionDrilledFine.value) {
          selectionChain.value = rebuilt.chain
          selectionFineDrill.value = rebuilt.fineDrillNode
        }
        if (hasAxLayer) return
      }
    }
  })()
  prefetchPromise = task
  void task.finally(() => {
    if (prefetchPromise === task) prefetchPromise = null
  })
  return task
}

function flushSelectionPrefetch(): Promise<void> {
  if (prefetchTimer) {
    window.clearTimeout(prefetchTimer)
    prefetchTimer = undefined
    if (selection.value) return startSelectionPrefetch(selection.value, prefetchSeq)
  }
  return prefetchPromise ?? Promise.resolve()
}

function bindSelectionHierarchy(
  rect: Rect,
  opts: {
    source: 'auto' | 'manual' | 'adjust' | 'space-grab' | 'preset'
    rawHit?: SnapElementRect | null
    fineLeaf?: SnapElementNode | null
    baseKind?: 'element' | 'window' | 'screen'
    baseLabel?: string
    baseRole?: string
    baseSubrole?: string
  },
) {
  clearSelectionHierarchy()
  const vp = { x: 0, y: 0, width: viewport.width, height: viewport.height }
  const windows = historyIndex.value < 0 ? session.value?.windows ?? [] : []
  selectionBaseKind = opts.baseKind ?? 'element'
  selectionBaseLabel = opts.baseLabel ?? '选区'
  selectionBaseRole = opts.baseRole
  selectionBaseSubrole = opts.baseSubrole
  const useHit = opts.source === 'auto' || opts.source === 'space-grab' ? (opts.rawHit ?? lastElementHit.value) : null
  const rebuilt = buildSelectionHierarchy(rect, useHit, windows, vp, {
    baseKind: selectionBaseKind,
    baseLabel: selectionBaseLabel,
    baseRole: selectionBaseRole,
    baseSubrole: selectionBaseSubrole,
    fineLeaf: opts.fineLeaf ?? null,
  })
  selectionChain.value = rebuilt.chain
  selectionChainIndex.value = 0
  selectionFineDrill.value = rebuilt.fineDrillNode
  const seq = prefetchSeq
  if (
    (opts.source === 'manual' || opts.source === 'adjust' || opts.source === 'preset') &&
    props.mode === 'desktop' &&
    historyIndex.value < 0 &&
    !board.value &&
    session.value?.permissions.accessibility &&
    props.desktopBridge
  ) {
    prefetchTimer = window.setTimeout(() => {
      prefetchTimer = undefined
      if (!disposed && seq === prefetchSeq && selection.value) {
        void startSelectionPrefetch(selection.value, seq)
      }
    }, 80)
  }
}

function hasAnnotationOutside(rect: Rect): boolean {
  return annotations.value.some(item => rectIntersectionArea(itemBounds(item), rect) < 1)
}

async function stepSelectionUp() {
  if (!selection.value) return
  if (selectionDrilledFine.value && selectionChain.value[0]) {
    const prev = { ...selection.value }
    const target = selectionChain.value[0]
    selectionDrilledFine.value = false
    hitTopBoundary.value = false
    manualPosition.value = undefined
    const nextRect = { x: target.x, y: target.y, width: target.width, height: target.height }
    selection.value = nextRect
    startRectAnim(prev, nextRect, 110, 'selection')
    scheduleDraw()
    return
  }
  if (prefetchTimer || prefetchPromise) {
    await Promise.race([
      flushSelectionPrefetch(),
      new Promise<void>(resolve => window.setTimeout(resolve, 180)),
    ])
    if (disposed || !selection.value) return
  }
  if (!selectionChain.value.length) {
    bindSelectionHierarchy(selection.value, { source: 'adjust' })
  }
  if (selectionChainIndex.value < selectionChain.value.length - 1) {
    const prev = { ...selection.value }
    if (ratio.value > 0) {
      ratio.value = 0
      showNotice('已解除比例锁定')
    }
    manualPosition.value = undefined
    hitTopBoundary.value = false
    selectionChainIndex.value++
    const target = selectionChain.value[selectionChainIndex.value]!
    const nextRect = { x: target.x, y: target.y, width: target.width, height: target.height }
    selection.value = nextRect
    startRectAnim(prev, nextRect, 110, 'selection')
    scheduleDraw()
  } else {
    hitTopBoundary.value = true
    startTopPulse()
    scheduleDraw()
  }
}

function stepSelectionDown() {
  if (!selection.value) return
  hitTopBoundary.value = false
  if (selectionChainIndex.value > 0) {
    const prev = { ...selection.value }
    manualPosition.value = undefined
    selectionChainIndex.value--
    const target = selectionChain.value[selectionChainIndex.value]!
    const nextRect = { x: target.x, y: target.y, width: target.width, height: target.height }
    selection.value = nextRect
    startRectAnim(prev, nextRect, 110, 'selection')
    if (hasAnnotationOutside(nextRect)) showNotice('部分标注位于当前选区外')
    scheduleDraw()
    return
  }
  if (!selectionDrilledFine.value && selectionFineDrill.value) {
    const prev = { ...selection.value }
    manualPosition.value = undefined
    selectionDrilledFine.value = true
    const target = selectionFineDrill.value
    const nextRect = { x: target.x, y: target.y, width: target.width, height: target.height }
    selection.value = nextRect
    startRectAnim(prev, nextRect, 110, 'selection')
    if (hasAnnotationOutside(nextRect)) showNotice('部分标注位于当前选区外')
    scheduleDraw()
    return
  }
  showNotice('已回到初始选区')
}

async function grabViewWithSpace() {
  if (selection.value || !hasPointer.value) return
  const vp = { x: 0, y: 0, width: viewport.width, height: viewport.height }
  const windows = historyIndex.value < 0 ? session.value?.windows ?? [] : []
  const wysiwygTarget = hoverTarget.value
  const useWysiwyg = Boolean(
    snapPrefs.autoHover &&
    wysiwygTarget &&
    pointInRect(cursor, wysiwygTarget) &&
    (wysiwygTarget.kind === 'element' || (preferWindow.value && wysiwygTarget.kind === 'window')),
  )
  if (useWysiwyg && wysiwygTarget) {
    const nextRect = { x: wysiwygTarget.x, y: wysiwygTarget.y, width: wysiwygTarget.width, height: wysiwygTarget.height }
    selection.value = nextRect
    bindSelectionHierarchy(nextRect, {
      source: 'auto',
      rawHit: lastElementHit.value,
      fineLeaf: hoverFineLeaf.value,
      baseKind: wysiwygTarget.kind,
      baseLabel: wysiwygTarget.label,
      baseRole: wysiwygTarget.role,
      baseSubrole: wysiwygTarget.subrole,
    })
    clearHoverTimers()
    hoverStabilizer.reset()
    hoverCandidate = null
    scheduleDraw()
    return
  }
  clearHoverTimers()
  if (hitTimer) { window.clearTimeout(hitTimer); hitTimer = undefined }
  const seq = ++spaceProbeSeq
  let rawHit = lastElementHit.value
  const isFresh = Boolean(rawHit && Math.hypot(cursor.x - lastHitQuery.x, cursor.y - lastHitQuery.y) <= 6)
  if (
    !isFresh &&
    props.mode === 'desktop' &&
    historyIndex.value < 0 &&
    !board.value &&
    session.value?.permissions.accessibility &&
    props.desktopBridge
  ) {
    const s = session.value
    const bridge = props.desktopBridge
    const queryPt = { x: cursor.x, y: cursor.y }
    try {
      rawHit = await Promise.race([
        bridge.hitElement(s.sessionId, s.displayIndex, queryPt.x, queryPt.y),
        new Promise<null>(resolve => window.setTimeout(() => resolve(null), 180)),
      ])
    } catch {
      rawHit = null
    }
    if (disposed || seq !== spaceProbeSeq || selection.value) return
    if (rawHit) {
      lastElementHit.value = rawHit
      lastHitQuery = { x: Math.round(queryPt.x), y: Math.round(queryPt.y) }
    }
  }
  const picked = pickCoarseViewTarget(cursor, vp, windows, rawHit, false, 'space-grab')
  const t = picked.target
  const nextRect = { x: t.x, y: t.y, width: t.width, height: t.height }
  selection.value = nextRect
  bindSelectionHierarchy(nextRect, {
    source: 'space-grab',
    rawHit,
    fineLeaf: picked.fineLeaf,
    baseKind: t.kind,
    baseLabel: t.label,
    baseRole: t.role,
    baseSubrole: t.subrole,
  })
  if (props.mode === 'desktop' && session.value && !session.value.permissions.accessibility && t.kind === 'window') {
    showNotice('未开启辅助功能，已选中窗口')
  }
  clearHoverTimers()
  hoverStabilizer.reset()
  hoverCandidate = null
  scheduleDraw()
}

function scheduleElementHit() {
  if (
    !snapPrefs.autoHover ||
    props.mode !== 'desktop' ||
    historyIndex.value >= 0 ||
    !session.value?.permissions.accessibility ||
    selection.value ||
    preferWindow.value
  ) {
    return
  }
  const now = performance.now()
  const delay = hoverStabilizer.recommendedQueryDelay(cursor, lastHitQuery, now)
  if (delay === null) {
    // High-speed sweep suspends IPC; re-check after pointer settles.
    if (hoverStabilizer.getVelocity(now) > hoverStabilizer.opts.highSpeedPxPerMs) {
      if (hoverStopTimer) window.clearTimeout(hoverStopTimer)
      hoverStopTimer = window.setTimeout(() => {
        hoverStopTimer = undefined
        if (!selection.value && snapPrefs.autoHover) scheduleElementHit()
      }, hoverStabilizer.opts.stopDebounceMs + 16)
    }
    return
  }
  if (hitTimer) window.clearTimeout(hitTimer)
  hitTimer = window.setTimeout(async () => {
    hitTimer = undefined
    if (hitInFlight || selection.value || !session.value || !snapPrefs.autoHover) return
    const qx = Math.round(cursor.x)
    const qy = Math.round(cursor.y)
    if (Math.abs(qx - lastHitQuery.x) < hoverStabilizer.opts.queryMoveThresholdPt &&
        Math.abs(qy - lastHitQuery.y) < hoverStabilizer.opts.queryMoveThresholdPt) return
    lastHitQuery = { x: qx, y: qy }
    hitInFlight = true
    try {
      if (!props.desktopBridge) return
      const hit = await props.desktopBridge.hitElement(
        session.value.sessionId,
        session.value.displayIndex,
        cursor.x,
        cursor.y,
      )
      if (!selection.value && snapPrefs.autoHover && Math.abs(cursor.x - qx) < 24 && Math.abs(cursor.y - qy) < 24) {
        const hitMoved = hit?.x !== lastElementHit.value?.x || hit?.y !== lastElementHit.value?.y
        if (hitMoved && hoverStabilizer.shouldResetWheelLevel(cursor, level, wheelAnchor)) {
          level = 0
          wheelAnchor = null
        }
        lastElementHit.value = hit
        updateHoverSnap(false)
        scheduleDraw()
      }
    } catch {
      /* 控件探测失败静默回退到窗口吸附 */
    } finally {
      hitInFlight = false
      if (!selection.value && snapPrefs.autoHover &&
          Math.hypot(qx - cursor.x, qy - cursor.y) >= hoverStabilizer.opts.queryMoveThresholdPt) {
        scheduleElementHit()
      }
    }
  }, delay)
}

function localPoint(event: PointerEvent | MouseEvent): Point {
  const rect = rootEl.value?.getBoundingClientRect()
  return {
    x: Math.max(0, Math.min(viewport.width, event.clientX - (rect?.left ?? 0))),
    y: Math.max(0, Math.min(viewport.height, event.clientY - (rect?.top ?? 0))),
  }
}

function selectTextForPointer(hitText: TextAnnotation, pt: Point, event: PointerEvent) {
  if (event.shiftKey) {
    selected.value = selected.value.includes(hitText.id)
      ? selected.value.filter(id => id !== hitText.id)
      : [...selected.value, hitText.id]
    if (chosen.value) restoreStyle(chosen.value.tool, chosen.value)
    scheduleDraw()
    return
  }
  if (!selected.value.includes(hitText.id)) selectedId.value = hitText.id
  restoreStyle(hitText.tool, hitText)
  drag.value = { kind: 'annotation', start: pt, items: annotations.value, moved: false }
  ;(event.currentTarget as HTMLElement)?.setPointerCapture?.(event.pointerId)
  scheduleDraw()
}

function onPointerDown(event: PointerEvent) {
  if (busy.value || panel.value === 'privacy' || panel.value === 'devtask') return
  moreOpen.value = false
  manualPosition.value = undefined
  if (event.button === 2) return
  if (panel.value) { panel.value = null; return }
  const pt = localPoint(event)
  cursor.x = pt.x
  cursor.y = pt.y
  hasPointer.value = true

  if (textDraft.value.open) {
    const editingId = textDraft.value.editingId
    const committedId = commitTextAnnotation()
    if (
      selection.value &&
      pointInRect(pt, selection.value) &&
      (activeTool.value === 'text' || activeTool.value === 'select')
    ) {
      const hitText = findHitTextAnnotation(pt, editingId || committedId)
      if (hitText) {
        selectTextForPointer(hitText, pt, event)
        return
      }
    }
    return
  }

  if (!selection.value) {
    // The first click may arrive before the first pointermove on another display.
    if (
      snapPrefs.autoHover &&
      (!hoverTarget.value || hoverTarget.value.kind === 'screen' || !pointInRect(pt, hoverTarget.value))
    ) {
      const picked = currentCoarseCandidate('hover')
      hoverTarget.value = picked.target
      hoverFineLeaf.value = picked.fineLeaf
    }
    drag.value = { kind: 'create', start: pt }
    ;(event.currentTarget as HTMLElement)?.setPointerCapture?.(event.pointerId)
    return
  }

  const handle = resizeHandle.value
  if (handle) {
    drag.value = { kind: 'resize', handle, start: pt, origin: { ...selection.value } }
    ;(event.currentTarget as HTMLElement)?.setPointerCapture?.(event.pointerId)
    return
  }

  if (pointInRect(pt, selection.value)) {
    if (activeTool.value === 'select') {
      const hit = [...annotations.value].reverse().find(item => hitsAnnotation(item, pt))
      if (event.shiftKey) {
        if (hit) {
          selected.value = selected.value.includes(hit.id) ? selected.value.filter(id => id !== hit.id) : [...selected.value, hit.id]
          if (chosen.value) restoreStyle(chosen.value.tool, chosen.value)
        } else {
          drag.value = { kind: 'marquee', start: pt, end: pt }
          ;(event.currentTarget as HTMLElement)?.setPointerCapture?.(event.pointerId)
        }
        scheduleDraw()
        return
      }
      if (!hit || !selected.value.includes(hit.id)) selectedId.value = hit?.id ?? ''
      scheduleDraw()
      if (hit) {
        restoreStyle(hit.tool, hit)
        drag.value = { kind: 'annotation', start: pt, items: annotations.value, moved: false }
        ;(event.currentTarget as HTMLElement)?.setPointerCapture?.(event.pointerId)
        scheduleDraw()
        return
      }
      drag.value = { kind: 'move', start: pt, origin: { ...selection.value } }
      ;(event.currentTarget as HTMLElement)?.setPointerCapture?.(event.pointerId)
      return
    }
    if (activeTool.value === 'erase') {
      checkpoint()
      eraseAt(pt)
      drag.value = { kind: 'erase' }
      ;(event.currentTarget as HTMLElement)?.setPointerCapture?.(event.pointerId)
      return
    }
    if (activeTool.value === 'polyline') {
      linePoints.value.push(pt)
      draftAnnotation.value = { id: crypto.randomUUID(), tool: 'polyline', color: activeColor.value,
        strokeWidth: activeStroke.value, ink: { ...ink }, points: [...linePoints.value] }
      scheduleDraw()
      return
    }
    if (activeTool.value === 'text') {
      const hitText = findHitTextAnnotation(pt)
      if (hitText) {
        selectTextForPointer(hitText, pt, event)
        return
      }
      selectedId.value = ''
      if (styleSaved.text) restoreStyle('text')
      // 阻止同次点击的 mousedown 将焦点从新建的输入框移回画布。
      event.preventDefault()
      void openTextEditor(pt)
      return
    }
    if (activeTool.value === 'step') {
      pushAnnotation({
        id: crypto.randomUUID(),
        tool: 'step',
        color: activeColor.value,
        strokeWidth: activeStroke.value,
        point: pt,
        number: nextStepNumber.value,
        radius: Math.max(11, activeStroke.value * 2.5),
      })
      scheduleDraw()
      return
    }
    drag.value = { kind: 'draw', start: pt }
    const id = crypto.randomUUID()
    if (activeTool.value === 'brush' || activeTool.value === 'marker') {
      draftAnnotation.value = {
        id, ink: { ...ink },
        tool: activeTool.value,
        color: activeColor.value,
        strokeWidth: activeStroke.value,
        points: [pt],
      }
    } else {
      draftAnnotation.value = {
        id, ink: { ...ink },
        tool: activeTool.value,
        color: activeColor.value,
        strokeWidth: activeStroke.value,
        rect: { x: pt.x, y: pt.y, width: 1, height: 1 },
        start: pt,
        end: pt,
      }
    }
    ;(event.currentTarget as HTMLElement)?.setPointerCapture?.(event.pointerId)
    scheduleDraw()
    return
  }

  // 点击选区外且当前没有标注时，支持重新框选
  if (annotations.value.length === 0) {
    selection.value = null
    drag.value = { kind: 'create', start: pt }
    ;(event.currentTarget as HTMLElement)?.setPointerCapture?.(event.pointerId)
    scheduleDraw()
  }
}

function onPointerMove(event: PointerEvent) {
  const pt = localPoint(event)
  cursor.x = pt.x
  cursor.y = pt.y
  hasPointer.value = true

  const bounds: Rect = { x: 0, y: 0, width: viewport.width, height: viewport.height }
  const currentDrag = drag.value
  if (currentDrag.kind === 'none') {
    if (!selection.value) {
      hoverStabilizer.recordPointer(pt, performance.now())
      updateHoverSnap(false)
      scheduleElementHit()
    }
    scheduleDraw()
    return
  }
  if (currentDrag.kind === 'create') {
    const r = normalizeRect(currentDrag.start, pt)
    if (r.width >= 3 || r.height >= 3) {
      selection.value = fitRatio(clampRect(r, bounds, 4), ratio.value, bounds, pt.x < currentDrag.start.x ? 'sw' : 'se')
    }
    scheduleDraw()
    return
  }
  if (currentDrag.kind === 'erase') return eraseAt(pt)
  if (currentDrag.kind === 'marquee') {
    currentDrag.end = pt
    const r = normalizeRect(currentDrag.start, pt)
    selected.value = annotations.value.filter(i => pointInRect(itemCenter(i), r)).map(i => i.id)
    if (chosen.value) restoreStyle(chosen.value.tool, chosen.value)
    scheduleDraw()
    return
  }
  if (currentDrag.kind === 'annotation') {
    if (!currentDrag.moved) { checkpoint(); currentDrag.moved = true }
    const dx = pt.x - currentDrag.start.x
    const dy = pt.y - currentDrag.start.y
    annotations.value = currentDrag.items.map(item => selected.value.includes(item.id) ? translateItem(item, dx, dy) : item)
    scheduleDraw()
    return
  }
  if (currentDrag.kind === 'move') {
    selection.value = moveRect(currentDrag.origin, pt.x - currentDrag.start.x, pt.y - currentDrag.start.y, bounds)
    scheduleDraw()
    return
  }
  if (currentDrag.kind === 'resize') {
    selection.value = fitRatio(resizeRectByHandle(
      currentDrag.origin,
      currentDrag.handle,
      pt.x - currentDrag.start.x,
      pt.y - currentDrag.start.y,
      bounds,
      8,
    ), ratio.value, bounds, currentDrag.handle)
    scheduleDraw()
    return
  }
  if (currentDrag.kind === 'draw' && draftAnnotation.value) {
    const clampedPt = selection.value
      ? {
          x: Math.max(selection.value.x, Math.min(selection.value.x + selection.value.width, pt.x)),
          y: Math.max(selection.value.y, Math.min(selection.value.y + selection.value.height, pt.y)),
        }
      : pt
    if ('points' in draftAnnotation.value) {
      draftAnnotation.value.points.push(clampedPt)
    } else if ('rect' in draftAnnotation.value) {
      draftAnnotation.value.end = clampedPt
      draftAnnotation.value.rect = normalizeRect(draftAnnotation.value.start, clampedPt)
    }
    scheduleDraw()
  }
}

function onPointerUp(event: PointerEvent) {
  const pt = localPoint(event)
  const currentDrag = drag.value
  if (currentDrag.kind !== 'none' && (pt.x !== cursor.x || pt.y !== cursor.y)) onPointerMove(event)
  if (currentDrag.kind === 'create') {
    const moved = Math.hypot(pt.x - currentDrag.start.x, pt.y - currentDrag.start.y)
    if (moved < 4 && snapPrefs.autoHover && hoverTarget.value) {
      const ht = hoverTarget.value
      const nextRect = { x: ht.x, y: ht.y, width: ht.width, height: ht.height }
      selection.value = nextRect
      bindSelectionHierarchy(nextRect, {
        source: 'auto',
        rawHit: lastElementHit.value,
        fineLeaf: hoverFineLeaf.value,
        baseKind: ht.kind,
        baseLabel: ht.label,
        baseRole: ht.role,
        baseSubrole: ht.subrole,
      })
    } else if (moved >= 4 && selection.value) {
      bindSelectionHierarchy(selection.value, { source: 'manual' })
    }
  } else if ((currentDrag.kind === 'move' || currentDrag.kind === 'resize') && selection.value) {
    bindSelectionHierarchy(selection.value, { source: 'adjust' })
  } else if (currentDrag.kind === 'draw' && draftAnnotation.value) {
    const d = draftAnnotation.value
    const valid =
      'points' in d
        ? d.points.length >= 1
        : 'rect' in d && (d.rect.width >= 3 || d.rect.height >= 3)
    if (valid) pushAnnotation(d)
    draftAnnotation.value = null
  }
  drag.value = { kind: 'none' }
  scheduleDraw()
  if (currentDrag.kind === 'create' && selection.value && initialMode) {
    const mode = initialMode
    initialMode = undefined
    if (mode === 'ocr') void runOcr()
    else configure(mode)
  }
}

function onContextMenu(event: MouseEvent) {
  event.preventDefault()
  if (busy.value) return
  if (panel.value) { panel.value = null; return }
  if (textDraft.value.open) {
    cancelTextEditor()
    return
  }
  if (ocrState.value.open) {
    ocrState.value.open = false
    return
  }
  if (selection.value) {
    selection.value = null
    clearSelectionHierarchy()
    rectAnim = null
    pulseAnim = null
    resetArtwork()
    activeTool.value = 'select'
    hoverStabilizer.reset()
    updateHoverSnap(true)
    scheduleDraw()
    return
  }
  void cancelScreenshot()
}

function onDoubleClick(event: MouseEvent) {
  if (busy.value || panel.value) return
  if (activeTool.value === 'polyline') return endLine()
  const pt = localPoint(event)
  if (
    selection.value &&
    pointInRect(pt, selection.value) &&
    (activeTool.value === 'select' || activeTool.value === 'text')
  ) {
    if (textDraft.value.open) commitTextAnnotation()
    const hitText = findHitTextAnnotation(pt)
    if (hitText) {
      event.preventDefault()
      void openTextEditor(hitText.point, hitText)
      return
    }
  }
  if (selectedId.value) { panel.value = 'style'; return }
  if (!selection.value) return
  if (!pointInRect(pt, selection.value)) return
  const mode = session.value?.targetMode ?? props.webSession?.targetMode ?? 'free'
  void commitAction(mode === 'return' ? 'return' : 'copy')
}

function checkpoint() {
  undoStack.value = [...undoStack.value.slice(-49), annotations.value]
  redoStack.value = []
}
function pushAnnotation(item: AnnotationItem) {
  checkpoint()
  annotations.value = [...annotations.value, { ...item, ink: item.ink ?? { ...ink } }]
}
function styleSelection() {
  saveStyle()
  if (!selectedId.value) return
  checkpoint()
  annotations.value = annotations.value.map(item => selected.value.includes(item.id)
    ? { ...item, color: activeColor.value, strokeWidth: activeStroke.value, ink: { ...ink },
      ...(item.tool === 'text' ? { fontSize: activeFontSize.value } : {}) } : item)
  scheduleDraw()
}
function undo() {
  wheelItems = undefined
  if (textDraft.value.open) cancelTextEditor()
  const previous = undoStack.value.pop()
  if (!previous) return
  redoStack.value.push(annotations.value)
  annotations.value = previous
  selectedId.value = ''
  scheduleDraw()
}
function redo() {
  wheelItems = undefined
  if (textDraft.value.open) cancelTextEditor()
  const next = redoStack.value.pop()
  if (!next) return
  undoStack.value.push(annotations.value)
  annotations.value = next
  selectedId.value = ''
  scheduleDraw()
}

function cancelTextEditor() {
  if (!textDraft.value.open) return
  textDraft.value.open = false
  textDraft.value.editingId = ''
  textDraft.value.value = ''
  textDraft.value.composing = false
  scheduleDraw()
}

async function openTextEditor(pt: Point, existing?: TextAnnotation) {
  if (existing) {
    selectedId.value = existing.id
    restoreStyle('text', existing)
    textDraft.value = {
      open: true,
      editingId: existing.id,
      point: { ...existing.point },
      value: existing.text,
      composing: false,
    }
    scheduleDraw()
  } else {
    textDraft.value = { open: true, editingId: '', point: { ...pt }, value: '', composing: false }
  }
  await nextTick()
  const el = textInputEl.value
  if (el) {
    el.focus()
    if (existing) {
      const end = el.value.length
      el.setSelectionRange(end, end)
    }
  }
}

function commitTextAnnotation(): string {
  if (!textDraft.value.open) return ''
  const editingId = textDraft.value.editingId
  const text = textDraft.value.value.trim()
  const point = { ...textDraft.value.point }
  textDraft.value.open = false
  textDraft.value.editingId = ''
  textDraft.value.value = ''
  textDraft.value.composing = false
  if (editingId) {
    const existing = annotations.value.find(
      (item): item is TextAnnotation => item.id === editingId && item.tool === 'text',
    )
    if (!existing) {
      scheduleDraw()
      return ''
    }
    if (!text) {
      checkpoint()
      annotations.value = annotations.value.filter(item => item.id !== editingId)
      if (selectedId.value === editingId) selectedId.value = ''
      scheduleDraw()
      return ''
    }
    if (
      existing.text !== text ||
      existing.color !== activeColor.value ||
      existing.fontSize !== activeFontSize.value
    ) {
      checkpoint()
      annotations.value = annotations.value.map(item =>
        item.id === editingId && item.tool === 'text'
          ? {
              ...item,
              text,
              color: activeColor.value,
              fontSize: activeFontSize.value,
            }
          : item,
      )
    }
    selectedId.value = editingId
    scheduleDraw()
    return editingId
  }
  if (!text) {
    scheduleDraw()
    return ''
  }
  const id = crypto.randomUUID()
  pushAnnotation({
    id,
    tool: 'text',
    color: activeColor.value,
    strokeWidth: activeStroke.value,
    point,
    text,
    fontSize: activeFontSize.value,
  })
  scheduleDraw()
  return id
}

function pinSelection() {
  if (regionMode.value || panel.value) return
  if (selection.value) void commitAction('pin')
  else showNotice('请先框选，或单击吸附区域')
}
async function copyColorValue() {
  if (!offscreenCtx || !sourceImage) return
  const rgb = readSourcePixel(offscreenCtx, cursor.x * sourcePixels.width / viewport.width,
    cursor.y * sourcePixels.height / viewport.height, sourcePixels.width, sourcePixels.height, sourceImage)
  currentColorText.value = formatPixelColor(...rgb, colorMode.value)
  try {
    if (props.mode === 'desktop' && props.desktopBridge) {
      await props.desktopBridge.copyText(currentColorText.value)
      if (session.value?.targetMode === 'free') return await cancelScreenshot()
    } else {
      await navigator.clipboard?.writeText(currentColorText.value)
    }
    showNotice(`已复制颜色 ${currentColorText.value}`)
  } catch {
    showNotice('复制颜色失败')
  }
}

async function buildSelectionPng(decorate = true) {
  endLine()
  if (!sourceImage) throw new Error('画面尚未加载完成')
  const rect = selection.value ?? {
    x: 0,
    y: 0,
    width: viewport.width,
    height: viewport.height,
  }
  const exported = await exportCroppedPng(
    sourceImage,
    sourcePixels,
    viewport,
    rect,
    annotations.value, decorate ? frame : undefined,
  )
  return { ...exported, rect }
}

async function exportForUpgrade() {
  if (busy.value || panel.value === 'privacy') throw new Error('请先完成截图编辑')
  if (textDraft.value.open) commitTextAnnotation()
  const image = await buildSelectionPng()
  return { ...image, artwork: props.editingPin ? await editable(image.rect) : undefined }
}
defineExpose({
  exportForUpgrade,
  async saveForUpgrade() {
    // Never export a whole monitor simply because its overlay is open.
    if (!selection.value) return true
    const captured = await region.value?.saveForUpgrade()
    if (captured !== undefined) return captured
    if (!session.value || !props.desktopBridge) return false
    const { base64, rect } = await exportForUpgrade()
    const { sessionId, displayIndex } = session.value
    await props.desktopBridge.finish({
      action: 'save', download: true, checkpoint: true, sessionId, displayIndex,
      pngBase64: base64, screenX: rect.x, screenY: rect.y, width: rect.width, height: rect.height,
    })
    return true
  },
})

async function commitAction(action: ScreenshotFinishAction, option?: 'quick' | 'file') {
  if (busy.value) return
  moreOpen.value = false
  if (panel.value && panel.value !== 'devtask') panel.value = null
  if (props.editingPin && action !== 'return') return showNotice('先应用标注，再从贴图菜单操作')
  if (textDraft.value.open) commitTextAnnotation()
  busy.value = true
  try {
    const { blob, base64, pixelWidth, pixelHeight, rect } = await buildSelectionPng()
    const brief = action === 'devtask' ? taskBrief.value.trim() : undefined
    const artwork = props.editingPin || action === 'pin' ? await editable(rect) : undefined
    if (props.mode === 'desktop' && session.value && props.desktopBridge) {
      await props.desktopBridge.finish({
        sessionId: session.value.sessionId,
        displayIndex: session.value.displayIndex,
        action, artwork, brief, quick: option === 'quick', asFile: option === 'file',
        live: historyIndex.value < 0 && !board.value,
        pngBase64: base64,
        screenX: rect.x,
        screenY: rect.y,
        width: rect.width,
        height: rect.height,
      })
    } else {
      emit('finish', { action, artwork, brief, blob, base64, pixelWidth, pixelHeight, rect })
    }
    if (action === 'devtask') panel.value = null
  } catch (err) {
    showNotice(err instanceof Error ? err.message : String(err))
  } finally {
    busy.value = false
  }
}

const taskBrief = ref('')
function prepareTask() {
  moreOpen.value = false
  // Never infer a draft from hidden text, OCR or an underlying screenshot.
  taskBrief.value = annotations.value.some(item => item.tool === 'cover') ? '' :
    annotations.value.flatMap(item => item.tool === 'text' ? [item.text] : []).join(' ').slice(0, 500)
  panel.value = 'devtask'
}
const suggestions = ref<PrivacyArea[]>([])
watch(suggestions, () => scheduleDraw(), { deep: true })
watch(panel, (next, prev) => {
  if (prev === 'privacy' && next !== prev) suggestions.value = []
})
async function scanPrivacy() {
  if (!props.desktopBridge || !selection.value || busy.value) return
  moreOpen.value = false
  ocrState.value.open = false
  panel.value = 'privacy'
  busy.value = true
  try {
    const { base64, rect } = await buildSelectionPng(false)
    const result = await props.desktopBridge.ocr(base64)
    if (panel.value === 'privacy') suggestions.value = privacyAreas(result, rect)
  } catch (error) {
    panel.value = null
    showNotice(String(error))
  } finally { busy.value = false }
}
function applyCovers() {
  const marks = privacyMarks(suggestions.value)
  if (!marks.length) return
  checkpoint()
  annotations.value = [...annotations.value, ...marks]
  selectedId.value = ''
  panel.value = null
  scheduleDraw()
}
const ocrText = ref<HTMLTextAreaElement>()
async function translateText() {
  const el = ocrText.value
  if (!el || !props.desktopBridge?.lookup || busy.value) return
  const text = (el.value.slice(el.selectionStart, el.selectionEnd) || el.value).trim()
  if (!text || text.length > 4000) return showNotice('请选择 1 至 4000 字查询')
  busy.value = true
  try {
    await props.desktopBridge.lookup(text)
    await cancelScreenshot()
  } catch (e) { showNotice(String(e)) }
  finally { busy.value = false }
}

async function runOcr() {
  if (ocrState.value.loading) return
  if (props.mode !== 'desktop') {
    ocrState.value = {
      open: true,
      loading: false,
      error: '浏览器端暂不支持离线 OCR，请使用 WAO Mac 提取文字。',
      result: null,
    }
    return
  }
  ocrState.value = { open: true, loading: true, error: '', result: null }
  try {
    if (!props.desktopBridge) throw new Error('桌面 OCR 桥接未就绪')
    const { base64 } = await buildSelectionPng()
    const res = await props.desktopBridge.ocr(base64)
    ocrState.value = {
      open: true,
      loading: false,
      error: res.text ? '' : '未在选区内识别到文字',
      result: res,
    }
  } catch (err) {
    ocrState.value = {
      open: true,
      loading: false,
      error: err instanceof Error ? err.message : String(err),
      result: null,
    }
  }
}

async function copyOcrText() {
  const text = ocrState.value.result?.text ?? ''
  if (!text) return
  try {
    if (props.mode === 'desktop' && props.desktopBridge) {
      await props.desktopBridge.copyText(text)
    } else {
      await navigator.clipboard?.writeText(text)
    }
    showNotice('已复制识别文字')
  } catch {
    showNotice('复制失败')
  }
}

async function cancelScreenshot() {
  if (props.mode === 'desktop' && props.desktopBridge) {
    try {
      const id = session.value?.sessionId || new URLSearchParams(location.search).get('session')
      if (id) await props.desktopBridge.cancel(id)
    } catch {
      /* 忽略已关闭 */
    }
  } else {
    emit('cancel')
  }
}

async function openPermission(kind: 'screen' | 'accessibility') {
  if (props.mode !== 'desktop' || !props.desktopBridge) return
  try {
    await props.desktopBridge.openPermissionSettings(kind)
  } catch (err) {
    showNotice(String(err))
  }
}

function isButtonFocusVisible(el: EventTarget | null): boolean {
  if (!(el instanceof Element)) return false
  const btn = el.closest('button')
  if (!btn) return false
  try {
    return btn.matches(':focus-visible')
  } catch {
    return false
  }
}

function onKeyup(event: KeyboardEvent) {
  if (event.key === 'Shift') {
    if (shiftAlone && showMagnifier.value && !panel.value && !textDraft.value.open && !regionMode.value) {
      const order: ColorFormatMode[] = ['hex', 'rgb', 'hsl', 'hsv']
      colorMode.value = order[(order.indexOf(colorMode.value) + 1) % order.length] ?? 'hex'
      scheduleDraw()
    }
    shiftAlone = false
  }
}

function onKeydown(event: KeyboardEvent) {
  if (event.key === 'Shift') {
    if (!event.repeat && showMagnifier.value && !event.metaKey && !event.ctrlKey && !event.altKey) {
      shiftAlone = true
    }
    return
  }
  shiftAlone = false
  if (panel.value) {
    if (event.key === 'Escape') { event.preventDefault(); panel.value = null }
    return
  }
  if (regionMode.value || (moreOpen.value && event.key === 'Escape')) return
  if (textDraft.value.open) {
    if (textDraft.value.composing || event.isComposing) return
    if (event.key === 'Escape') {
      event.preventDefault()
      cancelTextEditor()
    } else if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
      event.preventDefault()
      commitTextAnnotation()
    }
    return
  }

  const mod = event.metaKey || event.ctrlKey
  const key = event.key.toLowerCase()

  if (busy.value) return
  if (linePoints.value.length && (key === 'escape' || key === 'enter')) {
    event.preventDefault()
    if (key === 'escape') draftAnnotation.value = null
    endLine()
    scheduleDraw()
    return
  }
  if (ocrState.value.open && event.key !== 'Escape') return
  if (
    (event.key === ' ' || event.code === 'Space') &&
    !moreOpen.value &&
    !mod &&
    !event.altKey &&
    !event.isComposing &&
    !event.repeat &&
    drag.value.kind === 'none'
  ) {
    if (
      event.target instanceof Element &&
      (event.target.closest('input, textarea, select, [contenteditable]') || isButtonFocusVisible(event.target))
    ) {
      return
    }
    event.preventDefault()
    if (selection.value) {
      if (event.shiftKey) stepSelectionDown()
      else void stepSelectionUp()
    } else if (!event.shiftKey) {
      void grabViewWithSpace()
    }
    return
  }
  const command = !mod && !event.altKey && !event.isComposing
    ? (Object.keys(keymap) as Command[]).find(name => keymap[name] === key) : undefined
  if (command && !moreOpen.value) {
    event.preventDefault()
    if (command === 'last' || command === 'active') return preset(command)
    if (command === 'refresh') return void refresh()
    if (command === 'size') return sizePanel()
    if (command === 'history') return openHistory()
    if (selection.value && tools[command]) return chooseTool(tools[command]!)
  }
  if ((command === 'gif' || command === 'scroll') && props.desktopBridge?.region && selection.value) {
    event.preventDefault()
    configure(command)
    return
  }
  if (key === 'f3' && props.mode === 'desktop') {
    event.preventDefault()
    pinSelection()
    return
  }
  if ((key === ',' || key === '.') && !mod) {
    event.preventDefault()
    void browseHistory(key === ',' ? 1 : -1)
    return
  }
  if ((key === 'delete' || key === 'backspace') && selectedId.value) {
    event.preventDefault()
    checkpoint()
    annotations.value = annotations.value.filter(item => !selected.value.includes(item.id))
    selectedId.value = ''
    scheduleDraw()
    return
  }
  if (event.key === 'Escape') {
    event.preventDefault()
    if (ocrState.value.open) {
      ocrState.value.open = false
      return
    }
    void cancelScreenshot()
    return
  }

  if (event.key === 'Tab' && !selection.value) {
    event.preventDefault()
    preferWindow.value = !preferWindow.value
    updateHoverSnap(true)
    scheduleDraw()
    showNotice(preferWindow.value ? '已切换为窗口级吸附' : '已切换为控件级吸附')
    return
  }

  if (command === 'pick' && showMagnifier.value && !selection.value) {
    event.preventDefault()
    void copyColorValue()
    return
  }

  if (mod && key === 'z') {
    event.preventDefault()
    if (event.shiftKey) redo()
    else undo()
    return
  }
  if (mod && key === 'y') {
    event.preventDefault()
    redo()
    return
  }
  if (mod && key === 'c' && selection.value) {
    event.preventDefault()
    void commitAction('copy')
    return
  }
  if (mod && key === 's' && selection.value) {
    event.preventDefault()
    void commitAction('save')
    return
  }
  if (mod && key === 't' && selection.value) {
    event.preventDefault()
    void commitAction('pin')
    return
  }
  if (command === 'ocr' && selection.value) {
    event.preventDefault()
    void runOcr()
    return
  }
  if (event.key === 'Enter' && selection.value) {
    if (event.target instanceof Element && event.target.closest('button, input, select, textarea, [contenteditable]')) return
    event.preventDefault()
    const mode = session.value?.targetMode ?? props.webSession?.targetMode ?? 'free'
    void commitAction(mode === 'return' ? 'return' : 'copy')
    return
  }

  if (['arrowup', 'arrowdown', 'arrowleft', 'arrowright'].includes(key)) {
    event.preventDefault()
    const step = event.shiftKey ? 10 : 1
    const dx = (key === 'arrowleft' ? -step : key === 'arrowright' ? step : 0) * viewport.width / sourcePixels.width
    const dy = (key === 'arrowup' ? -step : key === 'arrowdown' ? step : 0) * viewport.height / sourcePixels.height
    const bounds = { x: 0, y: 0, ...viewport }
    if (selection.value) {
      selection.value = mod || event.altKey
        ? fitRatio(resizeRectByHandle(selection.value, event.altKey ? 'nw' : 'se', dx, dy, bounds, 1),
          ratio.value, bounds, dy ? (event.altKey ? 'n' : 's') : (event.altKey ? 'nw' : 'se'))
        : moveRect(selection.value, dx, dy, bounds)
      bindSelectionHierarchy(selection.value, { source: 'adjust' })
    } else {
      cursor.x = Math.max(0, Math.min(viewport.width - viewport.width / sourcePixels.width, cursor.x + dx))
      cursor.y = Math.max(0, Math.min(viewport.height - viewport.height / sourcePixels.height, cursor.y + dy))
      hasPointer.value = true
      updateHoverSnap(true)
      scheduleElementHit()
    }
    scheduleDraw()
  }
}

async function loadImage(src: string) {
  const img = new Image()
  img.crossOrigin = 'anonymous'
  await new Promise<void>((resolve, reject) => {
    img.onload = () => resolve()
    img.onerror = () => reject(new Error('屏幕图像加载失败'))
    img.src = src
  })
  sourceImage = img
  sourcePixels.width = img.naturalWidth || viewport.width
  sourcePixels.height = img.naturalHeight || viewport.height
  offscreenCanvas = document.createElement('canvas')
  offscreenCanvas.width = 1
  offscreenCanvas.height = 1
  offscreenCtx = offscreenCanvas.getContext('2d', { willReadFrequently: true })
  if (props.mode === 'web') scheduleDraw()
}

function updateWebViewportSize() {
  if (props.mode !== 'web') return
  viewport.width = window.innerWidth
  viewport.height = window.innerHeight
  scheduleDraw()
}

watch(
  () => props.webSession?.imageSrc,
  async (src) => {
    if (props.mode === 'web' && src && props.webSession) {
      viewport.width = window.innerWidth || props.webSession.width
      viewport.height = window.innerHeight || props.webSession.height
      selection.value = null
      resetArtwork()
      await loadImage(src)
    }
  },
)

onMounted(async () => {
  window.addEventListener('resize', resizeBar)
  window.addEventListener('keydown', onKeydown, true)
  window.addEventListener('keyup', onKeyup, true)
  if (props.mode === 'web') {
    window.addEventListener('resize', updateWebViewportSize)
  }
  try {
    if (props.mode === 'desktop') {
      if (window.matchMedia?.('(prefers-color-scheme: dark)').matches) document.documentElement.dataset.theme = 'dark'
      if (!props.desktopBridge) throw new Error('桌面截图桥接未就绪')
      const params = new URLSearchParams(location.search)
      const sessionId = params.get('session') || ''
      const displayIndex = Number(params.get('display') || '0')
      const info = await props.desktopBridge.getSession(sessionId, displayIndex)
      session.value = info
      initialMode = info.initialMode
      stopPin = await props.desktopBridge.onPin?.(pinSelection)
      if (disposed) { stopPin?.(); return }
      viewport.width = info.width
      viewport.height = info.height
      cursor.x = info.cursorX
      cursor.y = info.cursorY
      hasPointer.value = info.isCursorDisplay
      await loadImage(info.imageUrl)
      if (info.isCursorDisplay) {
        if (info.preset === 'last' || info.preset === 'active') preset(info.preset)
        if (info.preset === 'size') sizePanel()
        if (info.preset === 'history') openHistory()
      }
      scheduleElementHit()
      updateHoverSnap(true)
      drawScene()
    } else if (props.webSession) {
      viewport.width = window.innerWidth || props.webSession.width
      viewport.height = window.innerHeight || props.webSession.height
      await loadImage(props.artwork ? 'data:image/png;base64,' + props.artwork.original : props.webSession.imageSrc)
      if (props.artwork) restoreArtwork(props.artwork)
      if (props.editingPin) selection.value = { x: 0, y: 0, ...viewport }
      updateHoverSnap(true)
      scheduleDraw()
    }
  } catch (err) {
    loadError.value = err instanceof Error ? err.message : String(err)
  }
})

onBeforeUnmount(() => {
  observer?.disconnect()
  badgeObserver?.disconnect()
  toastObserver?.disconnect()
  disposed = true
  stopPin?.()
  clearHoverTimers()
  clearSelectionHierarchy()
  hideFastTip()
  window.removeEventListener('resize', resizeBar)
  window.removeEventListener('keydown', onKeydown, true)
  window.removeEventListener('keyup', onKeyup, true)
  window.removeEventListener('resize', updateWebViewportSize)
  if (hitTimer) window.clearTimeout(hitTimer)
  if (statusTimer) window.clearTimeout(statusTimer)
  if (rafId) window.cancelAnimationFrame(rafId)
})
</script>

<template>
  <div
    ref="rootEl"
    :inert="!!regionMode"
    class="wao-shot-overlay"
    :class="{ 'is-web': mode === 'web' }"
    role="application"
    aria-label="WAO 截图工作室"
    @contextmenu="onContextMenu"
  >
    <canvas
      ref="mainCanvas"
      class="wao-shot-canvas"
      :style="[{ cursor: canvasCursor }, historyIndex >= 0 && { width: viewport.width + 'px', height: viewport.height + 'px' }]"
      @pointerdown="onPointerDown"
      @wheel.prevent="cycleSnap"
      @pointermove="onPointerMove"
      @pointerup="onPointerUp"
      @pointerleave="leaveCanvas"
      @pointercancel="cancelDrag"
      @lostpointercapture="cancelDrag"
      @dblclick="onDoubleClick"
    />

    <div v-if="loadError" class="wao-shot-error" role="alert">
      <p>{{ loadError }}</p>
      <button type="button" class="wao-shot-btn primary" @click="cancelScreenshot">关闭</button>
    </div>

    <div
      v-if="sizeBadgeText && !loadError && !regionMode"
      ref="sizeBadgeEl"
      class="wao-shot-size-badge"
      :class="{ 'is-inside': sizeBadgePlacement?.inside }"
      :style="sizeBadgeStyle"
    >
      <button class="shot-dimensions" :disabled="!selection || !!panel" @mousedown.prevent @click="sizePanel">{{ sizeBadgeText }}</button>
      <span v-if="badgeHint" class="wao-shot-badge-hint" aria-hidden="true">
        <span class="wao-shot-badge-sep"></span>
        <template v-for="(item, idx) in badgeHint" :key="idx">
          <span v-if="idx > 0" class="wao-shot-hint-dot">·</span>
          <span class="wao-shot-hint-item">
            <kbd v-if="item.kbd" class="wao-shot-kbd">{{ item.kbd }}</kbd>{{ item.text }}
          </span>
        </template>
      </span>
      <button
        v-if="mode === 'desktop' && session && !session.permissions.accessibility"
        type="button"
        class="wao-shot-perm-chip"
        @pointerdown.stop
        @mousedown.prevent
        @click="openPermission('accessibility')"
      >
        开启控件吸附
      </button>
    </div>

    <div
      v-if="showMagnifier && lens.visible && !loadError && !panel"
      class="wao-shot-magnifier"
      :style="{ left: `${magnifierPos.x}px`, top: `${magnifierPos.y}px` }"
    >
      <canvas ref="magnifierCanvas" :width="MAGNIFIER_WIDTH" :height="MAGNIFIER_HEIGHT" :style="{ width: `${MAGNIFIER_WIDTH}px`, height: `${MAGNIFIER_HEIGHT}px` }" />
    </div>

    <div
      v-if="textDraft.open"
      class="wao-shot-text-editor"
      :style="{ left: `${textDraft.point.x}px`, top: `${textDraft.point.y}px` }"
      @pointerdown.stop
      @dblclick.stop
    >
      <textarea
        ref="textInputEl"
        v-model="textDraft.value"
        rows="2"
        placeholder="输入标注文字，⌘/Ctrl+Enter 确认"
        :style="{ color: activeColor, fontSize: `${activeFontSize}px` }"
        @compositionstart="textDraft.composing = true"
        @compositionend="textDraft.composing = false"
        @blur="commitTextAnnotation"
      />
    </div>

    <div
      v-if="toolbarPos && !loadError && !regionMode && panel !== 'privacy' && panel !== 'devtask'"
      ref="toolbar"
      class="wao-shot-toolbar"
      :style="{ left: `${toolbarPos.x}px`, top: `${toolbarPos.y}px` }"
      @pointerdown.stop
      @dblclick.stop
    >
      <div class="wao-shot-bar-row">
        <button class="wao-shot-icon-btn grip" aria-label="拖动工具栏"
          @pointerenter="showFastTip($event, '拖动工具栏')" @pointerleave="hideFastTip" @focus="showFastTip($event, '拖动工具栏')" @blur="hideFastTip"
          @pointerdown.prevent="hideFastTip(); grab($event)" @pointermove="moveBar" @lostpointercapture="grip = undefined">
          <CaptureIcon name="grip" />
        </button>
        <button v-for="tool in annotationTools" :key="tool.id" type="button" class="wao-shot-icon-btn"
          :class="{ active: activeTool === tool.id && tool.id !== 'select' }"
          :aria-label="tool.label" :aria-pressed="activeTool === tool.id"
          @pointerenter="showFastTip($event, tool.label, toolShortcut(tool.id))" @pointerleave="hideFastTip"
          @focus="showFastTip($event, tool.label, toolShortcut(tool.id))" @blur="hideFastTip"
          @mousedown.prevent @click="hideFastTip(); chooseTool(tool.id)">
          <CaptureIcon :name="tool.id" />
        </button>
        <span v-if="maskTools.length" class="wao-shot-sep" aria-hidden="true"></span>
        <button v-for="tool in maskTools" :key="tool.id" type="button" class="wao-shot-icon-btn"
          :class="{ active: activeTool === tool.id }"
          :aria-label="tool.label" :aria-pressed="activeTool === tool.id"
          @pointerenter="showFastTip($event, tool.label, toolShortcut(tool.id))" @pointerleave="hideFastTip"
          @focus="showFastTip($event, tool.label, toolShortcut(tool.id))" @blur="hideFastTip"
          @mousedown.prevent @click="hideFastTip(); chooseTool(tool.id)">
          <CaptureIcon :name="tool.id" />
        </button>
        <span class="wao-shot-sep" aria-hidden="true"></span>
        <button v-if="!editingPin && !narrow" type="button" class="wao-shot-icon-btn" :class="{ 'has-adv-label': showAdvLabels }"
          aria-label="贴图" :disabled="busy"
          @pointerenter="showFastTip($event, '贴图到屏幕', '⌘T')" @pointerleave="hideFastTip"
          @focus="showFastTip($event, '贴图到屏幕', '⌘T')" @blur="hideFastTip"
          @mousedown.prevent @click="hideFastTip(); commitAction('pin')">
          <CaptureIcon name="pin" /><span v-if="showAdvLabels" class="wao-shot-adv-label">贴图</span>
        </button>
        <button v-if="!narrow" type="button" class="wao-shot-icon-btn" :class="{ 'has-adv-label': showAdvLabels }"
          aria-label="OCR 识别" :disabled="busy"
          @pointerenter="showFastTip($event, '提取文字', keymap.ocr.toUpperCase())" @pointerleave="hideFastTip"
          @focus="showFastTip($event, '提取文字', keymap.ocr.toUpperCase())" @blur="hideFastTip"
          @mousedown.prevent @click="hideFastTip(); runOcr()">
          <CaptureIcon name="ocr" /><span v-if="showAdvLabels" class="wao-shot-adv-label">提字</span>
        </button>
        <template v-if="canRecord && !compact">
          <button type="button" class="wao-shot-icon-btn is-scroll-entry" :class="{ 'has-adv-label': showAdvLabels }"
            aria-label="长屏截图" :disabled="busy"
            @pointerenter="showFastTip($event, '长屏截图', keymap.scroll.toUpperCase())" @pointerleave="hideFastTip"
            @focus="showFastTip($event, '长屏截图', keymap.scroll.toUpperCase())" @blur="hideFastTip"
            @mousedown.prevent @click="hideFastTip(); configure('scroll')">
            <CaptureIcon name="scroll" /><span v-if="showAdvLabels" class="wao-shot-adv-label">长屏</span>
          </button>
          <button type="button" class="wao-shot-icon-btn" :class="{ 'has-adv-label': showAdvLabels }"
            aria-label="GIF 录屏" :disabled="busy"
            @pointerenter="showFastTip($event, '录屏 GIF/MP4', keymap.gif.toUpperCase())" @pointerleave="hideFastTip"
            @focus="showFastTip($event, '录屏 GIF/MP4', keymap.gif.toUpperCase())" @blur="hideFastTip"
            @mousedown.prevent @click="hideFastTip(); configure('gif')">
            <CaptureIcon name="gif" /><span v-if="showAdvLabels" class="wao-shot-adv-label">录屏</span>
          </button>
        </template>
        <button ref="moreButton" type="button" class="wao-shot-icon-btn" aria-label="更多操作"
          :aria-expanded="moreOpen" :class="{ active: moreOpen }"
          @pointerenter="showFastTip($event, '更多工具（含直线/橡皮/遮挡）')" @pointerleave="hideFastTip"
          @focus="showFastTip($event, '更多工具（含直线/橡皮/遮挡）')" @blur="hideFastTip"
          @mousedown.prevent @click="hideFastTip(); moreOpen = !moreOpen"><CaptureIcon name="more" /></button>
        <span class="wao-shot-sep" aria-hidden="true"></span>
        <button type="button" class="wao-shot-icon-btn" aria-label="撤销"
          :disabled="!undoStack.length"
          @pointerenter="showFastTip($event, '撤销', '⌘Z')" @pointerleave="hideFastTip"
          @focus="showFastTip($event, '撤销', '⌘Z')" @blur="hideFastTip"
          @mousedown.prevent @click="hideFastTip(); undo()"><CaptureIcon name="undo" /></button>
        <button v-if="!compact" type="button" class="wao-shot-icon-btn" aria-label="重做"
          :disabled="!redoStack.length"
          @pointerenter="showFastTip($event, '重做', '⇧⌘Z')" @pointerleave="hideFastTip"
          @focus="showFastTip($event, '重做', '⇧⌘Z')" @blur="hideFastTip"
          @mousedown.prevent @click="hideFastTip(); redo()"><CaptureIcon name="redo" /></button>
        <button v-if="!editingPin" type="button" class="wao-shot-icon-btn" aria-label="保存"
          :disabled="busy"
          @pointerenter="showFastTip($event, '保存到本地', '⌘S')" @pointerleave="hideFastTip"
          @focus="showFastTip($event, '保存到本地', '⌘S')" @blur="hideFastTip"
          @mousedown.prevent @click="hideFastTip(); commitAction('save')"><CaptureIcon name="save" /></button>
        <button type="button" class="wao-shot-icon-btn danger" aria-label="取消"
          @pointerenter="showFastTip($event, '取消', 'Esc')" @pointerleave="hideFastTip"
          @focus="showFastTip($event, '取消', 'Esc')" @blur="hideFastTip"
          @mousedown.prevent @click="hideFastTip(); cancelScreenshot()"><CaptureIcon name="close" /></button>
        <button type="button" class="wao-shot-btn primary wao-shot-icon-btn confirm" :disabled="busy"
          :aria-label="returnActionLabel || '复制'"
          @pointerenter="showFastTip($event, returnActionLabel || '复制截图', '↵')" @pointerleave="hideFastTip"
          @focus="showFastTip($event, returnActionLabel || '复制截图', '↵')" @blur="hideFastTip"
          @mousedown.prevent @click="hideFastTip(); commitAction(returnActionLabel ? 'return' : 'copy')">
          <CaptureIcon name="check" /><span>{{ returnActionLabel || '复制' }}</span>
        </button>
      </div>
      <WaoPopover v-if="moreOpen && moreButton" :anchor="moreButton" width="166px" class="shot-extra"
        :above="toolbarPos.y < (selection?.y || 0)" aria-label="更多截图操作" @close="moreOpen = false">
        <button @click="sizePanel">尺寸、圆角与选项</button>
        <button v-if="session || editingPin" @click="keepLayers = !keepLayers; moreOpen = false; showNotice(keepLayers ? '贴图在本机保留未遮挡底图，可重新编辑' : '贴图仅保留合成结果')">
          {{ keepLayers ? '✓ ' : '' }}贴图保留原图与标注
        </button>
        <template v-if="session && !editingPin">
          <button v-if="desktopBridge?.library" @click="openHistory">历史与图片对比</button>
          <button @click="commitAction('save', 'quick')">快速保存</button>
          <button @click="commitAction('copy', 'file')">复制图片和文件</button>
          <button @click="moreOpen = false; runOcr()">识别二维码与条码</button>
          <button v-if="desktopBridge?.lookup" @click="moreOpen = false; runOcr()">截图翻译与单词本</button>
          <button :disabled="busy" @click="scanPrivacy">智能遮挡</button>
        </template>
        <button v-for="tool in foldedTools" :key="tool.id" :aria-pressed="activeTool === tool.id"
          @click="chooseTool(tool.id)"><CaptureIcon :name="tool.id" />{{ tool.label }}</button>
        <button v-if="compact" :disabled="!redoStack.length" @click="redo(); moreOpen = false">重做</button>
        <button v-if="narrow && !editingPin" :disabled="busy" @click="commitAction('pin')">贴图</button>
        <button v-if="narrow" :disabled="busy" @click="moreOpen = false; runOcr()">提取文字</button>
        <template v-if="canRecord && compact">
          <button :disabled="busy" @click="moreOpen = false; configure('scroll')">长屏截图</button>
          <button :disabled="busy" @click="moreOpen = false; configure('gif')">GIF / MP4 录屏</button>
        </template>
        <template v-if="!editingPin">
          <button :disabled="busy" @click="commitAction('reference')">存入参考图库</button>
          <button :disabled="busy" @click="prepareTask">生成开发任务</button>
          <button :disabled="busy" @click="commitAction('ai')">AI 识图分析</button>
          <button :disabled="busy" @click="commitAction('task')">添加到任务草稿</button>
          <button :disabled="busy" @click="commitAction('note')">插入小记</button>
        </template>
      </WaoPopover>
      <div v-if="!moreOpen && !panel && activeTool !== 'erase' && (activeTool !== 'select' || selectedId)" class="wao-shot-bar-row sub" :style="paletteStyle">
        <button class="wao-shot-chip" aria-label="标注样式" @click="panel = 'style'">{{ chosen ? '编辑' : '样式' }}</button>
        <div class="wao-shot-group">
          <button
            v-for="(sw, index) in palette.tips"
            :key="index"
            type="button"
            class="wao-shot-chip"
            :class="{ active: activeStroke === sw }"
            @click="activeStroke = sw; styleSelection()"
          >
            {{ ['细','中','粗'][index] }}
          </button>
        </div>
        <span class="wao-shot-sep" aria-hidden="true"></span>
        <div class="wao-shot-group">
          <button
            v-for="(color, i) in palette.colors"
            :key="i"
            type="button"
            class="wao-shot-swatch"
            :class="{ active: activeColor === color }"
            :style="{ backgroundColor: color }"
            :aria-label="`颜色 ${color}`"
            @click="activeColor = color; styleSelection()"
          ></button>
        </div>
        <template v-if="toolKind === 'text'">
          <span class="wao-shot-sep" aria-hidden="true"></span>
          <div class="wao-shot-group">
            <button
              v-for="sz in [14, 18, 24]"
              :key="sz"
              type="button"
              class="wao-shot-chip"
              :class="{ active: activeFontSize === sz }"
              @click="activeFontSize = sz; styleSelection()"
            >
              {{ sz }}
            </button>
          </div>
        </template>
      </div>
    </div>

    <section v-if="panel" class="studio-panel" :class="{wide: panel==='history'||panel==='compare'}" @contextmenu.stop aria-label="截图选项">
      <header><strong>{{ ({ size:'选区与导出', keys:'截图内快捷键', style:'标注样式', history:'截图历史', compare:'对比图片', privacy:'智能遮挡', devtask:'开发任务草稿' })[panel] }}</strong>
        <button class="wao-shot-icon-btn" aria-label="关闭面板" @click="panel = null"><CaptureIcon name="close" /></button>
      </header>
      <template v-if="panel === 'devtask'">
        <p>描述要解决的问题。可以先修改从文字标注带入的内容。</p>
        <textarea v-model="taskBrief" aria-label="开发需求" maxlength="500" rows="4" placeholder="例如，选中矩形时滚轮应调整线宽" />
        <p>生成可编辑的标题、复现步骤和验收条件。截图需在任务中确认上传。</p>
        <button :disabled="!taskBrief.trim()" @click="commitAction('devtask')">生成草稿</button>
      </template>
      <template v-if="panel === 'privacy'">
        <p v-if="busy">正在本机检查选区…</p>
        <template v-else>
          <p>{{ suggestions.length ? '黑块为遮挡预览，取消勾选可查看原文。' : '未检测到可自动遮挡的内容。' }}可能存在漏检，请在分享前复查。</p>
          <div v-for="(area, i) in suggestions" :key="i">
            <label><input v-model="area.checked" type="checkbox"> {{ i+1 }} · {{ area.kind }}</label>
          </div>
          <button v-if="suggestions.length" :disabled="!suggestions.some(a=>a.checked)" @click="applyCovers">应用实色遮挡</button>
        </template>
      </template>
      <CaptureHistory v-if="panel==='history' && desktopBridge && session" :bridge="desktopBridge" :session-id="session.sessionId"
        @change="session.historyCount = $event" @choose="panel=null; browseHistory($event-historyIndex)" @compare="compareHistory" />
      <CaptureCompare v-if="panel==='compare'" :images="compareImages" />
      <template v-if="panel === 'style'">
        <div v-if="chosen">
          <button @click="transformPicked('clone')">克隆</button><button @click="transformPicked('rotate')">旋转 15°</button>
          <button @click="transformPicked('grow')">放大</button><button @click="transformPicked('shrink')">缩小</button>
          <span>已选 {{ selected.length }} 项</span>
          <textarea v-if="chosen.tool === 'text'" :value="chosen.text" aria-label="修改文字" @change="changeText" />
        </div>
        <div>颜色<input v-model="activeColor" type="color" aria-label="标注颜色" @input="styleSelection" />
          <input v-model.number="activeStroke" aria-label="笔尖粗细" type="range" min="1" max="40" @input="styleSelection" />{{ activeStroke }}</div>
        <div v-if="toolKind !== 'cover'">不透明度<input v-model.number="ink.alpha" aria-label="不透明度" type="range" min="0.05" max="1" step="0.05" @input="styleSelection" />{{ Math.round(ink.alpha*100) }}%</div>
        <div v-if="['rect','ellipse','line','arrow','brush','polyline'].includes(toolKind)">线型
          <select v-model="ink.pattern" aria-label="线型" @change="styleSelection">
            <option value="solid">实线</option><option value="dash">虚线</option><option value="dot">点线</option>
          </select>
        </div>
        <div v-if="toolKind === 'rect'">矩形圆角<input v-model.number="ink.radius" aria-label="矩形圆角" type="range" min="0" max="60" @input="styleSelection" />{{ ink.radius }}</div>
        <div v-if="toolKind === 'zoom'">倍率<input v-model.number="ink.magnification" aria-label="放大倍数" type="range" min="1.5" max="6" step="0.5" @input="styleSelection" />{{ ink.magnification }}</div>
        <div v-if="toolKind === 'arrow'">箭头
          <select v-model="ink.arrow" aria-label="箭头样式" @change="styleSelection">
            <option value="solid">实心</option><option value="open">开口</option><option value="double">双向</option><option value="reverse">反向</option>
          </select>
        </div>
        <div v-if="['mosaic','blur'].includes(toolKind)"><label><input v-model="ink.oval" type="checkbox" @change="styleSelection" /> 椭圆范围</label></div>
        <template v-if="toolKind === 'text'">
          <div>字号<input v-model.number="activeFontSize" aria-label="字号" type="range" min="10" max="96" @input="styleSelection" />{{ activeFontSize }}</div>
          <div>背景<input v-model="ink.background" type="color" aria-label="文字背景" @input="styleSelection" />
            <button @click="ink.background = ''; styleSelection()">透明</button></div>
          <div>描边<input v-model="ink.outline" type="color" aria-label="文字描边" @input="styleSelection" />
            <input v-model.number="ink.outlineWidth" aria-label="描边宽度" type="range" min="0" max="12" @input="styleSelection" />{{ ink.outlineWidth }}</div>
        </template>
        <div>工具色板<button @click="palette.colors = [...PALETTE]; palette.tips = [2,4,8]">重置</button></div>
        <div class="custom-palette">
          <input v-for="(_, i) in palette.colors" :key="i" v-model="palette.colors[i]" type="color" :aria-label="'色位 ' + (i+1)" />
        </div>
        <div>笔尖预设<select v-for="(_, i) in palette.tips" :key="i" v-model="palette.tips[i]" :aria-label="'粗细 ' + (i+1)">
          <option v-for="n in 32" :key="n" :value="n">{{ n }}</option>
        </select></div>
        <div><button @click="panel = null">完成调整</button></div>
      </template>
      <template v-if="panel === 'size'">
        <form @submit.prevent="applySize">
          <div><input v-model.number="dimensions.w" type="number" aria-label="宽度" min="1" required /> ×
            <input v-model.number="dimensions.h" type="number" aria-label="高度" min="1" required />
            <select v-model="units" aria-label="单位" @change="sizePanel"><option>px</option><option>pt</option></select>
          </div>
          <div>比例<select v-model="ratio" aria-label="锁定比例">
            <option :value="0">自由</option><option :value="1">1 ∶ 1</option><option :value="16/9">16 ∶ 9</option>
            <option :value="4/3">4 ∶ 3</option><option :value="9/16">9 ∶ 16</option>
            <option :value="dimensions.w / (dimensions.h || 1)">输入比例</option></select>
            <button class="wao-shot-btn primary" type="submit">应用尺寸</button>
          </div>
        </form>
        <div v-if="!editingPin">圆角<input v-model.number="frame.radius" type="range" aria-label="圆角" min="0" max="100" />{{ frame.radius }} px</div>
        <div v-if="!editingPin">内边框<input v-model.number="frame.border" type="range" aria-label="内边框" min="0" max="12" />{{ frame.border }} px</div>
        <div v-if="!editingPin"><label><input v-model="frame.shadow" type="checkbox" />导出阴影</label></div>
        <div v-if="session && historyIndex < 0">
          <button @click="background('white')">白板</button><button @click="background('transparent')">透明白板</button>
          <button v-if="board" @click="background(null)">恢复底图</button>
        </div>
        <div v-if="session && historyIndex < 0">
          <button @click="preset('last')">上次选区</button><button @click="preset('active')">前台窗口</button>
        </div>
        <div v-if="desktopBridge?.refresh && historyIndex < 0">
          <button @click="refresh()">刷新</button><button @click="refresh(3000)">延时 3 秒</button><button @click="refresh(5000)">5 秒</button>
        </div>
        <div><label><input v-model="lens.visible" type="checkbox" />放大镜</label>
          <select v-model="lens.cells" aria-label="倍率"><option :value="15">8×</option><option :value="11">11×</option><option :value="7">17×</option></select>
          <label><input v-model="lens.grid" type="checkbox" />网格</label>
        </div>
        <div class="wao-shot-switch-row">
          <label class="wao-shot-switch-label">
            <span class="wao-shot-switch-copy">
              <span class="wao-shot-switch-title">悬停自动吸附控件</span>
              <span class="wao-shot-switch-desc">{{ snapPrefs.autoHover ? '已开启 · 默认收敛至语义区块' : '已关闭 · 按空格抓取当前区块' }}</span>
            </span>
            <input v-model="snapPrefs.autoHover" class="wao-shot-switch-input" type="checkbox" role="switch" :aria-checked="snapPrefs.autoHover" />
            <span class="wao-shot-switch-track" aria-hidden="true"><span class="wao-shot-switch-thumb"></span></span>
          </label>
        </div>
        <div><button @click="panel = 'keys'">自定义截图内快捷键</button></div>
      </template>
      <template v-if="panel === 'keys'">
        <p>选中输入框后按新键，重复按键会交换。</p>
        <div v-for="([label], name) in bindings" :key="name">{{ label }}
          <input readonly :aria-label="label + '快捷键'" :value="keymap[name].toUpperCase()" @keydown="bindKey(name, $event)" />
        </div>
        <div><button @click="Object.assign(keymap, defaults()); remember('keys', keymap)">恢复默认</button></div>
      </template>
    </section>
    <section
      v-if="ocrState.open"
      class="wao-shot-ocr-panel"
      aria-label="OCR 识别结果"
      @pointerdown.stop
      @dblclick.stop
    >
      <header>
        <strong>OCR 识别文字</strong>
        <button type="button" class="wao-shot-icon-btn" aria-label="关闭 OCR" @click="ocrState.open = false">
          <i class="ri-close-line" aria-hidden="true"></i>
        </button>
      </header>
      <p v-if="ocrState.loading" class="wao-shot-ocr-tip">正在调用系统离线识别…</p>
      <p v-else-if="ocrState.error" class="wao-shot-ocr-tip">{{ ocrState.error }}</p>
      <template v-else-if="ocrState.result">
        <textarea ref="ocrText" :value="ocrState.result.text" readonly rows="8" />
        <p v-if="desktopBridge?.lookup" class="wao-shot-ocr-tip">可选中部分文字。打开查词会退出截图，确认查询后才联网。</p>
        <div class="wao-shot-ocr-actions">
          <button v-if="desktopBridge?.lookup" type="button" class="wao-shot-btn" @click="translateText">翻译与单词本</button>
          <button type="button" class="wao-shot-btn primary" @click="copyOcrText">复制全部文字</button>
        </div>
      </template>
    </section>

    <div
      v-if="fastTip"
      class="wao-shot-fast-tip"
      :class="{ 'is-above': fastTip.above }"
      role="tooltip"
      :style="{ left: `${fastTip.left}px`, top: `${fastTip.top}px` }"
    >
      <span>{{ fastTip.label }}</span>
      <kbd v-if="fastTip.key" class="wao-shot-tip-kbd">{{ fastTip.key }}</kbd>
    </div>

    <div v-if="statusMessage" ref="toastEl" class="wao-shot-toast" :style="toastStyle" role="status">{{ statusMessage }}</div>
  </div>
  <RegionCapture ref="region" v-if="regionMode && selection && session && desktopBridge"
    :mode="regionMode" :rect="selection" :session="session" :bridge="desktopBridge"
    @back="regionMode = null" @cancel="cancelScreenshot" />
</template>

<style scoped>
.wao-shot-overlay {
  position: fixed;
  inset: 0;
  z-index: 9500;
  overflow: hidden;
  user-select: none;
  cursor: crosshair;
  font-family: var(--wao-font);
  font-size: var(--wao-font-caption);
  color: var(--wao-shot-hud-text);
}
.wao-shot-canvas {
  touch-action: none;
  display: block;
  width: 100%;
  height: 100%;
}
.wao-shot-size-badge {
  position: fixed;
  z-index: 9510;
  display: inline-flex;
  align-items: center;
  gap: var(--wao-space-1);
  height: 28px;
  max-width: calc(100vw - 20px);
  box-sizing: border-box;
  padding: 0 10px;
  border: 1px solid var(--wao-shot-hud-border);
  border-radius: var(--wao-radius-control);
  background: var(--wao-shot-hud-bg);
  color: var(--wao-shot-hud-text);
  box-shadow: var(--wao-shadow-pop);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  overflow: hidden;
  pointer-events: auto;
}
.wao-shot-size-badge.is-inside {
  background: var(--wao-shot-pin-bg);
  backdrop-filter: blur(10px);
}
.wao-shot-badge-hint {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  color: var(--wao-shot-hud-muted);
  white-space: nowrap;
  pointer-events: none;
}
.wao-shot-badge-sep {
  width: 1px;
  height: 12px;
  margin: 0 2px;
  background: var(--wao-shot-hud-border);
}
.wao-shot-hint-item {
  display: inline-flex;
  align-items: center;
  gap: 3px;
}
.wao-shot-hint-dot {
  color: var(--wao-shot-hud-muted);
}
.wao-shot-kbd {
  display: inline-flex;
  align-items: center;
  height: 18px;
  padding: 0 5px;
  border: 1px solid var(--wao-shot-hud-border);
  border-radius: var(--wao-radius-checkbox);
  background: var(--wao-shot-hud-bg-2);
  color: var(--wao-shot-hud-text);
  font-family: var(--wao-font);
  font-size: var(--wao-font-caption);
  line-height: 1;
}
.wao-shot-perm-chip {
  flex-shrink: 0;
  display: inline-flex;
  align-items: center;
  height: 20px;
  white-space: nowrap;
  padding: 0 7px;
  border: 1px solid var(--wao-primary-line);
  border-radius: var(--wao-radius-checkbox);
  background: var(--wao-primary-soft);
  color: var(--wao-primary-text);
  font-size: var(--wao-font-caption);
  line-height: 1;
  cursor: pointer;
}
.wao-shot-magnifier {
  position: fixed;
  z-index: 9515;
  pointer-events: none;
  border: 1px solid var(--wao-shot-hud-border);
  border-radius: var(--wao-radius-control);
  overflow: hidden;
  box-shadow: var(--wao-shadow-pop);
}
.wao-shot-magnifier canvas {
  display: block;
}
.wao-shot-toolbar {
  position: fixed;
  z-index: 9520;
  display: flex;
  flex-direction: column;
  gap: 6px;
  max-width: calc(100vw - 20px);
  max-height: calc(100vh - 20px);
  box-sizing: border-box;
  overflow: auto;
  padding: 4px 8px;
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-card);
  box-shadow: var(--wao-shadow-modal);
  cursor: default;
}
.wao-shot-bar-row {
  display: flex;
  align-items: center;
  flex-wrap: nowrap;
  gap: 4px;
}
.wao-shot-bar-row > * { flex-shrink: 0; }
.wao-shot-bar-row.sub {
  position: fixed;
  width: max-content;
  max-width: calc(100vw - 20px);
  box-sizing: border-box;
  flex-wrap: wrap;
  padding: 6px 8px;
  background: var(--wao-bg-card);
  border-radius: var(--wao-radius-control);
  box-shadow: var(--wao-shadow-pop);
}
.shot-extra.wao-popover { z-index: 9530; max-height: min(70vh, 540px); overflow-y: auto; }
.shot-dimensions { color: inherit; background: none; border: 0; padding: 0; font: inherit; pointer-events: auto; cursor: pointer; white-space: nowrap; }
.shot-dimensions:disabled { pointer-events: none; }
.studio-panel {
  position: fixed; z-index: 9540; top: 50%; right: 12px; transform: translateY(-50%);
  box-sizing: border-box; width: min(320px, calc(100vw - 24px)); max-height: calc(100vh - 32px);
  overflow: auto; padding: 0 16px 16px; border: 1px solid var(--wao-shot-hud-border);
  background: var(--wao-bg-card); color: var(--wao-shot-hud-text); box-shadow: var(--wao-shadow-pop);
  font-size: var(--wao-font-body); border-radius: var(--wao-radius-control); cursor: default;
}
.studio-panel.wide { width: min(860px, calc(100vw - 24px)); right: 50%; transform: translate(50%,-50%); }
.studio-panel header, .studio-panel:not(.wide) div { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 6px; padding: 6px 0; }
.studio-panel header { position: sticky; top: 0; background: var(--wao-bg-card); z-index: 1; }
.studio-panel :is(button:not(.primary),input:not([type=range]),select) {
  color: inherit; background: var(--wao-shot-hud-bg-2); border: 1px solid var(--wao-shot-hud-border);
  padding: 5px 8px; border-radius: var(--wao-radius-control); font: inherit;
}
.studio-panel input:not([type=checkbox],[type=range]) { width: 62px; }
.studio-panel input[type=color] { max-width: 42px; height: 30px; }
.studio-panel .custom-palette input[type=color] { max-width: 26px; padding: 1px; }
.studio-panel textarea { width: 100%; color: inherit; background: inherit; }
.studio-panel .wao-shot-switch-row {
  padding: 8px 0;
  border-top: 1px solid var(--wao-shot-hud-border);
  border-bottom: 1px solid var(--wao-shot-hud-border);
}
.wao-shot-switch-label {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  width: 100%;
  cursor: pointer;
}
.wao-shot-switch-copy {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
  flex: 1;
}
.wao-shot-switch-title {
  color: var(--wao-shot-hud-text);
  font-size: var(--wao-font-help);
  line-height: 1.4;
}
.wao-shot-switch-desc {
  color: var(--wao-shot-hud-muted);
  font-size: var(--wao-font-caption);
  line-height: 1.35;
}
.studio-panel input.wao-shot-switch-input {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: 0;
  border: 0;
  opacity: 0;
  pointer-events: none;
}
.wao-shot-switch-track {
  position: relative;
  flex-shrink: 0;
  width: 36px;
  height: 20px;
  border-radius: var(--wao-radius-pill);
  background: var(--wao-line-strong);
  transition: background-color 140ms ease;
}
.wao-shot-switch-thumb {
  position: absolute;
  top: 2px;
  left: 2px;
  width: 16px;
  height: 16px;
  border-radius: 50%;
  background: var(--wao-on-primary);
  box-shadow: var(--wao-shadow-sm);
  transition: transform 140ms ease;
}
.wao-shot-switch-input:checked + .wao-shot-switch-track {
  background: var(--wao-shot-selection-ring);
}
.wao-shot-switch-input:checked + .wao-shot-switch-track .wao-shot-switch-thumb {
  transform: translateX(16px);
}
.wao-shot-switch-input:focus-visible + .wao-shot-switch-track {
  box-shadow: var(--wao-focus-ring);
}
.studio-panel button { cursor: pointer; }
.studio-panel button:hover { background: var(--wao-shot-hud-hover); }

.shot-extra button {
  display: flex;
  gap: var(--wao-space-2);
  align-items: center;
  width: 100%;
  min-height: 32px;
  padding: 4px 10px;
  border: 0;
  border-radius: var(--wao-radius-control);
  background: transparent;
  color: var(--wao-shot-hud-text);
  font: inherit;
  cursor: pointer;
}
.shot-extra button:disabled { opacity: .4; }
.shot-extra button:is(:hover, :focus-visible, [aria-pressed="true"]) { background: var(--wao-shot-hud-hover); }
@media (max-width: 400px) {
  .wao-shot-bar-row:not(.sub) { gap: 1px; }
  .wao-shot-toolbar .wao-shot-icon-btn { width: 26px; }
}
.wao-shot-group {
  display: inline-flex;
  align-items: center;
  gap: 2px;
}
.wao-shot-sep {
  width: 1px;
  height: 18px;
  margin: 0 4px;
  background: var(--wao-shot-hud-border);
}
.wao-shot-icon-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 3px;
  width: 32px;
  height: 32px;
  padding: 0;
  border: 0;
  border-radius: var(--wao-radius-control);
  background: transparent;
  color: var(--wao-shot-hud-text);
  font-size: var(--wao-font-body);
  cursor: pointer;
}
.wao-shot-icon-btn.has-adv-label {
  width: auto;
  min-width: 32px;
  padding: 0 7px;
}
.wao-shot-adv-label {
  font-size: calc(var(--wao-font-caption) * 0.92);
  font-weight: 500;
  line-height: 1;
  white-space: nowrap;
}
.wao-shot-icon-btn.is-scroll-entry:not(:disabled) {
  color: var(--wao-shot-selection-ring);
}
.wao-shot-fast-tip {
  position: fixed;
  z-index: 9550;
  pointer-events: none;
  transform: translateX(-50%);
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 5px 9px;
  border: 1px solid var(--wao-dm-tooltip-line);
  border-radius: var(--wao-radius-control);
  background: var(--wao-dm-tooltip-bg);
  color: var(--wao-dm-tooltip-text);
  box-shadow: var(--wao-dm-tooltip-shadow);
  font-size: var(--wao-font-caption);
  font-weight: 500;
  line-height: 1.2;
  white-space: nowrap;
}
.wao-shot-fast-tip.is-above {
  transform: translate(-50%, -100%);
}
.wao-shot-tip-kbd {
  display: inline-flex;
  align-items: center;
  padding: 1px 5px;
  border-radius: var(--wao-radius-checkbox);
  border: 1px solid var(--wao-dm-tooltip-line);
  background: transparent;
  color: var(--wao-dm-tooltip-text);
  font-family: var(--wao-font-mono);
  font-size: calc(var(--wao-font-caption) * 0.85);
  font-weight: 600;
  line-height: 1.2;
}
.wao-shot-icon-btn:hover:not(:disabled) {
  background: var(--wao-shot-hud-hover);
}
.wao-shot-icon-btn.active {
  background: var(--wao-shot-hud-hover);
}
.wao-shot-icon-btn.grip { width: 20px; cursor: grab; color: var(--wao-shot-hud-muted); }
.wao-shot-icon-btn.grip:active { cursor: grabbing; }
.wao-shot-icon-btn.danger { color: var(--wao-danger); }
.wao-shot-icon-btn.confirm.primary {
  background: transparent;
  color: var(--wao-success);
  border: 0;
  padding: 0;
  height: 32px;
}
.wao-shot-icon-btn.confirm:hover { background: var(--wao-success-bg); }
.confirm span { position: absolute; overflow: hidden; clip-path: inset(50%); width: 1px; height: 1px; }

.wao-shot-icon-btn.danger:hover:not(:disabled) {
  background: var(--wao-danger-bg);
  color: var(--wao-danger-strong);
}
.wao-shot-icon-btn:disabled {
  opacity: 0.35;
  cursor: default;
}
.wao-shot-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 28px;
  padding: 0 10px;
  border: 1px solid var(--wao-shot-hud-border);
  border-radius: var(--wao-radius-control);
  background: var(--wao-shot-hud-bg-2);
  color: var(--wao-shot-hud-text);
  font-size: var(--wao-font-caption);
  cursor: pointer;
}
.wao-shot-btn.primary {
  border-color: var(--wao-primary);
  background: var(--wao-primary);
  color: var(--wao-on-primary);
}
.wao-shot-chip {
  height: 24px;
  padding: 0 8px;
  border: 1px solid var(--wao-shot-hud-border);
  border-radius: var(--wao-radius-control);
  background: transparent;
  color: var(--wao-shot-hud-text);
  font-size: var(--wao-font-caption);
  cursor: pointer;
}
.wao-shot-chip.active {
  border-color: var(--wao-primary);
  background: var(--wao-primary-soft);
  color: var(--wao-primary-text);
}
.wao-shot-swatch {
  width: 18px;
  height: 18px;
  margin: 0 2px;
  border: 1px solid var(--wao-shot-hud-border);
  border-radius: 50%;
  cursor: pointer;
}
.wao-shot-swatch.active {
  outline: 2px solid var(--wao-primary);
  outline-offset: 1px;
}
.wao-shot-text-editor {
  position: fixed;
  z-index: 9525;
}
.wao-shot-text-editor textarea {
  min-width: 180px;
  padding: 4px 8px;
  border: 1px dashed var(--wao-primary);
  border-radius: var(--wao-radius-control);
  background: var(--wao-shot-hud-bg);
  font-family: var(--wao-font);
  font-weight: 600;
  outline: none;
  resize: both;
}
.wao-shot-ocr-panel {
  position: fixed;
  right: 20px;
  top: 20px;
  z-index: 9530;
  width: min(380px, calc(100vw - 40px));
  padding: 12px;
  border: 1px solid var(--wao-shot-hud-border);
  border-radius: var(--wao-radius-card);
  background: var(--wao-shot-hud-bg);
  color: var(--wao-shot-hud-text);
  box-shadow: var(--wao-shadow-modal);
}
.wao-shot-ocr-panel header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 8px;
}
.wao-shot-ocr-panel textarea {
  width: 100%;
  box-sizing: border-box;
  padding: 8px;
  border: 1px solid var(--wao-shot-hud-border);
  border-radius: var(--wao-radius-control);
  background: var(--wao-shot-hud-bg-2);
  color: var(--wao-shot-hud-text);
  font-family: var(--wao-font);
  font-size: var(--wao-font-help);
  line-height: 1.5;
  resize: vertical;
}
.wao-shot-ocr-tip {
  margin: 4px 0;
  color: var(--wao-shot-hud-muted);
  font-size: var(--wao-font-help);
}
.wao-shot-ocr-actions {
  display: flex;
  justify-content: flex-end;
  margin-top: 8px;
}
.wao-shot-error {
  position: fixed;
  inset: 0;
  display: grid;
  place-content: center;
  gap: 12px;
  background: var(--wao-shot-mask);
  color: var(--wao-on-primary);
  text-align: center;
}
.wao-shot-toast {
  position: fixed;
  z-index: 9540;
  box-sizing: border-box;
  display: inline-flex;
  align-items: center;
  height: 32px;
  padding: 0 14px;
  white-space: nowrap;
  border: 1px solid var(--wao-shot-hud-border);
  border-radius: var(--wao-radius-pill);
  background: var(--wao-shot-hud-bg);
  color: var(--wao-shot-hud-text);
  box-shadow: var(--wao-shadow-pop);
}
@media (prefers-reduced-motion: reduce) {
  .wao-shot-size-badge,
  .wao-shot-toolbar,
  .wao-shot-switch-track,
  .wao-shot-switch-thumb {
    transition: none;
  }
}
</style>
