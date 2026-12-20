import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import type { AuthSession } from '@/api/auth'
import * as im from '@/api/conversations'
import { useConversations } from '@/stores/conversations'
import { useSessionStore } from '@/stores/session'
import {
  buildReadyReminderMessage,
  formatReadyReminderText,
  readyCheckInBody,
  readyCooldownMs,
  readyReminderCooldownMs,
  readyReminderPrefix,
  readyTag,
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
    setActivePinia(createPinia())
    useSessionStore().account = { accountId: 'acc-1', member: { id: 'me', name: '我' } } as AuthSession
  })

  afterEach(() => {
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

      // 满 5 分钟后再次提交，遇 409 刷新且不重发消息
      await vi.advanceTimersByTimeAsync(1000)
      await ready.checkIn(directRoom, null)
      await flushPromises()
      expect(record).toHaveBeenCalledTimes(3)
      expect(refresh.mock.calls.length).toBe(refreshAfterCheckIn + 1)
      expect(send).toHaveBeenCalledTimes(1)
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

  describe('主题令牌与窄窗布局保护', () => {
    it('明暗与夜幕赛博主题均定义 --wao-ready-accent 与 --wao-ready-soft，communication.css 保护窄窗折行', () => {
      const tokens = source('../styles/tokens.css')
      const comm = source('../styles/communication.css')

      expect(tokens.match(/--wao-ready-accent:/g)?.length).toBeGreaterThanOrEqual(3)
      expect(tokens.match(/--wao-ready-soft:/g)?.length).toBeGreaterThanOrEqual(3)
      expect(tokens).toContain('--wao-ready-accent: #67f0c0;')
      expect(comm).toContain('.im-direct-statuses')
      expect(comm).toContain('@container water-heading (min-width: 780px)')
      expect(comm).toContain('@container water-heading (width < 780px)')
      expect(comm).toContain('@container water-heading (max-width: 440px)')
    })
  })
})
