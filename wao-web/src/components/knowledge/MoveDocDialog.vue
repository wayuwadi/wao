<script setup lang="ts">
import { computed, onBeforeUnmount, reactive, ref, watch } from 'vue'
import SettingsDialogShell from '@/components/ui/SettingsDialogShell.vue'
import WaoButton from '@/components/ui/WaoButton.vue'
import { useDataStore } from '@/stores/data'
import { useSessionStore } from '@/stores/session'
import { directoryParents, directoryRows, type DirectoryNode } from '@/utils/knowledgeDirectory'
import { vScrollIndicator } from '@/utils/scrollbar'
import type { KnowledgeBase } from '@/types'

const props = defineProps<{
  docId: string
  sourceKbId: string
  beforeMove?: () => Promise<boolean>
}>()

const emit = defineEmits<{
  close: []
  moved: [payload: { docId: string; sourceKbId: string; targetKbId: string; targetParent: string | null }]
}>()

const data = useDataStore()
const session = useSessionStore()

const identity = () => JSON.stringify([session.account?.accountId, session.userId])
const owner = identity()
let disposed = false
onBeforeUnmount(() => {
  disposed = true
  window.removeEventListener('pointerdown', onOutsideDropdown, true)
})
const current = () => !disposed && identity() === owner

function canCreateInKb(kb: KnowledgeBase, userId: string): boolean {
  if (kb.notes || kb.id === 'kb-notes') return false
  if (typeof kb.canCreateDoc === 'boolean') return kb.canCreateDoc
  if (!userId) return true
  if (!kb.ownerId || kb.ownerId === userId) return true
  return kb.perm === '成员可编辑' || kb.perm === `双人:${userId}`
}

const eligibleKbs = computed(() =>
  data.kbs.filter(kb => canCreateInKb(kb, session.userId)),
)

const targetKbId = ref('')
const targetParent = ref<string | null>(null)
const kbMenuOpen = ref(false)
const pickerRef = ref<HTMLElement | null>(null)
const saving = ref(false)
const error = ref('')
const expanded = reactive<Record<string, boolean>>({})

const selectedKb = computed(() =>
  eligibleKbs.value.find(kb => kb.id === targetKbId.value) ?? null,
)

const docTitle = computed(() => {
  const doc = data.docById(props.docId)
  return (data.docEdits[props.docId]?.title ?? doc?.title) || '未命名文档'
})

const selfNodeKey = computed(() => `d:${props.docId}`)

/** 当目标知识库与源知识库相同时，禁用被移动文档自身及其全部后代节点以防止形成环。 */
const disabledNodeKeys = computed<ReadonlySet<string>>(() => {
  if (!selectedKb.value || selectedKb.value.id !== props.sourceKbId) return new Set()
  const parents = directoryParents(selectedKb.value)
  const children = new Map<string, string[]>()
  for (const [key, parent] of Object.entries(parents)) {
    const list = children.get(parent)
    if (list) list.push(key)
    else children.set(parent, [key])
  }
  const blocked = new Set<string>([selfNodeKey.value])
  const stack = [selfNodeKey.value]
  while (stack.length) {
    const key = stack.pop()!
    for (const child of children.get(key) ?? []) {
      if (!blocked.has(child)) {
        blocked.add(child)
        stack.push(child)
      }
    }
  }
  return blocked
})

const titleOf = (id: string) => (data.docEdits[id]?.title ?? data.docById(id)?.title) || '未命名文档'

const treeRows = computed<DirectoryNode[]>(() => {
  if (!selectedKb.value) return []
  return directoryRows(selectedKb.value, titleOf, expanded, '')
})

const hasAnyTargetNodes = computed(() => {
  if (!selectedKb.value) return false
  return Object.keys(directoryParents(selectedKb.value)).length > 0
})

