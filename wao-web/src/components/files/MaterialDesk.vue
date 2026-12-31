<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, toRaw, toRef, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useSessionStore } from '@/stores/session'
import { useDataStore } from '@/stores/data'
import { useMaterials } from '@/composables/materials'
import { oneOf, useBrowsingState, validPage, validSearch } from '@/composables/browsingState'
import { useClientPagination } from '@/composables/clientPagination'
import { toast } from '@/composables/toast'
import { toggleChatMaterial, readMaterial } from '@/api/materials'
import {
  fileCategories,
  matchesResourceText,
  searchTerms,
  sortResources,
  type ResourceSort,
} from '@/utils/resourceLibrary'
import {
  materialReference,
  safeLink,
  type Material,
  type Library,
  type MaterialFolder,
} from '@/utils/materials'
import { copyText } from '@/utils/clipboard'
import { copyImageWithToast } from '@/utils/imageClipboard'
import { absoluteUrl, fileShareUrl } from '@/utils/share'
import {
  cancelLowPriorityPreloads,
  ensureThumbOwner,
  preloadThumbUrls,
} from '@/utils/resourceThumbCache'
import WaoPagination from '@/components/ui/WaoPagination.vue'
import WaoButton from '@/components/ui/WaoButton.vue'
import WaoSelect from '@/components/ui/WaoSelect.vue'
import WaoField from '@/components/ui/WaoField.vue'
import WaoEmptyState from '@/components/ui/WaoEmptyState.vue'
import PaneResizeHandle from '@/components/ui/PaneResizeHandle.vue'
import SettingsDialogShell from '@/components/ui/SettingsDialogShell.vue'
import { vScrollIndicator } from '@/utils/scrollbar'
import FileDisplayNameEditor from './FileDisplayNameEditor.vue'
import MaterialIcon from './MaterialIcon.vue'
import MaterialSearchDialog from './MaterialSearchDialog.vue'
import { useMaterialRecent } from '@/composables/materialRecent'
import MaterialShareDialog from './MaterialShareDialog.vue'
import MaterialVersions from './MaterialVersions.vue'
import MaterialManagement from './MaterialManagement.vue'
import MaterialPreview from './MaterialPreview.vue'
import MaterialReferenceDialog from './MaterialReferenceDialog.vue'
import ChatFileDownload from '@/components/chat/ChatFileDownload.vue'

defineProps<{ limits: string }>()
const emit = defineEmits<{
  manage: [tab: 'files' | 'img' | 'pages']
  settings: []
  local: [op: 'pick' | 'folder']
  upload: [files: FileList]
  host: [file: File, version: number]
  action: [
    action: 'edit' | 'replace' | 'remove' | 'preview' | 'publish',
    row: Material,
    references?: string[],
  ]
}>()
const route = useRoute(),
  router = useRouter(),
  session = useSessionStore(),
  data = useDataStore()
const { rows, prefs, refresh, trash, privateState, failures, ready, chatState } = useMaterials()
const { value: lib, error, conflict, state, remoteReady } = prefs
const canEdit = computed(
  () =>
    prefs.loaded.value &&
    state.value === 'saved' &&
    (chatState.value === 'ready' || privateState.value === 'ready') &&
    !error.value,
)
const {
  recent,
  sync: syncRecent,
  loading: recentLoading,
  failed: recentFailed,
} = useMaterialRecent()
const previewPage = ref(1)
const hasLocal = !!window.waoLocalFile
const navWidth = ref(216)
const hideAiImages = ref(true)
const primarySections = [
  { id: 'all', label: '全部资料', icon: 'ri-stack-line' },
  { id: 'recent', label: '最近使用', icon: 'ri-history-line' },
  { id: 'stars', label: '星标', icon: 'ri-star-line' },
  { id: 'private', label: '个人资料', icon: 'ri-lock-2-line' },
]
const sources = [
  { id: 'chat', label: '消息', icon: 'ri-chat-3-line' },
  { id: 'image', label: '图片', icon: 'ri-image-line' },
  { id: 'ai-image', label: 'AI 配图', icon: 'ri-sparkling-2-line' },
  { id: 'link', label: '收藏链接', icon: 'ri-links-line' },
  { id: 'page', label: '网页发布', icon: 'ri-global-line' },
  { id: 'mine', label: '我上传的旧文件', icon: 'ri-upload-cloud-line' },
]
const manageSections = [
  { id: 'shares', label: '分享管理', icon: 'ri-share-forward-line' },
  { id: 'trash', label: '回收站', icon: 'ri-delete-bin-line' },
]
const allNavSections = [...primarySections, ...sources, ...manageSections]
const categoryMeta: Record<string, { label: string; icon: string }> = {
  all: { label: '全部', icon: 'ri-apps-2-line' },
  document: { label: '文档', icon: 'ri-file-text-line' },
  sheet: { label: '表格', icon: 'ri-file-excel-2-line' },
  presentation: { label: '演示', icon: 'ri-slideshow-line' },
  image: { label: '图片', icon: 'ri-image-line' },
  media: { label: '音视频', icon: 'ri-film-line' },
  code: { label: '代码', icon: 'ri-code-s-slash-line' },
  archive: { label: '压缩包', icon: 'ri-file-zip-line' },
  page: { label: '托管网页', icon: 'ri-global-line' },
  link: { label: '链接', icon: 'ri-links-line' },
  other: { label: '其他', icon: 'ri-file-line' },
}
const filters = [
  { id: 'all', label: '所有类型' },
  ...fileCategories.slice(1),
  { id: 'image', label: '图片' },
  { id: 'page', label: '托管网页' },
  { id: 'link', label: '链接' },
]
function isAutoAiImage(r: Material): boolean {
  if (r.kind !== 'image') return false
  return (
    /^(?:文章总览图|思考图|选段生成图)(?:[-_.\s].*)?$/i.test(r.name) ||
    /^(?:文章总览图|小记思考图|选段生成图)\b/.test(r.source)
  )
}
function formatSource(source: string): string {
  return source.replace(/\s*·\s*[0-9a-f-]{12,}$/i, '').trim() || source
}
const browse = useBrowsingState(
  'materials',
  {
    scope: 'all',
    query: '',
    category: 'all',
    sort: 'recent' as ResourceSort,
    grid: false as boolean,
    page: 1,
  },
  {
    scope: validSearch,
    query: validSearch,
    category: oneOf(...filters.map((v) => v.id)),
    sort: oneOf('recent', 'size', 'name'),
    grid: (v) => typeof v === 'boolean',
    page: validPage,
  },
)
const folder = computed(() => lib.value.folders.find((f) => f.id === browse.scope))
const title = computed(
  () =>
    folder.value?.name ||
    allNavSections.find((v) => v.id === browse.scope)?.label ||
    '全部资料',
)
const managing = computed(() => ['shares', 'trash'].includes(browse.scope))
const picker = ref<HTMLInputElement>()
function upload(files?: FileList | null) {
  if (!files?.length) return
  if (privateState.value !== 'ready' && privateState.value !== 'pending') {
    toast('个人资料尚未就绪，请先刷新再上传', 'ri-error-warning-line')
    return
  }
  emit('upload', files)
  go('private')
}
watch(
  () => browse.scope,
  (scope) => {
    if (scope === 'recent') syncRecent()
  },
  { immediate: true },
)
const index = computed(() => new Map(rows.value.map((r) => [r.key, r])))
const stars = computed(() => new Set(lib.value.stars))
const scopes = computed(() => new Set(folder.value?.keys))
const aiImageCount = computed(() => rows.value.filter(isAutoAiImage).length)
const visibleSources = computed(() =>
  sources.filter((s) => s.id !== 'ai-image' || aiImageCount.value > 0 || browse.scope === 'ai-image'),
)
function scopeCount(id: string): number {
  switch (id) {
    case 'all':
      return rows.value.length - (hideAiImages.value ? aiImageCount.value : 0)
    case 'trash':
      return trash.value.length
    case 'stars':
      return rows.value.filter((r) => stars.value.has(r.key)).length
    case 'ai-image':
      return aiImageCount.value
    case 'image':
      return rows.value.filter((r) => r.kind === 'image' && (!hideAiImages.value || !isAutoAiImage(r))).length
    case 'mine':
      return rows.value.filter((r) => r.kind === 'file' && r.file.by === session.userId).length
    case 'project':
      return rows.value.filter((r) => !!r.projectId).length
    default:
      return rows.value.filter((r) => r.kind === id).length
  }
}
const scopeRows = computed(() => {
  const candidates =
    browse.scope === 'recent'
      ? recent.value.map((k) => index.value.get(k)).filter((r): r is Material => !!r)
      : rows.value
  return candidates.filter((r) => {
    if (folder.value) return scopes.value.has(r.key)
    switch (browse.scope) {
      case 'recent':
        return true
      case 'all':
        return !hideAiImages.value || !isAutoAiImage(r)
      case 'ai-image':
        return isAutoAiImage(r)
      case 'image':
        return r.kind === 'image' && (!hideAiImages.value || !isAutoAiImage(r))
      case 'mine':
        return r.kind === 'file' && r.file.by === session.userId
      case 'project':
        return !!r.projectId
      case 'stars':
        return stars.value.has(r.key)
      default:
        return r.kind === browse.scope
    }
  })
})
const categoryPills = computed(() => {
  const counts = new Map<string, number>()
  for (const r of scopeRows.value) counts.set(r.category, (counts.get(r.category) ?? 0) + 1)
  return filters
    .map((f) => ({
      id: f.id,
      label: categoryMeta[f.id]?.label ?? f.label,
      icon: categoryMeta[f.id]?.icon ?? 'ri-file-line',
      count: f.id === 'all' ? scopeRows.value.length : (counts.get(f.id) ?? 0),
    }))
    .filter((p) => p.id === 'all' || p.count > 0 || browse.category === p.id)
})
const showAiToggle = computed(
  () => aiImageCount.value > 0 && (browse.scope === 'all' || browse.scope === 'image'),
)
const results = computed(() => {
  const terms = searchTerms(browse.query)
  const matches = scopeRows.value.filter((r) => {
    if (browse.category !== 'all' && r.category !== browse.category) return false
    return matchesResourceText(terms, r.text)
  })
  return sortResources(
    matches,
    browse.sort,
    (r) => r.name,
    (r) => r.bytes,
  )
})
const PAGE_SIZE = 30
const PREWARM_THUMB_LIMIT = 240
const { visible, page, pageCount } = useClientPagination(results, [], PAGE_SIZE, {
  page: toRef(browse, 'page'),
  ready: () => ready.value,
})
let preloadTimer: number | null = null
function collectPreloadThumbs(): string[] {
  const list = results.value
  if (!list.length) return []
  const urls: string[] = []
  const seen = new Set<string>()
  const pushSlice = (startPage: number) => {
    if (startPage < 1 || startPage > pageCount.value) return
    const offset = (startPage - 1) * PAGE_SIZE
    for (let i = offset; i < Math.min(list.length, offset + PAGE_SIZE); i += 1) {
      const thumb = list[i]?.thumb
      if (!thumb || seen.has(thumb)) continue
      seen.add(thumb)
      urls.push(thumb)
      if (urls.length >= PREWARM_THUMB_LIMIT) return
    }
  }
  // 优先预加载下一页、下下页与上一页，翻页直接命中内存与本机缓存
  pushSlice(page.value + 1)
  pushSlice(page.value + 2)
  pushSlice(page.value - 1)
  // 空闲继续预热当前视图后续若干页缩略图（如全部 AI 配图 / 最近 240 张）
  for (let p = page.value + 3; p <= pageCount.value && urls.length < PREWARM_THUMB_LIMIT; p += 1) {
    pushSlice(p)
  }
  for (let p = 1; p < page.value - 1 && urls.length < PREWARM_THUMB_LIMIT; p += 1) {
    pushSlice(p)
  }
  return urls
}
watch(
  [() => session.readOwner, page, results, ready],
  ([owner, , , isReady]) => {
    ensureThumbOwner(owner)
    if (preloadTimer != null) {
      window.clearTimeout(preloadTimer)
      preloadTimer = null
    }
    if (!owner || !isReady) return
    preloadTimer = window.setTimeout(() => {
      preloadTimer = null
      preloadThumbUrls(owner, collectPreloadThumbs(), { replaceLowQueue: true })
    }, 120)
  },
  { immediate: true },
)
onBeforeUnmount(() => {
  if (preloadTimer != null) {
    window.clearTimeout(preloadTimer)
    preloadTimer = null
  }
  cancelLowPriorityPreloads()
})
const input = ref<HTMLInputElement>(),
  body = ref<HTMLElement>()
