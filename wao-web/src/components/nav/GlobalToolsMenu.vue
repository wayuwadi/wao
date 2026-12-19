<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import VersionUpdateNotice from '@/components/ui/VersionUpdateNotice.vue'
import NotificationFeedPanel from '@/components/notifications/NotificationFeedPanel.vue'
import ReleaseUpdatesTab from '@/components/release/ReleaseUpdatesTab.vue'
import { useNotificationCenter } from '@/composables/useNotificationCenter'
import { useOverlayDismiss } from '@/composables/overlayDismiss'
import { blockCompanions } from '@/composables/quietCompanions'
import { useConversations } from '@/stores/conversations'
import { useSessionStore } from '@/stores/session'
import type { ReleaseEdition, ReleaseHighlight } from '@/types/featureExplorer'

type CenterTab = 'notifications' | 'updates'

interface VersionNoticeExposed {
  availableVersion?: string
  upcoming?: ReleaseEdition | null
  loading?: boolean
  loadError?: string
  saveError?: string
  busy?: boolean
  busyLabel?: string
  load?: () => Promise<void>
  update?: () => void
  experience?: (item: ReleaseHighlight) => Promise<void>
}

const router = useRouter()
const route = useRoute()
const chats = useConversations()
const session = useSessionStore()

const open = ref(false)
const activeTab = ref<CenterTab>('notifications')
const updateAvailable = ref(false)
const justUpdated = ref(false)
const updateArriving = ref(false)

const trigger = ref<HTMLButtonElement>()
const panel = ref<HTMLElement>()
const closeButton = ref<HTMLButtonElement>()
const versionNotice = ref<VersionNoticeExposed>()

function close(restoreFocus = true) {
  open.value = false
  if (restoreFocus) trigger.value?.focus()
}

const notifications = useNotificationCenter({
  onNavigate: () => close(false),
})

watch(open, (value) => blockCompanions('tools', value), { flush: 'sync' })
onBeforeUnmount(() => blockCompanions('tools', false))

const hasAlertDot = computed(
  () => notifications.hasUnread.value || updateAvailable.value || chats.unread > 0,
)

const triggerLabel = computed(() =>
  [
    '通知中心',
    notifications.hasUnread.value && `${notifications.unreadCount.value} 条未读`,
    chats.unread > 0 && `消息未读 ${chats.unread}`,
    updateAvailable.value ? '有新版本可更新' : justUpdated.value && '已更新',
  ]
    .filter(Boolean)
    .join('，'),
)

const position = ref<Record<string, string>>({
  left: '12px',
  top: '12px',
  width: '420px',
  height: '580px',
})

function place() {
  if (!open.value) return
  const edge = 12
  const vw = window.innerWidth
  const vh = window.innerHeight
  if (vw <= 560) {
    position.value = {}
    return
  }
  const width = Math.min(420, vw - edge * 2)
  const height = Math.max(320, Math.min(600, vh - edge * 2))
  const rect = trigger.value?.getBoundingClientRect()
  if (!rect || (rect.width === 0 && rect.height === 0)) {
    position.value = {
      left: `${edge}px`,
      top: `${edge}px`,
      width: `${width}px`,
      height: `${height}px`,
    }
    return
  }
  const canOpenRight = rect.right + edge + width <= vw - edge
  const left = canOpenRight
    ? rect.right + edge
    : Math.max(edge, Math.min(rect.left, vw - width - edge))
  const inLowerHalf = rect.top > vh / 2
  const top = inLowerHalf
    ? Math.max(edge, vh - height - edge)
    : Math.max(edge, Math.min(rect.top, vh - height - edge))
  position.value = {
    left: `${Math.max(edge, left)}px`,
    top: `${top}px`,
    width: `${width}px`,
    height: `${height}px`,
  }
}

async function toggle() {
  if (open.value) {
    close()
    return
  }
  activeTab.value = 'notifications'
  open.value = true
  await nextTick()
  place()
  closeButton.value?.focus()
  void notifications.load(Boolean(notifications.snapshot.value))
}

function selectTab(tab: CenterTab) {
  activeTab.value = tab
  if (tab === 'updates' && updateAvailable.value && !versionNotice.value?.upcoming) {
    void versionNotice.value?.load?.()
  }
}

function openUnreadChat() {
  close(false)
  void router.push({ path: '/communication', query: chats.unreadTarget })
}

function openNotificationSettings() {
  close(false)
  void router.push('/settings?tab=notifications')
}

function outside(event: PointerEvent) {
  if (
    event.target instanceof Node &&
    !panel.value?.contains(event.target) &&
    !trigger.value?.contains(event.target)
  ) {
    open.value = false
  }
}

useOverlayDismiss(() => open.value, () => close(), outside)
watch(() => route.fullPath, () => {
  open.value = false
})
watch(() => session.currentUser.id, () => {
  open.value = false
})

