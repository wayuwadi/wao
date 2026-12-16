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

function list(start: number, numbered = true) {
  return Uint8Array.from({ length: 96 * 480 }, (_, i) => {
    const y = start + Math.floor(i / 96)
    const row = Math.floor(y / 32)
    const line = (y + 32) % 32
    const x = i % 96
    if (line > 19) return 255
    if (numbered && x === 9 && line === 8) return row + 40
    return (line * 7 + x) % 200
  })
}

it.each([12, 32, 44, 76])('preserves a single distinguishing pixel per 32px row after %i px', shift => {
  expect(findScrollOffset(list(0), list(shift))).toBe(shift)
})
it('rejects reverse, ambiguous repeated rows and scrolls without enough overlap', () => {
  expect(findScrollOffset(list(0), list(-12))).toBeNull()
  expect(findScrollOffset(list(0, false), list(12, false))).toBeNull()
  expect(findScrollOffset(list(0), list(410))).toBeNull()
})

it('checks full RGB rows despite small frame-to-frame dithering', () => {
  function image(start: number, jitter: number) {
    return Uint32Array.from(list(start), (value, i) => {
      const n = i % 96 === 9 && (Math.floor(i / 96) + start + 32) % 32 === 8 ? value * 11 % 190 : value
      return 0xff000000 | (n << 16) | (n << 8) | (n ^ (i % 2 ? jitter : 0))
    })
  }
  for (const jump of [12, 32, 44, 76]) expect(findScrollOffset(image(0, 0), image(jump, 3))).toBe(jump)
  expect(findScrollOffset(image(0, 0), image(-12, 3))).toBeNull()
  expect(findScrollOffset(image(0, 0), image(0, 3))).toBe(0)
})

it('跳过用户指定的动态侧栏后匹配实际内容', () => {
  const a=rows(0), b=rows(67)
  for(let i=0;i<b.length;i++) if(i%96>=80) b[i]=i%255
  expect(findScrollOffset(a,b)).toBeNull()
  expect(findScrollOffset(a,b,96,{right:20,top:0,bottom:0})).toBe(67)
})

it.each([63, 180, 343])('首滚 %i px 时允许滚动条、悬停变色与固定表头共存', shift => {
  const width = 960
  function page(start: number) {
    return Uint32Array.from({ length: width * 640 }, (_, i) => {
      const y = Math.floor(i / width), x = i % width
      if (y < 80 || y >= 600) return 0xfff8f8f8
      if (start && x >= width - 24 && x < width - 12 && y < 250) return 0xff999999
      const line = y + start
      if (line % 36 < 20 && x > 40 && x < 330 && (x * 31 + line * 17) % 7 < 3)
        return 0xff000000 | ((x * line * 313) & 0x7f7f7f)
      if (start && y > 200 && y < 236) return 0xffefeff0
      return 0xffffffff
    })
  }
  expect(findScrollOffset(page(0), page(shift), width)).toBe(shift)
})

it('匹配只占画面上部的内容，接缝避开占半屏以上的固定区', () => {
  const a = rows(0), b = rows(64)
  a.fill(128, 96 * 180)
  b.fill(128, 96 * 180)
  expect(findScrollOffset(a, b)).toBe(64)
})

it('静止首屏忽略光标、角标、悬停、滚动条和轻微抖动，固定侧栏不会阻止正文拼接', () => {
  const width = 800
  function page(offset: number, noise: string[]) {
    return Uint32Array.from({ length: width * 480 }, (_, i) => {
      const y = Math.floor(i / width), x = i % width, line = y + offset
      if (noise.includes('caret') && x === 370 && y > 90 && y < 120) return 0xff000000
      if (noise.includes('badge') && x > 460 && x < 500 && y > 10 && y < 35) return 0xff0000ee
      if (noise.includes('bar') && x > 755 && x < 765 && y > 52 && y < 233) return 0xffaaaaaa
      if (x < 190) return y % 33 < 20 && x > 36 && x < 136 ? 0xff444444 : 0xffeeeeee
      if (y < 45 || y > 430) return 0xffeeeeee
      if (line % 37 < 21 && x > 210 && x < 510 && (x * 77 + line * 31) % 11 < 6)
        return 0xff000000 | ((x * line * 37) & 0x7f7f7f)
      if (noise.includes('hover') && y > 160 && y < 196 && x > 190) return 0xffefefe8
      return noise.includes('dither') && i % 139 === 0 ? 0xfff6f6f6 : 0xffffffff
    })
  }
  const base = page(0, [])
  const changes = ['caret', 'badge', 'bar', 'hover', 'dither']
  for (const noise of changes) expect(findScrollOffset(base, page(0, [noise]), width)).toBe(0)
  for (const offset of [0, 1, 47, 93, 152]) expect(findScrollOffset(base, page(offset, changes), width)).toBe(offset)
  for (const offset of [-23, 500]) expect(findScrollOffset(base, page(offset, changes), width)).toBeNull()
})
