<script setup lang="ts">
import { DIRECT_MEDIA_REACTIONS } from '@/types/directMedia'
import { useDirectMedia } from '@/stores/directMedia'

withDefaults(defineProps<{ tone?: 'light' | 'dark' }>(), { tone: 'light' })
const media = useDirectMedia()
</script>

<template>
  <div class="dm-reaction-row" :class="{ 'on-dark': tone === 'dark' }" role="group" aria-label="轻表情（不打扰对方）">
    <button
      v-for="emoji in DIRECT_MEDIA_REACTIONS"
      :key="emoji"
      type="button"
      class="dm-reaction"
      :title="`发送 ${emoji}`"
      :aria-label="`发送 ${emoji}`"
      :data-testid="`dm-reaction-${emoji}`"
      @click="media.sendReaction(emoji)"
    >
      {{ emoji }}
    </button>
  </div>
</template>