onMounted(() => {
  window.addEventListener('resize', place)
  window.addEventListener('scroll', place, true)
})
onBeforeUnmount(() => {
  window.removeEventListener('resize', place)
  window.removeEventListener('scroll', place, true)
})
</script>

<template>
  <div class="global-tools">
    <button
      ref="trigger"
      class="tools-trigger"
      :class="{ 'has-update': updateAvailable, 'update-arriving': updateArriving }"
      data-desktop-action="notifications"
      type="button"
      :title="triggerLabel"
      :aria-label="triggerLabel"
      aria-haspopup="dialog"
      :aria-expanded="open"
      aria-controls="notification-center-panel"
      @click="toggle"
    >
      <i class="ri-notification-3-line" aria-hidden="true"></i>
      <span
        v-if="notifications.hasUnread.value"
        class="notification-badge"
        aria-hidden="true"
      >{{ notifications.unreadLabel.value }}</span>
      <span v-else-if="hasAlertDot" class="tools-dot" aria-hidden="true"></span>
    </button>

    <VersionUpdateNotice
      ref="versionNotice"
      headless
      :anchor="trigger"
      @available-change="updateAvailable = $event"
      @updated-change="justUpdated = $event"
      @arrival-change="updateArriving = $event"
      @opened="open = false"
    />

    <Teleport to="body">
      <section
        v-if="open"
        id="notification-center-panel"
        ref="panel"
        class="center-panel"
        :style="position"
        role="dialog"
        aria-label="通知中心"
      >
        <header class="center-header">
          <div class="center-tabs" role="tablist" aria-label="通知中心切换">
            <button
              type="button"
              role="tab"
              class="center-tab"
              :class="{ active: activeTab === 'notifications' }"
              :aria-selected="activeTab === 'notifications'"
              @click="selectTab('notifications')"
            >
              <span>通知</span>
              <span v-if="notifications.hasUnread.value" class="tab-count">
                {{ notifications.unreadLabel.value }}
              </span>
            </button>
            <button
              type="button"
              role="tab"
              class="center-tab"
              :class="{ active: activeTab === 'updates' }"
              :aria-selected="activeTab === 'updates'"
              @click="selectTab('updates')"
            >
              <span>更新</span>
              <span
                v-if="updateAvailable || justUpdated"
                class="tab-dot"
                :aria-label="updateAvailable ? '有新版本' : '已更新'"
              ></span>
            </button>
          </div>

          <div class="center-actions">
            <button
              v-if="activeTab === 'notifications'"
              type="button"
              class="header-icon-btn"
              :disabled="notifications.loading.value || notifications.refreshing.value"
              aria-label="刷新通知"
              title="刷新通知"
              @click="notifications.refresh"
            >
              <i
                :class="notifications.refreshing.value ? 'ri-loader-4-line spin' : 'ri-refresh-line'"
                aria-hidden="true"
              ></i>
            </button>
            <button
              type="button"
              class="header-icon-btn"
              aria-label="打开通知设置"
              title="通知设置"
              @click="openNotificationSettings"
            >
              <i class="ri-settings-3-line" aria-hidden="true"></i>
            </button>
            <button
              ref="closeButton"
              type="button"
              class="header-icon-btn"
              aria-label="收起通知中心"
              title="收起"
              @click="close()"
            >
              <i class="ri-close-line" aria-hidden="true"></i>
            </button>
          </div>
        </header>

        <NotificationFeedPanel
          v-if="activeTab === 'notifications'"
          :snapshot="notifications.snapshot.value"
          :loading="notifications.loading.value"
          :refreshing="notifications.refreshing.value"
          :marking-read="notifications.markingRead.value"
          :load-error="notifications.loadError.value"
          :read-error="notifications.readError.value"
          :unread-count="notifications.unreadCount.value"
          :unread-label="notifications.unreadLabel.value"
          :has-unread="notifications.hasUnread.value"
          :is-event-unread="notifications.isEventUnread"
          :chat-unread-count="chats.unread"
          @mark-all-read="notifications.markAllRead"
          @open-event="notifications.openEvent"
          @open-chat="openUnreadChat"
          @navigate="notifications.navigate"
          @retry="notifications.load()"
          @refresh="notifications.refresh"
        />

        <ReleaseUpdatesTab
          v-else
          :available-version="versionNotice?.availableVersion || ''"
          :upcoming="versionNotice?.upcoming ?? null"
          :loading-upcoming="Boolean(versionNotice?.loading)"
          :load-error="versionNotice?.loadError || ''"
          :save-error="versionNotice?.saveError || ''"
          :busy="Boolean(versionNotice?.busy)"
          :busy-label="versionNotice?.busyLabel || ''"
          :just-updated="justUpdated"
          @retry-upcoming="versionNotice?.load?.()"
          @update="versionNotice?.update?.()"
          @experience="versionNotice?.experience?.($event)"
          @navigate-history="close(false)"
        />
      </section>
    </Teleport>
  </div>
