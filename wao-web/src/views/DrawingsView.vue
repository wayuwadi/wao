<script setup lang="ts">
import { vScrollIndicator } from '@/utils/scrollbar'
import { useDrawingWindow } from '@/stores/drawingWindow'
import { useFloatingTabsStore } from '@/stores/floatingTabs'
import { useTabsStore } from '@/stores/tabs'
import { moduleTab } from '@/config/nav'
import { desktopHost } from '@/utils/desktopHost'
import { useSaveBeforeRefresh } from '@/composables/saveBeforeRefresh'
import {
  computed,
  defineAsyncComponent,
  h,
  inject,
  nextTick,
  onBeforeUnmount,
  onMounted,
  ref,
  shallowReactive,
  shallowRef,
  useId,
  watch,
} from 'vue'
import { onBeforeRouteLeave, routerKey, routeLocationKey } from 'vue-router'
import { useContentTabClose } from '@/composables/contentTabClose'
import { usePageVisibility } from '@/composables/pageVisibility'
import { useDrawingSnapMode } from '@/composables/drawingSnapMode'
import { toast } from '@/composables/toast'
import type { DrawingTidyCanvas } from '@/utils/drawingTidyClient'
import PaneResizeHandle from '@/components/ui/PaneResizeHandle.vue'
import { useSessionStore } from '@/stores/session'
import { useDataStore } from '@/stores/data'
import { useDrawingLibraryStore } from '@/stores/drawingLibrary'
import { useConfirmAction, confirmDialog, confirmDiscard } from '@/composables/confirmAction'
import { loadOfficialDrawingLibrary, officialDrawingLibraryUrl } from '@/utils/drawingLibraryCatalog'
import ConfirmActionDialog from '@/components/ui/ConfirmActionDialog.vue'
import type { Doc } from '@/types'
import KnowledgeCollectDialog from '@/components/knowledge/KnowledgeCollectDialog.vue'
import KnowledgeTrashDialog from '@/components/knowledge/KnowledgeTrashDialog.vue'
import WaoLogo from '@/components/WaoLogo.vue'
import WaoButton from '@/components/ui/WaoButton.vue'
import ContextActionMenu from '@/components/ui/ContextActionMenu.vue'
import SettingsDialogShell from '@/components/ui/SettingsDialogShell.vue'
import ChatShareDialog from '@/components/chat/ChatShareDialog.vue'
import DrawingShareDialog from '@/components/drawings/DrawingShareDialog.vue'
import { startDrawingDetach } from '@/components/drawings/detachDrawing'
import DrawingWorkspaceTabs from '@/components/drawings/DrawingWorkspaceTabs.vue'
import {
  createDrawing,
  createDrawingGroup, copyDrawing, deleteDrawingGroup, fetchDrawingGroups, moveDrawing, renameDrawingGroup, saveDrawingOrder,
  type DrawingGroup,
  deleteDrawing,
  fetchDrawing,
  fetchDrawingVersions,
  fetchDrawings,
  renameDrawing,
  restoreDrawingVersion,
  saveDrawing,
  type DrawingEngine,
  type DrawingFile,
  type DrawingFileSummary,
  type DrawingFileVersion,
} from '@/api/drawings'
import {
  EMPTY_DRAWIO_XML,
  isDrawioSceneJson,
  parseDrawioEnvelope,
  sanitizeDrawioPreviewSvg,
} from '@/utils/drawioScene'
let canvasModule: Promise<typeof import('@/components/drawings/DrawingCanvas.vue').default> | undefined
function loadCanvas() {
  return canvasModule ??= import('@/components/drawings/DrawingCanvas.vue')
    .then((module) => module.default)
    .catch((cause: unknown) => { canvasModule = undefined; throw cause })
}
function warmCanvas() {
  if (!canvasModule) void loadCanvas().catch(() => undefined)
}
const DrawingCanvas = defineAsyncComponent({
  loader: loadCanvas,
  errorComponent: {
    mounted() {
      // Let the retry action take the place of the opening indicator.
      awaitingCanvas.value = false
      coverCanvasKey.value = ''
    },
    render: () =>
      h('div', { class: 'canvas-loading', role: 'alert' }, [
        h('p', '画布加载失败，草图内容已保留。'),
        h(
          'button',
          {
            onClick: () => {
              awaitingCanvas.value = true
              canvasKey.value = `${activeId.value}:${++canvasGeneration}`
            },
          },
          '重试加载画布',
        ),
      ]),
  },
})
let drawioCanvasModule: Promise<typeof import('@/components/drawings/DrawioCanvas.vue').default> | undefined
function loadDrawioCanvas() {
  return drawioCanvasModule ??= import('@/components/drawings/DrawioCanvas.vue')
    .then((module) => module.default)
    .catch((cause: unknown) => { drawioCanvasModule = undefined; throw cause })
}
function warmDrawioCanvas() {
  if (!drawioCanvasModule) void loadDrawioCanvas().catch(() => undefined)
}
const DrawioCanvas = defineAsyncComponent({
  loader: loadDrawioCanvas,
  errorComponent: {
    mounted() {
      awaitingCanvas.value = false
      coverCanvasKey.value = ''
    },
    render: () =>
      h('div', { class: 'canvas-loading', role: 'alert' }, [
        h('p', 'Draw.io 画布加载失败，草图内容已保留。'),
        h(
          'button',
          {
            onClick: () => {
              awaitingCanvas.value = true
              canvasKey.value = `${activeId.value}:${++canvasGeneration}`
            },
          },
          '重试加载画布',
        ),
      ]),
  },
})
const DrawingTidyDialog = defineAsyncComponent(() => import('@/components/drawings/DrawingTidyDialog.vue'))
const DrawingPhotoDialog = defineAsyncComponent(() => import('@/components/drawings/DrawingPhotoDialog.vue'))
import { drawingWorkspace } from '@/utils/drawingWorkspace'
import { acknowledgeDrawingDraft, readDrawingSnapshot, writeDrawingSnapshot, forgetDrawingSnapshot, readDrawingDraft, removeDrawingDraft, writeDrawingDraft, type DrawingDraft } from '@/utils/drawingDrafts'
import { createReadRecovery, isTransientReadFailure } from '@/utils/readRecovery'
import { sameDrawingContent } from '@/utils/drawingScene'
import type { DrawingImageFormat } from '@/utils/drawingImageExport'

type SyncState = 'loading' | 'dirty' | 'saving' | 'saved' | 'error' | 'conflict'

const props = defineProps<{ inWorkspace?: boolean; drawingId?: string; embedded?: boolean; delegateRouteLeave?: boolean; externalTitle?: boolean; minimalToolbar?: boolean; hideToolbar?: boolean; initialSidebarCollapsed?: boolean; initialFile?: DrawingFile }>()
const emit = defineEmits<{ synced: [file: DrawingFile] }>()
const session = useSessionStore()
const data = useDataStore()
const library = useDrawingLibraryStore()
const { confirmation, confirmAction, dismissConfirmation } = useConfirmAction()
const libraryRequests = new AbortController()
const owner = session.userId
const accountId = session.account?.accountId
const snapMode = useDrawingSnapMode(owner)
const workspace = drawingWorkspace(accountId, owner)
const restored = props.embedded ? { ids: [], active: '', legacy: false } : workspace.read()
const openIds = ref<string[]>(restored.ids)
const snapshotScope = JSON.stringify([accountId, owner])
let rememberedId = restored.active
function rememberDrawing(id: string) {
  rememberedId = id
  workspace.write(openIds.value, id)
}
const search = ref('')
const trashOpen = ref(false)
const listError = ref('')
const versionsError = ref('')
const draftError = ref('')
const draftScene = ref('')
let durableRevision = 0
let durablePending: DrawingDraft['pendingSave']
const connected = ref(navigator.onLine !== false)
const waitingForNetwork = ref(false)
const transitioning = ref(false)
const deletingId = ref('')
const conflict = ref(false)
let pendingSave: DrawingDraft['pendingSave']
const reloadingCloud = ref(false)
const overwritingCloud = ref(false)
let disposed = false
let draftQueue: Promise<unknown> = Promise.resolve()
const sameOwner = () => !disposed && session.userId === owner && session.account?.accountId === accountId
function localDrawings() {
  if (!sameOwner() || props.embedded || !owner) return
  return desktopHost()?.localDrawings?.(accountId ?? '', owner)
}
const files = ref<DrawingFileSummary[]>(localDrawings()?.list() ?? [])
const hasNativeDirectory = files.value.length > 0
const initialGroups = localDrawings()?.groups
const originFilter = ref('全部')
function drawingOrigin(file: DrawingFileSummary) {
  return file.kbId ? data.kbById(file.kbId)?.name || '知识库' : '个人草图'
}
const visibleFiles = computed(() => {
  const term = search.value.trim().toLocaleLowerCase()
  return files.value.filter(file => {
    if (originFilter.value !== '全部' && !!file.docId !== (originFilter.value === '知识库')) return false
    return !term || file.title.toLocaleLowerCase().includes(term)
      || (props.inWorkspace && drawingOrigin(file).toLocaleLowerCase().includes(term))
  })
})
const recentFiles = computed(() => files.value.slice().sort((a, b) => byOrder('f', a, b)).slice(0, 3))
const groups = ref<DrawingGroup[]>(initialGroups?.groups.slice() ?? [])
const assignments = ref<Record<string, string>>(Object.fromEntries((initialGroups?.assignments ?? []).map(item => [item.fileId, item.groupId])))
const groupError = ref(''), groupLoading = ref(false), actionBusy = ref(false), backgroundNotice = ref('')
const groupCollapsed = ref<Record<string, boolean>>({})
const defaultSidebarWidth = 248
const sidebarWidth = ref(defaultSidebarWidth)
const order = ref<string[]>(initialGroups?.order?.slice() ?? []), orderRevision = ref(initialGroups?.revision ?? 0)
const dragging = ref<{ kind: 'file' | 'group'; id: string } | null>(null)
const dropKey = ref('')
const pageVisible = usePageVisibility()
const localRoute = inject(routeLocationKey, null)
const localRouter = inject(routerKey, null)
const canvasVisited = ref(pageVisible.value)
watch(pageVisible, visible => { if (visible) canvasVisited.value = true }, { flush: 'sync' })
let handledRouteDrawing = ''
function byOrder(prefix: string, a: { id: string }, b: { id: string }) {
  const ai = order.value.indexOf(`${prefix}:${a.id}`), bi = order.value.indexOf(`${prefix}:${b.id}`)
  if (ai < 0 && bi < 0) return 0
  if (ai < 0) return 1
  if (bi < 0) return -1
  return ai - bi
}
function allOrderKeys() {
  return [...groups.value.slice().sort((a, b) => byOrder('g', a, b)).map(group => `g:${group.id}`),
    ...files.value.slice().sort((a, b) => byOrder('f', a, b)).map(file => `f:${file.id}`)]
}
async function reorder(key: string, target: string, after = false) {
  if (actionBusy.value || groupLoading.value || groupError.value || search.value.trim() || key === target) return
  const keys = allOrderKeys().filter(item => item !== key)
  const index = keys.indexOf(target)
  if (index < 0) return
  keys.splice(index + (after ? 1 : 0), 0, key)
  actionBusy.value = true
  try {
    const next = await saveDrawingOrder(keys, orderRevision.value)
    if (!sameOwner()) return
    order.value = keys; orderRevision.value = next
  } catch (cause) { groupError.value = message(cause, '排序保存失败，请重新读取后重试') }
  finally { actionBusy.value = false }
}
function shiftItem(kind: 'file' | 'group', id: string, offset: number) {
  const items = kind === 'group' ? groups.value.slice().sort((a,b) => byOrder('g', a, b)) : (fileGroups.value.find(group => group.files.some(file => file.id === id))?.files ?? [])
  const index = items.findIndex(item => item.id === id), target = items[index + offset]
  if (target) void reorder(`${kind === 'group' ? 'g' : 'f'}:${id}`, `${kind === 'group' ? 'g' : 'f'}:${target.id}`, offset > 0)
}
function startDrag(event: DragEvent, kind: 'file' | 'group', id: string) {
  if (actionBusy.value || groupLoading.value || groupError.value || search.value.trim()) { event.preventDefault(); return }
  dragging.value = { kind, id }
  if (event.dataTransfer) { event.dataTransfer.effectAllowed = 'move'; event.dataTransfer.setData('text/plain', `${kind}:${id}`) }
}
function endDrag() { dragging.value = null; dropKey.value = '' }
function dragOver(event: DragEvent, key: string) { if (!dragging.value || (dragging.value.kind === 'group' && (key.startsWith('f:') || key === 'g:'))) return; event.preventDefault(); if (event.dataTransfer) event.dataTransfer.dropEffect = 'move'; dropKey.value = key }
async function dropOnGroup(event: DragEvent, groupId: string) {
  event.preventDefault(); event.stopPropagation()
  const bounds = (event.currentTarget as HTMLElement).getBoundingClientRect()
  const after = event.clientY > bounds.top + bounds.height / 2
  const source = dragging.value; endDrag()
  if (!source) return
  if (source.kind === 'group') { if (groupId) await reorder(`g:${source.id}`, `g:${groupId}`, after); return }
  const file = files.value.find(item => item.id === source.id)
  if (file && (assignments.value[file.id] || '') !== groupId) await changeGroup(file, groupId || null)
}
async function dropOnFile(event: DragEvent, target: DrawingFileSummary, groupId: string) {
  event.preventDefault(); event.stopPropagation()
  const bounds = (event.currentTarget as HTMLElement).getBoundingClientRect()
  const after = event.clientY > bounds.top + bounds.height / 2
  const source = dragging.value; endDrag()
  if (!source || source.kind !== 'file' || source.id === target.id) return
  const file = files.value.find(item => item.id === source.id)
  if (!file) return
  const moved = (assignments.value[file.id] || '') !== groupId
  if (moved && !(await changeGroup(file, groupId || null))) return
  await reorder(`f:${source.id}`, `f:${target.id}`, after)
  if (moved && groupError.value) groupError.value = `草图已移入分组，但${groupError.value}`
}

const contextMenu = ref<InstanceType<typeof ContextActionMenu>>()
const chatDrawingId = ref('')
const sharing = ref<DrawingFileSummary>()
const dialogMode = ref<'new-group' | 'rename-group' | 'rename-file' | null>(null)
const dialogName = ref(''), dialogError = ref(''), dialogTarget = ref('')
const fileGroups = computed(() => [
  ...groups.value.slice().sort((a,b) => byOrder('g', a, b)).map(group => ({ ...group, files: visibleFiles.value.filter(file => assignments.value[file.id] === group.id).sort((a,b) => byOrder('f', a, b)) })),
  { id: '', name: '未分组', files: visibleFiles.value.filter(file => !groups.value.some(group => group.id === assignments.value[file.id])).sort((a,b) => byOrder('f', a, b)) },
].filter(group => !search.value.trim() || group.files.length))
async function loadGroups() {
  if (props.embedded) return
  groupLoading.value = true; groupError.value = ''
  try {
    const result = await fetchDrawingGroups()
    if (!sameOwner()) return
    groups.value = result.groups
    assignments.value = Object.fromEntries(result.assignments.map(item => [item.fileId, item.groupId]))
    order.value = result.order ?? []; orderRevision.value = result.revision ?? 0
  } catch (cause) {
    if (sameOwner()) {
      groupError.value = '分组读取失败，请重试'
      recovery.queue('groups', cause)
    }
  }
  finally { groupLoading.value = false }
}
function showDialog(mode: 'new-group' | 'rename-group' | 'rename-file', id = '', name = '') {
  dialogMode.value = mode; dialogTarget.value = id; dialogName.value = name; dialogError.value = ''
}
async function saveDialog() {
  const name = dialogName.value.trim()
  if (!name || actionBusy.value || !dialogMode.value) return
  actionBusy.value = true; dialogError.value = ''
  try {
    if (dialogMode.value === 'new-group') {
      const created = await createDrawingGroup(name)
      if (!sameOwner()) return
      groups.value.push(created)
    }
    else if (dialogMode.value === 'rename-group') {
      await renameDrawingGroup(dialogTarget.value, name)
      if (!sameOwner()) return
      const group = groups.value.find(item => item.id === dialogTarget.value)
      if (group) group.name = name
    } else {
      if (dialogTarget.value === activeId.value && !(await settleEdits())) throw new Error(error.value || '请先保存当前修改')
      const renamed = await renameDrawing(dialogTarget.value, name)
      if (!sameOwner()) return
      updateRenamedDrawing(renamed)
      if (current.value?.id === renamed.id) { current.value = { ...current.value, title: renamed.title, updatedAt: renamed.updatedAt }; titleDraft.value = renamed.title }
    }
    if (sameOwner()) dialogMode.value = null
  } catch (cause) { dialogError.value = message(cause, '操作结果未确认，请刷新列表确认后重试，输入已保留') }
  finally { actionBusy.value = false }
}
async function changeGroup(file: DrawingFileSummary, groupId: string | null) {
  if (actionBusy.value || groupLoading.value || groupError.value) return false
  actionBusy.value = true
  try { await moveDrawing(file.id, groupId); if (!sameOwner()) return false; if (groupId) { assignments.value[file.id] = groupId; groupCollapsed.value[groupId] = false } else delete assignments.value[file.id]; return true }
  catch (cause) { groupError.value = message(cause, '移动结果未确认，请重新读取后重试'); return false }
  finally { actionBusy.value = false }
}
async function duplicateFile(file: DrawingFileSummary) {
  if (actionBusy.value) return
  actionBusy.value = true; error.value = ''
  try {
    if (!(await settleEdits())) return
    transitioning.value = true
    const copy = await copyDrawing(file.id)
    if (!sameOwner()) return
    updateSummary(copy)
    if (assignments.value[file.id]) assignments.value[copy.id] = assignments.value[file.id]!
    transitioning.value = false
    await openFile(copy.id)
    void loadGroups()
  } catch (cause) { error.value = message(cause, '复制结果未确认，请先刷新列表检查是否已创建副本') }
  finally { transitioning.value = false; actionBusy.value = false }
}
type DrawingExportFormat = DrawingImageFormat | 'excalidraw' | 'drawio'
const exporting = ref(false)
const exportError = ref('')
const exportFormats = [
  { format: 'png', label: '导出 PNG', icon: 'ri-image-line' },
  { format: 'jpg', label: '导出 JPG', icon: 'ri-image-line' },
  { format: 'svg', label: '导出 SVG', icon: 'ri-image-line' },
  { format: 'excalidraw', label: '导出源文件', icon: 'ri-file-download-line' },
] as const
const drawioExportFormats = [
  { format: 'png', label: '导出 PNG', icon: 'ri-image-line' },
  { format: 'svg', label: '导出 SVG', icon: 'ri-image-line' },
  { format: 'drawio', label: '导出 .drawio', icon: 'ri-file-download-line' },
] as const

