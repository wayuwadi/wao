import { defineStore } from 'pinia'
import { getCurrentScope, onScopeDispose, ref, watch } from 'vue'
import { recordMeditate, type MeditateCheckInResult, type Room } from '@/api/conversations'
import { toast } from '@/composables/toast'
import { useSessionStore } from './session'
import { useConversations } from './conversations'
import { useConversationOutbox } from './conversationOutbox'
import { shanghaiDayStartMs } from './readyStatus'
import { formatElapsedMinutes, formatRelativeTimestamp } from './waterReminder'

export const meditateCooldownMs = 5 * 60_000
export const meditateReminderCooldownMs = 10_000
export const meditateEmojiToken = '[冥想]'
export const meditateEmojiHtml =
  '<span data-chat-emoji="WAO_MEDITATE" aria-label="冥想">[冥想]</span>'
export const meditateCheckInBody = '[冥想]我完成了 5 分钟冥想，放空充电完毕～'
export const meditateCheckInHtml = `<p>${meditateEmojiHtml}我完成了 5 分钟冥想，放空充电完毕～</p>`
export const meditateReminderPrefix = '歇 5 分钟闭眼冥想一下呀～'
export const meditateCooldownNotice = '本次私聊已记录冥想，满 5 分钟后可再次记录'

const SHANGHAI_OFFSET_MS = 8 * 60 * 60_000

