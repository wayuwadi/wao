<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, useId, watch } from 'vue'
import * as im from '@/api/conversations'
import { useConversations } from '@/stores/conversations'
import { toast } from '@/composables/toast'
import { useChatMediaDraft } from '@/composables/useChatMediaDraft'
import { chatEmojiPack, prepareChatEmoji, type ChatEmoji } from '@/utils/chatEmoji'
import { chatImageType } from '@/utils/chatImage'
import { chatMentionAt, type ChatMention } from '@/utils/chatMentions'
import type { NormalizedAttachment } from '@/utils/chatMessageSegments'
import {
  createChatMessageTimeFormatter,
  formatChatLocalIso,
  localDayBoundsForIso,
} from '@/utils/chatMessageTime'
import { copyText } from '@/utils/clipboard'
import { formatResourceBytes } from '@/utils/resourceLibrary'
import { localTodayIso } from '@/utils/time'
import type { ContextAction } from '@/types/contextAction'
import ContextActionMenu from '@/components/ui/ContextActionMenu.vue'
import ChatAvatarImage from './ChatAvatarImage.vue'
import ChatAiAnswerView from './ChatAiAnswerView.vue'
import ChatDraftMediaStrip from './ChatDraftMediaStrip.vue'
import ChatEmojiPicker from './ChatEmojiPicker.vue'
import ChatFileCard from './ChatFileCard.vue'
import ChatImage from './ChatImage.vue'
import ChatImageViewer, { type ChatPhoto } from './ChatImageViewer.vue'
import ChatMessageText from './ChatMessageText.vue'
import MessageReadReceipt from './MessageReadReceipt.vue'
import OrcaTwinMessageView from './OrcaTwinMessageView.vue'

export interface BranchMentionTwin {
  id: string
  name: string
  online?: boolean
  onlineState?: string | null
  paused?: boolean
  ownerName?: string | null
  ownerMemberId?: string | null
  avatarColor?: string
}

interface BranchMentionOption {
  key: string
  name: string
  isTwin: boolean
  online?: boolean
  paused?: boolean
  ownerName?: string | null
}

interface BranchTextPart {
  text: string
  isMention: boolean
  isSelf?: boolean
  isTwin?: boolean
}

const BRANCH_DRAFT_LRU_LIMIT = 50
const BRANCH_TITLE_MAX_LEN = 40
const EMOJI_TOKEN_RE = /\[([^\[\]]+)\]/g
const emojiByLabel = new Map<string, ChatEmoji>(
  chatEmojiPack.items.map((item) => [item.label, item]),
)

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function hasCustomEmojiToken(text: string): boolean {
  if (!text || !text.includes('[')) return false
  EMOJI_TOKEN_RE.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = EMOJI_TOKEN_RE.exec(text)) !== null) {
    if (emojiByLabel.has(match[1]!)) return true
  }
  return false
}

function textWithEmojiToHtml(text: string, inline = false): string {
  let out = ''
  let lastIndex = 0
  EMOJI_TOKEN_RE.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = EMOJI_TOKEN_RE.exec(text)) !== null) {
    const label = match[1]!
    const emoji = emojiByLabel.get(label)
    if (!emoji) continue
    if (match.index > lastIndex) {
      out += escapeHtml(text.slice(lastIndex, match.index)).replace(/\n/g, '<br>')
    }
    out += `<span data-chat-emoji="${escapeHtml(emoji.key)}" aria-label="${escapeHtml(emoji.label)}">[${escapeHtml(emoji.label)}]</span>`
    lastIndex = match.index + match[0].length
  }
  if (lastIndex < text.length) {
    out += escapeHtml(text.slice(lastIndex)).replace(/\n/g, '<br>')
  }
  return inline ? out : `<p>${out}</p>`
}

function branchDraftKey(me: string, roomId: string, rootSeq: number): string {
  return `wao.im.branchDraft.${me}.${roomId}.${rootSeq}`
}

function branchDraftIndexKey(me: string): string {
  return `wao.im.branchDraft.index.${me}`
}

function readBranchDraftIndex(me: string): string[] {
  if (!me || typeof localStorage === 'undefined') return []
  try {
    const raw = localStorage.getItem(branchDraftIndexKey(me))
    if (!raw) return []
    const parsed = JSON.parse(raw) as unknown
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : []
  } catch {
    return []
  }
}

function loadPersistedBranchDraft(me: string, roomId: string, rootSeq: number): string {
  if (!me || !roomId || !(rootSeq > 0) || typeof localStorage === 'undefined') return ''
  try {
    return localStorage.getItem(branchDraftKey(me, roomId, rootSeq)) ?? ''
  } catch {
    return ''
  }
}

function savePersistedBranchDraft(me: string, roomId: string, rootSeq: number, text: string) {
  if (!me || !roomId || !(rootSeq > 0) || typeof localStorage === 'undefined') return
  const key = branchDraftKey(me, roomId, rootSeq)
  try {
    const index = readBranchDraftIndex(me).filter((item) => item !== key)
    if (!text) {
      localStorage.removeItem(key)
      localStorage.setItem(branchDraftIndexKey(me), JSON.stringify(index))
      return
    }
    localStorage.setItem(key, text)
    index.push(key)
    while (index.length > BRANCH_DRAFT_LRU_LIMIT) {
      const evicted = index.shift()
      if (evicted) localStorage.removeItem(evicted)
    }
    localStorage.setItem(branchDraftIndexKey(me), JSON.stringify(index))
  } catch {
    /* 忽略本地存储空间不足或禁用异常 */
  }
}

const props = defineProps<{
  roomId: string
  rootSeq: number
  me: string
  people: im.Participant[]
  roomTitle?: string
  roomDirect?: boolean
  twins?: BranchMentionTwin[]
  focusSeq?: number | null
  initialRootMessage?: im.Message | null
  initialSummary?: im.ThreadSummary | null
  canOperateTwin?: (meta: im.MessageMeta) => boolean
  avatarFor?: (senderId: string) => string | undefined
  formatTime?: (iso: string) => string
  twinActionBusy?: boolean
  aiActionBusy?: boolean
  isTodoConverted?: (seq: number) => boolean
  isNoteConverted?: (seq: number) => boolean
  isTodoBusy?: (seq: number) => boolean
  isNoteBusy?: (seq: number) => boolean
}>()

const emit = defineEmits<{
  close: []
  locateRoot: [seq: number]
  summaryUpdated: [rootSeq: number, summary: im.ThreadSummary | null]
  cancelTwin: [dispatchId: string]
  retryTwin: [dispatchId: string]
  cancelAi: [ask: im.AiAsk]
  retryAi: [ask: im.AiAsk]
  saveNote: [message: im.Message]
  toggleTodo: [message: im.Message]
  seen: [rootSeq: number, latestSeq: number]
  syncedMain: []
}>()

const store = useConversations()
const mediaDraft = useChatMediaDraft()

const loading = ref(false)
const loadingOlder = ref(false)
const loadError = ref('')
const rootMessage = ref<im.Message | null>(props.initialRootMessage ?? null)
const originQuestion = ref<im.Message | null>(null)
const branchMessages = ref<im.Message[]>([])
const threadAttachments = ref<im.MessageAttachment[]>([])
const threadParticipants = ref<im.ThreadParticipantRead[]>([])
const threadTitle = ref<string | null>(null)
const threadCompleted = ref(false)
const threadArchived = ref(false)
const hasMore = ref(false)
const summary = ref<im.ThreadSummary | null>(props.initialSummary ?? props.initialRootMessage?.threadSummary ?? null)
const aiAskMap = ref<Map<number, im.AiAsk>>(new Map())

const editingTitle = ref(false)
const titleDraft = ref('')
const savingTitle = ref(false)
const titleError = ref('')
const organizingCompleted = ref(false)
const titleInputRef = ref<HTMLInputElement>()

const draftText = ref('')
const quoteTarget = ref<im.Message | null>(null)
const sending = ref(false)
const sendError = ref('')
const composing = ref(false)
const autoContinueEnabled = ref(true)
const alsoSendToMain = ref(false)

const emojiOpen = ref(false)
const emojiPickerId = useId()
const fileInputRef = ref<HTMLInputElement>()
const viewerSource = ref<string | File | null>(null)
const viewerLocalPhotos = ref<ChatPhoto[] | null>(null)

const streamRef = ref<HTMLElement>()
const inputRef = ref<HTMLTextAreaElement>()
const composerRef = ref<HTMLElement>()
const branchMenu = ref<InstanceType<typeof ContextActionMenu>>()
const activeActionSeq = ref<number | null>(null)
const locatedSeq = ref<number | null>(null)
let locateTimer: ReturnType<typeof setTimeout> | undefined
let draftSaveTimer: ReturnType<typeof setTimeout> | undefined
let lastMarkedReadSeq = 0
let lastReadScopeKey = ''
let hydratingDraft = false
const fallbackTimeFormatter = createChatMessageTimeFormatter()

