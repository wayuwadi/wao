<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import DOMPurify from 'dompurify'
import { marked } from 'marked'
import { useDataStore } from '@/stores/data'
import { useSessionStore } from '@/stores/session'
import { useConfirmAction } from '@/composables/confirmAction'
import { toast } from '@/composables/toast'
import WaoButton from '@/components/ui/WaoButton.vue'
import WaoEmptyState from '@/components/ui/WaoEmptyState.vue'
import ConfirmActionDialog from '@/components/ui/ConfirmActionDialog.vue'
import VoiceRecapSandboxFrame from '@/components/voice/VoiceRecapSandboxFrame.vue'
import VoiceAnalysisCards from '@/components/voice/VoiceAnalysisCards.vue'
import VoiceRecordingDialogs from '@/components/voice/VoiceRecordingDialogs.vue'
import { vScrollIndicator } from '@/utils/scrollbar'
import {
  analyzeVoiceRecording,
  archiveVoiceRecording,
  convertVoiceActionToTodo,
  createVoiceRecording,
  createVoiceRecordingFolder,
  deleteVoiceRecording,
  deleteVoiceRecordingFolder,
  fetchVoiceAnalysisTemplates,
  fetchVoiceRecordingDetail,
  fetchVoiceRecordingFolders,
  fetchVoiceRecordings,
  normalizeVoiceImportResult,
  normalizeVoiceSyncStatus,
  patchVoiceRecording,
  saveVoiceAnalysisTemplates,
  updateVoiceRecordingFolder,
  type CreateVoiceRecordingPayload,
  type NormalizedWaoVoiceSyncStatus,
  type VoiceRecordingDetail,
  type VoiceRecordingFolder,
  type VoiceRecordingSummary,
  type WaoVoiceSyncImportProgress,
} from '@/api/voiceRecordings'
import {
  analysisToMarkdown,
  BUILTIN_VOICE_TEMPLATES,
  formatDurationMs,
  formatRecordedTime,
  htmlToCleanMarkdown,
  parseVoiceAnalysisJson,
  splitHighlightSegments,
  type VoiceAnalysisActionItem,
  type VoiceAnalysisTemplate,
} from '@/utils/voiceRecordingContent'

type DetailTab = 'raw' | 'wao' | 'edit' | 'asr'

const route = useRoute()
const router = useRouter()
const dataStore = useDataStore()
const sessionStore = useSessionStore()
const { confirmation, confirmAction, dismissConfirmation } = useConfirmAction()

// -------- List & Folders State --------
const folders = ref<VoiceRecordingFolder[]>([])
const totalCount = ref(0)
const uncategorizedCount = ref(0)
const recordings = ref<VoiceRecordingSummary[]>([])
const loadingList = ref(false)
const listError = ref('')

const filterMode = ref<'all' | 'uncategorized'>('all')
const searchQuery = ref('')
const collapsedFolders = reactive<Record<string, boolean>>({})

const creatingFolder = ref(false)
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

const editableTitle = ref('')
const editableMdDraft = ref('')
const editableMdDirty = ref(false)
const editablePreviewMode = ref(false)
const savingEditable = ref(false)
const savingTitle = ref(false)

// Protection notice dismissal per recording:version
const dismissedNoticeKeys = reactive<Record<string, boolean>>({})

// Analysis & Templates state
const DEFAULT_VOICE_TEMPLATE_ID = BUILTIN_VOICE_TEMPLATES[0]?.id ?? 'review'
const customTemplates = ref<VoiceAnalysisTemplate[]>([])
const selectedTemplateId = ref(DEFAULT_VOICE_TEMPLATE_ID)
const analyzing = ref(false)
const analyzeError = ref('')
const savingInline = ref(false)
const convertingActionId = ref('')

function templateStorageKey(): string {
  return `wao:voice-analysis-template:${sessionStore.userId || 'default'}`
}

function readSavedTemplateId(): string | null {
  try {
    const saved = localStorage.getItem(templateStorageKey())?.trim()
    return saved || null
  } catch {
    return null
  }
}

function persistSelectedTemplateId(id: string) {
  try {
    localStorage.setItem(templateStorageKey(), id)
  } catch {
    /* ignore storage failures */
  }
}

function isKnownTemplateId(id: string | null | undefined): id is string {
  if (!id) return false
  return (
    BUILTIN_VOICE_TEMPLATES.some((t) => t.id === id) ||
    customTemplates.value.some((t) => t.id === id)
  )
}

function restoreSavedTemplate() {
  const saved = readSavedTemplateId()
  if (isKnownTemplateId(saved)) {
    selectedTemplateId.value = saved
  } else if (!isKnownTemplateId(selectedTemplateId.value)) {
    selectedTemplateId.value = DEFAULT_VOICE_TEMPLATE_ID
  }
}

function handleSelectTemplate(nextId: string) {
  selectedTemplateId.value = nextId
  persistSelectedTemplateId(nextId)
}

// Transcript search state
const transcriptQuery = ref('')
const activeMatchIdx = ref(0)

// Dialogs state
const importOpen = ref(false)
const archiveOpen = ref(false)
const templatesOpen = ref(false)
const submittingImport = ref(false)
const submittingArchive = ref(false)
const submittingTemplates = ref(false)
const importError = ref('')
const archiveError = ref('')
const templatesError = ref('')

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

const editableKbs = computed(() =>
  dataStore.kbs.filter(
    (kb) =>
      !kb.notes &&
      kb.id !== 'kb-notes' &&
      (kb.ownerId === sessionStore.userId ||
        kb.perm === '成员可编辑' ||
        kb.perm === `双人:${sessionStore.userId}`),
  ),
)

const detailFolderName = computed(() => {
  const fid = detail.value?.folderId
  if (!fid) return '未分类'
  return folders.value.find((f) => f.id === fid)?.name ?? '未分类'
})

