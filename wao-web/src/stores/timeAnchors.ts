import { defineStore } from 'pinia'
import { computed, ref, watch } from 'vue'
import { useSessionStore } from './session'
import {
  clearTimeAnchorsDraft,
  fetchTimeAnchorsPreference,
  isTimeAnchorsConflictError,
  readTimeAnchorsLocalVisible,
  readTimeAnchorsSnapshot,
  saveTimeAnchorsPreference,
  writeTimeAnchorsLocalVisible,
  writeTimeAnchorsSnapshot,
} from '@/api/timeAnchors'
import { friendlyErrorMessage } from '@/utils/friendlyError'
import { nowIso, todayIso } from '@/utils/time'
import {
  cloneTimeAnchorsConfig,
  defaultTimeAnchorsConfig,
  pruneDismissedDates,
  type TimeAnchorsConfig,
} from '@/utils/timeAnchors'

export const useTimeAnchorsStore = defineStore('timeAnchors', () => {
  const session = useSessionStore()
  const memberId = computed(() => session.currentUser.id || '')
  const ownerKey = computed(() => session.readOwner || '')

  const config = ref<TimeAnchorsConfig>(defaultTimeAnchorsConfig())
  const raw = ref('')
  const loaded = ref(false)
  const loading = ref(false)
  const loadError = ref('')
  const readonlyFallback = ref(false)
  const savedAt = ref<string | null>(null)
  const localVisible = ref(readTimeAnchorsLocalVisible(memberId.value))
  const mutating = ref(false)
  let loadEpoch = 0

  watch(
    () => [ownerKey.value, memberId.value] as const,
    ([, nextMember]) => {
      loadEpoch++
      config.value = defaultTimeAnchorsConfig()
      raw.value = ''
      loaded.value = false
      loading.value = false
      mutating.value = false
      loadError.value = ''
      readonlyFallback.value = false
      savedAt.value = null
      localVisible.value = readTimeAnchorsLocalVisible(nextMember)
    },
  )

  function setLocalVisible(visible: boolean) {
    localVisible.value = visible
    writeTimeAnchorsLocalVisible(memberId.value, visible)
  }

  async function load(force = false) {
    const currentOwner = ownerKey.value
    const currentMember = memberId.value
    if (!currentOwner) return
    if (loading.value && !force) return
    if (loaded.value && !loadError.value && !force) return

    const epoch = ++loadEpoch
    loading.value = true
    loadError.value = ''
    try {
      const result = await fetchTimeAnchorsPreference(todayIso())
      if (epoch !== loadEpoch || currentOwner !== ownerKey.value) return
      config.value = result.config
      raw.value = result.raw
      loaded.value = true
      readonlyFallback.value = false
      writeTimeAnchorsSnapshot(currentMember, result.raw)
    } catch (error) {
      if (epoch !== loadEpoch || currentOwner !== ownerKey.value) return
      loadError.value = friendlyErrorMessage(error, '读取时间锚点配置失败')
      const snapshot = readTimeAnchorsSnapshot(currentMember, todayIso())
      if (snapshot) {
        config.value = snapshot.config
        raw.value = snapshot.raw
        readonlyFallback.value = true
      } else {
        config.value = defaultTimeAnchorsConfig()
        readonlyFallback.value = false
      }
      loaded.value = false
    } finally {
      if (epoch === loadEpoch && currentOwner === ownerKey.value) {
        loading.value = false
      }
    }
  }

  async function save(nextConfig: TimeAnchorsConfig, expectedRaw = raw.value) {
    const currentOwner = ownerKey.value
    const currentMember = memberId.value
    const result = await saveTimeAnchorsPreference(nextConfig, expectedRaw, todayIso())
    if (currentOwner !== ownerKey.value) return result
    config.value = result.config
    raw.value = result.raw
    loaded.value = true
    loadError.value = ''
    readonlyFallback.value = false
    savedAt.value = nowIso()
    writeTimeAnchorsSnapshot(currentMember, result.raw)
    clearTimeAnchorsDraft(currentMember)
    return result
  }

  async function fetchLatestRemote() {
    return fetchTimeAnchorsPreference(todayIso())
  }

  function adoptRemote(remoteConfig: TimeAnchorsConfig, remoteRaw: string) {
    config.value = cloneTimeAnchorsConfig(remoteConfig)
    raw.value = remoteRaw
    loaded.value = true
    loadError.value = ''
    readonlyFallback.value = false
    writeTimeAnchorsSnapshot(memberId.value, remoteRaw)
    clearTimeAnchorsDraft(memberId.value)
  }

  /** 将单条锚点记为当日跳过（跨设备同步，自动清理 7 天前记录；遇 409 时自动拉取最新合并重试一次）。 */
  async function dismissForDate(anchorId: string, dateIso: string): Promise<boolean> {
    const currentOwner = ownerKey.value
    if (!currentOwner || readonlyFallback.value || loadError.value || mutating.value) return false
    mutating.value = true
    const applyDismiss = (base: TimeAnchorsConfig): TimeAnchorsConfig => {
      const next = cloneTimeAnchorsConfig(base)
      next.dismissed = pruneDismissedDates({ ...next.dismissed, [anchorId]: dateIso }, dateIso)
      return next
    }
    try {
      await save(applyDismiss(config.value), raw.value)
      return true
    } catch (error) {
      if (isTimeAnchorsConflictError(error) && currentOwner === ownerKey.value) {
        try {
          const latest = await fetchTimeAnchorsPreference(dateIso)
          if (currentOwner !== ownerKey.value) return false
          await save(applyDismiss(latest.config), latest.raw)
          return true
        } catch {
          return false
        }
      }
      return false
    } finally {
      if (currentOwner === ownerKey.value) mutating.value = false
    }
  }

  /** 恢复指定日期被临时忽略的全部锚点。 */
  async function restoreDismissedForDate(dateIso: string): Promise<boolean> {
    const currentOwner = ownerKey.value
    if (!currentOwner || readonlyFallback.value || loadError.value || mutating.value) return false
    mutating.value = true
    const applyRestore = (base: TimeAnchorsConfig): TimeAnchorsConfig => {
      const next = cloneTimeAnchorsConfig(base)
      const cleaned: Record<string, string> = {}
      for (const [id, day] of Object.entries(next.dismissed)) {
        if (day !== dateIso) cleaned[id] = day
      }
      next.dismissed = pruneDismissedDates(cleaned, dateIso)
      return next
    }
    try {
      await save(applyRestore(config.value), raw.value)
      return true
    } catch (error) {
      if (isTimeAnchorsConflictError(error) && currentOwner === ownerKey.value) {
        try {
          const latest = await fetchTimeAnchorsPreference(dateIso)
          if (currentOwner !== ownerKey.value) return false
          await save(applyRestore(latest.config), latest.raw)
          return true
        } catch {
          return false
        }
      }
      return false
    } finally {
      if (currentOwner === ownerKey.value) mutating.value = false
    }
  }

  return {
    config,
    raw,
    loaded,
    loading,
    mutating,
    loadError,
    readonlyFallback,
    savedAt,
    localVisible,
    memberId,
    setLocalVisible,
    load,
    save,
    fetchLatestRemote,
    adoptRemote,
    dismissForDate,
    restoreDismissedForDate,
  }
})