const mention = ref<ChatMention>()
const mentionIndex = ref(0)
const mentionMenuId = useId()

const recipients = computed(() => props.people.filter((person) => person.memberId !== props.me))
const selfMemberName = computed(
  () => props.people.find((person) => person.memberId === props.me)?.name?.trim() || '',
)

const resolvedRoomTitle = computed(() => {
  if (props.roomTitle?.trim()) return props.roomTitle.trim()
  const found = store.state.rooms.find((r) => r.id === props.roomId)
  return found?.title?.trim() || ''
})

const resolvedRoomDirect = computed(() => {
  if (typeof props.roomDirect === 'boolean') return props.roomDirect
  const found = store.state.rooms.find((r) => r.id === props.roomId)
  return Boolean(found?.direct)
})

const autoTitleSummary = computed(() => {
  const root = rootMessage.value
  if (!root) return '分支回复'
  const text = rootCardSummary(root.body) || root.fileName || '分支回复'
  return text.length > BRANCH_TITLE_MAX_LEN ? `${text.slice(0, BRANCH_TITLE_MAX_LEN)}…` : text
})

const displayTitle = computed(() => threadTitle.value?.trim() || autoTitleSummary.value)

const receiptPeople = computed<im.Participant[]>(() => {
  if (threadParticipants.value.length) {
    return threadParticipants.value.map((p) => ({
      roomId: props.roomId,
      memberId: p.memberId,
      name: p.name,
      joinedSeq: p.joinedSeq,
      readSeq: p.readSeq,
    }))
  }
  return []
})

const mentionCandidates = computed<BranchMentionOption[]>(() => {
  const query = mention.value?.query
  if (query === undefined) return []
  const q = query.trim().toLowerCase()
  const twinItems: BranchMentionOption[] = (props.twins ?? [])
    .filter((bot) => bot.name.toLowerCase().includes(q))
    .map((bot) => ({
      key: `twin:${bot.id}`,
      name: bot.name,
      isTwin: true,
      online: Boolean(bot.online),
      paused: Boolean(bot.paused),
      ownerName: bot.ownerName || bot.ownerMemberId || null,
    }))
  const memberItems: BranchMentionOption[] = recipients.value
    .filter((person) => person.name.toLowerCase().includes(q))
    .map((person) => ({
      key: `member:${person.memberId}`,
      name: person.name,
      isTwin: false,
    }))
  return [...twinItems, ...memberItems]
})

const mentionOptionId = computed(
  () => (mentionCandidates.value[mentionIndex.value] ? `${mentionMenuId}-${mentionIndex.value}` : undefined),
)
const hasMentionTwins = computed(() => mentionCandidates.value.some((item) => item.isTwin))

const knownMentionTargets = computed(() => {
  const map = new Map<string, { name: string; isTwin: boolean; isSelf: boolean }>()
  for (const bot of props.twins ?? []) {
    const clean = bot.name?.trim()
    if (clean) map.set(clean, { name: clean, isTwin: true, isSelf: false })
  }
  for (const person of props.people) {
    const clean = person.name?.trim()
    if (clean && !map.has(clean)) {
      map.set(clean, { name: clean, isTwin: false, isSelf: person.memberId === props.me })
    }
  }
  return Array.from(map.values()).sort((a, b) => b.name.length - a.name.length)
})

function isMentionPrefixBoundary(ch: string): boolean {
  return !/[a-z0-9._%+@＠-]/i.test(ch)
}

function isMentionSuffixBoundary(ch: string): boolean {
  return /[\s\p{P}\p{S}]/u.test(ch)
}

function splitBranchMentions(body: string | null | undefined): BranchTextPart[] {
  const text = body || ''
  const targets = knownMentionTargets.value
  if (!text || !targets.length || (!text.includes('@') && !text.includes('＠'))) {
    return [{ text, isMention: false }]
  }
  const parts: BranchTextPart[] = []
  let cursor = 0
  let i = 0
  while (i < text.length) {
    const ch = text[i]
    if ((ch === '@' || ch === '＠') && (i === 0 || isMentionPrefixBoundary(text[i - 1]!))) {
      let matched: { name: string; isTwin: boolean; isSelf: boolean } | undefined
      for (const target of targets) {
        const end = i + 1 + target.name.length
        if (
          text.startsWith(target.name, i + 1) &&
          (end >= text.length || isMentionSuffixBoundary(text[end]!))
        ) {
          matched = target
          break
        }
      }
      if (matched) {
        if (i > cursor) parts.push({ text: text.slice(cursor, i), isMention: false })
        const end = i + 1 + matched.name.length
        parts.push({
          text: text.slice(i, end),
          isMention: true,
          isSelf: matched.isSelf || (Boolean(selfMemberName.value) && matched.name === selfMemberName.value),
          isTwin: matched.isTwin,
        })
        cursor = end
        i = end
        continue
      }
    }
    i++
  }
  if (cursor < text.length) {
    parts.push({ text: text.slice(cursor), isMention: false })
  }
  return parts.length ? parts : [{ text, isMention: false }]
}

function attachmentsForMessage(msg: im.Message): NormalizedAttachment[] {
  const list: NormalizedAttachment[] = []
  const seen = new Set<number>()
  if (msg.fileName) {
    seen.add(0)
    list.push({
      idx: 0,
      fileName: msg.fileName,
      mediaType: msg.mediaType || chatImageType(msg.fileName, msg.mediaType) || 'application/octet-stream',
      source: im.fileUrl(props.roomId, msg.seq, 0),
    })
  }
  for (const att of threadAttachments.value) {
    if (att.seq !== msg.seq || seen.has(att.idx)) continue
    seen.add(att.idx)
    list.push({
      idx: att.idx,
      fileName: att.fileName,
      mediaType: att.mediaType || chatImageType(att.fileName, att.mediaType) || 'application/octet-stream',
      source: im.fileUrl(props.roomId, msg.seq, att.idx),
    })
  }
  return list.sort((a, b) => a.idx - b.idx)
}

function imageAttachmentsFor(msg: im.Message): NormalizedAttachment[] {
  return attachmentsForMessage(msg).filter(
    (att) => att.mediaType.startsWith('image/') || Boolean(chatImageType(att.fileName, att.mediaType)),
  )
}

function fileAttachmentsFor(msg: im.Message): NormalizedAttachment[] {
  return attachmentsForMessage(msg).filter(
    (att) => !att.mediaType.startsWith('image/') && !chatImageType(att.fileName, att.mediaType),
  )
}

const branchPhotos = computed<ChatPhoto[]>(() => {
  const photos: ChatPhoto[] = []
  for (const msg of branchMessages.value) {
    if (msg.recalled) continue
    for (const att of imageAttachmentsFor(msg)) {
      photos.push({
        source: att.source,
        fileName: att.fileName,
        seq: msg.seq,
        idx: att.idx,
      })
    }
  }
  return photos
})

function openImageViewer(source: string | File) {
  viewerLocalPhotos.value = null
  viewerSource.value = source
}

function previewDraftImage(id: string) {
  const images = mediaDraft.imageItems.value
  const target = images.find((item) => item.id === id)
  if (!target) return
  viewerLocalPhotos.value = images.map((item, idx) => ({
    source: item.file,
    fileName: item.name,
    idx,
  }))
  viewerSource.value = target.file
}

function closeImageViewer() {
  viewerSource.value = null
  viewerLocalPhotos.value = null
}

async function loadViewerPage(direction: number): Promise<boolean> {
  if (direction < 0 && hasMore.value) {
    const prevCount = branchMessages.value.length
    await loadOlderMessages()
    return branchMessages.value.length > prevCount
  }
  return false
}

function locateFromViewer(seq: number) {
  closeImageViewer()
  scrollToFocusedSeq(seq, 1500)
}

function mergeAttachments(list?: im.MessageAttachment[]) {
  if (!list?.length) return
  const map = new Map<string, im.MessageAttachment>()
  for (const att of threadAttachments.value) {
    map.set(`${att.seq}:${att.idx}`, att)
  }
  for (const att of list) {
    map.set(`${att.seq}:${att.idx}`, att)
  }
  threadAttachments.value = Array.from(map.values())
}

function syncMentions() {
  const el = inputRef.value
  if (!el || composing.value) {
    mention.value = undefined
    return
  }
  const caret = el.selectionStart ?? draftText.value.length
  const next = chatMentionAt(draftText.value.slice(0, caret), caret)
  if (next?.from !== mention.value?.from || next?.to !== mention.value?.to || next?.query !== mention.value?.query) {
    mention.value = next
    mentionIndex.value = 0
  }
}

