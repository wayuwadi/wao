import { computed, ref, shallowRef, watch } from 'vue'
import { defineStore } from 'pinia'
import { useSessionStore } from '@/stores/session'
import { drawingWorkspace } from '@/utils/drawingWorkspace'
import type { DrawingEngine, DrawingFileSummary } from '@/api/drawings'

export type KnowledgeUnifiedTabKind = 'doc' | 'notes' | 'drawing'
export type KnowledgeUnifiedTabSubType = 'document' | 'spreadsheet' | 'drawing' | 'excalidraw' | 'drawio'

export interface KnowledgeUnifiedTab {
  key: string
  kind: KnowledgeUnifiedTabKind
  entityId: string
  kbId?: string
  title: string
  subType?: KnowledgeUnifiedTabSubType
}

export interface DrawingWorkspaceBridge {
  getActiveId: () => string | null
  isTabBusy: () => boolean
  isUnsavedPromptOpen: () => boolean
  canDetach: () => boolean
  isDetachMoving: () => boolean
  selectDrawing: (id: string) => Promise<void>
  backToGallery: () => Promise<void>
  closeDrawingTab: (id: string, onAfterClose?: () => Promise<void> | void) => Promise<boolean>
  renameDrawing: (id: string, title: string) => Promise<void>
  openTabMenu: (event: MouseEvent, id: string, onClose?: () => void) => void
  detachDrawing: (id?: string, options?: { floating?: boolean }) => Promise<void>
  openShareMenu: (event: MouseEvent) => void
  openExportMenu: (event: MouseEvent) => void
  toggleFullscreen: () => void
  openMoreMenu: (event: MouseEvent) => void
  hasDirtyDrawing: (id: string) => boolean
}

export interface NotesWorkspaceBridge {
  getTodayCharacters: () => number
  isTodayCountLoading: () => boolean
  isTodayCountError: () => boolean
  isLoading: () => boolean
  isRefreshing: () => boolean
  canRead: () => boolean
  openQuickCreate: () => void
  startReading: () => void
  reload: () => void
  openSettings: () => void
  openTrash: () => void
}

export const NOTES_TAB_KEY = 'notes'
export const docTabKey = (docId: string) => `doc:${docId}`
export const drawingTabKey = (drawingId: string) => `drawing:${drawingId}`

const STORAGE_KEY_PREFIX = 'wao:knowledge-unified-tabs-v1:'
const validId = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9_-]{1,120}$/.test(value)

function sanitizeSubType(kind: KnowledgeUnifiedTabKind, value: unknown): KnowledgeUnifiedTabSubType | undefined {
  if (kind === 'doc') {
    return value === 'spreadsheet' || value === 'drawing' || value === 'document' ? value : 'document'
  }
  if (kind === 'drawing') {
    return value === 'drawio' ? 'drawio' : 'excalidraw'
  }
  return undefined
}

function normalizeTab(raw: unknown): KnowledgeUnifiedTab | null {
  if (!raw || typeof raw !== 'object') return null
  const item = raw as Record<string, unknown>
  if (item.kind === 'notes') {
    return { key: NOTES_TAB_KEY, kind: 'notes', entityId: NOTES_TAB_KEY, title: '小记' }
  }
  if (item.kind === 'doc' && validId(item.entityId)) {
    const kbId = validId(item.kbId) && item.kbId !== 'kb-notes' ? item.kbId : undefined
    return {
      key: docTabKey(item.entityId),
      kind: 'doc',
      entityId: item.entityId,
      kbId,
      title: typeof item.title === 'string' && item.title.trim() ? item.title : '未命名文档',
      subType: sanitizeSubType('doc', item.subType),
    }
  }
  if (item.kind === 'drawing' && validId(item.entityId)) {
    return {
      key: drawingTabKey(item.entityId),
      kind: 'drawing',
      entityId: item.entityId,
      title: typeof item.title === 'string' && item.title.trim() ? item.title : '未命名草图',
      subType: sanitizeSubType('drawing', item.subType),
    }
  }
  return null
}