function resetExpansionForKb(kb: KnowledgeBase | null) {
  for (const key of Object.keys(expanded)) delete expanded[key]
  if (!kb) return
  const parents = directoryParents(kb)
  for (const key of Object.keys(parents)) {
    expanded[key] = true
  }
}

watch(
  [() => props.docId, () => props.sourceKbId, eligibleKbs],
  ([, sourceId, list]) => {
    const currentValid = list.some(kb => kb.id === targetKbId.value)
    if (!currentValid) {
      const nextKb = list.find(kb => kb.id === sourceId) ?? list[0] ?? null
      targetKbId.value = nextKb?.id ?? ''
      resetExpansionForKb(nextKb)
      if (nextKb && nextKb.id === sourceId) {
        const parents = directoryParents(nextKb)
        const currentParent = parents[selfNodeKey.value] || ''
        targetParent.value = currentParent && !disabledNodeKeys.value.has(currentParent) ? currentParent : null
      } else {
        targetParent.value = null
      }
    }
  },
  { immediate: true },
)

watch(targetParent, value => {
  if (value && disabledNodeKeys.value.has(value)) {
    targetParent.value = null
  }
})

function onOutsideDropdown(event: PointerEvent) {
  if (!kbMenuOpen.value) return
  if (event.target instanceof Node && pickerRef.value?.contains(event.target)) return
  kbMenuOpen.value = false
}

watch(kbMenuOpen, open => {
  if (open) window.addEventListener('pointerdown', onOutsideDropdown, true)
  else window.removeEventListener('pointerdown', onOutsideDropdown, true)
})

function toggleKbMenu() {
  if (saving.value || !eligibleKbs.value.length) return
  kbMenuOpen.value = !kbMenuOpen.value
}

function chooseKb(kb: KnowledgeBase) {
  kbMenuOpen.value = false
  if (kb.id === targetKbId.value) return
  targetKbId.value = kb.id
  error.value = ''
  resetExpansionForKb(kb)
  if (kb.id === props.sourceKbId) {
    const parents = directoryParents(kb)
    const currentParent = parents[selfNodeKey.value] || ''
    targetParent.value = currentParent && !disabledNodeKeys.value.has(currentParent) ? currentParent : null
  } else {
    targetParent.value = null
  }
}

function isExpanded(node: DirectoryNode): boolean {
  return expanded[node.key] !== false
}

function toggleNode(node: DirectoryNode) {
  if (!node.hasChildren) return
  expanded[node.key] = !isExpanded(node)
}

function isDisabled(key: string): boolean {
  return disabledNodeKeys.value.has(key)
}

function selectTarget(parentKey: string | null) {
  if (saving.value) return
  if (parentKey && isDisabled(parentKey)) return
  targetParent.value = parentKey
  error.value = ''
}

function nodeIcon(node: DirectoryNode): string {
  if (node.kind === 'folder') return ''
  const pageType = data.docById(node.id)?.pageType ?? 'document'
  if (pageType === 'spreadsheet') return 'ri-table-line'
  if (pageType === 'drawing') return 'ri-artboard-line'
  return ''
}

const canSubmit = computed(() =>
  !saving.value
  && !!selectedKb.value
  && !(targetParent.value && isDisabled(targetParent.value)),
)

async function submit() {
  if (!canSubmit.value || !selectedKb.value) return
  saving.value = true
  error.value = ''
  kbMenuOpen.value = false
  const destinationKbId = selectedKb.value.id
  const destinationParent = targetParent.value
  try {
    if (props.beforeMove) {
      const ok = await props.beforeMove()
      if (!current()) return
      if (!ok) {
        error.value = '请先处理当前文档未保存的内容后再移动。'
        return
      }
    }
    const result = await data.moveDoc(props.docId, destinationKbId, destinationParent)
    if (!current()) return
    if (!result) throw new Error('移动失败，请检查知识库权限后重试。')
    emit('moved', {
      docId: props.docId,
      sourceKbId: props.sourceKbId,
      targetKbId: destinationKbId,
      targetParent: destinationParent,
    })
    emit('close')
  } catch (cause) {
    if (current()) {
      error.value = cause instanceof Error && cause.message ? cause.message : '移动失败，请稍后重试。'
    }
  } finally {
    if (current()) saving.value = false
  }
}
</script>