const nav = ref(false),
  selection = ref<string[]>([]),
  current = ref(''),
  previewKey = ref(''),
  viewOverride = ref<'grid' | 'list' | null>(null),
  drag = ref(false),
  missing = ref(false)
const item = computed(() => index.value.get(current.value))
const previewItem = computed(() => index.value.get(previewKey.value) ?? item.value)
const isImageGallery = computed(
  () => browse.scope === 'image' || browse.scope === 'ai-image' || browse.category === 'image',
)
const isPageGallery = computed(() => browse.scope === 'page' || browse.category === 'page')
const effectiveGrid = computed(() =>
  viewOverride.value != null
    ? viewOverride.value === 'grid'
    : isImageGallery.value || isPageGallery.value || browse.grid,
)
function setViewMode(grid: boolean) {
  viewOverride.value = grid ? 'grid' : 'list'
  browse.grid = grid
}
function openExternalUrl(raw: string) {
  if (!raw) return
  if (window.waoOpenExternalLink) {
    void window.waoOpenExternalLink(raw)
    return
  }
  try {
    window.open(raw, '_blank', 'noopener,noreferrer')
  } catch { /* 忽略无窗口环境 */ }
}
function quickPreview(row: Material) {
  if (row.stable) syncRecent(row.key)
  previewPage.value = 1
  previewKey.value = row.key
  current.value = ''
  missing.value = false
  open('preview', [row.key])
}
function handleRowClick(row: Material) {
  if (row.kind === 'page' && row.page.published !== false) {
    if (row.stable) syncRecent(row.key)
    openExternalUrl(absoluteUrl(row.url))
    return
  }
  if (effectiveGrid.value && row.category === 'image') {
    quickPreview(row)
    return
  }
  choose(row)
}
function pageDisplayPath(row: Material): string {
  if (row.kind !== 'page') return ''
  return row.page.slug ? `/p/${row.page.slug}` : row.page.fileName || row.url
}
const references = computed(() => {
  const row = item.value
  if (!row || !row.stable) return []
  const href = materialReference(row)
  const has = (s: string) =>
    s.includes(href) ||
    ((row.kind === 'image' || row.kind === 'file' || row.kind === 'page') &&
      !!row.url &&
      s.includes(row.url))
  const tasks = data.tasks
    .filter((t) => has(t.desc || ''))
    .map((t) => ({ label: '待办 · ' + t.title, to: { name: 'todo', query: { task: t.id } } }))
  const docs = Object.values(toRaw(data.docs))
    .filter((d) => {
      const raw = toRaw(d)
      if (raw.bodyLoaded === false) return false
      const rawContent = raw.content ? toRaw(raw.content) : null
      if (rawContent?.markdown && has(rawContent.markdown)) return true
      return has(JSON.stringify([toRaw(raw.blocks), rawContent, toRaw(raw.links)]))
    })
    .map((d) => {
      const raw = toRaw(d)
      return {
        label: (raw.kbId ? '知识库 · ' : '小记 · ') + raw.title,
        to: raw.kbId
          ? { path: '/kb/' + encodeURIComponent(raw.kbId), query: { doc: raw.id } }
          : { name: 'notes', query: { note: raw.id } },
      }
    })
  return [...tasks, ...docs]
})
const selected = computed(() =>
  selection.value.map((id) => index.value.get(id)).filter((r): r is Material => !!r),
)
const related = computed(() => lib.value.folders.filter((f) => f.keys.includes(current.value)))
const allChecked = computed(
  () => visible.value.length > 0 && visible.value.every((r) => selection.value.includes(r.key)),
)
const mode = ref(''),
  value = ref(''),
  url = ref(''),
  targets = ref<string[]>([])