const detailMetaLine = computed(() => {
  if (!detail.value) return ''
  const parts = [
    formatRecordedTime(detail.value.recordedAt),
    formatDurationMs(detail.value.durationMs),
    `文件夹：${detailFolderName.value}`,
    `v${detail.value.externalVersion}`,
  ].filter(Boolean)
  if (detail.value.archivedDocId) {
    parts.push('已归档到知识库')
  }
  return parts.join(' · ')
})

const showProtectionNotice = computed(() => {
  const rec = detail.value
  if (!rec || !rec.userEdited || rec.externalVersion <= 1) return false
  const key = `${rec.id}:${rec.externalVersion}`
  return !dismissedNoticeKeys[key]
})

const parsedAnalysis = computed(() => parseVoiceAnalysisJson(detail.value?.waoAnalysisJson))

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

// -------- Data Loading --------
async function loadListAndFolders(keepSelection = true) {
  loadingList.value = true
  listError.value = ''
  try {
    const [folderRes, recRes] = await Promise.all([
      fetchVoiceRecordingFolders(),
      fetchVoiceRecordings({
        folderId: filterMode.value === 'uncategorized' ? 'uncategorized' : undefined,
        keyword: searchQuery.value.trim() || undefined,
      }),
    ])
    folders.value = folderRes.folders
    totalCount.value = folderRes.totalCount
    uncategorizedCount.value = folderRes.uncategorizedCount
    recordings.value = recRes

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
    // 默认进入「原版总结」：秒开、省 Token
    activeTab.value = 'raw'
  }
  loadingDetail.value = true
  detailError.value = ''
  analyzeError.value = ''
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
  detail.value = loaded
  editableTitle.value = loaded.title
  if (loaded.waoTemplateId && isKnownTemplateId(loaded.waoTemplateId)) {
    selectedTemplateId.value = loaded.waoTemplateId
  } else {
    restoreSavedTemplate()
  }
  syncEditableDraftFromDetail(loaded)
}

