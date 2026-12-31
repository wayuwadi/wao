<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import DOMPurify from 'dompurify'
import { marked } from 'marked'
import { useDataStore } from '@/stores/data'
import { useSessionStore } from '@/stores/session'
import { useWeReadStore } from '@/stores/weread'
import { useConfirmAction } from '@/composables/confirmAction'
import { useOverlayDismiss } from '@/composables/overlayDismiss'
import { toast } from '@/composables/toast'
import WaoButton from '@/components/ui/WaoButton.vue'
import WaoEmptyState from '@/components/ui/WaoEmptyState.vue'
import WaoPopover from '@/components/ui/WaoPopover.vue'
import ConfirmActionDialog from '@/components/ui/ConfirmActionDialog.vue'
import VoiceRecapSandboxFrame from '@/components/voice/VoiceRecapSandboxFrame.vue'
import VoiceRecordingCard from '@/components/voice/VoiceRecordingCard.vue'
import VoiceRecordingDialogs from '@/components/voice/VoiceRecordingDialogs.vue'
import { vScrollIndicator } from '@/utils/scrollbar'
import {
  archiveVoiceRecording,
  createVoiceRecordingFolder,
  deleteVoiceRecording,
  deleteVoiceRecordingFolder,
  fetchVoiceRecordingDetail,
  fetchVoiceRecordingFolders,
  fetchVoiceRecordings,
  normalizeVoiceImportResult,
  normalizeVoiceSyncStatus,
  patchVoiceRecording,
  updateVoiceRecordingFolder,
  type NormalizedWaoVoiceSyncStatus,
  type VoiceRecordingDetail,
  type VoiceRecordingFolder,
  type VoiceRecordingSummary,
  type WaoVoiceSyncImportProgress,
} from '@/api/voiceRecordings'
import {
  analysisToMarkdown,
  formatDurationMs,
  formatRecordedTime,
  htmlToCleanMarkdown,
  parseVoiceAnalysisJson,
  splitHighlightSegments,
} from '@/utils/voiceRecordingContent'

/** 总结（原版交互总结）/ 可编辑（Markdown 正文）/ 原文（转写文本）。 */
type DetailTab = 'raw' | 'edit' | 'asr'

const FOCUS_LATEST_EVENT = 'wao-voice-recordings-focus-latest'

const route = useRoute()
const router = useRouter()
const dataStore = useDataStore()
const sessionStore = useSessionStore()
const weread = useWeReadStore()
watch(() => sessionStore.readOwner, () => {
  void weread.loadBinding()
}, { immediate: true })
const { confirmation, confirmAction, dismissConfirmation } = useConfirmAction()

// -------- List & Folders State --------
const folders = ref<VoiceRecordingFolder[]>([])
const totalCount = ref(0)
const recordings = ref<VoiceRecordingSummary[]>([])
const loadingList = ref(false)
const listError = ref('')

const searchQuery = ref('')
const collapsedFolders = reactive<Record<string, boolean>>({})

const folderPopoverOpen = ref(false)
const newFolderName = ref('')
const savingFolder = ref(false)
const renamingFolderId = ref('')
const renamingFolderName = ref('')

// Drag & Drop state (ZERO @mousedown.prevent for Mac WKWebView dragstart compatibility!)
const draggingRecId = ref<string | null>(null)
const dropTargetKey = ref<string | null>(null)

// -------- Detail Workspace State --------
const activeId = ref('')
const detail = ref<VoiceRecordingDetail | null>(null)
const loadingDetail = ref(false)
const detailError = ref('')
const activeTab = ref<DetailTab>('raw')
const detailFullscreen = ref(false)
const detailSectionRef = ref<HTMLElement | null>(null)

const editableTitle = ref('')
const editableMdDraft = ref('')
const editableMdDirty = ref(false)
const editablePreviewMode = ref(false)
const savingEditable = ref(false)
const savingTitle = ref(false)

// 防覆盖提示按「录音:版本」各自关闭一次
const dismissedNoticeKeys = reactive<Record<string, boolean>>({})

// Popover anchors & state
const syncBtnRef = ref<HTMLElement | null>(null)
const folderBtnRef = ref<HTMLElement | null>(null)
const moreBtnRef = ref<HTMLElement | null>(null)
const syncOpen = ref(false)
const moreMode = ref<'' | 'menu' | 'rename'>('')

// Transcript search state
const transcriptQuery = ref('')
const activeMatchIdx = ref(0)
const transcriptContentRef = ref<HTMLElement | null>(null)
const transcriptHasOverflowBottom = ref(false)

function updateTranscriptBottomFade() {
  const el = transcriptContentRef.value
  if (!el) {
    transcriptHasOverflowBottom.value = false
    return
  }
  transcriptHasOverflowBottom.value = el.scrollHeight - el.scrollTop - el.clientHeight > 6
}

// Archive dialog state
const archiveOpen = ref(false)
const submittingArchive = ref(false)
const archiveError = ref('')

// Mac waoVoiceSync bridge state
const hasMacBridge = ref(false)
const macSyncStatus = ref<NormalizedWaoVoiceSyncStatus | null>(null)
const macSyncBusy = ref(false)
const macImporting = ref(false)
const macImportProgress = ref<WaoVoiceSyncImportProgress | null>(null)
let unsubscribeMacSync: (() => void) | null = null
let unsubscribeMacImportProgress: (() => void) | null = null
let macImportRefreshTimer: ReturnType<typeof setTimeout> | null = null
let searchDebounceTimer: ReturnType<typeof setTimeout> | null = null
let detailRequestSeq = 0

// -------- Computed --------
/** 仅当存在自定义文件夹时才展示分组；否则直接平铺列表。 */
const hasCustomFolders = computed(() => folders.value.length > 0)

const uncategorizedRecordings = computed(() =>
  recordings.value.filter((item) => !item.folderId),
)

const recordingsByFolder = computed(() => {
  const map = new Map<string, VoiceRecordingSummary[]>()
  for (const item of recordings.value) {
    if (!item.folderId) continue
    const arr = map.get(item.folderId)
    if (arr) arr.push(item)
    else map.set(item.folderId, [item])
  }
  return map
})

const showUncategorizedGroup = computed(
  () => uncategorizedRecordings.value.length > 0 || Boolean(draggingRecId.value),
)

const editableKbs = computed(() =>
  dataStore.kbs.filter((kb) => {
    const userId = sessionStore.userId
    return (
      !kb.notes &&
      kb.id !== 'kb-notes' &&
      (kb.ownerId === userId || kb.perm === '成员可编辑' || kb.perm === `双人:${userId}`)
    )
  }),
)

const detailMetaLine = computed(() => {
  if (!detail.value) return ''
  return [formatRecordedTime(detail.value.recordedAt), formatDurationMs(detail.value.durationMs)]
    .filter(Boolean)
    .join(' · ')
})

const showProtectionNotice = computed(() => {
  const rec = detail.value
  if (!rec || !rec.userEdited || rec.externalVersion <= 1) return false
  return !dismissedNoticeKeys[`${rec.id}:${rec.externalVersion}`]
})

const renderedMarkdownHtml = computed(() => {
  const raw = marked.parse(editableMdDraft.value || '', { async: false }) as string
  return DOMPurify.sanitize(raw)
})

