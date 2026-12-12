<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { toast } from '@/composables/toast'
import SettingsDialogShell from '@/components/ui/SettingsDialogShell.vue'
import WaoButton from '@/components/ui/WaoButton.vue'
import ConfirmActionDialog from '@/components/ui/ConfirmActionDialog.vue'
import { useConfirmAction } from '@/composables/confirmAction'
import FileReader from './FileReader.vue'
import FileTree from './FileTree.vue'
import type { Anchor, Disk, Entry } from './fileText'

const { confirmation, confirmAction, dismissConfirmation } = useConfirmAction()
const native = window.waoLocalFile!
const reader = ref<InstanceType<typeof FileReader>>()
const tree = ref<Entry[]>([]),
  current = ref<Entry>(),
  disk = ref<Disk>()
const query = ref(''),
  buffer = ref(''),
  status = ref(''),
  error = ref('')
const editing = ref(false),
  conflict = ref(false),
  busy = ref(false),
  side = ref(true)
const anchor = ref<Anchor>(),
  comparison = ref<{ name: string; text: string }>()
const dirty = computed(() => !!disk.value && buffer.value !== disk.value.text)
const original = computed(
  () => comparison.value?.text ?? (dirty.value || conflict.value ? disk.value?.text : undefined),
)
const title = computed(() => current.value?.name || tree.value[0]?.name || '本地文件')
const visible = computed(() => tree.value.length > 0)
const results = ref<Entry[]>()
const partial = ref(false)
watch(query, () => {
  results.value = undefined
  partial.value = false
})
async function search() {
  const term = query.value.trim()
  if (!term) return
  await action(async () => {
    const found: Entry[] = []
    let more = false
    for (const item of tree.value) {
      if (!item.dir) {
        if (item.name.toLowerCase().includes(term.toLowerCase())) found.push(item)
        continue
      }
      const hit = await native<{ items: Entry[]; partial: boolean }>({
        op: 'search',
        id: item.id,
        query: term,
      })
      if (term !== query.value.trim()) return
      more ||= hit.partial
      found.push(...hit.items)
    }
    results.value = found
    partial.value = more
  })
}
const entries = computed(() => {
  if (results.value) return results.value
  const q = query.value.trim().toLowerCase()
  if (!q) return tree.value
  const found: Entry[] = []
  function visit(nodes: Entry[]) {
    for (const n of nodes) {
      if (n.name.toLowerCase().includes(q)) found.push(n)
      if (n.children) visit(n.children)
    }
  }
  visit(tree.value)
  return found
})
let base = '',
  timer: ReturnType<typeof setTimeout> | undefined,
  disposed = false
