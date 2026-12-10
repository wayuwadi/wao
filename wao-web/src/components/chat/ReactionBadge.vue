<script setup lang="ts">
import { computed } from 'vue'
import { chatEmojiPack as pack, nativeEmoji, spriteStyle } from '@/utils/chatEmoji'
import { reactionLabel } from '@/utils/chatReactions'
const props = defineProps<{ value: string }>()
const image = computed(() => {
  const item = pack.items.find((e) => e.key === props.value.split('|')[1])
  return item ? spriteStyle(pack, item, 20) : undefined
})
</script>
<template>
  <span :style="image" :aria-label="reactionLabel(value)" role="img">{{
    image ? '' : nativeEmoji[value.split('|')[1] || ''] || reactionLabel(value)
  }}</span>
</template>
