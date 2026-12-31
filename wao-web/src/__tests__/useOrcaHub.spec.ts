import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, isProxy } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import {
  __resetOrcaHubForTest,
  formatBellCount,
  getPendingReturnTargetForTest,
  MANUAL_REFRESH_THROTTLE_MS,
  orcaShortcutLabel,
  PANEL_OPEN_REFRESH_MIN_AGE_MS,
  PENDING_RETURN_TTL_MS,
  resolveNotificationBellState,
  useOrcaHub,
} from '@/composables/useOrcaHub'
import type { OrcaNeedsYouSnapshot } from '@/utils/desktopHost'

function makeSnapshot(overrides: Partial<OrcaNeedsYouSnapshot> = {}): OrcaNeedsYouSnapshot {
  const now = Date.now()
  return {
    installed: true,
    running: true,
    updatedAt: now,
    worktreesUpdatedAt: now,
    needsYouCount: 1,
    workingCount: 1,
    items: [
      {
        uid: 'u-1',
        number: 12,
        botId: 'bot-dev',
        botName: 'WAO-研发负责人（24h）',
        title: '确认发布策略',
        status: 'needs_you',
        lastEventId: 'e-1',
        questionEventId: 'e-1',
        questionGist: '是否合并到 main？',
        questionText: '是否合并到 main？',
        decisions: [
          {
            question: '请选择合并策略',
            multi: false,
            replies: [
              { label: '方案 A（首推）', recommended: true },
              { label: '方案 B', recommended: false },
            ],
          },
        ],
        lastActivityAt: now - 60_000,
        createdAt: now - 120_000,
        updatedAt: now - 60_000,
        dedupeKey: 'u-1:e-1',
      },
    ],
    bots: [
      {
        id: 'bot-dev',
        name: 'WAO-研发负责人（24h）',
        agent: 'antigravity',
        paused: false,
        specialty: '前端与全栈',
        needsYouCount: 1,
        working: true,
        state: 'working',
        unread: true,
        lastSummary: '正在执行 L3 验收',
        lastActivityAt: now - 10_000,
      },
    ],
    ...overrides,
  }
}

function mountConsumer() {
  let api!: ReturnType<typeof useOrcaHub>
  const Comp = defineComponent({
    setup() {
      api = useOrcaHub()
      return () => null
    },
  })
  const wrapper = mount(Comp)
  return { wrapper, api }
}

