import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import type { AuthSession } from '@/api/auth'
import * as im from '@/api/conversations'
import { clearToasts } from '@/composables/toast'
import { useSessionStore } from '@/stores/session'
import { useWaterReminder } from '@/stores/waterReminder'
import { readyReminderCooldownMs, useReadyStatus } from '@/stores/readyStatus'
import { meditateReminderCooldownMs, useMeditateStatus } from '@/stores/meditateStatus'
import { useSpeechReaderStore } from '@/stores/speechReader'

function makeDirectRoom(id: string): im.Room {
  return {
    id,
    title: `好友-${id}`,
    direct: true,
    ownerId: 'peer-1',
    joinedSeq: 0,
    readSeq: 0,
    lastSeq: 1,
    updatedAt: '2026-12-31T12:00:00Z',
    unread: 0,
    muted: false,
    pinned: false,
    preview: null,
  }
}

function setDocumentVisibility(state: 'visible' | 'hidden') {
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    get: () => state,
  })
  document.dispatchEvent(new Event('visibilitychange'))
}

function installMockSpeechSynthesis() {
  const cancel = vi.fn()
  const speak = vi.fn()
  const getVoices = vi.fn(() => [])
  const addEventListener = vi.fn()

  class FakeUtterance {
    text: string
    lang = ''
    rate = 1
    voice: SpeechSynthesisVoice | null = null
    onend: (() => void) | null = null
    onerror: ((e: { error: string }) => void) | null = null
    constructor(text: string) {
      this.text = text
    }
  }

  Object.defineProperty(window, 'speechSynthesis', {
    configurable: true,
    writable: true,
    value: { speak, cancel, getVoices, addEventListener },
  })
  Object.defineProperty(window, 'SpeechSynthesisUtterance', {
    configurable: true,
    writable: true,
    value: FakeUtterance,
  })

  return { speak, cancel }
}

