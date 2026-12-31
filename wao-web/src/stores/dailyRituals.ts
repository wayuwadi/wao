import { fetchPreference, savePreference } from '@/api/favorites'
import { isMobileDevice } from '@/composables/viewport'
import { useDataStore } from '@/stores/data'
import { useSessionStore } from '@/stores/session'
import {
  computePersonalTodoSummary,
  createDefaultDailyRitualsConfig,
  DAILY_RITUAL_READY_EVENT,
  DAILY_RITUAL_TODO_ACTIVITY_EVENT,
  DAILY_RITUALS_CAPSULE_AUTO_FADE_MS,
  DAILY_RITUALS_LOCAL_PREFIX,
  DAILY_RITUALS_MAX_ITEMS,
  DAILY_RITUALS_PREFERENCE_KEY,
  DAILY_RITUALS_ROUTE_DWELL_MS,
  DAILY_RITUALS_SNOOZE_MS,
  DAILY_RITUALS_TRIGGER_DELAY_MS,
  decodeDailyRitualsConfig,
  encodeDailyRitualsConfig,
  evaluateEligibleRitual,
  formatTodoSummaryLabel,
  hasBlockingFullscreenModal,
  mergeDailyRitualsConfigs,
  routeMatchesRitualTarget,
  sanitizeDailyRitualItem,
  shanghaiDateString,
  targetToNavItemId,
  type DailyRitualItem,
  type DailyRitualsConfig,
  type DailyRitualTarget,
} from '@/utils/dailyRituals'
import type { NavItemId } from '@/config/nav'
import { defineStore } from 'pinia'
import { computed, ref, watch } from 'vue'
import type { Router } from 'vue-router'

export interface DailyRitualDraft {
  id?: string
  title: string
  message: string
  enabled: boolean
  startTime: string
  endTime: string
  trigger: DailyRitualItem['trigger']
  target: DailyRitualItem['target']
  workdaysOnly: boolean
}

