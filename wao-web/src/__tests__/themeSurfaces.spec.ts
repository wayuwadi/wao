import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

function source(relativePath: string) {
  return readFileSync(fileURLToPath(new URL(relativePath, import.meta.url)), 'utf8')
}

describe('夜间模式表面', () => {
  it('首页欢迎区与胶囊复用昼夜主题表面 Token', () => {
    const home = source('../views/HomeView.vue')
    const tokens = source('../styles/tokens.css')

    expect(home).toMatch(
      /\.home-rest-welcome\s*\{[^}]*background:\s*var\(--wao-home-day-bg\)/,
    )
    expect(home).toMatch(
      /\.home-rest-welcome\.is-wao-time\s*\{[^}]*background:\s*var\(--wao-time-bg\)/,
    )
    expect(tokens).toContain('--wao-home-day-bg: #101930;')
    expect(tokens).toContain('.shell:has(.tab-visible .home-rest-welcome.is-wao-time) > .side')
    expect(tokens).toContain(':root:not([data-theme=\'dark\']) .shell:has(.tab-visible .home-rest-welcome:not(.is-wao-time)) > .side')
  })

  it('独立视觉页面复用主题表面 token', () => {
    const marketLayout = source('../styles/capabilityResources.css')
    const desktopDownload = source('../views/DesktopDownloadView.vue')

    expect(marketLayout).toContain(":root[data-theme='dark']")
    expect(marketLayout).toMatch(/\.market-card\{background:var\(--market-card\)/)
    expect(desktopDownload).toMatch(
      /\.download-grid article \{[^}]*background: var\(--wao-bg-card\)/,
    )
  })

  it('画板工具随主题切换且不改写用户画布背景', () => {
    const canvas = source('../components/drawings/DrawingCanvas.vue')

    expect(canvas).toContain('theme: effective.value')
    expect(canvas).toContain(
      "viewBackgroundColor: scene.appState?.viewBackgroundColor ?? '#ffffff'",
    )
  })

  it('全局夜幕赛博令牌覆盖主表面与聊天微光边，且保留局部亮色隔离', () => {
    const tokens = source('../styles/tokens.css')
    const comm = source('../styles/communication.css')

    expect(tokens).toContain(":root[data-surface][data-theme='dark'][data-wao-time='cyber']")
    expect(tokens).toContain('--wao-bg-page: #090e1d;')
    expect(tokens).toContain('--wao-bg-card: #101830;')
    expect(tokens).toContain('--wao-im-outgoing: #1c3362;')
    expect(tokens).toContain('--wao-cyber-top-accent:')
    expect(tokens).toContain('--wao-cyber-entry-aura:')
    expect(tokens).toContain('--wao-ready-accent: #67f0c0;')
    expect(tokens).toContain('--wao-ready-soft: rgba(59, 227, 168, 0.14);')
    expect(tokens).toContain('--wao-offline-accent: #ffd67a;')
    expect(tokens).toContain('--wao-offline-soft: rgba(246, 196, 83, 0.14);')
    expect(comm).toContain(":root[data-wao-time='cyber'] .im-top::after")
    expect(comm).toContain('var(--wao-cyber-bubble-border)')
    expect(comm).toContain('var(--wao-cyber-focus-shadow)')
  })
})