const transcriptParagraphs = computed(() => {
  const raw = (detail.value?.transcriptText ?? '').trim()
  if (!raw) return []
  return raw
    .split(/\n{2,}|\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
})

const highlightedParagraphs = computed(() => {
  let cursor = 0
  return transcriptParagraphs.value.map((p) => {
    const res = splitHighlightSegments(p, transcriptQuery.value, cursor)
    cursor = res.nextIndex
    return res.segments
  })
})

const transcriptMatchCount = computed(() =>
  highlightedParagraphs.value.reduce(
    (sum, segs) => sum + segs.filter((seg) => seg.match).length,
    0,
  ),
)

watch(transcriptQuery, () => {
  activeMatchIdx.value = 0
})

watch([activeTab, detailFullscreen, () => detail.value?.id, () => detail.value?.transcriptText], () => {
  void nextTick(() => updateTranscriptBottomFade())
})

function enterDetailFullscreen() {
  if (!detail.value) return
  detailFullscreen.value = true
}

function exitDetailFullscreen() {
  if (!detailFullscreen.value) return
  detailFullscreen.value = false
  void nextTick(() => {
    detailSectionRef.value
      ?.querySelector<HTMLButtonElement>('[data-testid="voice-fullscreen-toggle"]')
      ?.focus({ preventScroll: true })
  })
}

function toggleDetailFullscreen() {
  if (detailFullscreen.value) exitDetailFullscreen()
  else enterDetailFullscreen()
}

useOverlayDismiss(() => detailFullscreen.value, exitDetailFullscreen)

watch(detail, (val) => {
  if (!val) detailFullscreen.value = false
})

// -------- Data Loading --------
async function loadListAndFolders(keepSelection = true, autoSelect = true) {
  loadingList.value = true
  listError.value = ''
  try {
    const [folderRes, recRes] = await Promise.all([
      fetchVoiceRecordingFolders(),
      fetchVoiceRecordings({ keyword: searchQuery.value.trim() || undefined }),
    ])
    folders.value = folderRes.folders
    totalCount.value = folderRes.totalCount
    recordings.value = recRes
    if (!autoSelect) {
      if (!recRes.length) {
        activeId.value = ''
        detail.value = null
      }
      return
    }

    const routeId = typeof route.query.id === 'string' ? route.query.id.trim() : ''
    if (routeId && recRes.some((r) => r.id === routeId) && activeId.value !== routeId) {
      await selectRecording(routeId)
      return
    }
    if (keepSelection && activeId.value && recRes.some((r) => r.id === activeId.value)) {
      return
    }
    if (recRes.length > 0 && (!activeId.value || !recRes.some((r) => r.id === activeId.value))) {
      await selectRecording(recRes[0]!.id)
    } else if (recRes.length === 0) {
      activeId.value = ''
      detail.value = null
    }
  } catch (err) {
    listError.value = err instanceof Error ? err.message : '加载录音纪要失败，请重试'
  } finally {
    loadingList.value = false
  }
}

async function selectRecording(id: string, preserveTab = false) {
  if (!id) return
  activeId.value = id
  if (!preserveTab) {
    // 默认进入「总结」：满屏阅读、秒开
    activeTab.value = 'raw'
  }
  loadingDetail.value = true
  detailError.value = ''
  const seq = ++detailRequestSeq
  try {
    const loaded = await fetchVoiceRecordingDetail(id)
    if (seq !== detailRequestSeq) return
    applyLoadedDetail(loaded)
  } catch (err) {
    if (seq !== detailRequestSeq) return
    detailError.value = err instanceof Error ? err.message : '读取录音详情失败'
  } finally {
    if (seq === detailRequestSeq) loadingDetail.value = false
  }
}

function applyLoadedDetail(loaded: VoiceRecordingDetail) {
  const sameRecording = detail.value?.id === loaded.id
  const keepDraft = sameRecording && editableMdDirty.value
  detail.value = loaded
  editableTitle.value = loaded.title
  // 正在编辑的草稿不被后台同步刷新覆盖
  if (!keepDraft) syncEditableDraftFromDetail(loaded)
}

function syncEditableDraftFromDetail(loaded: VoiceRecordingDetail) {
  if (loaded.editableMarkdown && loaded.editableMarkdown.trim()) {
    editableMdDraft.value = loaded.editableMarkdown
  } else {
    // 首次由总结预填，但不标记为已手改，避免未主动保存就锁定
    const fromHtml = htmlToCleanMarkdown(loaded.rawHtml)
    const parsed = parseVoiceAnalysisJson(loaded.waoAnalysisJson)
    if (fromHtml) {
      editableMdDraft.value = `# ${loaded.title}\n\n${fromHtml}`
    } else if (parsed) {
      editableMdDraft.value = analysisToMarkdown(loaded.title, parsed)
    } else {
      editableMdDraft.value = `# ${loaded.title}\n\n${loaded.transcriptText || ''}`
    }
  }
  editableMdDirty.value = false
}

function syncSummaryFromDetail(loaded: VoiceRecordingDetail) {
  const idx = recordings.value.findIndex((item) => item.id === loaded.id)
  if (idx < 0) return
  const prev = recordings.value[idx]!
  recordings.value[idx] = {
    ...prev,
    title: loaded.title,
    folderId: loaded.folderId,
    externalVersion: loaded.externalVersion,
    userEdited: loaded.userEdited,
    hasRawHtml: Boolean(loaded.rawHtml),
    hasAnalysis: Boolean(loaded.waoAnalysisJson),
    waoTemplateId: loaded.waoTemplateId,
    archivedDocId: loaded.archivedDocId,
  }
}

/** 全局快捷键直达：刷新列表并聚焦最新一条，落在「总结」满屏视图。 */
async function focusLatestRecording() {
  searchQuery.value = ''
  await loadListAndFolders(false, false)
  const latest = recordings.value.reduce<VoiceRecordingSummary | null>(
    (best, item) => (!best || item.recordedAt > best.recordedAt ? item : best),
    null,
  )
  if (latest) await selectRecording(latest.id)
}

// Search debounce
watch(searchQuery, () => {
  if (searchDebounceTimer) clearTimeout(searchDebounceTimer)
  searchDebounceTimer = setTimeout(() => {
    void loadListAndFolders(true)
  }, 260)
})

watch(
  () => route.query.id,
  (val) => {
    if (typeof val === 'string' && val.trim() && val.trim() !== activeId.value) {
      void selectRecording(val.trim())
    }
  },
)

// -------- Folder CRUD & Lossless Delete --------
async function handleCreateFolder() {
  const name = newFolderName.value.trim()
  if (!name || savingFolder.value) return
  savingFolder.value = true
  try {
    await createVoiceRecordingFolder(name)
    newFolderName.value = ''
    folderPopoverOpen.value = false
    await loadListAndFolders(true)
    toast(`已新建文件夹「${name}」`, 'ri-folder-add-line')
  } catch (err) {
    toast(err instanceof Error ? err.message : '新建文件夹失败', 'ri-error-warning-line')
  } finally {
    savingFolder.value = false
  }
}

function startRenameFolder(folder: VoiceRecordingFolder) {
  renamingFolderId.value = folder.id
  renamingFolderName.value = folder.name
}

async function commitRenameFolder(folder: VoiceRecordingFolder) {
  if (renamingFolderId.value !== folder.id) return
  const nextName = renamingFolderName.value.trim()
  renamingFolderId.value = ''
  if (!nextName || nextName === folder.name) return
  try {
    await updateVoiceRecordingFolder(folder.id, { name: nextName })
    await loadListAndFolders(true)
    toast(`已重命名为「${nextName}」`, 'ri-edit-line')
  } catch (err) {
    toast(err instanceof Error ? err.message : '重命名失败', 'ri-error-warning-line')
  }
}

async function moveFolderOrder(index: number, delta: -1 | 1) {
  const targetIdx = index + delta
  if (targetIdx < 0 || targetIdx >= folders.value.length) return
  const cur = folders.value[index]!
  const swap = folders.value[targetIdx]!
  try {
    await Promise.all([
      updateVoiceRecordingFolder(cur.id, { sortOrder: targetIdx }),
      updateVoiceRecordingFolder(swap.id, { sortOrder: index }),
    ])
    await loadListAndFolders(true)
  } catch (err) {
    toast(err instanceof Error ? err.message : '调整排序失败', 'ri-error-warning-line')
  }
}

function confirmDeleteFolder(folder: VoiceRecordingFolder) {
  confirmAction({
    title: `删除文件夹「${folder.name}」`,
    description: '文件夹里的录音纪要会自动回到未分类，不会被删除。',
    confirmLabel: '删除文件夹',
    danger: true,
    run: async () => {
      await deleteVoiceRecordingFolder(folder.id)
      if (detail.value?.folderId === folder.id) {
        detail.value = { ...detail.value, folderId: null }
      }
      await loadListAndFolders(true)
      toast(`已删除文件夹「${folder.name}」，其中的录音已回到未分类`, 'ri-folder-reduce-line')
    },
  })
}

// -------- Move Recording (Drag & Drop or Select) --------
async function moveRecordingToFolder(recordingId: string, targetFolderId: string | null) {
  const existing = recordings.value.find((r) => r.id === recordingId)
  if (existing && (existing.folderId ?? null) === targetFolderId) return
  try {
    const updated = await patchVoiceRecording(recordingId, {
      folderId: targetFolderId ?? '',
      clearFolder: targetFolderId === null,
    })
    if (detail.value?.id === recordingId) {
      detail.value = updated
    }
    await loadListAndFolders(true)
    const targetName = targetFolderId
      ? folders.value.find((f) => f.id === targetFolderId)?.name ?? '目标文件夹'
      : '未分类'
    toast(`已移入「${targetName}」`, 'ri-folder-transfer-line')
  } catch (err) {
    toast(err instanceof Error ? err.message : '移动文件夹失败', 'ri-error-warning-line')
  }
}

function onCardDragStart(recordingId: string, event: DragEvent) {
  draggingRecId.value = recordingId
  if (event.dataTransfer) {
    event.dataTransfer.effectAllowed = 'move'
    event.dataTransfer.setData('text/plain', recordingId)
  }
}

function onCardDragEnd() {
  draggingRecId.value = null
  dropTargetKey.value = null
}

function onZoneDragOver(zoneKey: string, event: DragEvent) {
  if (!draggingRecId.value) return
  event.preventDefault()
  dropTargetKey.value = zoneKey
}

function onZoneDragLeave(zoneKey: string) {
  if (dropTargetKey.value === zoneKey) {
    dropTargetKey.value = null
  }
}

function onZoneDrop(targetFolderId: string | null, event: DragEvent) {
  event.preventDefault()
  const recId = draggingRecId.value || event.dataTransfer?.getData('text/plain') || ''
  draggingRecId.value = null
  dropTargetKey.value = null
  if (recId) {
    void moveRecordingToFolder(recId, targetFolderId)
  }
}

// -------- Detail Edits & Actions --------
function openRename() {
  if (!detail.value) return
  editableTitle.value = detail.value.title
  moreMode.value = 'rename'
}

async function saveTitleIfChanged() {
  if (!detail.value || savingTitle.value) return
  const next = editableTitle.value.trim()
  if (!next) {
    editableTitle.value = detail.value.title
    return
  }
  if (next === detail.value.title) {
    moreMode.value = ''
    return
  }
  savingTitle.value = true
  try {
    const updated = await patchVoiceRecording(detail.value.id, { title: next })
    detail.value = updated
    editableTitle.value = updated.title
    syncSummaryFromDetail(updated)
    moreMode.value = ''
    toast('标题已保存', 'ri-check-line')
  } catch (err) {
    editableTitle.value = detail.value.title
    toast(err instanceof Error ? err.message : '保存标题失败', 'ri-error-warning-line')
  } finally {
    savingTitle.value = false
  }
}

async function saveEditableMarkdown() {
  if (!detail.value || savingEditable.value) return
  savingEditable.value = true
  try {
    const updated = await patchVoiceRecording(detail.value.id, {
      editableMarkdown: editableMdDraft.value,
    })
    detail.value = updated
    editableMdDirty.value = false
    syncSummaryFromDetail(updated)
    toast('正文已保存，后续录音更新不会覆盖你的修改', 'ri-shield-check-line')
  } catch (err) {
    // 保存失败时保留草稿，方便重试
    toast(err instanceof Error ? err.message : '保存正文失败，草稿已保留，请重试', 'ri-error-warning-line')
  } finally {
    savingEditable.value = false
  }
}

function confirmDeleteCurrentRecording() {
  if (!detail.value) return
  const target = detail.value
  moreMode.value = ''
  confirmAction({
    title: `删除录音纪要「${target.title}」`,
    description: '删除后无法恢复（已归档到知识库的文档不受影响）。',
    confirmLabel: '确认删除',
    danger: true,
    run: async () => {
      await deleteVoiceRecording(target.id)
      detail.value = null
      activeId.value = ''
      await loadListAndFolders(false)
      toast('已删除录音纪要', 'ri-delete-bin-line')
    },
  })
}

async function sendRecordingToWeRead() {
  if (!detail.value) return
  await weread.sendToWeRead('voice_recording', detail.value.id)
}

async function handleSubmitArchive(payload: {
  kbId: string
  folderId: string
  mode: 'editable'
  title: string
}) {
  if (!detail.value) return
  submittingArchive.value = true
  archiveError.value = ''
  try {
    const res = await archiveVoiceRecording(detail.value.id, payload)
    detail.value = res.recording
    syncSummaryFromDetail(res.recording)
    archiveOpen.value = false
    void dataStore.refreshKnowledge?.().catch?.(() => {})
    toast('已归档到知识库', 'ri-book-2-line')
  } catch (err) {
    archiveError.value = err instanceof Error ? err.message : '归档失败，请确认目标知识库写入权限'
  } finally {
    submittingArchive.value = false
  }
}

function openArchivedDoc() {
  const docId = detail.value?.archivedDocId
  moreMode.value = ''
  if (!docId) return
  const doc = dataStore.docById(docId)
  if (doc?.kbId) {
    void router.push({ path: '/knowledge', query: { kb: doc.kbId, doc: docId } })
  } else {
    void router.push({ path: '/knowledge', query: { doc: docId } })
  }
}

// -------- Transcript Copy & Jump --------
async function copyTranscript() {
  moreMode.value = ''
  if (!detail.value?.transcriptText) {
    toast('这条纪要暂无原文', 'ri-error-warning-line')
    return
  }
  try {
    await navigator.clipboard.writeText(detail.value.transcriptText)
    toast('已复制全部原文', 'ri-file-copy-line')
  } catch {
    toast('复制失败，请手动选中复制', 'ri-error-warning-line')
  }
}

function jumpTranscriptMatch(delta: -1 | 1) {
  const total = transcriptMatchCount.value
  if (total <= 0) return
  activeMatchIdx.value = (activeMatchIdx.value + delta + total) % total
  const el = document.querySelector(`[data-asr-match="${activeMatchIdx.value}"]`)
  if (el instanceof HTMLElement) {
    el.scrollIntoView({ behavior: 'smooth', block: 'center' })
  }
}

// -------- Mac waoVoiceSync Bridge --------
const syncReady = computed(() =>
  Boolean(macSyncStatus.value?.enabled && macSyncStatus.value?.directoryFound),
)

const isMacSyncing = computed(() => {
  const status = macSyncStatus.value
  if (!status?.directoryFound) return false
  return Boolean(
    macImporting.value ||
      status.syncing ||
      (macImportProgress.value && macImportProgress.value.total > 0),
  )
})

const emptyListDescription = computed(() =>
  hasMacBridge.value && macSyncStatus.value?.directoryFound
    ? '按 Fn + A 唤起微信输入法开始录音，定稿后会自动同步到这里。'
    : '在 Mac 版 WAO 中开启微信输入法录音同步后，录音会出现在这里。',
)

const detailEmptyDescription = computed(() => {
  if (detailError.value) return detailError.value
  return '录音定稿后会自动同步到这里，选中一条即可通读总结、整理成稿或查看原文。'
})

const macSyncStatusText = computed(() => {
  const status = macSyncStatus.value
  if (!status?.directoryFound) {
    return '未检测到微信输入法'
  }
  if (macImportProgress.value && macImportProgress.value.total > 0) {
    return `正在同步（${macImportProgress.value.done}/${macImportProgress.value.total}）`
  }
  if (macImporting.value || status.syncing) {
    return '正在同步…'
  }
  if (status.enabled) {
    const syncedCount = Math.max(0, status.totalFinal - status.pendingCount)
    if (syncedCount > 0 && status.pendingCount > 0) {
      return `自动同步中 · 已同步 ${syncedCount}/${status.totalFinal} 条`
    }
    if (syncedCount > 0) {
      return `自动同步中 · 已同步 ${syncedCount} 条`
    }
    if (status.pendingCount > 0) {
      return `自动同步中 · 待同步 ${status.pendingCount} 条`
    }
    return '自动同步中'
  }
  return '自动同步已暂停'
})

const shortcutHintText = computed(() =>
  macSyncStatus.value?.enabled ? '开始录音，定稿自动同步' : '开始录音（同步已暂停）',
)

function scheduleMacImportRefresh() {
  if (macImportRefreshTimer) return
  macImportRefreshTimer = setTimeout(() => {
    macImportRefreshTimer = null
    void loadListAndFolders(true)
  }, 1500)
}

async function initMacBridge() {
  const bridge = window.waoVoiceSync
  hasMacBridge.value = Boolean(bridge)
  if (!bridge) return
  try {
    macSyncStatus.value = normalizeVoiceSyncStatus(await bridge.getStatus())
  } catch {
    macSyncStatus.value = normalizeVoiceSyncStatus({
      enabled: false,
      available: false,
      error: '无法读取本机同步状态',
    })
  }
  try {
    const unsub = await bridge.onSynced((ev) => {
      const isSilent =
        ev.silent === true ||
        ev.mode === 'auto' ||
        ev.mode === 'manual' ||
        macImporting.value
      if (isSilent) {
        scheduleMacImportRefresh()
        if (ev.id && detail.value?.id === ev.id) {
          void selectRecording(ev.id, true)
        }
        return
      }
      void loadListAndFolders(true)
      if (ev.id && detail.value?.id === ev.id) {
        void selectRecording(ev.id, true)
      }
      if (ev.status === 'created') {
        toast(`已自动同步新录音「${ev.title || '未命名'}」`, 'ri-mic-line')
      } else if (ev.status === 'updated' && ev.userEditedProtected) {
        toast(`「${ev.title || '录音'}」收到继续录音的更新，你修改过的正文已保留`, 'ri-shield-check-line')
      }
    })
    if (typeof unsub === 'function') unsubscribeMacSync = unsub
  } catch { /* ignore bridge subscribe failure */ }
  try {
    const unsubProgress = await bridge.onImportProgress?.((progress) => {
      if (!progress || typeof progress.total !== 'number' || progress.total <= 0) return
      if (progress.done >= progress.total && !macImporting.value) {
        macImportProgress.value = null
        if (macImportRefreshTimer) {
          clearTimeout(macImportRefreshTimer)
          macImportRefreshTimer = null
        }
        void bridge
          .getStatus()
          .then((st) => {
            macSyncStatus.value = normalizeVoiceSyncStatus(st)
          })
          .catch(() => {})
        void loadListAndFolders(true)
        return
      }
      macImportProgress.value = { done: progress.done, total: progress.total }
    })
    if (typeof unsubProgress === 'function') unsubscribeMacImportProgress = unsubProgress
  } catch { /* ignore bridge progress subscribe failure */ }
}

async function toggleMacSync() {
  const bridge = window.waoVoiceSync
  if (!bridge || macSyncBusy.value || !macSyncStatus.value?.directoryFound) return
  macSyncBusy.value = true
  try {
    const nextEnabled = !(macSyncStatus.value?.enabled ?? false)
    await bridge.setEnabled(nextEnabled)
    macSyncStatus.value = normalizeVoiceSyncStatus(await bridge.getStatus())
    toast(nextEnabled ? '已恢复自动同步' : '已暂停自动同步', 'ri-mic-line')
  } catch (err) {
    toast(err instanceof Error ? err.message : '切换同步开关失败', 'ri-error-warning-line')
  } finally {
    macSyncBusy.value = false
  }
}

async function triggerMacHistoryImport(limit?: number) {
  const bridge = window.waoVoiceSync
  if (!bridge || macSyncBusy.value) return
  macSyncBusy.value = true
  macImporting.value = true
  macImportProgress.value = null
  try {
    const rawRes = await bridge.importHistory(limit ? { limit } : undefined)
    const res = normalizeVoiceImportResult(rawRes)
    if (macImportRefreshTimer) {
      clearTimeout(macImportRefreshTimer)
      macImportRefreshTimer = null
    }
    macSyncStatus.value = normalizeVoiceSyncStatus(await bridge.getStatus())
    await loadListAndFolders(true)
    const failedSuffix = res.failed > 0 ? `，失败 ${res.failed} 条` : ''
    toast(
      `扫描完成：新增 ${res.created} 条，更新 ${res.updated} 条，已是最新 ${res.skipped} 条${failedSuffix}`,
      'ri-download-cloud-2-line',
    )
  } catch (err) {
    toast(err instanceof Error ? err.message : '扫描失败，请重试', 'ri-error-warning-line')
  } finally {
    if (macImportRefreshTimer) {
      clearTimeout(macImportRefreshTimer)
      macImportRefreshTimer = null
    }
    macImporting.value = false
    macImportProgress.value = null
    macSyncBusy.value = false
  }
}

onMounted(() => {
  void loadListAndFolders(false)
  void initMacBridge()
  window.addEventListener(FOCUS_LATEST_EVENT, focusLatestRecording)
})

onBeforeUnmount(() => {
  detailFullscreen.value = false
  window.removeEventListener(FOCUS_LATEST_EVENT, focusLatestRecording)
  if (searchDebounceTimer) clearTimeout(searchDebounceTimer)
  if (macImportRefreshTimer) {
    clearTimeout(macImportRefreshTimer)
    macImportRefreshTimer = null
  }
  unsubscribeMacSync?.()
  unsubscribeMacSync = null
  unsubscribeMacImportProgress?.()
  unsubscribeMacImportProgress = null
})
</script>

<template>
  <div class="voice-workspace">
    <!-- Left Column: 3 layers → 顶行 / 搜索 / 列表 -->
    <aside class="voice-sidebar" aria-label="录音纪要列表">
      <header class="sidebar-top" data-tauri-drag-region="deep">
        <div class="sidebar-title">
          <strong>录音纪要</strong>
          <span v-if="totalCount > 0" class="sidebar-total" data-testid="voice-total">{{ totalCount }}</span>
        </div>
        <div class="sidebar-top-actions">
          <button
            v-if="hasMacBridge"
            ref="syncBtnRef"
            type="button"
            class="icon-btn"
            data-testid="voice-sync-dot"
            aria-label="同步状态"
            title="同步状态"
            :aria-expanded="syncOpen"
            @click="syncOpen = !syncOpen"
          >
            <span
              class="sync-dot"
              :class="{ active: syncReady, syncing: isMacSyncing }"
              aria-hidden="true"
            />
          </button>
          <button
            ref="folderBtnRef"
            type="button"
            class="icon-btn"
            data-testid="voice-new-folder"
            aria-label="新建文件夹"
            title="新建文件夹"
            :aria-expanded="folderPopoverOpen"
            @click="folderPopoverOpen = !folderPopoverOpen"
          >
            <i class="ri-folder-add-line" aria-hidden="true" />
          </button>
        </div>
      </header>

      <label class="sidebar-search">
        <i class="ri-search-line" aria-hidden="true" />
        <input
          v-model="searchQuery"
          type="search"
          placeholder="搜索标题或原文..."
          aria-label="搜索标题或原文"
          maxlength="120"
        />
      </label>

      <!-- List Body -->
      <div v-scroll-indicator class="sidebar-body">
        <div v-if="listError" class="sidebar-error" role="alert">
          <span>{{ listError }}</span>
          <WaoButton variant="ghost" size="small" @click="loadListAndFolders(true)">重试</WaoButton>
        </div>

        <div v-else-if="loadingList && !recordings.length" class="sidebar-loading">
          正在加载…
        </div>

        <template v-else>
          <!-- 无自定义文件夹：直接平铺 -->
          <div v-if="!hasCustomFolders" class="flat-list" data-testid="voice-flat-list">
            <VoiceRecordingCard
              v-for="item in recordings"
              :key="item.id"
              :item="item"
              :active="item.id === activeId"
              @select="selectRecording(item.id)"
              @dragstart="onCardDragStart(item.id, $event)"
              @dragend="onCardDragEnd"
            />
          </div>

          <!-- 有自定义文件夹：未分类 + 文件夹分组 -->
          <template v-else>
            <section
              v-if="showUncategorizedGroup"
              class="folder-group"
              data-testid="voice-group-uncategorized"
              :class="{ 'drop-over': dropTargetKey === '__uncat__' }"
              @dragover="onZoneDragOver('__uncat__', $event)"
              @dragleave="onZoneDragLeave('__uncat__')"
              @drop="onZoneDrop(null, $event)"
            >
              <div class="folder-head" @click="collapsedFolders['__uncat__'] = !collapsedFolders['__uncat__']">
                <i :class="collapsedFolders['__uncat__'] ? 'ri-arrow-right-s-line' : 'ri-arrow-down-s-line'" aria-hidden="true" />
                <span class="folder-name">未分类</span>
                <span class="folder-cnt">{{ uncategorizedRecordings.length }}</span>
              </div>
              <div v-show="!collapsedFolders['__uncat__']" class="folder-items">
                <VoiceRecordingCard
                  v-for="item in uncategorizedRecordings"
                  :key="item.id"
                  :item="item"
                  :active="item.id === activeId"
                  @select="selectRecording(item.id)"
                  @dragstart="onCardDragStart(item.id, $event)"
                  @dragend="onCardDragEnd"
                />
              </div>
            </section>

            <section
              v-for="(folder, idx) in folders"
              :key="folder.id"
              class="folder-group"
              data-testid="voice-group-folder"
              :class="{ 'drop-over': dropTargetKey === folder.id }"
              @dragover="onZoneDragOver(folder.id, $event)"
              @dragleave="onZoneDragLeave(folder.id)"
              @drop="onZoneDrop(folder.id, $event)"
            >
              <div class="folder-head" @click="collapsedFolders[folder.id] = !collapsedFolders[folder.id]">
                <i :class="collapsedFolders[folder.id] ? 'ri-arrow-right-s-line' : 'ri-arrow-down-s-line'" aria-hidden="true" />
                <input
                  v-if="renamingFolderId === folder.id"
                  v-model="renamingFolderName"
                  class="folder-rename-input"
                  type="text"
                  maxlength="80"
                  aria-label="重命名文件夹"
                  @click.stop
                  @keydown.enter.prevent="commitRenameFolder(folder)"
                  @keydown.esc.prevent="renamingFolderId = ''"
                  @blur="commitRenameFolder(folder)"
                />
                <span v-else class="folder-name" @dblclick.stop="startRenameFolder(folder)">
                  {{ folder.name }}
                </span>
                <span class="folder-cnt">{{ (recordingsByFolder.get(folder.id) ?? []).length }}</span>
                <div class="folder-ops" @click.stop>
                  <button
                    v-if="idx > 0"
                    type="button"
                    class="folder-op-btn"
                    title="上移"
                    aria-label="上移文件夹"
                    @click="moveFolderOrder(idx, -1)"
                  >
                    <i class="ri-arrow-up-s-line" aria-hidden="true" />
                  </button>
                  <button
                    v-if="idx < folders.length - 1"
                    type="button"
                    class="folder-op-btn"
                    title="下移"
                    aria-label="下移文件夹"
                    @click="moveFolderOrder(idx, 1)"
                  >
                    <i class="ri-arrow-down-s-line" aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    class="folder-op-btn"
                    title="重命名文件夹"
                    aria-label="重命名文件夹"
                    @click="startRenameFolder(folder)"
                  >
                    <i class="ri-edit-line" aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    class="folder-op-btn danger"
                    title="删除文件夹（录音回到未分类）"
                    aria-label="删除文件夹"
                    @click="confirmDeleteFolder(folder)"
                  >
                    <i class="ri-delete-bin-line" aria-hidden="true" />
                  </button>
                </div>
              </div>

              <div v-show="!collapsedFolders[folder.id]" class="folder-items">
                <VoiceRecordingCard
                  v-for="item in recordingsByFolder.get(folder.id) ?? []"
                  :key="item.id"
                  :item="item"
                  :active="item.id === activeId"
                  @select="selectRecording(item.id)"
                  @dragstart="onCardDragStart(item.id, $event)"
                  @dragend="onCardDragEnd"
                />
              </div>
            </section>
          </template>

          <WaoEmptyState
            v-if="!recordings.length && !hasCustomFolders"
            icon="ri-mic-line"
            :title="searchQuery.trim() ? '没有找到相关录音' : '还没有录音纪要'"
            :description="searchQuery.trim() ? '换个关键词试试。' : emptyListDescription"
          />
        </template>
      </div>

      <!-- 同步状态弹层（平时零文字占位） -->
      <WaoPopover
        v-if="syncOpen && syncBtnRef"
        :anchor="syncBtnRef"
        align-start
        width="min(280px, calc(100vw - 16px))"
        aria-label="同步状态"
        data-testid="voice-sync-popover"
        @close="syncOpen = false"
      >
        <div class="sync-pop">
          <div class="sync-pop-status">
            <span class="sync-dot" :class="{ active: syncReady, syncing: isMacSyncing }" aria-hidden="true" />
            <span class="sync-pop-text">{{ macSyncStatusText }}</span>
          </div>
          <div v-if="macSyncStatus?.error" class="sync-pop-error" role="status">{{ macSyncStatus.error }}</div>
          <div class="sync-pop-actions">
            <WaoButton
              variant="secondary"
              size="small"
              data-testid="voice-sync-toggle"
              :disabled="macSyncBusy || !macSyncStatus?.directoryFound"
              @click="toggleMacSync"
            >
              {{ macSyncStatus?.enabled ? '暂停同步' : '恢复同步' }}
            </WaoButton>
            <WaoButton
              variant="secondary"
              size="small"
              data-testid="voice-sync-rescan"
              :disabled="macSyncBusy || !macSyncStatus?.directoryFound"
              @click="triggerMacHistoryImport()"
            >
              重新扫描本机
            </WaoButton>
          </div>
          <div v-if="macSyncStatus?.directoryFound" class="sync-pop-hint" data-testid="voice-sync-hint">
            <span class="keys">按 <kbd>Fn</kbd> + <kbd>A</kbd></span>
            <span>{{ shortcutHintText }}</span>
          </div>
        </div>
      </WaoPopover>

      <!-- 新建文件夹弹层 -->
      <WaoPopover
        v-if="folderPopoverOpen && folderBtnRef"
        :anchor="folderBtnRef"
        align-start
        width="min(260px, calc(100vw - 16px))"
        aria-label="新建文件夹"
        data-testid="voice-folder-popover"
        @close="folderPopoverOpen = false"
      >
        <form class="folder-pop" @submit.prevent="handleCreateFolder">
          <input
            v-model="newFolderName"
            type="text"
            placeholder="文件夹名称"
            maxlength="80"
            aria-label="新文件夹名称"
            :disabled="savingFolder"
            autofocus
          />
          <WaoButton type="submit" variant="primary" size="small" :loading="savingFolder" :disabled="!newFolderName.trim()">
            创建
          </WaoButton>
        </form>
      </WaoPopover>
    </aside>

    <!-- Right Column: 单行顶栏 + 满屏阅读区 -->
    <Teleport to="body" :disabled="!detailFullscreen">
    <section
      ref="detailSectionRef"
      class="voice-detail"
      :class="{ 'is-fullscreen': detailFullscreen }"
      :role="detailFullscreen ? 'dialog' : undefined"
      :aria-modal="detailFullscreen ? 'true' : undefined"
      :aria-label="detailFullscreen ? '录音纪要全屏阅读区' : '录音纪要阅读区'"
    >
      <WaoEmptyState
        v-if="!detail && !loadingDetail"
        icon="ri-mic-line"
        :title="detailError ? '加载失败' : '选择一条录音纪要'"
        :description="detailEmptyDescription"
      >
        <template v-if="detailError && activeId" #actions>
          <WaoButton variant="secondary" @click="selectRecording(activeId)">重试读取</WaoButton>
        </template>
      </WaoEmptyState>

      <div v-else-if="loadingDetail && !detail" class="detail-loading">
        正在读取…
      </div>

      <template v-else-if="detail">
        <header class="detail-bar" data-testid="voice-detail-bar" data-tauri-drag-region="deep">
          <div class="detail-bar-left">
            <div class="view-tabs" role="tablist" aria-label="视图切换">
              <button
                type="button"
                role="tab"
                class="v-tab"
                :class="{ active: activeTab === 'raw' }"
                :aria-selected="activeTab === 'raw'"
                @click="activeTab = 'raw'"
              >总结</button>
              <button
                type="button"
                role="tab"
                class="v-tab"
                :class="{ active: activeTab === 'edit' }"
                :aria-selected="activeTab === 'edit'"
                @click="activeTab = 'edit'"
              >可编辑</button>
              <button
                type="button"
                role="tab"
                class="v-tab"
                :class="{ active: activeTab === 'asr' }"
                :aria-selected="activeTab === 'asr'"
                @click="activeTab = 'asr'"
              >原文</button>
            </div>
            <span
              v-if="detailFullscreen"
              class="detail-fullscreen-title"
              data-testid="voice-fullscreen-title"
              :title="detail.title"
            >{{ detail.title }}</span>
          </div>

          <div class="detail-bar-right">
            <span class="detail-meta" data-testid="voice-detail-meta">{{ detailMetaLine }}</span>
            <span
              v-if="detailMetaLine"
              class="detail-meta-divider"
              data-testid="voice-meta-divider"
              aria-hidden="true"
            />
            <select
              v-if="hasCustomFolders"
              class="folder-move-select"
              :value="detail.folderId ?? ''"
              aria-label="移动到文件夹"
              @change="moveRecordingToFolder(detail.id, ($event.target as HTMLSelectElement).value || null)"
            >
              <option value="">未分类</option>
              <option v-for="f in folders" :key="f.id" :value="f.id">{{ f.name }}</option>
            </select>
            <WaoButton
              v-if="weread.bound"
              variant="ghost"
              size="small"
              :loading="weread.importingKey === `voice_recording:${detail.id}`"
              :disabled="Boolean(weread.importingKey)"
              data-testid="voice-send-weread"
              @click="sendRecordingToWeRead"
            >
              <i class="ri-book-open-line" aria-hidden="true" />送到微信读书
            </WaoButton>
            <WaoButton
              variant="ghost"
              size="small"
              class="archive-btn"
              data-testid="voice-archive"
              @click="archiveOpen = true"
            >
              {{ detail.archivedDocId ? '再次归档' : '归档' }}
            </WaoButton>
            <WaoButton
              variant="ghost"
              size="small"
              class="fullscreen-btn"
              :class="{ active: detailFullscreen }"
              data-testid="voice-fullscreen-toggle"
              :aria-label="detailFullscreen ? '退出全屏' : '全屏展开'"
              :title="detailFullscreen ? '退出全屏 (Esc)' : '全屏展开'"
              :aria-pressed="detailFullscreen"
              @click="toggleDetailFullscreen"
            >
              <i :class="detailFullscreen ? 'ri-fullscreen-exit-line' : 'ri-fullscreen-line'" aria-hidden="true" />
              <span>{{ detailFullscreen ? '退出全屏' : '全屏展开' }}</span>
            </WaoButton>
            <button
              ref="moreBtnRef"
              type="button"
              class="icon-btn"
              data-testid="voice-more"
              aria-label="更多"
              title="更多"
              aria-haspopup="menu"
              :aria-expanded="moreMode !== ''"
              @click="moreMode = moreMode ? '' : 'menu'"
            >
              <i class="ri-more-fill" aria-hidden="true" />
            </button>
          </div>
        </header>

        <WaoPopover
          v-if="moreMode && moreBtnRef"
          :anchor="moreBtnRef"
          :width="moreMode === 'rename' ? 'min(300px, calc(100vw - 16px))' : '180px'"
          aria-label="更多操作"
          data-testid="voice-more-popover"
          @close="moreMode = ''"
        >
          <div v-if="moreMode === 'menu'" class="more-menu" role="menu">
            <button type="button" role="menuitem" class="more-item" @click="openRename">
              <i class="ri-edit-line" aria-hidden="true" />重命名标题
            </button>
            <button type="button" role="menuitem" class="more-item" @click="copyTranscript">
              <i class="ri-file-copy-line" aria-hidden="true" />复制原文
            </button>
            <button v-if="detail.archivedDocId" type="button" role="menuitem" class="more-item" @click="openArchivedDoc">
              <i class="ri-links-line" aria-hidden="true" />查看已归档文档
            </button>
            <button type="button" role="menuitem" class="more-item danger" @click="confirmDeleteCurrentRecording">
              <i class="ri-delete-bin-line" aria-hidden="true" />删除纪要
            </button>
          </div>
          <form v-else class="folder-pop" @submit.prevent="saveTitleIfChanged">
            <input
              v-model="editableTitle"
              type="text"
              maxlength="255"
              aria-label="录音纪要标题"
              :disabled="savingTitle"
              autofocus
            />
            <WaoButton type="submit" variant="primary" size="small" :loading="savingTitle" :disabled="!editableTitle.trim()">
              保存
            </WaoButton>
          </form>
        </WaoPopover>

        <!-- 阅读区：总结、可编辑、原文均铺满整个右栏 -->
        <div
          v-scroll-indicator
          class="detail-body"
          :class="{ 'is-bleed': activeTab === 'raw', 'is-fill': activeTab !== 'raw' }"
          data-testid="voice-detail-body"
        >
          <VoiceRecapSandboxFrame
            v-if="activeTab === 'raw'"
            :raw-html="detail.rawHtml"
            :title="detail.title"
            @switch-tab="activeTab = $event"
          />

          <!-- 可编辑 -->
          <div v-else-if="activeTab === 'edit'" class="editor-wrap">
            <div v-if="showProtectionNotice" class="protection-banner" role="status">
              <span class="protection-banner-text">
                <i class="ri-shield-check-line" aria-hidden="true" />
                收到继续录音的更新：原文和总结已同步，<strong>你修改过的正文已保留，没有被覆盖</strong>。
              </span>
              <WaoButton
                variant="secondary"
                size="small"
                @click="dismissedNoticeKeys[`${detail.id}:${detail.externalVersion}`] = true"
              >
                知道了
              </WaoButton>
            </div>

            <div class="editor-shell">
              <div class="editor-bar">
                <div class="editor-status">
                  <span v-if="detail.userEdited" class="protection-chip">
                    <i class="ri-shield-keyhole-line" aria-hidden="true" />你的修改不会被后续更新覆盖
                  </span>
                  <span v-else class="editor-hint">已根据总结预填，保存后你的修改将受到保护</span>
                </div>
                <div class="editor-bar-actions">
                  <WaoButton variant="ghost" size="small" @click="editablePreviewMode = !editablePreviewMode">
                    {{ editablePreviewMode ? '返回编辑' : '预览排版' }}
                  </WaoButton>
                  <WaoButton
                    variant="primary"
                    size="small"
                    :loading="savingEditable"
                    @click="saveEditableMarkdown"
                  >
                    {{ editableMdDirty ? '保存正文*' : '保存正文' }}
                  </WaoButton>
                </div>
              </div>

              <div v-if="editablePreviewMode" class="markdown-preview" v-html="renderedMarkdownHtml" />
              <textarea
                v-else
                v-model="editableMdDraft"
                class="markdown-textarea"
                aria-label="可编辑正文"
                placeholder="在这里自由删改、批注并整理成稿…"
                @input="editableMdDirty = true"
              />
            </div>
          </div>

          <!-- 原文 -->
          <div v-else class="transcript-shell">
            <div class="transcript-toolbar">
              <label class="transcript-search">
                <i class="ri-search-line" aria-hidden="true" />
                <input
                  v-model="transcriptQuery"
                  type="search"
                  placeholder="在原文中搜索关键词…"
                  aria-label="在原文中搜索关键词"
                />
              </label>
              <div v-if="transcriptQuery.trim()" class="match-nav">
                <span class="match-count">
                  {{ transcriptMatchCount ? `${activeMatchIdx + 1} / ${transcriptMatchCount}` : '无结果' }}
                </span>
                <WaoButton
                  variant="ghost"
                  size="small"
                  :disabled="!transcriptMatchCount"
                  aria-label="上一处"
                  @click="jumpTranscriptMatch(-1)"
                >
                  <i class="ri-arrow-up-s-line" aria-hidden="true" />
                </WaoButton>
                <WaoButton
                  variant="ghost"
                  size="small"
                  :disabled="!transcriptMatchCount"
                  aria-label="下一处"
                  @click="jumpTranscriptMatch(1)"
                >
                  <i class="ri-arrow-down-s-line" aria-hidden="true" />
                </WaoButton>
              </div>
              <WaoButton variant="secondary" size="small" data-testid="voice-copy-all" @click="copyTranscript">
                <i class="ri-file-copy-line" aria-hidden="true" />复制全文
              </WaoButton>
            </div>

            <div class="transcript-body">
              <div
                ref="transcriptContentRef"
                v-scroll-indicator
                class="transcript-content"
                @scroll="updateTranscriptBottomFade"
              >
                <p v-if="!highlightedParagraphs.length" class="transcript-empty">这条纪要暂无原文。</p>
                <p v-for="(segs, pIdx) in highlightedParagraphs" :key="pIdx" class="transcript-p">
                  <template v-for="(seg, sIdx) in segs" :key="sIdx">
                    <mark
                      v-if="seg.match"
                      class="asr-mark"
                      :class="{ current: seg.matchIndex === activeMatchIdx }"
                      :data-asr-match="seg.matchIndex"
                    >{{ seg.text }}</mark>
                    <template v-else>{{ seg.text }}</template>
                  </template>
                </p>
              </div>
              <div v-if="transcriptHasOverflowBottom" class="transcript-bottom-fade" aria-hidden="true" />
            </div>
          </div>
        </div>
      </template>
    </section>
    </Teleport>

    <VoiceRecordingDialogs
      :archive-open="archiveOpen"
      :editable-kbs="editableKbs"
      :default-archive-title="detail?.title ?? ''"
      :submitting-archive="submittingArchive"
      :archive-error="archiveError"
      @close-archive="archiveOpen = false"
      @submit-archive="handleSubmitArchive"
    />
    <ConfirmActionDialog v-if="confirmation" :action="confirmation" @close="dismissConfirmation" />
  </div>
</template>

<style scoped>
.voice-workspace {
  display: flex;
  height: 100%;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
  background: var(--wao-bg-sub);
  color: var(--wao-text);
}

/* -------- Left Column -------- */
.voice-sidebar {
  flex: 0 0 288px;
  width: 288px;
  min-width: 240px;
  max-width: 340px;
  display: flex;
  flex-direction: column;
  background: var(--wao-bg-card);
  border-right: 1px solid var(--wao-line);
  min-height: 0;
}

.sidebar-top {
  flex: 0 0 48px;
  height: 48px;
  padding: 0 8px 0 14px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}

.sidebar-title {
  display: inline-flex;
  align-items: baseline;
  gap: 6px;
  min-width: 0;
  font-size: var(--wao-font-section);
  font-weight: var(--wao-weight-heading);
}

.sidebar-total {
  font-size: var(--wao-font-caption);
  font-weight: var(--wao-weight-body);
  color: var(--wao-text-weak);
  font-variant-numeric: tabular-nums;
}

.sidebar-top-actions {
  display: inline-flex;
  align-items: center;
  gap: 2px;
}

.icon-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 30px;
  height: 30px;
  padding: 0;
  border: 0;
  border-radius: var(--wao-radius-control);
  background: transparent;
  color: var(--wao-text-3);
  font-size: var(--wao-font-section);
  cursor: pointer;
}

