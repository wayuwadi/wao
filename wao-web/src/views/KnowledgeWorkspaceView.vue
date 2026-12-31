<script setup lang="ts">
import { computed, defineAsyncComponent, nextTick, onBeforeUnmount, onMounted, ref, toRefs, useId, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useConfirmAction } from '@/composables/confirmAction'
import ConfirmActionDialog from '@/components/ui/ConfirmActionDialog.vue'
import { useKnowledgeDeletion } from '@/composables/knowledgeDeletion'
import {
  clearKnowledgeSessionLocation,
  clearResumedKnowledgeTarget,
  forgetKnowledgeResume,
  forgetLastKnowledgeDocument,
  isResumedKnowledgeTarget,
  lastKnowledgeDocument,
  rememberKnowledgeSessionLocation,
  updateKnowledgeDocumentKb,
} from '@/utils/knowledgeResume'
import { useKnowledgeVisibility } from '@/composables/knowledgeVisibility'
import { useKbSpaceDragReorder } from '@/composables/kbSpaceDragReorder'
import { toast } from '@/composables/toast'
import type { ContextAction } from '@/types/contextAction'
import { useDataStore } from '@/stores/data'
import { useDocumentTabs } from '@/stores/documentTabs'
import {
  docTabKey,
  drawingTabKey,
  NOTES_TAB_KEY,
  useKnowledgeTabsStore,
  type KnowledgeUnifiedTab,
} from '@/stores/knowledgeTabs'
import { useTaskViewMemory } from '@/composables/taskViewMemory'
import { useBrowsingState, oneOf, validSearch } from '@/composables/browsingState'
import { useSessionStore } from '@/stores/session'
import { useUiStore } from '@/stores/ui'
import { useDrawingWindow } from '@/stores/drawingWindow'
import { useNow } from '@/composables/now'
import { absoluteTime, relativeTime } from '@/utils/time'
import { fetchDrawings, renameDrawing } from '@/api/drawings'
import { desktopHost } from '@/utils/desktopHost'
import ContextActionMenu from '@/components/ui/ContextActionMenu.vue'
import { vScrollIndicator } from '@/utils/scrollbar'
import type { KnowledgeBase } from '@/types'
import { knowledgeCreateItems, directoryRows, groupLevelExpansion } from '@/utils/knowledgeDirectory'
import type { DirectoryNode } from '@/utils/knowledgeDirectory'
import KbDetailView from './KbDetailView.vue'
import WaoButton from '@/components/ui/WaoButton.vue'
import WaoEmptyState from '@/components/ui/WaoEmptyState.vue'
import WaoField from '@/components/ui/WaoField.vue'
import SettingsDialogShell from '@/components/ui/SettingsDialogShell.vue'
import KnowledgeIconPicker from '@/components/knowledge/KnowledgeIconPicker.vue'
import ChatShareDialog from '@/components/chat/ChatShareDialog.vue'
import DocumentTagSummary from '@/components/knowledge/DocumentTagSummary.vue'
import KnowledgeDirectoryTree from '@/components/knowledge/KnowledgeDirectoryTree.vue'
import KnowledgeTrashDialog from '@/components/knowledge/KnowledgeTrashDialog.vue'
import KnowledgeUnifiedTabBar, { type UnifiedTabItem } from '@/components/knowledge/KnowledgeUnifiedTabBar.vue'
import MoveDocDialog from '@/components/knowledge/MoveDocDialog.vue'
import PaneResizeHandle from '@/components/ui/PaneResizeHandle.vue'
import { useContentTabClose } from '@/composables/contentTabClose'
import { useOverlayDismiss } from '@/composables/overlayDismiss'
import { usePageFloating, usePageVisibility } from '@/composables/pageVisibility'
import { useNarrowWorkspace } from '@/composables/viewport'

import KnowledgeQuickLinks from '@/components/knowledge/KnowledgeQuickLinks.vue'
import type { KnowledgeGraphOpenPayload } from '@/components/knowledge/KnowledgeGraphPanel.vue'
const KnowledgeGraphPanel = defineAsyncComponent(() => import('@/components/knowledge/KnowledgeGraphPanel.vue'))
const NotesView = defineAsyncComponent(() => import('./NotesView.vue'))
const DrawingsGalleryView = defineAsyncComponent(() => import('./DrawingsGalleryView.vue'))
const VoiceRecordingsView = defineAsyncComponent(() => import('./VoiceRecordingsView.vue'))
const WeReadStudyView = defineAsyncComponent(() => import('./WeReadStudyView.vue'))
const shortcuts = [
  { id: 'notes', label: '小记', icon: 'ri-quill-pen-fill' },
  { id: 'drawings', label: '草图', icon: 'ri-artboard-line' },
  { id: 'voice-recordings', label: '录音纪要', icon: 'ri-mic-line' },
  { id: 'reading', label: '阅读', icon: 'ri-book-open-line' },
] as const
const data = useDataStore(), route = useRoute(), router = useRouter(), session = useSessionStore(), ui = useUiStore()
const now = useNow(60_000)
const section = computed(() => shortcuts.find(item => item.id === route.name))
const selected = computed(() => section.value ? '' : String(route.params.id || route.query.kb || ''))
const selectedName = computed(() => data.kbById(selected.value)?.name || '全部内容')
const graphOpen = computed(() => route.query.graph === '1')
const graphFocusKey = computed<string | null>(() => {
  if (typeof route.query.doc === 'string' && route.query.doc) return `doc:${route.query.doc}`
  if (section.value?.id === 'notes' && typeof route.query.note === 'string' && route.query.note) return `note:${route.query.note}`
  if (session.userId) {
    const last = lastKnowledgeDocument([session.account?.accountId, session.userId].join(':'))
    if (last?.doc && !data.isDocArchived(last.doc)) return `doc:${last.doc}`
  }
  return null
})
function toggleGraph() {
  closeMobile()
  const nextQuery = { ...route.query }
  if (graphOpen.value) {
    delete nextQuery.graph
  } else {
    nextQuery.graph = '1'
  }
  void router.push({ path: route.path, query: nextQuery })
}
function closeGraph() {
  if (!graphOpen.value) return
  const nextQuery = { ...route.query }
  delete nextQuery.graph
  void router.push({ path: route.path, query: nextQuery })
}
async function openGraphNode(payload: KnowledgeGraphOpenPayload) {
  closeMobile()
  if (payload.type === 'note') {
    await router.push({ path: '/notes', query: { note: payload.id } })
    return
  }
  if (payload.type === 'task') {
    await router.push('/todo')
    void nextTick(() => ui.openTask(payload.id))
    return
  }
  const targetKb = payload.kbId || data.docById(payload.id)?.kbId || selected.value
  if (targetKb && targetKb !== 'kb-notes') {
    await router.push({ path: '/knowledge', query: { kb: targetKb, doc: payload.id } })
    return
  }
  closeGraph()
}
const { confirmation, confirmAction, dismissConfirmation } = useConfirmAction()
const confirmDeleteKb = useKnowledgeDeletion(confirmAction)
const { libraries, removed, change: changeVisibility, busy, error: visibilityError, retry } = useKnowledgeVisibility()
const showRemoved = ref(false)
watch(removed, items => { if (!items.length) showRemoved.value = false })
const libraryEntries = computed(() => libraries.value.map(kb => ({
  kb, count: new Set(kb.folders.flatMap(folder => folder.docs)).size,
})))
const spaceDrag = useKbSpaceDragReorder({
  visibleIds: () => libraries.value.map(kb => kb.id),
  disabled: () => data.reorderingKbs,
  onReorder: ids => data.reorderKbs(ids),
})
function onLibraryClick(id: string) {
  if (spaceDrag.shouldSuppressClick()) return
  selectLibrary(id)
}
const memory = useTaskViewMemory('knowledge-workspace', () => ({ collapsed: false }))
const directoryMemory = useTaskViewMemory('knowledge-directory', () => ({ collapsed: false }))
const defaultLibraryWidth = 208
const libraryWidth = ref(defaultLibraryWidth)
const directoryWidth = ref(260)
const documentFocus = ref(false)
const trashOpen = ref(false)
const folderOpen = ref<Record<string, Record<string, boolean>>>({})
const { query, view } = toRefs(useBrowsingState('knowledge-home', { query: '', view: 'directory' }, {
  query: validSearch, view: oneOf('directory', 'recent'),
}))
const keyword = computed(() => query.value.trim().toLocaleLowerCase())
const searchInput = ref<HTMLInputElement | null>(null)
function clearSearch() { query.value = ''; void nextTick(() => searchInput.value?.focus({ preventScroll: true })) }
const indexOpen = ref<Record<string, Record<string, boolean>>>({})
const indexPages = { initial: 80, step: 100, label: '显示更多内容' }
const recentLimit = ref(30)
// Body draft writes replace docEdits; retain the title projection when only body text changed.
const titleIndex = computed<Map<string, string>>((previous) => {
  const next = new Map<string, string>()
  for (const library of libraries.value) for (const folder of library.folders) for (const id of folder.docs) {
    next.set(id, (data.docEdits[id]?.title ?? data.docById(id)?.title) || '未命名文档')
  }
  if (previous?.size === next.size && [...next].every(([id, title]) => previous.get(id) === title)) return previous
  return next
})
const normalizedTitle = (id: string) => titleIndex.value.get(id) || '未命名文档'
const documentIcon = (id: string) => ({ spreadsheet: 'ri-table-line', drawing: 'ri-artboard-line', document: 'ri-file-text-line' })[data.docById(id)?.pageType ?? 'document']
const documentTime = (id: string) => data.docById(id)?.updated || data.docById(id)?.created || ''

