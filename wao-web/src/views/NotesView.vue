<script setup lang="ts">
import { confirmDialog } from '@/composables/confirmAction'
import { useUiStore } from '@/stores/ui'
import KnowledgeCollectDialog from '@/components/knowledge/KnowledgeCollectDialog.vue'
import SettingsDialogShell from '@/components/ui/SettingsDialogShell.vue'
import WaoPopover from '@/components/ui/WaoPopover.vue'
import WaoSelect from '@/components/ui/WaoSelect.vue'
import { usePreferenceStore } from '@/stores/preferences'
import { useNoteDisplayPreferences } from '@/composables/noteDisplayPreferences'
import NoteOriginalReader from '@/components/notes/NoteOriginalReader.vue'
import NoteReadingImages from '@/components/notes/NoteReadingImages.vue'
import NoteSourcePill from '@/components/notes/NoteSourcePill.vue'
import { imageDisplayName } from '@/utils/imageDisplayName'
import NoteWidthSwitch from '@/components/notes/NoteWidthSwitch.vue'
import NoteAiStageButton from '@/components/notes/NoteAiStageButton.vue'
import NoteVisualRecap from '@/components/notes/NoteVisualRecap.vue'
import NoteAiCompanion from '@/components/notes/NoteAiCompanion.vue'
import type { CompanionStage } from '@/api/noteAiCompanion'
import NoteMediaCopyDialog from '@/components/notes/NoteMediaCopyDialog.vue'
import KnowledgeTrashDialog from '@/components/knowledge/KnowledgeTrashDialog.vue'
import NoteImageNavigator from '@/components/notes/NoteImageNavigator.vue'
import { useImagePreviewRotation } from '@/composables/useImagePreviewRotation'
import { useNoteWritingWidth } from '@/composables/noteWritingWidth'
import { publishNoteTagChange, replaceCachedNoteTags, replaceTagNames, useNoteTagChanges } from '@/utils/noteTagChanges'
import NoteAiSettingsDialog from '@/components/notes/NoteAiSettingsDialog.vue'
import { startSavedNoteStage } from '@/api/noteAiWorkflows'
import { newPolishRequestId } from '@/api/polishJobs'
import TaskLabelChip from '@/components/task/TaskLabelChip.vue'
import { absoluteUrl } from '@/utils/share'
import { useRouter, useRoute } from 'vue-router'
import { useReleaseNoteExperience } from '@/composables/releaseNoteExperience'
import { useOverlayDismiss } from '@/composables/overlayDismiss'
import { contentHit } from '@/utils/contentSearch'
import { createNoteTextCache, focusNoteSummary } from '@/utils/noteListContent'
import { renderMarkdown } from '@/utils/markdown'
import NoteShareDialog from '@/components/notes/NoteShareDialog.vue'
import ChatShareDialog from '@/components/chat/ChatShareDialog.vue'
import { useWeReadStore } from '@/stores/weread'
import { useSpeechReaderStore } from '@/stores/speechReader'
import { useSpeechBlockHighlight } from '@/composables/useSpeechBlockHighlight'
import { buildDocumentSpeechSegments } from '@/utils/speechSegments'
const weread = useWeReadStore()
const speech = useSpeechReaderStore()
const chatNoteId = ref('')
function chatActions(note: Doc) {
  return note.author === session.currentUser.id ? [{
    id: 'chat', label: '分享到聊天', icon: 'ri-chat-forward-line',
    run: () => { chatNoteId.value = note.id },
  }] : []
}
function weReadNoteActions(note: Doc) {
  return weread.bound && note.author === session.currentUser.id ? [{
    id: 'weread-import',
    icon: 'ri-book-open-line',
    label: '送到微信读书',
    disabled: Boolean(weread.importingKey),
    run: () => { void weread.sendToWeRead('note', note.id) },
  }] : []
}
const shareNoteId = ref('')
function openNoteShare(id: string) { shareNoteId.value = id }
import { copyText, copyToClipboard } from '@/utils/clipboard'
import { toast } from '@/composables/toast'
import ContextActionMenu from '@/components/ui/ContextActionMenu.vue'
import { desktopHost } from '@/utils/desktopHost'
import { defineAsyncComponent, computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, useId, watch } from 'vue'
import NoteComposer from '@/components/notes/NoteComposer.vue'
import NoteTagContextMenu from '@/components/notes/NoteTagContextMenu.vue'
import NoteDiscoverySavedList from '@/components/notes/NoteDiscoverySavedList.vue'
import { fetchDiscoverySource, clearDiscoveryLegacyCache } from '@/api/noteDiscoveries'
import { useDataStore } from '@/stores/data'
import { useKnowledgeTabsStore } from '@/stores/knowledgeTabs'
import { useSessionStore } from '@/stores/session'
import { resolvedRichContent } from '@/utils/richDoc'
import { buildWikiBacklinkIndex, touchWikiDocsShallow, type WikiBacklinkItem } from '@/utils/wikiBacklinks'
import { notePreviewImages, notePreviewSource, type NotePreviewImage } from '@/utils/notePreviewImages'
import type { Doc, RichDocContent } from '@/types'
import ImageCopyMenu from '@/components/ui/ImageCopyMenu.vue'
import { discardAutoNoteEnrichment, initializeNoteWorkflow, noteEnrichmentProgress, noteEnrichmentStatus, notePolishVersions } from '@/utils/autoNoteEnrichment'
import { latestNoteContent, type NoteDraftSnapshot } from '@/utils/latestNoteContent'
import { apiCreateNoteTag, apiDeleteNoteTag, apiMergeNoteTag, fetchNoteTags, fetchKbs, fetchDoc } from '@/api/board'
import { fetchPreference, savePreference } from '@/api/favorites'
import { loadTagColors } from '@/composables/tagColors'
import { useNow } from '@/composables/now'
import { noteCharactersCreatedOn, shanghaiDateKey } from '@/utils/noteDailyCharacters'
import { readNoteDraft, removeNoteDraft } from '@/utils/noteDraftStorage'
import { fetchNoteAiWorkflows, retryNoteAiWorkflow, type NoteAiWorkflowStatus } from '@/api/noteAiWorkflows'
import { noteAiRecoveryMessage } from '@/utils/noteAiRecoveryMessage'
import { useNoteReaderWidths } from '@/composables/noteReaderWidths'
import { vScrollIndicator } from '@/utils/scrollbar'
import { useNotesPaneWidth } from '@/composables/notesPaneWidth'
import { writingFocusPending } from '@/composables/writingJourney'

const contextMenu = ref<InstanceType<typeof ContextActionMenu> | null>(null)
const filterTagMenu = ref<InstanceType<typeof NoteTagContextMenu> | null>(null)
const mediaCopyContent = ref<RichDocContent | null>(null)
const trashOpen = ref(false)
const readerMore = ref<HTMLDetailsElement | null>(null)
const readerMenuAnchor = ref<{ id: string; element: HTMLElement } | null>(null)
function closeReaderMore() { if (readerMore.value) readerMore.value.open = false }
const noteDisplay = useNoteDisplayPreferences()
function openMediaCopy(note: Doc) {
  mediaCopyContent.value = JSON.parse(JSON.stringify(displayedContent(note))) as RichDocContent
}
const props = defineProps<{ gallery?: boolean; unifiedTabs?: boolean }>()
const knowledgeTabs = useKnowledgeTabsStore()
let unregisterNotesBridge: (() => void) | undefined
onMounted(() => {
  if (!props.gallery) return
  unregisterNotesBridge = knowledgeTabs.registerNotesBridge({
    getTodayCharacters: () => todayCharacters.value,
    isTodayCountLoading: () => todayCountLoading.value,
    isTodayCountError: () => Boolean(todayCountError.value),
    isLoading: () => loading.value,
    isRefreshing: () => refreshing.value,
    canRead: () => matching.value.length > 0,
    openQuickCreate: () => ui.openModal('note'),
    startReading: () => { void startReading() },
    reload: () => { void reload() },
    openSettings: () => { noteSettingsOpen.value = true },
    openTrash: () => { trashOpen.value = true },
  })
})
onBeforeUnmount(() => unregisterNotesBridge?.())
const ui = useUiStore()
const writingOpen = ref(!props.gallery)
const collectNote = ref<Doc>()
async function openCollection(id: string) {
  const owner = session.currentUser.id
  if (!await data.ensureDocLoaded(id) || owner !== session.currentUser.id) {
    toast('小记暂时无法读取，请稍后重试')
    return
  }
  const note = data.docById(id)
  if (!note || hasPendingNoteDraft(note) || data.docPending(id) || data.saveState('doc:' + id).failed) {
    toast('请先保存这条小记，再存入知识库')
    return
  }
  collectNote.value = note
}
const visualRecapId = ref('')
const visualRecapNote = computed(() => notes.value.find(n => n.id === visualRecapId.value))
const companion = ref<InstanceType<typeof NoteAiCompanion> | null>(null)
const newComposer = ref<InstanceType<typeof NoteComposer> | null>(null)
const writingFocusRequest = ref(0)
watch(writingFocusPending, request => {
  if (!request) return
  if (props.gallery) ui.openModal('note')
  else writingOpen.value = true
  writingFocusRequest.value = request
  writingFocusPending.value = 0
}, { immediate: true })
function focusInlineComposerFromShortcut() {
  discoveryMode.value = 'notes'
  if (reading.value) void stopReading()
  if (!props.gallery) writingOpen.value = true
  writingFocusRequest.value++
  void nextTick(() => {
    if (notesList.value) notesList.value.scrollTop = 0
    const editorEl = document.querySelector<HTMLElement>('.note-stream-composer [contenteditable="true"], .note-stream-composer textarea')
    editorEl?.focus({ preventScroll: true })
  })
}
onMounted(() => window.addEventListener('wao-notes-focus-composer', focusInlineComposerFromShortcut))
onBeforeUnmount(() => window.removeEventListener('wao-notes-focus-composer', focusInlineComposerFromShortcut))
const companionNoteId = ref('')
const companionExplicitId = ref('')
const readerCompanionOpen = ref(false)
const companionEntry = ref<'results' | 'chat' | 'runs' | 'discovery'>('results')
async function closeReaderCompanion() {
  readerCompanionOpen.value = false
  await nextTick()
  const trigger = reading.value ? readerDialog.value?.querySelector<HTMLButtonElement>('.reader-companion-toggle')
    : Array.from(notesList.value?.querySelectorAll<HTMLElement>('[data-note-id]') ?? []).find(card => card.dataset.noteId === companionNoteId.value)?.querySelector<HTMLButtonElement>('.note-more-actions')
  trigger?.focus({ preventScroll: true })
}
function openReaderCompanion() { if (!readingNote.value) return; selectCompanion(readingNote.value.id); readerCompanionOpen.value = true }
function companionUpdated(doc: Doc) { delete notePolishVersions[doc.id]; data.applyRemoteDoc(doc); void loadServerWorkflows() }
function companionRun(stage: CompanionStage | 'four') { const note = notes.value.find(n => n.id === companionNoteId.value); if (note) void retryOrStart(note, stage) }
async function appendCompanion(text: string, messageId: string) { await stopReading(); readerCompanionOpen.value = false; writingOpen.value = true; await nextTick(); if (!newComposer.value?.appendPlainText(text, messageId)) toast('未能带入草稿，请从伴读复制回答；已有输入仍保留') }
function selectCompanion(id: string, entry: typeof companionEntry.value = 'results') { companionExplicitId.value = id; companionNoteId.value = id; companionEntry.value = entry; readerCompanionOpen.value = true }
async function editCompanionNote(id: string) { readerCompanionOpen.value = false; if (reading.value && readingId.value === id) await beginReadingEdit(); else await editNote(id) }
async function appendExistingCompanion(id: string, text: string, messageId: string) {
  await stopReading()
  const member = session.currentUser.id
  if (!(await data.ensureDocLoaded(id)) || member !== session.currentUser.id) { toast('原小记暂时无法读取，回答仍在伴读中保留'); return }
  const index = matching.value.findIndex(n => n.id === id)
  if (index < 0) { toast('原小记被当前筛选隐藏，请清除筛选后再附加；回答仍保留'); return }
  limit.value = Math.max(limit.value, index + 1)
  if (!expandedIds.value.includes(id)) expandedIds.value.push(id)
  await editNote(id)
  if (!noteComposers.get(id)?.appendPlainText?.(text, messageId)) toast('未能带入草稿，请从伴读复制回答；原文未改变')
}
const contentWidth = useNoteWritingWidth()
const workspace = ref<HTMLElement | null>(null)
const { percentage: writingPercentage, style: writingStyle, resizing, start: startWritingResize, stop: stopWritingResize, reset: resetWritingWidth, keydown: resizeWritingByKey, heightPercentage, minHeight, heightKeydown, setHeight } = useNotesPaneWidth(workspace)
watch(writingOpen, () => stopWritingResize())

const pinnedIds = ref<string[]>([])
const pinsReady = ref(false)
const pinSaving = ref(false)
const pinError = ref('')
let pinsRequest = 0
async function loadPins() {
  const request = ++pinsRequest
  const member = session.currentUser.id
  pinsReady.value = false
  pinError.value = ''
  try {
    const value: unknown = JSON.parse(await fetchPreference('note-pins-v1') || '[]')
    if (request !== pinsRequest || member !== session.currentUser.id) return
    pinnedIds.value = Array.isArray(value) ? value.filter((id): id is string => typeof id === 'string') : []
    pinsReady.value = true
  } catch {
    if (request === pinsRequest && member === session.currentUser.id) pinError.value = '置顶设置读取失败，请重试'
  }
}
async function togglePin(id: string) {
  if (!pinsReady.value || pinSaving.value) return
  const member = session.currentUser.id
  pinSaving.value = true
  pinError.value = ''
  const next = pinnedIds.value.includes(id) ? pinnedIds.value.filter(item => item !== id) : [...pinnedIds.value, id]
  try {
    await savePreference('note-pins-v1', JSON.stringify(next))
    if (member === session.currentUser.id) pinnedIds.value = next
  }
  catch {
    if (member === session.currentUser.id) pinError.value = '置顶保存失败，请再次点击重试'
  }
  finally { pinSaving.value = false }
}

const MarkdownEditor = defineAsyncComponent(() => import('@/components/ui/MarkdownEditor.vue'))
const data = useDataStore()
const pagePreferences = usePreferenceStore()
const session = useSessionStore()
watch(() => session.readOwner, () => {
  void weread.loadBinding()
}, { immediate: true })
watch(() => session.userId, () => { collectNote.value = undefined })
const now = useNow()
type NoteEditorHandle = { focusSearch?: (text: string) => Promise<void>; copyFormatted: () => Promise<void>; positionAtPoint: (left: number, top: number) => { position: number; viewportTop: number } | null; focusImageReference: (index: number) => boolean }
const noteEditors = new Map<string, NoteEditorHandle>()
const readerEditor = ref<NoteEditorHandle | null>(null)
const editAnchors = ref<Record<string, { position: number; viewportTop: number; fullscreen?: boolean } | undefined>>({})
type NoteComposerHandle = { toggleTagCreate: () => Promise<void>; dirty: boolean; save: () => Promise<void>; appendPlainText?: (text: string, messageId?: string) => boolean }
const noteComposers = new Map<string, NoteComposerHandle>()
const retryingEnrichment = ref<string[]>([])
const serverWorkflows = ref<Record<string, NoteAiWorkflowStatus>>({})
let workflowTimer: ReturnType<typeof setTimeout> | undefined
let workflowRequestMember: string | null = null
let workflowReloadPending = false
let workflowDisposed = false
let workflowWindowBlurred = false
let workflowGeneration = 0
let workflowSnapshotLoaded = false
function onWorkflowVisibility() {
  if (workflowTimer) clearTimeout(workflowTimer)
  if (!document.hidden && !workflowWindowBlurred) void loadServerWorkflows()
}
function onWorkflowBlur() {
  workflowWindowBlurred = true
  if (workflowTimer) { clearTimeout(workflowTimer); workflowTimer = undefined }
}
function onWorkflowFocus() {
  workflowWindowBlurred = false
  if (!document.hidden) void loadServerWorkflows()
}
async function loadServerWorkflows() {
  if (workflowDisposed || document.hidden || workflowWindowBlurred) return
  if (workflowTimer) clearTimeout(workflowTimer)
  if (!session.currentUser.id) { serverWorkflows.value = {}; return }
  const memberId = session.currentUser.id
  if (workflowRequestMember === memberId) { workflowReloadPending = true; return }
  workflowRequestMember = memberId
  const generation = ++workflowGeneration
  let failed = false
  try {
    const values = await fetchNoteAiWorkflows()
    if (workflowDisposed || generation !== workflowGeneration || memberId !== session.currentUser.id) return
    const previous = serverWorkflows.value
    const next = Object.fromEntries(values.map(value => [value.docId, value]))
    if (JSON.stringify(previous) !== JSON.stringify(next)) serverWorkflows.value = next
    const changed = values.filter(value => ['title', 'image', 'polish', 'tags'].some(stage => {
      const key = stage as 'title' | 'image' | 'polish' | 'tags' | 'thinking'
      return value[key] === 'DONE' && (previous[value.docId]?.[key] !== 'DONE'
        || JSON.stringify(value.stages?.[key]) !== JSON.stringify(previous[value.docId]?.stages?.[key]))
    }))
    // 首次同步可能有跨设备已完成任务；只做一次目录刷新，避免为历史任务逐条请求。
    if (!workflowSnapshotLoaded && changed.length) failed = !(await data.refreshDocs())
    else await Promise.all(changed.map(async value => {
      try {
        const doc = await fetchDoc(value.docId)
        if (!workflowDisposed && generation === workflowGeneration && memberId === session.currentUser.id) data.applyRemoteDoc(doc)
      } catch { failed = true }
    }))
    if (!workflowDisposed && generation === workflowGeneration && memberId === session.currentUser.id) {
      if (failed) serverWorkflows.value = previous // 下一轮仍能识别尚未读取的完成阶段。
      else workflowSnapshotLoaded = true
    }
  } catch { failed = true /* 保留已显示内容，稍后重试。 */ }
  finally {
    if (generation === workflowGeneration) {
      workflowRequestMember = null
      const active = Object.values(serverWorkflows.value).some(value => [value.title, value.image, value.polish, value.tags, value.thinking].some(state => state === 'PENDING' || state === 'RUNNING'))
      const delay = workflowReloadPending ? 0 : failed || active ? 20_000 : 120_000
      workflowReloadPending = false
      if (!workflowDisposed && !document.hidden && !workflowWindowBlurred && memberId === session.currentUser.id) workflowTimer = setTimeout(() => void loadServerWorkflows(), delay)
    }
  }
}
const noteCounts = ref<Record<string, number>>({})
const notePreviewOverflowIds = ref<string[]>([])
const notePreviewBodies = new Map<string, HTMLElement>()
const notePreviewBodyIds = new WeakMap<HTMLElement, string>()
let notePreviewResizeObserver: ResizeObserver | undefined
let previewFrame = 0
const resizedNotes = new Set<string>()
const NOTE_PREVIEW_BODY_MAX_HEIGHT = props.gallery ? 320 : 170
function isNotePreviewExpandable(id: string) { return notePreviewOverflowIds.value.includes(id) }
function isNotePreviewExpanded(id: string) { return isNotePreviewExpandable(id) && expandedIds.value.includes(id) }
function measureNotePreview(id: string) {
  const body = notePreviewBodies.get(id)
  if (!body) return
  const shouldCollapse = body.scrollHeight > NOTE_PREVIEW_BODY_MAX_HEIGHT
  if (!shouldCollapse && props.gallery && isNotePreviewExpanded(id)) return
  const currentlyExpandable = isNotePreviewExpandable(id)
  if (currentlyExpandable === shouldCollapse) return
  notePreviewOverflowIds.value = shouldCollapse
    ? [...notePreviewOverflowIds.value, id]
    : notePreviewOverflowIds.value.filter(item => item !== id)
}
const pendingPreviewMeasureIds = new Set<string>()
let previewMeasureQueued = false
function applyNotePreviewMeasurements(ids: Iterable<string>) {
  const toAdd: string[] = []
  const toRemove = new Set<string>()
  const currentSet = new Set(notePreviewOverflowIds.value)
  // 阶段 1：仅读取布局高度，避免循环内读/写交替触发强制同步回流
  const reads: Array<{ id: string; shouldCollapse: boolean }> = []
  for (const id of ids) {
    const body = notePreviewBodies.get(id)
    if (!body) continue
    const shouldCollapse = body.scrollHeight > NOTE_PREVIEW_BODY_MAX_HEIGHT
    // 双列卡片展开后会横跨整行变宽，折行减少可能使高度回落到阈值以下；
    // 展开期间不反向撤销可展开标记，避免「展开→变矮→收起→变高→再展开」死循环。
    if (!shouldCollapse && props.gallery && isNotePreviewExpanded(id)) continue
    reads.push({ id, shouldCollapse })
  }
  // 阶段 2：批量计算并一次性原子写入响应式状态
  for (const { id, shouldCollapse } of reads) {
    const currentlyExpandable = currentSet.has(id)
    if (currentlyExpandable === shouldCollapse) continue
    if (shouldCollapse) toAdd.push(id)
    else toRemove.add(id)
  }
  if (!toAdd.length && !toRemove.size) return
  notePreviewOverflowIds.value = [
    ...notePreviewOverflowIds.value.filter(item => !toRemove.has(item)),
    ...toAdd,
  ]
}
function scheduleNotePreviewMeasure(id: string) {
  pendingPreviewMeasureIds.add(id)
  if (previewMeasureQueued) return
  previewMeasureQueued = true
  void nextTick(() => {
    previewMeasureQueued = false
    if (!pendingPreviewMeasureIds.size) return
    const batch = [...pendingPreviewMeasureIds]
    pendingPreviewMeasureIds.clear()
    applyNotePreviewMeasurements(batch)
  })
}
function setNotePreviewBody(id: string, value: unknown) {
  const previous = notePreviewBodies.get(id)
  const body = value instanceof HTMLElement ? value : null
  if (previous && previous !== body) notePreviewResizeObserver?.unobserve(previous)
  if (!body) {
    notePreviewBodies.delete(id)
    return
  }
  notePreviewBodies.set(id, body)
  notePreviewBodyIds.set(body, id)
  notePreviewResizeObserver?.observe(body)
  scheduleNotePreviewMeasure(id)
}
function onNoteCharacterCount(id: string, count: number) {
  noteCounts.value[id] = count
  scheduleNotePreviewMeasure(id)
}
function measureAllNotePreviews() {
  applyNotePreviewMeasurements(notePreviewBodies.keys())
}
const previewImage = ref<NotePreviewImage | null>(null)
const previewImages = ref<NotePreviewImage[]>([])
const previewImageIndex = ref(0)
function changePreviewImage(index: number) {
  previewImageIndex.value = index
  previewImage.value = previewImages.value[index] ?? null
  imageMenu.value = null
}
const imageMenu = ref<{ src: string; x: number; y: number } | null>(null)
function openImageMenu(event: MouseEvent) {
  const target = event.target
  if (!(target instanceof HTMLImageElement) || !target.closest('.note-image-lightbox')) return
  event.preventDefault()
  imageMenu.value = { src: target.dataset.fullSrc || target.currentSrc || target.src, x: event.clientX, y: event.clientY }
}
const lightbox = ref<HTMLElement | null>(null)
const lightboxPhoto = ref<HTMLImageElement | null>(null)
const {
  rotation: lightboxRotation,
  syncFitScale: syncLightboxFit,
  rotate: rotateLightbox,
  resetRotation: resetLightboxRotation,
  imageStyle: lightboxImageStyle,
} = useImagePreviewRotation({ container: lightbox, image: lightboxPhoto, padX: 64, padY: 150 })
watch(previewImage, resetLightboxRotation)
let imageTrigger: HTMLElement | null = null
async function openImage(image: NotePreviewImage, event: MouseEvent, images: NotePreviewImage[] = readerImages.value, index?: number) {
  imageTrigger = event.currentTarget instanceof HTMLButtonElement ? event.currentTarget : event.target instanceof HTMLImageElement ? event.target : event.currentTarget instanceof HTMLElement ? event.currentTarget : null
  previewImages.value = images.length ? images.map(item => ({ ...item })) : [{ ...image }]
  previewImageIndex.value = index ?? Math.max(0, previewImages.value.findIndex(item => item.src === image.src))
  previewImage.value = image
  await nextTick()
  lightbox.value?.focus()
}
function openInlineImage(event: MouseEvent, note?: Doc) {
  const target = event.target
  if (!(target instanceof HTMLImageElement) || !target.classList.contains('md-img')) return
  event.stopPropagation()
  const src = target.dataset.fullSrc || target.getAttribute('src') || target.currentSrc || target.src
  const images = note ? cardImages(note) : readerImages.value
  const index = images.findIndex(item => item.src === src || notePreviewSource(item.src) === target.src)
  void openImage({ src, alt: target.alt }, event, images, index >= 0 ? index : undefined)
}
async function closeImage() {
  previewImage.value = null
  await nextTick()
  imageTrigger?.focus({ preventScroll: true })
  if (reading.value && document.activeElement !== imageTrigger) readerClose.value?.focus({ preventScroll: true })
  imageTrigger = null
}
function setNoteEditor(id: string, value: unknown) { if (value) noteEditors.set(id, value as NoteEditorHandle); else noteEditors.delete(id) }
function setNoteComposer(id: string, value: unknown) {
  const composer = value as NoteComposerHandle | null
  if (composer?.save) noteComposers.set(id, composer)
  else noteComposers.delete(id)
}
const route = useRoute()
const router = useRouter()
const searchOpen = ref(false)
const searchField = ref<HTMLInputElement>()
const searchButton = ref<HTMLButtonElement>()
async function toggleSearch() {
  searchOpen.value = !searchOpen.value
  await nextTick()
  if (searchOpen.value) searchField.value?.select()
  else searchButton.value?.focus()
}
const sortButton = ref<HTMLButtonElement>()
const sortOpen = ref(false)
const sortOptions = { updatedDesc: '最近更新', createdDesc: '最近创建', updatedAsc: '最早更新' }
const query = ref('')
const searchFocus = ref({ id: '', term: '' })
const searchRequest = ref(0)
const sort = ref<'updatedDesc' | 'createdDesc' | 'updatedAsc'>('updatedDesc')
const imageFilter = ref<'all' | 'yes' | 'no'>('all')
const timeFilter = ref<'all' | 'today' | 'yesterday' | 'earlier'>('all')
const showSystemArticles = ref(true)
const filterOpen = ref(false)
const filterButton = ref<HTMLElement>()
const pageActionsOpen = ref(false)
const pageActionsControl = ref<HTMLElement>()
const pageActionsButton = ref<HTMLButtonElement>()
function closePageActions() { pageActionsOpen.value = false; pageActionsButton.value?.focus() }
function choosePageAction(action: 'settings' | 'trash') {
  closePageActions()
  if (action === 'settings') noteSettingsOpen.value = true
  else trashOpen.value = true
}
useOverlayDismiss(() => pageActionsOpen.value, closePageActions, event => {
  if (!pageActionsControl.value?.contains(event.target as Node)) pageActionsOpen.value = false
})
const selectedTag = ref<string | null>('')
const noteListPreferenceLoaded = ref(false)
let noteListPreferenceMember = ''
function noteListPreferenceKey(member: string) { return `wao-note-list-preferences-v3:${member}` }
function restoreNoteListPreferences(member: string) {
  noteListPreferenceLoaded.value = false
  noteListPreferenceMember = member
  resetFilters()
  searchOpen.value = sortOpen.value = pageActionsOpen.value = false
  contextMenu.value?.close()
  query.value = ''
  searchFocus.value = { id: '', term: '' }
  filterOpen.value = false
  try {
    const current = member ? localStorage.getItem(noteListPreferenceKey(member)) : null
    const previous = member && current === null ? localStorage.getItem(`wao-note-list-preferences-v2:${member}`) : null
    const saved = member ? JSON.parse(current ?? previous ?? 'null') as Partial<{ sort: string; imageFilter: string; timeFilter: string; selectedTag: string | null; showSystemArticles: boolean }> | null : null
    if (saved?.sort && ['updatedDesc', 'createdDesc', 'updatedAsc'].includes(saved.sort)) sort.value = saved.sort as typeof sort.value
    if (saved?.imageFilter && ['all', 'yes', 'no'].includes(saved.imageFilter)) imageFilter.value = saved.imageFilter as typeof imageFilter.value
    if (saved?.timeFilter && ['all', 'today', 'yesterday', 'earlier'].includes(saved.timeFilter)) timeFilter.value = saved.timeFilter as typeof timeFilter.value
    if (saved?.selectedTag === null || typeof saved?.selectedTag === 'string') selectedTag.value = saved.selectedTag
    if (typeof saved?.showSystemArticles === 'boolean') showSystemArticles.value = saved.showSystemArticles
  } catch { /* 忽略损坏的列表偏好，使用默认筛选。 */ }
  noteListPreferenceLoaded.value = !!member
}
watch(() => session.currentUser.id, restoreNoteListPreferences, { immediate: true, flush: 'sync' })
watch([sort, imageFilter, timeFilter, selectedTag, showSystemArticles], () => {
  const member = session.currentUser.id
  if (!noteListPreferenceLoaded.value || !member || member !== noteListPreferenceMember) return
  try { localStorage.setItem(noteListPreferenceKey(member), JSON.stringify({ sort: sort.value, imageFilter: imageFilter.value, timeFilter: timeFilter.value, selectedTag: selectedTag.value, showSystemArticles: showSystemArticles.value })) }
  catch { /* 偏好无法持久化时仍可在当前页面使用筛选。 */ }
}, { flush: 'sync' })
const activeFilterCount = computed(() => Number(!!selectedTag.value || selectedTag.value === null)
  + Number(imageFilter.value !== 'all') + Number(timeFilter.value !== 'all') + Number(sort.value !== 'updatedDesc') + Number(!showSystemArticles.value))
