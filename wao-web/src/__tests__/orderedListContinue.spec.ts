import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { nextTick } from 'vue'
import * as api from '@/api/conversations'
import ChatRichEditor from '@/components/chat/ChatRichEditor.vue'
import RoomThread from '@/components/chat/RoomThread.vue'
import NavChatInput from '@/components/nav/NavChatInput.vue'
import { useSessionStore } from '@/stores/session'
import {
  computeOrderedListBackspaceForText,
  computeOrderedListEnterForText,
  matchOrderedListPrefix,
} from '@/utils/orderedListContinue'

vi.mock('vue-router', () => ({
  useRouter: () => ({
    currentRoute: { value: { name: 'communication', fullPath: '/communication' } },
    push: vi.fn(),
    resolve: (to: unknown) => ({ fullPath: String(to) }),
  }),
}))

const room: api.Room = {
  id: 'room-ordered-list',
  direct: true,
  title: '林晓',
  ownerId: 'u_me',
  lastSeq: 1,
  updatedAt: '2026-12-25T10:00:00',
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

function applyEdit(value: string, edit: NonNullable<ReturnType<typeof computeOrderedListEnterForText>>) {
  return value.slice(0, edit.replaceFrom) + edit.insertText + value.slice(edit.replaceTo)
}

describe('orderedListContinue 纯函数规则与边界', () => {
  it('匹配 1. / 1、 / 1、  / 1．  并按原缩进与空格递增', () => {
    expect(matchOrderedListPrefix('1. 第一条')).toMatchObject({
      indent: '',
      number: 1,
      separator: '.',
      afterSpace: ' ',
      prefix: '1. ',
      nextPrefix: '2. ',
    })
    expect(matchOrderedListPrefix('  3.  带缩进')).toMatchObject({
      indent: '  ',
      number: 3,
      separator: '.',
      afterSpace: '  ',
      prefix: '  3.  ',
      nextPrefix: '  4.  ',
    })
    expect(matchOrderedListPrefix('1、第一条')).toMatchObject({
      number: 1,
      separator: '、',
      afterSpace: '',
      prefix: '1、',
      nextPrefix: '2、',
    })
    expect(matchOrderedListPrefix('1、 第一条')).toMatchObject({
      number: 1,
      separator: '、',
      afterSpace: ' ',
      prefix: '1、 ',
      nextPrefix: '2、 ',
    })
    expect(matchOrderedListPrefix('9、第九条')).toMatchObject({
      number: 9,
      separator: '、',
      nextPrefix: '10、',
    })
    expect(matchOrderedListPrefix('1． 全角点号')).toMatchObject({
      number: 1,
      separator: '．',
      afterSpace: ' ',
      prefix: '1． ',
      nextPrefix: '2． ',
    })
  })

  it('不误触发小数、日期、超长数字、零开头或全角点号无空格', () => {
    expect(matchOrderedListPrefix('1.5元')).toBeNull()
    expect(matchOrderedListPrefix('2026.12.25')).toBeNull()
    expect(matchOrderedListPrefix('20261225、今天')).toBeNull()
    expect(matchOrderedListPrefix('10000. 超过上限')).toBeNull()
    expect(matchOrderedListPrefix('0. 零开头')).toBeNull()
    expect(matchOrderedListPrefix('01. 补零')).toBeNull()
    expect(matchOrderedListPrefix('1．无空格')).toBeNull()
    expect(matchOrderedListPrefix('普通文本')).toBeNull()
  })

  it('支持行中拆分，光标位于前缀之前或内部时不续号', () => {
    // 1. 第一|部分 -> 1. 第一\n2. 部分
    const text = '1. 第一部分'
    const splitEdit = computeOrderedListEnterForText(text, 5, 5)
    expect(splitEdit).not.toBeNull()
    expect(splitEdit?.kind).toBe('continue')
    expect(applyEdit(text, splitEdit!)).toBe('1. 第一\n2. 部分')
    expect(splitEdit?.nextCaret).toBe('1. 第一\n2. '.length)

    // 光标在行首 |1. 第一部分 或前缀内 1|. 第一部分：不续号
    expect(computeOrderedListEnterForText(text, 0, 0)).toBeNull()
    expect(computeOrderedListEnterForText(text, 1, 1)).toBeNull()
    expect(computeOrderedListEnterForText(text, 2, 2)).toBeNull()
  })

  it('空序号行再次换行或按 Backspace 清除前缀，非空行 Backspace 不拦截', () => {
    for (const prefix of ['3. ', '3、', '3、 ', '  2． ']) {
      const value = `1. 第一条\n${prefix}`
      const end = value.length

      const enterEdit = computeOrderedListEnterForText(value, end, end)
      expect(enterEdit?.kind).toBe('clear-prefix')
      expect(applyEdit(value, enterEdit!)).toBe('1. 第一条\n')
      expect(enterEdit?.nextCaret).toBe('1. 第一条\n'.length)

      const bsEdit = computeOrderedListBackspaceForText(value, end, end)
      expect(bsEdit?.kind).toBe('clear-prefix')
      expect(applyEdit(value, bsEdit!)).toBe('1. 第一条\n')
      expect(bsEdit?.nextCaret).toBe('1. 第一条\n'.length)
    }

    // 非空行 Backspace 不拦截
    expect(computeOrderedListBackspaceForText('1. 第一条', 3, 3)).toBeNull()
    expect(computeOrderedListBackspaceForText('1. 第一条', 6, 6)).toBeNull()
    // 存在选区时 Backspace 不拦截
    expect(computeOrderedListBackspaceForText('3. ', 1, 3)).toBeNull()
  })
})

describe('ChatRichEditor 有序续行、图片芯片共存与 Undo 撤销', () => {
  type RichVm = {
    focus: (pos?: 'end') => void
    insertImage: (key: string, name: string) => void
    selectPlainRange: (from: number, to: number) => void
    handleOrderedListEnter: () => boolean
    handleOrderedListBackspace: () => boolean
    undo: () => boolean
  }

  it('支持行中拆分、空序号退出、单步 Undo 撤销', async () => {
    const changes: string[] = []
    const wrapper = mount(ChatRichEditor, {
      props: {
        text: '1. 第一部分',
        html: '',
        toolbar: false,
        placeholder: '输入消息',
        onChange: (t: string) => changes.push(t),
      },
    })
    await nextTick()
    const vm = wrapper.vm as unknown as RichVm

    // 前缀前回车不续号
    vm.selectPlainRange(0, 0)
    expect(vm.handleOrderedListEnter()).toBe(false)

    // 行中拆分：1. 第一|部分 -> 1. 第一\n2. 部分
    vm.selectPlainRange(5, 5)
    expect(vm.handleOrderedListEnter()).toBe(true)
    await nextTick()
    expect(changes[changes.length - 1]).toBe('1. 第一\n2. 部分')

    // Undo 单步撤销回原段落
    expect(vm.undo()).toBe(true)
    await nextTick()
    expect(changes[changes.length - 1]).toBe('1. 第一部分')

    // 末尾续行后，在空序号 2. 上按 Backspace 清除并可 Undo
    vm.focus('end')
    expect(vm.handleOrderedListEnter()).toBe(true)
    await nextTick()
    expect(changes[changes.length - 1]).toBe('1. 第一部分\n2. ')

    expect(vm.handleOrderedListBackspace()).toBe(true)
    await nextTick()
    expect(changes[changes.length - 1]).toBe('1. 第一部分\n')

    expect(vm.undo()).toBe(true)
    await nextTick()
    expect(changes[changes.length - 1]).toBe('1. 第一部分\n2. ')

    // 空序号行再次换行退出续行
    expect(vm.handleOrderedListEnter()).toBe(true)
    await nextTick()
    expect(changes[changes.length - 1]).toBe('1. 第一部分\n')

    wrapper.unmount()
  })

  it('兼容行内原子图片芯片：含图行末尾续行不损坏芯片，仅含序号+图片不误判为空序号', async () => {
    const changes: string[] = []
    const numbers = new Map<string, number>([['k1', 1]])
    const wrapper = mount(ChatRichEditor, {
      props: {
        text: '1. ',
        html: '',
        toolbar: false,
        placeholder: '输入消息',
        getImageNumber: ({ key }) => (key ? numbers.get(key) : undefined),
        onChange: (t: string) => changes.push(t),
      },
    })
    await nextTick()
    const vm = wrapper.vm as unknown as RichVm

    vm.focus('end')
    vm.insertImage('k1', 'shot.png')
    await nextTick()
    expect(wrapper.findAll('.im-image-chip')).toHaveLength(1)

    // 行内已有图片芯片，即使无文字也不应误判为空序号，按换行应续出 "2. " 且保留图片芯片
    expect(vm.handleOrderedListEnter()).toBe(true)
    await nextTick()
    expect(wrapper.findAll('.im-image-chip')).toHaveLength(1)
    expect(wrapper.findAll('.tiptap p')).toHaveLength(2)
    expect(changes[changes.length - 1]).toBe('1. \n2. ')

    // Undo 后恢复为单段落含图片芯片
    expect(vm.undo()).toBe(true)
    await nextTick()
    expect(wrapper.findAll('.im-image-chip')).toHaveLength(1)
    expect(wrapper.findAll('.tiptap p')).toHaveLength(1)

    wrapper.unmount()
  })

  it('兼容段落内 hardBreak (<br>) 后的序号续行与中文顿号/全角点号', async () => {
    const changes: string[] = []
    const wrapper = mount(ChatRichEditor, {
      props: {
        text: '',
        html: '<p>说明<br>9、第九条</p>',
        toolbar: false,
        placeholder: '输入消息',
        onChange: (t: string) => changes.push(t),
      },
    })
    await nextTick()
    const vm = wrapper.vm as unknown as RichVm

    vm.focus('end')
    expect(vm.handleOrderedListEnter()).toBe(true)
    await nextTick()
    expect(changes[changes.length - 1]).toBe('说明\n9、第九条\n10、')

    wrapper.unmount()
  })
})

describe('RoomThread 聊天输入框有序续行与防误触集成', () => {
  let wrapper: VueWrapper | undefined

  beforeEach(() => {
    setActivePinia(createPinia())
    const session = useSessionStore()
    session.account = {
      accountId: 'acc-test',
      member: { id: 'u_me', name: '我' },
    } as typeof session.account
    localStorage.clear()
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

  function dispatchKey(
    el: Element,
    key: string,
    options: { shiftKey?: boolean; isComposing?: boolean; keyCode?: number } = {},
  ) {
    const evt = new KeyboardEvent('keydown', {
      key,
      shiftKey: options.shiftKey ?? false,
      bubbles: true,
      cancelable: true,
    })
    if (options.isComposing) {
      Object.defineProperty(evt, 'isComposing', { value: true })
    }
    if (options.keyCode != null) {
      Object.defineProperty(evt, 'keyCode', { value: options.keyCode })
    }
    el.dispatchEvent(evt)
    return evt
  }

  it('默认 Enter 发送模式：Shift+Enter 自动续行、空序号退出，Enter 正常发送不拦截', async () => {
    vi.spyOn(api, 'messages').mockResolvedValue({ messages: [], reactions: [], attachments: [] })
    const sendSpy = vi.spyOn(api, 'send').mockResolvedValue(2)

    wrapper = mount(RoomThread, {
      props: { room, people, title: '林晓', contacts: [], visible: true },
      attachTo: document.body,
    })
    await flushPromises()

    const ta = wrapper.get('textarea').element as HTMLTextAreaElement
    await wrapper.get('textarea').setValue('1. 第一条')
    ta.setSelectionRange(ta.value.length, ta.value.length)

    // Shift+Enter 触发换行并自动续出 "2. "
    const shiftEnter = dispatchKey(ta, 'Enter', { shiftKey: true })
    expect(shiftEnter.defaultPrevented).toBe(true)
    await nextTick()
    expect(ta.value).toBe('1. 第一条\n2. ')
    expect(sendSpy).not.toHaveBeenCalled()

    // 空序号行再次 Shift+Enter 清除 "2. "
    const clearEnter = dispatchKey(ta, 'Enter', { shiftKey: true })
    expect(clearEnter.defaultPrevented).toBe(true)
    await nextTick()
    expect(ta.value).toBe('1. 第一条\n')

    // 重新测试中文顿号 + Backspace 清除
    await wrapper.get('textarea').setValue('1、第一条')
    ta.setSelectionRange(ta.value.length, ta.value.length)
    dispatchKey(ta, 'Enter', { shiftKey: true })
    await nextTick()
    expect(ta.value).toBe('1、第一条\n2、')

    const bsEvt = dispatchKey(ta, 'Backspace')
    expect(bsEvt.defaultPrevented).toBe(true)
    await nextTick()
    expect(ta.value).toBe('1、第一条\n')

    // 按 Enter 正常发送，不被续行拦截
    dispatchKey(ta, 'Enter')
    await flushPromises()
    expect(sendSpy).toHaveBeenCalledTimes(1)
  })

  it('Shift+Enter 发送模式：Enter 续行，Shift+Enter 正常发送不拦截', async () => {
    localStorage.setItem('wao.im.sendShortcut.u_me', 'shift')
    vi.spyOn(api, 'messages').mockResolvedValue({ messages: [], reactions: [], attachments: [] })
    const sendSpy = vi.spyOn(api, 'send').mockResolvedValue(2)

    wrapper = mount(RoomThread, {
      props: { room, people, title: '林晓', contacts: [], visible: true },
      attachTo: document.body,
    })
    await flushPromises()

    const ta = wrapper.get('textarea').element as HTMLTextAreaElement
    await wrapper.get('textarea').setValue('3. 第三条')
    ta.setSelectionRange(ta.value.length, ta.value.length)

    // Enter 续行
    const enterEvt = dispatchKey(ta, 'Enter')
    expect(enterEvt.defaultPrevented).toBe(true)
    await nextTick()
    expect(ta.value).toBe('3. 第三条\n4. ')
    expect(sendSpy).not.toHaveBeenCalled()

    // Shift+Enter 发送
    dispatchKey(ta, 'Enter', { shiftKey: true })
    await flushPromises()
    expect(sendSpy).toHaveBeenCalledTimes(1)
  })

  it('严格遵守中文 IME 组合态与 compositionend 短窗保护，且多行粘贴不误触发', async () => {
    vi.spyOn(api, 'messages').mockResolvedValue({ messages: [], reactions: [], attachments: [] })
    const sendSpy = vi.spyOn(api, 'send').mockResolvedValue(2)

    wrapper = mount(RoomThread, {
      props: { room, people, title: '林晓', contacts: [], visible: true },
      attachTo: document.body,
    })
    await flushPromises()

    const ta = wrapper.get('textarea').element as HTMLTextAreaElement
    await wrapper.get('textarea').setValue('1. 测试')
    ta.setSelectionRange(ta.value.length, ta.value.length)

    // isComposing=true 不续行
    const composingEvt = dispatchKey(ta, 'Enter', { shiftKey: true, isComposing: true })
    expect(composingEvt.defaultPrevented).toBe(false)
    expect(ta.value).toBe('1. 测试')

    // keyCode=229 不续行
    const k229Evt = dispatchKey(ta, 'Enter', { shiftKey: true, keyCode: 229 })
    expect(k229Evt.defaultPrevented).toBe(false)
    expect(ta.value).toBe('1. 测试')

    // compositionstart -> compositionend 短窗内（<100ms）不续行也不发送
    ta.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
    dispatchKey(ta, 'Enter', { shiftKey: true })
    expect(ta.value).toBe('1. 测试')

    ta.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }))
    const postCompEvt = dispatchKey(ta, 'Enter', { shiftKey: true })
    expect(postCompEvt.defaultPrevented).toBe(true)
    expect(ta.value).toBe('1. 测试')
    expect(sendSpy).not.toHaveBeenCalled()

    // 多行粘贴不触发自动续号
    const pasteEvt = new Event('paste', { bubbles: true, cancelable: true })
    Object.defineProperty(pasteEvt, 'clipboardData', {
      value: { files: [], getData: () => '1. 甲\n2. 乙' },
    })
    ta.dispatchEvent(pasteEvt)
    await wrapper.get('textarea').setValue('1. 甲\n2. 乙')
    await nextTick()
    expect(ta.value).toBe('1. 甲\n2. 乙')
  })

  it('@ 提及浮层激活时按 Enter 选择成员，不触发序号续行', async () => {
    localStorage.setItem('wao.im.sendShortcut.u_me', 'shift')
    vi.spyOn(api, 'messages').mockResolvedValue({ messages: [], reactions: [], attachments: [] })

    wrapper = mount(RoomThread, {
      props: { room, people, title: '林晓', contacts: [], visible: true },
      attachTo: document.body,
    })
    await flushPromises()

    const ta = wrapper.get('textarea').element as HTMLTextAreaElement
    await wrapper.get('textarea').setValue('1. 请 @林')
    ta.setSelectionRange(ta.value.length, ta.value.length)
    await wrapper.get('textarea').trigger('input')
    await nextTick()

    // 浮层弹出后按 Enter 选中 @林晓，不续出 "2. "
    dispatchKey(ta, 'Enter')
    await nextTick()
    expect(ta.value).toContain('@林晓 ')
    expect(ta.value).not.toContain('\n2. ')
  })

  it('富文本模式含行内图片芯片时，Shift+Enter 续行不损坏芯片', async () => {
    vi.spyOn(api, 'messages').mockResolvedValue({ messages: [], reactions: [], attachments: [] })

    wrapper = mount(RoomThread, {
      props: { room, people, title: '林晓', contacts: [], visible: true },
      attachTo: document.body,
    })
    await flushPromises()

    await wrapper.get('textarea').setValue('1. 说明')
    const file = new File(['png-bytes'], 'demo.png', { type: 'image/png' })
    const pasteEvt = new Event('paste', { cancelable: true, bubbles: true })
    Object.defineProperty(pasteEvt, 'clipboardData', { value: { files: [file] } })
    wrapper.get('textarea').element.dispatchEvent(pasteEvt)
    await flushPromises()

    const textbox = wrapper.get('[role="textbox"]').element
    expect(wrapper.findAll('.im-image-chip')).toHaveLength(1)

    const shiftEnter = dispatchKey(textbox, 'Enter', { shiftKey: true })
    expect(shiftEnter.defaultPrevented).toBe(true)
    await nextTick()
    expect(wrapper.findAll('.im-image-chip')).toHaveLength(1)
    expect(wrapper.findAll('.tiptap p')).toHaveLength(2)
    expect(wrapper.findAll('.tiptap p')[1]!.element.textContent).toBe('2. ')
  })
})

describe('NavChatInput 快捷回复框有序续行复用', () => {
  it('Shift+Enter 续行、空序号 Backspace 清除、Enter 正常发送', async () => {
    const onSend = vi.fn()
    const wrapper = mount(NavChatInput, {
      props: {
        roomId: 'r1',
        label: '回复 林晓',
        historyScope: 'test',
        modelValue: '1. 第一条',
        onSend,
      },
      attachTo: document.body,
    })

    const ta = wrapper.get('textarea').element as HTMLTextAreaElement
    ta.setSelectionRange(ta.value.length, ta.value.length)

    ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', shiftKey: true, bubbles: true, cancelable: true }))
    await nextTick()
    expect(ta.value).toBe('1. 第一条\n2. ')
    expect(onSend).not.toHaveBeenCalled()

    ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Backspace', bubbles: true, cancelable: true }))
    await nextTick()
    expect(ta.value).toBe('1. 第一条\n')

    ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    expect(onSend).toHaveBeenCalledTimes(1)

    wrapper.unmount()
  })
})
