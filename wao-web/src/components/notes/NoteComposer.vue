<script setup lang="ts">
import { DOCUMENT_EDITOR_FEATURES } from '@/config/documentEditor'
import { coalescedDraftWriter } from '@/utils/coalescedDraftWriter'
import DigitalIdentitySettings from '@/components/ui/DigitalIdentitySettings.vue'
import WaoButton from '@/components/ui/WaoButton.vue'
import type { IdentitySelection } from '@/api/digitalMembers'
import { computed, defineAsyncComponent, defineComponent, h, nextTick, onBeforeUnmount, onMounted, ref, useId, watch } from 'vue'
import { useDataStore } from '@/stores/data'
import { usePreferenceStore } from '@/stores/preferences'
import { useSessionStore } from '@/stores/session'
import { apiCreateNoteTag, apiPatchDoc, fetchDoc } from '@/api/board'
import { saveCompanionDraft } from '@/api/noteAiCompanion'
import { legacyProjection, resolvedRichContent } from '@/utils/richDoc'
import { rebaseNoteDraft } from '@/utils/rebaseNoteDraft'
import { latestNoteContent, type NoteDraftSnapshot } from '@/utils/latestNoteContent'
import { readNoteDraft, writeNoteDraft, removeNoteDraft } from '@/utils/noteDraftStorage'
import NoteWidthSwitch from './NoteWidthSwitch.vue'
import NoteImageNavigator from '@/components/notes/NoteImageNavigator.vue'
import { useImagePreviewRotation } from '@/composables/useImagePreviewRotation'
import NoteReadingImages from './NoteReadingImages.vue'
import { useNoteImageMode } from '@/composables/noteImageMode'
import { useOverlayDismiss } from '@/composables/overlayDismiss'
import { notePreviewImages, type NotePreviewImage } from '@/utils/notePreviewImages'
import NoteTagContextMenu from './NoteTagContextMenu.vue'
import TaskLabelChip from '@/components/task/TaskLabelChip.vue'
import NoteComposerTags from './NoteComposerTags.vue'
import { replaceTagNames, useNoteTagChanges } from '@/utils/noteTagChanges'
import { useNoteWritingWidth } from '@/composables/noteWritingWidth'
import { useSaveBeforeRefresh } from '@/composables/saveBeforeRefresh'
import { useMobileVisualViewport } from '@/composables/mobileVisualViewport'
import { captureCompanionTicket, respondWithCompanion } from '@/composables/quietCompanions'
import type { Doc, FileItem, RichDocContent } from '@/types'
import { hasSketchInk, type NoteSketchDraft } from '@/utils/noteSketch'
import type { QuickNoteBridge } from './quickNoteBridge'
import type { NoteSubmission } from '@/api/dayWorkspace'

const props = withDefaults(defineProps<{ note?: Doc; writingPane?: boolean; sketchEnabled?: boolean; loading?: boolean; tagOptions?: string[]; tagCounts?: Map<string | null, number>; inline?: boolean; autofocus?: boolean; focusRequest?: number; expanded?: boolean; initialFullscreen?: boolean; initialPosition?: number; initialViewportTop?: number; searchTerm?: string; searchRequest?: string; draftScope?: string; quickBridge?: QuickNoteBridge; quickLayout?: boolean; submitNote?: (request: NoteSubmission) => Promise<Doc>; compact?: boolean; contained?: boolean; active?: boolean }>(), { active: true })
const emit = defineEmits<{ saved: [id: string]; close: []; 'tag-created': [name: string]; 'draft-change': [draft: NoteDraftSnapshot | null]; 'saving-change': [saving: boolean]; 'fullscreen-change': [fullscreen: boolean]; 'exit-cancelled': []; 'image-reference': [index: number] }>()
const NoteSketchDialog = defineAsyncComponent(() => import('./NoteSketchDialog.vue'))
const MarkdownEditor = defineAsyncComponent({
  loader: () => import('@/components/ui/MarkdownEditor.vue'),
  loadingComponent: defineComponent({ setup: () => () => h('div', { 'aria-busy': 'true', class: 'wao-read-placeholder' }) }),
})
const noteEditor = ref<{ flush?: () => void; toggleTaskList?: () => void; chooseImage?: () => void; chooseAttachment?: () => void; finishNoteUploads?: () => Promise<boolean>; hasNoteUploads?: () => boolean; drawingPosition?: () => number | undefined; insertNoteDrawing?: (position: number, attrs: Record<string,string>) => boolean; focusNoteBody?: () => void; currentContent?: () => RichDocContent | null; focusImageReference?: (index: number) => boolean; renameImageAt?: (index: number, event: MouseEvent) => boolean; dismissTransientUi?: () => boolean; removeImageAt: (index: number) => boolean; insertTextAtSelection: (text: string, deleteBefore?: number) => boolean; appendPlainText: (text: string) => boolean; insertImages?: (files: File[]) => void } | null>(null)
const data = useDataStore()
const session = useSessionStore()
const writingWidth = useNoteWritingWidth()
const preferences = usePreferenceStore()
const { fullscreenStyle } = useMobileVisualViewport()
const draftKey = props.note
  ? `wao-note-edit-v1:${session.currentUser.id}:${props.note.id}`
  : `wao-quick-note-draft-v1:${session.currentUser.id || 'anonymous'}${props.draftScope ? ':' + props.draftScope : ''}`
