<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
import { countNodeDescendants } from '@/utils/mindmap/layout'
import {
  createImeGuardState,
  isImeProtected,
  markCompositionEnd,
  markCompositionStart,
} from '@/utils/mindmap/keyboard'
import {
  getBranchPalette,
  MINDMAP_ROOT_PALETTE,
  type MindMapDocumentV2,
  type MindMapNodeData,
} from '@/utils/mindmap/types'

interface FlatOutlineRow {
  id: string
  text: string
  depth: number
  branchColor: string
  hasChildren: boolean
  collapsed: boolean
  hiddenCount: number
}

const props = defineProps<{
  doc: MindMapDocumentV2
  selectedNodeId: string | null
}>()

const emit = defineEmits<{
  close: []
  select: [nodeId: string]
  rename: [nodeId: string, text: string]
  'toggle-collapse': [nodeId: string]
  'paste-markdown': [text: string]
  'copy-markdown': []
}>()

const editingId = ref<string | null>(null)
const draftText = ref('')
const editInput = ref<HTMLInputElement | null>(null)
const searchQuery = ref('')
const showPasteBox = ref(false)
const pasteText = ref('')
const pasteInput = ref<HTMLTextAreaElement | null>(null)
const imeGuard = createImeGuardState()

const allRows = computed<FlatOutlineRow[]>(() => {
  const result: FlatOutlineRow[] = []
  const walk = (node: MindMapNodeData, depth: number, branchIndex: number) => {
    const color =
      depth === 0
        ? MINDMAP_ROOT_PALETTE[props.doc.colorMode].stroke
        : getBranchPalette(props.doc.colorMode, branchIndex).stroke
    const hasChildren = node.children.length > 0
    const collapsed = Boolean(node.collapsed)
    result.push({
      id: node.id,
      text: node.text,
      depth,
      branchColor: color,
      hasChildren,
      collapsed,
      hiddenCount: collapsed ? countNodeDescendants(node) : 0,
    })
    if (!collapsed) {
      node.children.forEach((child, idx) => {
        walk(child, depth + 1, depth === 0 ? idx : branchIndex)
      })
    }
  }
  walk(props.doc.root, 0, 0)
  return result
})

const rows = computed<FlatOutlineRow[]>(() => {
  const q = searchQuery.value.trim().toLowerCase()
  if (!q) return allRows.value
  return allRows.value.filter((row) => row.text.toLowerCase().includes(q))
})

function startInlineEdit(row: FlatOutlineRow) {
  editingId.value = row.id
  draftText.value = row.text
  void nextTick(() => {
    const input = Array.isArray(editInput.value) ? editInput.value[0] : editInput.value
    input?.focus()
    input?.select()
  })
}

function commitInlineEdit(nodeId: string) {
  if (editingId.value !== nodeId) return
  const next = draftText.value
  editingId.value = null
  emit('rename', nodeId, next)
}

function cancelInlineEdit() {
  editingId.value = null
}

function onEditKeyDown(event: KeyboardEvent, nodeId: string) {
  if (
    isImeProtected(
      { key: event.key, keyCode: event.keyCode, isComposing: event.isComposing, now: performance.now() },
      imeGuard,
    )
  ) {
    return
  }
  if (event.key === 'Enter') {
    event.preventDefault()
    event.stopPropagation()
    commitInlineEdit(nodeId)
  } else if (event.key === 'Escape') {
    event.preventDefault()
    event.stopPropagation()
    cancelInlineEdit()
  }
}

function onCompositionStart() {
  markCompositionStart(imeGuard)
}

function onCompositionEnd() {
  markCompositionEnd(imeGuard, performance.now())
}

function applyPasteBox() {
  const value = pasteText.value.trim()
  if (!value) return
  emit('paste-markdown', value)
  pasteText.value = ''
  showPasteBox.value = false
}

function onPasteKeyDown(event: KeyboardEvent) {
  if (event.isComposing) return
  if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
    event.preventDefault()
    event.stopPropagation()
    applyPasteBox()
  } else if (event.key === 'Escape') {
    event.preventDefault()
    event.stopPropagation()
    showPasteBox.value = false
  }
}

