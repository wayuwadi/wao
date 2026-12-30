<script setup lang="ts">
import { avatarMonogram } from '@/utils/avatarMonogram'
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type { NotificationCenterSnapshot, NotificationEvent } from '@/api/notificationCenter'
import {
  NOTIFICATION_EVENT_META,
  formatNotificationFullTime,
  formatNotificationRelativeTime,
} from '@/composables/useNotificationCenter'

const props = withDefaults(
  defineProps<{
    snapshot: NotificationCenterSnapshot | null
    loading: boolean
    refreshing: boolean
    markingRead: boolean
    loadError: string
    readError: string
    unreadCount: number
    unreadLabel: string
    hasUnread: boolean
    isEventUnread: (event: NotificationEvent) => boolean
    chatUnreadCount?: number
    initialViewMode?: 'events' | 'usage'
    showAiStats?: boolean
    showRequestMonitoring?: boolean
    showMemberUsage?: boolean
  }>(),
  {
    chatUnreadCount: 0,
    initialViewMode: 'events',
    showAiStats: true,
    showRequestMonitoring: true,
    showMemberUsage: true,
  },
)

const emit = defineEmits<{
  'mark-all-read': []
  'open-event': [event: NotificationEvent]
  'open-chat': []
  navigate: [path: string]
  retry: []
  refresh: []
}>()

export type NotificationSourceFilter = 'all' | 'chat' | 'todo' | 'orca' | 'study'

const SOURCE_FILTER_OPTIONS: Array<{ id: NotificationSourceFilter; label: string }> = [
  { id: 'all', label: '全部来源' },
  { id: 'chat', label: '聊天' },
  { id: 'todo', label: '待办' },
  { id: 'orca', label: 'Orca' },
  { id: 'study', label: '书房与知识' },
]

function classifyNotificationSource(event: NotificationEvent): Exclude<NotificationSourceFilter, 'all'> | 'other' {
  const path = (event.targetPath || '').toLowerCase()
  const text = `${event.id} ${event.title} ${event.detail}`.toLowerCase()
  if (
    event.type === 'AI_RUN'
    || /orca|分身|bot|ai\s*运行/.test(text)
    || path.startsWith('/dashboard')
    || path.startsWith('/request-monitoring')
  ) {
    return 'orca'
  }
  if (path.startsWith('/communication') || /聊天|会话|消息|分支/.test(text)) {
    return 'chat'
  }
  if (
    event.type === 'TASK_CREATED'
    || event.type === 'TASK_COMPLETED'
    || path.startsWith('/todo')
    || path.startsWith('/projects')
    || path.includes('?task=')
    || event.id.includes('comment:')
    || event.id.startsWith('task-')
  ) {
    return 'todo'
  }
  if (
    path.startsWith('/reading')
    || path.startsWith('/weread')
    || path.startsWith('/knowledge')
    || path.startsWith('/notes')
    || path.startsWith('/docs')
    || /书房|微信读书|划线|知识库|文档|小记/.test(text)
  ) {
    return 'study'
  }
  return 'other'
}

const filter = ref<'all' | 'unread'>('all')
const sourceFilter = ref<NotificationSourceFilter>('all')
const viewMode = ref<'events' | 'usage'>(props.initialViewMode)
const scrollEl = ref<HTMLElement | null>(null)
const canScrollDown = ref(false)
let scrollResizeObserver: ResizeObserver | null = null
let scrollMutationObserver: MutationObserver | null = null

function updateScrollFade() {
  const el = scrollEl.value
  if (!el) {
    canScrollDown.value = false
    return
  }
  canScrollDown.value = el.scrollTop + el.clientHeight < el.scrollHeight - 2
}

function bindScrollObservers(el: HTMLElement | null) {
  scrollResizeObserver?.disconnect()
  scrollResizeObserver = null
  scrollMutationObserver?.disconnect()
  scrollMutationObserver = null
  if (!el) {
    canScrollDown.value = false
    return
  }
  if (typeof ResizeObserver !== 'undefined') {
    scrollResizeObserver = new ResizeObserver(updateScrollFade)
    scrollResizeObserver.observe(el)
    for (const child of Array.from(el.children)) {
      scrollResizeObserver.observe(child)
    }
  }
  if (typeof MutationObserver !== 'undefined') {
    scrollMutationObserver = new MutationObserver(() => {
      void nextTick(updateScrollFade)
    })
    scrollMutationObserver.observe(el, { childList: true, subtree: true, attributes: true })
  }
  void nextTick(updateScrollFade)
}