function selectMentionOption(item: BranchMentionOption) {
  const range = mention.value
  const el = inputRef.value
  if (!range || !el) return
  const replacement = `@${item.name} `
  draftText.value = `${draftText.value.slice(0, range.from)}${replacement}${draftText.value.slice(range.to)}`
  const caret = range.from + replacement.length
  mention.value = undefined
  mentionIndex.value = 0
  void nextTick(() => {
    el.focus()
    el.setSelectionRange(caret, caret)
    syncInputHeight()
  })
}

function leaveMention(event: FocusEvent) {
  const next = event.relatedTarget as Node | null
  if (next && composerRef.value?.contains(next)) return
  mention.value = undefined
}

function onInputChange() {
  syncInputHeight()
  syncMentions()
}

function onCompositionEnd() {
  composing.value = false
  syncMentions()
}

function onInputPaste(event: ClipboardEvent) {
  if (mediaDraft.onPaste(event)) {
    sendError.value = ''
  }
}

function toggleEmojiPicker() {
  emojiOpen.value = !emojiOpen.value
}

function closeEmojiPicker(returnFocus = false) {
  emojiOpen.value = false
  if (returnFocus) {
    void nextTick(() => inputRef.value?.focus())
  }
}

function insertEmoji(item: ChatEmoji) {
  const token = `[${item.label}]`
  const el = inputRef.value
  const start = el?.selectionStart ?? draftText.value.length
  const end = el?.selectionEnd ?? start
  draftText.value = `${draftText.value.slice(0, start)}${token}${draftText.value.slice(end)}`
  const caret = start + token.length
  emojiOpen.value = false
  void nextTick(() => {
    el?.focus()
    el?.setSelectionRange(caret, caret)
    syncInputHeight()
  })
}

function openFilePicker() {
  if (sending.value) return
  fileInputRef.value?.click()
}

function onFilePicked(event: Event) {
  const input = event.target as HTMLInputElement
  const files = input.files ? Array.from(input.files) : []
  if (files.length) {
    sendError.value = ''
    mediaDraft.addFiles(files)
  }
  input.value = ''
}

function scrollToFocusedSeq(seq: number | null | undefined, durationMs = 1500) {
  if (!seq || seq <= 0) return
  void nextTick(() => {
    const stream = streamRef.value
    if (!stream) return
    const target = stream.querySelector<HTMLElement>(`[data-branch-seq="${seq}"]`)
    if (!target) return
    locatedSeq.value = seq
    if (typeof target.scrollIntoView === 'function') {
      target.scrollIntoView({ block: 'center', behavior: 'smooth' })
    }
    if (locateTimer) clearTimeout(locateTimer)
    locateTimer = setTimeout(() => {
      if (locatedSeq.value === seq) locatedSeq.value = null
    }, durationMs)
  })
}

function jumpToBranchQuote(replySeq: number | null | undefined) {
  if (!replySeq || replySeq <= 0) return
  if (replySeq === props.rootSeq) {
    triggerLocateRoot()
    return
  }
  scrollToFocusedSeq(replySeq, 1500)
}

function isAiMessage(m: im.Message | null | undefined): boolean {
  return Boolean(m && m.senderId === 'bot:wao-ai')
}

function isTwinMessage(m: im.Message | null | undefined): boolean {
  return Boolean(m && m.meta?.kind === 'orca_twin')
}

function isTwinNotice(m: im.Message | null | undefined): boolean {
  return Boolean(m && m.meta?.kind === 'orca_twin_notice')
}

function avatarMonogram(name: string): string {
  const clean = (name || '').trim()
  return clean ? [...clean][0]! : '?'
}

function timeLabel(iso: string): string {
  if (!iso) return ''
  if (props.formatTime) return props.formatTime(iso)
  return fallbackTimeFormatter.format(iso, localDayBoundsForIso(localTodayIso()))
}

function triggerLocateRoot() {
  const seq = rootMessage.value?.seq
  if (!seq || seq <= 0) return
  emit('locateRoot', seq)
}

function onRootPinClick(event: MouseEvent) {
  if (event.target instanceof Element && event.target.closest('a, button')) return
  const selection = typeof window !== 'undefined' ? window.getSelection()?.toString() : ''
  if (selection && selection.trim().length > 0) return
  triggerLocateRoot()
}

function startEditTitle() {
  if (savingTitle.value) return
  titleDraft.value = threadTitle.value ?? ''
  titleError.value = ''
  editingTitle.value = true
  void nextTick(() => {
    titleInputRef.value?.focus()
    titleInputRef.value?.select()
  })
}

function cancelEditTitle() {
  editingTitle.value = false
  titleError.value = ''
}

async function saveTitle() {
  if (savingTitle.value) return
  const trimmed = titleDraft.value.trim()
  if (trimmed.length > BRANCH_TITLE_MAX_LEN) {
    titleError.value = `标题不能超过 ${BRANCH_TITLE_MAX_LEN} 字`
    return
  }
  const normalized = trimmed ? trimmed : null
  if (normalized === (threadTitle.value ?? null)) {
    editingTitle.value = false
    titleError.value = ''
    return
  }
  savingTitle.value = true
  titleError.value = ''
  try {
    await store.updateThreadMeta(props.roomId, props.rootSeq, normalized)
    threadTitle.value = normalized
    editingTitle.value = false
  } catch (err) {
    titleError.value = err instanceof Error ? err.message : '重命名失败，请重试'
  } finally {
    savingTitle.value = false
  }
}

async function toggleThreadCompleted() {
  if (organizingCompleted.value) return
  const prevCompleted = threadCompleted.value
  const prevArchived = threadArchived.value
  const isDone = prevCompleted || prevArchived
  const nextCompleted = !isDone
  const roomId = props.roomId
  const rootSeq = props.rootSeq
  organizingCompleted.value = true
  try {
    await store.organizeThread(roomId, rootSeq, {
      completed: nextCompleted,
      ...(nextCompleted ? {} : { archived: false }),
    })
    threadCompleted.value = nextCompleted
    if (!nextCompleted) threadArchived.value = false
    if (nextCompleted) {
      toast('分支已标记完成', 'ri-check-line', {
        key: `branch-org:${roomId}:${rootSeq}`,
        duration: 4000,
        action: {
          label: '撤销',
          run: async () => {
            await store.organizeThread(roomId, rootSeq, { completed: false })
            if (props.roomId === roomId && props.rootSeq === rootSeq) {
              threadCompleted.value = false
            }
          },
        },
      })
    } else {
      toast('已恢复分支', 'ri-arrow-go-back-line', {
        key: `branch-org:${roomId}:${rootSeq}`,
        duration: 4000,
        action: {
          label: '撤销',
          run: async () => {
            await store.organizeThread(roomId, rootSeq, {
              completed: prevCompleted,
              archived: prevArchived,
            })
            if (props.roomId === roomId && props.rootSeq === rootSeq) {
              threadCompleted.value = prevCompleted
              threadArchived.value = prevArchived
            }
          },
        },
      })
    }
  } catch (err) {
    sendError.value = err instanceof Error ? err.message : '更新分支状态失败，请重试'
  } finally {
    organizingCompleted.value = false
  }
}

function canShowMsgActions(msg: im.Message): boolean {
  return !msg.recalled && !isTwinNotice(msg)
}

function onMsgMouseEnter(msg: im.Message) {
  if (!canShowMsgActions(msg)) return
  activeActionSeq.value = msg.seq
}

function onMsgMouseLeave(msg: im.Message) {
  if (activeActionSeq.value === msg.seq) {
    activeActionSeq.value = null
  }
}

function onMsgFocusIn(msg: im.Message) {
  if (!canShowMsgActions(msg)) return
  activeActionSeq.value = msg.seq
}

function onMsgFocusOut(event: FocusEvent, msg: im.Message) {
  const current = event.currentTarget as HTMLElement | null
  const next = event.relatedTarget as Node | null
  if (current && next && current.contains(next)) return
  if (activeActionSeq.value === msg.seq) {
    activeActionSeq.value = null
  }
}

function startQuoteMessage(msg: im.Message) {
  if (!canShowMsgActions(msg)) return
  quoteTarget.value = msg
  activeActionSeq.value = null
  branchMenu.value?.close()
  void nextTick(() => inputRef.value?.focus())
}

function clearQuoteTarget() {
  quoteTarget.value = null
}

function copyBranchMessage(msg: im.Message) {
  const text = (msg.body || msg.fileName || '').trim()
  if (!text) return
  void copyText(text, '已复制分支消息')
}

