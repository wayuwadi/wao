<script setup lang="ts">
import { ref, onMounted, onBeforeUnmount } from 'vue'
import { autoCollect } from '@/composables/lookupPreferences'
import { invalidateWordbook } from '@/composables/wordbookCache'
import { bookmarkWord, lookup, retryWord, type LookupResult, type Language } from '@/api/lookup'
import { defaultTarget, shortEnglish, type LookupInput } from '@/composables/lookup'
import LookupIpa from './LookupIpa.vue'
import { useLookupVoice } from '@/composables/lookupVoice'
import WaoButton from '@/components/ui/WaoButton.vue'

const props = defineProps<{ input: LookupInput; confirm?: boolean; pinned: boolean }>()
const emit = defineEmits<{ close: []; pin: []; accept: [] }>()
const target = ref<Language>(props.input.target ?? defaultTarget(props.input.text))
const result = ref<LookupResult>()
const busy = ref(false),
  error = ref(''),
  question = ref(''),
  reply = ref(''),
  copied = ref('')
const confirm = ref(props.confirm && !props.input.word)
const action = ref(props.input.action)
const owner = props.input.owner || ''
const manual = !autoCollect(props.input.text.trim(), owner)
const collecting = ref(false)
function announce() {
  if (owner) invalidateWordbook(owner)
  window.dispatchEvent(new Event('wao-wordbook-change'))
}
async function bookmark() {
  const current = result.value
  if (!current || current.word || current.pending || collecting.value) return
  collecting.value = busy.value = true
  error.value = ''
  try {
    const word = await bookmarkWord(requestId, props.input.text.trim(), current.answer)
    current.word = word
    announce()
  } catch (e) {
    if (alive) {
      const failure = e as { status?: number; response?: { status?: number } }
      const code = failure?.status ?? failure?.response?.status
      error.value =
        code === 404 || code === 405
          ? '当前服务端还不支持手动收录，译文已保留。'
          : e instanceof Error
            ? e.message
            : '收录失败，请重试'
    }
  } finally {
    collecting.value = busy.value = false
  }
}
let requestId = crypto.randomUUID()
let alive = true
let switched = false
const { voice, pronounce } = useLookupVoice()
onBeforeUnmount(() => {
  alive = false
})
onMounted(() => {
  const word = props.input.word
  if (word) result.value = { word, answer: word.meaning, pending: false }
  else if (!confirm.value) void run()
})
function changeTarget() {
  action.value = undefined
  switched = true
  requestId = crypto.randomUUID()
  result.value = undefined
  reply.value = copied.value = ''
  if (!confirm.value) void run(true)
}
async function run(
  translateOnly = !!props.input.translateOnly,
  ask = '',
  context?: string,
  retry = false,
) {
  if (busy.value) return
  error.value = ''
  if (props.input.text.length > 4000) {
    error.value = '一次最多翻译 4000 字，请缩小选区'
    return
  }
  if (confirm.value) {
    confirm.value = false
    emit('accept')
  }
  busy.value = true
  try {
    const data = retry
      ? await retryWord(requestId)
      : await lookup({
          requestId: ask ? crypto.randomUUID() : requestId,
          text: props.input.text.trim(),
          target: target.value,
          translateOnly: switched || translateOnly || !!props.input.word || manual,
          question:
            ask ||
            (action.value === 'explain'
              ? '请用中文解释所选内容的含义、用法和语气，附一个简短例子。'
              : undefined),
          context,
        })
    if (data.word && !ask) announce()
    if (!alive) return
    if (ask) {
      reply.value = data.answer
      question.value = ''
    } else {
      result.value = data
      if (action.value === 'save' && !data.word && !data.pending) await bookmark()
    }
  } catch (e) {
    if (alive) error.value = e instanceof Error ? e.message : '请求失败，请重试'
  } finally {
    busy.value = false
  }
}
async function copy() {
  try {
    await navigator.clipboard.writeText(result.value!.answer)
    copied.value = '已复制'
  } catch {
    copied.value = '请手动复制'
  }
}
</script>

