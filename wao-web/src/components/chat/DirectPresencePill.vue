<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { Participant } from '@/api/conversations'
import type { Activity, MemberPresence } from '@/api/presence'
import type { WeReadPeerReading } from '@/api/weread'
import WaoPopover from '@/components/ui/WaoPopover.vue'
import TypingIndicatorDots from './TypingIndicatorDots.vue'
import { useWallClock } from '@/composables/now'
import { absoluteTime } from '@/utils/time'
import {
  activityShortLabel,
  formatPresenceClock,
  formatPresenceDetailTime,
  formatPresenceHeaderSummary,
  normalizeMemberPresence,
  platformFullLabel,
  platformIcon,
} from '@/utils/presenceClient'

const props = defineProps<{
  roomId: string
  title: string
  presence?: MemberPresence
  activity?: Activity
  peer?: Participant
  peerVersionTooltip?: string
  ownVersion?: { label: string; title: string }
  peerReading?: WeReadPeerReading | null
  typingText?: string
}>()

const emit = defineEmits<{
  'prefill-upgrade': []
}>()

const anchor = ref<HTMLButtonElement>()
const open = ref(false)
const now = ref(new Date())
useWallClock(now)

watch(
  () => props.roomId,
  () => {
    open.value = false
  },
)

const normalizedPresence = computed(() => normalizeMemberPresence(props.presence))

const summary = computed(() => formatPresenceHeaderSummary(normalizedPresence.value, props.activity, now.value))

const isOnline = computed(() => summary.value.status === 'online')
const isOffline = computed(() => summary.value.status === 'offline')
const isTyping = computed(() => Boolean(props.typingText?.trim()))

const activeDevices = computed(() => normalizedPresence.value?.devices ?? [])

const triggerTooltip = computed(() =>
  [summary.value.tooltip, props.peerVersionTooltip, props.ownVersion?.label].filter(Boolean).join(' · '),
)

const triggerAriaLabel = computed(() => {
  if (isTyping.value) {
    return `${props.title} · ${props.typingText}，点击查看在线设备与上下线时间`
  }
  const parts = [props.title, summary.value.primaryText]
  if (summary.value.secondaryText) parts.push(summary.value.secondaryText)
  return `${parts.join(' · ')}，点击查看在线设备与上下线时间`
})

const onlineSinceText = computed(() => formatPresenceDetailTime(normalizedPresence.value?.onlineSince, now.value))
const onlineSinceTitle = computed(() =>
  normalizedPresence.value?.onlineSince ? absoluteTime(normalizedPresence.value.onlineSince) : '',
)

const previousOnlineText = computed(() => formatPresenceDetailTime(normalizedPresence.value?.previousOnlineAt, now.value))
const previousOnlineTitle = computed(() =>
  normalizedPresence.value?.previousOnlineAt ? absoluteTime(normalizedPresence.value.previousOnlineAt) : '',
)

const lastOnlineText = computed(() => {
  if (!normalizedPresence.value?.lastOnlineAt) return '暂无记录'
  return formatPresenceDetailTime(normalizedPresence.value.lastOnlineAt, now.value)
})
const lastOnlineTitle = computed(() =>
  normalizedPresence.value?.lastOnlineAt ? absoluteTime(normalizedPresence.value.lastOnlineAt) : '',
)

const lastPlatformLabel = computed(() =>
  normalizedPresence.value?.lastPlatform ? platformFullLabel(normalizedPresence.value.lastPlatform) : '',
)
const lastPlatformIcon = computed(() => platformIcon(normalizedPresence.value?.lastPlatform))

function deviceSinceText(iso?: string | null): string {
  const clock = formatPresenceClock(iso, now.value)
  return clock ? `${clock} 上线` : ''
}

function deviceSinceTitle(iso?: string | null): string {
  return iso ? absoluteTime(iso) : ''
}

function handleUpgradeClick() {
  open.value = false
  emit('prefill-upgrade')
}
</script>

