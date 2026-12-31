<script setup lang="ts">
import { describeError, friendlyErrorMessage } from '@/utils/friendlyError'
import { computed, defineAsyncComponent, inject, nextTick, onBeforeUnmount, onMounted, reactive, ref, useId, watch, type Ref } from 'vue'
import { onBeforeRouteLeave, onBeforeRouteUpdate, routerKey, routeLocationKey } from 'vue-router'
import {
  copyDrawing,
  createDrawing,
  createDrawingGroup,
  deleteDrawing,
  deleteDrawingGroup,
  fetchDrawing,
  fetchDrawingGroups,
  fetchDrawings,
  moveDrawing,
  renameDrawing,
  renameDrawingGroup,
  saveDrawingOrder,
  type DrawingEngine,
  type DrawingFile,
  type DrawingFileSummary,
  type DrawingGroup,
} from '@/api/drawings'
import { createEmptyDrawioScene } from '@/utils/drawioScene'
import { readDrawingSnapshot, writeDrawingSnapshot } from '@/utils/drawingDrafts'
import {
  getCachedDrawingPreview,
  invalidateDrawingPreview,
  parseDrawingPreview,
  setCachedDrawingPreview,
  type ParsedDrawingPreview,
} from '@/utils/drawingPreviewCache'
import { vScrollIndicator } from '@/utils/scrollbar'
import { absoluteTime, relativeTime } from '@/utils/time'
import { useNow } from '@/composables/now'
import { useContentTabClose } from '@/composables/contentTabClose'
import { usePageVisibility } from '@/composables/pageVisibility'
import { useSessionStore } from '@/stores/session'
import { useDataStore } from '@/stores/data'
import { useDrawingWindow } from '@/stores/drawingWindow'
import { useFloatingTabsStore } from '@/stores/floatingTabs'
import { useTabsStore } from '@/stores/tabs'
import { useKnowledgeTabsStore } from '@/stores/knowledgeTabs'
import {
  clearResumedKnowledgeTarget,
  forgetKnowledgeDrawing,
  isResumedKnowledgeDrawing,
  replaceKnowledgeDrawingId,
} from '@/utils/knowledgeResume'
import { moduleTab } from '@/config/nav'
import { desktopHost } from '@/utils/desktopHost'
import { drawingWorkspace } from '@/utils/drawingWorkspace'
import { useConfirmAction } from '@/composables/confirmAction'
import { toast } from '@/composables/toast'
import type { ContextAction } from '@/types/contextAction'
import DrawingCardPreview from '@/components/drawings/DrawingCardPreview.vue'
import DrawingWorkspaceTabs from '@/components/drawings/DrawingWorkspaceTabs.vue'
import { startDrawingDetach } from '@/components/drawings/detachDrawing'
import WaoButton from '@/components/ui/WaoButton.vue'
import WaoEmptyState from '@/components/ui/WaoEmptyState.vue'
import ContextActionMenu from '@/components/ui/ContextActionMenu.vue'
import ConfirmActionDialog from '@/components/ui/ConfirmActionDialog.vue'
import SettingsDialogShell from '@/components/ui/SettingsDialogShell.vue'
import KnowledgeCollectDialog from '@/components/knowledge/KnowledgeCollectDialog.vue'

const DrawingsView = defineAsyncComponent(() => import('./DrawingsView.vue'))
const DrawingPhotoDialog = defineAsyncComponent(() => import('@/components/drawings/DrawingPhotoDialog.vue'))

const props = withDefaults(defineProps<{
  detachedWindow?: boolean
  initialDrawingId?: string
  unifiedTabs?: boolean
}>(), {
  detachedWindow: false,
  initialDrawingId: '',
  unifiedTabs: false,
})

const session = useSessionStore()
const data = useDataStore()
const knowledgeTabs = useKnowledgeTabsStore()
const now = useNow(60_000)
const { confirmation, confirmAction, dismissConfirmation } = useConfirmAction()
const tabPanelId = `drawings-gallery-panel-${useId()}`
const drawingWindow = !props.detachedWindow && desktopHost()?.drawingWindow ? useDrawingWindow() : null
const localRoute = inject(routeLocationKey, null)
const localRouter = inject(routerKey, null)
const quickDrawing = inject<Ref<boolean> | null>('wao-quick-drawing', null)
const pageVisible = usePageVisibility()
const workspaceState = computed(() => drawingWorkspace(session.account?.accountId, session.userId))
const memberIdentity = () => session.userId ? `${session.account?.accountId ?? ''}:${session.userId}` : ''
let syncingRouteQuery = false

async function syncDrawingRouteQuery(drawingId: string | null) {
  if (!props.unifiedTabs || props.detachedWindow || !localRouter || !localRoute) return
  if (!pageVisible.value) return
  if (localRoute.path !== '/drawings') return
  const current = typeof localRoute.query.drawing === 'string' ? localRoute.query.drawing : ''
  const desired = drawingId || ''
  if (current === desired) return
  const nextQuery = { ...localRoute.query }
  if (desired) nextQuery.drawing = desired
  else delete nextQuery.drawing
  syncingRouteQuery = true
  try {
    await localRouter.replace({ path: '/drawings', query: nextQuery })
  } finally {
    syncingRouteQuery = false
  }
}

const files = ref<DrawingFileSummary[]>([])
const groups = ref<DrawingGroup[]>([])
const assignments = ref<Record<string, string>>({})
const order = ref<string[]>([])
const orderRevision = ref(0)
const orderSaving = ref(false)
const dragging = ref<{ kind: 'file' | 'group'; id: string } | null>(null)
const dropTarget = ref<{ kind: 'file' | 'group'; id: string; position: 'before' | 'after' | 'inside' } | null>(null)
const loading = ref(true)
const loadError = ref('')

const search = ref('')
const originFilter = ref<'all' | 'personal' | 'knowledge'>('all')
const selectedGroup = ref<string>('__all__')
const directoryOpen = ref(true)
const collapsedDirectoryGroups = reactive<Record<string, boolean>>({})

const openIds = ref<string[]>([])
const mountedEditorIds = ref<string[]>([])
const MAX_ALIVE_EDITORS = 6
const activeId = ref<string | null>(null)
const tabBusy = ref(false)
interface EmbeddedDrawingEditorHandle {
  flush?: () => Promise<number | void>
  ensureLocalDraft?: () => Promise<boolean>
  downloadDraft?: () => void
  inspectUnsaved?: () => { id: string; title: string; dirty: boolean; conflict: boolean; error: string; durable: boolean }
  openShareMenu?: (event: MouseEvent) => void
  openExportMenu?: (event: MouseEvent) => void
  toggleFullscreen?: () => void
  openMoreMenu?: (event: MouseEvent) => void
}
type UnsavedExitIntent = 'switch' | 'close-tab' | 'gallery' | 'dock' | 'leave'
interface UnsavedExitPrompt {
  drawingId: string
  title: string
  reason: string
  conflict: boolean
  intent: UnsavedExitIntent
  proceed: () => Promise<void> | void
}
const unsavedPrompt = ref<UnsavedExitPrompt | null>(null)
const unsavedPromptBusy = ref(false)
const unsavedPromptError = ref('')
let lastFlushError = ''
const editorRefs = new Map<string, EmbeddedDrawingEditorHandle>()
const editorMountKeys = new Map<string, string>()

function editorMountKey(id: string): string {
  let key = editorMountKeys.get(id)
  if (!key) {
    key = id
    editorMountKeys.set(id, key)
  }
  return key
}
const busy = ref(false)
const createMenuOpen = ref(false)
const createSplitRef = ref<HTMLElement | null>(null)
const photoOpen = ref(false)
const collectingFile = ref<DrawingFileSummary | null>(null)
const lightboxFile = ref<DrawingFileSummary | null>(null)
const lightboxZoom = ref(1)
const lightboxPan = reactive({ x: 0, y: 0 })
const lightboxDragging = ref(false)
let dragOrigin = { x: 0, y: 0, panX: 0, panY: 0 }
let pendingDetachId: string | undefined
let initialDrawingConsumed = false
let createMenuListenersBound = false
let lightboxKeyListenerBound = false

function setEditorRef(id: string, instance: unknown) {
  if (instance && typeof instance === 'object') {
    editorRefs.set(id, instance as EmbeddedDrawingEditorHandle)
  } else {
    editorRefs.delete(id)
  }
}

function activeEditor() {
  return activeId.value ? editorRefs.get(activeId.value) ?? null : null
}

function touchMountedEditor(id: string) {
  const next = mountedEditorIds.value.filter(item => item !== id)
  next.push(id)
  while (next.length > MAX_ALIVE_EDITORS) {
    const cleanIndex = next.findIndex(item => item !== id && !editorRefs.get(item)?.inspectUnsaved?.()?.dirty)
    if (cleanIndex >= 0) next.splice(cleanIndex, 1)
    else break
  }
  mountedEditorIds.value = next
}

function initialFileFor(id: string): DrawingFile | undefined {
  const file = files.value.find(item => item.id === id)
  const cached = previewMap[id]
  if (!file || !cached?.sceneJson || cached.revision !== file.revision) return undefined
  return { ...file, revision: cached.revision, sceneJson: cached.sceneJson }
}

const dialogMode = ref<'new-group' | 'rename-group' | 'rename-file' | null>(null)
const dialogTargetId = ref('')
const dialogName = ref('')
const dialogError = ref('')
const dialogSaving = ref(false)

const contextMenu = ref<InstanceType<typeof ContextActionMenu> | null>(null)

const previewMap = reactive<Record<string, ParsedDrawingPreview>>({})
const previewState = reactive<Record<string, 'idle' | 'loading' | 'loaded' | 'error'>>({})

let disposed = false
const activeNetworkFetches = new Set<string>()
const networkQueue: DrawingFileSummary[] = []
const activeHydrations = new Set<string>()
const MAX_CONCURRENT_NETWORK = 2
let previewAbort = new AbortController()
let observer: IntersectionObserver | null = null
const observedCards = new Map<Element, DrawingFileSummary>()

const snapshotScope = computed(() => JSON.stringify([session.account?.accountId, session.userId]))

function storePreview(file: DrawingFileSummary, sceneJson: string) {
  const parsed = setCachedDrawingPreview(snapshotScope.value, file.id, parseDrawingPreview(sceneJson, file.revision))
  previewMap[file.id] = parsed
  previewState[file.id] = 'loaded'
}

function hydrateFromMemory(list: DrawingFileSummary[]) {
  const scope = snapshotScope.value
  for (const file of list) {
    const hit = getCachedDrawingPreview(scope, file.id, file.revision)
    if (hit) {
      previewMap[file.id] = hit
      previewState[file.id] = 'loaded'
    }
  }
}

function enqueuePreview(file: DrawingFileSummary, priority = false) {
  if (disposed) return
  const scope = snapshotScope.value
  const mem = getCachedDrawingPreview(scope, file.id, file.revision)
  if (mem) {
    previewMap[file.id] = mem
    previewState[file.id] = 'loaded'
    return
  }
  if (previewMap[file.id]?.revision === file.revision && previewState[file.id] === 'loaded') return
  if (activeHydrations.has(file.id) || activeNetworkFetches.has(file.id)) return
  if (networkQueue.some(item => item.id === file.id)) return
  // 先走本地 IndexedDB 缓存（毫秒级并行读取，不占网络并发额度）；未命中或版本更新时才排队走网络。
  activeHydrations.add(file.id)
  previewState[file.id] = 'loading'
  void readDrawingSnapshot(scope, file.id)
    .catch(() => undefined)
    .then(cached => {
      activeHydrations.delete(file.id)
      if (disposed) return
      if (cached && cached.revision === file.revision && cached.sceneJson) {
        storePreview(file, cached.sceneJson)
        return
      }
      if (activeNetworkFetches.has(file.id) || networkQueue.some(item => item.id === file.id)) return
      if (priority) networkQueue.unshift(file)
      else networkQueue.push(file)
      void drainNetworkQueue()
    })
}

async function drainNetworkQueue() {
  while (!disposed && activeNetworkFetches.size < MAX_CONCURRENT_NETWORK && networkQueue.length) {
    const next = networkQueue.shift()!
    if (previewMap[next.id]?.revision === next.revision && previewState[next.id] === 'loaded') continue
    activeNetworkFetches.add(next.id)
    previewState[next.id] = 'loading'
    void fetchSinglePreview(next).finally(() => {
      activeNetworkFetches.delete(next.id)
      void drainNetworkQueue()
    })
  }
}

async function fetchSinglePreview(file: DrawingFileSummary) {
  const scope = snapshotScope.value
  try {
    const fetched = await fetchDrawing(file.id, previewAbort.signal)
    if (disposed) return
    const current = files.value.find(item => item.id === fetched.id) ?? file
    if (fetched.revision < current.revision) return
    const updatedFile: DrawingFileSummary = {
      ...current,
      title: fetched.title,
      engine: fetched.engine ?? current.engine,
      revision: fetched.revision,
      updatedAt: fetched.updatedAt,
      kbId: fetched.kbId ?? current.kbId,
      docId: fetched.docId ?? current.docId,
    }
    const shouldUpdateFile = fetched.revision > current.revision
      || fetched.title !== current.title
      || fetched.updatedAt !== current.updatedAt
      || (fetched.engine ?? current.engine) !== current.engine
      || (fetched.kbId ?? current.kbId) !== current.kbId
      || (fetched.docId ?? current.docId) !== current.docId
    if (shouldUpdateFile) {
      files.value = files.value.map(item => item.id === fetched.id && fetched.revision >= item.revision ? updatedFile : item)
    }
    storePreview(updatedFile, fetched.sceneJson)
    // 持久化写入本地 IndexedDB 快照，下次进入或重启应用直接命中本地缓存，不再重复拉取。
    void writeDrawingSnapshot(scope, fetched).catch(() => undefined)
  } catch {
    if (!disposed) previewState[file.id] = 'error'
  }
}

function handleEditorSynced(file: DrawingFile) {
  if (disposed) return
  files.value = files.value.map(item => item.id === file.id
    ? {
        ...item,
        title: file.title,
        engine: file.engine ?? item.engine,
        revision: file.revision,
        updatedAt: file.updatedAt,
        kbId: file.kbId ?? item.kbId,
        docId: file.docId ?? item.docId,
      }
    : item)
  storePreview(file, file.sceneJson)
  if (props.unifiedTabs && !props.detachedWindow) {
    knowledgeTabs.updateDrawingMeta(file.id, {
      title: file.title || '未命名草图',
      engine: isDrawioFile(file) ? 'drawio' : 'excalidraw',
    })
  }
  void writeDrawingSnapshot(snapshotScope.value, file).catch(() => undefined)
}

