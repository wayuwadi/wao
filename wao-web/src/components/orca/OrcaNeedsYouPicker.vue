<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
import type { OrcaNeedsYouItem, OrcaNeedsYouSnapshot } from '@/utils/desktopHost'

const props = defineProps<{
  getSnapshot: () => Promise<OrcaNeedsYouSnapshot>
  refresh: () => Promise<OrcaNeedsYouSnapshot>
  openItem: (botId: string, botItem: number) => Promise<unknown>
  hide: () => Promise<unknown>
  onUpdated?: (handler: (snapshot: OrcaNeedsYouSnapshot) => void) => Promise<() => void>
}>()

const rootEl = ref<HTMLElement>()
const snapshot = ref<OrcaNeedsYouSnapshot | null>(null)
const loading = ref(false)
const error = ref('')
const activeIndex = ref(0)
const now = ref(Date.now())
let unlisten: (() => void) | undefined
let clock: ReturnType<typeof setInterval> | undefined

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

function previewPrompt(item: OrcaNeedsYouItem) {
  return item.decisions[0]?.question || item.questionGist || item.questionText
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

function onPickerFocus() {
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
  await loadInitial()
  if (props.onUpdated) {
    unlisten = await props.onUpdated(applySnapshot)
  }
  clock = setInterval(() => {
    now.value = Date.now()
  }, 30_000)
  window.addEventListener('keydown', onKeydown, true)
  window.addEventListener('wao-orca-picker-focus', onPickerFocus)
  void nextTick(() => rootEl.value?.focus())
})

onBeforeUnmount(() => {
  unlisten?.()
  if (clock) clearInterval(clock)
  window.removeEventListener('keydown', onKeydown, true)
  window.removeEventListener('wao-orca-picker-focus', onPickerFocus)
})
</script>

<template>
  <section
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
          <span class="row-title">{{ item.title }}</span>
          <span class="row-num wao-tabular">#{{ item.number }}</span>
          <span v-if="item.lastActivityAt" class="row-age">{{ relativeAge(item.lastActivityAt) }}</span>
        </div>
        <div v-if="index === clampedIndex && (previewPrompt(item) || item.decisions[0]?.replies.length)" class="row-preview">
          <p v-if="previewPrompt(item)" class="preview-text">{{ previewPrompt(item) }}</p>
          <div v-if="item.decisions[0]?.replies.length" class="preview-options">
            <span
              v-for="(opt, optIdx) in item.decisions[0].replies.slice(0, 4)"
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