let writes: Promise<void> = Promise.resolve()
let pending = false
function flush() {
  clearTimeout(timer)
  const id = current.value?.id
  if (!pending || !id) return writes
  const text = buffer.value
  const draft = dirty.value ? { text, version: base } : null
  writes = writes
    .catch(() => {})
    .then(() => native<void>({ op: 'draft', id, draft }))
    .then(() => {
      if (current.value?.id === id && text === buffer.value) {
        pending = false
        status.value = draft ? '草稿已保存在本机' : ''
      }
    })
  return writes
}
function fail(e: unknown) {
  const msg = e instanceof Error ? e.message : String(e)
  if (visible.value) error.value = msg
  else toast(msg, 'ri-error-warning-line')
}
function edit(value: string) {
  buffer.value = value
  pending = true
  status.value = '正在保存草稿…'
  clearTimeout(timer)
  timer = setTimeout(() => {
    void flush().catch(fail)
  }, 250)
}
async function action(run: () => Promise<void>) {
  if (busy.value || disposed) return
  busy.value = true
  error.value = ''
  try {
    await nextTick()
    await flush()
    if (!disposed) await run()
  } catch (e) {
    fail(e)
  } finally {
    busy.value = false
    if (queuedInbox) {
      queuedInbox = false
      void open('inbox')
    }
  }
}
const loading = new Set<string>()
async function list(item: Entry) {
  if (item.children || loading.has(item.id)) return
  loading.add(item.id)
  try {
    const rows = await native<Entry[]>({ op: 'list', id: item.id })
    item.children = rows.sort(
      (a, b) =>
        Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name, 'zh', { numeric: true }),
    )
  } catch (e) {
    fail(e)
  } finally {
    loading.delete(item.id)
  }
}
async function show(item: Entry, link?: Anchor) {
  const data = await native<Disk>({ op: 'read', id: item.id })
  if (disposed) return
  const draft = data.draft?.text !== data.text ? data.draft : undefined
  instance.value++
  current.value = item
  disk.value = data
  base = draft?.version ?? data.version
  buffer.value = draft?.text ?? data.text
  editing.value = !!draft && !data.reason
  conflict.value = base !== data.version
  comparison.value = undefined
  anchor.value = link
  status.value = draft ? '已恢复本机草稿' : ''
  if (link && (link.version !== data.version || draft))
    status.value += ' 引用后内容可能已变动，请核对行号'
  if (conflict.value) {
    await nextTick()
    reader.value?.compare()
  }
}
async function open(op: string, token?: string, link?: Anchor) {
  await action(async () => {
    let nodes: Entry[]
    if (op === 'inbox') nodes = await native<Entry[]>({ op })
    else {
      const entry = await native<Entry | null>({ op, id: token })
      nodes = entry ? [entry] : []
    }
    if (!nodes.length || disposed) return
    query.value = ''
    for (const n of nodes) if (n.dir) n.open = true
    tree.value.push(...nodes)
    side.value = true
    if (!nodes[0]!.dir) await show(nodes[0]!, link)
    if (nodes.length === 1 && nodes[0]!.dir && !disk.value) {
      const root = tree.value[tree.value.length - 1]!
      await list(root)
      const welcome =
        root.children?.find((n) => /^skill\.md$/i.test(n.name)) ??
        root.children?.find((n) => /^readme\.md$/i.test(n.name))
      if (welcome && !welcome.dir) await show(welcome)
    }
  })
}
async function save() {
  if (conflict.value || !dirty.value || disk.value?.reason || !current.value) return
  await action(async () => {
    const result = await native<{ version: string; conflict?: Disk }>({
      op: 'save',
      id: current.value!.id,
      text: buffer.value,
      version: base,
    })
    comparison.value = undefined
    if (result.conflict) {
      disk.value = result.conflict
      conflict.value = true
      await nextTick()
      reader.value?.compare()
      return
    }
    base = result.version
    disk.value = { ...disk.value!, version: base, text: buffer.value, draft: undefined }
    status.value = '已保存到原文件'
  })
}
function discard() {
  const file = current.value
  if (!file) return
  confirmAction({
    title: '放弃本机草稿？',
    description: '将重新读取「' + file.name + '」的磁盘内容，当前草稿无法恢复。',
    confirmLabel: '放弃草稿',
    run: async () => {
      if (busy.value || current.value?.id !== file.id) throw Error('当前文件已变更')
      busy.value = true
      try {
        await flush()
        const data = await native<Disk>({ op: 'read', id: file.id })
        await native({ op: 'draft', id: file.id, draft: null })
        disk.value = { ...data, draft: undefined }
        base = data.version
        editing.value = false
        buffer.value = data.text
        conflict.value = false
        comparison.value = undefined
        status.value = '已载入磁盘版本'
        instance.value++
      } finally {
        busy.value = false
      }
    },
  })
}
const instance = ref(0)
function keepDraft() {
  void action(async () => {
    const data = disk.value!
    await native({
      op: 'draft',
      id: current.value!.id,
      draft: { text: buffer.value, version: data.version },
    })
    base = data.version
    conflict.value = false
    comparison.value = undefined
    reader.value?.sourceMode()
    status.value = '请核对草稿后保存'
  })
}
function compare() {
  void action(async () => {
    const other = await native<Entry | null>({ op: 'pick' })
    if (!other) return
    const data = await native<Disk>({ op: 'read', id: other.id })
    comparison.value = { name: other.name, text: data.text }
    await nextTick()
    reader.value?.compare()
  })
}
function close() {
  void action(async () => {
    await native({ op: 'release' })
    tree.value = []
    disk.value = undefined
    current.value = undefined
    buffer.value = ''
    comparison.value = undefined
    status.value = ''
  })
}
let queuedInbox = false
function receive(e: Event) {
  const { detail } = e as CustomEvent<string | { id: string; anchor: Anchor }>
  if (detail === 'inbox' && busy.value) {
    queuedInbox = true
    return
  }
  if (typeof detail === 'string') void open(detail)
  else void open('locate', detail.id, detail.anchor)
}
function shortcut(e: KeyboardEvent) {
  if (
    confirmation.value ||
    !visible.value ||
    !(e.metaKey || e.ctrlKey) ||
    e.key.toLowerCase() !== 's'
  )
    return
  e.preventDefault()
  void save()
}
function guard(e: Event) {
  if (busy.value || pending) e.preventDefault()
}
function commit(e: Event) {
  const request = e as CustomEvent
  request.detail.waitUntil(busy.value ? Promise.reject(Error('请等待本地文件操作完成')) : flush())
}
onMounted(() => {
  window.addEventListener('wao-file-open', receive)
  window.addEventListener('wao-file-before-lock', commit)
  window.addEventListener('wao-save-before-refresh', commit)
  window.addEventListener('beforeunload', guard)
  window.addEventListener('keydown', shortcut)
  void open('inbox')
})
onBeforeUnmount(() => {
  disposed = true
  clearTimeout(timer)
  window.removeEventListener('wao-file-open', receive)
  window.removeEventListener('wao-file-before-lock', commit)
  window.removeEventListener('wao-save-before-refresh', commit)
  window.removeEventListener('beforeunload', guard)
  window.removeEventListener('keydown', shortcut)
})
</script>
<template>
  <SettingsDialogShell
    v-if="visible"
    :title="title"
    icon="ri-file-code-line"
    appearance="compact"
    width="1260px"
    height="min(900px,94dvh)"
    :close-disabled="busy"
    @close="close"
  >
    <div class="local-bar">
      <WaoButton variant="ghost" :aria-pressed="side" @click="side = !side"
        ><i class="ri-layout-left-line" />文件树</WaoButton
      >
      <WaoButton variant="ghost" :disabled="busy" @click="open('pick')">打开文件</WaoButton>
      <WaoButton variant="ghost" :disabled="busy" @click="open('folder')">打开文件夹</WaoButton>
      <WaoButton v-if="disk && !conflict" variant="ghost" :disabled="busy" @click="compare"
        >对比文件</WaoButton
      >
      <span role="status">{{ busy ? '正在处理…' : status }}</span>
      <WaoButton v-if="dirty && !conflict" variant="ghost" :disabled="busy" @click="discard"
        >放弃草稿</WaoButton
      >
      <WaoButton
        v-if="editing && !conflict"
        variant="primary"
        :disabled="busy || !dirty"
        @click="save"
        >保存 ⌘S</WaoButton
      >
    </div>
    <div v-if="error" role="alert" class="notice">
      {{ error }} <button @click="error = ''">知道了</button>
    </div>
    <div v-if="disk?.reason" class="notice">只读 · {{ disk.reason }}</div>
    <div v-if="conflict" class="notice" role="alert">
      磁盘版本已改变。红色为磁盘内容，绿色为草稿，原文件未覆盖。
      <WaoButton :disabled="busy" @click="reader?.compare()">查看差异</WaoButton>
      <WaoButton v-if="!disk?.reason" :disabled="busy" @click="keepDraft"
        >保留草稿继续编辑</WaoButton
      >
      <WaoButton :disabled="busy" @click="discard">放弃草稿，载入磁盘版</WaoButton>
    </div>
    <div v-else-if="comparison" class="notice">
      对比基准 · {{ comparison.name }} {{ comparison.text === buffer ? '（内容相同）' : '' }}
      <button @click="comparison = undefined">结束对比</button>
    </div>
    <div class="local-files">
      <aside v-if="side">
        <input
          v-model="query"
          type="search"
          placeholder="输入文件名，回车搜索"
          aria-label="搜索文件名"
          @keydown.enter.prevent="search"
        />
        <small v-if="partial">仅显示部分结果，可缩小目录范围</small>
        <FileTree
          :items="entries"
          :current="current?.id"
          @load="list"
          @choose="action(() => show($event))"
        />
        <small v-if="!entries.length">无匹配文件</small>
      </aside>
      <FileReader
        v-if="disk && current"
        :key="instance"
        ref="reader"
        :name="current.name"
        :text="buffer"
        :anchor="anchor"
        :source="{ local: current.id, version: base }"
        :editable="!disk.reason && !busy"
        :editing="editing"
        :original="original"
        @begin="editing = true"
        @edit="edit"
      />
      <div v-else class="empty">从目录中选择文件，内容仅在本机读取。</div>
    </div>
    <div v-if="disk" class="local-status">
      UTF-8{{ disk.bom ? ' BOM' : '' }} · {{ disk.crlf ? 'CRLF' : 'LF' }} ·
      {{ editing ? (dirty ? '未写回原文件' : '编辑中') : '阅读模式' }}
    </div>
    <ConfirmActionDialog v-if="confirmation" :action="confirmation" @close="dismissConfirmation" />
  </SettingsDialogShell>
</template>
<style scoped>
.local-bar,
.notice,
.local-status {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--wao-space-1);
  padding: var(--wao-space-1);
  color: var(--wao-text-3);
  font-size: var(--wao-font-help);
  border-bottom: 1px solid var(--wao-line);
}
.local-bar span {
  flex: 1;
  text-align: right;
}
.local-files {
  display: flex;
  min-height: 0;
  flex: 1;
}
.local-files aside {
  width: min(26%, 300px);
  overflow: auto;
  background: var(--wao-bg-sub);
  padding: var(--wao-space-1);
  border-right: 1px solid var(--wao-line);
}
.local-files input {
  box-sizing: border-box;
  width: 100%;
  padding: var(--wao-space-1);
  background: var(--wao-bg-card);
  color: var(--wao-text);
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-control);
}
.empty {
  margin: auto;
  color: var(--wao-text-3);
}
.notice {
  background: var(--wao-warning-bg);
  color: var(--wao-warning-strong);
  overflow-wrap: anywhere;
}
.notice button {
  color: inherit;
  cursor: pointer;
}
.local-status {
  justify-content: flex-end;
  border-top: 1px solid var(--wao-line);
}
</style>