function registerCardElement(file: DrawingFileSummary, el: Element | null) {
  if (!observer && typeof IntersectionObserver !== 'undefined') {
    observer = new IntersectionObserver(entries => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue
        const item = observedCards.get(entry.target)
        if (item) enqueuePreview(item)
      }
    }, { rootMargin: '220px 0px' })
  }
  if (!el) return
  observedCards.set(el, file)
  if (observer) observer.observe(el)
  else enqueuePreview(file)
}

function fileGroupId(fileId: string): string {
  const assigned = assignments.value[fileId]
  return assigned && groups.value.some(g => g.id === assigned) ? assigned : ''
}

function fileGroupName(fileId: string): string {
  const gid = fileGroupId(fileId)
  return gid ? groups.value.find(g => g.id === gid)?.name || '未分组' : '未分组'
}

function fileSourceLabel(file: DrawingFileSummary): string {
  return file.kbId ? data.kbById(file.kbId)?.name || '知识库' : '个人草图'
}

function isDrawioFile(file: DrawingFileSummary): boolean {
  return file.engine === 'drawio' || previewMap[file.id]?.engine === 'drawio'
}

function searchHitSnippet(file: DrawingFileSummary): string {
  const q = search.value.trim().toLocaleLowerCase()
  if (!q) return ''
  const preview = previewMap[file.id]
  const pool = preview?.searchableText?.length ? preview.searchableText : (preview?.keywords ?? [])
  const hits = pool.filter(item => item.toLocaleLowerCase().includes(q))
  return hits.slice(0, 3).join(' · ')
}

async function openKnowledgeSource(file: DrawingFileSummary) {
  if (!file.kbId || !localRouter) return
  const query: Record<string, string> = { kb: file.kbId }
  if (file.docId) {
    query.doc = file.docId
    query.locate = '1'
  }
  await localRouter.push({ path: '/knowledge', query })
}

function closeCreateMenu() {
  createMenuOpen.value = false
}

function toggleCreateMenu() {
  if (busy.value) return
  createMenuOpen.value = !createMenuOpen.value
}

function onCreateMenuPointerDown(event: PointerEvent) {
  if (!createMenuOpen.value) return
  const target = event.target as Node | null
  if (target && createSplitRef.value?.contains(target)) return
  closeCreateMenu()
}

function onCreateMenuKeydown(event: KeyboardEvent) {
  if (!createMenuOpen.value) return
  if (event.key === 'Escape') {
    event.preventDefault()
    event.stopPropagation()
    closeCreateMenu()
  }
}

function bindCreateMenuListeners() {
  if (createMenuListenersBound) return
  createMenuListenersBound = true
  document.addEventListener('pointerdown', onCreateMenuPointerDown, true)
  window.addEventListener('keydown', onCreateMenuKeydown, true)
}

function unbindCreateMenuListeners() {
  if (!createMenuListenersBound) return
  createMenuListenersBound = false
  document.removeEventListener('pointerdown', onCreateMenuPointerDown, true)
  window.removeEventListener('keydown', onCreateMenuKeydown, true)
}

watch(createMenuOpen, open => {
  if (open) bindCreateMenuListeners()
  else unbindCreateMenuListeners()
})

const originScopedFiles = computed(() => files.value.filter(file => {
  if (originFilter.value === 'personal') return !file.kbId
  if (originFilter.value === 'knowledge') return !!file.kbId
  return true
}))

const groupStats = computed(() => {
  const counts = new Map<string, number>()
  for (const file of originScopedFiles.value) {
    const gid = fileGroupId(file.id)
    counts.set(gid, (counts.get(gid) ?? 0) + 1)
  }
  const named = groups.value
    .map(group => ({ id: group.id, name: group.name, count: counts.get(group.id) ?? 0, custom: true }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'zh-CN'))
  const ungroupedCount = counts.get('') ?? 0
  return [
    ...named,
    { id: '', name: '未分组', count: ungroupedCount, custom: false },
  ]
})

const filteredFiles = computed(() => {
  const q = search.value.trim().toLocaleLowerCase()
  const list = originScopedFiles.value.filter(file => {
    if (selectedGroup.value !== '__all__' && fileGroupId(file.id) !== selectedGroup.value) return false
    if (!q) return true
    const titleMatch = (file.title || '未命名草图').toLocaleLowerCase().includes(q)
    const groupMatch = fileGroupName(file.id).toLocaleLowerCase().includes(q)
    const sourceMatch = fileSourceLabel(file).toLocaleLowerCase().includes(q)
    const preview = previewMap[file.id]
    const textPool = preview?.searchableText?.length ? preview.searchableText : (preview?.keywords ?? [])
    const keywordMatch = textPool.some(k => k.toLocaleLowerCase().includes(q))
    return titleMatch || groupMatch || sourceMatch || keywordMatch
  })
  return list.slice().sort((a, b) => (Date.parse(b.updatedAt) || 0) - (Date.parse(a.updatedAt) || 0))
})

function compareByManualOrder(prefix: 'g' | 'f', a: { id: string; updatedAt?: string; name?: string }, b: { id: string; updatedAt?: string; name?: string }) {
  const ai = order.value.indexOf(`${prefix}:${a.id}`)
  const bi = order.value.indexOf(`${prefix}:${b.id}`)
  if (ai >= 0 && bi >= 0) return ai - bi
  if (ai >= 0) return -1
  if (bi >= 0) return 1
  if (prefix === 'f') return (Date.parse(b.updatedAt ?? '') || 0) - (Date.parse(a.updatedAt ?? '') || 0)
  return (a.name ?? '').localeCompare(b.name ?? '', 'zh-CN')
}

function allOrderKeys(): string[] {
  const sortedGroups = groups.value.slice().sort((a, b) => compareByManualOrder('g', a, b)).map(g => `g:${g.id}`)
  const sortedFiles = files.value.slice().sort((a, b) => compareByManualOrder('f', a, b)).map(f => `f:${f.id}`)
  return [...sortedGroups, ...sortedFiles]
}

async function persistReorder(dragKey: string, targetKey: string, after: boolean) {
  if (orderSaving.value || dragKey === targetKey) return
  const keys = allOrderKeys().filter(item => item !== dragKey)
  const index = keys.indexOf(targetKey)
  if (index < 0) return
  keys.splice(index + (after ? 1 : 0), 0, dragKey)
  const previousOrder = order.value
  order.value = keys
  orderSaving.value = true
  try {
    const nextRev = await saveDrawingOrder(keys, orderRevision.value)
    orderRevision.value = nextRev
  } catch {
    order.value = previousOrder
    toast('目录排序保存失败，正在同步最新顺序', 'ri-error-warning-line')
    void loadAll()
  } finally {
    orderSaving.value = false
  }
}

function onRailDragStart(event: DragEvent, kind: 'file' | 'group', id: string) {
  if (orderSaving.value || search.value.trim()) {
    event.preventDefault()
    return
  }
  dragging.value = { kind, id }
  event.dataTransfer?.setData('text/plain', `${kind}:${id}`)
  if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move'
}

function onRailDragOver(event: DragEvent, kind: 'file' | 'group', id: string) {
  const active = dragging.value
  if (!active || (active.kind === kind && active.id === id)) return
  // 分组不能拖进单个画板里
  if (active.kind === 'group' && kind === 'file') return
  // 未分组虚拟项不能参与分组间排序，仅接受画板移入
  if (active.kind === 'group' && !id) return
  event.preventDefault()
  if (event.dataTransfer) event.dataTransfer.dropEffect = 'move'
  if (active.kind === 'file' && kind === 'group') {
    dropTarget.value = { kind, id, position: 'inside' }
    return
  }
  const rect = (event.currentTarget as HTMLElement).getBoundingClientRect()
  const position = event.clientY > rect.top + rect.height / 2 ? 'after' : 'before'
  dropTarget.value = { kind, id, position }
}

function clearRailDrag() {
  dragging.value = null
  dropTarget.value = null
}

async function onRailDrop(event: DragEvent, targetKind: 'file' | 'group', targetId: string) {
  event.preventDefault()
  const active = dragging.value
  const currentDrop = dropTarget.value
  clearRailDrag()
  if (!active || (active.kind === targetKind && active.id === targetId)) return

  if (active.kind === 'group' && targetKind === 'group' && targetId) {
    await persistReorder(`g:${active.id}`, `g:${targetId}`, currentDrop?.position === 'after')
    return
  }

  if (active.kind === 'file') {
    const file = files.value.find(item => item.id === active.id)
    if (!file) return
    if (targetKind === 'group') {
      const targetGroupId = targetId || null
      if ((fileGroupId(file.id) || null) !== targetGroupId) {
        await handleMoveGroup(file, targetGroupId)
      }
      const firstInGroup = directoryGroups.value.find(g => g.id === targetId)?.files.find(f => f.id !== file.id)
      if (firstInGroup) await persistReorder(`f:${file.id}`, `f:${firstInGroup.id}`, false)
      return
    }
    if (targetKind === 'file') {
      const targetGroup = fileGroupId(targetId)
      if (fileGroupId(file.id) !== targetGroup) {
        await handleMoveGroup(file, targetGroup || null)
      }
      await persistReorder(`f:${file.id}`, `f:${targetId}`, currentDrop?.position === 'after')
    }
  }
}

const directoryGroups = computed(() => {
  const q = search.value.trim().toLocaleLowerCase()
  const counts = new Map<string, number>()
  for (const file of originScopedFiles.value) {
    const gid = fileGroupId(file.id)
    counts.set(gid, (counts.get(gid) ?? 0) + 1)
  }
  const ordered = [
    ...groups.value
      .slice()
      .sort((a, b) => compareByManualOrder('g', a, b))
      .map(group => ({ id: group.id, name: group.name, count: counts.get(group.id) ?? 0, custom: true })),
    { id: '', name: '未分组', count: counts.get('') ?? 0, custom: false },
  ]
  return ordered
    .map(group => ({
      ...group,
      files: originScopedFiles.value
        .filter(file => fileGroupId(file.id) === group.id)
        .filter(file => !q || (file.title || '未命名草图').toLocaleLowerCase().includes(q) || group.name.toLocaleLowerCase().includes(q))
        .sort((a, b) => compareByManualOrder('f', a, b)),
    }))
    .filter(group => !q || group.files.length > 0)
})

const activeFile = computed(() => files.value.find(file => file.id === activeId.value) ?? null)
const openTabs = computed(() => openIds.value
  .map(id => files.value.find(file => file.id === id))
  .filter((file): file is DrawingFileSummary => !!file)
  .map(file => ({
    id: file.id,
    title: file.title || '未命名草图',
    icon: isDrawioFile(file) ? 'ri-flow-chart' : undefined,
  })))

function persistOpenTabs() {
  workspaceState.value.write(openIds.value, activeId.value || '')
}

function promptTitleFor(intent: UnsavedExitIntent) {
  if (intent === 'dock') return '画板尚未保存，是否收回主窗口？'
  if (intent === 'close-tab') return '画板尚未保存，是否关闭页签？'
  if (intent === 'leave') return '画板尚未保存，是否离开草图页面？'
  return '画板尚未保存，是否离开当前画板？'
}

function promptActionLabel(intent: UnsavedExitIntent) {
  if (intent === 'dock') return '收回'
  if (intent === 'close-tab') return '关闭'
  return '离开'
}

function openUnsavedPrompt(
  intent: UnsavedExitIntent,
  reason: string,
  proceed: () => Promise<void> | void,
  targetId?: string,
) {
  const id = targetId || activeId.value
  if (!id) return false
  const editor = editorRefs.get(id)
  const inspected = editor?.inspectUnsaved?.()
  const file = files.value.find(item => item.id === id)
  const effectiveReason = inspected?.error || reason || '当前画板尚未保存'
  const conflict =
    inspected?.conflict ?? /版本冲突|内容已修改|其它页面|其他页面/.test(effectiveReason)
  unsavedPromptError.value = ''
  unsavedPrompt.value = {
    drawingId: id,
    title: inspected?.title || file?.title || '未命名草图',
    reason: effectiveReason,
    conflict,
    intent,
    proceed,
  }
  return true
}

function dismissUnsavedPrompt() {
  if (unsavedPromptBusy.value) return
  unsavedPrompt.value = null
  unsavedPromptError.value = ''
}

function exportUnsavedBackup() {
  const prompt = unsavedPrompt.value
  if (!prompt) return
  const editor = editorRefs.get(prompt.drawingId)
  if (editor?.downloadDraft) {
    editor.downloadDraft()
    toast('已触发草稿源文件导出，请核对下载目录', 'ri-download-2-line')
    return
  }
  unsavedPromptError.value = '当前编辑器暂不支持直接导出，请在画布内全选复制后处理。'
}

async function ensureAllLocalDrafts(skipId?: string): Promise<boolean> {
  let allDurable = true
  for (const id of mountedEditorIds.value) {
    if (id === skipId) continue
    const editor = editorRefs.get(id)
    if (editor?.ensureLocalDraft) {
      const ok = await editor.ensureLocalDraft().catch(() => false)
      if (!ok) allDurable = false
    }
  }
  return allDurable
}

async function keepDraftAndProceed() {
  const prompt = unsavedPrompt.value
  if (!prompt || unsavedPromptBusy.value) return
  unsavedPromptBusy.value = true
  unsavedPromptError.value = ''
  try {
    const editor = editorRefs.get(prompt.drawingId)
    const durable = editor?.ensureLocalDraft ? await editor.ensureLocalDraft() : true
    if (!durable) {
      unsavedPromptError.value = '本机草稿未能写入，请先点击「导出备份」或复制画布内容后再离开。'
      return
    }
    if (prompt.intent === 'dock') {
      await ensureAllLocalDrafts(prompt.drawingId)
      persistOpenTabs()
    }
    unsavedPrompt.value = null
    await prompt.proceed()
  } finally {
    unsavedPromptBusy.value = false
  }
}

