<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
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
const linked = computed(() => props.styleValue.runs.some(run => run.href && run.start < range.value.end && run.end > range.value.start))
function selectRange() {
  if (!text.value) return
  const next = textLinkRange(props.styleValue.runs, text.value.selectionStart, text.value.selectionEnd)
  if (next.start === range.value.start && next.end === range.value.end) return
  range.value = next
  url.value = next.href ?? ''
  error.value = ''
}
function save() {
  const href = safeTextHref(url.value)
  if (!href) { error.value = '请输入完整的 http:// 或 https:// 网址。'; address.value?.focus(); return }
  emit('apply', range.value.start, range.value.end, href)
}
onMounted(() => {
  text.value?.setSelectionRange(range.value.start, range.value.end)
  address.value?.focus()
})
</script>

<template>
  <SettingsDialogShell title="文字链接" icon="ri-link" width="480px" height="auto" @close="emit('close')">
    <div class="link-fields">
      <label>链接文字<textarea ref="text" :value="styleValue.source" readonly rows="3" @select="selectRange" @pointerup="selectRange" @keyup="selectRange" /></label>
      <label>链接地址<input ref="address" v-model="url" type="url" placeholder="https://" autocomplete="off" @input="error = ''" @keydown.enter.prevent="range.end > range.start && save()" /></label>
      <p v-if="error" role="alert">{{ error }}</p>
    </div>
    <template #footer>
      <div class="link-actions">
        <WaoButton v-if="linked" variant="ghost" @click="emit('apply', range.start, range.end)">移除链接</WaoButton>
        <WaoButton @click="emit('close')">取消</WaoButton>
        <WaoButton variant="primary" :disabled="range.end <= range.start || !url.trim()" @click="save">应用</WaoButton>
      </div>
    </template>
  </SettingsDialogShell>
</template>

<style scoped>
.link-fields, .link-fields label { display: grid; gap: var(--wao-space-1); }
.link-fields { gap: var(--wao-space-2); padding: var(--wao-space-3); }
.link-fields input, .link-fields textarea { width: 100%; box-sizing: border-box; padding: var(--wao-space-1); border: 1px solid var(--wao-line-control); border-radius: var(--wao-radius-control); background: var(--wao-bg-input); color: var(--wao-text); font: inherit; }
.link-fields textarea { resize: vertical; }
.link-fields p { margin: 0; color: var(--wao-danger-strong); }
.link-actions { display: flex; align-items: center; justify-content: flex-end; gap: var(--wao-space-1); }
</style>