const targetsNow = computed(() =>
  targets.value.map((id) => index.value.get(id)).filter((r): r is Material => !!r),
)
const dialogs: Record<string, string> = {
  add: '添加资料',
  clearRecent: '清空最近使用',
  folder: '新建资料夹',
  rename: '重命名资料夹',
  dropFolder: '删除资料夹',
  collect: '加入资料夹',
  link: '保存链接',
  forget: '移除收藏',
  preview: '资料预览',
}
function open(m: string, keys: string[] = []) {
  nav.value = false
  mode.value = m
  targets.value = keys
  url.value = ''
  value.value = m === 'rename' ? folder.value?.name || '' : ''
}
function reset() {
  page.value = 1
  current.value = ''
  previewKey.value = ''
  selection.value = []
  missing.value = false
  if (body.value) body.value.scrollTop = 0
}
function go(scope: string) {
  browse.scope = scope
  browse.query = ''
  browse.category = 'all'
  viewOverride.value = null
  nav.value = false
  reset()
}
function choose(row: Material) {
  if (row.stable) syncRecent(row.key)
  previewPage.value = 1
  previewKey.value = ''
  current.value = row.key
  missing.value = false
}
function openResult(key: string, number: number) {
  const row = index.value.get(key)
  if (!row) return
  choose(row)
  previewPage.value = number
  open('preview', [key])
}
function showAll() {
  selection.value = allChecked.value
    ? selection.value.filter((k) => !visible.value.some((r) => r.key === k))
    : [...new Set([...selection.value, ...visible.value.map((r) => r.key)])]
}
function validFolder() {
  if (browse.scope.startsWith('folder-') && prefs.loaded.value && !folder.value) go('all')
}
watch([folder, prefs.loaded], validFolder)
watch(index, (map) => {
  if (current.value && !map.has(current.value)) {
    current.value = ''
    mode.value = ''
  }
  if (previewKey.value && !map.has(previewKey.value)) {
    previewKey.value = ''
    if (mode.value === 'preview') mode.value = ''
  }
  selection.value = selection.value.filter((k) => map.has(k))
  if (targets.value.some((k) => !map.has(k))) mode.value = ''
})
let located = ''
watch(
  [() => route?.query.material, ready],
  async ([key, loaded]) => {
    if (typeof key !== 'string' || !key) {
      located = ''
      return
    }
    if (!loaded || located === key) return
    if (!failures.value || index.value.has(key)) located = key
    const linked = index.value.get(key)
    if (linked && isAutoAiImage(linked)) hideAiImages.value = false
    go('all')
    const n = results.value.findIndex((r) => r.key === key)
    if (n < 0) {
      missing.value = true
      return
    }
    page.value = Math.floor(n / 30) + 1
    current.value = key
    await nextTick()
    body.value?.querySelector<HTMLElement>('.active .name')?.scrollIntoView?.({ block: 'nearest' })
  },
  { immediate: true },
)
function shortcut(e: KeyboardEvent) {
  if (
    mode.value ||
    e.defaultPrevented ||
    e.isComposing ||
    e.ctrlKey ||
    e.metaKey ||
    e.altKey ||
    !body.value?.getClientRects().length
  )
    return
  if (
    e.target instanceof Element &&
    e.target.closest('input,textarea,select,[contenteditable=true],dialog,[role=dialog]')
  )
    return
  if (e.key === '/') {
    e.preventDefault()
    input.value?.focus()
  } else if (e.key === 'Escape') {
    nav.value = false
    current.value = ''
    selection.value = []
  }
}
function paste(e: ClipboardEvent) {
  if (
    e.defaultPrevented ||
    !e.clipboardData?.files.length ||
    mode.value ||
    !body.value?.getClientRects().length ||
    (e.target instanceof Element &&
      e.target.closest('input,textarea,[contenteditable=true],dialog,[role=dialog]'))
  )
    return
  e.preventDefault()
  upload(e.clipboardData.files)
}
onMounted(() => {
  window.addEventListener('keydown', shortcut)
  window.addEventListener('paste', paste)
})
onBeforeUnmount(() => {
  window.removeEventListener('keydown', shortcut)
  window.removeEventListener('paste', paste)
})
async function persist(next: Library) {
  if (!canEdit.value) return
  try {
    await prefs.set(next)
    mode.value = ''
  } catch (e) {
    toast(e instanceof Error ? e.message : '保存失败', 'ri-error-warning-line')
  }
}
function star(key: string) {
  void persist({
    ...lib.value,
    stars: stars.value.has(key)
      ? lib.value.stars.filter((k) => k !== key)
      : [key, ...lib.value.stars],
  })
}
const invalid = computed(() => {
  if (mode.value === 'link' && !safeLink(url.value)) return '请填写有效的 http 或 https 地址'
  if (
    ['folder', 'rename'].includes(mode.value) &&
    lib.value.folders.some(
      (f) => f.name === value.value.trim() && (mode.value === 'folder' || f.id !== browse.scope),
    )
  )
    return '资料夹名称已存在'
  return ''
})
function changeFolder(f: MaterialFolder, keys: string[], remove = false) {
  const ids = new Set(keys)
  const next = remove ? f.keys.filter((k) => !ids.has(k)) : [...new Set([...f.keys, ...keys])]
  void persist({
    ...lib.value,
    folders: lib.value.folders.map((v) => (v.id === f.id ? { ...v, keys: next } : v)),
  })
}
async function save() {
  const name = value.value.trim()
  if (invalid.value || !name || !canEdit.value) return
  if (mode.value === 'link') {
    const link = {
      id: crypto.randomUUID(),
      name,
      url: safeLink(url.value),
      createdAt: new Date().toISOString(),
    }
    await persist({ ...lib.value, links: [link, ...lib.value.links] })
    if (!error.value) go('link')
  } else if (mode.value === 'rename')
    await persist({
      ...lib.value,
      folders: lib.value.folders.map((f) => (f.id === browse.scope ? { ...f, name } : f)),
    })
  else {
    const f = { id: 'folder-' + crypto.randomUUID(), name, keys: [...targets.value] }
    await persist({ ...lib.value, folders: [f, ...lib.value.folders] })
    if (!error.value) go(f.id)
  }
}
async function forget(r: Material) {
  if (r.kind === 'chat') {
    try {
      await toggleChatMaterial(r.url, false)
      mode.value = ''
    } catch {
      toast('移除失败，请重试', 'ri-error-warning-line')
    }
  } else if (r.kind === 'link') {
    await persist({
      ...lib.value,
      links: lib.value.links.filter((l) => l.id !== r.link.id),
      stars: lib.value.stars.filter((k) => k !== r.key),
      folders: lib.value.folders.map((f) => ({ ...f, keys: f.keys.filter((k) => k !== r.key) })),
    })
  }
}
const preparing = ref(false)
let preparation: AbortController | undefined
watch(current, () => preparation?.abort())
onBeforeUnmount(() => preparation?.abort())
async function publishCopy(row: Material) {
  if (row.kind !== 'private' || preparing.value || !session.readOwner) return
  if (row.personal.byteSize > 10 * 1024 * 1024) {
    toast('托管网页不能超过 10 MB', 'ri-error-warning-line')
    return
  }
  const request = new AbortController()
  preparation = request
  preparing.value = true
  try {
    const blob = await readMaterial(row.url, row.personal.byteSize, request.signal)
    if (request.signal.aborted || item.value?.url !== row.url || mode.value) return
    emit('host', new File([blob], row.name, { type: 'text/html' }), row.personal.revision)
  } catch {
    if (!request.signal.aborted) toast('无法读取此版本，请刷新后重试', 'ri-error-warning-line')
  } finally {
    preparing.value = false
  }
}
function activate(row: Material) {
  if (row.kind === 'page') emit('action', 'preview', row)
  else if (row.kind === 'file' && /\.(md|markdown)$/i.test(row.file.name))
    emit('action', 'preview', row)
  else open('preview')
}
function drop(e: DragEvent) {
  drag.value = false
  if (!mode.value) upload(e.dataTransfer?.files)
}
function refreshAll() {
  refresh()
  if (browse.scope === 'recent') syncRecent()
  missing.value = false
}
</script>
<template>
  <div
    class="desk"
    @dragover.prevent="drag = true"
    @dragleave.self="drag = false"
    @drop.prevent="drop"
  >
    <div v-if="drag" class="dropzone" @dragleave.prevent="drag = false">
      松开存入个人资料 · 默认仅本人可见
    </div>
    <input
      ref="picker"
      type="file"
      hidden
      multiple
      @change="
        (e) => {
          const el = e.target as HTMLInputElement
          upload(el.files)
          el.value = ''
        }
      "
    />
    <button v-if="nav" class="curtain" aria-label="收起资料导航" @click="nav = false" />
    <div class="nav-pane" :class="{ opened: nav }" :style="{ width: `${navWidth}px` }">
      <nav v-scroll-indicator aria-label="资料导航">
        <h1>
          资料
          <button
            title="上传设置"
            @click="
              () => {
                nav = false
                emit('settings')
              }
            "
          >
            <i class="ri-settings-3-line" />
          </button>
        </h1>
        <button
          v-for="s in primarySections"
          :key="s.id"
          :class="{ on: browse.scope === s.id }"
          @click="go(s.id)"
        >
          <i :class="s.icon" /><span class="cut">{{ s.label }}</span>
          <small v-if="ready && s.id !== 'recent'" class="wao-tabular">{{ scopeCount(s.id) }}</small>
        </button>
        <h4>
          资料夹<button title="新建资料夹" :disabled="!canEdit" @click="open('folder')">
            <i class="ri-add-line" />
          </button>
        </h4>
        <button
          v-for="f in lib.folders"
          :key="f.id"
          :class="{ on: folder?.id === f.id }"
          @click="go(f.id)"
        >
          <i class="ri-folder-3-fill" /><span class="cut">{{ f.name }}</span
          ><small class="wao-tabular">{{ f.keys.filter((k) => index.has(k)).length }}</small>
        </button>
        <h4>按来源</h4>
        <button
          v-for="s in visibleSources"
          :key="s.id"
          :class="{ on: browse.scope === s.id }"
          @click="go(s.id)"
        >
          <i :class="s.icon" /><span class="cut">{{ s.label }}</span>
          <small v-if="ready" class="wao-tabular">{{ scopeCount(s.id) }}</small>
        </button>
        <h4>管理</h4>
        <button
          v-for="s in manageSections"
          :key="s.id"
          :class="{ on: browse.scope === s.id }"
          @click="go(s.id)"
        >
          <i :class="s.icon" /><span class="cut">{{ s.label }}</span>
          <small v-if="ready && s.id === 'trash'" class="wao-tabular">{{ scopeCount(s.id) }}</small>
        </button>
      </nav>
      <PaneResizeHandle
        :storage-key="`wao:materials-nav-width:${session.currentUser.id}`"
        label="调整资料导航宽度"
        :default-width="216"
        :min="172"
        :max="360"
        @resize="navWidth = $event"
      />
    </div>
    <section ref="body" v-scroll-indicator class="center">
      <div class="tools" data-tauri-drag-region="deep">
        <button class="mobile" title="资料导航" @click="nav = true">
          <i class="ri-menu-line" />
        </button>
        <label class="search"
          ><i class="ri-search-line" /><input
            ref="input"
            v-model="browse.query"
            maxlength="200"
            type="search"
            :placeholder="browse.scope === 'all' ? '搜索资料、来源、发送人' : '搜索' + title"
            aria-label="搜索资料"
            @input="reset"
          /><kbd>/</kbd></label
        >
        <WaoButton class="create" :disabled="!canEdit" @click="open('folder')"
          ><i class="ri-folder-add-line" />新建资料夹</WaoButton
        >
        <WaoButton variant="primary" @click="open('add')"><i class="ri-add-line" />添加</WaoButton>
      </div>
      <div v-if="error" class="notice" role="alert">
        {{ error }}
        <template v-if="conflict && remoteReady"
          ><WaoButton @click="prefs.useRemote">使用账号版本</WaoButton
          ><WaoButton @click="prefs.keepLocal">保留本机版本</WaoButton></template
        >
        <WaoButton v-else @click="prefs.retry">重试</WaoButton>
      </div>
      <div v-if="failures" class="notice" role="alert">
        {{ failures }}读取失败，部分资料可能未显示。<span
          v-if="chatState === 'error' && privateState === 'error'"
          >资料整理暂停同步。</span
        ><WaoButton @click="refreshAll">重试</WaoButton>
      </div>
      <MaterialManagement
        v-if="managing"
        :key="browse.scope"
        :query="browse.query"
        :trash="browse.scope === 'trash' ? trash : undefined"
        :ready="privateState === 'ready'"
        @refresh="refreshAll"
      />
      <template v-else>
        <p v-if="missing" role="alert">该资料已移除或无权查看。</p>
        <section
          v-if="
            lib.folders.length &&
            browse.scope === 'all' &&
            !browse.query &&
            browse.category === 'all'
          "
          class="quick"
        >
          <h3>资料夹</h3>
          <div class="covers">
            <button v-for="f in lib.folders.slice(0, 3)" :key="f.id" @click="go(f.id)">
              <i class="ri-folder-3-fill" /><span class="cut"
                >{{ f.name }}<small>{{ f.keys.filter((k) => index.has(k)).length }} 项</small></span
              >
            </button>
          </div>
        </section>
        <p v-if="browse.scope === 'recent' && recentFailed" role="alert">
          最近使用同步失败，请刷新重试。
        </p>
        <div class="bar">
          <h2 class="cut">{{ title }}</h2>
          <small v-if="ready">{{ results.length }} 项</small>
          <template v-if="folder"
            ><button title="重命名资料夹" :disabled="!canEdit" @click="open('rename')">
              <i class="ri-pencil-line" /></button
            ><button title="删除资料夹" :disabled="!canEdit" @click="open('dropFolder')">
              <i class="ri-delete-bin-line" /></button
          ></template>
          <button
            v-if="browse.scope === 'recent' && recent.length"
            title="清空最近使用"
            :disabled="recentLoading"
            @click="open('clearRecent')"
          >
            <i class="ri-eraser-line" />
          </button>
          <span class="push" />
          <WaoButton v-if="browse.scope === 'page'" variant="ghost" @click="emit('manage', 'pages')"
            ><i class="ri-upload-2-line" />发布与管理网页</WaoButton
          >
          <WaoSelect
            v-model="browse.sort"
            size="compact"
            align="end"
            aria-label="资料排序"
            :options="[
              { value: 'recent', label: browse.scope === 'recent' ? '最近使用' : '最近更新' },
              { value: 'name', label: '名称' },
              { value: 'size', label: '大小' },
            ]"
            @change="reset"
          />
          <div class="view-switch" role="group" aria-label="资料视图切换">
            <button type="button" :class="{ on: !effectiveGrid }" title="列表视图" aria-label="列表视图" @click="setViewMode(false)">
              <i class="ri-list-check" aria-hidden="true" />
            </button>
            <button type="button" :class="{ on: effectiveGrid }" title="网格视图" aria-label="网格视图" @click="setViewMode(true)">
              <i class="ri-layout-grid-line" aria-hidden="true" />
            </button>
          </div>
          <button title="刷新资料" @click="refreshAll"><i class="ri-refresh-line" /></button>
        </div>
        <div v-if="categoryPills.length > 2 || showAiToggle" class="type-pills" role="group" aria-label="按文件类型筛选">
          <button
            v-for="p in categoryPills"
            :key="p.id"
            type="button"
            class="type-pill"
            :class="{ on: browse.category === p.id }"
            @click="
              () => {
                browse.category = p.id
                viewOverride = null
                reset()
              }
            "
          >
            <i :class="p.icon" aria-hidden="true" />
            <span>{{ p.label }}</span>
            <small class="wao-tabular">{{ p.count }}</small>
          </button>
          <button
            v-if="showAiToggle"
            type="button"
            class="type-pill ai-toggle"
            :class="{ on: hideAiImages }"
            :aria-pressed="hideAiImages"
            title="小记/文档自动生成的思考图与文章总览图默认收进「AI 配图」，点击可切换是否混排显示"
            @click="
              () => {
                hideAiImages = !hideAiImages
                reset()
              }
            "
          >
            <i class="ri-sparkling-2-line" aria-hidden="true" />
            <span>{{ hideAiImages ? '已隐藏 AI 配图' : '隐藏 AI 配图' }}</span>
            <small class="wao-tabular">{{ aiImageCount }}</small>
          </button>
        </div>
        <div v-if="selected.length" class="batch">
          <button title="取消选择" @click="selection = []"><i class="ri-close-line" /></button>已选
          {{ selected.length }} 项<span class="push" />
          <button
            :disabled="!canEdit || selected.some((r) => !r.stable)"
            @click="open('collect', selection)"
          >
            加入资料夹
          </button>
          <button
            v-if="folder"
            :disabled="!canEdit"
            @click="
              () => {
                if (folder) changeFolder(folder, selection, true)
                selection = []
              }
            "
          >
            移出
          </button>
          <button @click="open('search', selection)">查正文</button>
          <button @click="open('share', selection)">分享</button>
          <button :disabled="selected.some((r) => !r.stable)" @click="open('ref', selection)">
            引用到
          </button>
        </div>
        <div v-if="visible.length" :class="['row', 'heading', { compact: effectiveGrid }]">
          <input
            type="checkbox"
            aria-label="全选本页"
            :checked="allChecked"
            @change="showAll"
          /><span>{{ effectiveGrid ? '全选本页' : '名称' }}</span
          ><span v-if="!effectiveGrid" class="from">来源</span
          ><span v-if="!effectiveGrid" class="date">时间</span>
        </div>
        <div v-if="!ready && !results.length && !failures" class="material-skeleton" role="status" aria-busy="true" aria-label="正在读取资料">
          <div v-for="n in 4" :key="n" class="material-skeleton-row" aria-hidden="true">
            <span class="material-skeleton-icon" />
            <span class="material-skeleton-copy">
              <span class="material-skeleton-bar is-title" />
              <span class="material-skeleton-bar is-meta" />
            </span>
            <span class="material-skeleton-bar is-source" />
            <span class="material-skeleton-bar is-date" />
          </div>
        </div>
        <div
          v-else
          :class="[
            effectiveGrid ? 'grid' : 'list',
            { 'image-gallery': effectiveGrid && isImageGallery, 'page-gallery': effectiveGrid && isPageGallery },
          ]"
        >
          <article
            v-for="r in visible"
            :key="r.key"
            class="row"
            :class="{
              active: r.key === current,
              checked: selection.includes(r.key),
              'is-page-card': effectiveGrid && r.kind === 'page',
              'is-image-card': effectiveGrid && r.category === 'image' && r.kind !== 'page',
            }"
          >
            <input
              type="checkbox"
              v-model="selection"
              :value="r.key"
              :aria-label="'选择 ' + r.name"
            />
            <button
              v-if="effectiveGrid && r.kind === 'page'"
              class="name page-card-trigger"
              :title="r.page.published === false ? r.name + '（已下线，点击查看）' : '在浏览器打开 ' + r.name"
              @click="handleRowClick(r)"
            >
              <div class="page-preview-head">
                <span class="page-dots" aria-hidden="true"><i /><i /><i /></span>
                <span class="page-path cut">{{ pageDisplayPath(r) }}</span>
                <span class="page-state" :class="{ off: r.page.published === false }">{{
                  r.page.published === false ? '已下线' : '已发布'
                }}</span>
              </div>
              <div class="page-preview-stage" :class="{ offline: r.page.published === false }">
                <iframe
                  v-if="r.page.published !== false"
                  class="page-thumb-frame"
                  :src="absoluteUrl(r.url)"
                  :sandbox="r.page.sourceType === 'MANUAL_UPLOAD' ? 'allow-scripts allow-same-origin' : 'allow-scripts'"
                  loading="lazy"
                  tabindex="-1"
                  aria-hidden="true"
                />
                <div v-else class="page-offline-placeholder">
                  <i class="ri-eye-off-line" aria-hidden="true" />
                  <span>网页已下线</span>
                </div>
              </div>
              <div class="page-preview-body">
                <div class="page-preview-meta">
                  <span class="page-card-title cut">{{ r.name }}</span>
                  <span class="page-card-sub cut">{{ formatSource(r.source) }} · {{ r.time }}</span>
                </div>
                <i
                  v-if="r.page.published !== false"
                  class="ri-external-link-line page-open-ico"
                  aria-hidden="true"
                />
              </div>
            </button>
            <button v-else class="name" :title="r.name" @click="handleRowClick(r)">
              <MaterialIcon :item="r" /><span class="cut">{{ r.name }}</span>
            </button>
            <div v-if="effectiveGrid && r.kind === 'page'" class="card-hover-tools" @click.stop>
              <button
                v-if="r.page.published !== false"
                type="button"
                title="复制网页链接"
                aria-label="复制网页链接"
                @click="copyText(absoluteUrl(r.url), '已复制网页链接')"
              >
                <i class="ri-links-line" aria-hidden="true" />
              </button>
              <button
                type="button"
                title="编辑网页"
                aria-label="编辑网页"
                @click="emit('action', 'edit', r)"
              >
                <i class="ri-edit-line" aria-hidden="true" />
              </button>
              <button
                type="button"
                title="更多详情"
                aria-label="更多详情"
                @click="choose(r)"
              >
                <i class="ri-more-2-fill" aria-hidden="true" />
              </button>
            </div>
            <div v-else-if="effectiveGrid && r.category === 'image'" class="card-hover-tools" @click.stop>
              <button
                v-if="r.kind === 'image'"
                type="button"
                title="复制图片"
                aria-label="复制图片"
                @click="copyImageWithToast(r.url)"
              >
                <i class="ri-file-copy-line" aria-hidden="true" />
              </button>
              <button
                type="button"
                title="查看详情"
                aria-label="查看详情"
                @click="choose(r)"
              >
                <i class="ri-information-line" aria-hidden="true" />
              </button>
            </div>
            <span class="from cut" :title="r.source"
              ><span class="from-pill"
                ><i
                  :class="
                    r.kind === 'private'
                      ? 'ri-lock-2-line'
                      : r.kind === 'chat'
                        ? 'ri-chat-3-line'
                        : isAutoAiImage(r)
                          ? 'ri-sparkling-2-line'
                          : r.projectId
                            ? 'ri-folder-line'
                            : r.kind === 'page' || r.kind === 'link'
                              ? 'ri-global-line'
                              : 'ri-attachment-line'
                  "
                /><span class="cut">{{ formatSource(r.source) }}</span></span
              ></span
            >
            <small class="date cut">{{ r.time }}</small>
            <button
              :class="['star', { gold: stars.has(r.key) }]"
              :disabled="!canEdit || !r.stable"
              :title="stars.has(r.key) ? '取消星标' : '加星标'"
              :aria-pressed="stars.has(r.key)"
              @click="star(r.key)"
            >
              <i :class="stars.has(r.key) ? 'ri-star-fill' : 'ri-star-line'" />
            </button>
          </article>
        </div>
        <WaoEmptyState
          v-if="
            !results.length &&
            ready &&
            !failures &&
            (browse.scope !== 'recent' || (!recentLoading && !recentFailed))
          "
          :title="browse.query || browse.category !== 'all' ? '没有匹配的资料' : '这里还没有资料'"
          :description="
            browse.scope === 'chat'
              ? '在消息的附件或看图工具栏中选择「加入资料」。'
              : folder
                ? '在全部资料中勾选内容，选择「加入资料夹」。'
                : '可拖入文件或粘贴图片。'
          "
        >
          <WaoButton v-if="browse.query || browse.category !== 'all'" @click="go(browse.scope)"
            >清除筛选</WaoButton
          >
          <WaoButton v-else-if="browse.scope !== 'all'" @click="go('all')">浏览全部资料</WaoButton>
          <WaoButton v-else @click="open('add')">添加资料</WaoButton>
        </WaoEmptyState>
        <WaoPagination
          v-if="pageCount > 1"
          v-model:page="page"
          :page-count="pageCount"
          :total="results.length"
          @update:page="
            () => {
              current = ''
              body?.scrollTo?.(0, 0)
            }
          "
        />
      </template>
    </section>
    <button v-if="item" class="shade" aria-label="收起资料详情" @click="current = ''" />
    <aside v-if="item" :key="item.key" v-scroll-indicator>
      <div class="bar">
        <h3>资料详情</h3>
        <span class="push" /><button title="关闭详情" @click="current = ''">
          <i class="ri-close-line" />
        </button>
      </div>
      <MaterialPreview :item="item" />
      <FileDisplayNameEditor v-if="item.kind === 'file'" :file="item.file" />
      <h3 v-else>{{ item.name }}</h3>
      <small>{{ [item.author, item.size, item.time].filter(Boolean).join(' · ') }}</small>
      <div class="actions">
        <WaoButton
          v-if="item.kind !== 'link' && (item.kind !== 'page' || item.page.published !== false)"
          variant="primary"
          @click="activate(item)"
          ><i class="ri-eye-line" />预览</WaoButton
        >
        <WaoButton v-if="item.stable" @click="open('ref', [current])"
          ><i class="ri-attachment-2" />引用到…</WaoButton
        >
        <WaoButton v-if="item.kind === 'private'" @click="open('share', [current])"
          ><i class="ri-share-forward-line" aria-hidden="true" />分享</WaoButton
        >
      </div>
      <h4>来源</h4>
      <button
        v-if="item.kind === 'chat'"
        @click="
          router.push({
            name: 'communication',
            query: { room: item.chat.room, message: item.chat.seq },
          })
        "
      >
        {{ item.source }} · 定位消息 <i class="ri-arrow-right-up-line" />
      </button>
      <p v-else>{{ item.source }}</p>
      <h4>
        所在资料夹<button
          title="加入资料夹"
          :disabled="!canEdit || !item.stable"
          @click="open('collect', [current])"
        >
          <i class="ri-add-line" />
        </button>
      </h4>
      <div class="tags">
        <button v-for="f in related" :key="f.id" @click="go(f.id)">
          <i class="ri-folder-3-line" />{{ f.name }}
        </button>
        <button
          v-if="!related.length"
          :disabled="!canEdit || !item.stable"
          @click="open('collect', [current])"
        >
          加入资料夹
        </button>
      </div>
      <template v-if="references.length">
        <h4>已引用到 · 当前已加载内容</h4>
        <div class="tags">
          <button v-for="(r, i) in references" :key="i" @click="router.push(r.to)">
            {{ r.label }}
          </button>
        </div>
      </template>
      <h4>访问与操作</h4>
      <p>
        {{
          item.kind === 'private'
            ? 'v' + item.personal.revision + ' · 站内仅本人可读。外链在分享管理中单独控制。'
            : item.kind === 'page'
              ? item.page.published === false
                ? '已下线 · 地址已保留'
                : '已发布到公网'
              : item.kind === 'chat'
                ? '受原会话权限和撤回状态约束'
                : item.kind === 'link'
                  ? '外部网站自行控制访问权限'
                  : item.kind === 'image'
                    ? '图片链接沿用原访问权限'
                    : '站内引用需有原件权限。分享下载页可能允许站外访问。'
        }}
      </p>
      <div class="actions">
        <button v-if="item.stable" @click="copyText(materialReference(item), '已复制引用链接')">
          <i class="ri-links-line" />{{ item.kind === 'link' ? '复制网址' : '复制引用' }}
        </button>
        <a v-if="item.kind === 'file'" :href="absoluteUrl(item.url)" download>下载</a>
        <ChatFileDownload v-if="item.kind === 'chat'" :url="item.url" :name="item.name"
          >下载</ChatFileDownload
        >
        <a
          v-if="item.kind === 'link' || (item.kind === 'page' && item.page.published !== false)"
          :href="absoluteUrl(item.url)"
          target="_blank"
          rel="noopener noreferrer"
          >打开网页</a
        >
        <button v-if="item.kind === 'image'" @click="copyImageWithToast(item.url)">复制图片</button>
        <button
          v-if="(item.kind === 'page' && item.page.published !== false) || item.kind === 'image'"
          @click="copyText(absoluteUrl(item.url), '已复制地址')"
        >
          {{ item.kind === 'page' ? '复制公网地址' : '复制图片地址' }}
        </button>
        <button
          v-if="item.kind === 'file' && item.file.id"
          @click="copyText(fileShareUrl(item.file.id), '已复制原下载页地址')"
        >
          复制下载页
        </button>
        <button
          v-if="
            item.kind === 'page' &&
            item.page.published !== undefined &&
            item.page.revision !== undefined
          "
          @click="
            emit(
              'action',
              'publish',
              item,
              references.map((r) => r.label),
            )
          "
        >
          {{ item.page.published ? '下线网页' : '重新发布' }}
        </button>
        <button v-if="item.kind === 'page'" @click="emit('action', 'edit', item)">编辑网页</button>
        <button
          v-if="item.kind === 'page' || (item.kind === 'file' && item.file.id)"
          @click="emit('action', 'replace', item)"
        >
          替换原件
        </button>
        <button
          v-if="item.kind === 'link' || item.kind === 'chat'"
          @click="open('forget', [current])"
        >
          移除收藏
        </button>
        <template v-else-if="item.kind === 'private'">
          <button @click="open('versions', [current])">版本与下载</button>
          <button
            v-if="/\.html?$/i.test(item.name)"
            :disabled="preparing"
            @click="publishCopy(item)"
          >
            {{ preparing ? '正在准备…' : '发布网页副本…' }}
          </button>
          <button class="danger" @click="open('trash', [current])">移入回收站</button>
        </template>
        <button v-else-if="item.stable" class="danger" @click="emit('action', 'remove', item)">
          删除
        </button>
      </div>
    </aside>
  </div>
  <MaterialSearchDialog
    v-if="mode === 'search' && targetsNow.length"
    :items="targetsNow"
    @show="openResult"
    @close="mode = ''"
  />
  <MaterialShareDialog
    v-else-if="mode === 'share' && targetsNow.length"
    :items="targetsNow"
    @close="mode = ''"
    @manage="
      () => {
        mode = ''
        go('shares')
      }
    "
  />
  <MaterialVersions
    v-else-if="(mode === 'versions' || mode === 'trash') && item?.kind === 'private'"
    :file="item.personal"
    :trash="mode === 'trash'"
    :references="references.map((r) => r.label)"
    @close="mode = ''"
  />
  <MaterialReferenceDialog
    v-else-if="mode === 'ref' && targetsNow.length"
    :items="targetsNow"
    @close="mode = ''"
  />
  <SettingsDialogShell
    v-else-if="mode"
    :title="mode === 'preview' ? previewItem?.name || '预览' : dialogs[mode] || '资料'"
    :title-max-lines="2"
    :width="mode === 'preview' ? '1050px' : '480px'"
    :height="mode === 'preview' ? undefined : 'auto'"
    appearance="compact"
    @close="
      () => {
        mode = ''
        previewKey = ''
      }
    "
  >
    <MaterialPreview
      v-if="mode === 'preview' && previewItem"
      :item="previewItem"
      :initial-page="previewPage"
      expanded
    />
    <div v-else-if="mode === 'clearRecent'" class="fields">
      <p>清空本账号最近使用的记录？原件、星标和资料夹都会保留。</p>
      <WaoButton
        variant="danger"
        @click="
          () => {
            syncRecent('')
            mode = ''
            reset()
          }
        "
        >确认清空</WaoButton
      >
    </div>
    <div v-else-if="mode === 'add'" class="fields">
      <WaoButton
        variant="primary"
        @click="
          () => {
            mode = ''
            picker?.click()
          }
        "
        :disabled="privateState !== 'ready'"
        >上传到个人资料</WaoButton
      >
      <p>
        {{
          privateState === 'ready'
            ? limits + ' · 默认仅本人可见。也可拖入文件或粘贴图片。'
            : '个人资料暂不可用，请刷新后重试。'
        }}
      </p>
      <WaoButton @click="emit('manage', 'files')">原文件库上传与管理</WaoButton>
      <WaoButton @click="emit('manage', 'img')">图床上传与管理</WaoButton>
      <p>原文件库和图床沿用原访问规则，部分地址可在站外访问。</p>
      <WaoButton :disabled="!canEdit" @click="open('link')">保存网页链接</WaoButton>
      <WaoButton
        @click="
          () => {
            mode = ''
            emit('manage', 'pages')
          }
        "
        >管理与发布网页</WaoButton
      >
      <template v-if="hasLocal"
        ><WaoButton
          variant="ghost"
          @click="
            () => {
              mode = ''
              emit('local', 'pick')
            }
          "
          >打开本机文件 ⌘O</WaoButton
        ><WaoButton
          variant="ghost"
          @click="
            () => {
              mode = ''
              emit('local', 'folder')
            }
          "
          >打开本机文件夹 ⇧⌘O</WaoButton
        ></template
      >
    </div>
    <div v-else-if="mode === 'collect'" class="fields">
      <p>仅保存引用，原件位置和访问权限保持不变。</p>
      <WaoButton
        v-for="f in lib.folders"
        :key="f.id"
        :disabled="!canEdit || targets.every((k) => f.keys.includes(k))"
        @click="changeFolder(f, targets)"
        >{{ f.name }}{{ targets.every((k) => f.keys.includes(k)) ? ' · 已加入' : '' }}</WaoButton
      >
      <WaoButton variant="primary" @click="open('folder', targets)">新建资料夹</WaoButton>
    </div>
    <div v-else-if="mode === 'dropFolder' || mode === 'forget'" class="fields">
      <p>确认移除「{{ mode === 'dropFolder' ? folder?.name : item?.name }}」？原件会保留。</p>
      <WaoButton
        v-if="mode === 'dropFolder'"
        variant="danger"
        :disabled="!canEdit"
        @click="persist({ ...lib, folders: lib.folders.filter((f) => f.id !== browse.scope) })"
        >删除资料夹</WaoButton
      >
      <WaoButton v-else-if="item" variant="danger" @click="forget(item)">确认移除</WaoButton>
      <WaoButton @click="mode = ''">取消</WaoButton>
    </div>
    <form v-else class="fields" @submit.prevent="save">
      <WaoField v-if="mode === 'link'" label="网址" v-slot="{ id }"
        ><input
          :id="id"
          v-model.trim="url"
          type="url"
          required
          maxlength="2048"
          placeholder="https://"
      /></WaoField>
      <WaoField :label="mode === 'link' ? '标题' : '资料夹名称'" :error="invalid" v-slot="{ id }"
        ><input :id="id" v-model="value" required maxlength="80"
      /></WaoField>
      <WaoButton
        type="submit"
        variant="primary"
        :disabled="!canEdit || !!invalid || !value.trim()"
        :loading="state === 'saving'"
        >保存</WaoButton
      >
    </form>
  </SettingsDialogShell>
