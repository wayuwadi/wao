<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import VersionUpdateNotice from '@/components/ui/VersionUpdateNotice.vue'
import NotificationFeedPanel from '@/components/notifications/NotificationFeedPanel.vue'
import OrcaHubBucket from '@/components/notifications/OrcaHubBucket.vue'
import ReleaseUpdatesTab from '@/components/release/ReleaseUpdatesTab.vue'
import { useNotificationCenter } from '@/composables/useNotificationCenter'
import { resolveNotificationBellState, useOrcaHub } from '@/composables/useOrcaHub'
import { requestOpenRegiaPanorama } from '@/utils/regiaDeck'
import { releaseJustUpdated } from '@/composables/releaseUpdateState'
import { useOverlayDismiss } from '@/composables/overlayDismiss'
import { blockCompanions } from '@/composables/quietCompanions'
import { useConversations } from '@/stores/conversations'
import { useSessionStore } from '@/stores/session'
import type { ReleaseEdition, ReleaseHighlight } from '@/types/featureExplorer'

type CenterTab = 'decision' | 'notifications' | 'updates'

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
const orca = useOrcaHub()

const open = ref(false)
const activeTab = ref<CenterTab>('notifications')
const feedViewMode = ref<'events' | 'usage'>('events')
const updateAvailable = ref(false)
const justUpdated = ref(false)
const updateArriving = ref(false)
const acknowledgedUpdateKey = ref('')

const trigger = ref<HTMLButtonElement>()
const panel = ref<HTMLElement>()
const closeButton = ref<HTMLButtonElement>()
const orcaBucketRef = ref<InstanceType<typeof OrcaHubBucket>>()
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

const currentUpdateKey = computed(() => {
  if (updateAvailable.value) return versionNotice.value?.availableVersion || 'available'
  if (justUpdated.value) return 'just-updated'
  return ''
})

const hasUnreadUpdate = computed(
  () => Boolean(currentUpdateKey.value) && acknowledgedUpdateKey.value !== currentUpdateKey.value,
)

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

const panelTitle = computed(() =>
  orca.isDesktopBridgeAvailable.value ? '决策中心' : '通知与动态',
)

