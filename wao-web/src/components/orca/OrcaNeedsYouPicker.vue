<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
import type {
  OrcaNeedsYouItem,
  OrcaNeedsYouSnapshot,
  OrcaPickerDisplayState,
  OrcaPickerTipKind,
} from '@/utils/desktopHost'
import { plainPreview } from '@/utils/plainPreview'

const props = defineProps<{
  getSnapshot: () => Promise<OrcaNeedsYouSnapshot>
  refresh: () => Promise<OrcaNeedsYouSnapshot>
  openItem: (botId: string, botItem: number) => Promise<unknown>
  hide: () => Promise<unknown>
  onUpdated?: (handler: (snapshot: OrcaNeedsYouSnapshot) => void) => Promise<() => void>
  initialMode?: 'picker' | 'tip'
  initialTipKind?: OrcaPickerTipKind | null
  initialSnapshot?: OrcaNeedsYouSnapshot | null
  onModeChanged?: (handler: (state: OrcaPickerDisplayState) => void) => Promise<() => void>
}>()

const rootEl = ref<HTMLElement>()
const snapshot = ref<OrcaNeedsYouSnapshot | null>(props.initialSnapshot ?? null)
const displayMode = ref<'picker' | 'tip'>(props.initialMode ?? 'picker')
const tipKind = ref<OrcaPickerTipKind>(props.initialTipKind === 'offline' ? 'offline' : 'empty')
const loading = ref(false)
const error = ref('')
const activeIndex = ref(0)
const now = ref(Date.now())
let lastGeneration = 0
let unlisten: (() => void) | undefined
let unlistenMode: (() => void) | undefined
let clock: ReturnType<typeof setInterval> | undefined
let windowBlurred = false
let lastClockSyncAt = 0
let unmounted = false
const CLOCK_RESUME_THROTTLE_MS = 1_000

function isClockActive() {
  return (typeof document === 'undefined' || !document.hidden) && !windowBlurred
}

function tickClock() {
  if (!isClockActive()) return
  lastClockSyncAt = Date.now()
  now.value = lastClockSyncAt
}

function syncClockOnResume() {
  if (!isClockActive()) return
  const ts = Date.now()
  if (ts - lastClockSyncAt < CLOCK_RESUME_THROTTLE_MS) return
  lastClockSyncAt = ts
  now.value = ts
}

function onWindowBlur() {
  windowBlurred = true
}

function onWindowFocus() {
  windowBlurred = false
  syncClockOnResume()
}

function onVisibilityChange() {
  if (!document.hidden) syncClockOnResume()
}

const tipMessage = computed(() =>
  tipKind.value === 'offline' ? 'Orca 当前未运行' : '当前暂无待确认的 Orca 决策',
)
const tipIconClass = computed(() =>
  tipKind.value === 'offline' ? 'ri-information-line' : 'ri-checkbox-circle-line',
)

const items = computed<OrcaNeedsYouItem[]>(() => snapshot.value?.items ?? [])
const clampedIndex = computed(() => {
  if (!items.value.length) return 0
  return Math.min(Math.max(0, activeIndex.value), items.value.length - 1)
})
const activeItem = computed<OrcaNeedsYouItem | null>(() => items.value[clampedIndex.value] ?? null)

function relativeAge(timestamp: number) {
  if (!timestamp || !Number.isFinite(timestamp)) return ''
  const diffSec = Math.max(0, Math.floor((now.value - timestamp) / 1000))
  if (diffSec < 60) return '刚刚'
  const diffMin = Math.floor(diffSec / 60)
  if (diffMin < 60) return `${diffMin} 分钟前`
  const diffHour = Math.floor(diffMin / 60)
  if (diffHour < 24) return `${diffHour} 小时前`
  return `${Math.floor(diffHour / 24)} 天前`
}

type ExtendedDecision = OrcaNeedsYouItem['decisions'][number] & { answered?: boolean }
type ExtendedItem = OrcaNeedsYouItem & { serverName?: string | null; environment?: string | null }

