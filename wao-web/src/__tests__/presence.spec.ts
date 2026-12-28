import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import type { AuthSession } from '@/api/auth'
import * as api from '@/api/presence'
import * as chat from '@/api/conversations'
import { useSessionStore } from '@/stores/session'
import { useConversations } from '@/stores/conversations'
import {
  activity,
  BACKGROUND_OFFLINE_MS,
  PRESENCE_WAKE_EVENT,
  usePresence,
} from '@/stores/presence'

const full = { mode: 'FULL', revision: '' } as const
function login(id: string) {
  useSessionStore().account = { accountId: id, member: { id } } as AuthSession
}
let stop: (() => void) | undefined
beforeEach(() => {
  setActivePinia(createPinia())
  login('a')
  vi.useFakeTimers()
  vi.spyOn(api, 'readPresence').mockResolvedValue(full)
  vi.spyOn(api, 'reportPresence').mockResolvedValue(full)
  vi.spyOn(api, 'reportPresenceOffline').mockResolvedValue(undefined)
})
afterEach(() => {
  stop?.()
  stop = undefined
  delete window.waoDesktopIdleSeconds
  delete (window as unknown as Record<string, unknown>).waoDesktop
  vi.restoreAllMocks()
  vi.useRealTimers()
})

it('锁屏优先，准确区分电脑空闲与只知道 WAO 在线', () => {
  expect(activity('FULL', true, 1000, -1)).toBe('AWAY')
  expect(activity('FULL', true, 59_999, 0)).toBe('WAO')
  expect(activity('FULL', false, 1, 59)).toBe('COMPUTER')
  expect(activity('FULL', true, 60_000, 60)).toBe('IDLE')
  expect(activity('FULL', false, 1, 299)).toBe('IDLE')
  expect(activity('FULL', false, 1, 300)).toBe('AWAY')
  expect(activity('FULL', false, 1, null)).toBe('ONLINE')
  expect(activity('WAO', false, 1, 30)).toBe('ONLINE')
  expect(activity('ONLINE', true, 1, null)).toBe('ONLINE')
})

it('状态改变即上报并携带 deviceId 与 platform，稳定时每 20 秒续期，关闭后停止读电脑和上报', async () => {
  const store = usePresence()
  const read = vi.fn().mockResolvedValue(10)
  window.waoDesktopIdleSeconds = read
  stop = store.start()
  await vi.advanceTimersByTimeAsync(19_999)
  expect(api.reportPresence).toHaveBeenCalledTimes(1)
  expect(api.reportPresence).toHaveBeenCalledWith('a', expect.any(String), 'COMPUTER', '', {
    deviceId: expect.any(String),
    platform: expect.stringMatching(/^(mac|windows)$/),
  })
  await vi.advanceTimersByTimeAsync(1)
  expect(api.reportPresence).toHaveBeenCalledTimes(2)
  read.mockResolvedValue(-1)
  await vi.advanceTimersByTimeAsync(5000)
  expect(store.current).toBe('AWAY')
  vi.spyOn(api, 'changePresence').mockResolvedValue({ mode: 'HIDDEN', revision: 'new' })
  vi.mocked(api.readPresence).mockResolvedValue({ mode: 'HIDDEN', revision: 'new' })
  await store.save('HIDDEN')
  read.mockClear()
  await vi.advanceTimersByTimeAsync(65_000)
  expect(read).not.toHaveBeenCalled()
  expect(api.reportPresence).toHaveBeenCalledTimes(3)
  expect(store.current).toBeUndefined()
})

it('读取偏好失败和跨账号延迟响应都不能启用电脑检测', async () => {
  const read = vi.fn()
  window.waoDesktopIdleSeconds = read
  let resolve!: (policy: api.PresencePolicy) => void
  vi.mocked(api.readPresence)
    .mockReturnValueOnce(new Promise((done) => (resolve = done)))
    .mockRejectedValueOnce(new Error())
  stop = usePresence().start()
  login('b')
  resolve(full)
  await vi.advanceTimersByTimeAsync(10_000)
  expect(read).not.toHaveBeenCalled()
  expect(api.reportPresence).not.toHaveBeenCalled()
  expect(usePresence().error).toBeTruthy()
})