function isDrawioFileSummary(file: Pick<DrawingFileSummary, 'id' | 'engine'>) {
  return file.engine === 'drawio' || (file.id === current.value?.id && isDrawio.value)
}

function exportActions(file: DrawingFileSummary, disabled = false) {
  const formats = isDrawioFileSummary(file) ? drawioExportFormats : exportFormats
  return formats.map(({ format, label, icon }) => ({
    id: `export:${format}`, label, icon, disabled: disabled || exporting.value,
    run: () => exportFile(file, format),
  }))
}

function openExportMenu(event: MouseEvent) {
  if (!current.value || !(event.currentTarget instanceof HTMLElement)) return
  void contextMenu.value?.openAt(event, '导出草图', exportActions(current.value), event.currentTarget)
}

async function exportFile(file: DrawingFileSummary, format: DrawingExportFormat) {
  if (exporting.value || !sameOwner()) return
  exporting.value = true
  exportError.value = ''
  try {
    const selected = current.value?.id === file.id ? current.value : null
    const scene = selected ? { ...selected, sceneJson: sceneJson.value } : await fetchDrawing(file.id)
    if (!sameOwner()) return
    const drawioTarget = format === 'drawio' || scene.engine === 'drawio' || isDrawioSceneJson(scene.sceneJson)
    if (drawioTarget) {
      const activeDrawio = file.id === current.value?.id ? drawioRefs.get(canvasKey.value) : undefined
      if (activeDrawio?.exportFile && (format === 'png' || format === 'svg' || format === 'drawio')) {
        await activeDrawio.exportFile(format)
        return
      }
      if (format === 'drawio' || format === 'excalidraw') {
        downloadScene(scene.title, scene.sceneJson)
        return
      }
      if (format === 'svg') {
        const envelope = parseDrawioEnvelope(scene.sceneJson)
        const cleanSvg = envelope?.previewSvg ? sanitizeDrawioPreviewSvg(envelope.previewSvg) : ''
        if (!cleanSvg) throw new Error('当前 Draw.io 画板暂无可导出的 SVG，请打开画板后重试')
        downloadBlob(scene.title, 'svg', new Blob([cleanSvg], { type: 'image/svg+xml;charset=utf-8' }))
        return
      }
      const { renderDrawingSnapshotBlob } = await import('@/utils/drawingImageExport')
      if (!sameOwner()) return
      const blob = await renderDrawingSnapshotBlob(scene.sceneJson)
      if (!blob) throw new Error('当前 Draw.io 画板暂无可导出的 PNG，请打开画板后重试')
      if (sameOwner()) downloadBlob(scene.title, 'png', blob)
      return
    }
    if (format === 'excalidraw') {
      downloadScene(scene.title, scene.sceneJson)
    } else {
      const { renderDrawingImage } = await import('@/utils/drawingImageExport')
      if (!sameOwner()) return
      const blob = await renderDrawingImage(scene.sceneJson, format)
      if (sameOwner()) downloadBlob(scene.title, format, blob)
    }
  } catch (cause) {
    if (sameOwner()) exportError.value = message(cause, '导出失败，请重试')
  } finally {
    exporting.value = false
  }
}
function shareActions(file: DrawingFileSummary, disabled = false) {
  if (!owner || !sameOwner() || (file.id === current.value?.id && current.value.canShare === false)) return []
  return [
    { id: 'chat', label: '分享到聊天', icon: 'ri-chat-forward-line', disabled, run: () => { chatDrawingId.value = file.id } },
    { id: 'share', label: '分享链接', icon: 'ri-share-forward-line', disabled, run: () => { sharing.value = file } },
  ]
}
function openShareMenu(event: MouseEvent) {
  if (!current.value || !(event.currentTarget instanceof HTMLElement)) return
  void contextMenu.value?.openAt(event, '分享草图', shareActions(current.value), event.currentTarget)
}
function openFileMenu(event: MouseEvent | KeyboardEvent, file: DrawingFileSummary, anchor?: HTMLElement) {
  const disabled = actionBusy.value || transitioning.value || !!deletingId.value || restoringVersion.value !== null
  void contextMenu.value?.openAt(event, file.title, [
    ...(!props.embedded ? [{
      id: 'float',
      label: '悬浮打开',
      icon: 'ri-picture-in-picture-line',
      disabled: disabled || tabsBusy.value || !!drawingWindow?.moving,
      run: () => { void detachDrawing(file.id, true) },
    }] : []),
    { id: 'new-group', label: '新建分组', icon: 'ri-folder-add-line', disabled: groupLoading.value || !!groupError.value, run: () => showDialog('new-group') },
    { id: 'rename', label: '重命名', icon: 'ri-edit-line', disabled, run: () => showDialog('rename-file', file.id, file.title) },
    ...shareActions(file, disabled),
    ...exportActions(file, disabled),
    { id: 'copy', label: '复制当前文件', icon: 'ri-file-copy-line', disabled, run: () => duplicateFile(file) },
    { id: 'up', label: '上移', icon: 'ri-arrow-up-line', disabled: disabled || !!search.value.trim(), run: () => shiftItem('file', file.id, -1) },
    { id: 'down', label: '下移', icon: 'ri-arrow-down-line', disabled: disabled || !!search.value.trim(), run: () => shiftItem('file', file.id, 1) },
    ...(!groupLoading.value && !groupError.value ? [
      { id: 'ungroup', label: '移至未分组', icon: 'ri-folder-transfer-line', disabled: !assignments.value[file.id], separatorBefore: true, run: () => { void changeGroup(file, null) } },
      ...groups.value.map(group => ({ id: `move:${group.id}`, label: `移至 ${group.name}`, icon: 'ri-folder-transfer-line', disabled: assignments.value[file.id] === group.id, run: () => { void changeGroup(file, group.id) } })),
    ] : []),
    ...(!props.embedded ? [
      { id: 'delete', label: '删除', icon: 'ri-delete-bin-line', danger: true, separatorBefore: true, disabled, run: () => confirmRemoveFile(file) },
    ] : []),
  ], anchor)
}
function confirmDeleteGroup(group: DrawingGroup) {
  if (!group.id) return
  const count = files.value.filter(file => assignments.value[file.id] === group.id).length
  confirmAction({
    title: '删除分组',
    confirmLabel: '删除分组',
    danger: true,
    description: count > 0
      ? `确定删除分组「${group.name}」？该分组下的 ${count} 张画板不会被删除，将保留并移至「未分组」。`
      : `确定删除分组「${group.name}」？删除后无法恢复。`,
    run: async () => {
      if (!sameOwner() || actionBusy.value) return
      actionBusy.value = true
      try {
        await deleteDrawingGroup(group.id)
        if (!sameOwner()) return
        groups.value = groups.value.filter(item => item.id !== group.id)
        const nextAssignments = { ...assignments.value }
        for (const [fileId, assignedGroupId] of Object.entries(nextAssignments)) {
          if (assignedGroupId === group.id) delete nextAssignments[fileId]
        }
        assignments.value = nextAssignments
        order.value = order.value.filter(key => key !== `g:${group.id}`)
        delete groupCollapsed.value[group.id]
        if (dialogMode.value === 'rename-group' && dialogTarget.value === group.id) dialogMode.value = null
        toast(
          count > 0
            ? `已删除分组「${group.name}」，${count} 张画板已移至「未分组」`
            : `已删除分组「${group.name}」`,
          'ri-delete-bin-line',
        )
      } catch (cause) {
        throw new Error(message(cause, '删除分组失败，请重试'))
      } finally {
        actionBusy.value = false
      }
    },
  })
}
function openGroupMenu(event: MouseEvent | KeyboardEvent, group: DrawingGroup, anchor?: HTMLElement) {
  if (!group.id) return
  void contextMenu.value?.openAt(event, group.name, [
    { id: 'new', label: '新建分组', icon: 'ri-folder-add-line', disabled: actionBusy.value, run: () => showDialog('new-group') },
    { id: 'rename', label: '重命名分组', icon: 'ri-edit-line', disabled: actionBusy.value, run: () => showDialog('rename-group', group.id, group.name) },
    { id: 'new-file', label: '在此分组新建草图', icon: 'ri-file-add-line', disabled: actionBusy.value, run: () => newFile(group.id) },
    { id: 'up', label: '上移分组', icon: 'ri-arrow-up-line', disabled: actionBusy.value || !!search.value.trim(), run: () => shiftItem('group', group.id, -1) },
    { id: 'down', label: '下移分组', icon: 'ri-arrow-down-line', disabled: actionBusy.value || !!search.value.trim(), run: () => shiftItem('group', group.id, 1) },
    { id: 'delete', label: '删除分组', icon: 'ri-delete-bin-line', danger: true, separatorBefore: true, disabled: actionBusy.value, run: () => confirmDeleteGroup(group) },
  ], anchor)
}
function menuFromButton(event: MouseEvent, file: DrawingFileSummary) { openFileMenu(event, file, event.currentTarget as HTMLElement) }
const activeId = ref('')
const current = ref<DrawingFile | null>(null)
const sceneJson = ref('')
const revision = ref(1)
const canvasKey = ref('empty')
let activeBytes = 0
const loadingList = ref(true)
const loadingFile = ref(false)
const creating = ref(false)
const photoOpen = ref(false)
const photoFitId = ref<string>()
const sidebarOpen = ref(!props.embedded && !props.initialSidebarCollapsed)
const syncState = ref<SyncState>('loading')
const error = ref('')
const dirty = ref(false)
const parked = new Set(restored.ids)
let replaying: Promise<void> | undefined
let replayId = ''
const openingId = ref('')
const localView = ref(false)
const recovery = createReadRecovery<'probe' | 'save' | 'open' | 'directory' | 'groups' | 'parked' | 'local'>({
  pending: new Set(),
  identity: () => sameOwner() ? owner : '',
  available: () => sameOwner() && !document.hidden && (connected.value || !!openFailure.value || localView.value || waitingForNetwork.value),
  failed: job => {
    if (job === 'probe') return !connected.value && dirty.value && !conflict.value
    if (job === 'parked') return parked.size > 0
    if (job === 'local') return localView.value
    if (job === 'directory') return !!listError.value && !loadingList.value
    if (job === 'groups') return !!groupError.value && !groupLoading.value
    if (job === 'open') return !!openFailure.value && !transitioning.value
    return dirty.value && !conflict.value && waitingForNetwork.value
  },
  retry: async job => {
    if (job === 'probe') {
      const file = current.value
      if (file) {
        try {
          await fetchDrawing(file.id, undefined, file)
        } catch (cause) {
          // A rejected read is also evidence of connectivity. Let the write
          // path report permission and version errors instead of retrying silently.
          if (isTransientReadFailure(cause)) throw cause
        }
        if (sameOwner() && current.value?.id === file.id) confirmDrawingConnection()
      }
    } else if (job === 'parked') await syncParked()
    else if (job === 'local') await refreshOnReturn()
    else if (job === 'directory') await loadDirectory()
    else if (job === 'groups') await loadGroups()
    else if (job === 'open') { if (openFailure.value) await openFile(openFailure.value.id) }
    else await saveNow()
  },
})
const page = ref<HTMLElement | null>(null)
const titleInput = ref<HTMLInputElement | null>(null)
const editingTitle = ref(false)
const titleDraft = ref('')
const renaming = ref(false)
const isFullscreen = ref(false)
const versions = ref<DrawingFileVersion[]>([])
const loadingVersions = ref(false)
const versionMenu = ref<HTMLDetailsElement | null>(null)
let versionsRequest = 0
const restoringVersion = ref<number | null>(null)
let loadToken = 0
let openingRequest: AbortController | undefined
const openFailure = ref<{ id: string; message: string }>()
let canvasGeneration = 0
let readyCanvasKey = ''
interface DrawioCanvasHandle {
  exportFile?: (format: 'png' | 'svg' | 'drawio') => Promise<void>
  openImportDialog?: (mode?: 'paste' | 'file') => void
  flush?: () => void
}
const drawioRefs = new Map<string, DrawioCanvasHandle>()
function setDrawioRef(key: string, instance: unknown) {
  if (instance && typeof instance === 'object') drawioRefs.set(key, instance as DrawioCanvasHandle)
  else drawioRefs.delete(key)
}
function resolveLayerEngine(file?: Pick<DrawingFileSummary, 'engine'> | null, scene?: string): DrawingEngine {
  return file?.engine === 'drawio' || isDrawioSceneJson(scene) ? 'drawio' : 'excalidraw'
}
const currentEngine = computed<DrawingEngine>(() => resolveLayerEngine(current.value, sceneJson.value))
const isDrawio = computed(() => currentEngine.value === 'drawio')
const activeCanvas = computed(() => current.value
  ? {
      key: canvasKey.value, sceneJson: sceneJson.value, name: current.value.title,
      engine: currentEngine.value,
      viewportScope: !props.embedded && owner ? JSON.stringify([accountId, owner, current.value.id]) : undefined,
    }
  : undefined)
type CachedDrawing = {
  file: DrawingFile
  canvas?: NonNullable<typeof activeCanvas.value> & { tidy?: DrawingTidyCanvas; bytes: number }
}
const cachedDrawings = shallowReactive(new Map<string, CachedDrawing>())
const tabs = computed(() => {
  const available = new Map(files.value.map(file => [file.id, file]))
  return openIds.value.flatMap(id => {
    const file = available.get(id)
    return file ? [{ id, title: file.title, icon: file.engine === 'drawio' ? 'ri-flow-chart' : undefined }] : []
  })
})
const tabPanelId = useId()
const tabsBusy = computed(() => transitioning.value || !!deletingId.value || restoringVersion.value !== null || renaming.value)
const coverCanvasKey = ref('')
const awaitingCanvas = ref(false)
const openingCanvas = computed(() => loadingFile.value || awaitingCanvas.value)
const openingTitle = computed(() => openingId.value
  ? files.value.find(file => file.id === openingId.value)?.title
  : current.value?.title)
const canvasLayers = computed(() => [
  ...Array.from(cachedDrawings.values(), drawing => drawing.canvas), activeCanvas.value,
].filter(layer => layer !== undefined))
const tidyCanvas = shallowRef<DrawingTidyCanvas>()
const tidyDialog = ref<'route' | 'layout' | 'ai'>()
const tidyBusy = ref(false)
let tidyRequest: AbortController | undefined

function cancelTidy() {
  tidyRequest?.abort()
  tidyRequest = undefined
  tidyBusy.value = false
  tidyDialog.value = undefined
}

watch(canvasKey, () => {
  activeBytes = 0
  cancelTidy()
  tidyCanvas.value = undefined
  coverCanvasKey.value = ''
}, { flush: 'sync' })
watch(current, (file, previous) => {
  if (!file) cancelTidy()
  else if (sameOwner() && !props.embedded && (file.id !== previous?.id || file.revision !== previous.revision || file.title !== previous.title)) {
    if (file.createdAt) void writeDrawingSnapshot(snapshotScope, file).catch(() => {})
  }
})
onBeforeUnmount(cancelTidy)

async function quickTidy() {
  const canvas = tidyCanvas.value
  if (!canvas || tidyBusy.value || transitioning.value || restoringVersion.value !== null || deletingId.value) return
  if (!canvas.hasSelection()) {
    toast('先框选或多选要整理的内容。')
    return
  }
  const request = new AbortController()
  tidyRequest = request
  tidyBusy.value = true
  try {
    const result = await canvas.prepare({ mode: 'light', scope: 'selection' }, request.signal)
    if (request.signal.aborted) return
    result.apply()
    toast(result.changed
      ? `整理完成。移动 ${result.moved} 个图形，重新布线 ${result.routed} 条。`
      : '当前选区没有可安全改善的布局。')
  } catch (cause) {
    if (!request.signal.aborted) toast(message(cause, '整理失败，请重试。'), 'ri-error-warning-line')
  } finally {
    if (tidyRequest === request) {
      tidyRequest = undefined
      tidyBusy.value = false
    }
  }
}

