<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from 'vue'
import type { Participant, Room } from '@/api/conversations'
import { useWallClock } from '@/composables/now'
import { toast } from '@/composables/toast'
import { readyCooldownMs, useReadyStatus } from '@/stores/readyStatus'
import { useSessionStore } from '@/stores/session'
import { absoluteTime, clockTime } from '@/utils/time'

const props = defineProps<{ room: Room; peer: Participant; mine?: Participant }>()
const session = useSessionStore()
const member = session.userId
const account = session.account?.accountId
const ready = useReadyStatus()
const reminder = computed(() => ready.readyReminderStatus(props.room))
const saving = computed(() => ready.isRecording(props.room))
const now = ref(new Date())
const lastReadyAt = computed(() => ready.lastReady(props.room, props.mine?.lastReadyAt))
const remaining = computed(() =>
  Math.max(0, Math.min(readyCooldownMs, lastReadyAt.value + readyCooldownMs - now.value.getTime())),
)
const cooling = computed(() => remaining.value > 0)
const countdown = computed(() => {
  const seconds = Math.ceil(remaining.value / 1000)
  return Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0')
})
// 新服务端未打卡时下发 null；旧服务端缺省该字段为 undefined，避免误发 404 请求。
const supportsCheckIn = computed(
  () => props.mine !== undefined && props.mine.lastReadyAt !== undefined,
)
useWallClock(now, cooling)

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

function display(at?: number | null) {
  const date = new Date(at || 0)
  if (!at || !Number.isFinite(date.getTime())) return { text: '—', title: '尚未记录就位' }
  const prefix =
    date.toDateString() === now.value.toDateString()
      ? ''
      : date.getMonth() + 1 + '/' + date.getDate() + ' '
  return { text: prefix + clockTime(date), title: '上次就位 ' + absoluteTime(date.toISOString()) }
}
const other = computed(() => display(props.peer.lastReadyAt))
const own = computed(() => display(lastReadyAt.value))

async function checkIn() {
  if (!active() || saving.value || cooling.value) return
  try {
    await ready.checkIn(props.room, props.mine?.lastReadyAt)
  } catch {
    if (active()) toast('就位时间未能确认，请刷新后重试', 'ri-error-warning-line', { tone: 'error' })
  }
}
</script>

<template>
  <div class="im-ready" aria-label="本次私聊的就位记录">
    <div class="ready-person" :title="peer.name + ' · ' + other.title">
      <span class="ready-who"><i class="ri-rocket-2-line" aria-hidden="true" />对方</span>
      <span>{{ other.text }}</span>
      <button
        type="button"
        class="ready-action"
        :disabled="!!reminder"
        aria-label="提醒对方就位"
        :title="'给' + peer.name + '发送就位提醒'"
        @click="active() && ready.remindReady(room, peer.lastReadyAt)"
      >{{ reminder || '提醒就位' }}</button>
    </div>
    <div v-if="supportsCheckIn" class="ready-person" :title="'我 · ' + own.title">
      <span class="ready-who"><i class="ri-rocket-2-fill" aria-hidden="true" />我</span>
      <span aria-live="polite">{{ own.text }}</span>
      <button
        type="button"
        class="ready-action ready-checkin"
        :disabled="saving || cooling"
        aria-label="我就位了"
        :aria-description="cooling ? countdown + ' 后可再次记录' : undefined"
        :title="cooling ? countdown + ' 后可再次记录就位状态' : '记录就位时间，并在本次私聊发送一条就位消息'"
        @click="checkIn"
      >
        <span :class="{ 'ready-reserve': cooling }">{{ saving ? '记录中…' : '我就位了' }}</span>
        <span v-if="cooling" class="ready-countdown" aria-hidden="true">
          <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2">
            <circle cx="8" cy="8" r="6" opacity=".2" />
            <circle
              cx="8"
              cy="8"
              r="6"
              pathLength="100"
              stroke-dasharray="100"
              :stroke-dashoffset="100 * (1 - remaining / readyCooldownMs)"
              transform="rotate(-90 8 8)"
            />
          </svg>{{ countdown }}
        </span>
      </button>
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
.im-ready button.ready-action {
  min-height: 26px;
  padding: 0 var(--wao-space-1);
  border-radius: var(--wao-radius-control);
  color: var(--wao-ready-accent);
}
.im-ready button.ready-action:hover:not(:disabled) { background: var(--wao-ready-soft); }
.im-ready .ready-checkin { position: relative; font-variant-numeric: tabular-nums; }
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
.im-ready .ready-checkin:has(.ready-countdown) { opacity: 1; background: var(--wao-ready-soft); }
@media (pointer: coarse) {
  .im-ready button.ready-action { min-height: 40px; }
}
</style>
