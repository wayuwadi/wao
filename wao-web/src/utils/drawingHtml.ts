import { createElement, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { ExcalidrawEmbeddableElement } from '@excalidraw/excalidraw/element/types'
import type { AppState } from '@excalidraw/excalidraw/types'
import { isDesktopWorkspace } from './desktopWorkspace'
import { desktopHost } from './desktopHost'
import { htmlDocument } from './htmlDocument'
export { htmlDocument } from './htmlDocument'

export function desktopDrawingFrame() {
  return Boolean(desktopHost()) && (
    (location.protocol === 'tauri:' && location.host === 'localhost') ||
    location.origin === 'http://tauri.localhost'
  )
}

export function staticDesktopHtml() {
  return !desktopDrawingFrame() && (Boolean(desktopHost()) || isDesktopWorkspace())
}

export const htmlLimit = 5 * 1024 * 1024
const localPage = 'https://wao-html.invalid/page'
export type HtmlPage = { name: string; source: string }
export type HtmlInput = { link: string; page?: HtmlPage }

export function htmlAddress(value: string) {
  try {
    const url = new URL(value.trim())
    if (url.protocol === 'file:' && /\.html?$/i.test(url.pathname)) return localPage + url.hash
    if (/^https?:$/.test(url.protocol) && !url.username && !url.password) return url.href
  } catch { /* Invalid or relative address. */ }
  return ''
}

export function localHtmlLink(hash: string) {
  const url = new URL(localPage)
  url.hash = hash.trim()
  return url.href
}

export function isLocalHtml(link: string) {
  return htmlAddress(link).split('#')[0] === localPage
}

export function readHtmlPage(element: ExcalidrawEmbeddableElement): HtmlPage | undefined {
  const page = element.customData?.waoHtml
  if (isLocalHtml(element.link ?? '') && typeof page?.name === 'string' && typeof page.source === 'string' &&
    page.source.trim() && page.source.length <= htmlLimit) return page
}

// Keep absolute paths out of snapshots, including links entered with the native embed tool.
export function persistedEmbed<T extends ExcalidrawEmbeddableElement>(element: T) {
  const link = element.link ?? ''
  if (isLocalHtml(link)) return { ...element, link: htmlAddress(link) }
  if (!element.customData?.waoHtml) return element
  const customData = { ...element.customData }
  delete customData.waoHtml
  return { ...element, customData }
}

// srcdoc inherits the desktop shell's script policy. The desktop frame has a
// separate response policy, no same-origin access, and no desktop bridge.
function DesktopHtmlFrame({ html, link, title, className }: {
  html?: string; link: string; title: string; className: string
}) {
  const frame = useRef<HTMLIFrameElement>(null)
  const token = useMemo(() => crypto.getRandomValues(new Uint32Array(4)).join('-'), [html, link])
  useLayoutEffect(() => {
    function ready(event: MessageEvent) {
      if (!frame.current || event.source !== frame.current.contentWindow ||
          event.data?.drawingFrame !== token || !event.ports[0]) return
      window.removeEventListener('message', ready)
      event.ports[0].postMessage(html ? { html } : { url: link })
      event.ports[0].close()
    }
    window.addEventListener('message', ready)
    return () => window.removeEventListener('message', ready)
  }, [token, html, link])
  return createElement('iframe', { key: token, ref: frame, title, className,
    sandbox: 'allow-scripts', referrerPolicy: 'no-referrer', src: '/_wao/drawing-frame#' + token })
}

function HtmlFrame({ link, page, active }: { link: string; page?: HtmlPage; active: boolean }) {
  const desktop = staticDesktopHtml()
  const [started, setStarted] = useState<string>()
  const content = page?.source ?? link
  const interactive = !desktop && (active || started === content)
  useEffect(() => { if (active) setStarted(content) }, [active, content])
  const srcDoc = useMemo(() => page ? htmlDocument(page.source, interactive, new URL(link).hash) : undefined,
    [page?.source, interactive, link])
  const hint = (text: string) => createElement('div', { className: 'wao-html-hint' }, text)
  if (isLocalHtml(link) && !page) return hint('选中此框，点击「导入 HTML」选择本机文件')
  if (!page && desktop) return hint('桌面版仅预览本机 HTML，请在网页版打开在线页面')
  if (!page && !interactive) return hint('双击加载网页 · ' + new URL(link).hostname)
  const className = active ? 'excalidraw__embeddable wao-html-active' : 'excalidraw__embeddable'
  const title = page?.name ?? link
  if (interactive && desktopDrawingFrame()) return createElement(DesktopHtmlFrame, { html: srcDoc, link, title, className })
  return createElement('iframe', {
    className, title,
    sandbox: interactive ? 'allow-scripts' : '', referrerPolicy: 'no-referrer',
    key: interactive ? 'live' : 'preview',
    srcDoc, src: page ? undefined : link,
  })
}

export function renderHtmlEmbed(element: ExcalidrawEmbeddableElement, state: AppState) {
  const link = htmlAddress(element.link ?? '')
  if (!link) return createElement('span', null, '无效的页面地址')
  const active = state.activeEmbeddable
  return createElement(HtmlFrame, { key: link, link, page: readHtmlPage(element),
    active: active?.element.id === element.id && active.state === 'active' })
}

function SharedHtmlFrame({ link, page, active }: { link: string; page: HtmlPage; active: boolean }) {
  const [started, setStarted] = useState<string>()
  const content = page.source
  const interactive = active || started === content
  useEffect(() => { if (active) setStarted(content) }, [active, content])
  const srcDoc = useMemo(() => htmlDocument(page.source, interactive, new URL(link).hash),
    [page.source, interactive, link])
  const className = active ? 'excalidraw__embeddable wao-html-active' : 'excalidraw__embeddable'
  return createElement('iframe', {
    className,
    title: page.name || 'HTML',
    sandbox: interactive ? 'allow-scripts' : '',
    referrerPolicy: 'no-referrer',
    key: interactive ? 'live' : 'preview',
    srcDoc,
  })
}

export function renderSharedHtmlEmbed(element: ExcalidrawEmbeddableElement, state: AppState) {
  const link = htmlAddress(element.link ?? '')
  const page = link && isLocalHtml(link) ? readHtmlPage(element) : undefined
  if (!page) return createElement('div', { className: 'wao-html-hint' }, '此嵌入内容未在公开分享中开放')
  const active = state.activeEmbeddable
  return createElement(SharedHtmlFrame, {
    key: link,
    link,
    page,
    active: active?.element.id === element.id && active.state === 'active',
  })
}