.icon-btn:hover,
.icon-btn[aria-expanded='true'] {
  background: var(--wao-bg-hover);
  color: var(--wao-text);
}

.sync-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--wao-text-weak);
  flex-shrink: 0;
}

.sync-dot.active {
  background: var(--wao-success);
}

.sync-dot.syncing {
  background: var(--wao-primary);
}

.sidebar-search {
  flex: 0 0 32px;
  display: flex;
  align-items: center;
  gap: 6px;
  height: 32px;
  margin: 0 10px 8px;
  padding: 0 10px;
  border-radius: var(--wao-radius-control);
  border: 1px solid var(--wao-line-control);
  background: var(--wao-bg-sub);
  color: var(--wao-text-3);
}

.sidebar-search:focus-within {
  border-color: var(--wao-primary);
  background: var(--wao-bg-card);
}

.sidebar-search input {
  flex: 1;
  min-width: 0;
  border: 0;
  outline: 0;
  background: transparent;
  color: var(--wao-text);
  font-size: var(--wao-font-help);
}

.sidebar-body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 0 6px 10px;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.flat-list,
.folder-items {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.folder-items {
  padding-left: 8px;
}

.sidebar-error,
.sidebar-loading {
  padding: var(--wao-space-2);
  font-size: var(--wao-font-help);
  color: var(--wao-text-3);
  text-align: center;
}

.sidebar-error {
  color: var(--wao-danger-strong);
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: var(--wao-space-1);
}

.folder-group {
  border-radius: var(--wao-radius-control);
  transition: background-color 0.12s ease;
}

.folder-group.drop-over {
  background: var(--wao-primary-soft);
  outline: 1px solid var(--wao-primary);
}

.folder-head {
  position: relative;
  display: flex;
  align-items: center;
  gap: 5px;
  padding: 6px 8px;
  border-radius: var(--wao-radius-control);
  cursor: pointer;
  color: var(--wao-text-2);
  font-size: var(--wao-font-help);
  font-weight: var(--wao-weight-heading);
  user-select: none;
}

.folder-head:hover {
  background: var(--wao-bg-hover);
}

.folder-name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.folder-rename-input {
  flex: 1;
  min-width: 0;
  padding: 2px 6px;
  border-radius: var(--wao-radius-checkbox);
  border: 1px solid var(--wao-primary);
  background: var(--wao-bg-card);
  color: var(--wao-text);
  font-size: var(--wao-font-help);
}

.folder-cnt {
  font-size: var(--wao-font-caption);
  color: var(--wao-text-3);
  font-weight: var(--wao-weight-body);
  font-variant-numeric: tabular-nums;
}

.folder-ops {
  display: inline-flex;
  align-items: center;
  gap: 2px;
}

@media (hover: hover) and (pointer: fine) {
  .folder-ops {
    position: absolute;
    right: 6px;
    padding-left: 6px;
    border-radius: var(--wao-radius-control);
    background: var(--wao-bg-hover);
    opacity: 0;
    pointer-events: none;
    transition: opacity 0.12s ease;
  }

  .folder-head:hover .folder-ops,
  .folder-head:focus-within .folder-ops {
    opacity: 1;
    pointer-events: auto;
  }

  .folder-head:hover .folder-cnt,
  .folder-head:focus-within .folder-cnt {
    opacity: 0;
  }
}

.folder-op-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  padding: 0;
  border: 0;
  border-radius: var(--wao-radius-checkbox);
  background: transparent;
  color: var(--wao-text-3);
  cursor: pointer;
}

