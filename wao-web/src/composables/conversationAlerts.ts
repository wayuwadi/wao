import { watch } from 'vue'
import { useRouter } from 'vue-router'
import type { Room } from '@/api/conversations'
import { useConversations } from '@/stores/conversations'
import { useSessionStore } from '@/stores/session'
import { desktopHost } from '@/utils/desktopHost'
import { toast } from './toast'

export function newUnreadRooms(rooms: Room[], previous: Room[]) {
  const known = new Map(previous.map(room => [room.id, room]))
  return rooms.filter(room => !room.muted && room.unread > 0 &&
    (room.latestUnreadSeq ?? (room.unread > (known.get(room.id)?.unread ?? 0) ? room.lastSeq : 0)) >
    (known.get(room.id)?.lastSeq ?? room.joinedSeq))
}

export function useConversationAlerts() {
  const store = useConversations(), session = useSessionStore(), router = useRouter()
  const host = desktopHost()
  watch(() => store.unread, count => host?.setCommunicationUnread?.(count), { immediate: true })
  let baseline: Room[] | undefined
  watch(() => store.state, state => {
    if (!store.ready) { baseline = undefined; return }
    const before = baseline
    baseline = state.rooms
    if (!before) return
    const scope = session.account?.accountId + ':' + session.userId
    for (const room of newUnreadRooms(state.rooms, before)) {
      const title = room.direct
        ? state.people.find(p => p.roomId === room.id && p.memberId !== session.userId)?.name || '私聊'
        : room.title
      const open = async () => { await router.push({ path: '/communication', query: { room: room.id } }) }
      const deliver = async () => {
        if (scope !== session.account?.accountId + ':' + session.userId) return
        const key = 'wao.im.alert.' + scope + ':' + room.id
        const seq = room.latestUnreadSeq ?? room.lastSeq
        const readingLock = 'wao.im.reading.' + scope + ':' + room.id
        const reading = navigator.locks && (await navigator.locks.query()).held?.some(lock => lock.name === readingLock)
        try {
          if (Number(localStorage.getItem(key)) >= seq) return
          localStorage.setItem(key, String(seq))
          if (!document.hidden && document.hasFocus() && location.pathname === '/communication') {
            if (document.querySelector('[data-reading-room]')?.getAttribute('data-reading-room') === room.id) return
          }
        } catch { /* Notifications also work without persistent storage. */ }
        if (reading) return
        if (document.hidden || !document.hasFocus()) {
          if (host?.notifyCommunication) {
            try { await host.notifyCommunication(room.id, title); return } catch { /* Show in-app fallback. */ }
          } else if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
            try {
              const banner = new Notification(title, { body: '收到新消息', tag: key })
              banner.onclick = () => { window.focus(); void open(); banner.close() }
              return
            } catch { /* Some browsers only support service-worker notifications. */ }
          }
        }
        toast(title + ' · 收到新消息', 'ri-chat-3-line', { duration: 6500, action: { label: '查看', run: open } })
      }
      if (navigator.locks) void navigator.locks.request('wao.im.alert.' + scope, deliver).catch(() => {})
      else void deliver()
    }
  })
}
