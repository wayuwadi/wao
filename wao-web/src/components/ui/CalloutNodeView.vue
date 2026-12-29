<script setup lang="ts">
import { computed, ref } from 'vue'
import { NodeViewContent, NodeViewWrapper, type NodeViewProps } from '@tiptap/vue-3'
import { closeHistory } from '@tiptap/pm/history'
import WaoPopover from './WaoPopover.vue'

export type CalloutKind = 'info' | 'success' | 'warning' | 'danger'

export interface CalloutThemeOption {
  kind: CalloutKind
  label: string
  icon: string
}

const CALLOUT_THEMES: readonly CalloutThemeOption[] = [
  { kind: 'info', label: '信息', icon: 'ri-information-line' },
  { kind: 'success', label: '推荐', icon: 'ri-checkbox-circle-line' },
  { kind: 'warning', label: '注意', icon: 'ri-alert-line' },
  { kind: 'danger', label: '风险', icon: 'ri-error-warning-line' },
]

const props = defineProps<NodeViewProps>()
const triggerEl = ref<HTMLButtonElement | null>(null)
const pickerOpen = ref(false)

const isEditable = computed(() => props.editor.isEditable)
const kind = computed<CalloutKind>(() => {
  const raw = String(props.node.attrs?.kind ?? 'info').toLowerCase()
  if (raw === 'success' || raw === 'warning' || raw === 'danger') return raw
  return 'info'
})

const currentTheme = computed(
  () => CALLOUT_THEMES.find((item) => item.kind === kind.value) ?? CALLOUT_THEMES[0]!,
)

function togglePicker() {
  if (!isEditable.value) return
  pickerOpen.value = !pickerOpen.value
}

function selectKind(nextKind: CalloutKind) {
  if (!isEditable.value) return
  pickerOpen.value = false
  if (nextKind === kind.value) {
    props.editor.commands.focus()
    return
  }
  const pos = props.getPos()
  if (typeof pos !== 'number') {
    props.updateAttributes({ kind: nextKind })
    props.editor.commands.focus()
    return
  }
  // 单独关闭历史边界，保证切换配色单步可撤销且绝不触碰正文内容。
  props.editor.view.dispatch(closeHistory(props.editor.state.tr))
  const tr = props.editor.state.tr.setNodeMarkup(pos, undefined, {
    ...props.node.attrs,
    kind: nextKind,
  })
  props.editor.view.dispatch(tr)
  props.editor.view.dispatch(closeHistory(props.editor.state.tr))
  props.editor.commands.focus()
}

function onPickerKeydown(event: KeyboardEvent) {
  if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
  const host = event.currentTarget as HTMLElement
  const buttons = [...host.querySelectorAll<HTMLButtonElement>('button')]
  if (!buttons.length) return
  event.preventDefault()
  const idx = buttons.indexOf(document.activeElement as HTMLButtonElement)
  const next =
    event.key === 'Home'
      ? 0
      : event.key === 'End'
        ? buttons.length - 1
        : (idx + (event.key === 'ArrowRight' ? 1 : -1) + buttons.length) % buttons.length
  buttons[next]?.focus()
}
</script>

<template>
  <NodeViewWrapper as="aside" class="wao-callout" :data-callout="kind">
    <div class="wao-callout-gutter" contenteditable="false">
      <button
        v-if="isEditable"
        ref="triggerEl"
        type="button"
        class="wao-callout-trigger"
        :aria-label="`切换提示块样式（当前：${currentTheme.label}）`"
        :title="`点击切换提示块语义色（当前：${currentTheme.label}）`"
        aria-haspopup="menu"
        :aria-expanded="pickerOpen"
        @mousedown.prevent
        @click.stop="togglePicker"
      >
        <i :class="currentTheme.icon" aria-hidden="true" />
      </button>
      <span v-else class="wao-callout-icon" aria-hidden="true">
        <i :class="currentTheme.icon" />
      </span>
    </div>

    <NodeViewContent class="wao-callout-body" />

    <WaoPopover
      v-if="pickerOpen && triggerEl"
      :anchor="triggerEl"
      width="256px"
      :offset="6"
      align-start
      class="wao-callout-popover"
      aria-label="切换提示块语义色与图标"
      @close="pickerOpen = false"
    >
      <div class="wao-callout-picker" role="menu" @keydown="onPickerKeydown">
        <button
          v-for="item in CALLOUT_THEMES"
          :key="item.kind"
          type="button"
          role="menuitemradio"
          class="wao-callout-choice"
          :class="[`is-${item.kind}`, { active: item.kind === kind }]"
          :aria-checked="item.kind === kind"
          @mousedown.prevent
          @click="selectKind(item.kind)"
        >
          <i :class="item.icon" aria-hidden="true" />
          <span>{{ item.label }}</span>
        </button>
      </div>
    </WaoPopover>
  </NodeViewWrapper>
</template>

<style scoped>
.wao-callout {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  margin: 12px 0;
  padding: 10px 14px;
  border: 1px solid var(--wao-doc-callout-info-border);
  border-left: 4px solid var(--wao-doc-callout-info-accent);
  border-radius: var(--wao-radius-control);
  background: var(--wao-doc-callout-info-bg);
  color: var(--wao-text);
  transition: background-color 0.14s ease, border-color 0.14s ease;
}

.wao-callout[data-callout='success'] {
  border-color: var(--wao-doc-callout-success-border);
  border-left-color: var(--wao-doc-callout-success-accent);
  background: var(--wao-doc-callout-success-bg);
}

.wao-callout[data-callout='warning'] {
  border-color: var(--wao-doc-callout-warning-border);
  border-left-color: var(--wao-doc-callout-warning-accent);
  background: var(--wao-doc-callout-warning-bg);
}

