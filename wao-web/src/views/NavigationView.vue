<script setup lang="ts">
import { computed, defineAsyncComponent, nextTick, onMounted, onUnmounted, ref, toRefs, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { NAVIGATION_CATALOG } from '@/config/navigationCatalog'
import { useSessionStore } from '@/stores/session'
import { useUiStore } from '@/stores/ui'
import { useWorkbenchRecents } from '@/stores/workbench'
import { decodeCommon, useWorkbenchCatalog, type WorkbenchEntry } from '@/composables/workbench'
import { useMemberPreference } from '@/composables/memberPreference'
import { useBrowsingState, oneOf, validPage, validSearch } from '@/composables/browsingState'
import { useBrowsingScroll } from '@/composables/browsingScroll'
import { useClientPagination } from '@/composables/clientPagination'
import WorkbenchIcon from '@/components/nav/WorkbenchIcon.vue'
import WorkbenchToday from '@/components/nav/WorkbenchToday.vue'
import WaoPagination from '@/components/ui/WaoPagination.vue'
import WaoButton from '@/components/ui/WaoButton.vue'

const Governance = defineAsyncComponent(() => import('@/components/nav/NavigationGovernance.vue'))
const Manager = defineAsyncComponent(() => import('@/components/nav/WorkbenchManager.vue'))
const route = useRoute()
const router = useRouter()
const session = useSessionStore()
const ui = useUiStore()
const recents = useWorkbenchRecents()
const { nav, links, entries, resolve } = useWorkbenchCatalog()
const categories = [
  { id: 'all', label: '全部' },
  { id: 'recent', label: '最近使用' },
  ...NAVIGATION_CATALOG.filter(section => section.items.length),
  { id: 'links', label: '应用与链接' },
]
const browse = useBrowsingState('navigation', { query: '', selected: 'all', catalogPage: 1, scroll: 0 }, {
  query: validSearch, selected: oneOf(...categories.map(section => section.id)), catalogPage: validPage,
  scroll: value => typeof value === 'number' && Number.isFinite(value) && value >= 0,
})
const { query, selected, catalogPage } = toRefs(browse)
const root = ref<HTMLElement>()
const catalog = ref<HTMLElement>()
const searchInput = ref<HTMLInputElement>()
const governance = computed(() => route.query.view === 'governance')
const term = computed(() => query.value.trim().toLowerCase())
const effectiveCategory = computed(() => term.value ? 'all' : selected.value)
const selectedLabel = computed(() => categories.find(section => section.id === selected.value)?.label)
const owner = computed(() => [session.account?.accountId, session.userId].join(':'))
const managing = ref(false)
watch(owner, () => { managing.value = false }, { flush: 'sync' })
const common = useMemberPreference('workbench-common-v1', decodeCommon, JSON.stringify)
const favorites = computed(() => resolve(common.value.value))
const catalogReady = computed(() => (nav.layoutLoaded || !!nav.layoutError) && !nav.layoutLoading
  && (links.loaded.value || !!links.loadError.value) && !links.loading.value)
const { stopRestoring } = useBrowsingScroll(root, computed({
  get: () => browse.scroll,
  set: value => { if (!governance.value) browse.scroll = value },
}), () => !governance.value && catalogReady.value && common.state.value !== 'loading',
() => owner.value + ':' + governance.value)
function resetScroll() {
  stopRestoring()
  browse.scroll = 0
  void nextTick(() => {
    const container = root.value?.closest<HTMLElement>('.floating .window-content, .content') ?? root.value
    if (container) container.scrollTop = 0
  })
}
function resetResults() { catalogPage.value = 1; resetScroll() }
function selectCategory(id: string) {
  stopRestoring()
  const searching = !!term.value
  query.value = ''
  selected.value = id
  catalogPage.value = 1
  if (searching) void nextTick(() => catalog.value?.scrollIntoView?.({ block: 'start' }))
}
function changePage(page: number) {
  stopRestoring()
  catalogPage.value = page
  void nextTick(() => catalog.value?.scrollIntoView?.({ block: 'start' }))
}
async function showAll() {
  query.value = ''
  selected.value = 'all'
  resetResults()
  await nextTick()
  searchInput.value?.focus({ preventScroll: true })
}

const results = computed(() => {
  if (term.value) {
    const exact = (item: WorkbenchEntry) => Number(item.label.toLowerCase() === term.value)
    return entries.value.filter(item => item.matches(term.value)).sort((a, b) => exact(b) - exact(a))
  }
  if (selected.value === 'recent') return resolve(recents.ids)
  return entries.value.filter(item => selected.value === 'all' || item.group === selected.value)
})
const { pageCount, visible } = useClientPagination(results, [], 36, {
  page: catalogPage, ready: () => catalogReady.value,
})
function open(item: WorkbenchEntry) {
  if (item.newPage) {
    window.open(item.newPage, '_blank', 'noopener,noreferrer')
    recents.remember(item.id)
  } else void router.push(item.path)
}
function openFirst(event: KeyboardEvent) {
  if (event.isComposing || !term.value) return
  const first = visible.value[0] ?? results.value[0]
  if (!first) return
  event.preventDefault()
  open(first)
}
function clearSearch(event: KeyboardEvent) {
  if (!query.value) return
  event.preventDefault()
  event.stopPropagation()
  query.value = ''
  resetResults()
}
function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  const tag = target.tagName
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT'
    || target.isContentEditable || !!target.closest('[contenteditable="true"]')
}
function hasBlockingOverlay(): boolean {
  return managing.value || !!ui.modal || ui.searchOpen || ui.helpOpen || !!ui.openTaskId
    || !!document.querySelector('[role="dialog"], [aria-modal="true"]')
}
function handleKeydown(event: KeyboardEvent) {
  if (governance.value || event.defaultPrevented || event.isComposing) return
  if (event.ctrlKey || event.metaKey || event.altKey) return
  if (event.key === '/' && !isEditableTarget(event.target) && !isEditableTarget(document.activeElement) && !hasBlockingOverlay()) {
    event.preventDefault()
    searchInput.value?.focus({ preventScroll: true })
  }
}
async function saveCommon(ids: string[], base: string[]) {
  if (JSON.stringify(ids).length > 4000) throw Error('常用列表过长，请减少一些入口后再保存。')
  const originalOwner = owner.value
  // Check again before replacing an order edited on a second device.
  if (!common.hasPending() && navigator.onLine) {
    await common.load()
    if (owner.value !== originalOwner) return
    if (common.error.value) throw Error(common.error.value)
    if (JSON.stringify(common.value.value) !== JSON.stringify(base)) {
      throw Error('常用列表已在别处更新。取消可查看最新列表，再次保存将使用当前顺序。')
    }
  }
  await common.set(ids)
  if (common.error.value) throw Error(common.error.value)
}
async function retry() {
  await Promise.all([nav.loadMenus(true), links.load(true)])
}
onMounted(() => {
  void nav.loadMenus()
  void links.load()
  window.addEventListener('keydown', handleKeydown)
})
onUnmounted(() => {
  window.removeEventListener('keydown', handleKeydown)
})
</script>

