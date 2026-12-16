<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { chatEmojiPack, spriteStyle, type ChatEmoji } from '@/utils/chatEmoji'
import { useChatEmojiHistory } from '@/composables/chatEmojiHistory'
import { reactionLabel } from '@/utils/chatReactions'
const props = defineProps<{ anchor: HTMLElement; member: string; historyScope: string; selected?: string[] }>()
const emit = defineEmits<{ choose: [value: string]; close: []; enter: []; leave: [] }>()
const panel = ref<HTMLElement>(),
  pos = ref({ left: 0, top: 0 }),
  positioned = ref(false)
const { recent: frequent, remember } = useChatEmojiHistory(props.historyScope, 'reaction', props.member)
const reaction = (e: ChatEmoji) => 'fs|' + e.key + '|' + e.label.replace(/\|/g, '').slice(0, 48)
const sprites = new Map(chatEmojiPack.items.map(e => [reaction(e), e] as const))
const recent = computed(() => frequent.value.map(reaction))
const choices = Array.from(sprites.keys())
function style(emoji?: ChatEmoji) {
  return emoji && spriteStyle(chatEmojiPack, emoji, 23)
}
function place() {
  if (!panel.value) return
  const a = props.anchor.getBoundingClientRect(),
    b = panel.value.getBoundingClientRect()
  pos.value = {
    left: Math.max(6, Math.min(a.left, innerWidth - b.width - 6)),
    top:
      a.top >= b.height + 4
        ? a.top - b.height - 2
        : Math.min(innerHeight - b.height - 4, a.bottom + 2),
  }
  positioned.value = true
}
function choose(value: string) {
  const item = sprites.get(value)
  if (item) remember(item.key)
  emit('choose', value)
}
function outside(e: Event) {
  if (!panel.value?.contains(e.target as Node) && !props.anchor.contains(e.target as Node))
    emit('close')
}
function esc(e: KeyboardEvent) {
  if (e.key === 'Escape') {
    emit('close')
    props.anchor.focus()
  }
}
watch(recent, place, { flush: 'post' })
onMounted(() => {
  place()
  window.addEventListener('resize', place)
  document.addEventListener('scroll', place, true)
  document.addEventListener('pointerdown', outside)
  document.addEventListener('keydown', esc)
})
onBeforeUnmount(() => {
  window.removeEventListener('resize', place)
  document.removeEventListener('scroll', place, true)
  document.removeEventListener('pointerdown', outside)
  document.removeEventListener('keydown', esc)
})
</script>
<template>
  <Teleport to="body">
    <div
      ref="panel"
      class="im-reaction-palette"
      role="dialog"
      aria-label="选择回应表情"
      :style="{
        left: pos.left + 'px',
        top: pos.top + 'px',
        visibility: positioned ? 'visible' : 'hidden',
      }"
      @pointerenter="emit('enter')"
      @pointerleave="emit('leave')"
      @focusin="emit('enter')"
    >
      <template v-if="recent.length">
        <small>最常使用</small>
        <div class="im-reaction-grid im-frequent">
          <button
            v-for="value in recent"
            :key="value"
            :title="reactionLabel(value)"
            :aria-label="reactionLabel(value)"
            :aria-pressed="selected?.includes(value) || false"
            @click="choose(value)"
          >
            <span :style="style(sprites.get(value))">{{
              sprites.has(value) ? '' : reactionLabel(value)
            }}</span>
          </button>
        </div>
      </template>
      <small>默认表情</small>
      <div class="im-reaction-grid">
        <button
          v-for="value in choices"
          :key="value"
          :title="reactionLabel(value)"
          :aria-label="reactionLabel(value)"
          :aria-pressed="selected?.includes(value) || false"
          @click="choose(value)"
        >
          <span :style="style(sprites.get(value))">{{ sprites.has(value) ? '' : value }}</span>
        </button>
      </div>
    </div>
  </Teleport>
</template>
