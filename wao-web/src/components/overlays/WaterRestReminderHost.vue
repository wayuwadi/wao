<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useWaterRestReminder } from '@/stores/waterRestReminder'

const reminder = useWaterRestReminder()

const RING_RADIUS = 46
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS
const DEFAULT_BOTTOM_OFFSET_PX = 52
const COMPOSE_CLEARANCE_PX = 16

const ringDashOffset = computed(() => RING_CIRCUMFERENCE * (1 - reminder.restProgress))
const bottomOffsetPx = ref(DEFAULT_BOTTOM_OFFSET_PX)
const hostStyle = computed(() => ({
  '--water-rest-bottom-offset': `${bottomOffsetPx.value}px`,
}))

let restTimer: ReturnType<typeof setInterval> | undefined
let restTimerMs = 0
let windowBlurred = false
let composeResizeObserver: ResizeObserver | undefined
let composeMutationObserver: MutationObserver | undefined
let observedComposeEl: Element | null = null
let measureRafId: number | null = null

function shouldRemeasureForMutations(records: MutationRecord[]): boolean {
  if (observedComposeEl && !observedComposeEl.isConnected) return true
  for (const record of records) {
    const targetEl =
      record.target instanceof Element ? record.target : record.target.parentElement
    if (targetEl?.closest('.im-stream, .im-inbox-list, .water-rest-host')) continue
    if (!observedComposeEl) {
      for (const node of record.addedNodes) {
        if (node instanceof Element) return true
      }
      continue
    }
    const checkNodes = (nodes: NodeList) => {
      for (const node of nodes) {
        if (!(node instanceof Element)) continue
        if (node === observedComposeEl || node.contains(observedComposeEl)) return true
        if (node.matches('.im-compose-wrap, .im-compose')) return true
        if (node.querySelector('.im-compose-wrap, .im-compose')) return true
      }
      return false
    }
    if (checkNodes(record.addedNodes) || checkNodes(record.removedNodes)) return true
  }
  return false
}

function scheduleMeasure() {
  if (
    typeof window === 'undefined' ||
    windowBlurred ||
    (typeof document !== 'undefined' && document.hidden)
  ) {
    return
  }
  if (typeof window.requestAnimationFrame !== 'function') {
    measureBottomClearance()
    return
  }
  if (measureRafId !== null) return
  measureRafId = window.requestAnimationFrame(() => {
    measureRafId = null
    measureBottomClearance()
  })
}

function measureBottomClearance() {
  if (
    typeof window === 'undefined' ||
    typeof document === 'undefined' ||
    windowBlurred ||
    document.hidden
  ) {
    return
  }
  const candidates = document.querySelectorAll('.im-compose-wrap, .im-compose')
  let activeEl: Element | null = null
  let highestNeeded = DEFAULT_BOTTOM_OFFSET_PX

  for (const el of candidates) {
    const rect = el.getBoundingClientRect()
    if (rect.width <= 0 || rect.height <= 0) continue
    // 仅避让贴近视口底部的可见聊天输入栏，避免被隐藏/屏外元素干扰
    if (rect.top >= window.innerHeight || rect.bottom <= 0) continue
    const clearance = Math.ceil(window.innerHeight - rect.top + COMPOSE_CLEARANCE_PX)
    if (clearance > highestNeeded) {
      highestNeeded = clearance
      activeEl = el
    }
  }

  // 限制最大上移，确保极矮窗口内卡片顶部不被推出视口
  const maxSafeOffset = Math.max(DEFAULT_BOTTOM_OFFSET_PX, window.innerHeight - 160)
  const nextOffset = Math.min(highestNeeded, maxSafeOffset)
  if (nextOffset !== bottomOffsetPx.value) {
    bottomOffsetPx.value = nextOffset
  }

  if (composeResizeObserver && observedComposeEl !== activeEl) {
    if (observedComposeEl) composeResizeObserver.unobserve(observedComposeEl)
    observedComposeEl = activeEl
    if (observedComposeEl) composeResizeObserver.observe(observedComposeEl)
  }
}

function isDocumentHidden(): boolean {
  if (typeof document === 'undefined') return false
  return document.visibilityState === 'hidden' || document.hidden
}

