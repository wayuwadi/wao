import { describe, expect, it, vi, afterEach } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import MessageConversionBadges from '@/components/chat/MessageConversionBadges.vue'
import { connectConversationEvents } from '@/api/conversationEvents'
import * as im from '@/api/conversations'
import { http } from '@/api/http'
import { useConversations } from '@/stores/conversations'
import { useSessionStore } from '@/stores/session'
import {
  clearMigratedOptimisticBridge,
  hasMigratedOptimisticBridge,
  mergeConversionsWithOptimistic,
  optimisticConversionsStorageKey,
  reconcileOptimisticRecords,
  removeOptimisticRecords,
  saveOptimisticConversions,
  upsertOptimisticRecords,
  type OptimisticConversionRecord,
} from '@/utils/chatOptimisticConversions'
import { resolveOrcaJumpTarget } from '@/utils/chatOrcaHandoff'
import type { ChatConversionsBridgeRequest } from '@/utils/desktopHost'
import type { MessageConversion } from '@/api/conversations'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

function makeItem(overrides: Partial<MessageConversion> = {}): MessageConversion {
  return {
    id: 'c1',
    seq: 10,
    kind: 'todo',
    status: 'active',
    creatorId: 'wg',
    creatorName: '娃哥',
    mine: true,
    accessible: true,
    targetId: 't1',
    targetTitle: '补接口文档',
    targetStatus: '待办',
    targetRoute: '/todo?task=t1',
    createdAt: '2026-12-19T22:05:00',
    updatedAt: '2026-12-19T22:05:00',
    ...overrides,
  }
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('MessageConversionBadges', () => {
  it('单类型显示图标+2字短标，忽略 material 与未知类型', () => {
    const w = mount(MessageConversionBadges, {
      props: {
        items: [
          makeItem({ kind: 'todo' }),
          makeItem({ id: 'm1', kind: 'material' }),
          makeItem({ id: 'u1', kind: 'future_kind' }),
        ],
      },
    })
    const chips = w.findAll('.im-conv-chip')
    expect(chips).toHaveLength(1)
    expect(chips[0]!.text()).toContain('待办')
  })

  it('多类型并发仍完整展示图标+中文短标，同类型多条显示 ×N，按 todo→task→note→orca 排序且高优先级防重置', () => {
    const w = mount(MessageConversionBadges, {
      props: {
        items: [
          makeItem({ id: 'o1', kind: 'orca', status: 'failed', accessible: false, targetId: null, targetTitle: null, targetRoute: null, meta: { label: '修复构建', errorCode: 'TIMEOUT' } }),
          makeItem({ id: 'n1', kind: 'note', accessible: false, targetId: null, targetTitle: null, targetRoute: null }),
          makeItem({ id: 'n2', kind: 'note', creatorId: 'wd', creatorName: '娃弟', mine: false, accessible: false, targetId: null, targetTitle: null, targetRoute: null }),
          makeItem({ id: 'k1', kind: 'task', targetRoute: '/projects/p1?task=k1' }),
          makeItem({ id: 't1', kind: 'todo' }),
        ],
      },
    })
    const rail = w.get('.im-conv-rail')
    expect(rail.classes()).not.toContain('is-compact')
    const chips = w.findAll('.im-conv-chip')
    expect(chips.map((c) => c.classes().find((cls) => cls.startsWith('is-')))).toEqual([
      'is-todo',
      'is-task',
      'is-note',
      'is-orca',
    ])
    expect(chips.every((c) => c.attributes('type') === 'button' && !c.classes().includes('is-icon-only'))).toBe(true)
    expect(chips.map((c) => c.text())).toEqual(['待办', '任务', '小记×2', '失败'])
    expect(chips[3]!.classes()).toContain('is-failed')
    expect(chips[3]!.attributes('title')).toContain('失败')
    expect(chips[3]!.attributes('title')).toContain('TIMEOUT')

    const sfc = readFileSync(resolve(process.cwd(), 'src/components/chat/MessageConversionBadges.vue'), 'utf8')
    expect(sfc).toContain(".im-conv-rail > button.im-conv-chip[type='button']")
    expect(sfc).toContain(".im-conv-rail > button.im-conv-chip[type='button'].is-todo:hover")
    expect(sfc).toContain(".im-conv-rail > button.im-conv-chip[type='button'].is-task:hover")
    expect(sfc).toContain(".im-conv-rail > button.im-conv-chip[type='button'].is-note:hover")
    expect(sfc).toContain(".im-conv-rail > button.im-conv-chip[type='button'].is-orca:hover")
    expect(sfc).toContain(".im-conv-rail > button.im-conv-chip[type='button'].is-orca.is-queued")
    expect(sfc).toContain(".im-conv-rail > button.im-conv-chip[type='button'].is-orca.is-delivered")
    expect(sfc).toContain(".im-conv-rail > button.im-conv-chip[type='button'].is-orca.is-running")
    expect(sfc).toContain(".im-conv-rail > button.im-conv-chip[type='button'].is-orca.is-needs-you")
    expect(sfc).toContain(".im-conv-rail > button.im-conv-chip[type='button'].is-orca.is-done")
    expect(sfc).toContain(".im-conv-rail > button.im-conv-chip[type='button'].is-orca.is-failed")
    // 高基数列表性能红线：禁止 backdrop-filter / will-change / translateZ(0) / @keyframes / v-html
    expect(sfc).not.toMatch(/backdrop-filter|will-change|translateZ\s*\(|@keyframes|v-html/i)
  })

  it('有权限单条直接 emit open，无权限与 Orca 仅展开只读明细绝不删除', async () => {
    const openable = makeItem({ kind: 'task', targetTitle: '联调任务', targetRoute: '/projects/p1?task=t1' })
    const w1 = mount(MessageConversionBadges, { props: { items: [openable] } })
    await w1.get('.im-conv-chip').trigger('click')
    expect(w1.emitted('open')).toEqual([[openable]])
    expect(w1.findAll('.im-conv-chip')).toHaveLength(1)

    const restricted = makeItem({
      kind: 'note',
      creatorName: '娃哥',
      mine: false,
      accessible: false,
      targetId: null,
      targetTitle: null,
      targetRoute: null,
    })
    const w2 = mount(MessageConversionBadges, { props: { items: [restricted] } })
    const chip = w2.get('.im-conv-chip')
    expect(chip.attributes('title')).toBe('由 娃哥 转为私密小记 · 仅本人可见')
    await chip.trigger('click')
    expect(w2.emitted('open')).toBeUndefined()
    expect(w2.text()).toContain('由 娃哥 转为私密小记 · 仅本人可见')
    expect(w2.findAll('.im-conv-chip')).toHaveLength(1)

    const orcaItem = makeItem({
      id: 'o1',
      kind: 'orca',
      status: 'queued',
      accessible: false,
      targetId: null,
      targetTitle: null,
      targetRoute: null,
      meta: { label: 'Demo Bot' },
    })
    const w3 = mount(MessageConversionBadges, { props: { items: [orcaItem] } })
    await w3.get('.im-conv-chip').trigger('click')
    expect(w3.emitted('open')).toBeUndefined()
    expect(w3.text()).toContain('排队中')
    expect(w3.text()).toContain('Demo Bot')
    expect(w3.text()).not.toContain('已转给 Orca：')
    expect(w3.findAll('.im-conv-chip')).toHaveLength(1)
  })

  it('传入 roomId 时展示 failed/expired 私有错误详情，并支持取消排队及处理 409 冲突', async () => {
    const queuedDispatch = {
      id: 'd-queued',
      targetNodeId: 'mac_1',
      claimedNodeId: null,
      botId: 'b1',
      botName: 'Demo Bot',
      mode: 'home',
      roomId: 'r1',
      seqs: [10],
      includeQuotes: true,
      status: 'queued',
      createdAt: '2026-12-19T22:00:00',
      updatedAt: '2026-12-19T22:00:00',
      expiresAt: '2026-12-20T10:00:00',
    }
    const expiredDispatch = {
      ...queuedDispatch,
      id: 'd-expired',
      seqs: [11],
      status: 'expired',
      errorCode: 'EXPIRED',
      errorMessage: '超过 12 小时未认领，已自动过期',
    }
    const getSpy = vi.spyOn(http, 'get').mockResolvedValue({ data: { code: 0, data: [queuedDispatch, expiredDispatch] } })
    const postSpy = vi
      .spyOn(http, 'post')
      .mockRejectedValueOnce({ response: { status: 409, data: { message: '执行节点已开始投递，无法撤回' } } })
      .mockResolvedValueOnce({ data: { code: 0, data: { ...queuedDispatch, status: 'cancelled' } } })

    const wQueued = mount(MessageConversionBadges, {
      attachTo: document.body,
      props: {
        roomId: 'r1',
        items: [
          makeItem({
            id: 'o-q',
            seq: 10,
            kind: 'orca',
            status: 'queued',
            accessible: false,
            targetId: null,
            targetTitle: null,
            targetRoute: null,
            meta: { label: 'Demo Bot' },
          }),
        ],
      },
    })
    await wQueued.get('.im-conv-chip').trigger('click')
    await flushPromises()
    expect(getSpy).toHaveBeenCalledWith('/api/orca/dispatches', { params: { roomId: 'r1', limit: 20 } })
    const cancelBtn = Array.from(document.body.querySelectorAll<HTMLButtonElement>('button')).find((b) =>
      b.textContent?.includes('取消排队'),
    )!
    expect(cancelBtn).toBeTruthy()
    cancelBtn.click()
    await flushPromises()
    expect(document.body.textContent).toContain('执行节点已开始投递，无法撤回')

    cancelBtn.click()
    await flushPromises()
    expect(postSpy).toHaveBeenNthCalledWith(2, '/api/orca/dispatches/d-queued/cancel')
    expect(wQueued.emitted('cancelled')).toEqual([[[10]]])
    wQueued.unmount()

    const wExpired = mount(MessageConversionBadges, {
      attachTo: document.body,
      props: {
        roomId: 'r1',
        items: [
          makeItem({
            id: 'o-e',
            seq: 11,
            kind: 'orca',
            status: 'failed',
            accessible: false,
            targetId: null,
            targetTitle: null,
            targetRoute: null,
            meta: { label: 'Demo Bot', errorCode: 'EXPIRED' },
          }),
        ],
      },
    })
    await wExpired.get('.im-conv-chip').trigger('click')
    await flushPromises()
    expect(document.body.textContent).toContain('超过 12 小时未认领，已自动过期')
    wExpired.unmount()
    document.body.replaceChildren()
  })

  it('Mac 桌面端任意状态 Orca 胶囊均展开 Popover 展示回执并保留打开 Orca 按钮；非本人与浏览器端优雅降级', async () => {
    const mineOrca1 = makeItem({
      id: 'o-mine-1',
      seq: 20,
      kind: 'orca',
      status: 'done',
      mine: true,
      accessible: false,
      targetId: null,
      targetTitle: null,
      targetRoute: null,
      meta: { label: 'WAO负责人', summary: 'PR #360 已合入并验收通过', doneAt: '2026-12-29T22:38:00+08:00' },
    })
    const mineOrca2 = makeItem({
      id: 'o-mine-2',
      seq: 20,
      kind: 'orca',
      status: 'delivered',
      mine: true,
      accessible: false,
      targetId: null,
      targetTitle: null,
      targetRoute: null,
      meta: { label: '娃弟' },
    })
    const peerOrca = makeItem({
      id: 'o-peer-1',
      seq: 20,
      kind: 'orca',
      status: 'done',
      creatorId: 'wd',
      creatorName: '娃弟',
      mine: false,
      accessible: false,
      targetId: null,
      targetTitle: null,
      targetRoute: null,
      meta: { label: 'task-helper', doneAt: '2026-12-29T22:38:00+08:00' },
    })

    // 1. Web 浏览器端（无 waoOrcaBridge）：点击单条本人 Orca 展开 Popover，展示脱敏摘要与完成时间并提示 Mac 直达
    delete window.waoOrcaBridge
    const wWeb = mount(MessageConversionBadges, { attachTo: document.body, props: { roomId: 'r1', items: [mineOrca1] } })
    expect(wWeb.get('.im-conv-chip').text()).toBe('已完成')
    expect(wWeb.get('.im-conv-chip').classes()).toContain('is-done')
    await wWeb.get('.im-conv-chip').trigger('click')
    expect(wWeb.emitted('open')).toBeUndefined()
    expect(document.body.textContent).toContain('WAO负责人')
    expect(document.body.textContent).toContain('PR #360 已合入并验收通过')
    expect(document.body.textContent).toContain('请在 Mac 客户端点击直达 Orca')
    expect(document.body.textContent).not.toContain('标记已完成')
    wWeb.unmount()
    document.body.replaceChildren()

    // 2. Mac 桌面端（存在 waoOrcaBridge）：单条本人已完成 Orca 点击展开 Popover，点击「打开 Orca」触发 open
    vi.stubGlobal('waoOrcaBridge', {
      listBots: vi.fn(),
      send: vi.fn(),
      openBot: vi.fn().mockResolvedValue(true),
    })
    const wSingle = mount(MessageConversionBadges, { attachTo: document.body, props: { roomId: 'r1', items: [mineOrca1] } })
    await wSingle.get('.im-conv-chip').trigger('click')
    expect(wSingle.emitted('open')).toBeUndefined()
    expect(document.body.textContent).toContain('PR #360 已合入并验收通过')
    const openBtn = Array.from(document.body.querySelectorAll<HTMLButtonElement>('button')).find((b) =>
      b.textContent?.includes('打开 Orca ↗'),
    )!
    expect(openBtn).toBeTruthy()
    expect(openBtn.className).toContain('primary')
    openBtn.click()
    await flushPromises()
    expect(wSingle.emitted('open')).toEqual([[mineOrca1]])
    wSingle.unmount()
    document.body.replaceChildren()

    // 3. Mac 桌面端多条 Orca（×2）：按优先级 delivered > done 取最高关注态，点击打开 Popover 每条均有「打开 Orca ↗」主按钮
    const wMulti = mount(MessageConversionBadges, {
      attachTo: document.body,
      props: { roomId: 'r1', items: [mineOrca1, mineOrca2] },
    })
    expect(wMulti.get('.im-conv-chip').text()).toBe('已送达×2')
    await wMulti.get('.im-conv-chip').trigger('click')
    expect(wMulti.emitted('open')).toBeUndefined()
    const openBtns = Array.from(document.body.querySelectorAll<HTMLButtonElement>('button')).filter((b) =>
      b.textContent?.includes('打开 Orca ↗'),
    )
    expect(openBtns).toHaveLength(2)
    openBtns[1]!.click()
    await flushPromises()
    expect(wMulti.emitted('open')).toEqual([[mineOrca2]])
    wMulti.unmount()
    document.body.replaceChildren()

    // 4. Mac 桌面端非本人 Orca（V247 脱敏视角）：绝不展示摘要区、打开 Orca、⋯兜底菜单或标记已完成按钮
    const wPeer = mount(MessageConversionBadges, { attachTo: document.body, props: { roomId: 'r1', items: [peerOrca] } })
    expect(wPeer.get('.im-conv-chip').text()).toBe('已完成')
    await wPeer.get('.im-conv-chip').trigger('click')
    expect(wPeer.emitted('open')).toBeUndefined()
    expect(document.body.querySelector('.im-conv-pop-summary')).toBeNull()
    expect(document.body.querySelector('.im-conv-more-btn')).toBeNull()
    expect(document.body.textContent).toContain('由 娃弟 转交')
    expect(document.body.textContent).not.toContain('打开 Orca')
    expect(document.body.textContent).not.toContain('标记已完成')
    expect(document.body.textContent).not.toContain('请在 Mac 客户端点击直达 Orca')
    wPeer.unmount()
    document.body.replaceChildren()
  })

  it('6 态单一前缀胶囊、打开 Orca ↗ 主位与 ⋯ 兜底手动标记已完成（autoNotify=false, source=manual）', async () => {
    // 1. 6 态全覆盖（单条不加缀，且每态严格单一前缀：仅 needs_you 为圆点，running 为单一 ⚡ 无双前缀）
    const stateCases: Array<{ status: string; label: string; cls: string; hasDot: boolean; hasIcon: boolean }> = [
      { status: 'queued', label: '排队中', cls: 'is-queued', hasDot: false, hasIcon: true },
      { status: 'delivered', label: '已送达', cls: 'is-delivered', hasDot: false, hasIcon: true },
      { status: 'succeeded', label: '已送达', cls: 'is-delivered', hasDot: false, hasIcon: true },
      { status: 'running', label: '执行中', cls: 'is-running', hasDot: false, hasIcon: true },
      { status: 'needs_you', label: '待拍板', cls: 'is-needs-you', hasDot: true, hasIcon: false },
      { status: 'done', label: '已完成', cls: 'is-done', hasDot: false, hasIcon: true },
      { status: 'failed', label: '失败', cls: 'is-failed', hasDot: false, hasIcon: true },
    ]
    for (const tc of stateCases) {
      const w = mount(MessageConversionBadges, {
        props: {
          roomId: 'r1',
          items: [
            makeItem({
              id: `o-${tc.status}`,
              kind: 'orca',
              status: tc.status,
              mine: true,
              accessible: false,
              targetId: null,
              targetTitle: null,
              targetRoute: null,
              meta: { label: '研发Bot' },
            }),
          ],
        },
      })
      const chip = w.get('.im-conv-chip')
      expect(chip.text()).toBe(tc.label)
      expect(chip.classes()).toContain('is-orca')
      expect(chip.classes()).toContain(tc.cls)
      expect(chip.find('.im-conv-dot').exists()).toBe(tc.hasDot)
      expect(chip.find('i').exists()).toBe(tc.hasIcon)
      expect(chip.find('.im-conv-batch').exists()).toBe(false)
      w.unmount()
    }

    // 2. 多条合并转交（batchCount = 3）尾部轻附 ·3条，并在浮层展示「合并转交 3 条消息（#6314–#6316）」与目标主机，
    //    主按钮不再是「标记已完成」，手动标完成收纳于 ⋯ 次级菜单且显式传 autoNotify: false, source: 'manual'
    const batchNeedsItem = makeItem({
      id: 'o-batch-needs',
      seq: 6314,
      kind: 'orca',
      status: 'needs_you',
      mine: true,
      accessible: false,
      targetId: null,
      targetTitle: null,
      targetRoute: null,
      meta: {
        label: '产品经理',
        summary: '方案 A/B 等老板拍板',
        environment: 'Home-Win32G',
        batchCount: 3,
        sourceSeqs: [6314, 6315, 6316],
      } as unknown as MessageConversion['meta'],
    })
    let resolvePost: ((val: unknown) => void) | null = null
    const postSpy = vi
      .spyOn(http, 'post')
      .mockRejectedValueOnce({ response: { status: 409, data: { message: '该派发已取消，无法写入回执' } } })
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolvePost = resolve
          }),
      )

    const wNeeds = mount(MessageConversionBadges, {
      attachTo: document.body,
      props: { roomId: 'r1', items: [batchNeedsItem] },
    })
    const needsChip = wNeeds.get('.im-conv-chip')
    expect(needsChip.text()).toBe('待拍板 ·3条')
    expect(needsChip.classes()).toContain('is-needs-you')
    expect(needsChip.find('.im-conv-dot').exists()).toBe(true)

    await needsChip.trigger('click')
    expect(document.body.textContent).toContain('目标主机：Home-Win32G')
    expect(document.body.textContent).toContain('合并转交 3 条消息（#6314–#6316）')
    expect(document.body.textContent).toContain('方案 A/B 等老板拍板')
    expect(document.body.textContent).not.toContain('已转给 Orca：')
    expect(document.body.textContent).not.toContain('自动同步')
    // 默认展开浮层时，不展示蓝色主按钮「标记已完成」，手动项藏在 ⋯ 菜单内
    expect(document.body.querySelector('.im-conv-fallback-menu')).toBeNull()
    const moreBtn = document.body.querySelector<HTMLButtonElement>('.im-conv-more-btn')!
    expect(moreBtn).toBeTruthy()
    moreBtn.click()
    await flushPromises()
    const markBtn = document.body.querySelector<HTMLButtonElement>('.im-conv-fallback-item')!
    expect(markBtn).toBeTruthy()
    expect(markBtn.textContent).toContain('手动标记已完成')

    // 首次点击失败给出清晰提示
    markBtn.click()
    await flushPromises()
    expect(document.body.textContent).toContain('该派发已取消，无法写入回执')

    // 再次展开 ⋯ 菜单点击提交并防连点（仅触发 1 次 POST，显式传 autoNotify: false, source: 'manual'）
    moreBtn.click()
    await flushPromises()
    const markBtn2 = document.body.querySelector<HTMLButtonElement>('.im-conv-fallback-item')!
    markBtn2.click()
    expect(postSpy).toHaveBeenCalledTimes(2)
    expect(postSpy).toHaveBeenLastCalledWith(
      '/api/conversations/r1/messages/6314/conversions/o-batch-needs/receipt',
      { status: 'done', autoNotify: false, source: 'manual' },
    )
    const updatedItem = {
      ...batchNeedsItem,
      status: 'done',
      meta: {
        label: '产品经理',
        doneAt: '2026-12-29T22:40:00+08:00',
        batchCount: 3,
        sourceSeqs: [6314, 6315, 6316],
      } as unknown as MessageConversion['meta'],
    }
    resolvePost!({ data: { code: 0, data: updatedItem } })
    await flushPromises()
    expect(wNeeds.emitted('receipt')).toEqual([[updatedItem]])

    // 3. 原地响应 props 更新为 done -> 同一胶囊原地跃迁为柔绿「已完成 ·3条」
    await wNeeds.setProps({ items: [updatedItem] })
    const doneChip = wNeeds.get('.im-conv-chip')
    expect(doneChip.text()).toBe('已完成 ·3条')
    expect(doneChip.classes()).toContain('is-done')
    expect(doneChip.classes()).not.toContain('is-needs-you')
    wNeeds.unmount()
    document.body.replaceChildren()

    // 4. 同一条消息多次转交按优先级 needs_you > failed > running > queued > delivered > done 取最高关注态并轻附 ×M
    const wPriority = mount(MessageConversionBadges, {
      props: {
        roomId: 'r1',
        items: [
          makeItem({ id: 'p-done', kind: 'orca', status: 'done', meta: { label: 'BotA' } }),
          makeItem({ id: 'p-needs', kind: 'orca', status: 'needs_you', meta: { label: 'BotB' } }),
          makeItem({ id: 'p-fail', kind: 'orca', status: 'failed', meta: { label: 'BotC' } }),
        ],
      },
    })
    expect(wPriority.get('.im-conv-chip').text()).toBe('待拍板×3')
    expect(wPriority.get('.im-conv-chip').classes()).toContain('is-needs-you')
    wPriority.unmount()
  })

  it('resolveOrcaJumpTarget 正确匹配本机记录与多 Bot 回退并严守 mine 权限', () => {
    const base = makeItem({
      kind: 'orca',
      mine: true,
      targetId: null,
      meta: { label: 'WAO负责人' },
    })
    expect(
      resolveOrcaJumpTarget(base, {
        botId: 'bot-wao',
        botName: 'WAO负责人',
        chatId: 'chat-1',
        mode: 'home',
        sentAt: 1000,
      }),
    ).toEqual({
      botId: 'bot-wao',
      botName: 'WAO负责人',
      chatId: 'chat-1',
    })

    // 同一消息发过两个不同 Bot，本机只留了后者：点前者时按 label 回退，不串用后者的 botId/chatId
    expect(
      resolveOrcaJumpTarget(base, {
        botId: 'bot-other',
        botName: '娃弟',
        chatId: 'chat-other',
        mode: 'home',
        sentAt: 2000,
      }),
    ).toEqual({
      botName: 'WAO负责人',
    })

    // 非本人记录一律返回 null
    expect(resolveOrcaJumpTarget({ ...base, mine: false })).toBeNull()

    // 无具体 Bot 信息且无本机记录返回 null
    expect(resolveOrcaJumpTarget({ ...base, meta: { label: 'Orca' } })).toBeNull()
  })
})