describe('useOrcaHub 与 5 级互斥角标优先级', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    __resetOrcaHubForTest()
    delete window.waoOrcaBridge
    delete window.__WAO_LAST_GLOBAL_SHORTCUT_AT__
  })

  afterEach(() => {
    __resetOrcaHubForTest()
    delete window.waoOrcaBridge
    delete window.__WAO_LAST_GLOBAL_SHORTCUT_AT__
    vi.useRealTimers()
  })

  it('5 级严格互斥角标优先级：P1 待决(99+) > P2 工作中 > P3 未读通知 > P4 新版本更新 > P5 静默', () => {
    expect(formatBellCount(0)).toBe('')
    expect(formatBellCount(12)).toBe('12')
    expect(formatBellCount(105)).toBe('99+')

    // P1 优先于 P2/P3/P4，且快捷键提示按平台区分
    expect(orcaShortcutLabel(true)).toBe('⌘⇧?')
    expect(orcaShortcutLabel(false)).toBe('Ctrl+Shift+?')

    const p1Mac = resolveNotificationBellState({
      isDesktopBridgeAvailable: true,
      needsYouCount: 108,
      workingCount: 3,
      unreadCount: 9,
      hasUnreadUpdate: true,
      isApple: true,
    })
    expect(p1Mac).toMatchObject({
      priority: 'P1',
      indicator: 'count',
      tone: 'amber',
      label: '99+',
      pulse: true,
      tooltip: 'Orca 有 108 条待决定（⌘⇧? 直达）',
    })

    const p1Win = resolveNotificationBellState({
      isDesktopBridgeAvailable: true,
      needsYouCount: 2,
      workingCount: 0,
      unreadCount: 0,
      hasUnreadUpdate: false,
      isApple: false,
    })
    expect(p1Win.tooltip).toBe('Orca 有 2 条待决定（Ctrl+Shift+? 直达）')

    // P2：0 待决且有 Bot 工作中，优先于 P3/P4
    const p2 = resolveNotificationBellState({
      isDesktopBridgeAvailable: true,
      needsYouCount: 0,
      workingCount: 2,
      unreadCount: 5,
      hasUnreadUpdate: true,
    })
    expect(p2).toMatchObject({
      priority: 'P2',
      indicator: 'dot',
      tone: 'blue',
      label: '',
      pulse: true,
      tooltip: '2 个 Orca Bot 正在执行',
    })

    // P3：无 Orca 活跃或纯浏览器有未读通知
    const p3 = resolveNotificationBellState({
      isDesktopBridgeAvailable: false,
      needsYouCount: 3,
      workingCount: 2,
      unreadCount: 4,
      hasUnreadUpdate: true,
    })
    expect(p3).toMatchObject({
      priority: 'P3',
      indicator: 'count',
      tone: 'standard',
      label: '4',
      pulse: false,
      tooltip: '通知与动态 · 4 条未读',
    })

    // P4：仅有新版本更新未读
    const p4 = resolveNotificationBellState({
      isDesktopBridgeAvailable: true,
      needsYouCount: 0,
      workingCount: 0,
      unreadCount: 0,
      hasUnreadUpdate: true,
    })
    expect(p4).toMatchObject({
      priority: 'P4',
      indicator: 'dot',
      tone: 'muted',
      label: '',
      pulse: false,
      tooltip: '有新的版本更新记录',
    })

    // P5：全部已处理
    const p5 = resolveNotificationBellState({
      isDesktopBridgeAvailable: true,
      needsYouCount: 0,
      workingCount: 0,
      unreadCount: 0,
      hasUnreadUpdate: false,
    })
    expect(p5).toMatchObject({
      priority: 'P5',
      indicator: 'none',
      tone: 'none',
      label: '',
      pulse: false,
      tooltip: '通知与动态（暂无待处理）',
    })
  })

  it('纯浏览器无 waoOrcaBridge 时平滑降级且零报错', async () => {
    const { wrapper, api } = mountConsumer()
    await flushPromises()

    expect(api.isDesktopBridgeAvailable.value).toBe(false)
    expect(api.needsYouCount.value).toBe(0)
    expect(api.workingCount.value).toBe(0)
    expect(api.needsYouItems.value).toEqual([])
    expect(api.bots.value).toEqual([])
    expect(await api.refresh()).toBeNull()
    expect(await api.openBot('bot-1')).toBe(false)
    expect(await api.triggerNeedsYou()).toBeNull()
    expect(api.error.value).toBe('')
    wrapper.unmount()
  })

  it('多消费者共享单数据源零重复请求，响应 wao-orca-updated 与 wao-orca-needs-you-updated 事件并防抖刷新', async () => {
    const getNeedsYouSnapshot = vi.fn().mockResolvedValue(makeSnapshot())
    const openBot = vi.fn().mockResolvedValue(true)
    const triggerNeedsYou = vi.fn().mockResolvedValue({ action: 'picker', count: 1 })
    const getItemDetail = vi.fn().mockResolvedValue({ uid: 'u-1', title: '详情' })

    window.waoOrcaBridge = {
      listBots: vi.fn(),
      send: vi.fn(),
      openBot,
      getNeedsYouSnapshot,
      triggerNeedsYou,
      getItemDetail,
    }

    const c1 = mountConsumer()
    const c2 = mountConsumer()
    await flushPromises()

    expect(c1.api.isDesktopBridgeAvailable.value).toBe(true)
    expect(getNeedsYouSnapshot).toHaveBeenCalledTimes(1)
    expect(c1.api.needsYouCount.value).toBe(1)
    expect(c2.api.needsYouCount.value).toBe(1)
    expect(c1.api.workingCount.value).toBe(1)

    // 带 detail 的推送事件直接更新，不额外发请求
    window.dispatchEvent(
      new CustomEvent('wao-orca-needs-you-updated', {
        detail: makeSnapshot({ needsYouCount: 0, workingCount: 2, items: [] }),
      }),
    )
    await flushPromises()
    expect(c1.api.needsYouCount.value).toBe(0)
    expect(c2.api.workingCount.value).toBe(2)
    expect(getNeedsYouSnapshot).toHaveBeenCalledTimes(1)

    // 连续触发无 payload 的 wao-orca-updated 事件时合并防抖为 1 次拉取
    window.dispatchEvent(new Event('wao-orca-updated'))
    window.dispatchEvent(new Event('wao-orca-updated'))
    window.dispatchEvent(new Event('wao-orca-updated'))
    await vi.advanceTimersByTimeAsync(200)
    await flushPromises()
    expect(getNeedsYouSnapshot).toHaveBeenCalledTimes(2)

    // 透传 openBot / triggerNeedsYou / getItemDetail
    expect(await c1.api.openBot('bot-dev', 12)).toBe(true)
    expect(openBot).toHaveBeenCalledWith({ botId: 'bot-dev', botItem: 12 })
    expect(await c1.api.triggerNeedsYou()).toEqual({ action: 'picker', count: 1 })
    expect(await c1.api.getItemDetail('u-1')).toEqual({ uid: 'u-1', title: '详情' })

    c1.wrapper.unmount()
    c2.wrapper.unmount()
  })

  it('保留 ⌘⇧? 全局快捷键直达待决定，输入态不拦截且防原生快捷键重复触发', async () => {
    const triggerNeedsYou = vi.fn().mockResolvedValue({ action: 'opened', count: 1 })
    window.waoOrcaBridge = {
      listBots: vi.fn(),
      send: vi.fn(),
      openBot: vi.fn().mockResolvedValue(true),
      getNeedsYouSnapshot: vi.fn().mockResolvedValue(makeSnapshot()),
      triggerNeedsYou,
    }

    const { wrapper } = mountConsumer()
    await flushPromises()

    // ⌘⇧? 正常触发
    window.dispatchEvent(
      new KeyboardEvent('keydown', { key: '?', code: 'Slash', metaKey: true, shiftKey: true, cancelable: true }),
    )
    await flushPromises()
    expect(triggerNeedsYou).toHaveBeenCalledTimes(1)

    // 输入框内不抢占快捷键
    const input = document.createElement('input')
    document.body.appendChild(input)
    input.dispatchEvent(
      new KeyboardEvent('keydown', { key: '?', code: 'Slash', metaKey: true, shiftKey: true, bubbles: true, cancelable: true }),
    )
    await flushPromises()
    expect(triggerNeedsYou).toHaveBeenCalledTimes(1)
    input.remove()

    // 原生桌面快捷键刚触发过时不重复触发
    window.__WAO_LAST_GLOBAL_SHORTCUT_AT__ = Date.now()
    window.dispatchEvent(
      new KeyboardEvent('keydown', { key: '?', code: 'Slash', metaKey: true, shiftKey: true, cancelable: true }),
    )
    await flushPromises()
    expect(triggerNeedsYou).toHaveBeenCalledTimes(1)

    wrapper.unmount()
  })

  it('事件驱动秒级同步：面板开启 2.5s 防抖单飞、手动刷新节流、切回主窗定向刷新与 10 分钟 TTL 清理', async () => {
    let resolveReturnRefresh!: (val: OrcaNeedsYouSnapshot) => void
    const initialSnap = makeSnapshot({
      items: [
        {
          ...makeSnapshot().items[0]!,
          environment: 'Home-Win32G',
          hostName: 'Home-Win32G',
        },
      ],
    })
    const getNeedsYouSnapshot = vi
      .fn()
      .mockResolvedValueOnce(initialSnap)
      .mockResolvedValueOnce(initialSnap)
      .mockImplementationOnce(
        () =>
          new Promise<OrcaNeedsYouSnapshot>((resolve) => {
            resolveReturnRefresh = resolve
          }),
      )
      .mockResolvedValue(makeSnapshot({ needsYouCount: 0, items: [] }))

    const openBot = vi.fn().mockResolvedValue(true)
    window.waoOrcaBridge = {
      listBots: vi.fn(),
      send: vi.fn(),
      openBot,
      getNeedsYouSnapshot,
    }

    const { wrapper, api } = mountConsumer()
    await flushPromises()
    expect(getNeedsYouSnapshot).toHaveBeenCalledTimes(1)
    expect(isProxy(api.snapshot.value)).toBe(false)

    // 2.5s 内打开面板复用缓存，不发多余请求
    await vi.advanceTimersByTimeAsync(1_000)
    await api.refreshOnPanelOpen()
    expect(getNeedsYouSnapshot).toHaveBeenCalledTimes(1)

    // 超过 2.5s 后打开面板触发单飞 forceRefresh + forceRemote（并发合并为 1 次）
    await vi.advanceTimersByTimeAsync(PANEL_OPEN_REFRESH_MIN_AGE_MS + 100)
    await Promise.all([api.refreshOnPanelOpen(), api.refreshOnPanelOpen()])
    expect(getNeedsYouSnapshot).toHaveBeenCalledTimes(2)
    expect(getNeedsYouSnapshot).toHaveBeenLastCalledWith({
      forceRefresh: true,
      forceRemote: true,
      includeWorktrees: true,
    })

    // 点击去 Orca 处理登记普通内存单对象 pendingReturnTarget（非 Proxy）
    const ok = await api.openBot({ botId: 'bot-dev', botItem: 12, environment: 'Home-Win32G' })
    expect(ok).toBe(true)
    const pending = getPendingReturnTargetForTest()
    expect(pending).toMatchObject({
      environment: 'Home-Win32G',
      botId: 'bot-dev',
      itemNumber: 12,
    })
    expect(isProxy(pending)).toBe(false)

    // 切回 WAO 主窗（window focus）：立即定向单飞轻刷 targetEnv 并标示该卡片「同步中…」
    window.dispatchEvent(new Event('focus'))
    await flushPromises()
    expect(getNeedsYouSnapshot).toHaveBeenCalledTimes(3)
    expect(getNeedsYouSnapshot).toHaveBeenLastCalledWith({
      forceRefresh: true,
      forceRemote: true,
      includeWorktrees: false,
      targetEnv: 'Home-Win32G',
    })
    expect(api.isItemSyncing(initialSnap.items[0]!)).toBe(true)

    // 回包确认离开 needs-you -> 平滑清零并自动清除 pendingReturnTarget
    resolveReturnRefresh(makeSnapshot({ needsYouCount: 0, workingCount: 1, items: [] }))
    await flushPromises()
    expect(api.needsYouCount.value).toBe(0)
    expect(api.isItemSyncing(initialSnap.items[0]!)).toBe(false)
    expect(getPendingReturnTargetForTest()).toBeNull()

    // 手动轻刷新 2.5s 防抖节流 + 「刚刚更新」提示
    const firstManual = await api.manualRefresh()
    expect(firstManual.refreshed).toBe(true)
    expect(api.justUpdated.value).toBe(true)
    expect(getNeedsYouSnapshot).toHaveBeenCalledTimes(4)

    const throttledManual = await api.manualRefresh()
    expect(throttledManual.refreshed).toBe(false)
    expect(getNeedsYouSnapshot).toHaveBeenCalledTimes(4)

    await vi.advanceTimersByTimeAsync(MANUAL_REFRESH_THROTTLE_MS + 100)
    expect(api.justUpdated.value).toBe(false)
    const nextManual = await api.manualRefresh()
    expect(nextManual.refreshed).toBe(true)
    expect(getNeedsYouSnapshot).toHaveBeenCalledTimes(5)

    // 超过 10 分钟 TTL 的 pendingReturnTarget 切回时不触发定向强刷并自动清理
    await api.openBot({ botId: 'bot-dev', botItem: 99, environment: 'Home-Win32G' })
    expect(getPendingReturnTargetForTest()).not.toBeNull()
    await vi.advanceTimersByTimeAsync(PENDING_RETURN_TTL_MS + 1_000)
    getNeedsYouSnapshot.mockClear()
    window.dispatchEvent(new Event('focus'))
    await flushPromises()
    expect(getPendingReturnTargetForTest()).toBeNull()
    expect(
      getNeedsYouSnapshot.mock.calls.some(
        (call) => Boolean(call[0]?.forceRefresh) || Boolean(call[0]?.targetEnv),
      ),
    ).toBe(false)

    wrapper.unmount()
  })

  it('openWorker 优先调用桥接 openWorker，旧桥接不支持时平滑回退 openBot', async () => {
    const openBot = vi.fn().mockResolvedValue(true)
    const openWorker = vi.fn().mockResolvedValue(true)
    window.waoOrcaBridge = {
      listBots: vi.fn(),
      send: vi.fn(),
      openBot,
      openWorker,
      getNeedsYouSnapshot: vi.fn().mockResolvedValue(makeSnapshot()),
    }

    const { wrapper, api } = mountConsumer()
    await flushPromises()

    expect(
      await api.openWorker({
        dispatchId: 'ctx_1',
        chatId: 'chat_1',
        worktree: 'pacu',
        botId: 'bot-dev',
        environment: 'Home-Win32G',
      }),
    ).toBe(true)
    expect(openWorker).toHaveBeenCalledWith({
      dispatchId: 'ctx_1',
      chatId: 'chat_1',
      worktree: 'pacu',
      botId: 'bot-dev',
      environment: 'Home-Win32G',
    })
    expect(openBot).not.toHaveBeenCalled()

    // 移除 openWorker 模拟旧版桌面端桥接 -> 回退 openBot
    delete window.waoOrcaBridge.openWorker
    expect(
      await api.openWorker({
        dispatchId: 'ctx_2',
        chatId: 'chat_2',
        botId: 'bot-dev',
        environment: 'local',
      }),
    ).toBe(true)
    expect(openBot).toHaveBeenCalledWith({
      botId: 'bot-dev',
      chatId: 'chat_2',
      environment: 'local',
    })

    wrapper.unmount()
  })
})
