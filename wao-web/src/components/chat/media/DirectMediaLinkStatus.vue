<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import WaoPopover from '@/components/ui/WaoPopover.vue'
import { useDirectMedia } from '@/stores/directMedia'
import { DIRECT_MEDIA_CANDIDATE_TYPES, type DirectMediaCandidateType, type DirectMediaLinkPhase } from '@/types/directMedia'
import DirectMediaSignal from './DirectMediaSignal.vue'

const props = withDefaults(
  defineProps<{
    tone?: 'light' | 'dark'
    align?: 'start' | 'end'
    /** 紧凑模式只保留信号、重试与诊断入口，不展示阶段文字。 */
    compact?: boolean
    /** 悬浮提示弹出方向；聊天区浅色伴随条默认向上，避开下方消息快捷栏。 */
    tooltipPlacement?: 'above' | 'below'
  }>(),
  { tone: 'light', align: 'start', compact: false, tooltipPlacement: undefined },
)

const media = useDirectMedia()
const diagButton = ref<HTMLButtonElement>()
const diagOpen = ref(false)
const diagTipVisible = ref(false)
const resolvedTooltipPlacement = computed<'above' | 'below'>(
  () => props.tooltipPlacement ?? (props.tone === 'light' ? 'above' : 'below'),
)
const emit = defineEmits<{ 'diag-open-change': [open: boolean] }>()
watch(diagOpen, (open) => {
  if (open) diagTipVisible.value = false
  emit('diag-open-change', open)
})

const PHASE_TEXT: Record<DirectMediaLinkPhase, string> = {
  idle: '',
  'waiting-peer': '',
  signaling: '信令协商中…',
  ice: 'ICE 穿透中…',
  connecting: '正在连接 LiveKit SFU…',
  connected: '',
  reconnecting: '网络波动，正在重新连接…',
  disconnected: '连接已断开',
  'nat-failed': 'NAT 穿透失败：当前网络受限或代理拦截，需中继服务 TURN',
  failed: '连接已中断',
}

const PHASE_NAME: Record<DirectMediaLinkPhase, string> = {
  idle: '未开始',
  'waiting-peer': '等待对方加入',
  signaling: '信令协商中',
  ice: 'ICE 穿透中',
  connecting: '连接中',
  connected: '已连接',
  reconnecting: '正在重新连接',
  disconnected: '已断开',
  'nat-failed': 'NAT 穿透失败',
  failed: '连接已中断',
}

const ROOM_STATE_LABEL: Record<string, string> = {
  connected: '已连接',
  connecting: '连接中',
  reconnecting: '重连中',
  signalReconnecting: '信令重连中',
  disconnected: '已断开',
}

const CANDIDATE_LABEL: Record<DirectMediaCandidateType, string> = {
  host: 'host',
  srflx: 'srflx',
  prflx: 'prflx',
  relay: 'relay',
}

const phase = computed(() => media.linkPhase)
const diag = computed(() => media.diagnostics)
const isLiveKit = computed(() => diag.value.transportMode === 'livekit' || media.transportMode === 'livekit')
const text = computed(() => {
  if (phase.value === 'waiting-peer') return media.screenOwner === 'me' ? '本地画面已就绪 · 等待对方观看' : '等待对方加入'
  if (phase.value === 'connecting') return isLiveKit.value ? '正在连接 LiveKit SFU…' : '正在连接…'
  if ((phase.value === 'failed' || phase.value === 'disconnected') && media.connectionError) {
    return media.connectionError
  }
  return PHASE_TEXT[phase.value]
})
const canRetry = computed(() => phase.value === 'nat-failed' || phase.value === 'failed' || phase.value === 'disconnected')
const canDiagnose = computed(() => phase.value !== 'idle' && phase.value !== 'waiting-peer')

const liveKitRoomStateText = computed(() => {
  const raw = diag.value.roomState ?? (phase.value === 'connected' ? 'connected' : phase.value)
  return ROOM_STATE_LABEL[raw] ?? raw
})

const liveKitProtocolText = computed(() => {
  if (diag.value.protocol) return diag.value.protocol
  return phase.value === 'failed' || phase.value === 'disconnected' ? '—' : '检测中'
})

const liveKitVideoMetrics = computed(() => {
  const res = diag.value.resolution
  const fps = diag.value.fps ?? media.quality.fps
  if (res && fps !== null) return `${res} · ${fps} fps`
  if (res) return res
  if (fps !== null) return `${fps} fps`
  return '—'
})

const liveKitBitrateText = computed(() =>
  diag.value.bitrateKbps !== null && diag.value.bitrateKbps !== undefined ? `${diag.value.bitrateKbps} kbps` : '—',
)

const liveKitNetworkMetrics = computed(() => {
  const rtt = diag.value.rttMs ?? media.quality.rttMs
  const loss = diag.value.lossPct ?? media.quality.lossPct
  const parts: string[] = []
  if (rtt !== null && rtt !== undefined) parts.push(`${rtt} ms`)
  if (loss !== null && loss !== undefined) parts.push(`${loss}%`)
  if (parts.length) return parts.join(' · ')
  return phase.value === 'failed' || phase.value === 'disconnected' ? '—' : '检测中'
})

