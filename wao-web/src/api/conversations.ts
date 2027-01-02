import { http, type ApiResponse } from './http'
import { presenceRequestHeaders } from '@/utils/presenceClient'

export type RoomKind = 'direct' | 'group' | string

export interface Room {
  description?: string
  avatarText?: string
  avatarColor?: string
  avatarOutline?: boolean
  avatarVersion?: number
  id: string
  direct: boolean
  isSelfChat?: boolean
  roomKind?: RoomKind
  topic?: unknown | null
  title: string
  ownerId: string
  lastSeq: number
  updatedAt: string
  joinedSeq: number
  readSeq: number
  pinned: boolean
  muted: boolean
  flagged?: boolean
  label?: string
  manualUnread?: boolean
  completed?: boolean
  preview: string | null
  unread: number
  latestUnreadSeq?: number | null
  firstUnreadSeq?: number | null
}
export interface Participant {
  groupAdmin?: boolean
  roomId: string
  memberId: string
  avatarVersion?: number | null
  name: string
  joinedSeq: number
  readSeq: number
  clientVersion?: string | null
  clientPlatform?: string | null
  clientOutdated?: boolean
  lastWaterAt?: number
  lastReadyAt?: number | null
  lastOfflineAt?: number | null
  lastMeditateAt?: number | null
  meditateTodayCount?: number
}
export interface TypingMember {
  memberId: string
  memberName: string
  expiresAt: number
}
export interface TypingStatusResponse {
  roomId: string
  typing: boolean
  expiresAt: number
}
export interface RoomTypingResponse {
  roomId: string
  typers: TypingMember[]
}
export interface TypingEvent {
  roomId: string
  memberId: string
  memberName: string
  typing: boolean
  expiresAt: number
}
export interface Inbox {
  onlineByMember?: Record<string, boolean>
  activityByMember?: Record<string, import('./presence').Activity>
  presenceByMember?: Record<string, import('./presence').MemberPresence>
  typingByRoom?: Record<string, TypingMember[]>
  rooms: Room[]
  threads?: ThreadInboxItem[]
  people: Participant[]
  calls: Ring[]
  latestClientVersion?: string | null
  urgent?: UrgentNotice[]
}
export interface UrgentNotice {
  roomId: string
  seq: number
  sender: string
  roomTitle: string
  preview: string
}
export type OrcaTwinMessageState =
  | 'queued'
  | 'offline_queued'
  | 'running'
  | 'succeeded'
  | 'failed'
  | 'cancelled'
  | 'timeout'
  | 'unauthorized'

export type DirectCallMode = 'audio' | 'video' | 'screen'
export type DirectCallStatus = 'active' | 'ended' | 'canceled'

export interface MessageMeta {
  kind?: 'orca_twin' | 'orca_twin_notice' | 'weread_quote' | 'direct_call' | string
  version?: number
  callId?: string
  mode?: DirectCallMode
  status?: DirectCallStatus
  startedAt?: number | null
  endedAt?: number | null
  durationSec?: number | null
  peerJoined?: boolean
  initiatorId?: string
  state?: OrcaTwinMessageState
  dispatchId?: string
  groupBotId?: string
  orcaBotId?: string
  botName?: string
  ownerMemberId?: string
  requesterId?: string
  requesterName?: string
  targetSeq?: number
  threadRootSeq?: number
  branchContextIsolated?: boolean
  autoFollowup?: boolean
  cancellable?: boolean
  retryable?: boolean
  nodeLabel?: string | null
  expiresAt?: string | null
  resultChatId?: string | null
  charCount?: number
  collapsible?: boolean
  cardTitle?: string | null
  cardSummary?: string | null
  redacted?: boolean
  errorCode?: string | null
  errorMessage?: string | null
  bookTitle?: string | null
  chapterTitle?: string | null
  quote?: string | null
  thought?: string | null
}

export type AutoContinueTarget = 'twin' | 'ai' | 'none'

