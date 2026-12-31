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

    // 缩略图按钮的 mousedown 不得调用 preventDefault，否则会阻断 WKWebView / 浏览器原生 HTML5 拖拽启动
    const thumbEl = cards[0]!.get('.im-draft-media-thumb').element
    const mouseDownEvent = new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 })
    thumbEl.dispatchEvent(mouseDownEvent)
    expect(mouseDownEvent.defaultPrevented).toBe(false)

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
    // 拖拽进行中不应误触发预览点击
    await cards[1]!.get('.im-draft-media-thumb').trigger('click')
    expect(wrapper.emitted('preview')).toHaveLength(1)
    await cards[0]!.trigger('dragover', { dataTransfer: dt, clientX: 110 })
    expect(cards[0]!.classes()).toContain('is-drop-before')
    await cards[0]!.trigger('drop', { dataTransfer: dt })
    expect(wrapper.emitted('reorder')?.[0]).toEqual(['k2', 'k1', 'before'])
    await cards[1]!.trigger('dragend')
    await nextTick()

    // 拖拽结束后，正常点击仍可触发预览
    await cards[0]!.get('.im-draft-media-thumb').trigger('click')
    expect(wrapper.emitted('preview')).toHaveLength(2)

    await wrapper.get('.im-draft-media-add').trigger('click')
    expect(wrapper.emitted('add')).toHaveLength(1)
    wrapper.unmount()
  })

  it('拖拽重排结束后将焦点归还给原输入元素', async () => {
    const input = document.createElement('textarea')
    document.body.appendChild(input)
    input.focus()
    expect(document.activeElement).toBe(input)

    const f1 = new File(['a'], 'first.png', { type: 'image/png' })
    const f2 = new File(['b'], 'second.png', { type: 'image/png' })
    const wrapper = mount(ChatDraftMediaStrip, {
      props: {
        items: [
          { id: 'k1', file: f1, name: 'first.png', number: 1 },
          { id: 'k2', file: f2, name: 'second.png', number: 2 },
        ],
      },
      attachTo: document.body,
    })

    const cards = wrapper.findAll('.im-draft-media-card')
    const thumb = cards[0]!.get('.im-draft-media-thumb').element as HTMLButtonElement
    const downEvt = new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 })
    thumb.dispatchEvent(downEvt)
    expect(downEvt.defaultPrevented).toBe(false)
    thumb.focus()
    expect(document.activeElement).toBe(thumb)

    const dataMap = new Map<string, string>()
    const dt = {
      types: ['application/x-wao-draft-media-id'],
      effectAllowed: 'move',
      dropEffect: 'move',
      setData: (k: string, v: string) => dataMap.set(k, v),
      getData: (k: string) => dataMap.get(k) ?? '',
    }
    vi.spyOn(cards[1]!.element, 'getBoundingClientRect').mockReturnValue(new DOMRect(160, 0, 56, 56))
    await cards[0]!.trigger('dragstart', { dataTransfer: dt })
    await cards[1]!.trigger('dragover', { dataTransfer: dt, clientX: 205 })
    await cards[1]!.trigger('drop', { dataTransfer: dt })
    await cards[0]!.trigger('dragend')
    await nextTick()

    expect(wrapper.emitted('reorder')?.[0]).toEqual(['k1', 'k2', 'after'])
    expect(document.activeElement).toBe(input)

    wrapper.unmount()
    input.remove()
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

  it('开头/末尾/连续相邻图片芯片：方向键、Home/End、前后输入与零 \\u200B 序列化边界', async () => {
    const numbers = new Map<string, number>([
      ['k1', 1],
      ['k2', 2],
    ])
    const wrapper = mount(ChatRichEditor, {
      attachTo: document.body,
      props: {
        text: '',
        html: '<p><span data-chat-attachment-key="k1" aria-label="one.png"></span></p><p>下一行文字</p>',
        toolbar: false,
        placeholder: '输入消息',
        getImageNumber: ({ key }) => (key ? numbers.get(key) : undefined),
        imageVersion: 0,
      },
    })
    await flushPromises()
    await nextTick()

    const vm = wrapper.vm as unknown as {
      insert: (text: string) => void
      insertImage: (key: string, name: string) => void
      focus: (pos?: 'end') => void
    }
    const textbox = wrapper.get('[role="textbox"]').element as HTMLElement

    // 开头芯片前应补齐 ProseMirror-separator 以便 Chromium 落光标
    const firstP = textbox.querySelector('p')!
    expect(firstP.querySelectorAll('img.ProseMirror-separator').length).toBeGreaterThanOrEqual(1)

    // 模拟点击芯片右侧空白区域 → 光标落到芯片同一行后面并输入文字
    const chip = firstP.querySelector('.im-image-chip') as HTMLElement
    vi.spyOn(chip, 'getBoundingClientRect').mockReturnValue(new DOMRect(20, 10, 80, 22))
    firstP.dispatchEvent(new MouseEvent('mousedown', { button: 0, clientX: 140, clientY: 20, bubbles: true, cancelable: true }))
    await nextTick()
    vm.insert('行尾文字')
    await nextTick()

    // 按 Home 回到芯片最前面并输入文字
    textbox.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true, cancelable: true }))
    await nextTick()
    vm.insert('行首文字')
    await nextTick()

    const emittedChanges = wrapper.emitted('change') as [string, string][]
    const [latestText, latestHtml] = emittedChanges[emittedChanges.length - 1]!
    expect(latestText).toBe('行首文字行尾文字\n下一行文字')
    expect(latestText).not.toContain('\u200B')
    expect(latestHtml).not.toContain('\u200B')
    expect(latestHtml).toContain('行首文字<span data-chat-attachment-key="k1" aria-label="one.png"></span>行尾文字')

    // 连续相邻芯片 [图片 #1][图片 #2]：←/→ 穿越芯片不卡死，且可在中间插入文字
    wrapper.unmount()
    const adjacent = mount(ChatRichEditor, {
      attachTo: document.body,
      props: {
        text: '',
        html: '<p><span data-chat-attachment-key="k1" aria-label="one.png"></span><span data-chat-attachment-key="k2" aria-label="two.png"></span></p>',
        toolbar: false,
        placeholder: '输入消息',
        getImageNumber: ({ key }) => (key ? numbers.get(key) : undefined),
        imageVersion: 0,
      },
    })
    await flushPromises()
    await nextTick()
    const adjVm = adjacent.vm as unknown as {
      focus: (pos?: 'end') => void
      insert: (text: string) => void
    }
    const adjBox = adjacent.get('[role="textbox"]').element as HTMLElement
    adjVm.focus('end')
    await nextTick()
    // 从末尾按一次 ArrowLeft 落到 #1 与 #2 之间
    adjBox.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, cancelable: true }))
    await nextTick()
    adjVm.insert('中间')
    await nextTick()
    const adjEmitted = adjacent.emitted('change') as [string, string][]
    const [adjText, adjHtml] = adjEmitted[adjEmitted.length - 1]!
    expect(adjText).toBe('中间')
    expect(adjText).not.toContain('\u200B')
    expect(adjHtml).toContain(
      '<span data-chat-attachment-key="k1" aria-label="one.png"></span>中间<span data-chat-attachment-key="k2" aria-label="two.png"></span>',
    )
    adjacent.unmount()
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
    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      configurable: true,
      value: vi.fn().mockImplementation((query: string) => ({
        matches: false,
        media: query,
        onchange: null,
        addListener: vi.fn(),
        removeListener: vi.fn(),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        dispatchEvent: vi.fn(),
      })),
    })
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
    convStore.state = { ...convStore.state, rooms: [room, targetRoom] }
    await nextTick()

    await wrapper.get('article[data-seq="1"]').trigger('pointerenter')
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'f' }))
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

  it('中文输入法 compositionend 短窗内拦截 Enter/keyCode=13 防误发，超窗后恢复正常回车发送', async () => {
    vi.spyOn(api, 'messages').mockResolvedValue({ messages: [], reactions: [], attachments: [] })
    const sendSpy = vi.spyOn(api, 'send').mockResolvedValue(2)
    let now = 10_000
    vi.spyOn(Date, 'now').mockImplementation(() => now)

    wrapper = mount(RoomThread, {
      props: { room, people, title: '林晓', contacts: [], visible: true },
      attachTo: document.body,
    })
    await flushPromises()

    // 1) 纯文本 textarea 模式
    const textarea = wrapper.get('textarea')
    await textarea.setValue('你好')
    textarea.element.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
    textarea.element.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '你好' }))

    // 紧随 compositionend 40ms 内的 Enter / keyCode=13 必须被拦截
    now += 40
    const strayKey = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
    Object.defineProperty(strayKey, 'keyCode', { value: 13 })
    textarea.element.dispatchEvent(strayKey)
    await flushPromises()
    expect(strayKey.defaultPrevented).toBe(true)
    expect(sendSpy).not.toHaveBeenCalled()

    // 仅派发 keyCode=13（模拟部分第三方输入法边界）同样在短窗内被拦截
    now += 20
    const strayCodeOnly = new KeyboardEvent('keydown', { key: 'Process', bubbles: true, cancelable: true })
    Object.defineProperty(strayCodeOnly, 'keyCode', { value: 13 })
    textarea.element.dispatchEvent(strayCodeOnly)
    await flushPromises()
    expect(strayCodeOnly.defaultPrevented).toBe(true)
    expect(sendSpy).not.toHaveBeenCalled()

    // 超出短窗（>100ms）后，回车正常发送
    now += 100
    const normalEnter = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
    Object.defineProperty(normalEnter, 'keyCode', { value: 13 })
    textarea.element.dispatchEvent(normalEnter)
    await flushPromises()
    expect(sendSpy).toHaveBeenCalledTimes(1)
    expect(sendSpy.mock.calls[0]?.[1].body).toBe('你好')

    // 2) TipTap 富文本模式（贴图切换为富文本态）同样拦截短窗 Enter 且超窗后正常发送
    sendSpy.mockClear()
    pasteImage(wrapper.get('textarea').element, 'ime.png')
    await flushPromises()
    const richBox = wrapper.get('[role="textbox"]').element as HTMLElement
    richBox.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '附图' }))

    now += 30
    const richStrayEnter = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
    Object.defineProperty(richStrayEnter, 'keyCode', { value: 13 })
    richBox.dispatchEvent(richStrayEnter)
    await flushPromises()
    expect(richStrayEnter.defaultPrevented).toBe(true)
    expect(sendSpy).not.toHaveBeenCalled()

    now += 120
    const richNormalEnter = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
    Object.defineProperty(richNormalEnter, 'keyCode', { value: 13 })
    richBox.dispatchEvent(richNormalEnter)
    await flushPromises()
    expect(sendSpy).toHaveBeenCalledTimes(1)
  })

  it('截图 capture 完成后在纯文本与富文本双模式下均显式调用统一聚焦入口', async () => {
    vi.spyOn(api, 'messages').mockResolvedValue({ messages: [], reactions: [], attachments: [] })
    const prevCaptureChat = window.waoCaptureChat
    try {
      wrapper = mount(RoomThread, {
        props: { room, people, title: '林晓', contacts: [], visible: true },
        attachTo: document.body,
      })
      await flushPromises()

      // 1) 纯文本模式：捕获非图片文件（如录屏 mp4）保持纯文本态，显式聚焦 textarea
      const textareaEl = wrapper.get('textarea').element as HTMLTextAreaElement
      const textareaFocusSpy = vi.spyOn(textareaEl, 'focus')
      textareaEl.blur()
      window.waoCaptureChat = vi.fn(
        async () => new File(['video-bytes'], 'clip.mp4', { type: 'video/mp4' }),
      )
      await wrapper.get('button[aria-label="截图"]').trigger('click')
      await flushPromises()
      expect(textareaFocusSpy).toHaveBeenCalledWith({ preventScroll: true })
      expect(document.activeElement).toBe(textareaEl)

      // 2) 富文本模式：处于 TipTap 态时捕获截图，即使屏蔽 insertImage 的副作用仍显式调用 rich.focus()
      pasteImage(textareaEl, 'seed.png')
      await flushPromises()
      const richComp = wrapper.findComponent(ChatRichEditor)
      const richExposed = (
        richComp.vm as unknown as {
          $: {
            exposed: {
              focus: (pos?: 'end') => void
              insertImage: (key: string, name: string) => void
            }
          }
        }
      ).$.exposed
      const insertSpy = vi.spyOn(richExposed, 'insertImage').mockImplementation(() => {})
      const richFocusSpy = vi.spyOn(richExposed, 'focus')
      const richBox = wrapper.get('[role="textbox"]').element as HTMLElement
      richBox.blur()

      window.waoCaptureChat = vi.fn(
        async () => new File(['png-bytes'], 'shot.png', { type: 'image/png' }),
      )
      await wrapper.get('button[aria-label="截图"]').trigger('click')
      await flushPromises()

      expect(insertSpy).toHaveBeenCalledTimes(1)
      expect(richFocusSpy).toHaveBeenCalledTimes(1)
      expect(richFocusSpy).toHaveBeenCalledWith(undefined)
    } finally {
      window.waoCaptureChat = prevCaptureChat
    }
  })
})
