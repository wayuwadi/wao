<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
import { useOverlayDismiss } from '@/composables/overlayDismiss'
import { useMobileVisualViewport } from '@/composables/mobileVisualViewport'
import { availableInDialog, focusDialog } from '@/utils/dialogFocus'
const props = withDefaults(
  defineProps<{
    title: string
    titleMaxLines?: number
    description?: string
    width?: string
    height?: string
    embedded?: boolean
    theme?: 'light' | 'dark'
    icon?: string
    showIcon?: boolean
    closeDisabled?: boolean
    maskClosable?: boolean
    appearance?: 'default' | 'compact' | 'palette' | 'frameless'
  }>(),
  { description: '', width: '1000px', height: 'min(760px, calc(100dvh - 48px))', embedded: false, icon: 'ri-sparkling-2-line', showIcon: undefined, closeDisabled: false, maskClosable: true, appearance: 'default' },
)
const emit = defineEmits<{ close: [] }>()
const cleanDescription = computed(() => {
  const desc = props.description.trim()
  return desc && desc !== props.title.trim() ? desc : ''
})
const dialog = ref<HTMLElement>()
let pointerStartedInside = false
const { fullscreenStyle } = useMobileVisualViewport('settings')
const trigger = document.activeElement instanceof HTMLElement ? document.activeElement : null
const dismiss = useOverlayDismiss(
  () => !props.embedded,
  () => { if (!props.closeDisabled) emit('close') },
)
function onMaskPointerDown(event: Event) {
  pointerStartedInside = event.target !== event.currentTarget
}
function outside() {
  if (pointerStartedInside) {
    pointerStartedInside = false
    return
  }
  if (props.maskClosable && !props.closeDisabled && dismiss.isTopmost()) emit('close')
}
function trap(event: KeyboardEvent) {
  // 编辑器缩进和内层浮层已经消费的 Tab 不交给外层再次处理。
  if (props.embedded || event.defaultPrevented || !dismiss.isTopmost()) return
  if (event.key !== 'Tab') return
  const items = [
    ...(dialog.value?.querySelectorAll<HTMLElement>(
      'a[href], button:not(:disabled), select:not(:disabled), input:not(:disabled), textarea:not(:disabled), [contenteditable="true"], [tabindex]',
    ) ?? []),
  ].filter((item) => {
    return item.tabIndex >= 0 && availableInDialog(item, dialog.value!)
  }).sort((a, b) => {
    const aOrder = a.tabIndex > 0 ? a.tabIndex : Infinity
    const bOrder = b.tabIndex > 0 ? b.tabIndex : Infinity
    if (aOrder !== bOrder) return aOrder - bOrder
    return a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1
  })
  const first = items[0],
    last = items[items.length - 1]
  if (!first) {
    event.preventDefault()
    dialog.value?.focus()
  } else if (!items.includes(document.activeElement as HTMLElement)) {
    event.preventDefault()
    ;(event.shiftKey ? last : first)?.focus()
  } else if (event.shiftKey && document.activeElement === first) {
    event.preventDefault()
    last?.focus()
  } else if (!event.shiftKey && document.activeElement === last) {
    event.preventDefault()
    first?.focus()
  }
}
let stopWaiting: (() => void) | undefined
onMounted(async () => {
  if (props.embedded) return
  await nextTick()
  if (dialog.value) stopWaiting = focusDialog(dialog.value, dismiss.isTopmost)
})
onBeforeUnmount(() => {
  stopWaiting?.()
  if (!props.embedded && trigger?.isConnected && (dialog.value?.contains(document.activeElement) || document.activeElement === document.body)) {
    trigger.focus({ preventScroll: true })
  }
})
</script>
<template>
  <Teleport to="body" :disabled="embedded"
    ><div
      class="settings-dialog-mask"
      data-tauri-drag-region="false"
      :class="{ embedded, 'mask-palette': appearance === 'palette' }"
      :data-wao-theme="theme"
      :style="{ ...(!embedded ? fullscreenStyle : {}), colorScheme: theme }"
      @pointerdown="onMaskPointerDown"
      @mousedown="onMaskPointerDown"
      @click.self="!embedded && outside()"
    >
      <section
        ref="dialog"
        class="settings-dialog-shell"
        :class="{
          compact: appearance === 'compact',
          'with-icon': showIcon ?? appearance !== 'compact',
          palette: appearance === 'palette',
          frameless: appearance === 'frameless',
        }"
        :style="{ '--settings-dialog-width': width, '--settings-dialog-height': height }"
        :role="embedded ? 'region' : 'dialog'"
        :aria-modal="embedded ? undefined : true"
        :aria-label="title"
        tabindex="-1"
        @keydown="trap"
      >
        <header v-if="appearance !== 'palette' && appearance !== 'frameless'" class="dialog-heading">
          <div v-if="showIcon ?? appearance !== 'compact'" class="title-icon"><i :class="icon" aria-hidden="true"></i></div>
          <div class="dialog-title">
            <h2
              :class="{ 'limited-title': titleMaxLines && titleMaxLines > 0 }"
              :style="titleMaxLines && titleMaxLines > 0 ? { '--dialog-title-lines': titleMaxLines } : undefined"
              :title="title"
              :aria-label="title"
            >{{ title }}</h2>
            <p v-if="cleanDescription">{{ cleanDescription }}</p>
          </div>
          <button
            v-if="!embedded"
            class="dialog-close"
            type="button"
            :aria-label="`关闭${title}`"
            :disabled="closeDisabled"
            @click="emit('close')"
          >
            <i class="ri-close-line" aria-hidden="true"></i>
          </button>
        </header>
        <div class="dialog-content"><slot /></div>
        <footer v-if="$slots.footer" class="dialog-footer"><slot name="footer" /></footer>
      </section></div
  ></Teleport>