async function retryUnsavedPrompt() {
  const prompt = unsavedPrompt.value
  if (!prompt || unsavedPromptBusy.value) return
  unsavedPromptBusy.value = true
  unsavedPromptError.value = ''
  try {
    const editor = editorRefs.get(prompt.drawingId)
    if (editor?.flush) await editor.flush()
    unsavedPrompt.value = null
    await prompt.proceed()
  } catch (cause) {
    const msg = friendlyErrorMessage(cause, '当前画板尚未完成保存，请稍后重试')
    const inspected = editorRefs.get(prompt.drawingId)?.inspectUnsaved?.()
    if (unsavedPrompt.value) {
      unsavedPrompt.value = {
        ...unsavedPrompt.value,
        reason: inspected?.error || msg,
        conflict: inspected?.conflict ?? /版本冲突|内容已修改|其它页面|其他页面/.test(msg),
      }
    }
    unsavedPromptError.value = msg
  } finally {
    unsavedPromptBusy.value = false
  }
}

async function flushCurrentEditor(): Promise<{ ok: boolean; error?: string }> {
  const id = activeId.value
  const currentEditor = id ? editorRefs.get(id) : undefined
  if (!id || !currentEditor?.flush) return { ok: true }
  try {
    await currentEditor.flush()
    lastFlushError = ''
    return { ok: true }
  } catch (cause) {
    const msg = friendlyErrorMessage(cause, '当前画板尚未完成保存，请稍后重试')
    lastFlushError = msg
    return { ok: false, error: msg }
  }
}

async function refreshDrawingPreviewAfterLeave(leavingId: string | null) {
  if (!leavingId) return
  try {
    const list = await fetchDrawings()
    if (disposed) return
    files.value = list
    const refreshed = list.find(item => item.id === leavingId)
    if (refreshed && previewMap[leavingId]?.revision !== refreshed.revision) {
      invalidateDrawingPreview(snapshotScope.value, leavingId)
      delete previewMap[leavingId]
      previewState[leavingId] = 'idle'
      enqueuePreview(refreshed, true)
    }
  } catch { /* 静默刷新，不阻塞画板墙切换 */ }
}

async function loadAll() {
  loading.value = true
  loadError.value = ''
  try {
    const [list, groupIndex] = await Promise.all([fetchDrawings(), fetchDrawingGroups()])
    if (disposed) return
    files.value = list
    groups.value = groupIndex.groups
    assignments.value = Object.fromEntries(groupIndex.assignments.map(item => [item.fileId, item.groupId]))
    order.value = groupIndex.order?.slice() ?? []
    orderRevision.value = groupIndex.revision ?? 0
    if (props.unifiedTabs && !props.detachedWindow) {
      knowledgeTabs.reconcileDrawings(list)
    }
    const savedWorkspace = workspaceState.value.read()
    const unifiedDrawingIds = props.unifiedTabs && !props.detachedWindow ? knowledgeTabs.drawingIds : []
    // 恢复上次未关闭的画板页签（首次加载时过滤已删除项）
    if (!openIds.value.length) {
      const seedIds = [...new Set([...unifiedDrawingIds, ...savedWorkspace.ids])]
      const restored = seedIds.filter(id => list.some(item => item.id === id))
      if (restored.length) openIds.value = restored
    } else {
      openIds.value = openIds.value.filter(id => list.some(item => item.id === id))
    }
    const routeDrawing = typeof localRoute?.query.drawing === 'string' ? localRoute.query.drawing : ''
    if (props.unifiedTabs && !props.detachedWindow && routeDrawing) {
      const idKey = memberIdentity()
      const exists = list.some(item => item.id === routeDrawing)
      if (!exists && idKey && isResumedKnowledgeDrawing(idKey, routeDrawing)) {
        forgetKnowledgeDrawing(idKey, routeDrawing)
        knowledgeTabs.removeDrawingTab(routeDrawing)
        await localRouter?.replace('/notes')
        return
      }
      if (exists && idKey && isResumedKnowledgeDrawing(idKey, routeDrawing)) {
        clearResumedKnowledgeTarget(idKey)
      }
    }
    const requested = props.initialDrawingId
      || routeDrawing
      || (!props.detachedWindow && !props.unifiedTabs && !savedWorkspace.explicitEmpty ? savedWorkspace.active : '')
    if (!initialDrawingConsumed && requested && !activeId.value) {
      initialDrawingConsumed = true
      const match = list.find(item => item.id === requested)
      if (match) {
        if (!openIds.value.includes(match.id)) openIds.value = [...openIds.value, match.id]
        touchMountedEditor(match.id)
        activeId.value = match.id
        if (props.unifiedTabs && !props.detachedWindow) {
          knowledgeTabs.openDrawingTab({
            id: match.id,
            title: match.title || '未命名草图',
            engine: isDrawioFile(match) ? 'drawio' : 'excalidraw',
          })
        }
        if (props.detachedWindow) persistOpenTabs()
      }
    }
    hydrateFromMemory(list)
    // 预热首屏 9 张可见卡片缩略图（优先命中本地缓存）。
    for (const file of list.slice(0, 9)) enqueuePreview(file)
  } catch (cause) {
    if (!disposed) loadError.value = friendlyErrorMessage(cause, '加载草图列表失败，请重试')
  } finally {
    if (!disposed) loading.value = false
  }
}

async function finishOpenDrawing(file: DrawingFileSummary, leavingId: string | null) {
  // 若目标画板尚未加载到内存，尝试秒读本地 IndexedDB 快照以便编辑器 0ms 渲染
  if (!previewMap[file.id]) {
    const cached = await readDrawingSnapshot(snapshotScope.value, file.id).catch(() => undefined)
    if (cached && cached.revision === file.revision && cached.sceneJson) {
      storePreview(file, cached.sceneJson)
    }
  }
  if (!openIds.value.includes(file.id)) openIds.value = [...openIds.value, file.id]
  touchMountedEditor(file.id)
  activeId.value = file.id
  persistOpenTabs()
  if (props.unifiedTabs && !props.detachedWindow) {
    knowledgeTabs.openDrawingTab({
      id: file.id,
      title: file.title || '未命名草图',
      engine: isDrawioFile(file) ? 'drawio' : 'excalidraw',
    })
    await syncDrawingRouteQuery(file.id)
  }
  if (leavingId) void refreshDrawingPreviewAfterLeave(leavingId)
}

async function openDrawing(file: DrawingFileSummary) {
  if (tabBusy.value) return
  lightboxFile.value = null
  if (activeId.value === file.id) return
  const leavingId = activeId.value
  if (leavingId) {
    tabBusy.value = true
    let result: { ok: boolean; error?: string }
    try {
      result = await flushCurrentEditor()
    } finally {
      tabBusy.value = false
    }
    if (!result.ok) {
      openUnsavedPrompt('switch', result.error || '', () => finishOpenDrawing(file, leavingId))
      return
    }
    unsavedPrompt.value = null
  }
  await finishOpenDrawing(file, leavingId)
}

async function selectTab(id: string) {
  const target = files.value.find(item => item.id === id)
  if (target) await openDrawing(target)
}

async function finishCloseTab(
  id: string,
  index: number,
  closingActive: boolean,
  onAfterClose?: () => Promise<void> | void,
) {
  const nextIds = openIds.value.filter(item => item !== id)
  openIds.value = nextIds
  mountedEditorIds.value = mountedEditorIds.value.filter(item => item !== id)
  editorRefs.delete(id)
  if (props.unifiedTabs && !props.detachedWindow) {
    knowledgeTabs.removeDrawingTab(id)
    if (closingActive) {
      activeId.value = null
      persistOpenTabs()
      void refreshDrawingPreviewAfterLeave(id)
      if (onAfterClose) {
        await onAfterClose()
      } else {
        await syncDrawingRouteQuery(null)
      }
      return
    }
    persistOpenTabs()
    if (onAfterClose) await onAfterClose()
    return
  }
  if (closingActive) {
    const neighborId = nextIds[Math.min(index, nextIds.length - 1)] ?? null
    if (neighborId) touchMountedEditor(neighborId)
    activeId.value = neighborId
    void refreshDrawingPreviewAfterLeave(id)
  }
  persistOpenTabs()
}

async function closeTab(id: string, onAfterClose?: () => Promise<void> | void): Promise<boolean> {
  if (tabBusy.value) return false
  const index = openIds.value.indexOf(id)
  const closingActive = activeId.value === id
  if (index < 0 && !closingActive) {
    if (props.unifiedTabs && !props.detachedWindow) {
      knowledgeTabs.removeDrawingTab(id)
      if (onAfterClose) await onAfterClose()
      return true
    }
    return false
  }
  const targetEditor = editorRefs.get(id)
  const needsFlush = closingActive || Boolean(targetEditor?.inspectUnsaved?.()?.dirty)
  if (needsFlush && targetEditor?.flush) {
    tabBusy.value = true
    let ok = true
    let error = ''
    try {
      await targetEditor.flush()
      lastFlushError = ''
    } catch (cause) {
      ok = false
      error = cause instanceof Error ? cause.message : '当前画板尚未完成保存，请稍后重试'
      lastFlushError = error
    } finally {
      tabBusy.value = false
    }
    if (!ok) {
      openUnsavedPrompt('close-tab', error, () => finishCloseTab(id, Math.max(0, index), closingActive, onAfterClose), id)
      return false
    }
    unsavedPrompt.value = null
  }
  await finishCloseTab(id, Math.max(0, index), closingActive, onAfterClose)
  return true
}

function finishBackToGallery(leavingId: string) {
  activeId.value = null
  persistOpenTabs()
  if (props.unifiedTabs && !props.detachedWindow) {
    void syncDrawingRouteQuery(null)
  }
  void refreshDrawingPreviewAfterLeave(leavingId)
}

async function backToGallery() {
  if (tabBusy.value || !activeId.value) return
  const leavingId = activeId.value
  tabBusy.value = true
  let result: { ok: boolean; error?: string }
  try {
    result = await flushCurrentEditor()
  } finally {
    tabBusy.value = false
  }
  if (!result.ok) {
    openUnsavedPrompt('gallery', result.error || '', () => finishBackToGallery(leavingId))
    return
  }
  unsavedPrompt.value = null
  finishBackToGallery(leavingId)
}

async function detachDrawing(targetId?: string, options?: { floating?: boolean }) {
  if (tabBusy.value) return
  if (drawingWindow) {
    if (drawingWindow.moving) return
    pendingDetachId = targetId || activeId.value || openIds.value[0] || undefined
    await drawingWindow
      .open(pendingDetachId, {
        ...(options?.floating !== undefined ? { floating: options.floating } : {}),
        revealOnFailure: true,
      })
      .catch(() => {})
    pendingDetachId = undefined
    return
  }
  if (targetId && targetId !== activeId.value) {
    const match = files.value.find(item => item.id === targetId)
    if (match) {
      await openDrawing(match)
      if (activeId.value !== targetId) return
    }
  }
  const tabs = useTabsStore()
  const floating = useFloatingTabsStore()
  tabs.ensureBackground(moduleTab('drawings'))
  floating.float('drawings')
}

async function floatDrawing(file: DrawingFileSummary) {
  lightboxFile.value = null
  await detachDrawing(file.id, { floating: true })
}

function dockDetachedWindow() {
  window.dispatchEvent(new Event('wao-dock-drawings'))
}

function closeActiveDrawing(): boolean {
  if (unsavedPromptBusy.value) return true
  if (!activeId.value) return false
  void closeTab(activeId.value)
  return true
}

if (!props.detachedWindow && !props.unifiedTabs) useContentTabClose(closeActiveDrawing)

let bypassRouteLeave = false
let bypassRouteUpdate = false
if (!props.detachedWindow && props.unifiedTabs && localRouter) {
  onBeforeRouteUpdate(async to => {
    if (syncingRouteQuery || bypassRouteUpdate || to.path !== '/drawings') return true
    const currentId = activeId.value
    const nextId = typeof to.query.drawing === 'string' ? to.query.drawing : ''
    if (!currentId || currentId === nextId) return true
    const result = await flushCurrentEditor()
    if (result.ok) {
      unsavedPrompt.value = null
      return true
    }
    openUnsavedPrompt(
      nextId ? 'switch' : 'gallery',
      result.error || '',
      async () => {
        bypassRouteUpdate = true
        try {
          await localRouter.push(to.fullPath)
        } finally {
          bypassRouteUpdate = false
        }
      },
      currentId,
    )
    return false
  })
}
if (!props.detachedWindow && localRouter) {
  onBeforeRouteLeave(async to => {
    if (bypassRouteLeave) return true
    const dirtyEditors: { id: string; editor: EmbeddedDrawingEditorHandle; state: NonNullable<ReturnType<NonNullable<EmbeddedDrawingEditorHandle['inspectUnsaved']>>> }[] = []
    for (const id of mountedEditorIds.value) {
      const editor = editorRefs.get(id)
      const state = editor?.inspectUnsaved?.()
      if (editor && state?.dirty) dirtyEditors.push({ id, editor, state })
    }
    if (!dirtyEditors.length) return true

    let undurableEntry: (typeof dirtyEditors)[number] | undefined
    for (const entry of dirtyEditors) {
      const durable = entry.editor.ensureLocalDraft ? await entry.editor.ensureLocalDraft() : true
      if (!durable && !undurableEntry) undurableEntry = entry
    }

    const proceedToTarget = async () => {
      bypassRouteLeave = true
      try {
        await localRouter.push(to.fullPath)
      } finally {
        bypassRouteLeave = false
      }
    }

    if (to.meta.tabKind && !to.meta.public) {
      if (!undurableEntry) {
        unsavedPrompt.value = null
        return true
      }
      openUnsavedPrompt(
        'leave',
        undurableEntry.state.error || '本机草稿未能写入，请先导出备份后再离开。',
        proceedToTarget,
        undurableEntry.id,
      )
      return false
    }

    let blockingEntry: (typeof dirtyEditors)[number] | undefined
    let blockingError = ''
    for (const entry of dirtyEditors) {
      if (entry.state.conflict) {
        blockingEntry = entry
        blockingError = entry.state.error || '云端已有新版本，本机草稿尚未合并'
        break
      }
      if (entry.editor.flush) {
        try {
          await entry.editor.flush()
        } catch (cause) {
          blockingEntry = entry
          blockingError = friendlyErrorMessage(cause, '当前画板尚未保存')
          break
        }
      }
    }
    if (!blockingEntry) {
      unsavedPrompt.value = null
      return true
    }
    openUnsavedPrompt('leave', blockingError, proceedToTarget, blockingEntry.id)
    return false
  })
}

