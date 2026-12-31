<script setup lang="ts">
import { confirmDiscard } from '@/composables/confirmAction'
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import {
  archiveMemory,
  createMemory,
  fetchMemories,
  fetchMemory,
  reviseMemory,
  type MemoryDocument,
  type SaveMemoryPayload,
} from '@/api/decisions'
import { toast } from '@/composables/toast'
import { useSessionStore } from '@/stores/session'
import { formatDecisionContent, parseDecisionContent } from '@/utils/decisionContent'
import { useClientPagination } from '@/composables/clientPagination'
import WaoPagination from '@/components/ui/WaoPagination.vue'

const session = useSessionStore()
const decisions = ref<MemoryDocument[]>([])
const loadedQuery = ref('')
const loading = ref(true)
const loadError = ref('')
const query = ref('')
const searchInput = ref<HTMLInputElement | null>(null)
const decisionResults = computed(() => decisions.value)
const { page: decisionPage, pageCount: decisionPageCount, visible: visibleDecisions } = useClientPagination(decisionResults, [query])
const editorOpen = ref(false)
const editing = ref<MemoryDocument | null>(null)
const saving = ref(false)
const saveError = ref('')
const hasConflict = ref(false)
const conflictPanel = ref<HTMLElement | null>(null)
const latestDecision = ref<MemoryDocument | null>(null)
const conflictLoading = ref(false)
const conflictError = ref('')
let conflictSequence = 0
const decisionFields = [
  { key: 'title', label: '决策标题' }, { key: 'situation', label: '何时适用' },
  { key: 'choice', label: '具体决定' }, { key: 'reason', label: '为什么' },
] as const
const latestFields = computed(() => latestDecision.value
  ? { title: latestDecision.value.revision.title, ...details(latestDecision.value) } : null)
function clearConflict() {
  conflictSequence += 1
  hasConflict.value = false
  latestDecision.value = null
  conflictLoading.value = false
  conflictError.value = ''
}
async function loadConflict() {
  const target = editing.value
  if (!target || !hasConflict.value) return
  const isCurrent = requestContext()
  const sequence = ++conflictSequence
  conflictLoading.value = true
  conflictError.value = ''
  latestDecision.value = null
  try {
    const latest = await fetchMemory(target.id)
    if (!isCurrent() || sequence !== conflictSequence || editing.value?.id !== target.id) return
    if (latest.id !== target.id || latest.scopeType !== 'personal' || latest.scopeId !== session.userId || latest.category !== 'decision' || !latest.currentPublishedRevisionId) {
      throw new Error('最新记录无法用于比较，请关闭编辑并重新加载核对；当前输入仍保留。')
    }
    latestDecision.value = latest
  } catch (error) {
    if (!isCurrent() || sequence !== conflictSequence) return
    conflictError.value = error instanceof Error ? error.message : '最新版本读取失败，请重试'
  } finally {
    if (isCurrent() && sequence === conflictSequence) conflictLoading.value = false
  }
}
function adoptLatestField(key: typeof decisionFields[number]['key']) {
  if (!latestFields.value || conflictLoading.value || latestDecision.value?.state !== 'active') return
  form[key] = latestFields.value[key]
}
function confirmComparison() {
  const latest = latestDecision.value
  if (!latest || conflictLoading.value || latest.state !== 'active') return
  editing.value = latest
  clearConflict()
  saveError.value = ''
  persistDraft()
  savedNotice.value = '已完成版本核对，当前内容尚未提交。请检查后点击“保存新版本”；若再次发生更新，系统会重新提示核对。'
}
function isVersionConflict(error: unknown) {
  if (!error || typeof error !== 'object') return false
  const value = error as { status?: number; response?: { status?: number } }
  return value.status === 409 || value.response?.status === 409
}
const restored = ref(false)
const draftError = ref('')
const draftSaved = ref(false)
const savedNotice = ref('')
let generation = 0
let loadSequence = 0
let alive = true
function requestContext() {
  const member = session.userId
  const version = generation
  return () => alive && !!member && member === session.userId && version === generation
}
function serializeDraft() {
  return JSON.stringify({ ...form, baseRevisionId: editing.value?.currentPublishedRevisionId ?? null })
}
function persistDraft() {
  if (!editorOpen.value || !session.userId) return false
  try {
    localStorage.setItem(draftKey.value, serializeDraft())
    draftError.value = ''
    draftSaved.value = true
    return true
  } catch {
    draftSaved.value = false
    draftError.value = '本机草稿保存失败，输入仅保留在当前页面；请勿刷新，可复制备份。'
    return false
  }
}
function clearDraft(key: string, expected: string) {
  try {
    if (localStorage.getItem(key) === expected) localStorage.removeItem(key)
  } catch {
    draftError.value = '决策已保存，但本机旧草稿未清理；重新打开时请先核对内容。'
  }
}
const archiveTarget = ref<MemoryDocument | null>(null)
const archiveDialog = ref<HTMLDialogElement | null>(null)
watch(archiveTarget, async target => {
  await nextTick()
  if (target && archiveTarget.value === target && !archiveDialog.value?.open) archiveDialog.value?.showModal()
  else if (!archiveTarget.value) archiveDialog.value?.close()
})
function requestArchive(item: MemoryDocument) {
  if (archivingId.value || !requestContext()()) return
  archiveError.value = null
  archiveTarget.value = item
}
function cancelArchive() {
  if (!archivingId.value) archiveTarget.value = null
}
const archivingId = ref('')
const archiveError = ref<{ item: MemoryDocument; message: string } | null>(null)
const form = reactive({ title: '', situation: '', choice: '', reason: '' })
let queryTimer: number | undefined

