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
import DirectRhythmPopover from './DirectRhythmPopover.vue'

type CapsulePriorityState =
  | 'meditating'
  | 'water-due'
  | 'cooling-water'
  | 'cooling-meditate'
  | 'offline'
  | 'ready'
  | 'idle'

const props = defineProps<{ room: Room; peer: Participant; mine?: Participant; compact?: boolean }>()

const water = useWaterReminder()
const meditate = useMeditateStatus()
const ready = useReadyStatus()
const restReminder = useWaterRestReminder()

const now = ref(new Date())
const popoverOpen = ref(false)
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

/**
 * 5 级互斥优先级：
 * P1 冥想中倒计时 > P2 喝水满 1h「该喝水了」 > P3 喝水/冥想 60s 冷却环 > P4 已下线 > P5 常态极简呼吸态
 */
const capsuleState = computed<CapsulePriorityState>(() => {
  if (restReminder.isResting) return 'meditating'
  if (waterOverdue.value) return 'water-due'
  if (waterCooling.value) return 'cooling-water'
  if (meditateCooling.value) return 'cooling-meditate'
  if (ownMutex.value.state === 'offline') return 'offline'
  if (ownMutex.value.state === 'ready') return 'ready'
  return 'idle'
})

const coolingDashOffset = computed(() => {
  if (capsuleState.value === 'cooling-water') {
    return 100 * (1 - waterRemaining.value / waterCooldownMs)
  }
  if (capsuleState.value === 'cooling-meditate') {
    return 100 * (1 - meditateRemaining.value / meditateCooldownMs)
  }
  return 0
})

const capsuleAriaLabel = computed(() => {
  switch (capsuleState.value) {
    case 'meditating':
      return meditateTitle.value
    case 'water-due':
      return '日常节律：该喝水了，已满 1 小时未喝水'
    case 'cooling-water':
      return `日常节律：喝水冷却中 ${formatCountdown(waterRemaining.value)}`
    case 'cooling-meditate':
      return `日常节律：冥想冷却中 ${formatCountdown(meditateRemaining.value)}`
    case 'offline':
      return '日常节律：已下线'
    case 'ready':
      return '日常节律：已就位'
    default:
      return '日常节律：未就位'
  }
})

