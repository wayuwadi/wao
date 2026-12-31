<script setup lang="ts">
import { nextTick, ref, watch } from 'vue'
import type { WikiLinkCandidate } from '@/utils/wikiBacklinks'

const props = defineProps<{
  open: boolean
  query: string
  candidates: WikiLinkCandidate[]
  activeIndex: number
  position: { left: string; top: string; maxHeight: string }
  zIndex?: number
}>()

const emit = defineEmits<{
  select: [candidate: WikiLinkCandidate]
  hover: [index: number]
  close: []
}>()

const TYPE_META = {
  doc: { icon: 'ri-file-text-line', label: '文档' },
  note: { icon: 'ri-sticky-note-line', label: '小记' },
  task: { icon: 'ri-checkbox-line', label: '待办' },
} as const

const listRef = ref<HTMLElement | null>(null)
const hasBottomFade = ref(false)

function updateBottomFade() {
  const el = listRef.value
  if (!el || props.candidates.length <= 5) {
    hasBottomFade.value = false
    return
  }
  const maxScroll = el.scrollHeight - el.clientHeight
  hasBottomFade.value = maxScroll > 2 ? maxScroll - el.scrollTop > 2 : props.candidates.length > 5
}

watch(
  () => [props.open, props.candidates.length, props.position.maxHeight] as const,
  ([isOpen]) => {
    if (!isOpen) {
      hasBottomFade.value = false
      return
    }
    void nextTick(() => {
      if (listRef.value) listRef.value.scrollTop = 0
      updateBottomFade()
    })
  },
  { immediate: true },
)
</script>

<template>
  <Teleport to="body">
    <div
      v-if="open"
      class="wikilink-popover"
      role="listbox"
      aria-label="站内引用候选"
      :style="{ left: position.left, top: position.top, maxHeight: position.maxHeight, zIndex: zIndex ? zIndex + 10 : undefined }"
      @mousedown.prevent
    >
      <div class="wikilink-header">
        <span class="wikilink-heading">站内引用</span>
        <span v-if="query" class="wikilink-query">“{{ query }}”</span>
        <span class="wikilink-keys">↑↓ 选择 · ↵ 插入 · Esc 关闭</span>
      </div>
      <div v-if="!candidates.length" class="wikilink-empty" role="status">
        未找到匹配的文档、小记或待办
      </div>
      <div v-else class="wikilink-list-wrap" :class="{ 'has-bottom-fade': hasBottomFade }">
        <div ref="listRef" class="wikilink-list" @scroll.passive="updateBottomFade">
          <button
            v-for="(item, index) in candidates"
            :key="`${item.type}:${item.id}`"
            type="button"
            role="option"
            class="wikilink-option"
            :class="{ active: index === activeIndex }"
            :aria-selected="index === activeIndex"
            :data-wikilink-option="`${item.type}:${item.id}`"
            @mouseenter="emit('hover', index)"
            @mousedown.prevent="emit('select', item)"
          >
            <span class="wikilink-kind" :data-kind="item.type" aria-hidden="true">
              <i :class="TYPE_META[item.type].icon" aria-hidden="true" />
              <span>{{ TYPE_META[item.type].label }}</span>
            </span>
            <span class="wikilink-title">{{ item.title }}</span>
            <span v-if="item.subtitle" class="wikilink-sub">{{ item.subtitle }}</span>
          </button>
        </div>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.wikilink-popover {
  position: fixed;
  z-index: 1450;
  width: min(380px, calc(100vw - 24px));
  display: flex;
  flex-direction: column;
  overflow: hidden;
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-card);
  background: var(--wao-bg-card);
  box-shadow: var(--wao-shadow-pop);
  color: var(--wao-text);
  font: 400 var(--wao-font-body)/1.45 var(--wao-font);
}

.wikilink-header {
  display: flex;
  align-items: center;
  gap: var(--wao-space-1);
  padding: 8px 12px;
  border-bottom: 1px solid var(--wao-line);
  background: var(--wao-bg-sub);
  font-size: var(--wao-font-caption);
  color: var(--wao-text-3);
}

.wikilink-heading {
  font-weight: 600;
  color: var(--wao-text-2);
}

.wikilink-query {
  color: var(--wao-primary-text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.wikilink-keys {
  margin-left: auto;
  white-space: nowrap;
}

.wikilink-empty {
  padding: 16px 12px;
  text-align: center;
  font-size: var(--wao-font-help);
  color: var(--wao-text-3);
}

.wikilink-list-wrap {
  position: relative;
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
}

.wikilink-list-wrap::after {
  content: '';
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  height: 18px;
  background: linear-gradient(to top, var(--wao-bg-card) 0%, transparent 100%);
  pointer-events: none;
  opacity: 0;
  transition: opacity 0.16s ease;
}

.wikilink-list-wrap.has-bottom-fade::after {
  opacity: 1;
}

.wikilink-list {
  overflow-y: auto;
  padding: 6px 6px 14px;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.wikilink-option {
  display: flex;
  align-items: center;
  gap: var(--wao-space-1);
  width: 100%;
  padding: 7px 10px;
  border: 1px solid transparent;
  border-radius: var(--wao-radius-control);
  background: transparent;
  color: var(--wao-text);
  font: inherit;
  text-align: left;
  cursor: pointer;
}

.wikilink-option:hover,
.wikilink-option.active {
  background: var(--wao-primary-soft);
  border-color: var(--wao-primary-line);
}

.wikilink-kind {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex: none;
  padding: 1px 6px;
  border-radius: var(--wao-radius-pill);
  background: var(--wao-bg-sub);
  border: 1px solid var(--wao-line);
  color: var(--wao-text-2);
  font-size: var(--wao-font-caption);
  line-height: 1.4;
  white-space: nowrap;
}

.wikilink-kind i {
  font-size: var(--wao-font-caption);
  line-height: 1;
}

.wikilink-option.active .wikilink-kind {
  background: var(--wao-bg-card);
  border-color: var(--wao-primary-line);
  color: var(--wao-primary-text);
}

.wikilink-title {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-weight: 500;
}

.wikilink-sub {
  flex: none;
  max-width: 96px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: var(--wao-font-caption);
  color: var(--wao-text-3);
}
</style>
