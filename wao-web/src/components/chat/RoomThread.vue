<script setup lang="ts">
import { avatarMonogram } from '@/utils/avatarMonogram'
import { computed, defineAsyncComponent, nextTick, onBeforeUnmount, onMounted, reactive, ref, shallowRef, useId, watch } from 'vue'
import { useRouter } from 'vue-router'
import * as im from '@/api/conversations'
import { isNativeChatProtocol } from '@/api/conversationEvents'
import type { Member } from '@/types'
import { useConversationOutbox, type Outgoing } from '@/stores/conversationOutbox'
import { useSessionStore } from '@/stores/session'
import ConversationDailyArchiveSettings from '@/components/capabilities/ConversationDailyArchiveSettings.vue'
import DirectPresencePill from './DirectPresencePill.vue'
import TypingIndicatorDots from './TypingIndicatorDots.vue'
import {
  fetchWeReadPeerReading,
  getCachedWeReadPeerReading,
  setCachedWeReadPeerReading,
  type WeReadPeerReading,
  type WeReadPeerReadingBook,
} from '@/api/weread'
import {
  createNativeTypingPoller,
  createTypingSender,
  formatTypingText,
} from '@/utils/chatTyping'
import ChatHistoryPanel from './ChatHistoryPanel.vue'
import DirectRhythmBar from './DirectRhythmBar.vue'
import DirectMediaTopbarControls from './media/DirectMediaTopbarControls.vue'
import DirectMediaCompanionBar from './media/DirectMediaCompanionBar.vue'
import DirectMediaScreenStage from './media/DirectMediaScreenStage.vue'
import { resolveDirectMediaPeer, useDirectMedia } from '@/stores/directMedia'
import SelfChatEmptyGuide from './SelfChatEmptyGuide.vue'
import WaoTimeStatusPill from '@/components/waoTime/WaoTimeStatusPill.vue'
import { roomReadTarget, useConversations, type RoomViewportSnapshot } from '@/stores/conversations'
import { useDataStore } from '@/stores/data'
import { createVisibilityPoller } from '@/composables/visibilityPolling'
import { useCurrentDay } from '@/composables/now'
import ContextActionMenu from '@/components/ui/ContextActionMenu.vue'
import ChatBranchDrawer from './ChatBranchDrawer.vue'
import ChatMessageStream, { type ChatTimelineItem } from './ChatMessageStream.vue'
import {
  createChatMessageTimeFormatter,
  formatChatLocalIso,
  localDayBoundsForIso,
} from '@/utils/chatMessageTime'
import { hasBranchUnread, markBranchSeen, recordBranchIncoming } from '@/utils/chatBranchUnread'
import { copyText, copyToClipboard } from '@/utils/clipboard'
import { useOverlayDismiss } from '@/composables/overlayDismiss'
import {
  formatMultiSelectMinutes,
  MAX_SPLIT_TODO_MESSAGES,
  runSplitTodoBatch,
} from '@/utils/chatMultiSelectExport'
import {
  copyChatMarkdownWithToast,
  copyChatMessageWithToast,
  copyChatPlainTextWithToast,
  extractChatMessageCopyPlan,
} from '@/utils/chatMessageClipboard'
import type { ContextAction } from '@/types/contextAction'
import { activeConfirm, confirmDialog, useConfirmAction } from '@/composables/confirmAction'
import ConfirmActionDialog from '@/components/ui/ConfirmActionDialog.vue'
import SettingsDialogShell from '@/components/ui/SettingsDialogShell.vue'
import { chatMentionAt, type ChatMention } from '@/utils/chatMentions'
import {
  buildSlashCodeBlockEdit,
  chatSlashTriggerAt,
  filterChatSlashCommands,
  parseDirectSlashInvocation,
  removeSlashRangeFromText,
  type ChatSlashCommandItem,
  type ChatSlashContext,
  type ChatSlashTrigger,
  type DirectSlashInvocation,
} from '@/utils/chatSlashCommands'
import ChatSlashMenu from './ChatSlashMenu.vue'
import {
  applyOrderedListEditToTextarea,
  computeOrderedListBackspaceForText,
  computeOrderedListEnterForText,
} from '@/utils/orderedListContinue'
import ChatRichEditor from './ChatRichEditor.vue'
import ChatDraftMediaStrip, { type DraftMediaItem } from './ChatDraftMediaStrip.vue'
import ReactionPalette from './ReactionPalette.vue'
import GroupConversationTabs from './GroupConversationTabs.vue'
import GroupMembers from './GroupMembers.vue'
import GroupProfile from './GroupProfile.vue'
import GroupAvatar from './GroupAvatar.vue'
import ChatAvatarImage from './ChatAvatarImage.vue'
import GroupBots from './GroupBots.vue'
import { useSaveBeforeRefresh } from '@/composables/saveBeforeRefresh'
import { accessAttachmentDraft, type StoredAttachmentDraft } from '@/utils/chatAttachmentDrafts'
import { safeChatHtml, stripMarkdownForPreview } from '@/utils/chatFormatting'
import { plainPreview } from '@/utils/plainPreview'
import { useMessageLinks } from '@/composables/messageLinks'
import ChatEmojiPicker from './ChatEmojiPicker.vue'
import {
  applySelectToHere,
  applyShiftClickSelect,
  computeDragSweepSelection,
  MAX_MULTI_SELECT_MESSAGES,
  rangeSelectHint,
  type MultiSelectItem,
} from '@/utils/chatMultiSelect'
import { useQuickReactions } from '@/utils/chatQuickReactions'
import {
  clampHoverToolbarLeft,
  computeHoverToolbarLeft,
  HOVER_TOOLBAR_EDGE_PADDING,
} from '@/utils/chatHoverToolbar'
import { isChatEmoji, prepareChatEmoji, type ChatEmoji } from '@/utils/chatEmoji'
import ChatImageViewer, { type ChatPhoto } from './ChatImageViewer.vue'
import ChatShareDialog from './ChatShareDialog.vue'
import { sourceForChatLink, type ChatSnapshot, type ShareSource } from '@/utils/chatSnapshot'
import { chatFileKind } from '@/utils/chatFilePreview'
import { chatImageType, takeChatFiles } from '@/utils/chatImage'
import {
  buildBubbleSegments,
  buildMessageSegments,
  buildPlainBodyWithImagePlaceholders,
  draftAttachmentKeys,
  hasOnlyInlineImages,
  orderedDraftImageIds,
  prepareForwardPayload,
  savedImageIndices,
  serializeRichAttachments,
  type MessageSegment,
  type NormalizedAttachment,
} from '@/utils/chatMessageSegments'
import WaoButton from '@/components/ui/WaoButton.vue'
import WaoActionIcon from '@/components/ui/WaoActionIcon.vue'
import { conversationNoteDrafts, selectionKey } from '@/utils/conversationNoteDrafts'
import { buildChatNotePayload, buildChatTodoPayload } from '@/utils/chatNotePayload'
import { materializeChatAttachments } from '@/utils/chatImageMaterialize'
import { toast } from '@/composables/toast'
import OrcaHandoffDialog from './OrcaHandoffDialog.vue'
import {
  extractChatOrcaPayload,
  loadOrcaLocalRecords,
  MAX_ORCA_SELECT_MESSAGES,
  resolveOrcaJumpTarget,
  sanitizeOrcaDisplayLabel,
  sanitizeOrcaTargetId,
  saveOrcaLocalRecord,
  type ChatOrcaHandoffPayload,
  type OrcaConversionStatus,
  type OrcaLocalRecord,
} from '@/utils/chatOrcaHandoff'
import type { CreateOrcaDispatchResponse } from '@/api/orcaRelay'
import type { OrcaSendResult } from '@/utils/desktopHost'
const ChatFilePreview = defineAsyncComponent(() => import('./ChatFilePreview.vue'))
const { confirmation, confirmAction, dismissConfirmation } = useConfirmAction()
const props = defineProps<{
  room: im.Room
  people: im.Participant[]
  title: string
  contacts: Member[]
  visible: boolean
  focusMessage?: number
  focusBranchRoot?: number
  focusBranchMessage?: number
  sidebarCollapsed?: boolean
  otherUnreadCount?: number
  otherMutedUnread?: boolean
}>()
const emit = defineEmits(['back', 'group', 'contacts', 'expand-sidebar', 'located-message', 'located-branch', 'branch-change'])
const otherUnreadBadge = computed(() => {
  const count = props.otherUnreadCount ?? 0
  if (count > 0) return count > 99 ? '99+' : String(count)
  return ''
})
const showOtherUnreadIndicator = computed(
  () => (props.otherUnreadCount ?? 0) > 0 || !!props.otherMutedUnread,
)
const expandSidebarLabel = computed(() => {
  const count = props.otherUnreadCount ?? 0
  if (count > 0) return `展开会话列表（${count} 条未读消息）`
  if (props.otherMutedUnread) return '展开会话列表（免打扰会话有未读消息）'
  return '展开会话列表'
})
const store = useConversations(),
  session = useSessionStore(),
  data = useDataStore(),
  router = useRouter()
const account = session.account?.accountId,
  me = session.userId,
  id = props.room.id
const canAccessArchive = computed(() => ['wg', 'wd'].includes(me))
const archivePair = computed(() => props.room.direct && props.people.length === 2 &&
  canAccessArchive.value && ['wg', 'wd'].every(id => props.people.some(p => p.memberId === id)))
const isGroupRoom = computed(() => !props.room.direct)
const isSelfChat = computed(() =>
  Boolean(props.room.isSelfChat || (props.room.direct && !props.people.some((p) => p.memberId !== me))),
)
const isDirectPair = computed(() => Boolean(props.room.direct && !isSelfChat.value))
const isDirectChat = computed(() => isDirectPair.value || isSelfChat.value)
const showDirectArchiveEntry = computed(() => archivePair.value || (isSelfChat.value && canAccessArchive.value))
const supportsOrcaTwins = computed(() => true)
const groupBotsRef = ref<InstanceType<typeof GroupBots> | null>(null)
const directGroupBotsRef = ref<InstanceType<typeof GroupBots> | null>(null)
const archiveSettingsRef = ref<InstanceType<typeof ConversationDailyArchiveSettings> | null>(null)
const infoMenuTrigger = ref<HTMLButtonElement | null>(null)
const directMenuOpen = ref(false)
const directTwinModalOpen = ref(false)
const archiveModalOpen = ref(false)
const directTwinScrollEl = ref<HTMLElement | null>(null)
const directTwinScrollBottom = ref(false)
const groupDrawerScrollEl = ref<HTMLElement | null>(null)
const groupDrawerScrollBottom = ref(false)
function syncScrollFade(el: HTMLElement | null, target: { value: boolean }) {
  if (!el) {
    target.value = false
    return
  }
  target.value = el.scrollHeight - el.scrollTop - el.clientHeight > 4
}
function syncDrawerScrollFades() {
  syncScrollFade(directTwinScrollEl.value, directTwinScrollBottom)
  syncScrollFade(groupDrawerScrollEl.value, groupDrawerScrollBottom)
}
const isOwner = computed(() => me === props.room.ownerId)
const canManage = computed(() => isOwner.value || props.people.some(p => p.memberId === me && p.groupAdmin))
const outbox = useConversationOutbox()
const outgoing = computed(() =>
  outbox.entries.filter((e) => e.roomId === id && e.joinedSeq === props.room.joinedSeq),
)
const cached = store.recentPage(props.room)
const savedInitialViewport = !props.focusMessage ? store.getRoomViewport(props.room) : undefined
const initialAnchorViewport = savedInitialViewport?.mode === 'anchor' ? savedInitialViewport : undefined
const initialViewportSnapshot = initialAnchorViewport?.snapshot
const initialPageData = initialViewportSnapshot
  ? store.applyRecalls(props.room, initialViewportSnapshot.page)
  : cached?.page
if (initialPageData) void store.warmRoomImages(id, initialPageData)
function quoteThumbSrc(seq: number, idx = 0) {
  return store.resolveChatImage(im.fileUrl(id, seq, idx))
}
const rows = shallowRef<im.Message[]>([...(initialPageData?.messages ?? [])]),
  reactions = shallowRef<im.Reaction[]>([...(initialPageData?.reactions ?? [])]),
  pageAttachments = shallowRef<im.MessageAttachment[]>([...(initialPageData?.attachments ?? [])]),
  pageConversions = shallowRef<im.MessageConversion[]>([...(initialPageData?.conversions ?? [])]),
  pageAiAsks = shallowRef<im.AiAsk[]>([...(initialPageData?.aiAsks ?? [])]),
  askingSeqs = ref<Record<number, boolean>>({}),
  aiActionBusy = ref(false),
  twinActionBusy = ref(false),
  roomBots = ref<im.GroupBot[]>([]),
  ready = ref(!!initialPageData),
  issue = ref(''),
  failure = ref('')
const aiAskByAnswerSeq = computed(() => {
  const map = new Map<number, im.AiAsk>()
  for (const item of pageAiAsks.value) map.set(item.answerSeq, item)
  return map
})
const hasActiveAiAsk = computed(() =>
  pageAiAsks.value.some((item) => item.status === 'queued' || item.status === 'running'),
)
const hasActiveOrcaTwin = computed(() =>
  rows.value.some(
    (m) =>
      !m.recalled &&
      m.meta?.kind === 'orca_twin' &&
      (m.meta.state === 'queued' || m.meta.state === 'offline_queued' || m.meta.state === 'running'),
  ),
)
const groupTwins = computed(() =>
  roomBots.value.filter((bot) => bot.botKind === 'orca_twin'),
)
let roomBotsRequest = 0
async function refreshRoomBots() {
  if (!supportsOrcaTwins.value || !active()) return
  const req = ++roomBotsRequest
  try {
    const list = await im.groupBots(id)
    if (active() && req === roomBotsRequest) roomBots.value = list ?? []
  } catch {
    /* 群机器人拉取失败不阻塞主聊天流 */
  }
}
function isAiAnswerMessage(m: im.Message): boolean {
  return m.senderId === 'bot:wao-ai'
}
function isOrcaTwinMessage(m: im.Message): boolean {
  return m.meta?.kind === 'orca_twin'
}
function isOrcaTwinNotice(m: im.Message): boolean {
  return m.meta?.kind === 'orca_twin_notice'
}
function isWeReadQuoteMessage(m: im.Message): boolean {
  return m.meta?.kind === 'weread_quote'
}
function isDirectCallMessage(m: im.Message): boolean {
  return m.meta?.kind === 'direct_call'
}
function canOperateTwin(meta?: im.MessageMeta | null): boolean {
  if (!meta) return false
  return Boolean((meta.ownerMemberId && meta.ownerMemberId === me) || (meta.requesterId && meta.requesterId === me))
}
async function cancelOrcaTwinAction(dispatchId: string) {
  if (!active() || twinActionBusy.value || !dispatchId) return
  twinActionBusy.value = true
  try {
    await im.cancelGroupOrcaTwinDispatch(id, dispatchId)
    if (!active()) return
    clearCurrentRoomEtags()
    await poll.trigger(true)
    toast('已取消本次分身请求')
  } catch (e) {
    if (active()) toast(reporting(e), 'ri-error-warning-line', { tone: 'error' })
  } finally {
    twinActionBusy.value = false
  }
}
async function retryOrcaTwinAction(dispatchId: string) {
  if (!active() || twinActionBusy.value || !dispatchId) return
  twinActionBusy.value = true
  try {
    await im.retryGroupOrcaTwinDispatch(id, dispatchId)
    if (!active()) return
    clearCurrentRoomEtags()
    await poll.trigger(true)
    toast('已重新排队等待分身响应')
  } catch (e) {
    if (active()) toast(reporting(e), 'ri-error-warning-line', { tone: 'error' })
  } finally {
    twinActionBusy.value = false
  }
}
function canAskAi(m: im.Message, pending?: Outgoing): boolean {
  const seq = pending?.seq || m.seq
  if (!(seq > 0) || m.recalled || askingSeqs.value[seq]) return false
  const ask = aiAskByAnswerSeq.value.get(seq)
  if (ask && (ask.status === 'queued' || ask.status === 'running')) return false
  return Boolean(m.body?.trim() || m.richBody?.trim() || imageAttachmentsFor(m).length > 0)
}
function newAiRequestId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return ('ai_' + crypto.randomUUID().replace(/-/g, '')).slice(0, 36)
  }
  return ('ai_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 12)).slice(0, 36)
}
function upsertLocalAiAsk(item: im.AiAsk) {
  pageAiAsks.value = [
    ...pageAiAsks.value.filter((existing) => existing.answerSeq !== item.answerSeq),
    item,
  ]
}
function clearCurrentRoomEtags() {
  renderedPageEtag = ''
  const etagScope = session.account?.accountId && session.userId && !session.recoveryRequired
    ? JSON.stringify([session.account.accountId, session.userId])
    : ''
  if (etagScope) im.clearRoomMessageEtags(etagScope, id)
}
async function askMessageAi(m: im.Message, pending?: Outgoing, forceIncludeRecent = false) {
  const seq = pending?.seq || m.seq
  if (!active() || !canAskAi(m, pending)) return
  askingSeqs.value = { ...askingSeqs.value, [seq]: true }
  const useRecent = forceIncludeRecent || includeRecentContext.value
  try {
    const res = await im.askAi(id, seq, {
      clientRequestId: newAiRequestId(),
      webSearch: true,
      forceNew: false,
      ...(useRecent ? { includeRecentContext: true } : {}),
    })
    if (!active()) return
    includeRecentContext.value = false
    clearCurrentRoomEtags()
    await poll.trigger(true)
    await nextTick()
    if (res.answerSeq) jump(res.answerSeq)
    if (res.alreadyExists) {
      toast(res.status === 'succeeded' ? '已定位到已有分身回答' : '数字分身正在回答这条消息', 'ri-sparkling-2-line')
    } else {
      toast('已转交数字分身处理', 'ri-sparkling-2-line')
    }
  } catch (e) {
    if (active()) {
      toast(reporting(e), 'ri-error-warning-line', { tone: 'error', duration: 4500 })
    }
  } finally {
    const next = { ...askingSeqs.value }
    delete next[seq]
    askingSeqs.value = next
  }
}
async function retryAiAskAction(ask: im.AiAsk) {
  if (!active() || aiActionBusy.value) return
  aiActionBusy.value = true
  try {
    const res = await im.retryAiAsk(id, ask.id)
    if (!active()) return
    clearCurrentRoomEtags()
    await poll.trigger(true)
    await nextTick()
    if (res.answerSeq) jump(res.answerSeq)
    toast('已转交数字分身重新回答', 'ri-sparkling-2-line')
  } catch (e) {
    if (active()) {
      toast(reporting(e), 'ri-error-warning-line', { tone: 'error', duration: 4500 })
    }
  } finally {
    aiActionBusy.value = false
  }
}
async function cancelAiAskAction(ask: im.AiAsk) {
  if (!active() || aiActionBusy.value) return
  aiActionBusy.value = true
  try {
    const updated = await im.cancelAiAsk(id, ask.id)
    if (!active()) return
    upsertLocalAiAsk(updated)
    clearCurrentRoomEtags()
    await poll.trigger(true)
    toast('已取消此次提问', 'ri-stop-circle-line')
  } catch (e) {
    if (active()) {
      toast('取消失败：' + reporting(e), 'ri-error-warning-line', { tone: 'error', duration: 4000 })
    }
  } finally {
    aiActionBusy.value = false
  }
}
const messageAttachmentMap = computed(() => {
  const map = new Map<number, NormalizedAttachment[]>()
  for (const m of rows.value) {
    if (m.recalled) continue
    const list: NormalizedAttachment[] = []
    if (m.fileName) {
      list.push({
        idx: 0,
        fileName: m.fileName,
        mediaType: m.mediaType || '',
        source: im.fileUrl(id, m.seq, 0),
      })
    }
    for (const extra of pageAttachments.value) {
      if (extra.seq === m.seq) {
        list.push({
          idx: extra.idx,
          fileName: extra.fileName,
          mediaType: extra.mediaType,
          source: im.fileUrl(id, m.seq, extra.idx),
        })
      }
    }
    map.set(m.seq, list)
  }
  return map
})
const messageSegmentCache = new Map<number, { sig: string; segs: MessageSegment[] }>()
const messageBubbleSegmentCache = new Map<number, { sig: string; segs: MessageSegment[] }>()
function messageSegmentSignature(m: im.Message, list: NormalizedAttachment[]): string {
  let attSig = ''
  for (let i = 0; i < list.length; i++) {
    const a = list[i]!
    attSig += `${a.idx}:${a.fileName}:${a.mediaType}|`
  }
  return `${m.revision ?? 0}\0${m.senderId}\0${m.body ?? ''}\0${m.richBody ?? ''}\0${attSig}`
}
const messageSegments = computed(() => {
  const map = new Map<number, MessageSegment[]>()
  const activeSeqs = new Set<number>()
  for (const m of rows.value) {
    if (m.recalled) continue
    activeSeqs.add(m.seq)
    const list = messageAttachmentMap.value.get(m.seq) ?? []
    const sig = messageSegmentSignature(m, list)
    const cached = messageSegmentCache.get(m.seq)
    if (cached && cached.sig === sig) {
      map.set(m.seq, cached.segs)
    } else {
      const segs = buildMessageSegments({ body: m.body, richBody: m.richBody, attachments: list, bot: m.senderId.startsWith('bot:') })
      messageSegmentCache.set(m.seq, { sig, segs })
      map.set(m.seq, segs)
    }
  }
  for (const seq of messageSegmentCache.keys()) {
    if (!activeSeqs.has(seq)) messageSegmentCache.delete(seq)
  }
  return map
})
const messageBubbleSegments = computed(() => {
  const map = new Map<number, MessageSegment[]>()
  const activeSeqs = new Set<number>()
  for (const m of rows.value) {
    if (m.recalled) continue
    activeSeqs.add(m.seq)
    const list = messageAttachmentMap.value.get(m.seq) ?? []
    const sig = messageSegmentSignature(m, list)
    const cached = messageBubbleSegmentCache.get(m.seq)
    if (cached && cached.sig === sig) {
      map.set(m.seq, cached.segs)
    } else {
      const segs = buildBubbleSegments({ body: m.body, richBody: m.richBody, attachments: list, bot: m.senderId.startsWith('bot:') })
      messageBubbleSegmentCache.set(m.seq, { sig, segs })
      map.set(m.seq, segs)
    }
  }
  for (const seq of messageBubbleSegmentCache.keys()) {
    if (!activeSeqs.has(seq)) messageBubbleSegmentCache.delete(seq)
  }
  return map
})
const outgoingAttachmentMap = computed(() => {
  const map = new Map<string, NormalizedAttachment[]>()
  for (const e of outgoing.value) {
    const list: NormalizedAttachment[] = []
    if (e.files?.length) {
      e.files.forEach((file, idx) => {
        list.push({ idx, fileName: file.name, mediaType: file.type, source: file })
      })
    } else if (e.seq && e.attachments?.length) {
      e.attachments.forEach((att, idx) => {
        list.push({
          idx,
          fileName: att.fileName,
          mediaType: att.mediaType,
          source: im.fileUrl(id, e.seq!, idx),
        })
      })
    } else if (e.seq && e.fileName) {
      list.push({
        idx: 0,
        fileName: e.fileName,
        mediaType: e.mediaType || '',
        source: im.fileUrl(id, e.seq, 0),
      })
    } else if (e.fileName) {
      list.push({ idx: 0, fileName: e.fileName, mediaType: e.mediaType || '', source: '' })
    }
    map.set(e.draft.nonce, list)
  }
  return map
})
const outgoingSegments = computed(() => {
  const map = new Map<string, MessageSegment[]>()
  for (const e of outgoing.value) {
    const list = outgoingAttachmentMap.value.get(e.draft.nonce) ?? []
    map.set(
      e.draft.nonce,
      buildMessageSegments({
        body: e.draft.body,
        richBody: e.draft.richBody,
        attachments: list,
      }),
    )
  }
  return map
})
const outgoingBubbleSegments = computed(() => {
  const map = new Map<string, MessageSegment[]>()
  for (const e of outgoing.value) {
    const list = outgoingAttachmentMap.value.get(e.draft.nonce) ?? []
    map.set(
      e.draft.nonce,
      buildBubbleSegments({
        body: e.draft.body,
        richBody: e.draft.richBody,
        attachments: list,
      }),
    )
  }
  return map
})
const messageLinks = useMessageLinks()
function openCommentSource(preview: im.TaskCommentPreview) {
  const path = router.resolve({
    path: '/todo', query: { task: preview.taskId, sub: preview.subId || undefined, comment: preview.commentId },
  }).fullPath
  messageLinks.openSidebar({ kind: 'workspace', path, title: preview.title, icon: 'ri-checkbox-circle-line' })
}
function previewWebsite(href: string, title: string) {
  const target = messageLinks.targetFor(href, title)
  if (target) messageLinks.openSidebar(target)
}
function openMessageLink(event: MouseEvent) {
  if (event.defaultPrevented || event.button > 1 || !(event.target instanceof Element)) return
  if (event.target.closest('.im-link-options') && showMessageLinkMenu(event)) return
  const anchor = messageAnchor(event.target)
  if (anchor) messageLinks.activate(event, anchor.href, anchor.dataset.linkLabel ?? anchor.textContent ?? '')
}
function messageAnchor(element: Element) {
  return element.closest<HTMLAnchorElement>('.im-body a[href], .im-formatted a[href], a.im-card-link[href]')
}
function showMessageLinkMenu(event: MouseEvent | KeyboardEvent) {
  if (!(event.target instanceof Element)) return false
  const trigger = event.target.closest<HTMLButtonElement>('.im-link-options')
  const anchor = trigger ? trigger.previousElementSibling : messageAnchor(event.target)
  if (!(anchor instanceof HTMLAnchorElement)) return false
  const href = anchor.href
  const target = messageLinks.targetFor(href, anchor.dataset.linkLabel ?? anchor.textContent ?? '')
  const items: ContextAction[] = [
    { id: 'link-browser', label: '在浏览器中打开', icon: 'ri-external-link-line', run: () => messageLinks.openBrowser(href) },
    ...(target ? [{ id: 'link-sidebar', label: '在侧边栏打开', icon: 'ri-layout-left-line', run: () => messageLinks.openSidebar(target) }] : []),
    { id: 'link-copy', label: '复制链接', icon: 'ri-file-copy-line', run: () => copyText(anchor.getAttribute('href') || href) },
  ]
  if (!messageMenu.value) return false
  event.stopPropagation()
  event.preventDefault()
  trackMessageMenuOpen('link')
  void messageMenu.value.openAt(
    event,
    '链接',
    items.map((item) => ({ ...item, run: () => { clearContextMenuState(); return item.run() } })),
    trigger ?? (event.type === 'contextmenu' && event instanceof MouseEvent && event.button === 2 ? undefined : anchor),
  )
  return true
}
const stream = ref<HTMLElement>(),
  editor = ref<HTMLTextAreaElement>(),
  picker = ref<HTMLInputElement>(),
  titleInput = ref<HTMLInputElement>()
const groupTabActive = ref(false)
const groupTabs = ref<InstanceType<typeof GroupConversationTabs>>()
const drawer = ref(''),
  activeBranchRootSeq = ref<number | null>(null),
  activeBranchFocusSeq = ref<number | null>(null),
  includeRecentContext = ref(false),
  editing = ref<im.Message>(),
  editText = ref(''),
  editHtml = ref<string>(),
  editInitialHtml = ref<string>(),
  reply = ref<number>()
const editSaving = ref(false)
const editError = ref('')
const editImages = ref(new Map<string, File>())
const editImageOrder = ref<string[]>([])
function messageAttachmentsFor(m: im.Message) {
  const list: { idx: number; fileName: string; mediaType: string }[] = []
  if (m.fileName) list.push({ idx: 0, fileName: m.fileName, mediaType: m.mediaType || '' })
  for (const extra of pageAttachments.value) {
    if (extra.seq === m.seq && !list.some(item => item.idx === extra.idx)) {
      list.push({ idx: extra.idx, fileName: extra.fileName, mediaType: extra.mediaType || '' })
    }
  }
  return list.sort((a, b) => a.idx - b.idx)
}
function imageAttachmentsFor(m: im.Message) {
  return messageAttachmentsFor(m).filter(
    item => item.mediaType.startsWith('image/') || !!chatImageType(item.fileName, item.mediaType),
  )
}
function escapeHtmlText(value: string) {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}
function escapeHtmlAttr(value: string) {
  return escapeHtmlText(value).replace(/"/g, '&quot;')
}
function plainTextToHtml(text: string) {
  return text.split('\n').map(line => `<p>${escapeHtmlText(line)}</p>`).join('')
}
function buildEditableRichHtml(m: im.Message): string | undefined {
  const baseHtml = m.richBody || undefined
  const inline = new Set(savedImageIndices(baseHtml))
  const unreferencedImages = imageAttachmentsFor(m).filter(item => !inline.has(item.idx))
  if (!unreferencedImages.length) return baseHtml
  const imageTags = unreferencedImages
    .map(item => `<p><span data-chat-attachment="${item.idx}" aria-label="${escapeHtmlAttr(item.fileName)}"></span></p>`)
    .join('')
  const content = baseHtml ?? (m.body ? plainTextToHtml(m.body) : '')
  return imageTags + content
}
const editKeys = computed(() => draftAttachmentKeys(editHtml.value || ''))
const existingFiles = computed(() => editing.value ? messageAttachmentsFor(editing.value).length : 0)
const originalImages = computed(() => savedImageIndices(editInitialHtml.value))
const keptImages = computed(() => savedImageIndices(editHtml.value))
const removedOriginals = computed(() => originalImages.value.filter(idx => !keptImages.value.includes(idx)))
const remainingNonInlineFiles = computed(() => Math.max(0, existingFiles.value - originalImages.value.length))
const activeEditFiles = computed(() => remainingNonInlineFiles.value + new Set(keptImages.value).size + editKeys.value.size)
const editHasContent = computed(() =>
  !!editText.value.trim() || keptImages.value.length > 0 || editKeys.value.size > 0 || remainingNonInlineFiles.value > 0)
const editChanged = computed(() => !!editing.value && (
  editText.value !== editing.value.body || editHtml.value !== editInitialHtml.value
))
const editBlocker = computed(() => {
  if (!editing.value) return ''
  const latest = rows.value.find(message => message.seq === editing.value?.seq)
  if (latest && (latest.recalled || latest.revision !== editing.value.revision))
    return '这条消息已更新，请复制当前修改，取消后重新打开编辑。'
  if (new Set(keptImages.value).size !== keptImages.value.length ||
      keptImages.value.some(idx => !originalImages.value.includes(idx)))
    return '图片引用重复或无效，请移除后重新添加。'
  if ([...editKeys.value].some(key => !editImages.value.has(key))) return '新增图片无法读取，请移除后重新添加。'
  if (editText.value.length > 12000 || (editHtml.value?.length ?? 0) > 96000)
    return '消息过长，请缩短后再保存。'
  if (editChanged.value && !editHasContent.value)
    return '消息不能为空，请输入文字或保留、添加图片；如需删除整条消息，请使用撤回。'
  return ''
})
const canSaveEdit = computed(() => editChanged.value && !editBlocker.value && editHasContent.value)
const editingTitle = ref(false),
  titleDraft = ref(''),
  savingTitle = ref(false)
const highlight = ref(0)
const avatarFor = (member: string) => {
  const version = props.people.find(p => p.memberId === member)?.avatarVersion
  return version ? store.resolveAvatar(im.avatarUrl(member,version)) : undefined
}
const peer = computed(() =>
  props.room.direct ? props.people.find((p) => p.memberId !== me) : undefined,
)
const peerReading = ref<WeReadPeerReading | null>(null)
let peerReadingReq = 0
watch(
  [() => isDirectPair.value, () => peer.value?.memberId, () => props.visible],
  async ([directPair, peerId, visible]) => {
    if (!directPair || !peerId) {
      peerReading.value = null
      return
    }
    const cached = getCachedWeReadPeerReading(peerId)
    if (cached) {
      peerReading.value = cached.data
      if (cached.fresh) return
    }
    if (!visible && peerReading.value) return
    const req = ++peerReadingReq
    try {
      const res = await fetchWeReadPeerReading(peerId)
      setCachedWeReadPeerReading(peerId, res)
      if (req === peerReadingReq) peerReading.value = res
    } catch {
      if (req === peerReadingReq && !cached) peerReading.value = null
    }
  },
  { immediate: true },
)
const selfParticipant = computed(() => props.people.find(person => person.memberId === me))
// 双人伴随摄像头与共享屏幕仅用于双人私聊：群聊、自我对话与话题房一律不显示入口。
const directMedia = useDirectMedia()
const directMediaPeer = computed(() => resolveDirectMediaPeer(props.room, props.people, me, props.title))
const directMediaImmersive = computed(
  () =>
    !!directMediaPeer.value &&
    directMedia.stageFullscreen &&
    !!directMedia.screenOwner &&
    directMedia.isActiveRoom(props.room.id),
)
const directMediaHasInvite = computed(() => {
  if (!directMediaPeer.value) return false
  const inv = directMedia.peerInvite(props.room.id)
  return inv.audio || inv.camera || inv.screen
})
const ownVersion = computed(() => {
  const host = window.waoDesktop
  const installed = host?.installedVersion || window.waoChatVersion || host?.update?.current
  if (installed) return { label: '我 v' + installed, title: '本机正在运行的 Mac 版本' }
  const recorded = selfParticipant.value?.clientVersion
  if (recorded) return { label: '我 v' + recorded, title: '我的桌面端最近上报的版本' }
  const build = __WAO_BUILD_RELEASE__.id.match(/^git-release-([a-f0-9]{7,})$/i)?.[1]
  if (build && !host) return { label: '我 · 网页 ' + build.slice(0, 8), title: '当前网页构建版本' }
})
const peerVersionTooltip = computed(() => {
  const version = peer.value?.clientVersion
  if (!version) return ''
  const platform =
    peer.value?.clientPlatform === 'mac'
      ? 'Mac'
      : peer.value?.clientPlatform === 'windows'
        ? 'Windows'
        : '桌面端'
  const latest = store.state.latestClientVersion
  if (peer.value?.clientOutdated) {
    return `${platform} v${version}${latest ? `（最新版本 v${latest}）` : ''}，可填入升级提醒`
  }
  return `${platform} v${version}（已是最新版本）`
})
const headingAvatar = computed(() =>
  props.room.direct && avatarFor(isSelfChat.value ? me : (peer.value?.memberId || '')),
)
const busy = ref(false),
  attachments = ref<StoredAttachmentDraft[]>([]),
  attachmentImageVersion = ref(0),
  emoji = ref(false)
const draftFilePool = new Map<string, File>()
const draftOrderHint = new Map<string, number>()
const draftHoveredImageId = ref<string | null>(null)
const draftFilePreview = ref<File>()
const localPreview = ref<{ images: ChatPhoto[]; initial: ChatPhoto['source'] } | null>(null)
const inlineAttachments = computed(() => attachments.value.filter((entry) => entry.inline))
const nonInlineAttachments = computed(() => attachments.value.filter((entry) => !entry.inline))
const draftMediaItems = computed<DraftMediaItem[]>(() =>
  inlineAttachments.value.map((entry, idx) => ({
    id: entry.key,
    file: entry.file,
    name: entry.file.name,
    number: idx + 1,
  })),
)
const draftImageNumberByKey = computed(
  () => new Map(inlineAttachments.value.map((entry, idx) => [entry.key, idx + 1])),
)
const resolveDraftImage = (key: string) =>
  attachments.value.find((entry) => entry.key === key)?.file ?? draftFilePool.get(key)
function getDraftImageNumber(refInfo: { key?: string; index?: number | null }) {
  return refInfo.key ? draftImageNumberByKey.value.get(refInfo.key) : undefined
}
function syncDraftOrderHints() {
  inlineAttachments.value.forEach((entry, idx) => {
    draftOrderHint.set(entry.key, idx)
  })
}
function canDuplicateDraftImage(originalKey: string, newKey: string): boolean {
  if (attachments.value.length >= 20) return false
  const file = resolveDraftImage(originalKey)
  if (!file) return false
  const totalBytes = attachments.value.reduce((sum, item) => sum + item.file.size, 0)
  if (totalBytes + file.size > 60 * 1024 * 1024) return false
  draftFilePool.set(newKey, file)
  attachments.value = [...attachments.value, { key: newKey, file, inline: true }]
  syncDraftOrderHints()
  attachmentImageVersion.value++
  return true
}
function removeInlineImage(key: string) {
  if (draftHoveredImageId.value === key) draftHoveredImageId.value = null
  if (formatted.value && rich.value) {
    rich.value.removeImage(key)
    return
  }
  attachments.value = attachments.value.filter((a) => a.key !== key)
  attachmentImageVersion.value++
}
function reorderInlineImages(fromKey: string, toKey: string, position: 'before' | 'after') {
  const inline = [...inlineAttachments.value]
  const fromIdx = inline.findIndex((entry) => entry.key === fromKey)
  if (fromIdx < 0) return
  const [moved] = inline.splice(fromIdx, 1)
  if (!moved) return
  const targetIdx = inline.findIndex((entry) => entry.key === toKey)
  if (targetIdx < 0) return
  inline.splice(position === 'after' ? targetIdx + 1 : targetIdx, 0, moved)
  attachments.value = [...inline, ...nonInlineAttachments.value]
  syncDraftOrderHints()
  attachmentImageVersion.value++
}
function previewDraftImage(idKey: string) {
  const list: ChatPhoto[] = inlineAttachments.value.map((entry, idx) => ({
    source: entry.file,
    fileName: entry.file.name,
    idx,
  }))
  const target = inlineAttachments.value.find((entry) => entry.key === idKey)
  if (!target || !list.length) return
  localPreview.value = { images: list, initial: target.file }
}
function editSavedImageName(idx: number) {
  if (!editing.value) return `图片 ${idx + 1}`
  return messageAttachmentsFor(editing.value).find((item) => item.idx === idx)?.fileName || `图片 ${idx + 1}`
}
function previewEditImage(idKey: string) {
  const m = editing.value
  if (!m) return
  const activeIds = orderedDraftImageIds(editHtml.value)
  const present = new Set(activeIds)
  const ordered = editImageOrder.value.filter((item) => present.has(item))
  const seen = new Set(ordered)
  for (const item of activeIds) {
    if (!seen.has(item)) {
      seen.add(item)
      ordered.push(item)
    }
  }
  const photosList: ChatPhoto[] = []
  let initial: ChatPhoto['source'] | undefined
  ordered.forEach((itemId, orderIdx) => {
    if (itemId.startsWith('saved:')) {
      const idx = Number(itemId.slice(6))
      const source = im.fileUrl(id, m.seq, idx)
      photosList.push({ source, fileName: editSavedImageName(idx), idx })
      if (itemId === idKey) initial = source
    } else {
      const file = editImages.value.get(itemId)
      if (!file) return
      photosList.push({ source: file, fileName: file.name, idx: orderIdx })
      if (itemId === idKey) initial = file
    }
  })
  if (initial && photosList.length) {
    localPreview.value = { images: photosList, initial }
  }
}
const emojiId = useId()
const emojiHistoryScope = JSON.stringify([account, me])
const { quickReactions, remember: rememberQuickReaction } = useQuickReactions(emojiHistoryScope)
const subject = ref('')
const expanded = ref(false), formatted = ref(false), showFormat = ref(false), richBody = ref('')
const rich = ref<InstanceType<typeof ChatRichEditor>>()
const reactionAnchor = ref<HTMLElement>(),
  reactionMessage = ref<im.Message>(),
  reactionPending = ref<Outgoing>()
const timelineKeyFor = (m: im.Message, pending?: Outgoing) =>
  pending?.draft.nonce ? 'send:' + pending.draft.nonce : m.nonce ? 'send:' + m.nonce : 'seq:' + m.seq
const isReactionOpen = (m: im.Message, pending?: Outgoing) =>
  pending?.draft.nonce
    ? reactionPending.value?.draft.nonce === pending.draft.nonce
    : !reactionPending.value && reactionMessage.value?.seq === m.seq
const isReactionOpenForKey = (key: string) =>
  Boolean(
    reactionMessage.value &&
      timelineKeyFor(reactionMessage.value, reactionPending.value) === key,
  )
let closeReactionTimer: ReturnType<typeof setTimeout>
function documentFocusReaction() { document.querySelector<HTMLButtonElement>('.im-reaction-palette button')?.focus() }
function keepReactions() { clearTimeout(closeReactionTimer) }
const EMPTY_REACTIONS: readonly string[] = Object.freeze([])
const reactionOpenKey = computed<string | null>(() =>
  reactionMessage.value ? timelineKeyFor(reactionMessage.value, reactionPending.value) : null,
)
function closeReactions() {
  keepReactions()
  reactionMessage.value = undefined
  reactionPending.value = undefined
  reactionAnchor.value = undefined
  if (
    hoveredRowKey.value !== toolbarAnchorRowKey.value &&
    focusedRowKey.value !== toolbarAnchorRowKey.value &&
    contextMenuSeq.value === null
  ) {
    toolbarAnchorRowKey.value = null
    clearRowHoverPosition(activeMessageRow)
    clearHoverGeometryCache()
    hoverToolbarLocked.value = false
  }
}
function leaveReactions() { keepReactions(); closeReactionTimer = setTimeout(closeReactions,240) }
function openReactions(event: Event, message: im.Message, pending?: Outgoing) {
  keepReactions()
  if (isReactionOpen(message, pending)) {
    closeReactions()
    return
  }
  const key = timelineKeyFor(message, pending)
  if (toolbarAnchorRowKey.value !== key) {
    toolbarAnchorRowKey.value = key
  }
  hoverToolbarLocked.value = true
  reactionMessage.value = message
  reactionPending.value = pending
  reactionAnchor.value = event.currentTarget as HTMLElement
}
function chooseReaction(value: string) {
  const message = reactionMessage.value
  const pending = reactionPending.value
  closeReactions()
  if (message) {
    if (!ownReactionsForItem(message, pending).includes(value)) {
      rememberQuickReaction(value)
    }
    void reactTo(message, value, pending)
  }
}
function quickReact(message: im.Message, emoji: string, pending?: Outgoing) {
  closeReactions()
  if (!ownReactionsForItem(message, pending).includes(emoji)) {
    rememberQuickReaction(emoji)
  }
  void reactTo(message, emoji, pending)
}
function ownReactionsForItem(m: im.Message, pending?: Outgoing): readonly string[] {
  if (pending && !pending.seq) {
    const pendingMine = (pending.pendingReactions ?? [])
      .filter((r) => r.memberId === me)
      .map((r) => r.emoji)
    return pendingMine.length ? pendingMine : EMPTY_REACTIONS
  }
  const seq = pending?.seq || m.seq
  if (!(seq > 0)) return EMPTY_REACTIONS
  return ownReactionsBySeq.value.get(seq) ?? EMPTY_REACTIONS
}
const toolsMenu = ref<InstanceType<typeof ContextActionMenu>>()
const shortcutKey = 'wao.im.sendShortcut.' + me
const shiftSend = ref(localStorage.getItem(shortcutKey) === 'shift')
function toggleFormat() {
  showFormat.value = !showFormat.value
  formatted.value = true
  void nextTick(() => rich.value?.focus())
}
function expand() {
  const selection = !formatted.value && editor.value
    ? [editor.value.selectionStart, editor.value.selectionEnd] as const
    : undefined
  expanded.value = !expanded.value
  if (expanded.value) { formatted.value = true; showFormat.value = true }
  void nextTick(() => {
    if (selection) rich.value?.selectPlainRange(...selection)
    rich.value?.focus()
  })
}
function insertText(text: string) {
  if (formatted.value) rich.value?.insert(text)
  else {
    const el = editor.value
    const start = el?.selectionStart ?? draft.value.length, end = el?.selectionEnd ?? start
    draft.value = draft.value.slice(0,start) + text + draft.value.slice(end)
    void nextTick(() => { el?.focus(); el?.setSelectionRange(start + text.length,start + text.length) })
  }
}
function pick(accept: string) {
  if (picker.value) { picker.value.accept = accept; picker.value.click() }
}
function toolActions(event: MouseEvent, label: string, items: ContextAction[]) {
  void toolsMenu.value?.openAt(event,label,items,event.currentTarget as HTMLElement)
}
const mention = ref<ChatMention>()
const mentionIndex = ref(0)
const mentionMenuId = useId()
interface MentionOption {
  key: string
  name: string
  isTwin: boolean
  online?: boolean
  onlineState?: string | null
  paused?: boolean
  ownerName?: string | null
  avatarColor?: string
}

const recipients = computed(() => props.people.filter(person => person.memberId !== me))
const mentionCandidates = computed<MentionOption[]>(() => {
  const query = mention.value?.query
  if (query === undefined) return []
  const q = query.trim().toLowerCase()
  const twinItems: MentionOption[] = supportsOrcaTwins.value
    ? groupTwins.value
        .filter((bot) => bot.name.toLowerCase().includes(q))
        .map((bot) => ({
          key: 'twin:' + bot.id,
          name: bot.name,
          isTwin: true,
          online: Boolean(bot.online),
          onlineState: bot.onlineState,
          paused: Boolean(bot.paused),
          ownerName: bot.ownerName || bot.ownerMemberId || null,
          avatarColor: bot.avatarColor,
        }))
    : []
  const memberItems: MentionOption[] = recipients.value
    .filter((person) => person.name.toLowerCase().includes(q))
    .map((person) => ({
      key: 'member:' + person.memberId,
      name: person.name,
      isTwin: false,
    }))
  return [...twinItems, ...memberItems]
})
const mentionOption = computed(
  () => mentionCandidates.value[mentionIndex.value] && mentionMenuId + '-' + mentionIndex.value,
)
const hasMentionTwins = computed(() => mentionCandidates.value.some((item) => item.isTwin))
const showDirectTwinQuickGuide = computed(() => isDirectPair.value && groupTwins.value.length === 0)

const slash = ref<ChatSlashTrigger>()
const slashIndex = ref(0)
const slashMenuId = useId()
const slashCaptureMode = ref<'todo' | 'note' | null>(null)
const slashCaptureValue = ref('')
const slashCaptureBusy = ref(false)
const slashCaptureError = ref('')
const slashCaptureRange = ref<ChatSlashTrigger>()

const slashContext = computed<ChatSlashContext>(() => {
  const allTwins = supportsOrcaTwins.value ? groupTwins.value : []
  const activeTwins = allTwins.filter((bot) => !bot.paused)
  const preferred = activeTwins.find((bot) => bot.online) ?? activeTwins[0] ?? allTwins[0]
  return {
    hasTwin: allTwins.length > 0,
    twinCount: allTwins.length,
    primaryTwinName: preferred?.name,
    isGroupRoom: isGroupRoom.value,
  }
})
const slashCandidates = computed<ChatSlashCommandItem[]>(() => {
  if (!slash.value) return []
  const items = filterChatSlashCommands(slash.value.query, slashContext.value)
  if (!isDirectChat.value || slashContext.value.hasTwin) return items
  return items.map((item) =>
    item.id === 'twin'
      ? {
          ...item,
          description: '当前会话暂无数字分身，可在右上角更多菜单中配置数字分身',
          badge: '去配置',
          unavailable: false,
        }
      : item,
  )
})
const slashOption = computed(
  () => slashCandidates.value[slashIndex.value] && slashMenuId + '-' + slashIndex.value,
)

watch([mention, mentionOption, slash, slashOption, rich], () => {
  if (mention.value) {
    rich.value?.mentionAccessibility(mentionMenuId, mentionOption.value)
  } else if (slash.value) {
    rich.value?.mentionAccessibility(slashMenuId, slashOption.value)
  } else {
    rich.value?.mentionAccessibility(undefined, undefined)
  }
}, { flush: 'post' })

function closeSlashCapture(returnFocus = false) {
  slashCaptureMode.value = null
  slashCaptureValue.value = ''
  slashCaptureError.value = ''
  slashCaptureRange.value = undefined
  if (returnFocus) void focusComposer()
}

function dismissSlash(returnFocus = false) {
  slash.value = undefined
  if (returnFocus) void focusComposer()
}

function replaceComposerSlashRange(range: ChatSlashTrigger | undefined, replacement: string) {
  if (!range) return
  if (formatted.value) {
    rich.value?.replaceSlashRange(range, replacement)
    return
  }
  const el = editor.value
  const current = draft.value
  if (replacement) {
    draft.value = current.slice(0, range.from) + replacement + current.slice(range.to)
    const nextCaret = range.from + replacement.length
    void nextTick(() => {
      el?.focus()
      el?.setSelectionRange(nextCaret, nextCaret)
      syncEditorSize()
    })
  } else {
    const edited = removeSlashRangeFromText(current, range)
    draft.value = edited.nextValue
    void nextTick(() => {
      el?.focus()
      el?.setSelectionRange(edited.nextCaret, edited.nextCaret)
      syncEditorSize()
    })
  }
}

function clearComposerDraft() {
  pendingInlineQueue.length = 0
  pendingInlineKeys.clear()
  draftFilePool.clear()
  draftOrderHint.clear()
  draftHoveredImageId.value = null
  localPreview.value = null
  draft.value = ''
  reply.value = undefined
  pendingReplyNonce.value = undefined
  attachments.value = []
  attachmentImageVersion.value++
  subject.value = ''
  richBody.value = ''
  formatted.value = false
  expanded.value = false
  showFormat.value = false
  emoji.value = false
  mention.value = undefined
  slash.value = undefined
  closeSlashCapture(false)
  failure.value = ''
  multilineWrapped.value = false
  lastAppliedEditorHeight = 0
  lastEditorDraftLen = 0
  lastSyncedMultiline = false
  lastRichComposeHeight = 0
  cancelRichHeightRaf()
  draftNonce = ''
  suppressNextEmptyPersist = true
  persist()
  void nextTick(() => {
    editor.value?.focus()
    syncEditorSize()
  })
}

async function createQuickTodoFromSlash(title: string): Promise<void> {
  const cleanTitle = title.trim()
  if (!cleanTitle) return
  const result = await data.addTask({
    title: cleanTitle,
    desc: '',
    owner: me,
    project: '',
    pr: 'P2',
    due: '',
  })
  if (!active()) return
  if (!result.persisted) throw new Error('待办尚未同步，请在收集箱重试')
}

async function createQuickNoteFromSlash(content: string): Promise<void> {
  const cleanContent = content.trim()
  if (!cleanContent) return
  const savedId = await data.addNote(
    cleanContent,
    '',
    undefined,
    undefined,
    undefined,
    {
      autoTitle: false,
      autoPolish: false,
      autoPolishDisabled: true,
      requirePersisted: true,
    },
  )
  if (!active()) return
  if (!savedId) throw new Error('小记保存未确认，请稍后重试')
}

async function runDirectSlashInvocation(invocation: DirectSlashInvocation) {
  if (slashCaptureBusy.value || !active()) return
  slashCaptureBusy.value = true
  failure.value = ''
  try {
    if (invocation.command === 'todo') {
      await createQuickTodoFromSlash(invocation.arg)
      if (!active()) return
      draft.value = ''
      slash.value = undefined
      toast('待办已添加到我的收集箱', 'ri-checkbox-circle-line')
    } else {
      await createQuickNoteFromSlash(invocation.arg)
      if (!active()) return
      draft.value = ''
      slash.value = undefined
      toast('已保存到个人小记', 'ri-sticky-note-line')
    }
    void nextTick(() => {
      editor.value?.focus()
      syncEditorSize()
    })
  } catch (error) {
    if (active()) {
      const msg = reporting(error)
      failure.value = msg
      toast(
        (invocation.command === 'todo' ? '创建待办失败：' : '保存小记失败：') + msg,
        'ri-error-warning-line',
        { tone: 'error', duration: 4000 },
      )
    }
  } finally {
    slashCaptureBusy.value = false
  }
}

async function submitSlashCapture() {
  const mode = slashCaptureMode.value
  const value = slashCaptureValue.value.trim()
  if (!mode || !value || slashCaptureBusy.value || !active()) return
  slashCaptureBusy.value = true
  slashCaptureError.value = ''
  try {
    if (mode === 'todo') {
      await createQuickTodoFromSlash(value)
    } else {
      await createQuickNoteFromSlash(value)
    }
    if (!active()) return
    const range = slashCaptureRange.value
    closeSlashCapture(false)
    replaceComposerSlashRange(range, '')
    toast(
      mode === 'todo' ? '待办已添加到我的收集箱' : '已保存到个人小记',
      mode === 'todo' ? 'ri-checkbox-circle-line' : 'ri-sticky-note-line',
    )
    void focusComposer()
  } catch (error) {
    if (active()) slashCaptureError.value = reporting(error)
  } finally {
    slashCaptureBusy.value = false
  }
}

function executeSlashCommand(item: ChatSlashCommandItem) {
  const range = slash.value
  slash.value = undefined
  if (item.id === 'clear') {
    clearComposerDraft()
    toast('已清空当前草稿', 'ri-eraser-line')
    return
  }
  if (item.id === 'code') {
    if (!range) return
    if (formatted.value) {
      rich.value?.insertSlashCodeBlock(range)
    } else {
      const edit = buildSlashCodeBlockEdit(draft.value, range)
      draft.value = edit.nextValue
      void nextTick(() => {
        const el = editor.value
        el?.focus()
        el?.setSelectionRange(edit.nextCaret, edit.nextCaret)
        syncEditorSize()
      })
    }
    return
  }
  if (item.id === 'twin') {
    if (slashContext.value.hasTwin) {
      if (slashContext.value.twinCount === 1 && slashContext.value.primaryTwinName) {
        replaceComposerSlashRange(range, '@' + slashContext.value.primaryTwinName + ' ')
      } else {
        replaceComposerSlashRange(range, '@')
        void nextTick(() => syncMentions())
      }
      return
    }
    replaceComposerSlashRange(range, '')
    if (isGroupRoom.value) {
      drawer.value = 'bots'
      toast('可在群机器人中为本群添加数字分身', 'ri-sparkling-2-line')
    } else if (supportsOrcaTwins.value) {
      openDirectTwinModal()
      toast('可在右上角更多菜单中配置数字分身', 'ri-sparkling-2-line')
    } else {
      toast('可在右上角更多菜单中配置数字分身', 'ri-sparkling-2-line')
    }
    return
  }
  if (item.id === 'todo' || item.id === 'note') {
    slashCaptureRange.value = range
    slashCaptureMode.value = item.id
    slashCaptureValue.value = ''
    slashCaptureError.value = ''
  }
}

function syncSlash(event?: Event) {
  if ((event as InputEvent | undefined)?.isComposing) return
  if (mention.value || slashCaptureMode.value) {
    slash.value = undefined
    return
  }
  const el = editor.value
  const next = formatted.value
    ? rich.value?.slashAtCaret()
    : el && el.selectionStart === el.selectionEnd
      ? chatSlashTriggerAt(el.value, el.selectionStart)
      : undefined
  if (next?.from !== slash.value?.from || next?.to !== slash.value?.to || next?.query !== slash.value?.query) {
    if (next) {
      emoji.value = false
      mention.value = undefined
    }
    slash.value = next
    slashIndex.value = 0
  }
}

function selectSlash(event: KeyboardEvent) {
  if (!slash.value) return false
  const items = slashCandidates.value
  if (event.key === 'Escape') {
    slash.value = undefined
  } else if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && items.length) {
    const step = event.key === 'ArrowDown' ? 1 : -1
    slashIndex.value = (slashIndex.value + step + items.length) % items.length
    void nextTick(() => {
      if (slashOption.value) document.getElementById(slashOption.value)?.scrollIntoView({ block: 'nearest' })
    })
  } else if ((event.key === 'Enter' || event.key === 'Tab') && items.length && !event.shiftKey) {
    executeSlashCommand(items[slashIndex.value] ?? items[0]!)
  } else {
    return false
  }
  event.preventDefault()
  event.stopPropagation()
  return true
}

function syncMentions(event?: Event) {
  if ((event as InputEvent | undefined)?.isComposing) return
  const el = editor.value
  const next = formatted.value
    ? rich.value?.mentionAtCaret()
    : el && el.selectionStart === el.selectionEnd
      ? chatMentionAt(el.value.slice(0, el.selectionStart), el.selectionStart)
      : undefined
  if (next?.from !== mention.value?.from || next?.to !== mention.value?.to || next?.query !== mention.value?.query) {
    if (next) {
      emoji.value = false
      slash.value = undefined
      closeSlashCapture(false)
    }
    mention.value = next
    mentionIndex.value = 0
  }
  syncSlash(event)
}
function leaveMention(event: FocusEvent) {
  if (!(event.currentTarget instanceof HTMLElement) || !(event.relatedTarget instanceof Node)
    || !event.currentTarget.contains(event.relatedTarget)) {
    mention.value = undefined
    slash.value = undefined
    imeComposing = false
  }
}
function mentionCandidate(item: MentionOption) {
  const range = mention.value
  if (!range) return
  if (formatted.value) rich.value?.replaceMention(range, item.name)
  else {
    const el = editor.value
    el?.setSelectionRange(range.from, range.to)
    insertText('@' + item.name + ' ')
  }
  mention.value = undefined
}
function openDirectTwinModal(openCreate = false) {
  directMenuOpen.value = false
  directTwinModalOpen.value = true
  void nextTick(() => {
    syncDrawerScrollFades()
    if (openCreate) directGroupBotsRef.value?.openCreateTwin()
  })
}
function openArchiveModal() {
  directMenuOpen.value = false
  archiveModalOpen.value = true
}
async function closeArchiveModal() {
  if (await archiveSettingsRef.value?.confirmLeave()) archiveModalOpen.value = false
}
function triggerCreateGroupFromDirectMenu() {
  directMenuOpen.value = false
  emit('group')
}
function openDirectTwinGuide() {
  mention.value = undefined
  if (isDirectChat.value) {
    openDirectTwinModal(true)
    return
  }
  drawer.value = 'bots'
  void nextTick(() => {
    groupBotsRef.value?.openCreateTwin()
  })
}
function mentions() {
  const el = editor.value
  if (formatted.value) rich.value?.insertMentionTrigger()
  else if (el) {
    const prefix = /[a-z0-9._%+@＠-]$/i.test(el.value.slice(0, el.selectionStart)) ? ' ' : ''
    insertText(prefix + '@')
  }
  void nextTick(() => syncMentions())
}
function selectMention(event: KeyboardEvent) {
  if (!mention.value) return false
  const items = mentionCandidates.value
  if (event.key === 'Escape') mention.value = undefined
  else if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && items.length) {
    const step = event.key === 'ArrowDown' ? 1 : -1
    mentionIndex.value = (mentionIndex.value + step + items.length) % items.length
    void nextTick(() => {
      if (mentionOption.value) document.getElementById(mentionOption.value)?.scrollIntoView({ block: 'nearest' })
    })
  } else if ((event.key === 'Enter' || event.key === 'Tab') && items.length && !event.shiftKey) {
    mentionCandidate(items[mentionIndex.value] ?? items[0]!)
  } else return false
  event.preventDefault()
  event.stopPropagation()
  return true
}
const urgentOpen = ref(false)
const urgentMessage = ref<im.Message>()
const urgentPending = ref<Outgoing>()
const urgentBusy = ref(false)
const urgentError = ref('')
const urgentRecipients = ref<string[]>([])
const selectedUrgent = computed(() => recipients.value
  .filter(person => urgentRecipients.value.includes(person.memberId))
  .map(person => person.memberId))
const allUrgentSelected = computed(() => recipients.value.length > 0 && selectedUrgent.value.length === recipients.value.length)
function toggleAllUrgent() {
  if (urgentBusy.value) return
  urgentRecipients.value = allUrgentSelected.value ? [] : recipients.value.map(person => person.memberId)
}
const hasDraft = computed(() => Boolean(subject.value.trim() || draft.value.trim() || attachments.value.length))
function openUrgent(message?: im.Message, pending?: Outgoing) {
  urgentMessage.value = message
  urgentPending.value = pending
  urgentError.value = ''
  urgentRecipients.value = props.room.direct ? recipients.value.map(person => person.memberId) : []
  urgentOpen.value = true
}
async function confirmUrgent() {
  if (!selectedUrgent.value.length || urgentBusy.value) return
  if (!urgentMessage.value && !urgentPending.value) {
    if (send(selectedUrgent.value)) urgentOpen.value = false
    return
  }
  const pending = urgentPending.value
  const seq = pending?.seq || urgentMessage.value?.seq || 0
  if (pending && !seq) {
    outbox.queuePendingUrgent(pending.draft.nonce, selectedUrgent.value)
    urgentOpen.value = false
    urgentPending.value = undefined
    toast('已排队，消息发出后将发送加急通知')
    return
  }
  urgentBusy.value = true
  urgentError.value = ''
  try {
    await im.makeUrgent(id, seq, selectedUrgent.value)
    if (!active()) return
    urgentOpen.value = false
    urgentPending.value = undefined
    void reload()
  } catch (error) {
    if (active()) urgentError.value = reporting(error)
  } finally {
    urgentBusy.value = false
  }
}
function sendOptions(event: MouseEvent) {
  const shortcutActions = [false,true].map(shift => ({
    id: String(shift), label: shift ? 'Shift + Enter 发送' : 'Enter 发送', checked: shift === shiftSend.value,
    run: () => { shiftSend.value = shift; localStorage.setItem(shortcutKey,shift ? 'shift' : 'enter') },
  }))
  toolActions(event, '发送选项', [
    { id: 'urgent', label: '加急通知', icon: 'ri-alarm-warning-line',
      disabled: !hasDraft.value || !recipients.value.length || recording.value || waiting.value, run: () => openUrgent() },
    ...shortcutActions,
  ])
}
import { useScreenshotCapture } from '@/composables/screenshotCapture'
import type { CaptureMode } from '@/utils/screenshot/types'
import WaoPopover from '@/components/ui/WaoPopover.vue'
const captureMenu = ref(false)
const captureAnchor = ref<HTMLButtonElement>()
const nativeCapture = Boolean(window.waoCaptureChat || window.waoDesktop?.startScreenshot)
const captureModes = [
  { mode: 'ocr', label: '提取文字', icon: 'ri-character-recognition-line' },
  { mode: 'scroll', label: '滚动截图', icon: 'ri-screenshot-2-line' },
  { mode: 'gif', label: 'GIF / MP4 录屏', icon: 'ri-record-circle-line' },
  { mode: undefined, label: '截图', icon: 'ri-scissors-cut-line' },
] as const
const lastCapture = ref<CaptureMode>()
const { captureForFile } = useScreenshotCapture()
const capturing = ref(false)
const captureHelp = ref('')
async function openCaptureSettings() {
  try {
    if (window.waoOpenCaptureSettings) await window.waoOpenCaptureSettings()
    else await window.waoDesktop?.openScreenshotPermissions?.('screen')
  } catch {
    failure.value = '无法打开系统设置，请按下方路径手动开启。'
  }
}
async function capture(mode?: CaptureMode) {
  if (capturing.value) return
  captureMenu.value = false
  lastCapture.value = mode
  capturing.value = true
  await nextTick()
  captureHelp.value = ''
  try {
    let attached = false
    function acceptDraft(file: File) {
      if (attached) return ''
      if (!active() || props.room.id !== id || !props.visible) return '原会话已切换，请复制或另存为'
      const reason = attachmentError(file)
      if (reason) return reason + '，请清理附件后重试或另存为'
      attachFiles([file])
      attached = true
      return ''
    }
    const file = await captureForFile(`${mode === 'gif' ? '聊天录屏' : '聊天截图'}-${Date.now()}.png`, mode, acceptDraft)
    if (file && active() && props.room.id === id) failure.value = acceptDraft(file)
    if (attached && active() && props.room.id === id) {
      await focusComposer()
    }
  } catch (error) {
    if (active() && !(error instanceof DOMException && error.name === 'NotAllowedError')) {
      const message = typeof error === 'string' ? error : error instanceof Error ? error.message : reporting(error)
      if (message.startsWith('SCREEN_PERMISSION_REQUIRED:')) {
        captureHelp.value = message.slice('SCREEN_PERMISSION_REQUIRED:'.length)
      } else failure.value = message
    }
  } finally {
    capturing.value = false
  }
}
function extras(event: MouseEvent) {
  toolActions(event,'添加',[
    { id:'image',label:'发送图片',icon:'ri-image-line',run:() => pick('image/*') },
    { id:'file',label:'发送文件',icon:'ri-attachment-line',run:() => pick('') },
    { id:'voice',label:'录制语音',icon:'ri-mic-line',disabled:waiting.value || !!attachments.value.length,run:voice },
  ])
}
const forwarding = ref<im.Message>(),
  forwardKey = ref(''),
  thread = ref(0),
  draftChanged = ref(false)
const branch = computed(() =>
  rows.value.filter((m) => m.seq === thread.value || m.replySeq === thread.value),
)
function startForward(m: im.Message) {
  forwarding.value = m
  forwardKey.value = crypto.randomUUID()
  panel('forward')
}
const FORWARD_PREVIEW_MAX = 160
function truncateForwardPreview(text: string, maxLength = FORWARD_PREVIEW_MAX) {
  const chars = Array.from(text)
  if (chars.length <= maxLength) return text
  return `${chars.slice(0, maxLength).join('').trimEnd()}…`
}
function forward(target: im.Room) {
  const item = forwarding.value
  if (!item || !item.body || item.recalled) return
  const name = target.direct
    ? store.state.people.find((p) => p.roomId === target.id && p.memberId !== me)?.name
    : target.title
  const forwardData = prepareForwardPayload(
    item,
    imageAttachmentsFor(item).map((att) => att.idx),
  )
  const preview = truncateForwardPreview(stripMarkdownForPreview(forwardData.body) || forwardData.body)
  const suffix = forwardData.omittedImageCount
    ? `\n（已省略 ${forwardData.omittedImageCount} 张图片，仅转发文字）`
    : ''
  confirmAction({
    title: '转发文字',
    description: '将以下内容发送到「' + name + '」？\n' + preview + suffix,
    confirmLabel: '转发',
    danger: false,
    run: async () => {
      await im.send(target.id, {
        body: forwardData.body,
        richBody: forwardData.richBody,
        nonce: forwardKey.value,
      })
      if (active()) {
        drawer.value = ''
        toast('已转发')
        await store.refresh()
      }
    },
  })
}
const summary = ref(''),
  thinking = ref(false),
  selected = ref<number[]>([]),
  noteId = ref(''),
  saved = ref(false)
const PAGE_SIZE = 60
function hasOlderInPage(messages: im.Message[], joinedSeq: number): boolean {
  return messages.length >= PAGE_SIZE && (messages[0]?.seq ?? 0) > joinedSeq + 1
}
const choosing = ref(false),
  hasOlder = ref(
    initialViewportSnapshot
      ? initialViewportSnapshot.hasOlder
      : hasOlderInPage(rows.value, props.room.joinedSeq),
  ),
  older = ref(false),
  away = ref(!!initialAnchorViewport),
  newCount = ref(0)
const noteDrafts = conversationNoteDrafts(me, id, props.room.joinedSeq)
let noteSelection = ''
const draftKey = 'wao.im.draft.' + me + '.' + id + '.' + props.room.joinedSeq
const draft = ref('')
let draftNonce: string = crypto.randomUUID()
function ensureDraftNonce(): string {
  if (!draftNonce) draftNonce = crypto.randomUUID()
  return draftNonce
}
let alive = true,
  request = 0,
  readTo = props.room.readSeq
const recording = ref(false),
  waiting = ref(false),
  elapsed = ref(0)
const composeRef = ref<HTMLElement | null>(null)
const canSend = computed(() => !recording.value && !waiting.value && hasDraft.value)
const multilineWrapped = ref(false)
const customComposeHeight = ref<number | null>(null)
const resizingCompose = ref(false)
const pendingReplyNonce = ref<string>()
const composeMultiline = computed(() =>
  Boolean(
    expanded.value ||
      reply.value ||
      pendingReplyNonce.value ||
      attachments.value.length ||
      showFormat.value ||
      subject.value ||
      draft.value.includes('\n') ||
      multilineWrapped.value ||
      customComposeHeight.value !== null,
  ),
)
const composeHintText = computed(() => (shiftSend.value ? 'Enter 换行' : 'Shift + Enter 换行'))
let lastAppliedEditorHeight = 0
let lastEditorDraftLen = 0
let lastSyncedMultiline = false
let editorSizeRaf = 0
let editorSizeQueued = false
let lastRichComposeHeight = 0
let richHeightRaf = 0
function cancelRichHeightRaf() {
  if (richHeightRaf) {
    cancelAnimationFrame(richHeightRaf)
    richHeightRaf = 0
  }
}
function cancelSyncEditorSizeRaf() {
  editorSizeQueued = false
  if (editorSizeRaf) {
    cancelAnimationFrame(editorSizeRaf)
    editorSizeRaf = 0
  }
}
function syncEditorSize() {
  cancelSyncEditorSizeRaf()
  if (!draft.value && !reply.value && !pendingReplyNonce.value && !attachments.value.length && !showFormat.value && !subject.value) {
    multilineWrapped.value = false
  }
  const el = editor.value
  if (!el || formatted.value) {
    lastAppliedEditorHeight = 0
    lastEditorDraftLen = 0
    lastSyncedMultiline = false
    return
  }
  if (expanded.value) {
    if (el.style.height) el.style.height = ''
    lastAppliedEditorHeight = 0
    lastEditorDraftLen = draft.value.length
    lastSyncedMultiline = false
    return
  }
  const isMultiline = composeMultiline.value
  const currentDraftLen = draft.value.length
  const singleLinePlain =
    !isMultiline &&
    !lastSyncedMultiline &&
    !draft.value.includes('\n') &&
    lastAppliedEditorHeight > 0 &&
    lastAppliedEditorHeight <= 34 &&
    el.scrollHeight <= lastAppliedEditorHeight
  if (singleLinePlain) {
    lastEditorDraftLen = currentDraftLen
    const viewport = el.parentElement
    if (viewport && document.activeElement === el && el.selectionStart === el.value.length) {
      viewport.scrollTop = viewport.scrollHeight
    }
    return
  }
  const shrinking = currentDraftLen < lastEditorDraftLen || (lastSyncedMultiline && !isMultiline)
  const needsAutoMeasure =
    lastAppliedEditorHeight === 0 ||
    (shrinking && lastAppliedEditorHeight > 24) ||
    (!isMultiline && lastAppliedEditorHeight > 34)
  if (needsAutoMeasure) {
    el.style.height = 'auto'
  }
  const height = el.scrollHeight
  const nextHeight = Math.max(24, height)
  // A wrapping placeholder shrinks when the toolbar moves below it. Never let it cycle layouts.
  if (draft.value && !multilineWrapped.value && height > 34) {
    multilineWrapped.value = true
  }
  lastEditorDraftLen = currentDraftLen
  lastSyncedMultiline = composeMultiline.value
  const heightChanged = nextHeight !== lastAppliedEditorHeight
  if (heightChanged || needsAutoMeasure) {
    el.style.height = `${nextHeight}px`
    lastAppliedEditorHeight = nextHeight
  }
  if (heightChanged) {
    armLayoutBottomGuard()
    const shouldKeepBottom =
      props.visible && !document.hidden && canFollowBottom() && hasUsableStreamLayout(stream.value)
    if (shouldKeepBottom) {
      bottom()
      if (sameLogin() && ready.value) {
        store.saveRoomViewport(props.room, { mode: 'bottom' })
      }
    }
  }
  const viewport = el.parentElement
  if (viewport && document.activeElement === el && el.selectionStart === el.value.length) {
    viewport.scrollTop = viewport.scrollHeight
  }
}
function scheduleSyncEditorSize() {
  if (typeof requestAnimationFrame !== 'function') {
    void nextTick(syncEditorSize)
    return
  }
  if (editorSizeQueued) return
  editorSizeQueued = true
  const id = requestAnimationFrame(() => {
    editorSizeQueued = false
    editorSizeRaf = 0
    if (!alive) return
    syncEditorSize()
  })
  if (editorSizeQueued) editorSizeRaf = id
}
watch(composeMultiline, (next, prev) => {
  if (prev && !next) lastAppliedEditorHeight = 0
})
watch([formatted, expanded, composeMultiline, customComposeHeight], () => {
  if (!formatted.value) {
    lastRichComposeHeight = 0
    cancelRichHeightRaf()
  }
  void nextTick(syncEditorSize)
}, { immediate: true })
watch(draft, () => {
  if (!draft.value && !reply.value && !pendingReplyNonce.value && !attachments.value.length && !showFormat.value && !subject.value) {
    multilineWrapped.value = false
  }
  scheduleSyncEditorSize()
})
let composeResizeStartY = 0
let composeResizeStartHeight = 0
function moveComposeResize(event: PointerEvent) {
  if (!resizingCompose.value) return
  const delta = composeResizeStartY - event.clientY
  const maxH = Math.round(Math.max(220, window.innerHeight * 0.55))
  customComposeHeight.value = Math.round(
    Math.max(116, Math.min(maxH, composeResizeStartHeight + delta)),
  )
}
function stopComposeResize() {
  if (!resizingCompose.value) return
  resizingCompose.value = false
  window.removeEventListener('blur', stopComposeResize)
  window.removeEventListener('pointermove', moveComposeResize)
  window.removeEventListener('pointerup', stopComposeResize)
  window.removeEventListener('pointercancel', stopComposeResize)
}
function startComposeResize(event: PointerEvent) {
  if (event.button !== 0 || expanded.value) return
  event.preventDefault()
  composeResizeStartY = event.clientY
  composeResizeStartHeight =
    composeRef.value?.getBoundingClientRect().height || customComposeHeight.value || 136
  resizingCompose.value = true
  ;(event.currentTarget as HTMLElement).setPointerCapture?.(event.pointerId)
  window.addEventListener('blur', stopComposeResize)
  window.addEventListener('pointermove', moveComposeResize)
  window.addEventListener('pointerup', stopComposeResize)
  window.addEventListener('pointercancel', stopComposeResize)
}
function resetComposeHeight() {
  customComposeHeight.value = null
}
let recorder: MediaRecorder | undefined, limit: ReturnType<typeof setInterval>
function stopVoice(discard = false) {
  clearInterval(limit)
  recording.value = false
  if (!recorder) return
  if (discard) recorder.onstop = null
  if (recorder.state !== 'inactive') recorder.stop()
  recorder.stream.getTracks().forEach((t) => t.stop())
  recorder = undefined
}
async function voice() {
  if (recording.value) {
    stopVoice()
    return
  }
  if (waiting.value || attachments.value.length) return
  waiting.value = true
  failure.value = ''
  let voiceStream: MediaStream | undefined
  try {
    if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder)
      throw new Error('当前环境不支持录音')
    voiceStream = await navigator.mediaDevices.getUserMedia({ audio: true })
    if (!active() || !stream.value?.getClientRects().length) {
      voiceStream.getTracks().forEach((t) => t.stop())
      return
    }
    const media = new MediaRecorder(voiceStream),
      chunks: Blob[] = []
    recorder = media
    elapsed.value = 0
    media.ondataavailable = (e) => {
      if (e.data.size) chunks.push(e.data)
    }
    media.onstop = () => {
      if (!active()) return
      const type = media.mimeType.split(';')[0] || 'audio/webm'
      attach(
        new File(
          chunks,
          '语音-' + Date.now() + '.' + (type === 'audio/mp4' ? 'm4a' : type.split('/')[1]),
          { type },
        ),
      )
    }
    media.onerror = () => {
      stopVoice(true)
      failure.value = '录音失败，请重新录制'
    }
    media.start()
    recording.value = true
    limit = setInterval(() => {
      if (++elapsed.value >= 120) stopVoice()
    }, 1000)
  } catch (e) {
    voiceStream?.getTracks().forEach((t) => t.stop())
    failure.value = reporting(e)
  } finally {
    waiting.value = false
  }
}
function leaveMedia() {
  stopVoice(true)
}
watch(
  () => router.currentRoute.value.name,
  (n) => {
    if (!['communication', 'communication-window'].includes(String(n))) leaveMedia()
  },
)
watch(
  () => props.visible,
  (v) => {
    if (!v) {
      resetIntent()
      leaveMedia()
    }
  },
)
const sameLogin = () => me === session.userId && account === session.account?.accountId && !session.recoveryRequired
const active = () => alive && sameLogin()
const mine = (m: im.Message) => m.senderId === me
const body = (m: im.Message) => {
  if (m.recalled) return '消息已撤回'
  if (m.body) return m.body
  const first = messageAttachmentsFor(m)[0]
  if (!first) return ''
  return chatImageType(first.fileName, first.mediaType) ? '[图片]' : first.fileName
}
const deletedSeqsInSession = reactive(new Set<number>())
function isQuoteDeleted(m: im.Message): boolean {
  return Boolean(m.quoteDeleted || (m.replySeq && deletedSeqsInSession.has(m.replySeq)))
}
const quoteTarget = computed(() =>
  reply.value
    ? rows.value.find((m) => m.seq === reply.value) ??
      timeline.value.find((item) => item.message.seq === reply.value)?.message
    : pendingReplyNonce.value
      ? timeline.value.find((item) => item.pending?.draft.nonce === pendingReplyNonce.value)?.message
      : undefined,
)
const quoteTargetImage = computed(() => quoteTarget.value ? imageAttachmentsFor(quoteTarget.value)[0] : undefined)
const quoteTargetPreview = computed(() => {
  if (reply.value && deletedSeqsInSession.has(reply.value)) return '原消息已删除'
  const target = quoteTarget.value
  if (!target) return '原消息'
  if (target.recalled) return '消息已撤回'
  if (isOrcaTwinMessage(target)) {
    const title = plainPreview(target.meta?.cardTitle)
    const summary = plainPreview(target.meta?.cardSummary)
    if (title && summary) {
      return summary.startsWith(title) ? summary : `${title} · ${summary}`
    }
    if (title) return title
    if (summary) return summary
    const cleaned = plainPreview(target.body)
    if (cleaned) return cleaned
  }
  if (target.body) {
    return plainPreview(target.body) || body(target)
  }
  return body(target)
})
const quoteTargetTwin = computed(() => {
  if (!supportsOrcaTwins.value || !quoteTarget.value) return null
  const msg = quoteTarget.value
  if (msg.meta?.kind === 'orca_twin' && msg.meta.groupBotId) {
    const live = groupTwins.value.find((bot) => bot.id === msg.meta?.groupBotId)
    if (live?.paused || live?.canInvoke === false) return null
    return { id: msg.meta.groupBotId, name: live?.name || msg.meta.botName || msg.author }
  }
  if (msg.senderId.startsWith('bot:')) {
    const botId = msg.senderId.slice(4)
    const live = groupTwins.value.find((bot) => bot.id === botId && !bot.paused && bot.canInvoke !== false)
    if (live) return { id: live.id, name: live.name }
  }
  return null
})
watch(
  outgoing,
  (entries) => {
    if (!pendingReplyNonce.value) return
    const target = entries.find((e) => e.draft.nonce === pendingReplyNonce.value)
    if (!target || target.status === 'failed' || target.pendingRecall) {
      pendingReplyNonce.value = undefined
      return
    }
    if (target.seq) {
      reply.value = target.seq
      pendingReplyNonce.value = undefined
    }
  },
  { deep: true },
)
const quoteIsImage = (m: im.Message) =>
  !isQuoteDeleted(m) &&
  !!m.replySeq &&
  (!!m.quoteMediaType?.startsWith('image/') || !!chatImageType(m.quoteFileName || '', m.quoteMediaType))
function onQuoteClick(m: im.Message) {
  if (!m.replySeq) return
  if (isQuoteDeleted(m)) {
    toast('原消息已删除', 'ri-information-line')
    return
  }
  if (rows.value.some((row) => row.seq === m.replySeq)) {
    void jump(m.replySeq)
  } else {
    void locateHistory(m.replySeq)
  }
}
const todayIso = useCurrentDay()
const localDayBounds = computed(() => localDayBoundsForIso(todayIso.value))
const timeFormatter = createChatMessageTimeFormatter()
const time = (s: string) => timeFormatter.format(s, localDayBounds.value)
const messageMenu = ref<InstanceType<typeof ContextActionMenu>>()
const contextMenuSeq = ref<number | string | null>(null)
function onContextMenuPointerDown(event: PointerEvent) {
  if (event.target instanceof Element && event.target.closest('.wao-context-menu')) return
  clearContextMenuState()
}
function onContextMenuKeydown(event: KeyboardEvent) {
  if (event.key === 'Escape' || event.key === 'Tab') clearContextMenuState()
}
function onContextMenuScroll(event: Event) {
  if (event.target instanceof Element && event.target.closest('.wao-context-menu')) return
  clearContextMenuState()
}
function clearContextMenuState() {
  if (contextMenuSeq.value === null) return
  contextMenuSeq.value = null
  window.removeEventListener('pointerdown', onContextMenuPointerDown, true)
  window.removeEventListener('keydown', onContextMenuKeydown, true)
  window.removeEventListener('scroll', onContextMenuScroll, true)
  window.removeEventListener('resize', clearContextMenuState)
  if (
    hoveredRowKey.value !== toolbarAnchorRowKey.value &&
    focusedRowKey.value !== toolbarAnchorRowKey.value &&
    !reactionMessage.value
  ) {
    toolbarAnchorRowKey.value = null
    clearRowHoverPosition(activeMessageRow)
    clearHoverGeometryCache()
    hoverToolbarLocked.value = false
  }
}
function trackMessageMenuOpen(key: number | string) {
  clearContextMenuState()
  contextMenuSeq.value = key
  hoverToolbarLocked.value = true
  window.addEventListener('pointerdown', onContextMenuPointerDown, true)
  window.addEventListener('keydown', onContextMenuKeydown, true)
  window.addEventListener('scroll', onContextMenuScroll, true)
  window.addEventListener('resize', clearContextMenuState)
}
const isFailedPending = (pending?: Outgoing) => pending?.status === 'failed'
const canQuote = (m: im.Message, pending?: Outgoing) =>
  !m.recalled && !isFailedPending(pending) && ((pending?.seq || m.seq) > 0 || Boolean(pending))
const effectiveReactions = computed(() => outbox.applyReactions(id, reactions.value))
const ownReactionsBySeq = computed<Map<number, readonly string[]>>(() => {
  const result = new Map<number, string[]>()
  for (const r of effectiveReactions.value) {
    if (r.memberId !== me) continue
    const list = result.get(r.seq)
    if (list) list.push(r.emoji)
    else result.set(r.seq, [r.emoji])
  }
  return result
})
const reactionGroups = computed(() => {
  const result = new Map<number, Map<string, string[]>>()
  const names = new Map(props.people.map(p => [p.memberId, p.name]))
  for (const r of effectiveReactions.value) {
    const group = result.get(r.seq) ?? new Map<string, string[]>()
    const members = group.get(r.emoji) ?? []
    members.push(names.get(r.memberId) || '已离群成员')
    group.set(r.emoji, members)
    result.set(r.seq, group)
  }
  return result
})
const ownReaction = (seq: number, emoji: string) =>
  ownReactionsBySeq.value.get(seq)?.includes(emoji) ?? false

function itemReactionMap(m: im.Message, pending?: Outgoing) {
  if (!pending || m.seq > 0) return reactionGroups.value.get(m.seq)
  if (!pending.pendingReactions?.length) return undefined
  const names = new Map(props.people.map((p) => [p.memberId, p.name]))
  const group = new Map<string, string[]>()
  for (const r of pending.pendingReactions) {
    const members = group.get(r.emoji) ?? []
    members.push(names.get(r.memberId) || session.account?.member.name || '我')
    group.set(r.emoji, members)
  }
  return group
}

function ownItemReaction(m: im.Message, emoji: string, pending?: Outgoing) {
  if (!pending || m.seq > 0) return ownReaction(m.seq, emoji)
  return !!pending.pendingReactions?.some((r) => r.memberId === me && r.emoji === emoji)
}

const paletteSelected = computed<string[]>(() => {
  if (!reactionMessage.value) return []
  return [...ownReactionsForItem(reactionMessage.value, reactionPending.value)]
})

function syncCachedReactions() {
  if (pageEnd.value !== undefined) return
  const entry = store.recentPage(props.room)
  if (!entry) return
  store.rememberPage(props.room, {
    ...entry.page,
    reactions: [...effectiveReactions.value],
  })
}

async function reactTo(m: im.Message, emoji: string, pending?: Outgoing) {
  if (isFailedPending(pending)) return
  readVisible(true)
  const seq = pending?.seq || m.seq
  if (pending && !seq) {
    outbox.togglePendingReaction(pending.draft.nonce, me, emoji)
    return
  }
  if (!seq) return
  const nextActive = !ownReaction(seq, emoji)
  await outbox.toggleReaction(id, seq, me, emoji, nextActive, (msg) => {
    if (active()) failure.value = msg
  })
  syncCachedReactions()
}
function canBranchMessage(m: im.Message, pending?: Outgoing) {
  const seq = pending?.seq || m.seq
  return seq > 0 && !m.recalled && !isOrcaTwinNotice(m) && !m.threadRootSeq
}
const activeBranchRootMessage = computed(() =>
  activeBranchRootSeq.value === null
    ? null
    : rows.value.find((m) => m.seq === activeBranchRootSeq.value) ?? null,
)
const showIncludeRecentContextPill = computed(() => {
  const text = (draft.value || '').trim()
  if (text && (text.includes('@') || text.includes('＠'))) {
    if (text.includes('@分身') || text.includes('＠分身')) return true
    const lower = text.toLowerCase()
    for (const bot of groupTwins.value) {
      if (!bot.name) continue
      const nameLower = bot.name.toLowerCase()
      if (lower.includes(`@${nameLower}`) || lower.includes(`＠${nameLower}`)) return true
    }
  }
  if (quoteTarget.value && isOrcaTwinMessage(quoteTarget.value)) return true
  return false
})
watch(showIncludeRecentContextPill, (visible) => {
  if (!visible && includeRecentContext.value) includeRecentContext.value = false
})
function isBranchUnread(rootSeq: number): boolean {
  if (activeBranchRootSeq.value === rootSeq) return false
  const serverItem = store.threads.find((t) => t.roomId === id && t.rootSeq === rootSeq)
  if (serverItem) {
    return !serverItem.completed && !serverItem.archived && (serverItem.unread > 0 || serverItem.manualUnread)
  }
  return hasBranchUnread(id, rootSeq)
}
function onBranchSeen(rootSeq: number, latestSeq: number) {
  markBranchSeen(id, rootSeq, latestSeq)
}
function onBranchSyncedMain() {
  clearCurrentRoomEtags()
  void poll.trigger(true)
}
function openBranchDrawer(m: im.Message, pending?: Outgoing) {
  if (!canBranchMessage(m, pending)) return
  const seq = pending?.seq || m.seq
  if (!(seq > 0)) return
  drawer.value = ''
  activeBranchRootSeq.value = seq
  activeBranchFocusSeq.value = null
  emit('branch-change', seq)
  markBranchSeen(id, seq, Math.max(seq, m.threadSummary?.replyCount ?? 0))
}
function openBranchByRootSeq(rootSeq: number, messageSeq?: number) {
  if (!(rootSeq > 0)) return
  drawer.value = ''
  activeBranchRootSeq.value = rootSeq
  activeBranchFocusSeq.value = messageSeq && messageSeq > 0 ? messageSeq : null
  emit('branch-change', rootSeq)
  markBranchSeen(id, rootSeq, Math.max(rootSeq, messageSeq ?? 0))
  emit('located-branch', rootSeq)
}
function closeBranchDrawer() {
  if (activeBranchRootSeq.value === null) return
  activeBranchRootSeq.value = null
  activeBranchFocusSeq.value = null
  emit('branch-change', null)
}
function branchDrawerCoversStream() {
  if (activeBranchRootSeq.value === null) return false
  const el = stream.value?.closest('.im')?.querySelector('.im-branch-drawer')
  return el instanceof HTMLElement && getComputedStyle(el).position === 'absolute'
}
async function locateBranchRoot(seq: number) {
  if (!(seq > 0)) return
  if (branchDrawerCoversStream()) closeBranchDrawer()
  if (rows.value.some((m) => m.seq === seq)) {
    await jump(seq, undefined, true, 1500)
  } else {
    await locateHistory(seq, 1500)
  }
}
function onBranchSummaryUpdated(rootSeq: number, summary: im.ThreadSummary | null) {
  const normalized = summary && (summary.replyCount > 0 || summary.generating) ? summary : null
  let changed = false
  const next = rows.value.map((item) => {
    if (item.seq !== rootSeq) return item
    changed = true
    return { ...item, threadSummary: normalized }
  })
  if (changed) rows.value = next
  store.applyThreadSummaryToCache(id, rootSeq, normalized)
}
function canConvertTodoMessage(m: im.Message, pending?: Outgoing) {
  const seq = pending?.seq || m.seq
  return seq > 0 && !m.recalled && !isOrcaTwinNotice(m)
}
function canConvertNoteMessage(m: im.Message, pending?: Outgoing) {
  const seq = pending?.seq || m.seq
  return seq > 0 && !m.recalled && !isOrcaTwinNotice(m) && canSaveToNote(m, pending)
}
function canConvertOrcaMessage(m: im.Message, pending?: Outgoing) {
  const seq = pending?.seq || m.seq
  return supportsOrcaTwins.value && seq > 0 && !m.recalled && !isOrcaTwinNotice(m)
}
function canEditMessage(m: im.Message, pending?: Outgoing) {
  const seq = pending?.seq || m.seq
  if (!(seq > 0) || m.recalled || !mine(m)) return false
  if (m.taskCommentMention || isAiAnswerMessage(m) || isOrcaTwinMessage(m) || isOrcaTwinNotice(m) || isWeReadQuoteMessage(m) || isDirectCallMessage(m)) {
    return false
  }
  if (messageSegments.value.get(seq)?.[0]?.kind === 'snapshot') return false
  return Boolean(m.body || m.richBody || imageAttachmentsFor(m).length > 0)
}
function canDeleteMessage(m: im.Message, pending?: Outgoing): boolean {
  return !pending && Number.isSafeInteger(m.seq) && m.seq > 0
}
function showMessageMenu(event: MouseEvent | KeyboardEvent, m: im.Message, pending?: Outgoing) {
  if (choosing.value || isFailedPending(pending) || (m.seq > 0 && editing.value?.seq === m.seq)) return
  if (m.recalled) {
    if (!canDeleteMessage(m, pending)) return
    event.preventDefault()
    const seq = m.seq
    const items: ContextAction[] = [
      {
        id: 'select',
        label: '多选',
        icon: 'ri-checkbox-multiple-line',
        disabled: !(seq > 0) || busy.value,
        run: () => enterMultiSelect(seq),
      },
      {
        id: 'delete',
        label: '删除',
        icon: 'ri-delete-bin-line',
        danger: true,
        separatorBefore: true,
        disabled: !(seq > 0) || busy.value,
        run: () => confirmDeleteMessages([{ ...m, seq }]),
      },
    ]
    const anchor = event.type !== 'contextmenu' && event.currentTarget instanceof HTMLElement ? event.currentTarget : undefined
    closeReactions()
    trackMessageMenuOpen(seq)
    const wrappedItems = items.map((item) => ({
      ...item,
      run: () => {
        clearContextMenuState()
        return item.run()
      },
    }))
    void messageMenu.value?.openAt(event, '消息', wrappedItems, anchor, { hideHeader: true })
    return
  }
  if (showMessageLinkMenu(event)) return
  event.preventDefault()
  const seq = pending?.seq || m.seq
  const segments = pending
    ? outgoingSegments.value.get(pending.draft.nonce) ?? []
    : messageSegments.value.get(m.seq) ?? []
  const copyPlan = extractChatMessageCopyPlan({
    message: m,
    segments,
    resolveSrc: (src) => store.resolveChatImage(src),
  })
  const items: ContextAction[] = []
  if (copyPlan.mode === 'rich') {
    items.push({ id: 'copy-rich', label: '复制图文', icon: 'ri-file-copy-line', run: () => copyChatMessageWithToast(copyPlan) })
    if (copyPlan.hasFormattedText) {
      items.push({ id: 'copy-plain', label: '复制纯文本（去符号）', icon: 'ri-file-text-line', run: () => copyChatPlainTextWithToast(copyPlan) })
      items.push({ id: 'copy-markdown', label: '复制 Markdown 原文', icon: 'ri-markdown-line', run: () => copyChatMarkdownWithToast(copyPlan) })
    }
  } else if (copyPlan.mode === 'image') {
    items.push({ id: 'copy-image', label: '复制图片', icon: 'ri-file-copy-line', run: () => copyChatMessageWithToast(copyPlan) })
  } else if (copyPlan.mode === 'text') {
    if (copyPlan.hasFormattedText) {
      items.push({ id: 'copy-plain', label: '复制纯文本（去符号）', icon: 'ri-file-text-line', run: () => copyChatPlainTextWithToast(copyPlan) })
      items.push({ id: 'copy-markdown', label: '复制 Markdown 原文', icon: 'ri-markdown-line', run: () => copyChatMarkdownWithToast(copyPlan) })
    } else {
      items.push({ id: 'copy', label: '复制文字', icon: 'ri-file-copy-line', run: () => copyChatMessageWithToast(copyPlan) })
    }
  } else if (copyPlan.mode === 'filename') {
    items.push({ id: 'copy', label: '复制文件名', icon: 'ri-file-copy-line', run: () => copyChatMessageWithToast(copyPlan) })
  }
  items.push({ id: 'reply', label: '引用回复', icon: 'ri-reply-line', disabled: !canQuote(m, pending), run: () => quote(m, pending) })
  items.push({
    id: 'branch',
    label: '分支回复',
    icon: 'ri-chat-3-line',
    disabled: !canBranchMessage(m, pending) || busy.value,
    run: () => openBranchDrawer(m, pending),
  })
  items.push({
    id: 'select',
    label: '多选',
    icon: 'ri-checkbox-multiple-line',
    disabled: !(seq > 0) || m.recalled || busy.value,
    run: () => enterMultiSelect(seq),
  })
  items.push({
    id: 'ask-ai',
    label: '问 AI',
    icon: 'ri-sparkling-2-line',
    separatorBefore: true,
    disabled: !canAskAi(m, pending) || busy.value,
    run: () => askMessageAi(m, pending, false),
  })
  items.push({
    id: 'ask-ai-recent',
    label: '问 AI（附带近 5 条）',
    icon: 'ri-sparkling-2-fill',
    disabled: !canAskAi(m, pending) || busy.value,
    run: () => askMessageAi(m, pending, true),
  })
  items.push({
    id: 'orca',
    label: '转到 Orca 去实现',
    icon: 'ri-terminal-box-line',
    disabled: !(seq > 0) || m.recalled || busy.value,
    run: () => openOrcaHandoff([{ ...m, seq }]),
  })
  const ownTodo = seq > 0 ? ownConversionForMessage(seq, 'todo') : undefined
  const ownNote = seq > 0 ? ownConversionForMessage(seq, 'note') : undefined
  items.push({
    id: 'task',
    label: ownTodo ? '取消待办' : '转任务',
    icon: ownTodo ? 'ri-checkbox-circle-fill' : 'ri-task-line',
    disabled: !(seq > 0) || busy.value || isConversionBusy(seq, 'todo'),
    run: () => toggleTodo({ ...m, seq }),
  })
  if (canSaveToNote(m, pending)) {
    items.push({
      id: 'note',
      label: ownNote ? '取消小记' : '转小记',
      icon: ownNote ? 'ri-sticky-note-fill' : 'ri-sticky-note-line',
      disabled: !(seq > 0) || busy.value || isConversionBusy(seq, 'note'),
      run: () => toggleNote({ ...m, seq }),
    })
  }
  if (mine(m)) {
    const canEdit = canEditMessage(m, pending)
    if (canEdit) {
      items.push({ id: 'edit', label: '编辑消息', icon: 'ri-edit-line', separatorBefore: true, disabled: !!editing.value || !seq, run: () => beginMessageEdit({ ...m, seq }) })
    }
    items.push({ id: 'recall', label: '撤回消息', icon: 'ri-arrow-go-back-line', danger: true, separatorBefore: !canEdit, disabled: seq ? busy.value : false, run: () => recallMessage({ ...m, seq }, pending) })
  }
  if (canDeleteMessage(m, pending)) {
    items.push({
      id: 'delete',
      label: '删除',
      icon: 'ri-delete-bin-line',
      danger: true,
      separatorBefore: true,
      disabled: !(seq > 0) || busy.value,
      run: () => confirmDeleteMessages([{ ...m, seq }]),
    })
  }
  const anchor = event.type !== 'contextmenu' && event.currentTarget instanceof HTMLElement ? event.currentTarget : undefined
  closeReactions()
  trackMessageMenuOpen(pending ? pending.draft.nonce : m.seq)
  const wrappedItems = items.map((item) => ({
    ...item,
    run: () => {
      clearContextMenuState()
      return item.run()
    },
  }))
  void messageMenu.value?.openAt(event, '消息', wrappedItems, anchor, { hideHeader: true })
}
const chosen = computed(() =>
  rows.value
    .filter((m) => selected.value.includes(m.seq) && !m.recalled && m.seq > 0 && m.body)
    .sort((a, b) => a.seq - b.seq),
)
const chosenForAction = computed(() =>
  rows.value
    .filter((m) => selected.value.includes(m.seq) && !m.recalled && m.seq > 0 && canSaveToNote(m))
    .sort((a, b) => a.seq - b.seq),
)
const chosenForExport = computed(() => chosenForAction.value)
const splitTodoOverLimit = computed(() => chosenForAction.value.length > MAX_SPLIT_TODO_MESSAGES)
const canSplitToTodo = computed(
  () => chosenForAction.value.length > 0 && !splitTodoOverLimit.value,
)
const todoSplitMenuOpen = ref(false)
const todoSplitAnchor = ref<HTMLButtonElement>()
const chooseMoreMenuOpen = ref(false)
const chooseMoreAnchor = ref<HTMLButtonElement>()
const chosenForDelete = computed(() =>
  rows.value
    .filter((m) => selected.value.includes(m.seq) && canDeleteMessage(m))
    .sort((a, b) => a.seq - b.seq),
)
const multiAction = ref<'note' | 'todo' | 'delete' | null>(null)
function normalizeActionMessages(messages: im.Message[]): im.Message[] {
  const seen = new Set<number>()
  const valid: im.Message[] = []
  for (const m of messages) {
    if (m.recalled || m.seq <= 0 || seen.has(m.seq)) continue
    seen.add(m.seq)
    valid.push(m)
  }
  return valid.sort((a, b) => a.seq - b.seq)
}
const orcaPayload = ref<ChatOrcaHandoffPayload>()
const orcaExistingRecord = ref<OrcaLocalRecord | null>(null)
const orcaSharedConversions = ref<im.MessageConversion[]>([])
const lastAnchorSeq = ref<number | null>(null)
const dragSweeping = ref(false)
let dragSweep:
  | {
      startSeq: number
      baseSelected: number[]
      targetChecked: boolean
      lastSeq: number
      moved: boolean
      warnedLimit: boolean
    }
  | null = null
let suppressNextChooseClick = false
const multiSelectItems = computed<MultiSelectItem[]>(() =>
  timeline.value
    .filter((item) => !item.pending && item.message.seq > 0)
    .map((item) => ({
      seq: item.message.seq,
      selectable: !isOrcaTwinNotice(item.message),
    })),
)
function multiSelectLimitToast() {
  toast(`单次最多选择 ${MAX_MULTI_SELECT_MESSAGES} 条消息`, 'ri-information-line')
}
function rangeHintFor(seq: number) {
  return choosing.value ? rangeSelectHint(selected.value, seq, lastAnchorSeq.value) : null
}
function selectToHere(targetSeq: number) {
  if (!choosing.value || !(targetSeq > 0)) return
  const res = applySelectToHere(
    multiSelectItems.value,
    selected.value,
    targetSeq,
    lastAnchorSeq.value,
    MAX_MULTI_SELECT_MESSAGES,
  )
  selected.value = res.next
  lastAnchorSeq.value = targetSeq
  if (res.truncated) multiSelectLimitToast()
}
function enterMultiSelect(initialSeq?: number) {
  messageMenu.value?.close()
  closeReactions()
  choosing.value = true
  selected.value = initialSeq && initialSeq > 0 ? [initialSeq] : []
  lastAnchorSeq.value = initialSeq && initialSeq > 0 ? initialSeq : null
}
function exitMultiSelect() {
  stopCheckboxDrag()
  todoSplitMenuOpen.value = false
  chooseMoreMenuOpen.value = false
  choosing.value = false
  selected.value = []
  lastAnchorSeq.value = null
}
function toggleTodoSplitMenu() {
  if (!chosenForAction.value.length || busy.value) return
  chooseMoreMenuOpen.value = false
  todoSplitMenuOpen.value = !todoSplitMenuOpen.value
}
function toggleChooseMoreMenu() {
  if (busy.value) return
  todoSplitMenuOpen.value = false
  chooseMoreMenuOpen.value = !chooseMoreMenuOpen.value
}
function runMergeToTodoFromMenu() {
  todoSplitMenuOpen.value = false
  void toInbox(chosenForAction.value)
}
function runSplitToTodoFromMenu() {
  todoSplitMenuOpen.value = false
  void toInboxSplit(chosenForAction.value)
}
function runAiOrganizeFromMenu() {
  chooseMoreMenuOpen.value = false
  void prepare()
}
function runDeleteFromMenu() {
  chooseMoreMenuOpen.value = false
  if (chosenForDelete.value.length) confirmDeleteMessages(chosenForDelete.value)
}
async function copySelectedMinutes() {
  if (busy.value) return
  const result = formatMultiSelectMinutes(chosenForExport.value, {
    attachmentsFor: messageAttachmentsFor,
  })
  if (!result.count || !result.text) {
    toast('当前所选消息没有可复制的内容', 'ri-information-line')
    return
  }
  const ok = await copyToClipboard(result.text)
  toast(
    ok ? `已复制 ${result.count} 条纯文本纪要` : '复制失败，请手动选中复制',
    ok ? 'ri-file-copy-line' : 'ri-error-warning-line',
  )
}
function canDismissMultiSelect() {
  return (
    choosing.value &&
    !busy.value &&
    !imeComposing &&
    !orcaPayload.value &&
    !confirmation.value &&
    !activeConfirm.value &&
    !previewSource.value &&
    !editing.value &&
    !urgentOpen.value &&
    !todoSplitMenuOpen.value &&
    !chooseMoreMenuOpen.value
  )
}
const multiSelectOverlay = useOverlayDismiss(
  () => Boolean(props.visible && choosing.value),
  () => {
    if (!canDismissMultiSelect()) return
    exitMultiSelect()
  },
)
function onMessageRowClick(event: MouseEvent, m: im.Message, pending?: Outgoing) {
  if (!choosing.value || pending || isOrcaTwinNotice(m) || !(m.seq > 0)) return
  if (suppressNextChooseClick) {
    suppressNextChooseClick = false
    return
  }
  if (event.shiftKey) {
    window.getSelection?.()?.removeAllRanges?.()
    const res = applyShiftClickSelect(
      multiSelectItems.value,
      selected.value,
      lastAnchorSeq.value,
      m.seq,
      MAX_MULTI_SELECT_MESSAGES,
    )
    selected.value = res.next
    lastAnchorSeq.value = m.seq
    if (res.truncated) multiSelectLimitToast()
    return
  }
  toggle(m.seq)
}
function onCheckboxClick(event: MouseEvent, seq: number) {
  if (suppressNextChooseClick) {
    suppressNextChooseClick = false
    return
  }
  if (event.shiftKey) {
    window.getSelection?.()?.removeAllRanges?.()
    const res = applyShiftClickSelect(
      multiSelectItems.value,
      selected.value,
      lastAnchorSeq.value,
      seq,
      MAX_MULTI_SELECT_MESSAGES,
    )
    selected.value = res.next
    lastAnchorSeq.value = seq
    if (res.truncated) multiSelectLimitToast()
    return
  }
  toggle(seq)
}
function seqAtClientY(clientX: number, clientY: number): number | null {
  if (typeof document.elementsFromPoint === 'function') {
    for (const el of document.elementsFromPoint(clientX, clientY)) {
      const article = el.closest<HTMLElement>('article.im-message-choosing[data-seq]')
      if (article) {
        const seq = Number(article.dataset.seq)
        if (seq > 0) return seq
      }
    }
  }
  const el = stream.value
  if (!el) return null
  for (const article of el.querySelectorAll<HTMLElement>('article.im-message-choosing[data-seq]')) {
    const rect = article.getBoundingClientRect()
    if (rect.height > 0 && clientY >= rect.top && clientY <= rect.bottom) {
      const seq = Number(article.dataset.seq)
      if (seq > 0) return seq
    }
  }
  return null
}
function onCheckboxDragMove(event: PointerEvent) {
  if (!dragSweep) return
  const hitSeq = seqAtClientY(event.clientX, event.clientY)
  if (!hitSeq || hitSeq === dragSweep.lastSeq) return
  dragSweep.moved = true
  dragSweep.lastSeq = hitSeq
  const res = computeDragSweepSelection(
    multiSelectItems.value,
    dragSweep.baseSelected,
    dragSweep.startSeq,
    hitSeq,
    dragSweep.targetChecked,
    MAX_MULTI_SELECT_MESSAGES,
  )
  selected.value = res.next
  lastAnchorSeq.value = hitSeq
  if (res.truncated && !dragSweep.warnedLimit) {
    dragSweep.warnedLimit = true
    multiSelectLimitToast()
  }
}
function stopCheckboxDrag() {
  if (!dragSweep) return
  dragSweep = null
  dragSweeping.value = false
  suppressNextChooseClick = true
  window.setTimeout(() => {
    suppressNextChooseClick = false
  }, 0)
  window.removeEventListener('pointermove', onCheckboxDragMove)
  window.removeEventListener('pointerup', stopCheckboxDrag)
  window.removeEventListener('pointercancel', stopCheckboxDrag)
  window.removeEventListener('blur', stopCheckboxDrag)
}
function startCheckboxDrag(event: PointerEvent, seq: number) {
  if (!choosing.value || event.button !== 0 || event.shiftKey || !(seq > 0)) return
  event.preventDefault()
  const baseSelected = [...selected.value]
  const targetChecked = !baseSelected.includes(seq)
  const initial = computeDragSweepSelection(
    multiSelectItems.value,
    baseSelected,
    seq,
    seq,
    targetChecked,
    MAX_MULTI_SELECT_MESSAGES,
  )
  selected.value = initial.next
  lastAnchorSeq.value = seq
  dragSweep = {
    startSeq: seq,
    baseSelected,
    targetChecked,
    lastSeq: seq,
    moved: false,
    warnedLimit: initial.truncated,
  }
  if (initial.truncated) multiSelectLimitToast()
  dragSweeping.value = true
  window.addEventListener('pointermove', onCheckboxDragMove)
  window.addEventListener('pointerup', stopCheckboxDrag)
  window.addEventListener('pointercancel', stopCheckboxDrag)
  window.addEventListener('blur', stopCheckboxDrag)
}
function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  return Boolean(
    target.isContentEditable ||
    target.closest('input, textarea, select, [contenteditable="true"], [role="textbox"]'),
  )
}
function onWindowKeydown(event: KeyboardEvent) {
  if (
    event.key === 'Escape' &&
    !event.defaultPrevented &&
    !event.isComposing &&
    event.keyCode !== 229 &&
    multiSelectOverlay.isTopmost() &&
    canDismissMultiSelect()
  ) {
    event.preventDefault()
    exitMultiSelect()
    return
  }
  if (
    !props.visible ||
    choosing.value ||
    event.isComposing ||
    event.keyCode === 229 ||
    imeComposing ||
    event.ctrlKey ||
    event.metaKey ||
    event.altKey ||
    isEditableTarget(event.target) ||
    reactionAnchor.value ||
    contextMenuSeq.value !== null ||
    orcaPayload.value ||
    confirmation.value ||
    activeConfirm.value ||
    previewSource.value ||
    editing.value ||
    urgentOpen.value
  ) {
    return
  }
  const key = event.key.toLowerCase()
  if (!['r', 't', 'f', 'a'].includes(key)) return
  const activeKey = hoveredRowKey.value || focusedRowKey.value
  let item = activeKey ? timeline.value.find((entry) => entry.key === activeKey) : undefined
  if (!item && document.activeElement instanceof HTMLElement) {
    const row = document.activeElement.closest<HTMLElement>('article[data-seq]')
    const seq = Number(row?.dataset.seq)
    if (seq > 0) item = timeline.value.find((entry) => !entry.pending && entry.message.seq === seq)
  }
  if (!item || item.message.recalled || isFailedPending(item.pending) || isOrcaTwinNotice(item.message)) return
  if (key === 'r') {
    const rowEl = item.message.seq > 0
      ? stream.value?.querySelector<HTMLElement>(`article[data-seq="${item.message.seq}"]`)
      : activeMessageRow
    const anchor = rowEl?.querySelector<HTMLElement>('.im-ht-more-reactions')
    if (anchor) {
      event.preventDefault()
      openReactions({ currentTarget: anchor } as unknown as Event, item.message, item.pending)
      void nextTick(() => documentFocusReaction())
    }
  } else if (key === 't' && canQuote(item.message, item.pending)) {
    event.preventDefault()
    quote(item.message, item.pending)
  } else if (key === 'f' && item.message.body) {
    event.preventDefault()
    startForward(item.message)
  } else if (key === 'a' && item.message.seq > 0 && !busy.value && !isConversionBusy(item.message.seq, 'todo')) {
    event.preventDefault()
    void toggleTodo(item.message)
  }
}
function openOrcaHandoff(messages: im.Message[]) {
  if (messages.length > MAX_ORCA_SELECT_MESSAGES) {
    toast(`单次最多选择 ${MAX_ORCA_SELECT_MESSAGES} 条消息`, 'ri-information-line')
    return
  }
  const payload = extractChatOrcaPayload({
    room: props.room,
    roomTitle: props.title,
    messages,
    pageAttachments: pageAttachments.value,
    allRows: rows.value,
  })
  if (!payload.seqs.length) return
  const records = loadOrcaLocalRecords(me, id)
  const latest = payload.seqs
    .map((seq) => records[String(seq)])
    .filter((entry): entry is OrcaLocalRecord => Boolean(entry))
    .sort((a, b) => b.sentAt - a.sentAt)[0]
  orcaExistingRecord.value = latest ?? null
  orcaSharedConversions.value = payload.seqs.flatMap((seq) =>
    (conversionsBySeq.value.get(seq) ?? []).filter(
      (item) => item.kind === 'orca' && item.status !== 'revoked',
    ),
  )
  orcaPayload.value = payload
}
function onOrcaSent(result: OrcaSendResult) {
  const payload = orcaPayload.value
  orcaPayload.value = undefined
  orcaExistingRecord.value = null
  orcaSharedConversions.value = []
  if (!payload) return
  exitMultiSelect()
  const botId = result.botId || ''
  const botName = result.botName || 'Orca'
  const targetId = sanitizeOrcaTargetId(result.handoffId)
  const label = sanitizeOrcaDisplayLabel(botName)
  saveOrcaLocalRecord(me, id, payload.seqs, {
    botId,
    botName,
    chatId: result.chatId ?? undefined,
    handoffId: targetId,
    mode: result.mode ?? 'home',
    sentAt: Date.now(),
  })
  store.stageOptimisticConversions(props.room, payload.seqs, {
    kind: 'orca',
    targetId,
    creatorId: me,
    creatorName: session.account?.member.name || '我',
    status: 'succeeded',
    targetTitle: null,
    targetStatus: null,
    targetRoute: null,
    meta: { label },
  })
  void store.syncOrcaConversion(props.room, payload.seqs, targetId, botName, 'succeeded').then((res) => {
    if (res.degraded) {
      serverSupportsConversions = false
      return
    }
    if (res.synced) serverSupportsConversions = true
  })
  toast(`已转交 ${botName}`, 'ri-checkbox-circle-line', {
    duration: 6000,
    action: botId
      ? {
          label: '在 Orca 中打开',
          run: () => {
            void window.waoOrcaBridge?.openBot({
              botId,
              botName,
              chatId: result.chatId ?? undefined,
            })
          },
        }
      : undefined,
  })
}
function onOrcaDispatched(result: CreateOrcaDispatchResponse) {
  const payload = orcaPayload.value
  orcaPayload.value = undefined
  orcaExistingRecord.value = null
  orcaSharedConversions.value = []
  exitMultiSelect()
  const seqs = result.dispatch.seqs?.length ? result.dispatch.seqs : payload?.seqs ?? []
  const botName = result.dispatch.botName || 'Orca'
  saveOrcaLocalRecord(me, id, seqs, {
    botId: result.dispatch.botId,
    botName,
    handoffId: sanitizeOrcaTargetId(result.dispatch.id),
    mode: result.dispatch.mode,
    sentAt: Date.now(),
  })
  serverSupportsConversions = true
  if (result.conversions?.length) {
    store.applyRoomConversions(id, seqs, result.conversions)
  } else if (seqs.length) {
    void store.refreshRoomConversions(id, seqs)
  }
  if (seqs.length) void store.notifyPeerConversionsChanged(id, seqs)
  toast(`已排队发往「${botName}」`, 'ri-checkbox-circle-line', { duration: 5000 })
}
function onOrcaCancelled(seqs: number[]) {
  if (seqs.length) {
    void store.refreshRoomConversions(id, seqs)
    void store.notifyPeerConversionsChanged(id, seqs)
  }
  toast('已取消排队', 'ri-checkbox-circle-line')
}
function onOrcaReceiptUpdated(updated: im.MessageConversion) {
  pageConversions.value = pageConversions.value.some((item) => item.id === updated.id)
    ? pageConversions.value.map((item) => (item.id === updated.id ? updated : item))
    : [...pageConversions.value, updated]
  const orcaSeqs = [
    ...new Set([
      updated.seq,
      ...pageConversions.value.filter((item) => item.kind === 'orca').map((item) => item.seq),
    ]),
  ]
  if (orcaSeqs.length) {
    void store.refreshRoomConversions(id, orcaSeqs)
    void store.notifyPeerConversionsChanged(id, orcaSeqs)
  }
  toast('已标记 Orca 已完成', 'ri-checkbox-circle-line')
}
const reporting = (e: unknown) => (e instanceof Error ? e.message : '网络不可用，请稍后重试')
async function beginMessageEdit(message: im.Message) {
  if (editing.value) return
  closeReactions()
  const key = `${draftKey}.edit.${message.seq}`
  const initialHtml = buildEditableRichHtml(message)
  editImages.value = new Map()
  editImageOrder.value = orderedDraftImageIds(initialHtml)
  editText.value = message.body
  editInitialHtml.value = initialHtml
  editHtml.value = initialHtml
  editError.value = ''
  try {
    const draft = JSON.parse(sessionStorage.getItem(key) || 'null')
    if (Number.isSafeInteger(draft?.revision) && typeof draft.text === 'string') {
      message = { ...message, revision: draft.revision }
      if (typeof draft.html === 'string' && draftAttachmentKeys(draft.html).size && typeof indexedDB !== 'undefined') {
        const files = await accessAttachmentDraft(key).catch(() => [])
        if (!active() || editing.value) return
        editImages.value = new Map(files.map(entry => [entry.key, entry.file]))
      }
      editText.value = draft.text
      if (typeof draft.html === 'string') {
        editHtml.value = draft.html
      } else {
        const initialIndices = savedImageIndices(initialHtml)
        editHtml.value = initialIndices.length
          ? plainTextToHtml(draft.text) + initialIndices.map(idx => `<p><span data-chat-attachment="${idx}"></span></p>`).join('')
          : undefined
      }
    }
  } catch { /* A damaged local draft does not prevent editing the original. */ }
  editing.value = message
  await nextTick()
  stream.value?.querySelector('.im-inline-editor')?.scrollIntoView({ block: 'nearest' })
}
function changeMessageEdit(text: string, html?: string) {
  if (!editing.value) return
  const previous = editKeys.value
  editText.value = text
  editHtml.value = html
  editError.value = ''
  const key = `${draftKey}.edit.${editing.value.seq}`
  if (previous.size !== editKeys.value.size || [...previous].some(k => !editKeys.value.has(k))) {
    const entries: StoredAttachmentDraft[] = []
    for (const k of editKeys.value) {
      const file = editImages.value.get(k)
      if (file) entries.push({ key: k, file, inline: true })
    }
    const message = editing.value
    void accessAttachmentDraft(key, entries).catch(() => {
      if (editing.value === message && entries.length) editError.value = '图片草稿未能写入本机，请先保存再离开。'
    })
  }
  try {
    if (editChanged.value) sessionStorage.setItem(key, JSON.stringify({ text, html, revision: editing.value.revision }))
    else sessionStorage.removeItem(key)
  } catch {
    editError.value = '修改仅保留在当前会话，请保存后再离开。'
  }
}
async function finishMessageEdit() {
  const seq = editing.value?.seq
  try { if (seq !== undefined) sessionStorage.removeItem(`${draftKey}.edit.${seq}`) }
  catch { /* The message change or cancellation still takes effect. */ }
  if (seq !== undefined && typeof indexedDB !== 'undefined')
    void accessAttachmentDraft(`${draftKey}.edit.${seq}`, []).catch(() => {})
  editImages.value = new Map()
  editImageOrder.value = []
  editInitialHtml.value = undefined
  editing.value = undefined
  editError.value = ''
  await nextTick()
  stream.value?.querySelector<HTMLElement>(`[data-seq="${seq}"] .im-bubble`)?.focus({ preventScroll: true })
}
async function saveMessageEdit() {
  const message = editing.value
  if (!message || !canSaveEdit.value || editSaving.value) return
  const removed = [...removedOriginals.value]
  const maxKnownIdx = messageAttachmentsFor(message).reduce((max, item) => Math.max(max, item.idx), -1)
  const first = Math.max(message.nextAttachmentIdx ?? 0, maxKnownIdx + 1)
  const orderedNewKeys = editImageOrder.value.filter((item) => !item.startsWith('saved:'))
  const { html, files } = editKeys.value.size
    ? serializeRichAttachments(editHtml.value || '', editImages.value, [], first, orderedNewKeys)
    : { html: editHtml.value, files: [] }
  const survivingIndices = [
    ...keptImages.value,
    ...files.map((_, i) => first + i),
  ].sort((a, b) => a - b)
  const indexToNumber = new Map(survivingIndices.map((idx, i) => [idx, i + 1]))
  const text =
    html && survivingIndices.length > 0
      ? buildPlainBodyWithImagePlaceholders(html, indexToNumber)
      : editText.value.trim()
  const nextIdx = Math.max(message.nextAttachmentIdx ?? 0, first + files.length)
  editSaving.value = true
  editError.value = ''
  try {
    await im.change(id, message, text, false, html, files, removed)
    if (!active()) return
    removed.forEach(idx => store.evictMessageImage(id, message.seq, idx))
    files.forEach((file, i) => store.seedChatImage(im.fileUrl(id, message.seq, first + i), file))
    if (rows.value.some(row => row.seq === message.seq && row.revision === message.revision)) {
      let nextAttachments = pageAttachments.value
      if (removed.length) {
        const removedSet = new Set(removed)
        nextAttachments = nextAttachments.filter(file => !(file.seq === message.seq && removedSet.has(file.idx)))
      }
      const addedAttachments: im.MessageAttachment[] = []
      files.forEach((file, i) => {
        if (first + i > 0) addedAttachments.push({ seq: message.seq, idx: first + i, fileName: file.name, mediaType: file.type })
      })
      if (addedAttachments.length) {
        nextAttachments = [...nextAttachments, ...addedAttachments]
      }
      if (nextAttachments !== pageAttachments.value) pageAttachments.value = nextAttachments
    }
    const primary = removed.includes(0) && first > 0
      ? { fileName: null, mediaType: null }
      : !first && files[0]
        ? { fileName: files[0].name, mediaType: files[0].type }
        : {}
    rows.value = rows.value.map(row => row.seq === message.seq && row.revision === message.revision
      ? { ...row, ...primary, body: text, richBody: html, nextAttachmentIdx: nextIdx, revision: row.revision + 1 }
      : row)
    await Promise.allSettled([finishMessageEdit(), store.refresh(), reload()])
  } catch (error) {
    if (active()) editError.value = reporting(error)
  } finally {
    editSaving.value = false
  }
}
const DRAFT_PERSIST_DEBOUNCE_MS = 300
let persistTimer: ReturnType<typeof setTimeout> | undefined
let persistDirty = false
let suppressNextEmptyPersist = false
function persist() {
  if (persistTimer !== undefined) {
    clearTimeout(persistTimer)
    persistTimer = undefined
  }
  persistDirty = false
  try {
    if (draft.value || reply.value || subject.value || richBody.value)
      sessionStorage.setItem(
        draftKey,
        JSON.stringify({
          body: draft.value,
          subject: subject.value,
          richBody: richBody.value,
          reply: reply.value,
          nonce: ensureDraftNonce(),
        }),
      )
    else sessionStorage.removeItem(draftKey)
    return true
  } catch {
    failure.value = '草稿仅保留在当前页面'
    return false
  }
}
function flushPersist() {
  if (persistTimer !== undefined) {
    clearTimeout(persistTimer)
    persistTimer = undefined
  }
  if (!persistDirty) return
  persist()
}
function schedulePersist() {
  persistDirty = true
  if (persistTimer !== undefined) clearTimeout(persistTimer)
  persistTimer = setTimeout(() => {
    persistTimer = undefined
    if (!alive) return
    persist()
  }, DRAFT_PERSIST_DEBOUNCE_MS)
}
try {
  const d = JSON.parse(sessionStorage.getItem(draftKey) || 'null')
  if (d) {
    draft.value = d.body
    subject.value = d.subject || ''
    richBody.value = d.richBody || ''
    formatted.value = !!richBody.value || !!subject.value
    reply.value = d.reply
    draftNonce = d.nonce || crypto.randomUUID()
  }
} catch {
  /* 忽略损坏的草稿 */
}
watch(
  [draft, reply, attachments, richBody, subject],
  () => {
    draftNonce = ''
    if (
      suppressNextEmptyPersist &&
      !draft.value &&
      !reply.value &&
      !attachments.value.length &&
      !richBody.value &&
      !subject.value
    ) {
      suppressNextEmptyPersist = false
      return
    }
    suppressNextEmptyPersist = false
    schedulePersist()
  },
)
watch(() => props.room.id, flushPersist)
const roomTypers = computed(() => (isSelfChat.value ? [] : store.typingForRoom(id)))
const headerTypingText = computed(() =>
  formatTypingText(roomTypers.value, { direct: props.room.direct, placement: 'header' }),
)
const windowFocused = ref(typeof document === 'undefined' ? true : document.hasFocus())
const typingSender = createTypingSender({
  enabled: () =>
    alive &&
    !isSelfChat.value &&
    props.visible &&
    (typeof document === 'undefined' || !document.hidden),
  send: (typing, opts) => im.sendTyping(id, typing, opts),
})
const nativeTypingPoller = createNativeTypingPoller({
  enabled: () =>
    alive &&
    isNativeChatProtocol() &&
    !isSelfChat.value &&
    props.visible &&
    windowFocused.value &&
    (typeof document === 'undefined' || !document.hidden),
  fetch: async () => (await im.fetchRoomTyping(id)).typers,
  onResult: (typers) => {
    store.applyRoomTypingSnapshot(id, typers)
  },
})
watch(
  [draft, subject],
  ([nextDraft, nextSubject], [prevDraft, prevSubject]) => {
    if (nextDraft === prevDraft && nextSubject === prevSubject) return
    const hasText = Boolean(nextDraft.trim() || nextSubject.trim())
    typingSender.onDraftChanged(hasText)
  },
)
watch(
  () => props.visible,
  (visible) => {
    if (!visible) typingSender.stop()
    nativeTypingPoller.sync()
  },
)
let maxSeenMessageSeq = rows.value.reduce((max, item) => Math.max(max, item.seq), props.room.joinedSeq)
watch(
  rows,
  (list) => {
    let nextMax = maxSeenMessageSeq
    for (const msg of list) {
      if (msg.seq > maxSeenMessageSeq) {
        if (msg.seq > nextMax) nextMax = msg.seq
        if (msg.senderId && msg.senderId !== me) {
          store.clearMemberTyping(id, msg.senderId)
        }
      }
    }
    maxSeenMessageSeq = nextMax
  },
)
function stopTypingBeforeUnload() {
  flushPersist()
  typingSender.stop({ keepalive: true })
}
let attachmentsTouched = false
let restoringAttachments = false
const attachmentDraftIssue = ref('')
if (typeof indexedDB !== 'undefined') {
  void accessAttachmentDraft(draftKey).then(entries => {
    if (!active() || attachmentsTouched || !entries.length) return
    restoringAttachments = true
    attachments.value = entries
    entries.forEach((entry) => {
      if (entry.inline) draftFilePool.set(entry.key, entry.file)
    })
    syncDraftOrderHints()
    restoringAttachments = false
    attachmentImageVersion.value++
  }).catch(() => {
    if (active() && !attachmentsTouched) attachmentDraftIssue.value = '暂时无法恢复附件草稿'
  })
  watch(attachments, entries => {
    if (restoringAttachments) return
    attachmentsTouched = true
    if (!entries.length) attachmentDraftIssue.value = ''
    void accessAttachmentDraft(draftKey, entries).then(() => {
      if (active() && entries === attachments.value) attachmentDraftIssue.value = ''
    }).catch(() => {
      if (active() && entries === attachments.value && entries.length) {
        attachmentDraftIssue.value = '附件草稿未能保存，请先发送再离开'
      }
    })
  }, { flush: 'sync' })
}
useSaveBeforeRefresh(async () => {
  if (recording.value || waiting.value || outgoing.value.some(entry => entry.status !== 'confirmed'))
    throw new Error('请先完成录音或处理待发送消息，再刷新')
  if (editChanged.value || editSaving.value ||
      (editingTitle.value && titleDraft.value !== props.title) || savingTitle.value)
    throw new Error('请先保存聊天中的修改，再刷新')
  if (!persist()) throw new Error('聊天草稿无法保存到本机')
  if (attachmentsTouched || attachments.value.length) {
    if (typeof indexedDB === 'undefined') throw new Error('附件草稿无法保存到本机')
    await accessAttachmentDraft(draftKey, attachments.value)
  }
})
let pinnedTop: number | undefined
let lastStreamClientHeight: number | undefined
let lastStreamScrollHeight: number | undefined
let lastStreamScrollTop: number | undefined
const TOUCH_COAST_GUARD_MS = 380
const TOUCH_COAST_EXTEND_MS = 220
let touchGestureActive = false
let touchLastClientY: number | undefined
let touchCoastUntil = 0
let followLatestRaf = 0
let followLatestQueued = false
let followLatestMicroQueued = false
let layoutBottomGuard = false
let layoutBottomGuardToken = 0
let layoutBottomGuardRaf: number | undefined
let pendingBottomRestore = false
let bottomSettlePending = false
let pendingBottomSettleToken = 0
let bottomSettleRaf1: number | undefined
let bottomSettleRaf2: number | undefined
interface PendingAnchorRestore {
  seq: number
  offsetTop: number
  scrollTop: number
  pageEnd?: number
}
let pendingAnchor: PendingAnchorRestore | undefined = initialAnchorViewport
  ? {
      seq: initialAnchorViewport.seq,
      offsetTop: initialAnchorViewport.offsetTop,
      scrollTop: initialAnchorViewport.scrollTop,
      pageEnd: initialAnchorViewport.pageEnd,
    }
  : undefined
let viewportRestoreToken = 0
let applyingViewportRestore = false
const MAX_VIEWPORT_SNAPSHOT_MESSAGES = 240

function hasUsableStreamLayout(el: HTMLElement | undefined): el is HTMLElement {
  return Boolean(el && el.clientHeight > 0 && el.scrollHeight > 0 && el.getClientRects().length > 0)
}

function isTouchScrollProtected(): boolean {
  return touchGestureActive || Date.now() < touchCoastUntil
}

function clearTouchScrollProtection() {
  touchGestureActive = false
  touchLastClientY = undefined
  touchCoastUntil = 0
}

function cancelScheduledFollowLatest() {
  followLatestQueued = false
  followLatestMicroQueued = false
  if (followLatestRaf) {
    cancelAnimationFrame(followLatestRaf)
    followLatestRaf = 0
  }
}

function scheduleMicroFollowLatest() {
  if (!active() || !props.visible || document.hidden || !canFollowBottom()) return
  if (followLatestMicroQueued) return
  followLatestMicroQueued = true
  void nextTick(() => {
    followLatestMicroQueued = false
    if (!active() || !props.visible || document.hidden || !canFollowBottom()) return
    followLatest()
  })
}

function scheduleFollowLatest() {
  if (!active() || !props.visible || document.hidden || !canFollowBottom()) return
  if (typeof requestAnimationFrame !== 'function') {
    followLatest()
    return
  }
  if (followLatestQueued) return
  followLatestQueued = true
  const id = requestAnimationFrame(() => {
    followLatestQueued = false
    followLatestRaf = 0
    if (!active() || !props.visible || document.hidden || !canFollowBottom()) return
    const el = stream.value
    if (!hasUsableStreamLayout(el)) return
    const distanceToBottom = el.scrollHeight - el.scrollTop - el.clientHeight
    if (distanceToBottom > 1 || lastStreamClientHeight !== el.clientHeight) {
      bottom()
      if (sameLogin() && ready.value) {
        store.saveRoomViewport(props.room, { mode: 'bottom' })
      }
    } else {
      pinnedTop = el.scrollTop
      recordStreamGeometry(el)
    }
  })
  if (followLatestQueued) followLatestRaf = id
}

function canFollowBottom(): boolean {
  return (
    !away.value &&
    !hasNewer.value &&
    !editing.value &&
    !pendingAnchor &&
    !props.focusMessage &&
    pageEnd.value === undefined &&
    !older.value &&
    !isTouchScrollProtected()
  )
}

function recordStreamGeometry(el: HTMLElement | undefined) {
  if (!hasUsableStreamLayout(el)) return
  lastStreamClientHeight = el.clientHeight
  lastStreamScrollHeight = el.scrollHeight
  lastStreamScrollTop = el.scrollTop
}

function cancelLayoutBottomGuard() {
  layoutBottomGuard = false
  ++layoutBottomGuardToken
  if (layoutBottomGuardRaf !== undefined) {
    cancelAnimationFrame(layoutBottomGuardRaf)
    layoutBottomGuardRaf = undefined
  }
}

function armLayoutBottomGuard() {
  if (!active() || !props.visible || document.hidden || !canFollowBottom()) return
  const el = stream.value
  if (!hasUsableStreamLayout(el)) return
  if (lastStreamClientHeight === undefined) {
    recordStreamGeometry(el)
  }
  cancelLayoutBottomGuard()
  layoutBottomGuard = true
  const token = ++layoutBottomGuardToken
  const settle = (finish: boolean) => {
    if (!active() || token !== layoutBottomGuardToken) return
    if (!props.visible || document.hidden || !canFollowBottom()) {
      if (finish) cancelLayoutBottomGuard()
      return
    }
    const target = stream.value
    if (hasUsableStreamLayout(target)) {
      const distanceToBottom = target.scrollHeight - target.scrollTop - target.clientHeight
      if (distanceToBottom > 1 || lastStreamClientHeight !== target.clientHeight) {
        bottom()
        if (sameLogin() && ready.value) {
          store.saveRoomViewport(props.room, { mode: 'bottom' })
        }
      } else {
        pinnedTop = target.scrollTop
        recordStreamGeometry(target)
      }
    }
    if (finish) {
      layoutBottomGuard = false
    }
  }
  void nextTick(() => {
    if (!active() || token !== layoutBottomGuardToken) return
    if (typeof requestAnimationFrame !== 'function') {
      settle(true)
      return
    }
    settle(false)
    layoutBottomGuardRaf = requestAnimationFrame(() => {
      layoutBottomGuardRaf = undefined
      settle(true)
    })
  })
}

function captureTopVisibleAnchor(el: HTMLElement): { seq: number; offsetTop: number; scrollTop: number } | undefined {
  const articles = el.querySelectorAll<HTMLElement>('article[data-seq]')
  if (!articles.length) return undefined
  const containerRect = el.getBoundingClientRect()
  const hasRects = containerRect.height > 0
  let chosen: HTMLElement | undefined
  let offsetTop = 0
  if (hasRects) {
    let lo = 0
    let hi = articles.length - 1
    let firstIdx = -1
    while (lo <= hi) {
      const mid = (lo + hi) >> 1
      const item = articles[mid]!
      const rect = item.getBoundingClientRect()
      if (rect.bottom > containerRect.top + 1) {
        firstIdx = mid
        hi = mid - 1
      } else {
        lo = mid + 1
      }
    }
    if (firstIdx >= 0) {
      for (let i = firstIdx; i < articles.length; i++) {
        const item = articles[i]!
        const rect = item.getBoundingClientRect()
        if (rect.height <= 0) continue
        if (rect.bottom > containerRect.top + 1) {
          chosen = item
          offsetTop = Math.round(rect.top - containerRect.top)
          break
        }
      }
    }
  }
  if (!chosen) {
    for (const item of articles) {
      if (item.offsetTop + item.offsetHeight > el.scrollTop + 1) {
        chosen = item
        offsetTop = Math.round(item.offsetTop - el.scrollTop)
        break
      }
    }
  }
  if (!chosen) {
    const ratio = el.scrollHeight > 0 ? Math.min(1, Math.max(0, el.scrollTop / el.scrollHeight)) : 0
    const idx = Math.min(articles.length - 1, Math.floor(ratio * articles.length))
    chosen = articles[idx]
    offsetTop = 0
  }
  const seq = Number(chosen?.dataset.seq)
  if (!Number.isSafeInteger(seq) || seq <= 0) return undefined
  return { seq, offsetTop, scrollTop: Math.max(0, Math.round(el.scrollTop)) }
}

function buildViewportSnapshot(): RoomViewportSnapshot | undefined {
  if (!rows.value.length) return undefined
  let sliceStart = 0
  if (rows.value.length > MAX_VIEWPORT_SNAPSHOT_MESSAGES) {
    const el = stream.value
    const anchor = el ? captureTopVisibleAnchor(el) : undefined
    const anchorIndex = anchor ? rows.value.findIndex((m) => m.seq === anchor.seq) : -1
    if (anchorIndex >= 0) {
      sliceStart = Math.max(
        0,
        Math.min(rows.value.length - MAX_VIEWPORT_SNAPSHOT_MESSAGES, anchorIndex - 60),
      )
    } else {
      sliceStart = rows.value.length - MAX_VIEWPORT_SNAPSHOT_MESSAGES
    }
  }
  const slicedRows = rows.value.slice(sliceStart, sliceStart + MAX_VIEWPORT_SNAPSHOT_MESSAGES)
  const minSeq = slicedRows[0]?.seq ?? 0
  const maxSeq = slicedRows[slicedRows.length - 1]?.seq ?? 0
  const inWindow = (seq: number) => seq >= minSeq && seq <= maxSeq
  const snapshotHasOlder = sliceStart > 0 || hasOlder.value
  const snapshotPageEnd =
    sliceStart + MAX_VIEWPORT_SNAPSHOT_MESSAGES < rows.value.length ? maxSeq : pageEnd.value
  return {
    page: {
      messages: [...slicedRows],
      reactions: reactions.value.filter((r) => inWindow(r.seq)),
      attachments: pageAttachments.value.filter((a) => inWindow(a.seq)),
      conversions: pageConversions.value.filter((c) => inWindow(c.seq)),
      aiAsks: pageAiAsks.value.filter((a) => inWindow(a.answerSeq)),
    },
    hasOlder: snapshotHasOlder,
    pageEnd: snapshotPageEnd,
  }
}

let viewportSaveTimer: ReturnType<typeof setTimeout> | undefined
function clearViewportSaveTimer() {
  if (viewportSaveTimer !== undefined) {
    clearTimeout(viewportSaveTimer)
    viewportSaveTimer = undefined
  }
}
function scheduleSaveCurrentViewport() {
  clearViewportSaveTimer()
  viewportSaveTimer = setTimeout(() => {
    viewportSaveTimer = undefined
    saveCurrentViewport(false)
  }, 150)
}
function saveCurrentViewport(includeSnapshot = false) {
  if (includeSnapshot) clearViewportSaveTimer()
  if (!sameLogin() || !ready.value || applyingViewportRestore || pendingAnchor || pendingBottomRestore) return
  const el = stream.value
  if (!hasUsableStreamLayout(el)) {
    if (includeSnapshot) {
      const existing = store.getRoomViewport(props.room)
      if (existing?.mode === 'anchor' && rows.value.length) {
        store.saveRoomViewport(props.room, {
          mode: 'anchor',
          seq: existing.seq,
          offsetTop: existing.offsetTop,
          scrollTop: existing.scrollTop,
          pageEnd: pageEnd.value ?? existing.pageEnd,
          snapshot: buildViewportSnapshot(),
        })
      }
    }
    return
  }
  if (!away.value && pageEnd.value === undefined) {
    store.saveRoomViewport(props.room, { mode: 'bottom' })
    return
  }
  const distanceToBottom = el.scrollHeight - el.scrollTop - el.clientHeight
  const atBottom = distanceToBottom <= 72 && !hasNewer.value
  if (atBottom) {
    store.saveRoomViewport(props.room, { mode: 'bottom' })
    return
  }
  const anchor = captureTopVisibleAnchor(el)
  if (!anchor) return
  store.saveRoomViewport(props.room, {
    mode: 'anchor',
    seq: anchor.seq,
    offsetTop: anchor.offsetTop,
    scrollTop: anchor.scrollTop,
    pageEnd: pageEnd.value,
    ...(includeSnapshot ? { snapshot: buildViewportSnapshot() } : {}),
  })
}

function cancelPendingBottomSettle() {
  bottomSettlePending = false
  ++pendingBottomSettleToken
  if (bottomSettleRaf1 !== undefined) {
    cancelAnimationFrame(bottomSettleRaf1)
    bottomSettleRaf1 = undefined
  }
  if (bottomSettleRaf2 !== undefined) {
    cancelAnimationFrame(bottomSettleRaf2)
    bottomSettleRaf2 = undefined
  }
}

function scheduleBottomSettle() {
  cancelPendingBottomSettle()
  bottomSettlePending = true
  const token = ++pendingBottomSettleToken
  const trySettle = (finish: boolean) => {
    if (
      !active() ||
      token !== pendingBottomSettleToken ||
      away.value ||
      pendingAnchor ||
      pageEnd.value !== undefined ||
      isTouchScrollProtected()
    ) {
      return
    }
    const el = stream.value
    if (!hasUsableStreamLayout(el)) return
    bottom()
    autoReadVisible()
    if (finish) bottomSettlePending = false
  }
  trySettle(false)
  void nextTick(() => {
    if (!active() || token !== pendingBottomSettleToken) return
    if (typeof requestAnimationFrame !== 'function') {
      trySettle(true)
      return
    }
    trySettle(false)
    bottomSettleRaf1 = requestAnimationFrame(() => {
      bottomSettleRaf1 = undefined
      if (!active() || token !== pendingBottomSettleToken) return
      trySettle(false)
      bottomSettleRaf2 = requestAnimationFrame(() => {
        bottomSettleRaf2 = undefined
        if (!active() || token !== pendingBottomSettleToken) return
        trySettle(true)
      })
    })
  })
}

function cancelPendingAnchorRestore() {
  pendingAnchor = undefined
  ++viewportRestoreToken
}

function applyAnchorScroll(el: HTMLElement, anchor: PendingAnchorRestore): boolean {
  const item = el.querySelector<HTMLElement>(`article[data-seq="${anchor.seq}"]`)
  const maxScroll = Math.max(0, el.scrollHeight - el.clientHeight)
  let targetTop: number | undefined
  if (item) {
    const containerRect = el.getBoundingClientRect()
    const itemRect = item.getBoundingClientRect()
    if (containerRect.height > 0 && itemRect.height > 0) {
      const currentOffset = itemRect.top - containerRect.top
      targetTop = el.scrollTop + (currentOffset - anchor.offsetTop)
    } else if (item.offsetHeight > 0) {
      targetTop = item.offsetTop - anchor.offsetTop
    }
  }
  if (targetTop === undefined) {
    targetTop = anchor.scrollTop
  }
  const clamped =
    el.scrollHeight > 0 && el.clientHeight > 0
      ? Math.max(0, Math.min(maxScroll, Math.round(targetTop)))
      : Math.max(0, Math.round(targetTop))
  applyingViewportRestore = true
  try {
    cancelLayoutBottomGuard()
    pinnedTop = undefined
    el.scrollTop = clamped
    recordStreamGeometry(el)
    if (hasNewer.value) {
      away.value = true
    } else if (el.scrollHeight > 0 && el.clientHeight > 0) {
      away.value = el.scrollHeight - el.scrollTop - el.clientHeight > 72
    } else {
      away.value = true
    }
  } finally {
    queueMicrotask(() => {
      applyingViewportRestore = false
    })
  }
  return Boolean(item)
}

async function restoreSavedViewport(): Promise<boolean> {
  const anchor = pendingAnchor
  if (!anchor || !active() || !props.visible || props.focusMessage) return false
  const token = ++viewportRestoreToken
  if (!rows.value.some((m) => m.seq === anchor.seq)) {
    away.value = true
    const targetEnd =
      anchor.pageEnd ?? Math.min(anchor.seq + 29, Math.max(anchor.seq, props.room.lastSeq))
    if (targetEnd > 0 && targetEnd < props.room.lastSeq) {
      pageEnd.value = targetEnd
    } else if (anchor.pageEnd !== undefined) {
      pageEnd.value = anchor.pageEnd
    }
    await reload({ force: true })
    if (!active() || token !== viewportRestoreToken || pendingAnchor !== anchor) return false
    if (!rows.value.some((m) => m.seq === anchor.seq) && anchor.seq > props.room.joinedSeq) {
      pageEnd.value = Math.min(anchor.seq + 29, Math.max(anchor.seq, props.room.lastSeq))
      await reload({ force: true })
      if (!active() || token !== viewportRestoreToken || pendingAnchor !== anchor) return false
    }
  }
  await nextTick()
  if (!active() || !props.visible || token !== viewportRestoreToken || pendingAnchor !== anchor) return false
  const el = stream.value
  if (!el) return false
  applyAnchorScroll(el, anchor)
  if (hasUsableStreamLayout(el)) {
    pendingAnchor = undefined
  }
  return true
}

function bottom(options?: { force?: boolean }) {
  if (!options?.force && isTouchScrollProtected()) return
  const el = stream.value
  if (el) {
    const usable = el.clientHeight > 0 && el.scrollHeight > 0 && el.getClientRects().length > 0
    if (usable) {
      applyingViewportRestore = true
      try {
        el.scrollTop = el.scrollHeight
        pinnedTop = el.scrollTop
        recordStreamGeometry(el)
      } finally {
        queueMicrotask(() => {
          applyingViewportRestore = false
        })
      }
      pendingBottomRestore = false
    } else {
      el.scrollTop = el.scrollHeight
      pinnedTop = undefined
    }
  }
  away.value = false
  newCount.value = 0
}
function followLatest() {
  if (canFollowBottom()) bottom()
}
const MAX_BOTTOM_ROWS = 180
const TRIMMED_BOTTOM_ROWS = 120
let trimmingBottomRows = false
function trimBottomRowsIfNeeded(): boolean {
  if (
    away.value ||
    hasNewer.value ||
    Boolean(props.focusMessage) ||
    pageEnd.value !== undefined ||
    choosing.value ||
    editing.value ||
    pendingAnchor ||
    advanceTo ||
    older.value ||
    rows.value.length <= MAX_BOTTOM_ROWS
  ) {
    return false
  }
  const keptRows = rows.value.slice(-TRIMMED_BOTTOM_ROWS)
  const minKeptSeq = keptRows[0]?.seq ?? 0
  rows.value = keptRows
  reactions.value = reactions.value.filter((r) => r.seq >= minKeptSeq)
  pageAttachments.value = pageAttachments.value.filter((a) => a.seq >= minKeptSeq)
  pageConversions.value = pageConversions.value.filter((c) => c.seq >= minKeptSeq)
  pageAiAsks.value = pageAiAsks.value.filter((a) => a.answerSeq >= minKeptSeq)
  hasOlder.value = true
  lastRenderedPageSignature = pageContentSignature(
    rows.value,
    reactions.value,
    pageAttachments.value,
    pageConversions.value,
    pageAiAsks.value,
  )
  return true
}
function trimBottomRowsAndKeepBottom(): boolean {
  if (!trimBottomRowsIfNeeded()) return false
  trimmingBottomRows = true
  armLayoutBottomGuard()
  void nextTick(() => {
    try {
      if (active() && canFollowBottom()) bottom()
    } finally {
      queueMicrotask(() => {
        trimmingBottomRows = false
      })
    }
  })
  return true
}
function jumpToBottom() {
  clearTouchScrollProtection()
  cancelPendingAnchorRestore()
  pendingBottomRestore = false
  bottom({ force: true })
  trimBottomRowsAndKeepBottom()
  store.saveRoomViewport(props.room, { mode: 'bottom' })
  autoReadVisible()
  readVisible(true)
  scheduleBottomSettle()
}
const initialUnread = props.room.unread ? (props.room.firstUnreadSeq ?? props.room.readSeq + 1) : 0
// Keep each message independently actionable, even when it shares a sender heading.
function sameLocalDay(aMs: number, bMs: number): boolean {
  const bounds = localDayBounds.value
  if (aMs >= bounds.start && aMs < bounds.end && bMs >= bounds.start && bMs < bounds.end) {
    return true
  }
  const da = new Date(aMs)
  const db = new Date(bMs)
  return (
    da.getFullYear() === db.getFullYear() &&
    da.getMonth() === db.getMonth() &&
    da.getDate() === db.getDate()
  )
}
function closeInTime(previous: number, current: number) {
  return current >= previous && current - previous <= 5 * 60_000 && sameLocalDay(previous, current)
}
const continuations = computed(() => {
  const result = new Set<number>()
  rows.value.forEach((m, index) => {
    const prev = rows.value[index - 1]
    if (!prev || prev.recalled || m.recalled || m.seq !== prev.seq + 1 || m.seq === initialUnread ||
        m.senderId !== prev.senderId) return
    if (closeInTime(Date.parse(prev.createdAt), Date.parse(m.createdAt))) result.add(m.seq)
  })
  return result
})
const outgoingContinues = computed(() => {
  const last = rows.value[rows.value.length - 1]
  let previous = last && mine(last) && !last.recalled ? Date.parse(last.createdAt) : NaN
  return outgoing.value.map(entry => {
    const current = entry.queuedAt ?? NaN
    const continues = closeInTime(previous, current)
    previous = current
    return continues
  })
})
const timeline = computed<ChatTimelineItem[]>(() => {
  const bounds = localDayBounds.value
  const quoteBySeq = new Map(rows.value.map(message => [message.seq, message]))
  return [
    ...rows.value.map(message => ({
      key: message.nonce ? 'send:' + message.nonce : 'seq:' + message.seq,
      message,
      formattedTime: timeFormatter.format(message.createdAt, bounds),
      segments: messageSegments.value.get(message.seq),
      bubbleSegments: messageBubbleSegments.value.get(message.seq),
      continued: continuations.value.has(message.seq),
    })),
    ...outgoing.value.map((entry, index) => {
      const quoted = quoteBySeq.get(entry.draft.reply ?? 0)
      const sentAt = entry.queuedAt === undefined ? undefined : new Date(entry.queuedAt)
      const createdAt = sentAt ? formatChatLocalIso(sentAt) : ''
      const message: im.Message = {
        seq: entry.seq ?? 0,
        senderId: me,
        author: session.account?.member.name || '我',
        body: entry.draft.body,
        richBody: entry.draft.richBody,
        replySeq: entry.draft.reply ?? null,
        quote: quoted ? body(quoted) : null,
        quoteAuthor: quoted?.author,
        quoteFileName: quoted ? (quoted.fileName ?? messageAttachmentsFor(quoted)[0]?.fileName) : undefined,
        quoteMediaType: quoted ? (quoted.mediaType ?? messageAttachmentsFor(quoted)[0]?.mediaType) : undefined,
        quoteFileIdx: quoted ? messageAttachmentsFor(quoted)[0]?.idx : undefined,
        fileName: entry.fileName ?? null,
        mediaType: entry.mediaType ?? null,
        createdAt,
        revision: 0,
        recalled: !!entry.pendingRecall,
        urgent: !!entry.draft.urgentRecipients?.length || !!entry.pendingUrgent?.length,
      }
      return {
        key: 'send:' + entry.draft.nonce,
        message,
        formattedTime: timeFormatter.format(createdAt, bounds),
        segments: outgoingSegments.value.get(entry.draft.nonce),
        bubbleSegments: outgoingBubbleSegments.value.get(entry.draft.nonce),
        continued: outgoingContinues.value[index] ?? false,
        pending: entry,
      }
    }),
  ]
})
const editingSeq = computed<number | null>(() => editing.value?.seq ?? null)
const editErrorMessage = computed(() => editBlocker.value || editError.value)
const waterEffectScope = computed(() => JSON.stringify([account, me, id, props.room.joinedSeq]))
const waterEffectVisible = computed(() =>
  Boolean(props.visible && !expanded.value && !previewSource.value && !urgentOpen.value && !streamCovered.value),
)
function onStreamEditAddImage(key: string, file: File) {
  editImages.value.set(key, file)
}
function onStreamEditReorderImages(order: string[]) {
  editImageOrder.value = order
}
function onStreamEditInvalid(message: string) {
  editError.value = message
}
function onStreamPreviewImage(source: ChatPhoto['source']) {
  previewSource.value = source
}
function onStreamImageLoad() {
  scheduleMicroFollowLatest()
}
function onStreamRetryOutgoing(pending: Outgoing) {
  outbox.retry(pending)
}
function onStreamDiscardOutgoing(pending: Outgoing) {
  outbox.discard(pending)
}
const hoveredBubbleImage = ref<{ key: string; idx: number } | null>(null)
function bubbleHighlightedIdx(timelineKey: string): number | null {
  return hoveredBubbleImage.value?.key === timelineKey ? hoveredBubbleImage.value.idx : null
}
function setBubbleImageHover(timelineKey: string, idx: number | null) {
  if (idx === null) {
    if (hoveredBubbleImage.value?.key === timelineKey) hoveredBubbleImage.value = null
  } else {
    hoveredBubbleImage.value = { key: timelineKey, idx }
  }
}
function previewBubbleAttachment(segments: MessageSegment[] | undefined, idx: number) {
  for (const seg of segments ?? []) {
    if (seg.kind !== 'images') continue
    const found = seg.items.find((item) => item.idx === idx)
    if (found?.source) {
      previewSource.value = found.source
      return
    }
  }
}
const composerPlaceholder = computed(() => '发送给 ' + props.title)
let advanceTo = 0
const pageEnd = ref<number | undefined>(
  initialViewportSnapshot ? initialViewportSnapshot.pageEnd : initialAnchorViewport?.pageEnd,
)
const lastLoaded = computed(() => rows.value[rows.value.length - 1]?.seq ?? 0)
const hasNewer = computed(() => ready.value && lastLoaded.value < props.room.lastSeq)
const canContinueHistory = computed(() => pageEnd.value !== undefined && hasNewer.value)
const previewSource = ref<ChatPhoto['source']>()
const photos = computed(() => {
  const items: ChatPhoto[] = []
  for (const { message, segments, pending } of timeline.value) {
    if (message.recalled || message.taskCommentMention) continue
    for (const segment of segments ?? []) {
      if (segment.kind !== 'images') continue
      for (const { source, fileName, idx } of segment.items) {
        if (!source || (isChatEmoji(fileName) && source !== previewSource.value)) continue
        items.push({ source, fileName, idx, seq: pending ? undefined : message.seq })
      }
    }
  }
  return items
})
watch(() => props.visible && sameLogin() && props.room.id === id, visible => {
  if (!visible) {
    previewSource.value = undefined
    localPreview.value = null
  }
})
async function loadPhotoPage(direction: number) {
  if (!active() || !previewSource.value || older.value) return false
  if (direction < 0) return history()
  const last = lastLoaded.value
  if (canContinueHistory.value || props.room.lastSeq > last + 60) pageEnd.value = last + 60
  await reload()
  return lastLoaded.value > last
}
async function locatePhoto(seq: number, idx: number) {
  previewSource.value = undefined
  await nextTick()
  if (active() && props.visible) await jump(seq, idx)
}
let engaged = false,
  intentUntil = 0,
  readPending = 0,
  writingRead = false
let readTimer: ReturnType<typeof setTimeout> | undefined
const streamCovered = ref(false)
function syncStreamVisibility() { streamCovered.value = drawerCoversStream() }
function drawerCoversStream() {
  if (!drawer.value) return false
  const el = stream.value?.closest('.im')?.querySelector('.im-drawer')
  return el instanceof HTMLElement && getComputedStyle(el).position === 'absolute'
}
function readingSurface(interacting = false) {
  return (
    active() &&
    props.visible &&
    !previewSource.value &&
    ['communication', 'communication-window'].includes(String(router.currentRoute.value.name)) &&
    !document.hidden &&
    (document.hasFocus() || (interacting && window.matchMedia('(pointer: coarse)').matches)) &&
    !drawerCoversStream() &&
    !groupTabActive.value &&
    !expanded.value &&
    !!stream.value?.getClientRects().length
  )
}
function scrollIntent() {
  if (pendingAnchor) cancelPendingAnchorRestore()
  if (pendingBottomRestore) pendingBottomRestore = false
  if (bottomSettlePending) cancelPendingBottomSettle()
  if (layoutBottomGuard) cancelLayoutBottomGuard()
  cancelScheduledFollowLatest()
  if (readingSurface(true)) intentUntil = Date.now() + 2500
}
function onStreamTouchStart(event: TouchEvent) {
  touchGestureActive = true
  touchLastClientY = event.touches?.[0]?.clientY
  touchCoastUntil = 0
  scrollIntent()
}
function onStreamTouchMove(event: TouchEvent) {
  touchGestureActive = true
  const clientY = event.touches?.[0]?.clientY
  if (clientY !== undefined && touchLastClientY !== undefined && clientY - touchLastClientY > 2) {
    pinnedTop = undefined
  }
  if (clientY !== undefined) touchLastClientY = clientY
  scrollIntent()
}
function onStreamTouchEnd() {
  if (!touchGestureActive && touchLastClientY === undefined) return
  touchGestureActive = false
  touchLastClientY = undefined
  touchCoastUntil = Date.now() + TOUCH_COAST_GUARD_MS
}
function resetIntent() {
  engaged = false
  intentUntil = 0
  clearTimeout(readTimer)
}
let activeMessageRow: HTMLElement | undefined
let activeHoverLeft: number | null = null
let cachedHoverRowKey: string | null = null
let cachedHoverRowRect: DOMRect | null = null
let cachedHoverToolbarWidth = 0
let hoverMoveRaf = 0
let hoverMoveQueued = false
let pendingHoverMove: { row: HTMLElement; key: string; clientX: number } | null = null
let lastHoverClientX = Number.NaN
let streamScrolling = false
let streamScrollIdleTimer: ReturnType<typeof setTimeout> | undefined
let placeToolsRaf = 0
let placeToolsQueued = false
let lastPointerClientX = Number.NaN
let lastPointerClientY = Number.NaN
const hoveredRowKey = ref<string | null>(null)
const focusedRowKey = ref<string | null>(null)
const insideTopRowKey = ref<string | null>(null)
const toolbarAnchorRowKey = ref<string | null>(null)
const hoverToolbarLocked = ref(false)
function cancelHoverMoveRaf() {
  hoverMoveQueued = false
  if (hoverMoveRaf) {
    cancelAnimationFrame(hoverMoveRaf)
    hoverMoveRaf = 0
  }
  pendingHoverMove = null
}
function clearHoverGeometryCache() {
  cachedHoverRowKey = null
  cachedHoverRowRect = null
  cachedHoverToolbarWidth = 0
  lastHoverClientX = Number.NaN
  cancelHoverMoveRaf()
}
function clearRowHoverPosition(row: HTMLElement | undefined) {
  if (row) {
    row.style.removeProperty('--im-hover-left')
    row.style.removeProperty('--im-hover-right')
  }
  activeHoverLeft = null
}
function applyRowHoverLeft(row: HTMLElement, left: number) {
  activeHoverLeft = left
  row.style.setProperty('--im-hover-left', `${left}px`)
  row.style.setProperty('--im-hover-right', 'auto')
}
function isToolbarLockedForRow(key: string) {
  return hoverToolbarLocked.value || isReactionOpenForKey(key) || contextMenuSeq.value !== null
}
function measureHoverToolbarWidth(row: HTMLElement): number {
  const toolbar = row.querySelector<HTMLElement>('.im-hover-tools')
  if (!toolbar) return 0
  const width = toolbar.getBoundingClientRect().width || toolbar.offsetWidth
  return width > 0 ? width : 0
}
function applyToolbarAnchorFromCache(row: HTMLElement, key: string, clientX: number) {
  if (cachedHoverRowKey !== key || !cachedHoverRowRect || !(cachedHoverRowRect.width > 0)) {
    cachedHoverRowKey = key
    cachedHoverRowRect = row.getBoundingClientRect()
  }
  const rowRect = cachedHoverRowRect
  if (!(rowRect.width > 0)) return
  if (cachedHoverToolbarWidth <= 0) {
    cachedHoverToolbarWidth = measureHoverToolbarWidth(row)
  }
  lastHoverClientX = clientX
  toolbarAnchorRowKey.value = key
  const left = computeHoverToolbarLeft({
    clientX,
    rowLeft: rowRect.left,
    rowWidth: rowRect.width,
    toolbarWidth: cachedHoverToolbarWidth,
    padding: HOVER_TOOLBAR_EDGE_PADDING,
  })
  if (left !== activeHoverLeft) {
    applyRowHoverLeft(row, left)
  }
}
function updateToolbarAnchorFromClientX(row: HTMLElement, key: string, clientX: number) {
  cachedHoverRowKey = key
  cachedHoverRowRect = row.getBoundingClientRect()
  cachedHoverToolbarWidth = measureHoverToolbarWidth(row)
  applyToolbarAnchorFromCache(row, key, clientX)
  if (cachedHoverToolbarWidth <= 0) {
    // 懒挂载工具栏在首帧挂载完成后再按真实宽度重新夹紧，避免贴右侧溢出
    void nextTick(() => {
      if (
        !alive ||
        activeMessageRow !== row ||
        toolbarAnchorRowKey.value !== key ||
        !row.isConnected ||
        isToolbarLockedForRow(key)
      ) {
        return
      }
      const measured = measureHoverToolbarWidth(row)
      if (!(measured > 0)) return
      cachedHoverToolbarWidth = measured
      const rect = row.getBoundingClientRect()
      if (!(rect.width > 0)) return
      cachedHoverRowKey = key
      cachedHoverRowRect = rect
      const targetX = Number.isFinite(lastHoverClientX) ? lastHoverClientX : clientX
      const nextLeft = computeHoverToolbarLeft({
        clientX: targetX,
        rowLeft: rect.left,
        rowWidth: rect.width,
        toolbarWidth: measured,
        padding: HOVER_TOOLBAR_EDGE_PADDING,
      })
      if (nextLeft !== activeHoverLeft) applyRowHoverLeft(row, nextLeft)
    })
  }
}
function updateToolbarAnchorFromBubble(row: HTMLElement, key: string) {
  const rowRect = row.getBoundingClientRect()
  if (!(rowRect.width > 0)) return
  cachedHoverRowKey = key
  cachedHoverRowRect = rowRect
  const bubble = row.querySelector<HTMLElement>('.im-bubble')
  const bubbleRect = bubble?.getBoundingClientRect()
  const centerClientX =
    bubbleRect && bubbleRect.width > 0
      ? bubbleRect.left + bubbleRect.width / 2
      : rowRect.left + rowRect.width / 2
  updateToolbarAnchorFromClientX(row, key, centerClientX)
}
function updateToolbarInsideTop(row: HTMLElement | undefined, key: string | null) {
  const list = stream.value
  if (!row || !list || !key) return
  const listRect = list.getBoundingClientRect()
  const rowRect = row.getBoundingClientRect()
  cachedHoverRowKey = key
  cachedHoverRowRect = rowRect
  const nearTop = rowRect.height > 0 && listRect.height > 0 && rowRect.top - listRect.top < 26
  if (nearTop) insideTopRowKey.value = key
  else if (insideTopRowKey.value === key) insideTopRowKey.value = null
}
function onMessageRowEnter(event: Event, key: string) {
  if (!(event.currentTarget instanceof HTMLElement)) return
  const clientX =
    event.type !== 'focusin' && 'clientX' in event && typeof (event as MouseEvent).clientX === 'number'
      ? (event as MouseEvent).clientX
      : Number.NaN
  const clientY =
    event.type !== 'focusin' && 'clientY' in event && typeof (event as MouseEvent).clientY === 'number'
      ? (event as MouseEvent).clientY
      : Number.NaN
  if (Number.isFinite(clientX) && Number.isFinite(clientY)) {
    if (
      streamScrolling &&
      Number.isFinite(lastPointerClientX) &&
      Number.isFinite(lastPointerClientY) &&
      Math.abs(clientX - lastPointerClientX) < 2 &&
      Math.abs(clientY - lastPointerClientY) < 2
    ) {
      return
    }
    lastPointerClientX = clientX
    lastPointerClientY = clientY
  }
  const row = event.currentTarget
  const switchedRow = toolbarAnchorRowKey.value !== key
  if (activeMessageRow && activeMessageRow !== row) {
    clearRowHoverPosition(activeMessageRow)
    clearHoverGeometryCache()
  }
  activeMessageRow = row
  hoveredRowKey.value = key
  updateToolbarInsideTop(row, key)
  if (switchedRow) {
    hoverToolbarLocked.value = false
    toolbarAnchorRowKey.value = key
    clearRowHoverPosition(row)
    cachedHoverToolbarWidth = 0
  }
  if (isToolbarLockedForRow(key)) return
  if (Number.isFinite(clientX)) {
    updateToolbarAnchorFromClientX(row, key, clientX)
  } else if (switchedRow || activeHoverLeft === null) {
    updateToolbarAnchorFromBubble(row, key)
  }
}
function onMessageRowFocusIn(event: FocusEvent, key: string) {
  if (!(event.currentTarget instanceof HTMLElement)) return
  const row = event.currentTarget
  focusedRowKey.value = key
  const switchedRow = toolbarAnchorRowKey.value !== key
  if (activeMessageRow && activeMessageRow !== row && hoveredRowKey.value !== toolbarAnchorRowKey.value) {
    clearRowHoverPosition(activeMessageRow)
    clearHoverGeometryCache()
  }
  activeMessageRow = row
  updateToolbarInsideTop(row, key)
  if (switchedRow) {
    hoverToolbarLocked.value = false
    toolbarAnchorRowKey.value = key
    clearRowHoverPosition(row)
    cachedHoverToolbarWidth = 0
  }
  if (isToolbarLockedForRow(key)) return
  if (switchedRow || activeHoverLeft === null) {
    updateToolbarAnchorFromBubble(row, key)
  }
}
function onMessageRowFocusOut(event: FocusEvent, key: string) {
  const row = event.currentTarget instanceof HTMLElement ? event.currentTarget : undefined
  const related = event.relatedTarget instanceof Node ? event.relatedTarget : null
  if (row && related && row.contains(related)) return
  if (focusedRowKey.value === key) {
    focusedRowKey.value = null
  }
  if (hoveredRowKey.value === key || isReactionOpenForKey(key) || contextMenuSeq.value !== null) return
  if (toolbarAnchorRowKey.value === key) {
    toolbarAnchorRowKey.value = null
    clearRowHoverPosition(row ?? activeMessageRow)
    clearHoverGeometryCache()
  }
  if (insideTopRowKey.value === key) insideTopRowKey.value = null
  hoverToolbarLocked.value = false
}
function flushPendingHoverMove() {
  hoverMoveQueued = false
  hoverMoveRaf = 0
  const next = pendingHoverMove
  pendingHoverMove = null
  if (!alive || !next) return
  if (
    activeMessageRow !== next.row ||
    toolbarAnchorRowKey.value !== next.key ||
    isToolbarLockedForRow(next.key)
  ) {
    return
  }
  applyToolbarAnchorFromCache(next.row, next.key, next.clientX)
}
function onMessageRowMove(event: PointerEvent, key: string) {
  if (!(event.currentTarget instanceof HTMLElement)) return
  if (Number.isFinite(event.clientX) && Number.isFinite(event.clientY)) {
    if (
      streamScrolling &&
      Number.isFinite(lastPointerClientX) &&
      Number.isFinite(lastPointerClientY) &&
      Math.abs(event.clientX - lastPointerClientX) < 2 &&
      Math.abs(event.clientY - lastPointerClientY) < 2
    ) {
      return
    }
    lastPointerClientX = event.clientX
    lastPointerClientY = event.clientY
  }
  const row = event.currentTarget
  if (hoveredRowKey.value !== key || toolbarAnchorRowKey.value !== key) {
    onMessageRowEnter(event, key)
    return
  }
  if (isToolbarLockedForRow(key)) return
  if (event.target instanceof Element && event.target.closest('.im-hover-tools')) {
    hoverToolbarLocked.value = true
    cancelHoverMoveRaf()
    return
  }
  if (!Number.isFinite(event.clientX)) return
  pendingHoverMove = { row, key, clientX: event.clientX }
  if (typeof requestAnimationFrame === 'function') {
    if (!hoverMoveQueued) {
      hoverMoveQueued = true
      const id = requestAnimationFrame(flushPendingHoverMove)
      if (hoverMoveQueued) hoverMoveRaf = id
    }
  } else {
    flushPendingHoverMove()
  }
}
function onHoverToolbarEnter(key: string) {
  if (toolbarAnchorRowKey.value === key || hoveredRowKey.value === key || focusedRowKey.value === key) {
    hoverToolbarLocked.value = true
    cancelHoverMoveRaf()
  }
}
function onMessageRowLeave(key: string) {
  cancelHoverMoveRaf()
  if (hoveredRowKey.value === key) {
    hoveredRowKey.value = null
  }
  if (focusedRowKey.value === key || isReactionOpenForKey(key) || contextMenuSeq.value !== null) return
  if (toolbarAnchorRowKey.value === key) {
    toolbarAnchorRowKey.value = null
    clearRowHoverPosition(activeMessageRow)
    clearHoverGeometryCache()
  }
  hoverToolbarLocked.value = false
}
function placeTools() {
  const row = activeMessageRow
  const activeKey = hoveredRowKey.value || focusedRowKey.value
  if (!row || !activeKey) return
  if (!row.isConnected) {
    clearHoverGeometryCache()
    activeMessageRow = undefined
    hoveredRowKey.value = null
    focusedRowKey.value = null
    insideTopRowKey.value = null
    if (!reactionMessage.value && contextMenuSeq.value === null) {
      toolbarAnchorRowKey.value = null
      clearRowHoverPosition(undefined)
      hoverToolbarLocked.value = false
    }
    return
  }
  updateToolbarInsideTop(row, activeKey)
  if (toolbarAnchorRowKey.value === activeKey && activeHoverLeft !== null) {
    const rowRect = row.getBoundingClientRect()
    if (rowRect.width > 0) {
      cachedHoverRowKey = activeKey
      cachedHoverRowRect = rowRect
      cachedHoverToolbarWidth = measureHoverToolbarWidth(row)
      const clamped = clampHoverToolbarLeft({
        left: activeHoverLeft,
        rowWidth: rowRect.width,
        toolbarWidth: cachedHoverToolbarWidth,
        padding: HOVER_TOOLBAR_EDGE_PADDING,
      })
      if (clamped !== activeHoverLeft) applyRowHoverLeft(row, clamped)
    }
  }
}
function markStreamScrolling() {
  streamScrolling = true
  clearTimeout(streamScrollIdleTimer)
  streamScrollIdleTimer = setTimeout(() => {
    streamScrolling = false
    streamScrollIdleTimer = undefined
  }, 140)
}
function schedulePlaceTools() {
  if (!activeMessageRow || !(hoveredRowKey.value || focusedRowKey.value)) return
  if (typeof requestAnimationFrame !== 'function') {
    placeTools()
    return
  }
  if (placeToolsQueued) return
  placeToolsQueued = true
  const id = requestAnimationFrame(() => {
    placeToolsQueued = false
    placeToolsRaf = 0
    if (!alive) return
    placeTools()
  })
  if (placeToolsQueued) placeToolsRaf = id
}
function scrolled() {
  markStreamScrolling()
  schedulePlaceTools()
  const el = stream.value
  if (!el || !props.visible || document.hidden || !hasUsableStreamLayout(el)) return
  if (applyingViewportRestore || trimmingBottomRows || pendingAnchor || pendingBottomRestore) return
  const distanceToBottom = el.scrollHeight - el.scrollTop - el.clientHeight
  const clientHeightShrank =
    lastStreamClientHeight !== undefined && el.clientHeight < lastStreamClientHeight - 0.5
  const scrollHeightGrew =
    lastStreamScrollHeight !== undefined && el.scrollHeight > lastStreamScrollHeight + 0.5
  const scrolledUpFromLast =
    lastStreamScrollTop !== undefined && el.scrollTop < lastStreamScrollTop - 1.5
  const touchProtected = isTouchScrollProtected()
  if (touchProtected) {
    if (!touchGestureActive && scrolledUpFromLast) {
      touchCoastUntil = Math.max(touchCoastUntil, Date.now() + TOUCH_COAST_EXTEND_MS)
    }
    if (scrolledUpFromLast) {
      pinnedTop = undefined
      cancelPendingBottomSettle()
      cancelLayoutBottomGuard()
      cancelScheduledFollowLatest()
    }
    const nextAway = distanceToBottom > 72
    if (nextAway) {
      pinnedTop = undefined
    } else if (
      !scrolledUpFromLast &&
      distanceToBottom <= 4 &&
      !hasNewer.value &&
      pageEnd.value === undefined &&
      !pendingAnchor &&
      !props.focusMessage
    ) {
      pinnedTop = el.scrollTop
    } else {
      pinnedTop = undefined
    }
    away.value = nextAway
    if (!away.value) newCount.value = 0
    recordStreamGeometry(el)
    scheduleSaveCurrentViewport()
    if ((Date.now() <= intentUntil && readingSurface(true)) || (!away.value && readingSurface())) {
      engaged = true
      clearTimeout(readTimer)
      readTimer = setTimeout(() => readVisible(true), 100)
    }
    return
  }
  // A queued scroll event can arrive after an image grows, before its load handler,
  // after the composer/toolbar shrinks the stream viewport before ResizeObserver runs,
  // or with fractional Retina scrollTop rounding. Only an actual scroll movement away
  // from the pinned bottom position means the reader has moved away.
  const stillPinned =
    !away.value && pinnedTop !== undefined && Math.abs(el.scrollTop - pinnedTop) <= 1.5
  const layoutShiftedWhilePinned =
    canFollowBottom() &&
    (stillPinned ||
      ((clientHeightShrank || scrollHeightGrew) && !scrolledUpFromLast) ||
      (layoutBottomGuard && !scrolledUpFromLast))
  if (stillPinned || layoutShiftedWhilePinned) {
    if (distanceToBottom > 4) {
      if (canFollowBottom()) {
        bottom()
        if (sameLogin() && ready.value) {
          store.saveRoomViewport(props.room, { mode: 'bottom' })
        }
        return
      }
      if (stillPinned) {
        followLatest()
        recordStreamGeometry(el)
        return
      }
    }
    away.value = false
    newCount.value = 0
    if (
      distanceToBottom <= 4 &&
      !hasNewer.value &&
      pageEnd.value === undefined &&
      !pendingAnchor &&
      !props.focusMessage
    ) {
      pinnedTop = el.scrollTop
      trimBottomRowsAndKeepBottom()
    }
    recordStreamGeometry(el)
    scheduleSaveCurrentViewport()
    if ((Date.now() <= intentUntil && readingSurface(true)) || readingSurface()) {
      engaged = true
      clearTimeout(readTimer)
      readTimer = setTimeout(() => readVisible(true), 100)
    }
    return
  }
  const nextAway = distanceToBottom > 72
  if (nextAway) {
    pinnedTop = undefined
    cancelPendingBottomSettle()
    cancelLayoutBottomGuard()
  } else if (
    distanceToBottom <= 4 &&
    !hasNewer.value &&
    pageEnd.value === undefined &&
    !pendingAnchor &&
    !props.focusMessage
  ) {
    pinnedTop = el.scrollTop
  } else {
    pinnedTop = undefined
  }
  away.value = nextAway
  if (!away.value) {
    newCount.value = 0
    if (distanceToBottom <= 4) {
      trimBottomRowsAndKeepBottom()
    }
  }
  recordStreamGeometry(el)
  scheduleSaveCurrentViewport()
  if ((Date.now() <= intentUntil && readingSurface(true)) || (!away.value && readingSurface())) {
    engaged = true
    clearTimeout(readTimer)
    readTimer = setTimeout(() => readVisible(true), 100)
  }
}
async function flushRead() {
  if (writingRead) return
  writingRead = true
  try {
    while (active() && readPending > Math.max(readTo, props.room.readSeq)) {
      const seq = readPending
      await store.confirmRoomRead({ ...roomReadTarget(props.room, seq), manual: false })
      readTo = Math.max(readTo, seq)
    }
  } catch (e) {
    if (active()) issue.value = reporting(e)
  } finally {
    writingRead = false
  }
}
function tapReadingArea(event: MouseEvent) {
  const target = event.target
  if (event.target === event.currentTarget) {
    messageMenu.value?.close()
    emoji.value = false
  }
  if (
    target instanceof Element &&
    target.closest('article[data-seq]') &&
    !target.closest('button, input, textarea, a, audio')
  )
    readVisible(true)
}
function readVisible(interacting = false) {
  if (!readingSurface(interacting) || !stream.value) return
  engaged = true
  const el = stream.value
  if (
    el.scrollHeight > 0 &&
    el.clientHeight > 0 &&
    el.scrollHeight - el.scrollTop - el.clientHeight <= 4 &&
    !hasNewer.value &&
    lastLoaded.value
  ) {
    readPending = Math.max(readPending, lastLoaded.value)
  }
  const bounds = el.getBoundingClientRect()
  for (const item of el.querySelectorAll<HTMLElement>('article[data-seq]')) {
    const box = item.getBoundingClientRect()
    if (
      box.height > 0 &&
      box.bottom > bounds.top &&
      (box.bottom <= bounds.bottom + 4 || (box.height > bounds.height && box.top <= bounds.top + 4))
    )
      readPending = Math.max(readPending, Number(item.dataset.seq))
  }
  void flushRead()
}
function autoReadVisible() {
  if (readingSurface() && !away.value && !hasNewer.value && props.room.unread > 0) {
    readVisible()
  }
}
function focusCompose() {
  messageMenu.value?.close()
  if (!away.value && !hasNewer.value) readVisible(true)
}
function focusComposeSurface(event: MouseEvent) {
  if (event.target !== event.currentTarget) return
  if (window.getSelection()?.toString()) return
  if (formatted.value) {
    rich.value?.focus('end')
    return
  }
  const el = editor.value
  if (!el) return
  if (document.activeElement === el && el.selectionStart !== el.selectionEnd) return
  el.focus({ preventScroll: true })
  const end = draft.value.length
  el.setSelectionRange(end, end)
}
async function focusComposer({ showMessages = false, atEnd = false, revealMessage = false } = {}) {
  await nextTick()
  if (!active() || !props.visible || !['communication', 'communication-window'].includes(String(router.currentRoute.value.name))) return
  if (showMessages && (groupTabActive.value || drawer.value || (revealMessage && expanded.value))) {
    if (groupTabActive.value) groupTabs.value?.openMessages()
    if (revealMessage) expanded.value = false
    drawer.value = ''
    await nextTick()
  }
  if (!active() || !props.visible || groupTabActive.value || drawerCoversStream() || urgentOpen.value) return
  if (formatted.value) rich.value?.focus(atEnd ? 'end' : undefined)
  else if (editor.value) {
    editor.value.focus({ preventScroll: true })
    if (atEnd) editor.value.setSelectionRange(draft.value.length, draft.value.length)
  }
}
async function nextPage() {
  if (!canContinueHistory.value) return
  readVisible(true)
  advanceTo = lastLoaded.value + 1
  pageEnd.value = lastLoaded.value + 60
  await reload()
}
function pageContentSignature(
  msgs: im.Message[],
  reacts: im.Reaction[],
  atts: im.MessageAttachment[],
  convs: im.MessageConversion[] = [],
  asks: im.AiAsk[] = [],
): string {
  return JSON.stringify([msgs, reacts, atts, convs, asks])
}
let lastRenderedPageSignature = ''
// 仅当当前视图渲染的页与全局 ETag 缓存一致且不落后于 room.lastSeq 时，才允许走 304 条件请求。
let renderedPageBefore: number | undefined
let renderedPageEtag = ''
let pendingForcedReload = false

async function reload(options?: { force?: boolean }) {
  if (!active() || !stream.value?.getClientRects().length) return
  const force = Boolean(options?.force)
  if (older.value) {
    if (force || hasNewer.value) pendingForcedReload = true
    return
  }
  const key = ++request
  const startConvEpoch = conversionMutationEpoch
  try {
    const priorEnd = lastLoaded.value
    // Preserve the current history window when a reader has scrolled away from live messages.
    if (!force && (away.value || previewSource.value) && pageEnd.value === undefined && priorEnd && props.room.lastSeq > priorEnd + 60)
      pageEnd.value = priorEnd + 60
    const before = pageEnd.value === undefined ? undefined : pageEnd.value + 1
    const snapshotMark = outbox.nextSyncMark()
    const etagScope = session.account?.accountId && session.userId && !session.recoveryRequired
      ? JSON.stringify([session.account.accountId, session.userId])
      : ''
    const cachedEtag = etagScope ? im.getMessageEtag(etagScope, id, before) : undefined
    const etagMatchesRendered = Boolean(cachedEtag) && renderedPageBefore === before && renderedPageEtag === cachedEtag
    const behindRoomLatest = before === undefined && hasNewer.value
    const canConditional =
      !force &&
      !behindRoomLatest &&
      ready.value &&
      rows.value.length > 0 &&
      Boolean(etagScope) &&
      etagMatchesRendered
    let incoming = before === undefined
      ? await store.fetchLatestPage(props.room, canConditional, { force })
      : await im.withConversationEtag(
          etagScope,
          canConditional && im.hasMessageEtag(etagScope, id, before) ? 'conditional' : 'capture',
          () => im.messages(id, before),
        )
    if (!active() || request !== key) return
    if ((incoming as unknown) === im.NOT_MODIFIED && before === undefined && hasNewer.value) {
      // 防御：若在途期间收到更新的 room.lastSeq 导致本地已落后于最新序号，不得吞掉 304，立即降级为无条件拉取。
      if (etagScope) im.clearRoomMessageEtags(etagScope, id)
      renderedPageEtag = ''
      incoming = await store.fetchLatestPage(props.room, false, { force: true })
      if (!active() || request !== key) return
    }
    if ((incoming as unknown) === im.NOT_MODIFIED) {
      issue.value = ''
      if (serverSupportsConversions) {
        retryPendingOptimisticConversions()
        refreshStaleLoadedConversions(false)
      }
      trimBottomRowsAndKeepBottom()
      if (
        bottomSettlePending &&
        !away.value &&
        !pendingAnchor &&
        pageEnd.value === undefined &&
        !isTouchScrollProtected() &&
        hasUsableStreamLayout(stream.value)
      ) {
        bottom()
        autoReadVisible()
        bottomSettlePending = false
      }
      if (readPending > Math.max(readTo, props.room.readSeq)) void flushRead()
      return
    }
    let incomingEtag = im.etagForPage(incoming as im.Page) ?? ''
    const page = store.applyRecalls(props.room, incoming as im.Page)
    const shouldStickBottom = canFollowBottom() && hasUsableStreamLayout(stream.value)
    if (page.messages.length) {
      lastFetchedMinSeq = page.messages[0]!.seq
      lastFetchedMaxSeq = page.messages[page.messages.length - 1]!.seq
    }
    const first = page.messages[0]?.seq ?? 0,
      prior = rows.value[rows.value.length - 1]?.seq || 0
    const gap = !!prior && first > prior + 1
    // 当服务端返回的页不足一满页时，说明 first 之前已无更早可见消息（例如早段消息已被软删），不得保留本地旧行。
    const keep = gap || page.messages.length < PAGE_SIZE ? [] : rows.value.filter((m) => m.seq < first)
    const nextRows = [...keep, ...page.messages]
    const nextRowSeqSet = new Set(nextRows.map((m) => m.seq))
    const removedSeqs = new Set<number>()
    for (const prevRow of rows.value) {
      if (!nextRowSeqSet.has(prevRow.seq)) removedSeqs.add(prevRow.seq)
    }
    const survivingAnchor =
      !shouldStickBottom && removedSeqs.size && stream.value
        ? captureSurvivingVisibleAnchor(stream.value, removedSeqs)
        : undefined
    const dropOlder = gap || page.messages.length < PAGE_SIZE
    const nextReactions = [...reactions.value.filter((r) => !dropOlder && r.seq < first), ...page.reactions]
    const nextAttachments = [
      ...pageAttachments.value.filter((a) => !dropOlder && a.seq < first),
      ...(page.attachments ?? []),
    ]
    const recalledInPage = new Set(page.messages.filter((m) => m.recalled).map((m) => m.seq))
    let nextConversions = [
      ...pageConversions.value.filter((c) => !dropOlder && c.seq < first),
      ...(page.conversions ?? []),
    ]
    if (conversionMutationEpoch !== startConvEpoch) {
      const fresherSeqs = new Set<number>()
      for (const [seq, epoch] of conversionSeqEpochs) {
        if (epoch > startConvEpoch && !recalledInPage.has(seq)) fresherSeqs.add(seq)
      }
      if (fresherSeqs.size) {
        nextConversions = [
          ...nextConversions.filter((c) => !fresherSeqs.has(c.seq)),
          ...pageConversions.value.filter((c) => fresherSeqs.has(c.seq) && !recalledInPage.has(c.seq)),
        ]
        if (etagScope) im.clearRoomMessageEtags(etagScope, id)
        incomingEtag = ''
      }
    }
    const rememberedConversions = before === undefined && first > 0
      ? nextConversions.filter((c) => c.seq >= first)
      : (page.conversions ?? [])
    for (const msg of page.messages) {
      if (msg.recalled) store.clearOptimisticForSeq(id, props.room.joinedSeq, msg.seq)
    }
    store.reconcileOptimisticWithServer(id, props.room.joinedSeq, page.conversions ?? [])
    if (Array.isArray(page.conversions)) {
      serverSupportsConversions = true
      retryPendingOptimisticConversions()
    }
    const mergedPageReactions = outbox.reconcileReactions(id, snapshotMark, page.reactions, {
      minSeq: keep.length ? first : 0,
      maxSeq: page.messages[page.messages.length - 1]?.seq,
      isLatest: before === undefined,
    })
    const mergedPageAsksMap = new Map<number, im.AiAsk>()
    for (const item of pageAiAsks.value) {
      if (!dropOlder && item.answerSeq < first) mergedPageAsksMap.set(item.answerSeq, item)
    }
    for (const item of page.aiAsks ?? []) mergedPageAsksMap.set(item.answerSeq, item)
    const nextAiAsks = [...mergedPageAsksMap.values()].sort((a, b) => a.answerSeq - b.answerSeq)
    const rememberedAiAsks = before === undefined && first > 0
      ? nextAiAsks.filter((a) => a.answerSeq >= first)
      : (page.aiAsks ?? [])
    const nextSignature = pageContentSignature(nextRows, nextReactions, nextAttachments, nextConversions, nextAiAsks)
    if (ready.value && nextSignature === lastRenderedPageSignature && !advanceTo) {
      renderedPageBefore = before
      renderedPageEtag = incomingEtag
      if (Array.isArray(page.conversions)) refreshStaleLoadedConversions(false)
      outbox.reconcile(id, page.messages)
      if (pageEnd.value !== undefined && pageEnd.value >= props.room.lastSeq) pageEnd.value = undefined
      trimBottomRowsAndKeepBottom()
      issue.value = ''
      if (
        bottomSettlePending &&
        !away.value &&
        !pendingAnchor &&
        pageEnd.value === undefined &&
        !isTouchScrollProtected() &&
        hasUsableStreamLayout(stream.value)
      ) {
        bottom()
        autoReadVisible()
        bottomSettlePending = false
      }
      if (readPending > Math.max(readTo, props.room.readSeq)) void flushRead()
      if (hasNewer.value && pageEnd.value === undefined) poll.reschedule()
      return
    }
    void store.warmRoomImages(id, page)
    if (!keep.length) hasOlder.value = hasOlderInPage(page.messages, props.room.joinedSeq)
    if (before === undefined) store.rememberPage(props.room, { ...page, reactions: mergedPageReactions, conversions: rememberedConversions, aiAsks: rememberedAiAsks })
    rows.value = nextRows
    reactions.value = nextReactions
    pageAttachments.value = nextAttachments
    pageConversions.value = nextConversions
    pageAiAsks.value = nextAiAsks
    if (removedSeqs.size && !gap) {
      for (const s of removedSeqs) {
        if (s >= first || !nextRows.length) deletedSeqsInSession.add(s)
      }
      if (selected.value.some((s) => removedSeqs.has(s))) {
        selected.value = selected.value.filter((s) => !removedSeqs.has(s))
        if (lastAnchorSeq.value !== null && removedSeqs.has(lastAnchorSeq.value)) {
          lastAnchorSeq.value = selected.value.length ? selected.value[selected.value.length - 1]! : null
        }
      }
      if (editing.value && removedSeqs.has(editing.value.seq)) {
        void finishMessageEdit()
        toast('正在编辑的消息已被删除', 'ri-information-line')
      }
    }
    lastRenderedPageSignature = nextSignature
    renderedPageBefore = before
    renderedPageEtag = incomingEtag
    if (Array.isArray(page.conversions)) refreshStaleLoadedConversions(false)
    outbox.reconcile(id, page.messages)
    if (pageEnd.value !== undefined && pageEnd.value >= props.room.lastSeq) pageEnd.value = undefined
    const trimmedOnReload = trimBottomRowsIfNeeded()
    if (trimmedOnReload) {
      trimmingBottomRows = true
      armLayoutBottomGuard()
    }
    issue.value = ''
    // A failed receipt retains only the furthest position the reader already acknowledged.
    if (readPending > Math.max(readTo, props.room.readSeq)) void flushRead()
    if (hasNewer.value && pageEnd.value === undefined) poll.reschedule()
    const opening = !ready.value
    ready.value = true
    try {
      await nextTick()
      if (advanceTo && lastLoaded.value >= advanceTo) {
        stream.value
          ?.querySelector('[data-seq="' + advanceTo + '"]')
          ?.scrollIntoView({ block: 'start' })
        advanceTo = 0
        intentUntil = 0
      } else if (opening) {
        if (pendingAnchor) {
          if (rows.value.some((m) => m.seq === pendingAnchor!.seq) && stream.value) {
            applyAnchorScroll(stream.value, pendingAnchor)
            if (hasUsableStreamLayout(stream.value)) pendingAnchor = undefined
          }
        } else {
          bottom()
          autoReadVisible()
        }
      } else if (survivingAnchor && stream.value) {
        restoreSurvivingAnchor(stream.value, survivingAnchor)
      } else if (!editing.value && !away.value && !hasNewer.value && !pendingAnchor && !isTouchScrollProtected()) {
        bottom()
        if (readingSurface() && (props.room.unread > 0 || lastLoaded.value > prior)) readVisible()
      } else if (!pendingAnchor) newCount.value += Math.max(0, lastLoaded.value - prior)
    } finally {
      if (trimmedOnReload) {
        queueMicrotask(() => {
          trimmingBottomRows = false
        })
      }
    }
  } catch (e) {
    if (active() && key === request) {
      issue.value = reporting(e)
      const error = e as { status?: number; response?: { status?: number } }
      if ([401, 403, 404].includes(error.status ?? error.response?.status ?? 0)) {
        store.forgetPage(id)
        reactions.value = []
        pageAttachments.value = []
        pageConversions.value = []
        pageAiAsks.value = []
        rows.value = []
        lastRenderedPageSignature = ''
        renderedPageBefore = undefined
        renderedPageEtag = ''
        summary.value = ''
        if (drawer.value === 'find') drawer.value = ''
        void store.refresh()
      }
    }
  }
}
async function history() {
  if (older.value || !hasOlder.value) return false
  older.value = true
  ++request
  try {
    const before = rows.value[0]?.seq
    const incoming = await im.messages(id, before)
    if (!active()) return false
    if (before && incoming.messages.some(message => message.seq >= before)) return false
    const page = store.applyRecalls(props.room, incoming)
    const el = stream.value
    const prevScrollHeight = el?.scrollHeight ?? 0
    cancelLayoutBottomGuard()
    cancelPendingBottomSettle()
    cancelScheduledFollowLatest()
    pinnedTop = undefined
    rows.value = [...page.messages, ...rows.value]
    reactions.value = [...page.reactions, ...reactions.value]
    if (page.attachments?.length) pageAttachments.value = [...page.attachments, ...pageAttachments.value]
    if (page.conversions?.length) pageConversions.value = [...page.conversions, ...pageConversions.value]
    if (page.aiAsks?.length) {
      const merged = new Map<number, im.AiAsk>()
      for (const item of page.aiAsks) merged.set(item.answerSeq, item)
      for (const item of pageAiAsks.value) merged.set(item.answerSeq, item)
      pageAiAsks.value = [...merged.values()].sort((a, b) => a.answerSeq - b.answerSeq)
    }
    lastRenderedPageSignature = pageContentSignature(rows.value, reactions.value, pageAttachments.value, pageConversions.value, pageAiAsks.value)
    hasOlder.value = hasOlderInPage(page.messages, props.room.joinedSeq)
    await nextTick()
    if (el) {
      const delta = el.scrollHeight - prevScrollHeight
      if (delta !== 0) {
        applyingViewportRestore = true
        try {
          el.scrollTop = Math.max(0, el.scrollTop + delta)
          recordStreamGeometry(el)
        } finally {
          queueMicrotask(() => {
            applyingViewportRestore = false
          })
        }
      } else {
        recordStreamGeometry(el)
      }
      const distanceToBottom = el.scrollHeight - el.scrollTop - el.clientHeight
      away.value = hasNewer.value || distanceToBottom > 72
      if (!away.value) newCount.value = 0
      scheduleSaveCurrentViewport()
    }
    return true
  } catch (e) {
    if (active() && !previewSource.value) failure.value = reporting(e)
    return false
  } finally {
    older.value = false
    if (pendingForcedReload && active()) {
      pendingForcedReload = false
      void reload({ force: true })
    }
  }
}
let jumpRequest = 0
let highlightTimer: ReturnType<typeof setTimeout> | undefined
async function locateHistory(seq: number, highlightMs = 2400) {
  if (older.value) return
  cancelPendingAnchorRestore()
  const target = ++jumpRequest
  if (drawerCoversStream()) drawer.value = ''
  if (groupTabActive.value) groupTabs.value?.openMessages()
  if (expanded.value) expanded.value = false
  await nextTick()
  if (!active() || !props.visible || target !== jumpRequest) return
  // Fetch the surrounding page directly, without walking through years of chat.
  if (!rows.value.some(m => m.seq === seq)) {
    resetIntent()
    away.value = true
    const previousEnd = pageEnd.value
    pageEnd.value = Math.min(seq + 29, Math.max(seq, props.room.lastSeq))
    await reload()
    if (!active() || target !== jumpRequest) return
    if (!rows.value.some(m => m.seq === seq)) {
      pageEnd.value = previousEnd
      failure.value = '暂时无法定位原消息'
      return
    }
  }
  await jump(seq, undefined, true, highlightMs)
}
async function jump(seq: number, imageIndex?: number, keepPanel = false, highlightMs = 2400) {
  cancelPendingAnchorRestore()
  cancelLayoutBottomGuard()
  pinnedTop = undefined
  const key = ++jumpRequest
  clearTimeout(highlightTimer)
  highlight.value = 0
  if (!keepPanel) drawer.value = ''
  messageMenu.value?.close()
  while (active() && key === jumpRequest && hasOlder.value && !older.value && (rows.value[0]?.seq || 0) > seq) {
    if (!(await history())) break
  }
  await nextTick()
  if (!active() || key !== jumpRequest) return
  const el = stream.value?.querySelector('[data-seq="' + seq + '"]')
  if (el) {
    highlight.value = seq
    highlightTimer = setTimeout(() => { highlight.value = 0 }, highlightMs)
    const image = imageIndex === undefined ? null : el.querySelector<HTMLButtonElement>(`[data-attachment-index="${imageIndex}"]`)
    image?.focus({ preventScroll: true })
    const target = image ?? el
    target.scrollIntoView({ block: 'center', behavior: 'smooth' })
  } else failure.value = '暂时无法定位原消息'
}
let focusedMessage: number | undefined
function locateMessage(seq: number) {
  if (!ready.value || !stream.value || !props.visible || groupTabActive.value || expanded.value || focusedMessage === seq) return
  if (seq > lastLoaded.value) {
    if (pageEnd.value !== undefined) openLatest()
    return
  }
  focusedMessage = seq
  cancelPendingAnchorRestore()
  const runner = rows.value.some(m => m.seq === seq) ? jump(seq) : locateHistory(seq)
  void runner.finally(() => {
    if (active()) emit('located-message', seq)
  })
}
function reopenMessage(seq: number) {
  focusedMessage = undefined
  locateMessage(seq)
}
watch([ready, stream, lastLoaded, groupTabActive, expanded, () => props.focusMessage, () => props.visible], () => {
  const seq = props.focusMessage
  if (!seq) focusedMessage = undefined
  else locateMessage(seq)
}, { flush: 'post' })
watch(
  [ready, () => props.focusBranchRoot, () => props.focusBranchMessage, () => props.visible],
  () => {
    const rootSeq = props.focusBranchRoot
    if (!ready.value || !props.visible || !rootSeq || rootSeq <= 0) return
    openBranchByRootSeq(rootSeq, props.focusBranchMessage)
  },
  { immediate: true, flush: 'post' },
)
const pendingInlineQueue: { key: string; name: string }[] = []
const pendingInlineKeys = new Set<string>()
let flushingInline = false

async function flushInlineImages(selectStart?: number, selectEnd?: number) {
  if (flushingInline) return
  flushingInline = true
  try {
    await nextTick()
    if (selectStart !== undefined && selectEnd !== undefined) {
      rich.value?.selectPlainRange(selectStart, selectEnd)
    }
    while (pendingInlineQueue.length) {
      const item = pendingInlineQueue.shift()!
      pendingInlineKeys.delete(item.key)
      rich.value?.insertImage(item.key, item.name)
    }
  } finally {
    flushingInline = false
  }
}

function scheduleRichComposeHeightCheck() {
  const measure = () => {
    richHeightRaf = 0
    if (!alive || !formatted.value) return
    const composeHeight = composeRef.value?.offsetHeight ?? 0
    if (composeHeight > 0 && composeHeight !== lastRichComposeHeight) {
      const hadPrev = lastRichComposeHeight > 0
      lastRichComposeHeight = composeHeight
      if (hadPrev) armLayoutBottomGuard()
    }
  }
  if (typeof requestAnimationFrame === 'function') {
    if (!richHeightRaf) richHeightRaf = requestAnimationFrame(measure)
  } else {
    measure()
  }
}
function onRichChange(text: string, html: string) {
  draft.value = text
  richBody.value = html
  scheduleRichComposeHeightCheck()
  const hasInlineInState = attachments.value.some((entry) => entry.inline)
  if (!hasInlineInState && draftFilePool.size === 0 && !html.includes('data-chat-attachment')) {
    return
  }
  const activeKeys = draftAttachmentKeys(html)
  const existingInline = attachments.value.filter((entry) => entry.inline)
  const existingNonInline = attachments.value.filter((entry) => !entry.inline)
  const keptInline = existingInline.filter(
    (entry) => pendingInlineKeys.has(entry.key) || activeKeys.has(entry.key),
  )
  const keptKeySet = new Set(keptInline.map((entry) => entry.key))
  let restored = false
  // 支持 Cmd/Ctrl+Z 撤销删除芯片时，从会话期 filePool 恢复缩略图及原排序位置
  for (const key of activeKeys) {
    if (keptKeySet.has(key)) continue
    const file = draftFilePool.get(key)
    if (!file) continue
    const hint = draftOrderHint.get(key)
    if (hint !== undefined) {
      let insertAt = keptInline.length
      for (let i = 0; i < keptInline.length; i++) {
        const curHint = draftOrderHint.get(keptInline[i]!.key) ?? i
        if (curHint > hint) {
          insertAt = i
          break
        }
      }
      keptInline.splice(insertAt, 0, { key, file, inline: true })
    } else {
      keptInline.push({ key, file, inline: true })
    }
    keptKeySet.add(key)
    restored = true
  }
  const changed = restored || keptInline.length !== existingInline.length
  if (changed) {
    attachments.value = [...keptInline, ...existingNonInline]
    if (draftHoveredImageId.value && !keptKeySet.has(draftHoveredImageId.value)) {
      draftHoveredImageId.value = null
    }
    attachmentImageVersion.value++
  }
}

function removeNonInlineAttachment(key: string) {
  attachments.value = attachments.value.filter((a) => a.key !== key)
}

const sharing = ref<{ source: ShareSource; urgent?: string[] }>()
watch([draft, richBody, subject, attachments, () => props.visible, () => props.room.id], () => {
  sharing.value = undefined
}, { flush: 'sync' })

function confirmShare(copy: ChatSnapshot | 'link') {
  const pending = sharing.value
  sharing.value = undefined
  if (pending && active() && props.visible && props.room.id === id) send(pending.urgent, copy)
}

function send(urgent?: string[], confirmed?: ChatSnapshot | 'link') {
  if (recording.value || waiting.value || (!subject.value.trim() && !draft.value.trim() && !attachments.value.length)) return
  if (pendingReplyNonce.value) {
    const target = outgoing.value.find((e) => e.draft.nonce === pendingReplyNonce.value)
    if (target?.seq) {
      reply.value = target.seq
      pendingReplyNonce.value = undefined
    } else if (target && target.status !== 'failed' && !target.pendingRecall) {
      failure.value = '被引用的消息正在发送确认，请稍后再试'
      return
    } else {
      pendingReplyNonce.value = undefined
    }
  }
  const escaped = (value: string) => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  const orderedInline = inlineAttachments.value
  const orderedKeys = orderedInline.map((a) => a.key)
  const inlineMap = new Map(orderedInline.map((a) => [a.key, a.file]))
  const extraFiles = nonInlineAttachments.value.map((a) => a.file)
  let bodyHtml = richBody.value.replace(/(?:<p><\/p>)+$/, '')
  let files: File[] = []
  if (flushingInline || [...draftAttachmentKeys(bodyHtml)].some(key => !inlineMap.has(key))) {
    failure.value = '图片草稿尚未就绪，请稍后发送或重新添加图片'
    return
  }
  let text = [subject.value.trim(), draft.value].filter(Boolean).join('\n')
  if (bodyHtml || inlineMap.size) {
    const serialized = serializeRichAttachments(bodyHtml, inlineMap, extraFiles, 0, orderedKeys)
    bodyHtml = serialized.html
    files = serialized.files
    for (const [key, file] of inlineMap) {
      if (pendingInlineKeys.has(key) && !files.includes(file)) {
        files.push(file)
      }
    }
    if (inlineMap.size > 0 && bodyHtml) {
      if (hasOnlyInlineImages(bodyHtml) && !subject.value.trim()) {
        // 纯图发送保持 body="" 且不写纯占位 richBody，沿用经典纯图/多图网格与列表 [图片] 预览
        text = ''
        bodyHtml = ''
      } else {
        const indexToNumber = new Map<number, number>()
        orderedKeys.forEach((key, orderIdx) => {
          const idx = serialized.keyToIndex.get(key)
          if (idx !== undefined) indexToNumber.set(idx, orderIdx + 1)
        })
        const richPlain = buildPlainBodyWithImagePlaceholders(bodyHtml, indexToNumber)
        text = [subject.value.trim(), richPlain].filter(Boolean).join('\n')
      }
    }
  } else {
    files = extraFiles
  }
  const html = subject.value.trim()
    ? '<p><strong>' +
      escaped(subject.value.trim()) +
      '</strong></p>' +
      (bodyHtml || '<p>' + escaped(draft.value).replace(/\n/g, '<br>') + '</p>')
    : bodyHtml
  if (text.length > 12000 || html.length > 96000) { failure.value = '消息过长，请分段发送'; return }
  if (!confirmed && !files.length && !subject.value.trim()) {
    const source = sourceForChatLink(text, html ? safeChatHtml(html) : '')
    if (source) {
      sharing.value = { source, urgent }
      return true
    }
  }
  const copy = confirmed && confirmed !== 'link' ? confirmed : undefined
  if (copy) files = [copy.file]
  const finalBody = copy?.body ?? text
  if (reply.value && deletedSeqsInSession.has(reply.value)) {
    reply.value = undefined
  }
  const attachRecentContext = showIncludeRecentContextPill.value && includeRecentContext.value
  const sendNonce = ensureDraftNonce()
  outbox.enqueue(
    props.room,
    {
      body: finalBody,
      richBody: copy ? undefined : html || undefined,
      nonce: sendNonce,
      reply: reply.value,
      ...(urgent?.length && { urgentRecipients: urgent }),
      ...(attachRecentContext ? { includeRecentContext: true } : {}),
    },
    files.length ? files : undefined,
  )
  includeRecentContext.value = false
  typingSender.stop()
  pendingInlineQueue.length = 0
  pendingInlineKeys.clear()
  draftFilePool.clear()
  draftOrderHint.clear()
  draftHoveredImageId.value = null
  localPreview.value = null
  draft.value = ''
  reply.value = undefined
  pendingReplyNonce.value = undefined
  attachments.value = []
  attachmentImageVersion.value++
  subject.value = ''
  richBody.value = ''
  formatted.value = false
  expanded.value = false
  showFormat.value = false
  emoji.value = false
  mention.value = undefined
  slash.value = undefined
  closeSlashCapture(false)
  failure.value = ''
  multilineWrapped.value = false
  lastAppliedEditorHeight = 0
  lastEditorDraftLen = 0
  lastSyncedMultiline = false
  lastRichComposeHeight = 0
  cancelRichHeightRaf()
  imeComposing = false
  lastCompositionEndAt = 0
  draftNonce = ''
  suppressNextEmptyPersist = true
  persist()
  if (!hasNewer.value && !away.value) {
    if (readingSurface(true)) engaged = true
    readPending = Math.max(readPending, lastLoaded.value)
    void flushRead()
  }
  // Sending always returns to the live page, including from a history window.
  clearTouchScrollProtection()
  cancelPendingAnchorRestore()
  const leavingHistory = leaveHistory()
  void nextTick(() => {
    if (!active()) return
    editor.value?.focus({ preventScroll: true })
    syncEditorSize()
    bottom({ force: true })
    store.saveRoomViewport(props.room, { mode: 'bottom' })
    if (leavingHistory) void reload()
  })
  return true
}
const COMPOSITION_ENTER_GUARD_MS = 100
let imeComposing = false
let lastCompositionEndAt = 0
function onComposeStart(e: CompositionEvent) {
  if (!(e.target instanceof HTMLElement) || !e.target.closest('textarea,[contenteditable="true"]')) return
  imeComposing = true
}
function onComposeEnd(e: CompositionEvent) {
  if (!(e.target instanceof HTMLElement) || !e.target.closest('textarea,[contenteditable="true"]')) return
  imeComposing = false
  lastCompositionEndAt = Date.now()
}
function handleTextareaOrderedListEnter(el: HTMLTextAreaElement): boolean {
  const edit = computeOrderedListEnterForText(
    el.value,
    el.selectionStart ?? el.value.length,
    el.selectionEnd ?? el.value.length,
  )
  if (!edit) return false
  draft.value = applyOrderedListEditToTextarea(el, edit)
  void nextTick(() => {
    syncMentions()
    syncEditorSize()
  })
  return true
}
function handleTextareaOrderedListBackspace(el: HTMLTextAreaElement): boolean {
  const edit = computeOrderedListBackspaceForText(
    el.value,
    el.selectionStart ?? el.value.length,
    el.selectionEnd ?? el.value.length,
  )
  if (!edit) return false
  draft.value = applyOrderedListEditToTextarea(el, edit)
  void nextTick(() => {
    syncMentions()
    syncEditorSize()
  })
  return true
}
function keydown(e: KeyboardEvent) {
  if (!(e.target instanceof HTMLElement) || !e.target.closest('textarea,[contenteditable="true"]')) return
  const isEnterKey = e.key === 'Enter' || e.keyCode === 13
  if (e.isComposing || e.keyCode === 229 || imeComposing) return
  if (
    isEnterKey &&
    lastCompositionEndAt > 0 &&
    Date.now() - lastCompositionEndAt < COMPOSITION_ENTER_GUARD_MS
  ) {
    e.preventDefault()
    e.stopPropagation()
    return
  }
  if (selectMention(e)) return
  if (selectSlash(e)) return
  if (!formatted.value && (e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey) {
    const fmtKey = e.key.toLowerCase()
    if (fmtKey === 'b' || fmtKey === 'i' || fmtKey === 'u') {
      e.preventDefault()
      e.stopPropagation()
      const start = editor.value?.selectionStart ?? draft.value.length
      const end = editor.value?.selectionEnd ?? start
      formatted.value = true
      showFormat.value = true
      void nextTick(() => {
        rich.value?.selectPlainRange(start, end)
        if (fmtKey === 'b') rich.value?.toggleBold()
        else if (fmtKey === 'i') rich.value?.toggleItalic()
        else rich.value?.toggleUnderline()
      })
      return
    }
  }
  if (isEnterKey) {
    const isCoarsePointer = matchMedia('(pointer:coarse)').matches
    if (!isCoarsePointer && e.shiftKey === shiftSend.value) {
      if (!formatted.value && !attachments.value.length && !reply.value && !subject.value.trim()) {
        const direct = parseDirectSlashInvocation(draft.value)
        if (direct) {
          e.preventDefault()
          e.stopPropagation()
          void runDirectSlashInvocation(direct)
          return
        }
      }
      e.preventDefault()
      e.stopPropagation()
      void send()
      return
    }
    if (!e.ctrlKey && !e.metaKey && !e.altKey && !emoji.value) {
      const handled = formatted.value
        ? Boolean(rich.value?.handleOrderedListEnter())
        : Boolean(editor.value && handleTextareaOrderedListEnter(editor.value))
      if (handled) {
        e.preventDefault()
        e.stopPropagation()
      }
    }
    return
  }
  if (
    e.key === 'Backspace' &&
    !e.shiftKey &&
    !e.ctrlKey &&
    !e.metaKey &&
    !e.altKey &&
    !emoji.value &&
    !mention.value &&
    !slash.value
  ) {
    const handled = formatted.value
      ? Boolean(rich.value?.handleOrderedListBackspace())
      : Boolean(editor.value && handleTextareaOrderedListBackspace(editor.value))
    if (handled) {
      e.preventDefault()
      e.stopPropagation()
    }
  }
}
function attachmentError(f: File) {
  if (f.size > 20 * 1024 * 1024 || !f.size) return '附件须非空且不超过 20 MB'
  if (attachments.value.length >= 20) return '单条消息最多添加 20 个附件'
  const currentTotal = attachments.value.reduce((sum, item) => sum + item.file.size, 0)
  return currentTotal + f.size > 60 * 1024 * 1024 ? '单条消息附件总大小不能超过 60 MB' : ''
}
function attach(f?: File) {
  if (!f) return
  const reason = attachmentError(f)
  if (reason) {
    failure.value = reason
    return
  }
  const type = chatImageType(f.name, f.type)
  const file = type && type !== f.type ? new File([f], f.name, { type, lastModified: f.lastModified }) : f
  const key = crypto.randomUUID()
  if (type) {
    draftFilePool.set(key, file)
    attachments.value = [...attachments.value, { key, file, inline: true }]
    syncDraftOrderHints()
    attachmentImageVersion.value++
    pendingInlineKeys.add(key)
    pendingInlineQueue.push({ key, name: file.name })
    if (!formatted.value) {
      const start = editor.value?.selectionStart ?? draft.value.length
      const end = editor.value?.selectionEnd ?? start
      formatted.value = true
      void flushInlineImages(start, end)
    } else if (!flushingInline) {
      pendingInlineQueue.shift()
      pendingInlineKeys.delete(key)
      rich.value?.insertImage(key, file.name)
    }
  } else {
    attachments.value = [...attachments.value, { key, file, inline: false }]
    void nextTick(() => {
      if (formatted.value) rich.value?.focus()
      else editor.value?.focus()
    })
  }
}
function attachFiles(files: File[]) {
  if (!files.length) return
  failure.value = ''
  for (const file of files) attach(file)
}
let dragDepth = 0
const dragging = ref(false)
function hasDragFiles(event: DragEvent) {
  const dt = event.dataTransfer
  if (!dt) return false
  const types = Array.from(dt.types ?? [])
  if (types.includes('application/x-wao-draft-media-id')) return false
  return types.includes('Files') || (dt.files?.length ?? 0) > 0
}
function dragEnterCompose(event: DragEvent) {
  if (!hasDragFiles(event)) return
  dragDepth++
  dragging.value = true
}
function dragLeaveCompose(event: DragEvent) {
  if (!dragging.value && !hasDragFiles(event)) return
  dragDepth = Math.max(0, dragDepth - 1)
  if (!dragDepth) dragging.value = false
}
function dropCompose(event: DragEvent) {
  if (Array.from(event.dataTransfer?.types ?? []).includes('application/x-wao-draft-media-id')) {
    dragDepth = 0
    dragging.value = false
    return
  }
  dragDepth = 0
  dragging.value = false
  attachFiles(Array.from(event.dataTransfer?.files ?? []))
}
function pasteAttachment(event: ClipboardEvent) {
  const text = event.clipboardData?.getData?.('text/plain') ?? ''
  const wasFormatted = formatted.value
  const files = takeChatFiles(event)
  if (!files.length) return
  const trimmed = text.trim()
  const fileNames = new Set(files.map((f) => f.name.trim()).filter(Boolean))
  const hasRealText = Boolean(trimmed) && !fileNames.has(trimmed) &&
    !trimmed.split('\n').every((line) => !line.trim() || fileNames.has(line.trim()))
  if (hasRealText && !wasFormatted) {
    const el = editor.value
    const start = el?.selectionStart ?? draft.value.length
    const end = el?.selectionEnd ?? start
    draft.value = draft.value.slice(0, start) + text + draft.value.slice(end)
    void nextTick(() => {
      el?.setSelectionRange(start + text.length, start + text.length)
      attachFiles(files)
    })
    return
  }
  attachFiles(files)
  if (hasRealText && wasFormatted) {
    rich.value?.insert(text)
  }
}
async function toggleEmoji() {
  mention.value = undefined
  slash.value = undefined
  closeSlashCapture(false)
  emoji.value = !emoji.value
  if (!emoji.value) return
  if (!formatted.value) {
    const start = editor.value?.selectionStart ?? draft.value.length
    const end = editor.value?.selectionEnd ?? start
    formatted.value = true
    await nextTick()
    rich.value?.selectPlainRange(start, end)
  }
}
function selectEmoji(item: ChatEmoji) {
  emoji.value = false
  rich.value?.insertEmoji(item)
}
function dismissEmoji(returnFocus = false) {
  emoji.value = false
  if (returnFocus) void focusComposer()
}
function choose(e: Event) {
  const input = e.target as HTMLInputElement
  attachFiles(Array.from(input.files ?? []))
  input.value = ''
}
function quote(m: im.Message, pending?: Outgoing) {
  if (!canQuote(m, pending)) return
  const seq = pending?.seq || m.seq
  if (seq > 0) {
    reply.value = seq
    pendingReplyNonce.value = undefined
  } else if (pending) {
    reply.value = undefined
    pendingReplyNonce.value = pending.draft.nonce
  }
  messageMenu.value?.close()
  readVisible(true)
  if (formatted.value) rich.value?.focus()
  else editor.value?.focus()
}
function startEditTitle() {
  if (!isGroupRoom.value || !canManage.value) return
  titleDraft.value = props.title
  editingTitle.value = true
  void nextTick(() => {
    titleInput.value?.focus()
    titleInput.value?.select()
  })
}
function cancelEditTitle() {
  editingTitle.value = false
  titleDraft.value = ''
}
async function commitTitle() {
  if (!editingTitle.value || savingTitle.value) return
  const next = titleDraft.value.trim()
  if (!next || next === props.title) {
    editingTitle.value = false
    return
  }
  savingTitle.value = true
  failure.value = ''
  try {
    await im.configure(id, { title: next })
    editingTitle.value = false
    if (active()) await store.refresh()
  } catch (e) {
    failure.value = reporting(e)
  } finally {
    savingTitle.value = false
  }
}
function prefillUpgradeReminder() {
  const version = peer.value?.clientVersion
  if (!version) return
  const latest = store.state.latestClientVersion
  const text = latest
    ? `你当前的 WAO 客户端版本（v${version}）还不是最新版本（v${latest}），记得升级一下~`
    : `你当前的 WAO 客户端版本（v${version}）还不是最新版本，记得升级一下~`
  if (formatted.value) {
    rich.value?.insert(text)
    rich.value?.focus()
  } else {
    draft.value = draft.value ? `${draft.value}\n${text}` : text
    void nextTick(() => {
      const el = editor.value
      if (!el) return
      el.focus()
      el.setSelectionRange(draft.value.length, draft.value.length)
    })
  }
}
function openWeReadStudy() {
  void router.push('/reading')
}
function prefillPeerReadingChat(book: WeReadPeerReadingBook) {
  const cleanTitle = (book.title || '').trim()
  if (!cleanTitle) return
  const text = `看你在读《${cleanTitle}》，这本怎么样？`
  if (formatted.value) {
    rich.value?.insert(text)
    rich.value?.focus()
  } else {
    draft.value = draft.value ? `${draft.value}\n${text}` : text
    void nextTick(() => {
      const el = editor.value
      if (!el) return
      el.focus()
      el.setSelectionRange(draft.value.length, draft.value.length)
    })
  }
}
function toggle(seq: number) {
  if (selected.value.includes(seq)) {
    selected.value = selected.value.filter((k) => k !== seq)
    lastAnchorSeq.value = selected.value.length ? selected.value[selected.value.length - 1]! : null
    return
  }
  if (selected.value.length >= MAX_MULTI_SELECT_MESSAGES) {
    multiSelectLimitToast()
    return
  }
  selected.value = [...selected.value, seq]
  lastAnchorSeq.value = seq
}
async function recallMessage(message: im.Message, pending?: Outgoing) {
  const seq = pending?.seq || message.seq
  if (pending && !seq) {
    const result = outbox.queuePendingRecall(pending.draft.nonce)
    if (pendingReplyNonce.value === pending.draft.nonce) pendingReplyNonce.value = undefined
    messageMenu.value?.close()
    if (result === 'cancelled') toast('已取消发送')
    return
  }
  if (busy.value || !active()) return
  busy.value = true
  failure.value = ''
  if (pending) outbox.queuePendingRecall(pending.draft.nonce)
  try {
    const target = { ...message, seq }
    await im.change(id, target, '', true)
    if (!sameLogin()) return
    store.confirmRecall(props.room, target)
    if (!active()) return
    messageMenu.value?.close()
    const updated = store.applyRecalls(props.room, {
      messages: rows.value, reactions: reactions.value, attachments: pageAttachments.value, conversions: pageConversions.value, aiAsks: pageAiAsks.value,
    })
    rows.value = updated.messages
    reactions.value = updated.reactions
    pageAttachments.value = updated.attachments ?? []
    pageConversions.value = updated.conversions ?? []
    pageAiAsks.value = updated.aiAsks ?? pageAiAsks.value
    lastRenderedPageSignature = pageContentSignature(
      rows.value,
      reactions.value,
      pageAttachments.value,
      pageConversions.value,
      pageAiAsks.value,
    )
    selected.value = selected.value.filter(s => s !== seq)
  } catch (e) {
    if (pending) outbox.clearPendingRecall(pending.draft.nonce)
    if (active()) failure.value = reporting(e)
  } finally {
    busy.value = false
  }
}

async function reeditRecalled(seq: number) {
  const text = store.recalledText(props.room, seq)
  if (!text || !active()) return
  choosing.value = false
  selected.value = []
  await nextTick()
  if (!active()) return
  if (formatted.value) {
    rich.value?.appendText(text)
    return
  }
  draft.value = draft.value ? draft.value + '\n' + text : text
  await nextTick()
  editor.value?.focus()
  editor.value?.setSelectionRange(draft.value.length, draft.value.length)
}

async function action(fn: () => Promise<unknown>) {
  if (busy.value) return
  busy.value = true
  failure.value = ''
  try {
    await fn()
    if (active()) {
      messageMenu.value?.close()
      await Promise.all([store.refresh(), reload()])
    }
  } catch (e) {
    failure.value = reporting(e)
  } finally {
    busy.value = false
  }
}
function removeMember(member: string) {
  const label = member === me ? '退出群聊' : '移除成员'
  confirmAction({
    title: label,
    confirmLabel: label,
    description: '离开后将无法访问这段群聊记录，重新加入也只能阅读新消息。',
    run: async () => {
      await im.configure(id, { remove: member })
      await store.refresh()
    },
  })
}
function dissolve() {
  confirmAction({ title:'解散群组', confirmLabel:'解散群组', description:'解散「' + props.title + '」后，所有成员将无法打开此会话，群机器人的 Webhook 将立即失效。',
    run: async () => { await im.dissolveRoom(id); await store.refresh() } })
}
function settings(input: im.Settings) {
  void action(() => im.configure(id, input))
}
function toggleInfoEntry() {
  if (isDirectChat.value) {
    directMenuOpen.value = !directMenuOpen.value
    messageMenu.value?.close()
    failure.value = ''
    return
  }
  panel('info')
}
function panel(key: string) {
  if (key === 'info' && isDirectChat.value) {
    toggleInfoEntry()
    return
  }
  directMenuOpen.value = false
  if (drawer.value === key) {
    drawer.value = ''
  } else {
    activeBranchRootSeq.value = null
    drawer.value = key
  }
  if (drawer.value === 'info') emit('contacts')
  messageMenu.value?.close()
  failure.value = ''
}
function prepare(single?: number) {
  if (thinking.value) return
  if (single) selected.value = [single]
  else if (!choosing.value)
    selected.value = rows.value
      .filter((m) => m.body && !m.recalled)
      .slice(-20)
      .map((m) => m.seq)
  choosing.value = false
  messageMenu.value?.close()
  drawer.value = 'ai'
  failure.value = ''
  const key = selectionKey(chosen.value)
  if (key === noteSelection && draftChanged.value) return
  noteSelection = key
  const previous = noteDrafts.get(key)
  if (previous) {
    summary.value = previous.text
    noteId.value = previous.id
    draftChanged.value = true
    saved.value = false
  } else excerpt()
}
function modifiedNote() {
  draftChanged.value = true
  saved.value = false
  noteId.value = crypto.randomUUID().replace(/-/g, '')
  rememberNote()
}
function rememberNote() {
  if (noteSelection && active())
    noteDrafts.save({ key: noteSelection, id: noteId.value, text: summary.value })
}
function excerpt() {
  noteSelection = selectionKey(chosen.value)
  noteDrafts.remove(noteSelection)
  draftChanged.value = false
  summary.value = chosen.value
    .map((m) => '[' + m.seq + '] ' + m.author + ' · ' + m.body)
    .join('\n\n')
  noteId.value = crypto.randomUUID().replace(/-/g, '')
  saved.value = false
}
async function organize() {
  if (thinking.value || !chosen.value.length) return
  const key = selectionKey(chosen.value)
  const seqs = chosen.value.map((m) => m.seq)
  if (Math.max(...seqs) - Math.min(...seqs) >= 60) {
    failure.value = '请在连续 60 条消息中选择'
    return
  }
  thinking.value = true
  failure.value = ''
  try {
    const result = await im.summarize(id, seqs)
    if (active() && key === selectionKey(chosen.value)) {
      noteSelection = key
      summary.value = result
      draftChanged.value = true
      noteId.value = crypto.randomUUID().replace(/-/g, '')
      saved.value = false
      rememberNote()
    }
  } catch (e) {
    failure.value = reporting(e) + ' · 可直接编辑原文摘录'
  } finally {
    thinking.value = false
  }
}
const conversionsBySeq = computed(() => {
  const recalledSeqs = new Set(rows.value.filter((m) => m.recalled).map((m) => m.seq))
  const effective = store.effectiveConversionsFor(id, props.room.joinedSeq, pageConversions.value)
  const map = new Map<number, im.MessageConversion[]>()
  for (const item of effective) {
    if (item.status === 'revoked' || recalledSeqs.has(item.seq)) continue
    const list = map.get(item.seq) ?? []
    list.push(item)
    map.set(item.seq, list)
  }
  return map
})

const OPTIMISTIC_RETRY_INTERVAL_MS = 30_000
const OLDER_CONVERSIONS_REFRESH_MS = 15_000
const BROWSER_OLDER_CONVERSIONS_REFRESH_MS = 30_000
const OLDER_CONVERSIONS_FORCE_REFRESH_MS = 1_500
const MAX_STALE_CONVERSION_SEQS = 180
const MAX_CONVERSION_EPOCH_ENTRIES = 240
const optimisticRetryAt = new Map<string, number>()
const conversionSeqEpochs = new Map<number, number>()
let conversionMutationEpoch = 0
let serverSupportsConversions = Array.isArray(initialPageData?.conversions)
let lastFetchedMinSeq = initialPageData?.messages[0]?.seq ?? 0
let lastFetchedMaxSeq = initialPageData?.messages[initialPageData.messages.length - 1]?.seq ?? 0
let lastOlderConversionsRefreshAt = 0

function recordConversionMutationEpoch(seqs: number[]) {
  ++conversionMutationEpoch
  for (const seq of seqs) {
    if (seq > 0) {
      conversionSeqEpochs.delete(seq)
      conversionSeqEpochs.set(seq, conversionMutationEpoch)
    }
  }
  while (conversionSeqEpochs.size > MAX_CONVERSION_EPOCH_ENTRIES) {
    const oldest = conversionSeqEpochs.keys().next().value
    if (oldest === undefined) break
    conversionSeqEpochs.delete(oldest)
  }
}

function refreshStaleLoadedConversions(force = false) {
  if (!serverSupportsConversions || !active() || !props.visible || older.value) return
  const now = Date.now()
  const native = isNativeChatProtocol()
  const minGap = force
    ? OLDER_CONVERSIONS_FORCE_REFRESH_MS
    : native
      ? OLDER_CONVERSIONS_REFRESH_MS
      : BROWSER_OLDER_CONVERSIONS_REFRESH_MS
  if (now - lastOlderConversionsRefreshAt < minGap) return
  const outsideSet = new Set(
    rows.value
      .filter(
        (m) =>
          !m.recalled &&
          m.seq > props.room.joinedSeq &&
          (lastFetchedMinSeq <= 0 || m.seq < lastFetchedMinSeq || m.seq > lastFetchedMaxSeq),
      )
      .map((m) => m.seq),
  )
  if (!outsideSet.size) return
  const prioritized: number[] = []
  const added = new Set<number>()
  const el = stream.value
  if (el && outsideSet.size > MAX_STALE_CONVERSION_SEQS) {
    const bounds = el.getBoundingClientRect()
    for (const article of el.querySelectorAll<HTMLElement>('article[data-seq]')) {
      const seq = Number(article.dataset.seq)
      if (!outsideSet.has(seq) || added.has(seq)) continue
      const box = article.getBoundingClientRect()
      if (box.height > 0 && box.bottom > bounds.top && box.top < bounds.bottom) {
        prioritized.push(seq)
        added.add(seq)
        if (prioritized.length >= MAX_STALE_CONVERSION_SEQS) break
      }
    }
  }
  if (prioritized.length < MAX_STALE_CONVERSION_SEQS) {
    const remaining = [...outsideSet].filter((seq) => !added.has(seq)).sort((a, b) => a - b)
    const roomLeft = MAX_STALE_CONVERSION_SEQS - prioritized.length
    prioritized.push(...remaining.slice(-roomLeft))
  }
  const outsideSeqs = prioritized.sort((a, b) => a - b)
  lastOlderConversionsRefreshAt = now
  void store.refreshRoomConversions(id, outsideSeqs)
}

function retryPendingOptimisticConversions() {
  const pending = store.pendingOptimisticForRoom(id, props.room.joinedSeq)
  if (!pending.length) return
  const now = Date.now()
  const grouped = new Map<string, { kind: 'todo' | 'note' | 'orca'; targetId: string; label: string; status: OrcaConversionStatus; seqs: number[] }>()
  for (const rec of pending) {
    const key = `${rec.kind}:${rec.targetId}`
    const existing = grouped.get(key)
    if (existing) existing.seqs.push(rec.seq)
    else {
      grouped.set(key, {
        kind: rec.kind,
        targetId: rec.targetId,
        label: rec.meta?.label || 'Orca',
        status: (rec.status || 'succeeded') as OrcaConversionStatus,
        seqs: [rec.seq],
      })
    }
  }
  const waitForDesktopSync = Boolean(window.waoDesktop?.localFirst && typeof window.waoDesktop.sync === 'function')
  for (const [key, entry] of grouped) {
    const lastTry = optimisticRetryAt.get(key) ?? 0
    if (now - lastTry < OPTIMISTIC_RETRY_INTERVAL_MS) continue
    optimisticRetryAt.set(key, now)
    if (entry.kind === 'orca') {
      void store.syncOrcaConversion(props.room, entry.seqs, entry.targetId, entry.label, entry.status).then((res) => {
        if (res.degraded) {
          serverSupportsConversions = false
          return
        }
        if (res.synced) serverSupportsConversions = true
      })
    } else if (entry.kind === 'todo') {
      void store.syncTodoConversion(props.room, entry.seqs, entry.targetId, waitForDesktopSync).then((ok) => {
        if (ok) serverSupportsConversions = true
      })
    } else {
      void store.syncNoteConversion(props.room, entry.seqs, entry.targetId, waitForDesktopSync).then((ok) => {
        if (ok) serverSupportsConversions = true
      })
    }
  }
}

let orcaOpening = false
async function openOrcaConversionTarget(item: im.MessageConversion) {
  if (choosing.value || !item.mine || orcaOpening) return
  const bridge = window.waoOrcaBridge
  if (!bridge?.openBot) {
    toast('请在 Mac 客户端点击直达 Orca', 'ri-information-line')
    return
  }
  const localRecords = loadOrcaLocalRecords(me, id)
  const target = resolveOrcaJumpTarget(item, localRecords[String(item.seq)])
  if (!target) {
    toast('未找到对应的 Orca 机器人信息', 'ri-error-warning-line')
    return
  }
  orcaOpening = true
  try {
    await bridge.openBot(target)
  } catch (error) {
    const message =
      error instanceof Error
        ? error.message
        : typeof error === 'string' && error.trim()
          ? error.trim()
          : '打开 Orca 失败，请确认 Orca 正在运行'
    toast(message || '打开 Orca 失败，请确认 Orca 正在运行', 'ri-error-warning-line')
  } finally {
    orcaOpening = false
  }
}

function openConversionTarget(item: im.MessageConversion) {
  if (choosing.value) return
  if (item.kind === 'orca') {
    void openOrcaConversionTarget(item)
    return
  }
  if (!item.accessible || !item.targetRoute) return
  const icon = item.kind === 'note' ? 'ri-sticky-note-line' : 'ri-checkbox-circle-line'
  messageLinks.openSidebar({
    kind: 'workspace',
    path: item.targetRoute,
    title: item.targetTitle || (item.kind === 'note' ? '小记' : item.kind === 'task' ? '项目任务' : '个人待办'),
    icon,
  })
}

watch(
  () => store.conversionSignal,
  (signal) => {
    if (!signal || signal.roomId !== id) return
    recordConversionMutationEpoch(signal.seqs)
    const seqSet = new Set(signal.seqs)
    pageConversions.value = [
      ...pageConversions.value.filter((item) => !seqSet.has(item.seq)),
      ...signal.items.filter((item) => seqSet.has(item.seq)),
    ]
    lastRenderedPageSignature = pageContentSignature(
      rows.value,
      reactions.value,
      pageAttachments.value,
      pageConversions.value,
      pageAiAsks.value,
    )
  },
)

watch(
  () => store.conversionRefreshHint,
  (hint) => {
    if (!hint || !active() || !props.visible) return
    if (hint.roomId && hint.roomId !== id) return
    if (!hint.seqs.length) {
      void poll.trigger()
      refreshStaleLoadedConversions(true)
    }
  },
)

function captureSurvivingVisibleAnchor(
  el: HTMLElement,
  removedSeqs: Set<number>,
): { seq: number; offsetTop: number } | undefined {
  const articles = [...el.querySelectorAll<HTMLElement>('article[data-seq]')]
  if (!articles.length) return undefined
  const containerRect = el.getBoundingClientRect()
  const hasRects = containerRect.height > 0
  let firstVisibleIdx = -1
  for (let i = 0; i < articles.length; i++) {
    const item = articles[i]!
    const seq = Number(item.dataset.seq)
    if (!Number.isSafeInteger(seq) || seq <= 0) continue
    const visible = hasRects
      ? item.getBoundingClientRect().bottom > containerRect.top + 1
      : item.offsetTop + item.offsetHeight > el.scrollTop + 1
    if (!visible) continue
    if (firstVisibleIdx < 0) firstVisibleIdx = i
    if (!removedSeqs.has(seq)) {
      const offsetTop = hasRects
        ? Math.round(item.getBoundingClientRect().top - containerRect.top)
        : Math.round(item.offsetTop - el.scrollTop)
      return { seq, offsetTop }
    }
  }
  if (firstVisibleIdx > 0) {
    for (let i = firstVisibleIdx - 1; i >= 0; i--) {
      const item = articles[i]!
      const seq = Number(item.dataset.seq)
      if (Number.isSafeInteger(seq) && seq > 0 && !removedSeqs.has(seq)) {
        const offsetTop = hasRects
          ? Math.round(item.getBoundingClientRect().top - containerRect.top)
          : Math.round(item.offsetTop - el.scrollTop)
        return { seq, offsetTop }
      }
    }
  }
  return undefined
}

function restoreSurvivingAnchor(el: HTMLElement, anchor: { seq: number; offsetTop: number }) {
  const item = el.querySelector<HTMLElement>(`article[data-seq="${anchor.seq}"]`)
  if (!item) return
  const containerRect = el.getBoundingClientRect()
  const itemRect = item.getBoundingClientRect()
  const maxScroll = Math.max(0, el.scrollHeight - el.clientHeight)
  let targetTop: number | undefined
  if (containerRect.height > 0 && itemRect.height > 0) {
    const currentOffset = itemRect.top - containerRect.top
    targetTop = el.scrollTop + (currentOffset - anchor.offsetTop)
  } else if (item.offsetHeight > 0) {
    targetTop = item.offsetTop - anchor.offsetTop
  }
  if (targetTop === undefined) return
  const clamped = Math.max(0, Math.min(maxScroll, Math.round(targetTop)))
  applyingViewportRestore = true
  try {
    cancelLayoutBottomGuard()
    pinnedTop = undefined
    el.scrollTop = clamped
    recordStreamGeometry(el)
  } finally {
    queueMicrotask(() => {
      applyingViewportRestore = false
    })
  }
  saveCurrentViewport()
}

async function applyLocalDeletedSeqs(seqs: number[]) {
  const cleanSeqs = [...new Set(seqs.filter((s) => Number.isSafeInteger(s) && s > 0))]
  if (!cleanSeqs.length) return
  const seqSet = new Set(cleanSeqs)
  for (const seq of seqSet) deletedSeqsInSession.add(seq)

  const shouldStickBottom = canFollowBottom() && hasUsableStreamLayout(stream.value)
  const survivingAnchor =
    !shouldStickBottom && stream.value
      ? captureSurvivingVisibleAnchor(stream.value, seqSet)
      : undefined

  let rowsChanged = false
  const nextRows: im.Message[] = []
  for (const row of rows.value) {
    if (seqSet.has(row.seq)) {
      rowsChanged = true
      continue
    }
    if (row.replySeq && seqSet.has(row.replySeq)) {
      rowsChanged = true
      nextRows.push({
        ...row,
        quoteDeleted: true,
        quote: '原消息已删除',
        quoteFileName: null,
        quoteMediaType: null,
        quoteFileIdx: null,
      })
    } else {
      nextRows.push(row)
    }
  }

  if (rowsChanged) {
    rows.value = nextRows
    reactions.value = reactions.value.filter((r) => !seqSet.has(r.seq))
    pageAttachments.value = pageAttachments.value.filter((a) => !seqSet.has(a.seq))
    pageConversions.value = pageConversions.value.filter((c) => !seqSet.has(c.seq))
    pageAiAsks.value = pageAiAsks.value.filter((a) => !seqSet.has(a.answerSeq))
    lastRenderedPageSignature = pageContentSignature(
      rows.value,
      reactions.value,
      pageAttachments.value,
      pageConversions.value,
      pageAiAsks.value,
    )
    renderedPageEtag = ''
  }

  if (selected.value.some((s) => seqSet.has(s))) {
    selected.value = selected.value.filter((s) => !seqSet.has(s))
    if (lastAnchorSeq.value !== null && seqSet.has(lastAnchorSeq.value)) {
      lastAnchorSeq.value = selected.value.length ? selected.value[selected.value.length - 1]! : null
    }
  }

  if (editing.value && seqSet.has(editing.value.seq)) {
    void finishMessageEdit()
    toast('正在编辑的消息已被删除', 'ri-information-line')
  }

  if (pendingAnchor && seqSet.has(pendingAnchor.seq)) {
    const replacement =
      rows.value.find((m) => m.seq > pendingAnchor!.seq) ??
      [...rows.value].reverse().find((m) => m.seq < pendingAnchor!.seq)
    if (replacement) {
      pendingAnchor = { ...pendingAnchor, seq: replacement.seq }
    } else {
      cancelPendingAnchorRestore()
      store.clearRoomViewport(id)
    }
  }

  if (!rowsChanged) return
  await nextTick()
  if (!active()) return
  if (shouldStickBottom) {
    bottom()
    if (sameLogin() && ready.value) {
      store.saveRoomViewport(props.room, { mode: 'bottom' })
    }
  } else if (survivingAnchor && stream.value) {
    restoreSurvivingAnchor(stream.value, survivingAnchor)
  }
}

async function confirmDeleteMessages(messages: im.Message[]) {
  const seen = new Set<number>()
  const targets: im.Message[] = []
  for (const m of messages) {
    if (!canDeleteMessage(m) || seen.has(m.seq)) continue
    seen.add(m.seq)
    targets.push(m)
  }
  targets.sort((a, b) => a.seq - b.seq)
  if (!targets.length || busy.value || !active()) return
  messageMenu.value?.close()

  const count = targets.length
  const scopeText = isGroupRoom.value ? '群内所有成员的聊天界面' : '双方聊天界面'
  const confirmed = await confirmDialog(
    count === 1
      ? {
          title: '删除消息',
          description: `删除后，该消息将从${scopeText}中不再显示，原始记录仍会在服务端保留。`,
          confirmLabel: '确认删除',
          danger: true,
        }
      : {
          title: '删除选中的消息',
          description: `确定删除选中的 ${count} 条消息？删除后将在${scopeText}中不再显示，原始记录仍会在服务端保留。`,
          confirmLabel: `删除 ${count} 条消息`,
          danger: true,
        },
  )
  if (!confirmed || !active() || busy.value) return

  const seqs = targets.map((m) => m.seq)
  busy.value = true
  multiAction.value = 'delete'
  failure.value = ''
  try {
    await store.deleteMessages(id, seqs)
    if (!active()) return
    if (choosing.value) exitMultiSelect()
    toast(count > 1 ? `已删除 ${count} 条消息` : '消息已删除', 'ri-delete-bin-line')
  } catch (error) {
    if (active()) {
      const errStatus =
        (error as { status?: number; response?: { status?: number } })?.response?.status ??
        (error as { status?: number; response?: { status?: number } })?.status
      const rawMsg = error instanceof Error ? error.message : ''
      const msg =
        errStatus === 404 && (!rawMsg || /status code 404/i.test(rawMsg))
          ? '当前服务端暂不支持删除消息，请稍后再试'
          : reporting(error)
      failure.value = msg
      toast('删除消息失败：' + msg, 'ri-error-warning-line', { tone: 'error', duration: 4000 })
    }
  } finally {
    busy.value = false
    multiAction.value = null
  }
}

watch(
  () => store.messageRefreshHint,
  (hint) => {
    if (!hint || !active() || !props.visible) return
    if (hint.roomId && hint.roomId !== id) return
    void poll.trigger(true)
  },
)

watch(
  () => store.messageDeleteSignal,
  (signal) => {
    if (!signal || !active() || signal.roomId !== id) return
    void applyLocalDeletedSeqs(signal.seqs)
  },
)

watch(
  () => store.threadSummaryHint,
  (hint) => {
    if (!hint || !active()) return
    if (hint.roomId !== id) return
    onBranchSummaryUpdated(hint.rootSeq, hint.threadSummary)
  },
)

watch(
  () => store.threadMessageHint,
  (hint) => {
    if (!hint || !active()) return
    if (hint.roomId !== id || !hint.message) return
    if (activeBranchRootSeq.value === hint.rootSeq) {
      markBranchSeen(id, hint.rootSeq, hint.message.seq)
    } else if (hint.message.senderId !== me) {
      recordBranchIncoming(id, hint.rootSeq, hint.message.seq)
    }
  },
)

// 复用任务写入队列。未确认的写入只重试原任务，避免弱网重复添加。
const inboxTasks = new Map<string, string>()
const pendingInboxImages = new Map<string, Map<string, string>>()
const conversionInFlight = reactive(new Set<string>())
function conversionLockKey(seq: number, kind: 'todo' | 'note'): string {
  return `${seq}:${kind}`
}
function isConversionBusy(seq: number, kind: 'todo' | 'note'): boolean {
  return seq > 0 && conversionInFlight.has(conversionLockKey(seq, kind))
}
function ownConversionForMessage(
  seq: number,
  kind: 'todo' | 'note',
): im.MessageConversion | undefined {
  if (!(seq > 0)) return undefined
  const list = conversionsBySeq.value.get(seq) ?? []
  const candidates = list.filter((item) => {
    if (item.status === 'revoked' || !item.mine) return false
    if (kind === 'todo') return item.kind === 'todo' || item.kind === 'task'
    return item.kind === 'note'
  })
  if (!candidates.length) return undefined
  if (kind === 'todo') {
    const personal = candidates.filter((item) => item.kind === 'todo')
    if (personal.length) return personal[personal.length - 1]
  }
  return candidates[candidates.length - 1]
}
async function cancelMessageConversion(
  m: im.Message,
  kind: 'todo' | 'note',
  conversion: im.MessageConversion,
) {
  const seq = m.seq
  if (!(seq > 0) || !active()) return
  const key = selectionKey([m])
  const targetId = conversion.targetId || ''
  const isOptimisticOnly = conversion.id.startsWith('optimistic:')
  messageMenu.value?.close()
  failure.value = ''
  try {
    if (isOptimisticOnly) {
      if (targetId) {
        if (kind === 'todo') {
          await data.deleteTask(targetId).catch(() => false)
        } else {
          await data.deleteDoc(targetId).catch((error) => {
            const status = (error as { status?: number; response?: { status?: number } })
            if ((status.status ?? status.response?.status) !== 404) throw error
          })
        }
      }
      if (!active()) return
      if (targetId) {
        store.resolveOptimisticConversions(id, props.room.joinedSeq, [seq], kind, targetId)
      }
    } else {
      try {
        await im.deleteConversion(id, seq, conversion.id, { deleteTarget: true })
      } catch (error) {
        const status = (error as { status?: number; response?: { status?: number } })
        if ((status.status ?? status.response?.status) !== 404) throw error
      }
      if (!active()) return
      if (targetId) {
        if (kind === 'todo') data.evictDeletedTaskLocal(targetId)
        else data.evictDeletedDocLocal(targetId)
      }
      const matchesTarget = (c: im.MessageConversion) =>
        Boolean(targetId) &&
        c.targetId === targetId &&
        (kind === 'todo' ? c.kind === 'todo' || c.kind === 'task' : c.kind === 'note')
      const affectedSeqs = [
        ...new Set([
          seq,
          ...pageConversions.value.filter(matchesTarget).map((c) => c.seq),
        ]),
      ]
      const affectedSet = new Set(affectedSeqs)
      const remaining = pageConversions.value.filter((c) => {
        if (!affectedSet.has(c.seq)) return false
        if (c.id === conversion.id) return false
        if (matchesTarget(c)) return false
        return true
      })
      if (targetId) {
        store.resolveOptimisticConversions(id, props.room.joinedSeq, affectedSeqs, kind, targetId)
      }
      store.applyRoomConversions(id, affectedSeqs, remaining)
      store.notifyPeerConversionsChanged(id, affectedSeqs)
    }
    if (kind === 'todo') {
      inboxTasks.delete(key)
      pendingInboxImages.delete(key)
      toast('已取消待办', 'ri-checkbox-circle-line')
    } else {
      pendingDirectNoteIds.delete(key)
      pendingDirectNoteImages.delete(key)
      toast('已取消小记', 'ri-sticky-note-line')
    }
  } catch (error) {
    if (active()) {
      const msg = reporting(error)
      failure.value = msg
      toast((kind === 'todo' ? '取消待办失败：' : '取消小记失败：') + msg, 'ri-error-warning-line', {
        tone: 'error',
        duration: 4000,
      })
    }
  }
}
async function toggleTodo(m: im.Message) {
  const seq = m.seq
  if (!(seq > 0) || !active()) return
  const lockKey = conversionLockKey(seq, 'todo')
  if (conversionInFlight.has(lockKey)) return
  conversionInFlight.add(lockKey)
  try {
    const existing = ownConversionForMessage(seq, 'todo')
    if (existing) {
      await cancelMessageConversion(m, 'todo', existing)
    } else {
      await toInbox([m])
    }
  } finally {
    conversionInFlight.delete(lockKey)
  }
}
async function toggleNote(m: im.Message) {
  const seq = m.seq
  if (!(seq > 0) || !active()) return
  const lockKey = conversionLockKey(seq, 'note')
  if (conversionInFlight.has(lockKey)) return
  conversionInFlight.add(lockKey)
  try {
    const existing = ownConversionForMessage(seq, 'note')
    if (existing) {
      await cancelMessageConversion(m, 'note', existing)
    } else {
      await toNote([m])
    }
  } finally {
    conversionInFlight.delete(lockKey)
  }
}
async function toInbox(messages: im.Message[]) {
  const ordered = normalizeActionMessages(messages)
  if (busy.value || !active() || !ordered.length) return
  if (ordered.length > MAX_ORCA_SELECT_MESSAGES) {
    toast(`单次最多选择 ${MAX_ORCA_SELECT_MESSAGES} 条消息`, 'ri-information-line')
    return
  }
  const key = selectionKey(ordered)
  const seqs = ordered.map((m) => m.seq)
  let title = ''
  busy.value = true
  multiAction.value = 'todo'
  failure.value = ''
  try {
    let taskId = inboxTasks.get(key)
    const existingTask = taskId ? data.taskById(taskId) : undefined
    if (taskId && existingTask) {
      title = existingTask.title
      if (data.taskSaveState(taskId) !== 'saved') await data.flushTask(taskId)
      if (!active()) return
      if (data.taskSaveState(taskId) !== 'saved') throw new Error('任务尚未同步，请在收集箱重试')
      pendingInboxImages.delete(key)
    } else {
      let imageCache = pendingInboxImages.get(key)
      if (!imageCache) {
        imageCache = new Map<string, string>()
        pendingInboxImages.set(key, imageCache)
      }
      const imageUrls = await materializeChatAttachments({
        roomId: id,
        target: 'todo',
        messages: ordered,
        attachmentsFor: messageAttachmentsFor,
        cache: imageCache,
      })
      if (!active()) return
      const payload = buildChatTodoPayload({
        roomId: id,
        roomTitle: props.title,
        messages: ordered,
        attachmentsFor: messageAttachmentsFor,
        segmentsFor: (m) => messageSegments.value.get(m.seq),
        imageUrls,
      })
      if (!payload.title.trim() && !payload.desc.trim()) return
      title = payload.title
      const result = await data.addTask({
        title: payload.title,
        desc: payload.desc,
        owner: me,
        project: '',
        pr: 'P2',
        due: '',
        sourceConversation: { roomId: id, seqs },
      })
      if (!active()) return
      taskId = result.task.id
      inboxTasks.set(key, taskId)
      if (!result.persisted) throw new Error('任务尚未同步，请在收集箱重试')
      pendingInboxImages.delete(key)
    }
    if (taskId) {
      store.stageOptimisticConversions(props.room, seqs, {
        kind: 'todo',
        targetId: taskId,
        creatorId: me,
        creatorName: session.account?.member.name || '我',
        status: 'active',
        targetTitle: title,
        targetStatus: '待办',
        targetRoute: '/todo?task=' + taskId,
      })
      if (window.waoDesktop?.localFirst && typeof window.waoDesktop.sync === 'function') {
        void store.syncTodoConversion(props.room, seqs, taskId, true).then((ok) => {
          if (ok) serverSupportsConversions = true
        })
      } else {
        const ok = await store.syncTodoConversion(props.room, seqs, taskId, false)
        if (ok) serverSupportsConversions = true
      }
    }
    choosing.value = false
    selected.value = []
    todoSplitMenuOpen.value = false
    chooseMoreMenuOpen.value = false
    toast(
      seqs.length > 1 ? `已合并 ${seqs.length} 条消息并创建 1 条任务` : '任务已添加到我的收集箱',
      'ri-checkbox-circle-line',
    )
  } catch (error) {
    if (active()) {
      const msg = reporting(error)
      failure.value = msg
      toast('转任务失败：' + msg, 'ri-error-warning-line', { tone: 'error', duration: 4000 })
    }
  } finally {
    busy.value = false
    multiAction.value = null
  }
}
async function toInboxSplit(messages: im.Message[]) {
  const ordered = normalizeActionMessages(messages).filter((m) => canSaveToNote(m))
  if (busy.value || !active() || !ordered.length) return
  if (ordered.length > MAX_SPLIT_TODO_MESSAGES) {
    toast(`逐条拆转单次最多支持 ${MAX_SPLIT_TODO_MESSAGES} 条消息`, 'ri-information-line')
    return
  }
  todoSplitMenuOpen.value = false
  busy.value = true
  multiAction.value = 'todo'
  failure.value = ''
  try {
    const summary = await runSplitTodoBatch(ordered, async (m) => {
      const single = [m]
      const key = selectionKey(single)
      let taskId = inboxTasks.get(key)
      let title = ''
      const existingTask = taskId ? data.taskById(taskId) : undefined
      if (taskId && existingTask) {
        title = existingTask.title
        if (data.taskSaveState(taskId) !== 'saved') await data.flushTask(taskId)
        if (!active()) throw new Error('会话已切换')
        if (data.taskSaveState(taskId) !== 'saved') throw new Error('任务尚未同步，请在收集箱重试')
        pendingInboxImages.delete(key)
      } else {
        let imageCache = pendingInboxImages.get(key)
        if (!imageCache) {
          imageCache = new Map<string, string>()
          pendingInboxImages.set(key, imageCache)
        }
        const imageUrls = await materializeChatAttachments({
          roomId: id,
          target: 'todo',
          messages: single,
          attachmentsFor: messageAttachmentsFor,
          cache: imageCache,
        })
        if (!active()) throw new Error('会话已切换')
        const payload = buildChatTodoPayload({
          roomId: id,
          roomTitle: props.title,
          messages: single,
          attachmentsFor: messageAttachmentsFor,
          segmentsFor: (msg) => messageSegments.value.get(msg.seq),
          imageUrls,
        })
        if (!payload.title.trim() && !payload.desc.trim()) {
          throw new Error('消息没有可转为待办的内容')
        }
        title = payload.title
        const result = await data.addTask({
          title: payload.title,
          desc: payload.desc,
          owner: me,
          project: '',
          pr: 'P2',
          due: '',
          sourceConversation: { roomId: id, seqs: [m.seq] },
        })
        if (!active()) throw new Error('会话已切换')
        taskId = result.task.id
        inboxTasks.set(key, taskId)
        if (!result.persisted) throw new Error('任务尚未同步，请在收集箱重试')
        pendingInboxImages.delete(key)
      }
      if (taskId) {
        store.stageOptimisticConversions(props.room, [m.seq], {
          kind: 'todo',
          targetId: taskId,
          creatorId: me,
          creatorName: session.account?.member.name || '我',
          status: 'active',
          targetTitle: title,
          targetStatus: '待办',
          targetRoute: '/todo?task=' + taskId,
        })
        if (window.waoDesktop?.localFirst && typeof window.waoDesktop.sync === 'function') {
          void store.syncTodoConversion(props.room, [m.seq], taskId, true).then((ok) => {
            if (ok) serverSupportsConversions = true
          })
        } else {
          const ok = await store.syncTodoConversion(props.room, [m.seq], taskId, false)
          if (ok) serverSupportsConversions = true
        }
      }
      return taskId
    })
    if (!active()) return
    const okCount = summary.succeeded.length
    const failCount = summary.failed.length
    if (failCount === 0 && okCount > 0) {
      exitMultiSelect()
      toast(`已拆分为 ${okCount} 条待办`, 'ri-checkbox-circle-line')
    } else if (okCount > 0 && failCount > 0) {
      selected.value = summary.failed.map((item) => item.seq)
      toast(`已拆分为 ${okCount} 条待办，${failCount} 条失败`, 'ri-error-warning-line', {
        tone: 'error',
        duration: 4000,
      })
    } else if (failCount > 0) {
      const firstMsg = reporting(summary.failed[0]?.error)
      failure.value = firstMsg
      toast(`逐条拆转失败（${failCount} 条）：${firstMsg}`, 'ri-error-warning-line', {
        tone: 'error',
        duration: 4000,
      })
    }
  } finally {
    busy.value = false
    multiAction.value = null
  }
}
function canSaveToNote(m: im.Message, pending?: Outgoing) {
  if (m.recalled) return false
  return Boolean(
    m.body?.trim() ||
      m.richBody?.trim() ||
      messageAttachmentsFor(m).length > 0 ||
      (pending?.files?.length ?? 0) > 0,
  )
}
const pendingDirectNoteIds = new Map<string, string>()
const pendingDirectNoteImages = new Map<string, Map<string, string>>()
async function toNote(messages: im.Message[]) {
  const ordered = normalizeActionMessages(messages).filter((m) => canSaveToNote(m))
  if (busy.value || !active() || !ordered.length) return
  if (ordered.length > MAX_ORCA_SELECT_MESSAGES) {
    toast(`单次最多选择 ${MAX_ORCA_SELECT_MESSAGES} 条消息`, 'ri-information-line')
    return
  }
  const key = selectionKey(ordered)
  const seqs = ordered.map((m) => m.seq)
  let targetNoteId = pendingDirectNoteIds.get(key)
  if (!targetNoteId) {
    targetNoteId = crypto.randomUUID().replace(/-/g, '')
    pendingDirectNoteIds.set(key, targetNoteId)
  }
  let imageCache = pendingDirectNoteImages.get(key)
  if (!imageCache) {
    imageCache = new Map<string, string>()
    pendingDirectNoteImages.set(key, imageCache)
  }
  messageMenu.value?.close()
  busy.value = true
  multiAction.value = 'note'
  failure.value = ''
  try {
    const imageUrls = await materializeChatAttachments({
      roomId: id,
      target: 'note',
      messages: ordered,
      attachmentsFor: messageAttachmentsFor,
      cache: imageCache,
    })
    if (!active()) return
    const payload = buildChatNotePayload({
      roomId: id,
      roomTitle: props.title,
      messages: ordered,
      attachmentsFor: messageAttachmentsFor,
      segmentsFor: (m) => messageSegments.value.get(m.seq),
      imageUrls,
    })
    if (!payload.markdown.trim()) return
    const savedId = await data.addNote(
      payload.markdown,
      payload.title,
      targetNoteId,
      undefined,
      undefined,
      {
        autoTitle: false,
        autoPolish: false,
        autoPolishDisabled: true,
        sourceConversation: { roomId: id, seqs },
        requirePersisted: true,
      },
    )
    if (!active()) return
    if (!savedId) throw new Error('小记保存未确认，请稍后重试')
    pendingDirectNoteIds.delete(key)
    pendingDirectNoteImages.delete(key)
    store.stageOptimisticConversions(props.room, seqs, {
      kind: 'note',
      targetId: savedId,
      creatorId: me,
      creatorName: session.account?.member.name || '我',
      status: 'active',
      targetTitle: payload.title,
      targetStatus: null,
      targetRoute: '/notes?note=' + savedId,
    })
    void store.syncNoteConversion(
      props.room,
      seqs,
      savedId,
      Boolean(window.waoDesktop?.localFirst && typeof window.waoDesktop.sync === 'function'),
    ).then((ok) => {
      if (ok) serverSupportsConversions = true
    })
    choosing.value = false
    selected.value = []
    toast(
      seqs.length > 1 ? `已合并 ${seqs.length} 条消息并存为 1 条小记` : '已保存到小记',
      'ri-sticky-note-line',
    )
  } catch (error) {
    if (active()) {
      const msg = reporting(error)
      failure.value = msg
      toast('转小记失败：' + msg, 'ri-error-warning-line', { tone: 'error', duration: 4000 })
    }
  } finally {
    busy.value = false
    multiAction.value = null
  }
}
async function save() {
  if (!summary.value.trim() || busy.value) return
  if (noteSelection !== selectionKey(chosen.value)) {
    failure.value = '选中的消息已变化，请重新核对原文再保存'
    return
  }
  const seqs = chosen.value.map((m) => m.seq).filter((seq) => seq > 0)
  busy.value = true
  failure.value = ''
  try {
    const key = await data.addNote(
      summary.value,
      props.title + ' · 讨论记录',
      noteId.value,
      undefined,
      undefined,
      {
        autoTitle: false,
        autoPolish: false,
        autoPolishDisabled: true,
        ...(seqs.length ? { sourceConversation: { roomId: id, seqs } } : {}),
        requirePersisted: true,
      },
    )
    if (!active()) return
    if (!key) throw new Error('小记保存未确认，请稍后重试')
    saved.value = true
    noteDrafts.remove(noteSelection)
    draftChanged.value = false
    if (seqs.length) {
      store.stageOptimisticConversions(props.room, seqs, {
        kind: 'note',
        targetId: key,
        creatorId: me,
        creatorName: session.account?.member.name || '我',
        status: 'active',
        targetTitle: props.title + ' · 讨论记录',
        targetStatus: null,
        targetRoute: '/notes?note=' + key,
      })
      void store.syncNoteConversion(
        props.room,
        seqs,
        key,
        Boolean(window.waoDesktop?.localFirst && typeof window.waoDesktop.sync === 'function'),
      ).then((ok) => {
        if (ok) serverSupportsConversions = true
      })
    }
    toast('已存为小记', 'ri-sticky-note-line')
  } catch (e) {
    if (active()) {
      const msg = reporting(e)
      failure.value = msg
      toast('存为小记失败：' + msg, 'ri-error-warning-line', { tone: 'error', duration: 4000 })
    }
  } finally {
    busy.value = false
  }
}
const pageRefreshMs = 4500
const aiAskRefreshMs = 1500
const hiddenTabRefreshMs = 120_000
const poll = createVisibilityPoller(
  () => (props.visible ? reload() : Promise.resolve()),
  () => {
    if (!props.visible) return hiddenTabRefreshMs
    if (issue.value) return 5000
    if (hasActiveAiAsk.value || hasActiveOrcaTwin.value) return aiAskRefreshMs
    return hasNewer.value && pageEnd.value === undefined ? 500 : pageRefreshMs
  },
  document,
  () => false,
  () => null,
)
watch([hasActiveAiAsk, hasActiveOrcaTwin], () => {
  if (props.visible) poll.reschedule()
})
watch(
  () => props.room.lastSeq,
  async (seq) => {
    if (document.hidden || seq === lastLoaded.value || pageEnd.value !== undefined) return
    if (seq < lastLoaded.value) {
      if (!ready.value) return
      await reload({ force: true })
      return
    }
    await reload()
    // The inbox can observe a commit before the latest-page response contains it.
    if (hasNewer.value) poll.reschedule()
  },
)
watch(
  () =>
    outgoing.value
      .map((e) => e.seq)
      .filter(Boolean)
      .join(','),
  (value) => {
    if (value) void poll.trigger(true)
  },
)
watch(
  () => props.visible,
  (visible) => {
    if (!visible) {
      poll.stop()
      flushPersist()
      pendingBottomRestore = false
      cancelPendingBottomSettle()
      cancelLayoutBottomGuard()
      saveCurrentViewport(true)
      return
    }
    if (props.focusMessage) return
    const saved = store.getRoomViewport(props.room)
    if (saved?.mode === 'anchor') {
      pendingBottomRestore = false
      pendingAnchor = {
        seq: saved.seq,
        offsetTop: saved.offsetTop,
        scrollTop: saved.scrollTop,
        pageEnd: saved.pageEnd,
      }
      away.value = true
    } else if (!away.value && pageEnd.value === undefined) {
      pendingBottomRestore = true
    }
  },
  { flush: 'sync' },
)
watch(
  () => props.visible,
  (visible) => {
    if (!visible) return
    poll.start(false)
    void focusComposer()
    if (props.focusMessage) {
      pendingBottomRestore = false
      void poll.trigger()
      return
    }
    const saved = store.getRoomViewport(props.room)
    if (!pendingBottomRestore && (pendingAnchor || away.value || saved?.mode === 'anchor')) {
      if (!pendingAnchor && saved?.mode === 'anchor') {
        pendingAnchor = {
          seq: saved.seq,
          offsetTop: saved.offsetTop,
          scrollTop: saved.scrollTop,
          pageEnd: saved.pageEnd,
        }
        away.value = true
      }
      void restoreSavedViewport()
      void poll.trigger()
    } else {
      pendingBottomRestore = false
      openLatest()
    }
  },
  { flush: 'post' },
)
watch(
  () => store.recentPage(props.room),
  (entry) => {
    if (!entry || ready.value || !active()) return
    void store.warmRoomImages(id, entry.page)
    rows.value = [...entry.page.messages]
    reactions.value = [...entry.page.reactions]
    pageAttachments.value = [...(entry.page.attachments ?? [])]
    pageConversions.value = [...(entry.page.conversions ?? [])]
    pageAiAsks.value = [...(entry.page.aiAsks ?? [])]
    if (Array.isArray(entry.page.conversions)) serverSupportsConversions = true
    if (entry.page.messages.length) {
      lastFetchedMinSeq = entry.page.messages[0]!.seq
      lastFetchedMaxSeq = entry.page.messages[entry.page.messages.length - 1]!.seq
    }
    lastRenderedPageSignature = pageContentSignature(rows.value, reactions.value, pageAttachments.value, pageConversions.value, pageAiAsks.value)
    hasOlder.value = hasOlderInPage(entry.page.messages, props.room.joinedSeq)
    outbox.reconcile(id, entry.page.messages)
    ready.value = true
    void nextTick(() => {
      if (!active()) return
      if (props.focusMessage) return
      if (pendingAnchor) {
        void restoreSavedViewport()
      } else {
        bottom()
        autoReadVisible()
      }
    })
  },
)
watch(
  () => router.currentRoute.value.name,
  (name) => {
    if (!['communication', 'communication-window'].includes(String(name)) || props.focusMessage) return
    const saved = store.getRoomViewport(props.room)
    if (!pendingBottomRestore && (pendingAnchor || away.value || saved?.mode === 'anchor')) {
      if (!pendingAnchor && saved?.mode === 'anchor') {
        pendingAnchor = {
          seq: saved.seq,
          offsetTop: saved.offsetTop,
          scrollTop: saved.scrollTop,
          pageEnd: saved.pageEnd,
        }
        away.value = true
      }
      void nextTick(() => {
        void restoreSavedViewport()
      })
    } else {
      void nextTick(openLatest)
    }
  },
)
function leaveHistory() {
  const paged = pageEnd.value !== undefined
  ++jumpRequest
  advanceTo = 0
  pageEnd.value = undefined
  away.value = false
  newCount.value = 0
  return paged
}
function openLatest() {
  clearTouchScrollProtection()
  cancelPendingAnchorRestore()
  resetIntent()
  const leavingHistoryPage = leaveHistory()
  pendingBottomRestore = !hasUsableStreamLayout(stream.value)
  bottom({ force: true })
  trimBottomRowsAndKeepBottom()
  store.saveRoomViewport(props.room, { mode: 'bottom' })
  autoReadVisible()
  scheduleBottomSettle()
  if (leavingHistoryPage || hasNewer.value) void reload({ force: true })
  else void poll.trigger()
}
function jumpToLatest() {
  clearTouchScrollProtection()
  cancelPendingAnchorRestore()
  resetIntent()
  if (groupTabActive.value) groupTabs.value?.openMessages()
  if (drawerCoversStream()) drawer.value = ''
  if (expanded.value) expanded.value = false
  const leavingHistoryPage = leaveHistory()
  pendingBottomRestore = !hasUsableStreamLayout(stream.value)
  bottom({ force: true })
  trimBottomRowsAndKeepBottom()
  store.saveRoomViewport(props.room, { mode: 'bottom' })
  autoReadVisible()
  scheduleBottomSettle()
  const needsForceReload = !ready.value || leavingHistoryPage || hasNewer.value
  const triggerLatestSync = () => {
    if (!active() || away.value || pendingAnchor || pageEnd.value !== undefined) return
    if (needsForceReload) void reload({ force: true })
    else if (document.hidden) void reload()
    else void poll.trigger(true)
  }
  if (stream.value?.getClientRects().length) {
    triggerLatestSync()
  } else {
    void nextTick(triggerLatestSync)
  }
}
defineExpose({ openLatest, jumpToLatest, focusComposer, reopenMessage, reopenBranch: openBranchByRootSeq, closeBranch: closeBranchDrawer })
let blurredAtSeq = props.room.lastSeq
function leaveWindow() {
  blurredAtSeq = props.room.lastSeq
  windowFocused.value = false
  typingSender.stop()
  nativeTypingPoller.sync()
  resetIntent()
  cancelHoverMoveRaf()
  if (!reactionMessage.value && contextMenuSeq.value === null) {
    hoveredRowKey.value = null
    if (focusedRowKey.value !== toolbarAnchorRowKey.value) {
      toolbarAnchorRowKey.value = null
      clearRowHoverPosition(activeMessageRow)
      clearHoverGeometryCache()
      hoverToolbarLocked.value = false
    }
  }
}
function focusWindow() {
  windowFocused.value = true
  nativeTypingPoller.sync()
  const native = isNativeChatProtocol()
  const canRead = readingSurface()
  const stickyBottom = !away.value && !pendingAnchor && pageEnd.value === undefined
  const shouldOpenLatest =
    stickyBottom &&
    canRead &&
    ((props.room.unread && props.room.lastSeq > blurredAtSeq) || hasNewer.value)
  if (shouldOpenLatest) openLatest()
  else {
    if (stickyBottom && props.visible && !document.hidden) followLatest()
    autoReadVisible()
  }
  if (canRead) {
    if (native) {
      void store.syncOptimisticConversionsFromBridge(false)
    }
    if (!shouldOpenLatest && (native || (hasNewer.value && pageEnd.value === undefined))) {
      void poll.trigger()
    }
    refreshStaleLoadedConversions(true)
  }
  updateReadingLock()
}
function visibilityChanged() {
  if (document.hidden) {
    typingSender.stop()
    resetIntent()
    saveCurrentViewport(true)
  } else if (readingSurface()) {
    const stickyBottom = !away.value && !pendingAnchor && pageEnd.value === undefined
    if (stickyBottom && ((props.room.unread && props.room.lastSeq > blurredAtSeq) || hasNewer.value)) {
      openLatest()
    } else {
      if (stickyBottom) followLatest()
      autoReadVisible()
    }
    if (isNativeChatProtocol()) {
      void store.syncOptimisticConversionsFromBridge(false)
    }
    refreshStaleLoadedConversions(true)
  } else if (!document.hidden && props.visible && !away.value && !pendingAnchor && pageEnd.value === undefined) {
    followLatest()
  }
  nativeTypingPoller.sync()
  updateReadingLock()
}
// Signal the visible conversation across main and detached windows without storing a stale focus flag.
let releaseReading: (() => void) | undefined
function updateReadingLock() {
  if (!navigator.locks) return
  if (readingSurface() && !away.value) {
    if (releaseReading) return
    const held = new Promise<void>(resolve => { releaseReading = resolve })
    const name = 'wao.im.reading.' + session.account?.accountId + ':' + me + ':' + id
    void navigator.locks.request(name, { mode: 'shared' }, () => held).catch(() => {})
  } else {
    releaseReading?.()
    releaseReading = undefined
  }
}
watch(previewSource, updateReadingLock, { flush: 'post' })
watch([away, drawer, groupTabActive, expanded, () => props.visible, () => router.currentRoute.value.fullPath], () => {
  if (!props.visible) directMenuOpen.value = false
  syncStreamVisibility()
  updateReadingLock()
  autoReadVisible()
  void nextTick(syncDrawerScrollFades)
}, { flush: 'post' })
watch([directTwinModalOpen, () => props.people.length, () => roomBots.value.length], () => {
  void nextTick(syncDrawerScrollFades)
})
watch(
  [
    showFormat,
    formatted,
    composeMultiline,
    expanded,
    reply,
    pendingReplyNonce,
    () => attachments.value.length,
    choosing,
    customComposeHeight,
    captureHelp,
    failure,
    attachmentDraftIssue,
  ],
  () => {
    armLayoutBottomGuard()
  },
  { flush: 'sync' },
)
let streamResize: ResizeObserver | undefined
let streamResizeRaf = 0
let streamResizeQueued = false
function onStreamMediaLoad(event: Event) {
  if (!(event.target instanceof HTMLImageElement)) return
  scheduleMicroFollowLatest()
}
function onVisualViewportResize() {
  if (!active() || !props.visible || document.hidden) return
  const vv = window.visualViewport
  if (vv && Math.abs(vv.scale - 1) > 0.01) return
  scheduleSyncEditorSize()
  if (canFollowBottom()) {
    scheduleFollowLatest()
  }
}
onMounted(() => {
  stream.value?.addEventListener('load', onStreamMediaLoad, true)
  recordStreamGeometry(stream.value)
  if (stream.value && typeof ResizeObserver !== 'undefined') {
    streamResize = new ResizeObserver(() => {
      if (streamResizeQueued) return
      const run = () => {
        streamResizeQueued = false
        streamResizeRaf = 0
        if (!active()) return
        syncStreamVisibility()
        const el = stream.value
        if (pendingAnchor && props.visible) void restoreSavedViewport()
        else if (
          (pendingBottomRestore || bottomSettlePending) &&
          props.visible &&
          !away.value &&
          pageEnd.value === undefined &&
          !isTouchScrollProtected()
        ) {
          if (hasUsableStreamLayout(el)) {
            bottom()
            autoReadVisible()
            bottomSettlePending = false
          }
        } else if (props.visible && !document.hidden && canFollowBottom() && hasUsableStreamLayout(el)) {
          bottom()
          if (sameLogin() && ready.value) {
            store.saveRoomViewport(props.room, { mode: 'bottom' })
          }
        } else if (hasUsableStreamLayout(el)) {
          recordStreamGeometry(el)
        }
        schedulePlaceTools()
      }
      if (typeof requestAnimationFrame === 'function') {
        streamResizeQueued = true
        const id = requestAnimationFrame(run)
        if (streamResizeQueued) streamResizeRaf = id
      } else {
        run()
      }
    })
    streamResize.observe(stream.value)
  }
  void prepareChatEmoji()
  void refreshRoomBots()
  void focusComposer({ atEnd: true })
  updateReadingLock()
  window.addEventListener('focus', focusWindow)
  window.addEventListener('blur', updateReadingLock)
  document.addEventListener('visibilitychange', visibilityChanged)
  window.addEventListener('blur', leaveWindow)
  window.addEventListener('beforeunload', stopTypingBeforeUnload)
  window.addEventListener('pagehide', stopTypingBeforeUnload)
  window.addEventListener('resize', scheduleSyncEditorSize)
  window.addEventListener('resize', syncDrawerScrollFades)
  window.addEventListener('keydown', onWindowKeydown)
  window.visualViewport?.addEventListener('resize', onVisualViewportResize)
  nativeTypingPoller.sync()
  const needsAnchorWindowFetch =
    Boolean(pendingAnchor && !props.focusMessage && !rows.value.some((m) => m.seq === pendingAnchor!.seq))
  if (pendingAnchor && !props.focusMessage) {
    void nextTick(() => {
      void restoreSavedViewport()
    })
  } else if (cached) {
    bottom()
    void nextTick(() => {
      if (!active()) return
      followLatest()
      autoReadVisible()
    })
  }
  const fresh =
    !needsAnchorWindowFetch &&
    ((initialViewportSnapshot && lastLoaded.value === props.room.lastSeq) ||
      (cached && Date.now() - cached.fetchedAt < pageRefreshMs && lastLoaded.value === props.room.lastSeq))
  poll.start(!needsAnchorWindowFetch && !fresh)
})
onBeforeUnmount(() => {
  flushPersist()
  cancelSyncEditorSizeRaf()
  cancelRichHeightRaf()
  clearHoverGeometryCache()
  clearRowHoverPosition(activeMessageRow)
  trimmingBottomRows = false
  pendingBottomRestore = false
  cancelPendingBottomSettle()
  cancelLayoutBottomGuard()
  cancelScheduledFollowLatest()
  clearTouchScrollProtection()
  saveCurrentViewport(true)
  stream.value?.removeEventListener('load', onStreamMediaLoad, true)
  clearTimeout(streamScrollIdleTimer)
  streamScrollIdleTimer = undefined
  streamScrolling = false
  placeToolsQueued = false
  if (placeToolsRaf) {
    cancelAnimationFrame(placeToolsRaf)
    placeToolsRaf = 0
  }
  streamResize?.disconnect()
  streamResizeQueued = false
  if (streamResizeRaf) {
    cancelAnimationFrame(streamResizeRaf)
    streamResizeRaf = 0
  }
  clearViewportSaveTimer()
  closeReactions()
  clearTimeout(highlightTimer)
  alive = false
  typingSender.dispose()
  nativeTypingPoller.stop()
  resetIntent()
  releaseReading?.()
  window.removeEventListener('focus', focusWindow)
  window.removeEventListener('blur', updateReadingLock)
  document.removeEventListener('visibilitychange', visibilityChanged)
  window.removeEventListener('blur', leaveWindow)
  window.removeEventListener('beforeunload', stopTypingBeforeUnload)
  window.removeEventListener('pagehide', stopTypingBeforeUnload)
  window.removeEventListener('resize', scheduleSyncEditorSize)
  window.removeEventListener('resize', syncDrawerScrollFades)
  window.removeEventListener('keydown', onWindowKeydown)
  window.visualViewport?.removeEventListener('resize', onVisualViewportResize)
  messageSegmentCache.clear()
  messageBubbleSegmentCache.clear()
  timeFormatter.clear()
  draftFilePool.clear()
  draftOrderHint.clear()
  clearContextMenuState()
  stopCheckboxDrag()
  stopComposeResize()
  leaveMedia()
  poll.stop()
})
</script>
<template>
  <section :data-active-room="visible ? room.id : undefined" class="im-thread" :class="{ 'im-tab-open':groupTabActive, 'im-group-thread':isGroupRoom, 'im-writing-expanded':expanded, 'im-context-menu-open': contextMenuSeq !== null, 'dm-immersive': directMediaImmersive, 'dm-drawer-open': directMediaImmersive && directMedia.chatDrawerOpen }" :data-reading-room="visible && !away && !drawerCoversStream() && !groupTabActive && !expanded ? room.id : undefined">
    <header class="im-row im-top" :class="{ 'dm-has-invite': directMediaHasInvite }" data-tauri-drag-region="deep">
      <button class="im-icon im-back" aria-label="会话列表" @click="emit('back')">
        <WaoActionIcon icon="ri-arrow-left-s-line" />
      </button>
      <button
        v-if="sidebarCollapsed"
        type="button"
        class="im-icon im-unfold"
        :title="expandSidebarLabel"
        :aria-label="expandSidebarLabel"
        aria-controls="im-inbox"
        :aria-expanded="false"
        @click="emit('expand-sidebar')"
      >
        <WaoActionIcon icon="ri-side-bar-line" />
        <span
          v-if="showOtherUnreadIndicator"
          class="im-unfold-badge"
          :class="{ 'is-dot': !otherUnreadBadge }"
          aria-hidden="true"
        >{{ otherUnreadBadge }}</span>
      </button>
      <GroupAvatar v-if="!room.direct" :room="room" /><span v-else class="im-avatar im-heading-avatar" aria-hidden="true"><ChatAvatarImage :src="headingAvatar">{{ avatarMonogram(title) }}</ChatAvatarImage></span>
      <div class="im-grow im-title-wrap" :class="{ 'is-direct-presence': room.direct && !isSelfChat }">
        <template v-if="isGroupRoom && canManage">
          <input
            v-if="editingTitle"
            ref="titleInput"
            v-model="titleDraft"
            class="im-name-input"
            maxlength="80"
            aria-label="修改群名"
            :disabled="savingTitle"
            @keydown.enter.prevent="commitTitle"
            @keydown.esc.prevent="cancelEditTitle"
            @blur="commitTitle"
          />
          <button
            v-else
            type="button"
            class="im-name im-name-editable im-clip"
            title="点击修改群名"
            @click="startEditTitle"
          >
            {{ title }}
          </button>
        </template>
        <button v-else type="button" class="im-name im-clip" @click="toggleInfoEntry">
          {{ title }}
        </button>
        <span v-if="isSelfChat" class="im-self-badge">我</span>
        <button
          v-if="isGroupRoom"
          type="button"
          class="im-member-count"
          aria-label="查看群成员"
          @click="panel('info')"
        >
          {{ people.length }} 人
        </button>
        <span
          v-if="isGroupRoom && headerTypingText"
          class="im-header-typing"
          role="status"
          aria-live="polite"
          :title="headerTypingText"
          data-testid="group-header-typing"
        >
          <TypingIndicatorDots size="sm" />
          <span class="im-clip">{{ headerTypingText }}</span>
        </span>
        <DirectPresencePill
          v-else-if="room.direct && !isSelfChat"
          :room-id="room.id"
          :title="title"
          :presence="store.presenceDetailFor(peer?.memberId)"
          :activity="store.presenceFor(peer?.memberId)"
          :peer="peer"
          :peer-version-tooltip="peerVersionTooltip"
          :own-version="ownVersion"
          :peer-reading="peerReading"
          :typing-text="headerTypingText"
          @prefill-upgrade="prefillUpgradeReminder"
          @open-study="openWeReadStudy"
          @prefill-reading-chat="prefillPeerReadingChat"
        />
      </div>
      <div v-if="peer && !isSelfChat" class="im-direct-statuses">
        <DirectRhythmBar
          :key="'rhythm:' + room.id"
          :room="room"
          :peer="peer"
          :mine="selfParticipant"
          :compact="directMediaHasInvite"
        />
      </div>
      <DirectMediaTopbarControls
        v-if="directMediaPeer"
        :room-id="room.id"
        :peer="directMediaPeer"
        :visible="visible"
      />
      <WaoTimeStatusPill placement="chat-header" />
      <button
        ref="infoMenuTrigger"
        type="button"
        class="im-icon"
        aria-label="会话设置"
        :aria-expanded="isDirectChat ? directMenuOpen : drawer === 'info'"
        :aria-haspopup="isDirectChat ? 'menu' : undefined"
        @click="toggleInfoEntry"
      >
        <WaoActionIcon icon="ri-more-fill" />
      </button>
    </header>
    <DirectMediaScreenStage v-if="directMediaPeer" :room-id="room.id" :peer-name="directMediaPeer.name" />
    <DirectMediaCompanionBar
      v-if="directMediaPeer"
      :room-id="room.id"
      :peer-name="directMediaPeer.name"
      :peer="directMediaPeer"
    />
    <GroupConversationTabs v-if="isGroupRoom" ref="groupTabs" :room="id" :can-manage="canManage" @active="groupTabActive=$event" @locate="jump" />
    <div
      ref="stream"
      class="im-scroll im-grow im-stream"
      :class="{ 'is-drag-sweeping': dragSweeping }"
      role="log"
      aria-label="聊天记录"
      tabindex="0"
      @wheel.passive="scrollIntent"
      @touchstart.passive="onStreamTouchStart"
      @touchmove.passive="onStreamTouchMove"
      @touchend.passive="onStreamTouchEnd"
      @touchcancel.passive="onStreamTouchEnd"
      @pointerdown="scrollIntent"
      @keydown.up="scrollIntent"
      @keydown.pageup="scrollIntent"
      @keydown.home="scrollIntent"
      @keydown.down="scrollIntent"
      @keydown.pagedown="scrollIntent"
      @keydown.end="scrollIntent"
      @scroll.passive="scrolled"
      @click="openMessageLink($event); tapReadingArea($event)"
      @auxclick="openMessageLink"
    >
      <p v-if="issue" role="alert">{{ issue }} · 正在重连 <button @click="reload({ force: true })">重试</button></p>
      <p v-else-if="!ready && !timeline.length" class="im-caption" aria-busy="true"></p>
      <SelfChatEmptyGuide
        v-else-if="!timeline.length && isSelfChat"
        :name="title"
        :avatar-src="headingAvatar || undefined"
        :twin-count="groupTwins.length"
        @open-bots="openDirectTwinModal()"
      />
      <p v-else-if="!timeline.length" class="im-caption">还没有消息，打个招呼吧</p>
      <button v-if="hasOlder" class="im-more" :disabled="older" @click="history">
        {{ older ? '加载中…' : '查看更早消息' }}
      </button>
      <ChatMessageStream
        :timeline="timeline"
        :room="room"
        :room-id="id"
        :me="me"
        :people="people"
        :direct-media-peer="directMediaPeer"
        :initial-unread="initialUnread"
        :choosing="choosing"
        :selected="selected"
        :editing-seq="editingSeq"
        :highlight="highlight"
        :hovered-row-key="hoveredRowKey"
        :focused-row-key="focusedRowKey"
        :toolbar-anchor-row-key="toolbarAnchorRowKey"
        :inside-top-row-key="insideTopRowKey"
        :reaction-open-key="reactionOpenKey"
        :context-menu-seq="contextMenuSeq"
        :quick-reactions="quickReactions"
        :conversions-by-seq="conversionsBySeq"
        :ai-ask-by-answer-seq="aiAskByAnswerSeq"
        :active-branch-root-seq="activeBranchRootSeq"
        :busy="busy"
        :ai-action-busy="aiActionBusy"
        :twin-action-busy="twinActionBusy"
        :water-effect-visible="waterEffectVisible"
        :water-effect-scope="waterEffectScope"
        :hovered-bubble-image="hoveredBubbleImage"
        :edit-text="editText"
        :edit-html="editHtml"
        :edit-saving="editSaving"
        :can-save-edit="canSaveEdit"
        :edit-error="editErrorMessage"
        :emoji-history-scope="emojiHistoryScope"
        :edit-image-order="editImageOrder"
        :edit-images="editImages"
        :active-edit-files="activeEditFiles"
        :conversion-in-flight="conversionInFlight"
        :avatar-for="avatarFor"
        :quote-thumb-src="quoteThumbSrc"
        :range-hint-for="rangeHintFor"
        :edit-saved-image-name="editSavedImageName"
        :can-quote="canQuote"
        :can-branch-message="canBranchMessage"
        :can-convert-todo-message="canConvertTodoMessage"
        :can-convert-note-message="canConvertNoteMessage"
        :can-convert-orca-message="canConvertOrcaMessage"
        :can-edit-message="canEditMessage"
        :own-conversion-for-message="ownConversionForMessage"
        :is-conversion-busy="isConversionBusy"
        :is-branch-unread="isBranchUnread"
        :is-quote-deleted="isQuoteDeleted"
        :quote-is-image="quoteIsImage"
        :is-ai-answer-message="isAiAnswerMessage"
        :is-orca-twin-message="isOrcaTwinMessage"
        :is-orca-twin-notice="isOrcaTwinNotice"
        :is-we-read-quote-message="isWeReadQuoteMessage"
        :is-direct-call-message="isDirectCallMessage"
        :can-operate-twin="canOperateTwin"
        :is-failed-pending="isFailedPending"
        :item-reaction-map="itemReactionMap"
        :own-item-reaction="ownItemReaction"
        :own-reactions-for-item="ownReactionsForItem"
        @contextmenu-row="showMessageMenu"
        @click-row="onMessageRowClick"
        @row-enter="onMessageRowEnter"
        @row-move="onMessageRowMove"
        @row-leave="onMessageRowLeave"
        @row-focus-in="onMessageRowFocusIn"
        @row-focus-out="onMessageRowFocusOut"
        @select-to-here="selectToHere"
        @start-checkbox-drag="startCheckboxDrag"
        @checkbox-click="onCheckboxClick"
        @reedit-recalled="reeditRecalled"
        @quote-click="onQuoteClick"
        @open-comment-source="openCommentSource"
        @retry-ai-ask="retryAiAskAction"
        @cancel-ai-ask="cancelAiAskAction"
        @save-note="toNote"
        @branch="openBranchDrawer"
        @cancel-twin="cancelOrcaTwinAction"
        @retry-twin="retryOrcaTwinAction"
        @preview-attachment="previewBubbleAttachment"
        @hover-attachment="setBubbleImageHover"
        @preview-website="previewWebsite"
        @preview-image="onStreamPreviewImage"
        @image-load="onStreamImageLoad"
        @open-conversion="openConversionTarget"
        @orca-cancelled="onOrcaCancelled"
        @orca-receipt="onOrcaReceiptUpdated"
        @react="reactTo"
        @quick-react="quickReact"
        @open-reactions="openReactions"
        @reply="quote"
        @convert-todo="toggleTodo"
        @convert-note="toggleNote"
        @convert-orca="openOrcaHandoff"
        @edit="beginMessageEdit"
        @more="showMessageMenu"
        @toolbar-enter="onHoverToolbarEnter"
        @retry-outgoing="onStreamRetryOutgoing"
        @discard-outgoing="onStreamDiscardOutgoing"
        @edit-add-image="onStreamEditAddImage"
        @edit-reorder-images="onStreamEditReorderImages"
        @edit-preview-image="previewEditImage"
        @edit-invalid="onStreamEditInvalid"
        @edit-change="changeMessageEdit"
        @edit-cancel="finishMessageEdit"
        @edit-save="saveMessageEdit"
      />
      <button v-if="canContinueHistory" class="im-more" @click="nextPage">继续阅读后续消息</button>
    </div>
    <button v-if="hasNewer && room.unread && !canContinueHistory" class="im-more" @click="openLatest">
      同步 {{ room.unread }} 条未读消息 ↓
    </button>
    <button v-else-if="away && hasNewer" class="im-more" @click="openLatest">
      {{ (newCount || room.unread) ? (newCount || room.unread) + ' 条新消息' : '回到最新' }} ↓
    </button>
    <button v-else-if="away && !hasNewer" class="im-more" @click="jumpToBottom">
      {{ (newCount || room.unread) ? (newCount || room.unread) + ' 条新消息' : '回到最新' }} ↓
    </button>
    <div v-if="captureHelp" class="im-capture-help" role="status">
      <div>
        <strong>允许 WAO 截取屏幕</strong>
        <div>{{ captureHelp }}</div>
      </div>
      <button type="button" @click="openCaptureSettings">打开系统设置</button>
      <button type="button" :disabled="capturing" @click="capture(lastCapture)">重新截图</button>
      <button type="button" @click="captureHelp = ''">关闭</button>
    </div>
    <div v-if="failure && !expanded" role="alert" class="im-failure">
      {{ failure }} <button @click="failure = ''">关闭</button>
    </div>
    <footer v-if="choosing" class="im-compose im-choose-bar" role="region" aria-label="多选消息操作">
      <span class="im-choose-count">已选 {{ selected.length }}/{{ MAX_ORCA_SELECT_MESSAGES }} 条</span>
      <div class="im-choose-actions">
        <div class="im-choose-primary">
          <WaoButton
            variant="primary"
            :loading="busy && multiAction === 'note'"
            :disabled="!chosenForAction.length || busy"
            @click="toNote(chosenForAction)"
          >
            <i v-if="!(busy && multiAction === 'note')" class="ri-sticky-note-line" aria-hidden="true" />
            存小记 ({{ chosenForAction.length }})
          </WaoButton>
          <WaoButton
            variant="secondary"
            :disabled="!chosenForExport.length || busy"
            title="将已选消息按时间线整理为纯文本纪要并复制"
            @click="copySelectedMinutes()"
          >
            <i class="ri-file-copy-line" aria-hidden="true" />
            复制纪要
          </WaoButton>
          <div class="im-choose-split-group">
            <WaoButton
              variant="secondary"
              class="im-choose-split-main"
              :loading="busy && multiAction === 'todo'"
              :disabled="!chosenForAction.length || busy"
              @click="toInbox(chosenForAction)"
            >
              <i v-if="!(busy && multiAction === 'todo')" class="ri-task-line" aria-hidden="true" />
              转待办 ({{ chosenForAction.length }})
            </WaoButton>
            <button
              ref="todoSplitAnchor"
              type="button"
              class="im-choose-split-caret"
              aria-label="更多转待办方式"
              aria-haspopup="menu"
              :aria-expanded="todoSplitMenuOpen"
              :disabled="!chosenForAction.length || busy"
              @click.stop="toggleTodoSplitMenu"
            >
              <i class="ri-arrow-down-s-line" aria-hidden="true" />
            </button>
          </div>
          <WaoButton
            variant="secondary"
            :disabled="!chosenForAction.length || busy"
            @click="openOrcaHandoff(chosenForAction)"
          >
            <i class="ri-terminal-box-line" aria-hidden="true" />
            转到 Orca ({{ chosenForAction.length }})
          </WaoButton>
        </div>
        <div class="im-choose-secondary">
          <div class="im-choose-secondary-inline">
            <WaoButton
              variant="ghost"
              class="im-choose-ai"
              :disabled="!chosen.length || busy"
              title="打开右侧 AI 整理面板生成摘要后再保存"
              @click="prepare()"
            >
              <i class="ri-sparkling-line" aria-hidden="true" />
              AI 整理 ({{ chosen.length }})
            </WaoButton>
            <WaoButton
              variant="danger"
              class="im-choose-delete"
              :loading="busy && multiAction === 'delete'"
              :disabled="!chosenForDelete.length || busy"
              @click="confirmDeleteMessages(chosenForDelete)"
            >
              <i v-if="!(busy && multiAction === 'delete')" class="ri-delete-bin-line" aria-hidden="true" />
              删除 ({{ chosenForDelete.length }})
            </WaoButton>
          </div>
          <button
            ref="chooseMoreAnchor"
            type="button"
            class="im-choose-more-trigger"
            aria-label="更多多选操作"
            aria-haspopup="menu"
            :aria-expanded="chooseMoreMenuOpen"
            :disabled="busy"
            @click.stop="toggleChooseMoreMenu"
          >
            <span>更多</span>
            <i class="ri-arrow-down-s-line" aria-hidden="true" />
          </button>
          <WaoButton variant="ghost" class="im-choose-cancel" :disabled="busy" @click="exitMultiSelect">
            取消
          </WaoButton>
        </div>
      </div>
      <WaoPopover
        v-if="todoSplitMenuOpen && todoSplitAnchor"
        :anchor="todoSplitAnchor"
        width="236px"
        above
        class="im-choose-popover"
        aria-label="转待办方式"
        @close="todoSplitMenuOpen = false"
      >
        <div class="im-choose-menu" role="menu">
          <button
            type="button"
            class="im-choose-menu-item"
            role="menuitem"
            :disabled="!chosenForAction.length || busy"
            @click="runMergeToTodoFromMenu"
          >
            <i class="ri-task-line" aria-hidden="true" />
            <span class="im-choose-menu-label">合并为 1 条待办</span>
          </button>
          <button
            type="button"
            class="im-choose-menu-item"
            role="menuitem"
            :disabled="!canSplitToTodo || busy"
            :title="splitTodoOverLimit ? `单次逐条拆转最多支持 ${MAX_SPLIT_TODO_MESSAGES} 条消息` : undefined"
            @click="runSplitToTodoFromMenu"
          >
            <i class="ri-list-check-2" aria-hidden="true" />
            <span class="im-choose-menu-label">逐条拆转待办（{{ chosenForAction.length }} 条）</span>
            <span v-if="splitTodoOverLimit" class="im-choose-menu-hint">限 {{ MAX_SPLIT_TODO_MESSAGES }} 条</span>
          </button>
        </div>
      </WaoPopover>
      <WaoPopover
        v-if="chooseMoreMenuOpen && chooseMoreAnchor"
        :anchor="chooseMoreAnchor"
        width="188px"
        above
        class="im-choose-popover"
        aria-label="更多多选操作"
        @close="chooseMoreMenuOpen = false"
      >
        <div class="im-choose-menu" role="menu">
          <button
            type="button"
            class="im-choose-menu-item"
            role="menuitem"
            :disabled="!chosen.length || busy"
            @click="runAiOrganizeFromMenu"
          >
            <i class="ri-sparkling-line" aria-hidden="true" />
            <span class="im-choose-menu-label">AI 整理 ({{ chosen.length }})</span>
          </button>
          <button
            type="button"
            class="im-choose-menu-item is-danger"
            role="menuitem"
            :disabled="!chosenForDelete.length || busy"
            @click="runDeleteFromMenu"
          >
            <i class="ri-delete-bin-line" aria-hidden="true" />
            <span class="im-choose-menu-label">删除 ({{ chosenForDelete.length }})</span>
          </button>
        </div>
      </WaoPopover>
    </footer>
    <div
      v-else
      class="im-compose-wrap"
      :class="{ 'im-compose-wrap-multiline': composeMultiline, 'im-compose-wrap-expanded': expanded }"
    >
    <footer
      ref="composeRef"
      class="im-compose"
      :class="{
        'im-expanded': expanded,
        'im-has-content': composeMultiline,
        'im-multiline': composeMultiline,
        'im-resizing': resizingCompose,
        'im-dragging': dragging,
      }"
      :style="!expanded && customComposeHeight !== null ? { height: `${customComposeHeight}px` } : undefined"
      @click="focusComposeSurface"
      @dragenter.prevent="dragEnterCompose"
      @dragover.prevent="hasDragFiles($event) && (dragging = true)"
      @dragleave="dragLeaveCompose"
      @drop.prevent="dropCompose"
      @keydown.esc="slashCaptureMode ? closeSlashCapture(true) : slash ? dismissSlash(true) : emoji ? dismissEmoji(true) : expanded && expand()"
      @focusout="leaveMention"
    >
      <div
        v-if="!expanded"
        class="im-compose-resizer"
        role="separator"
        aria-orientation="horizontal"
        aria-label="调整输入框高度"
        title="拖动调整输入框高度，双击恢复默认"
        @pointerdown="startComposeResize"
        @dblclick="resetComposeHeight"
      />
      <div v-if="dragging" class="im-drop-hint" aria-live="polite">
        <i class="ri-upload-cloud-2-line" /> 松开以添加图片或文件
      </div>
      <button v-if="expanded" class="im-icon im-collapse" title="收起" aria-label="收起编辑器" @click="expand"><WaoActionIcon icon="ri-collapse-diagonal-line" /></button>
      <div class="im-compose-scroll" @click="focusComposeSurface" @paste.capture="pasteAttachment" @compositionstart.capture="onComposeStart" @compositionend.capture="onComposeEnd" @keydown.capture="keydown">
        <div v-if="reply || pendingReplyNonce" class="im-quote-compose">
          <div class="im-quote">
            <img
              v-if="quoteTarget && quoteTarget.seq > 0 && quoteTargetImage && quoteThumbSrc(quoteTarget.seq, quoteTargetImage.idx)"
              class="im-quote-thumb"
              :src="quoteThumbSrc(quoteTarget.seq, quoteTargetImage.idx)"
              loading="lazy"
              decoding="async"
              alt=""
            />
            <span class="im-quote-content">
              <strong v-if="quoteTarget" class="im-clip">{{ quoteTarget.author }}</strong>
              <span class="im-quote-excerpt">{{ quoteTargetPreview }}</span>
              <span v-if="quoteTargetTwin" class="im-quote-twin-hint">
                <i class="ri-sparkling-2-line" aria-hidden="true" />
                发送即自动免 @ 续聊「{{ quoteTargetTwin.name }}」
              </span>
            </span>
          </div>
          <button type="button" class="im-quote-dismiss" aria-label="取消引用" title="取消引用" @click="reply = undefined; pendingReplyNonce = undefined">
            <i class="ri-close-line" aria-hidden="true" />
          </button>
        </div>
        <ChatDraftMediaStrip
          v-if="draftMediaItems.length"
          :items="draftMediaItems"
          :hovered-id="draftHoveredImageId"
          :can-add="attachments.length < 20"
          @remove="removeInlineImage"
          @preview="previewDraftImage"
          @reorder="reorderInlineImages"
          @hover="draftHoveredImageId = $event"
          @add="pick('image/*')"
        />
        <div v-if="nonInlineAttachments.length" class="im-draft-attachments" role="list" aria-label="待发送附件">
          <div
            v-for="entry in nonInlineAttachments"
            :key="entry.key"
            role="listitem"
            class="im-draft-file"
          >
            <button type="button" class="im-draft-file-name" :aria-label="'预览待发送文件 ' + entry.file.name"
              :title="entry.file.name" @click="draftFilePreview = entry.file">
              <i class="ri-attachment-line" aria-hidden="true" /> {{ entry.file.name }}
            </button>
            <button type="button" class="im-remove-image" :aria-label="'移除 ' + entry.file.name" title="移除附件"
              @click="removeNonInlineAttachment(entry.key)"><i class="ri-close-line" /></button>
          </div>
          <button
            v-if="attachments.length < 20"
            type="button"
            class="im-draft-add"
            :class="{ 'is-secondary-pill': draftMediaItems.length > 0 }"
            :title="draftMediaItems.length ? '继续添加文件' : '继续添加'"
            :aria-label="draftMediaItems.length ? '继续添加文件' : '继续添加附件'"
            @click="
              () => {
                if (picker) {
                  picker.accept = ''
                  picker.click()
                }
              }
            "
          >
            <i class="ri-add-line" aria-hidden="true" />
            <span v-if="draftMediaItems.length">添加文件</span>
          </button>
        </div>
        <ChatRichEditor v-if="formatted" ref="rich" :text="draft" :html="richBody" :toolbar="showFormat" :placeholder="composerPlaceholder"
          :resolve-image="resolveDraftImage" :get-image-number="getDraftImageNumber"
          :can-duplicate-image="canDuplicateDraftImage" :highlighted-image-id="draftHoveredImageId"
          :image-version="attachmentImageVersion"
          @focus="focusCompose"
          @change="onRichChange" @caret="syncMentions"
          @preview-image="previewDraftImage" @hover-image="draftHoveredImageId = $event">
          <input v-if="expanded || subject" v-model="subject" class="im-subject" maxlength="120" aria-label="消息标题" placeholder="无标题" />
        </ChatRichEditor>
        <textarea v-else ref="editor" v-model="draft" maxlength="12000" :placeholder="composerPlaceholder" aria-label="发送消息"
          rows="1" @focus="focusCompose"
          :aria-controls="mention ? mentionMenuId : slash ? slashMenuId : undefined"
          :aria-activedescendant="mention ? mentionOption : slash ? slashOption : undefined"
          :aria-autocomplete="mention || slash ? 'list' : undefined"
          @input="syncMentions" @click="syncMentions" @select="syncMentions"
          @keyup.left="syncMentions" @keyup.right="syncMentions" @compositionend="syncMentions" />
      </div>
      <small v-if="attachmentDraftIssue" class="im-caption" role="status">{{ attachmentDraftIssue }}</small>
      <div v-if="failure && expanded" role="alert" class="im-failure">
        {{ failure }} <button type="button" @click="failure = ''">关闭</button>
      </div>
      <div v-if="mention" class="im-mention-picker">
        <div :id="mentionMenuId" role="listbox" aria-label="提及成员与数字分身">
          <button
            v-for="(item, index) in mentionCandidates"
            :id="mentionMenuId + '-' + index"
            :key="item.key"
            type="button"
            role="option"
            class="im-mention-option"
            :class="{ 'is-twin': item.isTwin, 'is-paused': item.paused }"
            :tabindex="-1"
            :aria-selected="index === mentionIndex"
            @mousedown.prevent
            @click="mentionCandidate(item)"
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
        <p v-if="!mentionCandidates.length && !showDirectTwinQuickGuide" class="im-caption">没有匹配的会话成员或数字分身</p>
        <div v-if="showDirectTwinQuickGuide" class="im-mention-guide">
          <button
            type="button"
            class="im-mention-guide-btn"
            @mousedown.prevent
            @click="openDirectTwinGuide"
          >
            <i class="ri-sparkling-2-line" aria-hidden="true" />
            <span>+ 接入我的 Orca 数字分身</span>
          </button>
        </div>
      </div>
      <ChatSlashMenu
        v-if="slash || slashCaptureMode"
        :id="slashMenuId"
        :items="slashCandidates"
        :active-index="slashIndex"
        :query="slash?.query ?? ''"
        :capture-mode="slashCaptureMode"
        :capture-value="slashCaptureValue"
        :capture-busy="slashCaptureBusy"
        :capture-error="slashCaptureError"
        @select="executeSlashCommand"
        @hover="slashIndex = $event"
        @close="dismissSlash(true)"
        @update:capture-value="slashCaptureValue = $event"
        @submit-capture="submitSlashCapture"
        @cancel-capture="closeSlashCapture(true)"
      />
      <ChatEmojiPicker v-if="emoji" :id="emojiId" :history-scope="emojiHistoryScope" @select="selectEmoji" @close="dismissEmoji" />
      <div class="im-row im-compose-tools">
        <button class="im-icon im-tool-desktop" title="文本格式" aria-label="文本格式" :aria-pressed="showFormat" @click="toggleFormat"><WaoActionIcon icon="ri-font-size" /></button>
        <button class="im-icon" title="表情" aria-label="表情" :aria-expanded="emoji" :aria-controls="emojiId" @mousedown.prevent @click="toggleEmoji"><WaoActionIcon icon="ri-emotion-happy-line" tone="warning" /></button>
        <button class="im-icon" title="提及成员" aria-label="提及成员" @mousedown.prevent @click="mentions"><WaoActionIcon icon="ri-at-line" /></button>
        <span class="im-capture-split im-tool-desktop" :class="{ 'with-menu': nativeCapture, open: captureMenu }">
          <button class="im-icon" title="截图" aria-label="截图" :disabled="capturing" @click="capture()"><WaoActionIcon icon="ri-scissors-cut-line" /></button>
          <button v-if="nativeCapture" ref="captureAnchor" type="button" class="im-capture-toggle" aria-label="更多截图方式"
            title="更多截图方式" :disabled="capturing" :aria-expanded="captureMenu" @click="captureMenu = !captureMenu">
            <i class="ri-arrow-up-s-line" aria-hidden="true"></i>
          </button>
        </span>
        <WaoPopover v-if="captureMenu && captureAnchor" :anchor="captureAnchor" width="max-content" above class="im-capture-menu"
          aria-label="截图方式" @close="captureMenu = false">
          <button v-for="option in captureModes" :key="option.label" type="button" @click="capture(option.mode)">
            <i :class="option.icon" aria-hidden="true"></i>{{ option.label }}
          </button>
        </WaoPopover>
        <button class="im-icon" title="添加图片、文件或语音" aria-label="添加附件" @click="extras"><WaoActionIcon icon="ri-add-circle-line" tone="accent" /></button>
        <button type="button" class="im-icon" title="查找聊天记录" aria-label="查找聊天记录"
          :aria-pressed="drawer === 'find'" @click="panel('find')">
          <WaoActionIcon icon="ri-chat-search-line" />
        </button>
        <button v-if="recording" @click="voice">结束录音</button><button v-if="recording" @click="stopVoice(true)">{{ elapsed }}s 取消</button>
        <button
          v-if="showIncludeRecentContextPill"
          type="button"
          class="im-context-pill"
          :class="{ 'is-on': includeRecentContext }"
          :aria-pressed="includeRecentContext"
          title="默认 0 上下文；开启后本次发送附带最近 ≤5 条主聊消息"
          data-testid="compose-include-recent-pill"
          @click="includeRecentContext = !includeRecentContext"
        >
          <i class="ri-history-line" aria-hidden="true" />
          <span>附带近 5 条</span>
        </button>
        <button v-if="!expanded" class="im-icon im-tool-desktop" title="展开编辑器" aria-label="展开编辑器" @click="expand"><WaoActionIcon icon="ri-expand-diagonal-line" /></button>
        <input ref="picker" type="file" hidden multiple @change="choose" />
        <span class="im-send-group" :class="{ ready: canSend }"><button class="im-icon im-send" aria-label="发送" title="发送"
          :disabled="!canSend" @click="send()"><WaoActionIcon icon="ri-send-plane-2-fill" /></button><span class="im-send-divider" aria-hidden="true" /><button class="im-icon im-send-options" aria-label="发送选项" title="发送选项" @click="sendOptions"><WaoActionIcon icon="ri-arrow-down-s-line" /></button></span>
      </div>
    </footer>
    <div v-if="composeMultiline && !expanded" class="im-compose-hint" aria-hidden="true">{{ composeHintText }}</div>
    </div>
    <ChatShareDialog v-if="sharing" :source="sharing.source" :room-title="title" @close="sharing = undefined" @confirm="confirmShare" />
    <ChatImageViewer v-if="previewSource" :initial="previewSource" :images="photos" :older="hasOlder" :newer="hasNewer"
      :load-page="loadPhotoPage" @close="previewSource = undefined" @locate="locatePhoto" />
    <ChatImageViewer v-else-if="localPreview" :initial="localPreview.initial" :images="localPreview.images"
      :older="false" :newer="false" :load-page="async () => false" @close="localPreview = null" />
    <ChatFilePreview v-if="draftFilePreview" :name="draftFilePreview.name" :source="draftFilePreview"
      :kind="chatFileKind(draftFilePreview.name, draftFilePreview.type)" :media-type="draftFilePreview.type" @close="draftFilePreview = undefined" />
    <SettingsDialogShell v-if="urgentOpen" title="发送加急通知" icon="ri-alarm-warning-line"
      width="440px" height="auto" description="所选成员会收到加急提醒，直到确认。"
      :close-disabled="urgentBusy" @close="urgentOpen = false">
      <div class="im-urgent-body">
        <div class="im-urgent-head">
          <span class="im-urgent-count">{{
            recipients.length > 1 ? `提醒对象（已选 ${selectedUrgent.length} / ${recipients.length}）` : '提醒对象'
          }}</span>
          <button v-if="recipients.length > 1" type="button" class="im-urgent-toggle"
            :disabled="urgentBusy" @click="toggleAllUrgent">
            {{ allUrgentSelected ? '取消全选' : '全选' }}
          </button>
        </div>
        <div class="im-urgent-recipients" role="group" aria-label="加急收件人">
          <label v-for="person in recipients" :key="person.memberId"
            class="im-urgent-recipient" :class="{ selected: urgentRecipients.includes(person.memberId) }">
            <input v-model="urgentRecipients" class="im-urgent-check" type="checkbox"
              :value="person.memberId" :disabled="urgentBusy" />
            <span class="im-urgent-avatar" aria-hidden="true">
              <ChatAvatarImage :src="avatarFor(person.memberId)">{{ avatarMonogram(person.name) }}</ChatAvatarImage>
            </span>
            <span class="im-urgent-name">{{ person.name }}</span>
          </label>
        </div>
        <p v-if="urgentError" class="im-urgent-error" role="alert">{{ urgentError }}</p>
      </div>
      <template #footer>
        <div class="im-urgent-actions">
          <WaoButton :disabled="urgentBusy" @click="urgentOpen = false">取消</WaoButton>
          <WaoButton variant="primary" :loading="urgentBusy"
            :disabled="!selectedUrgent.length || (!urgentMessage && !hasDraft)" @click="confirmUrgent">
            {{ urgentMessage ? '加急通知' : '加急发送' }}
          </WaoButton>
        </div>
      </template>
    </SettingsDialogShell>
  </section>
  <ChatBranchDrawer
    v-if="activeBranchRootSeq !== null"
    :room-id="id"
    :room-title="title"
    :room-direct="room.direct"
    :root-seq="activeBranchRootSeq"
    :me="me"
    :people="people"
    :twins="supportsOrcaTwins ? groupTwins : []"
    :focus-seq="activeBranchFocusSeq"
    :initial-root-message="activeBranchRootMessage"
    :initial-summary="activeBranchRootMessage?.threadSummary ?? null"
    :can-operate-twin="canOperateTwin"
    :avatar-for="avatarFor"
    :format-time="time"
    :twin-action-busy="twinActionBusy"
    :ai-action-busy="aiActionBusy"
    :is-todo-converted="(seq) => Boolean(ownConversionForMessage(seq, 'todo'))"
    :is-note-converted="(seq) => Boolean(ownConversionForMessage(seq, 'note'))"
    :is-todo-busy="(seq) => isConversionBusy(seq, 'todo')"
    :is-note-busy="(seq) => isConversionBusy(seq, 'note')"
    @close="closeBranchDrawer"
    @locate-root="locateBranchRoot"
    @summary-updated="onBranchSummaryUpdated"
    @cancel-twin="cancelOrcaTwinAction"
    @retry-twin="retryOrcaTwinAction"
    @cancel-ai="cancelAiAskAction"
    @retry-ai="retryAiAskAction"
    @save-note="toggleNote($event)"
    @toggle-todo="toggleTodo($event)"
    @seen="onBranchSeen"
    @synced-main="onBranchSyncedMain"
  />
  <ChatHistoryPanel v-else-if="drawer === 'find'" :room="room" :people="people" :rows="rows" :member="me"
    @close="drawer = ''" @locate="locateHistory" />
  <aside
    v-else-if="drawer && (isGroupRoom || (drawer !== 'info' && drawer !== 'bots' && drawer !== 'profile'))"
    class="im-drawer"
    :class="drawer === 'ai' ? 'im-drawer-ai' : drawer === 'info' ? 'im-drawer-group-info' : 'im-scroll'"
  >
    <header class="im-row">
      <button v-if="drawer==='profile'||drawer==='bots'" class="im-icon" aria-label="返回会话设置" @click="drawer='info'"><i class="ri-arrow-left-s-line"/></button>
      <b class="im-grow">{{
        drawer === 'ai'
          ? 'AI 整理'
          : drawer === 'forward'
              ? '转发文字'
              : drawer === 'thread'
                ? '引用讨论'
                : drawer === 'bots' ? '群机器人' : drawer === 'profile' ? '编辑群信息' : '群聊设置'
      }}</b
      ><button class="im-icon" aria-label="收起" @click="drawer = ''">
        <i class="ri-close-line" />
      </button>
    </header>
    <p v-if="failure" role="alert">{{ failure }}</p>
    <template v-if="drawer === 'forward'">
      <p class="im-caption">选择目标会话，确认后只转发文字。</p>
      <button
        v-for="target in store.state.rooms.filter((r) => r.id !== id)"
        :key="target.id"
        class="im-result"
        @click="forward(target)"
      >
        <span class="im-result-text">{{
          target.direct
            ? (target.isSelfChat
                ? `${store.state.people.find((p) => p.roomId === target.id && p.memberId === me)?.name || '我'}（我）`
                : store.state.people.find((p) => p.roomId === target.id && p.memberId !== me)?.name)
            : target.title
        }}</span>
      </button>
      <p v-if="store.state.rooms.length < 2">暂无其他会话</p>
    </template>
    <template v-else-if="drawer === 'thread'">
      <p class="im-caption">已加载消息中的原文与直接回复</p>
      <button
        v-for="message in branch"
        :key="message.seq"
        class="im-result"
        @click="jump(message.seq)"
      >
        <span class="im-result-text">{{ message.author }} · {{ body(message) }}</span>
      </button>
      <button v-if="hasOlder" @click="history">加载更早消息</button>
    </template>
    <GroupBots
      ref="groupBotsRef"
      :key="String(canManage) + ':group'"
      v-else-if="drawer==='bots' && isGroupRoom && supportsOrcaTwins"
      :room-id="id"
      :can-manage="canManage"
      :self-chat="false"
      :direct-pair="false"
      :peer-name="title"
      :people="people"
      @changed="refreshRoomBots"
    />
    <GroupProfile v-else-if="drawer==='profile' && isGroupRoom" :room="room" :can-manage="canManage" @saved="store.refresh()"/>
    <div
      v-else-if="drawer === 'info' && isGroupRoom"
      class="im-group-drawer-wrap"
      :class="{ 'has-scroll-bottom': groupDrawerScrollBottom }"
    >
      <div
        ref="groupDrawerScrollEl"
        class="im-group-drawer-scroll"
        @scroll="syncDrawerScrollFades"
      >
        <div class="im-group-surface">
          <button type="button" class="im-group-profile-btn" @click="drawer = 'profile'">
            <GroupAvatar :room="room" />
            <span class="im-group-profile-meta">
              <b class="im-clip">{{ title }}</b>
              <small v-if="room.description" class="im-clip">{{ room.description }}</small>
            </span>
            <span class="im-group-profile-action">{{ canManage ? '编辑群信息' : '查看群信息' }}</span>
            <i class="ri-arrow-right-s-line im-group-chevron" aria-hidden="true" />
          </button>
        </div>

        <div class="im-group-surface im-group-members-surface">
          <GroupMembers :room="room" :people="people" :contacts="contacts" :owner="isOwner" :can-manage="canManage" @saved="store.refresh()"/>
        </div>

        <div class="im-group-surface im-group-controls-surface">
          <button
            type="button"
            class="im-group-control-row"
            role="switch"
            :aria-checked="room.pinned"
            :disabled="busy"
            @click="settings({ pinned: !room.pinned })"
          >
            <span>置顶会话</span>
            <span class="im-dm-switch-track" aria-hidden="true" />
          </button>
          <button
            type="button"
            class="im-group-control-row"
            role="switch"
            :aria-checked="room.muted"
            :disabled="busy"
            @click="settings({ muted: !room.muted })"
          >
            <span>消息免打扰</span>
            <span class="im-dm-switch-track" aria-hidden="true" />
          </button>
          <button
            type="button"
            class="im-group-control-row"
            aria-label="群机器人"
            @click="drawer = 'bots'"
          >
            <span>群机器人</span>
            <span class="im-group-row-tail">
              <span v-if="roomBots.length" class="im-group-row-meta">{{ roomBots.length }}</span>
              <i class="ri-arrow-right-s-line im-group-chevron" aria-hidden="true" />
            </span>
          </button>
          <button
            v-if="canAccessArchive"
            type="button"
            class="im-group-control-row"
            aria-label="自动备份配置"
            @click="openArchiveModal"
          >
            <span>自动备份配置</span>
            <i class="ri-arrow-right-s-line im-group-chevron" aria-hidden="true" />
          </button>
        </div>

        <div class="im-group-danger-wrap">
          <WaoButton v-if="me === room.ownerId" variant="danger" class="im-group-danger-btn" @click="dissolve">解散群组</WaoButton>
          <WaoButton v-else variant="danger" class="im-group-danger-btn" @click="removeMember(me)">退出群聊</WaoButton>
        </div>
      </div>
    </div>
    <template v-else>
      <div class="im-ai-body im-scroll">
        <div class="im-orbit" :class="{ working: thinking }"><i class="ri-sparkling-fill" /></div>
        <b>{{ title }} · {{ chosen.length }} 条文字</b>
        <small>仅在点击生成后，将所选文字交给已配置的 AI 处理。附件不会发送。</small>
        <div class="im-row">
          <WaoButton :disabled="!chosen.length || busy" :loading="thinking" @click="organize">{{
            thinking ? '整理中' : '生成摘要'
          }}</WaoButton
          ><WaoButton :disabled="thinking || busy" @click="excerpt">原文摘录</WaoButton>
        </div>
        <textarea
          v-model="summary"
          aria-label="编辑小记"
          class="im-field im-summary"
          :disabled="busy || thinking"
          @input="modifiedNote()"
        />
        <div v-if="chosen.length" class="im-ai-sources">
          <small class="im-ai-sources-title">已选消息（{{ chosen.length }}）</small>
          <div class="im-ai-source-list im-scroll">
            <button v-for="m in chosen" :key="m.seq" type="button" class="im-result" @click="jump(m.seq)">
              <span class="im-result-text">[{{ m.seq }}] {{ m.author }} · {{ m.body }}</span>
            </button>
          </div>
        </div>
      </div>
      <div class="im-ai-footer">
        <small>保存后沿用个人小记的可见范围。</small>
        <WaoButton
          variant="primary"
          :disabled="!summary.trim() || thinking || busy || saved"
          :loading="busy"
          @click="save"
          >{{ saved ? '已保存' : '存为小记' }}</WaoButton
        >
      </div>
    </template>
  </aside>
  <WaoPopover
    v-if="isDirectChat && directMenuOpen && infoMenuTrigger"
    :anchor="infoMenuTrigger"
    width="212px"
    class="im-dm-popover"
    aria-label="会话更多菜单"
    @close="directMenuOpen = false"
  >
    <div class="im-dm-menu" role="menu" aria-label="会话设置菜单">
      <button
        type="button"
        class="im-dm-menu-row im-dm-menu-switch"
        role="switch"
        :aria-checked="room.pinned"
        :disabled="busy"
        @click="settings({ pinned: !room.pinned })"
      >
        <span class="im-dm-menu-label">置顶会话</span>
        <span class="im-dm-switch-track" aria-hidden="true" />
      </button>
      <button
        type="button"
        class="im-dm-menu-row im-dm-menu-switch"
        role="switch"
        :aria-checked="room.muted"
        :disabled="busy"
        @click="settings({ muted: !room.muted })"
      >
        <span class="im-dm-menu-label">消息免打扰</span>
        <span class="im-dm-switch-track" aria-hidden="true" />
      </button>
      <div class="im-dm-menu-divider" role="separator" />
      <button
        v-if="supportsOrcaTwins"
        type="button"
        class="im-dm-menu-row"
        role="menuitem"
        aria-label="数字分身配置"
        @click="openDirectTwinModal()"
      >
        <span class="im-dm-menu-label">数字分身配置…</span>
      </button>
      <button
        v-if="showDirectArchiveEntry"
        type="button"
        class="im-dm-menu-row"
        role="menuitem"
        aria-label="私聊自动备份"
        @click="openArchiveModal()"
      >
        <span class="im-dm-menu-label">私聊自动备份…</span>
      </button>
      <button
        v-if="isDirectPair"
        type="button"
        class="im-dm-menu-row im-dm-menu-secondary"
        role="menuitem"
        @click="triggerCreateGroupFromDirectMenu"
      >
        <span class="im-dm-menu-label">另建群聊</span>
      </button>
    </div>
  </WaoPopover>
  <SettingsDialogShell
    v-if="isDirectChat && directTwinModalOpen && supportsOrcaTwins"
    :title="isSelfChat ? '我的数字分身' : '数字分身配置'"
    width="520px"
    height="auto"
    appearance="compact"
    :show-icon="false"
    @close="directTwinModalOpen = false"
  >
    <div class="im-modal-scroll-wrap" :class="{ 'has-scroll-bottom': directTwinScrollBottom }">
      <div
        ref="directTwinScrollEl"
        class="im-dm-twin-body im-modal-scroll"
        @scroll="syncDrawerScrollFades"
      >
        <GroupBots
          ref="directGroupBotsRef"
          :key="String(canManage) + ':' + String(isSelfChat) + ':' + String(isDirectPair)"
          :room-id="id"
          :can-manage="false"
          :self-chat="isSelfChat"
          :direct-pair="isDirectPair"
          :peer-name="peer?.name || title"
          :people="people"
          @changed="refreshRoomBots"
        />
      </div>
    </div>
  </SettingsDialogShell>
  <SettingsDialogShell
    v-if="archiveModalOpen"
    title="自动备份配置"
    width="480px"
    height="auto"
    appearance="compact"
    :show-icon="false"
    @close="closeArchiveModal"
  >
    <ConversationDailyArchiveSettings ref="archiveSettingsRef" standalone />
  </SettingsDialogShell>
  <ReactionPalette v-if="reactionAnchor && reactionMessage" :anchor="reactionAnchor" :member="me" :history-scope="emojiHistoryScope"
    :selected="paletteSelected"
    @enter="keepReactions" @leave="leaveReactions" @close="closeReactions" @choose="chooseReaction" />
  <ContextActionMenu ref="messageMenu" /><ContextActionMenu ref="toolsMenu" />
  <ConfirmActionDialog v-if="confirmation" :action="confirmation" @close="dismissConfirmation" />
  <OrcaHandoffDialog
    v-if="orcaPayload"
    :payload="orcaPayload"
    :member-id="me"
    :existing-record="orcaExistingRecord"
    :shared-conversions="orcaSharedConversions"
    :resolve-image-src="rawUrl => store.resolveChatImage(rawUrl) || rawUrl"
    @close="orcaPayload = undefined; orcaExistingRecord = null; orcaSharedConversions = []"
    @sent="onOrcaSent"
    @dispatched="onOrcaDispatched"
    @cancelled="onOrcaCancelled"
  />
</template>

<style scoped>
.im-dm-menu {
  display: flex;
  flex-direction: column;
  gap: 2px;
  width: 100%;
  box-sizing: border-box;
}

.im-dm-menu > button.im-dm-menu-row[type='button'] {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--wao-space-1);
  width: 100%;
  min-height: 34px;
  padding: 6px 10px;
  border: 0;
  border-radius: var(--wao-radius-control);
  background: transparent;
  color: var(--wao-text);
  font: inherit;
  font-size: var(--wao-font-body);
  line-height: 1.4;
  text-align: left;
  cursor: pointer;
  transition: background-color 0.14s ease, color 0.14s ease;
}

.im-dm-menu > button.im-dm-menu-row[type='button']:hover:not(:disabled) {
  background: var(--wao-bg-hover);
  color: var(--wao-text);
}

.im-dm-menu > button.im-dm-menu-row[type='button']:focus-visible {
  outline: 2px solid var(--wao-primary);
  outline-offset: -2px;
}

.im-dm-menu > button.im-dm-menu-row[type='button']:disabled {
  opacity: 0.52;
  cursor: default;
}

.im-dm-menu > button.im-dm-menu-secondary[type='button'] {
  color: var(--wao-text-3);
}

.im-dm-menu > button.im-dm-menu-secondary[type='button']:hover:not(:disabled) {
  color: var(--wao-text);
}

.im-dm-menu-label {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.im-dm-menu-divider {
  height: 1px;
  margin: 4px 6px;
  background: var(--wao-divider);
}

.im-dm-switch-track {
  position: relative;
  display: inline-flex;
  align-items: center;
  flex: none;
  width: 30px;
  height: 18px;
  padding: 2px;
  border-radius: var(--wao-radius-pill);
  background: var(--wao-text-weak);
  transition: background-color 0.15s ease;
}

.im-dm-switch-track::after {
  content: '';
  width: 14px;
  height: 14px;
  border-radius: 50%;
  background: var(--wao-bg-card);
  transition: transform 0.15s ease;
}

[role='switch'][aria-checked='true'] .im-dm-switch-track {
  background: var(--wao-primary);
}

[role='switch'][aria-checked='true'] .im-dm-switch-track::after {
  transform: translateX(12px);
  background: var(--wao-on-primary);
}

.im-modal-scroll-wrap,
.im-group-drawer-wrap {
  position: relative;
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.im-modal-scroll-wrap::after,
.im-group-drawer-wrap::after {
  content: '';
  position: absolute;
  inset-inline: 0;
  bottom: 0;
  height: 22px;
  pointer-events: none;
  opacity: 0;
  background: linear-gradient(to top, var(--wao-bg-card), transparent);
  transition: opacity 0.14s ease;
  z-index: 1;
}

.im-modal-scroll-wrap.has-scroll-bottom::after,
.im-group-drawer-wrap.has-scroll-bottom::after {
  opacity: 1;
}

.im-modal-scroll {
  flex: 1;
  min-height: 0;
  max-height: min(62dvh, 480px);
  overflow-y: auto;
  overscroll-behavior: contain;
}

.im-dm-twin-body {
  padding: 0 var(--wao-space-3) var(--wao-space-3);
}

.im-dm-twin-body :deep(.im-pref-section) {
  border-block-start: 0;
  padding: 0;
  gap: 12px;
}

.im-dm-twin-body :deep(.im-bot-row) {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 10px 12px;
  border: 0;
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-sub);
  color: var(--wao-text);
  font: inherit;
  text-align: left;
  cursor: pointer;
  transition: background-color 0.14s ease;
}

.im-dm-twin-body :deep(.im-bot-row:hover) {
  background: var(--wao-bg-hover);
}

.im-drawer-group-info {
  overflow: hidden;
  min-height: 0;
}

.im-group-drawer-scroll {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  overscroll-behavior: contain;
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding-bottom: var(--wao-space-4);
}

.im-group-surface {
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-sub);
  overflow: hidden;
}

.im-group-surface > button.im-group-profile-btn[type='button'] {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 12px;
  border: 0;
  background: transparent;
  color: var(--wao-text);
  text-align: left;
  cursor: pointer;
  transition: background-color 0.14s ease;
}

.im-group-surface > button.im-group-profile-btn[type='button']:hover {
  background: var(--wao-bg-hover);
  color: var(--wao-text);
}

.im-group-profile-meta {
  flex: 1;
  min-width: 0;
  display: grid;
  gap: 2px;
}

.im-group-profile-meta b {
  font-size: var(--wao-font-body);
  font-weight: var(--wao-weight-heading);
  color: var(--wao-text);
}

.im-group-profile-meta small {
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
}

.im-group-profile-action {
  flex: none;
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
  white-space: nowrap;
}

.im-group-members-surface {
  padding: 12px;
}

.im-group-members-surface :deep(.im-pref-section) {
  border-block-start: 0;
  padding: 0;
  gap: 10px;
}

.im-group-controls-surface {
  display: flex;
  flex-direction: column;
}

.im-group-controls-surface > button.im-group-control-row[type='button'] {
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--wao-space-1);
  min-height: 42px;
  padding: 10px 12px;
  border: 0;
  background: transparent;
  color: var(--wao-text);
  font: inherit;
  font-size: var(--wao-font-body);
  text-align: left;
  cursor: pointer;
  transition: background-color 0.14s ease;
}

.im-group-controls-surface > button.im-group-control-row[type='button'] + button.im-group-control-row[type='button'] {
  border-top: 1px solid var(--wao-divider);
}

.im-group-controls-surface > button.im-group-control-row[type='button']:hover:not(:disabled) {
  background: var(--wao-bg-hover);
  color: var(--wao-text);
}

.im-group-row-tail {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.im-group-row-meta {
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
}

.im-group-chevron {
  flex: none;
  color: var(--wao-text-3);
  font-size: var(--wao-font-section);
}

.im-group-danger-wrap {
  padding-top: 4px;
}

.im-group-danger-btn {
  width: 100%;
}

.im-choose-bar {
  flex-wrap: nowrap;
  gap: var(--wao-space-1);
}

.im-choose-actions {
  flex: 1 1 auto;
  min-width: 0;
  display: flex;
  flex-wrap: nowrap;
  align-items: center;
  justify-content: flex-end;
  gap: var(--wao-space-1);
}

.im-choose-primary,
.im-choose-secondary,
.im-choose-secondary-inline {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.im-choose-secondary {
  padding-inline-start: 6px;
  border-inline-start: 1px solid var(--wao-divider);
}

.im-choose-split-group {
  display: inline-flex;
  align-items: stretch;
}

.im-choose-split-group :deep(.im-choose-split-main) {
  border-top-right-radius: 0;
  border-bottom-right-radius: 0;
}

.im-choose-split-group > button.im-choose-split-caret[type='button'] {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 28px;
  padding: 0 6px;
  border: 1px solid var(--wao-line-control);
  border-inline-start: 0;
  border-top-left-radius: 0;
  border-bottom-left-radius: 0;
  border-top-right-radius: var(--wao-radius-control);
  border-bottom-right-radius: var(--wao-radius-control);
  background: var(--wao-bg-card);
  color: var(--wao-text-2);
  font: inherit;
  font-size: var(--wao-font-body);
  cursor: pointer;
  transition: background-color 0.14s ease, color 0.14s ease, border-color 0.14s ease;
}

.im-choose-split-group > button.im-choose-split-caret[type='button']:hover:not(:disabled),
.im-choose-split-group > button.im-choose-split-caret[type='button'][aria-expanded='true'] {
  background: var(--wao-bg-hover);
  color: var(--wao-text);
  border-color: var(--wao-line-strong);
}

.im-choose-split-group > button.im-choose-split-caret[type='button']:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.im-choose-bar :deep(.im-choose-delete) {
  background: transparent;
  border-color: transparent;
  color: var(--wao-danger);
}

.im-choose-bar :deep(.im-choose-delete:hover:not(:disabled)) {
  background: var(--wao-danger-soft);
  border-color: transparent;
  color: var(--wao-danger);
}

.im-choose-secondary > button.im-choose-more-trigger[type='button'] {
  display: none;
  align-items: center;
  gap: 2px;
  min-height: 32px;
  padding: 6px 10px;
  border: 1px solid transparent;
  border-radius: var(--wao-radius-control);
  background: transparent;
  color: var(--wao-text-2);
  font: inherit;
  font-size: var(--wao-font-body);
  white-space: nowrap;
  cursor: pointer;
  transition: background-color 0.14s ease, color 0.14s ease;
}

.im-choose-secondary > button.im-choose-more-trigger[type='button']:hover:not(:disabled),
.im-choose-secondary > button.im-choose-more-trigger[type='button'][aria-expanded='true'] {
  background: var(--wao-bg-hover);
  color: var(--wao-text);
}

.im-choose-menu {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.im-choose-menu > button.im-choose-menu-item[type='button'] {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 34px;
  padding: 6px 10px;
  border: 0;
  border-radius: var(--wao-radius-control);
  background: transparent;
  color: var(--wao-text);
  font: inherit;
  font-size: var(--wao-font-body);
  text-align: left;
  white-space: nowrap;
  cursor: pointer;
  transition: background-color 0.14s ease, color 0.14s ease;
}

.im-choose-menu > button.im-choose-menu-item[type='button']:hover:not(:disabled) {
  background: var(--wao-bg-hover);
  color: var(--wao-text);
}

.im-choose-menu > button.im-choose-menu-item[type='button'].is-danger {
  color: var(--wao-danger);
}

.im-choose-menu > button.im-choose-menu-item[type='button'].is-danger:hover:not(:disabled) {
  background: var(--wao-danger-soft);
  color: var(--wao-danger);
}

.im-choose-menu > button.im-choose-menu-item[type='button']:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.im-choose-menu-label {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
}

.im-choose-menu-hint {
  flex: none;
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
}

@media (max-width: 960px) {
  .im-choose-bar {
    flex-wrap: wrap;
    row-gap: 6px;
  }

  .im-choose-actions {
    flex-wrap: wrap;
    justify-content: space-between;
    width: 100%;
    gap: 6px;
  }

  .im-choose-primary {
    flex-wrap: wrap;
    gap: 6px;
  }

  .im-choose-secondary {
    margin-inline-start: auto;
    padding-inline-start: 0;
    border-inline-start: 0;
  }

  .im-choose-secondary-inline {
    display: none;
  }

  .im-choose-secondary > button.im-choose-more-trigger[type='button'] {
    display: inline-flex;
  }
}

@media (prefers-reduced-motion: reduce) {
  .im-dm-switch-track,
  .im-dm-switch-track::after,
  .im-modal-scroll-wrap::after,
  .im-group-drawer-wrap::after,
  .im-choose-split-group > button.im-choose-split-caret[type='button'],
  .im-choose-secondary > button.im-choose-more-trigger[type='button'],
  .im-choose-menu > button.im-choose-menu-item[type='button'] {
    transition: none;
  }
}
</style>
