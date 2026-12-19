import { describe, expect, it, vi, afterEach } from 'vitest'
import { mount } from '@vue/test-utils'
import MessageConversionBadges from '@/components/chat/MessageConversionBadges.vue'
import { connectConversationEvents } from '@/api/conversationEvents'
import { chatToolPlacement } from '@/utils/chatToolPlacement'
import type { MessageConversion } from '@/api/conversations'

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

  it('多类型并发收紧为纯图标微章串，同类型多条显示 ×N，并按 todo→task→note→orca 排序', () => {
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
    expect(rail.classes()).toContain('is-compact')
    const chips = w.findAll('.im-conv-chip')
    expect(chips.map((c) => c.classes().find((cls) => cls.startsWith('is-')))).toEqual([
      'is-todo',
      'is-task',
      'is-note',
      'is-orca',
    ])
    expect(chips[2]!.text()).toBe('×2')
    expect(chips[3]!.classes()).toContain('is-failed')
    expect(chips[3]!.attributes('title')).toContain('执行失败')
    expect(chips[3]!.attributes('title')).toContain('TIMEOUT')
  })

  it('有权限单条直接 emit open，无权限不泄漏标题且弹出隐私提示明细', async () => {
    const openable = makeItem({ kind: 'task', targetTitle: '联调任务', targetRoute: '/projects/p1?task=t1' })
    const w1 = mount(MessageConversionBadges, { props: { items: [openable] } })
    await w1.get('.im-conv-chip').trigger('click')
    expect(w1.emitted('open')).toEqual([[openable]])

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
  })
})

describe('chatToolPlacement 避让侧边转存标识', () => {
  const stream = { left: 0, right: 600, top: 0, bottom: 400 }
  const tools = { width: 200, height: 28 }

  it('紧凑气泡有侧边转存标识时优先置于气泡正上方', () => {
    const short = { left: 20, right: 200, top: 100, bottom: 140 }
    const pos = chatToolPlacement(stream, short, tools, false, false, false, 60)
    expect(pos.beside).toBe(false)
    expect(pos.top).toBe(-32)
  })

  it('高气泡侧边摆放时额外避开转存标识宽度', () => {
    const tall = { left: 20, right: 200, top: 100, bottom: 220 }
    const pos = chatToolPlacement(stream, tall, tools, false, false, false, 60)
    expect(pos.beside).toBe(true)
    expect(pos.left).toBe(180 + 6 + 60 + 6)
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
