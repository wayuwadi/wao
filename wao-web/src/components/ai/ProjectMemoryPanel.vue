<script setup lang="ts">
import { confirmDialog } from '@/composables/confirmAction'
import { vDialogFocus } from '@/utils/dialogFocus'
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import {
  createProjectMemory, deleteProjectMemory, fetchProjectMemories, fetchProjectMemoryCandidates,
  publishProjectMemoryCandidate, rejectProjectMemoryCandidate, updateProjectMemory,
  type SaveProjectMemoryPayload,
} from '@/api/projectMemories'
import { toast } from '@/composables/toast'
import { useClientPagination } from '@/composables/clientPagination'
import WaoPagination from '@/components/ui/WaoPagination.vue'
import type { ProjectMemory, ProjectMemoryCategory } from '@/types'
import type { MemoryDocument } from '@/api/decisions'

const props = defineProps<{ projectId: string }>()
const router = useRouter()
const route = useRoute()
const items = ref<ProjectMemory[]>([])
const candidates = ref<MemoryDocument[]>([])
const reviewBusy = ref('')
const reviewError = ref('')
const loading = ref(true)
const loadError = ref('')
const query = ref('')
const category = ref('')
const memoryResults = computed(() => items.value)
const { page: memoryPage, pageCount: memoryPageCount, visible: visibleMemories } = useClientPagination(memoryResults, [query, category, () => props.projectId])
const editorOpen = ref(false)
const editingId = ref<string | null>(null)
const saveState = ref<'idle' | 'draft' | 'saving' | 'saved' | 'error'>('idle')
const saveError = ref('')
const deleteErrors = reactive<Record<string, string>>({})
const form = reactive<SaveProjectMemoryPayload>({
  category: 'context', title: '', content: '', evidenceLinks: [],
})
const evidenceText = ref('')
let closeEditorTimer: number | null = null

function clearCloseEditorTimer() {
  if (closeEditorTimer !== null) {
    window.clearTimeout(closeEditorTimer)
    closeEditorTimer = null
  }
}

const categories: { value: ProjectMemoryCategory; label: string }[] = [
  { value: 'decision', label: '架构决策' },
  { value: 'convention', label: '项目约定' },
  { value: 'pitfall', label: '踩坑' },
  { value: 'verification', label: '已验证命令' },
  { value: 'operation', label: '部署运维' },
  { value: 'context', label: '必要背景' },
]
const categoryLabel = (value: string) => categories.find((item) => item.value === value)?.label ?? value
const draftKey = computed(() => `wao:project-memory-draft:${props.projectId}:${editingId.value ?? 'new'}`)

async function load() {
  loading.value = true
  loadError.value = ''
  try {
    const [published, pending] = await Promise.all([
      fetchProjectMemories(props.projectId, query.value.trim(), category.value),
      fetchProjectMemoryCandidates(props.projectId),
    ])
    items.value = published
    candidates.value = pending
    const selected = typeof route.query.memory === 'string' ? route.query.memory : ''
    if (selected) {
      const index = items.value.findIndex((item) => item.id === selected)
      if (index >= 0) memoryPage.value = Math.floor(index / 10) + 1
      await nextTick(() => document.getElementById(`memory-${selected}`)?.scrollIntoView({ block: 'center' }))
    }
  } catch (error) {
    loadError.value = error instanceof Error ? error.message : '工程记忆加载失败，请重试'
  } finally {
    loading.value = false
  }
}

async function review(candidate: MemoryDocument, decision: 'publish' | 'reject') {
  if (reviewBusy.value) return
  reviewBusy.value = candidate.id
  reviewError.value = ''
  try {
    if (decision === 'publish') await publishProjectMemoryCandidate(props.projectId, candidate.revision.id)
    else await rejectProjectMemoryCandidate(props.projectId, candidate.revision.id)
    await load()
    toast(decision === 'publish' ? '工程记忆已发布' : '候选已驳回')
  } catch (error) {
    reviewError.value = error instanceof Error ? error.message : '审核失败，请重试'
  } finally {
    reviewBusy.value = ''
  }
}