const filterSummary = computed(() => [selectedTag.value === null ? '无标签' : selectedTag.value ? `# ${selectedTag.value}` : '',
  showSystemArticles.value ? '' : '已隐藏系统文章',
  imageFilter.value === 'yes' ? '有图' : imageFilter.value === 'no' ? '无图' : '',
  { today: '今天', yesterday: '昨天', earlier: '以前', all: '' }[timeFilter.value],
  sort.value === 'updatedDesc' ? '' : sortOptions[sort.value]].filter(Boolean).join(' · '))
function resetFilters() { selectedTag.value = ''; imageFilter.value = 'all'; timeFilter.value = 'all'; sort.value = 'updatedDesc'; showSystemArticles.value = true }
function onOutsideReaderMore(event: PointerEvent) {
  if (readerMore.value?.open && !readerMore.value.contains(event.target as Node)) closeReaderMore()
}
const tagNames = ref<string[]>([])
const tagsError = ref('')
const tagManagementError = ref('')
const managingTags = ref(false)
const sourceTag = ref('')
const targetTag = ref('')
const tagSaving = ref(false)
useNoteTagChanges(change => {
  tagNames.value = replaceTagNames(tagNames.value, change)
  if (selectedTag.value === change.source) selectedTag.value = change.target ?? ''
  if (sourceTag.value === change.source) sourceTag.value = change.target ?? ''
  if (targetTag.value === change.source) targetTag.value = change.target ?? ''
  void Promise.all([loadTags(), data.refreshDocs()]).catch(() => {
    tagsError.value = '标签已修改，清单刷新失败；请重试，正文与草稿仍保留。'
  })
})
async function manageTag(merge: boolean) {
  if (tagSaving.value || !sourceTag.value || (merge && (!targetTag.value || targetTag.value === sourceTag.value))) return
  const source = sourceTag.value, target = targetTag.value, member = session.userId
  if (!(await confirmDialog({ title: merge ? '合并标签' : '删除标签', description: merge ? `将“${source}”合并到“${target}”？文章保留，重复标签会去重。` : `删除标签“${source}”？只移除标签，不删除文章。`, confirmLabel: merge ? '确认合并' : '确认删除', danger: merge ? false : undefined }))) return
  tagSaving.value = true
  tagManagementError.value = ''
  try {
    if (merge) await apiMergeNoteTag(source, target)
    else await apiDeleteNoteTag(source)
    const change = { source, target: merge ? target : null }
    if (!replaceCachedNoteTags(member, change)) toast('标签已修改，部分浏览器草稿标签未同步；请保留输入并检查浏览器存储。', 'ri-error-warning-line')
    if (member !== session.userId) return
    publishNoteTagChange(change, member)
    if (selectedTag.value === source) selectedTag.value = merge ? target : ''
    sourceTag.value = ''
    targetTag.value = ''
  } catch (cause) { tagManagementError.value = cause instanceof Error ? cause.message : '标签修改失败，请重试' }
  finally { tagSaving.value = false }
}
const addingTag = ref(false)
const newTag = ref('')
const creatingTag = ref(false)
const tagError = ref('')
const editingIds = ref<string[]>([])
const tagNameField = ref<HTMLInputElement>()
const tagSelector = ref<HTMLSelectElement>()
async function toggleTagForm(mode: 'add' | 'manage', forceOpen = false) {
  addingTag.value = mode === 'add' && !addingTag.value
  managingTags.value = mode === 'manage' && (forceOpen || !managingTags.value)
  await nextTick()
  const field = tagNameField.value ?? tagSelector.value
  field?.focus({ preventScroll: true })
  field?.closest('.new-tag-form')?.scrollIntoView?.({ block: 'nearest' })
}
const aiPanelId = useId()
const aiTarget = shallowRef<{ id: string; anchor: HTMLElement }>()
async function archiveNote(note: Doc) {
  const { id, author } = note
  if (author !== session.currentUser.id || !data.apiLive) return
  if (hasPendingNoteDraft(note) || data.docPending(id) || data.saveState('doc:' + id).failed) {
    toast('请先保存修改再归档', 'ri-error-warning-line')
    return
  }
  const saved = await data.archiveDoc(id)
  if (session.currentUser.id !== author) return
  if (!saved) { toast('归档失败，请重试', 'ri-error-warning-line'); return }
  toast('已归档，可从知识库的「已归档」恢复', 'ri-archive-line', {
    duration: 8000, action: { label: '撤销', run: async () => {
      if (session.currentUser.id !== author || !data.apiLive || !await data.unarchiveDoc(id)) throw new Error('恢复失败，请在知识库中重试')
    } },
  })
}
function deleteFromTools(id: string) {
  const anchor = aiTarget.value?.anchor
  aiTarget.value = undefined
  void toggleDeleteConfirmation(id, anchor)
}
const noteDrafts = ref<Record<string, NoteDraftSnapshot>>({})
const noteTextCache = createNoteTextCache()
function noteText(note: Doc) { return noteTextCache.text(note.id, displayedContent(note)) }
const locatedSavedId = ref('')
function displayedContent(note: Doc) { return noteDrafts.value[note.id]?.content ?? latestNoteContent(note) }
function displayedTitle(note: Doc) { return noteDrafts.value[note.id]?.title ?? note.title }
function displayedTags(note: Doc) { return noteDrafts.value[note.id]?.tags ?? note.tags ?? [] }
function onDraftChange(id: string, draft: NoteDraftSnapshot | null) {
  if (draft) noteDrafts.value[id] = draft
  else delete noteDrafts.value[id]
}
const expandedIds = ref<string[]>([])
const deletingId = ref('')
const confirmingDeleteId = ref('')
const deleteError = ref<{ id: string; message: string } | null>(null)
const deleteConfirmation = ref<HTMLElement | null>(null)
const deleteMenuAnchor = ref<HTMLElement | null>(null)

const readerDeleteButton = ref<HTMLElement | null>(null)
function setReaderDeleteButton(value: unknown) { readerDeleteButton.value = value instanceof HTMLElement ? value : null }
function deleteAnchor(id: string) { return reading.value ? readerMenuAnchor.value?.id === id ? readerMenuAnchor.value.element : readerMore.value?.querySelector<HTMLElement>('summary') ?? readerDeleteButton.value : deleteMenuAnchor.value }
const deleteConfirmationStyle = ref<Record<string, string>>({ visibility: 'hidden' })
function setDeleteConfirmation(value: unknown) { deleteConfirmation.value = value instanceof HTMLElement ? value : null }

function positionDeleteConfirmation() {
  const anchor = deleteAnchor(confirmingDeleteId.value)
  const panel = deleteConfirmation.value
  if (!anchor || !panel) return
  const rect = anchor.getBoundingClientRect()
  const width = Math.min(320, window.innerWidth - 24)
  const height = panel.getBoundingClientRect().height
  const below = rect.bottom + 8
  const top = below + height <= window.innerHeight - 12 ? below : rect.top - height - 8
  deleteConfirmationStyle.value = {
    width: `${width}px`,
    left: `${Math.max(12, Math.min(rect.right - width, window.innerWidth - width - 12))}px`,
    top: `${Math.max(12, Math.min(top, window.innerHeight - height - 12))}px`,
  }
}
function closeDeleteConfirmation(restoreFocus = false) {
  if (deletingId.value) return
  const anchor = deleteAnchor(confirmingDeleteId.value)
  confirmingDeleteId.value = ''
  if (restoreFocus) anchor?.focus({ preventScroll: true })
}
function onOutsideDeleteConfirmation(event: PointerEvent) {
  const target = event.target as Node | null
  if (!target || !confirmingDeleteId.value || deleteConfirmation.value?.contains(target)
      || deleteAnchor(confirmingDeleteId.value)?.contains(target)) return
  closeDeleteConfirmation()
}
function onDeleteConfirmationKeydown(event: KeyboardEvent) {
  if (event.key === 'Escape' && confirmingDeleteId.value && !deletingId.value) {
    event.preventDefault()
    closeDeleteConfirmation(true)
  }
}
watch([confirmingDeleteId, deleteError, deletingId], async () => {
  await nextTick()
  positionDeleteConfirmation()
})
function closeEditing(id: string) { editingIds.value = editingIds.value.filter(item => item !== id) }
let cardClickTimer: number | undefined
let pendingCardClickId = ''
function clearCardClickTimer() {
  if (cardClickTimer !== undefined) window.clearTimeout(cardClickTimer)
  cardClickTimer = undefined
  pendingCardClickId = ''
}
function scheduleCardPreview(id: string, event: MouseEvent) {
  if (editingIds.value.includes(id)) return
  const target = event.target
  if (target instanceof Element && target.closest('a, button, input, select, textarea, summary, img, [contenteditable="true"]')) return
  const selection = window.getSelection()
  if (selection && !selection.isCollapsed && selection.anchorNode && event.currentTarget instanceof Node && event.currentTarget.contains(selection.anchorNode)) return
  if (cardClickTimer !== undefined) {
    const previousId = pendingCardClickId
    clearCardClickTimer()
    if (previousId === id) return
    if (previousId && isNotePreviewExpandable(previousId)) expandedIds.value = expandedIds.value.includes(previousId)
      ? expandedIds.value.filter(item => item !== previousId)
      : [...expandedIds.value, previousId]
  }
  if (!isNotePreviewExpandable(id)) return
  pendingCardClickId = id
  cardClickTimer = window.setTimeout(() => {
    const clickedId = pendingCardClickId
    cardClickTimer = undefined
    pendingCardClickId = ''
    if (!clickedId || !isNotePreviewExpandable(clickedId)) return
    expandedIds.value = expandedIds.value.includes(clickedId)
      ? expandedIds.value.filter(item => item !== clickedId)
      : [...expandedIds.value, clickedId]
  }, 260)
}
function toggleNotePreview(id: string) {
  clearCardClickTimer()
  if (!isNotePreviewExpandable(id)) return
  const collapsing = expandedIds.value.includes(id)
  expandedIds.value = collapsing
    ? expandedIds.value.filter(item => item !== id)
    : [...expandedIds.value, id]
  if (collapsing) scheduleNotePreviewMeasure(id)
}
async function toggleDeleteConfirmation(id: string, anchor?: HTMLElement) {
  deleteMenuAnchor.value = anchor ?? null
  if (deletingId.value) return
  if (confirmingDeleteId.value === id) { closeDeleteConfirmation(true); return }
  deleteConfirmationStyle.value = { visibility: 'hidden', width: `${Math.min(320, window.innerWidth - 24)}px` }
  confirmingDeleteId.value = id
  deleteError.value = null
  await nextTick()
  positionDeleteConfirmation()
  deleteConfirmation.value?.querySelector<HTMLButtonElement>('.card-delete-cancel')?.focus({ preventScroll: true })
}
function cancelDeleteOnEscape(id: string, event: KeyboardEvent) {
  if (confirmingDeleteId.value !== id || deletingId.value) return
  event.stopPropagation()
  toggleDeleteConfirmation(id)
}
function openNoteMenu(event: MouseEvent | KeyboardEvent, id: string) {
  const note = data.docById(id)
  if (!note) return
  const menuSource = event.currentTarget instanceof HTMLElement ? event.currentTarget : undefined
  const moreButton = event.currentTarget instanceof HTMLElement && event.currentTarget.matches('.note-more-actions') ? event.currentTarget : undefined
  if (editingIds.value.includes(id)) {
    if (!moreButton) return
    contextMenu.value?.openAt(event, `小记：${note.title}`, [
      ...chatActions(note),
      { id: 'link', icon: 'ri-share-forward-line', label: '分享设置', run: () => openNoteShare(id) },
      { id: 'pin', icon: 'ri-pushpin-line', label: pinnedIds.value.includes(id) ? '取消置顶' : '置顶', disabled: !pinsReady.value || pinSaving.value, run: () => togglePin(id) },
    ], moreButton)
    return
  }
  if (event instanceof KeyboardEvent) {
    if (!(event.shiftKey && event.key === 'F10') && event.key !== 'ContextMenu') return
    event.preventDefault()
  } else {
    if (event.target instanceof Element && event.target.closest('a, button, input, textarea, img, [contenteditable="true"]') && !(event.currentTarget instanceof Element && event.currentTarget.matches('.note-more-actions'))) return
    const selection = window.getSelection()
    if (selection && !selection.isCollapsed && selection.anchorNode && event.currentTarget instanceof Node && event.currentTarget.contains(selection.anchorNode)) return
  }
  const anchor = moreButton ?? menuSource?.querySelector<HTMLElement>('.note-more-actions') ?? menuSource
  aiTarget.value = undefined
  contextMenu.value?.openAt(event, '小记：' + note.title, [
    { id: 'pin', icon: 'ri-pushpin-line', label: pinnedIds.value.includes(id) ? '取消置顶' : '置顶', disabled: !pinsReady.value || pinSaving.value, run: () => togglePin(id) },
    { id: 'read', icon: 'ri-article-line', label: '查看详情', separatorBefore: true, run: () => startReading(id, undefined, 'full') },
    { id: 'side', icon: 'ri-layout-right-line', label: '侧栏速览', run: () => startReading(id, undefined, 'side') },
    { id: 'copy-link', icon: 'ri-links-line', label: '复制链接', run: () => copyText(absoluteUrl('/notes?note=' + encodeURIComponent(id)), '已复制小记链接，仅本人可打开') },
    { id: 'copy', icon: 'ri-file-copy-2-line', label: '复制图文', run: () => openMediaCopy(note) },
    { id: 'link', icon: 'ri-share-forward-line', label: '分享设置', separatorBefore: true, run: () => openNoteShare(id) },
    ...chatActions(note),
    ...weReadNoteActions(note),
    { id: 'collect', icon: 'ri-book-marked-line', label: '存入知识库', separatorBefore: true, run: () => openCollection(id) },
    { id: 'knowledge', icon: 'ri-book-open-line', label: '在知识库中打开', run: () => { void router.push({ path: '/kb/' + note.kbId, query: { doc: id } }) } },
    { id: 'tag', icon: 'ri-price-tag-3-line', label: '添加标签', run: async () => { await editNote(id); await noteComposers.get(id)?.toggleTagCreate() } },
    { id: 'ai', icon: 'ri-sparkling-line', label: 'AI 工具', run: () => { if (anchor) aiTarget.value = { id, anchor } } },
    { id: 'archive', icon: 'ri-archive-line', label: '归档', separatorBefore: true, disabled: !data.apiLive, run: () => archiveNote(note) },
    { id: 'history', icon: 'ri-history-line', label: '查看历史原文', run: async () => { await startReading(id); if (readingId.value === id) await toggleOriginals() } },
    { id: 'delete', icon: 'ri-delete-bin-line', label: '移入回收站', danger: true, disabled: !!deletingId.value, run: () => toggleDeleteConfirmation(id, anchor) },
  ], moreButton)
}
function openReaderNoteMenu(event: MouseEvent | KeyboardEvent, id: string) {
  if (event instanceof KeyboardEvent && !(event.shiftKey && event.key === 'F10') && event.key !== 'ContextMenu') return
  event.preventDefault(); event.stopPropagation()
  const note = data.docById(id)
  if (!note || !reading.value) return
  if (event.currentTarget instanceof HTMLElement) readerMenuAnchor.value = { id, element: event.currentTarget }
  const inReader = (action: () => void) => { if (!guardReadingEdit(action)) action() }
  contextMenu.value?.openAt(event, `小记：${displayedTitle(note)}`, [
    { id: 'read', label: '在这里阅读', run: () => selectReadingNote(id) },
    { id: 'edit', label: '就地编辑', run: () => inReader(() => { void selectReadingNote(id).then(() => { if (readingId.value === id) void beginReadingEdit() }) }) },
    { id: 'copy', label: '复制图文', run: () => openMediaCopy(note) },
    ...chatActions(note),
    ...weReadNoteActions(note),
    { id: 'share', label: '分享设置', run: () => openNoteShare(id) },
    { id: 'collect', label: '存入知识库', run: () => openCollection(id) },
    { id: 'pin', label: pinnedIds.value.includes(id) ? '取消置顶' : '置顶', disabled: !pinsReady.value || pinSaving.value, run: () => togglePin(id) },
    { id: 'delete', label: '移入回收站', danger: true, separatorBefore: true, disabled: !!deletingId.value, run: () => inReader(() => void toggleDeleteConfirmation(id)) },
  ])
}
async function deleteNote(id: string) {
  if (deletingId.value || confirmingDeleteId.value !== id) return
  if (!data.apiLive) { deleteError.value = { id, message: '服务尚未连接，小记未删除，请稍后重试。' }; return }
  deletingId.value = id
  deleteError.value = null
  try {
    await data.deleteDoc(id)
    discardAutoNoteEnrichment(session.currentUser.id, id)
    try { removeNoteDraft(`wao-note-edit-v1:${session.currentUser.id}:${id}`) } catch { /* 文档已进入回收站。 */ }
    confirmingDeleteId.value = ''
    closeEditing(id)
    if (highlighted.value === id) highlighted.value = ''
    toast('小记已移入知识库回收站，7 天内可恢复', 'ri-delete-bin-line')
  } catch {
    deleteError.value = { id, message: '删除失败，小记未改变；若它包含子节点，请先在完整文档中移走后重试。' }
  } finally { deletingId.value = '' }
}
async function editNote(id: string, event?: MouseEvent) {
  if (event?.target instanceof Element && event.target.closest('a, button, input, select, textarea, summary, img, [contenteditable="true"]')) return
  editAnchors.value[id] = event ? noteEditors.get(id)?.positionAtPoint?.(event.clientX, event.clientY) ?? undefined : undefined
  if (pendingCardClickId === id) clearCardClickTimer()
  confirmingDeleteId.value = ''
  if (!editingIds.value.includes(id)) editingIds.value = [...editingIds.value, id]
  await nextTick()
  const card = Array.from(notesList.value?.querySelectorAll<HTMLElement>('[data-note-id]') ?? []).find(el => el.dataset.noteId === id)
  card?.querySelector<HTMLElement>('[contenteditable="true"], textarea')?.focus({ preventScroll: true })
}
const readerEditing = ref(false)
const readingComposer = ref<InstanceType<typeof NoteComposer> | null>(null)
const readingEditAnchor = ref<{ position: number; viewportTop: number }>()
let afterReadingEdit: (() => void) | undefined
async function beginReadingEdit(event?: MouseEvent) {
  if (originalsOpen.value || !readingNote.value || readerEditing.value || event?.target instanceof Element && event.target.closest('a, button, img')) return
  if (pendingCardClickId === readingId.value) clearCardClickTimer()
  rememberReaderPosition()
  readingEditAnchor.value = event ? readerEditor.value?.positionAtPoint?.(event.clientX, event.clientY) ?? undefined : undefined
  readerEditing.value = true
  await nextTick()
}
function editReadingNote(event: MouseEvent) { void beginReadingEdit(event) }
async function finishReadingEdit(savedId?: string) {
  const id = readingId.value
  readerEditing.value = false
  if (savedId) { delete noteDrafts.value[id]; highlighted.value = savedId; void loadServerWorkflows() }
  readerRestorePending = true
  await nextTick()
  restoreReaderPosition()
  const next = afterReadingEdit; afterReadingEdit = undefined; next?.()
}
function guardReadingEdit(next: () => void) {
  if (!readerEditing.value) return false
  afterReadingEdit = next
  void readingComposer.value?.requestExit()
  return true
}
const PAGE_SIZE = props.gallery ? 20 : 10
const limit = ref(PAGE_SIZE)
const notesList = ref<HTMLElement>()
const highlighted = ref('')
const noteSettingsOpen = ref(false)
const reading = ref(false)
const readingId = ref('')
const readerIds = ref<string[]>([])
const readerMode = ref<'side' | 'full'>('side')
const readerDirectoryOpen = ref(false)
const readerDialog = ref<HTMLElement | null>(null)
const readerPage = ref<HTMLElement | null>(null)
const readerLayout = ref<HTMLElement | null>(null)
const readerWidths = useNoteReaderWidths(readerLayout)
const readerClose = ref<HTMLButtonElement | null>(null)
const readerPositions = new Map<string, number>()
const originalsOpen = ref(false)
let originalPositionKey = 'loading'
const readerPositionKey = () => `${readingId.value}:${originalsOpen.value ? originalPositionKey : 'current'}`
function changeOriginalSource(key: string) { rememberReaderPosition(); originalPositionKey = key; readerActiveImage.value = null; readerRestorePending = true; void nextTick(restoreReaderPosition) }
async function toggleOriginals() { rememberReaderPosition(); originalsOpen.value = !originalsOpen.value; readerRestorePending = true; await nextTick(); restoreReaderPosition() }
let readerTrigger: HTMLElement | null = null
let readerApp: HTMLElement | null = null
let readerAppWasInert = false
let readerBodyOverflow = ''
let readerRestorePending = false
// 固定本次阅读的筛选顺序；正文仍取当前单份内容，后台更新不让索引漂移。
const readerNotes = computed(() => readerIds.value.map(id => notes.value.find(note => note.id === id)).filter((note): note is Doc => !!note))
const readingIndex = computed(() => readerNotes.value.findIndex(note => note.id === readingId.value))
const readingNote = computed(() => readerNotes.value.find(note => note.id === readingId.value) ?? null)
const noteKbIds = computed(() => new Set(data.kbs.filter(kb => kb.notes).map(kb => kb.id)))
const wikiBacklinkIndex = computed(() => {
  touchWikiDocsShallow(data.docs)
  return buildWikiBacklinkIndex(data.docs, {
    noteKbIds: noteKbIds.value,
  })
})
const readerBacklinksOpen = ref(true)
const collapsedCardBacklinks = ref<Record<string, boolean>>({})
function isCardBacklinksOpen(noteId: string): boolean {
  return !collapsedCardBacklinks.value[noteId]
}
function toggleCardBacklinks(noteId: string) {
  collapsedCardBacklinks.value = {
    ...collapsedCardBacklinks.value,
    [noteId]: !collapsedCardBacklinks.value[noteId],
  }
}
function backlinksForNote(note: Doc): WikiBacklinkItem[] {
  return wikiBacklinkIndex.value.getBacklinks('note', note.id, note.backlinks ?? [])
}
const BACKLINK_JUMP_HIGHLIGHT_MS = 1800
const readerSearchFocus = ref<{ id: string; term: string }>({ id: '', term: '' })
const readerSearchRequest = ref(0)
let backlinkJumpTimer: ReturnType<typeof setTimeout> | null = null
let backlinkJumpEl: HTMLElement | null = null
let backlinkJumpSeq = 0

