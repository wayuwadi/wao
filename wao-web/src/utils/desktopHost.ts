import type { BuildStage } from './updateProgress'
import type { DrawingFile, DrawingFileSummary, DrawingGroupIndex } from '@/api/drawings'
import type { Doc, KnowledgeBase, Task, Project } from '@/types'
import type { AuthSession } from '@/api/auth'

export interface UnsavedUpgradeSummary {
  docs: Array<{ id: string; title: string; conflict: boolean; error: string }>
  tasks: Array<{ id: string; title: string }>
}

export interface DesktopTaskStorage {
  copies: ReadonlyMap<string, string>
  put(key: string, raw: string): Promise<void>
  remove(key: string, revision: string): Promise<void>
}

export type MacCalendarAuthStatus =
  | 'not_determined'
  | 'authorized'
  | 'denied'
  | 'restricted'
  | 'unsupported'

export interface MacCalendarAuthState {
  supported: boolean
  status: MacCalendarAuthStatus
}

export interface MacSystemCalendar {
  id: string
  title: string
  sourceTitle: string
  colorHex: string
  type: string
}

export interface MacSystemCalendarEvent {
  uid: string
  calendarId: string
  title: string
  start: string
  end: string
  allDay: boolean
  location: string
  url: string | null
  busy: 'BUSY' | 'FREE' | 'UNKNOWN'
}

export interface DesktopMacCalendar {
  authStatus(): Promise<MacCalendarAuthState>
  requestAccess(): Promise<MacCalendarAuthState>
  listCalendars(): Promise<MacSystemCalendar[]>
  listEvents(
    calendarIds: string[],
    fromIso: string,
    toIso: string,
  ): Promise<MacSystemCalendarEvent[]>
  openSettings(): Promise<void>
  onChanged(handler: () => void): Promise<() => void>
}

export interface OrcaBotInfo {
  id: string
  name: string
  agent: string
  paused: boolean
  specialty: string
  hasHomeChat: boolean
  chatCount: number
  environment?: string
  hostName?: string
  isLocal?: boolean
  serverId?: string
  reachable?: boolean
  cachedAt?: string
  stale?: boolean
}

export interface OrcaBotGroup {
  environment: string
  hostName: string
  isLocal: boolean
  serverId?: string
  reachable: boolean
  cachedAt?: string
  stale?: boolean
  bots: OrcaBotInfo[]
}

export interface OrcaStatusAndBots {
  installed: boolean
  running: boolean
  executable?: string
  bots: OrcaBotInfo[]
  cachedAt?: string
  stale?: boolean
  groups?: OrcaBotGroup[]
  error?: string
}

export type OrcaSendMode = 'home' | 'new_chat'

export type OrcaSendStatus = 'sent' | 'queued'

export type OrcaQueueReason = 'offline' | 'network_retry' | 'attachment_pending'

export interface OrcaStageAttachment {
  marker: string
  fileName: string
  path: string
}

export interface OrcaStagedFile {
  marker: string
  fileName: string
  localPath: string
}

export interface OrcaSendRequest {
  botId: string
  botName: string
  mode: OrcaSendMode
  subject: string
  body: string
  attachments: OrcaStageAttachment[]
  targetEnvironment?: string
  hostName?: string
  serverId?: string
  roomId?: string
  messageIds?: string[]
  retryRequestId?: string
  retryHandoffId?: string
  retryStagedFiles?: OrcaStagedFile[]
}

export interface OrcaSendResult {
  ok: boolean
  status?: OrcaSendStatus
  queueId?: string
  queuedAt?: string
  targetEnvironment?: string
  reason?: OrcaQueueReason
  channel?: 'agent_send' | 'orchestration_send'
  mode?: OrcaSendMode
  botId?: string
  botName?: string
  chatId?: string | null
  requestId?: string | null
  messageId?: string | null
  delivery?: string | null
  handoffId?: string
  stagedFiles?: OrcaStagedFile[]
  retryable?: boolean
  retryRequestId?: string | null
  error?: string
}

export type QueuedHandoffStatus = 'queued' | 'sending' | 'failed'

export interface QueuedHandoff {
  queueId: string
  roomId: string
  messageIds: string[]
  targetBot: string
  targetEnvironment?: string
  hostName?: string
  queuedAt: string
  attempts: number
  nextRetryAt?: string
  status: QueuedHandoffStatus
}

export interface RetryQueuedHandoffResult {
  ok: boolean
  status: OrcaSendStatus
  queueId: string
}

export interface CancelQueuedHandoffResult {
  ok: boolean
  queueId: string
}

export interface OrcaOpenBotRequest {
  launchOnly?: boolean
  botId?: string
  botName?: string
  chatId?: string
  environment?: string
  botItem?: number
}