// Keep only metadata in the directory index; opening the home never resolves a document body.
const catalog = computed(() => libraryEntries.value.map(({ kb, count }) => {
  const rows = directoryRows(kb, normalizedTitle, {}, '')
  return { kb, rows, count, defaults: groupLevelExpansion(kb) }
}))
const totalDocuments = computed(() => libraryEntries.value.reduce((count, item) => count + item.count, 0))
const index = computed(() => catalog.value.map(item => {
  const wholeLibrary = item.kb.name.toLocaleLowerCase().includes(keyword.value)
  const rows = !keyword.value || wholeLibrary ? item.rows : directoryRows(item.kb, normalizedTitle, {}, query.value, undefined, { includeMatchedDescendants: true })
  return { ...item, rows, wholeLibrary }
}).filter(item => item.rows.length || !keyword.value || item.wholeLibrary))
const resultCount = computed(() => index.value.reduce((count, item) => count + item.rows.filter(node => node.kind === 'doc').length, 0))
const treeGroups = computed(() => index.value.map(item => {
  const expanded = { ...item.defaults, ...folderOpen.value[item.kb.id] }
  const treeQuery = item.wholeLibrary ? '' : query.value
  return { ...item, expanded, rows: keyword.value && item.wholeLibrary ? item.rows : directoryRows(item.kb, normalizedTitle, expanded, treeQuery, undefined, { includeMatchedDescendants: true }) }
}))
const allExpanded = computed(() => treeGroups.value.every(item => item.rows.every(node => !node.hasChildren || item.expanded[node.key] !== false)))
const recentDocuments = computed(() => index.value.flatMap(item => item.rows
  .filter(node => node.kind === 'doc')
  .map(node => ({ node, kb: item.kb, updated: documentTime(node.id) })))
  .sort((left, right) => (Date.parse(right.updated) || 0) - (Date.parse(left.updated) || 0)))
function toggleNode(kbId: string, key: string, expanded: boolean) {
  folderOpen.value[kbId] = { ...folderOpen.value[kbId], [key]: expanded }
}
function toggleAll() {
  const expand = !allExpanded.value
  for (const item of catalog.value) folderOpen.value[item.kb.id] = Object.fromEntries(item.rows.map(node => [node.key, expand]))
}
// 首页默认展开全部，侧栏保留自己的折叠状态。搜索和最近更新始终使用完整索引。
const homeGroups = computed(() => index.value.map(item => {
  const expanded = indexOpen.value[item.kb.id]
  if (!expanded || keyword.value) return { ...item, expanded: {} }
  return { ...item, expanded, rows: directoryRows(item.kb, normalizedTitle, expanded, '') }
}))

const workspace = ref<HTMLElement | null>(null)
const narrow = useNarrowWorkspace(workspace, 900)
const mobileLibrary = ref(false), mobileDirectory = ref(false)
const pageVisible = usePageVisibility()
const pageFloating = usePageFloating()
const standaloneFloatingDrawing = computed(() => pageFloating.value && section.value?.id === 'drawings')
const paneId = useId()
const unifiedPanelId = `${paneId}-panel`
const knowledgeTabs = useKnowledgeTabsStore()
const docTabs = useDocumentTabs()
const unifiedTabBusy = ref(false)
const notesBarActions = computed(() => {
  if (section.value?.id !== 'notes' || !knowledgeTabs.notesBridge) return null
  return {
    todayCharacters: knowledgeTabs.notesBridge.getTodayCharacters(),
    todayCountLoading: knowledgeTabs.notesBridge.isTodayCountLoading(),
    todayCountError: knowledgeTabs.notesBridge.isTodayCountError(),
    loading: knowledgeTabs.notesBridge.isLoading(),
    refreshing: knowledgeTabs.notesBridge.isRefreshing(),
    canRead: knowledgeTabs.notesBridge.canRead(),
  }
})
const notesMounted = ref(section.value?.id === 'notes')
const drawingsMounted = ref(section.value?.id === 'drawings')
const voiceRecordingsMounted = ref(section.value?.id === 'voice-recordings')
const readingMounted = ref(section.value?.id === 'reading')
watch(section, value => {
  if (value?.id === 'notes') notesMounted.value = true
  if (value?.id === 'drawings') drawingsMounted.value = true
  if (value?.id === 'voice-recordings') voiceRecordingsMounted.value = true
  if (value?.id === 'reading') readingMounted.value = true
}, { immediate: true })

const docsResolved = computed(() => data.loadStates.docs === 'loaded' && data.loadStates.knowledge === 'loaded')
function isDocTabAvailable(docId: string) {
  const doc = data.docById(docId)
  return !!doc?.kbId && doc.kbId !== 'kb-notes' && !!data.kbById(doc.kbId) && !data.isDocArchived(docId)
}

const activeDrawingId = computed(() => {
  if (section.value?.id !== 'drawings') return ''
  if (typeof route.query.drawing === 'string' && route.query.drawing) return route.query.drawing
  return knowledgeTabs.drawingBridge?.getActiveId() || ''
})

const unifiedTabItems = computed<UnifiedTabItem[]>(() => {
  const items: UnifiedTabItem[] = []
  const canDetach = Boolean(desktopHost()?.drawingWindow)
  for (const tab of knowledgeTabs.tabs) {
    if (tab.kind === 'doc') {
      if (docsResolved.value && !isDocTabAvailable(tab.entityId)) continue
      const doc = data.docById(tab.entityId)
      const pageType = doc?.pageType ?? (tab.subType === 'spreadsheet' || tab.subType === 'drawing' ? tab.subType : 'document')
      items.push({
        key: tab.key,
        kind: 'doc',
        entityId: tab.entityId,
        title: (data.docEdits[tab.entityId]?.title ?? doc?.title) || tab.title || '未命名文档',
        icon: { drawing: 'ri-artboard-line', spreadsheet: 'ri-table-line', document: 'ri-file-text-line' }[pageType],
      })
    } else if (tab.kind === 'notes') {
      items.push({
        key: tab.key,
        kind: 'notes',
        entityId: tab.entityId,
        title: '小记',
        icon: 'ri-quill-pen-fill',
      })
    } else if (tab.kind === 'drawing') {
      items.push({
        key: tab.key,
        kind: 'drawing',
        entityId: tab.entityId,
        title: tab.title || '未命名草图',
        icon: tab.subType === 'drawio' ? 'ri-flow-chart' : 'ri-artboard-line',
        renamable: true,
        detachable: canDetach,
        mutedIcon: true,
      })
    }
  }
  return items
})

const activeUnifiedTabKey = computed(() => {
  if (section.value?.id === 'notes') {
    return unifiedTabItems.value.some(tab => tab.key === NOTES_TAB_KEY) ? NOTES_TAB_KEY : ''
  }
  if (section.value?.id === 'drawings') {
    const id = activeDrawingId.value
    const key = id ? drawingTabKey(id) : ''
    return key && unifiedTabItems.value.some(tab => tab.key === key) ? key : ''
  }
  if (selected.value && typeof route.query.doc === 'string' && route.query.doc) {
    const key = docTabKey(route.query.doc)
    return unifiedTabItems.value.some(tab => tab.key === key) ? key : ''
  }
  return ''
})

const showUnifiedTabBar = computed(() => !standaloneFloatingDrawing.value && !documentFocus.value && unifiedTabItems.value.length > 0)
const showDrawingBarActions = computed(() => section.value?.id === 'drawings' && Boolean(activeDrawingId.value) && Boolean(knowledgeTabs.drawingBridge))
const unifiedBarBusy = computed(() => unifiedTabBusy.value || Boolean(knowledgeTabs.drawingBridge?.isTabBusy()))

watch(
  [
    pageVisible,
    standaloneFloatingDrawing,
    () => route.name,
    selected,
    () => (typeof route.query.doc === 'string' ? route.query.doc : ''),
    () => (typeof route.query.drawing === 'string' ? route.query.drawing : ''),
    docsResolved,
    () => (typeof route.query.doc === 'string' ? data.docById(route.query.doc)?.kbId : undefined),
  ],
  ([visible, floating, , kbId, docId, drawingId, resolved]) => {
    if (!visible || floating) return
    if (section.value?.id === 'notes') {
      if (!knowledgeTabs.suppressAutoNotes) knowledgeTabs.openNotesTab(true)
      return
    }
    knowledgeTabs.suppressAutoNotes = false
    if (section.value?.id === 'drawings') {
      if (drawingId) {
        if (knowledgeTabs.tabs.some(tab => tab.key === drawingTabKey(drawingId))) {
          knowledgeTabs.setActiveKey(drawingTabKey(drawingId))
        } else {
          knowledgeTabs.openDrawingTab({ id: drawingId }, true)
        }
      } else {
        knowledgeTabs.setActiveKey('')
      }
      return
    }
    if (kbId && docId) {
      if (resolved && !isDocTabAvailable(docId)) return
      const doc = data.docById(docId)
      const resolvedKb = doc?.kbId && doc.kbId !== 'kb-notes' ? doc.kbId : kbId
      if (resolvedKb && resolvedKb !== 'kb-notes') {
        knowledgeTabs.openDocTab({
          docId,
          kbId: resolvedKb,
          title: (data.docEdits[docId]?.title ?? doc?.title) || undefined,
          pageType: doc?.pageType,
        }, true)
      }
      return
    }
    knowledgeTabs.setActiveKey('')
  },
  { immediate: true },
)

