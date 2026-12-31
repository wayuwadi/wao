<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useOverlayDismiss } from '@/composables/overlayDismiss'
import { useSessionStore } from '@/stores/session'
import { useConversations } from '@/stores/conversations'
import { useNotificationCenter } from '@/composables/useNotificationCenter'
import { resolveNotificationBellState, useOrcaHub } from '@/composables/useOrcaHub'
import { toast } from '@/composables/toast'
import NotificationFeedPanel from '@/components/notifications/NotificationFeedPanel.vue'
import OrcaHubBucket from '@/components/notifications/OrcaHubBucket.vue'
import ReleaseUpdatesTab from '@/components/release/ReleaseUpdatesTab.vue'

type CenterTab = 'notifications' | 'updates'

const props = withDefaults(
  defineProps<{
    row?: boolean
    returnFocus?: HTMLElement
    hasUpdate?: boolean
    showAiStats?: boolean
    showRequestMonitoring?: boolean
    showMemberUsage?: boolean
  }>(),
  {
    hasUpdate: false,
    showAiStats: true,
    showRequestMonitoring: true,
    showMemberUsage: true,
  },
)
const emit = defineEmits<{ 'unread-change': [value: boolean]; opened: [] }>()

const route = useRoute()
const router = useRouter()
const session = useSessionStore()
const chats = useConversations()
const orca = useOrcaHub()

const trigger = ref<HTMLButtonElement>()
const closeButton = ref<HTMLButtonElement>()
const open = ref(false)
const activeTab = ref<CenterTab>('notifications')
const feedViewMode = ref<'events' | 'usage'>('events')
const updateCleared = ref(false)

watch(
  () => props.hasUpdate,
  (val) => {
    if (val) updateCleared.value = false
  },
)

function close(restoreFocus = true) {
  open.value = false
  if (restoreFocus) (props.returnFocus ?? trigger.value)?.focus()
}

const notifications = useNotificationCenter({
  onNavigate: () => close(false),
})

const hasUnreadUpdate = computed(() => Boolean(props.hasUpdate) && !updateCleared.value)

const combinedUnreadCount = computed(() =>
  notifications.unreadCount.value > 0 ? notifications.unreadCount.value : chats.unread,
)

const bellState = computed(() =>
  resolveNotificationBellState({
    isDesktopBridgeAvailable: orca.isDesktopBridgeAvailable.value,
    needsYouCount: orca.needsYouCount.value,
    workingCount: orca.workingCount.value,
    unreadCount: combinedUnreadCount.value,
    hasUnreadUpdate: hasUnreadUpdate.value,
  }),
)

const isRefreshing = computed(
  () => notifications.loading.value || notifications.refreshing.value || orca.loading.value,
)

const hasFooterLinks = computed(
  () => props.showAiStats || props.showRequestMonitoring || props.showMemberUsage,
)

watch(notifications.hasUnread, (value) => emit('unread-change', value), { immediate: true })

async function toggle() {
  open.value = !open.value
  if (!open.value) return
  activeTab.value = 'notifications'
  feedViewMode.value = 'events'
  emit('opened')
  await nextTick()
  if (open.value) closeButton.value?.focus()
  await notifications.load(Boolean(notifications.snapshot.value))
  if (orca.isDesktopBridgeAvailable.value) {
    void orca.refresh({ forceRefresh: false, includeWorktrees: true })
  }
}

function selectTab(tab: CenterTab) {
  activeTab.value = tab
  if (tab === 'updates') {
    updateCleared.value = true
  }
}

async function handleRefreshAll() {
  const tasks: Promise<unknown>[] = [notifications.refresh()]
  if (orca.isDesktopBridgeAvailable.value) {
    tasks.push(orca.refresh({ forceRefresh: true, includeWorktrees: true }))
  }
  await Promise.allSettled(tasks)
}

function openUnreadChat() {
  close(false)
  void router.push({ path: '/communication', query: chats.unreadTarget })
}

function openMemberUsageFromUpdates() {
  feedViewMode.value = 'usage'
  activeTab.value = 'notifications'
}

async function handleMarkAllRead() {
  const ok = await notifications.markAllRead()
  if (ok) {
    toast('已将全部通知标为已读', 'ri-check-double-line')
  }
}

