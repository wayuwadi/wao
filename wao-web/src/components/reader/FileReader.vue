<script setup lang="ts">
import { computed, defineAsyncComponent, nextTick, ref, watch } from 'vue'
import { renderMarkdown, renderChatFileMarkdown } from '@/utils/markdown'
import { copyText } from '@/utils/clipboard'
import { frontMatter, prettyJson, type Anchor, type Source, type Selection } from './fileText'

const CodeSurface = defineAsyncComponent(() => import('./CodeSurface.vue'))
const QuoteDialog = defineAsyncComponent(() => import('./QuoteDialog.vue'))
const props = defineProps<{
  name: string
  text: string
  links?: boolean
  editable?: boolean
  editing?: boolean
  original?: string
  source?: Source
  anchor?: Anchor
  markdown?: boolean
}>()
const emit = defineEmits<{ edit: [text: string]; begin: [] }>()
const md = computed(() => props.markdown || /\.(md|markdown)$/i.test(props.name))
const json = computed(() => /\.json$/i.test(props.name))
const pretty = computed(() => (json.value ? prettyJson(props.text) : null))
const mode = ref<'preview' | 'source' | 'pretty' | 'diff'>(
  props.anchor || props.editing
    ? 'source'
    : md.value && props.text.length < 500000
      ? 'preview'
      : pretty.value !== null
        ? 'pretty'
        : 'source',
)
const revision = ref(0)
watch(
  () => props.original,
  () => {
    if (mode.value === 'diff') revision.value++
  },
)
const started = ref(mode.value === 'source')
const filter = ref('')
const wrap = ref(false)
const selection = ref<Selection>()
const quoted = ref<Selection>()
const article = ref<HTMLElement>()
const headings = ref<string[]>([])
const meta = computed(() => frontMatter(props.text))
const html = computed(() =>
  (props.links ? renderMarkdown : renderChatFileMarkdown)(meta.value.body),
)
const surface = ref<InstanceType<typeof CodeSurface>>()
const alternate = ref<InstanceType<typeof CodeSurface>>()
const isolated = location.protocol === 'waochat:' || location.pathname === '/communication/window'
const filtered = computed(() => {
  const q = filter.value.toLowerCase()
  return props.text
    .split('\n')
    .flatMap((s, i) => (s.toLowerCase().includes(q) ? [String(i + 1) + '  ' + s] : []))
})
function outline() {
  return Array.from(article.value?.querySelectorAll('h1,h2,h3,h4,h5,h6') ?? [])
}
watch(
  [article, () => props.text],
  () => {
    if (article.value) headings.value = outline().map((node) => node.textContent ?? '')
  },
  { flush: 'post' },
)
function jump(e: Event) {
  const target = e.target as HTMLSelectElement
  outline()[Number(target.value)]?.scrollIntoView({ block: 'start' })
  target.value = ''
}
let pending: 'find' | 'line' | 'focus' | undefined
function runPending() {
  const active = mode.value === 'source' ? surface.value : alternate.value
  if (pending && active) {
    active[pending]()
    pending = undefined
  }
}
function command(which: typeof pending) {
  if (which === 'line') filter.value = ''
  if (mode.value === 'preview' || which === 'line' || which === 'focus') mode.value = 'source'
  pending = which
  void nextTick(runPending)
}
function key(event: KeyboardEvent) {
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'f') {
    event.preventDefault()
    command('find')
  }
}
watch(mode, (value) => {
  if (value === 'source') started.value = true
  if (value !== 'source') filter.value = ''
})
watch(
  () => props.original,
  (original) => {
    if (original === undefined && mode.value === 'diff') mode.value = 'source'
  },
)
function compare() {
  mode.value = 'diff'
}
function begin() {
  emit('begin')
  command('focus')
}
function sourceMode() {
  filter.value = ''
  mode.value = 'source'
}
defineExpose({ compare, sourceMode })
</script>
<template>
  <section class="file-reader" @keydown.capture="key">
    <div class="reader-tools" role="group" aria-label="文件阅读工具">
      <button v-if="md" :aria-pressed="mode === 'preview'" @click="mode = 'preview'">预览</button>
      <button
        v-if="json"
        :aria-pressed="mode === 'pretty'"
        :disabled="pretty === null"
        @click="mode = 'pretty'"
      >
        格式化
      </button>
      <button
        :aria-pressed="mode === 'source'"
        @click="sourceMode"
      >
        <i class="ri-code-line" /> 源码
      </button>
      <button v-if="original !== undefined" :aria-pressed="mode === 'diff'" @click="compare">
        差异
      </button>
      <select v-if="mode === 'preview' && headings.length" aria-label="目录" @change="jump">
        <option value="">目录</option>
        <option v-for="(item, i) in headings" :key="i" :value="i">{{ item }}</option>
      </select>
      <button title="搜索 ⌘F" @click="command('find')"><i class="ri-search-line" /> 搜索</button>
      <button v-if="mode === 'source'" title="跳转到行" @click="command('line')">跳行</button>
      <button v-if="mode !== 'preview'" :aria-pressed="wrap" title="自动换行" @click="wrap = !wrap">
        <i class="ri-text-wrap" /> 换行
      </button>
      <button
        @click="
          copyText(mode === 'source' && !filter && selection ? selection.text : text, '已复制')
        "
      >
        {{ mode === 'source' && !filter && selection ? '复制选区' : '复制' }}
      </button>
      <button
        v-if="mode === 'source' && !filter && selection && !isolated"
        class="quote"
        @mousedown.prevent
        @click="quoted = selection"
      >
        引用 L{{ selection.start
        }}{{ selection.end !== selection.start ? '–' + selection.end : '' }}
      </button>
      <button
        v-if="editable && !editing"
        @click="begin"
      >
        <i class="ri-edit-line" /> 编辑
      </button>
      <slot />
    </div>
    <div v-if="mode === 'source' && /\.(log|jsonl)$/i.test(name)" class="log-filter">
      <input
        v-model="filter"
        type="search"
        placeholder="筛选包含关键词的行"
        aria-label="筛选日志"
      />
      <span v-if="filter">{{ filtered.length }} 行 · 左侧为原行号</span>
    </div>
    <small v-if="mode === 'diff'">红色为对比基准，绿色为当前内容。切回源码可继续操作。</small>
    <small v-if="mode === 'source' && json && pretty === null">JSON 无法格式化，已保留原文。</small>
    <div v-if="mode === 'preview'" class="reading">
      <table v-if="meta.fields.length" class="metadata">
        <tbody>
          <tr v-for="[k, v] in meta.fields" :key="k">
            <th scope="row">{{ k }}</th>
            <td>{{ v }}</td>
          </tr>
        </tbody>
      </table>
      <article ref="article" class="markdown-body" v-html="html" />
    </div>
    <CodeSurface
      v-if="started"
      v-show="mode === 'source' && !filter"
      ref="surface"
      :name="name"
      :text="text"
      :wrap="wrap"
      :editable="editable && editing"
      :anchor="anchor"
      @select="selection = $event"
      @edit="emit('edit', $event)"
      @ready="nextTick(runPending)"
    />
    <CodeSurface
      v-if="mode === 'pretty' || mode === 'diff' || filter"
      :key="mode + revision"
      ref="alternate"
      :name="name"
      :text="filter ? filtered.join('\n') : mode === 'pretty' ? (pretty ?? text) : text"
      :original="mode === 'diff' ? original : undefined"
      :wrap="wrap"
      @ready="nextTick(runPending)"
    />
    <QuoteDialog
      v-if="quoted"
      :name="name"
      :range="quoted"
      :source="source"
      @close="quoted = undefined"
    />
  </section>
