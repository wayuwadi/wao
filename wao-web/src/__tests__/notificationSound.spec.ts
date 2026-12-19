import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import {
  DEFAULT_NOTIFICATION_SOUND,
  DEFAULT_NOTIFICATION_VOLUME,
  NOTIFICATION_SOUND_STORAGE_KEY,
  normalizeNotificationSoundId,
  normalizeNotificationVolume,
  playNotificationSound,
  readNotificationSoundPreference,
  refreshNotificationSoundPreference,
  resetNotificationAudioContextForTest,
  saveNotificationSoundPreference,
} from '@/utils/notificationSound'
import NotificationSoundPreference from '@/components/settings/NotificationSoundPreference.vue'
import { searchSettings, settingsDestination } from '@/utils/settingsNavigation'

function installMockAudioContext() {
  const start = vi.fn()
  const stop = vi.fn()
  const connect = vi.fn()
  const disconnect = vi.fn()
  const setValueAtTime = vi.fn()
  const linearRampToValueAtTime = vi.fn()
  const exponentialRampToValueAtTime = vi.fn()
  const resume = vi.fn().mockResolvedValue(undefined)

  class FakeAudioContext {
    state = 'running'
    currentTime = 1
    destination = {}
    resume = resume
    createOscillator() {
      return {
        type: 'sine',
        frequency: { setValueAtTime, exponentialRampToValueAtTime },
        connect,
        disconnect,
        start,
        stop,
        onended: null as null | (() => void),
      }
    }
    createGain() {
      return {
        gain: { setValueAtTime, linearRampToValueAtTime, exponentialRampToValueAtTime },
        connect,
        disconnect,
      }
    }
  }

  vi.stubGlobal('AudioContext', FakeAudioContext)
  return { start, stop, setValueAtTime, resume }
}