/** 计算指定时间戳在 Asia/Shanghai (UTC+8) 业务时区的自然日键（YYYY-MM-DD）。 */
export function shanghaiDayKey(nowMs: number = Date.now()): string {
  const d = new Date(nowMs + SHANGHAI_OFFSET_MS)
  const y = d.getUTCFullYear()
  const m = String(d.getUTCMonth() + 1).padStart(2, '0')
  const day = String(d.getUTCDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

export function resolveMeditateTodayCount(
  lastMeditateAt?: number | null,
  reportedTodayCount?: number | null,
  nowMs: number = Date.now(),
): number {
  if (lastMeditateAt == null || !Number.isFinite(lastMeditateAt) || lastMeditateAt <= 0) {
    return 0
  }
  if (lastMeditateAt < shanghaiDayStartMs(nowMs)) {
    return 0
  }
  if (typeof reportedTodayCount === 'number' && Number.isFinite(reportedTodayCount) && reportedTodayCount > 0) {
    return Math.floor(reportedTodayCount)
  }
  return 1
}

export function formatMeditateReminderText(
  lastMeditateAt?: number | null,
  now: Date = new Date(),
): string {
  const rel = formatRelativeTimestamp(lastMeditateAt, now)
  if (!rel) {
    return `${meditateReminderPrefix}还没记录过冥想呢`
  }
  if (rel.totalMinutes < 1) {
    return `${meditateReminderPrefix}上次冥想是${rel.when}`
  }
  return `${meditateReminderPrefix}上次冥想还是${rel.when}（已经 ${formatElapsedMinutes(rel.totalMinutes)}没放松啦）`
}

export function buildMeditateReminderMessage(
  lastMeditateAt?: number | null,
  now: Date = new Date(),
) {
  const text = formatMeditateReminderText(lastMeditateAt, now)
  return {
    body: `${meditateEmojiToken}${text}`,
    richBody: `<p>${meditateEmojiHtml}${text}</p>`,
  }
}

function conflictToastMessage(error: unknown, fallback: string): string {
  const message = (error as { message?: unknown })?.message
  if (typeof message === 'string' && /[\u4e00-\u9fff]/.test(message)) {
    return message
  }
  return fallback
}

interface ConfirmedMeditate {
  at: number
  day: string
  count: number
}

export const useMeditateStatus = defineStore('meditate-status', () => {
  const session = useSessionStore()
  const inbox = useConversations()
  const outbox = useConversationOutbox()

  const meditateReminders = ref(new Map<string, string>())
  const reminderTimers = new Map<string, ReturnType<typeof setTimeout>>()
  const meditateKey = (room: Room) => JSON.stringify([room.id, room.joinedSeq])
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
  const confirmed = ref(new Map<string, ConfirmedMeditate>())
  const lastGlobalMeditateAt = ref(0)

  let generation = 0

  function ownParticipant(room: Room) {
    return (inbox.state.people ?? []).find(
      (person) => person.roomId === room.id && person.memberId === session.userId,
    )
  }

  function isRecording(room: Room) {
    return recording.value.has(meditateKey(room))
  }

  function lastMeditate(room: Room, reported?: number | null): number {
    const fallback = reported !== undefined ? reported : ownParticipant(room)?.lastMeditateAt
    return Math.max(confirmed.value.get(meditateKey(room))?.at ?? 0, fallback ?? 0)
  }

  function todayCount(
    room: Room,
    reportedAt?: number | null,
    reportedCount?: number | null,
    nowMs: number = Date.now(),
  ): number {
    const mine = ownParticipant(room)
    const effectiveReportedAt = reportedAt !== undefined ? reportedAt : mine?.lastMeditateAt
    const effectiveReportedCount = reportedCount !== undefined ? reportedCount : mine?.meditateTodayCount
    const fromServer = resolveMeditateTodayCount(effectiveReportedAt, effectiveReportedCount, nowMs)
    const local = confirmed.value.get(meditateKey(room))
    const today = shanghaiDayKey(nowMs)
    const fromLocal = local && local.day === today ? local.count : 0
    return Math.max(fromServer, fromLocal)
  }

  async function record(
    room: Room,
    reportedAt?: number | null,
  ): Promise<MeditateCheckInResult | undefined> {
    const member = session.userId
    const key = meditateKey(room)
    const start = generation
    if (!room.direct || !member || session.recoveryRequired || isRecording(room)) return
    if (lastMeditate(room, reportedAt) + meditateCooldownMs > Date.now()) return
    recording.value.add(key)
    try {
      const result = await recordMeditate(room.id, member)
      if (generation !== start) return
      const at = result?.lastMeditateAt
      const count = result?.todayCount
      if (!Number.isSafeInteger(at) || at <= 0) throw new Error('冥想时间未确认')
      if (inbox.ready && !inbox.visibleRooms.some((item) => item.direct && meditateKey(item) === key)) {
        return
      }
      const day = shanghaiDayKey(at)
      const normalizedCount =
        typeof count === 'number' && Number.isSafeInteger(count) && count > 0 ? count : 1
      confirmed.value.set(key, { at, day, count: normalizedCount })
      lastGlobalMeditateAt.value = Math.max(lastGlobalMeditateAt.value, at)
      outbox.enqueue(
        room,
        {
          nonce: crypto.randomUUID(),
          body: meditateCheckInBody,
          richBody: meditateCheckInHtml,
        },
        undefined,
        'send',
      )
      void inbox.refresh()
      return { lastMeditateAt: at, todayCount: normalizedCount }
    } catch (error) {
      if (generation === start && (error as { status?: number })?.status === 409) {
        void inbox.refresh()
        toast(conflictToastMessage(error, meditateCooldownNotice), 'ri-information-line', {
          tone: 'status',
        })
        return
      }
      throw error
    } finally {
      if (generation === start) recording.value.delete(key)
    }
  }

  function meditateReminderStatus(room: Room) {
    const nonce = meditateReminders.value.get(meditateKey(room))
    if (!nonce) return ''
    const entry = outbox.entries.find((item) => item.draft.nonce === nonce)
    if (entry?.status === 'failed') return '发送失败'
    return entry && !entry.seq ? '发送中…' : '已提醒'
  }

  function remindMeditate(room: Room, reportedPeerLastMeditateAt?: number | null) {
    const key = meditateKey(room)
    if (!room.direct || !session.userId || session.recoveryRequired || meditateReminders.value.has(key)) {
      return
    }
    if (
      inbox.ready &&
      !inbox.visibleRooms.some(
        (item) => item.direct && item.id === room.id && item.joinedSeq === room.joinedSeq,
      )
    ) {
      return
    }
    const peerLastMeditateAt =
      reportedPeerLastMeditateAt !== undefined
        ? reportedPeerLastMeditateAt
        : (inbox.state.people ?? []).find(
            (person) => person.roomId === room.id && person.memberId !== session.userId,
          )?.lastMeditateAt
    const { body, richBody } = buildMeditateReminderMessage(peerLastMeditateAt)
    const nonce = crypto.randomUUID()
    meditateReminders.value.set(key, nonce)
    outbox.enqueue(room, { nonce, body, richBody }, undefined, 'send')
    clearReminderTimer(key)
    let timer: ReturnType<typeof setTimeout> | null = null
    timer = setTimeout(() => {
      if (reminderTimers.get(key) === timer) reminderTimers.delete(key)
      timer = null
      if (meditateReminders.value.get(key) === nonce) meditateReminders.value.delete(key)
    }, meditateReminderCooldownMs)
    reminderTimers.set(key, timer)
  }

  watch(
    [() => session.account?.accountId, () => session.userId, () => session.recoveryRequired],
    () => {
      generation++
      clearAllReminderTimers()
      meditateReminders.value.clear()
      recording.value.clear()
      confirmed.value.clear()
      lastGlobalMeditateAt.value = 0
    },
    { flush: 'sync' },
  )
  if (getCurrentScope()) {
    onScopeDispose(clearAllReminderTimers)
  }

  return {
    meditateReminderStatus,
    remindMeditate,
    isRecording,
    lastMeditate,
    todayCount,
    lastGlobalMeditateAt,
    record,
  }
})
