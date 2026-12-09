import { beforeEach, describe, it, vi, expect } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { initialRoom, useConversations } from '@/stores/conversations'
import { useSessionStore } from '@/stores/session'
import type { AuthSession } from '@/api/auth'
import * as im from '@/api/conversations'
import { http } from '@/api/http'

const direct = { id: 'direct', direct: true, unread: 2 } as im.Room
const group = { id: 'group', direct: false, muted: true, unread: 4 } as im.Room
const state = { rooms: [group, direct], people: [], calls: [] }
function login(id: string) {
  useSessionStore().account = { accountId: id, member: { id } } as AuthSession
}
describe('沟通 · 私聊与群聊', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
    setActivePinia(createPinia())
    login('a')
  })
  it('优先恢复最近的群聊，已退出时回退到可用私聊', () => {
    expect(initialRoom(state.rooms, 'group')).toBe(group)
    expect(initialRoom(state.rooms, 'removed')).toBe(direct)
    expect(initialRoom(state.rooms, null)).toBe(direct)
    expect(initialRoom([group], null)).toBe(group)
    expect(initialRoom([], null)).toBeUndefined()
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
})
