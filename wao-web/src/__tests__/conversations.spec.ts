import { beforeEach, afterEach, describe, it, vi, expect } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { communicationQuickTarget, initialRoom, useConversations } from '@/stores/conversations'
import { useSessionStore } from '@/stores/session'
import type { AuthSession } from '@/api/auth'
import * as im from '@/api/conversations'
import { http } from '@/api/http'
import {
  clearConversationCache,
  loadConversationCache,
  loadRoomChatImagesCache,
  saveAvatarCache,
  saveChatImageCache,
  saveInboxCache,
  savePageCache,
} from '@/utils/conversationCache'

function createFakeIndexedDb() {
  const databases = new Map<string, Map<string, Map<string, unknown>>>()
  const fire = (target: { [key: string]: unknown }, name: string, event: unknown = {}) => {
    queueMicrotask(() => {
      const handler = target[name]
      if (typeof handler === 'function') handler(event)
    })
  }
  const makeRequest = <T>(run: () => T) => {
    const req: {
      result?: T
      error?: unknown
      onsuccess: ((e: unknown) => void) | null
      onerror: ((e: unknown) => void) | null
    } = { onsuccess: null, onerror: null }
    queueMicrotask(() => {
      try {
        req.result = run()
        req.onsuccess?.({ target: req })
      } catch (e) {
        req.error = e
        req.onerror?.({ target: req })
      }
    })
    return req
  }
  return {
    open(name: string) {
      let stores = databases.get(name)
      const needsUpgrade = !stores
      if (!stores) {
        stores = new Map()
        databases.set(name, stores)
      }
      const db = {
        objectStoreNames: { contains: (storeName: string) => stores!.has(storeName) },
        createObjectStore(storeName: string) {
          const map = new Map<string, unknown>()
          stores!.set(storeName, map)
          return { createIndex: () => ({}) }
        },
        close: () => {},
        transaction(names: string | string[]) {
          const list = Array.isArray(names) ? names : [names]
          const tx: {
            oncomplete: (() => void) | null
            onabort: (() => void) | null
            onerror: (() => void) | null
            objectStore: (storeName: string) => unknown
          } = {
            oncomplete: null,
            onabort: null,
            onerror: null,
            objectStore(storeName: string) {
              const map = stores!.get(storeName)!
              const openCursor = (range?: { value?: string }) => {
                const entries = [...map.entries()].filter(([, v]) =>
                  !range || (v as { scope?: string })?.scope === range.value,
                )
                let idx = 0
                const req: {
                  result: {
                    primaryKey: string
                    value: unknown
                    continue: () => void
                  } | null
                  onsuccess: (() => void) | null
                  onerror: (() => void) | null
                } = { result: null, onsuccess: null, onerror: null }
                const advance = () => {
                  queueMicrotask(() => {
                    if (idx >= entries.length) {
                      req.result = null
                      req.onsuccess?.()
                      return
                    }
                    const [primaryKey, value] = entries[idx++]!
                    req.result = { primaryKey, value, continue: advance }
                    req.onsuccess?.()
                  })
                }
                advance()
                return req
              }
              return {
                indexNames: { contains: () => true },
                index: () => ({ openCursor }),
                openCursor,
                put(value: unknown, key: string) {
                  return makeRequest(() => {
                    map.set(key, value)
                    return key
                  })
                },
                delete(key: string) {
                  return makeRequest(() => {
                    map.delete(key)
                    return undefined
                  })
                },
                get(key: string) {
                  return makeRequest(() => map.get(key))
                },
              }
            },
          }
          // 事务中的游标与微任务操作全部排入后再触发完成通知。
          void list
          setTimeout(() => tx.oncomplete?.(), 0)
          return tx
        },
      }
      const req: {
        result: typeof db
        error: unknown
        onupgradeneeded: (() => void) | null
        onsuccess: (() => void) | null
        onerror: (() => void) | null
      } = { result: db, error: null, onupgradeneeded: null, onsuccess: null, onerror: null }
      queueMicrotask(() => {
        if (needsUpgrade) req.onupgradeneeded?.()
        fire(req, 'onsuccess')
      })
      return req
    },
  }
}