async function handlePasteButton() {
  try {
    if (navigator.clipboard?.readText) {
      const clip = await navigator.clipboard.readText()
      if (clip.trim()) {
        emit('paste-markdown', clip)
        return
      }
    }
  } catch {
    // Fallback to inline paste panel when clipboard read permission is denied
  }
  showPasteBox.value = !showPasteBox.value
  if (showPasteBox.value) {
    void nextTick(() => pasteInput.value?.focus())
  }
}

function handleEscape(event: KeyboardEvent) {
  if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing) return
  if (editingId.value) {
    event.preventDefault()
    cancelInlineEdit()
    return
  }
  if (showPasteBox.value) {
    event.preventDefault()
    showPasteBox.value = false
    return
  }
  event.preventDefault()
  emit('close')
}

function onDrawerKeyDown(event: KeyboardEvent) {
  event.stopPropagation()
  if (event.key === 'Escape') handleEscape(event)
}

onMounted(() => {
  window.addEventListener('keydown', handleEscape)
})

onBeforeUnmount(() => {
  window.removeEventListener('keydown', handleEscape)
})
</script>

<template>
  <aside
    class="mm-outline-drawer"
    role="region"
    aria-label="思维导图大纲"
    @keydown="onDrawerKeyDown"
    @pointerdown.stop
  >
    <header class="mm-outline-header">
      <div class="mm-outline-title">
        <i class="ri-list-check-2" aria-hidden="true" />
        <span>大纲</span>
      </div>
      <button
        type="button"
        class="mm-outline-icon-btn"
        aria-label="关闭大纲"
        title="关闭大纲 (Esc)"
        @click="emit('close')"
      >
        <i class="ri-close-line" aria-hidden="true" />
      </button>
    </header>

    <div class="mm-outline-search">
      <i class="ri-search-line" aria-hidden="true" />
      <input
        v-model="searchQuery"
        type="search"
        class="mm-outline-search-input"
        placeholder="筛选节点…"
        aria-label="筛选节点"
      />
      <button
        v-if="searchQuery"
        type="button"
        class="mm-outline-clear-btn"
        aria-label="清空筛选"
        @click="searchQuery = ''"
      >
        <i class="ri-close-circle-line" aria-hidden="true" />
      </button>
    </div>

    <div class="mm-outline-list" role="tree" aria-label="导图节点树">
      <div
        v-for="row in rows"
        :key="row.id"
        class="mm-outline-row"
        :class="{ selected: selectedNodeId === row.id, root: row.depth === 0 }"
        :style="{ paddingLeft: `${8 + row.depth * 14}px` }"
        role="treeitem"
        :aria-selected="selectedNodeId === row.id"
        :aria-expanded="row.hasChildren ? !row.collapsed : undefined"
        @click="emit('select', row.id)"
        @dblclick.stop="startInlineEdit(row)"
      >
        <button
          v-if="row.depth > 0 && row.hasChildren"
          type="button"
          class="mm-outline-caret"
          :aria-label="row.collapsed ? '展开分支' : '折叠分支'"
          @click.stop="emit('toggle-collapse', row.id)"
        >
          <i :class="row.collapsed ? 'ri-arrow-right-s-line' : 'ri-arrow-down-s-line'" aria-hidden="true" />
        </button>
        <span v-else class="mm-outline-caret-spacer" aria-hidden="true" />

        <span
          class="mm-outline-dot"
          :style="{ backgroundColor: row.branchColor }"
          aria-hidden="true"
        />

        <input
          v-if="editingId === row.id"
          ref="editInput"
          v-model="draftText"
          type="text"
          class="mm-outline-input"
          placeholder="输入主题…"
          @click.stop
          @compositionstart="onCompositionStart"
          @compositionend="onCompositionEnd"
          @keydown="onEditKeyDown($event, row.id)"
          @blur="commitInlineEdit(row.id)"
        />
        <template v-else>
          <span class="mm-outline-label" :class="{ placeholder: !row.text.trim() }">
            {{ row.text.trim() || '输入主题…' }}
          </span>
          <span v-if="row.collapsed && row.hiddenCount > 0" class="mm-outline-badge">
            {{ row.hiddenCount }}
          </span>
          <button
            type="button"
            class="mm-outline-edit-trigger"
            aria-label="原地改字"
            title="原地改字"
            @click.stop="startInlineEdit(row)"
          >
            <i class="ri-pencil-line" aria-hidden="true" />
          </button>
        </template>
      </div>
      <p v-if="searchQuery.trim() && !rows.length" class="mm-outline-empty">无匹配节点</p>
    </div>

    <div v-if="showPasteBox" class="mm-outline-paste-panel">
      <textarea
        ref="pasteInput"
        v-model="pasteText"
        class="mm-outline-paste-input"
        rows="4"
        placeholder="粘贴 Markdown 标题或缩进列表，例如：&#10;- 一级分支&#10;  - 子主题"
        @keydown="onPasteKeyDown"
      />
      <div class="mm-outline-paste-actions">
        <button type="button" class="mm-outline-action-btn" @click="showPasteBox = false">取消</button>
        <button type="button" class="mm-outline-action-btn primary" @click="applyPasteBox">插入到当前节点</button>
      </div>
    </div>

    <footer class="mm-outline-footer">
      <button
        type="button"
        class="mm-outline-action-btn"
        title="从剪贴板或文本框粘贴 Markdown 生成子树"
        @click="handlePasteButton"
      >
        <i class="ri-clipboard-line" aria-hidden="true" />
        <span>粘贴 MD</span>
      </button>
      <button
        type="button"
        class="mm-outline-action-btn"
        title="复制当前分支为 Markdown 缩进清单"
        @click="emit('copy-markdown')"
      >
        <i class="ri-file-copy-line" aria-hidden="true" />
        <span>复制 MD</span>
      </button>
    </footer>
  </aside>
