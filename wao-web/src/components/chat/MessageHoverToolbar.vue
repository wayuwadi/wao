<script setup lang="ts">
import { computed } from 'vue'
import ReactionBadge from './ReactionBadge.vue'
import type { QuickReactionChoice } from '@/utils/chatQuickReactions'

const props = withDefaults(
  defineProps<{
    quickReactions: readonly QuickReactionChoice[]
    activeReactions?: readonly string[]
    reactionPaletteOpen?: boolean
    canQuote?: boolean
    canBranch?: boolean
    canConvertTodo?: boolean
    canConvertNote?: boolean
    todoConverted?: boolean
    noteConverted?: boolean
    todoBusy?: boolean
    noteBusy?: boolean
    canConvertOrca?: boolean
    canEdit?: boolean
    editDisabled?: boolean
    busy?: boolean
    insideTop?: boolean
    anchorLeft?: number | null
  }>(),
  {
    activeReactions: () => [],
    reactionPaletteOpen: false,
    canQuote: false,
    canBranch: false,
    canConvertTodo: false,
    canConvertNote: false,
    todoConverted: false,
    noteConverted: false,
    todoBusy: false,
    noteBusy: false,
    canConvertOrca: false,
    canEdit: false,
    editDisabled: false,
    busy: false,
    insideTop: false,
    anchorLeft: null,
  },
)

const emit = defineEmits<{
  react: [emoji: string]
  openReactions: [event: MouseEvent | KeyboardEvent]
  reply: []
  branch: []
  convertTodo: []
  convertNote: []
  convertOrca: []
  edit: []
  more: [event: MouseEvent | KeyboardEvent]
  toolbarEnter: []
  toolbarLeave: []
}>()

const positionStyle = computed(() =>
  typeof props.anchorLeft === 'number' && Number.isFinite(props.anchorLeft)
    ? { left: `${props.anchorLeft}px`, right: 'auto' }
    : undefined,
)
</script>

<template>
  <div
    class="im-hover-tools"
    :class="{ 'is-inside-top': insideTop }"
    :style="positionStyle"
    role="group"
    aria-label="消息快捷操作"
    @pointerenter="emit('toolbarEnter')"
    @pointerleave="emit('toolbarLeave')"
  >
    <div class="im-ht-reactions" role="group" aria-label="常用表情">
      <button
        v-for="item in quickReactions"
        :key="item.value"
        type="button"
        class="im-ht-btn im-ht-emoji"
        :class="{ 'is-reacted': activeReactions.includes(item.value) }"
        :aria-label="item.label"
        :aria-pressed="activeReactions.includes(item.value) ? 'true' : 'false'"
        @click.stop="emit('react', item.value)"
      >
        <ReactionBadge v-if="item.value.startsWith('fs|')" :value="item.value" />
        <span v-else class="im-ht-glyph" aria-hidden="true">{{ item.defaultGlyph || item.value }}</span>
        <span class="im-ht-tip" aria-hidden="true">{{ item.label }}</span>
      </button>
    </div>

    <span class="im-ht-sep" aria-hidden="true" />

    <button
      type="button"
      class="im-ht-btn im-ht-more-reactions"
      aria-label="更多表情"
      aria-haspopup="dialog"
      :aria-expanded="reactionPaletteOpen"
      @click.stop="emit('openReactions', $event)"
      @keydown.down.prevent="emit('openReactions', $event)"
    >
      <i class="ri-emotion-happy-line" aria-hidden="true" />
      <span class="im-ht-tip" aria-hidden="true">更多表情<kbd class="im-ht-kbd">R</kbd></span>
    </button>

    <button
      v-if="canQuote"
      type="button"
      class="im-ht-btn im-quick-reply"
      aria-label="引用回复"
      @click.stop="emit('reply')"
    >
      <i class="ri-reply-line" aria-hidden="true" />
      <span class="im-ht-tip" aria-hidden="true">引用回复<kbd class="im-ht-kbd">T</kbd></span>
    </button>

    <button
      v-if="canBranch"
      type="button"
      class="im-ht-btn im-quick-branch"
      aria-label="分支回复"
      @click.stop="emit('branch')"
    >
      <i class="ri-chat-3-line" aria-hidden="true" />
      <span class="im-ht-tip" aria-hidden="true">分支回复</span>
    </button>

    <button
      v-if="canConvertTodo"
      type="button"
      class="im-ht-btn"
      :class="{ 'is-converted': todoConverted, 'is-converted-todo': todoConverted }"
      :aria-label="todoConverted ? '取消待办' : '转待办'"
      :aria-pressed="todoConverted ? 'true' : 'false'"
      :disabled="busy || todoBusy"
      @click.stop="emit('convertTodo')"
    >
      <i :class="todoConverted ? 'ri-checkbox-circle-fill' : 'ri-task-line'" aria-hidden="true" />
      <span class="im-ht-tip" aria-hidden="true">
        {{ todoConverted ? '取消待办' : '转待办' }}<kbd class="im-ht-kbd">A</kbd>
      </span>
    </button>

    <button
      v-if="canConvertNote"
      type="button"
      class="im-ht-btn"
      :class="{ 'is-converted': noteConverted, 'is-converted-note': noteConverted }"
      :aria-label="noteConverted ? '取消小记' : '转小记'"
      :aria-pressed="noteConverted ? 'true' : 'false'"
      :disabled="busy || noteBusy"
      @click.stop="emit('convertNote')"
    >
      <i :class="noteConverted ? 'ri-sticky-note-fill' : 'ri-sticky-note-line'" aria-hidden="true" />
      <span class="im-ht-tip" aria-hidden="true">{{ noteConverted ? '取消小记' : '转小记' }}</span>
    </button>

    <button
      v-if="canConvertOrca"
      type="button"
      class="im-ht-btn"
      aria-label="转到 Orca"
      :disabled="busy"
      @click.stop="emit('convertOrca')"
    >
      <i class="ri-terminal-box-line" aria-hidden="true" />
      <span class="im-ht-tip" aria-hidden="true">转到 Orca</span>
    </button>

    <button
      v-if="canEdit"
      type="button"
      class="im-ht-btn"
      aria-label="编辑消息"
      :disabled="editDisabled || busy"
      @click.stop="emit('edit')"
    >
      <i class="ri-edit-line" aria-hidden="true" />
      <span class="im-ht-tip" aria-hidden="true">编辑消息</span>
    </button>

    <button
      type="button"
      class="im-ht-btn"
      aria-label="更多操作"
      aria-haspopup="menu"
      @click.stop="emit('more', $event)"
    >
      <i class="ri-more-2-fill" aria-hidden="true" />
      <span class="im-ht-tip" aria-hidden="true">更多</span>
    </button>
  </div>