function clearBacklinkJumpHighlight() {
  if (backlinkJumpTimer !== null) {
    clearTimeout(backlinkJumpTimer)
    backlinkJumpTimer = null
  }
  if (backlinkJumpEl) {
    backlinkJumpEl.classList.remove('note-backlink-jump-highlight')
    backlinkJumpEl.removeAttribute('data-jump-highlighted')
    backlinkJumpEl = null
  }
}

function resolveBacklinkFindTerm(currentTitle: string | null | undefined, item: WikiBacklinkItem): string {
  const title = (currentTitle ?? '').trim()
  const snippet = (item.snippet ?? '').trim().replace(/…+$/, '').trim()
  if (title && (!snippet || snippet.includes(title))) {
    return title
  }
  if (snippet) {
    return snippet.slice(0, 36).trim()
  }
  return title
}

function findJumpTargetBlock(container: HTMLElement, term: string): HTMLElement | null {
  const hit = container.querySelector<HTMLElement>('.content-search-hit')
  if (hit) {
    return hit.closest<HTMLElement>('p, li, blockquote, h1, h2, h3, h4, td, th, pre') ?? hit
  }
  const needle = term.trim().toLowerCase()
  if (!needle) return null
  const blocks = container.querySelectorAll<HTMLElement>(
    '.tiptap p, .tiptap li, .tiptap blockquote, .tiptap h1, .tiptap h2, .tiptap h3, .tiptap h4, .tiptap td, .tiptap th, .tiptap pre, .focus-note-excerpt p',
  )
  for (const block of blocks) {
    if ((block.textContent ?? '').toLowerCase().includes(needle)) {
      return block
    }
  }
  return null
}

async function scheduleNoteJumpHighlight(container: HTMLElement | null | undefined, term: string) {
  const needle = term.trim()
  if (!container || !needle) return
  const seq = ++backlinkJumpSeq
  for (let attempt = 0; attempt < 30; attempt++) {
    await nextTick()
    if (seq !== backlinkJumpSeq) return
    const isLiveProseMirror = Boolean(container.querySelector('.tiptap.ProseMirror'))
    const hasSearchHit = Boolean(container.querySelector('.content-search-hit'))
    const target = findJumpTargetBlock(container, needle)
    const ready = Boolean(target) && (!isLiveProseMirror || (hasSearchHit && Boolean(target?.getAttribute('data-uid'))) || attempt >= 12)
    if (ready && target) {
      clearBacklinkJumpHighlight()
      const reduced = typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
      target.scrollIntoView?.({ behavior: reduced ? 'auto' : 'smooth', block: 'center' })
      target.classList.add('note-backlink-jump-highlight')
      target.setAttribute('data-jump-highlighted', 'true')
      backlinkJumpEl = target
      backlinkJumpTimer = setTimeout(() => {
        clearBacklinkJumpHighlight()
      }, BACKLINK_JUMP_HIGHLIGHT_MS)
      return
    }
    if (attempt < 29) {
      await new Promise<void>(resolve => setTimeout(resolve, 40))
    }
  }
}

const readingBacklinks = computed(() => readingNote.value ? backlinksForNote(readingNote.value) : [])
function openNoteBacklink(item: WikiBacklinkItem, sourceNote?: Doc | null) {
  const current = sourceNote ?? readingNote.value
  const findTerm = resolveBacklinkFindTerm(current ? displayedTitle(current) : '', item)
  const findQuery = findTerm ? { find: findTerm, findRequest: String(Date.now()) } : {}
  if (item.sourceType === 'note') {
    if (reading.value) {
      void selectReadingNote(item.sourceId).then(() => {
        if (findTerm) {
          readerSearchFocus.value = { id: item.sourceId, term: findTerm }
          readerSearchRequest.value++
          void scheduleNoteJumpHighlight(readerPage.value, findTerm)
        }
      })
    } else {
      void router.push({ path: '/notes', query: { note: item.sourceId, ...findQuery } })
    }
    return
  }
  const kb = (item.sourceKbId ? data.kbs.find(k => k.id === item.sourceKbId) : undefined)
    ?? data.kbs.find(k => k.folders.some(f => f.docs.includes(item.sourceId)))
  if (reading.value) void stopReading()
  if (kb) void router.push({ path: `/kb/${kb.id}`, query: { doc: item.sourceId, ...findQuery } })
  else void router.push('/knowledge')
}
useSpeechBlockHighlight({
  containerRef: readerPage,
  sourceType: 'note',
  sourceId: () => (reading.value && readingNote.value ? readingNote.value.id : ''),
})
function toggleReadCurrentNote() {
  const note = readingNote.value
  if (!note) return
  if (speech.isReadingSource('note', note.id)) {
    speech.togglePlayPause()
    return
  }
  const bodyRoot = readerPage.value?.querySelector<HTMLElement>('.reader-body') ?? readerPage.value
  const segments = buildDocumentSpeechSegments(bodyRoot, displayedMarkdown(note), displayedTitle(note))
  speech.startQueue({
    sourceType: 'note',
    sourceId: note.id,
    sourceTitle: displayedTitle(note) || '随手小记',
    sourceRoute: '/notes',
    segments,
  })
}
const readerOriginalContent = ref<RichDocContent | null>(null)
const readerOriginal = ref<{ focusImageReference: (index: number) => boolean } | null>(null)
const readerImagesPanel = ref<{ locate: (index: number) => void } | null>(null)
const readerActiveImage = ref<number | null>(null)
const readerImages = computed(() => {
  const content = originalsOpen.value ? readerOriginalContent.value : readingNote.value ? displayedContent(readingNote.value) : null
  return content ? withThinkingImage(notePreviewImages(content), originalsOpen.value ? '' : readingNote.value?.id ?? '') : []
})
watch([readingId, originalsOpen, () => JSON.stringify(readerImages.value)], () => { readerActiveImage.value = null })
watch([readingId, originalsOpen], () => { readerOriginalContent.value = null })
async function locateReadingImage(index: number) {
  if (!readerImages.value[index - 1]) return
  readerRestorePending = false
  readerActiveImage.value = index
  await nextTick()
  readerImagesPanel.value?.locate(index)
}
async function returnToImageReference(index: number) {
  readerRestorePending = false
  readerActiveImage.value = index
  await nextTick()
  if (originalsOpen.value) readerOriginal.value?.focusImageReference(index)
  else if (readerEditing.value) readingComposer.value?.focusImageReference(index)
  else readerEditor.value?.focusImageReference(index)
}
const readerCopyBusy = ref(false)
const readerCopyStatus = ref('')
let readerCopyRequest = 0
watch([reading, readingId, () => session.userId], () => {
  readerCopyRequest++
  readerCopyBusy.value = false
  readerCopyStatus.value = ''
}, { flush: 'sync' })
async function copyReadingNote(kind: 'share' | 'body') {
  const note = readingNote.value
  if (!note || readerCopyBusy.value || (kind === 'body' && originalsOpen.value)) return
  if (kind === 'share') { openNoteShare(note.id); return }
  const request = ++readerCopyRequest
  const trigger = document.activeElement instanceof HTMLElement ? document.activeElement : null
  readerCopyBusy.value = true
  readerCopyStatus.value = '正在复制…'
  const text = displayedMarkdown(note)
  const copied = await copyToClipboard(text)
  if (request !== readerCopyRequest) return
  readerCopyBusy.value = false
  readerCopyStatus.value = copied ? '正文已复制' : '复制失败，请重试或手动选中复制'
  await nextTick()
  if (request !== readerCopyRequest) return
  if (trigger?.isConnected && readerDialog.value?.contains(trigger)) trigger.focus({ preventScroll: true })
}
async function startReading(id?: string, event?: Event, mode?: 'side' | 'full') {
  clearCardClickTimer()
  if (reading.value) return
  const ids = matching.value.map(note => note.id)
  if (id && !ids.includes(id) && notes.value.some(note => note.id === id)) ids.unshift(id)
  if (!ids.length) return
  originalsOpen.value = false
  readerIds.value = ids
  readingId.value = id && ids.includes(id) ? id : ids.includes(readingId.value) ? readingId.value : ids[0]!
  readerTrigger = event?.currentTarget instanceof HTMLElement ? event.currentTarget : document.activeElement instanceof HTMLElement ? document.activeElement : null
  if (mode) readerMode.value = mode
  readerDirectoryOpen.value = false
  filterOpen.value = false
  reading.value = true
  readerRestorePending = true
  readerApp = document.getElementById('app')
  readerAppWasInert = readerApp?.inert ?? false
  if (readerApp) readerApp.inert = true
  readerBodyOverflow = document.body.style.overflow
  document.body.style.overflow = 'hidden'
  await nextTick()
  readerClose.value?.focus({ preventScroll: true })
  restoreReaderPosition()
}
function rememberReaderPosition() {
  if (readingId.value && readerPage.value) readerPositions.set(readerPositionKey(), readerPage.value.scrollTop)
}
function restoreReaderPosition() {
  if (!readerRestorePending || !readerPage.value) return
  const top = readerPositions.get(readerPositionKey()) ?? 0
  readerPage.value.scrollTop = top
  if (top === 0 || readerPage.value.scrollHeight > readerPage.value.clientHeight) readerRestorePending = false
}
async function changeReaderMode(mode: 'side' | 'full') {
  const page = readerPage.value
  const top = page?.getBoundingClientRect().top ?? 0
  const anchor = [...(page?.querySelectorAll<HTMLElement>('.reader-body p, .reader-body h1, .reader-body h2, .reader-body h3, .reader-body li, .reading-image-reference') ?? [])].find(el => el.getBoundingClientRect().bottom > top + 10)
  const offset = anchor ? anchor.getBoundingClientRect().top - top : 0
  readerMode.value = mode
  readerDirectoryOpen.value = false
  await nextTick()
  if (anchor?.isConnected && page) page.scrollTop += anchor.getBoundingClientRect().top - page.getBoundingClientRect().top - offset
  rememberReaderPosition()
}
async function selectReadingNote(id: string) {
  if (id === readingId.value) return
  if (guardReadingEdit(() => void selectReadingNote(id))) return
  if (!readerNotes.value.some(note => note.id === id)) return
  rememberReaderPosition()
  readingId.value = id
  closeReaderMore()
  readerMenuAnchor.value = null
  originalsOpen.value = false
  readerDirectoryOpen.value = false
  readerRestorePending = true
  await nextTick()
  restoreReaderPosition()
  readerClose.value?.focus({ preventScroll: true })
}
function restoreReaderBackground() {
  if (readerApp) readerApp.inert = readerAppWasInert
  readerApp = null
  document.body.style.overflow = readerBodyOverflow
}
async function stopReading() {
  if (!reading.value) return
  if (guardReadingEdit(() => void stopReading())) return
  closeDeleteConfirmation()
  rememberReaderPosition()
  readerWidths.stop()
  reading.value = false
  readerCompanionOpen.value = false
  readerDirectoryOpen.value = false
  restoreReaderBackground()
  await nextTick()
  if (readerTrigger?.isConnected) readerTrigger.focus({ preventScroll: true })
  else document.querySelector<HTMLElement>('.reader-toggle')?.focus({ preventScroll: true })
  readerTrigger = null
}
function closeReaderLayer() {
  if (readerMore.value?.open) { closeReaderMore(); readerMore.value?.querySelector<HTMLElement>('summary')?.focus(); return }
  if (readerCompanionOpen.value) { void closeReaderCompanion(); return }
  if (readerDirectoryOpen.value) {
    readerDirectoryOpen.value = false
    void nextTick(() => readerDialog.value?.querySelector<HTMLButtonElement>('.reader-directory-toggle')?.focus())
  } else void stopReading()
}
async function openReaderDirectory() {
  readerDirectoryOpen.value = true
  await nextTick()
  readerDialog.value?.querySelector<HTMLElement>('.reader-directory [aria-current="true"]')?.focus({ preventScroll: true })
}
function onReaderResize() {
  if (window.innerWidth > 650) readerDirectoryOpen.value = false
}
const readerDismiss = useOverlayDismiss(() => reading.value, closeReaderLayer)
useOverlayDismiss(() => !!previewImage.value, closeImage)
function trapReaderFocus(event: KeyboardEvent, container: HTMLElement | null) {
  if (event.key !== 'Tab' || !container) return
  const buttons = [...container.querySelectorAll<HTMLElement>('button:not(:disabled), a[href], input:not(:disabled), textarea, [contenteditable="true"], [tabindex="0"]')].filter(el => el.getClientRects().length && !el.closest('[inert]'))
  const first = buttons[0], last = buttons[buttons.length - 1]
  if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus() }
  else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus() }
}
watch(() => readerNotes.value.map(note => note.id), ids => {
  if (!reading.value || ids.includes(readingId.value)) return
  if (ids.length) void selectReadingNote(ids[0]!)
  else void stopReading()
})
let discoverySourceRequest = 0
watch(() => session.currentUser.id, () => { trashOpen.value = false; mediaCopyContent.value = null; previewImage.value = null; readerEditing.value = false; afterReadingEdit = undefined; readerCompanionOpen.value = false; discoverySourceRequest++; clearDiscoveryLegacyCache(); void stopReading(); readerPositions.clear(); readingId.value = ''; readerMode.value = 'side' })
async function openDiscoverySource(itemId: string, docId: string, event: Event) {
  const trigger = event.currentTarget instanceof HTMLElement ? event.currentTarget : null
  const member = session.currentUser.id, request = ++discoverySourceRequest
  try {
    const doc = await fetchDiscoverySource(itemId, docId)
    if (member !== session.currentUser.id || request !== discoverySourceRequest) return
    data.applyRemoteDoc(doc)
    await startReading(docId)
    if (member === session.currentUser.id && request === discoverySourceRequest) readerTrigger = trigger
  } catch { if (member === session.currentUser.id && request === discoverySourceRequest) toast('来源暂时无法打开，请重试', 'error') }
}
async function openCompanionSource(id: string, quote?: string, rev?: number) {
  const member = session.currentUser.id
  if (!(await data.ensureDocLoaded(id)) || member !== session.currentUser.id) return
  if (reading.value) await selectReadingNote(id)
  else await startReading(id)
  await nextTick()
  if (quote) await readerEditor.value?.focusSearch?.(quote)
  if (rev !== undefined && data.docById(id)?.rev !== rev) toast(`原文现已更新；这条回答引用的是 v${rev}，请对照查看`)
}
function moveReader(delta: number) {
  if (!readerNotes.value.length) return
  const index = Math.min(readerNotes.value.length - 1, Math.max(0, readingIndex.value + delta))
  void selectReadingNote(readerNotes.value[index]!.id)
}
function onReaderKeydown(event: KeyboardEvent) {
  if (event.target instanceof Element && event.target.closest('.wao-context-menu, .reader-more')) return
  if (event.defaultPrevented || event.isComposing || readerEditing.value || confirmingDeleteId.value || collectNote.value) return
  if (!reading.value || previewImage.value || !readerDismiss.isTopmost()) return
  trapReaderFocus(event, readerDialog.value)
  const target = event.target
  if (target instanceof HTMLElement && target.closest('input, textarea, select, [contenteditable="true"]')) return
  if (event.key === 'Escape') { event.preventDefault(); closeReaderLayer(); return }
  if (event.key === 'ArrowRight') { event.preventDefault(); moveReader(1); return }
  if (event.key === 'ArrowLeft') { event.preventDefault(); moveReader(-1); return }
  if (event.key === ' ' && target instanceof HTMLElement && target.closest('button, a')) return
  if (['ArrowDown', 'PageDown', ' '].includes(event.key)) {
    event.preventDefault()
    readerPage.value?.scrollBy({ top: Math.max(96, readerPage.value.clientHeight * (event.key === 'ArrowDown' ? .35 : .82)), behavior: 'smooth' })
    return
  }
  if (['ArrowUp', 'PageUp'].includes(event.key)) {
    event.preventDefault()
    readerPage.value?.scrollBy({ top: -Math.max(96, readerPage.value.clientHeight * (event.key === 'ArrowUp' ? .35 : .82)), behavior: 'smooth' })
    return
  }
  if (event.key === 'Home') { event.preventDefault(); void selectReadingNote(readerNotes.value[0]!.id) }
  if (event.key === 'End') { event.preventDefault(); void selectReadingNote(readerNotes.value[readerNotes.value.length - 1]!.id) }
}
const showBackToTop = ref(false)
const loadMoreButton = ref<HTMLButtonElement | null>(null)
let loadMoreObserver: IntersectionObserver | undefined
function loadMoreNotes() {
  if (matching.value.length > limit.value) limit.value += PAGE_SIZE
}
function maybeAutoLoadMore() {
  if (discoveryMode.value !== 'notes' || matching.value.length <= limit.value) return
  const list = notesList.value
  if (list && list.scrollHeight > list.clientHeight + 1) {
    if (list.scrollTop + list.clientHeight >= list.scrollHeight - 280) loadMoreNotes()
    return
  }
  if (window.innerHeight && document.documentElement.scrollHeight > window.innerHeight + 1
    && window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 280) {
    loadMoreNotes()
  }
}
function syncLoadMoreObserver() {
  loadMoreObserver?.disconnect()
  loadMoreObserver = undefined
  if (typeof IntersectionObserver === 'undefined' || !loadMoreButton.value) return
  const list = notesList.value
  const root = list && list.scrollHeight > list.clientHeight + 1 ? list : null
  loadMoreObserver = new IntersectionObserver(entries => {
    if (entries.some(entry => entry.isIntersecting)) loadMoreNotes()
  }, { root, rootMargin: '280px 0px' })
  loadMoreObserver.observe(loadMoreButton.value)
}
function onNotesScroll() {
  showBackToTop.value = window.scrollY > 480 || (notesList.value?.scrollTop ?? 0) > 480
  maybeAutoLoadMore()
}
function backToTop() {
  const behavior: ScrollBehavior = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth'
  if ((notesList.value?.scrollHeight ?? 0) > (notesList.value?.clientHeight ?? 0) + 1) notesList.value?.scrollTo({ top: 0, behavior })
  else window.scrollTo({ top: 0, behavior })
}
const refreshError = ref('')
const refreshing = ref(false)
const notes = computed(() => {
  const ids = new Set(data.kbs.filter(kb => kb.notes).map(kb => kb.id))
  if (desktopHost()?.previewRows && data.loadStates.knowledge !== 'loaded') ids.add('kb-notes')
  const pinned = new Set(pinnedIds.value)
  const field = sort.value === 'createdDesc' ? 'created' : 'updated'
  const direction = sort.value === 'updatedAsc' ? 1 : -1
  return Object.values(data.docs).filter(doc => !!session.currentUser.id && doc.author === session.currentUser.id
    && ids.has(doc.kbId ?? '') && !data.isDocArchived(doc.id))
    .map(doc => ({ doc, pinned: Number(pinned.has(doc.id)), time: Date.parse(doc[field]) || Date.parse(doc.created) || 0 }))
    .sort((a, b) => b.pinned - a.pinned || direction * (a.time - b.time) || b.doc.id.localeCompare(a.doc.id))
    .map(row => row.doc)
})
const todayShanghaiDay = computed(() => shanghaiDateKey(now.value))
const todayCharacters = computed(() => noteCharactersCreatedOn(
  notes.value, session.currentUser.id, todayShanghaiDay.value,
))
const todayCountError = computed(() => data.loadErrors.docs || data.loadErrors.knowledge)
const nativePending = computed(() => !!desktopHost()?.previewRows &&
  [data.loadStates.docs, data.loadStates.knowledge].some(state => state === 'loading' || state === 'idle'))
const showingPreview = computed(() => nativePending.value && notes.value.length > 0)
const todayCountLoading = computed(() => !notes.value.length && !todayCountError.value
  && (['idle', 'loading'].includes(data.loadStates.docs) || ['idle', 'loading'].includes(data.loadStates.knowledge)))
const tagCounts = computed(() => {
  const counts = new Map<string | null, number>()
  for (const doc of notes.value) {
    const tags = displayedTags(doc)
    for (const tag of tags.length ? tags : [null]) counts.set(tag, (counts.get(tag) ?? 0) + 1)
  }
  return counts
})
function compareTagsByCount(a: string, b: string) {
  return (tagCounts.value.get(b) ?? 0) - (tagCounts.value.get(a) ?? 0) || a.localeCompare(b, 'zh-CN')
}
const availableTags = computed(() => [...new Set([...tagNames.value, ...notes.value.flatMap(note => note.tags ?? [])])].sort(compareTagsByCount))
const filterTags = computed(() => {
  const tags = new Set(tagCounts.value.keys())
  if (selectedTag.value) tags.add(selectedTag.value)
  return [...[...tags].filter((tag): tag is string => !!tag).sort(compareTagsByCount), null]
})
function toggleTagFilter(tag: string | null) {
  selectedTag.value = selectedTag.value === tag ? '' : tag
}
function cardTime(value: string) {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value
  const day = date.toDateString() === new Date(now.value).toDateString() ? '今天' : date.toLocaleDateString('zh-CN')
  return day + ' ' + date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false })
}
const matching = computed(() => {
  const needle = query.value.trim().toLocaleLowerCase()
  return notes.value.filter(doc => (selectedTag.value === null ? !displayedTags(doc).length : !selectedTag.value || displayedTags(doc).includes(selectedTag.value))
    && (showSystemArticles.value || !doc.systemGenerated)
    && (imageFilter.value === 'all' || (cardImages(doc).length > 0) === (imageFilter.value === 'yes'))
    && inTimeRange(doc.updated, timeFilter.value)
    && (!needle || `${displayedTitle(doc)}\n${noteText(doc)}\n${displayedTags(doc).join(' ')}`.toLocaleLowerCase().includes(needle)))
})
watch(notes, values => noteTextCache.retain(new Set(values.map(note => note.id))))
watch(() => session.currentUser.id, () => { noteTextCache.clear(); locatedSavedId.value = '' })
const focusSummaries = computed(() => new Map(visible.value.map(note => [note.id,
  !noteDrafts.value[note.id] && !query.value && !displayedContent(note).document && !cardImages(note).length
    ? focusNoteSummary(displayedTitle(note), displayedTags(note), displayedMarkdown(note)) : null])))
const compactFocusBodies = computed(() => new Map([...focusSummaries.value].map(([id, summary]) => [id, summary ? renderMarkdown(summary.body) : ''])))
function inTimeRange(value: string, range: typeof timeFilter.value) {
  if (range === 'all') return true
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return range === 'earlier'
  const today = new Date(); today.setHours(0, 0, 0, 0)
  const yesterday = new Date(today); yesterday.setDate(yesterday.getDate() - 1)
  return range === 'today' ? date >= today : range === 'yesterday' ? date >= yesterday && date < today : date < yesterday
}
function displayedMarkdown(note: Doc) { return displayedContent(note).markdown }
function withThinkingImage(images: NotePreviewImage[], id: string): NotePreviewImage[] {
  const result = serverWorkflows.value[id]?.thinkingImage
  return result ? [...images, { src: result.imageUrl, alt: `思考图 · ${result.title}`, derived: true, sourceRev: result.sourceRev, current: result.current, outline: result.outline, questions: result.questions }] : images
}
async function continueThinking(text: string) {
  openReaderCompanion(); await nextTick(); await companion.value?.seedThinkingQuestion(text)
}
function cardImages(note: Doc): NotePreviewImage[] {
  return withThinkingImage(notePreviewImages(displayedContent(note)), note.id)
}
function isAiCoverImage(image: NotePreviewImage) {
  return image.alt === '文章总览图' || image.alt === 'AI 自动生成配图' || !!image.derived
}
function cardCoverImages(note: Doc): NotePreviewImage[] {
  return (notePreviews.value.get(note.id) ?? []).filter(isAiCoverImage)
}
function stageIcon(stage: 'title' | 'image' | 'polish' | 'tags' | 'thinking') { return { title: 'ri-text', image: 'ri-image-line', polish: 'ri-magic-line', tags: 'ri-price-tag-3-line', thinking: 'ri-lightbulb-line' }[stage] }
function stageLabel(stage: 'title' | 'image' | 'polish' | 'tags' | 'thinking') { return { title: '标题', image: '配图', polish: '润色', tags: '标签', thinking: '思考图' }[stage] }
function workflowProgress(id: string) {
  const server = serverWorkflows.value[id]
  if (!server) return noteEnrichmentProgress[id]
  const state = (value: NoteAiWorkflowStatus['title']) => value.toLowerCase() as 'pending' | 'running' | 'done' | 'failed' | 'skipped'
  const local = noteEnrichmentProgress[id]
  const combined = { title: state(server.title), image: state(server.image), polish: state(server.polish), tags: server.tags ? state(server.tags) : local?.tags ?? 'skipped', thinking: server.thinking ? state(server.thinking) : 'skipped' }
  return combined
}
function progressVisible(id: string) {
  const steps = workflowProgress(id)
  return !!steps && Object.values(steps).some(value => value === 'running' || value === 'pending' || value === 'failed') || /失败|超时|未完成/.test(noteEnrichmentStatus[id] || '')
}
function stageStatus(id: string, stage: typeof panelStages[number]) {
  const value = workflowProgress(id)?.[stage]
  if (value === 'done') return '已完成'
  if (value === 'failed') return '重试'
  if (value === 'running') return '处理中'
  if (serverWorkflows.value[id]?.[stage] === 'PENDING') return '排队中'
  return '生成'
}

