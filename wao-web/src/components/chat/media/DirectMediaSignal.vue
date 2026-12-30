<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import type { DirectMediaConnectionStatus, DirectMediaLinkPhase, DirectMediaQuality } from '@/types/directMedia'
import { QUALITY_BARS, QUALITY_LABEL } from '@/utils/directMediaEngine'

export type DirectMediaQualityLamp = 'good' | 'poor' | 'reconnecting'

const props = withDefaults(
  defineProps<{
    quality: DirectMediaQuality
    status: DirectMediaConnectionStatus
    tone?: 'light' | 'dark'
    align?: 'start' | 'end'
    placement?: 'above' | 'below'
    /** 可选的界面阶段：区分等待对方 / 信令协商 / ICE 穿透 / NAT 穿透失败。 */
    phase?: DirectMediaLinkPhase
    /** 实时码率（kbps），由 LiveKit getStats 采集。 */
    bitrateKbps?: number | null
  }>(),
  { tone: 'light', align: 'start', placement: 'below', phase: undefined, bitrateKbps: null },
)

const rootEl = ref<HTMLElement>()
const pinned = ref(false)

const bars = computed(() => (props.status === 'connected' ? QUALITY_BARS[props.quality.level] : 0))

const lampState = computed<DirectMediaQualityLamp>(() => {
  if (
    props.status === 'reconnecting' ||
    props.status === 'failed' ||
    props.phase === 'reconnecting' ||
    props.phase === 'failed' ||
    props.phase === 'disconnected' ||
    props.phase === 'nat-failed'
  ) {
    return 'reconnecting'
  }
  if (props.status === 'connected' && (props.quality.level === 'fair' || props.quality.level === 'poor')) {
    return 'poor'
  }
  return 'good'
})

const LAMP_LABEL: Record<DirectMediaQualityLamp, string> = {
  good: '流畅',
  poor: '波动',
  reconnecting: '重连中',
}

const lampLabel = computed(() => LAMP_LABEL[lampState.value])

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

function bitrateWord(kbps: number | null | undefined) {
  if (kbps === null || kbps === undefined) return '检测中'
  return `${kbps} kbps`
}

const details = computed(() =>
  props.status === 'connected'
    ? [
        { label: 'RTT', value: delayWord(props.quality.rttMs) },
        { label: '丢包', value: lossWord(props.quality.lossPct) },
        { label: 'FPS', value: fpsWord(props.quality.fps) },
        { label: '码率', value: bitrateWord(props.bitrateKbps) },
      ]
    : [],
)

const statusHint = computed(() => {
  if (props.status === 'connected') return ''
  if (props.status === 'reconnecting' || props.phase === 'reconnecting') {
    return '正在恢复媒体链路，重连后自动恢复统计'
  }
  if (
    props.status === 'failed' ||
    props.phase === 'failed' ||
    props.phase === 'disconnected' ||
    props.phase === 'nat-failed'
  ) {
    return '媒体链路已中断，可点击重试连接恢复通话'
  }
  return '正在建立媒体链路，连通后显示实时统计'
})

function togglePinned() {
  pinned.value = !pinned.value
}

function onKeydown(event: KeyboardEvent) {
  if (event.key === 'Escape' && pinned.value) {
    event.preventDefault()
    pinned.value = false
    return
  }
  if (event.key === 'Enter' || event.key === ' ') {
    event.preventDefault()
    togglePinned()
  }
}

function onDocumentPointerDown(event: PointerEvent) {
  if (!pinned.value) return
  const target = event.target as Node | null
  if (target && rootEl.value?.contains(target)) return
  pinned.value = false
}

onMounted(() => {
  document.addEventListener('pointerdown', onDocumentPointerDown)
})

onBeforeUnmount(() => {
  document.removeEventListener('pointerdown', onDocumentPointerDown)
})
</script>