function openBranchContextMenu(event: MouseEvent | KeyboardEvent, msg: im.Message, anchor?: HTMLElement) {
  if (!canShowMsgActions(msg)) return
  const todoConverted = Boolean(props.isTodoConverted?.(msg.seq))
  const noteConverted = Boolean(props.isNoteConverted?.(msg.seq))
  const actions: ContextAction[] = [
    {
      id: 'quote',
      label: '引用',
      icon: 'ri-reply-line',
      run: () => startQuoteMessage(msg),
    },
    {
      id: 'copy',
      label: '复制',
      icon: 'ri-file-copy-line',
      disabled: !(msg.body || msg.fileName || '').trim(),
      run: () => copyBranchMessage(msg),
    },
    {
      id: 'todo',
      label: todoConverted ? '取消待办' : '转待办',
      icon: todoConverted ? 'ri-checkbox-circle-fill' : 'ri-checkbox-circle-line',
      checked: todoConverted || undefined,
      disabled: Boolean(props.isTodoBusy?.(msg.seq)),
      run: () => emit('toggleTodo', msg),
    },
    {
      id: 'note',
      label: noteConverted ? '取消小记' : '转小记',
      icon: noteConverted ? 'ri-sticky-note-fill' : 'ri-sticky-note-line',
      checked: noteConverted || undefined,
      disabled: Boolean(props.isNoteBusy?.(msg.seq)),
      run: () => emit('saveNote', msg),
    },
  ]
  void branchMenu.value?.openAt(event, `${msg.author} 的分支回复`, actions, anchor)
}

function hasConvertedBadges(msg: im.Message): boolean {
  const hasTodo = Boolean(props.isTodoConverted?.(msg.seq))
  const hasNote = !isTwinMessage(msg) && !isAiMessage(msg) && Boolean(props.isNoteConverted?.(msg.seq))
  return hasTodo || hasNote
}

function rootCardSummary(body: string | null | undefined): string {
  if (!body) return ''
  return body
    .replace(/\r\n/g, '\n')
    .replace(/```[\s\S]*?```/g, ' [代码片段] ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/^\s*#+\s+/gm, '')
    .replace(/([：:])\s*\n+\s*[-*+]\s+/g, '$1')
    .replace(/\n+\s*[-*+]\s+/g, '；')
    .replace(/^\s*[-*+]\s+/gm, '')
    .replace(/；+/g, '；')
    .replace(/([：:；。！？])\s*；/g, '$1')
    .replace(/\n+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function branchTextSegment(msg: im.Message): { kind: 'html'; html: string } | { kind: 'text'; text: string } {
  if (msg.richBody) return { kind: 'html', html: msg.richBody }
  if (hasCustomEmojiToken(msg.body)) {
    return { kind: 'html', html: textWithEmojiToHtml(msg.body) }
  }
  return { kind: 'text', text: msg.body }
}

function hasMentionsInText(msg: im.Message): boolean {
  if (msg.richBody) return false
  return splitBranchMentions(msg.body).some((part) => part.isMention)
}

const boundTwinBotId = computed(() => {
  if (summary.value?.boundTwinBotId) return summary.value.boundTwinBotId
  if (rootMessage.value && isTwinMessage(rootMessage.value)) {
    return rootMessage.value.meta?.groupBotId || rootMessage.value.senderId.replace(/^bot:/, '')
  }
  return null
})

const boundTwinName = computed(() => {
  if (summary.value?.boundTwinName) return summary.value.boundTwinName
  if (rootMessage.value && isTwinMessage(rootMessage.value)) {
    return rootMessage.value.meta?.botName || rootMessage.value.author || '数字分身'
  }
  return null
})

const boundAi = computed(() => Boolean(summary.value?.boundAi || isAiMessage(rootMessage.value)))

const hasAutoTarget = computed(() => Boolean(boundTwinBotId.value || boundAi.value))

const autoTargetName = computed(() => {
  if (boundTwinBotId.value) return boundTwinName.value || '数字分身'
  if (boundAi.value) return 'WAO AI'
  return ''
})

const effectiveAutoTarget = computed<im.AutoContinueTarget>(() => {
  if (!hasAutoTarget.value || !autoContinueEnabled.value) return 'none'
  if (boundTwinBotId.value) return 'twin'
  if (boundAi.value) return 'ai'
  return 'none'
})

const totalCount = computed(() => {
  const fromSummary = summary.value?.replyCount ?? 0
  return Math.max(fromSummary, branchMessages.value.filter((m) => !m.recalled).length)
})

const canSend = computed(() => !sending.value && Boolean(draftText.value.trim() || mediaDraft.hasItems.value))

const effectiveComposerError = computed(() => sendError.value || mediaDraft.error.value)

const inputPlaceholder = computed(() => {
  if (hasAutoTarget.value && autoContinueEnabled.value) {
    return `追问 ${autoTargetName.value}，回车发送…`
  }
  if (hasAutoTarget.value) {
    return '仅人工讨论，@ 可提及成员或分身…'
  }
  return '分支回复，@ 提及成员或分身…'
})

function syncInputHeight() {
  const el = inputRef.value
  if (!el) return
  if (!draftText.value) {
    el.style.height = '40px'
    return
  }
  el.style.height = 'auto'
  el.style.height = `${Math.min(112, Math.max(40, el.scrollHeight))}px`
}

function scrollToBottom() {
  void nextTick(() => {
    const el = streamRef.value
    if (el) el.scrollTop = el.scrollHeight
  })
}

function mergeAiAsks(list?: im.AiAsk[]) {
  if (!list?.length) return
  const next = new Map(aiAskMap.value)
  for (const item of list) {
    next.set(item.answerSeq, item)
  }
  aiAskMap.value = next
}

function markVisibleThreadRead(candidateSeq?: number) {
  if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
  const latestBranchSeq = branchMessages.value.reduce((max, item) => Math.max(max, item.seq), 0)
  const targetSeq = Math.max(candidateSeq ?? 0, latestBranchSeq)
  if (!(targetSeq > 0)) return
  const scopeKey = `${props.roomId}:${props.rootSeq}`
  if (scopeKey === lastReadScopeKey && targetSeq <= lastMarkedReadSeq) return
  lastReadScopeKey = scopeKey
  lastMarkedReadSeq = targetSeq
  emit('seen', props.rootSeq, targetSeq)
  void store.markThreadRead(props.roomId, props.rootSeq, targetSeq).catch(() => {
    /* 已读回执网络抖动时静默容错，下次可见或重进再推进 */
  })
}

function onVisibilityChange() {
  if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
    markVisibleThreadRead()
  }
}

async function loadThread(resetAutoDefault = false) {
  loading.value = true
  loadError.value = ''
  try {
    const page = await im.threadMessages(props.roomId, props.rootSeq, undefined, 50)
    rootMessage.value = page.rootMessage
    originQuestion.value = page.originQuestion ?? null
    branchMessages.value = page.messages ?? []
    threadAttachments.value = page.attachments ?? []
    threadParticipants.value = page.participants ?? []
    threadTitle.value = page.title ?? null
    threadCompleted.value = Boolean(page.completed)
    threadArchived.value = Boolean(page.archived)
    hasMore.value = Boolean(page.hasMore)
    summary.value = page.threadSummary ?? null
    aiAskMap.value = new Map()
    mergeAiAsks(page.aiAsks)
    if (resetAutoDefault) {
      autoContinueEnabled.value = true
      alsoSendToMain.value = false
    }
    emit('summaryUpdated', props.rootSeq, summary.value)
    const latestSeq = branchMessages.value.reduce((max, item) => Math.max(max, item.seq), props.rootSeq)
    markVisibleThreadRead(latestSeq)
    if (props.focusSeq && branchMessages.value.some((m) => m.seq === props.focusSeq)) {
      scrollToFocusedSeq(props.focusSeq, 2600)
    } else {
      scrollToBottom()
    }
  } catch (err) {
    loadError.value = err instanceof Error ? err.message : '分支消息加载失败，请重试'
  } finally {
    loading.value = false
  }
}

async function loadOlderMessages() {
  if (loadingOlder.value || !hasMore.value || !branchMessages.value.length) return
  const firstSeq = branchMessages.value[0]!.seq
  loadingOlder.value = true
  try {
    const page = await im.threadMessages(props.roomId, props.rootSeq, firstSeq, 50)
    const existing = new Set(branchMessages.value.map((m) => m.seq))
    const older = (page.messages ?? []).filter((m) => !existing.has(m.seq))
    branchMessages.value = [...older, ...branchMessages.value]
    mergeAttachments(page.attachments)
    hasMore.value = Boolean(page.hasMore)
    mergeAiAsks(page.aiAsks)
  } catch (err) {
    loadError.value = err instanceof Error ? err.message : '加载更早分支消息失败'
  } finally {
    loadingOlder.value = false
  }
}

function upsertBranchMessage(
  msg: im.Message,
  aiAsk?: im.AiAsk | null,
  attachments?: im.MessageAttachment[],
) {
  const idx = branchMessages.value.findIndex((item) => item.seq === msg.seq)
  if (idx >= 0) {
    const next = [...branchMessages.value]
    next[idx] = msg
    branchMessages.value = next
  } else {
    branchMessages.value = [...branchMessages.value, msg].sort((a, b) => a.seq - b.seq)
    scrollToBottom()
  }
  mergeAttachments(attachments)
  if (aiAsk) {
    const next = new Map(aiAskMap.value)
    next.set(aiAsk.answerSeq, aiAsk)
    aiAskMap.value = next
  }
  markVisibleThreadRead(msg.seq)
}

async function sendReply() {
  const text = draftText.value.trim()
  const files = mediaDraft.takeFiles()
  if ((!text && !files.length) || sending.value) return
  sending.value = true
  sendError.value = ''
  const nonce = `br_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`
  const target = effectiveAutoTarget.value
  const syncToMain = alsoSendToMain.value
  const replySeq = quoteTarget.value?.seq
  const richBody = text && hasCustomEmojiToken(text) ? textWithEmojiToHtml(text) : undefined
  try {
    const draftPayload: im.Draft = {
      nonce,
      body: text,
      ...(richBody ? { richBody } : {}),
      ...(replySeq ? { reply: replySeq } : {}),
      threadRootSeq: props.rootSeq,
      autoContinueTarget: target,
      ...(target === 'twin' && boundTwinBotId.value ? { autoContinueTwinBotId: boundTwinBotId.value } : {}),
      ...(syncToMain ? { alsoSendToMain: true } : {}),
    }
    const seq = files.length
      ? await im.send(props.roomId, draftPayload, files)
      : await im.send(props.roomId, draftPayload)
    const quoted = quoteTarget.value
    draftText.value = ''
    savePersistedBranchDraft(props.me, props.roomId, props.rootSeq, '')
    mediaDraft.clear()
    quoteTarget.value = null
    mention.value = undefined
    emojiOpen.value = false
    alsoSendToMain.value = false
    if (syncToMain) {
      emit('syncedMain')
    }
    const selfName = props.people.find((p) => p.memberId === props.me)?.name || '我'
    const sentLocalIso = formatChatLocalIso()
    const firstFile = files[0]
    if (!branchMessages.value.some((m) => m.seq === seq)) {
      const extraAttachments: im.MessageAttachment[] = files.slice(1).map((file, idx) => ({
        seq,
        idx: idx + 1,
        fileName: file.name,
        mediaType: file.type || chatImageType(file.name, file.type) || 'application/octet-stream',
      }))
      upsertBranchMessage(
        {
          seq,
          senderId: props.me,
          author: selfName,
          body: text,
          ...(richBody ? { richBody } : {}),
          replySeq: quoted?.seq ?? null,
          quote: quoted ? quoted.body || quoted.fileName || null : null,
          quoteAuthor: quoted?.author ?? null,
          quoteFileName: quoted?.fileName ?? null,
          quoteMediaType: quoted?.mediaType ?? null,
          fileName: firstFile?.name ?? null,
          mediaType: firstFile
            ? firstFile.type || chatImageType(firstFile.name, firstFile.type) || 'application/octet-stream'
            : null,
          createdAt: sentLocalIso,
          revision: 0,
          recalled: false,
          nonce,
          threadRootSeq: props.rootSeq,
        },
        null,
        extraAttachments,
      )
    }
    if (target === 'twin' || target === 'ai') {
      void loadThread(false)
    } else {
      const nextCount = branchMessages.value.filter((m) => !m.recalled).length
      const nextNames = [selfName, ...(summary.value?.participantNames ?? []).filter((n) => n !== selfName)].slice(0, 4)
      const nextSummary: im.ThreadSummary = {
        rootSeq: props.rootSeq,
        replyCount: nextCount,
        participantNames: nextNames,
        latestReplyAt: sentLocalIso,
        boundTwinBotId: boundTwinBotId.value,
        boundTwinName: boundTwinName.value,
        boundAi: boundAi.value,
        generating: Boolean(summary.value?.generating),
        latestSeq: seq,
      }
      summary.value = nextSummary
      emit('summaryUpdated', props.rootSeq, nextSummary)
    }
  } catch (err) {
    // 失败保护草稿：绝不清空 draftText / mediaDraft / quoteTarget
    sendError.value = err instanceof Error ? err.message : '发送分支回复失败，草稿已保留'
  } finally {
    sending.value = false
  }
}

function onInputKeydown(event: KeyboardEvent) {
  if (mention.value) {
    const items = mentionCandidates.value
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      mention.value = undefined
      return
    }
    if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && items.length) {
      event.preventDefault()
      const step = event.key === 'ArrowDown' ? 1 : -1
      mentionIndex.value = (mentionIndex.value + step + items.length) % items.length
      void nextTick(() => {
        if (mentionOptionId.value) {
          document.getElementById(mentionOptionId.value)?.scrollIntoView?.({ block: 'nearest' })
        }
      })
      return
    }
    if ((event.key === 'Enter' || event.key === 'Tab') && items.length && !composing.value && !event.isComposing) {
      event.preventDefault()
      selectMentionOption(items[mentionIndex.value] ?? items[0]!)
      return
    }
  }
  if (event.key === 'Enter' && !event.shiftKey && !composing.value && !event.isComposing) {
    event.preventDefault()
    void sendReply()
  }
}

