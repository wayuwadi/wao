<script setup lang="ts">
import { nextTick, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import { useOverlayDismiss } from '@/composables/overlayDismiss'
import { useSessionStore } from '@/stores/session'
import { useNotificationCenter } from '@/composables/useNotificationCenter'
import NotificationFeedPanel from '@/components/notifications/NotificationFeedPanel.vue'

const props = defineProps<{ row?: boolean; returnFocus?: HTMLElement }>()
const emit = defineEmits<{ 'unread-change': [value: boolean]; opened: [] }>()

const route = useRoute()
const session = useSessionStore()
const trigger = ref<HTMLButtonElement>()
const closeButton = ref<HTMLButtonElement>()
const open = ref(false)

function close(restoreFocus = true) {
  open.value = false
  if (restoreFocus) (props.returnFocus ?? trigger.value)?.focus()
}

const notifications = useNotificationCenter({
  onNavigate: () => close(false),
})

watch(notifications.hasUnread, (value) => emit('unread-change', value), { immediate: true })

async function toggle() {
  open.value = !open.value
  if (!open.value) return
  emit('opened')
  await nextTick()
  if (open.value) closeButton.value?.focus()
  await notifications.load(Boolean(notifications.snapshot.value))
}

useOverlayDismiss(() => open.value, () => close())
watch(() => route.fullPath, () => close(false))
watch(() => session.currentUser.id, () => close(false))
</script>

<template>
  <button
    ref="trigger"
    class="notification-trigger"
    :class="{ 'tool-menu-row': row }"
    data-desktop-action="notifications"
    type="button"
    :title="notifications.hasUnread.value ? `通知中心，${notifications.unreadCount.value} 条未读` : '通知中心'"
    :aria-label="notifications.hasUnread.value ? `通知中心，${notifications.unreadCount.value} 条未读` : '通知中心'"
    aria-haspopup="dialog"
    :aria-expanded="open"
    @click="toggle"
  >
    <i class="ri-notification-3-line" aria-hidden="true"></i>
    <template v-if="row">
      <span class="row-name">通知</span>
      <small>{{ notifications.hasUnread.value ? `${notifications.unreadLabel.value} 条未读` : '暂无未读' }}</small>
      <i class="ri-arrow-right-s-line" aria-hidden="true"></i>
    </template>
    <span v-if="notifications.hasUnread.value && !row" class="notification-badge" aria-live="polite">
      {{ notifications.unreadLabel.value }}
    </span>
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
          <div>
            <h2 id="notification-title">通知中心</h2>
          </div>
          <button
            type="button"
            class="head-icon-btn"
            :disabled="notifications.loading.value || notifications.refreshing.value"
            aria-label="刷新通知"
            title="刷新通知"
            @click="notifications.refresh"
          >
            <i :class="notifications.refreshing.value ? 'ri-loader-4-line spin' : 'ri-refresh-line'" aria-hidden="true"></i>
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
            @click="close()"
          >
            <i class="ri-close-line" aria-hidden="true"></i>
          </button>
        </header>

        <NotificationFeedPanel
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
          @mark-all-read="notifications.markAllRead"
          @open-event="notifications.openEvent"
          @navigate="notifications.navigate"
          @retry="notifications.load()"
          @refresh="notifications.refresh"
        />
      </aside>
    </div>
  </Teleport>
</template>

<style scoped>
.notification-trigger {
  position: relative;
  width: 32px;
  height: 32px;
  border: 0;
  background: none;
  border-radius: var(--wao-radius-control);
  cursor: pointer;
  color: var(--wao-text-3);
  display: flex;
  align-items: center;
  justify-content: center;
}
.notification-trigger:hover,
.notification-trigger[aria-expanded='true'] {
  background: var(--wao-bg-hover-2);
  color: var(--wao-primary-text);
}
.notification-trigger i {
  font-size: var(--wao-font-section);
}
.notification-badge {
  position: absolute;
  top: -4px;
  right: -5px;
  min-width: 17px;
  height: 17px;
  padding: 0 4px;
  border: 2px solid var(--wao-bg-card);
  border-radius: var(--wao-radius-pill);
  background: var(--wao-danger);
  color: var(--wao-on-primary);
  font-size: var(--wao-font-caption);
  line-height: 1;
  font-weight: var(--wao-weight-heading);
  display: inline-flex;
  align-items: center;
  justify-content: center;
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
  min-height: 52px;
  padding: 10px var(--wao-space-2);
  display: flex;
  align-items: center;
  gap: 2px;
  border-bottom: 1px solid var(--wao-line);
}
.notification-head > div {
  flex: 1;
  min-width: 0;
}
.notification-head h2 {
  margin: 0;
  font-size: var(--wao-font-section);
  font-weight: var(--wao-weight-heading);
  line-height: var(--wao-line-heading);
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
.spin {
  animation: notification-spin 0.9s linear infinite;
}
@keyframes notification-spin {
  to {
    transform: rotate(360deg);
  }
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
  .head-icon-btn {
    min-height: 44px;
  }
  .head-icon-btn {
    min-width: 44px;
  }
}
</style>
