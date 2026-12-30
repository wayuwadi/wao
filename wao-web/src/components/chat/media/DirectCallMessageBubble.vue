<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import type { DirectCallMode, DirectCallStatus, MessageMeta } from '@/api/conversations'
import { toast } from '@/composables/toast'
import { useConversations } from '@/stores/conversations'
import { useDataStore } from '@/stores/data'
import { useDirectMedia, type DirectMediaPeer } from '@/stores/directMedia'
import { useSessionStore } from '@/stores/session'

const props = defineProps<{
  meta: MessageMeta
  roomId: string
  mine: boolean
  peer: DirectMediaPeer | null
  fallbackBody?: string
  sourceSeq?: number
}>()

const media = useDirectMedia()
const data = useDataStore()
const conversations = useConversations()
const session = useSessionStore()
const router = useRouter()
const now = ref(Date.now())
const todoBusy = ref(false)
const todoCreated = ref(false)
let timer: ReturnType<typeof setInterval> | undefined

const mode = computed<DirectCallMode>(() => {
  if (props.meta.mode === 'screen' || props.meta.mode === 'video' || props.meta.mode === 'audio') {
    return props.meta.mode
  }
  return 'video'
})

const status = computed<DirectCallStatus>(() => {
  if (props.meta.status === 'active' || props.meta.status === 'ended' || props.meta.status === 'canceled') {
    return props.meta.status
  }
  return 'ended'
})

const isLive = computed(() => status.value === 'active')

function stopTicker() {
  if (timer !== undefined) {
    clearInterval(timer)
    timer = undefined
  }
}

watch(
  isLive,
  (live) => {
    stopTicker()
    if (live) {
      now.value = Date.now()
      timer = setInterval(() => {
        now.value = Date.now()
      }, 1000)
    }
  },
  { immediate: true },
)

onBeforeUnmount(stopTicker)

function formatDuration(sec: number): string {
  const safe = Math.max(0, Math.floor(sec))
  const m = String(Math.floor(safe / 60)).padStart(2, '0')
  const s = String(safe % 60).padStart(2, '0')
  return `${m}:${s}`
}

const liveDurationSec = computed(() => {
  const startedAt = typeof props.meta.startedAt === 'number' && props.meta.startedAt > 0
    ? props.meta.startedAt
    : null
  if (!startedAt) return 0
  return Math.max(0, Math.floor((now.value - startedAt) / 1000))
})

const labelText = computed(() => {
  if (status.value === 'active') {
    const prefix =
      mode.value === 'screen'
        ? '共享屏幕中'
        : mode.value === 'video'
          ? '视频通话中'
          : '语音通话中'
    return `${prefix} ${formatDuration(liveDurationSec.value)}`
  }
  if (status.value === 'canceled') {
    return '已取消'
  }
  const sec =
    typeof props.meta.durationSec === 'number' && Number.isFinite(props.meta.durationSec)
      ? props.meta.durationSec
      : 0
  const mmss = formatDuration(sec)
  if (mode.value === 'screen') return `共享屏幕 ${mmss}`
  if (props.meta.peerJoined) return `通话时长 ${mmss}`
  if (mode.value === 'video') return `伴随视频 ${mmss}`
  return `伴随语音 ${mmss}`
})

const alreadyJoined = computed(
  () => media.isActiveRoom(props.roomId) && (media.hasLocalActiveMedia || media.watching),
)

const showJoinButton = computed(
  () => isLive.value && !props.mine && !alreadyJoined.value && !!props.peer,
)

const isEnded = computed(() => status.value === 'ended')

const endedDurationText = computed(() => {
  const sec =
    typeof props.meta.durationSec === 'number' && Number.isFinite(props.meta.durationSec)
      ? props.meta.durationSec
      : 0
  return formatDuration(sec)
})

const modeDisplayName = computed(() => {
  if (mode.value === 'screen') return '共享屏幕'
  if (mode.value === 'video') return '视频通话'
  return '语音通话'
})

const todoPrefillTitle = computed(() => {
  const peerName = props.peer?.name?.trim() || '对方'
  return `跟进「${peerName}」${modeDisplayName.value}（${endedDurationText.value}）`
})

function resolveRoom() {
  return conversations.state.rooms.find((r) => r.id === props.roomId) ?? null
}

