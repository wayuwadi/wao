import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { defineComponent, nextTick, ref } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import type { Room } from '@/api/conversations'
import * as api from '@/api/conversations'
import ConversationUrgentAlert from '@/components/chat/ConversationUrgentAlert.vue'
import { newUnreadRooms, useConversationAlerts } from '@/composables/conversationAlerts'
import { useConversations } from '@/stores/conversations'
import { useSessionStore } from '@/stores/session'
import type { AuthSession } from '@/api/auth'
import * as toastModule from '@/composables/toast'

vi.mock('vue-router', () => ({
  useRouter: () => ({ push: vi.fn(), currentRoute: ref({ name: 'communication' }) }),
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
  it('静音且已读的加急消息仍等待明确确认，失败后可重试', async () => {
    vi.spyOn(document, 'hasFocus').mockReturnValue(true)
    vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
    useSessionStore().account = { accountId: 'a', member: { id: 'me' } } as AuthSession
    const store = useConversations()
    const acknowledge = vi.spyOn(api, 'acknowledgeUrgent').mockRejectedValueOnce(Error('断线')).mockResolvedValue()
    vi.spyOn(store, 'refresh').mockResolvedValue()
    store.ready = true
    store.state = {
      rooms: [{ ...room, muted: true, unread: 0, readSeq: 4 }],
      people: [],
      calls: [],
      urgent: [{ roomId: room.id, seq: 4, sender: '同事', roomTitle: '测试', preview: '需要确认' }],
    }
    const wrapper = mount(ConversationUrgentAlert)
    try {
      await flushPromises()
      const dialog = document.querySelector('[aria-label="加急通知"]')!
      expect(dialog.querySelector('.urgent-body')).not.toBeNull()
      expect(dialog.querySelector('.urgent-actions')).not.toBeNull()
      const fx = document.body.querySelector('.urgent-screen-fx')
      expect(fx).not.toBeNull()
      expect(fx?.getAttribute('aria-hidden')).toBe('true')
      expect(dialog.textContent).toContain('需要确认')
      const confirm = Array.from(dialog.querySelectorAll('button')).find(button => button.textContent?.trim() === '确认收到')!
      confirm.click()
      await flushPromises()
      expect(dialog.querySelector('[role="alert"]')?.textContent).toContain('请重试')
      expect(document.body.contains(dialog)).toBe(true)
      expect(document.body.querySelector('.urgent-screen-fx')).not.toBeNull()
      confirm.click()
      await flushPromises()
      expect(acknowledge.mock.calls).toEqual([['r', 4], ['r', 4]])
      expect(document.body.contains(dialog)).toBe(false)
      expect(document.body.querySelector('.urgent-screen-fx')).toBeNull()
    } finally {
      wrapper.unmount()
    }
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
      expect(setCommunicationUnread).toHaveBeenLastCalledWith(3, 'r', 5)
      store.state = {
        ...store.state,
        rooms: [{ ...room, id: 'newest', unread: 3, latestUnreadSeq: 7 }],
      }
      await nextTick()
      expect(setCommunicationUnread).toHaveBeenLastCalledWith(3, 'newest', 7)
      expect(toastSpy).not.toHaveBeenCalled()
    } finally {
      wrapper.unmount()
    }
  })
})
