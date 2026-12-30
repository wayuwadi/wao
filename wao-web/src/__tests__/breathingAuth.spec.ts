import { beforeEach, describe, expect, it, vi, afterEach } from 'vitest'
import {
  safeAuthTarget,
  saveAuthHandoff,
  receiveAuthHandoff,
  clearAuthHandoff,
  authReturnTarget,
} from '@/composables/breathingAuth'

beforeEach(() => {
  sessionStorage.clear()
  clearAuthHandoff()
  vi.useFakeTimers()
  vi.setSystemTime(1000000)
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})
describe('有边界的认证返回目标', () => {
  it('保存目标，匹配 state 后一次性恢复，过期或错误 state 均拒绝', () => {
    expect(saveAuthHandoff('/todo?view=board', 'https://auth.example/authorize?state=nonce')).toBe(
      true,
    )
    vi.advanceTimersByTime(120000)
    receiveAuthHandoff('nonce')
    expect(sessionStorage.length).toBe(0)
    expect(authReturnTarget()).toBe('/todo?view=board')
    receiveAuthHandoff('nonce')
    expect(authReturnTarget()).toBe('/')
  })
  it.each(['wrong', 'expired'])('拒绝 %s 回调', (reason) => {
    saveAuthHandoff('/notes', 'https://auth.example/?state=nonce')
    if (reason === 'expired') vi.advanceTimersByTime(600001)
    receiveAuthHandoff(reason === 'wrong' ? 'other' : 'nonce')
    expect(authReturnTarget()).toBe('/')
  })
  it('保存受保护目标的查询和 hash，默认回调保持工作区首页兼容性', () => {
    saveAuthHandoff('/?run=run-1&console=1#details', 'https://auth.example/?state=n')
    receiveAuthHandoff('n')
    expect(authReturnTarget()).toBe('/?run=run-1&console=1#details')
    clearAuthHandoff()
    expect(authReturnTarget()).toBe('/')
  })
  it.each([
    'https://evil.test',
    '//evil.test',
    '/\\evil.test',
    '/auth/claim',
    '/login?redirect=/login',
    '/breathe',
    '/connection-recovery',
    '/\ninvalid',
  ])('拒绝危险/循环目标 %s', (target) => {
    expect(safeAuthTarget(target)).toBe('/')
  })
  it('损坏与禁用的存储不抛错，不伪报可恢复', () => {
    sessionStorage.setItem('wao-auth-handoff:v1', '{bad')
    expect(() => receiveAuthHandoff('x')).not.toThrow()
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('denied')
    })
    expect(saveAuthHandoff('/todo', 'https://auth.example/?state=n')).toBe(false)
  })
})