function openMoreMenu(event: MouseEvent) {
  const file = current.value
  if (!file || !(event.currentTarget instanceof HTMLElement)) return
  const disabled = transitioning.value || !!deletingId.value || restoringVersion.value !== null
  const tidyDisabled = disabled || !tidyCanvas.value || tidyBusy.value
  const style = getComputedStyle(event.currentTarget)
  const compact = style.getPropertyValue('--compact-tools').trim() === '1'
  const narrow = style.getPropertyValue('--narrow-tools').trim() === '1'
  const modes = [['objects', '对象吸附'], ['grid', '网格吸附'], ['off', '关闭吸附']] as const
  const activeDrawio = isDrawio.value ? drawioRefs.get(canvasKey.value) : undefined
  void contextMenu.value?.openAt(event, '更多操作', [
    ...(isDrawio.value
      ? [
          { id: 'drawio:import-file', label: '导入 .drawio 文件', icon: 'ri-file-upload-line', disabled, run: () => activeDrawio?.openImportDialog?.('file') },
          { id: 'drawio:paste-xml', label: '粘贴 AI XML', icon: 'ri-code-s-slash-line', disabled, run: () => activeDrawio?.openImportDialog?.('paste') },
        ]
      : [
          { id: 'tidy:layout', label: '智能排版', icon: 'ri-magic-line', disabled: tidyDisabled, run: () => { tidyDialog.value = 'layout' } },
          { id: 'tidy:ai', label: 'AI 整理', icon: 'ri-sparkling-2-line', disabled: tidyDisabled, run: () => { tidyDialog.value = 'ai' } },
          { id: 'tidy:light', label: '轻量整理', icon: 'ri-align-top', disabled: tidyDisabled, run: quickTidy },
          { id: 'tidy:route', label: '只整理连线', icon: 'ri-route-line', disabled: tidyDisabled, run: () => { tidyDialog.value = 'route' } },
        ]),
    ...(narrow ? [{ id: 'fullscreen', label: '全屏演示', icon: 'ri-fullscreen-line', run: toggleFullscreen }] : []),
    ...(compact && !isDrawio.value ? modes.map(([mode, label], index) => ({
      id: 'snap:' + mode, label, checked: snapMode.value === mode, separatorBefore: index === 0,
      run: () => { snapMode.value = mode },
    })) : []),
    ...(compact && drawingWindow ? [{ id: 'detach', label: '在独立窗口打开草图', icon: 'ri-window-2-line',
      disabled: tabsBusy.value || drawingWindow.moving, run: () => detachDrawing() }] : []),
    ...(compact && props.inWorkspace && !props.externalTitle ? [{ id: 'knowledge', label: file.docId ? '在知识库定位' : '存入知识库',
      icon: 'ri-book-marked-line', disabled: tabsBusy.value || !!deletingId.value, run: openInKnowledge }] : []),
    ...(compact ? exportActions(file, disabled) : []),
    ...(compact && !file.docId && !props.embedded ? [{ id: 'delete', label: '删除', icon: 'ri-delete-bin-line', danger: true,
      separatorBefore: true, disabled, run: () => confirmRemoveFile(file) }] : []),
  ], event.currentTarget)
}
let saveTimer: number | undefined
let draftTimer: number | undefined
let savePromise: Promise<void> | null = null

// A recoverable transport error needs no action once the current edit is durable.
const backgroundSync = computed(() => dirty.value && !conflict.value && !draftError.value &&
  draftScene.value === sceneJson.value && waitingForNetwork.value)
const showErrorBanner = computed(() => Boolean(error.value && (!waitingForNetwork.value || conflict.value)))
const syncMeta = computed(
  () =>
    ({
      loading: { text: '正在读取云端文件', icon: 'ri-loader-4-line' },
      dirty: {
        text: draftScene.value === sceneJson.value ? '待同步 · 本机草稿已记录' : '尚未保存',
        icon: 'ri-edit-circle-line',
      },
      saving: { text: draftScene.value === sceneJson.value && !draftError.value ? '已存本机 · 后台同步' : '正在记录修改', icon: 'ri-cloud-line' },
      saved: { text: localView.value ? '本机副本' : '已保存到账号', icon: 'ri-cloud-line' },
      error: {
        text:
          draftScene.value === sceneJson.value
            ? '保存失败 · 本机草稿已记录'
            : '保存失败 · 请勿关闭页面',
        icon: 'ri-error-warning-line',
      },
      conflict: { text: '云端已有新版本，未覆盖', icon: 'ri-git-merge-line' },
    })[syncState.value],
)
// 顶部红色横幅已展示详细冲突/错误说明时，Draw.io 子状态条收口为精简状态，避免重复刷屏。
const drawioSyncStatusText = computed(() => {
  if (showErrorBanner.value && syncState.value === 'conflict') return '版本冲突 · 仅本机预览'
  if (showErrorBanner.value && syncState.value === 'error') return '保存异常 · 草稿已保留'
  return syncMeta.value.text
})

function isDrawingEngineMismatch(errorText: string): boolean {
  return /Draw\.io\s*格式|Excalidraw\s*格式|不能写入|升级\s*WAO\s*客户端|引擎不匹配/i.test(errorText)
}

function isDrawingVersionConflict(cause: unknown, errorText: string): boolean {
  if (isDrawingEngineMismatch(errorText)) return false
  const status = cause as { response?: { status?: number }; status?: number }
  const code = status?.response?.status ?? status?.status
  if (code === 409) return true
  return /其它页面|其他页面|版本冲突|内容已修改|远端已更新/.test(errorText)
}

function updateRenamedDrawing(file: DrawingFileSummary) {
  updateSummary(file)
  // 关联画板改名也会递增文档修订，重新读取以免标题与修订不匹配。
  if (file.docId && data.apiLive && !data.docPending(file.docId)) void data.ensureDocLoaded(file.docId)
}

function updateSummary(file: DrawingFile | DrawingFileSummary) {
  const { id, title, engine, revision, createdAt, updatedAt, kbId, docId } = file
  const summary: DrawingFileSummary = { id, title, ...(engine ? { engine } : {}), revision, createdAt, updatedAt, kbId, docId }
  const index = files.value.findIndex((item) => item.id === file.id)
  if (index >= 0) files.value.splice(index, 1, summary)
  else files.value.push(summary)
  files.value.sort((left, right) => left.createdAt.localeCompare(right.createdAt) || left.id.localeCompare(right.id))
}

function message(cause: unknown, fallback: string) {
  return cause instanceof Error ? cause.message : fallback
}

async function loadDirectory() {
  loadingList.value = true
  listError.value = ''
  try {
    const loaded = await fetchDrawings()
    if (!sameOwner()) return null
    confirmDrawingConnection()
    files.value = loaded.sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))
    if (current.value) {
      const summary = loaded.find((file) => file.id === current.value?.id)
      if (!summary || summary.revision < current.value.revision ||
          (summary.revision === current.value.revision && summary.updatedAt < current.value.updatedAt)) {
        updateSummary(current.value)
      }
    }
    return loaded
  } catch (cause) {
    if (sameOwner()) {
      listError.value = message(cause, '草图文件列表读取失败')
      recovery.queue('directory', cause)
      if (!files.value.length && !restored.legacy && isTransientReadFailure(cause)) {
        const stored = await Promise.all(openIds.value.map(id => readDrawingSnapshot(snapshotScope, id).catch(() => undefined)))
        if (sameOwner()) for (const file of stored) {
          if (file?.title && file.createdAt && file.updatedAt && openIds.value.includes(file.id) && !files.value.some(f => f.id === file.id)) updateSummary(file as DrawingFile)
        }
      }
    }
    return null
  } finally {
    loadingList.value = false
  }
}

// Earlier versions kept just the most recent scene. Populate missing copies of the
// restored tabs after the directory confirms access, without delaying the active canvas.
async function warmRestoredTabs(allowed: Set<string>) {
  for (const id of restored.ids) {
    const eligible = () => sameOwner() && connected.value && allowed.has(id) && openIds.value.includes(id) &&
      id !== activeId.value && id !== openingId.value
    if (!eligible()) continue
    try {
      const known = await readDrawingSnapshot(snapshotScope, id)
      if (known?.title || !eligible()) continue
      const remote = await fetchDrawing(id, undefined, known)
      if (eligible()) await writeDrawingSnapshot(snapshotScope, remote)
    } catch { /* a later online visit retries missing copies */ }
  }
}

async function loadList() {
  if (props.embedded && props.drawingId) {
    try { await openFile(props.drawingId) }
    finally { loadingList.value = false }
    return
  }
  const queryDrawing = localRoute ? localRoute.query.drawing : new URLSearchParams(window.location.search).get('drawing')
  const requested = typeof queryDrawing === 'string' ? queryDrawing : ''
  const remembered = rememberedId
  const directory = loadDirectory().then(loaded => {
    if (loaded && sameOwner()) {
      const allowed = new Set(loaded.map(file => file.id))
      if ('serviceWorker' in navigator) void warmRestoredTabs(allowed)
      for (const id of [...openIds.value]) {
        if (!allowed.has(id) && id !== remembered && id !== current.value?.id) releaseTab(id)
      }
    }
    return loaded
  })
  if (current.value) { await directory; return }
  if (requested) {
    handledRouteDrawing = requested
    await Promise.all([directory, openFile(requested)])
  } else if (remembered) {
    // Pre-upgrade last-file IDs were scoped to the member only. Validate them
    // against the directory before migrating into the account workspace.
    const eligible = restored.legacy ? directory.then(loaded => {
      if (!loaded || !sameOwner()) return false
      if (loaded.some(file => file.id === remembered)) return true
      releaseTab(remembered)
      return false
    }) : true
    await openFile(remembered, eligible)
    await directory
    if (!current.value && !rememberedId && sameOwner() && openIds.value[0]) await openFile(openIds.value[0])
  } else await directory
}

async function openFile(id: string, eligible: boolean | Promise<boolean> = true) {
  if (
    !sameOwner() ||
    tabsBusy.value
  )
    return
  if (activeId.value === id && current.value && !loadingFile.value) {
    sidebarOpen.value = (page.value?.clientWidth || window.innerWidth) > 760
    return
  }
  const linkAtStart = localRoute?.query.drawing
  const token = ++loadToken
  ++backgroundRequest
  const request = new AbortController()
  openingRequest = request
  transitioning.value = true
  loadingFile.value = true
  openFailure.value = undefined
  clearTimeout(saveTimer)
  const summary = files.value.find(file => file.id === id)
  if (summary?.engine === 'drawio' || isDrawioSceneJson(props.initialFile?.sceneJson)) warmDrawioCanvas()
  else warmCanvas()

  openingId.value = id
  let usedLocalCache = false
  const settled = settleEdits(true)
  const cached = cachedDrawings.get(id)
  const localFile = localDrawings()?.file(id)
  const preloaded = props.initialFile?.id === id && typeof props.initialFile.sceneJson === 'string'
    ? props.initialFile : undefined
  const instant = preloaded
    ? { ...preloaded, ...summary, sceneJson: preloaded.sceneJson }
    : localFile && (!summary || summary.revision === localFile.revision)
      && !(restored.legacy && id === restored.active) && replayId !== id
      ? { ...localFile, ...summary, sceneJson: localFile.sceneJson } : undefined
  const remoteRequest = (async () => {
    if (instant) return { file: instant, local: true }
    if (replayId === id) await replaying
    const known = cached?.file ?? (!props.embedded && openIds.value.includes(id)
      ? await readDrawingSnapshot(snapshotScope, id).catch(() => undefined) : undefined)
    if (request.signal.aborted) throw new DOMException('Aborted', 'AbortError')
    const canReadLocal = !!known?.title && !!known.createdAt && !!known.updatedAt &&
      openIds.value.includes(id) && !props.embedded && !(restored.legacy && id === restored.active)
    let fallbackTimer: ReturnType<typeof setTimeout> | undefined
    try {
      const fetchFile = known ? fetchDrawing(id, request.signal, known) : fetchDrawing(id, request.signal)
      const file = await (canReadLocal ? Promise.race([fetchFile, new Promise<never>((_, reject) => {
        fallbackTimer = setTimeout(() => reject(new Error('读取云端超时')), 1200)
      })]) : fetchFile)
      return { file, local: false }
    } catch (cause) {
      if (!isTransientReadFailure(cause)) throw cause
      if (canReadLocal) return { file: known as DrawingFile, local: true }
      if (!connected.value) throw new Error('网络暂时不可用，本机没有可用的草图副本。可重试读取。')
      throw cause
    } finally { clearTimeout(fallbackTimer) }
  })()
  const mayMigrate = Promise.all([remoteRequest, settled, eligible]).then(
    ([remote, saved, allowed]) => saved && allowed && !remote.local && !remote.file.docId && sameOwner() && !request.signal.aborted,
    () => false,
  )
  const draftRequest = readDrawingDraft(owner, id, mayMigrate).catch(() => null)
  const target = Promise.all([remoteRequest, draftRequest]).then(
    ([remote, draft]) => ({ remote, draft }),
    (cause: unknown) => ({ cause }),
  )
  try {
    if (!(await settled) || !(await eligible)) return
    const loaded = await target
    if ('cause' in loaded) throw loaded.cause
    if (token !== loadToken || !sameOwner()) return
    let { remote: { file: remote, local }, draft } = loaded
    // 若通过预览缓存快速首屏打开但本机存在草稿，先向云端核验最新版本，避免用旧预览误判为冲突。
    if (local && draft && connected.value) {
      try {
        remote = await fetchDrawing(id, request.signal)
        local = false
      } catch (cause) {
        if (!isTransientReadFailure(cause)) throw cause
      }
      if (token !== loadToken || !sameOwner()) return
    }
    usedLocalCache = local
    const targetScene = draft?.sceneJson ?? remote.sceneJson
    const targetDirty = !!draft && !sameDrawingContent(targetScene, remote.sceneJson)
    const targetPendingSave = targetDirty ? draft?.pendingSave : undefined
    const pendingConfirmed = !!targetPendingSave && sameDrawingContent(targetPendingSave.sceneJson, remote.sceneJson)
    const selfConvergedDraft = Boolean(
      draft &&
      targetDirty &&
      !pendingConfirmed &&
      remote.syncedFromRevision != null &&
      draft.revision === remote.syncedFromRevision,
    )

    if (draft && !targetDirty && !local) await clearDraft(id)
    if ((dirty.value || editingTitle.value) && !(await settleEdits(true))) return
    if (token !== loadToken || !sameOwner()) return
    const mounted = cachedDrawings.get(id)?.canvas
    const reusable = cached && mounted && mounted === cached.canvas && !targetDirty &&
      cached.file.revision === remote.revision && cached.file.sceneJson === remote.sceneJson &&
      (!draft || draft.sceneJson === mounted.sceneJson) ? mounted : undefined
    const outgoing = activeCanvas.value?.key === readyCanvasKey ? activeCanvas.value : undefined
    const cover = outgoing?.key ?? coverCanvasKey.value
    cachedDrawings.delete(id)
    if (!props.embedded) {
      if (current.value) {
        if (dirty.value) parked.add(current.value.id)
        cachedDrawings.set(current.value.id, {
          file: current.value,
          canvas: outgoing && { ...outgoing, tidy: tidyCanvas.value, bytes: activeBytes },
        })
      }
      if (!openIds.value.includes(id)) openIds.value.push(id)
    }
    activeId.value = id
    current.value = remote
    if (!props.embedded) {
      rememberDrawing(id)
      if (localRoute?.query.drawing === linkAtStart) syncDrawingLink(id)
    }
    titleDraft.value = remote.title
    sceneJson.value = targetScene
    dirty.value = targetDirty
    pendingSave = pendingConfirmed
      ? undefined
      : selfConvergedDraft && targetPendingSave && targetPendingSave.revision === remote.syncedFromRevision
        ? { ...targetPendingSave, revision: remote.revision }
        : targetPendingSave
    revision.value = draft && targetDirty && !pendingConfirmed && !selfConvergedDraft ? draft.revision : remote.revision
    draftScene.value = draft?.sceneJson ?? ''
    durableRevision = draft?.revision ?? 0
    durablePending = draft?.pendingSave
    localView.value = local && (!instant || !connected.value)
    if (!local) confirmDrawingConnection()
    else if (!instant || !connected.value) recovery.queue('local', new Error('offline'))
    parked.delete(id)
    waitingForNetwork.value = localView.value && targetDirty
    draftError.value = ''
    error.value = ''
    ++versionsRequest
    versions.value = []
    versionsError.value = ''
    loadingVersions.value = false
    canvasKey.value = reusable?.key ?? `${id}:${++canvasGeneration}`
    activeBytes = reusable?.bytes ?? 0
    awaitingCanvas.value = !reusable
    if (reusable) canvasReady(reusable.key, reusable.tidy)
    else if (cover && canvasLayers.value.some(layer => layer.key === cover)) coverCanvasKey.value = cover
    updateSummary(remote)
    if (!local) emit('synced', remote)

    conflict.value = dirty.value && revision.value !== remote.revision && (!local || revision.value < remote.revision)
    if (conflict.value) {
      syncState.value = 'conflict'
      error.value = '本机草稿基于旧版本，云端已有更新。当前先展示本机草稿，不会覆盖云端。'
    } else {
      syncState.value = dirty.value ? 'dirty' : 'saved'
    }
    if (pendingConfirmed || selfConvergedDraft) await persistDraft()
    sidebarOpen.value = (page.value?.clientWidth || window.innerWidth) > 760 && sidebarOpen.value
  } catch (cause) {
    if (token !== loadToken || !sameOwner()) return
    const status = (cause as { status?: number })?.status
    if (status === 403 || status === 404) releaseTab(id)
    openFailure.value = { id, message: message(cause, '草图文件读取失败') }
    recovery.queue('open', cause)
  } finally {
    request.abort()
    if (openingRequest === request) openingRequest = undefined
    if (token === loadToken) {
      loadingFile.value = false
      transitioning.value = false
      openingId.value = ''
      if (usedLocalCache && instant && current.value?.id === id && sameOwner() && connected.value) void refreshOnReturn(!!preloaded)
      if (connected.value && parked.size) void syncParked()
    }
  }
}

function syncDrawingLink(id: string) {
  if (!localRouter || !localRoute?.query.drawing || localRoute.query.drawing === id || !pageVisible.value) return
  // Keep the old query marked as handled until the router publishes the new one.
  void localRouter.replace({ path: localRoute.path, query: { ...localRoute.query, drawing: id || undefined }, hash: localRoute.hash })
}

function releaseTab(id: string) {
  if (cachedDrawings.get(id)?.canvas?.key === coverCanvasKey.value) coverCanvasKey.value = ''
  cachedDrawings.delete(id)
  if (!props.embedded) {
    openIds.value = openIds.value.filter(item => item !== id)
    rememberDrawing(rememberedId === id ? '' : rememberedId)
    void forgetDrawingSnapshot(snapshotScope, id).catch(() => {})
  }
}

function adjacentTab(id: string) {
  const index = tabs.value.findIndex(tab => tab.id === id)
  return tabs.value[index + 1]?.id ?? tabs.value[index - 1]?.id
}

function resetActiveDrawing() {
  ++backgroundRequest
  activeId.value = ''
  current.value = null
  sceneJson.value = ''
  awaitingCanvas.value = false
  canvasKey.value = 'empty'
  syncState.value = 'saved'
  dirty.value = false
  conflict.value = false
  pendingSave = undefined
  error.value = ''
  draftScene.value = ''
  draftError.value = ''
}

