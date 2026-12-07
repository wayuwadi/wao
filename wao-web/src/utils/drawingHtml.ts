import { createElement, useEffect, useMemo, useState } from 'react'
import type { ExcalidrawEmbeddableElement } from '@excalidraw/excalidraw/element/types'
import type { AppState } from '@excalidraw/excalidraw/types'
import { isDesktopWorkspace } from './desktopWorkspace'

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

export function htmlDocument(source: string, interactive: boolean, hash: string) {
  const policy = "default-src 'none'; base-uri 'none'; form-action 'none'; img-src data: blob:; font-src data:; style-src 'unsafe-inline'; script-src " +
    (interactive ? "'unsafe-inline'" : "'none'")
  // Set the fragment before page scripts run. Never interpolate raw input into a script.
  const anchor = interactive && hash
    ? `<script>location.hash=${JSON.stringify(hash).replace(/</g, '\\u003c')};document.addEventListener('DOMContentLoaded',()=>document.getElementById(decodeURIComponent(location.hash.slice(1)))?.scrollIntoView())</script>`
    : ''
  return `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${policy}"><meta name="referrer" content="no-referrer">` +
    anchor + source.replace(/^\s*<!doctype html\s*>/i, '')
}

function HtmlFrame({ link, page, active }: { link: string; page?: HtmlPage; active: boolean }) {
  const desktop = isDesktopWorkspace()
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
  return createElement('iframe', {
    className: active ? 'excalidraw__embeddable wao-html-active' : 'excalidraw__embeddable', title: page?.name ?? link,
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