export interface OrcaOpenWorkerRequest {
  dispatchId?: string
  chatId?: string
  worktree?: string
  botId?: string
  environment?: string
}

export interface OrcaDecisionOption {
  label: string
  detail?: string
  recommended: boolean
}

export interface OrcaDecision {
  question: string
  replies: OrcaDecisionOption[]
  multi: boolean
}

export interface OrcaNeedsYouItem {
  uid: string
  number: number
  botId: string
  botName: string
  environment?: string
  hostName?: string
  title: string
  status: string
  lastEventId: string
  questionEventId?: string
  questionGist: string
  questionText: string
  decisions: OrcaDecision[]
  lastActivityAt: number
  createdAt: number
  updatedAt: number
  dedupeKey: string
}

export interface OrcaBotRuntime {
  id: string
  name: string
  agent: string
  paused: boolean
  specialty: string
  needsYouCount: number
  working: boolean
  state: 'working' | 'idle' | 'paused' | 'offline'
  unread: boolean
  lastSummary: string
  lastActivityAt: number
  environment?: string
  hostName?: string
  model?: string
  workerCount?: number
}

export interface OrcaNeedsYouSnapshot {
  installed: boolean
  running: boolean
  updatedAt: number
  worktreesUpdatedAt: number
  needsYouCount: number
  workingCount: number
  items: OrcaNeedsYouItem[]
  bots: OrcaBotRuntime[]
  error?: string
}

export interface OrcaNeedsYouSnapshotOptions {
  forceRefresh?: boolean
  forceRemote?: boolean
  includeWorktrees?: boolean
  targetEnv?: string
}

export interface OrcaMonitorPrefs {
  enabled: boolean
  trayBadge: boolean
  notifications: boolean
}

export type OrcaPickerTipKind = 'empty' | 'offline'

export interface OrcaPickerDisplayState {
  mode: 'picker' | 'tip'
  tipKind?: OrcaPickerTipKind | null
  generation: number
}

export interface ChatCopyImageInput {
  path?: string
  dataBase64?: string
  fileName: string
  mediaType?: string
}

export type ChatCopySegment =
  | { kind: 'text'; text: string; html?: string }
  | { kind: 'image'; imageIndex: number }

export interface ChatCopyMediaRequest {
  mode: 'image' | 'rich'
  text: string
  segments: ChatCopySegment[]
  images: ChatCopyImageInput[]
}

export interface ChatCopyMediaResult {
  imageCount: number
  hasText: boolean
}

export interface RegiaSummaryDto {
  needsYou: number
  workingBots: number
  activeWorkers: number
  openPrs: number
}

export type RegiaBotState = 'working' | 'needs_you' | 'idle' | 'paused' | 'offline'

export interface RegiaBotDto {
  id: string
  name: string
  state: RegiaBotState
  currentTask?: string
  needsYouCount: number
  workerCount: number
  environment?: string
  hostName?: string
  model?: string
  updatedAt?: number
}

export interface RegiaWorkerDto {
  id: string
  botId: string
  label: string
  state: 'running' | 'idle'
  branch?: string
  prNumber?: number
  prUrl?: string
  environment?: string
  dispatchId?: string
  chatId?: string
  worktree?: string
  startedAt?: number
  elapsedSec?: number
  recentSummary?: string
}

export interface RegiaOpenPrDto {
  number: number
  title: string
  url: string
  repo?: string
  branch?: string
  botId?: string
  workerId?: string
  state: string
}

export type RegiaItemStatus = 'needs_you' | 'in_progress' | 'waiting' | 'planned'

export interface RegiaItemDto {
  uid: string
  number: number
  botId: string
  botName: string
  title: string
  status: RegiaItemStatus
  updatedAt?: string
  environment?: string
  hostName?: string
}

export interface RegiaSnapshotDto {
  fetchedAt: number
  installed?: boolean
  running: boolean
  error?: string
  summary: RegiaSummaryDto
  bots: RegiaBotDto[]
  workers: RegiaWorkerDto[]
  items: RegiaItemDto[]
  openPrs?: RegiaOpenPrDto[]
}