<template>
  <section
    class="lookup-card"
    role="dialog"
    aria-label="查词与翻译"
    @keydown.esc.stop="emit('close')"
  >
    <header>
      <strong
        ><i class="ri-translate-2" aria-hidden="true" />
        {{
          action === 'explain' ? '解释' : result?.word || result?.pending ? '查词' : '翻译'
        }}</strong
      >
      <select
        v-if="action !== 'explain'"
        v-model="target"
        :disabled="busy || result?.pending"
        aria-label="翻译成"
        @change="changeTarget"
      >
        <option value="ZH">中文</option>
        <option value="EN">英语</option>
      </select>
      <button
        :aria-pressed="pinned"
        :aria-label="pinned ? '取消固定' : '固定'"
        @click="emit('pin')"
      >
        <i :class="pinned ? 'ri-pushpin-fill' : 'ri-pushpin-line'" />
      </button>
      <button aria-label="关闭" @click="emit('close')"><i class="ri-close-line" /></button>
    </header>
    <div class="body" aria-live="polite">
      <div class="source" :class="{ term: result?.word }">{{ input.text }}</div>
      <template v-if="confirm">
        <p>
          所选文字将发送至 WAO 已配置的 AI 服务。{{
            action === 'save'
              ? '查询结果将保存到个人单词本。'
              : !manual && action !== 'explain'
                ? '识别为单词或短语后会自动收录。'
                : '可在结果中手动加入单词本。'
          }}
        </p>
        <WaoButton variant="primary" @click="run()">开始查询</WaoButton>
      </template>
      <template v-if="result">
        <div v-if="shortEnglish(input.text)" class="pronunciation">
          <button
            v-if="voice"
            aria-label="朗读英文"
            title="使用本机语音朗读"
            @click="pronounce(input.text)"
          >
            <i class="ri-volume-up-line" /> 朗读
          </button>
          <LookupIpa :term="result.word?.term ?? input.text" />
        </div>
        <p class="answer">{{ result.answer }}</p>
        <small v-if="result.word" class="saved"
          ><i class="ri-check-line" /> 已收录到我的单词本 · 查过 {{ result.word.hits }} 次</small
        >
        <div v-if="result.pending">
          未收录 <button :disabled="busy" @click="run(false, '', undefined, true)">重试收录</button>
        </div>
        <div class="actions">
          <button v-if="!result.word && !result.pending" :disabled="busy" @click="bookmark">
            <i class="ri-bookmark-line" /> 加入单词本
          </button>
          <button
            v-if="input.context"
            :disabled="busy"
            @click="run(true, '解释这个词在原句中的含义', input.context)"
          >
            发送原句并解释
          </button>
          <button :disabled="busy" @click="run(true, '请举一个自然的工作场景例句，附上中文翻译')">
            举个例子
          </button>
        </div>
        <p v-if="reply" class="reply">{{ reply }}</p>
      </template>
      <p v-if="busy">
        正在{{ collecting || result?.pending ? '收录' : result ? '回答' : '查询' }}…
      </p>
      <p v-if="error" role="alert">
        {{ error }} <button v-if="!result && input.text.length <= 4000" @click="run()">重试</button>
      </p>
    </div>
    <footer v-if="result">
      <form @submit.prevent="question.trim() && run(true, question.trim())">
        <input
          v-model="question"
          aria-label="继续提问"
          placeholder="继续提问"
          maxlength="500"
          :disabled="busy"
        />
        <button aria-label="发送追问" :disabled="busy || !question.trim()">
          <i class="ri-send-plane-fill" />
        </button>
      </form>
      <button @click="copy"><i class="ri-file-copy-line" /> {{ copied || '复制' }}</button>
    </footer>
  </section>
</template>
<style scoped>
.lookup-card {
  display: flex;
  flex-direction: column;
  max-height: inherit;
  color: var(--wao-text);
  background: var(--wao-bg-card);
  font: var(--wao-font-body)/1.65 var(--wao-font);
  border-radius: var(--wao-radius-card);
  overflow: hidden;
}
header,
footer,
form,
.actions {
  display: flex;
  align-items: center;
  gap: 8px;
}
header,
footer {
  padding: 10px 14px;
  flex: none;
}
header {
  border-bottom: 1px solid var(--wao-line);
}
strong {
  flex: 1;
}
button,
input,
select {
  font: inherit;
  border: 0;
  color: inherit;
  background: transparent;
  min-width: 0;
  padding: 5px 8px;
  border-radius: var(--wao-radius-control);
}
button,
select {
  cursor: pointer;
}
button:disabled {
  opacity: 0.55;
  cursor: default;
}
button:hover:not(:disabled),
button[aria-pressed='true'],
.actions button {
  background: var(--wao-primary-soft);
  color: var(--wao-primary-text);
}
header i {
  font-size: var(--wao-font-section);
}
.body {
  overflow: auto;
  padding: 14px 16px;
  overflow-wrap: anywhere;
  white-space: pre-wrap;
}
.source {
  max-height: 7em;
  overflow: auto;
  color: var(--wao-text-3);
}
.term {
  font-size: var(--wao-font-title);
  font-weight: 600;
  color: var(--wao-text);
}
.pronunciation {
  display: flex;
  align-items: center;
  gap: 4px 8px;
  flex-wrap: wrap;
}
.pronunciation button {
  color: var(--wao-primary-text);
  padding-inline: 0;
}
.answer {
  font-size: var(--wao-font-section);
  margin: 8px 0;
}
.saved {
  color: var(--wao-success-strong);
  font-size: var(--wao-font-help);
}
.actions {
  margin-top: 10px;
  flex-wrap: wrap;
  font-size: var(--wao-font-help);
}
.reply,
form,
footer > button {
  background: var(--wao-bg-sub-2);
  border-radius: var(--wao-radius-control);
}
.reply {
  padding: 10px;
}
form,
input {
  flex: 1;
  min-width: 0;
}
[role='alert'] {
  color: var(--wao-danger-strong);
}
</style>