type DraftBase = { title: string; tags: string[]; content: RichDocContent }
type Draft = { sketch?: NoteSketchDraft; identitySelection?: IdentitySelection; companionMessageId?: string; sourceInputIds?: string[]; id: string; text: string; content?: RichDocContent; baseRev?: number; baseNote?: DraftBase; tags?: string[]; generatedTitle?: string; autoPolishDisabled?: boolean; polishOnly?: boolean }
let restored = false
let initialDraftRaw: string | null = null
function readDraft(): Draft {
  try {
    initialDraftRaw = readNoteDraft(draftKey)
    const saved = JSON.parse(initialDraftRaw || 'null') as Draft | null
    if (saved && /^[A-Za-z0-9_-]{1,32}$/.test(saved.id) && typeof saved.text === 'string') {
      restored = true
      if (props.note && saved.polishOnly && !saved.sketch) {
        const rich = latestNoteContent(props.note)
        return { id: props.note.id, text: rich.markdown, content: rich, baseRev: props.note.rev,
          tags: props.note.tags ?? [], generatedTitle: props.note.title, autoPolishDisabled: saved.autoPolishDisabled }
      }
      return saved
    }
  } catch { /* 无可恢复的草稿。 */ }
  const content = props.note ? latestNoteContent(props.note) : undefined
  return { id: props.note?.id ?? crypto.randomUUID().replace(/-/g, ''), text: content?.markdown ?? '', content, baseRev: props.note?.rev, tags: props.note?.tags ?? [] }
}
const initial = readDraft()
const sketch = ref<NoteSketchDraft | undefined>(initial.sketch)
const sketchOpen = ref(false)
const recoverableSketch = computed(() => sketch.value && hasSketchInk(sketch.value.scene) ? sketch.value : undefined)
function openSketch() {
  const position = noteEditor.value?.drawingPosition?.()
  if (position == null || saving.value) return
  sketch.value ??= { position, requestId: crypto.randomUUID().replace(/-/g, ''), scene: '{"elements":[]}' }
  sketchOpen.value = true
}
function closeSketch() {
  sketchOpen.value = false
  if (!recoverableSketch.value) sketch.value = undefined
}
async function insertSketch(attrs: Record<string, string>) {
  if (!sketch.value || !noteEditor.value?.insertNoteDrawing?.(sketch.value.position, attrs)) {
    error.value = '插入位置不可用，请重新打开编辑器后重试'
    return
  }
  sketch.value = undefined
  sketchOpen.value = false
  draftWriter.flush()
  await nextTick()
  noteEditor.value?.focusNoteBody?.()
}
const draftPolishDisabled = ref(typeof initial.autoPolishDisabled === 'boolean' ? initial.autoPolishDisabled : undefined)
const polishHintId = `note-polish-hint-${useId()}`
const identitySelection = ref<IdentitySelection>(initial.identitySelection && ['default','explicit','none'].includes(initial.identitySelection.mode) ? initial.identitySelection : { mode: 'default' })
const companionMessageId = ref(initial.companionMessageId || '')
const savedContent = props.note ? latestNoteContent(props.note) : { version: 1 as const, document: null, markdown: '' }
const savedSnapshot = ref({
  text: props.note ? savedContent.markdown : '',
  document: savedContent.document,
  tags: [...(props.note?.tags ?? [])],
  title: props.note?.title ?? '',
  autoPolishDisabled: !!props.note?.autoPolishDisabled,
})
const ownNote = computed(() => !props.note || props.note.author === session.currentUser.id)
const notePolishDisabled = computed(() => draftPolishDisabled.value ?? savedSnapshot.value.autoPolishDisabled)
const polishChanged = computed(() => ownNote.value && notePolishDisabled.value !== savedSnapshot.value.autoPolishDisabled)
const accountPolishEnabled = computed(() => preferences.noteAiDefaults.polish)
const polishEnabled = computed(() => accountPolishEnabled.value && !notePolishDisabled.value)
const polishHint = computed(() => {
  if (!accountPolishEnabled.value) return '账号已关闭自动润色'
  if (!polishEnabled.value) return '仅此篇，保存时保留原文'
  return companionMessageId.value ? '下次修改正文并保存时自动润色' : '仅此篇，保存后自动润色正文'
})
function changePolish(event: Event) {
  const disabled = !(event.target as HTMLInputElement).checked
  draftPolishDisabled.value = disabled === savedSnapshot.value.autoPolishDisabled ? undefined : disabled
}
const tags = ref<string[]>(initial.tags ?? props.note?.tags ?? [])
const tagCreateOpen = ref(false)
const newTag = ref('')
const creatingTag = ref(false)
const tagError = ref('')
const tagUsageKey = `wao-note-tag-usage-v1:${session.currentUser.id}`
const tagMenu = ref<InstanceType<typeof NoteTagContextMenu>>()
const tagManaging = ref(false)
type TagUsage = Record<string, { count: number; lastUsed: number }>
function readTagUsage(): TagUsage {
  try { return JSON.parse(localStorage.getItem(tagUsageKey) || '{}') as TagUsage } catch { return {} }
}
function recordTagUse(tag: string) {
  const usage = readTagUsage(), previous = usage[tag] ?? { count: 0, lastUsed: 0 }
  usage[tag] = { count: previous.count + 1, lastUsed: Date.now() }
  try { localStorage.setItem(tagUsageKey, JSON.stringify(usage)) } catch { /* 不影响标签选择。 */ }
}
async function createTag() {
  if (creatingTag.value || saving.value || tags.value.length >= 20) return
  const name = newTag.value.trim()
  if (!name || name.length > 32) { tagError.value = '请输入 1–32 个字符的标签名称'; return }
  creatingTag.value = true
  tagError.value = ''
  try {
    if (!data.apiLive) throw new Error('服务尚未连接，请稍后重试')
    const saved = await (props.quickBridge?.createTag(name) ?? apiCreateNoteTag(name))
    if (!tags.value.includes(saved)) tags.value = [...tags.value, saved]
    recordTagUse(saved)
    emit('tag-created', saved)
    newTag.value = ''
    tagCreateOpen.value = false
  } catch (cause) { tagError.value = cause instanceof Error ? cause.message : '标签保存失败，请重试' }
  finally { creatingTag.value = false }
}
async function toggleTagCreate() {
  tagCreateOpen.value = !tagCreateOpen.value
  if (tagCreateOpen.value) { await nextTick(); composerElement.value?.querySelector<HTMLInputElement>('.inline-tag-create input')?.focus() }
}
const imageRailStacked = ref(window.innerWidth <= 650 || !!props.compact)
let imageLayoutObserver: ResizeObserver | undefined
onMounted(() => {
  const root = composerElement.value
  if (!root || typeof ResizeObserver === 'undefined') return
  imageLayoutObserver = new ResizeObserver(entries => {
    const width = entries[0]?.contentRect.width
    if (width != null) imageRailStacked.value = width <= 600
  })
  imageLayoutObserver.observe(root)
})
onBeforeUnmount(() => imageLayoutObserver?.disconnect())
const imageMode = useNoteImageMode()
const draftImages = computed(() => notePreviewImages(content.value ?? { version: 1, markdown: text.value }))
const activeImage = ref<number | null>(null)
const imagesPanel = ref<{ locate: (index: number) => void } | null>(null)
const imagePreview = ref<NotePreviewImage | null>(null)
const draftLightbox = ref<HTMLElement | null>(null)
const draftLightboxPhoto = ref<HTMLImageElement | null>(null)
const {
  rotation: draftRotation,
  syncFitScale: syncDraftFit,
  rotate: rotateDraft,
  resetRotation: resetDraftRotation,
  imageStyle: draftImageStyle,
} = useImagePreviewRotation({ container: draftLightbox, image: draftLightboxPhoto, padX: 64, padY: 150 })
watch(imagePreview, resetDraftRotation)
const galleryImages = ref<NotePreviewImage[]>([])
const galleryIndex = ref(0)
function changeGallery(index: number) { galleryIndex.value = index; imagePreview.value = galleryImages.value[index] ?? null }
const imageClose = ref<HTMLButtonElement | null>(null)
let imageTrigger: HTMLElement | null = null
watch(imageMode, () => { activeImage.value = null })
function locateDraftImage(index: number) { activeImage.value = index; if (props.contained) emit('image-reference', index); else imagesPanel.value?.locate(index) }
function returnToDraftImage(index: number) { activeImage.value = index; noteEditor.value?.focusImageReference?.(index) }
function renameDraftImage(index: number, event: MouseEvent) {
  if (saving.value || props.loading) return
  noteEditor.value?.renameImageAt?.(index, event)
}
async function openDraftImage(image: NotePreviewImage, event: MouseEvent, index?: number) {
  imageTrigger = event.currentTarget instanceof HTMLElement ? event.currentTarget : null
  galleryImages.value = draftImages.value.map(item => ({ ...item }))
  galleryIndex.value = index ?? Math.max(0, galleryImages.value.findIndex(item => item.src === image.src))
  imagePreview.value = image
  await nextTick()
  imageClose.value?.focus({ preventScroll: true })
}
async function closeDraftImage() {
  imagePreview.value = null
  await nextTick()
  if (imageTrigger?.isConnected) imageTrigger.focus({ preventScroll: true })
  imageTrigger = null
}
useOverlayDismiss(() => !!imagePreview.value, closeDraftImage)
function imagePreviewKeys(event: KeyboardEvent) {
  if (event.key !== 'Tab') return
  const buttons = [...(imageClose.value?.closest('[role="dialog"]')?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ?? [])]
  if (event.shiftKey && document.activeElement === buttons[0]) { event.preventDefault(); buttons[buttons.length - 1]?.focus() }
  else if (!event.shiftKey && document.activeElement === buttons[buttons.length - 1]) { event.preventDefault(); buttons[0]?.focus() }
}

const fullscreen = ref(!!props.initialFullscreen)
const simple = computed(() => props.writingPane && !fullscreen.value)
const quickLayout = computed(() => !fullscreen.value && (props.quickLayout || !!props.quickBridge))
watch(fullscreen, value => emit('fullscreen-change', value), { flush: 'sync' })
const composerElement = ref<HTMLElement>()

let previousOverflow: string | undefined
watch(fullscreen, value => {
  if (value) { previousOverflow = document.body.style.overflow; document.body.style.overflow = 'hidden' }
  else if (previousOverflow !== undefined) { document.body.style.overflow = previousOverflow; previousOverflow = undefined }
}, { immediate: true })
onBeforeUnmount(() => {
  if (previousOverflow !== undefined) document.body.style.overflow = previousOverflow
})
async function expandQuickNote() {
  fullscreen.value = true
  await nextTick()
  noteEditor.value?.focusNoteBody?.()
}
function editorKeys(event: KeyboardEvent) {
  if (event.defaultPrevented) return
  if (event.key === 'Escape' && tagSuggestionsOpen.value) { event.preventDefault(); tagSuggestionsOpen.value = false; return }
  if (event.key === 'Escape' && tagCreateOpen.value) { event.preventDefault(); event.stopPropagation(); tagCreateOpen.value = false; return }
  if (event.key === 'Escape' && noteEditor.value?.dismissTransientUi?.()) { event.preventDefault(); event.stopPropagation(); return }
  if (props.quickBridge && !event.isComposing) {
    if (event.key === 'Escape') {
      event.preventDefault()
      emit('close')
      return
    }
    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
      event.preventDefault()
      event.stopPropagation()
      if (!event.repeat) void save(true)
      return
    }
  }
  if (event.key === 'Escape' && (props.note || fullscreen.value)) {
    event.preventDefault(); event.stopPropagation()
    if (!saving.value && !creatingTag.value && !tagManaging.value) void requestExit()
    return
  }
  if (!fullscreen.value) return
  if (event.key !== 'Tab' || event.defaultPrevented) return
  const controls = Array.from(composerElement.value?.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), [contenteditable="true"], textarea, summary, [tabindex="0"]') ?? []).filter(el => el.getClientRects().length)
  const first = controls[0], last = controls[controls.length - 1]
  if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus() }
  else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus() }
}
watch(() => props.active, active => {
  if (active !== false) return
  fullscreen.value = false
  tagSuggestionsOpen.value = false
})
function toggleTag(tag: string) {
  if (saving.value || creatingTag.value || tagManaging.value) return
  if (tags.value.includes(tag)) tags.value = tags.value.filter(item => item !== tag)
  else if (tags.value.length < 20) { tags.value = [...tags.value, tag]; recordTagUse(tag) }
}
const choices = computed(() => {
  const usage = readTagUsage()
  return [...new Set([...(props.tagOptions ?? []), ...tags.value])].sort((a, b) =>
    (props.tagCounts?.get(b) ?? 0) - (props.tagCounts?.get(a) ?? 0)
    || (usage[b]?.count ?? 0) - (usage[a]?.count ?? 0)
    || (usage[b]?.lastUsed ?? 0) - (usage[a]?.lastUsed ?? 0)
    || a.localeCompare(b, 'zh-CN'))
})
const quickChoices = computed(() => [...new Set([...choices.value.slice(0, 6), ...tags.value])])
const tagSuggestionsOpen = ref(false)
const tagSuggestionStyle = ref<Record<string, string>>({})
function onComposerEditorKeydown(event: KeyboardEvent) {
  if (event.key === 'Escape' && tagSuggestionsOpen.value) { event.preventDefault(); tagSuggestionsOpen.value = false; return }
  if (event.key !== '#') return
  window.setTimeout(() => {
    const selection = window.getSelection()
    const range = selection?.rangeCount ? selection.getRangeAt(0) : null
    const rect = range && typeof range.getBoundingClientRect === 'function' ? range.getBoundingClientRect() : null
    const left = Math.max(12, Math.min((rect?.left ?? 20), window.innerWidth - 260))
    const top = Math.min((rect?.bottom ?? 80) + 6, window.innerHeight - 220)
    tagSuggestionStyle.value = { left: `${left}px`, top: `${top}px` }
    tagSuggestionsOpen.value = true
  }, 0)
}
function insertSuggestedTag(tag: string) {
  noteEditor.value?.insertTextAtSelection?.(`#${tag} `, 1)
  toggleTag(tag)
  tagSuggestionsOpen.value = false
}
const appliedAiInputs = ref<string[]>(initial.sourceInputIds ?? [])
const id = ref(initial.id)
const taskSource = computed(() => ({
  id: props.note?.id ?? id.value,
  title: props.note?.title || '未保存小记',
  url: props.note ? `/kb/${encodeURIComponent(props.note.kbId ?? '')}?doc=${encodeURIComponent(props.note.id)}` : undefined,
  docId: props.note?.id,
}))
const text = ref(initial.text)
const characterCount = ref(0)
const content = ref<RichDocContent | undefined>(initial.content)
watch(() => JSON.stringify(draftImages.value), () => { activeImage.value = null })
const generatedTitle = ref(initial.generatedTitle ?? props.note?.title ?? '')
// 保留开始编辑时的快照，后台元信息可合并，本次输入优先。
let baseRev = initial.baseRev ?? props.note?.rev ?? 1
const restoredBase = initial.baseNote
const validRestoredBase = restoredBase && typeof restoredBase.title === 'string'
  && Array.isArray(restoredBase.tags) && restoredBase.tags.every(tag => typeof tag === 'string')
  && restoredBase.content?.version === 1 && typeof restoredBase.content.markdown === 'string'
