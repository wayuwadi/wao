<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { DOC_HIGHLIGHT_COLORS, DOC_TEXT_COLORS, type DocColorKey } from './docPalette'
import { TABLE_CELL_BG_OPTIONS, type TableCellBgKey } from './tableCellStyle'
import type { BlockConvertType } from '@/utils/editorBlockActions'

export type SelectionSubmenuKind = 'block' | 'color' | 'tableBg' | null

const props = withDefaults(
  defineProps<{
    kind: SelectionSubmenuKind
    anchor: HTMLElement | null
    boundaryEl?: HTMLElement | null
    zIndex?: number
    allowH1?: boolean
    currentBlockType?: BlockConvertType | null
    activeTextKey?: DocColorKey | null
    activeHighlightKey?: DocColorKey | null
    activeTableBg?: TableCellBgKey | null | undefined
  }>(),
  {
    boundaryEl: null,
    zIndex: 1200,
    allowH1: false,
    currentBlockType: 'paragraph',
    activeTextKey: null,
    activeHighlightKey: null,
    activeTableBg: undefined,
  },
)

const emit = defineEmits<{
  close: []
  'select-block': [type: BlockConvertType]
  'select-text-color': [value: string | null]
  'select-highlight-color': [value: string | null]
  'select-table-bg': [value: TableCellBgKey | null]
}>()

const panelEl = ref<HTMLElement | null>(null)
const panelStyle = ref<Record<string, string>>({ left: '8px', top: '8px', visibility: 'hidden' })

const blockItems = computed<{ type: BlockConvertType; label: string; icon: string }[]>(() => [
  { type: 'paragraph', label: '正文', icon: 'ri-text' },
  ...(props.allowH1 ? [{ type: 'h1' as const, label: '一级标题', icon: 'ri-h-1' }] : []),
  { type: 'h2', label: '二级标题', icon: 'ri-h-2' },
  { type: 'h3', label: '三级标题', icon: 'ri-h-3' },
  { type: 'bulletList', label: '无序列表', icon: 'ri-list-unordered' },
  { type: 'orderedList', label: '有序列表', icon: 'ri-list-ordered-2' },
  { type: 'taskList', label: '待办清单', icon: 'ri-list-check-3' },
  { type: 'blockquote', label: '引用', icon: 'ri-double-quotes-l' },
])

