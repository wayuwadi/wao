<script setup lang="ts">
import { projectCompletionLabel } from '@/utils/projectCompletion'
import { computed, nextTick, onMounted, ref, watch } from 'vue'
import { storeToRefs } from 'pinia'
import { useSearchDocumentsStore } from '@/stores/searchDocuments'
import SettingsDialogShell from '@/components/ui/SettingsDialogShell.vue'
import { fileDisplayName } from '@/utils/files'
import { contentHit, documentSearchText } from '@/utils/contentSearch'
import { useRouter } from 'vue-router'
import { useDataStore } from '@/stores/data'
import { useUiStore } from '@/stores/ui'
import { useNavStore } from '@/stores/nav'
import { useViewportQuery } from '@/composables/viewport'
import { useAutoEvolve } from '@/composables/useAutoEvolve'
import {
  NAVIGATION_CATALOG,
  functionDescription,
  matchesFunction,
  menuLocation,
} from '@/config/navigationCatalog'
import { externalAppItemId, type NavItemId } from '@/config/nav'

type SearchScope = 'all' | 'functions' | 'projects' | 'tasks' | 'notes' | 'docs' | 'files'
type HitSnippet = { before: string; match: string; after: string }

interface ScopeOption {
  value: SearchScope
  label: string
}

interface SearchItem {
  key: string
  icon: string
  iconColor: string
  title: string
  summary?: string
  badge: string
  snippet?: HitSnippet
  go: () => void
}

interface SearchGroup {
  kind: Exclude<SearchScope, 'all'>
  label: string
  total: number
  remaining: number
  items: Array<SearchItem & { index: number }>
}

const SCOPE_OPTIONS: ScopeOption[] = [
  { value: 'all', label: '全部' },
  { value: 'functions', label: '功能' },
  { value: 'projects', label: '项目' },
  { value: 'tasks', label: '任务' },
  { value: 'notes', label: '小记' },
  { value: 'docs', label: '文档正文' },
  { value: 'files', label: '文件' },
]

const nav = useNavStore()
const data = useDataStore()
const ui = useUiStore()
const router = useRouter()

const q = ref('')
// 手机宽度下输入框放不下长占位符，缩短后避免被硬裁成半个汉字。
const compactViewport = useViewportQuery('(max-width: 650px)')
const composing = ref(false)
const filtersOpen = ref(false)
const scope = ref<SearchScope>('all')
const documentLimit = ref(50)
const expandedGroups = ref<Partial<Record<Exclude<SearchScope, 'all'>, boolean>>>({})
const cache = useSearchDocumentsStore()
const { state: documentState } = storeToRefs(cache)
const panel = ref<HTMLElement>()
const inputEl = ref<HTMLInputElement | null>(null)
const activeResult = ref(0)

const activeScopeLabel = computed(
  () => SCOPE_OPTIONS.find((item) => item.value === scope.value)?.label ?? '全部',
)

function loadDocuments() {
  return cache.load(true)
}

function compactSnippet(hit: ReturnType<typeof contentHit>): HitSnippet | undefined {
  if (!hit) return undefined
  return {
    before: hit.before.replace(/\s+/g, ' '),
    match: hit.match.replace(/\s+/g, ' '),
    after: hit.after.replace(/\s+/g, ' '),
  }
}

watch(
  () => cache.identity,
  () => {
    q.value = ''
    scope.value = 'all'
    filtersOpen.value = false
    expandedGroups.value = {}
    void cache.load()
  },
  { immediate: true },
)

const matchedDocuments = computed(() => {
  const query = q.value.trim()
  return cache.documents.flatMap(({ doc, kb, text }) => {
    const titleHit = contentHit(doc.title, query, 18)
    const bodyHit = contentHit(text, query, 18)
    if (query && !titleHit && !bodyHit) return []
    const field = titleHit ? '标题' : '正文'
    return [{ doc, kb, hit: compactSnippet(bodyHit || titleHit), field }]
  })
})

const noteMatches = computed(() => matchedDocuments.value.filter((entry) => entry.kb.notes))
const docMatches = computed(() => matchedDocuments.value.filter((entry) => !entry.kb.notes))

watch([q, scope], async () => {
  activeResult.value = 0
  documentLimit.value = 50
  expandedGroups.value = {}
  await nextTick()
  const list = panel.value?.querySelector<HTMLElement>('.results')
  if (list) list.scrollTop = 0
})