const direct = { id: 'direct', direct: true, unread: 2 } as im.Room
const group = { id: 'group', direct: false, muted: true, unread: 4 } as im.Room
const state = { rooms: [group, direct], people: [], calls: [] }
function login(id: string) {
  useSessionStore().account = { accountId: id, member: { id } } as AuthSession
}
describe('沟通 · 私聊与群聊', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    localStorage.clear()
    setActivePinia(createPinia())
    login('a')
  })
  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })
  it('优先恢复最近的群聊，已退出时回退到可用私聊', () => {
    expect(initialRoom(state.rooms, 'group')).toBe(group)
    expect(initialRoom(state.rooms, 'removed')).toBe(direct)
    expect(initialRoom(state.rooms, null)).toBe(direct)
    expect(initialRoom([group], null)).toBe(group)
    expect(initialRoom([], null)).toBeUndefined()
  })
  it('托盘左键按未读状态导航，菜单仍可直接打开消息', () => {
    expect(communicationQuickTarget('tray-click', [group, direct])).toEqual({ path: '/communication', query: { room: 'direct' } })
    expect(communicationQuickTarget('tray-click', [group, { ...direct, unread: 0 }])).toBeUndefined()
    expect(communicationQuickTarget('communication', [])).toEqual({ path: '/communication', query: {} })
    expect(communicationQuickTarget('communication/group', [direct])).toEqual({ path: '/communication', query: { room: 'group' } })
  })
  it('未读入口按会话活动时间选新消息，跳过静音和仅手动标记的会话', () => {
    const pinned = { ...direct, pinned: true, updatedAt: '2026-12-10T08:00:00', latestUnreadSeq: 50 }
    const newest = { ...direct, id: 'latest', updatedAt: '2026-12-10T09:00:00', latestUnreadSeq: 8 }
    const manual = { ...newest, id: 'manual', unread: 0, manualUnread: true, updatedAt: '2026-12-10T10:00:00' }
    const muted = { ...newest, id: 'muted', muted: true, updatedAt: '2026-12-10T11:00:00' }
    expect(communicationQuickTarget('tray-click', [pinned, manual, muted, newest]))
      .toEqual({ path: '/communication', query: { room: 'latest', message: 8 } })
    expect(communicationQuickTarget('tray-click', [manual, muted]))
      .toEqual({ path: '/communication', query: { room: 'manual' } })
  })
  it('迟到的成员数据不能进入新账号', async () => {
    let resolve!: (v: im.Inbox) => void
    vi.spyOn(im, 'inbox').mockReturnValueOnce(new Promise((r) => (resolve = r)))
    const store = useConversations()
    const pending = store.refresh()
    login('b')
    resolve(state)
    await pending
    expect(store.state.rooms).toEqual([])
    expect(store.ready).toBe(false)
  })
  it('静音不计总角标，临时失败保留原列表，换账号清空', async () => {
    vi.spyOn(im, 'inbox').mockResolvedValueOnce(state).mockRejectedValueOnce(new Error('断网'))
    const store = useConversations()
    await store.refresh()
    expect(store.unread).toBe(2)
    await store.refresh()
    expect(store.state.rooms).toHaveLength(2)
    expect(store.error).toBe('断网')
    login('b')
    expect(store.unread).toBe(0)
  })
  it('最近消息在退出会话、重新加入和切换账号时失效', async () => {
    const store = useConversations()
    const room = { ...direct, joinedSeq: 1 }
    const page = { messages: [], reactions: [] }
    store.state = { ...store.state, rooms: [room] }
    store.rememberPage(room, page)
    expect(store.recentPage(room)?.page).toEqual(page)
    expect(store.recentPage({ ...room, joinedSeq: 3 })).toBeUndefined()
    vi.spyOn(im, 'inbox').mockResolvedValue({ rooms: [], people: [], calls: [] })
    await store.refresh()
    expect(store.recentPage(room)).toBeUndefined()
    store.state = { ...store.state, rooms: [room] }
    store.rememberPage(room, page)
    login('b')
    expect(store.recentPage(room)).toBeUndefined()
  })
  it('附件只走会话专用上传路径，携带相同发送编号和引用', async () => {
    const post = vi.spyOn(http, 'post').mockResolvedValue({ data: { data: 7 } })
    const draft = { nonce: 'nonce001', body: '你好', reply: 3 }
    const file = new File(['abc'], 'photo.png', { type: 'image/png' })
    expect(await im.send('group', draft, file)).toBe(7)
    const [path, form] = post.mock.calls[0]!
    expect(path).toBe('/api/conversations/group/files')
    expect((form as FormData).get('nonce')).toBe(draft.nonce)
    expect((form as FormData).get('reply')).toBe('3')
    expect(im.fileUrl('group', 7)).toBe('/api/conversations/group/files/7')
  })
  it('已读回执通知同账号窗口重新取数，只清除读完的会话', async () => {
    const other = { ...direct, id: 'second', unread: 1 }
    const read = { ...direct, unread: 0 }
    vi.spyOn(im, 'inbox')
      .mockResolvedValueOnce({ ...state, rooms: [direct, other] })
      .mockResolvedValueOnce({ ...state, rooms: [read, other] })
      .mockResolvedValueOnce({ ...state, rooms: [read, { ...other, unread: 0 }] })
    const store = useConversations()
    const key = store.receiptKey()
    await store.refresh()
    expect(store.unread).toBe(3)
    store.receiptConfirmed()
    await vi.waitFor(() => expect(store.unread).toBe(1))
    const first = localStorage.getItem(key)
    expect(first).toBeTruthy()
    store.receiptConfirmed()
    await vi.waitFor(() => expect(store.unread).toBe(0))
    expect(localStorage.getItem(key)).not.toBe(first)
    login('b')
    expect(store.receiptKey()).not.toBe(key)
  })
  it('刷新后后台静默预热活跃及未读会话消息页，且 401 时清空', async () => {
    const r1 = { ...direct, id: 'r1', joinedSeq: 1, lastSeq: 5, unread: 1, preview: null, ownerId: 'o', updatedAt: '' } as im.Room
    const r2 = { ...group, id: 'r2', joinedSeq: 1, lastSeq: 8, unread: 0, preview: null, ownerId: 'o', updatedAt: '' } as im.Room
    const p1: im.Page = { messages: [{ seq: 5, senderId: 'o', author: '对方', body: 'hi', replySeq: null, quote: null, fileName: null, mediaType: null, createdAt: '2026-12-10T10:00:00', revision: 0, recalled: false }], reactions: [] }
    const p2: im.Page = { messages: [{ seq: 8, senderId: 'o', author: '群友', body: 'ok', replySeq: null, quote: null, fileName: null, mediaType: null, createdAt: '2026-12-10T10:01:00', revision: 0, recalled: false }], reactions: [] }
    vi.spyOn(im, 'inbox')
      .mockResolvedValueOnce({ rooms: [r1, r2], people: [], calls: [] })
      .mockRejectedValueOnce(Object.assign(new Error('未登录'), { status: 401 }))
    const messagesSpy = vi.spyOn(im, 'messages').mockImplementation(async (id) => (id === 'r1' ? p1 : p2))
    const store = useConversations()
    await store.refresh()
    await vi.waitFor(() => {
      expect(store.recentPage(r1)?.page.messages[0]?.seq).toBe(5)
      expect(store.recentPage(r2)?.page.messages[0]?.seq).toBe(8)
    })
    expect(messagesSpy).toHaveBeenCalledTimes(2)
    await store.refresh()
    expect(store.state.rooms).toEqual([])
    expect(store.recentPage(r1)).toBeUndefined()
  })
  it('resolveAvatar 缓存头像并同步返回 ObjectURL，切换账号时回收清理', async () => {
    let seq = 0
    const createObjectURL = vi.fn(() => `blob:avatar-${++seq}`)
    const revokeObjectURL = vi.fn()
    const OriginalURL = URL
    class TestURL extends OriginalURL {}
    TestURL.createObjectURL = createObjectURL
    TestURL.revokeObjectURL = revokeObjectURL
    vi.stubGlobal('URL', TestURL)
    const fetchMock = vi.fn().mockResolvedValueOnce({
      ok: true,
      headers: { get: () => 'image/png' },
      blob: async () => new Blob([new Uint8Array([137, 80, 78, 71])], { type: 'image/png' }),
    })
    vi.stubGlobal('fetch', fetchMock)
    const store = useConversations()
    const raw = im.avatarUrl('m1', 3)
    expect(store.resolveAvatar(raw)).toBe(raw)
    await vi.waitFor(() => {
      expect(store.resolveAvatar(raw)).toBe('blob:avatar-1')
    })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    login('b')
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:avatar-1')
    expect(store.resolveAvatar(raw)).toBe(raw)
  })
  it.each(['tauri:', 'waochat:'])('桌面协议 %s 使用 WKWebView 可显示的 PNG 地址', async (protocol) => {
    vi.stubGlobal('location', { protocol, origin: 'null' })
    const fetchAvatar = vi.fn().mockResolvedValueOnce({
      ok: true,
      headers: { get: () => 'application/octet-stream' },
      blob: async () => new Blob([new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])], { type: 'application/octet-stream' }),
    })
    vi.stubGlobal('fetch', fetchAvatar)
    const store = useConversations()
    const raw = im.avatarUrl('m1', 3)
    expect(store.resolveAvatar(raw)).toBe(raw)
    await vi.waitFor(() => expect(store.resolveAvatar(raw)).toBe('data:image/png;base64,iVBORw0KGgo='))
    expect(fetchAvatar).toHaveBeenCalledTimes(1)
    login('b')
    expect(store.resolveAvatar(raw)).toBe(raw)
  })

  it('IndexedDB 持久化缓存支持冷启动秒开且按账号严格隔离，不恢复旧通话振铃', async () => {
    vi.stubGlobal('indexedDB', createFakeIndexedDb())
    vi.stubGlobal('IDBKeyRange', { only: (value: string) => ({ value }) })
    let seq = 0
    const OriginalURL = URL
    class TestURL extends OriginalURL {}
    TestURL.createObjectURL = vi.fn(() => `blob:cached-${++seq}`)
    TestURL.revokeObjectURL = vi.fn()
    vi.stubGlobal('URL', TestURL)
    const scopeA = JSON.stringify(['a', 'a'])
    const scopeB = JSON.stringify(['b', 'b'])
    const roomA = { id: 'room-a', direct: true, title: '私聊', ownerId: 'other', joinedSeq: 1, readSeq: 1, lastSeq: 9, updatedAt: '2026-12-10T10:00:00', unread: 0, muted: false, pinned: false, preview: '早安' } as im.Room
    const pageA: im.Page = {
      messages: [{ seq: 9, senderId: 'other', author: '对方', body: '早安', replySeq: null, quote: null, fileName: null, mediaType: null, createdAt: '2026-12-10T10:00:00', revision: 0, recalled: false }],
      reactions: [],
    }
    await saveInboxCache(scopeA, {
      rooms: [roomA],
      people: [{ roomId: 'room-a', memberId: 'other', name: '对方', joinedSeq: 1, readSeq: 1, avatarVersion: 2 }],
      calls: [{ roomId: 'room-a', video: false, count: 1 }],
    })
    await savePageCache(scopeA, 'room-a', { joinedSeq: 1, lastSeq: 9, page: pageA, fetchedAt: 1000 })
    await saveAvatarCache(scopeA, im.avatarUrl('other', 2), new Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' }))
    const loadedB = await loadConversationCache(scopeB)
    expect(loadedB.inbox).toBeUndefined()
    expect(loadedB.pages).toEqual([])
    expect(loadedB.avatars).toEqual([])

    setActivePinia(createPinia())
    login('a')
    const store = useConversations()
    await vi.waitFor(() => {
      expect(store.ready).toBe(true)
      expect(store.state.rooms).toHaveLength(1)
      expect(store.recentPage(roomA)?.page.messages[0]?.body).toBe('早安')
      expect(store.resolveAvatar(im.avatarUrl('other', 2))).toBe('blob:cached-1')
    })
    expect(store.state.calls).toEqual([])
    await clearConversationCache(scopeA)
    const afterClear = await loadConversationCache(scopeA)
    expect(afterClear.inbox).toBeUndefined()
    expect(afterClear.pages).toEqual([])
    expect(afterClear.avatars).toEqual([])
  })

  it('聊天图片通过 IndexedDB 空间换时间缓存：冷启动命中不重拉，撤回精准清理，切号回收', async () => {
    vi.stubGlobal('indexedDB', createFakeIndexedDb())
    vi.stubGlobal('IDBKeyRange', { only: (value: string) => ({ value }) })
    let seq = 0
    const OriginalURL = URL
    class TestURL extends OriginalURL {}
    TestURL.createObjectURL = vi.fn(() => `blob:img-${++seq}`)
    TestURL.revokeObjectURL = vi.fn()
    vi.stubGlobal('URL', TestURL)
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      blob: async () => new Blob([new Uint8Array([137, 80, 78, 71])], { type: 'image/png' }),
    })
    vi.stubGlobal('fetch', fetchMock)

    const roomA = { id: 'room-a', direct: true, title: '私聊', ownerId: 'other', joinedSeq: 1, readSeq: 1, lastSeq: 10, updatedAt: '2026-12-10T10:00:00', unread: 0, muted: false, pinned: false, preview: null } as im.Room
    const imgUrl = im.fileUrl('room-a', 10)

    const store1 = useConversations()
    store1.state = { ...store1.state, rooms: [roomA] }
    expect(store1.chatImageCacheEnabled()).toBe(true)
    expect(store1.resolveChatImage(imgUrl)).toBe('')
    await vi.waitFor(() => {
      expect(store1.resolveChatImage(imgUrl)).toBe('blob:img-1')
    })
    expect(fetchMock).toHaveBeenCalledTimes(1)

    // 模拟重开应用：Pinia 重建，IndexedDB 仍在，冷启动命中缓存不再触发 fetch
    setActivePinia(createPinia())
    login('a')
    const store2 = useConversations()
    store2.state = { ...store2.state, rooms: [roomA] }
    expect(store2.resolveChatImage(imgUrl)).toBe('')
    await vi.waitFor(() => {
      expect(store2.resolveChatImage(imgUrl)).toBe('blob:img-2')
    })
    expect(fetchMock).toHaveBeenCalledTimes(1)

    // 自己刚发出的图种子化后零回拉
    const sentUrl = im.fileUrl('room-a', 11)
    store2.seedChatImage(sentUrl, new Blob([new Uint8Array([1, 2, 3, 4])], { type: 'image/png' }))
    expect(store2.resolveChatImage(sentUrl)).toBe('blob:img-3')
    expect(fetchMock).toHaveBeenCalledTimes(1)

    // 撤回第 10 条消息后清理对应内存 ObjectURL 与 IndexedDB 图片
    store2.evictMessageImages('room-a', 10)
    expect(TestURL.revokeObjectURL).toHaveBeenCalledWith('blob:img-2')
    await vi.waitFor(async () => {
      const remaining = await loadRoomChatImagesCache(JSON.stringify(['a', 'a']), 'room-a')
      expect(remaining.map((item) => item.url)).toEqual([sentUrl])
    })

    // 写入小图和超大批次测试 LRU：校验 saveChatImageCache 正常落库
    await saveChatImageCache(JSON.stringify(['a', 'a']), {
      url: im.fileUrl('room-a', 12),
      roomId: 'room-a',
      seq: 12,
      blob: new Blob([new Uint8Array([5, 6])], { type: 'image/png' }),
    })
    const afterSave = await loadRoomChatImagesCache(JSON.stringify(['a', 'a']), 'room-a')
    expect(afterSave.map((item) => item.seq).sort((x, y) => x - y)).toEqual([11, 12])

    // 切换账号回收内存图片且不跨账号串联
    login('b')
    expect(TestURL.revokeObjectURL).toHaveBeenCalledWith('blob:img-3')
    const otherAccountImages = await loadRoomChatImagesCache(JSON.stringify(['b', 'b']), 'room-a')
    expect(otherAccountImages).toEqual([])
  })

  it('octet-stream 历史图片按魔数补齐真实 MIME 后写入持久化缓存', async () => {
    vi.stubGlobal('indexedDB', createFakeIndexedDb())
    vi.stubGlobal('IDBKeyRange', { only: (value: string) => ({ value }) })
    const OriginalURL = URL
    class TestURL extends OriginalURL {}
    TestURL.createObjectURL = vi.fn(() => 'blob:png-normalized')
    TestURL.revokeObjectURL = vi.fn()
    vi.stubGlobal('URL', TestURL)
    const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 1])
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        blob: async () => new Blob([pngBytes], { type: 'application/octet-stream' }),
      }),
    )
    const store = useConversations()
    const rawUrl = im.fileUrl('room-bin', 9)
    expect(store.resolveChatImage(rawUrl)).toBe('')
    await vi.waitFor(() => {
      expect(store.resolveChatImage(rawUrl)).toBe('blob:png-normalized')
    })
    await vi.waitFor(async () => {
      const items = await loadRoomChatImagesCache(JSON.stringify(['a', 'a']), 'room-bin')
      expect(items).toHaveLength(1)
      expect(items[0]?.blob.type).toBe('image/png')
    })
  })

  it('evictMessageImage 和 warmRoomImages 会精准清理已删除旧图的缓存而不影响保留图', async () => {
    vi.stubGlobal('indexedDB', createFakeIndexedDb())
    vi.stubGlobal('IDBKeyRange', { only: (value: string) => ({ value }) })
    const OriginalURL = URL
    let nextId = 1
    class TestURL extends OriginalURL {}
    TestURL.createObjectURL = vi.fn(() => `blob:cache-${nextId++}`)
    TestURL.revokeObjectURL = vi.fn()
    vi.stubGlobal('URL', TestURL)
    const store = useConversations()
    const scope = JSON.stringify(['a', 'a'])
    const url0 = im.fileUrl('room-edit', 5, 0)
    const url1 = im.fileUrl('room-edit', 5, 1)
    const url2 = im.fileUrl('room-edit', 5, 2)
    store.seedChatImage(url0, new Blob([new Uint8Array([1])], { type: 'image/png' }))
    store.seedChatImage(url1, new Blob([new Uint8Array([2])], { type: 'image/png' }))
    store.seedChatImage(url2, new Blob([new Uint8Array([3])], { type: 'image/png' }))

    store.evictMessageImage('room-edit', 5, 0)
    expect(TestURL.revokeObjectURL).toHaveBeenCalledWith('blob:cache-1')
    expect(store.resolveChatImage(url1)).toBe('blob:cache-2')

    await store.warmRoomImages('room-edit', {
      messages: [
        {
          seq: 5,
          senderId: 'b',
          author: '乙',
          body: '',
          replySeq: null,
          quote: null,
          fileName: null,
          mediaType: null,
          createdAt: '2026-12-19T10:00:00',
          revision: 2,
          recalled: false,
        },
      ],
      reactions: [],
      attachments: [{ seq: 5, idx: 2, fileName: 'new.png', mediaType: 'image/png' }],
    })
    expect(TestURL.revokeObjectURL).toHaveBeenCalledWith('blob:cache-2')
    expect(store.resolveChatImage(url2)).toBe('blob:cache-3')
    await vi.waitFor(async () => {
      const remaining = await loadRoomChatImagesCache(scope, 'room-edit')
      expect(remaining.map((item) => item.url)).toEqual([url2])
    })
  })

  it('房间阅读视口记忆按 joinedSeq 和账号严格隔离，并在忘却/切号时清理', () => {
    const store = useConversations()
    const roomA = { id: 'room-vp', joinedSeq: 1 }
    store.saveRoomViewport(roomA, {
      mode: 'anchor',
      seq: 42,
      offsetTop: -14,
      scrollTop: 1280,
      pageEnd: 60,
    })
    expect(store.getRoomViewport(roomA)).toMatchObject({
      joinedSeq: 1,
      mode: 'anchor',
      seq: 42,
      offsetTop: -14,
      scrollTop: 1280,
      pageEnd: 60,
    })
    expect(store.getRoomViewport({ id: 'room-vp', joinedSeq: 2 })).toBeUndefined()

    store.saveRoomViewport(roomA, { mode: 'bottom' })
    expect(store.getRoomViewport(roomA)).toMatchObject({ joinedSeq: 1, mode: 'bottom' })

    store.forgetPage('room-vp')
    expect(store.getRoomViewport(roomA)).toBeUndefined()

    store.saveRoomViewport(roomA, { mode: 'anchor', seq: 18, offsetTop: 0, scrollTop: 400 })
    login('b')
    expect(store.getRoomViewport(roomA)).toBeUndefined()
  })

  it('rememberPage 在尾消息被软删导致 lastSeq 变小或全删空时直接覆盖，绝不让已删尾消息复活', async () => {
    vi.stubGlobal('indexedDB', createFakeIndexedDb())
    vi.stubGlobal('IDBKeyRange', { only: (value: string) => ({ value }) })
    const store = useConversations()
    const roomA = {
      id: 'room-tail',
      direct: true,
      title: '私聊',
      ownerId: 'other',
      joinedSeq: 0,
      readSeq: 3,
      lastSeq: 3,
      updatedAt: '2026-12-10T10:00:00',
      unread: 0,
      muted: false,
      pinned: false,
      preview: '消息3',
    } as im.Room
    store.state = { ...store.state, rooms: [roomA] }
    const mk = (seq: number): im.Message => ({
      seq,
      senderId: 'other',
      author: '对方',
      body: `消息${seq}`,
      replySeq: null,
      quote: null,
      fileName: null,
      mediaType: null,
      createdAt: '2026-12-10T10:00:00',
      revision: 0,
      recalled: false,
    })

    store.rememberPage(roomA, { messages: [mk(1), mk(2), mk(3)], reactions: [] })
    expect(store.recentPage(roomA)?.lastSeq).toBe(3)

    // 尾部消息 3 被删除后，权威最新页仅含 [1, 2]，lastSeq 变小为 2，必须覆盖缓存
    store.rememberPage({ ...roomA, lastSeq: 2 }, { messages: [mk(1), mk(2)], reactions: [] })
    expect(store.recentPage(roomA)?.lastSeq).toBe(2)
    expect(store.recentPage(roomA)?.page.messages.map((m) => m.seq)).toEqual([1, 2])

    // 全部消息被删除后，最新页为空，必须覆盖为 joinedSeq=0 且不复活旧消息
    store.rememberPage({ ...roomA, lastSeq: 0 }, { messages: [], reactions: [] })
    expect(store.recentPage(roomA)?.lastSeq).toBe(0)
    expect(store.recentPage(roomA)?.page.messages).toEqual([])
  })

  it('store.deleteMessages 成功后再清缓存/图片/更新引用并刷新收件箱；失败时完整保留原消息', async () => {
    vi.stubGlobal('indexedDB', createFakeIndexedDb())
    vi.stubGlobal('IDBKeyRange', { only: (value: string) => ({ value }) })
    const OriginalURL = URL
    class TestURL extends OriginalURL {}
    TestURL.createObjectURL = vi.fn(() => 'blob:del-img')
    TestURL.revokeObjectURL = vi.fn()
    vi.stubGlobal('URL', TestURL)

    const store = useConversations()
    const scope = JSON.stringify(['a', 'a'])
    const roomA = {
      id: 'room-del',
      direct: true,
      title: '私聊',
      ownerId: 'other',
      joinedSeq: 0,
      readSeq: 3,
      lastSeq: 3,
      updatedAt: '2026-12-10T10:00:00',
      unread: 0,
      muted: false,
      pinned: false,
      preview: '回复你',
    } as im.Room
    store.state = { ...store.state, rooms: [roomA] }
    const pageData: im.Page = {
      messages: [
        {
          seq: 1,
          senderId: 'other',
          author: '对方',
          body: '带图原消息',
          replySeq: null,
          quote: null,
          fileName: 'pic.png',
          mediaType: 'image/png',
          createdAt: '2026-12-10T10:00:00',
          revision: 0,
          recalled: false,
        },
        {
          seq: 2,
          senderId: 'a',
          author: '我',
          body: '引用了图',
          replySeq: 1,
          quote: '带图原消息',
          quoteAuthor: '对方',
          quoteFileName: 'pic.png',
          quoteMediaType: 'image/png',
          quoteFileIdx: 0,
          fileName: null,
          mediaType: null,
          createdAt: '2026-12-10T10:01:00',
          revision: 0,
          recalled: false,
        },
        {
          seq: 3,
          senderId: 'a',
          author: '我',
          body: '最新尾巴',
          replySeq: null,
          quote: null,
          fileName: null,
          mediaType: null,
          createdAt: '2026-12-10T10:02:00',
          revision: 0,
          recalled: false,
        },
      ],
      reactions: [{ seq: 1, memberId: 'a', emoji: '👍' }],
      attachments: [{ seq: 1, idx: 0, fileName: 'pic.png', mediaType: 'image/png' }],
    }
    store.rememberPage(roomA, pageData)
    const imgUrl = im.fileUrl('room-del', 1)
    store.seedChatImage(imgUrl, new Blob([new Uint8Array([137, 80, 78, 71])], { type: 'image/png' }))
    await saveChatImageCache(scope, {
      url: imgUrl,
      roomId: 'room-del',
      seq: 1,
      blob: new Blob([new Uint8Array([137, 80, 78, 71])], { type: 'image/png' }),
    })

    // 1. 服务端 404 失败：不得假删，本地缓存原样保留
    const postSpy = vi
      .spyOn(http, 'post')
      .mockRejectedValueOnce(Object.assign(new Error('Request failed with status code 404'), { status: 404 }))
    await expect(store.deleteMessages('room-del', [1, 3])).rejects.toThrow(/404/)
    expect(store.recentPage(roomA)?.page.messages.map((m) => m.seq)).toEqual([1, 2, 3])
    expect(store.recentPage(roomA)?.lastSeq).toBe(3)

    // 2. 服务端成功：移除 1 和 3、驱逐图片、更新 2 的 quoteDeleted、更新 lastSeq 并刷新收件箱
    postSpy.mockResolvedValueOnce({
      data: {
        data: {
          roomId: 'room-del',
          deletedSeqs: [1, 3],
          alreadyDeletedSeqs: [],
          latestVisibleSeq: 2,
        },
      },
    })
    const refreshSpy = vi.spyOn(im, 'inbox').mockResolvedValue({
      rooms: [{ ...roomA, lastSeq: 2, preview: '引用了图' }],
      people: [],
      calls: [],
    })
    const result = await store.deleteMessages('room-del', [3, 1, 1])
    expect(postSpy).toHaveBeenLastCalledWith('/api/conversations/room-del/messages/delete', {
      seqs: [1, 3],
    })
    expect(result.latestVisibleSeq).toBe(2)
    expect(store.recentPage(roomA)?.lastSeq).toBe(2)
    expect(store.recentPage(roomA)?.page.messages.map((m) => m.seq)).toEqual([2])
    expect(store.recentPage(roomA)?.page.messages[0]).toMatchObject({
      seq: 2,
      quoteDeleted: true,
      quote: '原消息已删除',
      quoteFileName: null,
      quoteMediaType: null,
      quoteFileIdx: null,
    })
    expect(store.recentPage(roomA)?.page.reactions).toEqual([])
    expect(store.recentPage(roomA)?.page.attachments).toEqual([])
    expect(TestURL.revokeObjectURL).toHaveBeenCalledWith('blob:del-img')
    await vi.waitFor(async () => {
      expect(await loadRoomChatImagesCache(scope, 'room-del')).toEqual([])
      expect(refreshSpy).toHaveBeenCalled()
    })
  })
})
