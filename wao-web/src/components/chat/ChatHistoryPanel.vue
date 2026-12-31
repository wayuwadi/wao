<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { messages, type Room, type Participant, type Message, type Page } from '@/api/conversations'
import { useConversations } from '@/stores/conversations'
import { chatImageType } from '@/utils/chatImage'
import { isPlayableVideo } from '@/utils/chatFilePreview'
import { formatChatDateTime } from '@/utils/chatMessageTime'
import { plainPreview } from '@/utils/plainPreview'

const props = defineProps<{ room: Room; people: Participant[]; rows: Message[]; member: string }>()
const emit = defineEmits<{ close: []; locate: [seq: number] }>()
const store = useConversations()
const tabs = ['全部', '文件', '图片与视频', '链接'] as const
const tab = ref<typeof tabs[number]>('全部')
const query = ref('')
const sender = ref('')
const date = ref('')
const field = ref<HTMLInputElement>()
const list = ref<HTMLElement>()
const loading = ref(false)
const error = ref('')
const more = ref(false)
const selected = ref(0)
type Hit = { message: Message; files: { name: string; media: boolean }[] }
const hits = ref<Hit[]>([])
const deletedSeqs = new Set<number>()
let before: number | undefined
let generation = 0
let timer: ReturnType<typeof setTimeout>