useOverlayDismiss(() => open.value, () => close())
watch(() => route.fullPath, () => close(false))
watch(() => session.currentUser.id, () => close(false))
</script>

<template>
  <button
    ref="trigger"
    class="notification-trigger"
    :class="[
      `priority-${bellState.priority.toLowerCase()}`,
      { 'tool-menu-row': row },
    ]"
    :data-bell-priority="bellState.priority"
    data-desktop-action="notifications"
    type="button"
    :title="bellState.tooltip"
    :aria-label="bellState.ariaLabel"
    aria-haspopup="dialog"
    :aria-expanded="open"
    @click="toggle"
  >
    <i class="ri-notification-3-line" aria-hidden="true"></i>
    <template v-if="row">
      <span class="row-name">通知与动态</span>
      <small>{{ bellState.label || (bellState.priority === 'P5' ? '暂无待处理' : bellState.tooltip) }}</small>
      <i class="ri-arrow-right-s-line" aria-hidden="true"></i>
    </template>
    <template v-else>
      <span
        v-if="bellState.priority === 'P1'"
        class="bell-badge is-amber wao-tabular"
        data-testid="bell-badge-p1"
        aria-live="polite"
      >{{ bellState.label }}</span>
      <span
        v-else-if="bellState.priority === 'P2'"
        class="bell-dot is-blue"
        data-testid="bell-dot-p2"
        aria-hidden="true"
      ></span>
      <span
        v-else-if="bellState.priority === 'P3'"
        class="notification-badge wao-tabular"
        data-testid="bell-badge-p3"
        aria-live="polite"
      >{{ bellState.label }}</span>
      <span
        v-else-if="bellState.priority === 'P4'"
        class="bell-dot is-muted"
        data-testid="bell-dot-p4"
        aria-hidden="true"
      ></span>
    </template>
  </button>

  <Teleport to="body">
    <div v-if="open" class="notification-layer">
      <button
        class="notification-mask"
        type="button"
        aria-label="关闭通知中心"
        @click="close()"
      ></button>
      <aside
        class="notification-panel"
        role="dialog"
        aria-modal="true"
        aria-labelledby="notification-title"
      >
        <header class="notification-head">
          <div class="notification-head-top">
            <h2 id="notification-title">通知与动态</h2>
            <div class="head-actions">
              <button
                v-if="activeTab === 'notifications'"
                type="button"
                class="head-icon-btn"
                :disabled="isRefreshing"
                aria-label="刷新通知"
                title="刷新"
                @click="handleRefreshAll"
              >
                <i class="ri-refresh-line" :class="{ spin: isRefreshing }" aria-hidden="true"></i>
              </button>
              <button
                type="button"
                class="head-icon-btn"
                aria-label="打开通知设置"
                title="通知设置"
                @click="notifications.navigate('/settings?tab=notifications')"
              >
                <i class="ri-settings-3-line" aria-hidden="true"></i>
              </button>
              <button
                ref="closeButton"
                type="button"
                class="head-icon-btn"
                aria-label="关闭通知中心"
                title="关闭"
                @click="close()"
              >
                <i class="ri-close-line" aria-hidden="true"></i>
              </button>
            </div>
          </div>

          <div class="center-tabs" role="tablist" aria-label="通知与动态切换">
            <button
              type="button"
              role="tab"
              class="center-tab"
              :class="{ active: activeTab === 'notifications' }"
              :aria-selected="activeTab === 'notifications'"
              @click="selectTab('notifications')"
            >
              <span>动态与通知</span>
              <span
                v-if="bellState.priority === 'P1'"
                class="tab-count is-amber wao-tabular"
              >{{ bellState.label }}</span>
              <span
                v-else-if="bellState.priority === 'P2'"
                class="tab-dot is-blue"
                aria-hidden="true"
              ></span>
              <span
                v-else-if="bellState.priority === 'P3'"
                class="tab-count wao-tabular"
              >{{ bellState.label }}</span>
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
              <span v-if="hasUnreadUpdate" class="tab-dot is-muted" aria-hidden="true"></span>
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
          :initial-view-mode="feedViewMode"
          :show-ai-stats="showAiStats"
          :show-request-monitoring="showRequestMonitoring"
          :show-member-usage="showMemberUsage"
          @mark-all-read="handleMarkAllRead"
          @open-event="notifications.openEvent"
          @open-chat="openUnreadChat"
          @navigate="notifications.navigate"
          @retry="notifications.load()"
          @refresh="notifications.refresh"
        >
          <template #priority>
            <OrcaHubBucket />
          </template>
        </NotificationFeedPanel>

        <template v-else>
          <ReleaseUpdatesTab @navigate-history="close(false)" />
          <footer v-if="hasFooterLinks" class="feed-footer" aria-label="统计与记录入口">
            <button v-if="showAiStats" type="button" class="footer-link" @click="notifications.navigate('/dashboard')">
              <i class="ri-bar-chart-box-line" aria-hidden="true"></i>
              <span>AI 统计</span>
            </button>
            <button
              v-if="showRequestMonitoring"
              type="button"
              class="footer-link"
              @click="notifications.navigate('/request-monitoring')"
            >
              <i class="ri-pulse-line" aria-hidden="true"></i>
              <span>请求监控</span>
            </button>
            <button v-if="showMemberUsage" type="button" class="footer-link" @click="openMemberUsageFromUpdates">
              <i class="ri-team-line" aria-hidden="true"></i>
              <span>成员使用</span>
            </button>
          </footer>
        </template>
      </aside>
    </div>
  </Teleport>