let baseNote = props.note && (!restored || initial.baseRev != null && initial.baseRev === props.note.rev) ? {
  title: props.note.title,
  tags: [...(props.note.tags ?? [])],
  blocks: props.note.blocks,
  content: savedContent,
} : restored && initial.baseRev != null && validRestoredBase ? {
  ...restoredBase, blocks: legacyProjection(restoredBase.content),
} : null
const saving = ref(false)
watch(saving, value => emit('saving-change', value), { flush: 'sync' })
const error = ref('')
const uploadError = ref('')
watch(() => noteEditor.value?.hasNoteUploads?.(), (pending, previous) => {
  if (previous && !pending) uploadError.value = ''
})
const draftError = ref(false)
const status = ref(restored ? '已恢复草稿' : '')
let resetting = false
const documentDirty = computed(() => {
  const doc = content.value?.document
  // 清空新小记后，编辑器仍会保留空段落。不能把图片、表格等非文本节点视为空。
  if (!props.note && !text.value && doc?.type === 'doc'
      && doc.content?.every(node => node.type === 'paragraph' && !node.content?.length)) return false
  return JSON.stringify(doc ?? null) !== JSON.stringify(savedSnapshot.value.document ?? null)
})
const contentDirty = computed(() => text.value !== savedSnapshot.value.text
  || documentDirty.value
  || JSON.stringify(tags.value) !== JSON.stringify(savedSnapshot.value.tags)
  || generatedTitle.value !== savedSnapshot.value.title)
const dirty = computed(() => contentDirty.value || polishChanged.value || !!recoverableSketch.value)
const footerStatus = computed(() => {
  if (props.loading) return ''
  if (saving.value) return '保存中…'
  if (error.value || uploadError.value || draftError.value) return ''
  if (dirty.value) return '草稿待保存'
  return status.value || (props.note ? '已保存' : '')
})
useNoteTagChanges(change => {
  // 标签管理只改元信息，不能重置用户尚未保存的正文或标题。
  savedSnapshot.value.tags = replaceTagNames(savedSnapshot.value.tags, change)
  if (baseNote) baseNote.tags = replaceTagNames(baseNote.tags ?? [], change)
  tags.value = replaceTagNames(tags.value, change)
  const usage = readTagUsage()
  if (usage[change.source]) {
    if (change.target) {
      const previous = usage[change.target]
      usage[change.target] = { count: (previous?.count ?? 0) + usage[change.source]!.count,
        lastUsed: Math.max(previous?.lastUsed ?? 0, usage[change.source]!.lastUsed) }
    }
    delete usage[change.source]
    try { localStorage.setItem(tagUsageKey, JSON.stringify(usage)) } catch { /* 不阻断输入。 */ }
  }
})
const finishingUploads = ref(false)
const canSave = computed(() => (!!text.value.trim() || noteEditor.value?.hasNoteUploads?.() || !!props.note && polishChanged.value && !contentDirty.value)
  && !sketch.value && !saving.value && !creatingTag.value && !tagManaging.value && !props.loading)
const exitOpen = ref(false)
const exitSaveButton = ref<HTMLButtonElement>()
const exitDiscardButton = ref<HTMLButtonElement>()
let exitReturnFocus: HTMLElement | null = null
async function requestExit() {
  noteEditor.value?.flush?.()
  if (exitOpen.value) return
  exitReturnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null
  exitOpen.value = true
  await nextTick()
  exitSaveButton.value?.focus()
}
function cancelExit() {
  if (saving.value) return
  exitOpen.value = false
  emit('exit-cancelled')
  void nextTick(() => exitReturnFocus?.focus())
}
function exitKeys(event: KeyboardEvent) {
  event.stopPropagation()
  if (event.key === 'Escape') { event.preventDefault(); cancelExit() }
  if (event.key === 'Tab') {
    event.preventDefault()
    const next = document.activeElement === exitSaveButton.value ? exitDiscardButton.value : exitSaveButton.value
    next?.focus()
  }
  if (event.key === 'Enter') {
    event.preventDefault()
    if (document.activeElement === exitDiscardButton.value) void discardAndExit()
    else void saveAndExit()
  }
}
async function saveAndExit() {
  noteEditor.value?.flush?.()
  if (saving.value) return
  if (!canSave.value) { error.value = '正文为空或尚在加载，请完成内容后再保存'; return }
  await save(true)
  if (!error.value && !dirty.value) exitOpen.value = false
}
async function discardAndExit() {
  if (saving.value) return
  try { removeNoteDraft(draftKey) }
  catch { error.value = '清除未保存草稿失败，请重试'; return }
  draftWriter.cancel()
  resetting = true
  sketch.value = undefined
  const persisted = props.note ? data.docById(props.note.id) ?? props.note : undefined
  const rich = persisted ? latestNoteContent(persisted) : undefined
  text.value = rich?.markdown ?? ''
  content.value = rich
  tags.value = [...(persisted?.tags ?? [])]
  generatedTitle.value = persisted?.title ?? ''
  appliedAiInputs.value = []
  companionMessageId.value = ''
  if (!persisted) id.value = crypto.randomUUID().replace(/-/g, '')
  draftPolishDisabled.value = undefined
  savedSnapshot.value = { text: text.value, document: rich?.document ?? null, tags: [...tags.value], title: generatedTitle.value,
    autoPolishDisabled: !!persisted?.autoPolishDisabled }
  resetting = false
  error.value = ''
  emit('draft-change', null)
  exitOpen.value = false
  fullscreen.value = false
  if (props.note) emit('close')
}
function serializeDraft() {
  return JSON.stringify({ sketch: recoverableSketch.value, identitySelection: identitySelection.value, id: id.value, text: text.value, content: content.value, baseRev,
    baseNote: baseNote ? { title: baseNote.title, tags: baseNote.tags, content: baseNote.content } : undefined,
    tags: tags.value, generatedTitle: generatedTitle.value, sourceInputIds: appliedAiInputs.value, companionMessageId: companionMessageId.value,
    autoPolishDisabled: draftPolishDisabled.value, ...(props.note && polishChanged.value && !contentDirty.value && !recoverableSketch.value ? { polishOnly: true } : {}) } satisfies Draft)
}
function persistCurrentDraft() {
  if (resetting) return
  error.value = ''
  if (props.note && !dirty.value) {
    try { removeNoteDraft(draftKey) } catch { /* 服务器中已有相同内容。 */ }
    status.value = '已保存'
    draftError.value = false
    emit('draft-change', null)
    return
  }
  try {
    writeNoteDraft(draftKey, serializeDraft())
    draftError.value = false
    status.value = dirty.value ? '草稿待保存' : ''
  } catch {
    draftError.value = true
    status.value = '浏览器草稿保存失败，请保持页面打开并重试保存'
  }
  if (props.note) emit('draft-change', contentDirty.value ? {
    content: content.value?.markdown === text.value ? content.value : { version: 1, document: null, markdown: text.value },
    title: baseNote?.title === generatedTitle.value ? undefined : generatedTitle.value,
    tags: JSON.stringify(baseNote?.tags) === JSON.stringify(tags.value) ? undefined : [...tags.value],
  } : null)
}
const draftWriter = coalescedDraftWriter(persistCurrentDraft)
watch([recoverableSketch, text, content, tags, generatedTitle, appliedAiInputs, companionMessageId, identitySelection, draftPolishDisabled], () => {
  if (!resetting) draftWriter.schedule()
}, { flush: 'sync' })
onBeforeUnmount(() => draftWriter.flush())
function flushDraftWhenHidden() { if (document.hidden) draftWriter.flush() }
onMounted(() => { window.addEventListener('pagehide', draftWriter.flush); document.addEventListener('visibilitychange', flushDraftWhenHidden) })
onBeforeUnmount(() => { window.removeEventListener('pagehide', draftWriter.flush); document.removeEventListener('visibilitychange', flushDraftWhenHidden) })

watch(() => props.note ? { note: props.note, rich: latestNoteContent(props.note) } : null, latest => {
  if (!latest || dirty.value || saving.value) return
  resetting = true
  text.value = latest.rich.markdown
  content.value = latest.rich
  tags.value = [...(latest.note.tags ?? [])]
  generatedTitle.value = latest.note.title
  draftPolishDisabled.value = undefined
  savedSnapshot.value = { text: text.value, document: latest.rich.document, tags: [...tags.value], title: generatedTitle.value,
    autoPolishDisabled: !!latest.note.autoPolishDisabled }
  baseRev = latest.note.rev ?? baseRev
  baseNote = { ...latest.note, tags: [...(latest.note.tags ?? [])], content: latest.rich }
  resetting = false
}, { flush: 'sync' })

/** Only an explicit rejection proves this id cannot belong to this new note.
 * Timeouts keep the original id so a lost success response cannot duplicate a note. */
async function createWithAvailableId<T>(request: (docId: string) => Promise<T>): Promise<T> {
  try { return await request(id.value) }
  catch (cause) {
    if (props.note || !(cause instanceof Error) || cause.message !== '小记文档 id 已被占用') throw cause
    id.value = crypto.randomUUID().replace(/-/g, '')
    // Persist the replacement before sending it; a second failure or reload must reuse it.
    persistCurrentDraft()
    return await request(id.value)
  }
}

let pendingSave: Promise<void> | undefined
function save(explicit = false) {
  pendingSave ??= performSave(explicit).finally(() => { pendingSave = undefined })
  return pendingSave
}

