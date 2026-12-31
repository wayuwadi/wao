import { defineStore } from 'pinia'
import { getCurrentScope, onScopeDispose, ref, watch } from 'vue'
import { recordWater, type Room } from '@/api/conversations'
import { useSessionStore } from './session'
import { useConversations } from './conversations'
import { useConversationOutbox } from './conversationOutbox'
import { clockTime } from '@/utils/time'

export const waterCooldownMs = 5 * 60_000
export const drinkBody = '[喝水]我喝水了！'
export const drinkHtml = '<p><span data-chat-emoji="WAO_WATER" aria-label="喝水">[喝水]</span>我喝水了！</p>'
export const waterReminderPrefix = '记得喝水呀～'
export const waterReminderEmojiToken = '[喝水]'
export const waterReminderEmojiHtml = '<span data-chat-emoji="WAO_WATER" aria-label="喝水">[喝水]</span>'

const pad2 = (n: number) => String(n).padStart(2, '0')
const sameDay = (a: Date, b: Date) =>
  a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate()

export function formatElapsedMinutes(totalMinutes: number): string {
  if (totalMinutes < 60) return `${totalMinutes} 分钟`
  const hours = Math.floor(totalMinutes / 60)
  const minutes = totalMinutes % 60
  if (hours >= 24 || minutes === 0) return `${hours} 小时`
  return `${hours} 小时 ${minutes} 分钟`
}

export function formatRelativeTimestamp(
  at?: number | null,
  now: Date = new Date(),
): { when: string; totalMinutes: number } | null {
  if (at == null || !Number.isFinite(at) || at <= 0) {
    return null
  }
  const last = new Date(at)
  if (!Number.isFinite(last.getTime())) {
    return null
  }
  const time = clockTime(last)
  const diffMs = now.getTime() - last.getTime()
  const totalMinutes = Math.floor(diffMs / 60_000)
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1)
  let when: string
  if (sameDay(last, now)) {
    when = ` ${time}`
  } else if (sameDay(last, yesterday)) {
    when = `昨天 ${time}`
  } else if (last.getFullYear() === now.getFullYear()) {
    when = ` ${pad2(last.getMonth() + 1)}-${pad2(last.getDate())} ${time}`
  } else {
    when = ` ${last.getFullYear()}-${pad2(last.getMonth() + 1)}-${pad2(last.getDate())} ${time}`
  }
  return { when, totalMinutes }
}

export function formatWaterReminderText(lastWaterAt?: number | null, now: Date = new Date()): string {
  const rel = formatRelativeTimestamp(lastWaterAt, now)
  if (!rel) {
    return `${waterReminderPrefix}还没记录过喝水呢`
  }
  if (rel.totalMinutes < 1) {
    return `${waterReminderPrefix}上次喝水是${rel.when}`
  }
  return `${waterReminderPrefix}上次喝水还是${rel.when}（已经 ${formatElapsedMinutes(rel.totalMinutes)}没喝啦）`
}

export function buildWaterReminderMessage(lastWaterAt?: number | null, now: Date = new Date()) {
  const text = formatWaterReminderText(lastWaterAt, now)
  return {
    body: `${waterReminderEmojiToken}${text}`,
    richBody: `<p>${waterReminderEmojiHtml}${text}</p>`,
  }
}

export const useWaterReminder = defineStore('water-reminder', () => {
  const session = useSessionStore()
  const inbox = useConversations()
  const outbox = useConversationOutbox()
  // 私聊和导航浮窗共享防连点状态，关闭浮窗后仍保留本次发送的回执。
  const waterReminders = ref(new Map<string, string>())
  const reminderTimers = new Map<string, ReturnType<typeof setTimeout>>()
  const waterKey = (room: Room) => JSON.stringify([room.id, room.joinedSeq])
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
  // Keep the request tied to its original private room even if the view is closed.
  const recording = ref(new Set<string>())
  const confirmed = ref(new Map<string, number>())
  const lastGlobalDrinkAt = ref(0)
  function lastDrink(room: Room, reported = 0) {
    return Math.max(confirmed.value.get(waterKey(room)) ?? 0, reported)
  }
  let generation = 0
  function isRecording(room: Room) { return recording.value.has(waterKey(room)) }
  async function drink(room: Room, reported = 0) {
    const member = session.userId
    const key = waterKey(room)
    const start = generation
    if (!room.direct || !member || session.recoveryRequired || isRecording(room)) return
    if (lastDrink(room, reported) + waterCooldownMs > Date.now()) return
    recording.value.add(key)
    try {
      const at = await recordWater(room.id, member)
      if (generation !== start) return
      if (!Number.isSafeInteger(at) || at <= 0) throw new Error('喝水时间未确认')
      if (inbox.ready && !inbox.visibleRooms.some(item => item.direct && waterKey(item) === key)) return
      confirmed.value.set(key, at)
      lastGlobalDrinkAt.value = Math.max(lastGlobalDrinkAt.value, at)
      outbox.enqueue(room, { nonce: crypto.randomUUID(), body: drinkBody, richBody: drinkHtml }, undefined, 'send')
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
  function waterReminderStatus(room: Room) {
    const nonce = waterReminders.value.get(waterKey(room))
    if (!nonce) return ''
    const entry = outbox.entries.find(item => item.draft.nonce === nonce)
    if (entry?.status === 'failed') return '发送失败'
    return entry && !entry.seq ? '发送中…' : '已提醒'
  }
  function remindWater(room: Room, reportedPeerLastWaterAt?: number) {
    const key = waterKey(room)
    if (!room.direct || !session.userId || session.recoveryRequired || waterReminders.value.has(key)) return
    if (inbox.ready && !inbox.visibleRooms.some(item => item.direct && item.id === room.id && item.joinedSeq === room.joinedSeq)) return
    const peerLastWaterAt = reportedPeerLastWaterAt !== undefined
      ? reportedPeerLastWaterAt
      : (inbox.state.people ?? []).find(
          person => person.roomId === room.id && person.memberId !== session.userId,
        )?.lastWaterAt
    const { body, richBody } = buildWaterReminderMessage(peerLastWaterAt)
    const nonce = crypto.randomUUID()
    waterReminders.value.set(key, nonce)
    outbox.enqueue(room, { nonce, body, richBody }, undefined, 'send')
    clearReminderTimer(key)
    let timer: ReturnType<typeof setTimeout> | null = null
    timer = setTimeout(() => {
      if (reminderTimers.get(key) === timer) reminderTimers.delete(key)
      timer = null
      if (waterReminders.value.get(key) === nonce) waterReminders.value.delete(key)
    }, 10_000)
    reminderTimers.set(key, timer)
  }

  watch(
    [() => session.account?.accountId, () => session.userId, () => session.recoveryRequired],
    () => {
      generation++
      clearAllReminderTimers()
      waterReminders.value.clear()
      recording.value.clear()
      confirmed.value.clear()
      lastGlobalDrinkAt.value = 0
    },
    { flush: 'sync' },
  )
  if (getCurrentScope()) {
    onScopeDispose(clearAllReminderTimers)
  }
  return { waterReminderStatus, remindWater, isRecording, lastDrink, lastGlobalDrinkAt, drink }
})
