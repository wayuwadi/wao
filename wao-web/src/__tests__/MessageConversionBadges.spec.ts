import { describe, expect, it, vi, afterEach } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import MessageConversionBadges from '@/components/chat/MessageConversionBadges.vue'
import { connectConversationEvents } from '@/api/conversationEvents'
import { http } from '@/api/http'
import {
  mergeConversionsWithOptimistic,
  reconcileOptimisticRecords,
  removeOptimisticRecords,
  upsertOptimisticRecords,
  type OptimisticConversionRecord,
} from '@/utils/chatOptimisticConversions'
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
    expect(chips[3]!.attributes('title')).toContain('执行失败')
    expect(chips[3]!.attributes('title')).toContain('TIMEOUT')

    const sfc = readFileSync(resolve(process.cwd(), 'src/components/chat/MessageConversionBadges.vue'), 'utf8')
    expect(sfc).toContain(".im-conv-rail > button.im-conv-chip[type='button']")
    expect(sfc).toContain(".im-conv-rail > button.im-conv-chip[type='button'].is-todo:hover")
    expect(sfc).toContain(".im-conv-rail > button.im-conv-chip[type='button'].is-task:hover")
    expect(sfc).toContain(".im-conv-rail > button.im-conv-chip[type='button'].is-note:hover")
    expect(sfc).toContain(".im-conv-rail > button.im-conv-chip[type='button'].is-orca:hover")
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
    expect(w3.text()).toContain('已排队 · Demo Bot')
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
      .mockRejectedValueOnce({ response: { status: 409, data: { message: '家中 Mac 已开始投递，无法撤回' } } })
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
    expect(document.body.textContent).toContain('家中 Mac 已开始投递，无法撤回')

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
})