async function prepareWindowMove() {
  if (tabBusy.value || busy.value) throw new Error('请先完成当前草图操作')
  const currentEditor = activeId.value ? editorRefs.get(activeId.value) : undefined
  if (activeId.value && currentEditor?.flush) {
    try {
      await currentEditor.flush()
      lastFlushError = ''
    } catch (cause) {
      lastFlushError = friendlyErrorMessage(cause, '当前画板尚未保存')
      throw cause
    }
  }
  await ensureAllLocalDrafts(activeId.value ?? undefined)
  persistOpenTabs()
  return { drawing: pendingDetachId || activeId.value || undefined, sidebar: false }
}

function openDockEscape(proceed: () => void) {
  const targetId = activeId.value
    || mountedEditorIds.value.find(id => editorRefs.get(id)?.inspectUnsaved?.().dirty)
  if (!targetId) return false
  return openUnsavedPrompt('dock', lastFlushError, proceed, targetId)
}

const unbindDrawingWindow = drawingWindow?.bind(prepareWindowMove)

if (props.detachedWindow && localRoute) {
  watch(() => localRoute.query.drawing, value => {
    if (typeof value !== 'string' || !value || value === activeId.value) return
    const match = files.value.find(item => item.id === value)
    if (match) void openDrawing(match)
  })
}
if (props.detachedWindow && quickDrawing) {
  watch(quickDrawing, value => {
    if (!value) return
    quickDrawing.value = false
    void handleCreateDrawing()
  })
}

defineExpose({ prepareWindowMove, closeActiveDrawing, openDockEscape, ensureAllLocalDrafts })

async function handleRenameTab(id: string, nextTitle: string) {
  const file = files.value.find(item => item.id === id)
  if (!file || !nextTitle || nextTitle === file.title) return
  try {
    const updated = await renameDrawing(id, nextTitle)
    files.value = files.value.map(item => item.id === id ? { ...item, ...updated } : item)
    if (props.unifiedTabs && !props.detachedWindow) {
      knowledgeTabs.updateDrawingMeta(id, { title: updated.title || nextTitle })
    }
  } catch {
    toast('重命名失败，请重试', 'ri-error-warning-line')
  }
}

async function handleCreateDrawing(engine?: DrawingEngine) {
  if (busy.value) return
  busy.value = true
  try {
    const targetGroup = selectedGroup.value && selectedGroup.value !== '__all__' ? selectedGroup.value : undefined
    const created = engine === 'drawio'
      ? await createDrawing('未命名草图', targetGroup, { engine: 'drawio' })
      : await createDrawing('未命名草图', targetGroup)
    const resolved: DrawingFile = {
      ...created,
      engine: created.engine ?? engine,
      sceneJson: created.sceneJson || (engine === 'drawio' ? createEmptyDrawioScene() : created.sceneJson),
    }
    files.value = [resolved, ...files.value]
    if (targetGroup) assignments.value = { ...assignments.value, [resolved.id]: targetGroup }
    storePreview(resolved, resolved.sceneJson)
    await openDrawing(resolved)
  } catch {
    toast('新建草图失败，请稍后重试', 'ri-error-warning-line')
  } finally {
    busy.value = false
  }
}

async function savePhotoDrawing(title: string, sceneJson: string, requestId: string) {
  const targetGroup = selectedGroup.value && selectedGroup.value !== '__all__' ? selectedGroup.value : undefined
  const created = await createDrawing(title, targetGroup, { sceneJson, requestId })
  photoOpen.value = false
  files.value = [created, ...files.value.filter(item => item.id !== created.id)]
  if (targetGroup) assignments.value = { ...assignments.value, [created.id]: targetGroup }
  storePreview(created, created.sceneJson)
  await openDrawing(created)
}

