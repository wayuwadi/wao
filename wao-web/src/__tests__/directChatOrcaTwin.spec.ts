import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import GroupBots from '@/components/chat/GroupBots.vue'
import RoomThread from '@/components/chat/RoomThread.vue'
import { useConversations } from '@/stores/conversations'
import { useSessionStore } from '@/stores/session'
import * as imApi from '@/api/conversations'
import * as orcaApi from '@/api/orcaRelay'

let wrapper: VueWrapper | undefined

function setupSession(memberId = 'lin', memberName = '林晨') {
  const pinia = createPinia()
  setActivePinia(pinia)
  const session = useSessionStore()
  session.account = {
    accountId: 'acc-' + memberId,
    displayName: memberName,
    member: { id: memberId, name: memberName, initial: memberName.slice(0, 1), color: '#4358d6', role: '成员' },
  } as never
  return pinia
}

function makeDirectRoom(): imApi.Room {
  return {
    id: 'dm_lin_chen',
    direct: true,
    isSelfChat: false,
    title: '',
    ownerId: 'chen',
    joinedSeq: 0,
    lastSeq: 12,
    updatedAt: '2026-12-27T14:40:00',
    readSeq: 12,
    pinned: false,
    muted: false,
    preview: null,
    unread: 0,
  }
}

const directPeople: imApi.Participant[] = [
  { roomId: 'dm_lin_chen', memberId: 'lin', name: '林晨', joinedSeq: 0, readSeq: 12 },
  { roomId: 'dm_lin_chen', memberId: 'chen', name: '陈远', joinedSeq: 0, readSeq: 12 },
]

