import { defineStore } from 'pinia'
import { getCurrentScope, onScopeDispose, ref, watch } from 'vue'
import { recordOffline, recordReady, type Room } from '@/api/conversations'
import { toast } from '@/composables/toast'
import { useSessionStore } from './session'
import { useConversations } from './conversations'
import { useConversationOutbox } from './conversationOutbox'
import { formatElapsedMinutes, formatRelativeTimestamp } from './waterReminder'
import { DAILY_RITUAL_READY_EVENT } from '@/utils/dailyRituals'

export const readyCooldownMs = 5 * 60_000
export const offlineCooldownMs = 5 * 60_000
export const readyReminderCooldownMs = 10_000
export const readyTag = '[就位]'
export const readyCheckInBody = '[就位] 我就位了，进入 AI Building 状态！'
export const readyReminderPrefix = '快就位呀～'
export const offlineTag = '[下线]'
export const offlineCheckInBody = '[下线] 我下线了，收工休息啦～'
export const readyMutexNotice = '当前已处于就位状态，请先下线后再重新就位'
export const offlineMutexNotice = '当前已处于下线状态，请先就位后再下线'
export const offlineIdleNotice = '今日尚未就位，请先就位后再下线'
/** 保持历史导出名称兼容 */
export const readyCooldownNotice = readyMutexNotice
export const offlineCooldownNotice = offlineMutexNotice

const SHANGHAI_OFFSET_MS = 8 * 60 * 60_000
const DAY_MS = 24 * 60 * 60_000

export type DirectPresenceKind = 'ready' | 'offline' | 'none'
export type DirectPresenceMutexState = 'ready' | 'offline' | 'idle'

export interface LatestPresenceState {
  kind: DirectPresenceKind
  at: number | null
}

export interface ResolvedPresenceMutex {
  state: DirectPresenceMutexState
  activeReadyAt: number | null
  lastReadyAt: number | null
  lastOfflineAt: number | null
  canReady: boolean
  canOffline: boolean
  rolledOverFromPreviousDay: boolean
}

function validTimestamp(at?: number | null): number | null {
  if (at == null || !Number.isFinite(at) || at <= 0) return null
  return Number.isFinite(new Date(at).getTime()) ? at : null
}

/** 计算指定时间在 Asia/Shanghai (UTC+8) 业务时区的当日零点毫秒时间戳。 */
export function shanghaiDayStartMs(nowMs: number = Date.now()): number {
  const shifted = nowMs + SHANGHAI_OFFSET_MS
  return Math.floor(shifted / DAY_MS) * DAY_MS - SHANGHAI_OFFSET_MS
}

/**
 * 前后端一致的私聊「就位 / 下线」互斥状态机（按 Asia/Shanghai 零点自然跨日重置）：
 * - OFFLINE: lastOfflineAt 有效且 (lastReadyAt 无效或 lastOfflineAt >= lastReadyAt)
 * - READY: lastReadyAt 有效、属于 Asia/Shanghai 当日，且 (lastOfflineAt 无效或 lastReadyAt > lastOfflineAt)
 * - IDLE: 首次无历史记录，或隔夜旧就位在今日零点后自动重置
 */
export function resolveDirectPresenceMutex(
  lastReadyAt?: number | null,
  lastOfflineAt?: number | null,
  nowMs: number = Date.now(),
): ResolvedPresenceMutex {
  const readyAt = validTimestamp(lastReadyAt)
  const offlineAt = validTimestamp(lastOfflineAt)
  if (offlineAt != null && (readyAt == null || offlineAt >= readyAt)) {
    return {
      state: 'offline',
      activeReadyAt: null,
      lastReadyAt: readyAt,
      lastOfflineAt: offlineAt,
      canReady: true,
      canOffline: false,
      rolledOverFromPreviousDay: false,
    }
  }
  const todayStart = shanghaiDayStartMs(nowMs)
  if (readyAt != null && readyAt >= todayStart) {
    return {
      state: 'ready',
      activeReadyAt: readyAt,
      lastReadyAt: readyAt,
      lastOfflineAt: offlineAt,
      canReady: false,
      canOffline: true,
      rolledOverFromPreviousDay: false,
    }
  }
  return {
    state: 'idle',
    activeReadyAt: null,
    lastReadyAt: readyAt,
    lastOfflineAt: offlineAt,
    canReady: true,
    canOffline: false,
    rolledOverFromPreviousDay: readyAt != null,
  }
}