function parts(page: Page, message: Message) {
  const files = (page.attachments || []).filter(f => f.seq === message.seq)
  if (message.fileName && !files.some(f => f.idx === 0))
    files.unshift({ seq: message.seq, idx: 0, fileName: message.fileName, mediaType: message.mediaType || '' })
  return files.map(f => ({
    name: f.fileName,
    media: !!chatImageType(f.fileName, f.mediaType) || isPlayableVideo(f.fileName, f.mediaType),
  }))
}
function matches({ message: m, files }: Hit) {
  if (m.recalled || (sender.value && m.senderId !== sender.value) || (date.value && m.createdAt.slice(0, 10) !== date.value)) return false
  if (tab.value === '文件') return files.some(f => !f.media)
  if (tab.value === '图片与视频') return files.some(f => f.media)
  if (tab.value === '链接') return /https?:\/\//i.test(m.body) || /href=["']https?:\/\//i.test(m.richBody || '')
  return true
}
function currentHits(items: Hit[]) {
  const live = new Map(props.rows.map(m => [m.seq, m]))
  return items.filter(hit => {
    if (deletedSeqs.has(hit.message.seq)) return false
    const current = live.get(hit.message.seq)
    return !current || (!current.recalled && current.revision <= hit.message.revision)
  }).map(hit => {
    if (hit.message.replySeq && deletedSeqs.has(hit.message.replySeq)) {
      return {
        ...hit,
        message: {
          ...hit.message,
          quoteDeleted: true,
          quote: '原消息已删除',
          quoteFileName: null,
          quoteMediaType: null,
          quoteFileIdx: null,
        },
      }
    }
    const reply = hit.message.replySeq && live.get(hit.message.replySeq)
    return reply && reply.recalled ? { ...hit, message: { ...hit.message, quote: null } } : hit
  })
}
watch(() => props.rows, () => { hits.value = currentHits(hits.value) })
watch(
  () => store.messageDeleteSignal,
  (signal) => {
    if (!signal || signal.roomId !== props.room.id || !signal.seqs.length) return
    for (const seq of signal.seqs) deletedSeqs.add(seq)
    hits.value = currentHits(hits.value)
  },
)
function excerpt(hit: Hit) {
  const cleanBody = plainPreview(hit.message.body)
  const text = [cleanBody, ...hit.files.map(f => f.name)].filter(Boolean).join(' · ')
  const term = query.value.trim()
  const at = term ? text.toLowerCase().indexOf(term.toLowerCase()) : -1
  if (at < 0) return [text.slice(0, 200)]
  return [(at > 30 ? '…' : '') + text.slice(Math.max(0, at - 30), at), text.slice(at, at + term.length), text.slice(at + term.length, at + term.length + 120)]
}
// Room sequences increase with server time. Seek to the end of a selected
// day using the existing membership-scoped cursor, even for years of history.
// Tolerates soft-deleted sequence holes without aborting binary search or looping.
async function dayEnd(day: string, key: number) {
  const latest = props.rows[props.rows.length - 1]
  if (latest?.seq === props.room.lastSeq && latest.createdAt.slice(0, 10) <= day) return undefined
  let low = props.room.joinedSeq
  let high = props.room.lastSeq + 1
  while (high > low + 1 && generation === key) {
    const mid = Math.floor((low + high) / 2)
    const page = await messages(props.room.id, mid + 1)
    const last = page.messages[page.messages.length - 1]
    if (!last) {
      // No visible messages exist with seq <= mid (all deleted/empty); advance lower bound safely.
      low = mid
      continue
    }
    if (last.seq > mid) return undefined
    const match = [...page.messages].reverse().find(m => m.createdAt.slice(0, 10) <= day)
    if (match && match !== last) return match.seq + 1
    if (match) {
      low = mid
    } else {
      const nextHigh = Math.min(page.messages[0]!.seq, mid)
      if (nextHigh >= high) return undefined
      high = nextHigh
    }
  }
  return high
}
async function load() {
  const key = generation
  const el = list.value
  const scrollTop = el?.scrollTop || 0
  const height = el?.scrollHeight || 0
  const initial = before === undefined
  loading.value = true
  error.value = ''
  try {
    if (initial && date.value && props.room.lastSeq - props.room.joinedSeq > 60) {
      const cursor = await dayEnd(date.value, key)
      if (generation !== key) return
      before = cursor
    }
    // The room API searches body and all attachment names before pagination.
    // Bound sparse-filter requests and leave the cursor available for continuing.
    for (let n = 0; n < 3; n++) {
      const page = await messages(props.room.id, before, query.value.trim() || undefined)
      if (generation !== key) return
      const visible = store.applyRecalls(props.room, page)
      const batch = visible.messages.filter(m => !m.recalled && !deletedSeqs.has(m.seq) && m.seq > props.room.joinedSeq && (!before || m.seq < before))
      const found = batch.map(message => ({ message, files: parts(visible, message) })).filter(matches)
      const first = visible.messages[0]
      more.value = !!first && visible.messages.length === 60 && first.seq > props.room.joinedSeq + 1 &&
        (before === undefined || first.seq < before) && (!date.value || first.createdAt.slice(0, 10) >= date.value)
      if (first) before = first.seq
      hits.value = currentHits([...found, ...hits.value])
      if (found.length || !more.value) break
    }
  } catch (e) {
    if (key !== generation) return
    const reason = e as { status?: number; response?: { status?: number } }
    const status = reason?.status ?? reason?.response?.status
    if (status && [401, 403, 404].includes(status)) {
      hits.value = []
      more.value = false
      before = undefined
      void store.refresh()
    }
    error.value = '聊天记录加载失败'
  } finally {
    if (key === generation) {
      loading.value = false
      await nextTick()
      if (el && key === generation) el.scrollTop = initial ? el.scrollHeight : scrollTop + el.scrollHeight - height
    }
  }
}
function earlier() {
  if (list.value?.scrollTop === 0 && more.value && !loading.value && !error.value && hits.value.length) void load()
}
function pickDate(event: MouseEvent) {
  try { (event.target as HTMLInputElement).showPicker?.() } catch { /* Native input handles the click. */ }
}
function clearQuery() {
  if (!query.value) return
  query.value = ''
  field.value?.focus()
}
function onSearchEsc() {
  if (query.value) clearQuery()
  else emit('close')
}
function reset(delay = 0) {
  generation++
  clearTimeout(timer)
  before = undefined
  more.value = false
  error.value = ''
  hits.value = []
  selected.value = 0
  loading.value = true
  if (delay) timer = setTimeout(load, delay)
  else void load()
}
watch(query, () => reset(230))
watch([sender, date, tab], () => reset())
onMounted(() => { field.value?.focus(); reset() })
onBeforeUnmount(() => { generation++; clearTimeout(timer) })
</script>