.folder-op-btn:hover {
  background: var(--wao-bg-hover-2);
  color: var(--wao-text);
}

.folder-op-btn.danger:hover {
  background: var(--wao-danger-bg);
  color: var(--wao-danger-strong);
}

/* 弹层内部 */
.sync-pop {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 4px;
}

.sync-pop-status {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: var(--wao-font-help);
  color: var(--wao-text);
}

.sync-pop-error {
  font-size: var(--wao-font-caption);
  color: var(--wao-danger-strong);
}

.sync-pop-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.sync-pop-hint {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  padding-top: 8px;
  border-top: 1px solid var(--wao-divider);
  font-size: var(--wao-font-caption);
  color: var(--wao-text-3);
  line-height: 1.5;
}

.sync-pop-hint .keys {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  color: var(--wao-text-2);
}

.sync-pop-hint kbd {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 18px;
  padding: 0 4px;
  border: 1px solid var(--wao-line-strong);
  border-radius: var(--wao-radius-checkbox);
  background: var(--wao-bg-card);
  color: var(--wao-text);
  font-family: inherit;
  font-size: var(--wao-font-caption);
  font-weight: var(--wao-weight-heading);
}

.folder-pop {
  display: flex;
  gap: 6px;
  padding: 2px;
}

.folder-pop input {
  flex: 1;
  min-width: 0;
  height: 30px;
  padding: 0 8px;
  border-radius: var(--wao-radius-control);
  border: 1px solid var(--wao-line-control);
  background: var(--wao-bg-card);
  color: var(--wao-text);
  font-size: var(--wao-font-help);
  outline: none;
}