function downloadPhotoScene(title: string, sceneJson: string) {
  const blob = new Blob([sceneJson], { type: 'application/json' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = `${(title || '草图').replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')}.excalidraw`
  document.body.appendChild(link)
  link.click()
  link.remove()
  setTimeout(() => URL.revokeObjectURL(url), 60_000)
}

async function handleMoveGroup(file: DrawingFileSummary, groupId: string | null) {
  const normalized = groupId || null
  const previous = assignments.value[file.id]
  if ((previous ?? null) === normalized) return
  try {
    await moveDrawing(file.id, normalized)
    const next = { ...assignments.value }
    if (normalized) next[file.id] = normalized
    else delete next[file.id]
    assignments.value = next
    toast(`已移至「${normalized ? groups.value.find(g => g.id === normalized)?.name || '分组' : '未分组'}」`, 'ri-folder-transfer-line')
  } catch {
    toast('移动分组失败，请重试', 'ri-error-warning-line')
  }
}

async function handleDuplicate(file: DrawingFileSummary) {
  if (busy.value) return
  busy.value = true
  try {
    const copied = await copyDrawing(file.id)
    files.value = [copied, ...files.value]
    storePreview(copied, copied.sceneJson)
    toast(`已复制「${copied.title}」`, 'ri-file-copy-line')
  } catch {
    toast('复制草图失败，请重试', 'ri-error-warning-line')
  } finally {
    busy.value = false
  }
}

function confirmDelete(file: DrawingFileSummary) {
  confirmAction({
    title: '删除草图',
    confirmLabel: '移入回收站',
    danger: true,
    description: `「${file.title || '未命名草图'}」将移入回收站，7 天内可恢复。`,
    run: async () => {
      await deleteDrawing(file.id)
      const wasActive = activeId.value === file.id
      files.value = files.value.filter(item => item.id !== file.id)
      openIds.value = openIds.value.filter(id => id !== file.id)
      mountedEditorIds.value = mountedEditorIds.value.filter(id => id !== file.id)
      editorRefs.delete(file.id)
      const idKey = memberIdentity()
      if (idKey) forgetKnowledgeDrawing(idKey, file.id)
      if (lightboxFile.value?.id === file.id) lightboxFile.value = null
      if (props.unifiedTabs && !props.detachedWindow) {
        const neighbor = knowledgeTabs.removeDrawingTab(file.id)
        if (wasActive) {
          activeId.value = null
          persistOpenTabs()
          if (neighbor?.kind === 'drawing') {
            const target = files.value.find(item => item.id === neighbor.entityId)
            if (target) await finishOpenDrawing(target, null)
            else await syncDrawingRouteQuery(null)
          } else if (neighbor?.kind === 'doc') {
            const kb = data.docById(neighbor.entityId)?.kbId || neighbor.kbId
            if (kb) await localRouter?.push({ path: '/knowledge', query: { kb, doc: neighbor.entityId } })
            else await syncDrawingRouteQuery(null)
          } else if (neighbor?.kind === 'notes') {
            await localRouter?.push('/notes')
          } else {
            await syncDrawingRouteQuery(null)
          }
        } else {
          persistOpenTabs()
        }
      } else {
        if (wasActive) activeId.value = openIds.value[0] ?? null
        persistOpenTabs()
      }
      toast('已移入回收站', 'ri-delete-bin-line')
    },
  })
}

function openDialog(mode: 'new-group' | 'rename-group' | 'rename-file', targetId = '', initial = '') {
  dialogMode.value = mode
  dialogTargetId.value = targetId
  dialogName.value = initial
  dialogError.value = ''
}

async function submitDialog() {
  const name = dialogName.value.trim()
  if (!name || dialogSaving.value) return
  dialogSaving.value = true
  dialogError.value = ''
  try {
    if (dialogMode.value === 'new-group') {
      const created = await createDrawingGroup(name)
      groups.value = [...groups.value, created]
      selectedGroup.value = created.id
      toast(`已新建分组「${created.name}」`, 'ri-folder-add-line')
    } else if (dialogMode.value === 'rename-group') {
      await renameDrawingGroup(dialogTargetId.value, name)
      groups.value = groups.value.map(g => g.id === dialogTargetId.value ? { ...g, name } : g)
      toast('分组名称已更新', 'ri-check-line')
    } else if (dialogMode.value === 'rename-file') {
      const updated = await renameDrawing(dialogTargetId.value, name)
      files.value = files.value.map(f => f.id === dialogTargetId.value ? { ...f, ...updated } : f)
      if (props.unifiedTabs && !props.detachedWindow) {
        knowledgeTabs.updateDrawingMeta(dialogTargetId.value, { title: updated.title || name })
      }
      toast('草图名称已更新', 'ri-check-line')
    }
    dialogMode.value = null
  } catch (cause) {
    dialogError.value = friendlyErrorMessage(cause, '操作失败，请重试')
  } finally {
    dialogSaving.value = false
  }
}

function openCardMenu(event: MouseEvent | KeyboardEvent, file: DrawingFileSummary) {
  event.preventDefault()
  event.stopPropagation()
  const anchor = event.currentTarget instanceof HTMLElement ? event.currentTarget : undefined
  const actions: ContextAction[] = [
    { id: 'open', label: '打开编辑', icon: 'ri-edit-line', run: () => { void openDrawing(file) } },
    ...(!props.detachedWindow
      ? [{
          id: 'float',
          label: '悬浮打开',
          icon: 'ri-picture-in-picture-line',
          disabled: tabBusy.value || !!drawingWindow?.moving,
          run: () => { void floatDrawing(file) },
        }]
      : []),
    { id: 'preview', label: '大图预览', icon: 'ri-zoom-in-line', run: () => openLightbox(file) },
    { id: 'rename', label: '重命名', icon: 'ri-input-cursor-move', run: () => openDialog('rename-file', file.id, file.title) },
    { id: 'copy', label: '复制草图', icon: 'ri-file-copy-line', run: () => { void handleDuplicate(file) } },
    { id: 'collect', label: '存入知识库', icon: 'ri-book-marked-line', disabled: !!file.kbId, run: () => { collectingFile.value = file } },
    { id: 'delete', label: '移入回收站', icon: 'ri-delete-bin-line', danger: true, separatorBefore: true, run: () => confirmDelete(file) },
  ]
  void contextMenu.value?.openAt(event, file.title || '未命名草图', actions, anchor)
}

function openTabMenu(event: MouseEvent, id: string, onClose?: () => void) {
  const file = files.value.find(item => item.id === id)
  if (!file) return
  const actions: ContextAction[] = [
    ...(!props.detachedWindow
      ? [{
          id: 'float',
          label: '悬浮打开',
          icon: 'ri-picture-in-picture-line',
          disabled: tabBusy.value || !!drawingWindow?.moving,
          run: () => { void floatDrawing(file) },
        }]
      : []),
    { id: 'rename', label: '重命名', icon: 'ri-input-cursor-move', run: () => openDialog('rename-file', file.id, file.title) },
    {
      id: 'close',
      label: '关闭页签',
      icon: 'ri-close-line',
      separatorBefore: true,
      disabled: tabBusy.value,
      run: () => {
        if (onClose) onClose()
        else void closeTab(file.id)
      },
    },
  ]
  void contextMenu.value?.openAt(event, file.title || '未命名草图', actions)
}

function confirmDeleteGroup(group: { id: string; name: string; custom: boolean }) {
  if (!group.custom || !group.id) return
  const count = files.value.filter(file => assignments.value[file.id] === group.id).length
  const actorAccount = session.account?.accountId
  const actorUser = session.userId
  confirmAction({
    title: '删除分组',
    confirmLabel: '删除分组',
    danger: true,
    description: count > 0
      ? `确定删除分组「${group.name}」？该分组下的 ${count} 张画板不会被删除，将保留并移至「未分组」。`
      : `确定删除分组「${group.name}」？删除后无法恢复。`,
    run: async () => {
      if (disposed || session.account?.accountId !== actorAccount || session.userId !== actorUser) return
      await deleteDrawingGroup(group.id)
      if (disposed || session.account?.accountId !== actorAccount || session.userId !== actorUser) return
      groups.value = groups.value.filter(item => item.id !== group.id)
      const nextAssignments = { ...assignments.value }
      for (const [fileId, assignedGroupId] of Object.entries(nextAssignments)) {
        if (assignedGroupId === group.id) delete nextAssignments[fileId]
      }
      assignments.value = nextAssignments
      order.value = order.value.filter(key => key !== `g:${group.id}`)
      delete collapsedDirectoryGroups[group.id]
      if (selectedGroup.value === group.id) selectedGroup.value = '__all__'
      if (dialogMode.value === 'rename-group' && dialogTargetId.value === group.id) dialogMode.value = null
      toast(
        count > 0
          ? `已删除分组「${group.name}」，${count} 张画板已移至「未分组」`
          : `已删除分组「${group.name}」`,
        'ri-delete-bin-line',
      )
    },
  })
}

function openGroupContextMenu(event: MouseEvent | KeyboardEvent, group: { id: string; name: string; custom: boolean }, anchor?: HTMLElement) {
  if (!group.custom || !group.id) return
  event.preventDefault()
  event.stopPropagation()
  void contextMenu.value?.openAt(event, group.name, [
    { id: 'rename-group', label: '重命名分组', icon: 'ri-edit-line', run: () => openDialog('rename-group', group.id, group.name) },
    { id: 'new-group', label: '新建分组', icon: 'ri-folder-add-line', run: () => openDialog('new-group') },
    { id: 'delete-group', label: '删除分组', icon: 'ri-delete-bin-line', danger: true, separatorBefore: true, run: () => confirmDeleteGroup(group) },
  ], anchor)
}

function resetLightboxTransform() {
  lightboxZoom.value = 1
  lightboxPan.x = 0
  lightboxPan.y = 0
}

const lightboxIndex = computed(() => (
  lightboxFile.value ? filteredFiles.value.findIndex(item => item.id === lightboxFile.value!.id) : -1
))
const lightboxTotal = computed(() => filteredFiles.value.length)
const hasPrevLightbox = computed(() => lightboxIndex.value > 0)
const hasNextLightbox = computed(() => lightboxIndex.value >= 0 && lightboxIndex.value < lightboxTotal.value - 1)

function closeLightbox() {
  lightboxFile.value = null
}

function stepLightboxFile(delta: -1 | 1) {
  if (!lightboxFile.value) return
  const current = lightboxIndex.value
  if (current < 0) return
  const nextIndex = current + delta
  if (nextIndex < 0 || nextIndex >= filteredFiles.value.length) return
  const target = filteredFiles.value[nextIndex]!
  resetLightboxTransform()
  lightboxFile.value = target
  enqueuePreview(target, true)
  const prefetch = filteredFiles.value[nextIndex + delta]
  if (prefetch) enqueuePreview(prefetch)
}

function stepLightboxZoom(delta: number) {
  const next = Math.min(5, Math.max(0.5, Math.round((lightboxZoom.value + delta) * 100) / 100))
  lightboxZoom.value = next
  if (next <= 1) {
    lightboxPan.x = 0
    lightboxPan.y = 0
  }
}

function toggleLightboxDoubleClick() {
  if (lightboxZoom.value > 1.1) resetLightboxTransform()
  else lightboxZoom.value = 2.2
}

function onLightboxWheel(event: WheelEvent) {
  event.preventDefault()
  const factor = event.deltaY < 0 ? 1.16 : 0.86
  const next = Math.min(5, Math.max(0.5, Math.round(lightboxZoom.value * factor * 100) / 100))
  lightboxZoom.value = next
  if (next <= 1) {
    lightboxPan.x = 0
    lightboxPan.y = 0
  }
}

function onLightboxPointerDown(event: PointerEvent) {
  if (event.button !== 0 || lightboxZoom.value <= 1) return
  lightboxDragging.value = true
  dragOrigin = { x: event.clientX, y: event.clientY, panX: lightboxPan.x, panY: lightboxPan.y }
  ;(event.currentTarget as HTMLElement).setPointerCapture(event.pointerId)
}

function onLightboxPointerMove(event: PointerEvent) {
  if (!lightboxDragging.value) return
  lightboxPan.x = dragOrigin.panX + (event.clientX - dragOrigin.x)
  lightboxPan.y = dragOrigin.panY + (event.clientY - dragOrigin.y)
}

function onLightboxPointerUp(event: PointerEvent) {
  if (!lightboxDragging.value) return
  lightboxDragging.value = false
  try { (event.currentTarget as HTMLElement).releasePointerCapture(event.pointerId) } catch { /* ignore */ }
}

function openLightbox(file: DrawingFileSummary) {
  closeCreateMenu()
  resetLightboxTransform()
  lightboxFile.value = file
  enqueuePreview(file, true)
}

function onLightboxKeydown(event: KeyboardEvent) {
  if (!lightboxFile.value) return
  if (event.ctrlKey || event.metaKey || event.altKey) return
  if (event.key === 'Escape') {
    event.preventDefault()
    event.stopPropagation()
    closeLightbox()
  } else if (event.key === 'ArrowLeft') {
    event.preventDefault()
    event.stopPropagation()
    stepLightboxFile(-1)
  } else if (event.key === 'ArrowRight') {
    event.preventDefault()
    event.stopPropagation()
    stepLightboxFile(1)
  } else if (event.key === '+' || event.key === '=') {
    event.preventDefault()
    stepLightboxZoom(0.25)
  } else if (event.key === '-') {
    event.preventDefault()
    stepLightboxZoom(-0.25)
  } else if (event.key === '0') {
    event.preventDefault()
    resetLightboxTransform()
  }
}

function bindLightboxKeyListener() {
  if (lightboxKeyListenerBound) return
  lightboxKeyListenerBound = true
  window.addEventListener('keydown', onLightboxKeydown, true)
}

function unbindLightboxKeyListener() {
  if (!lightboxKeyListenerBound) return
  lightboxKeyListenerBound = false
  window.removeEventListener('keydown', onLightboxKeydown, true)
}

watch(lightboxFile, active => {
  if (active) bindLightboxKeyListener()
  else unbindLightboxKeyListener()
})

watch(filteredFiles, list => {
  void nextTick(() => {
    for (const file of list.slice(0, 9)) enqueuePreview(file)
  })
})

watch(() => localRoute?.query.drawing, requested => {
  if (syncingRouteQuery) return
  const nextId = typeof requested === 'string' ? requested : ''
  if (!nextId) {
    if (props.unifiedTabs && activeId.value) {
      const leavingId = activeId.value
      const leavingEditor = editorRefs.get(leavingId)
      activeId.value = null
      persistOpenTabs()
      void Promise.resolve(leavingEditor?.ensureLocalDraft?.())
        .catch(() => undefined)
        .then(() => leavingEditor?.flush?.().catch(() => undefined))
        .finally(() => {
          void refreshDrawingPreviewAfterLeave(leavingId)
        })
    }
    return
  }
  if (nextId === activeId.value) return
  const match = files.value.find(item => item.id === nextId)
  if (match) {
    if (props.unifiedTabs) {
      const leavingId = activeId.value
      const leavingEditor = leavingId ? editorRefs.get(leavingId) : undefined
      if (leavingEditor) {
        void Promise.resolve(leavingEditor.ensureLocalDraft?.())
          .catch(() => undefined)
          .then(() => leavingEditor.flush?.().catch(() => undefined))
      }
      void finishOpenDrawing(match, leavingId)
    } else {
      void openDrawing(match)
    }
  }
})

function onDrawingRevisions(event: Event) {
  const updates = (event as CustomEvent<Record<string, { revision: number; syncedFromRevision?: number }>>).detail
  if (!updates || typeof updates !== 'object') return
  files.value = files.value.map(file => {
    const info = updates[file.id]
    if (info && info.syncedFromRevision != null && file.revision === info.syncedFromRevision) {
      return { ...file, revision: info.revision }
    }
    return file
  })
  for (const [id, info] of Object.entries(updates)) {
    const cached = previewMap[id]
    if (cached && info && info.syncedFromRevision != null && cached.revision === info.syncedFromRevision) {
      previewMap[id] = { ...cached, revision: info.revision }
    }
  }
}

function onIdAliases(event: Event) {
  const aliases = (event as CustomEvent<{ drawings?: Record<string, string> }>).detail?.drawings
  if (!aliases || typeof aliases !== 'object') return
  let changedTabs = false
  for (const [localId, remoteId] of Object.entries(aliases)) {
    if (!localId || !remoteId || localId === remoteId) continue
    const stableKey = editorMountKeys.get(localId)
    if (stableKey) {
      editorMountKeys.set(remoteId, stableKey)
      editorMountKeys.delete(localId)
    }
    const existingRef = editorRefs.get(localId)
    if (existingRef) {
      editorRefs.set(remoteId, existingRef)
      editorRefs.delete(localId)
    }
    const hasLocalFile = files.value.some(item => item.id === localId)
    if (hasLocalFile) {
      const hasRemoteFile = files.value.some(item => item.id === remoteId)
      files.value = hasRemoteFile
        ? files.value.filter(item => item.id !== localId)
        : files.value.map(item => (item.id === localId ? { ...item, id: remoteId } : item))
    }
    if (assignments.value[localId] && !assignments.value[remoteId]) {
      const next = { ...assignments.value, [remoteId]: assignments.value[localId]! }
      delete next[localId]
      assignments.value = next
    }
    if (previewMap[localId] && !previewMap[remoteId]) {
      previewMap[remoteId] = previewMap[localId]!
      delete previewMap[localId]
    }
    if (previewState[localId] && !previewState[remoteId]) {
      previewState[remoteId] = previewState[localId]!
      delete previewState[localId]
    }
    if (openIds.value.includes(localId)) {
      const deduped: string[] = []
      for (const item of openIds.value) {
        const mapped = item === localId ? remoteId : item
        if (!deduped.includes(mapped)) deduped.push(mapped)
      }
      openIds.value = deduped
      changedTabs = true
    }
    if (mountedEditorIds.value.includes(localId)) {
      const deduped: string[] = []
      for (const item of mountedEditorIds.value) {
        const mapped = item === localId ? remoteId : item
        if (!deduped.includes(mapped)) deduped.push(mapped)
      }
      mountedEditorIds.value = deduped
    }
    if (activeId.value === localId) {
      activeId.value = remoteId
      changedTabs = true
    }
    if (props.unifiedTabs && !props.detachedWindow) {
      knowledgeTabs.replaceDrawingId(localId, remoteId)
      const idKey = memberIdentity()
      if (idKey) replaceKnowledgeDrawingId(idKey, localId, remoteId)
    }
  }
  if (changedTabs) {
    persistOpenTabs()
    if (props.unifiedTabs && !props.detachedWindow && activeId.value) {
      void syncDrawingRouteQuery(activeId.value)
    }
  }
}

let unregisterUnifiedBridge: (() => void) | undefined

onMounted(() => {
  if (props.unifiedTabs && !props.detachedWindow) {
    unregisterUnifiedBridge = knowledgeTabs.registerDrawingBridge({
      getActiveId: () => activeId.value,
      isTabBusy: () => tabBusy.value,
      isUnsavedPromptOpen: () => Boolean(unsavedPrompt.value || unsavedPromptBusy.value),
      canDetach: () => !!drawingWindow,
      isDetachMoving: () => !!drawingWindow?.moving,
      selectDrawing: async (id: string) => {
        const target = files.value.find(item => item.id === id)
        if (target) await openDrawing(target)
      },
      backToGallery: () => backToGallery(),
      closeDrawingTab: (id: string, onAfterClose?: () => Promise<void> | void) => closeTab(id, onAfterClose),
      renameDrawing: (id: string, title: string) => handleRenameTab(id, title),
      openTabMenu: (event: MouseEvent, id: string, onClose?: () => void) => openTabMenu(event, id, onClose),
      detachDrawing: (id?: string, options?: { floating?: boolean }) => detachDrawing(id, options),
      openShareMenu: (event: MouseEvent) => activeEditor()?.openShareMenu?.(event),
      openExportMenu: (event: MouseEvent) => activeEditor()?.openExportMenu?.(event),
      toggleFullscreen: () => activeEditor()?.toggleFullscreen?.(),
      openMoreMenu: (event: MouseEvent) => activeEditor()?.openMoreMenu?.(event),
      hasDirtyDrawing: (id: string) => Boolean(editorRefs.get(id)?.inspectUnsaved?.()?.dirty),
    })
  }
  window.addEventListener('wao-id-aliases', onIdAliases)
  window.addEventListener('wao-drawing-revisions', onDrawingRevisions)
  void loadAll()
})

onBeforeUnmount(() => {
  disposed = true
  unregisterUnifiedBridge?.()
  unbindDrawingWindow?.()
  previewAbort.abort()
  observer?.disconnect()
  observedCards.clear()
  window.removeEventListener('wao-id-aliases', onIdAliases)
  window.removeEventListener('wao-drawing-revisions', onDrawingRevisions)
  unbindCreateMenuListeners()
  unbindLightboxKeyListener()
})
</script>

<template>
  <section class="drawings-gallery-shell" aria-label="草图画板">
    <!-- 独立窗口已拉出时的占位提示，避免双窗编辑冲突 -->
    <div v-if="drawingWindow?.detached" class="detached-placeholder">
      <WaoEmptyState
        icon="ri-picture-in-picture-line"
        title="草图已在独立窗口打开"
        description="你可以继续在独立窗口编辑画板，或随时收回主窗口。"
      >
        <template #actions>
          <WaoButton variant="primary" @click="drawingWindow.show()">切换到独立窗口</WaoButton>
          <WaoButton @click="drawingWindow.show({ type: 'close' })">收回主窗口</WaoButton>
        </template>
      </WaoEmptyState>
    </div>

    <template v-else>
      <!-- 顶部 Tab 栏：独立窗口与 macOS 红黄绿标题栏合并成一行，空白处可拖拽移动窗口 -->
      <div
        v-if="!unifiedTabs && (detachedWindow || openTabs.length)"
        class="gallery-tab-strip"
        :class="{ detached: detachedWindow }"
        data-tauri-drag-region="deep"
      >
        <button
          type="button"
          class="gallery-home-tab"
          :class="{ selected: !activeId }"
          :aria-pressed="!activeId"
          title="返回画板墙预览"
          @click="backToGallery"
        >
          <i class="ri-layout-grid-line" aria-hidden="true" />
          <span>画板墙</span>
        </button>
        <DrawingWorkspaceTabs
          v-if="openTabs.length"
          class="gallery-workspace-tabs"
          :tabs="openTabs"
          :active-id="activeId || ''"
          :panel-id="tabPanelId"
          :busy="tabBusy"
          :detachable="!!drawingWindow"
          renamable
          @select="selectTab"
          @close="closeTab"
          @detach="id => detachDrawing(id, { floating: true })"
          @rename="handleRenameTab"
          @contextmenu="openTabMenu"
        />
        <div v-if="detachedWindow" class="tab-drag-spacer" data-tauri-drag-region />
        <div v-if="activeId && activeFile" class="tab-bar-actions">
          <button type="button" class="tab-action-btn" title="分享草图" aria-label="分享草图" @click="activeEditor()?.openShareMenu?.($event)">
            <i class="ri-share-forward-line" aria-hidden="true" />
          </button>
          <button type="button" class="tab-action-btn" title="导出草图" aria-label="导出草图" @click="activeEditor()?.openExportMenu?.($event)">
            <i class="ri-download-2-line" aria-hidden="true" />
          </button>
          <button type="button" class="tab-action-btn" title="全屏演示" aria-label="全屏演示" @click="activeEditor()?.toggleFullscreen?.()">
            <i class="ri-fullscreen-line" aria-hidden="true" />
          </button>
          <button type="button" class="tab-action-btn" title="更多操作" aria-label="更多操作" @click="activeEditor()?.openMoreMenu?.($event)">
            <i class="ri-more-line" aria-hidden="true" />
          </button>
          <button
            v-if="!detachedWindow"
            type="button"
            class="tab-action-btn"
            title="在独立窗口打开（也可直接拖出上方页签）"
            aria-label="在独立窗口打开草图"
            :disabled="tabBusy || !!drawingWindow?.moving"
            @pointerdown="drawingWindow && startDrawingDetach($event, () => detachDrawing(activeFile!.id))"
            @click="detachDrawing(activeFile.id)"
          >
            <i class="ri-picture-in-picture-line" aria-hidden="true" />
          </button>
        </div>
        <button
          v-if="detachedWindow"
          type="button"
          class="tab-dock-btn"
          title="收回主窗口"
          aria-label="收回主窗口"
          @click="dockDetachedWindow"
        >
          <i class="ri-login-box-line" aria-hidden="true" />
          <span>收回</span>
        </button>
      </div>

    <!-- 编辑态：隐藏第二行工具栏，操作与改名全部并入顶部 Tab 行 -->
    <div v-if="mountedEditorIds.length" v-show="!!activeId" :id="tabPanelId" class="editor-host">
      <div
        v-for="id in mountedEditorIds"
        :key="editorMountKey(id)"
        v-show="id === activeId"
        class="editor-pane-slot"
      >
        <DrawingsView
          :ref="el => setEditorRef(id, el)"
          :drawing-id="id"
          :initial-file="initialFileFor(id)"
          embedded
          delegate-route-leave
          external-title
          hide-toolbar
          @synced="handleEditorSynced"
        />
      </div>
    </div>

    <!-- 浏览态：顶部筛选条 + 左侧可折目录树 + 右侧流式预览画廊 -->
    <div v-show="!activeId" class="gallery-surface">
      <header class="gallery-header">
        <div class="header-top">
          <div class="header-title">
            <h1>草图</h1>
            <span class="total-count">{{ files.length }} 张画板</span>
          </div>
          <div class="header-controls">
            <label class="search-box">
              <i class="ri-search-line" aria-hidden="true" />
              <input v-model="search" type="search" aria-label="搜索草图标题、分组或节点文字" placeholder="搜索画板、分组或图中文字" />
              <button v-if="search" type="button" class="search-clear" aria-label="清空搜索" @click="search = ''">
                <i class="ri-close-line" aria-hidden="true" />
              </button>
            </label>
            <div class="origin-tabs" role="tablist" aria-label="草图来源筛选">
              <button type="button" role="tab" :aria-selected="originFilter === 'all'" :class="{ active: originFilter === 'all' }" @click="originFilter = 'all'">全部</button>
              <button type="button" role="tab" :aria-selected="originFilter === 'personal'" :class="{ active: originFilter === 'personal' }" @click="originFilter = 'personal'">个人</button>
              <button type="button" role="tab" :aria-selected="originFilter === 'knowledge'" :class="{ active: originFilter === 'knowledge' }" @click="originFilter = 'knowledge'">知识库</button>
            </div>
            <div class="header-icon-actions">
              <button
                type="button"
                class="header-icon-btn directory-rail-toggle"
                :class="{ active: directoryOpen }"
                :aria-pressed="directoryOpen"
                title="切换左侧分组目录"
                aria-label="切换左侧分组目录"
                @click="directoryOpen = !directoryOpen"
              >
                <i class="ri-node-tree" aria-hidden="true" />
              </button>
              <button
                v-if="!detachedWindow"
                type="button"
                class="header-icon-btn"
                title="独立悬浮窗口打开草图"
                aria-label="独立悬浮窗口打开草图"
                :disabled="tabBusy || !!drawingWindow?.moving"
                @click="detachDrawing(undefined, { floating: true })"
              >
                <i class="ri-picture-in-picture-line" aria-hidden="true" />
              </button>
            </div>
            <div ref="createSplitRef" class="create-split-wrap">
              <div class="create-split-btn">
                <button type="button" class="primary-create create-split-main" :disabled="busy" @click="closeCreateMenu(); handleCreateDrawing()">
                  <i class="ri-add-line" aria-hidden="true" />
                  <span>新建画板</span>
                </button>
                <button
                  type="button"
                  class="primary-create create-split-toggle"
                  :disabled="busy"
                  title="更多新建方式"
                  aria-label="更多新建方式"
                  aria-haspopup="menu"
                  :aria-expanded="createMenuOpen"
                  @click="toggleCreateMenu"
                >
                  <i class="ri-arrow-down-s-line" aria-hidden="true" />
                </button>
              </div>
              <div v-if="createMenuOpen" class="create-split-menu" role="menu" aria-label="更多新建方式">
                <button
                  type="button"
                  role="menuitem"
                  class="create-menu-item"
                  :disabled="busy"
                  @click="closeCreateMenu(); handleCreateDrawing('drawio')"
                >
                  <i class="ri-flow-chart" aria-hidden="true" />
                  <span>新建 Draw.io 流程图</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  class="create-menu-item"
                  @click="closeCreateMenu(); photoOpen = true"
                >
                  <i class="ri-camera-lens-line" aria-hidden="true" />
                  <span>拍照转草图</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      </header>

      <div class="gallery-body">
        <!-- 左侧轻量目录导航：点击分组筛选、支持拖拽调整画板与分组顺序 -->
        <aside v-if="directoryOpen" v-scroll-indicator class="directory-rail" aria-label="草图分组目录" @dragend="clearRailDrag">
          <div class="rail-all-row">
            <button
              type="button"
              class="rail-all-btn"
              :class="{ active: selectedGroup === '__all__' }"
              @click="selectedGroup = '__all__'"
            >
              <span>全部画板</span>
              <small>{{ originScopedFiles.length }}</small>
            </button>
            <button
              type="button"
              class="rail-add-group-btn"
              title="新建分组"
              aria-label="新建分组"
              @click="openDialog('new-group')"
            >
              <i class="ri-add-line" aria-hidden="true" />
            </button>
          </div>
          <div v-for="group in directoryGroups" :key="group.id || '__ungrouped__'" class="rail-group">
            <div
              class="rail-group-head"
              :class="{
                active: selectedGroup === group.id,
                'drag-source': dragging?.kind === 'group' && dragging.id === group.id,
                'drop-before': dropTarget?.kind === 'group' && dropTarget.id === group.id && dropTarget.position === 'before',
                'drop-after': dropTarget?.kind === 'group' && dropTarget.id === group.id && dropTarget.position === 'after',
                'drop-inside': dropTarget?.kind === 'group' && dropTarget.id === group.id && dropTarget.position === 'inside',
              }"
              :draggable="group.custom && !search.trim() && !orderSaving"
              @dragstart="group.custom && onRailDragStart($event, 'group', group.id)"
              @dragover="onRailDragOver($event, 'group', group.id)"
              @drop="onRailDrop($event, 'group', group.id)"
              @contextmenu="openGroupContextMenu($event, group)"
              @keydown.shift.f10.prevent="group.custom && openGroupContextMenu($event, group, $event.currentTarget as HTMLElement)"
            >
              <button
                type="button"
                class="rail-chevron"
                :aria-label="collapsedDirectoryGroups[group.id] ? '展开分组' : '折叠分组'"
                @click="collapsedDirectoryGroups[group.id] = !collapsedDirectoryGroups[group.id]"
              >
                <i :class="collapsedDirectoryGroups[group.id] ? 'ri-arrow-right-s-line' : 'ri-arrow-down-s-line'" aria-hidden="true" />
              </button>
              <button type="button" class="rail-group-btn" @click="selectedGroup = selectedGroup === group.id ? '__all__' : group.id">
                <span>{{ group.name }}</span>
                <small>{{ group.files.length }}</small>
              </button>
              <button
                v-if="group.custom"
                type="button"
                class="rail-group-more"
                title="分组操作"
                :aria-label="`${group.name}的操作`"
                aria-haspopup="menu"
                @click.stop="openGroupContextMenu($event, group, $event.currentTarget as HTMLElement)"
              >
                <i class="ri-more-fill" aria-hidden="true" />
              </button>
            </div>
            <div v-if="!collapsedDirectoryGroups[group.id]" class="rail-items">
              <button
                v-for="file in group.files"
                :key="file.id"
                type="button"
                class="rail-item"
                :class="{
                  'drag-source': dragging?.kind === 'file' && dragging.id === file.id,
                  'drop-before': dropTarget?.kind === 'file' && dropTarget.id === file.id && dropTarget.position === 'before',
                  'drop-after': dropTarget?.kind === 'file' && dropTarget.id === file.id && dropTarget.position === 'after',
                }"
                :draggable="!search.trim() && !orderSaving"
                :title="file.title || '未命名草图'"
                @dragstart="onRailDragStart($event, 'file', file.id)"
                @dragover="onRailDragOver($event, 'file', file.id)"
                @drop="onRailDrop($event, 'file', file.id)"
                @click="openDrawing(file)"
                @contextmenu="openCardMenu($event, file)"
              >
                <i
                  :class="[isDrawioFile(file) ? 'ri-flow-chart' : 'ri-artboard-line', 'rail-item-engine-icon']"
                  aria-hidden="true"
                />
                <span>{{ file.title || '未命名草图' }}</span>
              </button>
              <p v-if="!group.files.length" class="rail-empty">暂无画板</p>
            </div>
          </div>
        </aside>

        <!-- 右侧流式画板预览画廊 -->
        <div v-scroll-indicator class="gallery-stage">
          <div v-if="loading && !files.length" class="gallery-grid" aria-busy="true">
            <div v-for="n in 9" :key="n" class="drawing-card skeleton-card">
              <div class="card-preview skeleton-box" />
              <div class="card-footer">
                <span class="skeleton-line" />
                <span class="skeleton-line short" />
              </div>
            </div>
          </div>
          <WaoEmptyState
            v-else-if="loadError"
            icon="ri-error-warning-line"
            title="草图列表读取失败"
            :description="loadError"
          >
            <template #actions>
              <WaoButton @click="loadAll">重试</WaoButton>
            </template>
          </WaoEmptyState>
          <WaoEmptyState
            v-else-if="!filteredFiles.length"
            icon="ri-artboard-line"
            :title="search ? '没有匹配的画板' : '当前分组还没有画板'"
            :description="search ? '试试更换关键词，或切换到「全部」分组查看。' : '新建一张画板或拍照转草图，随时梳理架构与流程。'"
          >
            <template #actions>
              <WaoButton v-if="search || selectedGroup !== '__all__'" @click="search = ''; selectedGroup = '__all__'; originFilter = 'all'">查看全部画板</WaoButton>
              <WaoButton v-else variant="primary" @click="handleCreateDrawing()">新建画板</WaoButton>
            </template>
          </WaoEmptyState>
          <div v-else class="gallery-grid">
            <article
              v-for="file in filteredFiles"
              :key="file.id"
              :ref="el => registerCardElement(file, el as Element | null)"
              class="drawing-card"
              tabindex="0"
              @click="openDrawing(file)"
              @keydown.enter="openDrawing(file)"
              @contextmenu="openCardMenu($event, file)"
            >
              <div class="card-preview">
                <DrawingCardPreview v-if="previewMap[file.id]" :preview="previewMap[file.id]" />
                <div v-else-if="previewState[file.id] === 'error'" class="preview-loading">
                  <i class="ri-error-warning-line" aria-hidden="true" />
                  <button type="button" class="preview-retry" @click.stop="enqueuePreview(file, true)">重试加载预览</button>
                </div>
                <div v-else class="preview-loading" role="status">
                  <i v-if="previewState[file.id] === 'loading'" class="ri-loader-4-line spin" aria-hidden="true" />
                  <span>{{ previewState[file.id] === 'loading' ? '加载预览中…' : '准备预览…' }}</span>
                </div>
                <div class="card-overlay-actions">
                  <button
                    type="button"
                    class="overlay-btn"
                    title="大图预览"
                    aria-label="大图预览"
                    @click.stop="openLightbox(file)"
                  >
                    <i class="ri-zoom-in-line" aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    class="overlay-btn"
                    title="更多操作"
                    :aria-label="`${file.title || '未命名草图'}的操作`"
                    aria-haspopup="menu"
                    @click.stop="openCardMenu($event, file)"
                  >
                    <i class="ri-more-fill" aria-hidden="true" />
                  </button>
                </div>
              </div>
              <div class="card-footer">
                <div class="card-title-row">
                  <h2 class="card-title" :title="file.title || '未命名草图'">{{ file.title || '未命名草图' }}</h2>
                  <time class="card-time" :title="absoluteTime(file.updatedAt)">{{ relativeTime(file.updatedAt, now) }}</time>
                </div>
                <p v-if="searchHitSnippet(file)" class="card-search-hit" :title="searchHitSnippet(file)">
                  {{ searchHitSnippet(file) }}
                </p>
                <div class="card-meta">
                  <span class="meta-summary">
                    <i
                      v-if="isDrawioFile(file)"
                      class="ri-flow-chart card-engine-icon"
                      title="Draw.io 流程图"
                      aria-hidden="true"
                    />
                    <span class="meta-group">{{ fileGroupName(file.id) }}</span>
                    <template v-if="previewMap[file.id]?.elementCount">
                      <span class="meta-sep" aria-hidden="true">·</span>
                      <span class="meta-count">{{ previewMap[file.id]!.elementCount }} 元素</span>
                    </template>
                  </span>
                  <button
                    v-if="file.kbId"
                    type="button"
                    class="card-kb-link"
                    :title="`前往所属知识库：${fileSourceLabel(file)}`"
                    :aria-label="`前往所属知识库：${fileSourceLabel(file)}`"
                    @click.stop="openKnowledgeSource(file)"
                    @keydown.enter.stop
                  >
                    <i class="ri-book-2-line" aria-hidden="true" />
                    <span>{{ fileSourceLabel(file) }}</span>
                    <i class="ri-arrow-right-up-line card-kb-arrow" aria-hidden="true" />
                  </button>
                </div>
              </div>
            </article>
          </div>
        </div>
      </div>
    </div>
    </template>

    <!-- 大图快速预览弹层（无需打开完整编辑器即可看清细节） -->
    <div v-if="lightboxFile" class="lightbox-mask" role="dialog" aria-modal="true" :aria-label="`预览：${lightboxFile.title}`" @click="closeLightbox">
      <div class="lightbox-card" @click.stop>
        <header class="lightbox-head">
          <div class="lightbox-title">
            <strong>{{ lightboxFile.title || '未命名草图' }}</strong>
            <span class="lightbox-meta-label">{{ fileGroupName(lightboxFile.id) }}</span>
            <time :title="absoluteTime(lightboxFile.updatedAt)">更新于 {{ relativeTime(lightboxFile.updatedAt, now) }}</time>
          </div>
          <div class="lightbox-actions">
            <span v-if="lightboxIndex >= 0" class="lightbox-counter" aria-live="polite">
              {{ lightboxIndex + 1 }} / {{ lightboxTotal }}
            </span>
            <div class="lightbox-zoom-bar" role="group" aria-label="缩放预览">
              <button type="button" class="icon-act" title="缩小 (-)" aria-label="缩小预览" :disabled="lightboxZoom <= 0.5" @click="stepLightboxZoom(-0.25)">
                <i class="ri-subtract-line" aria-hidden="true" />
              </button>
              <button type="button" class="zoom-reset-btn" title="恢复 100% (0)" @click="resetLightboxTransform">{{ Math.round(lightboxZoom * 100) }}%</button>
              <button type="button" class="icon-act" title="放大 (+)" aria-label="放大预览" :disabled="lightboxZoom >= 5" @click="stepLightboxZoom(0.25)">
                <i class="ri-add-line" aria-hidden="true" />
              </button>
            </div>
            <WaoButton variant="primary" @click="openDrawing(lightboxFile)">进入编辑</WaoButton>
            <button type="button" class="icon-act" title="关闭预览 (Esc)" aria-label="关闭预览" @click="closeLightbox">
              <i class="ri-close-line" aria-hidden="true" />
            </button>
          </div>
        </header>
        <div
          class="lightbox-canvas"
          :class="{ zoomable: lightboxZoom > 1, dragging: lightboxDragging }"
          @wheel="onLightboxWheel"
          @dblclick="toggleLightboxDoubleClick"
          @pointerdown="onLightboxPointerDown"
          @pointermove="onLightboxPointerMove"
          @pointerup="onLightboxPointerUp"
          @pointercancel="onLightboxPointerUp"
        >
          <button
            v-if="lightboxTotal > 1"
            type="button"
            class="lightbox-nav-btn prev"
            title="上一张画板 (←)"
            aria-label="上一张画板"
            :disabled="!hasPrevLightbox"
            @pointerdown.stop
            @click.stop="stepLightboxFile(-1)"
          >
            <i class="ri-arrow-left-s-line" aria-hidden="true" />
          </button>
          <button
            v-if="lightboxTotal > 1"
            type="button"
            class="lightbox-nav-btn next"
            title="下一张画板 (→)"
            aria-label="下一张画板"
            :disabled="!hasNextLightbox"
            @pointerdown.stop
            @click.stop="stepLightboxFile(1)"
          >
            <i class="ri-arrow-right-s-line" aria-hidden="true" />
          </button>
          <div v-if="!previewMap[lightboxFile.id]" class="preview-loading">
            <i class="ri-loader-4-line spin" aria-hidden="true" />
            <span>正在加载完整画布…</span>
          </div>
          <div
            v-else
            class="lightbox-viewport"
            :style="{ transform: `translate(${lightboxPan.x}px, ${lightboxPan.y}px) scale(${lightboxZoom})` }"
          >
            <DrawingCardPreview :preview="previewMap[lightboxFile.id]" />
          </div>
        </div>
      </div>
    </div>

    <ContextActionMenu ref="contextMenu" />
    <ConfirmActionDialog v-if="confirmation" :action="confirmation" @close="dismissConfirmation" />
    <DrawingPhotoDialog
      v-if="photoOpen && session.userId"
      :owner="session.userId"
      :save-drawing="savePhotoDrawing"
      :download-drawing="downloadPhotoScene"
      @close="photoOpen = false"
    />
    <KnowledgeCollectDialog
      v-if="collectingFile"
      :source="{ kind: 'drawing', id: collectingFile.id, title: collectingFile.title || '未命名草图', flush: async () => collectingFile!.revision }"
      @close="collectingFile = null"
      @saved="loadAll"
    />
    <SettingsDialogShell
      v-if="unsavedPrompt"
      :title="promptTitleFor(unsavedPrompt.intent)"
      icon="ri-error-warning-line"
      width="520px"
      height="auto"
      appearance="compact"
      :close-disabled="unsavedPromptBusy"
      @close="dismissUnsavedPrompt"
    >
      <div class="unsaved-exit-body">
        <p class="unsaved-exit-title">画板：<b>{{ unsavedPrompt.title }}</b></p>
        <p>{{ unsavedPrompt.reason }}</p>
        <p class="unsaved-exit-tip">
          选择「保留本机草稿并{{ promptActionLabel(unsavedPrompt.intent) }}」前会先确认最新画布已写入本机草稿，下次打开可继续恢复；也可先点「导出备份」保存源文件。
        </p>
        <p v-if="unsavedPromptError" class="dialog-error" role="alert">{{ unsavedPromptError }}</p>
      </div>
      <template #footer>
        <div class="unsaved-exit-actions">
          <WaoButton :disabled="unsavedPromptBusy" @click="dismissUnsavedPrompt">留在此页</WaoButton>
          <WaoButton :disabled="unsavedPromptBusy" @click="exportUnsavedBackup">导出备份</WaoButton>
          <WaoButton :loading="unsavedPromptBusy" @click="keepDraftAndProceed">
            保留本机草稿并{{ promptActionLabel(unsavedPrompt.intent) }}
          </WaoButton>
          <WaoButton v-if="!unsavedPrompt.conflict" variant="primary" :loading="unsavedPromptBusy" @click="retryUnsavedPrompt">
            重试保存
          </WaoButton>
        </div>
      </template>
    </SettingsDialogShell>
    <SettingsDialogShell
      v-if="dialogMode"
      :title="dialogMode === 'new-group' ? '新建分组' : dialogMode === 'rename-group' ? '重命名分组' : '重命名草图'"
      width="420px"
      height="auto"
      appearance="compact"
      :mask-closable="false"
      :close-disabled="dialogSaving"
      @close="dialogMode = null"
    >
      <form id="drawing-gallery-dialog-form" class="dialog-form" @submit.prevent="submitDialog">
        <label>
          <span>名称</span>
          <input v-model="dialogName" maxlength="80" :disabled="dialogSaving" autofocus required />
        </label>
        <p v-if="dialogError" class="dialog-error" role="alert">{{ dialogError }}</p>
      </form>
      <template #footer>
        <div class="dialog-footer">
          <WaoButton :disabled="dialogSaving" @click="dialogMode = null">取消</WaoButton>
          <WaoButton type="submit" form="drawing-gallery-dialog-form" variant="primary" :loading="dialogSaving" :disabled="!dialogName.trim()">确定</WaoButton>
        </div>
      </template>
    </SettingsDialogShell>
  </section>
