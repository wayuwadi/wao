<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { Participant, Room } from '@/api/conversations'
import { useWallClock } from '@/composables/now'
import {
  meditateCooldownMs,
  resolveMeditateTodayCount,
  useMeditateStatus,
} from '@/stores/meditateStatus'
import { resolveDirectPresenceMutex, useReadyStatus } from '@/stores/readyStatus'
import { useWaterReminder, waterCooldownMs } from '@/stores/waterReminder'
import {
  useWaterRestReminder,
  WATER_REMINDER_THRESHOLD_MS,
} from '@/stores/waterRestReminder'
import { clockTime } from '@/utils/time'
import DirectRhythmPopover, { type DirectRhythmTab } from './DirectRhythmPopover.vue'

const props = defineProps<{ room: Room; peer: Participant; mine?: Participant; compact?: boolean }>()

const water = useWaterReminder()
const meditate = useMeditateStatus()
const ready = useReadyStatus()
const restReminder = useWaterRestReminder()

const now = ref(new Date())
const popoverOpen = ref(false)
const activeTab = ref<DirectRhythmTab>('water')
const openedFromSummary = ref(false)

const barRef = ref<HTMLElement>()

const lastDrink = computed(() => water.lastDrink(props.room, props.mine?.lastWaterAt))
const waterRemaining = computed(() =>
  Math.max(0, Math.min(waterCooldownMs, lastDrink.value + waterCooldownMs - now.value.getTime())),
)
const waterCooling = computed(() => waterRemaining.value > 0)

const lastMeditate = computed(() => meditate.lastMeditate(props.room, props.mine?.lastMeditateAt))
const meditateRemaining = computed(() =>
  Math.max(
    0,
    Math.min(meditateCooldownMs, lastMeditate.value + meditateCooldownMs - now.value.getTime()),
  ),
)
const meditateCooling = computed(() => meditateRemaining.value > 0)

const lastReadyAt = computed(() => ready.lastReady(props.room, props.mine?.lastReadyAt))
const lastOfflineAt = computed(() => ready.lastOffline(props.room, props.mine?.lastOfflineAt))

const needsFastTick = computed(
  () => waterCooling.value || meditateCooling.value || restReminder.isResting,
)
useWallClock(now, needsFastTick)

watch(now, (value) => {
  if (restReminder.isResting) {
    restReminder.tickRest(value.getTime())
  }
})

watch(
  () => props.room.id,
  () => {
    popoverOpen.value = false
  },
)

