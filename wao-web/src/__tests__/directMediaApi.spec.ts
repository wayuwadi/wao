import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  dispatchDirectMediaEvent,
  isScreenShareConflict,
  normalizeDirectMediaState,
  parseDirectMediaEvent,
  sendDirectMediaOfflineKeepalive,
  subscribeDirectMediaEvents,
} from '@/api/directMedia'
import { connectConversationEvents } from '@/api/conversationEvents'
import {
  canOpenPrivacySettings,
  detectNativeScreenCapture,
  listenSystemStop,
  openPrivacySettings,
} from '@/services/directMediaBridge'

class FakeEventSource {
  static last: FakeEventSource | null = null
  listeners = new Map<string, Array<(event: MessageEvent) => void>>()
  closed = false
  constructor(public url: string) {
    FakeEventSource.last = this
  }
  addEventListener(name: string, cb: (event: MessageEvent) => void) {
    this.listeners.set(name, [...(this.listeners.get(name) ?? []), cb])
  }
  removeEventListener(name: string, cb: (event: MessageEvent) => void) {
    this.listeners.set(name, (this.listeners.get(name) ?? []).filter((item) => item !== cb))
  }
  emit(name: string, data: unknown) {
    for (const cb of this.listeners.get(name) ?? []) cb({ data: JSON.stringify(data) } as MessageEvent)
  }
  close() {
    this.closed = true
  }
}

afterEach(() => {
  vi.unstubAllGlobals()
  delete window.waoDirectMedia
})

describe('direct-media 信令契约', () => {
  it('解析 state / signal / takeover 三类 SSE 载荷并拒绝畸形数据', () => {
    const state = parseDirectMediaEvent(
      JSON.stringify({
        roomId: 'r1',
        event: 'state',
        data: {
          participants: [
            { memberId: 'bob', sessionId: 's', cameraOn: true, screenOn: false, audioOn: false, watching: true, updatedAt: 3 },
            { sessionId: 'no-member' },
          ],
          iceServers: [{ urls: ['stun:a', 7] }, { urls: '' }, { urls: 'turn:b', username: 'u', credential: 'c' }],
        },
      }),
    )
    expect(state).toEqual({
      roomId: 'r1',
      event: 'state',
      data: {
        roomId: 'r1',
        participants: [
          { memberId: 'bob', sessionId: 's', cameraOn: true, screenOn: false, audioOn: false, watching: true, updatedAt: 3 },
        ],
        iceServers: [{ urls: ['stun:a'] }, { urls: 'turn:b', username: 'u', credential: 'c' }],
        callId: null,
        startedAt: null,
      },
    })
    expect(
      parseDirectMediaEvent({
        roomId: 'r1',
        event: 'signal',
        data: { fromSessionId: 'a', toMemberId: 'b', kind: 'offer', payload: { x: 1 } },
      }),
    ).toMatchObject({ event: 'signal', data: { kind: 'offer', fromSessionId: 'a', payload: { x: 1 } } })
    expect(
      parseDirectMediaEvent({ roomId: 'r1', event: 'takeover', data: { oldSessionId: 'old', newSessionId: 'new' } }),
    ).toMatchObject({ event: 'takeover', data: { oldSessionId: 'old', newSessionId: 'new' } })
    expect(parseDirectMediaEvent('{bad json')).toBeNull()
    expect(parseDirectMediaEvent({ roomId: 'r1', event: 'signal', data: { fromSessionId: 'a', kind: 'hack' } })).toBeNull()
    expect(parseDirectMediaEvent({ roomId: '', event: 'state', data: {} })).toBeNull()
    expect(parseDirectMediaEvent({ roomId: 'r1', event: 'takeover', data: {} })).toBeNull()
    expect(normalizeDirectMediaState(null, 'r9')).toEqual({
      roomId: 'r9',
      participants: [],
      iceServers: [],
      callId: null,
      startedAt: null,
    })
  })

  it('复用 /api/conversations/events 总线：监听 direct-media 事件并在关闭时解绑', () => {
    vi.stubGlobal('EventSource', FakeEventSource)
    const received: unknown[] = []
    const close = connectConversationEvents(() => undefined, undefined, {
      onDirectMedia: (event) => received.push(event),
    })
    const source = FakeEventSource.last!
    expect(source.url).toBe('/api/conversations/events')
    source.emit('direct-media', { roomId: 'r1', event: 'takeover', data: { oldSessionId: 'old' } })
    source.emit('direct-media', { roomId: 'r1', event: 'unknown', data: {} })
    expect(received).toEqual([{ roomId: 'r1', event: 'takeover', data: { memberId: '', oldSessionId: 'old', newSessionId: '' } }])
    close()
    expect(source.closed).toBe(true)
    expect(source.listeners.get('direct-media')).toEqual([])
  })

  it('事件总线：订阅者异常互不影响，取消订阅后不再收到', () => {
    const seen: string[] = []
    const offBad = subscribeDirectMediaEvents(() => {
      throw new Error('boom')
    })
    const offGood = subscribeDirectMediaEvents((event) => seen.push(event.roomId))
    dispatchDirectMediaEvent({ roomId: 'r1', event: 'takeover', data: { memberId: '', oldSessionId: 'o', newSessionId: '' } })
    offGood()
    offBad()
    dispatchDirectMediaEvent({ roomId: 'r2', event: 'takeover', data: { memberId: '', oldSessionId: 'o', newSessionId: '' } })
    expect(seen).toEqual(['r1'])
  })

  it('关窗下线使用 fetch keepalive 携带全部关闭的 presence', () => {
    const fetchMock = vi.fn(async () => new Response(null))
    vi.stubGlobal('fetch', fetchMock)
    sendDirectMediaOfflineKeepalive('room 1', 'session-1')
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/conversations/room%201/media/presence',
      expect.objectContaining({ method: 'POST', keepalive: true, credentials: 'include' }),
    )
    const body = JSON.parse((fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].body as string)
    expect(body).toEqual({ sessionId: 'session-1', cameraOn: false, screenOn: false, audioOn: false, watching: false })
  })

  it('仅 HTTP 409 视为屏幕共享冲突', () => {
    expect(isScreenShareConflict({ response: { status: 409 } })).toBe(true)
    expect(isScreenShareConflict({ status: 409 })).toBe(true)
    expect(isScreenShareConflict({ response: { status: 403 } })).toBe(false)
    expect(isScreenShareConflict(new Error('x'))).toBe(false)
  })
})