function onWindowKeydown(event: KeyboardEvent) {
  if (event.key !== 'Escape' || event.defaultPrevented) return
  if (viewerSource.value !== null) {
    event.stopPropagation()
    closeImageViewer()
    return
  }
  if (emojiOpen.value) {
    event.stopPropagation()
    closeEmojiPicker(true)
    return
  }
  if (mention.value) {
    event.stopPropagation()
    mention.value = undefined
    return
  }
  if (editingTitle.value) {
    event.stopPropagation()
    cancelEditTitle()
    return
  }
  event.stopPropagation()
  emit('close')
}

watch(
  () => [props.roomId, props.rootSeq] as const,
  ([roomId, rootSeq], prev) => {
    if (prev && prev[0] && prev[1]) {
      savePersistedBranchDraft(props.me, prev[0], prev[1], draftText.value)
    }
    rootMessage.value = props.initialRootMessage ?? null
    summary.value = props.initialSummary ?? props.initialRootMessage?.threadSummary ?? null
    originQuestion.value = null
    branchMessages.value = []
    threadAttachments.value = []
    threadParticipants.value = []
    threadTitle.value = null
    threadCompleted.value = false
    threadArchived.value = false
    editingTitle.value = false
    titleError.value = ''
    quoteTarget.value = null
    emojiOpen.value = false
    mediaDraft.clear()
    sendError.value = ''
    activeActionSeq.value = null
    lastMarkedReadSeq = 0
    lastReadScopeKey = ''
    branchMenu.value?.close()
    hydratingDraft = true
    draftText.value = loadPersistedBranchDraft(props.me, roomId, rootSeq)
    hydratingDraft = false
    void loadThread(true)
  },
  { immediate: true },
)

watch(
  () => store.threadMessageHint,
  (hint) => {
    if (!hint || hint.roomId !== props.roomId || hint.rootSeq !== props.rootSeq) return
    if (hint.message) {
      upsertBranchMessage(hint.message, hint.aiAsk, hint.attachments)
    }
  },
)

watch(
  () => store.threadSummaryHint,
  (hint) => {
    if (!hint || hint.roomId !== props.roomId || hint.rootSeq !== props.rootSeq) return
    summary.value = hint.threadSummary
    if (Object.prototype.hasOwnProperty.call(hint, 'title')) {
      threadTitle.value = hint.title ?? null
    }
    emit('summaryUpdated', props.rootSeq, hint.threadSummary)
  },
)

watch(
  () => store.threadReadHint,
  (hint) => {
    if (!hint || hint.roomId !== props.roomId || hint.rootSeq !== props.rootSeq) return
    const idx = threadParticipants.value.findIndex((p) => p.memberId === hint.memberId)
    if (idx < 0) return
    const target = threadParticipants.value[idx]!
    const nextReadSeq = Math.max(target.readSeq, hint.readSeq)
    if (nextReadSeq === target.readSeq) return
    const next = [...threadParticipants.value]
    next[idx] = { ...target, readSeq: nextReadSeq }
    threadParticipants.value = next
  },
)

watch(
  () => store.threadOrganizedHint,
  (hint) => {
    if (!hint || hint.roomId !== props.roomId || hint.rootSeq !== props.rootSeq) return
    if (hint.memberId !== props.me) return
    threadCompleted.value = hint.completed
    threadArchived.value = hint.archived
  },
)