</template>

<style scoped>
.notification-trigger {
  position: relative;
  width: 34px;
  height: 34px;
  border: 1px solid transparent;
  background: transparent;
  border-radius: var(--wao-radius-control);
  cursor: pointer;
  color: var(--wao-text-3);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  transition: background-color 0.16s ease, border-color 0.16s ease, color 0.16s ease;
}
.notification-trigger:hover,
.notification-trigger[aria-expanded='true'] {
  background: var(--wao-bg-hover-2);
  color: var(--wao-primary-text);
}
.notification-trigger.priority-p1 {
  background: var(--wao-orca-amber-bell-bg);
  border-color: var(--wao-orca-amber-bell-border);
  color: var(--wao-orca-amber-bell-fg);
}
.notification-trigger.priority-p2 {
  background: var(--wao-orca-working-bg);
  border-color: var(--wao-orca-working-border);
  color: var(--wao-orca-working-fg);
}
.notification-trigger i {
  font-size: var(--wao-font-section);
}
.bell-badge,
.notification-badge {
  position: absolute;
  top: -4px;
  right: -5px;
  min-width: 17px;
  height: 17px;
  padding: 0 4px;
  border: 2px solid var(--wao-bg-card);
  border-radius: var(--wao-radius-pill);
  font-size: var(--wao-font-caption);
  line-height: 1;
  font-weight: var(--wao-weight-heading);
  display: inline-flex;
  align-items: center;
  justify-content: center;
}
.bell-badge.is-amber {
  background: var(--wao-orca-amber-badge-bg);
  color: var(--wao-orca-amber-badge-fg);
  isolation: isolate;
}
.bell-badge.is-amber::after {
  content: '';
  position: absolute;
  inset: 0;
  z-index: -1;
  border-radius: inherit;
  background: var(--wao-orca-amber-badge-bg);
  pointer-events: none;
  will-change: transform, opacity;
  animation: centerAmberHalo 2.2s ease-in-out infinite;
}
.notification-badge {
  background: var(--wao-primary);
  color: var(--wao-on-primary);
}
.bell-dot {
  position: absolute;
  top: 4px;
  right: 4px;
  width: 8px;
  height: 8px;
  border-radius: 50%;
  box-shadow: var(--wao-nav-badge-ring);
}
.bell-dot.is-blue {
  background: var(--wao-orca-working-dot);
  isolation: isolate;
}
.bell-dot.is-blue::after {
  content: '';
  position: absolute;
  inset: 0;
  z-index: -1;
  border-radius: inherit;
  background: var(--wao-orca-working-dot);
  pointer-events: none;
  will-change: transform, opacity;
  animation: centerBluePulse 2s ease-in-out infinite;
}
.bell-dot.is-muted {
  width: 7px;
  height: 7px;
  background: var(--wao-bell-muted-dot);
}
@keyframes centerAmberHalo {
  0% {
    transform: scale(1);
    opacity: 0.45;
  }
  50%,
  100% {
    transform: scale(1.35, 1.55);
    opacity: 0;
  }
}
@keyframes centerBluePulse {
  0% {
    transform: scale(1);
    opacity: 0.48;
  }
  50%,
  100% {
    transform: scale(2.2);
    opacity: 0;
  }
}
.notification-layer {
  position: fixed;
  inset: 0;
  z-index: 1200;
}
.notification-mask {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  border: 0;
  background: var(--wao-mask-bg);
  cursor: default;
}
.notification-panel {
  position: absolute;
  top: 8px;
  right: 8px;
  bottom: 8px;
  width: min(420px, calc(100vw - 16px));
  display: flex;
  flex-direction: column;
  overflow: hidden;
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-modal);
  background: var(--wao-bg-card);
  box-shadow: var(--wao-shadow-modal);
  color: var(--wao-text);
}
.notification-head {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 12px var(--wao-space-2) 10px;
  border-bottom: 1px solid var(--wao-line);
  flex: none;
}
.notification-head-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--wao-space-1);
}
.notification-head h2 {
  margin: 0;
  font-size: var(--wao-font-section);
  font-weight: var(--wao-weight-heading);
  line-height: var(--wao-line-heading);
}
.head-actions {
  display: inline-flex;
  align-items: center;
  gap: 2px;
}
.head-icon-btn {
  width: 30px;
  height: 30px;
  border: 0;
  border-radius: var(--wao-radius-control);
  background: transparent;
  color: var(--wao-text-3);
  cursor: pointer;
  display: inline-grid;
  place-items: center;
}
.head-icon-btn:hover:not(:disabled) {
  background: var(--wao-bg-hover-2);
  color: var(--wao-text);
}
.head-icon-btn:disabled {
  opacity: 0.55;
  cursor: default;
}
.center-tabs {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 3px;
  padding: 3px;
  border-radius: var(--wao-radius-control);
  background: var(--wao-hub-tab-track);
}
.center-tab {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  min-height: 28px;
  padding: 0 10px;
  border: 1px solid transparent;
  border-radius: var(--wao-radius-control-inner);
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
  background: var(--wao-hub-tab-active-bg);
  border-color: var(--wao-hub-tab-active-border);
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
  display: inline-flex;
  align-items: center;
  justify-content: center;
}
.tab-count.is-amber {
  background: var(--wao-orca-amber-badge-bg);
  color: var(--wao-orca-amber-badge-fg);
}
.tab-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
}
.tab-dot.is-blue {
  background: var(--wao-orca-working-dot);
}
.tab-dot.is-muted {
  background: var(--wao-bell-muted-dot);
}
.spin {
  animation: notification-spin 0.85s linear infinite;
}
@keyframes notification-spin {
  to {
    transform: rotate(360deg);
  }
}
.feed-footer {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px;
  padding: 6px 10px;
  border-top: 1px solid var(--wao-line);
  background: var(--wao-bg-sub);
  flex: none;
}
.notification-panel :deep(.source-filter-bar) {
  gap: 6px;
}
.footer-link {
  flex: 1;
  min-width: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  min-height: 30px;
  padding: 0 8px;
  border: 0;
  border-radius: var(--wao-radius-control);
  background: transparent;
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
  white-space: nowrap;
  cursor: pointer;
}
.footer-link:hover {
  background: var(--wao-bg-hover);
  color: var(--wao-text);
}
.tool-menu-row {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  min-height: 40px;
  height: auto;
  padding: 8px 10px;
  border: 0;
  border-radius: var(--wao-radius-control);
  background: transparent;
  color: var(--wao-text-2);
  font-size: var(--wao-font-help);
  text-align: left;
  cursor: pointer;
}
.tool-menu-row:hover {
  background: var(--wao-bg-hover);
}
.tool-menu-row .row-name {
  display: inline;
  flex: 1;
}
.tool-menu-row small {
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
}
@media (prefers-reduced-motion: reduce) {
  .notification-trigger {
    transition: none;
  }
  .bell-badge.is-amber,
  .bell-dot.is-blue,
  .spin {
    animation: none;
  }
}
@media (max-width: 560px) {
  .notification-panel {
    inset: 0;
    width: 100%;
    border: 0;
    border-radius: 0;
  }
}
@media (pointer: coarse) {
  .tool-menu-row,
  .head-icon-btn,
  .footer-link {
    min-height: 44px;
  }
  .head-icon-btn {
    min-width: 44px;
  }
}
</style>