function updatePosition() {
  const anchor = props.anchor
  const panel = panelEl.value
  if (!props.kind || !anchor || !panel) return
  const rect = anchor.getBoundingClientRect()
  const panelRect = panel.getBoundingClientRect()
  const width = panelRect.width || (props.kind === 'color' ? 252 : props.kind === 'tableBg' ? 232 : 172)
  const height = panelRect.height || (props.kind === 'color' ? 140 : props.kind === 'tableBg' ? 80 : 250)
  const edge = 8
  const spaceBelow = window.innerHeight - rect.bottom - edge
  const spaceAbove = rect.top - edge
  const placeAbove = spaceBelow < height + 6 && spaceAbove > spaceBelow
  const top = placeAbove
    ? Math.max(edge, rect.top - height - 6)
    : Math.max(edge, Math.min(rect.bottom + 6, window.innerHeight - height - edge))

  // 将水平范围收紧到「编辑器容器 ∩ 视口」内，彻底避免跨栏压盖邻栏或溢出卡片边缘。
  let minLeft = edge
  let maxRight = window.innerWidth - edge
  const boundary = props.boundaryEl?.getBoundingClientRect()
  if (boundary && boundary.width > 0) {
    const bLeft = Math.max(edge, boundary.left + edge)
    const bRight = Math.min(window.innerWidth - edge, boundary.right - edge)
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
  panelStyle.value = {
    left: `${Math.round(left)}px`,
    top: `${Math.round(top)}px`,
    zIndex: String(props.zIndex),
    visibility: 'visible',
  }
}

function onOutsidePointerDown(event: PointerEvent) {
  if (!props.kind) return
  const target = event.target as Node | null
  if (target && (panelEl.value?.contains(target) || props.anchor?.contains(target))) return
  emit('close')
}

watch(
  () => [props.kind, props.anchor] as const,
  async ([kind]) => {
    if (!kind) return
    panelStyle.value = { ...panelStyle.value, visibility: 'hidden' }
    await nextTick()
    updatePosition()
  },
  { immediate: true },
)

onMounted(() => {
  window.addEventListener('pointerdown', onOutsidePointerDown, true)
  window.addEventListener('resize', updatePosition)
  window.addEventListener('scroll', updatePosition, true)
})

onBeforeUnmount(() => {
  window.removeEventListener('pointerdown', onOutsidePointerDown, true)
  window.removeEventListener('resize', updatePosition)
  window.removeEventListener('scroll', updatePosition, true)
})

defineExpose({ contains: (node: Node | null) => !!(node && panelEl.value?.contains(node)) })
</script>

<template>
  <Teleport to="body">
    <div
      v-if="kind && anchor"
      ref="panelEl"
      class="selection-style-panel"
      :class="`is-${kind}`"
      :style="panelStyle"
      role="dialog"
      :aria-label="kind === 'block' ? '切换段落与标题类型' : kind === 'tableBg' ? '单元格 6 档柔色底纹' : '文字颜色与荧光高亮'"
      @mousedown.prevent
      @keydown.esc.stop.prevent="emit('close')"
    >
      <div v-if="kind === 'block'" class="sel-block-list" role="menu">
        <button
          v-for="item in blockItems"
          :key="item.type"
          type="button"
          role="menuitemradio"
          class="sel-block-item"
          :class="{ active: currentBlockType === item.type }"
          :aria-checked="currentBlockType === item.type"
          @click="emit('select-block', item.type)"
        >
          <i :class="item.icon" aria-hidden="true" />
          <span>{{ item.label }}</span>
          <i v-if="currentBlockType === item.type" class="ri-check-line sel-check" aria-hidden="true" />
        </button>
      </div>

      <div v-else-if="kind === 'color'" class="sel-color-panel">
        <div class="sel-color-section">
          <div class="sel-color-label">文字颜色</div>
          <div class="sel-swatch-row" role="group" aria-label="6 色柔和文字">
            <button
              type="button"
              class="sel-swatch sel-text-swatch"
              :class="{ active: activeTextKey === null }"
              title="默认文字色"
              aria-label="默认文字色"
              :aria-pressed="activeTextKey === null"
              @click="emit('select-text-color', null)"
            >
              <span>A</span>
            </button>
            <button
              v-for="item in DOC_TEXT_COLORS"
              :key="item.key"
              type="button"
              class="sel-swatch sel-text-swatch"
              :class="{ active: activeTextKey === item.key }"
              :title="`文字：${item.label}`"
              :aria-label="`文字颜色 ${item.label}`"
              :aria-pressed="activeTextKey === item.key"
              :style="{ color: `var(${item.token})` }"
              @click="emit('select-text-color', item.value)"
            >
              <span>A</span>
            </button>
          </div>
        </div>

        <div class="sel-color-section">
          <div class="sel-color-label">荧光高亮</div>
          <div class="sel-swatch-row" role="group" aria-label="6 色柔和荧光高亮">
            <button
              type="button"
              class="sel-swatch sel-hl-swatch is-none"
              :class="{ active: activeHighlightKey === null }"
              title="清除高亮"
              aria-label="清除高亮"
              :aria-pressed="activeHighlightKey === null"
              @click="emit('select-highlight-color', null)"
            >
              <i class="ri-prohibited-2-line" aria-hidden="true" />
            </button>
            <button
              v-for="item in DOC_HIGHLIGHT_COLORS"
              :key="item.key"
              type="button"
              class="sel-swatch sel-hl-swatch"
              :class="{ active: activeHighlightKey === item.key }"
              :title="`荧光高亮：${item.label}`"
              :aria-label="`高亮颜色 ${item.label}`"
              :aria-pressed="activeHighlightKey === item.key"
              :style="{ backgroundColor: `var(${item.token})` }"
              @click="emit('select-highlight-color', item.value)"
            >
              <span aria-hidden="true">A</span>
            </button>
          </div>
        </div>
      </div>

      <div v-else-if="kind === 'tableBg'" class="sel-table-bg-panel">
        <div class="sel-color-label">单元格底纹</div>
        <div class="sel-table-bg-row" role="group" aria-label="表格单元格 6 档柔色底纹">
          <button
            v-for="item in TABLE_CELL_BG_OPTIONS"
            :key="item.key ?? 'none'"
            type="button"
            class="sel-swatch sel-table-bg-swatch"
            :class="{ active: activeTableBg === item.key, 'is-none': item.key === null }"
            :title="item.label"
            :aria-label="`单元格底纹：${item.label}`"
            :aria-pressed="activeTableBg === item.key"
            :style="item.token ? { backgroundColor: `var(${item.token})` } : undefined"
            @click="emit('select-table-bg', item.key)"
          >
            <i v-if="item.key === null" class="ri-prohibited-2-line" aria-hidden="true" />
            <span v-else aria-hidden="true">A</span>
          </button>
        </div>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.selection-style-panel {
  position: fixed;
  box-sizing: border-box;
  max-width: calc(100vw - 16px);
  padding: 6px;
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-card);
  background: var(--wao-bg-card);
  color: var(--wao-text);
  box-shadow: var(--wao-shadow-pop);
  font-family: var(--wao-font);
  font-size: var(--wao-font-body);
}