export interface ThreadInboxItem {
  roomId: string
  roomTitle: string
  roomDirect: boolean
  rootSeq: number
  rootAuthor: string
  rootPreview: string | null
  title?: string | null
  lastSeq: number
  replyCount: number
  latestPreview: string | null
  latestSenderName: string | null
  updatedAt: string
  readSeq: number
  unread: number
  manualUnread: boolean
  pinned: boolean
  muted: boolean
  flagged: boolean
  completed: boolean
  archived: boolean
  relatedToMe: boolean
  boundTwinName?: string | null
  boundAi: boolean
  generating: boolean
}

export interface ThreadParticipantRead {
  memberId: string
  name: string
  joinedSeq: number
  readSeq: number
}

export interface ThreadOrganizationPatch {
  completed?: boolean
  archived?: boolean
  pinned?: boolean
  muted?: boolean
  flagged?: boolean
  unread?: boolean
}

export interface ThreadSummary {
  rootSeq: number
  replyCount: number
  participantNames: string[]
  latestReplyAt?: string | null
  boundTwinBotId?: string | null
  boundTwinName?: string | null
  boundAi: boolean
  generating: boolean
  latestSeq?: number
  unread?: number
  completed?: boolean
  archived?: boolean
}

export interface ThreadPage {
  rootMessage: Message
  originQuestion?: Message | null
  messages: Message[]
  hasMore: boolean
  threadSummary?: ThreadSummary | null
  title?: string | null
  participants?: ThreadParticipantRead[]
  completed?: boolean
  archived?: boolean
  pinned?: boolean
  muted?: boolean
  flagged?: boolean
  reactions?: Reaction[]
  attachments?: MessageAttachment[]
  conversions?: MessageConversion[]
  aiAsks?: AiAsk[]
}

export interface ThreadMessageEvent {
  roomId: string
  rootSeq: number
  message: Message
  attachments?: MessageAttachment[]
  aiAsk?: AiAsk | null
  action?: string
  version?: number
}

export interface ThreadSummaryEvent {
  roomId: string
  rootSeq: number
  threadSummary: ThreadSummary | null
  title?: string | null
  version?: number
}

export interface ThreadReadEvent {
  roomId: string
  rootSeq: number
  memberId: string
  readSeq: number
  version?: number
}

export interface ThreadOrganizedEvent {
  roomId: string
  rootSeq: number
  memberId: string
  completed: boolean
  archived: boolean
  pinned: boolean
  muted: boolean
  flagged: boolean
  manualUnread: boolean
  readSeq: number
  version?: number
}

