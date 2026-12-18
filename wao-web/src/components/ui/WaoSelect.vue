<script setup lang="ts">
import { computed, nextTick, ref, useId } from 'vue'
import WaoPopover from './WaoPopover.vue'

export interface WaoSelectOption<T extends string | number = string> {
  value: T
  label: string
  selectedLabel?: string
  description?: string
  icon?: string
  disabled?: boolean
}

const props = withDefaults(defineProps<{
  modelValue?: string | number | null
  options: readonly WaoSelectOption<string | number>[]
  id?: string
  ariaLabel?: string
  ariaDescribedby?: string
  title?: string
  placeholder?: string
  disabled?: boolean
  size?: 'default' | 'compact'
  align?: 'start' | 'end'
  menuWidth?: string
  block?: boolean
  preserveFocus?: boolean
}>(), {
  placeholder: '请选择',
  disabled: false,
  size: 'default',
  align: 'start',
  block: undefined,
  preserveFocus: false,
})

const emit = defineEmits<{
  'update:modelValue': [value: any]
  change: [value: any]
}>()

const trigger = ref<HTMLButtonElement | null>(null)
const listEl = ref<HTMLElement | null>(null)
const open = ref(false)
const computedMenuWidth = ref('220px')
const listboxId = `wao-select-list-${useId()}`

const isBlock = computed(() => props.block ?? props.size !== 'compact')
const current = computed(() => props.options.find(item => item.value === props.modelValue) ?? null)
const displayLabel = computed(() => current.value?.selectedLabel ?? current.value?.label ?? props.placeholder)

function syncWidth() {
  if (props.menuWidth) {
    computedMenuWidth.value = props.menuWidth
    return
  }
  const rect = trigger.value?.getBoundingClientRect()
  const width = Math.max(168, Math.min(360, Math.round(rect?.width ?? 220)))
  computedMenuWidth.value = `${width}px`
}

function optionButtons(): HTMLButtonElement[] {
  return [...(listEl.value?.querySelectorAll<HTMLButtonElement>('button[role="option"]:not(:disabled)') ?? [])]
}

async function openMenu(focusTarget: 'selected' | 'first' | 'last' = 'selected') {
  if (props.disabled) return
  syncWidth()
  open.value = true
  if (props.preserveFocus) return
  await nextTick()
  const buttons = optionButtons()
  if (!buttons.length) return
  const target = focusTarget === 'first'
    ? buttons[0]
    : focusTarget === 'last'
      ? buttons[buttons.length - 1]
      : buttons.find(button => button.getAttribute('aria-selected') === 'true') ?? buttons[0]
  target?.scrollIntoView?.({ block: 'center' })
  target?.focus({ preventScroll: true })
}

function closeMenu(restoreFocus = false) {
  open.value = false
  if (restoreFocus && !props.preserveFocus) trigger.value?.focus({ preventScroll: true })
}

function toggle() {
  if (props.disabled) return
  if (open.value) closeMenu(false)
  else void openMenu('selected')
}

function selectOption(option: WaoSelectOption<string | number>) {
  if (option.disabled) return
  open.value = false
  if (option.value !== props.modelValue) {
    emit('update:modelValue', option.value)
    emit('change', option.value)
  }
  if (!props.preserveFocus) trigger.value?.focus({ preventScroll: true })
}

function onTriggerKeydown(event: KeyboardEvent) {
  if (props.disabled) return
  if (event.key === 'ArrowDown' || event.key === 'Enter' || event.key === ' ') {
    event.preventDefault()
    void openMenu(event.key === 'ArrowDown' ? 'selected' : 'selected')
  } else if (event.key === 'ArrowUp') {
    event.preventDefault()
    void openMenu('last')
  }
}

function onListKeydown(event: KeyboardEvent) {
  const buttons = optionButtons()
  if (!buttons.length) return
  const currentIndex = buttons.findIndex(button => button === document.activeElement)
  if (event.key === 'ArrowDown') {
    event.preventDefault()
    buttons[(currentIndex + 1 + buttons.length) % buttons.length]?.focus()
  } else if (event.key === 'ArrowUp') {
    event.preventDefault()
    buttons[(currentIndex - 1 + buttons.length) % buttons.length]?.focus()
  } else if (event.key === 'Home') {
    event.preventDefault()
    buttons[0]?.focus()
  } else if (event.key === 'End') {
    event.preventDefault()
    buttons[buttons.length - 1]?.focus()
  } else if (event.key === 'Tab') {
    closeMenu(false)
  }
}
</script>

