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
  opacity: 0.42;
  animation: wao-typing-bounce 1.2s ease-in-out infinite;
}

.wao-typing-dots.is-xs .wao-typing-dot {
  width: 3.5px;
  height: 3.5px;
}

.wao-typing-dot:nth-child(2) {
  animation-delay: 0.16s;
}

.wao-typing-dot:nth-child(3) {
  animation-delay: 0.32s;
}

@keyframes wao-typing-bounce {
  0%,
  80%,
  100% {
    transform: translateY(0);
    opacity: 0.42;
  }
  40% {
    transform: translateY(-2.5px);
    opacity: 1;
  }
}

@media (prefers-reduced-motion: reduce) {
  .wao-typing-dot {
    animation: none;
    transform: none;
  }
  .wao-typing-dot:nth-child(1) {
    opacity: 0.55;
  }
  .wao-typing-dot:nth-child(2) {
    opacity: 0.78;
  }
  .wao-typing-dot:nth-child(3) {
    opacity: 1;
  }
}
</style>