describe('window.waoDirectMedia 桥接降级', () => {
  it('没有桥接或能力不完整时回退浏览器路径', async () => {
    expect(await detectNativeScreenCapture()).toBe(false)
    window.waoDirectMedia = { getCapabilities: async () => ({ nativeScreenCapture: true }) }
    expect(await detectNativeScreenCapture()).toBe(false)
    expect(canOpenPrivacySettings()).toBe(false)
    expect(await openPrivacySettings('screen')).toBe(false)
    expect(listenSystemStop(() => undefined)).toBeTypeOf('function')
  })

  it('能力声明 nativeScreenCapture=false 时同样回退', async () => {
    window.waoDirectMedia = {
      getCapabilities: async () => ({ nativeScreenCapture: false }),
      listScreenSources: async () => [],
      startScreenCapture: async () => ({ captureId: 'c', width: 1, height: 1 }),
      onScreenFrame: () => () => undefined,
    }
    expect(await detectNativeScreenCapture()).toBe(false)
  })

  it('完整桥接：检测通过，并可打开系统隐私设置、监听系统停止', async () => {
    const openPrivacy = vi.fn(async () => undefined)
    let stop: ((reason: 'sleep' | 'lock' | 'window-close' | 'logout') => void) | undefined
    window.waoDirectMedia = {
      getCapabilities: async () => ({ nativeScreenCapture: true }),
      listScreenSources: async () => [],
      startScreenCapture: async () => ({ captureId: 'c', width: 1, height: 1 }),
      onScreenFrame: () => () => undefined,
      openPrivacySettings: openPrivacy,
      onSystemStopRequested: (cb) => {
        stop = cb
        return () => undefined
      },
    }
    expect(await detectNativeScreenCapture()).toBe(true)
    expect(await openPrivacySettings('camera')).toBe(true)
    expect(openPrivacy).toHaveBeenCalledWith('camera')
    const reasons: string[] = []
    listenSystemStop((reason) => reasons.push(reason))
    stop?.('sleep')
    expect(reasons).toEqual(['sleep'])
  })
})
