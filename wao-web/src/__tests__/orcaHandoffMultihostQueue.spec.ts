import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import type { Message } from '@/api/conversations'
import OrcaHandoffDialog from '@/components/chat/OrcaHandoffDialog.vue'
import orcaHandoffDialogSource from '@/components/chat/OrcaHandoffDialog.vue?raw'
import { clearToasts, useToastHost } from '@/composables/toast'
import { extractChatOrcaPayload } from '@/utils/chatOrcaHandoff'
import type { OrcaStatusAndBots, QueuedHandoff, WaoOrcaBridge } from '@/utils/desktopHost'
import {
  clearCachedOrcaBots,
  filterOrcaBotGroups,
  formatOrcaGroupHint,
  formatOrcaGroupLabel,
  groupOrcaBots,
  loadCachedOrcaBots,
  refreshOrcaBotsSingleFlight,
  resetOrcaBotsSingleFlightForTest,
  saveCachedOrcaBots,
  shouldShowOrcaGroupHeaders,
} from '@/utils/orcaHandoffGroups'

function msg(overrides: Partial<Message>): Message {
  return {
    seq: 1,
    senderId: 'alice',
    author: 'Alice',
    body: '请帮我核对这条发布记录',
    richBody: null,
    replySeq: null,
    quote: null,
    fileName: null,
    mediaType: null,
    createdAt: '2026-12-31T16:30:00',
    revision: 0,
    recalled: false,
    ...overrides,
  }
}