function stageDisabled(id: string, stage: 'title' | 'image' | 'polish' | 'tags' | 'thinking') {
  return retryingEnrichment.value.includes(id) || workflowProgress(id)?.[stage] === 'running'
    || !!serverWorkflows.value[id] && ['PENDING', 'RUNNING'].includes(serverWorkflows.value[id]![stage] ?? '')
}
function stageActionText(id: string, stage: 'title' | 'image' | 'polish' | 'tags' | 'thinking') {
  const detail = serverWorkflows.value[id]?.stages?.[stage]
  if (detail?.message) return detail.message + (stageDisabled(id, stage) ? '' : '；点击手动执行一次')
  const value = workflowProgress(id)?.[stage]
  if (value === 'done') return '已完成，点击重新生成'
  if (value === 'running') return '正在处理'
  if (value === 'failed') return '失败，点击重试'
  if (serverWorkflows.value[id] && ['PENDING', 'RUNNING'].includes(serverWorkflows.value[id]![stage] ?? '')) return '等待后台处理'
  return '未生成，点击开始'
}
function serverFailed(id: string) {
  const server = serverWorkflows.value[id]
  return !!server && (server.title === 'FAILED' || server.image === 'FAILED' || server.polish === 'FAILED' || server.tags === 'FAILED' || server.thinking === 'FAILED')
}
function workflowMessage(id: string) {
  const server = serverWorkflows.value[id]
  if (!server) return noteAiRecoveryMessage(noteEnrichmentStatus[id])
  if (server.message) return noteAiRecoveryMessage(server.message)
  if (['PENDING', 'RUNNING'].some(status => Object.values(server).includes(status))) return '后台自动整理中，关闭页面后仍会继续'
  return noteAiRecoveryMessage(noteEnrichmentStatus[id])
}
function hasPendingNoteDraft(note: Doc) {
  const key = `wao-note-edit-v1:${session.currentUser.id}:${note.id}`
  try {
    const raw = readNoteDraft(key)
    if (raw === null) return false
    const draft = JSON.parse(raw) as { id?: string; text?: string; content?: Doc['content']; tags?: string[]; generatedTitle?: string; autoPolishDisabled?: boolean; polishOnly?: boolean }
    const saved = resolvedRichContent(note)
    // 旧浏览器留下的草稿若与服务端完全一致，不应永久挡住失败任务重试。
    if ('sketch' in draft && draft.sketch) return true
    const sameBody = draft.text === saved.markdown
        && JSON.stringify(draft.content?.document ?? null) === JSON.stringify(saved.document ?? null)
        && JSON.stringify(draft.tags ?? []) === JSON.stringify(note.tags ?? [])
        && (draft.generatedTitle || note.title) === note.title
    if (draft.id === note.id && (draft.polishOnly || sameBody)
        && (draft.autoPolishDisabled === undefined || draft.autoPolishDisabled === !!note.autoPolishDisabled)) {
      removeNoteDraft(key, raw)
      return false
    }
    return true
  } catch { return true /* 无法确认内容相同时保留草稿。 */ }
}
const chargingNote = ref('')
const aiStages = ['title', 'image', 'polish', 'tags'] as const
const panelStages = [...aiStages, 'thinking'] as const
watch(aiTarget, () => { chargingNote.value = '' })
watch(() => session.currentUser.id, () => {
  aiTarget.value = undefined
  addingTag.value = managingTags.value = false
  sourceTag.value = targetTag.value = newTag.value = ''
  tagError.value = tagManagementError.value = ''
})
function fourStageComplete(id: string, stage: typeof aiStages[number]) {
  if (workflowProgress(id)?.[stage] === 'done') return true
  const server = serverWorkflows.value[id]
  return server?.[stage] === 'SKIPPED' && ['EXISTING_IMAGE', 'MANUAL_TITLE', 'NO_MATCHING_TAGS'].includes(server.stages?.[stage]?.reasonCode ?? '')
}
function fourComplete(id: string) { return aiStages.every(stage => fourStageComplete(id, stage)) }
async function retryOrStart(note: Doc, stage?: 'title' | 'image' | 'polish' | 'tags' | 'thinking' | 'four') {
  const memberId = session.currentUser.id
  if (retryingEnrichment.value.includes(note.id)) return
  if (stage === 'four' && fourComplete(note.id)) { toast('四项已完成，无需重复执行'); return }
  retryingEnrichment.value = [...retryingEnrichment.value, note.id]
  try {
    const composer = noteComposers.get(note.id)
    if (!composer && hasPendingNoteDraft(note)) {
      await editNote(note.id)
      noteEnrichmentStatus[note.id] = '自动整理未完成：已打开本地草稿，请确认并保存后再次重试'
      return
    }
    if (composer?.dirty) {
      noteEnrichmentStatus[note.id] = '正在保存小记修改，再继续重试…'
      await composer.save()
      if (memberId !== session.currentUser.id || workflowDisposed) return
      if (composer.dirty) {
        noteEnrichmentStatus[note.id] = '自动整理未完成：小记修改尚未保存，请先处理保存提示后重试'
        return
      }
    }
    if (hasPendingNoteDraft(data.docById(note.id) ?? note)) {
      noteEnrichmentStatus[note.id] = '自动整理未完成：本地草稿尚未保存，请先在编辑卡片中保存后重试'
      return
    }
    if (stage === 'four') {
      let queued = 0
      for (const next of aiStages) {
        const fresh = (await fetchNoteAiWorkflows()).find(status => status.docId === note.id)
        if (memberId !== session.currentUser.id || workflowDisposed) return
        if (fresh) serverWorkflows.value[note.id] = fresh
        const state = workflowProgress(note.id)?.[next]
        if (fourStageComplete(note.id, next) || state === 'running' || fresh?.[next] === 'PENDING') continue
        const latest = await fetchDoc(note.id)
        if (memberId !== session.currentUser.id || workflowDisposed) return
        data.applyRemoteDoc(latest)
        const started = await startSavedNoteStage(note.id, next, latest.rev ?? 1, newPolishRequestId())
        if (memberId !== session.currentUser.id || workflowDisposed) return
        serverWorkflows.value[note.id] = started
        queued++
      }
      toast(queued ? `已接续 ${queued} 项未完成能力` : '已完成或正在处理中，无需重复执行')
      return
    }
    if (stage) {
      const latest = data.docById(note.id) ?? note
      const started = await startSavedNoteStage(note.id, stage, latest.rev ?? 1, newPolishRequestId())
      if (memberId !== session.currentUser.id || workflowDisposed) return
      serverWorkflows.value[note.id] = started
      return
    }
    noteEnrichmentStatus[note.id] = '正在重试未完成的自动整理…'
    const retried = await retryNoteAiWorkflow(note.id)
    if (memberId !== session.currentUser.id || workflowDisposed) return
    serverWorkflows.value[note.id] = retried
    noteEnrichmentStatus[note.id] = '后台已接续失败步骤，关闭页面后仍会继续'

  } catch (cause) {
    if (memberId !== session.currentUser.id || workflowDisposed) return
    const message = cause instanceof Error ? cause.message : 'AI 操作未完成，请重试'
    noteEnrichmentStatus[note.id] = message
    toast(message, 'ri-error-warning-line', { duration: 6000 })
  } finally {
    retryingEnrichment.value = retryingEnrichment.value.filter(id => id !== note.id)
    if (memberId === session.currentUser.id && !workflowDisposed) void loadServerWorkflows()
  }
}
function onStageClick(note: Doc, stage: 'title' | 'image' | 'polish' | 'tags' | 'thinking') {
  if (stageDisabled(note.id, stage)) return
  void retryOrStart(note, stage)
}
// 筛选、分页或远端刷新不能卸载正在输入的卡片，尤其是浏览器草稿写入失败时。
const retainedEdits = computed(() => notes.value.filter(note => (editingIds.value.includes(note.id) || searchFocus.value.id === note.id)
  && !matching.value.slice(0, limit.value).some(item => item.id === note.id)))
const visible = computed(() => {
  const list = [...matching.value.slice(0, limit.value), ...retainedEdits.value]
  const located = notes.value.find(note => note.id === locatedSavedId.value)
  return located ? [located, ...list.filter(note => note.id !== located.id)] : list
})
const notePreviews = computed(() => new Map(visible.value.map(note => [note.id, cardImages(note)])))
const visibleNoteBacklinks = computed(() => {
  const index = wikiBacklinkIndex.value
  const map = new Map<string, WikiBacklinkItem[]>()
  for (const note of visible.value) {
    const items = index.getBacklinks('note', note.id, note.backlinks)
    if (items.length) map.set(note.id, items)
  }
  return map
})
const masonryColumnCount = ref(props.gallery ? 2 : 1)
function updateMasonryColumnCount() {
  if (!props.gallery) { masonryColumnCount.value = 1; return }
  const width = notesList.value?.clientWidth ?? 0
  masonryColumnCount.value = !width || width > 760 ? 2 : 1
}
function estimateCardHeight(note: Doc) {
  const saved = latestNoteContent(note)
  const text = noteTextCache.text(note.id, saved).trim()
  const images = withThinkingImage(notePreviewImages(saved), note.id)
  const coverCount = images.filter(isAiCoverImage).length
  const inlineCount = images.length - coverCount
  const paragraphs = text ? text.split(/\n+/) : ['']
  let lines = 0
  for (const paragraph of paragraphs) lines += Math.max(1, Math.ceil(paragraph.length / 31))
  const textHeight = Math.min(NOTE_PREVIEW_BODY_MAX_HEIGHT, lines * 24 + Math.max(0, paragraphs.length - 1) * 7 + inlineCount * 160)
  const coverHeight = coverCount ? coverCount * 190 : 0
  const footerHeight = (note.tags?.length || lines * 24 + inlineCount * 160 > NOTE_PREVIEW_BODY_MAX_HEIGHT) ? 34 : 0
  return 74 + coverHeight + textHeight + footerHeight
}
const visibleColumns = computed<Doc[][]>(() => {
  if (!props.gallery || masonryColumnCount.value <= 1) return [visible.value]
  const columns: [Doc[], Doc[]] = [[], []]
  const heights: [number, number] = [310, 0]
  for (const note of visible.value) {
    const target: 0 | 1 = heights[0] <= heights[1] ? 0 : 1
    columns[target].push(note)
    heights[target] += estimateCardHeight(note) + 16
  }
  return columns
})
watch([visible, () => aiTarget.value && editingIds.value.includes(aiTarget.value.id)], () => {
  const id = aiTarget.value?.id
  if (id && (!visible.value.some(note => note.id === id) || editingIds.value.includes(id))) aiTarget.value = undefined
})
const loading = computed(() => !showingPreview.value && !refreshing.value && (['idle', 'loading'].includes(data.loadStates.docs) || ['idle', 'loading'].includes(data.loadStates.knowledge)))
const loadError = computed(() => refreshError.value || data.loadErrors.docs || data.loadErrors.knowledge)
let searchReturn: { top: number; windowTop: number; limit: number; expanded: string[] } | null = null
watch(query, async (value, previous) => {
  locatedSavedId.value = ''
  if (value && !previous) searchReturn = { top: notesList.value?.scrollTop ?? 0, windowTop: window.scrollY, limit: limit.value, expanded: [...expandedIds.value] }
  confirmingDeleteId.value = ''
  if (!value && searchReturn) {
    limit.value = searchReturn.limit; expandedIds.value = searchReturn.expanded
    searchFocus.value = { id: '', term: '' }
    const restore = searchReturn; searchReturn = null
    await nextTick()
    notesList.value?.scrollTo?.({ top: restore.top })
    if (window.scrollY !== restore.windowTop) window.scrollTo({ top: restore.windowTop })
  } else { limit.value = PAGE_SIZE; notesList.value?.scrollTo?.({ top: 0 }) }
})
watch([selectedTag, sort, imageFilter, timeFilter, showSystemArticles], () => {
  locatedSavedId.value = ''
  limit.value = PAGE_SIZE; confirmingDeleteId.value = ''
  notesList.value?.scrollTo?.({ top: 0 })
})
function computeNoteSearchHit(note: Doc) {
  const term = query.value
  const title = contentHit(displayedTitle(note), term)
  const body = contentHit(noteText(note), term)
  const tags = contentHit(displayedTags(note).join(' '), term)
  return title ? { ...title, field: '标题' } : body ? { ...body, field: '正文' } : tags ? { ...tags, field: '标签' } : null
}
const searchHits = computed(() => new Map(query.value ? visible.value.map(note => [note.id, computeNoteSearchHit(note)]) : []))
function noteSearchHit(note: Doc) { return searchHits.value.get(note.id) }
async function locateSearchNote(id: string, term: string, body = true) {
  if (!notes.value.some(note => note.id === id)) return
  searchFocus.value = { id, term: body ? term : '' }; searchRequest.value++
  if (!expandedIds.value.includes(id)) expandedIds.value.push(id)
  await nextTick()
  const card = Array.from(notesList.value?.querySelectorAll<HTMLElement>('[data-note-id]') ?? []).find(el => el.dataset.noteId === id)
  const reduced = typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
  card?.scrollIntoView?.({ behavior: reduced ? 'auto' : 'smooth', block: 'center' })
  if (body && term.trim()) {
    void scheduleNoteJumpHighlight(card, term)
  }
  if (!body) card?.focus({ preventScroll: true })
}
let lastSearchRoute = ''
useReleaseNoteExperience({
  loadState: () => data.loadStates.docs === 'loaded' && data.loadStates.knowledge === 'loaded' ? 'loaded' : 'loading',
  openSettings: () => { noteSettingsOpen.value = true },
  read: async () => {
    const note = matching.value[0] ?? notes.value[0]
    if (!note) return false
    await startReading(note.id)
    return true
  },
  ai: () => {
    const note = notes.value.find(item => item.author === session.currentUser.id)
    if (!note) return false
    selectCompanion(note.id)
    return true
  },
})
watch([() => route.query.findRequest, () => route.query.note, () => route.query.find, () => data.loadStates.docs, () => data.loadStates.knowledge], async () => {
  const id = typeof route.query.note === 'string' ? route.query.note : ''
  const term = typeof route.query.find === 'string' ? route.query.find : ''
  const key = `${id}:${term}:${route.query.findRequest ?? ''}`
  if (id && data.loadStates.docs === 'loaded' && data.loadStates.knowledge === 'loaded' && key !== lastSearchRoute) {
    lastSearchRoute = key
    const member = session.currentUser.id
    const loaded = await data.ensureDocLoaded(id)
    if (member !== session.currentUser.id || route.query.note !== id || lastSearchRoute !== key) return
    if (!loaded) { lastSearchRoute = ''; refreshError.value = data.docLoadErrors[id] || '小记读取失败，请重试'; return }
    await locateSearchNote(id, term, route.query.match !== 'title')
  }
}, { immediate: true })

async function onCreated(id: string) {
  companionNoteId.value = id
  companionExplicitId.value = ''
  void companion.value?.refresh()
  locatedSavedId.value = id
  discoveryMode.value = 'notes'
  highlighted.value = id
  await nextTick()
  if (notesList.value) notesList.value.scrollTop = 0
  void loadServerWorkflows()
}
function onEdited(sourceId: string, savedId: string) {
  delete noteDrafts.value[sourceId]
  closeEditing(sourceId)
  highlighted.value = savedId
  void loadServerWorkflows()
}
function timeLabel(value: string) {
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? value : new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'short' }).format(date)
}
async function reload() {
  if (refreshing.value) return
  refreshing.value = true
  refreshError.value = ''
  try {
    const [knowledge, docs] = await Promise.allSettled([fetchKbs(), data.refreshDocs()])
    if (knowledge.status === 'fulfilled') {
      data.kbs = knowledge.value
      data.loadStates.knowledge = 'loaded'
      delete data.loadErrors.knowledge
    } else {
      refreshError.value = '知识库读取失败，请重试'
    }
    if (docs.status === 'rejected' || !docs.value) refreshError.value ||= '小记读取失败，请重试'
  } finally {
    refreshing.value = false
  }
}
let tagsRequest = 0
async function loadTags() {
  const request = ++tagsRequest, member = session.currentUser.id
  tagsError.value = ''
  try { const names = await fetchNoteTags(); if (request === tagsRequest && member === session.currentUser.id) tagNames.value = names }
  catch { if (request === tagsRequest && member === session.currentUser.id) tagsError.value = '标签读取失败，可重试；正文和已选标签仍保留。' }
}
async function createTag() {
  if (creatingTag.value) return
  const name = newTag.value.trim(), member = session.userId
  if (!name || name.length > 32) { tagError.value = '请输入 1–32 个字符的标签名称'; return }
  creatingTag.value = true
  tagError.value = ''
  try {
    if (!data.apiLive) throw new Error('服务尚未连接，请稍后重试')
    const saved = await apiCreateNoteTag(name)
    if (member !== session.userId) return
    tagNames.value = [...new Set([...tagNames.value, saved])]
    newTag.value = ''
    addingTag.value = false
  } catch (cause) { tagError.value = cause instanceof Error ? cause.message : '标签保存失败，请重试' }
  finally { creatingTag.value = false }
}
let notesListResizeObserver: ResizeObserver | undefined
onMounted(() => {
  if (typeof ResizeObserver !== 'undefined') {
    notePreviewResizeObserver = new ResizeObserver(entries => {
      for (const entry of entries) {
        const id = notePreviewBodyIds.get(entry.target as HTMLElement)
        if (id) resizedNotes.add(id)
      }
      // 收起长文会改变被观察的正文高度，把读写合到下一帧，避免观察器反复触发。
      if (!previewFrame) previewFrame = requestAnimationFrame(() => {
        previewFrame = 0
        for (const id of resizedNotes) measureNotePreview(id)
        resizedNotes.clear()
      })
    })
    for (const body of notePreviewBodies.values()) notePreviewResizeObserver.observe(body)
    if (props.gallery && notesList.value) {
      notesListResizeObserver = new ResizeObserver(updateMasonryColumnCount)
      notesListResizeObserver.observe(notesList.value)
    }
  }
  updateMasonryColumnCount()
  window.addEventListener('resize', updateMasonryColumnCount)
  window.addEventListener('resize', measureAllNotePreviews)
  window.addEventListener('resize', onReaderResize)
  window.addEventListener('resize', positionDeleteConfirmation)
  document.addEventListener('scroll', positionDeleteConfirmation, true)
  window.addEventListener('pointerdown', onOutsideDeleteConfirmation)
  window.addEventListener('keydown', onDeleteConfirmationKeydown)
  void data.ensureDocsLoaded()
  void loadTags()
  window.addEventListener('scroll', onNotesScroll, { passive: true })
  syncLoadMoreObserver()
})
watch([loadMoreButton, limit], () => void nextTick(syncLoadMoreObserver))
onMounted(() => { void initializeNoteWorkflow(session.currentUser.id); void loadServerWorkflows(); document.addEventListener('visibilitychange', onWorkflowVisibility); window.addEventListener('blur', onWorkflowBlur); window.addEventListener('focus', onWorkflowFocus); window.addEventListener('pointerdown', onOutsideReaderMore); window.addEventListener('keydown', onReaderKeydown) })
onBeforeUnmount(() => { workflowDisposed = true; workflowGeneration++; pinsRequest++; document.removeEventListener('visibilitychange', onWorkflowVisibility); window.removeEventListener('blur', onWorkflowBlur); window.removeEventListener('focus', onWorkflowFocus) })
onBeforeUnmount(() => { backlinkJumpSeq++; clearBacklinkJumpHighlight(); if (reading.value) restoreReaderBackground(); clearCardClickTimer(); notePreviewResizeObserver?.disconnect(); notesListResizeObserver?.disconnect(); loadMoreObserver?.disconnect(); if (previewFrame) cancelAnimationFrame(previewFrame); window.removeEventListener('resize', updateMasonryColumnCount); window.removeEventListener('resize', measureAllNotePreviews); window.removeEventListener('resize', onReaderResize); window.removeEventListener('resize', positionDeleteConfirmation); document.removeEventListener('scroll', positionDeleteConfirmation, true); window.removeEventListener('pointerdown', onOutsideDeleteConfirmation); window.removeEventListener('keydown', onDeleteConfirmationKeydown); if (workflowTimer) { clearTimeout(workflowTimer); workflowTimer = undefined } window.removeEventListener('pointerdown', onOutsideReaderMore); window.removeEventListener('keydown', onReaderKeydown); window.removeEventListener('scroll', onNotesScroll) })
watch(() => session.currentUser.id, memberId => {
  workflowSnapshotLoaded = false
  serverWorkflows.value = {}
  pinsRequest++
  pinnedIds.value = []
  pinsReady.value = false
  pinError.value = ''
  tagNames.value = []
  shareNoteId.value = chatNoteId.value = ''
  sourceTag.value = targetTag.value = newTag.value = ''
  addingTag.value = managingTags.value = false
  tagError.value = tagsError.value = tagManagementError.value = ''
  if (memberId) { void data.ensureDocsLoaded(); void loadTags(); void loadTagColors(); void loadPins() }
  void initializeNoteWorkflow(memberId)
  void loadServerWorkflows()
})
const checkedDraftNoteIds = new Set<string>()
watch([() => session.currentUser.id, notes], ([memberId, values], previous) => {
  if (previous?.[0] !== memberId) {
    noteDrafts.value = {}
    checkedDraftNoteIds.clear()
  }
  const activeIds = new Set<string>()
  for (const note of values) {
    activeIds.add(note.id)
    if (editingIds.value.includes(note.id) || checkedDraftNoteIds.has(note.id)) continue
    checkedDraftNoteIds.add(note.id)
    try {
      const draft = JSON.parse(readNoteDraft(`wao-note-edit-v1:${memberId}:${note.id}`) || 'null')
      if (draft?.id === note.id && typeof draft.text === 'string' && !draft.polishOnly) {
        noteDrafts.value[note.id] = {
          content: draft.content?.markdown === draft.text ? draft.content : { version: 1, document: null, markdown: draft.text },
          title: typeof draft.generatedTitle === 'string' && draft.generatedTitle !== draft.baseNote?.title ? draft.generatedTitle : undefined,
          tags: Array.isArray(draft.tags) && JSON.stringify(draft.tags) !== JSON.stringify(draft.baseNote?.tags) ? draft.tags : undefined,
        }
      }
    } catch { /* 无有效草稿时使用服务器正文。 */ }
  }
  for (const cachedId of checkedDraftNoteIds) {
    if (!activeIds.has(cachedId)) checkedDraftNoteIds.delete(cachedId)
  }
}, { immediate: true })
const discoveryMode = ref<'notes' | 'saved' | 'legacy'>('notes')
function selectDiscoveryMode(mode: 'notes' | 'saved' | 'legacy') { discoveryMode.value = mode; filterOpen.value = false }
watch(() => session.currentUser.id, () => { discoveryMode.value = 'notes' })
onMounted(() => { void loadPins(); void loadTagColors() })
</script>

