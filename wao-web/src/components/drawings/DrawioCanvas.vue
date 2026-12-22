<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type { DrawingFileVersion } from '@/api/drawings'
import { useTheme } from '@/composables/theme'
import { usePageVisibility } from '@/composables/pageVisibility'
import WaoButton from '@/components/ui/WaoButton.vue'
import DrawioImportDialog from './DrawioImportDialog.vue'
import {
  buildDrawioEnvelope,
  dataUrlToBlob,
  decodeSvgDataUri,
  DRAWIO_DEFAULT_FONTS,
  EMPTY_DRAWIO_XML,
  extractDrawioMetadataSync,
  isSafePngDataUrl,
  parseDrawioEnvelope,
  rasterizeSvgToPngBlob,
  rasterizeSvgToPngDataUrl,
  resolveDrawioEmbedUrl,
  sameDrawioXml,
  sanitizeDrawioPreviewSvg,
  svgToSafeDataUri,
  type DrawioMetadata,
} from '@/utils/drawioScene'

type SyncKind = 'loading' | 'dirty' | 'saving' | 'saved' | 'error' | 'conflict'

const props = withDefaults(
  defineProps<{
    sceneJson: string
    sceneKey: string
    name: string
    inactive?: boolean
    syncStatusText?: string
    syncStatusKind?: SyncKind
    versions?: DrawingFileVersion[]
    versionsLoading?: boolean
    versionsError?: string
    currentRevision?: number
    restoringVersion?: number | null
    dirty?: boolean
  }>(),
  {
    inactive: false,
    syncStatusText: '',
    syncStatusKind: 'saved',
    versions: () => [],
    versionsLoading: false,
    versionsError: '',
    currentRevision: 1,
    restoringVersion: null,
    dirty: false,
  },
)

const emit = defineEmits<{
  change: [sceneJson: string]
  ready: []
  save: []
  'load-versions': []
  'restore-version': [version: DrawingFileVersion]
}>()

const INIT_TIMEOUT_MS = 10_000
const PREVIEW_EXPORT_TIMEOUT_MS = 1_500
const PREVIEW_EXPORT_THROTTLE_MS = 1_800
const DOWNLOAD_EXPORT_TIMEOUT_MS = 8_000

const { effective } = useTheme()
const pageVisible = usePageVisibility()

const iframeRef = ref<HTMLIFrameElement | null>(null)
const containerRef = ref<HTMLElement | null>(null)
const versionsPopoverRef = ref<HTMLElement | null>(null)

const iframeReady = ref(false)
const loadFailed = ref(false)
const reloadNonce = ref(0)
const importOpen = ref(false)
const importMode = ref<'paste' | 'file'>('paste')
const versionsOpen = ref(false)
const guideDismissed = ref(false)

const initialEnvelope = parseDrawioEnvelope(props.sceneJson)
const currentXml = ref<string>(initialEnvelope?.xml ?? EMPTY_DRAWIO_XML)
const currentPreviewSvg = ref<string>(initialEnvelope?.previewSvg ?? '')
const currentPreviewPng = ref<string>(initialEnvelope?.previewPng ?? '')
const currentBackground = ref<string>(initialEnvelope?.appState.viewBackgroundColor ?? '#ffffff')
const currentStats = ref(
  initialEnvelope?.stats ?? extractDrawioMetadataSync(currentXml.value),
)
const currentExtractedText = ref<string[]>(
  initialEnvelope?.extractedText ?? extractDrawioMetadataSync(currentXml.value).extractedText,
)
let lastEmittedScene = props.sceneJson

const embedUrl = computed(() => resolveDrawioEmbedUrl({ dark: effective.value === 'dark' }))
const iframeSrc = computed(() => `${embedUrl.value}&_r=${reloadNonce.value}`)

const hasDiagramContent = computed(
  () =>
    currentStats.value.nodeCount > 0 ||
    currentStats.value.edgeCount > 0 ||
    currentXml.value.trim() !== EMPTY_DRAWIO_XML,
)

const showGuideBar = computed(
  () => !hasDiagramContent.value && !guideDismissed.value && !loadFailed.value,
)

const fallbackPreviewUrl = computed(() => {
  if (currentPreviewSvg.value) {
    const uri = svgToSafeDataUri(currentPreviewSvg.value)
    if (uri) return uri
  }
  if (isSafePngDataUrl(currentPreviewPng.value)) return currentPreviewPng.value
  return ''
})

