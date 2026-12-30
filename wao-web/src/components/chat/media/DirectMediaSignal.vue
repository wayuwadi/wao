<script setup lang="ts">
import { computed } from 'vue'
import type { DirectMediaConnectionStatus, DirectMediaLinkPhase, DirectMediaQuality } from '@/types/directMedia'
import { QUALITY_BARS, QUALITY_LABEL } from '@/utils/directMediaEngine'

const props = withDefaults(
  defineProps<{
    quality: DirectMediaQuality
    status: DirectMediaConnectionStatus
    tone?: 'light' | 'dark'
    align?: 'start' | 'end'
    placement?: 'above' | 'below'
    /** 可选的界面阶段：区分等待对方 / 信令协商 / ICE 穿透 / NAT 穿透失败。 */
    phase?: DirectMediaLinkPhase
  }>(),
  { tone: 'light', align: 'start', placement: 'below', phase: undefined },
)

const bars = computed(() => (props.status === 'connected' ? QUALITY_BARS[props.quality.level] : 0))

const PHASE_HEADLINE: Partial<Record<DirectMediaLinkPhase, string>> = {
  idle: '未连接',
  'waiting-peer': '等待对方加入',
  signaling: '信令协商中',
  ice: 'ICE 穿透中',
  connecting: '正在连接',
  reconnecting: '正在重新连接',
  disconnected: '连接已断开',
  'nat-failed': 'NAT 穿透失败',
  failed: '连接已中断',
}

const headline = computed(() => {
  if (props.status === 'connected') return QUALITY_LABEL[props.quality.level]
  const byPhase = props.phase ? PHASE_HEADLINE[props.phase] : undefined
  if (byPhase) return byPhase
  if (props.status === 'reconnecting') return '正在重新连接'
  if (props.status === 'failed') return '连接已中断'
  return '正在连接'
})

function delayWord(ms: number | null) {
  if (ms === null) return '检测中'
  if (ms <= 80) return `很低（${ms} 毫秒）`
  if (ms <= 150) return `正常（${ms} 毫秒）`
  if (ms <= 400) return `偏高（${ms} 毫秒）`
  return `很高（${ms} 毫秒）`
}

function lossWord(pct: number | null) {
  if (pct === null) return '检测中'
  if (pct < 0.5) return '几乎没有'
  if (pct <= 2) return `少量（${pct}%）`
  if (pct <= 8) return `较多（${pct}%）`
  return `严重（${pct}%）`
}

function fpsWord(fps: number | null) {
  if (fps === null) return '检测中'
  if (fps >= 20) return `流畅（${fps} 帧/秒）`
  if (fps >= 10) return `一般（${fps} 帧/秒）`
  return `卡顿（${fps} 帧/秒）`
}

const details = computed(() =>
  props.status === 'connected'
    ? [
        { label: '延迟', value: delayWord(props.quality.rttMs) },
        { label: '丢包', value: lossWord(props.quality.lossPct) },
        { label: '画面', value: fpsWord(props.quality.fps) },
      ]
    : [],
)
</script>

<template>
  <span
    class="dm-signal"
    :class="[`is-${status === 'connected' ? quality.level : phase === 'nat-failed' || phase === 'disconnected' ? 'failed' : status}`, `tone-${tone}`, `align-${align}`, `place-${placement}`]"
    tabindex="0"
    role="img"
    :aria-label="`网络信号：${headline}`"
    data-testid="dm-signal"
  >
    <span class="dm-signal-bars" aria-hidden="true">
      <span v-for="index in 3" :key="index" class="dm-signal-bar" :class="{ 'is-on': index <= bars }" />
    </span>
    <span class="dm-signal-card" role="tooltip">
      <strong>{{ headline }}</strong>
      <span v-for="item in details" :key="item.label" class="dm-signal-row">
        <span>{{ item.label }}</span>
        <span>{{ item.value }}</span>
      </span>
    </span>
  </span>
</template>

<style scoped>
.dm-signal {
  position: relative;
  display: inline-flex;
  flex: none;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  border-radius: var(--wao-radius-control);
  color: var(--wao-dm-signal-good);
  cursor: default;
}

.dm-signal:focus-visible {
  outline: 2px solid var(--wao-primary);
  outline-offset: 1px;
}

.dm-signal.is-fair {
  color: var(--wao-dm-signal-fair);
}

.dm-signal.is-poor,
.dm-signal.is-failed {
  color: var(--wao-dm-signal-poor);
}

/* 深色舞台 / 悬浮条上的弱网与失败态：使用深底专用红，保证 ≥ 4.5:1。 */
.dm-signal.tone-dark.is-poor,
.dm-signal.tone-dark.is-failed {
  color: var(--wao-dm-signal-poor-dark);
}

.dm-signal-bars {
  display: inline-flex;
  align-items: flex-end;
  gap: 2px;
  height: 12px;
}

.dm-signal-bar {
  width: 3px;
  border-radius: var(--wao-radius-checkbox);
  background: var(--wao-dm-signal-off);
}

.dm-signal.tone-dark .dm-signal-bar {
  background: var(--wao-dm-signal-off-dark);
}

.dm-signal-bar:nth-child(1) {
  height: 5px;
}

.dm-signal-bar:nth-child(2) {
  height: 8px;
}

.dm-signal-bar:nth-child(3) {
  height: 12px;
}

.dm-signal-bar.is-on,
.dm-signal.tone-dark .dm-signal-bar.is-on {
  background: currentColor;
}

.dm-signal.is-reconnecting .dm-signal-bars,
.dm-signal.is-connecting .dm-signal-bars {
  animation: dmSignalWait 1.2s ease-in-out infinite;
}

@keyframes dmSignalWait {
  0%,
  100% {
    opacity: 0.45;
  }
  50% {
    opacity: 1;
  }
}

.dm-signal-card {
  position: absolute;
  top: calc(100% + 8px);
  left: -8px;
  right: auto;
  z-index: 40;
  display: none;
  flex-direction: column;
  gap: 4px;
  min-width: 188px;
  padding: 10px 12px;
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-card);
  box-shadow: var(--wao-shadow-pop);
  color: var(--wao-text);
  font-size: var(--wao-font-caption);
  line-height: 1.5;
  text-align: left;
  white-space: nowrap;
}

.dm-signal.align-end .dm-signal-card {
  left: auto;
  right: -8px;
}

.dm-signal.place-above .dm-signal-card {
  top: auto;
  bottom: calc(100% + 8px);
}

.dm-signal-card > strong {
  font-size: var(--wao-font-help);
  font-weight: 600;
}

.dm-signal-row {
  display: flex;
  justify-content: space-between;
  gap: 16px;
  color: var(--wao-text-3);
}

.dm-signal-row > span:last-child {
  color: var(--wao-text-2);
}

.dm-signal:hover .dm-signal-card,
.dm-signal:focus-visible .dm-signal-card {
  display: flex;
}

@media (prefers-reduced-motion: reduce) {
  .dm-signal.is-reconnecting .dm-signal-bars,
  .dm-signal.is-connecting .dm-signal-bars {
    animation: none;
  }
}
</style>