describe('notificationSound', () => {
  beforeEach(() => {
    localStorage.clear()
    delete window.waoDesktop
    resetNotificationAudioContextForTest()
    refreshNotificationSoundPreference()
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    delete window.waoDesktop
    resetNotificationAudioContextForTest()
  })

  it('defaults to bloop at 100% volume and falls back safely on invalid storage', () => {
    expect(readNotificationSoundPreference()).toEqual({
      sound: DEFAULT_NOTIFICATION_SOUND,
      volume: DEFAULT_NOTIFICATION_VOLUME,
    })
    expect(DEFAULT_NOTIFICATION_SOUND).toBe('bloop')
    expect(DEFAULT_NOTIFICATION_VOLUME).toBe(100)

    localStorage.setItem(NOTIFICATION_SOUND_STORAGE_KEY, '{broken-json')
    expect(readNotificationSoundPreference()).toEqual({ sound: 'bloop', volume: 100 })

    localStorage.setItem(NOTIFICATION_SOUND_STORAGE_KEY, JSON.stringify({ sound: 'nonexistent', volume: 'oops' }))
    expect(readNotificationSoundPreference()).toEqual({ sound: 'bloop', volume: 100 })
  })

  it('normalizes sound ids and clamps volume boundaries', () => {
    expect(normalizeNotificationSoundId('  Glass ')).toBe('glass')
    expect(normalizeNotificationSoundId('NONE')).toBe('none')
    expect(normalizeNotificationSoundId('unknown')).toBe('bloop')

    expect(normalizeNotificationVolume(-25)).toBe(0)
    expect(normalizeNotificationVolume(0)).toBe(0)
    expect(normalizeNotificationVolume(42.6)).toBe(43)
    expect(normalizeNotificationVolume(180)).toBe(100)
    expect(normalizeNotificationVolume(Number.NaN)).toBe(100)
  })

  it('persists preferences and syncs to Mac desktop host', () => {
    const syncNotificationSoundPreference = vi.fn().mockResolvedValue(undefined)
    window.waoDesktop = {
      syncNotificationSoundPreference,
    } as unknown as Window['waoDesktop']

    const saved = saveNotificationSoundPreference({ sound: 'ping', volume: 65 })
    expect(saved).toEqual({ sound: 'ping', volume: 65 })
    expect(JSON.parse(localStorage.getItem(NOTIFICATION_SOUND_STORAGE_KEY) ?? '{}')).toEqual({
      sound: 'ping',
      volume: 65,
    })
    expect(syncNotificationSoundPreference).toHaveBeenCalledWith('ping', 0.65)
  })

  it('prefers native desktop playback and respects mute / zero volume', async () => {
    const playNative = vi.fn().mockResolvedValue(undefined)
    window.waoDesktop = {
      playNotificationSound: playNative,
    } as unknown as Window['waoDesktop']

    expect(await playNotificationSound()).toBe(true)
    expect(playNative).toHaveBeenCalledWith('bloop', 1)

    saveNotificationSoundPreference({ sound: 'pop', volume: 40 })
    expect(await playNotificationSound()).toBe(true)
    expect(playNative).toHaveBeenLastCalledWith('pop', 0.4)

    saveNotificationSoundPreference({ sound: 'none', volume: 80 })
    expect(await playNotificationSound()).toBe(false)
    expect(playNative).toHaveBeenCalledTimes(2)

    saveNotificationSoundPreference({ sound: 'bloop', volume: 0 })
    expect(await playNotificationSound()).toBe(false)
    expect(playNative).toHaveBeenCalledTimes(2)
  })

  it('falls back to Web Audio synthesis when desktop host is absent', async () => {
    const audio = installMockAudioContext()
    saveNotificationSoundPreference({ sound: 'bloop', volume: 75 })

    expect(await playNotificationSound()).toBe(true)
    expect(audio.start).toHaveBeenCalled()
    expect(audio.setValueAtTime).toHaveBeenCalledWith(0.75, 1)
  })

  it('renders NotificationSoundPreference with Bloop default, preview, and volume slider', async () => {
    const playNative = vi.fn().mockResolvedValue(undefined)
    const syncNative = vi.fn().mockResolvedValue(undefined)
    window.waoDesktop = {
      playNotificationSound: playNative,
      syncNotificationSoundPreference: syncNative,
    } as unknown as Window['waoDesktop']

    const wrapper = mount(NotificationSoundPreference, {
      attachTo: document.body,
    })

    expect(wrapper.text()).toContain('通知声音')
    expect(wrapper.text()).toContain('布洛普')
    expect(wrapper.text()).toContain('100%')

    // Click preview button
    await wrapper.find('.sound-preview-btn').trigger('click')
    expect(playNative).toHaveBeenCalledWith('bloop', 1)

    // Drag slider (input) updates value without spamming playback; release (change) previews
    const slider = wrapper.find<HTMLInputElement>('#notification-sound-volume')
    await slider.setValue('60')
    expect(wrapper.text()).toContain('60%')
    expect(playNative).toHaveBeenCalledTimes(2)
    expect(playNative).toHaveBeenLastCalledWith('bloop', 0.6)

    // Switch sound via WaoSelect -> saves and previews
    await wrapper.find('#notification-sound-select').trigger('click')
    const options = Array.from(document.body.querySelectorAll<HTMLButtonElement>('[role="option"]'))
    const glassOption = options.find((el) => el.textContent?.includes('玻璃 (Glass)'))
    expect(glassOption).toBeTruthy()
    glassOption!.click()
    await wrapper.vm.$nextTick()

    expect(syncNative).toHaveBeenLastCalledWith('glass', 0.6)
    expect(playNative).toHaveBeenLastCalledWith('glass', 0.6)

    // Switch to mute -> disables slider & preview button and does not play
    await wrapper.find('#notification-sound-select').trigger('click')
    const muteOption = Array.from(document.body.querySelectorAll<HTMLButtonElement>('[role="option"]')).find(
      (el) => el.textContent?.includes('静音'),
    )
    expect(muteOption).toBeTruthy()
    const callsBeforeMute = playNative.mock.calls.length
    muteOption!.click()
    await wrapper.vm.$nextTick()

    expect(playNative).toHaveBeenCalledTimes(callsBeforeMute)
    expect(slider.element.disabled).toBe(true)
    expect((wrapper.find('.sound-preview-btn').element as HTMLButtonElement).disabled).toBe(true)

    wrapper.unmount()
  })

  it('indexes notification sound in settings search under common section', () => {
    const results = searchSettings('布洛普')
    expect(results.some((entry) => entry.id === 'notification-sound')).toBe(true)
    expect(settingsDestination('notification-sound')).toEqual({
      tab: 'common',
      target: 'notification-sound',
    })
  })
})