export interface WaoOrcaBridge {
  listBots(): Promise<OrcaStatusAndBots>
  send(request: OrcaSendRequest): Promise<OrcaSendResult>
  openBot(request: OrcaOpenBotRequest): Promise<boolean>
  openWorker?(request: OrcaOpenWorkerRequest): Promise<boolean>
  warmAttachments?(paths: string[]): Promise<{ ok: boolean; generation?: number }>
  cancelWarmAttachments?(generation?: number): Promise<{ ok: boolean }>
  getNeedsYouSnapshot?(options?: OrcaNeedsYouSnapshotOptions): Promise<OrcaNeedsYouSnapshot>
  triggerNeedsYou?(): Promise<{ action: 'noop' | 'tip' | 'opened' | 'picker'; tipKind?: OrcaPickerTipKind; count: number; botId?: string; botItem?: number }>
  getItemDetail?(itemUid: string): Promise<Record<string, unknown>>
  getMonitorPrefs?(): Promise<OrcaMonitorPrefs>
  setMonitorPrefs?(prefs: Partial<OrcaMonitorPrefs>): Promise<OrcaMonitorPrefs>
  getRegiaSnapshot?(options?: { force?: boolean; targetEnv?: string }): Promise<RegiaSnapshotDto>
  listQueuedHandoffs?(): Promise<QueuedHandoff[]>
  retryQueuedHandoff?(queueId: string): Promise<RetryQueuedHandoffResult>
  cancelQueuedHandoff?(queueId: string): Promise<CancelQueuedHandoffResult>
}

export interface ChatConversionsBridgeRequest {
  scope: string
  op: 'sync' | 'upsert' | 'remove' | 'clear' | 'notify'
  notify?: boolean
  seed?: import('@/utils/chatOptimisticConversions').OptimisticConversionRecord[]
  records?: import('@/utils/chatOptimisticConversions').OptimisticConversionRecord[]
  roomId?: string
  joinedSeq?: number
  seqs?: number[]
  kind?: import('@/utils/chatOptimisticConversions').OptimisticConversionKind
  targetId?: string
}

export interface WaoTimeManualOverride {
  mode: 'force-on' | 'force-off'
  windowKey?: string
}

export interface DesktopAppearancePayload {
  theme: 'light' | 'dark'
  waoTimeCyber: boolean
  themeMode?: 'light' | 'dark' | 'system'
  surface?: 'mist' | 'neutral'
  manualOverride?: WaoTimeManualOverride | null
  bgHex?: string
  titlebarHex?: string
}

export type DesktopCustomShortcutId = 'home' | 'reading' | 'chat_latest'

export interface DesktopCustomShortcutState {
  id: DesktopCustomShortcutId
  label: string
  description: string
  scope: 'global' | 'chat_window'
  scopeLabel: '全局' | '仅聊天窗口内'
  defaultShortcut: string
  route?: string
  shortcut: string
  error?: string
}

export interface DesktopShortcutsSaveResult {
  ok: boolean
  items: DesktopCustomShortcutState[]
  errors: Partial<Record<DesktopCustomShortcutId, string>>
  message: string
}

export interface WaoWeReadOpenOptions {
  bookId: string
  title: string
  url: string
  mode?: 'read' | 'audio'
  dockBesideMain?: boolean
}

export interface WaoWeReadReaderBridge {
  open(options: WaoWeReadOpenOptions): Promise<{ opened: boolean }>
  toggleBossHide(): Promise<{ hidden: boolean }>
  isOpen(): Promise<{ open: boolean; hidden: boolean }>
}