describe('orcaHandoffGroups 分组、搜索与缓存工具', () => {
  beforeEach(() => {
    localStorage.clear()
    clearCachedOrcaBots()
    resetOrcaBotsSingleFlightForTest()
  })

  it('优先使用桌面端 groups 并按本机优先 + 可达优先排序', () => {
    const groups = groupOrcaBots({
      bots: [],
      groups: [
        {
          environment: 'mac-office',
          hostName: 'MacBook Pro',
          isLocal: false,
          serverId: 'srv-mac',
          reachable: false,
          stale: true,
          cachedAt: '2026-12-31T16:00:00Z',
          bots: [{ id: 'bot-mac', name: 'WAO 负责人-Mac', agent: 'codex', paused: false, specialty: 'Mac 开发', hasHomeChat: true, chatCount: 1 }],
        },
        {
          environment: 'linux-ci',
          hostName: 'Build-Linux',
          isLocal: false,
          serverId: 'srv-linux',
          reachable: true,
          bots: [{ id: 'bot-linux', name: '运维值守', agent: 'codex', paused: false, specialty: 'CI 巡检', hasHomeChat: true, chatCount: 1 }],
        },
        {
          environment: 'local',
          hostName: 'Home-Win32G',
          isLocal: true,
          reachable: true,
          bots: [{ id: 'bot-win', name: '娃弟', agent: 'antigravity', paused: false, specialty: '本机主力', hasHomeChat: true, chatCount: 2 }],
        },
      ],
    })

    expect(groups.map((g) => g.hostName)).toEqual(['Home-Win32G', 'Build-Linux', 'MacBook Pro'])
    expect(formatOrcaGroupLabel(groups[0]!)).toBe('本机 · Home-Win32G')
    expect(formatOrcaGroupLabel(groups[2]!)).toBe('远程 · MacBook Pro')
    expect(formatOrcaGroupHint(groups[0]!)).toBe('')
    expect(formatOrcaGroupHint(groups[2]!)).toBe('离线 · 缓存')
    expect(shouldShowOrcaGroupHeaders(groups)).toBe(true)
  })

  it('旧版桌面端未返回 groups 时回退按 isLocal/environment/hostName 聚合，纯单机无头标噪音', () => {
    const legacySingle = groupOrcaBots({
      bots: [
        { id: 'b1', name: 'Bot 1', agent: 'codex', paused: false, specialty: '', hasHomeChat: true, chatCount: 1 },
      ],
    })
    expect(legacySingle).toHaveLength(1)
    expect(legacySingle[0]!.isLocal).toBe(true)
    expect(shouldShowOrcaGroupHeaders(legacySingle)).toBe(false)

    const flatMulti = groupOrcaBots({
      bots: [
        {
          id: 'b-remote',
          name: 'Mac 助手',
          agent: 'codex',
          paused: false,
          specialty: '负责 iOS',
          hasHomeChat: true,
          chatCount: 1,
          isLocal: false,
          environment: 'macbook-pro',
          hostName: 'MacBook Pro',
          reachable: false,
          stale: true,
        },
        {
          id: 'b-local',
          name: '本机助手',
          agent: 'antigravity',
          paused: false,
          specialty: '负责 Web',
          hasHomeChat: true,
          chatCount: 1,
          isLocal: true,
          environment: 'local',
          hostName: 'Home-Win32G',
          reachable: true,
        },
      ],
    })
    expect(flatMulti).toHaveLength(2)
    expect(flatMulti[0]!.isLocal).toBe(true)
    expect(flatMulti[0]!.bots[0]!.id).toBe('b-local')
    expect(flatMulti[1]!.isLocal).toBe(false)
    expect(flatMulti[1]!.reachable).toBe(false)
    expect(flatMulti[1]!.stale).toBe(true)
  })

  it('支持按 Bot 名称、专长、主机名与本机/远程关键词过滤', () => {
    const groups = groupOrcaBots({
      bots: [],
      groups: [
        {
          environment: 'local',
          hostName: 'Home-Win32G',
          isLocal: true,
          reachable: true,
          bots: [
            { id: 'bot-win', name: '娃弟', agent: 'antigravity', paused: false, specialty: '主力开发', hasHomeChat: true, chatCount: 1 },
          ],
        },
        {
          environment: 'mac',
          hostName: 'MacBook Pro',
          isLocal: false,
          reachable: true,
          bots: [
            { id: 'bot-mac', name: 'iOS 负责人', agent: 'codex', paused: false, specialty: 'SwiftUI 编译', hasHomeChat: true, chatCount: 1 },
          ],
        },
      ],
    })

    expect(filterOrcaBotGroups(groups, 'swiftui')).toHaveLength(1)
    expect(filterOrcaBotGroups(groups, 'swiftui')[0]!.bots[0]!.id).toBe('bot-mac')
    expect(filterOrcaBotGroups(groups, 'win32g')).toHaveLength(1)
    expect(filterOrcaBotGroups(groups, 'win32g')[0]!.bots[0]!.id).toBe('bot-win')
    expect(filterOrcaBotGroups(groups, '远程')[0]!.hostName).toBe('MacBook Pro')
    expect(filterOrcaBotGroups(groups, '不存在的关键词')).toEqual([])
  })

  it('单飞静默刷新合并并发 listBots 调用，且缓存读写正确隔离', async () => {
    let resolveList!: (value: OrcaStatusAndBots) => void
    const listBots = vi.fn(
      () =>
        new Promise<OrcaStatusAndBots>((resolve) => {
          resolveList = resolve
        }),
    )
    const p1 = refreshOrcaBotsSingleFlight({ listBots })
    const p2 = refreshOrcaBotsSingleFlight({ listBots })
    expect(listBots).toHaveBeenCalledTimes(1)

    const snapshot: OrcaStatusAndBots = {
      installed: true,
      running: true,
      bots: [{ id: 'b1', name: 'Bot 1', agent: 'codex', paused: false, specialty: '', hasHomeChat: true, chatCount: 1 }],
    }
    resolveList(snapshot)
    expect(await Promise.all([p1, p2])).toEqual([snapshot, snapshot])

    saveCachedOrcaBots('member-a', snapshot)
    expect(loadCachedOrcaBots('member-a')?.bots[0]?.id).toBe('b1')
    expect(loadCachedOrcaBots('member-b')).toBeNull()
  })
})

