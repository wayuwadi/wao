import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import * as imApi from '@/api/conversations'
import { useConversations } from '@/stores/conversations'
import { useSessionStore } from '@/stores/session'
import ChatBranchDrawer from '@/components/chat/ChatBranchDrawer.vue'
import RoomThread from '@/components/chat/RoomThread.vue'
import CommunicationView from '@/views/CommunicationView.vue'

describe('分支回复 @ 真实成员与通知深链直达 + 悬浮条避让分支胶囊', () => {
  let wrapper: VueWrapper | null = null

  beforeEach(() => {
    setActivePinia(createPinia())
    localStorage.clear()
    vi.restoreAllMocks()
    Element.prototype.scrollIntoView = vi.fn()
  })

  afterEach(() => {
    wrapper?.unmount()
    wrapper = null
    document.body.replaceChildren()
  })

  it('ChatBranchDrawer 支持 @ 真实成员与分身补全（上下键/回车）、高亮渲染并优化顶部提示文案', async () => {
    vi.spyOn(imApi, 'threadMessages').mockResolvedValue({
      rootMessage: {
        seq: 10,
        senderId: 'wg',
        author: '娃哥',
        body: '评审分支讨论根消息',
        replySeq: null,
        quote: null,
        fileName: null,
        mediaType: null,
        createdAt: '2026-12-31T10:00:00+08:00',
        revision: 0,
        recalled: false,
      },
      originQuestion: null,
      messages: [
        {
          seq: 11,
          senderId: 'wg',
          author: '娃哥',
          body: '@娃弟 请看下 @娃哥（分身） 的总结',
          replySeq: null,
          quote: null,
          fileName: null,
          mediaType: null,
          createdAt: '2026-12-31T10:01:00+08:00',
          revision: 0,
          recalled: false,
          threadRootSeq: 10,
        },
      ],
      hasMore: false,
      threadSummary: {
        rootSeq: 10,
        replyCount: 1,
        participantNames: ['娃哥'],
        boundTwinBotId: null,
        boundTwinName: null,
        boundAi: false,
        generating: false,
      },
      aiAsks: [],
    })

    wrapper = mount(ChatBranchDrawer, {
      attachTo: document.body,
      props: {
        roomId: 'room-1',
        rootSeq: 10,
        me: 'wd',
        people: [
          { roomId: 'room-1', memberId: 'wg', name: '娃哥', joinedSeq: 0, readSeq: 11 },
          { roomId: 'room-1', memberId: 'wd', name: '娃弟', joinedSeq: 0, readSeq: 11 },
          { roomId: 'room-1', memberId: 'xm', name: '小明', joinedSeq: 0, readSeq: 11 },
        ],
        twins: [
          { id: 'twin-1', name: '娃哥（分身）', online: true, paused: false, ownerName: '娃哥' },
        ],
        focusSeq: 11,
      },
    })
    await flushPromises()

    // 1. 不再显示常驻工程话术横幅或底栏解释语，仅保留简洁输入框 placeholder
    expect(wrapper.text()).not.toContain('手敲 @ 可唤醒分身')
    expect(wrapper.text()).not.toContain('独立分支讨论')
    expect(wrapper.text()).not.toContain('纯净上下文')
    expect(wrapper.get('textarea.im-branch-input').attributes('placeholder')).toContain('@ 提及成员或分身')

    // 2. 消息中 @娃弟（自己）与 @娃哥（分身）均被独立高亮渲染且互不误拆
    const mentions = wrapper.findAll('.im-branch-mention')
    expect(mentions.map((el) => el.text())).toEqual(['@娃弟', '@娃哥（分身）'])
    expect(mentions[0]!.classes()).toContain('is-self')
    expect(mentions[1]!.classes()).toContain('is-twin')

    // 3. focusSeq 命中的消息获得定位高亮态
    expect(wrapper.find('[data-branch-seq="11"]').classes()).toContain('is-located')

    // 4. 在输入框键入 @ 弹出真实成员 + 分身选择浮层，方向键下移 + 回车补全而不直接发送
    const sendSpy = vi.spyOn(imApi, 'send').mockResolvedValue(12)
    const input = wrapper.get('textarea.im-branch-input')
    const el = input.element as HTMLTextAreaElement
    await input.setValue('@')
    el.setSelectionRange(1, 1)
    await input.trigger('input')
    await flushPromises()

    const picker = wrapper.find('[data-testid="branch-mention-picker"]')
    expect(picker.exists()).toBe(true)
    const options = picker.findAll('[role="option"]')
    // 不包含自己(娃弟)，包含 娃哥（分身） + 娃哥 + 小明
    expect(options.map((o) => o.text())).toEqual([
      expect.stringContaining('娃哥（分身）'),
      expect.stringContaining('娃哥'),
      expect.stringContaining('小明'),
    ])

    // ArrowDown 移到真实成员「娃哥」，Enter 补全且不发送
    await input.trigger('keydown', { key: 'ArrowDown' })
    await input.trigger('keydown', { key: 'Enter' })
    await flushPromises()
    expect(sendSpy).not.toHaveBeenCalled()
    expect((input.element as HTMLTextAreaElement).value).toBe('@娃哥 ')
    expect(wrapper.find('[data-testid="branch-mention-picker"]').exists()).toBe(false)
  })

  it('通知深链 /communication?room=...&threadRootSeq=...&messageSeq=... 自动切换会话并展开分支抽屉', async () => {
    const session = useSessionStore()
    session.account = {
      accountId: 'acc-1',
      member: { id: 'wd', name: '娃弟', initial: '弟', color: '#4358d6', role: '' },
      identities: [],
      createdAt: '2026-12-31T00:00:00Z',
    }
    const store = useConversations()
    const roomA: imApi.Room = {
      id: 'room-a',
      direct: false,
      title: '测试群A',
      ownerId: 'wg',
      joinedSeq: 0,
      readSeq: 10,
      lastSeq: 10,
      updatedAt: '2026-12-31T10:00:00+08:00',
      unread: 0,
      muted: false,
      pinned: false,
      preview: '主消息',
    }
    store.state = {
      rooms: [roomA],
      people: [
        { roomId: 'room-a', memberId: 'wg', name: '娃哥', joinedSeq: 0, readSeq: 10 },
        { roomId: 'room-a', memberId: 'wd', name: '娃弟', joinedSeq: 0, readSeq: 10 },
      ],
      calls: [],
    }
    store.ready = true

    const mainPage: imApi.Page = {
      messages: [
        {
          seq: 10,
          senderId: 'wg',
          author: '娃哥',
          body: '主聊根消息',
          replySeq: null,
          quote: null,
          fileName: null,
          mediaType: null,
          createdAt: '2026-12-31T10:00:00+08:00',
          revision: 0,
          recalled: false,
          threadSummary: {
            rootSeq: 10,
            replyCount: 1,
            participantNames: ['娃哥'],
            boundTwinBotId: null,
            boundTwinName: null,
            boundAi: false,
            generating: false,
          },
        },
      ],
      reactions: [],
    }
    vi.spyOn(imApi, 'messages').mockResolvedValue(mainPage)
    vi.spyOn(imApi, 'groupBots').mockResolvedValue([])
    vi.spyOn(imApi, 'groupInfo').mockResolvedValue({ announcement: null, links: [] })
    vi.spyOn(imApi, 'read').mockResolvedValue(undefined)
    vi.spyOn(store, 'recentPage').mockReturnValue({ page: mainPage } as never)
    vi.spyOn(store, 'fetchLatestPage').mockResolvedValue(mainPage)
    vi.spyOn(store, 'warmRoomImages').mockResolvedValue(undefined)
    const threadSpy = vi.spyOn(imApi, 'threadMessages').mockResolvedValue({
      rootMessage: {
        seq: 10,
        senderId: 'wg',
        author: '娃哥',
        body: '主聊根消息',
        replySeq: null,
        quote: null,
        fileName: null,
        mediaType: null,
        createdAt: '2026-12-31T10:00:00+08:00',
        revision: 0,
        recalled: false,
      },
      originQuestion: null,
      messages: [
        {
          seq: 12,
          senderId: 'wg',
          author: '娃哥',
          body: '@娃弟 来分支里确认下',
          replySeq: null,
          quote: null,
          fileName: null,
          mediaType: null,
          createdAt: '2026-12-31T10:02:00+08:00',
          revision: 0,
          recalled: false,
          threadRootSeq: 10,
        },
      ],
      hasMore: false,
      threadSummary: {
        rootSeq: 10,
        replyCount: 1,
        participantNames: ['娃哥'],
        boundTwinBotId: null,
        boundTwinName: null,
        boundAi: false,
        generating: false,
      },
      aiAsks: [],
    })

    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/communication', name: 'communication', component: CommunicationView },
      ],
    })
    await router.push('/communication?room=room-a&message=10&threadRootSeq=10&rootSeq=10&messageSeq=12')
    await router.isReady()

    wrapper = mount(RoomThread, {
      attachTo: document.body,
      props: {
        room: roomA,
        people: store.state.people,
        title: roomA.title,
        contacts: [],
        visible: true,
        focusMessage: 10,
        focusBranchRoot: 10,
        focusBranchMessage: 12,
      },
      global: { plugins: [router] },
    })
    await flushPromises()

    expect(threadSpy).toHaveBeenCalledWith('room-a', 10, undefined, 50)
    const drawer = wrapper.find('[data-testid="chat-branch-drawer"]')
    expect(drawer.exists()).toBe(true)
    expect(drawer.find('[data-branch-seq="12"]').classes()).toContain('is-located')
  })

  it('悬浮操作条与底部分支胶囊留足避让空间且严守 PR #469 性能红线', () => {
    const commCss = readFileSync(resolve(__dirname, '../styles/communication.css'), 'utf8')
    const toolbarSrc = readFileSync(resolve(__dirname, '../components/chat/MessageHoverToolbar.vue'), 'utf8')

    // 含分支胶囊的消息与后续消息（含 continued）必须预留 30px 以上避让间距，高于悬浮条 -22px 探出高度
    expect(commCss).toContain('.im-message:has(.im-branch-pill)')
    expect(commCss).toContain('.im-message:has(.im-branch-pill) + .im-message.continued')
    expect(commCss).toMatch(/\.im-message:has\(\.im-branch-pill\)\s*\+\s*\.im-message[\s\S]*?margin-top:\s*30px/)

    // 悬浮条防脱焦桥接收紧，不向下侵占分支胶囊热区，且保持 0 backdrop-filter
    expect(toolbarSrc).toContain('inset: -4px -8px -8px -8px')
    expect(toolbarSrc).toContain('.im-hover-tools.is-inside-top::before')
    expect(toolbarSrc).not.toMatch(/backdrop-filter/i)
  })
})