<template>
  <span class="wao-select" :class="{ block: isBlock, compact: size === 'compact', open, disabled }">
    <button
      :id="id"
      ref="trigger"
      type="button"
      class="wao-select-trigger"
      role="combobox"
      aria-haspopup="listbox"
      :aria-expanded="open"
      :aria-controls="open ? listboxId : undefined"
      :aria-label="ariaLabel"
      :aria-describedby="ariaDescribedby"
      :data-value="modelValue ?? ''"
      :title="title || displayLabel"
      :disabled="disabled"
      @mousedown="preserveFocus ? $event.preventDefault() : undefined"
      @click.stop="toggle"
      @keydown="onTriggerKeydown"
    >
      <span class="wao-select-value" :class="{ placeholder: !current }">
        <i v-if="current?.icon" :class="current.icon" class="wao-select-icon" aria-hidden="true" />
        <span class="wao-select-text">{{ displayLabel }}</span>
      </span>
      <i class="ri-arrow-down-s-line wao-select-caret" aria-hidden="true" />
    </button>
    <WaoPopover
      v-if="open && trigger"
      :anchor="trigger"
      :width="computedMenuWidth"
      :align-start="align !== 'end'"
      class="wao-select-popover"
      @close="open = false"
    >
      <div
        :id="listboxId"
        ref="listEl"
        class="wao-select-list"
        role="listbox"
        :aria-label="ariaLabel || placeholder"
        @keydown="onListKeydown"
      >
        <button
          v-for="option in options"
          :key="String(option.value)"
          type="button"
          class="wao-select-option"
          role="option"
          :aria-selected="option.value === modelValue"
          :disabled="option.disabled"
          @mousedown="preserveFocus ? $event.preventDefault() : undefined"
          @click="selectOption(option)"
        >
          <i v-if="option.icon" :class="option.icon" class="wao-select-opt-icon" aria-hidden="true" />
          <span class="wao-select-opt-copy">
            <span class="wao-select-opt-label">{{ option.label }}</span>
            <small v-if="option.description" class="wao-select-opt-desc">{{ option.description }}</small>
          </span>
          <i v-if="option.value === modelValue" class="ri-check-line wao-select-check" aria-hidden="true" />
        </button>
      </div>
    </WaoPopover>
  </span>
</template>

<style scoped>
.wao-select {
  display: inline-flex;
  min-width: 0;
  max-width: 100%;
}
.wao-select.block {
  display: flex;
  width: 100%;
}
.wao-select-trigger {
  display: inline-flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--wao-space-1);
  width: 100%;
  min-width: 0;
  min-height: var(--wao-control-height);
  padding: 0 10px 0 12px;
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-card);
  color: var(--wao-text);
  font: inherit;
  font-size: var(--wao-font-body);
  line-height: 1.4;
  text-align: left;
  cursor: pointer;
  transition: border-color .14s ease, background-color .14s ease;
}
.wao-select.compact .wao-select-trigger {
  min-height: 32px;
  padding: 0 8px 0 10px;
  font-size: var(--wao-font-help);
}
.wao-select-trigger:hover:not(:disabled) {
  border-color: var(--wao-line-strong);
  background: var(--wao-bg-hover);
}
.wao-select.open .wao-select-trigger,
.wao-select-trigger:focus-visible {
  border-color: var(--wao-primary);
  outline: none;
}
.wao-select-trigger:focus-visible {
  outline: 2px solid var(--wao-primary);
  outline-offset: 2px;
}
.wao-select-trigger:disabled {
  opacity: .55;
  cursor: not-allowed;
}
.wao-select-value {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  flex: 1;
}
.wao-select-value.placeholder {
  color: var(--wao-text-3);
}
.wao-select-icon {
  flex: none;
  color: var(--wao-text-3);
  font-size: var(--wao-font-body);
}
.wao-select-text {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.wao-select-caret {
  flex: none;
  color: var(--wao-text-3);
  font-size: var(--wao-font-section);
  transition: transform .16s ease;
}
.wao-select.open .wao-select-caret {
  transform: rotate(180deg);
  color: var(--wao-primary-text);
}
.wao-select-list {
  display: flex;
  flex-direction: column;
  gap: 2px;
  max-height: 280px;
  overflow-y: auto;
}
.wao-select-option {
  display: flex;
  align-items: center;
  gap: var(--wao-space-1);
  width: 100%;
  min-height: 34px;
  padding: 6px 10px;
  border: 0;
  border-radius: var(--wao-radius-control);
  background: transparent;
  color: var(--wao-text);
  font: inherit;
  font-size: var(--wao-font-body);
  line-height: 1.4;
  text-align: left;
  cursor: pointer;
  transition: background-color .12s ease, color .12s ease;
}
.wao-select-option:hover:not(:disabled),
.wao-select-option:focus-visible {
  background: var(--wao-bg-hover);
  outline: none;
}
.wao-select-option[aria-selected='true'] {
  background: var(--wao-primary-soft);
  color: var(--wao-primary-text);
  font-weight: var(--wao-weight-heading);
}
.wao-select-option:disabled {
  opacity: .45;
  cursor: not-allowed;
}
.wao-select-opt-icon {
  flex: none;
  color: var(--wao-text-3);
  font-size: var(--wao-font-section);
}
.wao-select-option[aria-selected='true'] .wao-select-opt-icon {
  color: var(--wao-primary-text);
}
.wao-select-opt-copy {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
  flex: 1;
}
.wao-select-opt-label {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.wao-select-opt-desc {
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
  font-weight: 400;
  white-space: normal;
  line-height: 1.4;
}
.wao-select-check {
  flex: none;
  color: var(--wao-primary-text);
  font-size: var(--wao-font-section);
}
@media (pointer: coarse) {
  .wao-select-trigger,
  .wao-select.compact .wao-select-trigger,
  .wao-select-option {
    min-height: 44px;
  }
}
</style>
