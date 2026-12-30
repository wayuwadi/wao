<script setup lang="ts">
import { nextTick, onBeforeUnmount, ref, watch } from 'vue'
import type { BentoDetailItem } from '@/data/introLanding'

const props = defineProps<{
  item: BentoDetailItem | null
}>()

const emit = defineEmits<{
  close: []
}>()

const closeBtn = ref<HTMLButtonElement | null>(null)
let previousOverflow = ''

function onKeydown(event: KeyboardEvent) {
  if (event.key === 'Escape' && props.item) {
    event.preventDefault()
    emit('close')
  }
}

watch(
  () => props.item,
  async (current, prev) => {
    if (current && !prev) {
      previousOverflow = document.body.style.overflow
      document.body.style.overflow = 'hidden'
      window.addEventListener('keydown', onKeydown)
      await nextTick()
      closeBtn.value?.focus()
    } else if (!current && prev) {
      document.body.style.overflow = previousOverflow
      window.removeEventListener('keydown', onKeydown)
    }
  },
  { immediate: true },
)

onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKeydown)
  if (props.item) {
    document.body.style.overflow = previousOverflow
  }
})
</script>

<template>
  <div
    v-if="item"
    class="inspect-mask"
    role="dialog"
    aria-modal="true"
    aria-labelledby="intro-inspect-title"
    data-testid="intro-inspect-modal"
    @click.self="emit('close')"
  >
    <div class="inspect-dialog">
      <div class="inspect-head">
        <div class="inspect-head-meta">
          <span class="inspect-cat">{{ item.category }}</span>
          <h3 id="intro-inspect-title" class="inspect-title">{{ item.title }}</h3>
        </div>
        <button
          ref="closeBtn"
          type="button"
          class="inspect-close"
          aria-label="关闭细节检视弹窗"
          data-testid="intro-inspect-close"
          @click="emit('close')"
        >
          <span class="wao-mono">Esc</span>
          <span>关闭</span>
        </button>
      </div>

      <div class="inspect-body">
        <div class="inspect-preview-box">
          <div class="preview-chrome">
            <div class="preview-dots" aria-hidden="true">
              <span class="p-red" />
              <span class="p-yellow" />
              <span class="p-green" />
            </div>
            <span class="wao-mono preview-meta">{{ item.sliceMeta }}</span>
            <span class="preview-status">{{ item.tileBadge }}</span>
          </div>
          <div class="preview-stage">
            <span
              v-for="(chip, idx) in item.inspectChips"
              :key="idx"
              class="preview-chip"
              :class="{ 'preview-chip-brand': idx === 0 }"
            >
              {{ chip }}
            </span>
          </div>
        </div>

        <p class="inspect-desc">{{ item.description }}</p>

        <ul class="inspect-highlights">
          <li v-for="(point, index) in item.highlights" :key="index">
            <span class="hl-dot" aria-hidden="true" />
            <span>{{ point }}</span>
          </li>
        </ul>
      </div>

      <div class="inspect-foot">
        <span class="foot-note">100% 对应 WAO 现网已上线能力</span>
        <button type="button" class="inspect-done-btn" @click="emit('close')">
          知道了
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.inspect-mask {
  position: fixed;
  inset: 0;
  z-index: var(--wao-z-modal);
  background: var(--wao-intro-mask);
  backdrop-filter: blur(6px);
  display: grid;
  place-items: center;
  padding: 20px;
}

.inspect-dialog {
  width: min(520px, 100%);
  max-height: calc(100vh - 40px);
  background: var(--wao-intro-surface);
  border: 1px solid var(--wao-intro-border-strong);
  border-radius: var(--wao-intro-radius-lg);
  box-shadow: var(--wao-intro-shadow-modal);
  display: flex;
  flex-direction: column;
  overflow: hidden;
  color: var(--wao-intro-text);
}

.inspect-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  padding: 18px 20px 14px;
  border-bottom: 1px solid var(--wao-intro-border);
}

.inspect-head-meta {
  display: grid;
  gap: 4px;
  min-width: 0;
}

.inspect-cat {
  font-size: var(--wao-intro-text-2xs);
  color: var(--wao-intro-brand-text);
  font-weight: 600;
}