async function performSave(explicit: boolean) {
  if (noteEditor.value?.hasNoteUploads?.()) {
    finishingUploads.value = true
    try {
      if (!await noteEditor.value.finishNoteUploads?.()) {
        uploadError.value ||= '附件仍未上传，请重试或移除附件后保存正文'
        return
      }
      await nextTick()
    } finally { finishingUploads.value = false }
  }
  noteEditor.value?.flush?.()
  const polishOnly = !!props.note && polishChanged.value && !contentDirty.value
  const current = polishOnly ? undefined : noteEditor.value?.currentContent?.()
  if (current) { content.value = current; text.value = current.markdown }
  if (props.note && !dirty.value && !error.value && !uploadError.value && !noteEditor.value?.hasNoteUploads?.()) {
    emit('close')
    return
  }
  draftWriter.flush()
  if (!canSave.value) return
  if (!props.note && !companionMessageId.value && identitySelection.value.mode === 'explicit' && (!identitySelection.value.subjectId || !identitySelection.value.versionId)) { error.value = '请选择成员与已确认的形象版本'; return }
  const responseTicket = explicit ? captureCompanionTicket(composerElement.value?.querySelector('.save-note')) : undefined
  saving.value = true
  error.value = ''
  try {
    // 初始化未完成或服务不可达时，不能落成内存小记并提示成功。
    if (!data.apiLive) throw new Error('服务尚未连接，请稍后重试；输入内容已保留')
    // 模型文字已变化而结构化回调尚未到达时，以当前可见输入为准。
    const rich = content.value?.markdown === text.value
      ? content.value : { version: 1 as const, document: null, markdown: text.value }
    const submitted = { identitySelection: { ...identitySelection.value }, text: text.value, content: content.value, tags: [...tags.value], title: generatedTitle.value, sourceInputIds: [...appliedAiInputs.value], companionMessageId: companionMessageId.value }
    const submittedPolishDraft = draftPolishDisabled.value
    const polishOption = polishChanged.value ? { autoPolishDisabled: notePolishDisabled.value } : {}
    const savedAsOriginal = !polishEnabled.value
    let savedId: string | null
    const submitNote = props.quickBridge?.save ?? props.submitNote
    if (submitNote && !submitted.companionMessageId) {
      const aiDefaults = preferences.noteAiDefaults
      const saved = await createWithAvailableId(docId => submitNote({ docId, title: submitted.title, content: rich, tags: submitted.tags,
        ...(submitted.sourceInputIds.length ? { sourceInputIds: submitted.sourceInputIds } : {}),
        autoTitle: aiDefaults.title && !submitted.title.trim(), autoImage: aiDefaults.image, autoPolish: aiDefaults.polish,
        ...polishOption, ...(submitted.identitySelection.mode === 'default' ? {} : { identitySelection: submitted.identitySelection }) }))
      // The detached composer already persisted through the workspace store.
      if (!props.quickBridge) data.applyRemoteDoc(saved)
      savedId = saved.id
    } else if (props.note) {
      if (data.docPending(props.note.id)) throw new Error('这篇小记在文档页还有未保存编辑，请先完成保存')
      let saved: Doc | undefined
      for (let attempt = 0; attempt < 3; attempt++) {
        const latest = await fetchDoc(props.note.id)
        const latestRev = latest.rev ?? 1
        try {
          if (polishOnly) {
            saved = await apiPatchDoc(props.note.id, { expectedRev: latestRev, ...polishOption })
          } else {
            const merged = rebaseNoteDraft(baseNote, { ...latest, content: latestNoteContent(latest) },
              { title: submitted.title, tags: submitted.tags, content: rich })
            saved = submitted.companionMessageId ? await saveCompanionDraft({ messageId: submitted.companionMessageId, docId: props.note.id, existing: true, expectedRev: latestRev, title: (merged.title || latest.title || '未命名小记').slice(0,80), content: merged.content, blocks: legacyProjection(merged.content), tags: merged.tags, ...polishOption }) : await apiPatchDoc(props.note.id, {
              title: merged.title.slice(0, 80),
              sourceInputIds: submitted.sourceInputIds, content: merged.content, blocks: legacyProjection(merged.content), expectedRev: latestRev, tags: merged.tags, ...polishOption,
            })
          }
          break
        } catch (cause) {
          if (!(cause instanceof Error) || !/其他窗口更新|版本冲突/.test(cause.message)) throw cause
          if (attempt === 2) throw new Error('小记仍在更新，最新输入已保留，请稍后重试保存')
        }
      }
      if (!saved) throw new Error('保存未完成，请重试')
      data.applyRemoteDoc(saved)
      baseRev = saved.rev ?? baseRev
      baseNote = { title: saved.title, tags: [...(saved.tags ?? [])], blocks: saved.blocks, content: resolvedRichContent(saved) }
      savedId = saved.id
    } else {
      if(submitted.companionMessageId){const saved=await createWithAvailableId(docId => saveCompanionDraft({ messageId: submitted.companionMessageId, docId, existing:false, expectedRev:1, title:submitted.title, content:rich, blocks:legacyProjection(rich), tags:submitted.tags, ...polishOption }));data.applyRemoteDoc(saved);savedId=saved.id}
      else {
        const options = { ...polishOption, ...(submitted.sourceInputIds.length ? { sourceInputIds: submitted.sourceInputIds } : {}),
          ...(submitted.identitySelection.mode === 'default' ? {} : { identitySelection: submitted.identitySelection }) }
        savedId = await createWithAvailableId(docId => data.addNote(submitted.text, submitted.title, docId, rich, submitted.tags,
          Object.keys(options).length ? options : undefined))
      }

    }
    if (!savedId) throw new Error('正文为空，请先写点内容')
    try {
      const raw = readNoteDraft(draftKey)
      const latest = JSON.parse(raw || 'null') as Draft | null
      // 页面切走又回来时，新组件可能已经继续输入，旧请求不能清掉较新的草稿。
      const matchingPolishDraft = latest && latest.id === id.value && latest.autoPolishDisabled === submittedPolishDraft
      const matchingContent = latest && !latest.sketch && latest.text === submitted.text
        && JSON.stringify(latest.content) === JSON.stringify(submitted.content)
        && JSON.stringify(latest.tags ?? []) === JSON.stringify(submitted.tags)
        && (latest.generatedTitle ?? '') === submitted.title
        && JSON.stringify(latest.identitySelection ?? { mode: 'default' }) === JSON.stringify(submitted.identitySelection)
        && (latest.companionMessageId ?? '') === submitted.companionMessageId
        && JSON.stringify(latest.sourceInputIds ?? []) === JSON.stringify(submitted.sourceInputIds)
      if (!latest || !latest.sketch && matchingPolishDraft && (polishOnly ? latest.polishOnly : matchingContent)) removeNoteDraft(draftKey, raw)
    } catch { /* 服务端保存已成功。 */ }
    if (text.value !== submitted.text || JSON.stringify(content.value) !== JSON.stringify(submitted.content)
        || companionMessageId.value !== submitted.companionMessageId || JSON.stringify(appliedAiInputs.value) !== JSON.stringify(submitted.sourceInputIds)
        || JSON.stringify(tags.value) !== JSON.stringify(submitted.tags)
        || generatedTitle.value !== submitted.title || draftPolishDisabled.value !== submittedPolishDraft
        || JSON.stringify(identitySelection.value) !== JSON.stringify(submitted.identitySelection)) {
      appliedAiInputs.value = appliedAiInputs.value.filter(request => !submitted.sourceInputIds.includes(request))
      status.value = '草稿待保存'
      return
    }
    draftWriter.cancel()
    if (!props.note) {
      resetting = true
      draftPolishDisabled.value = undefined
      companionMessageId.value = ''
      identitySelection.value = { mode: 'default' }
      text.value = ''
      content.value = undefined
      tags.value = []
      appliedAiInputs.value = []
      generatedTitle.value = ''
      id.value = crypto.randomUUID().replace(/-/g, '')
      resetting = false
      savedSnapshot.value = { text: '', document: null, tags: [], title: '', autoPolishDisabled: false }
    } else {
      const saved = data.docById(savedId) ?? props.note
      const savedRich = resolvedRichContent(saved)
      resetting = true
      appliedAiInputs.value = []
      draftPolishDisabled.value = undefined
      companionMessageId.value = ''
      text.value = savedRich.markdown
      content.value = savedRich
      tags.value = [...(saved.tags ?? [])]
      generatedTitle.value = saved.title
      resetting = false
      savedSnapshot.value = {
        text: savedRich.markdown,
        document: savedRich.document,
        tags: [...tags.value],
        title: saved.title,
        autoPolishDisabled: !!saved.autoPolishDisabled,
      }
    }
    draftError.value = false
    status.value = savedAsOriginal && ownNote.value ? '已保存原文' : '已保存'
    if (props.note) emit('draft-change', null)
    fullscreen.value = false
    respondWithCompanion('note', responseTicket)
    emit('saved', savedId)
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '保存失败，请重试'
  } finally {
    saving.value = false
  }
}

function appendPlainText(value: string, messageId?: string) {
  if (saving.value || props.loading) return false
  const inserted=noteEditor.value?.appendPlainText(value) ?? false
  if(inserted && messageId)companionMessageId.value = messageId
  return inserted
}
function focusImageReference(index: number) { return noteEditor.value?.focusImageReference?.(index) ?? false }
function insertImageFiles(files: File[]) {
  if (!noteEditor.value?.insertImages || !files.length) return false
  noteEditor.value.insertImages(files)
  return true
}
function flushDraft() {
  draftWriter.flush()
  return !draftError.value && !saving.value && !finishingUploads.value && !creatingTag.value && !noteEditor.value?.hasNoteUploads?.()
}
// 正文为空时，编辑器不允许提交。仅在草稿完整写入且可读回时才允许重启。
function confirmLocalDraft() {
  draftWriter.flush()
  try {
    const raw = serializeDraft()
    const existing = readNoteDraft(draftKey)
    if (existing && existing !== raw && !(restored && existing === initialDraftRaw)) return false
    writeNoteDraft(draftKey, raw)
    draftError.value = readNoteDraft(draftKey) !== raw
    return !draftError.value
  } catch {
    draftError.value = true
    return false
  }
}
async function saveBeforeRefresh() {
  // 手动保存和升级共享一次上传与提交，失败时保留原始错误和文档编号。
  if (pendingSave) await pendingSave
  else {
    if (creatingTag.value || tagManaging.value) throw new Error('小记标签正在保存，请稍后重试')
    const uploading = noteEditor.value?.hasNoteUploads?.()
    if (!dirty.value && !uploading) return
    if (recoverableSketch.value) throw new Error('请先将草图放入小记，再保存并刷新')
    if (!uploading && !text.value.trim() && !canSave.value && !props.loading) {
      if (confirmLocalDraft()) return
      throw new Error('无法确认小记草稿已保存到本机，请保留窗口并重试')
    }
    await save()
  }
  await nextTick()
  if (dirty.value || error.value || noteEditor.value?.hasNoteUploads?.() || creatingTag.value || tagManaging.value)
    throw new Error(error.value || uploadError.value || '小记仍有变动，输入已保留，请稍后重试')
}
defineExpose({ toggleTagCreate, save, dirty, flushDraft, saveBeforeRefresh, appendPlainText, requestExit, focusImageReference, insertImageFiles })
useSaveBeforeRefresh(saveBeforeRefresh)

