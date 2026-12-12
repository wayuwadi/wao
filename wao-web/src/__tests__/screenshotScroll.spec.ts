import { describe, expect, it } from 'vitest'
import { findScrollOffset } from '@/utils/screenshot/scrollCapture'

function rows(start: number, fixed = 0) {
  const height = 420
  return Uint8Array.from({ length: 96 * height }, (_, i) => {
    const y = Math.floor(i / 96)
    const x = i % 96
    if (x > 92) return start % 256
    if (y < fixed || y >= height - fixed) return y % 123
    const row = y + start
    return (row % 27) < 9 ? 255 : (row * 89 + x * 13 + row * x) % 197
  })
}

describe('scroll capture alignment', () => {
  it.each([1, 27, 63, 193, 271])('matches a %i px move including repeated blank lines', shift => {
    expect(findScrollOffset(rows(0), rows(shift))).toBe(shift)
  })
  it('keeps sticky bars and the scrollbar from determining the offset', () => {
    expect(findScrollOffset(rows(0, 32), rows(73, 32))).toBe(73)
  })
  it('does not append still frames, reverse movement or disconnected pages', () => {
    expect(findScrollOffset(rows(0), rows(0))).toBe(0)
    expect(findScrollOffset(rows(118), rows(0))).toBeNull()
    expect(findScrollOffset(rows(0), rows(460))).toBeNull()
    expect(findScrollOffset(rows(0), rows(0).slice(96))).toBeNull()
    expect(findScrollOffset(rows(0), new Uint8Array(96 * 420))).toBeNull()
  })
})
