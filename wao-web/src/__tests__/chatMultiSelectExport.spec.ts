import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import RoomThread from '@/components/chat/RoomThread.vue'
import * as imApi from '@/api/conversations'
import { useConversations } from '@/stores/conversations'
import { useDataStore } from '@/stores/data'
import { useSessionStore } from '@/stores/session'
import { useToastHost } from '@/composables/toast'
import * as clipboardUtil from '@/utils/clipboard'
import {
  formatMinutesTimestamp,
  formatMultiSelectMinutes,
  MAX_SPLIT_TODO_MESSAGES,
  runSplitTodoBatch,
  type MultiSelectExportMessage,
} from '@/utils/chatMultiSelectExport'

function makeMessage(overrides: Partial<MultiSelectExportMessage> & { seq: number }): MultiSelectExportMessage {
  return {
    senderId: 'wg',
    author: '娃哥',
    body: '',
    richBody: null,
    replySeq: null,
    quote: null,
    fileName: null,
    mediaType: null,
    createdAt: '2026-12-31T09:15:00',
    revision: 0,
    recalled: false,
    ...overrides,
  }
}

describe('chatMultiSelectExport 纯逻辑', () => {
  it('按本地时区准确格式化时间，兼容无偏移 LocalDateTime、空格分隔与带时区 ISO，零 UTC/+8h 偏移', () => {
    expect(formatMinutesTimestamp('2026-12-31T09:15:00')).toBe('12-31 09:15')
    expect(formatMinutesTimestamp('2026-12-31 09:15:42')).toBe('12-31 09:15')

    const utcIso = '2026-12-31T01:15:00Z'
    const expectedDate = new Date(Date.parse(utcIso))
    const pad2 = (n: number) => String(n).padStart(2, '0')
    const expectedLocal = `${pad2(expectedDate.getMonth() + 1)}-${pad2(expectedDate.getDate())} ${pad2(expectedDate.getHours())}:${pad2(expectedDate.getMinutes())}`
    expect(formatMinutesTimestamp(utcIso)).toBe(expectedLocal)
    expect(formatMinutesTimestamp('')).toBe('--/-- --:--')
  })

  it('按 seq 升序格式化纯文本纪要、剥离 Markdown 符号、标注图片与文件、跳过撤回与软删', () => {
    const messages: MultiSelectExportMessage[] = [
      makeMessage({
        seq: 30,
        author: '娃弟',
        body: '请查收 **发布清单** 与 [文档链接](https://example.com/spec)',
        fileName: 'release-plan.pdf',
        mediaType: 'application/pdf',
        createdAt: '2026-12-31T10:05:00',
      }),
      makeMessage({
        seq: 10,
        author: '娃哥',
        body: '## 本周重点\n- **完成 Wave 9B**\n- 核对 `ui:check`',
        createdAt: '2026-12-31T09:15:00',
      }),
      makeMessage({
        seq: 15,
        author: '娃弟',
        body: '已撤回消息不应出现',
        recalled: true,
        createdAt: '2026-12-31T09:20:00',
      }),
      makeMessage({
        seq: 16,
        author: '娃哥',
        body: '软删消息不应出现',
        deleted: true,
        createdAt: '2026-12-31T09:22:00',
      }),
      makeMessage({
        seq: 17,
        author: '娃哥',
        body: '带 deletedAt 的软删消息也不应出现',
        deletedAt: '2026-12-31T09:25:00',
        createdAt: '2026-12-31T09:23:00',
      }),
      makeMessage({
        seq: 20,
        author: '娃哥',
        body: '',
        fileName: 'shot-1.png',
        mediaType: 'image/png',
        createdAt: '2026-12-31T09:30:00',
      }),
      makeMessage({
        seq: 10,
        author: '重复条目应去重',
        body: '重复',
        createdAt: '2026-12-31T09:15:00',
      }),
    ]

    const result = formatMultiSelectMinutes(messages)
    expect(result.count).toBe(3)
    expect(result.seqs).toEqual([10, 20, 30])
    expect(result.text).toBe(
      [
        '[12-31 09:15] 娃哥：本周重点\n完成 Wave 9B\n核对 ui:check',
        '[12-31 09:30] 娃哥：[图片]',
        '[12-31 10:05] 娃弟：请查收 发布清单 与 文档链接 [文件: release-plan.pdf]',
      ].join('\n'),
    )
    expect(result.text).not.toContain('**')
    expect(result.text).not.toContain('##')
    expect(result.text).not.toContain('`')
    expect(result.text).not.toContain('已撤回消息')
    expect(result.text).not.toContain('软删消息')
  })

  it('runSplitTodoBatch 强制 <= 10 条上限、并发节流执行并在部分失败时不丢失成功项', async () => {
    const overLimit = Array.from({ length: MAX_SPLIT_TODO_MESSAGES + 1 }, (_, idx) => ({ seq: idx + 1 }))
    const overWorker = vi.fn()
    const overResult = await runSplitTodoBatch(overLimit, overWorker)
    expect(overResult.limitExceeded).toBe(true)
    expect(overWorker).not.toHaveBeenCalled()

    let activeCount = 0
    let peakConcurrency = 0
    const batch = [{ seq: 5 }, { seq: 1 }, { seq: 3 }, { seq: 2 }, { seq: 4 }]
    const res = await runSplitTodoBatch(
      batch,
      async (item) => {
        activeCount += 1
        peakConcurrency = Math.max(peakConcurrency, activeCount)
        await new Promise((resolve) => setTimeout(resolve, 10))
        activeCount -= 1
        if (item.seq === 3) throw new Error('网络抖动')
        return `task-${item.seq}`
      },
      { concurrency: 2 },
    )

    expect(res.limitExceeded).toBe(false)
    expect(peakConcurrency).toBeLessThanOrEqual(2)
    expect(res.succeeded).toEqual([
      { seq: 1, result: 'task-1' },
      { seq: 2, result: 'task-2' },
      { seq: 4, result: 'task-4' },
      { seq: 5, result: 'task-5' },
    ])
    expect(res.failed).toHaveLength(1)
    expect(res.failed[0]!.seq).toBe(3)
  })
})

