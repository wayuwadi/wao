import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import GroupBots from '@/components/chat/GroupBots.vue'
import OrcaTwinMessageView from '@/components/chat/OrcaTwinMessageView.vue'
import RoomThread from '@/components/chat/RoomThread.vue'
import { useConversations } from '@/stores/conversations'
import { useSessionStore } from '@/stores/session'
import * as imApi from '@/api/conversations'
import * as orcaApi from '@/api/orcaRelay'

let wrapper: VueWrapper

describe('WAO 群聊原生接入 Orca 数字分身 UI', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    const session = useSessionStore()
    session.account = {
      accountId: 'acc-a',
      displayName: '娃哥',
      member: { id: 'a', name: '娃哥', initial: '哥', color: '#4358d6', role: '成员' },
    } as never
  })

  afterEach(() => {
    wrapper?.unmount()
    vi.restoreAllMocks()
  })

  it('GroupBots 支持添加本人 Orca 分身（默认仅自己，全群需显式二次确认）', async () => {
    vi.spyOn(imApi, 'groupBots').mockResolvedValue([])
    vi.spyOn(orcaApi, 'fetchOrcaNodes').mockResolvedValue({
      serverNow: '2026-12-24T08:00:00',
      nodes: [
        {
          deviceId: 'win_home_01',
          deviceLabel: 'Home-Win32G',
          platform: 'windows',
          appVersion: '0.10.0',
          orcaInstalled: true,
          orcaRunning: true,
          onlineState: 'online',
          lastSeenAt: '2026-12-24T08:00:00',
          bots: [
            {
              id: 'bot_wage_01',
              name: '娃哥·分身',
              agent: 'codex',
              paused: false,
              specialty: '科研检索',
              hasHomeChat: true,
            },
          ],
        },
      ],
    })
    const addSpy = vi.spyOn(imApi, 'addGroupBot').mockResolvedValue({
      id: 'gbot_1',
      token: '',
      profile: {
        id: 'gbot_1',
        name: '娃哥·分身',
        description: 'Orca 数字分身 · 群内 @ 召唤',
        avatarColor: '#4358d6',
        avatarVersion: 0,
        botKind: 'orca_twin',
        ownerMemberId: 'a',
        ownerName: '娃哥',
        orcaBotId: 'bot_wage_01',
        invokePolicy: 'all_members',
        paused: false,
        online: true,
        onlineState: 'online',
        canInvoke: true,
      },
    })

    wrapper = mount(GroupBots, {
      props: {
        roomId: 'g1',
        canManage: false,
        people: [
          { roomId: 'g1', memberId: 'a', name: '娃哥', joinedSeq: 0, readSeq: 0 },
          { roomId: 'g1', memberId: 'b', name: '娃弟', joinedSeq: 0, readSeq: 0 },
        ],
      },
      global: { stubs: { Teleport: true } },
    })
    await flushPromises()

    // 非群主也可以看到「添加我的 Orca 数字分身」入口，看不到 Webhook 入口
    expect(wrapper.find('[aria-label="添加机器人"]').exists()).toBe(false)
    await wrapper.get('[aria-label="添加我的 Orca 数字分身"]').trigger('click')
    await flushPromises()

    // 默认选中 owner_only
    const checkedRadio = wrapper.get<HTMLInputElement>('input[type="radio"]:checked')
    expect(checkedRadio.element.value).toBe('owner_only')

    // 切到 all_members 后点击添加进群 → 必须弹出二次确认弹窗，未确认前绝不提交
    await wrapper.get('input[type="radio"][value="all_members"]').setValue(true)
    const submitBtn = wrapper.findAll('button').find((b) => b.text().includes('添加进群'))!
    await submitBtn.trigger('click')
    await flushPromises()
    expect(addSpy).not.toHaveBeenCalled()
    expect(wrapper.text()).toContain('确认对全群开放分身唤醒')

    // 点击确认开放全群 → 提交创建
    const confirmBtn = wrapper.findAll('button').find((b) => b.text().includes('确认开放全群'))!
    await confirmBtn.trigger('click')
    await flushPromises()
    expect(addSpy).toHaveBeenCalledTimes(1)
    expect(addSpy.mock.calls[0]![1].botKind).toBe('orca_twin')
    expect(addSpy.mock.calls[0]![1].invokePolicy).toBe('all_members')
    expect(wrapper.text()).toContain('娃哥·分身')
  })

  it('非分身主人的群主仅可移出该分身，绝无权修改白名单或暂停状态', async () => {
    vi.spyOn(imApi, 'groupBots').mockResolvedValue([
      {
        id: 'gbot_other',
        name: '娃弟·分身',
        description: 'Orca 数字分身',
        avatarColor: '#2c8a5b',
        avatarVersion: 0,
        botKind: 'orca_twin',
        ownerMemberId: 'b',
        ownerName: '娃弟',
        orcaBotId: 'bot_wadi_01',
        invokePolicy: 'owner_only',
        paused: false,
        online: true,
        onlineState: 'online',
        canInvoke: false,
      },
    ])

    wrapper = mount(GroupBots, {
      props: { roomId: 'g1', canManage: true, people: [] },
      global: { stubs: { Teleport: true } },
    })
    await flushPromises()

    await wrapper.get('.im-bot-row').trigger('click')
    await flushPromises()

    expect(wrapper.text()).toContain('仅分身主人本人可修改白名单')
    expect(wrapper.find('input[aria-label="暂停本群响应"]').exists()).toBe(false)
    expect(wrapper.find('input[type="radio"][value="whitelist"]').exists()).toBe(false)
    expect(wrapper.findAll('button').some((b) => b.text().includes('保存授权'))).toBe(false)
    expect(wrapper.findAll('button').some((b) => b.text().includes('从群组中移除'))).toBe(true)
  })

  it('OrcaTwinMessageView 完整覆盖状态气泡取消/重试与 >300 字折叠成果卡展开收起', async () => {
    // 1. 执行中状态气泡（含取消按钮）
    wrapper = mount(OrcaTwinMessageView, {
      props: {
        body: '正在调研整理中…',
        canOperate: true,
        meta: {
          kind: 'orca_twin',
          state: 'running',
          dispatchId: 'disp_01',
          botName: '娃哥·分身',
          cancellable: true,
          retryable: false,
        },
      },
    })
    expect(wrapper.text()).toContain('正在调研整理中…')
    await wrapper.findAll('button').find((b) => b.text() === '取消')!.trigger('click')
    expect(wrapper.emitted('cancel')?.[0]).toEqual(['disp_01'])
    wrapper.unmount()

    // 2. 失败态显示简洁中文原因 + 重试
    wrapper = mount(OrcaTwinMessageView, {
      props: {
        body: '节点超时未响应，本次已自动结束',
        canOperate: true,
        meta: {
          kind: 'orca_twin',
          state: 'timeout',
          dispatchId: 'disp_02',
          botName: '娃哥·分身',
          cancellable: false,
          retryable: true,
        },
      },
    })
    await wrapper.findAll('button').find((b) => b.text().includes('重试'))!.trigger('click')
    expect(wrapper.emitted('retry')?.[0]).toEqual(['disp_02'])
    wrapper.unmount()

    // 3. >300 字结构化折叠成果卡（默认折叠，可原地展开与收起，含复制/转小记/引用追问）
    const longBody =
      '# AI 四巨头核心传记与可读书单对比\n\n' +
      '- **李飞飞《我看见的世界》**：亲笔自传，完整呈现 ImageNet 与空间智能演进。\n' +
      '- **艾萨克森《埃隆·马斯克传》**：贴身跟拍两年，第一性原理与硬核制造决策。\n' +
      '- **山姆·奥特曼《The Optimist》**：WSJ 记者深度传记，串联 YC 到 OpenAI 关键转折。\n' +
      '- **吴恩达**：暂无单行本传记，推荐斯坦福 CS229 公开访谈与《The Batch》专栏。\n\n' +
      '补充建议：'.padEnd(220, '延伸阅读与对比细节整理。')
    wrapper = mount(OrcaTwinMessageView, {
      props: {
        body: longBody,
        canOperate: true,
        meta: {
          kind: 'orca_twin',
          state: 'succeeded',
          dispatchId: 'disp_03',
          botName: '娃哥·分身',
          charCount: 360,
          collapsible: true,
          cardTitle: 'AI 四巨头核心传记与可读书单对比',
          cardSummary: '4 位人物代表传记与周末首选阅读顺序',
        },
      },
    })
    expect(wrapper.find('.im-twin-card').exists()).toBe(true)
    const toggleBtn = wrapper.get('.im-twin-expand-btn')
    expect(toggleBtn.text()).toContain('展开全文（共 360 字）')
    expect(toggleBtn.attributes('aria-expanded')).toBe('false')

    await toggleBtn.trigger('click')
    expect(toggleBtn.text()).toContain('收起全文')
    expect(toggleBtn.attributes('aria-expanded')).toBe('true')

    await wrapper.findAll('button').find((b) => b.text().includes('转小记'))!.trigger('click')
    await wrapper.findAll('button').find((b) => b.text().includes('分支回复'))!.trigger('click')
    expect(wrapper.emitted('saveNote')).toHaveLength(1)
    expect(wrapper.emitted('branch')).toHaveLength(1)
    expect(wrapper.emitted('followup')).toHaveLength(1)
  })

  it('添加分身弹窗采用紧凑双列分身卡，并在内容溢出时展示上下滚动提示', async () => {
    vi.spyOn(imApi, 'groupBots').mockResolvedValue([])
    vi.spyOn(orcaApi, 'fetchOrcaNodes').mockResolvedValue({
      serverNow: '2026-12-24T08:00:00',
      nodes: [
        {
          deviceId: 'win_home_01',
          deviceLabel: 'Home-Win32G',
          platform: 'windows',
          appVersion: '0.10.0',
          orcaInstalled: true,
          orcaRunning: true,
          onlineState: 'online',
          lastSeenAt: '2026-12-24T08:00:00',
          bots: [
            {
              id: 'bot_wage_01',
              name: '娃哥·分身',
              agent: 'codex',
              paused: false,
              specialty: '科研检索',
              hasHomeChat: true,
            },
            {
              id: 'bot_wage_02',
              name: '娃哥·策划助手',
              agent: 'claude',
              paused: false,
              specialty: '产品文档',
              hasHomeChat: true,
            },
          ],
        },
      ],
    })

    wrapper = mount(GroupBots, {
      props: {
        roomId: 'g1',
        canManage: true,
        people: [
          { roomId: 'g1', memberId: 'a', name: '娃哥', joinedSeq: 0, readSeq: 0 },
          { roomId: 'g1', memberId: 'b', name: '娃弟', joinedSeq: 0, readSeq: 0 },
          { roomId: 'g1', memberId: 'c', name: '小王', joinedSeq: 0, readSeq: 0 },
        ],
      },
      global: { stubs: { Teleport: true } },
    })
    await flushPromises()

    await wrapper.get('[aria-label="添加我的 Orca 数字分身"]').trigger('click')
    await flushPromises()

    expect(wrapper.find('.settings-dialog-shell.compact.with-icon').exists()).toBe(true)
    const grid = wrapper.get('.group-twin-bot-grid')
    expect(grid.classes()).not.toContain('is-single')
    expect(grid.findAll('.group-twin-bot-card')).toHaveLength(2)

    await wrapper.get('input[type="radio"][value="whitelist"]').setValue(true)
    await flushPromises()

    const setScrollMetrics = (scrollTop: number) => {
      const el = wrapper.get('.group-twin-scroll').element as HTMLElement
      Object.defineProperty(el, 'scrollHeight', { value: 620, configurable: true })
      Object.defineProperty(el, 'clientHeight', { value: 480, configurable: true })
      Object.defineProperty(el, 'scrollTop', { value: scrollTop, writable: true, configurable: true })
    }

    setScrollMetrics(0)
    await wrapper.get('.group-twin-scroll').trigger('scroll')
    await flushPromises()
    expect(wrapper.get('.group-twin-scroll-wrap').classes()).not.toContain('has-scroll-top')
    expect(wrapper.get('.group-twin-scroll-wrap').classes()).toContain('has-scroll-bottom')

    setScrollMetrics(60)
    await wrapper.get('.group-twin-scroll').trigger('scroll')
    await flushPromises()
    expect(wrapper.get('.group-twin-scroll-wrap').classes()).toContain('has-scroll-top')
    expect(wrapper.get('.group-twin-scroll-wrap').classes()).toContain('has-scroll-bottom')

    setScrollMetrics(140)
    await wrapper.get('.group-twin-scroll').trigger('scroll')
    await flushPromises()
    expect(wrapper.get('.group-twin-scroll-wrap').classes()).toContain('has-scroll-top')
    expect(wrapper.get('.group-twin-scroll-wrap').classes()).not.toContain('has-scroll-bottom')
  })

  it('RoomThread 引用分身成果卡剥离 Markdown，@ 补全统一左缘基准并保持已暂停文案清晰', async () => {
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
    vi.spyOn(imApi, 'groupBots').mockResolvedValue([
      {
        id: 'gbot_1',
        name: '娃哥·分身',
        description: 'Orca 数字分身',
        avatarColor: '#4358d6',
        avatarVersion: 0,
        botKind: 'orca_twin',
        ownerMemberId: 'a',
        ownerName: '娃哥',
        orcaBotId: 'bot_wage_01',
        invokePolicy: 'owner_only',
        paused: false,
        online: true,
        onlineState: 'online',
        canInvoke: true,
      },
      {
        id: 'gbot_2',
        name: '娃弟·分身',
        description: 'Orca 数字分身',
        avatarColor: '#2c8a5b',
        avatarVersion: 0,
        botKind: 'orca_twin',
        ownerMemberId: 'b',
        ownerName: '娃弟',
        orcaBotId: 'bot_wadi_01',
        invokePolicy: 'owner_only',
        paused: true,
        online: false,
        onlineState: 'offline',
        canInvoke: false,
      },
    ])
    const page: Awaited<ReturnType<typeof imApi.messages>> = {
      messages: [
        {
          seq: 10,
          senderId: 'bot:gbot_1',
          author: '娃哥·分身',
          body: '# **AI 四巨头传记对比**\n\n- **李飞飞**：《我看见的世界》\n- **马斯克**：《埃隆·马斯克传》',
          replySeq: null,
          quote: null,
          fileName: null,
          mediaType: null,
          createdAt: '2026-12-24T09:00:00',
          revision: 0,
          recalled: false,
          meta: {
            kind: 'orca_twin',
            state: 'succeeded',
            groupBotId: 'gbot_1',
            botName: '娃哥·分身',
            dispatchId: 'disp_10',
            charCount: 360,
            collapsible: true,
            cardTitle: '# **AI 四巨头传记对比**',
            cardSummary: '- **4 位人物**代表传记与周末首选阅读顺序',
          },
        },
        {
          seq: 11,
          senderId: 'bot:gbot_1',
          author: '娃哥·分身',
          body: '## 结论\n- **先读李飞飞**\n- 再看奥特曼',
          replySeq: 10,
          quote: '# **AI 四巨头传记对比**\n- **李飞飞**：《我看见的世界》',
          quoteAuthor: '娃哥·分身',
          fileName: null,
          mediaType: null,
          createdAt: '2026-12-24T09:05:00',
          revision: 0,
          recalled: false,
          meta: {
            kind: 'orca_twin',
            state: 'succeeded',
            groupBotId: 'gbot_1',
            botName: '娃哥·分身',
            dispatchId: 'disp_11',
            charCount: 40,
            collapsible: false,
          },
        },
      ],
      reactions: [],
      attachments: [],
      conversions: [],
      aiAsks: [],
    }
    vi.spyOn(imApi, 'messages').mockResolvedValue(page)

    const pinia = createPinia()
    setActivePinia(pinia)
    const conversations = useConversations()
    vi.spyOn(conversations, 'recentPage').mockReturnValue({ page } as never)
    vi.spyOn(conversations, 'fetchLatestPage').mockResolvedValue(page)
    vi.spyOn(conversations, 'warmRoomImages').mockResolvedValue(undefined)
    const session = useSessionStore()
    session.account = {
      accountId: 'acc-a',
      displayName: '娃哥',
      member: { id: 'a', name: '娃哥', initial: '哥', color: '#4358d6', role: '成员' },
    } as never
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [{ path: '/communication', name: 'communication', component: { template: '<div />' } }],
    })
    await router.push('/communication')

    const room: imApi.Room = {
      id: 'g1',
      direct: false,
      title: '群聊测试',
      ownerId: 'a',
      joinedSeq: 0,
      lastSeq: 11,
      updatedAt: '2026-12-24T09:05:00',
      readSeq: 11,
      pinned: false,
      muted: false,
      preview: null,
      unread: 0,
    }
    const people: imApi.Participant[] = [
      { roomId: 'g1', memberId: 'a', name: '娃哥', joinedSeq: 0, readSeq: 11 },
      { roomId: 'g1', memberId: 'b', name: '娃弟', joinedSeq: 0, readSeq: 11 },
    ]

    wrapper = mount(RoomThread, {
      props: { room, people, contacts: [], title: '群聊测试', visible: true },
      global: {
        plugins: [pinia, router],
        stubs: {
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
          DirectRhythmBar: true,
          DirectWaterStatus: true,
          DirectReadyStatus: true,
          WaoTimeStatusPill: true,
          MessageReadReceipt: true,
          ChatHistoryPanel: true,
          ChatEmojiPicker: true,
          ChatImageViewer: true,
          ChatShareDialog: true,
          ConfirmActionDialog: true,
          SettingsDialogShell: true,
        },
      },
    })
    const vm = wrapper.vm as unknown as { reload?: () => Promise<void> }
    await vm.reload?.()
    await flushPromises()

    // P1-1a: 点击折叠成果卡悬停「引用回复」→ 优先展示去 Markdown 后的标题与摘要（底栏 CTA 已升级为「分支回复」）
    expect(wrapper.get('[data-seq="10"]').text()).toContain('分支回复')
    await wrapper.get('[data-seq="10"]').trigger('pointerenter')
    await flushPromises()
    const cardQuoteBtn = wrapper.get('[data-seq="10"] button.im-quick-reply')
    await cardQuoteBtn.trigger('click')
    await flushPromises()

    const excerpt1 = wrapper.get('.im-quote-compose .im-quote-excerpt').text()
    expect(excerpt1).toBe('AI 四巨头传记对比 · 4 位人物代表传记与周末首选阅读顺序')
    expect(excerpt1).not.toMatch(/[#*]/)

    // 既有消息气泡里的引用块同样剥离 Markdown 标记
    const sentQuoteExcerpt = wrapper.get('[data-seq="11"] .im-quote-link .im-quote-excerpt').text()
    expect(sentQuoteExcerpt).toBe('AI 四巨头传记对比 李飞飞：《我看见的世界》')
    expect(sentQuoteExcerpt).not.toMatch(/[#*\-]/)

    // P1-1b: 点击无 cardTitle/cardSummary 的短分身回复悬停「引用回复」→ 剥离原始 Markdown
    await wrapper.get('[data-seq="11"]').trigger('pointerenter')
    await flushPromises()
    const shortQuoteBtn = wrapper.get('[data-seq="11"] button.im-quick-reply')
    await shortQuoteBtn.trigger('click')
    await flushPromises()

    const excerpt2 = wrapper.get('.im-quote-compose .im-quote-excerpt').text()
    expect(excerpt2).toBe('结论 先读李飞飞 再看奥特曼')
    expect(excerpt2).not.toMatch(/[#*\-]/)

    // P2-1: 触发 @ 补全浮层，普通成员行具备占位圆点与分身行保持左缘对齐
    const textarea = wrapper.get<HTMLTextAreaElement>('textarea[aria-label="发送消息"]')
    await textarea.setValue('@')
    textarea.element.setSelectionRange(1, 1)
    await textarea.trigger('input')
    await flushPromises()

    const options = wrapper.findAll('.im-mention-option')
    expect(options).toHaveLength(3)
    expect(options[0]!.find('.im-mention-dot.is-online').exists()).toBe(true)
    expect(options[1]!.classes()).toContain('is-paused')
    expect(options[1]!.find('.im-mention-dot.is-paused').exists()).toBe(true)
    expect(options[1]!.find('.im-mention-sub').text()).toContain('已暂停')
    expect(options[2]!.find('.im-mention-dot.is-placeholder').exists()).toBe(true)
  })

  it('communication.css 满足已暂停对比度与窄屏成果卡底栏对齐规则', () => {
    const css = readFileSync(resolve(import.meta.dirname, '../styles/communication.css'), 'utf8')
    expect(css).not.toMatch(/\.im-mention-option\.is-paused\s*\{\s*opacity:/)
    expect(css).toContain('.im .im-mention-picker .im-mention-option.is-paused .im-mention-sub')
    expect(css).toContain('color: var(--wao-text-3);')
    expect(css).toContain('@container message-stream (max-width: 500px)')
    expect(css).toContain('.im-twin-card-foot .im-twin-foot-actions')
    expect(css).toContain('margin-inline-start: 0;')
  })
})