function itemServerName(item: OrcaNeedsYouItem) {
  const ext = item as ExtendedItem
  const server = typeof ext.serverName === 'string' ? ext.serverName.trim() : ''
  if (server) return server
  const env = typeof ext.environment === 'string' ? ext.environment.trim() : ''
  return env && env.toLowerCase() !== 'local' ? env : ''
}

function itemDecisions(item: OrcaNeedsYouItem): ExtendedDecision[] {
  return Array.isArray(item.decisions) ? (item.decisions as ExtendedDecision[]) : []
}

function decisionAnswered(decision: ExtendedDecision) {
  return decision.answered === true
}

function activeDecision(item: OrcaNeedsYouItem): ExtendedDecision | undefined {
  const list = itemDecisions(item)
  return list.find(d => !decisionAnswered(d)) ?? list[0]
}

function decisionProgressLabel(item: OrcaNeedsYouItem) {
  const list = itemDecisions(item)
  if (list.length <= 1) return ''
  const answered = list.filter(decisionAnswered).length
  return `${answered}/${list.length} 问`
}

function previewPrompt(item: OrcaNeedsYouItem) {
  return plainPreview(activeDecision(item)?.question || item.questionGist || item.questionText)
}

function applySnapshot(next: OrcaNeedsYouSnapshot | null | undefined) {
  if (!next) return
  snapshot.value = next
  if (activeIndex.value >= next.items.length) {
    activeIndex.value = Math.max(0, next.items.length - 1)
  }
}

async function loadInitial() {
  error.value = ''
  try {
    applySnapshot(await props.getSnapshot())
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '读取待决定列表失败'
  }
}

async function handleRefresh() {
  if (loading.value) return
  loading.value = true
  error.value = ''
  try {
    applySnapshot(await props.refresh())
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '刷新失败'
  } finally {
    loading.value = false
  }
}

async function handleOpen(item: OrcaNeedsYouItem) {
  try {
    await props.openItem(item.botId, item.number)
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '打开 Orca 失败'
  }
}

function handleHide() {
  void props.hide()
}

function applyDisplayState(next: OrcaPickerDisplayState | null | undefined) {
  if (!next || (next.mode !== 'picker' && next.mode !== 'tip')) return
  const nextGen = Number(next.generation) || 0
  if (nextGen > 0 && nextGen < lastGeneration) return
  if (nextGen > lastGeneration) lastGeneration = nextGen
  const prevMode = displayMode.value
  displayMode.value = next.mode
  if (next.mode === 'tip') {
    tipKind.value = next.tipKind === 'offline' ? 'offline' : 'empty'
    return
  }
  activeIndex.value = 0
  now.value = Date.now()
  error.value = ''
  if (prevMode !== 'picker' || !snapshot.value) {
    void loadInitial()
  }
}

function onWindowMode(event: Event) {
  applyDisplayState((event as CustomEvent<OrcaPickerDisplayState | undefined>).detail)
}

function onPickerFocus() {
  if (displayMode.value !== 'picker') return
  activeIndex.value = 0
  now.value = Date.now()
  void nextTick(() => rootEl.value?.focus())
  void loadInitial()
}

function onKeydown(event: KeyboardEvent) {
  if (event.isComposing || event.defaultPrevented) return
  if (event.key === 'Escape') {
    event.preventDefault()
    event.stopPropagation()
    handleHide()
    return
  }
  if (displayMode.value === 'tip') return
  if (event.metaKey || event.ctrlKey || event.altKey) return
  if (event.key === 'ArrowDown' || event.key.toLowerCase() === 'j') {
    if (!items.value.length) return
    event.preventDefault()
    activeIndex.value = (clampedIndex.value + 1) % items.value.length
    return
  }
  if (event.key === 'ArrowUp' || event.key.toLowerCase() === 'k') {
    if (!items.value.length) return
    event.preventDefault()
    activeIndex.value = (clampedIndex.value - 1 + items.value.length) % items.value.length
    return
  }
  if (event.key === 'Enter') {
    const target = activeItem.value
    if (!target) return
    event.preventDefault()
    void handleOpen(target)
    return
  }
  if (event.key.toLowerCase() === 'r') {
    event.preventDefault()
    void handleRefresh()
    return
  }
  if (/^[1-9]$/.test(event.key) && !event.shiftKey) {
    const target = items.value[Number(event.key) - 1]
    if (!target) return
    event.preventDefault()
    void handleOpen(target)
  }
}

