import { publicOrigin } from './share'

export const CHAT_LINK_ICONS = {
  'ri-links-line': { label: '链接', tone: 'neutral' },
  'ri-file-text-line': { label: '文档', tone: 'accent' },
  'ri-book-2-line': { label: '知识库', tone: 'accent' },
  'ri-sticky-note-line': { label: '小记', tone: 'warning' },
  'ri-checkbox-circle-line': { label: '待办', tone: 'success' },
  'ri-bookmark-line': { label: '书签', tone: 'accent' },
  'ri-star-line': { label: '星标', tone: 'warning' },
} as const

export type ChatLinkIcon = keyof typeof CHAT_LINK_ICONS
export const DEFAULT_CHAT_LINK_ICON: ChatLinkIcon = 'ri-links-line'

export function isChatLinkIcon(icon: unknown): icon is ChatLinkIcon {
  return typeof icon === 'string' && Object.prototype.hasOwnProperty.call(CHAT_LINK_ICONS, icon)
}

export const CHAT_LINK_CHANNEL = 'wao.workspace.chat-links'

export type ChatLinkTarget = { title: string; icon: ChatLinkIcon } & (
  | { kind: 'workspace'; path: string }
  | { kind: 'preview'; url: string }
)

export function chatLinkUrl(href: string): URL | null {
  try {
    const url = new URL(href)
    return /^https?:$/.test(url.protocol) && url.hostname && !url.username && !url.password ? url : null
  } catch {
    return null
  }
}

export function isFeishuLink(url: URL): boolean {
  return url.protocol === 'https:' && /(?:^|\.)(?:feishu\.cn|larksuite\.com)$/.test(url.hostname)
}

export function feishuLinkIcon(url: URL): ChatLinkIcon | undefined {
  if (!isFeishuLink(url)) return
  const segment = url.pathname.split('/')[1]
  if (segment === 'wiki') return 'ri-book-2-line'
  if (segment === 'note' || segment === 'mindnote') return 'ri-sticky-note-line'
  if (['doc', 'docx', 'sheets', 'base', 'slides', 'minutes', 'drive'].includes(segment ?? '')) return 'ri-file-text-line'
}

export function chatSharedNoteToken(url: URL): string | undefined {
  if (url.origin !== publicOrigin()) return
  return url.pathname.match(/^\/s\/n\/([\w-]+)\/?$/)?.[1] ??
    url.pathname.match(/^\/api\/share\/notes\/([\w-]+)(?:\.md)?$/)?.[1]
}

/** Ordinary browser anchors keep native middle-click and modified-click behavior. */
export function openChatLinkInBrowser(href: string, event?: MouseEvent) {
  const url = chatLinkUrl(href)
  if (!url || event?.defaultPrevented) return
  if (window.waoOpenExternalLink) {
    event?.preventDefault()
    return window.waoOpenExternalLink(url.href)
  }
  if (!event) window.open(url.href, '_blank', 'noopener,noreferrer')
}