describe('E76 Store 定时器句柄去重清理与睡眠定时零 1Hz 后台空转', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-31T20:00:00+08:00'))
    clearToasts()
    setDocumentVisibility('visible')
    setActivePinia(createPinia())
    const session = useSessionStore()
    session.account = {
      accountId: 'acc-1',
      member: { id: 'me-1', name: '林晓' },
    } as AuthSession
    vi.spyOn(im, 'send').mockResolvedValue(2)
  })

  afterEach(() => {
    clearToasts()
    setDocumentVisibility('visible')
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('waterReminder 重置/重触发时准确取消旧 setTimeout，杜绝幽灵回调并隔离多房间', () => {
    const clearTimeoutSpy = vi.spyOn(globalThis, 'clearTimeout')
    const session = useSessionStore()
    const store = useWaterReminder()
    const roomA = makeDirectRoom('room-water-a')
    const roomB = makeDirectRoom('room-water-b')

    store.remindWater(roomA)
    store.remindWater(roomB)
    expect(store.waterReminderStatus(roomA)).toBeTruthy()
    expect(store.waterReminderStatus(roomB)).toBeTruthy()

    // 切账号重置：应立即取消两个挂起的旧定时器
    vi.advanceTimersByTime(4_000)
    const beforeResetClears = clearTimeoutSpy.mock.calls.length
    session.account = {
      accountId: 'acc-2',
      member: { id: 'me-2', name: '林晓二号' },
    } as AuthSession
    expect(clearTimeoutSpy.mock.calls.length - beforeResetClears).toBeGreaterThanOrEqual(2)
    expect(store.waterReminderStatus(roomA)).toBe('')
    expect(store.waterReminderStatus(roomB)).toBe('')

    // 立即再次触发 roomA：旧定时器在 6s 后（t=10s）不应误清空本次状态，仅新定时器在 t=14s 生效
    store.remindWater(roomA)
    expect(store.waterReminderStatus(roomA)).toBeTruthy()

    vi.advanceTimersByTime(6_500)
    expect(store.waterReminderStatus(roomA)).toBeTruthy()

    vi.advanceTimersByTime(3_500)
    expect(store.waterReminderStatus(roomA)).toBe('')
  })

  it('readyStatus 重置/重触发时准确取消旧 setTimeout，仅最新回调生效', () => {
    const clearTimeoutSpy = vi.spyOn(globalThis, 'clearTimeout')
    const session = useSessionStore()
    const store = useReadyStatus()
    const room = makeDirectRoom('room-ready-1')

    store.remindReady(room, null)
    expect(store.readyReminderStatus(room)).toBeTruthy()

    vi.advanceTimersByTime(3_000)
    const beforeResetClears = clearTimeoutSpy.mock.calls.length
    session.account = {
      accountId: 'acc-2',
      member: { id: 'me-2', name: '星野' },
    } as AuthSession
    expect(clearTimeoutSpy.mock.calls.length - beforeResetClears).toBeGreaterThanOrEqual(1)
    expect(store.readyReminderStatus(room)).toBe('')

    store.remindReady(room, null)
    expect(store.readyReminderStatus(room)).toBeTruthy()

    // 越过旧定时器到期点（剩余 7s），状态仍保持
    vi.advanceTimersByTime(readyReminderCooldownMs - 2_000)
    expect(store.readyReminderStatus(room)).toBeTruthy()

    // 到达新定时器到期点，状态清空
    vi.advanceTimersByTime(2_000)
    expect(store.readyReminderStatus(room)).toBe('')
  })

  it('meditateStatus 重置/重触发时准确取消旧 setTimeout，仅最新回调生效', () => {
    const clearTimeoutSpy = vi.spyOn(globalThis, 'clearTimeout')
    const session = useSessionStore()
    const store = useMeditateStatus()
    const room = makeDirectRoom('room-meditate-1')

    store.remindMeditate(room, null)
    expect(store.meditateReminderStatus(room)).toBeTruthy()

    vi.advanceTimersByTime(3_000)
    const beforeResetClears = clearTimeoutSpy.mock.calls.length
    session.account = {
      accountId: 'acc-2',
      member: { id: 'me-2', name: '星野' },
    } as AuthSession
    expect(clearTimeoutSpy.mock.calls.length - beforeResetClears).toBeGreaterThanOrEqual(1)
    expect(store.meditateReminderStatus(room)).toBe('')

    store.remindMeditate(room, null)
    expect(store.meditateReminderStatus(room)).toBeTruthy()

    vi.advanceTimersByTime(meditateReminderCooldownMs - 2_000)
    expect(store.meditateReminderStatus(room)).toBeTruthy()

    vi.advanceTimersByTime(2_000)
    expect(store.meditateReminderStatus(room)).toBe('')
  })

  it('speechReader 在 hidden 态暂停 1Hz interval（0 触发），切回 visible 立刻校正剩余秒数并恢复', () => {
    const setIntervalSpy = vi.spyOn(globalThis, 'setInterval')
    const clearIntervalSpy = vi.spyOn(globalThis, 'clearInterval')
    installMockSpeechSynthesis()

    const speech = useSpeechReaderStore()
    speech.startQueue({
      sourceType: 'note',
      sourceId: 'note-1',
      sourceTitle: '测试笔记',
      segments: [{ id: 's1', text: '第一段测试朗读内容。', label: '正文' }],
    })
    expect(speech.status).toBe('playing')

    speech.setSleepTimer(15)
    expect(speech.sleepRemainingSec).toBe(900)
    expect(setIntervalSpy).toHaveBeenCalledTimes(1)

    // 前台 3 秒正常 1Hz 递减
    vi.advanceTimersByTime(3_000)
    expect(speech.sleepRemainingSec).toBe(897)

    // 切后台：1Hz interval 立即停止
    setDocumentVisibility('hidden')
    expect(clearIntervalSpy).toHaveBeenCalledTimes(1)

    // 后台推进 5 分钟（300s）：无 1Hz tick 触发，sleepRemainingSec 不在后台每秒刷新
    vi.advanceTimersByTime(300_000)
    expect(speech.sleepRemainingSec).toBe(897)
    expect(speech.status).toBe('playing')
    expect(setIntervalSpy).toHaveBeenCalledTimes(1)

    // 切回前台：按墙钟 sleepTargetAt - Date.now() 立刻校正为 597s，并恢复 1Hz 刷新
    setDocumentVisibility('visible')
    expect(speech.sleepRemainingSec).toBe(597)
    expect(setIntervalSpy).toHaveBeenCalledTimes(2)

    vi.advanceTimersByTime(2_000)
    expect(speech.sleepRemainingSec).toBe(595)

    speech.stop()
  })

  it('speechReader 在 hidden 态下后台 0Hz 空转，但墙钟到期 setTimeout 仍 100% 准时停播并清理监听', () => {
    const addListenerSpy = vi.spyOn(document, 'addEventListener')
    const removeListenerSpy = vi.spyOn(document, 'removeEventListener')
    const mockSpeech = installMockSpeechSynthesis()

    const speech = useSpeechReaderStore()
    speech.startQueue({
      sourceType: 'note',
      sourceId: 'note-2',
      sourceTitle: '后台准时停播测试',
      segments: [{ id: 's1', text: '后台标签页播放中。', label: '正文' }],
    })
    expect(speech.status).toBe('playing')

    speech.setSleepTimer(15)
    expect(addListenerSpy).toHaveBeenCalledWith('visibilitychange', expect.any(Function))

    // 立刻切入后台
    setDocumentVisibility('hidden')
    const cancelCountBefore = mockSpeech.cancel.mock.calls.length

    // 推进至 14 分 59 秒：仍在播放，且无 1Hz 更新
    vi.advanceTimersByTime(15 * 60_000 - 1_000)
    expect(speech.status).toBe('playing')
    expect(speech.sleepRemainingSec).toBe(900)

    // 再推进 1 秒到达 15:00 墙钟点：单次 sleepDeadlineTimer 准时停播并彻底清理
    vi.advanceTimersByTime(1_000)
    expect(speech.status).toBe('paused')
    expect(speech.sleepTimerMinutes).toBe(0)
    expect(speech.sleepTimerEndsAt).toBeNull()
    expect(speech.sleepRemainingSec).toBe(0)
    expect(mockSpeech.cancel.mock.calls.length).toBeGreaterThan(cancelCountBefore)
    expect(removeListenerSpy).toHaveBeenCalledWith('visibilitychange', expect.any(Function))
  })

  it('speechReader 重设或取消睡眠定时、stop 时彻底清理 interval、deadlineTimer 与 visibilitychange 监听', () => {
    const clearTimeoutSpy = vi.spyOn(globalThis, 'clearTimeout')
    const clearIntervalSpy = vi.spyOn(globalThis, 'clearInterval')
    const removeListenerSpy = vi.spyOn(document, 'removeEventListener')
    installMockSpeechSynthesis()

    const speech = useSpeechReaderStore()
    speech.startQueue({
      sourceType: 'note',
      sourceId: 'note-3',
      sourceTitle: '清理测试',
      segments: [{ id: 's1', text: '测试取消与重设。', label: '正文' }],
    })

    // 设 15 分钟后再改为 30 分钟：旧 15 分钟 deadlineTimer 必须被清除
    speech.setSleepTimer(15)
    const clearsBeforeReset = clearTimeoutSpy.mock.calls.length
    speech.setSleepTimer(30)
    expect(clearTimeoutSpy.mock.calls.length).toBeGreaterThan(clearsBeforeReset)

    // 切后台推进 16 分钟：超过旧的 15 分钟点但仍在播放（证明旧 deadlineTimer 已取消）
    setDocumentVisibility('hidden')
    vi.advanceTimersByTime(16 * 60_000)
    expect(speech.status).toBe('playing')

    // 取消睡眠定时：清理 deadlineTimer、interval 与 visibilitychange 监听
    const removeCountBeforeCancel = removeListenerSpy.mock.calls.length
    const clearTimeoutBeforeCancel = clearTimeoutSpy.mock.calls.length
    speech.setSleepTimer(0)
    expect(clearTimeoutSpy.mock.calls.length).toBeGreaterThan(clearTimeoutBeforeCancel)
    expect(removeListenerSpy.mock.calls.length).toBeGreaterThan(removeCountBeforeCancel)
    expect(speech.sleepTimerMinutes).toBe(0)
    expect(speech.sleepRemainingSec).toBe(0)

    // 再推进 30 分钟也不会触发停播
    vi.advanceTimersByTime(30 * 60_000)
    expect(speech.status).toBe('playing')

    // 重新开启并在前台 stop()，验证 interval + deadline + listener 全清
    setDocumentVisibility('visible')
    speech.setSleepTimer(15)
    const intervalsClearedBeforeStop = clearIntervalSpy.mock.calls.length
    const timeoutsClearedBeforeStop = clearTimeoutSpy.mock.calls.length
    const removesBeforeStop = removeListenerSpy.mock.calls.length
    speech.stop()
    expect(clearIntervalSpy.mock.calls.length).toBeGreaterThan(intervalsClearedBeforeStop)
    expect(clearTimeoutSpy.mock.calls.length).toBeGreaterThan(timeoutsClearedBeforeStop)
    expect(removeListenerSpy.mock.calls.length).toBeGreaterThan(removesBeforeStop)
  })
})
