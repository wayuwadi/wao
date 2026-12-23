<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from 'vue'
import type { Participant, Room } from '@/api/conversations'
import WaoPopover from '@/components/ui/WaoPopover.vue'
import { useWallClock } from '@/composables/now'
import { toast } from '@/composables/toast'
import {
  meditateCooldownMs,
  resolveMeditateTodayCount,
  useMeditateStatus,
} from '@/stores/meditateStatus'
import {
  resolveDirectPresenceMutex,
  useReadyStatus,
} from '@/stores/readyStatus'
import { useSessionStore } from '@/stores/session'
import {
  formatElapsedMinutes,
  useWaterReminder,
  waterCooldownMs,
} from '@/stores/waterReminder'
import {
  useWaterRestReminder,
  WATER_REMINDER_THRESHOLD_MS,
} from '@/stores/waterRestReminder'
import { absoluteTime, clockTime } from '@/utils/time'

export type DirectRhythmTab = 'water' | 'meditate' | 'ready'

const props = defineProps<{
  anchor: HTMLElement
  room: Room
  peer: Participant
  mine?: Participant
  tab: DirectRhythmTab
}>()

const emit = defineEmits<{
  close: []
  'update:tab': [tab: DirectRhythmTab]
}>()

const session = useSessionStore()
const water = useWaterReminder()
const meditate = useMeditateStatus()
const ready = useReadyStatus()
const restReminder = useWaterRestReminder()

const member = session.userId
const account = session.account?.accountId

const now = ref(new Date())

const lastDrink = computed(() => water.lastDrink(props.room, props.mine?.lastWaterAt))
const waterRemaining = computed(() =>
  Math.max(0, Math.min(waterCooldownMs, lastDrink.value + waterCooldownMs - now.value.getTime())),
)
const waterCooling = computed(() => waterRemaining.value > 0)
const waterSaving = computed(() => water.isRecording(props.room))
const waterReminderText = computed(() => water.waterReminderStatus(props.room))

const lastMeditate = computed(() => meditate.lastMeditate(props.room, props.mine?.lastMeditateAt))
const meditateRemaining = computed(() =>
  Math.max(
    0,
    Math.min(meditateCooldownMs, lastMeditate.value + meditateCooldownMs - now.value.getTime()),
  ),
)
const meditateCooling = computed(() => meditateRemaining.value > 0)
const meditateSaving = computed(() => meditate.isRecording(props.room))
const meditateReminderText = computed(() => meditate.meditateReminderStatus(props.room))
const supportsMeditateCheckIn = computed(
  () => props.mine !== undefined && props.mine.lastMeditateAt !== undefined,
)

const lastReadyAt = computed(() => ready.lastReady(props.room, props.mine?.lastReadyAt))
const lastOfflineAt = computed(() => ready.lastOffline(props.room, props.mine?.lastOfflineAt))
const readySaving = computed(() => ready.isRecording(props.room))
const offlineSaving = computed(() => ready.isRecordingOffline(props.room))
const readyBusy = computed(() => readySaving.value || offlineSaving.value)
const readyReminderText = computed(() => ready.readyReminderStatus(props.room))
const supportsReadyCheckIn = computed(
  () => props.mine !== undefined && props.mine.lastReadyAt !== undefined,
)
const supportsOfflineCheckIn = computed(
  () => props.mine !== undefined && props.mine.lastOfflineAt !== undefined,
)

const needsFastTick = computed(
  () => waterCooling.value || meditateCooling.value || restReminder.isResting,
)
useWallClock(now, needsFastTick)

let alive = true
onBeforeUnmount(() => {
  alive = false
})

const active = () =>
  alive &&
  props.room.direct &&
  member &&
  member === session.userId &&
  account === session.account?.accountId &&
  !session.recoveryRequired