watch(
  [
    docsResolved,
    () => knowledgeTabs.tabs
      .filter(tab => tab.kind === 'doc')
      .map(tab => {
        const doc = data.docById(tab.entityId)
        return `${tab.entityId}:${doc?.kbId ?? ''}:${data.docEdits[tab.entityId]?.title ?? doc?.title ?? ''}:${doc?.pageType ?? ''}:${data.isDocArchived(tab.entityId)}`
      })
      .join('\n'),
  ],
  ([resolved]) => {
    if (!resolved) return
    knowledgeTabs.reconcileDocs(docId => {
      if (!isDocTabAvailable(docId)) return null
      const doc = data.docById(docId)!
      return {
        kbId: doc.kbId!,
        title: (data.docEdits[docId]?.title ?? doc.title) || '未命名文档',
        pageType: doc.pageType,
      }
    })
  },
  { immediate: true },
)

let drawingReconcileGeneration = 0
watch(
  [
    pageVisible,
    standaloneFloatingDrawing,
    () => session.userId,
    () => knowledgeTabs.ownerKey,
    () => knowledgeTabs.drawingIds.length,
    () => knowledgeTabs.reconciledDrawingsOwner,
    () => section.value?.id,
  ],
  async ([visible, floating, userId, owner, count, reconciledOwner, currentSection]) => {
    if (!visible || floating || !userId || !count || reconciledOwner === owner || currentSection === 'drawings') return
    const generation = ++drawingReconcileGeneration
    try {
      const list = await fetchDrawings()
      if (generation !== drawingReconcileGeneration || knowledgeTabs.ownerKey !== owner) return
      if (Array.isArray(list)) knowledgeTabs.reconcileDrawings(list)
    } catch { /* Offline or test mocks without drawing list keep cached tabs. */ }
  },
  { immediate: true },
)

async function navigateToUnifiedTab(target: KnowledgeUnifiedTab | null, closedTab?: KnowledgeUnifiedTab) {
  if (target?.kind === 'doc') {
    const targetKb = data.docById(target.entityId)?.kbId || target.kbId
    if (targetKb) return router.push({ path: '/knowledge', query: { kb: targetKb, doc: target.entityId } })
    return router.push({ path: '/knowledge', query: { home: '1' } })
  }
  if (target?.kind === 'notes') {
    return router.push('/notes')
  }
  if (target?.kind === 'drawing') {
    return router.push({ path: '/drawings', query: { drawing: target.entityId } })
  }
  if (closedTab?.kind === 'doc') {
    const fallbackKb = data.docById(closedTab.entityId)?.kbId || closedTab.kbId || selected.value
    if (fallbackKb) return router.push({ path: '/knowledge', query: { kb: fallbackKb } })
    return router.push({ path: '/knowledge', query: { home: '1' } })
  }
  if (closedTab?.kind === 'drawing') {
    return router.push('/drawings')
  }
  return undefined
}

async function selectUnifiedTab(key: string) {
  if (unifiedBarBusy.value || key === activeUnifiedTabKey.value) return
  const tab = knowledgeTabs.tabs.find(item => item.key === key)
  if (!tab) return
  if (tab.kind === 'drawing' && section.value?.id === 'drawings' && knowledgeTabs.drawingBridge) {
    await knowledgeTabs.drawingBridge.selectDrawing(tab.entityId)
    return
  }
  unifiedTabBusy.value = true
  try {
    await navigateToUnifiedTab(tab)
  } finally {
    unifiedTabBusy.value = false
  }
}

function isAnyUnsavedPromptOpen() {
  return Boolean(detail.value?.hasUnsavedPrompt?.() || knowledgeTabs.drawingBridge?.isUnsavedPromptOpen())
}

async function closeUnifiedTab(key: string) {
  if (unifiedBarBusy.value || isAnyUnsavedPromptOpen()) return
  const tab = knowledgeTabs.tabs.find(item => item.key === key)
  if (!tab) return
  const closingActive = key === activeUnifiedTabKey.value
  const neighbor = knowledgeTabs.neighborAfterClose(key)

  if (tab.kind === 'drawing') {
    const bridge = knowledgeTabs.drawingBridge
    if (bridge) {
      if (!closingActive && section.value?.id !== 'drawings' && bridge.hasDirtyDrawing(tab.entityId)) {
        const returnPath = route.fullPath
        unifiedTabBusy.value = true
        let failure: unknown
        try {
          failure = await router.push({ path: '/drawings', query: { drawing: tab.entityId } })
        } finally {
          unifiedTabBusy.value = false
        }
        if (failure) return
        await bridge.closeDrawingTab(tab.entityId, async () => {
          if (returnPath) await router.push(returnPath)
          else await navigateToUnifiedTab(neighbor, tab)
        })
        return
      }
      await bridge.closeDrawingTab(
        tab.entityId,
        closingActive ? async () => { await navigateToUnifiedTab(neighbor, tab) } : undefined,
      )
      return
    }
    knowledgeTabs.removeDrawingTab(tab.entityId)
    if (closingActive) {
      unifiedTabBusy.value = true
      try {
        await navigateToUnifiedTab(neighbor, tab)
      } finally {
        unifiedTabBusy.value = false
      }
    }
    return
  }

  if (tab.kind === 'doc') {
    if (closingActive) {
      const memberKey = session.userId ? `${session.account?.accountId ?? ''}:${session.userId}` : ''
      const fallbackKb = data.docById(tab.entityId)?.kbId || tab.kbId || selected.value
      unifiedTabBusy.value = true
      docTabs.closingTabId = tab.entityId
      try {
        const failure = await navigateToUnifiedTab(neighbor, tab)
        if (failure) return
      } finally {
        unifiedTabBusy.value = false
        if (docTabs.closingTabId === tab.entityId) docTabs.closingTabId = null
      }
      docTabs.removeTab(tab.entityId)
      if (memberKey) {
        forgetLastKnowledgeDocument(memberKey, tab.entityId)
        if (!neighbor && fallbackKb && fallbackKb !== 'kb-notes') {
          rememberKnowledgeSessionLocation(memberKey, { kind: 'kb', kb: fallbackKb })
        }
      }
      return
    }
    docTabs.removeTab(tab.entityId)
    return
  }

  if (tab.kind === 'notes') {
    if (closingActive && !neighbor) {
      knowledgeTabs.suppressAutoNotes = true
      knowledgeTabs.removeTab(NOTES_TAB_KEY)
      return
    }
    knowledgeTabs.removeTab(NOTES_TAB_KEY)
    if (closingActive) {
      unifiedTabBusy.value = true
      try {
        await navigateToUnifiedTab(neighbor, tab)
      } finally {
        unifiedTabBusy.value = false
      }
    }
  }
}

async function renameUnifiedTab(key: string, nextTitle: string) {
  const tab = knowledgeTabs.tabs.find(item => item.key === key)
  if (!tab || tab.kind !== 'drawing') return
  if (knowledgeTabs.drawingBridge) {
    await knowledgeTabs.drawingBridge.renameDrawing(tab.entityId, nextTitle)
    return
  }
  try {
    const updated = await renameDrawing(tab.entityId, nextTitle)
    knowledgeTabs.updateDrawingMeta(tab.entityId, { title: updated.title || nextTitle })
  } catch {
    toast('重命名失败，请重试', 'ri-error-warning-line')
  }
}

function openUnifiedTabContextMenu(event: MouseEvent, key: string) {
  const tab = knowledgeTabs.tabs.find(item => item.key === key)
  if (!tab || tab.kind !== 'drawing') return
  knowledgeTabs.drawingBridge?.openTabMenu(event, tab.entityId, () => {
    void closeUnifiedTab(key)
  })
}

async function detachUnifiedTab(key: string) {
  const tab = knowledgeTabs.tabs.find(item => item.key === key)
  if (!tab || tab.kind !== 'drawing') return
  if (knowledgeTabs.drawingBridge) {
    await knowledgeTabs.drawingBridge.detachDrawing(tab.entityId, { floating: true })
    return
  }
  if (desktopHost()?.drawingWindow) {
    await useDrawingWindow().open(tab.entityId, { floating: true, revealOnFailure: true }).catch(() => {})
  }
}

async function goDrawingsGalleryHome() {
  if (section.value?.id === 'drawings' && knowledgeTabs.drawingBridge) {
    await knowledgeTabs.drawingBridge.backToGallery()
    return
  }
  await router.push('/drawings')
}