<template>
  <div class="im-presence-wrap">
    <button
      ref="anchor"
      type="button"
      class="im-presence-pill im-device"
      :class="[
        `is-${summary.status}`,
        { 'is-open': open, 'is-outdated': peer?.clientOutdated, 'is-typing': isTyping },
      ]"
      :title="triggerTooltip"
      :aria-label="triggerAriaLabel"
      aria-haspopup="dialog"
      :aria-expanded="open"
      data-testid="direct-presence-pill"
      @click.stop="open = !open"
    >
      <template v-if="isTyping">
        <TypingIndicatorDots size="sm" />
        <span class="im-presence-pill-main im-presence-typing-text" role="status" aria-live="polite" data-testid="direct-header-typing">{{ typingText }}</span>
      </template>
      <template v-else>
        <span class="im-presence-dot-indicator" :class="`is-${summary.status}`" aria-hidden="true" />
        <span class="im-presence-pill-main">{{ summary.primaryText }}</span>
        <span
          v-if="summary.secondaryText"
          class="im-presence-pill-sub wao-tabular"
          :class="{ 'is-online-sub': isOnline, 'is-offline-sub': isOffline }"
        >
          · {{ summary.secondaryText }}
        </span>
        <i
          v-if="peer?.clientOutdated"
          class="ri-arrow-up-circle-line im-presence-outdated-icon"
          aria-hidden="true"
        />
      </template>
    </button>
    <span
      v-if="peerReading?.visible && peerReading.book"
      class="im-peer-reading-pill"
      :title="`对方最近在读《${peerReading.book.title}》${peerReading.book.author ? ` · ${peerReading.book.author}` : ''}（已读 ${peerReading.book.progress}%）`"
      data-testid="direct-peer-reading-pill"
    >
      <i class="ri-book-open-line" aria-hidden="true" />
      <span class="im-peer-reading-title">最近在读《{{ peerReading.book.title }}》</span>
      <span class="wao-tabular">· {{ peerReading.book.progress }}%</span>
    </span>

    <WaoPopover
      v-if="open && anchor"
      :anchor="anchor"
      align-start
      width="min(316px, calc(100vw - 16px))"
      class="im-presence-popover im-device-details"
      aria-label="在线设备与上下线时间详情"
      @close="open = false"
    >
      <div class="im-presence-pop-head">
        <div class="im-presence-pop-who">
          <strong class="im-clip">{{ title }}</strong>
        </div>
        <span class="im-presence-pop-badge im-presence" :class="`is-${summary.status}`">
          <span class="im-presence-dot-indicator" :class="`is-${summary.status}`" aria-hidden="true" />
          {{ summary.primaryText }}
        </span>
      </div>

      <div v-if="isOnline" class="im-presence-pop-section" data-testid="presence-devices-section">
        <div class="im-presence-pop-label">
          当前在线设备<span v-if="activeDevices.length > 1" class="wao-tabular">（{{ activeDevices.length }} 台）</span>
        </div>
        <div v-if="activeDevices.length" class="im-presence-device-list" role="list">
          <div
            v-for="dev in activeDevices"
            :key="dev.deviceId"
            class="im-presence-device-row"
            role="listitem"
            data-testid="presence-device-row"
          >
            <div class="im-presence-device-main">
              <i :class="platformIcon(dev.platform)" class="im-presence-device-icon" aria-hidden="true" />
              <div class="im-presence-device-meta">
                <span class="im-presence-device-name">{{ dev.label || platformFullLabel(dev.platform) }}</span>
                <span class="im-presence-device-activity">{{ activityShortLabel(dev.activity) }}</span>
              </div>
            </div>
            <span
              v-if="deviceSinceText(dev.onlineSince)"
              class="im-presence-device-time wao-tabular"
              :title="deviceSinceTitle(dev.onlineSince)"
            >
              {{ deviceSinceText(dev.onlineSince) }}
            </span>
          </div>
        </div>
        <div v-else class="im-presence-empty-note">{{ summary.primaryText }}</div>
      </div>

      <div class="im-presence-pop-section im-presence-times" data-testid="presence-times-section">
        <template v-if="isOnline">
          <div class="im-presence-time-row">
            <span class="im-presence-time-label">本次上线时间</span>
            <span class="im-presence-time-value wao-tabular" :title="onlineSinceTitle">{{ onlineSinceText }}</span>
          </div>
          <div class="im-presence-time-row">
            <span class="im-presence-time-label">上一次在线时间</span>
            <span class="im-presence-time-value wao-tabular" :title="previousOnlineTitle">{{ previousOnlineText }}</span>
          </div>
        </template>
        <template v-else-if="isOffline">
          <div class="im-presence-time-row">
            <span class="im-presence-time-label">最后在线时间</span>
            <span class="im-presence-time-value wao-tabular" :title="lastOnlineTitle">{{ lastOnlineText }}</span>
          </div>
          <div v-if="lastPlatformLabel" class="im-presence-time-row">
            <span class="im-presence-time-label">最后在线设备</span>
            <span class="im-presence-time-value im-presence-last-device">
              <i :class="lastPlatformIcon" aria-hidden="true" />
              {{ lastPlatformLabel }}
            </span>
          </div>
        </template>
        <div v-else class="im-presence-empty-note">对方暂未共享在线状态或网络尚未同步</div>
      </div>

      <div v-if="peerReading?.visible && peerReading.book" class="im-presence-pop-section" data-testid="presence-reading-section">
        <div class="im-presence-pop-label">最近在读（公开书目）</div>
        <div class="im-presence-reading-row">
          <i class="ri-book-open-line im-presence-reading-icon" aria-hidden="true" />
          <div class="im-presence-reading-meta">
            <strong class="im-presence-reading-title">《{{ peerReading.book.title }}》</strong>
            <span class="im-presence-reading-sub wao-tabular">
              {{ peerReading.book.author || '微信读书' }} · 已读 {{ peerReading.book.progress }}%
            </span>
          </div>
        </div>
      </div>

      <div v-if="peer?.clientVersion || ownVersion" class="im-presence-pop-foot">
        <div class="im-presence-version-line">
          <span class="im-peer-version" :title="peerVersionTooltip">{{ peer?.clientVersion ? '对方 v' + peer.clientVersion : '对方版本未知' }}</span>
          <span v-if="ownVersion" class="im-own-version" :title="ownVersion.title">{{ ownVersion.label }}</span>
        </div>
        <button
          v-if="peer?.clientOutdated && peer.clientVersion"
          type="button"
          class="im-presence-upgrade-btn im-peer-version-outdated"
          @click="handleUpgradeClick"
        >
          <i class="ri-arrow-up-circle-line" aria-hidden="true" />
          未升级 · 填入升级提醒
        </button>
      </div>
    </WaoPopover>
  </div>
