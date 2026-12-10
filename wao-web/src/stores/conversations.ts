import { defineStore } from 'pinia'
import { computed, ref, shallowReactive, watch } from 'vue'
import { useSessionStore } from './session'
import { acknowledgeUrgent, inbox, type Inbox, type Page, type Room } from '@/api/conversations'
import { chatImageType } from '@/utils/chatImage'

export function initialRoom(rooms: Room[], saved: string | null) {
  return rooms.find((r) => r.id === saved) ?? rooms.find((r) => r.direct) ?? rooms[0]
}
export function communicationQuickTarget(action: string, rooms: Room[]) {
  if (action !== 'tray-click' && action !== 'communication' && !action.startsWith('communication/')) return
  const room = action.split('/')[1] || rooms.find(r => (r.unread > 0 || r.manualUnread) && !r.muted)?.id
  if (action === 'tray-click' && !room) return
  return { path: '/communication', query: room ? { room } : {} }
}
export const useConversations = defineStore('conversations', () => {
  const session = useSessionStore()
  const state = ref<Inbox>({ rooms: [], people: [], calls: [] })
  const ready = ref(false),
    error = ref('')
  // Only the latest server page per room is shared across mounted views.
  const recent = shallowReactive(new Map<string, { joinedSeq: number; page: Page; fetchedAt: number }>())
  function recentPage(room: Room) {
    const entry = recent.get(room.id)
    return entry?.joinedSeq === room.joinedSeq ? entry : undefined
  }
  function rememberPage(room: Room, page: Page) {
    if (!state.value.rooms.some(r => r.id === room.id && r.joinedSeq === room.joinedSeq)) return
    recent.delete(room.id)
    recent.set(room.id, { joinedSeq: room.joinedSeq, page, fetchedAt: Date.now() })
    if (recent.size > 12) recent.delete(recent.keys().next().value!)
  }
  function forgetPage(id: string) { recent.delete(id) }
  function roomPreview(room: Room) {
    const messages = recentPage(room)?.page.messages
    const last = messages?.[messages.length - 1]
    if (last?.seq === room.lastSeq && !last.recalled && last.fileName && last.fileName === room.preview &&
        chatImageType(last.fileName, last.mediaType)) return last.body || '[图片]'
    return room.preview
  }
  let request = 0
  const unread = computed(() => state.value.rooms.reduce((n, r) => n + (r.muted ? 0 : r.unread || Number(!!r.manualUnread)), 0))
  function clearRooms() {
    recent.clear()
    state.value = { rooms: [], people: [], calls: [] }
    ready.value = false
  }
  watch(
    [() => session.account?.accountId, () => session.userId, () => session.recoveryRequired],
    () => {
      ++request
      clearRooms()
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
      for (const [id, entry] of recent) {
        if (!value.rooms.some(r => r.id === id && r.joinedSeq === entry.joinedSeq)) recent.delete(id)
      }
      state.value = value
      ready.value = true
      error.value = ''
    } catch (e) {
      if (request !== key) return
      const failure = e as { status?: number; response?: { status?: number } }
      const status = failure?.status ?? failure?.response?.status
      if (status === 401 || status === 403) clearRooms()
      error.value = e instanceof Error ? e.message : '连接失败'
    }
  }
  const receiptKey = () => JSON.stringify(['wao.im.read', session.account?.accountId, session.userId])
  function receiptConfirmed() {
    try {
      localStorage.setItem(receiptKey(), crypto.randomUUID())
    } catch { /* Background polling also picks up confirmed reads. */ }
    void refresh()
  }
  async function confirmUrgent(room: string, seq: number) {
    const scope = receiptKey()
    await acknowledgeUrgent(room, seq)
    if (scope !== receiptKey()) return
    state.value = { ...state.value, urgent: state.value.urgent?.filter(item => item.roomId !== room || item.seq !== seq) }
    receiptConfirmed()
  }
  return { state, ready, error, refresh, confirmUrgent, unread, recentPage, rememberPage, forgetPage, roomPreview, receiptKey, receiptConfirmed }
})
