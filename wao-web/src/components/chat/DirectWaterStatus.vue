<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from 'vue'
import { recordWater, type Participant, type Room } from '@/api/conversations'
import { useWallClock } from '@/composables/now'
import { toast } from '@/composables/toast'
import { useConversationOutbox } from '@/stores/conversationOutbox'
import { useConversations } from '@/stores/conversations'
import { useSessionStore } from '@/stores/session'
import { absoluteTime, clockTime } from '@/utils/time'

const props = defineProps<{ room: Room; peer: Participant; mine?: Participant }>()
const session = useSessionStore()
const member = session.userId
const account = session.account?.accountId
const store = useConversations()
const outbox = useConversationOutbox()
const saving = ref(false)
const reminder = ref('')
const reminderLabel = computed(() => {
  if (!reminder.value) return '提醒喝水'
  const entry = outbox.entries.find(item => item.draft.nonce === reminder.value)
  if (entry?.status === 'failed') return '发送失败'
  return entry && !entry.seq ? '发送中…' : '已提醒'
})
const confirmed = ref(0)
const now = ref(new Date())
useWallClock(now)

let alive = true
let cooldown: ReturnType<typeof setTimeout> | undefined
onBeforeUnmount(() => {
  alive = false
  clearTimeout(cooldown)
})
const active = () => alive && props.room.direct && member && member === session.userId &&
  account === session.account?.accountId && !session.recoveryRequired

function display(at?: number) {
  const date = new Date(at || 0)
  if (!at || !Number.isFinite(date.getTime())) return { text: '未记录', title: '尚未记录喝水' }
  const prefix = date.toDateString() === now.value.toDateString() ? '' : (date.getMonth() + 1) + '/' + date.getDate() + ' '
  return { text: prefix + clockTime(date), title: '上次喝水 ' + absoluteTime(date.toISOString()) }
}
const other = computed(() => display(props.peer.lastWaterAt))
const own = computed(() => display(Math.max(confirmed.value, props.mine?.lastWaterAt || 0)))

async function drink() {
  if (!active() || saving.value) return
  saving.value = true
  try {
    const at = await recordWater(props.room.id, member)
    if (!active()) return
    if (!Number.isSafeInteger(at) || at <= 0) throw new Error()
    confirmed.value = at
    toast('已记录喝水时间，对方可见', 'ri-water-flash-line')
    void store.refresh()
  } catch {
    if (active()) toast('喝水时间未能确认，请刷新后重试', 'ri-error-warning-line', { tone: 'error' })
  } finally {
    saving.value = false
  }
}

function remind() {
  if (!active() || reminder.value) return
  // 单独入队，不借用输入框的草稿、附件、回复或发送标识。
  reminder.value = crypto.randomUUID()
  outbox.enqueue(props.room, {
    nonce: reminder.value,
    body: '[喝水]记得喝水呀～',
    richBody: '<p><span data-chat-emoji="WAO_WATER" aria-label="喝水">[喝水]</span>记得喝水呀～</p>',
  }, undefined, 'send')
  cooldown = setTimeout(() => { reminder.value = '' }, 10_000)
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
        :title="'给' + peer.name + '发送喝水提醒'" @click="remind">{{ reminderLabel }}</button>
    </div>
    <div v-if="mine?.lastWaterAt != null" class="water-person" :title="'我 · ' + own.title">
      <i class="ri-drop-fill" aria-hidden="true" />
      <span class="water-who">我</span><span aria-live="polite">{{ own.text }}</span>
      <button type="button" class="water-action" :disabled="saving" aria-label="我喝水了"
        title="记录现在的喝水时间，仅此私聊可见" @click="drink">{{ saving ? '记录中…' : '我喝水了' }}</button>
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
.water-who { display: none; }
@container water-heading (width < 1110px) {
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
