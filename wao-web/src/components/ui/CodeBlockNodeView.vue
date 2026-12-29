<script setup lang="ts">
import { computed, defineAsyncComponent, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { NodeViewContent, NodeViewWrapper, type NodeViewProps } from '@tiptap/vue-3'
import {
  buildCodeLanguageOptions,
  codeLanguageLabel,
  filterCodeLanguageOptions,
  type CodeLanguageOption,
} from './codeHighlight'
import SettingsDialogShell from './SettingsDialogShell.vue'

const FileReader = defineAsyncComponent(() => import('../reader/FileReader.vue'))

const props = defineProps<NodeViewProps>()

const rootEl = ref<HTMLElement | null>(null)
const preEl = ref<HTMLElement | null>(null)
const langTriggerEl = ref<HTMLButtonElement | null>(null)
const langDropdownEl = ref<HTMLElement | null>(null)
const langSearchEl = ref<HTMLInputElement | null>(null)
const langListEl = ref<HTMLElement | null>(null)

const expanded = ref(false)
const wrap = ref(false)
const showLineNumbers = ref(false)
const collapsed = ref(false)
const copyState = ref('复制')

const langOpen = ref(false)
const langQuery = ref('')
const langActiveIndex = ref(0)
const langComposing = ref(false)
const langCanScrollDown = ref(false)
const langDropdownStyle = ref<Record<string, string>>({ left: '8px', top: '8px', visibility: 'hidden' })
const gutterLineHeights = ref<(number | null)[]>([])

const language = computed(() => String(props.node.attrs.language || ''))
const currentLanguageLabel = computed(() => codeLanguageLabel(language.value))
const allLanguages = computed(() => buildCodeLanguageOptions(language.value))
const filteredLanguages = computed(() => filterCodeLanguageOptions(allLanguages.value, langQuery.value))

const logicalLines = computed(() => {
  const raw = props.node.textContent ?? ''
  return raw ? raw.split('\n') : ['']
})
const lineCount = computed(() => logicalLines.value.length)
const collapsedSummary = computed(
  () => `${currentLanguageLabel.value} · 共 ${lineCount.value} 行 · 展开查看`,
)

watch(() => props.node.textContent, () => {
  copyState.value = '复制'
})

watch(filteredLanguages, (next) => {
  if (!next.length) {
    langActiveIndex.value = -1
    langCanScrollDown.value = false
    return
  }
  const currentIdx = next.findIndex((item) => item.value === language.value)
  langActiveIndex.value = langQuery.value.trim() ? 0 : currentIdx >= 0 ? currentIdx : 0
  void nextTick(syncLangScrollCue)
})

function syncLangScrollCue() {
  const el = langListEl.value
  if (!el) {
    langCanScrollDown.value = false
    return
  }
  langCanScrollDown.value = el.scrollTop + el.clientHeight < el.scrollHeight - 2
}

function toggleWrap() {
  wrap.value = !wrap.value
  if (collapsed.value) collapsed.value = false
}

function toggleLineNumbers() {
  showLineNumbers.value = !showLineNumbers.value
  if (collapsed.value) collapsed.value = false
}

function updateLangDropdownPosition() {
  const trigger = langTriggerEl.value
  const panel = langDropdownEl.value
  if (!langOpen.value || !trigger || !panel) return
  const rect = trigger.getBoundingClientRect()
  const panelRect = panel.getBoundingClientRect()
  const width = panelRect.width || 228
  const height = panelRect.height || 260
  const edge = 8
  const spaceBelow = window.innerHeight - rect.bottom - edge
  const spaceAbove = rect.top - edge
  const placeAbove = spaceBelow < height + 6 && spaceAbove > spaceBelow
  const top = placeAbove
    ? Math.max(edge, rect.top - height - 6)
    : Math.max(edge, Math.min(rect.bottom + 6, window.innerHeight - height - edge))

  // 水平范围夹紧至「编辑器容器 ∩ 视口」，避免窄容器或滚动区溢出与跨栏压盖。
  let minLeft = edge
  let maxRight = window.innerWidth - edge
  const container = trigger.closest('.md, .wao-code-block')
  const bounds = container?.getBoundingClientRect()
  if (bounds && bounds.width > 0) {
    const bLeft = Math.max(edge, bounds.left + edge)
    const bRight = Math.min(window.innerWidth - edge, bounds.right - edge)
    if (bRight - bLeft >= width) {
      minLeft = bLeft
      maxRight = bRight
    } else if (bRight > bLeft) {
      minLeft = Math.max(edge, Math.min(bLeft, window.innerWidth - edge - width))
      maxRight = Math.min(window.innerWidth - edge, minLeft + width)
    }
  }
  const maxLeft = Math.max(minLeft, maxRight - width)
  const left = Math.max(minLeft, Math.min(rect.left, maxLeft))
  langDropdownStyle.value = {
    left: `${Math.round(left)}px`,
    top: `${Math.round(top)}px`,
    visibility: 'visible',
  }
}

async function openLangDropdown() {
  if (!props.editor.isEditable) return
  langQuery.value = ''
  const idx = allLanguages.value.findIndex((item) => item.value === language.value)
  langActiveIndex.value = idx >= 0 ? idx : 0
  langDropdownStyle.value = { ...langDropdownStyle.value, visibility: 'hidden' }
  langOpen.value = true
  await nextTick()
  updateLangDropdownPosition()
  langSearchEl.value?.focus()
  scrollActiveLangIntoView()
  syncLangScrollCue()
}

function closeLangDropdown(restoreFocus = false) {
  if (!langOpen.value) return
  langOpen.value = false
  langComposing.value = false
  if (restoreFocus) {
    void nextTick(() => langTriggerEl.value?.focus({ preventScroll: true }))
  }
}

function toggleLangDropdown() {
  if (langOpen.value) closeLangDropdown(true)
  else void openLangDropdown()
}

function selectLanguage(option: CodeLanguageOption) {
  props.updateAttributes({ language: option.value || null })
  closeLangDropdown(true)
}

function scrollActiveLangIntoView() {
  const active = langDropdownEl.value?.querySelector<HTMLElement>('.code-lang-option.is-highlighted')
  active?.scrollIntoView?.({ block: 'nearest' })
}

function onLangCompositionEnd() {
  langComposing.value = false
}

function onLangKeydown(event: KeyboardEvent) {
  if (event.isComposing || event.keyCode === 229 || langComposing.value) return
  if (event.key === 'Escape') {
    event.preventDefault()
    event.stopPropagation()
    closeLangDropdown(true)
    return
  }
  const items = filteredLanguages.value
  if (!items.length) return
  if (event.key === 'ArrowDown') {
    event.preventDefault()
    langActiveIndex.value = (langActiveIndex.value + 1 + items.length) % items.length
    void nextTick(scrollActiveLangIntoView)
  } else if (event.key === 'ArrowUp') {
    event.preventDefault()
    langActiveIndex.value = (langActiveIndex.value - 1 + items.length) % items.length
    void nextTick(scrollActiveLangIntoView)
  } else if (event.key === 'Home') {
    event.preventDefault()
    langActiveIndex.value = 0
    void nextTick(scrollActiveLangIntoView)
  } else if (event.key === 'End') {
    event.preventDefault()
    langActiveIndex.value = items.length - 1
    void nextTick(scrollActiveLangIntoView)
  } else if (event.key === 'Enter') {
    event.preventDefault()
    const picked = items[langActiveIndex.value] ?? items[0]
    if (picked) selectLanguage(picked)
  }
}

function onOutsidePointerDown(event: PointerEvent) {
  if (!langOpen.value) return
  const target = event.target as Node | null
  if (target && (langDropdownEl.value?.contains(target) || langTriggerEl.value?.contains(target))) return
  closeLangDropdown(false)
}

/**
 * 纯视觉行号高度同步：关闭自动换行时每行严格等高；开启自动换行时使用同宽同字体离线镜像
 * 测量各逻辑行实际折行高度，确保长代码行号与代码首行 1:1 严格对齐、绝不漂移。
 */
function measureGutterHeights() {
  const lines = logicalLines.value
  if (!showLineNumbers.value || collapsed.value) {
    gutterLineHeights.value = []
    return
  }
  if (!wrap.value || typeof document === 'undefined') {
    gutterLineHeights.value = lines.map(() => null)
    return
  }
  const pre = preEl.value
  const code = pre?.querySelector('code')
  if (!pre || !code) {
    gutterLineHeights.value = lines.map(() => null)
    return
  }
  const codeWidth = code.clientWidth
  if (codeWidth <= 0) {
    gutterLineHeights.value = lines.map(() => null)
    return
  }
  const cs = getComputedStyle(code)
  const mirror = document.createElement('div')
  mirror.setAttribute('aria-hidden', 'true')
  mirror.style.position = 'fixed'
  mirror.style.top = '-99999px'
  mirror.style.left = '-99999px'
  mirror.style.visibility = 'hidden'
  mirror.style.pointerEvents = 'none'
  mirror.style.boxSizing = 'border-box'
  mirror.style.width = `${codeWidth}px`
  mirror.style.fontFamily = cs.fontFamily
  mirror.style.fontSize = cs.fontSize
  mirror.style.lineHeight = cs.lineHeight
  mirror.style.letterSpacing = cs.letterSpacing
  mirror.style.tabSize = cs.tabSize || '2'
  mirror.style.whiteSpace = 'pre-wrap'
  mirror.style.overflowWrap = 'anywhere'
  mirror.style.wordBreak = cs.wordBreak
  const rowEls: HTMLDivElement[] = []
  for (const line of lines) {
    const row = document.createElement('div')
    row.textContent = line.length ? line : '\u200b'
    mirror.appendChild(row)
    rowEls.push(row)
  }
  document.body.appendChild(mirror)
  try {
    const heights = rowEls.map((row) => {
      const h = row.getBoundingClientRect().height
      return h > 0 ? h : null
    })
    gutterLineHeights.value = heights
  } finally {
    mirror.remove()
  }
}

let resizeObserver: ResizeObserver | null = null
let measureRaf = 0
function scheduleMeasureGutter() {
  if (typeof window === 'undefined') return
  cancelAnimationFrame(measureRaf)
  measureRaf = requestAnimationFrame(() => measureGutterHeights())
}

watch(
  [() => props.node.textContent, wrap, showLineNumbers, collapsed],
  () => {
    if (!showLineNumbers.value || collapsed.value) {
      gutterLineHeights.value = []
      return
    }
    if (!wrap.value) {
      gutterLineHeights.value = logicalLines.value.map(() => null)
      return
    }
    if (gutterLineHeights.value.length !== logicalLines.value.length) {
      gutterLineHeights.value = logicalLines.value.map(() => null)
    }
    void nextTick(scheduleMeasureGutter)
  },
  { immediate: true },
)

async function copy() {
  try {
    // 严格只复制代码节点原始正文，绝不包含任何视觉行号。
    await navigator.clipboard.writeText(props.node.textContent)
    copyState.value = '已复制'
  } catch {
    copyState.value = '复制失败，请重试'
  }
}

onMounted(() => {
  window.addEventListener('pointerdown', onOutsidePointerDown, true)
  window.addEventListener('resize', updateLangDropdownPosition)
  window.addEventListener('scroll', updateLangDropdownPosition, true)
  if (typeof ResizeObserver !== 'undefined' && preEl.value) {
    resizeObserver = new ResizeObserver(() => {
      if (showLineNumbers.value && wrap.value && !collapsed.value) {
        scheduleMeasureGutter()
      }
    })
    resizeObserver.observe(preEl.value)
  }
})

onBeforeUnmount(() => {
  cancelAnimationFrame(measureRaf)
  resizeObserver?.disconnect()
  window.removeEventListener('pointerdown', onOutsidePointerDown, true)
  window.removeEventListener('resize', updateLangDropdownPosition)
  window.removeEventListener('scroll', updateLangDropdownPosition, true)
})
</script>

<template>
  <NodeViewWrapper
    ref="rootEl"
    class="wao-code-block"
    :class="{ 'code-wrap': wrap, 'has-line-numbers': showLineNumbers, 'is-collapsed': collapsed }"
  >
    <div class="code-block-head" contenteditable="false">
      <div class="code-lang-slot">
        <button
          v-if="editor.isEditable"
          ref="langTriggerEl"
          type="button"
          class="code-lang-trigger"
          aria-label="代码语言"
          aria-haspopup="listbox"
          :aria-expanded="langOpen"
          title="切换代码语言"
          @click.stop="toggleLangDropdown"
        >
          <span class="code-lang-label">{{ currentLanguageLabel }}</span>
          <i class="ri-arrow-down-s-line" aria-hidden="true" />
        </button>
        <span v-else class="code-lang-readonly">{{ currentLanguageLabel }}</span>
      </div>

      <div class="code-block-actions">
        <button
          type="button"
          class="code-action-btn"
          :aria-pressed="wrap"
          aria-label="自动换行"
          title="自动换行"
          @click="toggleWrap"
        >
          自动换行
        </button>
        <button
          type="button"
          class="code-action-btn"
          :aria-pressed="showLineNumbers"
          aria-label="显示行号"
          title="切换纯视觉行号（复制不含行号）"
          @click="toggleLineNumbers"
        >
          行号
        </button>
        <button
          type="button"
          class="code-action-btn"
          :aria-expanded="!collapsed"
          :aria-label="collapsed ? '展开代码块' : '折叠代码块'"
          :title="collapsed ? '展开代码块' : '折叠为单行摘要'"
          @click="collapsed = !collapsed"
        >
          {{ collapsed ? '展开' : '折叠' }}
        </button>
        <button
          type="button"
          class="code-action-btn"
          aria-label="全屏阅读和搜索"
          title="全屏阅读和搜索"
          @click="expanded = true"
        >
          阅读
        </button>
        <button
          type="button"
          class="code-action-btn"
          aria-label="复制代码"
          aria-live="polite"
          @click="copy"
        >
          {{ copyState }}
        </button>
      </div>
    </div>

    <button
      v-if="collapsed"
      type="button"
      class="code-collapsed-bar"
      contenteditable="false"
      :aria-label="`展开 ${currentLanguageLabel} 代码块，共 ${lineCount} 行`"
      @click="collapsed = false"
    >
      <i class="ri-code-s-slash-line" aria-hidden="true" />
      <span class="code-collapsed-text">{{ collapsedSummary }}</span>
      <i class="ri-arrow-down-s-line code-collapsed-chevron" aria-hidden="true" />
    </button>

    <div v-show="!collapsed" class="code-block-body">
      <div
        v-if="showLineNumbers"
        class="code-line-gutter"
        contenteditable="false"
        aria-hidden="true"
      >
        <span
          v-for="(h, idx) in gutterLineHeights"
          :key="idx"
          class="code-line-number"
          :style="h ? { height: `${h}px` } : undefined"
        >
          {{ idx + 1 }}
        </span>
      </div>
      <pre ref="preEl" class="code-block-pre" spellcheck="false"><NodeViewContent as="code" :style="{ whiteSpace: wrap ? 'pre-wrap' : 'pre' }" /></pre>
    </div>

    <Teleport to="body">
      <div
        v-if="langOpen && editor.isEditable"
        ref="langDropdownEl"
        class="code-lang-dropdown"
        :style="langDropdownStyle"
        role="dialog"
        aria-label="选择代码语言"
        @click.stop
      >
        <div class="code-lang-search-wrap">
          <i class="ri-search-line" aria-hidden="true" />
          <input
            ref="langSearchEl"
            v-model="langQuery"
            type="text"
            class="code-lang-search"
            aria-label="搜索代码语言"
            placeholder="搜索 ts / sql / sh / py…"
            @compositionstart="langComposing = true"
            @compositionend="onLangCompositionEnd"
            @keydown="onLangKeydown"
          />
        </div>
        <div class="code-lang-list-wrap" :class="{ 'has-more-below': langCanScrollDown }">
          <div
            ref="langListEl"
            class="code-lang-list"
            role="listbox"
            aria-label="代码语言选项"
            @scroll.passive="syncLangScrollCue"
          >
            <button
              v-for="(item, idx) in filteredLanguages"
              :key="item.value || '__auto__'"
              type="button"
              role="option"
              class="code-lang-option"
              :class="{
                'is-highlighted': idx === langActiveIndex,
                'is-selected': item.value === language,
              }"
              :aria-selected="item.value === language"
              @mouseenter="langActiveIndex = idx"
              @mousedown.prevent
              @click="selectLanguage(item)"
            >
              <span class="code-lang-option-name">{{ item.label }}</span>
              <span v-if="item.value" class="code-lang-option-id">{{ item.value }}</span>
              <i v-if="item.value === language" class="ri-check-line code-lang-check" aria-hidden="true" />
            </button>
            <div v-if="!filteredLanguages.length" class="code-lang-empty">没有匹配的语言</div>
          </div>
        </div>
      </div>
    </Teleport>

    <SettingsDialogShell v-if="expanded" title="代码块" appearance="compact" icon="ri-code-line" @close="expanded = false">
      <FileReader :name="'代码块.' + (language || 'txt')" :text="node.textContent" />
    </SettingsDialogShell>
  </NodeViewWrapper>
