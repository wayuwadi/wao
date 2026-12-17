<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { useChatEmojiHistory } from '@/composables/chatEmojiHistory'
import { chatEmojiPack as pack, spriteStyle, type ChatEmoji } from '@/utils/chatEmoji'

const props = withDefaults(defineProps<{ id?: string; historyScope?: string }>(), { id: 'chat-emoji-picker' })
const emit = defineEmits<{ select: [ChatEmoji]; close: [returnFocus?: boolean] }>()
const query = ref('')
const dialog = ref<HTMLElement>()
const { recent, remember } = useChatEmojiHistory(props.historyScope, 'composer')
const daily = pack.items.filter(item => item.daily)
const standard = pack.items.filter(item => !item.daily)
function select(item: ChatEmoji) {
  remember(item.key)
  emit('select', item)
}
function outside(event: PointerEvent) {
  const target = event.target
  if (
    target instanceof Element &&
    !dialog.value?.contains(target) &&
    target.closest('[aria-controls]')?.getAttribute('aria-controls') !== props.id
  )
    emit('close')
}
const grids = computed(() => {
  const term = query.value.trim().toLowerCase()
  if (term) {
    const items = pack.items.filter(e => (e.label + ' ' + e.key).toLowerCase().includes(term))
    return items.length ? [{ label: '搜索结果', items, heading: false }] : []
  }
  const groups = [{ label: '日常表情', items: daily, heading: false }]
  if (recent.value.length) groups.push({ label: '最近使用', items: recent.value, heading: true })
  groups.push({ label: '默认表情', items: standard, heading: !!recent.value.length })
  return groups
})
onMounted(() => document.addEventListener('pointerdown', outside))
onBeforeUnmount(() => document.removeEventListener('pointerdown', outside))
</script>
<template>
  <section
    :id="id"
    ref="dialog"
    class="im-emoji-picker"
    role="dialog"
    aria-label="选择表情"
    @keydown.esc.prevent.stop="emit('close', true)"
  >
    <input
      v-model="query"
      type="search"
      class="im-field"
      aria-label="搜索表情"
      placeholder="搜索表情"
    />
    <template v-for="grid in grids" :key="grid.label">
      <small v-if="grid.heading" class="im-emoji-section-label">{{ grid.label }}</small>
      <div class="im-emoji-grid" :class="{ 'im-emoji-daily': grid.items === daily }" role="group" :aria-label="grid.label">
        <button
          v-for="item in grid.items"
          :key="item.key"
          type="button"
          :title="item.label"
          :aria-label="item.label"
          @mousedown.prevent
          @click="select(item)"
        >
          <span aria-hidden="true" :style="spriteStyle(pack, item, 25)" />
        </button>
      </div>
    </template>
    <small v-if="!grids.length">没有匹配的表情</small>
  </section>
</template>

<style>
.im-emoji-picker {
  position: absolute; z-index: 4; inset-inline-end: 0; bottom: calc(100% + 6px);
  width: min(384px, 100%); max-height: min(360px, 48dvh); overflow: auto;
  display: grid; gap: 6px; padding: 10px;
  background: var(--wao-bg-card); border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-control); box-shadow: var(--wao-shadow-pop);
  cursor: default;
}
.im-emoji-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(32px, 1fr)); gap: 2px; }
.im-emoji-daily {
  grid-template-columns: repeat(6, minmax(0, 1fr));
  padding-bottom: var(--wao-space-1);
  border-bottom: 1px solid var(--wao-line);
}
.im-emoji-grid button { display: grid; place-items: center; min-height: 34px; padding: 0; border-radius: var(--wao-radius-control); }
.im .im-emoji-grid button:hover { background: var(--wao-bg-sub); }
.im-emoji-section-label { color: var(--wao-text-3); font-size: var(--wao-font-caption); }
</style>