</template>

<style scoped>
.im-presence-wrap {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  max-width: 100%;
  flex: 0 1 auto;
}

.im-peer-reading-pill {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  min-height: 24px;
  max-width: 240px;
  padding: 0 9px;
  border-radius: var(--wao-radius-pill);
  border: 1px solid var(--wao-weread-accent-line);
  background: var(--wao-weread-accent-soft);
  color: var(--wao-weread-accent);
  font-size: var(--wao-font-caption);
  font-weight: 500;
  white-space: nowrap;
  overflow: hidden;
}

.im-peer-reading-title {
  overflow: hidden;
  text-overflow: ellipsis;
}

.im-presence-reading-row {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 8px;
  border-radius: var(--wao-radius-control);
  background: var(--wao-weread-accent-soft);
  border: 1px solid var(--wao-weread-accent-line);
}

.im-presence-reading-icon {
  color: var(--wao-weread-accent);
  font-size: var(--wao-font-body);
  flex-shrink: 0;
}

.im-presence-reading-meta {
  display: grid;
  gap: 1px;
  min-width: 0;
}

.im-presence-reading-title {
  font-size: var(--wao-font-caption);
  color: var(--wao-text);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.im-presence-reading-sub {
  font-size: var(--wao-font-caption);
  color: var(--wao-text-3);
}

.im-presence-wrap > button.im-presence-pill[type='button'] {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  min-height: 26px;
  max-width: 100%;
  min-width: 0;
  padding: 0 9px;
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-pill);
  background: var(--wao-bg-card);
  color: var(--wao-text-2);
  font-family: inherit;
  font-size: var(--wao-font-caption);
  font-weight: 500;
  line-height: 1.3;
  white-space: nowrap;
  cursor: pointer;
  transition:
    background-color 0.16s ease,
    border-color 0.16s ease,
    color 0.16s ease,
    box-shadow 0.16s ease;
}

.im-presence-wrap > button.im-presence-pill[type='button']:hover {
  background: var(--wao-bg-hover);
  border-color: var(--wao-line-strong);
  color: var(--wao-text);
}

.im-presence-wrap > button.im-presence-pill[type='button'].is-offline {
  background: var(--wao-bg-sub);
  color: var(--wao-text-3);
}

.im-presence-wrap > button.im-presence-pill[type='button'].is-typing,
.im-presence-wrap > button.im-presence-pill[type='button'].is-typing:hover {
  background: var(--wao-typing-pill-bg);
  border-color: var(--wao-typing-pill-border);
  color: var(--wao-typing-text);
}

.im-presence-typing-text {
  color: var(--wao-typing-text);
  font-weight: 500;
}

.im-presence-wrap > button.im-presence-pill[type='button'].is-open,
.im-presence-wrap > button.im-presence-pill[type='button'].is-open:hover {
  border-color: var(--wao-primary);
  box-shadow: var(--wao-focus-ring);
}

.im-presence-dot-indicator {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  flex: none;
}

.im-presence-dot-indicator.is-online {
  background: var(--wao-success);
}

.im-presence-dot-indicator.is-offline {
  background: var(--wao-text-weak);
}

.im-presence-dot-indicator.is-unknown {
  background: transparent;
  border: 1.5px solid var(--wao-text-weak);
  box-sizing: border-box;
}