function resolveSourceSeq(): number | null {
  if (typeof props.sourceSeq === 'number' && Number.isFinite(props.sourceSeq) && props.sourceSeq > 0) {
    return props.sourceSeq
  }
  const room = resolveRoom()
  const entry = room ? conversations.recentPage(room) : undefined
  const callId = props.meta.callId
  if (entry?.page.messages?.length && callId) {
    const matched = entry.page.messages.find((m) => m.meta?.callId === callId)
    if (matched && typeof matched.seq === 'number' && matched.seq > 0) return matched.seq
  }
  return null
}

function joinCall() {
  if (!props.peer) return
  void media.watchPeer(props.roomId, { ...props.peer })
}

async function createFollowUpTodo() {
  if (!isEnded.value || todoBusy.value) return
  todoBusy.value = true
  try {
    const seq = resolveSourceSeq()
    const seqs = seq ? [seq] : []
    const title = todoPrefillTitle.value
    const owner = session.userId
    const result = await data.addTask({
      title,
      desc: '',
      owner,
      project: '',
      pr: 'P2',
      due: '',
      ...(seqs.length ? { sourceConversation: { roomId: props.roomId, seqs } } : {}),
    })
    if (!result.persisted) {
      toast('待办尚未同步，请在收集箱重试', 'ri-error-warning-line')
      return
    }
    todoCreated.value = true
    if (seqs.length && result.task?.id) {
      const roomRef = resolveRoom() ?? { id: props.roomId, joinedSeq: 0 }
      conversations.stageOptimisticConversions(roomRef, seqs, {
        kind: 'todo',
        targetId: result.task.id,
        creatorId: owner,
        creatorName: session.account?.member.name || '我',
        status: 'active',
        targetTitle: title,
        targetStatus: '待办',
        targetRoute: `/todo?task=${result.task.id}`,
      })
      void conversations.syncTodoConversion(roomRef, seqs, result.task.id, false).catch(() => undefined)
    }
    toast('已记为待办', 'ri-checkbox-circle-line')
  } catch {
    toast('创建待办失败，请重试', 'ri-error-warning-line')
  } finally {
    todoBusy.value = false
  }
}

function openVoiceRecordings() {
  if (router && typeof router.push === 'function') {
    void router.push('/voice-recordings')
    return
  }
  window.dispatchEvent(new CustomEvent('wao-open-voice-recordings'))
}
</script>

<template>
  <div
    class="dc-bubble"
    :class="{ 'is-live': isLive, 'is-canceled': status === 'canceled', 'is-mine': mine }"
    :data-call-status="status"
    :data-call-mode="mode"
    data-testid="direct-call-bubble"
  >
    <span v-if="isLive" class="dc-live-dot" aria-hidden="true" />
    <span class="dc-label wao-tabular" data-testid="direct-call-bubble-label">{{ labelText }}</span>
    <span class="dc-icon" aria-hidden="true">
      <svg
        v-if="mode === 'screen'"
        width="17"
        height="17"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="1.7"
        stroke-linecap="round"
        stroke-linejoin="round"
      >
        <rect x="3" y="4.5" width="18" height="12.5" rx="2" />
        <path d="M8.5 20h7M12 17v3" />
      </svg>
      <svg
        v-else-if="mode === 'video'"
        width="17"
        height="17"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="1.7"
        stroke-linecap="round"
        stroke-linejoin="round"
      >
        <rect x="3.5" y="6.5" width="12.5" height="11" rx="2.2" />
        <path d="M16 10l4.5-2.5v9L16 14" />
      </svg>
      <svg
        v-else
        width="17"
        height="17"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="1.7"
        stroke-linecap="round"
        stroke-linejoin="round"
      >
        <path
          d="M6.5 4.5h3l1.3 3.4-1.8 1.4a11 11 0 0 0 5.7 5.7l1.4-1.8 3.4 1.3v3a1.7 1.7 0 0 1-1.8 1.7A14.5 14.5 0 0 1 4.8 6.3 1.7 1.7 0 0 1 6.5 4.5z"
        />
      </svg>
    </span>
    <button
      v-if="showJoinButton"
      type="button"
      class="dc-join-btn"
      :disabled="!!media.busy"
      data-testid="direct-call-bubble-join"
      @click.stop="joinCall"
    >
      加入
    </button>
    <span
      v-if="isEnded"
      class="dc-ended-actions"
      data-testid="direct-call-ended-actions"
    >
      <button
        type="button"
        class="dc-micro-btn"
        :class="{ 'is-done': todoCreated }"
        :disabled="todoBusy"
        :title="`记待办：${todoPrefillTitle}`"
        data-testid="direct-call-action-todo"
        @click.stop="createFollowUpTodo"
      >
        <i :class="todoCreated ? 'ri-check-line' : 'ri-checkbox-circle-line'" aria-hidden="true" />
        <span>{{ todoCreated ? '已记待办' : '记待办' }}</span>
      </button>
      <button
        type="button"
        class="dc-micro-btn"
        title="查看录音纪要"
        data-testid="direct-call-action-recordings"
        @click.stop="openVoiceRecordings"
      >
        <i class="ri-mic-line" aria-hidden="true" />
        <span>录音纪要</span>
      </button>
    </span>
  </div>
