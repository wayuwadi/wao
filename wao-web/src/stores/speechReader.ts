import { computed, getCurrentScope, onScopeDispose, ref, watch } from 'vue'
import { defineStore } from 'pinia'
import { useSessionStore } from '@/stores/session'
import { toast } from '@/composables/toast'
import type { SpeechSegment } from '@/utils/speechSegments'

export type SpeechSourceType = 'weread-notes' | 'kb-doc' | 'note'
export type SpeechRate = 0.8 | 1.0 | 1.25 | 1.5 | 2.0
export type SleepTimerMinutes = 0 | 15 | 30 | 60
export type SpeechStatus = 'idle' | 'playing' | 'paused' | 'unsupported' | 'ended'

export interface SpeechVoiceOption {
  voiceURI: string
  name: string
  lang: string
  localService: boolean
  isChinese: boolean
  isNatural: boolean
}

export interface StartSpeechQueuePayload {
  sourceType: SpeechSourceType
  sourceId: string
  sourceTitle: string
  sourceRoute?: string
  segments: SpeechSegment[]
  startIndex?: number
}

export const SPEECH_RATES: readonly SpeechRate[] = [0.8, 1.0, 1.25, 1.5, 2.0] as const
export const SLEEP_TIMER_OPTIONS: readonly SleepTimerMinutes[] = [0, 15, 30, 60] as const

const RATE_STORAGE_KEY = 'wao-speech-rate-v1'
const VOICE_STORAGE_KEY = 'wao-speech-voice-v1'

const NATURAL_CHINESE_HINTS = [
  'xiaoxiao',
  'yunxi',
  'yunyang',
  'xiaoyi',
  'tingting',
  'ting-ting',
  'meijia',
  'sinji',
  'natural',
  'neural',
  'online',
  'google 普通话',
  'enhanced',
  'premium',
]

function loadSavedRate(): SpeechRate {
  try {
    const raw = Number(localStorage.getItem(RATE_STORAGE_KEY))
    if (SPEECH_RATES.includes(raw as SpeechRate)) return raw as SpeechRate
  } catch {
    /* ignore */
  }
  return 1.0
}

function loadSavedVoiceURI(): string {
  try {
    return localStorage.getItem(VOICE_STORAGE_KEY) || ''
  } catch {
    /* ignore */
  }
  return ''
}

function scoreVoice(voice: SpeechSynthesisVoice): number {
  const lang = (voice.lang || '').toLowerCase()
  const name = (voice.name || '').toLowerCase()
  let score = 0
  if (lang === 'zh-cn' || lang === 'zh_cn') score += 100
  else if (lang.startsWith('zh-hans') || lang.startsWith('zh-sg')) score += 90
  else if (lang.startsWith('zh')) score += 75
  for (const hint of NATURAL_CHINESE_HINTS) {
    if (name.includes(hint)) {
      score += 30
      break
    }
  }
  if (name.includes('microsoft') && name.includes('online')) score += 20
  if (name.includes('siri') || name.includes('tingting')) score += 15
  if (voice.default) score += 5
  return score
}

export function isSpeechSynthesisSupported(): boolean {
  return (
    typeof window !== 'undefined'
    && typeof window.speechSynthesis !== 'undefined'
    && typeof window.speechSynthesis.speak === 'function'
    && typeof window.SpeechSynthesisUtterance === 'function'
  )
}

export function formatSpeechRate(rate: SpeechRate): string {
  return rate === 1 || rate === 2 ? `${rate.toFixed(1)}×` : `${rate}×`
}

