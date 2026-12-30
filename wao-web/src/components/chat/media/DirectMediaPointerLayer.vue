<script setup lang="ts">
import type { PointerDotState, PointerPulseItem } from '@/stores/directMedia'

defineProps<{
  dot: PointerDotState | null
  pulses: ReadonlyArray<PointerPulseItem>
}>()

function shortSender(name: string): string {
  const clean = name.trim()
  if (!clean) return ''
  return clean.length > 4 ? clean.slice(0, 4) : clean
}

function posStyle(x: number, y: number) {
  return {
    left: `${(Math.max(0, Math.min(1, x)) * 100).toFixed(3)}%`,
    top: `${(Math.max(0, Math.min(1, y)) * 100).toFixed(3)}%`,
  }
}
</script>

<template>
  <div class="dm-pointer-layer" aria-hidden="true" data-testid="dm-pointer-layer">
    <div
      v-if="dot"
      class="dm-pointer-dot-wrap"
      :style="posStyle(dot.x, dot.y)"
      data-testid="dm-pointer-dot"
    >
      <span class="dm-pointer-dot" />
      <span v-if="shortSender(dot.senderName) && !pulses.length" class="dm-pointer-badge">
        {{ shortSender(dot.senderName) }}
      </span>
    </div>

    <div
      v-for="pulse in pulses"
      :key="pulse.id"
      class="dm-pointer-pulse-wrap"
      :style="posStyle(pulse.x, pulse.y)"
      data-testid="dm-pointer-pulse"
    >
      <span class="dm-pointer-pulse-ring" />
      <span class="dm-pointer-pulse-core" />
      <span v-if="shortSender(pulse.senderName)" class="dm-pointer-badge is-pulse">
        {{ shortSender(pulse.senderName) }}
      </span>
    </div>
  </div>
</template>

<style scoped>
.dm-pointer-layer {
  position: absolute;
  inset: 0;
  z-index: 4;
  overflow: hidden;
  pointer-events: none;
}

.dm-pointer-dot-wrap,
.dm-pointer-pulse-wrap {
  position: absolute;
  transform: translate(-50%, -50%);
}

.dm-pointer-dot {
  display: block;
  width: 12px;
  height: 12px;
  border-radius: var(--wao-radius-pill);
  background: var(--wao-dm-pointer-dot);
  box-shadow: var(--wao-dm-pointer-glow);
}

.dm-pointer-pulse-core {
  position: absolute;
  top: 50%;
  left: 50%;
  width: 10px;
  height: 10px;
  border-radius: var(--wao-radius-pill);
  background: var(--wao-dm-pointer-dot);
  transform: translate(-50%, -50%);
  animation: dmPointerCoreFade 1.2s ease-out forwards;
}

.dm-pointer-pulse-ring {
  position: absolute;
  top: 50%;
  left: 50%;
  width: 16px;
  height: 16px;
  border: 2px solid var(--wao-dm-pointer-ring);
  border-radius: var(--wao-radius-pill);
  transform: translate(-50%, -50%) scale(0.8);
  animation: dmPointerRipple 1.2s cubic-bezier(0.18, 0.72, 0.24, 1) forwards;
}

.dm-pointer-badge {
  position: absolute;
  top: 10px;
  left: 12px;
  display: inline-flex;
  align-items: center;
  padding: 1px 6px;
  border: 1px solid var(--wao-dm-pointer-badge-line);
  border-radius: var(--wao-radius-pill);
  background: var(--wao-dm-pointer-badge-bg);
  color: var(--wao-dm-pointer-badge-text);
  font-size: var(--wao-font-caption);
  font-weight: 600;
  line-height: 1.4;
  white-space: nowrap;
}

.dm-pointer-badge.is-pulse {
  animation: dmPointerCoreFade 1.2s ease-out forwards;
}

@keyframes dmPointerRipple {
  0% {
    opacity: 0.95;
    transform: translate(-50%, -50%) scale(0.75);
  }
  100% {
    opacity: 0;
    transform: translate(-50%, -50%) scale(3.2);
  }
}

@keyframes dmPointerCoreFade {
  0% {
    opacity: 1;
  }
  70% {
    opacity: 0.85;
  }
  100% {
    opacity: 0;
  }
}

@media (prefers-reduced-motion: reduce) {
  .dm-pointer-pulse-ring {
    width: 24px;
    height: 24px;
    opacity: 0.7;
    transform: translate(-50%, -50%);
    animation: none;
  }

  .dm-pointer-pulse-core,
  .dm-pointer-badge.is-pulse {
    animation: none;
  }
}
</style>
