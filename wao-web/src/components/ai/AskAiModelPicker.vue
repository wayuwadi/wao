<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import WaoPopover from '@/components/ui/WaoPopover.vue'
import {
  AUTO_ASK_AI_MODEL,
  formatAskAiCooldown,
  useAskAiModelPool,
} from '@/composables/useAskAiModelPool'

const props = withDefaults(
  defineProps<{
    modelValue?: string
    disabled?: boolean
    compact?: boolean
    above?: boolean
    alignStart?: boolean
    ariaLabel?: string
  }>(),
  {
    modelValue: undefined,
    disabled: false,
    compact: false,
    above: true,
    alignStart: true,
    ariaLabel: '选择问答模型',
  },
)

const emit = defineEmits<{
  'update:modelValue': [value: string]
  change: [value: string]
}>()

const pool = useAskAiModelPool()
const triggerRef = ref<HTMLElement>()
const open = ref(false)

const currentValue = computed(() => props.modelValue ?? pool.selectedModel.value)
const isAuto = computed(() => !currentValue.value || currentValue.value === AUTO_ASK_AI_MODEL)

const currentOption = computed(() =>
  isAuto.value ? null : pool.allModels.value.find((m) => m.key === currentValue.value) ?? null,
)

const triggerLabel = computed(() => {
  if (isAuto.value) return '自动优选'
  if (currentOption.value) return currentOption.value.label
  const colon = currentValue.value.indexOf(':')
  return colon > 0 ? currentValue.value.slice(colon + 1) : currentValue.value
})

const triggerTone = computed<'healthy' | 'warning' | 'muted'>(() => {
  if (currentOption.value && !currentOption.value.available) return 'warning'
  if (pool.catalog.value && !pool.catalog.value.healthy) return 'warning'
  if (pool.catalog.value && pool.totalCount.value > 0) return 'healthy'
  return 'muted'
})

const catalogHealthLabel = computed(() => {
  if (pool.refreshing.value || pool.loading.value) return '同步中…'
  if (pool.error.value && !pool.catalog.value) return '读取失败'
  if (!pool.catalog.value) return '未加载'
  if (pool.catalog.value.stale) return '缓存快照'
  if (pool.catalog.value.healthy) return `${pool.availableCount.value}/${pool.totalCount.value} 可用`
  return '暂不可达'
})

const staleNoticeText = computed(() => {
  const raw = pool.catalog.value?.statusMessage?.trim()
  if (!raw) return 'Orca 模型目录暂不可刷新，当前显示最近快照'
  return raw.replace(
    /^Orca 模型目录暂时无法刷新，当前展示最近可用快照/,
    'Orca 模型目录暂不可刷新，当前显示最近快照',
  )
})

function closePicker() {
  open.value = false
}

function onWindowKeydown(event: KeyboardEvent) {
  if (!open.value || event.key !== 'Escape' || event.isComposing || event.keyCode === 229) return
  event.preventDefault()
  event.stopPropagation()
  closePicker()
  triggerRef.value?.focus({ preventScroll: true })
}

watch(open, (isOpen) => {
  if (isOpen) {
    window.addEventListener('keydown', onWindowKeydown)
  } else {
    window.removeEventListener('keydown', onWindowKeydown)
  }
})

onBeforeUnmount(() => {
  window.removeEventListener('keydown', onWindowKeydown)
})

function toggle() {
  if (props.disabled) return
  open.value = !open.value
  if (open.value && !pool.catalog.value && !pool.loading.value) {
    void pool.loadModels(false)
  }
}

function choose(key: string) {
  pool.selectModel(key)
  emit('update:modelValue', key)
  emit('change', key)
  closePicker()
}

function onRefresh() {
  if (pool.refreshing.value) return
  void pool.loadModels(true)
}

watch(
  () => pool.selectedModel.value,
  (next) => {
    if (props.modelValue !== undefined && props.modelValue !== next) {
      emit('update:modelValue', next)
    }
  },
)
</script>