watch(scrollEl, (el) => bindScrollObservers(el), { flush: 'post' })

watch(
  () => props.initialViewMode,
  (mode) => {
    viewMode.value = mode
  },
)

const showOrcaPriority = computed(
  () => sourceFilter.value === 'all' || sourceFilter.value === 'orca',
)

const showChatUnreadStrip = computed(
  () =>
    Boolean(props.chatUnreadCount && props.chatUnreadCount > 0)
    && (sourceFilter.value === 'all' || sourceFilter.value === 'chat'),
)

const visibleEvents = computed(() => {
  const events = props.snapshot?.events ?? []
  return events.filter((event) => {
    if (filter.value === 'unread' && !props.isEventUnread(event)) return false
    if (sourceFilter.value !== 'all' && classifyNotificationSource(event) !== sourceFilter.value) {
      return false
    }
    return true
  })
})

watch(
  [visibleEvents, viewMode, filter, sourceFilter, () => props.chatUnreadCount, () => props.snapshot?.loginUsage.length],
  () => {
    void nextTick(updateScrollFade)
  },
  { flush: 'post' },
)

onMounted(() => {
  bindScrollObservers(scrollEl.value)
})

onBeforeUnmount(() => {
  scrollResizeObserver?.disconnect()
  scrollResizeObserver = null
  scrollMutationObserver?.disconnect()
  scrollMutationObserver = null
})

const hasFooterLinks = computed(
  () => props.showAiStats || props.showRequestMonitoring || props.showMemberUsage,
)

function eventSummary(event: NotificationEvent): string {
  return event.actorName ? `${event.actorName} · ${event.detail}` : event.detail
}

function eventTooltip(event: NotificationEvent): string {
  const meta = NOTIFICATION_EVENT_META[event.type]
  return `${meta.label} · ${event.title} · ${eventSummary(event)}`
}

function toggleUsageView() {
  viewMode.value = viewMode.value === 'usage' ? 'events' : 'usage'
}

function setViewMode(mode: 'events' | 'usage') {
  viewMode.value = mode
}

defineExpose({
  viewMode,
  sourceFilter,
  setViewMode,
  toggleUsageView,
})
</script>

