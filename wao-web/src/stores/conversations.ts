import { defineStore } from 'pinia'
import { computed, ref, watch } from 'vue'
import { useSessionStore } from './session'
import { inbox, type Inbox, type Room } from '@/api/conversations'

export function initialRoom(rooms: Room[], saved: string | null) {
  return rooms.find((r) => r.id === saved) ?? rooms.find((r) => r.direct) ?? rooms[0]
}
export const useConversations = defineStore('conversations', () => {
  const session = useSessionStore()
  const state = ref<Inbox>({ rooms: [], people: [], calls: [] })
  const ready = ref(false),
    error = ref('')
  let request = 0
  const unread = computed(() => state.value.rooms.reduce((n, r) => n + (r.muted ? 0 : r.unread), 0))
  watch(
    [() => session.account?.accountId, () => session.userId],
    () => {
      ++request
      state.value = { rooms: [], people: [], calls: [] }
      ready.value = false
      error.value = ''
    },
    { flush: 'sync' },
  )
  async function refresh() {
    const key = ++request
    if (!session.userId || session.recoveryRequired) return
    try {
      const value = await inbox()
      if (request !== key) return
      state.value = value
      ready.value = true
      error.value = ''
    } catch (e) {
      if (request === key) error.value = e instanceof Error ? e.message : '连接失败'
    }
  }
  const receiptKey = () => JSON.stringify(['wao.im.read', session.account?.accountId, session.userId])
  function receiptConfirmed() {
    try {
      localStorage.setItem(receiptKey(), crypto.randomUUID())
    } catch { /* Background polling also picks up confirmed reads. */ }
    void refresh()
  }
  return { state, ready, error, refresh, unread, receiptKey, receiptConfirmed }
})
