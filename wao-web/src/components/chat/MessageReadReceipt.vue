<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import WaoPopover from '@/components/ui/WaoPopover.vue'
import type { Participant } from '@/api/conversations'

const props = defineProps<{ people: Participant[]; sender: string; seq: number; roomId?: string }>()
const triggerRef = ref<HTMLButtonElement | null>(null)
const open = ref(false)

const recipients = computed(() =>
  props.people.filter((p) => p.memberId !== props.sender && p.joinedSeq < props.seq),
)

const status = computed(() => {
  const list = recipients.value
  let read = 0
  for (let i = 0; i < list.length; i++) {
    if (list[i]!.readSeq >= props.seq) read++
  }
  if (!read) return '未读'
  return read === list.length ? '全部已读' : '部分已读'
})

const groups = computed(() => {
  if (!open.value) return []
  const read: Participant[] = []
  const unread: Participant[] = []
  for (const p of recipients.value) {
    if (p.readSeq >= props.seq) read.push(p)
    else unread.push(p)
  }
  return [
    { label: '已读', people: read },
    { label: '未读', people: unread },
  ]
})

function toggle() {
  open.value = !open.value
}

function close() {
  open.value = false
}

watch(
  () => [props.roomId, props.seq, props.sender] as const,
  () => {
    open.value = false
  },
)

watch(
  () => recipients.value.length,
  (len) => {
    if (!len) open.value = false
  },
)

onBeforeUnmount(() => {
  open.value = false
})
</script>

<template>
  <button
    v-if="recipients.length"
    ref="triggerRef"
    type="button"
    class="im-receipt"
    :data-status="status"
    :aria-label="status + '，查看读回执'"
    :title="status + '，查看读回执'"
    :aria-expanded="open ? 'true' : 'false'"
    aria-haspopup="dialog"
    @click.stop="toggle"
  >
    <i
      :class="
        status === '全部已读'
          ? 'ri-checkbox-circle-line'
          : status === '部分已读'
            ? 'ri-contrast-2-line'
            : 'ri-checkbox-blank-circle-line'
      "
      aria-hidden="true"
    />
  </button>
  <WaoPopover
    v-if="open && triggerRef && recipients.length"
    :anchor="triggerRef"
    width="max-content"
    above
    @close="close"
  >
    <div class="im-receipt-members" aria-label="消息读回执">
      <section v-for="group in groups" :key="group.label">
        <strong>{{ group.people.length }} {{ group.label }}</strong>
        <div v-for="person in group.people" :key="person.memberId">{{ person.name }}</div>
      </section>
    </div>
  </WaoPopover>
</template>