onMounted(async () => {
  if (typeof window !== 'undefined') {
    window.addEventListener('blur', onWindowBlur)
    window.addEventListener('focus', onWindowFocus)
  }
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', onVisibilityChange)
  }
  if (props.initialSnapshot) {
    applySnapshot(props.initialSnapshot)
  }
  if (displayMode.value === 'picker') {
    await loadInitial()
  }
  if (unmounted) return
  if (props.onUpdated) {
    unlisten = await props.onUpdated(applySnapshot)
  }
  if (unmounted) {
    unlisten?.()
    unlisten = undefined
    return
  }
  if (props.onModeChanged) {
    unlistenMode = await props.onModeChanged(applyDisplayState)
  }
  if (unmounted) {
    unlisten?.()
    unlisten = undefined
    unlistenMode?.()
    unlistenMode = undefined
    return
  }
  lastClockSyncAt = Date.now()
  clock = setInterval(tickClock, 30_000)
  window.addEventListener('keydown', onKeydown, true)
  window.addEventListener('wao-orca-picker-focus', onPickerFocus)
  window.addEventListener('wao-orca-picker-mode', onWindowMode)
  if (displayMode.value === 'picker') {
    void nextTick(() => rootEl.value?.focus())
  }
})

onBeforeUnmount(() => {
  unmounted = true
  unlisten?.()
  unlisten = undefined
  unlistenMode?.()
  unlistenMode = undefined
  if (clock) {
    clearInterval(clock)
    clock = undefined
  }
  window.removeEventListener('keydown', onKeydown, true)
  window.removeEventListener('wao-orca-picker-focus', onPickerFocus)
  window.removeEventListener('wao-orca-picker-mode', onWindowMode)
  if (typeof window !== 'undefined') {
    window.removeEventListener('blur', onWindowBlur)
    window.removeEventListener('focus', onWindowFocus)
  }
  if (typeof document !== 'undefined') {
    document.removeEventListener('visibilitychange', onVisibilityChange)
  }
})
</script>

<template>
  <button
    v-if="displayMode === 'tip'"
    ref="rootEl"
    type="button"
    class="orca-tip"
    :class="`is-${tipKind}`"
    role="status"
    aria-live="polite"
    title="点击或按 Esc 关闭"
    @click="handleHide"
  >
    <span class="tip-icon" aria-hidden="true">
      <i :class="tipIconClass"></i>
    </span>
    <span class="tip-text">{{ tipMessage }}</span>
  </button>

  <section
    v-else
    ref="rootEl"
    class="orca-picker"
    tabindex="-1"
    aria-label="Orca 待我决定选择器"
  >
    <header class="picker-head">
      <div class="picker-title">
        <i class="ri-robot-2-line" aria-hidden="true"></i>
        <strong>Orca 待我决定</strong>
        <span class="picker-count wao-tabular">{{ items.length }}</span>
      </div>
      <div class="picker-actions">
        <button
          type="button"
          class="picker-icon-btn"
          :disabled="loading"
          :aria-busy="loading"
          aria-label="刷新列表"
          title="刷新（R）"
          @click="handleRefresh"
        >
          <i class="ri-refresh-line" aria-hidden="true"></i>
        </button>
        <button
          type="button"
          class="picker-icon-btn"
          aria-label="关闭"
          title="关闭（Esc）"
          @click="handleHide"
        >
          <i class="ri-close-line" aria-hidden="true"></i>
        </button>
      </div>
    </header>

    <p v-if="error" class="picker-error" role="alert">{{ error }}</p>

    <div v-if="items.length" class="picker-list" role="listbox" aria-label="待决定问题列表">
      <article
        v-for="(item, index) in items"
        :key="item.uid"
        role="option"
        :aria-selected="index === clampedIndex"
        class="picker-row"
        :class="{ active: index === clampedIndex }"
        @mouseenter="activeIndex = index"
        @click="handleOpen(item)"
      >
        <div class="row-top">
          <kbd v-if="index < 9" class="row-key wao-tabular">{{ index + 1 }}</kbd>
          <span v-else class="row-key muted wao-tabular">·</span>
          <span class="row-bot">{{ item.botName }}</span>
          <span v-if="itemServerName(item)" class="row-server">{{ itemServerName(item) }}</span>
          <span class="row-title">{{ plainPreview(item.title) }}</span>
          <span v-if="decisionProgressLabel(item)" class="row-progress wao-tabular">{{ decisionProgressLabel(item) }}</span>
          <span class="row-num wao-tabular">#{{ item.number }}</span>
          <span v-if="item.lastActivityAt" class="row-age">{{ relativeAge(item.lastActivityAt) }}</span>
        </div>
        <div v-if="index === clampedIndex && (previewPrompt(item) || activeDecision(item)?.replies.length)" class="row-preview">
          <p v-if="previewPrompt(item)" class="preview-text">{{ previewPrompt(item) }}</p>
          <div v-if="activeDecision(item)?.replies.length" class="preview-options">
            <span
              v-for="(opt, optIdx) in activeDecision(item)!.replies.slice(0, 4)"
              :key="opt.label"
              class="preview-chip"
              :class="{ recommended: opt.recommended }"
            >
              <strong class="wao-tabular">{{ optIdx + 1 }}</strong>
              <span>{{ opt.label }}</span>
              <em v-if="opt.recommended">推荐</em>
            </span>
          </div>
        </div>
      </article>
    </div>

    <div v-else class="picker-empty">
      <p>当前没有待决定问题</p>
    </div>

    <footer class="picker-foot">
      <span>落地 Orca 后：按 1–9 秒选快捷回复 · ⌘ ⌥ ↓ / ⌘ ⌥ ↑ 连刷下一条/上一条</span>
    </footer>
  </section>
