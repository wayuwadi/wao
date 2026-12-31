<script setup lang="ts">
import { projectCompletionLabel } from '@/utils/projectCompletion'
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { storeToRefs } from 'pinia'
import { useSearchDocumentsStore } from '@/stores/searchDocuments'
import SettingsDialogShell from '@/components/ui/SettingsDialogShell.vue'
import { fileDisplayName } from '@/utils/files'
import { contentHit } from '@/utils/contentSearch'
import { useRouter } from 'vue-router'
import { useDataStore } from '@/stores/data'
import { useUiStore } from '@/stores/ui'
import { useNavStore } from '@/stores/nav'
import { useWeReadStore } from '@/stores/weread'
import { useViewportQuery } from '@/composables/viewport'
import { useAutoEvolve } from '@/composables/useAutoEvolve'
import { useGlobalSearchSources } from '@/composables/useGlobalSearchSources'
import {
  buildGlobalSearchCommands,
  filterGlobalSearchCommands,
  isCommandQuery,
  splitHighlightSegments,
  stripCommandPrefix,
} from '@/utils/globalSearchCommands'
import {
  NAVIGATION_CATALOG,
  functionDescription,
  matchesFunction,
  menuLocation,
} from '@/config/navigationCatalog'
import { externalAppItemId, type NavItemId } from '@/config/nav'

type SearchScope =
  | 'all'
  | 'functions'
  | 'chat'
  | 'todo'
  | 'notes'
  | 'docs'
  | 'voice'
  | 'weread'
  | 'lookup'

type GroupKind =
  | 'commands'
  | 'functions'
  | 'chat'
  | 'projects'
  | 'tasks'
  | 'notes'
  | 'docs'
  | 'files'
  | 'voice'
  | 'weread'
  | 'lookup'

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
  previewText?: string
  locationPath: string
  moduleLabel: string
  badge: string
  badgeAccent?: boolean
  snippet?: HitSnippet
  isCommand?: boolean
  go: () => void
}

interface SearchGroup {
  kind: GroupKind
  scope: Exclude<SearchScope, 'all'> | 'commands'
  label: string
  total: number
  remaining: number
  items: Array<SearchItem & { index: number }>
}

const SCOPE_OPTIONS: ScopeOption[] = [
  { value: 'all', label: '全部' },
  { value: 'functions', label: '功能' },
  { value: 'chat', label: '聊天' },
  { value: 'todo', label: '待办' },
  { value: 'notes', label: '小记' },
  { value: 'docs', label: '文档' },
  { value: 'voice', label: '录音' },
  { value: 'weread', label: '书房' },
  { value: 'lookup', label: '查词' },
]

const nav = useNavStore()
const data = useDataStore()
const ui = useUiStore()
const weRead = useWeReadStore()
const router = useRouter()

const q = ref('')
// 手机宽度下输入框放不下长占位符，缩短后避免被硬裁成半个汉字。
const compactViewport = useViewportQuery('(max-width: 650px)')
const composing = ref(false)
const scope = ref<SearchScope>('all')
const documentLimit = ref(50)
const expandedGroups = ref<Partial<Record<GroupKind, boolean>>>({})
const cache = useSearchDocumentsStore()
const { state: documentState } = storeToRefs(cache)
const panel = ref<HTMLElement>()
const inputEl = ref<HTMLInputElement | null>(null)
const resultsEl = ref<HTMLElement | null>(null)
const filterChipsEl = ref<HTMLElement | null>(null)
const resultsCanScrollBottom = ref(false)
const chipsCanScrollRight = ref(false)
const activeResult = ref(0)
let scrollFadeObserver: ResizeObserver | undefined

function syncScrollFades() {
  const list = resultsEl.value
  resultsCanScrollBottom.value = Boolean(
    list && list.scrollHeight - list.clientHeight - list.scrollTop > 4,
  )
  const chips = filterChipsEl.value
  chipsCanScrollRight.value = Boolean(
    chips && chips.scrollWidth - chips.clientWidth - chips.scrollLeft > 4,
  )
}

const commandMode = computed(() => isCommandQuery(q.value))
const commandQuery = computed(() => stripCommandPrefix(q.value))
const highlightKeyword = computed(() =>
  commandMode.value ? commandQuery.value : q.value.trim(),
)

const { chatMatches, voiceMatches, wereadMatches, lookupMatches } = useGlobalSearchSources(
  q,
  commandMode,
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
    expandedGroups.value = {}
    void cache.load()
  },
  { immediate: true },
)

const matchedDocuments = computed(() => {
  const query = commandMode.value ? '' : q.value.trim()
  return cache.documents.flatMap(({ doc, kb, text }) => {
    const titleHit = contentHit(doc.title, query, 18)
    const bodyHit = contentHit(text, query, 24)
    if (query && !titleHit && !bodyHit) return []
    const field = titleHit ? '标题' : '正文'
    return [{ doc, kb, text, hit: compactSnippet(bodyHit || titleHit), field }]
  })
})

const noteMatches = computed(() => matchedDocuments.value.filter((entry) => entry.kb.notes))
const docMatches = computed(() => matchedDocuments.value.filter((entry) => !entry.kb.notes))

