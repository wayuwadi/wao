import type { Word, Language } from '@/api/lookup'
import { normalizeIpa } from '@/composables/lookupIpa'

export interface LookupInput {
  text: string
  action?: 'translate' | 'explain' | 'save'
  owner?: string
  anchor?: DOMRect
  context?: string
  word?: Word
  target?: Language
  translateOnly?: boolean
}
export function openLookup(input: LookupInput) {
  if (input.text.trim()) window.dispatchEvent(new CustomEvent('wao-lookup', { detail: input }))
}

export interface LookupOpenPanelPayload {
  text: string
  closeSelf: boolean
}

interface TauriInternalsLike {
  invoke?: <T = unknown>(cmd: string, args?: Record<string, unknown>) => Promise<T>
  transformCallback?: (callback: (payload: unknown) => void, once?: boolean) => number
  unregisterCallback?: (id: number) => void
}

interface TauriGlobalLike {
  core?: {
    invoke?: <T = unknown>(cmd: string, args?: Record<string, unknown>) => Promise<T>
  }
  event?: {
    listen?: (
      event: string,
      handler: (event: { payload?: unknown }) => void,
    ) => Promise<() => void>
  }
}

export async function invokeLookupOpenPanel(payload: LookupOpenPanelPayload): Promise<void> {
  const win = window as Window & {
    __TAURI__?: TauriGlobalLike
    __TAURI_INTERNALS__?: TauriInternalsLike
  }
  const invokeFn = win.__TAURI__?.core?.invoke ?? win.__TAURI_INTERNALS__?.invoke
  if (typeof invokeFn !== 'function') {
    throw new Error('当前客户端暂不支持打开主查词面板')
  }
  await invokeFn('lookup_open_panel', {
    text: payload.text,
    closeSelf: payload.closeSelf,
  })
}

function readOpenPanelText(payload: unknown): string {
  if (payload && typeof payload === 'object' && 'text' in payload) {
    const text = (payload as { text?: unknown }).text
    return typeof text === 'string' ? text : ''
  }
  return ''
}