</template>

<style scoped>
.desk {
  display: flex;
  flex: 1;
  min-height: 0;
  isolation: isolate;
  position: relative;
  font-size: var(--wao-font-body);
  color: var(--wao-text);
}
.desk *,
.fields * {
  box-sizing: border-box;
}
nav,
aside,
.center {
  overflow: auto;
  overscroll-behavior: contain;
  min-width: 0;
}
.nav-pane {
  position: relative;
  display: flex;
  flex: none;
  min-height: 0;
  width: 216px;
  background: var(--wao-bg-sub);
  border-right: 1px solid var(--wao-line);
}
nav {
  flex: 1;
  width: 100%;
  padding: var(--wao-space-2) 10px var(--wao-space-3);
}
h1,
h2,
h3,
h4,
p {
  margin: 0;
}
h1,
h2,
h3 {
  line-height: 1.4;
  font-weight: 600;
  overflow-wrap: anywhere;
}
h1 {
  font-size: var(--wao-font-title);
  margin: 0 10px var(--wao-space-2);
}
h2,
h3 {
  font-size: var(--wao-font-section);
}
small,
h4,
.from,
.heading,
p,
.fields p,
.bar select,
.notice {
  color: var(--wao-text-3);
  font-size: var(--wao-font-help);
  font-weight: 400;
}
h1,
h4,
.tools,
.bar,
.actions,
.search,
.tags,
.batch,
.from,
.notice {
  display: flex;
  align-items: center;
  gap: var(--wao-space-1);
}
h1,
h4 {
  justify-content: space-between;
}
h4 {
  margin: 20px 0 6px;
  min-height: 28px;
}
nav h4 {
  padding-left: 12px;
}
.desk button:not(.wao-button),
.actions a,
.bar select {
  border: 1px solid transparent;
  background: transparent;
  border-radius: var(--wao-radius-control);
  padding: 6px;
  display: inline-flex;
  align-items: center;
  gap: var(--wao-space-1);
  color: inherit;
  min-width: 0;
  cursor: pointer;
  font-family: inherit;
  line-height: 1.5;
  text-decoration: none;
  overflow-wrap: anywhere;
}
.desk button:not(.wao-button):not(:disabled):hover,
.actions a:hover,
.bar select:hover {
  background: var(--wao-bg-hover);
}
.desk button:not(.wao-button):disabled {
  opacity: 0.55;
  cursor: default;
}
.desk button:not(.wao-button):focus-visible,
.actions a:focus-visible {
  outline: 2px solid var(--wao-primary);
}
i {
  font-size: var(--wao-font-section);
  flex: none;
}
.cut {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  min-width: 0;
  text-align: start;
}
.desk nav > button:not(.wao-button) {
  width: 100%;
  padding: 7px 10px;
  min-height: 34px;
  color: var(--wao-text-2);
  font-size: var(--wao-font-body);
  margin-bottom: 1px;
}
.desk nav > button.on:not(.wao-button) {
  background: var(--wao-primary-soft);
  color: var(--wao-primary-text);
  font-weight: 600;
}
nav small {
  margin-left: auto;
  font-size: var(--wao-font-caption);
}
nav .ri-folder-3-fill {
  color: var(--wao-warning);
}
.center {
  flex: 1;
  container: desk-list / inline-size;
  padding: var(--wao-space-3) clamp(16px, 2.2cqw, 42px) var(--wao-space-4);
}
.tools {
  gap: 12px;
  margin-bottom: var(--wao-space-3);
}
.search {
  max-width: 560px;
  min-width: 0;
  margin-right: auto;
  flex: 1;
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-sub);
  height: 40px;
  padding: 0 12px;
  color: var(--wao-text-3);
}
.search:focus-within {
  border-color: var(--wao-primary);
}
input[type='search'] {
  background: transparent;
  border: none;
  outline: none;
  min-width: 0;
  flex: 1;
  color: var(--wao-text);
  font: inherit;
}
kbd {
  font: inherit;
  font-size: var(--wao-font-caption);
  border: 1px solid var(--wao-line);
  background: var(--wao-bg-card);
  padding: 1px 5px;
  border-radius: var(--wao-radius-checkbox);
}
.quick {
  margin: var(--wao-space-3) 0;
}
.covers {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 12px;
  margin-top: 12px;
}
.desk .covers button:not(.wao-button) {
  --folder: var(--wao-area-career);
  padding: 16px 14px;
  gap: 12px;
  border-radius: var(--wao-radius-card);
  border: 1px solid color-mix(in srgb, var(--folder) 15%, var(--wao-line));
  background: linear-gradient(
    115deg,
    color-mix(in srgb, var(--folder) 9%, var(--wao-bg-card)),
    var(--wao-bg-card)
  );
  font-size: var(--wao-font-body);
  font-weight: 600;
}
.desk .covers button:nth-child(2):not(.wao-button) {
  --folder: var(--wao-warning);
}
.desk .covers button:nth-child(3):not(.wao-button) {
  --folder: var(--wao-success);
}
.covers i {
  font-size: 2.6em;
  line-height: 1;
  color: var(--folder);
  transform: rotate(-5deg);
}
.covers small {
  display: block;
  margin-top: 3px;
  font-size: var(--wao-font-caption);
}
.bar {
  margin-bottom: 10px;
  color: var(--wao-text-3);
}
.view-switch {
  display: inline-flex;
  align-items: center;
  padding: 2px;
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-sub);
}
.desk .view-switch button:not(.wao-button) {
  width: 26px;
  height: 26px;
  padding: 0;
  justify-content: center;
  border: 0;
  border-radius: var(--wao-radius-checkbox);
  color: var(--wao-text-3);
}
.desk .view-switch button.on:not(.wao-button) {
  background: var(--wao-bg-card);
  color: var(--wao-text);
  box-shadow: var(--wao-shadow-card-hover);
}
.type-pills {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  margin-bottom: 12px;
}
.desk .type-pill:not(.wao-button) {
  height: 28px;
  padding: 0 10px;
  gap: 5px;
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-pill);
  background: var(--wao-bg-card);
  color: var(--wao-text-2);
  font-size: var(--wao-font-caption);
  white-space: nowrap;
}
.desk .type-pill:not(.wao-button) i {
  font-size: var(--wao-font-help);
  color: var(--wao-text-3);
}
.desk .type-pill:not(.wao-button) small {
  font-size: var(--wao-font-caption);
  color: var(--wao-text-3);
}
.desk .type-pill.on:not(.wao-button) {
  border-color: var(--wao-primary);
  background: var(--wao-primary-soft);
  color: var(--wao-primary-text);
  font-weight: 500;
}
.desk .type-pill.on:not(.wao-button) i,
.desk .type-pill.on:not(.wao-button) small {
  color: var(--wao-primary-text);
}
.desk .type-pill.ai-toggle:not(.wao-button) {
  margin-left: auto;
}
.from-pill {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  max-width: 100%;
  padding: 2px 8px;
  border-radius: var(--wao-radius-pill);
  background: var(--wao-bg-sub);
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
}
.from-pill i {
  font-size: var(--wao-font-caption);
}
.bar h2,
.bar h3 {
  color: var(--wao-text);
}
.bar small {
  white-space: nowrap;
}
.bar select {
  max-width: 110px;
  background: var(--wao-bg-card);
}
.push {
  flex: 1;
}
.material-skeleton {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 4px 0;
}
.material-skeleton-row {
  display: grid;
  grid-template-columns: 34px minmax(0, 1.9fr) minmax(0, 1fr) 92px;
  gap: 12px;
  align-items: center;
  min-height: 58px;
  padding: 0 10px;
  border-bottom: 1px solid var(--wao-divider);
}
.material-skeleton-icon,
.material-skeleton-bar {
  display: block;
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-sub);
  animation: waoPulse 1.6s ease-in-out infinite;
}
.material-skeleton-icon {
  width: 34px;
  height: 34px;
}
.material-skeleton-copy {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
}
.material-skeleton-bar.is-title {
  width: 68%;
  height: 14px;
}
.material-skeleton-bar.is-meta {
  width: 38%;
  height: 11px;
}
.material-skeleton-bar.is-source {
  width: 72%;
  height: 20px;
  border-radius: var(--wao-radius-pill);
}
.material-skeleton-bar.is-date {
  width: 68px;
  height: 12px;
  justify-self: end;
}
@media (prefers-reduced-motion: reduce) {
  .material-skeleton-icon,
  .material-skeleton-bar {
    animation: none;
  }
}
.row {
  display: grid;
  grid-template-columns: 22px minmax(0, 1.9fr) minmax(0, 1fr) 110px 34px;
  gap: 6px;
  align-items: center;
  min-height: 58px;
  border-bottom: 1px solid var(--wao-divider);
  padding: 0 10px;
}
.row input {
  width: 15px;
  height: 15px;
  margin: 0;
  accent-color: var(--wao-primary);
  cursor: pointer;
}
.heading,
.batch {
  background: var(--wao-bg-sub);
  min-height: 36px;
  border: none;
  border-radius: var(--wao-radius-control);
}
.batch {
  color: var(--wao-primary-text);
  background: var(--wao-primary-soft);
  flex-wrap: wrap;
  padding: 2px 6px;
  margin-bottom: 6px;
}
article:hover {
  background: var(--wao-bg-sub);
}
article.active,
article.checked {
  background: var(--wao-primary-tint);
  border-radius: var(--wao-radius-control);
  border-color: var(--wao-primary-line);
}
article.active {
  border-left: 3px solid var(--wao-primary);
  padding-left: 7px;
}
.desk .name:not(.wao-button) {
  padding: 6px 0;
  gap: 10px;
  font-size: var(--wao-font-body);
  font-weight: 500;
}
.desk .name:not(.wao-button):not(:disabled):hover {
  background: transparent;
  color: var(--wao-primary-text);
}
.desk .star:not(.wao-button) {
  color: var(--wao-text-3);
  justify-content: center;
}
.desk .star.gold:not(.wao-button) {
  color: var(--wao-warning);
}
@media (hover: hover) {
  .star:not(.gold) {
    opacity: 0;
  }
  article:hover .star:not(.gold),
  article:focus-within .star:not(.gold) {
    opacity: 1;
  }
}
.grid {
  display: grid;
  gap: 10px;
  grid-template-columns: repeat(auto-fill, minmax(min(176px, 100%), 1fr));
}
.grid.image-gallery {
  gap: 10px;
  grid-template-columns: repeat(6, minmax(0, 1fr));
}
@container desk-list (max-width: 960px) {
  .grid.image-gallery {
    grid-template-columns: repeat(5, minmax(0, 1fr));
  }
}
@container desk-list (max-width: 720px) {
  .grid.image-gallery {
    grid-template-columns: repeat(3, minmax(0, 1fr));
  }
}
@container desk-list (max-width: 480px) {
  .grid.image-gallery {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
.grid.page-gallery {
  gap: 14px;
  grid-template-columns: repeat(auto-fill, minmax(min(272px, 100%), 1fr));
}
.grid article {
  position: relative;
  display: flex;
  flex-direction: column;
  align-items: stretch;
  min-width: 0;
  background: var(--wao-bg-card);
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-card);
  padding: 8px;
  transition: border-color 0.14s ease, box-shadow 0.14s ease;
}
.grid article.is-page-card {
  padding: 0;
  overflow: hidden;
}
.grid article:hover {
  background: var(--wao-bg-card);
  border-color: var(--wao-line-strong);
  box-shadow: var(--wao-shadow-card-hover);
}
.grid article.active,
.grid article.checked {
  border-color: var(--wao-primary);
}
.grid .name {
  flex-direction: column;
  align-items: stretch !important;
  padding: 0 !important;
  gap: 6px;
}
.grid .name > .cut {
  font-size: var(--wao-font-caption);
  padding: 0 2px;
}
.grid .art {
  width: 100%;
  height: auto;
  aspect-ratio: 4 / 3;
  font-size: 2.4em;
  border-radius: var(--wao-radius-control);
}
.grid.image-gallery .from {
  display: none;
}
.grid .is-page-card .from,
.grid .is-page-card .date {
  display: none;
}
.grid .date {
  display: none;
}
.grid input,
.grid .star {
  position: absolute;
  top: 12px;
  left: 12px;
  z-index: 2;
}
.grid .is-page-card input {
  top: 9px;
  left: 9px;
  opacity: 0;
  transition: opacity 0.14s ease;
}
.grid .is-page-card:hover input,
.grid .is-page-card.checked input,
.grid .is-page-card:focus-within input {
  opacity: 1;
}
.grid .star {
  left: auto;
  right: 12px;
  width: 26px;
  height: 26px;
  padding: 0;
  background: var(--wao-bg-card) !important;
  border-color: var(--wao-line);
}
.grid .is-page-card .star {
  top: auto;
  bottom: 10px;
  right: 10px;
}
.card-hover-tools {
  position: absolute;
  right: 10px;
  bottom: 34px;
  z-index: 2;
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 2px;
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-card);
  box-shadow: var(--wao-shadow-card-hover);
  opacity: 0;
  pointer-events: none;
  transition: opacity 0.14s ease;
}
.grid article:hover .card-hover-tools,
.grid article:focus-within .card-hover-tools {
  opacity: 1;
  pointer-events: auto;
}
.grid .is-page-card .card-hover-tools {
  bottom: 10px;
  right: 40px;
}
.desk .card-hover-tools button:not(.wao-button) {
  width: 24px;
  height: 24px;
  padding: 0;
  justify-content: center;
  border: 0;
  border-radius: var(--wao-radius-checkbox);
  color: var(--wao-text-2);
}
.desk .card-hover-tools button:not(.wao-button) i {
  font-size: var(--wao-font-help);
}
.desk .page-card-trigger:not(.wao-button) {
  width: 100%;
  display: flex;
  flex-direction: column;
  align-items: stretch;
  gap: 0;
  padding: 0;
  border: 0;
  border-radius: 0;
  text-align: left;
}
.desk .page-card-trigger:not(.wao-button):hover {
  background: transparent;
}
.page-preview-head {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 8px 10px 8px 28px;
  background: var(--wao-bg-sub);
  border-bottom: 1px solid var(--wao-divider);
}
.page-dots {
  display: inline-flex;
  gap: 4px;
  flex: none;
}
.page-dots i {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--wao-line-strong);
  display: block;
}
.page-path {
  flex: 1;
  font-size: var(--wao-font-caption);
  color: var(--wao-text-3);
}
.page-state {
  flex: none;
  padding: 1px 6px;
  border-radius: var(--wao-radius-pill);
  background: var(--wao-success-bg);
  color: var(--wao-success-strong);
  font-size: var(--wao-font-caption);
  font-weight: 500;
}
.page-state.off {
  background: var(--wao-bg-hover);
  color: var(--wao-text-3);
}
.page-preview-stage {
  position: relative;
  width: 100%;
  aspect-ratio: 16 / 10;
  overflow: hidden;
  background: var(--wao-bg-page);
  border-bottom: 1px solid var(--wao-divider);
}
.page-thumb-frame {
  position: absolute;
  top: 0;
  left: 0;
  width: 400%;
  height: 400%;
  border: 0;
  transform: scale(0.25);
  transform-origin: top left;
  pointer-events: none;
  background: var(--wao-bg-card);
}
.page-offline-placeholder {
  width: 100%;
  height: 100%;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 6px;
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
}
.page-preview-body {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 10px 12px;
  min-width: 0;
}
.page-preview-meta {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.page-card-title {
  font-size: var(--wao-font-body);
  font-weight: 600;
  color: var(--wao-text);
}
.page-card-sub {
  font-size: var(--wao-font-caption);
  color: var(--wao-text-3);
}
.page-open-ico {
  flex: none;
  color: var(--wao-text-3);
  font-size: var(--wao-font-body);
}
.grid article.is-page-card:hover .page-open-ico {
  color: var(--wao-primary-text);
}
aside {
  flex: none;
  width: clamp(314px, 24cqw, 392px);
  padding: var(--wao-space-3);
  border-left: 1px solid var(--wao-line);
  overflow-wrap: anywhere;
  background: var(--wao-bg-card);
}
aside > h3,
aside > .material-preview {
  margin-bottom: 12px;
}
.actions,
.tags,
.batch,
.notice {
  flex-wrap: wrap;
  margin-top: 12px;
}
.desk .actions > button:not(.wao-button),
.actions a,
.desk .tags button:not(.wao-button) {
  border-color: var(--wao-line);
  color: var(--wao-text-2);
  font-size: var(--wao-font-help);
}
.desk .actions button.danger:not(.wao-button),
.notice,
p[role='alert'] {
  color: var(--wao-danger-strong);
}
.desk .mobile:not(.wao-button),
.desk .shade:not(.wao-button),
.desk .curtain:not(.wao-button) {
  display: none;
}
.fields {
  display: grid;
  gap: var(--wao-space-2);
  padding: var(--wao-space-2);
  grid-template-columns: minmax(0, 1fr);
  overflow-wrap: anywhere;
}
.fields input {
  font: inherit;
  height: 40px;
  width: 100%;
  padding: 0 var(--wao-space-1);
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-card);
  color: var(--wao-text);
}
.dropzone {
  position: absolute;
  inset: 12px;
  display: grid;
  place-items: center;
  background: var(--wao-primary-soft);
  border: 2px dashed var(--wao-primary);
  border-radius: var(--wao-radius-card);
  z-index: 6;
  color: var(--wao-primary-text);
}
@container materials (max-width:1100px) {
  aside,
  .desk .shade:not(.wao-button),
  .desk .curtain:not(.wao-button) {
    display: block;
    position: absolute;
    inset: 0;
    z-index: 2;
  }
  .desk button.shade:not(.wao-button),
  .desk button.curtain:not(.wao-button) {
    background: color-mix(in srgb, var(--wao-text) 18%, transparent);
    border-radius: 0;
    width: 100%;
  }
  aside {
    left: auto;
    z-index: 3;
    width: min(394px, 100%);
    box-shadow: var(--wao-shadow-pop);
  }
}
@container materials (max-width:780px) {
  .nav-pane {
    display: none;
  }
  .nav-pane.opened {
    display: flex;
    position: absolute;
    inset: 0 auto 0 0;
    z-index: 4;
    width: min(265px, 85%) !important;
  }
  .nav-pane :deep(.pane-resize-handle) {
    display: none;
  }
  .desk .mobile:not(.wao-button) {
    display: inline-flex;
  }
  .center {
    padding: var(--wao-space-2) 12px;
  }
}
@container desk-list (max-width:720px) {
  .row {
    grid-template-columns: 20px minmax(0, 1.6fr) minmax(0, 1fr) 32px;
  }
  .date {
    display: none;
  }
  .desk .covers button:not(.wao-button) {
    gap: 6px;
    padding: 12px 8px;
  }
}
@container desk-list (max-width:570px) {
  .create,
  kbd,
  .heading .from {
    display: none;
  }
  .heading {
    grid-template-columns: 20px minmax(0, 1fr);
    padding: 6px;
    gap: 6px;
  }
  .bar,
  .tools {
    gap: 4px;
    flex-wrap: wrap;
  }
  .tools {
    margin-bottom: var(--wao-space-2);
  }
  .bar h2 {
    max-width: 100%;
  }
  .bar select {
    max-width: 91px;
    padding: 4px;
  }
  .bar small {
    display: none;
  }
  .desk .view-switch button:not(.wao-button) {
    width: 38px;
    height: 38px;
    min-width: 38px;
    min-height: 38px;
  }
  .desk .type-pill:not(.wao-button) {
    height: 36px;
    min-height: 36px;
    padding: 0 12px;
  }
  .material-skeleton-row {
    grid-template-columns: 34px minmax(0, 1fr);
  }
  .material-skeleton-bar.is-source,
  .material-skeleton-bar.is-date {
    display: none;
  }
  .covers {
    gap: 6px;
  }
  .desk .covers button:not(.wao-button) {
    flex-direction: column;
    align-items: start;
  }
  .covers .cut {
    width: 100%;
  }
  .list .row {
    grid-template-columns: 20px minmax(0, 1fr) 36px;
    grid-template-areas: 'check name star' 'check meta star';
    gap: 2px 6px;
    padding: 9px 6px;
  }
  .list input {
    grid-area: check;
  }
  .list .star {
    grid-area: star;
  }
  .desk .list .name:not(.wao-button) {
    grid-area: name;
    position: relative;
    padding: 0 0 0 44px;
  }
  .list .art {
    position: absolute;
    left: 0;
    top: 4px;
  }
  .list .from {
    grid-area: meta;
    margin-left: 44px;
    font-size: var(--wao-font-caption);
  }
  .grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
@media (pointer: coarse) {
  .desk button:not(.wao-button),
  .actions a {
    min-height: 44px;
  }
  .row input {
    width: 19px;
    height: 19px;
  }
}
</style>
