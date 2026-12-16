<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from 'vue'
import type { Participant, Room } from '@/api/conversations'
import { useWallClock } from '@/composables/now'
import { toast } from '@/composables/toast'
import { useWaterReminder, waterCooldownMs } from '@/stores/waterReminder'
import { useSessionStore } from '@/stores/session'
import { absoluteTime, clockTime } from '@/utils/time'

const props = defineProps<{ room: Room; peer: Participant; mine?: Participant }>()
const session = useSessionStore()
const member = session.userId
const account = session.account?.accountId
const water = useWaterReminder()
const reminder = computed(() => water.waterReminderStatus(props.room))
const saving = computed(() => water.isRecording(props.room))
const now = ref(new Date())
const lastDrink = computed(() => water.lastDrink(props.room, props.mine?.lastWaterAt))
const remaining = computed(() => Math.max(0, Math.min(waterCooldownMs, lastDrink.value + waterCooldownMs - now.value.getTime())))
const cooling = computed(() => remaining.value > 0)
const countdown = computed(() => {
  const seconds = Math.ceil(remaining.value / 1000)
  return Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0')
})
useWallClock(now, cooling)

let alive = true
onBeforeUnmount(() => { alive = false })
const active = () => alive && props.room.direct && member && member === session.userId &&
  account === session.account?.accountId && !session.recoveryRequired

function display(at?: number) {
  const date = new Date(at || 0)
  if (!at || !Number.isFinite(date.getTime())) return { text: '未记录', title: '尚未记录喝水' }
  const prefix = date.toDateString() === now.value.toDateString() ? '' : (date.getMonth() + 1) + '/' + date.getDate() + ' '
  return { text: prefix + clockTime(date), title: '上次喝水 ' + absoluteTime(date.toISOString()) }
}
const other = computed(() => display(props.peer.lastWaterAt))
const own = computed(() => display(lastDrink.value))

async function drink() {
  if (!active() || saving.value || cooling.value) return
  try {
    await water.drink(props.room, props.mine?.lastWaterAt)
  } catch {
    if (active()) toast('喝水时间未能确认，请刷新后重试', 'ri-error-warning-line', { tone: 'error' })
  }
}

</script>

<template>
  <div class="im-water" aria-label="本次私聊的喝水记录">
    <div class="water-person" :title="peer.name + ' · ' + other.title">
      <i class="ri-drop-line" aria-hidden="true" />
      <template v-if="peer.lastWaterAt != null">
        <span class="water-who">对方</span><span>{{ other.text }}</span>
      </template>
      <button type="button" class="water-action" :disabled="!!reminder" aria-label="提醒对方喝水"
        :title="'给' + peer.name + '发送喝水提醒'" @click="active() && water.remindWater(room)">{{ reminder || '提醒喝水' }}</button>
    </div>
    <div v-if="mine?.lastWaterAt != null" class="water-person" :title="'我 · ' + own.title">
      <i class="ri-drop-fill" aria-hidden="true" />
      <span class="water-who">我</span><span aria-live="polite">{{ own.text }}</span>
      <button type="button" class="water-action water-drink" :disabled="saving || cooling" aria-label="我喝水了"
        :aria-description="cooling ? countdown + ' 后可再次记录' : undefined"
        :title="cooling ? countdown + ' 后可再次记录喝水' : '记录喝水时间，并在本次私聊发送一条消息'" @click="drink">
        <span :class="{ 'water-reserve': cooling }">{{ saving ? '记录中…' : '我喝水了' }}</span>
        <span v-if="cooling" class="water-countdown" aria-hidden="true">
          <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2">
            <circle cx="8" cy="8" r="6" opacity=".2" />
            <circle cx="8" cy="8" r="6" pathLength="100" stroke-dasharray="100"
              :stroke-dashoffset="100 * (1 - remaining / waterCooldownMs)" transform="rotate(-90 8 8)" />
          </svg>{{ countdown }}
        </span>
      </button>
    </div>
  </div>
</template>

<style scoped>
.im-water, .water-person {
  display: flex;
  align-items: center;
  gap: 4px;
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
  font-variant-numeric: tabular-nums;
}
.im-water {
  flex: 1;
  justify-content: space-between;
  gap: var(--wao-space-2);
  white-space: nowrap;
}
.water-person i { font-size: var(--wao-font-body); color: var(--wao-primary-text); }
.im-water button.water-action {
  min-height: 32px;
  padding: 0 var(--wao-space-1);
  border-radius: var(--wao-radius-control);
  color: var(--wao-primary-text);
}
.im-water button.water-action:hover:not(:disabled) { background: var(--wao-primary-soft); }
.im-water .water-drink { position: relative; font-variant-numeric: tabular-nums; }
.water-reserve { visibility: hidden; }
.water-countdown {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 2px;
}
.water-countdown svg { width: 1.15em; height: 1.15em; }
.im-water .water-drink:has(.water-countdown) { opacity: 1; background: var(--wao-primary-soft); }
.water-who { display: none; }
@container water-heading (width < 880px) {
  .im-water { flex-basis: 100%; order: 1; }
  .im-water:not(:has(.water-person + .water-person)) { flex-basis: auto; flex-grow: 0; order: 0; }
  .water-who { display: inline; }
}
@container water-heading (max-width: 385px) {
  .im-water { gap: 2px; }
  .im-water:not(:has(.water-person + .water-person)) { flex-basis: 100%; order: 1; }
  .water-person { gap: 2px; }
  .water-person i { display: none; }
  .im-water button.water-action { padding: 0 3px; }
}
@media (pointer: coarse) {
  .im-water button.water-action { min-height: 40px; }
}
</style>
