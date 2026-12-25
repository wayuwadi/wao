import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { nextTick } from 'vue'
import * as api from '@/api/conversations'
import RoomThread from '@/components/chat/RoomThread.vue'
import { useDataStore } from '@/stores/data'
import { useSessionStore } from '@/stores/session'
import {
  buildSlashCodeBlockEdit,
  chatSlashTriggerAt,
  filterChatSlashCommands,
  getChatSlashCommands,
  isInsideCodeContext,
  parseDirectSlashInvocation,
  removeSlashRangeFromText,
} from '@/utils/chatSlashCommands'

vi.mock('vue-router', () => ({
  useRouter: () => ({
    currentRoute: { value: { name: 'communication', fullPath: '/communication' } },
    push: vi.fn(),
    resolve: (to: unknown) => ({ fullPath: String(to) }),
  }),
}))

const directRoom: api.Room = {
  id: 'room-slash-direct',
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

const groupRoom: api.Room = {
  id: 'room-slash-group',
  direct: false,
  title: 'WAO 产品研发群',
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
  { roomId: groupRoom.id, memberId: 'u_me', name: '我', joinedSeq: 0, readSeq: 1 },
  { roomId: groupRoom.id, memberId: 'u_lin', name: '林晓', joinedSeq: 0, readSeq: 1 },
]

describe('chatSlashCommands 纯解析与命令规则', () => {
  it('仅在行首或空白字符后输入 / 时触发', () => {
    expect(chatSlashTriggerAt('/', 1)).toEqual({ from: 0, to: 1, query: '' })
    expect(chatSlashTriggerAt('/t', 2)).toEqual({ from: 0, to: 2, query: 't' })
    expect(chatSlashTriggerAt('/todo', 5)).toEqual({ from: 0, to: 5, query: 'todo' })
    expect(chatSlashTriggerAt('请看这里 /code', 10)).toEqual({ from: 5, to: 10, query: 'code' })
    expect(chatSlashTriggerAt('第一行\n/n', 6)).toEqual({ from: 4, to: 6, query: 'n' })
    expect(chatSlashTriggerAt('\t/clear', 7)).toEqual({ from: 1, to: 7, query: 'clear' })
    expect(chatSlashTriggerAt('1. /c', 5)).toEqual({ from: 3, to: 5, query: 'c' })
  })

  it('URL、路径、日期与双斜杠绝不误弹', () => {
    expect(chatSlashTriggerAt('https://', 8)).toBeUndefined()
    expect(chatSlashTriggerAt('https://example.com/todo', 24)).toBeUndefined()
    expect(chatSlashTriggerAt('http://localhost:5173/chat', 26)).toBeUndefined()
    expect(chatSlashTriggerAt('a/b', 3)).toBeUndefined()
    expect(chatSlashTriggerAt('src/utils/chat', 14)).toBeUndefined()
    expect(chatSlashTriggerAt('文档/计划', 5)).toBeUndefined()
    expect(chatSlashTriggerAt('2026/12/25', 10)).toBeUndefined()
    expect(chatSlashTriggerAt('// comment', 2)).toBeUndefined()
    expect(chatSlashTriggerAt('hello //t', 9)).toBeUndefined()
  })

  it('围栏代码块与行内代码内绝不误弹，闭合后恢复正常触发', () => {
    const inFence = '```\n/todo'
    expect(isInsideCodeContext(inFence)).toBe(true)
    expect(chatSlashTriggerAt(inFence, inFence.length)).toBeUndefined()

    const inLangFence = '```ts\nconst a = 1\n/code'
    expect(chatSlashTriggerAt(inLangFence, inLangFence.length)).toBeUndefined()

    const afterFence = '```\nconst a = 1\n```\n/todo'
    expect(isInsideCodeContext(afterFence)).toBe(false)
    expect(chatSlashTriggerAt(afterFence, afterFence.length)).toEqual({
      from: afterFence.length - 5,
      to: afterFence.length,
      query: 'todo',
    })

    const inInline = '运行 `npm run /test'
    expect(isInsideCodeContext(inInline)).toBe(true)
    expect(chatSlashTriggerAt(inInline, inInline.length)).toBeUndefined()

    const afterInline = '运行 `npm run` /note'
    expect(isInsideCodeContext(afterInline)).toBe(false)
    expect(chatSlashTriggerAt(afterInline, afterInline.length)).toEqual({
      from: afterInline.length - 5,
      to: afterInline.length,
      query: 'note',
    })
  })

  it('一期收口 5 个真实命令并支持前缀优先过滤与无分身配置', () => {
    const allWithTwin = getChatSlashCommands({
      hasTwin: true,
      twinCount: 1,
      primaryTwinName: '小娃分身',
      isGroupRoom: true,
    })
    expect(allWithTwin.map((item) => item.id)).toEqual(['todo', 'note', 'code', 'twin', 'clear'])
    expect(allWithTwin.find((item) => item.id === 'twin')?.badge).toBe('@小娃分身')

    const filteredT = filterChatSlashCommands('t', {
      hasTwin: true,
      twinCount: 1,
      primaryTwinName: '小娃分身',
      isGroupRoom: true,
    })
    expect(filteredT.map((item) => item.id)).toEqual(['todo', 'twin'])

    const hiddenTwin = getChatSlashCommands({
      hasTwin: false,
      twinCount: 0,
      isGroupRoom: false,
      hideUnavailableTwin: true,
    })
    expect(hiddenTwin.map((item) => item.id)).toEqual(['todo', 'note', 'code', 'clear'])

    const groupGuideTwin = getChatSlashCommands({
      hasTwin: false,
      twinCount: 0,
      isGroupRoom: true,
    })
    expect(groupGuideTwin.find((item) => item.id === 'twin')?.badge).toBe('去配置')
  })

  it('解析直接带参命令并正确构造代码块与移除选区编辑', () => {
    expect(parseDirectSlashInvocation('/todo 买牛奶')).toEqual({ command: 'todo', arg: '买牛奶' })
    expect(parseDirectSlashInvocation('/note 今天的灵感\n第二行')).toEqual({
      command: 'note',
      arg: '今天的灵感\n第二行',
    })
    expect(parseDirectSlashInvocation('/todo   ')).toBeNull()
    expect(parseDirectSlashInvocation('https://example.com')).toBeNull()

    const atStart = buildSlashCodeBlockEdit('/code', { from: 0, to: 5 })
    expect(atStart.nextValue).toBe('```\n\n```')
    expect(atStart.nextCaret).toBe(4)

    const midLine = buildSlashCodeBlockEdit('请看 /code 后续', { from: 3, to: 8 })
    expect(midLine.nextValue).toBe('请看 \n```\n\n```\n 后续')
    expect(midLine.nextCaret).toBe(8)

    expect(removeSlashRangeFromText('你好 /todo 世界', { from: 3, to: 8 })).toEqual({
      nextValue: '你好 世界',
      nextCaret: 3,
    })
  })
})

describe('RoomThread 聊天框斜杠命令面板集成测试', () => {
  const wrappers: VueWrapper[] = []
  let sendSpy: ReturnType<typeof vi.spyOn>
  let groupBotsSpy: ReturnType<typeof vi.spyOn>

  beforeEach(() => {
    localStorage.clear()
    setActivePinia(createPinia())
    const session = useSessionStore()
    session.account = {
      accountId: 'acc-1',
      member: { id: 'u_me', name: '我' },
    } as typeof session.account

    vi.spyOn(api, 'messages').mockResolvedValue({
      messages: [],
      reactions: [],
      attachments: [],
    })
    vi.spyOn(api, 'read').mockResolvedValue(undefined as never)
    sendSpy = vi.spyOn(api, 'send').mockResolvedValue(2 as never)
    groupBotsSpy = vi.spyOn(api, 'groupBots').mockResolvedValue([])

    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      value: vi.fn().mockReturnValue({
        matches: false,
        media: '(pointer:coarse)',
        onchange: null,
        addListener: vi.fn(),
        removeListener: vi.fn(),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        dispatchEvent: vi.fn(),
      }),
    })
  })

  afterEach(() => {
    while (wrappers.length) wrappers.pop()?.unmount()
    vi.restoreAllMocks()
  })

  async function mountThread(room: api.Room = groupRoom) {
    const wrapper = mount(RoomThread, {
      props: {
        room,
        title: room.title,
        people,
        contacts: [],
        visible: true,
      },
      global: {
        stubs: {
          teleport: true,
        },
      },
    })
    wrappers.push(wrapper)
    await flushPromises()
    await nextTick()
    return wrapper
  }

  async function typeInTextarea(wrapper: VueWrapper, value: string, caret = value.length) {
    const ta = wrapper.find('textarea')
    const el = ta.element as HTMLTextAreaElement
    el.value = value
    el.setSelectionRange(caret, caret)
    await ta.trigger('input')
    await nextTick()
    return ta
  }

  it('输入 / 弹出 5 项命令面板，URL 不误弹，↑↓/Esc/Enter 键盘操作不误发消息', async () => {
    const wrapper = await mountThread(groupRoom)

    // URL 不误弹
    await typeInTextarea(wrapper, 'https://example.com/path')
    expect(wrapper.find('.im-slash-menu').exists()).toBe(false)

    // 行首 / 弹出完整 5 项
    const ta = await typeInTextarea(wrapper, '/')
    expect(wrapper.find('.im-slash-menu').exists()).toBe(true)
    const items = wrapper.findAll('.im-slash-item')
    expect(items).toHaveLength(5)
    expect(items[0]?.attributes('aria-selected')).toBe('true')

    // ArrowDown 切换到第二项 (/note)，ArrowUp 回到第一项
    await ta.trigger('keydown', { key: 'ArrowDown' })
    await nextTick()
    expect(wrapper.findAll('.im-slash-item')[1]?.attributes('aria-selected')).toBe('true')

    await ta.trigger('keydown', { key: 'ArrowUp' })
    await nextTick()
    expect(wrapper.findAll('.im-slash-item')[0]?.attributes('aria-selected')).toBe('true')

    // Esc 关闭浮层
    await ta.trigger('keydown', { key: 'Escape' })
    await nextTick()
    expect(wrapper.find('.im-slash-menu').exists()).toBe(false)
    expect(sendSpy).not.toHaveBeenCalled()
  })

  it('中文 IME 组合态与 compositionend 短窗保护不误触发命令或发送消息', async () => {
    const wrapper = await mountThread(groupRoom)
    const ta = await typeInTextarea(wrapper, '/')
    expect(wrapper.find('.im-slash-menu').exists()).toBe(true)

    // 组合态中按 ArrowDown 和 Enter 不应切换或执行
    await ta.trigger('compositionstart')
    await ta.trigger('keydown', { key: 'ArrowDown', isComposing: true, keyCode: 229 })
    await ta.trigger('keydown', { key: 'Enter', isComposing: true, keyCode: 229 })
    await nextTick()
    expect(wrapper.find('.im-slash-menu').exists()).toBe(true)
    expect(wrapper.findAll('.im-slash-item')[0]?.attributes('aria-selected')).toBe('true')

    // compositionend 后 100ms 内的 Enter 应被短窗保护拦截
    await ta.trigger('compositionend')
    await ta.trigger('keydown', { key: 'Enter' })
    await nextTick()
    expect(wrapper.find('.im-slash-menu').exists()).toBe(true)
    expect(sendSpy).not.toHaveBeenCalled()
  })

  it('执行 /todo 与 /note（快捷输入框与一键带参直建）真实调用 data store', async () => {
    const wrapper = await mountThread(groupRoom)
    const data = useDataStore()
    const addTaskSpy = vi.spyOn(data, 'addTask').mockResolvedValue({
      task: { id: 't-new-1' } as never,
      persisted: true,
    })
    const addNoteSpy = vi.spyOn(data, 'addNote').mockResolvedValue('n-new-1')

    // 1. 直接 /todo <标题> 回车一键直建
    const ta = await typeInTextarea(wrapper, '/todo 整理发版清单')
    await ta.trigger('keydown', { key: 'Enter' })
    await flushPromises()
    expect(addTaskSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        title: '整理发版清单',
        owner: 'u_me',
        project: '',
        pr: 'P2',
      }),
    )
    expect((ta.element as HTMLTextAreaElement).value).toBe('')
    expect(sendSpy).not.toHaveBeenCalled()

    // 2. 通过面板选择 /note 打开快捷输入框并回车保存
    await typeInTextarea(wrapper, '/no')
    expect(wrapper.find('.im-slash-menu').exists()).toBe(true)
    await ta.trigger('keydown', { key: 'Enter' })
    await nextTick()
    const noteInput = wrapper.find('.im-slash-capture-textarea')
    expect(noteInput.exists()).toBe(true)
    await noteInput.setValue('今天关于斜杠面板的交互复盘')
    await noteInput.trigger('keydown', { key: 'Enter' })
    await flushPromises()
    expect(addNoteSpy).toHaveBeenCalledWith(
      '今天关于斜杠面板的交互复盘',
      '',
      undefined,
      undefined,
      undefined,
      expect.objectContaining({ requirePersisted: true }),
    )
    expect(wrapper.find('.im-slash-menu').exists()).toBe(false)
    expect(sendSpy).not.toHaveBeenCalled()
  })

  it('执行 /code 插入 Markdown 代码块并把光标定位到代码块内部，块内输入 / 不误弹', async () => {
    const wrapper = await mountThread(groupRoom)
    const ta = await typeInTextarea(wrapper, '/co')
    await ta.trigger('keydown', { key: 'Enter' })
    await nextTick()

    const el = ta.element as HTMLTextAreaElement
    expect(el.value).toBe('```\n\n```')
    expect(el.selectionStart).toBe(4)
    expect(el.selectionEnd).toBe(4)
    expect(sendSpy).not.toHaveBeenCalled()

    // 在代码块内部输入 / 绝不误弹
    await typeInTextarea(wrapper, '```\n/\n```', 5)
    expect(wrapper.find('.im-slash-menu').exists()).toBe(false)
  })

  it('执行 /twin：有分身时快捷 @ 召唤，无分身时群聊打开分身配置', async () => {
    // 场景 A：群聊有 1 位可用分身
    groupBotsSpy.mockResolvedValue([
      {
        id: 'bot-1',
        name: '小娃分身',
        botKind: 'orca_twin',
        online: true,
        paused: false,
      } as never,
    ])
    const withTwinWrapper = await mountThread(groupRoom)
    const taWithTwin = await typeInTextarea(withTwinWrapper, '/tw')
    await taWithTwin.trigger('keydown', { key: 'Enter' })
    await nextTick()
    expect((taWithTwin.element as HTMLTextAreaElement).value).toBe('@小娃分身 ')
    expect(sendSpy).not.toHaveBeenCalled()

    // 场景 B：群聊无分身 -> 打开群机器人配置抽屉
    groupBotsSpy.mockResolvedValue([])
    const noTwinWrapper = await mountThread(groupRoom)
    const taNoTwin = await typeInTextarea(noTwinWrapper, '/tw')
    await taNoTwin.trigger('keydown', { key: 'Enter' })
    await nextTick()
    expect((taNoTwin.element as HTMLTextAreaElement).value).toBe('')
    expect(noTwinWrapper.find('.im-drawer').exists()).toBe(true)
    expect(noTwinWrapper.find('.im-drawer').text()).toContain('群机器人')

    // 场景 C：私聊无分身 -> 移除触发词且不报错
    const directWrapper = await mountThread(directRoom)
    const taDirect = await typeInTextarea(directWrapper, '/tw')
    await taDirect.trigger('keydown', { key: 'Enter' })
    await nextTick()
    expect((taDirect.element as HTMLTextAreaElement).value).toBe('')
  })

  it('执行 /clear 清空草稿，并与 @ 提及互斥、与 orderedListContinue 兼容', async () => {
    const wrapper = await mountThread(groupRoom)

    // 1. 与 orderedListContinue 兼容：1. 第一条 + Shift+Enter 续行到 2. 
    const ta = await typeInTextarea(wrapper, '1. 第一条')
    await ta.trigger('keydown', { key: 'Enter', shiftKey: true })
    await nextTick()
    expect((ta.element as HTMLTextAreaElement).value).toBe('1. 第一条\n2. ')

    // 2. 在 2. 后输入 / 触发斜杠面板，与 @ 提及互斥
    await typeInTextarea(wrapper, '1. 第一条\n2. /')
    expect(wrapper.find('.im-slash-menu').exists()).toBe(true)
    expect(wrapper.find('.im-mention-picker').exists()).toBe(false)

    // 切到 @ 提及 -> 斜杠面板自动关闭
    await typeInTextarea(wrapper, '1. 第一条\n2. @')
    expect(wrapper.find('.im-mention-picker').exists()).toBe(true)
    expect(wrapper.find('.im-slash-menu').exists()).toBe(false)

    // 3. 输入 /clear 清空草稿
    await typeInTextarea(wrapper, '1. 第一条\n2. /cl')
    expect(wrapper.find('.im-slash-menu').exists()).toBe(true)
    await ta.trigger('keydown', { key: 'Enter' })
    await nextTick()
    expect((ta.element as HTMLTextAreaElement).value).toBe('')
    expect(wrapper.find('.im-slash-menu').exists()).toBe(false)
    expect(sendSpy).not.toHaveBeenCalled()
  })
})
