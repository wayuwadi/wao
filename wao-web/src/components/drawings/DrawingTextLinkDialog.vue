<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
import SettingsDialogShell from '@/components/ui/SettingsDialogShell.vue'
import WaoButton from '@/components/ui/WaoButton.vue'
import { safeTextHref, textLinkRange, type DrawingTextStyle } from '@/utils/drawingTextStyle.mjs'

const props = defineProps<{ styleValue: DrawingTextStyle; start: number; end: number }>()
const emit = defineEmits<{ close: []; apply: [start: number, end: number, href?: string] }>()
const text = ref<HTMLTextAreaElement>()
const address = ref<HTMLInputElement>()
const range = ref(textLinkRange(props.styleValue.runs, props.start, props.end))
const url = ref(range.value.href ?? '')
const error = ref('')
const linked = computed(() =>
  props.styleValue.runs.some((run) => run.href && run.start < range.value.end && run.end > range.value.start),
)
const canSubmit = computed(() => range.value.end > range.value.start && !!url.value.trim())

function selectRange() {
  if (!text.value) return
  const next = textLinkRange(props.styleValue.runs, text.value.selectionStart, text.value.selectionEnd)
  if (next.start === range.value.start && next.end === range.value.end) return
  range.value = next
  url.value = next.href ?? ''
  error.value = ''
}

function save() {
  if (range.value.end <= range.value.start) return
  const href = safeTextHref(url.value)
  if (!href) {
    error.value = '请输入完整的 http:// 或 https:// 网址。'
    address.value?.focus()
    return
  }
  emit('apply', range.value.start, range.value.end, href)
}

function onKeydown(event: KeyboardEvent) {
  if (event.defaultPrevented || event.isComposing) return
  if (event.key === 'Escape') {
    event.preventDefault()
    emit('close')
    return
  }
  if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
    if (!canSubmit.value) return
    event.preventDefault()
    save()
  }
}

onMounted(() => {
  window.addEventListener('keydown', onKeydown)
  void nextTick(() => {
    text.value?.setSelectionRange(range.value.start, range.value.end)
    address.value?.focus()
  })
})

onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKeydown)
})
</script>

<template>
  <SettingsDialogShell
    title="文字链接"
    icon="ri-link"
    width="480px"
    height="auto"
    appearance="compact"
    @close="emit('close')"
  >
    <div class="link-fields">
      <label class="field">
        <span class="field-label">链接文字</span>
        <textarea
          ref="text"
          :value="styleValue.source"
          readonly
          rows="3"
          @select="selectRange"
          @pointerup="selectRange"
          @keyup="selectRange"
        />
      </label>
      <label class="field">
        <span class="field-label">链接地址</span>
        <input
          ref="address"
          v-model="url"
          type="url"
          placeholder="https://"
          autocomplete="off"
          @input="error = ''"
          @keydown.enter.stop.prevent="range.end > range.start && save()"
        />
      </label>
      <p v-if="error" role="alert">{{ error }}</p>
    </div>

    <template #footer>
      <div class="link-actions">
        <WaoButton v-if="linked" variant="ghost" @click="emit('apply', range.start, range.end)">
          移除链接
        </WaoButton>
        <WaoButton variant="secondary" @click="emit('close')">取消</WaoButton>
        <WaoButton variant="primary" :disabled="!canSubmit" @click="save">应用</WaoButton>
      </div>
    </template>
  </SettingsDialogShell>
</template>

<style scoped>
.link-fields,
.field {
  display: grid;
  gap: var(--wao-space-1);
}
.link-fields {
  gap: var(--wao-space-2);
  padding: var(--wao-space-2) var(--wao-space-3) var(--wao-space-3);
}
.field-label {
  font-size: var(--wao-font-caption);
  font-weight: var(--wao-weight-heading);
  color: var(--wao-text-2);
}
.link-fields input,
.link-fields textarea {
  width: 100%;
  box-sizing: border-box;
  padding: 8px 10px;
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-input);
  color: var(--wao-text);
  font: inherit;
  outline: none;
}
.link-fields input:focus,
.link-fields textarea:focus {
  border-color: var(--wao-primary);
  box-shadow: var(--wao-focus-ring);
}
.link-fields textarea {
  resize: vertical;
  background: var(--wao-bg-sub);
}
.link-fields p {
  margin: 0;
  font-size: var(--wao-font-caption);
  color: var(--wao-danger-strong);
}
.link-actions {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: var(--wao-space-1);
}
</style>
