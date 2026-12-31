import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const SRC_ROOT = resolve(__dirname, '../..')

const TARGET_FILES = [
  'layouts/AppLayout.vue',
  'components/home/HomeOverviewCard.vue',
  'components/files/MaterialDesk.vue',
  'components/chat/TypingIndicatorDots.vue',
] as const

const INFINITE_RE = /\binfinite\b/i
const BACKDROP_BLUR_RE = /(?:^|[^\w-])(?:-webkit-)?backdrop-filter\s*:\s*[^;{}]*blur\s*\(/i
const WILL_CHANGE_RE = /\bwill-change\b/i

describe('E90 应用壳、首页概览卡、素材台与输入提示 4 处无限动画清零永久防回退守卫', () => {
  it.each(TARGET_FILES)('%s 源码中 0 处 infinite、0 处 backdrop-filter: blur、0 处 will-change', (relPath) => {
    const source = readFileSync(resolve(SRC_ROOT, relPath), 'utf8')
    expect(source, `${relPath} 检测到残余 infinite 动画`).not.toMatch(INFINITE_RE)
    expect(source, `${relPath} 检测到残余 backdrop-filter: blur(...)`).not.toMatch(BACKDROP_BLUR_RE)
    expect(source, `${relPath} 检测到残余 will-change`).not.toMatch(WILL_CHANGE_RE)
  })

  it('4 处目标动画均已替换为静态清晰层次视觉且无残余 keyframes', () => {
    const appLayout = readFileSync(resolve(SRC_ROOT, 'layouts/AppLayout.vue'), 'utf8')
    expect(appLayout).not.toContain('data-spin')

    const homeOverview = readFileSync(resolve(SRC_ROOT, 'components/home/HomeOverviewCard.vue'), 'utf8')
    expect(homeOverview).not.toContain('orcaSpin')
    expect(homeOverview).toMatch(/\.orca-icon-btn\s+\.is-spinning\s*\{[^}]*opacity\s*:\s*0\.6/i)

    const materialDesk = readFileSync(resolve(SRC_ROOT, 'components/files/MaterialDesk.vue'), 'utf8')
    expect(materialDesk).not.toContain('waoPulse')

    const typingDots = readFileSync(resolve(SRC_ROOT, 'components/chat/TypingIndicatorDots.vue'), 'utf8')
    expect(typingDots).not.toContain('wao-typing-bounce')
    expect(typingDots).toMatch(/\.wao-typing-dot:nth-child\(1\)\s*\{[^}]*opacity\s*:\s*0\.45/i)
    expect(typingDots).toMatch(/\.wao-typing-dot:nth-child\(2\)\s*\{[^}]*opacity\s*:\s*0\.72/i)
    expect(typingDots).toMatch(/\.wao-typing-dot:nth-child\(3\)\s*\{[^}]*opacity\s*:\s*1\b/i)
  })
})
