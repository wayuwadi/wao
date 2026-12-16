import { chatLinkUrl, chatSharedNoteToken } from './chatLinks'
import { webCard } from './chatWebCard'
import { publicOrigin, taskShareTarget } from './share'

type LinkDetail =
  | { kind: 'task'; taskId: string; subId?: string }
  | { kind: 'event'; date: string }
  | { kind: 'drawing' | 'note' | 'document' }

export type ChatCardLink = (LinkDetail & { href: string; label: string; title: string })
  | NonNullable<ReturnType<typeof webCard>>

function linkDetail(url: URL): LinkDetail | undefined {
  const shared = taskShareTarget(url.href)
  if (shared) return { kind: 'task', ...shared }
  const params = url.searchParams
  const taskId = params.get('task')
  if (url.pathname === '/todo' && taskId) return { kind: 'task', taskId, subId: params.get('sub') || undefined }
  if (url.pathname === '/notes' && params.get('note')) return { kind: 'note' }
  if (chatSharedNoteToken(url) || (/^\/kb\/[^/]+$/.test(url.pathname) && params.get('doc'))) return { kind: 'document' }
  if ((url.pathname === '/drawings' && params.get('drawing')) ||
    (url.pathname === '/s/drawing' && /^#[\w-]+$/.test(url.hash))) return { kind: 'drawing' }
  const date = params.get('date')
  if (url.pathname === '/calendar' && date && /^\d{4}-\d{2}-\d{2}$/.test(date)
    && (params.get('importantDateId') || params.get('holidayCode'))) return { kind: 'event', date }
}

const titles = {
  task: '待办详情', note: '小记详情', document: '分享的文档', drawing: '分享的草图', event: '日程事项',
}

// 只替换单独的链接。保留图文混排、代码、引用和链接前后的说明。
export function chatCardLink(body: string, safeHtml: string): ChatCardLink | undefined {
  let href = body.trim()
  let label = ''
  if (safeHtml) {
    if (!/https?:\/\//i.test(safeHtml)) return
    const root = document.createElement('div')
    root.innerHTML = safeHtml
    const line = root.childNodes.length === 1 && root.firstElementChild?.tagName === 'P'
      ? root.firstElementChild : root
    if (line.childNodes.length !== 1) return
    const anchor = line.firstElementChild
    if (anchor) {
      if (anchor.tagName !== 'A' || anchor.children.length) return
      href = anchor.getAttribute('href') || ''
      label = anchor.textContent.trim()
      if (/^https?:\/\//i.test(label)) {
        if (chatLinkUrl(label)?.href !== chatLinkUrl(href)?.href) return
        label = ''
      }
    } else href = line.textContent.trim()
  }
  if (!/^https?:\/\//i.test(href) || /[\s<>"'，。！？；、【】《》]|[.,!?:;]$/.test(href)) return
  const url = chatLinkUrl(href)
  if (!url) return
  if (url.origin !== publicOrigin()) return webCard(url, href, label)
  const detail = linkDetail(url)
  if (!detail) return
  const fallback = detail.kind === 'task' && detail.subId ? '子任务详情' : titles[detail.kind]
  return { ...detail, href, label, title: label || fallback }
}

// 群机器人沿用服务端生成的首段标题和富文本正文，无法识别时交回普通消息。
export function chatBotCard(safeHtml: string) {
  const root = document.createElement('div')
  root.innerHTML = safeHtml
  const header = root.firstElementChild
  if (!header?.matches('p') || header.childNodes.length !== 1 || !header.firstElementChild?.matches('strong')) return
  const title = header.textContent.trim()
  header.remove()
  if (title && root.childElementCount) return { title, html: root.innerHTML }
}