function formatCountdown(ms: number) {
  const seconds = Math.ceil(ms / 1000)
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`
}

function formatShortClock(at?: number | null) {
  if (!at || !Number.isFinite(at) || at <= 0) return ''
  const date = new Date(at)
  if (!Number.isFinite(date.getTime())) return ''
  const prefix =
    date.toDateString() === now.value.toDateString()
      ? ''
      : `${date.getMonth() + 1}/${date.getDate()} `
  return prefix + clockTime(date)
}

const ownMutex = computed(() =>
  resolveDirectPresenceMutex(lastReadyAt.value, lastOfflineAt.value, now.value.getTime()),
)
const peerMutex = computed(() =>
  resolveDirectPresenceMutex(props.peer.lastReadyAt, props.peer.lastOfflineAt, now.value.getTime()),
)

const waterOverdue = computed(() => {
  if (ownMutex.value.state !== 'ready' || ownMutex.value.activeReadyAt == null) return false
  const baseline = Math.max(lastDrink.value, ownMutex.value.activeReadyAt)
  return now.value.getTime() - baseline >= WATER_REMINDER_THRESHOLD_MS
})

const waterValue = computed(() => {
  if (waterCooling.value) return formatCountdown(waterRemaining.value)
  return formatShortClock(lastDrink.value) || '未记'
})

const waterTitle = computed(() => {
  const mineText = formatShortClock(lastDrink.value) || '未记录'
  const peerText = formatShortClock(props.peer.lastWaterAt) || '未记录'
  const suffix = waterOverdue.value ? ' · 已满 1 小时，记得喝水' : ''
  return `喝水：我 ${mineText} · ${props.peer.name} ${peerText}${suffix}`
})

const ownMeditateToday = computed(() =>
  meditate.todayCount(
    props.room,
    props.mine?.lastMeditateAt,
    props.mine?.meditateTodayCount,
    now.value.getTime(),
  ),
)
const peerMeditateToday = computed(() =>
  resolveMeditateTodayCount(
    props.peer.lastMeditateAt,
    props.peer.meditateTodayCount,
    now.value.getTime(),
  ),
)

const meditateValue = computed(() => {
  if (restReminder.isResting) return restReminder.restClock
  if (meditateCooling.value) return formatCountdown(meditateRemaining.value)
  if (ownMeditateToday.value > 0) return `${ownMeditateToday.value}次`
  return ''
})

const meditateTitle = computed(() => {
  if (restReminder.isResting) {
    return `5 分钟闭眼冥想进行中（剩余 ${restReminder.restClock}）`
  }
  return `冥想：我今日 ${ownMeditateToday.value} 次 · ${props.peer.name}今日 ${peerMeditateToday.value} 次`
})

const readyLabel = computed(() => {
  if (ownMutex.value.state === 'ready') return '已就位'
  if (ownMutex.value.state === 'offline') return '已下线'
  return '未就位'
})

const readyTime = computed(() => {
  if (ownMutex.value.state === 'ready' && ownMutex.value.activeReadyAt != null) {
    return formatShortClock(ownMutex.value.activeReadyAt)
  }
  if (ownMutex.value.state === 'offline' && ownMutex.value.lastOfflineAt != null) {
    return formatShortClock(ownMutex.value.lastOfflineAt)
  }
  return ''
})

const readyTitle = computed(() => {
  const ownPart = readyTime.value ? `${readyLabel.value} ${readyTime.value}` : readyLabel.value
  const peerPart =
    peerMutex.value.state === 'ready' && peerMutex.value.activeReadyAt != null
      ? `就位 ${formatShortClock(peerMutex.value.activeReadyAt)}`
      : peerMutex.value.state === 'offline' && peerMutex.value.lastOfflineAt != null
        ? `下线 ${formatShortClock(peerMutex.value.lastOfflineAt)}`
        : '今日未就位'
  return `就位：我 ${ownPart} · ${props.peer.name} ${peerPart}`
})

const summaryTitle = computed(
  () => `${waterTitle.value}\n${meditateTitle.value}\n${readyTitle.value}`,
)

function openTab(tab: DirectRhythmTab) {
  if (popoverOpen.value && !openedFromSummary.value && activeTab.value === tab) {
    popoverOpen.value = false
    return
  }
  activeTab.value = tab
  openedFromSummary.value = false
  popoverOpen.value = true
}

function openSummary() {
  const defaultTab: DirectRhythmTab = restReminder.isResting
    ? 'meditate'
    : waterOverdue.value
      ? 'water'
      : 'ready'
  if (popoverOpen.value && openedFromSummary.value) {
    popoverOpen.value = false
    return
  }
  activeTab.value = defaultTab
  openedFromSummary.value = true
  popoverOpen.value = true
}
</script>

<template>
  <div
    ref="barRef"
    class="im-rhythm-bar"
    :class="{ 'is-compact-invite': compact }"
    role="group"
    aria-label="本次私聊的喝水、冥想与就位状态"
  >
    <!-- 宽屏 / 中窄屏：3 枚单行紧凑胶囊 -->
    <button
      type="button"
      class="im-rhythm-pill im-rhythm-pill--water"
      :class="{
        'is-highlight': waterOverdue,
        'is-cooling': waterCooling,
        'is-open': popoverOpen && activeTab === 'water',
      }"
      :title="waterTitle"
      :aria-label="waterTitle"
      aria-haspopup="dialog"
      :aria-expanded="popoverOpen && activeTab === 'water'"
      data-testid="rhythm-pill-water"
      @click.stop="openTab('water')"
    >
      <svg
        v-if="waterCooling"
        class="im-rhythm-ring"
        viewBox="0 0 16 16"
        fill="none"
        stroke="currentColor"
        stroke-width="2"
        aria-hidden="true"
      >
        <circle cx="8" cy="8" r="6" opacity=".24" />
        <circle
          cx="8"
          cy="8"
          r="6"
          pathLength="100"
          stroke-dasharray="100"
          :stroke-dashoffset="100 * (1 - waterRemaining / waterCooldownMs)"
          transform="rotate(-90 8 8)"
        />
      </svg>
      <i v-else :class="lastDrink > 0 || waterOverdue ? 'ri-drop-fill' : 'ri-drop-line'" aria-hidden="true" />
      <span class="im-rhythm-label">喝水</span>
      <span class="im-rhythm-value wao-tabular">{{ waterValue }}</span>
    </button>

    <button
      type="button"
      class="im-rhythm-pill im-rhythm-pill--meditate"
      :class="{
        'is-resting': restReminder.isResting,
        'is-active-today': !restReminder.isResting && ownMeditateToday > 0,
        'is-open': popoverOpen && activeTab === 'meditate',
      }"
      :title="meditateTitle"
      :aria-label="meditateTitle"
      aria-haspopup="dialog"
      :aria-expanded="popoverOpen && activeTab === 'meditate'"
      data-testid="rhythm-pill-meditate"
      @click.stop="openTab('meditate')"
    >
      <i
        class="ri-windy-line"
        :class="{ 'is-breathing': restReminder.isResting }"
        aria-hidden="true"
      />
      <span class="im-rhythm-label" :class="{ 'im-rhythm-label--keep': !meditateValue }">冥想</span>
      <span v-if="meditateValue" class="im-rhythm-value wao-tabular">{{ meditateValue }}</span>
    </button>

    <button
      type="button"
      class="im-rhythm-pill im-rhythm-pill--ready"
      :class="[
        `is-${ownMutex.state}`,
        { 'is-open': popoverOpen && activeTab === 'ready' },
      ]"
      :title="readyTitle"
      :aria-label="readyTitle"
      aria-haspopup="dialog"
      :aria-expanded="popoverOpen && activeTab === 'ready'"
      data-testid="rhythm-pill-ready"
      @click.stop="openTab('ready')"
    >
      <i v-if="ownMutex.state === 'offline'" class="ri-moon-clear-fill" aria-hidden="true" />
      <span v-else class="im-rhythm-dot" :class="`is-${ownMutex.state}`" aria-hidden="true" />
      <span class="im-rhythm-ready-text">{{ readyLabel }}</span>
      <span v-if="readyTime" class="im-rhythm-time wao-tabular">{{ readyTime }}</span>
    </button>

    <!-- 极窄屏（< 520px）：单枚聚合胶囊 -->
    <button
      type="button"
      class="im-rhythm-pill im-rhythm-pill--summary"
      :class="[
        restReminder.isResting ? 'is-resting' : `is-${ownMutex.state}`,
        { 'is-open': popoverOpen && openedFromSummary },
      ]"
      :title="summaryTitle"
      :aria-label="restReminder.isResting ? meditateTitle : `日常节律：${readyLabel}`"
      aria-haspopup="dialog"
      :aria-expanded="popoverOpen && openedFromSummary"
      data-testid="rhythm-pill-summary"
      @click.stop="openSummary"
    >
      <template v-if="restReminder.isResting">
        <i class="ri-windy-line is-breathing" aria-hidden="true" />
        <span class="im-rhythm-value wao-tabular">{{ restReminder.restClock }}</span>
      </template>
      <template v-else>
        <i v-if="ownMutex.state === 'offline'" class="ri-moon-clear-fill" aria-hidden="true" />
        <span v-else class="im-rhythm-dot" :class="`is-${ownMutex.state}`" aria-hidden="true" />
        <span class="im-rhythm-summary-title">日常</span>
        <span class="im-rhythm-summary-state">· {{ readyLabel }}</span>
      </template>
      <i class="ri-arrow-down-s-line im-rhythm-caret" aria-hidden="true" />
    </button>

    <DirectRhythmPopover
      v-if="popoverOpen && barRef"
      :anchor="barRef"
      :room="room"
      :peer="peer"
      :mine="mine"
      :tab="activeTab"
      @update:tab="activeTab = $event"
      @close="popoverOpen = false"
    />
  </div>
</template>

<style scoped>
.im-rhythm-bar {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  white-space: nowrap;
}

.im-rhythm-bar > button.im-rhythm-pill[type='button'] {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  min-height: 28px;
  padding: 0 10px;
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

.im-rhythm-bar > button.im-rhythm-pill[type='button']:hover {
  background: var(--wao-bg-hover);
  border-color: var(--wao-line-strong);
  color: var(--wao-text);
}

.im-rhythm-bar > button.im-rhythm-pill--water[type='button'] i {
  color: var(--wao-water-rest-accent);
}

.im-rhythm-bar > button.im-rhythm-pill--water[type='button'].is-highlight,
.im-rhythm-bar > button.im-rhythm-pill--water[type='button'].is-cooling {
  background: var(--wao-water-rest-accent-soft);
  border-color: var(--wao-water-rest-accent-line);
  color: var(--wao-water-rest-accent);
}

.im-rhythm-bar > button.im-rhythm-pill--meditate[type='button'] i {
  color: var(--wao-water-rest-breeze);
}

/* 稳态当日已完成冥想保持中性底色，仅微强调图标与计数，避免与已就位绿形成双绿竞争 */
.im-rhythm-bar > button.im-rhythm-pill--meditate[type='button'].is-active-today {
  background: var(--wao-bg-card);
  border-color: var(--wao-line-control);
  color: var(--wao-text-2);
}

.im-rhythm-bar > button.im-rhythm-pill--meditate[type='button'].is-active-today .im-rhythm-value {
  color: var(--wao-water-rest-breeze);
}

.im-rhythm-bar > button.im-rhythm-pill[type='button'].is-resting {
  background: var(--wao-water-rest-breeze-soft);
  border-color: var(--wao-water-rest-breeze-line);
  color: var(--wao-water-rest-breeze);
  font-weight: 600;
}

.im-rhythm-bar > button.im-rhythm-pill[type='button'].is-ready {
  background: var(--wao-ready-soft);
  border-color: var(--wao-ready-line);
  color: var(--wao-ready-accent);
}

.im-rhythm-bar > button.im-rhythm-pill[type='button'].is-ready:hover {
  background: var(--wao-ready-soft);
  border-color: var(--wao-ready-accent);
  color: var(--wao-ready-accent);
}

.im-rhythm-bar > button.im-rhythm-pill[type='button'].is-offline {
  background: var(--wao-offline-soft);
  border-color: var(--wao-offline-line);
  color: var(--wao-offline-accent);
}

.im-rhythm-bar > button.im-rhythm-pill[type='button'].is-offline:hover {
  background: var(--wao-offline-soft);
  border-color: var(--wao-offline-accent);
  color: var(--wao-offline-accent);
}

/* 展开态高亮置于状态规则之后并提升优先级，在三套主题下清晰指示当前活跃页签 */
.im-rhythm-bar > button.im-rhythm-pill[type='button'].is-open,
.im-rhythm-bar > button.im-rhythm-pill[type='button'].is-open:hover {
  border-color: var(--wao-primary);
  box-shadow: var(--wao-focus-ring);
}

.im-rhythm-bar > button.im-rhythm-pill--summary[type='button'] {
  display: none;
}

.im-rhythm-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  flex: none;
}

.im-rhythm-dot.is-ready {
  background: var(--wao-ready-accent);
}

.im-rhythm-dot.is-idle {
  background: transparent;
  border: 1.5px solid var(--wao-text-3);
}

.im-rhythm-pill i.is-breathing {
  animation: rhythmBreezeBreath 3.2s ease-in-out infinite;
}

@keyframes rhythmBreezeBreath {
  0%,
  100% {
    opacity: 0.65;
    transform: scale(0.95);
  }
  50% {
    opacity: 1;
    transform: scale(1.08);
  }
}

.im-rhythm-ring {
  width: 1.1em;
  height: 1.1em;
  flex: none;
}

.im-rhythm-value,
.im-rhythm-time {
  font-variant-numeric: tabular-nums;
}

.im-rhythm-caret {
  margin-inline-start: -2px;
  color: currentColor;
  opacity: 0.78;
}

/* 对方开启伴随摄像头/屏幕提示时，1280px 以下优先让出顶栏横向空间，收起日常三胶囊为单枚聚合入口 */
@container water-heading (max-width: 1280px) {
  .im-rhythm-bar.is-compact-invite > button.im-rhythm-pill--water[type='button'],
  .im-rhythm-bar.is-compact-invite > button.im-rhythm-pill--meditate[type='button'],
  .im-rhythm-bar.is-compact-invite > button.im-rhythm-pill--ready[type='button'] {
    display: none;
  }
  .im-rhythm-bar.is-compact-invite > button.im-rhythm-pill--summary[type='button'] {
    display: inline-flex;
    padding: 0 9px;
  }
  .im-rhythm-bar.is-compact-invite .im-rhythm-summary-state {
    display: none;
  }
}

/* 第 1 级收敛（≤ 740px，如 1000×820 展开侧栏）：仅隐藏就位时间，保留全部中文动作标签 */
@container water-heading (max-width: 740px) {
  .im-rhythm-bar {
    gap: 5px;
  }
  .im-rhythm-bar > button.im-rhythm-pill[type='button'] {
    padding: 0 8px;
    gap: 4px;
  }
  .im-rhythm-time {
    display: none;
  }
}

/* 第 2 级收敛（≤ 590px，如 640px 以下独立聊天窗）：再隐藏可省略的中文标签，仅留图标与数值 */
@container water-heading (max-width: 590px) {
  .im-rhythm-label:not(.im-rhythm-label--keep) {
    display: none;
  }
}

/* 第 3 级收敛（< 520px，如 480px 独立小窗 / 390px 手机）：收纳为单枚聚合胶囊，永不折行 */
@container water-heading (max-width: 519px) {
  .im-rhythm-bar > button.im-rhythm-pill--water[type='button'],
  .im-rhythm-bar > button.im-rhythm-pill--meditate[type='button'],
  .im-rhythm-bar > button.im-rhythm-pill--ready[type='button'] {
    display: none;
  }
  .im-rhythm-bar > button.im-rhythm-pill--summary[type='button'] {
    display: inline-flex;
    padding: 0 9px;
  }
}

@container water-heading (max-width: 385px) {
  .im-rhythm-summary-state {
    display: none;
  }
}

@media (pointer: coarse) {
  .im-rhythm-bar > button.im-rhythm-pill[type='button'] {
    min-height: 36px;
  }
}

@media (prefers-reduced-motion: reduce) {
  .im-rhythm-bar > button.im-rhythm-pill[type='button'] {
    transition: none;
  }
  .im-rhythm-pill i.is-breathing {
    animation: none;
  }
}
</style>