watch([q, scope], async () => {
  activeResult.value = 0
  documentLimit.value = 50
  expandedGroups.value = {}
  await nextTick()
  const list = resultsEl.value ?? panel.value?.querySelector<HTMLElement>('.results')
  if (list) list.scrollTop = 0
  syncScrollFades()
})

watch([commandMode, filterChipsEl], async () => {
  await nextTick()
  if (scrollFadeObserver) {
    scrollFadeObserver.disconnect()
    if (resultsEl.value) scrollFadeObserver.observe(resultsEl.value)
    if (filterChipsEl.value) scrollFadeObserver.observe(filterChipsEl.value)
  }
  syncScrollFades()
})

onMounted(() => {
  void nav.loadMenus()
  void data.ensureDomainsLoaded?.(['files'])
  if (typeof ResizeObserver !== 'undefined') {
    scrollFadeObserver = new ResizeObserver(() => syncScrollFades())
    if (resultsEl.value) scrollFadeObserver.observe(resultsEl.value)
    if (filterChipsEl.value) scrollFadeObserver.observe(filterChipsEl.value)
  }
  void nextTick(() =>
    nextTick(() => {
      inputEl.value?.focus()
      syncScrollFades()
    }),
  )
})

onBeforeUnmount(() => {
  scrollFadeObserver?.disconnect()
})

function close() {
  ui.closeSearch()
}