export interface Message {
  seq: number
  senderId: string
  author: string
  body: string
  richBody?: string | null
  replySeq: number | null
  quote: string | null
  quoteDeleted?: boolean
  quoteAuthor?: string | null
  quoteFileName?: string | null
  quoteMediaType?: string | null
  fileName: string | null
  mediaType: string | null
  createdAt: string
  revision: number
  recalled: boolean
  nonce?: string | null
  urgent?: boolean
  taskCommentMention?: boolean
  nextAttachmentIdx?: number
  quoteFileIdx?: number | null
  meta?: MessageMeta | null
  threadRootSeq?: number | null
  threadSummary?: ThreadSummary | null
}
export interface TaskCommentPreview {
  taskId: string
  subId?: string | null
  commentId: string
  title: string
  status: string
  text: string
}
export interface MessageAttachment {
  seq: number
  idx: number
  fileName: string
  mediaType: string
}
export interface Reaction {
  seq: number
  memberId: string
  emoji: string
}
export type ConversionKind = 'note' | 'todo' | 'task' | 'orca' | string
export interface MessageConversion {
  id: string
  seq: number
  kind: ConversionKind
  status: string
  creatorId: string
  creatorName: string
  mine: boolean
  accessible: boolean
  targetId?: string | null
  targetTitle?: string | null
  targetStatus?: string | null
  targetRoute?: string | null
  meta?: Record<string, string> | null
  createdAt?: string | null
  updatedAt?: string | null
}
export interface Page {
  messages: Message[]
  reactions: Reaction[]
  attachments?: MessageAttachment[]
  conversions?: MessageConversion[]
  aiAsks?: AiAsk[]
}
export type AiAskStatus = 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled'
export interface AiAsk {
  id: string
  targetSeq: number
  answerSeq: number
  requesterId: string
  requesterName: string
  status: AiAskStatus
  webSearch: boolean
  modelLabel?: string | null
  errorMessage?: string | null
  attemptCount: number
  canRetry: boolean
  canCancel: boolean
  updatedAt?: string | null
  requestedModel?: string | null
  usedAgent?: string | null
  usedModel?: string | null
  usedModelLabel?: string | null
  fallbackTriggered?: boolean
  fallbackReason?: string | null
  fallbackNotice?: string | null
}
export interface AskAiResponse {
  askId: string
  answerSeq: number
  status: AiAskStatus
  alreadyExists: boolean
  ask: AiAsk
  requestedModel?: string | null
  usedAgent?: string | null
  usedModel?: string | null
  usedModelLabel?: string | null
  fallbackTriggered?: boolean
  fallbackReason?: string | null
  fallbackNotice?: string | null
}
export interface Settings {
  pinned?: boolean
  muted?: boolean
  title?: string
  invite?: string[]
  remove?: string
}
export interface Draft {
  nonce: string
  body: string
  richBody?: string | null
  reply?: number
  urgentRecipients?: string[]
  threadRootSeq?: number
  autoContinueTarget?: AutoContinueTarget
  autoContinueTwinBotId?: string
  alsoSendToMain?: boolean
  includeRecentContext?: boolean
}
const path = '/api/conversations'
export const NOT_MODIFIED = Symbol('not-modified')
export type NotModified = typeof NOT_MODIFIED

type EtagMode = 'capture' | 'conditional'
interface ActiveEtagContext {
  scope: string
  mode: EtagMode
}

let activeEtagContext: ActiveEtagContext | null = null
const inboxEtags = new Map<string, string>()
const messageEtags = new Map<string, string>()
const pageEtags = new WeakMap<Page, string>()

function messageEtagKey(scope: string, id: string, before?: number, query?: string) {
  return JSON.stringify([scope, id, before ?? null, query ?? ''])
}

export function withConversationEtag<T>(scope: string, mode: EtagMode, run: () => T): T {
  const prev = activeEtagContext
  activeEtagContext = scope ? { scope, mode } : null
  try {
    return run()
  } finally {
    activeEtagContext = prev
  }
}

export function hasInboxEtag(scope: string): boolean {
  return Boolean(scope && inboxEtags.has(scope))
}

export function hasMessageEtag(scope: string, id: string, before?: number, query?: string): boolean {
  return Boolean(scope && messageEtags.has(messageEtagKey(scope, id, before, query)))
}

export function getMessageEtag(scope: string, id: string, before?: number, query?: string): string | undefined {
  return scope ? messageEtags.get(messageEtagKey(scope, id, before, query)) : undefined
}

export function etagForPage(page: Page | null | undefined): string | undefined {
  return page ? pageEtags.get(page) : undefined
}

export function clearInboxEtag(scope?: string) {
  if (!scope) inboxEtags.clear()
  else inboxEtags.delete(scope)
}

export function clearRoomMessageEtags(scope?: string, roomId?: string) {
  if (!scope && !roomId) {
    messageEtags.clear()
    return
  }
  for (const key of [...messageEtags.keys()]) {
    try {
      const [entryScope, entryRoom] = JSON.parse(key) as [string, string]
      if ((!scope || entryScope === scope) && (!roomId || entryRoom === roomId)) {
        messageEtags.delete(key)
      }
    } catch {
      messageEtags.delete(key)
    }
  }
}

export function clearConversationEtags(scope?: string) {
  clearInboxEtag(scope)
  clearRoomMessageEtags(scope)
}

function headerValue(headers: unknown, name: string): string | undefined {
  if (!headers || typeof headers !== 'object') return undefined
  const record = headers as Record<string, unknown> & { get?: (key: string) => unknown }
  const raw = typeof record.get === 'function' ? record.get(name) : (record[name] ?? record[name.toLowerCase()])
  return typeof raw === 'string' && raw.trim() ? raw.trim() : undefined
}