</template>

<style scoped>
.orca-tip {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: var(--wao-space-1);
  width: 100%;
  height: 100vh;
  margin: 0;
  padding: 0 var(--wao-space-2);
  box-sizing: border-box;
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-pill);
  background: var(--wao-bg-card);
  color: var(--wao-text);
  box-shadow: var(--wao-shadow-pop);
  font-family: var(--wao-font);
  font-size: var(--wao-font-body);
  font-weight: var(--wao-weight-heading);
  line-height: var(--wao-line-heading);
  cursor: pointer;
  outline: none;
  overflow: hidden;
  appearance: none;
  animation: waoToast 0.16s ease-out;
}

.orca-tip:hover {
  background: var(--wao-bg-sub);
}

.orca-tip:focus-visible {
  border-color: var(--wao-primary);
}

.tip-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 26px;
  border: 1px solid transparent;
  border-radius: var(--wao-radius-pill);
  font-size: var(--wao-font-section);
  flex-shrink: 0;
}

.orca-tip.is-empty .tip-icon {
  border-color: var(--wao-success-line);
  background: var(--wao-success-bg);
  color: var(--wao-success-strong);
}

.orca-tip.is-offline .tip-icon {
  border-color: var(--wao-warning-line);
  background: var(--wao-warning-bg);
  color: var(--wao-warning-strong);
}

.tip-text {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

@media (prefers-reduced-motion: reduce) {
  .orca-tip {
    animation: none;
  }
}

.orca-picker {
  display: flex;
  flex-direction: column;
  height: 100vh;
  box-sizing: border-box;
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-modal);
  background: var(--wao-bg-card);
  color: var(--wao-text);
  box-shadow: var(--wao-shadow-modal);
  font-family: var(--wao-font);
  overflow: hidden;
  outline: none;
}

.picker-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--wao-space-1);
  padding: var(--wao-space-1) var(--wao-space-2);
  border-bottom: 1px solid var(--wao-line);
  background: var(--wao-bg-sub);
  flex-shrink: 0;
}

.picker-title {
  display: flex;
  align-items: center;
  gap: var(--wao-space-1);
  font-size: var(--wao-font-body);
  font-weight: var(--wao-weight-heading);
}