async function uploadImage(file: File, done: (url: string | null, name: string) => void) {
  try {
    if (!data.apiLive) throw new Error('服务尚未连接，请稍后重试上传')
    if (file.size > data.MAX_IMAGE_BYTES) throw new Error('图片超过 10MB，请选择较小的图片')
    const image = await (props.quickBridge?.uploadImage(file) ?? data.uploadImage(file, '小记', { requirePersisted: true, throwOnError: true }))
    if (!image) throw new Error('图片上传失败，请重试')
    uploadError.value = ''
    done(image.url, image.name)
  } catch (cause) {
    uploadError.value = cause instanceof Error ? cause.message : '图片上传失败，请重试'
    done(null, file.name)
  }
}

async function uploadFile(file: File, done: (item: FileItem | null) => void) {
  try {
    if (!data.apiLive) throw new Error('服务尚未连接，请稍后重试上传')
    if (file.size > data.MAX_FILE_BYTES) throw new Error('文件超过 200MB，请选择较小的文件')
    const item = await (props.quickBridge?.uploadFile(file) ?? data.uploadFile(file, undefined, true))
    if (!item) throw new Error('文件上传失败，请重试')
    done(item)
  } catch (cause) {
    uploadError.value = cause instanceof Error ? cause.message : '文件上传失败，请重试'
    done(null)
  }
}
</script>

<template>
  <section ref="composerElement" class="note-composer" :style="fullscreen ? fullscreenStyle : undefined" :class="{ simple, 'quick-layout': quickLayout, fullscreen, inline, expanded, contained, 'writing-narrow': fullscreen && writingWidth === 'narrow', 'has-image-rail': !quickBridge && !contained && imageMode === 'references' && !!draftImages.length, 'images-stacked': imageRailStacked }" :inert="imagePreview ? true : undefined" @keydown.capture="editorKeys" :aria-label="note ? '编辑小记' : '记录小记'">
    <div v-if="!inline && !quickLayout" class="composer-heading">
      <template v-if="simple">
        <button type="button" title="插入图片" aria-label="插入图片" :disabled="saving || !noteEditor" @mousedown.prevent @click="noteEditor?.chooseImage?.()"><i class="ri-image-line" /></button>
        <button type="button" title="任务列表" aria-label="任务列表" :disabled="saving || !noteEditor" @mousedown.prevent @click="noteEditor?.toggleTaskList?.()"><i class="ri-checkbox-line" /></button>
        <button type="button" title="添加附件" aria-label="添加附件" :disabled="saving || !noteEditor" @mousedown.prevent @click="noteEditor?.chooseAttachment?.()"><i class="ri-attachment-2" /></button>
      </template>
      <input v-if="!writingPane" v-model="generatedTitle" class="composer-title-input" aria-label="小记标题（可选）" placeholder="小记标题" maxlength="80" :disabled="saving" />
      <button v-if="sketchEnabled || sketch" class="note-sketch-button" type="button" :disabled="saving || loading || !noteEditor" :title="sketch ? '继续上次的草图' : '画一下'" :aria-label="sketch ? '继续上次的草图' : '画一下'" @mousedown.prevent @click="openSketch">
        <i class="ri-pencil-line" aria-hidden="true" /><template v-if="!simple || sketch">{{ sketch ? '继续上次的草图' : '画一下' }}</template>
      </button>
      <NoteWidthSwitch v-if="fullscreen" v-model="writingWidth" />
      <button v-if="!contained" class="fullscreen-toggle" type="button" :aria-label="fullscreen ? '退出全屏' : '全屏编辑'" :title="fullscreen ? '退出全屏（Esc）' : '全屏编辑'" :aria-pressed="fullscreen" @click="fullscreen = !fullscreen"><i :class="fullscreen ? 'ri-fullscreen-exit-line' : 'ri-fullscreen-line'"></i></button>
    </div>
    <NoteSketchDialog v-if="sketchOpen && sketch" :draft="sketch" :storage-error="draftError" :insertion-error="error" @change="sketch = $event" @insert="insertSketch" @close="closeSketch" />
    <div v-if="inline && note" class="inline-heading">
      <button v-if="sketchEnabled || sketch" class="note-sketch-button" type="button" :disabled="saving || loading || !noteEditor" @mousedown.prevent @click="openSketch"><i class="ri-pencil-line" aria-hidden="true" />{{ sketch ? '继续上次的草图' : '画一下' }}</button>
      <button class="add-tag" type="button" :disabled="saving || creatingTag" :aria-label="tagCreateOpen ? '收起新增标签' : '新增标签'" :title="tagCreateOpen ? '收起新增标签' : '新增标签'" @click="toggleTagCreate"><i :class="tagCreateOpen ? 'ri-close-line' : 'ri-add-line'"></i></button>
      <button v-if="!contained" class="fullscreen-toggle" type="button" :aria-label="fullscreen ? '退出全屏' : '全屏编辑'" :title="fullscreen ? '退出全屏（Esc）' : '全屏编辑'" :aria-pressed="fullscreen" @click="fullscreen = !fullscreen"><i :class="fullscreen ? 'ri-fullscreen-exit-line' : 'ri-fullscreen-line'"></i></button>
      <slot name="heading-actions" />
      <NoteWidthSwitch v-if="fullscreen" v-model="writingWidth" />
    </div>
    <div class="editor-space" @keydown.capture.exact="onComposerEditorKeydown" @keydown.capture.shift.exact="onComposerEditorKeydown" @keydown.ctrl.enter.prevent="save(true)" @keydown.meta.enter.prevent="save(true)">
      <NoteTagContextMenu v-if="!quickBridge" ref="tagMenu" :choices="choices" :disabled="saving || creatingTag" @saving-change="tagManaging = $event" />
      <div class="composer-editor-layout"><div class="composer-editor-main">
      <MarkdownEditor retry-note-uploads :sketch-position="sketch?.position" @sketch-position="position => { if (sketch && sketch.position !== position) sketch = { ...sketch, position } }" v-bind="DOCUMENT_EDITOR_FEATURES" hide-toolbar selection-menu-placement="top" :search-term="searchTerm" :search-request="searchRequest" :key="id" ref="noteEditor" v-model="text" :document="content?.document" bare advanced allow-h1 :polishable="!quickBridge" link-controls image-controls image-context-controls selection-image note-media-copy
        :image-references="!quickBridge && (contained || imageMode === 'references')" :active-image-reference="activeImage" @image-reference="locateDraftImage"
        :article-image-key="`note:${session.currentUser.id}:${id}`"
        :article-image-generation="false" :article-image-upload="false"
        :note-ai-origin="quickBridge ? undefined : { stableId: id, docId: note?.id, sourceRev: baseRev, title: generatedTitle, blocks: note?.blocks ?? [], links: note?.links ?? [] }" note-title-on-image @ai-applied="appliedAiInputs = [...new Set([...appliedAiInputs, $event])]" @generated-title="generatedTitle = $event"
        hide-character-count @character-count="characterCount = $event" :autofocus="autofocus" :focus-request="loading ? 0 : focusRequest" :initial-position="initialPosition" :initial-viewport-top="initialViewportTop" :menu-z-index="fullscreen || contained ? 2200 : compact ? 1200 : 1000"
        :task-source="quickBridge ? undefined : taskSource" @task-opened="fullscreen = false"
        :readonly="saving" :min-height="quickLayout ? 0 : compact ? 200 : note ? 320 : 360" :placeholder="simple ? '记你想记…' : '写点什么，输入 / 插入内容'"
        @content-change="content = $event" @upload-image="uploadImage" @upload-file="uploadFile">

      </MarkdownEditor>
      </div><NoteReadingImages v-if="!quickBridge && !contained && imageMode === 'references' && draftImages.length" ref="imagesPanel" class="composer-images" :images="draftImages" :active="activeImage" :editable="!saving && !loading" @rename="renameDraftImage" @return="returnToDraftImage" @fullscreen="openDraftImage" /></div>
      <NoteComposerTags v-if="!inline" add-button v-model="newTag" :choices="simple ? choices : quickChoices" :selected="tags" :saving="saving" :creating="creatingTag" :create-open="tagCreateOpen" :error="tagError" @toggle="toggleTag" @create="createTag" @toggle-create="toggleTagCreate" @close-create="tagCreateOpen = false" @menu="(event, tag) => tagMenu?.open(event, tag)">
        <template v-if="quickLayout">
          <button class="quick-insert" type="button" title="插入图片" aria-label="插入图片" :disabled="saving || !noteEditor" @mousedown.prevent @click="noteEditor?.chooseImage?.()"><i class="ri-image-line" /></button>
          <button class="quick-insert" type="button" title="添加附件" aria-label="添加附件" :disabled="saving || !noteEditor" @mousedown.prevent @click="noteEditor?.chooseAttachment?.()"><i class="ri-attachment-2" /></button>
          <button v-if="!quickBridge" class="quick-insert fullscreen-toggle" type="button" title="全屏编辑和修改标题" aria-label="全屏编辑" @click="expandQuickNote"><i class="ri-fullscreen-line" /></button>
        </template>
      </NoteComposerTags>
    </div>
    <Teleport to="body"><div v-if="imagePreview" ref="draftLightbox" class="composer-image-lightbox" role="dialog" aria-modal="true" :aria-label="imagePreview.alt || '小记图片预览'" @click.self="closeDraftImage" @keydown="imagePreviewKeys"><button ref="imageClose" type="button" aria-label="关闭图片预览" @click="closeDraftImage"><i class="ri-close-line" aria-hidden="true"></i></button><img ref="draftLightboxPhoto" :src="imagePreview.src" :alt="imagePreview.alt" :data-rotation="draftRotation" :style="draftImageStyle" @load="syncDraftFit" /><NoteImageNavigator :images="galleryImages" :index="galleryIndex" rotatable :rotation="draftRotation" @change="changeGallery" @rotate="rotateDraft" @reset-rotation="resetDraftRotation" /></div></Teleport>
    <Teleport to="body">
      <div v-if="exitOpen" class="note-exit-mask" @keydown="exitKeys">
        <section class="note-exit-dialog" role="dialog" aria-modal="true" aria-label="保存修改并退出？">
          <i class="ri-save-3-line" aria-hidden="true"></i><h3>保存修改并退出？</h3>
          <p>保存后返回刚才的预览状态。</p>
          <p v-if="error" class="error" role="alert">{{ error }}。输入已保留，请重试。</p>
          <div><button ref="exitDiscardButton" type="button" :disabled="saving" @click="discardAndExit">不保存，退出</button><button ref="exitSaveButton" type="button" class="exit-save" :disabled="saving" @click="saveAndExit">{{ saving ? '正在保存…' : '保存并退出 ↵' }}</button></div>
        </section>
      </div>
    </Teleport>
    <footer class="composer-footer">
      <NoteComposerTags v-if="inline" v-model="newTag" :choices="quickChoices" :selected="tags" :saving="saving" :creating="creatingTag" :create-open="tagCreateOpen" :error="tagError" @toggle="toggleTag" @create="createTag" @toggle-create="toggleTagCreate" @close-create="tagCreateOpen = false" @menu="(event, tag) => tagMenu?.open(event, tag)" />
      <p v-if="error || uploadError" class="composer-footer-notice error" role="alert">{{ error || uploadError }}。正文仍在，可原地重试。</p>
      <p v-else-if="draftError && !saving" class="composer-footer-notice error" role="alert">{{ status }}</p>
      <p v-else-if="!note && companionMessageId" class="composer-footer-notice">对话草稿保存后可手动配图。</p>
      <div class="composer-footer-row">
        <div class="composer-feedback" :class="{ idle: !characterCount && !footerStatus }">
          <span v-show="!simple || characterCount" class="composer-word-count" aria-label="当前正文字数" title="正文字符数（含标点，不含空白、格式标记及图片附件地址）">{{ characterCount.toLocaleString('zh-CN') }} 字</span>
          <span v-if="simple && !footerStatus" class="save-hint">⌘ / Ctrl + Enter</span>
          <span class="composer-status" role="status" aria-live="polite" aria-atomic="true">{{ footerStatus }}</span>
        </div>
        <WaoButton v-if="note && contained" class="composer-close" variant="ghost" :disabled="saving" @click="requestExit()">
          退出编辑
        </WaoButton>
        <DigitalIdentitySettings v-else-if="!quickBridge && !companionMessageId" v-model="identitySelection" execution="save" :disabled="loading || saving" />
        <div class="note-save-options">
          <label v-if="ownNote" class="note-polish" :title="polishHint">
            <input type="checkbox" role="switch" aria-label="自动润色正文" :checked="polishEnabled" :disabled="loading || saving || !accountPolishEnabled"
              :aria-describedby="polishHintId" @change="changePolish">
            <span class="note-polish-track" aria-hidden="true"></span>
            <span>自动润色正文</span>
            <span :id="polishHintId" hidden>{{ polishHint }}</span>
          </label>
          <WaoButton class="save-note" variant="primary" title="Ctrl / ⌘ + Enter 保存" aria-keyshortcuts="Control+Enter Meta+Enter"
            :aria-busy="saving || undefined" :disabled="!(canSave || (!!note && !dirty && !saving && !creatingTag && !tagManaging)) || finishingUploads" @click="save(true)">
            <i v-if="note && !finishingUploads && !error && !uploadError" class="ri-check-line" aria-hidden="true" />
            {{ finishingUploads ? '正在处理附件' : error || uploadError ? '重试保存' : note ? '完成' : quickBridge ? '记下 ⌘↵' : quickLayout ? '记下' : simple ? '小记一下' : '记下来了' }}
          </WaoButton>
        </div>
      </div>
    </footer>
    <Teleport to="body"><div v-if="tagSuggestionsOpen" class="tag-suggestion-menu" role="listbox" aria-label="最近常用标签" :style="tagSuggestionStyle"><div>最近常用</div><button v-for="tag in choices.slice(0, 8)" :key="tag" type="button" role="option" :aria-selected="tags.includes(tag)" :disabled="saving || (!tags.includes(tag) && tags.length >= 20)" @mousedown.prevent @click="insertSuggestedTag(tag)"><TaskLabelChip :tag="tag" /><span>{{ tags.includes(tag) ? '已选' : '' }}</span></button><small>按使用频次排序 · Esc 收起</small></div></Teleport>
  </section>