function stopRestTimer() {
  if (restTimer) {
    clearInterval(restTimer)
    restTimer = undefined
  }
  restTimerMs = 0
}

function syncRestTimer() {
  if (isDocumentHidden()) {
    stopRestTimer()
    return
  }
  const targetMs =
    reminder.mode === 'resting-expanded' || reminder.mode === 'resting-collapsed'
      ? 1000
      : reminder.mode === 'prompt'
        ? 15_000
        : 0
  if (targetMs === 0) {
    stopRestTimer()
    return
  }
  if (restTimerMs !== targetMs || !restTimer) {
    if (restTimer) clearInterval(restTimer)
    restTimerMs = targetMs
    restTimer = setInterval(() => {
      if (windowBlurred || isDocumentHidden()) return
      reminder.tickRest(Date.now())
    }, targetMs)
  }
}

function onBlur() {
  windowBlurred = true
  if (measureRafId !== null && typeof window !== 'undefined' && typeof window.cancelAnimationFrame === 'function') {
    window.cancelAnimationFrame(measureRafId)
    measureRafId = null
  }
}

function onFocus() {
  windowBlurred = false
  measureBottomClearance()
  if (!isDocumentHidden()) {
    const now = Date.now()
    reminder.tickRest(now)
    reminder.evaluateTrigger(now)
    syncRestTimer()
  }
}

function onVisibilityChange() {
  if (isDocumentHidden()) {
    stopRestTimer()
    if (measureRafId !== null && typeof window !== 'undefined' && typeof window.cancelAnimationFrame === 'function') {
      window.cancelAnimationFrame(measureRafId)
      measureRafId = null
    }
    return
  }
  const now = Date.now()
  measureBottomClearance()
  reminder.tickRest(now)
  reminder.evaluateTrigger(now)
  syncRestTimer()
}

function onKeydown(event: KeyboardEvent) {
  if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing) return
  if (reminder.mode === 'hidden' || reminder.drinking || reminder.meditating) return
  if (reminder.mode === 'prompt' || reminder.mode === 'rest-complete') {
    event.preventDefault()
    reminder.snooze()
  } else if (reminder.mode === 'resting-expanded') {
    event.preventDefault()
    reminder.collapseRest()
  }
}

function onResize() {
  measureBottomClearance()
}

function onStorage(event: StorageEvent) {
  reminder.handleStorageEvent(event)
}

function onBeforeUnload() {
  reminder.releasePromptOwnership()
}

let mounted = false

function syncComposeObservers(visible: boolean) {
  if (!visible) {
    composeMutationObserver?.disconnect()
    if (observedComposeEl && composeResizeObserver) {
      composeResizeObserver.unobserve(observedComposeEl)
    }
    observedComposeEl = null
    if (measureRafId !== null && typeof window !== 'undefined' && typeof window.cancelAnimationFrame === 'function') {
      window.cancelAnimationFrame(measureRafId)
      measureRafId = null
    }
    return
  }
  if (!mounted) return
  if (composeMutationObserver && document.body) {
    composeMutationObserver.observe(document.body, {
      childList: true,
      subtree: true,
    })
  }
  measureBottomClearance()
}

watch(
  () => reminder.mode,
  (nextMode) => {
    syncRestTimer()
    const visible = nextMode !== 'hidden'
    if (visible) {
      void nextTick(() => syncComposeObservers(true))
    } else {
      syncComposeObservers(false)
    }
  },
  { immediate: true },
)

onMounted(() => {
  mounted = true
  if (typeof ResizeObserver !== 'undefined') {
    composeResizeObserver = new ResizeObserver(() => {
      if (reminder.mode !== 'hidden') measureBottomClearance()
    })
  }
  if (typeof MutationObserver !== 'undefined' && document.body) {
    composeMutationObserver = new MutationObserver((records) => {
      if (reminder.mode !== 'hidden' && shouldRemeasureForMutations(records)) {
        scheduleMeasure()
      }
    })
  }
  syncComposeObservers(reminder.mode !== 'hidden')
  window.addEventListener('blur', onBlur)
  window.addEventListener('focus', onFocus)
  window.addEventListener('resize', onResize)
  window.addEventListener('keydown', onKeydown)
  document.addEventListener('visibilitychange', onVisibilityChange)
  window.addEventListener('storage', onStorage)
  window.addEventListener('beforeunload', onBeforeUnload)
  if (!isDocumentHidden()) {
    reminder.evaluateTrigger(Date.now())
    syncRestTimer()
  }
})

