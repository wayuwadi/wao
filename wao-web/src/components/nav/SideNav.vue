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
import { hasDesktopToolbar } from '@/utils/desktopToolbar'
import { FIXED_NAV_IDS, type NavItemId } from '@/config/nav'
import { personalNavigationIcon } from '@/config/navigationIcons'
import { chatLinkTabKey, useChatLinkTabs, type ChatLinkTab } from '@/stores/chatLinkTabs'
import { useTabsStore } from '@/stores/tabs'
import { CHAT_LINK_ICONS, type ChatLinkIcon } from '@/utils/chatLinks'
import { focusDialog } from '@/utils/dialogFocus'
import { toast } from '@/composables/toast'
const linkTabs = useChatLinkTabs()
const tabs = useTabsStore()
const linkMenu = ref<InstanceType<typeof ContextActionMenu>>()
const emit = defineEmits<{ (e: 'open-search'): void; (e: 'navigate'): void }>()
const nav = useNavStore()
import { useConversations } from '@/stores/conversations'
const session = useSessionStore()
const conversations = useConversations()
const route = useRoute()
const router = useRouter()
const isMobile = useIsMobile()
const localHost = desktopHost()
const desktopToolbar = hasDesktopToolbar()
const searchShortcut = /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent) ? '⌘K' : 'Ctrl+K'
const isCollapsed = computed(() => !isMobile.value && nav.collapsed)
const navigationWidth = ref(236)
function resizeNavigation(width: number) {
  navigationWidth.value = width
  const compact = width < 140
  if (nav.collapsed !== compact) nav.toggleCollapse()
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
  emit('navigate')
  const target = id === 'communication' ? conversations.unreadTarget : undefined
  void router.push(target ? { path: meta.path, query: target } : meta.path)
}
type QuickItem = 'communication' | 'notes' | 'todo'
const preview = ref<QuickItem>()
const anchor = ref<HTMLElement | null>(null)
const noteMounted = ref(false)
const held = ref(false)
const busy = ref(false)
let pointerInAnchor = false
let pointerInPopover = false
let previewOpenTimer: ReturnType<typeof setTimeout> | undefined
let previewCloseTimer: ReturnType<typeof setTimeout> | undefined