</template>
<style scoped>
.settings-dialog-mask {
  position: fixed;
  inset: 0;
  z-index: var(--wao-z-modal, 3000);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px 16px;
  box-sizing: border-box;
  background: var(--wao-mask-bg, #12223c70);
}
.settings-dialog-shell {
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  width: min(var(--settings-dialog-width), 100%);
  height: var(--settings-dialog-height);
  max-height: calc(100dvh - 48px);
  min-height: 0;
  overflow: hidden;
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-modal);
  background: var(--wao-bg-card);
  color: var(--wao-text);
  box-shadow: var(--wao-shadow-dialog);
  outline: none;
  font: 400 var(--wao-font-body)/var(--wao-line-body) var(--wao-font);
}
.dialog-heading {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  gap: 13px;
  padding: 22px 26px;
  border-bottom: 1px solid var(--wao-divider);
}
.dialog-title {
  flex: 1;
  min-width: 0;
  overflow-wrap: anywhere;
}
h2 {
  margin: 0;
  font-size: var(--wao-font-title);
  font-weight: var(--wao-weight-heading);
  line-height: var(--wao-line-heading);
  letter-spacing: normal;
}
p {
  margin: 3px 0 0;
  color: var(--wao-text-3);
  font-size: var(--wao-font-help);
  line-height: 1.6;
}
.limited-title {
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: var(--dialog-title-lines);
  overflow: hidden;
}
.title-icon {
  flex-shrink: 0;
  width: 40px;
  height: 40px;
  display: grid;
  place-items: center;
  border: 1px solid var(--wao-line);
  background: var(--wao-bg-sub-2);
  color: var(--wao-text-2);
  border-radius: var(--wao-radius-card);
  font-size: var(--wao-font-title);
}
.dialog-close {
  margin-left: auto;
  flex-shrink: 0;
  width: 34px;
  height: 34px;
  display: grid;
  place-items: center;
  border: 1px solid transparent;
  border-radius: var(--wao-radius-control);
  background: transparent;
  color: var(--wao-text-3);
  cursor: pointer;
  font-size: var(--wao-font-title);
  transition: background-color 0.14s ease, border-color 0.14s ease, color 0.14s ease;
}
.dialog-close:hover:not(:disabled) {
  border-color: var(--wao-line);
  background: var(--wao-bg-hover);
  color: var(--wao-text);
}
.dialog-close:disabled { opacity: 0.5; cursor: wait; }
.compact .dialog-heading { padding: var(--wao-space-2) var(--wao-space-3); border-bottom: 0; }
.compact.with-icon .dialog-heading {
  gap: 12px;
  border-bottom: 1px solid var(--wao-divider);
}
.compact.with-icon .title-icon {
  width: 36px;
  height: 36px;
  border-radius: var(--wao-radius-nav);
  font-size: var(--wao-font-section);
}
.compact.with-icon .dialog-title p {
  margin-top: 2px;
  font-size: var(--wao-font-caption);
  line-height: 1.45;
}
.compact .dialog-heading h2 { font-size: var(--wao-font-section); }
.compact .dialog-close { background: transparent; }
.compact .dialog-close:hover:not(:disabled) { background: var(--wao-bg-hover); color: var(--wao-text); }
.compact .dialog-footer { padding: var(--wao-space-2) var(--wao-space-3); }
.settings-dialog-mask.mask-palette {
  align-items: flex-start;
  padding-top: clamp(48px, 11vh, 112px);
}
.settings-dialog-shell.palette {
  max-height: min(620px, calc(100dvh - 96px));
}
.settings-dialog-shell.palette .dialog-content {
  overflow: hidden;
}
.settings-dialog-shell.frameless .dialog-content {
  overflow: hidden;
}
@media (pointer: coarse) {
  .dialog-close { min-width: 44px; min-height: 44px; }
}
.dialog-content {
  flex: 1;
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  overflow-x: hidden;
  overflow-y: auto;
  overscroll-behavior: contain;
}
.dialog-content :deep(.settings-shell-nav [aria-current='page']),
.dialog-content :deep(.settings-shell-nav .active) {
  background: var(--wao-bg-hover);
  color: var(--wao-text);
  font-weight: 600;
}
.dialog-footer {
  flex-shrink: 0;
  border-top: 1px solid var(--wao-divider);
  padding: 15px 26px;
}
button:focus-visible {
  outline: 2px solid var(--wao-primary);
  outline-offset: 2px;
}
@media (max-width: 650px) {
  .settings-dialog-mask,
  .settings-dialog-mask.mask-palette {
    align-items: stretch;
    padding: 0;
    padding-top: 0;
    top: var(--settings-visible-top, 0px);
    bottom: auto;
    height: var(--settings-visible-height, 100dvh);
  }
  .settings-dialog-shell,
  .settings-dialog-shell.palette {
    width: 100%;
    height: 100%;
    max-height: 100%;
    padding-left: env(safe-area-inset-left);
    padding-right: env(safe-area-inset-right);
    border-radius: 0;
    border: 0;
  }
  .dialog-heading {
    padding: max(18px, env(safe-area-inset-top)) var(--wao-space-2) 18px;
  }
  h2 {
    font-size: var(--wao-font-title);
  }
  .title-icon {
    width: 42px;
    height: 42px;
  }
  .dialog-footer {
    padding: 12px 15px max(12px, env(safe-area-inset-bottom));
  }
  .compact .dialog-heading, .compact .dialog-footer { padding: var(--wao-space-2); }
  .compact .dialog-heading { padding-top: max(var(--wao-space-2), env(safe-area-inset-top)); }
  .compact .dialog-footer { padding-bottom: max(var(--wao-space-2), env(safe-area-inset-bottom)); }
}
</style>

<style scoped>
.settings-dialog-mask.embedded {
  position: static;
  display: block;
  height: auto;
  padding: 0;
  background: none;
  z-index: auto;
  width: 100%;
  min-width: 0;
}
.embedded .settings-dialog-shell {
  width: 100%;
  height: 640px;
  max-height: none;
  border: 0;
  border-radius: 0;
  box-shadow: none;
}
.embedded .dialog-heading {
  display: none;
}
@media (max-width: 900px) {
  .embedded .settings-dialog-shell {
    height: auto;
    min-height: 640px;
    overflow: visible;
  }
}
</style>