function stripMarkdownForSearch(raw: string): string {
  if (!raw) return ''
  return raw
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/```[^\n]*\n?|```/g, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/^\s{0,3}(?:#{1,6}|>+)\s*/gm, ' ')
    .replace(/[*_~`]+/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

const taskEntries = computed(() => {
  if (!q.value.trim()) return []
  return data.tasks.flatMap((task) => {
    const project = data.projectById(task.project)?.name || '收集箱'
    return [
      {
        key: `task:${task.id}`,
        title: task.title,
        body: stripMarkdownForSearch(task.desc || ''),
        taskId: task.id,
        subId: undefined as string | undefined,
        summary: task.status,
        badge: project,
        locationPath: `待办 › ${project}`,
        icon: 'ri-checkbox-line',
      },
      ...(task.subs ?? [])
        .filter((sub) => sub.id)
        .map((sub) => ({
          key: `sub:${task.id}:${sub.id}`,
          title: sub.text,
          body: stripMarkdownForSearch(sub.desc || ''),
          taskId: task.id,
          subId: sub.id,
          summary: task.title,
          badge: `子任务 · ${project}`,
          locationPath: `待办 › ${project} › ${task.title}`,
          icon: 'ri-node-tree',
        })),
    ]
  })
})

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

function groupLimit(kind: GroupKind) {
  if (!q.value.trim() && scope.value === 'all' && !expandedGroups.value[kind]) return 4
  return documentLimit.value
}

const allSearchGroups = computed<
  Array<{
    kind: GroupKind
    scope: Exclude<SearchScope, 'all'> | 'commands'
    label: string
    total: number
    remaining: number
    items: SearchItem[]
  }>
>(() => {
  if (commandMode.value) {
    const commands = filterGlobalSearchCommands(
      buildGlobalSearchCommands({ router, close }),
      q.value,
    )
    if (!commands.length) return []
    return [
      {
        kind: 'commands',
        scope: 'commands',
        label: '快捷指令',
        total: commands.length,
        remaining: 0,
        items: commands.map<SearchItem>((cmd) => ({
          key: cmd.id,
          icon: cmd.icon,
          iconColor: cmd.iconColor,
          title: cmd.title,
          summary: cmd.description,
          previewText: cmd.description,
          locationPath: cmd.locationPath,
          moduleLabel: cmd.category,
          badge: cmd.badge || cmd.category,
          isCommand: true,
          go: cmd.execute,
        })),
      },
    ]
  }

  const kw = q.value.trim().toLowerCase()
  const gs: Array<{
    kind: GroupKind
    scope: Exclude<SearchScope, 'all'>
    label: string
    total: number
    remaining: number
    items: SearchItem[]
  }> = []

  // 1) 功能与应用
  const functionIds: NavItemId[] = [
    ...NAVIGATION_CATALOG.flatMap((section) => section.items.map((item) => item.id)),
    'navigation',
    ...nav.externalApps.map((app) => externalAppItemId(app.id)),
  ]
  const navFunctions = functionIds
    .filter((id) => matchesFunction(id, nav.itemMeta(id)?.label ?? id, q.value))
    .map<SearchItem>((id) => {
      const meta = nav.itemMeta(id)!
      const title =
        id === 'navigation'
          ? '全部功能'
          : id === 'workspaces' && meta.label === '工作台'
            ? '链接空间'
            : meta.label
      const summary =
        functionDescription(id) ??
        (id.startsWith('external:') ? '打开接入的外部应用。' : '查找 WAO 的全部功能。')
      const badge = nav.layoutLoaded ? menuLocation(id, nav.currentLayout()) : '功能'
      return {
        key: `fn:${id}`,
        icon: meta.icon,
        iconColor: 'var(--wao-primary)',
        title,
        summary,
        previewText: summary,
        locationPath: `功能 › ${badge}`,
        moduleLabel: '功能与应用',
        badge,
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

  const voiceFunctions: SearchItem[] = matchesVoiceRecordings(q.value)
    ? [
        {
          key: 'fn:voice-recordings',
          icon: 'ri-mic-line',
          iconColor: 'var(--wao-primary)',
          title: '录音纪要',
          summary: '查看微信输入法同步来的录音总结与原文。',
          previewText: '查看微信输入法同步来的录音总结与原文。',
          locationPath: '知识库 › 录音纪要',
          moduleLabel: '功能与应用',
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
          previewText: '在额度盈余窗口内自动编排个人域 WAO 持续深化迭代，支持一键急停。',
          locationPath: 'Orca 中心 › 自进化',
          moduleLabel: '功能与应用',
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
      scope: 'functions',
      label: '功能与应用',
      total: allFunctions.length,
      remaining: Math.max(0, allFunctions.length - items.length),
      items,
    })
  }

  // 2) 聊天会话与消息
  if (chatMatches.value.length) {
    const allChat = chatMatches.value.map<SearchItem>((entry) => {
      const isMessage = entry.kind === 'message'
      return {
        key: entry.key,
        icon: isMessage ? 'ri-chat-3-line' : 'ri-discuss-line',
        iconColor: 'var(--wao-primary)',
        title: isMessage
          ? entry.author
            ? `${entry.author} · ${entry.roomTitle}`
            : `${entry.roomTitle} · #${entry.seq}`
          : entry.roomTitle,
        summary: entry.summary,
        previewText: entry.summary,
        locationPath: entry.locationPath,
        moduleLabel: isMessage ? '聊天 · 消息' : '聊天 · 会话',
        badge: entry.badge,
        badgeAccent: isMessage,
        snippet: entry.snippet,
        go: () => {
          close()
          void router.push({
            path: '/communication',
            query: entry.seq
              ? { room: entry.roomId, message: String(entry.seq) }
              : { room: entry.roomId },
          })
        },
      }
    })
    const items = allChat.slice(0, groupLimit('chat'))
    gs.push({
      kind: 'chat',
      scope: 'chat',
      label: '聊天',
      total: allChat.length,
      remaining: Math.max(0, allChat.length - items.length),
      items,
    })
  }

  // 3) 待办（项目 + 任务与子任务）
  const allProjects = data.projects
    .filter((p) => !kw || p.name.toLowerCase().includes(kw) || p.goal.toLowerCase().includes(kw))
    .map<SearchItem>((p) => {
      const summary =
        data.taskLoadState === 'loaded'
          ? projectCompletionLabel(data.tasksByProject(p.id))
          : '任务计数尚未读取'
      return {
        key: `project:${p.id}`,
        icon: 'ri-stack-line',
        iconColor: data.areaColor(p.area) || 'var(--wao-primary)',
        title: p.name,
        summary,
        previewText: p.goal || summary,
        locationPath: `待办 › 项目 › ${p.name}`,
        moduleLabel: '待办 · 项目',
        badge: '项目',
        go: () => {
          close()
          void router.push(`/projects/${p.id}`)
        },
      }
    })
  if (allProjects.length) {
    const items = allProjects.slice(0, groupLimit('projects'))
    gs.push({
      kind: 'projects',
      scope: 'todo',
      label: '项目',
      total: allProjects.length,
      remaining: Math.max(0, allProjects.length - items.length),
      items,
    })
  }

  if (kw) {
    const allTasks = taskEntries.value.flatMap<SearchItem>((entry) => {
      const titleHit = contentHit(entry.title, q.value, 18)
      const bodyHit = contentHit(entry.body, q.value, 24)
      if (!titleHit && !bodyHit) return []
      return [
        {
          key: entry.key,
          icon: entry.icon,
          iconColor: 'var(--wao-primary-text)',
          title: entry.title,
          summary: entry.summary,
          previewText: entry.body || entry.summary,
          locationPath: entry.locationPath,
          moduleLabel: '待办',
          badge: entry.badge,
          snippet: compactSnippet(bodyHit),
          go: () => {
            const query = q.value.trim()
            close()
            void nextTick(() => ui.openTask(entry.taskId, entry.subId, query || undefined))
          },
        },
      ]
    })
    if (allTasks.length) {
      const items = allTasks.slice(0, groupLimit('tasks'))
      gs.push({
        kind: 'tasks',
        scope: 'todo',
        label: '任务与子任务',
        total: allTasks.length,
        remaining: Math.max(0, allTasks.length - items.length),
        items,
      })
    }
  }

  // 4) 小记
  if (noteMatches.value.length) {
    const allNotes = noteMatches.value.map<SearchItem>(({ doc, text, hit, field }) => ({
      key: `note:${doc.id}`,
      icon: 'ri-sticky-note-line',
      iconColor: 'var(--wao-primary-text)',
      title: doc.title,
      summary: kw ? undefined : '最近更新',
      previewText: text ? text.slice(0, 180) : '暂无正文预览',
      locationPath: '小记',
      moduleLabel: '小记',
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
      scope: 'notes',
      label: '小记',
      total: allNotes.length,
      remaining: Math.max(0, allNotes.length - items.length),
      items,
    })
  }

  // 5) 文档正文与文件
  if (docMatches.value.length) {
    const allDocs = docMatches.value.map<SearchItem>(({ doc, kb, text, hit, field }) => ({
      key: `doc:${doc.id}`,
      icon: 'ri-file-text-line',
      iconColor: 'var(--wao-primary-text)',
      title: doc.title,
      summary: kw ? undefined : '最近更新',
      previewText: text ? text.slice(0, 180) : '暂无正文预览',
      locationPath: `知识库 › ${kb.name}`,
      moduleLabel: '文档',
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
      scope: 'docs',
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
        const summary =
          file.name && file.name !== displayName ? `${file.name} · ${file.size}` : file.size
        return {
          key: `file:${file.id}`,
          icon: file.icon || 'ri-file-line',
          iconColor: 'var(--wao-primary-text)',
          title: displayName,
          summary,
          previewText: summary || '文件库资源',
          locationPath: `文件库 › ${displayName}`,
          moduleLabel: '文档 · 文件',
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
        scope: 'docs',
        label: '文件',
        total: allFiles.length,
        remaining: Math.max(0, allFiles.length - items.length),
        items,
      })
    }
  }

  // 6) 录音纪要
  if (voiceMatches.value.length) {
    const allVoice = voiceMatches.value.map<SearchItem>((rec) => ({
      key: rec.key,
      icon: 'ri-mic-line',
      iconColor: 'var(--wao-primary-text)',
      title: rec.title,
      summary: rec.summary,
      previewText: rec.summary,
      locationPath: rec.locationPath,
      moduleLabel: '录音纪要',
      badge: rec.badge,
      snippet: rec.snippet,
      go: () => {
        close()
        void router.push({ path: '/voice-recordings', query: { id: rec.id } })
      },
    }))
    const items = allVoice.slice(0, groupLimit('voice'))
    gs.push({
      kind: 'voice',
      scope: 'voice',
      label: '录音纪要',
      total: allVoice.length,
      remaining: Math.max(0, allVoice.length - items.length),
      items,
    })
  }

  // 7) 微信读书书房
  if (wereadMatches.value.length) {
    const allWeRead = wereadMatches.value.map<SearchItem>((book) => ({
      key: book.key,
      icon: 'ri-book-open-line',
      iconColor: 'var(--wao-primary-text)',
      title: book.title,
      summary: book.summary,
      previewText: book.summary,
      locationPath: book.locationPath,
      moduleLabel: '阅读书房',
      badge: book.badge,
      snippet: book.snippet,
      go: () => {
        close()
        weRead.requestFocusNotes(book.bookId)
        void router.push({ path: '/reading', query: { book: book.bookId } })
      },
    }))
    const items = allWeRead.slice(0, groupLimit('weread'))
    gs.push({
      kind: 'weread',
      scope: 'weread',
      label: '阅读书房',
      total: allWeRead.length,
      remaining: Math.max(0, allWeRead.length - items.length),
      items,
    })
  }

  // 8) 查词生词本
  if (lookupMatches.value.length) {
    const allLookup = lookupMatches.value.map<SearchItem>((word) => ({
      key: word.key,
      icon: 'ri-translate-2',
      iconColor: 'var(--wao-primary-text)',
      title: word.term,
      summary: word.meaning,
      previewText: word.meaning,
      locationPath: word.locationPath,
      moduleLabel: '查词生词本',
      badge: word.badge,
      snippet: word.snippet,
      go: () => {
        close()
        void router.push({ path: '/lookup', query: { q: word.term } })
      },
    }))
    const items = allLookup.slice(0, groupLimit('lookup'))
    gs.push({
      kind: 'lookup',
      scope: 'lookup',
      label: '查词生词本',
      total: allLookup.length,
      remaining: Math.max(0, allLookup.length - items.length),
      items,
    })
  }

  return gs
})

