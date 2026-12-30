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

const props = defineProps<{
  anchor: HTMLElement
  room: Room
  peer: Participant
  mine?: Participant
}>()

const emit = defineEmits<{
  close: []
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

function formatWaterSummary(at?: number | null) {
  if (!at || !Number.isFinite(at) || at <= 0 || !Number.isFinite(new Date(at).getTime())) {
    return { text: '未记录', title: '尚未记录喝水' }
  }
  const date = new Date(at)
  return {
    text: `${formatShortClock(at)}（${formatElapsedCaption(at)}）`,
    title: `上次喝水 ${absoluteTime(date.toISOString())}`,
  }
}

const ownWater = computed(() => formatWaterSummary(lastDrink.value))
const peerWater = computed(() => formatWaterSummary(props.peer.lastWaterAt))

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

function formatMeditateSummary(todayCount: number, at?: number | null) {
  const validAt =
    at && Number.isFinite(at) && at > 0 && Number.isFinite(new Date(at).getTime()) ? at : null
  return {
    text: todayCount > 0 ? `今日 ${todayCount} 次` : '今日 0 次',
    title: validAt ? `上次冥想 ${absoluteTime(new Date(validAt).toISOString())}` : '尚未记录冥想',
  }
}

const ownMeditate = computed(() => formatMeditateSummary(ownMeditateToday.value, lastMeditate.value))
const peerMeditate = computed(() =>
  formatMeditateSummary(peerMeditateToday.value, props.peer.lastMeditateAt),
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

function formatPresenceSummary(mutex: ReturnType<typeof resolveDirectPresenceMutex>) {
  if (mutex.state === 'ready' && mutex.activeReadyAt != null) {
    return {
      tone: 'ready' as const,
      text: `已就位 ${formatShortClock(mutex.activeReadyAt)}`,
      title: `今日就位 ${absoluteTime(new Date(mutex.activeReadyAt).toISOString())}`,
    }
  }
  if (mutex.state === 'offline' && mutex.lastOfflineAt != null) {
    return {
      tone: 'offline' as const,
      text: `已下线 ${formatShortClock(mutex.lastOfflineAt)}`,
      title: `上次下线 ${absoluteTime(new Date(mutex.lastOfflineAt).toISOString())}`,
    }
  }
  if (mutex.rolledOverFromPreviousDay && mutex.lastReadyAt != null) {
    return {
      tone: 'idle' as const,
      text: '未就位（跨日已重置）',
      title: `上次就位 ${absoluteTime(new Date(mutex.lastReadyAt).toISOString())}（已跨日自动重置）`,
    }
  }
  return {
    tone: 'idle' as const,
    text: '今日未就位',
    title: '今日尚未记录就位或下线',
  }
}

const ownPresence = computed(() => formatPresenceSummary(ownMutex.value))
const peerPresence = computed(() => formatPresenceSummary(peerMutex.value))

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
    width="min(316px, calc(100vw - 16px))"
    class="rhythm-popover"
    aria-label="日常节奏与状态"
    @close="emit('close')"
  >
    <div class="rhythm-pop-head">
      <strong class="rhythm-pop-title">日常节奏与状态</strong>
      <span class="rhythm-pop-sub im-clip">我 / {{ peerDisplayName }} · 一键直达</span>
    </div>

    <div class="rhythm-rows" data-testid="rhythm-overview">
      <!-- ① 就位与下线 -->
      <section class="rhythm-card" data-testid="rhythm-row-ready">
        <div class="rhythm-card-main">
          <div class="rhythm-card-left">
            <div class="rhythm-card-title">
              <i
                v-if="ownMutex.state === 'offline'"
                class="ri-moon-clear-fill rhythm-icon is-offline"
                aria-hidden="true"
              />
              <span
                v-else
                class="rhythm-state-dot"
                :class="`is-${ownPresence.tone}`"
                aria-hidden="true"
              />
              <span>就位与下线</span>
            </div>
            <div class="rhythm-card-meta">
              <div class="rhythm-meta-line wao-tabular" :title="'我 · ' + ownPresence.title">
                <span class="rhythm-meta-who">我</span>
                <span class="rhythm-meta-val" :class="`is-${ownPresence.tone}`">
                  {{ ownPresence.text }}
                </span>
              </div>
              <div class="rhythm-meta-line wao-tabular" :title="peer.name + ' · ' + peerPresence.title">
                <span class="rhythm-meta-who im-clip">{{ peerDisplayName }}</span>
                <span class="rhythm-meta-val" :class="`is-${peerPresence.tone}`">
                  {{ peerPresence.text }}
                </span>
              </div>
            </div>
          </div>

          <div class="rhythm-card-actions">
            <button
              v-if="ownMutex.state === 'ready' && supportsOfflineCheckIn"
              type="button"
              class="rhythm-btn rhythm-btn--offline"
              :disabled="readyBusy"
              title="记录下线时间，并在本次私聊发送下线消息"
              data-testid="rhythm-action-offline"
              @click="onOfflineCheckOut"
            >
              <span>{{ offlineSaving ? '记录中…' : '下线' }}</span>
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
              <span>{{ readySaving ? '记录中…' : '就位' }}</span>
            </button>

            <button
              type="button"
              class="rhythm-btn rhythm-btn--icon"
              :class="{ 'is-reminded': !!readyReminderText }"
              :disabled="!!readyReminderText"
              :aria-label="
                readyReminderText
                  ? `${readyReminderText}（提醒${peerDisplayName}就位）`
                  : `提醒${peerDisplayName}就位`
              "
              :title="readyReminderText ? `${readyReminderText}（10 秒防连点）` : `提醒${peerDisplayName}就位`"
              data-testid="rhythm-action-remind-ready"
              @click="onRemindReady"
            >
              <i :class="readyReminderText ? 'ri-check-line' : 'ri-notification-3-line'" aria-hidden="true" />
            </button>
          </div>
        </div>
      </section>

      <!-- ② 喝水记录 -->
      <section
        class="rhythm-card"
        :class="{ 'is-water-due': waterOverdue }"
        data-testid="rhythm-row-water"
      >
        <div class="rhythm-card-main">
          <div class="rhythm-card-left">
            <div class="rhythm-card-title">
              <i class="ri-drop-fill rhythm-icon is-water" aria-hidden="true" />
              <span>喝水记录</span>
              <span v-if="waterOverdue" class="rhythm-badge is-water">该喝水了</span>
            </div>
            <div class="rhythm-card-meta">
              <div class="rhythm-meta-line wao-tabular" :title="'我 · ' + ownWater.title">
                <span class="rhythm-meta-who">我</span>
                <span class="rhythm-meta-val" :class="{ 'is-water': waterOverdue }">
                  {{ ownWater.text }}
                </span>
              </div>
              <div class="rhythm-meta-line wao-tabular" :title="peer.name + ' · ' + peerWater.title">
                <span class="rhythm-meta-who im-clip">{{ peerDisplayName }}</span>
                <span class="rhythm-meta-val">{{ peerWater.text }}</span>
              </div>
            </div>
          </div>

          <div class="rhythm-card-actions">
            <button
              v-if="mine?.lastWaterAt != null"
              type="button"
              class="rhythm-btn"
              :class="{
                'rhythm-btn--water-solid': waterOverdue && !waterCooling,
                'rhythm-btn--water': !waterOverdue && !waterCooling,
                'is-cooling': waterCooling,
              }"
              :disabled="waterSaving || waterCooling"
              :title="waterCooling ? `${waterCountdown} 后可再次记录喝水` : '记录喝水时间，并在本次私聊发送打卡消息'"
              data-testid="rhythm-action-drink"
              @click="onDrink"
            >
              <template v-if="waterCooling">
                <svg
                  class="rhythm-ring"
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
                <span class="wao-tabular">{{ waterCountdown }}</span>
              </template>
              <template v-else>
                <span>{{ waterSaving ? '记录中…' : '记一杯' }}</span>
              </template>
            </button>

            <button
              type="button"
              class="rhythm-btn rhythm-btn--icon"
              :class="{ 'is-reminded': !!waterReminderText }"
              :disabled="!!waterReminderText"
              :aria-label="
                waterReminderText
                  ? `${waterReminderText}（提醒${peerDisplayName}喝水）`
                  : `提醒${peerDisplayName}喝水`
              "
              :title="waterReminderText ? `${waterReminderText}（10 秒防连点）` : `提醒${peerDisplayName}喝水`"
              data-testid="rhythm-action-remind-water"
              @click="onRemindWater"
            >
              <i :class="waterReminderText ? 'ri-check-line' : 'ri-notification-3-line'" aria-hidden="true" />
            </button>
          </div>
        </div>
      </section>

      <!-- ③ 闭眼冥想 -->
      <section
        class="rhythm-card"
        :class="{ 'is-meditating': restReminder.isResting }"
        data-testid="rhythm-row-meditate"
      >
        <div class="rhythm-card-main">
          <div class="rhythm-card-left">
            <div class="rhythm-card-title">
              <i
                class="ri-windy-line rhythm-icon is-breeze"
                :class="{ 'is-breathing': restReminder.isResting }"
                aria-hidden="true"
              />
              <span>闭眼冥想</span>
              <strong
                v-if="restReminder.isResting"
                class="rhythm-live-clock wao-tabular"
                data-testid="rhythm-meditate-live-banner"
              >
                {{ restReminder.restClock }}
              </strong>
            </div>
            <div class="rhythm-card-meta">
              <div class="rhythm-meta-line wao-tabular" :title="'我 · ' + ownMeditate.title">
                <span class="rhythm-meta-who">我</span>
                <span class="rhythm-meta-val" :class="{ 'is-breeze': restReminder.isResting || ownMeditateToday > 0 }">
                  {{ restReminder.isResting ? '闭眼静息中' : ownMeditate.text }}
                </span>
              </div>
              <div class="rhythm-meta-line wao-tabular" :title="peer.name + ' · ' + peerMeditate.title">
                <span class="rhythm-meta-who im-clip">{{ peerDisplayName }}</span>
                <span class="rhythm-meta-val">{{ peerMeditate.text }}</span>
              </div>
            </div>
          </div>

          <div v-if="!restReminder.isResting" class="rhythm-card-actions">
            <button
              type="button"
              class="rhythm-btn rhythm-btn--breeze"
              title="开启 5 分钟闭眼冥想静息"
              data-testid="rhythm-action-start-meditate"
              @click="onStartMeditate"
            >
              <span>5分钟</span>
            </button>

            <button
              type="button"
              class="rhythm-btn rhythm-btn--secondary"
              :class="{ 'is-cooling-breeze': meditateCooling }"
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
                <svg
                  class="rhythm-ring"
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
                    :stroke-dashoffset="100 * (1 - meditateRemaining / meditateCooldownMs)"
                    transform="rotate(-90 8 8)"
                  />
                </svg>
                <span class="wao-tabular">{{ meditateCountdown }}</span>
              </template>
              <template v-else>
                <span>{{ meditateSaving ? '记录中…' : '记一次' }}</span>
              </template>
            </button>

            <button
              type="button"
              class="rhythm-btn rhythm-btn--icon"
              :class="{ 'is-reminded': !!meditateReminderText }"
              :disabled="!!meditateReminderText"
              :aria-label="
                meditateReminderText
                  ? `${meditateReminderText}（提醒${peerDisplayName}冥想）`
                  : `提醒${peerDisplayName}冥想`
              "
              :title="meditateReminderText ? `${meditateReminderText}（10 秒防连点）` : `提醒${peerDisplayName}冥想`"
              data-testid="rhythm-action-remind-meditate"
              @click="onRemindMeditate"
            >
              <i :class="meditateReminderText ? 'ri-check-line' : 'ri-notification-3-line'" aria-hidden="true" />
            </button>
          </div>
        </div>

        <!-- 冥想进行中操作栏：展开 / 完成并记冥想 / 提前结束 -->
        <div v-if="restReminder.isResting" class="rhythm-live-actions">
          <button
            type="button"
            class="rhythm-btn rhythm-btn--breeze"
            data-testid="rhythm-meditate-expand"
            @click="onExpandMeditate"
          >
            <span>展开面板</span>
          </button>
          <button
            v-if="restReminder.canFinishAndRecordMeditate"
            type="button"
            class="rhythm-btn rhythm-btn--secondary"
            :disabled="restReminder.meditating || restReminder.drinking"
            data-testid="rhythm-meditate-finish-record"
            @click="onFinishAndRecordMeditate"
          >
            <span>{{ restReminder.meditating ? '记录中…' : '完成并记' }}</span>
          </button>
          <button
            type="button"
            class="rhythm-btn rhythm-btn--ghost"
            data-testid="rhythm-meditate-end-early"
            @click="onEndMeditateEarly"
          >
            <span>提前结束</span>
          </button>
        </div>

        <p v-else-if="!supportsMeditateCheckIn" class="rhythm-card-note">
          服务端尚未支持冥想同步，本地 5 分钟静息与提醒对方可用。
        </p>
      </section>
    </div>
  </WaoPopover>
</template>

<style scoped>
.rhythm-popover.wao-popover {
  padding: 12px;
}

.rhythm-pop-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 0 2px 9px;
  margin-bottom: 9px;
  border-bottom: 1px solid var(--wao-divider);
}

