import { TaskWriteUnconfirmed } from '@/api/taskWriteReceipt'
import { TaskWriteStorageUnavailable } from '@/api/taskWriteJournal'
import { saveTaskMenuOperation, type TaskMenuAction, type TaskMenuRequest } from '@/api/taskMenu'
import { useTaskLabelsStore } from '@/stores/taskLabels'
import { quickDraftRecoveryId, isRecoveredQuickDraft, sameQuickDraftContent } from '@/utils/quickDraftRecovery'
import type { IdentitySelection } from '@/api/digitalMembers'
import { computed, markRaw, reactive, ref, shallowReactive, watch, onScopeDispose, toRaw } from 'vue'
import { connectTaskChanges, type TaskChangeHint, type TaskChangeItem } from '@/api/taskChanges'
import { PreviousTodoWriteRecovered } from '@/api/dayWorkspace'
import { cancelCompanionResponse, captureCompanionTicket, respondWithCompanion, type CompanionTicket } from '@/composables/quietCompanions'
import { isTaskFinished } from '@/utils/projectCompletion'
import { firstMarkdownTextLine } from '@/utils/markdownTitle'
import { directoryParents } from '@/utils/knowledgeDirectory'
import { desktopHost } from '@/utils/desktopHost'
import { taskDraftWindowId, readTaskDrafts, writeTaskDraft, removeTaskDraft, isTaskDraftDeleted, markTaskDraftDeleted } from '@/utils/taskDraftStorage'
import { defineStore } from 'pinia'
import {
  apiAddTaskComment,
  apiArchiveDoc,
  apiDeleteTask,
  apiDeleteTaskComment,
  apiUpdateTaskComment,
  apiUnarchiveDoc,
  apiCreateDoc,
  apiCreateFolder,
  apiCreateJob,
  apiCreateKb,
  apiCreateKbGroup,
  apiCreateNote,
  apiCreateProject,
  apiCreateVaultGroup,
  apiCreateVaultItem,
  apiDeleteDoc,
  apiDeleteFolder,
  apiDeleteFile,
  apiDeleteHostedPage,
  apiSetPublication,
  apiDeleteJob,
  apiDeleteKb,
  apiReorderKbs,
  apiDeleteProject,
  apiDeleteVaultGroup,
  apiDeleteVaultItem,
  apiPatchDoc,
  apiPatchJob,
  apiPatchKb,
  apiPatchProject,
  apiPatchVaultItem,
  apiPauseJob,
  apiDeleteImage,
  apiPutTask,
  apiGetTask,
  apiMoveSubtask,
  apiPromoteSubtask,
  apiMoveTask,
  apiReorderSubtasks,
  apiReorderChildTasks,
  apiMoveDoc,
  apiMoveKnowledgeNode,
  type MoveDocResponse,
  apiReauthJob,
  apiUploadImage,
  apiUploadFile,
  apiSaveHostedPage,
  apiPurgeTrash,
  apiRenameFile,
  apiReplaceFile,
  apiReplaceHostedPage,
  apiRenameFolder,
  apiRenameKbGroup,
  apiRenameVaultGroup,
  apiReorderVaultGroups,
  apiReorderDocs,
  apiRestoreTrash,
  apiResumeJob,
  apiRevealVaultItem,
  apiRunJob,
  fetchAreas,
  fetchArchivedDocs,
  fetchDoc,
  fetchDocs,
  fetchFiles,
  fetchHostedPages,
  fetchGoals,
  fetchImages,
  fetchJobs,
  fetchKbGroups,
  fetchKbs,
  fetchProjects,
  fetchSchedule,
  fetchSuggestions,
  fetchTasks,
  fetchTrash,
  fetchVault,
  type CreateJobPayload,
  type CreateKbPayload,
  type GoalDto,
  type FileUploadProgress,
  type PatchJobPayload,
  type PatchKbPayload,
} from '@/api/board'
import { blocksToText, textToBlocks } from '@/utils/doc'
import { legacyProjection, resolvedRichContent } from '@/utils/richDoc'
import { flushActiveEditors } from '@/utils/editorFlushRegistry'
import { readDocumentDraft, removeDocumentDraft, writeDocumentDraft, type DocumentDraft } from '@/utils/documentDrafts'
import { nowIso } from '@/utils/time'
import { useCurrentDay } from '@/composables/now'
import { mergeSubtasks } from '@/utils/subtaskMerge'
import { assignChangedFields, sameJson, mergeServerList } from '@/utils/mergeServerList'
import { createResourceListLoader } from '@/utils/resourceListLoader'
import { createReadRecovery } from '@/utils/readRecovery'
import { isSessionPaused } from '@/utils/sessionRecovery'
import { subtaskState } from '@/utils/subtaskTree'
import { useTodoUndoStore } from '@/stores/todoUndo'
import { mergeKbSpaceOrder } from '@/composables/kbSpaceDragReorder'
import { useUiStore } from '@/stores/ui'
import { useSessionStore } from '@/stores/session'
import { DAILY_RITUAL_TODO_ACTIVITY_EVENT } from '@/utils/dailyRituals'
import type {
  AiRun, Area, AutomationJob, Comment, Doc, DocBlock, FileItem, HostedPage, ImageItem, ImageRef, RichDocContent,
  KnowledgeBase, Project, ScheduleItem, SubtaskState, Suggestion, Task, TaskGroup, TaskStep, TrashEntry, VaultGroup, VaultItem,
} from '@/types'

/** 兜底分组的 id：项目还没建过分组时，所有任务都算落在它里面。 */
export const DEFAULT_TASK_GROUP = 'tg-default'

/** 文档编辑覆盖（标题 / 正文 Markdown）。 */
interface DocEdit {
  sourceInputIds?: string[]
  title?: string
  text?: string
  content?: RichDocContent
  baseRev?: number
}
/** 解析后的可编辑文档视图。 */
export interface ResolvedDoc {
  base: Doc
  title: string
  text: string
  blocks: DocBlock[]
  content: RichDocContent
}

function emptyDoc(id: string): Doc {
  return { id, title: '', author: 'wg', created: '—', updated: '—', links: [], blocks: [], backlinks: [] }
}

function unwrapRaw<T>(value: T): T {
  return value && typeof value === 'object' ? toRaw(value) : value
}

/** 仅对重型只读 AST/块数组标记 markRaw，避免 Vue 3 为整棵文档树创建深层 Proxy 与 targetMap。 */
function markRawRichContent(content: RichDocContent): RichDocContent
function markRawRichContent(content: RichDocContent | null | undefined): RichDocContent | null | undefined
function markRawRichContent(content: RichDocContent | null | undefined): RichDocContent | null | undefined {
  if (content === null || content === undefined || typeof content !== 'object') return content
  const raw = unwrapRaw(content)
  const rawDocument = raw.document && typeof raw.document === 'object' ? markRaw(unwrapRaw(raw.document)) : raw.document
  if (Object.isFrozen(raw)) {
    return markRaw({ ...raw, document: rawDocument })
  }
  if (raw.document !== rawDocument) raw.document = rawDocument
  return markRaw(raw)
}

function prepareDocForStore(doc: Doc): Doc {
  const raw = unwrapRaw(doc)
  const nextContent = raw.content ? markRawRichContent(raw.content) : raw.content
  const nextBlocks = Array.isArray(raw.blocks) ? markRaw(unwrapRaw(raw.blocks)) : raw.blocks
  const nextBacklinks = Array.isArray(raw.backlinks) ? markRaw(unwrapRaw(raw.backlinks)) : raw.backlinks
  const nextLinks = Array.isArray(raw.links) ? markRaw(unwrapRaw(raw.links)) : raw.links
  if (
    nextContent === raw.content &&
    nextBlocks === raw.blocks &&
    nextBacklinks === raw.backlinks &&
    nextLinks === raw.links &&
    !Object.isFrozen(raw)
  ) {
    return raw
  }
  return {
    ...raw,
    content: nextContent,
    blocks: nextBlocks,
    backlinks: nextBacklinks,
    links: nextLinks,
  }
}

function prepareDocEditForStore(edit: DocEdit): DocEdit {
  const raw = unwrapRaw(edit)
  if (!raw.content) return raw
  const nextContent = markRawRichContent(raw.content)
  return Object.isFrozen(raw) ? { ...raw, content: nextContent } : (raw.content = nextContent, raw)
}

function sameDocEdit(a: DocEdit, b: DocEdit): boolean {
  const rawA = unwrapRaw(a)
  const rawB = unwrapRaw(b)
  if ((rawA.title ?? undefined) !== (rawB.title ?? undefined)) return false
  if ((rawA.text ?? undefined) !== (rawB.text ?? undefined)) return false
  if ((rawA.baseRev ?? undefined) !== (rawB.baseRev ?? undefined)) return false
  const idsA = rawA.sourceInputIds ?? undefined
  const idsB = rawB.sourceInputIds ?? undefined
  if (!sameJson(idsA, idsB)) return false
  return sameJson(rawA.content ?? undefined, rawB.content ?? undefined)
}

function sameDocSnapshot(a: Doc, b: Doc): boolean {
  const rawA = unwrapRaw(a)
  const rawB = unwrapRaw(b)
  if (rawA === rawB) return true
  if (
    rawA.id !== rawB.id ||
    rawA.rev !== rawB.rev ||
    rawA.updated !== rawB.updated ||
    rawA.created !== rawB.created ||
    rawA.title !== rawB.title ||
    rawA.kbId !== rawB.kbId ||
    rawA.folderId !== rawB.folderId ||
    rawA.author !== rawB.author ||
    rawA.pageType !== rawB.pageType ||
    rawA.bodyLoaded !== rawB.bodyLoaded ||
    rawA.detailLoaded !== rawB.detailLoaded ||
    rawA.auto !== rawB.auto ||
    rawA.systemGenerated !== rawB.systemGenerated
  ) return false
  const contentA = rawA.content ? unwrapRaw(rawA.content) : null
  const contentB = rawB.content ? unwrapRaw(rawB.content) : null
  if ((contentA?.version ?? null) !== (contentB?.version ?? null)) return false
  if ((contentA?.markdown ?? null) !== (contentB?.markdown ?? null)) return false
  return (
    sameJson(rawA.tags, rawB.tags) &&
    sameJson(rawA.blocks, rawB.blocks) &&
    sameJson(rawA.links, rawB.links) &&
    sameJson(rawA.backlinks, rawB.backlinks) &&
    sameJson(contentA?.document, contentB?.document)
  )
}

/**
 * 领域数据 store —— 真实 API 数据的前端单一数据源。
 * 变更先在内存内生效；文档高级正文优先写入 IndexedDB，并保留 localStorage 兼容迁移。
 */

const DOC_KEY = 'wao-docs-v1'
const TASK_DRAFT_KEY = 'wao-task-drafts-v1'
// Pinia 返回的任务是 Proxy，structuredClone 会直接抛 DataCloneError；业务实体只含 JSON 数据。
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T

export type SaveState = 'idle' | 'saving' | 'saved' | 'error'
export type DataLoadState = 'idle' | 'loading' | 'loaded' | 'error'
export type DataDomain = 'areas' | 'projects' | 'tasks' | 'knowledge' | 'docs' | 'automation'
  | 'files' | 'images' | 'vault' | 'schedule' | 'suggestions' | 'goals'

const DATA_DOMAINS: DataDomain[] = [
  'areas', 'projects', 'tasks', 'knowledge', 'docs', 'automation',
  'files', 'images', 'vault', 'schedule', 'suggestions', 'goals',
]
/**
 * 仅在启动时预取核心工作区领域（领域、项目、任务、知识库目录）；
 * 其余领域（文档正文、图床、自动化、文件、密码库、日程、建议、目标）按路由或交互按需读取，减少首屏请求阻塞。
 */
const EAGER_DATA_DOMAINS: DataDomain[] = ['areas', 'projects', 'tasks', 'knowledge']
const DEFERRED_HYDRATE_DOMAINS: DataDomain[] = ['files', 'vault', 'schedule', 'suggestions', 'goals']

/**
 * 多端数据同步在连续无变化时逐级退避，避免可见页面每 15 秒永久下载完整项目与任务。
 * 一旦发现变化、请求失败或窗口重新聚焦，就回到最快档保证恢复与协作更新及时。
 */
const SERVER_SYNC_DELAYS_MS = [15_000, 30_000, 60_000] as const
export function nextServerSyncDelay(unchangedRounds: number): number {
  return SERVER_SYNC_DELAYS_MS[
    Math.min(Math.max(unchangedRounds, 0), SERVER_SYNC_DELAYS_MS.length - 1)
  ]!
}

const DOMAIN_ERROR_MESSAGES: Record<DataDomain, string> = {
  areas: '领域读取失败',
  projects: '项目读取失败',
  tasks: '任务读取失败',
  knowledge: '知识库读取失败',
  docs: '文档读取失败',
  automation: '自动化读取失败',
  files: '文件读取失败',
  images: '图床读取失败',
  vault: '密码库读取失败',
  schedule: '日程读取失败',
  suggestions: '建议读取失败',
  goals: '目标读取失败',
}

/**
 * 本地 id 生成器。
 *
 * <p>纯 `Date.now()` 在同一毫秒内会撞号 —— 连续新增几个子任务就可能拿到同一个 id，
 * 之后按 id 定位会全部命中第一条。加一个单调递增的序号把这种情况排除掉。
 */
let idSeq = 0
const uid = (prefix: string) => `${prefix}${Date.now()}${(idSeq++).toString(36)}`