function iconForSyncKind(kind: SyncKind): string {
  switch (kind) {
    case 'loading':
      return 'ri-loader-4-line'
    case 'dirty':
      return 'ri-edit-circle-line'
    case 'saving':
      return 'ri-cloud-line'
    case 'error':
      return 'ri-error-warning-line'
    case 'conflict':
      return 'ri-git-merge-line'
    default:
      return 'ri-checkbox-circle-line'
  }
}

const statusMeta = computed<{ label: string; icon: string; kind: SyncKind; spin: boolean }>(() => {
  if (props.syncStatusText) {
    return {
      label: props.syncStatusText,
      icon: iconForSyncKind(props.syncStatusKind),
      kind: props.syncStatusKind,
      spin: props.syncStatusKind === 'loading',
    }
  }
  if (loadFailed.value) {
    return {
      label: '只读预览模式',
      icon: 'ri-error-warning-line',
      kind: 'error',
      spin: false,
    }
  }
  if (!iframeReady.value) {
    return {
      label: '正在加载 Draw.io…',
      icon: 'ri-loader-4-line',
      kind: 'loading',
      spin: true,
    }
  }
  return {
    label: '已就绪',
    icon: 'ri-checkbox-circle-line',
    kind: 'saved',
    spin: false,
  }
})

let initTimer: ReturnType<typeof setTimeout> | undefined
let previewThrottleTimer: ReturnType<typeof setTimeout> | undefined
let lastPreviewExportAt = 0
let pendingPreviewExport:
  | { xml: string; timer: ReturnType<typeof setTimeout> }
  | null = null
let pendingDownloadExport:
  | {
      format: 'png' | 'svg'
      resolve: (data: string) => void
      reject: (cause: Error) => void
      timer: ReturnType<typeof setTimeout>
    }
  | null = null
let ownsShortcuts = false
let emittedReadyOnce = false
const MAX_DIAGNOSTIC_EVENTS = 20
let iframeLoaded = false
let receivedConfigure = false
let receivedInit = false
let receivedEvents: string[] = []
let lastPostError = ''

function resetLoadDiagnostics() {
  iframeLoaded = false
  receivedConfigure = false
  receivedInit = false
  receivedEvents = []
  lastPostError = ''
}

function recordDiagnosticEvent(entry: string) {
  if (receivedEvents.length < MAX_DIAGNOSTIC_EVENTS) {
    receivedEvents.push(entry)
  }
}

function logLoadDiagnostic(reason: 'timeout' | 'iframe-error') {
  console.warn('[WAO Draw.io] 编辑器加载异常诊断', {
    reason,
    iframeSrc: iframeSrc.value,
    pageOrigin: window.location.origin,
    iframeLoaded,
    receivedConfigure,
    receivedInit,
    receivedEvents: [...receivedEvents],
    ...(lastPostError ? { lastPostError } : {}),
  })
}

function resolvePostTargetOrigin(): string {
  const origin = window.location.origin
  return origin && origin !== 'null' ? origin : '*'
}

function isTrustedDrawioOrigin(eventOrigin: string): boolean {
  const expected = window.location.origin
  if (expected && expected !== 'null') {
    return eventOrigin === expected
  }
  return eventOrigin === 'null'
}

function clearInitTimer() {
  if (initTimer !== undefined) {
    clearTimeout(initTimer)
    initTimer = undefined
  }
}

function clearPendingPreviewExport() {
  if (pendingPreviewExport) {
    clearTimeout(pendingPreviewExport.timer)
    pendingPreviewExport = null
  }
}

function clearPreviewThrottle() {
  if (previewThrottleTimer !== undefined) {
    clearTimeout(previewThrottleTimer)
    previewThrottleTimer = undefined
  }
}

function startInitTimeout() {
  clearInitTimer()
  initTimer = setTimeout(() => {
    if (!iframeReady.value) {
      loadFailed.value = true
      logLoadDiagnostic('timeout')
      if (!emittedReadyOnce) {
        emittedReadyOnce = true
        emit('ready')
      }
    }
  }, INIT_TIMEOUT_MS)
}

function setCanvasFocus(focused: boolean) {
  const effectiveFocus =
    focused && !props.inactive && pageVisible.value && !importOpen.value && !versionsOpen.value
  if (ownsShortcuts === effectiveFocus) return
  ownsShortcuts = effectiveFocus
  window.waoDrawingFocus?.(effectiveFocus)
}

