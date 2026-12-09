<script setup lang="ts">
import { computed, shallowRef, watch } from 'vue'
import { installedEmoji, spriteStyle, type EmojiPack } from '@/utils/chatEmoji'
import { reactionLabel } from '@/utils/chatReactions'
const props = defineProps<{ value: string }>()
const pack = shallowRef<EmojiPack | null>(null)
watch(
  () => props.value,
  async (value) => {
    if (value.startsWith('fs|')) pack.value = await installedEmoji()
  },
  { immediate: true },
)
const image = computed(() => {
  const item = pack.value?.items.find((e) => e.key === props.value.split('|')[1])
  return pack.value && item ? spriteStyle(pack.value, item, 20) : undefined
})
</script>
<template>
  <span :style="image" :aria-label="reactionLabel(value)" role="img">{{
    image ? '' : reactionLabel(value)
  }}</span>
</template>