export function formatSleepCountdown(seconds: number): string {
  const safe = Math.max(0, Math.ceil(seconds))
  const mins = Math.floor(safe / 60)
  const secs = safe % 60
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`
}

export const useSpeechReaderStore = defineStore('speechReader', () => {
  const session = useSessionStore()

  const active = ref(false)
  const sourceType = ref<SpeechSourceType | null>(null)
  const sourceId = ref('')
  const sourceTitle = ref('')
  const sourceRoute = ref('')
  const segments = ref<SpeechSegment[]>([])
  const currentIndex = ref(0)
  const status = ref<SpeechStatus>('idle')
  const rate = ref<SpeechRate>(loadSavedRate())
  const voices = ref<SpeechVoiceOption[]>([])
  const selectedVoiceURI = ref<string>(loadSavedVoiceURI())
  const sleepTimerMinutes = ref<SleepTimerMinutes>(0)
  const sleepTimerEndsAt = ref<number | null>(null)
  const sleepRemainingSec = ref(0)
  const unsupportedReason = ref('')

  let rawVoices: SpeechSynthesisVoice[] = []
  let utteranceToken = 0
  let sleepTargetAt: number | null = null
  let sleepInterval: ReturnType<typeof setInterval> | null = null
  let sleepDeadlineTimer: ReturnType<typeof setTimeout> | null = null
  let sleepVisibilityListenerAttached = false
  let voicesListenerAttached = false

  const activeSegment = computed<SpeechSegment | null>(() =>
    active.value && segments.value.length > 0 ? segments.value[currentIndex.value] ?? null : null,
  )

  const progressRatio = computed(() => {
    if (!segments.value.length) return 0
    return Math.min(1, Math.max(0, (currentIndex.value + 1) / segments.value.length))
  })

  const canPrev = computed(() => currentIndex.value > 0)
  const canNext = computed(() => currentIndex.value < segments.value.length - 1)
  const isPlaying = computed(() => status.value === 'playing')
  const isUnsupported = computed(() => status.value === 'unsupported')

  const selectedVoiceLabel = computed(() => {
    if (!voices.value.length) return isSpeechSynthesisSupported() ? '系统默认中文语音' : '当前环境不支持语音合成'
    const matched = voices.value.find(v => v.voiceURI === selectedVoiceURI.value) ?? voices.value[0]
    return matched?.name || '系统默认中文语音'
  })

  function isReadingSource(type: SpeechSourceType, id: string): boolean {
    return active.value && sourceType.value === type && sourceId.value === id
  }

  function refreshVoices() {
    if (!isSpeechSynthesisSupported()) {
      rawVoices = []
      voices.value = []
      return
    }
    try {
      const list = window.speechSynthesis.getVoices() || []
      const sorted = [...list].sort((a, b) => scoreVoice(b) - scoreVoice(a))
      rawVoices = sorted
      voices.value = sorted.map(v => {
        const langLower = (v.lang || '').toLowerCase()
        const nameLower = (v.name || '').toLowerCase()
        return {
          voiceURI: v.voiceURI || v.name,
          name: v.name,
          lang: v.lang || 'zh-CN',
          localService: Boolean(v.localService),
          isChinese: langLower.startsWith('zh'),
          isNatural: NATURAL_CHINESE_HINTS.some(h => nameLower.includes(h)),
        }
      })
      if (voices.value.length > 0 && !voices.value.some(v => v.voiceURI === selectedVoiceURI.value)) {
        const preferred = voices.value.find(v => v.isChinese) ?? voices.value[0]
        if (preferred) {
          selectedVoiceURI.value = preferred.voiceURI
        }
      }
      if (!voicesListenerAttached && typeof window.speechSynthesis.addEventListener === 'function') {
        voicesListenerAttached = true
        window.speechSynthesis.addEventListener('voiceschanged', refreshVoices)
      }
    } catch {
      rawVoices = []
      voices.value = []
    }
  }

  function cancelSpeechEngine() {
    utteranceToken += 1
    if (isSpeechSynthesisSupported()) {
      try {
        window.speechSynthesis.cancel()
      } catch {
        /* ignore */
      }
    }
  }

  function isDocumentHidden(): boolean {
    return typeof document !== 'undefined' && document.visibilityState === 'hidden'
  }

  function clearSleepTimerInterval() {
    if (sleepInterval !== null) {
      clearInterval(sleepInterval)
      sleepInterval = null
    }
  }

  function clearSleepDeadlineTimer() {
    if (sleepDeadlineTimer !== null) {
      clearTimeout(sleepDeadlineTimer)
      sleepDeadlineTimer = null
    }
  }

  function detachSleepVisibilityListener() {
    if (sleepVisibilityListenerAttached && typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', handleSleepVisibilityChange)
      sleepVisibilityListenerAttached = false
    }
  }

  function attachSleepVisibilityListener() {
    if (!sleepVisibilityListenerAttached && typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleSleepVisibilityChange)
      sleepVisibilityListenerAttached = true
    }
  }

  function clearSleepTimer() {
    clearSleepTimerInterval()
    clearSleepDeadlineTimer()
    detachSleepVisibilityListener()
    sleepTargetAt = null
    sleepTimerMinutes.value = 0
    sleepTimerEndsAt.value = null
    sleepRemainingSec.value = 0
  }

  function expireSleepTimer() {
    if (sleepTargetAt === null && sleepTimerEndsAt.value === null) return
    clearSleepTimer()
    if (status.value === 'playing') {
      cancelSpeechEngine()
      status.value = 'paused'
    }
    toast('定时关闭已到，朗读已暂停', 'ri-timer-line')
  }

  function scheduleSleepDeadlineTimer(delayMs: number) {
    clearSleepDeadlineTimer()
    sleepDeadlineTimer = setTimeout(() => {
      sleepDeadlineTimer = null
      if (sleepTargetAt === null) return
      const remainingMs = sleepTargetAt - Date.now()
      if (remainingMs > 50) {
        scheduleSleepDeadlineTimer(remainingMs)
        return
      }
      expireSleepTimer()
    }, Math.max(0, delayMs))
  }

  function startSleepUiInterval() {
    if (sleepTargetAt === null || isDocumentHidden() || sleepInterval !== null) return
    sleepInterval = setInterval(tickSleepTimer, 1000)
  }

  function tickSleepTimer() {
    const targetAt = sleepTargetAt ?? sleepTimerEndsAt.value
    if (!targetAt) {
      clearSleepTimer()
      return
    }
    const remaining = Math.ceil((targetAt - Date.now()) / 1000)
    if (remaining <= 0) {
      expireSleepTimer()
      return
    }
    sleepRemainingSec.value = remaining
  }

  function handleSleepVisibilityChange() {
    if (sleepTargetAt === null) {
      detachSleepVisibilityListener()
      clearSleepTimerInterval()
      return
    }
    if (isDocumentHidden()) {
      clearSleepTimerInterval()
      return
    }
    tickSleepTimer()
    if (sleepTargetAt !== null) {
      startSleepUiInterval()
    }
  }

  function speakCurrent() {
    const seg = segments.value[currentIndex.value]
    if (!seg) {
      status.value = 'ended'
      return
    }
    if (!isSpeechSynthesisSupported()) {
      status.value = 'unsupported'
      unsupportedReason.value = '当前环境暂不支持语音朗读，可切换系统浏览器或使用手机微信读书 AI 朗读'
      return
    }

    refreshVoices()
    cancelSpeechEngine()
    const token = utteranceToken
    status.value = 'playing'
    unsupportedReason.value = ''

    try {
      const utterance = new window.SpeechSynthesisUtterance(seg.text)
      utterance.rate = rate.value
      const matchedVoice = rawVoices.find(
        v => (v.voiceURI || v.name) === selectedVoiceURI.value,
      ) ?? rawVoices.find(v => (v.lang || '').toLowerCase().startsWith('zh'))
      if (matchedVoice) {
        utterance.voice = matchedVoice
        utterance.lang = matchedVoice.lang || 'zh-CN'
      } else {
        utterance.lang = 'zh-CN'
      }

      utterance.onend = () => {
        if (token !== utteranceToken || status.value !== 'playing') return
        if (currentIndex.value < segments.value.length - 1) {
          currentIndex.value += 1
          speakCurrent()
        } else {
          status.value = 'ended'
          clearSleepTimer()
        }
      }

      utterance.onerror = (event: SpeechSynthesisErrorEvent) => {
        if (token !== utteranceToken) return
        const err = event?.error
        if (err === 'canceled' || err === 'interrupted') return
        status.value = 'paused'
        toast('语音引擎暂时中断，可点击继续播放', 'ri-volume-mute-line')
      }

      window.speechSynthesis.speak(utterance)
    } catch {
      status.value = 'unsupported'
      unsupportedReason.value = '语音朗读引擎不可用，已静音回退为跟随浏览模式'
    }
  }

  function startQueue(payload: StartSpeechQueuePayload): boolean {
    const cleanSegments = (payload.segments ?? []).filter(s => s && s.text.trim().length > 0)
    if (!cleanSegments.length) {
      toast('当前没有可朗读的文字内容', 'ri-volume-mute-line')
      return false
    }

    sourceType.value = payload.sourceType
    sourceId.value = payload.sourceId
    sourceTitle.value = payload.sourceTitle.trim() || '语音朗读'
    sourceRoute.value = payload.sourceRoute || ''
    segments.value = cleanSegments
    const clampedIndex = Math.max(0, Math.min(payload.startIndex ?? 0, cleanSegments.length - 1))
    currentIndex.value = clampedIndex
    active.value = true

    if (!isSpeechSynthesisSupported()) {
      cancelSpeechEngine()
      status.value = 'unsupported'
      unsupportedReason.value = '当前环境暂不支持语音朗读，已静音回退为句段跟随模式'
      return true
    }

    speakCurrent()
    return true
  }

  function pause() {
    if (status.value !== 'playing') return
    cancelSpeechEngine()
    status.value = 'paused'
  }

  function resume() {
    if (!active.value || !segments.value.length) return
    if (!isSpeechSynthesisSupported()) {
      status.value = 'unsupported'
      unsupportedReason.value = '当前环境暂不支持语音朗读，已静音回退为句段跟随模式'
      return
    }
    if (status.value === 'ended') {
      currentIndex.value = 0
    }
    speakCurrent()
  }

  function togglePlayPause() {
    if (!active.value) return
    if (status.value === 'playing') {
      pause()
    } else if (status.value === 'unsupported') {
      toast(unsupportedReason.value || '当前环境暂不支持语音朗读', 'ri-volume-mute-line')
    } else {
      resume()
    }
  }

  function prev() {
    if (!active.value || currentIndex.value <= 0) return
    currentIndex.value -= 1
    if (status.value === 'playing') {
      speakCurrent()
    } else if (status.value === 'ended') {
      status.value = 'paused'
    }
  }

  function next() {
    if (!active.value || currentIndex.value >= segments.value.length - 1) return
    currentIndex.value += 1
    if (status.value === 'playing') {
      speakCurrent()
    } else if (status.value === 'ended') {
      status.value = 'paused'
    }
  }

  function jumpTo(index: number, autoPlay = false) {
    if (!active.value || !segments.value.length) return
    currentIndex.value = Math.max(0, Math.min(index, segments.value.length - 1))
    if (autoPlay || status.value === 'playing') {
      speakCurrent()
    }
  }

  function setRate(nextRate: SpeechRate) {
    if (!SPEECH_RATES.includes(nextRate)) return
    rate.value = nextRate
    try {
      localStorage.setItem(RATE_STORAGE_KEY, String(nextRate))
    } catch {
      /* ignore */
    }
    if (status.value === 'playing') {
      speakCurrent()
    }
  }

  function cycleRate() {
    const idx = SPEECH_RATES.indexOf(rate.value)
    const nextRate = SPEECH_RATES[(idx + 1) % SPEECH_RATES.length] ?? 1.0
    setRate(nextRate)
  }

  function setVoice(voiceURI: string) {
    selectedVoiceURI.value = voiceURI
    try {
      localStorage.setItem(VOICE_STORAGE_KEY, voiceURI)
    } catch {
      /* ignore */
    }
    if (status.value === 'playing') {
      speakCurrent()
    }
  }

  function setSleepTimer(minutes: SleepTimerMinutes) {
    if (!SLEEP_TIMER_OPTIONS.includes(minutes)) return
    clearSleepTimer()
    if (minutes === 0) {
      return
    }
    const durationMs = minutes * 60 * 1000
    sleepTimerMinutes.value = minutes
    sleepTargetAt = Date.now() + durationMs
    sleepTimerEndsAt.value = sleepTargetAt
    sleepRemainingSec.value = minutes * 60
    scheduleSleepDeadlineTimer(durationMs)
    attachSleepVisibilityListener()
    startSleepUiInterval()
  }

  function stop() {
    cancelSpeechEngine()
    clearSleepTimer()
    active.value = false
    sourceType.value = null
    sourceId.value = ''
    sourceTitle.value = ''
    sourceRoute.value = ''
    segments.value = []
    currentIndex.value = 0
    status.value = 'idle'
    unsupportedReason.value = ''
  }

  watch(
    () => session.readOwner,
    () => {
      if (active.value) stop()
      else if (sleepTargetAt !== null) clearSleepTimer()
    },
    { flush: 'sync' },
  )

  if (getCurrentScope()) {
    onScopeDispose(clearSleepTimer)
  }

  return {
    active,
    sourceType,
    sourceId,
    sourceTitle,
    sourceRoute,
    segments,
    currentIndex,
    status,
    rate,
    voices,
    selectedVoiceURI,
    selectedVoiceLabel,
    sleepTimerMinutes,
    sleepTimerEndsAt,
    sleepRemainingSec,
    unsupportedReason,
    activeSegment,
    progressRatio,
    canPrev,
    canNext,
    isPlaying,
    isUnsupported,
    isReadingSource,
    refreshVoices,
    startQueue,
    pause,
    resume,
    togglePlayPause,
    prev,
    next,
    jumpTo,
    setRate,
    cycleRate,
    setVoice,
    setSleepTimer,
    stop,
  }
})
