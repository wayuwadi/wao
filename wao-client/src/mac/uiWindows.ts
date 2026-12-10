// The native host rechecks window labels at activation. New or unresponsive
// windows postpone activation. A saved peer stays inert until reload or cancel.
const channelName = 'wao-ui-activation-v1'
type Request = { type: 'prepare' | 'cancel' | 'answer'; token: string; label?: string; saved?: boolean }

export function protectUiWindow(label: string, save: () => Promise<boolean>) {
  const channel = new BroadcastChannel(channelName)
  let held = ''
  let releaseTimer: ReturnType<typeof setTimeout>
  function release() {
    held = ''
    document.body.inert = false
    clearTimeout(releaseTimer)
  }
  channel.onmessage = async ({ data }: MessageEvent<Request>) => {
    if (data.type === 'cancel' && held === data.token) release()
    if (data.type !== 'prepare' || held) return
    held = data.token
    document.body.inert = true
    releaseTimer = setTimeout(release, 45000)
    let saved = false
    try { saved = await save() } catch { /* caller keeps the current UI */ }
    if (held !== data.token) return
    channel.postMessage({ type: 'answer', token: held, label, saved })
    if (!saved) release()
  }
  window.addEventListener('pagehide', () => { release(); channel.close() }, { once: true })
}

export async function withSavedWindows(labels: string[], activate: () => Promise<void>) {
  if (!labels.length) return activate()
  const channel = new BroadcastChannel(channelName)
  const token = crypto.randomUUID()
  const pending = new Set(labels)
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    await new Promise<void>((resolve, reject) => {
      timer = setTimeout(() => reject(Error('其他窗口未确认保存，请稍后重试')), 30000)
      channel.onmessage = ({ data }: MessageEvent<Request>) => {
        if (data.type !== 'answer' || data.token !== token || !data.label || !pending.delete(data.label)) return
        if (!data.saved) reject(Error('其他窗口有未保存的内容，请先处理'))
        else if (!pending.size) resolve()
      }
      channel.postMessage({ type: 'prepare', token })
    })
    await activate()
  } finally {
    clearTimeout(timer)
    channel.postMessage({ type: 'cancel', token })
    channel.close()
  }
}