export const useDataStore = defineStore('data', () => {
  const currentDay = useCurrentDay()
  const todayOverride = ref<string | null>(null)
  const today = computed<string>({
    get: () => todayOverride.value ?? currentDay.value,
    set: (value: string) => {
      todayOverride.value = value
    },
  })
  // 生产状态只接受真实接口数据；加载前保持空值，测试样本由测试代码显式注入。
  const areas = ref<Area[]>([])
  const projects = ref<Project[]>([])
  const tasks = ref<Task[]>([])
  const kbs = ref<KnowledgeBase[]>([])
  const reorderingKbs = ref(false)
  const docs = shallowReactive<Record<string, Doc>>({})
  const docsCatalogVersion = ref(0)
  let knowledgeCatalogVersion = 0
  /** 各知识库的归档文档 id；正文仍放在 docs 中，便于打开与恢复。 */
  const archivedDocIds = ref<Record<string, string[]>>({})
  function replaceKnowledgeBases(list: KnowledgeBase[]) {
    knowledgeCatalogVersion++
    kbs.value = list
    const visible = new Set(list.map(item => item.id))
    let removed = false
    for (const id of Object.keys(docs)) if (!visible.has(docs[id]!.kbId ?? '')) { delete docs[id]; removed = true }
    if (removed) docsCatalogVersion.value++
    archivedDocIds.value = Object.fromEntries(Object.entries(archivedDocIds.value).filter(([id]) => visible.has(id)))
  }
  // 兼容旧服务端目录和桌面预览，避免将他人小记放进全局搜索或正文缓存。
  function canCacheDoc(doc: Doc) {
    if (doc.kbId !== 'kb-notes' && !(doc.kbId && kbById(doc.kbId)?.notes)) return true
    const member = useSessionStore().userId
    return !!member && doc.author === member
  }
  function hasDocumentContainer(doc: Doc) {
    if (!doc.kbId) return true
    const kb = kbById(doc.kbId)
    return !!kb && (!doc.folderId || kb.folders.some(folder => folder.id === doc.folderId))
  }
  const autos = ref<AutomationJob[]>([])
  const files = ref<FileItem[]>([])
  const hostedPages = ref<HostedPage[]>([])
  const hostedPageLoadState = ref<DataLoadState>('idle')
  const hostedPageLoadError = ref('')
  const imgs = ref<ImageItem[]>([])
  const vault = ref<VaultGroup[]>([])
  const schedule = ref<ScheduleItem[]>([])
  const suggestions = ref<Suggestion[]>([])
  const goals = ref<GoalDto[]>([])
  /** 尚未被服务端确认的任务快照；刷新或意外关闭页面后仍可恢复。 */
  const taskDraftWindow = taskDraftWindowId()
  const taskDrafts = ref<Record<string, Task>>(loadTaskDrafts())
  let taskDataMember = useSessionStore().userId
  let taskDataAccount = useSessionStore().account?.accountId
  /** 用户自建知识库分组（个人库归入其中）。 */
  const myGroups = ref<{ id: string; name: string }[]>([])

  /** 核心领域、项目、任务接口是否均已成功接入真实后端。 */
  const apiLive = ref(false)
  /** 任务必须以服务端结果为准；加载期间和失败后都不能把 fixtures 当成用户数据展示。 */
  const taskLoadState = ref<DataLoadState>('loading')
  const taskSnapshotReady = ref(false)
  const taskLoadError = ref('')
  /** 文件库也是播放器的真实曲目源；失败时必须显式报错，不能把空列表伪装成“没有音乐”。 */
  const fileLoadState = ref<DataLoadState>('idle')
  const fileLoadError = ref('')
  /** 各业务域独立暴露加载结果，页面不会再用空状态或原型数据掩盖慢请求与失败。 */
  const loadStates = reactive<Record<DataDomain, DataLoadState>>(
    Object.fromEntries(DATA_DOMAINS.map((domain) => [
      domain,
      EAGER_DATA_DOMAINS.includes(domain) ? 'loading' : 'idle',
    ])) as Record<DataDomain, DataLoadState>,
  )
  const loadErrors = reactive<Partial<Record<DataDomain, string>>>({})
  const recoveringDomains = reactive(new Set<DataDomain>())
  let dataLoadGeneration = 0
  const loadRecovery = createReadRecovery<DataDomain>({
    pending: recoveringDomains,
    identity: () => {
      const session = useSessionStore()
      return session.userId ? `${session.account?.accountId ?? ''}:${session.userId}` : ''
    },
    available: () => !document.hidden && navigator.onLine && !isSessionPaused(),
    failed: domain => loadStates[domain] === 'error',
    retry: retryDomain,
  })
  window.addEventListener('online', loadRecovery.resume)
  document.addEventListener('visibilitychange', loadRecovery.resume)
  function onDocDraftVisibilityChange() {
    if (document.visibilityState === 'hidden') flushAllLocalDocDrafts()
  }
  document.addEventListener('visibilitychange', onDocDraftVisibilityChange)
  window.addEventListener('pagehide', flushAllLocalDocDrafts)
  onScopeDispose(() => {
    dataLoadGeneration++
    loadRecovery.dispose()
    Object.values(docDraftTimers).forEach(clearTimeout)
    window.removeEventListener('online', loadRecovery.resume)
    document.removeEventListener('visibilitychange', loadRecovery.resume)
    document.removeEventListener('visibilitychange', onDocDraftVisibilityChange)
    window.removeEventListener('pagehide', flushAllLocalDocDrafts)
  })
  watch(() => DATA_DOMAINS.map(domain => loadStates[domain]), () => {
    for (const domain of recoveringDomains) {
      if (loadStates[domain] === 'loaded') loadRecovery.succeeded(domain)
    }
  })
  const filesLoader = createResourceListLoader<FileItem>({
    read: () => fetchFiles(), current: () => files.value, replace: value => { files.value = value }, key: item => item.id ?? item.link,
    loading: () => { fileLoadState.value = loadStates.files = 'loading'; fileLoadError.value = ''; delete loadErrors.files },
    loaded: () => { fileLoadState.value = loadStates.files = 'loaded'; fileLoadError.value = ''; delete loadErrors.files; apiLive.value = true },
    failed: cause => {
      fileLoadState.value = loadStates.files = 'error'
      fileLoadError.value = loadErrors.files = cause instanceof Error && cause.message ? cause.message : '暂时无法读取文件，请稍后重试'
      loadRecovery.queue('files', cause)
    },
  })
  const imagesLoader = createResourceListLoader<ImageItem>({
    read: () => fetchImages(), current: () => imgs.value, replace: value => { imgs.value = value }, key: item => item.id ?? item.url,
    loading: () => { loadStates.images = 'loading'; delete loadErrors.images },
    loaded: () => { loadStates.images = 'loaded'; delete loadErrors.images; apiLive.value = true },
    failed: cause => { loadStates.images = 'error'; loadErrors.images = cause instanceof Error && cause.message ? cause.message : DOMAIN_ERROR_MESSAGES.images; loadRecovery.queue('images', cause) },
  })
  const pagesLoader = createResourceListLoader<HostedPage>({
    read: () => fetchHostedPages(), current: () => hostedPages.value, replace: value => { hostedPages.value = value }, key: item => item.id,
    loading: () => { hostedPageLoadState.value = 'loading'; hostedPageLoadError.value = '' },
    loaded: () => { hostedPageLoadState.value = 'loaded'; hostedPageLoadError.value = ''; apiLive.value = true },
    failed: cause => { hostedPageLoadState.value = 'error'; hostedPageLoadError.value = cause instanceof Error && cause.message ? cause.message : '托管网页读取失败，请稍后重试' },
  })
  const resourceSession = useSessionStore()
  watch(() => `${resourceSession.account?.accountId ?? ''}:${resourceSession.userId}`, () => {
    dataLoadGeneration++
    taskSnapshotReady.value = false
    loadRecovery.reset()
    automationRequest = null
    // Clear immediately, including logout and an account change with the same member id.
    filesLoader.reset(); imagesLoader.reset(); pagesLoader.reset()
    files.value = []; imgs.value = []; hostedPages.value = []
    fileLoadState.value = loadStates.files = 'idle'; fileLoadError.value = ''
    loadStates.images = hostedPageLoadState.value = 'idle'; hostedPageLoadError.value = ''
    delete loadErrors.files; delete loadErrors.images
  }, { flush: 'sync' })
  watch(() => resourceSession.recoveryRequired, required => { if (!required) loadRecovery.resume() })
  /** 密码库读取失败：页面据此显示错误与重试，而不是继续摆着演示凭据。 */
  const vaultError = ref(false)

  /**
   * 从 /api 拉取各域真实数据；加载与失败期间保持空值，不用原型数据掩盖读取失败。
   *
   * <p>按域独立容错（{@code Promise.allSettled}）：单个域（如内容域表尚未建好而 500）失败时，
   * 其余域仍正常接管，且不会拖垮写路径。只要任一已鉴权的启动读路径可达即判定后端在线
   * （{@code apiLive=true}），从而新建 / 更新会真正落库，而非仅本地乐观更新。
   */
  async function hydrate(domains?: DataDomain[]) {
    const requested = new Set(domains ?? EAGER_DATA_DOMAINS)
    const requestMember = useSessionStore().userId
    const requestGeneration = dataLoadGeneration
    const requestCurrent = () => requestGeneration === dataLoadGeneration && requestMember === useSessionStore().userId
    if (taskDataMember !== requestMember || taskDataAccount !== useSessionStore().account?.accountId) {
      for (const domain of DATA_DOMAINS) {
        loadStates[domain] = EAGER_DATA_DOMAINS.includes(domain) ? 'loading' : 'idle'
        delete loadErrors[domain]
      }
      for (const domain of EAGER_DATA_DOMAINS) requested.add(domain)
      tasks.value = []
      taskSnapshotReady.value = false
      projects.value = []
      areas.value = []
      kbs.value = []
      myGroups.value = []
      autos.value = []
      files.value = []
      imgs.value = []
      vault.value = []
      schedule.value = []
      suggestions.value = []
      goals.value = []
      apiLive.value = false
      taskDrafts.value = loadTaskDrafts()
      taskDataMember = requestMember
      taskDataAccount = useSessionStore().account?.accountId
    }
    if (!domains && !tasks.value.length && !projects.value.length && !kbs.value.length) {
      const preview = localPreview('workspace')
      if (preview) {
        projects.value = preview.projects
        kbs.value = preview.kbs
        for (const doc of preview.docs ?? []) {
          if (canCacheDoc(doc) && !docs[doc.id] && !docPending(doc.id)) docs[doc.id] = prepareDocForStore(doc)
        }
        tasks.value = preview.tasks.filter(task => !taskDeletionBlocked(task.id))
        taskSnapshotReady.value = true
        rememberSubBases(tasks.value, new Set())
        for (const task of tasks.value) {
          const draft = taskDrafts.value[task.id]
          if (draft) Object.assign(task, clone(draft))
        }
      }
    }
    const requestedKnowledge = JSON.stringify(kbs.value)
    // 已经进入过按需领域后，手动“重新加载”要继续刷新这些可见数据；首次启动仍保持按需。
    const reloadDocs = !domains && loadStates.docs === 'loaded'
    const reloadImages = !domains && loadStates.images === 'loaded'
    const reloadAutomation = !domains && loadStates.automation === 'loaded'
    if (!domains) {
      for (const domain of DEFERRED_HYDRATE_DOMAINS) {
        if (loadStates[domain] === 'loaded') requested.add(domain)
      }
    }
    const settle = async <T>(domain: DataDomain, load: () => Promise<T>, apply: (value: T) => void): Promise<T | null> => {
      if (!requested.has(domain)) return null
      try {
        const result = await load()
        if (!requestCurrent()) return null
        apply(result)
        loadStates[domain] = 'loaded'
        delete loadErrors[domain]
        apiLive.value = true
        return result
      } catch (cause: unknown) {
        if (!requestCurrent()) return null
        loadStates[domain] = 'error'
        loadErrors[domain] = cause instanceof Error && cause.message
          ? cause.message
          : DOMAIN_ERROR_MESSAGES[domain]
        loadRecovery.queue(domain, cause)
        return null
      }
    }
    for (const domain of requested) {
      loadStates[domain] = 'loading'
      delete loadErrors[domain]
    }
    if (requested.has('tasks')) { taskLoadState.value = 'loading'; taskLoadError.value = '' }
    if (requested.has('files')) { fileLoadState.value = 'loading'; fileLoadError.value = '' }
    if (requested.has('vault')) vaultError.value = false
    // 同账号刷新保留上次读取的内容；只在成功后替换对应域，失败不伪装成空列表。
    const docsReloadRequest = reloadDocs ? refreshDocs() : null
    const imagesReloadRequest = reloadImages ? refreshImages() : null
    const automationReloadRequest = reloadAutomation ? refreshAutomation() : null
    // 任务请求单独处理结果，不等知识库、文件、密码库等无关域的最慢请求全部结束。
    const taskRequest = requested.has('tasks') ? fetchTasks()
      .then((loadedTasks) => {
        if (!requestCurrent()) return loadedTasks
        loadedTasks = loadedTasks.filter(task => !taskDeletionBlocked(task.id))
        const protectedIds = taskProtectedIds()
        mergeList(tasks.value, loadedTasks, protectedIds, syncProtectedTaskMeta)
        rememberSubBases(loadedTasks, protectedIds)
        // 只叠加仍未收到服务端确认的本地草稿，避免刷新把刚输入的长文本吞掉。
        // 草稿里的 subtaskVersion 可能早于服务端已确认的版本，保存时由冲突合并兜底。
        for (const [id, draft] of Object.entries(taskDrafts.value)) {
          if (taskDeletionBlocked(id)) { clearTaskDraft(id); continue }
          const remoteTask = loadedTasks.find((task) => task.id === id)
          if (!remoteTask && (draft.editVersion || draft.subtaskVersion || draft.number != null)) {
            // 缺失也可能是权限撤销，保留本机副本但不放回任务列表或自动提交。
            taskConflicts[id] = true
            taskSaveStates[id] = 'error'
            taskSaveErrors[id] = '任务已删除或不可访问，本机草稿已保留，不能自动恢复为任务'
            tasks.value = tasks.value.filter(task => task.id !== id)
            continue
          }
          if (remoteTask?.editVersion && !draft.editVersion && isRecoveredQuickDraft(requestMember, id) && sameQuickDraftContent(draft, remoteTask)) {
            const existing = tasks.value.find(task => task.id === id)
            if (existing) Object.assign(existing, clone(remoteTask))
            clearTaskDraft(id)
            delete taskConflicts[id]; delete taskSaveErrors[id]
            taskSaveStates[id] = 'saved'; taskSavedAts[id] = nowIso()
            continue
          }
          const current = tasks.value.find((task) => task.id === id)
          if (current) Object.assign(current, clone(draft))
          else tasks.value.unshift(clone(draft))
          if (remoteTask?.editVersion && !draft.editVersion) {
            taskConflicts[id] = true
            taskSaveStates[id] = 'error'
            taskSaveErrors[id] = '旧草稿缺少保存版本，请先查看服务器版并保留本机内容'
          }
          if (!taskSubBases[id]) {
            const remote = loadedTasks.find((task) => task.id === id)
            if (remote) taskSubBases[id] = copyTaskData(remote.subs ?? [])
          }
        }
        taskSnapshotReady.value = true
        taskLoadState.value = 'loaded'
        loadStates.tasks = 'loaded'
        apiLive.value = true
        return loadedTasks
      })
      .catch((cause: unknown) => {
        if (!requestCurrent()) return null
        // 失败不能清掉本机真实输入；错误状态由页面明确展示。
        taskLoadState.value = 'error'
        taskLoadError.value = cause instanceof Error && cause.message
          ? cause.message
          : '暂时无法读取任务，请稍后重试'
        loadStates.tasks = 'error'
        loadErrors.tasks = taskLoadError.value
        loadRecovery.queue('tasks', cause)
        return null
      }) : Promise.resolve(null)
    const fileRequest = requested.has('files')
      ? refreshFiles().then(loaded => loaded ? files.value : null)
      : Promise.resolve(null)
    const knowledgeRequest = settle('knowledge', () => Promise.all([fetchKbs(), fetchKbGroups()]), ([kb, groups]) => {
      // A confirmed local create/delete/move after this request owns the newer tree.
      // The next refresh starts with that tree and can accept other clients' changes.
      if (JSON.stringify(kbs.value) === requestedKnowledge) replaceKnowledgeBases(kb)
      myGroups.value = groups
    })
    const [a, p, t, knowledge, fl, va, sc, sg, gl] = await Promise.all([
      settle('areas', fetchAreas, value => { areas.value = value }),
      settle('projects', fetchProjects, value => { projects.value = value }), taskRequest,
      knowledgeRequest, fileRequest,
      settle('vault', fetchVault, value => { vault.value = normalizeVaultGroups(value) }),
      settle('schedule', fetchSchedule, value => { schedule.value = value }),
      settle('suggestions', fetchSuggestions, value => { suggestions.value = value }),
      settle('goals', fetchGoals, value => { goals.value = value }),
    ])
    if (!requestCurrent()) return
    // 任一已鉴权读路径成功即可证明会话和后端可达；单个慢域不能拖死小记等独立写路径。
    apiLive.value = apiLive.value || [a, p, t, knowledge, fl, va, sc, sg, gl].some(result => result !== null)
    if (requested.has('vault')) vaultError.value = va === null
    if (apiLive.value) {
      // 项目/任务都拿到真实快照后才启动合并轮询；读取失败由自动恢复队列继续处理。
      if (loadStates.projects === 'loaded' && loadStates.tasks === 'loaded') {
        lastServerSyncFingerprint = serverSyncFingerprint(p ?? projects.value, t ?? tasks.value)
        startSync()
      }
      if (t !== null) Object.keys(taskDrafts.value).forEach(persistTask)
    }
    await Promise.all([docsReloadRequest, imagesReloadRequest, automationReloadRequest])
  }

  /** 按需读取尚未加载的业务域，重复调用或已加载域自动跳过。 */
  async function ensureDomainsLoaded(domains: DataDomain[]): Promise<void> {
    const idle = [...new Set(domains)].filter(domain => loadStates[domain] === 'idle')
    if (!idle.length) return
    const jobs: Promise<unknown>[] = []
    const batch: DataDomain[] = []
    for (const domain of idle) {
      if (domain === 'docs') jobs.push(ensureDocsLoaded())
      else if (domain === 'images') jobs.push(refreshImages())
      else if (domain === 'automation') jobs.push(ensureAutomationLoaded())
      else if (domain === 'files') jobs.push(refreshFiles())
      else batch.push(domain)
    }
    if (batch.length) jobs.push(hydrate(batch))
    await Promise.all(jobs)
  }

  /** 只重试用户选择的模块，避免文件或密码库失败时刷新全部工作区。 */
  async function retryDomain(domain: DataDomain): Promise<boolean> {
    if (loadStates[domain] === 'loading') return false
    if (domain === 'docs') return refreshDocs()
    if (domain === 'images') return refreshImages()
    if (domain === 'automation') return refreshAutomation()
    await hydrate([domain])
    return loadStates[domain] === 'loaded'
  }

  /**
   * 后台轮询：周期性从后端拉取项目与任务，让其他人 / 其他标签页的新建、状态变更
   * 无需手动大刷即可出现（对齐「新建任务后别人要刷新才可见」的修复）。
   * 仅在页面可见时轮询，避免后台标签页空转；页面重新获得焦点时立即同步一次。
   */
  let syncTimer: ReturnType<typeof setTimeout> | null = null
  let syncing = false
  let syncRequested = false
  let syncWindowBlurred = false
  const SYNC_BLUR_DELAY_MS = 120_000
  let closeTaskStream: (() => void) | undefined
  let unchangedSyncRounds = 0
  let lastServerSyncFingerprint = ''

  function serverSyncFingerprint(projectList: Project[], taskList: Task[]) {
    // This fingerprint controls polling cadence only. Always merge the actual response.
    return JSON.stringify([projectList, taskList.map(task => task.editVersion
      ? [task.id, task.editVersion, task.subtaskVersion, task.updatedAt, task.status, task.title, task.project, task.pr, task.due, task.owner]
      : task)])
  }

  function scheduleSync() {
    if (syncTimer || !apiLive.value || !useSessionStore().userId) return
    const delay = syncWindowBlurred ? SYNC_BLUR_DELAY_MS : nextServerSyncDelay(unchangedSyncRounds)
    syncTimer = setTimeout(() => {
      syncTimer = null
      void syncFromServer()
    }, delay)
  }

  async function syncFromServer() {
    if (!apiLive.value || !useSessionStore().userId) return
    if (syncing) { syncRequested = true; return }
    if (document.hidden || syncWindowBlurred) {
      scheduleSync()
      return
    }
    syncing = true
    const requestIdentity = `${useSessionStore().account?.accountId}:${useSessionStore().userId}`
    const requestedAt = Date.now()
    try {
      const [p, t] = await Promise.all([fetchProjects(), fetchTasks()])
      if (requestIdentity !== `${useSessionStore().account?.accountId}:${useSessionStore().userId}`) return
      const fingerprint = serverSyncFingerprint(p, t)
      const sameFingerprint = fingerprint === lastServerSyncFingerprint
      unchangedSyncRounds = sameFingerprint ? unchangedSyncRounds + 1 : 0
      lastServerSyncFingerprint = fingerprint
      const skipUnchangedLabels =
        unchangedSyncRounds > 0 &&
        Array.isArray(p) &&
        Array.isArray(t) &&
        p.length === projects.value.length &&
        t.length === tasks.value.length
      if (!skipUnchangedLabels) {
        const labels = useTaskLabelsStore()
        // 标签独立保存，不在任务快照中；仅在变更或首轮/聚焦同步时刷新。
        if (labels.ready || labels.loading) void labels.load()
      }
      if (Array.isArray(p)) mergeList(projects.value, p)
      if (Array.isArray(t)) {
        const protectedIds = taskProtectedIds(requestedAt)
        mergeList(
          tasks.value,
          t.filter(task => !taskDeletionBlocked(task.id)),
          protectedIds,
          syncProtectedTaskMeta,
        )
        rememberSubBases(t, protectedIds)
      }
    } catch {
      unchangedSyncRounds = 0
      /* 网络抖动时静默跳过，下个周期重试 */
    } finally {
      syncing = false
      if (syncRequested) { syncRequested = false; void syncFromServer() }
      else scheduleSync()
    }
  }

  function syncImmediately() {
    if (document.hidden || syncWindowBlurred) return
    unchangedSyncRounds = 0
    if (syncTimer) clearTimeout(syncTimer)
    syncTimer = null
    void syncFromServer()
  }

  function onSyncWindowBlur() {
    syncWindowBlurred = true
    if (syncTimer) {
      clearTimeout(syncTimer)
      syncTimer = null
      scheduleSync()
    }
  }

  function onSyncWindowFocus() {
    syncWindowBlurred = false
    if (!document.hidden) syncImmediately()
  }

  /** 按 SSE 附带的 taskId 执行单任务增量拉取与局部合并，失败或批量变更时平滑回退全量拉取。 */
  async function syncTasksIncremental(changes: TaskChangeItem[]) {
    if (!apiLive.value || !useSessionStore().userId || document.hidden) return
    if (!changes.length) {
      syncImmediately()
      return
    }
    if (syncing) {
      syncRequested = true
      return
    }
    const requestIdentity = `${useSessionStore().account?.accountId}:${useSessionStore().userId}`
    const requestedAt = Date.now()
    let fallbackToFull = false
    for (const change of changes) {
      if (requestIdentity !== `${useSessionStore().account?.accountId}:${useSessionStore().userId}`) return
      const protectedIds = taskProtectedIds(requestedAt)
      if (change.action === 'delete') {
        if (protectedIds.has(change.taskId) || pendingTaskIds.has(change.taskId)) continue
        const idx = tasks.value.findIndex((item) => item.id === change.taskId)
        if (idx >= 0) tasks.value.splice(idx, 1)
        continue
      }
      try {
        const remote = await apiGetTask(change.taskId)
        if (requestIdentity !== `${useSessionStore().account?.accountId}:${useSessionStore().userId}`) return
        const freshProtected = taskProtectedIds(requestedAt)
        if (taskDeletionBlocked(remote.id)) continue
        const existing = tasks.value.find((item) => item.id === remote.id)
        if (freshProtected.has(remote.id)) {
          if (existing) syncProtectedTaskMeta(existing, remote)
          continue
        }
        if (existing) assignChangedFields(existing, remote)
        else tasks.value.push(remote)
        rememberSubBases([remote], freshProtected)
      } catch (cause) {
        if (requestIdentity !== `${useSessionStore().account?.accountId}:${useSessionStore().userId}`) return
        const failure = cause as { status?: number; response?: { status?: number } }
        const status = failure?.status ?? failure?.response?.status
        if (status === 404) {
          const freshProtected = taskProtectedIds(requestedAt)
          if (!freshProtected.has(change.taskId) && !pendingTaskIds.has(change.taskId)) {
            const idx = tasks.value.findIndex((item) => item.id === change.taskId)
            if (idx >= 0) tasks.value.splice(idx, 1)
          }
        } else {
          fallbackToFull = true
          break
        }
      }
    }
    if (fallbackToFull) {
      syncImmediately()
      return
    }
    unchangedSyncRounds = 0
    lastServerSyncFingerprint = serverSyncFingerprint(projects.value, tasks.value)
    if (syncTimer) clearTimeout(syncTimer)
    syncTimer = null
    scheduleSync()
  }

  function handleTaskChangeHint(hint?: TaskChangeHint) {
    if (!hint || hint.full || !hint.changes?.length) {
      syncImmediately()
      return
    }
    void syncTasksIncremental(hint.changes)
  }

  /** 处于 EDIT_GUARD_MS 内但无未提交草稿且未 persisting 时，仅回填纯服务端元字段，不触碰用户文本。 */
  function syncProtectedTaskMeta(existing: Task, incoming: Task) {
    if (taskDrafts.value[existing.id] || taskPersisting[existing.id] || lockedSubtaskIds.has(existing.id)) return
    if (incoming.editVersion !== undefined && incoming.editVersion !== existing.editVersion) {
      existing.editVersion = incoming.editVersion
    }
    if (incoming.subtaskVersion !== undefined && incoming.subtaskVersion !== existing.subtaskVersion) {
      existing.subtaskVersion = incoming.subtaskVersion
    }
    if (incoming.updatedAt !== undefined && incoming.updatedAt !== existing.updatedAt) {
      existing.updatedAt = incoming.updatedAt
    }
    if (incoming.number !== undefined && incoming.number !== existing.number) {
      existing.number = incoming.number
    }
  }

  /** 用服务端列表就地合并本地数组：更新已存在项、追加新项、移除已删除项，保持数组引用稳定。 */
  function mergeList<T extends { id: string }>(
    local: T[],
    remote: T[],
    protectedIds = new Set<string>(),
    onProtectedMatch?: (existing: T, incoming: T) => void,
  ) {
    mergeServerList(local, remote, protectedIds, pendingTaskIds, onProtectedMatch)
  }

  let syncListenersBound = false
  function startSync() {
    closeTaskStream?.()
    closeTaskStream = connectTaskChanges(handleTaskChangeHint)
    if (!syncListenersBound) {
      syncListenersBound = true
      window.addEventListener('focus', onSyncWindowFocus)
      window.addEventListener('blur', onSyncWindowBlur)
      document.addEventListener('visibilitychange', syncImmediately)
    }
    if (syncTimer) return
    scheduleSync()
  }

  watch(() => useSessionStore().account?.accountId, () => {
    closeTaskStream?.(); closeTaskStream = undefined
    if (syncTimer) clearTimeout(syncTimer)
    syncTimer = null
    for (const key of Object.keys(taskSubBaseVersions)) delete taskSubBaseVersions[key]
  }, { flush: 'sync' })
  onScopeDispose(() => {
    closeTaskStream?.()
    if (syncTimer) clearTimeout(syncTimer)
    if (syncListenersBound) {
      syncListenersBound = false
      window.removeEventListener('focus', onSyncWindowFocus)
      window.removeEventListener('blur', onSyncWindowBlur)
      document.removeEventListener('visibilitychange', syncImmediately)
    }
  })

  /**
   * 把 AI Run 的服务端状态投影到任务列表，不触发任务自动保存。
   *
   * <p>运行状态由 Runner / 服务端控制；如果这里复用 {@link patchTask}，会把整份浏览器旧快照 PUT
   * 回去，反而可能覆盖刚完成的状态。仅改本地状态即可，下一次任务轮询会再以服务端记录校准。
   * 同一任务有多个运行时，活动运行优先；都结束后以最新创建的一次为准。
   */
  function applyAiRunStatuses(runs: AiRun[]) {
    const byTask = new Map<string, AiRun[]>()
    for (const run of runs) byTask.set(run.taskId, [...(byTask.get(run.taskId) ?? []), run])
    for (const [taskId, taskRuns] of byTask) {
      const active = taskRuns.find((run) => ['queued', 'claimed', 'running'].includes(run.status))
      const latest = active ?? [...taskRuns].sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0]
      const task = taskById(taskId)
      if (!task || !latest) continue
      // “待办 / 收集中”是用户明确把任务退出 AI 执行链路后的人工状态。打开详情会加载全部
      // 历史运行，不能因为旧记录仍是成功、失败甚至活动态，就把已经写透的人工选择改回去。
      if (['待办', '收集中'].includes(task.status)) continue
      // 人工已经验收完成时，运行记录轮询不能把任务重新覆盖为“待验证”。
      if (task.status === '已完成') continue
      // 抽屉首次加载会拿到全部历史运行。服务端任务已经处于“待验证”时，旧的失败 / 暂停记录
      // 只是历史档案，不能因为查看详情就把当前状态降回“进行中”；真正新开的活动运行仍优先投影。
      if (task.status === '待验证' && ['failed', 'cancelled'].includes(latest.status)) continue
      const status = ['queued', 'claimed', 'running'].includes(latest.status)
        ? 'AI 进行中'
        : latest.status === 'succeeded' ? '待验证' : '进行中'
      task.status = status
      task.completedAt = null
    }
  }

  // ---- getters ----
  const areaById = (id: string) => areas.value.find((a) => a.id === id)
  const projectById = (id: string) => projects.value.find((p) => p.id === id)
  const taskById = (id: string) => tasks.value.find((t) => t.id === id)
  const tasksByProject = (pid: string) => tasks.value.filter((t) => t.project === pid)
  const kbById = (id: string) => kbs.value.find((k) => k.id === id)
  const docById = (id: string): Doc | undefined => docs[id]
  const isDocArchived = (id: string): boolean =>
    Object.values(archivedDocIds.value).some((ids) => ids.includes(id))
  const archivedDocsOf = (kbId: string): Doc[] =>
    (archivedDocIds.value[kbId] ?? []).flatMap((id) => docs[id] ? [docs[id]!] : [])

  /** 领域色（找不到用弱灰）。 */
  const areaColor = (id: string) => areaById(id)?.color ?? '#9A9DA9'

  // ---- 自动保存状态 ----
  /**
   * 「正在保存 / 上次保存成功」的登记簿，key 形如 {@code task:t17} / {@code doc:d3}。
   *
   * <p>所有会自动保存的编辑区（任务描述、子任务描述、知识库文档）都往这里记一笔，
   * 右上角的 {@code SaveHint} 据此显示「自动保存成功 14:32」——不给回执，用户没法
   * 确认东西真的写进去了。
   */
  const saveStates = reactive<Record<string, { saving: boolean; savedAt: string | null; failed: boolean; errorMessage: string }>>({})
  const EMPTY_SAVE = { saving: false, savedAt: null, failed: false, errorMessage: '' }
  /** 读某个编辑区的保存状态（没登记过就是「没存过也没在存」）。 */
  const saveState = (key: string) => saveStates[key] ?? EMPTY_SAVE
  function markSaving(key: string) {
    saveStates[key] = { saving: true, savedAt: saveStates[key]?.savedAt ?? null, failed: false, errorMessage: '' }
  }
  /** 一次写透结束：成功才推进「上次保存成功」的时间。 */
  function markSaved(key: string, ok: boolean, errorMessage = '') {
    saveStates[key] = {
      saving: false,
      savedAt: ok ? nowIso() : (saveStates[key]?.savedAt ?? null),
      failed: !ok,
      errorMessage: ok ? '' : errorMessage,
    }
  }

  // ---- 文档高级正文编辑（IndexedDB 草稿 + localStorage 兼容） ----
  function docDraftStorageKey() { return `${DOC_KEY}:${encodeURIComponent(useSessionStore().userId || 'anonymous')}` }
  const docEdits = ref<Record<string, DocEdit>>(loadDocEdits())
  const docConflicts = reactive<Record<string, Doc | null>>({})
  const docDraftErrors = reactive<Record<string, boolean>>({})
  function loadDocEdits(): Record<string, DocEdit> {
    try {
      const parsed = JSON.parse(localStorage.getItem(docDraftStorageKey()) || '{}') as Record<string, DocEdit>
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
      const out: Record<string, DocEdit> = {}
      for (const [id, edit] of Object.entries(parsed)) {
        if (edit && typeof edit === 'object') out[id] = prepareDocEditForStore(edit)
      }
      return out
    } catch {
      return {}
    }
  }
  /** 待写透的文档 patch 计时器（按文档 id 去抖，避免每次按键都请求后端）。 */
  const docPersistTimers: Record<string, ReturnType<typeof setTimeout>> = {}
  const docSavePromises: Record<string, Promise<boolean> | undefined> = {}
  /** 有未写透编辑的文档 id —— 协同拉取时不能用服务端版本盖掉这些文档。 */
  const docDirty = reactive<Record<string, boolean>>({})
  const docEditSequences: Record<string, number> = {}
  const docRestoreSequences: Record<string, number> = {}
  const docLifecycleVersions: Record<string, number> = {}
  const kbLifecycleVersions: Record<string, number> = {}
  const folderLifecycleVersions: Record<string, number> = {}
  const docDraftWrites = new Map<string, Promise<void>>()
  const docDraftCleanups = new Map<string, symbol>()
  const DOC_DRAFT_DEBOUNCE_MS = 350
  const docDraftTimers: Record<string, ReturnType<typeof setTimeout>> = {}
  const pendingDocDrafts: Record<string, { next: DocEdit; base: Doc }> = {}

  function removeLegacyLocalDocDraft(storageKey: string, id: string) {
    try {
      const raw = localStorage.getItem(storageKey)
      if (!raw) return
      const parsed = JSON.parse(raw) as Record<string, DocEdit>
      if (!parsed || typeof parsed !== 'object' || !(id in parsed)) return
      delete parsed[id]
      if (Object.keys(parsed).length) localStorage.setItem(storageKey, JSON.stringify(parsed))
      else localStorage.removeItem(storageKey)
    } catch {
      /* 忽略损坏或不可写的旧兼容缓存 */
    }
  }
  function writeLegacyLocalDocDraftFallback(storageKey: string, id: string, edit: DocEdit) {
    try {
      const raw = localStorage.getItem(storageKey)
      const parsed = raw ? (JSON.parse(raw) as Record<string, DocEdit>) : {}
      const next = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}
      next[id] = edit
      localStorage.setItem(storageKey, JSON.stringify(next))
    } catch {
      /* 降级存储也不可用时保持 docDraftErrors 提示 */
    }
  }
  function cancelLocalDocDraft(id: string) {
    if (docDraftTimers[id]) {
      clearTimeout(docDraftTimers[id])
      delete docDraftTimers[id]
    }
    delete pendingDocDrafts[id]
  }
  function flushLocalDocDraft(id: string): Promise<void> {
    const pending = pendingDocDrafts[id]
    if (docDraftTimers[id]) {
      clearTimeout(docDraftTimers[id])
      delete docDraftTimers[id]
    }
    if (!pending) return Promise.resolve()
    delete pendingDocDrafts[id]
    return persistLocalDocDraft(id, pending.next, pending.base)
  }
  function flushAllLocalDocDrafts() {
    for (const id of Object.keys(pendingDocDrafts)) void flushLocalDocDraft(id)
  }
  function scheduleLocalDocDraft(id: string, next: DocEdit, base: Doc) {
    const snapshot = clone(next)
    // 空闲时立即发起异步 IndexedDB 写入（不阻塞主线程），冷却窗口内的连续编辑合并为一次尾写。
    if (!docDraftTimers[id]) {
      void persistLocalDocDraft(id, snapshot, base)
      docDraftTimers[id] = setTimeout(() => {
        delete docDraftTimers[id]
        if (pendingDocDrafts[id]) void flushLocalDocDraft(id)
      }, DOC_DRAFT_DEBOUNCE_MS)
      return
    }
    pendingDocDrafts[id] = { next: snapshot, base }
    clearTimeout(docDraftTimers[id])
    docDraftTimers[id] = setTimeout(() => {
      delete docDraftTimers[id]
      if (pendingDocDrafts[id]) void flushLocalDocDraft(id)
    }, DOC_DRAFT_DEBOUNCE_MS)
  }

  function trackDocDraftWrite(id: string, request: Promise<void>) {
    const pending = Promise.allSettled([docDraftWrites.get(id), request]).then(() => undefined)
    docDraftWrites.set(id, pending)
    void pending.then(() => { if (docDraftWrites.get(id) === pending) docDraftWrites.delete(id) })
    return request
  }
  let docMemberGeneration = 0
  watch(() => `${useSessionStore().account?.accountId ?? ''}:${useSessionStore().userId}`, () => {
    docMemberGeneration++
    docsRequest = null
    knowledgeRefreshRequest = null
    archivedDocRequests.clear()
    archivedDocIds.value = {}
    docDraftWrites.clear()
    Object.values(docDraftTimers).forEach(clearTimeout)
    Object.keys(docDraftTimers).forEach(id => { delete docDraftTimers[id] })
    Object.keys(pendingDocDrafts).forEach(id => { delete pendingDocDrafts[id] })
    Object.keys(docLifecycleVersions).forEach(id => { delete docLifecycleVersions[id] })
    Object.keys(kbLifecycleVersions).forEach(id => { delete kbLifecycleVersions[id] })
    Object.keys(folderLifecycleVersions).forEach(id => { delete folderLifecycleVersions[id] })
    Object.keys(docs).forEach(id => { delete docs[id] })
    docsCatalogVersion.value++
    loadStates.docs = 'idle'
    delete loadErrors.docs
    docRequests.clear()
    Object.keys(docLoadErrors).forEach(id => { delete docLoadErrors[id] })
    Object.values(docPersistTimers).forEach(clearTimeout)
    Object.keys(docSavePromises).forEach(id => { docSavePromises[id] = undefined })
    Object.keys(docDirty).forEach(id => { delete docDirty[id] })
    Object.keys(docConflicts).forEach(id => { delete docConflicts[id] })
    Object.keys(docDraftErrors).forEach(id => { delete docDraftErrors[id] })
    Object.keys(saveStates).filter(key => key.startsWith('doc:')).forEach(key => { delete saveStates[key] })
    docEdits.value = loadDocEdits()
  }, { flush: 'sync' })
  /** 保存最新本机草稿及基础版本；统一走异步 IndexedDB，仅在 IndexedDB 失败时回落 localStorage 兜底。 */
  async function persistLocalDocDraft(id: string, next: DocEdit, base: Doc): Promise<void> {
    const generation = docMemberGeneration
    const lifecycle = docLifecycleVersions[id] ?? 0
    const memberId = useSessionStore().userId || 'anonymous'
    const storageKey = docDraftStorageKey()
    // Fresh input after restoration cancels an old deletion cleanup, even if the
    // active member changes before an earlier IndexedDB write has settled.
    docDraftCleanups.delete(`${memberId}\0${id}`)
    const content = next.content ?? (next.text != null
      ? { version: 1 as const, document: null, markdown: next.text }
      : resolvedRichContent(base))
    await trackDocDraftWrite(id, writeDocumentDraft({
      id,
      memberId,
      sourceInputIds: next.sourceInputIds,
      title: next.title ?? base.title,
      content,
      baseRev: next.baseRev ?? 1,
      updatedAt: Date.now(),
    })).then(() => {
      removeLegacyLocalDocDraft(storageKey, id)
      if (generation === docMemberGeneration && lifecycle === (docLifecycleVersions[id] ?? 0)) docDraftErrors[id] = false
    }).catch(() => {
      if (generation === docMemberGeneration && lifecycle === (docLifecycleVersions[id] ?? 0)) {
        docDraftErrors[id] = true
        writeLegacyLocalDocDraftFallback(storageKey, id, next)
      }
    })
  }
  /**
   * 合并一次文档编辑（title / text）并异步去抖持久化到 IndexedDB；apiLive 时去抖写透后端。
   *
   * <p>去抖 600ms 是「实时保存」与「别把每次按键都送上网」之间的折中：连续输入时
   * 只在停顿处发一次请求，停手不到一秒内容就已经在服务端了。
   */
  function setDocEdit(id: string, patch: DocEdit) {
    if (!docs[id] && docLifecycleVersions[id]) return
    if (docs[id]?.bodyLoaded === false) {
      markSaved(`doc:${id}`, false, '文档正文尚未加载，请加载成功后再编辑')
      return
    }
    docEditSequences[id] = (docEditSequences[id] ?? 0) + 1
    const base = docs[id] ?? emptyDoc(id)
    const previous = docEdits.value[id]
    const content = patch.content ?? (patch.text != null
      ? { version: 1 as const, document: null, markdown: patch.text }
      : previous?.content ?? resolvedRichContent(base))
    const next: DocEdit = prepareDocEditForStore({
      ...previous,
      ...patch,
      content,
      text: content?.markdown ?? patch.text ?? previous?.text,
      baseRev: previous?.baseRev ?? base.rev ?? 1,
    })
    docEdits.value = { ...docEdits.value, [id]: next }
    scheduleLocalDocDraft(id, next, base)
    docDirty[id] = true
    delete docConflicts[id]
    if (!apiLive.value) {
      markSaved(`doc:${id}`, false)
      return
    }
    markSaving(`doc:${id}`)
    clearTimeout(docPersistTimers[id])
    docPersistTimers[id] = setTimeout(() => void persistDocNow(id), 600)
  }

  /** 立即写透一篇文档；飞行中再次修改会在本次响应后自动补交最新草稿。 */
  async function persistDocNow(id: string): Promise<boolean> {
    clearTimeout(docPersistTimers[id])
    if (pendingDocDrafts[id]) void flushLocalDocDraft(id)
    if (!docs[id] && docLifecycleVersions[id]) return false
    if (docs[id]?.bodyLoaded === false) return false
    if (docConflicts[id]) return false
    if (docSavePromises[id]) return docSavePromises[id]!
    const pending = docEdits.value[id]
    if (!pending) return true
    const captured = clone(pending)
    if (!captured?.content) return true
    const resolved = docOf(id)
    markSaving(`doc:${id}`)
    const requestGeneration = docMemberGeneration
    const requestCatalogVersion = knowledgeCatalogVersion
    const requestLifecycle = docLifecycleVersions[id] ?? 0
    const isCurrentRequest = () => requestGeneration === docMemberGeneration && requestLifecycle === (docLifecycleVersions[id] ?? 0)
    const requestMember = useSessionStore().userId || 'anonymous'
    const requestStorageKey = docDraftStorageKey()
    const request = apiPatchDoc(id, {
      sourceInputIds: captured.sourceInputIds,
      title: resolved.title,
      blocks: legacyProjection(captured.content),
      content: captured.content,
      expectedRev: captured.baseRev ?? resolved.base.rev ?? 1,
    }).then(async (saved) => {
      if (!isCurrentRequest()) return false
      if (requestCatalogVersion !== knowledgeCatalogVersion && !hasDocumentContainer(saved)) {
        markSaved(`doc:${id}`, false, '文档已删除或不可访问，本机草稿已保留')
        return false
      }
      docs[id] = prepareDocForStore(saved)
      docsCatalogVersion.value++
      markSaved(`doc:${id}`, true)
      const latest = docEdits.value[id]
      if (latest && sameDocEdit(latest, captured)) {
        cancelLocalDocDraft(id)
        const { [id]: _dropped, ...rest } = docEdits.value
        docEdits.value = rest
        docDirty[id] = false
        delete docDraftErrors[id]
        removeLegacyLocalDocDraft(requestStorageKey, id)
        await removeDocumentDraft(requestMember, id).catch(() => undefined)
      } else if (latest) {
        cancelLocalDocDraft(id)
        latest.sourceInputIds = latest.sourceInputIds?.filter(request => !captured.sourceInputIds?.includes(request))
        latest.baseRev = saved.rev ?? (captured.baseRev ?? 1) + 1
        // 第一版已落库，后续输入的草稿必须记住新基线；否则补交失败后刷新会误判为协同冲突。
        await persistLocalDocDraft(id, latest, saved)
        if (!isCurrentRequest()) return false
        clearTimeout(docPersistTimers[id])
        docPersistTimers[id] = setTimeout(() => void persistDocNow(id), 100)
      }
      return true
    }).catch(async (cause: unknown) => {
      if (!isCurrentRequest()) return false
      const message = cause instanceof Error ? cause.message : ''
      const status = (cause as { status?: number; response?: { status?: number } })?.status
        ?? (cause as { response?: { status?: number } })?.response?.status
      markSaved(`doc:${id}`, false, message)
      const isConflictError =
        status === 409 ||
        message.includes('其他窗口') ||
        message.includes('刷新后处理') ||
        message.includes('内容已修改')
      if (isConflictError) {
        try {
          const remote = await fetchDoc(id)
          if (isCurrentRequest()) docConflicts[id] = prepareDocForStore(remote)
        } catch {
          if (isCurrentRequest()) docConflicts[id] = docs[id] ? prepareDocForStore(docs[id]!) : null
        }
      }
      return false
    }).finally(() => {
      if (docSavePromises[id] === request) docSavePromises[id] = undefined
    })
    docSavePromises[id] = request
    return request
  }
  /** 是否有还没写透后端的本地编辑。 */
  const docPending = (id: string) => docDirty[id] === true

  /** 从 IndexedDB 找回浏览器草稿；旧 localStorage 草稿会平滑迁移至 IndexedDB 后清理。 */
  async function restoreDocumentDraft(id: string): Promise<boolean> {
    if (docs[id]?.bodyLoaded === false && !(await ensureDocLoaded(id))) return false
    const restoreGeneration = docMemberGeneration
    const restoreLifecycle = docLifecycleVersions[id] ?? 0
    const editSequence = docEditSequences[id] ?? 0
    const restoreSequence = docRestoreSequences[id] = (docRestoreSequences[id] ?? 0) + 1
    const memberId = useSessionStore().userId || 'anonymous'
    const storageKey = docDraftStorageKey()
    const legacy = docEdits.value[id]
    const base = docs[id] ?? emptyDoc(id)
    let draft: DocumentDraft | null
    if (legacy) {
      const content = legacy.content ?? { version: 1 as const, document: null, markdown: legacy.text ?? resolvedRichContent(base).markdown }
      draft = {
        id, memberId, title: legacy.title ?? base.title, content,
        baseRev: legacy.baseRev ?? base.rev ?? 1, updatedAt: Date.now(),
      }
      await trackDocDraftWrite(id, writeDocumentDraft(draft))
        .then(() => {
          removeLegacyLocalDocDraft(storageKey, id)
          if (restoreGeneration === docMemberGeneration && restoreLifecycle === (docLifecycleVersions[id] ?? 0)) docDraftErrors[id] = false
        })
        .catch(() => { if (restoreGeneration === docMemberGeneration && restoreLifecycle === (docLifecycleVersions[id] ?? 0)) docDraftErrors[id] = true })
    } else {
      draft = await readDocumentDraft(memberId, id).catch(() => null)
    }
    if (!draft || restoreGeneration !== docMemberGeneration || restoreLifecycle !== (docLifecycleVersions[id] ?? 0) || memberId !== (useSessionStore().userId || 'anonymous')
      || editSequence !== (docEditSequences[id] ?? 0)
      || restoreSequence !== docRestoreSequences[id]
      || base !== docs[id]) return false
    const sameAsServer = sameJson(draft.content, resolvedRichContent(unwrapRaw(base)))
      && draft.title === base.title
    if (sameAsServer) {
      cancelLocalDocDraft(id)
      const { [id]: _dropped, ...rest } = docEdits.value
      docEdits.value = rest
      docDirty[id] = false
      delete docDraftErrors[id]
      removeLegacyLocalDocDraft(storageKey, id)
      await removeDocumentDraft(memberId, id).catch(() => undefined)
      return false
    }
    docEdits.value = {
      ...docEdits.value,
      [id]: prepareDocEditForStore({ sourceInputIds: draft.sourceInputIds, title: draft.title, text: draft.content.markdown, content: draft.content, baseRev: draft.baseRev }),
    }
    docDirty[id] = true
    if ((base.rev ?? 1) !== draft.baseRev) {
      docConflicts[id] = prepareDocForStore(base)
      markSaved(`doc:${id}`, false)
    } else if (apiLive.value) {
      markSaving(`doc:${id}`)
      clearTimeout(docPersistTimers[id])
      docPersistTimers[id] = setTimeout(() => void persistDocNow(id), 100)
    } else {
      markSaved(`doc:${id}`, false)
    }
    return true
  }
  /**
   * 用服务端版本替换本地文档（协同心跳发现别人改过时）。
   *
   * <p>本地正在输入（还有未写透的编辑）时直接跳过 —— 宁可晚一个心跳周期合上，
   * 也不能把用户刚敲的半句话吞掉。
   */
  function applyRemoteDoc(doc: Doc): boolean {
    if (!canCacheDoc(doc)) return false
    if (!docs[doc.id] && docLifecycleVersions[doc.id]) return false
    if (docPending(doc.id) || (doc.rev ?? 1) < (docs[doc.id]?.rev ?? 1)) return false
    const override = docEdits.value[doc.id]
    docs[doc.id] = prepareDocForStore(doc)
    docsCatalogVersion.value++
    // 内容其实一样（多半是自己刚存的那一版转了一圈回来）就别动覆盖，
    // 否则编辑器会因为文本换了个写法而重灌一次内容，光标白跳。
    const remoteMarkdown = resolvedRichContent(doc).markdown
    if (override && override.text != null && override.text !== remoteMarkdown) {
      cancelLocalDocDraft(doc.id)
      const { [doc.id]: _dropped, ...rest } = docEdits.value
      docEdits.value = rest
      removeLegacyLocalDocDraft(docDraftStorageKey(), doc.id)
      void removeDocumentDraft(useSessionStore().userId || 'anonymous', doc.id).catch(() => undefined)
    }
    return true
  }
  /** 解析文档：叠加编辑覆盖，返回标题 / Markdown / 块。 */
  function docOf(id: string): ResolvedDoc {
    const d = docs[id] ?? emptyDoc(id)
    const o = docEdits.value[id]
    const title = o?.title != null ? o.title : d.title
    const content = o?.content ?? (o?.text != null
      ? { version: 1 as const, document: null, markdown: o.text }
      : resolvedRichContent(d))
    const text = content.markdown
    const blocks = o?.content || o?.text != null ? legacyProjection(content) : d.blocks
    return { base: d, title, text, blocks, content }
  }

  /** 判断文档是否真的存在尚未落库的改动；空/等价草稿顺手清理，避免阻塞关闭或升级。 */
  function hasActualDocChanges(id: string): boolean {
    if (docConflicts[id]) return true
    const edit = docEdits.value[id]
    if (!edit) {
      if (docDirty[id]) docDirty[id] = false
      if (saveStates[`doc:${id}`]?.failed) delete saveStates[`doc:${id}`]
      return false
    }
    const base = docs[id]
    if (base) {
      const rawBase = unwrapRaw(base)
      const titleSame = (edit.title ?? rawBase.title) === rawBase.title
      const contentSame = sameJson(edit.content ?? resolvedRichContent(rawBase), resolvedRichContent(rawBase))
      if (titleSame && contentSame && !edit.sourceInputIds?.length) {
        cancelLocalDocDraft(id)
        clearTimeout(docPersistTimers[id])
        const { [id]: _dropped, ...rest } = docEdits.value
        docEdits.value = rest
        docDirty[id] = false
        delete docDraftErrors[id]
        if (saveStates[`doc:${id}`]?.failed) delete saveStates[`doc:${id}`]
        removeLegacyLocalDocDraft(docDraftStorageKey(), id)
        void removeDocumentDraft(useSessionStore().userId || 'anonymous', id).catch(() => undefined)
        return false
      }
    }
    return true
  }

  /** 明确放弃当前文档的未保存草稿或冲突状态，解除保存失败/冲突阻塞。 */
  async function discardDocDraft(id: string): Promise<void> {
    clearTimeout(docPersistTimers[id])
    cancelLocalDocDraft(id)
    docEditSequences[id] = (docEditSequences[id] ?? 0) + 1
    if (id in docEdits.value) {
      const { [id]: _dropped, ...rest } = docEdits.value
      docEdits.value = rest
    }
    docDirty[id] = false
    delete docConflicts[id]
    delete docDraftErrors[id]
    delete saveStates[`doc:${id}`]
    removeLegacyLocalDocDraft(docDraftStorageKey(), id)
    await removeDocumentDraft(useSessionStore().userId || 'anonymous', id).catch(() => undefined)
  }

  /** 桌面端本地优先自收敛后安全下调文档 rev 与无冲突草稿的 baseRev，消除假 409 死循环。 */
  function convergeDocRev(id: string, rev: number, syncedFromRev?: number): boolean {
    if (!id || !Number.isSafeInteger(rev) || rev <= 0) return false
    const current = docs[id]
    const edit = docEdits.value[id]
    const matchesSelfConvergence =
      syncedFromRev != null &&
      ((current?.rev ?? 0) === syncedFromRev || edit?.baseRev === syncedFromRev)
    if (!matchesSelfConvergence) {
      if (current && !docPending(id) && !docConflicts[id] && rev > (current.rev ?? 0)) {
        docs[id] = { ...current, rev }
        return true
      }
      return false
    }
    if (current && current.rev !== rev) {
      docs[id] = { ...current, rev }
      docsCatalogVersion.value++
    }
    if (edit && !docConflicts[id] && edit.baseRev === syncedFromRev) {
      edit.baseRev = rev
      if (docs[id]) scheduleLocalDocDraft(id, edit, docs[id]!)
    }
    return true
  }

  /**
   * 重试保存前检查是否为本地自收敛导致的 rev 落后：
   * 若远端正文与标题与本地基线完全一致（无他人改动），则安全对齐最新 rev 并允许立即重试；
   * 若远端正文或标题已变，则切入真正的冲突处理，绝不静默覆盖他人编辑。
   */
  async function refreshDocRevForRetry(id: string): Promise<boolean> {
    const base = docs[id]
    const edit = docEdits.value[id]
    if (!base || !edit) return false
    const generation = docMemberGeneration
    const lifecycle = docLifecycleVersions[id] ?? 0
    try {
      const remote = await fetchDoc(id)
      if (generation !== docMemberGeneration || lifecycle !== (docLifecycleVersions[id] ?? 0)) return false
      const latestBase = docs[id]
      const latestEdit = docEdits.value[id]
      if (!latestBase || !latestEdit) return false
      const sameContent =
        remote.title === latestBase.title &&
        sameJson(resolvedRichContent(remote), resolvedRichContent(latestBase))
      if (!sameContent) {
        docConflicts[id] = prepareDocForStore(remote)
        return false
      }
      const nextRev = remote.rev ?? 1
      if (latestBase.rev !== nextRev) {
        docs[id] = { ...latestBase, rev: nextRev }
        docsCatalogVersion.value++
      }
      latestEdit.baseRev = nextRev
      delete docConflicts[id]
      scheduleLocalDocDraft(id, latestEdit, docs[id]!)
      return true
    } catch {
      return false
    }
  }

  /** 本机离线新建的 local-* 文档同步获得真实服务端 ID 后，平滑迁移内存草稿、目录与保存状态。 */
  function migrateLocalDocId(localId: string, remoteId: string): boolean {
    if (!localId || !remoteId || localId === remoteId) return false
    const hadAny = Boolean(
      docs[localId] ||
      docEdits.value[localId] ||
      docDirty[localId] ||
      docConflicts[localId] ||
      saveStates[`doc:${localId}`] ||
      kbs.value.some(kb => kb.folders.some(folder => folder.docs.includes(localId))),
    )
    if (!hadAny) return false
    if (docs[localId]) {
      if (!docs[remoteId]) docs[remoteId] = prepareDocForStore({ ...unwrapRaw(docs[localId]!), id: remoteId })
      delete docs[localId]
      docsCatalogVersion.value++
    }
    for (const kb of kbs.value) {
      for (const folder of kb.folders) {
        const index = folder.docs.indexOf(localId)
        if (index < 0) continue
        if (folder.docs.includes(remoteId)) folder.docs.splice(index, 1)
        else folder.docs.splice(index, 1, remoteId)
      }
    }
    clearTimeout(docPersistTimers[localId])
    cancelLocalDocDraft(localId)
    if (docEdits.value[localId]) {
      const moved = docEdits.value[localId]!
      const { [localId]: _dropped, ...rest } = docEdits.value
      docEdits.value = { ...rest, [remoteId]: docEdits.value[remoteId] ?? moved }
      if (docs[remoteId]) scheduleLocalDocDraft(remoteId, docEdits.value[remoteId]!, docs[remoteId]!)
    }
    if (docDirty[localId]) {
      docDirty[remoteId] = true
      delete docDirty[localId]
    }
    if (localId in docConflicts) {
      docConflicts[remoteId] = docConflicts[localId] ?? null
      delete docConflicts[localId]
    }
    if (localId in docDraftErrors) {
      docDraftErrors[remoteId] = docDraftErrors[localId]!
      delete docDraftErrors[localId]
    }
    if (saveStates[`doc:${localId}`]) {
      saveStates[`doc:${remoteId}`] = saveStates[`doc:${localId}`]!
      delete saveStates[`doc:${localId}`]
    }
    removeLegacyLocalDocDraft(docDraftStorageKey(), localId)
    void removeDocumentDraft(useSessionStore().userId || 'anonymous', localId).catch(() => undefined)
    if (docDirty[remoteId] && apiLive.value && !docConflicts[remoteId]) {
      clearTimeout(docPersistTimers[remoteId])
      docPersistTimers[remoteId] = setTimeout(() => void persistDocNow(remoteId), 100)
    }
    return true
  }

  /** 本机离线新建的 local-* 清单同步获得真实服务端 ID 后，级联更新内存项目、任务与任务草稿引用。 */
  function migrateLocalProjectId(localId: string, remoteId: string): boolean {
    if (!localId || !remoteId || localId === remoteId) return false
    let migrated = false
    const localIdx = projects.value.findIndex((p) => p.id === localId)
    if (localIdx >= 0) {
      const hasRemote = projects.value.some((p) => p.id === remoteId)
      if (hasRemote) projects.value.splice(localIdx, 1)
      else projects.value[localIdx]!.id = remoteId
      migrated = true
    }
    for (const task of tasks.value) {
      if (task.project === localId) {
        task.project = remoteId
        migrated = true
      }
    }
    for (const draft of Object.values(taskDrafts.value)) {
      if (draft.project === localId) {
        draft.project = remoteId
        storeTaskDraft(draft)
        migrated = true
      }
    }
    return migrated
  }

  /** 本机离线新建的 local-* 知识库获得真实服务端 ID 后，同步迁移内存目录与文档引用。 */
  function migrateLocalKbId(localId: string, remoteId: string): boolean {
    if (!localId || !remoteId || localId === remoteId) return false
    let migrated = false
    const localIdx = kbs.value.findIndex((k) => k.id === localId)
    if (localIdx >= 0) {
      const hasRemote = kbs.value.some((k) => k.id === remoteId)
      if (hasRemote) kbs.value.splice(localIdx, 1)
      else kbs.value[localIdx]!.id = remoteId
      migrated = true
    }
    for (const doc of Object.values(docs)) {
      if (doc.kbId === localId) {
        doc.kbId = remoteId
        migrated = true
      }
    }
    if (archivedDocIds.value[localId]) {
      const moved = archivedDocIds.value[localId]!
      const { [localId]: _dropped, ...rest } = archivedDocIds.value
      archivedDocIds.value = {
        ...rest,
        [remoteId]: [...new Set([...(rest[remoteId] ?? []), ...moved])],
      }
      migrated = true
    }
    return migrated
  }

  /** 本机离线新建的 local-* 知识库分组获得真实服务端 ID 后，同步迁移内存分组与文档引用。 */
  function migrateLocalFolderId(localId: string, remoteId: string): boolean {
    if (!localId || !remoteId || localId === remoteId) return false
    let migrated = false
    for (const kb of kbs.value) {
      for (const folder of kb.folders) {
        if (folder.id === localId) {
          folder.id = remoteId
          migrated = true
        }
      }
      if (kb.directory) {
        const nextDir: Record<string, string> = {}
        let dirChanged = false
        for (const [k, v] of Object.entries(kb.directory)) {
          const nk = k === `f:${localId}` ? `f:${remoteId}` : k
          const nv = v === `f:${localId}` ? `f:${remoteId}` : v
          if (nk !== k || nv !== v) dirChanged = true
          nextDir[nk] = nv
        }
        if (dirChanged) {
          kb.directory = nextDir
          migrated = true
        }
      }
    }
    for (const doc of Object.values(docs)) {
      if (doc.folderId === localId) {
        doc.folderId = remoteId
        migrated = true
      }
    }
    return migrated
  }

  /** 汇总当前尚未同步到服务器的文档与任务，供桌面端升级拦截弹窗展示。 */
  function inspectUnsavedForUpgrade() {
    const docIds = [...new Set([...Object.keys(docEdits.value), ...Object.keys(docConflicts)])]
    const unsavedDocs = docIds
      .filter(id => hasActualDocChanges(id))
      .map(id => {
        const resolved = docOf(id)
        const fallbackTitle = resolved.base.pageType === 'spreadsheet'
          ? '未命名表格'
          : resolved.base.pageType === 'drawing'
            ? '未命名画板'
            : '未命名文档'
        return {
          id,
          title: resolved.title || fallbackTitle,
          conflict: Boolean(docConflicts[id]),
          error: saveState(`doc:${id}`).errorMessage,
        }
      })
    const unsavedTasks = Object.keys(taskDrafts.value)
      .filter(id => taskSaveState(id) === 'error' || Boolean(taskConflicts[id]))
      .map(id => ({ id, title: taskById(id)?.title || '未命名任务' }))
    return { docs: unsavedDocs, tasks: unsavedTasks }
  }

  /** 放弃发生冲突的本机草稿并载入服务器版；只由用户明确操作触发。 */
  async function useServerDoc(id: string): Promise<boolean> {
    const remote = docConflicts[id]
    if (!remote) return false
    cancelLocalDocDraft(id)
    docs[id] = prepareDocForStore(remote)
    docsCatalogVersion.value++
    const { [id]: _dropped, ...rest } = docEdits.value
    docEdits.value = rest
    docDirty[id] = false
    delete docConflicts[id]
    removeLegacyLocalDocDraft(docDraftStorageKey(), id)
    await removeDocumentDraft(useSessionStore().userId || 'anonymous', id).catch(() => undefined)
    markSaved(`doc:${id}`, true)
    return true
  }

  /** 把冲突本机草稿作为同目录新文档保存，原服务器文档保持不变。 */
  async function saveDocConflictCopy(id: string): Promise<string | null> {
    const local = docOf(id)
    const kbId = local.base.kbId
    const folderId = local.base.folderId
    if (!kbId || !folderId || !apiLive.value) return null
    try {
      const created = await apiCreateDoc({
        kbId,
        folderId,
        title: `${local.title || '未命名文档'}（冲突副本）`,
        pageType: local.base.pageType === 'spreadsheet' ? 'spreadsheet' : 'document',
        blocks: legacyProjection(local.content),
        content: local.content,
      })
      docs[created.id] = prepareDocForStore(created)
      docsCatalogVersion.value++
      kbById(kbId)?.folders.find((folder) => folder.id === folderId)?.docs.push(created.id)
      await useServerDoc(id)
      return created.id
    } catch {
      return null
    }
  }
  /** 新建自建分组，返回 id；apiLive 时经后端创建。 */
  async function addGroup(): Promise<string> {
    if (apiLive.value) {
      try {
        const g = await apiCreateKbGroup('新建分组')
        myGroups.value.push(g)
        return g.id
      } catch {
        /* 后端异常时回落本地 */
      }
    }
    const id = 'g' + Date.now()
    myGroups.value.push({ id, name: '新建分组' })
    return id
  }
  /** 重命名自建分组；apiLive 时写透后端。 */
  function renameGroup(id: string, name: string) {
    const g = myGroups.value.find((x) => x.id === id)
    if (g) g.name = name
    if (apiLive.value) apiRenameKbGroup(id, name).catch(() => {})
  }
  /** 给知识库新增一个文件夹，返回文件夹 id；apiLive 时经后端创建。 */
  async function addFolder(kbId: string, name = '新建文件夹'): Promise<string | null> {
    const kb = kbById(kbId)
    if (!kb) return null
    const generation = docMemberGeneration
    if (apiLive.value) {
      try {
        const f = await apiCreateFolder(kbId, name)
        const current = kbById(kbId)
        if (generation !== docMemberGeneration || !current) return null
        if (!current.folders.some(folder => folder.id === f.id)) current.folders.push(f)
        return f.id
      } catch {
        return null
      }
    }
    const id = uid('f')
    kb.folders.push({ id, name, docs: [] })
    return id
  }

  /**
   * 在知识库某文件夹新建空文档，返回新 id；apiLive 时经后端创建（新文档即关联到该知识库 / 文件夹）。
   *
   * <p>标题留空而不是塞「未命名文档」：新建后光标就落在标题上，占位文案由 placeholder 提供，
   * 用户一敲就是自己的标题，不用先把四个字删掉。作者由服务端按会话署名，离线兜底才用当前登录成员。
   */
  async function addDoc(kbId: string, folderId: string, templateId?: string, pageType: 'document' | 'spreadsheet' | 'drawing' = 'document', initial?: { title: string; text: string }): Promise<string | null> {
    const kb = kbById(kbId)
    const folder = kb?.folders.find((f) => f.id === folderId)
    if (!kb || !folder) return null
    const generation = docMemberGeneration
    const content = initial && { version: 1 as const, document: null, markdown: initial.text }
    const seed = content ? { content, blocks: legacyProjection(content) } : {}
    if (apiLive.value) {
      try {
        const d = await apiCreateDoc({ kbId, folderId, title: initial?.title ?? '', templateId, pageType, ...seed })
        const current = kbById(kbId)?.folders.find(folder => folder.id === folderId)
        if (generation !== docMemberGeneration || !current) return null
        if (!docs[d.id] || (docs[d.id]!.rev ?? 1) <= (d.rev ?? 1)) { docs[d.id] = prepareDocForStore(d); docsCatalogVersion.value++ }
        if (!current.docs.includes(d.id)) current.docs.push(d.id)
        return d.id
      } catch {
        // 在线状态下不能用只存在于内存的文档伪装成功；由入口保留失败态供用户重试。
        return null
      }
    }
    if (pageType !== 'document') return null
    const id = uid('d')
    docs[id] = prepareDocForStore({
      id, title: initial?.title ?? '', author: currentAuthor(), created: nowIso(), updated: nowIso(),
      links: [],
      blocks: [], backlinks: [], kbId, folderId, rev: 1, ...seed,
    })
    docsCatalogVersion.value++
    folder.docs.push(id)
    return id
  }

  /** 跨知识库或同知识库移动文档（含子树），支持放到目标库根目录、分组或父文档下。 */
  async function moveDoc(
    docId: string,
    targetKbId: string,
    targetParent: string | null,
    beforeSibling?: string | null,
  ): Promise<MoveDocResponse | null> {
    const existing = docs[docId]
    const sourceKbId = existing?.kbId || kbs.value.find(kb => kb.folders.some(folder => folder.docs.includes(docId)))?.id
    if (!sourceKbId || !targetKbId || sourceKbId === 'kb-notes' || targetKbId === 'kb-notes') return null
    const generation = docMemberGeneration
    const normalizedParent = targetParent && targetParent.trim() ? targetParent.trim() : null
    const saved = await apiMoveDoc(docId, {
      targetKbId,
      targetParent: normalizedParent,
      beforeSibling: beforeSibling ?? null,
    })
    if (generation !== docMemberGeneration) return null
    const applyKbSnapshot = (snapshot: KnowledgeBase | undefined) => {
      if (!snapshot?.id) return
      const existingKb = kbById(snapshot.id)
      const normalized: KnowledgeBase = {
        ...snapshot,
        folders: snapshot.folders.map(folder => ({ ...folder, docs: [...folder.docs] })),
        directory: snapshot.directory ? { ...snapshot.directory } : {},
        directoryOrder: snapshot.directoryOrder ? [...snapshot.directoryOrder] : undefined,
      }
      if (existingKb) Object.assign(existingKb, normalized)
      else kbs.value.push(normalized)
      kbLifecycleVersions[snapshot.id] = (kbLifecycleVersions[snapshot.id] ?? 0) + 1
    }
    applyKbSnapshot(saved.sourceKb)
    if (saved.targetKb?.id && saved.targetKb.id !== saved.sourceKb?.id) {
      applyKbSnapshot(saved.targetKb)
    } else if (saved.targetKb?.id && !saved.sourceKb?.id) {
      applyKbSnapshot(saved.targetKb)
    }
    knowledgeCatalogVersion++
    const folderByDocId = new Map<string, string>()
    for (const folder of saved.targetKb?.folders ?? []) {
      for (const id of folder.docs) folderByDocId.set(id, folder.id)
    }
    const movedIds = new Set<string>([docId, ...(saved.movedDocIds ?? [])])
    for (const id of movedIds) {
      const current = docs[id]
      const nextFolderId = folderByDocId.get(id) ?? (id === docId ? saved.doc?.folderId : current?.folderId)
      if (id === docId && saved.doc) {
        docs[id] = prepareDocForStore(current
          ? {
              ...unwrapRaw(current),
              ...saved.doc,
              kbId: saved.doc.kbId || targetKbId,
              folderId: nextFolderId ?? saved.doc.folderId,
              bodyLoaded: saved.doc.bodyLoaded ?? current.bodyLoaded,
              detailLoaded: saved.doc.detailLoaded ?? current.detailLoaded,
              blocks: saved.doc.blocks?.length || current.bodyLoaded === false ? saved.doc.blocks : current.blocks,
              content: saved.doc.content !== undefined ? saved.doc.content : current.content,
            }
          : { ...saved.doc, kbId: saved.doc.kbId || targetKbId, folderId: nextFolderId ?? saved.doc.folderId })
      } else if (current) {
        docs[id] = prepareDocForStore({
          ...unwrapRaw(current),
          kbId: targetKbId,
          folderId: nextFolderId ?? current.folderId,
        })
      }
      docLifecycleVersions[id] = (docLifecycleVersions[id] ?? 0) + 1
    }
    docsCatalogVersion.value++
    return saved
  }

  /** 服务端确认后合并目录；过期身份/已删除节点返回 false，接口失败原样抛出供界面重试。 */
  async function moveKnowledgeNode(kbId: string, node: string, parent: string, expectedParent: string, beforeSibling?: string | null): Promise<boolean> {
    const initial = kbById(kbId)
    if (!initial) return false
    const generation = docMemberGeneration
    const kbLifecycle = kbLifecycleVersions[kbId] ?? 0
    const requested = clone(initial)
    const requestedParents = directoryParents(requested)
    const lifecycles = { ...docLifecycleVersions }
    const folderLifecycles = { ...folderLifecycleVersions }
    const folderChanged = (id: string) => (folderLifecycles[`${kbId}\0${id}`] ?? 0) !== (folderLifecycleVersions[`${kbId}\0${id}`] ?? 0)
    const saved = await apiMoveKnowledgeNode(kbId, node, parent, expectedParent, beforeSibling)
    const current = kbById(kbId)
    if (generation !== docMemberGeneration || !current || saved.id !== kbId || kbLifecycle !== (kbLifecycleVersions[kbId] ?? 0)) return false
    if ([node, parent].some(key => key.startsWith('d:')
      && (lifecycles[key.slice(2)] ?? 0) !== (docLifecycleVersions[key.slice(2)] ?? 0))) return false
    if ([node, parent].some(key => key.startsWith('f:') && folderChanged(key.slice(2)))) return false
    const currentParents = directoryParents(current)
    if (!(node in currentParents) || (parent && !(parent in currentParents))) return false
    const originalFolders = new Map(requested.folders.map(folder => [folder.id, folder]))
    const currentFolders = new Map(current.folders.map(folder => [folder.id, folder]))
    const originalLocations = new Map(requested.folders.flatMap(folder => folder.docs.map(id => [id, folder.id] as const)))
    const currentLocations = new Map(current.folders.flatMap(folder => folder.docs.map(id => [id, folder.id] as const)))
    // A full server snapshot must not undo unrelated creates, deletions or moves that
    // completed locally while this move was in flight.
    const locallyChanged = new Set([...currentLocations].filter(([id, folderId]) => originalLocations.get(id) !== folderId
      || (lifecycles[id] ?? 0) !== (docLifecycleVersions[id] ?? 0)).map(([id]) => id))
    const folders = saved.folders.filter(folder => !folderChanged(folder.id)
      && (!originalFolders.has(folder.id) || currentFolders.has(folder.id))).map(folder => {
      const local = currentFolders.get(folder.id), original = originalFolders.get(folder.id)
      return { ...folder, name: local && original && local.name !== original.name ? local.name : folder.name,
        docs: folder.docs.filter(id => !locallyChanged.has(id)
          && (!originalLocations.has(id) || currentLocations.has(id))
          && (lifecycles[id] ?? 0) === (docLifecycleVersions[id] ?? 0)) }
    })
    const mergedFolders = new Map(folders.map(folder => [folder.id, folder]))
    for (const local of current.folders) {
      let folder = mergedFolders.get(local.id)
      if (!folder && (!originalFolders.has(local.id) || folderChanged(local.id))) {
        folder = { ...local, docs: [...local.docs] }; folders.push(folder); mergedFolders.set(folder.id, folder)
      }
      if (folder) for (const id of local.docs) if (locallyChanged.has(id) && !folder.docs.includes(id)) folder.docs.push(id)
    }
    const merged = { ...current, folders, directory: { ...saved.directory }, directoryOrder: saved.directoryOrder }
    const nodes = directoryParents({ ...merged, directory: {} })
    for (const [key, value] of Object.entries(currentParents)) {
      if (key in nodes && (requestedParents[key] !== value || key.startsWith('f:') && folderChanged(key.slice(2))
        || key.startsWith('d:') && (lifecycles[key.slice(2)] ?? 0) !== (docLifecycleVersions[key.slice(2)] ?? 0))) merged.directory[key] = value
    }
    merged.directory = Object.fromEntries(Object.entries(merged.directory).filter(([key, value]) => key in nodes && (!value || value in nodes)))
    merged.directoryOrder = [...new Set([...(saved.directoryOrder ?? Object.keys(directoryParents(saved))),
      ...(current.directoryOrder ?? Object.keys(currentParents))])].filter(key => key in nodes)
    Object.assign(current, merged)
    knowledgeCatalogVersion++
    const changedBodies: string[] = []
    for (const folder of current.folders) for (const id of folder.docs) {
      const loaded = docs[id]
      if (loaded && loaded.folderId !== folder.id) {
        if (loaded.bodyLoaded !== false) changedBodies.push(id)
        docs[id] = { ...loaded, folderId: folder.id }
      }
    }
    // Moving changes document revisions. Refresh only bodies already opened, with a
    // small worker pool; metadata-only entries load their full version when opened.
    let next = 0
    if (apiLive.value) await Promise.all(Array.from({ length: Math.min(4, changedBodies.length) }, async () => {
      while (next < changedBodies.length) {
        const id = changedBodies[next++]!
        if (generation !== docMemberGeneration || !kbById(kbId) || kbLifecycle !== (kbLifecycleVersions[kbId] ?? 0)) return
        try {
          const remote = await fetchDoc(id)
          if (generation === docMemberGeneration && kbById(kbId) && docs[id]
            && kbLifecycle === (kbLifecycleVersions[kbId] ?? 0)
            && (lifecycles[id] ?? 0) === (docLifecycleVersions[id] ?? 0)
            && remote.kbId === kbId && remote.folderId === docs[id]!.folderId && hasDocumentContainer(remote)) applyRemoteDoc(remote)
        } catch { /* The move is saved; presence refresh or opening the document retries its body. */ }
      }
    }))
    return generation === docMemberGeneration && !!kbById(kbId) && kbLifecycle === (kbLifecycleVersions[kbId] ?? 0)
  }

  /** 保存拖拽后的完整文档树；在线失败时恢复拖拽前的顺序与文件夹归属。 */
  async function reorderDocs(kbId: string, folders: { folderId: string; docIds: string[] }[]): Promise<boolean> {
    const kb = kbById(kbId)
    if (!kb) return false
    const before = kb.folders.map((folder) => ({ folderId: folder.id, docIds: [...folder.docs] }))
    const apply = (orders: { folderId: string; docIds: string[] }[]) => {
      const byFolder = new Map(orders.map((order) => [order.folderId, order.docIds]))
      kb.folders.forEach((folder) => {
        folder.docs = [...(byFolder.get(folder.id) ?? [])]
        folder.docs.forEach((id) => {
          if (docs[id] && docs[id]!.folderId !== folder.id) {
            docs[id] = { ...docs[id]!, folderId: folder.id }
          }
        })
      })
    }
    apply(folders)
    if (!apiLive.value) return true
    try {
      await apiReorderDocs(kbId, { folders })
      return true
    } catch {
      apply(before)
      return false
    }
  }

  /** 当前登录成员 id；未登录（演示态）时回落到 wg。 */
  function currentAuthor(): string {
    return useSessionStore().currentUser.id || 'wg'
  }

  /**
   * 小记知识库里属于当前登录成员的文件夹，没有就地建一个。
   *
   * 与后端 KnowledgeService.authorFolder 同一口径：文件夹按成员名命名
   * （娃哥的进「娃哥」、娃弟的进「娃弟」），这样谁记的一眼可见。
   */
  function noteFolderOf(kb: KnowledgeBase, folderId?: string): KnowledgeBase['folders'][number] {
    if (folderId) {
      const known = kb.folders.find((f) => f.id === folderId)
      if (known) return known
    }
    const author = currentAuthor()
    const member = useSessionStore().memberById(author)
    // memberById 查不到时会拿 id 顶名字，这种情况按「作者不明」处理，落回默认文件夹。
    const name = member.name && member.name !== author ? member.name : ''
    if (!name) return kb.folders.find((f) => f.id === 'kb-notes-f') ?? kb.folders[0]!
    const existing = kb.folders.find((f) => f.name === name)
    if (existing) return existing
    const folder = { id: folderId ?? `kb-notes-${author}`, name, docs: [] as string[] }
    kb.folders.push(folder)
    return folder
  }

  /** 小记知识库：全局「新建小记」的默认落点，没有就地建一个（离线演示态）。 */
  function notesKb(): KnowledgeBase {
    const existing = kbs.value.find((k) => k.notes)
    if (existing) return existing
    const kb: KnowledgeBase = {
      id: 'kb-notes', name: '小记', icon: 'ri-sticky-note-line', color: '#7A5CC6', project: null,
      desc: '随手记下的想法与片段，不用先想清楚该放进哪个知识库。', notes: true,
      folders: [{ id: 'kb-notes-f', name: '小记', docs: [] }], group: 'g1', perm: '仅自己',
    }
    kbs.value.unshift(kb)
    return kb
  }

  /**
   * 新建一条小记：不用先选知识库，直接落进小记知识库。
   *
   * @param text  小记正文（Markdown）
   * @param title 标题，留空时由正文首行推导
   * @param noteId 草稿持有的稳定文档 id；重试时沿用，避免重复创建
   * @return 新建的文档 id；正文与标题都为空时返回 null
   */
  async function addNote(text: string, title = '', noteId?: string, rich?: RichDocContent, tags?: string[],
    ai?: { autoTitle?: boolean; autoImage?: boolean; autoPolish?: boolean; autoPolishDisabled?: boolean; sourceInputIds?: string[]; identitySelection?: IdentitySelection; sourceConversation?: { roomId: string; seqs: number[] }; requirePersisted?: boolean }): Promise<string | null> {
    const content = rich ?? { version: 1 as const, document: null, markdown: text }
    const blocks = legacyProjection(content)
    if (!blocks.length && !content.document?.content?.length && !title.trim()) return null
    if (apiLive.value || ai?.requirePersisted) {
      const generation = docMemberGeneration
      const { requirePersisted: _requirePersisted, ...noteAi } = ai ?? {}
      const d = await apiCreateNote(noteId ?? uid('d'), { title, blocks, content, ...(tags ? { tags } : {}), ...noteAi })
      if (generation !== docMemberGeneration || !canCacheDoc(d)) return null
      docs[d.id] = prepareDocForStore(d)
      docsCatalogVersion.value++
      const kb = kbs.value.find((k) => k.id === d.kbId) ?? notesKb()
      const folder = noteFolderOf(kb, d.folderId)
      if (!folder.docs.includes(d.id)) folder.docs.push(d.id)
      return d.id
    }
    const kb = notesKb()
    const folder = noteFolderOf(kb)
    const id = noteId ?? uid('d')
    docs[id] = prepareDocForStore({
      id, title: title.trim() || noteTitleOf(text), author: currentAuthor(),
      created: nowIso(), updated: nowIso(), links: [], blocks, backlinks: [],
      content, kbId: kb.id, folderId: folder.id, rev: 1,
    })
    docsCatalogVersion.value++
    folder.docs.push(id)
    return id
  }

  /** 小记没填标题时，用正文首行当标题（与后端 titleFrom 口径一致）。 */
  function noteTitleOf(text: string): string {
    const line = firstMarkdownTextLine(text)
    if (!line) return '未命名小记'
    return line.length > 30 ? line.slice(0, 30) + '…' : line
  }

  /** 新建知识库；apiLive 时经后端创建。 */
  async function addKb(payload: CreateKbPayload): Promise<KnowledgeBase | null> {
    const generation = docMemberGeneration
    if (apiLive.value) {
      try {
        const kb = await apiCreateKb({ ...payload, project: undefined })
        if (generation !== docMemberGeneration) return null
        const current = kbById(kb.id)
        if (!current) kbs.value.unshift(kb)
        return current ?? kb
      } catch {
        return null
      }
    }
    const kb: KnowledgeBase = {
      id: uid('kb'), name: payload.name, icon: payload.icon || 'ri-book-2-line',
      color: payload.color || '#4358D6', project: null,
      desc: payload.desc || '', folders: [],
      group: payload.group, perm: payload.perm,
    }
    kbs.value.unshift(kb)
    return kb
  }

  /** 更新知识库（名称 / 简介 / 图标 / 颜色 / 分组 / 权限）；apiLive 时写透后端。 */
  async function updateKb(id: string, patch: PatchKbPayload) {
    const kb = kbById(id)
    if (!kb) return false
    const generation = docMemberGeneration
    try {
      if (apiLive.value) {
        const updated = await apiPatchKb(id, patch)
        const current = kbById(id)
        if (generation !== docMemberGeneration || !current) return false
        Object.assign(current, updated)
      } else Object.assign(kb, patch)
      return true
    } catch { return false }
  }

  /**
   * 删除知识库（连同其文件夹与文档）；apiLive 时写透后端。
   *
   * <p>后端是软删除 —— 东西进回收站，7 天内可以整库恢复（见 ADR-018），
   * 所以这里从列表里拿掉即可，不需要给用户「确认永久删除」的心理负担。
   */
  async function deleteKb(id: string) {
    const kb = kbById(id)
    if (kb?.notes) return
    const generation = docMemberGeneration
    if (apiLive.value) await apiDeleteKb(id)
    if (generation !== docMemberGeneration) return
    const docIds = new Set([
      ...(kbById(id)?.folders.flatMap(folder => folder.docs) ?? []),
      ...(archivedDocIds.value[id] ?? []),
      ...Object.values(docs).filter(doc => doc.kbId === id).map(doc => doc.id),
    ])
    kbs.value = kbs.value.filter((k) => k.id !== id)
    kbLifecycleVersions[id] = (kbLifecycleVersions[id] ?? 0) + 1
    knowledgeCatalogVersion++
    const { [id]: _archived, ...remainingArchives } = archivedDocIds.value
    archivedDocIds.value = remainingArchives
    clearDeletedDocuments(docIds)
    void refreshTrash()
  }

  /**
   * 按当前用户乐观重排「我的知识库」显示顺序并持久化到服务端；
   * 若保存失败立即回滚到拖拽前顺序并给出友好轻提示。
   */
  async function reorderKbs(orderedIds: string[]): Promise<boolean> {
    if (reorderingKbs.value) return false
    const nonNotes = kbs.value.filter(kb => !kb.notes)
    const availableIds = nonNotes.map(kb => kb.id)
    const mergedIds = mergeKbSpaceOrder(availableIds, orderedIds)
    if (!mergedIds.length) return false
    if (mergedIds.length === availableIds.length && mergedIds.every((id, idx) => id === availableIds[idx])) {
      return true
    }

    const beforeOrder = [...availableIds]
    const generation = docMemberGeneration
    const applyOrder = (ids: readonly string[]) => {
      const currentNonNotes = kbs.value.filter(kb => !kb.notes)
      const byId = new Map(currentNonNotes.map(kb => [kb.id, kb]))
      const finalIds = mergeKbSpaceOrder(currentNonNotes.map(kb => kb.id), ids)
      const notesKbs = kbs.value.filter(kb => kb.notes)
      kbs.value = [
        ...finalIds.map(id => byId.get(id)!).filter(Boolean),
        ...notesKbs,
      ]
      knowledgeCatalogVersion++
    }

    // 乐观更新本地顺序
    applyOrder(mergedIds)
    if (!apiLive.value) return true

    reorderingKbs.value = true
    try {
      const persisted = await apiReorderKbs(mergedIds)
      if (generation !== docMemberGeneration) return false
      if (Array.isArray(persisted) && persisted.length) {
        applyOrder(persisted)
      }
      return true
    } catch (error) {
      if (generation === docMemberGeneration) {
        applyOrder(beforeOrder)
        const { toast } = await import('@/composables/toast')
        toast(
          error instanceof Error && error.message
            ? `知识库排序保存失败：${error.message}`
            : '知识库排序保存失败，已恢复原顺序',
          'ri-error-warning-line',
        )
      }
      return false
    } finally {
      reorderingKbs.value = false
    }
  }

  /** Only after server confirmation: cancel queued saves and invalidate in-flight replies. */
  function clearDeletedDocuments(ids: Iterable<string>) {
    const member = useSessionStore().userId || 'anonymous'
    const storageKey = docDraftStorageKey()
    const edits = { ...docEdits.value }
    for (const id of ids) {
      const cleanupKey = `${member}\0${id}`, cleanup = Symbol()
      docDraftCleanups.set(cleanupKey, cleanup)
      docLifecycleVersions[id] = (docLifecycleVersions[id] ?? 0) + 1
      cancelLocalDocDraft(id)
      clearTimeout(docPersistTimers[id])
      delete docPersistTimers[id]
      docSavePromises[id] = undefined
      docRequests.delete(id)
      delete docs[id]
      delete edits[id]
      delete docDirty[id]
      delete docConflicts[id]
      delete docDraftErrors[id]
      delete docLoadErrors[id]
      delete saveStates[`doc:${id}`]
      removeLegacyLocalDocDraft(storageKey, id)
      // A local write already opening IndexedDB may finish after deletion. Remove its
      // durable draft only after all writes started before confirmation have settled.
      void (docDraftWrites.get(id) ?? Promise.resolve())
        .then(() => {
          // A restored document may already have fresh input by the time the old write
          // settles. Its new draft belongs to the restored lifecycle and must survive.
          if (docDraftCleanups.get(cleanupKey) !== cleanup) return
          docDraftCleanups.delete(cleanupKey)
          return removeDocumentDraft(member, id)
        }).catch(() => undefined)
    }
    docEdits.value = edits
  }

  /** 重命名文件夹；apiLive 时写透后端。 */
  async function renameFolder(kbId: string, folderId: string, name: string): Promise<boolean> {
    if (!kbById(kbId)?.folders.some(f => f.id === folderId)) return false
    const generation = docMemberGeneration
    try {
      if (apiLive.value) await apiRenameFolder(kbId, folderId, name)
      if (generation !== docMemberGeneration) return false
      const folder = kbById(kbId)?.folders.find(f => f.id === folderId)
      if (folder) folder.name = name
      return true
    } catch { return false }
  }

  /** 删除文件夹（连同其下文档）—— 后端移入回收站。 */
  async function deleteFolder(kbId: string, folderId: string) {
    if (!kbById(kbId)?.folders.some(folder => folder.id === folderId)) return
    const generation = docMemberGeneration
    if (apiLive.value) await apiDeleteFolder(kbId, folderId)
    if (generation !== docMemberGeneration) return
    const kb = kbById(kbId)
    if (!kb) return
    const folder = kb.folders.find(item => item.id === folderId)
    const deletedIds = new Set(folder?.docs ?? [])
    for (const doc of Object.values(docs)) if (doc.kbId === kbId && doc.folderId === folderId) deletedIds.add(doc.id)
    const archivedInFolder = (archivedDocIds.value[kbId] ?? [])
      .filter((docId) => docs[docId]?.folderId === folderId)
    for (const id of archivedInFolder) deletedIds.add(id)
    archivedDocIds.value = {
      ...archivedDocIds.value,
      [kbId]: (archivedDocIds.value[kbId] ?? []).filter((docId) => !archivedInFolder.includes(docId)),
    }
    kb.folders = kb.folders.filter((f) => f.id !== folderId)
    const lifecycleKey = `${kbId}\0${folderId}`
    folderLifecycleVersions[lifecycleKey] = (folderLifecycleVersions[lifecycleKey] ?? 0) + 1
    knowledgeCatalogVersion++
    clearDeletedDocuments(deletedIds)
    void refreshTrash()
  }

  /** 删除文档 —— 后端移入回收站，7 天内可恢复。 */
  async function deleteDoc(id: string, options?: { requirePersisted?: boolean }) {
    const generation = docMemberGeneration
    if (apiLive.value || options?.requirePersisted) await apiDeleteDoc(id)
    if (generation !== docMemberGeneration) return
    evictDeletedDocLocal(id)
  }

  /** 仅同步清理本地小记/文档缓存（当其他服务端接口已联动删除该文档时调用，避免重复发 DELETE）。 */
  function evictDeletedDocLocal(id: string) {
    if (!id) return
    kbs.value.forEach((k) => k.folders.forEach((f) => (f.docs = f.docs.filter((d) => d !== id))))
    archivedDocIds.value = Object.fromEntries(Object.entries(archivedDocIds.value)
      .map(([kbId, ids]) => [kbId, ids.filter((docId) => docId !== id)]))
    clearDeletedDocuments([id])
    void refreshTrash()
  }

  /** 把文档移出普通文件夹列表；服务端成功后才改变本地状态，失败可直接重试。 */
  async function archiveDoc(id: string): Promise<boolean> {
    const current = docs[id]
    if (!current?.kbId) return false
    const generation = docMemberGeneration, lifecycle = docLifecycleVersions[id] ?? 0
    const catalogVersion = knowledgeCatalogVersion
    let saved = current
    if (apiLive.value) {
      try {
        saved = await apiArchiveDoc(id)
      } catch {
        return false
      }
    }
    if (generation !== docMemberGeneration || lifecycle !== (docLifecycleVersions[id] ?? 0)) return false
    if (catalogVersion !== knowledgeCatalogVersion && !hasDocumentContainer(current)) return false
    docs[id] = prepareDocForStore(saved)
    docsCatalogVersion.value++
    kbs.value.forEach((knowledgeBase) => knowledgeBase.folders.forEach((folder) => {
      folder.docs = folder.docs.filter((docId) => docId !== id)
    }))
    const known = archivedDocIds.value[current.kbId] ?? []
    archivedDocIds.value = {
      ...archivedDocIds.value,
      [current.kbId]: known.includes(id) ? known : [id, ...known],
    }
    return true
  }

  /** 取消归档并把文档放回其原文件夹；失败时归档列表保持原样。 */
  async function unarchiveDoc(id: string): Promise<boolean> {
    const current = docs[id]
    if (!current?.kbId || !current.folderId) return false
    const generation = docMemberGeneration, lifecycle = docLifecycleVersions[id] ?? 0
    let saved = current
    if (apiLive.value) {
      try {
        saved = await apiUnarchiveDoc(id)
      } catch {
        return false
      }
    }
    if (generation !== docMemberGeneration || lifecycle !== (docLifecycleVersions[id] ?? 0)) return false
    const folder = kbById(saved.kbId ?? current.kbId)?.folders
      .find((item) => item.id === (saved.folderId ?? current.folderId))
    if (!folder) return false
    docs[id] = prepareDocForStore(saved)
    docsCatalogVersion.value++
    if (!folder.docs.includes(id)) folder.docs.push(id)
    archivedDocIds.value = {
      ...archivedDocIds.value,
      [current.kbId]: (archivedDocIds.value[current.kbId] ?? []).filter((docId) => docId !== id),
    }
    return true
  }

  /** 拉取一个知识库的真实归档；失败保留上一帧并返回 false 供页面展示重试。 */
  function refreshArchivedDocs(kbId: string): Promise<boolean> {
    if (!apiLive.value) return Promise.resolve(true)
    const existing = archivedDocRequests.get(kbId)
    if (existing) return existing
    const generation = docMemberGeneration
    const catalogVersion = knowledgeCatalogVersion
    const lifecycles = { ...docLifecycleVersions }
    const requested = new Map((archivedDocIds.value[kbId] ?? []).map(id => [id, docs[id]]))
    const initialTree = new Set(kbs.value.flatMap(kb => kb.folders.flatMap(folder => folder.docs)))
    const request = fetchArchivedDocs(kbId).then((list) => {
      if (generation !== docMemberGeneration) return false
      if (catalogVersion !== knowledgeCatalogVersion && !kbById(kbId)) return false
      const inTree = new Set(kbs.value.flatMap(kb => kb.folders.flatMap(folder => folder.docs)))
      const next = new Set<string>()
      for (const doc of list) {
        if (!canCacheDoc(doc) || (lifecycles[doc.id] ?? 0) !== (docLifecycleVersions[doc.id] ?? 0)) continue
        if (catalogVersion !== knowledgeCatalogVersion && !hasDocumentContainer(doc)) continue
        // A restore completed while this request was in flight must remain in the live tree.
        if (inTree.has(doc.id) && !initialTree.has(doc.id)) continue
        next.add(doc.id)
        const current = docs[doc.id]
        const retainedBody = current && doc.bodyLoaded === false && current.bodyLoaded !== false && doc.rev === current.rev
        if (!current || (!docPending(doc.id) && !retainedBody && (doc.rev ?? 1) >= (current.rev ?? 1))) {
          if (!current || !sameDocSnapshot(current, doc)) {
            docs[doc.id] = prepareDocForStore(doc)
            docsCatalogVersion.value++
          }
        }
      }
      for (const id of archivedDocIds.value[kbId] ?? []) {
        if (next.has(id) || inTree.has(id)) continue
        // Keep archives created/changed after the request, as well as unsaved local edits.
        if (!requested.has(id) || requested.get(id) !== docs[id] || docPending(id)) next.add(id)
        else { delete docs[id]; docsCatalogVersion.value++ }
      }
      archivedDocIds.value = { ...archivedDocIds.value, [kbId]: [...next] }
      return true
    }).catch(() => false).finally(() => {
      if (archivedDocRequests.get(kbId) === request) archivedDocRequests.delete(kbId)
    })
    archivedDocRequests.set(kbId, request)
    return request
  }

  // ---- 回收站 ----

  let docsRequest: Promise<boolean> | null = null
  let knowledgeRefreshRequest: Promise<boolean> | null = null
  const archivedDocRequests = new Map<string, Promise<boolean>>()
  const docLoadErrors = reactive<Record<string, string>>({})
  const docRequests = new Map<string, Promise<boolean>>()

  /** 单篇详情并发去重；失败保持目录和本地草稿，不能把未加载正文当成空文档。 */
  function ensureDocLoaded(id: string): Promise<boolean> {
    if ((!apiLive.value || desktopHost()?.localFirst) && docs[id] && docs[id]!.bodyLoaded !== false && docs[id]!.detailLoaded !== false) {
      return Promise.resolve(true)
    }
    const existing = docRequests.get(id)
    if (existing) return existing
    const generation = docMemberGeneration
    const catalogVersion = knowledgeCatalogVersion
    const lifecycle = docLifecycleVersions[id] ?? 0
    delete docLoadErrors[id]
    const request = fetchDoc(id).then((remote) => {
      if (generation !== docMemberGeneration || lifecycle !== (docLifecycleVersions[id] ?? 0)) return false
      if (!canCacheDoc(remote) || (catalogVersion !== knowledgeCatalogVersion && !hasDocumentContainer(remote))) {
        delete docs[id]
        docLoadErrors[id] = '文档已删除或不可访问'
        return false
      }
      if (docPending(id) && docs[id]?.bodyLoaded !== false) return true
      if (!docs[id] || (remote.rev ?? 1) >= (docs[id]!.rev ?? 1)) {
        const current = docs[id]
        if (!current || !sameDocSnapshot(current, remote)) {
          docs[id] = prepareDocForStore(remote)
          docsCatalogVersion.value++
        }
      }
      if (docs[id]?.bodyLoaded === false) docLoadErrors[id] = '文档版本已更新，请重试'
      return docs[id]?.bodyLoaded !== false
    }).catch((cause: unknown) => {
      if (generation === docMemberGeneration && lifecycle === (docLifecycleVersions[id] ?? 0)) {
        if ([403, 404].includes(Number((cause as { status?: number })?.status))) delete docs[id]
        docLoadErrors[id] = cause instanceof Error ? cause.message : '文档正文加载失败'
      }
      return false
    }).finally(() => {
      if (docRequests.get(id) === request) docRequests.delete(id)
    })
    docRequests.set(id, request)
    return request
  }

  function cacheDoc(doc: Doc): Doc {
    const raw = unwrapRaw(doc)
    const current = unwrapRaw(docs)[raw.id]
    if (current && sameDocSnapshot(current, raw)) return current
    const prepared = prepareDocForStore(raw)
    docs[raw.id] = prepared
    docsCatalogVersion.value++
    return prepared
  }

  function replaceDocs(list: Doc[], requested: Record<string, Doc>) {
    const rawDocs = toRaw(docs)
    const rawRequested = toRaw(requested)
    const previous = { ...rawDocs }
    const next: Record<string, Doc> = {}
    const archived = Object.values(toRaw(archivedDocIds.value)).flat()
      .flatMap((id) => rawDocs[id] ? [rawDocs[id]!] : [])
    list.forEach((doc) => {
      const old = previous[doc.id]
      // 目录刷新不卸载已加载的正文，也不能替换用户正在编辑的基线；内容与元数据未变时保留原引用避免击穿缓存与重挂载编辑器。
      next[doc.id] = old && (docPending(doc.id) || (old.rev ?? 1) > (doc.rev ?? 1)
        || (old !== rawRequested[doc.id] && old.folderId !== doc.folderId)
        || ((doc.bodyLoaded === false || doc.detailLoaded === false)
          && old.bodyLoaded !== false && old.detailLoaded !== false && old.rev === doc.rev)
        || sameDocSnapshot(old, doc)) ? old : prepareDocForStore(doc)
    })
    // A catalog requested before a save cannot authoritatively remove that save.
    // A later refresh still removes genuinely deleted documents.
    Object.values(previous).forEach((doc) => {
      if (!next[doc.id] && (doc !== rawRequested[doc.id] || docPending(doc.id))) next[doc.id] = doc
    })
    archived.forEach((doc) => {
      if (!next[doc.id]) next[doc.id] = doc
    })
    // Reconcile by key: never transiently remove a retained document or its loaded body.
    let changed = false
    for (const [id, doc] of Object.entries(next)) {
      if (rawDocs[id] !== doc) {
        docs[id] = doc
        changed = true
      }
    }
    for (const id of Object.keys(rawDocs)) {
      if (!next[id]) {
        delete docs[id]
        changed = true
      }
    }
    if (changed) docsCatalogVersion.value++
  }

  /**
   * 首次需要文档目录时读取；并发打开搜索、任务抽屉与知识库时复用同一个请求。
   *
   * @return 是否已经取得服务端文档列表
   */
  async function ensureDocsLoaded(): Promise<boolean> {
    if (loadStates.docs === 'loaded') return true
    return loadDocs()
  }

  /** 强制刷新全部文档，失败时保留上一帧并暴露重试状态。 */
  async function refreshDocs(): Promise<boolean> {
    return loadDocs()
  }

  function localPreview(domain: 'notes' | 'workspace') {
    const session = useSessionStore()
    if (!session.account?.accountId || !session.userId) return
    try { return desktopHost()?.previewRows?.(session.account.accountId, session.userId, domain) }
    catch { return undefined } // A missing/unreadable preview must not stop the real request.
  }

  function loadDocs(): Promise<boolean> {
    if (docsRequest) return docsRequest
    const generation = docMemberGeneration
    const catalogVersion = knowledgeCatalogVersion
    if (loadStates.docs === 'idle') {
      const preview = localPreview('notes')
      for (const note of preview?.notes ?? []) {
        if (canCacheDoc(note) && !docs[note.id] && !docPending(note.id)) docs[note.id] = prepareDocForStore(note)
      }
    }
    const lifecycles = { ...docLifecycleVersions }
    const requested = { ...toRaw(docs) }
    loadStates.docs = 'loading'
    delete loadErrors.docs
    const request = fetchDocs()
      .then((list) => {
        if (generation !== docMemberGeneration) return false
        const authorized = list.filter(doc => canCacheDoc(doc) &&
          (lifecycles[doc.id] ?? 0) === (docLifecycleVersions[doc.id] ?? 0) &&
          (catalogVersion === knowledgeCatalogVersion || hasDocumentContainer(doc)))
        replaceDocs(authorized, requested)
        loadStates.docs = 'loaded'
        return true
      })
      .catch((cause: unknown) => {
        if (generation !== docMemberGeneration) return false
        loadStates.docs = 'error'
        loadErrors.docs = cause instanceof Error && cause.message
          ? cause.message
          : DOMAIN_ERROR_MESSAGES.docs
        loadRecovery.queue('docs', cause)
        return false
      })
      .finally(() => {
        if (docsRequest === request) docsRequest = null
      })
    docsRequest = request
    return request
  }

  /** 回收站条目（知识库 / 文件夹 / 文档），保留 7 天后由后端自动清理。 */
  const trash = ref<TrashEntry[]>([])

  /** 重新拉取回收站列表。 */
  async function refreshTrash() {
    if (!apiLive.value) return
    const generation = docMemberGeneration
    try {
      const entries = await fetchTrash()
      if (generation === docMemberGeneration) trash.value = entries
    } catch {
      /* 拉取失败时保留现有列表 */
    }
  }

  /** 从回收站恢复一个条目，随后重新拉取知识库与文档（父级可能一起被恢复）。 */
  async function restoreTrash(type: string, id: string) {
    if (!apiLive.value) return
    const generation = docMemberGeneration
    await apiRestoreTrash(type, id)
    if (generation !== docMemberGeneration) return
    // A read started before restoration cannot include the restored item. Let it
    // settle before issuing the refresh rather than reusing its obsolete result.
    await Promise.all([knowledgeRefreshRequest, docsRequest])
    if (generation !== docMemberGeneration) return
    await Promise.all([refreshKnowledge(), refreshTrash()])
  }

  /** 立刻彻底删除一个回收站条目，不等 7 天。 */
  async function purgeTrash(type: string, id: string) {
    if (!apiLive.value) return
    await apiPurgeTrash(type, id)
    await refreshTrash()
  }

  /** 重新拉取知识库与文档（恢复、别处新建之后用）。 */
  function refreshKnowledge(): Promise<boolean> {
    if (!apiLive.value) return Promise.resolve(false)
    if (knowledgeRefreshRequest) return knowledgeRefreshRequest
    const generation = docMemberGeneration
    const requestedKnowledge = JSON.stringify(kbs.value)
    loadStates.knowledge = 'loading'
    delete loadErrors.knowledge
    const request = Promise.all([fetchKbs(), refreshDocs()]).then(([kb, docsLoaded]) => {
      if (generation !== docMemberGeneration) return false
      if (Array.isArray(kb) && JSON.stringify(kbs.value) === requestedKnowledge) {
        replaceKnowledgeBases(kb)
      }
      loadStates.knowledge = 'loaded'
      return docsLoaded
    }).catch((cause: unknown) => {
      if (generation === docMemberGeneration) {
        loadStates.knowledge = 'error'
        loadErrors.knowledge = cause instanceof Error && cause.message ? cause.message : DOMAIN_ERROR_MESSAGES.knowledge
        loadRecovery.queue('knowledge', cause)
      }
      return false
    }).finally(() => {
      if (knowledgeRefreshRequest === request) knowledgeRefreshRequest = null
    })
    knowledgeRefreshRequest = request
    return request
  }

  // ---- task 变更 ----
  function taskDraftStorageKey() {
    const member = useSessionStore().userId
    return member ? `${TASK_DRAFT_KEY}:${member}` : TASK_DRAFT_KEY
  }

  function nativeTaskStorage() {
    const session = useSessionStore()
    return desktopHost()?.taskStorage?.(session.account?.accountId ?? '', session.userId)
  }

  function loadTaskDrafts(): Record<string, Task> {
    let recovered: Record<string, Task> = {}
    try {
      const member = useSessionStore().userId
      recovered = readTaskDrafts(member, taskDraftWindow, nativeTaskStorage())
      const legacyKey = taskDraftStorageKey()
      const legacy = JSON.parse(localStorage.getItem(legacyKey) || '{}') as Record<string, Task>
      // 旧的无成员集合只认明确创建人；无法确认归属的旧记录留在原处。
      const unscoped = legacyKey === TASK_DRAFT_KEY ? {} : JSON.parse(localStorage.getItem(TASK_DRAFT_KEY) || '{}') as Record<string, Task>
      const eligible = Object.fromEntries(Object.entries(unscoped).filter(([, task]) => task.createdBy === member))
      for (const [id, task] of Object.entries({ ...eligible, ...legacy })) {
        if (!recovered[id]) { recovered[id] = task; writeTaskDraft(member, taskDraftWindow, task) }
      }
      // 所有新记录写入成功后才移走兼容项；新代码不再整包写草稿。
      localStorage.removeItem(legacyKey)
      if (Object.keys(eligible).length) localStorage.setItem(TASK_DRAFT_KEY,
        JSON.stringify(Object.fromEntries(Object.entries(unscoped).filter(([id]) => !eligible[id]))))
      for (const [oldId, draft] of Object.entries(recovered)) {
        const repairedId = quickDraftRecoveryId(draft)
        if (!repairedId) continue
        // Commit a durable replacement before removing the invalid draft. Keep an explicit backup.
        localStorage.setItem('wao-quick-draft-backup:' + member + ':' + oldId, JSON.stringify(draft))
        const repaired = recovered[repairedId] ?? { ...draft, id: repairedId }
        writeTaskDraft(member, taskDraftWindow, repaired)
        recovered[repairedId] = repaired
        removeTaskDraft(member, taskDraftWindow, oldId)
        delete recovered[oldId]
        for (const child of Object.values(recovered)) {
          if (child.parentTaskId === oldId) { child.parentTaskId = repairedId; writeTaskDraft(member, taskDraftWindow, child) }
        }
      }
      return recovered
    } catch { return recovered }
  }

  const taskPersistTimers: Record<string, ReturnType<typeof setTimeout>> = {}
  const taskPersistVersions: Record<string, number> = {}
  const taskPersisting = reactive<Record<string, boolean>>({})
  const taskSaveStates = reactive<Record<string, SaveState>>({})
  /** 每个任务上一次写透成功的时刻 —— 「自动保存成功 14:32」里的那个时间。 */
  const taskSavedAts = reactive<Record<string, string>>({})
  /** 最近一次保存失败的服务端原因，展示在「保存失败」旁，便于定位。 */
  const taskSaveErrors = reactive<Record<string, string>>({})
  const taskConflicts = reactive<Record<string, boolean>>({})
  const taskDraftErrors = reactive<Record<string, boolean>>({})
  const taskRetries = reactive(new Map<string, number>())
  const taskRetrying = (id: string) => taskRetries.has(id)
  const saveSession = useSessionStore()
  let saveGeneration = 0
  function stopTaskRetries() {
    saveGeneration++
    localSaved.clear()
    localWrites.clear()
    for (const id of Object.keys(taskDraftErrors)) delete taskDraftErrors[id]
    for (const timer of Object.values(taskPersistTimers)) clearTimeout(timer)
    taskRetries.clear()
  }
  watch([() => saveSession.account?.accountId, () => saveSession.userId], stopTaskRetries, { flush: 'sync' })
  function retryTask(id: string) {
    if (!taskRetries.has(id) || taskPersisting[id]) return
    clearTimeout(taskPersistTimers[id])
    if (!taskDrafts.value[id] || taskConflicts[id] || taskDeletionBlocked(id) || !taskById(id)) {
      taskRetries.delete(id)
      return
    }
    if (taskDraftErrors[id]) storeTaskDraft(taskById(id)!)
    void drainTask(id)
  }
  function resumeTaskWrites() {
    for (const id of taskRetries.keys()) retryTask(id)
  }
  window.addEventListener('online', resumeTaskWrites)
  onScopeDispose(() => {
    stopTaskRetries()
    window.removeEventListener('online', resumeTaskWrites)
  })
  const deletingTaskIds = new Set<string>()
  function taskDeletionBlocked(id: string) {
    if (deletingTaskIds.has(id)) return true
    try { return isTaskDraftDeleted(useSessionStore().userId, id) } catch { return false }
  }
  /**
   * 每个任务最近一次与服务端一致的子任务快照（与本地 subtaskVersion 对应）。
   *
   * <p>保存遇到 409 版本冲突时以它为基线做三方合并：别的窗口、超时后其实已落库的上一次保存、
   * 或刷新后回放的旧草稿都会让版本落后，以前这种情况只能一直显示「保存失败」，重试也没用。
   */
  const taskSubBases: Record<string, TaskStep[]> = {}
  const taskSubBaseVersions: Record<string, string> = {}
  /** 连续冲突合并次数；一次保存最多自动合并两轮，避免与另一窗口来回打架。 */
  const taskConflictRetries: Record<string, number> = {}

  function rememberSubBases(remote: Task[], protectedIds: Set<string>) {
    for (const task of remote) {
      if (protectedIds.has(task.id)) continue
      const subs = task.subs ?? []
      if (task.subtaskVersion !== undefined && task.subtaskVersion !== null) {
        const versionKey = `${task.subtaskVersion}|${task.updatedAt ?? ''}|${subs.length}`
        if (taskSubBases[task.id] && taskSubBaseVersions[task.id] === versionKey) continue
        if (!sameJson(taskSubBases[task.id], subs)) taskSubBases[task.id] = copyTaskData(subs)
        taskSubBaseVersions[task.id] = versionKey
        continue
      }
      if (!sameJson(taskSubBases[task.id], subs)) taskSubBases[task.id] = copyTaskData(subs)
      delete taskSubBaseVersions[task.id]
    }
  }

  /**
   * 版本冲突后取服务端最新任务，把本地子任务改动合并上去并采用服务端版本。
   *
   * @return 是否已合并，可以立即重试保存
   */
  async function rebaseSubtasksOnServer(id: string): Promise<boolean> {
    const task = taskById(id)
    if (!task) return false
    const latest = await apiGetTask(id)
    const current = taskById(id)
    if (!current) return false
    // 没有基线（例如首次加载前就有旧草稿）时以空基线合并：两边的条目都保留，宁可多留不丢
    current.subs = mergeSubtasks(taskSubBases[id] ?? [], current.subs, latest.subs ?? [])
    current.subtaskVersion = latest.subtaskVersion
    taskSubBases[id] = copyTaskData(latest.subs ?? [])
    storeTaskDraft(current)
    return true
  }

  const localWrites = new Map<string, symbol>()
  const localSaved = reactive(new Set<string>())
  function writeLocal(id: string, save: boolean, operation: () => void | Promise<void>) {
    const token = Symbol()
    const generation = saveGeneration
    localWrites.set(id, token)
    localSaved.delete(id)
    const finish = (success: boolean) => {
      if (localWrites.get(id) !== token || generation !== saveGeneration) return
      localWrites.delete(id)
      if (!success) taskDraftErrors[id] = true
      else {
        delete taskDraftErrors[id]
        if (save) localSaved.add(id)
      }
    }
    try {
      const result = operation()
      if (result) void result.then(() => finish(true), () => finish(false))
      else finish(true)
    } catch { finish(false) }
  }

  // Clone mutable fields while sharing immutable strings (notably multi-MB inline images).
  function copyTaskData<T>(value: T): T {
    if (!value || typeof value !== 'object') return value
    const raw = toRaw(value)
    if (Array.isArray(raw)) return raw.map(copyTaskData) as T
    return Object.fromEntries(Object.entries(raw).map(([k, v]) => [k, copyTaskData(v)])) as T
  }

  function storeTaskDraft(task: Task) {
    taskDrafts.value = { ...taskDrafts.value, [task.id]: copyTaskData(task) }
    writeLocal(task.id, true, () => writeTaskDraft(useSessionStore().userId, taskDraftWindow, task, nativeTaskStorage()))
  }

  function clearTaskDraft(id: string) {
    taskRetries.delete(id)
    clearTimeout(taskPersistTimers[id])
    const { [id]: _saved, ...rest } = taskDrafts.value
    taskDrafts.value = rest
    writeLocal(id, false, () => removeTaskDraft(useSessionStore().userId, taskDraftWindow, id, nativeTaskStorage()))
  }

  /** 刚被本地改过的任务 id → 时刻。 */
  const taskTouchedAt: Record<string, number> = {}
  /**
   * 本地编辑后的保护窗口。
   *
   * <p>草稿写透成功就会被清掉，但一次轮询可能是在写透**之前**发出的：它带回来的是旧正文，
   * 落地时却盖在更新的本地内容上，编辑器随即整篇重灌 —— 用语音听写时这一下会把正在念的
   * 段落打断并重念一遍。所以最后一次改动之后再护 20 秒，够任何一次在途请求跑完。
   */
  const EDIT_GUARD_MS = 20_000

  function taskProtectedIds(requestedAt?: number) {
    const now = Date.now()
    const recent = Object.keys(taskTouchedAt).filter((id) => requestedAt === undefined ? now - (taskTouchedAt[id] ?? 0) < EDIT_GUARD_MS : (taskTouchedAt[id] ?? 0) >= requestedAt)
    return new Set([
      ...Object.keys(taskDrafts.value),
      ...Object.keys(taskPersisting).filter((id) => taskPersisting[id]),
      ...lockedSubtaskIds,
      ...recent,
    ])
  }

  /** 当前任务自动保存状态，供富文本旁明确展示。 */
  const taskSaveState = (id: string): SaveState => taskSaveStates[id] ?? 'idle'
  /** 上一次写透成功的时刻（ISO），没成功过时为 null。 */
  const taskSavedAt = (id: string): string | null => taskSavedAts[id] ?? null
  /** 最近一次保存失败的原因；没有失败时为空串。 */
  const taskSaveError = (id: string): string => taskSaveErrors[id] ?? ''

  /**
   * 串行写透最新任务快照。写入期间若又有修改，旧请求完成后立刻续写最新版本；
   * 后台轮询在草稿确认前也不会覆盖本地任务。
   */
  const movingSubtasks = ref(false)
  let preparingSubtaskMove = false
  const lockedSubtaskIds = new Set<string>()

  async function drainTask(id: string): Promise<void> {
    if (taskDeletionBlocked(id)) return
    if (taskConflicts[id] || lockedSubtaskIds.has(id)) return
    if (taskPersisting[id]) return
    const task = taskById(id)
    if (!task) return
    const version = taskPersistVersions[id] ?? 0
    const snapshot = copyTaskData(task)
    const requestMember = useSessionStore().userId
    const generation = saveGeneration
    clearTimeout(taskPersistTimers[id])
    taskPersisting[id] = true
    try {
      const saved = await apiPutTask(id, snapshot)
      if (generation !== saveGeneration || requestMember !== useSessionStore().userId) return
      if (taskDeletionBlocked(id) || taskById(id) !== task) return
      // Merge only server-owned metadata even if another edit happened during this request.
      task.editVersion = saved.editVersion
      task.subtaskVersion = saved.subtaskVersion
      task.number = saved.number
      task.updatedAt = saved.updatedAt
      if (saved.sharedMembers !== undefined) task.sharedMembers = saved.sharedMembers
      delete task.sourceConversation
      taskSubBases[id] = copyTaskData(saved.subs ?? snapshot.subs)
      taskConflictRetries[id] = 0
      taskRetries.delete(id)
      delete taskSaveErrors[id]
      const bySubId = new Map(saved.subs?.map(sub => [sub.id, sub]))
      for (const sub of task.subs) {
        const canonical = bySubId.get(sub.id)
        if (canonical && sub.id) sub.number = canonical.number
      }
      if ((taskPersistVersions[id] ?? 0) === version) {
        if (pendingTaskIds.has(id)) Object.assign(task, saved)
        clearTaskDraft(id)
        taskSaveStates[id] = 'saved'
        taskTouchedAt[id] = Date.now()
        taskSavedAts[id] = nowIso()
        const responseTicket = completionResponses.get(id)
        completionResponses.delete(id)
        if (responseTicket && isTaskFinished(saved) && isTaskFinished(task)) respondWithCompanion('task', responseTicket)
      } else if (taskDrafts.value[id]) {
        // 请求期间又有新改动：草稿要记住刚确认的版本，否则刷新回放草稿后会带着旧版本必然冲突。
        storeTaskDraft(task)
      }
    } catch (error) {
      if (generation !== saveGeneration || requestMember !== useSessionStore().userId || taskDeletionBlocked(id) || taskById(id) !== task) return
      completionResponses.delete(id)
      const conflict = (error as { status?: number })?.status === 409
      let rebased = false
      if (conflict && snapshot.editVersion) taskConflicts[id] = true
      if (conflict && !snapshot.editVersion && (taskConflictRetries[id] ?? 0) < 2 && requestMember === useSessionStore().userId) {
        taskConflictRetries[id] = (taskConflictRetries[id] ?? 0) + 1
        rebased = await rebaseSubtasksOnServer(id).catch(() => false)
      }
      if (rebased) taskPersistVersions[id] = (taskPersistVersions[id] ?? 0) + 1
      else {
        taskSaveStates[id] = 'error'
        taskSaveErrors[id] = error instanceof Error && error.message ? error.message : '网络异常'
        if ((error instanceof TaskWriteStorageUnavailable || error instanceof TaskWriteUnconfirmed)
          && taskDrafts.value[id] && !taskConflicts[id] && version === (taskPersistVersions[id] ?? 0)) {
          const delay = Math.min((taskRetries.get(id) ?? 500) * 2, 30_000)
          taskRetries.set(id, delay)
          taskSaveErrors[id] += '，稍后自动保存'
          taskPersistTimers[id] = setTimeout(() => retryTask(id), delay)
        } else taskRetries.delete(id)
      }
    } finally {
      taskPersisting[id] = false
      if (generation === saveGeneration && !taskDeletionBlocked(id) && !taskConflicts[id] && (taskPersistVersions[id] ?? 0) !== version) {
        taskSaveStates[id] = 'saving'
        void drainTask(id)
      }
    }
  }

  /** 用户明确放弃冲突草稿后采用服务器版；读取期间继续输入则保持原稿。 */
  async function useServerTask(id: string): Promise<boolean> {
    const version = taskPersistVersions[id] ?? 0
    const member = useSessionStore().userId
    try {
      const remote = await apiGetTask(id)
      if (member !== useSessionStore().userId || version !== (taskPersistVersions[id] ?? 0)) return false
      const task = taskById(id)
      if (!task) return false
      Object.assign(task, remote)
      clearTaskDraft(id)
      delete taskConflicts[id]
      delete taskSaveErrors[id]
      taskSubBases[id] = copyTaskData(remote.subs ?? [])
      taskSaveStates[id] = 'saved'
      taskSavedAts[id] = nowIso()
      return true
    } catch { return false }
  }

  /** 关闭抽屉或切换上下文时立即启动写透，不再等待去抖计时。 */
  async function flushTask(id: string) {
    clearTimeout(taskPersistTimers[id])
    // 手动重试或切换上下文时重新允许冲突自动合并
    taskConflictRetries[id] = 0
    await drainTask(id)
    while (taskPersisting[id]) await new Promise((resolve) => window.setTimeout(resolve, 25))
  }

  const taskOperationChains = new Map<string, Promise<unknown>>()
  /** 专用事务与全文写入共用任务锁，迟到响应只合并请求期间未编辑的字段。 */
  async function runTaskOperation<T extends { task: Task | null }>(id: string, mutate: (base: Task) => Promise<T>): Promise<T> {
    const previous = taskOperationChains.get(id) ?? Promise.resolve()
    const job = previous.catch(() => undefined).then(async () => {
      if (taskSaveState(id) === 'saving' || taskDrafts.value[id] || taskPersisting[id]) await flushTask(id)
      if (taskConflicts[id] || taskSaveState(id) === 'error') throw new Error('任务有未保存或冲突的输入，请先在任务详情中处理')
      const task = taskById(id)
      if (!task?.editVersion || !apiLive.value) throw new Error('任务尚未确认保存，请重试')
      const member = useSessionStore().userId
      const base = clone(task)
      const version = taskPersistVersions[id] ?? 0
      taskPersisting[id] = true
      try {
        let recovered: PreviousTodoWriteRecovered<T> | null = null
        let result: T
        try { result = await mutate(base) }
        catch (cause) {
          if (!(cause instanceof PreviousTodoWriteRecovered)) {
            const status = (cause as { status?: number; response?: { status?: number } })?.status ?? (cause as { response?: { status?: number } })?.response?.status
            // A rejected dedicated operation wrote nothing. Refresh only a clean
            // task, leaving any input made during the request for the usual CAS flow.
            if (status === 409 && (taskPersistVersions[id] ?? 0) === version && !taskDrafts.value[id]) {
              const remote = await apiGetTask(id).catch(() => null)
              if (remote && member === useSessionStore().userId && taskById(id) === task
                && (taskPersistVersions[id] ?? 0) === version && !taskDrafts.value[id]) {
                Object.assign(task, remote)
                taskSubBases[id] = copyTaskData(remote.subs ?? [])
              }
            }
            throw cause
          }
          recovered = cause as PreviousTodoWriteRecovered<T>
          result = recovered.result
        }
        if (member !== useSessionStore().userId || taskById(id) !== task) throw new Error('成员已切换，原保存结果仍可查询')
        if (result.task) {
          // A receipt is an immutable result, possibly older than later remote edits.
          const remote = await apiGetTask(id).catch(() => result.task!)
          if (member !== useSessionStore().userId || taskById(id) !== task) throw new Error('成员已切换，原保存结果仍可查询')
          const fields: Partial<Task> = {}
          for (const key of Object.keys(remote) as (keyof Task)[]) {
            if (JSON.stringify(task[key]) === JSON.stringify(base[key])) Object.assign(fields, { [key]: remote[key] })
          }
          Object.assign(task, fields, { editVersion: remote.editVersion, subtaskVersion: remote.subtaskVersion })
          taskSubBases[id] = copyTaskData(remote.subs ?? [])
          taskTouchedAt[id] = Date.now()
          if ((taskPersistVersions[id] ?? 0) !== version) storeTaskDraft(task)
        }
        if (recovered) throw recovered
        return result
      } finally {
        taskPersisting[id] = false
        if (member === useSessionStore().userId && (taskPersistVersions[id] ?? 0) !== version) void drainTask(id)
      }
    })
    taskOperationChains.set(id, job)
    try { return await job } finally { if (taskOperationChains.get(id) === job) taskOperationChains.delete(id) }
  }

  /** 批量菜单事务：保护在途编辑，同一操作失败重试沿用持久化回执。 */
  async function taskMenuOperation(id:string, subId:string|undefined, action:TaskMenuAction) {
    if(movingSubtasks.value || movingTask.value)throw new Error('任务正在保存或移动，请稍后重试')
    const session=useSessionStore(), member=session.userId, account=session.account?.accountId
    if(!account)throw new Error('请先登录')
    const storageKey='wao-task-menu:'+account+':'+member+':'+id
    const ids=new Set([id]); if(!subId){let changed=true;while(changed){changed=false;for(const t of tasks.value)if(t.parentTaskId&&ids.has(t.parentTaskId)&&!ids.has(t.id)){ids.add(t.id);changed=true}}}
    const bases=new Map<string,Task>(), versions=new Map<string,number>()
    movingSubtasks.value=true
    try {
      for(const key of ids){await flushTask(key);if(taskSaveState(key)==='error'||taskConflicts[key])throw new Error('请先处理任务或子任务的保存问题')}
      if(member!==session.userId||account!==session.account?.accountId)throw new Error('账号已切换')
      for(const key of ids){const t=taskById(key);if(!t?.editVersion)throw new Error('任务尚未保存');bases.set(key,clone(t));versions.set(key,taskPersistVersions[key]??0);taskPersisting[key]=true}
      let pending: {operation:string;change:TaskMenuRequest}|null=JSON.parse(localStorage.getItem(storageKey)||'null')
      const recoveringOther=!!pending && (pending.change.action!==action||pending.change.subId!==subId)
      pending ??= {operation:crypto.randomUUID(),change:{action,subId,versions:Object.fromEntries([...bases].map(([key,t])=>[key,t.editVersion!]))}}
      localStorage.setItem(storageKey,JSON.stringify(pending))
      let result:Awaited<ReturnType<typeof saveTaskMenuOperation>>
      try {result=await saveTaskMenuOperation(id,pending.operation,account,pending.change)}
      catch(error){const status=(error as {response?:{status?:number};status?:number}).response?.status??(error as {status?:number}).status;if(status&&[400,403,404,409].includes(status))localStorage.removeItem(storageKey);throw error}
      if(member!==session.userId||account!==session.account?.accountId)throw new Error('账号已切换，请在原账号下核对结果')
      // 回执可能早于后续编辑，先读取最新内容；任何本机新输入都不得被覆盖。
      const latest=await Promise.all(result.tasks.map(t=>apiGetTask(t.id).catch(()=>t)))
      if(member!==session.userId||account!==session.account?.accountId)throw new Error('账号已切换，请在原账号下核对结果')
      for(const remote of latest){
        const current=taskById(remote.id),base=bases.get(remote.id)
        if(!current)tasks.value.push(remote)
        else if(base){for(const key of Object.keys(remote) as (keyof Task)[])if(JSON.stringify(current[key])===JSON.stringify(base[key]))Object.assign(current,{[key]:remote[key]});current.editVersion=remote.editVersion;current.subtaskVersion=remote.subtaskVersion}
        taskSubBases[remote.id]=clone(remote.subs);taskTouchedAt[remote.id]=Date.now()
        if(current&&base&&(taskPersistVersions[remote.id]??0)!==versions.get(remote.id))storeTaskDraft(current)
      }
      localStorage.removeItem(storageKey);void useTaskLabelsStore().load()
      emitPersonalTodoActivity(taskById(id))
      if(recoveringOther)throw new Error('上次操作已确认，请核对结果后重新选择当前操作')
      return result.selectedId
    } finally {
      movingSubtasks.value=false
      for(const key of bases.keys()){taskPersisting[key]=false;if(member===session.userId&&(taskPersistVersions[key]??0)!==versions.get(key))void drainTask(key)}
    }
  }

  /** 刷新工作区前等待所有任务、文档写入；失败保留页面与草稿。 */
  async function flushWorkspace(): Promise<boolean> {
    flushActiveEditors()
    await Promise.all(Object.keys(pendingDocDrafts).map(flushLocalDocDraft))
    const taskIds = Object.keys(taskDrafts.value)
    await Promise.all(taskIds.map(flushTask))
    if (taskIds.some(id => taskSaveState(id) === 'error')) return false
    // An in-flight document write may schedule a newer draft; drain until stable.
    for (let attempt = 0; attempt < 10; attempt++) {
      const ids = Object.keys(docEdits.value).filter(id => hasActualDocChanges(id))
      if (!ids.length) return true
      const results = await Promise.all(ids.map(persistDocNow))
      if (results.some(result => !result)) return false
    }
    return Object.keys(docEdits.value).filter(id => hasActualDocChanges(id)).length === 0
  }

  /** 旧评论接口成功后刷新版本；请求期间的新输入一律保留原版本以便冲突保护。 */
  async function refreshAfterComment(id: string, task: Task, member: string, account: string | undefined, version: number) {
    if (member !== useSessionStore().userId || account !== useSessionStore().account?.accountId || taskById(id) !== task) return
    try {
      const remote = await apiGetTask(id)
      if (member !== useSessionStore().userId || account !== useSessionStore().account?.accountId || taskById(id) !== task
          || (taskPersistVersions[id] ?? 0) !== version || taskDrafts.value[id] || taskPersisting[id]) return
      Object.assign(task, remote)
      taskSubBases[id] = copyTaskData(remote.subs ?? [])
    } catch { /* 读取失败时保留原版本；后续保存由版本校验保护。 */ }
  }

  /** 独立追加评论，避免评论与富文本全文自动保存互相覆盖。 */
  async function addTaskComment(id: string, text: string) {
    const task = taskById(id)
    if (!task) return false
    const member = useSessionStore().userId
    const account = useSessionStore().account?.accountId
    await flushTask(id)
    if (member !== useSessionStore().userId || account !== useSessionStore().account?.accountId || taskById(id) !== task) return false
    if (taskSaveState(id) === 'error') return false
    const version = taskPersistVersions[id] ?? 0
    try {
      const comment = apiLive.value
        ? await apiAddTaskComment(id, text)
        : { id: 'c' + Date.now(), who: currentAuthor(), time: nowIso(), text }
      // A successful request belongs to the original account even if the user
      // switched accounts while it was in flight. Do not insert it into the new store.
      if (member === useSessionStore().userId && account === useSessionStore().account?.accountId && taskById(id) === task) task.comments.push(comment)
      if (apiLive.value) await refreshAfterComment(id, task, member, account, version)
      return true
    } catch { return false }
  }

  /** 评论定位键：优先用服务端给的 id，老评论（没有 id）回落到下标，与后端口径一致。 */
  const commentKey = (comment: Comment, index: number) => comment.id ?? String(index)

  /**
   * 改一条评论的正文。只能改自己的 —— 服务端也会再拦一次。
   *
   * @return 是否改成功
   */
  async function updateTaskComment(id: string, index: number, text: string): Promise<boolean> {
    const task = taskById(id)
    const comment = task?.comments[index]
    if (!task || !comment) return false
    const body = text.trim()
    if (!body) return false
    const previous = comment.text
    const member = useSessionStore().userId
    const account = useSessionStore().account?.accountId
    const version = taskPersistVersions[id] ?? 0
    comment.text = body
    if (!apiLive.value) return true
    try {
      await apiUpdateTaskComment(id, commentKey(comment, index), body)
      await refreshAfterComment(id, task, member, account, version)
      return true
    } catch {
      if (member === useSessionStore().userId && account === useSessionStore().account?.accountId && taskById(id) === task && comment.text === body) comment.text = previous
      return false
    }
  }

  /**
   * 删一条评论。只能删自己的。
   *
   * @return 是否删成功
   */
  async function deleteTaskComment(id: string, index: number): Promise<boolean> {
    const task = taskById(id)
    const comment = task?.comments[index]
    if (!task || !comment) return false
    const key = commentKey(comment, index)
    const member = useSessionStore().userId
    const account = useSessionStore().account?.accountId
    const version = taskPersistVersions[id] ?? 0
    task.comments.splice(index, 1)
    if (!apiLive.value) return true
    try {
      await apiDeleteTaskComment(id, key)
      await refreshAfterComment(id, task, member, account, version)
      return true
    } catch {
      if (member === useSessionStore().userId && account === useSessionStore().account?.accountId && taskById(id) === task
          && !task.comments.some(item => item === comment || (!!comment.id && item.id === comment.id))) {
        task.comments.splice(Math.min(index, task.comments.length), 0, comment)
      }
      return false
    }
  }

  /**
   * 删除一个任务。本地先拿掉，写透失败再放回去 —— 误删一条任务比多等一秒难受得多，
   * 所以先给反馈；真失败了列表会自己恢复。
   *
   * @return 是否删成功
   */
  async function deleteTask(id: string): Promise<boolean> {
    if (deletingTaskIds.has(id)) return false
    const index = tasks.value.findIndex((t) => t.id === id)
    if (index < 0) return false
    const member = useSessionStore().userId
    taskRetries.delete(id)
    deletingTaskIds.add(id)
    clearTimeout(taskPersistTimers[id])
    const [removed] = tasks.value.splice(index, 1)
    const detachChildren = () => {
      for (const child of tasks.value.filter(task => task.parentTaskId === id)) {
        child.parentTaskId = null
        taskTouchedAt[child.id] = Date.now()
        if (taskSaveState(child.id) === 'saving') storeTaskDraft(child)
      }
    }
    try {
      // 当前窗口的写入先收口，DELETE 排在最后；跨窗口旧 PUT 由服务端永久编号拒绝。
      while (taskPersisting[id]) await new Promise(resolve => window.setTimeout(resolve, 25))
      if (member !== useSessionStore().userId) return false
      if (apiLive.value || member || removed?.editVersion || removed?.subtaskVersion || removed?.number != null) {
        try { await apiDeleteTask(id) }
        catch (error) {
          const status = (error as { status?: number; response?: { status?: number } })
          if ((status.status ?? status.response?.status) !== 404) throw error
        }
      }
      if (member !== useSessionStore().userId) return true
      clearTaskDraft(id)
      try { markTaskDraftDeleted(member, id) } catch { taskDraftErrors[id] = true }
      delete taskTouchedAt[id]
      delete taskConflicts[id]
      delete taskSaveErrors[id]
      delete taskSaveStates[id]
      detachChildren()
      return true
    } catch {
      if (member === useSessionStore().userId && removed) tasks.value.splice(index, 0, removed)
      return false
    } finally {
      deletingTaskIds.delete(id)
    }
  }

  /** 仅同步清理本地待办缓存（当其他服务端接口已联动删除该任务时调用，避免重复发 DELETE）。 */
  function evictDeletedTaskLocal(id: string) {
    if (!id) return
    const member = useSessionStore().userId
    taskRetries.delete(id)
    clearTimeout(taskPersistTimers[id])
    const index = tasks.value.findIndex((t) => t.id === id)
    if (index >= 0) tasks.value.splice(index, 1)
    clearTaskDraft(id)
    try { markTaskDraftDeleted(member, id) } catch { taskDraftErrors[id] = true }
    delete taskTouchedAt[id]
    delete taskConflicts[id]
    delete taskSaveErrors[id]
    delete taskSaveStates[id]
    for (const child of tasks.value.filter((task) => task.parentTaskId === id)) {
      child.parentTaskId = null
      taskTouchedAt[child.id] = Date.now()
      if (taskSaveState(child.id) === 'saving') storeTaskDraft(child)
    }
  }

  const completionResponses = new Map<string, CompanionTicket>()
  /** 合并字段到任务，可选写入一条活动时间线（对齐原型 patchTask）。 */
  function patchTask(id: string, fields: Partial<Task>, activityText?: string) {
    const t = taskById(id)
    if (!t) return
    if (fields.status !== undefined && fields.status !== t.status) {
      completionResponses.delete(id)
      if (fields.status !== '已完成') cancelCompanionResponse('task')
      const ticket = fields.status === '已完成' ? captureCompanionTicket() : undefined
      if (ticket) completionResponses.set(id, ticket)
    }
    taskTouchedAt[id] = Date.now()
    // 完成时间跟着状态走：进入「已完成」记当下，离开则清空（服务端会重新校准）
    if (fields.status !== undefined && fields.status !== t.status && fields.completedAt === undefined) {
      fields = { ...fields, completedAt: fields.status === '已完成' ? nowIso() : null }
    }
    // 所有「完成任务」入口都经过这里：记下完成前状态与「原本未完成」的子任务，供撤回条使用。
    const completing = fields.status === '已完成' && t.status !== '已完成'
    const prevStatus = t.status
    const openSubs = completing ? t.subs.map((sub, idx) => ({ sub, subId: subKey(id, sub, idx), state: subtaskState(sub) })).filter(item => item.state !== '已完成') : []
    Object.assign(t, fields)
    if (activityText) logActivity(t, activityText)
    if (completing) {
      // 仅记录本次操作中新变成已完成的子任务，原本已完成的绝不会被撤回动作取消。
      const nowDone = new Set(t.subs.map((sub, idx) => ({ sub, subId: subKey(id, sub, idx) })).filter(item => subtaskState(item.sub) === '已完成').map(item => item.subId))
      const cascaded = openSubs.filter(item => nowDone.has(item.subId)).map(item => ({ subId: item.subId, state: item.state }))
      useTodoUndoStore().record({ kind: 'task', taskId: id, title: t.title, prevStatus, cascaded })
    }
    persistTask(id)
  }

  /** 新建任务负载：核心字段 + 可选描述 / 内嵌图片 / 落点分组 / 初始子任务与状态 / 来源会话。 */
  type NewTaskPayload = Pick<Task, 'title' | 'project' | 'pr' | 'owner' | 'due'> &
    Pick<Task, 'desc' | 'images' | 'groupId' | 'startAt' | 'endAt'> &
    Partial<Pick<Task, 'start' | 'pdcaCycles' | 'docs' | 'workItemType' | 'status' | 'subs' | 'schedulePeriod' | 'waiting' | 'sourceConversation'>>

  /** 新建任务的即时本地记录与最终落库结果。 */
  interface NewTaskResult {
    task: Task
    persisted: boolean
  }

  /** 本地已创建、服务端尚未确认的任务 id —— 后台同步不得把它们当成「已删除」清掉。 */
  const pendingTaskIds = new Set<string>()

  /**
   * 新建任务：先本地插入，随后等待服务端确认并返回明确的落库结果。
   *
   * <p>之前是 {@code await} 完服务端请求才插入本地记录，调用方要等一个完整往返（线上 2–3 秒）
   * 弹窗才有反馈，看起来像卡住。现在任务会先在列表即时出现，调用方则可用 {@code persisted}
   * 展示提交中 / 成功 / 失败并原地重试。创建使用服务端已支持新增的幂等 PUT：弱网下响应丢失时
   * 重试同一个本地 id 不会生成重复任务；失败时保留本地记录和草稿。
   *
   * @param payload 新建任务负载
   * @return 即时本地任务和最终是否落库
   */
  async function addTask(payload: NewTaskPayload, taskId = uid('t')): Promise<NewTaskResult> {
    const { desc = '', images = [], pdcaCycles = [], subs: payloadSubs, status: payloadStatus, ...core } = payload
    const createdAt = nowIso()
    const local: Task = {
      id: taskId, status: payloadStatus || '待办', createdAt, createdBy: useSessionStore().userId, parts: [], desc, steps: [], subs: payloadSubs ?? [], files: [],
      docs: [], linkTasks: [], comments: [], custom: [], images,
      pdcaCycles,
      activity: [{ icon: 'ri-add-line', color: '#9A9DA9', text: '创建了任务', time: createdAt, by: currentAuthor() }],
      ...core,
      due: core.due || '',
    }
    tasks.value.unshift(local)
    emitPersonalTodoActivity(local)
    storeTaskDraft(local)
    taskSaveStates[local.id] = 'saving'

    pendingTaskIds.add(local.id)
    try {
      // 新建与后续编辑共用串行写入队列，迟到的新建响应不能覆盖输入中的正文。
      await flushTask(local.id)
      taskTouchedAt[local.id] = Date.now()
      return { task: taskById(local.id) ?? local, persisted: taskSaveState(local.id) === 'saved' }
    } finally {
      pendingTaskIds.delete(local.id)
    }
  }

  /** 新建项目；apiLive 时经后端创建，否则本地乐观创建。知识库由用户按需另行创建和关联。 */
  async function addProject(payload: { name: string; area: string; goal: string; visAll: boolean }): Promise<Project> {
    const session = useSessionStore()
    const requestMember = session.userId, requestAccount = session.account?.accountId
    let created: Project | null = null
    if (apiLive.value) {
      try {
        created = await apiCreateProject(payload)
        if (requestMember === session.userId && requestAccount === session.account?.accountId) projects.value.unshift(created)
      } catch (error) {
        // 在线保存失败必须保留表单，不能把本地临时记录当作已保存。
        throw error
      }
    }
    if (!created) {
      created = {
        id: 'p' + Date.now(), name: payload.name, icon: 'ri-stack-line', area: payload.area, status: '规划中', health: '良好',
        progress: 0, owner: 'wg', members: payload.visAll ? ['wg', 'wd'] : ['wg'],
        start: today.value, due: '',
        visibility: payload.visAll ? '组织内 2 人 · 可查看' : '仅自己可见',
        updated: '刚刚', goal: payload.goal || '尚未填写目标——打开项目后可补充。',
        milestones: [], msDates: [], trend: [0, 0], blockers: [], docs: [], files: [],
        activity: [{ icon: 'ri-add-line', color: '#9A9DA9', text: '创建了项目', time: nowIso(), by: currentAuthor() }],
      }
      projects.value.unshift(created)
    }
    if (!created.icon) created.icon = 'ri-stack-line'
    return created
  }

  /** 更新项目字段（名称 / 领域 / 状态 / 目标 / 图标 / 通知开关）；apiLive 时写透后端。 */
  async function updateProject(
    id: string,
    patch: { name?: string; area?: string; status?: Project['status']; goal?: string; icon?: string; notifyEnabled?: boolean; due?: string; members?: string[]; expectedMembers?: string[] },
  ): Promise<boolean> {
    const p = projectById(id)
    if (!p) return false
    if (!apiLive.value) { Object.assign(p, patch); return true }
    try {
      const saved = await apiPatchProject(id, patch)
      Object.assign(p, patch, saved)
      return true
    } catch (error) {
      /* 表单保留输入，列表继续展示已持久化结果；调用方提示重试。 */
      if (patch.members !== undefined) throw error
      return false
    }
  }

  /**
   * 项目的任务分组列表；一个都没建过时给一个「未分组」兜底。
   *
   * <p>兜底分组不落库，只是让分组视图一进来就有地方放任务；用户改了名字或加了第二个分组，
   * 才会连同它一起写透（{@link setTaskGroups}）。
   *
   * @param projectId 项目 id
   * @return 至少含一个分组的列表
   */
  function taskGroupsOf(projectId: string): TaskGroup[] {
    const stored = projectById(projectId)?.taskGroups
    return stored?.length ? stored : [{ id: DEFAULT_TASK_GROUP, name: '未分组' }]
  }

  /**
   * 整表替换某个项目的任务分组（新建 / 改名 / 删除都走这里）。
   *
   * @param projectId 项目 id
   * @param groups    完整分组列表，不按数量截断
   * @return 是否写透成功；离线演示态直接返回 true
   */
  async function setTaskGroups(projectId: string, groups: TaskGroup[]): Promise<boolean> {
    const p = projectById(projectId)
    if (!p) return false
    const next = groups.map((group) => ({ ...group }))
    if (!apiLive.value) {
      p.taskGroups = next
      return true
    }
    try {
      await apiPatchProject(projectId, { taskGroups: next })
      p.taskGroups = next
      return true
    } catch {
      return false
    }
  }

  /**
   * 把任务挪进某个分组（分组视图里拖拽 / 在任务详情里选）。
   *
   * @param taskId  任务 id
   * @param groupId 目标分组 id
   */
  function moveTaskToGroup(taskId: string, groupId: string) {
    const t = taskById(taskId)
    if (!t || (t.groupId ?? DEFAULT_TASK_GROUP) === groupId) return
    const name = t.project ? taskGroupsOf(t.project).find((g) => g.id === groupId)?.name : ''
    patchTask(taskId, { groupId }, name ? `把任务移到分组「${name}」` : undefined)
  }

  /** 删除项目及其任务；知识库和文档独立保留；apiLive 时写透后端。 */
  async function deleteProject(id: string) {
    if (apiLive.value) await apiDeleteProject(id)
    projects.value = projects.value.filter((p) => p.id !== id)
    tasks.value = tasks.value.filter((t) => t.project !== id)
  }

  /** 通知每日节奏系统：当前成员已主动创建或操作个人待办，当日晨间提醒自动静默消退。 */
  function emitPersonalTodoActivity(task: Task | undefined) {
    if (!task || typeof window === 'undefined') return
    const memberId = useSessionStore().userId
    if (!memberId) return
    const isPersonal =
      task.owner === memberId ||
      (!task.owner && task.createdBy === memberId) ||
      (!task.project && Array.isArray(task.sharedMembers) && task.sharedMembers.includes(memberId))
    if (!isPersonal) return
    window.dispatchEvent(new CustomEvent(DAILY_RITUAL_TODO_ACTIVITY_EVENT, { detail: { memberId } }))
  }

  /** 把任务先落本地草稿，再以 600ms 去抖、严格串行的方式写透后端。 */
  function persistTask(id: string) {
    if (taskDeletionBlocked(id)) return
    const t = taskById(id)
    if (!t) return
    emitPersonalTodoActivity(t)
    taskTouchedAt[id] = Date.now()
    storeTaskDraft(t)
    taskPersistVersions[id] = (taskPersistVersions[id] ?? 0) + 1
    taskRetries.delete(id)
    taskSaveStates[id] = taskConflicts[id] ? 'error' : 'saving'
    clearTimeout(taskPersistTimers[id])
    taskPersistTimers[id] = setTimeout(() => void drainTask(id), 600)
  }

  /** 完成 / 重新打开一个任务（列表勾选用）；两个方向都写进活动时间线。 */
  function toggleComplete(id: string) {
    const t = taskById(id)
    if (!t) return
    const done = t.status !== '已完成'
    patchTask(id, { status: done ? '已完成' : '待办' }, done ? '完成了任务' : '重新打开了任务')
  }

  /** 将任务移动到同项目内目标任务之前（列表拖拽排序，前端顺序态）。 */
  function reorderTask(dragId: string, overId: string) {
    if (dragId === overId) return
    const arr = tasks.value
    const from = arr.findIndex((t) => t.id === dragId)
    if (from < 0) return
    const [moved] = arr.splice(from, 1)
    const to = arr.findIndex((t) => t.id === overId)
    arr.splice(to < 0 ? arr.length : to, 0, moved!)
  }

  /** 勾选步骤 / 子任务；记一条带名字的活动，事后能看出动的是哪一条。 */
  function toggleStep(id: string, idx: number, kind: 'steps' | 'subs') {
    const t = taskById(id)
    const item = t?.[kind][idx]
    if (!t || !item) return
    const prevState = kind === 'subs' ? subtaskState(item) : undefined
    item.done = !item.done
    if (kind === 'subs' && item.done) useTodoUndoStore().record({ kind: 'sub', taskId: id, subId: subKey(id, item, idx), title: item.text, prevState })
    const what = kind === 'subs' ? '子任务' : '步骤'
    logActivity(t, `${item.done ? '完成了' : '重新打开了'}${what}「${item.text}」`)
    persistTask(id)
  }

  /**
   * 往任务活动时间线最前面写一条。
   *
   * <p>正文不带主语（「完成了子任务「X」」），操作人记在 `by` 里 —— 主语由展示时按
   * 「看的人是谁」现算，否则别人打开这条任务，看到的也是「你完成了」。
   */
  function logActivity(t: Task, text: string, icon = 'ri-edit-line') {
    t.activity.unshift({ icon, color: '#9A9DA9', text, time: nowIso(), by: currentAuthor() })
  }

  // ---- 子任务（内嵌在任务的 subs 里，不是独立任务实体） ----

  /** 按 id 定位子任务；历史数据没有 id 时回落到 `<taskId>#<下标>` 的合成 id。 */
  function subById(taskId: string, subId: string): TaskStep | undefined {
    const t = taskById(taskId)
    if (!t) return undefined
    return t.subs.find((s, i) => subKey(taskId, s, i) === subId)
  }

  /** 子任务的稳定标识：优先用自身 id，历史数据回落到下标合成键。 */
  function subKey(taskId: string, sub: TaskStep, idx: number): string {
    return sub.id ?? `${taskId}#${idx}`
  }

  /**
   * 新增一个子任务。
   *
   * 追加到末尾，保留旧条目的下标键和同级录入顺序。
   *
   * @param taskId 所属任务 id
   * @param text   子任务标题
   * @return 新子任务的标识，标题为空时返回 null
   */
  function addSub(taskId: string, text: string, parentId?: string | null): string | null {
    if (lockedSubtaskIds.has(taskId)) return null
    const t = taskById(taskId)
    const title = text.trim()
    if (!t || !title) return null
    const id = uid('s')
    if (parentId && !t.subs.some(sub => sub.id === parentId)) return null
    // 与主任务一致：负责人、创建人都不留空，默认就是录入的人。
    const me = useSessionStore().userId
    const normalizedParent = parentId || null
    const siblingOrders = t.subs
      .filter(sub => (sub.parentId || null) === normalizedParent && typeof sub.sortOrder === 'number' && Number.isFinite(sub.sortOrder))
      .map(sub => sub.sortOrder as number)
    const nextSortOrder = siblingOrders.length ? Math.max(...siblingOrders) + 1 : undefined
    t.subs.push({
      id, text: title, done: false, desc: '', images: [], parentId: normalizedParent, pr: 'P2', due: '',
      owner: me || null, createdBy: me || null, createdAt: nowIso(),
      ...(nextSortOrder !== undefined ? { sortOrder: nextSortOrder } : {}),
    })
    logActivity(t, `添加了子任务「${title}」`)
    persistTask(taskId)
    return id
  }

  /**
   * 同父级内嵌子任务乐观重排并持久化到服务端；失败自动回滚到重排前顺序并提示错误。
   */
  async function reorderSubtasks(taskId: string, orderedSubIds: string[], parentSubId?: string | null): Promise<boolean> {
    if (lockedSubtaskIds.has(taskId) || movingSubtasks.value || movingTask.value) return false
    const t = taskById(taskId)
    if (!t || taskConflicts[taskId]) return false
    const normalizedParent = parentSubId || null
    const requested = [...new Set(orderedSubIds.filter(id => !!id))]
    if (!requested.length) return false
    const member = useSessionStore().userId
    // 若该任务仍有待落库草稿，先等待其保存，防止后续回包覆盖新排序。
    if (apiLive.value && taskSaveState(taskId) === 'saving') {
      await flushTask(taskId)
      if (member !== useSessionStore().userId || taskSaveState(taskId) === 'error') return false
    }
    const currentTask = taskById(taskId)
    if (!currentTask) return false
    const beforeSubs = clone(currentTask.subs)
    const siblingSlots: number[] = []
    const siblings: { key: string; sub: TaskStep }[] = []
    currentTask.subs.forEach((sub, idx) => {
      if ((sub.parentId || null) === normalizedParent) {
        siblingSlots.push(idx)
        siblings.push({ key: subKey(taskId, sub, idx), sub })
      }
    })
    const byKey = new Map(siblings.map(item => [item.key, item.sub]))
    if (requested.some(id => !byKey.has(id))) return false
    const requestedSet = new Set(requested)
    const orderedSiblings: TaskStep[] = [
      ...requested.map(id => byKey.get(id)!),
      ...siblings.filter(item => !requestedSet.has(item.key)).map(item => item.sub),
    ]
    const nextSubs = [...currentTask.subs]
    for (let i = 0; i < siblingSlots.length; i++) {
      nextSubs[siblingSlots[i]!] = { ...orderedSiblings[i]!, sortOrder: i }
    }
    // 乐观更新本地顺序
    currentTask.subs = nextSubs
    taskTouchedAt[taskId] = Date.now()
    if (!apiLive.value) return true
    lockedSubtaskIds.add(taskId)
    try {
      const saved = await apiReorderSubtasks(taskId, requested, normalizedParent)
      if (member !== useSessionStore().userId) return false
      const local = taskById(taskId)
      if (local && saved) {
        local.subs = saved.subs
        local.subtaskVersion = saved.subtaskVersion
        local.editVersion = saved.editVersion
        local.updatedAt = saved.updatedAt
        taskSubBases[taskId] = clone(saved.subs)
        taskTouchedAt[taskId] = Date.now()
      }
      return true
    } catch (error) {
      if (member === useSessionStore().userId) {
        const local = taskById(taskId)
        if (local) local.subs = beforeSubs
        const { toast } = await import('@/composables/toast')
        toast(error instanceof Error && error.message ? `子任务排序保存失败：${error.message}` : '子任务排序保存失败，已恢复原顺序', 'ri-error-warning-line')
      }
      return false
    } finally {
      lockedSubtaskIds.delete(taskId)
    }
  }

  /**
   * 同父级独立子任务乐观重排并持久化到服务端；失败自动回滚到重排前顺序并提示错误。
   */
  async function reorderChildTasks(parentTaskId: string, orderedChildIds: string[]): Promise<boolean> {
    if (movingTask.value || movingSubtasks.value) return false
    const parent = taskById(parentTaskId)
    if (!parent) return false
    const requested = [...new Set(orderedChildIds.filter(id => !!id && id !== parentTaskId))]
    if (!requested.length) return false
    const children = tasks.value.filter(t => t.parentTaskId === parentTaskId)
    const byId = new Map(children.map(t => [t.id, t]))
    if (requested.some(id => !byId.has(id))) return false
    const member = useSessionStore().userId
    const beforeSnapshot = children.map(child => ({ id: child.id, sortOrder: child.sortOrder }))
    const requestedSet = new Set(requested)
    const orderedChildren: Task[] = [
      ...requested.map(id => byId.get(id)!),
      ...children.filter(child => !requestedSet.has(child.id)),
    ]
    orderedChildren.forEach((child, idx) => {
      child.sortOrder = idx
      taskTouchedAt[child.id] = Date.now()
    })
    if (!apiLive.value) return true
    try {
      const savedList = await apiReorderChildTasks(parentTaskId, requested)
      if (member !== useSessionStore().userId) return false
      for (const saved of savedList ?? []) {
        const local = taskById(saved.id)
        if (local) {
          local.sortOrder = saved.sortOrder
          local.updatedAt = saved.updatedAt
          taskTouchedAt[local.id] = Date.now()
        }
      }
      return true
    } catch (error) {
      if (member === useSessionStore().userId) {
        for (const item of beforeSnapshot) {
          const local = taskById(item.id)
          if (local) local.sortOrder = item.sortOrder
        }
        const { toast } = await import('@/composables/toast')
        toast(error instanceof Error && error.message ? `子任务排序保存失败：${error.message}` : '子任务排序保存失败，已恢复原顺序', 'ri-error-warning-line')
      }
      return false
    }
  }

  /** 把一条子任务移动到另一条之前；稳定 id 保证分享链接不会因排序失效。 */
  function reorderSub(taskId: string, dragSubId: string, overSubId: string, after = false) {
    if (lockedSubtaskIds.has(taskId)) return
    if (dragSubId === overSubId) return
    const t = taskById(taskId)
    if (!t) return
    const from = t.subs.findIndex((sub, index) => subKey(taskId, sub, index) === dragSubId)
    const over = t.subs.findIndex((sub, index) => subKey(taskId, sub, index) === overSubId)
    if (from < 0 || over < 0) return
    const [moved] = t.subs.splice(from, 1)
    const target = from < over ? over - 1 : over
    t.subs.splice(target + (after ? 1 : 0), 0, moved!)
    logActivity(t, `调整了子任务「${moved!.text}」的顺序`)
    persistTask(taskId)
  }

  /**
   * 更新子任务的标题 / 描述 / 完成态 / 图片。
   *
   * <p>只有完成态变化会写进活动时间线。改名、描述、图片都是逐次按键触发的，
   * 记下来会把时间线刷成一行一个字，反而看不出重点。
   *
   * @param taskId 所属任务 id
   * @param subId  子任务标识
   * @param patch  要合并的字段
   */
  function updateSub(taskId: string, subId: string, patch: Partial<TaskStep>) {
    if (lockedSubtaskIds.has(taskId)) return
    const t = taskById(taskId)
    const sub = subById(taskId, subId)
    if (!t || !sub) return
    const wasDone = sub.done
    Object.assign(sub, patch)
    // 勾完成后「进行中」就过期了，重新打开时回到未开始。
    if (patch.done !== undefined && patch.status === undefined) sub.status = null
    if (patch.done !== undefined && patch.done !== wasDone) {
      logActivity(t, `${patch.done ? '完成了' : '重新打开了'}子任务「${sub.text}」`)
    }
    persistTask(taskId)
  }

  /**
   * 改子任务的四态：未开始 / 进行中 / 待验证 / 已完成。
   *
   * <p>完成与否仍写在 done 上（分享、通知、统计都只认它），「进行中」「待验证」另记在 status 上。
   *
   * @param taskId 所属任务 id
   * @param subId  子任务标识
   * @param state  目标状态
   */
  function setSubState(taskId: string, subId: string, state: SubtaskState) {
    if (lockedSubtaskIds.has(taskId)) return
    const t = taskById(taskId)
    const sub = subById(taskId, subId)
    if (!t || !sub || subtaskState(sub) === state) return
    const prevState = subtaskState(sub)
    sub.done = state === '已完成'
    sub.status = state === '进行中' || state === '待验证' ? state : null
    logActivity(t, `将子任务「${sub.text}」改为${state}`)
    if (state === '已完成') useTodoUndoStore().record({ kind: 'sub', taskId, subId, title: sub.text, prevState })
    persistTask(taskId)
  }

  /** 删除子任务。 */
  function removeSub(taskId: string, subId: string) {
    if (lockedSubtaskIds.has(taskId)) return
    const t = taskById(taskId)
    if (!t) return
    const idx = t.subs.findIndex((s, i) => subKey(taskId, s, i) === subId)
    if (idx < 0) return
    const [removed] = t.subs.splice(idx, 1)
    for (const child of t.subs) if (child.parentId === subId) child.parentId = removed?.parentId || null
    logActivity(t, `删除了子任务「${removed!.text}」`, 'ri-delete-bin-line')
    persistTask(taskId)
  }

  const movingTask = ref(false)
  /** 关系保存只合并父任务字段，不覆盖等待请求期间输入的草稿。 */
  async function moveTask(id: string, parentId: string | null): Promise<void> {
    if (movingTask.value) throw new Error('正在调整任务归属，请稍后再试')
    const task = taskById(id)
    if (!task) throw new Error('任务尚未加载')
    const requestMember = useSessionStore().userId
    movingTask.value = true
    try {
      await flushTask(id)
      if (taskSaveState(id) === 'error') throw new Error('请先保存任务草稿，再调整归属')
      const saved = await apiMoveTask(clone(task), parentId)
      if (requestMember !== useSessionStore().userId) return
      const current = taskById(id)
      if (!current) return
      current.parentTaskId = saved.parentTaskId
      taskTouchedAt[id] = Date.now()
      if (taskSaveState(id) === 'saving') storeTaskDraft(current)
    } finally { movingTask.value = false }
  }

  /** 等待草稿保存后发起原子迁移；网络失败保留源与目标的全部内容。 */
  async function moveSubtask(sourceId: string, subId: string, targetId: string, parentId?: string | null): Promise<void> {
    if (movingSubtasks.value || preparingSubtaskMove) throw new Error('正在移动子任务，请稍后再试')
    const source = taskById(sourceId), target = taskById(targetId)
    const member = useSessionStore().userId
    if (!source || !target) throw new Error('任务不存在或尚未加载')
    preparingSubtaskMove = true
    try {
      await Promise.all([...new Set([sourceId, targetId])].map(flushTask))
      if (member !== useSessionStore().userId) throw new Error('成员已切换，请在原成员下重试')
      if ([sourceId, targetId].some(id => taskSaveState(id) === 'error')) throw new Error('请先重试保存任务，再移动子任务')
      movingSubtasks.value = true
      lockedSubtaskIds.add(sourceId)
      lockedSubtaskIds.add(targetId)
      const saved = await apiMoveSubtask(clone(source), subId, clone(target), parentId)
      void useTaskLabelsStore().load()
      if (member !== useSessionStore().userId) return
      for (const item of saved) {
        const local = taskById(item.id)
        if (local) {
          local.subs = item.subs
          local.subtaskVersion = item.subtaskVersion
          local.editVersion = item.editVersion
          taskSubBases[item.id] = clone(item.subs)
          taskTouchedAt[item.id] = Date.now()
          if (taskSaveState(item.id) === 'saving') storeTaskDraft(local)
          else clearTaskDraft(item.id)
        }
      }
    } finally {
      preparingSubtaskMove = false
      movingSubtasks.value = false
      lockedSubtaskIds.clear()
      for (const id of new Set([sourceId, targetId])) {
        if (member === useSessionStore().userId && taskSaveState(id) === 'saving') persistTask(id)
      }
    }
  }

  /** 保存草稿后原子提升子事项，保留在途输入并保护成员隔离。 */
  async function promoteSubtask(sourceId: string, subId: string): Promise<Task> {
    if (movingSubtasks.value || preparingSubtaskMove) throw new Error('正在移动子任务，请稍后再试')
    const source = taskById(sourceId), member = useSessionStore().userId
    if (!source) throw new Error('任务尚未加载')
    preparingSubtaskMove = true
    try {
      await flushTask(sourceId)
      if (member !== useSessionStore().userId) throw new Error('成员已切换，请在原成员下重试')
      if (taskSaveState(sourceId) === 'error') throw new Error('请先保存任务草稿，再提升子任务')
      movingSubtasks.value = true
      lockedSubtaskIds.add(sourceId)
      const [saved, promoted] = await apiPromoteSubtask(clone(source), subId)
      void useTaskLabelsStore().load()
      if (member !== useSessionStore().userId) throw new Error('成员已切换，请在原成员下核对结果')
      if (!saved || !promoted) throw new Error('提升结果不完整，请刷新后核对')
      const local = taskById(sourceId)
      if (local) {
        local.subs = saved.subs
        local.subtaskVersion = saved.subtaskVersion
        local.editVersion = saved.editVersion
        taskSubBases[sourceId] = clone(saved.subs)
        taskTouchedAt[sourceId] = Date.now()
        if (taskSaveState(sourceId) === 'saving') storeTaskDraft(local)
        else clearTaskDraft(sourceId)
      }
      if (!taskById(promoted.id)) tasks.value.push(promoted)
      taskTouchedAt[promoted.id] = Date.now()
      return promoted
    } finally {
      preparingSubtaskMove = false
      movingSubtasks.value = false
      lockedSubtaskIds.delete(sourceId)
      if (member === useSessionStore().userId && taskSaveState(sourceId) === 'saving') persistTask(sourceId)
    }
  }

  /** 给子任务追加一张图片。 */
  function addSubImage(taskId: string, subId: string, image: ImageRef) {
    if (lockedSubtaskIds.has(taskId)) return
    const sub = subById(taskId, subId)
    if (!sub) return
    sub.images = [...(sub.images ?? []), image]
    persistTask(taskId)
  }

  /** 移除子任务的第 idx 张图片。 */
  function removeSubImage(taskId: string, subId: string, idx: number) {
    if (lockedSubtaskIds.has(taskId)) return
    const sub = subById(taskId, subId)
    if (!sub?.images) return
    sub.images = sub.images.filter((_, i) => i !== idx)
    persistTask(taskId)
  }

  // ---- 图床 ----

  /** 浏览器基础设施硬上限 10MB；服务端还会按文件与图床设置执行更低的真实上限。 */
  const MAX_IMAGE_BYTES = 10 * 1024 * 1024

  /**
   * 把图片存进图床并返回可引用的地址。
   *
   * <p>后端在线时真正上传（图片落主节点 MySQL，任务里只存 URL）；离线演示态回落成
   * 本地 data URL，界面表现一致，只是不会持久化。
   *
   * @param file   图片文件
   * @param source 来源描述，显示在图床列表里
   * @param options.requirePersisted 为 true 时禁止回落成 data URL，避免把编码写进业务正文
   * @return 图片引用；超过大小上限、读取失败或要求持久化但后端不可用时返回 null
   */
  async function uploadImage(
    file: File,
    source?: string,
    options?: { requirePersisted?: boolean; projectId?: string; throwOnError?: boolean; onProgress?: (progress: FileUploadProgress) => void; signal?: AbortSignal },
  ): Promise<ImageRef | null> {
    const sameSession = imagesLoader.ticket()
    if (options?.signal?.aborted) {
      if (options.throwOnError) options.signal.throwIfAborted()
      return null
    }
    if (!file.type.startsWith('image/') || file.size > MAX_IMAGE_BYTES || file.size === 0) {
      if (options?.throwOnError) throw new Error(!file.type.startsWith('image/') ? '请选择图片文件' : file.size === 0 ? '图片为空，请重新选择' : '图片超过 10MB 上限，请压缩后重新选择')
      return null
    }
    if (apiLive.value || options?.requirePersisted) {
      try {
        const item = await (options?.onProgress || options?.signal
          ? apiUploadImage(file, source, options.projectId, { signal: options.signal, onProgress: progress => { if (sameSession()) options.onProgress?.(progress) } })
          : apiUploadImage(file, source, options?.projectId))
        if (!sameSession()) return null
        imagesLoader.upsert(item)
        return { name: item.name, url: item.url }
      } catch (cause) {
        if (options?.throwOnError) throw cause
        if (options?.requirePersisted || options?.signal?.aborted) return null
        /* 普通离线演示态仍可回落成本地 data URL。 */
      }
    }
    if (options?.requirePersisted || options?.signal?.aborted || !sameSession()) return null
    const url = await new Promise<string | null>((resolve) => {
      const reader = new FileReader()
      reader.onload = () => resolve(String(reader.result))
      reader.onerror = () => resolve(null)
      reader.readAsDataURL(file)
    })
    if (!url || options?.signal?.aborted || !sameSession()) return null
    const name = file.name || '粘贴的图片'
    // 回落的图也要进图床列表——「所有上传的图都能在文件与图床里看到」不该因为
    // 后端临时不可用就出现缺口，只是这一张不会持久化。
    imagesLoader.upsert({
      name, url, size: humanSize(file.size), time: '刚刚',
      from: source || '本地上传（未持久化）', c1: '#E8ECFA', c2: '#DDE3F6',
    })
    return { name, url }
  }

  /** 普通文件业务硬上限 200MiB；服务端还会按文件与图床设置执行更低的真实上限。 */
  const MAX_FILE_BYTES = 200 * 1024 * 1024
  function refreshFiles(): Promise<boolean> {
    return filesLoader.refresh()
  }
  async function uploadFile(file: File, projectId?: string, privateNote = false, options?: { throwOnError?: boolean; onProgress?: (progress: FileUploadProgress) => void; signal?: AbortSignal }) {
    if ((!apiLive.value && !options?.throwOnError) || file.size > MAX_FILE_BYTES || file.size === 0) {
      if (options?.throwOnError) throw new Error(file.size === 0 ? '文件为空，请重新选择' : '文件超过 200MB 上限，请压缩后重新选择')
      return null
    }
    const sameSession = filesLoader.ticket()
    try {
      const item = await (options?.onProgress || options?.signal
        ? apiUploadFile(file, projectId, privateNote, { signal: options.signal, onProgress: progress => { if (sameSession()) options.onProgress?.(progress) } })
        : privateNote ? apiUploadFile(file, projectId, true) : apiUploadFile(file, projectId))
      if (!sameSession()) return null
      filesLoader.upsert(item)
      return item
    } catch (cause) {
      if (options?.throwOnError) throw cause
      return null
    }
  }
  async function replaceFile(id: string, file: File) {
    return filesLoader.mutate(id, async () => {
      const sameSession = filesLoader.ticket()
      const updated = await apiReplaceFile(id, file)
      if (!sameSession()) throw new Error('账号已切换，请在原账号中核对替换结果')
      filesLoader.upsert(updated)
      return updated
    })
  }
  async function renameFileDisplayName(id: string, displayName: string, expectedDisplayName?: string | null) {
    return filesLoader.mutate(id, async () => {
      const sameSession = filesLoader.ticket()
      const updated = await (expectedDisplayName === undefined
        ? apiRenameFile(id, displayName)
        : apiRenameFile(id, displayName, expectedDisplayName))
      if (!sameSession()) throw new Error('账号已切换，请在原账号中核对改名结果')
      filesLoader.upsert(updated)
      return updated
    })
  }
  async function deleteFile(id: string) {
    if (!apiLive.value) throw new Error('服务暂不可用，文件尚未删除，请稍后重试。')
    return filesLoader.mutate(id, async () => {
      const sameSession = filesLoader.ticket()
      await apiDeleteFile(id)
      if (!sameSession()) return
      filesLoader.remove(id)
    })
  }
  function refreshHostedPages() {
    return pagesLoader.refresh()
  }
  async function saveHostedPage(payload: { id?: string; html?: File; icon?: File; slug: string; title: string; projectId?: string; expectedRevision?: number }) {
    return pagesLoader.mutate(payload.id ?? uid('new-page-'), async () => {
      const sameSession = pagesLoader.ticket()
      const item = await apiSaveHostedPage(payload)
      if (!sameSession()) throw new Error('账号已切换，请在原账号中核对网页保存结果')
      pagesLoader.upsert(item)
      return item
    })
  }
  async function replaceHostedPage(id: string, html: File, expectedRevision?: number) {
    return pagesLoader.mutate(id, async () => {
      const sameSession = pagesLoader.ticket()
      const updated = await (expectedRevision === undefined ? apiReplaceHostedPage(id, html) : apiReplaceHostedPage(id, html, expectedRevision))
      if (!sameSession()) throw new Error('账号已切换，请在原账号中核对网页替换结果')
      pagesLoader.upsert(updated)
      return updated
    })
  }
  async function setPublication(page: HostedPage) {
    const { id, published, revision } = page
    if (published === undefined || revision === undefined) throw new Error('请先刷新网页状态')
    return pagesLoader.mutate(id, async () => {
      const sameSession = pagesLoader.ticket()
      const updated = await apiSetPublication(id, !published, revision)
      if (!sameSession()) return
      pagesLoader.upsert(updated)
    })
  }
  async function deleteHostedPage(id: string) {
    return pagesLoader.mutate(id, async () => {
      const sameSession = pagesLoader.ticket()
      await apiDeleteHostedPage(id)
      if (!sameSession()) return
      pagesLoader.remove(id)
    })
  }

  /** 重新拉取图床列表（图床页打开时刷新，让其他标签页 / 其他人上传的图也出现）。 */
  function refreshImages() {
    return imagesLoader.refresh()
  }

  /**
   * 从图床删除一张图片。
   *
   * <p>不做引用检查：删掉后仍然引用它的任务描述会显示成破图，这是图床的常规行为
   * （见 ADR-012 的后续说明）。内置演示数据没有 id，不可删。
   *
   * @param id 图片 id
   */
  async function deleteImage(id: string) {
    if (!apiLive.value) throw new Error('服务暂不可用，图片尚未删除，请稍后重试。')
    return imagesLoader.mutate(id, async () => {
      const sameSession = imagesLoader.ticket()
      await apiDeleteImage(id)
      if (!sameSession()) return
      imagesLoader.remove(id)
    })
  }

  /** 人类可读文件大小，与后端 ImageService.humanSize 口径一致。 */
  function humanSize(bytes: number): string {
    if (bytes < 1024) return `${bytes} B`
    if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`
    return `${(bytes / 1024 / 1024).toFixed(1)} MB`
  }

  // ---- 自动化 ----
  let automationRequest: Promise<boolean> | null = null

  /** 首次进入自动化功能时读取任务与历史；并发入口共享同一个真实请求。 */
  async function ensureAutomationLoaded(): Promise<boolean> {
    if (loadStates.automation === 'loaded') return true
    return loadAutomation()
  }

  /** 强制刷新自动化任务与运行记录，失败时保留上一帧并允许原地重试。 */
  async function refreshAutomation(): Promise<boolean> {
    return loadAutomation()
  }

  function loadAutomation(): Promise<boolean> {
    if (automationRequest) return automationRequest
    const generation = dataLoadGeneration
    loadStates.automation = 'loading'
    delete loadErrors.automation
    const request = fetchJobs()
      .then((jobs) => {
        if (generation !== dataLoadGeneration) return false
        autos.value = jobs
        loadStates.automation = 'loaded'
        return true
      })
      .catch((cause: unknown) => {
        if (generation !== dataLoadGeneration) return false
        loadStates.automation = 'error'
        loadErrors.automation = cause instanceof Error && cause.message
          ? cause.message
          : DOMAIN_ERROR_MESSAGES.automation
        loadRecovery.queue('automation', cause)
        return false
      })
      .finally(() => {
        if (automationRequest === request) automationRequest = null
      })
    automationRequest = request
    return request
  }

  const jobById = (id: string) => autos.value.find((j) => j.id === id)

  function requireAutomationApi() {
    if (!apiLive.value) throw new Error('自动化服务当前不可用，未执行任何更改')
  }

  /** 新建自动化任务；只接受服务端确认的真实任务。 */
  async function createJob(payload: CreateJobPayload): Promise<AutomationJob> {
    requireAutomationApi()
    const job = await apiCreateJob(payload)
    autos.value.unshift(job)
    return job
  }

  /** 更新自动化任务；服务端成功后才更新本地状态。 */
  async function updateJob(id: string, payload: PatchJobPayload) {
    const j = jobById(id)
    if (!j) return
    requireAutomationApi()
    Object.assign(j, await apiPatchJob(id, payload))
  }

  /** 删除自动化任务；服务端成功后才从列表移除。 */
  async function deleteJob(id: string) {
    requireAutomationApi()
    await apiDeleteJob(id)
    autos.value = autos.value.filter((j) => j.id !== id)
  }

  /** 手动触发一次真实运行；服务端失败时不补本地运行记录。 */
  async function runJob(id: string) {
    const j = jobById(id)
    if (!j) return
    requireAutomationApi()
    Object.assign(j, await apiRunJob(id))
  }

  /** 暂停自动化任务。 */
  async function pauseJob(id: string) {
    const j = jobById(id)
    if (!j) return
    requireAutomationApi()
    Object.assign(j, await apiPauseJob(id))
  }

  /** 恢复已暂停的自动化任务。 */
  async function resumeJob(id: string) {
    const j = jobById(id)
    if (!j) return
    requireAutomationApi()
    Object.assign(j, await apiResumeJob(id))
  }

  /** 重新授权「待修复」的自动化任务。 */
  async function reauthJob(id: string) {
    const j = jobById(id)
    if (!j) return
    requireAutomationApi()
    Object.assign(j, await apiReauthJob(id))
  }

  // ---- 密钥库 ----
  function normalizeVaultText(value: unknown): string {
    return typeof value === 'string' ? value : ''
  }
  function normalizeVaultItem(item: VaultItem): VaultItem {
    return {
      ...item,
      name: normalizeVaultText(item.name),
      icon: normalizeVaultText(item.icon),
      user: normalizeVaultText(item.user),
      site: normalizeVaultText(item.site),
      note: normalizeVaultText(item.note),
      updated: normalizeVaultText(item.updated),
      hasSecret: Boolean(item.hasSecret),
    }
  }
  function normalizeVaultGroup(group: VaultGroup): VaultGroup {
    return {
      ...group,
      group: normalizeVaultText(group.group),
      items: Array.isArray(group.items) ? group.items.map(normalizeVaultItem) : [],
    }
  }
  function normalizeVaultGroups(groups: VaultGroup[] | null | undefined): VaultGroup[] {
    return Array.isArray(groups) ? groups.map(normalizeVaultGroup) : []
  }

  const vaultItemById = (id: string) => vault.value.flatMap((g) => g.items ?? []).find((i) => i.id === id)

  /**
   * 重新拉取密码库（失败横幅的「重试」）。
   *
   * @returns 是否拉到了真实数据
   */
  async function reloadVault(): Promise<boolean> {
    const member = useSessionStore().userId
    const generation = dataLoadGeneration
    loadStates.vault = 'loading'
    delete loadErrors.vault
    try {
      const loaded = await fetchVault()
      if (generation !== dataLoadGeneration || member !== useSessionStore().userId) return false
      vault.value = normalizeVaultGroups(loaded)
      vaultError.value = false
      loadStates.vault = 'loaded'
      apiLive.value = true
      return true
    } catch (cause) {
      if (generation !== dataLoadGeneration || member !== useSessionStore().userId) return false
      vaultError.value = true
      loadStates.vault = 'error'
      loadErrors.vault = cause instanceof Error ? cause.message : DOMAIN_ERROR_MESSAGES.vault
      loadRecovery.queue('vault', cause)
      return false
    }
  }

  /** 新建密钥库分组；apiLive 时经后端创建。 */
  async function addVaultGroup(name: string): Promise<VaultGroup> {
    if (apiLive.value) {
      try {
        const g = normalizeVaultGroup(await apiCreateVaultGroup(name))
        vault.value.push(g)
        return g
      } catch (error) {
        // 在线保存失败必须保留表单，不能把本地临时记录当作已保存。
        throw error
      }
    }
    const g: VaultGroup = { id: 'vg' + Date.now(), group: name, items: [] }
    vault.value.push(g)
    return g
  }

  /** 重命名密钥库分组。 */
  function renameVaultGroup(id: string, name: string) {
    const g = vault.value.find((x) => x.id === id)
    if (g) g.group = name
    if (apiLive.value) apiRenameVaultGroup(id, name).catch(() => {})
  }

  /** 删除密钥库分组。 */
  async function deleteVaultGroup(id: string) {
    if (!apiLive.value) throw new Error('服务暂不可用，分组尚未删除，请稍后重试。')
    const member = useSessionStore().userId
    await apiDeleteVaultGroup(id)
    if (member !== useSessionStore().userId) return
    vault.value = vault.value.filter((g) => g.id !== id)
  }

  /** 保存用户拖拽后的密钥库分组顺序。 */
  async function reorderVaultGroups(ids: string[]) {
    const byId = new Map(vault.value.map((group) => [group.id, group]))
    vault.value = ids.map((id) => byId.get(id)).filter((group): group is VaultGroup => !!group)
    if (apiLive.value) await apiReorderVaultGroups(ids)
  }

  /** 新建密钥库条目；apiLive 时经后端创建，密码在传输与落库前均按需加密（服务端处理）。 */
  async function addVaultItem(payload: {
    groupId: string; name: string; icon?: string; user?: string; site?: string; note?: string; secret?: string
  }): Promise<VaultItem | null> {
    const g = vault.value.find((x) => x.id === payload.groupId)
    if (!g) return null
    if (apiLive.value) {
      try {
        const item = normalizeVaultItem(await apiCreateVaultItem(payload))
        g.items.push(item)
        return item
      } catch {
        return null
      }
    }
    const item: VaultItem = {
      id: 'vi' + Date.now(), name: payload.name, icon: payload.icon || 'ri-key-2-line',
      user: payload.user || '', site: payload.site || '', note: payload.note || '',
      updated: '刚刚', hasSecret: !!payload.secret,
    }
    g.items.push(item)
    return item
  }

  /** 更新密钥库条目。 */
  async function updateVaultItem(id: string, payload: {
    name?: string; icon?: string; user?: string; site?: string; note?: string; secret?: string; groupId?: string
  }) {
    const item = vaultItemById(id)
    if (!item) return false
    const source = vault.value.find((group) => (group.items ?? []).some((entry) => entry.id === id))
    const target = payload.groupId ? vault.value.find((group) => group.id === payload.groupId) : source
    if (!source || !target) return false
    try {
      const { secret, groupId: _groupId, ...fields } = payload
      const updated = apiLive.value ? normalizeVaultItem(await apiPatchVaultItem(id, payload)) : {
        ...item, ...fields, updated: '刚刚', hasSecret: secret ? true : item.hasSecret,
      }
      Object.assign(item, updated)
      if (source !== target) {
        source.items = (source.items ?? []).filter((entry) => entry.id !== id)
        if (!Array.isArray(target.items)) target.items = []
        target.items.push(item)
      }
      return true
    } catch { return false }
  }

  /** 删除密钥库条目。 */
  async function deleteVaultItem(id: string) {
    if (!apiLive.value) throw new Error('服务暂不可用，条目尚未删除，请稍后重试。')
    const member = useSessionStore().userId
    await apiDeleteVaultItem(id)
    if (member !== useSessionStore().userId) return
    for (const g of vault.value) g.items = (g.items ?? []).filter((i) => i.id !== id)
  }

  /** 按需拉取单条任务并合并进本地列表（用于点击聊天共享待办胶囊时即时打开尚未同步的新建待办）。 */
  async function ensureTaskLoaded(id: string): Promise<Task | undefined> {
    if (!id) return undefined
    const cached = taskById(id)
    if (cached) return cached
    const session = useSessionStore()
    if (!apiLive.value || !session.userId) return undefined
    const requestIdentity = `${session.account?.accountId}:${session.userId}`
    try {
      const remote = await apiGetTask(id)
      if (requestIdentity !== `${session.account?.accountId}:${session.userId}`) return undefined
      if (taskDeletionBlocked(remote.id)) return undefined
      const existing = tasks.value.find((item) => item.id === remote.id)
      if (existing) assignChangedFields(existing, remote)
      else tasks.value.push(remote)
      rememberSubBases([remote], new Set())
      return taskById(remote.id) ?? remote
    } catch {
      return undefined
    }
  }

  /** 解密并返回一次密码明文（仅 apiLive 时可用；离线演示态没有真实密码可查看）。 */
  async function revealVaultItem(id: string): Promise<string | null> {
    if (!apiLive.value) return null
    try {
      const res = await apiRevealVaultItem(id)
      return res.secret
    } catch {
      return null
    }
  }

  return {
    today, areas, projects, tasks, kbs, docs, docsCatalogVersion, archivedDocIds, autos, files, imgs, vault,
    schedule, suggestions, goals, myGroups, apiLive, taskLoadState, taskLoadError, taskSnapshotReady,
    fileLoadState, fileLoadError, loadStates, loadErrors, recoveringDomains, hydrate, ensureDomainsLoaded, retryDomain,
    areaById, projectById, taskById, tasksByProject, kbById, docById,
    isDocArchived, archivedDocsOf, areaColor,
    docEdits, docConflicts, docDraftErrors, setDocEdit, flushLocalDocDraft, persistDocNow, restoreDocumentDraft, docOf, docPending, saveState, markSaving, markSaved,
    hasActualDocChanges, discardDocDraft, convergeDocRev, refreshDocRevForRetry, migrateLocalDocId, migrateLocalProjectId, migrateLocalKbId, migrateLocalFolderId, inspectUnsavedForUpgrade,
    useServerDoc, saveDocConflictCopy,
    applyRemoteDoc, cacheDoc, addDoc, addNote, notesKb, reorderDocs, moveDoc, moveKnowledgeNode,
    addGroup, renameGroup, addFolder, renameFolder, deleteFolder, deleteDoc, evictDeletedDocLocal,
    archiveDoc, unarchiveDoc, refreshArchivedDocs,
    addKb, updateKb, deleteKb, reorderingKbs, reorderKbs, trash, refreshTrash, restoreTrash, purgeTrash, refreshKnowledge,
    ensureDocsLoaded, refreshDocs, ensureDocLoaded, docLoadErrors,
    patchTask, toggleComplete, toggleStep, reorderTask, addTask, addProject,
    taskMenuOperation, taskRetrying, localSaved, taskDraftErrors, useServerTask, taskConflicts, taskSaveState, taskSavedAt, taskSaveError, flushTask, flushWorkspace, runTaskOperation, addTaskComment, updateTaskComment, deleteTaskComment, deleteTask, evictDeletedTaskLocal,
    movingTask, moveTask, movingSubtasks, moveSubtask, promoteSubtask, reorderSubtasks, reorderChildTasks, subById, subKey, addSub, reorderSub, updateSub, setSubState, removeSub, addSubImage, removeSubImage,
    uploadImage, refreshImages, deleteImage, MAX_IMAGE_BYTES,
    uploadFile, replaceFile, refreshFiles, renameFileDisplayName, deleteFile, MAX_FILE_BYTES,
    hostedPages, hostedPageLoadState, hostedPageLoadError, refreshHostedPages, saveHostedPage, replaceHostedPage, deleteHostedPage, setPublication,
    updateProject, deleteProject, syncFromServer, syncTasksIncremental, ensureTaskLoaded, applyAiRunStatuses,
    taskGroupsOf, setTaskGroups, moveTaskToGroup,
    jobById, ensureAutomationLoaded, refreshAutomation,
    createJob, updateJob, deleteJob, runJob, pauseJob, resumeJob, reauthJob,
    vaultItemById, addVaultGroup, renameVaultGroup, deleteVaultGroup, reorderVaultGroups,
    addVaultItem, updateVaultItem, deleteVaultItem, revealVaultItem, vaultError, reloadVault,
  }
})