const draftKey = computed(() => `wao:decision-draft:${session.userId || 'unknown'}:${editing.value?.id || 'new'}`)

function details(item: MemoryDocument) {
  return parseDecisionContent(item.revision.content)
}

function formatTime(value: string) {
  const normalized = value.includes(' ') && !value.includes('T') ? value.replace(' ', 'T') : value
  const date = new Date(normalized)
  return Number.isNaN(date.getTime())
    ? value
    : date.toLocaleString('zh-CN', {
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      })
}

function buildDecisionSummary(item: MemoryDocument) {
  const d = details(item)
  const lines = [`决策：${item.revision.title}`]
  if (d.situation) lines.push(`何时适用：${d.situation}`)
  if (d.choice) lines.push(`具体决定：${d.choice}`)
  if (d.reason) lines.push(`为什么：${d.reason}`)
  return lines.join('\n')
}

async function copyDecisionSummary(item: MemoryDocument) {
  const text = buildDecisionSummary(item)
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text)
    } else {
      const textarea = document.createElement('textarea')
      textarea.value = text
      textarea.setAttribute('readonly', '')
      textarea.style.position = 'fixed'
      textarea.style.opacity = '0'
      document.body.appendChild(textarea)
      textarea.select()
      const copied = document.execCommand('copy')
      document.body.removeChild(textarea)
      if (!copied) throw new Error('copy failed')
    }
    toast('已复制决策要点', 'ri-file-copy-line')
  } catch {
    toast('复制失败，请手动选择内容', 'ri-error-warning-line')
  }
}

function isEditableElement(target: EventTarget | null) {
  if (!(target instanceof HTMLElement)) return false
  const tag = target.tagName
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable
}

function clearSearch() {
  query.value = ''
  window.clearTimeout(queryTimer)
  void load()
}

function onSearchEscape(event: KeyboardEvent) {
  if (event.isComposing) return
  event.stopPropagation()
  if (query.value) {
    event.preventDefault()
    clearSearch()
  } else {
    searchInput.value?.blur()
  }
}

function onGlobalKeydown(event: KeyboardEvent) {
  if (event.isComposing) return
  if (editorOpen.value) {
    if (event.key === 'Escape') {
      if (!saving.value) {
        event.preventDefault()
        void closeEditor()
      }
      return
    }
    if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
      if (!saving.value && !hasConflict.value) {
        event.preventDefault()
        void save()
      }
      return
    }
    return
  }
  if (archiveTarget.value) return
  if (event.key === '/' && !event.ctrlKey && !event.metaKey && !event.altKey && !isEditableElement(event.target)) {
    event.preventDefault()
    searchInput.value?.focus()
    searchInput.value?.select()
  }
}

async function load() {
  const isCurrent = requestContext()
  const sequence = ++loadSequence
  const requestedQuery = query.value.trim()
  if (!session.userId) {
    decisions.value = []
    loading.value = false
    loadError.value = '无法识别当前账号，请重新登录'
    return
  }
  loading.value = true
  loadError.value = ''
  try {
    const result = await fetchMemories({ query: requestedQuery || undefined })
    if (!isCurrent() || sequence !== loadSequence || requestedQuery !== query.value.trim()) return
    decisions.value = result
    loadedQuery.value = requestedQuery
  } catch (error) {
    if (!isCurrent() || sequence !== loadSequence || requestedQuery !== query.value.trim()) return
    loadError.value = error instanceof Error ? error.message : '决策读取失败，请重试'
  } finally {
    if (isCurrent() && sequence === loadSequence && requestedQuery === query.value.trim()) loading.value = false
  }
}

