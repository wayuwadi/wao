import { computed, ref } from 'vue'
import { desktopHost } from './desktopHost'

export type NotificationSoundId = 'bloop' | 'glass' | 'pop' | 'ping' | 'tink' | 'none'

export interface NotificationSoundPreference {
  sound: NotificationSoundId
  /** Integer percentage in [0, 100]. */
  volume: number
}

export interface NotificationSoundOption {
  value: NotificationSoundId
  label: string
  description: string
  icon: string
}

export const NOTIFICATION_SOUND_STORAGE_KEY = 'wao.notificationSound.v1'
export const DEFAULT_NOTIFICATION_SOUND: NotificationSoundId = 'bloop'
export const DEFAULT_NOTIFICATION_VOLUME = 100

export const NOTIFICATION_SOUND_OPTIONS: readonly NotificationSoundOption[] = [
  { value: 'bloop', label: '布洛普', description: 'WAO 默认 · 圆润水滴提示音', icon: 'ri-pulse-line' },
  { value: 'glass', label: '玻璃 (Glass)', description: '清澈晶莹的系统提示音', icon: 'ri-pulse-line' },
  { value: 'pop', label: '啵 (Pop)', description: '轻快短促的气泡提示音', icon: 'ri-pulse-line' },
  { value: 'ping', label: '叮咚 (Ping)', description: '明亮通透的回响提示音', icon: 'ri-pulse-line' },
  { value: 'tink', label: '叮当 (Tink)', description: '轻柔清脆的敲击提示音', icon: 'ri-pulse-line' },
  { value: 'none', label: '静音', description: '仅显示通知，不播放提示音', icon: 'ri-volume-mute-line' },
] as const

const VALID_SOUND_IDS = new Set<string>(NOTIFICATION_SOUND_OPTIONS.map((item) => item.value))

export function normalizeNotificationSoundId(raw: unknown): NotificationSoundId {
  if (typeof raw === 'string') {
    const lower = raw.trim().toLowerCase()
    if (VALID_SOUND_IDS.has(lower)) return lower as NotificationSoundId
  }
  return DEFAULT_NOTIFICATION_SOUND
}

export function normalizeNotificationVolume(raw: unknown): number {
  const num = typeof raw === 'number' ? raw : typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : Number.NaN
  if (!Number.isFinite(num)) return DEFAULT_NOTIFICATION_VOLUME
  return Math.max(0, Math.min(100, Math.round(num)))
}

export function readNotificationSoundPreference(): NotificationSoundPreference {
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(NOTIFICATION_SOUND_STORAGE_KEY) : null
    if (!raw) {
      return { sound: DEFAULT_NOTIFICATION_SOUND, volume: DEFAULT_NOTIFICATION_VOLUME }
    }
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object') {
      return { sound: DEFAULT_NOTIFICATION_SOUND, volume: DEFAULT_NOTIFICATION_VOLUME }
    }
    const record = parsed as Record<string, unknown>
    return {
      sound: normalizeNotificationSoundId(record.sound),
      volume: normalizeNotificationVolume(record.volume),
    }
  } catch {
    return { sound: DEFAULT_NOTIFICATION_SOUND, volume: DEFAULT_NOTIFICATION_VOLUME }
  }
}

const state = ref<NotificationSoundPreference>(readNotificationSoundPreference())

export function refreshNotificationSoundPreference(): NotificationSoundPreference {
  const next = readNotificationSoundPreference()
  state.value = next
  return next
}

export function syncNotificationSoundToHost(pref: NotificationSoundPreference = state.value): void {
  const sync = desktopHost()?.syncNotificationSoundPreference
  if (!sync) return
  void sync(pref.sound, pref.volume / 100).catch(() => {})
}

export function saveNotificationSoundPreference(
  patch: Partial<NotificationSoundPreference>,
): NotificationSoundPreference {
  const current = readNotificationSoundPreference()
  const next: NotificationSoundPreference = {
    sound: patch.sound !== undefined ? normalizeNotificationSoundId(patch.sound) : current.sound,
    volume: patch.volume !== undefined ? normalizeNotificationVolume(patch.volume) : current.volume,
  }
  state.value = next
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(NOTIFICATION_SOUND_STORAGE_KEY, JSON.stringify(next))
    }
  } catch {
    /* Ignore private-mode storage failures; in-memory & native preference still apply. */
  }
  syncNotificationSoundToHost(next)
  return next
}

let sharedAudioContext: AudioContext | undefined

function getAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null
  const Ctor = window.AudioContext
  if (typeof Ctor !== 'function') return null
  sharedAudioContext ??= new Ctor()
  return sharedAudioContext
}

export function resetNotificationAudioContextForTest(): void {
  sharedAudioContext = undefined
}