onBeforeUnmount(() => {
  mounted = false
  stopRestTimer()
  composeResizeObserver?.disconnect()
  composeResizeObserver = undefined
  observedComposeEl = null
  composeMutationObserver?.disconnect()
  composeMutationObserver = undefined
  if (measureRafId !== null && typeof window !== 'undefined' && typeof window.cancelAnimationFrame === 'function') {
    window.cancelAnimationFrame(measureRafId)
    measureRafId = null
  }
  window.removeEventListener('blur', onBlur)
  window.removeEventListener('focus', onFocus)
  window.removeEventListener('resize', onResize)
  window.removeEventListener('keydown', onKeydown)
  document.removeEventListener('visibilitychange', onVisibilityChange)
  window.removeEventListener('storage', onStorage)
  window.removeEventListener('beforeunload', onBeforeUnload)
  reminder.releasePromptOwnership()
})
</script>

<template>
  <Teleport to="body">
    <div
      v-if="reminder.mode !== 'hidden'"
      class="water-rest-host"
      :style="hostStyle"
      data-testid="water-rest-host"
      aria-live="polite"
    >
      <!-- 1. 温和提醒浮层卡片 -->
      <section
        v-if="reminder.mode === 'prompt'"
        class="water-rest-card"
        role="region"
        aria-label="喝水与 5 分钟静息提醒"
        data-testid="water-rest-reminder-card"
      >
        <div class="water-rest-top-bar" aria-hidden="true" />
        <header class="water-rest-head">
          <div class="water-rest-badge">
            <span class="water-rest-icon-wrap" aria-hidden="true">
              <i class="ri-drop-line" />
            </span>
            <span class="water-rest-eyebrow">喝水与静息提醒</span>
          </div>
          <button
            type="button"
            class="water-rest-close"
            aria-label="15 分钟后再提醒并关闭"
            title="15 分钟后再提醒"
            @click="reminder.snooze()"
          >
            <i class="ri-close-line" aria-hidden="true" />
          </button>
        </header>

        <div class="water-rest-body">
          <h2 class="water-rest-title">{{ reminder.overdueLabel }}</h2>
          <p class="water-rest-copy">
            去接杯水，在窗边闭眼吹吹风、放空 5 分钟——什么都能缺，一天的休息不能缺。
          </p>
          <p v-if="reminder.drinkError" class="water-rest-error" role="alert">
            {{ reminder.drinkError }}
          </p>
        </div>

        <footer class="water-rest-actions">
          <button
            type="button"
            class="water-rest-btn water-rest-btn--primary"
            :disabled="reminder.drinking"
            data-testid="water-rest-drink-now"
            @click="reminder.drinkNow()"
          >
            <i class="ri-drop-fill" aria-hidden="true" />
            <span>{{ reminder.drinking ? '记录中…' : '我喝水了' }}</span>
          </button>
          <button
            type="button"
            class="water-rest-btn water-rest-btn--breeze"
            :disabled="reminder.drinking"
            data-testid="water-rest-start-rest"
            @click="reminder.startMeditationRest()"
          >
            <i class="ri-windy-line" aria-hidden="true" />
            <span>歇 5 分钟（闭眼冥想）</span>
          </button>
          <button
            type="button"
            class="water-rest-btn water-rest-btn--ghost"
            :disabled="reminder.drinking"
            data-testid="water-rest-snooze"
            @click="reminder.snooze()"
          >
            15 分钟后再提醒
          </button>
        </footer>
      </section>

      <!-- 2. 5 分钟闭眼冥想静息展开态 -->
      <section
        v-else-if="reminder.mode === 'resting-expanded'"
        class="water-rest-card water-rest-card--meditation"
        role="region"
        aria-label="5 分钟闭眼冥想静息倒计时"
        data-testid="water-rest-countdown-card"
      >
        <div class="water-rest-top-bar" aria-hidden="true" />
        <header class="water-rest-head">
          <div class="water-rest-badge water-rest-badge--breeze">
            <span class="water-rest-icon-wrap water-rest-icon-wrap--breeze" aria-hidden="true">
              <i class="ri-windy-line" />
            </span>
            <span class="water-rest-eyebrow">5 分钟闭眼静息</span>
          </div>
          <button
            type="button"
            class="water-rest-collapse-btn"
            data-testid="water-rest-collapse"
            @click="reminder.collapseRest()"
          >
            <i class="ri-arrow-down-s-line" aria-hidden="true" />
            <span>收起</span>
          </button>
        </header>

        <div class="water-rest-dial-stage">
          <div class="water-rest-dial">
            <div class="water-rest-breath-halo" aria-hidden="true" />
            <svg class="water-rest-ring" viewBox="0 0 112 112" aria-hidden="true">
              <circle class="water-rest-ring-track" cx="56" cy="56" :r="RING_RADIUS" />
              <circle
                class="water-rest-ring-fill"
                cx="56"
                cy="56"
                :r="RING_RADIUS"
                :stroke-dasharray="RING_CIRCUMFERENCE"
                :stroke-dashoffset="ringDashOffset"
                transform="rotate(-90 56 56)"
              />
            </svg>
            <div class="water-rest-clock-wrap">
              <span class="water-rest-clock" data-testid="water-rest-clock">{{ reminder.restClock }}</span>
              <span class="water-rest-clock-sub">正念呼吸</span>
            </div>
          </div>

          <p class="water-rest-meditation-guide">闭眼放空，任凭呼吸和思绪自然流过</p>
          <p class="water-rest-meditation-note">在窗边吹吹风，也可以随时收起继续查看 WAO</p>
          <p v-if="reminder.drinkError" class="water-rest-error" role="alert">
            {{ reminder.drinkError }}
          </p>
        </div>

        <footer
          class="water-rest-rest-actions"
          :class="{ 'water-rest-rest-actions--triple': reminder.canFinishAndRecordMeditate }"
        >
          <button
            v-if="reminder.canFinishAndRecordMeditate"
            type="button"
            class="water-rest-btn water-rest-btn--breeze water-rest-btn--span-full"
            :disabled="reminder.drinking || reminder.meditating"
            data-testid="water-rest-meditate-finish"
            @click="reminder.recordMeditateOnlyNow()"
          >
            <i class="ri-windy-line" aria-hidden="true" />
            <span>{{ reminder.meditating ? '记录中…' : '完成并记冥想' }}</span>
          </button>
          <button
            type="button"
            class="water-rest-btn water-rest-btn--primary"
            :disabled="reminder.drinking || reminder.meditating"
            data-testid="water-rest-drink-finish"
            @click="reminder.drinkNow()"
          >
            <i class="ri-drop-fill" aria-hidden="true" />
            <span>{{ reminder.drinking ? '记录中…' : '喝水并结束' }}</span>
          </button>
          <button
            type="button"
            class="water-rest-btn water-rest-btn--ghost"
            :disabled="reminder.drinking || reminder.meditating"
            data-testid="water-rest-end-early"
            @click="reminder.endRestEarly()"
          >
            提前结束
          </button>
        </footer>
      </section>

      <!-- 3. 5 分钟静息收起迷你胶囊态 -->
      <div
        v-else-if="reminder.mode === 'resting-collapsed'"
        class="water-rest-capsule"
        role="region"
        aria-label="静息倒计时迷你胶囊"
        data-testid="water-rest-mini-capsule"
      >
        <button
          type="button"
          class="water-rest-capsule-main"
          title="展开 5 分钟静息卡片"
          data-testid="water-rest-expand"
          @click="reminder.expandRest()"
        >
          <span class="water-rest-capsule-dot" aria-hidden="true" />
          <span class="water-rest-capsule-label">闭眼静息</span>
          <span class="water-rest-capsule-clock">{{ reminder.restClock }}</span>
          <i class="ri-arrow-up-s-line" aria-hidden="true" />
        </button>
        <button
          type="button"
          class="water-rest-capsule-drink"
          :disabled="reminder.drinking"
          title="记录喝水并结束静息"
          @click="reminder.drinkNow()"
        >
          <i class="ri-drop-fill" aria-hidden="true" />
          <span>喝水</span>
        </button>
      </div>

      <!-- 4. 5 分钟静息自然完成态（00:00） -->
      <section
        v-else-if="reminder.mode === 'rest-complete'"
        class="water-rest-card"
        role="region"
        aria-label="5 分钟静息已完成"
        data-testid="water-rest-complete-card"
      >
        <div class="water-rest-top-bar" aria-hidden="true" />
        <header class="water-rest-head">
          <div class="water-rest-badge water-rest-badge--breeze">
            <span class="water-rest-icon-wrap water-rest-icon-wrap--breeze" aria-hidden="true">
              <i class="ri-sparkling-line" />
            </span>
            <span class="water-rest-eyebrow">00:00 · 静息完成</span>
          </div>
          <button
            type="button"
            class="water-rest-close"
            aria-label="关闭静息完成提示"
            @click="reminder.snooze()"
          >
            <i class="ri-close-line" aria-hidden="true" />
          </button>
        </header>

        <div class="water-rest-body">
          <h2 class="water-rest-title">5 分钟静息完成，喝口水再继续</h2>
          <p class="water-rest-copy">
            慢慢睁开眼，活动一下肩颈，接杯水润润喉咙，带着清澈的专注回到当下。
          </p>
          <p v-if="reminder.drinkError" class="water-rest-error" role="alert">
            {{ reminder.drinkError }}
          </p>
        </div>

        <footer class="water-rest-actions">
          <button
            type="button"
            class="water-rest-btn water-rest-btn--primary"
            :disabled="reminder.drinking || reminder.meditating"
            data-testid="water-rest-complete-drink"
            @click="reminder.recordMeditateAndDrinkNow()"
          >
            <i :class="reminder.waterCoolingForTarget ? 'ri-windy-line' : 'ri-drop-fill'" aria-hidden="true" />
            <span>{{
              reminder.meditating || reminder.drinking
                ? '记录中…'
                : reminder.waterCoolingForTarget
                  ? '记录本次冥想'
                  : '记冥想并喝水'
            }}</span>
          </button>
          <div
            class="water-rest-complete-subactions"
            :class="{ 'is-single': reminder.waterCoolingForTarget }"
          >
            <button
              v-if="!reminder.waterCoolingForTarget"
              type="button"
              class="water-rest-btn water-rest-btn--breeze"
              :disabled="reminder.drinking || reminder.meditating"
              data-testid="water-rest-complete-meditate-only"
              @click="reminder.recordMeditateOnlyNow()"
            >
              <i class="ri-windy-line" aria-hidden="true" />
              <span>仅记冥想</span>
            </button>
            <button
              type="button"
              class="water-rest-btn water-rest-btn--ghost"
              :disabled="reminder.drinking || reminder.meditating"
              data-testid="water-rest-complete-close"
              @click="reminder.snooze()"
            >
              关闭
            </button>
          </div>
        </footer>
      </section>
    </div>
  </Teleport>