function canPreview(id: NavItemId): id is QuickItem {
  return !isMobile.value && (id === 'notes' || id === 'todo' ||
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
  if (id === 'notes') noteMounted.value = true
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
watch(identity, () => {
  closePreview()
  noteMounted.value = false
})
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
  void linkMenu.value?.openAt(event, link.title, [
    ...icons,
    { id: 'reset-icon', label: '恢复默认图标', icon: 'ri-restart-line', disabled: !link.customIcon, run: () => linkTabs.setIcon(link.path) },
    { id: 'close', label: '关闭链接', icon: 'ri-close-line', separatorBefore: true, run: () => closeLink(link) },
  ], anchor)
}
</script>

<template>
  <aside class="side" :class="{ collapsed: isCollapsed }" :style="{ '--navigation-width': `${navigationWidth}px` }">
    <PaneResizeHandle v-if="!isMobile" :storage-key="`wao:navigation-width:${session.currentUser.id}`" label="全局导航宽度" :default-width="nav.collapsed ? 68 : 236" :min="68" :max="420" @resize="resizeNavigation" />
    <div v-if="!isCollapsed && !desktopToolbar" class="side-heading">
      <RouterLink v-if="!desktopToolbar && !isCollapsed" class="side-brand" to="/" aria-label="WAO 首页" @click="emit('navigate')">
        <WaoLogo wordmark />
      </RouterLink>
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
    <div class="user-row">
      <button
        class="user"
        :class="{ center: isCollapsed }"
        title="成员、权限与系统设置"
        @click="goSettings"
      >
        <span class="avatar" :style="{ background: session.currentUser.color }">{{
          session.currentUser.initial
        }}</span>
        <template v-if="!isCollapsed">
          <span class="user-meta">
            <span class="user-name">{{ session.currentUser.name }}</span>
            <span class="user-role">{{ session.currentUser.role }}</span>
          </span>
          <WaoActionIcon icon="ri-settings-4-line" />
        </template>
      </button>
    </div>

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
    <template v-for="kind in (['notes', 'todo'] as const)" :key="kind">
      <NavCapturePopover v-if="preview === kind || (kind === 'notes' && noteMounted)" :key="identity"
        :kind="kind" :open="preview === kind" :anchor-el="anchor"
        @pointer-enter="onPopoverEnter" @pointer-leave="onPopoverLeave"
        @hold-change="onHoldChange(kind, $event)" @busy-change="busy = $event"
        @close="closePreview" @navigate="closePreview(); go(kind)" />
    </template>
    <ContextActionMenu ref="linkMenu" />
  </aside>
</template>

<style scoped>
.custom-link-divider { border-top: 1px solid var(--wao-line-control); margin: var(--wao-space-1) 0; }
.custom-link-row { display: flex; align-items: center; min-width: 0; }
.custom-link-row .custom-link { flex: 1; min-width: 0; text-decoration: none; }
.custom-link-options { display: inline-grid; place-items: center; padding: 0; border: 0; border-radius: var(--wao-radius-control); background: transparent; color: var(--wao-text-3); cursor: pointer; }
.custom-link-options:hover, .custom-link-options:focus-visible { background: var(--wao-bg-hover); }
.side.collapsed .custom-link { padding-inline: 4px; }
.favorite-drop-target { outline: 1px solid var(--wao-primary); background: var(--wao-primary-soft); }
.favorite-order-status { color: var(--wao-text-3); font-size: var(--wao-font-caption); }
.favorite-children { margin-left: 22px; border-left: 1px solid var(--wao-line); padding-left: 4px; }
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
  gap: 3px;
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
.side-heading {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 4px 10px;
  min-height: 36px;
  flex-shrink: 0;
}
.collapsed .side-heading {
  justify-content: center;
  padding: 4px;
}
.side-brand { display: inline-flex; color: var(--wao-primary-text); text-decoration: none; border-radius: 6px; }
.side-brand :deep(.wao-logo-name) { font-weight: 600; }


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
.all-functions {
  display: flex;
  align-items: center;
  gap: 9px;
  margin: 4px 12px 8px;
  padding: 9px 12px;
  border: 1px solid var(--wao-line);
  border-radius: 8px;
  background: var(--wao-bg-card);
  color: var(--wao-text);
  cursor: pointer;
  font-size: 12px;
}
.nav-save-error {
  margin: 0 12px 8px;
  padding: 8px;
  border-radius: 6px;
  background: var(--wao-danger-bg);
  color: var(--wao-danger-strong);
  font-size: 11px;
}
.nav-save-error button {
  border: 0;
  background: none;
  color: inherit;
  text-decoration: underline;
  cursor: pointer;
}

.side {
  position: relative;
  width: min(var(--navigation-width, var(--wao-side-w)), 30vw);
  background: var(--wao-bg-side);
  border-right: 1px solid var(--wao-line);
  display: flex;
  flex-direction: column;
  flex-shrink: 0;
  overflow: hidden;
}
.side.collapsed {
  width: var(--wao-side-w-collapsed);
}

.brand-row {
  display: flex;
  align-items: center;
  gap: 9px;
  padding: 14px 14px 10px;
  min-width: 0;
}
.brand-mark {
  width: 28px;
  height: 28px;
  border-radius: 8px;
  background: var(--wao-primary);
  color: #fff;
  display: flex;
  align-items: center;
  justify-content: center;
  font-weight: 700;
  font-size: 10px;
  flex-shrink: 0;
}
.org {
  display: flex;
  align-items: center;
  gap: 5px;
  border: none;
  background: none;
  cursor: pointer;
  padding: 2px 4px;
  border-radius: 6px;
  min-width: 0;
}
.org:hover {
  background: var(--wao-bg-hover-2);
}
.org-name {
  font-size: 13.5px;
  font-weight: 600;
  color: var(--wao-text);
  white-space: nowrap;
}
.org i {
  color: var(--wao-text-weak);
  font-size: 14px;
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
  border-radius: 50%;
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
.group-label {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 4px;
  border: none;
  background: none;
  padding: 14px 18px 5px;
  font-size: var(--wao-font-caption);
  color: var(--wao-text-weak);
  letter-spacing: 1.5px;
  cursor: pointer;
  text-align: left;
}
.group-label:hover {
  color: var(--wao-text-3);
}
.group-label i {
  font-size: 13px;
}
.group-gap {
  height: 12px;
  border-bottom: 1px solid var(--wao-line);
  margin: 0 12px 12px;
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
  font-size: 13px;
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
.fav-remove {
  display: inline-flex;
  padding: 4px;
  color: var(--wao-warning-strong);
  border-radius: 5px;
}
.fav-remove:hover {
  background: var(--wao-warning-bg);
}
.fav-remove i {
  color: inherit;
  font-size: 14px;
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
.item.dragging {
  opacity: 0.45;
}
.item.drag-over {
  outline: 2px dashed var(--wao-primary);
  outline-offset: -2px;
}
.item[draggable='true'] {
  cursor: grab;
}

.quick-row {
  padding: 4px 10px;
  border-top: 1px solid var(--wao-line);
  display: flex;
  align-items: center;
  gap: 4px;
  min-height: 40px;
  transition:
    background 0.15s ease,
    box-shadow 0.15s ease;
}
.quick-row.drag-over {
  background: var(--wao-primary-soft);
  box-shadow: inset 0 0 0 2px var(--wao-primary);
}
.dock-item {
  width: 32px;
  height: 32px;
  display: grid;
  flex: none;
  place-items: center;
  padding: 0;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: var(--wao-text-3);
  cursor: grab;
}
.dock-item:hover {
  background: var(--wao-bg-hover-2);
}
.dock-item.active {
  color: var(--wao-primary-text);
  background: var(--wao-primary-soft);
}
.dock-item.dragging {
  opacity: 0.42;
}
.dock-item.drag-over {
  outline: 2px dashed var(--wao-primary);
  outline-offset: -2px;
}
.dock-item i {
  font-size: 16px;
}
.dock-hint {
  color: var(--wao-text-faint);
  font-size: 11px;
}
.dock-saving {
  margin-left: auto;
  color: var(--wao-primary-text);
  animation: spin 0.9s linear infinite;
}
@keyframes spin {
  to {
    transform: rotate(360deg);
  }
}
.menu-action-mask,
.rename-mask,
.group-dialog-mask {
  position: fixed;
  z-index: 1300;
  inset: 0;
}
.group-dialog-mask { z-index: 1310; display: grid; place-items: center; padding: 18px; background: rgba(14, 18, 32, .38); }
.group-dialog { width: min(420px, 100%); max-height: min(78dvh, 680px); box-sizing: border-box; padding: 18px; overflow: hidden; border: 1px solid var(--wao-line); border-radius: 14px; background: var(--wao-bg-card); color: var(--wao-text); box-shadow: var(--wao-shadow-pop-2); }
.group-dialog h2 { margin: 0 0 14px; color: var(--wao-text); font-size: 16px; }
.group-dialog > label { display: block; margin-bottom: 7px; color: var(--wao-text-2); font-size: 12px; font-weight: 600; }
.group-dialog > input { width: 100%; height: 38px; box-sizing: border-box; padding: 0 10px; border: 1px solid var(--wao-line-control); border-radius: 8px; background: var(--wao-bg-page); color: var(--wao-text); outline: none; }
.group-dialog > input:focus { border-color: var(--wao-primary); box-shadow: 0 0 0 2px var(--wao-primary-soft); }
.group-dialog > p { margin: 9px 0 0; color: var(--wao-text-weak); font-size: 12px; line-height: 1.5; }
.group-dialog > p[role='alert'] { color: var(--wao-danger-strong); }
.group-dialog > div { display: flex; justify-content: flex-end; gap: 8px; margin-top: 14px; }
.group-dialog > div > button { min-height: 34px; padding: 0 12px; border: 1px solid var(--wao-line-control); border-radius: 8px; background: var(--wao-bg-card); color: var(--wao-text-2); cursor: pointer; }
.group-dialog > div > button.primary { border-color: var(--wao-primary); background: var(--wao-primary); color: #fff; }
.group-dialog button:disabled { opacity: .58; cursor: wait; }
.menu-actions {
  position: fixed;
  width: 170px;
  box-sizing: border-box;
  padding: 6px;
  border: 1px solid var(--wao-line);
  border-radius: 10px;
  background: var(--wao-bg-card);
  box-shadow: var(--wao-shadow-pop-2);
  display: grid;
  gap: 2px;
}
.menu-actions button {
  min-height: 34px;
  padding: 0 9px;
  border: 0;
  border-radius: 7px;
  background: transparent;
  color: var(--wao-text);
  cursor: pointer;
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 12px;
}
.menu-actions button:hover:not(:disabled) {
  background: var(--wao-bg-hover-2);
}
.menu-actions button.danger {
  color: var(--wao-danger-strong);
}
.menu-actions button:disabled {
  opacity: 0.55;
  cursor: default;
}
.menu-actions p {
  margin: 5px;
  color: var(--wao-danger-strong);
  font-size: var(--wao-font-caption);
  line-height: 1.4;
}
.rename-menu {
  position: fixed;
  width: 260px;
  box-sizing: border-box;
  padding: 12px;
  border: 1px solid var(--wao-line);
  border-radius: 10px;
  background: var(--wao-bg-card);
  box-shadow: 0 12px 36px rgba(16, 18, 28, 0.2);
}
.rename-menu label {
  display: block;
  margin-bottom: 8px;
  color: var(--wao-text-2);
  font-size: 12px;
  font-weight: 600;
}
.rename-menu input {
  width: 100%;
  height: 34px;
  box-sizing: border-box;
  padding: 0 9px;
  border: 1px solid var(--wao-line-control);
  border-radius: 7px;
  background: var(--wao-bg-card);
  color: var(--wao-text);
  outline: none;
}
.rename-menu input:focus {
  border-color: var(--wao-primary);
  box-shadow: 0 0 0 2px var(--wao-primary-soft);
}
.rename-menu p {
  margin: 8px 0 0;
  color: var(--wao-danger-strong);
  font-size: var(--wao-font-caption);
}
.rename-menu > div {
  display: flex;
  justify-content: flex-end;
  gap: 7px;
  margin-top: 10px;
}
.rename-menu button {
  min-height: 30px;
  padding: 0 11px;
  border: 1px solid var(--wao-line);
  border-radius: 7px;
  background: var(--wao-bg-card);
  color: var(--wao-text-3);
  cursor: pointer;
}
.rename-menu button.primary {
  border-color: var(--wao-primary);
  background: var(--wao-primary);
  color: #fff;
}
.rename-menu button:disabled {
  opacity: 0.55;
  cursor: default;
}
.user-row {
  border-top: 1px solid var(--wao-line);
  padding: 10px;
}
.user {
  width: 100%;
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
  border-radius: 50%;
  color: #fff;
  font-size: 12px;
  font-weight: 600;
  box-shadow: var(--wao-nav-avatar-ring);
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}
.user-meta {
  flex: 1;
  min-width: 0;
  text-align: left;
  display: flex;
  flex-direction: column;
}
.user-name {
  font-size: 12.5px;
  font-weight: 500;
  color: var(--wao-text);
}
.user-role {
  font-size: 11px;
  color: var(--wao-text-weak);
}
.user-row i {
  color: var(--wao-text-weak);
  font-size: 15px;
}

@media (prefers-reduced-motion: reduce) {
  .search,
  .compact-search-icon,
  .item,
  .user,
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
  .item { min-height: 40px; }
  .item:hover { background: var(--wao-bg-hover); border-color: transparent; box-shadow: none; }
  .item.active,
  .item.active:hover { background: var(--wao-primary-soft); border-color: var(--wao-primary-line); box-shadow: none; }
  .item-label { font-size: 13px; }
  .group-label { font-size: var(--wao-font-caption); }
  .user { min-height: 44px; }
}
</style>
