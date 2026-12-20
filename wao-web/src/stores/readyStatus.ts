import { defineStore } from 'pinia'
import { ref, watch } from 'vue'
import { recordReady, type Room } from '@/api/conversations'
import { useSessionStore } from './session'
import { useConversations } from './conversations'
import { useConversationOutbox } from './conversationOutbox'
import { formatElapsedMinutes, formatRelativeTimestamp } from './waterReminder'

export const readyCooldownMs = 5 * 60_000
export const readyReminderCooldownMs = 10_000
export const readyTag = '[就位]'
export const readyCheckInBody = '[就位] 我就位了，进入 AI Building 状态！'
export const readyReminderPrefix = '快就位呀～'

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
  function lastReady(room: Room, reported?: number | null) {
    return Math.max(confirmed.value.get(readyKey(room)) ?? 0, reported ?? 0)
  }
  let generation = 0
  function isRecording(room: Room) {
    return recording.value.has(readyKey(room))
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
        return
      }
      throw error
    } finally {
      if (generation === start) recording.value.delete(key)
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
    },
    { flush: 'sync' },
  )
  return { readyReminderStatus, remindReady, isRecording, lastReady, checkIn }
})