watch(
  () => store.threads.find((t) => t.roomId === props.roomId && t.rootSeq === props.rootSeq),
  (item) => {
    if (!item) return
    threadCompleted.value = item.completed
    threadArchived.value = item.archived
    if (!editingTitle.value && item.title !== undefined) {
      threadTitle.value = item.title ?? null
    }
  },
)

watch(draftText, (val) => {
  void nextTick(syncInputHeight)
  if (hydratingDraft) return
  if (draftSaveTimer) clearTimeout(draftSaveTimer)
  const roomId = props.roomId
  const rootSeq = props.rootSeq
  const me = props.me
  draftSaveTimer = setTimeout(() => {
    savePersistedBranchDraft(me, roomId, rootSeq, val)
  }, 180)
})

watch(
  () => props.focusSeq,
  (seq) => {
    if (seq && branchMessages.value.some((m) => m.seq === seq)) {
      scrollToFocusedSeq(seq, 2600)
    }
  },
)

onMounted(() => {
  void prepareChatEmoji()
  window.addEventListener('keydown', onWindowKeydown)
  document.addEventListener('visibilitychange', onVisibilityChange)
  void nextTick(() => {
    syncInputHeight()
    inputRef.value?.focus()
  })
})

onBeforeUnmount(() => {
  if (locateTimer) clearTimeout(locateTimer)
  if (draftSaveTimer) {
    clearTimeout(draftSaveTimer)
    savePersistedBranchDraft(props.me, props.roomId, props.rootSeq, draftText.value)
  }
  mediaDraft.dispose()
  window.removeEventListener('keydown', onWindowKeydown)
  document.removeEventListener('visibilitychange', onVisibilityChange)
})
</script>

