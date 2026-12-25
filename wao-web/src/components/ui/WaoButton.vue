<script setup lang="ts">
withDefaults(
  defineProps<{
    variant?: 'primary' | 'secondary' | 'ghost' | 'danger' | 'success'
    size?: 'default' | 'small' | 'sm'
    type?: 'button' | 'submit' | 'reset'
    disabled?: boolean
    loading?: boolean
  }>(),
  { variant: 'secondary', size: 'default', type: 'button', disabled: false, loading: false },
)
</script>
<template>
  <button
    class="wao-button"
    :class="[`wao-button--${variant}`, (size === 'small' || size === 'sm') && 'wao-button--small']"
    :type="type"
    :disabled="disabled || loading"
    :aria-busy="loading || undefined"
  >
    <i v-if="loading" class="ri-loader-4-line" aria-hidden="true"></i><slot />
  </button>
</template>
<style scoped>
.wao-button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: var(--wao-space-1);
  flex-shrink: 0;
  min-height: var(--wao-control-height);
  padding: 8px 16px;
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-card);
  color: var(--wao-text);
  font-size: var(--wao-font-body);
  line-height: 1.5;
  white-space: nowrap;
  cursor: pointer;
}
.wao-button--small {
  min-height: 28px;
  padding: 3px 10px;
  font-size: var(--wao-font-caption);
  line-height: 1.4;
}
.wao-button:hover:not(:disabled),
.wao-button:focus-visible:not(:disabled) {
  background: var(--wao-bg-hover);
  color: var(--wao-text);
}
.wao-button:focus-visible:not(:disabled) {
  outline: 2px solid var(--wao-primary);
  outline-offset: 2px;
}
.wao-button--primary {
  color: var(--wao-on-primary);
  background: var(--wao-primary);
  border-color: var(--wao-primary);
}
.wao-button--primary:hover:not(:disabled),
.wao-button--primary:focus-visible:not(:disabled) {
  color: var(--wao-on-primary);
  background: var(--wao-primary-hover);
  border-color: var(--wao-primary-hover);
}
.wao-button--ghost {
  background: transparent;
  border-color: transparent;
  color: var(--wao-primary-text);
}
.wao-button--ghost:hover:not(:disabled),
.wao-button--ghost:focus-visible:not(:disabled) {
  background: var(--wao-bg-hover);
  border-color: transparent;
  color: var(--wao-primary-text);
}
.wao-button--danger {
  background: var(--wao-danger-bg);
  color: var(--wao-danger-strong);
  border-color: var(--wao-danger-line);
}
.wao-button--danger:hover:not(:disabled),
.wao-button--danger:focus-visible:not(:disabled) {
  background: var(--wao-danger-bg);
  color: var(--wao-danger-strong);
  border-color: var(--wao-danger-strong);
}
.wao-button--success {
  color: var(--wao-on-primary);
  background: var(--wao-note-save);
  border-color: var(--wao-note-save);
}
.wao-button--success:hover:not(:disabled),
.wao-button--success:focus-visible:not(:disabled) {
  color: var(--wao-on-primary);
  background: var(--wao-note-save-hover);
  border-color: var(--wao-note-save-hover);
}
.wao-button i {
  font-size: 16px;
}
.wao-button--small i {
  font-size: var(--wao-font-body);
}
.wao-button[aria-busy='true'] i {
  animation: wao-button-spin 1s linear infinite;
}
@keyframes wao-button-spin {
  to {
    transform: rotate(360deg);
  }
}
@media (pointer: coarse) {
  .wao-button {
    min-height: 44px;
  }
  .wao-button--small {
    min-height: 36px;
    padding: 6px 12px;
  }
}
@media (prefers-reduced-motion: reduce) {
  .wao-button[aria-busy='true'] i {
    animation: none;
  }
}
</style>