function closeActiveDrawing() {
  if (tabsBusy.value || creating.value || actionBusy.value || dialogMode.value || photoOpen.value ||
    tidyDialog.value || confirmation.value || collection.value || sharing.value || chatDrawingId.value || trashOpen.value) return true
  if (!activeId.value) return false
  void closeDrawingTab(activeId.value)
  return true
}
if (!props.embedded) useContentTabClose(closeActiveDrawing)

async function closeDrawingTab(id: string) {
  if (!sameOwner() || tabsBusy.value) return
  const restoreTitleFocus = tabs.value.length === 2 && !!page.value?.querySelector('.drawing-tabs :focus')
  if (id !== activeId.value) {
    releaseTab(id)
    if (restoreTitleFocus) await nextTick(() => page.value?.querySelector<HTMLButtonElement>('.title-trigger')?.focus())
    if (openFailure.value?.id === id) openFailure.value = undefined
    return
  }
  transitioning.value = true
  try {
    window.dispatchEvent(new Event('wao-flush-drawing'))
    await nextTick()
    if (conflict.value) {
      if (dirty.value) await persistDraft()
    } else if (!(await settleEdits())) {
      if (!conflict.value) return
      if (dirty.value) await persistDraft()
    }
    if (!sameOwner()) return
    const nextId = adjacentTab(id)
    releaseTab(id)
    openFailure.value = undefined
    resetActiveDrawing()
    transitioning.value = false
    if (!nextId) syncDrawingLink('')
    if (nextId) {
      await openFile(nextId)
      if (restoreTitleFocus && document.activeElement === document.body) page.value?.querySelector<HTMLButtonElement>('.title-trigger')?.focus()
    } else await nextTick(() => page.value?.querySelector<HTMLButtonElement>('.file-open, button[aria-label="展开文件列表"]')?.focus())
  } finally {
    transitioning.value = false
  }
}

async function loadVersions(id = activeId.value, force = false) {
  if (!id || (!force && !versionMenu.value?.open)) return
  const request = ++versionsRequest
  const isCurrent = () => request === versionsRequest && activeId.value === id && sameOwner()
  loadingVersions.value = true
  versionsError.value = ''
  try {
    const loaded = await fetchDrawingVersions(id)
    if (isCurrent()) versions.value = loaded
  } catch (cause) {
    if (isCurrent())
      versionsError.value = message(cause, '草图版本读取失败')
  } finally {
    if (isCurrent()) loadingVersions.value = false
  }
}

function persistDraft() {
  clearTimeout(draftTimer)
  if (!current.value || !dirty.value) return Promise.resolve(true)
  const id = current.value.id
  const capturedScene = sceneJson.value
  const capturedRevision = revision.value
  const capturedPending = pendingSave
  const operation = draftQueue
    .then(() =>
      writeDrawingDraft({
        id,
        memberId: owner,
        sceneJson: capturedScene,
        revision: capturedRevision,
        ...(capturedPending ? { pendingSave: capturedPending } : {}),
        updatedAt: Date.now(),
      }),
    )
    .then(
      () => {
        if (activeId.value === id && sceneJson.value === capturedScene) {
          draftScene.value = capturedScene
          durableRevision = capturedRevision
          durablePending = capturedPending
          draftError.value = ''
        }
        return true
      },
      () => {
        if (activeId.value === id)
          draftError.value = '本机草稿未能写入。请保持页面打开，保存到账号或下载备份。'
        return false
      },
    )
  draftQueue = operation
  return operation
}

async function clearDraft(id: string) {
  if (activeId.value === id) clearTimeout(draftTimer)
  const operation = draftQueue.then(() => removeDrawingDraft(owner, id)).catch(() => undefined)
  draftQueue = operation
  await operation
}

function scheduleDraft() {
  clearTimeout(draftTimer)
  draftTimer = window.setTimeout(() => void persistDraft(), 180)
}

function scheduleSave() {
  clearTimeout(saveTimer)
  saveTimer = window.setTimeout(() => void saveNow(), 1_100)
}

function canvasChanged(nextScene: string, immediateDraft = false) {
  if (
    !sameOwner() ||
    !current.value ||
    reloadingCloud.value ||
    deletingId.value ||
    restoringVersion.value !== null ||
    nextScene === sceneJson.value
  )
    return
  sceneJson.value = nextScene
  dirty.value = true
  if (!conflict.value) {
    error.value = ''
    syncState.value = savePromise ? 'saving' : 'dirty'
  }
  if (immediateDraft) void persistDraft()
  else scheduleDraft()
  if (!conflict.value) scheduleSave()
}

function canvasReady(key: string, canvas?: DrawingTidyCanvas) {
  if (key !== canvasKey.value) return
  tidyCanvas.value = canvas
  awaitingCanvas.value = false
  readyCanvasKey = key
  if (current.value?.id === photoFitId.value) photoFitId.value = undefined
  coverCanvasKey.value = ''
  trimDrawingCache()
  if (dirty.value && syncState.value === 'dirty') scheduleSave()
}

function canvasFootprint(key: string, bytes: number) {
  if (key !== canvasKey.value) return
  activeBytes = bytes
  if (readyCanvasKey === key && !coverCanvasKey.value) trimDrawingCache()
}

function trimDrawingCache() {
  const device = (navigator as Navigator & { deviceMemory?: number }).deviceMemory
  const budget = (device && device <= 4 ? 64 : device && device >= 8 ? 224 : 160) * 1024 ** 2
  let bytes = activeBytes
  // Keep at most five editors. Preserve more downloaded scenes without their editors.
  let editorCount = 1
  let renderedCharacters = sceneJson.value.length
  let cachedCharacters = 0
  for (const [id, drawing] of Array.from(cachedDrawings).reverse()) {
    const length = drawing.file.sceneJson.length
    if (cachedCharacters + length > 64 * 1024 * 1024) {
      cachedDrawings.delete(id)
      continue
    }
    cachedCharacters += length
    if (!drawing.canvas) continue
    if (bytes + drawing.canvas.bytes > budget || editorCount >= 5 || renderedCharacters + drawing.canvas.sceneJson.length > 24 * 1024 * 1024) {
      cachedDrawings.set(id, { file: drawing.file })
    } else {
      bytes += drawing.canvas.bytes
      editorCount++
      renderedCharacters += drawing.canvas.sceneJson.length
    }
  }
}

async function saveNow() {
  clearTimeout(saveTimer)
  if (!sameOwner() || !current.value || !dirty.value || conflict.value) return
  if (savePromise) {
    await savePromise
    return
  }

  const id = current.value.id
  if (!connected.value) {
    waitingForNetwork.value = true
    recovery.queue('probe', new Error('offline'))
    syncState.value = 'dirty'
    await persistDraft()
    return
  }
  savePromise = (async () => {
    while (sameOwner() && current.value?.id === id && dirty.value && !conflict.value) {
      // Retry the exact unconfirmed snapshot first. Sending newer edits with its
      // old revision would conflict with our own successful but timed-out save.
      const capturedScene = pendingSave?.sceneJson ?? sceneJson.value
      const capturedRevision = pendingSave?.revision ?? revision.value
      if (!pendingSave) {
        pendingSave = { sceneJson: capturedScene, revision: capturedRevision }
        void persistDraft()
      }
      const capturedTitle = current.value.title
      syncState.value = 'saving'
      error.value = ''
      try {
        const saved = await saveDrawing(id, capturedScene, capturedRevision)
        if (!sameOwner() || activeId.value !== id || !current.value) return
        if (saved.revision === capturedRevision && !sameDrawingContent(saved.sceneJson, capturedScene)) {
          throw new Error('云端服务版本过旧，未能保存 Draw.io 画板变更；当前本机草稿已保留，请先下载备份或稍后重试')
        }
        pendingSave = undefined
        waitingForNetwork.value = false
        localView.value = false
        recovery.succeeded('save')
        // A rename may finish while the scene response is in flight.
        if (current.value.title !== capturedTitle) saved.title = current.value.title
        updateSummary(saved)
        current.value = saved
        revision.value = saved.revision
        emit('synced', saved)
        if (sameDrawingContent(sceneJson.value, capturedScene)) {
          dirty.value = false
          syncState.value = 'saved'
          await clearDraft(id)
          // Edits can arrive while IndexedDB finishes removing the saved snapshot.
          if (dirty.value) await persistDraft()
          void loadVersions(id)
        } else {
          dirty.value = true
          syncState.value = 'dirty'
          await persistDraft()
        }
      } catch (cause) {
        if (!sameOwner() || activeId.value !== id) return
        dirty.value = true
        error.value = message(cause, '草图保存失败')
        const status = cause as { response?: { status?: number }; status?: number }
        const code = status?.response?.status ?? status?.status
        conflict.value = isDrawingVersionConflict(cause, error.value)
        if (conflict.value || (code && code < 500 && code !== 408 && code !== 429)) pendingSave = undefined
        waitingForNetwork.value = !conflict.value && isTransientReadFailure(cause)
        if (waitingForNetwork.value) recovery.queue('save', cause)
        syncState.value = conflict.value ? 'conflict' : waitingForNetwork.value ? 'dirty' : 'error'
        await persistDraft()
        return
      }
    }
  })()
  try {
    await savePromise
  } finally {
    savePromise = null
  }
}

// Parked tabs keep their own optimistic base and exact unconfirmed upload.
function syncParked() {
  if (replaying || !connected.value || !sameOwner() || props.embedded) return replaying
  replaying = (async () => {
    for (const id of [...parked]) {
      const eligible = () => sameOwner() && openIds.value.includes(id) && id !== activeId.value && id !== openingId.value
      if (!eligible()) continue
      replayId = id
      try {
        let draft = await readDrawingDraft(owner, id)
        if (!eligible()) continue
        if (draft) {
          let remote = await fetchDrawing(id)
          while (draft && eligible()) {
            if (sameDrawingContent(remote.sceneJson, draft.sceneJson)) {
              await writeDrawingSnapshot(snapshotScope, remote)
              if (eligible()) cachedDrawings.set(id, { file: remote })
              await acknowledgeDrawingDraft(draft)
              break
            }
            const pending = draft.pendingSave
            if (pending && sameDrawingContent(remote.sceneJson, pending.sceneJson)) {
              const next: DrawingDraft = { ...draft, pendingSave: undefined, revision: remote.revision }
              if (!await acknowledgeDrawingDraft(draft, next)) break
              draft = next
              continue
            }
            const expectedRev = pending?.revision ?? draft.revision
            if (remote.revision !== expectedRev) {
              if (remote.syncedFromRevision != null && expectedRev === remote.syncedFromRevision) {
                const next: DrawingDraft = {
                  ...draft,
                  revision: remote.revision,
                  ...(pending ? { pendingSave: { ...pending, revision: remote.revision } } : {}),
                }
                if (!await acknowledgeDrawingDraft(draft, next)) break
                draft = next
                continue
              }
              break
            }
            remote = await saveDrawing(id, pending?.sceneJson ?? draft.sceneJson, remote.revision)
            if (!sameOwner()) return
            await writeDrawingSnapshot(snapshotScope, remote)
            updateSummary(remote)
          }
        }
        parked.delete(id)
      } catch (cause) {
        if (isTransientReadFailure(cause)) recovery.queue('parked', cause)
        // Keep unsynced data. Opening the tab shows any conflict or permission error.
      }
    }
  })().finally(() => { replaying = undefined; replayId = '' })
  return replaying
}

async function settleEdits(allowOfflineSwitch = false) {
  if (editingTitle.value) {
    await saveTitle()
    if (editingTitle.value) return false
  }
  if (savePromise) await savePromise
  if (allowOfflineSwitch && dirty.value && !conflict.value && (!connected.value || waitingForNetwork.value)) {
    await persistDraft()
    return hasDurableScene()
  }
  if (dirty.value && !conflict.value) await saveNow()
  if (!dirty.value) return true
  await persistDraft()
  if (allowOfflineSwitch && waitingForNetwork.value && hasDurableScene()) return true
  error.value ||= '当前修改尚未保存。请重试保存，或下载备份后重新读取云端。'
  return false
}

// A one-shot desktop request stays in the active workspace, never in a URL or history.
const quickDrawing = inject<import('vue').Ref<boolean> | null>('wao-quick-drawing', null)
if (quickDrawing && !props.embedded) {
  watch([quickDrawing, pageVisible, loadingList, transitioning], ([requested, visible, loading, moving]) => {
    if (!requested || !visible || loading || moving) return
    quickDrawing.value = false
    void newFile()
  }, { immediate: true })
}

async function newFile(groupId?: string, engine?: DrawingEngine) {
  if (
    creating.value ||
    transitioning.value ||
    deletingId.value ||
    restoringVersion.value !== null ||
    reloadingCloud.value
  )
    return
  creating.value = true
  error.value = ''
  try {
    if (!(await settleEdits())) return
    const created = engine === 'drawio'
      ? await createDrawing(undefined, groupId, { engine: 'drawio' })
      : (groupId ? await createDrawing(undefined, groupId) : await createDrawing())
    if (!sameOwner()) return
    updateSummary(created)
    if (groupId) { assignments.value[created.id] = groupId; groupCollapsed.value[groupId] = false }
    await openFile(created.id)
    sidebarOpen.value = (page.value?.clientWidth || window.innerWidth) > 760
  } catch (cause) {
    error.value = message(cause, '新建结果未确认，请先刷新列表检查是否已创建草图')
  } finally {
    creating.value = false
  }
}

async function savePhotoDrawing(title: string, sceneJson: string, requestId: string) {
  if (!sameOwner() || creating.value || transitioning.value || actionBusy.value || deletingId.value ||
      restoringVersion.value !== null || reloadingCloud.value) {
    throw new Error('草图正在切换，请稍后再保存。')
  }
  creating.value = true
  try {
    if (!(await settleEdits()) || !sameOwner()) {
      throw new Error('当前草图有未保存的修改，请先处理后重试。')
    }
    const created = await createDrawing(title, undefined, { sceneJson, requestId })
    if (!sameOwner()) throw new Error('账号已切换，请重新进入草图。')
    photoFitId.value = created.id
    updateSummary(created)
    await openFile(created.id)
  } catch (cause) {
    throw new Error(message(cause, '保存结果未确认。可重试，同一次识别只会保存一张草图。'))
  } finally {
    creating.value = false
  }
}

async function startTitleEdit() {
  if (
    !current.value ||
    renaming.value ||
    transitioning.value ||
    deletingId.value ||
    reloadingCloud.value
  )
    return
  titleDraft.value = current.value.title
  editingTitle.value = true
  await nextTick()
  titleInput.value?.focus()
  titleInput.value?.select()
}

function cancelTitleEdit() {
  titleDraft.value = current.value?.title ?? ''
  editingTitle.value = false
}

let renamePromise: Promise<void> | null = null
async function saveTitle() {
  if (renamePromise) return renamePromise
  renamePromise = performSaveTitle()
  try { await renamePromise } finally { renamePromise = null }
}
async function performSaveTitle() {
  if (!current.value || renaming.value) return
  const title = titleDraft.value.trim()
  if (!title) {
    error.value = '草图名称不能为空'
    titleInput.value?.focus()
    return
  }
  if (title === current.value.title) {
    editingTitle.value = false
    return
  }
  renaming.value = true
  error.value = ''
  try {
    const renamed = await renameDrawing(current.value.id, title)
    if (!sameOwner()) return
    updateRenamedDrawing(renamed)
    if (current.value?.id === renamed.id) {
      current.value = { ...current.value, title: renamed.title, updatedAt: renamed.updatedAt }
      titleDraft.value = renamed.title
      editingTitle.value = false
    }
  } catch (cause) {
    error.value = message(cause, '草图重命名失败')
    titleInput.value?.focus()
  } finally {
    renaming.value = false
  }
}

async function restoreVersion(version: DrawingFileVersion) {
  if (
    !current.value ||
    transitioning.value ||
    deletingId.value ||
    version.revision === revision.value ||
    restoringVersion.value !== null
  )
    return
  if (dirty.value) {
    error.value = '请先保存当前修改，再恢复历史版本'
    return
  }
  if (!(await confirmDialog({ title: '恢复历史版本', description: `恢复版本 ${version.revision} 吗？当前内容会作为历史版本保留。`, confirmLabel: '确认恢复', danger: false }))) return
  restoringVersion.value = version.revision
  error.value = ''
  try {
    const id = current.value.id
    const restored = await restoreDrawingVersion(id, version.revision, revision.value)
    if (!sameOwner() || activeId.value !== id) return
    current.value = restored
    sceneJson.value = restored.sceneJson
    revision.value = restored.revision
    canvasKey.value = `${restored.id}:${++canvasGeneration}`
    updateSummary(restored)
    emit('synced', restored)
    syncState.value = 'saved'
    await loadVersions(restored.id)
  } catch (cause) {
    error.value = message(cause, '草图版本恢复失败')
  } finally {
    restoringVersion.value = null
  }
}

async function toggleFullscreen() {
  try {
    if (document.fullscreenElement) await document.exitFullscreen()
    else await page.value?.requestFullscreen()
  } catch (cause) {
    error.value = message(cause, '无法进入全屏模式')
  }
}

function fullscreenChanged() {
  isFullscreen.value = document.fullscreenElement === page.value
}

function confirmRemoveFile(file: DrawingFileSummary) {
  confirmAction({
    title: '删除草图',
    description: file.docId
      ? `将知识库中的「${file.title}」移入回收站？7 天内可恢复。`
      : `将「${file.title}」移入回收站？7 天内可恢复，原有分享链接将失效。`,
    confirmLabel: '移入回收站',
    run: () => removeFile(file),
  })
}