<template>
  <div class="im-branch-backdrop" aria-hidden="true" @click="emit('close')" />
  <aside
    class="im-branch-drawer"
    role="complementary"
    aria-label="分支回复"
    data-testid="chat-branch-drawer"
  >
    <header class="im-branch-head">
      <div class="im-branch-head-main">
        <div class="im-branch-title-group">
          <i class="ri-git-branch-line im-branch-head-icon" aria-hidden="true" />
          <form
            v-if="editingTitle"
            class="im-branch-title-form"
            @submit.prevent="saveTitle"
          >
            <input
              ref="titleInputRef"
              v-model="titleDraft"
              type="text"
              class="im-branch-title-input"
              :maxlength="BRANCH_TITLE_MAX_LEN"
              placeholder="输入分支标题（留空恢复摘要）"
              aria-label="编辑分支标题"
              data-testid="branch-title-input"
              :disabled="savingTitle"
              @keydown.esc.prevent.stop="cancelEditTitle"
              @blur="saveTitle"
            />
          </form>
          <button
            v-else
            type="button"
            class="im-branch-title-btn"
            :title="`${displayTitle}（点击重命名）`"
            data-testid="branch-title-btn"
            @click="startEditTitle"
          >
            <strong class="im-branch-title">{{ displayTitle }}</strong>
            <i class="ri-edit-line im-branch-title-edit-icon" aria-hidden="true" />
          </button>
          <span class="im-branch-count" data-testid="branch-drawer-count">{{ totalCount }} 条</span>
        </div>
        <div v-if="resolvedRoomTitle" class="im-branch-room-sub" data-testid="branch-room-sub">
          {{ resolvedRoomTitle }}
        </div>
        <p v-if="titleError" class="im-branch-title-error" role="alert">{{ titleError }}</p>
      </div>
      <div class="im-branch-head-actions">
        <button
          type="button"
          class="im-branch-head-btn"
          :class="{ 'is-completed': threadCompleted || threadArchived }"
          :disabled="organizingCompleted"
          :aria-label="threadCompleted || threadArchived ? '恢复分支' : '完成分支'"
          :title="threadCompleted || threadArchived ? '恢复到活跃分支' : '标记分支已完成'"
          data-testid="branch-complete-btn"
          @click="toggleThreadCompleted"
        >
          <i
            :class="threadCompleted || threadArchived ? 'ri-arrow-go-back-line' : 'ri-check-line'"
            aria-hidden="true"
          />
          <span>{{ threadCompleted || threadArchived ? '恢复' : '完成' }}</span>
        </button>
        <button
          type="button"
          class="im-icon im-branch-close"
          aria-label="关闭分支回复"
          title="关闭（Esc）"
          @click="emit('close')"
        >
          <i class="ri-close-line" aria-hidden="true" />
        </button>
      </div>
    </header>

    <div
      v-if="rootMessage"
      class="im-branch-root-pin"
      role="button"
      tabindex="0"
      aria-label="定位主聊原消息"
      data-testid="branch-root-pin"
      @click="onRootPinClick"
      @keydown.enter.prevent="triggerLocateRoot"
      @keydown.space.prevent="triggerLocateRoot"
    >
      <div v-if="originQuestion" class="im-branch-origin-row">
        <span class="im-branch-origin-label">原提问 · {{ originQuestion.author }}</span>
        <span class="im-branch-origin-text">{{ originQuestion.body }}</span>
      </div>
      <div
        v-if="isTwinMessage(rootMessage) || isAiMessage(rootMessage)"
        class="im-branch-card is-pinned im-branch-root-card"
        :class="{ 'is-twin': isTwinMessage(rootMessage), 'is-ai': isAiMessage(rootMessage) }"
        data-testid="branch-pinned-root-card"
      >
        <div class="im-branch-root-meta">
          <span class="im-branch-root-author">
            <span
              class="im-branch-avatar"
              :class="{ 'is-twin': isTwinMessage(rootMessage), 'is-ai': isAiMessage(rootMessage) }"
              aria-hidden="true"
            >
              <i v-if="isAiMessage(rootMessage)" class="ri-sparkling-2-line" />
              <i v-else class="ri-sparkling-2-fill" />
            </span>
            <span>{{ rootMessage.author }}</span>
            <span v-if="isTwinMessage(rootMessage)" class="im-bot-badge">
              <i class="ri-sparkling-2-fill" aria-hidden="true" />分身
            </span>
            <span v-else class="im-bot-badge">
              <i class="ri-sparkling-2-line" aria-hidden="true" />AI
            </span>
            <span class="im-branch-root-tag">首答卡</span>
          </span>
          <span class="im-branch-root-meta-right">
            <time class="im-branch-root-time">{{ timeLabel(rootMessage.createdAt) }}</time>
            <i class="ri-corner-up-left-line im-branch-root-jump-icon" aria-hidden="true" />
          </span>
        </div>
        <p class="im-branch-root-body im-branch-root-clamp">
          {{ rootCardSummary(rootMessage.body) || rootMessage.fileName || '原消息' }}
        </p>
      </div>
      <template v-else>
        <div class="im-branch-root-meta">
          <span class="im-branch-root-author">根消息 · {{ rootMessage.author }}</span>
          <span class="im-branch-root-meta-right">
            <time class="im-branch-root-time">{{ timeLabel(rootMessage.createdAt) }}</time>
            <i class="ri-corner-up-left-line im-branch-root-jump-icon" aria-hidden="true" />
          </span>
        </div>
        <p class="im-branch-root-body im-branch-root-clamp">
          {{ rootMessage.body || rootMessage.fileName || '原消息' }}
        </p>
      </template>
    </div>

    <div class="im-branch-stream-wrap">
      <div ref="streamRef" class="im-branch-stream im-scroll" role="log" aria-label="分支消息流">
        <div v-if="loadError" class="im-branch-alert" role="alert">
          <span>{{ loadError }}</span>
          <button type="button" class="im-branch-retry-link" @click="loadThread(false)">重试</button>
        </div>
        <button
          v-if="hasMore"
          type="button"
          class="im-branch-more"
          :disabled="loadingOlder"
          @click="loadOlderMessages"
        >
          {{ loadingOlder ? '加载中…' : '加载更早分支回复' }}
        </button>
        <p v-if="loading && !branchMessages.length" class="im-branch-empty" aria-busy="true">正在加载分支回复…</p>
        <p v-else-if="!branchMessages.length" class="im-branch-empty">
          暂无分支回复，在下方输入开始讨论
        </p>

        <article
          v-for="msg in branchMessages"
          :key="msg.seq"
          class="im-branch-msg"
          :class="{
            'is-own': msg.senderId === me,
            'is-card': isTwinMessage(msg) || isAiMessage(msg),
            'is-notice': isTwinNotice(msg),
            'is-located': locatedSeq === msg.seq,
          }"
          :data-branch-seq="msg.seq"
          @mouseenter="onMsgMouseEnter(msg)"
          @mouseleave="onMsgMouseLeave(msg)"
          @focusin="onMsgFocusIn(msg)"
          @focusout="onMsgFocusOut($event, msg)"
          @contextmenu.prevent="openBranchContextMenu($event, msg)"
        >
          <div v-if="isTwinNotice(msg) && !msg.recalled" class="im-twin-notice" role="status">
            <i class="ri-shield-keyhole-line" aria-hidden="true" />
            <span>{{ msg.body }}</span>
          </div>
          <div v-else-if="msg.recalled" class="im-branch-recalled">
            {{ msg.senderId === me ? '你撤回了一条分支回复' : `${msg.author} 撤回了一条分支回复` }}
          </div>
          <template v-else>
            <div class="im-branch-msg-meta">
              <span
                class="im-branch-avatar"
                :class="{ 'is-twin': isTwinMessage(msg), 'is-ai': isAiMessage(msg) }"
                aria-hidden="true"
              >
                <i v-if="isAiMessage(msg)" class="ri-sparkling-2-line" />
                <i v-else-if="isTwinMessage(msg)" class="ri-sparkling-2-fill" />
                <ChatAvatarImage v-else :src="avatarFor ? avatarFor(msg.senderId) : ''">
                  {{ avatarMonogram(msg.author) }}
                </ChatAvatarImage>
              </span>
              <span class="im-branch-author">
                {{ msg.author }}
                <span v-if="isTwinMessage(msg)" class="im-bot-badge">
                  <i class="ri-sparkling-2-fill" aria-hidden="true" />分身
                </span>
                <span v-else-if="isAiMessage(msg)" class="im-bot-badge">
                  <i class="ri-sparkling-2-line" aria-hidden="true" />AI
                </span>
              </span>
              <time class="im-branch-time">{{ timeLabel(msg.createdAt) }}</time>
            </div>

            <div v-if="isTwinMessage(msg) && msg.meta" class="im-branch-card is-twin">
              <OrcaTwinMessageView
                :body="msg.body"
                :meta="msg.meta"
                :can-operate="canOperateTwin ? canOperateTwin(msg.meta) : false"
                :busy="twinActionBusy"
                in-branch
                @cancel="emit('cancelTwin', $event)"
                @retry="emit('retryTwin', $event)"
                @save-note="emit('saveNote', msg)"
              />
            </div>
            <div v-else-if="isAiMessage(msg)" class="im-branch-card is-ai">
              <ChatAiAnswerView
                :body="msg.body"
                :ask="aiAskMap.get(msg.seq)"
                :busy="aiActionBusy"
                in-branch
                @cancel="emit('cancelAi', $event)"
                @retry="emit('retryAi', $event)"
                @save-note="emit('saveNote', msg)"
              />
            </div>
            <div v-else class="im-branch-bubble-row">
              <MessageReadReceipt
                v-if="msg.senderId === me && receiptPeople.length"
                :people="receiptPeople"
                :sender="msg.senderId"
                :seq="msg.seq"
                :room-id="roomId"
                :direct="resolvedRoomDirect"
                show-label
                compact
              />
              <div class="im-branch-bubble">
                <button
                  v-if="msg.replySeq"
                  type="button"
                  class="im-branch-quote-ref"
                  :disabled="Boolean(msg.quoteDeleted)"
                  data-testid="branch-msg-quote-ref"
                  @click="jumpToBranchQuote(msg.replySeq)"
                >
                  <span class="im-branch-quote-author">{{ msg.quoteAuthor || '引用消息' }}</span>
                  <span class="im-branch-quote-text">
                    {{ msg.quoteDeleted ? '原消息已删除' : (msg.quote || msg.quoteFileName || '查看原消息') }}
                  </span>
                </button>

                <div v-if="imageAttachmentsFor(msg).length" class="im-branch-media-grid">
                  <ChatImage
                    v-for="att in imageAttachmentsFor(msg)"
                    :key="`${msg.seq}:${att.idx}`"
                    :source="att.source"
                    :name="att.fileName"
                    @preview="openImageViewer"
                  />
                </div>

                <div v-if="fileAttachmentsFor(msg).length" class="im-branch-file-list">
                  <ChatFileCard
                    v-for="att in fileAttachmentsFor(msg)"
                    :key="`${msg.seq}:${att.idx}`"
                    :source="att.source"
                    :name="att.fileName"
                    :media-type="att.mediaType"
                  />
                </div>

                <div v-if="msg.body || msg.richBody" class="im-branch-text-body">
                  <template v-if="hasMentionsInText(msg)">
                    <template v-for="(part, idx) in splitBranchMentions(msg.body)" :key="idx">
                      <span
                        v-if="part.isMention"
                        class="im-branch-mention"
                        :class="{ 'is-self': part.isSelf, 'is-twin': part.isTwin }"
                      >{{ part.text }}</span>
                      <ChatMessageText
                        v-else-if="hasCustomEmojiToken(part.text)"
                        class="im-branch-inline-text"
                        :segment="{ kind: 'html', html: textWithEmojiToHtml(part.text, true) }"
                      />
                      <template v-else>{{ part.text }}</template>
                    </template>
                  </template>
                  <ChatMessageText v-else :segment="branchTextSegment(msg)" />
                </div>
              </div>
            </div>

            <div
              v-if="activeActionSeq === msg.seq"
              class="im-branch-hover-bar"
              role="toolbar"
              aria-label="分支消息快捷操作"
              data-testid="branch-msg-hover-bar"
            >
              <button
                type="button"
                class="im-branch-hover-btn"
                title="引用"
                aria-label="引用"
                data-testid="branch-msg-quote-btn"
                @click="startQuoteMessage(msg)"
              >
                <i class="ri-reply-line" aria-hidden="true" />
              </button>
              <button
                type="button"
                class="im-branch-hover-btn"
                title="复制"
                aria-label="复制"
                data-testid="branch-msg-copy-btn"
                @click="copyBranchMessage(msg)"
              >
                <i class="ri-file-copy-line" aria-hidden="true" />
              </button>
              <button
                type="button"
                class="im-branch-hover-btn"
                :class="{ 'is-active': isTodoConverted ? isTodoConverted(msg.seq) : false }"
                :aria-pressed="isTodoConverted ? isTodoConverted(msg.seq) : false"
                :disabled="isTodoBusy ? isTodoBusy(msg.seq) : false"
                :title="isTodoConverted && isTodoConverted(msg.seq) ? '取消待办' : '转待办'"
                data-testid="branch-msg-todo-btn"
                @click="emit('toggleTodo', msg)"
              >
                <i
                  :class="isTodoConverted && isTodoConverted(msg.seq) ? 'ri-checkbox-circle-fill' : 'ri-checkbox-circle-line'"
                  aria-hidden="true"
                />
                <span>{{ isTodoConverted && isTodoConverted(msg.seq) ? '已转待办' : '转待办' }}</span>
              </button>
              <button
                v-if="!isTwinMessage(msg) && !isAiMessage(msg)"
                type="button"
                class="im-branch-hover-btn"
                :class="{ 'is-active': isNoteConverted ? isNoteConverted(msg.seq) : false }"
                :aria-pressed="isNoteConverted ? isNoteConverted(msg.seq) : false"
                :disabled="isNoteBusy ? isNoteBusy(msg.seq) : false"
                :title="isNoteConverted && isNoteConverted(msg.seq) ? '取消小记' : '转小记'"
                data-testid="branch-msg-note-btn"
                @click="emit('saveNote', msg)"
              >
                <i
                  :class="isNoteConverted && isNoteConverted(msg.seq) ? 'ri-sticky-note-fill' : 'ri-sticky-note-line'"
                  aria-hidden="true"
                />
                <span>{{ isNoteConverted && isNoteConverted(msg.seq) ? '已转小记' : '转小记' }}</span>
              </button>
              <button
                type="button"
                class="im-branch-hover-btn"
                title="更多操作"
                aria-label="更多操作"
                data-testid="branch-msg-more-btn"
                @click="openBranchContextMenu($event, msg, $event.currentTarget as HTMLElement)"
              >
                <i class="ri-more-fill" aria-hidden="true" />
              </button>
            </div>
            <div
              v-if="hasConvertedBadges(msg)"
              class="im-branch-converted-badges"
              data-testid="branch-msg-converted-badges"
            >
              <button
                v-if="isTodoConverted && isTodoConverted(msg.seq)"
                type="button"
                class="im-branch-status-chip"
                :disabled="isTodoBusy ? isTodoBusy(msg.seq) : false"
                title="点击取消待办"
                data-testid="branch-msg-todo-badge"
                @click="emit('toggleTodo', msg)"
              >
                <i class="ri-checkbox-circle-fill" aria-hidden="true" />
                <span>已转待办</span>
              </button>
              <button
                v-if="!isTwinMessage(msg) && !isAiMessage(msg) && isNoteConverted && isNoteConverted(msg.seq)"
                type="button"
                class="im-branch-status-chip"
                :disabled="isNoteBusy ? isNoteBusy(msg.seq) : false"
                title="点击取消小记"
                data-testid="branch-msg-note-badge"
                @click="emit('saveNote', msg)"
              >
                <i class="ri-sticky-note-fill" aria-hidden="true" />
                <span>已转小记</span>
              </button>
            </div>
          </template>
        </article>
      </div>
    </div>

    <footer
      ref="composerRef"
      class="im-branch-composer"
      :class="{ 'is-dragging': mediaDraft.dragging.value }"
      @focusout="leaveMention"
      @dragenter="mediaDraft.onDragEnter"
      @dragover="mediaDraft.onDragOver"
      @dragleave="mediaDraft.onDragLeave"
      @drop="mediaDraft.onDrop"
    >
      <div
        v-if="mention"
        class="im-mention-picker im-branch-mention-picker"
        data-testid="branch-mention-picker"
      >
        <div :id="mentionMenuId" role="listbox" aria-label="分支回复提及成员与数字分身">
          <button
            v-for="(item, index) in mentionCandidates"
            :id="`${mentionMenuId}-${index}`"
            :key="item.key"
            type="button"
            role="option"
            class="im-mention-option"
            :class="{ 'is-twin': item.isTwin, 'is-paused': item.paused }"
            :tabindex="-1"
            :aria-selected="index === mentionIndex"
            @mousedown.prevent
            @click="selectMentionOption(item)"
          >
            <span class="im-mention-name">
              <span
                v-if="hasMentionTwins"
                class="im-mention-dot"
                :class="
                  item.isTwin
                    ? { 'is-online': !item.paused && item.online, 'is-paused': item.paused }
                    : 'is-placeholder'
                "
                aria-hidden="true"
              />
              <span class="im-clip">{{ item.name }}</span>
              <span v-if="item.isTwin" class="im-mention-twin-badge">分身</span>
            </span>
            <span v-if="item.isTwin" class="im-mention-sub">
              {{ item.paused ? '已暂停' : item.online ? '在线' : '暂离线' }}
              <template v-if="item.ownerName"> · {{ item.ownerName }}</template>
            </span>
          </button>
        </div>
        <p v-if="!mentionCandidates.length" class="im-caption">没有匹配的会话成员或数字分身</p>
      </div>

      <ChatEmojiPicker
        v-if="emojiOpen"
        :id="emojiPickerId"
        :history-scope="me"
        @select="insertEmoji"
        @close="closeEmojiPicker"
      />

      <div
        v-if="hasAutoTarget"
        class="im-branch-auto-bar"
        :class="{ 'is-manual': !autoContinueEnabled }"
        data-testid="branch-auto-bar"
      >
        <span class="im-branch-auto-text">
          <i
            :class="autoContinueEnabled ? 'ri-sparkling-2-line' : 'ri-user-voice-line'"
            aria-hidden="true"
          />
          <template v-if="autoContinueEnabled">
            免重复 @，自动续聊 {{ autoTargetName }}
          </template>
          <template v-else>
            仅人工讨论 · 不自动唤起「{{ autoTargetName }}」
          </template>
        </span>
        <button
          type="button"
          class="im-branch-auto-toggle"
          :class="{ 'is-on': autoContinueEnabled }"
          :aria-pressed="autoContinueEnabled"
          data-testid="branch-auto-toggle"
          @click="autoContinueEnabled = !autoContinueEnabled"
        >
          {{ autoContinueEnabled ? '仅人工讨论' : `续聊 ${autoTargetName}` }}
        </button>
      </div>

      <p v-if="effectiveComposerError" class="im-branch-send-error" role="alert">
        <span>{{ effectiveComposerError }}</span>
        <button v-if="sendError" type="button" class="im-branch-retry-link" @click="sendReply">重试</button>
      </p>

      <div v-if="quoteTarget" class="im-branch-quote-bar" data-testid="branch-quote-bar">
        <i class="ri-reply-line" aria-hidden="true" />
        <span class="im-branch-quote-bar-text">
          回复 {{ quoteTarget.author }}：{{ quoteTarget.body || quoteTarget.fileName || '[附件]' }}
        </span>
        <button
          type="button"
          class="im-branch-quote-bar-close"
          aria-label="取消引用"
          title="取消引用"
          data-testid="branch-quote-cancel"
          @click="clearQuoteTarget"
        >
          <i class="ri-close-line" aria-hidden="true" />
        </button>
      </div>

      <ChatDraftMediaStrip
        v-if="mediaDraft.draftMediaStripItems.value.length"
        :items="mediaDraft.draftMediaStripItems.value"
        :can-add="mediaDraft.canAddMore.value"
        :disabled="sending"
        @remove="mediaDraft.removeItem"
        @reorder="mediaDraft.reorderItems"
        @preview="previewDraftImage"
        @add="openFilePicker"
      />

      <div v-if="mediaDraft.fileItems.value.length" class="im-branch-draft-files" data-testid="branch-draft-files">
        <div
          v-for="fileItem in mediaDraft.fileItems.value"
          :key="fileItem.id"
          class="im-branch-draft-file-chip"
        >
          <i class="ri-file-line" aria-hidden="true" />
          <span class="im-branch-draft-file-name" :title="fileItem.name">{{ fileItem.name }}</span>
          <small class="im-branch-draft-file-size">{{ formatResourceBytes(fileItem.size) }}</small>
          <button
            type="button"
            class="im-branch-draft-file-remove"
            :aria-label="`移除 ${fileItem.name}`"
            :disabled="sending"
            @click="mediaDraft.removeItem(fileItem.id)"
          >
            <i class="ri-close-line" aria-hidden="true" />
          </button>
        </div>
      </div>

      <div class="im-branch-input-row">
        <textarea
          ref="inputRef"
          v-model="draftText"
          class="im-branch-input"
          rows="1"
          :placeholder="inputPlaceholder"
          aria-label="输入分支回复内容"
          :aria-controls="mention ? mentionMenuId : undefined"
          :aria-activedescendant="mention ? mentionOptionId : undefined"
          :aria-autocomplete="mention ? 'list' : undefined"
          :disabled="sending"
          @input="onInputChange"
          @paste="onInputPaste"
          @click="syncMentions"
          @select="syncMentions"
          @keyup.left="syncMentions"
          @keyup.right="syncMentions"
          @compositionstart="composing = true"
          @compositionend="onCompositionEnd"
          @keydown="onInputKeydown"
        />
      </div>

      <div class="im-branch-send-foot">
        <div class="im-branch-tools-left">
          <button
            type="button"
            class="im-branch-tool-btn"
            :class="{ 'is-active': emojiOpen }"
            :aria-expanded="emojiOpen ? 'true' : 'false'"
            :aria-controls="emojiPickerId"
            aria-label="选择表情"
            title="表情"
            data-testid="branch-emoji-btn"
            :disabled="sending"
            @click="toggleEmojiPicker"
          >
            <i class="ri-emotion-line" aria-hidden="true" />
          </button>
          <button
            type="button"
            class="im-branch-tool-btn"
            aria-label="添加图片或文件"
            title="图片 / 文件"
            data-testid="branch-attach-btn"
            :disabled="sending || !mediaDraft.canAddMore.value"
            @click="openFilePicker"
          >
            <i class="ri-attachment-2" aria-hidden="true" />
          </button>
          <input
            ref="fileInputRef"
            type="file"
            multiple
            class="im-branch-file-input"
            aria-hidden="true"
            tabindex="-1"
            data-testid="branch-file-input"
            @change="onFilePicked"
          />
          <label class="im-branch-sync-main" :class="{ 'is-checked': alsoSendToMain }">
            <input
              v-model="alsoSendToMain"
              type="checkbox"
              class="im-branch-sync-check"
              data-testid="branch-also-send-main"
              :disabled="sending"
            />
            <span>同时发送到主会话</span>
          </label>
        </div>
        <button
          type="button"
          class="im-branch-send-btn"
          :disabled="!canSend"
          data-testid="branch-send-btn"
          @click="sendReply"
        >
          {{ sending ? '发送中' : '发送' }}
        </button>
      </div>
    </footer>
    <ContextActionMenu ref="branchMenu" />
    <ChatImageViewer
      v-if="viewerSource !== null"
      :initial="viewerSource"
      :images="viewerLocalPhotos ?? branchPhotos"
      :older="!viewerLocalPhotos && hasMore"
      :newer="false"
      :load-page="loadViewerPage"
      @close="closeImageViewer"
      @locate="locateFromViewer"
    />
  </aside>
</template>