<template>
  <main ref="root" class="navigation-center wao-page-frame">
    <header class="hero">
      <h1>{{ governance ? '功能治理' : '工作台' }}</h1>
      <WaoButton v-if="governance" @click="router.replace('/navigation')">返回工作台</WaoButton>
      <template v-else>
        <label class="search">
          <i class="ri-search-line" aria-hidden="true" />
          <input ref="searchInput" v-model="query" type="search" maxlength="200" placeholder="搜索功能、应用或链接"
            aria-label="搜索全部功能" @input="resetResults" @keydown.enter="openFirst" @keydown.esc="clearSearch" />
        </label>
        <div class="tools">
          <WaoButton variant="ghost" @click="router.push('/features')">
            <i class="ri-history-line" aria-hidden="true" />版本更新
          </WaoButton>
          <WaoButton variant="ghost" @click="router.push('/settings')">
            <i class="ri-settings-3-line" aria-hidden="true" />设置
          </WaoButton>
        </div>
      </template>
    </header>
    <Governance v-if="governance" />
    <template v-else>
      <section v-if="!term" class="common" aria-label="我的常用">
        <header>
          <h2>我的常用</h2>
          <WaoButton variant="ghost" :disabled="common.state.value === 'loading'" @click="managing = true">
            <i class="ri-equalizer-line" aria-hidden="true" />管理常用
          </WaoButton>
        </header>
        <div class="tiles">
          <template v-for="(item, index) in favorites" :key="item.id">
            <WorkbenchToday v-if="index === 0 && item.id === 'home'" @click="open(item)" />
            <button v-else class="tile" :title="item.description" @click="open(item)">
              <WorkbenchIcon :entry="item" /><b>{{ item.label }}</b>
              <i v-if="item.newPage" class="ri-arrow-right-up-line external" aria-label="新窗口打开" />
            </button>
          </template>
          <button class="tile add" :disabled="common.state.value === 'loading'" @click="managing = true">
            <i class="ri-add-line" aria-hidden="true" />添加常用
          </button>
        </div>
        <div v-if="common.error.value" class="status" role="alert">
          {{ common.error.value }}<WaoButton @click="common.retry">重试</WaoButton>
        </div>
      </section>
      <section ref="catalog" class="catalog-section" aria-label="功能目录">
        <header>
          <h2>{{ term ? '搜索结果' : selected === 'all' ? '全部功能' : selectedLabel }}</h2>
          <span class="count" aria-live="polite">{{ results.length }} 项</span>
        </header>
        <nav class="domains" aria-label="功能分类">
          <button v-for="category in categories" :key="category.id" :aria-pressed="effectiveCategory === category.id"
            @click="selectCategory(category.id)">{{ category.label }}</button>
        </nav>
        <p v-if="term" class="hint">搜索覆盖所有分类，清空搜索后返回「{{ selectedLabel }}」。</p>
        <div v-if="nav.layoutError || links.loadError.value" role="alert" class="status">
          <span class="status-copy">{{ nav.layoutError || links.loadError.value }}。当前展示已知入口。</span>
          <WaoButton @click="retry">重试读取</WaoButton>
          <details v-if="nav.layoutErrorDetail" class="status-detail">
            <summary>技术详情</summary>
            <code>{{ nav.layoutErrorDetail }}</code>
          </details>
        </div>
        <div class="tiles" :aria-busy="!catalogReady">
          <article v-for="item in visible" :key="item.id" class="function-row">
            <button class="tile function-open" :title="item.description" @click="open(item)">
              <WorkbenchIcon :entry="item" />
              <span class="info">
                <b>{{ item.label }}</b>
                <small v-if="item.preview" class="maturity-label">{{ item.preview === 'planned' ? '规划中' : '示例预览' }}</small>
                <small v-else-if="term">{{ item.description }}</small>
              </span>
              <i v-if="item.newPage" class="ri-arrow-right-up-line external" aria-label="新窗口打开" />
            </button>
          </article>
        </div>
        <WaoPagination v-if="pageCount > 1" :page="catalogPage" :page-count="pageCount" :total="results.length"
          aria-label="功能与快捷链接查询结果分页" @update:page="changePage" />
        <div v-if="!results.length && catalogReady && !nav.layoutError && !links.loadError.value" class="empty">
          <h2>{{ term ? '没有找到匹配入口' : selected === 'recent' ? '还没有最近使用的功能' : '暂无可用入口' }}</h2>
          <p v-if="term">试试功能原名、用途或旧名称。</p>
          <WaoButton @click="showAll">查看全部功能</WaoButton>
        </div>
      </section>
      <Manager v-if="managing" :entries="entries" :initial="common.value.value" :save="saveCommon" @close="managing = false" />
    </template>
  </main>
