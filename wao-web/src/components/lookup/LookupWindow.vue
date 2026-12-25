<script setup lang="ts">
import { nextTick, onMounted, onBeforeUnmount, ref } from 'vue'
import { isImeComposing, isPlainEscape, type LookupInput } from '@/composables/lookup'
import LookupCard from './LookupCard.vue'
const props = defineProps<{
  read: () => Promise<{
    permission: boolean
    text: string
    draft?: string
    owner?: string
    action?: LookupInput['action']
  }>
  close: () => Promise<void>
  pin: (value: boolean) => Promise<void>
  initialPinned?: boolean
}>()
const editor = ref<HTMLTextAreaElement>()
const card = ref<InstanceType<typeof LookupCard>>()
const composing = ref(false)
let windowFocused = typeof document.hasFocus === 'function' ? document.hasFocus() : true
const text = ref(''),
  error = ref(''),
  pinned = ref(Boolean(props.initialPinned)),
  ready = ref(false),
  query = ref('')
const action = ref<LookupInput['action']>()
const owner = ref('')
let original = ''
defineExpose({
  upgradeDraft: () => (!query.value && text.value !== original ? text.value : ''),
})
async function pin() {
  try {
    await props.pin(!pinned.value)
    pinned.value = !pinned.value
  } catch {
    error.value = '无法更改置顶状态'
  }
}
function back() {
  query.value = ''
  action.value = undefined
  void nextTick(() => editor.value?.focus())
}
function submit() {
  if (text.value.length <= 4000) query.value = text.value.trim()
}
function isWindowFocused() {
  return windowFocused && (typeof document.hasFocus !== 'function' || document.hasFocus())
}
function onWindowFocus() {
  windowFocused = true
}
function onWindowBlur() {
  windowFocused = false
  composing.value = false
}
function onFocusIn() {
  windowFocused = true
}
function key(e: KeyboardEvent) {
  if (!isPlainEscape(e)) return
  if (!isWindowFocused()) return
  if (isImeComposing(e, composing.value) || card.value?.isComposingEvent(e)) return
  if (card.value?.dismissOpenMenu()) {
    e.stopPropagation()
    return
  }
  e.preventDefault()
  void props.close()
}
onMounted(async () => {
  window.addEventListener('keydown', key)
  window.addEventListener('focus', onWindowFocus)
  window.addEventListener('blur', onWindowBlur)
  document.addEventListener('focusin', onFocusIn, true)
  try {
    const result = await props.read()
    owner.value = result.owner || ''
    original = result.text.trim()
    text.value = result.draft || original
    if (result.draft) error.value = '已恢复升级前的输入。'
    else if (result.action && original) {
      action.value = result.action
      submit()
    } else if (!result.permission)
      error.value =
        '如需读取选区，请在「系统设置 → 隐私与安全性 → 辅助功能」允许 WAO。也可直接粘贴。'
    else if (!text.value) error.value = '未取得可用选区，请粘贴要查的文字。'
  } catch {
    error.value = '选区不可用，请手动粘贴。'
  }
  ready.value = true
  await nextTick()
  editor.value?.focus()
})
onBeforeUnmount(() => {
  window.removeEventListener('keydown', key)
  window.removeEventListener('focus', onWindowFocus)
  window.removeEventListener('blur', onWindowBlur)
  document.removeEventListener('focusin', onFocusIn, true)
})
</script>
<template>
  <main class="window">
    <div v-if="!query" class="compose">
      <p v-if="error" class="notice">{{ error }}</p>
      <form class="compose-form" @submit.prevent="submit()">
        <textarea
          ref="editor"
          :disabled="!ready"
          v-model="text"
          placeholder="输入或粘贴单词、短语或句子"
          aria-label="待查文字"
          @compositionstart="composing = true"
          @compositionend="composing = false"
          @blur="composing = false"
          @keydown.enter.exact="!isImeComposing($event, composing) && ($event.preventDefault(), submit())"
        />
        <div class="compose-foot">
          <p class="compose-hint">
            查询时将以上文字发送至 WAO 配置的 AI 服务。英文单词与短语按你的查词设置收录。
          </p>
          <button type="submit" :disabled="!text.trim() || text.length > 4000">
            {{ text.length > 4000 ? '一次最多 4000 字' : '查询 ↵' }}
          </button>
        </div>
      </form>
    </div>
    <LookupCard
      v-else
      ref="card"
      embedded
      back-label="继续查词"
      :input="{ text: query, action, owner }"
      :pinned="pinned"
      @back="back"
      @pin="pin"
      @close="close"
    />
  </main>
</template>
<style scoped>
:global(html),
:global(body),
:global(#app) {
  height: 100%;
  margin: 0;
  padding: 0;
  background: var(--wao-bg-card);
}
.window {
  height: 100dvh;
  display: flex;
  flex-direction: column;
  box-sizing: border-box;
  overflow: hidden;
  color: var(--wao-text);
  background: var(--wao-bg-card);
  border: 1px solid var(--wao-line-strong);
  border-top: 0;
  font: var(--wao-font-body)/1.55 var(--wao-font);
}
.compose {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 12px 14px;
  box-sizing: border-box;
  background: var(--wao-bg-page);
}
.compose-form {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.notice {
  margin: 0;
  font-size: var(--wao-font-help);
  color: var(--wao-text-3);
}
textarea {
  flex: 1;
  min-height: 120px;
  width: 100%;
  box-sizing: border-box;
  resize: none;
  font: inherit;
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-control);
  padding: 10px 12px;
  color: inherit;
  background: var(--wao-bg-card);
  outline: none;
}
textarea:focus {
  border-color: var(--wao-primary);
}
.compose-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex: none;
}
.compose-hint {
  margin: 0;
  flex: 1;
  font-size: var(--wao-font-caption);
  line-height: 1.45;
  color: var(--wao-text-3);
}
button {
  flex: none;
  font: inherit;
  border: 0;
  border-radius: var(--wao-radius-control);
  padding: 7px 14px;
  color: var(--wao-on-primary);
  background: var(--wao-primary);
  cursor: pointer;
}
button:disabled {
  opacity: 0.55;
  cursor: default;
}
</style>