</template>

<style scoped>
.drawings-gallery-shell {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-width: 0;
  min-height: 0;
  background: var(--wao-bg-sub);
  color: var(--wao-text);
}
.detached-placeholder {
  flex: 1;
  display: grid;
  place-items: center;
  padding: var(--wao-space-4);
}
.gallery-tab-strip {
  display: flex;
  align-items: center;
  flex: 0 0 auto;
  min-width: 0;
  height: 36px;
  border-bottom: 1px solid var(--wao-line);
  background: var(--wao-bg-sub);
  padding: 0 var(--wao-space-1);
}
.gallery-tab-strip.detached {
  height: 38px;
  padding-left: 78px;
  padding-right: 10px;
}
.gallery-home-tab {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  flex: none;
  height: 26px;
  padding: 0 9px;
  margin-right: 4px;
  border: 1px solid transparent;
  border-radius: var(--wao-radius-control);
  background: transparent;
  color: var(--wao-text-2);
  font: inherit;
  font-size: var(--wao-font-help);
  cursor: pointer;
  white-space: nowrap;
}
.gallery-home-tab:hover { background: var(--wao-bg-hover); color: var(--wao-text); }
.gallery-home-tab.selected {
  border-color: var(--wao-line);
  background: var(--wao-bg-card);
  color: var(--wao-primary-text);
  font-weight: var(--wao-weight-heading);
  box-shadow: var(--wao-shadow-card);
}
.gallery-workspace-tabs { flex: 0 1 auto; min-width: 0; border-bottom: 0; }
.gallery-tab-strip:not(.detached) .gallery-workspace-tabs { flex: 1; }
.tab-drag-spacer {
  flex: 1 0 36px;
  align-self: stretch;
  min-width: 24px;
}
.tab-bar-actions {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  flex: none;
  margin-left: auto;
  margin-right: 6px;
}
.gallery-tab-strip.detached .tab-bar-actions {
  margin-left: 0;
}
.tab-action-btn {
  display: inline-grid;
  place-items: center;
  width: 26px;
  height: 26px;
  padding: 0;
  border: 0;
  border-radius: var(--wao-radius-control);
  background: transparent;
  color: var(--wao-text-2);
  font-size: var(--wao-font-body);
  cursor: pointer;
}
.tab-action-btn:hover:not(:disabled) {
  background: var(--wao-bg-hover);
  color: var(--wao-text);
}
.tab-action-btn:disabled { opacity: .45; cursor: default; }
.tab-dock-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex: none;
  height: 26px;
  padding: 0 9px;
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-card);
  color: var(--wao-text-2);
  font: inherit;
  font-size: var(--wao-font-caption);
  cursor: pointer;
  white-space: nowrap;
}
.tab-dock-btn:hover { background: var(--wao-bg-hover); color: var(--wao-text); }
.rail-all-row {
  display: flex;
  align-items: center;
  gap: 4px;
  margin-bottom: 6px;
  padding-bottom: 6px;
  border-bottom: 1px solid var(--wao-divider);
}
.rail-all-btn {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: center;
  justify-content: space-between;
  height: 28px;
  padding: 0 8px;
  border: 0;
  border-radius: var(--wao-radius-control);
  background: transparent;
  color: var(--wao-text-2);
  font: inherit;
  font-size: var(--wao-font-help);
  cursor: pointer;
}
.rail-all-btn:hover { background: var(--wao-bg-hover); color: var(--wao-text); }
.rail-all-btn.active {
  background: var(--wao-primary-soft);
  color: var(--wao-primary-text);
  font-weight: var(--wao-weight-heading);
}
.rail-all-btn small { font-size: var(--wao-font-caption); opacity: .75; font-variant-numeric: tabular-nums; }
.rail-add-group-btn {
  display: inline-grid;
  place-items: center;
  flex: none;
  width: 26px;
  height: 26px;
  padding: 0;
  border: 0;
  border-radius: var(--wao-radius-control);
  background: transparent;
  color: var(--wao-text-3);
  font-size: var(--wao-font-body);
  cursor: pointer;
}
.rail-add-group-btn:hover { background: var(--wao-bg-hover); color: var(--wao-text); }
.editor-host { flex: 1; min-height: 0; min-width: 0; display: flex; }
.editor-pane-slot { flex: 1; min-width: 0; min-height: 0; display: flex; }
.editor-pane-slot > :deep(*) { flex: 1; min-width: 0; min-height: 0; }
.gallery-surface { flex: 1; min-width: 0; min-height: 0; display: flex; flex-direction: column; overflow: hidden; }

