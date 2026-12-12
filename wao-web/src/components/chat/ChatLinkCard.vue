<script setup lang="ts">
import { computed } from 'vue'
import { useDataStore } from '@/stores/data'
import type { ChatCardLink } from '@/utils/chatCard'
import ChatMessageCard from './ChatMessageCard.vue'

const props = defineProps<{ link: ChatCardLink }>()
const data = useDataStore()

// 只使用当前成员已加载的待办信息，链接本身不触发额外读取。
const details = computed(() => {
  const link = props.link
  if (link.kind === 'event') return { fields: [{ label: '日期', value: link.date }] }
  if (link.kind !== 'task') return
  const task = data.taskById(link.taskId)
  if (!task) return
  const sub = link.subId ? task.subs.find(item => item.id === link.subId) : undefined
  if (link.subId && !sub) return
  const status = sub ? (sub.done ? '已完成' : sub.status || '未完成') : task.status
  const due = sub ? sub.due : task.due
  const fields = [{ label: '当前状态', value: status }]
  if (due) fields.push({ label: '截止日期', value: due })
  return { title: sub ? sub.text : task.title, fields }
})
</script>

<template>
  <ChatMessageCard :kind="link.kind" :title="link.label || details?.title || link.title" :link="link"
    :fields="details?.fields" context="WAO" action="打开" />
</template>