.rhythm-pop-title {
  flex: none;
  color: var(--wao-text);
  font-size: var(--wao-font-help);
  font-weight: 600;
  line-height: 1.3;
}

.rhythm-pop-sub {
  min-width: 0;
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
  line-height: 1.3;
}

.rhythm-rows {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.rhythm-card {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 9px 10px;
  border: 1px solid var(--wao-divider);
  border-radius: var(--wao-radius-nav);
  background: var(--wao-bg-sub);
  transition: background-color 0.16s ease, border-color 0.16s ease;
}

.rhythm-card.is-water-due {
  background: var(--wao-water-rest-accent-soft);
  border-color: var(--wao-water-rest-accent-line);
}

.rhythm-card.is-meditating {
  background: var(--wao-water-rest-breeze-soft);
  border-color: var(--wao-water-rest-breeze-line);
}

.rhythm-card-main {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  min-width: 0;
}

.rhythm-card-left {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
  flex: 1;
}

.rhythm-card-title {
  display: flex;
  align-items: center;
  gap: 6px;
  color: var(--wao-text);
  font-size: var(--wao-font-help);
  font-weight: 600;
  line-height: 1.3;
  white-space: nowrap;
}

.rhythm-icon {
  flex: none;
  font-size: var(--wao-font-body);
}

.rhythm-icon.is-water {
  color: var(--wao-water-rest-accent);
}

.rhythm-icon.is-breeze {
  color: var(--wao-water-rest-breeze);
}

.rhythm-icon.is-offline {
  color: var(--wao-offline-accent);
}

.rhythm-icon.is-breathing {
  animation: waoPulse 3.2s ease-in-out infinite;
}

.rhythm-state-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  flex: none;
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

.rhythm-badge {
  display: inline-flex;
  align-items: center;
  padding: 1px 6px;
  border-radius: var(--wao-radius-pill);
  font-size: var(--wao-font-caption);
  font-weight: 600;
  line-height: 1.25;
}

.rhythm-badge.is-water {
  background: var(--wao-bg-card);
  border: 1px solid var(--wao-water-rest-accent-line);
  color: var(--wao-water-rest-accent);
}

.rhythm-live-clock {
  margin-inline-start: auto;
  color: var(--wao-water-rest-breeze);
  font-size: var(--wao-font-help);
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}

.rhythm-card-meta {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.rhythm-meta-line {
  display: flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
  color: var(--wao-text-2);
  font-size: var(--wao-font-caption);
  line-height: 1.35;
}

.rhythm-meta-who {
  flex: none;
  max-width: 68px;
  color: var(--wao-text-3);
  font-weight: 500;
}

.rhythm-meta-val {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.rhythm-meta-val.is-ready {
  color: var(--wao-ready-accent);
  font-weight: 500;
}

.rhythm-meta-val.is-offline {
  color: var(--wao-offline-accent);
  font-weight: 500;
}

.rhythm-meta-val.is-water {
  color: var(--wao-water-rest-accent);
  font-weight: 500;
}

.rhythm-meta-val.is-breeze {
  color: var(--wao-water-rest-breeze);
  font-weight: 500;
}

.rhythm-card-actions {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  flex: none;
}

.rhythm-live-actions {
  display: flex;
  align-items: center;
  gap: 6px;
}

.rhythm-live-actions > button.rhythm-btn[type='button'] {
  flex: 1;
}

.rhythm-card-actions > button.rhythm-btn[type='button'],
.rhythm-live-actions > button.rhythm-btn[type='button'] {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  min-width: 0;
  height: 28px;
  min-height: 28px;
  padding: 0 9px;
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-card);
  color: var(--wao-text);
  font-family: inherit;
  font-size: var(--wao-font-caption);
  font-weight: 600;
  line-height: 1.25;
  white-space: nowrap;
  cursor: pointer;
  transition:
    background-color 0.15s ease,
    border-color 0.15s ease,
    color 0.15s ease,
    opacity 0.15s ease;
}

.rhythm-card-actions > button.rhythm-btn[type='button']:disabled,
.rhythm-live-actions > button.rhythm-btn[type='button']:disabled {
  opacity: 0.62;
  cursor: not-allowed;
}

.rhythm-card-actions > button.rhythm-btn--icon[type='button'] {
  width: 28px;
  padding: 0;
  color: var(--wao-text-2);
  font-weight: 500;
}

.rhythm-card-actions > button.rhythm-btn--icon[type='button']:hover:not(:disabled) {
  background: var(--wao-bg-hover);
  border-color: var(--wao-line-strong);
  color: var(--wao-text);
}

.rhythm-card-actions > button.rhythm-btn--icon.is-reminded[type='button']:disabled {
  opacity: 0.85;
  color: var(--wao-ready-accent);
  border-color: var(--wao-ready-line);
  background: var(--wao-ready-soft);
  cursor: default;
}

.rhythm-card-actions > button.rhythm-btn--ready[type='button'] {
  background: var(--wao-ready-soft);
  border-color: var(--wao-ready-line);
  color: var(--wao-ready-accent);
}

.rhythm-card-actions > button.rhythm-btn--ready[type='button']:hover:not(:disabled) {
  border-color: var(--wao-ready-accent);
}

.rhythm-card-actions > button.rhythm-btn--offline[type='button'] {
  background: var(--wao-offline-soft);
  border-color: var(--wao-offline-line);
  color: var(--wao-offline-accent);
}

.rhythm-card-actions > button.rhythm-btn--offline[type='button']:hover:not(:disabled) {
  border-color: var(--wao-offline-accent);
}

.rhythm-card-actions > button.rhythm-btn--water[type='button'] {
  background: var(--wao-water-rest-accent-soft);
  border-color: var(--wao-water-rest-accent-line);
  color: var(--wao-water-rest-accent);
}

.rhythm-card-actions > button.rhythm-btn--water[type='button']:hover:not(:disabled) {
  border-color: var(--wao-water-rest-accent);
}

.rhythm-card-actions > button.rhythm-btn--water-solid[type='button'] {
  background: var(--wao-water-rest-primary-bg);
  border-color: var(--wao-water-rest-primary-bg);
  color: var(--wao-water-rest-primary-fg);
}

.rhythm-card-actions > button.rhythm-btn--water-solid[type='button']:hover:not(:disabled) {
  background: var(--wao-water-rest-primary-hover);
  border-color: var(--wao-water-rest-primary-hover);
}

.rhythm-card-actions > button.rhythm-btn.is-cooling[type='button']:disabled {
  opacity: 0.92;
  background: var(--wao-water-rest-accent-soft);
  border-color: var(--wao-water-rest-accent-line);
  color: var(--wao-water-rest-accent);
  cursor: default;
}

.rhythm-card-actions > button.rhythm-btn--secondary.is-cooling-breeze[type='button']:disabled {
  opacity: 0.92;
  background: var(--wao-water-rest-breeze-soft);
  border-color: var(--wao-water-rest-breeze-line);
  color: var(--wao-water-rest-breeze);
  cursor: default;
}

.rhythm-card-actions > button.rhythm-btn--breeze[type='button'],
.rhythm-live-actions > button.rhythm-btn--breeze[type='button'] {
  background: var(--wao-water-rest-breeze-soft);
  border-color: var(--wao-water-rest-breeze-line);
  color: var(--wao-water-rest-breeze);
}

.rhythm-card-actions > button.rhythm-btn--breeze[type='button']:hover:not(:disabled),
.rhythm-live-actions > button.rhythm-btn--breeze[type='button']:hover:not(:disabled) {
  border-color: var(--wao-water-rest-breeze);
}

.rhythm-card-actions > button.rhythm-btn--secondary[type='button']:hover:not(:disabled),
.rhythm-live-actions > button.rhythm-btn--secondary[type='button']:hover:not(:disabled) {
  background: var(--wao-bg-hover);
  border-color: var(--wao-line-strong);
  color: var(--wao-text);
}

.rhythm-live-actions > button.rhythm-btn--ghost[type='button'] {
  background: transparent;
  color: var(--wao-text-2);
}

.rhythm-live-actions > button.rhythm-btn--ghost[type='button']:hover:not(:disabled) {
  background: var(--wao-bg-hover);
  color: var(--wao-text);
}

.rhythm-ring {
  width: 1.05em;
  height: 1.05em;
  flex: none;
}

.rhythm-card-note {
  margin: 0;
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
  line-height: 1.4;
}

@media (pointer: coarse) {
  .rhythm-card-actions > button.rhythm-btn[type='button'],
  .rhythm-live-actions > button.rhythm-btn[type='button'] {
    height: auto;
    min-height: 36px;
  }
  .rhythm-card-actions > button.rhythm-btn--icon[type='button'] {
    width: 36px;
  }
}

@media (prefers-reduced-motion: reduce) {
  .rhythm-card,
  .rhythm-card-actions > button.rhythm-btn[type='button'],
  .rhythm-live-actions > button.rhythm-btn[type='button'] {
    transition: none;
  }
  .rhythm-icon.is-breathing {
    animation: none;
  }
}
</style>