function blankForm() {
  form.category = 'context'
  form.title = ''
  form.content = ''
  form.evidenceLinks = []
  evidenceText.value = ''
}

function restoreDraft() {
  const raw = localStorage.getItem(draftKey.value)
  if (!raw) return false
  try {
    const saved = JSON.parse(raw) as SaveProjectMemoryPayload & { evidenceText?: string }
    if (saved.category && saved.title !== undefined && saved.content !== undefined) {
      form.category = saved.category
      form.title = saved.title
      form.content = saved.content
      evidenceText.value = saved.evidenceText ?? saved.evidenceLinks?.join('\n') ?? ''
      saveState.value = 'draft'
      return true
    }
  } catch { localStorage.removeItem(draftKey.value) }
  return false
}

function openCreate() {
  clearCloseEditorTimer()
  editingId.value = null
  blankForm()
  saveState.value = 'idle'
  saveError.value = ''
  restoreDraft()
  editorOpen.value = true
}

function openEdit(memory: ProjectMemory) {
  clearCloseEditorTimer()
  editingId.value = memory.id
  form.category = memory.category
  form.title = memory.title
  form.content = memory.content
  evidenceText.value = memory.evidenceLinks.join('\n')
  saveState.value = 'idle'
  saveError.value = ''
  restoreDraft()
  editorOpen.value = true
}

function closeEditor() {
  clearCloseEditorTimer()
  editorOpen.value = false
}

watch([() => form.category, () => form.title, () => form.content, evidenceText], () => {
  if (!editorOpen.value || saveState.value === 'saving' || saveState.value === 'saved') return
  localStorage.setItem(draftKey.value, JSON.stringify({ ...form, evidenceText: evidenceText.value }))
  saveState.value = 'draft'
})

async function save() {
  const title = form.title.trim()
  const content = form.content.trim()
  if (!title || !content) {
    saveState.value = 'error'
    saveError.value = '标题和正文都不能为空'
    return
  }
  const payload: SaveProjectMemoryPayload = {
    category: form.category,
    title,
    content,
    evidenceLinks: evidenceText.value.split('\n').map((link) => link.trim()).filter(Boolean),
  }
  saveState.value = 'saving'
  saveError.value = ''
  try {
    const saved = editingId.value
      ? await updateProjectMemory(props.projectId, editingId.value, payload)
      : await createProjectMemory(props.projectId, payload)
    const index = items.value.findIndex((item) => item.id === saved.id)
    if (index >= 0) items.value.splice(index, 1, saved)
    else items.value.unshift(saved)
    localStorage.removeItem(draftKey.value)
    saveState.value = 'saved'
    toast('工程记忆已保存', 'ri-checkbox-circle-line')
    clearCloseEditorTimer()
    closeEditorTimer = window.setTimeout(() => {
      closeEditorTimer = null
      editorOpen.value = false
    }, 350)
  } catch (error) {
    saveState.value = 'error'
    saveError.value = error instanceof Error ? error.message : '保存失败，请重试'
  }
}

async function remove(memory: ProjectMemory) {
  if (!deleteErrors[memory.id] && !(await confirmDialog({ title: '删除工程记忆', description: `删除工程记忆「${memory.title}」？`, confirmLabel: '确认删除' }))) return
  deleteErrors[memory.id] = ''
  try {
    await deleteProjectMemory(props.projectId, memory.id)
    items.value = items.value.filter((item) => item.id !== memory.id)
    toast('工程记忆已删除', 'ri-delete-bin-line')
  } catch (error) {
    deleteErrors[memory.id] = error instanceof Error ? error.message : '删除失败，请重试'
  }
}

function openSource(memory: ProjectMemory) {
  if (!memory.sourceTaskId) return
  router.push({
    path: `/projects/${memory.projectId}`,
    query: { task: memory.sourceTaskId, run: memory.sourceRunId || undefined },
  })
}

watch(() => props.projectId, () => void load())
onMounted(load)
onBeforeUnmount(() => {
  clearCloseEditorTimer()
})
</script>

