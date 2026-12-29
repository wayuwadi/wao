<script setup lang="ts">
import type { FloatingReaction } from '@/stores/directMedia'

defineProps<{ reactions: FloatingReaction[] }>()
</script>

<template>
  <div class="dm-reaction-layer" aria-live="polite" aria-atomic="false">
    <span
      v-for="item in reactions"
      :key="item.id"
      class="dm-floating-reaction"
      :class="item.from === 'me' ? 'is-mine' : 'is-peer'"
      :style="{ '--dm-reaction-offset': `${item.offset}px` }"
    >
      <span aria-hidden="true">{{ item.emoji }}</span>
      <span class="dm-sr-only">{{ item.from === 'me' ? '你' : '对方' }}发送了 {{ item.emoji }}</span>
    </span>
  </div>
</template>

<style scoped>
.dm-reaction-layer {
  position: absolute;
  inset: 0;
  z-index: 6;
  overflow: hidden;
  pointer-events: none;
}

.dm-floating-reaction {
  position: absolute;
  bottom: 16px;
  font-size: var(--wao-font-stat);
  line-height: 1;
  animation: dmReactionRise 1.6s ease-out forwards;
}

.dm-floating-reaction.is-mine {
  right: calc(20px + var(--dm-reaction-offset, 0px));
}

.dm-floating-reaction.is-peer {
  left: calc(20px + var(--dm-reaction-offset, 0px));
}

@keyframes dmReactionRise {
  0% {
    opacity: 0;
    transform: translateY(12px) scale(0.7);
  }
  18% {
    opacity: 1;
    transform: translateY(-4px) scale(1.12);
  }
  100% {
    opacity: 0;
    transform: translateY(-88px) scale(0.96);
  }
}

@media (prefers-reduced-motion: reduce) {
  .dm-floating-reaction {
    animation: dmReactionFade 1.6s linear forwards;
  }
  @keyframes dmReactionFade {
    0%,
    70% {
      opacity: 1;
    }
    100% {
      opacity: 0;
    }
  }
}
</style>
