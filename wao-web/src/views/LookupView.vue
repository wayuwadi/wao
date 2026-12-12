<script setup lang="ts">
import { computed, ref, onMounted, onBeforeUnmount, watch, onActivated } from 'vue'
import { useSessionStore } from '@/stores/session'
import { searchWords, updateWord, type Word, type Language } from '@/api/lookup'
import { openLookup } from '@/composables/lookup'
import WaoButton from '@/components/ui/WaoButton.vue'

const session = useSessionStore()
const draft = ref(''),
  target = ref<Language | ''>('')
const search = ref(''),
  sort = ref('recent'),
  state = ref('all'),
  page = ref(0)
const rows = ref<Word[]>([]),
  loading = ref(false),
  saving = ref(''),
  error = ref(''),
  saveError = ref('')
const removing = ref(''),
  loaded = ref(false)
const owner = computed(() => session.readOwner)
let generation = 0,
  timer: ReturnType<typeof setTimeout> | undefined
function query() {
  if (draft.value.length > 4000 || !owner.value) return
  openLookup({ text: draft.value.trim(), target: target.value || undefined })
}
async function refresh() {
  clearTimeout(timer)
  if (!owner.value) return
  const current = ++generation
  loading.value = true
  error.value = ''
  try {
    const words = await searchWords({
      search: search.value.trim(),
      frequent: sort.value === 'frequent',
      mastered: state.value === 'all' ? undefined : state.value === 'done',
      page: page.value,
    })
    if (generation !== current) return
    if (!words.length && page.value > 0) {
      page.value--
      return
    }
    rows.value = words
    loaded.value = true
  } catch (e) {
    if (generation === current) error.value = e instanceof Error ? e.message : '单词本暂不可用'
  } finally {
    if (generation === current) loading.value = false
  }
}
async function change(word: Word, remove = false) {
  if (saving.value || !owner.value) return
  const account = owner.value
  saving.value = word.id
  saveError.value = ''
  try {
    await updateWord(word, remove ? undefined : !word.mastered)
  } catch (e) {
    if (owner.value === account)
      saveError.value = e instanceof Error ? e.message : '保存失败，请重试'
  } finally {
    if (owner.value === account) {
      saving.value = removing.value = ''
      void refresh()
    }
  }
}
watch(
  owner,
  () => {
    generation++
    clearTimeout(timer)
    draft.value =
      target.value =
      search.value =
      saving.value =
      removing.value =
      error.value =
      saveError.value =
        ''
    rows.value = []
    page.value = 0
    loaded.value = loading.value = false
    void refresh()
  },
  { flush: 'sync' },
)
watch([search, state, sort], () => {
  generation++
  page.value = 0
  clearTimeout(timer)
  timer = setTimeout(refresh, 220)
})
watch(page, refresh)
onMounted(() => {
  void refresh()
  window.addEventListener('focus', refresh)
  window.addEventListener('wao-wordbook-change', refresh)
})
onActivated(() => {
  if (loaded.value) void refresh()
})
onBeforeUnmount(() => {
  generation++
  clearTimeout(timer)
  window.removeEventListener('focus', refresh)
  window.removeEventListener('wao-wordbook-change', refresh)
})
</script>
<template>
  <main class="lookup-page">
    <div class="content">
      <h1>查词</h1>
      <form class="query" @submit.prevent="query">
        <textarea
          v-model="draft"
          rows="3"
          placeholder="输入单词、短语或句子"
          aria-label="查词或翻译"
          @keydown.enter.exact="!$event.isComposing && ($event.preventDefault(), query())"
        />
        <div class="row">
          <select v-model="target" aria-label="目标语言">
            <option value="">中英自动互译</option>
            <option value="ZH">译成中文</option>
            <option value="EN">译成英语</option>
          </select>
          <span class="grow">{{ draft.length }} / 4000</span>
          <WaoButton
            type="submit"
            variant="primary"
            :disabled="!draft.trim() || draft.length > 4000"
            >查询</WaoButton
          >
        </div>
      </form>
      <p class="hint">使用已配置的 AI 服务。查过的英文单词和短语自动收录，整句翻译不入本。</p>
      <div class="row title">
        <h2>我的单词本</h2>
        <small class="grow"><i class="ri-lock-line" /> 仅自己可见</small>
        <WaoButton variant="ghost" :loading="loading" @click="refresh">刷新</WaoButton>
      </div>
      <div class="row filters">
        <input
          v-model="search"
          class="grow"
          type="search"
          maxlength="160"
          aria-label="搜索单词或释义"
          placeholder="搜索单词或释义"
        />
        <select v-model="state" aria-label="学习状态">
          <option value="all">全部</option>
          <option value="learning">学习中</option>
          <option value="done">已掌握</option>
        </select>
        <select v-model="sort" aria-label="排序">
          <option value="recent">最近查过</option>
          <option value="hits">查询最多</option>
        </select>
      </div>
      <p v-if="error || saveError" role="alert">{{ error || saveError }}</p>
      <p v-if="!loaded && loading">正在读取单词本…</p>
      <p class="empty" v-if="loaded && !loading && !error && !rows.length">
        {{
          search || state !== 'all'
            ? '没有匹配的词条'
            : '选中消息或文档里的英文，点「查词」就会收录到这里。'
        }}
      </p>
      <article v-for="word in rows" :key="word.id" class="row entry">
        <button class="grow term" @click="openLookup({ text: word.term, word })">
          <strong>{{ word.term }}</strong
          ><span>{{ word.meaning }}</span>
          <small
            >查过 {{ word.hits }} 次 · {{ word.lastSeen.replace('T', ' ').slice(0, 16) }}</small
          >
        </button>
        <template v-if="removing === word.id">
          <WaoButton @click="removing = ''">取消</WaoButton>
          <WaoButton variant="danger" :disabled="!!saving" @click="change(word, true)"
            >确认移除</WaoButton
          >
        </template>
        <template v-else>
          <WaoButton :disabled="!!saving" :aria-pressed="word.mastered" @click="change(word)">{{
            word.mastered ? '已掌握' : '标记掌握'
          }}</WaoButton>
          <WaoButton variant="ghost" :disabled="!!saving" @click="removing = word.id"
            >移除</WaoButton
          >
        </template>
      </article>
      <div v-if="page || rows.length === 50" class="row">
        <WaoButton :disabled="loading || !page" @click="page--">上一页</WaoButton>
        第 {{ page + 1 }} 页
        <WaoButton :disabled="loading || rows.length < 50" @click="page++">下一页</WaoButton>
      </div>
    </div>
  </main>
