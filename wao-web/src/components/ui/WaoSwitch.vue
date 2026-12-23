<script setup lang="ts">
import { computed, nextTick, useAttrs, type StyleValue } from 'vue'

/** 统一 36×21px 滑动开关：原生复选框承载 role="switch"，Space 由浏览器处理，Enter 在此补齐。 */
defineOptions({ inheritAttrs: false })
const props = withDefaults(defineProps<{ modelValue?: boolean; disabled?: boolean }>(), {
  modelValue: false,
  disabled: false,
})
const emit = defineEmits<{ 'update:modelValue': [value: boolean] }>()
const attrs = useAttrs()
const inputAttrs = computed(() => {
  const { class: _class, style: _style, ...rest } = attrs
  return rest
})

function onChange(event: Event) {
  const input = event.target as HTMLInputElement
  emit('update:modelValue', input.checked)
  // 父级拒绝更新（保存中、校验失败）时，开关回到受控值。
  void nextTick(() => { input.checked = props.modelValue })
}
function onEnter(event: KeyboardEvent) {
  if (event.isComposing || props.disabled) return
  event.preventDefault()
  emit('update:modelValue', !props.modelValue)
}
</script>

<template>
  <span class="wao-switch" :class="[attrs.class, { 'is-disabled': disabled }]" :style="attrs.style as StyleValue">
    <input
      v-bind="inputAttrs"
      type="checkbox"
      role="switch"
      class="wao-switch-input"
      :checked="modelValue"
      :aria-checked="modelValue"
      :disabled="disabled"
      @change="onChange"
      @keydown.enter="onEnter"
    />
    <span class="wao-switch-track" aria-hidden="true"></span>
  </span>
</template>

<style scoped>
.wao-switch {
  position: relative;
  display: inline-block;
  flex-shrink: 0;
  width: 36px;
  height: 21px;
  vertical-align: middle;
}
.wao-switch-input {
  position: absolute;
  inset: 0;
  z-index: 1;
  width: 100%;
  height: 100%;
  margin: 0;
  opacity: 0;
  cursor: pointer;
}
.wao-switch-track {
  display: block;
  width: 36px;
  height: 21px;
  border-radius: var(--wao-radius-pill);
  background: var(--wao-text-weak);
  pointer-events: none;
  transition: background-color 0.15s;
}
.wao-switch-track::after {
  content: '';
  position: absolute;
  top: 3px;
  left: 3px;
  width: 15px;
  height: 15px;
  border-radius: 50%;
  background: var(--wao-bg-card);
  transition: transform 0.15s;
}
.wao-switch-input:checked + .wao-switch-track {
  background: var(--wao-primary);
}
.wao-switch-input:checked + .wao-switch-track::after {
  transform: translateX(15px);
  background: var(--wao-on-primary);
}
.wao-switch-input:focus-visible + .wao-switch-track {
  outline: 2px solid var(--wao-primary);
  outline-offset: 3px;
}
.wao-switch-input:disabled {
  cursor: default;
}
.wao-switch-input:disabled + .wao-switch-track {
  opacity: 0.5;
}
@media (prefers-reduced-motion: reduce) {
  .wao-switch-track,
  .wao-switch-track::after {
    transition: none;
  }
}
</style>
