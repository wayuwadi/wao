<script setup lang="ts">
import { useSaveBeforeRefresh } from '@/composables/saveBeforeRefresh'
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import {
  getSyncOverview,
  getSyncProgress,
  saveSyncSettings,
  runSync,
  runKnowledgeSync,
  getSyncSource,
  type SyncSettings,
  type SyncModule,
  type SyncRun,
  type SyncItem,
  type SyncSource,
} from '@/api/weknoraSync'

const route = useRoute()
const form = reactive<SyncSettings>({
  kbId: '',
  modules: [],
  batchLimit: 20,
  syncDeletes: true,
  enabled: true,
  liveSync: true,
  time: '02:00',
  revision: 0,
})
const apiKey = ref('')
const customSchedule = ref(false)
const sourceLoading = ref(false)
const sourceKey = ref('')
let sourceGeneration = 0
const catalog = ref<SyncModule[]>([]),
  runs = ref<SyncRun[]>([]),
  items = ref<SyncItem[]>([])
const configured = ref(false),
  hasKey = ref(false),
  loading = ref(true),
  saving = ref(false),
  triggering = ref(false),
  ready = ref(false)
const error = ref(''),
  notice = ref(''),
  savedSignature = ref(''),
  pollError = ref(''),
  source = ref<SyncSource | null>(null),
  sourceError = ref('')
const signature = () => JSON.stringify(form)
const dirty = computed(
  () => ready.value && (signature() !== savedSignature.value || apiKey.value.length > 0),
)
const active = computed(() => runs.value.some((r) => ['queued', 'running'].includes(r.status)))
const selectedCount = computed(() =>
  catalog.value.filter((m) => form.modules.includes(m.id)).reduce((n, m) => n + m.count, 0),
)
const latest = computed(() => runs.value[0])
let draftKey = 'wao-weknora-sync-draft-v1'
let timer: ReturnType<typeof setTimeout> | undefined
let disposed = false
const stateLabel = (s: string) =>
  ({
    queued: '等待执行',
    running: '同步中',
    completed: '本轮完成',
    backlog: '仍有待处理',
    partial: '部分失败',
    failed: '失败',
    synced: '已传输',
    pending: '待处理',
    creating: '正在创建',
    updating: '正在更新',
    uncertain: '待核对',
  })[s] || s
const timeLabel = (s: string | null) =>
  s ? new Date(s).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false }) : '—'