watch(query, () => {
  window.clearTimeout(queryTimer)
  queryTimer = window.setTimeout(() => void load(), 250)
}, { flush: 'sync' })

function resetForm() {
  clearConflict()
  Object.assign(form, { title: '', situation: '', choice: '', reason: '' })
  saveError.value = ''
  restored.value = false
  draftError.value = ''
  draftSaved.value = false
  savedNotice.value = ''
}

function restoreDraft() {
  try {
    const raw = localStorage.getItem(draftKey.value)
    if (!raw) return
    const value: unknown = JSON.parse(raw)
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('invalid draft')
    const draft = value as Record<string, unknown>
    for (const key of ['title', 'situation', 'choice', 'reason'] as const) {
      if (typeof draft[key] !== 'string') throw new Error('invalid draft')
    }
    Object.assign(form, { title: draft.title, situation: draft.situation, choice: draft.choice, reason: draft.reason })
    if (editing.value && typeof draft.baseRevisionId === 'string') {
      editing.value = { ...editing.value, currentPublishedRevisionId: draft.baseRevisionId }
    }
    restored.value = true
    draftSaved.value = true
  } catch {
    draftError.value = '本机草稿暂时无法恢复，原草稿仍保留；请先核对内容。'
  }
}

function openCreate() {
  if (saving.value || !session.userId) return
  editing.value = null
  resetForm()
  restoreDraft()
  editorOpen.value = true
}

function openEdit(item: MemoryDocument) {
  if (saving.value || !session.userId) return
  editing.value = item
  resetForm()
  Object.assign(form, { title: item.revision.title, ...details(item) })
  restoreDraft()
  editorOpen.value = true
}

async function closeEditor() {
  if (saving.value) return
  if (draftError.value && !(await confirmDiscard('本机草稿可能未保存，请先复制备份。仍要关闭吗？', '仍要关闭'))) return
  clearConflict()
  editorOpen.value = false
}

watch(form, persistDraft, { deep: true, flush: 'sync' })

async function save() {
  const isCurrent = requestContext()
  if (saving.value || hasConflict.value || !isCurrent()) return
  if (!form.title.trim() || !form.choice.trim()) {
    saveError.value = '请填写决策标题和具体决定'
    return
  }
  persistDraft()
  const submitted = JSON.stringify(form)
  const submittedDraft = serializeDraft()
  const key = draftKey.value
  const target = editing.value
  saving.value = true
  saveError.value = ''
  savedNotice.value = ''
  const payload: SaveMemoryPayload = {
    scopeType: 'personal',
    scopeId: session.userId,
    category: 'decision',
    title: form.title.trim(),
    content: formatDecisionContent(form),
    changeSummary: editing.value ? '更新决策内容' : '新增个人决策',
    evidenceLinks: [],
    baseRevisionId: editing.value?.currentPublishedRevisionId,
  }
  try {
    const saved = target ? await reviseMemory(target.id, payload) : await createMemory(payload)
    if (!isCurrent()) return
    const changed = JSON.stringify(form) !== submitted
    if (changed) {
      const latestDraft = serializeDraft()
      editing.value = saved
      const stored = persistDraft()
      // 新建成功后改用真实对象的草稿键，下一次保存更新同一条决策。
      if (stored && key !== draftKey.value) clearDraft(key, latestDraft)
      savedNotice.value = '上一版已保存；你刚补充的内容尚未提交，可继续保存为新版本。'
    } else {
      clearDraft(key, submittedDraft)
      editing.value = saved
      if (!draftError.value) editorOpen.value = false
      else savedNotice.value = '决策已保存，本机清理问题不会导致重复新建。'
      toast(target ? '决策已更新并保留历史版本' : '决策已保存，可在相似情境中检索', 'ri-checkbox-circle-line')
    }
    await load()
  } catch (error) {
    if (!isCurrent()) return
    if (target && isVersionConflict(error)) {
      hasConflict.value = true
      savedNotice.value = ''
      saveError.value = ''
      void loadConflict()
      void nextTick(() => conflictPanel.value?.focus())
    } else saveError.value = error instanceof Error ? error.message : '保存失败，请重试'
  } finally {
    if (isCurrent()) saving.value = false
  }
}