it('仅 WAO 模式不读取电脑，跨端保存冲突后采用服务端设置', async () => {
  const read = vi.fn()
  window.waoDesktopIdleSeconds = read
  vi.mocked(api.readPresence)
    .mockResolvedValueOnce({ mode: 'WAO', revision: '1' })
    .mockResolvedValue({ mode: 'HIDDEN', revision: '2' })
  vi.mocked(api.reportPresence).mockResolvedValue({ mode: 'WAO', revision: '1' })
  vi.spyOn(api, 'changePresence').mockRejectedValue(new Error('其他窗口已修改'))
  const store = usePresence()
  stop = store.start()
  await vi.advanceTimersByTimeAsync(5000)
  await store.save('FULL')
  expect(read).not.toHaveBeenCalled()
  expect(store.policy?.mode).toBe('HIDDEN')
  expect(store.error).toContain('其他窗口')
})

it('兼容旧在线标记与新 presenceByMember，支持 SSE 实时更新并在断网/超时/切换账号时隐藏状态', async () => {
  const store = useConversations()
  const response: chat.Inbox = {
    rooms: [],
    people: [],
    calls: [],
    onlineByMember: { b: true, c: false },
  }
  vi.spyOn(chat, 'inbox')
    .mockResolvedValueOnce(response)
    .mockRejectedValueOnce(new Error('断网'))
    .mockResolvedValue({ ...response, activityByMember: { b: 'COMPUTER' } })
  await store.refresh()
  expect(store.presenceFor('b')).toBe('ONLINE')
  expect(store.presenceFor('c')).toBe('OFFLINE')
  expect(store.presenceFor('unknown')).toBeUndefined()
  await store.refresh()
  expect(store.presenceFor('b')).toBeUndefined()
  await store.refresh()
  expect(store.presenceFor('b')).toBe('COMPUTER')

  // SSE presence_changed 实时推送多设备上线 -> 离线 -> 隐藏
  store.applyPresenceEvent({
    memberId: 'b',
    hidden: false,
    version: 1,
    presence: {
      memberId: 'b',
      online: true,
      activity: 'MOBILE',
      devices: [
        {
          deviceId: 'ios-1',
          platform: 'ios',
          label: 'iOS 手机',
          activity: 'MOBILE',
          onlineSince: '2026-12-26T17:40:00+08:00',
          lastSeenAt: '2026-12-26T18:00:00+08:00',
        },
      ],
      onlineSince: '2026-12-26T17:40:00+08:00',
      previousOnlineAt: '2026-12-26T12:10:00+08:00',
      lastOnlineAt: '2026-12-26T12:10:00+08:00',
      lastPlatform: 'mac',
    },
  })
  expect(store.presenceFor('b')).toBe('MOBILE')
  expect(store.presenceDetailFor('b')?.devices).toHaveLength(1)

  store.applyPresenceEvent({
    memberId: 'b',
    hidden: false,
    version: 2,
    presence: {
      memberId: 'b',
      online: false,
      activity: 'OFFLINE',
      devices: [],
      onlineSince: null,
      previousOnlineAt: '2026-12-26T12:10:00+08:00',
      lastOnlineAt: '2026-12-26T18:05:00+08:00',
      lastPlatform: 'ios',
    },
  })
  expect(store.presenceFor('b')).toBe('OFFLINE')
  expect(store.presenceDetailFor('b')?.lastPlatform).toBe('ios')

  // 防御性过滤旧服务端 SSE 推送的仅 web 在线 -> 视作离线
  store.applyPresenceEvent({
    memberId: 'b',
    hidden: false,
    version: 3,
    presence: {
      memberId: 'b',
      online: true,
      activity: 'ONLINE',
      devices: [
        {
          deviceId: 'web-1',
          platform: 'web',
          label: '网页',
          activity: 'ONLINE',
          onlineSince: '2026-12-26T08:58:00+08:00',
          lastSeenAt: '2026-12-26T09:10:00+08:00',
        },
      ],
      onlineSince: '2026-12-26T08:58:00+08:00',
      previousOnlineAt: '2026-12-26T08:43:00+08:00',
      lastOnlineAt: '2026-12-26T08:43:00+08:00',
      lastPlatform: 'web',
    },
  })
  expect(store.presenceFor('b')).toBe('OFFLINE')
  expect(store.presenceDetailFor('b')?.online).toBe(false)
  expect(store.presenceDetailFor('b')?.devices).toEqual([])
  expect(store.presenceDetailFor('b')?.lastPlatform).toBeNull()

  store.applyPresenceEvent({ memberId: 'b', hidden: true, presence: null, version: 4 })
  expect(store.presenceFor('b')).toBeUndefined()
  expect(store.presenceDetailFor('b')).toBeUndefined()

  await store.refresh()
  await vi.advanceTimersByTimeAsync(60_000)
  expect(store.presenceFor('b')).toBeUndefined()
  await store.refresh()
  login('b')
  expect(store.presenceFor('b')).toBeUndefined()
})