</template>

<style scoped>
.mm-outline-drawer {
  position: absolute;
  top: 64px;
  right: var(--wao-space-2);
  bottom: 64px;
  width: 264px;
  max-width: calc(100% - 32px);
  z-index: var(--wao-z-sticky);
  display: flex;
  flex-direction: column;
  background: var(--wao-bg-card);
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-card);
  box-shadow: var(--wao-shadow-pop);
  color: var(--wao-text);
  overflow: hidden;
}

.mm-outline-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 8px 10px 8px 12px;
  border-bottom: 1px solid var(--wao-divider);
}

.mm-outline-title {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: var(--wao-font-help);
  font-weight: var(--wao-weight-heading);
  color: var(--wao-text);
}

.mm-outline-title i {
  color: var(--wao-text-2);
  font-size: var(--wao-font-body);
}

.mm-outline-icon-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 26px;
  border: 0;
  border-radius: var(--wao-radius-control);
  background: transparent;
  color: var(--wao-text-2);
  cursor: pointer;
}

.mm-outline-icon-btn:hover {
  background: var(--wao-bg-hover);
  color: var(--wao-text);
}

.mm-outline-icon-btn:focus-visible {
  outline: 2px solid var(--wao-primary);
  outline-offset: 1px;
}

.mm-outline-search {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 6px 10px;
  border-bottom: 1px solid var(--wao-divider);
  color: var(--wao-text-3);
}

.mm-outline-search-input {
  flex: 1;
  min-width: 0;
  border: 0;
  background: transparent;
  color: var(--wao-text);
  font-family: var(--wao-font);
  font-size: var(--wao-font-caption);
  outline: none;
}

.mm-outline-search-input::placeholder {
  color: var(--wao-text-3);
}

.mm-outline-clear-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 0;
  padding: 0;
  background: transparent;
  color: var(--wao-text-3);
  cursor: pointer;
}

.mm-outline-clear-btn:hover {
  color: var(--wao-text);
}