async function data<T>(request: Promise<{ data: ApiResponse<T> }>) {
  return (await request).data.data
}
export const contacts = () => data<import('@/types').Member[]>(http.get(path + '/contacts'))
export const filteredRooms = (group: 'mentions' | 'documents') =>
  data<string[]>(http.get(path + '/filters/' + group))
export async function inbox(): Promise<Inbox> {
  const ctx = activeEtagContext
  const baseHeaders = presenceRequestHeaders()
  if (!ctx) return data<Inbox>(http.get(path, { headers: baseHeaders }))
  const stored = ctx.mode === 'conditional' ? inboxEtags.get(ctx.scope) : undefined
  const response = await http.get<ApiResponse<Inbox>>(path, {
    headers: stored ? { ...baseHeaders, 'If-None-Match': stored } : baseHeaders,
    validateStatus: (status) => (status >= 200 && status < 300) || status === 304,
  })
  const nextEtag = headerValue(response.headers, 'etag') ?? stored
  if (nextEtag) inboxEtags.set(ctx.scope, nextEtag)
  if (response.status === 304) return NOT_MODIFIED as unknown as Inbox
  return response.data.data
}
export interface MeditateCheckInResult {
  lastMeditateAt: number
  todayCount: number
}
export const recordWater = (id: string, member: string) =>
  data<number>(http.post(path + '/' + id + '/water', { member }))
export const recordMeditate = (id: string, member: string) =>
  data<MeditateCheckInResult>(http.post(path + '/' + id + '/meditate', { member }))
export const recordReady = (id: string, member: string) =>
  data<number>(http.post(path + '/' + id + '/ready', { member }))
export const recordOffline = (id: string, member: string) =>
  data<number>(http.post(path + '/' + id + '/offline', { member }))
export async function sendTyping(
  id: string,
  typing: boolean,
  options?: { keepalive?: boolean },
): Promise<TypingStatusResponse | null> {
  const url = path + '/' + encodeURIComponent(id) + '/typing'
  if (options?.keepalive && typeof fetch === 'function') {
    try {
      await fetch(url, {
        method: 'POST',
        credentials: 'same-origin',
        keepalive: true,
        headers: {
          'Content-Type': 'application/json',
          ...presenceRequestHeaders(),
        },
        body: JSON.stringify({ typing }),
      })
    } catch {
      /* 卸载期输入态清除静默容错 */
    }
    return null
  }
  return data<TypingStatusResponse>(
    http.post(url, { typing }, { headers: presenceRequestHeaders() }),
  )
}
export const fetchRoomTyping = (id: string) =>
  data<RoomTypingResponse>(http.get(path + '/' + encodeURIComponent(id) + '/typing'))
export const createRoom = (members: string[], title: string, nonce: string, group = false) =>
  data<string>(http.post(path, { members, title, nonce, group }))
export const ensureSelfRoom = () => data<string>(http.post(path + '/self'))
export const configure = (id: string, input: Settings) =>
  data<void>(http.patch(path + '/' + id, input))
export const organizeRoom = (
  id: string,
  input: { flagged?: boolean; label?: string; unread?: boolean; completed?: boolean },
) => data<void>(http.patch(path + '/' + id + '/organization', input))
export const dissolveRoom = (id: string) => data<void>(http.delete(path + '/' + id))
export type GroupBotKind = 'webhook' | 'orca_twin'
export type GroupBotInvokePolicy = 'owner_only' | 'whitelist' | 'all_members'