onMounted(() => {
  void nav.loadMenus()
  void data.ensureDomainsLoaded?.(['files'])
  void nextTick(() => nextTick(() => inputEl.value?.focus()))
})

function close() {
  ui.closeSearch()
}

const taskEntries = computed(() =>
  data.tasks.flatMap((task) => {
    const project = data.projectById(task.project)?.name || '收集箱'
    return [
      {
        key: `task:${task.id}`,
        title: task.title,
        body: documentSearchText({ blocks: [{ p: task.desc || '' }] }),
        taskId: task.id,
        subId: undefined as string | undefined,
        summary: task.status,
        badge: project,
        icon: 'ri-checkbox-line',
      },
      ...(task.subs ?? [])
        .filter((sub) => sub.id)
        .map((sub) => ({
          key: `sub:${task.id}:${sub.id}`,
          title: sub.text,
          body: documentSearchText({ blocks: [{ p: sub.desc || '' }] }),
          taskId: task.id,
          subId: sub.id,
          summary: task.title,
          badge: `子任务 · ${project}`,
          icon: 'ri-node-tree',
        })),
    ]
  }),
)

function matchesVoiceRecordings(query: string) {
  const kw = query.trim().toLowerCase()
  if (kw.length < 2) return false
  return ['录音纪要', '录音', 'voice recordings'].some((word) => word.includes(kw))
}
function matchesAutoEvolve(query: string) {
  const kw = query.trim().toLowerCase()
  if (!kw) return false
  return ['自进化', 'auto-evolve', 'autoevolve', 'evolve', '进化', 'orca 自进化'].some((word) =>
    word.includes(kw),
  )
}
function groupLimit(kind: Exclude<SearchScope, 'all'>) {
  if (!q.value.trim() && scope.value === 'all' && !expandedGroups.value[kind]) return 4
  return documentLimit.value
}

