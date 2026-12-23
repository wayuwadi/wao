<script setup lang="ts">
import { onMounted, ref, watch } from 'vue'
import { useToastHost, dismissToast, pauseToast, runToastAction } from '@/composables/toast'

const host = useToastHost()
const hostEl = ref<HTMLElement>()
const nativePopover =
  typeof HTMLElement !== 'undefined' && typeof HTMLElement.prototype.showPopover === 'function'

function syncTopLayer() {
  const el = hostEl.value
  if (!nativePopover || !el || !el.isConnected) return
  try {
    if (!host.items.length) {
      if (el.matches(':popover-open')) el.hidePopover()
      return
    }
    if (el.matches(':popover-open')) el.hidePopover()
    el.showPopover()
  } catch {
    /* 降级依赖 --wao-z-toast 层级。 */
  }
}

onMounted(syncTopLayer)
watch(
  () => host.items.map((item) => `${item.id}:${item.text}`).join('|'),
  syncTopLayer,
  { flush: 'post' },
)
</script>

<template>
  <div
    ref="hostEl"
    class="toast-host"
    :popover="nativePopover ? 'manual' : undefined"
    aria-label="操作提示"
  >
    <div v-for="t in host.items" :key="t.id" class="toast" :class="{ error: t.tone === 'error' }"
      :role="t.tone === 'error' ? 'alert' : 'status'" aria-atomic="true"
      @mouseenter="pauseToast(t.id, 'pointer', true)" @mouseleave="pauseToast(t.id, 'pointer', false)"
      @focusin="pauseToast(t.id, 'focus', true)" @focusout="pauseToast(t.id, 'focus', false)">
      <i :class="t.icon" aria-hidden="true"></i>
      <span><b v-if="t.tone === 'error'">需要处理：</b>{{ t.text }}</span>
      <button v-if="t.action" class="toast-action" :disabled="t.busy" @click="runToastAction(t.id)">{{ t.busy ? '处理中…' : t.action.label }}</button>
      <button type="button" aria-label="关闭这条操作提示" @click="dismissToast(t.id)"><span aria-hidden="true">×</span></button>
    </div>
  </div>
</template>

<style scoped>
.toast-host { position: fixed; inset: auto; top: 10px; left: 50%; transform: translateX(-50%); z-index: var(--wao-z-toast, 4200); margin: 0; padding: 0; border: 0; background: transparent; display: flex; flex-direction: column; align-items: center; gap: 6px; width: min(560px, calc(100vw - 24px)); max-height: 45dvh; overflow-y: auto; pointer-events: none; }
.toast-host[popover]:not(:popover-open) { display: none; }
.toast { display: flex; align-items: center; gap: 8px; box-sizing: border-box; max-width: 100%; flex-shrink: 0; border: 1px solid var(--wao-cal-toast-border); background: var(--wao-cal-toast-bg); color: var(--wao-cal-toast-text); border-radius: var(--wao-radius-control); padding: 7px 12px 7px 14px; font-size: var(--wao-font-help); font-weight: 500; line-height: 1.4; box-shadow: var(--wao-cal-toast-shadow); animation: waoToast .2s ease; pointer-events: auto; }
.toast.error { border-color: var(--wao-danger-line); background: var(--wao-danger-bg); color: var(--wao-danger-strong); }
.toast span { min-width: 0; overflow-wrap: anywhere; }
.toast > i { font-size: var(--wao-font-card-title); color: var(--wao-cal-toast-icon); flex: none; line-height: 1; }
.toast.error > i { color: var(--wao-danger); }
.toast b { font-weight: 600; }
.toast button { flex: none; display: grid; place-items: center; border: 0; border-radius: var(--wao-radius-checkbox); width: 24px; height: 24px; font-size: var(--wao-font-card-title); background: transparent; color: var(--wao-text-3); cursor: pointer; }
.toast button:hover { background: var(--wao-cal-sidebar-hover); color: var(--wao-cal-text); }
.toast button:focus-visible { outline: 2px solid var(--wao-primary); outline-offset: 1px; }
.toast .toast-action { width: auto; min-height: 24px; height: auto; padding: 0 8px; font: inherit; font-size: var(--wao-font-help); font-weight: 500; color: var(--wao-primary-text); text-decoration: none; }
.toast .toast-action:hover { background: var(--wao-primary-soft); color: var(--wao-primary-text); }
.toast.error .toast-action { color: var(--wao-danger-strong); }
@media (prefers-reduced-motion: reduce) { .toast { animation: none; } }
</style>
