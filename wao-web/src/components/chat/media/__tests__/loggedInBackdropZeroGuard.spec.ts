import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const SRC_ROOT = resolve(__dirname, '../../../..')

const TARGET_FILES = [
  'styles/capabilityResources.css',
  'components/chat/media/DirectMediaCompanionBar.vue',
  'components/chat/media/DirectMediaFloatingPip.vue',
  'components/screenshot/ScreenshotOverlay.vue',
  'components/ui/RichCardNodeView.vue',
  'components/workday/WorkdayRhythmHexagramSummary.vue',
  'components/overlays/AllInWaoEasterEgg.vue',
] as const

const BACKDROP_BLUR_RE = /(?:^|[^\w-])(?:-webkit-)?backdrop-filter\s*:\s*[^;{}]*blur\s*\(/i

describe('E59 全站登录态残余 backdrop-filter: blur 清零永久防回退守卫', () => {
  it.each(TARGET_FILES)('%s 不得包含 backdrop-filter 或 -webkit-backdrop-filter blur 规则', (relPath) => {
    const source = readFileSync(resolve(SRC_ROOT, relPath), 'utf8')
    expect(source, `${relPath} 检测到残余 backdrop-filter: blur(...)`).not.toMatch(BACKDROP_BLUR_RE)
  })

  it('capabilityResources.css 顶栏 .market-header 使用实底语义表面色，避免滚动透字', () => {
    const css = readFileSync(resolve(SRC_ROOT, 'styles/capabilityResources.css'), 'utf8')
    expect(css).toContain('--market-header:var(--wao-bg-card, var(--market-card))')
    expect(css).toContain('--market-header:var(--wao-bg-card)')
    expect(css).not.toMatch(/\.market-header\s*\{[^}]*backdrop-filter/i)
  })
})