const rawGroups = computed(() => {
  const kw = q.value.trim().toLowerCase()
  const gs: Array<{ kind: Exclude<SearchScope, 'all'>; label: string; total: number; remaining: number; items: SearchItem[] }> = []

  const functionIds: NavItemId[] = [
    ...NAVIGATION_CATALOG.flatMap((section) => section.items.map((item) => item.id)),
    'navigation',
    ...nav.externalApps.map((app) => externalAppItemId(app.id)),
  ]
  const navFunctions = functionIds
    .filter((id) => matchesFunction(id, nav.itemMeta(id)?.label ?? id, q.value))
    .map<SearchItem>((id) => {
      const meta = nav.itemMeta(id)!
      return {
        key: `fn:${id}`,
        icon: meta.icon,
        iconColor: 'var(--wao-primary)',
        title:
          id === 'navigation'
            ? '全部功能'
            : id === 'workspaces' && meta.label === '工作台'
              ? '链接空间'
              : meta.label,
        summary:
          functionDescription(id) ??
          (id.startsWith('external:') ? '打开接入的外部应用。' : '查找 WAO 的全部功能。'),
        badge: nav.layoutLoaded ? menuLocation(id, nav.currentLayout()) : '功能',
        go: () => {
          close()
          if (meta.openMode === 'NEW_PAGE')
            window.open(
              meta.newPagePath ?? router.resolve(meta.path).href,
              '_blank',
              'noopener,noreferrer',
            )
          else void router.push(meta.path)
        },
      }
    })
  // 录音纪要是知识库下的分区，没有独立菜单项，这里补一个直达入口。
  const voiceFunctions: SearchItem[] = matchesVoiceRecordings(q.value)
    ? [
        {
          key: 'fn:voice-recordings',
          icon: 'ri-mic-line',
          iconColor: 'var(--wao-primary)',
          title: '录音纪要',
          summary: '查看微信输入法同步来的录音总结与原文。',
          badge: '知识库',
          go: () => {
            close()
            void router.push({ name: 'voice-recordings' })
          },
        },
      ]
    : []
  const autoEvolveFunctions: SearchItem[] = matchesAutoEvolve(q.value)
    ? [
        {
          key: 'fn:auto-evolve',
          icon: 'ri-sparkling-2-line',
          iconColor: 'var(--wao-primary)',
          title: '自进化（Auto-Evolve）',
          summary: '在额度盈余窗口内自动编排个人域 WAO 持续深化迭代，支持一键急停。',
          badge: 'Orca 中心',
          go: () => {
            close()
            useAutoEvolve().openModal()
          },
        },
      ]
    : []
  const allFunctions = [...autoEvolveFunctions, ...navFunctions, ...voiceFunctions]
  if (allFunctions.length) {
    const items = allFunctions.slice(0, groupLimit('functions'))
    gs.push({
      kind: 'functions',
      label: '功能与应用',
      total: allFunctions.length,
      remaining: Math.max(0, allFunctions.length - items.length),
      items,
    })
  }

  const allProjects = data.projects
    .filter((p) => !kw || p.name.toLowerCase().includes(kw) || p.goal.toLowerCase().includes(kw))
    .map<SearchItem>((p) => ({
      key: `project:${p.id}`,
      icon: 'ri-stack-line',
      iconColor: data.areaColor(p.area) || 'var(--wao-primary)',
      title: p.name,
      summary:
        data.taskLoadState === 'loaded'
          ? projectCompletionLabel(data.tasksByProject(p.id))
          : '任务计数尚未读取',
      badge: '项目',
      go: () => {
        close()
        void router.push(`/projects/${p.id}`)
      },
    }))
  if (allProjects.length) {
    const items = allProjects.slice(0, groupLimit('projects'))
    gs.push({
      kind: 'projects',
      label: '项目',
      total: allProjects.length,
      remaining: Math.max(0, allProjects.length - items.length),
      items,
    })
  }

  if (kw) {
    const allTasks = taskEntries.value.flatMap<SearchItem>((entry) => {
      const titleHit = contentHit(entry.title, q.value, 18)
      const bodyHit = contentHit(entry.body, q.value, 18)
      if (!titleHit && !bodyHit) return []
      return [
        {
          key: entry.key,
          icon: entry.icon,
          iconColor: 'var(--wao-primary-text)',
          title: entry.title,
          summary: entry.summary,
          badge: entry.badge,
          snippet: compactSnippet(bodyHit),
          go: () => {
            close()
            void nextTick(() => ui.openTask(entry.taskId, entry.subId))
          },
        },
      ]
    })
    if (allTasks.length) {
      const items = allTasks.slice(0, groupLimit('tasks'))
      gs.push({
        kind: 'tasks',
        label: '任务与子任务',
        total: allTasks.length,
        remaining: Math.max(0, allTasks.length - items.length),
        items,
      })
    }
  }

  if (noteMatches.value.length) {
    const allNotes = noteMatches.value.map<SearchItem>(({ doc, kb, hit, field }) => ({
      key: `note:${doc.id}`,
      icon: 'ri-sticky-note-line',
      iconColor: 'var(--wao-primary-text)',
      title: doc.title,
      summary: kw ? undefined : '最近更新',
      badge: kw ? `小记 · ${field}命中` : '小记',
      snippet: kw ? hit : undefined,
      go: () => {
        close()
        void router.push({
          path: '/notes',
          query: {
            note: doc.id,
            find: q.value.trim(),
            findRequest: String(Date.now()),
            match: field === '标题' ? 'title' : 'body',
          },
        })
      },
    }))
    const items = allNotes.slice(0, groupLimit('notes'))
    gs.push({
      kind: 'notes',
      label: '小记',
      total: allNotes.length,
      remaining: Math.max(0, allNotes.length - items.length),
      items,
    })
  }

  if (docMatches.value.length) {
    const allDocs = docMatches.value.map<SearchItem>(({ doc, kb, hit, field }) => ({
      key: `doc:${doc.id}`,
      icon: 'ri-file-text-line',
      iconColor: 'var(--wao-primary-text)',
      title: doc.title,
      summary: kw ? undefined : '最近更新',
      badge: kw ? `${kb.name} · ${field}命中` : kb.name,
      snippet: kw ? hit : undefined,
      go: () => {
        close()
        void router.push({
          path: `/kb/${kb.id}`,
          query: {
            doc: doc.id,
            find: q.value.trim(),
            findRequest: String(Date.now()),
            match: field === '标题' ? 'title' : 'body',
          },
        })
      },
    }))
    const items = allDocs.slice(0, groupLimit('docs'))
    gs.push({
      kind: 'docs',
      label: '文档正文',
      total: allDocs.length,
      remaining: Math.max(0, allDocs.length - items.length),
      items,
    })
  }

  if (kw) {
    const allFiles = data.files
      .filter((file) => contentHit(`${fileDisplayName(file)} ${file.name}`, q.value))
      .map<SearchItem>((file) => {
        const displayName = fileDisplayName(file)
        return {
          key: `file:${file.id}`,
          icon: file.icon || 'ri-file-line',
          iconColor: 'var(--wao-primary-text)',
          title: displayName,
          summary: file.name && file.name !== displayName ? `${file.name} · ${file.size}` : file.size,
          badge: '文件',
          go: () => {
            close()
            void router.push({
              path: '/files',
              query: { file: file.id, findRequest: String(Date.now()) },
            })
          },
        }
      })
    if (allFiles.length) {
      const items = allFiles.slice(0, groupLimit('files'))
      gs.push({
        kind: 'files',
        label: '文件',
        total: allFiles.length,
        remaining: Math.max(0, allFiles.length - items.length),
        items,
      })
    }
  }

  return gs.filter((group) => scope.value === 'all' || group.kind === scope.value)
})

