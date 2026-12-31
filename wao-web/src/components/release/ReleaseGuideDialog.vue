<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
import CompanionAvatar from '@/components/companions/CompanionAvatar.vue'
import WaoButton from '@/components/ui/WaoButton.vue'
import { selectCompanion } from '@/utils/companionIdentity'
import { companionMember } from '@/composables/quietCompanions'
import type { ReleaseHighlight } from '@/types/featureExplorer'
import ReleaseFeatureDemo from './ReleaseFeatureDemo.vue'
const props = defineProps<{ item: ReleaseHighlight; editionId: string }>()
const identity = computed(() =>
  selectCompanion(`release:${props.editionId}`, companionMember.value),
)
const emit = defineEmits<{ close: [] }>()
const dialog = ref<HTMLElement>()
const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null
const previousOverflow = document.body.style.overflow
function keydown(event: KeyboardEvent) {
  if (event.key === 'Escape') {
    event.preventDefault()
    event.stopImmediatePropagation()
    emit('close')
  }
  if (event.key !== 'Tab') return
  const buttons = Array.from(
    dialog.value?.querySelectorAll<HTMLElement>('button, a[href], input:not([disabled])') ?? [],
  ).filter((el) => el.getClientRects().length)
  const first = buttons[0],
    last = buttons[buttons.length - 1]
  if (
    event.shiftKey &&
    (document.activeElement === first || !dialog.value?.contains(document.activeElement))
  ) {
    event.preventDefault()
    last?.focus()
  } else if (!event.shiftKey && document.activeElement === last) {
    event.preventDefault()
    first?.focus()
  }
}
onMounted(() => {
  document.body.style.overflow = 'hidden'
  window.addEventListener('keydown', keydown, true)
  void nextTick(() => dialog.value?.querySelector<HTMLButtonElement>('.guide-close')?.focus())
})
onBeforeUnmount(() => {
  document.body.style.overflow = previousOverflow
  window.removeEventListener('keydown', keydown, true)
  previousFocus?.focus()
})
</script>
<template>
  <Teleport to="body"
    ><div class="guide-mask" @click.self="emit('close')">
      <section
        ref="dialog"
        class="guide-window"
        role="dialog"
        aria-modal="true"
        aria-labelledby="release-guide-title"
      >
        <header class="guide-header">
          <CompanionAvatar :identity="identity" :size="36" />
          <span class="guide-header-label">更新指引</span>
          <button
            type="button"
            class="guide-close"
            aria-label="关闭功能演示"
            @click="emit('close')"
          >
            <i class="ri-close-line" aria-hidden="true"></i>
          </button>
        </header>
        <div class="guide-body">
          <div class="guide-copy">
            <span class="guide-eyebrow">{{ item.eyebrow }}</span>
            <h2 id="release-guide-title">{{ item.title }}</h2>
            <p v-if="item.summary" class="guide-summary">{{ item.summary }}</p>
            <ol v-if="item.steps?.length" class="guide-steps">
              <li v-for="step in item.steps" :key="step">{{ step }}</li>
            </ol>
          </div>
          <ReleaseFeatureDemo v-if="item.demo" :demo="item.demo" :edition-id="editionId" />
        </div>
        <footer class="guide-footer">
          <WaoButton variant="primary" @click="emit('close')">返回更新卡片</WaoButton>
        </footer>
      </section>
    </div></Teleport
  >
</template>
<style scoped>
.guide-mask {
  position: fixed;
  inset: 0;
  z-index: var(--wao-z-modal, 3000);
  padding: var(--wao-space-3);
  display: grid;
  place-items: center;
  background: var(--wao-mask-bg);
}
.guide-window {
  display: flex;
  flex-direction: column;
  width: min(920px, 100%);
  max-height: calc(100dvh - 48px);
  border: 1px solid var(--wao-divider);
  border-radius: var(--wao-radius-modal);
  overflow: hidden;
  background: var(--wao-bg-card);
  color: var(--wao-text);
  box-shadow: var(--wao-shadow-dialog);
}
.guide-header {
  display: flex;
  align-items: center;
  gap: var(--wao-space-1);
  padding: var(--wao-space-2) var(--wao-space-3);
  border-bottom: 1px solid var(--wao-divider);
  font-size: var(--wao-font-help);
  color: var(--wao-text-2);
  flex: none;
}
.guide-header-label {
  font-weight: var(--wao-weight-heading);
  color: var(--wao-text);
}
.guide-close {
  margin-left: auto;
  display: grid;
  place-items: center;
  width: 34px;
  height: 34px;
  padding: 0;
  border: 1px solid transparent;
  border-radius: var(--wao-radius-control);
  background: transparent;
  color: var(--wao-text-2);
  font-size: var(--wao-font-section);
  cursor: pointer;
}
.guide-close:hover {
  background: var(--wao-bg-hover);
  color: var(--wao-text);
}
.guide-close:focus-visible {
  outline: 2px solid var(--wao-primary);
  outline-offset: 2px;
}
.guide-body {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1.2fr);
  gap: var(--wao-space-4);
  align-items: center;
  padding: var(--wao-space-4);
  overflow: auto;
  min-height: 0;
}
.guide-copy {
  min-width: 0;
}
.guide-eyebrow {
  display: inline-block;
  color: var(--wao-primary-text);
  font-size: var(--wao-font-caption);
  font-weight: var(--wao-weight-heading);
}
.guide-copy h2 {
  font-size: var(--wao-font-title);
  font-weight: var(--wao-weight-heading);
  line-height: var(--wao-line-heading);
  margin: var(--wao-space-1) 0 var(--wao-space-2);
  color: var(--wao-text);
  overflow-wrap: anywhere;
}
.guide-summary,
.guide-steps li {
  color: var(--wao-text-2);
  font-size: var(--wao-font-body);
  line-height: var(--wao-line-body);
}
.guide-summary {
  margin: 0 0 var(--wao-space-2);
}
.guide-steps {
  margin: 0;
  padding-left: var(--wao-space-3);
  display: grid;
  gap: var(--wao-space-1);
}
.guide-footer {
  display: flex;
  justify-content: flex-end;
  gap: var(--wao-space-1);
  padding: var(--wao-space-2) var(--wao-space-3);
  border-top: 1px solid var(--wao-divider);
  flex: none;
}
@media (max-width: 600px) {
  .guide-mask {
    padding: var(--wao-space-1);
  }
  .guide-window {
    max-height: calc(100dvh - 24px);
    border-radius: var(--wao-radius-card);
  }
  .guide-body {
    grid-template-columns: 1fr;
    padding: var(--wao-space-2);
    gap: var(--wao-space-2);
  }
}
@media (pointer: coarse) {
  .guide-close {
    min-width: 44px;
    min-height: 44px;
  }
}
</style>