async function archive() {
  const item = archiveTarget.value
  if (!item || archivingId.value) return
  const isCurrent = requestContext()
  if (!isCurrent()) return
  archivingId.value = item.id
  archiveError.value = null
  try {
    await archiveMemory(item.id)
    if (!isCurrent()) return
    archiveTarget.value = null
    decisions.value = decisions.value.filter(decision => decision.id !== item.id)
    toast('决策已废止，不再进入默认检索', 'ri-archive-line')
    await load()
  } catch (error) {
    if (!isCurrent()) return
    archiveError.value = { item, message: error instanceof Error ? error.message : '连接失败，请重试' }
  } finally {
    if (isCurrent()) archivingId.value = ''
  }
}

watch(() => session.userId, () => {
  generation += 1
  editorOpen.value = false
  decisions.value = []
  editing.value = null
  saving.value = false
  archivingId.value = ''
  archiveTarget.value = null
  archiveError.value = null
  resetForm()
  query.value = ''
  window.clearTimeout(queryTimer)
  void load()
}, { flush: 'sync' })
onBeforeUnmount(() => {
  alive = false
  window.clearTimeout(queryTimer)
  window.removeEventListener('keydown', onGlobalKeydown)
})
onMounted(() => {
  window.addEventListener('keydown', onGlobalKeydown)
  void load()
})
</script>

