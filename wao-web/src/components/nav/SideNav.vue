<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import DesktopUpdate from '@/components/nav/DesktopUpdate.vue'
import NavCapturePopover from './NavCapturePopover.vue'
import NavChatPreviewPopover from '@/components/nav/NavChatPreviewPopover.vue'
import NavIcon from '@/components/nav/NavIcon.vue'
import { desktopHost } from '@/utils/desktopHost'
import PaneResizeHandle from '@/components/ui/PaneResizeHandle.vue'
import ContextActionMenu from '@/components/ui/ContextActionMenu.vue'
import WaoActionIcon from '@/components/ui/WaoActionIcon.vue'
import WaoLogo from '@/components/WaoLogo.vue'
import { useIsMobile } from '@/composables/viewport'
import { useNavStore } from '@/stores/nav'
import { useSessionStore } from '@/stores/session'
import { useDrawingWindow } from '@/stores/drawingWindow'
import { useFloatingTabsStore } from '@/stores/floatingTabs'
import { useConversations } from '@/stores/conversations'
import { avatarUrl } from '@/api/conversations'
import type { ContextAction } from '@/types/contextAction'
import { FIXED_NAV_IDS, moduleTab, type NavItemId } from '@/config/nav'
import { personalNavigationIcon } from '@/config/navigationIcons'
import { chatLinkTabKey, useChatLinkTabs, type ChatLinkTab } from '@/stores/chatLinkTabs'
import { useTabsStore } from '@/stores/tabs'
import { CHAT_LINK_ICONS, type ChatLinkIcon } from '@/utils/chatLinks'
import { focusDialog } from '@/utils/dialogFocus'
import { toast } from '@/composables/toast'
const linkTabs = useChatLinkTabs()
const tabs = useTabsStore()
const contextMenu = ref<InstanceType<typeof ContextActionMenu>>()
const emit = defineEmits<{ (e: 'open-search'): void; (e: 'navigate'): void }>()
const nav = useNavStore()
const session = useSessionStore()
const conversations = useConversations()
const route = useRoute()
const router = useRouter()
const isMobile = useIsMobile()
const localHost = desktopHost()
const drawings = useDrawingWindow()
const windows = useFloatingTabsStore()
const avatar = computed(() => {
  const version = conversations.state.people.find(person => person.memberId === session.userId)?.avatarVersion
  return version ? conversations.resolveAvatar(avatarUrl(session.userId, version)) : undefined
})
const failedAvatar = ref<string>()
const searchShortcut = /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent) ? '⌘K' : 'Ctrl+K'
const isCollapsed = computed(() => !isMobile.value && nav.collapsed)
const widthKey = computed(() => `wao:navigation-width:${session.currentUser.id}`)
const handle = ref<InstanceType<typeof PaneResizeHandle>>()
const navigationWidth = ref(236)
const compactWidth = 68
const expandThreshold = 140
const toggleLabel = computed(() => isCollapsed.value ? '展开侧栏' : '收起侧栏')
function resizeNavigation(width: number) {
  const compact = width < expandThreshold
  if (!compact) navigationWidth.value = width
  if (nav.collapsed !== compact) nav.toggleCollapse()
}
function toggleNavigation() {
  let width = compactWidth
  const savedWidth = widthKey.value + ':expanded'
  if (isCollapsed.value) {
    width = 236
    try {
      const saved = Number(localStorage.getItem(savedWidth))
      if (Number.isFinite(saved) && saved >= expandThreshold) width = saved
    } catch { /* 使用默认展开宽度 */ }
  } else {
    try { localStorage.setItem(savedWidth, String(navigationWidth.value)) } catch { /* 仍可收起 */ }
  }
  handle.value?.setWidth(width)
}
const menuRef = ref<HTMLElement | null>(null)
const activeLink = computed(() => linkTabs.links.find(link => link.path === route.fullPath))
const activeItem = computed(() => activeLink.value ? undefined : route.meta.module)
watch([isMobile, activeItem], () => {
  if (isMobile.value) void nextTick(() => menuRef.value?.querySelector<HTMLElement>('.item.active')
    ?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' }))
}, { immediate: true })
function go(id: NavItemId) {
  const meta = nav.itemMeta(id)
  if (!meta?.path) return
  if (id === 'drawings' && drawings.detached) return void drawings.show()
  if (windows.keys.includes(id)) return windows.float(id)
  emit('navigate')
  const target = id === 'communication' ? conversations.unreadTarget : undefined
  void router.push(target ? { path: meta.path, query: target } : meta.path)
}
type QuickItem = 'communication' | 'todo'
const preview = ref<QuickItem>()
const anchor = ref<HTMLElement | null>(null)
const held = ref(false)
const busy = ref(false)
let pointerInAnchor = false
let pointerInPopover = false
let previewOpenTimer: ReturnType<typeof setTimeout> | undefined
let previewCloseTimer: ReturnType<typeof setTimeout> | undefined

function canPreview(id: NavItemId): id is QuickItem {
  return !isMobile.value && (id === 'todo' ||
    (id === 'communication' && activeItem.value !== id && conversations.visibleRooms.length > 0))
}
function clearPreviewTimers() {
  clearTimeout(previewOpenTimer)
  clearTimeout(previewCloseTimer)
}
function closePreview() {
  clearPreviewTimers()
  preview.value = undefined
  held.value = busy.value = pointerInAnchor = pointerInPopover = false
}
function scheduleClosePreview() {
  clearTimeout(previewCloseTimer)
  if (held.value || busy.value || pointerInAnchor || pointerInPopover) return
  previewCloseTimer = setTimeout(closePreview, 220)
}
function showPreview(id: QuickItem, button: HTMLElement) {
  if (busy.value || !canPreview(id)) return
  clearPreviewTimers()
  if (preview.value === id) return
  held.value = pointerInPopover = false
  anchor.value = button
  preview.value = id
}
async function openQuick(id: NavItemId, event: KeyboardEvent) {
  if (!canPreview(id) || busy.value) return
  event.preventDefault()
  showPreview(id, event.currentTarget as HTMLElement)
  await nextTick()
  const panel = document.querySelector<HTMLElement>('.nav-quick-popover[data-active]')
  if (panel) focusDialog(panel)
}
function onItemEnter(id: NavItemId, event: MouseEvent) {
  if (!canPreview(id)) return
  pointerInAnchor = true
  clearPreviewTimers()
  if (preview.value === id || busy.value) return
  const button = event.currentTarget as HTMLElement
  previewOpenTimer = setTimeout(() => showPreview(id, button), 140)
}
function onItemLeave() {
  pointerInAnchor = false
  clearTimeout(previewOpenTimer)
  scheduleClosePreview()
}
function onPopoverEnter() {
  pointerInPopover = true
  clearPreviewTimers()
}
function onPopoverLeave() {
  pointerInPopover = false
  scheduleClosePreview()
}
function onHoldChange(id: QuickItem, value: boolean) {
  if (preview.value !== id) return
  held.value = value
  scheduleClosePreview()
}
function openChatRoom(roomId?: string) {
  closePreview()
  emit('navigate')
  void router.push(roomId ? { path: '/communication', query: { room: roomId } } : '/communication')
}
const identity = computed(() => JSON.stringify([session.account?.accountId, session.userId]))
watch(identity, closePreview)
watch([isMobile, activeItem, () => conversations.visibleRooms.length], () => {
  if (preview.value && !canPreview(preview.value)) closePreview()
})
let clickTimer: ReturnType<typeof setTimeout> | undefined
function selectItem(id: NavItemId, event: MouseEvent) {
  if (busy.value) return
  closePreview()
  clearTimeout(clickTimer)
  if (id !== 'communication' || !event.detail || isMobile.value) return go(id)
  if (event.detail === 1) clickTimer = setTimeout(() => go(id), 240)
}
type WindowItem = 'communication' | 'drawings'
function floatInWorkspace(id: WindowItem) {
  tabs.ensureBackground(moduleTab(id))
  windows.float(id)
}
async function openWindow(id: WindowItem) {
  const owner = identity.value
  const path = tabs.tabs.find(tab => tab.key === id)?.path
  const query = path ? router.resolve(path).query : {}
  try {
    if (id === 'drawings' && window.waoDesktop?.drawingWindow) {
      await drawings.open(typeof query.drawing === 'string' ? query.drawing : undefined)
      return
    }
    if (id === 'communication' && window.waoDesktop?.openCommunication) {
      const room = document.querySelector<HTMLElement>('[data-active-room]')?.dataset.activeRoom
      await window.waoDesktop.openCommunication(room || (typeof query.room === 'string' ? query.room : undefined))
      return
    }
  } catch { /* 原生窗口不可用时仍可在工作区内悬浮。 */ }
  if (owner === identity.value) floatInWorkspace(id)
}
function showWindowMenu(event: MouseEvent | KeyboardEvent, id: NavItemId) {
  if (isMobile.value || (id !== 'communication' && id !== 'drawings')) return
  event.preventDefault()
  if (busy.value) return
  clearTimeout(clickTimer)
  closePreview()
  const detached = id === 'drawings' && drawings.detached
  const floating = windows.keys.includes(id)
  const actions: ContextAction[] = [{
    id: 'float', icon: 'ri-picture-in-picture-line',
    label: detached ? '显示独立窗口' : floating ? '显示悬浮窗口' : '设为悬浮',
    disabled: id === 'drawings' && drawings.moving,
    run: () => floating ? windows.float(id) : openWindow(id),
  }]
  if (detached) actions.push({
    id: 'dock', label: '收回主窗口', icon: 'ri-login-box-line',
    run: () => drawings.show({ type: 'close' }),
  })
  void contextMenu.value?.openAt(event, moduleTab(id).label, actions)
}
function detach() {
  if (busy.value) return
  closePreview()
  clearTimeout(clickTimer)
  if (isMobile.value) return
  const target = conversations.unreadTarget
  if (localHost?.openCommunication) {
    void localHost.openCommunication(target?.room, target?.message).catch((error: unknown) =>
      toast(typeof error === 'string' ? error : '消息窗口打开失败，请重试'),
    )
    return
  }
  const href = router.resolve({ path: '/communication/window', query: target }).href
  const chat = window.open(href, 'wao-communication', 'popup,width=1040,height=760')
  if (chat) chat.focus()
  else go('communication')
}
onBeforeUnmount(() => {
  clearTimeout(clickTimer)
  clearPreviewTimers()
})
function goSettings() { emit('navigate'); void router.push('/settings') }
function closeLink(link: ChatLinkTab) {
  const key = chatLinkTabKey(link.path)
  const next = key ? tabs.close(key) : null
  linkTabs.close(link.path)
  if (key && route.fullPath === link.path) void router.push(next?.path || '/')
}
function showLinkMenu(event: MouseEvent | KeyboardEvent, link: ChatLinkTab) {
  const icons = (Object.keys(CHAT_LINK_ICONS) as ChatLinkIcon[]).map(icon => ({
    id: icon, label: CHAT_LINK_ICONS[icon].label, icon,
    checked: (link.customIcon ?? link.icon) === icon,
    run: () => linkTabs.setIcon(link.path, icon),
  }))
  const anchor = event.type === 'contextmenu' ? undefined : event.currentTarget as HTMLElement
  void contextMenu.value?.openAt(event, link.title, [
    ...icons,
    { id: 'reset-icon', label: '恢复默认图标', icon: 'ri-restart-line', disabled: !link.customIcon, run: () => linkTabs.setIcon(link.path) },
    { id: 'close', label: '关闭链接', icon: 'ri-close-line', separatorBefore: true, run: () => closeLink(link) },
  ], anchor)
}
</script>

<template>
  <aside class="side" data-tauri-drag-region="deep" :class="{ collapsed: isCollapsed }" :style="{ '--navigation-width': `${navigationWidth}px` }">
    <template v-if="!isMobile">
      <PaneResizeHandle ref="handle" :storage-key="widthKey" label="全局导航宽度"
        :default-width="nav.collapsed ? compactWidth : 236" :min="compactWidth" :max="420" @resize="resizeNavigation" />
      <button class="side-toggle" type="button" :aria-label="toggleLabel" :title="toggleLabel"
        :aria-expanded="!isCollapsed" @click="toggleNavigation">
        <svg viewBox="0 0 12 12" width="12" height="12" aria-hidden="true">
          <path d="M7.5 2.5 4 6l3.5 3.5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
        </svg>
      </button>
    </template>
    <div class="side-heading">
      <RouterLink class="side-brand" to="/" aria-label="WAO 首页" title="首页" @click="emit('navigate')">
        <WaoLogo :wordmark="!isCollapsed" />
      </RouterLink>
    </div>
    <div class="user-row">
      <button class="user" type="button" :class="{ center: isCollapsed }"
        :aria-label="`${session.currentUser.name}，成员、权限与系统设置`" title="成员、权限与系统设置" @click="goSettings">
        <span class="avatar" :style="{ background: session.currentUser.color }">
          <img v-if="avatar && failedAvatar !== avatar" :src="avatar" alt="" @error="failedAvatar = avatar" />
          <template v-else>{{ session.currentUser.initial }}</template>
        </span>
        <span v-if="!isCollapsed" class="user-name">{{ session.currentUser.name }}</span>
      </button>
      <slot name="tools" />
    </div>

    <div class="search-row" :class="{ 'compact-search-row': isCollapsed }">
      <button class="search" :class="{ 'compact-search': isCollapsed }" aria-label="搜索功能与内容" :title="`搜索功能与内容（${searchShortcut}）`" aria-keyshortcuts="Meta+K Control+K" @click="emit('open-search')">
        <span :class="isCollapsed ? 'compact-search-icon' : 'search-icon'">
          <NavIcon name="search" :artwork="personalNavigationIcon('search')" />
        </span>
        <span class="search-text">{{ isCollapsed ? '搜索' : '搜索功能与内容' }}</span>
        <span v-if="!isCollapsed" class="kbd" aria-hidden="true">{{ searchShortcut }}</span>
      </button>
    </div>

    <nav ref="menuRef" class="menu" aria-label="主菜单">
      <div class="items">
        <template v-for="id in FIXED_NAV_IDS" :key="id">
        <button class="item"
          :aria-expanded="canPreview(id) ? preview === id : undefined"
          :aria-keyshortcuts="canPreview(id) ? 'ArrowDown' : undefined"
          :aria-haspopup="canPreview(id) ? 'dialog' : undefined"
          :class="{ active: activeItem === id, center: isCollapsed }"
          :aria-current="activeItem === id ? 'page' : undefined"
          :aria-label="id === 'communication' && conversations.unread ? '消息，' + conversations.unread + ' 条未读' : nav.itemMeta(id)?.label"
          :title="id === 'communication' && !isMobile ? '消息（悬停快捷发送，双击打开独立窗口）' : nav.itemMeta(id)?.label"
          @contextmenu="showWindowMenu($event, id)" @keydown.shift.f10="showWindowMenu($event, id)"
          @keydown.down="openQuick(id, $event)"
          @mouseenter="onItemEnter(id, $event)" @mouseleave="onItemLeave()"
          @click="selectItem(id, $event)" @dblclick="id === 'communication' && detach()">
          <span class="side-nav-icon">
            <NavIcon :name="id" :artwork="personalNavigationIcon(id)" :active="activeItem === id" />
            <span v-if="id === 'communication' && conversations.unread" class="side-chat-unread" aria-hidden="true">{{ conversations.unread > 99 ? '99+' : conversations.unread }}</span>
          </span>
          <span :class="isCollapsed ? 'compact-label' : 'item-label'">{{ nav.itemMeta(id)?.label }}</span>
        </button>
        </template>
        <div v-if="linkTabs.links.length" class="custom-links" aria-label="聊天链接">
          <div class="custom-link-divider" role="separator"></div>
          <div v-for="link in linkTabs.links" :key="link.path" class="custom-link-row">
            <RouterLink :to="link.path" class="item custom-link" :class="{ active: activeLink === link }"
              :aria-current-value="activeLink === link ? 'page' : 'false'"
              :title="link.title" :aria-label="link.title" @click="emit('navigate')"
              @contextmenu.prevent="showLinkMenu($event, link)" @keydown.shift.f10.prevent="showLinkMenu($event, link)">
              <WaoActionIcon :icon="link.customIcon ?? link.icon" :tone="CHAT_LINK_ICONS[link.customIcon ?? link.icon].tone"
                :selected="activeLink === link" variant="tile" />
              <span v-if="!isCollapsed" class="item-label">{{ link.title }}</span>
            </RouterLink>
            <button class="custom-link-options" type="button" :aria-label="`${link.title}的图标和链接选项`" aria-haspopup="menu"
              title="更换图标或关闭链接" @click="showLinkMenu($event, link)">
              <WaoActionIcon icon="ri-more-2-fill" />
            </button>
          </div>
        </div>
      </div>
    </nav>
    <DesktopUpdate v-if="localHost?.update" :host="localHost" :compact="isCollapsed" />
    <NavChatPreviewPopover
      :open="preview === 'communication'"
      :anchor-el="anchor"
      @busy-change="busy = $event"
      @pointer-enter="onPopoverEnter"
      @pointer-leave="onPopoverLeave"
      @close="closePreview"
      @open-room="openChatRoom"
      @hold-change="onHoldChange('communication', $event)"
    />
    <NavCapturePopover v-if="preview === 'todo'" :key="identity" open :anchor-el="anchor"
      @pointer-enter="onPopoverEnter" @pointer-leave="onPopoverLeave"
      @hold-change="onHoldChange('todo', $event)" @busy-change="busy = $event"
      @close="closePreview" @navigate="closePreview(); go('todo')" />
    <ContextActionMenu ref="contextMenu" />
  </aside>
</template>

<style scoped>
.custom-link-divider { border-top: 1px solid var(--wao-line-control); margin: var(--wao-space-1) 0; }
.custom-link-row { display: flex; align-items: center; min-width: 0; }
.custom-link-row .custom-link { flex: 1; min-width: 0; text-decoration: none; }
.custom-link-options { display: inline-grid; place-items: center; padding: 0; border: 0; border-radius: var(--wao-radius-control); background: transparent; color: var(--wao-text-3); cursor: pointer; }
.custom-link-options:hover, .custom-link-options:focus-visible { background: var(--wao-bg-hover); }
.side.collapsed .custom-link-row { position: relative; }
.side.collapsed .custom-link { justify-content: center; padding-inline: 0; min-height: 44px; }
.side.collapsed .custom-link-options { position: absolute; right: 0; top: 0; }
@media (hover: hover) and (pointer: fine) {
  .custom-link-options { opacity: 0; pointer-events: none; }
  .custom-link-row:hover .custom-link-options, .custom-link-row:focus-within .custom-link-options { opacity: 1; pointer-events: auto; }
}
.side.collapsed .menu {
  scrollbar-width: none;
}
.side.collapsed .menu::-webkit-scrollbar {
  display: none;
}
.side.collapsed .items {
  padding: 0 7px;
}
.side.collapsed .item.center {
  height: auto;
  min-height: 54px;
  flex-direction: column;
  gap: 3px;
  padding: 6px 2px 5px;
}
.side.collapsed .side-nav-icon {
  width: 22px;
  height: 22px;
}
.side.collapsed .item .compact-label {
  display: block;
  width: 100%;
  text-align: center;
  font-size: var(--wao-font-caption);
  font-weight: 500;
  line-height: 1.4;
  color: var(--wao-text-3);
  white-space: nowrap;
  transition: color 0.16s ease;
}
.side.collapsed .item:hover .compact-label,
.side.collapsed .item:focus-visible .compact-label {
  color: var(--wao-text);
}
.side.collapsed .item.active .compact-label {
  color: var(--wao-primary-text);
  font-weight: 600;
}
.side-heading { display: flex; align-items: center; flex: none; padding: var(--wao-window-controls-h, 8px) 14px 4px; }
.collapsed .side-heading { justify-content: center; padding-inline: 0; padding-bottom: 0; }
.side-brand {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 44px;
  min-height: 44px;
  color: var(--wao-primary-text);
  text-decoration: none;
  border-radius: var(--wao-radius-nav);
}
.side-brand:hover { background: var(--wao-nav-hover-bg); }
.side-toggle {
  position: absolute;
  z-index: 12;
  top: 30%;
  right: 0;
  transform: translate(50%, -50%);
  width: 16px;
  height: 44px;
  display: grid;
  place-items: center;
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-pill);
  padding: 0;
  background: var(--wao-bg-card);
  color: var(--wao-text-3);
  cursor: pointer;
  transition: opacity 0.16s ease;
}
.side-toggle::before { content: ''; position: absolute; inset: -4px -6px; }
.collapsed .side-toggle svg { transform: rotate(180deg); }
.side-toggle:hover, .side-toggle:focus-visible {
  color: var(--wao-primary-text);
  border-color: var(--wao-primary);
  box-shadow: var(--wao-shadow-card-hover);
}
@media (hover: hover) and (pointer: fine) {
  .side-toggle { opacity: 0; }
  .side:hover .side-toggle, .side-toggle:hover, .side-toggle:focus-visible { opacity: 1; }
}
.side-nav-icon {
  position: relative;
  width: 20px;
  height: 20px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
}
.side-chat-unread {
  position: absolute;
  top: -1px;
  left: 100%;
  transform: translate(-42%, -38%);
  min-width: 14px;
  line-height: 14px;
  text-align: center;
  white-space: nowrap;
  pointer-events: none;
  border-radius: 9px;
  background: var(--wao-danger);
  color: #fff;
  padding: 0 3px;
  font-size: 10px;
  font-weight: 600;
  box-shadow: var(--wao-nav-badge-ring);
}
.item.active .side-chat-unread {
  box-shadow: var(--wao-nav-badge-ring-active);
}
.side {
  position: relative;
  width: min(var(--navigation-width, var(--wao-side-w)), 30vw);
  background: var(--wao-bg-side);
  border-right: 1px solid var(--wao-line);
  display: flex;
  flex-direction: column;
  flex-shrink: 0;
}
.side.collapsed {
  width: var(--wao-side-w-collapsed);
}