describe('WAO 双人私聊原生支持 @数字分身', () => {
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
  })

  afterEach(() => {
    wrapper?.unmount()
    wrapper = undefined
    vi.restoreAllMocks()
  })

  it('GroupBots 双人私聊彻底隐藏 Webhook、极简两档直选且对方分身纯只读', async () => {
    setupSession('lin', '林晨')
    vi.spyOn(imApi, 'groupBots').mockResolvedValue([
      {
        id: 'legacy_hook',
        name: '不应露出的通知',
        description: 'Webhook',
        avatarColor: '#7957ed',
        avatarVersion: 0,
        botKind: 'webhook',
      },
      {
        id: 'twin_chen',
        name: '陈远·分身',
        description: 'Orca 数字分身 · 当前会话 @ 召唤',
        avatarColor: '#2c8a5b',
        avatarVersion: 0,
        botKind: 'orca_twin',
        ownerMemberId: 'chen',
        ownerName: '陈远',
        orcaBotId: 'bot_chen_01',
        invokePolicy: 'owner_only',
        paused: false,
        online: true,
        onlineState: 'online',
        canInvoke: false,
      },
    ])
    vi.spyOn(orcaApi, 'fetchOrcaNodes').mockResolvedValue({
      serverNow: '2026-12-27T14:40:00',
      nodes: [
        {
          deviceId: 'win_lin_01',
          deviceLabel: 'Office-Win',
          platform: 'windows',
          appVersion: '0.10.0',
          orcaInstalled: true,
          orcaRunning: true,
          onlineState: 'online',
          lastSeenAt: '2026-12-27T14:40:00',
          bots: [
            {
              id: 'bot_lin_01',
              name: '林晨·分身',
              agent: 'codex',
              paused: false,
              specialty: '研发整理',
              hasHomeChat: true,
            },
          ],
        },
      ],
    })
    const addSpy = vi.spyOn(imApi, 'addGroupBot').mockResolvedValue({
      id: 'twin_lin',
      token: '',
      profile: {
        id: 'twin_lin',
        name: '林晨·分身',
        description: 'Orca 数字分身 · 当前会话 @ 召唤',
        avatarColor: '#4358d6',
        avatarVersion: 0,
        botKind: 'orca_twin',
        ownerMemberId: 'lin',
        ownerName: '林晨',
        orcaBotId: 'bot_lin_01',
        invokePolicy: 'all_members',
        paused: false,
        online: true,
        onlineState: 'online',
        canInvoke: true,
      },
    })

    wrapper = mount(GroupBots, {
      props: {
        roomId: 'dm_lin_chen',
        canManage: true,
        directPair: true,
        peerName: '陈远',
        people: directPeople,
      },
      global: { stubs: { Teleport: true } },
    })
    await flushPromises()

    // 彻底隐藏 Webhook 入口与遗留 webhook 行
    expect(wrapper.find('[aria-label="添加机器人"]').exists()).toBe(false)
    expect(wrapper.text()).not.toContain('添加通知 Webhook')
    expect(wrapper.text()).not.toContain('不应露出的通知')
    expect(wrapper.text()).toContain('已接入 1 个数字分身')

    // 点击对方分身：纯只读，无修改/暂停/移出按钮，且文案为「当前会话」
    await wrapper.get('.im-bot-row').trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('仅分身主人本人可修改唤醒权限')
    expect(wrapper.text()).toContain('当前会话')
    expect(wrapper.text()).not.toContain('本群')
    expect(wrapper.findAll('button').some((b) => b.text().includes('移除'))).toBe(false)
    expect(wrapper.findAll('button').some((b) => b.text().includes('保存'))).toBe(false)
    await wrapper.findAll('button').find((b) => b.text() === '关闭')!.trigger('click')
    await flushPromises()

    // 打开添加本人数字分身弹窗：仅两档权限（owner_only 默认 vs 允许 陈远 一起唤醒），无 whitelist、无全群弹窗
    await wrapper.get('[aria-label="添加我的 Orca 数字分身"]').trigger('click')
    await flushPromises()

    const radios = wrapper.findAll<HTMLInputElement>('input[type="radio"]')
    expect(radios.map((r) => r.element.value)).toEqual(['owner_only', 'all_members'])
    expect(wrapper.get<HTMLInputElement>('input[type="radio"]:checked').element.value).toBe('owner_only')
    expect(wrapper.text()).toContain('仅我可唤醒')
    expect(wrapper.text()).toContain('允许 陈远 一起唤醒')
    expect(wrapper.text()).toContain('当前会话')
    expect(wrapper.text()).not.toContain('指定群友白名单')
    expect(wrapper.text()).not.toContain('本群')

    // 切换为「允许 陈远 一起唤醒」直接提交，无需「全群开放」二次确认
    await wrapper.get('input[type="radio"][value="all_members"]').setValue(true)
    await wrapper.findAll('button').find((b) => b.text().includes('接入当前会话'))!.trigger('click')
    await flushPromises()
    expect(addSpy).toHaveBeenCalledTimes(1)
    expect(addSpy.mock.calls[0]![1].botKind).toBe('orca_twin')
    expect(addSpy.mock.calls[0]![1].invokePolicy).toBe('all_members')
    expect(wrapper.text()).toContain('林晨·分身')
  })

  it('RoomThread 双人私聊支持首次 @ 快捷引导直达弹窗、顶栏保真与有分身补全/引用续聊权限区分', async () => {
    const pinia = setupSession('lin', '林晨')
    const conversations = useConversations()
    const emptyPage: imApi.Page = { messages: [], reactions: [], attachments: [], conversions: [], aiAsks: [] }
    vi.spyOn(conversations, 'recentPage').mockReturnValue({ page: emptyPage } as never)
    vi.spyOn(conversations, 'fetchLatestPage').mockResolvedValue(emptyPage)
    vi.spyOn(conversations, 'warmRoomImages').mockResolvedValue(undefined)
    vi.spyOn(imApi, 'messages').mockResolvedValue(emptyPage)
    vi.spyOn(imApi, 'groupBots').mockResolvedValue([])
    vi.spyOn(orcaApi, 'fetchOrcaNodes').mockResolvedValue({ serverNow: '2026-12-27T14:40:00', nodes: [] })

    const router = createRouter({
      history: createMemoryHistory(),
      routes: [{ path: '/communication', name: 'communication', component: { template: '<div />' } }],
    })
    await router.push('/communication')

    wrapper = mount(RoomThread, {
      props: {
        room: makeDirectRoom(),
        people: directPeople,
        contacts: [],
        title: '陈远',
        visible: true,
      },
      global: {
        plugins: [pinia, router],
        stubs: {
          Teleport: true,
          ContextActionMenu: { template: '<div />', methods: { close() {}, openAt() {} } },
          ChatAvatarImage: true,
          ChatRichEditor: true,
          GroupConversationTabs: true,
          GroupMembers: true,
          GroupProfile: true,
          GroupAvatar: true,
          ConversationDailyArchiveSettings: true,
          WaterMessageEffect: true,
          DirectPresencePill: { template: '<div data-testid="direct-presence-pill" />' },
          DirectRhythmBar: { template: '<div data-testid="direct-rhythm-bar" />' },
          WaoTimeStatusPill: { template: '<div data-testid="wao-time-pill" />' },
          MessageReadReceipt: true,
          ChatHistoryPanel: true,
          ChatEmojiPicker: true,
          ChatImageViewer: true,
          ChatShareDialog: true,
        },
      },
    })
    await flushPromises()

    // 1. 顶栏原有 DirectPresencePill 与 DirectRhythmBar 完整保留
    expect(wrapper.find('[data-testid="direct-presence-pill"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="direct-rhythm-bar"]').exists()).toBe(true)

    // 2. 顶栏更多（...）抽屉包含「数字分身」入口
    await wrapper.get('button[aria-label="会话设置"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('button[aria-label="数字分身"]').exists()).toBe(true)
    await wrapper.get('button[aria-label="收起"]').trigger('click')
    await flushPromises()

    // 3. 无分身时输入 @ -> 底栏附带「+ 接入我的 Orca 数字分身」快捷入口，点击直达接入弹窗
    const textarea = wrapper.get<HTMLTextAreaElement>('textarea[aria-label="发送消息"]')
    await textarea.setValue('@')
    textarea.element.setSelectionRange(1, 1)
    await textarea.trigger('input')
    await flushPromises()

    const guideBtn = wrapper.find('.im-mention-guide-btn')
    expect(guideBtn.exists()).toBe(true)
    expect(guideBtn.text()).toContain('+ 接入我的 Orca 数字分身')
    await guideBtn.trigger('click')
    await flushPromises()

    expect(wrapper.find('.im-drawer').exists()).toBe(true)
    expect(wrapper.find('[role="dialog"]').exists()).toBe(true)
    expect(wrapper.get('[role="dialog"]').text()).toContain('接入我的 Orca 数字分身')
    wrapper.unmount()

    // 4. 接入分身后：@ 补全展示当前会话分身且隐藏快捷引导；授权分身引用展示免 @ 续聊提示，未授权分身引用静默不提示
    const pinia2 = setupSession('lin', '林晨')
    const conv2 = useConversations()
    const twinPage: imApi.Page = {
      messages: [
        {
          seq: 11,
          senderId: 'bot:twin_lin',
          author: '林晨·分身',
          body: '本周计划 3 条要点已整理完毕。',
          replySeq: null,
          quote: null,
          fileName: null,
          mediaType: null,
          createdAt: '2026-12-27T14:43:00',
          revision: 0,
          recalled: false,
          meta: {
            kind: 'orca_twin',
            state: 'succeeded',
            groupBotId: 'twin_lin',
            botName: '林晨·分身',
            dispatchId: 'disp_lin_1',
            ownerMemberId: 'lin',
            requesterId: 'lin',
            charCount: 40,
            collapsible: false,
          },
        },
        {
          seq: 12,
          senderId: 'bot:twin_chen',
          author: '陈远·分身',
          body: '陈远分身整理了设计走查清单。',
          replySeq: null,
          quote: null,
          fileName: null,
          mediaType: null,
          createdAt: '2026-12-27T14:44:00',
          revision: 0,
          recalled: false,
          meta: {
            kind: 'orca_twin',
            state: 'succeeded',
            groupBotId: 'twin_chen',
            botName: '陈远·分身',
            dispatchId: 'disp_chen_1',
            ownerMemberId: 'chen',
            requesterId: 'chen',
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
    vi.spyOn(conv2, 'recentPage').mockReturnValue({ page: twinPage } as never)
    vi.spyOn(conv2, 'fetchLatestPage').mockResolvedValue(twinPage)
    vi.spyOn(conv2, 'warmRoomImages').mockResolvedValue(undefined)
    vi.spyOn(imApi, 'messages').mockResolvedValue(twinPage)
    vi.spyOn(imApi, 'groupBots').mockResolvedValue([
      {
        id: 'twin_lin',
        name: '林晨·分身',
        description: 'Orca 数字分身',
        avatarColor: '#4358d6',
        avatarVersion: 0,
        botKind: 'orca_twin',
        ownerMemberId: 'lin',
        ownerName: '林晨',
        orcaBotId: 'bot_lin_01',
        invokePolicy: 'owner_only',
        paused: false,
        online: true,
        onlineState: 'online',
        canInvoke: true,
      },
      {
        id: 'twin_chen',
        name: '陈远·分身',
        description: 'Orca 数字分身',
        avatarColor: '#2c8a5b',
        avatarVersion: 0,
        botKind: 'orca_twin',
        ownerMemberId: 'chen',
        ownerName: '陈远',
        orcaBotId: 'bot_chen_01',
        invokePolicy: 'owner_only',
        paused: false,
        online: true,
        onlineState: 'online',
        canInvoke: false,
      },
    ])

    wrapper = mount(RoomThread, {
      props: {
        room: makeDirectRoom(),
        people: directPeople,
        contacts: [],
        title: '陈远',
        visible: true,
      },
      global: {
        plugins: [pinia2, router],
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
    const vm = wrapper.vm as unknown as { reload?: () => Promise<void> }
    await vm.reload?.()
    await flushPromises()

    const ta2 = wrapper.get<HTMLTextAreaElement>('textarea[aria-label="发送消息"]')
    await ta2.setValue('@')
    ta2.element.setSelectionRange(1, 1)
    await ta2.trigger('input')
    await flushPromises()

    expect(wrapper.find('.im-mention-guide-btn').exists()).toBe(false)
    const opts = wrapper.findAll('.im-mention-option')
    expect(opts.map((o) => o.text())).toEqual(
      expect.arrayContaining([
        expect.stringContaining('林晨·分身'),
        expect.stringContaining('陈远·分身'),
        expect.stringContaining('陈远'),
      ]),
    )

    // 引用自己的分身（canInvoke: true）-> 显示自动免 @ 续聊提示
    const ownFollowupBtn = wrapper
      .get('[data-seq="11"]')
      .findAll('button')
      .find((b) => b.text().includes('引用追问'))!
    await ownFollowupBtn.trigger('click')
    await flushPromises()
    expect(wrapper.find('.im-quote-twin-hint').exists()).toBe(true)
    expect(wrapper.get('.im-quote-twin-hint').text()).toContain('发送即自动免 @ 续聊「林晨·分身」')

    // 引用未授权的对方分身（canInvoke: false）-> 仅普通引用讨论，不误提示免 @ 续聊
    const peerFollowupBtn = wrapper
      .get('[data-seq="12"]')
      .findAll('button')
      .find((b) => b.text().includes('引用追问'))!
    await peerFollowupBtn.trigger('click')
    await flushPromises()
    expect(wrapper.find('.im-quote-twin-hint').exists()).toBe(false)
  })
})