const groups = computed<SearchGroup[]>(() => {
  let cursor = 0
  return rawGroups.value.map((group) => ({
    ...group,
    items: group.items.map((item) => ({ ...item, index: cursor++ })),
  }))
})

const results = computed(() => groups.value.flatMap((group) => group.items))

watch(results, () => {
  activeResult.value = Math.min(activeResult.value, Math.max(0, results.value.length - 1))
})

watch(activeResult, async () => {
  await nextTick()
  panel.value?.querySelector('.result.selected')?.scrollIntoView?.({ block: 'nearest' })
})

const neededDomains = computed(() =>
  scope.value === 'tasks'
    ? (['tasks'] as const)
    : scope.value === 'files'
      ? (['files'] as const)
      : scope.value === 'projects'
        ? (['projects'] as const)
        : scope.value === 'all'
          ? (['tasks', 'files', 'projects'] as const)
          : [],
)

const incompleteDomains = computed(() =>
  neededDomains.value.filter((domain) => data.loadStates[domain] !== 'loaded'),
)
const failedDomains = computed(() =>
  incompleteDomains.value.filter((domain) => data.loadStates[domain] === 'error'),
)
const domainLabels = { tasks: '任务', files: '文件', projects: '项目' }
const needsDocs = computed(
  () => scope.value === 'all' || scope.value === 'notes' || scope.value === 'docs',
)
const indexingDocs = computed(() => cache.refreshing || (needsDocs.value && documentState.value === 'loading'))

function moveResult(direction: number) {
  const count = results.value.length
  if (count) activeResult.value = (activeResult.value + direction + count) % count
}

function openSelected(event: KeyboardEvent) {
  if (composing.value || event.isComposing || event.keyCode === 229) return
  results.value[activeResult.value]?.go()
}

function focusActiveScopeChip() {
  void nextTick(() => {
    const target =
      panel.value?.querySelector<HTMLButtonElement>('.filter-chip[aria-pressed="true"]') ??
      panel.value?.querySelector<HTMLButtonElement>('.filter-chip')
    target?.focus()
  })
}

function toggleFilters() {
  filtersOpen.value = !filtersOpen.value
  if (filtersOpen.value) focusActiveScopeChip()
  else void nextTick(() => inputEl.value?.focus({ preventScroll: true }))
}

async function selectScope(nextScope: SearchScope) {
  scope.value = nextScope
  await nextTick()
  inputEl.value?.focus({ preventScroll: true })
}

function onChipKeydown(event: KeyboardEvent, index: number) {
  if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
  event.preventDefault()
  const buttons = [
    ...(panel.value?.querySelectorAll<HTMLButtonElement>('.filter-chip') ?? []),
  ]
  if (!buttons.length) return
  const step = event.key === 'ArrowRight' ? 1 : -1
  buttons[(index + step + buttons.length) % buttons.length]?.focus()
}

function expandGroup(kind: Exclude<SearchScope, 'all'>) {
  if (!q.value.trim() && scope.value === 'all' && !expandedGroups.value[kind]) {
    expandedGroups.value = { ...expandedGroups.value, [kind]: true }
    return
  }
  documentLimit.value += 50
}

function searchKeydown(event: KeyboardEvent) {
  // 组合输入期间的方向键与回车属于输入法，不应被搜索导航吞掉。
  if (event.defaultPrevented) return
  if (composing.value || event.isComposing || event.keyCode === 229) {
    // 部分输入法在结束候选时先清空 isComposing；仍不能让 Esc 关闭搜索。
    if (event.key === 'Escape') event.stopPropagation()
    return
  }
  if (event.altKey || event.ctrlKey || event.metaKey) return
  if (event.key === 'Tab' && !event.shiftKey && !filtersOpen.value) {
    event.preventDefault()
    filtersOpen.value = true
    focusActiveScopeChip()
    return
  }
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault()
    moveResult(event.key === 'ArrowDown' ? 1 : -1)
  } else if (event.key === 'Enter') {
    event.preventDefault()
    openSelected(event)
  }
}