async function removeFile(file: DrawingFileSummary) {
  if (!sameOwner() || transitioning.value || deletingId.value || restoringVersion.value !== null) return
  deletingId.value = file.id
  let nextId: string | undefined
  try {
    if (activeId.value === file.id) {
      if (!(await settleEdits())) throw new Error(error.value || '草图尚未保存，请重试。')
      clearTimeout(saveTimer)
      clearTimeout(draftTimer)
    }
    if (!sameOwner()) return
    if (file.docId) await data.deleteDoc(file.docId, { requirePersisted: true })
    else await deleteDrawing(file.id)
    if (!sameOwner()) return
    if (file.docId) await clearDraft(file.id)
    if (!sameOwner()) return
    files.value = files.value.filter((item) => item.id !== file.id)
    if (activeId.value === file.id) {
      nextId = adjacentTab(file.id)
      resetActiveDrawing()
    }
    releaseTab(file.id)
    if (openFailure.value?.id === file.id) openFailure.value = undefined
  } catch (cause) {
    throw new Error(message(cause, '草图删除失败'))
  } finally {
    deletingId.value = ''
  }
  if (nextId) void openFile(nextId)
  else if (!current.value && !props.embedded) syncDrawingLink('')
}

function downloadDraft() {
  if (!current.value || !sceneJson.value) return
  downloadScene(current.value.title, sceneJson.value)
}

function downloadScene(title: string, scene: string) {
  if (isDrawioSceneJson(scene)) {
    const xml = parseDrawioEnvelope(scene)?.xml ?? EMPTY_DRAWIO_XML
    downloadBlob(title, 'drawio', new Blob([xml], { type: 'application/xml;charset=utf-8' }))
    return
  }
  downloadBlob(title, 'excalidraw', new Blob([scene], { type: 'application/json' }))
}

function downloadBlob(title: string, format: DrawingExportFormat, blob: Blob) {
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = `${title || '未命名草图'}.${format}`
  try {
    anchor.click()
  } finally {
    window.setTimeout(() => URL.revokeObjectURL(url), 1000)
  }
}

async function useCloudVersion() {
  if (
    !current.value ||
    transitioning.value ||
    deletingId.value ||
    restoringVersion.value !== null ||
    overwritingCloud.value
  )
    return
  if (!(await confirmDiscard('确定放弃当前本机草稿，重新读取云端版本吗？建议先下载草稿备份。', '放弃草稿并读取'))) return
  transitioning.value = true
  reloadingCloud.value = true
  try {
    const id = current.value.id
    if (savePromise) await savePromise
    clearTimeout(saveTimer)
    // Fetch first: a failed reload must never erase the only remaining draft.
    let remote: DrawingFile
    try {
      remote = desktopHost()
        ? await fetchDrawing(id, undefined, undefined, { bypassLocalCache: true, resetLocal: true })
        : await fetchDrawing(id)
    } catch (cause) {
      error.value = message(cause, '云端读取失败，当前草稿已保留')
      return
    }
    if (!sameOwner() || current.value?.id !== id) return
    await clearDraft(id)
    dirty.value = false
    conflict.value = false
    pendingSave = undefined
    current.value = remote
    sceneJson.value = remote.sceneJson
    revision.value = remote.revision
    draftScene.value = ''
    draftError.value = ''
    error.value = ''
    syncState.value = 'saved'
    canvasKey.value = `${id}:${++canvasGeneration}`
    updateSummary(remote)
    emit('synced', remote)
    void loadVersions(id)
  } finally {
    transitioning.value = false
    reloadingCloud.value = false
  }
}

function confirmOverwriteCloud() {
  if (
    !current.value ||
    !conflict.value ||
    transitioning.value ||
    deletingId.value ||
    restoringVersion.value !== null ||
    reloadingCloud.value ||
    overwritingCloud.value
  )
    return
  confirmAction({
    title: '以本机覆盖云端',
    description: '确定使用当前本机草稿覆盖云端最新版本？云端旧版本将保留在历史版本中，可随时回溯；建议先下载本机草稿备份。',
    confirmLabel: '确认覆盖云端',
    danger: true,
    run: overwriteCloudWithDraft,
  })
}

async function overwriteCloudWithDraft() {
  if (!current.value || !sameOwner() || overwritingCloud.value) return
  overwritingCloud.value = true
  try {
    if (savePromise) await savePromise
    clearTimeout(saveTimer)
    window.dispatchEvent(new Event('wao-flush-drawing'))
    await nextTick()
    if (!current.value || !sameOwner()) return
    const id = current.value.id
    const capturedScene = sceneJson.value
    const capturedTitle = current.value.title
    const useBypass = Boolean(desktopHost())
    const latest = useBypass
      ? await fetchDrawing(id, undefined, undefined, { bypassLocalCache: true })
      : await fetchDrawing(id)
    if (!sameOwner() || activeId.value !== id || !current.value) return
    let saved: DrawingFile
    if (sameDrawingContent(capturedScene, latest.sceneJson)) {
      saved = latest
    } else {
      saved = useBypass
        ? await saveDrawing(id, capturedScene, latest.revision, { bypassLocalCache: true })
        : await saveDrawing(id, capturedScene, latest.revision)
      if (!sameOwner() || activeId.value !== id || !current.value) return
      if (saved.revision === latest.revision && !sameDrawingContent(saved.sceneJson, capturedScene)) {
        throw new Error('云端服务版本过旧，未能保存 Draw.io 画板变更；当前本机草稿已保留，请先下载备份或稍后重试')
      }
    }
    if (current.value.title !== capturedTitle) saved.title = current.value.title
    pendingSave = undefined
    conflict.value = false
    waitingForNetwork.value = false
    localView.value = false
    error.value = ''
    recovery.succeeded('save')
    current.value = saved
    revision.value = saved.revision
    updateSummary(saved)
    emit('synced', saved)
    if (sameDrawingContent(sceneJson.value, capturedScene)) {
      dirty.value = false
      syncState.value = 'saved'
      await clearDraft(id)
      if (dirty.value) await persistDraft()
      void loadVersions(id)
    } else {
      dirty.value = true
      syncState.value = 'dirty'
      await persistDraft()
      scheduleSave()
    }
    toast('已以本机草稿覆盖云端版本', 'ri-check-line')
  } catch (cause) {
    const errMsg = message(cause, '覆盖云端失败，当前本机草稿已保留')
    if (sameOwner() && isDrawingEngineMismatch(errMsg)) {
      conflict.value = false
      syncState.value = 'error'
      error.value = errMsg
    }
    throw new Error(errMsg)
  } finally {
    overwritingCloud.value = false
  }
}

function hasDurableScene() {
  return !dirty.value || (!!owner && !draftError.value && draftScene.value === sceneJson.value &&
    durableRevision === revision.value && durablePending === pendingSave)
}

function hasVolatileEdits() {
  return !hasDurableScene() || (editingTitle.value && titleDraft.value !== current.value?.title)
}

function beforeUnload(event: BeforeUnloadEvent) {
  if (!hasVolatileEdits() && !library.pending) return
  event.preventDefault()
  event.returnValue = ''
}

function retainOfflineCanvas(event: NavigateEvent) {
  if (event.navigationType === 'reload' && event.cancelable && current.value && pageVisible.value &&
      !props.embedded && sameOwner() && !connected.value) {
    event.preventDefault()
    if (dirty.value) void persistDraft()
    if (!loadingList.value) void loadDirectory()
  }
}

function offline() {
  connected.value = false
  if (dirty.value && !conflict.value) {
    waitingForNetwork.value = true
    recovery.queue('probe', new Error('offline'))
  }
  clearTimeout(saveTimer)
  if (dirty.value) void persistDraft()
}

// Browser connectivity is a hint. A successful authenticated read also restores
// syncing on machines that never emit an online event.
function confirmDrawingConnection() {
  if (connected.value) return
  connected.value = true
  recovery.resume()
  if (!transitioning.value && dirty.value && !conflict.value) scheduleSave()
  void syncParked()
}

function resumeDrawing() {
  if (!sameOwner() || document.hidden) return
  if (!connected.value && navigator.onLine === false) {
    recovery.resume()
    if (!props.embedded && !loadingList.value) void loadDirectory()
    return
  }
  const wasOffline = !connected.value
  connected.value = true
  refreshLibrary()
  recovery.resume()
  void syncParked()
  if ((wasOffline || waitingForNetwork.value) && dirty.value && !conflict.value && !savePromise) void saveNow()
  else if (wasOffline && !dirty.value && pageVisible.value) void refreshOnReturn()
}

function refreshLibrary() {
  if (connected.value && sameOwner() && pageVisible.value && !document.hidden) void library.sync()
}

function checkLibraryInstallLink() {
  if (props.embedded || !sameOwner() || !owner || !pageVisible.value || location.pathname !== '/drawings') return
  const params = new URLSearchParams(location.hash.slice(1))
  const source = params.get('addLibrary')
  if (source === null) return
  params.delete('addLibrary')
  params.delete('token')
  history.replaceState(history.state, '', location.pathname + location.search + (params.size ? '#' + params.toString() : ''))
  const url = officialDrawingLibraryUrl(source)
  if (!url) {
    toast('此素材链接不在 Excalidraw 官方素材库中。', 'ri-error-warning-line')
    return
  }
  confirmAction({
    title: '添加在线素材',
    description: '将这套 Excalidraw 官方素材添加到当前账号，在其他设备上也能使用。',
    confirmLabel: '添加到素材库',
    danger: false,
    async run() {
      const signal = AbortSignal.any([libraryRequests.signal, AbortSignal.timeout(30_000)])
      const [incoming, { mergeLibraryItems }] = await Promise.all([
        loadOfficialDrawingLibrary(url, signal),
        import('@excalidraw/excalidraw'),
        library.sync(),
      ])
      if (!sameOwner() || signal.aborted) return
      if (!incoming.length) throw new Error('这套素材没有可添加的图形。')
      const before = library.items
      const next = mergeLibraryItems(before, incoming)
      library.change(before, next)
      await library.sync()
      if (!sameOwner()) return
      if (library.error) throw new Error(library.error)
      if (next.length === before.length) toast('这套素材已在账号素材库中。')
    },
  })
}

watch(pageVisible, (visible) => {
  if (!visible) return
  refreshLibrary()
  checkLibraryInstallLink()
})
watch(() => localRoute?.hash, checkLibraryInstallLink)

function onDrawingRevisions(event: Event) {
  if (!sameOwner()) return
  const updates = (event as CustomEvent<Record<string, { revision: number; syncedFromRevision?: number }>>).detail
  if (!updates || typeof updates !== 'object') return
  for (const [id, info] of Object.entries(updates)) {
    if (!info || !Number.isSafeInteger(info.revision) || info.revision <= 0) continue
    const cached = cachedDrawings.get(id)
    if (cached && info.syncedFromRevision != null && cached.file.revision === info.syncedFromRevision) {
      cached.file = { ...cached.file, revision: info.revision }
    }
    const index = files.value.findIndex((item) => item.id === id)
    if (index >= 0 && info.syncedFromRevision != null && files.value[index]!.revision === info.syncedFromRevision) {
      files.value.splice(index, 1, { ...files.value[index]!, revision: info.revision })
    }
  }
  const file = current.value
  if (!file || conflict.value || savePromise) return
  const activeUpdate = updates[file.id]
  if (!activeUpdate || !Number.isSafeInteger(activeUpdate.revision) || activeUpdate.revision <= 0) return
  const matchesSelfConvergence =
    activeUpdate.syncedFromRevision != null &&
    (revision.value === activeUpdate.syncedFromRevision || file.revision === activeUpdate.syncedFromRevision)
  if (!matchesSelfConvergence) return
  revision.value = activeUpdate.revision
  current.value = { ...file, revision: activeUpdate.revision }
  if (pendingSave && pendingSave.revision === activeUpdate.syncedFromRevision) {
    pendingSave = { ...pendingSave, revision: activeUpdate.revision }
  }
  updateSummary(current.value)
  if (dirty.value) void persistDraft()
}

function onIdAliases(event: Event) {
  if (!sameOwner()) return
  const aliases = (event as CustomEvent<{ drawings?: Record<string, string> }>).detail?.drawings
  if (!aliases || typeof aliases !== 'object') return
  for (const [localId, remoteId] of Object.entries(aliases)) {
    if (!localId || !remoteId || localId === remoteId) continue
    const localIdx = files.value.findIndex((item) => item.id === localId)
    if (localIdx >= 0) {
      const existingRemote = files.value.some((item) => item.id === remoteId)
      if (existingRemote) files.value.splice(localIdx, 1)
      else files.value.splice(localIdx, 1, { ...files.value[localIdx]!, id: remoteId })
    }
    if (assignments.value[localId] && !assignments.value[remoteId]) {
      assignments.value[remoteId] = assignments.value[localId]!
      delete assignments.value[localId]
    }
    if (order.value.includes(`f:${localId}`)) {
      order.value = order.value.map((key) => (key === `f:${localId}` ? `f:${remoteId}` : key))
    }
    const cached = cachedDrawings.get(localId)
    if (cached) {
      cachedDrawings.delete(localId)
      if (!cachedDrawings.has(remoteId)) {
        cachedDrawings.set(remoteId, {
          ...cached,
          file: { ...cached.file, id: remoteId },
        })
      }
    }
    if (parked.delete(localId)) parked.add(remoteId)
    if (openIds.value.includes(localId)) {
      const deduped: string[] = []
      for (const item of openIds.value) {
        const mapped = item === localId ? remoteId : item
        if (!deduped.includes(mapped)) deduped.push(mapped)
      }
      openIds.value = deduped
      if (!props.embedded) rememberDrawing(rememberedId === localId ? remoteId : rememberedId)
    }
    if (activeId.value === localId && current.value?.id === localId) {
      activeId.value = remoteId
      current.value = { ...current.value, id: remoteId }
      if (!props.embedded) {
        rememberDrawing(remoteId)
        syncDrawingLink(remoteId)
      }
      if (dirty.value) {
        void persistDraft().finally(() => {
          void clearDraft(localId)
        })
      } else {
        void clearDraft(localId)
      }
    }
  }
}

onMounted(() => {
  if (!props.embedded && navigator.serviceWorker && import.meta.env.PROD) {
    const prepare = () => navigator.serviceWorker.controller?.postMessage({ type: 'prepare-drawing-reader', base: import.meta.env.BASE_URL })
    prepare()
    navigator.serviceWorker.addEventListener('controllerchange', prepare)
    window.addEventListener('online', prepare)
    window.addEventListener('focus', prepare)
    onBeforeUnmount(() => {
      navigator.serviceWorker.removeEventListener('controllerchange', prepare)
      window.removeEventListener('online', prepare)
      window.removeEventListener('focus', prepare)
    })
  }
  window.addEventListener('wao-id-aliases', onIdAliases)
  window.addEventListener('wao-drawing-revisions', onDrawingRevisions)
  window.addEventListener('beforeunload', beforeUnload)
  window.addEventListener('hashchange', checkLibraryInstallLink)
  window.addEventListener('focus', refreshLibrary)
  window.navigation?.addEventListener('navigate', retainOfflineCanvas)
  window.addEventListener('offline', offline)
  window.addEventListener('online', resumeDrawing)
  document.addEventListener('visibilitychange', resumeDrawing)
  document.addEventListener('fullscreenchange', fullscreenChanged)
  refreshLibrary()
  checkLibraryInstallLink()
  if (desktopHost() && !props.embedded) warmCanvas()
  void loadList()
  void loadGroups()
})