</template>

<style scoped>
.dc-bubble {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 8px;
  row-gap: 4px;
  max-width: 100%;
  min-height: 24px;
  color: var(--wao-text);
  font-size: var(--wao-font-body);
  font-weight: 500;
  line-height: 1.4;
}

.dc-bubble.is-canceled {
  color: var(--wao-text-2);
}

.dc-live-dot {
  position: relative;
  display: inline-block;
  flex: none;
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--wao-dm-live-camera);
  color: var(--wao-dm-live-camera);
}

.dc-live-dot::after {
  content: '';
  position: absolute;
  inset: -3px;
  border: 1.5px solid currentColor;
  border-radius: 50%;
  opacity: 0;
  animation: dcBubblePulse 1.8s ease-out infinite;
}

.dc-label {
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.dc-icon {
  display: inline-flex;
  flex: none;
  align-items: center;
  justify-content: center;
  color: currentColor;
}

.dc-bubble > button.dc-join-btn[type='button'] {
  flex: none;
  min-height: 24px;
  padding: 0 10px;
  margin-left: 2px;
  border: 0;
  border-radius: var(--wao-radius-pill);
  background: var(--wao-dm-call-join-bg);
  color: var(--wao-dm-call-join-text);
  font-family: inherit;
  font-size: var(--wao-font-caption);
  font-weight: 600;
  line-height: 1;
  cursor: pointer;
  transition: background-color 0.16s ease;
}

.dc-bubble > button.dc-join-btn[type='button']:not(:disabled):hover {
  background: var(--wao-dm-call-join-hover);
  color: var(--wao-dm-call-join-text);
}

.dc-bubble > button.dc-join-btn[type='button']:focus-visible {
  outline: 2px solid var(--wao-primary);
  outline-offset: 2px;
}

.dc-ended-actions {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px;
  row-gap: 4px;
  max-width: 100%;
  opacity: 0;
  pointer-events: none;
  transition: opacity 0.16s ease;
}

.dc-bubble:hover .dc-ended-actions,
.dc-bubble:focus-within .dc-ended-actions {
  opacity: 1;
  pointer-events: auto;
}

.dc-ended-actions > button.dc-micro-btn[type='button'] {
  display: inline-flex;
  flex: none;
  align-items: center;
  gap: 3px;
  min-height: 22px;
  padding: 0 7px;
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-pill);
  background: var(--wao-bg-card);
  color: var(--wao-text-2);
  font-family: inherit;
  font-size: var(--wao-font-caption);
  font-weight: 500;
  line-height: 1.2;
  white-space: nowrap;
  cursor: pointer;
  transition:
    background-color 0.16s ease,
    border-color 0.16s ease,
    color 0.16s ease;
}

.dc-ended-actions > button.dc-micro-btn[type='button'] > i {
  font-size: var(--wao-font-caption);
  line-height: 1;
}

.dc-ended-actions > button.dc-micro-btn[type='button']:not(:disabled):hover {
  border-color: var(--wao-primary-line);
  background: var(--wao-primary-soft);
  color: var(--wao-primary-text);
}

.dc-ended-actions > button.dc-micro-btn.is-done[type='button'] {
  border-color: var(--wao-success-line);
  background: var(--wao-success-bg);
  color: var(--wao-success-strong);
}

.dc-ended-actions > button.dc-micro-btn[type='button']:focus-visible {
  outline: 2px solid var(--wao-primary);
  outline-offset: 2px;
}

.dc-ended-actions > button.dc-micro-btn[type='button']:disabled {
  opacity: 0.6;
  cursor: default;
}

@media (pointer: coarse) {
  .dc-ended-actions {
    opacity: 1;
    pointer-events: auto;
  }
}

@keyframes dcBubblePulse {
  0% {
    opacity: 0.7;
    transform: scale(0.7);
  }
  100% {
    opacity: 0;
    transform: scale(1.65);
  }
}

@media (prefers-reduced-motion: reduce) {
  .dc-live-dot::after {
    animation: none;
  }
  .dc-ended-actions,
  .dc-ended-actions > button.dc-micro-btn[type='button'] {
    transition: none;
  }
}
</style>
