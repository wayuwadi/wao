<script setup lang="ts">
import { computed, nextTick, onMounted, ref, useId, watch } from 'vue'
import WaoButton from '@/components/ui/WaoButton.vue'
import { draftAttachmentKeys, orderedDraftImageIds } from '@/utils/chatMessageSegments'
import { chatImageAccept, prepareChatImages, takeChatFiles } from '@/utils/chatImage'
import type { ChatEmoji } from '@/utils/chatEmoji'
import ChatEmojiPicker from './ChatEmojiPicker.vue'
import ChatRichEditor from './ChatRichEditor.vue'
import ChatDraftMediaStrip, { type DraftMediaItem } from './ChatDraftMediaStrip.vue'

const DRAG_MIME = 'application/x-wao-draft-media-id'

const props = defineProps<{
  text: string
  html?: string
  saving: boolean
  canSave: boolean
  error: string
  emojiHistoryScope: string
  images: Map<string, File>
  existingCount: number
  savedImageUrl: (index: number) => string
  savedImageName?: (index: number) => string
  imageOrder?: string[]
}>()
const emit = defineEmits<{
  change: [text: string, html?: string]
  addImage: [key: string, file: File]
  reorderImages: [order: string[]]
  previewImage: [id: string]
  invalid: [reason: string]
  cancel: []
  save: []
}>()
const picker = ref<HTMLInputElement>()
const textInput = ref<HTMLTextAreaElement>()
const richInput = ref<InstanceType<typeof ChatRichEditor>>()
const isRich = ref(props.html !== undefined)
const formatsOpen = ref(false)
const emojiOpen = ref(false)
const emojiId = useId()
const hoveredImageId = ref<string | null>(null)
const chipVersion = ref(0)

// 维持有序的当前图片 ID 列表（同时容纳已保存原图 saved:<idx> 与新增草稿图 <key>）
const activeIds = computed(() => orderedDraftImageIds(props.html))
const orderedIds = computed(() => {
  const present = new Set(activeIds.value)
  const custom = (props.imageOrder ?? []).filter((id) => present.has(id))
  const seen = new Set(custom)
  for (const id of activeIds.value) {
    if (!seen.has(id)) {
      seen.add(id)
      custom.push(id)
    }
  }
  return custom
})

const mediaItems = computed<DraftMediaItem[]>(() =>
  orderedIds.value.map((id, i) => {
    if (id.startsWith('saved:')) {
      const idx = Number(id.slice(6))
      return {
        id,
        src: props.savedImageUrl(idx),
        name: props.savedImageName?.(idx) || `图片 ${i + 1}`,
        number: i + 1,
      }
    }
    const file = props.images.get(id)
    return {
      id,
      file,
      name: file?.name || `图片 ${i + 1}`,
      number: i + 1,
    }
  }),
)

const numberById = computed(() => new Map(mediaItems.value.map((item) => [item.id, item.number])))

watch(orderedIds, () => {
  chipVersion.value++
})

function getImageNumber(refInfo: { key?: string; index?: number | null }) {
  const id = refInfo.index != null ? `saved:${refInfo.index}` : refInfo.key || ''
  return id ? numberById.value.get(id) : undefined
}

function focusEditor(atEnd = false) {
  if (isRich.value) richInput.value?.focus(atEnd ? 'end' : undefined)
  else if (textInput.value) {
    textInput.value.focus({ preventScroll: true })
    if (atEnd) {
      textInput.value.setSelectionRange(props.text.length, props.text.length)
      textInput.value.scrollTop = textInput.value.scrollHeight
    }
  }
}

async function toggleFormats() {
  formatsOpen.value = !formatsOpen.value
  await enableRich()
}

async function enableRich() {
  if (!isRich.value) {
    const from = textInput.value?.selectionStart ?? props.text.length
    const to = textInput.value?.selectionEnd ?? from
    isRich.value = true
    await nextTick()
    richInput.value?.focus()
    richInput.value?.selectPlainRange(from, to)
  }
}

async function addImages(files: File[]) {
  if (!files.length || props.saving) return
  const current = [...draftAttachmentKeys(props.html || '')].reduce(
    (size, key) => size + (props.images.get(key)?.size || 0),
    0,
  )
  const result = prepareChatImages(files, props.existingCount, current)
  if (!result.images) return emit('invalid', result.error)
  await enableRich()
  if (!richInput.value) return
  result.images.forEach((file) => {
    const key = crypto.randomUUID()
    emit('addImage', key, file)
    richInput.value?.insertImage(key, file.name)
  })
}

function canDuplicateImage(originalKey: string, newKey: string): boolean {
  if (props.saving || props.existingCount >= 20) return false
  const file = props.images.get(originalKey)
  if (!file) return false
  const currentBytes = [...draftAttachmentKeys(props.html || '')].reduce(
    (size, key) => size + (props.images.get(key)?.size || 0),
    0,
  )
  if (currentBytes + file.size > 60 * 1024 * 1024) return false
  emit('addImage', newKey, file)
  return true
}

function removeMediaItem(id: string) {
  if (props.saving) return
  if (id.startsWith('saved:')) {
    const idx = Number(id.slice(6))
    if (Number.isInteger(idx)) richInput.value?.removeSavedImage(idx)
  } else {
    richInput.value?.removeImage(id)
  }
}