useContentTabClose(() => {
  if (standaloneFloatingDrawing.value) return false
  if (isAnyUnsavedPromptOpen()) return true
  const key = activeUnifiedTabKey.value
  if (!key) return false
  if (unifiedBarBusy.value) return true
  void closeUnifiedTab(key)
  return true
})
let navigationTrigger: HTMLElement | null = null
const mobileLibraryButton = ref<HTMLButtonElement | null>(null), mobileDirectoryButton = ref<HTMLButtonElement | null>(null)
const librariesPanel = ref<HTMLElement | null>(null), directoryPanel = ref<HTMLElement | null>(null)
const mobileNavigationOpen = computed(() => narrow.value && (mobileLibrary.value || mobileDirectory.value))
const librariesExpanded = computed(() => narrow.value ? mobileLibrary.value : !memory.value.collapsed)
const directoryExpanded = computed(() => narrow.value ? mobileDirectory.value : !directoryMemory.value.collapsed)
function selectLibrary(id: string) {
  if (id === selected.value) {
    if (graphOpen.value) closeGraph()
    if (narrow.value) closeMobile(true)
    else detail.value?.showDirectory?.()
    return
  }
  const last = section.value && session.userId
    ? lastKnowledgeDocument([session.account?.accountId, session.userId].join(':')) : null
  const resume = last?.kb === id && data.docById(last.doc)?.kbId === id && !data.isDocArchived(last.doc)
  void open(id, resume ? last.doc : '')
}
function toggleLibraries(event?: MouseEvent) {
  if (narrow.value) {
    if (mobileLibrary.value) { closeMobile(true); return }
    navigationTrigger = event?.currentTarget as HTMLElement | null
    mobileLibrary.value = !mobileLibrary.value; mobileDirectory.value = false
    if (mobileLibrary.value) void nextTick(() => librariesPanel.value?.querySelector<HTMLElement>('.pane-toggle')?.focus())
  }
  else memory.value.collapsed = !memory.value.collapsed
}
function toggleDirectory(event?: MouseEvent) {
  if (narrow.value) {
    if (mobileDirectory.value) { closeMobile(true); return }
    navigationTrigger = event?.currentTarget as HTMLElement | null
    mobileDirectory.value = !mobileDirectory.value; mobileLibrary.value = false
    if (mobileDirectory.value) void nextTick(() => directoryPanel.value?.querySelector<HTMLElement>('.pane-toggle')?.focus())
  }
  else directoryMemory.value.collapsed = !directoryMemory.value.collapsed
}
function closeMobile(returnFocus = false) {
  const wasOpen = mobileLibrary.value || mobileDirectory.value
  mobileLibrary.value = false; mobileDirectory.value = false
  if (wasOpen && returnFocus) void nextTick(restoreNavigationFocus)
}
function restoreNavigationFocus() {
  if (!narrow.value || !pageVisible.value) return
  const target = navigationTrigger?.isConnected ? navigationTrigger : mobileLibraryButton.value
  target?.focus({ preventScroll: true })
}
const navigationDismiss = useOverlayDismiss(() => mobileNavigationOpen.value, () => closeMobile(true))
function trapNavigation(event: KeyboardEvent) {
  if (!mobileNavigationOpen.value || !navigationDismiss.isTopmost() || event.defaultPrevented || event.key !== 'Tab') return
  const pane = mobileLibrary.value ? librariesPanel.value : directoryPanel.value
  const buttons = [...(pane?.querySelectorAll<HTMLElement>('button:not(:disabled):not([tabindex="-1"]), a[href], input:not(:disabled)') ?? [])]
  const first = buttons[0], last = buttons[buttons.length - 1]
  if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus() }
  else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus() }
}
async function open(kb = '', doc = '') {
  const restoreFocus = mobileNavigationOpen.value
  closeMobile()
  await router.push({ path: '/knowledge', query: { ...(kb ? { kb } : { home: '1' }), ...(doc ? { doc } : {}) } })
  if (restoreFocus) await nextTick(restoreNavigationFocus)
  else if (kb && !doc && selected.value === kb) detail.value?.showDirectory?.()
}
const detail = ref<InstanceType<typeof KbDetailView> | null>(null)
const chatDocument = ref('')
const movingDoc = ref<{ docId: string; sourceKbId: string } | null>(null)
const libraryMenu = ref<InstanceType<typeof ContextActionMenu> | null>(null)
async function createInLibrary(id: string, action: string, parent?: string) {
  const generation = createGeneration
  if (selected.value !== id) await open(id)
  else closeMobile()
  await nextTick()
  if (generation !== createGeneration || !pageVisible.value || selected.value !== id) return
  await detail.value?.createFromLibrary(id, action, parent)
}
function libraryMenuEvents(library: KnowledgeBase, node?: DirectoryNode) {
  return {
    contextmenu: (event: MouseEvent) => showLibraryMenu(event, library, node),
    keydown: (event: KeyboardEvent) => {
      if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) showLibraryMenu(event, library, node)
    },
  }
}
async function openLibrarySettings(id: string) {
  const generation = createGeneration
  if (selected.value !== id) await open(id)
  else closeMobile()
  await nextTick()
  if (generation !== createGeneration || !pageVisible.value || selected.value !== id) return
  detail.value?.openKbSettings?.()
}
function libraryActions(library: KnowledgeBase): ContextAction[] {
  if (!session.userId || library.notes) return []
  const canManage = !library.auto && (!library.ownerId || library.ownerId === session.userId)
  const settingsAction: ContextAction[] = canManage ? [{
    id: 'library-settings', label: '权限与设置', icon: 'ri-settings-3-line', separatorBefore: true,
    run: () => openLibrarySettings(library.id),
  }] : []
  if (library.ownerId === session.userId) return [
    ...settingsAction,
    {
      id: 'delete-library', label: '删除知识库', icon: 'ri-delete-bin-line', danger: true, separatorBefore: !settingsAction.length,
      run: () => confirmDeleteKb(library),
    },
  ]
  return [
    ...settingsAction,
    {
      id: 'hide-library', label: '从我的知识库移除', icon: 'ri-eye-off-line', separatorBefore: !settingsAction.length,
      disabled: busy.value || !!visibilityError.value,
      run: () => confirmAction({
        title: '从我的知识库移除', confirmLabel: '移除', danger: false,
        description: `「${library.name}」将从你的清单和知识库首页隐藏。其他成员不受影响，你可以随时在「已移除」中恢复显示。`,
        run: async () => {
          const path = route.fullPath
          if (!(await changeVisibility(library.id, true))) throw new Error('无法移除，请检查知识库权限和个人偏好后重试。')
          if (route.fullPath === path && pageVisible.value && selected.value === library.id) {
            await router.replace({ path: '/knowledge', query: { home: '1' } })
          }
          if (!visibilityError.value) toast('已从我的知识库移除，可在「已移除」中恢复显示', 'ri-eye-off-line')
        },
      }),
    },
  ]
}
function showLibraryMenu(event: MouseEvent | KeyboardEvent, library?: KnowledgeBase, node?: DirectoryNode, allowManagement = true) {
  if ((event instanceof KeyboardEvent && event.defaultPrevented) || (event.target instanceof Element && event.target.closest('input, textarea, [contenteditable]'))) return
  event.preventDefault()
  event.stopPropagation()
  const items = library ? knowledgeCreateItems.filter(item => library.folders.length || item.id === 'folder').map(item => ({
    ...item, run: () => createInLibrary(library.id, item.id, node?.key),
  })) : []
  const anchor = event instanceof KeyboardEvent && event.target instanceof HTMLElement ? event.target
    : event.type === 'click' && event.currentTarget instanceof HTMLElement ? event.currentTarget : undefined
  void libraryMenu.value?.openAt(event, node?.title || library?.name || '知识库', [
    ...(node?.kind === 'doc' && (data.docById(node.id)?.pageType ?? 'document') === 'document'
      ? [{ id: 'chat', label: '分享到聊天', icon: 'ri-chat-forward-line', run: () => { closeMobile(); chatDocument.value = node.id } }]
      : []),
    ...(node?.kind === 'doc' && library && !library.notes && library.id !== 'kb-notes'
      ? [{ id: 'move', label: '移动到...', icon: 'ri-folder-transfer-line', run: () => { closeMobile(); movingDoc.value = { docId: node.id, sourceKbId: library.id } } }]
      : []),
    ...items,
    { id: 'library', label: '新增知识库', icon: 'ri-book-2-line', separatorBefore: !!library, run: startCreate },
    { id: 'trash', label: '知识库回收站', icon: 'ri-delete-bin-line', run: () => { closeMobile(); trashOpen.value = true } },
    ...(allowManagement && library && !node ? libraryActions(library) : []),
  ], anchor)
}
watch([pageVisible, () => route.fullPath], () => { libraryMenu.value?.close(); chatDocument.value = ''; movingDoc.value = null })
function onWorkspaceDocMoved(payload: { docId: string; sourceKbId: string; targetKbId: string; targetParent: string | null }) {
  movingDoc.value = null
  const memberKey = session.userId ? `${session.account?.accountId ?? ''}:${session.userId}` : ''
  knowledgeTabs.syncDocKb(payload.docId, payload.targetKbId)
  if (memberKey) updateKnowledgeDocumentKb(memberKey, payload.docId, payload.targetKbId)
  const targetKbName = data.kbById(payload.targetKbId)?.name || '目标知识库'
  toast(`已移动到「${targetKbName}」`, 'ri-folder-transfer-line')
}
watch(
  [
    () => data.loadStates.knowledge,
    () => data.loadStates.docs,
    selected,
    () => (typeof route.query.doc === 'string' ? route.query.doc : ''),
    libraries,
  ],
  ([kbState, docState, kbId, docId]) => {
    if (!kbId || !session.userId) return
    const memberKey = `${session.account?.accountId ?? ''}:${session.userId}`
    if (!isResumedKnowledgeTarget(memberKey, kbId, docId || undefined)) return
    if (kbState === 'loaded') {
      const visible = libraries.value.some(kb => kb.id === kbId)
      if (!visible) {
        forgetKnowledgeResume(memberKey, new Set([kbId]))
        void router.replace('/notes')
        return
      }
      if (!docId) {
        clearResumedKnowledgeTarget(memberKey)
        return
      }
    }
    if (docId && docState === 'loaded') {
      const doc = data.docById(docId)
      if (!doc || doc.kbId !== kbId || data.isDocArchived(docId)) {
        clearKnowledgeSessionLocation(memberKey)
        void router.replace('/notes')
        return
      }
      if (kbState === 'loaded') clearResumedKnowledgeTarget(memberKey)
    }
  },
  { immediate: true },
)
function onShortcut(event: KeyboardEvent) {
  if (!pageVisible.value || section.value || selected.value || creating.value || confirmation.value || event.isComposing || event.altKey || event.shiftKey) return
  if ((event.ctrlKey || event.metaKey) && event.key.toLocaleLowerCase() === 'j') {
    event.preventDefault(); closeMobile()
    void nextTick(() => { searchInput.value?.focus(); searchInput.value?.select() })
  }
}
onMounted(() => window.addEventListener('keydown', onShortcut))
onBeforeUnmount(() => {
  createGeneration++
  drawingReconcileGeneration++
  window.removeEventListener('keydown', onShortcut)
})
watch(narrow, () => closeMobile())
watch(query, () => { recentLimit.value = 30 })
watch(pageVisible, () => closeMobile())
watch(() => route.fullPath, () => closeMobile(true))
watch(selected, () => { documentFocus.value = false; closeMobile() })
watch(() => data.kbById(selected.value), kb => { if (!kb) documentFocus.value = false }, { flush: 'sync' })
let createGeneration = 0
watch(() => `${session.account?.accountId ?? ''}:${session.userId}`, () => {
  spaceDrag.reset()
  libraryMenu.value?.close()
  trashOpen.value = false; showRemoved.value = false
  folderOpen.value = {}; indexOpen.value = {}; recentLimit.value = 30; documentFocus.value = false; closeMobile()
  notesMounted.value = section.value?.id === 'notes'
  drawingsMounted.value = section.value?.id === 'drawings'
  voiceRecordingsMounted.value = section.value?.id === 'voice-recordings'
  readingMounted.value = section.value?.id === 'reading'
  createGeneration++
  drawingReconcileGeneration++
  creating.value = false; saving.value = false; name.value = ''; description.value = ''; icon.value = 'wao-kb-icon-notebook'; error.value = ''
}, { flush: 'sync' })

