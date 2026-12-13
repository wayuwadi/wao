<script setup lang="ts">
import { nextTick, onMounted, ref, useId } from 'vue'
import WaoButton from '@/components/ui/WaoButton.vue'
import { draftAttachmentKeys } from '@/utils/chatMessageSegments'
import { chatImageType } from '@/utils/chatImage'
import type { ChatEmoji } from '@/utils/chatEmoji'
import ChatEmojiPicker from './ChatEmojiPicker.vue'
import ChatRichEditor from './ChatRichEditor.vue'

const props = defineProps<{
  text: string
  html?: string
  saving: boolean
  canSave: boolean
  error: string
  emojiHistoryScope: string
  images: Map<string, File>
  missingOriginals: number[]
  existingCount: number
  savedImageUrl: (index: number) => string
}>()
const emit = defineEmits<{
  change: [text: string, html?: string]
  addImage: [key: string, file: File]
  invalid: [reason: string]
  cancel: []
  save: []
}>()
const picker = ref<HTMLInputElement>()
const textInput = ref<HTMLTextAreaElement>()
const richInput = ref<InstanceType<typeof ChatRichEditor>>()
const isRich = ref(!!props.html)
const formatsOpen = ref(false)
const emojiOpen = ref(false)
const emojiId = useId()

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
  const types = files.map(file => chatImageType(file.name, file.type) || '')
  if (types.some(type => !['image/png', 'image/jpeg', 'image/gif', 'image/webp'].includes(type)))
    return emit('invalid', '请选择 PNG、JPEG、GIF 或 WebP 图片。')
  if (files.some(file => !file.size || file.size > 20 * 1024 * 1024))
    return emit('invalid', '图片须非空且不超过 20 MB。')
  if (props.existingCount + files.length > 20)
    return emit('invalid', '单条消息最多添加 20 个附件。')
  const current = [...draftAttachmentKeys(props.html || '')].reduce((size, key) => size + (props.images.get(key)?.size || 0), 0)
  const total = files.reduce((size, file) => size + file.size, current)
  if (total > 60 * 1024 * 1024) return emit('invalid', '单条消息附件总大小不能超过 60 MB。')
  await enableRich()
  if (!richInput.value) return
  files.forEach((source, i) => {
    const key = crypto.randomUUID()
    const file = types[i] === source.type ? source : new File([source], source.name, { type: types[i] })
    emit('addImage', key, file)
    richInput.value?.insertImage(key, file.name)
  })
}
function chooseImages() {
  if (!picker.value) return
  void addImages(Array.from(picker.value.files ?? []))
  picker.value.value = ''
}
function transferImages(event: ClipboardEvent | DragEvent) {
  const data = 'clipboardData' in event ? event.clipboardData : event.dataTransfer
  if (!data) return
  const files = Array.from(data.files ?? [])
  if (!files.length) for (const item of Array.from(data.items ?? [])) {
    const file = item.kind === 'file' && item.getAsFile()
    if (file) files.push(file)
  }
  if (!files.length) return
  event.preventDefault()
  event.stopPropagation()
  void addImages(files)
}
async function restoreImages() {
  await enableRich()
  richInput.value?.restoreImages(props.missingOriginals)
}

async function insertEmoji(emoji: ChatEmoji) {
  emojiOpen.value = false
  if (isRich.value) {
    richInput.value?.insertEmoji(emoji)
  } else if (textInput.value) {
    const input = textInput.value
    const { selectionStart, selectionEnd } = input
    const token = '[' + emoji.label + ']'
    emit('change', props.text.slice(0, selectionStart) + token + props.text.slice(selectionEnd))
    await nextTick()
    input.focus({ preventScroll: true })
    input.setSelectionRange(selectionStart + token.length, selectionStart + token.length)
  }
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
  <section class="im-inline-editor" aria-label="编辑消息" :aria-busy="saving" @keydown="handleKeys"
    @paste.capture="transferImages" @dragover.prevent @drop.capture="transferImages">
    <div class="im-inline-editor-content" :inert="saving">
      <ChatRichEditor v-if="isRich" ref="richInput" :text="text" :html="html || ''"
        :resolve-image="key => images.get(key)" :toolbar="formatsOpen" :readonly="saving" :saved-image-url="savedImageUrl" placeholder="编辑消息正文"
        @change="(body, richBody) => emit('change', body, richBody)" />
      <div v-else class="im-inline-edit-text" :data-value="text">
        <textarea ref="textInput" :value="text" :readonly="saving" aria-label="编辑消息正文" rows="3" maxlength="12000"
          @input="emit('change', ($event.target as HTMLTextAreaElement).value)" />
      </div>
    </div>
    <p v-if="missingOriginals.length" class="im-inline-edit-error" role="alert">
      编辑时需保留原图。<WaoButton :disabled="saving" @click="restoreImages">补回原图（{{ missingOriginals.length }}）</WaoButton>
    </p>
    <p v-if="error" class="im-inline-edit-error" role="alert">{{ error }}</p>
    <div class="im-inline-edit-footer">
      <div class="im-inline-edit-tools">
        <button type="button" class="im-icon" title="文本格式" aria-label="编辑消息格式" :aria-pressed="formatsOpen"
          :disabled="saving" @mousedown.prevent @click="toggleFormats"><i class="ri-font-size" aria-hidden="true" /></button>
        <button type="button" class="im-icon" title="表情" aria-label="编辑消息表情" :aria-controls="emojiId"
          :aria-expanded="emojiOpen" :disabled="saving" @mousedown.prevent @click="emojiOpen = !emojiOpen">
          <i class="ri-emotion-happy-line" aria-hidden="true" />
        </button>
        <input ref="picker" type="file" hidden multiple accept="image/png,image/jpeg,image/gif,image/webp" @change="chooseImages" />
        <button type="button" class="im-icon" title="添加图片（也可粘贴或拖入）" aria-label="添加图片"
          :disabled="saving" @mousedown.prevent @click="picker?.click()"><i class="ri-image-line" aria-hidden="true" /></button>
      </div>
      <ChatEmojiPicker v-if="emojiOpen && !saving" :id="emojiId" :history-scope="emojiHistoryScope"
        @select="insertEmoji" @close="dismissEmoji" />
      <div class="im-inline-edit-actions">
        <WaoButton :disabled="saving" @click="emit('cancel')">取消</WaoButton>
        <WaoButton variant="primary" :loading="saving" :disabled="!canSave" @click="emit('save')">
          {{ saving ? '保存中' : '保存' }}
        </WaoButton>
      </div>
    </div>
  </section>
</template>