</template>
<style scoped>
.lookup-page {
  height: 100%;
  overflow: auto;
  color: var(--wao-text);
  background: var(--wao-bg-page);
}
.content {
  max-width: 860px;
  margin: auto;
  padding: clamp(16px, 4vw, 44px);
  font-size: var(--wao-font-body);
}
h1 {
  font-size: var(--wao-font-title);
  margin: 0 0 20px;
}
h2,
strong {
  font-size: var(--wao-font-section);
  margin: 0;
}
h1,
h2,
strong {
  font-weight: 600;
  line-height: 1.4;
}
.query {
  padding: 14px;
  border-radius: var(--wao-radius-card);
  border: 1px solid var(--wao-line-control);
}
.query:focus-within {
  border-color: var(--wao-primary);
}
.row {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  align-items: center;
}
.grow {
  flex: 1;
  min-width: 0;
}
small,
.hint,
.query span,
.empty {
  font-size: var(--wao-font-help);
  color: var(--wao-text-3);
}
.query span {
  text-align: right;
}
textarea,
input,
select,
.term {
  background: var(--wao-bg-card);
  color: inherit;
  font: inherit;
  min-width: 0;
}
textarea,
.term {
  padding: 0;
  border: none;
  text-align: left;
}
textarea {
  width: 100%;
  resize: vertical;
  line-height: 1.7;
  font-size: var(--wao-font-reading);
}
.title {
  margin: 36px 0 12px;
}
select,
input {
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-control);
  padding: 8px;
}
.filters {
  margin-bottom: 14px;
}
.filters input,
.entry .term {
  min-width: min(100%, 200px);
}
.entry {
  border-top: 1px solid var(--wao-line);
  padding: 16px 0;
}
.term {
  cursor: pointer;
  display: grid;
  gap: 5px;
  overflow-wrap: anywhere;
  white-space: pre-wrap;
}
.term:hover strong {
  color: var(--wao-primary-text);
}
.empty {
  padding: 36px 0;
  text-align: center;
}
[role='alert'] {
  color: var(--wao-danger-strong);
}
</style>