</template>

<style scoped>
.global-tools {
  display: inline-flex;
  align-items: center;
  flex: none;
}
.tools-trigger {
  position: relative;
  display: inline-grid;
  place-items: center;
  width: 32px;
  height: 32px;
  padding: 0;
  border: 0;
  border-radius: var(--wao-radius-control);
  background: transparent;
  color: var(--wao-text-2);
  font-size: var(--wao-font-section);
  cursor: pointer;
}
.tools-trigger:hover,
.tools-trigger[aria-expanded='true'] {
  background: var(--wao-primary-soft);
  color: var(--wao-primary-text);
}
.tools-trigger:focus-visible {
  outline: 2px solid var(--wao-primary);
  outline-offset: 2px;
}
.tools-dot {
  position: absolute;
  top: 5px;
  right: 5px;
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--wao-primary);
}
.notification-badge {
  position: absolute;
  top: -2px;
  right: -4px;
  min-width: 16px;
  height: 16px;
  padding: 0 4px;
  border-radius: var(--wao-radius-pill);
  background: var(--wao-primary);
  color: var(--wao-on-primary);
  box-shadow: var(--wao-nav-badge-ring);
  font-size: var(--wao-font-caption);
  font-weight: var(--wao-weight-heading);
  font-variant-numeric: tabular-nums;
  line-height: 1;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  pointer-events: none;
}
.tools-trigger.has-update {
  color: var(--wao-primary-text);
}
.tools-trigger.update-arriving > i {
  animation: tools-update-knock 2s ease-in-out 5;
}
@keyframes tools-update-knock {
  0%,
  100% {
    transform: translateY(0) rotate(0);
  }
  18% {
    transform: translateY(-4px) rotate(-14deg);
  }
  30% {
    transform: translateY(-4px) rotate(14deg);
  }
  45% {
    transform: rotate(-6deg);
  }
}
@media (prefers-reduced-motion: reduce) {
  .tools-trigger.update-arriving > i {
    animation: none;
  }
}
.center-panel {
  position: fixed;
  z-index: 1100;
  display: flex;
  flex-direction: column;
  box-sizing: border-box;
  overflow: hidden;
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-modal);
  background: var(--wao-bg-card);
  color: var(--wao-text);
  box-shadow: var(--wao-shadow-modal);
}
.center-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--wao-space-1);
  padding: 10px 12px 10px var(--wao-space-2);
  border-bottom: 1px solid var(--wao-line);
  flex: none;
}
.center-tabs {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 2px;
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-sub-2);
}
.center-tab {
  position: relative;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-height: 28px;
  padding: 0 12px;
  border: 0;
  border-radius: var(--wao-radius-control);
  background: transparent;
  color: var(--wao-text-3);
  font-size: var(--wao-font-help);
  font-weight: 500;
  cursor: pointer;
}
.center-tab:hover {
  color: var(--wao-text);
}
.center-tab.active {
  background: var(--wao-bg-card);
  color: var(--wao-text);
  font-weight: var(--wao-weight-heading);
  box-shadow: var(--wao-shadow-card-hover);
}
.tab-count {
  min-width: 18px;
  height: 18px;
  padding: 0 5px;
  border-radius: var(--wao-radius-pill);
  background: var(--wao-primary-soft);
  color: var(--wao-primary-text);
  font-size: var(--wao-font-caption);
  font-weight: var(--wao-weight-heading);
  font-variant-numeric: tabular-nums;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}
.tab-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--wao-primary);
}
.center-actions {
  display: inline-flex;
  align-items: center;
  gap: 2px;
}
.header-icon-btn {
  display: inline-grid;
  place-items: center;
  width: 28px;
  height: 28px;
  border: 0;
  border-radius: var(--wao-radius-control);
  background: transparent;
  color: var(--wao-text-3);
  font-size: var(--wao-font-body);
  cursor: pointer;
}
.header-icon-btn:hover:not(:disabled) {
  background: var(--wao-bg-hover);
  color: var(--wao-text);
}
.header-icon-btn:disabled {
  opacity: 0.5;
  cursor: default;
}
.header-icon-btn:focus-visible,
.center-tab:focus-visible {
  outline: 2px solid var(--wao-primary);
  outline-offset: 2px;
}
.spin {
  animation: center-spin 0.9s linear infinite;
}
@keyframes center-spin {
  to {
    transform: rotate(360deg);
  }
}
@media (max-width: 560px) {
  .center-panel {
    inset: 8px;
    width: auto;
    height: auto;
    max-height: calc(100dvh - 16px);
  }
}
@media (pointer: coarse) {
  .tools-trigger,
  .header-icon-btn {
    min-width: 44px;
    min-height: 44px;
  }
  .center-tab {
    min-height: 36px;
  }
}
</style>
