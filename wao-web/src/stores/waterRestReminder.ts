import { defineStore } from 'pinia'
import { computed, ref, watch } from 'vue'
import type { Participant, Room } from '@/api/conversations'
import { toast } from '@/composables/toast'
import { useConversations } from './conversations'
import { meditateCooldownMs, useMeditateStatus } from './meditateStatus'
import { resolveDirectPresenceMutex, useReadyStatus } from './readyStatus'
import { useSessionStore } from './session'
import { useWaterReminder, waterCooldownMs } from './waterReminder'

export const WATER_REMINDER_THRESHOLD_MS = 60 * 60_000
export const WATER_REMINDER_SNOOZE_MS = 15 * 60_000
export const REST_MEDITATION_DURATION_MS = 5 * 60_000
export const MEDITATION_MIN_RECORD_ELAPSED_MS = 60_000
const PROMPT_OWNER_STALE_MS = 2 * 60_000
const STORAGE_PREFIX = 'wao.water-rest-reminder.v1.'

export type WaterRestPanelMode =
  | 'hidden'
  | 'prompt'
  | 'resting-expanded'
  | 'resting-collapsed'
  | 'rest-complete'

export interface SharedWaterRestState {
  snoozeUntil: number
  lastWaterAt: number
  promptOwnerId: string | null
  promptShownAt: number
  restEndsAt: number | null
  restStartedAt: number | null
  restOwnerId: string | null
  restCompletedAt: number | null
  restRoomId: string | null
  updatedAt: number
}

export interface ActiveReadyContext {
  room: Room
  participant?: Participant
  activeReadyAt: number
  latestWaterAt: number
  baselineAt: number
  elapsedMs: number
}

function emptySharedState(): SharedWaterRestState {
  return {
    snoozeUntil: 0,
    lastWaterAt: 0,
    promptOwnerId: null,
    promptShownAt: 0,
    restEndsAt: null,
    restStartedAt: null,
    restOwnerId: null,
    restCompletedAt: null,
    restRoomId: null,
    updatedAt: 0,
  }
}

export function waterRestStorageKey(accountId: string, userId: string): string {
  return `${STORAGE_PREFIX}${accountId}.${userId}`
}

export function formatWaterOverdueLabel(elapsedMs: number): string {
  const totalMinutes = Math.max(0, Math.floor(elapsedMs / 60_000))
  const hours = Math.floor(totalMinutes / 60)
  const mins = totalMinutes % 60
  if (hours <= 0) return `已专注 ${Math.max(1, mins)} 分钟没喝水了`
  if (mins === 0) return `已专注 ${hours} 小时没喝水了`
  return `已专注 ${hours} 小时 ${String(mins).padStart(2, '0')} 分没喝水了`
}

