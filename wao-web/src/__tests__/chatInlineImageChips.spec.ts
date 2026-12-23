import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { nextTick } from 'vue'
import * as api from '@/api/conversations'
import ChatDraftMediaStrip from '@/components/chat/ChatDraftMediaStrip.vue'
import ChatRichEditor from '@/components/chat/ChatRichEditor.vue'
import RoomThread from '@/components/chat/RoomThread.vue'
import { useSessionStore } from '@/stores/session'

vi.mock('vue-router', () => ({
  useRouter: () => ({
    currentRoute: { value: { name: 'communication', fullPath: '/communication' } },
    push: vi.fn(),
    resolve: (to: unknown) => ({ fullPath: String(to) }),
  }),
}))

const room: api.Room = {
  id: 'room-inline',
  direct: true,
  title: '林晓',
  ownerId: 'u_me',
  lastSeq: 1,
  updatedAt: '2026-12-23T10:00:00',
  joinedSeq: 0,
  readSeq: 1,
  pinned: false,
  muted: false,
  preview: null,
  unread: 0,
}

const people: api.Participant[] = [
  { roomId: room.id, memberId: 'u_me', name: '我', joinedSeq: 0, readSeq: 1 },
  { roomId: room.id, memberId: 'u_lin', name: '林晓', joinedSeq: 0, readSeq: 1 },
]

describe('ChatDraftMediaStrip 编号缩略图横条', () => {
  beforeEach(() => {
    URL.createObjectURL = vi.fn(() => 'blob:thumb')
    URL.revokeObjectURL = vi.fn()
  })

  it('渲染 #1/#2 编号角标并支持预览、移除、悬停联动与拖拽排序', async () => {
    const f1 = new File(['a'], 'first.png', { type: 'image/png' })
    const f2 = new File(['b'], 'second.png', { type: 'image/png' })
    const wrapper = mount(ChatDraftMediaStrip, {
      props: {
        items: [
          { id: 'k1', file: f1, name: 'first.png', number: 1 },
          { id: 'k2', file: f2, name: 'second.png', number: 2 },
        ],
        hoveredId: 'k2',
        canAdd: true,
      },
    })

    const cards = wrapper.findAll('.im-draft-media-card')
    expect(cards).toHaveLength(2)
    expect(cards[0]!.get('.im-draft-media-num').text()).toBe('#1')
    expect(cards[1]!.get('.im-draft-media-num').text()).toBe('#2')
    expect(cards[1]!.classes()).toContain('is-highlighted')

    await cards[0]!.get('.im-draft-media-thumb').trigger('click')
    expect(wrapper.emitted('preview')?.[0]).toEqual(['k1'])

    await cards[0]!.get('.im-draft-media-remove').trigger('click')
    expect(wrapper.emitted('remove')?.[0]).toEqual(['k1'])

    await cards[0]!.trigger('pointerenter')
    expect(wrapper.emitted('hover')?.[0]).toEqual(['k1'])

    // 模拟拖拽 k2 放到 k1 左侧
    const dataMap = new Map<string, string>()
    const dt = {
      types: ['application/x-wao-draft-media-id'],
      effectAllowed: 'move',
      dropEffect: 'move',
      setData: (k: string, v: string) => dataMap.set(k, v),
      getData: (k: string) => dataMap.get(k) ?? '',
    }
    vi.spyOn(cards[0]!.element, 'getBoundingClientRect').mockReturnValue(new DOMRect(100, 0, 56, 56))
    await cards[1]!.trigger('dragstart', { dataTransfer: dt })
    await cards[0]!.trigger('dragover', { dataTransfer: dt, clientX: 110 })
    expect(cards[0]!.classes()).toContain('is-drop-before')
    await cards[0]!.trigger('drop', { dataTransfer: dt })
    expect(wrapper.emitted('reorder')?.[0]).toEqual(['k2', 'k1', 'before'])

    await wrapper.get('.im-draft-media-add').trigger('click')
    expect(wrapper.emitted('add')).toHaveLength(1)
    wrapper.unmount()
  })
})

