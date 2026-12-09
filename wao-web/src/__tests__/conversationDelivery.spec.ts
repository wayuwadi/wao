import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { ref } from 'vue'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import RoomThread from '@/components/chat/RoomThread.vue'
import { useConversations } from '@/stores/conversations'
import { useSessionStore } from '@/stores/session'
import type { AuthSession } from '@/api/auth'
import * as api from '@/api/conversations'

vi.mock('vue-router', () => ({
  useRouter: () => ({ currentRoute: ref({ name: 'communication' }) }),
}))
vi.mock('@/stores/data', () => ({ useDataStore: () => ({ apiLive: true }) }))
const room: api.Room = {
  id: 'r',
  title: '测试',
  direct: true,
  ownerId: 'other',
  joinedSeq: 0,
  readSeq: 0,
  lastSeq: 0,
  updatedAt: '',
  unread: 0,
  muted: false,
  pinned: false,
  preview: null,
}
const page = (lo: number, hi: number): api.Page => ({
  messages: Array.from({ length: hi - lo + 1 }, (_, i) => ({
    seq: lo + i,
    author: '另一人',
    senderId: 'other',
    createdAt: '2026-12-09T10:00:00',
    revision: 0,
    recalled: false,
    body: '消息' + (lo + i),
    replySeq: null,
    quote: null,
    fileName: null,
    mediaType: null,
  })),
  reactions: [],
})
let w: VueWrapper
function start(r = room) {
  w = mount(RoomThread, {
    props: { room: r, title: r.title, people: [], contacts: [], visible: true },
  })
  return flushPromises()
}
function defer<T>() {
  let resolve!: (v: T) => void
  const promise = new Promise<T>((r) => (resolve = r))
  return { promise, resolve }
}
describe('聊天发送与阅读', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    useSessionStore().account = { accountId: 'b', member: { id: 'b' } } as AuthSession
    vi.spyOn(useConversations(), 'refresh').mockResolvedValue()
    vi.spyOn(Element.prototype, 'getClientRects').mockReturnValue([
      { width: 300, height: 500 },
    ] as unknown as DOMRectList)
    Element.prototype.scrollIntoView = vi.fn()
    vi.spyOn(document, 'hasFocus').mockReturnValue(true)
    vi.stubGlobal('matchMedia', vi.fn().mockReturnValue({ matches: false }))
    vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
    sessionStorage.clear()
  })
  afterEach(() => {
    w?.unmount()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })
  it('第一条写入仍在等待时，第二条已显示并可继续输入；失败只重试原气泡', async () => {
    vi.spyOn(api, 'messages').mockResolvedValue(page(1, 0))
    const ack = defer<number>()
    const send = vi
      .spyOn(api, 'send')
      .mockReturnValueOnce(ack.promise)
      .mockRejectedValueOnce(Error('断线'))
      .mockResolvedValueOnce(2)
    await start()
    for (const text of ['第一条', '第二条']) {
      await w.get('[aria-label="发送消息"]').setValue(text)
      await w.get('[aria-label="发送"]').trigger('click')
    }
    expect(w.findAll('[data-outgoing]')).toHaveLength(2)
    expect((w.get('textarea').element as HTMLTextAreaElement).disabled).toBe(false)
    expect(send).toHaveBeenCalledTimes(1)
    ack.resolve(1)
    await flushPromises()
    expect(w.get('[data-outgoing="failed"]').text()).toContain('第二条')
    await w.get('[data-outgoing="failed"] button').trigger('click')
    await flushPromises()
    expect(send.mock.calls.map((c) => c[1].body)).toEqual(['第一条', '第二条', '第二条'])
    expect(send.mock.calls[2]?.[1].nonce).toBe(send.mock.calls[1]?.[1].nonce)
  })
  it('历史图片在会话内打开原图，关闭后仍保留下载入口', async () => {
    HTMLDialogElement.prototype.showModal = function () { this.open = true }
    HTMLDialogElement.prototype.close = function () { this.open = false }
    const history = page(1, 1)
    Object.assign(history.messages[0]!, { fileName: '图.png', mediaType: 'image/png' })
    vi.spyOn(api, 'messages').mockResolvedValue(history)
    await start({ ...room, lastSeq: 1 })
    await w.get('button[aria-label="查看原图 图.png"]').trigger('click')
    const dialog = document.querySelector<HTMLDialogElement>('dialog[aria-label="图.png"]')!
    expect(dialog.open).toBe(true)
    expect(dialog.querySelector('img')?.getAttribute('src')).toBe('/api/conversations/r/files/1')
    dialog.querySelector('button')!.click()
    await flushPromises()
    expect(dialog.isConnected).toBe(false)
    expect(w.get('a[download]').attributes('href')).toBe('/api/conversations/r/files/1')
  })
  it('100条积压先从第一条加载，只在前台明确阅读后回执到屏内末条', async () => {
    const messages = vi.spyOn(api, 'messages').mockResolvedValue(page(1, 60))
    const read = vi.spyOn(api, 'read').mockRejectedValueOnce(Error('网络中断')).mockResolvedValue()
    await start({ ...room, unread: 100, lastSeq: 100, firstUnreadSeq: 1 })
    expect(messages).toHaveBeenCalledWith('r', 61)
    expect(w.find('[data-seq="1"]').exists()).toBe(true)
    expect(read).not.toHaveBeenCalled()
    const bounds = (top: number, bottom: number) =>
      ({ top, bottom, height: bottom - top }) as DOMRect
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: HTMLElement,
    ) {
      const seq = Number(this.dataset.seq)
      return seq ? bounds((seq - 1) * 20, seq * 20) : bounds(0, 100)
    })
    const readHere = w.findAll('button').find((b) => b.text().includes('读至此处'))!
    await w.get('[role="log"]').trigger('scroll')
    expect(read).not.toHaveBeenCalled()
    vi.mocked(document.hasFocus).mockReturnValue(false)
    await readHere.trigger('click')
    expect(read).not.toHaveBeenCalled()
    // iPhone WebKit can report no keyboard focus while the user reads the foreground view.
    vi.mocked(window.matchMedia).mockReturnValue({ matches: true } as MediaQueryList)
    vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
    await readHere.trigger('click')
    expect(read).not.toHaveBeenCalled()
    vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
    await readHere.trigger('click')
    await flushPromises()
    expect(read.mock.calls).toEqual([['r', 5]])
    await w.get('[role="alert"] button').trigger('click')
    await flushPromises()
    expect(read.mock.calls).toEqual([
      ['r', 5],
      ['r', 5],
    ])
    await w.setProps({
      room: { ...room, unread: 80, readSeq: 20, lastSeq: 100, firstUnreadSeq: 21 },
    })
    await readHere.trigger('click')
    await flushPromises()
    expect(read).toHaveBeenCalledTimes(2)
  })
})
