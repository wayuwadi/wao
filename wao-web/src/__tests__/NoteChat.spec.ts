import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'
import { DOMWrapper, enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import NoteChatDialog from '@/components/notes/NoteChatDialog.vue'
import ChatNoteCard from '@/components/chat/ChatNoteCard.vue'
import { useSessionStore } from '@/stores/session'
import { fetchDoc } from '@/api/board'
import * as im from '@/api/conversations'
import { buildMessageSegments } from '@/utils/chatMessageSegments'
import { noteSnapshot } from '@/utils/chatNote'
import type { Doc } from '@/types'

vi.mock('@/api/board', async original => ({ ...await original<object>(), fetchDoc: vi.fn() }))
vi.mock('@/api/conversations', async original => ({
  ...await original<object>(), contacts: vi.fn(), inbox: vi.fn(), createRoom: vi.fn(), send: vi.fn(),
  readConversationFile: vi.fn(),
}))
enableAutoUnmount(afterEach)
const router = createRouter({ history: createMemoryHistory(), routes:
  ['/notes', '/communication'].map(path => ({ path, component: { template: '<div />' } })) })
const global = { plugins: [router] }
const body = () => new DOMWrapper(document.body)
const button = (name: string) => body().findAll('button').find(b => b.text().includes(name))!
const saved: Doc = {
  id: 'n-1', title: '分享实验', author: 'me', kbId: 'kb-notes', rev: 3,
  blocks: [], links: [], backlinks: [], created: '', updated: '',
  content: { version: 1, document: null, markdown: '**正文**\n\n![配图](/private/image)' },
}
async function open() {
  const wrapper = mount(NoteChatDialog, { props: { noteId: saved.id }, global })
  await flushPromises()
  return wrapper
}
beforeEach(async () => {
  vi.resetAllMocks()
  setActivePinia(createPinia())
  useSessionStore().accept({ member: { id: 'me', name: '测试作者' } } as never)
  await router.push('/notes')
  vi.mocked(fetchDoc).mockResolvedValue(saved)
  vi.mocked(im.contacts).mockResolvedValue([{ id: 'a', name: '甲' }, { id: 'b', name: '乙' }] as never)
  vi.mocked(im.inbox).mockResolvedValue({
    rooms: [{ id: 'd', direct: true }, { id: 'g', direct: false, title: '测试组' }],
    people: [{ roomId: 'd', memberId: 'a', name: '甲' }, { roomId: 'g', memberId: 'a', name: '甲' }],
  } as never)
})

describe('从小记分享到成员会话', () => {
  it('先选择再发送，搜索不保留隐藏的收件人，重试复用同一份附件和发送标识', async () => {
    vi.mocked(im.send).mockRejectedValueOnce(new Error('timeout')).mockResolvedValueOnce(42)
    await open()
    expect(button('发送').attributes('disabled')).toBeDefined()
    expect(body().findAll('.targets button')).toHaveLength(3)
    await button('甲').trigger('click')
    await body().get('input').setValue('测试组')
    expect(button('发送').attributes('disabled')).toBeDefined()
    await button('测试组').trigger('click')
    expect(im.send).not.toHaveBeenCalled()
    await button('发送').trigger('click')
    await flushPromises()
    expect(body().get('[role=alert]').text()).toContain('核对')
    await button('重试发送').trigger('click')
    await flushPromises()
    const [first, second] = vi.mocked(im.send).mock.calls
    expect(first).toEqual(second)
    expect(first![0]).toBe('g')
    expect(first![1].body).toBe('[小记] 分享实验\n正文')
    expect(first![2]).toBe(second![2])
    expect(im.createRoom).not.toHaveBeenCalled()
    await button('定位到消息').trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.query).toEqual({ room: 'g', message: '42' })
  })

  it('确认时才创建私聊，切换账号后停止发送', async () => {
    let finish!: (id: string) => void
    vi.mocked(im.createRoom).mockReturnValue(new Promise(resolve => { finish = resolve }))
    const dialog = await open()
    await button('乙').trigger('click')
    expect(im.createRoom).not.toHaveBeenCalled()
    await button('发送').trigger('click')
    expect(im.createRoom).toHaveBeenCalledWith(['b'], '', expect.any(String))
    useSessionStore().accept({ member: { id: 'other' } } as never)
    finish('new')
    await flushPromises()
    expect(dialog.emitted('close')).toHaveLength(1)
    expect(im.send).not.toHaveBeenCalled()
  })

  it('排除其他作者、未加载正文及纯图片，也不把隐藏的配图地址写入副本', async () => {
    vi.mocked(fetchDoc).mockResolvedValueOnce({ ...saved, author: 'other' })
    await open()
    expect(body().get('[role=alert]').text()).toContain('自己')
    expect(() => noteSnapshot({ ...saved, bodyLoaded: false })).toThrow()
    expect(() => noteSnapshot({ ...saved, content: null })).toThrow()
    expect(noteSnapshot(saved).text).toBe('正文')
    expect(im.send).not.toHaveBeenCalled()
  })

  it('只有对应的文字和单个附件构成卡片，预览使用会话附件，作者可重新定位', async () => {
    const { body: text, file } = noteSnapshot(saved)
    const item = { idx: 0, fileName: file.name, source: im.fileUrl('d', 7), mediaType: 'application/octet-stream' }
    const parts = (attachments: typeof item[]) => buildMessageSegments({ body: text, attachments })
    expect(parts([])[0]?.kind).toBe('text')
    expect(parts([{ ...item, fileName: 'wao-note-v1-../x.txt' }])[0]?.kind).toBe('file')
    expect(parts([item, { ...item, idx: 1 }])).toHaveLength(3)
    const segment = parts([item])[0]
    if (segment?.kind !== 'note') throw new Error('未生成卡片')
    vi.mocked(im.readConversationFile).mockRejectedValue(new Error('附件不可用'))
    const wrapper = mount(ChatNoteCard, { props: { ...segment, mine: false }, global })
    expect(im.readConversationFile).not.toHaveBeenCalled()
    await wrapper.get('button').trigger('click')
    await vi.waitFor(() => expect(body().text()).toContain('附件不可用'))
    expect(im.readConversationFile).toHaveBeenCalledWith(item.source, expect.any(AbortSignal))
    expect(button('定位原小记')).toBeUndefined()
    await wrapper.setProps({ mine: true })
    await button('定位原小记').trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.path).toBe('/notes')
    expect(router.currentRoute.value.query.note).toBe(saved.id)
  })
})