.mm-outline-list {
  flex: 1;
  overflow-y: auto;
  padding: var(--wao-space-1);
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.mm-outline-row {
  display: flex;
  align-items: center;
  gap: 5px;
  min-height: 30px;
  padding-right: 6px;
  border-radius: var(--wao-radius-control);
  font-size: var(--wao-font-help);
  color: var(--wao-text-2);
  cursor: pointer;
}

.mm-outline-row:hover {
  background: var(--wao-bg-hover);
  color: var(--wao-text);
}

.mm-outline-row.selected {
  background: var(--wao-bg-hover-2);
  color: var(--wao-text);
  font-weight: var(--wao-weight-heading);
}

.mm-outline-row.root {
  font-weight: var(--wao-weight-heading);
}

.mm-outline-caret,
.mm-outline-caret-spacer {
  width: 16px;
  height: 16px;
  flex-shrink: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

.mm-outline-caret {
  border: 0;
  padding: 0;
  background: transparent;
  color: var(--wao-text-2);
  border-radius: var(--wao-radius-checkbox);
  cursor: pointer;
}

.mm-outline-caret:hover {
  background: var(--wao-bg-hover-2);
  color: var(--wao-text);
}

.mm-outline-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  flex-shrink: 0;
}

.mm-outline-label {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.mm-outline-label.placeholder {
  color: var(--wao-text-weak);
  font-style: italic;
}

.mm-outline-badge {
  flex-shrink: 0;
  padding: 0 6px;
  border-radius: var(--wao-radius-pill);
  background: var(--wao-bg-sub-2);
  border: 1px solid var(--wao-line);
  color: var(--wao-text-2);
  font-size: var(--wao-font-caption);
  line-height: 1.5;
}

.mm-outline-edit-trigger {
  opacity: 0;
  flex-shrink: 0;
  width: 22px;
  height: 22px;
  border: 0;
  border-radius: var(--wao-radius-checkbox);
  background: transparent;
  color: var(--wao-text-2);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
}

.mm-outline-row:hover .mm-outline-edit-trigger,
.mm-outline-row.selected .mm-outline-edit-trigger,
.mm-outline-edit-trigger:focus-visible {
  opacity: 1;
}

.mm-outline-edit-trigger:hover {
  background: var(--wao-bg-hover-2);
  color: var(--wao-text);
}

.mm-outline-input {
  flex: 1;
  min-width: 0;
  height: 24px;
  padding: 0 6px;
  border: 1px solid var(--wao-primary);
  border-radius: var(--wao-radius-checkbox);
  background: var(--wao-bg-input);
  color: var(--wao-text);
  font-family: var(--wao-font);
  font-size: var(--wao-font-help);
  outline: none;
  box-shadow: var(--wao-focus-ring);
}

.mm-outline-empty {
  margin: 16px 8px;
  text-align: center;
  font-size: var(--wao-font-caption);
  color: var(--wao-text-3);
}

.mm-outline-paste-panel {
  padding: var(--wao-space-1);
  border-top: 1px solid var(--wao-divider);
  display: flex;
  flex-direction: column;
  gap: 6px;
  background: var(--wao-bg-sub);
}

.mm-outline-paste-input {
  width: 100%;
  box-sizing: border-box;
  resize: vertical;
  padding: 6px 8px;
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-input);
  color: var(--wao-text);
  font-family: var(--wao-font);
  font-size: var(--wao-font-caption);
  outline: none;
}

.mm-outline-paste-input:focus {
  border-color: var(--wao-primary);
  box-shadow: var(--wao-focus-ring);
}

.mm-outline-paste-actions {
  display: flex;
  justify-content: flex-end;
  gap: 6px;
}

.mm-outline-footer {
  padding: var(--wao-space-1);
  border-top: 1px solid var(--wao-divider);
  display: flex;
  gap: 6px;
}

.mm-outline-action-btn {
  flex: 1;
  height: 30px;
  padding: 0 8px;
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-card);
  color: var(--wao-text-2);
  font-family: var(--wao-font);
  font-size: var(--wao-font-caption);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  cursor: pointer;
  white-space: nowrap;
}

.mm-outline-action-btn:hover {
  background: var(--wao-bg-hover);
  color: var(--wao-text);
}

.mm-outline-action-btn:focus-visible {
  outline: 2px solid var(--wao-primary);
  outline-offset: 1px;
}

.mm-outline-action-btn.primary {
  background: var(--wao-primary);
  border-color: var(--wao-primary);
  color: var(--wao-on-primary);
}

.mm-outline-action-btn.primary:hover {
  background: var(--wao-primary-hover);
}
</style>