function postToDrawio(payload: Record<string, unknown>): boolean {
  const win = iframeRef.value?.contentWindow
  if (!win) return false
  try {
    win.postMessage(JSON.stringify(payload), resolvePostTargetOrigin())
    return true
  } catch (cause) {
    lastPostError = cause instanceof Error ? cause.message : String(cause)
    return false
  }
}

function emitEnvelopeChange(metadata?: DrawioMetadata) {
  const meta = metadata ?? extractDrawioMetadataSync(currentXml.value)
  currentStats.value = {
    nodeCount: meta.nodeCount,
    edgeCount: meta.edgeCount,
    pageCount: meta.pageCount,
  }
  currentExtractedText.value = meta.extractedText
  const nextScene = buildDrawioEnvelope({
    xml: currentXml.value,
    previewSvg: currentPreviewSvg.value,
    previewPng: currentPreviewPng.value,
    stats: currentStats.value,
    extractedText: currentExtractedText.value,
    viewBackgroundColor: currentBackground.value,
  })
  if (nextScene === lastEmittedScene) return
  lastEmittedScene = nextScene
  emit('change', nextScene)
}

function requestPreviewExport(immediate = false) {
  if (!iframeReady.value || loadFailed.value || pendingDownloadExport) return
  clearPreviewThrottle()
  const now = Date.now()
  const elapsed = now - lastPreviewExportAt
  if (!immediate && elapsed < PREVIEW_EXPORT_THROTTLE_MS) {
    previewThrottleTimer = setTimeout(
      () => requestPreviewExport(true),
      PREVIEW_EXPORT_THROTTLE_MS - elapsed,
    )
    return
  }
  if (pendingPreviewExport) return
  lastPreviewExportAt = Date.now()
  const xmlSnapshot = currentXml.value
  const timer = setTimeout(() => {
    // 1.5s 超时保护：绝不阻塞 XML 落盘与后续编辑
    if (pendingPreviewExport?.timer === timer) {
      pendingPreviewExport = null
    }
  }, PREVIEW_EXPORT_TIMEOUT_MS)
  pendingPreviewExport = { xml: xmlSnapshot, timer }
  const sent = postToDrawio({
    action: 'export',
    format: 'svg',
    border: 12,
    xml: xmlSnapshot,
  })
  if (!sent) clearPendingPreviewExport()
}

async function applyExportedPreviewSvg(rawData: string, sourceXml: string) {
  if (!rawData || sourceXml !== currentXml.value) return
  const rawSvg = /^data:image\/svg\+xml/i.test(rawData) ? decodeSvgDataUri(rawData) : rawData
  if (!rawSvg) return
  const cleanSvg = sanitizeDrawioPreviewSvg(rawSvg)
  if (cleanSvg) {
    if (cleanSvg !== currentPreviewSvg.value || currentPreviewPng.value) {
      currentPreviewSvg.value = cleanSvg
      currentPreviewPng.value = ''
      emitEnvelopeChange()
    }
    return
  }
  // SVG 体积超过 2 MB 阈值时自动降级为限尺寸 PNG
  try {
    const pngDataUrl = await rasterizeSvgToPngDataUrl(rawSvg, {
      maxDimension: 1400,
      background: currentBackground.value,
    })
    if (sourceXml !== currentXml.value) return
    if (pngDataUrl !== currentPreviewPng.value || currentPreviewSvg.value) {
      currentPreviewSvg.value = ''
      currentPreviewPng.value = pngDataUrl
      emitEnvelopeChange()
    }
  } catch {
    // 预览降级失败不影响 XML 数据
  }
}

