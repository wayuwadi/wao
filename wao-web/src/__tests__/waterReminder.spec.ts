import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import type { AuthSession } from '@/api/auth'
import * as im from '@/api/conversations'
import { useConversations } from '@/stores/conversations'
import { useSessionStore } from '@/stores/session'
import {
  buildWaterReminderMessage,
  formatWaterReminderText,
  useWaterReminder,
  waterReminderEmojiHtml,
  waterReminderEmojiToken,
  waterReminderPrefix,
} from '@/stores/waterReminder'

const directRoom: im.Room = {
  id: 'room-water',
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

describe('waterReminder 文案格式化与发送', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    setActivePinia(createPinia())
    useSessionStore().account = { accountId: 'acc-1', member: { id: 'me', name: '我' } } as AuthSession
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  describe('formatWaterReminderText', () => {
    it('无记录或非法时间戳返回未记录文案', () => {
      const now = new Date(2026, 11, 19, 23, 7, 0)
      for (const value of [undefined, null, 0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
        expect(formatWaterReminderText(value, now)).toBe('记得喝水呀～还没记录过喝水呢')
      }
    })

    it('今天少于 1 分钟（含轻度负时钟漂移）不显示 0 分钟或负时长', () => {
      const now = new Date(2026, 11, 19, 14, 49, 59)
      expect(formatWaterReminderText(now.getTime(), now)).toBe('记得喝水呀～上次喝水是 14:49')
      expect(formatWaterReminderText(now.getTime() - 59_000, now)).toBe('记得喝水呀～上次喝水是 14:49')

      const skewedNow = new Date(2026, 11, 19, 14, 49, 30)
      expect(formatWaterReminderText(skewedNow.getTime() + 5_000, skewedNow)).toBe('记得喝水呀～上次喝水是 14:49')
    })

    it('今天 1 到 59 分钟显示分钟数', () => {
      const last = new Date(2026, 11, 19, 14, 49, 0).getTime()
      expect(formatWaterReminderText(last, new Date(last + 60_000))).toBe(
        '记得喝水呀～上次喝水还是 14:49（已经 1 分钟没喝啦）',
      )
      expect(formatWaterReminderText(last, new Date(last + 25 * 60_000))).toBe(
        '记得喝水呀～上次喝水还是 14:49（已经 25 分钟没喝啦）',
      )
      expect(formatWaterReminderText(last, new Date(last + 59 * 60_000 + 59_000))).toBe(
        '记得喝水呀～上次喝水还是 14:49（已经 59 分钟没喝啦）',
      )
    })

    it('今天整小时省略 0 分钟', () => {
      const last = new Date(2026, 11, 19, 14, 49, 0).getTime()
      expect(formatWaterReminderText(last, new Date(last + 60 * 60_000))).toBe(
        '记得喝水呀～上次喝水还是 14:49（已经 1 小时没喝啦）',
      )
      expect(formatWaterReminderText(last, new Date(last + 8 * 60 * 60_000))).toBe(
        '记得喝水呀～上次喝水还是 14:49（已经 8 小时没喝啦）',
      )
    })

    it('今天 X 小时 Y 分钟并补零时分', () => {
      const last = new Date(2026, 11, 19, 14, 49, 0).getTime()
      const now = new Date(2026, 11, 19, 23, 7, 0)
      expect(formatWaterReminderText(last, now)).toBe(
        '记得喝水呀～上次喝水还是 14:49（已经 8 小时 18 分钟没喝啦）',
      )

      const early = new Date(2026, 11, 19, 8, 5, 0).getTime()
      expect(formatWaterReminderText(early, new Date(2026, 11, 19, 9, 10, 0))).toBe(
        '记得喝水呀～上次喝水还是 08:05（已经 1 小时 5 分钟没喝啦）',
      )
    })

    it('昨天覆盖跨午夜、不足 24 小时、超过 24 小时与跨年昨天', () => {
      const midnightUnderMin = new Date(2026, 11, 19, 23, 59, 40).getTime()
      expect(formatWaterReminderText(midnightUnderMin, new Date(2026, 11, 20, 0, 0, 20))).toBe(
        '记得喝水呀～上次喝水是昨天 23:59',
      )

      const midnight25m = new Date(2026, 11, 19, 23, 50, 0).getTime()
      expect(formatWaterReminderText(midnight25m, new Date(2026, 11, 20, 0, 15, 0))).toBe(
        '记得喝水呀～上次喝水还是昨天 23:50（已经 25 分钟没喝啦）',
      )

      const yesterday1449 = new Date(2026, 11, 19, 14, 49, 0).getTime()
      expect(formatWaterReminderText(yesterday1449, new Date(2026, 11, 20, 9, 0, 0))).toBe(
        '记得喝水呀～上次喝水还是昨天 14:49（已经 18 小时 11 分钟没喝啦）',
      )
      expect(formatWaterReminderText(yesterday1449, new Date(2026, 11, 20, 22, 49, 0))).toBe(
        '记得喝水呀～上次喝水还是昨天 14:49（已经 32 小时没喝啦）',
      )

      const prevYearYesterday = new Date(2025, 11, 31, 23, 0, 0).getTime()
      expect(formatWaterReminderText(prevYearYesterday, new Date(2026, 0, 1, 9, 0, 0))).toBe(
        '记得喝水呀～上次喝水还是昨天 23:00（已经 10 小时没喝啦）',
      )
    })

    it('更早日期区分同年与跨年并保留两位月日时分', () => {
      const sameYear = new Date(2026, 11, 16, 14, 49, 0).getTime()
      expect(formatWaterReminderText(sameYear, new Date(2026, 11, 19, 23, 7, 0))).toBe(
        '记得喝水呀～上次喝水还是 12-16 14:49（已经 80 小时没喝啦）',
      )

      const paddedSameYear = new Date(2026, 5, 8, 8, 5, 0).getTime()
      expect(formatWaterReminderText(paddedSameYear, new Date(2026, 5, 10, 8, 5, 0))).toBe(
        '记得喝水呀～上次喝水还是 06-08 08:05（已经 48 小时没喝啦）',
      )

      const crossYear = new Date(2025, 11, 30, 14, 49, 0).getTime()
      expect(formatWaterReminderText(crossYear, new Date(2026, 0, 2, 14, 49, 0))).toBe(
        '记得喝水呀～上次喝水还是 2025-12-30 14:49（已经 72 小时没喝啦）',
      )
    })
  })

  describe('buildWaterReminderMessage', () => {
    it('完整保留前置喝水表情、HTML 标签与记得喝水呀前缀', () => {
      const now = new Date(2026, 11, 19, 23, 7, 0)
      const last = new Date(2026, 11, 19, 14, 49, 0).getTime()
      const msg = buildWaterReminderMessage(last, now)
      expect(msg.body).toBe(`${waterReminderEmojiToken}${waterReminderPrefix}上次喝水还是 14:49（已经 8 小时 18 分钟没喝啦）`)
      expect(msg.richBody).toBe(`<p>${waterReminderEmojiHtml}${waterReminderPrefix}上次喝水还是 14:49（已经 8 小时 18 分钟没喝啦）</p>`)
    })
  })

  describe('useWaterReminder().remindWater', () => {
    it('优先使用显式传入的对方上次喝水时间（含 0），省略时回退读取 inbox.state.people', async () => {
      vi.setSystemTime(new Date(2026, 11, 19, 23, 7, 0))
      const send = vi.spyOn(im, 'send').mockResolvedValue(1)
      const inbox = useConversations()
      inbox.ready = true
      inbox.state = {
        rooms: [directRoom],
        people: [
          { roomId: directRoom.id, memberId: 'me', name: '我', joinedSeq: 0, readSeq: 0, lastWaterAt: new Date(2026, 11, 19, 23, 0, 0).getTime() },
          { roomId: directRoom.id, memberId: 'wadi', name: '娃弟', joinedSeq: 0, readSeq: 0, lastWaterAt: new Date(2026, 11, 19, 14, 49, 0).getTime() },
        ],
        calls: [],
      }

      const water = useWaterReminder()
      water.remindWater(directRoom)
      await flushPromises()
      expect(send).toHaveBeenCalledTimes(1)
      expect(send.mock.calls[0]![1]).toMatchObject({
        body: '[喝水]记得喝水呀～上次喝水还是 14:49（已经 8 小时 18 分钟没喝啦）',
        richBody: '<p><span data-chat-emoji="WAO_WATER" aria-label="喝水">[喝水]</span>记得喝水呀～上次喝水还是 14:49（已经 8 小时 18 分钟没喝啦）</p>',
      })

      await vi.advanceTimersByTimeAsync(10_000)
      water.remindWater(directRoom, 0)
      await flushPromises()
      expect(send).toHaveBeenCalledTimes(2)
      expect(send.mock.calls[1]![1]).toMatchObject({
        body: '[喝水]记得喝水呀～还没记录过喝水呢',
        richBody: '<p><span data-chat-emoji="WAO_WATER" aria-label="喝水">[喝水]</span>记得喝水呀～还没记录过喝水呢</p>',
      })
    })
  })
})
