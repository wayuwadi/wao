<script setup lang="ts">
import { computed, ref, onMounted, onBeforeUnmount } from 'vue'
import { autoCollect } from '@/composables/lookupPreferences'
import { invalidateWordbook } from '@/composables/wordbookCache'
import { bookmarkWord, lookup, retryWord, type LookupResult, type Language } from '@/api/lookup'
import {
  defaultTarget,
  isImeComposing,
  isPlainEscape,
  parseLookupDefinition,
  shortEnglish,
  type LookupInput,
} from '@/composables/lookup'
import LookupIpa from './LookupIpa.vue'
import { useLookupVoice } from '@/composables/lookupVoice'
import WaoButton from '@/components/ui/WaoButton.vue'
import {
  renderLookupInlineMarkdown,
  renderLookupInteractiveMarkdown,
} from '@/utils/lookupMarkdown'
import {
  countEnglishLookupTokens,
  isSameLookupWord,
  splitLookupTokens,
} from '@/utils/lookupTokens'

interface LookupSnapshot {
  input: LookupInput
  target: Language
  action: LookupInput['action']
  result?: LookupResult
  reply: string
  question: string
  error: string
  switched: boolean
  requestId: string
}

const MAX_HISTORY_DEPTH = 10

const props = defineProps<{
  input: LookupInput
  confirm?: boolean
  pinned: boolean
  embedded?: boolean
  inline?: boolean
  backLabel?: string
}>()
const emit = defineEmits<{ close: []; pin: []; accept: []; back: []; openPanel: [term: string] }>()
const currentInput = ref<LookupInput>(props.input)
const historyStack = ref<LookupSnapshot[]>([])
const target = ref<Language>(props.input.target ?? defaultTarget(props.input.text))
const result = ref<LookupResult>()
const busy = ref(false),
  error = ref(''),
  question = ref(''),
  reply = ref(''),
  copied = ref('')