.inspect-title {
  margin: 0;
  font-size: var(--wao-intro-text-lg);
  color: var(--wao-intro-text);
  line-height: 1.3;
  font-weight: 700;
}

.inspect-close {
  border: 1px solid var(--wao-intro-border-strong);
  background: var(--wao-intro-surface-2);
  color: var(--wao-intro-text-2);
  border-radius: var(--wao-intro-radius-sm);
  padding: 5px 10px;
  font-size: var(--wao-intro-text-xs);
  display: inline-flex;
  align-items: center;
  gap: 6px;
  cursor: pointer;
  flex-shrink: 0;
  transition:
    border-color 0.15s ease,
    color 0.15s ease;
}

.inspect-close:hover {
  border-color: var(--wao-intro-border-hover);
  color: var(--wao-intro-text);
}

.inspect-body {
  padding: 18px 20px;
  overflow-y: auto;
  display: grid;
  gap: 16px;
}

.inspect-preview-box {
  border-radius: var(--wao-intro-radius-md);
  border: 1px solid var(--wao-intro-border-strong);
  background: var(--wao-intro-code-bg);
  overflow: hidden;
}

.preview-chrome {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 8px 12px;
  background: var(--wao-intro-surface-2);
  border-bottom: 1px solid var(--wao-intro-border);
}

.preview-dots {
  display: inline-flex;
  gap: 5px;
}

.p-red,
.p-yellow,
.p-green {
  width: 8px;
  height: 8px;
  border-radius: 50%;
}
.p-red {
  background: var(--wao-intro-dot-close);
}
.p-yellow {
  background: var(--wao-intro-dot-minimize);
}
.p-green {
  background: var(--wao-intro-dot-zoom);
}

.preview-meta {
  font-size: var(--wao-intro-text-2xs);
  color: var(--wao-intro-text-3);
}

.preview-status {
  padding: 2px 8px;
  border-radius: var(--wao-intro-radius-pill);
  background: var(--wao-intro-success-soft);
  color: var(--wao-intro-success);
  font-size: var(--wao-intro-text-2xs);
  font-weight: 600;
}

.preview-stage {
  padding: 13px 14px;
  min-height: 60px;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: center;
  gap: 8px;
}

.preview-chip {
  padding: 4px 10px;
  border-radius: var(--wao-intro-radius-pill);
  border: 1px solid var(--wao-intro-border-strong);
  background: var(--wao-intro-surface-2);
  color: var(--wao-intro-text);
  font-size: var(--wao-intro-text-xs);
  font-family: var(--wao-font-mono);
}

.preview-chip-brand {
  border-color: var(--wao-intro-brand-line);
  background: var(--wao-intro-brand-soft);
  color: var(--wao-intro-brand-text);
  font-weight: 600;
}

.inspect-desc {
  margin: 0;
  font-size: var(--wao-intro-text-base);
  color: var(--wao-intro-text-2);
  line-height: 1.68;
}

.inspect-highlights {
  margin: 0;
  padding: 0;
  list-style: none;
  display: grid;
  gap: 9px;
}

.inspect-highlights li {
  display: flex;
  align-items: flex-start;
  gap: 9px;
  font-size: var(--wao-intro-text-sm);
  color: var(--wao-intro-text);
  line-height: 1.58;
}

.hl-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--wao-intro-brand);
  margin-top: 8px;
  flex-shrink: 0;
}

.inspect-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 13px 20px;
  border-top: 1px solid var(--wao-intro-border);
  background: var(--wao-intro-surface-2);
}

.foot-note {
  font-size: var(--wao-intro-text-xs);
  color: var(--wao-intro-text-3);
}

.inspect-done-btn {
  border: 1px solid transparent;
  background: var(--wao-intro-btn-primary-bg);
  color: var(--wao-intro-btn-primary-fg);
  border-radius: var(--wao-intro-radius-sm);
  padding: 7px 14px;
  font-size: var(--wao-intro-text-xs);
  font-weight: 600;
  cursor: pointer;
}

@media (max-width: 560px) {
  .inspect-mask {
    padding: 12px;
  }

  .inspect-head,
  .inspect-body,
  .inspect-foot {
    padding-left: 16px;
    padding-right: 16px;
  }
}
</style>