it('纯浏览器（含手机浏览器）不上报在线心跳与离线信标，但保留策略读取与切回前台刷新', async () => {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('iPhone Mobile')
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
  const wakeSpy = vi.fn()
  window.addEventListener(PRESENCE_WAKE_EVENT, wakeSpy)
  try {
    const store = usePresence()
    stop = store.start()
    await vi.advanceTimersByTimeAsync(30_000)
    expect(store.policy).toEqual(full)
    expect(store.current).toBeUndefined()
    expect(api.reportPresence).not.toHaveBeenCalled()
    expect(api.reportPresenceOffline).not.toHaveBeenCalled()

    hidden.mockReturnValue(true)
    document.dispatchEvent(new Event('visibilitychange'))
    await vi.advanceTimersByTimeAsync(BACKGROUND_OFFLINE_MS + 5_000)
    expect(api.reportPresenceOffline).not.toHaveBeenCalled()

    hidden.mockReturnValue(false)
    document.dispatchEvent(new Event('visibilitychange'))
    expect(wakeSpy).toHaveBeenCalledTimes(1)

    window.dispatchEvent(new Event('pagehide'))
    window.dispatchEvent(new Event('beforeunload'))
    expect(api.reportPresence).not.toHaveBeenCalled()
    expect(api.reportPresenceOffline).not.toHaveBeenCalled()
  } finally {
    window.removeEventListener(PRESENCE_WAKE_EVENT, wakeSpy)
  }
})

it('桌面端 pagehide 发送 keepalive 离线信标，切后台 45s 自动离线，休眠时钟跳变触发唤醒同步', async () => {
  ;(window as unknown as Record<string, unknown>).waoDesktop = {}
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
  const wakeSpy = vi.fn()
  window.addEventListener(PRESENCE_WAKE_EVENT, wakeSpy)
  try {
    stop = usePresence().start()
    await vi.advanceTimersByTimeAsync(1)
    expect(api.reportPresence).toHaveBeenCalledTimes(1)

    // 切后台满 45 秒自动上报离线
    hidden.mockReturnValue(true)
    document.dispatchEvent(new Event('visibilitychange'))
    await vi.advanceTimersByTimeAsync(BACKGROUND_OFFLINE_MS)
    expect(api.reportPresenceOffline).toHaveBeenCalledWith(
      expect.objectContaining({ member: 'a', reason: 'background_timeout' }),
    )

    // 切回前台恢复心跳并触发对端刷新
    hidden.mockReturnValue(false)
    document.dispatchEvent(new Event('visibilitychange'))
    await vi.advanceTimersByTimeAsync(1)
    expect(wakeSpy).toHaveBeenCalledTimes(1)

    // 模拟系统休眠 30s 后的时钟跳变
    const baseNow = Date.now()
    vi.setSystemTime(baseNow + 30_000)
    await vi.advanceTimersByTimeAsync(5_000)
    expect(wakeSpy.mock.calls.length).toBeGreaterThanOrEqual(2)

    // pagehide 发送一次性 beacon 离线信标
    window.dispatchEvent(new Event('pagehide'))
    window.dispatchEvent(new Event('beforeunload'))
    expect(api.reportPresenceOffline).toHaveBeenCalledWith(
      expect.objectContaining({ member: 'a', reason: 'pagehide' }),
      { beacon: true },
    )
    const beaconCalls = vi
      .mocked(api.reportPresenceOffline)
      .mock.calls.filter(([, opts]) => opts?.beacon)
    expect(beaconCalls).toHaveLength(1)
  } finally {
    window.removeEventListener(PRESENCE_WAKE_EVENT, wakeSpy)
  }
})
