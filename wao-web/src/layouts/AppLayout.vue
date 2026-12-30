<script setup lang="ts">
import { useConversationAlerts } from '@/composables/conversationAlerts'
import { toast } from '@/composables/toast'
import { desktopHost } from '@/utils/desktopHost'
import { ensureThumbOwner, preloadThumbUrls } from '@/utils/resourceThumbCache'
import { isMobileDevice, useIsMobile } from '@/composables/viewport'
import { useMobileVisualViewport } from '@/composables/mobileVisualViewport'
const isMobile = useIsMobile()
const { keyboardOpen } = useMobileVisualViewport()
import { computed, defineAsyncComponent, provide, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { withoutTaskLocation } from '@/utils/taskLocation'
import TabWorkspace from '@/components/tabs/TabWorkspace.vue'
import NavigationContext from '@/components/nav/NavigationContext.vue'
import { chatLinkTabKey, useChatLinkTabs } from '@/stores/chatLinkTabs'
import { CHAT_LINK_CHANNEL, chatLinkUrl, isChatLinkIcon, type ChatLinkTarget } from '@/utils/chatLinks'
import SideNav from '@/components/nav/SideNav.vue'
import NavIcon from '@/components/nav/NavIcon.vue'
import UploadQueueStatus from '@/components/files/UploadQueueStatus.vue'
import DataLoadStatus from '@/components/ui/DataLoadStatus.vue'
import { pageDataDomains } from '@/utils/pageDataDomains'
import MobileShellMenu from '@/components/nav/MobileShellMenu.vue'
import { useTaskNlQueueStore } from '@/stores/taskNlQueue'
import { provideTaskAlarms } from '@/composables/taskAlarms'
import GlobalToolsMenu from '@/components/nav/GlobalToolsMenu.vue'
import QuietCompanionHost from '@/components/companions/QuietCompanionHost.vue'
import SiteFooter from '@/components/SiteFooter.vue'
import PageSectionNav from '@/components/navigation/PageSectionNav.vue'
import ReleaseHighlightsHost from '@/components/release/ReleaseHighlightsHost.vue'
// 重型浮层、抽屉与弹窗按需异步加载，首次打开时再挂载，降低首屏主包体积与解析耗时。
const TaskAlarmDialog = defineAsyncComponent(() => import('@/components/task/TaskAlarmDialog.vue'))
const TaskDrawer = defineAsyncComponent(() => import('@/components/task/TaskDrawer.vue'))
const NewTaskModal = defineAsyncComponent(() => import('@/components/overlays/NewTaskModal.vue'))
const QuickNotePopover = defineAsyncComponent(() => import('@/components/overlays/QuickNotePopover.vue'))
const NewProjectModal = defineAsyncComponent(() => import('@/components/overlays/NewProjectModal.vue'))
const GlobalSearch = defineAsyncComponent(() => import('@/components/overlays/GlobalSearch.vue'))
const Celebration = defineAsyncComponent(() => import('@/components/overlays/CelebrationOverlay.vue'))
const ShortcutsHelp = defineAsyncComponent(() => import('@/components/overlays/ShortcutsHelp.vue'))
const AiAssistantPanel = defineAsyncComponent(() => import('@/components/assistant/AiAssistantPanel.vue'))
const FloatingChat = defineAsyncComponent(() => import('@/components/chat/FloatingChat.vue'))
import { externalAppItemId, MODULES, RETIRED_MODULE_IDS, moduleTab, tabFromRoute } from '@/config/nav'
import { personalNavigationIcon } from '@/config/navigationIcons'
import { useNavStore } from '@/stores/nav'
import { useTabsStore } from '@/stores/tabs'
import { useDocumentTabs } from '@/stores/documentTabs'
import { useKnowledgeTabsStore } from '@/stores/knowledgeTabs'
import {
  replaceKnowledgeDocId,
  replaceKnowledgeDrawingId,
  replaceKnowledgeKbId,
} from '@/utils/knowledgeResume'
import { useDrawingWindow } from '@/stores/drawingWindow'
import { useFloatingModuleWindow } from '@/stores/floatingModuleWindow'
import { useFloatingTabsStore } from '@/stores/floatingTabs'
import { isQuickOpenShortcutId, readQuickOpenFloating } from '@/utils/globalQuickShortcuts'
import { useUiStore } from '@/stores/ui'
import { useDataStore } from '@/stores/data'
import { usePreferenceStore } from '@/stores/preferences'
import { useSessionStore } from '@/stores/session'
import { useQuickLinks } from '@/composables/quickLinks'
import { useTaskViewMemory } from '@/composables/taskViewMemory'
import { useShortcuts } from '@/composables/shortcuts'
import { useWorkbenchRecents, workbenchRouteKey } from '@/stores/workbench'
import { useFunctionHealth } from '@/composables/functionHealth'
import {
  hasDesktopToolbar,
  hasLegacyDesktopToolbar,
  mountDesktopToolbar,
} from '@/utils/desktopToolbar'
import type { ModuleId } from '@/types'

const localHost = desktopHost()
const router = useRouter()
const chatLinks = useChatLinkTabs()
const mobileEntries = ['home', 'todo', 'communication', 'notes'] as const
const quickDrawing = ref(false)
if (localHost) provide('wao-quick-drawing', quickDrawing)
function dispatchChatJumpLatest() {
  window.waoPendingChatJumpLatest = true
  window.dispatchEvent(new CustomEvent('wao-chat-jump-latest'))
}
async function openQuickModule(
  kind: import('@/utils/globalQuickShortcuts').QuickOpenShortcutId,
  floating: boolean,
  options?: { jumpLatest?: boolean },
) {
  if (kind === 'vault' && !session.authed && !session.userId) return

  if (floating) {
    if (kind === 'drawing') {
      if (window.waoDesktop?.drawingWindow) {
        await useDrawingWindow().toggle({ floating: true })
        return
      }
      tabs.ensureBackground(moduleTab('drawings'))
      floatingTabs.float('drawings')
      return
    }
    if (kind === 'todo' || kind === 'calendar' || kind === 'vault') {
      if (window.waoDesktop?.floatingModuleWindow) {
        await useFloatingModuleWindow().toggle(kind, true)
        return
      }
      tabs.ensureBackground(moduleTab(kind))
      floatingTabs.float(kind)
      return
    }
    if (kind === 'toggle-chat') {
      if (window.waoDesktop?.openCommunication) {
        await window.waoDesktop.openCommunication(undefined, undefined, { toggle: true, floating: true })
        return
      }
      tabs.ensureBackground(moduleTab('communication'))
      floatingTabs.float('communication')
      if (options?.jumpLatest) {
        await nextTick()
        dispatchChatJumpLatest()
      }
      return
    }
    if (kind === 'note') {
      if (window.waoDesktop?.openQuickNote && (await window.waoDesktop.openQuickNote())) return
      newNote()
      return
    }
    if (kind === 'lookup') {
      tabs.ensureBackground(moduleTab('lookup'))
      floatingTabs.float('lookup')
      return
    }
  }

  // Main-window opening path (floating: false)
  if (ui.searchOpen) ui.closeSearch()
  if (ui.helpOpen) ui.closeHelp()
  const targetMap: Record<import('@/utils/globalQuickShortcuts').QuickOpenShortcutId, { path: string; tabKey: string }> = {
    todo: { path: '/todo', tabKey: 'todo' },
    drawing: { path: '/drawings', tabKey: 'drawings' },
    'toggle-chat': { path: '/communication', tabKey: 'communication' },
    note: { path: '/notes', tabKey: 'notes' },
    vault: { path: '/vault', tabKey: 'vault' },
    calendar: { path: '/calendar', tabKey: 'calendar' },
    lookup: { path: '/lookup', tabKey: 'lookup' },
  }
  const target = targetMap[kind]
  if (floatingTabs.keys.includes(target.tabKey)) floatingTabs.dock(target.tabKey)
  try {
    if (route.path !== target.path) await router.push(target.path)
  } finally {
    localHost?.syncActiveModule?.({
      module: typeof route.meta.module === 'string' ? route.meta.module : null,
      path: route.path,
    })
  }
  if (kind === 'toggle-chat' && options?.jumpLatest) {
    await nextTick()
    dispatchChatJumpLatest()
  } else if (kind === 'note') {
    await nextTick()
    window.dispatchEvent(new Event('wao-notes-focus-composer'))
  } else if (kind === 'lookup') {
    await nextTick()
    window.dispatchEvent(new Event('wao-lookup-focus-input'))
  }
}

async function openDesktopQuickRoute(kind: 'home' | 'reading') {
  if (ui.searchOpen) ui.closeSearch()
  if (ui.helpOpen) ui.closeHelp()
  const targetPath = kind === 'home' ? '/' : '/reading'
  try {
    if (route.path !== targetPath) await router.push(targetPath)
  } finally {
    localHost?.syncActiveModule?.({
      module: typeof route.meta.module === 'string' ? route.meta.module : null,
      path: route.path,
    })
  }
}

async function quickAction(event: Event) {
  const detail = (event as CustomEvent).detail
  if (detail && typeof detail === 'object' && 'kind' in detail && typeof detail.kind === 'string') {
    const kind = detail.kind
    if (kind === 'home' || kind === 'reading') {
      await openDesktopQuickRoute(kind)
      return
    }
    if (isQuickOpenShortcutId(kind)) {
      const floating = typeof detail.floating === 'boolean' ? detail.floating : readQuickOpenFloating(kind)
      const jumpLatest = detail.jumpLatest === true
      await openQuickModule(kind, floating, { jumpLatest })
    }
    return
  }
  const action = detail
  if (typeof action !== 'string') return
  if (action === 'home' || action === 'reading') {
    await openDesktopQuickRoute(action)
    return
  }
  if (action === 'comment-mentions') {
    document.querySelector<HTMLButtonElement>('[data-desktop-action="notifications"][aria-expanded="false"]')?.click()
    return
  }
  if (action === 'chat-receipt-confirmed') {
    void conversations.refresh()
    return
  }
  let chat = communicationQuickTarget(action, conversations.state.rooms)
  if (action === 'tray-click' && !chat && !conversations.ready && session.userId) {
    const account = session.account?.accountId, member = session.userId
    await conversations.refresh()
    if (account !== session.account?.accountId || member !== session.userId) return
    chat = communicationQuickTarget(action, conversations.state.rooms)
  }
  if (chat) await router.push(chat)
  if (action === 'settings') await router.push('/settings')
  if (isQuickOpenShortcutId(action)) {
    const floating = readQuickOpenFloating(action)
    if (action === 'drawing' && !floating && !window.waoDesktop?.drawingWindow && (ui.taskComposerLocked || ui.modal)) return
    await openQuickModule(action, floating)
    return
  }
  if (action === 'task') ui.openNewTask()
}
async function refreshDesktop(event: Event) {
  const changed = new Set((event as CustomEvent<string[]>).detail)
  const domains: import('@/stores/data').DataDomain[] = []
  if (changed.has('task')) domains.push('tasks')
  if (changed.has('project')) domains.push('projects')
  if (changed.has('kb')) domains.push('knowledge')
  if (data.loadStates.vault === 'loaded') domains.push('vault')
  if (data.loadStates.files === 'loaded') domains.push('files')
  if (data.loadStates.images === 'loaded') domains.push('images')
  if (domains.length) await data.hydrate(domains)
  if ((changed.has('doc') || changed.has('note') || changed.has('kb')) && data.loadStates.docs === 'loaded') await data.refreshDocs()
}
async function migrateDesktopAliases(event: Event) {
  const detail = (event as CustomEvent<{
    docs?: Record<string, string>
    projects?: Record<string, string>
    kbs?: Record<string, string>
    folders?: Record<string, string>
    drawings?: Record<string, string>
  }>).detail
  if (!detail || typeof detail !== 'object') return
  const memberKey = session.userId ? `${session.account?.accountId ?? ''}:${session.userId}` : ''
  const knowledgeTabs = useKnowledgeTabsStore()
  const projectAliases = detail.projects
  if (projectAliases && typeof projectAliases === 'object') {
    for (const [localId, remoteId] of Object.entries(projectAliases)) {
      if (!localId || !remoteId || localId === remoteId) continue
      data.migrateLocalProjectId(localId, remoteId)
    }
  }
  const kbAliases = detail.kbs
  if (kbAliases && typeof kbAliases === 'object') {
    for (const [localId, remoteId] of Object.entries(kbAliases)) {
      if (!localId || !remoteId || localId === remoteId) continue
      data.migrateLocalKbId(localId, remoteId)
      knowledgeTabs.replaceKbId(localId, remoteId)
      if (memberKey) replaceKnowledgeKbId(memberKey, localId, remoteId)
    }
  }
  const folderAliases = detail.folders
  if (folderAliases && typeof folderAliases === 'object') {
    for (const [localId, remoteId] of Object.entries(folderAliases)) {
      if (!localId || !remoteId || localId === remoteId) continue
      data.migrateLocalFolderId(localId, remoteId)
    }
  }
  const drawingAliases = detail.drawings
  if (drawingAliases && typeof drawingAliases === 'object') {
    for (const [localId, remoteId] of Object.entries(drawingAliases)) {
      if (!localId || !remoteId || localId === remoteId) continue
      knowledgeTabs.replaceDrawingId(localId, remoteId)
      if (memberKey) replaceKnowledgeDrawingId(memberKey, localId, remoteId)
    }
  }
  const docAliases = detail.docs
  if (!docAliases || typeof docAliases !== 'object') return
  const docTabs = useDocumentTabs()
  for (const [localId, remoteId] of Object.entries(docAliases)) {
    if (!localId || !remoteId || localId === remoteId) continue
    data.migrateLocalDocId(localId, remoteId)
    docTabs.replaceId(localId, remoteId)
    if (memberKey) replaceKnowledgeDocId(memberKey, localId, remoteId)
    if (route.query.doc === localId) {
      docTabs.migratingDocFrom = localId
      try {
        await router.replace({ query: { ...route.query, doc: remoteId } })
      } finally {
        if (docTabs.migratingDocFrom === localId) docTabs.migratingDocFrom = null
      }
    }
  }
}
function convergeDesktopDocRevisions(event: Event) {
  const detail = (event as CustomEvent<Record<string, { rev: number; syncedFromRev?: number }>>).detail
  if (!detail || typeof detail !== 'object') return
  for (const [id, info] of Object.entries(detail)) {
    if (!info || !Number.isSafeInteger(info.rev) || info.rev <= 0) continue
    data.convergeDocRev(id, info.rev, info.syncedFromRev)
  }
}
let chatLinkChannel: BroadcastChannel | undefined
async function acceptChatLink({ data: message, origin }: MessageEvent) {
  if (origin !== window.location.origin || message?.type !== CHAT_LINK_CHANNEL || !session.account
    || message.account !== session.account.accountId || message.member !== session.userId) return
  const input = message.target as Partial<ChatLinkTarget> | undefined
  if (!input || typeof input.title !== 'string' || !isChatLinkIcon(input.icon)) return
  const metadata = { title: input.title.slice(0, 120), icon: input.icon }
  let target: ChatLinkTarget
  if (input.kind === 'preview' && typeof input.url === 'string' && chatLinkUrl(input.url)) {
    target = { ...metadata, kind: 'preview', url: input.url }
  } else if (input.kind === 'workspace' && typeof input.path === 'string' && /^\/(?![\/\\])/.test(input.path)) {
    const route = router.resolve(input.path)
    if (!route.meta.module || route.meta.public || route.name === 'communication-window') return
    target = { ...metadata, kind: 'workspace', path: route.fullPath }
  } else return
  const path = chatLinks.remember(target)
  if (!path) return
  const repeat = path === route.fullPath
  await router.push(path)
  if (message.account === session.account?.accountId && message.member === session.userId) {
    if (repeat && route.fullPath === path && route.query.comment) void openLocatedTask()
    if (localHost) await localHost.focusWorkspace?.()
    else window.focus()
  }
}
const onBridgeChatLink = (event: Event) => {
  const target = (event as CustomEvent<Partial<ChatLinkTarget> | undefined>).detail
  if (!target || !session.account) return
  void acceptChatLink(new MessageEvent('message', {
    data: { type: CHAT_LINK_CHANNEL, account: session.account.accountId, member: session.userId, target },
    origin: window.location.origin,
  }))
}
onMounted(() => {
  window.addEventListener('message', acceptChatLink)
  if (localHost && typeof BroadcastChannel !== 'undefined') {
    chatLinkChannel = new BroadcastChannel(CHAT_LINK_CHANNEL)
    chatLinkChannel.onmessage = ({ data }) => {
      // The channel is already scoped to the origin, including custom WebView origins.
      void acceptChatLink(new MessageEvent('message', { data, origin: window.location.origin }))
    }
  }
  if (localHost) window.addEventListener('wao-bridge-chat-link', onBridgeChatLink)
})
onBeforeUnmount(() => {
  window.removeEventListener('message', acceptChatLink)
  chatLinkChannel?.close()
  if (localHost) window.removeEventListener('wao-bridge-chat-link', onBridgeChatLink)
})
if (localHost) {
  onMounted(() => window.addEventListener('wao-data-changed', refreshDesktop))
  onBeforeUnmount(() => window.removeEventListener('wao-data-changed', refreshDesktop))
  onMounted(() => window.addEventListener('wao-id-aliases', migrateDesktopAliases))
  onBeforeUnmount(() => window.removeEventListener('wao-id-aliases', migrateDesktopAliases))
  onMounted(() => window.addEventListener('wao-doc-revisions', convergeDesktopDocRevisions))
  onBeforeUnmount(() => window.removeEventListener('wao-doc-revisions', convergeDesktopDocRevisions))
  onMounted(() => window.addEventListener('wao-local-quick', quickAction))
  onBeforeUnmount(() => window.removeEventListener('wao-local-quick', quickAction))
}
const desktopToolbar = hasDesktopToolbar()
const legacyDesktopToolbar = hasLegacyDesktopToolbar()
const toolbarRef = ref<HTMLElement | null>(null)
let stopDesktopToolbar: (() => void) | undefined
onMounted(() => {
  if (toolbarRef.value) stopDesktopToolbar = mountDesktopToolbar(toolbarRef.value)
})
onBeforeUnmount(() => stopDesktopToolbar?.())
const route = useRoute()
watch(() => route.path, path => { if (path !== '/drawings') quickDrawing.value = false })
const compactWorkspaceFooter = computed(() => ['todo', 'calendar', 'focus', 'projects', 'knowledge'].includes(String(route.meta.module || '')))
const mobileMenuOpen = ref(false)
const mobileMenuButton = ref<HTMLButtonElement>()
async function closeMobileMenu() {
  mobileMenuOpen.value = false
  await nextTick()
  if (isMobile.value) mobileMenuButton.value?.focus()
}
watch(isMobile, () => { mobileMenuOpen.value = false })
watch(() => route.fullPath, () => { mobileMenuOpen.value = false })
const nav = useNavStore()
const tabs = useTabsStore()
const floatingTabs = useFloatingTabsStore()
const ui = useUiStore()
watch(() => [ui.modal, ui.searchOpen, ui.helpOpen, ui.openTaskId, ui.assistantOpen], () => {
  if (ui.modal || ui.searchOpen || ui.helpOpen || ui.openTaskId || ui.assistantOpen) mobileMenuOpen.value = false
})
const data = useDataStore()
const preferences = usePreferenceStore()
import { communicationQuickTarget, useConversations } from '@/stores/conversations'
import { createVisibilityPoller } from '@/composables/visibilityPolling'
const session = useSessionStore()
let thumbWarmupTimer: number | null = null
watch(
  () => session.readOwner,
  (owner) => {
    ensureThumbOwner(owner)
    if (thumbWarmupTimer != null) {
      window.clearTimeout(thumbWarmupTimer)
      thumbWarmupTimer = null
    }
  },
  { immediate: true },
)
watch(
  [() => session.readOwner, () => data.loadStates.images, () => data.imgs.length],
  ([owner, state, count]) => {
    if (!owner || state !== 'loaded' || count === 0) return
    if (thumbWarmupTimer != null) window.clearTimeout(thumbWarmupTimer)
    thumbWarmupTimer = window.setTimeout(() => {
      thumbWarmupTimer = null
      if (session.readOwner !== owner) return
      const urls = data.imgs
        .slice(0, 60)
        .map((img) => img.previewUrl || img.url)
        .filter((u): u is string => !!u)
      preloadThumbUrls(owner, urls)
    }, 1500)
  },
  { immediate: true },
)
onBeforeUnmount(() => {
  if (thumbWarmupTimer != null) {
    window.clearTimeout(thumbWarmupTimer)
    thumbWarmupTimer = null
  }
})
const conversations = useConversations()
useConversationAlerts()
const conversationPoll = createVisibilityPoller(
  () => location.pathname === '/communication' && !document.hidden ? Promise.resolve() : conversations.refresh(),
  () => {
    if (document.hidden) return 30_000
    return conversations.error ? 8000 : 2000
  },
  document,
  () => Boolean(localHost) && !isMobileDevice(),
)
function otherWindowRead(event: StorageEvent) {
  if (event.key === conversations.receiptKey()) void conversations.refresh()
}
onMounted(() => {
  conversationPoll.start()
  window.addEventListener('storage', otherWindowRead)
})
onBeforeUnmount(() => {
  conversationPoll.stop()
  window.removeEventListener('storage', otherWindowRead)
})
const alarmHost = provideTaskAlarms()
const disconnectAlarms = useTaskNlQueueStore().connectAlarms(alarmHost.scheduleFromTask)
onBeforeUnmount(disconnectAlarms)
const quickLinks = useQuickLinks()
const functionHealth = useFunctionHealth()
const recentFunctions = useWorkbenchRecents()
watch(() => workbenchRouteKey(route), id => recentFunctions.remember(id), { immediate: true })
const TRACKED_FEATURES = new Set([
  'home',
  'ai-sessions',
  'chatgpt',
  'navigation',
  'changelog',
  'updates',
  'projects',
  'ideas',
  'decisions',
  'todo',
  'calendar',
  'workday-rhythm',
  'action-plans',
  'appearance',
  'food',
  'workspaces',
  'weekly-report',
  'life-review',
  'knowledge',
  'memory',
  'english-learning',
  'vocabulary',
  'skills',
  'skill-connections',
  'capabilities',
  'drawings',
  'files',
  'automation',
  'text-polish',
  'data-center',
  'dashboard',
  'system-reports',
  'request-monitoring',
  'devices',
  'vault',
  'games',
  'tianren',
  'settings',
].filter((id) => !RETIRED_MODULE_IDS.has(id as ModuleId)))
const contentRef = ref<HTMLElement | null>(null)
const pageBodyRef = ref<HTMLElement | null>(null)

const visibleDataDomains = computed(() => pageDataDomains(String(route.meta.module || ''), !!ui.openTaskId, ui.searchOpen))

// 登录成员切换时先清掉上一名成员的内存偏好，再按当前会话重新读取。
watch(() => session.currentUser.id, (memberId) => {
  preferences.prepareForMember(memberId)
  if (memberId) void preferences.load()
}, { immediate: true })

useShortcuts()

const crumbA = computed(() => {
  if (route.meta.tabKind === 'chat-link') return chatLinks.links.find(link => link.path === route.path)?.title ?? '聊天链接'
  if (route.meta.tabKind === 'external') {
    return nav.externalAppById(String(route.params.appId))?.label ?? '外部应用'
  }
  if (route.meta.tabKind === 'quick-link') {
    return (
      quickLinks.links.value.find((link) => link.id === String(route.params.linkId))?.label ??
      '快捷链接'
    )
  }
  const mod = nav.itemMeta(route.meta.module as ModuleId)
  return mod?.label ?? '首页'
})
/** 路由变化即同步页签（覆盖点击导航 / 直接 URL / 前进后退）。 */
watch(
  () => route.fullPath,
  () => {
    const tab = tabFromRoute(route)
    if (tab) {
      tab.path = route.fullPath
      if (route.meta.tabKind === 'module' && route.meta.module) {
        const meta = nav.itemMeta(route.meta.module as ModuleId)
        if (meta) {
          tab.label = meta.label
          tab.icon = meta.icon
        }
      }
      if (route.meta.tabKind === 'external') {
        const app = nav.externalAppById(String(route.params.appId))
        if (app) {
          tab.label = app.label
          tab.icon = app.icon
          tab.labelPlaceholder = false
        }
      }
      if (route.meta.tabKind === 'quick-link') {
        const link = quickLinks.links.value.find((item) => item.id === String(route.params.linkId))
        if (link) {
          tab.label = link.label
          tab.icon = link.icon
          tab.labelPlaceholder = false
        }
      }
      if (route.meta.tabKind === 'chat-link') {
        const link = chatLinks.links.find(item => item.path === route.path)
        if (link) {
          tab.label = link.title
          tab.icon = link.customIcon ?? link.icon
        }
      }
      tabs.open(tab)
    }
  },
  { immediate: true },
)

watch(
  () => String(route.meta.module || ''),
  (featureId, previous) => {
    if (TRACKED_FEATURES.has(featureId) && featureId !== previous)
      void functionHealth.record(featureId, 'PAGE')
  },
  { immediate: true },
)

/** 首次打开后再挂载可保活的浮层，兼顾首屏轻量与收起后保留输入草稿。 */
const chatEverOpened = ref(false)
const assistantEverOpened = ref(false)
const quickNoteEverOpened = ref(false)
const assistantMounted = ref(false)
const quickNoteMounted = ref(false)
const newTaskMounted = ref(false)
let pendingAssistantScreenshot: File | null = null
let pendingTaskScreenshot: unknown = null
const pendingQuickNoteImages: File[] = []

watch(
  () => [route.query.chat, route.query.review] as const,
  ([chat, review]) => {
    if (chat === '1' || typeof review === 'string') {
      ui.openChat(typeof review === 'string' ? review : undefined)
    }
  },
  { immediate: true },
)
watch(() => ui.chatOpen, (open) => { if (open) chatEverOpened.value = true }, { immediate: true })
watch(() => ui.assistantOpen, (open) => { if (open) assistantEverOpened.value = true }, { immediate: true })
watch(() => ui.modal === 'note', (open) => { if (open) quickNoteEverOpened.value = true }, { immediate: true })
watch(() => session.currentUser.id, () => {
  pendingAssistantScreenshot = null
  pendingTaskScreenshot = null
  pendingQuickNoteImages.length = 0
  if (ui.modal !== 'note') {
    quickNoteEverOpened.value = false
    quickNoteMounted.value = false
  }
})

function onAssistantMounted() {
  assistantMounted.value = true
  const file = pendingAssistantScreenshot
  pendingAssistantScreenshot = null
  if (file) window.dispatchEvent(new CustomEvent('wao-assistant-screenshot', { detail: file, cancelable: true }))
}
function onQuickNoteMounted() {
  quickNoteMounted.value = true
  const files = pendingQuickNoteImages.splice(0)
  for (const file of files) window.dispatchEvent(new CustomEvent('wao-quick-note-image', { detail: file }))
}
function onNewTaskMounted() {
  newTaskMounted.value = true
  const detail = pendingTaskScreenshot
  pendingTaskScreenshot = null
  if (detail != null) window.dispatchEvent(new CustomEvent('wao-task-screenshot', { detail, cancelable: true }))
}
function onPreMountAssistantScreenshot(event: Event) {
  if (assistantMounted.value || event.defaultPrevented || ui.assistantDraft) return
  const file = (event as CustomEvent<unknown>).detail
  if (!(file instanceof File) || file.type !== 'image/png') return
  event.preventDefault()
  pendingAssistantScreenshot = file
  assistantEverOpened.value = true
  ui.openAssistant()
}
function onPreMountTaskScreenshot(event: Event) {
  if (newTaskMounted.value || event.defaultPrevented || ui.modal !== 'task') return
  event.preventDefault()
  pendingTaskScreenshot = (event as CustomEvent<unknown>).detail
}
function onPreMountQuickNoteImage(event: Event) {
  if (quickNoteMounted.value) return
  const file = (event as CustomEvent<unknown>).detail
  if (!(file instanceof File)) return
  pendingQuickNoteImages.push(file)
  quickNoteEverOpened.value = true
}

/** 大体量或低频领域按路由与浮层按需读取，避免首屏全量拉取。 */
function needsDocs() {
  return (
    route.name === 'project' ||
    route.name === 'kb' ||
    route.meta.module === 'knowledge' ||
    route.meta.module === 'notes' ||
    floatingTabs.keys.some(
      (key) =>
        key.startsWith('proj:') || key.startsWith('kb:') || key === 'knowledge' || key === 'notes',
    ) ||
    !!ui.openTaskId ||
    ui.searchOpen
  )
}
function ensureVisibleHeavyDomains() {
  const needed: import('@/stores/data').DataDomain[] = []
  if (needsDocs()) needed.push('docs')
  if (route.meta.module === 'files' || !!ui.openTaskId || ui.searchOpen) needed.push('files')
  if (route.meta.module === 'vault' || route.meta.module === 'calendar') needed.push('vault')
  if (needed.length) void data.ensureDomainsLoaded(needed)
}
watch(
  () => [route.name, route.meta.module, ...floatingTabs.keys, !!ui.openTaskId, ui.searchOpen],
  ensureVisibleHeavyDomains,
  { immediate: true },
)

watch(
  () => nav.builtinMenus.map((menu) => `${menu.id}|${menu.label}|${menu.icon}`).join('\n'),
  () => {
    for (const menu of nav.builtinMenus) {
      const meta = nav.itemMeta(menu.id)
      if (meta) tabs.setMeta(menu.id, { label: meta.label, icon: meta.icon })
    }
  },
  { immediate: true },
)

watch(
  () => nav.externalApps.map((app) => `${app.id}|${app.label}|${app.icon}`).join('\n'),
  () => {
    for (const app of nav.externalApps) {
      tabs.setMeta(externalAppItemId(app.id), { label: app.label, icon: app.icon })
    }
  },
  { immediate: true },
)

watch(
  () => quickLinks.links.value.map((link) => `${link.id}|${link.label}|${link.icon}`).join('\n'),
  () => {
    for (const link of quickLinks.links.value) {
      tabs.setMeta(`quick-link:${link.id}`, { label: link.label, icon: link.icon })
    }
  },
  { immediate: true },
)

watch(() => chatLinks.links, links => {
  for (const link of links) {
    const key = chatLinkTabKey(link.path)
    if (key) tabs.setMeta(key, { label: link.title, icon: link.customIcon ?? link.icon })
  }
}, { deep: true, immediate: true })
watch([() => session.account?.accountId, () => session.userId], ([account, member], [oldAccount, oldMember]) => {
  if (!oldAccount || !oldMember || (account === oldAccount && member === oldMember)) return
  for (const tab of tabs.tabs.filter(item => item.key.startsWith('chat-link:'))) tabs.close(tab.key)
  if (route.name === 'chat-link') void router.replace('/')
})

function newTask() {
  ui.openModal('task')
}
/** 快速小记原地打开，保留当前页签、滚动和任务上下文。 */
function newNote() {
  ui.openModal('note')
}

function onKeydown(e: KeyboardEvent) {
  if (e.defaultPrevented) return
  if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && !e.isComposing && e.key.toLowerCase() === 'k') {
    e.preventDefault()
    if (!e.repeat) ui.toggleSearch()
  } else if (e.key === 'Escape' && ui.modal !== 'note' && ui.modal !== 'task') {
    // 逐层关闭：聊天 → 助手 → 庆祝 → 帮助 → 搜索 → 弹窗
    if (ui.chatOpen) {
      e.preventDefault()
      ui.closeChat()
    } else if (ui.assistantOpen) ui.closeAssistant()
    else if (ui.celebrating) ui.stopCelebrate()
    else if (ui.helpOpen) ui.closeHelp()
    else if (ui.searchOpen) ui.closeSearch()
    else if (ui.modal) ui.closeModal()
  }
}
async function openLocatedTask() {
  const id = typeof route.query.task === 'string' ? route.query.task : ''
  if (!id) return
  const sub = typeof route.query.sub === 'string' ? route.query.sub : undefined
  const comment = typeof route.query.comment === 'string' ? route.query.comment : undefined
  const path = route.fullPath, account = session.account?.accountId, member = session.userId
  if (!data.taskById(id)) await data.ensureTaskLoaded(id)
  const comments = sub ? data.subById(id, sub)?.comments : data.taskById(id)?.comments
  if (comment && !comments?.some(item => item.id === comment)) await data.hydrate(['tasks'])
  if (path === route.fullPath && account === session.account?.accountId && member === session.userId && data.taskById(id)) {
    ui.openTask(id, sub)
  }
}
// 分别比较定位参数，切换清单或布局不应重新触发打开。
watch([() => route.query.task, () => route.query.sub, () => route.query.comment, () => route.query.run], openLocatedTask)
watch(() => ui.openTaskId, (id, previous) => {
  if (id || !previous || route.query.task !== previous) return
  // 同步发起清理，让关闭后紧接着的「前往项目 / 文档」导航优先。
  void router.replace({ query: withoutTaskLocation(route.query), hash: route.hash })
}, { flush: 'sync' })