<template>
  <div class="notification-feed">
    <div v-if="viewMode === 'events'" class="feed-scroll-wrap">
      <div ref="scrollEl" class="feed-scroll" @scroll.passive="updateScrollFade">
        <div
          v-if="showOrcaPriority"
          class="orca-priority-slot"
          :class="{ 'is-focused': sourceFilter === 'orca' }"
          data-testid="orca-priority-slot"
        >
          <slot name="priority" />
        </div>

      <div class="feed-section">
        <button
          v-if="showChatUnreadStrip"
          type="button"
          class="chat-unread-strip"
          data-testid="chat-unread-strip"
          @click="emit('open-chat')"
        >
          <span class="chat-strip-icon" aria-hidden="true"><i class="ri-chat-3-line"></i></span>
          <span class="chat-strip-title">未读会话消息</span>
          <span class="chat-strip-count">{{ (chatUnreadCount ?? 0) > 99 ? '99+' : chatUnreadCount }} 条未读</span>
          <i class="ri-arrow-right-s-line chat-strip-arrow" aria-hidden="true"></i>
        </button>

        <div class="feed-toolbar">
          <div class="filter-group" role="group" aria-label="通知筛选">
            <button
              type="button"
              class="filter-pill"
              :class="{ active: filter === 'all' }"
              :aria-pressed="filter === 'all'"
              @click="filter = 'all'"
            >
              全部
            </button>
            <button
              type="button"
              class="filter-pill"
              :class="{ active: filter === 'unread' }"
              :aria-pressed="filter === 'unread'"
              @click="filter = 'unread'"
            >
              <span>未读</span>
              <span v-if="unreadCount > 0" class="filter-count">{{ unreadLabel }}</span>
            </button>
          </div>
          <button
            type="button"
            class="mark-all-btn"
            :disabled="!hasUnread || markingRead"
            @click="emit('mark-all-read')"
          >
            <i class="ri-check-double-line" aria-hidden="true"></i>
            <span>{{ markingRead ? '处理中…' : '全部已读' }}</span>
          </button>
        </div>

        <div class="source-filter-bar" role="group" aria-label="按来源筛选通知" data-testid="notification-source-filters">
          <button
            v-for="opt in SOURCE_FILTER_OPTIONS"
            :key="opt.id"
            type="button"
            class="source-pill"
            :class="{ active: sourceFilter === opt.id }"
            :aria-pressed="sourceFilter === opt.id"
            :data-testid="`source-filter-${opt.id}`"
            @click="sourceFilter = opt.id"
          >
            {{ opt.label }}
          </button>
        </div>

        <div v-if="loading && !snapshot" class="wao-read-placeholder feed-placeholder" aria-busy="true"></div>
        <div v-else-if="loadError && !snapshot" class="feed-state error" role="alert">
          <i class="ri-wifi-off-line" aria-hidden="true"></i>
          <b>通知暂时不可用</b>
          <span>{{ loadError }}</span>
          <button type="button" class="state-action" @click="emit('retry')">重新加载</button>
        </div>

        <template v-else-if="snapshot">
          <div v-if="loadError || readError" class="inline-error" role="alert">
            <span>{{ loadError || readError }}</span>
            <button v-if="loadError" type="button" @click="emit('refresh')">重试</button>
          </div>

          <div v-if="visibleEvents.length" class="event-list">
            <button
              v-for="event in visibleEvents"
              :key="event.id"
              type="button"
              class="event-row"
              :class="[
                `severity-${event.severity.toLowerCase()}`,
                { unread: isEventUnread(event), clickable: Boolean(event.targetPath) },
              ]"
              :disabled="!event.targetPath && !isEventUnread(event)"
              @click="emit('open-event', event)"
            >
              <span
                class="unread-dot"
                :class="{ active: isEventUnread(event) }"
                :aria-label="isEventUnread(event) ? '未读' : undefined"
                :aria-hidden="!isEventUnread(event)"
              ></span>
              <span class="event-icon" aria-hidden="true">
                <i :class="NOTIFICATION_EVENT_META[event.type].icon"></i>
              </span>
              <span class="event-main" :title="eventTooltip(event)">
                <span class="event-top">
                  <b class="event-title">{{ event.title }}</b>
                  <time
                    class="event-time"
                    :datetime="event.occurredAt"
                    :title="formatNotificationFullTime(event.occurredAt)"
                  >
                    {{ formatNotificationRelativeTime(event.occurredAt) }}
                  </time>
                </span>
                <span class="event-bottom">
                  <span class="event-type-tag">{{ NOTIFICATION_EVENT_META[event.type].label }}</span>
                  <span class="event-detail">{{ eventSummary(event) }}</span>
                </span>
              </span>
              <i v-if="event.targetPath" class="ri-arrow-right-s-line event-arrow" aria-hidden="true"></i>
            </button>
          </div>

          <div v-else-if="sourceFilter !== 'all' && snapshot.events.length" class="feed-state empty">
            <i class="ri-filter-off-line" aria-hidden="true"></i>
            <b>该来源暂无通知</b>
            <span>切换为「全部来源」可查看其他模块动态。</span>
            <button type="button" class="state-link" @click="sourceFilter = 'all'">查看全部来源</button>
          </div>

          <div v-else-if="filter === 'unread' && snapshot.events.length" class="feed-state empty">
            <i class="ri-checkbox-circle-line" aria-hidden="true"></i>
            <b>已全部读完</b>
            <span>当前没有未读通知。</span>
            <button type="button" class="state-link" @click="filter = 'all'">查看全部通知</button>
          </div>

          <div v-else class="feed-state empty">
            <i class="ri-notification-off-line" aria-hidden="true"></i>
            <b>暂无通知</b>
            <span>任务变更、AI 运行与成员登录提醒会显示在这里。</span>
          </div>
        </template>
      </div>
      </div>
      <div
        v-if="canScrollDown"
        class="scroll-bottom-fade"
        data-testid="feed-scroll-fade"
        aria-hidden="true"
      ></div>
    </div>

    <template v-else>
      <div class="feed-toolbar usage-toolbar">
        <button type="button" class="back-btn" @click="viewMode = 'events'">
          <i class="ri-arrow-left-s-line" aria-hidden="true"></i>
          <span>返回通知</span>
        </button>
        <span class="usage-heading">成员登录活跃</span>
      </div>

      <div v-if="loading && !snapshot" class="wao-read-placeholder feed-placeholder" aria-busy="true"></div>
      <div v-else-if="loadError && !snapshot" class="feed-state error" role="alert">
        <i class="ri-wifi-off-line" aria-hidden="true"></i>
        <b>通知暂时不可用</b>
        <span>{{ loadError }}</span>
        <button type="button" class="state-action" @click="emit('retry')">重新加载</button>
      </div>

      <div v-else-if="snapshot" class="feed-scroll-wrap">
        <div ref="scrollEl" class="feed-scroll usage-list" @scroll.passive="updateScrollFade">
          <article v-for="member in snapshot.loginUsage" :key="member.memberId" class="usage-row">
            <span class="member-avatar" :style="{ background: member.color }">
              {{ avatarMonogram(member.memberName) }}
            </span>
            <span class="member-copy">
              <b>{{ member.memberName }}</b>
              <small>最近登录：{{ formatNotificationRelativeTime(member.lastLoginAt) }}</small>
            </span>
            <span class="usage-count">
              <b>{{ member.count7Days }}</b>
              <small>近 7 天</small>
            </span>
            <span class="usage-count">
              <b>{{ member.count30Days }}</b>
              <small>近 30 天</small>
            </span>
          </article>
          <div v-if="!snapshot.loginUsage.length" class="feed-state empty">
            <i class="ri-team-line" aria-hidden="true"></i>
            <b>还没有成员资料</b>
            <span>成员目录出现真实账号后再统计。</span>
          </div>
          <p class="usage-note">
            <i class="ri-information-line" aria-hidden="true"></i>
            <span>登录次数从通知中心发布后开始累计，历史次数不会推测补齐。</span>
          </p>
        </div>
        <div
          v-if="canScrollDown"
          class="scroll-bottom-fade"
          data-testid="feed-scroll-fade"
          aria-hidden="true"
        ></div>
      </div>
    </template>

    <footer v-if="hasFooterLinks" class="feed-footer" aria-label="统计与记录入口">
      <button v-if="showAiStats" type="button" class="footer-link" @click="emit('navigate', '/dashboard')">
        <i class="ri-bar-chart-box-line" aria-hidden="true"></i>
        <span>AI 统计</span>
      </button>
      <button
        v-if="showRequestMonitoring"
        type="button"
        class="footer-link"
        @click="emit('navigate', '/request-monitoring')"
      >
        <i class="ri-pulse-line" aria-hidden="true"></i>
        <span>请求监控</span>
      </button>
      <button
        v-if="showMemberUsage"
        type="button"
        class="footer-link"
        :class="{ active: viewMode === 'usage' }"
        :aria-pressed="viewMode === 'usage'"
        @click="toggleUsageView"
      >
        <i class="ri-team-line" aria-hidden="true"></i>
        <span>成员使用</span>
      </button>
    </footer>
  </div>
