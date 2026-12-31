<script setup lang="ts">
withDefaults(
  defineProps<{
    size?: 'xs' | 'sm'
  }>(),
  {
    size: 'sm',
  },
)
</script>

<template>
  <span class="wao-typing-dots" :class="`is-${size}`" aria-hidden="true">
    <span class="wao-typing-dot" />
    <span class="wao-typing-dot" />
    <span class="wao-typing-dot" />
  </span>
</template>

<style scoped>
.wao-typing-dots {
  display: inline-flex;
  align-items: center;
  gap: 2.5px;
  flex: none;
  line-height: 1;
}

.wao-typing-dots.is-xs {
  gap: 2px;
}

.wao-typing-dot {
  width: 4px;
  height: 4px;
  border-radius: 50%;
  background: var(--wao-typing-dot);
  opacity: 0.45;
}

.wao-typing-dots.is-xs .wao-typing-dot {
  width: 3.5px;
  height: 3.5px;
}

.wao-typing-dot:nth-child(1) {
  opacity: 0.45;
}

.wao-typing-dot:nth-child(2) {
  opacity: 0.72;
}

.wao-typing-dot:nth-child(3) {
  opacity: 1;
}
</style>