// Warm only list metadata, after the initial view. The stores coalesce concurrent navigation.
if (localHost?.previewRows) {
  let docsTimer: number | undefined
  let imagesTimer: number | undefined
  onMounted(() => {
    const owner = session.account?.accountId
    const current = () => owner && owner === session.account?.accountId && !document.hidden
    // Load the bundled task view while idle, before the first switch from notes.
    if (route.meta.module !== 'todo') void import('@/views/TodoView.vue').catch(() => {})
    docsTimer = window.setTimeout(() => {
      if (current() && data.loadStates.docs === 'idle') void data.ensureDocsLoaded()
    }, 500)
    imagesTimer = window.setTimeout(() => {
      if (current() && data.loadStates.images === 'idle') void data.refreshImages()
    }, 2500)
  })
  onBeforeUnmount(() => { window.clearTimeout(docsTimer); window.clearTimeout(imagesTimer) })
}

// Warm the remembered calendar range after the initial page has started loading.
const calendarMemory = useTaskViewMemory('calendar', () => ({ date: data.today, view: 'month' }))
watch([() => session.account?.accountId, () => session.userId, () => session.recoveryRequired], ([account, member, recovering], _, cleanup) => {
  if (!account || !member || recovering) return
  let cancelled = false
  let stopWeather: (() => void) | undefined
  const timer = window.setTimeout(async () => {
    if (document.hidden || route.meta.module === 'calendar') return
    const [{ useCalendarSources }, { useWeatherStore }] = await Promise.all([
      import('@/stores/calendarSources'), import('@/stores/weather'),
    ]).catch(() => [])
    if (cancelled || !useCalendarSources || !useWeatherStore || route.name === 'calendar') return
    const warm = () => {
      const { date, view } = calendarMemory.value
      const mode = view === 'year' || view === 'week' || view === 'day' ? view : 'month'
      useCalendarSources().warm(date, mode, preferences.weekStart === '周日')
    }
    warm()
    const weather = useWeatherStore()
    if (!weather.loaded) stopWeather = watch(() => weather.loaded, ready => { if (ready) warm() }, { once: true })
  }, 1_200)
  cleanup(() => {
    cancelled = true
    window.clearTimeout(timer)
    stopWeather?.()
  })
}, { immediate: true })