async function playWebAudioSound(sound: Exclude<NotificationSoundId, 'none'>, gainLevel: number): Promise<boolean> {
  const ctx = getAudioContext()
  if (!ctx) return false
  try {
    if (ctx.state === 'suspended') {
      await ctx.resume()
    }
    const now = ctx.currentTime
    const masterGain = ctx.createGain()
    masterGain.gain.setValueAtTime(Math.max(0.0001, Math.min(1, gainLevel)), now)
    masterGain.connect(ctx.destination)

    const spawnTone = (config: {
      startFreq: number
      endFreq?: number
      glideEnd?: number
      attack: number
      duration: number
      amplitude: number
      delay?: number
      type?: OscillatorType
    }) => {
      const start = now + (config.delay ?? 0)
      const osc = ctx.createOscillator()
      const gain = ctx.createGain()
      osc.type = config.type ?? 'sine'
      osc.frequency.setValueAtTime(config.startFreq, start)
      if (config.endFreq !== undefined) {
        osc.frequency.exponentialRampToValueAtTime(config.endFreq, start + (config.glideEnd ?? config.duration * 0.6))
      }
      gain.gain.setValueAtTime(0.0001, start)
      gain.gain.linearRampToValueAtTime(config.amplitude, start + config.attack)
      gain.gain.exponentialRampToValueAtTime(0.0001, start + config.duration)
      osc.connect(gain)
      gain.connect(masterGain)
      osc.onended = () => {
        osc.disconnect()
        gain.disconnect()
      }
      osc.start(start)
      osc.stop(start + config.duration + 0.02)
    }

    switch (sound) {
      case 'bloop':
        // Warm water-droplet upward glide (~380Hz -> ~770Hz) with soft 2nd harmonic
        spawnTone({ startFreq: 380, endFreq: 770, glideEnd: 0.115, attack: 0.01, duration: 0.22, amplitude: 0.24 })
        spawnTone({ startFreq: 760, endFreq: 1540, glideEnd: 0.095, attack: 0.01, duration: 0.12, amplitude: 0.045 })
        break
      case 'glass':
        spawnTone({ startFreq: 1046.5, attack: 0.006, duration: 0.3, amplitude: 0.18 })
        spawnTone({ startFreq: 2093, attack: 0.006, duration: 0.2, amplitude: 0.06 })
        spawnTone({ startFreq: 3136, attack: 0.005, duration: 0.12, amplitude: 0.025 })
        break
      case 'pop':
        spawnTone({ startFreq: 260, endFreq: 620, glideEnd: 0.055, attack: 0.006, duration: 0.095, amplitude: 0.24 })
        break
      case 'ping':
        spawnTone({ startFreq: 880, attack: 0.006, duration: 0.26, amplitude: 0.2 })
        spawnTone({ startFreq: 1760, attack: 0.006, duration: 0.16, amplitude: 0.05 })
        break
      case 'tink':
        spawnTone({ startFreq: 1568, attack: 0.004, duration: 0.11, amplitude: 0.16 })
        spawnTone({ startFreq: 2349, attack: 0.004, duration: 0.08, amplitude: 0.05 })
        break
    }
    return true
  } catch {
    return false
  }
}

export async function playNotificationSound(
  override?: Partial<NotificationSoundPreference>,
): Promise<boolean> {
  const current = readNotificationSoundPreference()
  const sound = override?.sound !== undefined ? normalizeNotificationSoundId(override.sound) : current.sound
  const volume = override?.volume !== undefined ? normalizeNotificationVolume(override.volume) : current.volume

  if (sound === 'none' || volume <= 0) {
    return false
  }

  const gain = volume / 100
  const nativePlay = desktopHost()?.playNotificationSound
  if (nativePlay) {
    try {
      await nativePlay(sound, gain)
      return true
    } catch {
      /* Fall back to Web Audio if native playback is unavailable. */
    }
  }

  return playWebAudioSound(sound, gain)
}

export function useNotificationSound() {
  const sound = computed(() => state.value.sound)
  const volume = computed(() => state.value.volume)
  const isMuted = computed(() => state.value.sound === 'none' || state.value.volume <= 0)

  function setSound(nextSound: NotificationSoundId, preview = true) {
    const saved = saveNotificationSoundPreference({ sound: nextSound })
    if (preview && saved.sound !== 'none' && saved.volume > 0) {
      void playNotificationSound(saved)
    }
  }

  function setVolume(nextVolume: number, preview = false) {
    const saved = saveNotificationSoundPreference({ volume: nextVolume })
    if (preview && saved.sound !== 'none' && saved.volume > 0) {
      void playNotificationSound(saved)
    }
  }

  function preview() {
    void playNotificationSound(state.value)
  }

  return {
    sound,
    volume,
    isMuted,
    options: NOTIFICATION_SOUND_OPTIONS,
    setSound,
    setVolume,
    preview,
  }
}
