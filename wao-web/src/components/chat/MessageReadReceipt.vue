<script setup lang="ts">
import { computed } from 'vue'
import { Popover } from 'ant-design-vue'
import type { Participant } from '@/api/conversations'

const props = defineProps<{ people: Participant[]; sender: string; seq: number }>()
const recipients = computed(() =>
  props.people.filter((p) => p.memberId !== props.sender && p.joinedSeq < props.seq),
)
const groups = computed(() => [
  { label: '已读', people: recipients.value.filter((p) => p.readSeq >= props.seq) },
  { label: '未读', people: recipients.value.filter((p) => p.readSeq < props.seq) },
])
const status = computed(() => {
  const read = groups.value[0]!.people.length
  if (!read) return '未读'
  return read === recipients.value.length ? '全部已读' : '部分已读'
})
</script>

<template>
  <Popover v-if="recipients.length" :trigger="['click']" placement="topRight">
    <button
      class="im-receipt"
      :data-status="status"
      :aria-label="status + '，查看读回执'"
      :title="status + '，查看读回执'"
    >
      <i
        :class="
          status === '全部已读'
            ? 'ri-checkbox-circle-line'
            : status === '部分已读'
              ? 'ri-contrast-2-line'
              : 'ri-checkbox-blank-circle-line'
        "
      />
    </button>
    <template #content>
      <div class="im-receipt-members" aria-label="消息读回执">
        <section v-for="group in groups" :key="group.label">
          <strong>{{ group.people.length }} {{ group.label }}</strong>
          <div v-for="person in group.people" :key="person.memberId">{{ person.name }}</div>
        </section>
      </div>
    </template>
  </Popover>
</template>
