import { useRouter } from 'vue-router'
import { useSessionStore } from '@/stores/session'
import { useDataStore } from '@/stores/data'
import { useChatLinkTabs } from '@/stores/chatLinkTabs'
import { MODULES } from '@/config/nav'
import { publicOrigin, taskShareTarget } from '@/utils/share'
import {
  CHAT_LINK_CHANNEL, DEFAULT_CHAT_LINK_ICON, chatLinkUrl, chatSharedNoteToken, feishuLinkIcon,
  openChatLinkInBrowser, type ChatLinkIcon, type ChatLinkTarget,
} from '@/utils/chatLinks'
import { toast } from './toast'

const documentLabels: Partial<Record<ChatLinkIcon, string>> = {
  'ri-file-text-line': '飞书文档', 'ri-book-2-line': '飞书知识库', 'ri-sticky-note-line': '飞书笔记',
}
const queryString = (value: unknown) => typeof value === 'string' ? value : ''

export function useMessageLinks() {
  const router = useRouter()
  const data = useDataStore()
  const session = useSessionStore()
  const links = useChatLinkTabs()

  function workspaceTarget(url: URL, label: string): ChatLinkTarget | undefined {
    const shared = taskShareTarget(url.href)
    if (!shared && url.pathname.startsWith('/api/')) return
    const route = shared
      ? router.resolve({ path: '/todo', query: { task: shared.taskId, sub: shared.subId } })
      : router.resolve(url.pathname + url.search + url.hash)
    if (!route.meta.module || route.meta.public || route.name === 'communication-window') return
    const moduleId = route.meta.module as keyof typeof MODULES
    const task = queryString(route.query.task) || shared?.taskId
    const list = queryString(route.query.list) || (route.name === 'project' && queryString(route.params.id))
    const doc = queryString(route.query.note) || queryString(route.query.doc)
    const title = label || (doc && data.docById(doc)?.title) || (task && data.taskById(task)?.title)
      || (list && data.projectById(list)?.name) || (route.name === 'kb' && data.kbById(queryString(route.params.id))?.name)
      || MODULES[moduleId]?.label || url.pathname
    const icon = moduleId === 'todo' || moduleId === 'projects' ? 'ri-checkbox-circle-line'
      : moduleId === 'notes' ? 'ri-sticky-note-line'
      : moduleId === 'knowledge' ? (doc ? 'ri-file-text-line' : 'ri-book-2-line') : DEFAULT_CHAT_LINK_ICON
    return { kind: 'workspace', path: route.fullPath, title, icon }
  }

  function targetFor(href: string, text = ''): ChatLinkTarget | undefined {
    const url = chatLinkUrl(href)
    if (!url) return
    const label = /^https?:\/\//i.test(text.trim()) ? '' : text.trim().slice(0, 120)
    if (url.origin === publicOrigin()) {
      if (chatSharedNoteToken(url)) return { kind: 'preview', url: url.href, title: label || '分享的小记或文档', icon: 'ri-file-text-line' }
      return workspaceTarget(url, label)
    }
    const icon = feishuLinkIcon(url) ?? DEFAULT_CHAT_LINK_ICON
    return { kind: 'preview', url: url.href, title: label || documentLabels[icon] || url.hostname, icon }
  }

  function openSidebar(target: ChatLinkTarget) {
    if (router.currentRoute.value.name === 'communication-window') {
      if (window.location.protocol === 'waochat:') {
        void fetch('/_wao_bridge/open_link', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(target),
        }).catch(() => {})
        return
      }
      const message = { type: CHAT_LINK_CHANNEL, account: session.account?.accountId, member: session.userId, target }
      if (window.waoOpenExternalLink && typeof BroadcastChannel !== 'undefined') {
        const channel = new BroadcastChannel(CHAT_LINK_CHANNEL)
        channel.postMessage(message)
        channel.close()
        return
      }
      if (window.opener && !window.opener.closed) {
        window.opener.postMessage(message, window.location.origin)
        return
      }
    }
    const path = links.remember(target)
    if (path) void router.push(path)
  }

  function openBrowser(href: string, event?: MouseEvent) {
    void openChatLinkInBrowser(href, event)?.catch(() => toast('链接打开失败，请复制链接后在浏览器中打开'))
  }

  function activate(event: MouseEvent, href: string, title = '', preferSidebar = false) {
    if (event.defaultPrevented) return
    const url = chatLinkUrl(href)
    if (!url) { event.preventDefault(); return }
    if (!event.button && !event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey) {
      const target = targetFor(url.href, title)
      if (target && (target.kind === 'workspace' || preferSidebar || chatSharedNoteToken(url) || feishuLinkIcon(url))) {
        event.preventDefault()
        openSidebar(target)
        return
      }
    }
    openBrowser(url.href, event)
  }

  return { activate, openBrowser, openSidebar, targetFor }
}