function handleDrawioMessage(event: MessageEvent) {
  if (!iframeRef.value?.contentWindow) return
  if (event.source !== iframeRef.value.contentWindow) return
  if (!isTrustedDrawioOrigin(event.origin)) {
    recordDiagnosticEvent(`origin-mismatch:${event.origin}`)
    return
  }
  if (typeof event.data !== 'string' || !event.data.startsWith('{')) return

  let msg: Record<string, unknown>
  try {
    msg = JSON.parse(event.data) as Record<string, unknown>
  } catch {
    return
  }

  const evt = typeof msg.event === 'string' ? msg.event : ''
  if (evt) recordDiagnosticEvent(evt)
  if (evt === 'configure') {
    receivedConfigure = true
    postToDrawio({
      action: 'configure',
      config: {
        defaultFonts: [...DRAWIO_DEFAULT_FONTS],
        compressXml: false,
        dark: effective.value === 'dark',
      },
    })
    return
  }

  if (evt === 'init') {
    receivedInit = true
    clearInitTimer()
    iframeReady.value = true
    loadFailed.value = false
    postToDrawio({
      action: 'load',
      xml: currentXml.value,
      autosave: 1,
    })
    if (!emittedReadyOnce) {
      emittedReadyOnce = true
      emit('ready')
    }
    if (hasDiagramContent.value && !currentPreviewSvg.value && !currentPreviewPng.value) {
      requestPreviewExport(true)
    }
    return
  }

  if (evt === 'autosave') {
    const xml = typeof msg.xml === 'string' ? msg.xml : ''
    if (!xml) return
    if (sameDrawioXml(xml, currentXml.value)) return
    currentXml.value = xml
    emitEnvelopeChange()
    requestPreviewExport(false)
    return
  }

  if (evt === 'save') {
    const xml = typeof msg.xml === 'string' ? msg.xml : ''
    if (xml && !sameDrawioXml(xml, currentXml.value)) {
      currentXml.value = xml
      emitEnvelopeChange()
      requestPreviewExport(true)
    }
    emit('save')
    postToDrawio({ action: 'status', message: '', modified: false })
    return
  }

  if (evt === 'export') {
    const data = typeof msg.data === 'string' ? msg.data : ''
    if (pendingDownloadExport) {
      const pending = pendingDownloadExport
      pendingDownloadExport = null
      clearTimeout(pending.timer)
      if (data) pending.resolve(data)
      else pending.reject(new Error('导出数据为空'))
      return
    }
    if (pendingPreviewExport) {
      const { xml: sourceXml } = pendingPreviewExport
      clearPendingPreviewExport()
      if (data) void applyExportedPreviewSvg(data, sourceXml)
    }
  }
}

function safeDownloadFilename(ext: string): string {
  const base = (props.name || '未命名草图').replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').trim() || '未命名草图'
  return `${base}.${ext}`
}

function triggerBlobDownload(blob: Blob, ext: string) {
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = safeDownloadFilename(ext)
  document.body.appendChild(anchor)
  try {
    anchor.click()
  } finally {
    anchor.remove()
    window.setTimeout(() => URL.revokeObjectURL(url), 1000)
  }
}

function downloadXmlSource() {
  const blob = new Blob([currentXml.value], { type: 'application/xml;charset=utf-8' })
  triggerBlobDownload(blob, 'drawio')
}

async function requestIframeExport(format: 'png' | 'svg'): Promise<string> {
  if (!iframeReady.value || loadFailed.value) {
    throw new Error('编辑器尚未就绪')
  }
  if (pendingDownloadExport) {
    throw new Error('正在导出，请稍候')
  }
  clearPendingPreviewExport()
  return new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => {
      if (pendingDownloadExport?.timer === timer) {
        pendingDownloadExport = null
        reject(new Error('导出超时，请重试'))
      }
    }, DOWNLOAD_EXPORT_TIMEOUT_MS)
    pendingDownloadExport = { format, resolve, reject, timer }
    const sent = postToDrawio(
      format === 'png'
        ? { action: 'export', format: 'png', scale: 2, border: 16, xml: currentXml.value }
        : { action: 'export', format: 'svg', border: 16, xml: currentXml.value },
    )
    if (!sent) {
      clearTimeout(timer)
      pendingDownloadExport = null
      reject(new Error('无法连接画板编辑器'))
    }
  })
}

async function exportFile(format: 'png' | 'svg' | 'drawio'): Promise<void> {
  if (format === 'drawio') {
    downloadXmlSource()
    return
  }
  if (format === 'svg') {
    try {
      const data = await requestIframeExport('svg')
      const rawSvg = /^data:image\/svg\+xml/i.test(data) ? decodeSvgDataUri(data) : data
      const clean = sanitizeDrawioPreviewSvg(rawSvg) || rawSvg
      triggerBlobDownload(new Blob([clean], { type: 'image/svg+xml;charset=utf-8' }), 'svg')
      return
    } catch {
      if (currentPreviewSvg.value) {
        triggerBlobDownload(
          new Blob([currentPreviewSvg.value], { type: 'image/svg+xml;charset=utf-8' }),
          'svg',
        )
        return
      }
      throw new Error('当前画板暂无可导出的 SVG 内容')
    }
  }
  try {
    const data = await requestIframeExport('png')
    if (isSafePngDataUrl(data)) {
      triggerBlobDownload(dataUrlToBlob(data), 'png')
      return
    }
    throw new Error('PNG 数据格式异常')
  } catch {
    if (isSafePngDataUrl(currentPreviewPng.value)) {
      triggerBlobDownload(dataUrlToBlob(currentPreviewPng.value), 'png')
      return
    }
    if (currentPreviewSvg.value) {
      const blob = await rasterizeSvgToPngBlob(currentPreviewSvg.value, {
        maxDimension: 2400,
        background: currentBackground.value,
      })
      triggerBlobDownload(blob, 'png')
      return
    }
    throw new Error('当前画板暂无可导出的 PNG 内容')
  }
}