</template>

<style scoped>
.navigation-center {
  container: workbench / inline-size;
  color: var(--wao-text);
  background: var(--wao-bg-sub-2);
  min-height: 100%;
  padding: var(--wao-space-3) clamp(12px, 3vw, 44px) var(--wao-space-4);
}
.hero, section > header, .tools, .search, .domains, .tile, .status {
  display: flex;
  align-items: center;
  gap: var(--wao-space-1);
}
.hero { flex-wrap: wrap; gap: var(--wao-space-2); margin-bottom: var(--wao-space-3); }
h1, h2 { margin: 0; font-weight: var(--wao-weight-heading); line-height: var(--wao-line-heading); }
h1 { font-size: var(--wao-font-title); margin-right: auto; }
h2 { font-size: var(--wao-font-section); }
.search {
  width: clamp(235px, 30cqi, 400px);
  height: 38px;
  padding-inline: 12px;
  background: var(--wao-bg-card);
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-control);
  color: var(--wao-text-3);
}
.search:focus-within { border-color: var(--wao-primary); outline: 2px solid var(--wao-primary-line); }
.search input { width: 100%; min-width: 0; border: 0; outline: none; background: transparent; font: inherit; color: var(--wao-text); }
.search i, header :deep(.wao-button i) { font-size: var(--wao-font-section); }
header :deep(.wao-button--ghost) { padding: 6px var(--wao-space-1); color: var(--wao-text-3); }
header :deep(.wao-button--ghost:hover) { color: var(--wao-text); }
section > header { min-height: 36px; margin-bottom: 10px; }
.common { margin-bottom: var(--wao-space-4); }
.common header { justify-content: space-between; }
.tiles {
  --columns: 6;
  display: grid;
  grid-template-columns: repeat(var(--columns), minmax(0, 1fr));
  gap: clamp(12px, 1.4cqi, 22px);
}
.tile {
  position: relative;
  gap: 12px;
  text-align: left;
  width: 100%;
  min-width: 0;
  min-height: 76px;
  padding: 12px clamp(12px, 1.24cqi, 20px);
  font: inherit;
  color: var(--wao-text);
  cursor: pointer;
  background: var(--wao-bg-card);
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-card);
}
.function-row { display: flex; min-width: 0; }
.tile:hover { border-color: var(--wao-line-strong); background: var(--wao-bg-hover); }
.tile:active { background: var(--wao-bg-hover-2); }
.info, b { min-width: 0; overflow-wrap: anywhere; }
b, small { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; overflow: hidden; }
b { font-size: var(--wao-font-body); font-weight: 550; line-height: 1.45; }
small { font-size: var(--wao-font-caption); color: var(--wao-text-3); margin-top: 4px; }
.external { position: absolute; right: 6px; top: 4px; color: var(--wao-text-weak); font-size: var(--wao-font-help); }
.add { color: var(--wao-text-3); border-style: dashed; border-color: var(--wao-line-control); }
.add > i {
  flex: none; display: grid; place-items: center;
  width: var(--icon-size, 38px); aspect-ratio: 1; font-size: var(--wao-font-title);
  border-radius: var(--wao-radius-nav); background: var(--wao-bg-sub-2);
}
.count, .hint { font-size: var(--wao-font-help); color: var(--wao-text-3); }
.catalog-section header { margin-bottom: 0; }
.domains {
  margin-bottom: var(--wao-space-2); gap: var(--wao-space-1);
  padding-bottom: var(--wao-space-1);
  border-bottom: 1px solid var(--wao-line);
  overflow-x: auto; overscroll-behavior-x: contain;
}
.domains button {
  flex: none; border: 1px solid transparent; background: transparent; padding: 6px 12px;
  border-radius: var(--wao-radius-control);
  font: inherit; min-height: 36px; color: var(--wao-text-2); cursor: pointer;
  outline-offset: -2px;
}
.domains button:hover { color: var(--wao-text); background: var(--wao-bg-hover); }
.domains button[aria-pressed=true] {
  font-weight: 600; color: var(--wao-text); background: var(--wao-bg-hover-2); border-color: var(--wao-line);
}
.status {
  color: var(--wao-danger-strong); flex-wrap: wrap; align-items: center; gap: var(--wao-space-1) var(--wao-space-2);
  margin-block: var(--wao-space-1); padding: var(--wao-space-1) var(--wao-space-2);
  border: 1px solid var(--wao-danger-line); border-radius: var(--wao-radius-control); background: var(--wao-danger-bg);
}
.status-copy { flex: 1 1 220px; min-width: 0; overflow-wrap: anywhere; }
.status-detail { flex: 1 1 100%; color: var(--wao-text-3); font-size: var(--wao-font-caption); }
.status-detail summary { cursor: pointer; }
.status-detail code { display: block; margin-top: 4px; overflow-wrap: anywhere; white-space: pre-wrap; font-family: inherit; }
.empty { padding: var(--wao-space-4) 0; text-align: center; color: var(--wao-text-3); }
.empty h2 { margin-bottom: var(--wao-space-2); }
@container workbench (min-width: 1580px) {
  .tiles { --columns: 8; }
}
@container workbench (max-width: 1059px) {
  .tiles { --columns: 5; }
}
@container workbench (max-width: 880px) {
  .tiles { --columns: 4; }
}
@container workbench (max-width: 675px) {
  .tiles { --columns: 3; --icon-size: 32px; gap: 10px; }
  .hero { gap: var(--wao-space-1); margin-bottom: var(--wao-space-2); }
  .search { width: 100%; order: 3; height: 44px; }
  .tile { min-height: 68px; padding: 10px; gap: var(--wao-space-1); }
  .common { margin-bottom: var(--wao-space-3); }
  header :deep(.wao-button--ghost) { min-height: 44px; }
}
@container workbench (max-width: 520px) {
  .tiles { --columns: 2; }
}
@container workbench (max-width: 335px) {
  .tiles { --icon-size: 28px; gap: var(--wao-space-1); }
  .tile { padding: var(--wao-space-1); font-size: var(--wao-font-help); }
  b { font-size: var(--wao-font-help); }
  .tools { gap: 0; }
}
</style>