const scopeCounts = computed<Record<SearchScope, number>>(() => {
  const counts: Record<SearchScope, number> = {
    all: 0,
    functions: 0,
    chat: 0,
    todo: 0,
    notes: 0,
    docs: 0,
    voice: 0,
    weread: 0,
    lookup: 0,
  }
  if (commandMode.value) return counts
  for (const group of allSearchGroups.value) {
    if (group.scope !== 'commands') {
      counts[group.scope] += group.total
      counts.all += group.total
    }
  }
  return counts
})

const groups = computed<SearchGroup[]>(() => {
  let cursor = 0
  const filtered = commandMode.value
    ? allSearchGroups.value
    : allSearchGroups.value.filter((group) => scope.value === 'all' || group.scope === scope.value)
  return filtered.map((group) => ({
    ...group,
    items: group.items.map((item) => ({ ...item, index: cursor++ })),
  }))
})

const results = computed(() => groups.value.flatMap((group) => group.items))
const selectedItem = computed(() => results.value[activeResult.value] ?? null)

watch(results, async () => {
  activeResult.value = Math.min(activeResult.value, Math.max(0, results.value.length - 1))
  await nextTick()
  syncScrollFades()
})

watch(activeResult, async () => {
  await nextTick()
  panel.value?.querySelector('.result.selected')?.scrollIntoView?.({ block: 'nearest' })
})

const neededDomains = computed(() => {
  if (commandMode.value) return [] as const
  if (scope.value === 'todo') return ['tasks', 'projects'] as const
  if (scope.value === 'docs') return ['files'] as const
  if (scope.value === 'all') return ['tasks', 'files', 'projects'] as const
  return [] as const
})

