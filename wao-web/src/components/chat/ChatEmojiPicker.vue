<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { chatEmojiPack as pack, spriteStyle, type ChatEmoji } from '@/utils/chatEmoji'

const props = withDefaults(defineProps<{ id?: string; historyScope?: string }>(), { id: 'chat-emoji-picker' })
const emit = defineEmits<{ select: [ChatEmoji]; close: [returnFocus?: boolean] }>()
const query = ref('')
const dialog = ref<HTMLElement>()
const itemsByKey = new Map(pack.items.map(item => [item.key, item]))
const itemLimit = 8
const key = props.historyScope && ('wao.im.composer-emoji.' + props.historyScope)
function readHistory(): string[] {
  if (!key) return []
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(key) ?? '[]')
    if (!Array.isArray(saved)) return []
    return [...new Set(saved.filter((item): item is string => typeof item === 'string' && itemsByKey.has(item)))].slice(0, itemLimit)
  } catch {
    return []
  }
}
const history = ref(readHistory())
const daily = pack.items.filter(item => item.daily)
const standard = pack.items.filter(item => !item.daily)
const recent = computed(() => history.value.flatMap(key => itemsByKey.get(key) ?? []).filter(item => !item.daily))
function select(item: ChatEmoji) {
  if (key && !item.daily) {
    history.value = [...new Set([item.key, ...readHistory(), ...history.value])].slice(0, itemLimit)
    try {
      localStorage.setItem(key, JSON.stringify(history.value))
    } catch {
      // Storage can be unavailable while composing.
    }
  }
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
const items = computed(() => {
  const term = query.value.trim().toLowerCase()
  return term ? pack.items.filter((e) => (e.label + ' ' + e.key).toLowerCase().includes(term)) : pack.items
})
const showRecent = computed(() => !query.value.trim() && recent.value.length > 0)
const grids = computed(() => showRecent.value
  ? [{ label: '', items: daily }, { label: '最近使用', items: recent.value }, { label: '默认表情', items: standard }]
  : [{ label: '', items: items.value }])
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
      <small v-if="grid.label" class="im-emoji-section-label">{{ grid.label }}</small>
      <div class="im-emoji-grid" :role="grid.label ? 'group' : undefined" :aria-label="grid.label || undefined">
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
    <small v-if="!items.length">没有匹配的表情</small>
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
.im-emoji-grid button { display: grid; place-items: center; min-height: 34px; padding: 0; border-radius: var(--wao-radius-control); }
.im .im-emoji-grid button:hover { background: var(--wao-bg-sub); }
.im-emoji-section-label { color: var(--wao-text-3); font-size: var(--wao-font-caption); }
</style>
