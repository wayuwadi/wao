<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import {
  fetchRhythmDashboard,
  setRhythmOccurrenceCompleted,
  setRhythmWorkdayStatus,
  updateRhythmTimer,
  type RhythmDashboard,
  type RhythmOccurrence,
} from '@/api/workdayRhythm'
import { toast } from '@/composables/toast'

const props = defineProps<{ date: string; reloadKey?: number }>()
const emit = defineEmits<{ loaded: [dashboard: RhythmDashboard] }>()
const dashboard = ref<RhythmDashboard | null>(null)
const firstPendingCountdownId = computed(
  () => dashboard.value?.checklist.find((item) => item.itemType === 'COUNTDOWN' && !item.completedAt)?.id ?? '',
)
const loading = ref(true)
const error = ref('')
const toggling = ref('')
const timerTick = ref(0)
const timerAnchors = new Map<string, { remaining: number; receivedAt: number }>()
const timerFinishFailed = new Set<string>()
let timerInterval: ReturnType<typeof setInterval> | null = null
let windowBlurred = false
let lastResumeTickAt = 0
const RESUME_THROTTLE_MS = 200

function isActive() {
  return (typeof document === 'undefined' || !document.hidden) && !windowBlurred
}

function advanceTimers() {
  timerTick.value += 1
  dashboard.value?.checklist.forEach((item) => {
    if (
      item.itemType === 'COUNTDOWN' &&
      item.timerRunning &&
      !item.completedAt &&
      remainingSeconds(item) === 0 &&
      !timerFinishFailed.has(item.id)
    ) {
      void timerAction(item, 'PAUSE', true)
    }
  })
}

function onTimerTick() {
  if (!isActive()) return
  advanceTimers()
}

function syncOnResume() {
  if (!isActive()) return
  const now = Date.now()
  if (now - lastResumeTickAt < RESUME_THROTTLE_MS) return
  lastResumeTickAt = now
  advanceTimers()
}

function onWindowBlur() {
  windowBlurred = true
}

function onWindowFocus() {
  windowBlurred = false
  syncOnResume()
}

function onVisibilityChange() {
  if (!document.hidden) syncOnResume()
}

function statusText(item: RhythmOccurrence) {
  if (item.status === 'ON_TIME') return '准时完成'
  if (item.status === 'COMPLETED_LATE') return '逾期完成'
  if (item.status === 'LATE') return '已逾期'
  if (item.status === 'UPCOMING') return `${item.startTime} 后开始`
  return `${item.dueNextDay ? '次日 ' : ''}${item.dueTime} 前完成`
}

async function load() {
  loading.value = true
  error.value = ''
  try {
    const result = await fetchRhythmDashboard(props.date)
    dashboard.value = result
    result.checklist.forEach(anchorTimer)
    emit('loaded', result)
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '每日面板暂时无法读取'
  } finally {
    loading.value = false
  }
}

function anchorTimer(item: RhythmOccurrence) {
  if (item.timerRemainingSeconds === null) return
  timerAnchors.set(item.id, { remaining: item.timerRemainingSeconds, receivedAt: Date.now() })
}

function remainingSeconds(item: RhythmOccurrence) {
  timerTick.value
  const anchor = timerAnchors.get(item.id)
  if (!anchor) return item.timerRemainingSeconds ?? 0
  if (!item.timerRunning) return anchor.remaining
  return Math.max(0, anchor.remaining - Math.floor((Date.now() - anchor.receivedAt) / 1000))
}