export interface GroupBot {
  description: string
  avatarColor: string
  avatarVersion: number
  id: string
  name: string
  botKind?: GroupBotKind
  ownerMemberId?: string | null
  ownerName?: string | null
  orcaBotId?: string | null
  preferredNodeId?: string | null
  preferredNodeLabel?: string | null
  invokePolicy?: GroupBotInvokePolicy
  allowedMemberIds?: string[] | null
  paused?: boolean
  online?: boolean
  onlineState?: 'online' | 'sleeping_or_stale' | 'offline' | null
  canInvoke?: boolean
}
export const avatarVersion = () => data<number | null>(http.get(path + '/avatar'))
export const saveAvatar = (image: ArrayBuffer) =>
  data<number>(http.put(path + '/avatar', image, { headers: { 'Content-Type': 'image/png' } }))
export const avatarUrl = (member: string, version: number) =>
  path + '/avatars/' + encodeURIComponent(member) + '?v=' + version
export const groupBots = (id: string) => data<GroupBot[]>(http.get(path + '/' + id + '/bots'))
export interface GroupProfile {
  name: string
  description: string
  avatarColor: string
  avatarText?: string
  avatarOutline?: boolean
  avatarImage?: string
  botKind?: GroupBotKind
  orcaBotId?: string
  preferredNodeId?: string | null
  invokePolicy?: GroupBotInvokePolicy
  allowedMemberIds?: string[]
  paused?: boolean
}
export const profileAvatar = (room: string, version: number, bot?: string) =>
  path + '/' + room + (bot ? '/bots/' + bot : '/profile') + '/avatar?v=' + version
export const saveProfile = (room: string, input: GroupProfile) =>
  data<void>(http.put(path + '/' + room + '/profile', input))
export const saveGroupBot = (room: string, bot: string, input: GroupProfile) =>
  data<GroupBot | null>(http.put(path + '/' + room + '/bots/' + bot, input))
export const setGroupAdmin = (room: string, member: string, enabled: boolean) =>
  data<void>(http.put(path + '/' + room + '/members/' + encodeURIComponent(member) + '/admin', null, { params: { enabled } }))
export const removeMembers = (room: string, members: string[]) =>
  data<void>(http.post(path + '/' + room + '/members/remove',members))
export const botDetail = (room: string, bot: string) =>
  data<{token: string | null}>(http.get(path + '/' + room + '/bots/' + bot))
export const resetBot = (room: string, bot: string) =>
  data<{token: string}>(http.post(path + '/' + room + '/bots/' + bot + '/reset'))
export const addGroupBot = (id: string, input: GroupProfile) =>
  data<{ id: string; token: string; profile?: GroupBot }>(http.post(path + '/' + id + '/bots', input))
export const removeGroupBot = (id: string, bot: string) =>
  data<void>(http.delete(path + '/' + id + '/bots/' + bot))
export async function messages(id: string, before?: number, query?: string): Promise<Page> {
  const ctx = activeEtagContext
  if (!ctx) {
    return data<Page>(http.get(path + '/' + id + '/messages', { params: { before, query } }))
  }
  const key = messageEtagKey(ctx.scope, id, before, query)
  const stored = ctx.mode === 'conditional' ? messageEtags.get(key) : undefined
  const response = await http.get<ApiResponse<Page>>(path + '/' + id + '/messages', {
    params: { before, query },
    headers: stored ? { 'If-None-Match': stored } : undefined,
    validateStatus: (status) => (status >= 200 && status < 300) || status === 304,
  })
  const nextEtag = headerValue(response.headers, 'etag') ?? stored
  if (nextEtag) messageEtags.set(key, nextEtag)
  if (response.status === 304) return NOT_MODIFIED as unknown as Page
  const body = response.data.data
  if (nextEtag && body && typeof body === 'object') pageEtags.set(body, nextEtag)
  return body
}
export const taskCommentPreview = (id: string, seq: number, signal: AbortSignal) =>
  data<TaskCommentPreview>(http.get(path + '/' + id + '/messages/' + seq + '/task-comment', { signal }))
export const fileUrl = (id: string, seq: number, idx = 0) =>
  idx > 0 ? path + '/' + id + '/files/' + seq + '/' + idx : path + '/' + id + '/files/' + seq
export const makeUrgent = (id: string, seq: number, recipients: string[]) =>
  data<void>(http.post(path + '/' + id + '/urgent/' + seq, recipients))