<template>
  <span class="ask-model-picker-wrap">
    <button
      ref="triggerRef"
      type="button"
      class="ask-model-trigger"
      :class="{ compact, active: open, warning: triggerTone === 'warning' }"
      :disabled="disabled"
      aria-haspopup="dialog"
      :aria-expanded="open"
      :aria-label="`${ariaLabel}：${triggerLabel}`"
      @click="toggle"
    >
      <span class="ask-model-dot" :data-tone="triggerTone" aria-hidden="true" />
      <i class="ri-sparkling-2-line ask-model-icon" aria-hidden="true" />
      <span class="ask-model-label">{{ triggerLabel }}</span>
      <span v-if="currentOption && !currentOption.available" class="ask-model-trigger-tag">冷却中</span>
      <i :class="open ? 'ri-arrow-up-s-line' : 'ri-arrow-down-s-line'" class="ask-model-chevron" aria-hidden="true" />
    </button>

    <WaoPopover
      v-if="open && triggerRef"
      :anchor="triggerRef"
      :above="above"
      :align-start="alignStart"
      width="336px"
      class="ask-model-popover"
      :aria-label="ariaLabel"
      @close="closePicker"
    >
      <div class="ask-model-head">
        <div class="ask-model-head-copy">
          <strong>问答模型</strong>
          <span class="ask-model-health" :class="{ stale: pool.catalog.value?.stale || Boolean(pool.error.value) }">
            {{ catalogHealthLabel }}
          </span>
        </div>
        <button
          type="button"
          class="ask-model-refresh"
          :class="{ 'is-refreshing': pool.refreshing.value || pool.loading.value }"
          :disabled="pool.refreshing.value || pool.loading.value"
          aria-label="刷新模型列表"
          @click="onRefresh"
        >
          <i class="ri-refresh-line ask-model-refresh-icon" aria-hidden="true" />
          <span>{{ pool.refreshing.value || pool.loading.value ? '同步中' : '刷新' }}</span>
        </button>
      </div>

      <div v-if="pool.error.value" class="ask-model-notice" role="status">
        <i class="ri-error-warning-line" aria-hidden="true" />
        <span>{{ pool.error.value }}</span>
      </div>
      <div v-else-if="pool.catalog.value?.stale" class="ask-model-notice" role="status">
        <i class="ri-time-line" aria-hidden="true" />
        <span>{{ staleNoticeText }}</span>
      </div>

      <div class="ask-model-list" role="listbox" aria-label="可选模型列表">
        <button
          type="button"
          role="option"
          class="ask-model-option ask-model-auto"
          :aria-selected="isAuto"
          :class="{ selected: isAuto }"
          @click="choose(AUTO_ASK_AI_MODEL)"
        >
          <span class="ask-model-option-main">
            <span class="ask-model-option-title">
              <i class="ri-magic-line ask-model-auto-icon" aria-hidden="true" />
              <span>自动优选（推荐）</span>
            </span>
            <span class="ask-model-option-sub">跨厂商自动择优并故障切换</span>
          </span>
          <i v-if="isAuto" class="ri-check-line ask-model-check" aria-hidden="true" />
        </button>

        <div v-if="pool.loading.value && !pool.catalog.value" class="ask-model-empty" aria-busy="true">
          正在获取模型目录…
        </div>

        <template v-else-if="pool.catalog.value?.groups.length">
          <section v-for="group in pool.catalog.value.groups" :key="group.agent" class="ask-model-group">
            <header class="ask-model-group-head">
              <span>{{ group.label }}</span>
              <span class="wao-tabular">{{ group.models.filter((m) => m.available).length }}/{{ group.models.length }} 可用</span>
            </header>
            <button
              v-for="model in group.models"
              :key="model.key"
              type="button"
              role="option"
              class="ask-model-option"
              :aria-selected="currentValue === model.key"
              :class="{ selected: currentValue === model.key, cooling: !model.available }"
              :title="model.cooldownReason || model.description || model.label"
              @click="choose(model.key)"
            >
              <span class="ask-model-option-main">
                <span class="ask-model-option-title">
                  <span>{{ model.label }}</span>
                  <span v-if="model.isDefault" class="ask-model-badge-default">默认</span>
                </span>
                <span v-if="!model.available" class="ask-model-option-sub ask-model-sub-cooling">
                  {{ model.cooldownReason || '暂不可用，冷却中' }} · 约 {{ formatAskAiCooldown(model.cooldownRemainingSeconds) }}
                </span>
                <span v-else-if="model.description" class="ask-model-option-sub">{{ model.description }}</span>
              </span>
              <span class="ask-model-option-side">
                <span v-if="model.available" class="ask-model-state-pill available">可用</span>
                <span v-else class="ask-model-state-pill cooling">冷却</span>
                <i v-if="currentValue === model.key" class="ri-check-line ask-model-check" aria-hidden="true" />
              </span>
            </button>
          </section>
        </template>

        <div v-else class="ask-model-empty">
          暂无可用模型，请点击刷新
        </div>
      </div>
    </WaoPopover>
  </span>
