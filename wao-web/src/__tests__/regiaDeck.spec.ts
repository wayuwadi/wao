import { afterEach, describe, expect, it, vi } from 'vitest'
import { isProxy } from 'vue'
import {
  adaptOrcaNodesToRegiaSnapshot,
  formatRegiaElapsed,
  formatRegiaHostShort,
  formatRegiaModelShort,
  groupRegiaBotsByHost,
  normalizeRegiaSnapshot,
  openRegiaWorkerTarget,
  REGIA_MAX_BOTS,
  REGIA_MAX_ITEMS,
  REGIA_MAX_PRS,
  REGIA_MAX_WORKERS_PER_BOT,
  REGIA_MAX_WORKERS_TOTAL,
  sanitizeRegiaPrUrl,
} from '@/utils/regiaDeck'

describe('regiaDeck v1/v2 契约兼容、硬封顶、主机分组与安全链接门禁', () => {
  afterEach(() => {
    delete window.waoOrcaBridge
  })

  it('100% 兼容 regia-deck-v1 快照并自动由 Worker 合成顶层 openPrs，返回非 Proxy 原始对象', () => {
    const v1Raw = {
      fetchedAt: 1_767_168_000_000,
      running: true,
      summary: { needsYou: 1, workingBots: 1, activeWorkers: 1, openPrs: 1 },
      bots: [
        { id: 'rd24', name: 'WAO-研发负责人', state: 'working', currentTask: '交付 v2', needsYouCount: 1, workerCount: 1 },
      ],
      workers: [
        {
          id: 'w1',
          botId: 'rd24',
          label: 'worker-pacu',
          state: 'running',
          branch: 'feat/regia-deck-v2',
          prNumber: 465,
          prUrl: 'https://github.com/wayuwadi/wao/pull/465',
        },
      ],
      items: [
        { uid: 'i1', number: 178, botId: 'rd24', botName: 'WAO-研发负责人', title: '确认方案', status: 'needs_you' },
      ],
    }

    const snap = normalizeRegiaSnapshot(v1Raw)
    expect(isProxy(snap)).toBe(false)
    expect(snap.bots).toHaveLength(1)
    expect(snap.workers).toHaveLength(1)
    expect(snap.openPrs).toHaveLength(1)
    expect(snap.openPrs?.[0]).toMatchObject({
      number: 465,
      url: 'https://github.com/wayuwadi/wao/pull/465',
      branch: 'feat/regia-deck-v2',
      botId: 'rd24',
      workerId: 'w1',
      state: 'OPEN',
    })

    const groups = groupRegiaBotsByHost(snap)
    expect(groups).toHaveLength(1)
    expect(groups[0]!.hostLabel).toBe('本机')
    expect(groups[0]!.bots[0]!.workers).toHaveLength(1)
  })

  it('完整解析 regia-deck-v2 扩展字段并按主机分组，严守 https:// 外链与硬上限裁剪', () => {
    const now = Date.now()
    const hugeBots = Array.from({ length: 30 }, (_, i) => ({
      id: `bot-${i}`,
      name: `Bot ${i}`,
      state: i === 0 ? 'needs_you' : 'working',
      environment: i % 2 === 0 ? 'local' : 'Home-Win32G',
      hostName: i % 2 === 0 ? '本机 MacBook Pro' : 'Home-Win32G',
      model: i % 2 === 0 ? 'gemini-4-neon' : 'claude-4-opus',
      updatedAt: now - 30_000,
      currentTask: 'a'.repeat(200),
      needsYouCount: i === 0 ? 1 : 0,
      workerCount: 8,
    }))
    const hugeWorkers = Array.from({ length: 60 }, (_, i) => ({
      id: `w-${i}`,
      botId: `bot-${i % 10}`,
      label: `worker-${i}`,
      state: 'running' as const,
      branch: `feat/b-${i}`,
      dispatchId: `ctx_${i}`,
      chatId: `chat_${i}`,
      worktree: `wt-${i}`,
      elapsedSec: 720,
      recentSummary: '正在跑测试',
      prNumber: 400 + i,
      prUrl: i === 0 ? 'javascript:alert(1)' : `https://github.com/wayuwadi/wao/pull/${400 + i}`,
    }))
    const hugeItems = Array.from({ length: 50 }, (_, i) => ({
      uid: `item-${i}`,
      number: i + 1,
      botId: 'bot-0',
      botName: 'Bot 0',
      title: `Item ${i}`,
      status: i === 0 ? 'needs_you' : 'in_progress',
    }))
    const hugeOpenPrs = Array.from({ length: 30 }, (_, i) => ({
      number: 500 + i,
      title: `PR ${i}`,
      url: i === 0 ? 'http://insecure.example.com/1' : `https://github.com/wayuwadi/wao/pull/${500 + i}`,
      repo: 'wayuwadi/wao',
      branch: `feat/p-${i}`,
      botId: 'bot-0',
      state: 'OPEN',
    }))

    const snap = normalizeRegiaSnapshot({
      fetchedAt: now,
      running: true,
      bots: hugeBots,
      workers: hugeWorkers,
      items: hugeItems,
      openPrs: hugeOpenPrs,
    })

    expect(snap.bots.length).toBe(REGIA_MAX_BOTS)
    expect(snap.workers.length).toBeLessThanOrEqual(REGIA_MAX_WORKERS_TOTAL)
    expect(snap.items.length).toBe(REGIA_MAX_ITEMS)
    expect(snap.openPrs!.length).toBe(REGIA_MAX_PRS)
    // 非 https 链接全部剔除
    expect(snap.openPrs!.every((pr) => pr.url.startsWith('https://'))).toBe(true)
    expect(sanitizeRegiaPrUrl('javascript:alert(1)')).toBeUndefined()
    expect(sanitizeRegiaPrUrl('http://github.com/a/b')).toBeUndefined()
    expect(sanitizeRegiaPrUrl('https://github.com/wayuwadi/wao/pull/465')).toBe(
      'https://github.com/wayuwadi/wao/pull/465',
    )

    // 单 Bot 下挂 Worker 不超过 6
    const byBot = new Map<string, number>()
    for (const w of snap.workers) {
      byBot.set(w.botId, (byBot.get(w.botId) ?? 0) + 1)
    }
    for (const count of byBot.values()) {
      expect(count).toBeLessThanOrEqual(REGIA_MAX_WORKERS_PER_BOT)
    }

    const groups = groupRegiaBotsByHost(snap)
    expect(groups.map((g) => g.hostLabel)).toEqual(['本机 MacBook Pro', 'Home-Win32G'])
    expect(formatRegiaModelShort('gemini-4-neon')).toBe('Neon')
    expect(formatRegiaModelShort('claude-4-opus')).toBe('Opus')
    expect(formatRegiaElapsed(720)).toBe('12m')
    expect(formatRegiaHostShort('', 'local')).toBe('本机')
    expect(formatRegiaHostShort('', 'Home-Win32G')).toBe('Home-Win32G')
  })

  it('openRegiaWorkerTarget 优先 openWorker，不支持时平滑回退 openBot', async () => {
    const openBot = vi.fn().mockResolvedValue(true)
    const openWorker = vi.fn().mockResolvedValue(true)
    window.waoOrcaBridge = {
      listBots: vi.fn(),
      send: vi.fn(),
      openBot,
      openWorker,
    }

    expect(
      await openRegiaWorkerTarget({
        botId: 'rd24',
        dispatchId: 'ctx_1',
        chatId: 'chat_1',
        worktree: 'pacu',
        environment: 'Home-Win32G',
      }),
    ).toBe(true)
    expect(openWorker).toHaveBeenCalledOnce()
    expect(openBot).not.toHaveBeenCalled()

    delete window.waoOrcaBridge.openWorker
    expect(
      await openRegiaWorkerTarget(
        {
          botId: 'rd24',
          chatId: 'chat_1',
        },
        'Home-Win32G',
      ),
    ).toBe(true)
    expect(openBot).toHaveBeenCalledWith({
      botId: 'rd24',
      chatId: 'chat_1',
      environment: 'Home-Win32G',
    })
  })

  it('纯浏览器中继适配保留主机名与节点在线态', () => {
    const snap = adaptOrcaNodesToRegiaSnapshot({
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
    } as never)
    expect(snap.running).toBe(true)
    expect(snap.bots[0]!.hostName).toBe('Home-Win32G')
  })
})