.search-row {
  padding: 2px 10px 6px;
  container-type: inline-size;
}
.search {
  width: 100%;
  height: 34px;
  display: flex;
  align-items: center;
  gap: 8px;
  border: 1px solid var(--wao-line-control);
  background: var(--wao-bg-card);
  border-radius: var(--wao-radius-nav);
  padding: 0 10px;
  cursor: pointer;
  color: var(--wao-text-weak);
  font-size: var(--wao-font-help);
  transition:
    background-color 0.16s ease,
    border-color 0.16s ease,
    box-shadow 0.16s ease,
    color 0.16s ease;
}
.search-icon {
  width: 16px;
  height: 16px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}
.search:hover {
  border-color: var(--wao-nav-active-border);
  box-shadow: var(--wao-nav-hover-shadow);
  color: var(--wao-text-2);
}
.search:hover :deep(.nav-icon),
.search:focus-visible :deep(.nav-icon) {
  transform: scale(1.06);
}
.search-text {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
  text-align: left;
}
.compact-search-row { padding: 4px var(--wao-space-1) 6px; }
.compact-search {
  height: auto;
  min-height: 52px;
  flex-direction: column;
  justify-content: center;
  gap: 3px;
  padding: 5px 2px;
  border-color: transparent;
  background: transparent;
  color: var(--wao-text-3);
}
.compact-search-icon {
  width: 32px;
  height: 32px;
  padding: 7px;
  border-radius: var(--wao-radius-pill);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  background: var(--wao-nav-search-pill-bg);
  border: 1px solid var(--wao-nav-search-pill-border);
  box-shadow: var(--wao-shadow-card-hover);
  transition:
    transform 0.18s cubic-bezier(0.22, 1, 0.36, 1),
    background-color 0.16s ease,
    border-color 0.16s ease,
    box-shadow 0.16s ease;
}
.compact-search .search-text {
  flex: none;
  font-size: var(--wao-font-caption);
  font-weight: 500;
  text-align: center;
}
.compact-search:hover {
  background: var(--wao-nav-hover-bg);
  border-color: var(--wao-nav-hover-border);
  box-shadow: var(--wao-nav-hover-shadow);
  color: var(--wao-text);
}
.compact-search:hover .compact-search-icon,
.compact-search:focus-visible .compact-search-icon {
  background: var(--wao-nav-active-bg);
  border-color: var(--wao-nav-active-border);
  transform: scale(1.05);
}
.search:focus-visible { outline: 2px solid var(--wao-primary); outline-offset: 2px; }
@container (max-width: 192px) { .kbd { display: none; } }
.kbd {
  flex-shrink: 0;
  white-space: nowrap;
  font-size: 11px;
  border: 1px solid var(--wao-line-control);
  border-radius: 5px;
  padding: 0 5px;
  background: var(--wao-bg-page);
}

