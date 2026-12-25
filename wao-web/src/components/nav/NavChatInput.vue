<script setup lang="ts">
import { nextTick, ref, shallowRef, useId } from 'vue'
import type ChatRichEditor from '@/components/chat/ChatRichEditor.vue'
import ChatEmojiPicker from '@/components/chat/ChatEmojiPicker.vue'
import { prepareChatEmoji, type ChatEmoji } from '@/utils/chatEmoji'
import {
  applyOrderedListEditToTextarea,
  computeOrderedListBackspaceForText,
  computeOrderedListEnterForText,
} from '@/utils/orderedListContinue'

defineProps<{ roomId: string; label: string; historyScope: string }>()
const text = defineModel<string>({ default: '' })
const html = defineModel<string>('html')
const emit = defineEmits<{ send: []; composing: [active: boolean]; paste: [event: ClipboardEvent] }>()
const input = ref<HTMLTextAreaElement>()
const rich = ref<InstanceType<typeof ChatRichEditor>>()
const editorComponent = shallowRef<typeof ChatRichEditor>()
const picker = ref(false)
const pickerId = useId()
const loadingError = ref(false)
const container = ref<HTMLElement>()
const composing = ref(false)
let editorRequest: Promise<void> | undefined
function loadEditor() {
  return editorRequest ??= import('@/components/chat/ChatRichEditor.vue').then(module => {
    editorComponent.value = module.default
    loadingError.value = false
  }).catch(() => {
    editorRequest = undefined
    loadingError.value = true
  })
}
if (html.value != null) void loadEditor()
function focus() {
  if (rich.value) rich.value.focus()
  else input.value?.focus({ preventScroll: true })
}
function dismiss(returnFocus = false) {
  picker.value = false
  if (returnFocus) focus()
}
async function toggle() {
  if (picker.value) return dismiss(true)
  picker.value = true
  void prepareChatEmoji()
  void loadEditor()
  await nextTick()
  container.value?.querySelector<HTMLInputElement>('input[type="search"]')?.focus({ preventScroll: true })
  container.value?.querySelector('.im-emoji-picker')?.scrollIntoView?.({ block: 'nearest' })
}
async function insertEmoji(emoji: ChatEmoji) {
  await loadEditor()
  if (!picker.value || !editorComponent.value || !container.value) return
  if (input.value) {
    const { selectionStart, selectionEnd } = input.value
    html.value = ''
    await nextTick()
    rich.value?.selectPlainRange(selectionStart, selectionEnd)
  }
  picker.value = false
  rich.value?.insertEmoji(emoji)
}
function composition(active: boolean) {
  composing.value = active
  emit('composing', active)
}
function keydown(event: KeyboardEvent) {
  if (event.isComposing || event.keyCode === 229 || composing.value) return
  if (event.key === 'Escape' && picker.value) {
    event.preventDefault()
    event.stopPropagation()
    dismiss(true)
  } else if (event.key === 'Enter' && !event.shiftKey) {
    event.preventDefault()
    event.stopPropagation()
    emit('send')
  } else if (
    event.key === 'Enter' &&
    event.shiftKey &&
    !event.ctrlKey &&
    !event.metaKey &&
    !event.altKey &&
    !picker.value
  ) {
    const handled =
      html.value != null
        ? Boolean(rich.value?.handleOrderedListEnter())
        : Boolean(
            input.value &&
              (() => {
                const edit = computeOrderedListEnterForText(
                  input.value.value,
                  input.value.selectionStart ?? input.value.value.length,
                  input.value.selectionEnd ?? input.value.value.length,
                )
                if (!edit) return false
                text.value = applyOrderedListEditToTextarea(input.value, edit)
                return true
              })(),
          )
    if (handled) {
      event.preventDefault()
      event.stopPropagation()
    }
  } else if (
    event.key === 'Backspace' &&
    !event.shiftKey &&
    !event.ctrlKey &&
    !event.metaKey &&
    !event.altKey &&
    !picker.value
  ) {
    const handled =
      html.value != null
        ? Boolean(rich.value?.handleOrderedListBackspace())
        : Boolean(
            input.value &&
              (() => {
                const edit = computeOrderedListBackspaceForText(
                  input.value.value,
                  input.value.selectionStart ?? input.value.value.length,
                  input.value.selectionEnd ?? input.value.value.length,
                )
                if (!edit) return false
                text.value = applyOrderedListEditToTextarea(input.value, edit)
                return true
              })(),
          )
    if (handled) {
      event.preventDefault()
      event.stopPropagation()
    }
  }
}
defineExpose({ focus })
</script>

<template>
  <div ref="container">
    <div @keydown.capture="keydown" @compositionstart="composition(true)" @compositionend="composition(false)"
      @paste.capture="emit('paste', $event)">
      <div v-if="html != null" class="nav-chat-input rich" :data-reply-input="roomId">
        <component :is="editorComponent" v-if="editorComponent" ref="rich" :text="text" :html="html"
          :toolbar="false" :placeholder="label" @change="(body: string, formatted: string) => { text = body; html = formatted }" />
      </div>
      <textarea v-else ref="input" v-model="text" :data-reply-input="roomId" class="nav-chat-input" rows="2"
        :aria-label="label" :placeholder="label + '（Enter 发送，Shift+Enter 换行）'" />
    </div>
    <slot :toggle="toggle" :picker-id="pickerId" :expanded="picker" />
    <p v-if="loadingError" role="alert">表情编辑器加载失败，<button type="button" @click="loadEditor">重试</button></p>
    <ChatEmojiPicker v-if="picker" :id="pickerId" :history-scope="historyScope" @select="insertEmoji" @close="dismiss" />
  </div>
</template>

<style scoped>
.nav-chat-input {
  display: block;
  width: 100%;
  min-height: 54px;
  max-height: 120px;
  resize: vertical;
  padding: 6px 9px;
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-page);
  color: var(--wao-text);
  font-family: inherit;
  font-size: var(--wao-font-help);
  line-height: 1.5;
  outline: none;
}
.nav-chat-input:focus-within {
  border-color: var(--wao-primary);
  outline: 2px solid var(--wao-primary-soft);
  outline-offset: 0;
}
.nav-chat-input::placeholder {
  color: var(--wao-text-faint);
}

.rich { overflow: auto; }
.rich :deep(.tiptap) { min-height: 40px; outline: none; overflow-wrap: anywhere; }
.rich :deep(p) { margin: 0; }
:deep(.im-emoji-picker) {
  position: static;
  width: 100%;
  max-height: min(204px, 38dvh);
  margin-top: var(--wao-space-1);
  box-shadow: none;
  overscroll-behavior: contain;
}
:deep(.im-emoji-grid button) { border: 0; background: transparent; cursor: pointer; }
:deep(.im-emoji-grid button:hover) { background: var(--wao-bg-hover); }
:deep(.im-field) {
  width: 100%;
  padding: 6px var(--wao-space-1);
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-page);
  color: var(--wao-text);
  font: inherit;
}
</style>