function persistDraft() {
  if (!ready.value) return
  try {
    if (dirty.value) localStorage.setItem(draftKey, JSON.stringify(form))
    else localStorage.removeItem(draftKey)
  } catch {
    notice.value = '浏览器无法保存草稿，请在离开前保存设置'
  }
}
watch(form, persistDraft, { deep: true })
async function load() {
  loading.value = true
  error.value = ''
  try {
    const data = await getSyncOverview()
    draftKey = 'wao-weknora-sync-draft-v1:' + data.ownerId
    catalog.value = data.catalog
    runs.value = data.runs
    items.value = data.items
    configured.value = data.configured
    hasKey.value = !!data.settings.hasKey
    ready.value = false
    Object.assign(form, {
      ...form,
      ...data.settings,
      modules: data.settings.modules ?? data.catalog.map((m) => m.id),
    })
    customSchedule.value=!!data.settings.customSchedule
    delete form.customSchedule
    delete form.hasKey
    delete form.nextFireAt
    savedSignature.value = signature()
    try {
      const raw = localStorage.getItem(draftKey)
      if (raw) {
        const draft = JSON.parse(raw)
        if (draft.revision === form.revision) {
          for (const key of [
            'kbId',
            'modules',
            'batchLimit',
            'syncDeletes',
            'enabled',
            'liveSync',
            'time',
            'revision',
          ] as const) {
            if (key in draft) Object.assign(form, { [key]: draft[key] })
          }
          notice.value = '已恢复未保存的配置草稿；API Key 不保存在浏览器中'
        } else notice.value = '服务端配置已更新，旧草稿未自动覆盖，请核对设置'
      }
    } catch {
      notice.value = '草稿无法读取，已加载服务端设置'
    }
    ready.value = true
  } catch (e) {
    error.value = e instanceof Error ? e.message : '读取失败，请重试'
  } finally {
    loading.value = false
  }
}
async function save() {
  saving.value = true
  error.value = ''
  notice.value = ''
  try {
    await saveSyncSettings({ ...form, apiKey: apiKey.value })
    apiKey.value = ''
    localStorage.removeItem(draftKey)
    ready.value = false
    await load()
    notice.value = '设置已保存，连接已验证'
  } catch (e) {
    error.value = e instanceof Error ? e.message : '保存失败，草稿已保留'
  } finally {
    saving.value = false
  }
}
async function trigger(knowledgeOnly = false) {
  triggering.value = true
  error.value = ''
  try {
    await (knowledgeOnly ? runKnowledgeSync() : runSync())
    notice.value = '同步已入队，可以离开此页；进度会自动刷新'
    await poll(false)
  } catch (e) {
    error.value = e instanceof Error ? e.message : '触发失败，请重试'
  } finally {
    triggering.value = false
  }
}
async function poll(schedule = true) {
  if (disposed) return
  if (configured.value) {
    try {
      const data = await getSyncProgress()
      runs.value = data.runs
      items.value = data.items
      pollError.value = ''
    } catch (e) {
      if (
        (e as { response?: { status?: number } })?.response?.status === 401 ||
        (e as { response?: { status?: number } })?.response?.status === 403
      ) {
        ready.value = false
        configured.value = false
        catalog.value = []
        runs.value = []
        items.value = []
        source.value = null
        apiKey.value = ''
      }
      pollError.value = '进度刷新失败，正在重试；配置草稿不受影响'
    }
  }
  if (schedule && !disposed) timer = setTimeout(() => void poll(), 5000)
}
async function showSource(key: string) {
  const generation = ++sourceGeneration
  sourceKey.value = key
  sourceLoading.value = true
  source.value = null
  sourceError.value = ''
  try {
    const result = await getSyncSource(key)
    if (generation === sourceGeneration) source.value = result
  } catch (e) {
    if (generation === sourceGeneration) sourceError.value = e instanceof Error ? e.message : '来源读取失败'
  } finally {
    if (generation === sourceGeneration) sourceLoading.value = false
  }
}
function closeSource() {
  sourceGeneration++
  sourceLoading.value = false
  source.value = null
  sourceError.value = ''
}
function toggleAll() {
  form.modules = form.modules.length === catalog.value.length ? [] : catalog.value.map((m) => m.id)
}
function beforeUnload(e: BeforeUnloadEvent) {
  if (dirty.value) {
    e.preventDefault()
    e.returnValue = ''
  }
}
watch(
  () => route.query.source,
  (key) => {
    if (typeof key === 'string') void showSource(key)
  },
  { immediate: true },
)
onMounted(async () => {
  window.addEventListener('beforeunload', beforeUnload)
  await load()
  void poll()
})
onBeforeUnmount(() => {
  disposed = true
  if (timer) {
    clearTimeout(timer)
    timer = undefined
  }
  window.removeEventListener('beforeunload', beforeUnload)
})
useSaveBeforeRefresh(async () => { if (dirty.value) await save() })
</script>
<template>
  <main class="sync-panel">
    <header class="sync-header">
      <h1>内容同步</h1>
      <div class="sync-actions">
        <button
          type="button"
          :disabled="!configured || dirty || active || triggering || loading"
          @click="trigger(true)"
        >
          同步知识库、小记与记忆
        </button>
        <button
          type="button"
          class="primary"
          :disabled="!configured || dirty || active || triggering || loading"
          @click="trigger(false)"
        >
          <i class="ri-refresh-line" aria-hidden="true"></i
          >{{ active ? '同步执行中' : triggering ? '正在入队' : '立即同步' }}
        </button>
      </div>
    </header>
    <p v-if="error" role="alert" class="alert error">
      {{ error }} <button v-if="!ready" type="button" @click="load">重新加载</button>
    </p>
    <p v-if="notice" role="status" class="alert">{{ notice }}</p>
    <p v-if="pollError" role="status" class="alert error">{{ pollError }}</p>
    <div v-if="loading && !ready" class="empty" aria-busy="true"></div>
    <template v-if="ready">
      <div class="stats">
        <article>
          <span>已选来源记录</span><strong>{{ selectedCount.toLocaleString() }}</strong
          ><small>长正文按段拆分</small>
        </article>
        <article>
          <span>最近一轮传输</span><strong>{{ latest?.uploaded ?? 0 }}</strong
          ><small>{{ latest ? stateLabel(latest.status) : '尚未运行' }}</small>
        </article>
        <article>
          <span>待下轮处理</span><strong>{{ latest?.remaining ?? '—' }}</strong
          ><small>未运行时待核对</small>
        </article>
        <article>
          <span>及时 / 夜间计划</span><strong>{{ form.liveSync ? '每分钟' : '已暂停' }} / {{ form.enabled ? form.time : '已暂停' }}</strong
          ><small>北京时间 · {{ dirty ? '未保存修改' : '已保存' }}</small>
        </article>
      </div>
      <div class="columns">
        <section class="card">
          <h2>连接与计划</h2>
          <p v-if="customSchedule" class="alert">自动化任务中已有自定义计划；保存本页会改为每天指定时间。</p>
          <fieldset :disabled="saving || active">
            <label class="field"
              >目标知识库 ID<input
                v-model.trim="form.kbId"
                placeholder="WeKnora 知识库 UUID"
                autocomplete="off"
            /></label>
            <label class="field"
              >WeKnora API Key<input
                v-model="apiKey"
                type="password"
                :placeholder="
                  hasKey
                    ? '已保存；留空保持现有 Key'
                    : '输入目标库读写专用 Key'
                "
                autocomplete="new-password"
            /></label>
            <div class="form-row">
              <label class="field"
                >夜间时间（北京时间）<input v-model="form.time" type="time" /></label
              ><label class="field"
                >每轮写入上限<input
                  v-model.number="form.batchLimit"
                  type="number"
                  min="1"
                  max="100"
              /></label>
            </div>
            <label class="check"><input v-model="form.liveSync" type="checkbox" />知识库、小记与已选记忆每分钟检查更新</label>
            <label class="check"
              ><input v-model="form.enabled" type="checkbox" />启用每天夜间自动同步</label
            >
            <label class="check"
              ><input
                v-model="form.syncDeletes"
                type="checkbox"
              />同步删除与取消范围</label
            >
          </fieldset>
          <div class="save-row">
            <span>{{ saving ? '正在验证并保存…' : dirty ? '有未保存的修改' : '设置已保存' }}</span
            ><button
              type="button"
              class="save-btn"
              :disabled="saving || active || !form.modules.length"
              @click="save"
            >
              {{ saving ? '保存中…' : '保存并验证连接' }}
            </button>
          </div>
          <p v-if="active" class="muted">本轮同步完成后可修改设置。</p>
        </section>
        <section class="card scope">
          <div class="section-title">
            <h2>同步范围</h2>
            <button type="button" :disabled="saving || active" @click="toggleAll">
              {{ form.modules.length === catalog.length ? '取消全选' : '全选' }}
            </button>
          </div>
          <div class="module-list">
            <label v-for="module in catalog" :key="module.id" class="module"
              ><input
                v-model="form.modules"
                type="checkbox"
                :value="module.id"
                :disabled="saving || active"
              /><span
                ><b>{{ module.label }}</b
                ><small>{{ module.scope }}</small></span
              ><em>{{ module.count.toLocaleString() }}</em></label
            >
          </div>
        </section>
      </div>
      <section class="card">
        <div class="section-title">
          <h2>运行记录</h2>
          <a href="/automation">查看定时任务 ↗</a>
        </div>
        <p v-if="!runs.length" class="empty">暂无运行记录</p>
        <div v-else class="table-wrap">
          <table>
            <thead>
              <tr>
                <th>开始时间（北京时间）</th>
                <th>方式</th>
                <th>状态</th>
                <th>传输 / 未变化 / 移除</th>
                <th>待处理 / 传输失败</th>
                <th>说明</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="run in runs" :key="run.id">
                <td>{{ timeLabel(run.created_at) }}</td>
                <td>{{ run.trigger_type === 'knowledge' ? '及时同步' : run.trigger_type === 'knowledge-manual' ? '手动知识同步' : run.trigger_type === 'manual' ? '手动' : '夜间' }}</td>
                <td>
                  <span class="badge" :class="run.status">{{ stateLabel(run.status) }}</span>
                </td>
                <td>{{ run.uploaded }} / {{ run.skipped }} / {{ run.removed }}</td>
                <td>{{ run.remaining }} / {{ run.failed }}</td>
                <td class="message">{{ run.message || '等待执行器接手' }}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>
      <section class="card">
        <div class="section-title">
          <h2>最近处理的内容</h2>
          <a
            v-if="configured"
            :href="`/weknora/platform/knowledge-bases/${form.kbId}`"
            target="_blank"
            rel="noopener"
            >查看 Wiki 处理状态 ↗</a
          >
        </div>
        <p v-if="!items.length" class="empty">暂无处理记录</p>
        <div v-else class="item-list">
          <article v-for="item in items" :key="item.source_key">
            <button type="button" class="source-link" @click="showSource(item.source_key)">
              {{ item.source_title.replace(/ \[wao-sync:.*\]$/, '') }}</button
            ><span class="badge" :class="item.status">{{ stateLabel(item.status) }}</span
            ><small v-if="item.parse_status" class="muted"
              >解析 {{ stateLabel(item.parse_status) }} / 摘要
              {{ stateLabel(item.summary_status) }}</small
            >
            <p v-if="item.error_message" class="item-error">{{ item.error_message }}</p>
          </article>
        </div>
      </section>
    </template>
    <div
      v-if="source || sourceError || sourceLoading"
      class="source-overlay"
      @click.self="closeSource"
    >
      <section class="source-dialog" role="dialog" aria-modal="true" aria-label="WAO 来源内容">
        <button
          type="button"
          class="close"
          @click="closeSource"
        >
          关闭
        </button>
        <h2>WAO 当前来源</h2>
        <p v-if="sourceLoading" aria-busy="true"></p>
        <p v-if="sourceError" role="alert">{{ sourceError }} <button type="button" @click="showSource(sourceKey)">重试读取</button></p>
        <template v-if="source"
          ><p class="muted">来源标识：{{ source.key }}</p>
          <a v-if="source.originalUrl" :href="source.originalUrl" target="_blank" rel="noopener">打开 WAO 原文 ↗</a>
          <pre>{{ source.content }}</pre>
        </template>
      </section>
    </div>
  </main>
