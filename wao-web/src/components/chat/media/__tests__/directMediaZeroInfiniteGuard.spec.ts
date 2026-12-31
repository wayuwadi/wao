import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const MEDIA_ROOT = resolve(__dirname, '..')

const TARGET_FILES = [
  'DirectCallMessageBubble.vue',
  'DirectMediaScreenPickerModal.vue',
  'DirectMediaSignal.vue',
  'DirectMediaTopbarControls.vue',
  'directMedia.css',
] as const

const INFINITE_RE = /\binfinite\b/i
const BACKDROP_FILTER_RE = /(?:-webkit-)?backdrop-filter\b/i
const WILL_CHANGE_RE = /\bwill-change\b/i
const REMOVED_KEYFRAMES_RE = /\b(?:dcBubblePulse|dmPickerSpin|dmSignalWait|dmLivePulse)\b/

describe('E88 音视频通话媒体组件组 5 处 infinite 动画清零永久防回退守卫', () => {
  it.each(TARGET_FILES)('%s 不得包含 infinite 动画、backdrop-filter 或 will-change', (fileName) => {
    const source = readFileSync(resolve(MEDIA_ROOT, fileName), 'utf8')
    expect(source, `${fileName} 检测到残余 infinite 关键字`).not.toMatch(INFINITE_RE)
    expect(source, `${fileName} 检测到残余 backdrop-filter`).not.toMatch(BACKDROP_FILTER_RE)
    expect(source, `${fileName} 检测到残余 will-change`).not.toMatch(WILL_CHANGE_RE)
    expect(source, `${fileName} 检测到已清零的无限关键帧名称`).not.toMatch(REMOVED_KEYFRAMES_RE)
  })

  it('通话状态点保留静态半透明外环而非脉冲动画', () => {
    const bubbleCss = readFileSync(resolve(MEDIA_ROOT, 'DirectCallMessageBubble.vue'), 'utf8')
    const topbarCss = readFileSync(resolve(MEDIA_ROOT, 'DirectMediaTopbarControls.vue'), 'utf8')
    const sharedCss = readFileSync(resolve(MEDIA_ROOT, 'directMedia.css'), 'utf8')

    expect(bubbleCss).toMatch(/\.dc-live-dot::after\s*\{[^}]*opacity:\s*0\.36;/s)
    expect(topbarCss).toMatch(/\.dm-audio-pill-dot::after\s*\{[^}]*opacity:\s*0\.36;/s)
    expect(sharedCss).toMatch(/\.dm-live-dot::after\s*\{[^}]*opacity:\s*0\.36;/s)
  })
})