<template>
  <main class="notes-page" :class="{ gallery, 'unified-tabs': unifiedTabs, 'wao-page-frame': !gallery }" @contextmenu="openImageMenu">
    <NoteVisualRecap v-if="visualRecapNote" :key="`${session.currentUser.id}:${visualRecapNote.id}`" :note-id="visualRecapNote.id" :rev="visualRecapNote.rev ?? 0" :blocked="hasPendingNoteDraft(visualRecapNote)" @close="visualRecapId = ''" />
    <ImageCopyMenu v-if="imageMenu" v-bind="imageMenu" @close="imageMenu = null" />
    <NoteMediaCopyDialog v-if="mediaCopyContent" :content="mediaCopyContent" @close="mediaCopyContent = null" />
    <ChatShareDialog v-if="chatNoteId" :key="chatNoteId" :source="{ kind: 'note', id: chatNoteId }" @close="chatNoteId = ''" />
    <NoteShareDialog v-if="shareNoteId" :key="shareNoteId" :note-id="shareNoteId" :title="data.docs[shareNoteId]?.title" :can-chat="data.docs[shareNoteId]?.author === session.currentUser.id" @chat="chatNoteId = shareNoteId; shareNoteId = ''" @close="shareNoteId = ''" />
    <KnowledgeTrashDialog v-if="trashOpen" :key="session.currentUser.id" :kb-name="data.kbs.find(kb => kb.id === 'kb-notes')?.name || '小记'" @close="trashOpen = false" @restored="reload" />
    <KnowledgeCollectDialog v-if="collectNote" :source="{ kind: 'note', note: collectNote }" @close="collectNote = undefined" />
    <SettingsDialogShell v-if="gallery && writingOpen" title="新建小记" width="680px" height="auto" @close="writingOpen = false">
      <NoteComposer ref="newComposer" sketch-enabled autofocus :loading="loading" :tag-options="availableTags" :tag-counts="tagCounts"
        @tag-created="tagNames = [...new Set([...tagNames, $event])]" @saved="writingOpen = false; onCreated($event)" @close="writingOpen = false" />
    </SettingsDialogShell>
    <div ref="workspace" class="notes-workspace" :inert="readerCompanionOpen ? true : undefined" :style="writingStyle" :class="{ 'writing-collapsed': !writingOpen, resizing }">
      <header v-if="!unifiedTabs" class="page-heading" data-tauri-drag-region="deep"><div class="heading-title"><h1>小记</h1><span v-if="todayCountError" class="daily-note-count error" role="alert"><i class="ri-error-warning-line" aria-hidden="true"></i>今日统计读取失败 <button type="button" @click="reload">重试</button></span><span v-else-if="!todayCountLoading" class="daily-note-count" title="今日新建小记的正文字符数，不含空白、格式标记和图片"><i class="ri-quill-pen-line" aria-hidden="true"></i><span class="daily-count-label">今日写字 </span>{{ todayCharacters.toLocaleString('zh-CN') }} 字</span><button v-if="gallery" class="writing-toggle" type="button" aria-label="新建小记" title="新建小记" @click="ui.openModal('note')"><i class="ri-quill-pen-line" aria-hidden="true" /></button><button v-else class="writing-toggle writing-region-toggle" type="button" :aria-label="writingOpen ? '收起记录区' : '展开记录区 · 继续写'" :title="writingOpen ? '收起记录区' : '展开记录区 · 继续写'" :aria-expanded="writingOpen" aria-controls="notes-writing-pane" @click="writingOpen = !writingOpen"><i :class="writingOpen ? 'ri-layout-left-line' : 'ri-quill-pen-line'" aria-hidden="true"></i></button><div ref="pageActionsControl" class="notes-page-actions"><button ref="pageActionsButton" type="button" aria-label="小记更多操作" aria-haspopup="true" :aria-expanded="pageActionsOpen" aria-controls="notes-page-actions" @click="pageActionsOpen = !pageActionsOpen"><i class="ri-more-line" aria-hidden="true"></i></button><div v-show="pageActionsOpen" id="notes-page-actions" class="notes-page-actions-panel" data-tauri-drag-region="false" role="group" aria-label="小记更多操作"><button class="reader-toggle" type="button" aria-label="阅读模式" :disabled="!matching.length" @click="closePageActions(); startReading()"><i class="ri-book-open-line"></i>阅读模式</button>
          <button class="refresh" :disabled="loading || refreshing" :aria-busy="loading || refreshing" aria-label="刷新小记清单" @click="reload"><i :class="loading || refreshing ? 'ri-loader-4-line spin' : 'ri-refresh-line'"></i>{{ refreshing ? '刷新中…' : '刷新清单' }}</button>
          <button type="button" aria-label="小记设置" @click="choosePageAction('settings')"><i class="ri-settings-3-line" aria-hidden="true"></i>小记设置</button><button type="button" aria-label="小记回收站" @click="choosePageAction('trash')"><i class="ri-delete-bin-line" aria-hidden="true"></i>回收站</button></div></div></div></header>
      <aside v-if="!gallery" v-show="writingOpen" id="notes-writing-pane" class="writing-pane" aria-label="新建小记区">
        <NoteComposer writing-pane sketch-enabled ref="newComposer" :key="`${session.currentUser.id}:new`" :focus-request="writingFocusRequest" :loading="loading" :tag-options="availableTags" :tag-counts="tagCounts" @tag-created="tagNames = [...new Set([...tagNames, $event])]" @saved="onCreated" />
        <div class="height-resizer" role="separator" tabindex="0" aria-orientation="horizontal" aria-label="调整记录区高度"
          aria-controls="notes-writing-pane" :aria-valuenow="heightPercentage" :aria-valuemin="minHeight" aria-valuemax="100"
          :aria-valuetext="`记录区高度 ${heightPercentage}%`" title="拖动调整高度，双击恢复默认高度，上下方向键微调"
          @pointerdown="startWritingResize($event, true)" @keydown="heightKeydown" @dblclick="setHeight(100)"><span /></div>
      </aside>
      <div v-if="!gallery" v-show="writingOpen" class="writing-resizer" role="separator" tabindex="0" aria-label="调整记录区宽度" aria-orientation="vertical" aria-controls="notes-writing-pane" :aria-valuenow="writingPercentage" aria-valuemin="25" aria-valuemax="60" :aria-valuetext="`记录区宽度 ${writingPercentage}%`" title="拖拽调整宽度，双击恢复默认宽度；方向键微调" @pointerdown="startWritingResize" @keydown="resizeWritingByKey" @dblclick="resetWritingWidth"><span aria-hidden="true"></span></div>
      <section v-scroll-indicator ref="notesList" class="notes-list" aria-label="小记清单" :aria-busy="loading || refreshing" @scroll.passive="onNotesScroll">
        <div class="notes-list-controls" :class="{ 'search-active': searchOpen || !!query }">
          <div v-if="gallery && discoveryMode === 'notes' && notes.length" class="tags-toolbar" role="group" aria-label="按标签筛选">
            <div class="tag-filter-scroll">
              <button v-for="tag in filterTags" :key="tag ?? ''" type="button" class="tag-filter" :aria-pressed="tag === selectedTag" @click="toggleTagFilter(tag)" @contextmenu="tag && filterTagMenu?.open($event, tag)" @keydown="tag && filterTagMenu?.open($event, tag)">
                <TaskLabelChip v-if="tag" :tag="tag" :count="tagCounts.get(tag) ?? 0" />
                <span v-else class="tag-filter-untagged"><span>无标签</span><small class="tag-filter-count">{{ tagCounts.get(null) ?? 0 }}</small></span>
              </button>
            </div>
            <button class="tag-manage-trigger" aria-label="管理小记标签" title="管理标签" @click="filterOpen = true; toggleTagForm('manage', true)"><i class="ri-price-tag-3-line" /></button>
          </div>
          <div class="list-toolbar">
            <button ref="searchButton" type="button" title="搜索小记" aria-label="搜索小记" :aria-expanded="searchOpen || !!query" @click="query ? searchField?.select() : toggleSearch()"><i class="ri-search-line" /></button>
            <label v-show="searchOpen || query" class="search"><input ref="searchField" v-model="query" @keydown.esc.stop="query = ''; searchOpen = true; toggleSearch()" type="search" placeholder="搜索内容或标签" aria-label="搜索小记内容"><button v-if="query" type="button" aria-label="清除小记查找" @click="query = ''">清除</button></label>
            <div class="filter-control">
              <button ref="filterButton" aria-haspopup="dialog" class="filter-toggle" type="button" title="筛选" aria-label="筛选小记" :aria-expanded="filterOpen" aria-controls="note-filter-panel" @click="filterOpen = !filterOpen"><i class="ri-filter-3-line"></i><span v-if="activeFilterCount" class="filter-count">{{ activeFilterCount }}</span></button>
              <WaoPopover v-if="filterOpen && filterButton" id="note-filter-panel" :anchor="filterButton" width="420px" class="filter-panel" aria-label="小记筛选与排序" @close="filterOpen = false">
                <div class="filter-group system-filter"><strong>系统文章</strong><button type="button" class="system-visibility" role="switch" aria-label="显示系统文章" :aria-checked="showSystemArticles" @click="showSystemArticles = !showSystemArticles"><span>显示系统文章</span><span class="system-switch-track" aria-hidden="true"></span></button></div>
                <div class="filter-group filter-group-tags"><strong>标签</strong><div class="filter-options filter-tag-options"><button type="button" class="filter-tag-pill" :aria-pressed="selectedTag === ''" @click="selectedTag = ''">全部</button><button type="button" class="filter-tag-pill" :aria-pressed="selectedTag === null" @click="selectedTag = null">无标签</button><button v-for="tag in availableTags" :key="tag" type="button" :aria-pressed="selectedTag === tag" class="tag-option" @click="selectedTag = tag"><TaskLabelChip :tag="tag" /></button></div></div>
                <div class="filter-group"><strong>图片</strong><div class="filter-options"><button v-for="option in [{ value: 'all', label: '全部' }, { value: 'yes', label: '有图' }, { value: 'no', label: '无图' }]" :key="option.value" type="button" :aria-pressed="imageFilter === option.value" @click="imageFilter = option.value as typeof imageFilter">{{ option.label }}</button></div></div>
                <div class="filter-group"><strong>更新时间</strong><div class="filter-options"><button v-for="option in [{ value: 'all', label: '不限' }, { value: 'today', label: '今天' }, { value: 'yesterday', label: '昨天' }, { value: 'earlier', label: '以前' }]" :key="option.value" type="button" :aria-pressed="timeFilter === option.value" @click="timeFilter = option.value as typeof timeFilter">{{ option.label }}</button></div></div>
                <div class="filter-group"><strong>排序</strong><WaoSelect v-model="sort" size="compact" :options="[{ value: 'updatedDesc', label: '最近更新' }, { value: 'createdDesc', label: '最近创建' }, { value: 'updatedAsc', label: '最早更新' }]" aria-label="小记排序" /></div>
                <div class="filter-group"><strong>查看</strong><div class="filter-options"><button type="button" :aria-pressed="discoveryMode === 'notes'" @click="selectDiscoveryMode('notes')">小记</button><button type="button" :aria-pressed="discoveryMode === 'saved'" @click="selectDiscoveryMode('saved')">已收藏的发现</button><button type="button" :aria-pressed="discoveryMode === 'legacy'" @click="selectDiscoveryMode('legacy')">旧版生成内容</button></div></div>
                <div class="filter-footer"><button type="button" :aria-expanded="addingTag" @click="toggleTagForm('add')"><i class="ri-add-line" aria-hidden="true" />新增标签</button><button type="button" :aria-expanded="managingTags" @click="toggleTagForm('manage')"><i class="ri-price-tag-3-line" aria-hidden="true" />管理标签</button><button type="button" class="filter-reset" @click="resetFilters">清除筛选</button></div>
                <div v-if="managingTags" class="new-tag-form tag-manage-panel" aria-label="标签管理">
                  <div class="tag-manage-row">
                    <WaoSelect v-model="sourceTag" size="compact" placeholder="选择标签" :options="[{ value: '', label: '选择标签' }, ...availableTags.map(tag => ({ value: tag, label: tag }))]" aria-label="待处理标签" :disabled="tagSaving" />
                    <button type="button" class="tag-delete-btn" :disabled="tagSaving || !sourceTag" @click="manageTag(false)">删除标签（保留文章）</button>
                  </div>
                  <div class="tag-manage-row">
                    <WaoSelect v-model="targetTag" size="compact" placeholder="合并到…" :options="[{ value: '', label: '合并到…' }, ...availableTags.filter(item => item !== sourceTag).map(tag => ({ value: tag, label: tag }))]" aria-label="合并到标签" :disabled="tagSaving" />
                    <button type="button" class="tag-primary-btn" :disabled="tagSaving || !sourceTag || !targetTag || sourceTag === targetTag" @click="manageTag(true)">{{ tagSaving ? '保存中…' : '合并标签' }}</button>
                  </div>
                  <span v-if="tagManagementError" class="error" role="alert">{{ tagManagementError }}</span>
                </div>
                <form v-if="addingTag" class="new-tag-form tag-add-panel" @submit.prevent="createTag">
                  <input ref="tagNameField" v-model="newTag" aria-label="新标签名称" placeholder="输入标签名称" maxlength="32" :disabled="creatingTag">
                  <button type="submit" class="tag-primary-btn" :disabled="creatingTag || !newTag.trim()">{{ creatingTag ? '正在保存…' : tagError ? '重试新增' : '保存标签' }}</button>
                  <span v-if="tagError" class="error" role="alert">{{ tagError }}</span>
                </form>
              </WaoPopover>
            </div>
          <button ref="sortButton" type="button" :title="'排序 · ' + sortOptions[sort]" aria-label="排序" aria-haspopup="dialog" :aria-expanded="sortOpen" @click="sortOpen = !sortOpen"><i class="ri-sort-desc" /></button>
          <WaoPopover v-if="sortButton && sortOpen" :anchor="sortButton" width="176px" aria-label="排序方式" @close="sortOpen = false">
            <div class="sort-options">
              <button v-for="(label, key) in sortOptions" :key="key" type="button" :aria-pressed="sort === key" @click="sort = key; sortOpen = false; sortButton?.focus()">
                {{ label }} <i v-if="sort === key" class="ri-check-line" />
              </button>
            </div>
          </WaoPopover>
        </div>
        </div>
        <NoteDiscoverySavedList v-if="discoveryMode !== 'notes'" :mode="discoveryMode" :member-id="session.currentUser.id" @source="openDiscoverySource" />
        <template v-else>

        <p v-if="pinError" class="error" role="alert">{{ pinError }}<button v-if="!pinsReady" @click="loadPins">重试读取置顶</button></p>
        <p v-if="tagsError" class="tag-status error" role="alert">{{ tagsError }}<button @click="loadTags">重试标签</button></p>
        <div v-if="!gallery && notes.length" class="tags-toolbar" role="group" aria-label="按标签筛选">
          <div class="tag-filter-scroll">
            <button v-for="tag in filterTags" :key="tag ?? ''" type="button" class="tag-filter" :aria-pressed="tag === selectedTag" @click="toggleTagFilter(tag)" @contextmenu="tag && filterTagMenu?.open($event, tag)" @keydown="tag && filterTagMenu?.open($event, tag)">
              <TaskLabelChip v-if="tag" :tag="tag" :count="tagCounts.get(tag) ?? 0" />
              <span v-else class="tag-filter-untagged"><span>无标签</span><small class="tag-filter-count">{{ tagCounts.get(null) ?? 0 }}</small></span>
            </button>
          </div>
          <button class="tag-manage-trigger" aria-label="管理小记标签" title="管理标签" @click="filterOpen = true; toggleTagForm('manage', true)"><i class="ri-price-tag-3-line" /></button>
        </div>
        <div v-show="activeFilterCount || query" class="list-summary"><span v-if="!nativePending || showingPreview">{{ matching.length }} 条小记 </span><span>{{ filterSummary }}</span></div>
        <p v-if="loadError" class="empty error" role="alert">小记读取失败，已有内容和草稿仍保留。<button @click="reload">重试加载</button></p>
        <p v-if="!loading && !loadError && !visible.length" class="empty">{{ query || activeFilterCount ? '没有找到相关小记，调整筛选条件试试。' : '还没有小记，写下第一条想法吧。' }}</p>
        <p v-if="retainedEdits.length" class="tag-status" role="status">正在编辑的小记会保留在列表中，保存或收起后恢复筛选结果。</p>
        <div :class="gallery ? 'note-stream' : 'note-stack'">
        <div v-for="(columnNotes, colIndex) in visibleColumns" :key="gallery ? `col-${colIndex}` : 'stack'" :class="gallery ? 'note-masonry-col' : 'note-stack'">
        <div v-if="gallery && colIndex === 0" class="note-stream-composer">
          <NoteComposer ref="newComposer" writing-pane sketch-enabled compact :key="`${session.currentUser.id}:stream-new`" :focus-request="writingFocusRequest" :loading="loading" :tag-options="availableTags" :tag-counts="tagCounts" @tag-created="tagNames = [...new Set([...tagNames, $event])]" @saved="onCreated" />
        </div>
        <article v-for="note in columnNotes" :key="note.id" class="note-card" :class="{ 'fixed-height': isNotePreviewExpandable(note.id) && !isNotePreviewExpanded(note.id) && !editingIds.includes(note.id), expanded: isNotePreviewExpanded(note.id) && !editingIds.includes(note.id), highlighted: highlighted === note.id, editing: editingIds.includes(note.id), 'delete-confirming': confirmingDeleteId === note.id, 'compact-focus': focusSummaries.get(note.id) && !expandedIds.includes(note.id) && !editingIds.includes(note.id), 'system-generated': note.systemGenerated && noteDisplay.settings.value.distinguishSystem }" :style="{ '--note-system-color': noteDisplay.settings.value.systemColor }" :data-note-id="note.id"
          tabindex="0" :aria-expanded="isNotePreviewExpandable(note.id) ? isNotePreviewExpanded(note.id) : undefined" :aria-label="`小记：${note.title}，${isNotePreviewExpandable(note.id) ? `单击${isNotePreviewExpanded(note.id) ? '收起' : '展开'}全文，` : ''}按 Enter 开始阅读，双击编辑`"
          @click="scheduleCardPreview(note.id, $event)" @dblclick="editNote(note.id, $event)" @keydown.enter.self.prevent="startReading(note.id, $event)" @keydown.esc="cancelDeleteOnEscape(note.id, $event)" @keydown="openNoteMenu($event, note.id)" @contextmenu="openNoteMenu($event, note.id)">
          <div v-if="!editingIds.includes(note.id)" class="note-meta">
            <span class="card-action-slot">
              <i v-if="pinnedIds.includes(note.id)" class="ri-pushpin-fill" aria-label="已置顶" />
              <span v-if="note.systemGenerated" class="author system-author" title="Skill 生成的系统文章">系统</span>
              <time :title="[timeLabel(note.updated || note.created), noteCounts[note.id] === undefined ? '' : noteCounts[note.id] + ' 字'].filter(Boolean).join(' · ')">更新于 {{ cardTime(note.updated || note.created) }}</time>
            </span>
            <span class="note-meta-trailing">
              <span v-if="highlighted === note.id" class="saved" role="status">已保存</span>
              <span v-if="noteCounts[note.id] !== undefined" class="note-count">{{ noteCounts[note.id]?.toLocaleString('zh-CN') }} 字</span>
            </span>
            <div class="note-card-actions">
              <button class="edit-note" type="button" title="编辑" :aria-label="'编辑小记：' + note.title" @click.stop="editNote(note.id)"><i class="ri-pencil-line" /></button>
              <button class="note-more-actions" type="button" title="更多" :aria-label="'小记操作：' + note.title" aria-haspopup="menu"
                :aria-controls="aiTarget?.id === note.id ? aiPanelId : undefined" @click.stop="openNoteMenu($event, note.id)"><i class="ri-more-line" /></button>
            </div>
              <WaoPopover v-if="aiTarget?.id === note.id" :id="aiPanelId" :anchor="aiTarget.anchor" width="336px" aria-label="小记 AI 工具" @close="aiTarget = undefined">
                <div class="note-ai-tools">
                  <NoteAiStageButton v-for="stage in panelStages" :key="stage" :class="`stage-${workflowProgress(note.id)?.[stage] || 'pending'}`"
                    :hold-enabled="stage !== 'thinking'" :disabled="stageDisabled(note.id, stage)"
                    :title="`${stageLabel(stage)}：${stageActionText(note.id, stage)}`"
                    :aria-label="`${stageLabel(stage)}${stageActionText(note.id, stage)}${stage === 'thinking' ? '' : '，长按 3 秒一键四连'}`"
                    @activate="onStageClick(note, stage)" @four="retryOrStart(note, 'four')" @charging="chargingNote = $event ? note.id : ''">
                    <i :class="stageIcon(stage)" aria-hidden="true"></i>
                    <strong>{{ stageLabel(stage) }}</strong>
                    <span>{{ stageStatus(note.id, stage) }}</span>
                  </NoteAiStageButton>
                </div>
                <div class="note-ai-hint" role="status">{{ chargingNote === note.id ? '按住 3 秒 · 松开取消' : '长按前四项中的任一项 3 秒，一键四连' }}</div>
                <div class="ai-links">
                  <button type="button" :disabled="hasPendingNoteDraft(note)" @click="aiTarget = undefined; visualRecapId = note.id">图文整理</button>
                  <button type="button" @click="aiTarget = undefined; selectCompanion(note.id)">AI 改了什么</button>
                  <button type="button" @click="aiTarget = undefined; selectCompanion(note.id, 'chat')">聊聊这篇</button>
                </div>
                <div class="card-quick-actions">
                  <button type="button" aria-label="复制小记图文" @click="aiTarget = undefined; openMediaCopy(note)"><i class="ri-file-copy-2-line" aria-hidden="true"></i>复制图文</button>
                  <button type="button" class="card-delete-icon" :aria-label="`删除小记：${note.title}`" :disabled="!!deletingId" @click="deleteFromTools(note.id)"><i class="ri-delete-bin-line" aria-hidden="true"></i>移入回收站</button>
                </div>
              </WaoPopover>
          </div>
          <button v-if="query && noteSearchHit(note)" class="note-search-hit" type="button" @click.stop="locateSearchNote(note.id, query, noteSearchHit(note)?.field === '正文')">
            {{ noteSearchHit(note)!.field }}命中 · {{ noteSearchHit(note)!.before }}<mark>{{ noteSearchHit(note)!.match }}</mark>{{ noteSearchHit(note)!.after }} <span>定位</span>
          </button>
          <p v-if="searchFocus.id === note.id && !matching.some(item => item.id === note.id)" class="workflow-status">搜索定位 · 原有筛选已保留，额外显示此条</p>
          <NoteComposer sketch-enabled :search-request="String(searchRequest)" :search-term="searchFocus.id === note.id ? searchFocus.term : ''" v-if="editingIds.includes(note.id)" :ref="value => setNoteComposer(note.id, value)" :key="`${session.currentUser.id}:${note.id}`" :note="note" inline autofocus :expanded="expandedIds.includes(note.id)" :initial-fullscreen="editAnchors[note.id]?.fullscreen" :initial-position="editAnchors[note.id]?.position" :initial-viewport-top="editAnchors[note.id]?.viewportTop" :tag-options="availableTags" :tag-counts="tagCounts"
            @tag-created="tagNames = [...new Set([...tagNames, $event])]" @draft-change="onDraftChange(note.id, $event)" @saved="onEdited(note.id, $event)" @close="closeEditing(note.id)">
            <template #heading-actions><button class="note-more-actions" type="button" :aria-label="`小记操作：${note.title}`" aria-haspopup="menu" @click.stop="openNoteMenu($event, note.id)"><i class="ri-more-line" aria-hidden="true"></i></button></template>
          </NoteComposer>
          <template v-else>
          <NoteSourcePill :note="note" :markdown="displayedMarkdown(note)" :document="displayedContent(note).document" />
          <div class="note-content" @click.capture="openInlineImage($event, note)">
            <div v-if="cardCoverImages(note).length" class="note-cover-images" :class="{ expanded: isNotePreviewExpanded(note.id) }" aria-label="小记封面图">
              <button v-for="(image, index) in cardCoverImages(note)" :key="`${image.src}:${index}`" class="note-cover-image" type="button" :aria-label="`放大封面图：${imageDisplayName(image.alt, index + 1)}`" :title="imageDisplayName(image.alt, index + 1)" @click.stop="openImage(image, $event, cardImages(note), Math.max(0, cardImages(note).findIndex(item => item.src === image.src)))">
                <img :src="image.src" :alt="imageDisplayName(image.alt, index + 1)" loading="lazy" decoding="async">
              </button>
            </div>
            <div class="note-body" :ref="value => setNotePreviewBody(note.id, value)"><div v-if="focusSummaries.get(note.id) && !expandedIds.includes(note.id)" class="focus-note-preview">
              <div class="focus-note-summary"><span class="focus-note-duration">专注 {{ focusSummaries.get(note.id)!.duration }}</span><span class="focus-note-time">{{ focusSummaries.get(note.id)!.time }}</span></div>
              <div class="focus-note-excerpt" data-lookup-reader v-html="compactFocusBodies.get(note.id)"></div>

            </div><MarkdownEditor v-else :search-request="String(searchRequest)" :search-term="searchFocus.id === note.id ? searchFocus.term : ''" :ref="value => setNoteEditor(note.id, value)" :model-value="displayedMarkdown(note)" :document="displayedContent(note).document" :readonly="true" note-media-copy bare advanced allow-h1 :min-height="0" @character-count="onNoteCharacterCount(note.id, $event)" /></div>
          </div>
          <div class="note-card-footer">
            <button v-if="focusSummaries.get(note.id) && !expandedIds.includes(note.id) && !editingIds.includes(note.id)" type="button" class="note-card-text-action" @click.stop="expandedIds.push(note.id)">查看完整记录</button><p v-if="!editingIds.includes(note.id) && (noteDrafts[note.id] || progressVisible(note.id))" :title="workflowMessage(note.id)" class="workflow-status compact-workflow" role="status"><template v-if="noteDrafts[note.id]">草稿已保护 · 有修改待保存</template><button v-else type="button" @click.stop="selectCompanion(note.id)">{{ workflowMessage(note.id) || (serverFailed(note.id) ? '整理未完成 · 查看并重试' : '整理中 · 查看进度') }}</button></p><div v-if="displayedTags(note).length" class="card-tags"><button v-for="tag in displayedTags(note)" :key="tag" :aria-pressed="selectedTag === tag" @click.stop="toggleTagFilter(tag)"><TaskLabelChip :tag="tag" /></button></div><div v-if="isNotePreviewExpandable(note.id)" class="note-read-guide"><button class="note-read-action" type="button" :aria-expanded="isNotePreviewExpanded(note.id)" @click.stop="toggleNotePreview(note.id)"><i :class="isNotePreviewExpanded(note.id) ? 'ri-arrow-up-s-line' : 'ri-arrow-down-s-line'" aria-hidden="true"></i>{{ isNotePreviewExpanded(note.id) ? '收起全文' : '展开全文' }}</button></div></div>
          <section v-if="visibleNoteBacklinks.get(note.id)?.length" class="note-card-backlinks" aria-label="反向链接">
            <button
              type="button"
              class="reader-bl-toggle"
              :aria-expanded="isCardBacklinksOpen(note.id)"
              @click.stop="toggleCardBacklinks(note.id)"
            >
              <span class="note-bl-heading"><i class="ri-arrow-go-back-line" aria-hidden="true" /><span>反向链接 · 被 {{ visibleNoteBacklinks.get(note.id)?.length ?? 0 }} 处引用</span></span>
              <i :class="isCardBacklinksOpen(note.id) ? 'ri-arrow-up-s-line' : 'ri-arrow-down-s-line'" class="note-bl-chev" aria-hidden="true" />
            </button>
            <div v-if="isCardBacklinksOpen(note.id)" class="reader-bl-list">
              <button
                v-for="bl in visibleNoteBacklinks.get(note.id)"
                :key="bl.sourceId"
                type="button"
                class="note-bl-item"
                @click.stop="openNoteBacklink(bl, note)"
              >
                <i :class="bl.sourceType === 'note' ? 'ri-sticky-note-line' : 'ri-file-text-line'" aria-hidden="true" />
                <span class="note-bl-title">{{ bl.title }}</span>
                <span v-if="bl.snippet" class="note-bl-sep" aria-hidden="true">·</span>
                <span v-if="bl.snippet" class="note-bl-snippet">{{ bl.snippet }}</span>
                <i class="ri-arrow-right-s-line note-bl-arrow" aria-hidden="true" />
              </button>
            </div>
          </section>
          </template>
          <Teleport to="body"><div v-if="confirmingDeleteId === note.id && !reading" :ref="setDeleteConfirmation" :id="`note-delete-confirm-${note.id}`" class="card-delete-confirm" :data-delete-note-id="note.id" :style="deleteConfirmationStyle" role="dialog" :aria-label="`确认删除小记：${note.title}`">
            <span>将此小记移入回收站？7 天内可恢复。{{ editingIds.includes(note.id) ? '当前未保存的编辑会丢失。' : '' }}</span>
            <span v-if="!data.apiLive" class="card-delete-offline">服务尚未连接，暂时不能删除。</span>
            <p v-if="deleteError?.id === note.id" class="card-delete-error" role="alert">{{ deleteError.message }}</p>
            <div class="card-delete-actions"><button type="button" class="card-delete-cancel" :disabled="!!deletingId" @click="closeDeleteConfirmation(true)">取消</button>
            <button type="button" class="card-delete-submit" :disabled="!!deletingId || !data.apiLive" @click="deleteNote(note.id)">{{ deletingId === note.id ? '删除中…' : '确认删除' }}</button></div>
          </div></Teleport>
        </article>
        </div>
        </div>
        <button v-if="matching.length > limit" ref="loadMoreButton" class="load-more" @click="loadMoreNotes">加载更多（还有 {{ matching.length - limit }} 条）</button>
        </template>
        <ContextActionMenu ref="contextMenu" />
        <NoteTagContextMenu ref="filterTagMenu" :choices="availableTags" :disabled="tagSaving" />
      </section>
    </div>
    <button v-if="showBackToTop" class="notes-back-top" type="button" aria-label="回到顶部" title="回到顶部" @click="backToTop"><i class="ri-rocket-2-line" aria-hidden="true"></i></button>
    <NoteAiCompanion v-if="readerCompanionOpen" focused :initial-tab="companionEntry" :overlay-open="readerCompanionOpen" @close-overlay="closeReaderCompanion" ref="companion" :notes="notes" :active-id="companionNoteId" :explicitly-selected="companionExplicitId === companionNoteId && !!companionNoteId" :blocked="!!companionNoteId && !!notes.find(n => n.id === companionNoteId && hasPendingNoteDraft(n))" @select="id => selectCompanion(id)" @updated="companionUpdated" @run="companionRun" @source="openDiscoverySource" @open-note="openCompanionSource" @edit-note="editCompanionNote" @append="appendCompanion" @append-existing="appendExistingCompanion" @settings="noteSettingsOpen = true" />
    <NoteAiSettingsDialog v-model:open="noteSettingsOpen" />
    <Teleport to="body">
      <div v-if="reading && confirmingDeleteId" :ref="setDeleteConfirmation" class="card-delete-confirm" :style="deleteConfirmationStyle" role="dialog" aria-label="确认删除当前小记">
        <strong>{{ data.docById(confirmingDeleteId)?.title }}</strong>
        <span>将此小记移入回收站？7 天内可恢复。</span><p v-if="deleteError" role="alert">{{ deleteError.message }}</p>
        <div class="card-delete-actions"><button class="card-delete-cancel" type="button" :disabled="!!deletingId" @click="closeDeleteConfirmation(true)">取消</button><button class="card-delete-submit" type="button" :disabled="!!deletingId || !data.apiLive" @click="deleteNote(confirmingDeleteId)">{{ deletingId ? '删除中…' : '确认删除' }}</button></div>
      </div>
      <div v-if="reading && readingNote" ref="readerDialog" class="notes-reader" :data-page-layout="pagePreferences.pageLayoutStyle" :class="{ 'reader-full': readerMode === 'full', 'reader-narrow': contentWidth === 'narrow', 'directory-open': readerDirectoryOpen }" :inert="previewImage || readerCompanionOpen || !!collectNote ? true : undefined" role="dialog" aria-modal="true" aria-label="小记阅读模式">
        <header class="reader-topbar" data-tauri-drag-region="deep">
          <strong><i class="ri-book-open-line" aria-hidden="true"></i> 阅读模式 <small>{{ readerEditing ? '编辑中' : '只读' }}</small></strong>
          <span class="reader-copy-status" role="status" aria-live="polite">{{ readerCopyStatus }}</span>
          <div class="reader-layout-actions">
            <div class="reader-mode-switch" role="group" aria-label="阅读布局"><button type="button" :aria-pressed="readerMode === 'side'" @click="changeReaderMode('side')"><i class="ri-layout-left-line" aria-hidden="true"></i>侧栏速览</button><button type="button" :aria-pressed="readerMode === 'full'" @click="changeReaderMode('full')"><i class="ri-fullscreen-line" aria-hidden="true"></i>全屏阅读</button></div>
            <button v-if="readingNote.author === session.currentUser.id" type="button" :disabled="readerEditing || hasPendingNoteDraft(readingNote)" @click="visualRecapId = readingNote.id"><i class="ri-layout-masonry-line" aria-hidden="true"></i>图文整理</button>
            <NoteWidthSwitch v-if="readerMode === 'full'" v-model="contentWidth" label="阅读宽度" />
            <button
              v-if="!readerEditing && !originalsOpen"
              type="button"
              :class="{ 'is-speaking': speech.isReadingSource('note', readingNote.id) && speech.isPlaying }"
              :aria-pressed="speech.isReadingSource('note', readingNote.id) && speech.isPlaying"
              aria-label="朗读小记正文"
              data-testid="note-reader-tts-btn"
              @click="toggleReadCurrentNote"
            >
              <i :class="speech.isReadingSource('note', readingNote.id) && speech.isPlaying ? 'ri-pause-circle-line' : 'ri-headphone-line'" aria-hidden="true"></i>
              <span>{{ speech.isReadingSource('note', readingNote.id) && speech.isPlaying ? '朗读中' : '朗读正文' }}</span>
            </button>
            <button type="button" aria-label="复制当前小记图文" :disabled="originalsOpen" @click="openMediaCopy(readingNote)"><i class="ri-file-copy-2-line" aria-hidden="true"></i><span>复制</span></button>
            <details ref="readerMore" class="reader-more"><summary tabindex="0" aria-label="更多阅读操作"><i class="ri-more-line" aria-hidden="true"></i><span>更多</span></summary><div class="reader-more-panel" @click="closeReaderMore">
            <button v-if="readingNote.author === session.currentUser.id" class="reader-companion-toggle" type="button" @click="openReaderCompanion"><i class="ri-sparkling-2-line" aria-hidden="true"></i><span>AI 改了什么</span></button>
            <button type="button" aria-label="小记分享设置" title="分享到聊天或管理限时链接" :disabled="readerCopyBusy" @click="copyReadingNote('share')"><i class="ri-share-forward-line" aria-hidden="true"></i><span>分享</span></button>
            <button type="button" aria-label="存入知识库" @click="openCollection(readingNote.id)"><i class="ri-book-marked-line" aria-hidden="true"></i><span>存入知识库</span></button>
            <button v-if="weread.bound && readingNote.author === session.currentUser.id" type="button" aria-label="送到微信读书" :disabled="Boolean(weread.importingKey)" data-testid="note-reader-send-weread" @click="weread.sendToWeRead('note', readingNote.id)"><i class="ri-book-open-line" aria-hidden="true"></i><span>送到微信读书</span></button>
            <button type="button" aria-label="复制小记正文" :title="originalsOpen ? '返回当前内容后复制正文' : '复制当前正文（Markdown）'" :disabled="readerCopyBusy || originalsOpen" @click="copyReadingNote('body')"><i class="ri-file-copy-line" aria-hidden="true"></i><span>复制正文</span></button>
            <button v-if="readingNote.author === session.currentUser.id" type="button" :disabled="readerEditing" @click="selectCompanion(readingNote.id, 'chat')"><i class="ri-chat-3-line" aria-hidden="true"></i><span>聊聊这篇</span></button>
            <button type="button" :ref="setReaderDeleteButton" :aria-label="`删除小记：${readingNote.title}`" :disabled="!!deletingId" @click="guardReadingEdit(() => void toggleDeleteConfirmation(readingId)) || toggleDeleteConfirmation(readingId)"><i class="ri-delete-bin-line" aria-hidden="true"></i><span>删除</span></button>
            <button v-if="!readerEditing" type="button" :aria-pressed="originalsOpen" @click="toggleOriginals">{{ originalsOpen ? '返回当前内容' : '查看原文' }}</button>
            </div></details>
            <button ref="readerClose" type="button" aria-label="退出阅读模式" title="退出阅读模式（Esc）" @click="stopReading"><i class="ri-close-line" aria-hidden="true"></i><span>关闭</span></button>
          </div>
        </header>
        <div ref="readerLayout" class="reader-layout" :class="{ resizing: readerWidths.resizing.value }" :style="readerWidths.style.value">
          <aside class="reader-directory" aria-label="当前列表的小记目录"><div class="reader-directory-heading"><strong>小记目录</strong><span>{{ readerNotes.length }} 篇</span><button type="button" class="reader-directory-close" aria-label="收起小记目录" @click="closeReaderLayer"><i class="ri-close-line" aria-hidden="true"></i></button></div><nav aria-label="选择小记"><button v-for="note in readerNotes" :key="note.id" type="button" :aria-current="note.id === readingId ? 'true' : undefined" @click="selectReadingNote(note.id)" @contextmenu.prevent.stop="openReaderNoteMenu($event, note.id)" @keydown="openReaderNoteMenu($event, note.id)"><strong>{{ displayedTitle(note) }}</strong><small><template v-if="note.systemGenerated">系统 · </template>{{ timeLabel(note.updated || note.created) }}</small></button></nav></aside>
          <div class="reader-resizer reader-directory-resizer" role="separator" tabindex="0" aria-orientation="vertical" aria-label="小记目录宽度" :aria-valuemin="readerWidths.minimum.directory" :aria-valuemax="readerWidths.limit('directory')" :aria-valuenow="readerWidths.widths.value.directory" title="拖拽调整宽度，双击恢复默认；方向键微调" @pointerdown="readerWidths.start('directory', $event)" @keydown="readerWidths.keydown('directory', $event)" @dblclick="readerWidths.reset('directory')"><span></span></div>
          <div class="reader-main" :inert="readerDirectoryOpen ? true : undefined"><button type="button" class="reader-directory-toggle" @click="openReaderDirectory"><i class="ri-list-check" aria-hidden="true"></i>小记目录 <span>{{ readingIndex + 1 }} / {{ readerNotes.length }}</span></button>
            <article :key="readingNote.id" ref="readerPage" class="reader-page" :class="{ 'has-speech-bar': speech.active }" @scroll="readerRestorePending = false">
              <div class="reader-columns"><div class="reader-article"><NoteComposer sketch-enabled v-if="readerEditing" ref="readingComposer" :key="`${session.currentUser.id}:${readingNote.id}:reading`" :note="readingNote" inline contained expanded autofocus :initial-position="readingEditAnchor?.position" :initial-viewport-top="readingEditAnchor?.viewportTop" :tag-options="availableTags" :tag-counts="tagCounts" @draft-change="onDraftChange(readingNote.id, $event)" @tag-created="tagNames = [...new Set([...tagNames, $event])]" @saved="finishReadingEdit($event)" @image-reference="locateReadingImage" @close="finishReadingEdit()" @exit-cancelled="afterReadingEdit = undefined" /><NoteOriginalReader v-else-if="originalsOpen" ref="readerOriginal" :doc-id="readingNote.id" :member-id="session.currentUser.id" :current-rev="readingNote.rev" image-references :active-image-reference="readerActiveImage" @reading-content="readerOriginalContent = $event" @image-reference="locateReadingImage" @source-change="changeOriginalSource" @ready="restoreReaderPosition" /><template v-else><div class="reader-meta"><span v-if="readingNote.systemGenerated">系统</span><time>{{ timeLabel(readingNote.updated || readingNote.created) }}</time><span v-if="noteCounts[readingNote.id] !== undefined">{{ noteCounts[readingNote.id]?.toLocaleString('zh-CN') ?? '' }} 字</span></div>
              <div v-if="displayedTags(readingNote).length" class="reader-tags"><TaskLabelChip v-for="tag in displayedTags(readingNote)" :key="tag" :tag="tag" /></div>
              <NoteSourcePill :note="readingNote" :markdown="displayedMarkdown(readingNote)" :document="displayedContent(readingNote).document" @navigate="stopReading" />
              <div class="reader-content" @dblclick="editReadingNote"><div class="reader-body"><MarkdownEditor ref="readerEditor" :search-request="String(readerSearchRequest)" :search-term="readerSearchFocus.id === readingNote.id ? readerSearchFocus.term : ''" :model-value="displayedMarkdown(readingNote)" :document="displayedContent(readingNote).document" :readonly="true" preview-images image-references note-media-copy :active-image-reference="readerActiveImage" bare advanced allow-h1 :min-height="0" @image-reference="locateReadingImage" @character-count="onNoteCharacterCount(readingNote.id, $event); restoreReaderPosition()" /></div></div>
              <section v-if="readingBacklinks.length" class="reader-backlinks" aria-label="反向链接">
                <button
                  type="button"
                  class="reader-bl-toggle"
                  :aria-expanded="readerBacklinksOpen"
                  @click="readerBacklinksOpen = !readerBacklinksOpen"
                >
                  <span class="note-bl-heading"><i class="ri-arrow-go-back-line" aria-hidden="true" /><span>反向链接 · 被 {{ readingBacklinks.length }} 处引用</span></span>
                  <i :class="readerBacklinksOpen ? 'ri-arrow-up-s-line' : 'ri-arrow-down-s-line'" class="note-bl-chev" aria-hidden="true" />
                </button>
                <div v-if="readerBacklinksOpen" class="reader-bl-list">
                  <button
                    v-for="bl in readingBacklinks"
                    :key="bl.sourceId"
                    type="button"
                    class="note-bl-item"
                    @click="openNoteBacklink(bl, readingNote)"
                  >
                    <i :class="bl.sourceType === 'note' ? 'ri-sticky-note-line' : 'ri-file-text-line'" aria-hidden="true" />
                    <span class="note-bl-title">{{ bl.title }}</span>
                    <span v-if="bl.snippet" class="note-bl-sep" aria-hidden="true">·</span>
                    <span v-if="bl.snippet" class="note-bl-snippet">{{ bl.snippet }}</span>
                    <i class="ri-arrow-right-s-line note-bl-arrow" aria-hidden="true" />
                  </button>
                </div>
              </section></template></div>
              <div class="reader-resizer reader-images-resizer" role="separator" tabindex="0" aria-orientation="vertical" aria-label="图片清单宽度" :aria-valuemin="readerWidths.minimum.images" :aria-valuemax="readerWidths.limit('images')" :aria-valuenow="readerWidths.widths.value.images" title="拖拽调整宽度，双击恢复默认；方向键微调" @pointerdown="readerWidths.start('images', $event)" @keydown="readerWidths.keydown('images', $event)" @dblclick="readerWidths.reset('images')"><span></span></div>
              <NoteReadingImages :key="`${readingNote.id}:${originalsOpen ? originalPositionKey : 'current'}`" ref="readerImagesPanel" :images="readerImages" :active="readerActiveImage" :unavailable="originalsOpen && !readerOriginalContent" @question="continueThinking" @return="returnToImageReference" @fullscreen="(image, event, index) => openImage(image, event, readerImages, index)" /></div>
            </article>
            <footer class="reader-controls"><button type="button" aria-label="上一篇小记（←）" :disabled="readingIndex <= 0" @click="moveReader(-1)"><i class="ri-arrow-left-line" aria-hidden="true"></i>上一篇</button><span>{{ readingIndex + 1 }} / {{ readerNotes.length }}<small> · ← → 翻篇 · Esc 退出</small></span><button type="button" aria-label="下一篇小记（→）" :disabled="readingIndex >= readerNotes.length - 1" @click="moveReader(1)">下一篇<i class="ri-arrow-right-line" aria-hidden="true"></i></button></footer>
          </div>
        </div>
      </div>
      <div v-if="previewImage" ref="lightbox" class="note-image-lightbox" role="dialog" aria-modal="true"
        :aria-label="previewImage.alt || '小记图片预览'" tabindex="-1" @click.self="closeImage" @keydown.esc.stop.prevent="closeImage" @keydown="trapReaderFocus($event, lightbox)" @contextmenu="openImageMenu">
        <button type="button" class="note-image-close" aria-label="关闭图片预览" @click="closeImage"><i class="ri-close-line"></i></button>
        <img ref="lightboxPhoto" :src="previewImage.src" :alt="previewImage.alt" :data-rotation="lightboxRotation" :style="lightboxImageStyle" @load="syncLightboxFit">
        <NoteImageNavigator :images="previewImages" :index="previewImageIndex" rotatable :rotation="lightboxRotation" @change="changePreviewImage" @rotate="rotateLightbox" @reset-rotation="resetLightboxRotation" />
      </div>
    </Teleport>
  </main>
