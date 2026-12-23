import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import type { AuthSession } from '@/api/auth'
import * as im from '@/api/conversations'
import { clearToasts, useToastHost } from '@/composables/toast'
import { useConversations } from '@/stores/conversations'
import { useConversationOutbox } from '@/stores/conversationOutbox'
import {
  buildMeditateReminderMessage,
  formatMeditateReminderText,
  meditateCheckInBody,
  meditateCheckInHtml,
  meditateCooldownMs,
  meditateReminderCooldownMs,
  resolveMeditateTodayCount,
  shanghaiDayKey,
  useMeditateStatus,
} from '@/stores/meditateStatus'
import { useSessionStore } from '@/stores/session'

const directRoom: im.Room = {
  id: 'room-meditate',
  title: '星野',
  direct: true,
  ownerId: 'xingye',
  joinedSeq: 0,
  readSeq: 0,
  lastSeq: 1,
  updatedAt: '2026-12-23T10:00:00Z',
  unread: 0,
  muted: false,
  pinned: false,
  preview: null,
}

describe('meditateStatus 冥想打卡、跨日计数与提醒消息', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    clearToasts()
    setActivePinia(createPinia())
    useSessionStore().account = {
      accountId: 'acc-1',
      member: { id: 'me', name: '林晓' },
    } as AuthSession
  })

  afterEach(() => {
    clearToasts()
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('按 Asia/Shanghai 自然日计算日期键与当日冥想次数（跨日自动归零）', () => {
    const day1 = Date.parse('2026-12-22T23:55:00+08:00')
    const day2 = Date.parse('2026-12-23T00:01:00+08:00')
    expect(shanghaiDayKey(day1)).toBe('2026-12-22')
    expect(shanghaiDayKey(day2)).toBe('2026-12-23')
    expect(resolveMeditateTodayCount(day1, 2, day1 + 60_000)).toBe(2)
    expect(resolveMeditateTodayCount(day1, 2, day2)).toBe(0)
    expect(resolveMeditateTodayCount(null, 3, day2)).toBe(0)
  })

  it('提醒文案与 WAO_MEDITATE 富文本表情构造正确', () => {
    const now = new Date(2026, 11, 23, 11, 30, 0)
    expect(formatMeditateReminderText(null, now)).toBe('歇 5 分钟闭眼冥想一下呀～还没记录过冥想呢')
    const oneHourAgo = now.getTime() - 60 * 60_000
    const msg = buildMeditateReminderMessage(oneHourAgo, now)
    expect(msg.body).toContain('[冥想]歇 5 分钟闭眼冥想一下呀～')
    expect(msg.body).toContain('已经 1 小时没放松啦')
    expect(msg.richBody).toContain('data-chat-emoji="WAO_MEDITATE"')
  })

  it('record 成功写入状态、入队 [冥想] 消息并生效 5 分钟防连点冷却', async () => {
    const now = Date.parse('2026-12-23T10:20:00+08:00')
    vi.setSystemTime(now)
    const recordSpy = vi
      .spyOn(im, 'recordMeditate')
      .mockResolvedValueOnce({ lastMeditateAt: now, todayCount: 1 })
      .mockResolvedValueOnce({ lastMeditateAt: now + meditateCooldownMs, todayCount: 2 })
    vi.spyOn(im, 'send').mockResolvedValue(2)
    vi.spyOn(useConversations(), 'refresh').mockResolvedValue()
    const enqueueSpy = vi.spyOn(useConversationOutbox(), 'enqueue')

    const store = useMeditateStatus()
    const first = await store.record(directRoom, null)
    expect(first).toEqual({ lastMeditateAt: now, todayCount: 1 })
    expect(store.lastMeditate(directRoom, null)).toBe(now)
    expect(store.todayCount(directRoom, null, 0, now)).toBe(1)
    expect(enqueueSpy).toHaveBeenCalledWith(
      directRoom,
      expect.objectContaining({
        body: meditateCheckInBody,
        richBody: meditateCheckInHtml,
      }),
      undefined,
      'send',
    )

    // 5 分钟冷却内不重复发请求
    await store.record(directRoom, now)
    expect(recordSpy).toHaveBeenCalledTimes(1)

    // 满 5 分钟后可再次打卡，todayCount 递增为 2
    vi.setSystemTime(now + meditateCooldownMs)
    const second = await store.record(directRoom, now)
    expect(second?.todayCount).toBe(2)
    expect(store.todayCount(directRoom, now, 1, now + meditateCooldownMs)).toBe(2)
  })

  it('服务端返回 409 冲突时刷新会话并给出温和 toast 提示', async () => {
    const now = Date.parse('2026-12-23T10:30:00+08:00')
    vi.setSystemTime(now)
    vi.spyOn(im, 'recordMeditate').mockRejectedValueOnce({
      status: 409,
      message: '本次私聊已记录冥想，满 5 分钟后可再次记录',
    })
    const refreshSpy = vi.spyOn(useConversations(), 'refresh').mockResolvedValue()

    const store = useMeditateStatus()
    expect(await store.record(directRoom, null)).toBeUndefined()
    expect(refreshSpy).toHaveBeenCalled()
    expect(useToastHost().items.some((item) => item.text.includes('满 5 分钟'))).toBe(true)
  })

  it('remindMeditate 带 10 秒防连点冷却并发送 WAO_MEDITATE 提醒消息', () => {
    const now = Date.parse('2026-12-23T11:00:00+08:00')
    vi.setSystemTime(now)
    vi.spyOn(im, 'send').mockResolvedValue(3)
    const enqueueSpy = vi.spyOn(useConversationOutbox(), 'enqueue')

    const store = useMeditateStatus()
    store.remindMeditate(directRoom, now - 45 * 60_000)
    store.remindMeditate(directRoom, now - 45 * 60_000)
    expect(enqueueSpy).toHaveBeenCalledTimes(1)
    expect(enqueueSpy.mock.calls[0]![1].richBody).toContain('WAO_MEDITATE')
    expect(store.meditateReminderStatus(directRoom)).not.toBe('')

    vi.advanceTimersByTime(meditateReminderCooldownMs)
    expect(store.meditateReminderStatus(directRoom)).toBe('')
  })
})