/* 画廊头部 */
.gallery-header {
  flex: 0 0 auto;
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 14px var(--wao-space-3) 12px;
  border-bottom: 1px solid var(--wao-line);
  background: var(--wao-bg-card);
}
.header-top {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px var(--wao-space-2);
}
.header-title {
  display: flex;
  align-items: center;
  gap: var(--wao-space-1);
}
.header-title h1 {
  margin: 0;
  font-size: var(--wao-font-title);
  font-weight: var(--wao-weight-heading);
  line-height: 1.25;
}
.preview-badge {
  padding: 2px 8px;
  border-radius: var(--wao-radius-pill);
  background: var(--wao-primary-soft);
  color: var(--wao-primary-text);
  font-size: var(--wao-font-caption);
  font-weight: var(--wao-weight-heading);
}
.total-count {
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
  font-variant-numeric: tabular-nums;
}
.header-controls {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--wao-space-1);
}
.search-box {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  width: 220px;
  height: 32px;
  padding: 0 8px 0 10px;
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-sub);
  color: var(--wao-text-3);
}
.search-box:focus-within {
  border-color: var(--wao-primary);
  background: var(--wao-bg-card);
}
.search-box input {
  flex: 1;
  min-width: 0;
  border: 0;
  outline: none;
  background: transparent;
  color: var(--wao-text);
  font: inherit;
  font-size: var(--wao-font-help);
}
.search-clear {
  display: inline-grid;
  place-items: center;
  width: 20px;
  height: 20px;
  border: 0;
  border-radius: 50%;
  background: transparent;
  color: var(--wao-text-3);
  cursor: pointer;
}
.search-clear:hover { background: var(--wao-bg-hover-2); color: var(--wao-text); }

.origin-tabs {
  display: inline-flex;
  align-items: center;
  padding: 2px;
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-sub);
}
.origin-tabs button {
  height: 28px;
  padding: 0 10px;
  border: 0;
  border-radius: var(--wao-radius-control);
  background: transparent;
  color: var(--wao-text-3);
  font: inherit;
  font-size: var(--wao-font-caption);
  cursor: pointer;
}
.origin-tabs button:hover { color: var(--wao-text); }
.origin-tabs button.active {
  background: var(--wao-bg-card);
  color: var(--wao-text);
  font-weight: var(--wao-weight-heading);
  box-shadow: var(--wao-shadow-card);
}

.header-icon-actions {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}
.header-icon-btn {
  display: inline-grid;
  place-items: center;
  width: 32px;
  height: 32px;
  padding: 0;
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-card);
  color: var(--wao-text-2);
  font: inherit;
  font-size: var(--wao-font-body);
  cursor: pointer;
}
.header-icon-btn:hover:not(:disabled) {
  background: var(--wao-bg-hover);
  color: var(--wao-text);
}
.header-icon-btn:disabled {
  opacity: .45;
  cursor: default;
}
.header-icon-btn.active {
  border-color: var(--wao-primary-line);
  background: var(--wao-primary-soft);
  color: var(--wao-primary-text);
}

.create-split-wrap {
  position: relative;
  display: inline-flex;
  align-items: center;
}
.create-split-btn {
  display: inline-flex;
  align-items: stretch;
  border-radius: var(--wao-radius-control);
  overflow: hidden;
  background: var(--wao-primary);
}
.primary-create {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  height: 32px;
  border: 0;
  background: var(--wao-primary);
  color: var(--wao-on-primary);
  font: inherit;
  font-size: var(--wao-font-help);
  font-weight: var(--wao-weight-heading);
  cursor: pointer;
  white-space: nowrap;
}
.primary-create:hover:not(:disabled) {
  background: var(--wao-primary-hover);
}
.primary-create:disabled {
  opacity: .55;
  cursor: default;
}
.create-split-main {
  padding: 0 10px 0 11px;
}
.create-split-toggle {
  width: 28px;
  padding: 0;
  border-left: 1px solid var(--wao-primary-hover);
}
.create-split-menu {
  position: absolute;
  top: calc(100% + 6px);
  right: 0;
  z-index: 40;
  display: flex;
  flex-direction: column;
  gap: 2px;
  width: 192px;
  max-width: 196px;
  padding: 4px;
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-card);
  box-shadow: var(--wao-shadow-pop);
}
.create-menu-item {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  min-height: 32px;
  padding: 6px 10px;
  border: 0;
  border-radius: var(--wao-radius-control);
  background: transparent;
  color: var(--wao-text);
  font: inherit;
  font-size: var(--wao-font-help);
  text-align: left;
  cursor: pointer;
  white-space: nowrap;
}
.create-menu-item i {
  flex: none;
  color: var(--wao-text-2);
  font-size: var(--wao-font-body);
}
.create-menu-item:hover:not(:disabled) {
  background: var(--wao-bg-hover);
}
.create-menu-item:disabled {
  opacity: .5;
  cursor: default;
}