.menu {
  flex: 1;
  overflow-y: auto;
  overflow-x: hidden;
  padding: 4px 0 8px;
}
.items {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 0 8px;
}
.item {
  display: flex;
  align-items: center;
  gap: 10px;
  height: auto;
  min-height: 36px;
  padding: 6px 10px;
  border: 1px solid transparent;
  border-radius: var(--wao-radius-nav);
  background: transparent;
  color: var(--wao-text-2);
  font-size: var(--wao-font-body);
  cursor: pointer;
  justify-content: flex-start;
  transition:
    background-color 0.16s ease,
    border-color 0.16s ease,
    box-shadow 0.16s ease,
    color 0.16s ease,
    transform 0.12s ease;
}
.item.center {
  justify-content: center;
}
.item i {
  font-size: 16px;
  color: var(--wao-text-weak);
  flex-shrink: 0;
}
.item-label {
  flex: 1;
  text-align: left;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.item:hover {
  background: var(--wao-nav-hover-bg);
  border-color: var(--wao-nav-hover-border);
  box-shadow: var(--wao-nav-hover-shadow);
  color: var(--wao-text);
}
.item:active:not(.active) {
  background: var(--wao-nav-press-bg);
  transform: scale(0.98);
}
.item:hover :deep(.nav-icon),
.item:focus-visible :deep(.nav-icon) {
  transform: translateY(-0.5px) scale(1.06);
}
.item.active {
  background: var(--wao-nav-active-bg);
  border-color: var(--wao-nav-active-border);
  box-shadow: var(--wao-nav-active-shadow);
  color: var(--wao-primary-text);
}
.item.active:hover {
  background: var(--wao-nav-active-bg);
  border-color: var(--wao-nav-active-border);
  box-shadow: var(--wao-nav-active-shadow);
  color: var(--wao-primary-text);
}
.item.active:hover :deep(.nav-icon),
.item.active:focus-visible :deep(.nav-icon) {
  transform: none;
}
.item.active i {
  color: var(--wao-primary-text);
}
.item.active .item-label {
  font-weight: 600;
}
.user-row {
  display: flex;
  align-items: center;
  gap: var(--wao-space-1);
  flex: none;
  padding: 0 10px 10px;
}
.collapsed .user-row {
  order: 1;
  flex-direction: column-reverse;
  padding: 6px 8px;
  border-top: 1px solid var(--wao-line);
}
.user {
  flex: 1;
  min-width: 0;
  min-height: 40px;
  display: flex;
  align-items: center;
  gap: 9px;
  border: 1px solid transparent;
  background: none;
  border-radius: var(--wao-radius-nav);
  padding: 6px;
  cursor: pointer;
  justify-content: flex-start;
  transition:
    background-color 0.16s ease,
    border-color 0.16s ease,
    box-shadow 0.16s ease;
}
.user.center {
  width: 44px;
  min-height: 44px;
  justify-content: center;
}
.user:hover {
  background: var(--wao-nav-hover-bg);
  border-color: var(--wao-nav-hover-border);
  box-shadow: var(--wao-nav-hover-shadow);
}
.avatar {
  width: 26px;
  height: 26px;
  border-radius: var(--wao-radius-pill);
  color: var(--wao-on-primary);
  font-size: var(--wao-font-caption);
  font-weight: 600;
  box-shadow: var(--wao-nav-avatar-ring);
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}
.avatar img { width: 100%; height: 100%; border-radius: inherit; object-fit: cover; }
.user-name {
  font-size: var(--wao-font-body);
  font-weight: 500;
  color: var(--wao-text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

@media (prefers-reduced-motion: reduce) {
  .search,
  .compact-search-icon,
  .item,
  .user,
  .side-toggle,
  .side.collapsed .item .compact-label {
    transition: none;
  }
  .item:active:not(.active),
  .item:hover :deep(.nav-icon),
  .item:focus-visible :deep(.nav-icon),
  .search:hover :deep(.nav-icon),
  .search:focus-visible :deep(.nav-icon),
  .compact-search:hover .compact-search-icon,
  .compact-search:focus-visible .compact-search-icon {
    transform: none;
  }
}

@media (max-width: 760px) {
  .side { width: 100%; height: 100%; min-height: 0; border: 0; background: var(--wao-bg-card); box-shadow: none; }
  .side-heading { display: flex; padding: 8px 12px 0; }
  .search { height: 40px; font-size: 13px; }
  .search-row { padding: 8px 12px; }
  .kbd { display: none; }
  .menu { min-height: 0; overflow-y: auto; overscroll-behavior: contain; }
  .item { min-height: 44px; }
  .item:hover { background: var(--wao-bg-hover); border-color: transparent; box-shadow: none; }
  .item.active,
  .item.active:hover { background: var(--wao-primary-soft); border-color: var(--wao-primary-line); box-shadow: none; }
  .item-label { font-size: 13px; }
  .user { min-height: 44px; }
}
</style>
