import { expect, it, vi } from 'vitest'
import { savePeerWindowsBestEffort, windowNames, withSavedWindows } from './uiWindows'

it('升级只提示保存失败的窗口，取消后释放其他已保存窗口', async () => {
  const peer = new BroadcastChannel('wao-ui-activation-v1')
  const apply = vi.fn()
  const confirm = vi.fn(async () => false)
  const cancelled = Promise.withResolvers<void>()
  peer.onmessage = ({ data }) => {
    if (data.type === 'cancel') cancelled.resolve()
    if (data.type !== 'prepare') return
    peer.postMessage({ type: 'answer', token: 'stale', label: 'chat-1', saved: true })
    peer.postMessage({ type: 'answer', token: data.token, label: 'chat-1', saved: false })
    peer.postMessage({ type: 'answer', token: data.token, label: 'reader-1', saved: true })
  }
  try {
    await withSavedWindows(['reader-1', 'chat-1'], apply, confirm)
    await cancelled.promise
    expect(confirm).toHaveBeenCalledExactlyOnceWith(['chat-1'])
    expect(apply).not.toHaveBeenCalled()
  } finally { peer.close() }
})

it('waits for every open window and preserves unsaved work on refusal', async () => {
  const peer = new BroadcastChannel('wao-ui-activation-v1')
  const apply = vi.fn()
  peer.onmessage = ({ data }) => {
    if (data.type === 'prepare') {
      for (const [label, saved] of [['reader-1', true], ['chat-1', false]]) {
        peer.postMessage({ type: 'answer', token: data.token, label, saved })
      }
    }
  }
  try {
    await expect(withSavedWindows(['reader-1', 'chat-1'], apply)).rejects.toThrow('未保存')
    expect(apply).not.toHaveBeenCalled()
  } finally { peer.close() }
})

it('refreshes after acknowledgements from the current windows', async () => {
  const peer = new BroadcastChannel('wao-ui-activation-v1')
  const apply = vi.fn().mockResolvedValue(undefined)
  peer.onmessage = ({ data }) => {
    if (data.type === 'prepare') peer.postMessage({ type: 'answer', token: data.token, label: 'chat-1', saved: true })
  }
  try {
    await withSavedWindows(['chat-1'], apply)
    expect(apply).toHaveBeenCalledOnce()
  } finally { peer.close() }
})

it('升级静默保存其他窗口时，保存失败或超时都不阻断', async () => {
  vi.useFakeTimers()
  const peer = new BroadcastChannel('wao-ui-activation-v1')
  peer.onmessage = ({ data }) => {
    if (data.type === 'prepare') {
      peer.postMessage({ type: 'answer', token: data.token, label: 'chat-1', saved: false })
    }
  }
  try {
    const pending = savePeerWindowsBestEffort(['chat-1', 'quick-note-1'], 1500)
    await vi.advanceTimersByTimeAsync(1500)
    await expect(pending).resolves.toBeUndefined()
  } finally {
    peer.close()
    vi.useRealTimers()
  }
})

it('草图独立窗在升级保护回调中收到 upgrade=true，放行且不锁死页面', async () => {
  const { protectUiWindow } = await import('./uiWindows')
  const listeners = new Map<string, () => void>()
  const fakeBody = { inert: false }
  vi.stubGlobal('document', { body: fakeBody })
  vi.stubGlobal('window', { addEventListener: (event: string, fn: () => void) => listeners.set(event, fn) })
  const save = vi.fn(async (upgrade: boolean) => upgrade)
  protectUiWindow('drawing-test-1', save)
  try {
    await savePeerWindowsBestEffort(['drawing-test-1'], 500)
    expect(save).toHaveBeenCalledExactlyOnceWith(true)
    await vi.waitFor(() => expect(fakeBody.inert).toBe(false))
  } finally {
    listeners.get('pagehide')?.()
    vi.unstubAllGlobals()
  }
})

it('windowNames 返回悬浮窗的友好中文名称', () => {
  expect(windowNames(['floating-todo-a', 'floating-calendar-b', 'floating-vault-c', 'floating-other-d'])).toBe(
    '待办悬浮窗、日程悬浮窗、密码本悬浮窗、悬浮窗口',
  )
})