.wao-callout[data-callout='danger'] {
  border-color: var(--wao-doc-callout-danger-border);
  border-left-color: var(--wao-doc-callout-danger-accent);
  background: var(--wao-doc-callout-danger-bg);
}

.wao-callout-gutter {
  flex: none;
  display: flex;
  align-items: center;
  padding-top: 1px;
  user-select: none;
}

.wao-callout-trigger,
.wao-callout-icon {
  display: inline-grid;
  place-items: center;
  width: 26px;
  height: 26px;
  padding: 0;
  border: 1px solid transparent;
  border-radius: var(--wao-radius-control-inner);
  background: transparent;
  color: var(--wao-doc-callout-info-icon);
  font-size: var(--wao-font-section);
  line-height: 1;
}

.wao-callout[data-callout='success'] .wao-callout-trigger,
.wao-callout[data-callout='success'] .wao-callout-icon {
  color: var(--wao-doc-callout-success-icon);
}

.wao-callout[data-callout='warning'] .wao-callout-trigger,
.wao-callout[data-callout='warning'] .wao-callout-icon {
  color: var(--wao-doc-callout-warning-icon);
}

.wao-callout[data-callout='danger'] .wao-callout-trigger,
.wao-callout[data-callout='danger'] .wao-callout-icon {
  color: var(--wao-doc-callout-danger-icon);
}

.wao-callout-trigger {
  cursor: pointer;
  transition: background-color 0.12s ease, border-color 0.12s ease;
}

.wao-callout-trigger:hover,
.wao-callout-trigger:focus-visible {
  background: var(--wao-doc-callout-info-hover);
  border-color: var(--wao-doc-callout-info-border);
  outline: none;
}

.wao-callout-trigger[aria-expanded='true'] {
  background: var(--wao-doc-callout-info-hover);
  border-color: var(--wao-doc-callout-info-accent);
  outline: none;
}

.wao-callout[data-callout='success'] .wao-callout-trigger:hover,
.wao-callout[data-callout='success'] .wao-callout-trigger:focus-visible {
  background: var(--wao-doc-callout-success-hover);
  border-color: var(--wao-doc-callout-success-border);
}

.wao-callout[data-callout='success'] .wao-callout-trigger[aria-expanded='true'] {
  background: var(--wao-doc-callout-success-hover);
  border-color: var(--wao-doc-callout-success-accent);
}

.wao-callout[data-callout='warning'] .wao-callout-trigger:hover,
.wao-callout[data-callout='warning'] .wao-callout-trigger:focus-visible {
  background: var(--wao-doc-callout-warning-hover);
  border-color: var(--wao-doc-callout-warning-border);
}

.wao-callout[data-callout='warning'] .wao-callout-trigger[aria-expanded='true'] {
  background: var(--wao-doc-callout-warning-hover);
  border-color: var(--wao-doc-callout-warning-accent);
}

.wao-callout[data-callout='danger'] .wao-callout-trigger:hover,
.wao-callout[data-callout='danger'] .wao-callout-trigger:focus-visible {
  background: var(--wao-doc-callout-danger-hover);
  border-color: var(--wao-doc-callout-danger-border);
}

.wao-callout[data-callout='danger'] .wao-callout-trigger[aria-expanded='true'] {
  background: var(--wao-doc-callout-danger-hover);
  border-color: var(--wao-doc-callout-danger-accent);
}

.wao-callout-trigger:focus-visible {
  box-shadow: var(--wao-focus-ring);
}

.wao-callout-body {
  flex: 1;
  min-width: 0;
}

.wao-callout-body :deep(> :first-child) {
  margin-top: 0;
}

.wao-callout-body :deep(> :last-child) {
  margin-bottom: 0;
}

.wao-callout-picker {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 4px;
}

.wao-callout-choice {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 3px;
  padding: 6px 4px;
  border: 1px solid transparent;
  border-radius: var(--wao-radius-control);
  background: transparent;
  color: var(--wao-text);
  font-family: var(--wao-font);
  font-size: var(--wao-font-caption);
  cursor: pointer;
  transition: background-color 0.12s ease, border-color 0.12s ease;
}

.wao-callout-choice i {
  font-size: var(--wao-font-section);
}

.wao-callout-choice.is-info i {
  color: var(--wao-doc-callout-info-icon);
}

.wao-callout-choice.is-success i {
  color: var(--wao-doc-callout-success-icon);
}

.wao-callout-choice.is-warning i {
  color: var(--wao-doc-callout-warning-icon);
}

.wao-callout-choice.is-danger i {
  color: var(--wao-doc-callout-danger-icon);
}

.wao-callout-choice.is-info:hover,
.wao-callout-choice.is-info.active {
  background: var(--wao-doc-callout-info-bg);
  border-color: var(--wao-doc-callout-info-border);
}

.wao-callout-choice.is-success:hover,
.wao-callout-choice.is-success.active {
  background: var(--wao-doc-callout-success-bg);
  border-color: var(--wao-doc-callout-success-border);
}

.wao-callout-choice.is-warning:hover,
.wao-callout-choice.is-warning.active {
  background: var(--wao-doc-callout-warning-bg);
  border-color: var(--wao-doc-callout-warning-border);
}

.wao-callout-choice.is-danger:hover,
.wao-callout-choice.is-danger.active {
  background: var(--wao-doc-callout-danger-bg);
  border-color: var(--wao-doc-callout-danger-border);
}

.wao-callout-choice.active {
  font-weight: 600;
}

.wao-callout-choice:focus-visible {
  outline: none;
  box-shadow: var(--wao-focus-ring);
}
</style>