const incompleteDomains = computed(() =>
  neededDomains.value.filter((domain) => data.loadStates[domain] !== 'loaded'),
)
const failedDomains = computed(() =>
  incompleteDomains.value.filter((domain) => data.loadStates[domain] === 'error'),
)
const domainLabels = { tasks: '任务', files: '文件', projects: '项目' }
const needsDocs = computed(
  () => !commandMode.value && (scope.value === 'all' || scope.value === 'notes' || scope.value === 'docs'),
)
const indexingDocs = computed(
  () => cache.refreshing || (needsDocs.value && documentState.value === 'loading'),
)

function moveResult(direction: number) {
  const count = results.value.length
  if (count) activeResult.value = (activeResult.value + direction + count) % count
}

function openSelected(event: KeyboardEvent) {
  if (composing.value || event.isComposing || event.keyCode === 229) return
  results.value[activeResult.value]?.go()
}

async function selectScope(nextScope: SearchScope) {
  scope.value = nextScope
  await nextTick()
  inputEl.value?.focus({ preventScroll: true })
}

function cycleScope(direction: 1 | -1) {
  const idx = SCOPE_OPTIONS.findIndex((item) => item.value === scope.value)
  const next = SCOPE_OPTIONS[(idx + direction + SCOPE_OPTIONS.length) % SCOPE_OPTIONS.length]
  if (next) {
    scope.value = next.value
    void nextTick(() => {
      panel.value
        ?.querySelector<HTMLElement>(`.filter-chip[data-scope="${next.value}"]`)
        ?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
    })
  }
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

function expandGroup(kind: GroupKind) {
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
  if (event.key === 'Tab' && !commandMode.value) {
    event.preventDefault()
    cycleScope(event.shiftKey ? -1 : 1)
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

async function enterCommandMode() {
  q.value = '>'
  await nextTick()
  inputEl.value?.focus({ preventScroll: true })
}
</script>

<template>
  <SettingsDialogShell
    title="搜索功能与内容"
    width="860px"
    height="min(620px, calc(100dvh - 100px))"
    appearance="palette"
    @close="close"
  >
    <div ref="panel" class="panel" :class="{ 'is-command-mode': commandMode }">
      <div class="search-head">
        <div class="search-bar">
          <i
            :class="[commandMode ? 'ri-terminal-box-line' : 'ri-search-line', 'bar-icon', { accent: commandMode }]"
            aria-hidden="true"
          ></i>
          <span v-if="commandMode" class="mode-pill">指令</span>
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
            :placeholder="
              compactViewport
                ? '搜索功能与内容…'
                : '搜索功能、聊天、待办、小记、文档、录音、书房、查词，或输入 > 执行指令…'
            "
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
            v-if="!commandMode"
            type="button"
            class="cmd-trigger"
            aria-label="进入快捷指令模式"
            title="输入 > 切换快捷指令模式"
            @click="enterCommandMode"
          >
            <kbd class="cmd-kbd">></kbd>
            <span>指令</span>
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
          v-if="!commandMode"
          id="global-search-filters"
          class="filter-bar"
          role="region"
          aria-label="搜索范围筛选"
        >
          <div
            ref="filterChipsEl"
            class="filter-chips"
            :class="{ 'fade-right': chipsCanScrollRight }"
            @scroll.passive="syncScrollFades"
          >
            <button
              v-for="(option, index) in SCOPE_OPTIONS"
              :key="option.value"
              type="button"
              class="filter-chip"
              :class="{
                active: scope === option.value,
                'is-empty': option.value !== 'all' && scopeCounts[option.value] === 0 && scope !== option.value,
              }"
              :data-scope="option.value"
              :aria-pressed="scope === option.value"
              @click="selectScope(option.value)"
              @keydown="onChipKeydown($event, index)"
            >
              <span>{{ option.label }}</span>
              <span
                v-if="q.trim() && scopeCounts[option.value] > 0"
                class="chip-count"
              >{{ scopeCounts[option.value] }}</span>
            </button>
          </div>
          <button
            v-if="needsDocs"
            type="button"
            class="refresh-btn"
            aria-label="刷新正文"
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

        <div v-else class="command-bar" role="region" aria-label="快捷指令模式提示">
          <span class="command-bar-text">
            快捷指令模式 · 输入关键词或拼音过滤（如 <code>主题</code>、<code>自进化</code>、<code>待办</code>）
          </span>
          <button type="button" class="refresh-btn" @click="clearQuery">
            <i class="ri-arrow-go-back-line" aria-hidden="true"></i>
            <span>返回搜索</span>
          </button>
        </div>
      </div>

      <div
        v-if="!commandMode && (failedDomains.length || nav.layoutError || (needsDocs && documentState === 'error'))"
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

      <div class="search-body">
        <div
          id="global-search-results"
          ref="resultsEl"
          class="results"
          :class="{ 'has-bottom-fade': resultsCanScrollBottom }"
          role="listbox"
          aria-label="搜索结果"
          :aria-busy="
            !commandMode &&
            (incompleteDomains.some((domain) => data.loadStates[domain] !== 'error') ||
              (needsDocs && documentState === 'loading'))
          "
          @scroll.passive="syncScrollFades"
        >
          <template v-for="g in groups" :key="g.kind">
            <div class="g-label">
              <span>{{ g.label }}</span>
              <span class="g-count">{{ g.total }}</span>
            </div>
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
              @mouseenter="activeResult = it.index"
              @click="it.go()"
            >
              <i :class="['r-icon', it.icon]" :style="{ color: it.iconColor }" aria-hidden="true"></i>
              <span class="r-main">
                <span class="r-title">
                  <template
                    v-for="(seg, segIdx) in splitHighlightSegments(it.title, highlightKeyword)"
                    :key="segIdx"
                  >
                    <mark v-if="seg.match">{{ seg.text }}</mark>
                    <template v-else>{{ seg.text }}</template>
                  </template>
                </span>
                <span v-if="it.snippet" class="r-snippet">
                  {{ it.snippet.before }}<mark>{{ it.snippet.match }}</mark>{{ it.snippet.after }}
                </span>
                <span v-else-if="it.summary" class="r-sub">{{ it.summary }}</span>
              </span>
              <span class="r-tail">
                <span class="r-badge" :class="{ 'is-message': it.badgeAccent }">{{ it.badge }}</span>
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
              (commandMode || ((!needsDocs || documentState === 'loaded') && !incompleteDomains.length))
            "
            class="empty"
          >
            <p>
              {{
                commandMode
                  ? '没有匹配的快捷指令，试试 >主题、>自进化 或 >待办'
                  : q.trim()
                    ? '没有匹配结果，试试其他关键词'
                    : '输入关键词开始搜索，或输入 > 唤起快捷指令'
              }}
            </p>
            <div v-if="q.trim()" class="empty-actions">
              <button type="button" class="empty-btn" @click="clearQuery">清除关键词</button>
              <button
                v-if="!commandMode && scope !== 'all'"
                type="button"
                class="empty-btn primary"
                @click="searchAll"
              >
                搜索全部内容
              </button>
            </div>
          </div>
        </div>

        <aside class="preview-pane" aria-label="选中项实时预览">
          <template v-if="selectedItem">
            <div class="preview-card">
              <div class="preview-head">
                <span class="preview-icon-wrap">
                  <i
                    :class="[selectedItem.icon, 'preview-icon']"
                    :style="{ color: selectedItem.iconColor }"
                    aria-hidden="true"
                  ></i>
                </span>
                <div class="preview-meta">
                  <span class="preview-module">{{ selectedItem.moduleLabel }}</span>
                  <span class="preview-path">{{ selectedItem.locationPath }}</span>
                </div>
              </div>

              <h3 class="preview-title">
                <template
                  v-for="(seg, segIdx) in splitHighlightSegments(selectedItem.title, highlightKeyword)"
                  :key="segIdx"
                >
                  <mark v-if="seg.match">{{ seg.text }}</mark>
                  <template v-else>{{ seg.text }}</template>
                </template>
              </h3>

              <div class="preview-badges">
                <span class="preview-badge">{{ selectedItem.badge }}</span>
                <span v-if="selectedItem.isCommand" class="preview-badge accent">快捷指令</span>
              </div>

              <div v-if="selectedItem.snippet" class="preview-excerpt">
                <span class="preview-excerpt-label">命中上下文</span>
                <p class="preview-excerpt-body">
                  {{ selectedItem.snippet.before }}<mark>{{ selectedItem.snippet.match }}</mark>{{ selectedItem.snippet.after }}
                </p>
              </div>
              <div v-else-if="selectedItem.previewText || selectedItem.summary" class="preview-excerpt">
                <span class="preview-excerpt-label">{{ selectedItem.isCommand ? '指令说明' : '内容摘要' }}</span>
                <p class="preview-excerpt-body">
                  <template
                    v-for="(seg, segIdx) in splitHighlightSegments(
                      selectedItem.previewText || selectedItem.summary || '',
                      highlightKeyword,
                    )"
                    :key="segIdx"
                  >
                    <mark v-if="seg.match">{{ seg.text }}</mark>
                    <template v-else>{{ seg.text }}</template>
                  </template>
                </p>
              </div>

              <div class="preview-action-row">
                <button
                  type="button"
                  class="preview-open-btn"
                  tabindex="-1"
                  @click="selectedItem.go()"
                >
                  <span>{{ selectedItem.isCommand ? '立即执行' : '立即打开' }}</span>
                  <kbd class="preview-open-kbd">↵</kbd>
                </button>
              </div>
            </div>
          </template>

          <div v-else class="preview-empty">
            <i class="ri-compass-3-line preview-empty-icon" aria-hidden="true"></i>
            <p class="preview-empty-title">全站超级中枢</p>
            <p class="preview-empty-desc">
              支持跨模块秒搜功能、聊天、待办、小记、文档、录音、书房与查词；输入 <code>&gt;</code> 可一键切换主题、新建待办/小记或唤起自进化。
            </p>
          </div>
        </aside>
      </div>

      <div class="footer">
        <span class="footer-status">
          {{
            commandMode
              ? `指令模式 · 共 ${results.length} 条快捷指令`
              : indexingDocs
                ? '正在索引正文…'
                : '仅检索当前可访问内容'
          }}
        </span>
        <div class="footer-hints" :class="{ 'is-command': commandMode }" aria-hidden="true">
          <span class="hint"><kbd class="hint-kbd">↵</kbd> {{ commandMode ? '执行' : '打开' }}</span>
          <span class="hint"><kbd class="hint-kbd">↑↓</kbd> 移动</span>
          <span v-if="!commandMode" class="hint"><kbd class="hint-kbd">Tab</kbd> 切分类</span>
          <span v-if="!commandMode" class="hint"><kbd class="hint-kbd">&gt;</kbd> 指令</span>
          <span v-else class="hint hint-command-return"><kbd class="hint-kbd">⌫</kbd> 返回搜索</span>
          <span class="hint"><kbd class="hint-kbd">Esc</kbd> 关闭</span>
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
  padding: 14px 16px 10px;
  border-bottom: 1px solid var(--wao-divider);
}