.folder-pop input:focus {
  border-color: var(--wao-primary);
}

.more-menu {
  display: flex;
  flex-direction: column;
  gap: 1px;
}

.more-item {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  padding: 7px 10px;
  border: 0;
  border-radius: var(--wao-radius-control);
  background: transparent;
  color: var(--wao-text-2);
  font-size: var(--wao-font-help);
  text-align: left;
  cursor: pointer;
}

.more-item:hover {
  background: var(--wao-bg-hover);
  color: var(--wao-text);
}

.more-item.danger:hover {
  background: var(--wao-danger-bg);
  color: var(--wao-danger-strong);
}

/* -------- Right Detail Workspace -------- */
.voice-detail {
  flex: 1;
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  background: var(--wao-bg-card);
}

.voice-detail.is-fullscreen {
  position: fixed;
  inset: 0;
  z-index: var(--wao-z-panel);
  width: 100vw;
  height: 100vh;
  max-width: none;
  max-height: none;
  color: var(--wao-text);
  font-family: var(--wao-font);
  font-size: var(--wao-font-body);
}

.detail-loading {
  padding: var(--wao-space-4);
  text-align: center;
  color: var(--wao-text-3);
  font-size: var(--wao-font-body);
}

.detail-bar {
  flex: 0 0 48px;
  height: 48px;
  padding: 0 14px 0 16px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--wao-space-1);
  background: var(--wao-bg-card);
  border-bottom: 1px solid var(--wao-line);
}