</template>

<style scoped>
.water-rest-host {
  position: fixed;
  right: var(--wao-space-3);
  bottom: var(--water-rest-bottom-offset, calc(var(--wao-space-4) + 20px));
  z-index: 2600;
  display: flex;
  justify-content: flex-end;
  pointer-events: none;
  max-width: calc(100vw - var(--wao-space-4));
}

.water-rest-card {
  position: relative;
  overflow: hidden;
  width: min(392px, calc(100vw - var(--wao-space-4)));
  padding: var(--wao-space-2) 18px 18px;
  border-radius: var(--wao-radius-modal);
  border: 1px solid var(--wao-water-rest-border);
  background: var(--wao-water-rest-bg);
  box-shadow: var(--wao-water-rest-shadow);
  color: var(--wao-text);
  pointer-events: auto;
  animation: waoPop 0.22s ease-out;
}

.water-rest-top-bar {
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
  height: 3px;
  background: var(--wao-water-rest-top-bar);
}

.water-rest-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--wao-space-1);
  margin-bottom: 12px;
}

.water-rest-badge {
  display: inline-flex;
  align-items: center;
  gap: var(--wao-space-1);
  color: var(--wao-water-rest-accent);
  font-size: var(--wao-font-caption);
  font-weight: 600;
}

.water-rest-badge--breeze {
  color: var(--wao-water-rest-breeze);
}