<template>
  <SettingsDialogShell
    title="移动到..."
    description="可移动到有创建文档权限的知识库"
    width="520px"
    height="auto"
    appearance="compact"
    :show-icon="false"
    :close-disabled="saving"
    @close="!saving && emit('close')"
  >
    <div class="move-dialog-body" @keydown.esc="kbMenuOpen && ($event.stopPropagation(), kbMenuOpen = false)">
      <div v-if="!eligibleKbs.length" class="move-empty" role="status">
        暂无有创建文档权限的目标知识库。
      </div>
      <template v-else>
        <div ref="pickerRef" class="kb-picker">
          <button
            type="button"
            class="kb-picker-trigger"
            :class="{ open: kbMenuOpen }"
            :disabled="saving"
            aria-haspopup="listbox"
            :aria-expanded="kbMenuOpen"
            aria-label="选择目标知识库"
            @click="toggleKbMenu"
          >
            <i v-if="selectedKb" class="kb-picker-icon" :class="selectedKb.icon" aria-hidden="true" />
            <span class="kb-picker-name">{{ selectedKb?.name || '选择知识库' }}</span>
            <i
              v-if="selectedKb?.perm === '仅自己'"
              class="kb-picker-perm ri-lock-line"
              title="仅自己可见"
              aria-hidden="true"
            />
            <i
              v-else-if="selectedKb"
              class="kb-picker-perm ri-global-line"
              title="共享知识库"
              aria-hidden="true"
            />
            <i
              class="kb-picker-arrow"
              :class="kbMenuOpen ? 'ri-arrow-up-s-line' : 'ri-arrow-down-s-line'"
              aria-hidden="true"
            />
          </button>

          <div
            v-if="kbMenuOpen"
            v-scroll-indicator
            class="kb-picker-menu"
            role="listbox"
            aria-label="目标知识库列表"
          >
            <button
              v-for="kb in eligibleKbs"
              :key="kb.id"
              type="button"
              role="option"
              class="kb-picker-option"
              :class="{ selected: kb.id === targetKbId }"
              :aria-selected="kb.id === targetKbId"
              @click="chooseKb(kb)"
            >
              <i class="kb-option-icon" :class="kb.icon" aria-hidden="true" />
              <span class="kb-option-name">{{ kb.name }}</span>
              <i
                v-if="kb.perm === '仅自己'"
                class="kb-option-perm ri-lock-line"
                title="仅自己可见"
                aria-hidden="true"
              />
              <i
                v-else
                class="kb-option-perm ri-global-line"
                title="共享知识库"
                aria-hidden="true"
              />
            </button>
          </div>
        </div>

        <p class="move-tree-hint">请选择要放置的目录位置</p>

        <div v-scroll-indicator class="move-tree-box" role="tree" :aria-label="`${selectedKb?.name || '目标知识库'}目录位置`">
          <button
            type="button"
            role="treeitem"
            aria-level="1"
            class="move-tree-row move-root-row"
            :class="{ selected: targetParent === null }"
            :aria-selected="targetParent === null"
            :disabled="saving"
            data-move-target="__root__"
            @click="selectTarget(null)"
          >
            <span class="move-caret-spacer" aria-hidden="true" />
            <i class="move-row-icon ri-folder-line" aria-hidden="true" />
            <span class="move-row-title">知识库根目录</span>
            <span class="move-row-badge">{{ selectedKb?.name }}</span>
            <i v-if="targetParent === null" class="move-row-check ri-check-line" aria-hidden="true" />
          </button>

          <div
            v-for="node in treeRows"
            :key="node.key"
            class="move-tree-item"
            :class="{ selected: targetParent === node.key, disabled: isDisabled(node.key) }"
            :style="{ '--move-depth': Math.min(node.depth + 1, 8) }"
          >
            <button
              v-if="node.hasChildren"
              type="button"
              class="move-caret"
              tabindex="-1"
              :aria-label="`${isExpanded(node) ? '收起' : '展开'}${node.title}`"
              :aria-expanded="isExpanded(node)"
              @click.stop="toggleNode(node)"
            >
              <i :class="isExpanded(node) ? 'ri-arrow-down-s-fill' : 'ri-arrow-right-s-fill'" aria-hidden="true" />
            </button>
            <span v-else class="move-caret-spacer" aria-hidden="true" />

            <button
              type="button"
              role="treeitem"
              class="move-tree-row"
              :aria-level="node.depth + 2"
              :aria-expanded="node.hasChildren ? isExpanded(node) : undefined"
              :aria-selected="targetParent === node.key"
              :aria-disabled="isDisabled(node.key) || undefined"
              :disabled="saving || isDisabled(node.key)"
              :data-move-target="node.key"
              :title="node.title || '未命名文档'"
              @click="selectTarget(node.key)"
            >
              <i v-if="nodeIcon(node)" class="move-row-icon" :class="nodeIcon(node)" aria-hidden="true" />
              <span class="move-row-title">{{ node.title || '未命名文档' }}</span>
              <span v-if="node.key === selfNodeKey" class="move-row-self">当前文档</span>
              <i v-if="targetParent === node.key" class="move-row-check ri-check-line" aria-hidden="true" />
            </button>
          </div>

          <p v-if="!hasAnyTargetNodes" class="move-tree-empty">
            目标知识库暂无目录，将放置到根目录
          </p>
        </div>

        <p v-if="error" class="move-dialog-error" role="alert">{{ error }}</p>
      </template>
    </div>

    <template #footer>
      <div class="move-dialog-actions">
        <span class="move-target-summary" :title="docTitle">{{ docTitle }}</span>
        <WaoButton :disabled="saving" @click="emit('close')">取消</WaoButton>
        <WaoButton variant="success" :loading="saving" :disabled="!canSubmit" @click="submit">
          确认
        </WaoButton>
      </div>
    </template>
  </SettingsDialogShell>