</template>

<style scoped>
.note-sketch-button { display:inline-flex; align-items:center; gap:4px; flex:none; min-height:36px; padding:0 var(--wao-space-1); border:0; border-radius:var(--wao-radius-control); background:transparent; color:var(--wao-text-3); font:inherit; cursor:pointer; }
.note-sketch-button:hover { background:var(--wao-bg-hover); color:var(--wao-text); }

.note-exit-mask { position:fixed; inset:0; z-index:2500; display:grid; place-items:center; background:rgb(24 28 46 / .28); padding:20px; }
.note-exit-dialog { width:min(380px,100%); box-sizing:border-box; padding:26px; border-radius:16px; background:var(--wao-bg-card); box-shadow:0 20px 70px rgb(20 24 45 / .18); }
.note-exit-dialog > i { color:var(--wao-primary); font-size:22px; }
.note-exit-dialog h3 { margin:14px 0 8px; color:var(--wao-text-1); font-size:18px; }
.note-exit-dialog p { color:var(--wao-text-2); font-size:13px; line-height:1.7; }
.note-exit-dialog > div { display:flex; justify-content:flex-end; gap:10px; margin-top:24px; }
.note-exit-dialog button { padding:9px 14px; border:1px solid var(--wao-line-control); border-radius:8px; background:var(--wao-bg-card); color:var(--wao-text-1); cursor:pointer; }
.note-exit-dialog .exit-save { background:var(--wao-primary); border-color:var(--wao-primary); color:white; }
.note-exit-dialog button:focus-visible { outline:2px solid var(--wao-primary); outline-offset:3px; }
.note-exit-dialog button:disabled { opacity:.55; cursor:wait; }
.note-composer { position: relative; display: flex; flex-direction: column; min-width: 0; box-sizing: border-box; border: 1px solid var(--wao-line); border-radius: var(--wao-radius-card); padding: var(--wao-space-2); background: var(--wao-bg-card); }
.note-composer.inline:not(.fullscreen) { padding: 0; border: 0; border-radius: 0; }
.inline:not(.fullscreen) .editor-space { min-height: 160px; max-height: min(68dvh, 640px); }
.inline.expanded:not(.fullscreen) .editor-space { max-height: none; }
.inline.expanded:not(.fullscreen) .editor-space :deep(.md-body) { overflow: visible; flex-basis: auto; }
.inline .composer-heading { flex-wrap: wrap; }
.note-composer:focus-within { border-color: var(--wao-line-strong); }
.note-composer { --editor-outset: 14px; }
.note-composer.inline { --editor-outset: 0px; }
.note-composer.fullscreen { --editor-outset: 22px; }
.note-composer.quick-layout { --editor-outset: 10px; }
@media (hover: hover) and (min-width: 601px) {
  .composer-heading, .inline-heading { padding-inline-start: calc(44px - var(--editor-outset)); }
  .note-composer:not(.inline) .editor-space :deep(.composer-tags) { padding-inline-start: calc(44px - var(--editor-outset)); }
}
.composer-heading { display: flex; align-items: center; gap: 8px; margin-bottom: 12px; }
.composer-heading i { color: var(--wao-text-3); font-size: var(--wao-font-section); }
.inline-heading { display: flex; align-items: center; flex-wrap: nowrap; gap: 6px; margin: 0 0 12px; min-width: 0; }
.inline-heading .fullscreen-toggle { flex: 0 0 auto; margin-left: auto; padding: 4px 7px; border: 0; color: var(--wao-text-3); }
.inline-heading .fullscreen-toggle:hover { background: var(--wao-bg-hover); color: var(--wao-primary-text); }
.composer-title-input {
  flex: 1;
  width: 0;
  min-width: 0;
  padding: 4px 0;
  border: 0;
  background: transparent;
  color: var(--wao-text);
  font: var(--wao-weight-heading) var(--wao-font-title) / var(--wao-line-heading) var(--wao-font);
  outline: none;
}
.composer-title-input::placeholder { color: var(--wao-text-3); }
.composer-title-input:focus-visible { outline: 1px solid var(--wao-line-control); outline-offset: 2px; }
.inline-heading .tag-chip, .inline-heading .add-tag { padding: 3px 7px; font-size: var(--wao-font-caption); }
.composer-editor-layout { display: flex; flex: 1; min-width: 0; min-height: 0; }
.composer-images { flex: 0 0 clamp(180px, 28%, 300px); align-self: stretch; min-height: 0; overflow: auto; margin-left: 16px; padding: 12px; border: 1px solid var(--wao-line); border-radius: 10px; }
.images-stacked.has-image-rail .composer-editor-layout { flex-direction: column; }
.images-stacked .composer-images { flex: 0 1 auto; width: 100%; max-height: 220px; margin: 14px 0 0; }
.images-stacked.has-image-rail .composer-editor-main { min-height: 160px; }
.fullscreen.images-stacked.has-image-rail .composer-editor-main { min-height: 80px; }
.fullscreen.images-stacked .composer-images { max-height: min(220px, calc(var(--note-visible-height, 100dvh) * .28)); }
.composer-image-lightbox { position: fixed; inset: 0; z-index: 2400; display: grid; place-items: center; padding: 32px; background: rgba(15, 18, 28, .82); }
.composer-image-lightbox > img { max-width: 100%; max-height: calc(100dvh - 64px); object-fit: contain; }
.composer-image-lightbox > button { position: absolute; top: 16px; right: 20px; border: 0; padding: 10px; color: white; background: rgba(255,255,255,.16); font-size: 22px; }
.composer-editor-main { display: flex; flex-direction: column; flex: 1; min-width: 0; min-height: 0; }
.composer-editor-main :deep(img.md-img) { max-height: min(38vh, 320px); object-fit: contain; }
.composer-editor-main :deep(.note-image-node img.md-img) { max-height: none; }
button { border: 1px solid var(--wao-line-control); background: var(--wao-bg-card); color: var(--wao-text-2); border-radius: 8px; padding: 8px 13px; cursor: pointer; }
.composer-footer {
  container: note-footer / inline-size;
  display: grid;
  flex-shrink: 0;
  gap: var(--wao-space-1);
  margin-block-start: var(--wao-space-1);
  padding-block-start: var(--wao-space-1);
  border-top: 1px solid var(--wao-line);
}
.composer-footer > .composer-tags { margin: 0; }
.composer-footer-row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto auto;
  align-items: center;
  gap: var(--wao-space-1);
}
.composer-feedback {
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 0 var(--wao-space-1);
}
.composer-feedback, .composer-footer-notice {
  color: var(--wao-text-3);
  font-size: var(--wao-font-help);
}
.composer-footer-notice { margin: 0; }
.composer-status { min-width: 0; overflow-wrap: anywhere; }
.composer-word-count { white-space: nowrap; font-variant-numeric: tabular-nums; }
.composer-footer-row :deep(.identity-trigger) {
  min-width: var(--wao-control-height);
  min-height: var(--wao-control-height);
}
.composer-close, .save-note { white-space: nowrap; }
.save-note.wao-button { font-weight: 600; color: var(--wao-bg-card); background: var(--wao-text); border-color: transparent; }
.save-note.wao-button:hover:not(:disabled) { background: var(--wao-text-2); }
.note-save-options {
  grid-column: -2;
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: var(--wao-space-1);
}
.note-polish {
  display: flex;
  align-items: center;
  gap: var(--wao-space-1);
  min-width: 0;
  min-height: var(--wao-control-height);
  position: relative;
  font-size: var(--wao-font-body);
}
.note-polish input { position: absolute; inset: 0; width: 100%; height: 100%; margin: 0; opacity: 0; cursor: pointer; }
.note-polish input:disabled { cursor: default; }
.note-polish-track { display: flex; align-items: center; width: 32px; height: 18px; padding: 2px; flex: none; border-radius: var(--wao-radius-pill); background: var(--wao-text-weak); }
.note-polish-track::after { content: ''; width: 14px; height: 14px; border-radius: var(--wao-radius-pill); background: var(--wao-bg-card); }
.note-polish input:checked + .note-polish-track { justify-content: flex-end; background: var(--wao-text); }
.note-polish input:focus-visible + .note-polish-track { outline: 2px solid var(--wao-primary); outline-offset: 2px; }
@container note-footer (max-width: 390px) {
  .composer-footer-row { grid-template-columns: minmax(0, 1fr) auto; }
  .note-save-options { grid-column: 1 / -1; }
}
@container note-footer (max-width: 260px) {
  .note-save-options, .note-polish { gap: calc(var(--wao-space-1) / 2); }
  .save-note { padding-inline: var(--wao-space-1); }
}
@media (max-width: 760px), (pointer: coarse) {
  .composer-footer-row :deep(.identity-trigger) { min-width: 44px; min-height: 44px; }
  .composer-close, .save-note, .note-polish { min-height: 44px; }
}
button:disabled { opacity: .5; cursor: default; }
.error { color: var(--wao-danger-strong) !important; font-size: var(--wao-font-help); overflow-wrap: anywhere; }
@media (max-width: 600px) { .note-composer { padding: 12px; } .composer-heading { flex-wrap: wrap; } .composer-heading span { width: 100%; } }
button:focus-visible { outline: 2px solid var(--wao-primary); outline-offset: 2px; }
</style>

