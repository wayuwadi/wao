import { defineStore } from 'pinia'
import { ref, watch } from 'vue'
import type { Room } from '@/api/conversations'
import { useSessionStore } from './session'
import { useConversations } from './conversations'
import { useConversationOutbox } from './conversationOutbox'

export const useWaterReminder = defineStore('water-reminder', () => {
  const session = useSessionStore()
  const inbox = useConversations()
  const outbox = useConversationOutbox()
  // 私聊和导航浮窗共享防连点状态，关闭浮窗后仍保留本次发送的回执。
  const waterReminders = ref(new Map<string, string>())
  const waterKey = (room: Room) => JSON.stringify([room.id, room.joinedSeq])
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
    () => waterReminders.value.clear(),
    { flush: 'sync' },
  )
  return { waterReminderStatus, remindWater }
})
