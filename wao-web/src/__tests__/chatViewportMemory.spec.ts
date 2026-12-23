import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { computed, nextTick, ref } from 'vue'
import { createMemoryHistory, createRouter } from 'vue-router'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import CommunicationView from '@/views/CommunicationView.vue'
import { useConversations } from '@/stores/conversations'
import { useSessionStore } from '@/stores/session'
import { pageVisibleKey } from '@/composables/pageVisibility'
import type { AuthSession } from '@/api/auth'
import * as api from '@/api/conversations'

function makeRoom(id: string, title: string, lastSeq = 30): api.Room {
  return {
    id,
    title,
    direct: false,
    ownerId: 'other',
    joinedSeq: 0,
    readSeq: lastSeq,
    lastSeq,
    updatedAt: '2026-12-23T09:00:00',
    unread: 0,
    muted: false,
    pinned: false,
    preview: `消息${lastSeq}`,
  }
}

function makePage(lo: number, hi: number): api.Page {
  return {
    messages: Array.from({ length: hi - lo + 1 }, (_, i) => ({
      seq: lo + i,
      author: '对方',
      senderId: 'other',
      createdAt: lo + i <= 10 ? '2026-12-20T10:00:00' : '2026-12-22T19:53:00',
      revision: 0,
      recalled: false,
      body: `消息${lo + i}`,
      replySeq: null,
      quote: null,
      fileName: null,
      mediaType: null,
    })),
    reactions: [],
  }
}

describe('CommunicationView 聊天离开位置记忆与旧深链不回弹', () => {
  let wrapper: VueWrapper | undefined

  beforeEach(() => {
    setActivePinia(createPinia())
    localStorage.clear()
    sessionStorage.clear()
    api.clearConversationEtags()
    useSessionStore().account = {
      accountId: 'acc-1',
      member: { id: 'me', name: '娃弟' },
    } as AuthSession
    vi.spyOn(Element.prototype, 'getClientRects').mockReturnValue([
      { width: 400, height: 600 },
    ] as unknown as DOMRectList)
    Element.prototype.scrollIntoView = vi.fn()
    vi.spyOn(document, 'hasFocus').mockReturnValue(true)
    vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
    vi.stubGlobal(
      'matchMedia',
      vi.fn().mockReturnValue({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }),
    )
  })

  afterEach(() => {
    wrapper?.unmount()
    wrapper = undefined
    document.body.replaceChildren()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('从旧日期深链进入后上翻，切到其他房间再切回不会重放旧 message 参数跳回 12-20，而是恢复离开位置', async () => {
    const roomA = makeRoom('room-a', '娃哥', 30)
    const roomB = makeRoom('room-b', '消息通知群', 15)
    const store = useConversations()
    store.state = { rooms: [roomA, roomB], people: [], calls: [] }
    store.ready = true
    vi.spyOn(store, 'refresh').mockResolvedValue()
    vi.spyOn(api, 'messages').mockImplementation(async (id) =>
      id === 'room-a' ? makePage(1, 30) : makePage(1, 15),
    )

    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/communication', name: 'communication', component: { template: '<div />' } },
        { path: '/todo', name: 'todo', component: { template: '<div />' } },
      ],
    })
    // 路由携带历史深链 ?room=room-a&message=2（12 月 20 日消息）
    await router.push({ name: 'communication', query: { room: 'room-a', message: '2' } })
    await router.isReady()

    const visible = ref(true)
    wrapper = mount(CommunicationView, {
      attachTo: document.body,
      global: {
        plugins: [router],
        provide: {
          [pageVisibleKey as symbol]: computed(() => visible.value),
        },
      },
    })
    await flushPromises()

    // 首次进入正确定位一次 seq=2
    expect(Element.prototype.scrollIntoView).toHaveBeenCalledTimes(1)
    vi.mocked(Element.prototype.scrollIntoView).mockClear()

    // 绑定可控滚动容器几何，用户滚到 seq=20（12-22 位置，scrollTop = 19 * 60 + 10 = 1150）
    const rowHeight = 60
    const scrollState = new Map<HTMLElement, number>()
    const bindLog = (log: HTMLElement) => {
      scrollState.set(log, 0)
      Object.defineProperties(log, {
        scrollHeight: {
          get: () => log.querySelectorAll('article[data-seq]').length * rowHeight,
          configurable: true,
        },
        clientHeight: { value: 300, configurable: true },
        scrollTop: {
          get: () => scrollState.get(log) ?? 0,
          set: (v: number) => {
            const max = Math.max(0, log.querySelectorAll('article[data-seq]').length * rowHeight - 300)
            scrollState.set(log, Math.max(0, Math.min(v, max)))
          },
          configurable: true,
        },
      })
    }
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this.getAttribute('role') === 'log') return new DOMRect(0, 100, 400, 300)
      const seq = Number(this.dataset.seq)
      if (seq > 0) {
        const log = this.closest<HTMLElement>('[role="log"]')
        const top = log ? (scrollState.get(log) ?? 0) : 0
        return new DOMRect(0, 100 + (seq - 1) * rowHeight - top, 360, rowHeight)
      }
      return new DOMRect()
    })

    const logA1 = wrapper.get<HTMLElement>('[role="log"]').element
    bindLog(logA1)
    logA1.scrollTop = 19 * rowHeight + 10
    await wrapper.get('[role="log"]').trigger('scroll')
    expect(store.getRoomViewport(roomA)).toMatchObject({ mode: 'anchor', seq: 20, offsetTop: -10 })

    // 切换到房间 B，再切回房间 A（此时 URL query 仍残留 room=room-a&message=2）
    const roomButtons = wrapper.findAll('button.im-contact')
    await roomButtons[1]!.trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-active-room="room-b"]').exists()).toBe(true)

    ;(roomButtons[0]!.element as HTMLButtonElement).click()
    await nextTick()
    const logA2 = wrapper.get<HTMLElement>('[role="log"]').element
    bindLog(logA2)
    await flushPromises()

    // 不得重放旧深链 jump(2)，也不得归零或跳底，必须精准回到 seq=20 (-10px) -> 1150
    expect(Element.prototype.scrollIntoView).not.toHaveBeenCalled()
    expect(scrollState.get(logA2)).toBe(19 * rowHeight + 10)
    expect(wrapper.text()).toContain('回到最新')

    // 模拟切换主菜单隐藏再显示且 WebKit 将 scrollTop 重置为 0
    visible.value = false
    await flushPromises()
    scrollState.set(logA2, 0)
    visible.value = true
    await flushPromises()
    expect(scrollState.get(logA2)).toBe(19 * rowHeight + 10)
    expect(wrapper.text()).toContain('回到最新')
  })
})
