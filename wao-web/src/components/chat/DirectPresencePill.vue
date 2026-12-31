<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { Participant } from '@/api/conversations'
import type { Activity, MemberPresence } from '@/api/presence'
import {
  formatWeReadRelativeUpdatedAt,
  normalizeWeReadCoverUrl,
  openWeReadBook,
  type WeReadPeerReading,
  type WeReadPeerReadingBook,
} from '@/api/weread'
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
  'open-study': []
  'prefill-reading-chat': [book: WeReadPeerReadingBook]
}>()

const anchor = ref<HTMLButtonElement>()
const open = ref(false)
const readingAnchor = ref<HTMLButtonElement>()
const readingOpen = ref(false)
const coverLoaded = ref(false)
const coverFailed = ref(false)
const now = ref(new Date())
useWallClock(now)

watch(
  () => props.roomId,
  () => {
    open.value = false
    readingOpen.value = false
  },
)

const peerReadingBook = computed<WeReadPeerReadingBook | null>(() =>
  props.peerReading?.visible && props.peerReading.book ? props.peerReading.book : null,
)

const peerReadingCoverUrl = computed(() => normalizeWeReadCoverUrl(peerReadingBook.value?.cover))

watch(peerReadingCoverUrl, () => {
  coverLoaded.value = false
  coverFailed.value = false
})

watch(peerReadingBook, (book) => {
  if (!book) readingOpen.value = false
})

const peerReadingProgress = computed(() => {
  const raw = Number(peerReadingBook.value?.progress ?? 0)
  if (!Number.isFinite(raw)) return 0
  return Math.max(0, Math.min(100, Math.round(raw)))
})

const peerReadingUpdatedText = computed(() =>
  formatWeReadRelativeUpdatedAt(peerReadingBook.value?.updatedAt, now.value),
)

const peerReadingAriaLabel = computed(() => {
  const book = peerReadingBook.value
  if (!book) return ''
  return `对方最近在读《${book.title}》，已读 ${peerReadingProgress.value}%，点击查看详情与去读书`
})

function togglePresencePopover() {
  const next = !open.value
  if (next) readingOpen.value = false
  open.value = next
}

function toggleReadingPopover() {
  const next = !readingOpen.value
  if (next) open.value = false
  readingOpen.value = next
}

function handleOpenBook() {
  const book = peerReadingBook.value
  readingOpen.value = false
  if (!book) return
  void openWeReadBook(book)
}

function handleOpenStudy() {
  readingOpen.value = false
  emit('open-study')
}

function handlePrefillReadingChat() {
  const book = peerReadingBook.value
  readingOpen.value = false
  if (!book) return
  emit('prefill-reading-chat', book)
}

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
      @click.stop="togglePresencePopover"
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
    <button
      v-if="peerReadingBook"
      ref="readingAnchor"
      type="button"
      class="im-peer-reading-pill"
      :class="{ 'is-open': readingOpen }"
      :aria-label="peerReadingAriaLabel"
      aria-haspopup="dialog"
      :aria-expanded="readingOpen"
      data-testid="direct-peer-reading-pill"
      @click.stop="toggleReadingPopover"
    >
      <i class="ri-book-open-line im-peer-reading-icon" aria-hidden="true" />
      <span class="im-peer-reading-title">最近在读《{{ peerReadingBook.title }}》</span>
      <span class="im-peer-reading-pct wao-tabular">· {{ peerReadingProgress }}%</span>
      <i class="ri-arrow-down-s-line im-peer-reading-chevron" aria-hidden="true" />
    </button>

    <WaoPopover
      v-if="readingOpen && readingAnchor && peerReadingBook"
      :anchor="readingAnchor"
      align-start
      width="min(296px, calc(100vw - 16px))"
      class="im-reading-popover"
      aria-label="对方最近在读详情"
      data-testid="peer-reading-popover"
      @close="readingOpen = false"
    >
      <div class="im-reading-book-card">
        <div class="im-reading-cover" aria-hidden="true">
          <img
            v-if="peerReadingCoverUrl && !coverFailed"
            :src="peerReadingCoverUrl"
            :alt="peerReadingBook.title"
            class="im-reading-cover-img"
            :class="{ 'is-loaded': coverLoaded }"
            referrerpolicy="no-referrer"
            loading="lazy"
            decoding="async"
            @load="coverLoaded = true"
            @error="coverFailed = true"
          />
          <div v-else class="im-reading-cover-fallback" data-testid="peer-reading-cover-fallback">
            <i class="ri-book-open-line" aria-hidden="true" />
          </div>
        </div>
        <div class="im-reading-book-meta">
          <div class="im-reading-book-title" data-testid="peer-reading-book-title">《{{ peerReadingBook.title }}》</div>
          <div class="im-reading-book-author">{{ peerReadingBook.author || '微信读书' }}</div>
          <div class="im-reading-prog-track" aria-hidden="true">
            <div class="im-reading-prog-fill" :style="{ width: `${peerReadingProgress}%` }" />
          </div>
          <div class="im-reading-prog-text wao-tabular">
            已读 {{ peerReadingProgress }}%<template v-if="peerReadingUpdatedText"> · {{ peerReadingUpdatedText }}</template>
          </div>
        </div>
      </div>

      <button
        type="button"
        class="im-reading-cta-main"
        data-testid="peer-reading-open-btn"
        @click="handleOpenBook"
      >
        <i class="ri-book-open-line" aria-hidden="true" />
        <span>去读这本书</span>
      </button>

      <div class="im-reading-cta-row">
        <button
          type="button"
          class="im-reading-cta-sub"
          data-testid="peer-reading-study-btn"
          @click="handleOpenStudy"
        >
          <i class="ri-book-shelf-line" aria-hidden="true" />
          <span>进我的书房</span>
        </button>
        <button
          type="button"
          class="im-reading-cta-sub"
          data-testid="peer-reading-chat-btn"
          @click="handlePrefillReadingChat"
        >
          <i class="ri-chat-3-line" aria-hidden="true" />
          <span>顺手聊聊</span>
        </button>
      </div>
    </WaoPopover>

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

