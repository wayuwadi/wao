<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from 'vue'
import type { Participant, Room } from '@/api/conversations'
import { useWallClock } from '@/composables/now'
import { toast } from '@/composables/toast'
import {
  formatPresenceStatusLabel,
  resolveDirectPresenceMutex,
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
const busy = computed(() => readySaving.value || offlineSaving.value)
const now = ref(new Date())
const lastReadyAt = computed(() => ready.lastReady(props.room, props.mine?.lastReadyAt))
const lastOfflineAt = computed(() => ready.lastOffline(props.room, props.mine?.lastOfflineAt))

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
useWallClock(now)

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

function displayPeerStatus(readyAt?: number | null, offlineAt?: number | null) {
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

const ownMutex = computed(() =>
  resolveDirectPresenceMutex(lastReadyAt.value, lastOfflineAt.value, now.value.getTime()),
)

const own = computed(() => {
  const mutex = ownMutex.value
  if (mutex.state === 'ready' && mutex.activeReadyAt != null) {
    const parts = [`今日就位 ${absoluteTime(new Date(mutex.activeReadyAt).toISOString())}`]
    if (mutex.lastOfflineAt != null) {
      parts.push(`上次下线 ${absoluteTime(new Date(mutex.lastOfflineAt).toISOString())}`)
    }
    return {
      kind: 'ready' as const,
      text: `就位 ${formatShortClock(mutex.activeReadyAt)}`,
      title: parts.join(' · '),
    }
  }
  if (mutex.state === 'offline' && mutex.lastOfflineAt != null) {
    const parts = [`上次下线 ${absoluteTime(new Date(mutex.lastOfflineAt).toISOString())}`]
    if (mutex.lastReadyAt != null) {
      parts.push(`上次就位 ${absoluteTime(new Date(mutex.lastReadyAt).toISOString())}`)
    }
    return {
      kind: 'offline' as const,
      text: `下线 ${formatShortClock(mutex.lastOfflineAt)}`,
      title: parts.join(' · '),
    }
  }
  if (mutex.rolledOverFromPreviousDay && mutex.lastReadyAt != null) {
    return {
      kind: 'none' as const,
      text: '今日未就位',
      title: `上次就位 ${absoluteTime(new Date(mutex.lastReadyAt).toISOString())}（已跨日自动重置，可直接重新就位）`,
    }
  }
  return { kind: 'none' as const, text: '—', title: '今日尚未记录就位或下线' }
})

const other = computed(() => displayPeerStatus(props.peer.lastReadyAt, props.peer.lastOfflineAt))

const readyDisabled = computed(() => busy.value || !ownMutex.value.canReady)
const offlineDisabled = computed(() => busy.value || !ownMutex.value.canOffline)
const isReadyLocked = computed(() => ownMutex.value.state === 'ready')
const isOfflineLocked = computed(() => ownMutex.value.state === 'offline')
const isOfflineUnavailable = computed(() => ownMutex.value.state === 'idle')

const readyTitle = computed(() => {
  if (isReadyLocked.value) return '今日已就位，如需重新就位请先点击「我下线了」'
  return '记录就位时间，并在本次私聊发送一条就位消息'
})

const offlineTitle = computed(() => {
  if (isOfflineLocked.value) return '当前已下线，请先点击「我就位了」'
  if (isOfflineUnavailable.value) return '今日尚未就位，请先点击「我就位了」'
  return '记录下线时间，并在本次私聊发送一条下线消息'
})

async function checkIn() {
  if (!active() || readyDisabled.value) return
  try {
    await ready.checkIn(props.room, props.mine?.lastReadyAt, props.mine?.lastOfflineAt)
  } catch {
    if (active()) toast('就位时间未能确认，请刷新后重试', 'ri-error-warning-line', { tone: 'error' })
  }
}

async function checkOut() {
  if (!active() || offlineDisabled.value) return
  try {
    await ready.checkOut(props.room, props.mine?.lastOfflineAt, props.mine?.lastReadyAt)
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
      <div class="ready-actions" role="group" aria-label="就位与下线互斥操作">
        <button
          v-if="supportsReadyCheckIn"
          type="button"
          class="ready-action ready-checkin"
          :class="{ 'is-locked-active': isReadyLocked }"
          :disabled="readyDisabled"
          :aria-pressed="isReadyLocked"
          aria-label="我就位了"
          :aria-description="isReadyLocked ? '当前处于就位状态，不可重复就位' : undefined"
          :title="readyTitle"
          @click="checkIn"
        >
          <template v-if="readySaving">记录中…</template>
          <template v-else-if="isReadyLocked">
            <i class="ri-check-line ready-locked-icon" aria-hidden="true" /><span class="ready-action-label">已就位</span>
          </template>
          <template v-else>
            <span class="ready-action-label"><span class="ready-label-affix">我</span>就位<span class="ready-label-affix">了</span></span>
          </template>
        </button>
        <button
          v-if="supportsOfflineCheckIn"
          type="button"
          class="ready-action offline-checkin"
          :class="{ 'is-locked-active': isOfflineLocked, 'is-unavailable': isOfflineUnavailable }"
          :disabled="offlineDisabled"
          :aria-pressed="isOfflineLocked"
          aria-label="我下线了"
          :aria-description="isOfflineLocked ? '当前处于下线状态，不可重复下线' : isOfflineUnavailable ? '今日尚未就位，请先就位' : undefined"
          :title="offlineTitle"
          @click="checkOut"
        >
          <template v-if="offlineSaving">记录中…</template>
          <template v-else-if="isOfflineLocked">
            <i class="ri-moon-clear-fill ready-locked-icon" aria-hidden="true" /><span class="ready-action-label">已下线</span>
          </template>
          <template v-else>
            <span class="ready-action-label"><span class="ready-label-affix">我</span>下线<span class="ready-label-affix">了</span></span>
          </template>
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
.ready-person > .ready-who i { font-size: var(--wao-font-body); color: var(--wao-ready-accent); }
.ready-person > .ready-who i.is-offline { color: var(--wao-offline-accent); }
.ready-state.is-ready { color: var(--wao-ready-accent); }
.ready-state.is-offline { color: var(--wao-offline-accent); }
.ready-actions {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}
.im-ready button.ready-remind { justify-self: start; }
.im-ready button.ready-action {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 3px;
  min-height: 26px;
  padding: 0 7px;
  border: 1px solid transparent;
  border-radius: var(--wao-radius-control);
  color: var(--wao-ready-accent);
  font-size: var(--wao-font-caption);
  transition: background-color 0.16s ease, border-color 0.16s ease, opacity 0.16s ease;
}
.im-ready button.ready-action:not(:disabled) {
  font-weight: 500;
}
.im-ready button.ready-action:hover:not(:disabled) {
  background: var(--wao-ready-soft);
  border-color: var(--wao-ready-line);
}
.im-ready button.offline-checkin {
  color: var(--wao-offline-accent);
}
.im-ready button.offline-checkin:hover:not(:disabled) {
  background: var(--wao-offline-soft);
  border-color: var(--wao-offline-line);
}
.im-ready button.ready-checkin.is-locked-active:disabled {
  opacity: 0.88;
  cursor: default;
  font-weight: 600;
  color: var(--wao-ready-accent);
  background: var(--wao-ready-soft);
  border-color: var(--wao-ready-line);
}
.im-ready button.offline-checkin.is-locked-active:disabled {
  opacity: 0.88;
  cursor: default;
  font-weight: 600;
  color: var(--wao-offline-accent);
  background: var(--wao-offline-soft);
  border-color: var(--wao-offline-line);
}
.im-ready button.offline-checkin.is-unavailable:disabled {
  opacity: 0.82;
  cursor: not-allowed;
  color: var(--wao-text-3);
  background: transparent;
  border: 1px dashed var(--wao-line-control);
}
.ready-action-label {
  display: inline;
  letter-spacing: 0;
}
.ready-locked-icon {
  font-size: var(--wao-font-caption);
  line-height: 1;
}
@container water-heading (max-width: 440px) {
  .im-ready .ready-label-affix { display: none; }
}
@media (pointer: coarse) {
  .im-ready button.ready-action { min-height: 40px; }
}
@media (prefers-reduced-motion: reduce) {
  .im-ready button.ready-action { transition: none; }
}
</style>
