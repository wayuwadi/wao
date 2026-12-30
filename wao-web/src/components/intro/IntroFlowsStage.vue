<script setup lang="ts">
import { computed, ref } from 'vue'
import { CORE_FLOWS } from '@/data/introLanding'

const activeIndex = ref(0)
const currentFlow = computed(() => CORE_FLOWS[activeIndex.value] ?? CORE_FLOWS[0]!)
</script>

<template>
  <div class="flows-grid" data-testid="intro-flows-stage">
    <div class="flow-nav" role="tablist" aria-label="WAO 四大核心流">
      <button
        v-for="(flow, idx) in CORE_FLOWS"
        :key="flow.id"
        type="button"
        role="tab"
        class="flow-item"
        :class="{ active: activeIndex === idx }"
        :aria-selected="activeIndex === idx"
        :data-testid="`flow-tab-${flow.id}`"
        @click="activeIndex = idx"
      >
        <span class="flow-num wao-mono">{{ flow.num }}</span>
        <span class="flow-label">{{ flow.label }}</span>
      </button>
    </div>

    <div class="flow-stage" role="tabpanel" data-testid="flow-stage-panel">
      <div class="flow-copy">
        <div class="flow-badge wao-mono">{{ currentFlow.badge }}</div>
        <h3 class="flow-title">{{ currentFlow.title }}</h3>
        <p class="flow-desc">{{ currentFlow.description }}</p>
      </div>

      <div class="flow-preview">
        <div class="flow-preview-head wao-mono">
          <span class="preview-dot" aria-hidden="true" />
          <span>{{ currentFlow.previewHead }}</span>
        </div>
        <div class="flow-preview-list">
          <div v-for="(line, i) in currentFlow.previewLines" :key="i" class="flow-preview-row">
            <span class="line-tag wao-mono" :class="`tone-${line.tone ?? 'brand'}`">
              {{ line.tag }}
            </span>
            <span class="line-text">{{ line.text }}</span>
          </div>
        </div>
      </div>

      <div class="flow-chips">
        <span v-for="chip in currentFlow.chips" :key="chip" class="flow-chip">{{ chip }}</span>
      </div>
    </div>
  </div>
</template>

<style scoped>
.flows-grid {
  margin-top: 28px;
  width: 100%;
  max-width: 940px;
  display: grid;
  grid-template-columns: 256px minmax(0, 1fr);
  gap: 20px;
  align-items: stretch;
}

.flow-nav {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.flow-item {
  text-align: left;
  border: 1px solid var(--wao-intro-border);
  background: var(--wao-intro-surface);
  border-radius: var(--wao-intro-radius-md);
  padding: 15px 16px;
  cursor: pointer;
  display: flex;
  flex-direction: column;
  gap: 4px;
  transition:
    border-color 0.22s ease,
    background-color 0.22s ease,
    box-shadow 0.22s ease,
    transform 0.22s ease;
}

.flow-item:hover {
  border-color: var(--wao-intro-border-hover);
  background: var(--wao-intro-surface-2);
}

.flow-item.active {
  border-color: var(--wao-intro-selected-border);
  background: var(--wao-intro-brand-soft);
  box-shadow: var(--wao-intro-selected-shadow);
}

.flow-num {
  font-size: var(--wao-intro-text-2xs);
  color: var(--wao-intro-text-3);
  letter-spacing: 0.08em;
}

.flow-item.active .flow-num {
  color: var(--wao-intro-brand-text);
  font-weight: 600;
}

.flow-label {
  font-size: var(--wao-intro-text-md);
  font-weight: 600;
  color: var(--wao-intro-text);
}

.flow-stage {
  border-radius: var(--wao-intro-radius-lg);
  background: var(--wao-intro-bg-elev);
  border: 1px solid var(--wao-intro-border-strong);
  box-shadow: var(--wao-intro-shadow-card);
  backdrop-filter: blur(18px);
  padding: 26px 28px;
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  gap: 18px;
  min-height: 332px;
  text-align: left;
}

.flow-badge {
  font-size: var(--wao-intro-text-2xs);
  color: var(--wao-intro-accent);
  letter-spacing: 0.1em;
  font-weight: 600;
  margin-bottom: 8px;
}

.flow-title {
  margin: 0 0 8px;
  font-size: var(--wao-intro-text-2xl);
  font-weight: 700;
  line-height: 1.25;
  color: var(--wao-intro-text);
}

.flow-desc {
  margin: 0;
  font-size: var(--wao-intro-text-base);
  color: var(--wao-intro-text-2);
  line-height: 1.65;
}

.flow-preview {
  border-radius: var(--wao-intro-radius-md);
  border: 1px solid var(--wao-intro-border);
  background: var(--wao-intro-surface);
  overflow: hidden;
}

.flow-preview-head {
  padding: 8px 14px;
  border-bottom: 1px solid var(--wao-intro-border);
  background: var(--wao-intro-surface-2);
  font-size: var(--wao-intro-text-2xs);
  color: var(--wao-intro-text-3);
  display: flex;
  align-items: center;
  gap: 8px;
}

.preview-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--wao-intro-brand);
}

.flow-preview-list {
  padding: 10px 14px;
  display: grid;
  gap: 8px;
}

.flow-preview-row {
  display: flex;
  align-items: center;
  gap: 10px;
  font-size: var(--wao-intro-text-sm);
  color: var(--wao-intro-text);
}

.line-tag {
  padding: 2px 8px;
  border-radius: var(--wao-intro-radius-pill);
  font-size: var(--wao-intro-text-2xs);
  font-weight: 600;
  flex-shrink: 0;
}

.tone-brand {
  background: var(--wao-intro-brand-soft);
  color: var(--wao-intro-brand-text);
}

.tone-green {
  background: var(--wao-intro-success-soft);
  color: var(--wao-intro-success);
}

.tone-teal {
  background: var(--wao-intro-accent-soft);
  color: var(--wao-intro-accent);
}

.tone-amber {
  background: var(--wao-intro-amber-soft);
  color: var(--wao-intro-amber);
}

.line-text {
  color: var(--wao-intro-text-2);
  line-height: 1.5;
}

.flow-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.flow-chip {
  padding: 5px 12px;
  border-radius: var(--wao-intro-radius-pill);
  font-size: var(--wao-intro-text-xs);
  background: var(--wao-intro-surface-2);
  border: 1px solid var(--wao-intro-border);
  color: var(--wao-intro-text-2);
}

@media (max-width: 860px) {
  .flows-grid {
    grid-template-columns: 1fr;
  }

  .flow-nav {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }

  .flow-stage {
    padding: 20px;
    min-height: 0;
  }

  .flow-title {
    font-size: var(--wao-intro-text-xl);
  }
}
</style>