</template>
<style scoped>
.sync-panel {
  padding: 24px 28px;
  max-width: 1500px;
  margin: auto;
  color: var(--wao-text);
  flex: 1;
  min-height: 0;
  width: 100%;
  box-sizing: border-box;
  overflow-y: auto;
  overflow-x: hidden;
  background: var(--wao-bg-page);
}
.sync-header,
.sync-actions,
.section-title,
.save-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}
.sync-header {
  margin-bottom: 20px;
  flex-wrap: wrap;
}
.sync-actions {
  flex-wrap: wrap;
}
h1 {
  font-size: var(--wao-font-title);
  margin: 0;
  color: var(--wao-text);
}
h2 {
  font-size: var(--wao-font-card-title);
  margin: 0 0 14px;
  color: var(--wao-text);
}
.section-title h2 {
  margin: 0;
}
.section-title {
  margin-bottom: 14px;
}
p {
  line-height: 1.7;
}
.muted {
  font-size: var(--wao-font-caption);
  color: var(--wao-text-3);
  margin: 6px 0 0;
}
button,
a {
  font: inherit;
}
button {
  cursor: pointer;
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-control);
  padding: 8px 12px;
  background: var(--wao-bg-card);
  color: var(--wao-text);
  font-size: var(--wao-font-help);
}
button:hover:not(:disabled) {
  background: var(--wao-bg-hover);
  border-color: var(--wao-line-strong);
}
button:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
.primary {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  background: var(--wao-primary);
  color: var(--wao-on-primary);
  border-color: var(--wao-primary);
  white-space: nowrap;
}
.primary:hover:not(:disabled) {
  background: var(--wao-primary-hover);
  border-color: var(--wao-primary-hover);
}
.save-btn {
  background: var(--wao-bg-sub);
  border-color: var(--wao-line-strong);
  color: var(--wao-text);
  font-weight: 600;
  white-space: nowrap;
}
.stats {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 14px;
  margin-bottom: 20px;
}
.stats article,
.card {
  background: var(--wao-bg-card);
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-card);
  padding: 18px 20px;
}
.stats span,
.stats small {
  display: block;
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
}
.stats strong {
  display: block;
  font-size: var(--wao-font-stat);
  margin: 8px 0;
  color: var(--wao-text);
}
.columns {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 20px;
}
.card {
  margin-bottom: 20px;
  min-width: 0;
}
.field {
  display: flex;
  flex-direction: column;
  gap: 6px;
  font-size: var(--wao-font-caption);
  color: var(--wao-text-2);
  margin-bottom: 14px;
}
input:not([type='checkbox']) {
  width: 100%;
  box-sizing: border-box;
  padding: 9px 10px;
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-sub);
  color: var(--wao-text);
}
input[type='checkbox'] {
  accent-color: var(--wao-primary);
}
.form-row {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 14px;
}
.check {
  display: flex;
  align-items: center;
  gap: 7px;
  font-size: var(--wao-font-help);
  color: var(--wao-text-2);
  margin: 12px 0;
  line-height: 1.5;
}
fieldset {
  border: 0;
  padding: 0;
  margin: 0;
  min-width: 0;
}
.save-row {
  border-top: 1px solid var(--wao-line);
  padding-top: 16px;
  margin-top: 18px;
  font-size: var(--wao-font-caption);
  color: var(--wao-text-3);
}
.module-list {
  height: 305px;
  overflow: auto;
  padding-right: 6px;
}
.module {
  display: flex;
  gap: 10px;
  align-items: center;
  border-bottom: 1px solid var(--wao-line);
  padding: 10px 2px;
}
.module:last-child {
  border-bottom: 0;
}
.module span {
  flex: 1;
  min-width: 0;
}
.module b {
  font-size: var(--wao-font-help);
  font-weight: 500;
  color: var(--wao-text);
}
.module small {
  display: block;
  font-size: var(--wao-font-caption);
  color: var(--wao-text-3);
  margin-top: 2px;
}
.module em {
  font-size: var(--wao-font-caption);
  font-style: normal;
  color: var(--wao-text-2);
}
.alert {
  border: 1px solid var(--wao-line);
  padding: 10px 14px;
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-sub);
  color: var(--wao-text-2);
  font-size: var(--wao-font-help);
}
.error,
.item-error {
  color: var(--wao-danger-strong);
}
.empty {
  padding: 24px;
  text-align: center;
  color: var(--wao-text-3);
  font-size: var(--wao-font-help);
  margin: 0;
}
.table-wrap {
  overflow: auto;
}
table {
  width: 100%;
  border-collapse: collapse;
  font-size: var(--wao-font-caption);
  text-align: left;
}
th {
  font-weight: 500;
  color: var(--wao-text-3);
}
td,
th {
  padding: 12px 10px;
  border-bottom: 1px solid var(--wao-line);
  white-space: nowrap;
}
td.message {
  white-space: normal;
  min-width: 200px;
  max-width: 450px;
}
.badge {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: var(--wao-font-caption);
  padding: 3px 8px;
  border-radius: var(--wao-radius-pill);
  border: 1px solid var(--wao-line-control);
  background: var(--wao-bg-sub);
  color: var(--wao-text-2);
  white-space: nowrap;
}
.badge::before {
  content: '';
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--wao-text-3);
  flex: none;
}
.badge.synced::before,
.badge.completed::before {
  background: var(--wao-success-strong);
}
.badge.failed::before,
.badge.partial::before,
.badge.uncertain::before {
  background: var(--wao-warning-strong);
}
.badge.running::before,
.badge.queued::before {
  background: var(--wao-primary);
}
.section-title a {
  font-size: var(--wao-font-caption);
  color: var(--wao-text-2);
  text-decoration: none;
}
.section-title a:hover {
  color: var(--wao-text);
  text-decoration: underline;
}
.item-list {
  max-height: 400px;
  overflow: auto;
}
.item-list article {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  align-items: center;
  padding: 10px 0;
  border-bottom: 1px solid var(--wao-line);
}
.item-list article:last-child {
  border-bottom: 0;
}
.source-link {
  flex: 1;
  text-align: left;
  border: 0;
  background: none;
  padding: 0;
  font-size: var(--wao-font-help);
  min-width: 180px;
  overflow-wrap: anywhere;
  color: var(--wao-text);
}
.source-link:hover {
  background: none;
  text-decoration: underline;
}
.item-error {
  font-size: var(--wao-font-caption);
  flex-basis: 100%;
  margin: 0;
}
.source-overlay {
  position: fixed;
  inset: 0;
  z-index: 1200;
  background: var(--wao-mask-bg);
  display: grid;
  place-items: center;
  padding: 24px;
}
.source-dialog {
  position: relative;
  background: var(--wao-bg-card);
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-modal);
  padding: 24px;
  width: min(850px, 90vw);
  max-height: 85vh;
  overflow: auto;
}
.source-dialog pre {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  line-height: 1.8;
  font-family: inherit;
  font-size: var(--wao-font-help);
}
.close {
  float: right;
}
@media (max-width: 850px) {
  .sync-panel {
    padding: 16px;
  }
  .columns {
    grid-template-columns: 1fr;
  }
  .stats {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .sync-header {
    align-items: flex-start;
  }
  .stats article,
  .card {
    padding: 16px;
  }
}
</style>