.water-rest-icon-wrap {
  width: 24px;
  height: 24px;
  border-radius: 50%;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  background: var(--wao-water-rest-accent-soft);
  color: var(--wao-water-rest-accent);
  font-size: var(--wao-font-body);
}

.water-rest-icon-wrap--breeze {
  background: var(--wao-water-rest-breeze-soft);
  color: var(--wao-water-rest-breeze);
}

.water-rest-close {
  width: 28px;
  height: 28px;
  border: 0;
  border-radius: var(--wao-radius-control);
  background: transparent;
  color: var(--wao-text-3);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: var(--wao-font-card-title);
  cursor: pointer;
}

.water-rest-close:hover {
  background: var(--wao-bg-hover);
  color: var(--wao-text);
}

.water-rest-collapse-btn {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  min-height: 28px;
  padding: 0 10px;
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-pill);
  background: var(--wao-bg-card);
  color: var(--wao-text-2);
  font-size: var(--wao-font-caption);
  cursor: pointer;
}

.water-rest-collapse-btn:hover {
  background: var(--wao-bg-hover);
  color: var(--wao-text);
}

.water-rest-body {
  display: flex;
  flex-direction: column;
  gap: var(--wao-space-1);
}

.water-rest-title {
  margin: 0;
  color: var(--wao-text);
  font-size: var(--wao-font-card-title);
  font-weight: 600;
  line-height: var(--wao-line-heading);
  font-variant-numeric: tabular-nums;
}

