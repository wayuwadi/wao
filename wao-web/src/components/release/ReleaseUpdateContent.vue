<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { MODULES } from '@/config/nav'
import type { ReleaseEdition, ReleaseHighlight } from '@/types/featureExplorer'
import { sanitizeReleaseEdition } from '@/utils/releaseDisplay'
import ReleaseFeatureDemo from './ReleaseFeatureDemo.vue'
const props = defineProps<{ edition: ReleaseEdition; selectedIndex?: number; busy?: boolean }>()
const emit = defineEmits<{ select: [index: number]; demo: [item: ReleaseHighlight] }>()
const expanded = ref<number[]>([])
const details = ref<number[]>([])
const cleanEdition = computed(() => sanitizeReleaseEdition(props.edition))
const currentIndex = computed(() =>
  Math.max(0, Math.min(props.selectedIndex ?? 0, cleanEdition.value.highlights.length - 1)),
)
const visible = computed(() =>
  cleanEdition.value.highlights.slice(currentIndex.value, currentIndex.value + 1),
)
function categoryTone(eyebrow: string | undefined): 'fix' | 'improve' | 'feature' {
  const text = eyebrow ?? ''
  if (/修复|修正|问题|保障/.test(text)) return 'fix'
  if (/优化|性能|效率|整理|升级/.test(text)) return 'improve'
  return 'feature'
}
function moreCount(item: ReleaseHighlight) {
  return Math.max(0, (item.points?.length ?? 0) - 2) + Math.max(0, (item.steps?.length ?? 0) - 2)
}
function toggleDetails(index: number) {
  details.value = details.value.includes(index)
    ? details.value.filter((item) => item !== index)
    : [...details.value, index]
}
watch(
  () => props.edition.id,
  () => {
    expanded.value = []
    details.value = []
  },
)
function toggle(index: number) {
  expanded.value = expanded.value.includes(index)
    ? expanded.value.filter((item) => item !== index)
    : [...expanded.value, index]
}
</script>
<template>
  <div class="release-update-content">
    <fieldset v-if="cleanEdition.highlights.length > 1" class="change-picker" :disabled="busy">
      <legend class="sr-only">选择本次变化</legend>
      <label
        v-for="(item, index) in cleanEdition.highlights"
        :key="item.id || index"
        :class="{ selected: index === currentIndex }"
      >
        <input
          type="radio"
          name="release-highlight"
          :checked="index === currentIndex"
          :aria-label="`查看变化：${item.title}`"
          @change="emit('select', index)"
        />
        <span>{{ item.eyebrow || MODULES[item.featureId]?.label || '本次变化' }}</span>
      </label>
    </fieldset>
    <div class="release-meta">
      <span
        class="release-badge"
        :class="`tone-${categoryTone(visible[0]?.eyebrow ?? cleanEdition.highlights[0]?.eyebrow)}`"
      >{{
        cleanEdition.highlights.length > 1
          ? `${cleanEdition.highlights.length} 项变化`
          : cleanEdition.highlights[0]?.eyebrow || '本次更新'
      }}</span
      ><time>{{ cleanEdition.publishedOn }}</time>
    </div>
    <article v-for="item in visible" :key="item.id || `${item.featureId}-${currentIndex}`">
      <h3>{{ item.title }}</h3>
      <p>{{ item.summary }}</p>
      <ul v-if="item.points?.length" class="points" aria-label="变化说明">
        <li
          v-for="point in (item.points ?? []).slice(0, details.includes(currentIndex) ? undefined : 2)"
          :key="point"
        >
          {{ point }}
        </li>
      </ul>
      <div v-if="item.steps?.length" class="usage">
        <span><i class="ri-signpost-line" aria-hidden="true"></i> 怎么用</span>
        <ol>
          <li
            v-for="step in item.steps.slice(0, details.includes(currentIndex) ? undefined : 2)"
            :key="step"
          >
            {{ step }}
          </li>
        </ol>
      </div>
      <div v-if="moreCount(item) || item.demo" class="content-actions">
        <button
          v-if="moreCount(item)"
          type="button"
          class="details-toggle"
          :disabled="busy"
          :aria-expanded="details.includes(currentIndex)"
          @click="toggleDetails(currentIndex)"
        >
          {{
            details.includes(currentIndex)
              ? '收起完整说明'
              : `展开完整说明 · 另有 ${moreCount(item)} 条`
          }}
        </button>
        <button
          v-if="item.demo"
          type="button"
          class="demo-toggle"
          :disabled="busy"
          :aria-expanded="
            item.demo.presentation === 'inline' ? expanded.includes(currentIndex) : undefined
          "
          @click="item.demo.presentation === 'window' ? emit('demo', item) : toggle(currentIndex)"
        >
          {{
            item.demo.presentation === 'window'
              ? '打开大图演示'
              : expanded.includes(currentIndex)
                ? '收起功能演示'
                : '看看功能演示'
          }}
          <i
            :class="
              item.demo.presentation === 'window'
                ? 'ri-arrow-right-up-line'
                : expanded.includes(currentIndex)
                  ? 'ri-arrow-up-s-line'
                  : 'ri-arrow-down-s-line'
            "
            aria-hidden="true"
          ></i>
        </button>
      </div>
      <ReleaseFeatureDemo
        v-if="item.demo?.presentation === 'inline' && expanded.includes(currentIndex)"
        :demo="item.demo"
        :edition-id="cleanEdition.id"
      />
    </article>
    <template v-if="!cleanEdition.highlights.length"
      ><h3>{{ cleanEdition.title }}</h3>
      <p>{{ cleanEdition.intro }}</p>
      <p>本次没有新增功能说明，可继续使用现有功能。</p></template
    >
  </div>
