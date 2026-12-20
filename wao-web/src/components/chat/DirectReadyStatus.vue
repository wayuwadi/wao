<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from 'vue'
import type { Participant, Room } from '@/api/conversations'
import { useWallClock } from '@/composables/now'
import { toast } from '@/composables/toast'
import {
  formatPresenceStatusLabel,
  offlineCooldownMs,
  readyCooldownMs,
  resolveLatestPresenceState,
  useReadyStatus,
} from '@/stores/readyStatus'
import { useSessionStore } from '@/stores/session'
import { absoluteTime, clockTime } from '@/utils/time'

const props = defineProps<{ room: Room; peer: Participant; mine?: Participant }>()
const session = useSessionStore()
const member = session.userId
const account = session.account?.accountId
const ready = useReadyStatus()
const reminder = computed(() => ready.readyReminderStatus(props.room))
const readySaving = computed(() => ready.isRecording(props.room))
const offlineSaving = computed(() => ready.isRecordingOffline(props.room))
const now = ref(new Date())
const lastReadyAt = computed(() => ready.lastReady(props.room, props.mine?.lastReadyAt))
const lastOfflineAt = computed(() => ready.lastOffline(props.room, props.mine?.lastOfflineAt))
const readyRemaining = computed(() =>
  Math.max(0, Math.min(readyCooldownMs, lastReadyAt.value + readyCooldownMs - now.value.getTime())),
)
const offlineRemaining = computed(() =>
  Math.max(
    0,
    Math.min(offlineCooldownMs, lastOfflineAt.value + offlineCooldownMs - now.value.getTime()),
  ),
)
const readyCooling = computed(() => readyRemaining.value > 0)
const offlineCooling = computed(() => offlineRemaining.value > 0)
const anyCooling = computed(() => readyCooling.value || offlineCooling.value)
function formatCountdown(ms: number) {
  const seconds = Math.ceil(ms / 1000)
  return Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0')
}
const readyCountdown = computed(() => formatCountdown(readyRemaining.value))
const offlineCountdown = computed(() => formatCountdown(offlineRemaining.value))
// 新服务端未打卡时下发 null；旧服务端缺省该字段为 undefined，避免误发 404 请求。
const supportsReadyCheckIn = computed(
  () => props.mine !== undefined && props.mine.lastReadyAt !== undefined,
)
const supportsOfflineCheckIn = computed(
  () => props.mine !== undefined && props.mine.lastOfflineAt !== undefined,
)
const supportsAnyCheckIn = computed(
  () => supportsReadyCheckIn.value || supportsOfflineCheckIn.value,
)
useWallClock(now, anyCooling)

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

function formatShortClock(at: number) {
  const date = new Date(at)
  const prefix =
    date.toDateString() === now.value.toDateString()
      ? ''
      : date.getMonth() + 1 + '/' + date.getDate() + ' '
  return prefix + clockTime(date)
}

function displayStatus(readyAt?: number | null, offlineAt?: number | null) {
  const latest = resolveLatestPresenceState(readyAt, offlineAt)
  if (latest.kind === 'none' || latest.at == null) {
    return { kind: 'none' as const, text: '—', title: '尚未记录就位或下线' }
  }
  const label = formatPresenceStatusLabel(latest.kind)
  const text = `${label} ${formatShortClock(latest.at)}`
  const parts = [`上次${label} ${absoluteTime(new Date(latest.at).toISOString())}`]
  const otherKind = latest.kind === 'ready' ? 'offline' : 'ready'
  const otherAt = latest.kind === 'ready' ? offlineAt : readyAt
  if (otherAt && Number.isFinite(otherAt) && otherAt > 0 && Number.isFinite(new Date(otherAt).getTime())) {
    parts.push(`上次${formatPresenceStatusLabel(otherKind)} ${absoluteTime(new Date(otherAt).toISOString())}`)
  }
  return { kind: latest.kind, text, title: parts.join(' · ') }
}

const other = computed(() => displayStatus(props.peer.lastReadyAt, props.peer.lastOfflineAt))
const own = computed(() => displayStatus(lastReadyAt.value, lastOfflineAt.value))

async function checkIn() {
  if (!active() || readySaving.value || readyCooling.value) return
  try {
    await ready.checkIn(props.room, props.mine?.lastReadyAt)
  } catch {
    if (active()) toast('就位时间未能确认，请刷新后重试', 'ri-error-warning-line', { tone: 'error' })
  }
}

async function checkOut() {
  if (!active() || offlineSaving.value || offlineCooling.value) return
  try {
    await ready.checkOut(props.room, props.mine?.lastOfflineAt)
  } catch {
    if (active()) toast('下线时间未能确认，请刷新后重试', 'ri-error-warning-line', { tone: 'error' })
  }
}
</script>

