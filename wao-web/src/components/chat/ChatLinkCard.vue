<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useDataStore } from '@/stores/data'
import type { ChatCardLink } from '@/utils/chatCard'
import { webCardSummary } from '@/utils/chatWebCard'
import ChatMessageCard from './ChatMessageCard.vue'

const props = defineProps<{ link: ChatCardLink }>()
const emit = defineEmits<{ preview: [href: string, title: string] }>()
const data = useDataStore()
const summary = ref('')
const state = ref<'idle' | 'loading' | 'ready' | 'failed'>('idle')
const canPreview = computed(() => props.link.kind === 'web' &&
  (!window.waoOpenExternalLink || (props.link.preview && !!window.waoPreviewLinkHead)))
const previewLabel = computed(() => {
  if (!canPreview.value) return
  return { idle: '预览', loading: '读取中…', ready: '收起', failed: '重试' }[state.value]
})

let request = 0
function resetPreview() {
  request++
  state.value = 'idle'
  summary.value = ''
}
watch(() => props.link.href, resetPreview)

async function preview() {
  const { href, title } = props.link
  if (!window.waoPreviewLinkHead) return emit('preview', href, title)
  if (state.value === 'ready') return resetPreview()
  if (state.value === 'loading') return
  const current = ++request
  state.value = 'loading'
  summary.value = ''
  const head = await window.waoPreviewLinkHead(href).catch(() => null)
  if (current !== request) return
  const text = head && webCardSummary(head)
  summary.value = text || '暂时无法获取摘要，可以直接打开原网页。'
  state.value = text ? 'ready' : 'failed'
}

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
  <ChatMessageCard v-if="link.kind === 'web'" kind="web" :title="link.title" :link="link"
    :icon="link.icon" :context="link.host" :excerpt="summary" :preview-label="previewLabel"
    :preview-busy="state === 'loading'" action="打开" @preview="preview" />
  <ChatMessageCard v-else :kind="link.kind" :title="link.label || details?.title || link.title" :link="link"
    :fields="details?.fields" context="WAO" action="打开" />
</template>