async function clearQuery() {
  q.value = ''
  await nextTick()
  inputEl.value?.focus({ preventScroll: true })
}

async function searchAll() {
  scope.value = 'all'
  await nextTick()
  inputEl.value?.focus({ preventScroll: true })
}
</script>

<template>
  <SettingsDialogShell
    title="搜索功能与内容"
    width="680px"
    height="min(600px, calc(100dvh - 120px))"
    appearance="palette"
    @close="close"
  >
    <div ref="panel" class="panel">
      <div class="search-head">
        <div class="search-bar">
          <i class="ri-search-line bar-icon" aria-hidden="true"></i>
          <input
            ref="inputEl"
            v-model="q"
            class="search-input"
            role="combobox"
            aria-label="搜索功能与内容"
            aria-controls="global-search-results"
            aria-expanded="true"
            aria-autocomplete="list"
            :aria-activedescendant="results.length ? `search-result-${activeResult}` : undefined"
            :placeholder="compactViewport ? '搜索功能与内容…' : '搜索功能、项目、任务、小记、文档正文…'"
            @compositionstart="composing = true"
            @compositionend="composing = false"
            @keydown="searchKeydown"
          />
          <button
            v-if="q"
            type="button"
            class="clear-query"
            aria-label="清除搜索关键词"
            title="清除搜索关键词"
            @click="clearQuery"
          >
            <i class="ri-close-circle-line" aria-hidden="true"></i>
          </button>
          <button
            type="button"
            class="filter-toggle"
            :class="{ active: scope !== 'all' || filtersOpen }"
            :aria-expanded="filtersOpen"
            aria-controls="global-search-filters"
            @click="toggleFilters"
          >
            <i class="ri-filter-3-line" aria-hidden="true"></i>
            <span>筛选</span>
            <span v-if="scope !== 'all'" class="filter-badge">{{ activeScopeLabel }}</span>
          </button>
          <button
            type="button"
            class="mobile-close"
            aria-label="关闭搜索"
            @click="close"
          >
            <i class="ri-close-line" aria-hidden="true"></i>
          </button>
        </div>

        <div
          v-if="filtersOpen"
          id="global-search-filters"
          class="filter-bar"
          role="region"
          aria-label="搜索范围筛选"
        >
          <div class="filter-chips">
            <button
              v-for="(option, index) in SCOPE_OPTIONS"
              :key="option.value"
              type="button"
              class="filter-chip"
              :class="{ active: scope === option.value }"
              :data-scope="option.value"
              :aria-pressed="scope === option.value"
              @click="selectScope(option.value)"
              @keydown="onChipKeydown($event, index)"
            >
              {{ option.label }}
            </button>
          </div>
          <button
            v-if="needsDocs"
            type="button"
            class="refresh-btn"
            :disabled="cache.refreshing"
            :aria-busy="cache.refreshing || undefined"
            @click="loadDocuments"
          >
            <i
              :class="cache.refreshing ? 'ri-loader-4-line spin' : 'ri-refresh-line'"
              aria-hidden="true"
            ></i>
            <span>{{ cache.refreshing ? '刷新中…' : '刷新正文' }}</span>
          </button>
        </div>
      </div>

      <div
        v-if="failedDomains.length || nav.layoutError || (needsDocs && documentState === 'error')"
        class="alerts"
      >
        <p v-for="domain in failedDomains" :key="domain" class="search-alert" role="alert">
          <span>{{ domainLabels[domain] }}读取失败，无法确认完整结果。</span>
          <button type="button" class="alert-action" @click="data.retryDomain(domain)">
            重试{{ domainLabels[domain] }}
          </button>
        </p>
        <p v-if="nav.layoutError" class="search-alert" role="alert">
          <span>{{ nav.layoutError }}</span>
          <button type="button" class="alert-action" @click="nav.loadMenus(true)">重试导航</button>
        </p>
        <p v-if="needsDocs && documentState === 'error'" class="search-alert" role="alert">
          <span>
            小记与文档读取失败，尚不能确认是否有匹配。{{
              cache.documents.length ? '以下为上次读取的结果。' : ''
            }}
          </span>
          <button type="button" class="alert-action" @click="loadDocuments">重试正文读取</button>
        </p>
      </div>

      <div
        id="global-search-results"
        class="results"
        role="listbox"
        aria-label="搜索结果"
        :aria-busy="
          incompleteDomains.some((domain) => data.loadStates[domain] !== 'error') ||
          (needsDocs && documentState === 'loading')
        "
      >
        <template v-for="g in groups" :key="g.kind">
          <div class="g-label">{{ g.label }}</div>
          <button
            v-for="it in g.items"
            :id="`search-result-${it.index}`"
            :key="it.key"
            type="button"
            class="result"
            role="option"
            tabindex="-1"
            :aria-selected="activeResult === it.index"
            :class="{ selected: activeResult === it.index }"
            @click="it.go()"
          >
            <i :class="['r-icon', it.icon]" :style="{ color: it.iconColor }" aria-hidden="true"></i>
            <span class="r-main">
              <span class="r-title">{{ it.title }}</span>
              <span v-if="it.snippet" class="r-snippet">
                {{ it.snippet.before }}<mark>{{ it.snippet.match }}</mark>{{ it.snippet.after }}
              </span>
              <span v-else-if="it.summary" class="r-sub">{{ it.summary }}</span>
            </span>
            <span class="r-tail">
              <span class="r-badge">{{ it.badge }}</span>
              <kbd class="r-key" aria-hidden="true">↵</kbd>
            </span>
          </button>
          <div v-if="g.remaining > 0" class="group-more">
            <span class="group-more-text">还有 {{ g.remaining }} 项 · 继续输入以缩小范围</span>
            <button type="button" class="group-more-btn" @click="expandGroup(g.kind)">
              查看更多
            </button>
          </div>
        </template>

        <div
          v-if="
            groups.length === 0 &&
            (!needsDocs || documentState === 'loaded') &&
            !incompleteDomains.length
          "
          class="empty"
        >
          <p>{{ q.trim() ? '没有匹配结果，试试其他关键词' : '输入关键词开始搜索' }}</p>
          <div v-if="q.trim()" class="empty-actions">
            <button type="button" class="empty-btn" @click="clearQuery">清除关键词</button>
            <button v-if="scope !== 'all'" type="button" class="empty-btn primary" @click="searchAll">
              搜索全部内容
            </button>
          </div>
        </div>
      </div>

      <div class="footer">
        <span class="footer-status">
          {{ indexingDocs ? '正在索引正文…' : '仅检索当前可访问内容' }}
        </span>
        <div class="footer-hints" aria-hidden="true">
          <span class="hint"><kbd class="hint-kbd">↵</kbd> 打开</span>
          <span class="hint"><kbd class="hint-kbd">Esc</kbd> 关闭</span>
          <span class="hint"><kbd class="hint-kbd">↑↓</kbd> 移动</span>
          <span class="hint"><kbd class="hint-kbd">Tab</kbd> 筛选</span>
        </div>
      </div>
    </div>
  </SettingsDialogShell>