.water-rest-copy {
  margin: 0;
  color: var(--wao-text-2);
  font-size: var(--wao-font-help);
  line-height: var(--wao-line-body);
}

.water-rest-error {
  margin: 4px 0 0;
  padding: 6px 10px;
  border-radius: var(--wao-radius-control);
  border: 1px solid var(--wao-danger-line);
  background: var(--wao-danger-bg);
  color: var(--wao-danger-strong);
  font-size: var(--wao-font-caption);
}

.water-rest-actions {
  margin-top: var(--wao-space-2);
  display: flex;
  flex-direction: column;
  gap: var(--wao-space-1);
}

.water-rest-rest-actions {
  margin-top: var(--wao-space-2);
  display: grid;
  grid-template-columns: 1fr auto;
  gap: var(--wao-space-1);
}

.water-rest-btn--span-full {
  grid-column: 1 / -1;
}

.water-rest-complete-subactions {
  display: grid;
  grid-template-columns: 1fr auto;
  gap: var(--wao-space-1);
}

.water-rest-complete-subactions.is-single {
  grid-template-columns: 1fr;
}

.water-rest-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  min-height: 38px;
  padding: 0 14px;
  border-radius: var(--wao-radius-control);
  border: 1px solid transparent;
  font-size: var(--wao-font-body);
  font-weight: 500;
  line-height: 1.4;
  cursor: pointer;
  transition: background-color 0.16s ease, border-color 0.16s ease, opacity 0.16s ease;
}

.water-rest-btn:disabled {
  opacity: 0.6;
  cursor: not-allowed;
}

.water-rest-btn--primary {
  background: var(--wao-water-rest-primary-bg);
  border-color: var(--wao-water-rest-primary-bg);
  color: var(--wao-water-rest-primary-fg);
}

.water-rest-btn--primary:hover:not(:disabled) {
  background: var(--wao-water-rest-primary-hover);
  border-color: var(--wao-water-rest-primary-hover);
}

.water-rest-btn--breeze {
  background: var(--wao-water-rest-breeze-soft);
  border-color: var(--wao-water-rest-breeze-line);
  color: var(--wao-water-rest-breeze);
}

.water-rest-btn--breeze:hover:not(:disabled) {
  background: var(--wao-water-rest-accent-soft);
  border-color: var(--wao-water-rest-accent-line);
  color: var(--wao-water-rest-accent);
}

.water-rest-btn--ghost {
  background: transparent;
  border-color: var(--wao-line-control);
  color: var(--wao-text-2);
}

.water-rest-btn--ghost:hover:not(:disabled) {
  background: var(--wao-bg-hover);
  color: var(--wao-text);
}

