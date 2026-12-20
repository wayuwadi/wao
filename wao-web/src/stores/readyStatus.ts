import { defineStore } from 'pinia'
import { ref, watch } from 'vue'
import { recordOffline, recordReady, type Room } from '@/api/conversations'
import { toast } from '@/composables/toast'
import { useSessionStore } from './session'
import { useConversations } from './conversations'
import { useConversationOutbox } from './conversationOutbox'
import { formatElapsedMinutes, formatRelativeTimestamp } from './waterReminder'

export const readyCooldownMs = 5 * 60_000
export const offlineCooldownMs = 5 * 60_000
export const readyReminderCooldownMs = 10_000
export const readyTag = '[就位]'
export const readyCheckInBody = '[就位] 我就位了，进入 AI Building 状态！'
export const readyReminderPrefix = '快就位呀～'
export const offlineTag = '[下线]'
export const offlineCheckInBody = '[下线] 我下线了，收工休息啦～'
export const readyCooldownNotice = '本次私聊已记录就位状态，满 5 分钟后可再次记录'
export const offlineCooldownNotice = '本次私聊已记录下线状态，满 5 分钟后可再次记录'

export type DirectPresenceKind = 'ready' | 'offline' | 'none'

export interface LatestPresenceState {
  kind: DirectPresenceKind
  at: number | null
}

function validTimestamp(at?: number | null): number | null {
  if (at == null || !Number.isFinite(at) || at <= 0) return null
  return Number.isFinite(new Date(at).getTime()) ? at : null
}

export function resolveLatestPresenceState(
  lastReadyAt?: number | null,
  lastOfflineAt?: number | null,
): LatestPresenceState {
  const readyAt = validTimestamp(lastReadyAt)
  const offlineAt = validTimestamp(lastOfflineAt)
  if (readyAt == null && offlineAt == null) return { kind: 'none', at: null }
  if (offlineAt != null && (readyAt == null || offlineAt > readyAt)) {
    return { kind: 'offline', at: offlineAt }
  }
  return { kind: 'ready', at: readyAt }
}

export function formatPresenceStatusLabel(kind: DirectPresenceKind): string {
  if (kind === 'ready') return '就位'
  if (kind === 'offline') return '下线'
  return ''
}

function cooldownToastMessage(error: unknown, fallback: string): string {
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
  const readyKey = (room: Room) => JSON.stringify([room.id, room.joinedSeq])
  const recording = ref(new Set<string>())
  const confirmed = ref(new Map<string, number>())
  const recordingOffline = ref(new Set<string>())
  const confirmedOffline = ref(new Map<string, number>())
  function lastReady(room: Room, reported?: number | null) {
    return Math.max(confirmed.value.get(readyKey(room)) ?? 0, reported ?? 0)
  }
  function lastOffline(room: Room, reported?: number | null) {
    return Math.max(confirmedOffline.value.get(readyKey(room)) ?? 0, reported ?? 0)
  }
  let generation = 0
  function isRecording(room: Room) {
    return recording.value.has(readyKey(room))
  }
  function isRecordingOffline(room: Room) {
    return recordingOffline.value.has(readyKey(room))
  }
  async function checkIn(room: Room, reported?: number | null) {
    const member = session.userId
    const key = readyKey(room)
    const start = generation
    if (!room.direct || !member || session.recoveryRequired || isRecording(room)) return
    if (lastReady(room, reported) + readyCooldownMs > Date.now()) return
    recording.value.add(key)
    try {
      const at = await recordReady(room.id, member)
      if (generation !== start) return
      if (!Number.isSafeInteger(at) || at <= 0) throw new Error('就位时间未确认')
      if (inbox.ready && !inbox.visibleRooms.some(item => item.direct && readyKey(item) === key)) return
      confirmed.value.set(key, at)
      outbox.enqueue(room, { nonce: crypto.randomUUID(), body: readyCheckInBody }, undefined, 'send')
      void inbox.refresh()
      return at
    } catch (error) {
      if (generation === start && (error as { status?: number })?.status === 409) {
        void inbox.refresh()
        toast(cooldownToastMessage(error, readyCooldownNotice), 'ri-time-line', { tone: 'status' })
        return
      }
      throw error
    } finally {
      if (generation === start) recording.value.delete(key)
    }
  }
  async function checkOut(room: Room, reported?: number | null) {
    const member = session.userId
    const key = readyKey(room)
    const start = generation
    if (!room.direct || !member || session.recoveryRequired || isRecordingOffline(room)) return
    if (lastOffline(room, reported) + offlineCooldownMs > Date.now()) return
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
        toast(cooldownToastMessage(error, offlineCooldownNotice), 'ri-time-line', { tone: 'status' })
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
    setTimeout(() => {
      if (readyReminders.value.get(key) === nonce) readyReminders.value.delete(key)
    }, readyReminderCooldownMs)
  }

  watch(
    [() => session.account?.accountId, () => session.userId, () => session.recoveryRequired],
    () => {
      generation++
      readyReminders.value.clear()
      recording.value.clear()
      confirmed.value.clear()
      recordingOffline.value.clear()
      confirmedOffline.value.clear()
    },
    { flush: 'sync' },
  )
  return {
    readyReminderStatus,
    remindReady,
    isRecording,
    lastReady,
    checkIn,
    isRecordingOffline,
    lastOffline,
    checkOut,
  }
})