</template>

<style scoped>
.ask-model-picker-wrap {
  display: inline-flex;
  align-items: center;
  min-width: 0;
}

.ask-model-picker-wrap > button.ask-model-trigger[type='button'] {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  min-height: 28px;
  max-width: 220px;
  padding: 2px var(--wao-space-1);
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-card);
  color: var(--wao-text-2);
  font-family: inherit;
  font-size: var(--wao-font-caption);
  line-height: 1.4;
  cursor: pointer;
  transition: background-color 0.15s ease, border-color 0.15s ease, color 0.15s ease;
}

.ask-model-picker-wrap > button.ask-model-trigger[type='button'].compact {
  min-height: 28px;
  padding: 2px var(--wao-space-1);
}

.ask-model-picker-wrap > button.ask-model-trigger[type='button']:hover:not(:disabled),
.ask-model-picker-wrap > button.ask-model-trigger[type='button'].active {
  border-color: var(--wao-line-strong);
  background: var(--wao-bg-hover);
  color: var(--wao-text);
}

.ask-model-picker-wrap > button.ask-model-trigger[type='button'].warning {
  border-color: var(--wao-line-strong);
}

.ask-model-picker-wrap > button.ask-model-trigger[type='button']:disabled {
  background: var(--wao-bg-sub-2);
  border-color: var(--wao-line);
  color: var(--wao-text-3);
  cursor: not-allowed;
}

.ask-model-dot {
  width: 6px;
  height: 6px;
  flex: 0 0 6px;
  border-radius: var(--wao-radius-pill);
  background: var(--wao-text-weak);
}

.ask-model-dot[data-tone='healthy'] {
  background: var(--wao-success);
}

.ask-model-dot[data-tone='warning'] {
  background: var(--wao-warning);
}

.ask-model-icon {
  color: var(--wao-text-2);
  flex: 0 0 auto;
}

.ask-model-label {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-weight: 500;
}

.ask-model-trigger-tag {
  flex: 0 0 auto;
  padding: 0 5px;
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-sub-2);
  color: var(--wao-text-2);
  font-size: var(--wao-font-caption);
}

.ask-model-chevron {
  flex: 0 0 auto;
  color: var(--wao-text-3);
}

.ask-model-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--wao-space-1);
  padding: 2px 4px var(--wao-space-1);
  border-bottom: 1px solid var(--wao-divider);
}

.ask-model-head-copy {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.ask-model-head-copy strong {
  color: var(--wao-text);
  font-size: var(--wao-font-help);
  font-weight: 600;
}

.ask-model-health {
  padding: 1px 6px;
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-sub-2);
  color: var(--wao-text-2);
  font-size: var(--wao-font-caption);
  white-space: nowrap;
}

.ask-model-health.stale {
  border-color: var(--wao-line-strong);
  color: var(--wao-text);
}