describe('chatOptimisticConversions 乐观合并与去重', () => {
  const baseTodo: OptimisticConversionRecord = {
    roomId: 'r1',
    joinedSeq: 0,
    seq: 10,
    kind: 'todo',
    targetId: 't1',
    creatorId: 'wg',
    creatorName: '娃哥',
    status: 'active',
    targetTitle: '纯图待办',
    targetStatus: '待办',
    targetRoute: '/todo?task=t1',
    createdAt: '2026-12-19T23:00:00.000Z',
    pendingSync: true,
  }
  const baseOrca: OptimisticConversionRecord = {
    roomId: 'r1',
    joinedSeq: 0,
    seq: 10,
    kind: 'orca',
    targetId: 'wao_abc',
    creatorId: 'wg',
    creatorName: '娃哥',
    status: 'queued',
    meta: { label: 'Demo Bot' },
    createdAt: '2026-12-19T23:01:00.000Z',
    pendingSync: true,
  }

  it('服务端未返回时保活乐观项，返回后按 targetId（含 todo→task）与 Orca 1-to-1 label 自动收敛不重复', () => {
    const records = upsertOptimisticRecords([], [baseTodo, baseOrca])
    expect(mergeConversionsWithOptimistic('r1', 0, [], records)).toHaveLength(2)

    const serverConfirmed = [
      makeItem({ id: 'srv-task', seq: 10, kind: 'task', targetId: 't1', targetRoute: '/projects/p1?task=t1' }),
      makeItem({ id: 'srv-orca', seq: 10, kind: 'orca', status: 'running', mine: true, accessible: false, targetId: null, targetTitle: null, targetRoute: null, meta: { label: 'Demo Bot' } }),
    ]
    const merged = mergeConversionsWithOptimistic('r1', 0, serverConfirmed, records)
    expect(merged).toHaveLength(2)
    expect(merged.map((m) => m.id)).toEqual(['srv-task', 'srv-orca'])

    expect(reconcileOptimisticRecords(records, 'r1', 0, serverConfirmed)).toEqual([])
    expect(removeOptimisticRecords(records, { roomId: 'r1', joinedSeq: 0, seqs: [10] })).toEqual([])
  })
})