</template>

<style scoped>
.panel {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
  color: var(--wao-text);
  background: var(--wao-bg-card);
}

.search-head {
  flex: none;
  padding: 12px 14px 8px;
  border-bottom: 1px solid var(--wao-divider);
}

.search-bar {
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 46px;
  padding: 0 8px 0 14px;
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-card);
  background: var(--wao-bg-card);
  transition: border-color 0.14s ease;
}

.search-bar:focus-within {
  border-color: var(--wao-primary-line);
}

.bar-icon {
  flex: none;
  font-size: var(--wao-font-card-title);
  color: var(--wao-text-weak);
}

.search-input {
  flex: 1;
  min-width: 0;
  min-height: 42px;
  padding: 0;
  border: 0;
  outline: none;
  background: transparent;
  color: var(--wao-text);
  font: inherit;
  font-size: var(--wao-font-doc);
}

.search-input:focus,
.search-input:focus-visible {
  outline: none;
}

.clear-query,
.mobile-close {
  flex: none;
  display: inline-grid;
  place-items: center;
  width: 28px;
  height: 28px;
  padding: 0;
  border: 0;
  border-radius: var(--wao-radius-control);
  background: transparent;
  color: var(--wao-text-weak);
  font-size: var(--wao-font-card-title);
  cursor: pointer;
}

