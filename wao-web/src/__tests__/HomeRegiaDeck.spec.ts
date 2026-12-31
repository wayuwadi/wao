import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import HomeRegiaDeck from '@/components/home/HomeRegiaDeck.vue'
import { __resetOrcaHubForTest } from '@/composables/useOrcaHub'
import type { RegiaSnapshotDto } from '@/utils/desktopHost'

const fetchOrcaNodesMock = vi.fn()

vi.mock('@/api/orcaRelay', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/orcaRelay')>()
  return {
    ...actual,
    fetchOrcaNodes: (...args: Parameters<typeof actual.fetchOrcaNodes>) => fetchOrcaNodesMock(...args),
  }
})

function makeV2Snapshot(): RegiaSnapshotDto {
  const now = Date.now()
  return {
    fetchedAt: now,
    installed: true,
    running: true,
    summary: {
      needsYou: 1,
      workingBots: 2,
      activeWorkers: 2,
      openPrs: 2,
    },
    bots: [
      {
        id: 'rd24',
        name: 'WAO-研发负责人（24h）',
        state: 'needs_you',
        currentTask: '交付左下角决策中心与 regia-deck-v2',
        needsYouCount: 1,
        workerCount: 2,
        environment: 'Home-Win32G',
        hostName: 'Home-Win32G',
        model: 'gemini-4-neon',
        updatedAt: now - 15_000,
      },
      {
        id: 'davinci',
        name: '设计经理-达芬奇（24h）',
        state: 'working',
        currentTask: '验收 4 张 @2x 三主题实拍截图',
        needsYouCount: 0,
        workerCount: 1,
        environment: 'local',
        hostName: '本机 MacBook Pro',
        model: 'claude-4-opus',
        updatedAt: now - 30_000,
      },
    ],
    workers: [
      {
        id: 'w-pacu',
        botId: 'rd24',
        label: 'pacu-web',
        state: 'running',
        branch: 'feat/regia-deck-v2-decision-center',
        prNumber: 470,
        prUrl: 'https://github.com/wayuwadi/wao/pull/470',
        environment: 'Home-Win32G',
        dispatchId: 'ctx_fc9851c1873f',
        chatId: 'chat_pacu',
        worktree: 'wao/pacu',
        elapsedSec: 720,
        recentSummary: '完成 360px 轻面板与主机分组拓扑',
      },
      {
        id: 'w-davinci',
        botId: 'davinci',
        label: 'ui-review',
        state: 'running',
        branch: 'review/regia-v2',
        environment: 'local',
        elapsedSec: 180,
        recentSummary: '检查 1024x820 中屏零滚动条',
      },
    ],
    items: [
      {
        uid: 'item-178',
        number: 178,
        botId: 'rd24',
        botName: 'WAO-研发负责人（24h）',
        title: '确认 regia-deck-v2 合并窗口',
        status: 'needs_you',
        environment: 'Home-Win32G',
        hostName: 'Home-Win32G',
      },
      {
        uid: 'item-179',
        number: 179,
        botId: 'davinci',
        botName: '设计经理-达芬奇（24h）',
        title: '检查夜幕赛博对比度',
        status: 'in_progress',
        environment: 'local',
        hostName: '本机 MacBook Pro',
      },
    ],
    openPrs: [
      {
        number: 470,
        title: 'feat(web): 决策中心秒级同步与 regia-deck-v2',
        url: 'https://github.com/wayuwadi/wao/pull/470',
        repo: 'wayuwadi/wao',
        branch: 'feat/regia-deck-v2-decision-center',
        botId: 'rd24',
        workerId: 'w-pacu',
        state: 'OPEN',
      },
      {
        number: 469,
        title: 'perf(web): 永久性能防回归门禁',
        url: 'https://github.com/wayuwadi/wao/pull/469',
        repo: 'wayuwadi/wao',
        branch: 'perf/r2',
        botId: 'davinci',
        state: 'OPEN',
      },
    ],
  }
}