onBeforeUnmount(() => {
  clearTimeout(saveTimer)
  clearTimeout(draftTimer)
  if (dirty.value && current.value) {
    void persistDraft()
  }
  disposed = true
  libraryRequests.abort()
  ++loadToken
  openingRequest?.abort()
  window.removeEventListener('wao-id-aliases', onIdAliases)
  window.removeEventListener('wao-drawing-revisions', onDrawingRevisions)
  window.removeEventListener('beforeunload', beforeUnload)
  window.removeEventListener('hashchange', checkLibraryInstallLink)
  window.removeEventListener('focus', refreshLibrary)
  window.navigation?.removeEventListener('navigate', retainOfflineCanvas)
  window.removeEventListener('offline', offline)
  window.removeEventListener('online', resumeDrawing)
  recovery.dispose()
  document.removeEventListener('visibilitychange', resumeDrawing)
  document.removeEventListener('fullscreenchange', fullscreenChanged)
})
watch(
  [() => session.userId, () => session.account?.accountId],
  () => {
    clearTimeout(saveTimer)
    clearTimeout(draftTimer)
    if (dirty.value) void persistDraft()
    ++loadToken
    openingRequest?.abort()
    loadingFile.value = false
    transitioning.value = false
    openFailure.value = undefined
    openIds.value = []
    cachedDrawings.clear()
    resetActiveDrawing()
    files.value = []
    groups.value = []
    assignments.value = {}
    dialogMode.value = null
    trashOpen.value = false
    sharing.value = undefined
    contextMenu.value?.close()
    exportError.value = ''
  },
  { flush: 'sync' },
)
// 隐藏时保留画布实例；返回后只在云端版本变化时更新，不能覆盖新输入。
let backgroundRequest = 0
async function refreshOnReturn(allowEmbedded = false) {
  if ((props.embedded && !allowEmbedded) || !current.value || loadingFile.value || transitioning.value || conflict.value || !sameOwner()) return
  if (connected.value && pendingSave && dirty.value && !conflict.value) {
    await saveNow()
    return
  }
  const id = current.value.id, seenRevision = revision.value, request = ++backgroundRequest
  try {
    const remote = await fetchDrawing(id, undefined, current.value)
    if (!sameOwner() || request !== backgroundRequest || !pageVisible.value || current.value?.id !== id || revision.value !== seenRevision || transitioning.value || renaming.value || editingTitle.value || savePromise) return
    confirmDrawingConnection()
    if (pendingSave && dirty.value && !conflict.value) {
      await saveNow()
      return
    }
    localView.value = false
    if (remote.revision !== seenRevision) {
      if (remote.syncedFromRevision != null && seenRevision === remote.syncedFromRevision) {
        revision.value = remote.revision
        current.value = {
          ...current.value,
          revision: remote.revision,
          title: remote.title,
          updatedAt: remote.updatedAt,
          docId: remote.docId,
          kbId: remote.kbId,
          canShare: remote.canShare,
        }
        if (pendingSave && pendingSave.revision === remote.syncedFromRevision) {
          pendingSave = { ...pendingSave, revision: remote.revision }
        }
        titleDraft.value = remote.title
        updateSummary(current.value)
        emit('synced', current.value)
        if (dirty.value) await persistDraft()
        return
      }
      if (dirty.value && !sameDrawingContent(sceneJson.value, remote.sceneJson)) {
        conflict.value = true; syncState.value = 'conflict'
        error.value = '云端草图已更新，本机修改已保留，请处理版本冲突。'
        await persistDraft()
        return
      }
      if (dirty.value) {
        current.value = remote; revision.value = remote.revision; updateSummary(remote); emit('synced', remote)
        conflict.value = false
        dirty.value = false; syncState.value = 'saved'; error.value = ''
        await clearDraft(id)
        if (!sameOwner() || current.value?.id !== id) return
        if (dirty.value) await persistDraft()
        return
      }
      current.value = remote; revision.value = remote.revision; sceneJson.value = remote.sceneJson
      titleDraft.value = remote.title; updateSummary(remote); emit('synced', remote)
      canvasKey.value = `${id}:${++canvasGeneration}`
      void loadVersions(id)
    } else if (remote.title !== current.value.title || !current.value.createdAt || remote.canShare !== current.value.canShare
      || remote.docId !== current.value.docId || remote.kbId !== current.value.kbId) {
      current.value = { ...current.value, docId: remote.docId, kbId: remote.kbId, title: remote.title, createdAt: remote.createdAt, updatedAt: remote.updatedAt, canShare: remote.canShare }
      titleDraft.value = remote.title; updateSummary(remote); emit('synced', current.value)
    }
  } catch (cause) {
    if (sameOwner() && request === backgroundRequest && current.value?.id === id && isTransientReadFailure(cause) && localDrawings()?.file(id)) {
      localView.value = true
    }
    if (localView.value && sameOwner()) recovery.queue('local', cause)
    if (sameOwner() && request === backgroundRequest && pageVisible.value && current.value?.id === id) {
      const status = (cause as { status?: number }).status
      if ((status === 403 || status === 404) && !dirty.value && !savePromise) {
        releaseTab(id)
        resetActiveDrawing()
        syncState.value = 'error'
        error.value = '草图不存在或当前账号无权访问，请重新读取。'
      } else error.value = message(cause, '后台刷新失败，当前画布已保留')
    }
  }
}
async function refreshDirectoryOnReturn() {
  if (props.embedded || !sameOwner() || !pageVisible.value || actionBusy.value || groupLoading.value || groupError.value) return
  const token = backgroundRequest
  const fileSnapshot = JSON.stringify(files.value.map(file => [file.id, file.title, file.revision, file.updatedAt, file.docId, file.kbId]))
  const groupSnapshot = JSON.stringify([groups.value, assignments.value, order.value, orderRevision.value])
  try {
    const [freshFiles, freshGroups] = await Promise.all([fetchDrawings(), fetchDrawingGroups()])
    if (!sameOwner() || token !== backgroundRequest || !pageVisible.value || actionBusy.value || dragging.value || groupLoading.value || groupError.value
      || fileSnapshot !== JSON.stringify(files.value.map(file => [file.id, file.title, file.revision, file.updatedAt, file.docId, file.kbId]))
      || groupSnapshot !== JSON.stringify([groups.value, assignments.value, order.value, orderRevision.value])) return
    files.value = freshFiles.sort((a,b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))
    groups.value = freshGroups.groups
    assignments.value = Object.fromEntries(freshGroups.assignments.map(item => [item.fileId, item.groupId]))
    order.value = freshGroups.order ?? []; orderRevision.value = freshGroups.revision ?? 0
    backgroundNotice.value = ''
  } catch {
    if (sameOwner() && token === backgroundRequest && pageVisible.value) backgroundNotice.value = '目录刷新失败，正在显示上次结果'
  }
}
watch(pageVisible, (visible, previous) => {
  if (!visible) { ++backgroundRequest; return }
  if (!previous) { void refreshOnReturn(); void refreshDirectoryOnReturn() }
})
watch(() => [localRoute?.query.drawing, loadingList.value, transitioning.value, pageVisible.value] as const, ([requested, loading, moving, visible]) => {
  if (props.embedded || typeof requested !== 'string' || !requested || !visible || loading || moving) return
  if (activeId.value === requested) { handledRouteDrawing = requested; return }
  if (handledRouteDrawing === requested) return
  handledRouteDrawing = requested
  void openFile(requested)
})
watch(() => localRoute?.query.drawing, requested => { if (!requested) handledRouteDrawing = '' })
useSaveBeforeRefresh(async () => {
  if (dirty.value || editingTitle.value) {
    if (connected.value && !waitingForNetwork.value) await settleEdits()
    if (dirty.value) await persistDraft()
    if (hasVolatileEdits())
      throw new Error('本机仍有未记录的修改，请先保存或备份')
  }
  if (library.pending) {
    await library.sync()
    if (library.pending) throw new Error('素材未同步到账号，请先重试同步。')
  }
})
// TabWorkspace keeps this editor mounted. An outstanding cloud PUT may take two
// minutes, but switching modules only requires the latest recoverable local draft.
// Containers that own multi-tab or document escape prompts pass delegateRouteLeave
// so an embedded editor never silently vetoes sidebar navigation.
if (localRouter && !props.delegateRouteLeave) onBeforeRouteLeave(async to => {
  if (!to.meta.tabKind || to.meta.public) {
    if (conflict.value) {
      window.dispatchEvent(new Event('wao-flush-drawing'))
      await nextTick()
      if (!hasDurableScene()) await persistDraft()
      return hasDurableScene()
    }
    return settleEdits(!props.embedded)
  }
  if (editingTitle.value) {
    await saveTitle()
    if (editingTitle.value) return false
  }
  window.dispatchEvent(new Event('wao-flush-drawing'))
  await nextTick()
  if (!hasDurableScene()) await persistDraft()
  // An edit or a server acknowledgement can advance the base during the local write.
  if (!hasDurableScene() && !draftError.value && sameOwner()) await persistDraft()
  return hasDurableScene()
})
async function flushEmbedded() {
  window.dispatchEvent(new Event('wao-flush-drawing'))
  await nextTick()
  if (!(await settleEdits())) throw new Error(error.value || '画板尚未保存，请重试')
  await persistDraft()
  await saveNow()
  if (dirty.value || conflict.value) throw new Error(error.value || '画板尚未保存，请重试')
}
async function ensureLocalDraft() {
  window.dispatchEvent(new Event('wao-flush-drawing'))
  await nextTick()
  if (dirty.value) await persistDraft()
  return hasDurableScene()
}
function inspectUnsaved() {
  return {
    id: activeId.value,
    title: current.value?.title || '未命名草图',
    dirty: dirty.value,
    conflict: conflict.value,
    error: error.value,
    durable: hasDurableScene(),
  }
}
const collection = shallowRef<{ kind: 'drawing'; id: string; title: string; flush: () => Promise<number> }>()
async function openInKnowledge() {
  const file = current.value
  if (!file || !sameOwner() || !pageVisible.value) return
  const flush = async () => {
    if (!sameOwner() || current.value?.id !== file.id) throw new Error('草图已切换，请重新打开')
    window.dispatchEvent(new Event('wao-flush-drawing'))
    await nextTick()
    await flushEmbedded()
    if (!sameOwner() || current.value?.id !== file.id || !pageVisible.value) throw new Error('草图已切换，请重新打开')
    return revision.value
  }
  if (!file.docId || !file.kbId) {
    collection.value = { kind: 'drawing', id: file.id, title: file.title, flush }
    return
  }
  try {
    await flush()
    await localRouter?.push({ path: '/knowledge', query: { kb: file.kbId, doc: file.docId, locate: '1' } })
  } catch (cause) { toast(message(cause, '请先保存草图再跳转')) }
}
function onCollected(doc: Doc) {
  if (!sameOwner() || !current.value || current.value.id !== doc.drawingId) return
  ++backgroundRequest
  current.value = { ...current.value, kbId: doc.kbId, docId: doc.id, title: doc.title }
  titleDraft.value = doc.title
  updateSummary(current.value)
}
watch(pageVisible, visible => { if (!visible) { collection.value = undefined; handledRouteDrawing = '' } })
async function prepareWindowMove() {
  if (renamePromise) await renamePromise
  if (tabsBusy.value || actionBusy.value || creating.value || reloadingCloud.value || photoOpen.value ||
      dialogMode.value || tidyDialog.value || confirmation.value) throw Error('请先完成当前草图操作')
  window.dispatchEvent(new Event('wao-flush-drawing'))
  await nextTick()
  if (!(await settleEdits(true))) throw Error(error.value || '请先保存草图修改')
  if (library.pending) await library.sync()
  await replaying
  if (library.pending || !sameOwner() || conflict.value || !hasDurableScene()) throw Error('草图修改尚未保存，请重试')
  return { drawing: activeId.value || undefined, sidebar: sidebarOpen.value }
}
const drawingWindow = !props.embedded && desktopHost()?.drawingWindow ? useDrawingWindow() : null
async function detachDrawing(id = activeId.value, floating = false) {
  if (tabsBusy.value || !sameOwner()) return
  if (drawingWindow) {
    if (drawingWindow.moving) return
    if (id && id !== activeId.value) await openFile(id)
    if (!sameOwner() || (id && id !== activeId.value) || !pageVisible.value) return
    // The store reports launch errors and leaves this editor intact.
    await drawingWindow.open(id || undefined, { floating, revealOnFailure: true }).catch(() => {})
    return
  }
  if (props.embedded) return
  if (id && id !== activeId.value) await openFile(id)
  if (!sameOwner() || (id && id !== activeId.value)) return
  const tabs = useTabsStore()
  const floatingStore = useFloatingTabsStore()
  tabs.ensureBackground(moduleTab('drawings'))
  floatingStore.float('drawings')
}
if (drawingWindow) {
  const unbind = drawingWindow.bind(prepareWindowMove)
  onBeforeUnmount(unbind)
}
defineExpose({
  flush: flushEmbedded,
  ensureLocalDraft,
  downloadDraft,
  inspectUnsaved,
  prepareWindowMove,
  closeActiveDrawing,
  openShareMenu,
  openExportMenu,
  toggleFullscreen,
  openMoreMenu,
})
</script>

