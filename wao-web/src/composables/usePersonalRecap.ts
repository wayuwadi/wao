import { computed, ref } from 'vue'
import { fetchVoiceRecordings, type VoiceRecordingSummary } from '@/api/voiceRecordings'
import { useAutoEvolve } from '@/composables/useAutoEvolve'
import { useDataStore } from '@/stores/data'
import { useSessionStore } from '@/stores/session'
import { useWeReadStore } from '@/stores/weread'
import {
  buildPersonalRecap,
  type PersonalRecapSnapshot,
  type RecapPeriod,
} from '@/utils/personalRecap'

export interface RecapSourceErrors {
  tasks?: string
  docs?: string
  weread?: string
  voice?: string
  autoEvolve?: string
}

const modalOpen = ref(false)
const period = ref<RecapPeriod>('today')
const loading = ref(false)
const voiceRecordings = ref<VoiceRecordingSummary[]>([])
const voiceLoaded = ref(false)
const sourceErrors = ref<RecapSourceErrors>({})
const lastRefreshedAt = ref<number | null>(null)
const nowMs = ref(Date.now())

let inflightRefresh: Promise<void> | null = null

function extractError(cause: unknown, fallback: string): string {
  if (cause instanceof Error && cause.message.trim()) return cause.message.trim()
  return fallback
}

async function refresh(force = false): Promise<void> {
  if (inflightRefresh && !force) return inflightRefresh
  loading.value = true
  sourceErrors.value = {}
  const data = useDataStore()
  const weread = useWeReadStore()
  const autoEvolve = useAutoEvolve()

  const recordError = (key: keyof RecapSourceErrors, message: string) => {
    sourceErrors.value = { ...sourceErrors.value, [key]: message }
  }

  const task = (async () => {
    const jobs = [
      // 1 & 2: tasks + knowledge + docs
      (async () => {
        try {
          if (typeof data.ensureDomainsLoaded === 'function') {
            await data.ensureDomainsLoaded(['tasks', 'knowledge', 'docs'])
          }
        } catch (err) {
          recordError('tasks', extractError(err, '待办与文档读取失败'))
        }
      })(),
      // 3: WeRead
      (async () => {
        try {
          await weread.loadBinding()
          if (weread.bound) {
            await weread.loadOverview(force)
          }
        } catch (err) {
          recordError('weread', extractError(err, '微信读书数据暂不可用'))
        }
      })(),
      // 4: Voice Recordings
      (async () => {
        try {
          const list = await fetchVoiceRecordings()
          voiceRecordings.value = Array.isArray(list) ? list : []
          voiceLoaded.value = true
        } catch (err) {
          recordError('voice', extractError(err, '录音纪要暂不可用'))
        }
      })(),
      // 5: Auto-Evolve
      (async () => {
        try {
          await autoEvolve.refresh(true)
        } catch (err) {
          recordError('autoEvolve', extractError(err, '自进化记录暂不可用'))
        }
      })(),
    ]

    await Promise.allSettled(jobs)
    nowMs.value = Date.now()
    lastRefreshedAt.value = nowMs.value
  })().finally(() => {
    loading.value = false
    inflightRefresh = null
  })

  inflightRefresh = task
  return task
}

function openModal(initialPeriod: RecapPeriod = 'today'): void {
  period.value = initialPeriod
  modalOpen.value = true
  nowMs.value = Date.now()
  void refresh(false)
}

function closeModal(): void {
  modalOpen.value = false
}

function setPeriod(next: RecapPeriod): void {
  period.value = next
  nowMs.value = Date.now()
}

export function resetPersonalRecapStateForTest(): void {
  modalOpen.value = false
  period.value = 'today'
  loading.value = false
  voiceRecordings.value = []
  voiceLoaded.value = false
  sourceErrors.value = {}
  lastRefreshedAt.value = null
  nowMs.value = Date.now()
  inflightRefresh = null
}

export function usePersonalRecap() {
  const data = useDataStore()
  const session = useSessionStore()
  const weread = useWeReadStore()
  const autoEvolve = useAutoEvolve()

  const snapshot = computed<PersonalRecapSnapshot>(() =>
    buildPersonalRecap({
      period: period.value,
      now: nowMs.value,
      memberId: session.userId || null,
      tasks: data.tasks,
      docs: data.docs,
      kbs: data.kbs,
      wereadBound: weread.bound,
      wereadOverview: weread.overview,
      voiceRecordings: voiceRecordings.value,
      autoEvolveActive: autoEvolve.activeRun.value,
      autoEvolveRecent: autoEvolve.recentRuns.value,
    }),
  )

  const degradedSources = computed(() =>
    Object.values(sourceErrors.value).filter((msg): msg is string => Boolean(msg)),
  )

  return {
    modalOpen,
    period,
    loading,
    voiceRecordings,
    voiceLoaded,
    sourceErrors,
    degradedSources,
    lastRefreshedAt,
    snapshot,
    openModal,
    closeModal,
    setPeriod,
    refresh,
  }
}