describe('HomeRegiaDeck regia-deck-v2 全景拓扑与零泄漏门禁', () => {
  const wrappers: ReturnType<typeof mount>[] = []

  beforeEach(() => {
    vi.useFakeTimers()
    setActivePinia(createPinia())
    __resetOrcaHubForTest()
    fetchOrcaNodesMock.mockReset()
    delete window.waoOrcaBridge
    delete window.waoOpenExternalLink
  })

  afterEach(() => {
    wrappers.splice(0).forEach((w) => w.unmount())
    __resetOrcaHubForTest()
    delete window.waoOrcaBridge
    delete window.waoOpenExternalLink
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('渲染 4 层拓扑、80ms 轻量 Hover 详情卡、一键穿透（Item/Bot/Worker/PR）与卸载零定时器残留', async () => {
    const openBot = vi.fn().mockResolvedValue(true)
    const openWorker = vi.fn().mockResolvedValue(true)
    const openExternal = vi.fn().mockResolvedValue(undefined)
    const getRegiaSnapshot = vi.fn().mockResolvedValue(makeV2Snapshot())

    window.waoOpenExternalLink = openExternal
    window.waoOrcaBridge = {
      listBots: vi.fn(),
      send: vi.fn(),
      openBot,
      openWorker,
      getNeedsYouSnapshot: vi.fn().mockResolvedValue({
        installed: true,
        running: true,
        updatedAt: Date.now(),
        worktreesUpdatedAt: 0,
        needsYouCount: 1,
        workingCount: 2,
        items: [],
        bots: [],
      }),
      getRegiaSnapshot,
    }

    const wrapper = mount(HomeRegiaDeck, {
      props: { rootLabel: '娃哥' },
      attachTo: document.body,
    })
    wrappers.push(wrapper)
    await flushPromises()

    // 1. 顶部中枢行 + 全局在线概览 + 0 iframe
    expect(wrapper.find('iframe').exists()).toBe(false)
    expect(wrapper.get('[data-testid="regia-root-node"]').text()).toContain('娃哥')
    const scoreboard = wrapper.get('[data-testid="regia-scoreboard"]').text()
    expect(scoreboard).toContain('主机在线 2')
    expect(scoreboard).toContain('待决定 1')
    expect(scoreboard).toContain('工作中 2')
    expect(scoreboard).toContain('Worker 2')
    expect(scoreboard).toContain('未合并 PR 2')

    // 2. 按主机分组 Bot 卡 + 模型短标 + 下挂 Worker 子节点
    expect(wrapper.find('[data-testid="regia-host-group-local"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="regia-host-group-home-win32g"]').exists()).toBe(true)
    expect(wrapper.get('[data-testid="regia-bot-card-rd24"]').text()).toContain('Neon')
    expect(wrapper.get('[data-testid="regia-workers-of-rd24"]').text()).toContain('feat/regia-deck-v2-decision-center')
    expect(wrapper.get('[data-testid="regia-workers-of-rd24"]').text()).toContain('12m')

    // 3. 80ms 轻量 Hover 详情卡（未到 80ms 不显示，80ms 后立即展示详细分支/Worktree/PR/耗时）
    await wrapper.get('[data-testid="regia-worker-w-pacu"]').trigger('pointerenter')
    expect(wrapper.find('[data-testid="regia-hover-card"]').exists()).toBe(false)
    await vi.advanceTimersByTimeAsync(85)
    await flushPromises()
    const hoverCard = wrapper.get('[data-testid="regia-hover-card"]')
    expect(hoverCard.text()).toContain('wao/pacu')
    expect(hoverCard.text()).toContain('feat/regia-deck-v2-decision-center')
    expect(hoverCard.text()).toContain('#470 · OPEN')
    expect(hoverCard.text()).toContain('12m')

    // 4. 一键穿透：Worker / Bot / 待决 Item / 底部未合并 PR 条
    await wrapper.get('[data-testid="regia-worker-w-pacu"]').trigger('click')
    await flushPromises()
    expect(openWorker).toHaveBeenCalledWith({
      dispatchId: 'ctx_fc9851c1873f',
      chatId: 'chat_pacu',
      worktree: 'wao/pacu',
      botId: 'rd24',
      environment: 'Home-Win32G',
    })

    await wrapper.get('[data-testid="regia-bot-open-rd24"]').trigger('click')
    await flushPromises()
    expect(openBot).toHaveBeenCalledWith({ botId: 'rd24', environment: 'Home-Win32G' })

    await wrapper.get('[data-testid="regia-bot-needs-rd24"]').trigger('click')
    await flushPromises()
    expect(openBot).toHaveBeenCalledWith({ botId: 'rd24', botItem: 178, environment: 'Home-Win32G' })

    await wrapper.get('[data-testid="regia-pr-chip-470"]').trigger('click')
    expect(openExternal).toHaveBeenCalledWith('https://github.com/wayuwadi/wao/pull/470')

    // 5. 任务队列 Tab + 状态徽标统一对齐类
    await wrapper.get('[data-testid="regia-tab-queue"]').trigger('click')
    expect(wrapper.findAll('.regia-queue-row')).toHaveLength(2)
    expect(wrapper.findAll('.regia-queue-status')).toHaveLength(2)
    await wrapper.get('[data-testid="regia-filter-needs_you"]').trigger('click')
    expect(wrapper.findAll('.regia-queue-row')).toHaveLength(1)

    // 6. window blur 立即暂停轮询
    const callsBeforeBlur = getRegiaSnapshot.mock.calls.length
    window.dispatchEvent(new Event('blur'))
    await vi.advanceTimersByTimeAsync(24_000)
    expect(getRegiaSnapshot.mock.calls.length).toBe(callsBeforeBlur)

    // 7. 卸载时彻底清理全部定时器与悬浮浮层（0 定时器残留）
    wrapper.unmount()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('纯浏览器兜底不显示全零遥测，改显示「中继在线 N」并隐藏空任务队列 Tab', async () => {
    fetchOrcaNodesMock.mockResolvedValue({
      nodes: [
        {
          deviceId: 'win-1',
          deviceLabel: 'Home-Win32G',
          onlineState: 'online',
          orcaInstalled: true,
          orcaRunning: true,
          bots: [{ id: 'relay-bot', name: '远程研发 Bot', paused: false }],
        },
      ],
    })

    const wrapper = mount(HomeRegiaDeck, { attachTo: document.body })
    wrappers.push(wrapper)
    await flushPromises()

    expect(wrapper.get('[data-testid="regia-browser-note"]').text()).toContain(
      '在 Mac/Windows 桌面端打开 WAO 可查看实时 Bot 拓扑指挥台',
    )
    expect(wrapper.get('[data-testid="regia-relay-online-count"]').text()).toContain('中继在线 1')
    expect(wrapper.get('[data-testid="regia-scoreboard"]').text()).not.toContain('待决定 0')
    expect(wrapper.find('[data-testid="regia-tab-queue"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="regia-tablist"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="regia-bot-card-relay-bot"]').text()).toContain('远程研发 Bot')

    wrapper.unmount()
    expect(vi.getTimerCount()).toBe(0)
  })
})