const creating = ref(false), saving = ref(false), name = ref(''), description = ref(''), icon = ref('wao-kb-icon-notebook'), error = ref('')
async function startCreate() {
  if (saving.value) return
  closeMobile(true)
  await nextTick()
  name.value = ''; description.value = ''; icon.value = 'wao-kb-icon-notebook'; error.value = ''; creating.value = true
}
async function create() {
  if (!name.value.trim() || saving.value) return
  const generation = ++createGeneration
  saving.value = true; error.value = ''
  try {
    const kb = await data.addKb({ name: name.value.trim(), desc: description.value.trim(), icon: icon.value })
    if (generation !== createGeneration) return
    if (!kb) throw new Error('create failed')
    creating.value = false; open(kb.id)
  } catch { if (generation === createGeneration) error.value = '创建失败，输入已保留，请重试。' }
  finally { if (generation === createGeneration) saving.value = false }
}
</script>

<template>
  <DrawingsGalleryView v-if="standaloneFloatingDrawing" />
  <div v-else ref="workspace" class="knowledge-workspace bounded-workspace" :class="{ 'document-focused': documentFocus }">
    <div v-if="narrow && !documentFocus" class="mobile-workspace-bar mobile-toolbar" role="navigation" aria-label="知识库浏览">
      <button ref="mobileLibraryButton" type="button" aria-label="选择知识库" :aria-controls="`${paneId}-libraries`" :aria-expanded="mobileLibrary" @click="toggleLibraries"><i class="ri-book-2-line" aria-hidden="true" /><span>{{ section?.label || selectedName }}</span><i class="ri-arrow-down-s-line" aria-hidden="true" /></button>
      <button v-if="!selected && !section" ref="mobileDirectoryButton" type="button" aria-label="查看全部目录" :aria-controls="`${paneId}-directory`" :aria-expanded="mobileDirectory" @click="toggleDirectory"><i class="ri-list-check" aria-hidden="true" />目录</button>
      <button type="button" class="mobile-add" aria-label="新增知识库" @click="startCreate"><i class="ri-add-line" aria-hidden="true" /></button>
      <button type="button" aria-label="知识库回收站" @click="trashOpen = true"><i class="ri-delete-bin-line" aria-hidden="true" /></button>
    </div>
    <button v-if="mobileNavigationOpen && !documentFocus" type="button" class="mobile-backdrop navigation-mask" aria-label="关闭知识库导航" tabindex="-1" @click="navigationDismiss.isTopmost() && closeMobile(true)" />
    <aside v-show="!documentFocus && (!narrow || mobileLibrary)" :id="`${paneId}-libraries`" ref="librariesPanel" class="libraries" :class="{ collapsed: !librariesExpanded }" :style="{ '--library-width': `${libraryWidth}px` }" :role="narrow ? 'dialog' : undefined" :aria-modal="narrow ? true : undefined" aria-label="知识库清单" @contextmenu="showLibraryMenu($event, libraries.find(kb => kb.id === selected), undefined, false)" @keydown="trapNavigation">
      <header data-tauri-drag-region="deep">
        <strong v-if="librariesExpanded">知识库</strong>
        <button v-if="librariesExpanded && !narrow" class="library-add icon-button" type="button" aria-label="新增知识库" title="新增知识库" @click="startCreate"><i class="ri-add-line" aria-hidden="true" /></button>
        <button v-if="librariesExpanded && !narrow" class="icon-button" type="button" aria-label="知识库回收站" title="知识库回收站" @click="trashOpen = true"><i class="ri-delete-bin-line" aria-hidden="true" /></button>
        <button type="button" class="pane-toggle icon-button" :aria-label="librariesExpanded ? '收起知识库清单' : '展开知识库清单'" :aria-expanded="librariesExpanded" @click="toggleLibraries"><i class="ri-side-bar-line" aria-hidden="true" /></button>
      </header>
      <nav v-show="librariesExpanded" v-scroll-indicator class="library-list" aria-label="选择知识库">
        <KnowledgeQuickLinks :shortcuts="shortcuts" @navigate="closeMobile()" />
        <button
          type="button"
          class="library-row graph-entry-btn"
          :class="{ active: graphOpen }"
          :aria-pressed="graphOpen"
          aria-label="关系图谱"
          @click="toggleGraph"
        >
          <i class="ri-mind-map" aria-hidden="true" />
          <span>关系图谱</span>
        </button>
        <div class="library-separator" />
        <p class="navigation-label">我的知识库 <span>{{ libraries.length }}</span></p>
        <div
          v-for="item in libraryEntries"
          :key="item.kb.id"
          class="library-entry"
          :class="{
            'is-dragging': spaceDrag.dragging.value === item.kb.id,
            'kb-order-before': spaceDrag.over.value?.kbId === item.kb.id && !spaceDrag.over.value.after,
            'kb-order-after': spaceDrag.over.value?.kbId === item.kb.id && spaceDrag.over.value.after,
          }"
          :data-kb-id="item.kb.id"
        >
          <div
            class="library-heading"
            :class="{ active: selected === item.kb.id, 'is-draggable': spaceDrag.canDragItem(item.kb.id) }"
            :draggable="spaceDrag.canDragItem(item.kb.id)"
            @pointerdown="spaceDrag.onPointerDown($event, item.kb.id)"
            @pointermove="spaceDrag.onPointerMove($event)"
            @pointerup="spaceDrag.onPointerUp()"
            @pointercancel="spaceDrag.onPointerCancel()"
            @dragstart="spaceDrag.onDragStart($event, item.kb.id)"
            @dragover="spaceDrag.onDragOver($event, item.kb.id)"
            @dragleave="spaceDrag.onDragLeave($event, item.kb.id)"
            @drop="spaceDrag.onDrop($event, item.kb.id)"
            @dragend="spaceDrag.onDragEnd($event)"
          >
            <span
              v-if="spaceDrag.canDragItem(item.kb.id)"
              class="library-drag-handle"
              title="拖拽调整知识库顺序"
              aria-hidden="true"
            ><i class="ri-draggable" /></span>
            <button type="button" v-on="libraryMenuEvents(item.kb)" class="library-row" :title="item.kb.name" :class="{ active: selected === item.kb.id }"
              :aria-current="selected === item.kb.id ? 'true' : undefined"
              @click="onLibraryClick(item.kb.id)"><i :class="item.kb.icon" aria-hidden="true" /><span>{{ item.kb.name }}</span><i v-if="item.kb.perm === '仅自己'" class="library-perm ri-lock-line" title="仅自己可见" aria-hidden="true" /><small class="library-count-badge">{{ item.count }}</small></button>
            <button type="button" class="icon-button library-more" :aria-label="`${item.kb.name}的操作`" title="更多操作" aria-haspopup="menu" @click.stop="showLibraryMenu($event, item.kb)"><i class="ri-more-fill" aria-hidden="true" /></button>
          </div>
        </div>
        <p v-if="!libraries.length && !removed.length && data.loadStates.knowledge === 'loaded'" class="navigation-empty">在这里整理你的知识</p>
        <template v-if="removed.length">
          <button type="button" class="library-row removed-toggle" :aria-expanded="showRemoved" @click="showRemoved = !showRemoved">
            <i class="ri-eye-off-line" aria-hidden="true" /><span>已移除</span><small>{{ removed.length }}</small>
            <i :class="showRemoved ? 'ri-arrow-down-s-line' : 'ri-arrow-right-s-line'" aria-hidden="true" />
          </button>
          <template v-if="showRemoved">
            <button v-for="kb in removed" :key="kb.id" type="button" class="library-row restore-library" :title="`恢复显示「${kb.name}」`"
              :aria-label="`恢复显示「${kb.name}」`" :disabled="busy || !!visibilityError" @click="changeVisibility(kb.id, false)">
              <i :class="kb.icon" aria-hidden="true" /><span>{{ kb.name }}</span><small>恢复显示</small>
            </button>
          </template>
        </template>
        <div v-if="visibilityError" class="navigation-empty" role="alert">
          知识库显示设置 · {{ visibilityError }}
          <WaoButton variant="ghost" @click="retry()">重试</WaoButton>
        </div>
      </nav>
      <PaneResizeHandle v-if="!narrow && librariesExpanded && !documentFocus" :storage-key="`wao:knowledge-list-width:${session.account?.accountId ?? ''}:${session.userId}`" label="知识库清单宽度" :default-width="defaultLibraryWidth" :max="520" @resize="libraryWidth = $event" />
    </aside>
    <div class="workspace-main">
      <KnowledgeUnifiedTabBar
        v-if="showUnifiedTabBar"
        :inert="mobileNavigationOpen || undefined"
        :tabs="unifiedTabItems"
        :active-key="activeUnifiedTabKey"
        :panel-id="unifiedPanelId"
        :busy="unifiedBarBusy"
        :show-gallery-home="section?.id === 'drawings'"
        :gallery-home-active="section?.id === 'drawings' && !activeDrawingId"
        :show-drawing-actions="showDrawingBarActions"
        :can-detach-drawing="Boolean(knowledgeTabs.drawingBridge?.canDetach())"
        :detach-disabled="Boolean(knowledgeTabs.drawingBridge?.isDetachMoving())"
        :notes-actions="notesBarActions"
        @select="selectUnifiedTab"
        @close="closeUnifiedTab"
        @rename="renameUnifiedTab"
        @detach="detachUnifiedTab"
        @contextmenu="openUnifiedTabContextMenu"
        @gallery-home="goDrawingsGalleryHome"
        @drawing-share="knowledgeTabs.drawingBridge?.openShareMenu($event)"
        @drawing-export="knowledgeTabs.drawingBridge?.openExportMenu($event)"
        @drawing-fullscreen="knowledgeTabs.drawingBridge?.toggleFullscreen()"
        @drawing-more="knowledgeTabs.drawingBridge?.openMoreMenu($event)"
        @drawing-detach="activeDrawingId && knowledgeTabs.drawingBridge?.detachDrawing(activeDrawingId)"
        @notes-create="knowledgeTabs.notesBridge?.openQuickCreate()"
        @notes-read="knowledgeTabs.notesBridge?.startReading()"
        @notes-reload="knowledgeTabs.notesBridge?.reload()"
        @notes-settings="knowledgeTabs.notesBridge?.openSettings()"
        @notes-trash="knowledgeTabs.notesBridge?.openTrash()"
      />
      <div class="workspace-body">
        <aside v-if="!selected && !section && !graphOpen" v-show="!narrow || mobileDirectory" :id="`${paneId}-directory`" ref="directoryPanel" class="home-directory" :class="{ collapsed: !directoryExpanded }" :style="{ width: directoryExpanded ? `${directoryWidth}px` : '44px' }" :role="narrow ? 'dialog' : undefined" :aria-modal="narrow ? true : undefined" aria-label="全部知识库目录" @keydown="trapNavigation">
          <header class="directory-header" data-tauri-drag-region="deep"><button type="button" class="pane-toggle icon-button" :aria-label="directoryExpanded ? '收起知识库目录' : '展开知识库目录'" :aria-expanded="directoryExpanded" @click="toggleDirectory"><i class="ri-side-bar-line" aria-hidden="true" /></button><strong v-if="directoryExpanded">全部目录</strong><button v-if="directoryExpanded" type="button" class="icon-button" :disabled="!catalog.length || !!keyword" :aria-label="allExpanded ? '折叠全部目录' : '展开全部目录'" :title="allExpanded ? '折叠全部目录' : '展开全部目录'" @click="toggleAll"><i :class="allExpanded ? 'ri-collapse-diagonal-line' : 'ri-expand-diagonal-line'" aria-hidden="true" /></button></header>
          <div v-show="directoryExpanded" v-scroll-indicator class="all-tree" @contextmenu="showLibraryMenu($event)">
            <PaneResizeHandle v-if="!narrow" :storage-key="`wao:directory-width:${session.currentUser.id}`" label="知识库目录宽度" :default-width="260" :max="520" @resize="directoryWidth = $event" />
            <p v-if="keyword" class="tree-search-hint">“{{ query.trim() }}” 的匹配目录</p>
            <section v-for="item in treeGroups" :key="item.kb.id" v-on="libraryMenuEvents(item.kb)" class="tree-library">
              <button type="button" class="tree-library-title" :title="item.kb.name" @click="open(item.kb.id)"><i :class="item.kb.icon" aria-hidden="true" /><span>{{ item.kb.name }}</span><i class="ri-arrow-right-s-line" aria-hidden="true" /></button>
              <KnowledgeDirectoryTree :nodes="item.rows" :expanded="item.expanded" :label="`${item.kb.name}的目录`" :searching="!!keyword" :icon-of="documentIcon" @context="(event, node) => showLibraryMenu(event, item.kb, node)" @toggle="(key, expanded) => toggleNode(item.kb.id, key, expanded)" @open="open(item.kb.id, $event)" />
            </section>
            <p v-if="!treeGroups.length && keyword" class="navigation-empty">没有匹配的目录</p>
          </div>
        </aside>
        <main :id="unifiedPanelId" class="workspace-content" :inert="mobileNavigationOpen || undefined">
          <KnowledgeGraphPanel
            v-if="graphOpen"
            :focus-key="graphFocusKey"
            @close="closeGraph"
            @open-node="openGraphNode"
          />
          <NotesView
            v-if="notesMounted"
            v-show="!graphOpen && section?.id === 'notes'"
            gallery
            :unified-tabs="showUnifiedTabBar"
          />
          <DrawingsGalleryView
            v-if="drawingsMounted"
            v-show="!graphOpen && section?.id === 'drawings'"
            unified-tabs
          />
          <VoiceRecordingsView
            v-if="voiceRecordingsMounted"
            v-show="!graphOpen && section?.id === 'voice-recordings'"
          />
          <WeReadStudyView
            v-if="readingMounted"
            v-show="!graphOpen && section?.id === 'reading'"
          />
          <KbDetailView
            v-if="selected && !graphOpen"
            ref="detail"
            unified-tabs
            :narrow="narrow"
            :navigation-hidden="mobileNavigationOpen"
            @focus-change="documentFocus = $event"
          />
          <section v-else-if="!section" v-show="!graphOpen" v-scroll-indicator class="knowledge-home" @contextmenu="showLibraryMenu($event)">
        <div class="home-inner">
          <header class="home-header" data-tauri-drag-region="deep">
            <div class="home-title"><span class="home-title-icon" aria-hidden="true"><i class="ri-book-open-line" /></span><div><h1>知识库</h1><p>{{ libraries.length }} 个知识库<span aria-hidden="true"> · </span>{{ totalDocuments }} 篇文档</p></div><WaoButton class="home-create" @click="startCreate"><i class="ri-add-line" aria-hidden="true" />新增知识库</WaoButton></div>
            <div class="home-discovery">
              <label class="home-search"><i class="ri-search-line" aria-hidden="true" /><input ref="searchInput" v-model="query" type="search" aria-label="搜索知识库、文件夹或文档" aria-keyshortcuts="Control+j Meta+j" placeholder="搜索知识库、文件夹或文档" maxlength="200" /><kbd aria-hidden="true">Ctrl J</kbd></label>
              <div class="home-views" role="group" aria-label="内容展示方式"><button type="button" :class="{ active: view === 'directory' }" :aria-pressed="view === 'directory'" @click="view = 'directory'"><i class="ri-list-check" aria-hidden="true" />全部内容</button><button type="button" :class="{ active: view === 'recent' }" :aria-pressed="view === 'recent'" @click="view = 'recent'"><i class="ri-time-line" aria-hidden="true" />最近更新</button></div>
            </div>
            <p v-if="keyword" class="search-summary" role="status">找到 {{ index.length }} 个知识库中的 {{ resultCount }} 篇文档<button type="button" @click="clearSearch">清除搜索</button></p>
          </header>
          <div v-if="(data.loadStates.knowledge === 'loading' || data.loadStates.knowledge === 'idle') && !libraries.length" class="wao-read-placeholder" aria-busy="true"></div>
          <WaoEmptyState v-else-if="data.loadStates.knowledge === 'error'" title="知识库读取失败" :description="data.recoveringDomains?.has('knowledge') ? '连接暂时不稳定，正在自动重新读取…' : libraries.length ? '以下为上次读取的目录，请重试获取最新内容。' : '请检查连接后重试。'" icon="ri-error-warning-line" role="alert"><template v-if="!data.recoveringDomains?.has('knowledge')" #actions><WaoButton @click="data.retryDomain('knowledge')">重新读取知识库</WaoButton></template></WaoEmptyState>
          <WaoEmptyState v-else-if="!index.length" :title="keyword ? '没有匹配的内容' : removed.length ? '暂无显示的知识库' : '还没有知识库'" :description="keyword ? '换个关键词，或清除搜索查看全部内容。' : removed.length ? '可从知识库清单底部的「已移除」恢复显示。' : '创建一个知识库，开始整理文档。'"><template #actions><WaoButton v-if="keyword" @click="clearSearch">清除搜索</WaoButton><WaoButton v-else @click="startCreate">新增知识库</WaoButton></template></WaoEmptyState>
          <template v-if="view === 'directory'">
            <section v-for="item in homeGroups" :key="item.kb.id" v-on="libraryMenuEvents(item.kb)" class="index-library">
              <header class="index-library-header"><button type="button" class="library-title" @click="open(item.kb.id)"><i :class="item.kb.icon" aria-hidden="true" /><span>{{ item.kb.name }}</span><i class="ri-arrow-right-s-line" aria-hidden="true" /></button><span class="library-count">{{ item.count }} 篇文档</span></header>
              <p v-if="item.kb.desc" class="library-description">{{ item.kb.desc }}</p>
              <KnowledgeDirectoryTree v-if="item.rows.length" :key="query" :nodes="item.rows" :expanded="item.expanded"
                :label="`${item.kb.name}的首页目录`" :searching="!!keyword" :icon-of="documentIcon" :pagination="indexPages"
                @context="(event, node) => showLibraryMenu(event, item.kb, node)"
                @toggle="(key, value) => indexOpen[item.kb.id] = { ...item.expanded, [key]: value }"
                @open="open(item.kb.id, $event)">
                <template #suffix="{ node }">
                  <template v-if="node.kind === 'doc'">
                    <DocumentTagSummary :tags="data.docById(node.id)?.tags" />
                    <span class="row-leader" aria-hidden="true" />
                    <time v-if="documentTime(node.id)" :title="absoluteTime(documentTime(node.id))">{{ relativeTime(documentTime(node.id), now) }}</time>
                  </template>
                </template>
              </KnowledgeDirectoryTree>
              <p v-if="!item.rows.length && data.loadStates.knowledge === 'loaded'" class="empty">暂无文档，<button type="button" @click="open(item.kb.id)">打开知识库开始整理</button></p>
            </section>
          </template>
          <section v-else-if="index.length" class="recent-documents" aria-label="最近更新的文档">
            <div v-for="item in recentDocuments.slice(0, recentLimit)" :key="`${item.kb.id}:${item.node.id}`" v-on="libraryMenuEvents(item.kb, item.node)" class="recent-row"><button type="button" :title="item.node.title" @click="open(item.kb.id, item.node.id)"><i class="recent-icon" :class="documentIcon(item.node.id)" aria-hidden="true" /><span class="recent-main"><span class="index-title">{{ item.node.title }}</span><small>{{ item.kb.name }}</small></span><DocumentTagSummary :tags="data.docById(item.node.id)?.tags" /><time v-if="item.updated" :title="absoluteTime(item.updated)">{{ relativeTime(item.updated, now) }}</time></button></div>
            <WaoButton v-if="recentDocuments.length > recentLimit" variant="ghost" class="show-more" @click="recentLimit += 50">显示更多文档<i class="ri-arrow-down-s-line" aria-hidden="true" /></WaoButton>
            <p v-if="!recentDocuments.length" class="empty">{{ keyword ? '没有匹配的文档，试试全部内容。' : '还没有文档，从知识库开始记录吧。' }}</p>
          </section>
        </div>
      </section>
        </main>
      </div>
    </div>
    <ContextActionMenu ref="libraryMenu" />
    <ChatShareDialog v-if="chatDocument" :key="chatDocument" :source="{ kind: 'document', id: chatDocument }" @close="chatDocument = ''" />
    <ConfirmActionDialog v-if="confirmation" :action="confirmation" @close="dismissConfirmation" />
    <MoveDocDialog
      v-if="movingDoc"
      :doc-id="movingDoc.docId"
      :source-kb-id="movingDoc.sourceKbId"
      @moved="onWorkspaceDocMoved"
      @close="movingDoc = null"
    />
    <KnowledgeTrashDialog v-if="trashOpen" @close="trashOpen = false" @restored="data.refreshKnowledge()" />
    <SettingsDialogShell v-if="creating" title="新增知识库" width="520px" height="auto" :close-disabled="saving" @close="creating = false">
      <form class="create-form" @submit.prevent="create"><WaoField label="名称" required v-slot="field"><input :id="field.id" v-model="name" :disabled="saving" required autofocus /></WaoField><WaoField label="简介" v-slot="field"><textarea :id="field.id" v-model="description" :disabled="saving" rows="2" /></WaoField><KnowledgeIconPicker v-model="icon" :disabled="saving" /><p v-if="error" role="alert">{{ error }}</p><WaoButton type="submit" :loading="saving" :disabled="!name.trim()">{{ saving ? '创建中…' : '创建' }}</WaoButton></form>
    </SettingsDialogShell>
  </div>