.search-bar {
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 44px;
  padding: 0 8px 0 12px;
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
  color: var(--wao-text-3);
}

.bar-icon.accent {
  color: var(--wao-primary-text);
}

.mode-pill {
  flex: none;
  padding: 2px 7px;
  border: 1px solid var(--wao-primary-line);
  border-radius: var(--wao-radius-pill);
  background: var(--wao-primary-soft);
  color: var(--wao-primary-text);
  font-size: var(--wao-font-caption);
  font-weight: var(--wao-weight-heading);
  line-height: 1.25;
}

.search-input {
  flex: 1;
  min-width: 0;
  min-height: 40px;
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
  color: var(--wao-text-3);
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

.cmd-trigger {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  min-height: 28px;
  padding: 0 9px;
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

.cmd-trigger:hover {
  background: var(--wao-primary-soft);
  border-color: var(--wao-primary-line);
  color: var(--wao-primary-text);
}

.cmd-kbd {
  font-family: var(--wao-font-mono);
  font-size: var(--wao-font-caption);
  font-weight: var(--wao-weight-heading);
}

.cmd-trigger:focus-visible,
.filter-chip:focus-visible,
.refresh-btn:focus-visible,
.clear-query:focus-visible,
.mobile-close:focus-visible,
.group-more-btn:focus-visible,
.alert-action:focus-visible,
.empty-btn:focus-visible,
.preview-open-btn:focus-visible {
  outline: 2px solid var(--wao-primary);
  outline-offset: 2px;
}

.filter-bar,
.command-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-top: 10px;
  min-width: 0;
}

.command-bar-text {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: var(--wao-font-caption);
  color: var(--wao-text-2);
}

.command-bar-text code,
.preview-empty-desc code {
  padding: 1px 5px;
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-checkbox);
  background: var(--wao-bg-sub);
  color: var(--wao-primary-text);
  font-family: var(--wao-font-mono);
  font-size: var(--wao-font-caption);
}