<template>
  <div class="decisions-page">
    <header class="hero">
      <div class="hero-title">
        <h1>决策管理</h1>
        <span v-if="!loading && !loadError && loadedQuery === query.trim()" class="count-badge">{{ decisions.length }} 条</span>
      </div>
      <div class="hero-controls">
        <label class="search">
          <i class="ri-search-line" aria-hidden="true"></i>
          <input
            ref="searchInput"
            v-model="query"
            type="search"
            placeholder="搜索情境、决定或原因"
            aria-label="搜索决策"
            @keydown.escape="onSearchEscape"
          />
          <button
            v-if="query"
            type="button"
            class="search-clear"
            aria-label="清空搜索"
            @click="clearSearch"
          >
            <i class="ri-close-line" aria-hidden="true"></i>
          </button>
          <kbd v-else class="search-kbd" aria-hidden="true">/</kbd>
        </label>
        <button class="primary" type="button" @click="openCreate"><i class="ri-add-line" aria-hidden="true"></i>新增决策</button>
      </div>
    </header>

    <div v-if="archiveError && !archiveTarget" class="state-card error" role="alert">
      <span>未能确认“{{ archiveError.item.revision.title }}”的废止结果：{{ archiveError.message }}。可重试或重新加载核对。</span>
      <button type="button" :disabled="!!archivingId" @click="requestArchive(archiveError.item)">重试废止</button>
      <button type="button" :disabled="loading" @click="load">重新加载核对</button>
    </div>

    <section v-if="loading && (!decisions.length || loadedQuery !== query.trim())" class="wao-read-placeholder" aria-busy="true"></section>
    <section v-if="loadError" class="state-card error" role="alert">
      <i class="ri-error-warning-line"></i><span>{{ loadError }}</span><button type="button" @click="load">重新加载</button>
    </section>
    <section v-if="!loading && !loadError && loadedQuery === query.trim() && !decisions.length" class="state-card empty">
      <i class="ri-compass-discover-line"></i>
      <h2>{{ query ? '没有匹配的决策' : '还没有沉淀决策' }}</h2>
      <p>{{ query ? '换个关键词，或清空搜索后查看全部。' : '从一次消耗精力的经历开始，写下下次要怎么选。' }}</p>
      <button v-if="query" type="button" @click="clearSearch">清空搜索</button>
      <button v-else class="primary" type="button" @click="openCreate">记录第一条决策</button>
    </section>

    <section v-if="loadedQuery === query.trim() && decisions.length" class="decision-list" aria-live="polite">
      <article v-for="item in visibleDecisions" :key="item.id" class="decision-card">
        <header>
          <div class="card-heading">
            <h2>{{ item.revision.title }}</h2>
            <div class="card-meta">
              <span class="version-tag">v{{ item.revision.versionNo }}</span>
              <time :datetime="item.updatedAt">{{ formatTime(item.updatedAt) }}</time>
            </div>
          </div>
          <div class="card-actions">
            <button
              type="button"
              data-action="copy"
              title="复制决策要点"
              @click="copyDecisionSummary(item)"
            >
              <i class="ri-file-copy-line" aria-hidden="true"></i>复制要点
            </button>
            <button
              type="button"
              data-action="edit"
              :disabled="!!archivingId"
              @click="openEdit(item)"
            >
              <i class="ri-edit-line" aria-hidden="true"></i>编辑
            </button>
            <button
              class="danger"
              type="button"
              data-action="archive"
              :disabled="!!archivingId"
              @click="requestArchive(item)"
            >
              <i class="ri-archive-line" aria-hidden="true"></i>{{ archivingId === item.id ? '废止中…' : '废止' }}
            </button>
          </div>
        </header>
        <dl>
          <template v-if="details(item).situation"><dt>何时适用</dt><dd>{{ details(item).situation }}</dd></template>
          <dt>具体决定</dt><dd class="choice">{{ details(item).choice }}</dd>
          <template v-if="details(item).reason"><dt>为什么</dt><dd>{{ details(item).reason }}</dd></template>
        </dl>
      </article>
    </section>

    <WaoPagination v-if="!loading && !loadError && decisionPageCount > 1" v-model:page="decisionPage" :page-count="decisionPageCount" :total="decisions.length" aria-label="决策查询结果分页" />

    <Teleport to="body">
      <dialog ref="archiveDialog" class="archive-dialog" aria-labelledby="archive-title" aria-describedby="archive-description" @cancel.prevent="cancelArchive">
        <template v-if="archiveTarget">
          <h2 id="archive-title">废止这条决策？</h2>
          <p class="archive-name">{{ archiveTarget.revision.title }}</p>
          <p id="archive-description">废止后，这条决策将从有效列表和默认检索中移除。历史版本仍会保留，可在记忆中心查看。</p>
          <p v-if="archiveError" class="archive-error" role="alert">未能确认废止结果：{{ archiveError.message }}。可重试，或取消后重新加载核对。</p>
          <p v-if="archivingId" role="status">正在废止，请稍候…</p>
          <footer>
            <button type="button" autofocus :disabled="!!archivingId" @click="cancelArchive">取消</button>
            <button type="button" class="archive-confirm" :disabled="!!archivingId" @click="archive">{{ archivingId ? '废止中…' : archiveError ? '重试废止' : '确认废止' }}</button>
          </footer>
        </template>
      </dialog>
    </Teleport>

    <div v-if="editorOpen" class="mask" @click.self="closeEditor">
      <section class="editor" role="dialog" aria-modal="true" :aria-label="editing ? '编辑决策' : '新增决策'">
        <header>
          <h2>{{ editing ? '更新这条决策' : '新增决策' }}</h2>
          <button type="button" aria-label="关闭" :disabled="saving" @click="closeEditor"><i class="ri-close-line"></i></button>
        </header>
        <div v-if="savedNotice" class="draft" role="status">{{ savedNotice }}</div>
        <div v-if="draftError" class="draft" role="alert">{{ draftError }}<button type="button" @click="persistDraft">重试保存本机草稿</button></div>
        <div v-if="restored" class="draft"><i class="ri-history-line"></i>已恢复本机未保存草稿</div>
        <section v-if="hasConflict" ref="conflictPanel" tabindex="-1" class="conflict-panel" aria-label="版本冲突核对">
          <h3>这条决策已有更新，先核对再保存</h3>
          <p role="alert">你的输入没有被替换。请比较最新版本与下方待保存内容，将需要保留的改动合并到表单后确认。</p>
          <p v-if="conflictLoading" role="status">正在读取最新版本…</p>
          <p v-if="conflictError" class="conflict-error" role="alert">{{ conflictError }}；当前输入未改动，可重试读取。</p>
          <template v-if="latestDecision && latestFields">
            <p>最新版本 v{{ latestDecision.revision.versionNo }} · {{ formatTime(latestDecision.updatedAt) }}</p>
            <p v-if="latestDecision.state !== 'active'" role="alert">这条决策已不再有效，不能通过本次冲突处理继续保存。请先备份下方输入，再关闭编辑并重新加载核对。</p>
            <div v-for="field in decisionFields" :key="field.key" class="conflict-field">
              <div><strong>{{ field.label }}</strong><span>{{ form[field.key] === latestFields[field.key] ? '与当前输入相同' : '与当前输入不同' }}</span></div>
              <p tabindex="0" :aria-label="`最新${field.label}`">{{ latestFields[field.key] || '（未填写）' }}</p>
              <button v-if="form[field.key] !== latestFields[field.key] && latestDecision.state === 'active'" type="button" @click="adoptLatestField(field.key)">将最新{{ field.label }}填入表单</button>
            </div>
          </template>
          <div class="conflict-actions">
            <button type="button" :disabled="conflictLoading" @click="loadConflict">{{ conflictLoading ? '读取中…' : '重新读取最新版本' }}</button>
            <button type="button" :disabled="conflictLoading || !latestDecision || latestDecision.state !== 'active'" @click="confirmComparison">已核对，继续编辑当前内容</button>
          </div>
        </section>
        <h3 v-if="hasConflict" class="current-content-title">你的待保存内容</h3>
        <label>决策标题 <span>必填</span><input v-model="form.title" maxlength="120" placeholder="例如：去武汉的出行方式" /></label>
        <label>何时适用<textarea v-model="form.situation" maxlength="5000" rows="3" placeholder="例如：从当前城市去武汉，行程可安排在傍晚时"></textarea></label>
        <label>具体决定 <span>必填</span><textarea v-model="form.choice" maxlength="10000" rows="4" placeholder="例如：优先坐傍晚的高铁，到站后再坐地铁"></textarea></label>
        <label>为什么<textarea v-model="form.reason" maxlength="5000" rows="4" placeholder="记录事实依据和代价，方便以后判断是否仍然适用"></textarea></label>
        <div v-if="saveError" class="save-error" role="alert">{{ saveError }}；{{ draftSaved ? '当前输入仍保存在本机，可直接重试。' : '输入仅在当前页面，请勿刷新，可重试保存。' }}</div>
        <footer>
          <span class="editor-footer-hint">{{ saving ? '正在保存提交的版本，可继续补充内容' : '⌘/Ctrl + Enter 保存' }}</span>
          <div>
            <button type="button" :disabled="saving" @click="closeEditor">取消</button>
            <button class="primary" type="button" :disabled="saving || hasConflict" @click="save">{{ saving ? '保存中…' : editing ? '保存新版本' : '保存决策' }}</button>
          </div>
        </footer>
      </section>
    </div>
  </div>
