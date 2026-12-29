<script setup lang="ts">
import { computed, ref } from 'vue'
import WaoPopover from './WaoPopover.vue'
import type { BlockConvertType, BlockMenuState } from '@/utils/editorBlockActions'

const props = withDefaults(
  defineProps<{
    anchor: HTMLElement
    state: BlockMenuState
    allowH1?: boolean
    compact?: boolean
    zIndex?: number
  }>(),
  {
    allowH1: false,
    compact: false,
    zIndex: 1200,
  },
)

const emit = defineEmits<{
  close: []
  convert: [type: BlockConvertType]
  duplicate: []
  move: [direction: -1 | 1]
  delete: []
}>()

const menuEl = ref<HTMLElement | null>(null)
const isMac = typeof navigator !== 'undefined' && /mac|iphone|ipad/i.test(navigator.platform || navigator.userAgent)
const modUp = isMac ? '⌥↑' : 'Alt+↑'
const modDown = isMac ? '⌥↓' : 'Alt+↓'
const modDup = isMac ? '⇧⌘D' : 'Ctrl+Shift+D'

interface ConvertItem {
  type: BlockConvertType
  label: string
  icon: string
}

const convertItems = computed<ConvertItem[]>(() => [
  { type: 'paragraph', label: '正文', icon: 'ri-text' },
  ...(props.allowH1 ? [{ type: 'h1' as const, label: '一级标题', icon: 'ri-h-1' }] : []),
  { type: 'h2', label: '二级标题', icon: 'ri-h-2' },
  { type: 'h3', label: '三级标题', icon: 'ri-h-3' },
  { type: 'bulletList', label: '无序列表', icon: 'ri-list-unordered' },
  { type: 'orderedList', label: '有序列表', icon: 'ri-list-ordered-2' },
  { type: 'taskList', label: '待办清单', icon: 'ri-list-check-3' },
  { type: 'blockquote', label: '引用', icon: 'ri-double-quotes-l' },
  ...(!props.compact ? [{ type: 'callout' as const, label: '提示块', icon: 'ri-lightbulb-flash-line' }] : []),
  { type: 'codeBlock', label: '代码块', icon: 'ri-code-box-line' },
])

function onMenuKeydown(event: KeyboardEvent) {
  if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return
  const buttons = [
    ...(menuEl.value?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ?? []),
  ]
  if (!buttons.length) return
  event.preventDefault()
  const current = buttons.indexOf(document.activeElement as HTMLButtonElement)
  const next =
    event.key === 'Home'
      ? 0
      : event.key === 'End'
        ? buttons.length - 1
        : (current + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length
  buttons[next]?.focus()
}
</script>

<template>
  <WaoPopover
    :anchor="anchor"
    width="244px"
    :offset="6"
    align-start
    class="block-action-popover"
    :style="{ zIndex }"
    aria-label="块操作菜单"
    @close="emit('close')"
  >
    <div ref="menuEl" class="block-action-menu" role="menu" @keydown="onMenuKeydown">
      <template v-if="state.canConvert">
        <div class="block-menu-heading">转换为</div>
        <div class="block-convert-grid" role="group" aria-label="转换块类型">
          <button
            v-for="item in convertItems"
            :key="item.type"
            type="button"
            role="menuitemradio"
            class="block-convert-item"
            :class="{ active: state.currentType === item.type }"
            :aria-checked="state.currentType === item.type"
            @click="emit('convert', item.type)"
          >
            <i :class="item.icon" aria-hidden="true" />
            <span>{{ item.label }}</span>
          </button>
        </div>
        <div class="block-menu-sep" role="separator" />
      </template>

      <div class="block-menu-heading">操作</div>
      <div class="block-ops-list" role="group" aria-label="块级操作">
        <button
          type="button"
          role="menuitem"
          class="block-op-item"
          :disabled="!state.canDuplicate"
          @click="emit('duplicate')"
        >
          <i class="ri-file-copy-line" aria-hidden="true" />
          <span class="block-op-label">复制块</span>
          <kbd class="block-op-kbd">{{ modDup }}</kbd>
        </button>
        <button
          type="button"
          role="menuitem"
          class="block-op-item"
          :disabled="!state.canMoveUp"
          @click="emit('move', -1)"
        >
          <i class="ri-arrow-up-line" aria-hidden="true" />
          <span class="block-op-label">上移</span>
          <kbd class="block-op-kbd">{{ modUp }}</kbd>
        </button>
        <button
          type="button"
          role="menuitem"
          class="block-op-item"
          :disabled="!state.canMoveDown"
          @click="emit('move', 1)"
        >
          <i class="ri-arrow-down-line" aria-hidden="true" />
          <span class="block-op-label">下移</span>
          <kbd class="block-op-kbd">{{ modDown }}</kbd>
        </button>
        <button
          type="button"
          role="menuitem"
          class="block-op-item danger"
          :disabled="!state.canDelete"
          @click="emit('delete')"
        >
          <i class="ri-delete-bin-line" aria-hidden="true" />
          <span class="block-op-label">删除块</span>
        </button>
      </div>
    </div>
  </WaoPopover>
</template>

<style scoped>
.block-action-menu {
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-family: var(--wao-font);
  font-size: var(--wao-font-body);
  color: var(--wao-text);
}

.block-menu-heading {
  padding: 2px 6px;
  font-size: var(--wao-font-caption);
  font-weight: 600;
  color: var(--wao-text-3);
  user-select: none;
}

.block-convert-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 2px;
}