.filter-chips {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-wrap: nowrap;
  align-items: center;
  gap: 6px;
  overflow-x: auto;
  scrollbar-width: none;
  padding: 2px 2px;
}

.filter-chips::-webkit-scrollbar {
  display: none;
}

.filter-chips.fade-right {
  -webkit-mask-image: linear-gradient(to right, var(--wao-text) calc(100% - 20px), transparent 100%);
  mask-image: linear-gradient(to right, var(--wao-text) calc(100% - 20px), transparent 100%);
}

.filter-chip {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  min-height: 28px;
  padding: 0 10px;
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-pill);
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

.filter-chip:hover {
  background: var(--wao-bg-hover);
  color: var(--wao-text);
}

.filter-chip.is-empty {
  border-style: dashed;
  background: transparent;
  color: var(--wao-text-3);
}

.filter-chip.active {
  background: var(--wao-primary-soft);
  border-color: var(--wao-primary-line);
  color: var(--wao-primary-text);
  font-weight: var(--wao-weight-heading);
}

.chip-count {
  padding: 1px 5px;
  border-radius: var(--wao-radius-pill);
  background: var(--wao-bg-card);
  color: var(--wao-text-2);
  font-size: var(--wao-font-caption);
  line-height: 1.1;
}

.filter-chip.active .chip-count {
  color: var(--wao-primary-text);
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
  color: var(--wao-text-2);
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
  padding: 8px 16px 0;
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

.search-body {
  flex: 1;
  min-height: 0;
  display: grid;
  grid-template-columns: minmax(0, 62fr) minmax(0, 38fr);
}

.results {
  min-width: 0;
  min-height: 0;
  overflow-y: auto;
  overscroll-behavior: contain;
  padding: 8px 16px 14px;
  scrollbar-gutter: stable;
}

.results.has-bottom-fade {
  -webkit-mask-image: linear-gradient(to bottom, var(--wao-text) calc(100% - 22px), transparent 100%);
  mask-image: linear-gradient(to bottom, var(--wao-text) calc(100% - 22px), transparent 100%);
}

.g-label {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 10px 6px 4px;
  font-size: var(--wao-font-caption);
  font-weight: var(--wao-weight-heading);
  color: var(--wao-text-3);
  line-height: 1.4;
}

.results > .g-label:first-child {
  padding-top: 4px;
}

.g-count {
  font-weight: 400;
  color: var(--wao-text-3);
}

.result {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 10px;
  min-height: 38px;
  padding: 7px 8px;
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
  flex-direction: column;
  gap: 2px;
}

.r-title {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: var(--wao-font-body);
  font-weight: 500;
  line-height: 1.35;
}

.r-sub,
.r-snippet {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: var(--wao-font-caption);
  color: var(--wao-text-3);
  line-height: 1.4;
}

.r-title mark,
.r-snippet mark,
.preview-title mark,
.preview-excerpt-body mark {
  padding: 0 2px;
  border-radius: var(--wao-radius-checkbox);
  background: var(--wao-primary-soft-2);
  color: var(--wao-primary-text);
  font-weight: var(--wao-weight-heading);
}

.r-tail {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.r-badge {
  max-width: 132px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  padding: 2px 7px;
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-checkbox);
  background: var(--wao-bg-sub);
  color: var(--wao-text-2);
  font-size: var(--wao-font-caption);
  line-height: 1.3;
}

.r-badge.is-message {
  border-color: var(--wao-primary-line);
  background: var(--wao-primary-soft);
  color: var(--wao-primary-text);
  font-variant-numeric: tabular-nums;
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

.preview-pane {
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  gap: 12px;
  padding: 14px 16px;
  border-left: 1px solid var(--wao-line);
  background: var(--wao-bg-sub);
  overflow-y: auto;
}

.preview-card {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 14px;
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-card);
  background: var(--wao-bg-card);
}

.preview-head {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}

.preview-icon-wrap {
  flex: none;
  display: inline-grid;
  place-items: center;
  width: 34px;
  height: 34px;
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-sub);
}