.detail-bar-left {
  display: flex;
  align-items: center;
  gap: 12px;
  min-width: 0;
}

.detail-fullscreen-title {
  max-width: 320px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: var(--wao-font-body);
  font-weight: var(--wao-weight-heading);
  color: var(--wao-text);
}

.view-tabs {
  display: inline-flex;
  gap: 2px;
  padding: 3px;
  border-radius: var(--wao-radius-control);
  background: var(--wao-segment-track);
}

.v-tab {
  padding: 4px 14px;
  border: 0;
  border-radius: var(--wao-radius-control-inner);
  background: transparent;
  color: var(--wao-text-2);
  font-size: var(--wao-font-help);
  font-weight: var(--wao-weight-heading);
  cursor: pointer;
  white-space: nowrap;
}

.v-tab:hover {
  color: var(--wao-text);
}

.v-tab.active {
  background: var(--wao-segment-active);
  color: var(--wao-primary-text);
  box-shadow: var(--wao-shadow-card-hover);
}

.detail-bar-right {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.detail-meta {
  font-size: var(--wao-font-caption);
  color: var(--wao-text-3);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.detail-meta-divider {
  flex: 0 0 auto;
  width: 1px;
  height: 14px;
  background: var(--wao-border-subtle, var(--wao-line));
}

.folder-move-select {
  height: 28px;
  max-width: 120px;
  padding: 0 8px;
  border-radius: var(--wao-radius-control);
  border: 1px solid var(--wao-line-control);
  background: var(--wao-bg-sub);
  color: var(--wao-text-2);
  font-size: var(--wao-font-caption);
  cursor: pointer;
}

.archive-btn {
  color: var(--wao-text-2);
}

.fullscreen-btn {
  color: var(--wao-text-2);
  white-space: nowrap;
}

.fullscreen-btn.active {
  background: var(--wao-primary-soft);
  color: var(--wao-primary-text);
}

.detail-body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 18px 22px 28px;
  background: var(--wao-bg-sub);
}

.detail-body.is-bleed {
  padding: 0;
  background: var(--wao-bg-card);
}

.detail-body.is-fill {
  display: flex;
  flex-direction: column;
  overflow: hidden;
  padding: 12px 16px 16px;
}

.voice-detail.is-fullscreen .detail-body.is-fill {
  padding: 14px 20px 18px;
}

.editor-wrap {
  width: 100%;
  flex: 1;
  min-height: 0;
  height: 100%;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.protection-banner {
  flex: 0 0 auto;
  padding: 8px 12px;
  border-radius: var(--wao-radius-control);
  background: var(--wao-warning-bg);
  border: 1px solid var(--wao-warning-line);
  color: var(--wao-warning-strong);
  font-size: var(--wao-font-help);
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--wao-space-1);
}

.protection-banner-text {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

/* Editable Document */
.editor-shell {
  flex: 1;
  min-height: 0;
  height: 100%;
  background: var(--wao-bg-card);
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-card);
  overflow: hidden;
  display: flex;
  flex-direction: column;
}

.editor-bar {
  flex: 0 0 auto;
  padding: 8px 12px;
  border-bottom: 1px solid var(--wao-line);
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--wao-space-1);
}

