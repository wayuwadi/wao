<script setup lang="ts">
import { ref, watch } from 'vue'
import { useOverlayDismiss } from '@/composables/overlayDismiss'

const props = defineProps<{
  open: boolean
  anchorEl: HTMLElement | null
  label: string
  title: string
  hint?: string
  wide?: boolean
  page: string
  busy?: boolean
}>()
const emit = defineEmits<{
  close: []
  navigate: []
  'pointer-enter': []
  'pointer-leave': []
  'focus-change': [focused: boolean]
}>()
const panel = ref<HTMLElement>()
function position(event?: Event) {
  const el = panel.value
  if (!el || !props.anchorEl || (event?.target instanceof Node && el.contains(event.target))) return
  const rect = props.anchorEl.getBoundingClientRect()
  el.style.top = Math.max(12, Math.min(rect.top - 8, window.innerHeight - el.offsetHeight - 12)) + 'px'
  el.style.left = Math.max(12, Math.min(rect.right + 10, window.innerWidth - el.offsetWidth - 12)) + 'px'
}
watch([panel, () => props.open, () => props.anchorEl], ([el, open], _, cleanup) => {
  if (!el || !open) return
  position()
  const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => position()) : undefined
  observer?.observe(el)
  window.addEventListener('resize', position)
  window.addEventListener('scroll', position, true)
  cleanup(() => {
    observer?.disconnect()
    window.removeEventListener('resize', position)
    window.removeEventListener('scroll', position, true)
  })
}, { flush: 'post' })

useOverlayDismiss(() => props.open, () => {
  if (props.busy) return
  emit('close')
  props.anchorEl?.focus({ preventScroll: true })
}, event => {
  const target = event.target
  if (props.busy || !(target instanceof Element) || panel.value?.contains(target) || props.anchorEl?.contains(target)) return
  if (target.closest('[role="listbox"], [role="menu"], [role="dialog"]')) return
  emit('close')
})
</script>

<template>
  <Teleport to="body">
    <section v-show="open" ref="panel" :data-active="open || undefined" tabindex="-1" class="nav-quick-popover" :class="{ wide }" role="dialog" :aria-label="label"
      @mouseenter="emit('pointer-enter')" @mouseleave="emit('pointer-leave')"
      @focusin="emit('focus-change', true)"
      @focusout="emit('focus-change', panel?.contains($event.relatedTarget as Node | null) ?? false)">
      <header class="nav-quick-header">
        <div class="nav-quick-heading">
          <span class="nav-quick-title">{{ title }}</span>
          <span v-if="hint" class="nav-quick-total">{{ hint }}</span>
        </div>
        <button type="button" class="nav-quick-enter-all" :disabled="busy" @click="emit('navigate')">
          打开{{ page }}页 <i class="ri-arrow-right-s-line" aria-hidden="true" />
        </button>
      </header>
      <slot />
    </section>
  </Teleport>
</template>

<style scoped>
.nav-quick-popover {
  position: fixed;
  z-index: 1200;
  width: min(376px, calc(100vw - 92px));
  max-height: min(480px, calc(100dvh - 24px));
  display: flex;
  flex-direction: column;
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-card);
  background: var(--wao-bg-card);
  color: var(--wao-text);
  box-shadow: var(--wao-shadow-pop-2);
  font-family: var(--wao-font);
  font-size: var(--wao-font-body);
  line-height: var(--wao-line-body);
  animation: waoPop 0.16s ease-out;
}
.nav-quick-popover.wide {
  width: min(600px, calc(100vw - 92px));
}
.nav-quick-popover::before {
  content: '';
  position: absolute;
  top: 0;
  bottom: 0;
  left: -14px;
  width: 14px;
}
.nav-quick-header {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--wao-space-1);
  padding: 10px 14px;
  border-bottom: 1px solid var(--wao-divider);
}
.nav-quick-heading {
  display: flex;
  align-items: baseline;
  gap: var(--wao-space-1);
}
.nav-quick-title {
  font-size: var(--wao-font-body);
  font-weight: var(--wao-weight-heading);
  color: var(--wao-text);
}
.nav-quick-total {
  font-size: var(--wao-font-caption);
  color: var(--wao-text-3);
}
.nav-quick-enter-all {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  border: 0;
  background: transparent;
  padding: 3px 6px;
  border-radius: var(--wao-radius-control);
  color: var(--wao-primary-text);
  font-size: var(--wao-font-caption);
  font-weight: 500;
  cursor: pointer;
}
.nav-quick-enter-all:hover {
  background: var(--wao-primary-soft);
}
@media (max-width: 460px) {
  .nav-quick-popover.wide .nav-quick-total { display: none; }
}
@media (prefers-reduced-motion: reduce) {
  .nav-quick-popover { animation: none; }
}
</style>
