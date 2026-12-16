<script setup lang="ts">
import { computed, ref, watchEffect } from 'vue'
import CommentComposerBox from './CommentComposerBox.vue'
import CommentImageThumbnail from './CommentImageThumbnail.vue'
import WaoButton from '@/components/ui/WaoButton.vue'
import { useTaskCommentComposer } from '@/composables/taskCommentComposer'
import { useDataStore } from '@/stores/data'
import { useUiStore } from '@/stores/ui'
import { commentParts } from '@/utils/taskCommentContent'

const props = defineProps<{
  taskId: string
  subId?: string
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

defineExpose({ focus: () => compose.value?.focus({ preventScroll: true }) })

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
    <CommentComposerBox class="quick-compose-box" :busy="busy" :uploading="imageUploading" :pending="awaitingTaskSave" :empty="!draft.trim()" @image="chooseImage" @send="handleSend">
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
        rows="1"
        aria-label="快速评论"
        placeholder="留下评论…" title="Enter 发送，Shift + Enter 换行，@ 提及成员"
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
    </CommentComposerBox>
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
.quick-draft-images {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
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
</style>