export const acknowledgeUrgent = (id: string, seq: number) =>
  data<void>(http.put(path + '/' + id + '/urgent/' + seq + '/ack'))
export async function readConversationFile(url: string, signal: AbortSignal): Promise<Blob> {
  if (!/^\/api\/conversations\/[A-Za-z0-9_-]+\/files\/\d+(?:\/\d+)?$/.test(url)) {
    throw new Error('附件地址无效')
  }
  try {
    const response = await http.get<Blob>(url, {
      responseType: 'blob', signal, timeout: 120_000, headers: { Accept: '*/*' },
    })
    if (response.status !== 200 || !response.data.size || !/^attachment(?:;|$)/i.test(response.headers['content-disposition'] || '')) {
      throw new Error('未取得附件原件，请检查登录后重试。')
    }
    return response.data
  } catch (error) {
    const failure = error as { status?: number; response?: { status?: number } }
    const status = failure.response?.status ?? failure.status
    if (status === 403 || status === 404) throw new Error('附件已撤回或你已无权访问。')
    if (status === 401) throw new Error('登录已过期，请重新登录后再试。')
    throw error
  }
}
export const read = (id: string, seq: number) =>
  data<void>(http.put(path + '/' + id + '/read/' + seq))
export const fetchConversions = (id: string, seqs: number[]) =>
  data<MessageConversion[]>(
    http.get(path + '/' + id + '/conversions', { params: { seqs: seqs.join(',') } }),
  )
export type ChatImageMaterializeTarget = 'todo' | 'note'
export interface MaterializeChatImageRef {
  seq: number
  idx: number
}
export interface MaterializedChatImage {
  seq: number
  idx: number
  id: string
  url: string
  previewUrl?: string | null
  name: string
}
export const materializeChatImages = (
  id: string,
  input: { target: ChatImageMaterializeTarget; attachments: MaterializeChatImageRef[] },
) =>
  data<MaterializedChatImage[]>(
    http.post(path + '/' + id + '/images/materialize', input, { timeout: 120_000 }),
  )
export const recordConversion = (
  id: string,
  seq: number,
  input: { kind: ConversionKind; targetId: string; status?: string; meta?: Record<string, string> },
) => data<MessageConversion[]>(http.post(path + '/' + id + '/messages/' + seq + '/conversions', input))
export const recordConversionsBatch = (
  id: string,
  input: { seqs: number[]; kind: ConversionKind; targetId: string; status?: string; meta?: Record<string, string> },
) => data<MessageConversion[]>(http.post(path + '/' + id + '/conversions/batch', input))
export const updateConversion = (
  id: string,
  seq: number,
  conversionId: string,
  input: { status?: string; meta?: Record<string, string> },
) => data<MessageConversion>(http.patch(path + '/' + id + '/messages/' + seq + '/conversions/' + conversionId, input))
export type OrcaReceiptStatus = 'queued' | 'delivered' | 'running' | 'needs_you' | 'done' | 'failed'
export type OrcaReceiptSource = 'auto' | 'relay' | 'manual'
export interface SubmitConversionReceiptInput {
  status: OrcaReceiptStatus
  summary?: string
  errorCode?: string
  autoNotify?: boolean
  prUrl?: string
  botItem?: number
  source?: OrcaReceiptSource
}
export const submitConversionReceipt = (
  id: string,
  seq: number,
  conversionId: string,
  input: SubmitConversionReceiptInput,
) =>
  data<MessageConversion>(
    http.post(
      path + '/' + id + '/messages/' + seq + '/conversions/' + encodeURIComponent(conversionId) + '/receipt',
      input,
    ),
  )
export const deleteConversion = (
  id: string,
  seq: number,
  conversionId: string,
  options?: { deleteTarget?: boolean },
) =>
  data<void>(
    http.delete(
      path + '/' + id + '/messages/' + seq + '/conversions/' + encodeURIComponent(conversionId),
      options?.deleteTarget ? { params: { deleteTarget: true } } : undefined,
    ),
  )