export function resolveLatestPresenceState(
  lastReadyAt?: number | null,
  lastOfflineAt?: number | null,
): LatestPresenceState {
  const readyAt = validTimestamp(lastReadyAt)
  const offlineAt = validTimestamp(lastOfflineAt)
  if (readyAt == null && offlineAt == null) return { kind: 'none', at: null }
  if (offlineAt != null && (readyAt == null || offlineAt >= readyAt)) {
    return { kind: 'offline', at: offlineAt }
  }
  return { kind: 'ready', at: readyAt }
}

export function formatPresenceStatusLabel(kind: DirectPresenceKind): string {
  if (kind === 'ready') return '就位'
  if (kind === 'offline') return '下线'
  return ''
}

function conflictToastMessage(error: unknown, fallback: string): string {
  const message = (error as { message?: unknown })?.message
  if (typeof message === 'string' && /[\u4e00-\u9fff]/.test(message)) {
    return message
  }
  return fallback
}

export function formatReadyReminderText(lastReadyAt?: number | null, now: Date = new Date()): string {
  const rel = formatRelativeTimestamp(lastReadyAt, now)
  if (!rel) {
    return `${readyReminderPrefix}还没记录过就位呢`
  }
  if (rel.totalMinutes < 1) {
    return `${readyReminderPrefix}上次就位是${rel.when}`
  }
  return `${readyReminderPrefix}上次就位还是${rel.when}（已经 ${formatElapsedMinutes(rel.totalMinutes)}没就位啦）`
}

export function buildReadyReminderMessage(lastReadyAt?: number | null, now: Date = new Date()) {
  const text = formatReadyReminderText(lastReadyAt, now)
  return {
    body: `${readyTag} ${text}`,
  }
}