.clear-query:hover,
.mobile-close:hover {
  background: var(--wao-bg-hover);
  color: var(--wao-text);
}

.mobile-close {
  display: none;
}

.filter-toggle {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  min-height: 30px;
  padding: 0 10px;
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-sub);
  color: var(--wao-text-2);
  font-size: var(--wao-font-caption);
  line-height: 1;
  cursor: pointer;
  white-space: nowrap;
  transition:
    background-color 0.14s ease,
    border-color 0.14s ease,
    color 0.14s ease;
}

.filter-toggle:hover {
  background: var(--wao-bg-hover);
  border-color: var(--wao-line-strong);
  color: var(--wao-text);
}

.filter-toggle.active {
  background: var(--wao-primary-soft);
  border-color: var(--wao-primary-line);
  color: var(--wao-primary-text);
}

.filter-toggle:focus-visible,
.filter-chip:focus-visible,
.refresh-btn:focus-visible,
.clear-query:focus-visible,
.mobile-close:focus-visible,
.group-more-btn:focus-visible,
.alert-action:focus-visible,
.empty-btn:focus-visible {
  outline: 2px solid var(--wao-primary);
  outline-offset: 2px;
}

.filter-badge {
  padding: 2px 6px;
  border-radius: var(--wao-radius-pill);
  background: var(--wao-bg-card);
  color: var(--wao-primary-text);
  font-size: var(--wao-font-caption);
  font-weight: var(--wao-weight-heading);
  line-height: 1.1;
}

.filter-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-top: 8px;
  padding: 2px 2px 0;
}

.filter-chips {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.filter-chip {
  min-height: 28px;
  padding: 0 10px;
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-pill);
  background: var(--wao-bg-sub);
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
  line-height: 1;
  cursor: pointer;
  white-space: nowrap;
  transition:
    background-color 0.14s ease,
    border-color 0.14s ease,
    color 0.14s ease;
}

.filter-chip:hover {
  background: var(--wao-bg-hover);
  color: var(--wao-text);
}

.filter-chip.active {
  background: var(--wao-primary-soft);
  border-color: var(--wao-primary-line);
  color: var(--wao-primary-text);
  font-weight: var(--wao-weight-heading);
}

.refresh-btn {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  min-height: 28px;
  padding: 0 10px;
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-control);
  background: transparent;
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
  line-height: 1;
  cursor: pointer;
  white-space: nowrap;
}

.refresh-btn:hover:not(:disabled) {
  background: var(--wao-bg-hover);
  color: var(--wao-text);
  border-color: var(--wao-line-control);
}

.refresh-btn:disabled {
  cursor: default;
}

.spin {
  animation: search-spin 0.9s linear infinite;
}

@keyframes search-spin {
  to {
    transform: rotate(360deg);
  }
}

.alerts {
  flex: none;
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 8px 14px 0;
}

.search-alert {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin: 0;
  padding: 6px 10px;
  border: 1px solid var(--wao-warning-line);
  border-radius: var(--wao-radius-control);
  background: var(--wao-warning-bg);
  color: var(--wao-warning-strong);
  font-size: var(--wao-font-caption);
  line-height: 1.4;
}

.alert-action {
  padding: 2px 8px;
  border: 1px solid var(--wao-warning-line);
  border-radius: var(--wao-radius-checkbox);
  background: var(--wao-bg-card);
  color: var(--wao-warning-strong);
  font-size: var(--wao-font-caption);
  line-height: 1.4;
  cursor: pointer;
}

.results {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  overscroll-behavior: contain;
  padding: 6px 10px 12px;
  scrollbar-gutter: stable;
}

.g-label {
  padding: 10px 10px 4px;
  font-size: var(--wao-font-caption);
  font-weight: var(--wao-weight-heading);
  color: var(--wao-text-weak);
  line-height: 1.4;
}

.results > .g-label:first-child {
  padding-top: 6px;
}

.result {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 10px;
  min-height: 38px;
  padding: 7px 10px;
  border: 0;
  border-radius: var(--wao-radius-control);
  background: transparent;
  color: var(--wao-text);
  font: inherit;
  text-align: left;
  cursor: pointer;
  transition: background-color 0.12s ease;
}

.result:hover {
  background: var(--wao-bg-hover);
}

.result.selected {
  background: var(--wao-primary-soft);
}

.r-icon {
  flex: none;
  width: 18px;
  text-align: center;
  font-size: var(--wao-font-card-title);
}