.preview-icon {
  font-size: var(--wao-font-card-title);
}

.preview-meta {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.preview-module {
  font-size: var(--wao-font-caption);
  font-weight: var(--wao-weight-heading);
  color: var(--wao-primary-text);
  line-height: 1.3;
}

.preview-path {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: var(--wao-font-caption);
  color: var(--wao-text-3);
  line-height: 1.35;
}

.preview-title {
  margin: 0;
  font-size: var(--wao-font-card-title);
  font-weight: var(--wao-weight-heading);
  color: var(--wao-text);
  line-height: 1.4;
  word-break: break-word;
}

.preview-badges {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.preview-badge {
  padding: 2px 8px;
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-pill);
  background: var(--wao-bg-sub);
  color: var(--wao-text-2);
  font-size: var(--wao-font-caption);
  line-height: 1.35;
}

.preview-badge.accent {
  border-color: var(--wao-primary-line);
  background: var(--wao-primary-soft);
  color: var(--wao-primary-text);
}

.preview-excerpt {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 10px 12px;
  border: 1px solid var(--wao-divider);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-sub);
}

.preview-excerpt-label {
  font-size: var(--wao-font-caption);
  font-weight: var(--wao-weight-heading);
  color: var(--wao-text-3);
  line-height: 1.3;
}

.preview-excerpt-body {
  margin: 0;
  font-size: var(--wao-font-help);
  color: var(--wao-text-2);
  line-height: 1.6;
  word-break: break-word;
}

.preview-action-row {
  display: flex;
  justify-content: flex-end;
  padding-top: 2px;
}

.preview-open-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-height: 32px;
  padding: 0 12px;
  border: 1px solid var(--wao-primary-line);
  border-radius: var(--wao-radius-control);
  background: var(--wao-primary-soft);
  color: var(--wao-primary-text);
  font-size: var(--wao-font-caption);
  font-weight: var(--wao-weight-heading);
  cursor: pointer;
}

.preview-open-btn:hover {
  background: var(--wao-primary-soft-2);
}

.preview-open-kbd {
  font-family: var(--wao-font-mono);
  font-size: var(--wao-font-caption);
}

.preview-empty {
  margin: auto 0;
  padding: 18px 12px;
  text-align: center;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
}

.preview-empty-icon {
  font-size: var(--wao-font-title);
  color: var(--wao-primary-text);
}

.preview-empty-title {
  margin: 0;
  font-size: var(--wao-font-body);
  font-weight: var(--wao-weight-heading);
  color: var(--wao-text);
}

.preview-empty-desc {
  margin: 0;
  font-size: var(--wao-font-caption);
  color: var(--wao-text-3);
  line-height: 1.6;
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
  padding: 8px 16px;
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
  .cmd-trigger,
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
  .clear-query,
  .mobile-close {
    min-height: 44px;
  }
  .clear-query,
  .mobile-close {
    min-width: 44px;
  }
}

@media (max-width: 759px) {
  .search-body {
    grid-template-columns: minmax(0, 1fr);
  }
  .preview-pane {
    display: none;
  }
  .cmd-trigger {
    min-width: 28px;
    padding: 0 7px;
    justify-content: center;
  }
  .cmd-trigger span {
    display: none;
  }
}

@media (max-width: 650px) {
  .search-head {
    padding: max(12px, env(safe-area-inset-top)) 14px 10px;
  }
  .results {
    padding: 8px 14px 14px;
  }
  .mobile-close {
    display: inline-grid;
  }
  .refresh-btn {
    padding: 0 8px;
  }
  .refresh-btn span {
    display: none;
  }
  .r-badge {
    max-width: 108px;
  }
  .r-key {
    display: none;
  }
  .footer {
    padding: 8px 14px max(10px, env(safe-area-inset-bottom));
  }
  .footer-hints {
    display: none;
  }
  .footer-hints.is-command {
    display: inline-flex;
  }
  .footer-hints.is-command .hint:not(.hint-command-return) {
    display: none;
  }
}

@media (max-width: 480px) {
  .search-input {
    font-size: var(--wao-font-reading);
  }
}
</style>