</template>

<style scoped>
/* AppLayout and TabWindow provide the available height, including the real footer. */
.knowledge-workspace { position: relative; display: flex; flex: 1; width: 100%; min-width: 0; min-height: 0; overflow: hidden; color: var(--wao-text); background: var(--wao-bg-card); }
button { color: inherit; font: inherit; cursor: pointer; }
button:focus-visible, input:focus-visible { outline: 2px solid var(--wao-primary); outline-offset: -2px; }
button:disabled { cursor: not-allowed; opacity: .5; }
.libraries { position: relative; display: flex; flex-direction: column; flex: 0 0 auto; width: var(--library-width); max-width: 32%; border-right: 1px solid var(--wao-line); background: var(--wao-bg-tab); overflow: hidden; }
.libraries.collapsed { width: 44px; }
.libraries header, .directory-header { display: flex; align-items: center; gap: 2px; min-height: 76px; padding: 0 12px 0 var(--wao-space-2); flex-shrink: 0; }
.libraries header strong, .directory-header strong { flex: 1; font-size: var(--wao-font-section); white-space: nowrap; }
.libraries.collapsed header, .home-directory.collapsed .directory-header { padding: 0; }
.icon-button { display: inline-flex; justify-content: center; align-items: center; flex: 0 0 32px; min-width: 32px; min-height: 32px; padding: 0; border: 0; border-radius: var(--wao-radius-control); background: transparent; color: var(--wao-text-3); }
.icon-button:hover:not(:disabled) { color: var(--wao-primary-text); background: var(--wao-primary-soft); }
.pane-toggle { min-width: 36px; min-height: 36px; }
.collapsed .pane-toggle { min-width: 44px; min-height: 44px; }
.library-list { overflow: auto; display: flex; flex-direction: column; gap: 2px; padding: 0 var(--wao-space-1) var(--wao-space-2); }
.library-list :deep(.library-row) { font: inherit; color: inherit; cursor: pointer; display: flex; align-items: center; gap: var(--wao-space-1); width: 100%; text-align: left; flex-shrink: 0; min-height: 36px; padding: 6px var(--wao-space-1); border: 0; border-radius: var(--wao-radius-control); background: transparent; }
.library-separator { flex: none; border-top: 1px solid var(--wao-line); margin: var(--wao-space-1); }
.library-list :deep(.library-row:hover) { background: var(--wao-bg-hover); }
.library-list :deep(.library-row.active) { background: var(--wao-bg-hover-2); color: var(--wao-text); font-weight: var(--wao-weight-heading); }
.library-list :deep(.library-row > i) { flex-shrink: 0; font-size: var(--wao-font-section); }
.library-list :deep(.library-row span) { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.library-heading { position: relative; display: flex; align-items: center; border-radius: var(--wao-radius-control); }
.library-heading:hover, .library-heading:focus-within { background: var(--wao-bg-hover); }
.library-heading.active { background: var(--wao-bg-hover-2); }
.library-heading .library-row { flex: 1; min-width: 0; }
.library-heading .library-row:hover, .library-heading .library-row.active { background: transparent; }
.library-perm { flex-shrink: 0; color: var(--wao-text-faint); font-size: var(--wao-font-caption); }
.library-more { flex: 0 0 28px; min-width: 28px; min-height: 28px; margin-right: 4px; color: var(--wao-text-3); }
.library-more:hover:not(:disabled) { background: var(--wao-bg-hover-2); color: var(--wao-text); }
@media (hover: hover) and (pointer: fine) {
  .library-heading .library-more { position: absolute; right: 4px; margin-right: 0; opacity: 0; pointer-events: none; transition: opacity .12s ease; }
  .library-heading:is(:hover, :focus-within) .library-more { opacity: 1; pointer-events: auto; background: var(--wao-bg-hover-2); }
  .library-heading:is(:hover, :focus-within) .library-count-badge { opacity: 0; }
}
@media (hover: none), (pointer: coarse) {
  .library-more { flex-basis: 44px; min-width: 44px; min-height: 44px; margin-right: 0; }
}
.removed-toggle { margin-top: var(--wao-space-2); color: var(--wao-text-3); }
.library-entry { position: relative; flex-shrink: 0; min-width: 0; }
.library-entry.is-dragging { opacity: .45; }
.library-entry.is-dragging .library-heading { background: var(--wao-primary-tint); }
.library-entry.kb-order-before::before,
.library-entry.kb-order-after::after {
  content: '';
  position: absolute;
  left: 8px;
  right: 8px;
  height: 2px;
  border-radius: var(--wao-radius-checkbox);
  background: var(--wao-primary);
  pointer-events: none;
  z-index: 2;
}
.library-entry.kb-order-before::before { top: -1px; }
.library-entry.kb-order-after::after { bottom: -1px; }
.library-drag-handle {
  position: absolute;
  left: -6px;
  top: 50%;
  transform: translateY(-50%);
  display: inline-grid;
  place-items: center;
  width: 14px;
  height: 22px;
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
  cursor: grab;
  opacity: 0;
  pointer-events: none;
  z-index: 1;
  transition: opacity .12s ease, color .12s ease;
}
.library-drag-handle:active { cursor: grabbing; }
.library-heading.is-draggable:is(:hover, :focus-within) .library-drag-handle,
.library-entry.is-dragging .library-drag-handle {
  opacity: .78;
  pointer-events: auto;
}
.library-heading.is-draggable .library-drag-handle:hover {
  opacity: 1;
  color: var(--wao-primary-text);
}
.library-list:has(.library-entry.is-dragging) .library-more {
  pointer-events: none;
}
@media (hover: none), (pointer: coarse) {
  .library-drag-handle { display: none; }
}
.library-list small, .navigation-label, .navigation-empty, .tree-search-hint { color: var(--wao-text-3); font-size: var(--wao-font-caption); font-weight: 400; }
.library-list small { font-variant-numeric: tabular-nums; }
.restore-library small { color: var(--wao-primary-text); flex-shrink: 0; }
.navigation-label { display: flex; justify-content: space-between; margin: 12px var(--wao-space-1) 4px; }
.navigation-empty, .tree-search-hint { padding: var(--wao-space-1); overflow-wrap: anywhere; }
.home-directory { position: relative; display: flex; flex-direction: column; flex-shrink: 0; min-width: 0; max-width: 32%; border-right: 1px solid var(--wao-line); background: var(--wao-bg-tab); }
.all-tree { --knowledge-tree-indent: 12px; overflow: auto; min-height: 0; padding: 0 var(--wao-space-1) var(--wao-space-2); }
.tree-library + .tree-library { margin-top: var(--wao-space-2); }
.tree-library-title { display: flex; align-items: center; gap: var(--wao-space-1); width: 100%; min-height: 36px; padding: 6px var(--wao-space-1); border: 0; border-radius: var(--wao-radius-control); background: transparent; text-align: left; font-weight: var(--wao-weight-heading); }
.tree-library-title:hover { background: var(--wao-bg-hover); }
.tree-library-title span { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.workspace-main { flex: 1; display: flex; flex-direction: column; min-width: 0; min-height: 0; overflow: hidden; }
.workspace-body { flex: 1; display: flex; min-width: 0; min-height: 0; overflow: hidden; }
.workspace-content { flex: 1; min-width: 0; min-height: 0; overflow: hidden; container: kb-workspace / inline-size; }
.workspace-content :deep(.kb-detail) { height: 100%; }
.knowledge-home { height: 100%; overflow: auto; padding: var(--wao-space-2); background: var(--wao-bg-sub); }
.home-inner { max-width: 1080px; min-height: 100%; margin-inline: auto; background: var(--wao-bg-card); border-radius: var(--wao-radius-card); padding: clamp(16px, 4cqi, 48px) clamp(16px, 6cqi, 72px); }
.home-title { display: flex; gap: var(--wao-space-2); align-items: center; min-width: 0; }
h1 { font-size: var(--wao-font-title); font-weight: var(--wao-weight-heading); margin: 0; }
.home-title p { margin: 4px 0 0; color: var(--wao-text-3); font-size: var(--wao-font-help); }
.home-title-icon { display: inline-flex; width: 44px; height: 44px; align-items: center; justify-content: center; color: var(--wao-primary-text); background: var(--wao-primary-soft); border-radius: var(--wao-radius-card); font-size: var(--wao-font-title); }
.home-create { margin-left: auto; flex-shrink: 0; }
.home-discovery { display: flex; flex-wrap: wrap; align-items: center; gap: var(--wao-space-2); margin-top: 12px; padding-bottom: var(--wao-space-1); border-bottom: 1px solid var(--wao-line); }
.home-search { flex: 1 1 260px; min-width: 0; display: flex; align-items: center; gap: var(--wao-space-1); min-height: var(--wao-control-height); padding: 0 12px; border: 1px solid var(--wao-line-control); border-radius: var(--wao-radius-control); background: var(--wao-bg-card); color: var(--wao-text-3); }
.home-search:focus-within { border-color: var(--wao-primary); }
.home-search input { flex: 1; width: 100%; min-width: 0; min-height: 38px; padding: 0; border: 0; outline: 0; background: transparent; color: var(--wao-text); font: inherit; font-size: var(--wao-font-body); }
.home-search kbd { flex-shrink: 0; color: var(--wao-text-3); font: inherit; font-size: var(--wao-font-caption); white-space: nowrap; }
.home-views { display: flex; gap: 4px; }
.home-views button { display: inline-flex; align-items: center; gap: 6px; min-height: 36px; padding: 6px 10px; border: 0; border-radius: var(--wao-radius-control); background: transparent; color: var(--wao-text-3); white-space: nowrap; }
.home-views button:hover { background: var(--wao-bg-hover); }
.home-views button.active { background: var(--wao-primary-soft); color: var(--wao-primary-text); }
.search-summary { display: flex; flex-wrap: wrap; align-items: center; gap: var(--wao-space-1); margin: var(--wao-space-2) 0 0; color: var(--wao-text-3); font-size: var(--wao-font-help); }
.search-summary button, .empty button { padding: 0; border: 0; background: transparent; color: var(--wao-primary-text); text-decoration: underline; text-underline-offset: 3px; }
.index-library { margin-top: 12px; padding-bottom: var(--wao-space-1); }
.index-library + .index-library { border-top: 1px solid var(--wao-line); padding-top: 12px; }
.index-library-header { display: flex; align-items: center; gap: var(--wao-space-2); min-width: 0; margin-bottom: var(--wao-space-1); }
.library-title { display: inline-flex; gap: var(--wao-space-1); align-items: center; min-width: 0; max-width: 100%; padding: 0; border: 0; background: transparent; min-height: 36px; text-align: left; font-size: var(--wao-font-section); font-weight: var(--wao-weight-heading); }
.library-title:hover { color: var(--wao-primary-text); }
.library-title > span { min-width: 0; overflow-wrap: anywhere; }
.library-title > i { flex-shrink: 0; }
.library-count { flex-shrink: 0; margin-left: auto; color: var(--wao-text-3); font-size: var(--wao-font-caption); }
.library-description { margin: 0 0 var(--wao-space-2); color: var(--wao-text-3); font-size: var(--wao-font-help); overflow-wrap: anywhere; }
.index-library { --knowledge-tree-indent: 14px; }
.recent-row button:hover { color: var(--wao-primary-text); background: var(--wao-bg-hover); }
.index-title { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.row-leader { align-self: center; flex: 1; min-width: 16px; border-bottom: 1px dotted var(--wao-line-strong); margin-inline: var(--wao-space-1); }
time { color: var(--wao-text-3); font-size: var(--wao-font-caption); flex-shrink: 0; white-space: nowrap; font-variant-numeric: tabular-nums; }
.empty { margin: var(--wao-space-1) 0; color: var(--wao-text-3); font-size: var(--wao-font-help); }
.show-more { margin-top: var(--wao-space-1); }
.recent-documents { margin-top: var(--wao-space-2); }
.recent-row + .recent-row { border-top: 1px solid var(--wao-line); }
.recent-row button { display: flex; gap: var(--wao-space-2); align-items: center; width: 100%; min-width: 0; min-height: 64px; padding: 10px var(--wao-space-1); text-align: left; border: 0; border-radius: var(--wao-radius-control); background: transparent; }
.recent-icon { color: var(--wao-text-3); font-size: var(--wao-font-section); }
.recent-main { display: flex; flex: 1; flex-direction: column; gap: 3px; min-width: 0; }
.recent-main small { color: var(--wao-text-3); font-size: var(--wao-font-caption); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.create-form { padding: var(--wao-space-3); display: grid; gap: var(--wao-space-2); }
.create-form > [role='alert'] { color: var(--wao-danger-strong); margin: 0; font-size: var(--wao-font-help); }
.mobile-workspace-bar { display: none; }
.mobile-backdrop { position: absolute; inset: 44px 0 0; z-index: 25; padding: 0; border: 0; background: var(--wao-mask-bg); }
@container app-main (max-width: 1200px) { .knowledge-home { padding-inline: var(--wao-space-3); } .home-search kbd { display: none; } }
@container app-main (max-width: 900px) {
  .knowledge-workspace { flex-direction: column; }
  .mobile-workspace-bar { display: flex; justify-content: space-between; gap: var(--wao-space-1); flex: 0 0 44px; min-width: 0; border-bottom: 1px solid var(--wao-line); padding-inline: var(--wao-space-1); }
  .mobile-workspace-bar button { display: inline-flex; align-items: center; gap: 6px; min-width: 0; min-height: 44px; padding: 0 var(--wao-space-1); border: 0; background: transparent; }
  .mobile-workspace-bar button span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .mobile-workspace-bar .mobile-add { min-width: 44px; margin-left: auto; flex-shrink: 0; }
  .libraries, .home-directory { position: absolute; inset: 44px auto 0 0; width: min(300px, calc(100% - 32px)) !important; max-width: none; z-index: 26; box-shadow: var(--wao-shadow-pop); }
  .libraries.collapsed, .home-directory.collapsed { display: none; }
  .home-directory :deep(.pane-resize-handle) { display: none; }
  .knowledge-home { padding: var(--wao-space-3) var(--wao-space-2); }
  .home-title { flex-wrap: wrap; gap: var(--wao-space-1); }
  .home-create { padding-inline: var(--wao-space-1); }
  .home-discovery { gap: var(--wao-space-1); }
  .home-search { flex-basis: 100%; }
  .home-search input { font-size: var(--wao-font-reading); }
  .home-title-icon { display: none; }
  .index-library { --knowledge-tree-indent: 12px; --knowledge-tree-max-indent: 36px; }
  .row-leader { display: none; }
  .index-library :deep(.node-title) { flex: 1; }
  .index-library time { max-width: 96px; overflow: hidden; text-overflow: ellipsis; }
  .library-count { font-size: var(--wao-font-caption); }
}
@container app-main (max-width: 390px) { .recent-row button { flex-wrap: wrap; gap: var(--wao-space-1); } .recent-row time { margin-left: 24px; } }
@media (pointer: coarse) { .icon-button, .pane-toggle, .library-list :deep(.library-row), .home-views button, .tree-library-title, .library-title { min-height: 44px; } }
</style>
