<script setup lang="ts">
import { nextTick, onMounted, onBeforeUnmount, ref } from 'vue'
import type { LookupInput } from '@/composables/lookup'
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
}>()
const editor = ref<HTMLTextAreaElement>()
const text = ref(''),
  error = ref(''),
  pinned = ref(false),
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
function key(e: KeyboardEvent) {
  if (e.key === 'Escape' && !e.isComposing) void props.close()
}
onMounted(async () => {
  window.addEventListener('keydown', key)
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
onBeforeUnmount(() => window.removeEventListener('keydown', key))
</script>
<template>
  <main class="window">
    <p v-if="error && !query">{{ error }}</p>
    <form v-if="!query" @submit.prevent="submit()">
      <textarea
        ref="editor"
        :disabled="!ready"
        v-model="text"
        placeholder="输入或粘贴单词、短语或句子"
        aria-label="待查文字"
        @keydown.enter.exact="!$event.isComposing && ($event.preventDefault(), submit())"
      />
      <p>查询时将以上文字发送至 WAO 配置的 AI 服务。英文单词与短语按你的查词设置收录。</p>
      <button :disabled="!text.trim() || text.length > 4000">
        {{ text.length > 4000 ? '一次最多 4000 字' : '查询 ↵' }}
      </button>
    </form>
    <template v-else>
      <button class="back" @click="back">← 继续查词</button>
      <LookupCard
        :input="{ text: query, action, owner }"
        :pinned="pinned"
        @pin="pin"
        @close="close"
      />
    </template>
  </main>
</template>
<style scoped>
:global(body) {
  margin: 0;
  background: var(--wao-bg-page);
}
.window {
  color: var(--wao-text);
  font: var(--wao-font-body)/1.6 var(--wao-font);
  padding: 12px;
  max-height: calc(100dvh - 74px);
}
textarea {
  width: 100%;
  height: 34vh;
  box-sizing: border-box;
  resize: none;
  font: inherit;
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-control);
  padding: 12px;
  color: inherit;
  background: var(--wao-bg-card);
}
p {
  font-size: var(--wao-font-help);
  color: var(--wao-text-3);
}
button {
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
}
.back {
  background: transparent;
  color: var(--wao-primary-text);
}
</style>