function openImportDialog(mode: 'paste' | 'file' = 'paste') {
  versionsOpen.value = false
  importMode.value = mode
  importOpen.value = true
  setCanvasFocus(false)
}

function handleImportConfirm(payload: { xml: string; metadata: DrawioMetadata }) {
  importOpen.value = false
  guideDismissed.value = true
  currentXml.value = payload.xml
  currentPreviewSvg.value = ''
  currentPreviewPng.value = ''
  if (iframeReady.value && !loadFailed.value) {
    postToDrawio({ action: 'load', xml: payload.xml, autosave: 1 })
  }
  emitEnvelopeChange(payload.metadata)
  requestPreviewExport(true)
}

function toggleVersionsMenu() {
  const next = !versionsOpen.value
  versionsOpen.value = next
  if (next) {
    setCanvasFocus(false)
    emit('load-versions')
  }
}

function handleRestoreVersion(version: DrawingFileVersion) {
  versionsOpen.value = false
  emit('restore-version', version)
}

function retryLoadIframe() {
  clearPendingPreviewExport()
  clearPreviewThrottle()
  resetLoadDiagnostics()
  iframeReady.value = false
  loadFailed.value = false
  reloadNonce.value++
  startInitTimeout()
}

function onIframeLoad() {
  iframeLoaded = true
}

function onIframeError() {
  clearInitTimer()
  loadFailed.value = true
  logLoadDiagnostic('iframe-error')
  if (!emittedReadyOnce) {
    emittedReadyOnce = true
    emit('ready')
  }
}

function startDrawingFromGuide() {
  guideDismissed.value = true
  iframeRef.value?.focus()
  setCanvasFocus(true)
}

function onWindowBlur() {
  if (document.activeElement === iframeRef.value) {
    setCanvasFocus(true)
  }
}

function onWindowFocus() {
  if (document.activeElement !== iframeRef.value) {
    setCanvasFocus(false)
  }
}

function onDocumentPointerDown(event: PointerEvent) {
  if (!versionsOpen.value) return
  const target = event.target as Node | null
  if (target && versionsPopoverRef.value?.contains(target)) return
  versionsOpen.value = false
}

function onParentKeydown(event: KeyboardEvent) {
  if (props.inactive || !pageVisible.value || containerRef.value?.closest('[inert]')) return
  if (event.key === 'Escape' && versionsOpen.value) {
    versionsOpen.value = false
    return
  }
  if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === 's') {
    event.preventDefault()
    event.stopImmediatePropagation()
    emit('save')
  }
}

function flush() {
  clearPreviewThrottle()
}

watch(
  () => props.sceneKey,
  () => {
    const parsed = parseDrawioEnvelope(props.sceneJson)
    currentXml.value = parsed?.xml ?? EMPTY_DRAWIO_XML
    currentPreviewSvg.value = parsed?.previewSvg ?? ''
    currentPreviewPng.value = parsed?.previewPng ?? ''
    currentBackground.value = parsed?.appState.viewBackgroundColor ?? '#ffffff'
    const fallbackMeta = extractDrawioMetadataSync(currentXml.value)
    currentStats.value = parsed?.stats ?? {
      nodeCount: fallbackMeta.nodeCount,
      edgeCount: fallbackMeta.edgeCount,
      pageCount: fallbackMeta.pageCount,
    }
    currentExtractedText.value = parsed?.extractedText ?? fallbackMeta.extractedText
    lastEmittedScene = props.sceneJson
    if (iframeReady.value && !loadFailed.value) {
      postToDrawio({ action: 'load', xml: currentXml.value, autosave: 1 })
    }
  },
)