</template>

<style scoped>
.conflict-panel{margin:8px 22px;padding:14px;border:1px solid var(--wao-line-control);border-radius:var(--wao-radius-control);background:var(--wao-bg-sub)}
.conflict-panel h3,.current-content-title{margin:0 0 8px;font-size:var(--wao-font-body)}
.current-content-title{margin:12px 22px 4px}
.conflict-panel p{margin:8px 0;font-size:var(--wao-font-body);line-height:1.7;overflow-wrap:anywhere;white-space:pre-wrap}
.conflict-field{padding:12px 0;border-top:1px solid var(--wao-line)}
.conflict-field>div{display:flex;flex-wrap:wrap;justify-content:space-between;gap:8px;font-size:var(--wao-font-body)}
.conflict-field span{color:var(--wao-text-2);font-size:var(--wao-font-caption)}
.conflict-field p{max-height:180px;overflow:auto}
.conflict-panel .conflict-error{color:var(--wao-danger-strong)}
.conflict-actions{display:flex;flex-wrap:wrap;gap:8px;margin-top:12px}
.conflict-panel button{min-height:44px;padding:8px 10px;font-size:var(--wao-font-body)}
.conflict-panel button:disabled{opacity:.6;cursor:not-allowed}

.archive-dialog{box-sizing:border-box;width:min(460px,calc(100vw - 28px));max-height:calc(100dvh - 28px);padding:22px;border:1px solid var(--wao-line);border-radius:var(--wao-radius-modal);background:var(--wao-bg-card);color:var(--wao-text);box-shadow:var(--wao-shadow-modal);font-family:var(--wao-font);overflow:auto}
.archive-dialog::backdrop{background:var(--wao-mask-bg)}
.archive-dialog h2{margin:0 0 14px;font-size:var(--wao-font-title);font-weight:var(--wao-weight-heading);line-height:var(--wao-line-heading)}
.archive-dialog p{font-size:var(--wao-font-help);line-height:1.7;overflow-wrap:anywhere}
.archive-dialog .archive-name{font-size:var(--wao-font-body);font-weight:600}
.archive-dialog #archive-description{color:var(--wao-text-2)}
.archive-dialog .archive-error{padding:10px;border-radius:var(--wao-radius-control);color:var(--wao-danger-strong);background:var(--wao-danger-bg)}
.archive-dialog footer{display:flex;justify-content:flex-end;gap:10px;margin-top:20px}
.archive-dialog button{min-height:44px;padding:9px 16px;border:1px solid var(--wao-line-control);border-radius:var(--wao-radius-control);background:var(--wao-bg-card);color:var(--wao-text);font:inherit;font-size:var(--wao-font-help);cursor:pointer}
.archive-dialog .archive-confirm{background:var(--wao-danger-bg);color:var(--wao-danger-strong);border-color:var(--wao-danger-strong)}
.archive-dialog button:focus-visible{outline:2px solid var(--wao-primary);outline-offset:3px}
.archive-dialog button:disabled{opacity:.6;cursor:wait}