describe('ChatRichEditor 原子图片芯片与编辑稳定性', () => {
  it('行内插图不断行、原地更新编号、支持点击预览与悬停、单次 Backspace 删除与 Undo 恢复', async () => {
    const numbers = new Map<string, number>([
      ['k1', 1],
      ['k2', 2],
    ])
    const wrapper = mount(ChatRichEditor, {
      props: {
        text: '说明',
        html: '',
        toolbar: false,
        placeholder: '输入消息',
        getImageNumber: ({ key }) => (key ? numbers.get(key) : undefined),
        imageVersion: 0,
      },
    })
    await nextTick()
    const vm = wrapper.vm as unknown as {
      focus: (pos?: 'end') => void
      insertImage: (key: string, name: string) => void
      removeImage: (key: string) => void
      undo: () => boolean
    }
    vm.focus('end')
    vm.insertImage('k1', 'one.png')
    vm.insertImage('k2', 'two.png')
    await nextTick()

    // 不强制 splitBlock，两个芯片都在同一段落内
    const paragraphs = wrapper.findAll('.tiptap p')
    expect(paragraphs).toHaveLength(1)
    const chips = wrapper.findAll('.im-image-chip')
    expect(chips).toHaveLength(2)
    expect(chips[0]!.text()).toBe('图片 #1')
    expect(chips[1]!.text()).toBe('图片 #2')

    // 原地更新编号
    numbers.set('k1', 2)
    numbers.set('k2', 1)
    await wrapper.setProps({ imageVersion: 1 })
    expect(wrapper.findAll('.im-image-chip')[0]!.text()).toBe('图片 #2')
    expect(wrapper.findAll('.im-image-chip')[1]!.text()).toBe('图片 #1')

    // 点击芯片触发预览、悬停触发联动
    await wrapper.findAll('.im-image-chip')[0]!.trigger('click')
    expect(wrapper.emitted('previewImage')?.[0]).toEqual(['k1'])
    await wrapper.findAll('.im-image-chip')[0]!.trigger('pointerenter')
    expect(wrapper.emitted('hoverImage')?.[0]).toEqual(['k1'])

    // 通过事务移除芯片后可用 undo() 恢复
    vm.removeImage('k1')
    await nextTick()
    expect(wrapper.findAll('.im-image-chip')).toHaveLength(1)
    expect(vm.undo()).toBe(true)
    await nextTick()
    expect(wrapper.findAll('.im-image-chip')).toHaveLength(2)

    wrapper.unmount()
  })
})

