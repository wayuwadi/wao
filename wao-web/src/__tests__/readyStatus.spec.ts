import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import type { AuthSession } from '@/api/auth'
import * as im from '@/api/conversations'
import DirectReadyStatus from '@/components/chat/DirectReadyStatus.vue'
import { clearToasts, useToastHost } from '@/composables/toast'
import { useConversations } from '@/stores/conversations'
import { useSessionStore } from '@/stores/session'
import {
  buildReadyReminderMessage,
  formatPresenceStatusLabel,
  formatReadyReminderText,
  offlineCheckInBody,
  offlineMutexNotice,
  readyCheckInBody,
  readyMutexNotice,
  readyReminderCooldownMs,
  readyReminderPrefix,
  readyTag,
  resolveDirectPresenceMutex,
  resolveLatestPresenceState,
  shanghaiDayStartMs,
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
  updatedAt: '2026-12-22T14:00:00Z',
  unread: 0,
  muted: false,
  pinned: false,
  preview: null,
}

function source(relativePath: string) {
  return readFileSync(fileURLToPath(new URL(relativePath, import.meta.url)), 'utf8')
}

describe('readyStatus 互斥状态机、跨日重置、提醒与组件交互', () => {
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

    it('昨天与更早日期正确格式化', () => {
      const midnightUnderMin = new Date(2026, 11, 19, 23, 59, 40).getTime()
      expect(formatReadyReminderText(midnightUnderMin, new Date(2026, 11, 20, 0, 0, 20))).toBe(
        '快就位呀～上次就位是昨天 23:59',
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

  describe('resolveDirectPresenceMutex 与 Asia/Shanghai 自然跨日零点重置', () => {
    it('精确按 Asia/Shanghai (UTC+8) 零点计算当日边界', () => {
      const dec22MidnightShanghai = Date.parse('2026-12-22T00:00:00+08:00')
      expect(shanghaiDayStartMs(Date.parse('2026-12-22T00:00:00+08:00'))).toBe(dec22MidnightShanghai)
      expect(shanghaiDayStartMs(Date.parse('2026-12-22T23:59:59+08:00'))).toBe(dec22MidnightShanghai)
      expect(shanghaiDayStartMs(Date.parse('2026-12-21T23:59:59.999+08:00'))).toBe(
        Date.parse('2026-12-21T00:00:00+08:00'),
      )
    })

    it('首次无历史记录为 idle：允许就位，禁用下线', () => {
      const now = Date.parse('2026-12-22T10:00:00+08:00')
      expect(resolveDirectPresenceMutex(null, null, now)).toMatchObject({
        state: 'idle',
        canReady: true,
        canOffline: false,
        rolledOverFromPreviousDay: false,
      })
    })

    it('今日有效就位为 ready：禁用就位，允许下线', () => {
      const now = Date.parse('2026-12-22T15:00:00+08:00')
      const readyAt = Date.parse('2026-12-22T09:00:00+08:00')
      const yesterdayOff = Date.parse('2026-12-21T22:00:00+08:00')
      expect(resolveDirectPresenceMutex(readyAt, yesterdayOff, now)).toMatchObject({
        state: 'ready',
        activeReadyAt: readyAt,
        canReady: false,
        canOffline: true,
        rolledOverFromPreviousDay: false,
      })
    })

    it('下线时间大于等于就位时间为 offline：允许就位，禁用下线', () => {
      const now = Date.parse('2026-12-22T18:00:00+08:00')
      const readyAt = Date.parse('2026-12-22T09:00:00+08:00')
      const offlineAt = Date.parse('2026-12-22T17:30:00+08:00')
      expect(resolveDirectPresenceMutex(readyAt, offlineAt, now)).toMatchObject({
        state: 'offline',
        activeReadyAt: null,
        canReady: true,
        canOffline: false,
      })
      // 同一毫秒相等时同样归为 offline
      expect(resolveDirectPresenceMutex(offlineAt, offlineAt, now)).toMatchObject({
        state: 'offline',
        canReady: true,
        canOffline: false,
      })
    })

    it('隔夜旧就位（昨日 23:59:59 就位未下线）在今日 00:00:00 自动重置为 idle', () => {
      const yesterdayReady = Date.parse('2026-12-21T23:59:59+08:00')
      const todayStart = Date.parse('2026-12-22T00:00:00+08:00')
      expect(resolveDirectPresenceMutex(yesterdayReady, null, todayStart)).toMatchObject({
        state: 'idle',
        activeReadyAt: null,
        canReady: true,
        canOffline: false,
        rolledOverFromPreviousDay: true,
      })
    })
  })

  describe('useReadyStatus 严格互斥行为', () => {
    it('提醒优先使用显式参数，省略时回退读取 inbox.state.people 并 10 秒防连点', async () => {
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
    })

    it('未就位时忽略下线；就位后禁止二次就位、允许下线；下线后禁止二次下线、允许重新就位', async () => {
      const start = Date.parse('2026-12-22T10:00:00+08:00')
      vi.setSystemTime(start)
      const send = vi.spyOn(im, 'send').mockResolvedValue(1)
      vi.spyOn(useConversations(), 'refresh').mockResolvedValue()
      const recordReadySpy = vi
        .spyOn(im, 'recordReady')
        .mockResolvedValueOnce(start)
        .mockResolvedValueOnce(start + 120_000)
      const recordOfflineSpy = vi
        .spyOn(im, 'recordOffline')
        .mockResolvedValueOnce(start + 60_000)

      const ready = useReadyStatus()

      // 1. 首次未就位，点击下线被互斥拦截
      await ready.checkOut(directRoom, null, null)
      expect(recordOfflineSpy).not.toHaveBeenCalled()

      // 2. 点击就位成功，发送就位消息
      await ready.checkIn(directRoom, null, null)
      await flushPromises()
      expect(recordReadySpy).toHaveBeenCalledTimes(1)
      expect(send).toHaveBeenCalledTimes(1)
      expect(send.mock.calls[0]![1]).toMatchObject({ body: readyCheckInBody })

      // 3. 已就位态下即使经过 20 分钟也拦截二次就位
      vi.setSystemTime(start + 20 * 60_000)
      await ready.checkIn(directRoom, start, null)
      expect(recordReadySpy).toHaveBeenCalledTimes(1)

      // 4. 点击下线成功，随后二次下线被互斥拦截
      await ready.checkOut(directRoom, null, start)
      await flushPromises()
      expect(recordOfflineSpy).toHaveBeenCalledTimes(1)
      expect(send).toHaveBeenCalledTimes(2)
      expect(send.mock.calls[1]![1]).toMatchObject({ body: offlineCheckInBody })

      await ready.checkOut(directRoom, start + 60_000, start)
      expect(recordOfflineSpy).toHaveBeenCalledTimes(1)

      // 5. 从下线重新就位成功
      vi.setSystemTime(start + 25 * 60_000)
      await ready.checkIn(directRoom, start, start + 60_000)
      await flushPromises()
      expect(recordReadySpy).toHaveBeenCalledTimes(2)
      expect(send).toHaveBeenCalledTimes(3)
    })

    it('后端返回 409 冲突时刷新会话并弹出清晰中文提示，不重发消息', async () => {
      const now = Date.parse('2026-12-22T10:00:00+08:00')
      vi.setSystemTime(now)
      const send = vi.spyOn(im, 'send').mockResolvedValue(1)
      const inbox = useConversations()
      const refresh = vi.spyOn(inbox, 'refresh').mockResolvedValue()
      vi.spyOn(im, 'recordReady').mockRejectedValueOnce(
        Object.assign(new Error(readyMutexNotice), { status: 409 }),
      )
      vi.spyOn(im, 'recordOffline').mockRejectedValueOnce(
        Object.assign(new Error(offlineMutexNotice), { status: 409 }),
      )

      const ready = useReadyStatus()
      await ready.checkIn(directRoom, null, null)
      await flushPromises()
      expect(refresh).toHaveBeenCalledTimes(1)
      expect(send).not.toHaveBeenCalled()
      expect(useToastHost().items.some(item => item.text === readyMutexNotice)).toBe(true)

      await ready.checkOut(directRoom, null, now)
      await flushPromises()
      expect(refresh).toHaveBeenCalledTimes(2)
      expect(send).not.toHaveBeenCalled()
      expect(useToastHost().items.some(item => item.text === offlineMutexNotice)).toBe(true)
    })

    it('打卡请求在途时切换账号不会写入或发送旧账号消息', async () => {
      vi.setSystemTime(Date.parse('2026-12-22T10:00:00+08:00'))
      let resolveRecord!: (value: number) => void
      vi.spyOn(im, 'recordReady').mockReturnValue(
        new Promise<number>((resolve) => {
          resolveRecord = resolve
        }),
      )
      const send = vi.spyOn(im, 'send').mockResolvedValue(1)
      const ready = useReadyStatus()
      const pending = ready.checkIn(directRoom, null, null)
      useSessionStore().account = { accountId: 'acc-2', member: { id: 'other', name: '乙' } } as AuthSession
      resolveRecord(Date.now())
      await pending
      await flushPromises()
      expect(send).not.toHaveBeenCalled()
      expect(ready.lastReady(directRoom, null)).toBe(0)
    })
  })

  describe('DirectReadyStatus 组件互斥渲染', () => {
    const peer: im.Participant = {
      roomId: directRoom.id,
      memberId: 'wadi',
      name: '娃弟',
      joinedSeq: 0,
      readSeq: 0,
      lastReadyAt: Date.parse('2026-12-22T09:30:00+08:00'),
      lastOfflineAt: null,
    }

    it('已就位态禁用「我就位了」并展示「已就位」，仅「我下线了」可点击', () => {
      vi.setSystemTime(Date.parse('2026-12-22T14:00:00+08:00'))
      const wrapper = mount(DirectReadyStatus, {
        props: {
          room: directRoom,
          peer,
          mine: {
            roomId: directRoom.id,
            memberId: 'me',
            name: '我',
            joinedSeq: 0,
            readSeq: 0,
            lastReadyAt: Date.parse('2026-12-22T10:00:00+08:00'),
            lastOfflineAt: null,
          },
        },
      })
      const readyBtn = wrapper.find('.ready-checkin')
      const offlineBtn = wrapper.find('.offline-checkin')
      expect(readyBtn.attributes('disabled')).toBeDefined()
      expect(readyBtn.text()).toContain('已就位')
      expect(readyBtn.classes()).toContain('is-locked-active')
      expect(offlineBtn.attributes('disabled')).toBeUndefined()
      expect(offlineBtn.text()).toContain('我下线了')
      // 单层 .ready-action-label 包裹文字，避免 inline-flex gap 撕裂字距
      expect(offlineBtn.find('.ready-action-label').text()).toBe('我下线了')
      expect(offlineBtn.element.children).toHaveLength(1)
    })

    it('已下线态禁用「我下线了」并展示「已下线」，仅「我就位了」可点击', () => {
      vi.setSystemTime(Date.parse('2026-12-22T18:00:00+08:00'))
      const wrapper = mount(DirectReadyStatus, {
        props: {
          room: directRoom,
          peer,
          mine: {
            roomId: directRoom.id,
            memberId: 'me',
            name: '我',
            joinedSeq: 0,
            readSeq: 0,
            lastReadyAt: Date.parse('2026-12-22T10:00:00+08:00'),
            lastOfflineAt: Date.parse('2026-12-22T17:30:00+08:00'),
          },
        },
      })
      const readyBtn = wrapper.find('.ready-checkin')
      const offlineBtn = wrapper.find('.offline-checkin')
      expect(readyBtn.attributes('disabled')).toBeUndefined()
      expect(readyBtn.text()).toContain('我就位了')
      expect(readyBtn.find('.ready-action-label').text()).toBe('我就位了')
      expect(readyBtn.element.children).toHaveLength(1)
      expect(offlineBtn.attributes('disabled')).toBeDefined()
      expect(offlineBtn.text()).toContain('已下线')
      expect(offlineBtn.classes()).toContain('is-locked-active')
    })

    it('跨日隔夜未下线自动重置为今日未就位：仅「我就位了」可点击，「我下线了」禁用', () => {
      vi.setSystemTime(Date.parse('2026-12-22T09:00:00+08:00'))
      const wrapper = mount(DirectReadyStatus, {
        props: {
          room: directRoom,
          peer,
          mine: {
            roomId: directRoom.id,
            memberId: 'me',
            name: '我',
            joinedSeq: 0,
            readSeq: 0,
            lastReadyAt: Date.parse('2026-12-21T21:00:00+08:00'),
            lastOfflineAt: null,
          },
        },
      })
      const readyBtn = wrapper.find('.ready-checkin')
      const offlineBtn = wrapper.find('.offline-checkin')
      expect(wrapper.text()).toContain('今日未就位')
      expect(readyBtn.attributes('disabled')).toBeUndefined()
      expect(offlineBtn.attributes('disabled')).toBeDefined()
      expect(offlineBtn.classes()).toContain('is-unavailable')
    })
  })

  describe('resolveLatestPresenceState 与主题令牌保护', () => {
    it('按最新有效时间戳选择就位或下线，相等归为下线', () => {
      expect(resolveLatestPresenceState(null, null)).toEqual({ kind: 'none', at: null })
      expect(resolveLatestPresenceState(undefined, 0)).toEqual({ kind: 'none', at: null })
      expect(resolveLatestPresenceState(1000, null)).toEqual({ kind: 'ready', at: 1000 })
      expect(resolveLatestPresenceState(null, 2000)).toEqual({ kind: 'offline', at: 2000 })
      expect(resolveLatestPresenceState(3000, 2000)).toEqual({ kind: 'ready', at: 3000 })
      expect(resolveLatestPresenceState(2000, 3000)).toEqual({ kind: 'offline', at: 3000 })
      expect(resolveLatestPresenceState(2000, 2000)).toEqual({ kind: 'offline', at: 2000 })
      expect(formatPresenceStatusLabel('ready')).toBe('就位')
      expect(formatPresenceStatusLabel('offline')).toBe('下线')
      expect(formatPresenceStatusLabel('none')).toBe('')
    })

    it('三套主题均定义 --wao-ready-* / --wao-offline-* / --wao-water-rest-* 令牌', () => {
      const tokens = source('../styles/tokens.css')
      const comm = source('../styles/communication.css')
      const component = source('../components/chat/DirectReadyStatus.vue')

      expect(tokens.match(/--wao-ready-accent:/g)?.length).toBeGreaterThanOrEqual(3)
      expect(tokens.match(/--wao-ready-line:/g)?.length).toBeGreaterThanOrEqual(3)
      expect(tokens.match(/--wao-offline-accent:/g)?.length).toBeGreaterThanOrEqual(3)
      expect(tokens.match(/--wao-offline-line:/g)?.length).toBeGreaterThanOrEqual(3)
      expect(tokens.match(/--wao-water-rest-bg:/g)?.length).toBeGreaterThanOrEqual(3)
      expect(comm).toContain('.im-direct-statuses')
      expect(component).toContain('ready-label-affix')
      expect(component).toContain('ready-action-label')
      expect(component).not.toContain('opacity: 0.62;')
      expect(component).toContain('opacity: 0.88;')
    })
  })
})