<style scoped>

.composer-heading b { font-size: var(--wao-font-body); }
.fullscreen-toggle { margin-left: auto; padding: 5px 7px; border: 0; }
.fullscreen-toggle i { font-size: 17px; color: var(--wao-text-3); }
.editor-space { flex: 1; min-height: 0; display: flex; flex-direction: column; }
.fullscreen-quick-tags { display: flex; align-items: center; flex-wrap: wrap; gap: 7px; margin: 2px 0 14px; }
.fullscreen-quick-tags > i { color: var(--wao-text-weak); font-size: 14px; }
.fullscreen-quick-tags button { display: inline-flex; align-items: center; gap: 5px; border: 0; border-radius: 20px; padding: 3px 11px; background: var(--wao-bg-sub-2); color: var(--wao-text-3); font-size: var(--wao-font-caption); }
.fullscreen-quick-tags button:hover, .fullscreen-quick-tags button.selected { background: var(--wao-primary-soft); color: var(--wao-primary-text); }
.quick-tag-hash { opacity: .6; font-size: var(--wao-font-caption); }
@media (pointer: coarse) { .fullscreen-quick-tags button { min-height: 44px; } }
.editor-space :deep(.md) { flex: 1; min-width: 0; min-height: 0; display: flex; flex-direction: column; }
.editor-space :deep(.md-editor-wrap) { flex: 1; min-height: 0; display: flex; flex-direction: column; }
.editor-space :deep(.md-body) { flex: 1 1 0; min-height: 0 !important; overflow-x: hidden; overflow-y: auto; display: flex; flex-direction: column; cursor: text; }
.editor-space :deep(.md-body .tiptap) { font-size: var(--wao-font-reading); line-height: var(--wao-line-body); flex: 1 0 auto; min-height: 100%; box-sizing: border-box; cursor: text; }
.new-tag-form { display: flex; flex-wrap: wrap; gap: 7px; width: 100%; }
.new-tag-form input { min-width: 0; flex: 1; border: 1px solid var(--wao-line-control); border-radius: 6px; padding: 6px; background: var(--wao-bg-card); color: var(--wao-text-2); }
.new-tag-form .error { width: 100%; }
.editor-space :deep(.md-body) { overflow-wrap: anywhere; }
.composer-tags, .tag-picker { display: flex; gap: 7px; flex-wrap: wrap; }
.composer-tags { min-width: 0; }
.tag-picker { margin-top: 12px; }
.composer-tags button, .tag-picker button { padding: 5px 8px; font-size: var(--wao-font-caption); max-width: 100%; overflow-wrap: anywhere; }
.tag-chip, .tag-picker button[aria-pressed="true"] { color: var(--wao-primary-text); background: var(--wao-bg-hover); }
.tag-picker { padding: 10px; border: 1px solid var(--wao-line-control); border-radius: 8px; max-height: 150px; overflow: auto; }
.tag-picker span { color: var(--wao-text-3); font-size: var(--wao-font-caption); }
.note-composer.fullscreen { position: fixed; inset: 0; z-index: 2100; border-radius: 0; padding: 24px max(24px, calc((100vw - 1100px) / 2)); height: 100dvh; }
.note-composer.fullscreen.writing-narrow { padding-inline: max(24px, calc((100vw - 650px) / 2)); }
.note-composer.fullscreen.has-image-rail { padding-inline: max(24px, calc((100vw - 1440px) / 2)); }
.note-composer.fullscreen.has-image-rail .composer-editor-main { max-width: 1100px; }
.note-composer.fullscreen.has-image-rail.writing-narrow .composer-editor-main { max-width: 650px; }
.note-composer.fullscreen.has-image-rail.writing-narrow { padding-inline: max(24px, calc((100vw - 970px) / 2)); }
.composer-heading .note-width-switch, .inline-heading .note-width-switch { margin-left: 0; }
.composer-heading { flex-wrap: wrap; }
.inline-heading .note-width-switch { flex: none; }
@media (max-width: 600px) { .note-composer.fullscreen.has-image-rail { padding: 12px; } }
.composer-heading .fullscreen-toggle { margin-left: 0; }

@media (max-width: 760px) {
  .note-composer.fullscreen, .note-composer.fullscreen.writing-narrow, .note-composer.fullscreen.has-image-rail, .note-composer.fullscreen.has-image-rail.writing-narrow {
    top: var(--note-visible-top, 0px);
    bottom: auto;
    height: var(--note-visible-height, 100dvh);
    padding: max(12px, env(safe-area-inset-top)) max(12px, env(safe-area-inset-right)) max(12px, env(safe-area-inset-bottom)) max(12px, env(safe-area-inset-left));
  }
  .note-composer .editor-space :deep(.md-body .tiptap) { font-size: var(--wao-font-card-title); line-height: 1.7; }
  /* 正文由 flex 填满输入区，不继承包含边框的最小高度产生空白滚动。 */
  .note-composer .editor-space :deep(.md-body .tiptap) { min-height: 0; }
  .fullscreen-toggle { min-width: 44px; min-height: 44px; }
  .mobile-empty-image-mode { display: none; }
  .composer-heading { gap: 6px; margin-bottom: 4px; }
  .composer-heading > b { flex: 1; }
  .composer-heading > .note-image-mode-switch { order: 4; margin: 0; }
  .composer-heading > .note-width-switch { order: 5; }
  .fullscreen-quick-tags { gap: 6px; margin-bottom: 8px; }
  .fullscreen-quick-tags { flex-wrap: nowrap; overflow-x: auto; flex-shrink: 0; }
  .fullscreen-quick-tags button { min-height: 44px; flex-shrink: 0; }
}
</style>

<style scoped>

