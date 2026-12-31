import { chatToolPlacement } from '@/utils/chatToolPlacement'
import { createWorkspaceReloader } from '@/utils/workspaceReload'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { ref } from 'vue'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import WaterMessageEffect from '@/components/chat/WaterMessageEffect.vue'
import ChatHistoryPanel from '@/components/chat/ChatHistoryPanel.vue'
import RoomThread from '@/components/chat/RoomThread.vue'
import ChatRichEditor from '@/components/chat/ChatRichEditor.vue'
import TaskCommentMentionCard from '@/components/chat/TaskCommentMentionCard.vue'
import { useConversations } from '@/stores/conversations'
import { useSessionStore } from '@/stores/session'
import { useWaterReminder } from '@/stores/waterReminder'
import { useReadyStatus } from '@/stores/readyStatus'
import { clearToasts, useToastHost } from '@/composables/toast'
import type { AuthSession } from '@/api/auth'
import * as api from '@/api/conversations'
import * as board from '@/api/board'
import { http } from '@/api/http'
import * as imageClipboard from '@/utils/imageClipboard'
import * as chatMessageClipboard from '@/utils/chatMessageClipboard'

vi.mock('vue-router', () => ({
  useRouter: () => ({ currentRoute: ref({ name: 'communication' }) }),
}))
const addTask = vi.hoisted(() => vi.fn())
const addNote = vi.hoisted(() => vi.fn())
const flushTask = vi.hoisted(() => vi.fn())
const taskSaveState = vi.hoisted(() => vi.fn())
const dataState = vi.hoisted(() => ({ apiLive: true }))
vi.mock('@/stores/data', () => ({ useDataStore: () => ({
  get apiLive() { return dataState.apiLive },
  set apiLive(value: boolean) { dataState.apiLive = value },
  addTask, addNote, flushTask, taskSaveState, taskById: (id: string) => ({ id }),
}) }))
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
function start(r = room, attachTo?: HTMLElement) {
  w = mount(RoomThread, {
    attachTo,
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
    dataState.apiLive = true
    clearToasts()
    useSessionStore().account = { accountId: 'b', member: { id: 'b' } } as AuthSession
    vi.spyOn(useConversations(), 'refresh').mockResolvedValue()
    vi.spyOn(Element.prototype, 'getClientRects').mockReturnValue([
      { width: 300, height: 500 },
    ] as unknown as DOMRectList)
    if (!Range.prototype.getClientRects) {
      Object.defineProperty(Range.prototype, 'getClientRects', { configurable: true, value: () => [] })
    }
    if (!Range.prototype.getBoundingClientRect) {
      Object.defineProperty(Range.prototype, 'getBoundingClientRect', { configurable: true, value: () => new DOMRect() })
    }
    Element.prototype.scrollIntoView = vi.fn()
    vi.spyOn(document, 'hasFocus').mockReturnValue(true)
    vi.stubGlobal('matchMedia', vi.fn().mockReturnValue({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }))
    vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
    sessionStorage.clear()
    localStorage.clear()
  })
  afterEach(() => {
    w?.unmount()
    document.body.replaceChildren()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })
  it('将他人的消息转为自己的收集箱任务，等待回执期间不重复提交', async () => {
    vi.spyOn(api, 'messages').mockResolvedValue(page(1, 1))
    vi.spyOn(api, 'recordConversionsBatch').mockResolvedValue([])
    const submission = defer<unknown>()
    addTask.mockReturnValueOnce(submission.promise)
    await start(room, document.body)
    await w.get('[data-seq="1"]').trigger('pointerenter')
    await flushPromises()
    const button = w.get('[aria-label="转待办"]')
    await button.trigger('click')
    await button.trigger('click')
    expect(addTask).toHaveBeenCalledTimes(1)
    expect(addTask).toHaveBeenCalledWith(expect.objectContaining({
      title: '消息1', desc: expect.stringContaining('另一人'), owner: 'b', project: '', due: '',
      sourceConversation: { roomId: 'r', seqs: [1] },
    }))
    submission.resolve({ task: { id: 'task1' }, persisted: true })
    await flushPromises()
  })
  it('收集箱任务未同步时重试同一任务，不另建副本', async () => {
    vi.spyOn(api, 'messages').mockResolvedValue(page(1, 1))
    addTask.mockClear().mockResolvedValueOnce({ task: { id: 'saved-locally' }, persisted: false })
    taskSaveState.mockReturnValueOnce('failed').mockReturnValueOnce('saved')
    await start(room, document.body)
    await w.get('[data-seq="1"]').trigger('pointerenter')
    await flushPromises()
    const button = w.get('[aria-label="转待办"]')
    await button.trigger('click')
    await flushPromises()
    expect(w.text()).toContain('任务尚未同步')
    await button.trigger('click')
    await flushPromises()
    expect(flushTask).toHaveBeenCalledWith('saved-locally')
    expect(addTask).toHaveBeenCalledTimes(1)
  })
  it.each(['发送副本', '只发链接'])('单独的文档链接可先关闭保留草稿，再选择%s', async choice => {
    vi.spyOn(api, 'messages').mockResolvedValue(page(1, 0))
    const send = vi.spyOn(api, 'send').mockReturnValue(defer<number>().promise)
    vi.spyOn(board, 'fetchDoc').mockResolvedValue({
      id: 'd1', kbId: 'k1', title: '示例', author: 'other', blocks: [],
      content: { version: 1, document: null, markdown: '已保存正文' },
    } as never)
    await start(room, document.body)
    const link = location.origin + '/kb/k1?doc=d1'
    const input = w.get<HTMLTextAreaElement>('[aria-label="发送消息"]')
    const action = (label: string) => Array.from(document.querySelectorAll('[role=dialog] button')).find(b => b.textContent?.trim() === label) as HTMLButtonElement
    await input.setValue(link)
    await w.get('[aria-label="发送"]').trigger('click')
    await flushPromises()
    expect(document.querySelector('[role=dialog]')?.textContent).toContain('已保存正文')
    action('关闭').click()
    await flushPromises()
    expect(input.element.value).toBe(link)
    expect(send).not.toHaveBeenCalled()
    await w.get('[aria-label="发送"]').trigger('click')
    await flushPromises()
    action(choice).click()
    await flushPromises()
    expect(send).toHaveBeenCalledTimes(1)
    const [target, draft, files] = send.mock.calls[0]!
    expect(target).toBe('r')
    expect(draft.body).toBe(choice === '发送副本' ? '[文档] 示例\n已保存正文' : link)
    expect([files ?? []].flat().map(file => file.name)).toEqual(choice === '发送副本' ? ['wao-document-v1-d1.txt'] : [])
  })

  it('只在打开提醒时读取评论，点击跳转才选择来源', async () => {
    const source = { taskId: 'task-1', subId: 'sub-1', commentId: 'comment-1', title: '测试子任务', status: '待办', text: '请验收' }
    const read = vi.spyOn(api, 'taskCommentPreview').mockResolvedValue(source)
    w = mount(TaskCommentMentionCard, { attachTo: document.body, props: { room: 'r', seq: 3, mine: false } })
    expect(read).not.toHaveBeenCalled()
    await w.get('[aria-label="预览任务评论"]').trigger('click')
    await flushPromises()
    expect(read).toHaveBeenCalledWith('r', 3, expect.any(AbortSignal))
    const dialog = document.querySelector('[role="dialog"]')!
    expect(dialog.querySelector('h3')?.textContent).toBe(source.title)
    expect(dialog.querySelector('.task-heading span')?.textContent).toBe(source.status)
    expect(dialog.querySelector('blockquote')?.textContent).toBe(source.text)
    expect(Array.from(dialog.querySelectorAll('.preview-actions button'), b => b.textContent?.trim())).toEqual(['关闭', '跳转到原评论'])
    expect(w.emitted('open')).toBeUndefined()
    Array.from(document.querySelectorAll('button')).find(button => button.textContent?.trim() === '跳转到原评论')!.click()
    await flushPromises()
    expect(w.emitted('open')).toEqual([[source]])
  })

  it('评论预览读取失败可在原位重试，权限失效不显示跳转', async () => {
    const read = vi.spyOn(api, 'taskCommentPreview').mockRejectedValueOnce(Error('timeout')).mockRejectedValueOnce({ status: 404 })
    w = mount(TaskCommentMentionCard, { attachTo: document.body, props: { room: 'r', seq: 3, mine: false } })
    await w.get('[aria-label="预览任务评论"]').trigger('click')
    await flushPromises()
    const dialog = document.querySelector('[role="dialog"]')!
    expect(dialog.querySelector('[role="alert"]')?.textContent).toContain('请重试')
    dialog.querySelector<HTMLButtonElement>('.preview-actions button:last-child')!.click()
    await flushPromises()
    expect(read).toHaveBeenCalledTimes(2)
    expect(dialog.querySelector('[role="alert"]')?.textContent).toContain('无法访问')
    expect(dialog.textContent).not.toContain('跳转到原评论')
  })

  it('原位编辑长消息，保存失败保留修改，重试沿用原消息版本', async () => {
    const conversation = page(1, 1)
    const original = Object.assign(conversation.messages[0]!, {
      senderId: 'b', revision: 3, body: '第一段\n\n第二段',
    })
    vi.spyOn(api, 'messages').mockResolvedValue(conversation)
    const change = vi.spyOn(api, 'change')
      .mockRejectedValueOnce(new Error('保存失败，请重试'))
      .mockImplementationOnce(async (_room, _message, body) => {
        conversation.messages = [{ ...original, body, revision: 4 }]
      })
    await start({ ...room, lastSeq: 1 })
    await w.get('article[data-seq="1"]').trigger('contextmenu', { clientX: 80, clientY: 120 })
    await flushPromises()
    document.querySelector<HTMLButtonElement>('[role="menuitem"][aria-label="编辑消息"]')!.click()
    await flushPromises()
    const edit = w.get('article[data-seq="1"] .im-inline-editor')
    const field = edit.get<HTMLTextAreaElement>('textarea')
    expect(field.element.value).toBe(original.body)
    expect(edit.findAll('button').find(button => button.text() === '保存')?.attributes('disabled')).toBeDefined()
    const revised = '第一段\n\n' + '长消息正文。'.repeat(90)
    await field.setValue(revised)
    await field.trigger('keydown', { key: 'Enter', ctrlKey: true })
    await flushPromises()
    expect(edit.get('[role="alert"]').text()).toContain('保存失败')
    expect(field.element.value).toBe(revised)
    await edit.findAll('button').find(button => button.text() === '保存')!.trigger('click')
    await flushPromises()
    expect(change.mock.calls.map(([, message, body]) => [message.revision, body]))
      .toEqual([[3, revised], [3, revised]])
    expect(w.find('.im-inline-editor').exists()).toBe(false)
    expect(w.get('article[data-seq="1"] .im-bubble').text()).toContain('长消息正文。')
  })
  it('给纯文字消息补日常表情时保留选区外的文字和表情标识', async () => {
    const conversation = page(1, 1)
    Object.assign(conversation.messages[0]!, { senderId: 'b', body: '前中后' })
    vi.spyOn(api, 'messages').mockResolvedValue(conversation)
    const change = vi.spyOn(api, 'change').mockResolvedValue()
    await start({ ...room, lastSeq: 1 }, document.body)
    await w.get('article[data-seq="1"]').trigger('contextmenu', { clientX: 80, clientY: 120 })
    await flushPromises()
    document.querySelector<HTMLButtonElement>('[role="menuitem"][aria-label="编辑消息"]')!.click()
    await flushPromises()
    const edit = w.get('.im-inline-editor')
    edit.get<HTMLTextAreaElement>('textarea').element.setSelectionRange(1, 2)
    await edit.get('[aria-label="编辑消息表情"]').trigger('click')
    await edit.get('[aria-label="日常表情"] [aria-label="吃饭"]').trigger('click')
    await flushPromises()
    expect(edit.get('.tiptap [data-chat-emoji="WAO_MEAL"]').text()).toBe('[吃饭]')
    await edit.findAll('button').find(button => button.text() === '保存')!.trigger('click')
    await flushPromises()
    expect(change.mock.calls[0]?.[2]).toBe('前[吃饭]后')
    expect(change.mock.calls[0]?.[4]).toContain('data-chat-emoji="WAO_MEAL"')
  })

  it.each([false, true])('编辑中粘贴、拖入和选图仅修改当前消息，失败可重试，原图保留 %s', async hasImage => {
    const conversation = page(1, 1)
    Object.assign(conversation.messages[0]!, { senderId: 'b', revision: 2 }, hasImage ? {
      fileName: '原图.png', mediaType: 'image/png', richBody: '<p>消息1<span data-chat-attachment="0"></span></p>',
    } : {})
    vi.spyOn(api, 'messages').mockResolvedValue(conversation)
    const change = vi.spyOn(api, 'change').mockRejectedValueOnce(new Error('保存失败')).mockResolvedValueOnce()
    await start({ ...room, lastSeq: 1 }, document.body)
    await w.get('article[data-seq="1"]').trigger('contextmenu', { clientX: 80, clientY: 120 })
    await flushPromises()
    document.querySelector<HTMLButtonElement>('[role="menuitem"][aria-label="编辑消息"]')!.click()
    await flushPromises()
    const edit = w.get('.im-inline-editor')
    const image = (name: string) => new File(['bytes'], name + '.png', { type: 'image/png' })
    await edit.get(hasImage ? '.tiptap' : 'textarea').trigger('paste', { clipboardData: { files: [image('粘贴')] } })
    await flushPromises()
    await edit.trigger('drop', { dataTransfer: { files: [image('拖入')] } })
    await flushPromises()
    const picker = edit.get('input[type=file]')
    Object.defineProperty(picker.element, 'files', { value: [image('选择')] })
    await picker.trigger('change')
    await flushPromises()
    expect(edit.findAll('.im-image-chip')).toHaveLength(hasImage ? 4 : 3)
    expect(edit.findAll('.im-draft-media-card')).toHaveLength(hasImage ? 4 : 3)
    const save = edit.findAll('button').find(button => button.text() === '保存')!
    await save.trigger('click')
    await flushPromises()
    expect(edit.get('[role=alert]').text()).toContain('保存失败')
    await save.trigger('click')
    await flushPromises()
    expect(change).toHaveBeenCalledTimes(2)
    for (const [, m, text, recall, html, files] of change.mock.calls) {
      expect(m.revision).toBe(2)
      expect(text).toContain('消息1')
      expect(recall).toBe(false)
      expect(files?.map(f => f.name)).toEqual(['粘贴.png', '拖入.png', '选择.png'])
      expect(html).not.toContain('attachment-key')
      expect(html?.match(/data-chat-attachment="\d+"/g)?.sort()).toEqual(
        (hasImage ? [0,1,2,3] : [0,1,2]).map(i => 'data-chat-attachment="' + i + '"'))
    }
    expect(w.find('.im-inline-editor').exists()).toBe(false)
  })
  it('旧草稿缺少原图时自动保留原图，不丢失文字或原图', async () => {
    const conversation = page(1, 1)
    Object.assign(conversation.messages[0]!, { senderId: 'b', revision: 1, fileName: '原图.png', mediaType: 'image/png',
      richBody: '<p>消息1<span data-chat-attachment="0"></span></p>' })
    vi.spyOn(api, 'messages').mockResolvedValue(conversation)
    const change = vi.spyOn(api, 'change').mockResolvedValue()
    sessionStorage.setItem('wao.im.draft.b.r.0.edit.1', JSON.stringify({ revision: 1, text: '新内容' }))
    await start({ ...room, lastSeq: 1 }, document.body)
    await w.get('article[data-seq="1"]').trigger('contextmenu', { clientX: 80, clientY: 120 })
    await flushPromises()
    document.querySelector<HTMLButtonElement>('[role="menuitem"][aria-label="编辑消息"]')!.click()
    await flushPromises()
    const edit = w.get('.im-inline-editor')
    expect(edit.text()).not.toContain('编辑时需保留原图')
    await edit.findAll('button').find(button => button.text() === '保存')!.trigger('click')
    await flushPromises()
    expect(change.mock.calls[0]?.[2]).toBe('新内容\n[图片 #1]')
    expect(change.mock.calls[0]?.[4]).toContain('data-chat-attachment="0"')
    expect(change.mock.calls[0]?.[6]).toEqual([])
  })
  it('原图支持点击 × 删除并换图、仅删原图、纯图保存、全空拦阻与取消回滚', async () => {
    const conversation = page(1, 1)
    Object.assign(conversation.messages[0]!, {
      senderId: 'b',
      revision: 1,
      fileName: '原图.png',
      mediaType: 'image/png',
      nextAttachmentIdx: 1,
      richBody: '<p>消息1<span data-chat-attachment="0"></span></p>',
    })
    vi.spyOn(api, 'messages').mockResolvedValue(conversation)
    const change = vi.spyOn(api, 'change').mockResolvedValue()
    const openEditor = async () => {
      await w.get('article[data-seq="1"]').trigger('contextmenu', { clientX: 80, clientY: 120 })
      await flushPromises()
      document.querySelector<HTMLButtonElement>('[role="menuitem"][aria-label="编辑消息"]')!.click()
      await flushPromises()
      return w.get('.im-inline-editor')
    }
    const saveButton = (edit: ReturnType<typeof w.get>) => edit.findAll('button').find(button => button.text() === '保存')!

    // 1. 删除原图 + 上传新图（换图）且清空文字：无红条、编号单调递增为 1
    await start({ ...room, lastSeq: 1 }, document.body)
    let edit = await openEditor()
    expect(edit.find('.im-draft-media-card[data-draft-media-id="saved:0"] .im-draft-media-remove').exists()).toBe(true)
    await edit.get('.im-draft-media-card[data-draft-media-id="saved:0"] .im-draft-media-remove').trigger('click')
    await flushPromises()
    expect(edit.text()).not.toContain('编辑时需保留原图')
    const picker = edit.get('input[type=file]')
    const replacement = new File(['new-bytes'], '新图.png', { type: 'image/png' })
    Object.defineProperty(picker.element, 'files', { value: [replacement], configurable: true })
    await picker.trigger('change')
    await flushPromises()
    expect(saveButton(edit).attributes('disabled')).toBeUndefined()
    await saveButton(edit).trigger('click')
    await flushPromises()
    expect(change).toHaveBeenCalledTimes(1)
    expect(change.mock.calls[0]?.[4]).toContain('data-chat-attachment="1"')
    expect(change.mock.calls[0]?.[4]).not.toContain('data-chat-attachment="0"')
    expect(change.mock.calls[0]?.[5]?.map(file => file.name)).toEqual(['新图.png'])
    expect(change.mock.calls[0]?.[6]).toEqual([0])

    // 2. 仅删原图、保留文字走 PATCH；文字和图片全删空则置灰并提示
    w.unmount()
    change.mockClear()
    Object.assign(conversation.messages[0]!, {
      revision: 2,
      body: '保留文字',
      fileName: '原图.png',
      mediaType: 'image/png',
      nextAttachmentIdx: 1,
      richBody: '<p>保留文字<span data-chat-attachment="0"></span></p>',
    })
    await start({ ...room, lastSeq: 1 }, document.body)
    edit = await openEditor()
    await edit.get('.im-draft-media-card[data-draft-media-id="saved:0"] .im-draft-media-remove').trigger('click')
    await flushPromises()
    expect(saveButton(edit).attributes('disabled')).toBeUndefined()
    await edit.findAll('button').find(button => button.text() === '取消')!.trigger('click')
    await flushPromises()
    expect(change).not.toHaveBeenCalled()

    edit = await openEditor()
    await edit.get('.im-draft-media-card[data-draft-media-id="saved:0"] .im-draft-media-remove').trigger('click')
    await flushPromises()
    await saveButton(edit).trigger('click')
    await flushPromises()
    expect(change.mock.calls[0]?.[2]).toBe('保留文字')
    expect(change.mock.calls[0]?.[5]).toEqual([])
    expect(change.mock.calls[0]?.[6]).toEqual([0])
  })
  it('无 richBody 的纯图消息也支持行内编辑并替换图片，全空时阻止保存', async () => {
    const conversation = page(1, 1)
    Object.assign(conversation.messages[0]!, {
      senderId: 'b',
      revision: 0,
      body: '',
      richBody: null,
      fileName: 'ios.png',
      mediaType: 'image/png',
      nextAttachmentIdx: 1,
    })
    vi.spyOn(api, 'messages').mockResolvedValue(conversation)
    const change = vi.spyOn(api, 'change').mockResolvedValue()
    await start({ ...room, lastSeq: 1 }, document.body)
    await w.get('article[data-seq="1"]').trigger('contextmenu', { clientX: 80, clientY: 120 })
    await flushPromises()
    const menuItem = document.querySelector<HTMLButtonElement>('[role="menuitem"][aria-label="编辑消息"]')
    expect(menuItem).not.toBeNull()
    menuItem!.click()
    await flushPromises()
    const edit = w.get('.im-inline-editor')
    const save = edit.findAll('button').find(button => button.text() === '保存')!
    await edit.get('.im-draft-media-card[data-draft-media-id="saved:0"] .im-draft-media-remove').trigger('click')
    await flushPromises()
    expect(save.attributes('disabled')).toBeDefined()
    expect(edit.get('[role="alert"]').text()).toContain('消息不能为空')
    const picker = edit.get('input[type=file]')
    const file = new File(['img'], '替换.png', { type: 'image/png' })
    Object.defineProperty(picker.element, 'files', { value: [file], configurable: true })
    await picker.trigger('change')
    await flushPromises()
    expect(save.attributes('disabled')).toBeUndefined()
    await save.trigger('click')
    await flushPromises()
    expect(change).toHaveBeenCalledTimes(1)
    expect(change.mock.calls[0]?.[2]).toBe('')
    expect(change.mock.calls[0]?.[4]).toContain('data-chat-attachment="1"')
    expect(change.mock.calls[0]?.[5]?.map(f => f.name)).toEqual(['替换.png'])
    expect(change.mock.calls[0]?.[6]).toEqual([0])
  })
  it('满 20 张原图时删 1 张再换 1 张不受数量上限误拦', async () => {
    const conversation = page(1, 1)
    const html = Array.from({ length: 20 }, (_, i) => `<span data-chat-attachment="${i}"></span>`).join('')
    Object.assign(conversation.messages[0]!, {
      senderId: 'b',
      revision: 0,
      body: '满图',
      fileName: '0.png',
      mediaType: 'image/png',
      nextAttachmentIdx: 20,
      richBody: `<p>满图${html}</p>`,
    })
    conversation.attachments = Array.from({ length: 19 }, (_, i) => ({
      seq: 1,
      idx: i + 1,
      fileName: `${i + 1}.png`,
      mediaType: 'image/png',
    }))
    vi.spyOn(api, 'messages').mockResolvedValue(conversation)
    const change = vi.spyOn(api, 'change').mockResolvedValue()
    await start({ ...room, lastSeq: 1 }, document.body)
    await w.get('article[data-seq="1"]').trigger('contextmenu', { clientX: 80, clientY: 120 })
    await flushPromises()
    document.querySelector<HTMLButtonElement>('[role="menuitem"][aria-label="编辑消息"]')!.click()
    await flushPromises()
    const edit = w.get('.im-inline-editor')
    await edit.get('.im-draft-media-card[data-draft-media-id="saved:0"] .im-draft-media-remove').trigger('click')
    await flushPromises()
    const picker = edit.get('input[type=file]')
    Object.defineProperty(picker.element, 'files', { value: [new File(['x'], '20.png', { type: 'image/png' })], configurable: true })
    await picker.trigger('change')
    await flushPromises()
    expect(edit.find('[role="alert"]').exists() ? edit.get('[role="alert"]').text() : '').not.toContain('最多添加 20 个附件')
    await edit.findAll('button').find(button => button.text() === '保存')!.trigger('click')
    await flushPromises()
    expect(change).toHaveBeenCalledTimes(1)
    expect(change.mock.calls[0]?.[4]).toContain('data-chat-attachment="20"')
    expect(change.mock.calls[0]?.[6]).toEqual([0])
  })
  it('重新打开编辑能找回草稿，原消息版本变化后保留草稿并禁止覆盖', async () => {
    const conversation = page(1, 1)
    const original = Object.assign(conversation.messages[0]!, { senderId: 'b', revision: 1 })
    vi.spyOn(api, 'messages').mockResolvedValue(conversation)
    const change = vi.spyOn(api, 'change')
    const openEditor = async () => {
      await w.get('article[data-seq="1"]').trigger('contextmenu', { clientX: 80, clientY: 120 })
      await flushPromises()
      document.querySelector<HTMLButtonElement>('[role="menuitem"][aria-label="编辑消息"]')!.click()
      await flushPromises()
      return w.get('article[data-seq="1"] .im-inline-editor')
    }
    await start({ ...room, lastSeq: 1 })
    const first = await openEditor()
    await first.get('textarea').setValue('尚未保存的编辑')
    w.unmount()
    conversation.messages = [{ ...original, revision: 2, body: '另一端保存的内容' }]
    await start({ ...room, lastSeq: 1 })
    const restored = await openEditor()
    expect(restored.get<HTMLTextAreaElement>('textarea').element.value).toBe('尚未保存的编辑')
    expect(restored.get('[role="alert"]').text()).toContain('这条消息已更新')
    await restored.get('textarea').trigger('keydown', { key: 'Enter', metaKey: true })
    expect(change).not.toHaveBeenCalled()
    await restored.get('textarea').trigger('keydown', { key: 'Escape' })
    expect(w.get('article[data-seq="1"] .im-bubble').text()).toContain('另一端保存的内容')
  })
  it.each([['GIF / MP4 录屏', 'gif'], ['滚动截图', 'scroll'], ['提取文字', 'ocr']])('剪刀菜单进入%s并保留草稿', async (label, mode) => {
    vi.spyOn(api, 'messages').mockResolvedValue(page(1, 0))
    const send = vi.spyOn(api, 'send')
    const capture = vi.fn().mockResolvedValue(mode === 'gif' ? new File(['GIF89a'], '测试.gif', { type: 'image/gif' }) : null)
    vi.stubGlobal('waoCaptureChat', capture)
    await start(room, document.body)
    await w.get('[aria-label="更多截图方式"]').trigger('click')
    await flushPromises()
    const items = Array.from(document.querySelectorAll<HTMLButtonElement>('.im-capture-menu button'))
    expect(items.map(item => item.textContent?.trim())).toEqual(['提取文字', '滚动截图', 'GIF / MP4 录屏', '截图'])
    items.find(item => item.textContent?.trim() === label)!.click()
    await flushPromises()
    expect(capture).toHaveBeenCalledWith(expect.any(String), mode, expect.any(Function))
    expect(document.querySelector('.im-capture-menu')).toBeNull()
    if (mode === 'gif') expect(w.find('img[alt="测试.gif"]').exists()).toBe(true)
    expect(send).not.toHaveBeenCalled()
  })
  it('录屏被拒后可直达系统设置并原地重试，保留聊天草稿', async () => {
    vi.spyOn(api, 'messages').mockResolvedValue(page(1, 0))
    const open = vi.fn().mockResolvedValue(undefined)
    const capture = vi.fn().mockRejectedValueOnce(new Error('SCREEN_PERMISSION_REQUIRED:在屏幕与系统音频录制中打开 WAO Mac'))
      .mockResolvedValueOnce(null)
    vi.stubGlobal('waoCaptureChat', capture)
    vi.stubGlobal('waoOpenCaptureSettings', open)
    await start()
    await w.get('button[aria-label="截图"]').trigger('click')
    await flushPromises()
    const alert = w.get('.im-capture-help')
    expect(alert.text()).toContain('屏幕与系统音频录制')
    expect(alert.text()).not.toContain('SCREEN_PERMISSION_REQUIRED')
    await alert.findAll('button')[0]!.trigger('click')
    expect(open).toHaveBeenCalledOnce()
    await alert.findAll('button')[1]!.trigger('click')
    await flushPromises()
    expect(capture).toHaveBeenCalledTimes(2)
    expect(w.find('.im-capture-help').exists()).toBe(false)
  })

  it('独立聊天走原生框选，确认后图片进入草稿并等待手动发送', async () => {
    vi.spyOn(api, 'messages').mockResolvedValue(page(1, 0))
    const send = vi.spyOn(api, 'send').mockResolvedValue(1)
    const result = defer<File | null>()
    const capture = vi.fn().mockReturnValueOnce(result.promise).mockResolvedValueOnce(null)
    vi.stubGlobal('waoCaptureChat', capture)
    await start()
    const scissors = w.get('button[aria-label="截图"]')
    await scissors.trigger('click')
    expect(scissors.attributes('disabled')).toBeDefined()
    expect(capture).toHaveBeenCalledTimes(1)
    result.resolve(new File(['image'], '聊天截图.png', { type: 'image/png' }))
    await flushPromises()
    expect(w.find('img[alt="聊天截图.png"]').exists()).toBe(true)
    expect(send).not.toHaveBeenCalled()
    await scissors.trigger('click')
    await flushPromises()
    expect(w.findAll('img[alt="聊天截图.png"]')).toHaveLength(1)
    expect(scissors.attributes('disabled')).toBeUndefined()
  })

  it.each([[20, 1, '20 个附件'], [3, 20 * 1024 * 1024, '60 MB']] as const)(
    '以插入时的草稿容量拒收，清理后可重试且只加入一次（%i 个附件）', async (count, size, reason) => {
      vi.spyOn(api, 'messages').mockResolvedValue(page(1, 0))
      const result = defer<File | null>()
      const capture = vi.fn().mockReturnValue(result.promise)
      vi.stubGlobal('waoCaptureChat', capture)
      await start()
      await w.get('button[aria-label="截图"]').trigger('click')
      await flushPromises()
      const accept = capture.mock.calls[0]![2] as (file: File) => string
      const files = Array.from({ length: count }, (_, i) => {
        const f = new File(['x'], i + '.txt', { type: 'text/plain' })
        Object.defineProperty(f, 'size', { value: size })
        return f
      })
      const drop = new Event('drop', { cancelable: true, bubbles: true })
      Object.defineProperty(drop, 'dataTransfer', { value: { files } })
      w.get('.im-compose').element.dispatchEvent(drop)
      await flushPromises()
      const gif = new File(['GIF89a'], '重试.gif', { type: 'image/gif' })
      expect(accept(gif)).toContain(reason)
      expect(w.find('img[alt="重试.gif"]').exists()).toBe(false)
      await w.get('.im-draft-file .im-remove-image').trigger('click')
      expect(accept(gif)).toBe('')
      expect(accept(gif)).toBe('')
      result.resolve(null)
      await flushPromises()
      expect(w.findAll('img[alt="重试.gif"]')).toHaveLength(1)
    },
  )

  it('切换会话后拒收动图，让原预览保留可保存的结果', async () => {
    vi.spyOn(api, 'messages').mockResolvedValue(page(1, 0))
    const result = defer<File | null>()
    const capture = vi.fn().mockReturnValue(result.promise)
    vi.stubGlobal('waoCaptureChat', capture)
    await start()
    await w.get('button[aria-label="截图"]').trigger('click')
    await flushPromises()
    await w.setProps({ room: { ...room, id: 'next' } })
    const accept = capture.mock.calls[0]![2] as (file: File) => string
    expect(accept(new File(['GIF89a'], '旧.gif', { type: 'image/gif' }))).toContain('会话已切换')
    result.resolve(null)
    await flushPromises()
    expect(w.find('img[alt="旧.gif"]').exists()).toBe(false)
  })

  it('会话变化后丢弃仍在等待的截图结果', async () => {
    vi.spyOn(api, 'messages').mockResolvedValue(page(1, 0))
    const result = defer<File | null>()
    vi.stubGlobal('waoCaptureChat', vi.fn().mockReturnValue(result.promise))
    await start()
    await w.get('button[aria-label="截图"]').trigger('click')
    await w.setProps({ room: { ...room, id: 'next' } })
    result.resolve(new File(['image'], '旧会话截图.png', { type: 'image/png' }))
    await flushPromises()
    expect(w.find('img[alt="旧会话截图.png"]').exists()).toBe(false)
  })

  it('附件无法写入本机时阻止刷新，并保留尚未发送的附件', async () => {
    vi.stubGlobal('indexedDB', undefined)
    vi.spyOn(api, 'messages').mockResolvedValue(page(1, 0))
    await start()
    const drop = new Event('drop', { cancelable: true, bubbles: true })
    Object.defineProperty(drop, 'dataTransfer', { value: { files: [new File(['draft'], '草稿.txt', { type: 'text/plain' })] } })
    w.get('.im-compose').element.dispatchEvent(drop)
    await flushPromises()
    expect(w.get('[aria-label="待发送附件"]').text()).toContain('草稿.txt')
    const prepare = createWorkspaceReloader({ flush: async () => true, member: () => 'b', saveOnly: true })
    expect(await prepare()).toBe(false)
    expect(w.get('[aria-label="待发送附件"]').text()).toContain('草稿.txt')
  })
  it('文件静默上传，失败后用同一个发送编号重试', async () => {
    vi.spyOn(api, 'messages').mockResolvedValue(page(1, 0))
    const pending = defer<void>()
    const send = vi.spyOn(api, 'send').mockImplementationOnce(async () => {
      await pending.promise
      throw new Error('网络中断')
    }).mockResolvedValueOnce(1)
    await start()
    const file = new File(['文件内容'], '对账.md', { type: 'text/markdown' })
    const drop = new Event('drop', { cancelable: true, bubbles: true })
    Object.defineProperty(drop, 'dataTransfer', { value: { files: [file] } })
    w.get('.im-compose').element.dispatchEvent(drop)
    await flushPromises()
    await w.get('[aria-label="预览待发送文件 对账.md"]').trigger('click')
    await vi.waitFor(() => expect(document.querySelector('[role="dialog"] article')?.textContent?.trim()).toBe('文件内容'))
    document.querySelector<HTMLButtonElement>('[aria-label="关闭对账.md"]')!.click()
    await flushPromises()

    await w.get('[aria-label="发送"]').trigger('click')
    const uploading = w.get('[data-outgoing="sending"]')
    expect(uploading.text()).toContain('对账.md')
    expect(uploading.find('progress, [role="status"]').exists()).toBe(false)
    pending.resolve()
    await flushPromises()
    expect(w.text()).toContain('发送失败 · 网络中断')
    const retry = w.findAll('button').find(button => button.text() === '重试发送')!
    await retry.trigger('click')
    await flushPromises()
    expect(send.mock.calls[1]?.[1].nonce).toBe(send.mock.calls[0]?.[1].nonce)
    expect(send.mock.calls[1]?.[2]).toEqual([file])
  })

  it.each(['b', 'other'])('发送方和接收方都能从消息预览同一个 Markdown 附件，身份 %s', async sender => {
    const conversation = page(1, 1)
    Object.assign(conversation.messages[0]!, { senderId: sender, fileName: '对账.md', mediaType: 'application/octet-stream' })
    vi.spyOn(api, 'messages').mockResolvedValue(conversation)
    const readFile = vi.spyOn(api, 'readConversationFile').mockResolvedValue(new Blob(['# 对账结果']))
    await start({ ...room, lastSeq: 1 })
    const fileUrl = '/api/conversations/r/files/1'
    expect(w.get('a[aria-label="下载 对账.md"]').attributes('href')).toBe(fileUrl)
    await w.get('button[aria-label="预览 对账.md"]').trigger('click')
    await vi.waitFor(() => expect(document.querySelector('[role="dialog"] h1')?.textContent).toBe('对账结果'))
    expect(readFile).toHaveBeenCalledWith(fileUrl, expect.any(AbortSignal))
  })

  it.each(['b', 'other'])('HTML 附件以隔离网页打开，可显式交互、查看源码及保存原件，身份 %s', async sender => {
    const conversation = page(1, 1)
    Object.assign(conversation.messages[0]!, { senderId: sender, fileName: '交流资料.HTML', mediaType: 'application/octet-stream' })
    vi.spyOn(api, 'messages').mockResolvedValue(conversation)
    const source = '<h1>会议</h1><script>window.test = true</script>'
    vi.spyOn(api, 'readConversationFile').mockResolvedValue(new Blob([source]))
    const saveFile = vi.fn(async () => true)
    vi.stubGlobal('waoSaveChatFile', saveFile)
    await start({ ...room, lastSeq: 1 })
    await w.get('button[aria-label="预览 交流资料.HTML"]').trigger('click')
    const frame = () => document.querySelector<HTMLIFrameElement>('[role="dialog"] iframe')
    await vi.waitFor(() => expect(frame()?.getAttribute('sandbox')).toBe(''))
    expect(frame()?.srcdoc).toContain("script-src 'none'")
    expect(frame()?.srcdoc).toContain(source)
    const click = (label: string) => Array.from(document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button'))
      .find(btn => btn.textContent?.trim() === label)!.click()
    click('启用交互')
    await flushPromises()
    expect(frame()?.getAttribute('sandbox')).toBe('allow-scripts')
    expect(frame()?.srcdoc).toContain("default-src 'none'")
    click('源码')
    await flushPromises()
    expect(frame()).toBeNull()
    expect(document.querySelector('[role="dialog"] pre')?.textContent).toBe(source)
    click('下载原文件')
    expect(saveFile).toHaveBeenCalledExactlyOnceWith('/api/conversations/r/files/1', '交流资料.HTML')
  })

  it('浏览器下载 HTML 附件时重新鉴权，保留原始字节与文件名', async () => {
    const conversation = page(1, 1)
    conversation.attachments = [{ seq: 1, idx: 1, fileName: '交流资料.htm', mediaType: 'application/octet-stream' }]
    vi.spyOn(api, 'messages').mockResolvedValue(conversation)
    const bytes = new Uint8Array([0xef, 0xbb, 0xbf, 60, 104, 49, 62])
    const read = vi.spyOn(api, 'readConversationFile').mockResolvedValue(new Blob([bytes]))
    const create = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:download')
    const download = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      expect(this.download).toBe('交流资料.htm')
      expect(this.href).toBe('blob:download')
    })
    await start({ ...room, lastSeq: 1 })
    const button = w.get('button[aria-label="下载 交流资料.htm"]')
    await button.trigger('click')
    await flushPromises()
    expect(read).toHaveBeenCalledWith('/api/conversations/r/files/1/1', expect.any(AbortSignal))
    expect(download).toHaveBeenCalledOnce()
    const file = create.mock.calls[create.mock.calls.length - 1]![0] as Blob
    expect(file.type).toBe('application/octet-stream')
    expect(new Uint8Array(await file.arrayBuffer())).toEqual(bytes)
    read.mockRejectedValueOnce(new Error('已撤回'))
    await button.trigger('click')
    await flushPromises()
    expect(download).toHaveBeenCalledOnce()
  })

  it('桌面文件卡片使用原生保存，并避免重复打开保存对话框', async () => {
    const completion = defer<boolean>()
    const saveFile = vi.fn(() => completion.promise)
    vi.stubGlobal('waoSaveChatFile', saveFile)
    const conversation = page(1, 1)
    Object.assign(conversation.messages[0]!, { fileName: '报告.pdf', mediaType: 'application/octet-stream' })
    vi.spyOn(api, 'messages').mockResolvedValue(conversation)
    await start({ ...room, lastSeq: 1 })
    const download = w.get('button[aria-label="下载 报告.pdf"]')
    await download.trigger('click')
    await download.trigger('click')
    expect(saveFile).toHaveBeenCalledExactlyOnceWith('/api/conversations/r/files/1', '报告.pdf')
    completion.resolve(false)
    await flushPromises()
    expect(download.attributes('disabled')).toBeUndefined()
  })

  it('输入 @ 显示会话成员，Enter 选中候选人且不发送', async () => {
    vi.spyOn(api, 'messages').mockResolvedValue(page(1, 0))
    const send = vi.spyOn(api, 'send').mockResolvedValue(1)
    await start()
    await w.setProps({
      people: [
        { roomId: 'r', memberId: 'b', name: '我', joinedSeq: 0, readSeq: 0 },
        { roomId: 'r', memberId: 'other', name: '小李', joinedSeq: 0, readSeq: 0 },
      ],
    })
    const textarea = w.get<HTMLTextAreaElement>('[aria-label="发送消息"]')
    await textarea.setValue('邮件 x@y')
    expect(w.find('[role="listbox"]').exists()).toBe(false)
    await textarea.setValue('你好@小')
    expect(w.get('[role="listbox"]').text()).toBe('小李')
    await textarea.trigger('keydown', { key: 'Enter' })
    expect(textarea.element.value).toBe('你好@小李 ')
    expect(w.find('[role="listbox"]').exists()).toBe(false)
    expect(send).not.toHaveBeenCalled()
  })

  it('富文本里的 @ 可选人并保留前面的正文', async () => {
    vi.spyOn(api, 'messages').mockResolvedValue(page(1, 0))
    await start()
    await w.setProps({
      people: [{ roomId: 'r', memberId: 'other', name: '小李', joinedSeq: 0, readSeq: 0 }],
    })
    await w.get('button[aria-label="文本格式"]').trigger('click')
    await flushPromises()
    const richEditor = w.getComponent(ChatRichEditor)
    richEditor.vm.insert('前文 @小')
    await flushPromises()
    await w.get('[role="option"]').trigger('click')
    expect(w.get('[contenteditable="true"]').text()).toContain('前文 @小李')
    expect(w.find('[role="listbox"]').exists()).toBe(false)
  })

  it('初次打开和重新显示会话时直接聚焦正文', async () => {
    vi.spyOn(api, 'messages').mockResolvedValue(page(1, 0))
    await start(room, document.body)
    const input = w.get('[aria-label="发送消息"]').element
    expect(document.activeElement).toBe(input)
    await w.setProps({ visible: false })
    const outside = document.createElement('button')
    document.body.append(outside)
    outside.focus()
    expect(document.activeElement).toBe(outside)
    await w.setProps({ visible: true })
    await flushPromises()
    expect(document.activeElement).toBe(input)
  })

  it('展开时保留草稿，选择表情后关闭面板并可继续输入', async () => {
    vi.spyOn(api, 'messages').mockResolvedValue(page(1, 0))
    await start(room, document.body)
    const input = w.get<HTMLTextAreaElement>('[aria-label="发送消息"]')
    await input.setValue('前后')
    input.element.setSelectionRange(1, 1)
    await w.get('button[aria-label="展开编辑器"]').trigger('click')
    expect(w.get('.im-thread').classes()).toContain('im-writing-expanded')
    const emoji = w.get('button[aria-label="表情"]')
    await emoji.trigger('click')
    const picker = w.get('[role="dialog"][aria-label="选择表情"]')
    await picker.get('input[type="search"]').setValue('呲牙')
    await picker.get('button[aria-label="呲牙"]').trigger('click')
    expect(emoji.attributes('aria-expanded')).toBe('false')
    expect(w.find('[role="dialog"][aria-label="选择表情"]').exists()).toBe(false)
    const rich = w.get('[contenteditable="true"]')
    expect(rich.text()).toBe('前😁后')
    await vi.waitFor(() => expect(document.activeElement).toBe(rich.element))
    await w.get('button[aria-label="收起编辑器"]').trigger('click')
    expect(w.get('.im-thread').classes()).not.toContain('im-writing-expanded')
    expect(rich.text()).toBe('前😁后')
  })

  it('通过发送选项加急只通知显式选择的群成员', async () => {
    vi.spyOn(api, 'messages').mockResolvedValue(page(1, 0))
    const send = vi.spyOn(api, 'send').mockResolvedValue(1)
    await start({ ...room, direct: false })
    await w.setProps({
      people: ['b', 'a', 'c'].map(memberId => ({ roomId: 'r', memberId, name: memberId, joinedSeq: 0, readSeq: 0 })),
    })
    await w.get('[aria-label="发送消息"]').setValue('需要现在处理')
    await w.get('[aria-label="发送选项"]').trigger('click')
    await flushPromises()
    Array.from(document.querySelectorAll('button')).find(button => button.textContent?.trim() === '加急通知')!.click()
    await flushPromises()
    const dialog = document.querySelector('[aria-label="发送加急通知"]')!
    expect(dialog.querySelector('.im-urgent-body')).not.toBeNull()
    expect(dialog.querySelector('.im-urgent-actions')).not.toBeNull()
    const submit = Array.from(dialog.querySelectorAll('button')).find(button => button.textContent?.trim() === '加急发送')!
    expect(submit.disabled).toBe(true)
    const checkboxes = dialog.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')
    expect(checkboxes).toHaveLength(2)
    const toggleAll = dialog.querySelector<HTMLButtonElement>('.im-urgent-toggle')!
    expect(toggleAll.textContent?.trim()).toBe('全选')
    toggleAll.click()
    await flushPromises()
    expect(toggleAll.textContent?.trim()).toBe('取消全选')
    expect(Array.from(checkboxes).every(input => input.checked)).toBe(true)
    toggleAll.click()
    await flushPromises()
    expect(Array.from(checkboxes).every(input => !input.checked)).toBe(true)
    checkboxes[1]!.click()
    await flushPromises()
    submit.click()
    await flushPromises()
    expect(send.mock.calls[0]![1]).toMatchObject({ body: '需要现在处理', urgentRecipients: ['c'] })
    expect(w.get('[data-outgoing] .im-urgent-label').text()).toBe('加急')
  })

  it('群主可任免管理员，管理员有成员管理入口，普通成员只读', async () => {
    vi.spyOn(api, 'messages').mockResolvedValue(page(1, 0))
    const setAdmin = vi.spyOn(api, 'setGroupAdmin').mockResolvedValue()
    const people = ['b', 'other'].map(id => ({
      roomId: room.id, memberId: id, name: id, joinedSeq: 0, readSeq: 0, groupAdmin: false,
    }))
    await start({ ...room, direct: false, ownerId: 'b' })
    await w.setProps({ people })
    await w.get('[aria-label="会话设置"]').trigger('click')
    await w.findAll('button').find(button => button.text() === '设置群管理员')!.trigger('click')
    const assign = Array.from(document.querySelectorAll('button')).find(button => button.textContent.trim() === '设为管理员')
    expect(assign).toBeDefined()
    assign!.click()
    await flushPromises()
    expect(setAdmin).toHaveBeenCalledWith(room.id, 'other', true)
    await w.setProps({ room: { ...room, direct: false }, people: [{ ...people[0]!, groupAdmin: true }, people[1]!] })
    expect(w.text()).not.toContain('设置群管理员')
    expect(w.find('[aria-label="添加群成员"]').exists()).toBe(true)
    expect(w.text()).toContain('编辑群信息')
    await w.setProps({ people })
    expect(w.find('[aria-label="添加群成员"]').exists()).toBe(false)
    expect(w.text()).toContain('查看群信息')
  })
  it('群机器人卡片显示标题与详情链接，已有文字通知沿用文字气泡', async () => {
    const sample = page(1, 2)
    for (const message of sample.messages) message.senderId = 'bot:test'
    sample.messages[1]!.richBody = '<p><strong>WAO 更新</strong></p><p><a href="https://example.org/pull/12">查看 PR</a></p>'
    vi.spyOn(api, 'messages').mockResolvedValue(sample)
    await start({ ...room, direct: false, lastSeq: 2 })
    expect(w.findAll('.im-bot-card')).toHaveLength(1)
    expect(w.get('.im-bot-card strong').text()).toBe('WAO 更新')
    expect(w.get('.im-bot-card a').attributes('href')).toBe('https://example.org/pull/12')
    expect(w.get('[data-seq="1"] .im-body').text()).toBe('消息1')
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
    expect(w.get('[data-outgoing="sending"] [role="status"]').attributes('aria-label')).toBe('发送中')
    expect(w.get('[data-outgoing="queued"] [role="status"]').attributes('aria-label')).toBe('等待发送')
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
  it('新消息正文不等旧请求返回，迟到的旧页面不会覆盖新消息', async () => {
    const oldPage = defer<api.Page>()
    const fetchMessages = vi.spyOn(api, 'messages')
      .mockReturnValueOnce(oldPage.promise)
      .mockResolvedValue(page(1, 2))
    await start({ ...room, lastSeq: 1 })
    await w.setProps({ room: { ...room, lastSeq: 2, unread: 1 } })
    await flushPromises()
    expect(fetchMessages).toHaveBeenCalledTimes(2)
    expect(w.get('[data-seq="2"] .im-body').text()).toBe('消息2')
    oldPage.resolve(page(1, 1))
    await flushPromises()
    expect(w.get('[data-seq="2"] .im-body').text()).toBe('消息2')
  })
  it('列表先看到新序号、正文仍是旧页时，半秒后补读消息', async () => {
    const fetchMessages = vi.spyOn(api, 'messages')
      .mockResolvedValueOnce(page(1, 1))
      .mockResolvedValueOnce(page(1, 1))
      .mockResolvedValue(page(1, 2))
    await start({ ...room, lastSeq: 1 })
    await w.setProps({ room: { ...room, lastSeq: 2, unread: 1 } })
    await flushPromises()
    expect(fetchMessages).toHaveBeenCalledTimes(2)
    expect(w.text()).toContain('同步 1 条未读消息')
    await vi.waitFor(() => expect(w.get('[data-seq="2"] .im-body').text()).toBe('消息2'), {
      timeout: 1500,
    })
    expect(fetchMessages).toHaveBeenCalledTimes(3)
    expect(w.text()).not.toContain('同步 1 条未读消息')
  })
  it('上翻后发送立即回到底部，回执到达时尊重发送后的再次上翻', async () => {
    const ack = defer<number>()
    const messages = vi.spyOn(api, 'messages').mockResolvedValue(page(1, 20))
    const send = vi.spyOn(api, 'send').mockReturnValue(ack.promise)
    await start({ ...room, lastSeq: 20, readSeq: 20 })
    const log = w.get<HTMLElement>('[role="log"]')
    let top = 120
    Object.defineProperties(log.element, {
      scrollHeight: { get: () => log.find('article.own').exists() ? 1400 : 1000 },
      clientHeight: { value: 200 },
      scrollTop: {
        get: () => top,
        set: (value: number) => { top = Math.min(value, log.element.scrollHeight - 200) },
      },
    })
    await log.trigger('scroll')
    expect(w.text()).toContain('回到最新')
    const input = w.get('[aria-label="发送消息"]')
    await input.setValue('我的新消息')
    await input.trigger('keydown', { key: 'Enter' })
    await flushPromises()
    expect(top).toBe(1200)
    expect(w.text()).not.toContain('回到最新')

    top = 350
    await log.trigger('scroll')
    const delivered = page(1, 21)
    Object.assign(delivered.messages[20]!, { senderId: 'b', nonce: send.mock.calls[0]![1].nonce })
    messages.mockResolvedValue(delivered)
    ack.resolve(21)
    await w.setProps({ room: { ...room, lastSeq: 21, readSeq: 21 } })
    await flushPromises()
    expect(w.find('[data-seq="21"]').exists()).toBe(true)
    expect(top).toBe(350)
  })

  it('历史分页中发消息直接加载最新页，不用逐页继续阅读', async () => {
    const messages = vi.spyOn(api, 'messages')
      .mockResolvedValueOnce(page(1, 20))
      .mockResolvedValueOnce(page(21, 80))
      .mockResolvedValue(page(91, 150))
    vi.spyOn(api, 'send').mockReturnValue(defer<number>().promise)
    await start({ ...room, lastSeq: 20, readSeq: 20 })
    const log = w.get('[role="log"]')
    Object.defineProperties(log.element, {
      scrollHeight: { value: 1000 },
      clientHeight: { value: 200 },
      scrollTop: { value: 100, writable: true },
    })
    await log.trigger('scroll')
    await w.setProps({ room: { ...room, lastSeq: 150, readSeq: 20 } })
    await flushPromises()
    expect(w.text()).toContain('继续阅读后续消息')
    await w.get('[aria-label="发送消息"]').setValue('最新一条')
    await w.get('[aria-label="发送"]').trigger('click')
    await flushPromises()
    expect(messages).toHaveBeenLastCalledWith('r')
    expect(w.find('[data-seq="150"]').exists()).toBe(true)
    expect(w.text()).not.toContain('继续阅读后续消息')
    expect(w.text()).not.toContain('回到最新')
  })

  it('发送确认与正文拉取之间不显示继续阅读按钮，原气泡保留', async () => {
    const updated = defer<api.Page>()
    vi.spyOn(api, 'messages').mockResolvedValueOnce(page(1, 1)).mockReturnValue(updated.promise)
    const send = vi.spyOn(api, 'send').mockResolvedValue(2)
    await start({ ...room, lastSeq: 1, readSeq: 1 })
    await w.get('[aria-label="发送消息"]').setValue('新消息')
    await w.get('[aria-label="发送"]').trigger('click')
    await flushPromises()
    await w.setProps({ room: { ...room, lastSeq: 2, readSeq: 1 } })
    const bubble = w.get('[data-outgoing="confirmed"] .im-bubble')
    expect(bubble.text()).toBe('新消息')
    expect(w.text()).not.toContain('继续阅读后续消息')

    const delivered = page(1, 2)
    Object.assign(delivered.messages[1]!, { author: '我', senderId: 'b', body: '新消息', nonce: send.mock.calls[0]![1].nonce })
    updated.resolve(delivered)
    await flushPromises()
    expect(w.get('[data-seq="2"] .im-bubble').element).toBe(bubble.element)
    expect(w.find('[data-outgoing]').exists()).toBe(false)
  })

  it('翻看历史期间仍可加载后续分页', async () => {
    const messages = vi.spyOn(api, 'messages')
      .mockResolvedValueOnce(page(1, 20))
      .mockResolvedValueOnce(page(21, 80))
      .mockResolvedValueOnce(page(81, 140))
    await start({ ...room, lastSeq: 20, readSeq: 20 })
    const log = w.get('[role="log"]')
    Object.defineProperties(log.element, {
      scrollHeight: { value: 1000 },
      clientHeight: { value: 200 },
      scrollTop: { value: 100, writable: true },
    })
    await log.trigger('scroll')
    await w.setProps({ room: { ...room, lastSeq: 150, readSeq: 20 } })
    await flushPromises()
    expect(messages).toHaveBeenLastCalledWith('r', 81)
    const more = w.findAll('button').find(button => button.text() === '继续阅读后续消息')
    expect(more).toBeDefined()
    await more!.trigger('click')
    await flushPromises()
    expect(messages).toHaveBeenLastCalledWith('r', 141)
    expect(w.find('[data-seq="140"]').exists()).toBe(true)
  })

  it('连续消息保留独立气泡，共用头像；未读分隔、换人和时间间隔重新显示头像', async () => {
    const sample = page(1, 6)
    sample.messages[4]!.senderId = 'another'
    sample.messages[5]!.senderId = 'another'
    sample.messages[5]!.createdAt = '2026-12-09T10:06:00'
    vi.spyOn(api, 'messages').mockResolvedValue(sample)
    await start({ ...room, lastSeq: 6, unread: 4, firstUnreadSeq: 3 })
    expect(w.findAll('article .im-bubble')).toHaveLength(6)
    expect(w.findAll('article.continued').map(el => el.attributes('data-seq'))).toEqual(['2', '4'])
    expect(w.findAll('article .im-avatar')).toHaveLength(4)
  })
  it('消息头像地址失效时显示名字首字，更新头像后尝试显示新图', async () => {
    vi.spyOn(api, 'messages').mockResolvedValue(page(1, 1))
    await start({ ...room, lastSeq: 1 })
    const peer = { roomId: 'r', memberId: 'other', name: '另一人', joinedSeq: 0, readSeq: 0, avatarVersion: 1 }
    await w.setProps({ people: [peer] })
    const avatar = w.get('article .im-avatar')
    expect(avatar.get('img').attributes('src')).toContain('?v=1')
    await avatar.get('img').trigger('error')
    expect(avatar.text()).toBe('另')
    expect(avatar.find('img').exists()).toBe(false)
    await w.setProps({ people: [{ ...peer, avatarVersion: 2 }] })
    expect(avatar.get('img').attributes('src')).toContain('?v=2')
  })
  it('快速重开直接显示缓存，序号前进后后台拉取最新消息', async () => {
    const r = { ...room, lastSeq: 61, unread: 3 }
    const store = useConversations()
    store.state = { ...store.state, rooms: [r] }
    const latest = defer<api.Page>()
    const messages = vi.spyOn(api, 'messages').mockResolvedValueOnce(page(2, 61)).mockReturnValue(latest.promise)
    await start(r)
    w.unmount()
    await start(r)
    expect(w.find('[data-seq="61"]').exists()).toBe(true)
    expect(messages).toHaveBeenCalledTimes(1)
    w.unmount()
    await start({ ...r, lastSeq: 200 })
    expect(w.text()).not.toContain('正在读取消息')
    expect(w.find('[data-seq="61"]').exists()).toBe(true)
    expect(messages.mock.calls[1]).toEqual(['r'])
    latest.resolve(page(141, 200))
    await flushPromises()
    expect(w.find('[data-seq="200"]').exists()).toBe(true)
    expect(w.find('[data-seq="61"]').exists()).toBe(false)
  })
  it('定位未读消息后只短暂提示，焦点留在输入框', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const store = useConversations()
    const current = { ...room, lastSeq: 5, unread: 1, latestUnreadSeq: 4 }
    store.state = { ...store.state, rooms: [current] }
    store.rememberPage({ ...current, lastSeq: 3 }, page(1, 3))
    const live = defer<api.Page>()
    vi.spyOn(api, 'messages').mockReturnValue(live.promise)
    w = mount(RoomThread, {
      attachTo: document.body,
      props: { room: current, title: current.title, people: [], contacts: [], visible: true, focusMessage: 4 },
    })
    await flushPromises()
    expect(w.find('[data-seq="3"]').exists()).toBe(true)
    expect(w.text()).not.toContain('暂时无法定位原消息')
    live.resolve(page(1, 5))
    await flushPromises()
    expect(w.get('[data-seq="4"]').classes()).toContain('im-message-located')
    expect(document.activeElement).toBe(w.get('.im-compose textarea').element)
    await vi.advanceTimersByTimeAsync(2400)
    expect(w.get('[data-seq="4"]').classes()).not.toContain('im-message-located')
    vi.useRealTimers()
  })
  it('100 条积压直接显示最新页，后台不误清，切回前台自动回执到屏内末条并支持重试', async () => {
    const messages = vi.spyOn(api, 'messages').mockResolvedValue(page(41, 100))
    const read = vi.spyOn(api, 'read').mockRejectedValueOnce(Error('网络中断')).mockResolvedValue()
    vi.mocked(document.hasFocus).mockReturnValue(false)
    await start({ ...room, unread: 100, lastSeq: 100, firstUnreadSeq: 1 })
    expect(messages).toHaveBeenCalledWith('r')
    expect(w.find('[data-seq="100"]').exists()).toBe(true)
    expect(w.find('[data-seq="1"]').exists()).toBe(false)
    expect(w.text()).not.toContain('读至此处')
    expect(Element.prototype.scrollIntoView).not.toHaveBeenCalled()
    expect(read).not.toHaveBeenCalled()

    const bounds = (top: number, bottom: number) =>
      ({ top, bottom, height: bottom - top }) as DOMRect
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: HTMLElement,
    ) {
      const seq = Number(this.dataset.seq)
      return seq ? bounds((seq - 41) * 20, (seq - 40) * 20) : bounds(0, 100)
    })

    await w.get('[role="log"]').trigger('scroll')
    expect(read).not.toHaveBeenCalled()

    vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
    window.dispatchEvent(new Event('focus'))
    expect(read).not.toHaveBeenCalled()

    vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
    vi.mocked(document.hasFocus).mockReturnValue(true)
    window.dispatchEvent(new Event('focus'))
    await flushPromises()
    expect(read.mock.calls).toEqual([['r', 45]])

    await w.get('[role="alert"] button').trigger('click')
    await flushPromises()
    expect(read.mock.calls).toEqual([
      ['r', 45],
      ['r', 45],
    ])

    await w.setProps({
      room: { ...room, unread: 80, readSeq: 60, lastSeq: 100, firstUnreadSeq: 61 },
    })
    window.dispatchEvent(new Event('focus'))
    await flushPromises()
    expect(read).toHaveBeenCalledTimes(2)
  })
  it('多图消息点击气泡或图片均合并复制且保留大图单图复制，大图右键、快捷键和工具栏跟随当前图片', async () => {
    HTMLDialogElement.prototype.showModal = function () { this.open = true }
    HTMLDialogElement.prototype.close = function () { this.open = false }
    const history = page(1, 1)
    Object.assign(history.messages[0]!, { fileName: '甲.png', mediaType: 'image/png' })
    history.attachments = [{ seq: 1, idx: 1, fileName: '乙.jpg', mediaType: 'image/jpeg' }]
    vi.spyOn(api, 'messages').mockResolvedValue(history)
    const copyRich = vi.spyOn(chatMessageClipboard, 'copyChatMessageWithToast').mockResolvedValue()
    const copy = vi.spyOn(imageClipboard, 'copyOriginalImage').mockResolvedValue()
    await start({ ...room, lastSeq: 1 }, document.body)
    const richItem = () => document.querySelector<HTMLButtonElement>('[role="menuitem"][aria-label="复制图文"]')
    const item = () => document.querySelector<HTMLButtonElement>('[role="menuitem"][aria-label="复制图片"]')
    await w.get('.im-bubble').trigger('contextmenu')
    await flushPromises()
    expect(richItem()).toBeTruthy()
    expect(item()).toBeNull()
    richItem()!.click()
    await flushPromises()
    expect(copyRich).toHaveBeenCalledTimes(1)
    expect(copyRich.mock.calls[0]![0]).toMatchObject({
      mode: 'rich',
      label: '复制图文',
      plainText: '消息1',
    })
    expect(copyRich.mock.calls[0]![0].images).toHaveLength(2)
    expect(copyRich.mock.calls[0]![0].plainText).not.toContain('[图片]')
    const second = w.get('[aria-label="查看原图 乙.jpg"]')
    await second.get('img').trigger('contextmenu')
    await flushPromises()
    richItem()!.click()
    await flushPromises()
    expect(copyRich).toHaveBeenCalledTimes(2)
    expect(copyRich.mock.calls[1]![0].images.map(i => i.source)).toEqual([
      '/api/conversations/r/files/1',
      '/api/conversations/r/files/1/1',
    ])
    await second.trigger('click')
    const dialog = document.querySelector<HTMLDialogElement>('dialog.chat-photo')!
    dialog.querySelector('img')!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true }))
    await flushPromises()
    item()!.click()
    await flushPromises()
    expect(copy).toHaveBeenCalledExactlyOnceWith('/api/conversations/r/files/1/1')
    dialog.querySelector<HTMLButtonElement>('[aria-label="上一张图片"]')!.click()
    await flushPromises()
    copy.mockRejectedValueOnce(new Error('未允许复制'))
    const key = new KeyboardEvent('keydown', { key: 'c', metaKey: true, bubbles: true, cancelable: true })
    dialog.dispatchEvent(key)
    await flushPromises()
    expect(key.defaultPrevented).toBe(true)
    expect(dialog.textContent).toContain('未允许复制')
    dialog.querySelector<HTMLButtonElement>('button.copy')!.click()
    await flushPromises()
    expect(copy).toHaveBeenLastCalledWith('/api/conversations/r/files/1')
    expect(dialog.textContent).toContain('图片已复制')
    const nativeCopy = new Event('copy', { bubbles: true, cancelable: true })
    document.dispatchEvent(nativeCopy)
    expect(nativeCopy.defaultPrevented).toBe(true)
    expect(copy).toHaveBeenCalledTimes(4)
    dialog.querySelector<HTMLButtonElement>('button.close')!.click()
    await flushPromises()
    expect(document.dispatchEvent(new Event('copy', { cancelable: true }))).toBe(true)
    expect(copy).toHaveBeenCalledTimes(4)
  })

  it('看图按图文顺序切换并跨页查找，右键能定位到同一消息里的具体图片', async () => {
    HTMLDialogElement.prototype.showModal = function () { this.open = true }
    HTMLDialogElement.prototype.close = function () { this.open = false }
    const history = page(5, 64)
    const earlier = page(1, 4)
    Object.assign(earlier.messages[1]!, { fileName: '更早.png', mediaType: 'image/png' })
    Object.assign(history.messages[0]!, {
      fileName: '第一张.png', mediaType: 'image/png',
      richBody: '<p><span data-chat-attachment="1"></span>中间文字<span data-chat-attachment="0"></span></p>',
    })
    history.attachments = [{ seq: 5, idx: 1, fileName: '第二张.png', mediaType: 'image/png' }]
    Object.assign(history.messages[1]!, { fileName: '撤回.png', mediaType: 'image/png', recalled: true })
    Object.assign(history.messages[2]!, { fileName: 'WAO-Emoji-笑.png', mediaType: 'image/png' })
    Object.assign(history.messages[3]!, { fileName: '末张.jpg', mediaType: 'image/jpeg' })
    const messages = vi.spyOn(api, 'messages').mockImplementation(async (_, before) => before ? earlier : history)
    await start({ ...room, lastSeq: 64 }, document.body)
    await w.get('[aria-label="查看原图 末张.jpg"]').trigger('click')
    const dialog = document.querySelector<HTMLDialogElement>('dialog.chat-photo')!
    const key = async (key: string) => {
      dialog.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
      await flushPromises()
    }
    const image = () => dialog.querySelector('img')!
    const wheel = new WheelEvent('wheel', { deltaY: -100, bubbles: true, cancelable: true })
    image().dispatchEvent(wheel)
    await flushPromises()
    expect(wheel.defaultPrevented).toBe(true)
    expect(dialog.querySelector('.ratio')?.textContent).toBe('122%')
    await key('ArrowUp')
    expect(dialog.querySelector('.ratio')?.textContent).toBe('100%')
    expect(image().alt).toBe('第一张.png')
    await key('ArrowLeft')
    expect(image().alt).toBe('第二张.png')
    await key('ArrowLeft')
    expect(messages).toHaveBeenCalledWith('r', 5)
    expect(image().alt).toBe('更早.png')
    await key('ArrowDown')
    await key('ArrowRight')
    expect(image().alt).toBe('第一张.png')
    await key('ArrowUp')
    expect(dialog.querySelector('a[download]')?.getAttribute('href')).toBe('/api/conversations/r/files/5/1')
    image().dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))
    await flushPromises()
    const copyItem = dialog.querySelector<HTMLButtonElement>('[role="menuitem"][aria-label="复制图片"]')!
    const locate = dialog.querySelector<HTMLButtonElement>('[role="menuitem"][aria-label="定位到原消息"]')!
    expect(document.activeElement).toBe(copyItem)
    locate.click()
    await flushPromises()
    expect(dialog.isConnected).toBe(false)
    expect(document.activeElement).toBe(w.get('article[data-seq="5"].im-message-located [data-attachment-index="1"]').element)
  })

  it('看图时新消息不会被标为已读或切走当前图，当前图撤回后关闭预览', async () => {
    HTMLDialogElement.prototype.showModal = function () { this.open = true }
    HTMLDialogElement.prototype.close = function () { this.open = false }
    const initial = page(1, 1), incoming = page(1, 2), recalled = page(1, 3)
    for (const snapshot of [initial, incoming, recalled]) {
      Object.assign(snapshot.messages[0]!, { fileName: '原图.png', mediaType: 'image/png' })
    }
    Object.assign(incoming.messages[1]!, { fileName: '新图.png', mediaType: 'image/png' })
    recalled.messages[1]!.recalled = true
    vi.spyOn(api, 'messages').mockResolvedValueOnce(initial).mockResolvedValueOnce(incoming).mockResolvedValue(recalled)
    const read = vi.spyOn(api, 'read').mockResolvedValue()
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 300, 200))
    await start({ ...room, lastSeq: 1, readSeq: 1 }, document.body)
    await w.get('[aria-label="查看原图 原图.png"]').trigger('click')
    const dialog = document.querySelector<HTMLDialogElement>('dialog.chat-photo')!
    await w.setProps({ room: { ...room, unread: 1, lastSeq: 2, readSeq: 1 } })
    await flushPromises()
    window.dispatchEvent(new Event('focus'))
    await flushPromises()
    expect(dialog.querySelector('img')?.alt).toBe('原图.png')
    dialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
    await flushPromises()
    expect(dialog.querySelector('img')?.alt).toBe('新图.png')
    expect(read).not.toHaveBeenCalled()
    await w.setProps({ room: { ...room, unread: 1, lastSeq: 3, readSeq: 1 } })
    await flushPromises()
    expect(dialog.isConnected).toBe(false)
  })

  it('看图读历史失败可重试，重复按键不重复请求，离开会话忽略迟到结果', async () => {
    HTMLDialogElement.prototype.showModal = function () { this.open = true }
    HTMLDialogElement.prototype.close = function () { this.open = false }
    const history = page(2, 61)
    Object.assign(history.messages[0]!, { fileName: '图.png', mediaType: 'image/png' })
    const pending = defer<api.Page>()
    const load = vi.spyOn(api, 'messages').mockResolvedValueOnce(history)
      .mockRejectedValueOnce(new Error('offline')).mockReturnValue(pending.promise)
    await start({ ...room, lastSeq: 61 })
    await w.get('[aria-label="查看原图 图.png"]').trigger('click')
    const dialog = document.querySelector<HTMLDialogElement>('dialog.chat-photo')!
    const previous = () => dialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }))
    previous()
    await flushPromises()
    expect(dialog.textContent).toContain('请重试')
    previous()
    previous()
    expect(load).toHaveBeenCalledTimes(3)
    await w.setProps({ visible: false })
    pending.resolve(page(1, 1))
    await flushPromises()
    expect(dialog.isConnected).toBe(false)
  })

  it('历史截图仅显示图片，在原图中放大和保存', async () => {
    HTMLDialogElement.prototype.showModal = function () { this.open = true }
    HTMLDialogElement.prototype.close = function () { this.open = false }
    const history = page(1, 1)
    Object.assign(history.messages[0]!, { fileName: '图.png', mediaType: 'application/octet-stream' })
    vi.spyOn(api, 'messages').mockResolvedValue(history)
    await start({ ...room, lastSeq: 1 })
    await w.get('button[aria-label="查看原图 图.png"]').trigger('click')
    const dialog = document.querySelector<HTMLDialogElement>('dialog[aria-label="图.png"]')!
    expect(dialog.open).toBe(true)
    expect(dialog.querySelector('img')?.getAttribute('src')).toBe('/api/conversations/r/files/1')
    expect(dialog.querySelector('a[download]')?.getAttribute('href')).toBe('/api/conversations/r/files/1')
    expect(dialog.querySelector('[aria-label="放大图片"]')).toBeTruthy()
    dialog.querySelector('button')!.click()
    await flushPromises()
    expect(dialog.isConnected).toBe(false)
    expect(w.find('.im-bubble a[download]').exists()).toBe(false)
  })
  it('连续添加图片在输入框内图文混排，一次发送合并为单条消息并保持顺序', async () => {
    vi.spyOn(api,'messages').mockResolvedValue(page(1,0))
    const send = vi.spyOn(api,'send').mockResolvedValueOnce(1)
    URL.createObjectURL = vi.fn(() => 'blob:preview')
    URL.revokeObjectURL = vi.fn()
    await start()
    await w.get('textarea').setValue('图文')
    for (const name of ['第一张.png','第二张.png']) {
      const file = new File(['image'],name,{type:'image/png'})
      const event = new Event('paste',{cancelable:true,bubbles:true})
      Object.defineProperty(event,'clipboardData',{value:{files:[file]}})
      w.get('textarea, [role="textbox"]').element.dispatchEvent(event)
      await flushPromises()
    }
    expect(w.findAll('.im-compose .im-draft-media-card img')).toHaveLength(2)
    expect(w.findAll('.im-compose .im-image-chip')).toHaveLength(2)
    // 移除强制 splitBlock 后，连续插入的图片芯片实时与文字同行混排
    const paragraphs = w.findAll('.im-compose .tiptap p')
    expect(paragraphs).toHaveLength(1)
    expect(paragraphs[0]!.findAll('.im-image-chip')).toHaveLength(2)
    await w.get('[aria-label="发送"]').trigger('click')
    await flushPromises()
    expect(send).toHaveBeenCalledTimes(1)
    const sentFiles = send.mock.calls[0]?.[2] as File[]
    expect(sentFiles.map(f => f.name)).toEqual(['第一张.png','第二张.png'])
    expect(send.mock.calls[0]?.[1].body).toBe('图文 [图片 #1] [图片 #2]')
    expect(send.mock.calls[0]?.[1].richBody).toContain('data-chat-attachment="0"')
    expect(send.mock.calls[0]?.[1].richBody).toContain('data-chat-attachment="1"')
  })
  it('粘贴截图只有缩略图，发送中和已确认均不显示状态文字且不会退回文件名', async () => {
    const ack = defer<number>()
    const messages = vi.spyOn(api, 'messages').mockResolvedValue(page(1, 0))
    const send = vi.spyOn(api, 'send').mockReturnValue(ack.promise)
    URL.createObjectURL = vi.fn(() => 'blob:preview')
    URL.revokeObjectURL = vi.fn()
    await start()
    const file = new File(['synthetic screenshot'], 'image.png')
    const event = new Event('paste', { cancelable: true, bubbles: true })
    Object.defineProperty(event, 'clipboardData', { value: {
      files: [], items: [{ kind: 'file', type: 'image/png', getAsFile: () => file }],
    } })
    w.get('textarea').element.dispatchEvent(event)
    await flushPromises()
    expect(event.defaultPrevented).toBe(true)
    expect(w.get('.im-compose .im-draft-media-card img').attributes('src')).toBe('blob:preview')
    expect(w.get('.im-compose').text()).not.toContain('image.png')
    await w.get('[aria-label="发送"]').trigger('click')
    await flushPromises()
    const sentFiles = send.mock.calls[0]?.[2] as File[]
    expect(sentFiles[0]?.type).toBe('image/png')
    const preview = w.get('[data-outgoing="sending"] img')
    expect(preview.attributes('src')).toBe('blob:preview')
    const log = w.get<HTMLElement>('[role="log"]')
    let height = 600
    let top = 0
    Object.defineProperties(log.element, {
      scrollHeight: { get: () => height },
      clientHeight: { value: 200 },
      scrollTop: { get: () => top, set: (value: number) => { top = Math.min(value, height - 200) } },
    })
    await preview.trigger('load')
    await flushPromises()
    expect(top).toBe(400)
    // 图片撑高后，前一次程序滚动的事件才到达。
    height += 220
    await log.trigger('scroll')
    expect(top).toBe(620)
    expect(w.text()).not.toContain('回到最新')
    expect(w.get('[data-outgoing="sending"]').find('progress, [role="status"]').exists()).toBe(false)
    expect(w.get('[data-outgoing="sending"]').text()).not.toMatch(/正在上传|等待服务器确认|发送中/)
    ack.resolve(7)
    await flushPromises()
    expect(w.get('[data-outgoing="confirmed"] img').attributes('src')).toBe('blob:preview')
    expect(w.get('[data-outgoing="confirmed"]').text()).not.toContain('已发送')
    expect(w.get('[data-outgoing="confirmed"]').text()).not.toContain('image.png')
    const delivered = page(7, 7)
    const draft = send.mock.calls[0]![1]
    Object.assign(delivered.messages[0]!, {
      body: draft.body, senderId: 'b', nonce: draft.nonce,
      richBody: draft.richBody, fileName: 'image.png', mediaType: 'image/png',
    })
    messages.mockResolvedValue(delivered)
    await w.setProps({ room: { ...room, lastSeq: 7, readSeq: 7 } })
    await flushPromises()
    const received = w.get('[data-seq="7"] img')
    expect(received.element).toBe(preview.element)
    expect(received.attributes('src')).toBe('/api/conversations/r/files/7')
  })

  it('右键消息菜单保留核心操作（复制、引用回复、转任务、转小记、编辑、撤回）并按归属与分组展示', async () => {
    const history = page(1, 2)
    history.messages[0]!.senderId = 'a'
    history.messages[1]!.senderId = 'b'
    vi.spyOn(api, 'messages').mockResolvedValue(history)
    await start({ ...room, lastSeq: 2 })
    const hasSeparatorBefore = (menu: HTMLElement, label: string) =>
      Boolean(menu.querySelector(`[role="menuitem"][aria-label="${label}"]`)?.previousElementSibling?.matches('[role="separator"]'))

    await w.get('article[data-seq="2"]').trigger('contextmenu', { clientX: 80, clientY: 120 })
    await flushPromises()
    let menu = document.body.querySelector<HTMLElement>('[role="menu"]')!
    expect(menu).toBeTruthy()
    expect(menu.getAttribute('aria-label')).toBe('消息的操作')
    expect(menu.querySelector('.wao-context-label')).toBeNull()
    expect(Array.from(menu.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')).map(b => b.textContent?.trim())).toEqual([
      '复制文字',
      '引用回复',
      '多选',
      '问 AI',
      '转到 Orca 去实现',
      '转任务',
      '转小记',
      '编辑消息',
      '撤回消息',
      '删除',
    ])
    expect(hasSeparatorBefore(menu, '引用回复')).toBe(false)
    expect(hasSeparatorBefore(menu, '多选')).toBe(false)
    expect(hasSeparatorBefore(menu, '问 AI')).toBe(true)
    expect(hasSeparatorBefore(menu, '转到 Orca 去实现')).toBe(false)
    expect(hasSeparatorBefore(menu, '转任务')).toBe(false)
    expect(hasSeparatorBefore(menu, '编辑消息')).toBe(true)
    expect(hasSeparatorBefore(menu, '删除')).toBe(true)
    for (const removed of ['翻译消息', '表情回复', '转发文字', '查看讨论', 'Pin 消息', '加急通知']) {
      expect(menu.textContent).not.toContain(removed)
    }

    await w.get('article[data-seq="1"]').trigger('contextmenu', { clientX: 80, clientY: 120 })
    await flushPromises()
    menu = document.body.querySelector<HTMLElement>('[role="menu"]')!
    expect(Array.from(menu.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')).map(b => b.textContent?.trim())).toEqual([
      '复制文字',
      '引用回复',
      '多选',
      '问 AI',
      '转到 Orca 去实现',
      '转任务',
      '转小记',
      '删除',
    ])
    expect(hasSeparatorBefore(menu, '引用回复')).toBe(false)
    expect(hasSeparatorBefore(menu, '问 AI')).toBe(true)
  })

  it('不同消息类型右键菜单均在复制之后、转任务之前展示引用回复并复用图标', async () => {
    const history = page(1, 6)
    Object.assign(history.messages[0]!, { senderId: 'a', body: '', fileName: 'photo.png', mediaType: 'image/png' })
    Object.assign(history.messages[1]!, { senderId: 'b', body: '', fileName: 'own.png', mediaType: 'image/png' })
    Object.assign(history.messages[2]!, { senderId: 'a', body: '图文说明', fileName: 'mix.png', mediaType: 'image/png' })
    Object.assign(history.messages[3]!, { senderId: 'a', body: '', fileName: 'a.png', mediaType: 'image/png' })
    history.attachments = [{ seq: 4, idx: 1, fileName: 'b.png', mediaType: 'image/png' }]
    Object.assign(history.messages[4]!, { senderId: 'a', body: '', fileName: 'clip.mp4', mediaType: 'video/mp4' })
    Object.assign(history.messages[5]!, { senderId: 'a', body: '追问', replySeq: 1, quote: 'photo.png' })
    vi.spyOn(api, 'messages').mockResolvedValue(history)
    await start({ ...room, lastSeq: 6 })
    const labels = (menu: HTMLElement) =>
      Array.from(menu.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')).map(b => b.textContent?.trim())
    const hasSeparatorBefore = (menu: HTMLElement, label: string) =>
      Boolean(menu.querySelector(`[role="menuitem"][aria-label="${label}"]`)?.previousElementSibling?.matches('[role="separator"]'))
    const openMenu = async (target: string) => {
      await w.get(target).trigger('contextmenu', { clientX: 80, clientY: 120 })
      await flushPromises()
      return document.body.querySelector<HTMLElement>('[role="menu"]')!
    }

    let menu = await openMenu('article[data-seq="1"]')
    expect(labels(menu)).toEqual(['复制图片', '引用回复', '多选', '问 AI', '转到 Orca 去实现', '转任务', '转小记', '删除'])
    expect(menu.querySelector('[role="menuitem"][aria-label="引用回复"] i')?.className).toBe('ri-reply-line')
    expect(hasSeparatorBefore(menu, '引用回复')).toBe(false)
    expect(hasSeparatorBefore(menu, '问 AI')).toBe(true)

    menu = await openMenu('article[data-seq="2"]')
    expect(labels(menu)).toEqual(['复制图片', '引用回复', '多选', '问 AI', '转到 Orca 去实现', '转任务', '转小记', '编辑消息', '撤回消息', '删除'])

    menu = await openMenu('article[data-seq="3"]')
    expect(labels(menu)).toEqual(['复制图文', '引用回复', '多选', '问 AI', '转到 Orca 去实现', '转任务', '转小记', '删除'])
    expect(hasSeparatorBefore(menu, '引用回复')).toBe(false)
    expect(hasSeparatorBefore(menu, '问 AI')).toBe(true)

    menu = await openMenu('article[data-seq="4"] [aria-label="查看原图 b.png"] img')
    expect(labels(menu)).toEqual(['复制图片', '引用回复', '多选', '问 AI', '转到 Orca 去实现', '转任务', '转小记', '删除'])

    menu = await openMenu('article[data-seq="4"] .im-bubble')
    expect(labels(menu)).toEqual(['复制图片', '引用回复', '多选', '问 AI', '转到 Orca 去实现', '转任务', '转小记', '删除'])

    menu = await openMenu('article[data-seq="5"]')
    expect(labels(menu)).toEqual(['复制文件名', '引用回复', '多选', '问 AI', '转到 Orca 去实现', '转任务', '转小记', '删除'])

    menu = await openMenu('article[data-seq="6"]')
    expect(labels(menu)).toEqual(['复制文字', '引用回复', '多选', '问 AI', '转到 Orca 去实现', '转任务', '转小记', '删除'])
  })

  it('右键引用回复关闭菜单、保留草稿并聚焦输入框，纯图引用展示缩略图', async () => {
    const history = page(1, 2)
    Object.assign(history.messages[1]!, { body: '', fileName: 'photo.png', mediaType: 'image/png' })
    vi.spyOn(api, 'messages').mockResolvedValue(history)
    const send = vi.spyOn(api, 'send').mockResolvedValue(3)
    await start({ ...room, lastSeq: 2, readSeq: 2 }, document.body)

    const draft = w.get<HTMLTextAreaElement>('textarea[aria-label="发送消息"]')
    await draft.setValue('已有草稿')
    const focus = vi.spyOn(draft.element, 'focus')

    await w.get('article[data-seq="1"]').trigger('contextmenu', { clientX: 80, clientY: 120 })
    await flushPromises()
    document.body.querySelector<HTMLButtonElement>('[role="menuitem"][aria-label="引用回复"]')!.click()
    await flushPromises()
    expect(document.body.querySelector('[role="menu"]')).toBeNull()
    expect(w.get('.im-quote-compose strong').text()).toBe('另一人')
    expect(w.get('.im-quote-compose .im-quote-excerpt').text()).toBe('消息1')
    expect(draft.element.value).toBe('已有草稿')
    expect(focus).toHaveBeenCalled()
    expect(document.activeElement).toBe(draft.element)

    await w.get('[aria-label="发送"]').trigger('click')
    expect(send.mock.calls[0]?.[1]).toMatchObject({ reply: 1, body: '已有草稿' })

    focus.mockClear()
    await w.get('article[data-seq="2"]').trigger('contextmenu', { clientX: 80, clientY: 120 })
    await flushPromises()
    document.body.querySelector<HTMLButtonElement>('[role="menuitem"][aria-label="引用回复"]')!.click()
    await flushPromises()
    expect(document.body.querySelector('[role="menu"]')).toBeNull()
    expect(w.find('.im-quote-compose .im-quote-thumb').exists()).toBe(true)
    expect(focus).toHaveBeenCalled()
    expect(document.activeElement).toBe(draft.element)
  })

  it('已撤回、发送失败及无有效 seq 的非待发消息不可通过右键或工具栏引用回复', async () => {
    const history = page(1, 2)
    Object.assign(history.messages[0]!, { recalled: true, body: '' })
    Object.assign(history.messages[1]!, { seq: 0, body: '未落库消息' })
    vi.spyOn(api, 'messages').mockResolvedValue(history)
    vi.spyOn(api, 'send').mockRejectedValueOnce(new Error('发送失败'))
    await start({ ...room, lastSeq: 2 }, document.body)

    const recalled = w.get('article[data-seq="1"]')
    expect(recalled.find('.im-quick-reply').exists()).toBe(false)
    await recalled.trigger('contextmenu', { clientX: 80, clientY: 120 })
    await flushPromises()
    const recalledMenu = document.body.querySelector<HTMLElement>('[role="menu"]')!
    expect(recalledMenu).toBeTruthy()
    expect(recalledMenu.querySelector('[role="menuitem"][aria-label="引用回复"]')).toBeNull()
    expect(recalledMenu.querySelector('[role="menuitem"][aria-label="删除"]')).toBeTruthy()
    expect(w.find('.im-quote-compose').exists()).toBe(false)

    const noSeq = w.get('article[data-seq="0"]')
    expect(noSeq.find('.im-quick-reply').exists()).toBe(false)
    await noSeq.trigger('contextmenu', { clientX: 80, clientY: 120 })
    await flushPromises()
    const replyItem = document.body.querySelector<HTMLButtonElement>('[role="menuitem"][aria-label="引用回复"]')!
    expect(replyItem.disabled).toBe(true)
    replyItem.click()
    await flushPromises()
    expect(w.find('.im-quote-compose').exists()).toBe(false)

    await w.get('[aria-label="发送消息"]').setValue('失败消息')
    await w.get('[aria-label="发送"]').trigger('click')
    await flushPromises()
    const failed = w.get('[data-outgoing="failed"]')
    expect(failed.find('.im-quick-reply').exists()).toBe(false)
    await failed.trigger('contextmenu', { clientX: 80, clientY: 120 })
    await flushPromises()
    expect(document.body.querySelector('[role="menu"]')).toBeNull()
    expect(w.find('.im-quote-compose').exists()).toBe(false)
  })

  it('桌面端提供 Orca 桥接时右键菜单在转任务前展示转到 Orca 去实现并打开确认弹窗', async () => {
    const listBots = vi.fn().mockResolvedValue({
      installed: true,
      running: true,
      bots: [{ id: 'bot-demo', name: 'Demo Bot', agent: 'antigravity', paused: false, specialty: 'demo', hasHomeChat: true, chatCount: 1 }],
    })
    vi.stubGlobal('waoOrcaBridge', {
      listBots,
      send: vi.fn(),
      openBot: vi.fn(),
    })
    const history = page(1, 1)
    history.messages[0]!.senderId = 'a'
    vi.spyOn(api, 'messages').mockResolvedValue(history)
    try {
      await start({ ...room, lastSeq: 1 })
      await w.get('article[data-seq="1"]').trigger('contextmenu', { clientX: 80, clientY: 120 })
      await flushPromises()
      const menu = document.body.querySelector<HTMLElement>('[role="menu"]')!
      const items = Array.from(menu.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')).map(b => b.textContent?.trim())
      expect(items).toEqual(['复制文字', '引用回复', '多选', '问 AI', '转到 Orca 去实现', '转任务', '转小记', '删除'])
      menu.querySelector<HTMLButtonElement>('[role="menuitem"][aria-label="转到 Orca 去实现"]')!.click()
      await flushPromises()
      expect(listBots).toHaveBeenCalledTimes(1)
      expect(document.body.querySelector('[role="dialog"][aria-label="转到 Orca 去实现"]')).toBeTruthy()
    } finally {
      delete window.waoOrcaBridge
    }
  })

  it('图文消息接入 Orca 桥接时右键首项为复制图文并保留全部后续操作', async () => {
    const bridgeCopy = vi.fn().mockResolvedValue({ imageCount: 1, hasText: true })
    window.waoCopyChatMedia = bridgeCopy
    vi.stubGlobal('waoOrcaBridge', {
      listBots: vi.fn().mockResolvedValue({ installed: true, running: true, bots: [] }),
      send: vi.fn(),
      openBot: vi.fn(),
    })
    const history = page(1, 1)
    Object.assign(history.messages[0]!, {
      senderId: 'a',
      body: '图文需求描述',
      fileName: 'design.png',
      mediaType: 'image/png',
    })
    vi.spyOn(api, 'messages').mockResolvedValue(history)
    try {
      await start({ ...room, lastSeq: 1 })
      await w.get('article[data-seq="1"]').trigger('contextmenu', { clientX: 80, clientY: 120 })
      await flushPromises()
      const menu = document.body.querySelector<HTMLElement>('[role="menu"]')!
      const items = Array.from(menu.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')).map(b => b.textContent?.trim())
      expect(items).toEqual(['复制图文', '引用回复', '多选', '问 AI', '转到 Orca 去实现', '转任务', '转小记', '删除'])
      menu.querySelector<HTMLButtonElement>('[role="menuitem"][aria-label="复制图文"]')!.click()
      await flushPromises()
      expect(bridgeCopy).toHaveBeenCalledTimes(1)
      const payload = bridgeCopy.mock.calls[0]![0]
      expect(payload.mode).toBe('rich')
      expect(payload.text).toBe('图文需求描述')
      expect(payload.text).not.toContain('[图片]')
    } finally {
      delete window.waoOrcaBridge
      delete window.waoCopyChatMedia
    }
  })

  it('草稿托盘中多张图片支持单独移除且非图片文件保持胶囊托盘', async () => {
    vi.spyOn(api, 'messages').mockResolvedValue(page(1, 0))
    URL.createObjectURL = vi.fn(() => 'blob:preview')
    URL.revokeObjectURL = vi.fn()
    await start()
    for (const name of ['第一张.png', '第二张.png']) {
      const file = new File(['image'], name, { type: 'image/png' })
      const event = new Event('paste', { cancelable: true, bubbles: true })
      Object.defineProperty(event, 'clipboardData', { value: { files: [file] } })
      w.get('textarea, [role="textbox"]').element.dispatchEvent(event)
      await flushPromises()
    }
    expect(w.findAll('.im-compose .im-image-chip')).toHaveLength(2)
    expect(w.findAll('.im-compose .im-draft-media-card')).toHaveLength(2)
    await w.get('button[aria-label="移除 第一张.png"]').trigger('click')
    await flushPromises()
    expect(w.findAll('.im-compose .im-image-chip')).toHaveLength(1)
    expect(w.findAll('.im-compose .im-draft-media-card')).toHaveLength(1)
    expect(w.get('.im-compose .im-image-chip').text()).toBe('图片 #1')

    const compose = w.get('.im-compose')
    const dropped = new File(['hello'], '说明.txt', { type: 'text/plain' })
    const dragEnter = new Event('dragenter', { cancelable: true, bubbles: true })
    Object.defineProperty(dragEnter, 'dataTransfer', { value: { types: ['Files'], files: [dropped] } })
    compose.element.dispatchEvent(dragEnter)
    await flushPromises()
    expect(compose.classes()).toContain('im-dragging')
    expect(compose.text()).toContain('松开以添加图片或文件')

    const drop = new Event('drop', { cancelable: true, bubbles: true })
    Object.defineProperty(drop, 'dataTransfer', { value: { files: [dropped] } })
    compose.element.dispatchEvent(drop)
    await flushPromises()
    expect(compose.classes()).not.toContain('im-dragging')
    expect(w.findAll('.im-draft-attachments .im-draft-file')).toHaveLength(1)
    expect(w.get('.im-draft-file').text()).toContain('说明.txt')
  })

  it('优先显示本机安装版本，私聊标题随状态刷新且未知时不猜测离线', async () => {
    vi.spyOn(api, 'messages').mockResolvedValue(page(1, 0))
    const people = [
      { roomId: 'r', memberId: 'b', name: '我', clientVersion: '1.0.0', joinedSeq: 0, readSeq: 0 },
      { roomId: 'r', memberId: 'other', name: '对方', clientVersion: '2.0.0', joinedSeq: 0, readSeq: 0 },
    ]
    window.waoChatVersion = '2.0.0-alpha.1649'
    try {
      w = mount(RoomThread, { props: { room, people, title: '测试', contacts: [], visible: true } })
      expect(w.find('.im-own-version').exists()).toBe(false)
      expect(w.find('[aria-label="外观"]').exists()).toBe(false)
      await w.get('.im-device').trigger('click')
      expect(w.get('.im-own-version').text()).toBe('我 v2.0.0-alpha.1649')
      expect(w.get('.im-device-details .im-presence').text()).toBe('状态未知')
      const snapshot = { rooms: [room], people, calls: [] }
      vi.mocked(useConversations().refresh).mockRestore()
      vi.spyOn(api, 'inbox').mockResolvedValueOnce({ ...snapshot, activityByMember: { other: 'MOBILE' } })
        .mockResolvedValueOnce({ ...snapshot, onlineByMember: { other: false } })
      await useConversations().refresh()
      expect(w.get('.im-device-details .im-presence').text()).toBe('手机在线')
      await useConversations().refresh()
      expect(w.get('.im-device-details .im-presence').text()).toBe('离线')
    } finally {
      delete window.waoChatVersion
    }
  })

  const waterPeople = [
    { roomId: 'r', memberId: 'b', name: '我', joinedSeq: 0, readSeq: 0, lastWaterAt: 0 },
    { roomId: 'r', memberId: 'other', name: '对方', joinedSeq: 0, readSeq: 0, lastWaterAt: new Date(2020, 5, 8, 8, 5).getTime() },
  ]

  it('确认喝水时间后在原私聊发一条消息，连点、失败与过期列表不重复发送', async () => {
    vi.spyOn(api, 'messages').mockResolvedValue(page(1, 0))
    const send = vi.spyOn(api, 'send').mockResolvedValue(1)
    const result = defer<number>()
    const record = vi.spyOn(api, 'recordWater').mockReturnValueOnce(result.promise).mockRejectedValueOnce(new Error('offline'))
    await start()
    await w.setProps({ people: waterPeople })
    const waterPill = w.get('[data-testid="rhythm-pill-water"]')
    expect(waterPill.text()).toContain('未记')
    await waterPill.trigger('click')
    const button = w.get('[data-testid="rhythm-action-drink"]')
    expect(w.findAll('[data-testid="rhythm-panel-water"] .rhythm-pop-actions button').map(b => b.text())).toEqual(['我喝水了', '提醒喝水'])
    const ownRow = () => w.findAll('[data-testid="rhythm-panel-water"] .rhythm-compare-row')[0]!
    const peerRow = () => w.findAll('[data-testid="rhythm-panel-water"] .rhythm-compare-row')[1]!
    expect(peerRow().text()).toContain('6/8 08:05')
    expect(ownRow().text()).toContain('尚未记录')
    await button.trigger('click')
    await button.trigger('click')
    expect(record).toHaveBeenCalledTimes(1)
    expect(record).toHaveBeenCalledWith('r', 'b')
    expect(ownRow().text()).toContain('尚未记录')
    expect(send).not.toHaveBeenCalled()
    await w.get('textarea').setValue('还没写完')
    const confirmed = Date.now()
    result.resolve(confirmed)
    await flushPromises()
    expect(ownRow().text()).not.toContain('尚未记录')
    expect(waterPill.classes()).toContain('is-cooling')
    await w.setProps({ people: waterPeople.map(p => ({ ...p, lastWaterAt: p.memberId === 'b' ? 0 : new Date().setHours(10, 30, 0, 0) })) })
    expect(peerRow().text()).toContain('10:30')
    await button.trigger('click')
    await flushPromises()
    expect(ownRow().text()).not.toContain('尚未记录')
    expect(button.attributes('disabled')).toBeDefined()
    expect(button.classes()).toContain('is-cooling')
    await useWaterReminder().drink(room)
    expect(record).toHaveBeenCalledTimes(1)
    expect(send).toHaveBeenCalledTimes(1)
    expect(send.mock.calls[0]![0]).toBe('r')
    expect(send.mock.calls[0]![1]).toMatchObject({ body: '[喝水]我喝水了！', richBody: expect.stringContaining('WAO_WATER') })
    expect(w.get('textarea').element.value).toBe('还没写完')
  })

  it('按服务端时间恢复喝水冷却，满五分钟即可重试，失败不占用冷却', async () => {
    vi.spyOn(api, 'messages').mockResolvedValue(page(1, 0))
    const send = vi.spyOn(api, 'send').mockResolvedValue(1)
    const record = vi.spyOn(api, 'recordWater').mockRejectedValueOnce(Error('offline'))
      .mockRejectedValueOnce(Object.assign(Error('cooldown'), { status: 409 }))
    const at = new Date(2026, 11, 16, 20, 36).getTime()
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    try {
      vi.setSystemTime(at + 298_000)
      await start()
      await w.setProps({ people: waterPeople.map(p => p.memberId === 'b' ? { ...p, lastWaterAt: at } : p) })
      const waterPill = w.get('[data-testid="rhythm-pill-water"]')
      expect(waterPill.classes()).toContain('is-cooling')
      expect(waterPill.get('.im-rhythm-value').text()).toBe('0:02')
      await waterPill.trigger('click')
      const button = w.get('[data-testid="rhythm-action-drink"]')
      expect(button.attributes('disabled')).toBeDefined()
      expect(button.classes()).toContain('is-cooling')
      expect(button.text()).toContain('0:02')
      expect(w.get('[data-testid="rhythm-panel-water"]').text()).toContain('20:36')
      expect(w.get('[data-testid="rhythm-action-remind-water"]').attributes('disabled')).toBeUndefined()
      await vi.advanceTimersByTimeAsync(1999)
      expect(button.attributes('disabled')).toBeDefined()
      expect(waterPill.classes()).toContain('is-cooling')
      await vi.advanceTimersByTimeAsync(1)
      expect(button.attributes('disabled')).toBeUndefined()
      expect(button.classes()).not.toContain('is-cooling')
      expect(waterPill.find('.im-rhythm-ring').exists()).toBe(false)
      expect(waterPill.get('.im-rhythm-value').text()).toBe('20:36')
      await button.trigger('click')
      await flushPromises()
      expect(button.attributes('disabled')).toBeUndefined()
      await button.trigger('click')
      await flushPromises()
      expect(useConversations().refresh).toHaveBeenCalled()
      expect(record).toHaveBeenCalledTimes(2)
      expect(send).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })

  it('记录期间切换账号不会把原账号的喝水消息放入新账号', async () => {
    vi.spyOn(api, 'messages').mockResolvedValue(page(1, 0))
    const send = vi.spyOn(api, 'send').mockResolvedValue(1)
    const result = defer<number>()
    vi.spyOn(api, 'recordWater').mockReturnValue(result.promise)
    await start()
    await w.setProps({ people: waterPeople })
    await w.get('[data-testid="rhythm-pill-water"]').trigger('click')
    await w.get('[data-testid="rhythm-action-drink"]').trigger('click')
    useSessionStore().account = { accountId: 'new', member: { id: 'new' } } as AuthSession
    result.resolve(Date.now())
    await flushPromises()
    expect(send).not.toHaveBeenCalled()
  })

  it('提醒独立发送喝水表情，防止连点，不改动已有草稿或本人记录', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    try {
      vi.setSystemTime(new Date(2026, 11, 19, 23, 7, 0))
      vi.spyOn(api, 'messages').mockResolvedValue(page(1, 0))
      const ack = defer<number>()
      const send = vi.spyOn(api, 'send').mockReturnValue(ack.promise)
      const record = vi.spyOn(api, 'recordWater')
      await start()
      const peerLastWaterAt = new Date(2026, 11, 19, 14, 49, 0).getTime()
      await w.setProps({
        people: waterPeople.map(p => p.memberId === 'other' ? { ...p, lastWaterAt: peerLastWaterAt } : p),
      })
      await w.get('textarea').setValue('还没写完')
      await w.get('[data-testid="rhythm-pill-water"]').trigger('click')
      const button = w.get('[data-testid="rhythm-action-remind-water"]')
      expect(button.attributes('aria-label')).toBe('提醒对方喝水')
      await button.trigger('click')
      await button.trigger('click')
      expect(button.text()).toBe('发送中…')
      expect(send).toHaveBeenCalledTimes(1)
      expect(send.mock.calls[0]![0]).toBe('r')
      expect(send.mock.calls[0]![1]).toMatchObject({
        body: '[喝水]记得喝水呀～上次喝水还是 14:49（已经 8 小时 18 分钟没喝啦）',
        richBody: '<p><span data-chat-emoji="WAO_WATER" aria-label="喝水">[喝水]</span>记得喝水呀～上次喝水还是 14:49（已经 8 小时 18 分钟没喝啦）</p>',
      })
      ack.resolve(1)
      await flushPromises()
      expect(button.text()).toBe('已提醒')
      expect(w.get('textarea').element.value).toBe('还没写完')
      expect(record).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })

  it('旧服务端只提供提醒，群聊不出现喝水操作', async () => {
    vi.spyOn(api, 'messages').mockResolvedValue(page(1, 0))
    await start()
    await w.setProps({ people: waterPeople.map(p => ({ ...p, lastWaterAt: undefined })) })
    await w.get('[data-testid="rhythm-pill-water"]').trigger('click')
    expect(w.find('[data-testid="rhythm-action-remind-water"]').exists()).toBe(true)
    expect(w.get('[data-testid="rhythm-action-remind-water"]').attributes('aria-label')).toBe('提醒对方喝水')
    expect(w.find('[data-testid="rhythm-action-drink"]').exists()).toBe(false)
    await w.setProps({ room: { ...room, direct: false } })
    expect(w.find('.im-rhythm-bar').exists()).toBe(false)
    expect(w.find('[data-testid="rhythm-pill-water"]').exists()).toBe(false)
  })

  it('仅在私聊水滴消息进入可见区域后播放一次，重新打开不重播', async () => {
    const scope = crypto.randomUUID()
    let notify!: (entries: { intersectionRatio: number }[]) => void
    vi.stubGlobal('IntersectionObserver', class {
      constructor(fn: typeof notify) { notify = fn }
      observe() {}
      disconnect() {}
    })
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      w = mount(WaterMessageEffect, { props: { scope, seq: 7, visible: false } })
      notify([{ intersectionRatio: 1 }])
      await vi.advanceTimersByTimeAsync(300)
      expect(w.find('.water-ripple').exists()).toBe(false)
      notify([{ intersectionRatio: 0 }])
      await w.setProps({ visible: true })
      await vi.advanceTimersByTimeAsync(300)
      expect(w.find('.water-ripple').exists()).toBe(false)
      notify([{ intersectionRatio: 1 }])
      await vi.advanceTimersByTimeAsync(300)
      expect(w.find('.water-ripple').exists()).toBe(true)
      w.unmount()
      w = mount(WaterMessageEffect, { props: { scope, seq: 7, visible: true } })
      notify([{ intersectionRatio: 1 }])
      await vi.advanceTimersByTimeAsync(300)
      expect(w.find('.water-ripple').exists()).toBe(false)
    } finally {
      vi.useRealTimers()
      localStorage.removeItem('wao.im.water.seen.' + scope)
    }
  })

  const readyPeople = [
    {
      roomId: 'r',
      memberId: 'b',
      name: '我',
      joinedSeq: 0,
      readSeq: 0,
      lastWaterAt: 0,
      lastReadyAt: null,
      lastOfflineAt: null,
    },
    {
      roomId: 'r',
      memberId: 'other',
      name: '对方',
      joinedSeq: 0,
      readSeq: 0,
      lastWaterAt: 0,
      lastReadyAt: new Date(2020, 5, 8, 8, 5).getTime(),
      lastOfflineAt: null,
    },
  ]

  it('私聊顶栏并列渲染喝水与就位，确认就位后进入五分钟倒计时并发送仪式感消息', async () => {
    vi.spyOn(api, 'messages').mockResolvedValue(page(1, 0))
    const send = vi.spyOn(api, 'send').mockResolvedValue(1)
    const result = defer<number>()
    const record = vi.spyOn(api, 'recordReady').mockReturnValueOnce(result.promise).mockRejectedValueOnce(new Error('offline'))
    await start()
    await w.setProps({ people: readyPeople })
    expect(w.find('.im-direct-statuses .im-rhythm-bar').exists()).toBe(true)
    expect(w.find('[data-testid="rhythm-pill-water"]').exists()).toBe(true)
    expect(w.find('[data-testid="rhythm-pill-meditate"]').exists()).toBe(true)
    const readyPill = w.get('[data-testid="rhythm-pill-ready"]')
    expect(readyPill.text()).toContain('未就位')
    await readyPill.trigger('click')
    const button = w.get('[data-testid="rhythm-action-ready"]')
    expect(w.findAll('[data-testid="rhythm-panel-ready"] .rhythm-pop-actions button').map(b => b.text())).toEqual(['我就位了', '提醒就位'])
    expect(w.find('[data-testid="rhythm-action-offline"]').exists()).toBe(false)
    const ownRow = () => w.findAll('[data-testid="rhythm-panel-ready"] .rhythm-compare-row')[0]!
    const peerRow = () => w.findAll('[data-testid="rhythm-panel-ready"] .rhythm-compare-row')[1]!
    expect(peerRow().text()).toContain('跨日已重置')
    expect(peerRow().attributes('title')).toContain('2020年6月8日 08:05')
    expect(ownRow().text()).toContain('未记录')
    await button.trigger('click')
    await button.trigger('click')
    expect(record).toHaveBeenCalledTimes(1)
    expect(record).toHaveBeenCalledWith('r', 'b')
    expect(send).not.toHaveBeenCalled()
    await w.get('textarea').setValue('还没写完')
    const confirmed = Date.now()
    result.resolve(confirmed)
    await flushPromises()
    expect(readyPill.text()).toContain('已就位')
    expect(readyPill.classes()).toContain('is-ready')
    expect(ownRow().text()).toContain('今日已就位')
    expect(ownRow().text()).not.toContain('未记录')
    expect(w.find('[data-testid="rhythm-action-ready"]').exists()).toBe(false)
    expect(w.get('[data-testid="rhythm-action-offline"]').attributes('disabled')).toBeUndefined()
    await useReadyStatus().checkIn(room, null)
    expect(record).toHaveBeenCalledTimes(1)
    expect(send).toHaveBeenCalledTimes(1)
    expect(send.mock.calls[0]![0]).toBe('r')
    expect(send.mock.calls[0]![1]).toMatchObject({ body: '[就位] 我就位了，进入 AI Building 状态！' })
    expect(w.get('textarea').element.value).toBe('还没写完')
  })

  it('当日已就位互斥禁用二次就位，跨 Asia/Shanghai 零点自动重置可重新就位，失败可重试且 409 刷新不发消息', async () => {
    vi.spyOn(api, 'messages').mockResolvedValue(page(1, 0))
    const send = vi.spyOn(api, 'send').mockResolvedValue(1)
    const record = vi
      .spyOn(api, 'recordReady')
      .mockRejectedValueOnce(Error('offline'))
      .mockRejectedValueOnce(Object.assign(Error('当前已处于就位状态，请先下线后再重新就位'), { status: 409 }))
    const at = Date.parse('2026-12-16T20:36:00+08:00')
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    try {
      vi.setSystemTime(Date.parse('2026-12-16T23:59:58+08:00'))
      await start()
      await w.setProps({ people: readyPeople.map(p => p.memberId === 'b' ? { ...p, lastReadyAt: at } : p) })
      const readyPill = w.get('[data-testid="rhythm-pill-ready"]')
      expect(readyPill.text()).toContain('已就位')
      expect(readyPill.text()).toContain('20:36')
      await readyPill.trigger('click')
      expect(w.find('[data-testid="rhythm-action-ready"]').exists()).toBe(false)
      expect(w.get('[data-testid="rhythm-panel-ready"]').text()).toContain('今日已就位')
      expect(w.get('[data-testid="rhythm-panel-ready"]').text()).toContain('20:36')
      expect(w.get('[data-testid="rhythm-action-offline"]').attributes('disabled')).toBeUndefined()
      expect(w.get('[data-testid="rhythm-action-remind-ready"]').attributes('disabled')).toBeUndefined()

      // 跨过 Asia/Shanghai 零点后自动重置为今日未就位，仅「我就位了」可点击
      await vi.advanceTimersByTimeAsync(2000)
      await flushPromises()
      expect(readyPill.text()).toContain('未就位')
      expect(w.find('[data-testid="rhythm-action-offline"]').exists()).toBe(false)
      const button = w.get('[data-testid="rhythm-action-ready"]')
      expect(button.attributes('disabled')).toBeUndefined()

      // 首次请求失败不占状态，重试遇 409 刷新会话且不发消息
      await button.trigger('click')
      await flushPromises()
      expect(w.get('[data-testid="rhythm-action-ready"]').attributes('disabled')).toBeUndefined()
      await w.get('[data-testid="rhythm-action-ready"]').trigger('click')
      await flushPromises()
      expect(useConversations().refresh).toHaveBeenCalled()
      expect(record).toHaveBeenCalledTimes(2)
      expect(send).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })

  it('提醒就位独立发送上次就位时间与间隔，防止连点，不改草稿或本人记录', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    try {
      vi.setSystemTime(new Date(2026, 11, 19, 23, 7, 0))
      vi.spyOn(api, 'messages').mockResolvedValue(page(1, 0))
      const ack = defer<number>()
      const send = vi.spyOn(api, 'send').mockReturnValue(ack.promise)
      const record = vi.spyOn(api, 'recordReady')
      await start()
      const peerLastReadyAt = new Date(2026, 11, 19, 14, 49, 0).getTime()
      await w.setProps({
        people: readyPeople.map(p => p.memberId === 'other' ? { ...p, lastReadyAt: peerLastReadyAt } : p),
      })
      await w.get('textarea').setValue('还没写完')
      await w.get('[data-testid="rhythm-pill-ready"]').trigger('click')
      const button = w.get('[data-testid="rhythm-action-remind-ready"]')
      expect(button.attributes('aria-label')).toBe('提醒对方就位')
      await button.trigger('click')
      await button.trigger('click')
      expect(button.text()).toBe('发送中…')
      expect(send).toHaveBeenCalledTimes(1)
      expect(send.mock.calls[0]![0]).toBe('r')
      expect(send.mock.calls[0]![1]).toMatchObject({
        body: '[就位] 快就位呀～上次就位还是 14:49（已经 8 小时 18 分钟没就位啦）',
      })
      ack.resolve(1)
      await flushPromises()
      expect(button.text()).toBe('已提醒')
      expect(w.get('textarea').element.value).toBe('还没写完')
      expect(record).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })

  it('我就位了与我下线了严格互斥切换，未就位时下线禁用，且对方按最新时间切换展示', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    try {
      const { clearToasts, useToastHost } = await import('@/composables/toast')
      clearToasts()
      const base = Date.parse('2026-12-20T22:12:00+08:00')
      vi.setSystemTime(base)
      vi.spyOn(api, 'messages').mockResolvedValue(page(1, 0))
      const send = vi.spyOn(api, 'send').mockResolvedValue(1)
      const recordReady = vi.spyOn(api, 'recordReady')
        .mockResolvedValueOnce(base)
        .mockRejectedValueOnce(Object.assign(new Error('当前已处于就位状态，请先下线后再重新就位'), { status: 409 }))
      const recordOff = vi.spyOn(api, 'recordOffline').mockResolvedValueOnce(base + 2000)
      await start()
      await w.setProps({
        people: [
          { roomId: 'r', memberId: 'b', name: '我', joinedSeq: 0, readSeq: 0, lastWaterAt: 0, lastReadyAt: null, lastOfflineAt: null },
          { roomId: 'r', memberId: 'other', name: '对方', joinedSeq: 0, readSeq: 0, lastWaterAt: 0, lastReadyAt: base - 600_000, lastOfflineAt: base - 60_000 },
        ],
      })
      const readyPill = w.get('[data-testid="rhythm-pill-ready"]')
      expect(readyPill.text()).toContain('未就位')
      expect(readyPill.attributes('title')).toContain('下线 22:11')
      expect(w.get('[data-testid="rhythm-pill-summary"]').attributes('aria-label')).toContain('未就位')

      await readyPill.trigger('click')
      const rows = () => w.findAll('[data-testid="rhythm-panel-ready"] .rhythm-compare-row')
      const peerRow = rows()[1]!
      expect(peerRow.text()).toContain('已下线')
      expect(peerRow.text()).toContain('22:11')
      expect(peerRow.find('.rhythm-state-dot.is-offline').exists()).toBe(true)

      // 未就位时仅展示「我就位了」，严格互斥不提供下线入口且 store 拦截下线调用
      expect(w.get('[data-testid="rhythm-action-ready"]').attributes('disabled')).toBeUndefined()
      expect(w.find('[data-testid="rhythm-action-offline"]').exists()).toBe(false)
      await useReadyStatus().checkOut(room, null, null)
      expect(recordOff).not.toHaveBeenCalled()

      // 点击「我就位了」后切换为已就位态，仅提供「我下线了」
      await w.get('[data-testid="rhythm-action-ready"]').trigger('click')
      await flushPromises()
      expect(recordReady).toHaveBeenCalledWith('r', 'b')
      expect(send.mock.calls[0]![1]).toMatchObject({ body: '[就位] 我就位了，进入 AI Building 状态！' })
      expect(readyPill.text()).toContain('已就位')
      expect(readyPill.text()).toContain('22:12')
      expect(readyPill.classes()).toContain('is-ready')
      expect(w.find('[data-testid="rhythm-action-ready"]').exists()).toBe(false)
      expect(w.get('[data-testid="rhythm-action-offline"]').attributes('disabled')).toBeUndefined()
      expect(rows()[0]!.text()).toContain('今日已就位')
      expect(rows()[0]!.text()).toContain('22:12')
      expect(rows()[0]!.find('.rhythm-state-dot.is-ready').exists()).toBe(true)

      // 点击「我下线了」后切换为已下线态，重新提供「我就位了」
      vi.setSystemTime(base + 2000)
      await w.get('[data-testid="rhythm-action-offline"]').trigger('click')
      await flushPromises()
      expect(recordOff).toHaveBeenCalledWith('r', 'b')
      expect(send.mock.calls[1]![1]).toMatchObject({ body: '[下线] 我下线了，收工休息啦～' })
      expect(readyPill.text()).toContain('已下线')
      expect(readyPill.text()).toContain('22:12')
      expect(readyPill.classes()).toContain('is-offline')
      expect(readyPill.find('.ri-moon-clear-fill').exists()).toBe(true)
      expect(w.find('[data-testid="rhythm-action-offline"]').exists()).toBe(false)
      expect(w.get('[data-testid="rhythm-action-ready"]').attributes('disabled')).toBeUndefined()
      expect(rows()[0]!.text()).toContain('已下线')
      expect(rows()[0]!.text()).toContain('22:12')
      expect(rows()[0]!.find('.rhythm-state-dot.is-offline').exists()).toBe(true)

      // 重新点击「我就位了」若服务端返回 409 冲突时弹出清晰中文提示且不重发
      await w.get('[data-testid="rhythm-action-ready"]').trigger('click')
      await flushPromises()
      expect(useToastHost().items.some(item => item.text.includes('已处于就位状态'))).toBe(true)
      expect(send).toHaveBeenCalledTimes(2)
      clearToasts()
    } finally {
      vi.useRealTimers()
    }
  })

  it('旧服务端缺省 lastOfflineAt 时隐藏下线按钮，双缺省时仅展示提醒就位，群聊不出现私聊状态区', async () => {
    vi.spyOn(api, 'messages').mockResolvedValue(page(1, 0))
    await start()
    await w.setProps({ people: readyPeople.map(p => ({ ...p, lastOfflineAt: undefined })) })
    await w.get('[data-testid="rhythm-pill-ready"]').trigger('click')
    expect(w.find('[data-testid="rhythm-action-remind-ready"]').exists()).toBe(true)
    expect(w.get('[data-testid="rhythm-action-remind-ready"]').attributes('aria-label')).toBe('提醒对方就位')
    expect(w.find('[data-testid="rhythm-action-ready"]').exists()).toBe(true)
    expect(w.find('[data-testid="rhythm-action-offline"]').exists()).toBe(false)
    // 即使本人处于今日已就位态，旧服务端缺省 lastOfflineAt 仍隐藏下线按钮
    await w.setProps({
      people: readyPeople.map(p => ({
        ...p,
        lastReadyAt: p.memberId === 'b' ? Date.now() : p.lastReadyAt,
        lastOfflineAt: undefined,
      })),
    })
    expect(w.find('[data-testid="rhythm-action-remind-ready"]').exists()).toBe(true)
    expect(w.find('[data-testid="rhythm-action-ready"]').exists()).toBe(false)
    expect(w.find('[data-testid="rhythm-action-offline"]').exists()).toBe(false)
    await w.setProps({ people: readyPeople.map(p => ({ ...p, lastReadyAt: undefined, lastOfflineAt: undefined })) })
    expect(w.find('[data-testid="rhythm-action-remind-ready"]').exists()).toBe(true)
    expect(w.find('[data-testid="rhythm-action-ready"]').exists()).toBe(false)
    expect(w.find('[data-testid="rhythm-action-offline"]').exists()).toBe(false)
    await w.setProps({ room: { ...room, direct: false } })
    expect(w.find('.im-direct-statuses').exists()).toBe(false)
    expect(w.find('.im-rhythm-bar').exists()).toBe(false)
  })

  it('聊天记录从输入栏打开，点远期结果直接取上下文并保留搜索和草稿', async () => {
    const query = vi.spyOn(api, 'messages').mockImplementation(async (_, before, keyword) =>
      keyword ? page(9, 9) : before ? page(1, before - 1) : page(941, 1000))
    await start({ ...room, readSeq: 1000, lastSeq: 1000 })
    await w.get('textarea').setValue('草稿')
    await w.get('.im-compose-tools [aria-label="查找聊天记录"]').trigger('click')
    await flushPromises()
    await w.get('.chat-history input[type=search]').setValue('消息9')
    await w.get('.chat-history form').trigger('submit')
    await flushPromises()
    expect(w.get('.history-hit mark').text()).toBe('消息9')
    await w.get('.history-hit').trigger('click')
    await flushPromises()
    expect(query).toHaveBeenCalledWith('r', 39)
    expect(w.get('.im-message-located').attributes('data-seq')).toBe('9')
    expect(w.get('textarea').element.value).toBe('草稿')
    expect(w.get('.history-hit').attributes('aria-current')).toBe('true')
    await w.get('.chat-history').trigger('keydown.esc')
    expect(w.find('.chat-history').exists()).toBe(false)
  })

  it('记录按多附件、链接、日期和发送人筛选，排除撤回并丢弃慢响应', async () => {
    const sample = page(1, 4)
    sample.messages[0]!.body = '链接 https://example.org'
    sample.messages[1]!.senderId = 'b'
    sample.messages[1]!.fileName = '照片.jpg'
    sample.messages[1]!.mediaType = 'image/jpeg'
    sample.messages[2]!.recalled = true
    sample.messages[3]!.createdAt = '2026-12-08T08:05:00'
    sample.attachments = [{ seq: 2, idx: 1, fileName: '附件.pdf', mediaType: 'application/pdf' }]
    const pending = defer<api.Page>()
    vi.spyOn(api, 'messages').mockReturnValueOnce(pending.promise).mockResolvedValue(sample)
    w = mount(ChatHistoryPanel, { props: { room, rows: [], people: waterPeople, member: 'b' } })
    const tabs = w.findAll('nav button')
    await tabs[1]!.trigger('click')
    pending.resolve(page(10, 12))
    await flushPromises()
    expect(w.findAll('.history-hit')).toHaveLength(1)
    expect(w.get('.history-hit').text()).toContain('附件.pdf')
    await tabs[2]!.trigger('click')
    await flushPromises()
    expect(w.get('.history-hit').text()).toContain('照片.jpg')
    await tabs[3]!.trigger('click')
    await flushPromises()
    expect(w.get('.history-hit').text()).toContain('example.org')
    await tabs[0]!.trigger('click')
    await flushPromises()
    expect(w.findAll('.history-hit')).toHaveLength(3)
    await w.get('input[type=date]').setValue('2026-12-09')
    await flushPromises()
    expect(w.findAll('.history-hit')).toHaveLength(2)
    await w.get('select').setValue('b')
    await flushPromises()
    expect(w.findAll('.history-hit')).toHaveLength(1)
    await w.setProps({ rows: [{ ...sample.messages[1]!, recalled: true }] })
    expect(w.findAll('.history-hit')).toHaveLength(0)
  })

  it('日期查找跨过多页历史，失败可重试，保留加入边界', async () => {
    const query = vi.spyOn(api, 'messages').mockRejectedValueOnce(new Error('offline')).mockImplementation(async (_, before = 1001) => {
      const result = page(Math.max(101, before - 60), before - 1)
      for (const m of result.messages)
        m.createdAt = m.seq < 121 ? '2026-12-08T13:00:00' : '2026-12-09T12:00:00'
      return result
    })
    w = mount(ChatHistoryPanel, { props: { room: { ...room, joinedSeq: 100, lastSeq: 1000 }, rows: [], people: waterPeople, member: 'b' } })
    await flushPromises()
    await w.get('[role=alert] button').trigger('click')
    await flushPromises()
    expect(w.findAll('.history-hit')).toHaveLength(60)
    await w.get('input[type=date]').setValue('2026-12-08')
    await flushPromises()
    expect(w.findAll('.history-hit')).toHaveLength(20)
    expect(w.get('.history-hit').text()).toContain('消息101')
    expect(query.mock.calls.length).toBeLessThan(13)
  })

  it('单聊标题显示对方版本号，未升级时点击仅预填提醒不自动发送', async () => {
    vi.spyOn(api, 'messages').mockResolvedValue(page(1, 0))
    const send = vi.spyOn(api, 'send').mockResolvedValue(1)
    const store = useConversations()
    store.state = { ...store.state, latestClientVersion: '2.0.0-alpha.1537' }
    w = mount(RoomThread, {
      props: {
        room,
        title: '测试',
        people: [
          {
            roomId: 'r',
            memberId: 'other',
            name: '对方',
            joinedSeq: 0,
            readSeq: 0,
            clientVersion: '2.0.0-alpha.1536',
            clientPlatform: 'mac',
            clientOutdated: true,
          },
        ],
        contacts: [],
        visible: true,
      },
    })
    await flushPromises()
    await w.get('.im-device').trigger('click')
    const badge = w.get('.im-peer-version-outdated')
    expect(w.get('.im-peer-version').text()).toContain('v2.0.0-alpha.1536')
    expect(badge.text()).toContain('未升级')
    await badge.trigger('click')
    await flushPromises()
    expect((w.get('textarea').element as HTMLTextAreaElement).value).toContain('2.0.0-alpha.1536')
    expect((w.get('textarea').element as HTMLTextAreaElement).value).toContain('2.0.0-alpha.1537')
    expect(send).not.toHaveBeenCalled()
  })

  it('群主点击群名原地进入编辑态并支持回车保存与 Esc 取消', async () => {
    vi.spyOn(api, 'messages').mockResolvedValue(page(1, 0))
    const configure = vi.spyOn(api, 'configure').mockResolvedValue()
    const groupRoom: api.Room = { ...room, direct: false, ownerId: 'b', title: '新群聊' }
    await start(groupRoom)

    await w.get('button.im-name-editable').trigger('click')
    const input = w.get('input.im-name-input')
    expect((input.element as HTMLInputElement).value).toBe('新群聊')
    await input.setValue('前端沟通群')
    await input.trigger('keydown.enter')
    await flushPromises()
    expect(configure).toHaveBeenCalledWith('r', { title: '前端沟通群' })

    await w.get('button.im-name-editable').trigger('click')
    await w.get('input.im-name-input').setValue('放弃修改')
    await w.get('input.im-name-input').trigger('keydown.esc')
    expect(w.find('input.im-name-input').exists()).toBe(false)
    expect(configure).toHaveBeenCalledTimes(1)
  })

  it('宽屏打开右侧抽屉时仍可自动触发已读回执，不显示读至此处按钮', async () => {
    const history = page(1, 3)
    vi.spyOn(api, 'messages').mockResolvedValue(history)
    const read = vi.spyOn(api, 'read').mockResolvedValue()
    vi.spyOn(api, 'send').mockResolvedValue(4)
    const bounds = (top: number, bottom: number) =>
      ({ top, bottom, height: bottom - top }) as DOMRect
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: HTMLElement,
    ) {
      const seq = Number(this.dataset.seq)
      return seq ? bounds((seq - 1) * 20, seq * 20) : bounds(0, 200)
    })
    await start({ ...room, direct: false, ownerId: 'b', unread: 2, lastSeq: 3, readSeq: 1 })
    expect(w.text()).not.toContain('读至此处')
    expect(read).toHaveBeenCalledWith('r', 3)

    await w.get('[aria-label="会话设置"]').trigger('click')
    await flushPromises()
    expect(w.find('.im-drawer').exists()).toBe(true)

    vi.spyOn(api, 'messages').mockResolvedValue(page(1, 4))
    await w.setProps({
      room: { ...room, direct: false, ownerId: 'b', unread: 1, lastSeq: 4, readSeq: 3 },
    })
    await flushPromises()
    expect(read).toHaveBeenCalledWith('r', 4)

    await w.get('textarea').setValue('已读回复')
    await w.get('[aria-label="发送"]').trigger('click')
    await flushPromises()
    expect(read).toHaveBeenCalled()
  })

  it('前台停留在底部无需操作即自动已读新消息，翻看历史时不误标已读并显示回底按钮', async () => {
    const messages = vi.spyOn(api, 'messages').mockResolvedValueOnce(page(1, 2)).mockResolvedValueOnce(page(1, 3)).mockResolvedValueOnce(page(1, 4))
    const read = vi.spyOn(api, 'read').mockResolvedValue()
    const bounds = (top: number, bottom: number) =>
      ({ top, bottom, height: bottom - top }) as DOMRect
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: HTMLElement,
    ) {
      const seq = Number(this.dataset.seq)
      return seq ? bounds((seq - 1) * 20, seq * 20) : bounds(0, 200)
    })

    await start({ ...room, unread: 0, lastSeq: 2, readSeq: 2 })
    expect(read).not.toHaveBeenCalled()
    expect(w.text()).not.toContain('读至此处')

    // 切走失焦再切回前台，停留在底部收到新消息，无需滚动或点击自动标已读
    window.dispatchEvent(new Event('blur'))
    await w.setProps({ room: { ...room, unread: 1, lastSeq: 3, readSeq: 2 } })
    await flushPromises()
    expect(read).toHaveBeenCalledWith('r', 3)
    expect(messages).toHaveBeenCalledTimes(2)

    // 模拟用户向上翻看历史记录（away = true）
    const log = w.get('[role="log"]').element as HTMLElement
    Object.defineProperty(log, 'scrollHeight', { value: 1000, configurable: true })
    Object.defineProperty(log, 'clientHeight', { value: 200, configurable: true })
    Object.defineProperty(log, 'scrollTop', { value: 100, writable: true, configurable: true })
    await w.get('[role="log"]').trigger('scroll')
    await w.setProps({ room: { ...room, unread: 1, lastSeq: 4, readSeq: 3 } })
    await flushPromises()
    expect(read).toHaveBeenCalledTimes(1)
    const backBtn = w.findAll('button').find((b) => b.text().includes('条新消息'))
    expect(backBtn?.exists()).toBe(true)

    await backBtn!.trigger('click')
    await flushPromises()
    expect(read).toHaveBeenCalledWith('r', 4)
  })

  it('消息工具栏的引用回复保留草稿，并在发送时带上原消息序号', async () => {
    vi.spyOn(api, 'messages').mockResolvedValue(page(1, 2))
    const send = vi.spyOn(api, 'send').mockResolvedValue(3)
    await start({ ...room, lastSeq: 2, readSeq: 2 })
    const draft = w.get<HTMLTextAreaElement>('textarea[aria-label="发送消息"]')
    await draft.setValue('已有草稿')
    const focus = vi.spyOn(draft.element, 'focus')
    expect(w.find('[aria-label="语音通话"], [aria-label="视频通话"]').exists()).toBe(false)
    const row = w.get('[data-seq="1"]')
    await row.trigger('pointerenter')
    await flushPromises()
    const tools = row.get<HTMLElement>('.im-hover-tools').element
    const reply = w.get('[data-seq="1"] .im-hover-tools .im-quick-reply')
    expect(tools.getAttribute('aria-label')).toBe('消息快捷操作')
    expect(reply.attributes('aria-label')).toBe('引用回复')
    await reply.trigger('click')
    expect(w.get('.im-quote-compose strong').text()).toBe('另一人')
    expect(w.get('.im-quote-compose .im-quote-excerpt').text()).toBe('消息1')
    await w.get('[aria-label="取消引用"]').trigger('click')
    expect(w.find('.im-quote-compose').exists()).toBe(false)
    await reply.trigger('click')
    expect(draft.element.value).toBe('已有草稿')
    expect(focus).toHaveBeenCalled()
    expect(send).not.toHaveBeenCalled()

    await w.get('[aria-label="发送"]').trigger('click')
    expect(send.mock.calls[0]?.[1]).toMatchObject({ reply: 1, body: '已有草稿' })
  })

  it('单击撤回后只等待写入，在原位置显示提示并可恢复正文到已有草稿', async () => {
    const history = page(1, 3)
    Object.assign(history.messages[0]!, { senderId: 'b', author: '我', body: '待撤回原文' })
    Object.assign(history.messages[1]!, { replySeq: 1, quote: '待撤回原文' })
    Object.assign(history.messages[2]!, { recalled: true, body: '' })
    const messages = vi.spyOn(api, 'messages').mockResolvedValue(history)
    const response = defer<void>()
    const recall = vi.spyOn(api, 'change').mockReturnValue(response.promise)
    const store = useConversations()
    const currentRoom = { ...room, lastSeq: 3, readSeq: 3 }
    store.state = { ...store.state, rooms: [currentRoom] }
    await start(currentRoom)
    const reads = messages.mock.calls.length
    const refreshes = vi.mocked(store.refresh).mock.calls.length
    const composer = w.get<HTMLTextAreaElement>('textarea[aria-label="发送消息"]')
    await composer.setValue('已有草稿')

    await w.get('[data-seq="1"]').trigger('contextmenu')
    await flushPromises()
    const recallButton = document.body.querySelector<HTMLButtonElement>('[role="menuitem"][aria-label="撤回消息"]')!
    recallButton.click()
    expect(recall).toHaveBeenCalledWith('r', history.messages[0], '', true)
    expect(document.querySelector('[role="dialog"][aria-label="撤回消息"]')).toBeNull()
    response.resolve()
    await flushPromises()

    const note = w.get('[data-seq="1"].im-recalled')
    expect(note.text()).toContain('你撤回了一条消息')
    expect(note.text()).not.toContain('待撤回原文')
    expect(w.get('[data-seq="2"] .im-quote-excerpt').text()).toBe('消息已撤回')
    expect(w.get('[data-seq="3"]').text()).toContain('另一人撤回了一条消息')
    expect(w.get('[data-seq="3"]').find('.im-reedit').exists()).toBe(false)
    expect(messages).toHaveBeenCalledTimes(reads)
    expect(store.refresh).toHaveBeenCalledTimes(refreshes)
    expect(store.recentPage(currentRoom)?.page.messages[0]?.body).toBe('')

    await note.get('.im-reedit').trigger('click')
    await flushPromises()
    expect(composer.element.value).toBe('已有草稿\n待撤回原文')

    await composer.setValue('富文本草稿')
    await w.get('button[aria-label="文本格式"]').trigger('click')
    await flushPromises()
    await note.get('.im-reedit').trigger('click')
    await flushPromises()
    const paragraphs = w.get('[aria-label="编辑消息正文"]').findAll('p')
    expect(paragraphs.map(paragraph => paragraph.text())).toEqual(['富文本草稿', '待撤回原文'])
  })

  it('引用图片消息展示缩略图，不再显示 image.png', async () => {
    const history = page(1, 2)
    Object.assign(history.messages[0]!, {
      body: '',
      fileName: 'image.png',
      mediaType: 'image/png',
    })
    Object.assign(history.messages[1]!, {
      body: '飞书的不可以',
      replySeq: 1,
      quote: '[图片]',
      quoteAuthor: '另一人',
      quoteFileName: 'image.png',
      quoteMediaType: 'image/png',
    })
    vi.spyOn(api, 'messages').mockResolvedValue(history)
    await start({ ...room, lastSeq: 2 })
    const quoteBtn = w.get('article[data-seq="2"] .im-quote')
    expect(quoteBtn.find('img.im-quote-thumb').attributes('src')).toBe('/api/conversations/r/files/1')
    expect(quoteBtn.get('strong').text()).toBe('另一人')
    expect(quoteBtn.get('.im-quote-excerpt').text()).toBe('[图片]')
    expect(quoteBtn.text()).not.toContain('image.png')
    await quoteBtn.trigger('click')
    await flushPromises()
    expect(w.get('[data-seq="1"]').classes()).toContain('im-message-located')
  })

  it('冷启动挂起网络请求期间，本机缓存到达后立即渲染消息不再提示加载中', async () => {
    const store = useConversations()
    const r = { ...room, lastSeq: 12, joinedSeq: 0 }
    store.state = { ...store.state, rooms: [r] }
    const pending = defer<api.Page>()
    vi.spyOn(api, 'messages').mockReturnValue(pending.promise)
    await start(r)
    expect(w.find('.im-caption[aria-busy="true"]').exists()).toBe(true)
    expect(w.text()).not.toContain('正在读取消息')
    store.rememberPage(r, page(11, 12))
    await flushPromises()
    expect(w.text()).not.toContain('正在读取消息')
    expect(w.find('[data-seq="12"]').exists()).toBe(true)
    pending.resolve(page(11, 12))
    await flushPromises()
  })

  it('切离消息页签隐藏保活期间若停留在历史记录，切回时保持阅读位置不跳底', async () => {
    vi.spyOn(api, 'messages').mockResolvedValue(page(1, 20))
    await start({ ...room, lastSeq: 20 })
    const log = w.get('[role="log"]').element as HTMLElement
    Object.defineProperty(log, 'scrollHeight', { value: 1200, configurable: true })
    Object.defineProperty(log, 'clientHeight', { value: 300, configurable: true })
    Object.defineProperty(log, 'scrollTop', { value: 240, writable: true, configurable: true })
    await w.get('[role="log"]').trigger('scroll')
    await w.setProps({ visible: false })
    await flushPromises()
    await w.setProps({ visible: true })
    await flushPromises()
    expect(log.scrollTop).toBe(240)
  })

  it('同一成员对同一消息可同时贴多个不同表情且互不覆盖，支持单独取消与失败回滚', async () => {
    const history = page(1, 1)
    vi.spyOn(api, 'messages').mockResolvedValue(history)
    const reactSpy = vi.spyOn(api, 'react').mockResolvedValue()
    await start({ ...room, lastSeq: 1 })
    await w.setProps({
      people: [
        { roomId: 'r', memberId: 'b', name: '我', joinedSeq: 0, readSeq: 1 },
        { roomId: 'r', memberId: 'other', name: '另一人', joinedSeq: 0, readSeq: 1 },
      ],
    })

    await w.get('article[data-seq="1"]').trigger('pointerenter')
    await flushPromises()
    w.get('article[data-seq="1"] button[aria-label="点赞"]').element.dispatchEvent(
      new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }),
    )
    await flushPromises()
    expect(reactSpy).toHaveBeenNthCalledWith(1, 'r', 1, '👍', true)

    await w.get('article[data-seq="1"] button[aria-label="更多表情"]').trigger('click')
    await flushPromises()
    const paletteBtn = document.body.querySelector<HTMLButtonElement>('.im-reaction-palette button[aria-label="OK"]')
      ?? document.body.querySelector<HTMLButtonElement>('.im-reaction-palette .im-reaction-grid button:first-child')!
    const chosenLabel = paletteBtn.getAttribute('aria-label') || 'OK'
    paletteBtn.click()
    await flushPromises()

    const chips = w.findAll('article[data-seq="1"] .im-reaction-chips button')
    expect(chips).toHaveLength(2)
    expect(chips[0]?.attributes('aria-pressed')).toBe('true')
    expect(chips[1]?.attributes('aria-pressed')).toBe('true')
    expect(reactSpy).toHaveBeenCalledTimes(2)
    expect(chosenLabel).toBeTruthy()

    // 取消其中一个表情不影响另一个
    await chips[0]!.trigger('click')
    await flushPromises()
    expect(reactSpy).toHaveBeenNthCalledWith(3, 'r', 1, '👍', false)
    expect(w.findAll('article[data-seq="1"] .im-reaction-chips button')).toHaveLength(1)

    // 新增失败只回滚当前操作，保留已有表情
    reactSpy.mockRejectedValueOnce(new Error('操作失败'))
    w.get('article[data-seq="1"] button[aria-label="点赞"]').element.dispatchEvent(
      new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }),
    )
    await flushPromises()
    expect(w.findAll('article[data-seq="1"] .im-reaction-chips button')).toHaveLength(1)
  })

  it('悬浮操作浮层固定在气泡侧边顶部且为己方已读回执留出间距，极窄容器回退上方', async () => {
    const { readFileSync } = await import('node:fs')
    const { resolve } = await import('node:path')
    const css = readFileSync(resolve(process.cwd(), 'src/styles/communication.css'), 'utf8')
    const stream = { left: 257, right: 1034, top: 120, bottom: 727 }
    const tools = { width: 254, height: 28 }
    const short = { left: 749, right: 955, top: 379, bottom: 416 }
    expect(chatToolPlacement(stream, short, tools, true, true, false)).toEqual({ left: -280, top: 0, beside: true })
    const long = { ...short, left: 365 }
    expect(chatToolPlacement(stream, long, tools, true, true, false)).toEqual({ left: 336, top: -32, beside: false })
    const received = { left: 322, right: 835, top: 128, bottom: 280 }
    expect(chatToolPlacement(stream, received, tools, false, false, false)).toEqual({ left: 0, top: 156, beside: false })
    const tall = { ...received, top: -240, bottom: 890 }
    expect(chatToolPlacement(stream, tall, tools, false, false, true).top + tall.top).toBe(124)
    expect(css).toContain('@container message-stream (max-width: 560px)')
    expect(css).toContain('.im-bubble .im-image-open.is-loading')
  })

  it('图片消息不使用 lazy 加载并在解码前保留占位态防止塌缩为空白蓝块', async () => {
    const history = page(1, 1)
    Object.assign(history.messages[0]!, { fileName: 'pic.png', mediaType: 'image/png', body: '' })
    vi.spyOn(api, 'messages').mockResolvedValue(history)
    await start({ ...room, lastSeq: 1 })
    const btn = w.get('article[data-seq="1"] button.im-image-open')
    const img = btn.get('img')
    expect(img.attributes('loading')).toBeUndefined()
    expect(btn.classes()).toContain('is-loading')
    await img.trigger('load')
    await flushPromises()
    expect(btn.classes()).not.toContain('is-loading')
  })

  it('长引用与正文共用滚动区，输入末尾跟随光标，编辑中段时不跳到底部', async () => {
    vi.spyOn(api, 'messages').mockResolvedValue(page(1, 1))
    await start({ ...room, lastSeq: 1, readSeq: 1 }, document.body)
    await w.get('[data-seq="1"]').trigger('pointerenter')
    await flushPromises()
    await w.get('[data-seq="1"] .im-quick-reply').trigger('click')
    const viewport = w.get<HTMLElement>('.im-compose-scroll')
    expect(viewport.find('.im-quote-compose').exists()).toBe(true)
    expect(viewport.find('.im-compose-tools').exists()).toBe(false)
    const input = viewport.get<HTMLTextAreaElement>('textarea')
    Object.defineProperty(viewport.element, 'scrollHeight', { value: 720 })
    Object.defineProperty(input.element, 'scrollHeight', { value: 650 })
    input.element.focus()
    await input.setValue('连续输入'.repeat(80))
    await new Promise((r) => requestAnimationFrame(r))
    await flushPromises()
    expect(input.element.style.height).toBe('650px')
    expect(viewport.element.scrollTop).toBe(720)
    viewport.element.scrollTop = 50
    input.element.setRangeText('修改', 5, 6, 'end')
    await input.trigger('input')
    await new Promise((r) => requestAnimationFrame(r))
    await flushPromises()
    expect(viewport.element.scrollTop).toBe(50)
  })

  it('聊天输入框支持单行纤薄态与多行稳态切换、发送拆分按钮激活、框外提示及顶缘拖拽调高', async () => {
    vi.spyOn(api, 'messages').mockResolvedValue(page(1, 0))
    await start({ ...room, lastSeq: 0 })

    const compose = w.get('.im-compose')
    const sendGroup = w.get('.im-send-group')
    const textarea = w.get<HTMLTextAreaElement>('textarea[aria-label="发送消息"]')

    expect(compose.classes()).not.toContain('im-multiline')
    expect(sendGroup.classes()).not.toContain('ready')
    expect(w.find('.im-compose-hint').exists()).toBe(false)

    await textarea.setValue('单行消息')
    expect(sendGroup.classes()).toContain('ready')
    expect(compose.classes()).not.toContain('im-multiline')

    await textarea.setValue('第一行\n第二行')
    expect(compose.classes()).toContain('im-multiline')
    expect(w.get('.im-compose-hint').text()).toBe('Shift + Enter 换行')

    await textarea.setValue('')
    expect(compose.classes()).not.toContain('im-multiline')
    expect(sendGroup.classes()).not.toContain('ready')
    expect(w.find('.im-compose-hint').exists()).toBe(false)

    const resizer = w.get('.im-compose-resizer')
    const down = new MouseEvent('pointerdown', { button: 0, clientY: 500, bubbles: true })
    resizer.element.dispatchEvent(down)
    window.dispatchEvent(new MouseEvent('pointermove', { clientY: 420 }))
    await flushPromises()
    expect(compose.classes()).toContain('im-multiline')
    expect(compose.attributes('style')).toContain('height:')
    window.dispatchEvent(new MouseEvent('pointerup'))
    await resizer.trigger('dblclick')
    expect(compose.attributes('style') ?? '').not.toContain('height:')
  })

  it('刚发出的消息未拿到未读回执前即可右键与点表情，并在确认后平滑排队同步', async () => {
    vi.spyOn(api, 'messages').mockResolvedValue(page(1, 0))
    const ack = defer<number>()
    vi.spyOn(api, 'send').mockReturnValueOnce(ack.promise)
    const reactSpy = vi.spyOn(api, 'react').mockResolvedValue()
    w = mount(RoomThread, {
      attachTo: document.body,
      props: {
        room,
        title: room.title,
        people: [{ roomId: 'r', memberId: 'other', name: '对方', joinedSeq: 0, readSeq: 0 }],
        contacts: [],
        visible: true,
      },
    })
    await flushPromises()

    await w.get('[aria-label="发送消息"]').setValue('丝滑发送消息')
    await w.get('[aria-label="发送"]').trigger('click')
    await flushPromises()

    const sending = w.get('[data-outgoing="sending"]')
    await sending.trigger('pointerenter')
    await flushPromises()
    expect(sending.find('.im-hover-tools').exists()).toBe(true)
    expect(sending.find('.im-receipt').exists()).toBe(false)

    sending
      .get('.im-hover-tools button[aria-label="点赞"]')
      .element.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }))
    await flushPromises()
    expect(reactSpy).not.toHaveBeenCalled()
    expect(sending.get('.im-reaction-chips').text()).toContain('我')

    await sending.trigger('contextmenu', { clientX: 80, clientY: 80 })
    await flushPromises()
    expect(document.body.textContent).toContain('复制')
    expect(document.body.textContent).toContain('引用回复')
    expect(document.body.textContent).toContain('撤回消息')
    const menuReply = document.body.querySelector<HTMLButtonElement>('[role="menuitem"][aria-label="引用回复"]')!
    expect(menuReply.disabled).toBe(false)
    menuReply.click()
    await flushPromises()
    expect(document.body.querySelector('[role="menu"]')).toBeNull()
    expect(w.find('.im-quote-compose').exists()).toBe(true)
    expect(w.get('.im-quote-compose').text()).toContain('丝滑发送消息')
    await w.get('.im-quote-dismiss').trigger('click')

    await sending.trigger('pointerenter')
    await flushPromises()
    await sending.get('.im-hover-tools .im-quick-reply').trigger('click')
    await flushPromises()
    expect(w.find('.im-quote-compose').exists()).toBe(true)
    expect(w.get('.im-quote-compose').text()).toContain('丝滑发送消息')
    await w.get('.im-quote-dismiss').trigger('click')

    ack.resolve(1)
    await flushPromises()

    const confirmed = w.get('[data-outgoing="confirmed"]')
    expect(reactSpy).toHaveBeenCalledTimes(1)
    expect(reactSpy).toHaveBeenCalledWith('r', 1, '👍', true)
    expect(confirmed.find('.im-reaction-chips').exists()).toBe(true)
    expect(confirmed.find('.im-receipt[data-status="未读"]').exists()).toBe(true)
  })

  it('并发过时快照返回时已添加的表情不会短暂消失，新快照到齐后平滑去重接管', async () => {
    const initial = page(1, 1)
    initial.messages[0]!.senderId = 'b'
    const staleRefresh = defer<api.Page>()
    const settledRefresh: api.Page = {
      ...initial,
      messages: initial.messages.map((m) => ({ ...m })),
      reactions: [{ seq: 1, memberId: 'b', emoji: '👍' }],
    }
    vi.spyOn(api, 'messages')
      .mockResolvedValueOnce(initial)
      .mockReturnValueOnce(staleRefresh.promise)
      .mockResolvedValueOnce(settledRefresh)
    const reactDeferred = defer<void>()
    vi.spyOn(api, 'react').mockReturnValueOnce(reactDeferred.promise)

    w = mount(RoomThread, {
      attachTo: document.body,
      props: {
        room: { ...room, lastSeq: 1 },
        title: room.title,
        people: [{ roomId: 'r', memberId: 'b', name: '我', joinedSeq: 0, readSeq: 1 }],
        contacts: [],
        visible: true,
      },
    })
    await flushPromises()

    await w.setProps({ visible: false })
    await w.setProps({ visible: true })
    await flushPromises()

    await w.get('[data-seq="1"]').trigger('pointerenter')
    await flushPromises()
    w.get('[data-seq="1"] .im-hover-tools button[aria-label="点赞"]')
      .element.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }))
    await flushPromises()
    expect(w.findAll('[data-seq="1"] .im-reaction-chips button')).toHaveLength(1)

    reactDeferred.resolve()
    await flushPromises()

    staleRefresh.resolve({
      ...initial,
      messages: initial.messages.map((m) => ({ ...m })),
      reactions: [],
    })
    await flushPromises()

    expect(w.findAll('[data-seq="1"] .im-reaction-chips button')).toHaveLength(1)

    await w.setProps({ visible: false })
    await w.setProps({ visible: true })
    await flushPromises()

    expect(w.findAll('[data-seq="1"] .im-reaction-chips button')).toHaveLength(1)
  })

  it('点击消息输入区空白或内边距即可聚焦编辑区并伸展完整宽度，且不干扰工具栏操作', async () => {
    vi.spyOn(api, 'messages').mockResolvedValue(page(1, 0))
    await start({ ...room, lastSeq: 0 }, document.body)

    const compose = w.get('.im-compose')
    const scroll = w.get('.im-compose-scroll')
    const textarea = w.get<HTMLTextAreaElement>('textarea[aria-label="发送消息"]')
    await textarea.setValue('你好')
    textarea.element.setSelectionRange(0, 0)
    textarea.element.blur()

    await scroll.trigger('click')
    await flushPromises()
    expect(document.activeElement).toBe(textarea.element)
    expect(textarea.element.selectionStart).toBe(2)

    textarea.element.blur()
    await compose.trigger('click')
    await flushPromises()
    expect(document.activeElement).toBe(textarea.element)

    const focusSpy = vi.spyOn(textarea.element, 'focus')
    await w.get('button[aria-label="表情"]').trigger('click')
    await flushPromises()
    expect(focusSpy).not.toHaveBeenCalled()

    await w.get('button[aria-label="文本格式"]').trigger('click')
    await flushPromises()
    const tiptap = w.get('.im-rich .tiptap').element as HTMLElement
    await vi.waitFor(() => expect(document.activeElement).toBe(tiptap))
    tiptap.blur()
    await scroll.trigger('click')
    await flushPromises()
    await vi.waitFor(() => expect(document.activeElement).toBe(tiptap))

    tiptap.blur()
    await compose.trigger('click')
    await flushPromises()
    await vi.waitFor(() => expect(document.activeElement).toBe(tiptap))

    const { readFileSync } = await import('node:fs')
    const { resolve } = await import('node:path')
    const css = readFileSync(resolve(process.cwd(), 'src/styles/communication.css'), 'utf8')
    expect(css).toContain('flex-direction: column;')
    expect(css).toContain('flex: 1 1 0%;')
    expect(css).toContain('.im-compose .im-rich {\n  display: block;\n  width: 100%;\n  min-width: 0;\n}')
  })

  it('纯图消息在 localFirst 下转任务立即在气泡底部显示待办标识，跨 reload 不丢失并在 sync 后收敛', async () => {
    localStorage.clear()
    try {
      const imagePage: api.Page = {
        messages: [
          {
            seq: 1,
            author: '我',
            senderId: 'b',
            createdAt: '2026-12-19T22:00:00',
            revision: 0,
            recalled: false,
            body: '',
            replySeq: null,
            quote: null,
            fileName: 'shot.png',
            mediaType: 'image/png',
          },
        ],
        reactions: [],
        conversions: [],
      }
      const messagesSpy = vi.spyOn(api, 'messages').mockResolvedValue(imagePage)
      const materializeSpy = vi.spyOn(api, 'materializeChatImages').mockResolvedValue([
        {
          seq: 1,
          idx: 0,
          id: 'img-todo-1',
          url: '/api/images/img-todo-1/raw',
          previewUrl: '/api/images/img-todo-1/preview',
          name: 'shot.png',
        },
      ])
      const desktopSync = vi.fn().mockResolvedValue(undefined)
      const recordDeferred = defer<api.MessageConversion[]>()
      const recordSpy = vi.spyOn(api, 'recordConversionsBatch').mockReturnValueOnce(recordDeferred.promise)
      addTask.mockReset().mockResolvedValueOnce({ task: { id: 'todo-img-1' }, persisted: true })
      window.waoDesktop = { localFirst: true, sync: desktopSync } as never

      await start({ ...room, lastSeq: 1, readSeq: 1 }, document.body)
      await w.get('[data-seq="1"]').trigger('pointerenter')
      await flushPromises()
      await w.get('[data-seq="1"] [aria-label="转待办"]').trigger('click')
      await flushPromises()
      expect(materializeSpy).toHaveBeenCalledWith('r', { target: 'todo', attachments: [{ seq: 1, idx: 0 }] })
      expect(addTask).toHaveBeenCalledWith(
        expect.objectContaining({
          title: 'shot.png',
          desc: expect.stringContaining('![shot.png](/api/images/img-todo-1/raw)'),
        }),
      )

      // 0ms 乐观显示在气泡底部 .im-bubble-meta-row 中
      expect(w.find('[data-seq="1"] .im-bubble .im-bubble-meta-row .im-conv-chip.is-todo').exists()).toBe(true)
      expect(w.get('[data-seq="1"] .im-conv-chip.is-todo').text()).toBe('待办')
      expect(desktopSync).toHaveBeenCalledWith('conversion')

      // 经历轮询返回空/无 conversions，乐观标识不消失
      messagesSpy.mockResolvedValueOnce({ ...imagePage, conversions: undefined })
      await w.setProps({ visible: false })
      await w.setProps({ visible: true })
      await flushPromises()
      expect(w.find('[data-seq="1"] .im-conv-chip.is-todo').exists()).toBe(true)

      // 服务端确认后收敛为真实记录且不重复
      recordDeferred.resolve([
        {
          id: 'srv-todo-1',
          seq: 1,
          kind: 'todo',
          status: 'active',
          creatorId: 'b',
          creatorName: '我',
          mine: true,
          accessible: true,
          targetId: 'todo-img-1',
          targetTitle: 'shot.png',
          targetStatus: '待办',
          targetRoute: '/todo?task=todo-img-1',
        },
      ])
      await flushPromises()
      expect(recordSpy).toHaveBeenCalledWith('r', { seqs: [1], kind: 'todo', targetId: 'todo-img-1' })
      expect(w.findAll('[data-seq="1"] .im-conv-chip.is-todo')).toHaveLength(1)
    } finally {
      delete window.waoDesktop
      localStorage.clear()
    }
  })

  it('多选纯图消息时底部工具条转任务可用，且转 Orca 遭遇 404 时保留乐观标识并只读展示', async () => {
    localStorage.clear()
    try {
      const imagePage: api.Page = {
        messages: [
          {
            seq: 1,
            author: '我',
            senderId: 'b',
            createdAt: '2026-12-19T22:00:00',
            revision: 0,
            recalled: false,
            body: '',
            replySeq: null,
            quote: null,
            fileName: 'shot.png',
            mediaType: 'image/png',
          },
        ],
        reactions: [],
        conversions: [],
      }
      vi.spyOn(api, 'messages').mockResolvedValue(imagePage)
      vi.spyOn(api, 'materializeChatImages').mockResolvedValue([
        {
          seq: 1,
          idx: 0,
          id: 'img-multi-1',
          url: '/api/images/img-multi-1/raw',
          previewUrl: '/api/images/img-multi-1/preview',
          name: 'shot.png',
        },
      ])
      vi.spyOn(api, 'recordConversionsBatch').mockRejectedValue({ response: { status: 404 } })
      vi.spyOn(http, 'post').mockRejectedValue({ response: { status: 404 } })
      addTask.mockReset().mockResolvedValueOnce({ task: { id: 'multi-img-todo' }, persisted: true })

      const openBot = vi.fn().mockResolvedValue(true)
      vi.stubGlobal('waoOrcaBridge', {
        listBots: vi.fn().mockResolvedValue({
          installed: true,
          running: true,
          bots: [{ id: 'bot-1', name: 'Demo Bot', agent: 'agy', paused: false, specialty: '', hasHomeChat: true, chatCount: 1 }],
        }),
        send: vi.fn().mockResolvedValue({
          ok: true,
          channel: 'agent_send',
          mode: 'home',
          botId: 'bot-1',
          botName: 'Demo Bot',
          handoffId: 'wao_img404',
        }),
        openBot,
      })

      await start({ ...room, lastSeq: 1, readSeq: 1 }, document.body)

      // 触发转到 Orca，即使 POST .../conversions 返回 404 也保留乐观标识
      await w.get('[data-seq="1"]').trigger('contextmenu')
      await flushPromises()
      document.body.querySelector<HTMLButtonElement>('[role="menuitem"][aria-label="转到 Orca 去实现"]')!.click()
      await flushPromises()
      const sendBtn = Array.from(document.body.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')).find((b) =>
        b.textContent?.includes('发送到 Orca'),
      )!
      sendBtn.click()
      await flushPromises()

      const orcaChip = w.get('[data-seq="1"] .im-conv-chip.is-orca')
      expect(orcaChip.text()).toBe('Orca')
      expect(orcaChip.attributes('title')).toContain('已送达 · Demo Bot')

      // Mac 桌面端点击 Orca 胶囊展开回执弹层，点「打开 Orca」跳转到对应机器人，且不误删标识
      await orcaChip.trigger('click')
      await flushPromises()
      const openOrcaBtn = Array.from(document.body.querySelectorAll<HTMLButtonElement>('button')).find((b) =>
        b.textContent?.includes('打开 Orca'),
      )!
      expect(openOrcaBtn).toBeTruthy()
      openOrcaBtn.click()
      await flushPromises()
      expect(openBot).toHaveBeenCalledWith({ botId: 'bot-1', botName: 'Demo Bot' })
      expect(w.findAll('[data-seq="1"] .im-conv-chip.is-orca')).toHaveLength(1)

      // 验证多选纯图消息时底部「转待办 (1)」按钮可用
      ;(w.vm as unknown as { choosing: boolean; selected: number[] }).choosing = true
      ;(w.vm as unknown as { choosing: boolean; selected: number[] }).selected = [1]
      await flushPromises()
      const multiTaskBtn = w.findAll('footer.im-choose-bar button').find((b) => b.text().includes('转待办 (1)'))!
      expect(multiTaskBtn.attributes('disabled')).toBeUndefined()
      await multiTaskBtn.trigger('click')
      await flushPromises()
      expect(addTask).toHaveBeenCalledTimes(1)
      expect(w.find('[data-seq="1"] .im-conv-chip.is-todo').exists()).toBe(true)
    } finally {
      delete window.waoOrcaBridge
      localStorage.clear()
    }
  })

  it('悬浮按钮与右键点击转小记均直接保存（不弹右侧面板），保留图文附件与来源并立即贴标', async () => {
    localStorage.clear()
    try {
      const mixedPage: api.Page = {
        messages: [
          {
            seq: 1,
            author: '另一人',
            senderId: 'other',
            createdAt: '2026-12-20T09:00:00',
            revision: 0,
            recalled: false,
            body: '图文说明',
            replySeq: null,
            quote: null,
            fileName: 'design.png',
            mediaType: 'image/png',
          },
          {
            seq: 2,
            author: '另一人',
            senderId: 'other',
            createdAt: '2026-12-20T09:01:00',
            revision: 0,
            recalled: false,
            body: '',
            replySeq: null,
            quote: null,
            fileName: 'report.pdf',
            mediaType: 'application/pdf',
          },
        ],
        reactions: [],
        conversions: [],
      }
      vi.spyOn(api, 'messages').mockResolvedValue(mixedPage)
      const materializeSpy = vi.spyOn(api, 'materializeChatImages').mockResolvedValue([
        {
          seq: 1,
          idx: 0,
          id: 'img-note-1',
          url: '/api/images/img-note-1/raw',
          previewUrl: '/api/images/img-note-1/preview',
          name: 'design.png',
        },
      ])
      vi.spyOn(api, 'fetchConversions').mockRejectedValue({ response: { status: 404 } })
      addNote.mockReset().mockResolvedValueOnce('note-1').mockResolvedValueOnce('note-2')

      await start({ ...room, lastSeq: 2, readSeq: 2 }, document.body)
      await w.get('[data-seq="1"]').trigger('pointerenter')
      await flushPromises()
      await w.get('[data-seq="1"] [aria-label="更多操作"]').trigger('click')
      await flushPromises()
      document.body.querySelector<HTMLButtonElement>('[role="menuitem"][aria-label="转小记"]')!.click()
      await flushPromises()

      expect(materializeSpy).toHaveBeenCalledWith('r', { target: 'note', attachments: [{ seq: 1, idx: 0 }] })
      expect(w.find('aside.im-drawer').exists()).toBe(false)
      // 不出现二次确认、编辑或预览弹框，与转任务一致直接创建
      expect(document.body.querySelector('[role="dialog"], [role="alertdialog"], dialog[open]')).toBeNull()
      expect(addNote).toHaveBeenCalledTimes(1)
      expect(addNote.mock.calls[0]?.[0]).toBe('图文说明\n\n![design.png](/api/images/img-note-1/raw)')
      expect(addNote.mock.calls[0]?.[1]).toBe('图文说明')
      expect(addNote.mock.calls[0]?.[5]).toMatchObject({
        autoTitle: false,
        autoPolish: false,
        autoPolishDisabled: true,
        sourceConversation: { roomId: 'r', seqs: [1] },
        requirePersisted: true,
      })
      expect(addNote.mock.calls[0]?.[5]).not.toHaveProperty('autoImage')
      expect(w.find('[data-seq="1"] .im-bubble .im-bubble-meta-row .im-conv-chip.is-note').exists()).toBe(true)
      expect(w.get('[data-seq="1"] .im-conv-chip.is-note').text()).toBe('小记')
      expect(useToastHost().items.map((item) => item.text)).toContain('已保存到小记')

      await w.get('[data-seq="2"]').trigger('contextmenu', { clientX: 80, clientY: 120 })
      await flushPromises()
      document.body.querySelector<HTMLButtonElement>('[role="menuitem"][aria-label="转小记"]')!.click()
      await flushPromises()

      expect(w.find('aside.im-drawer').exists()).toBe(false)
      expect(addNote).toHaveBeenCalledTimes(2)
      expect(addNote.mock.calls[1]?.[0]).toBe('[附件 · report.pdf](/api/conversations/r/files/2)')
      expect(addNote.mock.calls[1]?.[1]).toBe('report.pdf')
      expect(w.find('[data-seq="2"] .im-conv-chip.is-note').exists()).toBe(true)
    } finally {
      localStorage.clear()
    }
  })

  it('转小记保存中防连点，失败时展示错误提示且不贴假标，重试沿用原 noteId', async () => {
    localStorage.clear()
    try {
      vi.spyOn(api, 'messages').mockResolvedValue({ ...page(1, 1), conversions: [] })
      vi.spyOn(api, 'fetchConversions').mockResolvedValue([])
      const firstAttempt = defer<string | null>()
      addNote.mockReset().mockReturnValueOnce(firstAttempt.promise).mockResolvedValueOnce('note-retry')

      await start({ ...room, lastSeq: 1, readSeq: 1 }, document.body)
      await w.get('[data-seq="1"]').trigger('pointerenter')
      await flushPromises()
      await w.get('[data-seq="1"] [aria-label="更多操作"]').trigger('click')
      await flushPromises()
      const menuNoteBtn = document.body.querySelector<HTMLButtonElement>('[role="menuitem"][aria-label="转小记"]')!
      menuNoteBtn.click()
      await flushPromises()
      await w.get('[data-seq="1"]').trigger('pointerenter')
      await flushPromises()
      await w.get('[data-seq="1"] [aria-label="更多操作"]').trigger('click')
      await flushPromises()
      const disabledBtn = document.body.querySelector<HTMLButtonElement>('[role="menuitem"][aria-label="转小记"]')!
      expect(disabledBtn.disabled).toBe(true)
      disabledBtn.click()
      expect(addNote).toHaveBeenCalledTimes(1)
      const firstNoteId = addNote.mock.calls[0]?.[2]

      // 模拟失败
      addNote.mockReset().mockRejectedValueOnce(new Error('网络中断')).mockResolvedValueOnce('note-retry')
      firstAttempt.resolve(null)
      await flushPromises()
      expect(w.find('[data-seq="1"] .im-conv-chip.is-note').exists()).toBe(false)
      expect(useToastHost().items.some((item) => item.text.includes('转小记失败'))).toBe(true)

      // 第二次失败仍保留相同 noteId
      await w.get('[data-seq="1"]').trigger('pointerenter')
      await flushPromises()
      await w.get('[data-seq="1"] [aria-label="更多操作"]').trigger('click')
      await flushPromises()
      document.body.querySelector<HTMLButtonElement>('[role="menuitem"][aria-label="转小记"]')!.click()
      await flushPromises()
      expect(addNote.mock.calls[0]?.[2]).toBe(firstNoteId)
      expect(w.get('[role="alert"]').text()).toContain('网络中断')
      expect(w.find('[data-seq="1"] .im-conv-chip.is-note').exists()).toBe(false)

      // 第三次成功复用相同 noteId 并贴标
      await w.get('[data-seq="1"]').trigger('pointerenter')
      await flushPromises()
      await w.get('[data-seq="1"] [aria-label="更多操作"]').trigger('click')
      await flushPromises()
      document.body.querySelector<HTMLButtonElement>('[role="menuitem"][aria-label="转小记"]')!.click()
      await flushPromises()
      expect(addNote.mock.calls[1]?.[2]).toBe(firstNoteId)
      expect(w.find('[data-seq="1"] .im-conv-chip.is-note').exists()).toBe(true)
    } finally {
      localStorage.clear()
    }
  })

  it('Mac localFirst 且 apiLive=false 时点击转小记仍直存并触发 sync 与补报', async () => {
    localStorage.clear()
    try {
      dataState.apiLive = false
      const desktopSync = vi.fn().mockResolvedValue(undefined)
      window.waoDesktop = { localFirst: true, sync: desktopSync } as never
      vi.spyOn(api, 'messages').mockResolvedValue({ ...page(1, 1), conversions: [] })
      vi.spyOn(api, 'fetchConversions').mockResolvedValue([])
      const recordSpy = vi.spyOn(api, 'recordConversionsBatch').mockResolvedValueOnce([
        {
          id: 'srv-note-1',
          seq: 1,
          kind: 'note',
          status: 'active',
          creatorId: 'b',
          creatorName: '我',
          mine: true,
          accessible: true,
          targetId: 'note-lf-1',
          targetTitle: '消息1',
          targetStatus: null,
          targetRoute: '/notes?note=note-lf-1',
        },
      ])
      addNote.mockReset().mockResolvedValueOnce('note-lf-1')

      await start({ ...room, lastSeq: 1, readSeq: 1 }, document.body)
      await w.get('[data-seq="1"]').trigger('pointerenter')
      await flushPromises()
      await w.get('[data-seq="1"] [aria-label="更多操作"]').trigger('click')
      await flushPromises()
      document.body.querySelector<HTMLButtonElement>('[role="menuitem"][aria-label="转小记"]')!.click()
      await flushPromises()

      expect(w.find('aside.im-drawer').exists()).toBe(false)
      expect(addNote).toHaveBeenCalledTimes(1)
      expect(addNote.mock.calls[0]?.[5]).toMatchObject({
        requirePersisted: true,
        sourceConversation: { roomId: 'r', seqs: [1] },
      })
      expect(desktopSync).toHaveBeenCalledWith('conversion')
      expect(recordSpy).toHaveBeenCalledWith('r', { seqs: [1], kind: 'note', targetId: 'note-lf-1' })
      expect(w.find('[data-seq="1"] .im-conv-chip.is-note').exists()).toBe(true)
    } finally {
      delete window.waoDesktop
      localStorage.clear()
    }
  })

  it('单条图文、纯通用图名与多选混排转待办/转小记均写入图片实体且物化失败不贴假标', async () => {
    localStorage.clear()
    try {
      const mixedPage: api.Page = {
        messages: [
          {
            seq: 3658,
            author: '娃哥',
            senderId: 'b',
            createdAt: '2026-12-20T18:37:36',
            revision: 0,
            recalled: false,
            body: '在聊天的时候，这一层我也是希望能够收起来的',
            replySeq: null,
            quote: null,
            fileName: 'image.png',
            mediaType: 'image/png',
          },
          {
            seq: 3659,
            author: '娃哥',
            senderId: 'b',
            createdAt: '2026-12-20T18:38:00',
            revision: 0,
            recalled: false,
            body: '',
            replySeq: null,
            quote: null,
            fileName: 'image.png',
            mediaType: 'image/png',
          },
          {
            seq: 3660,
            author: '娃弟',
            senderId: 'other',
            createdAt: '2026-12-20T18:38:10',
            revision: 0,
            recalled: false,
            body: '附上 PDF 说明',
            replySeq: null,
            quote: null,
            fileName: 'spec.pdf',
            mediaType: 'application/pdf',
          },
        ],
        reactions: [],
        conversions: [],
      }
      vi.spyOn(api, 'messages').mockResolvedValue(mixedPage)
      vi.spyOn(api, 'fetchConversions').mockResolvedValue([])
      vi.spyOn(api, 'recordConversionsBatch').mockResolvedValue([])
      const materializeSpy = vi
        .spyOn(api, 'materializeChatImages')
        .mockRejectedValueOnce(new Error('图床暂不可用'))
        .mockResolvedValueOnce([
          { seq: 3658, idx: 0, id: 'img3658', url: '/api/images/img3658/raw', name: 'image.png' },
        ])
        .mockResolvedValueOnce([
          { seq: 3659, idx: 0, id: 'img3659', url: '/api/images/img3659/raw', name: 'image.png' },
        ])
        .mockResolvedValueOnce([
          { seq: 3658, idx: 0, id: 'img3658n', url: '/api/images/img3658n/raw', name: 'image.png' },
          { seq: 3659, idx: 0, id: 'img3659n', url: '/api/images/img3659n/raw', name: 'image.png' },
        ])
      addTask.mockReset()
        .mockResolvedValueOnce({ task: { id: 'todo-3658' }, persisted: true })
        .mockResolvedValueOnce({ task: { id: 'todo-3659' }, persisted: true })
      addNote.mockReset().mockResolvedValueOnce('note-multi')

      await start({ ...room, lastSeq: 3660, readSeq: 3660 }, document.body)

      // 物化失败时不调用 addTask、不贴假标，并显示错误提示
      await w.get('[data-seq="3658"]').trigger('pointerenter')
      await flushPromises()
      await w.get('[data-seq="3658"] [aria-label="转待办"]').trigger('click')
      await flushPromises()
      expect(addTask).not.toHaveBeenCalled()
      expect(w.find('[data-seq="3658"] .im-conv-chip.is-todo').exists()).toBe(false)
      expect(w.get('[role="alert"]').text()).toContain('图床暂不可用')

      // 重试单条图文消息（seq 3658）：标题保留文字，正文包含真实图片实体
      await w.get('[data-seq="3658"] [aria-label="转待办"]').trigger('click')
      await flushPromises()
      expect(addTask).toHaveBeenLastCalledWith(
        expect.objectContaining({
          title: '在聊天的时候，这一层我也是希望能够收起来的',
          desc: expect.stringContaining('![image.png](/api/images/img3658/raw)'),
        }),
      )
      expect(addTask.mock.calls[0]?.[0].desc).not.toMatch(/\nimage\.png$/)

      // 纯通用图名（seq 3659）：待办标题优化为「测试 · 图片待办」，不再是裸 image.png
      await w.get('[data-seq="3659"]').trigger('pointerenter')
      await flushPromises()
      await w.get('[data-seq="3659"] [aria-label="转待办"]').trigger('click')
      await flushPromises()
      expect(addTask).toHaveBeenLastCalledWith(
        expect.objectContaining({
          title: '测试 · 图片待办',
          desc: expect.stringContaining('![image.png](/api/images/img3659/raw)'),
        }),
      )

      // 多选混排点击底栏「存小记 (3)」：物化全部图片并保留 PDF 附件链接
      ;(w.vm as unknown as { choosing: boolean; selected: number[] }).choosing = true
      ;(w.vm as unknown as { choosing: boolean; selected: number[] }).selected = [3658, 3659, 3660]
      await flushPromises()
      const multiNoteBtn = w.findAll('footer.im-choose-bar button').find((b) => b.text().includes('存小记 (3)'))!
      await multiNoteBtn.trigger('click')
      await flushPromises()
      expect(materializeSpy).toHaveBeenLastCalledWith('r', {
        target: 'note',
        attachments: [
          { seq: 3658, idx: 0 },
          { seq: 3659, idx: 0 },
        ],
      })
      expect(addNote).toHaveBeenCalledTimes(1)
      expect(addNote.mock.calls[0]?.[0]).toContain('![image.png](/api/images/img3658n/raw)')
      expect(addNote.mock.calls[0]?.[0]).toContain('![image.png](/api/images/img3659n/raw)')
      expect(addNote.mock.calls[0]?.[0]).toContain('[附件 · spec.pdf](/api/conversations/r/files/3660)')
    } finally {
      localStorage.clear()
    }
  })

  it('多选多条长文与多图合并转 1 条小记和 1 条任务：一级直存、不弹 AI、全气泡乐观打标、防连点并支持独立聊天窗', async () => {
    localStorage.clear()
    try {
      const longLine = '超长任务标题'.repeat(20)
      const richPage: api.Page = {
        messages: [
          {
            seq: 101,
            author: '娃哥',
            senderId: 'a',
            createdAt: '2026-12-20T18:00:00',
            revision: 0,
            recalled: false,
            body: `${longLine}\n第二段补充`,
            replySeq: null,
            quote: null,
            fileName: 'shot-1.png',
            mediaType: 'image/png',
          },
          {
            seq: 102,
            author: '娃弟',
            senderId: 'b',
            createdAt: '2026-12-20T18:01:00',
            revision: 0,
            recalled: false,
            body: '',
            replySeq: null,
            quote: null,
            fileName: 'image.png',
            mediaType: 'image/png',
          },
          {
            seq: 103,
            author: '娃哥',
            senderId: 'a',
            createdAt: '2026-12-20T18:02:00',
            revision: 0,
            recalled: false,
            body: '附件说明与结论',
            replySeq: null,
            quote: null,
            fileName: 'spec.pdf',
            mediaType: 'application/pdf',
          },
        ],
        reactions: [],
        attachments: [],
        conversions: [],
      }

      vi.spyOn(api, 'messages').mockResolvedValue(richPage)
      vi.spyOn(api, 'fetchConversions').mockResolvedValue([])
      const materializeSpy = vi
        .spyOn(api, 'materializeChatImages')
        .mockResolvedValueOnce([
          { seq: 101, idx: 0, id: 'n101', url: '/api/images/n101/raw', previewUrl: '/api/images/n101/preview', name: 'shot-1.png' },
          { seq: 102, idx: 0, id: 'n102', url: '/api/images/n102/raw', previewUrl: '/api/images/n102/preview', name: 'image.png' },
        ])
        .mockResolvedValueOnce([
          { seq: 101, idx: 0, id: 't101', url: '/api/images/t101/raw', previewUrl: '/api/images/t101/preview', name: 'shot-1.png' },
          { seq: 102, idx: 0, id: 't102', url: '/api/images/t102/raw', previewUrl: '/api/images/t102/preview', name: 'image.png' },
        ])
      const batchConvSpy = vi.spyOn(api, 'recordConversionsBatch').mockImplementation(async (_room, req) =>
        req.seqs.map((seq) => ({
          id: `srv-${req.kind}-${seq}`,
          seq,
          kind: req.kind,
          status: 'active',
          creatorId: 'b',
          creatorName: '我',
          mine: true,
          accessible: true,
          targetId: req.targetId,
          targetTitle: req.kind === 'note' ? '测试 · 讨论记录' : '合并任务',
          targetStatus: req.kind === 'note' ? null : '待办',
          targetRoute: req.kind === 'note' ? `/notes?note=${req.targetId}` : `/todo?task=${req.targetId}`,
        })),
      )

      const noteDeferred = defer<string>()
      addNote.mockReset().mockReturnValueOnce(noteDeferred.promise)
      const taskDeferred = defer<unknown>()
      addTask.mockReset().mockReturnValueOnce(taskDeferred.promise)

      await start({ ...room, lastSeq: 103, readSeq: 103 }, document.body)

      // 乱序选择 [103, 101, 102]，验证底栏一级入口顺序与实时条数
      ;(w.vm as unknown as { choosing: boolean; selected: number[] }).choosing = true
      ;(w.vm as unknown as { choosing: boolean; selected: number[] }).selected = [103, 101, 102]
      await flushPromises()
      const chooseButtons = w
        .findAll('footer.im-choose-bar button')
        .map((b) => b.text().trim())
        .filter((label) => label && label !== '更多')
      expect(chooseButtons).toEqual(['存小记 (3)', '复制纪要', '转待办 (3)', '转到 Orca (3)', 'AI 整理 (2)', '删除 (3)', '取消'])

      // 连点「存小记 (3)」仅提交一次，且不打开右侧 AI 整理面板
      const noteBtn = w.findAll('footer.im-choose-bar button').find((b) => b.text().includes('存小记 (3)'))!
      await noteBtn.trigger('click')
      await noteBtn.trigger('click')
      await flushPromises()
      expect(w.find('aside.im-drawer.im-drawer-ai').exists()).toBe(false)
      expect(addNote).toHaveBeenCalledTimes(1)
      expect(addNote.mock.calls[0]?.[0]).toBe(
        `[101] 娃哥\n\n${longLine}\n第二段补充\n\n![shot-1.png](/api/images/n101/raw)\n\n` +
          '[102] 娃弟\n\n![image.png](/api/images/n102/raw)\n\n' +
          '[103] 娃哥\n\n附件说明与结论\n\n[附件 · spec.pdf](/api/conversations/r/files/103)',
      )
      expect(addNote.mock.calls[0]?.[5]).toMatchObject({
        autoTitle: false,
        autoPolish: false,
        autoPolishDisabled: true,
        sourceConversation: { roomId: 'r', seqs: [101, 102, 103] },
        requirePersisted: true,
      })
      expect(addNote.mock.calls[0]?.[5]).not.toHaveProperty('autoImage')
      noteDeferred.resolve('note-merged-1')
      await flushPromises()
      expect(w.find('footer.im-choose-bar').exists()).toBe(false)
      expect(useToastHost().items.some((item) => item.text === '已合并 3 条消息并存为 1 条小记')).toBe(true)
      for (const seq of [101, 102, 103]) {
        expect(w.find(`[data-seq="${seq}"] .im-conv-chip.is-note`).exists()).toBe(true)
      }

      // 模拟 waochat: 独立聊天窗（apiLive = false）再次多选合并转 1 条任务
      vi.stubGlobal('location', {
        ...window.location,
        protocol: 'waochat:',
        origin: 'waochat://localhost',
      })
      dataState.apiLive = false
      ;(w.vm as unknown as { choosing: boolean; selected: number[] }).choosing = true
      ;(w.vm as unknown as { choosing: boolean; selected: number[] }).selected = [103, 102, 101]
      await flushPromises()
      const taskBtn = w.findAll('footer.im-choose-bar button').find((b) => b.text().includes('转待办 (3)'))!
      await taskBtn.trigger('click')
      await taskBtn.trigger('click')
      await flushPromises()
      expect(materializeSpy).toHaveBeenCalledTimes(2)
      expect(addTask).toHaveBeenCalledTimes(1)
      expect(Array.from(addTask.mock.calls[0]?.[0].title ?? '').length).toBeLessThanOrEqual(80)
      expect(addTask.mock.calls[0]?.[0].desc).toContain('![shot-1.png](/api/images/t101/raw)')
      expect(addTask.mock.calls[0]?.[0].desc).toContain('![image.png](/api/images/t102/raw)')
      expect(addTask.mock.calls[0]?.[0].desc).toContain('[附件 · spec.pdf](/api/conversations/r/files/103)')
      expect(addTask.mock.calls[0]?.[0].desc.indexOf('t101')).toBeLessThan(addTask.mock.calls[0]?.[0].desc.indexOf('t102'))
      taskDeferred.resolve({ task: { id: 'todo-merged-1' }, persisted: true })
      await flushPromises()
      expect(batchConvSpy).toHaveBeenCalledWith('r', { seqs: [101, 102, 103], kind: 'todo', targetId: 'todo-merged-1' })
      expect(w.find('footer.im-choose-bar').exists()).toBe(false)
      expect(useToastHost().items.some((item) => item.text === '已合并 3 条消息并创建 1 条任务')).toBe(true)
      for (const seq of [101, 102, 103]) {
        expect(w.find(`[data-seq="${seq}"] .im-conv-chip.is-todo`).exists()).toBe(true)
      }
    } finally {
      vi.unstubAllGlobals()
      localStorage.clear()
    }
  })

  it('多选转任务失败时弹出错误 toast 并保留多选态，多选纯图消息合并转小记给出图片标题', async () => {
    localStorage.clear()
    try {
      const purePage: api.Page = {
        messages: [
          {
            seq: 201,
            author: '娃哥',
            senderId: 'a',
            createdAt: '2026-12-20T18:10:00',
            revision: 0,
            recalled: false,
            body: '',
            replySeq: null,
            quote: null,
            fileName: 'image.png',
            mediaType: 'image/png',
          },
          {
            seq: 202,
            author: '娃弟',
            senderId: 'b',
            createdAt: '2026-12-20T18:11:00',
            revision: 0,
            recalled: false,
            body: '',
            replySeq: null,
            quote: null,
            fileName: 'photo-2.jpg',
            mediaType: 'image/jpeg',
          },
        ],
        reactions: [],
        attachments: [],
        conversions: [],
      }
      vi.spyOn(api, 'messages').mockResolvedValue(purePage)
      vi.spyOn(api, 'fetchConversions').mockResolvedValue([])
      vi.spyOn(api, 'materializeChatImages')
        .mockRejectedValueOnce(new Error('图床超限'))
        .mockResolvedValueOnce([
          { seq: 201, idx: 0, id: 'p201', url: '/api/images/p201/raw', previewUrl: '/api/images/p201/preview', name: 'image.png' },
          { seq: 202, idx: 0, id: 'p202', url: '/api/images/p202/raw', previewUrl: '/api/images/p202/preview', name: 'photo-2.jpg' },
        ])
      const batchDeferred = defer<api.MessageConversion[]>()
      vi.spyOn(api, 'recordConversionsBatch').mockReturnValueOnce(batchDeferred.promise)
      addNote.mockReset().mockResolvedValueOnce('note-pure-2')

      await start({ ...room, lastSeq: 202, readSeq: 202 }, document.body)
      ;(w.vm as unknown as { choosing: boolean; selected: number[] }).choosing = true
      ;(w.vm as unknown as { choosing: boolean; selected: number[] }).selected = [202, 201]
      await flushPromises()

      const taskBtn = w.findAll('footer.im-choose-bar button').find((b) => b.text().includes('转待办 (2)'))!
      await taskBtn.trigger('click')
      await flushPromises()
      expect(w.find('footer.im-choose-bar').exists()).toBe(true)
      expect(useToastHost().items.some((item) => item.text.includes('转任务失败：图床超限'))).toBe(true)

      const noteBtn = w.findAll('footer.im-choose-bar button').find((b) => b.text().includes('存小记 (2)'))!
      await noteBtn.trigger('click')
      await flushPromises()
      expect(addNote).toHaveBeenCalledTimes(1)
      expect(addNote.mock.calls[0]?.[1]).toBe('测试 · 图片小记（2 张）')
      expect(addNote.mock.calls[0]?.[5]).toMatchObject({
        sourceConversation: { roomId: 'r', seqs: [201, 202] },
      })
      expect(w.find('footer.im-choose-bar').exists()).toBe(false)
      // 0ms 乐观回显：即使批量登记请求尚未返回，全部选中气泡均已展示小记标识
      expect(w.find('[data-seq="201"] .im-conv-chip.is-note').exists()).toBe(true)
      expect(w.find('[data-seq="202"] .im-conv-chip.is-note').exists()).toBe(true)
      batchDeferred.resolve([201, 202].map((seq) => ({
        id: `srv-note-${seq}`,
        seq,
        kind: 'note',
        status: 'active',
        creatorId: 'b',
        creatorName: '我',
        mine: true,
        accessible: true,
        targetId: 'note-pure-2',
        targetTitle: '测试 · 图片小记（2 张）',
        targetStatus: null,
        targetRoute: '/notes?note=note-pure-2',
      })))
      await flushPromises()
      expect(w.find('[data-seq="201"] .im-conv-chip.is-note').exists()).toBe(true)
      expect(w.find('[data-seq="202"] .im-conv-chip.is-note').exists()).toBe(true)
    } finally {
      localStorage.clear()
    }
  })

  it('多选 AI 整理面板在 apiLive=false 下可存为小记且来源列表置于操作区上方', async () => {
    localStorage.clear()
    try {
      dataState.apiLive = false
      vi.spyOn(api, 'messages').mockResolvedValue({ ...page(1, 1), conversions: [] })
      vi.spyOn(api, 'fetchConversions').mockResolvedValue([])
      addNote.mockReset().mockResolvedValueOnce('note-ai-1')

      await start({ ...room, lastSeq: 1, readSeq: 1 }, document.body)
      ;(w.vm as unknown as { choosing: boolean; selected: number[] }).choosing = true
      ;(w.vm as unknown as { choosing: boolean; selected: number[] }).selected = [1]
      await flushPromises()

      const openAiBtn = w.findAll('footer.im-choose-bar button').find((b) => b.text().includes('AI 整理 (1)'))!
      await openAiBtn.trigger('click')
      await flushPromises()

      const drawer = w.get('aside.im-drawer.im-drawer-ai')
      const bodyEl = drawer.get('.im-ai-body')
      const footerEl = drawer.get('.im-ai-footer')
      expect(bodyEl.find('.im-ai-sources .im-result .im-result-text').exists()).toBe(true)
      expect(footerEl.find('.im-result').exists()).toBe(false)
      expect(bodyEl.element.compareDocumentPosition(footerEl.element) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()

      const saveBtn = footerEl.findAll('button').find((b) => b.text().trim() === '存为小记')!
      expect(saveBtn.attributes('disabled')).toBeUndefined()
      await saveBtn.trigger('click')
      await flushPromises()

      expect(addNote).toHaveBeenCalledTimes(1)
      expect(addNote.mock.calls[0]?.[5]).toMatchObject({
        autoTitle: false,
        autoPolish: false,
        autoPolishDisabled: true,
        sourceConversation: { roomId: 'r', seqs: [1] },
        requirePersisted: true,
      })
      expect(addNote.mock.calls[0]?.[5]).not.toHaveProperty('autoImage')
      expect(w.find('[data-seq="1"] .im-conv-chip.is-note').exists()).toBe(true)
    } finally {
      localStorage.clear()
    }
  })

  it('右键多选支持整行勾选、计数按钮、60 条上限提示、Esc 退出与浏览器远程派发', async () => {
    localStorage.clear()
    delete window.waoOrcaBridge
    try {
      const history = page(1, 61)
      vi.spyOn(api, 'messages').mockResolvedValue({ ...history, conversions: [] })
      const getSpy = vi.spyOn(http, 'get').mockImplementation(async (url) => {
        if (url === '/api/orca/nodes') {
          return {
            data: {
              code: 0,
              data: {
                serverNow: '2026-12-19T22:00:00',
                nodes: [
                  {
                    deviceId: 'mac_home_1111',
                    deviceLabel: '家中 Mac',
                    platform: 'macos',
                    appVersion: '1.1.10',
                    orcaInstalled: true,
                    orcaRunning: true,
                    onlineState: 'online',
                    lastSeenAt: '2026-12-19T22:00:00',
                    bots: [{ id: 'bot_1', name: 'Remote Bot', agent: 'agy', paused: false, specialty: '', hasHomeChat: true }],
                  },
                ],
              },
            },
          }
        }
        return { data: { code: 0, data: [] } }
      })
      const postSpy = vi.spyOn(http, 'post').mockResolvedValue({
        data: {
          code: 0,
          data: {
            dispatch: {
              id: 'eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee',
              targetNodeId: 'mac_home_1111',
              claimedNodeId: null,
              botId: 'bot_1',
              botName: 'Remote Bot',
              mode: 'home',
              roomId: room.id,
              seqs: [1, 2],
              includeQuotes: true,
              selectedAttachments: [],
              status: 'queued',
              createdAt: '2026-12-19T22:00:00',
              updatedAt: '2026-12-19T22:00:00',
              expiresAt: '2026-12-20T10:00:00',
            },
            conversions: [
              {
                id: 'c-o-1',
                seq: 1,
                kind: 'orca',
                status: 'queued',
                creatorId: 'b',
                creatorName: '我',
                mine: true,
                accessible: false,
                targetId: null,
                targetTitle: null,
                targetStatus: null,
                targetRoute: null,
                meta: { label: 'Remote Bot' },
                createdAt: '2026-12-19T22:00:00',
                updatedAt: '2026-12-19T22:00:00',
              },
              {
                id: 'c-o-2',
                seq: 2,
                kind: 'orca',
                status: 'queued',
                creatorId: 'b',
                creatorName: '我',
                mine: true,
                accessible: false,
                targetId: null,
                targetTitle: null,
                targetStatus: null,
                targetRoute: null,
                meta: { label: 'Remote Bot' },
                createdAt: '2026-12-19T22:00:00',
                updatedAt: '2026-12-19T22:00:00',
              },
            ],
          },
        },
      })

      await start({ ...room, lastSeq: 61, readSeq: 61 }, document.body)
      await w.get('article[data-seq="1"]').trigger('contextmenu', { clientX: 80, clientY: 120 })
      await flushPromises()
      document.body.querySelector<HTMLButtonElement>('[role="menuitem"][aria-label="多选"]')!.click()
      await flushPromises()

      expect(w.find('footer.im-choose-bar').exists()).toBe(true)
      expect(w.get('article[data-seq="1"] .im-select-check').attributes('aria-checked')).toBe('true')
      await w.get('article[data-seq="2"]').trigger('click')
      await flushPromises()
      expect(w.get('article[data-seq="2"] .im-select-check').attributes('aria-checked')).toBe('true')
      expect(w.text()).toContain('转到 Orca (2)')

      // 超过 60 条上限拦截
      for (let seq = 3; seq <= 61; seq += 1) {
        await w.get(`article[data-seq="${seq}"]`).trigger('click')
      }
      await flushPromises()
      expect((w.vm as unknown as { selected: number[] }).selected).toHaveLength(60)
      expect(w.get('article[data-seq="61"] .im-select-check').attributes('aria-checked')).toBe('false')

      // Esc 退出多选
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
      await flushPromises()
      expect(w.find('footer.im-choose-bar').exists()).toBe(false)

      // 浏览器无桥接模式重新多选 2 条并远程派发
      await w.get('article[data-seq="1"]').trigger('contextmenu', { clientX: 80, clientY: 120 })
      await flushPromises()
      document.body.querySelector<HTMLButtonElement>('[role="menuitem"][aria-label="多选"]')!.click()
      await flushPromises()
      await w.get('article[data-seq="2"]').trigger('click')
      await flushPromises()
      const orcaBtn = w.findAll('footer.im-choose-bar button').find((b) => b.text().includes('转到 Orca (2)'))!
      await orcaBtn.trigger('click')
      await flushPromises()

      expect(getSpy).toHaveBeenCalledWith('/api/orca/nodes')
      const remoteSendBtn = Array.from(document.body.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')).find((b) =>
        b.textContent?.includes('远程发送到 Orca'),
      )!
      remoteSendBtn.click()
      await flushPromises()

      expect(postSpy).toHaveBeenCalledWith('/api/orca/dispatches', expect.objectContaining({ seqs: [1, 2], botId: 'bot_1' }))
      expect(w.find('footer.im-choose-bar').exists()).toBe(false)
      expect(w.find('[data-seq="1"] .im-conv-chip.is-orca').exists()).toBe(true)
      expect(w.find('[data-seq="2"] .im-conv-chip.is-orca').exists()).toBe(true)
    } finally {
      localStorage.clear()
    }
  })

  it('非 SSE（wao:）模式下聚焦窗口会刷新更早历史消息的 conversions（含撤销移除）并在 304 时重试待同步乐观项', async () => {
    localStorage.clear()
    api.clearConversationEtags()
    const origLocation = window.location
    vi.stubGlobal('location', { ...origLocation, protocol: 'wao:', origin: 'wao://localhost' })
    vi.mocked(document.hasFocus).mockReturnValue(true)
    try {
      const latestPage: api.Page = {
        ...page(61, 120),
        conversions: [],
      }
      const olderPage: api.Page = {
        ...page(1, 60),
        conversions: [
          {
            id: 'srv-old-10',
            seq: 10,
            kind: 'orca',
            status: 'succeeded',
            creatorId: 'b',
            creatorName: '我',
            mine: true,
            accessible: false,
            targetId: null,
            targetTitle: null,
            targetStatus: null,
            targetRoute: null,
            meta: { label: 'Old Bot' },
          },
        ],
      }
      const messagesSpy = vi
        .spyOn(api, 'messages')
        .mockResolvedValueOnce(latestPage)
        .mockResolvedValueOnce(olderPage)
        .mockResolvedValue(api.NOT_MODIFIED as unknown as api.Page)
      const fetchConversionsSpy = vi
        .spyOn(api, 'fetchConversions')
        .mockResolvedValueOnce([
          {
            id: 'srv-new-12',
            seq: 12,
            kind: 'orca',
            status: 'succeeded',
            creatorId: 'b',
            creatorName: '我',
            mine: true,
            accessible: false,
            targetId: null,
            targetTitle: null,
            targetStatus: null,
            targetRoute: null,
            meta: { label: 'New Bot' },
          },
        ])
      const postOrcaSpy = vi.spyOn(http, 'post').mockResolvedValueOnce({
        data: {
          code: 0,
          data: [
            {
              id: 'srv-orca-100',
              seq: 100,
              kind: 'orca',
              status: 'succeeded',
              creatorId: 'b',
              creatorName: '我',
              mine: true,
              accessible: false,
              targetId: null,
              targetTitle: null,
              targetStatus: null,
              targetRoute: null,
              meta: { label: 'Retry Bot' },
            },
          ],
        },
      })

      await start({ ...room, lastSeq: 120, readSeq: 120 }, document.body)
      const convStore = useConversations()
      convStore.stageOptimisticConversions(
        { id: room.id, joinedSeq: room.joinedSeq },
        [100],
        {
          kind: 'orca',
          targetId: 'wao_retry_100',
          creatorId: 'b',
          creatorName: '我',
          status: 'succeeded',
          meta: { label: 'Retry Bot' },
        },
      )

      // 加载更早一页历史消息（seq 1..60），seq 10 带旧 Orca 标识
      await w.get('button.im-more').trigger('click')
      await flushPromises()
      expect(w.find('[data-seq="10"] .im-conv-chip.is-orca').exists()).toBe(true)
      expect(w.find('[data-seq="12"] .im-conv-chip.is-orca').exists()).toBe(false)

      // 切回聚焦：主轮询命中 304 NOT_MODIFIED，仍刷新更早历史消息的 conversions 并重试待同步乐观项
      window.dispatchEvent(new Event('focus'))
      await flushPromises()

      expect(messagesSpy.mock.calls.length).toBeGreaterThanOrEqual(2)
      expect(fetchConversionsSpy).toHaveBeenCalledTimes(1)
      expect(fetchConversionsSpy.mock.calls[0]?.[0]).toBe(room.id)
      expect(fetchConversionsSpy.mock.calls[0]?.[1]).toHaveLength(60)
      expect(w.find('[data-seq="10"] .im-conv-chip.is-orca').exists()).toBe(false)
      expect(w.find('[data-seq="12"] .im-conv-chip.is-orca').exists()).toBe(true)
      expect(postOrcaSpy).toHaveBeenCalledWith(
        `/api/conversations/${room.id}/conversions/batch`,
        expect.objectContaining({ seqs: [100], kind: 'orca', targetId: 'wao_retry_100' }),
      )
      expect(convStore.pendingOptimisticForRoom(room.id, room.joinedSeq)).toHaveLength(0)
    } finally {
      vi.unstubAllGlobals()
      api.clearConversationEtags()
      localStorage.clear()
    }
  })

  it('双成员场景：成员 B 停留在非 SSE（wao:）会话中收到新消息 3666..3730 后仍能刷新并渲染成员 A 对 seq 3664 的 orca/todo/note 标识', async () => {
    localStorage.clear()
    api.clearConversationEtags()
    const origLocation = window.location
    vi.stubGlobal('location', { ...origLocation, protocol: 'wao:', origin: 'wao://localhost' })
    vi.mocked(document.hasFocus).mockReturnValue(true)
    try {
      const peerConvs: api.MessageConversion[] = [
        {
          id: 'srv-peer-orca-3664',
          seq: 3664,
          kind: 'orca',
          status: 'succeeded',
          creatorId: 'a',
          creatorName: '娃弟',
          mine: false,
          accessible: false,
          targetId: null,
          targetTitle: null,
          targetStatus: null,
          targetRoute: null,
          meta: { label: 'task-helper' },
        },
        {
          id: 'srv-peer-todo-3664',
          seq: 3664,
          kind: 'todo',
          status: 'active',
          creatorId: 'a',
          creatorName: '娃弟',
          mine: false,
          accessible: false,
          targetId: null,
          targetTitle: null,
          targetStatus: null,
          targetRoute: null,
        },
        {
          id: 'srv-peer-note-3664',
          seq: 3664,
          kind: 'note',
          status: 'active',
          creatorId: 'a',
          creatorName: '娃弟',
          mine: false,
          accessible: false,
          targetId: null,
          targetTitle: null,
          targetStatus: null,
          targetRoute: null,
        },
      ]
      const initialPage: api.Page = { ...page(3650, 3665), conversions: [] }
      const withNewNear: api.Page = { ...page(3650, 3678), conversions: peerConvs }
      const slidOutside: api.Page = { ...page(3671, 3730), conversions: [] }
      const messagesSpy = vi
        .spyOn(api, 'messages')
        .mockResolvedValueOnce(initialPage)
        .mockResolvedValueOnce(withNewNear)
        .mockResolvedValueOnce(slidOutside)
        .mockResolvedValue(api.NOT_MODIFIED as unknown as api.Page)
      const fetchConversionsSpy = vi.spyOn(api, 'fetchConversions').mockResolvedValueOnce(peerConvs)

      await start({ ...room, lastSeq: 3665, readSeq: 3665 }, document.body)
      expect(w.find('[data-seq="3664"] .im-conv-chip').exists()).toBe(false)

      // 阶段 1：成员 A 对 seq 3664 转存，同时新消息 3666..3678 到达（seq 3664 仍在最新 60 条分页内）
      await w.setProps({ room: { ...room, lastSeq: 3678, readSeq: 3665 } })
      await flushPromises()
      expect(w.findAll('[data-seq="3664"] .im-conv-chip').map((c) => c.text())).toEqual(['待办', '小记', 'Orca'])

      // 阶段 2：更多新消息 3679..3730 到达使 seq 3664 滑出最新 60 条分页，聚焦后通过 fetchConversions 刷新仍保留全部 3 个标识
      await w.setProps({ room: { ...room, lastSeq: 3730, readSeq: 3665 } })
      await flushPromises()
      window.dispatchEvent(new Event('focus'))
      await flushPromises()
      expect(messagesSpy.mock.calls.length).toBeGreaterThanOrEqual(3)
      expect(fetchConversionsSpy).toHaveBeenCalled()
      expect(fetchConversionsSpy.mock.calls[0]?.[1]).toContain(3664)
      expect(w.findAll('[data-seq="3664"] .im-conv-chip').map((c) => c.text())).toEqual(['待办', '小记', 'Orca'])
    } finally {
      vi.unstubAllGlobals()
      api.clearConversationEtags()
      localStorage.clear()
    }
  })

  it('在途 reload() 返回旧快照时不会覆盖已通过 conversionSignal 到达的新转存标识', async () => {
    localStorage.clear()
    api.clearConversationEtags()
    try {
      const initialPage: api.Page = { ...page(1, 5), conversions: [] }
      const staleReload = defer<api.Page>()
      vi.spyOn(api, 'messages')
        .mockResolvedValueOnce(initialPage)
        .mockReturnValueOnce(staleReload.promise)

      await start({ ...room, lastSeq: 5, readSeq: 5 }, document.body)
      expect(w.find('[data-seq="3"] .im-conv-chip').exists()).toBe(false)

      // 发起 reload()，此时响应尚未返回
      await w.setProps({ room: { ...room, lastSeq: 6, readSeq: 5 } })
      await flushPromises()

      // 在途期间 SSE 推来成员 A 对 seq 3 的 Orca 转存记录
      const convStore = useConversations()
      convStore.applyRoomConversions(room.id, [3], [
        {
          id: 'srv-fresh-3',
          seq: 3,
          kind: 'orca',
          status: 'succeeded',
          creatorId: 'a',
          creatorName: '娃弟',
          mine: false,
          accessible: false,
          targetId: null,
          targetTitle: null,
          targetStatus: null,
          targetRoute: null,
          meta: { label: 'Orca' },
        },
      ])
      await flushPromises()
      expect(w.find('[data-seq="3"] .im-conv-chip.is-orca').exists()).toBe(true)

      // 随后旧快照到达（conversions 为空），不得把已收到的标识覆盖回空
      staleReload.resolve({ ...page(1, 6), conversions: [] })
      await flushPromises()
      expect(w.find('[data-seq="3"] .im-conv-chip.is-orca').exists()).toBe(true)
    } finally {
      api.clearConversationEtags()
      localStorage.clear()
    }
  })

  it('Mac localFirst 下发起转任务或转小记后立即卸载 RoomThread，后台仍完成 sync 与补报', async () => {
    localStorage.clear()
    try {
      const syncDeferred = defer<void>()
      const desktopSync = vi.fn().mockReturnValue(syncDeferred.promise)
      window.waoDesktop = { localFirst: true, sync: desktopSync } as never
      vi.spyOn(api, 'messages').mockResolvedValue({ ...page(1, 1), conversions: [] })
      vi.spyOn(api, 'fetchConversions').mockResolvedValue([])
      const recordSpy = vi.spyOn(api, 'recordConversionsBatch').mockResolvedValue([
        {
          id: 'srv-unmount-todo',
          seq: 1,
          kind: 'todo',
          status: 'active',
          creatorId: 'b',
          creatorName: '我',
          mine: true,
          accessible: true,
          targetId: 'todo-unmount-1',
          targetTitle: '消息1',
          targetStatus: '待办',
          targetRoute: '/todo?task=todo-unmount-1',
        },
      ])
      addTask.mockReset().mockResolvedValueOnce({ task: { id: 'todo-unmount-1' }, persisted: true })

      await start({ ...room, lastSeq: 1, readSeq: 1 }, document.body)
      await w.get('[data-seq="1"]').trigger('pointerenter')
      await flushPromises()
      await w.get('[data-seq="1"] [aria-label="转待办"]').trigger('click')
      await flushPromises()
      expect(desktopSync).toHaveBeenCalledWith('conversion')
      expect(recordSpy).not.toHaveBeenCalled()

      // 用户立即切换会话/页面导致 RoomThread 卸载
      w.unmount()
      w = undefined!

      // 桌面同步随后完成，store 级任务仍必须继续上报 POST /conversions/batch 并清理乐观项
      syncDeferred.resolve()
      await flushPromises()
      expect(recordSpy).toHaveBeenCalledWith('r', { seqs: [1], kind: 'todo', targetId: 'todo-unmount-1' })
      expect(useConversations().pendingOptimisticForRoom('r', room.joinedSeq)).toHaveLength(0)
    } finally {
      delete window.waoDesktop
      localStorage.clear()
    }
  })

  it('prefetchRecent 推进全局 ETag 后，点击「同步 1 条未读消息」绕过 304 拉取并渲染超长多图新消息', async () => {
    localStorage.clear()
    api.clearConversationEtags()
    const scope = JSON.stringify(['b', 'b'])
    let hidden = false
    vi.spyOn(document, 'hidden', 'get').mockImplementation(() => hidden)
    vi.spyOn(api, 'read').mockResolvedValue()
    const longRichMessage: api.Message = {
      seq: 11,
      author: '另一人',
      senderId: 'other',
      createdAt: '2026-12-21T19:00:00',
      revision: 0,
      recalled: false,
      body: '第一段说明文字\n第二段详细复盘\n第三段结论汇总',
      richBody:
        '<p>第一段说明文字</p>' +
        '<p><img data-chat-attachment="0" alt="图1.png" /></p>' +
        '<p>第二段详细复盘</p>' +
        '<p><img data-chat-attachment="1" alt="图2.png" /></p>' +
        '<p>第三段结论汇总</p>' +
        '<p><img data-chat-attachment="2" alt="图3.png" /></p>',
      replySeq: null,
      quote: null,
      fileName: '图1.png',
      mediaType: 'image/png',
    }
    const page10: api.Page = page(1, 10)
    const page11: api.Page = {
      messages: [...page10.messages, longRichMessage],
      reactions: [],
      attachments: [
        { seq: 11, idx: 1, fileName: '图2.png', mediaType: 'image/png' },
        { seq: 11, idx: 2, fileName: '图3.png', mediaType: 'image/png' },
      ],
    }

    let serverSeq = 10
    const requests: Array<{ ifNoneMatch?: string; status: number }> = []
    vi.spyOn(http, 'get').mockImplementation(async (url, config) => {
      if (url === '/api/conversations/r/messages') {
        const headers = config?.headers as Record<string, string> | undefined
        const ifNoneMatch = headers?.['If-None-Match']
        const currentEtag = serverSeq === 10 ? '"page-10"' : '"page-11"'
        if (ifNoneMatch === currentEtag) {
          requests.push({ ifNoneMatch, status: 304 })
          return { status: 304, headers: { etag: currentEtag }, data: '' } as never
        }
        requests.push({ ifNoneMatch, status: 200 })
        return {
          status: 200,
          headers: { etag: currentEtag },
          data: { code: 0, message: 'ok', data: serverSeq === 10 ? page10 : page11, timestamp: 1 },
        } as never
      }
      return { status: 200, headers: {}, data: { code: 0, message: 'ok', data: null, timestamp: 1 } } as never
    })

    try {
      await start({ ...room, lastSeq: 10, readSeq: 10 }, document.body)
      expect(w.find('[data-seq="10"]').exists()).toBe(true)
      expect(api.getMessageEtag(scope, 'r')).toBe('"page-10"')

      // 稳态下继续支持 304 条件请求
      await (w.vm as unknown as { openLatest: () => void }).openLatest()
      await flushPromises()
      expect(requests[requests.length - 1]).toEqual({ ifNoneMatch: '"page-10"', status: 304 })

      // 模拟后台轮询（document.hidden=true）：服务端出现 seq=11 超长 3 图消息，prefetchRecent 将全局 ETag 推进为 "page-11"
      hidden = true
      serverSeq = 11
      const convStore = useConversations()
      const updatedRoom: api.Room = {
        ...room,
        lastSeq: 11,
        readSeq: 10,
        unread: 1,
        firstUnreadSeq: 11,
        latestUnreadSeq: 11,
        preview: '第一段说明文字',
      }
      const prefetched = await convStore.fetchLatestPage(updatedRoom)
      expect(prefetched.messages[prefetched.messages.length - 1]?.seq).toBe(11)
      expect(api.getMessageEtag(scope, 'r')).toBe('"page-11"')

      await w.setProps({ room: updatedRoom })
      await flushPromises()

      // 回到前台，此时消息区仍停留在 seq 10，出现「同步 1 条未读消息 ↓」按钮
      hidden = false
      expect(w.find('[data-seq="11"]').exists()).toBe(false)
      const syncBtn = w.findAll('button.im-more').find((btn) => btn.text().includes('同步 1 条未读消息'))
      expect(syncBtn).toBeDefined()

      // 模拟超长消息高度超过可视区域，验证点击后滚动到底部且保持在底部
      const log = w.get<HTMLElement>('[role="log"]')
      let top = 0
      Object.defineProperties(log.element, {
        scrollHeight: { get: () => (w.find('[data-seq="11"]').exists() ? 2200 : 800) },
        clientHeight: { value: 500 },
        scrollTop: {
          get: () => top,
          set: (value: number) => { top = Math.min(value, log.element.scrollHeight - 500) },
        },
      })

      const beforeClickCount = requests.length
      await syncBtn!.trigger('click')
      await flushPromises()

      // 点击必须走无条件拉取（不携带已被 prefetchRecent 污染的 If-None-Match: "page-11"），不再卡死 304
      expect(requests.length).toBeGreaterThan(beforeClickCount)
      expect(requests[beforeClickCount]).toEqual({ ifNoneMatch: undefined, status: 200 })
      expect(w.find('[data-seq="11"]').exists()).toBe(true)
      expect(w.get('[data-seq="11"]').text()).toContain('第一段说明文字')
      expect(w.get('[data-seq="11"]').text()).toContain('第三段结论汇总')
      expect(w.find('[data-seq="11"] [data-attachment-index="0"]').exists()).toBe(true)
      expect(w.find('[data-seq="11"] [data-attachment-index="1"]').exists()).toBe(true)
      expect(w.find('[data-seq="11"] [data-attachment-index="2"]').exists()).toBe(true)
      expect(w.text()).not.toContain('同步 1 条未读消息')
      expect(top).toBe(1700)

      // 渲染完成后回到稳态，后续刷新恢复携带 If-None-Match: "page-11" 命中 304
      await w.setProps({ room: { ...updatedRoom, readSeq: 11, unread: 0 } })
      await flushPromises()
      const steadyCount = requests.length
      await (w.vm as unknown as { openLatest: () => void }).openLatest()
      await flushPromises()
      expect(requests[steadyCount]).toEqual({ ifNoneMatch: '"page-11"', status: 304 })
    } finally {
      api.clearConversationEtags()
      localStorage.clear()
    }
  })

  it('在途收到 304 NOT_MODIFIED 但本地仍落后于 room.lastSeq 时，自动降级无条件补拉新消息', async () => {
    localStorage.clear()
    api.clearConversationEtags()
    try {
      const fetchMessages = vi.spyOn(api, 'messages')
        .mockResolvedValueOnce(page(1, 10))
        .mockResolvedValueOnce(api.NOT_MODIFIED as unknown as api.Page)
        .mockResolvedValueOnce(page(1, 11))

      await start({ ...room, lastSeq: 10, readSeq: 10 }, document.body)
      expect(w.find('[data-seq="10"]').exists()).toBe(true)

      await w.setProps({ room: { ...room, lastSeq: 11, readSeq: 10, unread: 1 } })
      await flushPromises()

      expect(fetchMessages).toHaveBeenCalledTimes(3)
      expect(w.find('[data-seq="11"]').exists()).toBe(true)
      expect(w.text()).not.toContain('同步 1 条未读消息')
    } finally {
      api.clearConversationEtags()
      localStorage.clear()
    }
  })

  it('离开历史分页返回最新页时不受旧 live-edge ETag 304 卡死', async () => {
    localStorage.clear()
    api.clearConversationEtags()
    const latestPage = page(41, 100)
    const historyPage = page(1, 30)
    const calls: Array<{ before?: number; ifNoneMatch?: string; status: number }> = []
    vi.spyOn(http, 'get').mockImplementation(async (url, config) => {
      if (url === '/api/conversations/r/messages') {
        const before = (config?.params as { before?: number } | undefined)?.before
        const ifNoneMatch = (config?.headers as Record<string, string> | undefined)?.['If-None-Match']
        const etag = before === undefined ? '"live-100"' : '"hist-31"'
        if (ifNoneMatch === etag) {
          calls.push({ before, ifNoneMatch, status: 304 })
          return { status: 304, headers: { etag }, data: '' } as never
        }
        calls.push({ before, ifNoneMatch, status: 200 })
        return {
          status: 200,
          headers: { etag },
          data: { code: 0, message: 'ok', data: before === undefined ? latestPage : historyPage, timestamp: 1 },
        } as never
      }
      return { status: 200, headers: {}, data: { code: 0, message: 'ok', data: null, timestamp: 1 } } as never
    })

    try {
      await start({ ...room, lastSeq: 100, readSeq: 100 }, document.body)
      expect(w.find('[data-seq="100"]').exists()).toBe(true)

      // 打开搜索抽屉并定位到历史消息 seq 2（触发 locateHistory -> pageEnd=31），此时全局 ETag 仍保留 before=undefined 的 "live-100"
      await w.get('[aria-label="查找聊天记录"]').trigger('click')
      await flushPromises()
      w.getComponent(ChatHistoryPanel).vm.$emit('locate', 2)
      await flushPromises()
      expect(w.find('[data-seq="2"]').exists()).toBe(true)
      expect(w.find('[data-seq="100"]').exists()).toBe(false)

      // 返回最新页：绝不能因为 live-edge ETag 仍是 "live-100" 就命中 304 卡死在历史分页
      const beforeOpenLatest = calls.length
      await (w.vm as unknown as { openLatest: () => void }).openLatest()
      await flushPromises()
      expect(calls[beforeOpenLatest]).toEqual({ before: undefined, ifNoneMatch: undefined, status: 200 })
      expect(w.find('[data-seq="100"]').exists()).toBe(true)
    } finally {
      api.clearConversationEtags()
      localStorage.clear()
    }
  })

  it('加载更早历史期间点击「同步 1 条未读消息」，历史加载完成后自动补拉新消息', async () => {
    localStorage.clear()
    api.clearConversationEtags()
    const olderReq = defer<api.Page>()
    const fetchMessages = vi.spyOn(api, 'messages')
      .mockResolvedValueOnce(page(11, 70))
      .mockReturnValueOnce(olderReq.promise)
      .mockResolvedValueOnce(page(12, 71))

    try {
      await start({ ...room, lastSeq: 70, readSeq: 70 }, document.body)
      const loadOlderBtn = w.findAll('button.im-more').find((btn) => btn.text().includes('查看更早消息'))
      expect(loadOlderBtn).toBeDefined()

      // 触发加载更早历史，占住 older 锁
      await loadOlderBtn!.trigger('click')
      await flushPromises()

      // 期间收到新未读消息并点击「同步 1 条未读消息」
      await w.setProps({ room: { ...room, lastSeq: 71, readSeq: 70, unread: 1 } })
      await flushPromises()
      const syncBtn = w.findAll('button.im-more').find((btn) => btn.text().includes('同步 1 条未读消息'))
      expect(syncBtn).toBeDefined()
      await syncBtn!.trigger('click')
      await flushPromises()

      // 更早历史返回后，挂起的强制同步自动执行，渲染 seq 71 并收起未读同步按钮
      olderReq.resolve(page(1, 10))
      await flushPromises()
      expect(fetchMessages).toHaveBeenCalledTimes(3)
      expect(w.find('[data-seq="71"]').exists()).toBe(true)
      expect(w.text()).not.toContain('同步 1 条未读消息')
    } finally {
      api.clearConversationEtags()
      localStorage.clear()
    }
  })

  it('非底部切离页面即使隐藏导致 scrollTop 归零，切回仍精准恢复 seq + offsetTop 且保留回到最新按钮', async () => {
    vi.spyOn(api, 'messages').mockResolvedValue(page(1, 30))
    await start({ ...room, lastSeq: 30, readSeq: 30 }, document.body)
    const log = w.get<HTMLElement>('[role="log"]').element
    let scrollTop = 0
    const rowHeight = 60
    Object.defineProperties(log, {
      scrollHeight: { value: 30 * rowHeight, configurable: true },
      clientHeight: { value: 300, configurable: true },
      scrollTop: {
        get: () => scrollTop,
        set: (value: number) => {
          scrollTop = Math.max(0, Math.min(value, 30 * rowHeight - 300))
        },
        configurable: true,
      },
    })
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this === log) return new DOMRect(0, 100, 400, 300)
      const seq = Number(this.dataset.seq)
      if (seq > 0) {
        const top = 100 + (seq - 1) * rowHeight - scrollTop
        return new DOMRect(0, top, 360, rowHeight)
      }
      return new DOMRect()
    })

    // 停留在 seq 12 向上偏 18px 的位置（scrollTop = 11 * 60 + 18 = 678）
    scrollTop = 11 * rowHeight + 18
    await w.get('[role="log"]').trigger('scroll')
    expect(w.text()).toContain('回到最新')

    // 切离消息菜单：模拟 WKWebView / WebKit 在 display:none 时将 scrollTop 归零（即顶部旧日期）
    await w.setProps({ visible: false })
    scrollTop = 0
    await flushPromises()

    // 切回消息菜单：不得停在 scrollTop = 0，也不得跳底，必须精准回到 seq 12 + offsetTop(-18) -> 678
    await w.setProps({ visible: true })
    await flushPromises()
    expect(scrollTop).toBe(678)
    expect(w.text()).toContain('回到最新')

    // 主动点击「回到最新 ↓」后正常贴底并更新记忆为 bottom
    const latestBtn = w.findAll('button.im-more').find((btn) => btn.text().includes('回到最新'))!
    await latestBtn.trigger('click')
    await flushPromises()
    expect(scrollTop).toBe(30 * rowHeight - 300)
    expect(w.text()).not.toContain('回到最新')
    expect(useConversations().getRoomViewport(room)?.mode).toBe('bottom')
  })

  it('切房间或卸载重挂后：非底部离开精准恢复原窗口与锚点位置，贴底离开切回仍贴底', async () => {
    const store = useConversations()
    const longRoom: api.Room = { ...room, lastSeq: 120, readSeq: 120 }
    store.state = { ...store.state, rooms: [longRoom] }
    const messagesSpy = vi.spyOn(api, 'messages').mockImplementation(async (_id, before) => {
      if (before === undefined) return page(61, 120)
      const end = Math.max(1, before - 1)
      const startSeq = Math.max(1, end - 59)
      return page(startSeq, end)
    })

    const bindStreamGeometry = (log: HTMLElement, getTop: () => number, setTop: (v: number) => void, count: () => number) => {
      const rowHeight = 60
      Object.defineProperties(log, {
        scrollHeight: { get: () => count() * rowHeight, configurable: true },
        clientHeight: { value: 300, configurable: true },
        scrollTop: {
          get: getTop,
          set: (v: number) => setTop(Math.max(0, Math.min(v, Math.max(0, count() * rowHeight - 300)))),
          configurable: true,
        },
      })
      vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
        if (this === log) return new DOMRect(0, 100, 400, 300)
        const seq = Number(this.dataset.seq)
        if (seq > 0) {
          const all = Array.from(log.querySelectorAll<HTMLElement>('article[data-seq]'))
          const idx = all.indexOf(this)
          if (idx >= 0) {
            return new DOMRect(0, 100 + idx * rowHeight - getTop(), 360, rowHeight)
          }
        }
        return new DOMRect()
      })
    }

    // 1. 首次进入并加载更早一页（1..120），滚动停在 seq 25 偏移 -12px
    await start(longRoom, document.body)
    await w.findAll('button.im-more').find((btn) => btn.text().includes('查看更早消息'))!.trigger('click')
    await flushPromises()
    let top1 = 0
    const log1 = w.get<HTMLElement>('[role="log"]').element
    bindStreamGeometry(log1, () => top1, (v) => { top1 = v }, () => w.findAll('article[data-seq]').length)
    top1 = 24 * 60 + 12 // seq 25 在容器顶部上方 12px（offsetTop = -12）
    await w.get('[role="log"]').trigger('scroll')
    await new Promise((resolve) => setTimeout(resolve, 180))
    expect(store.getRoomViewport(longRoom)).toMatchObject({ mode: 'anchor', seq: 25, offsetTop: -12 })

    // 卸载（模拟切房间或组件卸载重挂）
    w.unmount()

    // 2. 重挂回来：应直接恢复包含 seq 25 的窗口并定位回 24*60+12，不跳 0 也不跳底
    let top2 = 0
    w = mount(RoomThread, {
      attachTo: document.body,
      props: { room: longRoom, title: longRoom.title, people: [], contacts: [], visible: true },
    })
    const log2 = w.get<HTMLElement>('[role="log"]').element
    bindStreamGeometry(log2, () => top2, (v) => { top2 = v }, () => w.findAll('article[data-seq]').length)
    await flushPromises()
    expect(w.find('[data-seq="25"]').exists()).toBe(true)
    expect(top2).toBe(24 * 60 + 12)
    expect(w.text()).toContain('回到最新')

    // 3. 若快照丢失且仅缓存了最新页（61..120），仍按需拉取含 seq 25 的分页并精准恢复
    w.unmount()
    store.saveRoomViewport(longRoom, { mode: 'anchor', seq: 25, offsetTop: -12, scrollTop: 1452 })
    messagesSpy.mockClear()
    let top3 = 0
    w = mount(RoomThread, {
      attachTo: document.body,
      props: { room: longRoom, title: longRoom.title, people: [], contacts: [], visible: true },
    })
    const log3 = w.get<HTMLElement>('[role="log"]').element
    bindStreamGeometry(log3, () => top3, (v) => { top3 = v }, () => w.findAll('article[data-seq]').length)
    await flushPromises()
    expect(messagesSpy).toHaveBeenCalledWith('r', 55)
    expect(w.find('[data-seq="25"]').exists()).toBe(true)
    expect(top3).toBe(24 * 60 + 12)
    expect(w.text()).toContain('回到最新')

    // 4. 贴底离开后卸载重挂仍保持贴底
    const latestBtn = w.findAll('button.im-more').find((btn) => btn.text().includes('回到最新'))!
    await latestBtn.trigger('click')
    await flushPromises()
    expect(store.getRoomViewport(longRoom)?.mode).toBe('bottom')
    w.unmount()

    let top4 = 0
    w = mount(RoomThread, {
      attachTo: document.body,
      props: { room: longRoom, title: longRoom.title, people: [], contacts: [], visible: true },
    })
    const log4 = w.get<HTMLElement>('[role="log"]').element
    bindStreamGeometry(log4, () => top4, (v) => { top4 = v }, () => w.findAll('article[data-seq]').length)
    await flushPromises()
    expect(top4).toBe(60 * 60 - 300)
    expect(w.text()).not.toContain('回到最新')
  })
})
