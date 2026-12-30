<script setup lang="ts">
import { computed, onActivated, onBeforeUnmount, onDeactivated, onMounted } from 'vue'
import { useTodoUndoStore } from '@/stores/todoUndo'

const props = withDefaults(defineProps<{ elevated?: boolean }>(), { elevated: false })
const undo = useTodoUndoStore()
const entry = computed(() => undo.top)
const entryIcon = computed(() => {
  if (entry.value?.kind === 'batch') {
    return entry.value.batchAction === 'reschedule' ? 'ri-calendar-check-line' : 'ri-checkbox-multiple-line'
  }
  return 'ri-checkbox-circle-fill'
})
const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/i.test(navigator.platform || navigator.userAgent)
const shortcutLabel = isMac ? '⌘Z' : 'Ctrl+Z'
let listening = false

const EDITABLE = 'input,textarea,select,[contenteditable]:not([contenteditable="false"]),[role="textbox"],.ProseMirror,.cm-editor'
function inEditable(target: EventTarget | null) {
  const hit = (node: unknown) => node instanceof Element && !!node.closest(EDITABLE)
  return hit(target) || hit(typeof document === 'undefined' ? null : document.activeElement)
}

/** 仅在 TODO 视图活跃、栈非空、焦点不在任何文本编辑环境、未处于输入法组合态时响应。 */
function onKeydown(event: KeyboardEvent) {
  if (event.key.toLowerCase() !== 'z' || event.shiftKey || event.altKey || event.isComposing || event.repeat || event.defaultPrevented) return
  if (isMac ? !event.metaKey || event.ctrlKey : !event.ctrlKey || event.metaKey) return
  if (!undo.top || undo.busy || inEditable(event.target)) return
  event.preventDefault()
  void undo.undo()
}
function attach() { if (!listening) { window.addEventListener('keydown', onKeydown); listening = true } }
function detach() { if (listening) { window.removeEventListener('keydown', onKeydown); listening = false } }
onMounted(attach)
onActivated(attach)
onDeactivated(detach)
onBeforeUnmount(() => { detach(); undo.clear() })
</script>

<template>
  <Teleport to="body">
    <div v-if="entry" class="todo-undo-bar" :class="{ 'is-elevated': props.elevated }" role="status" aria-live="polite"
      @mouseenter="undo.pause('pointer', true)" @mouseleave="undo.pause('pointer', false)"
      @focusin="undo.pause('focus', true)" @focusout="undo.pause('focus', false)">
      <i :class="[entryIcon, 'todo-undo-icon']" aria-hidden="true" />
      <span v-if="entry.kind === 'batch'" class="todo-undo-text" :title="entry.title"><span class="todo-undo-title">{{ entry.title }}</span></span>
      <span v-else class="todo-undo-text" :title="entry.title">已完成「<span class="todo-undo-title">{{ entry.title }}</span>」</span>
      <button type="button" class="todo-undo-action" :disabled="undo.busy" :title="`撤回（${shortcutLabel}）`" @click="undo.undo()">
        {{ undo.busy ? '撤回中…' : '撤回' }}
      </button>
      <button type="button" class="todo-undo-close" aria-label="关闭撤回提示" @click="undo.dismiss()"><span aria-hidden="true">×</span></button>
    </div>
  </Teleport>
</template>

<style scoped>
.todo-undo-bar {
  position: fixed; z-index: var(--wao-z-popover); left: 50%; transform: translateX(-50%);
  bottom: calc(var(--wao-space-4) + env(safe-area-inset-bottom));
  display: flex; align-items: center; gap: var(--wao-space-1); box-sizing: border-box;
  width: max-content; max-width: min(520px, calc(100vw - var(--wao-space-3)));
  padding: var(--wao-space-1) var(--wao-space-1) var(--wao-space-1) var(--wao-space-2);
  border: 1px solid var(--wao-line-control); border-radius: var(--wao-radius-card);
  background: var(--wao-bg-card); box-shadow: var(--wao-shadow-pop); color: var(--wao-text);
  font: 400 var(--wao-font-body)/1.5 var(--wao-font);
}
.todo-undo-bar.is-elevated {
  bottom: calc(76px + env(safe-area-inset-bottom));
}
.todo-undo-icon { flex: none; color: var(--wao-primary-text); }
.todo-undo-text { display: flex; min-width: 0; white-space: nowrap; }
.todo-undo-title { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
.todo-undo-bar button { flex: none; border: 0; background: transparent; color: var(--wao-text-3); cursor: pointer; font: inherit; border-radius: var(--wao-radius-control); }
.todo-undo-bar button:focus-visible { outline: 2px solid var(--wao-primary); outline-offset: 2px; }
.todo-undo-action { min-height: 30px; padding: 0 var(--wao-space-2); background: var(--wao-primary-soft); color: var(--wao-primary-text) !important; font-weight: var(--wao-weight-heading); }
.todo-undo-action:hover:not(:disabled) { background: var(--wao-bg-hover); }
.todo-undo-action:disabled { opacity: .6; cursor: default; }
.todo-undo-close { width: 28px; height: 28px; display: grid; place-items: center; }
.todo-undo-close:hover { background: var(--wao-bg-hover); color: var(--wao-text); }
@media (max-width: 760px) {
  .todo-undo-bar { bottom: calc(54px + var(--wao-space-4) + env(safe-area-inset-bottom)); }
  .todo-undo-bar.is-elevated { bottom: calc(116px + env(safe-area-inset-bottom)); }
}
</style>