export const threadMessages = (id: string, rootSeq: number, before?: number, limit = 50) =>
  data<ThreadPage>(
    http.get(path + '/' + encodeURIComponent(id) + '/threads/' + rootSeq + '/messages', {
      params: { before, limit },
    }),
  )

export const markThreadRead = (roomId: string, rootSeq: number, seq: number) =>
  data<void>(
    http.put(path + '/' + encodeURIComponent(roomId) + '/threads/' + rootSeq + '/read/' + seq),
  )

export const organizeThread = (
  roomId: string,
  rootSeq: number,
  patch: ThreadOrganizationPatch,
) =>
  data<void>(
    http.patch(
      path + '/' + encodeURIComponent(roomId) + '/threads/' + rootSeq + '/organization',
      patch,
    ),
  )

export const updateThreadMeta = (
  roomId: string,
  rootSeq: number,
  input: { title: string | null },
) =>
  data<void>(
    http.patch(path + '/' + encodeURIComponent(roomId) + '/threads/' + rootSeq + '/meta', input),
  )

export const askAi = (
  id: string,
  seq: number,
  input: {
    clientRequestId: string
    instruction?: string
    webSearch?: boolean
    forceNew?: boolean
    model?: string
    agent?: string
    threadRootSeq?: number
    includeRecentContext?: boolean
  },
) => data<AskAiResponse>(http.post(path + '/' + id + '/messages/' + seq + '/ask-ai', input))
export const retryAiAsk = (id: string, askId: string, input?: { model?: string; agent?: string }) =>
  data<AskAiResponse>(
    http.post(
      path + '/' + id + '/ai-asks/' + encodeURIComponent(askId) + '/retry',
      input && (input.model || input.agent) ? input : undefined,
    ),
  )
export const cancelAiAsk = (id: string, askId: string) =>
  data<AiAsk>(http.post(path + '/' + id + '/ai-asks/' + encodeURIComponent(askId) + '/cancel'))
export const cancelGroupOrcaTwinDispatch = (roomId: string, dispatchId: string) =>
  data<import('./orcaRelay').OrcaDispatch>(
    http.post(path + '/' + roomId + '/orca-twins/dispatches/' + encodeURIComponent(dispatchId) + '/cancel'),
  )
export const retryGroupOrcaTwinDispatch = (roomId: string, dispatchId: string) =>
  data<import('./orcaRelay').OrcaDispatch>(
    http.post(path + '/' + roomId + '/orca-twins/dispatches/' + encodeURIComponent(dispatchId) + '/retry'),
  )
export interface DeleteMessagesResult {
  roomId: string
  deletedSeqs: number[]
  alreadyDeletedSeqs: number[]
  latestVisibleSeq: number
}
const DELETE_MESSAGES_BATCH_LIMIT = 100
export async function deleteMessages(id: string, seqs: number[]): Promise<DeleteMessagesResult> {
  const unique = [...new Set(seqs.filter((seq) => Number.isSafeInteger(seq) && seq > 0))].sort(
    (a, b) => a - b,
  )
  if (!unique.length) {
    throw new Error('请选择要删除的消息')
  }
  const url = path + '/' + encodeURIComponent(id) + '/messages/delete'
  if (unique.length <= DELETE_MESSAGES_BATCH_LIMIT) {
    return data<DeleteMessagesResult>(http.post(url, { seqs: unique }))
  }
  const deletedSeqs: number[] = []
  const alreadyDeletedSeqs: number[] = []
  let latestVisibleSeq = 0
  let roomId = id
  for (let i = 0; i < unique.length; i += DELETE_MESSAGES_BATCH_LIMIT) {
    const chunk = unique.slice(i, i + DELETE_MESSAGES_BATCH_LIMIT)
    const part = await data<DeleteMessagesResult>(http.post(url, { seqs: chunk }))
    roomId = part.roomId || roomId
    deletedSeqs.push(...(part.deletedSeqs ?? []))
    alreadyDeletedSeqs.push(...(part.alreadyDeletedSeqs ?? []))
    latestVisibleSeq = part.latestVisibleSeq
  }
  return {
    roomId,
    deletedSeqs: [...new Set(deletedSeqs)].sort((a, b) => a - b),
    alreadyDeletedSeqs: [...new Set(alreadyDeletedSeqs)].sort((a, b) => a - b),
    latestVisibleSeq,
  }
}
export function change(
  id: string,
  m: Message,
  body: string,
  recall = false,
  richBody?: string,
  images: File[] = [],
  removeAttachments: number[] = [],
) {
  const url = path + '/' + id + '/messages/' + m.seq
  if (!images.length) {
    return data<void>(
      http.patch(url, {
        body,
        richBody,
        recall,
        revision: m.revision,
        ...(removeAttachments.length ? { removeAttachments } : {}),
      }),
    )
  }
  const form = new FormData()
  form.append('revision', String(m.revision))
  form.append('body', body)
  form.append('richBody', richBody || '')
  removeAttachments.forEach(idx => form.append('removeAttachments', String(idx)))
  images.forEach(file => form.append('file', file))
  return data<void>(http.post(url + '/images', form, { timeout: 120000 }))
}
export const react = (id: string, seq: number, emoji: string, active = true) =>
  data<void>(
    http.put(path + '/' + id + '/messages/' + seq + '/reaction', null, {
      params: active ? { emoji } : { emoji, active: false },
    }),
  )
