<script setup lang="ts">
import { nextTick, ref, watch } from 'vue'
import type { ChatSlashCommandItem } from '@/utils/chatSlashCommands'

const props = defineProps<{
  id: string
  items: ChatSlashCommandItem[]
  activeIndex: number
  query: string
  captureMode: 'todo' | 'note' | null
  captureValue: string
  captureBusy: boolean
  captureError: string
}>()

const emit = defineEmits<{
  select: [item: ChatSlashCommandItem]
  hover: [index: number]
  close: []
  'update:captureValue': [value: string]
  submitCapture: []
  cancelCapture: []
}>()

const captureInputRef = ref<HTMLInputElement | HTMLTextAreaElement | null>(null)
const COMPOSITION_ENTER_GUARD_MS = 100
let captureImeComposing = false
let captureLastCompositionEndAt = 0

watch(
  () => props.captureMode,
  (mode) => {
    captureImeComposing = false
    captureLastCompositionEndAt = 0
    if (mode) {
      void nextTick(() => {
        captureInputRef.value?.focus()
      })
    }
  },
)

function onCaptureCompositionStart() {
  captureImeComposing = true
}

function onCaptureCompositionEnd() {
  captureImeComposing = false
  captureLastCompositionEndAt = Date.now()
}

function onCaptureInput(event: Event) {
  const target = event.target as HTMLInputElement | HTMLTextAreaElement
  emit('update:captureValue', target.value)
}

function onCaptureKeydown(event: KeyboardEvent) {
  const isEnterKey = event.key === 'Enter' || event.keyCode === 13
  if (event.isComposing || event.keyCode === 229 || captureImeComposing) return
  if (
    isEnterKey &&
    captureLastCompositionEndAt > 0 &&
    Date.now() - captureLastCompositionEndAt < COMPOSITION_ENTER_GUARD_MS
  ) {
    event.preventDefault()
    event.stopPropagation()
    return
  }
  if (event.key === 'Escape') {
    event.preventDefault()
    event.stopPropagation()
    emit('cancelCapture')
    return
  }
  if (isEnterKey && !event.shiftKey) {
    event.preventDefault()
    event.stopPropagation()
    if (!props.captureBusy && props.captureValue.trim()) {
      emit('submitCapture')
    }
  }
}
</script>

<template>
  <div
    class="im-slash-menu"
    :class="{ 'is-capture': Boolean(captureMode) }"
    role="region"
    :aria-label="captureMode === 'todo' ? '速建待办' : captureMode === 'note' ? '速记小记' : '斜杠命令面板'"
  >
    <template v-if="captureMode">
      <div class="im-slash-head">
        <span class="im-slash-head-title">
          <i
            :class="captureMode === 'todo' ? 'ri-checkbox-circle-line' : 'ri-sticky-note-line'"
            aria-hidden="true"
          />
          <span>{{ captureMode === 'todo' ? '速建待办 · 收集箱' : '速记个人小记' }}</span>
        </span>
        <button
          type="button"
          class="im-slash-dismiss"
          aria-label="取消"
          title="取消 (Esc)"
          :disabled="captureBusy"
          @click="emit('cancelCapture')"
        >
          <i class="ri-close-line" aria-hidden="true" />
        </button>
      </div>
      <div class="im-slash-capture-body">
        <input
          v-if="captureMode === 'todo'"
          ref="captureInputRef"
          type="text"
          class="im-slash-capture-input"
          :value="captureValue"
          :disabled="captureBusy"
          maxlength="200"
          placeholder="输入待办标题，回车直接存入收集箱..."
          aria-label="待办标题"
          @input="onCaptureInput"
          @compositionstart="onCaptureCompositionStart"
          @compositionend="onCaptureCompositionEnd"
          @keydown="onCaptureKeydown"
        />
        <textarea
          v-else
          ref="captureInputRef"
          class="im-slash-capture-textarea"
          :value="captureValue"
          :disabled="captureBusy"
          rows="2"
          maxlength="4000"
          placeholder="输入小记内容，回车保存，Shift + Enter 换行..."
          aria-label="小记内容"
          @input="onCaptureInput"
          @compositionstart="onCaptureCompositionStart"
          @compositionend="onCaptureCompositionEnd"
          @keydown="onCaptureKeydown"
        />
        <p v-if="captureError" class="im-slash-capture-error" role="alert">{{ captureError }}</p>
        <div class="im-slash-capture-foot">
          <span class="im-slash-keys" aria-hidden="true">
            <kbd>↵</kbd> 保存 · <kbd>Esc</kbd> 返回
          </span>
          <div class="im-slash-capture-actions">
            <button
              type="button"
              class="im-slash-btn-ghost"
              :disabled="captureBusy"
              @click="emit('cancelCapture')"
            >
              取消
            </button>
            <button
              type="button"
              class="im-slash-btn-primary"
              :disabled="captureBusy || !captureValue.trim()"
              @click="emit('submitCapture')"
            >
              {{ captureBusy ? '保存中...' : captureMode === 'todo' ? '创建待办' : '保存小记' }}
            </button>
          </div>
        </div>
      </div>
    </template>

    <template v-else>
      <div class="im-slash-head">
        <span class="im-slash-head-title">
          <span class="im-slash-mark" aria-hidden="true">/</span>
          <span>快捷命令</span>
          <span v-if="query" class="im-slash-query">/{{ query }}</span>
        </span>
        <span class="im-slash-keys" aria-hidden="true">
          <kbd>↑↓</kbd> 选择 · <kbd>↵</kbd> 执行 · <kbd>Esc</kbd> 关闭
        </span>
      </div>
      <div :id="id" class="im-slash-list" role="listbox" aria-label="聊天斜杠命令">
        <button
          v-for="(item, index) in items"
          :id="`${id}-${index}`"
          :key="item.id"
          type="button"
          role="option"
          class="im-slash-item"
          :class="{
            'is-active': index === activeIndex,
            'is-unavailable': Boolean(item.unavailable),
          }"
          :tabindex="-1"
          :aria-selected="index === activeIndex"
          @mousedown.prevent
          @mouseenter="emit('hover', index)"
          @click="emit('select', item)"
        >
          <span class="im-slash-icon" aria-hidden="true">
            <i :class="item.icon" />
          </span>
          <span class="im-slash-main">
            <span class="im-slash-row">
              <span class="im-slash-cmd">{{ item.command }}</span>
              <span class="im-slash-label">{{ item.label }}</span>
              <span
                v-if="item.badge"
                class="im-slash-badge"
                :class="{ 'is-muted': Boolean(item.unavailable) }"
              >
                {{ item.badge }}
              </span>
            </span>
            <span class="im-slash-desc">{{ item.description }}</span>
          </span>
          <span v-if="index === activeIndex" class="im-slash-enter" aria-hidden="true">↵</span>
        </button>
      </div>
      <p v-if="!items.length" class="im-slash-empty">
        没有匹配的斜杠命令，按 Esc 关闭或继续输入
      </p>
    </template>
  </div>