</template>

<style scoped>
.note-card-text-action { color:var(--wao-primary-text); background:transparent; border:0; font-size:var(--wao-font-help); padding:var(--wao-space-1); cursor:pointer; white-space:nowrap; }
.focus-note-duration { margin:0; font-weight:600; font-size:var(--wao-font-body); }
.focus-note-time { margin:0; color:var(--wao-text-3); font-size:var(--wao-font-caption); }
.focus-note-excerpt { display:-webkit-box; -webkit-line-clamp:2; -webkit-box-orient:vertical; overflow:hidden; font-size:var(--wao-font-reading); line-height:var(--wao-line-body); overflow-wrap:anywhere; }
.focus-note-excerpt :deep(p) { margin:var(--wao-space-1) 0; }
.focus-note-excerpt :deep(img) { max-width:100%; height:auto; }
.focus-note-excerpt :deep(pre),.focus-note-excerpt :deep(table) { max-width:100%; overflow:auto; }
.focus-note-preview > button { padding-left:0; }

.notes-page { width: 100%; max-width: none; margin: 0 auto; padding: 12px 28px 24px; box-sizing: border-box; color: var(--wao-text-2); }
.page-heading { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: var(--wao-space-1); margin-bottom: 6px; }
.heading-title { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 16px; min-width: 0; }
.daily-note-count { display: inline-flex; align-items: center; gap: 6px; padding: 5px 9px; border: 1px solid var(--wao-line); border-radius: 8px; color: var(--wao-text-2); background: var(--wao-bg-card); font-size: var(--wao-font-caption); white-space: nowrap; }
.daily-note-count i { color: var(--wao-primary-text); }
.daily-note-count.error { color: var(--wao-danger-strong); }
.daily-note-count.error i { color: inherit; }
.daily-note-count button { border: 0; padding: 0; background: transparent; color: var(--wao-primary-text); font: inherit; text-decoration: underline; }
h1 { display: flex; flex: none; white-space: nowrap; gap: 10px; align-items: center; font-size: var(--wao-font-title); margin: 0; color: var(--wao-text);  font-weight: var(--wao-weight-heading); line-height: var(--wao-line-heading);}
h1 i { color: #7a5cc6; }
.page-heading p { margin: 0; color: var(--wao-text-3); font-size: var(--wao-font-body); }
.page-heading > span { color: var(--wao-text-3); white-space: nowrap; font-size: var(--wao-font-caption); }
.writing-toggle { margin: 0; white-space: nowrap; border: 1px solid var(--wao-line-control); }
.writing-toggle i { margin-right: 6px; }
.notes-workspace { display: grid; grid-template-columns: clamp(240px, var(--notes-writing-width, clamp(25%, 440px, 40%)), calc(100% - 340px)) 20px minmax(0, 1fr); gap: 0; align-items: stretch; }
.height-resizer { display: none; }
@container app-main (min-width: 901px) {
  .writing-pane { align-self: start; height: var(--notes-writing-height, 100%); }
  .height-resizer { display: grid; flex: 0 0 10px; place-items: center; cursor: row-resize; touch-action: none; }
  .height-resizer span { width: 48px; height: 3px; background: var(--wao-line-control); border-radius: var(--wao-radius-pill); }
  .height-resizer:hover span, .height-resizer:focus-visible span { background: var(--wao-primary); }
  .height-resizer:focus-visible { outline: 1px solid var(--wao-primary); outline-offset: -1px; }
}
@media (pointer: fine) and (min-width: 761px) {
  .page-heading h1 { font-size: var(--wao-font-section); gap: 6px; }
  .heading-title .daily-note-count { padding: 2px 4px; background: transparent; border: 0; }
  .heading-title .writing-toggle, .list-toolbar :is(.search, .filter-toggle, .reader-toggle), .list-toolbar > button {
    min-height: 30px;
    padding: 3px var(--wao-space-1);
    font-size: var(--wao-font-help);
  }
  .heading-title .writing-toggle { border-color: transparent; }
  .list-toolbar .search input { font-size: inherit; }
  .writing-pane :deep(.note-composer:not(.fullscreen)) { padding-block: var(--wao-space-1); }
  .writing-pane :deep(.note-composer:not(.fullscreen) .composer-heading) { margin-bottom: 4px; }

  .writing-pane :deep(.note-composer:not(.fullscreen) .composer-tags) { gap: 4px; margin-block: 4px; }

}
.writing-resizer { display: flex; align-items: center; justify-content: center; min-height: 80px; cursor: col-resize; touch-action: none; outline: none; }
.writing-resizer span { width: 3px; height: 48px; border-radius: 3px; background: var(--wao-line-control); transition: background .15s, height .15s; }
.writing-resizer:hover span, .writing-resizer:focus-visible span, .resizing .writing-resizer span { height: 80px; background: var(--wao-primary); }
.writing-resizer:focus-visible { box-shadow: inset 0 0 0 2px var(--wao-primary); border-radius: 6px; }
.notes-workspace.resizing { user-select: none; }
.resizing .writing-pane :deep(.note-composer), .resizing .notes-list { pointer-events: none; }
.notes-workspace.writing-collapsed { grid-template-columns: minmax(0, 1fr); }
.writing-collapsed .notes-list { border-left: 0; }
.writing-pane { min-width: 0; position: sticky; top: 20px; }
.companion-receipt { color:var(--wao-primary-text); opacity:0; visibility:hidden; }
.companion-receipt.unread, .note-card:hover .companion-receipt, .note-card:focus-within .companion-receipt { opacity:1; visibility:visible; }
.writing-pane :deep(.note-composer:not(.fullscreen)) { min-height: min(650px, calc(100dvh - 210px)); max-height: calc(100dvh - 155px); }
.notes-list { min-width: 0; padding: 0 20px 24px; border-left:1px solid var(--wao-line); background: var(--wao-bg-sub); scroll-padding-block: 24px; contain: layout style; }
.list-toolbar, .search, .note-meta, .note-actions, .sort { display: flex; align-items: center; gap: 10px; }
.list-toolbar { margin-bottom: 8px; gap: 8px; flex-wrap: wrap; position: relative; }
button, a, select { color: var(--wao-text-3); font-size: var(--wao-font-body); }
button { cursor: pointer; border: 0; border-radius: 7px; background: transparent; padding: 7px 9px; }
button:hover, button[aria-pressed="true"] { background: var(--wao-bg-hover); color: var(--wao-primary-text); }
button:disabled { cursor: default; opacity: .5; }
.search { flex: 1 1 auto; min-width: 120px; border: 1px solid var(--wao-line-control); border-radius: 8px; padding: 7px 10px; gap: 6px; }
input { width: 100%; min-width: 0; border: 0; outline: 0; background: transparent; color: inherit; font-size: var(--wao-font-body); }
.search:focus-within { border-color: var(--wao-primary); }
.filter-control { flex: none; }
.filter-toggle { display: inline-flex; align-items: center; justify-content: center; gap: calc(var(--wao-space-1) / 2); white-space: nowrap; border: 1px solid var(--wao-line-control); background: var(--wao-bg-card); }
.filter-count { display: inline-flex; align-items: center; justify-content: center; flex: none; min-width: 1.5em; height: 1.5em; padding-inline: .25em; font-size: var(--wao-font-caption); line-height: 1; font-variant-numeric: tabular-nums; border-radius: var(--wao-radius-pill); background: var(--wao-primary); color: var(--wao-on-primary); }
.filter-panel .new-tag-form select { min-width: 0; max-width: 100%; }
.filter-group { display: grid; grid-template-columns: 4.5em minmax(0, 1fr); align-items: start; gap: var(--wao-space-1); margin-bottom: 10px; }
.filter-group strong { padding-top: 5px; color: var(--wao-text-3); font-size: var(--wao-font-caption); font-weight: 500; }
.filter-group.system-filter { align-items: center; padding-bottom: 10px; border-bottom: 1px solid var(--wao-line); }
.filter-group.system-filter strong { padding-top: 0; }
.filter-options { display: flex; gap: 6px; flex-wrap: wrap; align-items: center; min-width: 0; }
.filter-options button { min-width: 0; max-width: 100%; padding: 4px 10px; overflow-wrap: anywhere; border: 1px solid var(--wao-line); border-radius: var(--wao-radius-control); background: var(--wao-bg-sub); color: var(--wao-text-2); font-size: var(--wao-font-help); line-height: 1.4; transition: border-color .14s, background .14s, color .14s; }
.filter-options button:hover { border-color: var(--wao-line-control); background: var(--wao-bg-hover); color: var(--wao-text); }
.filter-options button[aria-pressed="true"] { border-color: var(--wao-primary-line); background: var(--wao-primary-soft); color: var(--wao-primary-text); font-weight: 500; }
.filter-options .filter-tag-pill { padding: 2px 9px; border-radius: var(--wao-radius-pill); font-size: var(--wao-font-caption); line-height: 1.5; }
.filter-options .tag-option { padding: 0; border: 0; border-radius: var(--wao-radius-pill); background: transparent; }
.filter-options .tag-option:hover { background: transparent; }
.filter-options .tag-option[aria-pressed="true"] { background: transparent; }
.filter-options .tag-option[aria-pressed="true"] :deep(.label-chip) { outline: 1px solid var(--wao-primary); outline-offset: 1px; }
.filter-group select { min-width: 0; width: 100%; padding: 5px 10px; border: 1px solid var(--wao-line); border-radius: var(--wao-radius-control); background: var(--wao-bg-sub); color: var(--wao-text-2); font-size: var(--wao-font-help); }
.filter-group select:focus-visible { outline: 2px solid var(--wao-primary); outline-offset: 1px; }
.filter-footer { display: flex; align-items: center; gap: 4px; border-top: 1px solid var(--wao-line); margin-top: 12px; padding-top: 8px; }
.filter-footer button { display: inline-flex; align-items: center; gap: 4px; padding: 5px 8px; border-radius: var(--wao-radius-control); font-size: var(--wao-font-help); color: var(--wao-text-3); }
.filter-footer button[aria-expanded="true"] { background: var(--wao-primary-soft); color: var(--wao-primary-text); }
.filter-footer .filter-reset { margin-left: auto; }
.filter-footer .filter-reset:hover { color: var(--wao-danger-strong); background: var(--wao-danger-bg); }
.new-tag-form { display: flex; flex-direction: column; gap: var(--wao-space-1); margin-top: 10px; padding: 10px; border: 1px solid var(--wao-line); border-radius: var(--wao-radius-control); background: var(--wao-bg-sub); }
.new-tag-form.tag-add-panel { flex-direction: row; flex-wrap: wrap; align-items: center; }
.tag-manage-row { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: var(--wao-space-1); align-items: center; }
.new-tag-form select { min-width: 0; width: 100%; padding: 5px 8px; border: 1px solid var(--wao-line-control); border-radius: var(--wao-radius-control); background: var(--wao-bg-card); color: var(--wao-text-2); font-size: var(--wao-font-help); }
.new-tag-form input { flex: 1; min-width: 120px; border: 1px solid var(--wao-line-control); border-radius: var(--wao-radius-control); padding: 6px 10px; background: var(--wao-bg-card); color: var(--wao-text); font-size: var(--wao-font-help); }
.new-tag-form .tag-primary-btn { padding: 6px 12px; border-radius: var(--wao-radius-control); background: var(--wao-primary); color: var(--wao-on-primary); font-size: var(--wao-font-help); white-space: nowrap; }
.new-tag-form .tag-primary-btn:hover:enabled { background: var(--wao-primary-hover); color: var(--wao-on-primary); }
.new-tag-form .tag-delete-btn { padding: 6px 10px; border: 1px solid var(--wao-danger-line); border-radius: var(--wao-radius-control); background: var(--wao-bg-card); color: var(--wao-danger-strong); font-size: var(--wao-font-help); white-space: nowrap; }
.new-tag-form .tag-delete-btn:hover:enabled { background: var(--wao-danger-bg); border-color: var(--wao-danger-strong); color: var(--wao-danger-strong); }
.new-tag-form .error { flex-basis: 100%; }
.tag-status { font-size: var(--wao-font-caption); color: var(--wao-text-3); }
.list-summary { display: flex; justify-content: space-between; gap: 10px; margin: 4px 0 var(--wao-space-1); font-size: var(--wao-font-caption); color: var(--wao-text-3); }
.note-card {
  position:relative; box-sizing:border-box; min-width:0; background:var(--wao-bg-card);
  border:1px solid var(--wao-line); border-radius:var(--wao-radius-card);
  padding:var(--wao-space-3); margin-bottom:12px; contain:layout style; transition:border-color .16s, box-shadow .16s;
}
.note-card.system-generated { background: color-mix(in srgb, var(--note-system-color) 3%, var(--wao-bg-card)); border-color: color-mix(in srgb, var(--note-system-color) 12%, var(--wao-line-control)); }
.author.system-author { display: inline-flex; align-items: center; gap: 4px; color: var(--wao-primary-text); background: color-mix(in srgb, var(--wao-primary) 13%, var(--wao-bg-card)); padding: 3px 7px; border-radius: 6px; }
.system-visibility { display: flex; align-items: center; justify-content: space-between; gap: 12px; width: 100%; color: var(--wao-text-1); border: 0; background: transparent; padding: 4px 0; cursor: pointer; text-align: left; }
.system-switch-track { flex: none; width: 36px; height: 21px; border-radius: 11px; background: var(--wao-line-control); position: relative; }
.system-switch-track::after { content: ''; position: absolute; top: 3px; left: 3px; width: 15px; height: 15px; border-radius: 50%; background: var(--wao-bg-card); }
.system-visibility[aria-checked="true"] .system-switch-track { background: var(--wao-primary); }
.system-visibility[aria-checked="true"] .system-switch-track::after { left: 18px; }
.system-visibility:focus-visible { outline: 2px solid var(--wao-primary); outline-offset: 3px; border-radius: 4px; }
.note-card:hover, .note-card:focus-within { border-color:var(--wao-line-control); box-shadow:var(--wao-shadow-sm); }
.note-card.highlighted, .note-card.editing { border-color: var(--wao-primary); }
.note-card:focus-visible { outline: 2px solid var(--wao-primary); outline-offset: 3px; }
.note-meta { font-size: var(--wao-font-caption); color: var(--wao-text-3); margin-bottom: 16px; flex-wrap: wrap; gap: 5px 9px; }
.note-ai-tools { display: grid; grid-template-columns: repeat(5, minmax(0, 1fr)); gap: calc(var(--wao-space-1) / 2); }
.note-ai-tools .stage-icon {
  display: grid; place-items: center; gap: calc(var(--wao-space-1) / 2); padding: var(--wao-space-1) 0;
  border-radius: var(--wao-radius-control); color: var(--wao-text); font-size: var(--wao-font-help); line-height: 1.4;
}
.note-ai-tools i { font-size: var(--wao-font-title); color: var(--wao-primary-text); }
.note-ai-tools span, .note-ai-hint { color: var(--wao-text-3); font-size: var(--wao-font-caption); }
.note-ai-tools .stage-done span { color: var(--wao-success-strong); }
.note-ai-tools .stage-failed span, .card-quick-actions .card-delete-icon { color: var(--wao-danger-strong); }
.note-ai-tools .stage-running span { color: var(--wao-primary-text); }
.note-ai-tools button:enabled:is(:hover, :focus-visible) { background: var(--wao-bg-hover); }
.note-ai-hint { padding: var(--wao-space-1); text-align: center; }
.ai-links, .card-quick-actions { display: flex; flex-wrap:wrap; justify-content: space-between; border-top: 1px solid var(--wao-line); }
.ai-links button, .card-quick-actions button { display: flex; align-items: center; gap: var(--wao-space-1); min-height: 44px; font-size: var(--wao-font-help); }
.card-quick-actions .card-delete-icon:hover { background: var(--wao-danger-bg); }

.note-four-action { display:inline-flex; align-items:center; gap:4px; padding:5px 8px; border:0; border-radius:7px; background:var(--wao-bg-hover); color:var(--wao-primary-text); font-size: var(--wao-font-caption); cursor:pointer; opacity:0; visibility:hidden; }
.note-card:hover .note-four-action, .note-card:focus-within .note-four-action, .note-four-action.is-running { opacity:1; visibility:visible; }
@media (hover: none), (pointer: coarse) { .note-four-action { opacity:1; visibility:visible; } }
.note-four-action:disabled { cursor:default; color:var(--wao-text-faint); background:var(--wao-bg-sub); }
.note-four-action:focus-visible { outline:2px solid var(--wao-primary); outline-offset:2px; }

.workflow-status { margin: -6px 0 12px; color: var(--wao-text-3); font-size: var(--wao-font-caption); }
.workflow-status button { color: var(--wao-primary-text); text-decoration: underline; }

.note-meta-trailing { display: inline-flex; align-items: center; gap: 12px; margin-left: auto; white-space: nowrap; }
.note-count { position:absolute; width:1px; height:1px; overflow:hidden; clip-path:inset(50%); }
.author { color: var(--wao-text-2); font-size: var(--wao-font-caption); font-weight: 600; }
.saved { color: var(--wao-success-strong); margin-left: auto; }
.note-content { min-width: 0; }
.note-card:not(.expanded) .note-content :deep(.drawing-preview img) { max-height: 140px; }
.note-cover-images { display: grid; justify-items: start; gap: var(--wao-space-1); margin-bottom: var(--wao-space-2); }
.note-cover-image { display: block; width: fit-content; max-width: 100%; padding: 0; overflow: hidden; border: 1px solid var(--wao-line); border-radius: var(--wao-radius-control); background: var(--wao-bg-sub); cursor: zoom-in; transition: border-color .15s; }
.note-cover-image:hover { border-color: var(--wao-primary); }
.note-cover-image img { display: block; width: auto; max-width: 100%; height: auto; max-height: 280px; background: var(--wao-bg-sub); }
.note-card.expanded .note-cover-image img { max-height: 420px; }
.note-body :deep(.md-body .tiptap) { font-size: var(--wao-font-reading); }
.note-body { min-height: 0; overflow-wrap: anywhere; line-height: 1.75; font-size: var(--wao-font-body); }
.note-card.fixed-height .note-body { max-height: 170px; overflow: hidden; -webkit-mask-image: linear-gradient(to bottom, #000 calc(100% - 1.6em), transparent); mask-image: linear-gradient(to bottom, #000 calc(100% - 1.6em), transparent); }
.note-body :deep(img.md-img) { display: block; max-width: 100%; height: auto; margin: var(--wao-space-1) 0; border-radius: var(--wao-radius-control); cursor: zoom-in; }
.note-body :deep(img.md-img[alt="文章总览图"]),
.note-body :deep(img.md-img[alt="AI 自动生成配图"]) { display: none; }
.note-body :deep(.tiptap > img.md-img[alt="文章总览图"]:first-child + *),
.note-body :deep(.tiptap > img.md-img[alt="AI 自动生成配图"]:first-child + *) { margin-top: 0; }
.note-body :deep(.tiptap > :has(+ img.md-img[alt="文章总览图"]:last-child)),
.note-body :deep(.tiptap > :has(+ img.md-img[alt="AI 自动生成配图"]:last-child)) { margin-bottom: 0; }
.note-body :deep(.tiptap > :first-child), .reader-body :deep(.tiptap > :first-child) { margin-top: 0; }
.note-body :deep(.character-count) { display: none !important; }
.note-body :deep(pre), .note-body :deep(table) { max-width: 100%; overflow: auto; }
.note-image-lightbox { position: fixed; inset: 0; z-index: 1200; display: grid; place-items: center; padding: 32px; background: rgba(15, 18, 28, .82); cursor: zoom-out; }
.note-image-lightbox img { max-width: min(96vw, 1600px); max-height: 90vh; object-fit: contain; border-radius: 8px; box-shadow: 0 18px 56px rgba(0, 0, 0, .38); cursor: default; }
.note-image-close { position: fixed; top: 16px; right: 18px; width: 36px; height: 36px; border: 0; border-radius: 50%; background: rgba(255, 255, 255, .16); color: #fff; font-size: 20px; }
.note-image-close:hover { background: rgba(255, 255, 255, .28); color: #fff; }
.card-delete-confirm { position: fixed; z-index: 2300; box-sizing: border-box; display: flex; flex-direction: column; gap: 10px; max-height: calc(100dvh - 24px); overflow: auto; padding: 14px; border: 1px solid var(--wao-line-control); border-radius: 12px; background: var(--wao-bg-card); box-shadow: 0 12px 36px rgba(37,29,60,.18); color: var(--wao-text-2); font-size: var(--wao-font-caption); line-height: 1.6; white-space: normal; }
.card-delete-actions { display: flex; justify-content: flex-end; gap: 8px; }
.card-delete-offline { color: var(--wao-danger-strong); }
.card-delete-confirm button { border: 1px solid var(--wao-line-control); background: var(--wao-bg-card); }
.card-delete-confirm .card-delete-submit { border-color: var(--wao-danger-strong); color: var(--wao-danger-strong); font-weight: 600; }
.card-delete-error { margin: 6px 0 0; color: var(--wao-danger-strong); font-size: var(--wao-font-help); }
.empty { text-align: center; padding: 36px 12px; color: var(--wao-text-3); font-size: var(--wao-font-help); }
.error { color: var(--wao-danger-strong); font-size: var(--wao-font-help); }
.load-more { display: block; margin: 20px auto; }
.reader-toggle { border: 1px solid var(--wao-line-control); background: var(--wao-bg-card); white-space: nowrap; }
.reader-toggle i { margin-right: 5px; }
.note-read-action { display:inline-flex; align-items:center; gap:4px; padding:4px 0; font-size:var(--wao-font-help); color:var(--wao-text-3); }
.note-read-guide { flex:none; margin-left:auto; }
@media (hover: none), (pointer: coarse) { .note-read-guide { opacity: 1; pointer-events: auto; } .note-read-action { min-height: 44px; } }
@media (max-width: 400px) { .note-read-guide > span { display: none; } }
@media (prefers-reduced-motion: reduce) { .note-read-guide { transition: none; } }
.notes-reader { position: fixed; inset: 0; z-index: 1150; display: flex; flex-direction: column; background: var(--wao-bg-card); color: var(--wao-text-2); }
.reader-topbar { flex: none; display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; padding: 12px 20px; border-bottom: 1px solid var(--wao-line); }
.reader-topbar strong { display: flex; align-items: center; gap: 7px; color: var(--wao-text-1); font-size: var(--wao-font-body); }
.reader-topbar small { font-size: var(--wao-font-caption); font-weight: 400; color: var(--wao-text-3); }
.reader-layout-actions, .reader-mode-switch { display: flex; align-items: center; gap: 6px; }
.reader-layout-actions { flex-wrap: wrap; min-width: 0; }
.reader-copy-status { font-size: var(--wao-font-help); color: var(--wao-text-3); }
.reader-mode-switch { padding: 3px; border-radius: 9px; background: var(--wao-bg-sub); }
.reader-layout-actions button { min-height: 36px; display: inline-flex; align-items: center; justify-content: center; gap: 5px; padding: 6px 10px; border: 1px solid var(--wao-line-control); background: var(--wao-bg-card); white-space: nowrap; }
.reader-mode-switch button { border-color: transparent; background: transparent; font-size: var(--wao-font-body); }
.reader-mode-switch button[aria-pressed='true'] { color: var(--wao-primary-text); background: var(--wao-primary-soft); }
.reader-layout { flex: 1; min-height: 0; display: grid; grid-template-columns: clamp(140px, var(--reader-directory-width, 180px), calc((100vw - 332px) / 2)) 6px minmax(0, 1fr); position: relative; }
.reader-resizer { display: flex; align-items: center; justify-content: center; cursor: col-resize; touch-action: none; outline: none; z-index: 1; }
.reader-resizer span { width: 3px; height: 48px; border-radius: 3px; background: var(--wao-line-control); }
.reader-resizer:hover span, .reader-resizer:focus-visible span, .resizing .reader-resizer span { height: 80px; background: var(--wao-primary); }
.reader-resizer:focus-visible { outline: 2px solid var(--wao-primary); outline-offset: -2px; }
.reader-images-resizer { position: sticky; top: 0; height: calc(100dvh - 150px); }
.reader-layout.resizing { cursor: col-resize; user-select: none; }
.resizing .reader-directory, .resizing .reader-article, .resizing .reader-images { pointer-events: none; }
@media (max-width: 850px) { .reader-resizer { display: none; } }
.reader-directory { min-width: 0; overflow: auto; background: var(--wao-bg-sub); border-right: 1px solid var(--wao-line); padding: 16px 12px; }
.reader-directory-heading { display: flex; align-items: center; gap: 8px; padding: 0 8px 14px; font-size: var(--wao-font-body); }
.reader-directory-heading > span { color: var(--wao-text-3); font-size: var(--wao-font-caption); }
.reader-directory nav { display: grid; gap: 8px; }
.reader-directory nav button { display: block; width: 100%; padding: 13px; text-align: left; border: 1px solid transparent; background: transparent; white-space: normal; overflow-wrap: anywhere; }
.reader-directory nav button[aria-current='true'] { color: var(--wao-primary-text); border-color: var(--wao-primary); background: var(--wao-bg-card); }
.reader-directory nav strong { display: -webkit-box; -webkit-line-clamp: 3; -webkit-box-orient: vertical; overflow: hidden; font-weight: 600; line-height: 1.6; }
.reader-directory nav small { display: block; color: var(--wao-text-3); font-size: var(--wao-font-caption); margin-top: 8px; }
.reader-main { min-height: 0; min-width: 0; display: flex; flex-direction: column; }
.reader-page { flex: 1; min-height: 0; overflow: auto; overscroll-behavior: contain; }
.reader-columns { display: grid; grid-template-columns: minmax(0, 1fr) 6px clamp(180px, var(--reader-images-width, 238px), calc((100vw - 332px) / 2)); min-height: 100%; align-items: start; }
.reader-columns > .reader-images { position: sticky; top: 0; max-height: calc(100dvh - 150px); overflow: auto; overscroll-behavior: contain; }
.reader-article { min-width: 0; width: min(100%, 820px); box-sizing: border-box; margin: 0 auto; padding: 28px clamp(24px, 2vw, 32px); }
.reader-full .reader-article { width: min(100%, 1100px); }
.reader-full.reader-narrow .reader-article { width: min(100%, 650px); }
.reader-meta { display: flex; flex-wrap: wrap; align-items: center; gap: 12px; color: var(--wao-text-3); font-size: var(--wao-font-caption); }
.reader-meta span:first-child { color: var(--wao-text-2); font-weight: 650; }
.reader-meta + .reader-content { margin-top: var(--wao-space-3); }
.reader-tags { display: flex; flex-wrap: wrap; gap: 6px; margin: 10px 0 22px; }

.reader-body { min-width: 0; overflow-wrap: anywhere; font-size: var(--wao-font-reading); line-height: 1.8; }
.reader-article :deep(.md-body .tiptap) { font-size: var(--wao-font-reading); line-height: 1.8; }
.reader-body :deep(.character-count) { display: none; }
.notes-reader button:focus-visible { outline: 2px solid var(--wao-primary); outline-offset: 2px; }
.reader-body :deep(pre), .reader-body :deep(table) { max-width: 100%; overflow: auto; }
.reader-controls { flex: none; display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 12px 20px; border-top: 1px solid var(--wao-line); }
.reader-controls button { min-height: 36px; background: var(--wao-bg-card); border: 1px solid var(--wao-line-control); white-space: nowrap; }
.reader-controls > span { color: var(--wao-text-3); font-size: var(--wao-font-caption); }
.reader-directory-toggle, .reader-directory-close { display: none; }
@media (max-width: 650px) {
  .reader-topbar { position: relative; padding: 10px 12px; gap: 8px; }
  .reader-topbar strong { min-height: 36px; font-size: var(--wao-font-body); }
  .reader-copy-status { flex: 1; min-width: 0; padding-right: 64px; overflow-wrap: anywhere; }
  .reader-layout-actions { width: 100%; }
  .reader-layout-actions > button[aria-label="退出阅读模式"] { position: absolute; top: 10px; right: 12px; }
  .reader-topbar small { display: none; }
  .reader-layout-actions, .reader-mode-switch { gap: 3px; }
  .reader-layout-actions button { padding: 6px; min-height: 40px; }
  .reader-mode-switch button { font-size: var(--wao-font-caption); }
  .reader-layout { grid-template-columns: minmax(0, 1fr); }
  .reader-directory { display: none; }
  .directory-open .reader-directory { display: block; position: absolute; inset: 0; z-index: 2; background: var(--wao-bg-card); }
  .reader-directory-close { display: inline-flex; margin-left: auto; min-height: 40px; align-items: center; }
  .reader-directory-toggle { flex: none; display: flex; gap: 8px; align-items: center; min-height: 44px; padding: 8px 16px; background: var(--wao-bg-sub); border-bottom: 1px solid var(--wao-line); border-radius: 0; }
  .reader-directory-toggle span { color: var(--wao-text-3); font-size: var(--wao-font-caption); }
  .reader-article { padding: 22px 18px; }
  .reader-controls { padding: 10px 12px; }
  .reader-controls small { display: none; }
}
@media (min-width: 651px) and (max-width: 850px) {
  .reader-layout { grid-template-columns: 140px minmax(0, 1fr); }
  .reader-columns { grid-template-columns: minmax(0, 1fr) 190px; }
  .reader-directory { padding: 12px 6px; }
  .reader-directory nav button { padding: 10px 8px; }
  .reader-article { padding: 22px 18px; }
}
@media (max-width: 650px) {
  .reader-layout { grid-template-columns: minmax(0, 1fr); }
  .reader-columns { grid-template-columns: minmax(0, 1fr); }
  .reader-columns > .reader-images { position: static; max-height: none; overflow: visible; }
}

.notes-back-top { position: fixed; right: 28px; bottom: 28px; z-index: 30; display: grid; place-items: center; width: 44px; height: 44px; padding: 0; border: 1px solid color-mix(in srgb, var(--wao-primary) 24%, transparent); border-radius: 50%; background: var(--wao-bg-card); color: var(--wao-primary-text); box-shadow: 0 8px 24px rgba(40, 48, 90, .16); font-size: 20px; animation: notes-rocket-in .2s ease-out; }
.notes-back-top:hover { transform: translateY(-2px); box-shadow: 0 12px 28px rgba(40, 48, 90, .22); }
.notes-back-top:focus-visible { outline: 3px solid var(--wao-primary); outline-offset: 3px; }
@keyframes notes-rocket-in { from { opacity: 0; transform: translateY(8px) scale(.86); } to { opacity: 1; transform: translateY(0) scale(1); } }
@container app-main (min-width: 901px) {
  .notes-page { height: 100%; min-height: 0; display: flex; flex-direction: column; overflow: hidden; padding-bottom: 20px; }
  .page-heading { flex: none; }
  .heading-title { gap: 8px; flex-wrap: wrap; }
  .notes-workspace { flex: 1; min-height: 0; align-items: stretch; overflow: hidden; }
  .writing-pane { position: static; min-height: 0; display: flex; flex-direction: column; overflow: auto; overscroll-behavior: contain; }
  .writing-pane :deep(.note-composer:not(.fullscreen)) { flex: 1; min-height: 0; max-height: none; }
  .notes-list { min-height: 0; overflow-y: auto; overscroll-behavior: contain; scrollbar-gutter: stable; }
}
@container app-main (max-width: 900px) { .writing-resizer { display: none; } .notes-page { height: auto; display: block; overflow: visible; padding: 20px; } .notes-workspace { display: grid; gap: var(--wao-space-2); grid-template-columns: minmax(0, 1fr); overflow: visible; } .writing-pane { position: static; min-height: 0; overflow: visible; } .writing-pane :deep(.note-composer:not(.fullscreen)) { min-height: 270px; max-height: none; } .notes-list { overflow: visible; border-left: 0; border-top: 1px solid var(--wao-line); padding: 0 10px 24px; } .search { flex: 1 1 50%; } }
@media (max-width: 760px) {
  .page-heading { gap: 8px; }
  .heading-title { gap: 8px; flex-wrap: wrap; }
  .writing-toggle, .toolbar button, .reader-toggle { min-height: 44px; }
  .writing-pane :deep(.note-composer:not(.fullscreen) .md-body) { min-height: 120px !important; }
  .notes-list { padding: 0 0 24px; }
  .notes-page .note-body :deep(.md-body .tiptap), .notes-page .reader-article :deep(.md-body .tiptap) { font-size: var(--wao-font-card-title); line-height: 1.7; }
}
@container app-main (max-width: 600px) { .notes-page { padding: 16px 12px 40px; } .note-card { padding: 14px 12px 16px; } .reader-toggle { padding: 7px; } .reader-toggle span { display: none; } .list-summary { flex-wrap: wrap; } }
@container app-main (max-width: 600px) { .note-content.has-images { grid-template-columns: minmax(0, 1fr); gap: var(--wao-space-1); } .note-images:not(.expanded) { display: flex; flex-wrap: nowrap; align-items: flex-start; max-height: none; overflow-x: auto; gap: var(--wao-space-1); padding-top: var(--wao-space-1); border-top: 1px solid var(--wao-line); } .note-images:not(.expanded) .note-image-item { flex: 0 0 104px; } .note-images-count { flex: none; align-self: center; } }
@media (hover: none) { .note-read-action { opacity: 1; visibility: visible; } .note-card:hover { transform: none; } }
@container app-main (max-width: 600px) {
  .search { flex: 1 1 100%; }
  .filter-control { display: contents; }

}
@media (prefers-reduced-motion: reduce) { .note-card, .notes-back-top { transition: none; animation: none; } }
.search button { flex: none; white-space: nowrap; border: 0; background: transparent; color: var(--wao-primary-text); cursor: pointer; padding: 4px; }
.note-search-hit { width: 100%; text-align: left; white-space: pre-wrap; overflow-wrap: anywhere; border: 0; border-radius: 6px; background: var(--wao-bg-sub); color: var(--wao-text-3); padding: 8px; margin: 6px 0; cursor: pointer; }
.note-search-hit mark { background: var(--wao-warning-bg); color: var(--wao-warning-strong); }

.note-edit-action { display: inline-flex; align-items: center; gap: 5px; min-height: 32px; color: var(--wao-primary-text); background: var(--wao-bg-hover); font-size: var(--wao-font-caption); white-space: nowrap; opacity: 0; visibility: hidden; }
.note-card:hover .note-edit-action, .note-card:focus-within .note-edit-action { opacity: 1; visibility: visible; }
@media (hover: none) { .note-edit-action { opacity: 1; visibility: visible; } }
.notes-page button:focus-visible { outline: 2px solid var(--wao-primary); outline-offset: 2px; }
@container app-main (max-width: 600px) {
  .note-meta-trailing { flex-wrap: wrap; gap: 6px; max-width: 100%; }
  .note-edit-action { min-height: 40px; padding: 8px 10px; }

  .note-count { margin-left: auto; }
}
@container app-main (max-width:600px){.notes-settings-toggle{padding:8px;min-width:40px}.notes-settings-toggle span,.notes-trash-toggle span{display:none}}

</style>

<style scoped>
.companion-resizer { display:none; }
@media(max-width:760px){.writing-pane :deep(.ai-companion.mobile-open){max-height:none;min-height:0}}
@container app-main (max-width:900px){.writing-pane{display:flex;flex-direction:column;gap:14px}.writing-pane :deep(.ai-companion){flex:none;max-height:660px}.writing-pane :deep(.note-composer:not(.fullscreen)){max-height:none}}
@media(hover:none),(pointer:coarse){.companion-receipt{opacity:1;visibility:visible;min-height:44px}}
</style>

<style scoped>
/* 手机先读内容；次要操作按需展开，保留原有按钮与状态。 */
@media (max-width: 760px) {
  .note-content.has-images { display: flex; flex-direction: column; gap: 12px; }
  .note-content.has-images > .note-body { width: 100%; }
  .note-images, .note-images.expanded { display: flex; flex-wrap: nowrap; align-items: flex-start; gap: var(--wao-space-1); width: 100%; max-height: none; overflow-x: auto; padding: var(--wao-space-1) 0 0; border-left: 0; border-top: 1px solid var(--wao-line); }
  .note-images-count { flex: none; align-self: center; }
  .note-image-item { flex: 0 0 108px; }
  .note-read-guide { position: static; margin-top: 8px; }
  .note-read-guide > span { display: none; }
  .note-read-action { min-height: 44px; opacity: 1; visibility: visible; }
  .note-read-guide { opacity: 1; visibility: visible; pointer-events: auto; }
  .list-toolbar .search { min-height: 44px; }
  .list-toolbar > button { min-width: 44px; min-height: 44px; }
}
</style>

<style scoped>
.writing-pane { display:flex; flex-direction:column; gap:0; }
.writing-pane :deep(.note-composer:not(.fullscreen)) { flex:1; }
.list-toolbar { justify-content:flex-end; position:sticky; top:0; z-index:10; margin-block:0; padding:12px 0; background:var(--wao-bg-sub); }
.list-toolbar > button, .list-toolbar .filter-toggle, .heading-title .writing-toggle, .notes-page-actions > button {
  display:inline-flex; align-items:center; justify-content:center; min-width:34px; min-height:34px;
  padding:4px; background:transparent; border:0; color:var(--wao-text-2); font-size:var(--wao-font-section);
}
.list-toolbar button:hover, .heading-title button:hover { background:var(--wao-bg-hover); }
.heading-title { width:100%; }
.heading-title .daily-note-count { margin-left:auto; order:1; }
.heading-title .notes-page-actions { order:2; }
.writing-region-toggle i { margin:0; }
.notes-page-actions-panel button, .sort-options button { width:100%; min-height:36px; border:0; text-align:left; color:var(--wao-text); }
.sort-options button { display:flex; align-items:center; justify-content:space-between; }
.tags-toolbar, .tag-filter-scroll, .tag-filter { display:flex; align-items:center; gap:6px; min-width:0; }
.tags-toolbar { margin:var(--wao-space-1) 0 var(--wao-space-2); }
.tag-filter-scroll { overflow-x:auto; scrollbar-width:thin; padding:2px; }
.tag-filter { flex:none; padding:0; max-width:100%; border-radius:var(--wao-radius-pill); background:transparent; font-size:var(--wao-font-caption); white-space:nowrap; }
.tag-filter:hover { background:transparent; }
.tag-filter :deep(.label-chip) { padding:2px 9px; transition:outline-color .14s; }
.tag-filter-untagged { display:inline-flex; align-items:center; padding:2px 9px; border:1px solid var(--wao-line); border-radius:var(--wao-radius-pill); background:var(--wao-bg-card); color:var(--wao-text-2); font:400 var(--wao-font-caption)/1.5 var(--wao-font); }
.tag-filter-count { flex:none; margin-left:4px; font-size:var(--wao-font-caption); font-variant-numeric:tabular-nums; color:var(--wao-text-3); opacity:.85; }
.tag-filter:hover :deep(.label-chip), .tag-filter:hover .tag-filter-untagged { outline:1px solid var(--wao-line-strong); outline-offset:1px; }
.tag-filter[aria-pressed=true] { background:transparent; }
.tag-filter[aria-pressed=true] :deep(.label-chip), .tag-filter[aria-pressed=true] .tag-filter-untagged { outline:1px solid var(--wao-primary); outline-offset:1px; }
.tag-manage-trigger { flex:none; display:inline-grid; place-items:center; width:28px; height:28px; padding:0; border-radius:var(--wao-radius-control); color:var(--wao-text-3); }
.tag-manage-trigger:hover { background:var(--wao-bg-hover); color:var(--wao-primary-text); }
.note-meta .card-action-slot { display:flex; align-items:center; gap:6px; min-width:0; flex-wrap:wrap; }
.note-meta .note-meta-trailing:empty { display:none; }
.note-card-actions { display:flex; margin-left:auto; }
.note-card-actions button { display:grid; place-items:center; width:34px; height:34px; padding:0; color:var(--wao-text); font-size:var(--wao-font-section); }
.note-card-footer { display:flex; align-items:center; gap:var(--wao-space-1); min-width:0; }
.note-card-footer:not(:empty) { margin-top:var(--wao-space-2); }
.card-tags { display:flex; gap:6px; flex-wrap:wrap; min-width:0; }
.card-tags button { display:inline-flex; align-items:center; padding:0; max-width:100%; min-width:0; }
.card-tags button:is(:hover,[aria-pressed=true]) .label-chip { outline:1px solid var(--wao-text-3); outline-offset:1px; }
.compact-workflow { font-size:var(--wao-font-caption); overflow-wrap:anywhere; margin:0; }
.compact-workflow button { padding:0; font:inherit; }
.note-body :deep(.tiptap > :last-child) { margin-bottom:0; }

@container app-main (min-width: 901px) {
  .notes-workspace { grid-template-rows:auto minmax(0,1fr); }
  .notes-workspace:not(.writing-collapsed) .page-heading { grid-area:1 / 1; margin:0 0 var(--wao-space-2); min-height:44px; }
  .writing-pane { grid-area:2 / 1; }
  .writing-resizer { grid-area:1 / 2 / -1 / 3; }
  .notes-workspace:not(.writing-collapsed) .notes-list { grid-area:1 / 3 / -1 / 4; }
  .notes-list { padding-inline:clamp(36px,4cqi,68px); }
  .writing-collapsed .notes-list { padding-inline:max(56px, (100% - 840px) / 2); }
}
@media (hover:hover) and (pointer:fine) {
  .note-card-actions { opacity:0; pointer-events:none; }
  .note-card:is(:hover,:focus-within,.delete-confirming) .note-card-actions { opacity:1; pointer-events:auto; }
  @container app-main (min-width:901px) {
    .notes-list { padding-right:max(52px,4cqi); }
    .note-card-actions { position:absolute; top:0; left:100%; padding-left:8px; flex-direction:column; gap:8px; }
    .note-card-actions button { background:var(--wao-bg-card); border:1px solid var(--wao-line); border-radius:var(--wao-radius-control); }
    .note-card-actions button:hover { background:var(--wao-bg-hover); color:var(--wao-primary-text); }
  }
}
@media (hover:none), (pointer:coarse) {
  .note-card-actions button, .tags-toolbar button, .list-toolbar button, .notes-page-actions button,
  .sort-options button, .card-tags button { min-height:44px; min-width:44px; }
}
@container app-main (max-width:900px) {
  .note-meta { gap:4px; margin-bottom:var(--wao-space-1); }
  .note-meta-trailing { display:contents; }
  .note-meta .saved { order:3; }
  .note-card-footer { flex-wrap:wrap; }
  .list-toolbar .search { flex:1 1 100%; order:1; }
  .notes-list { padding-inline:var(--wao-space-1); }
}

.reader-article :deep(.note-composer.contained) { border:0; padding:0; min-height:65dvh; }
@container app-main (min-width:901px) {.writing-pane { display:flex; overflow:hidden; } .writing-pane :deep(.note-composer:not(.fullscreen)) { height:100%; min-height:0; max-height:none; box-sizing:border-box; } .writing-pane :deep(.editor-space), .writing-pane :deep(.md-body) { min-height:0!important; max-height:none; }}
@container app-main (max-width:900px) {.list-toolbar { top:0; margin-top:0; } }
</style>

<style scoped>
.reader-layout-actions{gap:10px;flex-wrap:nowrap}.reader-mode-switch{background:var(--wao-bg-sub);border:1px solid var(--wao-line);padding:3px;border-radius:9px;gap:2px}.reader-mode-switch button{border:0;background:transparent}.reader-mode-switch button[aria-pressed="true"]{background:var(--wao-bg-card);box-shadow:0 1px 4px rgb(20 24 45 / .06)}.reader-more{position:relative;flex:none}.reader-more summary{display:flex;align-items:center;gap:5px;min-height:36px;box-sizing:border-box;padding:6px 10px;border:1px solid var(--wao-line-control);border-radius:7px;cursor:pointer;font-size:var(--wao-font-help);color:var(--wao-text-3);list-style:none}.reader-more summary::-webkit-details-marker{display:none}.reader-more summary:focus-visible{outline:2px solid var(--wao-primary);outline-offset:2px}.reader-more-panel{position:absolute;right:0;top:calc(100% + 8px);width:190px;padding:6px;display:grid;gap:2px;border:1px solid var(--wao-line-control);border-radius:10px;background:var(--wao-bg-card);box-shadow:var(--wao-shadow-pop);z-index:100}.reader-more-panel button{justify-content:flex-start;border:0;min-height:38px;background:transparent}.reader-more-panel button:hover{background:var(--wao-bg-hover)}.reader-more-panel button:has(.ri-delete-bin-line){color:var(--wao-danger-strong);border-top:1px solid var(--wao-line);border-radius:0;margin-top:4px}.reader-copy-status{max-width:200px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}@media(max-width:760px){.reader-layout-actions{gap:6px;flex-wrap:wrap;padding-right:44px}.reader-mode-switch button{padding:6px 8px}.reader-more-panel{right:0;max-height:55dvh;overflow:auto}.reader-copy-status{display:none}}
</style>

<style scoped>
.notes-page-actions { display:block; position:relative; }
.notes-page-actions-panel { position:absolute; top:calc(100% + 6px); right:0; z-index:30; display:grid; width:160px; padding:6px; border:1px solid var(--wao-line-control); border-radius:10px; background:var(--wao-bg-card); box-shadow:var(--wao-shadow-pop); }
.notes-page-actions-panel button { display:flex; align-items:center; gap:8px; text-align:left; }
@media(max-width:760px) {
  .page-heading { margin-bottom:8px; gap:4px; }
  .heading-title { flex:1 1 100%; flex-wrap:nowrap; gap:6px; }
  .heading-title h1 { font-size: var(--wao-font-title); gap:6px;  font-weight: var(--wao-weight-heading); line-height: var(--wao-line-heading);}
  .heading-title .daily-note-count { min-width:0; padding:5px 6px; font-size: var(--wao-font-caption); white-space:normal; }
  .daily-count-label, .heading-title .notes-settings-toggle, .heading-title .notes-trash-toggle, .writing-region-toggle span { display:none; }
  .heading-title .writing-region-toggle { flex:none; margin-left:auto; min-width:44px; min-height:44px; padding:8px; }
  .writing-region-toggle i { margin:0; }
  .notes-page-actions { display:block; flex:none; }
  .notes-page-actions button { min-width:44px; min-height:44px; }
  .filter-toggle, .filter-options button, .filter-group select, .system-visibility, .list-toolbar > button, .reader-layout-actions button, .reader-more summary, .workflow-status button { min-height:44px; }
  .note-more-actions { min-width:44px; min-height:44px; }
  .search { min-height:44px; box-sizing:border-box; }
  .search input { font-size:var(--wao-font-card-title); }
  .writing-pane :deep(.note-composer:not(.fullscreen)) { min-height:270px; }
}
.focus-note-summary { display:flex; align-items:baseline; flex-wrap:wrap; gap:var(--wao-space-1); }
.note-card.compact-focus { padding:var(--wao-space-2); }
.compact-focus .note-meta { gap:0; margin-bottom:var(--wao-space-1); }
.compact-focus .note-card-footer { padding:0; min-height:0; }
.compact-focus .note-card-footer .card-tags { justify-content:flex-end; }
@media(min-width:761px) { .compact-focus .note-card-text-action { padding-top:0; padding-bottom:0; } }

.notes-list-controls { display: contents; }
.note-stack { display: contents; }
.notes-page.gallery { height: 100%; padding: 0; overflow: hidden; background: var(--wao-bg-sub); }
.notes-page.gallery.unified-tabs .notes-workspace { grid-template: minmax(0, 1fr) / minmax(0, 1fr); }
.gallery .notes-workspace { height: 100%; grid-template: auto minmax(0, 1fr) / minmax(0, 1fr); gap: 0; }
.gallery .page-heading { width: 100%; max-width: 1200px; box-sizing: border-box; margin: 0 auto; padding: var(--wao-space-2) var(--wao-space-3) var(--wao-space-1); }
.gallery .notes-workspace .notes-list { min-height: 0; overflow-y: auto; padding: 0 var(--wao-space-3) var(--wao-space-4); border: 0; }
.gallery .notes-list-controls { display: flex; align-items: center; justify-content: space-between; gap: var(--wao-space-2); position: sticky; top: 0; z-index: 10; width: 100%; max-width: 1200px; margin: 0 auto var(--wao-space-1); padding: var(--wao-space-1) 0; background: var(--wao-bg-sub); }
.gallery .notes-list-controls.search-active { flex-wrap: wrap; }
.gallery .notes-list-controls .tags-toolbar { flex: 1 1 auto; min-width: 0; margin: 0; }
.gallery .notes-list-controls .list-toolbar { position: static; flex: none; padding: 0; margin: 0; margin-left: auto; background: transparent; }
.gallery .notes-list-controls.search-active .list-toolbar { flex: 1 1 280px; }
.gallery .list-summary,
.gallery .empty,
.gallery .load-more,
.gallery .notes-list > .error,
.gallery .notes-list > .tag-status { width: 100%; max-width: 1200px; margin-inline: auto; box-sizing: border-box; }
.gallery .load-more { width: auto; }
.note-stream { display: flex; align-items: flex-start; gap: var(--wao-space-2); width: 100%; max-width: 1200px; margin: 0 auto; }
.note-masonry-col { flex: 1 1 0; min-width: 0; display: flex; flex-direction: column; gap: var(--wao-space-2); }
.note-stream-composer :deep(.note-composer:not(.fullscreen)) { min-height: 460px; max-height: none; padding: var(--wao-space-2) calc(var(--wao-space-2) + 4px); }
.note-stream-composer :deep(.note-composer:not(.fullscreen) .composer-heading) { margin-bottom: var(--wao-space-1); }
.note-stream-composer :deep(.note-composer:not(.fullscreen) .composer-heading button) { min-width: 28px; min-height: 28px; }
.note-stream-composer :deep(.note-composer:not(.fullscreen) .editor-space),
.note-stream-composer :deep(.note-composer:not(.fullscreen) .composer-editor-layout),
.note-stream-composer :deep(.note-composer:not(.fullscreen) .composer-editor-main),
.note-stream-composer :deep(.note-composer:not(.fullscreen) .md),
.note-stream-composer :deep(.note-composer:not(.fullscreen) .md-editor-wrap) { flex: 1 1 auto; }
.note-stream-composer :deep(.note-composer:not(.fullscreen) .md-body) { flex: 1 1 auto; min-height: 300px !important; max-height: min(64dvh, 560px); overflow-x: hidden; overflow-y: auto; }
.note-stream-composer :deep(.note-composer:not(.fullscreen) .md-body .tiptap) { min-height: 300px; height: auto; font-size: var(--wao-font-body); line-height: var(--wao-line-body); }
.note-stream-composer :deep(.note-composer:not(.fullscreen) .composer-footer) { margin-block-start: var(--wao-space-1); padding-block-start: var(--wao-space-1); }
.note-stream-composer :deep(.note-composer:not(.fullscreen) .composer-footer-row) { display: flex; align-items: center; flex-wrap: wrap; gap: var(--wao-space-1); }
.note-stream-composer :deep(.note-composer:not(.fullscreen) .note-polish) { order: 1; min-height: 28px; gap: 5px; font-size: var(--wao-font-caption); color: var(--wao-text-3); }
.note-stream-composer :deep(.note-composer:not(.fullscreen) .note-polish-track) { width: 26px; height: 15px; padding: 2px; background: var(--wao-line-strong); transition: background .15s; }
.note-stream-composer :deep(.note-composer:not(.fullscreen) .note-polish-track::after) { width: 11px; height: 11px; }
.note-stream-composer :deep(.note-composer:not(.fullscreen) .note-polish input:checked + .note-polish-track) { background: var(--wao-note-save); }
.note-stream-composer :deep(.note-composer:not(.fullscreen) .identity-trigger.wao-button) { order: 2; min-width: 28px; width: 28px; min-height: 28px; height: 28px; padding: 0; border-color: transparent; background: transparent; color: var(--wao-text-3); font-size: var(--wao-font-body); }
.note-stream-composer :deep(.note-composer:not(.fullscreen) .identity-trigger.wao-button:hover) { background: var(--wao-bg-hover); border-color: transparent; color: var(--wao-primary-text); }
.note-stream-composer :deep(.note-composer:not(.fullscreen) .composer-feedback) { order: 3; flex: 0 1 auto; margin-left: auto; gap: 6px; font-size: var(--wao-font-caption); color: var(--wao-text-weak); }
.note-stream-composer :deep(.note-composer:not(.fullscreen) .save-hint) { font-size: var(--wao-font-caption); color: var(--wao-text-3); }
.note-stream-composer :deep(.note-composer:not(.fullscreen) .save-note.wao-button) { order: 4; min-height: 28px; height: 28px; padding: 0 12px; border: 1px solid var(--wao-note-save); border-radius: var(--wao-radius-control); background: var(--wao-note-save); color: var(--wao-on-primary); font-size: var(--wao-font-caption); font-weight: 500; transition: background .15s, border-color .15s, color .15s; }
.note-stream-composer :deep(.note-composer:not(.fullscreen) .save-note.wao-button:hover:not(:disabled)) { background: var(--wao-note-save-hover); border-color: var(--wao-note-save-hover); }
.note-stream-composer :deep(.note-composer:not(.fullscreen) .save-note.wao-button:disabled) { background: var(--wao-bg-card); border-color: var(--wao-line-control); color: var(--wao-text-faint); opacity: 1; }
@media (max-width: 760px), (hover: none), (pointer: coarse) {
  .note-stream-composer :deep(.note-composer:not(.fullscreen) .save-hint) { display: none; }
  .tag-filter-scroll { scrollbar-width: none; }
  .tag-filter-scroll::-webkit-scrollbar { display: none; }
  .tag-filter { min-height: 36px; }
  .tag-filter :deep(.label-chip),
  .tag-filter .tag-filter-untagged { min-height: 36px; display: inline-flex; align-items: center; padding: 4px 12px; }
}
@media (hover: none), (pointer: coarse) {
  .note-stream-composer :deep(.note-composer:not(.fullscreen) .composer-heading button),
  .note-stream-composer :deep(.note-composer:not(.fullscreen) .identity-trigger.wao-button),
  .note-stream-composer :deep(.note-composer:not(.fullscreen) .save-note.wao-button),
  .note-stream-composer :deep(.note-composer:not(.fullscreen) .note-polish) { min-height: 44px; height: auto; }
  .note-stream-composer :deep(.note-composer:not(.fullscreen) .identity-trigger.wao-button) { min-width: 44px; width: 44px; }
}
.note-stream .note-card { display: flex; flex-direction: column; margin: 0; padding: var(--wao-space-2) calc(var(--wao-space-2) + 4px); }
.note-stream .note-card.expanded { border-color: var(--wao-primary-line); }
.note-stream .note-meta { margin-bottom: var(--wao-space-1); gap: 6px; }
.note-stream .note-card-actions { position: static; flex-direction: row; gap: 2px; padding: 0; }
.note-stream .note-card-actions button { width: 30px; height: 30px; border: 0; background: transparent; }
.note-stream .note-card-actions button:hover { background: var(--wao-bg-hover); color: var(--wao-primary-text); }
@media (hover: none), (pointer: coarse) {
  .note-stream .note-card-actions button { width: 44px; height: 44px; }
}
.note-stream .note-card.fixed-height .note-body { max-height: 320px; }
.note-stream .note-card:not(.expanded) .note-body :deep(.md-body .tiptap) { font-size: var(--wao-font-body); line-height: var(--wao-line-body); }
.note-stream .note-card.expanded .note-body :deep(.md-body .tiptap) { font-size: var(--wao-font-body); line-height: var(--wao-line-body); }
.note-stream .note-card-footer:not(:empty) { margin-top: var(--wao-space-2); padding-top: var(--wao-space-1); flex-wrap: wrap; }
.note-stream .note-card-text-action { padding: 0; }
@container kb-workspace (max-width: 760px) {
  .note-stream { flex-direction: column; }
  .note-masonry-col { width: 100%; }
  .note-stream-composer :deep(.note-composer:not(.fullscreen)) { min-height: 240px; }
  .note-stream-composer :deep(.note-composer:not(.fullscreen) .md-body) { min-height: 140px !important; }
  .note-stream-composer :deep(.note-composer:not(.fullscreen) .md-body .tiptap) { min-height: 140px; }
  .gallery .page-heading { padding-inline: var(--wao-space-2); }
  .gallery .notes-workspace .notes-list { padding-inline: var(--wao-space-2); }
  .gallery .notes-list-controls { flex-wrap: wrap; gap: var(--wao-space-1); }
  .gallery .notes-list-controls .tags-toolbar { order: 2; flex-basis: 100%; }
  .gallery .notes-list-controls .list-toolbar { order: 1; width: 100%; }
}
@container kb-workspace (max-width: 610px) {
  .gallery .page-heading { padding-inline: var(--wao-space-1); }
  .gallery .notes-workspace .notes-list { padding-inline: var(--wao-space-1); }
  .note-stream .note-card { padding: var(--wao-space-2); }
}
.note-image-lightbox img { max-height: calc(100dvh - 150px); transform-origin: center; }
.reader-layout-actions button.is-speaking {
  background: var(--wao-speech-pill-active-bg);
  border-color: var(--wao-speech-pill-active-line);
  color: var(--wao-speech-pill-active-fg);
}
.reader-page.has-speech-bar {
  padding-bottom: 92px;
}
.reader-body :deep(.wao-speech-active-block) {
  background: var(--wao-speech-highlight-bg);
  border-radius: var(--wao-radius-control);
  box-shadow: var(--wao-speech-highlight-ring);
  padding-inline: var(--wao-space-1);
  margin-inline: calc(var(--wao-space-1) * -1);
  transition: background-color 0.2s ease, box-shadow 0.2s ease;
}
.note-card-backlinks,
.reader-backlinks {
  margin-top: var(--wao-space-2);
  padding: var(--wao-space-1) var(--wao-space-2);
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-sub);
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.reader-bl-toggle {
  display: flex;
  align-items: center;
  justify-content: space-between;
  width: 100%;
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--wao-text-2);
  cursor: pointer;
}
.note-bl-heading {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: var(--wao-font-caption);
  font-weight: 600;
  color: var(--wao-text-2);
}
.note-bl-heading i {
  color: var(--wao-primary-text);
}
.reader-bl-list {
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.note-bl-item {
  display: flex;
  align-items: center;
  gap: var(--wao-space-1);
  width: 100%;
  padding: 5px 6px;
  border: 0;
  border-radius: var(--wao-radius-control);
  background: transparent;
  color: var(--wao-text);
  font-size: var(--wao-font-caption);
  text-align: left;
  cursor: pointer;
}
.note-bl-item:hover {
  background: var(--wao-bg-hover);
}
.note-bl-item > i:first-child {
  flex: none;
  color: var(--wao-primary-text);
}
.note-bl-title {
  flex: none;
  max-width: 160px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-weight: 500;
  color: var(--wao-primary-text);
}
.note-bl-sep {
  flex: none;
  color: var(--wao-text-3);
}
.note-bl-chev {
  flex: none;
  color: var(--wao-text-3);
  font-size: var(--wao-font-body);
}
.note-bl-snippet {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--wao-text-3);
}
.note-bl-arrow {
  flex: none;
  color: var(--wao-text-3);
}
:deep(.note-backlink-jump-highlight) {
  background: var(--wao-speech-highlight-bg);
  box-shadow: var(--wao-speech-highlight-ring);
  border-radius: var(--wao-radius-control);
  transition: background-color 0.24s ease, box-shadow 0.24s ease;
}
@media (prefers-reduced-motion: reduce) {
  :deep(.note-backlink-jump-highlight) {
    transition: none;
  }
}
</style>