onMounted(async () => {
  localHost?.syncActiveModule?.({
    module: typeof route.meta.module === 'string' ? route.meta.module : null,
    path: route.path,
  })
  window.addEventListener('keydown', onKeydown)
  window.addEventListener('wao-assistant-screenshot', onPreMountAssistantScreenshot)
  window.addEventListener('wao-task-screenshot', onPreMountTaskScreenshot)
  window.addEventListener('wao-quick-note-image', onPreMountQuickNoteImage)
  void session.refreshDirectory()
  void preferences.load()
  // 接入真实 /api；任务域会独立暴露加载 / 失败状态，不用 fixtures 冒充用户数据。
  await data.hydrate()
  void import('@/utils/autoNoteEnrichment').then(({ resumeAutoNoteEnrichment }) =>
    resumeAutoNoteEnrichment(session.currentUser.id),
  )
  openLocatedTask()
})
onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKeydown)
  window.removeEventListener('wao-assistant-screenshot', onPreMountAssistantScreenshot)
  window.removeEventListener('wao-task-screenshot', onPreMountTaskScreenshot)
  window.removeEventListener('wao-quick-note-image', onPreMountQuickNoteImage)
})
</script>

<template>
  <div
    class="shell"
    :class="{ 'native-app': !!localHost, 'desktop-shell': desktopToolbar, 'legacy-desktop-shell': legacyDesktopToolbar, 'mobile-keyboard-open': keyboardOpen }"
    :data-control-style="preferences.effectiveControlStyle"
    :data-page-layout="preferences.pageLayoutStyle"
  >
    <MobileShellMenu :open="isMobile && mobileMenuOpen" @close="closeMobileMenu" />
    <Teleport defer to="#mobile-navigation-slot" :disabled="!isMobile">
      <SideNav data-wao-frame @navigate="mobileMenuOpen = false">
        <template #tools>
          <GlobalToolsMenu />
        </template>
      </SideNav>
    </Teleport>

    <!-- 旧桌面桥仍读取当前模块，不占用工作区高度。 -->
    <div v-if="desktopToolbar || legacyDesktopToolbar" ref="toolbarRef" hidden>
      <NavigationContext :label="crumbA" />
    </div>
    <FloatingChat v-if="chatEverOpened" :show-trigger="false" />
    <main class="main" :inert="isMobile && mobileMenuOpen">
      <div ref="contentRef" class="content" :class="{ 'focus-content': route.path === '/focus' }">
        <UploadQueueStatus />
        <DataLoadStatus :states="data.loadStates" :recovering="data.recoveringDomains" :active-domains="visibleDataDomains" @retry="data.retryDomain" />
        <!-- 页面主体撑满剩余高度；复杂页面可用本页锚点，首页留给主要内容。 -->
        <div class="page-stage">
          <PageSectionNav v-if="route.path !== '/'" :root="pageBodyRef" :scroll-container="contentRef" />
          <div ref="pageBodyRef" class="page-body">
            <TabWorkspace />
            <AiAssistantPanel
              v-if="assistantEverOpened"
              v-model="ui.assistantOpen"
              @vue:mounted="onAssistantMounted"
              @vue:unmounted="assistantMounted = false"
            />
          </div>
        </div>
        <SiteFooter v-if="route.name !== 'communication'" reserve-mobile-actions show-brand :compact-mobile="compactWorkspaceFooter" />
      </div>
    </main>

    <!-- 窄屏正文占满宽度，导航与全局工具按需打开。 -->
    <button v-if="route.name !== 'communication'" :inert="isMobile && mobileMenuOpen" class="fab" :aria-label="route.meta.module === 'notes' ? '新建小记' : '新建任务'" :title="route.meta.module === 'notes' ? '新建小记' : '新建任务'" @click="route.meta.module === 'notes' ? newNote() : newTask()">
      <i :class="route.meta.module === 'notes' ? 'ri-quill-pen-line' : 'ri-add-line'" aria-hidden="true"></i>
    </button>

    <nav class="mobile-main-nav" aria-label="手机主入口" :inert="isMobile && mobileMenuOpen">
      <RouterLink v-for="id in mobileEntries" :key="id" v-slot="{ isExactActive }" :to="MODULES[id].path">
        <NavIcon class="mobile-entry-icon" :name="id" :artwork="personalNavigationIcon(id)" :active="isExactActive" />
        <span>{{ MODULES[id].label }}</span>
        <b v-if="id === 'communication' && conversations.unread" class="mobile-unread wao-tabular" :aria-label="`${conversations.unread} 条未读消息`" role="img">{{ conversations.unread > 99 ? '99+' : conversations.unread }}</b>
      </RouterLink>
      <button ref="mobileMenuButton" aria-label="打开完整菜单" aria-haspopup="dialog" :aria-expanded="mobileMenuOpen" @click="mobileMenuOpen = true">
        <NavIcon class="mobile-entry-icon" name="navigation" :artwork="personalNavigationIcon('navigation')" :active="mobileMenuOpen" />
        更多
      </button>
    </nav>
    <TaskDrawer v-if="ui.openTaskId" />
    <TaskAlarmDialog v-if="alarmHost.editor.value" />
    <NewTaskModal
      v-if="ui.modal === 'task'"
      @vue:mounted="onNewTaskMounted"
      @vue:unmounted="newTaskMounted = false"
    />
    <QuickNotePopover
      v-if="quickNoteEverOpened"
      :key="session.currentUser.id"
      :open="ui.modal === 'note'"
      @close="ui.closeModal()"
      @vue:mounted="onQuickNoteMounted"
      @vue:unmounted="quickNoteMounted = false"
    />
    <NewProjectModal v-if="ui.modal === 'project'" />
    <GlobalSearch v-if="ui.searchOpen" />
    <ShortcutsHelp v-if="ui.helpOpen" />
    <Celebration v-if="ui.celebrating" />
    <ReleaseHighlightsHost />
    <QuietCompanionHost />
  </div>