function loadLegacyTabs(accountId: string | undefined, userId: string): KnowledgeUnifiedTab[] {
  const result: KnowledgeUnifiedTab[] = []
  const seen = new Set<string>()
  try {
    const rawDocs = sessionStorage.getItem(`wao-task-view-v1:${accountId ?? ''}:${userId}:knowledge-documents`)
    if (rawDocs) {
      const parsed = JSON.parse(rawDocs) as { ids?: unknown }
      if (Array.isArray(parsed.ids)) {
        for (const id of parsed.ids) {
          if (validId(id) && !seen.has(docTabKey(id))) {
            seen.add(docTabKey(id))
            result.push({ key: docTabKey(id), kind: 'doc', entityId: id, title: '未命名文档', subType: 'document' })
          }
        }
      }
    }
  } catch { /* ignore legacy doc tabs */ }
  try {
    const savedDrawings = drawingWorkspace(accountId, userId).read()
    for (const id of savedDrawings.ids) {
      if (validId(id) && !seen.has(drawingTabKey(id))) {
        seen.add(drawingTabKey(id))
        result.push({ key: drawingTabKey(id), kind: 'drawing', entityId: id, title: '未命名草图', subType: 'excalidraw' })
      }
    }
  } catch { /* ignore legacy drawing tabs */ }
  return result
}