.r-main {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: baseline;
  gap: 8px;
}

.r-title {
  flex: 0 1 auto;
  min-width: 0;
  max-width: 55%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: var(--wao-font-body);
  font-weight: 500;
  line-height: 1.45;
}

.r-sub,
.r-snippet {
  flex: 1 1 0;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: var(--wao-font-help);
  color: var(--wao-text-3);
  line-height: 1.45;
}

.r-snippet mark {
  padding: 0 2px;
  border-radius: var(--wao-radius-checkbox);
  background: var(--wao-primary-soft-2);
  color: var(--wao-primary-text);
}

.r-tail {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.r-badge {
  max-width: 168px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  padding: 2px 7px;
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-checkbox);
  background: var(--wao-bg-sub);
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
  line-height: 1.3;
}

.result.selected .r-badge {
  border-color: var(--wao-primary-line);
  background: var(--wao-bg-card);
  color: var(--wao-primary-text);
}

.r-key {
  min-width: 20px;
  padding: 1px 4px;
  border: 1px solid var(--wao-primary-line);
  border-radius: var(--wao-radius-checkbox);
  background: var(--wao-bg-card);
  color: var(--wao-primary-text);
  font-family: var(--wao-font-mono);
  font-size: var(--wao-font-caption);
  line-height: 1.25;
  text-align: center;
  opacity: 0;
}

.result.selected .r-key {
  opacity: 1;
}

.group-more {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  margin: 4px 2px 6px;
  padding: 7px 12px;
  border: 1px solid var(--wao-divider);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-sub);
}

.group-more-text {
  min-width: 0;
  font-size: var(--wao-font-caption);
  color: var(--wao-text-3);
}

.group-more-btn {
  flex: none;
  min-height: 26px;
  padding: 0 10px;
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-card);
  color: var(--wao-text-2);
  font-size: var(--wao-font-caption);
  line-height: 1;
  cursor: pointer;
  white-space: nowrap;
}

.group-more-btn:hover {
  background: var(--wao-bg-hover);
  color: var(--wao-text);
}

.empty {
  padding: var(--wao-space-4) var(--wao-space-2);
  text-align: center;
  color: var(--wao-text-3);
  font-size: var(--wao-font-body);
}

.empty p {
  margin: 0;
}

.empty-actions {
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  gap: 8px;
  margin-top: 12px;
}

.empty-btn {
  min-height: 32px;
  padding: 0 12px;
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-card);
  color: var(--wao-text-2);
  font-size: var(--wao-font-help);
  cursor: pointer;
}

.empty-btn:hover {
  background: var(--wao-bg-hover);
  color: var(--wao-text);
}

.empty-btn.primary {
  border-color: var(--wao-primary-line);
  background: var(--wao-primary-soft);
  color: var(--wao-primary-text);
}

.footer {
  flex: none;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 8px 14px;
  border-top: 1px solid var(--wao-divider);
  background: var(--wao-bg-sub);
  font-size: var(--wao-font-caption);
  color: var(--wao-text-3);
}

.footer-status {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.footer-hints {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 10px;
}

.hint {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  white-space: nowrap;
}

.hint-kbd {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 20px;
  padding: 1px 5px;
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-checkbox);
  background: var(--wao-bg-card);
  color: var(--wao-text-2);
  font-family: var(--wao-font-mono);
  font-size: var(--wao-font-caption);
  line-height: 1.25;
}

@media (prefers-reduced-motion: reduce) {
  .search-bar,
  .filter-toggle,
  .filter-chip,
  .result {
    transition: none;
  }
  .spin {
    animation: none;
  }
}

@media (pointer: coarse) {
  .result,
  .filter-chip,
  .refresh-btn,
  .filter-toggle,
  .clear-query,
  .mobile-close {
    min-height: 44px;
  }
  .clear-query,
  .mobile-close {
    min-width: 44px;
  }
}

@media (max-width: 650px) {
  .search-head {
    padding-top: max(12px, env(safe-area-inset-top));
  }
  .mobile-close {
    display: inline-grid;
  }
  .r-title {
    max-width: 65%;
  }
  .r-badge {
    max-width: 112px;
  }
  .r-key {
    display: none;
  }
  .footer {
    padding-bottom: max(10px, env(safe-area-inset-bottom));
  }
  .footer-hints {
    display: none;
  }
}

@media (max-width: 480px) {
  .search-input {
    font-size: var(--wao-font-reading);
  }
}
</style>
