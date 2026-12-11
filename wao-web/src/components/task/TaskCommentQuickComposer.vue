<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watchEffect } from 'vue'
import CommentImageThumbnail from './CommentImageThumbnail.vue'
import WaoButton from '@/components/ui/WaoButton.vue'
import { useTaskCommentComposer } from '@/composables/taskCommentComposer'
import { useDataStore } from '@/stores/data'
import { useUiStore } from '@/stores/ui'
import { commentParts } from '@/utils/taskCommentContent'

const props = defineProps<{
  taskId: string
  subId?: string
  autoFocus?: boolean
}>()

const emit = defineEmits<{
  'active-change': [active: boolean]
  'pending-change': [pending: boolean]
  'preview-image': [src: string]
  'open-detail': []
  sent: []
}>()

const data = useDataStore()
const ui = useUiStore()
const {
  draft,
  busy,
  imageUploading,
  awaitingTaskSave,
  hasTaskSaveError,
  errorMessage,
  compose,
  mentionPeople,
  chooseMention,
  findMention,
  dismissMention,
  chooseImage,
  pasteImage,
  send,
  retryTask,
} = useTaskCommentComposer(props.taskId, props.subId)

const focused = ref(false)
const imageInput = ref<HTMLInputElement | null>(null)
const draftImages = computed(() =>
  commentParts(draft.value).flatMap(part => (part.image ? [part.image] : [])),
)

watchEffect(() => {
  const pending = busy.value || imageUploading.value || awaitingTaskSave.value
  emit('pending-change', pending)
  emit(
    'active-change',
    focused.value ||
      pending ||
      !!draft.value.trim() ||
      hasTaskSaveError.value ||
      !!errorMessage.value,
  )
})

onMounted(() => {
  if (props.autoFocus) {
    void nextTick(() => compose.value?.focus({ preventScroll: true }))
  }
})

async function handleSend() {
  if (await send()) {
    emit('sent')
  }
}

function handleKeydown(event: KeyboardEvent) {
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
    event.preventDefault()
    if (mentionPeople.value[0]) void chooseMention(mentionPeople.value[0].name)
    else void handleSend()
  }
}

function handleEsc(event: KeyboardEvent) {
  if (mentionPeople.value.length) {
    event.stopPropagation()
    dismissMention()
  }
}

function openProblemDetail() {
  ui.openTask(props.taskId, props.subId)
  emit('open-detail')
}
</script>

<template>
  <div class="quick-composer" @click.stop>
    <div class="quick-compose-box">
      <div v-if="mentionPeople.length" class="quick-mentions" aria-label="提及成员">
        <button
          v-for="person in mentionPeople"
          :key="person.id"
          type="button"
          @mousedown.prevent
          @click="chooseMention(person.name)"
        >
          @{{ person.name }}
        </button>
      </div>
      <textarea
        ref="compose"
        v-model="draft"
        rows="2"
        aria-label="快速评论"
        placeholder="快速写条评论… Enter 发送，@提及"
        :disabled="busy || imageUploading || awaitingTaskSave"
        @focus="focused = true"
        @blur="focused = false"
        @input="findMention"
        @click="findMention"
        @keydown="handleKeydown"
        @keydown.esc="handleEsc"
        @paste="pasteImage"
      />
      <div v-if="draftImages.length" class="quick-draft-images" aria-label="评论图片预览">
        <CommentImageThumbnail
          v-for="(src, index) in draftImages"
          :key="index"
          :src="src"
          @preview="emit('preview-image', $event)"
        />
      </div>
      <div class="quick-compose-bar">
        <input ref="imageInput" type="file" accept="image/*" hidden @change="chooseImage" />
        <button
          type="button"
          class="quick-image-button"
          aria-label="添加评论图片"
          title="添加评论图片"
          :disabled="busy || imageUploading || awaitingTaskSave"
          @click="imageInput?.click()"
        >
          <i :class="imageUploading ? 'ri-loader-4-line spin' : 'ri-image-add-line'" aria-hidden="true" />
        </button>
        <span class="quick-compose-hint">Shift+Enter 换行</span>
        <WaoButton
          class="quick-send-button"
          variant="primary"
          aria-label="发送评论"
          :loading="busy"
          :disabled="!draft.trim() || imageUploading || awaitingTaskSave"
          @click="handleSend"
        >
          {{ busy ? '发送中' : '发送' }}
        </WaoButton>
      </div>
    </div>
    <p v-if="errorMessage" class="quick-error" role="alert">{{ errorMessage }}</p>
    <div v-if="hasTaskSaveError" class="quick-retry">
      <WaoButton
        class="quick-retry-button"
        variant="ghost"
        :disabled="busy"
        @click="data.taskConflicts[taskId] ? openProblemDetail() : retryTask()"
      >
        {{ data.taskConflicts[taskId] ? '查看保存问题' : '重试保存任务' }}
      </WaoButton>
    </div>
  </div>
</template>

<style scoped>
.quick-composer {
  margin-top: var(--wao-space-2);
  padding-top: var(--wao-space-2);
  border-top: 1px solid var(--wao-line);
}
.quick-compose-box {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 6px 8px;
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-card);
}
.quick-compose-box:focus-within {
  border-color: var(--wao-primary);
}
.quick-mentions {
  position: absolute;
  z-index: 3;
  bottom: 100%;
  left: 0;
  display: grid;
  max-height: 11rem;
  min-width: 140px;
  overflow: auto;
  background: var(--wao-bg-card);
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-control);
  box-shadow: var(--wao-shadow-pop-2);
}
.quick-mentions button {
  padding: 6px 10px;
  border: 0;
  background: transparent;
  color: var(--wao-text);
  text-align: left;
  cursor: pointer;
}
.quick-mentions button:hover,
.quick-mentions button:focus-visible {
  background: var(--wao-primary-soft);
}
.quick-compose-box textarea {
  box-sizing: border-box;
  width: 100%;
  min-width: 0;
  min-height: 44px;
  max-height: 120px;
  padding: 2px 0;
  border: 0;
  resize: vertical;
  background: transparent;
  color: var(--wao-text);
  font: 400 var(--wao-font-body)/1.5 var(--wao-font);
  outline: none;
}
.quick-draft-images {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}
.quick-compose-bar {
  display: flex;
  align-items: center;
  gap: 6px;
}
.quick-image-button {
  display: inline-grid;
  place-items: center;
  width: 28px;
  height: 28px;
  padding: 0;
  border: 0;
  border-radius: var(--wao-radius-control);
  background: transparent;
  color: var(--wao-text-3);
  font-size: var(--wao-font-section);
  cursor: pointer;
}
.quick-image-button:hover:not(:disabled),
.quick-image-button:focus-visible {
  background: var(--wao-bg-hover);
  color: var(--wao-primary-text);
}
.quick-image-button:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
.quick-compose-hint {
  color: var(--wao-text-weak);
  font-size: var(--wao-font-caption);
  margin-right: auto;
  user-select: none;
}
.quick-send-button {
  min-height: 28px;
  padding: 2px 12px;
  font-size: var(--wao-font-caption);
}
.quick-error {
  margin: 4px 0 0;
  color: var(--wao-danger-strong);
  font-size: var(--wao-font-caption);
}
.quick-retry {
  margin-top: 2px;
}
.quick-retry-button {
  min-height: 28px;
  padding: 2px 8px;
  font-size: var(--wao-font-caption);
}
@media (max-width: 760px) {
  .quick-compose-box textarea {
    font-size: var(--wao-font-card-title);
  }
}
@media (pointer: coarse) {
  .quick-image-button,
  .quick-send-button {
    min-height: 36px;
  }
}
</style>