const position = ref<Record<string, string>>({
  left: '12px',
  top: '12px',
  width: '360px',
  height: '620px',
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
  const width = Math.min(360, vw - edge * 2)
  const height = Math.max(360, Math.min(640, vh - edge * 2))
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
  const sideRect = trigger.value?.closest<HTMLElement>('.side')?.getBoundingClientRect()
  const anchorRight = sideRect ? Math.max(rect.right, sideRect.right) : rect.right
  const canOpenRight = anchorRight + edge + width <= vw - edge
  const left = canOpenRight
    ? anchorRight + edge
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
  activeTab.value = orca.isDesktopBridgeAvailable.value ? 'decision' : 'notifications'
  feedViewMode.value = 'events'
  open.value = true
  await nextTick()
  place()
  closeButton.value?.focus()
  void notifications.load(Boolean(notifications.snapshot.value))
  if (orca.isDesktopBridgeAvailable.value) {
    void orca.refreshOnPanelOpen({ includeWorktrees: true })
  }
}

function selectTab(tab: CenterTab) {
  activeTab.value = tab
  if (tab === 'updates') {
    if (currentUpdateKey.value) {
      acknowledgedUpdateKey.value = currentUpdateKey.value
    }
    if (releaseJustUpdated.value) {
      releaseJustUpdated.value = false
    }
    if (updateAvailable.value && !versionNotice.value?.upcoming) {
      void versionNotice.value?.load?.()
    }
  }
}

async function focusDecisionArea(section: 'decisions' | 'bots') {
  activeTab.value = 'decision'
  await nextTick()
  orcaBucketRef.value?.focusSection(section)
}

async function handleLightRefresh() {
  const tasks: Promise<unknown>[] = [notifications.refresh()]
  if (orca.isDesktopBridgeAvailable.value) {
    tasks.push(orca.manualRefresh())
  }
  await Promise.allSettled(tasks)
}

async function handleOpenPanorama() {
  close(false)
  requestOpenRegiaPanorama()
  if (route.path !== '/') {
    await router.push({ path: '/', query: { regia: '1' } })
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

function openMemberUsageFromUpdates() {
  feedViewMode.value = 'usage'
  activeTab.value = 'notifications'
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
      :class="[
        `priority-${bellState.priority.toLowerCase()}`,
        {
          'has-update': updateAvailable,
          'update-arriving': updateArriving && bellState.priority === 'P4',
          'is-open': open,
        },
      ]"
      :data-bell-priority="bellState.priority"
      data-desktop-action="notifications"
      type="button"
      :title="bellState.tooltip"
      :aria-label="bellState.ariaLabel"
      aria-haspopup="dialog"
      :aria-expanded="open"
      aria-controls="notification-center-panel"
      @click="toggle"
    >
      <i class="ri-notification-3-line" aria-hidden="true"></i>
      <span
        v-if="bellState.priority === 'P1'"
        class="bell-badge is-amber wao-tabular"
        data-testid="bell-badge-p1"
        aria-hidden="true"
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
        aria-hidden="true"
      >{{ bellState.label }}</span>
      <span
        v-else-if="bellState.priority === 'P4'"
        class="bell-dot is-muted"
        data-testid="bell-dot-p4"
        aria-hidden="true"
      ></span>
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
      <Transition name="center-pop">
        <section
          v-if="open"
          id="notification-center-panel"
          ref="panel"
          class="center-panel"
          :style="position"
          role="dialog"
          aria-labelledby="notification-center-title"
        >
          <header class="center-header">
            <div class="center-header-top">
              <div class="center-title-group">
                <h2 id="notification-center-title" class="center-title">{{ panelTitle }}</h2>
                <span
                  v-if="orca.justUpdated.value"
                  class="center-updated-hint"
                  data-testid="nc-just-updated"
                  role="status"
                >
                  刚刚更新
                </span>
              </div>
              <div class="center-actions">
                <button
                  v-if="!orca.isDesktopBridgeAvailable.value"
                  type="button"
                  class="header-icon-btn"
                  :disabled="isRefreshing"
                  aria-label="刷新通知"
                  title="轻刷新"
                  data-testid="nc-light-refresh"
                  @click="handleLightRefresh"
                >
                  <i class="ri-refresh-line" :class="{ spin: isRefreshing }" aria-hidden="true"></i>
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
                  aria-label="收起决策中心"
                  title="关闭"
                  @click="close()"
                >
                  <i class="ri-close-line" aria-hidden="true"></i>
                </button>
              </div>
            </div>

            <!-- 顶栏 1 行摘要：左侧 待决定 N · 工作中 M · Worker K，右侧仅放轻刷新与全景监控 ↗ -->
            <div
              v-if="orca.isDesktopBridgeAvailable.value"
              class="decision-summary-bar"
              data-testid="nc-summary-bar"
            >
              <div class="summary-metrics wao-tabular">
                <button
                  type="button"
                  class="summary-metric"
                  :class="{ 'is-amber': orca.needsYouCount.value > 0 }"
                  data-testid="nc-summary-needs"
                  @click="focusDecisionArea('decisions')"
                >
                  待决定 <strong>{{ orca.needsYouCount.value }}</strong>
                </button>
                <span class="summary-sep" aria-hidden="true">·</span>
                <button
                  type="button"
                  class="summary-metric"
                  :class="{ 'is-working': orca.workingCount.value > 0 }"
                  data-testid="nc-summary-working"
                  @click="focusDecisionArea('bots')"
                >
                  工作中 <strong>{{ orca.workingCount.value }}</strong>
                </button>
                <span class="summary-sep" aria-hidden="true">·</span>
                <button
                  type="button"
                  class="summary-metric"
                  data-testid="nc-summary-workers"
                  @click="focusDecisionArea('bots')"
                >
                  Worker <strong>{{ orca.activeWorkerCount.value }}</strong>
                </button>
              </div>
              <div class="summary-actions">
                <button
                  type="button"
                  class="summary-icon-btn"
                  :disabled="isRefreshing"
                  aria-label="轻刷新"
                  title="轻刷新"
                  data-testid="nc-light-refresh"
                  @click="handleLightRefresh"
                >
                  <i class="ri-refresh-line" :class="{ spin: isRefreshing }" aria-hidden="true"></i>
                </button>
                <button
                  type="button"
                  class="summary-panorama-btn"
                  data-testid="nc-open-panorama"
                  @click="handleOpenPanorama"
                >
                  <span>全景监控 ↗</span>
                </button>
              </div>
            </div>
          </header>

          <div class="center-body">
            <OrcaHubBucket
              v-if="activeTab === 'decision' && orca.isDesktopBridgeAvailable.value"
              ref="orcaBucketRef"
              @open-panorama="handleOpenPanorama"
            />

            <NotificationFeedPanel
              v-else-if="activeTab === 'notifications'"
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
              @mark-all-read="notifications.markAllRead"
              @open-event="notifications.openEvent"
              @open-chat="openUnreadChat"
              @navigate="notifications.navigate"
              @retry="notifications.load()"
              @refresh="notifications.refresh"
            />

            <template v-else>
              <ReleaseUpdatesTab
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
              <footer class="center-footer" aria-label="统计与记录入口">
                <button type="button" class="footer-link" @click="notifications.navigate('/dashboard')">
                  <i class="ri-bar-chart-box-line" aria-hidden="true"></i>
                  <span>AI 统计</span>
                </button>
                <button type="button" class="footer-link" @click="notifications.navigate('/request-monitoring')">
                  <i class="ri-pulse-line" aria-hidden="true"></i>
                  <span>请求监控</span>
                </button>
                <button type="button" class="footer-link" @click="openMemberUsageFromUpdates">
                  <i class="ri-team-line" aria-hidden="true"></i>
                  <span>成员使用</span>
                </button>
              </footer>
            </template>
          </div>

          <!-- 底部分段标签：决策与 Bot | 消息动态 | 版本更新 -->
          <nav class="center-bottom-tabs" role="tablist" aria-label="决策中心视图切换" data-testid="nc-bottom-tabs">
            <button
              v-if="orca.isDesktopBridgeAvailable.value"
              type="button"
              role="tab"
              class="center-tab"
              :class="{ active: activeTab === 'decision' }"
              :aria-selected="activeTab === 'decision'"
              data-testid="nc-tab-decision"
              @click="selectTab('decision')"
            >
              <span>决策与 Bot</span>
              <span
                v-if="orca.needsYouCount.value > 0"
                class="tab-count is-amber wao-tabular"
              >{{ orca.needsYouCount.value > 99 ? '99+' : orca.needsYouCount.value }}</span>
              <span
                v-else-if="orca.workingCount.value > 0"
                class="tab-dot is-blue"
                aria-hidden="true"
              ></span>
            </button>
            <button
              type="button"
              role="tab"
              class="center-tab"
              :class="{ active: activeTab === 'notifications' }"
              :aria-selected="activeTab === 'notifications'"
              data-testid="nc-tab-notifications"
              @click="selectTab('notifications')"
            >
              <span>消息动态</span>
              <span
                v-if="combinedUnreadCount > 0"
                class="tab-count wao-tabular"
              >{{ combinedUnreadCount > 99 ? '99+' : combinedUnreadCount }}</span>
            </button>
            <button
              type="button"
              role="tab"
              class="center-tab"
              :class="{ active: activeTab === 'updates' }"
              :aria-selected="activeTab === 'updates'"
              data-testid="nc-tab-updates"
              @click="selectTab('updates')"
            >
              <span>版本更新</span>
              <span
                v-if="hasUnreadUpdate"
                class="tab-dot is-muted"
                :aria-label="updateAvailable ? '有新版本' : '有新更新记录'"
              ></span>
            </button>
          </nav>
        </section>
      </Transition>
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
  width: 34px;
  height: 34px;
  padding: 0;
  border: 1px solid transparent;
  border-radius: var(--wao-radius-control);
  background: transparent;
  color: var(--wao-text-2);
  font-size: var(--wao-font-section);
  cursor: pointer;
  transition: background-color 0.16s ease, border-color 0.16s ease, color 0.16s ease;
}
.tools-trigger:hover,
.tools-trigger[aria-expanded='true'] {
  background: var(--wao-primary-soft);
  border-color: var(--wao-primary-line);
  color: var(--wao-primary-text);
}
.tools-trigger.priority-p1 {
  background: var(--wao-orca-amber-bell-bg);
  border-color: var(--wao-orca-amber-bell-border);
  color: var(--wao-orca-amber-bell-fg);
}
.tools-trigger.priority-p2 {
  background: var(--wao-orca-working-bg);
  border-color: var(--wao-orca-working-border);
  color: var(--wao-orca-working-fg);
}
.tools-trigger:focus-visible {
  outline: 2px solid var(--wao-primary);
  outline-offset: 2px;
}
.bell-badge,
.notification-badge {
  position: absolute;
  top: -4px;
  right: -5px;
  min-width: 17px;
  height: 17px;
  padding: 0 4px;
  border-radius: var(--wao-radius-pill);
  box-shadow: var(--wao-nav-badge-ring);
  font-size: var(--wao-font-caption);
  font-weight: var(--wao-weight-heading);
  line-height: 1;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  pointer-events: none;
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
  animation: bellAmberHalo 2.2s ease-in-out infinite;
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
  pointer-events: none;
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
  animation: bellBluePulse 2s ease-in-out infinite;
}
.bell-dot.is-muted {
  width: 7px;
  height: 7px;
  background: var(--wao-bell-muted-dot);
}
@keyframes bellAmberHalo {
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
@keyframes bellBluePulse {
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
.tools-trigger.has-update.priority-p4 {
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
  color-scheme: inherit;
}
.center-pop-enter-active,
.center-pop-leave-active {
  transition:
    opacity 0.16s cubic-bezier(0.22, 1, 0.36, 1),
    transform 0.16s cubic-bezier(0.22, 1, 0.36, 1);
}
.center-pop-enter-from,
.center-pop-leave-to {
  opacity: 0;
  transform: translateY(8px);
}
.center-header {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 12px var(--wao-space-2) 10px;
  border-bottom: 1px solid var(--wao-line);
  flex: none;
}
.center-header-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--wao-space-1);
}
.center-title-group {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}
.center-title {
  margin: 0;
  font-size: var(--wao-font-section);
  font-weight: var(--wao-weight-heading);
  line-height: var(--wao-line-heading);
  color: var(--wao-text);
}
.center-updated-hint {
  color: var(--wao-success-strong);
  font-size: var(--wao-font-caption);
  white-space: nowrap;
}
.decision-summary-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 6px;
}
.summary-metrics {
  display: inline-flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px;
  font-size: var(--wao-font-caption);
  color: var(--wao-text-3);
}
.summary-metric {
  border: 0;
  padding: 2px 4px;
  border-radius: var(--wao-radius-checkbox);
  background: transparent;
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
  cursor: pointer;
  white-space: nowrap;
}
.summary-metric strong {
  color: var(--wao-text);
  font-weight: var(--wao-weight-heading);
}
.summary-metric.is-amber,
.summary-metric.is-amber strong {
  color: var(--wao-orca-amber-fg);
}
.summary-metric.is-working,
.summary-metric.is-working strong {
  color: var(--wao-orca-working-fg);
}
.summary-metric:hover {
  background: var(--wao-bg-hover);
}
.summary-sep {
  color: var(--wao-text-weak);
}
.summary-actions {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex: none;
}
.summary-icon-btn {
  width: 26px;
  height: 26px;
  border: 0;
  border-radius: var(--wao-radius-control);
  background: transparent;
  color: var(--wao-text-3);
  cursor: pointer;
  display: inline-grid;
  place-items: center;
}
.summary-icon-btn:hover:not(:disabled) {
  background: var(--wao-bg-hover-2);
  color: var(--wao-text);
}
.summary-icon-btn:disabled {
  opacity: 0.5;
  cursor: default;
}
.summary-panorama-btn {
  min-height: 26px;
  padding: 0 9px;
  border: 0;
  border-radius: var(--wao-radius-control);
  background: var(--wao-primary-soft);
  color: var(--wao-primary-text);
  font-size: var(--wao-font-caption);
  font-weight: var(--wao-weight-heading);
  white-space: nowrap;
  cursor: pointer;
  transition: background-color 0.14s ease;
}
.summary-panorama-btn:hover {
  background: var(--wao-primary-soft-2);
}
.center-body {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
.center-bottom-tabs {
  display: flex;
  align-items: center;
  gap: 3px;
  padding: 6px 8px;
  border-top: 1px solid var(--wao-line);
  background: var(--wao-hub-tab-track);
  flex: none;
}
.center-tab {
  flex: 1;
  min-width: 0;
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  min-height: 30px;
  padding: 0 6px;
  border: 1px solid transparent;
  border-radius: var(--wao-radius-control-inner);
  background: transparent;
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
  font-weight: 500;
  white-space: nowrap;
  cursor: pointer;
  transition: background-color 0.15s ease, border-color 0.15s ease, color 0.15s ease;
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
  min-width: 17px;
  height: 17px;
  padding: 0 4px;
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
  transition: background-color 0.15s ease, color 0.15s ease;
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
.center-tab:focus-visible,
.footer-link:focus-visible,
.summary-panorama-btn:focus-visible {
  outline: 2px solid var(--wao-primary);
  outline-offset: 2px;
}
.spin {
  animation: center-spin 0.85s linear infinite;
}
@keyframes center-spin {
  to {
    transform: rotate(360deg);
  }
}
.center-footer {
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 6px 10px;
  border-top: 1px solid var(--wao-line);
  background: var(--wao-bg-sub);
  flex: none;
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
  transition: background-color 0.15s ease, color 0.15s ease;
}
.footer-link:hover {
  background: var(--wao-bg-hover);
  color: var(--wao-text);
}
@media (prefers-reduced-motion: reduce) {
  .tools-trigger,
  .center-tab,
  .header-icon-btn,
  .footer-link,
  .center-pop-enter-active,
  .center-pop-leave-active {
    transition: none;
  }
  .bell-badge.is-amber::after,
  .bell-dot.is-blue::after,
  .tools-trigger.update-arriving > i,
  .spin {
    animation: none;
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
  .header-icon-btn,
  .footer-link {
    min-width: 44px;
    min-height: 44px;
  }
  .center-tab {
    min-height: 36px;
  }
}
</style>