</template>

<style scoped>
.wao-code-block {
  margin: var(--wao-space-2) 0;
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-sub);
  color: var(--wao-text);
  overflow: hidden;
}

.code-block-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--wao-space-1);
  padding: 6px var(--wao-space-1);
  border-bottom: 1px solid var(--wao-line);
  font-family: var(--wao-font);
  font-size: var(--wao-font-caption);
  line-height: 1.5;
}

.code-lang-slot {
  min-width: 0;
  max-width: 100%;
  display: inline-flex;
  align-items: center;
}

.code-lang-trigger {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  min-height: 28px;
  max-width: 100%;
  padding: 2px 8px;
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-card);
  color: var(--wao-text);
  font: inherit;
  font-weight: 500;
  cursor: pointer;
  transition: background-color 0.12s ease, border-color 0.12s ease, color 0.12s ease;
}

.code-lang-trigger:hover {
  background: var(--wao-bg-hover);
  border-color: var(--wao-line-strong);
}

.code-lang-trigger[aria-expanded='true'] {
  background: var(--wao-primary-soft);
  border-color: var(--wao-primary-line);
  color: var(--wao-primary-text);
}

.code-lang-label {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.code-lang-readonly {
  padding: 2px 6px;
  color: var(--wao-text-2);
  font-weight: 500;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.code-block-actions {
  display: flex;
  flex-wrap: wrap;
  flex-shrink: 0;
  gap: 4px;
}

.code-action-btn {
  font: inherit;
  color: var(--wao-text-2);
  background: transparent;
  border: 1px solid transparent;
  border-radius: var(--wao-radius-control);
  min-height: 28px;
  padding: 2px 8px;
  cursor: pointer;
  white-space: nowrap;
  transition: background-color 0.12s ease, color 0.12s ease, border-color 0.12s ease;
}

.code-action-btn:hover,
.code-action-btn[aria-pressed='true'] {
  color: var(--wao-primary-text);
  background: var(--wao-primary-soft);
}

.code-action-btn[aria-pressed='true'] {
  border-color: var(--wao-primary-line);
}

.code-block-head :focus-visible {
  outline: 2px solid var(--wao-primary);
  outline-offset: 1px;
}

.code-collapsed-bar {
  display: flex;
  align-items: center;
  gap: var(--wao-space-1);
  width: 100%;
  padding: 10px var(--wao-space-2);
  border: 0;
  background: var(--wao-code-collapsed-bg);
  color: var(--wao-text-2);
  font-family: var(--wao-font);
  font-size: var(--wao-font-help);
  text-align: left;
  cursor: pointer;
  transition: background-color 0.12s ease, color 0.12s ease;
}

.code-collapsed-bar:hover {
  background: var(--wao-bg-hover);
  color: var(--wao-primary-text);
}

.code-collapsed-bar:focus-visible {
  outline: 2px solid var(--wao-primary);
  outline-offset: -2px;
}

.code-collapsed-text {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.code-collapsed-chevron {
  flex: none;
  color: var(--wao-text-3);
}

.code-block-body {
  display: flex;
  align-items: stretch;
  min-width: 0;
}

.code-line-gutter {
  flex: none;
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  padding: var(--wao-space-2) 10px var(--wao-space-2) 12px;
  border-right: 1px solid var(--wao-line);
  background: var(--wao-code-gutter-bg);
  color: var(--wao-code-gutter-text);
  font-family: var(--wao-font-mono);
  font-size: var(--wao-font-body);
  line-height: 1.7;
  font-variant-numeric: tabular-nums;
  user-select: none;
  pointer-events: none;
}

.code-line-number {
  display: block;
  min-width: 1.6em;
  text-align: right;
  box-sizing: border-box;
}

.wao-code-block pre {
  flex: 1;
  min-width: 0;
  margin: 0;
  padding: var(--wao-space-2);
  border: 0;
  border-radius: 0;
  overflow-x: auto;
  background: transparent;
}

.wao-code-block pre code {
  display: block;
  font-family: var(--wao-font-mono);
  font-size: var(--wao-font-body);
  line-height: 1.7;
  white-space: pre;
  color: var(--wao-text);
  background: transparent;
  padding: 0;
  tab-size: 2;
}

.wao-code-block.code-wrap pre code {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.code-lang-dropdown {
  position: fixed;
  z-index: var(--wao-z-popover);
  width: 228px;
  max-width: calc(100vw - 16px);
  box-sizing: border-box;
  padding: 6px;
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-card);
  background: var(--wao-bg-card);
  color: var(--wao-text);
  box-shadow: var(--wao-shadow-pop);
  font-family: var(--wao-font);
  font-size: var(--wao-font-help);
}

.code-lang-search-wrap {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 0 8px;
  margin-bottom: 6px;
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-sub);
  color: var(--wao-text-3);
}

.code-lang-search-wrap:focus-within {
  border-color: var(--wao-primary);
  box-shadow: var(--wao-focus-ring);
}

.code-lang-search {
  flex: 1;
  min-width: 0;
  height: 30px;
  border: 0;
  background: transparent;
  color: var(--wao-text);
  font-family: var(--wao-font);
  font-size: var(--wao-font-help);
}

.code-lang-search:focus {
  outline: none;
}

.code-lang-list-wrap {
  position: relative;
}

.code-lang-list-wrap.has-more-below::after {
  content: '';
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  height: 16px;
  pointer-events: none;
  background: var(--wao-code-dropdown-fade);
}

.code-lang-list {
  /* 严格 6 整行步进高度（6 × 30px + 5 × 2px = 190px），首屏顶底零半行裁切 */
  max-height: 190px;
  padding: 0;
  box-sizing: border-box;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.code-lang-option {
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  flex: 0 0 30px;
  height: 30px;
  box-sizing: border-box;
  padding: 0 8px;
  border: 0;
  border-radius: var(--wao-radius-control-inner);
  background: transparent;
  color: var(--wao-text);
  font-family: var(--wao-font);
  font-size: var(--wao-font-help);
  text-align: left;
  cursor: pointer;
}

.code-lang-option.is-highlighted,
.code-lang-option:hover {
  background: var(--wao-bg-hover);
}

.code-lang-option.is-selected {
  background: var(--wao-primary-soft);
  color: var(--wao-primary-text);
  font-weight: var(--wao-weight-heading);
}

.code-lang-option-name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.code-lang-option-id {
  flex: none;
  color: var(--wao-text-3);
  font-family: var(--wao-font-mono);
  font-size: var(--wao-font-caption);
}

.code-lang-check {
  flex: none;
  color: var(--wao-primary-text);
}

.code-lang-empty {
  padding: 12px 8px;
  text-align: center;
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
}

@media (pointer: coarse) {
  .code-lang-trigger,
  .code-action-btn {
    min-height: 44px;
  }
}
</style>