function syncEditableDraftFromDetail(loaded: VoiceRecordingDetail) {
  if (loaded.editableMarkdown && loaded.editableMarkdown.trim()) {
    editableMdDraft.value = loaded.editableMarkdown
  } else {
    // 首次预填充但不置 user_edited=true，避免未主动保存就误锁保护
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

// Search debounce
watch(searchQuery, () => {
  if (searchDebounceTimer) clearTimeout(searchDebounceTimer)
  searchDebounceTimer = setTimeout(() => {
    void loadListAndFolders(true)
  }, 260)
})

watch(filterMode, () => {
  void loadListAndFolders(true)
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
    creatingFolder.value = false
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
    description: '删除文件夹采用无损保护：该文件夹下的所有录音纪要都会自动退回「未分类」，不会删除或丢失任何录音内容。',
    confirmLabel: '确认删除文件夹',
    danger: true,
    run: async () => {
      await deleteVoiceRecordingFolder(folder.id)
      if (detail.value?.folderId === folder.id) {
        detail.value = { ...detail.value, folderId: null }
      }
      await loadListAndFolders(true)
      toast(`已删除文件夹「${folder.name}」，其下录音已无损退回「未分类」`, 'ri-folder-reduce-line')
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
async function saveTitleIfChanged() {
  if (!detail.value || savingTitle.value) return
  const next = editableTitle.value.trim()
  if (!next) {
    editableTitle.value = detail.value.title
    return
  }
  if (next === detail.value.title) return
  savingTitle.value = true
  try {
    const updated = await patchVoiceRecording(detail.value.id, { title: next })
    detail.value = updated
    editableTitle.value = updated.title
    syncSummaryFromDetail(updated)
    toast('标题已保存，已开启防覆盖保护', 'ri-check-line')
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
    toast('可编辑文档已保存，已开启手改防覆盖保护', 'ri-shield-check-line')
  } catch (err) {
    toast(err instanceof Error ? err.message : '保存可编辑文档失败', 'ri-error-warning-line')
  } finally {
    savingEditable.value = false
  }
}

function fillEditableFromAnalysis() {
  if (!detail.value || !parsedAnalysis.value) return
  editableMdDraft.value = analysisToMarkdown(detail.value.title, parsedAnalysis.value)
  editableMdDirty.value = true
  toast('已按 WAO 定制分析填充草稿，点击「保存正文」生效', 'ri-sparkling-2-line')
}

async function handleRunAnalyze() {
  if (!detail.value || analyzing.value) return
  analyzing.value = true
  analyzeError.value = ''
  const tpl = [...BUILTIN_VOICE_TEMPLATES, ...customTemplates.value].find(
    (t) => t.id === selectedTemplateId.value,
  )
  try {
    const res = await analyzeVoiceRecording(detail.value.id, {
      templateId: selectedTemplateId.value,
      promptText: tpl?.prompt,
      applyResult: true,
    })
    detail.value = res.recording
    syncSummaryFromDetail(res.recording)
    toast('WAO 定制分析已生成', 'ri-sparkling-2-line')
  } catch (err) {
    analyzeError.value = err instanceof Error ? err.message : 'WAO 定制分析失败，请重试'
  } finally {
    analyzing.value = false
  }
}

async function handleSaveInlineAnalysis(nextJson: string) {
  if (!detail.value) return
  savingInline.value = true
  try {
    const updated = await patchVoiceRecording(detail.value.id, { waoAnalysisJson: nextJson })
    detail.value = updated
    syncSummaryFromDetail(updated)
    toast('已原位保存修改，并开启防覆盖保护', 'ri-check-line')
  } catch (err) {
    toast(err instanceof Error ? err.message : '原位保存失败', 'ri-error-warning-line')
  } finally {
    savingInline.value = false
  }
}

async function handleConvertActionTodo(action: VoiceAnalysisActionItem) {
  if (!detail.value || convertingActionId.value) return
  convertingActionId.value = action.id
  try {
    const res = await convertVoiceActionToTodo(detail.value.id, action.id, {
      text: action.text,
    })
    detail.value = res.recording
    syncSummaryFromDetail(res.recording)
    void dataStore.retryDomain?.('tasks')?.catch?.(() => {})
    toast(
      res.alreadyConverted ? '该行动项已关联 WAO 待办' : '已一键创建 WAO 个人待办',
      'ri-checkbox-circle-line',
    )
  } catch (err) {
    toast(err instanceof Error ? err.message : '转为待办失败，请重试', 'ri-error-warning-line')
  } finally {
    convertingActionId.value = ''
  }
}

function openTodoTask(taskId: string) {
  void router.push({ path: '/todo', query: { task: taskId } })
}

function confirmDeleteCurrentRecording() {
  if (!detail.value) return
  const target = detail.value
  confirmAction({
    title: `删除录音纪要「${target.title}」`,
    description: '删除后将永久移除该私密录音纪要（已归档到知识库的文档与已转出的待办不受影响）。',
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

// -------- Dialog Submissions --------
async function handleSubmitImport(payload: CreateVoiceRecordingPayload) {
  submittingImport.value = true
  importError.value = ''
  try {
    const created = await createVoiceRecording(payload)
    importOpen.value = false
    await loadListAndFolders(false)
    await selectRecording(created.id)
    toast('已保存录音纪要', 'ri-check-line')
  } catch (err) {
    importError.value = err instanceof Error ? err.message : '保存失败，请检查内容后重试'
  } finally {
    submittingImport.value = false
  }
}

async function handleSubmitArchive(payload: {
  kbId: string
  folderId: string
  mode: 'editable' | 'analysis'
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
    toast('已归档到知识库并保留来源链接', 'ri-book-2-line')
  } catch (err) {
    archiveError.value = err instanceof Error ? err.message : '归档失败，请确认目标知识库写入权限'
  } finally {
    submittingArchive.value = false
  }
}

async function handleSubmitTemplates(nextTemplates: VoiceAnalysisTemplate[]) {
  submittingTemplates.value = true
  templatesError.value = ''
  try {
    await saveVoiceAnalysisTemplates(nextTemplates)
    customTemplates.value = nextTemplates
    if (!isKnownTemplateId(selectedTemplateId.value)) {
      selectedTemplateId.value = DEFAULT_VOICE_TEMPLATE_ID
      persistSelectedTemplateId(DEFAULT_VOICE_TEMPLATE_ID)
    }
    templatesOpen.value = false
    toast('自定义分析模板已保存', 'ri-check-line')
  } catch (err) {
    templatesError.value = err instanceof Error ? err.message : '保存模板失败'
  } finally {
    submittingTemplates.value = false
  }
}

function openArchivedDoc() {
  const docId = detail.value?.archivedDocId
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
  if (!detail.value?.transcriptText) return
  try {
    await navigator.clipboard.writeText(detail.value.transcriptText)
    toast('已复制完整转写原文', 'ri-file-copy-line')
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
const showMacShortcutHint = computed(() =>
  Boolean(hasMacBridge.value && macSyncStatus.value?.directoryFound),
)

const emptyListDescription = computed(() =>
  showMacShortcutHint.value
    ? '按 Fn + A 唤起微信输入法开始录音，定稿后自动静默同步至此处，或点右上角「导入」手动添加。'
    : '在 Mac 端开启微信输入法自动同步，或点击右上角「导入」粘贴转写原文 / 导入 JSON。',
)

const detailEmptyDescription = computed(() => {
  if (detailError.value) return detailError.value
  if (showMacShortcutHint.value && !recordings.value.length && folders.value.length > 0) {
    return emptyListDescription.value
  }
  return '默认私密仅本人可见，支持原版交互沙箱留底、WAO 5 类定制分析卡片、防覆盖可编辑文档与一键归档知识库。'
})

const isMacSyncing = computed(() => {
  const status = macSyncStatus.value
  if (!status?.directoryFound) return false
  return Boolean(
    macImporting.value ||
      status.syncing ||
      (macImportProgress.value && macImportProgress.value.total > 0),
  )
})

const macSyncStatusText = computed(() => {
  const status = macSyncStatus.value
  if (!status?.directoryFound) {
    return '未检测到微信输入法目录'
  }
  if (macImportProgress.value && macImportProgress.value.total > 0) {
    return `正在自动同步微信输入法 (${macImportProgress.value.done}/${macImportProgress.value.total})`
  }
  if (macImporting.value || status.syncing) {
    return '正在自动同步…'
  }
  if (status.enabled) {
    const syncedCount = Math.max(0, status.totalFinal - status.pendingCount)
    if (syncedCount > 0 && status.pendingCount > 0) {
      return `微信输入法自动同步中 · 已同步 ${syncedCount}/${status.totalFinal} 条`
    }
    if (syncedCount > 0) {
      return `微信输入法自动同步中 · 已同步 ${syncedCount} 条`
    }
    if (status.pendingCount > 0) {
      return `微信输入法自动同步中 · 待同步 ${status.pendingCount} 条`
    }
    return '微信输入法自动同步中'
  }
  return '微信输入法自动同步已暂停'
})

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
        toast(`Mac 已自动同步新录音「${ev.title || '未命名'}」至未分类`, 'ri-mic-line')
      } else if (ev.status === 'updated' && ev.userEditedProtected) {
        toast(`「${ev.title || '录音'}」收到继续录音更新，手改正文已受保护`, 'ri-shield-check-line')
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
    toast(nextEnabled ? '已开启 Mac 微信输入法自动同步' : '已暂停 Mac 自动同步', 'ri-mic-line')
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
      `导入完成：新增 ${res.created} 条，更新 ${res.updated} 条，跳过已同步 ${res.skipped} 条${failedSuffix}`,
      'ri-download-cloud-2-line',
    )
  } catch (err) {
    toast(err instanceof Error ? err.message : '批量导入失败，请重试', 'ri-error-warning-line')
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
  restoreSavedTemplate()
  void loadListAndFolders(false)
  void fetchVoiceAnalysisTemplates().then((list) => {
    customTemplates.value = list
    restoreSavedTemplate()
  })
  void initMacBridge()
})

onBeforeUnmount(() => {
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
    <!-- Left Column: Folders + Recording List -->
    <aside class="voice-sidebar" aria-label="录音纪要列表与文件夹分类">
      <header class="sidebar-head">
        <div class="sidebar-title-row">
          <strong class="sidebar-title">录音纪要</strong>
          <span class="privacy-badge">
            <i class="ri-lock-line" aria-hidden="true" />仅本人可见
          </span>
          <WaoButton variant="secondary" size="small" class="import-trigger" @click="importOpen = true">
            <i class="ri-add-line" aria-hidden="true" />导入
          </WaoButton>
        </div>

        <!-- Mac waoVoiceSync Bridge Bar (hidden on pure Web) -->
        <div
          v-if="hasMacBridge"
          class="mac-sync-bar"
          :class="{ 'is-unavailable': !macSyncStatus?.directoryFound }"
          data-testid="mac-voice-sync-bar"
        >
          <div class="mac-sync-top">
            <span
              class="sync-indicator"
              :class="{
                active: macSyncStatus?.enabled && macSyncStatus?.directoryFound,
                syncing: isMacSyncing,
              }"
            />
            <span class="mac-sync-text" :title="macSyncStatusText">
              {{ macSyncStatusText }}
            </span>
            <button
              v-if="macSyncStatus?.directoryFound && macSyncStatus?.enabled && !isMacSyncing"
              type="button"
              class="mac-rescan-btn"
              title="检查新录音"
              aria-label="检查新录音"
              :disabled="macSyncBusy"
              @click="triggerMacHistoryImport()"
            >
              <i class="ri-refresh-line" aria-hidden="true" />
            </button>
            <button
              type="button"
              role="switch"
              class="sync-toggle"
              :aria-checked="Boolean(macSyncStatus?.enabled && macSyncStatus?.directoryFound)"
              :disabled="macSyncBusy || !macSyncStatus?.directoryFound"
              @click="toggleMacSync"
            >
              {{ macSyncStatus?.enabled && macSyncStatus?.directoryFound ? '暂停' : '开启' }}
            </button>
          </div>
          <div
            v-if="showMacShortcutHint"
            class="mac-shortcut-hint"
            data-testid="mac-voice-shortcut-hint"
          >
            <span class="mac-shortcut-keys">按<kbd>Fn</kbd>+<kbd>A</kbd></span>
            <span
              class="mac-shortcut-desc"
              :title="macSyncStatus?.enabled ? '开始录音，定稿自动同步' : '开始录音（同步已暂停）'"
            >
              {{ macSyncStatus?.enabled ? '开始录音，定稿自动同步' : '开始录音（同步已暂停）' }}
            </span>
          </div>
          <div v-if="macSyncStatus?.error" class="mac-sync-error" role="status" :title="macSyncStatus.error">
            {{ macSyncStatus.error }}
          </div>
        </div>

        <!-- Search Box -->
        <label class="sidebar-search">
          <i class="ri-search-line" aria-hidden="true" />
          <input
            v-model="searchQuery"
            type="search"
            placeholder="搜索标题或转写原文…"
            aria-label="搜索录音标题或转写原文"
            maxlength="120"
          />
        </label>

        <!-- Bucket Filter Pills + New Folder -->
        <div class="bucket-strip">
          <button
            type="button"
            class="bucket-pill"
            :class="{ active: filterMode === 'all' }"
            @click="filterMode = 'all'"
          >
            全部 <span>{{ totalCount }}</span>
          </button>
          <button
            type="button"
            class="bucket-pill"
            :class="{ active: filterMode === 'uncategorized', 'drop-over': dropTargetKey === '__uncat_pill__' }"
            @click="filterMode = 'uncategorized'"
            @dragover="onZoneDragOver('__uncat_pill__', $event)"
            @dragleave="onZoneDragLeave('__uncat_pill__')"
            @drop="onZoneDrop(null, $event)"
          >
            未分类 <span>{{ uncategorizedCount }}</span>
          </button>
          <button
            type="button"
            class="new-folder-btn"
            @click="creatingFolder = !creatingFolder"
          >
            + 文件夹
          </button>
        </div>

        <!-- Inline Create Folder Form -->
        <form v-if="creatingFolder" class="new-folder-form" @submit.prevent="handleCreateFolder">
          <input
            v-model="newFolderName"
            type="text"
            placeholder="输入文件夹名，回车创建"
            maxlength="80"
            aria-label="新文件夹名称"
            :disabled="savingFolder"
            autofocus
          />
          <WaoButton type="submit" variant="primary" size="small" :loading="savingFolder" :disabled="!newFolderName.trim()">
            创建
          </WaoButton>
        </form>
      </header>

      <!-- List Body -->
      <div v-scroll-indicator class="sidebar-body">
        <div v-if="listError" class="sidebar-error" role="alert">
          <span>{{ listError }}</span>
          <WaoButton variant="ghost" size="small" @click="loadListAndFolders(true)">重试</WaoButton>
        </div>

        <div v-else-if="loadingList && !recordings.length" class="sidebar-loading">
          正在加载录音纪要…
        </div>

        <template v-else>
          <!-- Uncategorized Section -->
          <section
            v-if="filterMode === 'uncategorized' || uncategorizedRecordings.length > 0"
            class="folder-group"
            :class="{ 'drop-over': dropTargetKey === '__uncat__' }"
            @dragover="onZoneDragOver('__uncat__', $event)"
            @dragleave="onZoneDragLeave('__uncat__')"
            @drop="onZoneDrop(null, $event)"
          >
            <div class="folder-head" @click="collapsedFolders['__uncat__'] = !collapsedFolders['__uncat__']">
              <i :class="collapsedFolders['__uncat__'] ? 'ri-arrow-right-s-line' : 'ri-arrow-down-s-line'" aria-hidden="true" />
              <i class="ri-inbox-2-line" aria-hidden="true" />
              <span class="folder-name">未分类</span>
              <span class="folder-cnt">{{ uncategorizedRecordings.length }}</span>
            </div>
            <div v-show="!collapsedFolders['__uncat__']" class="folder-items">
              <div v-if="!uncategorizedRecordings.length" class="folder-empty">
                全部录音已归类整理完毕
              </div>
              <button
                v-for="item in uncategorizedRecordings"
                :key="item.id"
                type="button"
                class="rec-card"
                :class="{ active: item.id === activeId }"
                draggable="true"
                @click="selectRecording(item.id)"
                @dragstart="onCardDragStart(item.id, $event)"
                @dragend="onCardDragEnd"
              >
                <span class="rec-title">{{ item.title }}</span>
                <span class="rec-meta">
                  <span>{{ formatRecordedTime(item.recordedAt) }}</span>
                  <span>· {{ formatDurationMs(item.durationMs) }}</span>
                  <span v-if="item.externalVersion > 1" class="mini-chip primary">v{{ item.externalVersion }}</span>
                  <span v-if="item.userEdited" class="mini-chip warning">已保护</span>
                  <span v-if="item.archivedDocId" class="mini-chip success">已归档</span>
                </span>
              </button>
            </div>
          </section>

          <!-- Custom Folders Tree -->
          <template v-if="filterMode === 'all'">
            <section
              v-for="(folder, idx) in folders"
              :key="folder.id"
              class="folder-group"
              :class="{ 'drop-over': dropTargetKey === folder.id }"
              @dragover="onZoneDragOver(folder.id, $event)"
              @dragleave="onZoneDragLeave(folder.id)"
              @drop="onZoneDrop(folder.id, $event)"
            >
              <div class="folder-head" @click="collapsedFolders[folder.id] = !collapsedFolders[folder.id]">
                <i :class="collapsedFolders[folder.id] ? 'ri-arrow-right-s-line' : 'ri-arrow-down-s-line'" aria-hidden="true" />
                <i class="ri-folder-3-line" aria-hidden="true" />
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
                    title="无损删除文件夹（录音退回未分类）"
                    aria-label="删除文件夹"
                    @click="confirmDeleteFolder(folder)"
                  >
                    <i class="ri-delete-bin-line" aria-hidden="true" />
                  </button>
                </div>
              </div>

              <div v-show="!collapsedFolders[folder.id]" class="folder-items">
                <div v-if="!(recordingsByFolder.get(folder.id) ?? []).length" class="folder-empty">
                  拖入录音卡片即可归类到此
                </div>
                <button
                  v-for="item in recordingsByFolder.get(folder.id) ?? []"
                  :key="item.id"
                  type="button"
                  class="rec-card"
                  :class="{ active: item.id === activeId }"
                  draggable="true"
                  @click="selectRecording(item.id)"
                  @dragstart="onCardDragStart(item.id, $event)"
                  @dragend="onCardDragEnd"
                >
                  <span class="rec-title">{{ item.title }}</span>
                  <span class="rec-meta">
                    <span>{{ formatRecordedTime(item.recordedAt) }}</span>
                    <span>· {{ formatDurationMs(item.durationMs) }}</span>
                    <span v-if="item.externalVersion > 1" class="mini-chip primary">v{{ item.externalVersion }}</span>
                    <span v-if="item.userEdited" class="mini-chip warning">已保护</span>
                    <span v-if="item.archivedDocId" class="mini-chip success">已归档</span>
                  </span>
                </button>
              </div>
            </section>
          </template>

          <WaoEmptyState
            v-if="!recordings.length && !folders.length"
            icon="ri-mic-line"
            title="还没有录音纪要"
            :description="emptyListDescription"
          >
            <template #actions>
              <WaoButton variant="primary" size="small" @click="importOpen = true">
                + 粘贴 / 导入 JSON
              </WaoButton>
            </template>
          </WaoEmptyState>
        </template>
      </div>

      <footer class="sidebar-foot">
        拖拽卡片进文件夹即可分类 · 删目录自动无损退回未分类
      </footer>
    </aside>

    <!-- Right Column: 4-in-1 Detail Workspace -->
    <section class="voice-detail" aria-label="录音纪要工作区">
      <WaoEmptyState
        v-if="!detail && !loadingDetail"
        icon="ri-mic-line"
        :title="detailError ? '加载失败' : '选择或导入一条录音纪要'"
        :description="detailEmptyDescription"
      >
        <template #actions>
          <WaoButton v-if="detailError && activeId" variant="secondary" @click="selectRecording(activeId)">
            重试读取
          </WaoButton>
          <WaoButton v-else variant="primary" @click="importOpen = true">
            + 粘贴原文 / 导入 JSON
          </WaoButton>
        </template>
      </WaoEmptyState>

      <div v-else-if="loadingDetail && !detail" class="detail-loading">
        正在读取录音纪要…
      </div>

      <template v-else-if="detail">
        <!-- Detail Top Header -->
        <header class="detail-top">
          <div class="detail-title-bar">
            <input
              v-model="editableTitle"
              class="detail-title-input"
              type="text"
              maxlength="255"
              aria-label="录音纪要标题"
              :disabled="savingTitle"
              @keydown.enter.prevent="($event.target as HTMLInputElement).blur()"
              @blur="saveTitleIfChanged"
            />
            <div class="detail-top-actions">
              <select
                class="folder-move-select"
                :value="detail.folderId ?? ''"
                aria-label="移动到文件夹"
                @change="moveRecordingToFolder(detail.id, ($event.target as HTMLSelectElement).value || null)"
              >
                <option value="">文件夹：未分类</option>
                <option v-for="f in folders" :key="f.id" :value="f.id">文件夹：{{ f.name }}</option>
              </select>

              <WaoButton
                v-if="detail.archivedDocId"
                variant="secondary"
                size="small"
                @click="openArchivedDoc"
              >
                <i class="ri-links-line" aria-hidden="true" />查看已归档文档
              </WaoButton>
              <WaoButton variant="primary" size="small" @click="archiveOpen = true">
                <i class="ri-book-2-line" aria-hidden="true" />
                {{ detail.archivedDocId ? '再次归档' : '归档到知识库' }}
              </WaoButton>
              <WaoButton
                variant="ghost"
                size="small"
                aria-label="删除录音纪要"
                @click="confirmDeleteCurrentRecording"
              >
                <i class="ri-delete-bin-line" aria-hidden="true" />
              </WaoButton>
            </div>
          </div>

          <div class="detail-tabs-row">
            <div class="view-tabs" role="tablist" aria-label="录音纪要视图切换">
              <button
                type="button"
                role="tab"
                class="v-tab"
                :class="{ active: activeTab === 'raw' }"
                :aria-selected="activeTab === 'raw'"
                @click="activeTab = 'raw'"
              >
                <i class="ri-file-text-line" aria-hidden="true" />原版总结
              </button>
              <button
                type="button"
                role="tab"
                class="v-tab"
                :class="{ active: activeTab === 'wao' }"
                :aria-selected="activeTab === 'wao'"
                @click="activeTab = 'wao'"
              >
                <i class="ri-sparkling-2-line" aria-hidden="true" />WAO 定制分析
              </button>
              <button
                type="button"
                role="tab"
                class="v-tab"
                :class="{ active: activeTab === 'edit' }"
                :aria-selected="activeTab === 'edit'"
                @click="activeTab = 'edit'"
              >
                <i class="ri-edit-box-line" aria-hidden="true" />可编辑文档
              </button>
              <button
                type="button"
                role="tab"
                class="v-tab"
                :class="{ active: activeTab === 'asr' }"
                :aria-selected="activeTab === 'asr'"
                @click="activeTab = 'asr'"
              >
                <i class="ri-mic-line" aria-hidden="true" />转写原文
              </button>
            </div>

            <span class="detail-meta-inline">{{ detailMetaLine }}</span>
          </div>
        </header>

        <!-- Detail Scroll Body -->
        <div v-scroll-indicator class="detail-body">
          <!-- Version Protection Notice Banner -->
          <div v-if="showProtectionNotice" class="protection-banner" role="status">
            <span class="protection-banner-text">
              <i class="ri-shield-check-line" aria-hidden="true" />
              检测到继续录音更新（v{{ detail.externalVersion }}）：原文与原版总结已同步，<strong>你的手改正文已安全保留未被覆盖</strong>，可按需重跑 WAO 分析。
            </span>
            <WaoButton
              variant="secondary"
              size="small"
              @click="dismissedNoticeKeys[`${detail.id}:${detail.externalVersion}`] = true"
            >
              知道了
            </WaoButton>
          </div>

          <!-- Tab 1: Raw Sandboxed Recap -->
          <VoiceRecapSandboxFrame
            v-if="activeTab === 'raw'"
            :raw-html="detail.rawHtml"
            :version="detail.externalVersion"
            :title="detail.title"
            @switch-tab="activeTab = $event"
          />

          <!-- Tab 2: WAO Modular Analysis Cards -->
          <VoiceAnalysisCards
            v-else-if="activeTab === 'wao'"
            :title="detail.title"
            :meta-line="detailMetaLine"
            :analysis-json="detail.waoAnalysisJson"
            :selected-template-id="selectedTemplateId"
            :custom-templates="customTemplates"
            :analyzing="analyzing"
            :analyze-error="analyzeError"
            :saving-inline="savingInline"
            :converting-action-id="convertingActionId"
            :user-edited="detail.userEdited"
            @update:selected-template-id="handleSelectTemplate($event)"
            @analyze="handleRunAnalyze"
            @open-templates="templatesOpen = true"
            @save-analysis="handleSaveInlineAnalysis"
            @convert-todo="handleConvertActionTodo"
            @open-todo="openTodoTask"
          />

          <!-- Tab 3: Editable Markdown Document -->
          <div v-else-if="activeTab === 'edit'" class="editor-shell">
            <div class="editor-bar">
              <div class="editor-status">
                <span v-if="detail.userEdited" class="protection-chip">
                  <i class="ri-shield-keyhole-line" aria-hidden="true" />已开启手改防覆盖保护
                </span>
                <span v-else class="editor-hint">
                  首次由原版/分析自动预填，点击保存后自动开启防覆盖保护
                </span>
              </div>
              <div class="editor-bar-actions">
                <WaoButton
                  v-if="parsedAnalysis"
                  variant="ghost"
                  size="small"
                  @click="fillEditableFromAnalysis"
                >
                  从定制分析填充
                </WaoButton>
                <WaoButton
                  variant="secondary"
                  size="small"
                  @click="editablePreviewMode = !editablePreviewMode"
                >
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

            <div
              v-if="editablePreviewMode"
              class="markdown-preview"
              v-html="renderedMarkdownHtml"
            />
            <textarea
              v-else
              v-model="editableMdDraft"
              class="markdown-textarea"
              aria-label="可编辑 Markdown 正文"
              placeholder="在这里自由删改、批注与整理最终归档文档…"
              @input="editableMdDirty = true"
            />
          </div>

          <!-- Tab 4: Transcript with Safe Highlight Search -->
          <div v-else class="transcript-shell">
            <div class="transcript-toolbar">
              <label class="transcript-search">
                <i class="ri-search-line" aria-hidden="true" />
                <input
                  v-model="transcriptQuery"
                  type="search"
                  placeholder="在转写原文中检索关键词…"
                  aria-label="在转写原文中检索关键词"
                />
              </label>
              <div v-if="transcriptQuery.trim()" class="match-nav">
                <span class="match-count">
                  {{ transcriptMatchCount ? `${activeMatchIdx + 1} / ${transcriptMatchCount}` : '0 处命中' }}
                </span>
                <WaoButton
                  variant="ghost"
                  size="small"
                  :disabled="!transcriptMatchCount"
                  aria-label="上一处命中"
                  @click="jumpTranscriptMatch(-1)"
                >
                  <i class="ri-arrow-up-s-line" aria-hidden="true" />
                </WaoButton>
                <WaoButton
                  variant="ghost"
                  size="small"
                  :disabled="!transcriptMatchCount"
                  aria-label="下一处命中"
                  @click="jumpTranscriptMatch(1)"
                >
                  <i class="ri-arrow-down-s-line" aria-hidden="true" />
                </WaoButton>
              </div>
              <WaoButton variant="secondary" size="small" @click="copyTranscript">
                <i class="ri-file-copy-line" aria-hidden="true" />复制全文
              </WaoButton>
            </div>

            <div class="transcript-content">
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
          </div>
        </div>
      </template>
    </section>

    <VoiceRecordingDialogs
      :import-open="importOpen"
      :archive-open="archiveOpen"
      :templates-open="templatesOpen"
      :folders="folders"
      :editable-kbs="editableKbs"
      :default-archive-title="detail?.title ?? ''"
      :has-analysis="Boolean(parsedAnalysis)"
      :custom-templates="customTemplates"
      :submitting-import="submittingImport"
      :submitting-archive="submittingArchive"
      :submitting-templates="submittingTemplates"
      :import-error="importError"
      :archive-error="archiveError"
      :templates-error="templatesError"
      @close-import="importOpen = false"
      @close-archive="archiveOpen = false"
      @close-templates="templatesOpen = false"
      @submit-import="handleSubmitImport"
      @submit-archive="handleSubmitArchive"
      @submit-templates="handleSubmitTemplates"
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

.sidebar-head {
  padding: 12px 12px 10px;
  border-bottom: 1px solid var(--wao-line);
  display: flex;
  flex-direction: column;
  gap: var(--wao-space-1);
  flex-shrink: 0;
}

.sidebar-title-row {
  display: flex;
  align-items: center;
  gap: 6px;
}

.sidebar-title {
  font-size: var(--wao-font-section);
  font-weight: var(--wao-weight-heading);
  color: var(--wao-text);
}

.privacy-badge {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding: 2px 7px;
  border-radius: var(--wao-radius-pill);
  background: var(--wao-bg-sub-2);
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
}

.import-trigger {
  margin-left: auto;
}

.mac-sync-bar {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 6px 8px;
  border-radius: var(--wao-radius-control);
  background: var(--wao-primary-tint);
  border: 1px solid var(--wao-primary-line);
}

.mac-sync-bar.is-unavailable {
  background: var(--wao-bg-sub);
  border-color: var(--wao-line);
}

.mac-sync-top {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: var(--wao-font-caption);
  color: var(--wao-text-2);
  min-width: 0;
}

.sync-indicator {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--wao-text-weak);
  flex-shrink: 0;
}

.sync-indicator.active {
  background: var(--wao-success);
}

.sync-indicator.syncing {
  background: var(--wao-primary);
}

.mac-sync-text {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.mac-rescan-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  padding: 0;
  border-radius: var(--wao-radius-checkbox);
  border: 1px solid transparent;
  background: transparent;
  color: var(--wao-text-3);
  cursor: pointer;
  flex-shrink: 0;
}

.mac-rescan-btn:hover:not(:disabled) {
  background: var(--wao-bg-hover);
  color: var(--wao-text);
}

.sync-toggle {
  padding: 2px 8px;
  border-radius: var(--wao-radius-pill);
  border: 1px solid var(--wao-primary-line);
  background: var(--wao-bg-card);
  color: var(--wao-primary-text);
  font-size: var(--wao-font-caption);
  font-weight: var(--wao-weight-heading);
  cursor: pointer;
  flex-shrink: 0;
}

.sync-toggle:disabled,
.mac-rescan-btn:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}

.mac-shortcut-hint {
  display: flex;
  align-items: center;
  gap: 4px;
  padding-top: 4px;
  border-top: 1px solid var(--wao-divider);
  font-size: var(--wao-font-caption);
  color: var(--wao-text-3);
  line-height: 1.4;
  min-width: 0;
}

.mac-shortcut-keys {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  flex-shrink: 0;
  color: var(--wao-text-2);
}

.mac-shortcut-hint kbd {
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
  line-height: 1.45;
}

.mac-shortcut-desc {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.mac-sync-error {
  font-size: var(--wao-font-caption);
  color: var(--wao-danger-strong);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.sidebar-search {
  display: flex;
  align-items: center;
  gap: 6px;
  min-height: 34px;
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

.bucket-strip {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.bucket-pill {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 3px 9px;
  border-radius: var(--wao-radius-pill);
  border: 1px solid var(--wao-line-control);
  background: var(--wao-bg-sub);
  color: var(--wao-text-2);
  font-size: var(--wao-font-caption);
  cursor: pointer;
}

.bucket-pill:hover {
  background: var(--wao-bg-hover);
  color: var(--wao-text);
}

.bucket-pill.active {
  background: var(--wao-primary-soft);
  border-color: var(--wao-primary-line);
  color: var(--wao-primary-text);
  font-weight: var(--wao-weight-heading);
}

.bucket-pill.drop-over {
  background: var(--wao-primary-soft-2);
  border-color: var(--wao-primary);
  color: var(--wao-primary-text);
}

.bucket-pill span {
  font-variant-numeric: tabular-nums;
}

.new-folder-btn {
  margin-left: auto;
  padding: 3px 8px;
  border-radius: var(--wao-radius-pill);
  border: 1px dashed var(--wao-line-strong);
  background: transparent;
  color: var(--wao-primary-text);
  font-size: var(--wao-font-caption);
  font-weight: var(--wao-weight-heading);
  cursor: pointer;
}

.new-folder-btn:hover {
  background: var(--wao-primary-soft);
  border-color: var(--wao-primary);
}

.new-folder-form {
  display: flex;
  gap: 6px;
}

.new-folder-form input {
  flex: 1;
  min-width: 0;
  padding: 4px 8px;
  border-radius: var(--wao-radius-control);
  border: 1px solid var(--wao-primary);
  background: var(--wao-bg-card);
  color: var(--wao-text);
  font-size: var(--wao-font-help);
  outline: none;
}

.sidebar-body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: var(--wao-space-1);
  display: flex;
  flex-direction: column;
  gap: 6px;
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

.folder-items {
  padding-left: 10px;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.folder-empty {
  padding: 6px 8px;
  font-size: var(--wao-font-caption);
  color: var(--wao-text-3);
}

.rec-card {
  width: 100%;
  text-align: left;
  padding: 8px 10px;
  border-radius: var(--wao-radius-control);
  border: 1px solid transparent;
  background: transparent;
  color: var(--wao-text);
  display: flex;
  flex-direction: column;
  gap: 4px;
  cursor: grab;
  transition: background-color 0.12s ease, border-color 0.12s ease;
}

.rec-card:active {
  cursor: grabbing;
}

.rec-card:hover {
  background: var(--wao-bg-hover);
}

.rec-card.active {
  background: var(--wao-primary-soft);
  border-color: var(--wao-primary-line);
}

.rec-title {
  font-size: var(--wao-font-help);
  font-weight: var(--wao-weight-heading);
  color: var(--wao-text);
  line-height: 1.4;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

.rec-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 5px;
  font-size: var(--wao-font-caption);
  color: var(--wao-text-3);
  font-variant-numeric: tabular-nums;
}

.mini-chip {
  padding: 1px 6px;
  border-radius: var(--wao-radius-checkbox);
  font-size: var(--wao-font-caption);
  font-weight: var(--wao-weight-heading);
}

.mini-chip.primary {
  background: var(--wao-primary-soft);
  color: var(--wao-primary-text);
}

.mini-chip.warning {
  background: var(--wao-warning-bg);
  color: var(--wao-warning-strong);
}

.mini-chip.success {
  background: var(--wao-success-bg);
  color: var(--wao-success-strong);
}

.sidebar-foot {
  padding: 7px 10px;
  border-top: 1px solid var(--wao-line);
  font-size: var(--wao-font-caption);
  color: var(--wao-text-3);
  text-align: center;
  flex-shrink: 0;
}

/* -------- Right Detail Workspace -------- */
.voice-detail {
  flex: 1;
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.detail-loading {
  padding: var(--wao-space-4);
  text-align: center;
  color: var(--wao-text-3);
  font-size: var(--wao-font-body);
}

.detail-top {
  background: var(--wao-bg-card);
  border-bottom: 1px solid var(--wao-line);
  padding: 12px 18px 10px;
  display: flex;
  flex-direction: column;
  gap: 10px;
  flex-shrink: 0;
}

.detail-title-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--wao-space-1);
}

.detail-title-input {
  flex: 1 1 240px;
  min-width: 0;
  padding: 4px 8px;
  border-radius: var(--wao-radius-control);
  border: 1px solid transparent;
  background: transparent;
  color: var(--wao-text);
  font-size: var(--wao-font-section);
  font-weight: var(--wao-weight-heading);
  line-height: var(--wao-line-heading);
}

.detail-title-input:hover {
  background: var(--wao-bg-hover);
}

.detail-title-input:focus {
  outline: none;
  background: var(--wao-bg-card);
  border-color: var(--wao-primary);
}

.detail-top-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--wao-space-1);
}

.folder-move-select {
  min-height: 30px;
  padding: 3px 9px;
  border-radius: var(--wao-radius-control);
  border: 1px solid var(--wao-line-control);
  background: var(--wao-bg-sub);
  color: var(--wao-text-2);
  font-size: var(--wao-font-caption);
  cursor: pointer;
}

.detail-tabs-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--wao-space-1);
}

.view-tabs {
  display: inline-flex;
  flex-wrap: wrap;
  gap: 3px;
  padding: 3px;
  border-radius: var(--wao-radius-control);
  background: var(--wao-segment-track);
}

.v-tab {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 5px 11px;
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

.detail-meta-inline {
  font-size: var(--wao-font-caption);
  color: var(--wao-text-3);
  font-variant-numeric: tabular-nums;
}

.detail-body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 18px 22px 28px;
}

.protection-banner {
  max-width: 860px;
  margin: 0 auto 14px;
  padding: 10px 14px;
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
  max-width: 820px;
  margin-inline: auto;
  background: var(--wao-bg-card);
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-card);
  overflow: hidden;
  display: flex;
  flex-direction: column;
}

.editor-bar {
  padding: 10px 14px;
  background: var(--wao-bg-sub);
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
  gap: 4px;
  padding: 2px 9px;
  border-radius: var(--wao-radius-pill);
  background: var(--wao-warning-bg);
  border: 1px solid var(--wao-warning-line);
  color: var(--wao-warning-strong);
  font-size: var(--wao-font-caption);
  font-weight: var(--wao-weight-heading);
}

.editor-hint {
  font-size: var(--wao-font-caption);
  color: var(--wao-text-3);
}

.editor-bar-actions {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}

.markdown-textarea {
  width: 100%;
  min-height: 460px;
  padding: 18px 20px;
  border: 0;
  outline: none;
  resize: vertical;
  background: var(--wao-bg-card);
  color: var(--wao-text);
  font-family: inherit;
  font-size: var(--wao-font-doc);
  line-height: var(--wao-line-doc);
}

.markdown-preview {
  min-height: 460px;
  padding: 18px 22px;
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
  max-width: 820px;
  margin-inline: auto;
  background: var(--wao-bg-card);
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-card);
  padding: 16px 18px;
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.transcript-toolbar {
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
  min-height: 34px;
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

.transcript-content {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.transcript-p {
  margin: 0;
  font-size: var(--wao-font-doc);
  line-height: var(--wao-line-doc);
  color: var(--wao-text);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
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

  .detail-body {
    padding: 12px;
  }
}

@media (hover: none), (pointer: coarse) {
  .folder-ops {
    opacity: 1;
  }
}
</style>
