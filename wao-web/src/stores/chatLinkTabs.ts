import { computed, ref, watch } from 'vue'
import { defineStore } from 'pinia'
import { useSessionStore } from './session'
import { chatLinkUrl, DEFAULT_CHAT_LINK_ICON, isChatLinkIcon, type ChatLinkIcon, type ChatLinkTarget } from '@/utils/chatLinks'

export interface ChatLinkTab {
  path: string
  title: string
  icon: ChatLinkIcon
  url?: string
  customIcon?: ChatLinkIcon
}

const PREVIEW_PATH = /^\/chat-links\/([\w-]+)$/
const WORKSPACE_PATH = /^\/(?![\/\\])/
export const chatLinkTabKey = (path: string) => {
  const id = path.match(PREVIEW_PATH)?.[1]
  return id ? `chat-link:${id}` : undefined
}

export const useChatLinkTabs = defineStore('chat-link-tabs', () => {
  const session = useSessionStore()
  const storage = computed(() => 'wao.chat.links.' + session.account?.accountId + '.' + session.userId)
  const links = ref<ChatLinkTab[]>([])
  watch(storage, key => {
    try {
      const saved = JSON.parse(sessionStorage.getItem(key) || '[]') as ChatLinkTab[]
      links.value = saved.flatMap(link => {
        if (typeof link?.title !== 'string' || typeof link.path !== 'string' || !WORKSPACE_PATH.test(link.path)) return []
        const hasPreview = PREVIEW_PATH.test(link.path)
        const url = typeof link.url === 'string' ? chatLinkUrl(link.url)?.href : undefined
        if (hasPreview !== !!url) return []
        return [{ path: link.path, title: link.title, url,
          icon: isChatLinkIcon(link.icon) ? link.icon : DEFAULT_CHAT_LINK_ICON,
          customIcon: isChatLinkIcon(link.customIcon) ? link.customIcon : undefined }]
      })
    } catch { links.value = [] }
  }, { immediate: true, flush: 'sync' })
  function save() {
    try { sessionStorage.setItem(storage.value, JSON.stringify(links.value)) } catch { /* Current session remains usable. */ }
  }
  function remember(target: ChatLinkTarget) {
    const url = target.kind === 'preview' ? chatLinkUrl(target.url)?.href : undefined
    if (target.kind === 'preview' && !url) return
    const existing = links.value.find(link => target.kind === 'workspace' ? link.path === target.path : link.url === url)
    if (existing) return existing.path
    const path = target.kind === 'workspace' ? target.path : `/chat-links/${crypto.randomUUID()}`
    if (!WORKSPACE_PATH.test(path)) return
    links.value.push({ path, title: target.title, icon: target.icon, url })
    save()
    return path
  }
  function setIcon(path: string, icon?: ChatLinkIcon) {
    const link = links.value.find(item => item.path === path)
    if (!link) return
    link.customIcon = icon
    save()
  }
  function close(path: string) {
    links.value = links.value.filter(item => item.path !== path)
    save()
  }
  return { links, remember, setIcon, close }
})