function togglePopover() {
  popoverOpen.value = !popoverOpen.value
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
    <button
      type="button"
      class="im-rhythm-pill"
      :class="[`is-${capsuleState}`, { 'is-open': popoverOpen }]"
      :title="summaryTitle"
      :aria-label="capsuleAriaLabel"
      aria-haspopup="dialog"
      :aria-expanded="popoverOpen"
      :data-rhythm-state="capsuleState"
      data-testid="rhythm-pill-summary"
      @click.stop="togglePopover"
    >
      <!-- P1: 冥想中倒计时 -->
      <template v-if="capsuleState === 'meditating'">
        <i class="ri-windy-line is-breathing" aria-hidden="true" />
        <span class="im-rhythm-aux">冥想中</span>
        <span class="im-rhythm-value wao-tabular">{{ restReminder.restClock }}</span>
      </template>

      <!-- P2: 喝水满 1h 提醒 -->
      <template v-else-if="capsuleState === 'water-due'">
        <i class="ri-drop-fill" aria-hidden="true" />
        <span class="im-rhythm-aux">该喝水了</span>
      </template>

      <!-- P3: 喝水 / 冥想 60s 冷却环 -->
      <template v-else-if="capsuleState === 'cooling-water' || capsuleState === 'cooling-meditate'">
        <svg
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
            :stroke-dashoffset="coolingDashOffset"
            transform="rotate(-90 8 8)"
          />
        </svg>
        <span class="im-rhythm-aux">{{ capsuleState === 'cooling-water' ? '喝水' : '冥想' }}</span>
        <span class="im-rhythm-value wao-tabular">
          {{
            capsuleState === 'cooling-water'
              ? formatCountdown(waterRemaining)
              : formatCountdown(meditateRemaining)
          }}
        </span>
      </template>

      <!-- P4: 已下线 -->
      <template v-else-if="capsuleState === 'offline'">
        <i class="ri-moon-clear-fill" aria-hidden="true" />
        <span class="im-rhythm-aux">已下线</span>
      </template>

      <!-- P5: 常态极简呼吸态（已就位 / 未就位） -->
      <template v-else>
        <span class="im-rhythm-dot" :class="`is-${capsuleState}`" aria-hidden="true" />
        <span class="im-rhythm-aux">{{ capsuleState === 'ready' ? '已就位' : '未就位' }}</span>
      </template>

      <i
        class="ri-arrow-down-s-line im-rhythm-caret"
        :class="{ 'is-open': popoverOpen }"
        aria-hidden="true"
      />
    </button>

    <DirectRhythmPopover
      v-if="popoverOpen && barRef"
      :anchor="barRef"
      :room="room"
      :peer="peer"
      :mine="mine"
      @close="popoverOpen = false"
    />
  </div>
</template>

<style scoped>
.im-rhythm-bar {
  display: inline-flex;
  align-items: center;
  min-width: 0;
  white-space: nowrap;
}

.im-rhythm-bar > button.im-rhythm-pill[type='button'] {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  height: 30px;
  min-height: 30px;
  padding: 0 11px;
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

/* P1: 冥想中倒计时 */
.im-rhythm-bar > button.im-rhythm-pill[type='button'].is-meditating {
  background: var(--wao-water-rest-breeze-soft);
  border-color: var(--wao-water-rest-breeze-line);
  color: var(--wao-water-rest-breeze);
  font-weight: 600;
}

.im-rhythm-bar > button.im-rhythm-pill[type='button'].is-meditating:hover {
  background: var(--wao-water-rest-breeze-soft);
  border-color: var(--wao-water-rest-breeze);
  color: var(--wao-water-rest-breeze);
}

/* P2: 喝水满 1h 提醒 */
.im-rhythm-bar > button.im-rhythm-pill[type='button'].is-water-due {
  background: var(--wao-water-rest-accent-soft);
  border-color: var(--wao-water-rest-accent-line);
  color: var(--wao-water-rest-accent);
  font-weight: 600;
}

.im-rhythm-bar > button.im-rhythm-pill[type='button'].is-water-due:hover {
  background: var(--wao-water-rest-accent-soft);
  border-color: var(--wao-water-rest-accent);
  color: var(--wao-water-rest-accent);
}

/* P3: 60s 冷却环 */
.im-rhythm-bar > button.im-rhythm-pill[type='button'].is-cooling-water {
  background: var(--wao-water-rest-accent-soft);
  border-color: var(--wao-water-rest-accent-line);
  color: var(--wao-water-rest-accent);
}

.im-rhythm-bar > button.im-rhythm-pill[type='button'].is-cooling-meditate {
  background: var(--wao-water-rest-breeze-soft);
  border-color: var(--wao-water-rest-breeze-line);
  color: var(--wao-water-rest-breeze);
}

/* P4: 已下线 */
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

/* P5: 常态已就位 */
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

/* 展开态高亮：位于状态规则之后，三套主题下清晰指示浮层已展开 */
.im-rhythm-bar > button.im-rhythm-pill[type='button'].is-open,
.im-rhythm-bar > button.im-rhythm-pill[type='button'].is-open:hover {
  border-color: var(--wao-primary);
  box-shadow: var(--wao-focus-ring);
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
  width: 1.15em;
  height: 1.15em;
  flex: none;
}

.im-rhythm-value {
  font-variant-numeric: tabular-nums;
}

.im-rhythm-caret {
  margin-inline-start: -2px;
  color: currentColor;
  opacity: 0.78;
  transition: transform 0.16s ease;
}

.im-rhythm-caret.is-open {
  transform: rotate(180deg);
}

/* 极窄屏（≤ 385px）：保留主图标/圆点与倒计时数字，隐藏中文辅助字样，零换行零挤压昵称 */
@container water-heading (max-width: 385px) {
  .im-rhythm-bar > button.im-rhythm-pill[type='button'] {
    padding: 0 8px;
    gap: 4px;
  }
  .im-rhythm-aux {
    display: none;
  }
}

@media (max-width: 385px) {
  .im-rhythm-bar > button.im-rhythm-pill[type='button'] {
    padding: 0 8px;
    gap: 4px;
  }
  .im-rhythm-aux {
    display: none;
  }
}

@media (pointer: coarse) {
  .im-rhythm-bar > button.im-rhythm-pill[type='button'] {
    height: auto;
    min-height: 36px;
  }
}

@media (prefers-reduced-motion: reduce) {
  .im-rhythm-bar > button.im-rhythm-pill[type='button'],
  .im-rhythm-caret {
    transition: none;
  }
  .im-rhythm-pill i.is-breathing {
    animation: none;
  }
}
</style>