.picker-title i {
  color: var(--wao-primary);
}

.picker-count {
  padding: 2px var(--wao-space-1);
  border-radius: var(--wao-radius-pill);
  background: var(--wao-danger-bg);
  color: var(--wao-danger-strong);
  font-size: var(--wao-font-caption);
  font-weight: var(--wao-weight-heading);
}

.picker-actions {
  display: flex;
  align-items: center;
  gap: 4px;
}

.picker-icon-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  border: 1px solid transparent;
  border-radius: var(--wao-radius-control);
  background: transparent;
  color: var(--wao-text-2);
  cursor: pointer;
}

.picker-icon-btn:hover:not(:disabled) {
  background: var(--wao-bg-hover);
  border-color: var(--wao-line-control);
}

.picker-icon-btn:disabled {
  opacity: 0.6;
  cursor: default;
}

.picker-error {
  margin: var(--wao-space-1) var(--wao-space-2) 0;
  padding: var(--wao-space-1);
  border: 1px solid var(--wao-danger-line);
  border-radius: var(--wao-radius-control);
  background: var(--wao-danger-bg);
  color: var(--wao-danger-strong);
  font-size: var(--wao-font-caption);
}

.picker-list {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: var(--wao-space-1);
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.picker-row {
  padding: var(--wao-space-1) 12px;
  border: 1px solid transparent;
  border-radius: var(--wao-radius-control);
  cursor: pointer;
  transition: background-color 0.15s ease, border-color 0.15s ease;
}

.picker-row:hover,
.picker-row.active {
  background: var(--wao-primary-tint);
  border-color: var(--wao-primary-line);
}

.row-top {
  display: flex;
  align-items: center;
  gap: var(--wao-space-1);
  min-width: 0;
  font-size: var(--wao-font-body);
}

.row-key {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 22px;
  height: 22px;
  padding: 0 5px;
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-checkbox);
  background: var(--wao-bg-sub);
  color: var(--wao-text-2);
  font-size: var(--wao-font-caption);
  font-weight: var(--wao-weight-heading);
  flex-shrink: 0;
}

.row-key.muted {
  color: var(--wao-text-weak);
}

.row-bot {
  padding: 1px 6px;
  border-radius: var(--wao-radius-pill);
  background: var(--wao-primary-soft);
  color: var(--wao-primary-text);
  font-size: var(--wao-font-caption);
  white-space: nowrap;
  flex-shrink: 0;
}

.row-server {
  padding: 1px 6px;
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-pill);
  background: var(--wao-bg-sub);
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
  white-space: nowrap;
  flex-shrink: 0;
}

.row-progress {
  padding: 1px 6px;
  border: 1px solid var(--wao-warning-line);
  border-radius: var(--wao-radius-pill);
  background: var(--wao-warning-bg);
  color: var(--wao-warning-strong);
  font-size: var(--wao-font-caption);
  font-weight: var(--wao-weight-heading);
  white-space: nowrap;
  flex-shrink: 0;
}

.row-title {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-weight: var(--wao-weight-heading);
}

.row-num,
.row-age {
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
  white-space: nowrap;
  flex-shrink: 0;
}

.row-preview {
  margin-top: 6px;
  padding-left: 30px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.preview-text {
  margin: 0;
  color: var(--wao-text-2);
  font-size: var(--wao-font-help);
  line-height: 1.5;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

.preview-options {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.preview-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px var(--wao-space-1);
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-pill);
  background: var(--wao-bg-sub);
  color: var(--wao-text-2);
  font-size: var(--wao-font-caption);
}

.preview-chip.recommended {
  border-color: var(--wao-success-line);
  background: var(--wao-success-bg);
  color: var(--wao-success-strong);
}

.preview-chip em {
  font-style: normal;
  font-weight: var(--wao-weight-heading);
}

.picker-empty {
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--wao-text-3);
  font-size: var(--wao-font-body);
}

.picker-foot {
  padding: var(--wao-space-1) var(--wao-space-2);
  border-top: 1px solid var(--wao-line);
  background: var(--wao-bg-sub);
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
  flex-shrink: 0;
  text-align: center;
}
</style>
