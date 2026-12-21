import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { flushPromises } from '@vue/test-utils'
import { useConversations } from '@/stores/conversations'
import { useSessionStore } from '@/stores/session'
import * as api from '@/api/conversations'
import * as cache from '@/utils/conversationCache'

describe('conversations store legacy topic cache cleanup', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    localStorage.clear()
    api.clearConversationEtags()
  })

  afterEach(() => {
    vi.restoreAllMocks()
    localStorage.clear()
    api.clearConversationEtags()
  })

  it('冷启动命中含旧话题房间与 kind=topic 转存的 IndexedDB 缓存时立即剔除并强制刷新', async () => {
    const legacyInbox: api.Inbox = {
      rooms: [
        {
          id: 'r-direct',
          direct: true,
          roomKind: 'direct',
          title: '',
          ownerId: 'u1',
          lastSeq: 2,
          updatedAt: '2026-12-21T10:00:00',
          joinedSeq: 0,
          readSeq: 2,
          pinned: false,
          muted: false,
          preview: '你好',
          unread: 0,
        },
        {
          id: 'r-topic',
          direct: false,
          roomKind: 'topic',
          topic: { roomId: 'r-topic', status: 'open' },
          title: '旧话题',
          ownerId: 'u1',
          lastSeq: 3,
          updatedAt: '2026-12-21T10:05:00',
          joinedSeq: 0,
          readSeq: 0,
          pinned: false,
          muted: false,
          preview: '旧回复',
          unread: 2,
        },
      ],
      people: [
        { roomId: 'r-direct', memberId: 'u1', name: '娃哥', joinedSeq: 0, readSeq: 2 },
        { roomId: 'r-direct', memberId: 'u2', name: '娃弟', joinedSeq: 0, readSeq: 2 },
        { roomId: 'r-topic', memberId: 'u1', name: '娃哥', joinedSeq: 0, readSeq: 0 },
      ],
      calls: [],
    }
    const legacyPage: api.Page = {
      messages: [
        {
          seq: 1,
          senderId: 'u1',
          author: '娃哥',
          body: '原始需求',
          replySeq: null,
          quote: null,
          fileName: null,
          mediaType: null,
          createdAt: '2026-12-21T09:50:00',
          revision: 0,
          recalled: false,
        },
      ],
      reactions: [],
      conversions: [
        {
          id: 'conv-topic',
          seq: 1,
          kind: 'topic',
          status: 'active',
          creatorId: 'u1',
          creatorName: '娃哥',
          mine: true,
          accessible: true,
          targetId: 'r-topic',
          targetTitle: '旧话题',
        },
        {
          id: 'conv-orca',
          seq: 1,
          kind: 'orca',
          status: 'succeeded',
          creatorId: 'u1',
          creatorName: '娃哥',
          mine: true,
          accessible: false,
          meta: { label: 'WAO负责人' },
        },
      ],
    }

    vi.spyOn(cache, 'loadConversationCache').mockResolvedValue({
      inbox: legacyInbox,
      pages: [
        { roomId: 'r-direct', joinedSeq: 0, lastSeq: 2, page: legacyPage, fetchedAt: Date.now() },
        { roomId: 'r-topic', joinedSeq: 0, lastSeq: 3, page: legacyPage, fetchedAt: Date.now() },
      ],
      avatars: [],
    })
    const saveInboxSpy = vi.spyOn(cache, 'saveInboxCache').mockResolvedValue()
    const pruneSpy = vi.spyOn(cache, 'pruneRoomPages').mockResolvedValue()
    const inboxSpy = vi.spyOn(api, 'inbox').mockResolvedValue({
      rooms: [legacyInbox.rooms[0]!],
      people: legacyInbox.people.slice(0, 2),
      calls: [],
    })

    const session = useSessionStore()
    session.account = {
      accountId: 'acc-1',
      member: { id: 'u1', name: '娃哥', initial: '哥', color: '#4358d6', role: 'member' },
      identities: [],
      createdAt: '2026-12-01T00:00:00',
    }

    const store = useConversations()
    await flushPromises()

    expect(store.state.rooms.map((r) => r.id)).toEqual(['r-direct'])
    expect(store.state.people.every((p) => p.roomId === 'r-direct')).toBe(true)
    expect(store.unread).toBe(0)

    const cachedDirectPage = store.recentPage(legacyInbox.rooms[0]!)
    expect(cachedDirectPage?.page.conversions?.map((c) => c.kind)).toEqual(['orca'])
    expect(store.recentPage(legacyInbox.rooms[1]!)).toBeUndefined()

    expect(saveInboxSpy).toHaveBeenCalled()
    expect(pruneSpy).toHaveBeenCalled()
    expect(inboxSpy).toHaveBeenCalled()
  })
})