.note-composer.contained { min-height: 60dvh; }
.note-composer:not(.inline,.simple) .composer-tags { order:-1; }
.simple .composer-heading { flex-wrap:wrap; gap:4px; padding:0; }
.simple .composer-heading button { display:inline-grid; place-items:center; min-width:34px; min-height:34px; padding:0; border:0; color:var(--wao-text-2); }
.simple .composer-heading .fullscreen-toggle { margin-left:auto; }
.simple .composer-heading button:hover { background:var(--wao-bg-hover); }
.simple .composer-heading button i { font-size:var(--wao-font-section); color:inherit; }
.simple .editor-space :deep(.composer-tags) { order:0; padding:4px 0; overflow:auto; max-height:28%; margin:var(--wao-space-1) 0 0; flex:none; }
.note-composer.simple:not(.fullscreen) .editor-space :deep(.md-editor-wrap.block-controls),
.note-composer.quick-layout:not(.fullscreen) .editor-space :deep(.md-editor-wrap.block-controls) { margin-inline-start: 0; }
.note-composer.simple:not(.fullscreen) .editor-space :deep(.block-controls .md-body),
.note-composer.quick-layout:not(.fullscreen) .editor-space :deep(.block-controls .md-body) { padding-inline-start: 0; }
.note-composer.simple:not(.fullscreen) .editor-space :deep(.block-drag-handle),
.note-composer.quick-layout:not(.fullscreen) .editor-space :deep(.block-drag-handle) { display: none; }
.simple .save-hint { font-size:var(--wao-font-caption); color:var(--wao-text-3); }
@media (max-width: 760px), (hover: none), (pointer: coarse) {
  .simple .save-hint { display: none; }
}
.simple .composer-footer-row { display:flex; flex-wrap:wrap; }
.simple .composer-feedback { flex:1; order:1; }
.simple .note-save-options { display:contents; }
.simple .note-polish { order:2; }
.simple .composer-footer-row :deep(.identity-trigger) { order:3; }
@container note-footer (max-width:370px) {
  .simple .composer-feedback { order:4; flex-basis:100%; }
  .simple .composer-feedback.idle, .simple .save-hint { display:none; }
  .simple .note-polish { margin-left:auto; gap:4px; font-size:var(--wao-font-help); }
  .simple .save-note { padding-inline:var(--wao-space-1); }
  .simple .composer-footer-row { gap:4px; }
}
@media (hover:none), (pointer:coarse) {
  .simple .composer-heading { gap:0; }
  .simple .composer-heading button { min-width:44px; min-height:44px; }
}
.note-composer.inline .inline-heading .add-tag { flex: none; min-width: 30px; width: 30px; min-height: 30px; height: 30px; padding: 0; border: 0; color: var(--wao-text-3); display: inline-grid; place-items: center; }
.note-composer.inline:not(.fullscreen) .inline-heading { padding-inline-start: 0; min-height: 30px; margin-bottom: var(--wao-space-1); }
.note-composer.inline:not(.fullscreen) .inline-heading .note-sketch-button { min-height: 30px; height: 30px; padding: 0 6px; font-size: var(--wao-font-caption); }
.note-composer.inline:not(.fullscreen) .inline-heading .fullscreen-toggle,
.note-composer.inline:not(.fullscreen) .inline-heading :deep(.note-more-actions) { display: inline-grid; place-items: center; width: 30px; height: 30px; min-height: 30px; padding: 0; }
.note-composer.inline:not(.fullscreen) .editor-space :deep(.md-editor-wrap.block-controls) { margin-inline-start: 0; }
.note-composer.inline:not(.fullscreen) .editor-space :deep(.block-controls .md-body) { padding-inline-start: 0; }
.note-composer.inline:not(.fullscreen) .editor-space :deep(.block-drag-handle) { display: none; }
.note-composer.inline:not(.fullscreen) .editor-space :deep(.md-body) { flex: 0 1 auto; min-height: 160px !important; max-height: min(68dvh, 640px); overflow-x: hidden; overflow-y: auto; }
.note-composer.inline.expanded:not(.fullscreen) .editor-space :deep(.md-body) { max-height: none; }
.note-composer.inline:not(.fullscreen) .editor-space :deep(.md-body .tiptap) { min-height: 160px; height: auto; font-size: var(--wao-font-body); line-height: var(--wao-line-body); }
.note-composer.inline:not(.fullscreen) .editor-space :deep(.note-image-node[style*="50%"]:has(> img[alt="文章总览图"])),
.note-composer.inline:not(.fullscreen) .editor-space :deep(.note-image-node[style*="50%"]:has(> img[alt="AI 自动生成配图"])) { width: auto !important; max-width: 100%; margin: 0 0 var(--wao-space-2); }
.note-composer.inline:not(.fullscreen) .editor-space :deep(.note-image-node[style*="50%"] > img[alt="文章总览图"]),
.note-composer.inline:not(.fullscreen) .editor-space :deep(.note-image-node[style*="50%"] > img[alt="AI 自动生成配图"]) { width: auto !important; max-width: 100%; max-height: 280px; }
.note-composer.inline.expanded:not(.fullscreen) .editor-space :deep(.note-image-node[style*="50%"] > img[alt="文章总览图"]),
.note-composer.inline.expanded:not(.fullscreen) .editor-space :deep(.note-image-node[style*="50%"] > img[alt="AI 自动生成配图"]) { max-height: 420px; }
.note-composer.inline:not(.fullscreen) .composer-footer-row { gap: var(--wao-space-1); }
.note-composer.inline:not(.fullscreen) .composer-feedback { font-size: var(--wao-font-caption); color: var(--wao-text-weak); }
.note-composer.inline:not(.fullscreen) .composer-close.wao-button { min-height: 28px; height: 28px; padding: 0 10px; font-size: var(--wao-font-caption); color: var(--wao-text-3); }
.note-composer.inline:not(.fullscreen) .note-polish { min-height: 28px; gap: 5px; font-size: var(--wao-font-caption); color: var(--wao-text-3); }
.note-composer.inline:not(.fullscreen) .note-polish-track { width: 26px; height: 15px; padding: 2px; background: var(--wao-line-strong); transition: background .15s; }
.note-composer.inline:not(.fullscreen) .note-polish-track::after { width: 11px; height: 11px; }
.note-composer.inline:not(.fullscreen) .note-polish input:checked + .note-polish-track { background: var(--wao-note-save); }
.note-composer.inline:not(.fullscreen) .save-note.wao-button { min-height: 28px; height: 28px; padding: 0 12px; gap: 4px; border: 1px solid var(--wao-note-save); border-radius: var(--wao-radius-control); background: var(--wao-note-save); color: var(--wao-on-primary); font-size: var(--wao-font-caption); font-weight: 500; transition: background .15s, border-color .15s, color .15s; }
.note-composer.inline:not(.fullscreen) .save-note.wao-button:hover:not(:disabled) { background: var(--wao-note-save-hover); border-color: var(--wao-note-save-hover); }
.note-composer.inline:not(.fullscreen) .save-note.wao-button:disabled { background: var(--wao-bg-card); border-color: var(--wao-line-control); color: var(--wao-text-faint); opacity: 1; }
.note-composer.inline:not(.fullscreen) .save-note.wao-button i { font-size: var(--wao-font-body); }
@media (hover: none), (pointer: coarse) {
  .note-composer.inline:not(.fullscreen) .inline-heading .note-sketch-button,
  .note-composer.inline:not(.fullscreen) .inline-heading .fullscreen-toggle,
  .note-composer.inline:not(.fullscreen) .inline-heading :deep(.note-more-actions),
  .note-composer.inline:not(.fullscreen) .composer-close.wao-button,
  .note-composer.inline:not(.fullscreen) .save-note.wao-button,
  .note-composer.inline:not(.fullscreen) .note-polish { min-height: 44px; height: auto; }
  .note-composer.inline:not(.fullscreen) .inline-heading .fullscreen-toggle,
  .note-composer.inline:not(.fullscreen) .inline-heading :deep(.note-more-actions) { width: 44px; }
}
@media (max-width: 600px) { .inline-heading:has(.note-width-switch) { flex-wrap: wrap; } .inline-heading .note-width-switch { flex-basis: 100%; justify-content: flex-end; } }
@media (pointer: coarse) { .note-composer.inline .inline-heading .add-tag { min-width: 44px; min-height: 44px; } }
.fullscreen-quick-tags .inline-tag-create { display:flex; flex-wrap:wrap; gap:6px; min-width:0; }
.fullscreen-quick-tags .inline-tag-create input { min-width:0; width:140px; padding:6px; border:1px solid var(--wao-line-control); border-radius:6px; background:var(--wao-bg-card); color:var(--wao-text); }
.fullscreen-quick-tags .add-tag { flex:none; padding:4px 9px; border-radius:7px; }
</style>

<style scoped>

</style>

<style scoped>
.composer-image-lightbox > img{max-height:calc(100dvh - 150px)}
.note-composer.quick-layout { height: 100%; padding: 10px 14px; border: 0; border-radius: 0; }
.quick-layout :deep(.composer-tags) { flex-wrap: nowrap; overflow-x: auto; flex: none; margin: 0; }
.quick-layout :deep(.composer-tags button) { flex: none; min-height: 26px; }
.quick-layout :deep(.composer-tags > i) { display: none; }
.quick-layout :deep(.composer-tags .quick-insert),
.quick-layout :deep(.composer-tags .add-tag) {
  order: -2; display: grid; place-items: center; min-width: 30px; height: 30px; padding: 0;
  font-size: var(--wao-font-card-title); border-radius: var(--wao-radius-control);
  background: transparent; color: var(--wao-text-2);
}
.quick-layout .fullscreen-toggle.quick-insert { order: -1; margin-left: 0; }
.quick-layout :deep(.composer-tags button:hover) { background: var(--wao-primary-soft); color: var(--wao-primary-text); }
.quick-layout :deep(.inline-tag-create) { order: -1; flex: none; }
.quick-layout :deep(.composer-footer) { margin-top: 6px; padding-top: 6px; }
.quick-layout .composer-footer-row { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; }
.quick-layout :deep(.composer-feedback) { flex: 1 1 64px; min-width: 0; }
.quick-layout :deep(.note-save-options) { margin-left: auto; }
.quick-layout :deep(.save-note) { min-height: 32px; }
@media (pointer: coarse) {
  .quick-layout :deep(.composer-tags button), .quick-layout .save-note { min-height: 44px; min-width: 44px; }
}
.composer-image-lightbox > img { transform-origin: center; }
</style>