describe('OrcaHandoffDialog 多机分组、本地优先缓存与离线排队', () => {
  let wrapper: VueWrapper | undefined
  const basePayload = extractChatOrcaPayload({
    room: { id: '0123456789abcdef0123456789abcdef', direct: false },
    roomTitle: 'WAO 研发群',
    messages: [msg({ seq: 42, body: '请验收跨机分组与离线排队', fileName: 'ui.png', mediaType: 'image/png' })],
    pageAttachments: [],
    allRows: [],
  })

  beforeEach(() => {
    localStorage.clear()
    clearCachedOrcaBots()
    resetOrcaBotsSingleFlightForTest()
    clearToasts()
    vi.stubGlobal(
      'matchMedia',
      vi.fn().mockReturnValue({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }),
    )
  })

  afterEach(() => {
    wrapper?.unmount()
    wrapper = undefined
    document.body.replaceChildren()
    clearToasts()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('按本机优先 + 远程配对分组渲染、展示温和离线缓存微标、支持搜索与键盘回车切换', async () => {
    const send = vi.fn().mockResolvedValue({
      ok: true,
      status: 'sent',
      botId: 'bot-mac',
      botName: 'WAO 负责人-Mac',
      handoffId: 'wao_mac_01',
    })
    const bridge: WaoOrcaBridge = {
      listBots: vi.fn().mockResolvedValue({
        installed: true,
        running: true,
        bots: [],
        groups: [
          {
            environment: 'macbook-pro',
            hostName: 'MacBook Pro',
            isLocal: false,
            serverId: 'srv-mac',
            reachable: false,
            stale: true,
            cachedAt: '2026-12-31T16:10:00Z',
            bots: [
              { id: 'bot-mac', name: 'WAO 负责人-Mac', agent: 'codex', paused: false, specialty: '负责 Mac 与 iOS 构建', hasHomeChat: true, chatCount: 1 },
            ],
          },
          {
            environment: 'local',
            hostName: 'Home-Win32G',
            isLocal: true,
            reachable: true,
            bots: [
              { id: 'bot-win', name: '娃弟', agent: 'antigravity', paused: false, specialty: '本机主力统筹', hasHomeChat: true, chatCount: 2 },
              { id: 'bot-qa', name: '质检助手', agent: 'codex', paused: false, specialty: '负责回归验收', hasHomeChat: true, chatCount: 1 },
            ],
          },
        ],
      }),
      send,
      openBot: vi.fn().mockResolvedValue(true),
    }
    vi.stubGlobal('waoOrcaBridge', bridge)

    wrapper = mount(OrcaHandoffDialog, {
      attachTo: document.body,
      props: { payload: basePayload, memberId: 'member-multi' },
    })
    await flushPromises()

    // 默认选中本机第一个活跃 Bot，且无队列时不渲染待投递队列区
    const trigger = document.body.querySelector<HTMLButtonElement>('#orca-bot-select')!
    expect(trigger.dataset.value).toBe('bot-win')
    expect(document.body.querySelector('.orca-local-queue')).toBeNull()
    expect(document.body.querySelector('.orca-error')).toBeNull()

    // 展开下拉：本机分组在前，远程分组在后，离线缓存态显示温和浅灰微标
    trigger.click()
    await flushPromises()
    const groupTitles = Array.from(document.body.querySelectorAll('.orca-picker-group-title')).map((el) =>
      el.textContent?.trim(),
    )
    expect(groupTitles).toEqual(['本机 · Home-Win32G', '远程 · MacBook Pro'])
    const hints = Array.from(document.body.querySelectorAll('.orca-picker-group-hint')).map((el) =>
      el.textContent?.trim(),
    )
    expect(hints).toEqual(['离线 · 缓存'])

    // 关键词搜索 + 回车选中远程 Mac Bot
    const searchInput = document.body.querySelector<HTMLInputElement>('.orca-picker-search')!
    searchInput.value = 'MacBook'
    searchInput.dispatchEvent(new Event('input'))
    await flushPromises()
    expect(document.body.querySelectorAll('[role="option"]')).toHaveLength(1)

    searchInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    await flushPromises()
    expect(trigger.dataset.value).toBe('bot-mac')
    expect(trigger.getAttribute('aria-expanded')).toBe('false')

    // 发送时携带 targetEnvironment / hostName / serverId
    const submitBtn = document.body.querySelector<HTMLButtonElement>('.orca-submit-btn')!
    submitBtn.click()
    await flushPromises()
    expect(send).toHaveBeenCalledTimes(1)
    expect(send.mock.calls[0]![0]).toMatchObject({
      botId: 'bot-mac',
      targetEnvironment: 'macbook-pro',
      hostName: 'MacBook Pro',
      serverId: 'srv-mac',
      roomId: '0123456789abcdef0123456789abcdef',
      messageIds: ['42'],
    })
  })

  it('打开弹窗优先展示缓存秒出并静默单飞刷新，静默刷新失败不弹红框且 0 定时轮询', async () => {
    saveCachedOrcaBots('member-cache', {
      installed: true,
      running: true,
      bots: [],
      groups: [
        {
          environment: 'local',
          hostName: 'Home-Win32G',
          isLocal: true,
          reachable: true,
          bots: [{ id: 'bot-cached', name: '缓存秒出 Bot', agent: 'antigravity', paused: false, specialty: '', hasHomeChat: true, chatCount: 1 }],
        },
      ],
    })

    const setIntervalSpy = vi.spyOn(globalThis, 'setInterval')
    let rejectRefresh!: (err: unknown) => void
    const listBots = vi.fn(
      () =>
        new Promise<OrcaStatusAndBots>((_resolve, reject) => {
          rejectRefresh = reject
        }),
    )
    vi.stubGlobal('waoOrcaBridge', {
      listBots,
      send: vi.fn(),
      openBot: vi.fn().mockResolvedValue(true),
    } satisfies WaoOrcaBridge)

    wrapper = mount(OrcaHandoffDialog, {
      attachTo: document.body,
      props: { payload: basePayload, memberId: 'member-cache' },
    })
    await flushPromises()

    // 尚未等 listBots 返回，已秒出缓存 Bot，无加载态遮挡
    expect(document.body.querySelector('#orca-bot-select')?.getAttribute('data-value')).toBe('bot-cached')
    expect(document.body.querySelector('.orca-state')).toBeNull()
    expect(setIntervalSpy).not.toHaveBeenCalled()

    // 静默刷新失败时，不弹错误红框，温和保留缓存列表
    rejectRefresh(new Error('reqwest::Error connection refused'))
    await flushPromises()
    expect(document.body.querySelector('.orca-error')).toBeNull()
    expect(document.body.querySelector('#orca-bot-select')?.getAttribute('data-value')).toBe('bot-cached')
  })

  it('投递返回 status=queued 时乐观丝滑关闭弹窗并轻提示，不弹红框', async () => {
    const send = vi.fn().mockResolvedValue({
      ok: true,
      status: 'queued',
      queueId: 'queue_001',
      queuedAt: '2026-12-31T16:45:00Z',
      targetEnvironment: 'macbook-pro',
      reason: 'offline',
      botId: 'bot-mac',
      botName: 'WAO 负责人-Mac',
    })
    vi.stubGlobal('waoOrcaBridge', {
      listBots: vi.fn().mockResolvedValue({
        installed: true,
        running: true,
        bots: [{ id: 'bot-mac', name: 'WAO 负责人-Mac', agent: 'codex', paused: false, specialty: '', hasHomeChat: true, chatCount: 1 }],
      }),
      send,
      openBot: vi.fn().mockResolvedValue(true),
    } satisfies WaoOrcaBridge)

    wrapper = mount(OrcaHandoffDialog, {
      attachTo: document.body,
      props: { payload: basePayload, memberId: 'member-q' },
    })
    await flushPromises()

    const submitBtn = document.body.querySelector<HTMLButtonElement>('.orca-submit-btn')!
    submitBtn.click()
    await flushPromises()

    expect(wrapper.emitted('queued')).toHaveLength(1)
    expect(wrapper.emitted('close')).toHaveLength(1)
    expect(wrapper.emitted('sent')).toBeUndefined()
    expect(document.body.querySelector('.orca-error')).toBeNull()
    expect(useToastHost().items.some((item) => item.text === '已转入后台投递，连网后自动送达')).toBe(true)
  })

  it('存在待投递队列项时克制渲染单层紧凑区，支持单条重试与取消并实时移出', async () => {
    const queueItems: QueuedHandoff[] = [
      {
        queueId: 'q-retry',
        roomId: '0123456789abcdef0123456789abcdef',
        messageIds: ['41', '42'],
        targetBot: 'WAO 负责人-Mac',
        targetEnvironment: 'macbook-pro',
        hostName: 'MacBook Pro',
        queuedAt: '2026-12-31T16:40:00Z',
        attempts: 1,
        status: 'queued',
      },
      {
        queueId: 'q-cancel',
        roomId: '0123456789abcdef0123456789abcdef',
        messageIds: ['43'],
        targetBot: '质检助手',
        targetEnvironment: 'build-linux',
        hostName: 'Build-Linux',
        queuedAt: '2026-12-31T16:42:00Z',
        attempts: 2,
        status: 'failed',
      },
    ]
    const listQueuedHandoffs = vi.fn().mockResolvedValue(queueItems)
    const retryQueuedHandoff = vi.fn().mockResolvedValue({ ok: true, status: 'sent', queueId: 'q-retry' })
    const cancelQueuedHandoff = vi.fn().mockResolvedValue({ ok: true, queueId: 'q-cancel' })

    vi.stubGlobal('waoOrcaBridge', {
      listBots: vi.fn().mockResolvedValue({
        installed: true,
        running: true,
        bots: [{ id: 'bot-win', name: '娃弟', agent: 'antigravity', paused: false, specialty: '', hasHomeChat: true, chatCount: 1 }],
      }),
      send: vi.fn(),
      openBot: vi.fn().mockResolvedValue(true),
      listQueuedHandoffs,
      retryQueuedHandoff,
      cancelQueuedHandoff,
    } satisfies WaoOrcaBridge)

    wrapper = mount(OrcaHandoffDialog, {
      attachTo: document.body,
      props: { payload: basePayload, memberId: 'member-queue-ui' },
    })
    await flushPromises()

    expect(document.body.querySelector('.orca-local-queue')).not.toBeNull()
    expect(document.body.querySelectorAll('.orca-local-queue-item')).toHaveLength(2)
    expect(document.body.textContent).toContain('待投递队列（2）')

    // 点击第一条「重试」 -> 送达后移出队列
    const firstRow = document.body.querySelector<HTMLElement>('[data-queue-id="q-retry"]')!
    const retryBtn = Array.from(firstRow.querySelectorAll<HTMLButtonElement>('button')).find(
      (b) => b.textContent?.trim() === '重试',
    )!
    retryBtn.click()
    await flushPromises()
    expect(retryQueuedHandoff).toHaveBeenCalledWith('q-retry')
    expect(document.body.querySelectorAll('.orca-local-queue-item')).toHaveLength(1)

    // 点击第二条「取消」 -> 移出后整区自动卸载，不占空间
    const secondRow = document.body.querySelector<HTMLElement>('[data-queue-id="q-cancel"]')!
    const cancelBtn = Array.from(secondRow.querySelectorAll<HTMLButtonElement>('button')).find(
      (b) => b.textContent?.trim() === '取消',
    )!
    cancelBtn.click()
    await flushPromises()
    expect(cancelQueuedHandoff).toHaveBeenCalledWith('q-cancel')
    expect(document.body.querySelector('.orca-local-queue')).toBeNull()
  })

  it('严守性能与减噪红线：0 backdrop-filter、0 静态 will-change、保留 148px 附件区与底缘渐隐', () => {
    expect(orcaHandoffDialogSource).not.toMatch(/backdrop-filter/i)
    expect(orcaHandoffDialogSource).not.toMatch(/will-change/i)
    expect(orcaHandoffDialogSource).not.toMatch(/setInterval/)
    expect(orcaHandoffDialogSource).toMatch(/\.orca-att-chips\s*\{[^}]*max-height:\s*148px/)
    expect(orcaHandoffDialogSource).toMatch(/\.orca-att-chips\.has-more-below\s*\{[^}]*mask-image:/)
  })
})