</template>

<style scoped>
.mobile-main-nav {
  display: none;
}
@media (max-width: 760px) {
  .mobile-main-nav {
    position: fixed;
    z-index: 72;
    bottom: 0;
    inset-inline: 0;
    display: flex;
    height: calc(54px + env(safe-area-inset-bottom));
    padding-bottom: env(safe-area-inset-bottom);
    box-sizing: border-box;
    background: var(--wao-bg-card);
    border-top: 1px solid var(--wao-line);
    transition: background-color 0.35s ease, border-color 0.35s ease;
  }
  .mobile-keyboard-open .mobile-main-nav, .mobile-keyboard-open .fab { display: none; }
  .shell.mobile-keyboard-open .main { padding-bottom: 0; }
  .shell:has(.tab-visible .im:not(.im-list)) .mobile-main-nav { display: none; }
  .shell:has(.tab-visible .im:not(.im-list)) .main { padding-bottom: 0; }
  .mobile-main-nav > * {
    position: relative;
    flex: 1;
    display: flex;
    flex-direction: column;
    gap: 3px;
    align-items: center;
    justify-content: center;
    font-size: var(--wao-font-body);
    border: 0;
    text-decoration: none;
    color: var(--wao-text-3);
    background: transparent;
  }
  .mobile-main-nav .mobile-entry-icon {
    inline-size: var(--wao-font-title);
    block-size: var(--wao-font-title);
    font-size: var(--wao-font-title);
  }
  .mobile-main-nav .router-link-exact-active {
    color: var(--wao-primary-text);
  }
  .mobile-unread {
    position: absolute;
    top: 3px;
    left: calc(50% + 6px);
    min-width: 18px;
    box-sizing: border-box;
    border: 1px solid var(--wao-danger-line);
    border-radius: var(--wao-radius-pill);
    background: var(--wao-danger-bg);
    color: var(--wao-danger-strong);
    padding: 0 5px;
    font-size: var(--wao-font-caption);
    font-weight: var(--wao-weight-heading);
    line-height: 16px;
    text-align: center;
  }
  .shell .main {
    padding-bottom: calc(54px + env(safe-area-inset-bottom));
    box-sizing: border-box;
  }
  .shell .fab {
    bottom: calc(66px + env(safe-area-inset-bottom));
  }
}
.shell {
  display: flex;
  height: 100vh;
  overflow: hidden;
  background: var(--wao-bg-page);
  transition: background-color 0.35s ease;
}
.main {
  container: app-main / inline-size;
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
}
.spin {
  animation: data-spin 0.9s linear infinite;
}
@keyframes data-spin {
  to {
    transform: rotate(360deg);
  }
}
/* Cached tabs stay mounted. Only the visible tab may lock outer scrolling. */
.content:has(.tab-visible :is(.cal, .drawings-page, .vault, .bounded-workspace, .detail-quadrant)) {
  overflow: hidden;
}
.page-stage:has(.tab-visible :is(.cal, .drawings-page, .vault, .bounded-workspace, .detail-quadrant)) {
  flex: 1 1 0;
  min-height: 0;
  align-items: stretch;
  overflow: hidden;
}
.page-body:has(.tab-visible :is(.cal, .drawings-page, .vault, .bounded-workspace, .detail-quadrant)) {
  min-height: 0;
  overflow: hidden;
}
.page-body:has(.tab-visible :is(.bounded-workspace, .detail-quadrant)) { display: flex; }
.content {
  flex: 1;
  overflow-y: auto;
  min-height: 0;
  display: flex;
  flex-direction: column;
}
.page-body {
  flex: 1 0 auto;
  min-width: 0;
}
.page-stage {
  flex: 1 0 auto;
  min-width: 0;
  display: flex;
  align-items: flex-start;
}
.page-stage > .page-body {
  width: auto;
  flex: 1 1 0;
}
.page-stage:has(.tab-visible .home) { align-items: stretch; }
@media (min-width: 821px) {
  .content.focus-content {
    overflow: hidden;
  }
  .focus-content .page-stage {
    flex: 1 1 0;
    min-height: 0;
    align-items: stretch;
    overflow: hidden;
  }
  .focus-content .page-body {
    min-height: 0;
    overflow: hidden;
  }
}
@container app-main (min-width: 1101px) {
  .content:has(.tab-visible .notes-page) {
    overflow: hidden;
  }
  .page-stage:has(.tab-visible .notes-page) {
    flex: 1 1 0;
    min-height: 0;
    align-items: stretch;
    overflow: hidden;
  }
  .page-body:has(.tab-visible .notes-page) {
    min-height: 0;
    overflow: hidden;
  }
}
/* 四象限占据可用视口，列表分别滚动；不让某一格的长清单撑走其他象限。 */
.page-stage:has(.tab-visible .quadrant-view) {
  flex: 1 1 0;
  min-height: 360px;
  align-items: stretch;
}
.page-body:has(.tab-visible .quadrant-view) {
  display: flex;
  min-height: 0;
}

/* 悬浮新建按钮只在手机上出现。 */
.fab {
  display: none;
}

@media (max-width: 760px) {
  .fab {
    position: fixed;
    right: 12px;
    bottom: calc(12px + env(safe-area-inset-bottom));
    z-index: 71;
    width: 42px;
    height: 42px;
    border: none;
    border-radius: 50%;
    background: var(--wao-primary);
    color: var(--wao-on-primary);
    box-shadow: var(--wao-shadow-pop);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
  }
  .fab i {
    font-size: 21px;
  }
  .fab:active {
    transform: scale(0.94);
  }
  .shell {
    display: flex;
    height: 100dvh;
    overflow: hidden;
  }
  .main {
    height: 100%;
    min-width: 0;
    padding-bottom: 0;
  }
  .content {
    font-size: var(--wao-font-caption);
    overscroll-behavior: contain;
  }
}
@media (max-width: 760px) {
  .mobile-main-nav > button:focus-visible { outline: 2px solid var(--wao-primary); outline-offset: -3px; }
}
@media (prefers-reduced-motion: reduce) {
  .shell,
  .mobile-main-nav {
    transition: none;
  }
}
</style>