export function formatRestClock(remainingMs: number): string {
  const totalSeconds = Math.max(0, Math.ceil(remainingMs / 1000))
  const minutes = Math.floor(totalSeconds / 60)
  const seconds = totalSeconds % 60
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`
}

function parseSharedState(raw: string | null): SharedWaterRestState {
  if (!raw) return emptySharedState()
  try {
    const parsed = JSON.parse(raw) as Partial<SharedWaterRestState>
    return {
      snoozeUntil: typeof parsed.snoozeUntil === 'number' && Number.isFinite(parsed.snoozeUntil) ? parsed.snoozeUntil : 0,
      lastWaterAt: typeof parsed.lastWaterAt === 'number' && Number.isFinite(parsed.lastWaterAt) ? parsed.lastWaterAt : 0,
      promptOwnerId: typeof parsed.promptOwnerId === 'string' && parsed.promptOwnerId ? parsed.promptOwnerId : null,
      promptShownAt: typeof parsed.promptShownAt === 'number' && Number.isFinite(parsed.promptShownAt) ? parsed.promptShownAt : 0,
      restEndsAt: typeof parsed.restEndsAt === 'number' && Number.isFinite(parsed.restEndsAt) ? parsed.restEndsAt : null,
      restStartedAt: typeof parsed.restStartedAt === 'number' && Number.isFinite(parsed.restStartedAt) ? parsed.restStartedAt : null,
      restOwnerId: typeof parsed.restOwnerId === 'string' && parsed.restOwnerId ? parsed.restOwnerId : null,
      restCompletedAt: typeof parsed.restCompletedAt === 'number' && Number.isFinite(parsed.restCompletedAt) ? parsed.restCompletedAt : null,
      restRoomId: typeof parsed.restRoomId === 'string' && parsed.restRoomId ? parsed.restRoomId : null,
      updatedAt: typeof parsed.updatedAt === 'number' && Number.isFinite(parsed.updatedAt) ? parsed.updatedAt : 0,
    }
  } catch {
    return emptySharedState()
  }
}

export function resolveActiveReadyContext(
  rooms: Room[],
  people: Participant[],
  userId: string,
  options: {
    nowMs: number
    sharedLastWaterAt: number
    getReadyAt: (room: Room, reported?: number | null) => number
    getOfflineAt: (room: Room, reported?: number | null) => number
    getWaterAt: (room: Room, reported?: number) => number
  },
): ActiveReadyContext | null {
  if (!userId) return null
  const directRooms = rooms.filter((room) => room.direct)
  if (!directRooms.length) return null

  let latestWaterAt = Math.max(0, options.sharedLastWaterAt)
  let chosen: { room: Room; participant?: Participant; activeReadyAt: number } | null = null

  for (const room of directRooms) {
    const mine = people.find((person) => person.roomId === room.id && person.memberId === userId)
    const waterAt = options.getWaterAt(room, mine?.lastWaterAt ?? 0)
    if (waterAt > latestWaterAt) latestWaterAt = waterAt

    const readyAt = options.getReadyAt(room, mine?.lastReadyAt)
    const offlineAt = options.getOfflineAt(room, mine?.lastOfflineAt)
    const mutex = resolveDirectPresenceMutex(readyAt, offlineAt, options.nowMs)
    if (mutex.state === 'ready' && mutex.activeReadyAt != null) {
      if (!chosen || mutex.activeReadyAt > chosen.activeReadyAt) {
        chosen = { room, participant: mine, activeReadyAt: mutex.activeReadyAt }
      }
    }
  }

  if (!chosen) return null
  const baselineAt = Math.max(latestWaterAt, chosen.activeReadyAt)
  const elapsedMs = Math.max(0, options.nowMs - baselineAt)
  return {
    room: chosen.room,
    participant: chosen.participant,
    activeReadyAt: chosen.activeReadyAt,
    latestWaterAt,
    baselineAt,
    elapsedMs,
  }
}

export const useWaterRestReminder = defineStore('water-rest-reminder', () => {
  const session = useSessionStore()
  const inbox = useConversations()
  const ready = useReadyStatus()
  const water = useWaterReminder()
  const meditate = useMeditateStatus()

  const tabId =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `tab-${Math.random().toString(36).slice(2)}`

  const nowMs = ref(Date.now())
  const shared = ref<SharedWaterRestState>(emptySharedState())
  const mode = ref<WaterRestPanelMode>('hidden')
  const drinking = ref(false)
  const meditating = ref(false)
  const drinkError = ref('')
  const initialCheckedScope = ref('')
  const initialFreshCheckedScope = ref('')

  const scopeKey = computed(() => {
    const accountId = session.account?.accountId
    const userId = session.userId
    if (!accountId || !userId || session.recoveryRequired) return ''
    return waterRestStorageKey(accountId, userId)
  })

  function readStorage(key = scopeKey.value): SharedWaterRestState {
    if (!key || typeof localStorage === 'undefined') return emptySharedState()
    try {
      return parseSharedState(localStorage.getItem(key))
    } catch {
      return emptySharedState()
    }
  }

  function sameSharedState(a: SharedWaterRestState, b: SharedWaterRestState): boolean {
    return (
      a.snoozeUntil === b.snoozeUntil &&
      a.lastWaterAt === b.lastWaterAt &&
      a.promptOwnerId === b.promptOwnerId &&
      a.promptShownAt === b.promptShownAt &&
      a.restEndsAt === b.restEndsAt &&
      a.restStartedAt === b.restStartedAt &&
      a.restOwnerId === b.restOwnerId &&
      a.restCompletedAt === b.restCompletedAt &&
      a.restRoomId === b.restRoomId &&
      a.updatedAt === b.updatedAt
    )
  }

  function syncSharedRef(next: SharedWaterRestState) {
    if (!sameSharedState(shared.value, next)) {
      shared.value = next
    }
  }

  function writeStorage(next: SharedWaterRestState, key = scopeKey.value) {
    syncSharedRef(next)
    if (!key || typeof localStorage === 'undefined') return
    try {
      localStorage.setItem(key, JSON.stringify(next))
    } catch {
      /* 存储不可用时仅保留当前窗口内存状态 */
    }
  }

  function updateShared(patch: Partial<SharedWaterRestState>, now = Date.now()) {
    const base = scopeKey.value ? readStorage(scopeKey.value) : shared.value
    const next: SharedWaterRestState = {
      ...base,
      ...patch,
      updatedAt: now,
    }
    writeStorage(next)
    return next
  }

  const activeContext = computed<ActiveReadyContext | null>(() => {
    if (!scopeKey.value) return null
    return resolveActiveReadyContext(inbox.visibleRooms, inbox.state.people ?? [], session.userId, {
      nowMs: nowMs.value,
      sharedLastWaterAt: Math.max(shared.value.lastWaterAt, water.lastGlobalDrinkAt),
      getReadyAt: (room, reported) => ready.lastReady(room, reported),
      getOfflineAt: (room, reported) => ready.lastOffline(room, reported),
      getWaterAt: (room, reported) => water.lastDrink(room, reported),
    })
  })

  const overdueLabel = computed(() =>
    formatWaterOverdueLabel(activeContext.value?.elapsedMs ?? WATER_REMINDER_THRESHOLD_MS),
  )

  const restRemainingMs = computed(() => {
    const endsAt = shared.value.restEndsAt
    if (endsAt == null) return 0
    return Math.max(0, endsAt - nowMs.value)
  })

  const restProgress = computed(() => {
    if (shared.value.restEndsAt == null) return 0
    const remaining = restRemainingMs.value
    return Math.min(1, Math.max(0, 1 - remaining / REST_MEDITATION_DURATION_MS))
  })

  const restClock = computed(() => formatRestClock(restRemainingMs.value))

  const isResting = computed(
    () => shared.value.restEndsAt != null && shared.value.restEndsAt > nowMs.value,
  )

  const restElapsedMs = computed(() => {
    if (shared.value.restStartedAt == null) return 0
    return Math.max(0, nowMs.value - shared.value.restStartedAt)
  })

  const canFinishAndRecordMeditate = computed(
    () => isResting.value && restElapsedMs.value >= MEDITATION_MIN_RECORD_ELAPSED_MS,
  )

  const targetRestDirectRoom = computed<{ room: Room; participant?: Participant } | null>(() => {
    if (!scopeKey.value) return null
    const directRooms = inbox.visibleRooms.filter((room) => room.direct)
    if (!directRooms.length) return null
    const people = inbox.state.people ?? []
    const byId = shared.value.restRoomId
      ? directRooms.find((room) => room.id === shared.value.restRoomId)
      : undefined
    const chosenRoom = byId ?? activeContext.value?.room ?? directRooms[0]
    if (!chosenRoom) return null
    const participant = people.find(
      (person) => person.roomId === chosenRoom.id && person.memberId === session.userId,
    )
    return { room: chosenRoom, participant }
  })

  const waterCoolingForTarget = computed(() => {
    const target = targetRestDirectRoom.value
    if (!target) return false
    const last = water.lastDrink(target.room, target.participant?.lastWaterAt ?? 0)
    return last > 0 && last + waterCooldownMs > nowMs.value
  })

  const meditateSupportedForTarget = computed(() => {
    const target = targetRestDirectRoom.value
    return target?.participant !== undefined && target.participant.lastMeditateAt !== undefined
  })

  const meditateCoolingForTarget = computed(() => {
    const target = targetRestDirectRoom.value
    if (!target) return false
    const last = meditate.lastMeditate(target.room, target.participant?.lastMeditateAt)
    return last > 0 && last + meditateCooldownMs > nowMs.value
  })

  function isVisibleDocument(): boolean {
    if (typeof document === 'undefined') return true
    return document.visibilityState !== 'hidden' && !document.hidden
  }

  function reconcileFromShared(now = Date.now()) {
    if (nowMs.value !== now) nowMs.value = now
    const latest = readStorage()
    syncSharedRef(latest)

    // 1. 正在本窗口倒计时，检查是否已在别窗取消或自然归零
    if (mode.value === 'resting-expanded' || mode.value === 'resting-collapsed') {
      if (latest.restEndsAt == null) {
        if (latest.restCompletedAt != null && latest.restOwnerId === tabId) {
          mode.value = 'rest-complete'
        } else {
          mode.value = 'hidden'
        }
        return
      }
      if (latest.restEndsAt <= now) {
        updateShared(
          {
            restEndsAt: null,
            restCompletedAt: now,
            promptOwnerId: null,
          },
          now,
        )
        mode.value = 'rest-complete'
        return
      }
      return
    }

    // 2. 静息完成态若另一窗口已喝水重置，自动收起
    if (mode.value === 'rest-complete') {
      if (latest.restCompletedAt == null) {
        mode.value = 'hidden'
      }
      return
    }

    // 3. 提醒弹窗已展开时，检查是否已不再就位 / 已喝水 / 已冷却 / 被别窗接管或开始静息
    if (mode.value === 'prompt') {
      const ctx = activeContext.value
      const otherResting = latest.restEndsAt != null && latest.restEndsAt > now
      const otherOwnsPrompt =
        latest.promptOwnerId != null &&
        latest.promptOwnerId !== tabId &&
        now - latest.promptShownAt < PROMPT_OWNER_STALE_MS
      if (
        !ctx ||
        ctx.elapsedMs < WATER_REMINDER_THRESHOLD_MS ||
        latest.snoozeUntil > now ||
        otherResting ||
        otherOwnsPrompt
      ) {
        mode.value = 'hidden'
        drinkError.value = ''
      }
    }
  }

  function evaluateTrigger(now = Date.now()) {
    if (nowMs.value !== now) nowMs.value = now
    if (!scopeKey.value || !inbox.ready || !isVisibleDocument()) return false
    const latest = readStorage()
    syncSharedRef(latest)

    // 正在静息或静息完成态时，不覆盖为普通提醒
    if (
      mode.value === 'resting-expanded' ||
      mode.value === 'resting-collapsed' ||
      mode.value === 'rest-complete'
    ) {
      reconcileFromShared(now)
      return false
    }

    // 另一窗口正在 5 分钟静息中，避免重复打扰
    if (latest.restEndsAt != null && latest.restEndsAt > now) {
      if (mode.value === 'prompt') mode.value = 'hidden'
      return false
    }

    // 15 分钟共享冷却期内不重复打扰
    if (latest.snoozeUntil > now) {
      if (mode.value === 'prompt') mode.value = 'hidden'
      return false
    }

    const ctx = activeContext.value
    if (!ctx || ctx.elapsedMs < WATER_REMINDER_THRESHOLD_MS) {
      if (mode.value === 'prompt') mode.value = 'hidden'
      return false
    }

    // 多窗防双弹：若另一窗口刚弹出提醒且尚未过期，本窗不再双弹
    if (
      latest.promptOwnerId != null &&
      latest.promptOwnerId !== tabId &&
      now - latest.promptShownAt < PROMPT_OWNER_STALE_MS
    ) {
      return false
    }

    drinkError.value = ''
    mode.value = 'prompt'
    updateShared(
      {
        promptOwnerId: tabId,
        promptShownAt: now,
      },
      now,
    )
    return true
  }

  function snooze(now = Date.now()) {
    nowMs.value = now
    drinkError.value = ''
    mode.value = 'hidden'
    updateShared(
      {
        snoozeUntil: now + WATER_REMINDER_SNOOZE_MS,
        promptOwnerId: null,
        promptShownAt: 0,
        restEndsAt: null,
        restStartedAt: null,
        restOwnerId: null,
        restCompletedAt: null,
        restRoomId: null,
      },
      now,
    )
  }

  function startMeditationRest(now = Date.now(), room?: Room | null) {
    nowMs.value = now
    drinkError.value = ''
    mode.value = 'resting-expanded'
    const fallbackDirectRoom = inbox.visibleRooms.find((item) => item.direct)
    const restRoomId =
      (room?.direct ? room.id : null) ??
      activeContext.value?.room.id ??
      fallbackDirectRoom?.id ??
      null
    updateShared(
      {
        snoozeUntil: 0,
        promptOwnerId: null,
        promptShownAt: 0,
        restStartedAt: now,
        restEndsAt: now + REST_MEDITATION_DURATION_MS,
        restOwnerId: tabId,
        restCompletedAt: null,
        restRoomId,
      },
      now,
    )
  }

  function openActiveRestPanel(now = Date.now()) {
    nowMs.value = now
    const latest = readStorage()
    syncSharedRef(latest)
    if (latest.restEndsAt != null && latest.restEndsAt > now) {
      updateShared({ restOwnerId: tabId }, now)
      mode.value = 'resting-expanded'
      return true
    }
    if (latest.restCompletedAt != null) {
      updateShared({ restOwnerId: tabId }, now)
      mode.value = 'rest-complete'
      return true
    }
    return false
  }

  function collapseRest() {
    if (mode.value === 'resting-expanded') {
      mode.value = 'resting-collapsed'
    }
  }

  function expandRest() {
    if (mode.value === 'resting-collapsed') {
      mode.value = 'resting-expanded'
    }
  }

  function endRestEarly(now = Date.now()) {
    snooze(now)
  }

  function notifyWaterRecorded(at: number = Date.now()) {
    nowMs.value = Math.max(nowMs.value, at)
    drinkError.value = ''
    mode.value = 'hidden'
    const base = readStorage()
    updateShared(
      {
        lastWaterAt: Math.max(base.lastWaterAt, at),
        snoozeUntil: 0,
        promptOwnerId: null,
        promptShownAt: 0,
        restEndsAt: null,
        restStartedAt: null,
        restOwnerId: null,
        restCompletedAt: null,
        restRoomId: null,
      },
      at,
    )
  }

  function clearRestOnly(at: number = Date.now()) {
    nowMs.value = Math.max(nowMs.value, at)
    drinkError.value = ''
    mode.value = 'hidden'
    updateShared(
      {
        promptOwnerId: null,
        promptShownAt: 0,
        restEndsAt: null,
        restStartedAt: null,
        restOwnerId: null,
        restCompletedAt: null,
        restRoomId: null,
      },
      at,
    )
  }

  async function drinkNow() {
    if (drinking.value || meditating.value) return false
    const target = activeContext.value
      ? { room: activeContext.value.room, participant: activeContext.value.participant }
      : targetRestDirectRoom.value
    if (!target) {
      notifyWaterRecorded(Date.now())
      return true
    }
    drinking.value = true
    drinkError.value = ''
    try {
      const recorded = await water.drink(target.room, target.participant?.lastWaterAt ?? 0)
      const confirmedAt = recorded && recorded > 0 ? recorded : Date.now()
      notifyWaterRecorded(confirmedAt)
      toast('已记录喝水，接下来 1 小时安心专注', 'ri-drop-fill', { tone: 'status' })
      return true
    } catch {
      drinkError.value = '喝水记录未能确认，请稍后重试'
      return false
    } finally {
      drinking.value = false
    }
  }

  async function recordMeditateOnlyNow() {
    if (drinking.value || meditating.value) return false
    const target = targetRestDirectRoom.value
    if (!target || !meditateSupportedForTarget.value || meditateCoolingForTarget.value) {
      clearRestOnly(Date.now())
      toast('本次 5 分钟闭眼冥想已完成', 'ri-windy-line', { tone: 'status' })
      return true
    }
    meditating.value = true
    drinkError.value = ''
    try {
      const res = await meditate.record(target.room, target.participant?.lastMeditateAt)
      const confirmedAt = res?.lastMeditateAt && res.lastMeditateAt > 0 ? res.lastMeditateAt : Date.now()
      clearRestOnly(confirmedAt)
      toast('已记录本次冥想，带着清澈继续吧', 'ri-windy-line', { tone: 'status' })
      return true
    } catch {
      drinkError.value = '冥想记录未能确认，请稍后重试'
      return false
    } finally {
      meditating.value = false
    }
  }

  async function recordMeditateAndDrinkNow() {
    if (drinking.value || meditating.value) return false
    const target = targetRestDirectRoom.value
    if (!target) {
      notifyWaterRecorded(Date.now())
      return true
    }
    const shouldMeditate = meditateSupportedForTarget.value && !meditateCoolingForTarget.value
    const shouldDrink = !waterCoolingForTarget.value
    if (!shouldMeditate && !shouldDrink) {
      clearRestOnly(Date.now())
      return true
    }
    meditating.value = true
    drinking.value = shouldDrink
    drinkError.value = ''
    let meditateDone = !shouldMeditate
    try {
      if (shouldMeditate) {
        await meditate.record(target.room, target.participant?.lastMeditateAt)
        meditateDone = true
      }
      if (shouldDrink) {
        const recordedWater = await water.drink(target.room, target.participant?.lastWaterAt ?? 0)
        const confirmedAt = recordedWater && recordedWater > 0 ? recordedWater : Date.now()
        notifyWaterRecorded(confirmedAt)
        toast(
          shouldMeditate ? '已记录冥想与喝水，接下来安心专注' : '已记录喝水，接下来 1 小时安心专注',
          'ri-drop-fill',
          { tone: 'status' },
        )
      } else {
        clearRestOnly(Date.now())
        toast('已记录本次冥想，带着清澈继续吧', 'ri-windy-line', { tone: 'status' })
      }
      return true
    } catch {
      drinkError.value = meditateDone
        ? '冥想已记录，但喝水未能确认，请稍后重试'
        : '冥想记录未能确认，请稍后重试'
      return false
    } finally {
      meditating.value = false
      drinking.value = false
    }
  }

  function tickRest(now = Date.now()) {
    if (nowMs.value !== now) nowMs.value = now
    if (mode.value === 'resting-expanded' || mode.value === 'resting-collapsed') {
      const latest = readStorage()
      syncSharedRef(latest)
      if (latest.restEndsAt == null) {
        mode.value = latest.restCompletedAt != null ? 'rest-complete' : 'hidden'
        return
      }
      if (latest.restEndsAt <= now) {
        updateShared(
          {
            restEndsAt: null,
            restCompletedAt: now,
            promptOwnerId: null,
          },
          now,
        )
        mode.value = 'rest-complete'
      }
    } else if (mode.value === 'prompt') {
      reconcileFromShared(now)
    }
  }

  function handleStorageEvent(event: StorageEvent) {
    if (!scopeKey.value || event.key !== scopeKey.value) return
    reconcileFromShared(Date.now())
  }

  function releasePromptOwnership() {
    if (!scopeKey.value) return
    const latest = readStorage()
    if (latest.promptOwnerId === tabId) {
      updateShared({ promptOwnerId: null, promptShownAt: 0 })
    }
  }

  // 监听在聊天顶栏等任意入口触发的喝水打卡，立即同步到全局并广播所有窗口
  watch(
    () => water.lastGlobalDrinkAt,
    (at) => {
      if (at > 0 && scopeKey.value) {
        notifyWaterRecorded(at)
      }
    },
  )

  // 账号/成员切换时重置本地视图状态并加载该成员共享状态
  watch(
    scopeKey,
    (key) => {
      mode.value = 'hidden'
      drinking.value = false
      meditating.value = false
      drinkError.value = ''
      initialCheckedScope.value = ''
      initialFreshCheckedScope.value = ''
      shared.value = key ? readStorage(key) : emptySharedState()
    },
    { immediate: true, flush: 'sync' },
  )

  // 首屏就绪（缓存首帧及首次实时接口返回）拿到就位/喝水数据时，若页面可见则自动评估；若外部状态变更为下线/跨日则即时收起
  watch(
    () => [scopeKey.value, inbox.ready, inbox.presenceFresh, inbox.state.people, inbox.visibleRooms] as const,
    ([key, isReady, isFresh]) => {
      if (!key || !isReady) return
      if (initialCheckedScope.value !== key) {
        initialCheckedScope.value = key
        if (isFresh) initialFreshCheckedScope.value = key
        evaluateTrigger(Date.now())
      } else if (isFresh && initialFreshCheckedScope.value !== key) {
        initialFreshCheckedScope.value = key
        evaluateTrigger(Date.now())
      } else {
        reconcileFromShared(Date.now())
      }
    },
    { flush: 'post' },
  )

  return {
    tabId,
    nowMs,
    shared,
    mode,
    drinking,
    meditating,
    drinkError,
    activeContext,
    targetRestDirectRoom,
    overdueLabel,
    restRemainingMs,
    restElapsedMs,
    restProgress,
    restClock,
    isResting,
    canFinishAndRecordMeditate,
    waterCoolingForTarget,
    meditateSupportedForTarget,
    meditateCoolingForTarget,
    evaluateTrigger,
    reconcileFromShared,
    snooze,
    startMeditationRest,
    openActiveRestPanel,
    collapseRest,
    expandRest,
    endRestEarly,
    notifyWaterRecorded,
    drinkNow,
    recordMeditateOnlyNow,
    recordMeditateAndDrinkNow,
    tickRest,
    handleStorageEvent,
    releasePromptOwnership,
  }
})