.editor-status {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.protection-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 2px 8px;
  border-radius: var(--wao-radius-pill);
  background: var(--wao-bg-sub);
  border: 1px solid var(--wao-line);
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
  font-weight: var(--wao-weight-body);
}

.protection-chip i {
  color: var(--wao-success-strong);
}

.editor-hint {
  font-size: var(--wao-font-caption);
  color: var(--wao-text-3);
}

.editor-bar-actions {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.markdown-textarea {
  flex: 1;
  min-height: 0;
  height: 100%;
  width: 100%;
  box-sizing: border-box;
  padding: 18px 22px;
  border: 0;
  outline: none;
  resize: none;
  overflow-y: auto;
  background: var(--wao-bg-card);
  color: var(--wao-text);
  font-family: inherit;
  font-size: var(--wao-font-doc);
  line-height: var(--wao-line-doc);
}

.markdown-preview {
  flex: 1;
  min-height: 0;
  height: 100%;
  overflow-y: auto;
  padding: 18px 24px;
  color: var(--wao-text);
  font-size: var(--wao-font-doc);
  line-height: var(--wao-line-doc);
}

.markdown-preview :deep(h1),
.markdown-preview :deep(h2),
.markdown-preview :deep(h3) {
  color: var(--wao-text);
  line-height: var(--wao-line-heading);
}

.markdown-preview :deep(blockquote) {
  margin: 12px 0;
  padding: 8px 14px;
  border-left: 3px solid var(--wao-primary);
  background: var(--wao-bg-sub);
  color: var(--wao-text-2);
}

/* Transcript */
.transcript-shell {
  width: 100%;
  flex: 1;
  min-height: 0;
  height: 100%;
  box-sizing: border-box;
  background: var(--wao-bg-card);
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-card);
  overflow: hidden;
  display: flex;
  flex-direction: column;
}