const langSelect = ref<HTMLSelectElement>()
const langMenuOpen = ref(false)
const composing = ref(false)
const confirm = ref(props.confirm && !props.input.word)
const action = ref(props.input.action)
const owner = props.input.owner || ''
const manual = computed(() => !autoCollect(currentInput.value.text.trim(), owner))
const collecting = ref(false)
const isShortTerm = computed(() => shortEnglish(currentInput.value.text))
const headwordTokenCount = computed(() => countEnglishLookupTokens(currentInput.value.text))
const canDrillHeadword = computed(() => isShortTerm.value && headwordTokenCount.value >= 2)
const headwordTokens = computed(() =>
  canDrillHeadword.value ? splitLookupTokens(currentInput.value.text) : [],
)
const singleWordSkip = computed(() =>
  headwordTokenCount.value === 1 ? currentInput.value.text.trim() : undefined,
)
const isDrilled = computed(() => historyStack.value.length > 0)
const parentSnapshot = computed(() => historyStack.value[historyStack.value.length - 1])
const parsedAnswer = computed(() => {
  const answer = result.value?.answer ?? ''
  if (!result.value) {
    return { ipa: undefined, part: undefined, meaning: '', explain: '', example: '' }
  }
  if (action.value !== 'explain' && (!!result.value.word || isShortTerm.value)) {
    return parseLookupDefinition(answer)
  }
  return { ipa: undefined, part: undefined, meaning: answer, explain: '', example: '' }
})
const renderedCollocation = computed(() =>
  renderLookupInteractiveMarkdown(parsedAnswer.value.example, singleWordSkip.value),
)
function announce() {
  if (owner) invalidateWordbook(owner)
  window.dispatchEvent(new Event('wao-wordbook-change'))
}
async function bookmark() {
  const current = result.value
  if (!current || current.word || current.pending || collecting.value) return
  const epoch = ++requestEpoch
  collecting.value = busy.value = true
  error.value = ''
  try {
    const word = await bookmarkWord(requestId, currentInput.value.text.trim(), current.answer)
    if (!alive || epoch !== requestEpoch) return
    current.word = word
    announce()
  } catch (e) {
    if (alive && epoch === requestEpoch) {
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
    if (epoch === requestEpoch) {
      collecting.value = busy.value = false
    }
  }
}
let requestId: string = crypto.randomUUID()
let requestEpoch = 0
let alive = true
let switched = false
const { voice, pronounce } = useLookupVoice()
function closeLangMenu() {
  langMenuOpen.value = false
}
function onLangMouseDown(e: MouseEvent) {
  if (e.button !== 0 || busy.value || result.value?.pending) return
  langMenuOpen.value = !langMenuOpen.value
}
function onLangKeydown(e: KeyboardEvent) {
  if (busy.value || result.value?.pending || isImeComposing(e)) return
  if (e.key === 'Enter' && langMenuOpen.value) {
    langMenuOpen.value = false
    return
  }
  if (
    !e.metaKey &&
    !e.ctrlKey &&
    (e.key === ' ' || e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Enter')
  ) {
    langMenuOpen.value = true
  }
}
function onLangChange() {
  langMenuOpen.value = false
  changeTarget()
}
function isComposingEvent(event: KeyboardEvent) {
  return isImeComposing(event, composing.value)
}
function dismissOpenMenu() {
  if (!langMenuOpen.value) return false
  langMenuOpen.value = false
  langSelect.value?.blur()
  return true
}
function drillDown(word: string) {
  const nextWord = word.trim()
  if (!nextWord) return
  if (headwordTokenCount.value <= 1 && isSameLookupWord(nextWord, currentInput.value.text)) {
    return
  }
  const snapshot: LookupSnapshot = {
    input: currentInput.value,
    target: target.value,
    action: action.value,
    result: result.value,
    reply: reply.value,
    question: question.value,
    error: error.value,
    switched,
    requestId,
  }
  if (historyStack.value.length >= MAX_HISTORY_DEPTH - 1) {
    historyStack.value.shift()
  }
  historyStack.value.push(snapshot)
  requestEpoch++
  const parentPhrase = currentInput.value.text.trim()
  currentInput.value = {
    text: nextWord,
    context: parentPhrase || undefined,
    owner,
  }
  target.value = defaultTarget(nextWord)
  action.value = undefined
  result.value = undefined
  reply.value = ''
  question.value = ''
  copied.value = ''
  error.value = ''
  confirm.value = false
  switched = false
  collecting.value = false
  busy.value = false
  requestId = crypto.randomUUID()
  void run(false, '', parentPhrase || undefined)
}
function popHistory(): boolean {
  const prev = historyStack.value.pop()
  if (!prev) return false
  requestEpoch++
  currentInput.value = prev.input
  target.value = prev.target
  action.value = prev.action
  result.value = prev.result
  reply.value = prev.reply
  question.value = prev.question
  error.value = prev.error
  switched = prev.switched
  requestId = prev.requestId
  copied.value = ''
  collecting.value = false
  busy.value = false
  return true
}
function onWordTokenClick(word: string, event?: MouseEvent) {
  const selected = window.getSelection()?.toString().trim()
  if (selected) return
  event?.stopPropagation()
  drillDown(word)
}
function onCollocationClick(event: MouseEvent) {
  const tokenEl = (event.target as HTMLElement | null)?.closest<HTMLElement>('[data-lookup-word]')
  const word = tokenEl?.dataset.lookupWord
  if (!word) return
  onWordTokenClick(word, event)
}
function emitOpenPanel() {
  const term = (result.value?.word?.term || currentInput.value.text).trim()
  emit('openPanel', term)
}
function onWindowKeydown(event: KeyboardEvent) {
  if (!isDrilled.value || isComposingEvent(event) || event.defaultPrevented) return
  const isCmdBracket =
    event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey && event.key === '['
  const isAltLeft =
    event.altKey && !event.metaKey && !event.ctrlKey && !event.shiftKey && event.key === 'ArrowLeft'
  if (!isCmdBracket && !isAltLeft) return
  if (isAltLeft) {
    const active = document.activeElement
    if (
      (active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement) &&
      active.value.length > 0
    ) {
      return
    }
  }
  event.preventDefault()
  event.stopPropagation()
  popHistory()
}
function onCardKeydown(event: KeyboardEvent) {
  if (!isPlainEscape(event)) return
  if (isComposingEvent(event)) {
    event.stopPropagation()
    return
  }
  if (dismissOpenMenu()) {
    event.stopPropagation()
    return
  }
  if (popHistory()) {
    event.preventDefault()
    event.stopPropagation()
    return
  }
  if (props.embedded) return
  event.preventDefault()
  event.stopPropagation()
  emit('close')
}
defineExpose({ isComposingEvent, dismissOpenMenu, popHistory })
onBeforeUnmount(() => {
  alive = false
  window.removeEventListener('wao-native-menu-closed', closeLangMenu)
  window.removeEventListener('blur', closeLangMenu)
  window.removeEventListener('keydown', onWindowKeydown)
})
onMounted(() => {
  window.addEventListener('wao-native-menu-closed', closeLangMenu)
  window.addEventListener('blur', closeLangMenu)
  window.addEventListener('keydown', onWindowKeydown)
  const word = currentInput.value.word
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
  translateOnly = !!currentInput.value.translateOnly,
  ask = '',
  context?: string,
  retry = false,
  refresh = false,
) {
  if (busy.value) return
  error.value = ''
  if (currentInput.value.text.length > 4000) {
    error.value = '一次最多翻译 4000 字，请缩小选区'
    return
  }
  if (confirm.value) {
    confirm.value = false
    emit('accept')
  }
  const epoch = ++requestEpoch
  busy.value = true
  try {
    const data = retry
      ? await retryWord(requestId)
      : await lookup({
          requestId: ask ? crypto.randomUUID() : requestId,
          text: currentInput.value.text.trim(),
          target: target.value,
          translateOnly: refresh
            ? !!currentInput.value.translateOnly || manual.value
            : switched || translateOnly || !!currentInput.value.word || manual.value,
          question:
            ask ||
            (action.value === 'explain'
              ? '请用中文解释所选内容的含义、用法和语气，附一个简短例子。'
              : undefined),
          context,
          ...(refresh ? { refresh: true } : {}),
        })
    if (data.word && !ask) announce()
    if (!alive || epoch !== requestEpoch) return
    if (ask) {
      reply.value = data.answer
      question.value = ''
    } else {
      result.value = data
      if (action.value === 'save' && !data.word && !data.pending) await bookmark()
    }
  } catch (e) {
    if (alive && epoch === requestEpoch) {
      error.value = e instanceof Error ? e.message : '请求失败，请重试'
    }
  } finally {
    if (epoch === requestEpoch) {
      busy.value = false
    }
  }
}
function reinterpret() {
  if (busy.value) return
  action.value = undefined
  switched = false
  requestId = crypto.randomUUID()
  reply.value = copied.value = ''
  void run(!!currentInput.value.translateOnly, '', undefined, false, true)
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
    :class="{ embedded, inline }"
    :role="inline ? 'region' : 'dialog'"
    :aria-label="inline ? '查词结果' : '查词与翻译'"
    @keydown="onCardKeydown"
  >
    <header class="card-header">
      <div class="header-lead">
        <template v-if="isDrilled && parentSnapshot">
          <button
            type="button"
            class="back-btn is-drill"
            :title="`返回「${parentSnapshot.input.text}」`"
            @click="popHistory"
          >
            <i class="ri-arrow-left-line" aria-hidden="true" /><span>{{
              parentSnapshot.input.text
            }}</span>
          </button>
          <button
            v-if="backLabel"
            type="button"
            class="new-query-btn"
            title="返回输入页继续查词"
            @click="emit('back')"
          >
            新查
          </button>
        </template>
        <template v-else>
          <button v-if="backLabel" type="button" class="back-btn" @click="emit('back')">
            <i class="ri-arrow-left-line" aria-hidden="true" /><span>{{ backLabel }}</span>
          </button>
          <strong v-else>
            <i class="ri-translate-2" aria-hidden="true" />
            {{
              action === 'explain' ? '解释' : result?.word || result?.pending ? '查词' : '翻译'
            }}
          </strong>
          <span v-if="backLabel && action === 'explain'" class="mode-badge">解释</span>
        </template>
      </div>
      <div class="header-tools">
        <label v-if="action !== 'explain'" class="lang-choice">
          <select
            ref="langSelect"
            v-model="target"
            :disabled="busy || result?.pending"
            aria-label="翻译成"
            @mousedown="onLangMouseDown"
            @keydown="onLangKeydown"
            @change="onLangChange"
            @blur="closeLangMenu"
          >
            <option value="ZH">中文</option>
            <option value="EN">英语</option>
          </select>
          <i class="ri-arrow-down-s-line" aria-hidden="true" />
        </label>
        <button
          v-if="!inline"
          type="button"
          class="icon-btn"
          aria-label="在主窗口打开查词面板"
          title="在主窗口打开查词面板"
          @click="emitOpenPanel"
        >
          <i class="ri-external-link-line" aria-hidden="true" />
        </button>
        <button
          v-if="!inline"
          type="button"
          class="icon-btn"
          :aria-pressed="pinned"
          :aria-label="pinned ? '取消固定' : '固定'"
          @click="emit('pin')"
        >
          <i :class="pinned ? 'ri-pushpin-fill' : 'ri-pushpin-line'" aria-hidden="true" />
        </button>
        <button
          v-if="inline"
          type="button"
          class="inline-close-btn"
          aria-label="收起查词结果"
          title="收起查词结果"
          @click="emit('close')"
        >
          <i class="ri-arrow-up-s-line" aria-hidden="true" />
          <span>收起</span>
        </button>
        <button
          v-else-if="!embedded"
          type="button"
          class="icon-btn"
          aria-label="关闭"
          @click="emit('close')"
        >
          <i class="ri-close-line" aria-hidden="true" />
        </button>
      </div>
    </header>
    <div class="body" aria-live="polite">
      <div v-if="isShortTerm" class="headword">
        <div class="source term" lang="en">
          <template v-if="canDrillHeadword">
            <template v-for="(seg, idx) in headwordTokens" :key="idx">
              <span
                v-if="seg.word"
                class="lookup-tok"
                :data-lookup-word="seg.word"
                :title="`点击查「${seg.word}」`"
                @click="onWordTokenClick(seg.word, $event)"
                >{{ seg.text }}</span
              >
              <template v-else>{{ seg.text }}</template>
            </template>
          </template>
          <template v-else>{{ currentInput.text }}</template>
        </div>
        <div v-if="result" class="pronunciation">
          <LookupIpa
            :term="result.word?.term ?? currentInput.text"
            :fallback="result.ipa || parsedAnswer.ipa"
          />
          <button
            v-if="voice"
            type="button"
            class="audio-btn"
            aria-label="朗读英文"
            title="使用本机语音朗读"
            @click="pronounce(currentInput.text)"
          >
            <i class="ri-volume-up-line" aria-hidden="true" />
          </button>
        </div>
      </div>
      <div v-else class="source source-quote">{{ currentInput.text }}</div>
      <template v-if="confirm">
        <p class="confirm-note">
          所选文字将发送至 WAO 已配置的 AI 服务。{{
            action === 'save'
              ? '查询结果将保存到个人单词本。'
              : !manual && action !== 'explain'
                ? '识别为单词或短语后会自动收录。'
                : '可在结果中手动加入单词本。'
          }}
        </p>
        <div><WaoButton variant="primary" @click="run()">开始查询</WaoButton></div>
      </template>
      <template v-if="result">
        <div class="answer">
          <p class="meaning">
            <span v-if="parsedAnswer.part" class="part">{{ parsedAnswer.part }}</span
            ><span class="rich-inline" v-html="renderLookupInlineMarkdown(parsedAnswer.meaning)" />
          </p>
          <div v-if="parsedAnswer.explain" class="explanation">
            <span class="explain-label">解释</span>
            <p class="rich-inline" v-html="renderLookupInlineMarkdown(parsedAnswer.explain)" />
          </div>
          <p
            v-if="parsedAnswer.example"
            class="collocation rich-inline"
            @click="onCollocationClick"
            v-html="renderedCollocation"
          />
        </div>
        <div class="meta-bar">
          <button
            v-if="result.word"
            type="button"
            class="saved"
            :title="inline ? '定位到下方单词本' : '在主窗口查词面板中查看'"
            @click="emitOpenPanel"
          >
            <i class="ri-check-line" aria-hidden="true" /> 已收录 · 查过 {{ result.word.hits }} 次
          </button>
          <div v-else-if="result.pending" class="pending">
            未收录
            <button
              type="button"
              class="retry-btn"
              :disabled="busy"
              @click="run(false, '', undefined, true)"
            >
              重试收录
            </button>
          </div>
          <div class="actions">
            <button
              v-if="!result.word && !result.pending"
              type="button"
              :disabled="busy"
              @click="bookmark"
            >
              <i class="ri-bookmark-line" aria-hidden="true" /> 加入单词本
            </button>
            <button
              v-if="currentInput.context"
              type="button"
              :disabled="busy"
              @click="run(true, '解释这个词在原句中的含义', currentInput.context)"
            >
              发送原句并解释
            </button>
            <button
              type="button"
              :disabled="busy"
              @click="run(true, '请举一个自然的工作场景例句，附上中文翻译')"
            >
              举个例子
            </button>
            <button
              v-if="isShortTerm && target === 'ZH' && action !== 'explain'"
              type="button"
              :disabled="busy"
              title="重新用 AI 生成音标、译义与场景解释"
              @click="reinterpret"
            >
              <i class="ri-refresh-line" aria-hidden="true" /> 重新解读
            </button>
          </div>
        </div>
        <p v-if="reply" class="reply rich-inline" v-html="renderLookupInlineMarkdown(reply)" />
      </template>
      <p v-if="busy" class="status-text">
        正在{{ collecting || result?.pending ? '收录' : result ? '回答' : '查询' }}…
      </p>
      <p v-if="error" role="alert" class="status-text">
        {{ error }}
        <button
          v-if="!result && currentInput.text.length <= 4000"
          type="button"
          class="retry-btn"
          @click="run()"
        >
          重试
        </button>
      </p>
    </div>
    <footer v-if="result" class="card-footer">
      <form @submit.prevent="question.trim() && run(true, question.trim())">
        <input
          v-model="question"
          aria-label="继续提问"
          placeholder="继续提问"
          maxlength="500"
          :disabled="busy"
          @compositionstart="composing = true"
          @compositionend="composing = false"
          @blur="composing = false"
        />
        <button
          type="submit"
          class="send-btn"
          aria-label="发送追问"
          :disabled="busy || !question.trim()"
        >
          <i class="ri-send-plane-fill" aria-hidden="true" />
        </button>
      </form>
      <button type="button" class="copy-btn" @click="copy">
        <i class="ri-file-copy-line" aria-hidden="true" /> {{ copied || '复制' }}
      </button>
    </footer>
  </section>
</template>
<style scoped>
.lookup-card,
.lookup-card * {
  box-sizing: border-box;
}
.lookup-card {
  display: flex;
  flex-direction: column;
  max-height: inherit;
  min-height: 0;
  color: var(--wao-text);
  background: var(--wao-bg-card);
  font: var(--wao-font-body)/1.55 var(--wao-font);
  border-radius: var(--wao-radius-card);
  overflow: hidden;
}
.lookup-card.embedded {
  flex: 1;
  min-height: 0;
  height: 100%;
  max-height: none;
  border-radius: 0;
}
.lookup-card.inline {
  max-height: none;
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-modal);
}
.lookup-card.inline .card-header {
  min-height: 44px;
  padding: 8px 14px 8px 20px;
}
.lookup-card.inline .body {
  overflow: visible;
  padding: 16px 20px;
  gap: 12px;
}
.lookup-card.inline .source-quote {
  max-height: 7.5em;
}
.lookup-card.inline .card-footer {
  padding: 10px 20px;
}
.card-header,
.header-lead,
.header-tools,
.card-footer,
form,
.actions {
  display: flex;
  align-items: center;
}
.card-header,
.card-footer {
  flex: none;
}
.card-header {
  justify-content: space-between;
  gap: 8px;
  min-height: 36px;
  padding: 6px 10px 6px 12px;
  border-bottom: 1px solid var(--wao-line);
}
.header-lead {
  flex: 1;
  gap: 6px;
  min-width: 0;
  overflow: hidden;
}
.header-lead strong {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: var(--wao-font-body);
  font-weight: 600;
}
.header-lead strong i {
  font-size: var(--wao-font-section);
  color: var(--wao-primary-text);
}
.header-tools {
  gap: 4px;
  flex: none;
}
.card-footer {
  gap: 8px;
  padding: 8px 12px;
  border-top: 1px solid var(--wao-line);
}
:where(button:not(.wao-button), input, select) {
  font: inherit;
  border: 0;
  color: inherit;
  background: transparent;
  min-width: 0;
  border-radius: var(--wao-radius-control);
}
button:not(.wao-button),
select {
  cursor: pointer;
}
button:not(.wao-button):disabled,
select:disabled {
  opacity: 0.55;
  cursor: default;
}
.back-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 4px 8px;
  margin-left: -4px;
  max-width: 100%;
  min-width: 0;
  font-size: var(--wao-font-help);
  font-weight: 500;
  color: var(--wao-primary-text);
}
.back-btn i {
  flex: none;
}
.back-btn span {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.back-btn.is-drill {
  background: var(--wao-primary-soft);
}
.back-btn:hover:not(:disabled) {
  background: var(--wao-primary-soft);
}
.back-btn.is-drill:hover:not(:disabled) {
  background: var(--wao-primary-soft-2);
}
.new-query-btn {
  flex: none;
  padding: 3px 6px;
  font-size: var(--wao-font-caption);
  color: var(--wao-text-3);
  white-space: nowrap;
}
.new-query-btn:hover:not(:disabled) {
  background: var(--wao-bg-hover);
  color: var(--wao-text);
}
.mode-badge {
  padding: 1px 6px;
  font-size: var(--wao-font-caption);
  color: var(--wao-text-3);
  background: var(--wao-bg-sub-2);
  border-radius: var(--wao-radius-checkbox);
}
.lang-choice {
  position: relative;
  display: inline-flex;
  align-items: center;
  border-radius: var(--wao-radius-control);
}
.lang-choice select {
  appearance: none;
  -webkit-appearance: none;
  padding: 4px 22px 4px 8px;
  font-size: var(--wao-font-help);
  color: var(--wao-text-2);
  background: transparent;
  outline: none;
}
.lang-choice option {
  background: var(--wao-bg-card);
  color: var(--wao-text);
}
.lang-choice i {
  position: absolute;
  right: 5px;
  pointer-events: none;
  font-size: var(--wao-font-body);
  color: var(--wao-text-3);
}
.lang-choice:hover {
  background: var(--wao-bg-hover);
}
.icon-btn {
  display: inline-grid;
  place-items: center;
  width: 28px;
  height: 28px;
  padding: 0;
  color: var(--wao-text-3);
}
.icon-btn i {
  font-size: var(--wao-font-section);
}
.icon-btn:hover:not(:disabled),
.icon-btn[aria-pressed='true'] {
  background: var(--wao-primary-soft);
  color: var(--wao-primary-text);
}
.inline-close-btn {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  height: 28px;
  padding: 0 10px 0 7px;
  font-size: var(--wao-font-help);
  font-weight: 500;
  color: var(--wao-text-2);
  background: var(--wao-bg-sub-2);
  border-radius: var(--wao-radius-control);
}
.inline-close-btn i {
  font-size: var(--wao-font-section);
}
.inline-close-btn:hover:not(:disabled) {
  background: var(--wao-bg-hover);
  color: var(--wao-text);
}
.body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  overflow-x: hidden;
  padding: 12px 14px;
  display: flex;
  flex-direction: column;
  gap: 10px;
  overflow-wrap: anywhere;
  scrollbar-width: thin;
  scrollbar-color: transparent transparent;
}
.body:hover {
  scrollbar-color: var(--wao-line-strong) transparent;
}
.body::-webkit-scrollbar,
.source-quote::-webkit-scrollbar {
  width: 6px;
}
.body::-webkit-scrollbar-track,
.source-quote::-webkit-scrollbar-track {
  background: transparent;
}
.body::-webkit-scrollbar-thumb,
.source-quote::-webkit-scrollbar-thumb {
  background: transparent;
  border-radius: var(--wao-radius-pill);
}
.body:hover::-webkit-scrollbar-thumb,
.source-quote:hover::-webkit-scrollbar-thumb {
  background: var(--wao-line-strong);
}
.body:hover::-webkit-scrollbar-thumb:hover,
.source-quote:hover::-webkit-scrollbar-thumb:hover {
  background: var(--wao-text-faint);
}
.headword {
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 4px 8px;
}
.term {
  font-size: var(--wao-font-title);
  line-height: 1.25;
  font-weight: 600;
  color: var(--wao-text);
}
.lookup-tok,
.rich-inline :deep(.lookup-tok) {
  display: inline;
  border-radius: var(--wao-radius-checkbox);
  padding: 0 2px;
  margin: 0 -2px;
  border-bottom: 1.5px dashed transparent;
  cursor: pointer;
  transition:
    background-color 0.14s ease,
    border-color 0.14s ease,
    color 0.14s ease;
}
.lookup-tok:hover,
.rich-inline :deep(.lookup-tok:hover) {
  background: var(--wao-primary-soft);
  border-bottom-color: var(--wao-primary-line);
  color: var(--wao-primary-text);
}
.source-quote {
  max-height: 4.8em;
  overflow-y: auto;
  padding-left: 8px;
  border-left: 2px solid var(--wao-line-strong);
  font-size: var(--wao-font-help);
  line-height: 1.5;
  color: var(--wao-text-3);
  white-space: pre-wrap;
}
.pronunciation {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
}
.audio-btn {
  display: inline-grid;
  place-items: center;
  width: 24px;
  height: 24px;
  padding: 0;
  color: var(--wao-primary-text);
}
.audio-btn:hover:not(:disabled) {
  background: var(--wao-primary-soft);
}
.confirm-note {
  margin: 0;
  font-size: var(--wao-font-help);
  color: var(--wao-text-3);
  line-height: 1.55;
}
.answer {
  white-space: pre-wrap;
}
.meaning {
  margin: 0;
  font-size: var(--wao-font-body);
  line-height: 1.6;
  color: var(--wao-text);
}
.rich-inline :deep(strong) {
  font-weight: var(--wao-weight-heading);
  color: var(--wao-text);
}
.rich-inline :deep(em) {
  font-style: italic;
}
.rich-inline :deep(code) {
  padding: 1px 5px;
  border-radius: var(--wao-radius-checkbox);
  background: var(--wao-bg-sub-2);
  color: var(--wao-primary-text);
  font-family: var(--wao-font-mono);
  font-size: var(--wao-font-caption);
}
.part {
  display: inline-block;
  margin-right: 6px;
  padding: 0 5px;
  font-size: var(--wao-font-caption);
  font-weight: 600;
  line-height: 1.5;
  color: var(--wao-primary-text);
  background: var(--wao-primary-tint);
  border-radius: var(--wao-radius-checkbox);
}
.collocation {
  margin: 4px 0 0;
  font-size: var(--wao-font-help);
  line-height: 1.5;
  color: var(--wao-text-3);
}
.explanation {
  display: flex;
  align-items: flex-start;
  gap: 6px;
  margin-top: 8px;
  padding: 7px 9px;
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-sub);
  font-size: var(--wao-font-help);
  line-height: 1.55;
  color: var(--wao-text-2);
}
.explanation p {
  margin: 0;
  min-width: 0;
}
.explain-label {
  flex: none;
  padding: 0 5px;
  border-radius: var(--wao-radius-checkbox);
  background: var(--wao-bg-hover);
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
  font-weight: 600;
  line-height: 1.5;
}
.meta-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 6px 10px;
}
.saved {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 6px;
  margin-left: -6px;
  color: var(--wao-success-strong);
  font-size: var(--wao-font-caption);
  transition: background-color 0.14s ease;
}
.saved:hover:not(:disabled) {
  background: var(--wao-success-bg);
}
.pending {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: var(--wao-font-caption);
  color: var(--wao-text-3);
}
.retry-btn {
  padding: 2px 8px;
  font-size: var(--wao-font-caption);
  background: var(--wao-primary-soft);
  color: var(--wao-primary-text);
}
.actions {
  gap: 6px;
  flex-wrap: wrap;
  margin-left: auto;
}
.actions button {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 3px 9px;
  font-size: var(--wao-font-caption);
  line-height: 1.4;
  background: var(--wao-primary-soft);
  color: var(--wao-primary-text);
}
.actions button:hover:not(:disabled) {
  background: var(--wao-primary-soft-2);
}
.reply,
form,
.copy-btn {
  background: var(--wao-bg-sub-2);
  border-radius: var(--wao-radius-control);
}
.reply {
  margin: 0;
  padding: 8px 10px;
  font-size: var(--wao-font-help);
  line-height: 1.55;
  white-space: pre-wrap;
}
.status-text {
  margin: 0;
  font-size: var(--wao-font-help);
  color: var(--wao-text-3);
}
form {
  flex: 1;
  min-width: 0;
  padding: 2px 4px 2px 10px;
  gap: 4px;
}
form input {
  flex: 1;
  min-width: 0;
  padding: 4px 0;
  font-size: var(--wao-font-help);
  outline: none;
}
.send-btn {
  display: inline-grid;
  place-items: center;
  width: 26px;
  height: 26px;
  padding: 0;
  color: var(--wao-primary-text);
}
.send-btn:hover:not(:disabled) {
  background: var(--wao-primary-soft);
}
.copy-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 6px 10px;
  font-size: var(--wao-font-help);
  color: var(--wao-text-2);
  flex: none;
}
.copy-btn:hover:not(:disabled) {
  background: var(--wao-bg-hover);
}
[role='alert'] {
  color: var(--wao-danger-strong);
}
</style>
