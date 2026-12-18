export type HomeCopyMode = 'random' | 'custom'

export const MAX_HOME_CUSTOM_COPY_LENGTH = 80

export interface HomeWaoTimeSettings {
  enabled: boolean
  startMinute: number
  endMinute: number
  copyMode: HomeCopyMode
  customCopy: string
}

export const DEFAULT_HOME_WAO_TIME: HomeWaoTimeSettings = {
  enabled: true,
  startMinute: 18 * 60,
  endMinute: 24 * 60,
  copyMode: 'random',
  customCopy: '',
}

export interface WaoTimeOption {
  value: number
  label: string
}

export function formatWaoTimeMinute(minute: number): string {
  const clamped = Math.max(0, Math.min(24 * 60, Math.round(minute)))
  if (clamped === 24 * 60) return '24:00'
  const hour = Math.floor(clamped / 60)
  const min = clamped % 60
  return `${String(hour).padStart(2, '0')}:${String(min).padStart(2, '0')}`
}

export function formatWaoTimeRange(settings: Pick<HomeWaoTimeSettings, 'startMinute' | 'endMinute'>): string {
  return `${formatWaoTimeMinute(settings.startMinute)} – ${formatWaoTimeMinute(settings.endMinute)}`
}

export const WAO_TIME_START_OPTIONS: WaoTimeOption[] = Array.from({ length: 48 }, (_, index) => {
  const value = index * 30
  return { value, label: formatWaoTimeMinute(value) }
})

export const WAO_TIME_END_OPTIONS: WaoTimeOption[] = Array.from({ length: 48 }, (_, index) => {
  const value = (index + 1) * 30
  return { value, label: formatWaoTimeMinute(value) }
})

function validMinute(value: unknown, min: number, max: number): number | null {
  if (typeof value !== 'number' || !Number.isInteger(value)) return null
  if (value < min || value > max) return null
  return value
}

export function normalizeHomeCopyMode(value: unknown): HomeCopyMode {
  return value === 'custom' ? 'custom' : 'random'
}

export function normalizeHomeCustomCopy(value: unknown): string {
  if (typeof value !== 'string') return ''
  return value.trim().slice(0, MAX_HOME_CUSTOM_COPY_LENGTH)
}

export function normalizeHomeWaoTimeSettings(
  input: Partial<HomeWaoTimeSettings> | null | undefined,
): HomeWaoTimeSettings {
  const enabled = typeof input?.enabled === 'boolean' ? input.enabled : DEFAULT_HOME_WAO_TIME.enabled
  const start = validMinute(input?.startMinute, 0, 24 * 60 - 1)
  const end = validMinute(input?.endMinute, 1, 24 * 60)
  const copyMode = normalizeHomeCopyMode(input?.copyMode)
  const customCopy = normalizeHomeCustomCopy(input?.customCopy)
  if (start === null || end === null || start === end) {
    return {
      enabled,
      startMinute: DEFAULT_HOME_WAO_TIME.startMinute,
      endMinute: DEFAULT_HOME_WAO_TIME.endMinute,
      copyMode,
      customCopy,
    }
  }
  return { enabled, startMinute: start, endMinute: end, copyMode, customCopy }
}

export function parseHomeWaoTimeSettings(raw: string): HomeWaoTimeSettings {
  if (!raw) return { ...DEFAULT_HOME_WAO_TIME }
  try {
    const parsed = JSON.parse(raw) as Partial<HomeWaoTimeSettings>
    return normalizeHomeWaoTimeSettings(parsed)
  } catch {
    return { ...DEFAULT_HOME_WAO_TIME }
  }
}

export function isWaoTimeActive(
  settings: Pick<HomeWaoTimeSettings, 'enabled' | 'startMinute' | 'endMinute'>,
  now = new Date(),
): boolean {
  if (!settings.enabled) return false
  const { startMinute, endMinute } = settings
  if (startMinute === endMinute) return false
  const minute = now.getHours() * 60 + now.getMinutes()
  if (startMinute < endMinute) {
    return minute >= startMinute && minute < endMinute
  }
  return minute >= startMinute || minute < endMinute
}