.im-presence-wrap > button.im-peer-reading-pill[type='button'] {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  min-height: 24px;
  max-width: 240px;
  min-width: 0;
  padding: 0 9px;
  border-radius: var(--wao-radius-pill);
  border: 1px solid var(--wao-weread-accent-line);
  background: var(--wao-weread-accent-soft);
  color: var(--wao-weread-accent);
  font-family: inherit;
  font-size: var(--wao-font-caption);
  font-weight: 500;
  line-height: 1.3;
  white-space: nowrap;
  overflow: hidden;
  cursor: pointer;
  transition:
    background-color 0.16s ease,
    border-color 0.16s ease,
    box-shadow 0.16s ease;
}

.im-presence-wrap > button.im-peer-reading-pill[type='button']:hover,
.im-presence-wrap > button.im-peer-reading-pill[type='button'].is-open {
  border-color: var(--wao-weread-accent);
  box-shadow: var(--wao-weread-accent-ring);
}

.im-peer-reading-icon {
  flex: none;
}

.im-peer-reading-title {
  overflow: hidden;
  text-overflow: ellipsis;
  min-width: 0;
}

.im-peer-reading-pct {
  flex: none;
}

.im-peer-reading-chevron {
  flex: none;
  font-size: var(--wao-font-help);
  opacity: 0.78;
  transition: transform 0.16s ease;
}

.im-presence-wrap > button.im-peer-reading-pill[type='button'].is-open .im-peer-reading-chevron {
  transform: rotate(180deg);
}

/* 共读轻浮层：1 层柔和浅青书卡（0 嵌套边框）+ 唯一品牌蓝主键 + 2 枚轻次键 */
.im-reading-popover {
  padding: 12px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.im-reading-book-card {
  display: flex;
  align-items: center;
  gap: 11px;
  padding: 10px;
  border-radius: var(--wao-radius-control);
  background: var(--wao-weread-accent-soft);
}

.im-reading-cover {
  width: 44px;
  height: 60px;
  border-radius: var(--wao-radius-control);
  overflow: hidden;
  flex: none;
  background: var(--wao-weread-cover-bg);
}

.im-reading-cover-img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
  opacity: 0;
  transition: opacity 0.18s ease;
}

.im-reading-cover-img.is-loaded {
  opacity: 1;
}

.im-reading-cover-fallback {
  width: 100%;
  height: 100%;
  display: grid;
  place-items: center;
  color: var(--wao-weread-cover-fg);
  font-size: var(--wao-font-section);
}

.im-reading-book-meta {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.im-reading-book-title {
  font-size: var(--wao-font-body);
  font-weight: 600;
  line-height: 1.35;
  color: var(--wao-text);
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  word-break: break-word;
}

.im-reading-book-author {
  font-size: var(--wao-font-caption);
  color: var(--wao-text-3);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.im-reading-prog-track {
  height: 4px;
  margin-top: 3px;
  border-radius: var(--wao-radius-pill);
  background: var(--wao-weread-accent-line);
  overflow: hidden;
}

.im-reading-prog-fill {
  height: 100%;
  border-radius: var(--wao-radius-pill);
  background: var(--wao-weread-accent);
}

.im-reading-prog-text {
  font-size: var(--wao-font-caption);
  font-weight: 500;
  color: var(--wao-weread-accent);
  line-height: 1.3;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.im-reading-cta-main {
  width: 100%;
  height: 36px;
  border: 0;
  border-radius: var(--wao-radius-control);
  background: var(--wao-primary);
  color: var(--wao-on-primary);
  font-family: inherit;
  font-size: var(--wao-font-body);
  font-weight: 600;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  transition: background-color 0.14s ease;
}

.im-reading-cta-main:hover {
  background: var(--wao-primary-hover);
}

.im-reading-cta-row {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 6px;
}

.im-reading-cta-sub {
  height: 32px;
  padding: 0 8px;
  border: 0;
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-sub);
  color: var(--wao-text-2);
  font-family: inherit;
  font-size: var(--wao-font-caption);
  font-weight: 600;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  white-space: nowrap;
  transition: background-color 0.14s ease, color 0.14s ease;
}

.im-reading-cta-sub:hover {
  background: var(--wao-bg-hover);
  color: var(--wao-primary-text);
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
@container water-heading (max-width: 820px) {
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
  .im-presence-wrap > button.im-presence-pill[type='button'],
  .im-presence-wrap > button.im-peer-reading-pill[type='button'],
  .im-peer-reading-chevron,
  .im-reading-cover-img,
  .im-reading-cta-main,
  .im-reading-cta-sub {
    transition: none;
  }
}
</style>