<template>
  <div class="im-ready" aria-label="本次私聊的就位与下线记录">
    <div class="ready-person" :title="peer.name + ' · ' + other.title">
      <span class="ready-who">
        <i
          :class="other.kind === 'offline' ? ['ri-moon-clear-line', 'is-offline'] : 'ri-rocket-2-line'"
          aria-hidden="true"
        />对方
      </span>
      <span class="ready-state" :class="'is-' + other.kind">{{ other.text }}</span>
      <button
        type="button"
        class="ready-action ready-remind"
        :disabled="!!reminder"
        aria-label="提醒对方就位"
        :title="'给' + peer.name + '发送就位提醒'"
        @click="active() && ready.remindReady(room, peer.lastReadyAt)"
      >{{ reminder || '提醒就位' }}</button>
    </div>
    <div v-if="supportsAnyCheckIn" class="ready-person" :title="'我 · ' + own.title">
      <span class="ready-who">
        <i
          :class="own.kind === 'offline' ? ['ri-moon-clear-fill', 'is-offline'] : 'ri-rocket-2-fill'"
          aria-hidden="true"
        />我
      </span>
      <span class="ready-state" :class="'is-' + own.kind" aria-live="polite">{{ own.text }}</span>
      <div class="ready-actions">
        <button
          v-if="supportsReadyCheckIn"
          type="button"
          class="ready-action ready-checkin"
          :class="{ 'is-current': own.kind === 'ready' }"
          :disabled="readySaving || readyCooling"
          aria-label="我就位了"
          :aria-description="readyCooling ? readyCountdown + ' 后可再次记录' : undefined"
          :title="readyCooling ? readyCountdown + ' 后可再次记录就位状态' : '记录就位时间，并在本次私聊发送一条就位消息'"
          @click="checkIn"
        >
          <span :class="{ 'ready-reserve': readyCooling }">
            <template v-if="readySaving">记录中…</template>
            <template v-else><span class="ready-label-affix">我</span>就位<span class="ready-label-affix">了</span></template>
          </span>
          <span v-if="readyCooling" class="ready-countdown" aria-hidden="true">
            <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2">
              <circle cx="8" cy="8" r="6" opacity=".2" />
              <circle
                cx="8"
                cy="8"
                r="6"
                pathLength="100"
                stroke-dasharray="100"
                :stroke-dashoffset="100 * (1 - readyRemaining / readyCooldownMs)"
                transform="rotate(-90 8 8)"
              />
            </svg>{{ readyCountdown }}
          </span>
        </button>
        <button
          v-if="supportsOfflineCheckIn"
          type="button"
          class="ready-action offline-checkin"
          :class="{ 'is-current': own.kind === 'offline' }"
          :disabled="offlineSaving || offlineCooling"
          aria-label="我下线了"
          :aria-description="offlineCooling ? offlineCountdown + ' 后可再次记录' : undefined"
          :title="offlineCooling ? offlineCountdown + ' 后可再次记录下线状态' : '记录下线时间，并在本次私聊发送一条下线消息'"
          @click="checkOut"
        >
          <span :class="{ 'ready-reserve': offlineCooling }">
            <template v-if="offlineSaving">记录中…</template>
            <template v-else><span class="ready-label-affix">我</span>下线<span class="ready-label-affix">了</span></template>
          </span>
          <span v-if="offlineCooling" class="ready-countdown" aria-hidden="true">
            <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2">
              <circle cx="8" cy="8" r="6" opacity=".2" />
              <circle
                cx="8"
                cy="8"
                r="6"
                pathLength="100"
                stroke-dasharray="100"
                :stroke-dashoffset="100 * (1 - offlineRemaining / offlineCooldownMs)"
                transform="rotate(-90 8 8)"
              />
            </svg>{{ offlineCountdown }}
          </span>
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.im-ready {
  display: grid;
  grid-template-columns: repeat(3, max-content);
  column-gap: var(--wao-space-1);
  white-space: nowrap;
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
  font-variant-numeric: tabular-nums;
}
.ready-person {
  display: grid;
  grid-column: 1 / -1;
  grid-template-columns: subgrid;
  align-items: center;
}
.ready-who { display: flex; align-items: center; gap: 4px; }
.ready-person i { font-size: var(--wao-font-body); color: var(--wao-ready-accent); }
.ready-person i.is-offline { color: var(--wao-offline-accent); }
.ready-state.is-ready { color: var(--wao-ready-accent); }
.ready-state.is-offline { color: var(--wao-offline-accent); }
.ready-actions {
  display: inline-flex;
  align-items: center;
  gap: 2px;
}
.im-ready button.ready-remind { justify-self: start; }
.im-ready button.ready-action {
  min-height: 26px;
  padding: 0 6px;
  border-radius: var(--wao-radius-control);
  color: var(--wao-ready-accent);
}
.im-ready button.ready-action:hover:not(:disabled) { background: var(--wao-ready-soft); }
.im-ready button.offline-checkin { color: var(--wao-offline-accent); }
.im-ready button.offline-checkin:hover:not(:disabled) { background: var(--wao-offline-soft); }
.im-ready .ready-checkin,
.im-ready .offline-checkin { position: relative; font-variant-numeric: tabular-nums; }
.im-ready .ready-checkin.is-current:not(:disabled) { background: var(--wao-ready-soft); }
.im-ready .offline-checkin.is-current:not(:disabled) { background: var(--wao-offline-soft); }
.ready-reserve { visibility: hidden; }
.ready-countdown {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 2px;
}
.ready-countdown svg { width: 1.15em; height: 1.15em; }
.im-ready .ready-action:has(.ready-countdown) { min-width: 56px; }
.im-ready .ready-checkin:has(.ready-countdown) { opacity: 1; background: var(--wao-ready-soft); }
.im-ready .offline-checkin:has(.ready-countdown) { opacity: 1; background: var(--wao-offline-soft); }
@container water-heading (max-width: 440px) {
  .im-ready .ready-label-affix { display: none; }
}
@media (pointer: coarse) {
  .im-ready button.ready-action { min-height: 40px; }
}
</style>