.block-convert-item {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  height: 30px;
  padding: 0 7px;
  border: 0;
  border-radius: var(--wao-radius-control-inner);
  background: transparent;
  color: var(--wao-text);
  font-family: inherit;
  font-size: var(--wao-font-help);
  text-align: left;
  cursor: pointer;
  transition: background-color 0.12s ease, color 0.12s ease;
}

.block-convert-item i {
  flex: none;
  font-size: var(--wao-font-body);
  color: var(--wao-text-3);
}

.block-convert-item span {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.block-convert-item:hover,
.block-convert-item:focus-visible {
  background: var(--wao-bg-hover);
  color: var(--wao-text);
  outline: none;
}

.block-convert-item:focus-visible {
  box-shadow: var(--wao-focus-ring);
}

.block-convert-item.active {
  background: var(--wao-primary-soft);
  color: var(--wao-primary-text);
  font-weight: 600;
}

.block-convert-item.active i {
  color: var(--wao-primary-text);
}

.block-menu-sep {
  height: 1px;
  margin: 4px 2px;
  background: var(--wao-divider);
}

.block-ops-list {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.block-op-item {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  height: 32px;
  padding: 0 8px;
  border: 0;
  border-radius: var(--wao-radius-control-inner);
  background: transparent;
  color: var(--wao-text);
  font-family: inherit;
  font-size: var(--wao-font-help);
  text-align: left;
  cursor: pointer;
  transition: background-color 0.12s ease, color 0.12s ease;
}

.block-op-item i {
  flex: none;
  font-size: var(--wao-font-body);
  color: var(--wao-text-3);
}

.block-op-label {
  flex: 1;
  min-width: 0;
}

.block-op-kbd {
  flex: none;
  font-family: var(--wao-font-mono);
  font-size: var(--wao-font-caption);
  color: var(--wao-text-3);
}

.block-op-item:hover:not(:disabled),
.block-op-item:focus-visible:not(:disabled) {
  background: var(--wao-bg-hover);
  color: var(--wao-text);
  outline: none;
}

.block-op-item:focus-visible:not(:disabled) {
  box-shadow: var(--wao-focus-ring);
}

.block-op-item:disabled {
  color: var(--wao-text-weak);
  opacity: 0.48;
  cursor: not-allowed;
}

.block-op-item:disabled i,
.block-op-item:disabled .block-op-kbd {
  color: var(--wao-text-weak);
}

.block-op-item.danger:hover:not(:disabled),
.block-op-item.danger:focus-visible:not(:disabled) {
  background: var(--wao-danger-bg);
  color: var(--wao-danger-strong);
}

.block-op-item.danger:hover:not(:disabled) i,
.block-op-item.danger:focus-visible:not(:disabled) i {
  color: var(--wao-danger-strong);
}
</style>