</template>

<style scoped>
.notification-feed {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
  min-width: 0;
  overflow: hidden;
}
.feed-section {
  display: flex;
  flex-direction: column;
  min-width: 0;
}
.chat-unread-strip {
  display: flex;
  align-items: center;
  gap: var(--wao-space-1);
  margin: 10px var(--wao-space-2) 2px;
  padding: 7px 10px;
  border: 1px solid var(--wao-primary-line);
  border-radius: var(--wao-radius-control);
  background: var(--wao-primary-tint);
  color: var(--wao-text);
  font-size: var(--wao-font-help);
  text-align: left;
  cursor: pointer;
  transition: background-color 0.15s ease, border-color 0.15s ease;
}
.chat-unread-strip:hover {
  background: var(--wao-primary-soft);
}
.chat-strip-icon {
  display: inline-grid;
  place-items: center;
  color: var(--wao-primary-text);
  font-size: var(--wao-font-body);
}
.chat-strip-title {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-weight: var(--wao-weight-heading);
}
.chat-strip-count {
  flex: none;
  color: var(--wao-primary-text);
  font-size: var(--wao-font-caption);
  font-weight: var(--wao-weight-heading);
  font-variant-numeric: tabular-nums;
}
.chat-strip-arrow {
  flex: none;
  color: var(--wao-text-3);
}
.feed-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--wao-space-1);
  padding: var(--wao-space-1) var(--wao-space-2);
  border-bottom: 1px solid var(--wao-divider);
  flex: none;
}
.filter-group {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}
.filter-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  min-height: 28px;
  padding: 0 10px;
  border: 0;
  border-radius: var(--wao-radius-pill);
  background: transparent;
  color: var(--wao-text-3);
  font-size: var(--wao-font-help);
  cursor: pointer;
  transition: background-color 0.15s ease, color 0.15s ease;
}
.filter-pill:hover {
  background: var(--wao-bg-hover);
  color: var(--wao-text);
}
.filter-pill.active {
  background: var(--wao-primary-soft);
  color: var(--wao-primary-text);
  font-weight: var(--wao-weight-heading);
}
.filter-count {
  font-size: var(--wao-font-caption);
  font-variant-numeric: tabular-nums;
}
.source-filter-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px;
  padding: 6px var(--wao-space-2);
  border-bottom: 1px solid var(--wao-divider);
  background: var(--wao-bg-sub);
  flex: none;
}
.source-pill {
  display: inline-flex;
  align-items: center;
  min-height: 24px;
  padding: 0 9px;
  border: 1px solid transparent;
  border-radius: var(--wao-radius-pill);
  background: transparent;
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
  white-space: nowrap;
  cursor: pointer;
  transition: background-color 0.14s ease, border-color 0.14s ease, color 0.14s ease;
}
.source-pill:hover {
  background: var(--wao-bg-hover);
  color: var(--wao-text);
}
.source-pill.active {
  border-color: var(--wao-primary-line);
  background: var(--wao-primary-soft);
  color: var(--wao-primary-text);
  font-weight: var(--wao-weight-heading);
}
.orca-priority-slot.is-focused {
  border-bottom: 1px solid var(--wao-divider);
}
.mark-all-btn,
.back-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  min-height: 28px;
  padding: 0 8px;
  border: 0;
  border-radius: var(--wao-radius-control);
  background: transparent;
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
  cursor: pointer;
  transition: background-color 0.15s ease, color 0.15s ease;
}
.mark-all-btn:hover:not(:disabled),
.back-btn:hover {
  background: var(--wao-bg-hover);
  color: var(--wao-primary-text);
}
.mark-all-btn:disabled {
  color: var(--wao-text-faint);
  cursor: default;
}
.usage-heading {
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
}
.feed-placeholder {
  margin: var(--wao-space-2);
  min-height: 160px;
}
.feed-scroll-wrap {
  position: relative;
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
  min-width: 0;
  overflow: hidden;
}
.feed-scroll {
  flex: 1;
  min-height: 0;
  min-width: 0;
  overflow-y: auto;
  overflow-x: hidden;
  overscroll-behavior: contain;
  scrollbar-width: thin;
  scrollbar-color: var(--wao-hub-scroll-thumb) transparent;
}
.scroll-bottom-fade {
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  height: 28px;
  pointer-events: none;
  background: var(--wao-hub-scroll-fade);
}
.feed-scroll::-webkit-scrollbar {
  width: 6px;
}
.feed-scroll::-webkit-scrollbar-track {
  background: transparent;
}
.feed-scroll::-webkit-scrollbar-thumb {
  border-radius: var(--wao-radius-pill);
  background: var(--wao-hub-scroll-thumb);
}
.feed-scroll::-webkit-scrollbar-thumb:hover {
  background: var(--wao-hub-scroll-thumb-hover);
}
.event-list {
  padding: 4px 0 var(--wao-space-2);
}
.event-row {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  width: 100%;
  padding: 10px var(--wao-space-2);
  border: 0;
  border-bottom: 1px solid var(--wao-divider-2);
  background: transparent;
  color: inherit;
  text-align: left;
  cursor: default;
  transition: background-color 0.15s ease;
}
.event-row.unread {
  background: var(--wao-primary-tint);
}
.event-row.clickable,
.event-row.unread {
  cursor: pointer;
}
.event-row.clickable:hover,
.event-row.unread:hover {
  background: var(--wao-bg-hover);
}
.event-row:disabled {
  opacity: 1;
}
.unread-dot {
  flex: none;
  width: 6px;
  height: 6px;
  margin-top: 11px;
  border-radius: 50%;
  background: transparent;
}
.unread-dot.active {
  background: var(--wao-primary);
}
.event-icon {
  flex: none;
  width: 28px;
  height: 28px;
  border-radius: var(--wao-radius-control);
  background: var(--wao-primary-soft);
  color: var(--wao-primary-text);
  font-size: var(--wao-font-body);
  display: inline-grid;
  place-items: center;
}
.severity-success .event-icon {
  background: var(--wao-success-bg);
  color: var(--wao-success);
}
.severity-warning .event-icon {
  background: var(--wao-warning-bg);
  color: var(--wao-warning-strong);
}
.event-main {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.event-top {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: var(--wao-space-1);
}
.event-title {
  min-width: 0;
  flex: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: var(--wao-font-body);
  font-weight: 500;
  line-height: var(--wao-line-heading);
  color: var(--wao-text);
}
.event-row.unread .event-title {
  font-weight: var(--wao-weight-heading);
}
.event-time {
  flex: none;
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.event-bottom {
  display: flex;
  align-items: baseline;
  gap: 6px;
  min-width: 0;
}
.event-type-tag {
  flex: none;
  padding: 0 5px;
  border-radius: var(--wao-radius-checkbox);
  background: var(--wao-bg-sub-2);
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
  line-height: 1.5;
}
.event-detail {
  min-width: 0;
  flex: 1;
  color: var(--wao-text-3);
  font-size: var(--wao-font-help);
  line-height: 1.5;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.event-arrow {
  flex: none;
  align-self: center;
  color: var(--wao-text-faint);
  font-size: var(--wao-font-body);
}
.feed-state {
  flex: 1;
  min-height: 160px;
  padding: var(--wao-space-3) var(--wao-space-2);
  color: var(--wao-text-3);
  font-size: var(--wao-font-help);
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 6px;
  text-align: center;
}
.feed-state > i {
  font-size: var(--wao-font-title);
  color: var(--wao-text-weak);
}
.feed-state b {
  font-size: var(--wao-font-body);
  color: var(--wao-text-2);
  font-weight: var(--wao-weight-heading);
}
.feed-state.error {
  color: var(--wao-danger-strong);
}
.feed-state.error > i,
.feed-state.error b {
  color: var(--wao-danger-strong);
}
.state-action,
.inline-error button {
  margin-top: 4px;
  padding: 5px 12px;
  border: 1px solid currentColor;
  border-radius: var(--wao-radius-control);
  background: transparent;
  color: inherit;
  font-size: var(--wao-font-caption);
  cursor: pointer;
}
.state-link {
  margin-top: 4px;
  padding: 4px 10px;
  border: 0;
  border-radius: var(--wao-radius-control);
  background: var(--wao-primary-soft);
  color: var(--wao-primary-text);
  font-size: var(--wao-font-caption);
  cursor: pointer;
}
.inline-error {
  margin: var(--wao-space-1) var(--wao-space-2) 0;
  padding: 7px 10px;
  border: 1px solid var(--wao-danger-line);
  border-radius: var(--wao-radius-control);
  background: var(--wao-danger-bg);
  color: var(--wao-danger-strong);
  font-size: var(--wao-font-caption);
  display: flex;
  align-items: center;
  gap: var(--wao-space-1);
}
.inline-error > span {
  flex: 1;
}
.inline-error button {
  margin-top: 0;
  padding: 3px 8px;
}
.usage-list {
  padding: 4px var(--wao-space-2) var(--wao-space-2);
}
.usage-row {
  min-height: 56px;
  padding: 8px 0;
  border-bottom: 1px solid var(--wao-divider);
  display: flex;
  align-items: center;
  gap: 10px;
}
.member-avatar {
  flex: none;
  width: 30px;
  height: 30px;
  border-radius: 50%;
  color: var(--wao-on-primary);
  font-size: var(--wao-font-caption);
  font-weight: var(--wao-weight-heading);
  display: inline-grid;
  place-items: center;
}
.member-copy {
  min-width: 0;
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.member-copy b {
  overflow: hidden;
  font-size: var(--wao-font-body);
  text-overflow: ellipsis;
  white-space: nowrap;
}
.member-copy small {
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
}
.usage-count {
  flex: 0 0 48px;
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 2px;
  font-variant-numeric: tabular-nums;
}
.usage-count b {
  font-size: var(--wao-font-body);
}
.usage-count small {
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
}
.usage-note {
  margin: 12px 0 0;
  padding: 8px 10px;
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-sub);
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
  line-height: 1.5;
  display: flex;
  align-items: flex-start;
  gap: 6px;
}
.feed-footer {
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
.footer-link.active {
  background: var(--wao-primary-soft);
  color: var(--wao-primary-text);
  font-weight: var(--wao-weight-heading);
}
button:focus-visible {
  outline: 2px solid var(--wao-primary);
  outline-offset: -2px;
}
@media (prefers-reduced-motion: reduce) {
  .chat-unread-strip,
  .filter-pill,
  .mark-all-btn,
  .back-btn,
  .event-row,
  .footer-link {
    transition: none;
  }
}
@media (pointer: coarse) {
  .filter-pill,
  .mark-all-btn,
  .back-btn,
  .footer-link,
  .chat-unread-strip {
    min-height: 44px;
  }
}
</style>