</template>

<style scoped>
.im-slash-menu {
  position: absolute;
  inset-inline-start: 0;
  bottom: calc(100% + var(--wao-space-1));
  z-index: var(--wao-z-dropdown);
  width: min(372px, 100%);
  max-width: 100%;
  box-sizing: border-box;
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-card);
  background: var(--wao-bg-card);
  box-shadow: var(--wao-shadow-pop);
  overflow: hidden;
  animation: waoPop 0.14s ease-out;
  cursor: default;
}

:global(:root[data-wao-time='cyber']) .im-slash-menu {
  border-color: var(--wao-cyber-pill-border);
}

.im-slash-menu.is-capture {
  width: min(420px, 100%);
}

.im-slash-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--wao-space-1);
  padding: var(--wao-space-1) var(--wao-space-2);
  border-bottom: 1px solid var(--wao-divider);
  background: var(--wao-bg-sub);
}

.im-slash-head-title {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  color: var(--wao-text-2);
  font-size: var(--wao-font-caption);
  font-weight: var(--wao-weight-heading);
}

.im-slash-mark {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 18px;
  height: 18px;
  border-radius: var(--wao-radius-checkbox);
  background: var(--wao-primary-soft);
  color: var(--wao-primary-text);
  font-family: var(--wao-font-mono);
  font-size: var(--wao-font-caption);
  font-weight: var(--wao-weight-heading);
}

.im-slash-query {
  padding: 1px 6px;
  border-radius: var(--wao-radius-pill);
  background: var(--wao-primary-soft);
  color: var(--wao-primary-text);
  font-family: var(--wao-font-mono);
  font-size: var(--wao-font-caption);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.im-slash-keys {
  flex-shrink: 0;
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
  white-space: nowrap;
}

.im-slash-keys kbd {
  display: inline-block;
  padding: 0 4px;
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-checkbox);
  background: var(--wao-bg-card);
  color: var(--wao-text-2);
  font-family: var(--wao-font-mono);
  font-size: var(--wao-font-caption);
  line-height: 1.4;
}

.im-slash-list {
  display: flex;
  flex-direction: column;
  gap: 2px;
  max-height: min(292px, 42dvh);
  overflow-y: auto;
  padding: 6px;
}

.im-slash-menu button.im-slash-item[type='button'] {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  min-height: 44px;
  padding: 7px 10px;
  border: 1px solid transparent;
  border-radius: var(--wao-radius-control);
  background: transparent;
  color: var(--wao-text);
  text-align: start;
  cursor: pointer;
  transition: background-color 0.12s ease, border-color 0.12s ease;
}

.im-slash-menu button.im-slash-item[type='button']:hover:not(:disabled) {
  background: var(--wao-bg-hover);
  color: var(--wao-text);
}

.im-slash-menu button.im-slash-item[type='button'].is-active,
.im-slash-menu button.im-slash-item[type='button'][aria-selected='true'] {
  background: var(--wao-primary-soft);
  border-color: var(--wao-primary-line);
  color: var(--wao-text);
}