</template>

<style scoped>
.im-hover-tools {
  position: absolute;
  z-index: 6;
  top: -22px;
  left: var(--im-hover-left, auto);
  right: var(--im-hover-right, 8px);
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 2px 3px;
  width: max-content;
  max-width: calc(100% - 16px);
  line-height: 1;
  white-space: nowrap;
  opacity: 0;
  pointer-events: none;
  background: var(--wao-bg-card);
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-control);
  box-shadow: var(--wao-shadow-sm);
}

.im-hover-tools.is-inside-top {
  top: 2px;
}

/* 防脱焦桥接：紧贴工具条与消息顶缘，鼠标斜移不失焦且绝不向下/向上覆盖分支胶囊 */
.im-hover-tools::before {
  content: '';
  position: absolute;
  inset: -4px -8px -8px -8px;
  z-index: -1;
}

.im-hover-tools.is-inside-top::before {
  inset: -2px -6px -4px -6px;
}

.im-ht-reactions {
  display: inline-flex;
  align-items: center;
  gap: 1px;
}

.im-ht-sep {
  width: 1px;
  height: 16px;
  margin-inline: 2px;
  background: var(--wao-divider);
  flex: none;
}

.im-hover-tools button.im-ht-btn {
  position: relative;
  display: inline-grid;
  place-items: center;
  width: 28px;
  height: 26px;
  padding: 0;
  border: 1px solid transparent;
  border-radius: var(--wao-radius-control-inner);
  background: transparent;
  color: var(--wao-text-2);
  font-size: var(--wao-font-section);
  line-height: 1;
  cursor: pointer;
  transition:
    background-color 0.12s ease,
    color 0.12s ease,
    border-color 0.12s ease;
}

.im-hover-tools button.im-ht-btn:not(:disabled):hover,
.im-hover-tools button.im-ht-btn:not(:disabled):focus-visible {
  background: var(--wao-bg-hover);
  color: var(--wao-text);
}

.im-hover-tools button.im-ht-btn:not(:disabled):focus-visible {
  outline: 2px solid var(--wao-primary);
  outline-offset: -2px;
}

.im-hover-tools button.im-ht-btn.is-reacted {
  background: var(--wao-primary-soft);
  border-color: var(--wao-primary-line);
}

