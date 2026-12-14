import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import type { AuthSession } from '@/api/auth'
import * as api from '@/api/presence'
import * as chat from '@/api/conversations'
import { useSessionStore } from '@/stores/session'
import { useConversations } from '@/stores/conversations'
import { activity, usePresence } from '@/stores/presence'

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
})
afterEach(() => {
  stop?.()
  stop = undefined
  delete window.waoDesktopIdleSeconds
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

it('状态改变即上报，稳定时每 20 秒续期，关闭后停止读电脑和上报', async () => {
  const store = usePresence()
  const read = vi.fn().mockResolvedValue(10)
  window.waoDesktopIdleSeconds = read
  stop = store.start()
  await vi.advanceTimersByTimeAsync(19_999)
  expect(api.reportPresence).toHaveBeenCalledTimes(1)
  expect(api.reportPresence).toHaveBeenCalledWith('a', expect.any(String), 'COMPUTER', '')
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
  vi.mocked(api.readPresence).mockReturnValueOnce(new Promise(done => resolve = done)).mockRejectedValueOnce(new Error())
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
  vi.mocked(api.readPresence).mockResolvedValueOnce({ mode: 'WAO', revision: '1' })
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

it('兼容旧在线标记，断网、快照超时与切换账号时隐藏状态', async () => {
  const store = useConversations()
  const response: chat.Inbox = { rooms: [], people: [], calls: [], onlineByMember: { b: true, c: false } }
  vi.spyOn(chat, 'inbox').mockResolvedValueOnce(response).mockRejectedValueOnce(new Error('断网'))
    .mockResolvedValue({ ...response, activityByMember: { b: 'COMPUTER' } })
  await store.refresh()
  expect(store.presenceFor('b')).toBe('ONLINE')
  expect(store.presenceFor('c')).toBe('OFFLINE')
  expect(store.presenceFor('unknown')).toBeUndefined()
  await store.refresh()
  expect(store.presenceFor('b')).toBeUndefined()
  await store.refresh()
  expect(store.presenceFor('b')).toBe('COMPUTER')
  await vi.advanceTimersByTimeAsync(60_000)
  expect(store.presenceFor('b')).toBeUndefined()
  await store.refresh()
  login('b')
  expect(store.presenceFor('b')).toBeUndefined()
})

it('手机浏览器只上报前台连接，退到后台停止续期', async () => {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('iPhone Mobile')
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
  stop = usePresence().start()
  await vi.advanceTimersByTimeAsync(1)
  expect(api.reportPresence).toHaveBeenCalledWith('a', expect.any(String), 'MOBILE', '')
  hidden.mockReturnValue(true)
  await vi.advanceTimersByTimeAsync(65_000)
  expect(api.reportPresence).toHaveBeenCalledTimes(1)
  hidden.mockReturnValue(false)
  document.dispatchEvent(new Event('visibilitychange'))
  await vi.advanceTimersByTimeAsync(1)
  expect(api.reportPresence).toHaveBeenCalledTimes(2)
})