watch(embedUrl, () => {
  clearPendingPreviewExport()
  clearPreviewThrottle()
  resetLoadDiagnostics()
  iframeReady.value = false
  loadFailed.value = false
  startInitTimeout()
})

watch([() => props.inactive, pageVisible, importOpen, versionsOpen], ([inactive, visible, imp, ver]) => {
  if (inactive || !visible || imp || ver) setCanvasFocus(false)
})

onMounted(() => {
  window.addEventListener('message', handleDrawioMessage)
  window.addEventListener('blur', onWindowBlur)
  window.addEventListener('focus', onWindowFocus)
  window.addEventListener('wao-flush-drawing', flush)
  window.addEventListener('keydown', onParentKeydown, true)
  document.addEventListener('pointerdown', onDocumentPointerDown)
  startInitTimeout()
})

onBeforeUnmount(() => {
  setCanvasFocus(false)
  clearInitTimer()
  clearPendingPreviewExport()
  clearPreviewThrottle()
  if (pendingDownloadExport) {
    clearTimeout(pendingDownloadExport.timer)
    pendingDownloadExport.reject(new Error('画板已关闭'))
    pendingDownloadExport = null
  }
  window.removeEventListener('message', handleDrawioMessage)
  window.removeEventListener('blur', onWindowBlur)
  window.removeEventListener('focus', onWindowFocus)
  window.removeEventListener('wao-flush-drawing', flush)
  window.removeEventListener('keydown', onParentKeydown, true)
  document.removeEventListener('pointerdown', onDocumentPointerDown)
})

defineExpose({
  exportFile,
  openImportDialog,
  flush,
})
</script>

<template>
  <div ref="containerRef" class="drawio-canvas-shell">
    <div class="drawio-topbar" data-wao-drawio-bar="true">
      <div class="topbar-status" :class="`status-${statusMeta.kind}`" role="status">
        <i :class="[statusMeta.icon, { spin: statusMeta.spin }]" aria-hidden="true" />
        <span>{{ statusMeta.label }}</span>
      </div>
      <div class="topbar-actions">
        <button
          type="button"
          class="topbar-btn"
          title="导入 .drawio / .xml / .drawio.svg 文件"
          @click="openImportDialog('file')"
        >
          <i class="ri-file-upload-line" aria-hidden="true" />
          <span>导入 .drawio</span>
        </button>
        <button
          type="button"
          class="topbar-btn"
          title="粘贴 AI 生成的 Draw.io XML"
          @click="openImportDialog('paste')"
        >
          <i class="ri-code-s-slash-line" aria-hidden="true" />
          <span>粘贴 XML</span>
        </button>
        <div ref="versionsPopoverRef" class="versions-anchor">
          <button
            type="button"
            class="topbar-btn"
            :aria-expanded="versionsOpen"
            aria-haspopup="dialog"
            title="查看最近三个历史版本"
            @click="toggleVersionsMenu"
          >
            <i :class="versionsLoading ? 'ri-loader-4-line spin' : 'ri-history-line'" aria-hidden="true" />
            <span>历史版本</span>
          </button>
          <div v-if="versionsOpen" class="versions-popover" role="dialog" aria-label="历史版本">
            <strong>最近三个有效版本 · 当前版本 {{ currentRevision }}</strong>
            <p v-if="versionsError" class="versions-error" role="alert">
              {{ versionsError }}
              <button type="button" class="inline-retry" @click="emit('load-versions')">重试</button>
            </p>
            <p v-else-if="versionsLoading && !versions.length" class="versions-empty">正在读取版本…</p>
            <p v-else-if="!versions.length" class="versions-empty">暂无历史版本</p>
            <button
              v-for="version in versions"
              :key="version.revision"
              type="button"
              class="version-row"
              :disabled="dirty || version.revision === currentRevision || restoringVersion !== null"
              @click="handleRestoreVersion(version)"
            >
              <span>版本 {{ version.revision }}</span>
              <small>{{ new Date(version.createdAt).toLocaleString('zh-CN') }}</small>
              <i v-if="restoringVersion === version.revision" class="ri-loader-4-line spin" aria-hidden="true" />
              <em v-else>{{ version.revision === currentRevision ? '当前' : '恢复' }}</em>
            </button>
          </div>
        </div>
      </div>
    </div>

    <div v-if="showGuideBar" class="drawio-guide-bar" role="region" aria-label="快速开始">
      <div class="guide-copy">
        <i class="ri-flow-chart" aria-hidden="true" />
        <span>空白 Draw.io 画板：可直接拖拽绘制，或导入文件 / 一键粘贴 AI 生成的 XML</span>
      </div>
      <div class="guide-actions">
        <button type="button" class="guide-btn" @click="startDrawingFromGuide">直接开始画</button>
        <button type="button" class="guide-btn" @click="openImportDialog('file')">导入文件</button>
        <button type="button" class="guide-btn primary" @click="openImportDialog('paste')">粘贴 AI XML</button>
        <button
          type="button"
          class="guide-close"
          aria-label="关闭引导提示"
          title="关闭引导提示"
          @click="guideDismissed = true"
        >
          <i class="ri-close-line" aria-hidden="true" />
        </button>
      </div>
    </div>

    <div class="drawio-stage" @pointerdown="setCanvasFocus(true)">
      <div v-if="loadFailed" class="drawio-fallback" role="alert">
        <div v-if="fallbackPreviewUrl" class="fallback-preview-box">
          <img
            class="fallback-preview-img"
            :src="fallbackPreviewUrl"
            :alt="`${name || 'Draw.io 画板'} 本地预览`"
            draggable="false"
          />
        </div>
        <div class="fallback-meta">
          <i class="ri-error-warning-line" aria-hidden="true" />
          <div class="fallback-text">
            <strong>Draw.io 编辑器加载超时或失败</strong>
            <p>已为你保留本地只读预览与完整 XML 数据，可下载源文件或重试加载编辑器。</p>
          </div>
          <div class="fallback-actions">
            <WaoButton @click="downloadXmlSource">
              <i class="ri-file-download-line" aria-hidden="true" />
              下载 .drawio 源文件
            </WaoButton>
            <WaoButton variant="primary" @click="retryLoadIframe">
              <i class="ri-refresh-line" aria-hidden="true" />
              重试加载
            </WaoButton>
          </div>
        </div>
      </div>

      <iframe
        v-else
        :key="reloadNonce"
        ref="iframeRef"
        class="drawio-iframe"
        :src="iframeSrc"
        data-wao-custom-undo="true"
        :title="`${name || 'Draw.io'} 画板编辑器`"
        @focus="setCanvasFocus(true)"
        @load="onIframeLoad"
        @error="onIframeError"
      />
    </div>

    <DrawioImportDialog
      v-if="importOpen"
      :initial-mode="importMode"
      :has-existing-content="hasDiagramContent"
      @close="importOpen = false"
      @import="handleImportConfirm"
    />
  </div>