function formatCountdown(ms: number) {
  const seconds = Math.ceil(ms / 1000)
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`
}

function formatShortClock(at: number) {
  const date = new Date(at)
  const prefix =
    date.toDateString() === now.value.toDateString()
      ? ''
      : `${date.getMonth() + 1}/${date.getDate()} `
  return prefix + clockTime(date)
}

function formatElapsedCaption(at?: number | null) {
  if (!at || !Number.isFinite(at) || at <= 0) return '尚未记录'
  const diffMin = Math.floor((now.value.getTime() - at) / 60_000)
  if (diffMin < 1) return '刚刚'
  return `${formatElapsedMinutes(diffMin)}前`
}

function formatLastTime(at?: number | null) {
  if (!at || !Number.isFinite(at) || at <= 0 || !Number.isFinite(new Date(at).getTime())) {
    return { primary: '尚未记录', secondary: '—', title: '尚未记录' }
  }
  const date = new Date(at)
  const isToday = date.toDateString() === now.value.toDateString()
  return {
    primary: isToday ? `上次 ${clockTime(date)}` : `${date.getMonth() + 1}/${date.getDate()} ${clockTime(date)}`,
    secondary: formatElapsedCaption(at),
    title: absoluteTime(date.toISOString()),
  }
}

const ownWater = computed(() => formatLastTime(lastDrink.value))
const peerWater = computed(() => formatLastTime(props.peer.lastWaterAt))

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

function formatMeditateRow(todayCount: number, at?: number | null) {
  const validAt = at && Number.isFinite(at) && at > 0 && Number.isFinite(new Date(at).getTime()) ? at : null
  return {
    primary: todayCount > 0 ? `今日 ${todayCount} 次` : '今日未冥想',
    secondary: validAt ? `上次 ${formatShortClock(validAt)}` : '未记录',
    title: validAt ? `上次冥想 ${absoluteTime(new Date(validAt).toISOString())}` : '尚未记录冥想',
  }
}

const ownMeditateRow = computed(() => formatMeditateRow(ownMeditateToday.value, lastMeditate.value))
const peerMeditateRow = computed(() =>
  formatMeditateRow(peerMeditateToday.value, props.peer.lastMeditateAt),
)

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

function formatPresenceRow(mutex: ReturnType<typeof resolveDirectPresenceMutex>) {
  if (mutex.state === 'ready' && mutex.activeReadyAt != null) {
    return {
      tone: 'ready' as const,
      primary: '今日已就位',
      secondary: formatShortClock(mutex.activeReadyAt),
      title: `今日就位 ${absoluteTime(new Date(mutex.activeReadyAt).toISOString())}`,
    }
  }
  if (mutex.state === 'offline' && mutex.lastOfflineAt != null) {
    return {
      tone: 'offline' as const,
      primary: '已下线',
      secondary: formatShortClock(mutex.lastOfflineAt),
      title: `上次下线 ${absoluteTime(new Date(mutex.lastOfflineAt).toISOString())}`,
    }
  }
  if (mutex.rolledOverFromPreviousDay && mutex.lastReadyAt != null) {
    return {
      tone: 'idle' as const,
      primary: '今日未就位',
      secondary: '跨日已重置',
      title: `上次就位 ${absoluteTime(new Date(mutex.lastReadyAt).toISOString())}（已跨日自动重置）`,
    }
  }
  return {
    tone: 'idle' as const,
    primary: '今日未就位',
    secondary: '未记录',
    title: '今日尚未记录就位或下线',
  }
}

const ownPresenceRow = computed(() => formatPresenceRow(ownMutex.value))
const peerPresenceRow = computed(() => formatPresenceRow(peerMutex.value))

const peerDisplayName = computed(() => props.peer.name.trim() || '对方')

const waterCountdown = computed(() => formatCountdown(waterRemaining.value))
const meditateCountdown = computed(() => formatCountdown(meditateRemaining.value))

async function onDrink() {
  if (!active() || waterSaving.value || waterCooling.value) return
  try {
    await water.drink(props.room, props.mine?.lastWaterAt)
  } catch {
    if (active()) toast('喝水时间未能确认，请刷新后重试', 'ri-error-warning-line', { tone: 'error' })
  }
}

function onRemindWater() {
  if (!active() || waterReminderText.value) return
  water.remindWater(props.room, props.peer.lastWaterAt)
}

function onStartMeditate() {
  if (!active()) return
  restReminder.startMeditationRest(Date.now(), props.room)
  emit('close')
}

function onExpandMeditate() {
  restReminder.openActiveRestPanel(Date.now())
  emit('close')
}

async function onFinishAndRecordMeditate() {
  if (!active()) return
  await restReminder.recordMeditateOnlyNow()
  emit('close')
}

function onEndMeditateEarly() {
  restReminder.endRestEarly(Date.now())
}

async function onRecordMeditate() {
  if (!active() || !supportsMeditateCheckIn.value || meditateSaving.value || meditateCooling.value) {
    return
  }
  try {
    await meditate.record(props.room, props.mine?.lastMeditateAt)
  } catch {
    if (active()) toast('冥想记录未能确认，请刷新后重试', 'ri-error-warning-line', { tone: 'error' })
  }
}

function onRemindMeditate() {
  if (!active() || meditateReminderText.value) return
  meditate.remindMeditate(props.room, props.peer.lastMeditateAt)
}

async function onReadyCheckIn() {
  if (!active() || readyBusy.value || !ownMutex.value.canReady) return
  try {
    await ready.checkIn(props.room, props.mine?.lastReadyAt, props.mine?.lastOfflineAt)
  } catch {
    if (active()) toast('就位时间未能确认，请刷新后重试', 'ri-error-warning-line', { tone: 'error' })
  }
}

async function onOfflineCheckOut() {
  if (!active() || readyBusy.value || !ownMutex.value.canOffline) return
  try {
    await ready.checkOut(props.room, props.mine?.lastOfflineAt, props.mine?.lastReadyAt)
  } catch {
    if (active()) toast('下线时间未能确认，请刷新后重试', 'ri-error-warning-line', { tone: 'error' })
  }
}

function onRemindReady() {
  if (!active() || readyReminderText.value) return
  ready.remindReady(props.room, props.peer.lastReadyAt)
}
</script>

<template>
  <WaoPopover
    :anchor="anchor"
    width="min(324px, calc(100vw - 16px))"
    class="rhythm-popover"
    aria-label="日常节律与互相提醒"
    @close="emit('close')"
  >
    <div class="rhythm-pop-tabs" role="tablist" aria-label="日常动作切换">
      <button
        type="button"
        role="tab"
        class="rhythm-pop-tab"
        :class="{ 'is-active': tab === 'water', 'is-water': tab === 'water' }"
        :aria-selected="tab === 'water'"
        data-testid="rhythm-tab-water"
        @click="emit('update:tab', 'water')"
      >
        <i class="ri-drop-line" aria-hidden="true" />
        <span>喝水</span>
      </button>
      <button
        type="button"
        role="tab"
        class="rhythm-pop-tab"
        :class="{ 'is-active': tab === 'meditate', 'is-meditate': tab === 'meditate' }"
        :aria-selected="tab === 'meditate'"
        data-testid="rhythm-tab-meditate"
        @click="emit('update:tab', 'meditate')"
      >
        <i class="ri-windy-line" aria-hidden="true" />
        <span>冥想</span>
      </button>
      <button
        type="button"
        role="tab"
        class="rhythm-pop-tab"
        :class="{ 'is-active': tab === 'ready', 'is-ready': tab === 'ready' }"
        :aria-selected="tab === 'ready'"
        data-testid="rhythm-tab-ready"
        @click="emit('update:tab', 'ready')"
      >
        <i class="ri-rocket-2-line" aria-hidden="true" />
        <span>就位</span>
      </button>
    </div>

    <!-- 1. 喝水面板 -->
    <div v-if="tab === 'water'" class="rhythm-pop-panel" role="tabpanel" data-testid="rhythm-panel-water">
      <div class="rhythm-compare">
        <div class="rhythm-compare-row" :title="'我 · ' + ownWater.title">
          <span class="rhythm-who">我</span>
          <span class="rhythm-primary wao-tabular">{{ ownWater.primary }}</span>
          <span class="rhythm-secondary wao-tabular">{{ ownWater.secondary }}</span>
        </div>
        <div class="rhythm-compare-row" :title="peer.name + ' · ' + peerWater.title">
          <span class="rhythm-who im-clip">{{ peerDisplayName }}</span>
          <span class="rhythm-primary wao-tabular">{{ peerWater.primary }}</span>
          <span class="rhythm-secondary wao-tabular">{{ peerWater.secondary }}</span>
        </div>
      </div>

      <p v-if="waterOverdue" class="rhythm-hint is-water">
        已专注满 1 小时未喝水，起身接杯水活动一下吧～
      </p>

      <div class="rhythm-pop-actions">
        <button
          v-if="mine?.lastWaterAt != null"
          type="button"
          class="rhythm-btn rhythm-btn--water"
          :class="{ 'is-cooling': waterCooling }"
          :disabled="waterSaving || waterCooling"
          :title="waterCooling ? `${waterCountdown} 后可再次记录喝水` : '记录喝水时间，并在本次私聊发送打卡消息'"
          data-testid="rhythm-action-drink"
          @click="onDrink"
        >
          <template v-if="waterCooling">
            <svg class="rhythm-ring" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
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
            <span class="wao-tabular">{{ waterCountdown }} 后可记</span>
          </template>
          <template v-else>
            <i class="ri-drop-fill" aria-hidden="true" />
            <span>{{ waterSaving ? '记录中…' : '我喝水了' }}</span>
          </template>
        </button>

        <button
          type="button"
          class="rhythm-btn rhythm-btn--secondary"
          :disabled="!!waterReminderText"
          :aria-label="'提醒' + peerDisplayName + '喝水'"
          :title="'给' + peerDisplayName + '发送喝水提醒'"
          data-testid="rhythm-action-remind-water"
          @click="onRemindWater"
        >
          <i class="ri-notification-3-line" aria-hidden="true" />
          <span>{{ waterReminderText || '提醒喝水' }}</span>
        </button>
      </div>
    </div>

    <!-- 2. 冥想面板 -->
    <div v-else-if="tab === 'meditate'" class="rhythm-pop-panel" role="tabpanel" data-testid="rhythm-panel-meditate">
      <div class="rhythm-compare">
        <div class="rhythm-compare-row" :title="'我 · ' + ownMeditateRow.title">
          <span class="rhythm-who">我</span>
          <span class="rhythm-primary wao-tabular" :class="{ 'is-breeze': ownMeditateToday > 0 }">
            {{ ownMeditateRow.primary }}
          </span>
          <span class="rhythm-secondary wao-tabular">{{ ownMeditateRow.secondary }}</span>
        </div>
        <div class="rhythm-compare-row" :title="peer.name + ' · ' + peerMeditateRow.title">
          <span class="rhythm-who im-clip">{{ peerDisplayName }}</span>
          <span class="rhythm-primary wao-tabular" :class="{ 'is-breeze': peerMeditateToday > 0 }">
            {{ peerMeditateRow.primary }}
          </span>
          <span class="rhythm-secondary wao-tabular">{{ peerMeditateRow.secondary }}</span>
        </div>
      </div>

      <template v-if="restReminder.isResting">
        <div class="rhythm-resting-banner" data-testid="rhythm-meditate-live-banner">
          <i class="ri-windy-line rhythm-breeze-icon" aria-hidden="true" />
          <span>闭眼静息中</span>
          <strong class="rhythm-resting-clock wao-tabular">{{ restReminder.restClock }}</strong>
        </div>

        <div class="rhythm-pop-actions rhythm-pop-actions--stack">
          <button
            type="button"
            class="rhythm-btn rhythm-btn--breeze rhythm-btn--full"
            data-testid="rhythm-meditate-expand"
            @click="onExpandMeditate"
          >
            <i class="ri-windy-line" aria-hidden="true" />
            <span>展开静息呼吸面板</span>
          </button>
          <div class="rhythm-pop-actions">
            <button
              v-if="restReminder.canFinishAndRecordMeditate"
              type="button"
              class="rhythm-btn rhythm-btn--secondary"
              :disabled="restReminder.meditating || restReminder.drinking"
              data-testid="rhythm-meditate-finish-record"
              @click="onFinishAndRecordMeditate"
            >
              <span>{{ restReminder.meditating ? '记录中…' : '完成并记冥想' }}</span>
            </button>
            <button
              type="button"
              class="rhythm-btn rhythm-btn--ghost"
              :class="{ 'rhythm-btn--full': !restReminder.canFinishAndRecordMeditate }"
              data-testid="rhythm-meditate-end-early"
              @click="onEndMeditateEarly"
            >
              <span>提前结束</span>
            </button>
          </div>
        </div>
      </template>

      <template v-else>
        <div class="rhythm-pop-actions rhythm-pop-actions--stack">
          <button
            type="button"
            class="rhythm-btn rhythm-btn--breeze rhythm-btn--full"
            data-testid="rhythm-action-start-meditate"
            @click="onStartMeditate"
          >
            <i class="ri-windy-line" aria-hidden="true" />
            <span>开始 5 分钟闭眼冥想</span>
          </button>
          <div class="rhythm-pop-actions">
            <button
              type="button"
              class="rhythm-btn rhythm-btn--secondary"
              :class="{ 'is-cooling': meditateCooling }"
              :disabled="!supportsMeditateCheckIn || meditateSaving || meditateCooling"
              :title="
                !supportsMeditateCheckIn
                  ? '服务端升级后即可同步冥想记录'
                  : meditateCooling
                    ? `${meditateCountdown} 后可再次记录冥想`
                    : '直接记录一次冥想，并在本次私聊发送打卡消息'
              "
              data-testid="rhythm-action-record-meditate"
              @click="onRecordMeditate"
            >
              <template v-if="meditateCooling">
                <svg class="rhythm-ring" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
                  <circle cx="8" cy="8" r="6" opacity=".24" />
                  <circle
                    cx="8"
                    cy="8"
                    r="6"
                    pathLength="100"
                    stroke-dasharray="100"
                    :stroke-dashoffset="100 * (1 - meditateRemaining / meditateCooldownMs)"
                    transform="rotate(-90 8 8)"
                  />
                </svg>
                <span class="wao-tabular">{{ meditateCountdown }}</span>
              </template>
              <template v-else>
                <span>{{ meditateSaving ? '记录中…' : '记一次冥想' }}</span>
              </template>
            </button>
            <button
              type="button"
              class="rhythm-btn rhythm-btn--secondary"
              :disabled="!!meditateReminderText"
              :aria-label="'提醒' + peerDisplayName + '冥想'"
              :title="'给' + peerDisplayName + '发送冥想提醒'"
              data-testid="rhythm-action-remind-meditate"
              @click="onRemindMeditate"
            >
              <i class="ri-notification-3-line" aria-hidden="true" />
              <span>{{ meditateReminderText || '提醒冥想' }}</span>
            </button>
          </div>
        </div>
        <p v-if="!supportsMeditateCheckIn" class="rhythm-hint">
          服务端尚未支持冥想同步，本地 5 分钟静息与提醒对方消息可正常使用。
        </p>
      </template>
    </div>

    <!-- 3. 就位 / 下线面板 -->
    <div v-else class="rhythm-pop-panel" role="tabpanel" data-testid="rhythm-panel-ready">
      <div class="rhythm-compare">
        <div class="rhythm-compare-row" :title="'我 · ' + ownPresenceRow.title">
          <span class="rhythm-who">我</span>
          <span class="rhythm-primary" :class="'is-' + ownPresenceRow.tone">
            <span class="rhythm-state-dot" :class="'is-' + ownPresenceRow.tone" aria-hidden="true" />
            <span class="rhythm-primary-text">{{ ownPresenceRow.primary }}</span>
          </span>
          <span class="rhythm-secondary wao-tabular">{{ ownPresenceRow.secondary }}</span>
        </div>
        <div class="rhythm-compare-row" :title="peer.name + ' · ' + peerPresenceRow.title">
          <span class="rhythm-who im-clip">{{ peerDisplayName }}</span>
          <span class="rhythm-primary" :class="'is-' + peerPresenceRow.tone">
            <span class="rhythm-state-dot" :class="'is-' + peerPresenceRow.tone" aria-hidden="true" />
            <span class="rhythm-primary-text">{{ peerPresenceRow.primary }}</span>
          </span>
          <span class="rhythm-secondary wao-tabular">{{ peerPresenceRow.secondary }}</span>
        </div>
      </div>

      <div class="rhythm-pop-actions">
        <button
          v-if="ownMutex.state === 'ready' && supportsOfflineCheckIn"
          type="button"
          class="rhythm-btn rhythm-btn--offline"
          :disabled="readyBusy"
          title="记录下线时间，并在本次私聊发送下线消息"
          data-testid="rhythm-action-offline"
          @click="onOfflineCheckOut"
        >
          <i class="ri-moon-clear-fill" aria-hidden="true" />
          <span>{{ offlineSaving ? '记录中…' : '我下线了' }}</span>
        </button>

        <button
          v-else-if="ownMutex.state !== 'ready' && supportsReadyCheckIn"
          type="button"
          class="rhythm-btn rhythm-btn--ready"
          :disabled="readyBusy"
          title="记录就位时间，并在本次私聊发送就位消息"
          data-testid="rhythm-action-ready"
          @click="onReadyCheckIn"
        >
          <i class="ri-rocket-2-fill" aria-hidden="true" />
          <span>{{ readySaving ? '记录中…' : '我就位了' }}</span>
        </button>

        <button
          type="button"
          class="rhythm-btn rhythm-btn--secondary"
          :disabled="!!readyReminderText"
          :aria-label="'提醒' + peerDisplayName + '就位'"
          :title="'给' + peerDisplayName + '发送就位提醒'"
          data-testid="rhythm-action-remind-ready"
          @click="onRemindReady"
        >
          <i class="ri-notification-3-line" aria-hidden="true" />
          <span>{{ readyReminderText || '提醒就位' }}</span>
        </button>
      </div>

      <p class="rhythm-hint">
        {{
          ownMutex.state === 'ready'
            ? '已就位，满 1 小时未喝水将温和提醒；收工可切下线。'
            : '就位即进入专注态，每日 00:00（上海）重置。'
        }}
      </p>
    </div>
  </WaoPopover>
</template>

<style scoped>
.rhythm-popover.wao-popover {
  padding: 10px;
}

.rhythm-pop-tabs {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 4px;
  padding: 3px;
  margin-bottom: 10px;
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-sub);
  border: 1px solid var(--wao-divider);
}

.rhythm-pop-tabs > button.rhythm-pop-tab[type='button'] {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  min-height: 28px;
  padding: 0 6px;
  border: 1px solid transparent;
  border-radius: var(--wao-radius-control-inner);
  background: transparent;
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
  font-weight: 500;
  white-space: nowrap;
  cursor: pointer;
  transition: background-color 0.15s ease, color 0.15s ease, border-color 0.15s ease;
}

.rhythm-pop-tabs > button.rhythm-pop-tab[type='button']:hover:not(.is-active) {
  color: var(--wao-text);
  background: var(--wao-bg-hover);
}

.rhythm-pop-tabs > button.rhythm-pop-tab[type='button'].is-active {
  background: var(--wao-bg-card);
  border-color: var(--wao-line-control);
  color: var(--wao-text);
  font-weight: 600;
}

.rhythm-pop-tabs > button.rhythm-pop-tab[type='button'].is-active.is-water i {
  color: var(--wao-water-rest-accent);
}

.rhythm-pop-tabs > button.rhythm-pop-tab[type='button'].is-active.is-meditate i {
  color: var(--wao-water-rest-breeze);
}

.rhythm-pop-tabs > button.rhythm-pop-tab[type='button'].is-active.is-ready i {
  color: var(--wao-ready-accent);
}

.rhythm-pop-panel {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.rhythm-compare {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 8px 10px;
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-sub);
  border: 1px solid var(--wao-divider);
}

.rhythm-compare-row {
  display: grid;
  grid-template-columns: minmax(40px, 68px) minmax(0, 1fr) auto;
  align-items: center;
  gap: 6px;
  font-size: var(--wao-font-help);
  line-height: 1.4;
}

.rhythm-who {
  min-width: 0;
  color: var(--wao-text-3);
  font-weight: 500;
}

.rhythm-primary {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  color: var(--wao-text);
  font-weight: 500;
  white-space: nowrap;
}

.rhythm-primary-text {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
}

.rhythm-primary.is-breeze {
  color: var(--wao-water-rest-breeze);
}

.rhythm-primary.is-ready {
  color: var(--wao-ready-accent);
}

.rhythm-primary.is-offline {
  color: var(--wao-offline-accent);
}

.rhythm-primary.is-idle {
  color: var(--wao-text-2);
}

.rhythm-secondary {
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
  white-space: nowrap;
}

.rhythm-state-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  flex: none;
  background: var(--wao-text-weak);
}

.rhythm-state-dot.is-ready {
  background: var(--wao-ready-accent);
}

.rhythm-state-dot.is-offline {
  background: var(--wao-offline-accent);
}

.rhythm-state-dot.is-idle {
  background: transparent;
  border: 1.5px solid var(--wao-text-3);
}

.rhythm-resting-banner {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 10px;
  border-radius: var(--wao-radius-control);
  border: 1px solid var(--wao-water-rest-breeze-line);
  background: var(--wao-water-rest-breeze-soft);
  color: var(--wao-water-rest-breeze);
  font-size: var(--wao-font-help);
  font-weight: 500;
}

.rhythm-breeze-icon {
  flex: none;
  color: var(--wao-water-rest-breeze);
  animation: waoPulse 3.2s ease-in-out infinite;
}

.rhythm-resting-clock {
  margin-inline-start: auto;
  font-size: var(--wao-font-body);
  font-weight: 600;
}

.rhythm-pop-actions {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
}

.rhythm-pop-actions--stack {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.rhythm-pop-actions > button.rhythm-btn[type='button'],
.rhythm-pop-actions--stack > button.rhythm-btn[type='button'] {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  min-width: 0;
  min-height: 34px;
  padding: 0 10px;
  overflow: hidden;
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-card);
  color: var(--wao-text);
  font-size: var(--wao-font-help);
  font-weight: 500;
  white-space: nowrap;
  cursor: pointer;
  transition: background-color 0.15s ease, border-color 0.15s ease, color 0.15s ease, opacity 0.15s ease;
}

.rhythm-pop-actions > button.rhythm-btn[type='button'] > i,
.rhythm-pop-actions--stack > button.rhythm-btn[type='button'] > i {
  flex: none;
}

.rhythm-pop-actions > button.rhythm-btn[type='button'] > span,
.rhythm-pop-actions--stack > button.rhythm-btn[type='button'] > span {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
}

.rhythm-pop-actions > button.rhythm-btn[type='button']:disabled,
.rhythm-pop-actions--stack > button.rhythm-btn[type='button']:disabled {
  opacity: 0.6;
  cursor: not-allowed;
}

.rhythm-pop-actions > button.rhythm-btn.rhythm-btn--full[type='button'],
.rhythm-pop-actions--stack > button.rhythm-btn.rhythm-btn--full[type='button'] {
  grid-column: 1 / -1;
  width: 100%;
}

.rhythm-pop-actions > button.rhythm-btn--water[type='button'] {
  background: var(--wao-water-rest-primary-bg);
  border-color: var(--wao-water-rest-primary-bg);
  color: var(--wao-water-rest-primary-fg);
}

.rhythm-pop-actions > button.rhythm-btn--water[type='button']:hover:not(:disabled) {
  background: var(--wao-water-rest-primary-hover);
  border-color: var(--wao-water-rest-primary-hover);
  color: var(--wao-water-rest-primary-fg);
}

.rhythm-pop-actions > button.rhythm-btn--water.is-cooling[type='button']:disabled {
  opacity: 0.9;
  background: var(--wao-water-rest-accent-soft);
  border-color: var(--wao-water-rest-accent-line);
  color: var(--wao-water-rest-accent);
  cursor: default;
}

.rhythm-pop-actions > button.rhythm-btn--secondary.is-cooling[type='button']:disabled {
  opacity: 0.9;
  background: var(--wao-water-rest-breeze-soft);
  border-color: var(--wao-water-rest-breeze-line);
  color: var(--wao-water-rest-breeze);
  cursor: default;
}

.rhythm-pop-actions > button.rhythm-btn--breeze[type='button'],
.rhythm-pop-actions--stack > button.rhythm-btn--breeze[type='button'] {
  background: var(--wao-water-rest-breeze-soft);
  border-color: var(--wao-water-rest-breeze-line);
  color: var(--wao-water-rest-breeze);
}

.rhythm-pop-actions > button.rhythm-btn--breeze[type='button']:hover:not(:disabled),
.rhythm-pop-actions--stack > button.rhythm-btn--breeze[type='button']:hover:not(:disabled) {
  background: var(--wao-water-rest-accent-soft);
  border-color: var(--wao-water-rest-accent-line);
  color: var(--wao-water-rest-accent);
}

.rhythm-pop-actions > button.rhythm-btn--ready[type='button'] {
  background: var(--wao-ready-soft);
  border-color: var(--wao-ready-line);
  color: var(--wao-ready-accent);
  font-weight: 600;
}

.rhythm-pop-actions > button.rhythm-btn--ready[type='button']:hover:not(:disabled) {
  background: var(--wao-ready-soft);
  border-color: var(--wao-ready-accent);
  color: var(--wao-ready-accent);
}

.rhythm-pop-actions > button.rhythm-btn--offline[type='button'] {
  background: var(--wao-offline-soft);
  border-color: var(--wao-offline-line);
  color: var(--wao-offline-accent);
  font-weight: 600;
}

.rhythm-pop-actions > button.rhythm-btn--offline[type='button']:hover:not(:disabled) {
  background: var(--wao-offline-soft);
  border-color: var(--wao-offline-accent);
  color: var(--wao-offline-accent);
}

.rhythm-pop-actions > button.rhythm-btn--secondary[type='button']:hover:not(:disabled) {
  background: var(--wao-bg-hover);
  border-color: var(--wao-line-strong);
  color: var(--wao-text);
}

.rhythm-pop-actions > button.rhythm-btn--ghost[type='button'] {
  background: transparent;
  color: var(--wao-text-3);
}

.rhythm-pop-actions > button.rhythm-btn--ghost[type='button']:hover:not(:disabled) {
  background: var(--wao-bg-hover);
  color: var(--wao-text);
}

.rhythm-ring {
  width: 1.05em;
  height: 1.05em;
  flex: none;
}

.rhythm-hint {
  margin: 0;
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
  line-height: 1.5;
  text-wrap: pretty;
}

.rhythm-hint.is-water {
  color: var(--wao-water-rest-accent);
}

@media (pointer: coarse) {
  .rhythm-pop-tabs > button.rhythm-pop-tab[type='button'] {
    min-height: 36px;
  }
  .rhythm-pop-actions > button.rhythm-btn[type='button'],
  .rhythm-pop-actions--stack > button.rhythm-btn[type='button'] {
    min-height: 40px;
  }
}

@media (prefers-reduced-motion: reduce) {
  .rhythm-pop-tabs > button.rhythm-pop-tab[type='button'],
  .rhythm-pop-actions > button.rhythm-btn[type='button'],
  .rhythm-pop-actions--stack > button.rhythm-btn[type='button'] {
    transition: none;
  }
  .rhythm-breeze-icon {
    animation: none;
  }
}
</style>