</template>
<style scoped>
.change-picker {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  border: 0;
  padding: 0;
  margin: 10px 0 0;
  min-width: 0;
}
.change-picker label {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  border-radius: var(--wao-radius-control);
  padding: 4px 9px;
  background: var(--wao-bg-soft);
  color: var(--wao-text-2);
  font-size: var(--wao-font-caption);
  cursor: pointer;
  max-width: 100%;
  overflow-wrap: anywhere;
}
.change-picker label.selected {
  background: var(--wao-primary-soft);
  color: var(--wao-primary-text);
  font-weight: var(--wao-weight-heading);
}
.change-picker input {
  margin: 0;
  accent-color: var(--wao-primary);
  flex: none;
}
.change-picker:disabled label {
  opacity: 0.6;
  cursor: wait;
}
.sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
}
.release-meta {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 10px;
  font-size: var(--wao-font-caption);
  color: var(--wao-text-3);
  margin: 10px 0 6px;
}
.release-badge {
  border-radius: var(--wao-radius-checkbox);
  padding: 2px 8px;
  font-weight: var(--wao-weight-heading);
  color: var(--wao-primary-text);
  background: var(--wao-primary-soft);
}
.release-badge.tone-fix {
  background: var(--wao-warning-bg);
  color: var(--wao-warning-strong);
}
.release-badge.tone-improve {
  background: var(--wao-success-bg);
  color: var(--wao-success);
}
article {
  padding: 0 0 12px;
  overflow-wrap: anywhere;
}
article + article {
  border-top: 1px solid var(--wao-line);
  padding-top: 12px;
}
h3 {
  font-size: var(--wao-font-card-title);
  font-weight: var(--wao-weight-heading);
  line-height: var(--wao-line-heading);
  margin: 4px 0 6px;
}
p {
  color: var(--wao-text-3);
  font-size: var(--wao-font-help);
  line-height: 1.65;
  margin: 0;
}
.usage {
  background: var(--wao-bg-sub);
  border: 1px solid var(--wao-divider);
  padding: 10px 12px;
  border-radius: var(--wao-radius-control);
  margin: 10px 0 0;
}
.usage > span {
  color: var(--wao-primary-text);
  font-size: var(--wao-font-caption);
  font-weight: var(--wao-weight-heading);
}
ol,
.points {
  padding-left: 18px;
  margin: 8px 0 0;
}
li {
  font-size: var(--wao-font-help);
  line-height: 1.6;
  color: var(--wao-text-2);
  padding-left: 2px;
  margin-top: 4px;
}
li::marker {
  color: var(--wao-primary-text);
}
.content-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 12px;
  margin-top: 6px;
}
button {
  display: inline-flex;
  gap: 5px;
  align-items: center;
  border: 0;
  background: none;
  color: var(--wao-primary-text);
  font: inherit;
  font-size: var(--wao-font-caption);
  padding: 6px 0;
  cursor: pointer;
}
button:focus-visible {
  outline: 2px solid var(--wao-primary);
  outline-offset: 3px;
}
button:disabled {
  opacity: 0.5;
  cursor: wait;
}
.feature-demo {
  margin-top: 6px;
}
@media (pointer: coarse) {
  button {
    min-height: 44px;
  }
}
</style>
