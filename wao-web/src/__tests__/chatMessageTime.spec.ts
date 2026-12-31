import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  createChatMessageTimeFormatter,
  formatChatDateTime,
  formatChatLocalIso,
  localDayBoundsForIso,
} from '@/utils/chatMessageTime'

describe('chatMessageTime 8h 时区防回归', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('formatChatLocalIso 输出本地无 Z ISO，与服务端 LocalDateTime 同口径', () => {
    const sample = new Date(2026, 11, 31, 15, 59, 8, 42)
    const iso = formatChatLocalIso(sample)
    expect(iso).toBe('2026-12-31T15:59:08.042')
    expect(iso.endsWith('Z')).toBe(false)
  })

  it('固定系统时间 2026-12-31T15:59:00+08:00 时，三种 ISO 口径输出一致本地 HH:mm 且不出现 07:59', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-31T15:59:00+08:00'))

    const now = new Date()
    const localIso = formatChatLocalIso(now)
    const utcIso = now.toISOString()
    const offsetIso = '2026-12-31T15:59:00.000+08:00'

    const pad2 = (n: number) => (n < 10 ? `0${n}` : String(n))
    const expectedHhmm = `${pad2(now.getHours())}:${pad2(now.getMinutes())}`
    const dayIso = `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`
    const bounds = localDayBoundsForIso(dayIso)

    const formatter = createChatMessageTimeFormatter()
    expect(formatter.format(localIso, bounds)).toBe(expectedHhmm)
    expect(formatter.format(utcIso, bounds)).toBe(expectedHhmm)
    expect(formatter.format(offsetIso, bounds)).toBe(expectedHhmm)

    // 东八区环境下严格断言为 15:59，绝不退化为 07:59
    if (now.getTimezoneOffset() === -480) {
      expect(expectedHhmm).toBe('15:59')
      expect(formatter.format(localIso, bounds)).not.toBe('07:59')
      expect(formatter.format(utcIso, bounds)).not.toBe('07:59')
      expect(formatter.format('2026-12-31T15:58:00.123456', bounds)).toBe('15:58')
    }
  })

  it('formatChatDateTime 统一按本地时区格式化，消灭历史面板裸 slice 偏移', () => {
    const sample = new Date('2026-12-31T15:59:00+08:00')
    const pad2 = (n: number) => (n < 10 ? `0${n}` : String(n))
    const expected = `${sample.getFullYear()}-${pad2(sample.getMonth() + 1)}-${pad2(sample.getDate())} ${pad2(sample.getHours())}:${pad2(sample.getMinutes())}`

    expect(formatChatDateTime(formatChatLocalIso(sample))).toBe(expected)
    expect(formatChatDateTime(sample.toISOString())).toBe(expected)
    expect(formatChatDateTime('2026-12-31T15:59:00+08:00')).toBe(expected)
  })
})