export function listenLookupOpenPanel(
  handler: (payload: { text: string }) => void,
): () => void {
  let disposed = false
  let unlistenTauri: (() => void) | undefined

  const onDomEvent = (event: Event) => {
    const detail = (event as CustomEvent<unknown>).detail
    handler({ text: readOpenPanelText(detail) })
  }
  window.addEventListener('wao-lookup-open-panel', onDomEvent)
  window.addEventListener('lookup-open-panel', onDomEvent)

  const win = window as Window & {
    __TAURI__?: TauriGlobalLike
    __TAURI_INTERNALS__?: TauriInternalsLike
  }

  const tauriListen = win.__TAURI__?.event?.listen
  const internals = win.__TAURI_INTERNALS__
  const internalsInvoke = internals?.invoke
  const transformCallback = internals?.transformCallback

  if (typeof tauriListen === 'function') {
    void tauriListen('lookup-open-panel', (event) => {
      if (!disposed) handler({ text: readOpenPanelText(event?.payload) })
    })
      .then((unlisten) => {
        if (disposed) unlisten()
        else unlistenTauri = unlisten
      })
      .catch(() => {
        /* 浏览器或旧壳无事件通道时静默忽略 */
      })
  } else if (typeof internalsInvoke === 'function' && typeof transformCallback === 'function') {
    const callbackId = transformCallback((event) => {
      if (disposed) return
      const payload =
        event && typeof event === 'object' && 'payload' in event
          ? (event as { payload?: unknown }).payload
          : event
      handler({ text: readOpenPanelText(payload) })
    })
    void internalsInvoke<number>('plugin:event|listen', {
      event: 'lookup-open-panel',
      target: { kind: 'Any' },
      handler: callbackId,
    })
      .then((eventId) => {
        const stop = () => {
          void internalsInvoke('plugin:event|unlisten', {
            event: 'lookup-open-panel',
            eventId,
          })
          internals?.unregisterCallback?.(callbackId)
        }
        if (disposed) stop()
        else unlistenTauri = stop
      })
      .catch(() => {
        internals?.unregisterCallback?.(callbackId)
      })
  }

  return () => {
    disposed = true
    window.removeEventListener('wao-lookup-open-panel', onDomEvent)
    window.removeEventListener('lookup-open-panel', onDomEvent)
    unlistenTauri?.()
    unlistenTauri = undefined
  }
}
export function isPlainEscape(event: KeyboardEvent) {
  return (
    event.key === 'Escape' &&
    !event.repeat &&
    !event.defaultPrevented &&
    !event.metaKey &&
    !event.ctrlKey &&
    !event.altKey &&
    !event.shiftKey
  )
}
export function isImeComposing(event: KeyboardEvent, composing = false) {
  return composing || event.isComposing || event.keyCode === 229
}
export function lookupSentence(source: string, start: number, end: number) {
  const delimiter = /[。！？.!?\n]/
  const before =
    source
      .slice(Math.max(start - 300, 0), start)
      .split(delimiter)
      .pop() ?? ''
  const after = source.slice(end, end + 300).split(delimiter)[0] ?? ''
  const sentence = (before + source.slice(start, end) + after).trim()
  return sentence.length <= 1000 && sentence !== source.slice(start, end).trim() ? sentence : ''
}
export function defaultTarget(text: string): Language {
  return /[\u3400-\u9fff]/.test(text) ? 'EN' : 'ZH'
}
export function shortEnglish(text: string) {
  return (
    text.length <= 160 &&
    /^[a-z]+(?:[-’' \t]+[a-z]+)*$/i.test(text) &&
    text.split(/\s+/).length <= 8
  )
}
export function parseLookupDefinition(text: string) {
  let ipa: string | undefined
  const meaningLines: string[] = []
  const explainLines: string[] = []
  const exampleLines: string[] = []

  for (const rawLine of text.replace(/\r\n/g, '\n').split('\n')) {
    const line = rawLine.trim()
    if (!line) continue
    const ipaMatch = line.match(/^音标[：:]\s*(.+)$/i)
    if (ipaMatch) {
      const normalized = normalizeIpa(ipaMatch[1])
      if (normalized) ipa = normalized
      continue
    }
    const explainMatch = line.match(/^(?:解释|说明)[：:]\s*(.+)$/)
    if (explainMatch) {
      explainLines.push(explainMatch[1]!.trim())
      continue
    }
    if (/^(?:常用)?搭配[：:].+$/.test(line)) {
      exampleLines.push(line)
      continue
    }
    meaningLines.push(line)
  }

  const combined = meaningLines.join('\n').trim()
  const part = combined.match(
    /^(?:adj|adv|n|v|vt|vi|prep|conj|pron|det|interj|num|phr)\.(?=\s|[\u3400-\u9fff])/i,
  )?.[0]
  const body = part ? combined.slice(part.length).trimStart() : combined
  const at = body.search(/(?:常用)?搭配[：:]/)
  const meaning = at > 0 ? body.slice(0, at).trimEnd() : body
  if (at > 0) exampleLines.unshift(body.slice(at))

  return {
    ipa,
    part,
    meaning,
    explain: explainLines.join(' ').trim(),
    example: exampleLines.join('\n').trim(),
  }
}
export function readLookupSelection(): LookupInput | undefined {
  const el = document.activeElement
  if (el instanceof HTMLTextAreaElement && el.closest('.im-compose')) {
    const text = el.value.slice(el.selectionStart, el.selectionEnd).trim()
    if (text)
      return {
        text,
        anchor: el.getBoundingClientRect(),
        context: lookupSentence(el.value, el.selectionStart, el.selectionEnd),
      }
    return
  }
  const selection = window.getSelection()
  if (!selection || selection.isCollapsed || selection.rangeCount !== 1) return
  const range = selection.getRangeAt(0)
  const node = range.startContainer
  const origin = node instanceof Element ? node : node.parentElement
  const root = origin?.closest(
    '[data-lookup-reader],.im-bubble .im-formatted,.im-bubble .im-body,.im-compose [contenteditable="true"]',
  )
  if (
    !root ||
    !root.contains(range.endContainer) ||
    origin?.closest('button, input, [data-lookup-ignore]')
  )
    return
  const text = range.toString().trim()
  if (!text) return
  const context =
    node === range.endContainer && node.nodeType === Node.TEXT_NODE
      ? lookupSentence(node.textContent ?? '', range.startOffset, range.endOffset)
      : ''
  return { text, context, anchor: range.getBoundingClientRect() }
}
