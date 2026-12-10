import { computed, ref, watch } from 'vue'
import { defineStore } from 'pinia'
import { useSessionStore } from './session'

interface LinkTab { path: string; title: string }
export const useChatLinkTabs = defineStore('chat-link-tabs', () => {
  const session = useSessionStore()
  const storage = computed(() => 'wao.chat.links.' + session.account?.accountId + '.' + session.userId)
  const links = ref<LinkTab[]>([])
  watch(storage, key => {
    try {
      const saved = JSON.parse(sessionStorage.getItem(key) || '[]') as LinkTab[]
      links.value = saved.filter(link => typeof link.title === 'string' && /^\/(?![\/\\])/.test(link.path))
    } catch { links.value = [] }
  }, { immediate: true, flush: 'sync' })
  function save() {
    try { sessionStorage.setItem(storage.value, JSON.stringify(links.value)) } catch { /* Current session remains usable. */ }
  }
  function remember(path: string, title: string) {
    if (!links.value.some(item => item.path === path)) links.value.push({ path, title })
    save()
  }
  function close(path: string) {
    links.value = links.value.filter(item => item.path !== path)
    save()
  }
  return { links, remember, close }
})