.ask-model-refresh {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 3px var(--wao-space-1);
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-card);
  color: var(--wao-text-2);
  font-family: inherit;
  font-size: var(--wao-font-caption);
  cursor: pointer;
  transition: background-color 0.15s ease, border-color 0.15s ease, color 0.15s ease;
}

.ask-model-refresh:hover:not(:disabled) {
  background: var(--wao-bg-hover);
  color: var(--wao-text);
  border-color: var(--wao-line-strong);
}

.ask-model-refresh:disabled {
  background: var(--wao-bg-sub-2);
  border-color: var(--wao-line);
  color: var(--wao-text-3);
  cursor: not-allowed;
}

.ask-model-refresh-icon {
  display: inline-flex;
  transition: transform 0.24s ease;
}

.ask-model-refresh.is-refreshing .ask-model-refresh-icon {
  transform: rotate(180deg);
}

.ask-model-notice {
  display: flex;
  align-items: flex-start;
  gap: 6px;
  margin-top: var(--wao-space-1);
  padding: 6px var(--wao-space-1);
  border: 1px solid var(--wao-line-strong);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-sub);
  color: var(--wao-text-2);
  font-size: var(--wao-font-caption);
  line-height: 1.45;
}

.ask-model-list {
  margin-top: var(--wao-space-1);
  max-height: 440px;
  overflow-y: auto;
  scrollbar-width: thin;
  scrollbar-color: var(--wao-line-strong) transparent;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

:global(html[data-theme='dark']) .ask-model-list,
:global(html[data-wao-theme='dark']) .ask-model-list,
:global(html[data-wao-time='cyber']) .ask-model-list {
  color-scheme: dark;
}

.ask-model-group {
  margin-top: 6px;
  padding-top: 6px;
  border-top: 1px solid var(--wao-divider);
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.ask-model-group-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 2px 6px 4px;
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
  font-weight: 600;
}

.ask-model-option {
  width: 100%;
  padding: 6px 8px;
  border: 1px solid transparent;
  border-radius: var(--wao-radius-control);
  background: transparent;
  color: var(--wao-text);
  font-family: inherit;
  text-align: left;
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--wao-space-1);
  transition: background-color 0.14s ease, border-color 0.14s ease;
}

.ask-model-option:hover {
  background: var(--wao-bg-hover);
}

.ask-model-option.selected {
  border-color: var(--wao-line-strong);
  background: var(--wao-bg-hover);
}

.ask-model-auto-icon {
  color: var(--wao-text-2);
}

.ask-model-option-main {
  min-width: 0;
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 1px;
}

.ask-model-option-title {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  color: var(--wao-text);
  font-size: var(--wao-font-help);
  font-weight: 500;
}

.ask-model-option.selected .ask-model-option-title {
  color: var(--wao-text);
  font-weight: 600;
}

.ask-model-badge-default {
  padding: 0 5px;
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-sub-2);
  border: 1px solid var(--wao-line);
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
  font-weight: 500;
}

.ask-model-option-sub {
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
  line-height: 1.35;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ask-model-sub-cooling {
  color: var(--wao-text-2);
}

.ask-model-option-side {
  flex: 0 0 auto;
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.ask-model-state-pill {
  padding: 1px 6px;
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-sub-2);
  color: var(--wao-text-2);
  font-size: var(--wao-font-caption);
  white-space: nowrap;
}

.ask-model-state-pill.cooling {
  border-color: var(--wao-line-strong);
  color: var(--wao-text);
}

.ask-model-check {
  color: var(--wao-text);
  font-size: var(--wao-font-body);
}

.ask-model-empty {
  padding: var(--wao-space-2) var(--wao-space-1);
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
  text-align: center;
}

@media (prefers-reduced-motion: reduce) {
  .ask-model-picker-wrap > button.ask-model-trigger[type='button'],
  .ask-model-refresh,
  .ask-model-refresh-icon,
  .ask-model-option {
    transition: none;
  }
}
</style>
