import { expect, it, vi } from 'vitest'
import { withSavedWindows } from './uiWindows'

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