<template>
  <section
    ref="page"
    class="drawings-page"
    :class="{ 'wao-page-frame': !embedded && !inWorkspace, 'in-workspace': inWorkspace, 'sidebar-open': sidebarOpen, embedded }"
  >
    <KnowledgeCollectDialog v-if="collection" :source="collection" @close="collection = undefined" @saved="onCollected" />
    <ContextActionMenu ref="contextMenu" />
    <DrawingTidyDialog
      v-if="tidyDialog && tidyCanvas"
      :mode="tidyDialog"
      :canvas="tidyCanvas"
      :disabled="transitioning || !!deletingId || restoringVersion !== null"
      @close="tidyDialog = undefined"
    />
    <ChatShareDialog v-if="chatDrawingId" :key="chatDrawingId" :source="{ kind: 'drawing', id: chatDrawingId }" @close="chatDrawingId = ''" />
    <DrawingShareDialog
      v-if="sharing && sameOwner()"
      :key="sharing.id"
      :drawing-id="sharing.id"
      :title="sharing.title"
      @close="sharing = undefined"
    />
    <DrawingPhotoDialog
      v-if="photoOpen && owner && sameOwner()"
      :owner="owner"
      :save-drawing="savePhotoDrawing"
      :download-drawing="downloadScene"
      @close="photoOpen = false"
    />
    <SettingsDialogShell v-if="dialogMode" :title="dialogMode === 'new-group' ? '新建分组' : dialogMode === 'rename-group' ? '重命名分组' : '重命名草图'" width="480px" height="auto" :close-disabled="actionBusy" @close="dialogMode = null">
      <form class="name-dialog" @submit.prevent="saveDialog"><label>名称<input v-model="dialogName" maxlength="128" autofocus :disabled="actionBusy" /></label><p v-if="dialogError" role="alert">{{ dialogError }}</p><WaoButton type="submit" :loading="actionBusy" :disabled="!dialogName.trim()">保存</WaoButton></form>
    </SettingsDialogShell>
    <button
      v-if="sidebarOpen && !embedded"
      class="sidebar-backdrop"
      aria-label="关闭文件列表"
      @click="sidebarOpen = false"
    ></button>
    <aside
      v-if="!embedded && sidebarOpen"
      v-scroll-indicator class="file-sidebar"
      :style="{ width: `${sidebarWidth}px`, flexBasis: `${sidebarWidth}px` }"
      aria-label="草图文件列表"
      @keydown.esc="sidebarOpen = false"
    >
      <PaneResizeHandle :storage-key="`wao:drawing-sidebar-width:${owner}`" label="草图目录宽度" :default-width="defaultSidebarWidth" :min="220" :max="560" @resize="sidebarWidth = $event" />
      <div class="sidebar-head">
        <div>
          <strong>我的草图</strong>
          <span title="拖动文件调整顺序">{{
            loadingList && !files.length
              ? '正在读取…'
              : listError
                ? '暂时无法读取'
                : `${files.length} 个文件`
          }}</span>
        </div>
        <button v-if="owner && !embedded" type="button" title="草图回收站" aria-label="草图回收站" @click="trashOpen = true">
          <i class="ri-delete-bin-line" aria-hidden="true"></i>
        </button>
        <button title="收起文件列表" aria-label="收起文件列表" @click="sidebarOpen = false">
          <i class="ri-side-bar-line"></i>
        </button>
      </div>

      <div class="sidebar-create">
        <WaoButton
          variant="primary"
          :loading="creating"
          :disabled="transitioning || !!deletingId"
          @click="newFile()"
        >
          <i v-if="!creating" class="ri-add-line create-icon" aria-hidden="true"></i>
          {{ creating ? '正在新建' : '新建草图' }}
        </WaoButton>
        <WaoButton
          v-if="owner"
          :disabled="creating || transitioning"
          @click="photoOpen = true"
        ><i class="ri-camera-line create-icon" aria-hidden="true"></i>拍照转草图</WaoButton>
      </div>

      <div v-if="inWorkspace" class="origin-filter" role="group" aria-label="草图来源">
        <button v-for="label in ['全部', '个人草图', '知识库']" :key="label" type="button" :aria-pressed="originFilter === label" @click="originFilter = label">{{ label }}</button>
      </div>
      <label class="file-search"
        ><i class="ri-search-line" aria-hidden="true"></i
        ><input v-model="search" type="search" aria-label="搜索草图" placeholder="搜索草图"
      /></label>

      <div v-if="loadingList && !files.length" class="list-state" aria-busy="true"></div>
      <div v-else-if="listError" class="list-state empty-list" role="alert">
        <span>{{ listError }}</span
        ><WaoButton @click="loadList">重试读取</WaoButton>
      </div>
      <div v-else-if="!files.length" class="list-state empty-list">
        <i class="ri-draft-line"></i>
        <span>还没有草图</span>
        <small>新建后会以当前账号保存</small>
      </div>
      <div v-else-if="!visibleFiles.length" class="list-state empty-list">
        <span>没有匹配的草图</span
        ><WaoButton variant="ghost" @click="search = ''; originFilter = '全部'">清除搜索</WaoButton>
      </div>
      <div v-if="backgroundNotice" class="group-error" role="status">{{ backgroundNotice }} <button type="button" @click="refreshDirectoryOnReturn">重试</button></div>
      <div v-if="groupError" class="group-error" role="alert">{{ groupError }} <button type="button" @click="loadGroups">重试</button></div>
      <div v-else-if="groupLoading && !initialGroups && !files.length" class="list-state" aria-busy="true"></div>
      <button type="button" class="group-create" :disabled="groupLoading || !!groupError || actionBusy" @click="showDialog('new-group')"><i class="ri-folder-add-line"></i>新建分组</button>
      <div v-if="(!loadingList && !listError) || (hasNativeDirectory && files.length && !listError)" v-scroll-indicator class="file-list" @contextmenu.self.prevent="showDialog('new-group')">
       <section v-for="group in fileGroups" :key="group.id || 'ungrouped'" class="drawing-group">
        <div class="group-header" :class="{ 'drop-target': dropKey === `g:${group.id}` }" :draggable="!!group.id && !search.trim()" @dragstart.stop="group.id && startDrag($event, 'group', group.id)" @dragend.stop="endDrag" @dragover.stop="dragOver($event, `g:${group.id}`)" @drop.stop="dropOnGroup($event, group.id)" @contextmenu.prevent.stop="group.id && openGroupMenu($event, group)" @keydown.shift.f10.prevent="group.id && openGroupMenu($event, group, $event.currentTarget as HTMLElement)">
          <button type="button" class="group-toggle" :aria-expanded="groupCollapsed[group.id] !== true || !!search.trim()" @click="groupCollapsed[group.id] = !groupCollapsed[group.id]"><i :class="groupCollapsed[group.id] && !search.trim() ? 'ri-arrow-right-s-line' : 'ri-arrow-down-s-line'"></i><i class="ri-folder-line"></i><span class="group-name" :title="group.name">{{ group.name }}</span> <span>{{ group.files.length }}</span></button>
          <button v-if="group.id" type="button" class="group-menu" :aria-label="`在${group.name}新建草图`" title="在此分组新建草图" :disabled="creating || actionBusy || transitioning" @click="newFile(group.id)"><i class="ri-add-line"></i></button>
          <button v-if="group.id" type="button" class="group-menu" :aria-label="`${group.name}的操作`" @click="openGroupMenu($event, group, $event.currentTarget as HTMLElement)"><i class="ri-more-line"></i></button>
        </div>
        <template v-if="!groupCollapsed[group.id] || !!search.trim()">
        <div
          v-for="file in group.files"
          :key="file.id"
          class="file-row"
          :class="{ active: activeId === file.id, 'drop-target': dropKey === `f:${file.id}` }"
          :draggable="!search.trim()" @dragstart.stop="startDrag($event, 'file', file.id)" @dragend.stop="endDrag" @dragover.stop="dragOver($event, `f:${file.id}`)" @drop.stop="dropOnFile($event, file, group.id)"
          @contextmenu.prevent.stop="openFileMenu($event, file)"
          @keydown.shift.f10.prevent="openFileMenu($event, file, $event.currentTarget as HTMLElement)"
        >
          <button
            class="file-open"
            :title="file.title"
            :aria-current="activeId === file.id ? 'true' : undefined"
            :disabled="transitioning || !!deletingId || restoringVersion !== null"
            @pointerenter="warmCanvas"
            @focus="warmCanvas"
            @click="openFile(file.id)"
          >
            <i :class="file.engine === 'drawio' ? 'ri-flow-chart file-icon' : 'ri-artboard-line file-icon'" aria-hidden="true"></i>
            <span class="file-main"><strong>{{ file.title }}</strong></span>
          </button>
          <button type="button" class="file-menu" :aria-label="`${file.title}的操作`" @click="menuFromButton($event, file)"><i class="ri-more-line"></i></button>
        </div>
        </template>
       </section>
      </div>
    </aside>

    <main class="drawing-workspace">
      <DrawingWorkspaceTabs v-if="tabs.length > 1" :tabs="tabs" :active-id="activeId" :panel-id="tabPanelId"
        :busy="tabsBusy" :detachable="!!drawingWindow" @detach="detachDrawing" @select="openFile" @close="closeDrawingTab" />
      <header v-if="!hideToolbar" class="drawing-toolbar">
        <slot name="toolbar-start" />
        <button
          v-if="!sidebarOpen && !embedded"
          class="icon-button"
          title="展开文件列表"
          aria-label="展开文件列表"
          @click="sidebarOpen = true"
        >
          <i class="ri-menu-line"></i>
        </button>
        <div v-if="!externalTitle" class="title-block">
          <input
            v-if="current && editingTitle"
            ref="titleInput"
            v-model="titleDraft"
            maxlength="128"
            aria-label="草图名称"
            :disabled="renaming"
            @blur="saveTitle"
            @keydown.enter.prevent="saveTitle"
            @keydown.esc.prevent="cancelTitleEdit"
          />
          <button
            v-else-if="current"
            type="button"
            class="title-trigger"
            :aria-keyshortcuts="tabs.length === 1 ? 'Delete' : undefined"
            @keydown.delete.prevent="tabs.length === 1 && closeDrawingTab(activeId)"
            :title="drawingWindow ? '点击修改草图名称，拖出以在独立窗口打开' : '点击修改草图名称'"
            @pointerdown="drawingWindow && startDrawingDetach($event, () => detachDrawing())"
            @click="startTitleEdit"
          >
            <strong>{{ current.title }}</strong>
          </button>
          <strong v-else>个人草图</strong>
          <button v-if="tabs.length === 1 && current" type="button" class="icon-button close-current"
            :aria-label="'关闭 ' + current.title" :title="'关闭 ' + current.title" :disabled="tabsBusy"
            @click="closeDrawingTab(activeId)"><i class="ri-close-line" aria-hidden="true" /></button>
        </div>
        <button v-if="drawingWindow" type="button" class="icon-button detach-drawing"
          aria-label="在独立窗口打开草图" title="在独立窗口打开草图，也可拖出标题或页签"
          :disabled="tabsBusy || drawingWindow.moving" @click="detachDrawing()">
          <i class="ri-window-2-line" aria-hidden="true" />
        </button>
        <label v-if="current && !minimalToolbar && !isDrawio" class="drawing-snap-control">
          <i class="ri-focus-3-line" aria-hidden="true"></i>
          <select v-model="snapMode" aria-label="草图吸附模式">
            <option value="objects">对象吸附</option>
            <option value="grid">网格吸附</option>
            <option value="off">关闭吸附</option>
          </select>
        </label>
        <div v-if="current && !externalTitle" class="drawing-meta">
          <button v-if="!current.docId && !embedded" class="icon-button" :aria-label="`删除 ${current.title}`" title="删除" :disabled="transitioning || !!deletingId" @click="confirmRemoveFile(current)"><i class="ri-delete-bin-line" aria-hidden="true" /></button>
          <button v-if="inWorkspace" class="knowledge-link" type="button" :disabled="tabsBusy || !!deletingId"
            :title="current.docId ? '在知识库定位' : '存入知识库'" :aria-label="current.docId ? '在知识库定位' : '存入知识库'" @click="openInKnowledge">
            <i :class="current.docId ? 'ri-book-open-line' : 'ri-book-marked-line'" aria-hidden="true" />
            <span>{{ current.docId ? '在知识库定位' : '存入知识库' }}</span>
          </button>
          <a v-else-if="current.docId && current.kbId && !embedded" :href="`/kb/${current.kbId}?doc=${current.docId}`" title="在知识库查看" aria-label="在知识库查看"><i class="ri-book-open-line" aria-hidden="true" /></a>
        </div>
        <details v-if="current && !minimalToolbar" :key="current.id" ref="versionMenu" class="version-menu" @toggle="loadVersions()">
          <summary aria-label="版本" :title="loadingVersions ? '正在读取版本' : '查看最近三个版本'">
            <i :class="loadingVersions ? 'ri-loader-4-line spin' : 'ri-history-line'"></i>
            <span>版本</span>
          </summary>
          <div class="version-popover">
            <strong>最近三个有效版本 · 当前版本 {{ revision }}</strong>
            <p v-if="versionsError" role="alert">
              {{ versionsError }} <button @click="loadVersions()">重试</button>
            </p>
            <p v-else-if="loadingVersions && !versions.length" aria-busy="true"></p>
            <p v-else-if="!versions.length">暂无历史版本</p>
            <button
              v-for="version in versions"
              :key="version.revision"
              type="button"
              :disabled="
                dirty ||
                transitioning ||
                !!deletingId ||
                version.revision === revision ||
                restoringVersion !== null
              "
              @click="restoreVersion(version)"
            >
              <span>版本 {{ version.revision }}</span>
              <small>{{ new Date(version.createdAt).toLocaleString('zh-CN') }}</small>
              <i v-if="restoringVersion === version.revision" class="ri-loader-4-line spin"></i>
              <em v-else>{{ version.revision === revision ? '当前' : '恢复' }}</em>
            </button>
          </div>
        </details>
        <details v-if="current && backgroundSync" class="sync-details" :key="current.id + '-sync'">
          <summary class="sync-pill" aria-label="已存本机" title="已存本机，连接恢复后自动同步">
            <i class="ri-cloud-line" aria-hidden="true"></i>
          </summary>
          <div class="sync-popover">
            <span>本机草稿已记录，连接恢复后自动同步</span>
            <button type="button" @click="connected ? saveNow() : recovery.resume()">重试保存</button>
            <button type="button" @click="downloadDraft">下载备份</button>
            <button v-if="connected" type="button" @click="useCloudVersion">重新读取云端</button>
          </div>
        </details>
        <button
          v-else-if="current && dirty && syncState !== 'conflict' && syncState !== 'saving' && (!minimalToolbar || waitingForNetwork || syncState === 'error')"
          class="sync-pill save-button" :class="syncState"
          :aria-label="waitingForNetwork ? '重试保存' : '立即保存'"
          :title="syncMeta.text + (waitingForNetwork ? '，重试保存' : '，立即保存')"
          @click="saveNow"
        ><i class="ri-save-3-line" aria-hidden="true"></i></button>
        <div v-else-if="current && (!minimalToolbar || syncState === 'conflict' || syncState === 'error')" class="sync-pill" :class="syncState" role="status"
          :aria-label="syncMeta.text" :title="syncMeta.text">
          <i :class="[syncMeta.icon, { spin: syncState === 'loading' }]" aria-hidden="true"></i>
        </div>
        <button v-if="current && owner && sameOwner() && (current.canShare ?? !current.docId)"
          type="button" class="icon-button" title="分享草图" aria-label="分享草图" aria-haspopup="menu"
          :disabled="transitioning || !!deletingId || restoringVersion !== null" @click="openShareMenu">
          <i class="ri-share-forward-line" aria-hidden="true"></i>
        </button>
        <button
          v-if="current"
          type="button"
          class="icon-button export-button"
          :title="exporting ? '正在导出草图…' : '导出草图'"
          :aria-label="exporting ? '正在导出草图…' : '导出草图'"
          aria-haspopup="menu"
          :disabled="exporting || transitioning || !!deletingId || restoringVersion !== null"
          @click="openExportMenu"
        >
          <i class="ri-download-2-line"></i>
        </button>
        <button
          v-if="current"
          type="button"
          class="icon-button fullscreen-button"
          :title="isFullscreen ? '退出全屏' : '全屏演示'"
          :aria-label="isFullscreen ? '退出全屏' : '全屏演示'"
          @click="toggleFullscreen"
        >
          <i :class="isFullscreen ? 'ri-fullscreen-exit-line' : 'ri-fullscreen-line'"></i>
        </button>
        <button v-if="current" type="button" class="icon-button" aria-label="更多操作" title="更多操作"
          aria-haspopup="menu" @click="openMoreMenu"><i class="ri-more-line" aria-hidden="true"></i></button>
        <slot name="toolbar-end" />
      </header>

      <div v-if="exportError" class="error-banner" role="alert">
        <span>{{ exportError }}</span>
        <button type="button" @click="exportError = ''">关闭</button>
      </div>
      <ConfirmActionDialog v-if="confirmation" :action="confirmation" @close="dismissConfirmation" />
      <KnowledgeTrashDialog v-if="trashOpen" drawings @close="trashOpen = false" @restored="loadDirectory()" />
      <div v-if="library.error" class="error-banner" role="alert">
        <span>{{ library.error }}</span>
        <button type="button" @click="library.sync()">重试同步素材</button>
      </div>
      <div v-if="draftError && dirty" class="error-banner" role="alert">
        <span>{{ draftError }}</span
        ><button @click="downloadDraft">下载备份</button>
      </div>
      <div v-if="openFailure" class="error-banner" role="alert">
        <i class="ri-error-warning-line" aria-hidden="true"></i>
        <span>{{ openFailure.message }}</span>
        <button type="button" @click="openFile(openFailure.id)">重试读取</button>
        <button v-if="current" type="button" @click="openFailure = undefined">关闭提示</button>
      </div>
      <div v-else-if="listError && !current && !loadingFile" class="error-banner" role="alert">
        <span>{{ listError }}</span>
        <button type="button" @click="loadList">重试读取</button>
      </div>
      <div
        v-if="showErrorBanner"
        class="error-banner"
        :class="{ conflict: syncState === 'conflict' }"
        role="alert"
      >
        <i class="ri-error-warning-line"></i>
        <span>{{ error }}</span>
        <template v-if="syncState === 'conflict'">
          <button type="button" :disabled="overwritingCloud || reloadingCloud" @click="confirmOverwriteCloud">以本机覆盖云端</button>
          <button type="button" @click="downloadDraft">下载本机草稿</button>
          <button type="button" :disabled="overwritingCloud || reloadingCloud" @click="useCloudVersion">重新读取云端</button>
        </template>
        <template v-else-if="current && dirty">
          <button v-if="!isDrawingEngineMismatch(error)" type="button" @click="saveNow">重试保存</button>
          <button v-else type="button" @click="downloadDraft">下载本机草稿</button>
          <button type="button" @click="useCloudVersion">重新读取云端</button>
        </template>
        <button v-else-if="!current" type="button" @click="activeId ? openFile(activeId) : loadList()">
          重试读取
        </button>
        <button v-else type="button" @click="error = ''">关闭提示</button>
      </div>

      <div class="canvas-shell" :id="tabs.length > 1 ? tabPanelId : undefined"
        :role="activeId && tabs.length > 1 ? 'tabpanel' : undefined"
        :aria-labelledby="activeId && tabs.length > 1 ? `${tabPanelId}-${activeId}` : undefined"
        :aria-busy="openingCanvas">
          <div
            v-for="layer in (canvasVisited ? canvasLayers : [])"
            :key="layer.key"
            class="canvas-layer"
            :class="{ 'retained-canvas': layer.key !== canvasKey, 'parked-canvas': layer.key !== canvasKey && layer.key !== coverCanvasKey }"
            :inert.attr="transitioning || layer.key !== canvasKey ? true : undefined"
          >
            <DrawioCanvas
              v-if="layer.engine === 'drawio'"
              :ref="el => setDrawioRef(layer.key, el)"
              :scene-json="layer.sceneJson"
              :scene-key="layer.key"
              :name="layer.name"
              :inactive="layer.key !== canvasKey"
              :sync-status-text="layer.key === canvasKey ? drawioSyncStatusText : ''"
              :sync-status-kind="layer.key === canvasKey ? syncState : 'saved'"
              :versions="layer.key === canvasKey ? versions : []"
              :versions-loading="layer.key === canvasKey && loadingVersions"
              :versions-error="layer.key === canvasKey ? versionsError : ''"
              :current-revision="layer.key === canvasKey ? revision : 1"
              :restoring-version="layer.key === canvasKey ? restoringVersion : null"
              :dirty="layer.key === canvasKey && dirty"
              @change="layer.key === canvasKey && canvasChanged($event, true)"
              @ready="canvasReady(layer.key)"
              @save="layer.key === canvasKey && saveNow()"
              @load-versions="layer.key === canvasKey && loadVersions(activeId, true)"
              @restore-version="layer.key === canvasKey && restoreVersion($event)"
            />
            <DrawingCanvas
              v-else
              v-model:snap-mode="snapMode"
              :scene-json="layer.sceneJson"
              :scene-key="layer.key"
              :viewport-scope="layer.viewportScope"
              :font-scope="owner ? snapshotScope : undefined"
              :inactive="layer.key !== canvasKey"
              :name="layer.name"
              :library-items="library.items"
              :fit-on-open="layer.key === canvasKey && !!photoFitId && current?.id === photoFitId"
              @library-change="(previous, next) => sameOwner() && library.change(previous, next)"
              @change="layer.key === canvasKey && canvasChanged($event)"
              @footprint="canvasFootprint(layer.key, $event)"
              @ready="canvasReady(layer.key, $event)"
              @save="layer.key === canvasKey && saveNow()"
            />
          </div>
        <div v-if="openingCanvas" class="canvas-switch-status" role="status" aria-atomic="true">
          <WaoLogo aria-hidden="true" />
          <span class="opening-title">{{ openingTitle ? `正在打开「${openingTitle}」` : '正在打开草图' }}</span>
          <span class="opening-track" aria-hidden="true"></span>
        </div>
        <div v-else-if="!current && !embedded && !loadingList && !error && !openFailure && !listError" class="canvas-empty">
          <span><i class="ri-draft-line"></i></span>
          <h1>{{ files.length ? '继续你的想法' : '把想法画出来' }}</h1>
          <p>用自由画布整理思路、绘制流程或记录灵感。修改自动保存到账号。</p>
          <div v-if="recentFiles.length" class="recent-files">
            <span>草图文件</span
            ><button
              v-for="file in recentFiles"
              :key="file.id"
              class="recent-file"
              :disabled="transitioning"
              @pointerenter="warmCanvas"
              @focus="warmCanvas"
              @click="openFile(file.id)"
            >
              <i class="ri-draft-line"></i><span>{{ file.title }}</span
              ><i class="ri-arrow-right-line"></i>
            </button>
          </div>
          <WaoButton
            :variant="files.length ? 'secondary' : 'primary'"
            :loading="creating"
            @click="newFile()"
            ><i class="ri-add-line"></i>新建草图</WaoButton
          >
          <WaoButton
            v-if="!sidebarOpen && !embedded && owner"
            variant="secondary"
            :disabled="creating || transitioning"
            @click="photoOpen = true"
          ><i class="ri-camera-line" aria-hidden="true"></i>拍照转草图</WaoButton>
        </div>
        <div
          v-if="
            restoringVersion !== null || (deletingId && deletingId === activeId) || reloadingCloud || overwritingCloud
          "
          class="canvas-loading"
          role="status"
        >
          {{
            overwritingCloud
              ? '正在覆盖云端…'
              : reloadingCloud
                ? '正在读取云端…'
                : restoringVersion !== null
                  ? '正在恢复版本…'
                  : '正在删除…'
          }}
        </div>
      </div>
    </main>
  </section>
</template>

<style scoped>
.title-trigger[data-detaching] { cursor: grabbing; background: var(--wao-primary-soft); }
.sync-details { position: relative; }
.sync-details summary { list-style: none; cursor: pointer; background: transparent; color: var(--wao-text-3); white-space: nowrap; }
.sync-details summary::-webkit-details-marker { display: none; }
.sync-details summary:hover, .sync-details[open] summary { color: var(--wao-primary-text); background: var(--wao-primary-soft); }
.sync-popover {
  position: absolute; right: 0; top: calc(100% + 4px); z-index: 30; width: min(300px, 72cqw);
  display: flex; flex-wrap: wrap; gap: var(--wao-space-1); padding: var(--wao-space-2);
  border: 1px solid var(--wao-line); background: var(--wao-bg-card); border-radius: var(--wao-radius-card);
  box-shadow: var(--wao-shadow-sm); font-size: var(--wao-font-help); color: var(--wao-text-2);
}
.sync-popover span { flex-basis: 100%; }
.sync-popover button { background: transparent; border: 0; color: var(--wao-primary-text); font: inherit; cursor: pointer; }

.drawing-meta { display:flex; align-items:center; gap:2px; color:var(--wao-text-3); font-size:var(--wao-font-caption); }
.origin-filter { display: flex; gap: 4px; }
.origin-filter button, .knowledge-link { border: 0; padding: 0; background: transparent; cursor: pointer; display: inline-flex; flex: 1; align-items: center; justify-content: center; gap: 4px; min-height: 32px; border-radius: var(--wao-radius-control); font-size: var(--wao-font-help); white-space: nowrap; color: var(--wao-text-2); }
.origin-filter button[aria-pressed=true], .knowledge-link { color: var(--wao-primary-text); background: var(--wao-primary-soft); }
.knowledge-link { min-width: 32px; padding-inline: var(--wao-space-1); }
.origin-filter button:hover, .knowledge-link:hover { background: var(--wao-bg-hover); }
@container drawing-workspace (max-width: 840px) { .knowledge-link span { display: none; } }
.drawing-meta a { color:var(--wao-primary-text); }