.transcript-toolbar {
  flex: 0 0 auto;
  padding: 12px 18px;
  border-bottom: 1px solid var(--wao-line);
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--wao-space-1);
}

.transcript-search {
  flex: 1 1 220px;
  display: flex;
  align-items: center;
  gap: 6px;
  min-height: 32px;
  padding: 0 10px;
  border-radius: var(--wao-radius-control);
  border: 1px solid var(--wao-line-control);
  background: var(--wao-bg-sub);
  color: var(--wao-text-3);
}

.transcript-search:focus-within {
  border-color: var(--wao-primary);
  background: var(--wao-bg-card);
}

.transcript-search input {
  flex: 1;
  min-width: 0;
  border: 0;
  outline: 0;
  background: transparent;
  color: var(--wao-text);
  font-size: var(--wao-font-body);
}

.match-nav {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.match-count {
  font-size: var(--wao-font-caption);
  color: var(--wao-text-3);
  font-variant-numeric: tabular-nums;
}

.transcript-body {
  position: relative;
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
}

.transcript-content {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 16px 22px 20px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.transcript-bottom-fade {
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  height: 20px;
  background: var(--wao-hub-scroll-fade);
  pointer-events: none;
}

.transcript-p {
  margin: 0;
  font-size: var(--wao-font-doc);
  line-height: var(--wao-line-doc);
  color: var(--wao-text);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.transcript-empty {
  margin: 0;
  color: var(--wao-text-3);
  font-size: var(--wao-font-help);
}

.asr-mark {
  background: var(--wao-warning-bg);
  color: var(--wao-warning-strong);
  padding: 0 2px;
  border-radius: var(--wao-radius-checkbox);
}

.asr-mark.current {
  background: var(--wao-primary);
  color: var(--wao-on-primary);
}

@container kb-workspace (max-width: 760px) {
  .voice-workspace {
    flex-direction: column;
  }

  .voice-sidebar {
    flex: 0 0 auto;
    width: 100%;
    max-width: none;
    max-height: 40%;
    border-right: 0;
    border-bottom: 1px solid var(--wao-line);
  }

  .detail-body:not(.is-bleed) {
    padding: 12px;
  }

  .detail-meta,
  .detail-meta-divider {
    display: none;
  }
}

@media (hover: none), (pointer: coarse) {
  .folder-ops {
    opacity: 1;
  }
}
</style>