.im-presence-pill-main {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  min-width: 0;
}

.im-presence-pill-sub {
  color: var(--wao-text-3);
  font-weight: 400;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  min-width: 0;
}

.im-presence-outdated-icon {
  color: var(--wao-warning-strong);
  flex: none;
}

/* Popover 内容布局 */
.im-presence-popover {
  padding: var(--wao-space-2);
}

.im-presence-pop-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--wao-space-1);
  margin-bottom: 12px;
}

.im-presence-pop-who {
  min-width: 0;
  font-size: var(--wao-font-body);
  color: var(--wao-text);
}

.im-presence-pop-badge {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  flex: none;
  padding: 2px 8px;
  border-radius: var(--wao-radius-pill);
  font-size: var(--wao-font-caption);
  font-weight: 500;
  border: 1px solid var(--wao-line);
  background: var(--wao-bg-sub);
  color: var(--wao-text-3);
}

.im-presence-pop-badge.is-online {
  background: var(--wao-success-bg);
  border-color: var(--wao-success-line);
  color: var(--wao-success-strong);
}

.im-presence-pop-section {
  display: grid;
  gap: 6px;
}

.im-presence-pop-section + .im-presence-pop-section {
  margin-top: 12px;
  padding-top: 12px;
  border-top: 1px solid var(--wao-divider);
}

.im-presence-pop-label {
  font-size: var(--wao-font-caption);
  font-weight: 600;
  color: var(--wao-text-3);
}

.im-presence-device-list {
  display: grid;
  gap: 6px;
}

.im-presence-device-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--wao-space-1);
  padding: 7px 10px;
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-sub);
}

.im-presence-device-main {
  display: flex;
  align-items: center;
  gap: var(--wao-space-1);
  min-width: 0;
}

.im-presence-device-icon {
  color: var(--wao-primary-text);
  font-size: var(--wao-font-body);
  flex: none;
}

.im-presence-device-meta {
  display: flex;
  flex-direction: column;
  min-width: 0;
  line-height: 1.35;
}

.im-presence-device-name {
  font-size: var(--wao-font-help);
  font-weight: 500;
  color: var(--wao-text);
}

.im-presence-device-activity {
  font-size: var(--wao-font-caption);
  color: var(--wao-text-3);
}

.im-presence-device-time {
  flex: none;
  font-size: var(--wao-font-caption);
  color: var(--wao-text-3);
  white-space: nowrap;
}

.im-presence-time-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  font-size: var(--wao-font-help);
  line-height: 1.5;
}

.im-presence-time-label {
  color: var(--wao-text-3);
  flex: none;
}

.im-presence-time-value {
  color: var(--wao-text);
  font-weight: 500;
  text-align: end;
}

.im-presence-last-device {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.im-presence-empty-note {
  font-size: var(--wao-font-caption);
  color: var(--wao-text-3);
}

.im-presence-pop-foot {
  margin-top: 12px;
  padding-top: 10px;
  border-top: 1px solid var(--wao-divider);
  display: grid;
  gap: 8px;
}

.im-presence-version-line {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--wao-space-1);
  font-size: var(--wao-font-caption);
  color: var(--wao-text-3);
}

.im-presence-upgrade-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  padding: 6px 10px;
  border: 0;
  border-radius: var(--wao-radius-control);
  background: var(--wao-primary-soft);
  color: var(--wao-primary-text);
  font-family: inherit;
  font-size: var(--wao-font-caption);
  font-weight: 500;
  cursor: pointer;
}

.im-presence-upgrade-btn:hover {
  background: var(--wao-primary-soft-2);
}

/* 响应式收敛：与 DirectRhythmBar 共享 water-heading 容器断点 */
@container water-heading (max-width: 740px) {
  .im-presence-pill-sub.is-online-sub {
    display: none;
  }
}

@container water-heading (max-width: 519px) {
  .im-presence-wrap > button.im-presence-pill[type='button'] {
    min-height: 20px;
    padding: 0;
    border: 0;
    border-radius: var(--wao-radius-control);
    background: transparent;
    color: var(--wao-text-3);
    gap: 5px;
  }

  .im-presence-wrap > button.im-presence-pill[type='button']:hover {
    background: transparent;
    color: var(--wao-text-2);
  }

  .im-presence-pill-sub.is-online-sub {
    display: none;
  }
}

@container water-heading (max-width: 360px) {
  .im-presence-pill-sub {
    display: none;
  }
}

@media (prefers-reduced-motion: reduce) {
  .im-presence-wrap > button.im-presence-pill[type='button'] {
    transition: none;
  }
}
</style>
