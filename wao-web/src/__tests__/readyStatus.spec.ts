import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import type { AuthSession } from '@/api/auth'
import * as im from '@/api/conversations'
import { clearToasts, useToastHost } from '@/composables/toast'
import { useConversations } from '@/stores/conversations'
import { useSessionStore } from '@/stores/session'
import {
  buildReadyReminderMessage,
  formatPresenceStatusLabel,
  formatReadyReminderText,
  offlineCheckInBody,
  offlineCooldownMs,
  offlineCooldownNotice,
  readyCheckInBody,
  readyCooldownMs,
  readyCooldownNotice,
  readyReminderCooldownMs,
  readyReminderPrefix,
  readyTag,
  resolveLatestPresenceState,
  useReadyStatus,
} from '@/stores/readyStatus'

const directRoom: im.Room = {
  id: 'room-ready',
  title: '娃弟',
  direct: true,
  ownerId: 'wadi',
  joinedSeq: 0,
  readSeq: 0,
  lastSeq: 1,
  updatedAt: '2026-12-19T23:00:00Z',
  unread: 0,
  muted: false,
  pinned: false,
  preview: null,
}

function source(relativePath: string) {
  return readFileSync(fileURLToPath(new URL(relativePath, import.meta.url)), 'utf8')
}

describe('readyStatus 文案格式化、打卡冷却、提醒与样式保护', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    clearToasts()
    setActivePinia(createPinia())
    useSessionStore().account = { accountId: 'acc-1', member: { id: 'me', name: '我' } } as AuthSession
  })

  afterEach(() => {
    clearToasts()
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  describe('formatReadyReminderText', () => {
    it('无记录或非法时间戳返回未记录文案', () => {
      const now = new Date(2026, 11, 19, 23, 7, 0)
      for (const value of [undefined, null, 0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
        expect(formatReadyReminderText(value, now)).toBe('快就位呀～还没记录过就位呢')
      }
    })

    it('今天少于 1 分钟（含轻度负时钟漂移）不显示 0 分钟或负时长', () => {
      const now = new Date(2026, 11, 19, 14, 49, 59)
      expect(formatReadyReminderText(now.getTime(), now)).toBe('快就位呀～上次就位是 14:49')
      expect(formatReadyReminderText(now.getTime() - 59_000, now)).toBe('快就位呀～上次就位是 14:49')

      const skewedNow = new Date(2026, 11, 19, 14, 49, 30)
      expect(formatReadyReminderText(skewedNow.getTime() + 5_000, skewedNow)).toBe(
        '快就位呀～上次就位是 14:49',
      )
    })

    it('今天 1 到 59 分钟显示分钟数', () => {
      const last = new Date(2026, 11, 19, 14, 49, 0).getTime()
      expect(formatReadyReminderText(last, new Date(last + 60_000))).toBe(
        '快就位呀～上次就位还是 14:49（已经 1 分钟没就位啦）',
      )
      expect(formatReadyReminderText(last, new Date(last + 25 * 60_000))).toBe(
        '快就位呀～上次就位还是 14:49（已经 25 分钟没就位啦）',
      )
      expect(formatReadyReminderText(last, new Date(last + 59 * 60_000 + 59_000))).toBe(
        '快就位呀～上次就位还是 14:49（已经 59 分钟没就位啦）',
      )
    })

    it('今天整小时省略 0 分钟，非整小时保留并补零', () => {
      const last = new Date(2026, 11, 19, 14, 49, 0).getTime()
      expect(formatReadyReminderText(last, new Date(last + 60 * 60_000))).toBe(
        '快就位呀～上次就位还是 14:49（已经 1 小时没就位啦）',
      )
      expect(formatReadyReminderText(last, new Date(2026, 11, 19, 23, 7, 0))).toBe(
        '快就位呀～上次就位还是 14:49（已经 8 小时 18 分钟没就位啦）',
      )

      const early = new Date(2026, 11, 19, 8, 5, 0).getTime()
      expect(formatReadyReminderText(early, new Date(2026, 11, 19, 9, 10, 0))).toBe(
        '快就位呀～上次就位还是 08:05（已经 1 小时 5 分钟没就位啦）',
      )
    })

    it('昨天覆盖跨午夜、不足 24 小时、超过 24 小时与跨年昨天', () => {
      const midnightUnderMin = new Date(2026, 11, 19, 23, 59, 40).getTime()
      expect(formatReadyReminderText(midnightUnderMin, new Date(2026, 11, 20, 0, 0, 20))).toBe(
        '快就位呀～上次就位是昨天 23:59',
      )

      const midnight25m = new Date(2026, 11, 19, 23, 50, 0).getTime()
      expect(formatReadyReminderText(midnight25m, new Date(2026, 11, 20, 0, 15, 0))).toBe(
        '快就位呀～上次就位还是昨天 23:50（已经 25 分钟没就位啦）',
      )

      const yesterday1449 = new Date(2026, 11, 19, 14, 49, 0).getTime()
      expect(formatReadyReminderText(yesterday1449, new Date(2026, 11, 20, 22, 49, 0))).toBe(
        '快就位呀～上次就位还是昨天 14:49（已经 32 小时没就位啦）',
      )

      const prevYearYesterday = new Date(2025, 11, 31, 23, 0, 0).getTime()
      expect(formatReadyReminderText(prevYearYesterday, new Date(2026, 0, 1, 9, 0, 0))).toBe(
        '快就位呀～上次就位还是昨天 23:00（已经 10 小时没就位啦）',
      )
    })

    it('更早日期区分同年与跨年并保留两位月日时分', () => {
      const sameYear = new Date(2026, 11, 16, 14, 49, 0).getTime()
      expect(formatReadyReminderText(sameYear, new Date(2026, 11, 19, 23, 7, 0))).toBe(
        '快就位呀～上次就位还是 12-16 14:49（已经 80 小时没就位啦）',
      )

      const crossYear = new Date(2025, 11, 30, 14, 49, 0).getTime()
      expect(formatReadyReminderText(crossYear, new Date(2026, 0, 2, 14, 49, 0))).toBe(
        '快就位呀～上次就位还是 2025-12-30 14:49（已经 72 小时没就位啦）',
      )
    })
  })

  describe('buildReadyReminderMessage', () => {
    it('返回纯文本就位标签与提醒正文', () => {
      const now = new Date(2026, 11, 19, 23, 7, 0)
      const last = new Date(2026, 11, 19, 14, 49, 0).getTime()
      const msg = buildReadyReminderMessage(last, now)
      expect(msg).toEqual({
        body: `${readyTag} ${readyReminderPrefix}上次就位还是 14:49（已经 8 小时 18 分钟没就位啦）`,
      })
    })
  })

  describe('useReadyStatus', () => {
    it('提醒优先使用显式参数（含 null/0），省略时回退读取 inbox.state.people 并 10 秒防连点', async () => {
      vi.setSystemTime(new Date(2026, 11, 19, 23, 7, 0))
      const send = vi.spyOn(im, 'send').mockResolvedValue(1)
      const inbox = useConversations()
      inbox.ready = true
      inbox.state = {
        rooms: [directRoom],
        people: [
          {
            roomId: directRoom.id,
            memberId: 'me',
            name: '我',
            joinedSeq: 0,
            readSeq: 0,
            lastReadyAt: new Date(2026, 11, 19, 23, 0, 0).getTime(),
          },
          {
            roomId: directRoom.id,
            memberId: 'wadi',
            name: '娃弟',
            joinedSeq: 0,
            readSeq: 0,
            lastReadyAt: new Date(2026, 11, 19, 14, 49, 0).getTime(),
          },
        ],
        calls: [],
      }

      const ready = useReadyStatus()
      ready.remindReady(directRoom)
      ready.remindReady(directRoom)
      await flushPromises()
      expect(send).toHaveBeenCalledTimes(1)
      expect(send.mock.calls[0]![1]).toMatchObject({
        body: '[就位] 快就位呀～上次就位还是 14:49（已经 8 小时 18 分钟没就位啦）',
      })

      await vi.advanceTimersByTimeAsync(readyReminderCooldownMs)
      ready.remindReady(directRoom, null)
      await flushPromises()
      expect(send).toHaveBeenCalledTimes(2)
      expect(send.mock.calls[1]![1]).toMatchObject({
        body: '[就位] 快就位呀～还没记录过就位呢',
      })

      await vi.advanceTimersByTimeAsync(readyReminderCooldownMs)
      ready.remindReady(directRoom, 0)
      await flushPromises()
      expect(send).toHaveBeenCalledTimes(3)
      expect(send.mock.calls[2]![1]).toMatchObject({
        body: '[就位] 快就位呀～还没记录过就位呢',
      })
    })

    it('checkIn 成功后入队仪式感消息、5 分钟内拦截、409 刷新不重发、失败不占冷却', async () => {
      const now = new Date(2026, 11, 19, 20, 10, 0).getTime()
      vi.setSystemTime(now)
      const send = vi.spyOn(im, 'send').mockResolvedValue(1)
      const inbox = useConversations()
      const refresh = vi.spyOn(inbox, 'refresh').mockResolvedValue()
      const record = vi
        .spyOn(im, 'recordReady')
        .mockRejectedValueOnce(new Error('offline'))
        .mockResolvedValueOnce(now)
        .mockRejectedValueOnce(Object.assign(new Error('cooldown'), { status: 409 }))

      const ready = useReadyStatus()
      await expect(ready.checkIn(directRoom, null)).rejects.toThrow('offline')
      expect(ready.lastReady(directRoom, null)).toBe(0)
      expect(send).not.toHaveBeenCalled()

      await ready.checkIn(directRoom, null)
      await flushPromises()
      expect(ready.lastReady(directRoom, null)).toBe(now)
      expect(send).toHaveBeenCalledTimes(1)
      expect(send.mock.calls[0]![1]).toMatchObject({ body: readyCheckInBody })
      const refreshAfterCheckIn = refresh.mock.calls.length
      expect(refreshAfterCheckIn).toBeGreaterThanOrEqual(1)

      // 冷却期内直接忽略，不再请求接口
      await vi.advanceTimersByTimeAsync(readyCooldownMs - 1000)
      await ready.checkIn(directRoom, null)
      expect(record).toHaveBeenCalledTimes(2)

      // 满 5 分钟后再次提交，遇 409 刷新、弹出中文提示且不重发消息
      await vi.advanceTimersByTimeAsync(1000)
      await ready.checkIn(directRoom, null)
      await flushPromises()
      expect(record).toHaveBeenCalledTimes(3)
      expect(refresh.mock.calls.length).toBe(refreshAfterCheckIn + 1)
      expect(useToastHost().items.some(item => item.text === readyCooldownNotice)).toBe(true)
      expect(send).toHaveBeenCalledTimes(1)
    })

    it('checkOut 成功后入队下线消息、独立 5 分钟冷却、失败不占冷却、409 弹中文提示且不重发', async () => {
      const now = new Date(2026, 11, 19, 22, 12, 0).getTime()
      vi.setSystemTime(now)
      const send = vi.spyOn(im, 'send').mockResolvedValue(1)
      const inbox = useConversations()
      const refresh = vi.spyOn(inbox, 'refresh').mockResolvedValue()
      const recordOff = vi
        .spyOn(im, 'recordOffline')
        .mockRejectedValueOnce(new Error('offline'))
        .mockResolvedValueOnce(now)
        .mockRejectedValueOnce(Object.assign(new Error('cooldown'), { status: 409 }))

      const ready = useReadyStatus()
      await expect(ready.checkOut(directRoom, null)).rejects.toThrow('offline')
      expect(ready.lastOffline(directRoom, null)).toBe(0)
      expect(send).not.toHaveBeenCalled()

      await ready.checkOut(directRoom, null)
      await flushPromises()
      expect(ready.lastOffline(directRoom, null)).toBe(now)
      expect(send).toHaveBeenCalledTimes(1)
      expect(send.mock.calls[0]![1]).toMatchObject({ body: offlineCheckInBody })
      const refreshAfterCheckOut = refresh.mock.calls.length
      expect(refreshAfterCheckOut).toBeGreaterThanOrEqual(1)

      await vi.advanceTimersByTimeAsync(offlineCooldownMs - 1000)
      await ready.checkOut(directRoom, null)
      expect(recordOff).toHaveBeenCalledTimes(2)

      await vi.advanceTimersByTimeAsync(1000)
      await ready.checkOut(directRoom, null)
      await flushPromises()
      expect(recordOff).toHaveBeenCalledTimes(3)
      expect(refresh.mock.calls.length).toBe(refreshAfterCheckOut + 1)
      expect(useToastHost().items.some(item => item.text === offlineCooldownNotice)).toBe(true)
      expect(send).toHaveBeenCalledTimes(1)
    })

    it('就位与下线互切不受对方冷却阻塞，各自重复提交仍防抖 5 分钟', async () => {
      const start = new Date(2026, 11, 19, 22, 0, 0).getTime()
      vi.setSystemTime(start)
      const send = vi.spyOn(im, 'send').mockResolvedValue(1)
      vi.spyOn(useConversations(), 'refresh').mockResolvedValue()
      const recordReady = vi.spyOn(im, 'recordReady').mockResolvedValue(start)
      const recordOffline = vi.spyOn(im, 'recordOffline').mockResolvedValue(start + 1000)

      const ready = useReadyStatus()
      await ready.checkIn(directRoom, null)
      vi.setSystemTime(start + 1000)
      await ready.checkOut(directRoom, null)
      await ready.checkIn(directRoom, null)
      await ready.checkOut(directRoom, null)
      await flushPromises()

      expect(recordReady).toHaveBeenCalledTimes(1)
      expect(recordOffline).toHaveBeenCalledTimes(1)
      expect(send).toHaveBeenCalledTimes(2)
      expect(send.mock.calls[0]![1]).toMatchObject({ body: readyCheckInBody })
      expect(send.mock.calls[1]![1]).toMatchObject({ body: offlineCheckInBody })
      expect(ready.lastReady(directRoom, null)).toBe(start)
      expect(ready.lastOffline(directRoom, null)).toBe(start + 1000)
    })

    it('下线请求在途时切换账号不会写入或发送旧账号下线消息', async () => {
      let resolveRecord!: (value: number) => void
      vi.spyOn(im, 'recordOffline').mockReturnValue(
        new Promise<number>((resolve) => {
          resolveRecord = resolve
        }),
      )
      const send = vi.spyOn(im, 'send').mockResolvedValue(1)
      const ready = useReadyStatus()
      const pending = ready.checkOut(directRoom, null)
      useSessionStore().account = { accountId: 'acc-2', member: { id: 'other', name: '乙' } } as AuthSession
      resolveRecord(Date.now())
      await pending
      await flushPromises()
      expect(send).not.toHaveBeenCalled()
      expect(ready.lastOffline(directRoom, null)).toBe(0)
    })

    it('打卡请求在途时切换账号不会写入或发送旧账号就位消息', async () => {
      let resolveRecord!: (value: number) => void
      vi.spyOn(im, 'recordReady').mockReturnValue(
        new Promise<number>((resolve) => {
          resolveRecord = resolve
        }),
      )
      const send = vi.spyOn(im, 'send').mockResolvedValue(1)
      const ready = useReadyStatus()
      const pending = ready.checkIn(directRoom, null)
      useSessionStore().account = { accountId: 'acc-2', member: { id: 'other', name: '乙' } } as AuthSession
      resolveRecord(Date.now())
      await pending
      await flushPromises()
      expect(send).not.toHaveBeenCalled()
      expect(ready.lastReady(directRoom, null)).toBe(0)
    })
  })

  describe('resolveLatestPresenceState 与文案标签', () => {
    it('按最新有效时间戳选择就位或下线，忽略空值与非法数值', () => {
      expect(resolveLatestPresenceState(null, null)).toEqual({ kind: 'none', at: null })
      expect(resolveLatestPresenceState(undefined, 0)).toEqual({ kind: 'none', at: null })
      expect(resolveLatestPresenceState(Number.NaN, -1)).toEqual({ kind: 'none', at: null })
      expect(resolveLatestPresenceState(1000, null)).toEqual({ kind: 'ready', at: 1000 })
      expect(resolveLatestPresenceState(null, 2000)).toEqual({ kind: 'offline', at: 2000 })
      expect(resolveLatestPresenceState(3000, 2000)).toEqual({ kind: 'ready', at: 3000 })
      expect(resolveLatestPresenceState(2000, 3000)).toEqual({ kind: 'offline', at: 3000 })
      expect(resolveLatestPresenceState(2000, 2000)).toEqual({ kind: 'ready', at: 2000 })
      expect(formatPresenceStatusLabel('ready')).toBe('就位')
      expect(formatPresenceStatusLabel('offline')).toBe('下线')
      expect(formatPresenceStatusLabel('none')).toBe('')
    })
  })

  describe('主题令牌与窄窗布局保护', () => {
    it('明暗与夜幕赛博主题均定义 --wao-ready-* 与 --wao-offline-*，组件与样式保护窄窗折行与短文案', () => {
      const tokens = source('../styles/tokens.css')
      const comm = source('../styles/communication.css')
      const component = source('../components/chat/DirectReadyStatus.vue')

      expect(tokens.match(/--wao-ready-accent:/g)?.length).toBeGreaterThanOrEqual(3)
      expect(tokens.match(/--wao-ready-soft:/g)?.length).toBeGreaterThanOrEqual(3)
      expect(tokens.match(/--wao-offline-accent:/g)?.length).toBeGreaterThanOrEqual(3)
      expect(tokens.match(/--wao-offline-soft:/g)?.length).toBeGreaterThanOrEqual(3)
      expect(tokens).toContain('--wao-ready-accent: #67f0c0;')
      expect(tokens).toContain('--wao-offline-accent: #ffd67a;')
      expect(comm).toContain('.im-direct-statuses')
      expect(comm).toContain('@container water-heading (min-width: 860px)')
      expect(comm).toContain('@container water-heading (width < 860px)')
      expect(comm).toContain('@container water-heading (max-width: 500px)')
      expect(component).toContain('ready-label-affix')
      expect(component).toContain('@container water-heading (max-width: 440px)')
    })
  })
})