</template>
<style scoped>
.file-reader {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
  color: var(--wao-text);
  background: var(--wao-bg-card);
}
.reader-tools,
.log-filter {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--wao-space-1);
  padding: var(--wao-space-1);
  border-bottom: 1px solid var(--wao-line);
}
.reader-tools button,
.reader-tools select,
.log-filter input {
  font-size: var(--wao-font-help);
  min-height: 34px;
  max-width: 100%;
  padding: 0 var(--wao-space-1);
  border: 1px solid transparent;
  border-radius: var(--wao-radius-control);
  color: var(--wao-text-2);
  background: transparent;
  cursor: pointer;
}
.reader-tools select {
  max-width: 12em;
}
.reader-tools button:hover,
.reader-tools [aria-pressed='true'],
.reader-tools .quote {
  color: var(--wao-primary-text);
  background: var(--wao-primary-soft);
}
.reader-tools button:disabled {
  color: var(--wao-text-weak);
  cursor: default;
}
.log-filter input,
.reader-tools select {
  background: var(--wao-bg-sub);
  border-color: var(--wao-line-control);
}
.reading {
  flex: 1;
  overflow: auto;
  padding: var(--wao-space-3);
  user-select: text;
  overflow-wrap: anywhere;
}
.markdown-body,
.metadata {
  max-width: 56rem;
  margin: 0 auto;
  font-size: var(--wao-font-reading);
  line-height: var(--wao-line-body);
}
.metadata {
  border-collapse: collapse;
  width: 100%;
  margin-bottom: var(--wao-space-3);
  font-size: var(--wao-font-body);
}
.metadata :is(th, td),
.markdown-body :deep(:is(th, td)) {
  border: 1px solid var(--wao-line-control);
  padding: var(--wao-space-1) var(--wao-space-2);
  text-align: left;
}
.metadata th,
.markdown-body :deep(th) {
  background: var(--wao-bg-sub);
}
.markdown-body :deep(:is(table, pre)) {
  display: block;
  overflow: auto;
  border-collapse: collapse;
}
.markdown-body :deep(:is(h1, h2)) {
  border-bottom: 1px solid var(--wao-line);
  padding-bottom: var(--wao-space-1);
}
.markdown-body :deep(:is(code, pre)) {
  font-family: var(--wao-font-mono);
  background: var(--wao-bg-sub-2);
  border-radius: var(--wao-radius-control);
}
.markdown-body :deep(pre) {
  padding: var(--wao-space-2);
}
.markdown-body :deep(img) {
  max-width: 100%;
}
@media (pointer: coarse), (max-width: 600px) {
  .reader-tools button,
  .reader-tools select {
    min-height: 44px;
  }
  .reader-tools {
    gap: 0;
  }
  .reading {
    padding: var(--wao-space-1);
  }
  .metadata :is(th, td) {
    display: block;
    padding: var(--wao-space-1);
  }
  .metadata :is(tbody, tr) {
    display: block;
  }
}
</style>
