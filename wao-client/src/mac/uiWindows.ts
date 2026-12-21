// The native host rechecks window labels at activation. Only a full app
// upgrade can request consent to continue without all acknowledgements.
const channelName = 'wao-ui-activation-v1'
type Request = { type: 'prepare' | 'hold' | 'cancel' | 'answer'; token: string; label?: string; saved?: boolean; labels?: string[]; upgrade?: boolean }

export function windowNames(labels: string[]) {
  const names = [
    ['quick-note-', '快速小记'], ['drawing-', '草图'], ['chat-', '消息'], ['reader-', '阅读'],
    ['lookup-', '查词'], ['floating-todo-', '待办悬浮窗'], ['floating-calendar-', '日程悬浮窗'],
    ['floating-vault-', '密码本悬浮窗'], ['floating-', '悬浮窗口'],
    ['screenshot-overlay-', '截图或录屏'], ['screenshot-pin-', '贴图'],
  ] as const
  return [...new Set(labels.map(label => names.find(([prefix]) => label.startsWith(prefix))?.[1] ?? '其他窗口'))].join('、')
}

export function upgradePrompt(labels: string[]) {
  const has = (prefix: string) => labels.some(label => label.startsWith(prefix))
  const saves: string[] = []
  if (has('screenshot-overlay-')) {
    saves.push('截图和录屏将结束，已选内容存到「下载」。')
  }
  if (has('screenshot-pin-')) {
    saves.push('贴图会在下次解锁后恢复。')
  }
  if (has('lookup-')) {
    saves.push('未提交的文字会保留到下次查词。')
  }
  return saves.length ? { title: '关闭工具并重启升级？', detail: saves.join('') } : null
}

export function protectUiWindow(label: string, save: (upgrade: boolean) => Promise<boolean>, tool = false) {
  const channel = new BroadcastChannel(channelName)
  let held = ''
  let releaseTimer: ReturnType<typeof setTimeout>
  function release() {
    held = ''
    document.body.inert = false
    clearTimeout(releaseTimer)
  }
  function hold() {
    clearTimeout(releaseTimer)
    releaseTimer = setTimeout(release, 45000)
  }
  channel.onmessage = async ({ data }: MessageEvent<Request>) => {
    if (data.type === 'cancel' && held === data.token) release()
    if (data.type === 'hold' && held && held === data.token) hold()
    if (data.type !== 'prepare' || held || (data.labels && !data.labels.includes(label))) return
    if (tool && (!data.upgrade || !data.labels)) return
    held = data.token
    document.body.inert = true
    hold()
    let saved = false
    try { saved = await save(data.upgrade === true) } catch { /* caller keeps the current UI */ }
    if (held !== data.token) return
    channel.postMessage({ type: 'answer', token: held, label, saved })
    if (!saved) release()
  }
  window.addEventListener('pagehide', () => { release(); channel.close() }, { once: true })
}

export async function withSavedWindows(
  labels: string[],
  activate: () => Promise<void>,
  confirmUpgrade?: (unconfirmed: string[]) => Promise<boolean>,
) {
  if (!labels.length) return activate()
  const channel = new BroadcastChannel(channelName)
  const token = crypto.randomUUID()
  const pending = new Set(labels)
  const failed: string[] = []
  let timer: ReturnType<typeof setTimeout> | undefined
  let keepHeld: ReturnType<typeof setInterval> | undefined
  try {
    await new Promise<void>((resolve, reject) => {
      timer = confirmUpgrade
        ? setTimeout(resolve, 10000)
        : setTimeout(() => reject(Error('其他窗口未确认保存，请稍后重试')), 30000)
      channel.onmessage = ({ data }: MessageEvent<Request>) => {
        if (data.type !== 'answer' || data.token !== token || !data.label || !pending.delete(data.label)) return
        if (!data.saved) {
          if (!confirmUpgrade) return reject(Error('其他窗口有未保存的内容，请先处理'))
          failed.push(data.label)
        }
        if (!pending.size) resolve()
      }
      channel.postMessage({ type: 'prepare', token, labels, upgrade: !!confirmUpgrade })
    })
    if (confirmUpgrade && (pending.size || failed.length)) {
      // A user may take longer than the peer's fail-safe timeout to decide.
      keepHeld = setInterval(() => channel.postMessage({ type: 'hold', token }), 15000)
      if (!await confirmUpgrade([...failed, ...pending])) return
    }
    await activate()
  } finally {
    clearInterval(keepHeld)
    clearTimeout(timer)
    channel.postMessage({ type: 'cancel', token })
    channel.close()
  }
}

export async function savePeerWindowsBestEffort(labels: string[], timeoutMs = 1500) {
  if (!labels.length) return
  const channel = new BroadcastChannel(channelName)
  const token = crypto.randomUUID()
  const pending = new Set(labels)
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    await new Promise<void>((resolve) => {
      timer = setTimeout(resolve, timeoutMs)
      channel.onmessage = ({ data }: MessageEvent<Request>) => {
        if (data.type !== 'answer' || data.token !== token || !data.label || !pending.delete(data.label)) return
        if (!pending.size) resolve()
      }
      channel.postMessage({ type: 'prepare', token, labels, upgrade: true })
    })
  } finally {
    clearTimeout(timer)
    channel.postMessage({ type: 'cancel', token })
    channel.close()
  }
}