describe('connectConversationEvents', () => {
  it('按房间 150ms 防抖合并同一房间多个 seq', () => {
    vi.useFakeTimers()
    const listeners = new Map<string, (e: Event) => void>()
    const close = vi.fn()
    vi.stubGlobal(
      'EventSource',
      class {
        addEventListener(name: string, handler: (e: Event) => void) {
          listeners.set(name, handler)
        }
        close = close
      },
    )
    const onBatch = vi.fn()
    const stop = connectConversationEvents(onBatch)
    const handler = listeners.get('conversion_changed')!
    handler({ data: JSON.stringify({ roomId: 'r1', seq: 5 }) } as MessageEvent)
    handler({ data: JSON.stringify({ roomId: 'r1', seqs: [2, 5, 8] }) } as MessageEvent)
    expect(onBatch).not.toHaveBeenCalled()
    vi.advanceTimersByTime(160)
    expect(onBatch).toHaveBeenCalledTimes(1)
    expect(onBatch).toHaveBeenCalledWith({ roomId: 'r1', seqs: [2, 5, 8] })
    stop()
    expect(close).toHaveBeenCalledTimes(1)
  })

  it.each(['tauri:', 'wao:', 'waochat:'])('原生聊天协议 %s 跳过 SSE 避免阻塞响应体', (protocol) => {
    vi.stubGlobal('location', { protocol, origin: 'null' })
    const eventSource = vi.fn()
    vi.stubGlobal('EventSource', eventSource)
    const stop = connectConversationEvents(vi.fn())
    expect(eventSource).not.toHaveBeenCalled()
    stop()
  })

  it('仅在 SSE 重连后的 ready 事件触发 onReconnect（首次 ready 不触发）', () => {
    const listeners = new Map<string, (e: Event) => void>()
    const removeEventListener = vi.fn((name: string) => listeners.delete(name))
    const close = vi.fn()
    vi.stubGlobal(
      'EventSource',
      class {
        addEventListener(name: string, handler: (e: Event) => void) {
          listeners.set(name, handler)
        }
        removeEventListener = removeEventListener
        close = close
      },
    )
    const onReconnect = vi.fn()
    const stop = connectConversationEvents(vi.fn(), onReconnect)
    const onReady = listeners.get('ready')!
    onReady(new Event('ready'))
    expect(onReconnect).not.toHaveBeenCalled()
    onReady(new Event('ready'))
    expect(onReconnect).toHaveBeenCalledTimes(1)
    stop()
    expect(removeEventListener).toHaveBeenCalledWith('ready', onReady)
    expect(close).toHaveBeenCalledTimes(1)
  })

  it('成员 B 查看成员 A 创建的 orca / 私有 todo / 私有与共享 task / 私有 note 均正常渲染并保持隐私裁剪', async () => {
    const peerItems: MessageConversion[] = [
      makeItem({
        id: 'peer-todo',
        kind: 'todo',
        creatorId: 'wd',
        creatorName: '娃弟',
        mine: false,
        accessible: false,
        targetId: null,
        targetTitle: null,
        targetStatus: null,
        targetRoute: null,
      }),
      makeItem({
        id: 'peer-task-priv',
        kind: 'task',
        creatorId: 'wd',
        creatorName: '娃弟',
        mine: false,
        accessible: false,
        targetId: null,
        targetTitle: null,
        targetStatus: null,
        targetRoute: null,
      }),
      makeItem({
        id: 'peer-task-shared',
        kind: 'task',
        creatorId: 'wd',
        creatorName: '娃弟',
        mine: false,
        accessible: true,
        targetId: 't-shared',
        targetTitle: '共享项目任务',
        targetStatus: '进行中',
        targetRoute: '/projects/p1?task=t-shared',
      }),
      makeItem({
        id: 'peer-note',
        kind: 'note',
        creatorId: 'wd',
        creatorName: '娃弟',
        mine: false,
        accessible: false,
        targetId: null,
        targetTitle: null,
        targetStatus: null,
        targetRoute: null,
      }),
      makeItem({
        id: 'peer-orca',
        kind: 'orca',
        status: 'succeeded',
        creatorId: 'wd',
        creatorName: '娃弟',
        mine: false,
        accessible: false,
        targetId: null,
        targetTitle: null,
        targetStatus: null,
        targetRoute: null,
        meta: { label: 'task-helper' },
      }),
    ]
    const w = mount(MessageConversionBadges, { attachTo: document.body, props: { items: peerItems } })
    const chips = w.findAll('.im-conv-chip')
    expect(chips.map((c) => c.text())).toEqual(['待办', '任务×2', '小记', '已送达'])
    expect(chips[0]!.attributes('title')).toBe('由 娃弟 转为个人待办 · 仅本人可见')
    expect(chips[2]!.attributes('title')).toBe('由 娃弟 转为私密小记 · 仅本人可见')
    expect(chips[3]!.attributes('title')).toContain('娃弟 已转给 Orca：已送达 · task-helper')

    // 点击私有 todo 和 orca 不触发 open，且展开明细无私有正文或取消按钮
    await chips[0]!.trigger('click')
    expect(w.emitted('open')).toBeUndefined()
    expect(document.body.textContent).toContain('由 娃弟 转为个人待办 · 仅本人可见')
    await chips[3]!.trigger('click')
    expect(w.emitted('open')).toBeUndefined()
    expect(document.body.textContent).toContain('task-helper')
    expect(document.body.textContent).not.toContain('取消排队')

    // 点击 task 分组明细，只有共享项目任务可点开 emit open，私有项目任务保持脱敏不可点开
    await chips[1]!.trigger('click')
    const links = Array.from(document.body.querySelectorAll<HTMLButtonElement>('.im-conv-pop-item.is-link'))
    expect(links).toHaveLength(1)
    expect(links[0]!.textContent).toContain('共享项目任务')
    links[0]!.click()
    await flushPromises()
    expect(w.emitted('open')).toEqual([[peerItems[2]]])
    w.unmount()
    document.body.replaceChildren()
  })
})