export const summarize = (id: string, sequences: number[]) =>
  data<string>(
    http.post(
      path + '/' + id + '/summary',
      { through: Math.max(...sequences), sequences },
      { timeout: 330000 },
    ),
  )
export function send(
  id: string,
  draft: Draft,
  files?: File | File[],
) {
  const list = Array.isArray(files) ? files : files ? [files] : []
  if (!list.length) return data<number>(http.post(path + '/' + id + '/messages', draft))
  const form = new FormData()
  form.append('nonce', draft.nonce)
  form.append('body', draft.body)
  if (draft.richBody) form.append('richBody', draft.richBody)
  if (draft.reply) form.append('reply', String(draft.reply))
  if (draft.threadRootSeq) form.append('threadRootSeq', String(draft.threadRootSeq))
  if (draft.autoContinueTarget) form.append('autoContinueTarget', draft.autoContinueTarget)
  if (draft.autoContinueTwinBotId) form.append('autoContinueTwinBotId', draft.autoContinueTwinBotId)
  if (draft.alsoSendToMain) form.append('alsoSendToMain', 'true')
  if (draft.includeRecentContext) form.append('includeRecentContext', 'true')
  draft.urgentRecipients?.forEach(member => form.append('urgentRecipients', member))
  list.forEach((file) => form.append('file', file))
  return data<number>(http.post(path + '/' + id + '/files', form, { timeout: 120000 }))
}

export interface Ring {
  roomId: string
  video: boolean
  count: number
}
export interface GroupLink {
  id: string
  title: string
  url: string
  document: boolean
}
export interface GroupEntry {
  seq: number
  author: string
  body: string
  fileName: string | null
  mediaType: string | null
  fileIdx?: number | null
}
export const groupInfo = (id: string) =>
  data<{ announcement: string | null; links: GroupLink[] }>(http.get(path + '/' + id + '/tabs'))
export const setAnnouncement = (id: string, text: string) =>
  data<void>(http.put(path + '/' + id + '/announcement', { text }))
export const addGroupLink = (id: string, link: Omit<GroupLink, 'id'>) =>
  data<void>(http.post(path + '/' + id + '/links', link))
export const removeGroupLink = (id: string, link: string) =>
  data<void>(http.delete(path + '/' + id + '/links/' + link))
export const groupEntries = (id: string, pins: boolean, before?: number) =>
  data<GroupEntry[]>(http.get(path + '/' + id + '/entries', { params: { pins, before } }))
export const pinMessage = (id: string, seq: number, pinned: boolean) =>
  data<void>(http.put(path + '/' + id + '/pins/' + seq, null, { params: { pinned } }))