.im-slash-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  width: 28px;
  height: 28px;
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-sub);
  color: var(--wao-text-2);
  font-size: var(--wao-font-body);
}

.im-slash-item.is-active .im-slash-icon,
.im-slash-item[aria-selected='true'] .im-slash-icon {
  border-color: var(--wao-primary-line);
  background: var(--wao-bg-card);
  color: var(--wao-primary-text);
}

.im-slash-main {
  display: flex;
  flex-direction: column;
  gap: 1px;
  min-width: 0;
  flex: 1;
}

.im-slash-row {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.im-slash-cmd {
  flex-shrink: 0;
  font-family: var(--wao-font-mono);
  font-size: var(--wao-font-help);
  font-weight: var(--wao-weight-heading);
  color: var(--wao-primary-text);
}

.im-slash-label {
  font-size: var(--wao-font-help);
  font-weight: var(--wao-weight-heading);
  color: var(--wao-text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.im-slash-badge {
  flex-shrink: 0;
  padding: 0 6px;
  border: 1px solid var(--wao-primary-line);
  border-radius: var(--wao-radius-pill);
  background: var(--wao-primary-soft);
  color: var(--wao-primary-text);
  font-size: var(--wao-font-caption);
  line-height: 1.5;
}

.im-slash-badge.is-muted {
  border-color: var(--wao-line-control);
  background: var(--wao-bg-sub);
  color: var(--wao-text-3);
}

.im-slash-desc {
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
  line-height: 1.4;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.im-slash-item.is-unavailable .im-slash-label {
  color: var(--wao-text-2);
}

.im-slash-enter {
  flex-shrink: 0;
  padding: 1px 6px;
  border: 1px solid var(--wao-primary-line);
  border-radius: var(--wao-radius-checkbox);
  background: var(--wao-bg-card);
  color: var(--wao-primary-text);
  font-family: var(--wao-font-mono);
  font-size: var(--wao-font-caption);
  line-height: 1.4;
}

.im-slash-empty {
  margin: 0;
  padding: var(--wao-space-2);
  color: var(--wao-text-3);
  font-size: var(--wao-font-help);
  text-align: center;
}

.im-slash-menu button.im-slash-dismiss[type='button'] {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  padding: 0;
  border: 0;
  border-radius: var(--wao-radius-control);
  background: transparent;
  color: var(--wao-text-3);
  cursor: pointer;
}

.im-slash-menu button.im-slash-dismiss[type='button']:hover:not(:disabled) {
  background: var(--wao-bg-hover);
  color: var(--wao-text);
}

.im-slash-capture-body {
  display: flex;
  flex-direction: column;
  gap: var(--wao-space-1);
  padding: 10px var(--wao-space-2);
}

.im-slash-capture-input,
.im-slash-capture-textarea {
  width: 100%;
  box-sizing: border-box;
  padding: var(--wao-space-1) 10px;
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-input);
  color: var(--wao-text);
  font-family: var(--wao-font);
  font-size: var(--wao-font-body);
  line-height: 1.5;
  outline: none;
  resize: none;
}

.im-slash-capture-input:focus,
.im-slash-capture-textarea:focus {
  border-color: var(--wao-primary);
  box-shadow: var(--wao-focus-ring);
}

.im-slash-capture-error {
  margin: 0;
  color: var(--wao-danger-strong);
  font-size: var(--wao-font-caption);
}

.im-slash-capture-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--wao-space-1);
}

.im-slash-capture-actions {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.im-slash-menu button.im-slash-btn-ghost[type='button'],
.im-slash-menu button.im-slash-btn-primary[type='button'] {
  min-height: 30px;
  padding: 0 10px;
  border-radius: var(--wao-radius-control);
  font-size: var(--wao-font-help);
  cursor: pointer;
}

.im-slash-menu button.im-slash-btn-ghost[type='button'] {
  border: 1px solid var(--wao-line-control);
  background: var(--wao-bg-card);
  color: var(--wao-text-2);
}

.im-slash-menu button.im-slash-btn-ghost[type='button']:hover:not(:disabled) {
  background: var(--wao-bg-hover);
  color: var(--wao-text);
}

.im-slash-menu button.im-slash-btn-primary[type='button'] {
  border: 1px solid var(--wao-primary);
  background: var(--wao-primary);
  color: var(--wao-on-primary);
}

.im-slash-menu button.im-slash-btn-primary[type='button']:hover:not(:disabled) {
  background: var(--wao-primary-hover);
  border-color: var(--wao-primary-hover);
  color: var(--wao-on-primary);
}

.im-slash-menu button.im-slash-btn-ghost[type='button']:disabled,
.im-slash-menu button.im-slash-btn-primary[type='button']:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}

@media (max-width: 480px) {
  .im-slash-keys {
    display: none;
  }
}

@media (prefers-reduced-motion: reduce) {
  .im-slash-menu {
    animation: none;
  }
}
</style>