function counts(side: 'localCandidates' | 'remoteCandidates') {
  const value = diag.value[side]
  const parts = DIRECT_MEDIA_CANDIDATE_TYPES.filter((type) => type !== 'prflx' || value.prflx > 0).map(
    (type) => `${CANDIDATE_LABEL[type]} ${value[type]}`,
  )
  return parts.join(' · ')
}

const advice = computed(() => {
  if (phase.value !== 'nat-failed' && phase.value !== 'failed' && phase.value !== 'disconnected') return ''
  if (isLiveKit.value) {
    const reason = diag.value.failureReason || media.connectionError
    return reason
      ? `${reason}。请检查当前网络或代理设置后点击「重试连接」。`
      : '与 LiveKit SFU 媒体节点的连接已中断，请检查网络后点击「重试连接」。'
  }
  if (!diag.value.turnConfigured) {
    return '双方没有可用的直连路径（对称 NAT / CGNAT / 代理或 TUN 拦截 UDP）。请联系管理员部署 TURN 中继，或关闭代理后点击「重试连接」。'
  }
  if (!diag.value.localCandidates.relay) {
    return '已配置 TURN 但未收集到 relay 候选，请检查 TURN 服务端口（3478 UDP/TCP 或 5349 TLS）是否可达。'
  }
  return '已通过 TURN 中继尝试连接，请检查网络后点击「重试连接」。'
})

function retry() {
  media.retryConnection()
}

function showDiagTip() {
  if (!diagOpen.value) diagTipVisible.value = true
}

function hideDiagTip() {
  diagTipVisible.value = false
}

function toggleDiag() {
  diagTipVisible.value = false
  diagOpen.value = !diagOpen.value
}
</script>

<template>
  <span class="dm-link" :class="[`tone-${props.tone}`, `is-${phase}`]" data-testid="dm-link-status" :data-phase="phase">
    <DirectMediaSignal
      :quality="media.quality"
      :status="media.connection"
      :phase="phase"
      :bitrate-kbps="diag.bitrateKbps"
      :tone="props.tone"
      :align="props.align"
      :placement="resolvedTooltipPlacement"
    />
    <span v-if="!props.compact && text" class="dm-link-text" role="status" data-testid="dm-link-text">{{ text }}</span>
    <span v-if="canRetry || canDiagnose" class="dm-link-actions">
      <button
        v-if="canRetry"
        type="button"
        class="dm-ctl"
        :class="{ 'on-dark': props.tone === 'dark' }"
        data-testid="dm-retry"
        @click="retry"
      >
        <i class="ri-refresh-line" aria-hidden="true" />重试连接
      </button>
      <button
        v-if="canDiagnose"
        ref="diagButton"
        type="button"
        class="dm-ctl is-icon dm-diag-btn"
        :class="{ 'on-dark': props.tone === 'dark', 'is-active': diagOpen }"
        :aria-expanded="diagOpen"
        aria-haspopup="dialog"
        aria-label="连接诊断"
        data-testid="dm-diag-toggle"
        @pointerenter="showDiagTip"
        @pointerleave="hideDiagTip"
        @mouseleave="hideDiagTip"
        @focus="showDiagTip"
        @blur="hideDiagTip"
        @click="toggleDiag"
      >
        <i class="ri-pulse-line" aria-hidden="true" />
        <span
          class="dm-diag-tip"
          :class="[`is-${resolvedTooltipPlacement}`, { 'is-visible': diagTipVisible && !diagOpen }]"
          role="tooltip"
          :data-placement="resolvedTooltipPlacement"
          data-testid="dm-diag-tooltip"
        >连接诊断</span>
      </button>
    </span>
    <WaoPopover
      v-if="diagOpen && diagButton"
      :anchor="diagButton"
      width="300px"
      :align-start="props.align === 'start'"
      @close="diagOpen = false"
    >
      <div class="dm-diag dm-ui" role="group" aria-label="连接诊断" data-testid="dm-diag">
        <div class="dm-diag-head">
          <strong>连接诊断</strong>
          <span :class="`is-${phase}`">{{ PHASE_NAME[phase] }}</span>
        </div>
        <p
          v-if="phase === 'reconnecting'"
          class="dm-diag-note"
          data-testid="dm-diag-reconnecting-note"
        >
          正在恢复媒体链路，重连后自动恢复统计
        </p>
        <dl v-if="isLiveKit" class="dm-diag-list" data-testid="dm-diag-livekit">
          <div><dt>传输架构</dt><dd data-testid="dm-diag-arch">LiveKit SFU</dd></div>
          <div><dt>房间状态</dt><dd data-testid="dm-diag-room-state">{{ liveKitRoomStateText }}</dd></div>
          <div><dt>实时传输协议</dt><dd data-testid="dm-diag-protocol">{{ liveKitProtocolText }}</dd></div>
          <div><dt>分辨率 / 帧率</dt><dd data-testid="dm-diag-video">{{ liveKitVideoMetrics }}</dd></div>
          <div><dt>码率</dt><dd data-testid="dm-diag-bitrate">{{ liveKitBitrateText }}</dd></div>
          <div><dt>RTT / 丢包率</dt><dd data-testid="dm-diag-net">{{ liveKitNetworkMetrics }}</dd></div>
        </dl>
        <dl v-else class="dm-diag-list">
          <div><dt>ICE 状态</dt><dd>{{ diag.iceState }}</dd></div>
          <div><dt>本端候选</dt><dd data-testid="dm-diag-local">{{ counts('localCandidates') }}</dd></div>
          <div><dt>对端候选</dt><dd data-testid="dm-diag-remote">{{ counts('remoteCandidates') }}</dd></div>
          <div><dt>选中路径</dt><dd>{{ diag.selectedPair ?? '—' }}</dd></div>
          <div><dt>STUN</dt><dd>{{ diag.stunConfigured ? '已配置' : '未配置' }}</dd></div>
          <div>
            <dt>TURN 中继</dt>
            <dd data-testid="dm-diag-turn">{{ diag.turnConfigured ? '已配置' : '未配置' }}</dd>
          </div>
        </dl>
        <p v-if="advice" class="dm-diag-advice" data-testid="dm-diag-advice">{{ advice }}</p>
        <button v-if="canRetry" type="button" class="dm-ctl dm-diag-retry" @click="retry">
          <i class="ri-refresh-line" aria-hidden="true" />重试连接
        </button>
      </div>
    </WaoPopover>
  </span>