<template>
  <section class="memory-panel">
    <header class="memory-toolbar">
      <h2>项目工程记忆</h2>
      <button class="primary" type="button" @click="openCreate"><i class="ri-add-line" aria-hidden="true"></i>新增记忆</button>
    </header>

    <div class="filters">
      <label><i class="ri-search-line"></i><input v-model="query" placeholder="搜索标题或正文" @keyup.enter="load" /></label>
      <select v-model="category" aria-label="记忆分类" @change="load">
        <option value="">全部分类</option>
        <option v-for="item in categories" :key="item.value" :value="item.value">{{ item.label }}</option>
      </select>
      <button class="secondary" :disabled="loading" @click="load">{{ loading ? '加载中…' : '搜索' }}</button>
    </div>

    <div v-if="loading" class="state">正在读取项目记忆…</div>
    <div v-else-if="loadError" class="state error" role="alert">
      <i class="ri-error-warning-line"></i><span>{{ loadError }}</span><button @click="load">重试</button>
    </div>
    <div v-else-if="!items.length" class="empty">
      <i class="ri-brain-line"></i><b>还没有已发布的项目记忆</b><span>AI 交付后生成的候选可在下方审核。</span>
    </div>
    <div v-else class="memory-list">
      <article v-for="memory in visibleMemories" :key="memory.id" :id="`memory-${memory.id}`" :class="{ selected: route.query.memory === memory.id }">
        <div class="memory-head">
          <span class="category">{{ categoryLabel(memory.category) }}</span>
          <h3>{{ memory.title }}</h3>
          <button aria-label="编辑记忆" title="编辑" @click="openEdit(memory)"><i class="ri-edit-line"></i></button>
          <button class="danger" aria-label="删除记忆" :title="deleteErrors[memory.id] ? '重试删除' : '删除'" @click="remove(memory)">
            <i :class="deleteErrors[memory.id] ? 'ri-refresh-line' : 'ri-delete-bin-line'"></i>
          </button>
        </div>
        <p>{{ memory.content }}</p>
        <div class="memory-links">
          <button v-if="memory.sourceTaskId" @click="openSource(memory)">
            <i class="ri-route-line"></i>{{ memory.sourceRunId ? '来源 Task / AI Run' : '来源 Task' }}
          </button>
          <a v-for="link in memory.evidenceLinks" :key="link" :href="link" target="_blank" rel="noopener">
            <i class="ri-external-link-line"></i>验收证据
          </a>
          <time v-if="memory.updatedAt">更新于 {{ memory.updatedAt.replace('T', ' ').slice(0, 16) }}</time>
        </div>
        <div v-if="deleteErrors[memory.id]" class="inline-error" role="alert">
          {{ deleteErrors[memory.id] }}；点击右上角重试删除。
        </div>
      </article>
    </div>
    <WaoPagination v-if="!loading && !loadError && memoryPageCount > 1" v-model:page="memoryPage" :page-count="memoryPageCount" :total="items.length" aria-label="项目工程记忆分页" />

    <section v-if="!loading && !loadError && candidates.length" class="candidate-list" aria-label="待审核工程记忆">
      <h3>待审核候选（{{ candidates.length }}）</h3>
      <article v-for="candidate in candidates" :key="candidate.id">
        <b>{{ candidate.revision.title }}</b>
        <p>{{ candidate.revision.content }}</p>
        <div class="candidate-actions">
          <button class="primary" :disabled="!!reviewBusy" @click="review(candidate, 'publish')">{{ reviewBusy === candidate.id ? '处理中…' : '审核发布' }}</button>
          <button class="secondary" :disabled="!!reviewBusy" @click="review(candidate, 'reject')">驳回</button>
        </div>
      </article>
      <p v-if="reviewError" class="inline-error" role="alert">{{ reviewError }}</p>
    </section>

    <div v-if="editorOpen" class="editor-mask" @click.self="closeEditor">
      <section v-dialog-focus class="editor" role="dialog" aria-modal="true" aria-labelledby="memory-editor-title">
        <header><h2 id="memory-editor-title">{{ editingId ? '编辑工程记忆' : '新增工程记忆' }}</h2><button aria-label="关闭" @click="closeEditor"><i class="ri-close-line"></i></button></header>
        <label>分类<select v-model="form.category"><option v-for="item in categories" :key="item.value" :value="item.value">{{ item.label }}</option></select></label>
        <label>标题<input v-model="form.title" maxlength="200" placeholder="一句话说明可复用经验" /></label>
        <label>正文<textarea v-model="form.content" maxlength="5000" rows="8" placeholder="记录结论、适用范围和已验证做法"></textarea></label>
        <label>证据链接（每行一个）<textarea v-model="evidenceText" rows="3" placeholder="PR、提交、部署运行或验收链接"></textarea></label>
        <div class="save-status" :class="saveState">
          <span v-if="saveState === 'draft'"><i class="ri-draft-line"></i>草稿已保存在本机</span>
          <span v-else-if="saveState === 'saving'">保存中…</span>
          <span v-else-if="saveState === 'saved'"><i class="ri-checkbox-circle-line"></i>已保存</span>
          <span v-else-if="saveState === 'error'" role="alert"><i class="ri-error-warning-line"></i>{{ saveError }}</span>
        </div>
        <footer><button class="secondary" :disabled="saveState === 'saving'" @click="closeEditor">取消</button><button class="primary" :disabled="saveState === 'saving'" @click="save">{{ saveState === 'error' ? '重试保存' : saveState === 'saving' ? '保存中…' : '保存' }}</button></footer>
      </section>
    </div>
  </section>