</template>

<style scoped>
.drawio-canvas-shell {
  display: flex;
  flex-direction: column;
  width: 100%;
  height: 100%;
  min-width: 0;
  min-height: 0;
  background: var(--wao-bg-card);
  color: var(--wao-text);
}
.drawio-topbar {
  flex: 0 0 34px;
  height: 34px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--wao-space-1);
  padding: 0 10px;
  border-bottom: 1px solid var(--wao-line);
  background: var(--wao-bg-card);
  min-width: 0;
}
.topbar-status {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
  font-size: var(--wao-font-caption);
  color: var(--wao-text-3);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.topbar-status.status-saved {
  color: var(--wao-success-strong);
}
.topbar-status.status-dirty,
.topbar-status.status-saving,
.topbar-status.status-loading {
  color: var(--wao-primary-text);
}
.topbar-status.status-error,
.topbar-status.status-conflict {
  color: var(--wao-danger-strong);
}
.topbar-actions {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
}
.topbar-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 24px;
  padding: 0 8px;
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-card);
  color: var(--wao-text-2);
  font: inherit;
  font-size: var(--wao-font-caption);
  cursor: pointer;
  white-space: nowrap;
}
.topbar-btn:hover {
  background: var(--wao-bg-hover);
  color: var(--wao-text);
}
.versions-anchor {
  position: relative;
}
.versions-popover {
  position: absolute;
  top: calc(100% + 6px);
  right: 0;
  z-index: 40;
  width: 270px;
  display: grid;
  gap: 4px;
  padding: var(--wao-space-1);
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-card);
  background: var(--wao-bg-card);
  box-shadow: var(--wao-shadow-pop);
}
.versions-popover > strong {
  padding: 4px 6px;
  font-size: var(--wao-font-caption);
  font-weight: var(--wao-weight-heading);
  color: var(--wao-text-2);
}
.versions-empty,
.versions-error {
  margin: 0;
  padding: 6px;
  font-size: var(--wao-font-caption);
  color: var(--wao-text-3);
}
.versions-error {
  color: var(--wao-danger-strong);
}
.inline-retry {
  margin-left: 6px;
  border: 0;
  background: transparent;
  color: var(--wao-primary-text);
  font: inherit;
  cursor: pointer;
}
.version-row {
  display: grid;
  grid-template-columns: 1fr auto;
  gap: 2px 8px;
  padding: 6px;
  border: 0;
  border-radius: var(--wao-radius-control);
  background: transparent;
  color: var(--wao-text);
  font: inherit;
  text-align: left;
  cursor: pointer;
}
.version-row:hover:not(:disabled) {
  background: var(--wao-bg-hover);
}
.version-row:disabled {
  opacity: 0.6;
  cursor: default;
}
.version-row span {
  font-size: var(--wao-font-help);
  font-weight: var(--wao-weight-heading);
}
.version-row small {
  grid-column: 1;
  font-size: var(--wao-font-caption);
  color: var(--wao-text-3);
}
.version-row em,
.version-row i {
  grid-column: 2;
  grid-row: 1 / span 2;
  align-self: center;
  font-size: var(--wao-font-caption);
  font-style: normal;
  color: var(--wao-primary-text);
}