</template>

<style scoped>
.move-dialog-body {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 4px var(--wao-space-3) var(--wao-space-2);
}

.kb-picker {
  position: relative;
}

.kb-picker-trigger {
  display: flex;
  align-items: center;
  gap: var(--wao-space-1);
  width: 100%;
  min-height: var(--wao-control-height);
  padding: 0 12px;
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-card);
  color: var(--wao-text);
  font: inherit;
  font-size: var(--wao-font-body);
  text-align: left;
  cursor: pointer;
  transition: border-color 0.14s ease, background-color 0.14s ease;
}

.kb-picker-trigger:hover:not(:disabled) {
  border-color: var(--wao-line-strong);
}

.kb-picker-trigger.open,
.kb-picker-trigger:focus-visible {
  outline: none;
  border-color: var(--wao-note-save);
  box-shadow: var(--wao-focus-ring);
}

.kb-picker-icon,
.kb-option-icon {
  flex: none;
  font-size: var(--wao-font-section);
  color: var(--wao-text-2);
}

.kb-picker-name,
.kb-option-name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.kb-picker-perm,
.kb-option-perm {
  flex: none;
  color: var(--wao-text-weak);
  font-size: var(--wao-font-help);
}

.kb-picker-arrow {
  flex: none;
  margin-left: 2px;
  color: var(--wao-text-3);
  font-size: var(--wao-font-section);
}

.kb-picker-menu {
  position: absolute;
  top: calc(100% + 4px);
  left: 0;
  right: 0;
  z-index: 20;
  max-height: 240px;
  overflow-y: auto;
  padding: 6px;
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-card);
  background: var(--wao-bg-card);
  box-shadow: var(--wao-shadow-pop);
}