<template>
  <aside class="im-drawer chat-history" aria-label="查找聊天记录" @keydown.esc.stop="emit('close')">
    <header class="im-row"><b class="im-grow">查找聊天记录</b>
      <button type="button" class="im-icon" aria-label="关闭聊天记录" @click="emit('close')"><i class="ri-close-line" /></button>
    </header>
    <nav aria-label="聊天记录类型">
      <button v-for="name in tabs" :key="name" type="button" :aria-pressed="tab === name" @click="tab = name">{{ name }}</button>
    </nav>
    <form role="search" @submit.prevent="reset()">
      <i class="ri-search-2-line" aria-hidden="true" />
      <input
        ref="field"
        v-model="query"
        type="search"
        aria-label="搜索聊天记录"
        placeholder="搜索聊天记录"
        maxlength="120"
        @keydown.esc.stop="onSearchEsc"
      />
      <button
        v-if="query"
        type="button"
        class="search-clear"
        aria-label="清除搜索"
        @click="clearQuery"
      >
        <i class="ri-close-circle-line" aria-hidden="true" />
      </button>
    </form>
    <div class="filters">
      <select v-model="sender" :class="{ active: !!sender }" aria-label="发送人">
        <option value="">发送人</option>
        <option v-for="p in people" :key="p.memberId" :value="p.memberId">{{ p.memberId === member ? '我' : p.name }}</option>
      </select>
      <label :class="{ filtered: date }"><span v-if="!date">日期 <i class="ri-arrow-down-s-line" /></span>
        <input v-model="date" type="date" aria-label="日期" @click="pickDate" />
      </label>
      <button v-if="sender || date" type="button" class="clear" @click="sender = ''; date = ''">重置</button>
    </div>
    <div ref="list" class="im-scroll im-grow history-list" :aria-busy="loading" @scroll.passive="earlier">
      <p v-if="error" role="alert">{{ error }} <button type="button" @click="load">重试</button></p>
      <p v-else-if="loading" role="status">正在查找…</p>
      <p v-else-if="more"><button type="button" @click="load">{{ hits.length ? '加载更早记录' : '本页没有匹配，继续查找更早记录' }}</button></p>
      <p v-else-if="!hits.length" role="status">没有匹配的聊天记录</p>
      <button v-for="hit in hits" :key="hit.message.seq" class="history-hit" type="button"
        :aria-current="selected === hit.message.seq" @click="selected = hit.message.seq; emit('locate', selected)">
        <small><span class="im-clip" :class="{ mine: hit.message.senderId === member }">{{ hit.message.author }}</span>
          <time :datetime="hit.message.createdAt">{{ formatChatDateTime(hit.message.createdAt) }}</time></small>
        <span v-if="hit.message.quoteDeleted || hit.message.quote" class="quote">{{ hit.message.quoteDeleted ? '原消息已删除' : `${hit.message.quoteAuthor ?? ''} ${plainPreview(hit.message.quote ?? '')}`.trim() }}</span>
        <span class="snippet"><i v-if="hit.files.length" :class="hit.files[0]?.media ? 'ri-image-line' : 'ri-attachment-line'" />
          <template v-for="(part, index) in excerpt(hit)" :key="index"><mark v-if="index === 1">{{ part }}</mark><template v-else>{{ part }}</template></template>
        </span>
      </button>
    </div>
  </aside>
</template>