function timerText(item: RhythmOccurrence) {
  const total = remainingSeconds(item)
  return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`
}

function replaceOccurrence(saved: RhythmOccurrence) {
  const index = dashboard.value?.checklist.findIndex((entry) => entry.id === saved.id) ?? -1
  if (!dashboard.value || index < 0) return
  dashboard.value.checklist[index] = saved
  dashboard.value.completedCount = dashboard.value.checklist.filter(
    (entry) => entry.completedAt,
  ).length
  anchorTimer(saved)
}

async function timerAction(
  item: RhythmOccurrence,
  action: 'START' | 'PAUSE' | 'RESET',
  finished = false,
) {
  if (toggling.value) return
  if (!finished) timerFinishFailed.delete(item.id)
  toggling.value = item.id
  try {
    const saved = await updateRhythmTimer(item.id, action)
    timerFinishFailed.delete(item.id)
    replaceOccurrence(saved)
    if (saved.completedAt) {
      toast(`${saved.title}倒计时结束，今天的仪式完成了`, 'ri-timer-flash-line')
    } else if (!finished) {
      toast(
        action === 'START'
          ? `已开始${saved.title}`
          : action === 'PAUSE'
            ? `已暂停${saved.title}`
            : `已重置${saved.title}`,
        action === 'START' ? 'ri-play-line' : 'ri-check-line',
      )
    }
  } catch (cause) {
    if (finished) timerFinishFailed.add(item.id)
    toast(
      cause instanceof Error ? cause.message : '倒计时状态保存失败，请重试',
      'ri-error-warning-line',
    )
  } finally {
    toggling.value = ''
  }
}

async function toggle(item: RhythmOccurrence) {
  if (toggling.value) return
  toggling.value = item.id
  try {
    const saved = await setRhythmOccurrenceCompleted(item.id, !item.completedAt)
    replaceOccurrence(saved)
    toast(saved.completedAt ? `${saved.title}已完成` : `已撤销${saved.title}`, 'ri-check-line')
  } catch (cause) {
    toast(cause instanceof Error ? cause.message : '清单状态保存失败', 'ri-error-warning-line')
  } finally {
    toggling.value = ''
  }
}

async function restoreAutomaticWorkday() {
  if (!dashboard.value) return
  try {
    dashboard.value = await setRhythmWorkdayStatus(props.date, null)
    emit('loaded', dashboard.value)
  } catch (cause) {
    toast(
      cause instanceof Error ? cause.message : '自动工作日状态恢复失败',
      'ri-error-warning-line',
    )
  }
}

watch(
  () => [props.date, props.reloadKey],
  () => void load(),
)
onMounted(() => {
  void load()
  if (typeof window !== 'undefined') {
    window.addEventListener('blur', onWindowBlur)
    window.addEventListener('focus', onWindowFocus)
  }
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', onVisibilityChange)
  }
  timerInterval = setInterval(onTimerTick, 250)
})
onBeforeUnmount(() => {
  if (timerInterval) {
    clearInterval(timerInterval)
    timerInterval = null
  }
  if (typeof window !== 'undefined') {
    window.removeEventListener('blur', onWindowBlur)
    window.removeEventListener('focus', onWindowFocus)
  }
  if (typeof document !== 'undefined') {
    document.removeEventListener('visibilitychange', onVisibilityChange)
  }
})
</script>

<template>
  <div class="daily-panel">
    <div v-if="loading" class="panel-state">
      <i class="ri-loader-4-line" aria-hidden="true"></i>正在加载今日必做…
    </div>
    <div v-else-if="error" class="panel-state error" role="alert">
      <i class="ri-error-warning-line" aria-hidden="true"></i><span>{{ error }}</span
      ><button type="button" @click="load">重试</button>
    </div>
    <template v-else-if="dashboard">
      <article class="daily-card checklist-card">
        <header class="panel-head">
          <div>
            <h2>每日必做</h2>
            <p>
              {{ dashboard.workWeekLabel }} · {{ dashboard.workday ? '按工作日执行' : '今天休息' }}
              <button
                v-if="dashboard.workdayOverride !== null"
                type="button"
                class="restore-auto"
                @click="restoreAutomaticWorkday"
              >
                恢复自动判断
              </button>
            </p>
          </div>
        </header>
        <div v-if="!dashboard.checklist.length" class="empty-list">
          <i class="ri-checkbox-circle-line" aria-hidden="true"></i>今日无必做事项
        </div>
        <div v-else class="checklist-list">
          <article
            v-for="item in dashboard.checklist"
            :key="item.id"
            class="check-row"
            :class="[item.status.toLowerCase(), { done: item.completedAt }]"
          >
            <button
              v-if="item.itemType !== 'COUNTDOWN'"
              class="check-toggle"
              type="button"
              :disabled="toggling === item.id"
              :aria-label="item.completedAt ? `撤销${item.title}` : `完成${item.title}`"
              @click="toggle(item)"
            >
              <i
                :class="
                  item.completedAt ? 'ri-checkbox-circle-fill' : 'ri-checkbox-blank-circle-line'
                "
              ></i>
            </button>
            <i v-else class="ri-timer-line timer-icon" aria-hidden="true"></i>
            <span>
              <b>{{ item.title }}</b>
              <small>
                {{ statusText(item)
                }}<em v-if="item.occurrenceDate !== date">
                  · {{ item.occurrenceDate }} 的跨日事项</em
                >
              </small>
            </span>
            <strong v-if="item.itemType !== 'COUNTDOWN'" class="row-status">{{
              item.completionSource === 'ATTENDANCE' ? '考勤同步' : item.kind === 'PLAN' ? '自动联动' : item.completedAt ? '已完成' : '待完成'
            }}</strong>
            <div v-else class="timer-controls" :aria-label="`${item.title}倒计时`">
              <b class="timer-value" aria-live="polite">{{ timerText(item) }}</b>
              <button
                v-if="!item.completedAt"
                type="button"
                :class="{ 'timer-primary': firstPendingCountdownId === item.id }"
                :disabled="toggling === item.id"
                @click="timerAction(item, item.timerRunning ? 'PAUSE' : 'START')"
              >
                <i :class="item.timerRunning ? 'ri-pause-line' : 'ri-play-line'" aria-hidden="true"></i
                >{{
                  item.timerRunning
                    ? '暂停'
                    : remainingSeconds(item) < (item.durationSeconds ?? 0)
                      ? '继续'
                      : '开始'
                }}
              </button>
              <button
                v-if="remainingSeconds(item) < (item.durationSeconds ?? 0)"
                type="button"
                :disabled="toggling === item.id"
                @click="timerAction(item, 'RESET')"
              >
                <i class="ri-restart-line" aria-hidden="true"></i>重置
              </button>
            </div>
          </article>
        </div>
      </article>
    </template>
  </div>
</template>

<style scoped>
.daily-panel {
  display: contents;
}
.panel-state {
  grid-column: 1/-1;
  min-height: 150px;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 9px;
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-card);
  background: var(--wao-bg-card);
  color: var(--wao-text-3);
}
.panel-state.error {
  color: var(--wao-danger-strong);
}
.panel-state button,
.restore-auto {
  min-height: 36px;
  font-size: var(--wao-font-help);
  border: 0;
  background: none;
  color: var(--wao-text-2);
  text-decoration: underline;
  text-underline-offset: 2px;
  cursor: pointer;
}
.panel-state button:hover,
.restore-auto:hover {
  color: var(--wao-text);
}
.daily-card {
  height: 100%;
  min-width: 0;
  min-height: 0;
  box-sizing: border-box;
  padding: 18px;
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-card);
  background: var(--wao-bg-card);
  overflow-y: auto;
  overflow-x: hidden;
}
.checklist-card {
  grid-area: mustdo;
}
.panel-head {
  display: flex;
  justify-content: space-between;
  gap: 14px;
  align-items: flex-start;
  padding-bottom: 12px;
  border-bottom: 1px solid var(--wao-line);
}
.panel-head h2 {
  margin: 0 0 4px;
  font-size: var(--wao-font-card-title);
  color: var(--wao-text);
}
.panel-head p {
  margin: 0;
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
}
.checklist-list {
  margin-top: 6px;
}
.check-row {
  box-sizing: border-box;
  width: 100%;
  display: grid;
  grid-template-columns: 40px minmax(0, 1fr) auto;
  gap: 12px;
  align-items: center;
  min-height: 60px;
  padding: 10px 6px;
  border-bottom: 1px solid var(--wao-line);
  background: transparent;
  color: var(--wao-text);
  text-align: left;
}
.check-row:last-child {
  border-bottom: 0;
}
.check-toggle,
.check-row > i {
  width: 40px;
  height: 40px;
  border-radius: var(--wao-radius-control);
  border: 1px solid var(--wao-line-control);
  background: var(--wao-bg-sub);
  display: grid;
  place-items: center;
  font-size: var(--wao-font-card-title);
  color: var(--wao-text-2);
}
.check-toggle {
  cursor: pointer;
}
.check-toggle:hover {
  background: var(--wao-bg-hover);
  border-color: var(--wao-line-strong);
  color: var(--wao-text);
}
.timer-icon {
  box-sizing: border-box;
}
.check-row span {
  min-width: 0;
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 3px;
}
.check-row b {
  flex: none;
  white-space: normal;
  overflow-wrap: anywhere;
  line-height: 1.5;
  font-size: var(--wao-font-body);
  color: var(--wao-text);
}
.check-row small {
  min-width: 0;
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
  line-height: 1.5;
  white-space: normal;
  overflow-wrap: anywhere;
}
.check-row em {
  font-style: normal;
}
.row-status {
  font-size: var(--wao-font-caption);
  font-weight: 500;
  color: var(--wao-text-2);
  padding: 3px 8px;
  border-radius: var(--wao-radius-pill);
  border: 1px solid var(--wao-line-control);
  background: var(--wao-bg-sub);
}
.timer-controls {
  grid-column: 2 / -1;
  justify-self: start;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: flex-start;
  gap: 8px;
}
.timer-controls .timer-value {
  min-width: 48px;
  color: var(--wao-text);
  font-size: var(--wao-font-body);
  font-variant-numeric: tabular-nums;
  text-align: center;
}
.timer-controls button {
  min-height: 36px;
  padding: 0 12px;
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-card);
  color: var(--wao-text);
  cursor: pointer;
  font-size: var(--wao-font-help);
}
.timer-controls button:hover {
  background: var(--wao-bg-hover);
  border-color: var(--wao-line-strong);
}
.timer-controls button.timer-primary {
  background: var(--wao-primary);
  border-color: var(--wao-primary);
  color: var(--wao-on-primary);
}
.timer-controls button.timer-primary:hover {
  background: var(--wao-primary-hover);
  border-color: var(--wao-primary-hover);
}
.timer-controls button i {
  margin-right: 4px;
}
.check-row.late small {
  color: var(--wao-danger-strong);
}
.check-row.late .row-status {
  border-color: var(--wao-danger-line);
  color: var(--wao-danger-strong);
  background: var(--wao-bg-sub);
}
.check-row.done b {
  color: var(--wao-text-3);
  text-decoration: line-through;
}
.check-row.done .check-toggle,
.check-row.done > i {
  color: var(--wao-success-strong);
  border-color: var(--wao-line);
}
.empty-list {
  margin-top: 14px;
  padding: 20px;
  border: 1px dashed var(--wao-line);
  border-radius: var(--wao-radius-control);
  text-align: center;
  color: var(--wao-text-3);
  font-size: var(--wao-font-help);
}
.check-toggle:focus-visible,
.timer-controls button:focus-visible,
.panel-state button:focus-visible,
.restore-auto:focus-visible {
  outline: 2px solid var(--wao-primary);
  outline-offset: 2px;
}
@media (max-width: 760px) {
  .daily-card {
    padding: 14px;
  }
  .check-row {
    grid-template-columns: 40px minmax(0, 1fr);
  }
  .check-row > strong,
  .timer-controls {
    grid-column: 2;
    justify-self: start;
  }
}
</style>
