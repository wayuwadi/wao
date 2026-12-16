import { defineStore } from 'pinia'
import { ref, watch } from 'vue'
import { recordWater, type Room } from '@/api/conversations'
import { useSessionStore } from './session'
import { useConversations } from './conversations'
import { useConversationOutbox } from './conversationOutbox'

export const waterCooldownMs = 5 * 60_000
export const drinkBody = '[喝水]我喝水了！'
export const drinkHtml = '<p><span data-chat-emoji="WAO_WATER" aria-label="喝水">[喝水]</span>我喝水了！</p>'

export const useWaterReminder = defineStore('water-reminder', () => {
  const session = useSessionStore()
  const inbox = useConversations()
  const outbox = useConversationOutbox()
  // 私聊和导航浮窗共享防连点状态，关闭浮窗后仍保留本次发送的回执。
  const waterReminders = ref(new Map<string, string>())
  const waterKey = (room: Room) => JSON.stringify([room.id, room.joinedSeq])
  // Keep the request tied to its original private room even if the view is closed.
  const recording = ref(new Set<string>())
  const confirmed = ref(new Map<string, number>())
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
  function remindWater(room: Room) {
    const key = waterKey(room)
    if (!room.direct || !session.userId || session.recoveryRequired || waterReminders.value.has(key)) return
    if (inbox.ready && !inbox.visibleRooms.some(item => item.direct && item.id === room.id && item.joinedSeq === room.joinedSeq)) return
    const nonce = crypto.randomUUID()
    waterReminders.value.set(key, nonce)
    outbox.enqueue(room, {
      nonce,
      body: '[喝水]记得喝水呀～',
      richBody: '<p><span data-chat-emoji="WAO_WATER" aria-label="喝水">[喝水]</span>记得喝水呀～</p>',
    }, undefined, 'send')
    setTimeout(() => {
      if (waterReminders.value.get(key) === nonce) waterReminders.value.delete(key)
    }, 10_000)
  }

  watch(
    [() => session.account?.accountId, () => session.userId, () => session.recoveryRequired],
    () => { generation++; waterReminders.value.clear(); recording.value.clear(); confirmed.value.clear() },
    { flush: 'sync' },
  )
  return { waterReminderStatus, remindWater, isRecording, lastDrink, drink }
})