.decisions-page{max-width:none;margin:0 auto;padding:24px 28px 56px;color:var(--wao-text)}
.hero{display:flex;align-items:center;justify-content:space-between;gap:16px;margin-bottom:20px}
.hero-title{display:flex;align-items:baseline;gap:10px;min-width:0}
.hero h1{margin:0;font-size:var(--wao-font-title);font-weight:var(--wao-weight-heading);line-height:var(--wao-line-heading)}
.count-badge{display:inline-flex;align-items:center;padding:2px 8px;border:1px solid var(--wao-line);border-radius:var(--wao-radius-pill);background:var(--wao-bg-sub);color:var(--wao-text-3);font-size:var(--wao-font-caption);font-variant-numeric:tabular-nums;white-space:nowrap}
.hero-controls{display:flex;align-items:center;gap:10px;flex:1;justify-content:flex-end;min-width:0}
button{border:1px solid var(--wao-line-control);border-radius:var(--wao-radius-control);background:var(--wao-bg-card);color:var(--wao-text-2);font:inherit;font-size:var(--wao-font-body);cursor:pointer}
.primary{display:inline-flex;align-items:center;gap:5px;padding:8px 14px;border-color:var(--wao-primary);background:var(--wao-primary);color:var(--wao-on-primary);font-weight:600;white-space:nowrap;flex-shrink:0}
.primary:hover:not(:disabled){background:var(--wao-primary-hover);border-color:var(--wao-primary-hover)}
button:disabled{cursor:not-allowed;opacity:.55}
button:focus-visible{outline:2px solid var(--wao-primary);outline-offset:2px}
.search{display:flex;align-items:center;gap:6px;flex:0 1 320px;min-width:180px;padding:0 10px;border:1px solid var(--wao-line-control);border-radius:var(--wao-radius-control);background:var(--wao-bg-card);color:var(--wao-text-3)}
.search input{width:100%;min-width:0;padding:8px 2px;border:0;outline:0;background:transparent;color:var(--wao-text);font:inherit;font-size:var(--wao-font-body)}
.search input::-webkit-search-cancel-button{display:none}
.search-clear{display:inline-flex;align-items:center;justify-content:center;padding:2px;border:0;background:transparent;color:var(--wao-text-3)}
.search-clear:hover{color:var(--wao-text)}
.search-kbd{display:inline-flex;align-items:center;justify-content:center;min-width:20px;padding:1px 5px;border:1px solid var(--wao-line);border-radius:var(--wao-radius-checkbox);background:var(--wao-bg-sub);color:var(--wao-text-3);font-family:var(--wao-font-mono);font-size:var(--wao-font-caption);line-height:1.3}
.state-card{display:flex;align-items:center;justify-content:center;gap:10px;min-height:220px;padding:28px;border:1px dashed var(--wao-line);border-radius:var(--wao-radius-card);color:var(--wao-text-3);text-align:center}
.state-card.error{color:var(--wao-danger-strong)}
.state-card.error button,.state-card.empty button:not(.primary){padding:7px 12px}
.state-card.empty{flex-direction:column}
.state-card.empty>i{font-size:var(--wao-font-stat);color:var(--wao-primary-text)}
.state-card h2,.state-card p{margin:0}
.state-card h2{font-size:var(--wao-font-section);font-weight:var(--wao-weight-heading);color:var(--wao-text)}
.state-card .primary{margin-top:8px}
.decision-list{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:16px}
.decision-card{display:flex;min-width:0;flex-direction:column;padding:18px 20px;border:1px solid var(--wao-line);border-radius:var(--wao-radius-card);background:var(--wao-bg-card);transition:border-color .16s ease}
.decision-card:hover,.decision-card:focus-within{border-color:var(--wao-line-strong)}
.decision-card>header{display:flex;align-items:flex-start;justify-content:space-between;gap:12px}
.card-heading{min-width:0;flex:1}
.decision-card h2{margin:0;font-size:var(--wao-font-card-title);font-weight:var(--wao-weight-heading);line-height:var(--wao-line-heading);color:var(--wao-text);overflow-wrap:anywhere}
.card-meta{display:flex;align-items:center;gap:8px;margin-top:6px;color:var(--wao-text-3);font-size:var(--wao-font-caption);font-variant-numeric:tabular-nums}
.version-tag{color:var(--wao-primary-text);font-weight:600}
.card-actions{display:flex;align-items:center;gap:4px;flex-shrink:0;opacity:0;pointer-events:none;transition:opacity .15s ease}
.decision-card:hover .card-actions,.decision-card:focus-within .card-actions{opacity:1;pointer-events:auto}
.card-actions button{display:inline-flex;align-items:center;gap:4px;padding:4px 8px;border-color:transparent;background:transparent;color:var(--wao-text-3);font-size:var(--wao-font-caption);white-space:nowrap}
.card-actions button:hover:not(:disabled){border-color:var(--wao-line);background:var(--wao-bg-hover);color:var(--wao-text)}
.card-actions .danger:hover:not(:disabled){border-color:var(--wao-danger-line);background:var(--wao-danger-bg);color:var(--wao-danger-strong)}
dl{display:grid;gap:6px;margin:14px 0 0;white-space:pre-wrap;overflow-wrap:anywhere}
dt{margin-top:8px;color:var(--wao-text-3);font-size:var(--wao-font-help);font-weight:600}
dt:first-child{margin-top:0}
dd{margin:0;font-size:var(--wao-font-body);line-height:var(--wao-line-body);color:var(--wao-text)}
.choice{padding:9px 12px;border-left:3px solid var(--wao-primary);border-top-right-radius:var(--wao-radius-control);border-bottom-right-radius:var(--wao-radius-control);background:var(--wao-bg-sub);font-weight:600}
.mask{position:fixed;z-index:var(--wao-z-modal);inset:0;display:flex;align-items:center;justify-content:center;padding:20px;background:var(--wao-mask-bg)}
.editor{display:flex;width:min(620px,100%);max-height:calc(100dvh - 40px);flex-direction:column;overflow:auto;border:1px solid var(--wao-line);border-radius:var(--wao-radius-modal);background:var(--wao-bg-card);box-shadow:var(--wao-shadow-modal)}
.editor>header{display:flex;align-items:center;justify-content:space-between;gap:18px;padding:18px 22px 12px}
.editor h2{margin:0;font-size:var(--wao-font-title);font-weight:var(--wao-weight-heading);line-height:var(--wao-line-heading)}
.editor header button{display:inline-flex;align-items:center;justify-content:center;padding:6px;border:0;background:transparent;color:var(--wao-text-3);font-size:var(--wao-font-section)}
.editor header button:hover:not(:disabled){background:var(--wao-bg-hover);color:var(--wao-text)}
.editor label{display:grid;gap:6px;padding:8px 22px;color:var(--wao-text-2);font-size:var(--wao-font-help);font-weight:600}
.editor label span{color:var(--wao-primary-text);font-size:var(--wao-font-help)}
.editor input,.editor textarea{box-sizing:border-box;width:100%;padding:10px 11px;border:1px solid var(--wao-line-control);border-radius:var(--wao-radius-control);outline:0;resize:vertical;background:var(--wao-bg-sub);color:var(--wao-text);font:inherit;font-size:var(--wao-font-body);font-weight:400}
.search:focus-within,.editor input:focus,.editor textarea:focus{border-color:var(--wao-primary);box-shadow:0 0 0 2px var(--wao-primary-soft)}
.draft,.save-error{margin:4px 22px;padding:9px 11px;border-radius:var(--wao-radius-control);font-size:var(--wao-font-help)}
.draft{background:var(--wao-warning-bg);color:var(--wao-warning-strong)}
.save-error{background:var(--wao-danger-bg);color:var(--wao-danger-strong)}
.editor>footer{display:flex;align-items:center;justify-content:space-between;gap:12px;margin-top:10px;padding:14px 22px;border-top:1px solid var(--wao-line);color:var(--wao-text-3);font-size:var(--wao-font-caption)}
.editor>footer div{display:flex;gap:8px}
.editor>footer button{padding:8px 14px}
@media(hover:none){.card-actions{opacity:1;pointer-events:auto}}
@media(max-width:760px){.decisions-page{padding:18px 12px 36px}.hero{align-items:stretch;flex-direction:column}.hero-controls{flex-direction:column;align-items:stretch}.search{box-sizing:border-box;flex:1 1 auto;min-width:0}.hero .primary{justify-content:center;width:100%}.decision-list{grid-template-columns:1fr}.decision-card>header{flex-direction:column}.card-actions{opacity:1;pointer-events:auto}.mask{align-items:flex-end;padding:7px}.editor{max-height:calc(100dvh - 14px)}.editor>footer{align-items:stretch;flex-direction:column}.editor>footer div{display:grid;grid-template-columns:1fr 1fr}}
</style>