</template>

<style scoped>
.dm-link {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  max-width: 100%;
}

.dm-link-actions {
  display: inline-flex;
  flex: none;
  align-items: center;
  gap: 6px;
}

.dm-link-text {
  overflow: hidden;
  min-width: 0;
  color: var(--wao-text-2);
  font-size: var(--wao-font-caption);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.dm-link.is-nat-failed,
.dm-link.is-failed,
.dm-link.is-disconnected {
  flex-wrap: wrap;
  row-gap: 4px;
}

.dm-link.tone-dark .dm-link-text {
  color: var(--wao-dm-stage-text-2);
}

.dm-link.is-nat-failed .dm-link-text,
.dm-link.is-failed .dm-link-text,
.dm-link.is-disconnected .dm-link-text {
  flex: 1 1 auto;
  overflow: visible;
  color: var(--wao-danger-strong);
  font-weight: 500;
  line-height: 1.4;
  text-overflow: clip;
  white-space: normal;
}

.dm-link.tone-dark.is-nat-failed .dm-link-text,
.dm-link.tone-dark.is-failed .dm-link-text,
.dm-link.tone-dark.is-disconnected .dm-link-text {
  color: var(--wao-dm-signal-poor-dark);
}

.dm-diag-btn {
  position: relative;
}

.dm-diag-tip {
  position: absolute;
  left: 50%;
  z-index: 30;
  display: none;
  align-items: center;
  padding: 3px 8px;
  border-radius: var(--wao-radius-control-inner);
  background: var(--wao-media-overlay-hover);
  color: var(--wao-media-overlay-fg);
  box-shadow: var(--wao-shadow-pop);
  font-size: var(--wao-font-caption);
  font-weight: var(--wao-weight-body);
  line-height: 1.3;
  white-space: nowrap;
  pointer-events: none;
  transform: translateX(-50%);
}

.dm-diag-tip.is-above {
  bottom: calc(100% + 4px);
  top: auto;
}

.dm-diag-tip.is-below {
  top: calc(100% + 7px);
  bottom: auto;
}

.dm-diag-tip.is-visible {
  display: inline-flex;
}

.dm-diag {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 6px 8px;
  color: var(--wao-text);
  font-size: var(--wao-font-caption);
}

.dm-diag-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.dm-diag-head > strong {
  font-size: var(--wao-font-body);
  font-weight: 600;
}

.dm-diag-head > span {
  padding: 1px 8px;
  border-radius: var(--wao-radius-pill);
  background: var(--wao-primary-soft);
  color: var(--wao-primary-text);
}

.dm-diag-head > span.is-nat-failed,
.dm-diag-head > span.is-failed,
.dm-diag-head > span.is-disconnected {
  background: var(--wao-danger-bg);
  color: var(--wao-danger-strong);
}

.dm-diag-list {
  display: flex;
  flex-direction: column;
  gap: 4px;
  margin: 0;
}

.dm-diag-list > div {
  display: flex;
  justify-content: space-between;
  gap: 12px;
}

.dm-diag-list dt {
  color: var(--wao-text-3);
}

.dm-diag-list dd {
  margin: 0;
  color: var(--wao-text-2);
  font-variant-numeric: tabular-nums;
  text-align: right;
}

.dm-diag-note {
  margin: 0;
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
  line-height: 1.5;
}

.dm-diag-advice {
  margin: 0;
  padding: 8px 10px;
  border: 1px solid var(--wao-warning-line);
  border-radius: var(--wao-radius-control);
  background: var(--wao-warning-bg);
  color: var(--wao-warning-strong);
  line-height: 1.5;
}

.dm-diag-retry {
  align-self: flex-end;
}
</style>