</template>

<style scoped>
.memory-panel { margin-top: 14px; }.memory-toolbar,.memory-head,.filters,.memory-links,.editor header,.editor footer { display:flex;align-items:center; }.memory-toolbar { justify-content:space-between;gap:16px; }.memory-toolbar h2,.editor h2 { margin:0;font-size:var(--wao-font-section);color:var(--wao-text); }.primary,.secondary,.memory-links button,.memory-links a { border-radius:var(--wao-radius-control);cursor:pointer;display:inline-flex;align-items:center;gap:5px;text-decoration:none; }.primary { min-height:34px;padding:0 13px;border:1px solid var(--wao-primary);background:var(--wao-primary);color:var(--wao-on-primary); }.primary:hover:not(:disabled) { background:var(--wao-primary-hover); }.secondary { min-height:34px;padding:0 12px;border:1px solid var(--wao-line-control);background:var(--wao-bg-card);color:var(--wao-text-2); }.secondary:hover:not(:disabled) { background:var(--wao-bg-hover);color:var(--wao-text); }.filters { margin-top:14px;gap:8px; }.filters label { flex:1;min-width:180px;display:flex;align-items:center;gap:7px;border:1px solid var(--wao-line-control);background:var(--wao-bg-card);border-radius:var(--wao-radius-control);padding:0 10px;color:var(--wao-text-3); }.filters input { width:100%;height:34px;border:0;outline:0;background:transparent;color:var(--wao-text); }.filters select,.editor select,.editor input,.editor textarea { border:1px solid var(--wao-line-control);background:var(--wao-bg-card);color:var(--wao-text);border-radius:var(--wao-radius-control);outline:0;font:inherit; }.filters select { height:36px;padding:0 10px; }.state,.empty { margin-top:12px;min-height:140px;border:1px solid var(--wao-line);border-radius:var(--wao-radius-card);background:var(--wao-bg-sub);display:flex;align-items:center;justify-content:center;gap:8px;color:var(--wao-text-3);font-size:var(--wao-font-help); }.state.error { color:var(--wao-danger-strong); }.state button { border:0;background:none;color:var(--wao-primary-text);cursor:pointer; }.empty { flex-direction:column; }.empty>i { font-size:var(--wao-font-stat);color:var(--wao-text-3); }.empty b { color:var(--wao-text); }.memory-list { margin-top:12px;display:grid;gap:10px;grid-template-columns:repeat(2,minmax(0,1fr)); }.memory-list article { min-width:0;border:1px solid var(--wao-line);border-radius:var(--wao-radius-card);background:var(--wao-bg-card);padding:15px; }.memory-list article.selected { border-color:var(--wao-primary);background:var(--wao-bg-sub); }.memory-head { gap:7px; }.memory-head h3 { min-width:0;flex:1;margin:0;font-size:var(--wao-font-body);color:var(--wao-text);overflow-wrap:anywhere; }.category { flex:none;padding:2px 7px;border-radius:var(--wao-radius-pill);background:var(--wao-bg-sub);color:var(--wao-text-2);border:1px solid var(--wao-line);font-size:var(--wao-font-caption); }.memory-head button,.editor header>button { width:28px;height:28px;border:0;border-radius:var(--wao-radius-control);background:transparent;color:var(--wao-text-3);cursor:pointer; }.memory-head button:hover,.editor header>button:hover { background:var(--wao-bg-hover);color:var(--wao-text); }.memory-head .danger:hover { color:var(--wao-danger-strong); }.memory-list article>p { margin:10px 0;color:var(--wao-text-2);font-size:var(--wao-font-help);line-height:1.7;white-space:pre-wrap;overflow-wrap:anywhere; }.memory-links { gap:8px;flex-wrap:wrap; }.memory-links button,.memory-links a { padding:0;border:0;background:none;color:var(--wao-text-2);font-size:var(--wao-font-caption); }.memory-links button:hover,.memory-links a:hover { color:var(--wao-text);text-decoration:underline; }.memory-links time { margin-left:auto;color:var(--wao-text-3);font-size:var(--wao-font-caption); }.inline-error { margin-top:9px;color:var(--wao-danger-strong);font-size:var(--wao-font-caption); }.editor-mask { position:fixed;inset:0;z-index:var(--wao-z-modal);background:var(--wao-mask-bg);display:grid;place-items:center;padding:14px; }.editor { width:min(620px,100%);max-height:calc(100dvh - 28px);overflow:auto;box-sizing:border-box;border:1px solid var(--wao-line);border-radius:var(--wao-radius-modal);background:var(--wao-bg-card);box-shadow:var(--wao-shadow-card-hover);padding:20px; }.editor header { justify-content:space-between;margin-bottom:14px; }.editor label { display:grid;gap:6px;margin-top:11px;color:var(--wao-text-2);font-size:var(--wao-font-caption); }.editor select,.editor input,.editor textarea { box-sizing:border-box;width:100%;padding:9px 10px;resize:vertical; }.editor footer { justify-content:flex-end;gap:8px;margin-top:14px; }.save-status { min-height:22px;margin-top:9px;color:var(--wao-text-3);font-size:var(--wao-font-caption); }.save-status span { display:flex;align-items:center;gap:5px; }.save-status.error { color:var(--wao-danger-strong); }.save-status.saved { color:var(--wao-success-strong); }
.candidate-list { margin-top: 18px; display: grid; gap: 10px; }
.candidate-list h3 { margin: 0; font-size: var(--wao-font-body); color: var(--wao-text); }
.candidate-list article { padding: 14px; border: 1px solid var(--wao-line); border-radius: var(--wao-radius-card); background: var(--wao-bg-card); }
.candidate-list article p { white-space: pre-wrap; overflow-wrap: anywhere; color: var(--wao-text-2); }
.candidate-actions { display: flex; gap: 8px; }
.candidate-actions .primary { background: var(--wao-bg-sub); color: var(--wao-text); border: 1px solid var(--wao-line-strong); }
.candidate-actions .primary:hover:not(:disabled) { background: var(--wao-bg-hover); }
@media(max-width:700px){.memory-toolbar{align-items:flex-start;}.memory-toolbar .primary{flex:none;}.filters{align-items:stretch;flex-wrap:wrap;}.filters label{flex-basis:100%;}.filters select,.filters>.secondary{flex:1;}.memory-list{grid-template-columns:1fr;}.editor{padding:16px 14px;}.memory-links time{width:100%;margin-left:0;}}
</style>