<style scoped>
.im-drawer.chat-history {
  padding: 12px 14px 0;
  background: var(--wao-bg-card);
  color: var(--wao-text);
  gap: 10px;
  min-height: 0;
  overflow-y: auto;
  overflow-x: hidden;
}
.chat-history nav, .filters, .history-hit small, form {
  display: flex;
  align-items: center;
  gap: 8px;
}
.chat-history nav {
  border-bottom: 1px solid var(--wao-line);
  gap: 16px;
  overflow-x: auto;
}
.chat-history nav button {
  position: relative;
  padding: 0 0 9px;
  border: 0;
  background: transparent;
  cursor: pointer;
  white-space: nowrap;
  color: var(--wao-text-3);
}
.chat-history nav button:hover {
  color: var(--wao-text);
}
.chat-history nav button[aria-pressed=true] {
  color: var(--wao-text);
  font-weight: 600;
}
.chat-history nav button[aria-pressed=true]::after {
  content: '';
  position: absolute;
  inset: auto 0 0;
  height: 2px;
  background: var(--wao-text);
  border-radius: var(--wao-radius-pill);
}
form {
  margin: 0;
  padding: 0 8px 0 10px;
  border-radius: var(--wao-radius-control);
  color: var(--wao-text-3);
  background: var(--wao-bg-sub);
  border: 1px solid var(--wao-line-control);
}
form:focus-within {
  border-color: var(--wao-primary);
}
.chat-history form input {
  flex: 1;
  min-width: 0;
  color: var(--wao-text);
  outline: none;
  background: transparent;
  border: 0;
  height: 34px;
  font: inherit;
}
.search-clear {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  padding: 0;
  border: 0;
  border-radius: var(--wao-radius-pill);
  background: transparent;
  color: var(--wao-text-3);
  cursor: pointer;
}
.search-clear:hover {
  background: var(--wao-bg-hover);
  color: var(--wao-text);
}
.filters { flex-wrap: wrap; }
.filters select, .filters label {
  max-width: 45%;
  min-height: 30px;
  position: relative;
  border: 1px solid var(--wao-line-control);
  font: inherit;
  color: var(--wao-text-2);
  padding: 4px 8px;
  border-radius: var(--wao-radius-control);
  background-color: var(--wao-bg-sub);
  cursor: pointer;
}
.filters select.active, .filters label.filtered {
  border-color: var(--wao-line-strong);
  background-color: var(--wao-bg-hover);
  color: var(--wao-text);
}
.filters select {
  padding-right: 28px;
  overflow: hidden;
  text-overflow: ellipsis;
}
.filters label { display: flex; align-items: center; max-width: 100%; }
.filters input { color: inherit; background: transparent; border: none; font: inherit; cursor: pointer; }
.filters label:not(.filtered) input { opacity: 0; position: absolute; inset: 0; width: 100%; }
.filters label:focus-within { outline: 2px solid var(--wao-primary); }
.chat-history .history-list { flex: 1 1 auto; min-height: 80px; overflow-anchor: none; }
.history-list p { padding: 12px 0; text-align: center; color: var(--wao-text-3); }
.history-list p button, .filters button.clear {
  border: 0;
  background: transparent;
  cursor: pointer;
  color: var(--wao-text-2);
  text-decoration: underline;
  text-underline-offset: 2px;
}
.history-list p button:hover, .filters button.clear:hover {
  color: var(--wao-text);
}
.mine {
  color: var(--wao-text);
  font-weight: 600;
}
.chat-history button.history-hit {
  display: block;
  text-align: left;
  padding: 10px 10px;
  width: 100%;
  border: 1px solid transparent;
  background: transparent;
  cursor: pointer;
  border-radius: var(--wao-radius-control);
  color: var(--wao-text);
  overflow-wrap: anywhere;
}
.chat-history button.history-hit:hover {
  background: var(--wao-bg-hover);
}
.chat-history button.history-hit[aria-current=true] {
  background: var(--wao-bg-hover);
  border-color: var(--wao-line-strong);
  color: var(--wao-text);
}
mark {
  background: var(--wao-warning-bg);
  color: var(--wao-text);
  border-radius: var(--wao-radius-checkbox);
  padding: 0 2px;
}
.history-hit small {
  margin-bottom: 4px;
  color: var(--wao-text-3);
}
.history-hit time { flex: none; }
.history-hit .quote {
  display: block;
  padding: 5px 8px;
  margin-bottom: 5px;
  background: var(--wao-bg-sub);
  color: var(--wao-text-3);
  border-radius: var(--wao-radius-control);
}
.history-hit .snippet, .history-hit .quote {
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 3;
  overflow: hidden;
}
</style>