describe('RoomThread Wave 9B 聊天多选闭环集成', () => {
  let wrapper: VueWrapper | undefined

  function setupRoomEnv(messages: imApi.Message[]) {
    const pinia = createPinia()
    setActivePinia(pinia)
    const session = useSessionStore()
    session.account = {
      id: 'acc-wg',
      accountId: 'acc-wg',
      userId: 'wg',
      displayName: '娃哥',
      member: { id: 'wg', name: '娃哥', initial: '娃', color: '#4358d6', role: '成员' },
    } as never

    const conversations = useConversations()
    const page: imApi.Page = {
      messages,
      reactions: [],
      attachments: [],
      conversions: [],
      aiAsks: [],
    }
    vi.spyOn(conversations, 'recentPage').mockReturnValue({ page } as never)
    vi.spyOn(conversations, 'fetchLatestPage').mockResolvedValue(page)
    vi.spyOn(conversations, 'warmRoomImages').mockResolvedValue(undefined)
    vi.spyOn(conversations, 'syncTodoConversion').mockResolvedValue(true)
    vi.spyOn(imApi, 'messages').mockResolvedValue(page)
    vi.spyOn(imApi, 'groupBots').mockResolvedValue([])
    vi.spyOn(imApi, 'fetchConversions').mockResolvedValue([])
    vi.spyOn(imApi, 'recordConversionsBatch').mockImplementation(async (_room, req) =>
      req.seqs.map((seq) => ({
        id: `srv-${req.kind}-${seq}`,
        seq,
        kind: req.kind,
        status: 'active',
        creatorId: 'wg',
        creatorName: '娃哥',
        mine: true,
        accessible: true,
        targetId: req.targetId,
        targetTitle: '待办',
        targetStatus: '待办',
        targetRoute: `/todo?task=${req.targetId}`,
      })),
    )

    const data = useDataStore()
    const room: imApi.Room = {
      id: 'dm_wave9b',
      direct: true,
      isSelfChat: false,
      title: '',
      ownerId: 'wg',
      joinedSeq: 0,
      lastSeq: messages[messages.length - 1]?.seq ?? 0,
      updatedAt: '2026-12-31T10:00:00',
      readSeq: messages[messages.length - 1]?.seq ?? 0,
      pinned: false,
      muted: false,
      preview: null,
      unread: 0,
    }
    const people: imApi.Participant[] = [
      { roomId: 'dm_wave9b', memberId: 'wg', name: '娃哥', joinedSeq: 0, readSeq: 12 },
      { roomId: 'dm_wave9b', memberId: 'wd', name: '娃弟', joinedSeq: 0, readSeq: 12 },
    ]
    return { pinia, data, room, people }
  }

  async function mountThread(messages: imApi.Message[]) {
    const env = setupRoomEnv(messages)
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [{ path: '/communication', name: 'communication', component: { template: '<div />' } }],
    })
    await router.push('/communication')

    wrapper = mount(RoomThread, {
      props: {
        room: env.room,
        people: env.people,
        contacts: [],
        title: '娃弟',
        visible: true,
      },
      global: {
        plugins: [env.pinia, router],
        stubs: {
          Teleport: true,
          ContextActionMenu: { template: '<div />', methods: { close() {}, openAt() {} } },
          ChatAvatarImage: true,
          ChatRichEditor: true,
          GroupConversationTabs: true,
          GroupMembers: true,
          GroupProfile: true,
          GroupAvatar: true,
          GroupBots: true,
          ConversationDailyArchiveSettings: true,
          WaterMessageEffect: true,
          DirectPresencePill: true,
          DirectRhythmBar: true,
          WaoTimeStatusPill: true,
          MessageReadReceipt: true,
          ChatHistoryPanel: true,
          ChatEmojiPicker: true,
          ChatImageViewer: true,
          ChatShareDialog: true,
        },
      },
    })
    const vm = wrapper.vm as unknown as { reload?: () => Promise<void>; choosing: boolean; selected: number[] }
    await vm.reload?.()
    await flushPromises()
    return { ...env, vm }
  }

  beforeEach(() => {
    HTMLElement.prototype.scrollIntoView = vi.fn()
    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      configurable: true,
      value: vi.fn().mockReturnValue({
        matches: false,
        media: '',
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      }),
    })
    useToastHost().items.splice(0)
  })

  afterEach(() => {
    wrapper?.unmount()
    wrapper = undefined
    vi.restoreAllMocks()
  })

  it('一键复制纪要写入剪贴板并 Toast、支持逐条拆转待办（含部分失败汇总与超 10 条禁用）与 Esc IME 安全退出', async () => {
    const msgs: imApi.Message[] = Array.from({ length: 11 }, (_, idx) =>
      makeMessage({
        seq: idx + 1,
        author: idx % 2 === 0 ? '娃哥' : '娃弟',
        body: idx === 0 ? '**第一项** 整理上线清单' : `第 ${idx + 1} 条待办事项`,
        createdAt: `2026-12-31T10:${String(idx).padStart(2, '0')}:00`,
      }),
    )
    const { data, vm } = await mountThread(msgs)
    const copySpy = vi.spyOn(clipboardUtil, 'copyToClipboard').mockResolvedValue(true)

    vm.choosing = true
    vm.selected = [3, 1, 2]
    await flushPromises()

    // 1. 一键复制纪要
    const copyBtn = wrapper!.findAll('footer.im-choose-bar button').find((b) => b.text().trim() === '复制纪要')!
    expect(copyBtn).toBeTruthy()
    await copyBtn.trigger('click')
    await flushPromises()
    expect(copySpy).toHaveBeenCalledTimes(1)
    expect(copySpy.mock.calls[0]![0]).toContain('[12-31 10:00] 娃哥：第一项 整理上线清单')
    expect(copySpy.mock.calls[0]![0]).toContain('[12-31 10:01] 娃弟：第 2 条待办事项')
    expect(copySpy.mock.calls[0]![0]).toContain('[12-31 10:02] 娃哥：第 3 条待办事项')
    expect(useToastHost().items.some((item) => item.text === '已复制 3 条纯文本纪要')).toBe(true)

    // 2. 超过 10 条时，转待办下拉中「逐条拆转待办」明确禁用并显示上限提示
    vm.selected = msgs.map((m) => m.seq)
    await flushPromises()
    await wrapper!.get('button[aria-label="更多转待办方式"]').trigger('click')
    await flushPromises()
    const splitMenuItemOver = wrapper!
      .findAll('.im-choose-menu button[role="menuitem"]')
      .find((b) => b.text().includes('逐条拆转待办（11 条）'))!
    expect(splitMenuItemOver.attributes('disabled')).toBeDefined()
    expect(splitMenuItemOver.text()).toContain('限 10 条')

    // Esc 优先关闭嵌套下拉弹窗，不误退出多选态
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await flushPromises()
    expect(wrapper!.find('.im-choose-menu').exists()).toBe(false)
    expect(wrapper!.find('footer.im-choose-bar').exists()).toBe(true)

    // 3. IME 组合态按 Esc 不误退多选
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', isComposing: true, bubbles: true }))
    await flushPromises()
    expect(wrapper!.find('footer.im-choose-bar').exists()).toBe(true)

    // 4. 选中 3 条逐条拆转待办：第 2 条失败时，保留已成功的 2 条并 Toast 汇总，仅保留失败项继续选中
    vm.selected = [1, 2, 3]
    await flushPromises()
    const addTaskSpy = vi.spyOn(data, 'addTask').mockImplementation(async (input) => {
      const seq = input.sourceConversation?.seqs?.[0] ?? 0
      if (seq === 2) throw new Error('单条保存失败')
      return {
        task: { id: `split-task-${seq}`, title: input.title } as never,
        persisted: true,
      }
    })

    await wrapper!.get('button[aria-label="更多转待办方式"]').trigger('click')
    await flushPromises()
    const splitMenuItem = wrapper!
      .findAll('.im-choose-menu button[role="menuitem"]')
      .find((b) => b.text().includes('逐条拆转待办（3 条）'))!
    expect(splitMenuItem.attributes('disabled')).toBeUndefined()
    await splitMenuItem.trigger('click')
    await flushPromises()

    expect(addTaskSpy).toHaveBeenCalledTimes(3)
    expect(addTaskSpy.mock.calls.map((c) => c[0].sourceConversation)).toEqual([
      { roomId: 'dm_wave9b', seqs: [1] },
      { roomId: 'dm_wave9b', seqs: [2] },
      { roomId: 'dm_wave9b', seqs: [3] },
    ])
    expect(useToastHost().items.some((item) => item.text === '已拆分为 2 条待办，1 条失败')).toBe(true)
    expect(vm.choosing).toBe(true)
    expect(vm.selected).toEqual([2])
    expect(wrapper!.find('[data-seq="1"] .im-conv-chip.is-todo').exists()).toBe(true)
    expect(wrapper!.find('[data-seq="3"] .im-conv-chip.is-todo').exists()).toBe(true)

    // 5. 普通 Esc 一键退出多选
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await flushPromises()
    expect(wrapper!.find('footer.im-choose-bar').exists()).toBe(false)
  })

  it('多选态卸载组件时自动清理 window 与 document 的 Esc 键盘监听，无泄漏', async () => {
    const msgs: imApi.Message[] = [
      makeMessage({ seq: 1, author: '娃哥', body: '待办 A', createdAt: '2026-12-31T10:00:00' }),
    ]
    const winRemoveSpy = vi.spyOn(window, 'removeEventListener')
    const docRemoveSpy = vi.spyOn(document, 'removeEventListener')
    const { vm } = await mountThread(msgs)

    vm.choosing = true
    vm.selected = [1]
    await flushPromises()
    expect(wrapper!.find('footer.im-choose-bar').exists()).toBe(true)

    wrapper!.unmount()
    wrapper = undefined

    expect(winRemoveSpy.mock.calls.some(([type]) => type === 'keydown')).toBe(true)
    expect(docRemoveSpy.mock.calls.some(([type]) => type === 'keydown')).toBe(true)
  })
})
