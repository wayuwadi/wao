<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { chatEmojiPack as pack, type ChatEmoji } from '@/utils/chatEmoji'
const props = withDefaults(defineProps<{ id?: string }>(), { id: 'chat-emoji-picker' })
const emit = defineEmits<{ select: [ChatEmoji]; close: [] }>()
const query = ref('')
const dialog = ref<HTMLElement>()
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
onMounted(() => document.addEventListener('pointerdown', outside))
onBeforeUnmount(() => document.removeEventListener('pointerdown', outside))
function sprite(item: ChatEmoji) {
  const scale = 25 / Math.max(item.width, item.height)
  return {
    width: item.width * scale + 'px',
    height: item.height * scale + 'px',
    backgroundSize: pack.width * scale + 'px ' + pack.height * scale + 'px',
    backgroundPosition: -item.x * scale + 'px ' + -item.y * scale + 'px',
  }
}
</script>
<template>
  <section
    :id="id"
    ref="dialog"
    class="im-emoji-picker"
    role="dialog"
    aria-label="选择表情"
    @keydown.esc.stop="emit('close')"
  >
    <input
      v-model="query"
      type="search"
      class="im-field"
      aria-label="搜索表情"
      placeholder="搜索表情"
    />
    <div
      class="im-emoji-grid"
      :style="{ '--im-emoji-sheet': 'url(' + pack.image + ')' }"
    >
      <button
        v-for="item in items"
        :key="item.key"
        :title="item.label"
        :aria-label="item.label"
        @mousedown.prevent
        @click="emit('select', item)"
      >
        <span aria-hidden="true" :style="sprite(item)" />
      </button>
      <small v-if="!items.length">没有匹配的表情</small>
    </div>
  </section>
</template>