<template>
  <span
    ref="rootEl"
    class="dm-signal"
    :class="[
      `is-${status === 'connected' ? quality.level : phase === 'nat-failed' || phase === 'disconnected' ? 'failed' : status}`,
      `tone-${tone}`,
      `align-${align}`,
      `place-${placement}`,
      { 'is-open': pinned },
    ]"
    tabindex="0"
    role="button"
    :aria-expanded="pinned"
    :aria-label="`网络信号：${headline}（${lampLabel}）`"
    data-testid="dm-signal"
    @click.stop="togglePinned"
    @keydown="onKeydown"
  >
    <span
      class="dm-quality-lamp"
      :class="`lamp-${lampState}`"
      :data-lamp="lampState"
      data-testid="dm-quality-lamp"
      aria-hidden="true"
    />
    <span class="dm-signal-bars" aria-hidden="true">
      <span v-for="index in 3" :key="index" class="dm-signal-bar" :class="{ 'is-on': index <= bars }" />
    </span>
    <span class="dm-signal-card" role="tooltip" data-testid="dm-signal-card">
      <span class="dm-signal-head">
        <strong>{{ headline }}</strong>
        <span class="dm-signal-lamp-pill" :class="`lamp-${lampState}`">{{ lampLabel }}</span>
      </span>
      <span v-for="item in details" :key="item.label" class="dm-signal-row">
        <span>{{ item.label }}</span>
        <span>{{ item.value }}</span>
      </span>
      <span v-if="statusHint" class="dm-signal-note" data-testid="dm-signal-reconnecting-note">
        {{ statusHint }}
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
  gap: 5px;
  min-width: 24px;
  height: 24px;
  padding: 0 4px;
  border-radius: var(--wao-radius-control);
  color: var(--wao-dm-signal-good);
  cursor: pointer;
}

.dm-quality-lamp {
  display: inline-block;
  flex: none;
  width: 7px;
  height: 7px;
  border-radius: var(--wao-radius-pill);
  background: var(--wao-dm-signal-good);
}

.dm-quality-lamp.lamp-poor {
  background: var(--wao-dm-signal-fair);
}

.dm-quality-lamp.lamp-reconnecting {
  background: var(--wao-dm-signal-poor);
}

.dm-signal.tone-dark .dm-quality-lamp.lamp-reconnecting {
  background: var(--wao-dm-signal-poor-dark);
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
  left: 0;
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
  right: 0;
}

.dm-signal.place-above .dm-signal-card {
  top: auto;
  bottom: calc(100% + 8px);
}

.dm-signal-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}

.dm-signal-head > strong {
  font-size: var(--wao-font-help);
  font-weight: 600;
}

.dm-signal-lamp-pill {
  padding: 1px 7px;
  border-radius: var(--wao-radius-pill);
  background: var(--wao-success-bg);
  color: var(--wao-success-strong);
  font-size: var(--wao-font-caption);
  font-weight: 600;
}

.dm-signal-lamp-pill.lamp-poor {
  background: var(--wao-warning-bg);
  color: var(--wao-warning-strong);
}

.dm-signal-lamp-pill.lamp-reconnecting {
  background: var(--wao-danger-bg);
  color: var(--wao-danger-strong);
}

.dm-signal-row {
  display: flex;
  justify-content: space-between;
  gap: 16px;
  color: var(--wao-text-3);
}

.dm-signal-row > span:last-child {
  color: var(--wao-text-2);
  font-variant-numeric: tabular-nums;
}

.dm-signal-note {
  margin-top: 2px;
  max-width: 220px;
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
  line-height: 1.45;
  white-space: normal;
}

.dm-signal:hover .dm-signal-card,
.dm-signal:focus-visible .dm-signal-card,
.dm-signal.is-open .dm-signal-card {
  display: flex;
}

@media (prefers-reduced-motion: reduce) {
  .dm-signal.is-reconnecting .dm-signal-bars,
  .dm-signal.is-connecting .dm-signal-bars {
    animation: none;
  }
}
</style>
