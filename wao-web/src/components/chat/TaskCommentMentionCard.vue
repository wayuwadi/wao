<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from 'vue'
import { taskCommentPreview, type TaskCommentPreview } from '@/api/conversations'
import SettingsDialogShell from '@/components/ui/SettingsDialogShell.vue'
import WaoButton from '@/components/ui/WaoButton.vue'
import { commentParts } from '@/utils/taskCommentContent'

const props = defineProps<{ room: string; seq: number; mine: boolean }>()
const emit = defineEmits<{ open: [preview: TaskCommentPreview] }>()
const open = ref(false)
const loading = ref(false)
const preview = ref<TaskCommentPreview>()
const error = ref('')
let request: AbortController | undefined
const excerpt = computed(() => {
  const text = commentParts(preview.value?.text ?? '').map(part => part.image ? '[图片]' : part.text).join('')
  return text.length > 1200 ? text.slice(0, 1200) + '…' : text
})

async function load() {
  request?.abort()
  const current = new AbortController()
  request = current
  open.value = true
  loading.value = true
  preview.value = undefined
  error.value = ''
  try {
    const value = await taskCommentPreview(props.room, props.seq, current.signal)
    if (!current.signal.aborted) preview.value = value
  } catch (cause) {
    if (current.signal.aborted) return
    error.value = (cause as { status?: number })?.status === 404
      ? '评论已删除，或你已无法访问该任务。' : '暂时无法读取任务评论，请重试。'
  } finally {
    if (request === current) loading.value = false
  }
}
function close() {
  request?.abort()
  open.value = false
  preview.value = undefined
}
function jump() {
  if (!preview.value) return
  emit('open', preview.value)
  close()
}
onBeforeUnmount(close)
</script>

<template>
  <button class="im-task-mention" type="button" aria-haspopup="dialog" aria-label="预览任务评论" @click.stop="load">
    <i class="ri-at-line" aria-hidden="true" />
    <span>{{ mine ? '你在任务评论中提到了对方' : '在任务评论中提到了你' }}</span>
    <i class="ri-arrow-right-s-line" aria-hidden="true" />
  </button>
  <SettingsDialogShell v-if="open" title="任务评论预览" icon="ri-chat-quote-line"
    width="520px" height="auto" appearance="compact" @close="close">
    <p v-if="loading" role="status">正在读取任务评论…</p>
    <p v-else-if="error" role="alert">{{ error }}</p>
    <template v-else-if="preview">
      <h3 class="task-comment-preview-title">{{ preview.title }}</h3>
      <p class="task-comment-preview-state">{{ preview.status }}</p>
      <p class="task-comment-preview-text">{{ excerpt }}</p>
    </template>
    <template #footer>
      <WaoButton @click="close">关闭</WaoButton>
      <WaoButton v-if="error" @click="load">重试</WaoButton>
      <WaoButton v-if="preview" variant="primary" @click="jump">跳转到原评论</WaoButton>
    </template>
  </SettingsDialogShell>
</template>

<style scoped>
.im-task-mention {
  display: flex;
  align-items: center;
  text-align: start;
  gap: var(--wao-space-1);
  padding: 0;
  min-height: var(--wao-control-height);
}
.task-comment-preview-title {
  margin: 0;
  font-size: var(--wao-font-section);
  overflow-wrap: anywhere;
}
.task-comment-preview-state {
  color: var(--wao-text-3);
  margin: var(--wao-space-1) 0;
}
.task-comment-preview-text {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  max-height: 38vh;
  overflow: auto;
  margin: 0;
}
</style>