.im-hover-tools button.im-ht-btn.is-reacted:not(:disabled):hover {
  background: var(--wao-primary-soft-2);
}

.im-hover-tools button.im-ht-btn.is-converted-todo {
  background: var(--wao-primary-soft);
  border-color: var(--wao-primary-line);
  color: var(--wao-primary-text);
}

.im-hover-tools button.im-ht-btn.is-converted-todo:not(:disabled):hover,
.im-hover-tools button.im-ht-btn.is-converted-todo:not(:disabled):focus-visible {
  background: var(--wao-primary-soft-2);
  color: var(--wao-primary-text);
}

.im-hover-tools button.im-ht-btn.is-converted-note {
  background: var(--wao-success-bg);
  border-color: var(--wao-success-line);
  color: var(--wao-success-strong);
}

.im-hover-tools button.im-ht-btn.is-converted-note:not(:disabled):hover,
.im-hover-tools button.im-ht-btn.is-converted-note:not(:disabled):focus-visible {
  background: var(--wao-success-bg);
  border-color: var(--wao-success);
  color: var(--wao-success-strong);
}

.im-ht-emoji {
  font-size: var(--wao-font-body);
}

.im-ht-glyph {
  display: inline-block;
  font-size: var(--wao-font-body);
  line-height: 1;
}

.im-ht-tip {
  position: absolute;
  left: 50%;
  bottom: calc(100% + 7px);
  transform: translateX(-50%) translateY(2px);
  display: none;
  align-items: center;
  gap: 5px;
  padding: 4px 8px;
  border-radius: var(--wao-radius-control-inner);
  background: var(--wao-media-overlay-hover);
  color: var(--wao-media-overlay-fg);
  box-shadow: var(--wao-shadow-pop);
  font-size: var(--wao-font-caption);
  font-weight: var(--wao-weight-body);
  line-height: 1.3;
  white-space: nowrap;
  pointer-events: none;
  opacity: 0;
  transition:
    opacity 0.12s ease,
    transform 0.12s ease;
  z-index: 12;
}

.im-hover-tools.is-inside-top .im-ht-tip {
  bottom: auto;
  top: calc(100% + 7px);
  transform: translateX(-50%) translateY(-2px);
}

.im-hover-tools button.im-ht-btn:not(:disabled):hover .im-ht-tip,
.im-hover-tools button.im-ht-btn:not(:disabled):focus-visible .im-ht-tip {
  display: inline-flex;
  opacity: 1;
  transform: translateX(-50%) translateY(0);
}

.im-ht-reactions > button.im-ht-btn:first-of-type .im-ht-tip {
  left: 0;
  transform: translateY(2px);
}

.im-hover-tools.is-inside-top .im-ht-reactions > button.im-ht-btn:first-of-type .im-ht-tip {
  transform: translateY(-2px);
}

.im-ht-reactions > button.im-ht-btn:first-of-type:not(:disabled):hover .im-ht-tip,
.im-ht-reactions > button.im-ht-btn:first-of-type:not(:disabled):focus-visible .im-ht-tip {
  transform: translateY(0);
}

.im-hover-tools > button.im-ht-btn:last-of-type .im-ht-tip {
  left: auto;
  right: 0;
  transform: translateY(2px);
}

.im-hover-tools.is-inside-top > button.im-ht-btn:last-of-type .im-ht-tip {
  transform: translateY(-2px);
}

.im-hover-tools > button.im-ht-btn:last-of-type:not(:disabled):hover .im-ht-tip,
.im-hover-tools > button.im-ht-btn:last-of-type:not(:disabled):focus-visible .im-ht-tip {
  transform: translateY(0);
}

.im-ht-kbd {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 17px;
  height: 16px;
  padding: 0 4px;
  border: 1px solid var(--wao-kbd-border);
  border-radius: var(--wao-radius-checkbox);
  background: var(--wao-kbd-bg);
  color: var(--wao-media-overlay-fg);
  font-family: var(--wao-font-mono);
  font-size: var(--wao-font-caption);
  line-height: 1;
}

@container message-stream (max-width: 420px) {
  .im-hover-tools {
    gap: 1px;
    padding: 2px;
    max-width: calc(100% - 12px);
  }

  .im-hover-tools button.im-ht-btn {
    width: 24px;
    height: 24px;
  }

  .im-ht-sep {
    margin-inline: 1px;
  }
}

@media (prefers-reduced-motion: reduce) {
  .im-hover-tools button.im-ht-btn,
  .im-ht-tip {
    transition: none;
  }
}
</style>