.drawings-page {
  position: relative;
  height: 100%;
  min-height: 0;
  display: flex;
  overflow: hidden;
  background: var(--wao-bg-page);
}
.drawings-page.embedded {
  flex: 1;
  height: 100%;
  min-height: 0;
  margin: 0;
  padding: 0;
  width: 100%;
}
.file-sidebar {
  max-width: min(560px, 55vw);
  position: relative;
  box-sizing: border-box;
  min-height: 0;
  overflow: auto;
  flex-shrink: 0;
  display: flex;
  flex-direction: column;
  gap: var(--wao-space-1);
  padding: var(--wao-space-1);
  border-right: 1px solid var(--wao-line);
  background: var(--wao-bg-card);
}
.sidebar-head,
.drawing-toolbar {
  display: flex;
  align-items: center;
  gap: var(--wao-space-1);
}
.sidebar-head > div {
  min-width: 0;
  flex: 1;
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 2px var(--wao-space-1);
}
.sidebar-head strong {
  font-size: var(--wao-font-body);
}
.sidebar-head span {
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
}
.sidebar-head button,
.icon-button {
  width: 30px;
  height: 30px;
  flex-shrink: 0;
  display: grid;
  place-items: center;
  border: 0;
  border-radius: var(--wao-radius-control);
  background: transparent;
  color: var(--wao-text-3);
  cursor: pointer;
}
.sidebar-head button:hover,
.icon-button:hover {
  background: var(--wao-bg-hover);
}
.sidebar-create {
  display: grid;
  grid-auto-flow: column;
  grid-auto-columns: minmax(0, 1fr);
  gap: var(--wao-space-1);
  container-type: inline-size;
  flex-shrink: 0;
}
.sidebar-create button {
  padding-inline: var(--wao-space-1);
  white-space: nowrap;
}
@container (max-width: 220px) {
  .sidebar-create button { padding-inline: 4px; gap: 4px; }
  .sidebar-create .create-icon { display: none; }
}
.file-search {
  display: flex;
  align-items: center;
  gap: var(--wao-space-1);
  min-height: 32px;
  padding: 0 var(--wao-space-1);
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-control);
  color: var(--wao-text-3);
}
.file-search:focus-within {
  border-color: var(--wao-primary);
}
.file-search input {
  width: 100%;
  min-width: 0;
  border: 0;
  background: transparent;
  color: var(--wao-text);
  font: inherit;
  font-size: var(--wao-font-body);
  outline: none;
}
.name-dialog { display:grid; gap:var(--wao-space-2); padding:var(--wao-space-3); }
.name-dialog label { display:grid; gap:var(--wao-space-1); }
.name-dialog input { width:100%; min-height:40px; border:1px solid var(--wao-line-control); border-radius:var(--wao-radius-control); padding:var(--wao-space-1); background:var(--wao-bg-card); color:var(--wao-text); }
.name-dialog [role=alert], .group-error { color:var(--wao-danger-strong); }
.group-create,.group-toggle,.group-menu,.file-menu { border:0; background:transparent; color:var(--wao-text-3); cursor:pointer; font:inherit; min-height:36px; }
.group-create { text-align:left; padding:2px var(--wao-space-1); }
.group-header { display:flex; align-items:center; min-width:0; }
.group-toggle { flex:1; min-width:0; display:flex; align-items:center; gap:4px; text-align:left; }
.group-toggle .group-name { white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
.group-toggle span:last-child { margin-left:auto; }
.group-menu,.file-menu { min-width:36px; }
.file-menu { min-height: 34px; }
.group-menu:hover,.file-menu:hover,.group-create:hover { color:var(--wao-primary-text); background:var(--wao-bg-hover); }
.group-error { font-size:var(--wao-font-help); }
.file-list {
  grid-template-columns: minmax(0, 1fr);
  min-height: 0;
  flex: 1;
  overflow-y: auto;
  overscroll-behavior: contain;
  display: grid;
  align-content: start;
  gap: 2px;
}
.file-row {
  box-sizing: border-box;
  width: calc(100% - 12px);
  margin-left: 12px;
  display: flex;
  align-items: center;
  border: 1px solid transparent;
  border-radius: var(--wao-radius-control);
  color: var(--wao-text);
}
.drop-target { outline: 2px solid var(--wao-primary); outline-offset: -2px; }
.file-row:hover,
.file-row:focus-within {
  background: var(--wao-bg-hover);
}
.file-row.active {
  border-color: var(--wao-primary-line);
  background: var(--wao-primary-soft);
}
.file-open {
  min-width: 0;
  min-height: 34px;
  flex: 1;
  display: flex;
  align-items: center;
  gap: var(--wao-space-1);
  padding: 4px var(--wao-space-1);
  border: 0;
  border-radius: var(--wao-radius-control);
  background: transparent;
  color: inherit;
  text-align: left;
  cursor: pointer;
}
.file-icon { flex: none; color: var(--wao-text-3); }
.file-main {
  min-width: 0;
  flex: 1;
}
.file-main strong {
  display: block;
  overflow: hidden;
  color: inherit;
  font-size: var(--wao-font-body);
  font-weight: 400;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.list-state {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: var(--wao-space-1);
  padding: var(--wao-space-3) 0;
  color: var(--wao-text-3);
  font-size: var(--wao-font-help);
}
.empty-list {
  flex-direction: column;
  text-align: center;
}
.empty-list i {
  font-size: 26px;
  color: var(--wao-primary-text);
}
.empty-list small {
  max-width: 210px;
  font-size: var(--wao-font-caption);
  line-height: 1.5;
}
.drawing-workspace {
  container: drawing-workspace / inline-size;
  min-height: 0;
  min-width: 0;
  flex: 1;
  display: flex;
  flex-direction: column;
  background: var(--wao-bg-card);
}
.drawing-toolbar {
  position: relative;
  box-sizing: border-box;
  flex: none;
  height: 42px;
  flex-wrap: nowrap;
  gap: 4px;
  padding: 0 var(--wao-space-1);
  border-bottom: 1px solid var(--wao-line);
  background: var(--wao-bg-card);
}
.drawings-page.embedded .drawing-toolbar {
  height: 38px;
}
.drawing-toolbar:not(:has(.title-block)) .drawing-snap-control { margin-right: auto; }
.drawing-toolbar > :not(.title-block) { flex-shrink: 0; }
.drawing-snap-control {
  display: inline-flex;
  align-items: center;
  gap: var(--wao-space-1);
  padding-inline-start: var(--wao-space-1);
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-control);
  color: var(--wao-text-3);
}
.drawing-snap-control select {
  min-height: 28px;
  padding-inline-end: var(--wao-space-1);
  border: 0;
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-card);
  color: var(--wao-text);
  font: inherit;
  font-size: var(--wao-font-help);
  cursor: pointer;
}
.title-block {
  min-width: 0;
  flex: 1;
  display: flex;
  align-items: center;
  gap: var(--wao-space-1);
}
.title-block input { min-width: 0; }
@container drawing-workspace (max-width: 780px) {
  .drawing-snap-control > i, .version-menu summary span { display: none; }
  .drawing-toolbar .version-menu, .drawing-toolbar .sync-details { position: static; }
}
@container drawing-workspace (max-width: 640px) {
  .drawing-toolbar { --compact-tools: 1; gap: 0; }
  .drawings-page:not(:fullscreen) .drawing-snap-control,
  .drawing-meta button, .detach-drawing, .export-button { display: none; }
}
@container drawing-workspace (max-width: 390px) {
  .drawing-toolbar { --narrow-tools: 1; padding-inline: 2px; }
  .drawings-page:not(:fullscreen) .fullscreen-button { display: none; }
  .drawing-toolbar .version-menu summary { justify-content: center; }
}
.title-block > strong,
.title-trigger strong {
  overflow: hidden;
  font-size: var(--wao-font-body);
  text-overflow: ellipsis;
  white-space: nowrap;
}
.title-trigger {
  min-width: 0;
  width: fit-content;
  max-width: 100%;
  display: inline-flex;
  align-items: center;
  gap: var(--wao-space-1);
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--wao-text);
  cursor: text;
}
.title-trigger i {
  flex: 0 0 auto;
  color: var(--wao-text-3);
  font-size: 14px;
}
.title-block input {
  box-sizing: border-box;
  width: min(360px, 100%);
  min-height: 36px;
  padding: 0 var(--wao-space-1);
  border: 1px solid var(--wao-primary);
  border-radius: var(--wao-radius-control);
  outline: 2px solid var(--wao-primary-soft);
  background: var(--wao-bg-card);
  color: var(--wao-text);
  font: inherit;
  font-size: var(--wao-font-body);
  font-weight: 600;
}
.version-menu {
  position: relative;
}
.version-menu summary {
  min-height: 30px;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 0 var(--wao-space-1);
  border-radius: var(--wao-radius-control);
  color: var(--wao-text-2);
  font-size: var(--wao-font-help);
  cursor: pointer;
  list-style: none;
}
.version-menu summary::-webkit-details-marker {
  display: none;
}
.version-menu summary:hover,
.version-menu[open] summary {
  background: var(--wao-bg-hover);
}
.version-popover {
  position: absolute;
  z-index: 30;
  top: calc(100% + 8px);
  right: 0;
  width: min(270px, calc(100cqw - 32px));
  display: grid;
  gap: var(--wao-space-1);
  padding: var(--wao-space-1);
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-card);
  background: var(--wao-bg-card);
  box-shadow: var(--wao-shadow-pop);
}
.version-popover > strong,
.version-popover p {
  margin: 0;
  padding: var(--wao-space-1);
  font-size: var(--wao-font-help);
}
.version-popover button {
  min-width: 0;
  display: grid;
  grid-template-columns: 1fr auto;
  gap: 4px 8px;
  padding: var(--wao-space-1);
  border: 0;
  border-radius: var(--wao-radius-control);
  background: transparent;
  color: var(--wao-text);
  text-align: left;
  cursor: pointer;
}
.version-popover button:hover:not(:disabled) {
  background: var(--wao-bg-hover);
}
.version-popover button span {
  font-size: var(--wao-font-help);
  font-weight: 600;
}
.version-popover button small {
  grid-column: 1;
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
}
.version-popover button i,
.version-popover button em {
  grid-column: 2;
  grid-row: 1 / span 2;
  align-self: center;
  color: var(--wao-primary-text);
  font-size: var(--wao-font-caption);
  font-style: normal;
}
.sync-pill {
  box-sizing: border-box;
  width: 30px;
  height: 30px;
  justify-content: center;
  border: none;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 0 var(--wao-space-1);
  border-radius: var(--wao-radius-control);
  background: var(--wao-success-bg);
  color: var(--wao-success-strong);
  font-size: var(--wao-font-caption);
}
.sync-pill.dirty,
.sync-pill.loading,
.sync-pill.saving {
  background: var(--wao-primary-soft);
  color: var(--wao-primary-text);
}
.sync-pill.error,
.sync-pill.conflict {
  background: var(--wao-danger-bg);
  color: var(--wao-danger-strong);
}
.save-button { cursor: pointer; }
.error-banner button {
  min-height: 36px;
  padding: 0 var(--wao-space-1);
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-card);
  color: var(--wao-text-2);
  font-size: var(--wao-font-help);
  cursor: pointer;
}
.error-banner {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--wao-space-1);
  padding: var(--wao-space-1) var(--wao-space-2);
  border-bottom: 1px solid var(--wao-danger-line);
  background: var(--wao-danger-bg);
  color: var(--wao-danger-strong);
  font-size: var(--wao-font-help);
}
.error-banner span {
  min-width: 0;
  flex: 1;
  overflow-wrap: anywhere;
}
.error-banner button {
  border-color: currentColor;
  background: transparent;
  color: inherit;
  white-space: nowrap;
}
.canvas-shell {
  position: relative;
  min-height: 0;
  flex: 1;
  overflow: hidden;
}
.drawings-page:fullscreen {
  width: 100vw;
  height: 100dvh;
  min-height: 0;
  background: var(--wao-bg-page);
}
.drawings-page:fullscreen .file-sidebar,
.drawings-page:fullscreen .drawing-tabs,
.drawings-page:fullscreen .sidebar-backdrop {
  display: none;
}
.drawings-page:fullscreen .drawing-toolbar {
  position: absolute;
  z-index: 25;
  top: 10px;
  right: 10px;
  width: auto;
  min-height: 40px;
  padding: 0 4px;
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-control);
  box-shadow: var(--wao-shadow-pop);
}
.drawings-page:fullscreen .drawing-toolbar > :not(.fullscreen-button, .drawing-snap-control) {
  display: none;
}
.canvas-layer {
  position: absolute;
  inset: 0;
}
.retained-canvas {
  z-index: 1;
  background: var(--wao-bg-card);
}
.parked-canvas {
  visibility: hidden;
  opacity: 0;
}
.canvas-switch-status {
  position: absolute;
  inset: 0;
  z-index: 2;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: var(--wao-space-2);
  background: var(--wao-bg-card);
  color: var(--wao-text-2);
  font-size: var(--wao-font-help);
  pointer-events: none;
  animation: opening-appear 140ms ease-out 120ms backwards;
}
.opening-title {
  max-width: min(80%, 28em);
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}
.opening-track {
  width: min(42%, 164px);
  height: 3px;
  border-radius: var(--wao-radius-control);
  overflow: hidden;
  background: var(--wao-primary-soft);
}
.opening-track::after {
  content: '';
  display: block;
  height: 100%;
  width: 40%;
  border-radius: inherit;
  background: var(--wao-primary);
  animation: opening-sweep 950ms ease-in-out infinite alternate;
}
@keyframes opening-appear {
  from { opacity: 0; }
  to { opacity: 1; }
}
@keyframes opening-sweep {
  from { transform: translateX(0); }
  to { transform: translateX(150%); }
}
@media (prefers-reduced-motion: reduce) {
  .canvas-switch-status { animation-duration: 0s; }
  .opening-track::after { animation: none; width: 100%; }
}
.canvas-loading,
.canvas-empty {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: var(--wao-space-2);
  padding: var(--wao-space-3);
  overflow: auto;
  background: var(--wao-bg-card);
  color: var(--wao-text-3);
  font-size: var(--wao-font-help);
  z-index: 2;
}
.canvas-empty > span {
  width: 58px;
  height: 58px;
  flex-shrink: 0;
  display: grid;
  place-items: center;
  border-radius: var(--wao-radius-modal);
  background: var(--wao-primary-soft);
  color: var(--wao-primary-text);
  font-size: 27px;
}
.canvas-empty h1 {
  margin: 0;
  color: var(--wao-text);
  font-size: var(--wao-font-title);
  font-weight: var(--wao-weight-heading);
  line-height: var(--wao-line-heading);
}
.canvas-empty p {
  max-width: 430px;
  margin: 0;
  line-height: 1.7;
  text-align: center;
}
.recent-files {
  width: min(360px, 100%);
  display: grid;
  gap: var(--wao-space-1);
  margin: var(--wao-space-1) 0;
}
.recent-files > span {
  font-size: var(--wao-font-caption);
}
.recent-file {
  width: 100%;
  min-width: 0;
  min-height: 48px;
  display: flex;
  align-items: center;
  gap: var(--wao-space-1);
  padding: var(--wao-space-1) var(--wao-space-2);
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-card);
  color: var(--wao-text);
  text-align: left;
  cursor: pointer;
}
.recent-file:hover {
  background: var(--wao-primary-soft);
  border-color: var(--wao-primary-line);
}
.recent-file span {
  min-width: 0;
  flex: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: var(--wao-font-body);
}
.recent-file i {
  color: var(--wao-primary-text);
}
.sidebar-backdrop {
  display: none;
}
button:disabled {
  opacity: 0.6;
  cursor: default;
}
button:focus-visible,
summary:focus-visible {
  outline: 2px solid var(--wao-primary);
  outline-offset: -2px;
}
.spin {
  animation: spin 0.9s linear infinite;
}
@keyframes spin {
  to {
    transform: rotate(360deg);
  }
}
@media (pointer: fine) {
  .sidebar-create button {
    min-height: 30px;
    padding-block: 3px;
    gap: 4px;
    font-size: var(--wao-font-help);
  }
  .group-create, .group-toggle, .group-menu, .file-menu, .file-open, .save-button { min-height: 30px; }
  .group-menu, .file-menu { min-width: 30px; }
}
@media (pointer: coarse) {
  .drawing-toolbar { height: 52px; }
  .drawing-toolbar :is(.icon-button, .version-menu summary, .sync-pill) {
    box-sizing: border-box;
    min-height: 44px;
    min-width: 44px;
  }
}
@container app-main (max-width: 760px) {
  .file-sidebar {
    position: absolute;
    inset: 0 auto 0 0;
    z-index: 20;
    width: min(90%, 310px) !important;
    max-width: none;
    box-shadow: var(--wao-shadow-pop);
  }
  .sidebar-backdrop {
    display: block;
    position: absolute;
    inset: 0;
    z-index: 19;
    border: 0;
    background: var(--wao-mask-bg);
  }
  .sidebar-head button { min-width: 44px; min-height: 44px; }
  .error-banner span {
    flex-basis: calc(100% - 28px);
  }
  .file-search input,
  .title-block input {
    font-size: var(--wao-font-card-title);
  }
  .canvas-empty {
    padding: var(--wao-space-2);
  }
}
@media (pointer: coarse) {
  .file-open, .group-create, .group-toggle, .group-menu, .file-menu, .file-search { min-height:44px; }
  .icon-button, .sidebar-head button, .version-menu summary { min-width:44px; min-height:44px; }
  .drawing-snap-control select { min-height:44px; }
  .drawing-tidy-control .icon-button { min-width: 44px; min-height: 44px; }
}
@media (prefers-reduced-motion: reduce) {
  .spin {
    animation: none;
  }
}
</style>