.drawio-guide-bar {
  flex: 0 0 auto;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--wao-space-1);
  padding: 6px 10px;
  border-bottom: 1px solid var(--wao-primary-line);
  background: var(--wao-primary-soft);
  color: var(--wao-primary-text);
  font-size: var(--wao-font-caption);
}
.guide-copy {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}
.guide-actions {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}
.guide-btn {
  height: 24px;
  padding: 0 8px;
  border: 1px solid var(--wao-primary-line);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-card);
  color: var(--wao-primary-text);
  font: inherit;
  font-size: var(--wao-font-caption);
  cursor: pointer;
}
.guide-btn:hover {
  background: var(--wao-bg-hover);
}
.guide-btn.primary {
  border-color: var(--wao-primary);
  background: var(--wao-primary);
  color: var(--wao-on-primary);
}
.guide-btn.primary:hover {
  background: var(--wao-primary-hover);
}
.guide-close {
  display: inline-grid;
  place-items: center;
  width: 24px;
  height: 24px;
  padding: 0;
  border: 0;
  border-radius: var(--wao-radius-control);
  background: transparent;
  color: var(--wao-primary-text);
  cursor: pointer;
}
.guide-close:hover {
  background: var(--wao-bg-card);
}

.drawio-stage {
  position: relative;
  flex: 1;
  min-width: 0;
  min-height: 0;
  display: flex;
  background: var(--wao-bg-page);
}
.drawio-iframe {
  display: block;
  width: 100%;
  height: 100%;
  border: 0;
  background: var(--wao-bg-page);
}
.drawio-fallback {
  flex: 1;
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: var(--wao-space-2);
  padding: var(--wao-space-3);
  overflow: auto;
}
.fallback-preview-box {
  width: min(760px, 100%);
  max-height: 60%;
  display: grid;
  place-items: center;
  padding: var(--wao-space-2);
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-card);
  background: var(--wao-bg-card);
  overflow: hidden;
}
.fallback-preview-img {
  display: block;
  max-width: 100%;
  max-height: 100%;
  object-fit: contain;
}
.fallback-meta {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: var(--wao-space-1);
  text-align: center;
  max-width: 480px;
}
.fallback-meta > i {
  font-size: var(--wao-font-stat);
  color: var(--wao-warning-strong);
}
.fallback-text strong {
  display: block;
  font-size: var(--wao-font-card-title);
  font-weight: var(--wao-weight-heading);
  color: var(--wao-text);
}
.fallback-text p {
  margin: 4px 0 0;
  font-size: var(--wao-font-help);
  color: var(--wao-text-3);
  line-height: 1.6;
}
.fallback-actions {
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  gap: var(--wao-space-1);
  margin-top: var(--wao-space-1);
}

.spin {
  display: inline-block;
  animation: drawioSpin 0.9s linear infinite;
}
@keyframes drawioSpin {
  to {
    transform: rotate(360deg);
  }
}
@media (prefers-reduced-motion: reduce) {
  .spin {
    animation: none;
  }
}
@media (pointer: coarse) {
  .topbar-btn,
  .guide-btn,
  .guide-close {
    min-height: 36px;
  }
}
</style>