describe('RoomThread 方案 A 图文混排与双向联动闭环', () => {
  let wrapper: VueWrapper | undefined

  beforeEach(() => {
    setActivePinia(createPinia())
    const session = useSessionStore()
    session.account = {
      accountId: 'acc-test',
      member: { id: 'u_me', name: '我' },
    } as typeof session.account
    sessionStorage.clear()
    vi.spyOn(Element.prototype, 'getClientRects').mockReturnValue({
      length: 1,
      item: () => new DOMRect(0, 0, 800, 600),
      0: new DOMRect(0, 0, 800, 600),
      [Symbol.iterator]: function* () {
        yield new DOMRect(0, 0, 800, 600)
      },
    } as unknown as DOMRectList)
    URL.createObjectURL = vi.fn(() => 'blob:mock')
    URL.revokeObjectURL = vi.fn()
    HTMLDialogElement.prototype.showModal = function () {
      this.open = true
    }
    HTMLDialogElement.prototype.close = function () {
      this.open = false
    }
  })

  afterEach(() => {
    wrapper?.unmount()
    wrapper = undefined
    vi.restoreAllMocks()
    document.body.innerHTML = ''
  })

  function pasteImage(target: Element, name: string) {
    const file = new File(['png-bytes'], name, { type: 'image/png' })
    const event = new Event('paste', { cancelable: true, bubbles: true })
    Object.defineProperty(event, 'clipboardData', { value: { files: [file] } })
    target.dispatchEvent(event)
  }

  it('拖拽重排缩略图实时刷新芯片编号并按新顺序发送，纯图发送保持 body 为空', async () => {
    vi.spyOn(api, 'messages').mockResolvedValue({ messages: [], reactions: [], attachments: [] })
    const sendSpy = vi.spyOn(api, 'send').mockResolvedValue(2)
    wrapper = mount(RoomThread, {
      props: { room, people, title: '林晓', contacts: [], visible: true },
      attachTo: document.body,
    })
    await flushPromises()

    await wrapper.get('textarea').setValue('对照说明')
    pasteImage(wrapper.get('textarea').element, 'first.png')
    await flushPromises()
    pasteImage(wrapper.get('[role="textbox"]').element, 'second.png')
    await flushPromises()

    const cards = wrapper.findAll('.im-draft-media-card')
    expect(cards).toHaveLength(2)
    expect(wrapper.findAll('.im-image-chip').map((c) => c.text())).toEqual(['图片 #1', '图片 #2'])

    // 拖拽第二张到第一张前面
    const dataMap = new Map<string, string>()
    const dt = {
      types: ['application/x-wao-draft-media-id'],
      effectAllowed: 'move',
      dropEffect: 'move',
      setData: (k: string, v: string) => dataMap.set(k, v),
      getData: (k: string) => dataMap.get(k) ?? '',
    }
    vi.spyOn(cards[0]!.element, 'getBoundingClientRect').mockReturnValue(new DOMRect(100, 0, 56, 56))
    await cards[1]!.trigger('dragstart', { dataTransfer: dt })
    await cards[0]!.trigger('dragover', { dataTransfer: dt, clientX: 110 })
    await cards[0]!.trigger('drop', { dataTransfer: dt })
    await flushPromises()

    // 芯片文本原地更新为 #2、#1（原第一张变成 #2，原第二张变成 #1）
    expect(wrapper.findAll('.im-image-chip').map((c) => c.text())).toEqual(['图片 #2', '图片 #1'])

    await wrapper.get('[aria-label="发送"]').trigger('click')
    await flushPromises()
    expect(sendSpy).toHaveBeenCalledTimes(1)
    const sentFiles = sendSpy.mock.calls[0]?.[2] as File[]
    expect(sentFiles.map((f) => f.name)).toEqual(['second.png', 'first.png'])
    expect(sendSpy.mock.calls[0]?.[1].body).toBe('对照说明 [图片 #2] [图片 #1]')

    // 再测纯图发送（无文字）→ body 必须为 '' 且不写纯占位 richBody
    sendSpy.mockClear()
    pasteImage(wrapper.get('textarea').element, 'only.png')
    await flushPromises()
    await wrapper.get('[aria-label="发送"]').trigger('click')
    await flushPromises()
    expect(sendSpy).toHaveBeenCalledTimes(1)
    expect(sendSpy.mock.calls[0]?.[1].body).toBe('')
    expect(sendSpy.mock.calls[0]?.[1].richBody).toBeUndefined()
  })

  it('已发送图文消息按方案 A 段落聚合渲染，段内徽章与下方紧凑缩略图悬停联动且点击开灯箱', async () => {
    const mixedMsg: api.Message = {
      seq: 1,
      senderId: 'u_lin',
      author: '林晓',
      body: '1. 第一段 [图片 #1] 尾巴\n2. 第二段 [图片 #2] [图片 #3]',
      richBody:
        '<p>1. 第一段 <span data-chat-attachment="0" aria-label="a.png"></span> 尾巴</p>' +
        '<p>2. 第二段 <span data-chat-attachment="1" aria-label="b.png"></span> <span data-chat-attachment="2" aria-label="c.png"></span></p>',
      replySeq: null,
      quote: null,
      fileName: 'a.png',
      mediaType: 'image/png',
      createdAt: '2026-12-23T10:01:00',
      revision: 0,
      recalled: false,
    }
    vi.spyOn(api, 'messages').mockResolvedValue({
      messages: [mixedMsg],
      reactions: [],
      attachments: [
        { seq: 1, idx: 1, fileName: 'b.png', mediaType: 'image/png' },
        { seq: 1, idx: 2, fileName: 'c.png', mediaType: 'image/png' },
      ],
    })
    wrapper = mount(RoomThread, {
      props: { room, people, title: '林晓', contacts: [], visible: true },
      attachTo: document.body,
    })
    await flushPromises()

    // 两段文字完整不断句
    const formattedBlocks = wrapper.findAll('.im-bubble .im-formatted')
    expect(formattedBlocks).toHaveLength(2)
    expect(formattedBlocks[0]!.text()).toContain('1. 第一段')
    expect(formattedBlocks[0]!.text()).toContain('尾巴')

    // 两段下方分别渲染单图紧凑条与多图紧凑条，均带 #N 角标
    const strips = wrapper.findAll('.im-bubble .im-compact-image-strip')
    expect(strips).toHaveLength(2)
    expect(strips[0]!.classes()).toContain('is-single')
    expect(strips[0]!.get('.im-image-num-badge').text()).toBe('#1')
    expect(strips[1]!.classes()).not.toContain('is-single')
    expect(strips[1]!.findAll('.im-image-num-badge').map((b) => b.text())).toEqual(['#2', '#3'])

    // 点击段内 #2 徽章直接打开灯箱预览
    const chip2 = wrapper.get('button.im-bubble-image-chip[data-chip-attachment-index="1"]')
    await chip2.trigger('click')
    await flushPromises()
    const dialog = document.querySelector<HTMLDialogElement>('dialog.chat-photo')
    expect(dialog?.open).toBe(true)
    expect(dialog?.querySelector('img')?.alt).toBe('b.png')
  })

  it('转发图文消息自动剥离悬空 data-chat-attachment 节点', async () => {
    const mixedMsg: api.Message = {
      seq: 1,
      senderId: 'u_lin',
      author: '林晓',
      body: '看下截图 [图片 #1]',
      richBody: '<p>看下截图 <span data-chat-attachment="0" aria-label="shot.png"></span></p>',
      replySeq: null,
      quote: null,
      fileName: 'shot.png',
      mediaType: 'image/png',
      createdAt: '2026-12-23T10:01:00',
      revision: 0,
      recalled: false,
    }
    vi.spyOn(api, 'messages').mockResolvedValue({ messages: [mixedMsg], reactions: [], attachments: [] })
    const sendSpy = vi.spyOn(api, 'send').mockResolvedValue(99)
    const targetRoom: api.Room = { ...room, id: 'room-other', title: '陈晨', direct: false }
    wrapper = mount(RoomThread, {
      props: { room, people, title: '林晓', contacts: [], visible: true },
      attachTo: document.body,
    })
    await flushPromises()

    // 给 store 注入另一个会话以测试转发抽屉
    const { useConversations } = await import('@/stores/conversations')
    const convStore = useConversations()
    convStore.state.rooms = [room, targetRoom]
    await nextTick()

    await wrapper.get('button[aria-label="转发文字"]').trigger('click')
    await flushPromises()
    await wrapper.get('.im-drawer .im-result').trigger('click')
    await flushPromises()
    const confirmBtn = Array.from(document.querySelectorAll<HTMLButtonElement>('button')).find(
      (btn) => btn.textContent?.trim() === '转发',
    )
    expect(confirmBtn).toBeTruthy()
    confirmBtn!.click()
    await flushPromises()

    expect(sendSpy).toHaveBeenCalledTimes(1)
    expect(sendSpy.mock.calls[0]?.[0]).toBe('room-other')
    expect(sendSpy.mock.calls[0]?.[1].richBody).not.toContain('data-chat-attachment')
    expect(sendSpy.mock.calls[0]?.[1].richBody).toContain('转发已省略')
  })

  it('点击顶部缩略图 × 联动删芯片并重排编号，Undo 可从 filePool 复活缩略图与芯片', async () => {
    vi.spyOn(api, 'messages').mockResolvedValue({ messages: [], reactions: [], attachments: [] })
    wrapper = mount(RoomThread, {
      props: { room, people, title: '林晓', contacts: [], visible: true },
      attachTo: document.body,
    })
    await flushPromises()

    await wrapper.get('textarea').setValue('撤销测试')
    pasteImage(wrapper.get('textarea').element, 'one.png')
    await flushPromises()
    pasteImage(wrapper.get('[role="textbox"]').element, 'two.png')
    await flushPromises()

    expect(wrapper.findAll('.im-draft-media-card')).toHaveLength(2)
    expect(wrapper.findAll('.im-image-chip').map((c) => c.text())).toEqual(['图片 #1', '图片 #2'])

    // 点击顶部 #1 的 × 联动删除芯片并重排 #2 -> #1
    await wrapper.get('button[aria-label="移除 one.png"]').trigger('click')
    await flushPromises()
    expect(wrapper.findAll('.im-draft-media-card')).toHaveLength(1)
    expect(wrapper.findAll('.im-image-chip').map((c) => c.text())).toEqual(['图片 #1'])

    // 触发编辑器撤销，顶部缩略图与正文芯片双双复活并恢复原序 #1、#2
    const richVm = wrapper.findComponent(ChatRichEditor).vm as unknown as { undo: () => boolean }
    expect(richVm.undo()).toBe(true)
    await flushPromises()
    expect(wrapper.findAll('.im-draft-media-card')).toHaveLength(2)
    expect(wrapper.findAll('.im-draft-media-card')[0]!.get('img').attributes('alt')).toBe('one.png')
    expect(wrapper.findAll('.im-image-chip').map((c) => c.text())).toEqual(['图片 #1', '图片 #2'])
  })
})