function reorderMediaItem(fromId: string, toId: string, position: 'before' | 'after') {
  const list = [...orderedIds.value]
  const fromIdx = list.indexOf(fromId)
  if (fromIdx < 0) return
  list.splice(fromIdx, 1)
  const targetIdx = list.indexOf(toId)
  if (targetIdx < 0) return
  list.splice(position === 'after' ? targetIdx + 1 : targetIdx, 0, fromId)
  emit('reorderImages', list)
  chipVersion.value++
}

function chooseImages() {
  if (!picker.value) return
  void addImages(Array.from(picker.value.files ?? []))
  picker.value.value = ''
}

function transferImages(event: ClipboardEvent | DragEvent) {
  if ('dataTransfer' in event && Array.from(event.dataTransfer?.types ?? []).includes(DRAG_MIME)) {
    return
  }
  void addImages(takeChatFiles(event))
}

async function insertEmoji(emoji: ChatEmoji) {
  emojiOpen.value = false
  await enableRich()
  richInput.value?.insertEmoji(emoji)
}

function dismissEmoji(returnFocus = false) {
  emojiOpen.value = false
  if (returnFocus) focusEditor()
}

function handleKeys(event: KeyboardEvent) {
  if (event.isComposing || event.keyCode === 229) return
  if (event.key === 'Escape') {
    event.preventDefault()
    event.stopPropagation()
    if (emojiOpen.value) dismissEmoji(true)
    else if (!props.saving) emit('cancel')
  } else if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
    event.preventDefault()
    event.stopPropagation()
    if (props.canSave && !props.saving) emit('save')
  }
}
onMounted(() => focusEditor(true))
</script>

<template>
  <section
    class="im-inline-editor"
    aria-label="编辑消息"
    :aria-busy="saving"
    @keydown="handleKeys"
    @paste.capture="transferImages"
    @dragover.prevent
    @drop.capture="transferImages"
  >
    <div class="im-inline-editor-content" :inert="saving">
      <ChatDraftMediaStrip
        v-if="mediaItems.length"
        :items="mediaItems"
        :hovered-id="hoveredImageId"
        :can-add="existingCount < 20"
        :disabled="saving"
        @remove="removeMediaItem"
        @preview="emit('previewImage', $event)"
        @reorder="reorderMediaItem"
        @hover="hoveredImageId = $event"
        @add="picker?.click()"
      />
      <ChatRichEditor
        v-if="isRich"
        ref="richInput"
        :text="text"
        :html="html || ''"
        :resolve-image="(key) => images.get(key)"
        :get-image-number="getImageNumber"
        :can-duplicate-image="canDuplicateImage"
        :highlighted-image-id="hoveredImageId"
        :image-version="chipVersion"
        :toolbar="formatsOpen"
        :readonly="saving"
        :saved-image-url="savedImageUrl"
        placeholder="编辑消息正文"
        @change="(body, richBody) => emit('change', body, richBody)"
        @preview-image="emit('previewImage', $event)"
        @hover-image="hoveredImageId = $event"
      />
      <div v-else class="im-inline-edit-text" :data-value="text">
        <textarea
          ref="textInput"
          :value="text"
          :readonly="saving"
          aria-label="编辑消息正文"
          rows="3"
          maxlength="12000"
          @input="emit('change', ($event.target as HTMLTextAreaElement).value)"
        />
      </div>
    </div>
    <p v-if="error" class="im-inline-edit-error" role="alert">{{ error }}</p>
    <div class="im-inline-edit-footer">
      <div class="im-inline-edit-tools">
        <button
          type="button"
          class="im-icon"
          title="文本格式"
          aria-label="编辑消息格式"
          :aria-pressed="formatsOpen"
          :disabled="saving"
          @mousedown.prevent
          @click="toggleFormats"
        >
          <i class="ri-font-size" aria-hidden="true" />
        </button>
        <button
          type="button"
          class="im-icon"
          title="表情"
          aria-label="编辑消息表情"
          :aria-controls="emojiId"
          :aria-expanded="emojiOpen"
          :disabled="saving"
          @mousedown.prevent
          @click="emojiOpen = !emojiOpen"
        >
          <i class="ri-emotion-happy-line" aria-hidden="true" />
        </button>
        <input ref="picker" type="file" hidden multiple :accept="chatImageAccept" @change="chooseImages" />
        <button
          type="button"
          class="im-icon"
          title="添加图片（也可粘贴或拖入）"
          aria-label="添加图片"
          :disabled="saving"
          @mousedown.prevent
          @click="picker?.click()"
        >
          <i class="ri-image-line" aria-hidden="true" />
        </button>
      </div>
      <ChatEmojiPicker
        v-if="emojiOpen && !saving"
        :id="emojiId"
        :history-scope="emojiHistoryScope"
        @select="insertEmoji"
        @close="dismissEmoji"
      />
      <div class="im-inline-edit-actions">
        <WaoButton :disabled="saving" @click="emit('cancel')">取消</WaoButton>
        <WaoButton variant="primary" :loading="saving" :disabled="!canSave" @click="emit('save')">
          {{ saving ? '保存中' : '保存' }}
        </WaoButton>
      </div>
    </div>
  </section>
</template>