export const useDailyRitualsStore = defineStore('daily-rituals', () => {
  const session = useSessionStore()
  const data = useDataStore()

  const config = ref<DailyRitualsConfig>(createDefaultDailyRitualsConfig())
  const loaded = ref(false)
  const loading = ref(false)
  const saving = ref(false)
  const error = ref('')
  const savedAt = ref('')

  const activeRitualId = ref<string | null>(null)
  const recededRitualId = ref<string | null>(null)
  const countdownSeconds = ref(Math.ceil(DAILY_RITUALS_CAPSULE_AUTO_FADE_MS / 1000))
  const capsulePaused = ref(false)
  const composing = ref(false)
  const currentRoutePath = ref('')
  const routeShielded = ref(false)

  let generation = 0
  let customIdSeq = 0
  let saveQueue = Promise.resolve()
  let hasLocalUnsyncedItems = false
  let pendingDelayTimer: ReturnType<typeof setTimeout> | undefined
  let pendingDeferTimer: ReturnType<typeof setTimeout> | undefined
  let pendingDelayRitualId: string | null = null
  let fadeTimer: ReturnType<typeof setTimeout> | undefined
  let countdownTickTimer: ReturnType<typeof setInterval> | undefined
  let countdownVisibilityBound = false
  let fadeRemainingMs = DAILY_RITUALS_CAPSULE_AUTO_FADE_MS
  let fadeStartedAt = 0
  const pauseReasons = new Set<'pointer' | 'focus'>()
  let snoozeTimer: ReturnType<typeof setTimeout> | undefined
  let dwellTimer: ReturnType<typeof setTimeout> | undefined
  let presentedDate = ''
  const presentedTodayIds = new Set<string>()
  let listenersBound = false

  const memberIdentity = computed(() =>
    session.authed && session.userId && !session.recoveryRequired
      ? `${session.account?.accountId ?? ''}:${session.userId}`
      : '',
  )

  const localStorageKey = (memberId: string) => `${DAILY_RITUALS_LOCAL_PREFIX}${memberId}`

  const activeRitual = computed<DailyRitualItem | null>(() => {
    if (!activeRitualId.value) return null
    return config.value.items.find((item) => item.id === activeRitualId.value) ?? null
  })

  const recededRitual = computed<DailyRitualItem | null>(() => {
    if (!recededRitualId.value) return null
    return config.value.items.find((item) => item.id === recededRitualId.value) ?? null
  })

  const recededNavId = computed<NavItemId | null>(() => {
    const ritual = recededRitual.value
    if (!ritual) return null
    return targetToNavItemId(ritual.target)
  })

  const activeCanSnooze = computed(() => {
    const ritual = activeRitual.value
    if (!ritual) return false
    const today = shanghaiDateString()
    return config.value.states[ritual.id]?.snoozeUsedDate !== today
  })

  const activeTodoSummary = computed(() => {
    const ritual = activeRitual.value
    if (!ritual || ritual.target !== '/todo') return ''
    if (!session.userId) return ''
    if (!data.taskSnapshotReady && data.loadStates.tasks !== 'loaded') return ''
    const today = shanghaiDateString()
    const summary = computePersonalTodoSummary(data.tasks, session.userId, today)
    return formatTodoSummaryLabel(summary)
  })

  const canAddMore = computed(() => config.value.items.length < DAILY_RITUALS_MAX_ITEMS)

  function syncPresentedDate(nowMs = Date.now()) {
    const today = shanghaiDateString(nowMs)
    if (presentedDate !== today) {
      presentedDate = today
      presentedTodayIds.clear()
    }
  }

  function clearDelayTimers() {
    if (pendingDelayTimer !== undefined) {
      clearTimeout(pendingDelayTimer)
      pendingDelayTimer = undefined
    }
    if (pendingDeferTimer !== undefined) {
      clearTimeout(pendingDeferTimer)
      pendingDeferTimer = undefined
    }
    pendingDelayRitualId = null
  }

  function syncCountdownSeconds() {
    if (pauseReasons.size > 0 || !activeRitualId.value || fadeTimer === undefined) return
    const elapsed = Date.now() - fadeStartedAt
    const left = Math.max(0, fadeRemainingMs - elapsed)
    const nextSec = Math.ceil(left / 1000)
    if (countdownSeconds.value !== nextSec) {
      countdownSeconds.value = nextSec
    }
  }

  function onCountdownVisibilityChange() {
    if (typeof document !== 'undefined' && document.hidden) return
    syncCountdownSeconds()
  }

  function bindCountdownVisibilityListener() {
    if (countdownVisibilityBound || typeof document === 'undefined') return
    countdownVisibilityBound = true
    document.addEventListener('visibilitychange', onCountdownVisibilityChange)
  }

  function unbindCountdownVisibilityListener() {
    if (!countdownVisibilityBound || typeof document === 'undefined') return
    countdownVisibilityBound = false
    document.removeEventListener('visibilitychange', onCountdownVisibilityChange)
  }

  function clearFadeTimers() {
    if (fadeTimer !== undefined) {
      clearTimeout(fadeTimer)
      fadeTimer = undefined
    }
    if (countdownTickTimer !== undefined) {
      clearInterval(countdownTickTimer)
      countdownTickTimer = undefined
    }
    unbindCountdownVisibilityListener()
    pauseReasons.clear()
    capsulePaused.value = false
  }

  function clearSnoozeTimer() {
    if (snoozeTimer !== undefined) {
      clearTimeout(snoozeTimer)
      snoozeTimer = undefined
    }
  }

  function clearDwellTimer() {
    if (dwellTimer !== undefined) {
      clearTimeout(dwellTimer)
      dwellTimer = undefined
    }
  }

  function clearAllEphemeral() {
    clearDelayTimers()
    clearFadeTimers()
    clearSnoozeTimer()
    clearDwellTimer()
    activeRitualId.value = null
    recededRitualId.value = null
    countdownSeconds.value = Math.ceil(DAILY_RITUALS_CAPSULE_AUTO_FADE_MS / 1000)
    composing.value = false
    presentedTodayIds.clear()
  }

  function readLocalCache(memberId: string): DailyRitualsConfig | null {
    if (!memberId || typeof localStorage === 'undefined') return null
    try {
      const raw = localStorage.getItem(localStorageKey(memberId))
      return raw ? decodeDailyRitualsConfig(raw) : null
    } catch {
      return null
    }
  }

  function writeLocalCache(memberId: string, next: DailyRitualsConfig) {
    if (!memberId || typeof localStorage === 'undefined') return
    try {
      localStorage.setItem(localStorageKey(memberId), encodeDailyRitualsConfig(next))
    } catch {
      /* 忽略受限存储异常，保留内存态。 */
    }
  }

  function canTriggerNow(): boolean {
    if (typeof navigator !== 'undefined' && isMobileDevice()) return false
    if (!session.authed || !session.userId || session.recoveryRequired) return false
    if (routeShielded.value) return false
    if (currentRoutePath.value === '/communication/window') return false
    return true
  }

  function persistConfig(next: DailyRitualsConfig, options?: { fromSettings?: boolean }): Promise<void> {
    const memberId = session.userId
    const owner = memberIdentity.value
    const mine = generation
    const encoded = encodeDailyRitualsConfig(next)
    config.value = decodeDailyRitualsConfig(encoded)
    if (memberId) writeLocalCache(memberId, config.value)
    if (options?.fromSettings) hasLocalUnsyncedItems = true
    if (!owner) return Promise.resolve()

    saving.value = true
    error.value = ''
    saveQueue = saveQueue.then(async () => {
      if (mine !== generation || owner !== memberIdentity.value) return
      try {
        await savePreference(DAILY_RITUALS_PREFERENCE_KEY, encoded)
        if (mine !== generation || owner !== memberIdentity.value) return
        hasLocalUnsyncedItems = false
        savedAt.value = new Intl.DateTimeFormat('zh-CN', {
          hour: '2-digit',
          minute: '2-digit',
        }).format(new Date())
        error.value = ''
      } catch (cause) {
        if (mine !== generation || owner !== memberIdentity.value) return
        error.value = cause instanceof Error ? cause.message : '个人节奏保存失败，本机已保留修改'
      } finally {
        if (mine === generation && owner === memberIdentity.value) {
          saving.value = false
        }
      }
    })
    return saveQueue
  }

  function scheduleNextSnoozeTimer(nowMs = Date.now()) {
    clearSnoozeTimer()
    if (!canTriggerNow()) return
    const today = shanghaiDateString(nowMs)
    let earliest: number | null = null
    for (const item of config.value.items) {
      if (!item.enabled) continue
      const st = config.value.states[item.id]
      if (!st || st.lastDoneDate === today || st.lastSkippedDate === today) continue
      if (st.snoozedDate === today && typeof st.snoozedUntil === 'number') {
        if (earliest === null || st.snoozedUntil < earliest) {
          earliest = st.snoozedUntil
        }
      }
    }
    if (earliest === null) return
    const delay = Math.max(0, earliest - nowMs)
    const mine = generation
    snoozeTimer = setTimeout(() => {
      snoozeTimer = undefined
      if (mine !== generation) return
      triggerSnoozeDue(Date.now())
    }, delay)
  }

  function reconcileActiveWithState(nowMs = Date.now()) {
    const today = shanghaiDateString(nowMs)
    if (activeRitualId.value) {
      const item = config.value.items.find((it) => it.id === activeRitualId.value)
      const st = config.value.states[activeRitualId.value]
      if (!item || !item.enabled || st?.lastDoneDate === today || st?.lastSkippedDate === today) {
        clearFadeTimers()
        activeRitualId.value = null
      }
    }
    if (recededRitualId.value) {
      const item = config.value.items.find((it) => it.id === recededRitualId.value)
      const st = config.value.states[recededRitualId.value]
      if (!item || !item.enabled || st?.lastDoneDate === today || st?.lastSkippedDate === today) {
        recededRitualId.value = null
      }
    }
  }

  async function load(): Promise<void> {
    const owner = memberIdentity.value
    const memberId = session.userId
    if (!owner || !memberId) return
    const mine = generation
    loading.value = true
    error.value = ''
    try {
      const raw = await fetchPreference(DAILY_RITUALS_PREFERENCE_KEY)
      if (mine !== generation || owner !== memberIdentity.value) return
      if (raw && raw.trim()) {
        const remote = decodeDailyRitualsConfig(raw)
        const merged = mergeDailyRitualsConfigs(config.value, remote, hasLocalUnsyncedItems)
        config.value = merged
        writeLocalCache(memberId, merged)
      }
      loaded.value = true
      reconcileActiveWithState()
      scheduleNextSnoozeTimer()
    } catch {
      if (mine !== generation || owner !== memberIdentity.value) return
      loaded.value = true
      error.value = '暂未读取到云端节奏配置，当前使用本机配置'
    } finally {
      if (mine === generation && owner === memberIdentity.value) {
        loading.value = false
      }
    }
  }

  function finishCapsuleToReceded() {
    const id = activeRitualId.value
    clearFadeTimers()
    activeRitualId.value = null
    if (!id) return
    const item = config.value.items.find((it) => it.id === id)
    if (item && targetToNavItemId(item.target)) {
      recededRitualId.value = id
    }
  }

  function startFadeCountdown(durationMs = fadeRemainingMs) {
    if (fadeTimer !== undefined) {
      clearTimeout(fadeTimer)
      fadeTimer = undefined
    }
    if (countdownTickTimer !== undefined) {
      clearInterval(countdownTickTimer)
      countdownTickTimer = undefined
    }
    unbindCountdownVisibilityListener()
    if (pauseReasons.size > 0 || !activeRitualId.value) return
    fadeRemainingMs = Math.max(1, durationMs)
    fadeStartedAt = Date.now()
    countdownSeconds.value = Math.max(1, Math.ceil(fadeRemainingMs / 1000))
    const mine = generation
    bindCountdownVisibilityListener()
    fadeTimer = setTimeout(() => {
      if (mine !== generation) return
      finishCapsuleToReceded()
    }, fadeRemainingMs)
    countdownTickTimer = setInterval(() => {
      if (mine !== generation || pauseReasons.size > 0 || !activeRitualId.value) return
      if (typeof document !== 'undefined' && document.hidden) return
      syncCountdownSeconds()
    }, 250)
  }

  function pauseCapsule(reason: 'pointer' | 'focus', paused: boolean) {
    if (!activeRitualId.value) return
    if (paused) {
      if (!pauseReasons.size && fadeTimer !== undefined) {
        clearTimeout(fadeTimer)
        fadeTimer = undefined
        if (countdownTickTimer !== undefined) {
          clearInterval(countdownTickTimer)
          countdownTickTimer = undefined
        }
        unbindCountdownVisibilityListener()
        fadeRemainingMs = Math.max(1, fadeRemainingMs - (Date.now() - fadeStartedAt))
        countdownSeconds.value = Math.max(1, Math.ceil(fadeRemainingMs / 1000))
      }
      pauseReasons.add(reason)
      capsulePaused.value = true
    } else {
      pauseReasons.delete(reason)
      capsulePaused.value = pauseReasons.size > 0
      if (!pauseReasons.size && fadeTimer === undefined && activeRitualId.value) {
        startFadeCountdown(fadeRemainingMs)
      }
    }
  }

  function presentCapsule(ritualId: string, nowMs = Date.now()) {
    syncPresentedDate(nowMs)
    clearDelayTimers()
    clearFadeTimers()
    recededRitualId.value = null
    activeRitualId.value = ritualId
    presentedTodayIds.add(ritualId)
    fadeRemainingMs = DAILY_RITUALS_CAPSULE_AUTO_FADE_MS
    startFadeCountdown(DAILY_RITUALS_CAPSULE_AUTO_FADE_MS)
  }

  function attemptFlushPending(source: 'active' | 'ready' | 'snooze-due', nowMs = Date.now()) {
    if (!canTriggerNow()) {
      clearDelayTimers()
      return
    }
    if (activeRitualId.value) {
      clearDelayTimers()
      return
    }
    if (composing.value || hasBlockingFullscreenModal()) {
      const mine = generation
      if (pendingDeferTimer === undefined) {
        pendingDeferTimer = setTimeout(() => {
          pendingDeferTimer = undefined
          if (mine !== generation) return
          attemptFlushPending(source, Date.now())
        }, 400)
      }
      return
    }
    syncPresentedDate(nowMs)
    const eligible = evaluateEligibleRitual(
      config.value,
      source,
      nowMs,
      currentRoutePath.value,
      source === 'snooze-due' ? undefined : presentedTodayIds,
    )
    if (!eligible) {
      clearDelayTimers()
      return
    }
    if (source === 'snooze-due') {
      // 清除本次到期延后时间戳，避免反复补提（保留 snoozeUsedDate 防二次延后）
      const st = config.value.states[eligible.id]
      if (st) {
        const nextStates = {
          ...config.value.states,
          [eligible.id]: {
            ...st,
            snoozedDate: undefined,
            snoozedUntil: undefined,
          },
        }
        void persistConfig({ ...config.value, states: nextStates })
      }
    }
    presentCapsule(eligible.id, nowMs)
  }

  function scheduleTrigger(source: 'active' | 'ready' | 'snooze-due', nowMs = Date.now()) {
    if (!canTriggerNow()) return
    if (activeRitualId.value) return
    syncPresentedDate(nowMs)
    const candidate = evaluateEligibleRitual(
      config.value,
      source,
      nowMs,
      currentRoutePath.value,
      source === 'snooze-due' ? undefined : presentedTodayIds,
    )
    if (!candidate) return
    if (pendingDelayRitualId === candidate.id && (pendingDelayTimer !== undefined || pendingDeferTimer !== undefined)) {
      return
    }
    clearDelayTimers()
    pendingDelayRitualId = candidate.id
    const mine = generation
    pendingDelayTimer = setTimeout(() => {
      pendingDelayTimer = undefined
      if (mine !== generation) return
      attemptFlushPending(source, Date.now())
    }, DAILY_RITUALS_TRIGGER_DELAY_MS)
  }

  function notifyDesktopActivity(nowMs = Date.now()) {
    scheduleTrigger('active', nowMs)
  }

  function notifyReadyCheckIn(nowMs = Date.now()) {
    scheduleTrigger('ready', nowMs)
  }

  function triggerSnoozeDue(nowMs = Date.now()) {
    scheduleTrigger('snooze-due', nowMs)
  }

  function setComposing(value: boolean) {
    composing.value = value
    if (!value && pendingDelayRitualId && pendingDelayTimer === undefined) {
      if (pendingDeferTimer !== undefined) {
        clearTimeout(pendingDeferTimer)
        pendingDeferTimer = undefined
      }
      attemptFlushPending('active', Date.now())
    }
  }

  function markRitualDone(ritualId: string, nowMs = Date.now()): Promise<void> {
    const today = shanghaiDateString(nowMs)
    const prev = config.value.states[ritualId]
    if (activeRitualId.value === ritualId) {
      clearFadeTimers()
      activeRitualId.value = null
    }
    if (recededRitualId.value === ritualId) {
      recededRitualId.value = null
    }
    if (pendingDelayRitualId === ritualId) {
      clearDelayTimers()
    }
    if (prev?.lastDoneDate === today) return Promise.resolve()
    const nextStates = {
      ...config.value.states,
      [ritualId]: {
        ...prev,
        lastDoneDate: today,
        snoozedDate: undefined,
        snoozedUntil: undefined,
      },
    }
    const promise = persistConfig({ ...config.value, states: nextStates })
    scheduleNextSnoozeTimer(nowMs)
    return promise
  }

  function markTargetCompleted(target: Exclude<DailyRitualTarget, 'none'>, nowMs = Date.now()): Promise<void> {
    if (!session.userId || session.recoveryRequired) return Promise.resolve()
    const today = shanghaiDateString(nowMs)
    const matching = config.value.items.filter((item) => item.target === target)
    if (!matching.length) return Promise.resolve()

    let changed = false
    const nextStates = { ...config.value.states }
    for (const item of matching) {
      if (activeRitualId.value === item.id) {
        clearFadeTimers()
        activeRitualId.value = null
      }
      if (recededRitualId.value === item.id) {
        recededRitualId.value = null
      }
      if (pendingDelayRitualId === item.id) {
        clearDelayTimers()
      }
      const prev = nextStates[item.id]
      if (prev?.lastDoneDate !== today) {
        nextStates[item.id] = {
          ...prev,
          lastDoneDate: today,
          snoozedDate: undefined,
          snoozedUntil: undefined,
        }
        changed = true
      }
    }
    if (!changed) return Promise.resolve()
    const promise = persistConfig({ ...config.value, states: nextStates })
    scheduleNextSnoozeTimer(nowMs)
    return promise
  }

  function goActiveTarget(router?: Router, nowMs = Date.now()): Promise<void> {
    const ritual = activeRitual.value
    if (!ritual) return Promise.resolve()
    const target = ritual.target
    const p = markRitualDone(ritual.id, nowMs)
    if (router && target !== 'none') {
      if (target === '/todo') {
        void router.push({ path: '/todo', query: { scope: 'today' } })
      } else {
        void router.push(target)
      }
    }
    return p
  }

  function snoozeActive(nowMs = Date.now()): Promise<void> {
    const ritual = activeRitual.value
    if (!ritual) return Promise.resolve()
    const today = shanghaiDateString(nowMs)
    const prev = config.value.states[ritual.id]
    clearFadeTimers()
    activeRitualId.value = null
    recededRitualId.value = null

    // 当日最多延后 1 次；已使用过延后时转为今日跳过
    if (prev?.snoozeUsedDate === today) {
      return skipRitual(ritual.id, nowMs)
    }
    const nextStates = {
      ...config.value.states,
      [ritual.id]: {
        ...prev,
        snoozedDate: today,
        snoozedUntil: nowMs + DAILY_RITUALS_SNOOZE_MS,
        snoozeUsedDate: today,
      },
    }
    const promise = persistConfig({ ...config.value, states: nextStates })
    scheduleNextSnoozeTimer(nowMs)
    return promise
  }

  function skipRitual(ritualId: string, nowMs = Date.now()): Promise<void> {
    const today = shanghaiDateString(nowMs)
    const prev = config.value.states[ritualId]
    if (activeRitualId.value === ritualId) {
      clearFadeTimers()
      activeRitualId.value = null
    }
    if (recededRitualId.value === ritualId) {
      recededRitualId.value = null
    }
    if (pendingDelayRitualId === ritualId) {
      clearDelayTimers()
    }
    const nextStates = {
      ...config.value.states,
      [ritualId]: {
        ...prev,
        lastSkippedDate: today,
        snoozedDate: undefined,
        snoozedUntil: undefined,
      },
    }
    const promise = persistConfig({ ...config.value, states: nextStates })
    scheduleNextSnoozeTimer(nowMs)
    return promise
  }

  function skipActive(nowMs = Date.now()): Promise<void> {
    if (!activeRitualId.value) return Promise.resolve()
    return skipRitual(activeRitualId.value, nowMs)
  }

  /** 前往节奏设置页时临时收起浮动胶囊，不遮挡设置表单且不消耗今日状态。 */
  function dismissCapsuleTemporarily() {
    clearFadeTimers()
    activeRitualId.value = null
  }

  /** 点击 SideNav 对应图标时立即消除微呼吸点并标记该节奏今日完成。 */
  function clearRecededForNav(navId: NavItemId, nowMs = Date.now()) {
    const ritual = recededRitual.value
    if (!ritual) return
    if (targetToNavItemId(ritual.target) === navId) {
      void markRitualDone(ritual.id, nowMs)
    }
  }

  function syncRoute(path: string, isolated: boolean) {
    currentRoutePath.value = path
    routeShielded.value = isolated
    clearDwellTimer()

    if (isolated || path === '/communication/window') {
      clearDelayTimers()
      clearFadeTimers()
      activeRitualId.value = null
      recededRitualId.value = null
      return
    }

    // 进入目标模块后：若正在显示对应微点或胶囊，立即清除微点并开始 3s 停留静默完成计时
    const active = activeRitual.value
    if (active && routeMatchesRitualTarget(path, active.target)) {
      clearFadeTimers()
      activeRitualId.value = null
    }
    const receded = recededRitual.value
    if (receded && routeMatchesRitualTarget(path, receded.target)) {
      void markRitualDone(receded.id)
      return
    }

    const targets: Array<Exclude<DailyRitualTarget, 'none'>> = ['/todo', '/notes', '/calendar']
    const matchedTarget = targets.find((target) => routeMatchesRitualTarget(path, target))
    if (!matchedTarget || !canTriggerNow()) return

    const mine = generation
    dwellTimer = setTimeout(() => {
      dwellTimer = undefined
      if (mine !== generation) return
      if (routeMatchesRitualTarget(currentRoutePath.value, matchedTarget)) {
        void markTargetCompleted(matchedTarget, Date.now())
      }
    }, DAILY_RITUALS_ROUTE_DWELL_MS)
  }

  // ---- 设置面板 CRUD ----
  function toggleRitual(id: string, enabled: boolean): Promise<void> {
    const items = config.value.items.map((item) => (item.id === id ? { ...item, enabled } : item))
    if (!enabled) {
      if (activeRitualId.value === id) {
        clearFadeTimers()
        activeRitualId.value = null
      }
      if (recededRitualId.value === id) recededRitualId.value = null
    }
    return persistConfig({ ...config.value, items }, { fromSettings: true })
  }

  function upsertRitual(draft: DailyRitualDraft): { ok: boolean; error?: string; promise?: Promise<void> } {
    const existingIndex = draft.id
      ? config.value.items.findIndex((item) => item.id === draft.id)
      : -1
    if (existingIndex < 0 && config.value.items.length >= DAILY_RITUALS_MAX_ITEMS) {
      return { ok: false, error: `最多支持 ${DAILY_RITUALS_MAX_ITEMS} 条个人每日节奏` }
    }
    const nextId =
      existingIndex >= 0
        ? config.value.items[existingIndex]!.id
        : `custom-${Date.now().toString(36)}-${(++customIdSeq).toString(36)}`
    const sanitized = sanitizeDailyRitualItem(
      {
        ...draft,
        id: nextId,
        preset: existingIndex >= 0 ? config.value.items[existingIndex]!.preset : false,
      },
      nextId,
    )
    if (!sanitized) {
      return { ok: false, error: '请填写节奏标题' }
    }
    const items = [...config.value.items]
    if (existingIndex >= 0) items[existingIndex] = sanitized
    else items.push(sanitized)
    return {
      ok: true,
      promise: persistConfig({ ...config.value, items }, { fromSettings: true }),
    }
  }

  function deleteRitual(id: string): Promise<void> {
    const target = config.value.items.find((item) => item.id === id)
    if (!target || target.preset) return Promise.resolve()
    const items = config.value.items.filter((item) => item.id !== id)
    const states = { ...config.value.states }
    delete states[id]
    if (activeRitualId.value === id) {
      clearFadeTimers()
      activeRitualId.value = null
    }
    if (recededRitualId.value === id) recededRitualId.value = null
    return persistConfig({ ...config.value, items, states }, { fromSettings: true })
  }

  // ---- 全局窗口事件监听（桌面活跃 / 就位打卡 / 个人待办操作 / 中文输入法） ----
  function onTrustedInput(event: Event) {
    if (!event.isTrusted) return
    if (typeof document !== 'undefined' && (document.hidden || !document.hasFocus())) return
    notifyDesktopActivity(Date.now())
  }

  function onCompositionStart() {
    setComposing(true)
  }

  function onCompositionEnd() {
    setComposing(false)
  }

  function onReadyEvent(event: Event) {
    const detail = (event as CustomEvent<{ memberId?: string; at?: number }>).detail
    if (detail?.memberId && detail.memberId !== session.userId) return
    notifyReadyCheckIn(typeof detail?.at === 'number' ? detail.at : Date.now())
  }

  function onTodoActivityEvent(event: Event) {
    const detail = (event as CustomEvent<{ memberId?: string }>).detail
    if (detail?.memberId && detail.memberId !== session.userId) return
    void markTargetCompleted('/todo', Date.now())
  }

  function startRuntimeListeners(): () => void {
    if (typeof window === 'undefined' || listenersBound) return () => {}
    listenersBound = true
    window.addEventListener('pointerdown', onTrustedInput, { passive: true, capture: true })
    window.addEventListener('keydown', onTrustedInput, { passive: true, capture: true })
    window.addEventListener('compositionstart', onCompositionStart, { passive: true, capture: true })
    window.addEventListener('compositionend', onCompositionEnd, { passive: true, capture: true })
    window.addEventListener(DAILY_RITUAL_READY_EVENT, onReadyEvent)
    window.addEventListener(DAILY_RITUAL_TODO_ACTIVITY_EVENT, onTodoActivityEvent)
    return () => {
      if (!listenersBound) return
      listenersBound = false
      window.removeEventListener('pointerdown', onTrustedInput, true)
      window.removeEventListener('keydown', onTrustedInput, true)
      window.removeEventListener('compositionstart', onCompositionStart, true)
      window.removeEventListener('compositionend', onCompositionEnd, true)
      window.removeEventListener(DAILY_RITUAL_READY_EVENT, onReadyEvent)
      window.removeEventListener(DAILY_RITUAL_TODO_ACTIVITY_EVENT, onTodoActivityEvent)
    }
  }

  // 账号/成员切换或登出/登录恢复态：立即清空内存激活态、定时器、微点，绝不跨成员串味
  watch(
    memberIdentity,
    (nextOwner) => {
      generation++
      saveQueue = Promise.resolve()
      hasLocalUnsyncedItems = false
      clearAllEphemeral()
      loaded.value = false
      loading.value = false
      saving.value = false
      error.value = ''
      savedAt.value = ''
      if (!nextOwner) {
        config.value = createDefaultDailyRitualsConfig()
        return
      }
      const cached = readLocalCache(session.userId)
      config.value = cached ?? createDefaultDailyRitualsConfig()
      void load()
    },
    { immediate: true, flush: 'sync' },
  )

  return {
    config,
    loaded,
    loading,
    saving,
    error,
    savedAt,
    activeRitualId,
    recededRitualId,
    activeRitual,
    recededRitual,
    recededNavId,
    activeCanSnooze,
    activeTodoSummary,
    countdownSeconds,
    capsulePaused,
    composing,
    canAddMore,
    load,
    startRuntimeListeners,
    syncRoute,
    notifyDesktopActivity,
    notifyReadyCheckIn,
    triggerSnoozeDue,
    setComposing,
    pauseCapsule,
    presentCapsule,
    goActiveTarget,
    snoozeActive,
    skipActive,
    dismissCapsuleTemporarily,
    skipRitual,
    markRitualDone,
    markTargetCompleted,
    clearRecededForNav,
    toggleRitual,
    upsertRitual,
    deleteRitual,
  }
})
