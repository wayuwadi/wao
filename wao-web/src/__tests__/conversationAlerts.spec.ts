import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { defineComponent, nextTick } from 'vue'
import { mount } from '@vue/test-utils'
import type { Room } from '@/api/conversations'
import { newUnreadRooms, useConversationAlerts } from '@/composables/conversationAlerts'
import { useConversations } from '@/stores/conversations'
import { useSessionStore } from '@/stores/session'
import type { AuthSession } from '@/api/auth'
import * as toastModule from '@/composables/toast'

vi.mock('vue-router', () => ({
  useRouter: () => ({ push: vi.fn() }),
}))

const room: Room = { id: 'r', title: '', direct: true, ownerId: 'm', updatedAt: '', joinedSeq: 1,
  lastSeq: 4, readSeq: 1, unread: 2, latestUnreadSeq: 4, pinned: false, muted: false, preview: null }
describe('消息提醒', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    localStorage.clear()
  })
  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })
  it('按新收到的消息序号提醒，未读数量相同也可识别', () => {
    const incoming = { ...room, latestUnreadSeq: 5, lastSeq: 6 }
    expect(newUnreadRooms([incoming], [room])).toEqual([incoming])
    expect(newUnreadRooms([incoming], [incoming])).toEqual([])
  })
  it('跳过自己发言、免打扰、撤回和已读的消息', () => {
    for (const next of [{ lastSeq: 5 }, { muted: true, latestUnreadSeq: 6 }, { latestUnreadSeq: 3 }, { unread: 0 }])
      expect(newUnreadRooms([{ ...room, ...next }], [room])).toEqual([])
  })
  it('新会话从加入后开始提醒', () => {
    expect(newUnreadRooms([room], [])).toEqual([room])
    expect(newUnreadRooms([{ ...room, joinedSeq: 4 }], [])).toEqual([])
  })
  it('收到新消息时不弹出应用内通知条，仍同步未读角标', async () => {
    const toastSpy = vi.spyOn(toastModule, 'toast')
    const setCommunicationUnread = vi.fn()
    vi.stubGlobal('waoDesktop', { setCommunicationUnread })
    useSessionStore().account = { accountId: 'a', member: { id: 'me' } } as AuthSession
    const store = useConversations()
    store.ready = true
    store.state = {
      rooms: [room],
      people: [{ roomId: 'r', memberId: 'other', name: '对方', joinedSeq: 0, readSeq: 0 }],
      calls: [],
    }
    const Host = defineComponent({
      setup() {
        useConversationAlerts()
        return () => null
      },
    })
    const wrapper = mount(Host)
    try {
      store.state = {
        ...store.state,
        rooms: [{ ...room, lastSeq: 5, latestUnreadSeq: 5, unread: 3 }],
      }
      await nextTick()
      await Promise.resolve()
      expect(setCommunicationUnread).toHaveBeenLastCalledWith(3)
      expect(toastSpy).not.toHaveBeenCalled()
    } finally {
      wrapper.unmount()
    }
  })
})