.selection-style-panel.is-block {
  width: 172px;
}

.selection-style-panel.is-color,
.selection-style-panel.is-tableBg {
  width: max-content;
  max-width: calc(100vw - 16px);
  padding: 10px;
}

.sel-table-bg-panel {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.sel-table-bg-row {
  display: grid;
  grid-template-columns: repeat(6, 30px);
  gap: 6px;
}

.sel-table-bg-swatch {
  width: 30px;
  height: 30px;
}

.sel-table-bg-swatch.is-none {
  background: var(--wao-bg-card);
  color: var(--wao-text-3);
}

.sel-table-bg-swatch span {
  color: var(--wao-text);
  font-weight: 600;
}

.sel-block-list {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.sel-block-item {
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

.sel-block-item i {
  flex: none;
  font-size: var(--wao-font-body);
  color: var(--wao-text-3);
}

.sel-block-item span {
  flex: 1;
  min-width: 0;
}

.sel-block-item .sel-check {
  color: var(--wao-primary-text);
}

.sel-block-item:hover,
.sel-block-item:focus-visible {
  background: var(--wao-bg-hover);
  outline: none;
}

.sel-block-item.active {
  background: var(--wao-primary-soft);
  color: var(--wao-primary-text);
  font-weight: 600;
}

.sel-block-item.active i {
  color: var(--wao-primary-text);
}

.sel-color-panel {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.sel-color-section {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.sel-color-label {
  font-size: var(--wao-font-caption);
  font-weight: 600;
  color: var(--wao-text-3);
  line-height: 1.3;
  user-select: none;
}

.sel-swatch-row {
  display: grid;
  grid-template-columns: repeat(7, 28px);
  gap: 6px;
}

.sel-swatch {
  display: inline-grid;
  place-items: center;
  width: 28px;
  height: 28px;
  padding: 0;
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-control-inner);
  background: var(--wao-bg-sub);
  color: var(--wao-text);
  font-family: var(--wao-font);
  font-size: var(--wao-font-help);
  font-weight: 600;
  line-height: 1;
  cursor: pointer;
  transition: transform 0.12s ease, border-color 0.12s ease, background-color 0.12s ease;
}

.sel-swatch:hover {
  transform: translateY(-1px);
  border-color: var(--wao-line-strong);
}

.sel-swatch.active {
  border-color: var(--wao-primary);
  box-shadow: var(--wao-focus-ring);
}

.sel-swatch:focus-visible {
  outline: none;
  border-color: var(--wao-primary);
  box-shadow: var(--wao-focus-ring);
}

.sel-hl-swatch.is-none {
  background: var(--wao-bg-card);
  color: var(--wao-text-3);
}

.sel-hl-swatch span {
  color: var(--wao-text);
  font-weight: 500;
}
</style>
