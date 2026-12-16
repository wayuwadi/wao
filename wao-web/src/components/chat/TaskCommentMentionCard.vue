<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from 'vue'
import { taskCommentPreview, type TaskCommentPreview } from '@/api/conversations'
import SettingsDialogShell from '@/components/ui/SettingsDialogShell.vue'
import ChatMessageCard from './ChatMessageCard.vue'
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
  <ChatMessageCard kind="comment" :title="mine ? '你在任务评论中提到了对方' : '在任务评论中提到了你'"
    action="查看评论" action-label="预览任务评论" @preview="load" />
  <SettingsDialogShell v-if="open" title="任务评论预览" icon="ri-chat-quote-line"
    width="520px" height="auto" appearance="compact" @close="close">
    <div class="comment-preview" :aria-busy="loading">
      <p v-if="loading" role="status">正在读取评论…</p>
      <p v-else-if="error" role="alert">{{ error }}</p>
      <template v-else-if="preview">
        <div class="task-heading">
          <h3>{{ preview.title }}</h3>
          <span v-if="preview.status">{{ preview.status }}</span>
        </div>
        <blockquote dir="auto">{{ excerpt || '暂无文字内容' }}</blockquote>
      </template>
    </div>
    <template #footer>
      <div class="preview-actions">
        <WaoButton @click="close">关闭</WaoButton>
        <WaoButton v-if="error" variant="primary" @click="load">重试</WaoButton>
        <WaoButton v-if="preview" variant="primary" @click="jump">跳转到原评论</WaoButton>
      </div>
    </template>
  </SettingsDialogShell>
</template>

<style scoped>
.comment-preview {
  padding: 0 var(--wao-space-3) var(--wao-space-3);
  overflow-wrap: anywhere;
}
.comment-preview :is(p, h3, blockquote) { margin: 0; }
.task-heading, .preview-actions {
  display: flex;
  align-items: center;
  gap: var(--wao-space-1);
}
.task-heading { align-items: baseline; }
.task-heading h3 { flex: 1; min-width: 0; font-size: var(--wao-font-body); }
.task-heading span {
  padding: 2px var(--wao-space-1);
  background: var(--wao-bg-sub);
  color: var(--wao-text-2);
  font-size: var(--wao-font-help);
  border-radius: var(--wao-radius-pill);
}
.comment-preview blockquote {
  margin-top: var(--wao-space-2);
  padding: var(--wao-space-2);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-sub);
  white-space: pre-wrap;
  user-select: text;
}
.preview-actions { justify-content: flex-end; flex-wrap: wrap; }
@media (max-width: 650px) {
  .comment-preview { padding-inline: var(--wao-space-2); }
}
</style>