export const useReadyStatus = defineStore('ready-status', () => {
  const session = useSessionStore()
  const inbox = useConversations()
  const outbox = useConversationOutbox()
  const readyReminders = ref(new Map<string, string>())
  const reminderTimers = new Map<string, ReturnType<typeof setTimeout>>()
  const readyKey = (room: Room) => JSON.stringify([room.id, room.joinedSeq])
  function clearReminderTimer(key: string) {
    const existing = reminderTimers.get(key)
    if (existing !== undefined) {
      clearTimeout(existing)
      reminderTimers.delete(key)
    }
  }
  function clearAllReminderTimers() {
    for (const timer of reminderTimers.values()) {
      clearTimeout(timer)
    }
    reminderTimers.clear()
  }
  const recording = ref(new Set<string>())
  const confirmed = ref(new Map<string, number>())
  const recordingOffline = ref(new Set<string>())
  const confirmedOffline = ref(new Map<string, number>())

  function ownParticipant(room: Room) {
    return (inbox.state.people ?? []).find(
      (person) => person.roomId === room.id && person.memberId === session.userId,
    )
  }

  function lastReady(room: Room, reported?: number | null) {
    const fallback = reported !== undefined ? reported : ownParticipant(room)?.lastReadyAt
    return Math.max(confirmed.value.get(readyKey(room)) ?? 0, fallback ?? 0)
  }
  function lastOffline(room: Room, reported?: number | null) {
    const fallback = reported !== undefined ? reported : ownParticipant(room)?.lastOfflineAt
    return Math.max(confirmedOffline.value.get(readyKey(room)) ?? 0, fallback ?? 0)
  }
  function mutexState(
    room: Room,
    reportedReadyAt?: number | null,
    reportedOfflineAt?: number | null,
    nowMs: number = Date.now(),
  ): ResolvedPresenceMutex {
    return resolveDirectPresenceMutex(
      lastReady(room, reportedReadyAt),
      lastOffline(room, reportedOfflineAt),
      nowMs,
    )
  }

  let generation = 0
  function isRecording(room: Room) {
    return recording.value.has(readyKey(room))
  }
  function isRecordingOffline(room: Room) {
    return recordingOffline.value.has(readyKey(room))
  }

  async function checkIn(
    room: Room,
    reportedReadyAt?: number | null,
    reportedOfflineAt?: number | null,
  ) {
    const member = session.userId
    const key = readyKey(room)
    const start = generation
    if (!room.direct || !member || session.recoveryRequired || isRecording(room) || isRecordingOffline(room)) {
      return
    }
    const current = mutexState(room, reportedReadyAt, reportedOfflineAt)
    if (!current.canReady) return
    recording.value.add(key)
    try {
      const at = await recordReady(room.id, member)
      if (generation !== start) return
      if (!Number.isSafeInteger(at) || at <= 0) throw new Error('就位时间未确认')
      if (inbox.ready && !inbox.visibleRooms.some(item => item.direct && readyKey(item) === key)) return
      confirmed.value.set(key, at)
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent(DAILY_RITUAL_READY_EVENT, { detail: { memberId: member, at } }))
      }
      outbox.enqueue(room, { nonce: crypto.randomUUID(), body: readyCheckInBody }, undefined, 'send')
      void inbox.refresh()
      return at
    } catch (error) {
      if (generation === start && (error as { status?: number })?.status === 409) {
        void inbox.refresh()
        toast(conflictToastMessage(error, readyMutexNotice), 'ri-information-line', { tone: 'status' })
        return
      }
      throw error
    } finally {
      if (generation === start) recording.value.delete(key)
    }
  }

  async function checkOut(
    room: Room,
    reportedOfflineAt?: number | null,
    reportedReadyAt?: number | null,
  ) {
    const member = session.userId
    const key = readyKey(room)
    const start = generation
    if (!room.direct || !member || session.recoveryRequired || isRecordingOffline(room) || isRecording(room)) {
      return
    }
    const current = mutexState(room, reportedReadyAt, reportedOfflineAt)
    if (!current.canOffline) return
    recordingOffline.value.add(key)
    try {
      const at = await recordOffline(room.id, member)
      if (generation !== start) return
      if (!Number.isSafeInteger(at) || at <= 0) throw new Error('下线时间未确认')
      if (inbox.ready && !inbox.visibleRooms.some(item => item.direct && readyKey(item) === key)) return
      confirmedOffline.value.set(key, at)
      outbox.enqueue(room, { nonce: crypto.randomUUID(), body: offlineCheckInBody }, undefined, 'send')
      void inbox.refresh()
      return at
    } catch (error) {
      if (generation === start && (error as { status?: number })?.status === 409) {
        void inbox.refresh()
        toast(conflictToastMessage(error, offlineMutexNotice), 'ri-information-line', { tone: 'status' })
        return
      }
      throw error
    } finally {
      if (generation === start) recordingOffline.value.delete(key)
    }
  }

  function readyReminderStatus(room: Room) {
    const nonce = readyReminders.value.get(readyKey(room))
    if (!nonce) return ''
    const entry = outbox.entries.find(item => item.draft.nonce === nonce)
    if (entry?.status === 'failed') return '发送失败'
    return entry && !entry.seq ? '发送中…' : '已提醒'
  }
  function remindReady(room: Room, reportedPeerLastReadyAt?: number | null) {
    const key = readyKey(room)
    if (!room.direct || !session.userId || session.recoveryRequired || readyReminders.value.has(key)) return
    if (inbox.ready && !inbox.visibleRooms.some(item => item.direct && item.id === room.id && item.joinedSeq === room.joinedSeq)) return
    const peerLastReadyAt = reportedPeerLastReadyAt !== undefined
      ? reportedPeerLastReadyAt
      : (inbox.state.people ?? []).find(
          person => person.roomId === room.id && person.memberId !== session.userId,
        )?.lastReadyAt
    const { body } = buildReadyReminderMessage(peerLastReadyAt)
    const nonce = crypto.randomUUID()
    readyReminders.value.set(key, nonce)
    outbox.enqueue(room, { nonce, body }, undefined, 'send')
    clearReminderTimer(key)
    let timer: ReturnType<typeof setTimeout> | null = null
    timer = setTimeout(() => {
      if (reminderTimers.get(key) === timer) reminderTimers.delete(key)
      timer = null
      if (readyReminders.value.get(key) === nonce) readyReminders.value.delete(key)
    }, readyReminderCooldownMs)
    reminderTimers.set(key, timer)
  }

  watch(
    [() => session.account?.accountId, () => session.userId, () => session.recoveryRequired],
    () => {
      generation++
      clearAllReminderTimers()
      readyReminders.value.clear()
      recording.value.clear()
      confirmed.value.clear()
      recordingOffline.value.clear()
      confirmedOffline.value.clear()
    },
    { flush: 'sync' },
  )
  if (getCurrentScope()) {
    onScopeDispose(clearAllReminderTimers)
  }
  return {
    readyReminderStatus,
    remindReady,
    isRecording,
    lastReady,
    checkIn,
    isRecordingOffline,
    lastOffline,
    checkOut,
    mutexState,
  }
})