export const useKnowledgeTabsStore = defineStore('knowledge-unified-tabs', () => {
  const session = useSessionStore()
  const ownerKey = computed(() => `${session.account?.accountId ?? ''}:${session.userId}`)
  const canPersist = computed(() => Boolean(session.userId))
  const storageKey = computed(() => `${STORAGE_KEY_PREFIX}${ownerKey.value}`)

  const tabs = ref<KnowledgeUnifiedTab[]>([])
  const activeKey = ref('')
  const suppressAutoNotes = ref(false)
  const closingDocTabId = ref<string | null>(null)
  const migratingDocFrom = ref<string | null>(null)
  const reconciledDrawingsOwner = ref('')
  const drawingBridge = shallowRef<DrawingWorkspaceBridge | null>(null)
  const notesBridge = shallowRef<NotesWorkspaceBridge | null>(null)

  function persist() {
    if (!canPersist.value) return
    try {
      localStorage.setItem(
        storageKey.value,
        JSON.stringify({ tabs: tabs.value, activeKey: activeKey.value }),
      )
    } catch { /* Unavailable storage must not block workspace tabs. */ }
  }

  function loadForCurrentOwner() {
    suppressAutoNotes.value = false
    closingDocTabId.value = null
    migratingDocFrom.value = null
    if (!canPersist.value) {
      tabs.value = []
      activeKey.value = ''
      return
    }
    try {
      const raw = localStorage.getItem(storageKey.value)
      if (raw !== null) {
        const parsed = JSON.parse(raw) as { tabs?: unknown; activeKey?: unknown }
        const loaded: KnowledgeUnifiedTab[] = []
        const seen = new Set<string>()
        if (Array.isArray(parsed?.tabs)) {
          for (const item of parsed.tabs) {
            const normalized = normalizeTab(item)
            if (normalized && !seen.has(normalized.key)) {
              seen.add(normalized.key)
              loaded.push(normalized)
            }
          }
        }
        tabs.value = loaded
        activeKey.value = typeof parsed?.activeKey === 'string' && seen.has(parsed.activeKey)
          ? parsed.activeKey
          : ''
        return
      }
    } catch { /* Corrupted storage falls back cleanly. */ }
    tabs.value = loadLegacyTabs(session.account?.accountId, session.userId)
    activeKey.value = ''
  }

  watch(ownerKey, () => {
    reconciledDrawingsOwner.value = ''
    loadForCurrentOwner()
  }, { immediate: true, flush: 'sync' })

  const drawingIds = computed(() =>
    tabs.value.filter(tab => tab.kind === 'drawing').map(tab => tab.entityId),
  )

  function registerDrawingBridge(bridge: DrawingWorkspaceBridge) {
    drawingBridge.value = bridge
    return () => {
      if (drawingBridge.value === bridge) drawingBridge.value = null
    }
  }

  function registerNotesBridge(bridge: NotesWorkspaceBridge) {
    notesBridge.value = bridge
    return () => {
      if (notesBridge.value === bridge) notesBridge.value = null
    }
  }

  function setActiveKey(key: string) {
    const next = key && tabs.value.some(tab => tab.key === key) ? key : ''
    if (activeKey.value === next) return
    activeKey.value = next
    persist()
  }

  function openDocTab(input: {
    docId: string
    kbId?: string
    title?: string
    pageType?: 'document' | 'spreadsheet' | 'drawing'
  }, activate = true) {
    if (!validId(input.docId) || input.kbId === 'kb-notes') return
    const key = docTabKey(input.docId)
    const existing = tabs.value.find(tab => tab.key === key)
    const nextTitle = input.title?.trim() || existing?.title || '未命名文档'
    const nextSubType = input.pageType ?? existing?.subType ?? 'document'
    const nextKbId = input.kbId && input.kbId !== 'kb-notes' ? input.kbId : existing?.kbId
    let changed = false
    if (existing) {
      if (existing.title !== nextTitle) { existing.title = nextTitle; changed = true }
      if (existing.subType !== nextSubType) { existing.subType = nextSubType; changed = true }
      if (nextKbId && existing.kbId !== nextKbId) { existing.kbId = nextKbId; changed = true }
    } else {
      tabs.value = [
        ...tabs.value,
        { key, kind: 'doc', entityId: input.docId, kbId: nextKbId, title: nextTitle, subType: nextSubType },
      ]
      changed = true
    }
    if (activate && activeKey.value !== key) {
      activeKey.value = key
      changed = true
    }
    if (changed) persist()
  }

  function openNotesTab(activate = true) {
    suppressAutoNotes.value = false
    let changed = false
    if (!tabs.value.some(tab => tab.key === NOTES_TAB_KEY)) {
      tabs.value = [
        ...tabs.value,
        { key: NOTES_TAB_KEY, kind: 'notes', entityId: NOTES_TAB_KEY, title: '小记' },
      ]
      changed = true
    }
    if (activate && activeKey.value !== NOTES_TAB_KEY) {
      activeKey.value = NOTES_TAB_KEY
      changed = true
    }
    if (changed) persist()
  }

  function openDrawingTab(input: {
    id: string
    title?: string
    engine?: DrawingEngine
  }, activate = true) {
    if (!validId(input.id)) return
    const key = drawingTabKey(input.id)
    const existing = tabs.value.find(tab => tab.key === key)
    const nextTitle = input.title?.trim() || existing?.title || '未命名草图'
    const nextSubType: 'drawio' | 'excalidraw' = input.engine === 'drawio'
      ? 'drawio'
      : input.engine === 'excalidraw'
        ? 'excalidraw'
        : existing?.subType === 'drawio'
          ? 'drawio'
          : 'excalidraw'
    let changed = false
    if (existing) {
      if (existing.title !== nextTitle) { existing.title = nextTitle; changed = true }
      if (existing.subType !== nextSubType) { existing.subType = nextSubType; changed = true }
    } else {
      tabs.value = [
        ...tabs.value,
        { key, kind: 'drawing', entityId: input.id, title: nextTitle, subType: nextSubType },
      ]
      changed = true
    }
    if (activate && activeKey.value !== key) {
      activeKey.value = key
      changed = true
    }
    if (changed) persist()
  }

  function updateDocMeta(docId: string, patch: { kbId?: string; title?: string; pageType?: 'document' | 'spreadsheet' | 'drawing' }) {
    const tab = tabs.value.find(item => item.key === docTabKey(docId))
    if (!tab) return
    let changed = false
    if (patch.kbId && patch.kbId !== 'kb-notes' && tab.kbId !== patch.kbId) {
      tab.kbId = patch.kbId
      changed = true
    }
    if (patch.title !== undefined) {
      const normalized = patch.title.trim() || '未命名文档'
      if (tab.title !== normalized) {
        tab.title = normalized
        changed = true
      }
    }
    if (patch.pageType && tab.subType !== patch.pageType) {
      tab.subType = patch.pageType
      changed = true
    }
    if (changed) persist()
  }

  function syncDocKb(docId: string, targetKbId: string) {
    updateDocMeta(docId, { kbId: targetKbId })
  }

  function updateDrawingMeta(drawingId: string, patch: { title?: string; engine?: DrawingEngine }) {
    const tab = tabs.value.find(item => item.key === drawingTabKey(drawingId))
    if (!tab) return
    let changed = false
    if (patch.title !== undefined) {
      const normalized = patch.title.trim() || '未命名草图'
      if (tab.title !== normalized) {
        tab.title = normalized
        changed = true
      }
    }
    if (patch.engine) {
      const nextSubType = patch.engine === 'drawio' ? 'drawio' : 'excalidraw'
      if (tab.subType !== nextSubType) {
        tab.subType = nextSubType
        changed = true
      }
    }
    if (changed) persist()
  }

  function neighborAfterClose(key: string): KnowledgeUnifiedTab | null {
    const index = tabs.value.findIndex(tab => tab.key === key)
    if (index < 0) return null
    return tabs.value[index + 1] ?? tabs.value[index - 1] ?? null
  }

  function removeTab(key: string): KnowledgeUnifiedTab | null {
    const index = tabs.value.findIndex(tab => tab.key === key)
    if (index < 0) return null
    const neighbor = tabs.value[index + 1] ?? tabs.value[index - 1] ?? null
    const nextTabs = tabs.value.filter(tab => tab.key !== key)
    tabs.value = nextTabs
    if (activeKey.value === key) {
      activeKey.value = neighbor?.key ?? ''
    }
    persist()
    return neighbor
  }

  function removeDocTab(docId: string): KnowledgeUnifiedTab | null {
    return removeTab(docTabKey(docId))
  }

  function removeKbDocTabs(kbId: string) {
    if (!kbId) return
    const nextTabs = tabs.value.filter(tab => !(tab.kind === 'doc' && tab.kbId === kbId))
    if (nextTabs.length === tabs.value.length) return
    tabs.value = nextTabs
    if (activeKey.value && !nextTabs.some(tab => tab.key === activeKey.value)) {
      activeKey.value = nextTabs[0]?.key ?? ''
    }
    persist()
  }

  function removeDrawingTab(drawingId: string): KnowledgeUnifiedTab | null {
    const neighbor = removeTab(drawingTabKey(drawingId))
    // Keep legacy drawingWorkspace storage in sync so cold preloads don't revive closed drawings.
    if (canPersist.value) {
      try {
        const ws = drawingWorkspace(session.account?.accountId, session.userId)
        const current = ws.read()
        if (current.ids.includes(drawingId) || current.active === drawingId) {
          const remaining = current.ids.filter(id => id !== drawingId)
          ws.write(remaining, current.active === drawingId ? '' : current.active)
        }
      } catch { /* ignore */ }
    }
    return neighbor
  }

  function reconcileDocs(resolveDoc: (docId: string) => { kbId: string; title: string; pageType?: 'document' | 'spreadsheet' | 'drawing' } | null) {
    let changed = false
    const nextTabs: KnowledgeUnifiedTab[] = []
    for (const tab of tabs.value) {
      if (tab.kind !== 'doc') {
        nextTabs.push(tab)
        continue
      }
      const resolved = resolveDoc(tab.entityId)
      if (!resolved) {
        changed = true
        continue
      }
      const nextTitle = resolved.title.trim() || '未命名文档'
      const nextSubType = resolved.pageType ?? 'document'
      if (tab.kbId !== resolved.kbId || tab.title !== nextTitle || tab.subType !== nextSubType) {
        nextTabs.push({ ...tab, kbId: resolved.kbId, title: nextTitle, subType: nextSubType })
        changed = true
      } else {
        nextTabs.push(tab)
      }
    }
    if (!changed) return
    tabs.value = nextTabs
    if (activeKey.value && !nextTabs.some(tab => tab.key === activeKey.value)) {
      activeKey.value = ''
    }
    persist()
  }

  function reconcileDrawings(files: readonly DrawingFileSummary[]) {
    reconciledDrawingsOwner.value = ownerKey.value
    const byId = new Map(files.map(file => [file.id, file]))
    let changed = false
    const nextTabs: KnowledgeUnifiedTab[] = []
    for (const tab of tabs.value) {
      if (tab.kind !== 'drawing') {
        nextTabs.push(tab)
        continue
      }
      const match = byId.get(tab.entityId)
      if (!match) {
        changed = true
        continue
      }
      const nextTitle = match.title?.trim() || '未命名草图'
      const nextSubType: 'drawio' | 'excalidraw' = match.engine === 'drawio'
        ? 'drawio'
        : match.engine === 'excalidraw'
          ? 'excalidraw'
          : tab.subType === 'drawio'
            ? 'drawio'
            : 'excalidraw'
      if (tab.title !== nextTitle || tab.subType !== nextSubType) {
        nextTabs.push({ ...tab, title: nextTitle, subType: nextSubType })
        changed = true
      } else {
        nextTabs.push(tab)
      }
    }
    if (!changed) return
    tabs.value = nextTabs
    if (activeKey.value && !nextTabs.some(tab => tab.key === activeKey.value)) {
      activeKey.value = ''
    }
    persist()
  }

  function replaceDocId(oldId: string, newId: string) {
    if (!oldId || !newId || oldId === newId) return
    const oldKey = docTabKey(oldId), newKey = docTabKey(newId)
    if (!tabs.value.some(tab => tab.key === oldKey)) return
    const next: KnowledgeUnifiedTab[] = []
    const seen = new Set<string>()
    for (const tab of tabs.value) {
      const mapped = tab.key === oldKey ? { ...tab, key: newKey, entityId: newId } : tab
      if (!seen.has(mapped.key)) {
        seen.add(mapped.key)
        next.push(mapped)
      }
    }
    tabs.value = next
    if (activeKey.value === oldKey) activeKey.value = newKey
    persist()
  }

  function replaceKbId(oldId: string, newId: string) {
    if (!oldId || !newId || oldId === newId) return
    let changed = false
    for (const tab of tabs.value) {
      if (tab.kind === 'doc' && tab.kbId === oldId) {
        tab.kbId = newId
        changed = true
      }
    }
    if (changed) persist()
  }

  function replaceDrawingId(oldId: string, newId: string) {
    if (!oldId || !newId || oldId === newId) return
    const oldKey = drawingTabKey(oldId), newKey = drawingTabKey(newId)
    if (!tabs.value.some(tab => tab.key === oldKey)) return
    const next: KnowledgeUnifiedTab[] = []
    const seen = new Set<string>()
    for (const tab of tabs.value) {
      const mapped = tab.key === oldKey ? { ...tab, key: newKey, entityId: newId } : tab
      if (!seen.has(mapped.key)) {
        seen.add(mapped.key)
        next.push(mapped)
      }
    }
    tabs.value = next
    if (activeKey.value === oldKey) activeKey.value = newKey
    persist()
  }

  return {
    ownerKey,
    tabs,
    activeKey,
    drawingIds,
    suppressAutoNotes,
    closingDocTabId,
    migratingDocFrom,
    reconciledDrawingsOwner,
    drawingBridge,
    notesBridge,
    registerDrawingBridge,
    registerNotesBridge,
    setActiveKey,
    openDocTab,
    openNotesTab,
    openDrawingTab,
    updateDocMeta,
    syncDocKb,
    updateDrawingMeta,
    neighborAfterClose,
    removeTab,
    removeDocTab,
    removeKbDocTabs,
    removeDrawingTab,
    reconcileDocs,
    reconcileDrawings,
    replaceDocId,
    replaceKbId,
    replaceDrawingId,
  }
})