/* 横向分组胶囊栏 */
.group-pills {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
}
.group-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 28px;
  padding: 0 11px;
  border: 1px solid transparent;
  border-radius: var(--wao-radius-pill);
  background: var(--wao-bg-sub);
  color: var(--wao-text-2);
  font: inherit;
  font-size: var(--wao-font-caption);
  cursor: pointer;
  transition: background-color .12s ease, color .12s ease, border-color .12s ease;
}
.group-pill:hover { background: var(--wao-bg-hover-2); color: var(--wao-text); }
.group-pill.active {
  border-color: var(--wao-primary-line);
  background: var(--wao-primary-soft);
  color: var(--wao-primary-text);
  font-weight: var(--wao-weight-heading);
}
.group-pill small {
  color: var(--wao-text-3);
  font-variant-numeric: tabular-nums;
}
.group-pill.active small { color: var(--wao-primary-text); }
.add-group-pill {
  border-style: dashed;
  border-color: var(--wao-line-control);
  background: transparent;
  color: var(--wao-text-3);
}
.add-group-pill:hover { border-color: var(--wao-primary); color: var(--wao-primary-text); background: var(--wao-primary-soft); }

/* 主体两栏 */
.gallery-body {
  flex: 1;
  display: flex;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
}

/* 左侧轻量目录树 */
.directory-rail {
  flex: 0 0 228px;
  width: 228px;
  overflow-y: auto;
  padding: 10px var(--wao-space-1) var(--wao-space-3);
  border-right: 1px solid var(--wao-line);
  background: var(--wao-bg-card);
}
.rail-group + .rail-group { margin-top: 6px; }
.rail-group-head {
  position: relative;
  display: flex;
  align-items: center;
  border-radius: var(--wao-radius-control);
}
.rail-group-head:hover { background: var(--wao-bg-hover); }
.rail-group-head.active { background: var(--wao-primary-soft); color: var(--wao-primary-text); }
.rail-group-head[draggable='true'] { cursor: grab; }
.rail-group-head[draggable='true']:active { cursor: grabbing; }
.rail-group-head.drop-inside {
  outline: 2px solid var(--wao-primary);
  outline-offset: -2px;
  background: var(--wao-primary-soft);
}
.rail-chevron {
  display: inline-grid;
  place-items: center;
  flex: none;
  width: 22px;
  height: 30px;
  border: 0;
  background: transparent;
  color: var(--wao-text-3);
  cursor: pointer;
}
.rail-group-btn {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 6px;
  height: 30px;
  padding: 0 8px 0 2px;
  border: 0;
  background: transparent;
  color: inherit;
  font: inherit;
  font-size: var(--wao-font-help);
  font-weight: var(--wao-weight-heading);
  text-align: left;
  cursor: pointer;
}
.rail-group-btn span {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.rail-group-btn small {
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
  font-weight: 400;
  font-variant-numeric: tabular-nums;
}
.rail-group-more {
  display: inline-grid;
  place-items: center;
  flex: none;
  width: 24px;
  height: 24px;
  margin-right: 3px;
  padding: 0;
  border: 0;
  border-radius: var(--wao-radius-control);
  background: transparent;
  color: var(--wao-text-3);
  font-size: var(--wao-font-body);
  cursor: pointer;
  opacity: 0;
  transition: opacity .12s ease, background-color .12s ease, color .12s ease;
}
.rail-group-head:is(:hover, :focus-within) .rail-group-more,
.rail-group-more:focus-visible { opacity: 1; }
.rail-group-more:hover { background: var(--wao-bg-hover-2); color: var(--wao-text); }
.rail-items {
  display: flex;
  flex-direction: column;
  gap: 1px;
  padding: 2px 0 2px 22px;
}
.rail-item {
  position: relative;
  display: flex;
  align-items: center;
  width: 100%;
  height: 30px;
  padding: 0 8px 0 2px;
  border: 0;
  border-radius: var(--wao-radius-control);
  background: transparent;
  color: var(--wao-text-2);
  font: inherit;
  font-size: var(--wao-font-help);
  text-align: left;
  cursor: pointer;
}
.rail-item[draggable='true'] { cursor: grab; }
.rail-item[draggable='true']:active { cursor: grabbing; }
.rail-item:hover { background: var(--wao-bg-hover); color: var(--wao-text); }
.rail-group-head.drag-source,
.rail-item.drag-source { opacity: .4; }
.rail-group-head.drop-before::before,
.rail-group-head.drop-after::after,
.rail-item.drop-before::before,
.rail-item.drop-after::after {
  content: '';
  position: absolute;
  z-index: 2;
  left: 4px;
  right: 4px;
  height: 2px;
  border-radius: var(--wao-radius-pill);
  background: var(--wao-primary);
}
.rail-group-head.drop-before::before,
.rail-item.drop-before::before { top: 0; }
.rail-group-head.drop-after::after,
.rail-item.drop-after::after { bottom: 0; }
.rail-item-engine-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  width: 14px;
  margin-right: 6px;
  color: var(--wao-text-weak);
  font-size: var(--wao-font-caption);
  line-height: 1;
}
.rail-item span {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.rail-empty {
  margin: 2px 0 4px 2px;
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
}

/* 右侧画板卡片流（默认 3×3 九宫格预览） */
.gallery-stage {
  flex: 1;
  min-width: 0;
  overflow-y: auto;
  padding: 12px var(--wao-space-2) var(--wao-space-3);
}
.gallery-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 12px;
  align-items: stretch;
}
.drawing-card {
  display: flex;
  flex-direction: column;
  min-width: 0;
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-card);
  background: var(--wao-bg-card);
  overflow: hidden;
  cursor: pointer;
  transition: border-color .15s ease, box-shadow .15s ease, transform .15s ease;
}
.drawing-card:hover {
  border-color: var(--wao-primary-line);
  box-shadow: var(--wao-shadow-card-hover);
  transform: translateY(-1px);
}
.drawing-card:focus-visible {
  outline: 2px solid var(--wao-primary);
  outline-offset: 2px;
}

.card-preview {
  position: relative;
  height: 176px;
  padding: 4px;
  background-color: var(--wao-bg-card);
  background-image: radial-gradient(var(--wao-line) 1px, transparent 1px);
  background-size: 16px 16px;
  border-bottom: 1px solid var(--wao-divider);
  overflow: hidden;
}
.preview-loading {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 6px;
  width: 100%;
  height: 100%;
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
}
.preview-retry {
  padding: 2px 8px;
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-card);
  color: var(--wao-primary-text);
  font: inherit;
  cursor: pointer;
}
.preview-retry:hover { background: var(--wao-primary-soft); }
.card-overlay-actions {
  position: absolute;
  top: 8px;
  right: 8px;
  display: inline-flex;
  gap: 4px;
  opacity: 0;
  transition: opacity .12s ease;
}
.drawing-card:is(:hover, :focus-within) .card-overlay-actions { opacity: 1; }
.overlay-btn {
  display: inline-grid;
  place-items: center;
  width: 28px;
  height: 28px;
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-card);
  color: var(--wao-text-2);
  box-shadow: var(--wao-shadow-card);
  cursor: pointer;
}
.overlay-btn:hover { color: var(--wao-primary-text); border-color: var(--wao-primary-line); }

.card-footer {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 10px 12px;
  flex: 1;
}
.card-title-row {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: var(--wao-space-1);
}
.card-title {
  margin: 0;
  font-size: var(--wao-font-body);
  font-weight: var(--wao-weight-heading);
  color: var(--wao-text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.card-time {
  flex: none;
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
}
.card-search-hit {
  margin: 0;
  color: var(--wao-primary-text);
  font-size: var(--wao-font-caption);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.card-meta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--wao-space-1);
  margin-top: auto;
  min-width: 0;
  padding-top: 2px;
}
.meta-summary {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
}
.card-engine-icon {
  flex: none;
  color: var(--wao-primary-text);
  font-size: var(--wao-font-help);
  line-height: 1;
}
.meta-group {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.meta-sep {
  flex: none;
  color: var(--wao-text-weak);
}
.meta-count {
  flex: none;
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.card-kb-link {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  flex: 0 1 auto;
  max-width: 52%;
  padding: 2px 6px;
  border: 0;
  border-radius: var(--wao-radius-control);
  background: transparent;
  color: var(--wao-primary-text);
  font: inherit;
  font-size: var(--wao-font-caption);
  cursor: pointer;
}
.card-kb-link span {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.card-kb-link:hover {
  background: var(--wao-primary-soft);
}
.card-kb-arrow {
  flex: none;
  font-size: var(--wao-font-caption);
}

/* 骨架屏 */
.skeleton-card { pointer-events: none; }
.skeleton-box { background: var(--wao-bg-sub); }
.skeleton-line { display: block; height: 14px; border-radius: var(--wao-radius-control); background: var(--wao-bg-sub); }
.skeleton-line.short { width: 52%; height: 12px; }

/* 大图预览弹层 */
.lightbox-mask {
  position: fixed;
  inset: 0;
  z-index: 1200;
  display: grid;
  place-items: center;
  padding: var(--wao-space-3);
  background: var(--wao-mask-bg);
}
.lightbox-card {
  display: flex;
  flex-direction: column;
  width: min(1360px, 95vw);
  height: min(880px, 92vh);
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-card);
  background: var(--wao-bg-card);
  box-shadow: var(--wao-shadow-modal);
  overflow: hidden;
}
.lightbox-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--wao-space-2);
  padding: 10px var(--wao-space-2);
  border-bottom: 1px solid var(--wao-line);
}
.lightbox-title {
  display: flex;
  align-items: center;
  gap: var(--wao-space-1);
  min-width: 0;
}
.lightbox-title strong {
  font-size: var(--wao-font-section);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.lightbox-meta-label {
  flex: none;
  padding: 2px 8px;
  border-radius: var(--wao-radius-pill);
  background: var(--wao-bg-sub);
  color: var(--wao-text-2);
  font-size: var(--wao-font-caption);
  white-space: nowrap;
}
.lightbox-title time { color: var(--wao-text-3); font-size: var(--wao-font-caption); white-space: nowrap; }
.lightbox-actions { display: inline-flex; align-items: center; gap: var(--wao-space-1); }
.lightbox-counter {
  padding: 0 6px;
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.lightbox-zoom-bar {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  margin-right: var(--wao-space-1);
  padding: 2px;
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-sub);
}
.lightbox-zoom-bar .icon-act { width: 28px; height: 28px; border: 0; background: transparent; }
.zoom-reset-btn {
  min-width: 48px;
  height: 28px;
  padding: 0 6px;
  border: 0;
  border-radius: var(--wao-radius-control);
  background: transparent;
  color: var(--wao-text-2);
  font: inherit;
  font-size: var(--wao-font-caption);
  font-variant-numeric: tabular-nums;
  cursor: pointer;
}
.zoom-reset-btn:hover { background: var(--wao-bg-hover); color: var(--wao-text); }
.lightbox-canvas {
  position: relative;
  flex: 1;
  min-height: 0;
  padding: 10px;
  background-color: var(--wao-bg-card);
  background-image: radial-gradient(var(--wao-line) 1px, transparent 1px);
  background-size: 16px 16px;
  overflow: hidden;
  user-select: none;
}
.lightbox-nav-btn {
  position: absolute;
  top: 50%;
  z-index: 4;
  transform: translateY(-50%);
  display: inline-grid;
  place-items: center;
  width: 36px;
  height: 36px;
  padding: 0;
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-pill);
  background: var(--wao-bg-card);
  color: var(--wao-text-2);
  font-size: var(--wao-font-section);
  box-shadow: var(--wao-shadow-card);
  cursor: pointer;
}
.lightbox-nav-btn.prev { left: 16px; }
.lightbox-nav-btn.next { right: 16px; }
.lightbox-nav-btn:hover:not(:disabled) {
  border-color: var(--wao-primary-line);
  background: var(--wao-bg-hover);
  color: var(--wao-text);
}
.lightbox-nav-btn:disabled {
  opacity: .35;
  cursor: not-allowed;
}
.lightbox-canvas.zoomable { cursor: grab; }
.lightbox-canvas.dragging { cursor: grabbing; }
.lightbox-viewport {
  width: 100%;
  height: 100%;
  transform-origin: center center;
  transition: transform .08s ease-out;
}
.lightbox-canvas.dragging .lightbox-viewport { transition: none; }

.icon-act {
  display: inline-grid;
  place-items: center;
  width: 32px;
  height: 32px;
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-card);
  color: var(--wao-text-2);
  cursor: pointer;
}
.icon-act:hover:not(:disabled) { background: var(--wao-bg-hover); color: var(--wao-text); }
.icon-act:disabled { opacity: .4; cursor: not-allowed; }

.dialog-form { display: grid; gap: var(--wao-space-2); padding: var(--wao-space-3); }
.dialog-form label { display: grid; gap: var(--wao-space-1); font-size: var(--wao-font-help); color: var(--wao-text-2); }
.dialog-form input {
  width: 100%;
  min-height: var(--wao-control-height);
  padding: 0 12px;
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-card);
  color: var(--wao-text);
  font: inherit;
}
.dialog-error { margin: 0; color: var(--wao-danger-strong); font-size: var(--wao-font-help); }
.dialog-footer { display: flex; justify-content: flex-end; gap: var(--wao-space-1); }
.unsaved-exit-body { display: flex; flex-direction: column; gap: var(--wao-space-1); padding: var(--wao-space-2) var(--wao-space-3); font-size: var(--wao-font-body); color: var(--wao-text); }
.unsaved-exit-body p { margin: 0; line-height: 1.5; }
.unsaved-exit-title { color: var(--wao-text); }
.unsaved-exit-tip { font-size: var(--wao-font-caption); color: var(--wao-text-2); }
.unsaved-exit-actions { display: flex; justify-content: flex-end; flex-wrap: wrap; gap: var(--wao-space-1); }

.spin { display: inline-block; animation: waoSpin .9s linear infinite; }

@media (max-width: 1120px) {
  .gallery-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}
@media (max-width: 960px) {
  .directory-rail { display: none; }
  .search-box { width: 100%; }
}
@media (max-width: 640px) {
  .gallery-grid { grid-template-columns: 1fr; }
}
@media (hover: none), (pointer: coarse) {
  .card-overlay-actions, .rail-group-more { opacity: 1; }
  .overlay-btn, .icon-act, .header-icon-btn, .create-split-main, .create-split-toggle, .lightbox-nav-btn, .rail-group-more { min-height: 44px; min-width: 44px; }
}
</style>