.kb-picker-option {
  display: flex;
  align-items: center;
  gap: var(--wao-space-1);
  width: 100%;
  min-height: 36px;
  padding: 6px 10px;
  border: 0;
  border-radius: var(--wao-radius-control);
  background: transparent;
  color: var(--wao-text);
  font: inherit;
  font-size: var(--wao-font-body);
  text-align: left;
  cursor: pointer;
}

.kb-picker-option:hover {
  background: var(--wao-bg-hover);
}

.kb-picker-option.selected {
  background: var(--wao-bg-hover-2);
  font-weight: var(--wao-weight-heading);
}

.move-tree-hint {
  margin: 4px 0 0;
  color: var(--wao-text-2);
  font-size: var(--wao-font-help);
}

.move-tree-box {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-height: 200px;
  max-height: 300px;
  overflow-y: auto;
  padding: 6px;
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-sub);
}

.move-tree-item {
  position: relative;
  display: flex;
  align-items: center;
  padding-left: calc(var(--move-depth, 0) * 16px);
  border-radius: var(--wao-radius-control);
}

.move-tree-item.selected {
  background: var(--wao-primary-soft);
}

.move-tree-item.selected::after,
.move-root-row.selected::after {
  content: '';
  position: absolute;
  left: 10px;
  right: 10px;
  bottom: 0;
  height: 2px;
  border-radius: var(--wao-radius-pill);
  background: var(--wao-primary);
}

.move-caret {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  width: 20px;
  height: 28px;
  padding: 0;
  border: 0;
  border-radius: var(--wao-radius-control);
  background: transparent;
  color: var(--wao-text-weak);
  cursor: pointer;
}

.move-caret:hover {
  color: var(--wao-text);
}

.move-caret-spacer {
  flex: none;
  width: 20px;
}

.move-tree-row {
  position: relative;
  display: flex;
  align-items: center;
  gap: 6px;
  flex: 1;
  min-width: 0;
  min-height: 34px;
  padding: 4px 10px 4px 4px;
  border: 0;
  border-radius: var(--wao-radius-control);
  background: transparent;
  color: var(--wao-text);
  font: inherit;
  font-size: var(--wao-font-body);
  text-align: left;
  cursor: pointer;
}

.move-root-row {
  flex: none;
  width: 100%;
  padding-left: 4px;
}

.move-tree-row:hover:not(:disabled) {
  background: var(--wao-bg-hover);
}

.move-tree-item.selected .move-tree-row,
.move-root-row.selected {
  background: var(--wao-primary-soft);
  color: var(--wao-primary-text);
  font-weight: var(--wao-weight-heading);
}

.move-tree-item.disabled .move-tree-row,
.move-tree-row:disabled {
  color: var(--wao-text-weak);
  cursor: not-allowed;
  opacity: 0.6;
}

.move-tree-item.disabled .move-tree-row:hover {
  background: transparent;
}

.move-row-icon {
  flex: none;
  color: var(--wao-text-3);
  font-size: var(--wao-font-body);
}

.move-row-title {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.move-row-badge,
.move-row-self {
  flex: none;
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
  font-weight: var(--wao-weight-body);
}

.move-row-check {
  flex: none;
  color: var(--wao-primary-text);
  font-size: var(--wao-font-body);
}

.move-tree-empty,
.move-empty {
  margin: 0;
  padding: var(--wao-space-2);
  color: var(--wao-text-3);
  font-size: var(--wao-font-help);
  text-align: center;
}

.move-dialog-error {
  margin: 0;
  color: var(--wao-danger-strong);
  font-size: var(--wao-font-help);
}

.move-dialog-actions {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: var(--wao-space-1);
}

.move-target-summary {
  margin-right: auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
}
</style>