describe('跨窗口转存标识双向同步与分片刷新', () => {
  afterEach(() => {
    delete window.waoChatConversions
    localStorage.clear()
    im.clearConversationEtags()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('桥接 vault 同步支持一次性 seed 迁移、跨窗 upsert/remove 且撤销后不复活', async () => {
    setActivePinia(createPinia())
    const scope = JSON.stringify(['acc-cw', 'wg'])
    clearMigratedOptimisticBridge(scope)

    // 预置旧版单源 localStorage 记录，模拟升级后首次迁移
    const legacySeed: OptimisticConversionRecord = {
      roomId: 'r1',
      joinedSeq: 0,
      seq: 3250,
      kind: 'todo',
      targetId: 'legacy_t1',
      creatorId: 'wg',
      creatorName: '娃哥',
      status: 'active',
      targetTitle: '旧待办',
      targetStatus: '待办',
      targetRoute: '/todo?task=legacy_t1',
      createdAt: '2026-12-20T12:00:00.000Z',
      pendingSync: true,
    }
    saveOptimisticConversions(scope, [legacySeed])

    let vaultRecords: OptimisticConversionRecord[] = []
    const calls: ChatConversionsBridgeRequest[] = []
    window.waoChatConversions = vi.fn(async (req: ChatConversionsBridgeRequest) => {
      calls.push(req)
      if (req.op === 'sync') {
        if (req.seed?.length) {
          const existing = new Set(vaultRecords.map((r) => `${r.roomId}:${r.joinedSeq}:${r.seq}:${r.kind}:${r.targetId}`))
          for (const rec of req.seed) {
            const key = `${rec.roomId}:${rec.joinedSeq}:${rec.seq}:${rec.kind}:${rec.targetId}`
            if (!existing.has(key)) {
              existing.add(key)
              vaultRecords.push(rec)
            }
          }
        }
        return [...vaultRecords]
      }
      if (req.op === 'upsert' && req.records?.length) {
        vaultRecords = upsertOptimisticRecords(vaultRecords, req.records)
        return [...vaultRecords]
      }
      if (req.op === 'remove') {
        vaultRecords = removeOptimisticRecords(vaultRecords, {
          roomId: req.roomId || '',
          joinedSeq: req.joinedSeq,
          seqs: req.seqs,
          kind: req.kind,
          targetId: req.targetId,
        })
        return [...vaultRecords]
      }
      if (req.op === 'clear') {
        vaultRecords = []
        return []
      }
      return true
    })

    const session = useSessionStore()
    session.accept({
      accountId: 'acc-cw',
      member: { id: 'wg', name: '娃哥', initial: '哥', role: '管理员', color: '#4358d6' },
      identities: [],
      createdAt: '',
    })
    const store = useConversations()
    await flushPromises()

    expect(hasMigratedOptimisticBridge(scope)).toBe(true)
    expect(calls[0]?.op).toBe('sync')
    expect(calls[0]?.seed).toHaveLength(1)
    expect(store.effectiveConversionsFor('r1', 0, []).map((c) => c.targetId)).toContain('legacy_t1')

    // 模拟独立聊天窗写入 orca 乐观记录，主窗收到 wao-chat-conversions-changed 后同步
    const orcaFromOtherWindow: OptimisticConversionRecord = {
      roomId: 'r1',
      joinedSeq: 0,
      seq: 3251,
      kind: 'orca',
      targetId: 'wao_3251',
      creatorId: 'wg',
      creatorName: '娃哥',
      status: 'succeeded',
      meta: { label: 'Demo Bot' },
      createdAt: '2026-12-20T13:25:00.000Z',
      pendingSync: true,
    }
    vaultRecords = upsertOptimisticRecords(vaultRecords, [orcaFromOtherWindow])
    window.dispatchEvent(new CustomEvent('wao-chat-conversions-changed', { detail: { roomId: 'r1', seqs: [] } }))
    await flushPromises()

    const merged = store.effectiveConversionsFor('r1', 0, [])
    expect(merged.some((item) => item.seq === 3251 && item.kind === 'orca')).toBe(true)

    // 后续 sync 不再携带 seed，避免已删除记录复活
    vaultRecords = removeOptimisticRecords(vaultRecords, {
      roomId: 'r1',
      joinedSeq: 0,
      seqs: [3250],
      kind: 'todo',
      targetId: 'legacy_t1',
    })
    saveOptimisticConversions(scope, [legacySeed])
    await store.syncOptimisticConversionsFromBridge(true)
    await flushPromises()
    const afterSync = store.effectiveConversionsFor('r1', 0, [])
    expect(afterSync.some((item) => item.seq === 3250)).toBe(false)
    expect(afterSync.some((item) => item.seq === 3251 && item.kind === 'orca')).toBe(true)

    // 服务端确认时 reconcileOptimisticWithServer 触发 notify: false 的静默 remove，避免跨窗乒乓
    store.reconcileOptimisticWithServer('r1', 0, [
      makeItem({
        id: 'srv-orca-3251',
        seq: 3251,
        kind: 'orca',
        status: 'succeeded',
        creatorId: 'wg',
        mine: true,
        accessible: false,
        targetId: null,
        targetTitle: null,
        targetRoute: null,
        meta: { label: 'Demo Bot' },
      }),
    ])
    await flushPromises()
    expect(calls.some((req) => req.op === 'remove' && req.notify === false && req.seqs?.[0] === 3251)).toBe(true)
  })

  it('refreshRoomConversions 按 60 条分片请求，且支持同源 storage 广播同步', async () => {
    setActivePinia(createPinia())
    const scope = JSON.stringify(['acc-chunk', 'wg'])
    const fetchSpy = vi.spyOn(im, 'fetchConversions').mockResolvedValue([])
    const session = useSessionStore()
    session.accept({
      accountId: 'acc-chunk',
      member: { id: 'wg', name: '娃哥', initial: '哥', role: '管理员', color: '#4358d6' },
      identities: [],
      createdAt: '',
    })
    const store = useConversations()
    await flushPromises()

    const seqs = Array.from({ length: 125 }, (_, i) => i + 1)
    const ok = await store.refreshRoomConversions('r1', seqs)
    expect(ok).toBe(true)
    expect(fetchSpy).toHaveBeenCalledTimes(3)
    expect(fetchSpy.mock.calls[0]?.[1]).toHaveLength(60)
    expect(fetchSpy.mock.calls[1]?.[1]).toHaveLength(60)
    expect(fetchSpy.mock.calls[2]?.[1]).toHaveLength(5)

    // 浏览器同源 storage 事件同步乐观层
    const fromTab: OptimisticConversionRecord = {
      roomId: 'r1',
      joinedSeq: 0,
      seq: 88,
      kind: 'note',
      targetId: 'note_88',
      creatorId: 'wg',
      creatorName: '娃哥',
      status: 'active',
      targetTitle: '同源同步小记',
      targetRoute: '/notes?note=note_88',
      createdAt: '2026-12-20T13:26:00.000Z',
      pendingSync: true,
    }
    localStorage.setItem(optimisticConversionsStorageKey(scope), JSON.stringify([fromTab]))
    window.dispatchEvent(new StorageEvent('storage', { key: optimisticConversionsStorageKey(scope) }))
    await flushPromises()
    expect(store.effectiveConversionsFor('r1', 0, []).some((item) => item.seq === 88 && item.kind === 'note')).toBe(true)

    // 浏览器同源信号广播触发指定 seq 刷新并更新 conversionRefreshHint
    fetchSpy.mockClear()
    fetchSpy.mockResolvedValueOnce([
      makeItem({ id: 'srv-note-88', seq: 88, kind: 'note', targetId: 'note_88', targetRoute: '/notes?note=note_88' }),
    ])
    const sigKey = 'wao.im.convSignal.v1.' + scope
    const payload = JSON.stringify({ roomId: 'r1', seqs: [88], nonce: 'n1' })
    localStorage.setItem(sigKey, payload)
    window.dispatchEvent(new StorageEvent('storage', { key: sigKey, newValue: payload }))
    await flushPromises()
    expect(fetchSpy).toHaveBeenCalledWith('r1', [88])
    expect(store.conversionRefreshHint?.roomId).toBe('r1')
    expect(store.conversionRefreshHint?.seqs).toEqual([88])
  })
})