// Only bundled builds install this object. The browser always uses its ordinary session.
declare global {
  interface Window {
    __WAO_INITIAL_APPEARANCE__?: DesktopAppearancePayload
    __WAO_LAST_GLOBAL_SHORTCUT_AT__?: number
    waoOrcaBridge?: WaoOrcaBridge
    waoWeReadReader?: WaoWeReadReaderBridge
    waoDrawingFocus?: (focused: boolean) => void
    waoPendingChatRoom?: string
    waoPendingChatMessage?: number
    waoPendingChatJumpLatest?: boolean
    waoChatEmojiHistory?: (request: import('@/composables/chatEmojiHistory').EmojiHistoryRequest) => Promise<[string, number][]>
    waoChatConversions?: (request: ChatConversionsBridgeRequest) => Promise<unknown>
    waoChatSetBadge?: (count: number) => void
    waoChatSyncAppearance?: (payload: DesktopAppearancePayload & { propagate?: boolean }) => Promise<void>
    waoSaveChatFile?: (path: string, name: string) => Promise<boolean>
    waoCopyChatMedia?: (request: ChatCopyMediaRequest) => Promise<ChatCopyMediaResult>
    waoOpenCaptureSettings?: () => Promise<void>
    waoCaptureChat?: (filename: string, mode?: 'gif' | 'scroll' | 'ocr', acceptDraft?: (file: File) => string) => Promise<File | null>
    waoPreviewLinkHead?: (url: string) => Promise<string | null>
    waoOpenExternalLink?: (url: string) => Promise<void>
    waoOpenQuickNote?: () => Promise<boolean>
    waoChatVersion?: string
    waoDesktop?: {
      installedVersion?: string
      localFirst?: boolean
      focusWorkspace?(): Promise<void>
      syncActiveModule?(payload: { module: string | null; path: string }): void
      syncAgyQuota?(): Promise<unknown>
      startScreenshot?(options?: {
        acceptDraft?: (file: File) => string
        mode?: 'gif' | 'scroll' | 'ocr'
        target?: 'free' | 'return' | 'reference' | 'note'
        filename?: string
        delayMs?: number
      }): Promise<File | null>
      pinClipboard?(): Promise<void>
      lookupSettings?: {
        read(): { enabled: boolean; shortcut: string }
        toggle(enabled: boolean): Promise<void>
        bind(key: string): Promise<void>
        setRecordingPaused?(paused: boolean): Promise<void>
      }
      quickShortcuts?: {
        read(): import('@/utils/globalQuickShortcuts').QuickOpenShortcutItemState[]
        extraOccupied(): import('@/utils/globalQuickShortcuts').ExtraShortcutOccupation[]
        save(
          next: import('@/utils/globalQuickShortcuts').QuickOpenShortcutConfig,
        ): Promise<import('@/utils/globalQuickShortcuts').QuickOpenShortcutApplyResult>
        resetAll(): Promise<import('@/utils/globalQuickShortcuts').QuickOpenShortcutApplyResult>
        setRecordingPaused(paused: boolean): Promise<void>
      }
      desktopShortcuts?: {
        read(): DesktopCustomShortcutState[]
        save(
          patch: Partial<Record<DesktopCustomShortcutId, string>>,
        ): Promise<DesktopShortcutsSaveResult>
        reset(id?: DesktopCustomShortcutId): Promise<DesktopShortcutsSaveResult>
        setRecordingPaused(paused: boolean): Promise<void>
      }
      screenshotPermissions?(): Promise<{ screen: boolean; accessibility: boolean; platform: string }>
      openScreenshotPermissions?(kind: 'screen' | 'accessibility'): Promise<void>
      macCalendar?: DesktopMacCalendar
      drawingWindow?(
        operation: 'open' | 'show' | 'hide' | 'toggle' | 'close' | 'set_floating',
        token: string,
        options?: { floating?: boolean },
      ): Promise<void>
      floatingModuleWindow?(
        module: 'todo' | 'calendar' | 'vault',
        operation: 'open' | 'show' | 'hide' | 'toggle' | 'close' | 'set_floating',
        token: string,
        options?: { floating?: boolean },
      ): Promise<void>
      openQuickNote?(): Promise<boolean>
      openExternal?(url: string): Promise<void>
      openCommunication?(room?: string, message?: number, options?: { floating?: boolean; toggle?: boolean }): Promise<void>
      setCommunicationUnread?(count: number, room?: string, message?: number): void
      notifyCommentMention?(): Promise<void>
      notifyCommunication?(room: string, title: string): Promise<void>
      playNotificationSound?(sound: string, volume: number): Promise<void>
      syncNotificationSoundPreference?(sound: string, volume: number): Promise<void>
      syncAppearance?(payload: DesktopAppearancePayload): Promise<void>
      open(args: { profile: string } | {
        email: string
        password?: string
        saved?: boolean
        remember?: boolean
        auto?: boolean
      }): Promise<AuthSession>
      previewRows?(accountId: string, member: string, domain: 'notes' | 'workspace'): {
        notes: Doc[]; docs?: Doc[]; kbs: KnowledgeBase[]; tasks: Task[]; projects: Project[]
      } | undefined
      localDrawings?(accountId: string, member: string): {
        list(): DrawingFileSummary[]
        groups?: DrawingGroupIndex
        file(id: string): DrawingFile | undefined
      } | undefined
      savedLogin?: {
        sessionOnly?: boolean
        hint(): Promise<{ email: string; auto: boolean } | null>
        forget(): Promise<void>
        notice: string
        passwordRequired?: boolean
      }
      taskAlarm?(account: string, member: string, change?: {
        key: string; expected: number; at: number; title: string; child: boolean
      }): Promise<{ items?: Record<string, number>; error?: string }>
      taskStorage?(account: string, member: string): DesktopTaskStorage | undefined
      clearTaskRecord?(account: string, key: string, operation: string): Promise<void>
      taskRecord(account: string, key: string, value?: string): Promise<string | null>
      last: string
      status: string
      details(section?: string): void
      update: {
        kind?: 'ui'; phase: string; version: string; notes: string; message: string
        buildStage?: BuildStage; buildStartedAt?: number
        current?: string; behind?: number; changes?: string[]; changeTimes?: number[]; changeAuthors?: string[]; problem?: string
      }
      restartUpdate(): Promise<void>
      bindUpdateGuard(save?: () => Promise<boolean>, inspectUnsaved?: () => UnsavedUpgradeSummary): void
      sync?(reason?: string): Promise<void>
    }
  }
}
export const desktopHost = () => window.waoDesktop