.water-rest-btn:focus-visible,
.water-rest-close:focus-visible,
.water-rest-collapse-btn:focus-visible,
.water-rest-capsule-main:focus-visible,
.water-rest-capsule-drink:focus-visible {
  outline: 2px solid var(--wao-water-rest-accent);
  outline-offset: 2px;
}

/* 5 分钟闭眼冥想呼吸表盘 */
.water-rest-dial-stage {
  display: flex;
  flex-direction: column;
  align-items: center;
  text-align: center;
  padding: 16px 14px 14px;
  border-radius: var(--wao-radius-card);
  background: var(--wao-water-rest-sub-bg);
}

.water-rest-dial {
  position: relative;
  width: 124px;
  height: 124px;
  display: flex;
  align-items: center;
  justify-content: center;
  margin-bottom: 10px;
}

.water-rest-breath-halo {
  position: absolute;
  inset: 10px;
  border-radius: 50%;
  border: 1px solid var(--wao-water-rest-breeze-line);
  background: var(--wao-water-rest-ring-halo);
  opacity: 0.72;
}

.water-rest-ring {
  position: relative;
  width: 112px;
  height: 112px;
}

.water-rest-ring-track {
  fill: none;
  stroke: var(--wao-water-rest-ring-track);
  stroke-width: 5;
}

.water-rest-ring-fill {
  fill: none;
  stroke: var(--wao-water-rest-breeze);
  stroke-width: 5;
  stroke-linecap: round;
  transition: stroke-dashoffset 0.6s ease;
}

.water-rest-clock-wrap {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 2px;
}

.water-rest-clock {
  color: var(--wao-text);
  font-size: var(--wao-water-rest-timer-size);
  font-weight: 600;
  line-height: 1.1;
  font-variant-numeric: tabular-nums;
  letter-spacing: 0.02em;
}

.water-rest-clock-sub {
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
}

.water-rest-meditation-guide {
  margin: 0;
  color: var(--wao-text);
  font-size: var(--wao-font-body);
  font-weight: 500;
  line-height: var(--wao-line-heading);
}

.water-rest-meditation-note {
  margin: 4px 0 6px;
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
  line-height: 1.5;
}

/* 迷你静谧胶囊 */
.water-rest-capsule {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 5px 6px 5px 12px;
  border-radius: var(--wao-radius-pill);
  border: 1px solid var(--wao-water-rest-border);
  background: var(--wao-water-rest-bg);
  box-shadow: var(--wao-water-rest-shadow);
  pointer-events: auto;
}

.water-rest-capsule-main {
  display: inline-flex;
  align-items: center;
  gap: var(--wao-space-1);
  border: 0;
  background: transparent;
  color: var(--wao-text);
  font-size: var(--wao-font-help);
  cursor: pointer;
  padding: 4px 4px 4px 0;
}

.water-rest-capsule-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--wao-water-rest-breeze);
  opacity: 0.85;
}

.water-rest-capsule-label {
  color: var(--wao-text-2);
  font-weight: 500;
}

.water-rest-capsule-clock {
  color: var(--wao-water-rest-breeze);
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}

.water-rest-capsule-drink {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  min-height: 30px;
  padding: 0 10px;
  border: 0;
  border-radius: var(--wao-radius-pill);
  background: var(--wao-water-rest-primary-bg);
  color: var(--wao-water-rest-primary-fg);
  font-size: var(--wao-font-caption);
  font-weight: 500;
  cursor: pointer;
}

.water-rest-capsule-drink:hover:not(:disabled) {
  background: var(--wao-water-rest-primary-hover);
}

@media (max-width: 640px) {
  .water-rest-host {
    right: var(--wao-space-2);
    left: var(--wao-space-2);
    bottom: var(--water-rest-bottom-offset, calc(var(--wao-space-4) + 20px));
    max-width: none;
  }
  .water-rest-card {
    width: 100%;
  }
}

@media (pointer: coarse) {
  .water-rest-btn,
  .water-rest-collapse-btn,
  .water-rest-capsule-drink {
    min-height: 44px;
  }
}

@media (prefers-reduced-motion: reduce) {
  .water-rest-card {
    animation: none;
  }
  .water-rest-ring-fill,
  .water-rest-btn {
    transition: none;
  }
}
</style>
