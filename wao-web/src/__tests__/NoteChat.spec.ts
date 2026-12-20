import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'
import { DOMWrapper, enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import ChatShareDialog from '@/components/chat/ChatShareDialog.vue'
import ChatSnapshotCard from '@/components/chat/ChatSnapshotCard.vue'
import { useSessionStore } from '@/stores/session'
import { clearToasts, useToastHost } from '@/composables/toast'
import { apiGetTask, apiShareTask, fetchDoc } from '@/api/board'
import { fetchDrawing } from '@/api/drawings'
import { renderDrawingImage } from '@/utils/drawingImageExport'
import * as im from '@/api/conversations'
import { buildMessageSegments } from '@/utils/chatMessageSegments'
import { documentSnapshot, loadChatSnapshot, sourceForChatLink } from '@/utils/chatSnapshot'
import type { Doc } from '@/types'

vi.mock('@/api/drawings', () => ({ fetchDrawing: vi.fn() }))
vi.mock('@/utils/drawingImageExport', () => ({ renderDrawingImage: vi.fn() }))
vi.mock('@/api/board', async original => ({ ...await original<object>(), fetchDoc: vi.fn(), apiGetTask: vi.fn(), apiShareTask: vi.fn() }))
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
const targetRow = (name: string) => body().findAll('.share-target-row').find(b => b.text().includes(name))!
const saved: Doc = {
  id: 'n-1', title: '分享实验', author: 'me', kbId: 'kb-notes', rev: 3,
  blocks: [], links: [], backlinks: [], created: '', updated: '',
  content: { version: 1, document: null, markdown: '**正文**\n\n![配图](/private/image)' },
}
async function open() {
  const wrapper = mount(ChatShareDialog, { props: { source: { kind: 'note', id: saved.id } }, global })
  await flushPromises()
  return wrapper
}
beforeEach(async () => {
  vi.resetAllMocks()
  clearToasts()
  setActivePinia(createPinia())
  useSessionStore().accept({ member: { id: 'me', name: '测试作者' } } as never)
  await router.push('/notes')
  vi.mocked(fetchDoc).mockResolvedValue(saved)
  vi.mocked(im.contacts).mockResolvedValue([
    { id: 'a', name: '甲', initial: '甲' },
    { id: 'b', name: '乙', initial: '乙' },
  ] as never)
  vi.mocked(im.inbox).mockResolvedValue({
    rooms: [
      { id: 'd', direct: true },
      { id: 'g', direct: false, title: '测试组', avatarVersion: 3, avatarColor: '#4358d6' },
    ],
    people: [
      { roomId: 'd', memberId: 'a', name: '甲', avatarVersion: 2 },
      { roomId: 'g', memberId: 'me', name: '测试作者' },
      { roomId: 'g', memberId: 'a', name: '甲', avatarVersion: 2 },
    ],
  } as never)
})
afterEach(() => {
  clearToasts()
})

describe('草图分享到聊天', () => {
  const source = { kind: 'drawing', id: 'sketch' } as const
  const drawing = { id: source.id, title: '草图样例', sceneJson: '{"elements":[]}', revision: 1, updatedAt: '', createdAt: '' }

  it('仅在确认后发送预览中的 PNG，停留在当前页并释放预览', async () => {
    const create = vi.fn(() => 'blob:preview'), revoke = vi.fn()
    vi.stubGlobal('URL', class extends URL {
      static override createObjectURL = create
      static override revokeObjectURL = revoke
    })
    try {
      vi.mocked(fetchDrawing).mockResolvedValue(drawing)
      vi.mocked(renderDrawingImage).mockResolvedValue(new Blob(['preview'], { type: 'image/png' }))
      vi.mocked(im.send).mockResolvedValueOnce(4)
      const wrapper = mount(ChatShareDialog, { props: { source }, global })
      await vi.waitFor(() => expect(body().get('.drawing-preview').attributes('src')).toBe('blob:preview'))
      expect(renderDrawingImage).toHaveBeenCalledWith(drawing.sceneJson, 'png')
      await targetRow('甲').trigger('click')
      expect(im.send).not.toHaveBeenCalled()
      await button('发送').trigger('click')
      await flushPromises()
      const [room, message, file] = vi.mocked(im.send).mock.calls[0]!
      expect(room).toBe('d')
      expect(message.body).toBe('[草图] 草图样例')
      expect(file).toMatchObject({ name: '草图.png', type: 'image/png', size: 7 })
      expect(create).toHaveBeenCalledWith(file)
      expect(useToastHost().items.map(item => item.text)).toContain('已分享给 甲')
      expect(router.currentRoute.value.path).toBe('/notes')
      expect(wrapper.emitted('close')).toHaveLength(1)
      wrapper.unmount()
      expect(revoke).toHaveBeenCalledWith('blob:preview')
    } finally { vi.unstubAllGlobals() }
  })

  it('关联画板未授权、权限失效或编号不符时不导出也不发送', async () => {
    for (const item of [{ docId: 'doc' }, { canShare: false }, { id: 'other', canShare: true }]) {
      vi.mocked(fetchDrawing).mockResolvedValueOnce({ ...drawing, ...item })
      await expect(loadChatSnapshot(source, 'me')).rejects.toThrow('权限')
    }
    expect(renderDrawingImage).not.toHaveBeenCalled()
    expect(im.send).not.toHaveBeenCalled()
  })
})

describe('从小记分享到成员会话', () => {
  it('双栏展示真实头像与最近聊天，支持整行多选切换、搜索跨词保留与右栏移除', async () => {
    await open()
    expect(body().text()).toContain('最近聊天')
    expect(body().text()).toContain('发送给')
    expect(body().get('.share-right-count').text()).toBe('已选择 0 个聊天')
    expect(button('发送').attributes('disabled')).toBeDefined()
    expect(body().findAll('.share-target-row')).toHaveLength(3)

    const avatarSrcs = body().findAll('.share-pane-left img').map(img => img.attributes('src'))
    expect(avatarSrcs).toContain('/api/conversations/avatars/a?v=2')
    expect(avatarSrcs).toContain('/api/conversations/g/profile/avatar?v=3')
    expect(targetRow('测试组').text()).toContain('(2)')

    // 整行点击勾选与取消勾选
    await targetRow('甲').trigger('click')
    expect(body().get('.share-right-count').text()).toBe('已选择 1 个聊天')
    expect(targetRow('甲').attributes('aria-pressed')).toBe('true')

    // 搜索过滤保留右栏已选会话，支持跨词多选
    const search = body().get<HTMLInputElement>('[aria-label="搜索联系人或群聊"]')
    await search.setValue('测试组')
    expect(body().findAll('.share-target-row')).toHaveLength(1)
    expect(body().get('.share-selected-list').text()).toContain('甲')
    await targetRow('测试组').trigger('click')
    expect(body().get('.share-right-count').text()).toBe('已选择 2 个聊天')

    // 清空搜索恢复列表并从右栏移除已选会话
    await body().get('[aria-label="清除搜索"]').trigger('click')
    expect(body().findAll('.share-target-row')).toHaveLength(3)
    await body().get('[aria-label="移除 甲"]').trigger('click')
    expect(body().get('.share-right-count').text()).toBe('已选择 1 个聊天')
    expect(targetRow('甲').attributes('aria-pressed')).toBe('false')
    expect(body().get('.share-selected-list').text()).not.toContain('甲')

    // 再次点击整行取消勾选
    await targetRow('测试组').trigger('click')
    expect(body().get('.share-right-count').text()).toBe('已选择 0 个聊天')
    expect(button('发送').attributes('disabled')).toBeDefined()
  })

  it('预览正文可展开收起，单选无留言发送后停留在当前页', async () => {
    vi.mocked(im.send).mockResolvedValueOnce(11)
    const dialog = await open()
    expect(body().find('.share-preview-text').exists()).toBe(false)
    await body().get('.share-preview-toggle').trigger('click')
    expect(body().get('.share-preview-text').text()).toBe('正文')
    await body().get('.share-preview-toggle').trigger('click')
    expect(body().find('.share-preview-text').exists()).toBe(false)

    await targetRow('甲').trigger('click')
    await button('发送').trigger('click')
    await flushPromises()

    expect(im.send).toHaveBeenCalledTimes(1)
    const [room, payload, file] = vi.mocked(im.send).mock.calls[0]!
    expect(room).toBe('d')
    expect(payload.body).toBe('[小记] 分享实验\n正文')
    expect(file).toBeInstanceOf(File)
    expect(useToastHost().items.map(item => item.text)).toContain('已分享给 甲')
    expect(router.currentRoute.value.path).toBe('/notes')
    expect(dialog.emitted('close')).toHaveLength(1)
  })

  it('多选附带留言时按顺序先发卡片再发留言，新私聊先创建会话，成功后不跳转聊天页', async () => {
    vi.mocked(im.createRoom).mockResolvedValueOnce('new-room')
    vi.mocked(im.send).mockResolvedValue(20)
    const dialog = await open()

    await targetRow('甲').trigger('click')
    await targetRow('测试组').trigger('click')
    await targetRow('乙').trigger('click')
    const noteInput = body().get<HTMLTextAreaElement>('[aria-label="留言"]')
    await noteInput.setValue('请帮忙看下这份方案')

    // 中文输入法组词期间按 Ctrl+Enter 不发送
    await noteInput.trigger('compositionstart')
    await noteInput.trigger('keydown', { key: 'Enter', ctrlKey: true })
    expect(im.send).not.toHaveBeenCalled()
    await noteInput.trigger('compositionend')

    // 非组词态按 Ctrl+Enter 快捷发送
    await noteInput.trigger('keydown', { key: 'Enter', ctrlKey: true })
    await flushPromises()

    expect(im.createRoom).toHaveBeenCalledTimes(1)
    expect(im.createRoom).toHaveBeenCalledWith(['b'], '', expect.any(String))
    const calls = vi.mocked(im.send).mock.calls
    expect(calls).toHaveLength(6)
    expect(calls[0]![0]).toBe('d')
    expect(calls[0]![1].body).toBe('[小记] 分享实验\n正文')
    expect(calls[0]![2]).toBeInstanceOf(File)
    expect(calls[1]![0]).toBe('d')
    expect(calls[1]![1].body).toBe('请帮忙看下这份方案')
    expect(calls[1]![2]).toBeUndefined()

    expect(calls[2]![0]).toBe('g')
    expect(calls[2]![1].body).toBe('[小记] 分享实验\n正文')
    expect(calls[2]![2]).toBeInstanceOf(File)
    expect(calls[3]![0]).toBe('g')
    expect(calls[3]![1].body).toBe('请帮忙看下这份方案')
    expect(calls[3]![2]).toBeUndefined()

    expect(calls[4]![0]).toBe('new-room')
    expect(calls[4]![1].body).toBe('[小记] 分享实验\n正文')
    expect(calls[4]![2]).toBeInstanceOf(File)
    expect(calls[5]![0]).toBe('new-room')
    expect(calls[5]![1].body).toBe('请帮忙看下这份方案')
    expect(calls[5]![2]).toBeUndefined()

    expect(useToastHost().items.map(item => item.text)).toContain('已发送给 3 个聊天')
    expect(router.currentRoute.value.path).toBe('/notes')
    expect(dialog.emitted('close')).toHaveLength(1)
  })

  it('单选失败重试复用同一附件与发送标识', async () => {
    vi.mocked(im.send)
      .mockRejectedValueOnce(new Error('timeout'))
      .mockResolvedValueOnce(42)
    const dialog = await open()
    await targetRow('测试组').trigger('click')
    await button('发送').trigger('click')
    await flushPromises()

    expect(body().get('[role=alert]').text()).toContain('测试组')
    await button('重试发送').trigger('click')
    await flushPromises()
    const [first, second] = vi.mocked(im.send).mock.calls
    expect(first).toEqual(second)
    expect(first![0]).toBe('g')
    expect(router.currentRoute.value.path).toBe('/notes')
    expect(dialog.emitted('close')).toHaveLength(1)
  })

  it('卡片已发仅附带留言失败时，重试只补发留言不重复发卡片', async () => {
    vi.mocked(im.send)
      .mockResolvedValueOnce(50)
      .mockRejectedValueOnce(new Error('note failed'))
      .mockResolvedValueOnce(51)

    const dialog = await open()
    await targetRow('甲').trigger('click')
    await body().get<HTMLTextAreaElement>('[aria-label="留言"]').setValue('补充说明')
    await button('发送').trigger('click')
    await flushPromises()

    expect(body().get('[role=alert]').text()).toContain('附带留言发送失败')
    await button('重试发送').trigger('click')
    await flushPromises()

    const retryCalls = vi.mocked(im.send).mock.calls
    expect(retryCalls).toHaveLength(3)
    expect(retryCalls[0]![2]).toBeInstanceOf(File)
    expect(retryCalls[1]![1].body).toBe('补充说明')
    expect(retryCalls[2]![1]).toEqual(retryCalls[1]![1])
    expect(router.currentRoute.value.path).toBe('/notes')
    expect(dialog.emitted('close')).toHaveLength(1)
  })

  it('多选部分失败保留失败会话供重试，不重复发送已成功会话', async () => {
    vi.mocked(im.send)
      .mockResolvedValueOnce(1)
      .mockRejectedValueOnce(new Error('group failed'))
      .mockResolvedValueOnce(2)
    const dialog = await open()

    await targetRow('甲').trigger('click')
    await targetRow('测试组').trigger('click')
    await button('发送').trigger('click')
    await flushPromises()

    expect(dialog.emitted('close')).toBeUndefined()
    expect(body().get('[role=alert]').text()).toContain('已发送给 1 个聊天')
    expect(body().get('[role=alert]').text()).toContain('测试组')
    expect(body().get('.share-selected-list').text()).not.toContain('甲')
    expect(body().get('.share-selected-list').text()).toContain('测试组')
    expect(targetRow('甲').text()).toContain('已发送')
    expect(targetRow('甲').attributes('disabled')).toBeDefined()

    await button('重试发送').trigger('click')
    await flushPromises()

    expect(vi.mocked(im.send).mock.calls.map(c => c[0])).toEqual(['d', 'g', 'g'])
    expect(useToastHost().items.map(item => item.text)).toContain('已分享给 测试组')
    expect(router.currentRoute.value.path).toBe('/notes')
    expect(dialog.emitted('close')).toHaveLength(1)
  })

  it('确认时才创建私聊，切换账号后停止发送', async () => {
    let finish!: (id: string) => void
    vi.mocked(im.createRoom).mockReturnValue(new Promise(resolve => { finish = resolve }))
    const dialog = await open()
    await targetRow('乙').trigger('click')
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
    expect(() => documentSnapshot({ ...saved, bodyLoaded: false })).toThrow()
    expect(() => documentSnapshot({ ...saved, content: null })).toThrow()
    expect(documentSnapshot(saved).text).toBe('正文')
    expect(im.send).not.toHaveBeenCalled()
  })

  it('只有对应的文字和单个附件构成卡片，预览使用会话附件，作者可重新定位', async () => {
    const { body: text, file } = documentSnapshot(saved)
    const item = { idx: 0, fileName: file.name, source: im.fileUrl('d', 7), mediaType: 'application/octet-stream' }
    const parts = (attachments: typeof item[]) => buildMessageSegments({ body: text, attachments })
    expect(parts([])[0]?.kind).toBe('text')
    expect(parts([{ ...item, fileName: 'wao-note-v1-../x.txt' }])[0]?.kind).toBe('file')
    expect(parts([item, { ...item, idx: 1 }])).toHaveLength(3)
    const segment = parts([item])[0]
    if (segment?.kind !== 'snapshot') throw new Error('未生成卡片')
    vi.mocked(im.readConversationFile).mockRejectedValue(new Error('附件不可用'))
    const wrapper = mount(ChatSnapshotCard, { props: { ...segment, mine: false }, global })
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

describe('聊天中的只读文字副本', () => {
  const task = {
    id: 't1', title: '主任务', desc: '主任务说明', status: '进行中', comments: ['内部评论'],
    subs: [{ id: 's1', text: '已完成项', done: true }, { id: 's2', text: '待办项', desc: '**交付说明**', done: false }],
  }

  it('分享子任务只提取选中项，主任务按选择过滤，不携带评论', async () => {
    vi.mocked(apiGetTask).mockResolvedValue(task as never)
    vi.mocked(apiShareTask).mockResolvedValue({ ...task, subs: [task.subs[1]] } as never)
    const sub = await loadChatSnapshot({ kind: 'task', id: 't1', subId: 's2' }, 'me')
    expect(sub.title).toBe('待办项')
    expect(sub.text).toBe('未完成\n交付说明')
    const filtered = await loadChatSnapshot({ kind: 'task', id: 't1', openOnly: true }, 'me')
    expect(apiShareTask).toHaveBeenCalledWith('t1', true)
    expect(filtered.text).toContain('主任务说明')
    expect(filtered.text).toContain('待办项')
    expect(filtered.text).not.toMatch(/已完成项|内部评论/)
    await expect(loadChatSnapshot({ kind: 'task', id: 't1', subId: 'missing' }, 'me')).rejects.toThrow()
  })

  it('只识别单独发送的同站原件和任务链接，保留限时分享和混排原文', () => {
    const parse = (path: string) => sourceForChatLink(location.origin + path, '')
    expect(parse('/notes?note=n1')).toEqual({ kind: 'note', id: 'n1' })
    expect(parse('/kb/k1?doc=d1')).toEqual({ kind: 'document', id: 'd1' })
    expect(parse('/s/t/t1?openOnly=true')).toMatchObject({ kind: 'task', id: 't1', openOnly: true })
    expect(parse('/todo?task=t1&sub=s2')).toMatchObject({ id: 't1', subId: 's2' })
    expect(parse('/s/n/test-token')).toBeUndefined()
    expect(parse('/notes?note=n1 更多文字')).toBeUndefined()
    expect(sourceForChatLink('https://example.org/notes?note=n1', '')).toBeUndefined()
  })

  it.each(['task', 'document', 'note'] as const)('收件人预览 %s 只请求会话附件，不需要访问原件', async kind => {
    vi.mocked(apiGetTask).mockResolvedValue(task as never)
    vi.mocked(fetchDoc).mockResolvedValue(kind === 'document' ? { ...saved, author: 'coauthor', kbId: 'k1' } : saved)
    const copy = await loadChatSnapshot({ kind, id: kind === 'task' ? 't1' : saved.id }, 'me')
    const source = im.fileUrl('d', 8)
    const [segment] = buildMessageSegments({ body: copy.body,
      attachments: [{ idx: 0, fileName: copy.file.name, source, mediaType: 'text/plain' }] })
    if (segment?.kind !== 'snapshot') throw new Error('未生成副本卡片')
    useSessionStore().accept({ member: { id: 'recipient' } } as never)
    vi.clearAllMocks()
    const bytes = new TextEncoder().encode('分享给会话的正文')
    vi.mocked(im.readConversationFile).mockResolvedValue({
      size: bytes.length, slice: () => ({ arrayBuffer: async () => bytes.buffer }),
    } as Blob)
    const wrapper = mount(ChatSnapshotCard, { props: { ...segment, mine: false }, global })
    await wrapper.get('button').trigger('click')
    await vi.waitFor(() => expect(body().text()).toContain('分享给会话的正文'))
    expect(im.readConversationFile).toHaveBeenCalledWith(source, expect.any(AbortSignal))
    expect(fetchDoc).not.toHaveBeenCalled()
    expect(apiGetTask).not.toHaveBeenCalled()
    expect(button('定位原小记')).toBeUndefined()
  })
})
