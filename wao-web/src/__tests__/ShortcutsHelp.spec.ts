import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { flushPromises, mount } from '@vue/test-utils'
import { createMemoryHistory, createRouter } from 'vue-router'
import ShortcutsHelp from '@/components/overlays/ShortcutsHelp.vue'
import { useUiStore } from '@/stores/ui'
import { useShortcutSettingsStore } from '@/stores/shortcuts'
import {
  buildQuickOpenItemStates,
  createDefaultQuickOpenConfig,
} from '@/utils/globalQuickShortcuts'
import type { DesktopCustomShortcutState } from '@/utils/desktopHost'

async function mountHelp() {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/', component: { template: '<div />' } },
      { path: '/settings', component: { template: '<div />' } },
    ],
  })
  await router.push('/')
  await router.isReady()
  const wrapper = mount(ShortcutsHelp, {
    attachTo: document.body,
    global: { plugins: [router] },
  })
  await flushPromises()
  return { wrapper, router }
}

describe('ShortcutsHelp 全站快捷键速查卡（Wave 5B）', () => {
  beforeEach(() => {
    localStorage.clear()
    delete window.waoDesktop
    setActivePinia(createPinia())
  })

  afterEach(() => {
    delete window.waoDesktop
    document.body.innerHTML = ''
  })

  it('默认展示 6 大模块分组并自动聚焦顶部搜索框，纯浏览器无 desktopHost 优雅降级', async () => {
    const { wrapper } = await mountHelp()

    const searchInput = document.body.querySelector<HTMLInputElement>(
      '[data-testid="shortcuts-search-input"]',
    )
    expect(searchInput).not.toBeNull()
    expect(searchInput?.placeholder).toBe('搜索快捷键或功能，如：录音、自进化、主题…')
    expect(document.activeElement).toBe(searchInput)

    const groups = Array.from(document.body.querySelectorAll('[data-testid="shortcut-group"]'))
    expect(groups).toHaveLength(6)
    const titles = groups.map((el) => el.querySelector('.group-title')?.textContent?.trim())
    expect(titles).toEqual([
      '全局中枢',
      '聊天与分支',
      '文档与画板',
      '待办整理',
      '阅读书房与录音',
      '自进化与通知',
    ])

    const bodyText = document.body.textContent ?? ''
    expect(bodyText).toContain('微信读书阅读窗老板键')
    expect(bodyText).toContain('录音纪要满屏通读直达')
    expect(bodyText).toContain('Orca 待决定快捷直达')

    wrapper.unmount()
  })

  it('支持按功能描述、分组名与按键字符实时过滤，无命中显示克制空态并支持清空', async () => {
    const { wrapper } = await mountHelp()
    const input = document.body.querySelector<HTMLInputElement>(
      '[data-testid="shortcuts-search-input"]',
    )!

    // 按描述搜索：录音纪要（精确命中单条）
    input.value = '录音纪要'
    input.dispatchEvent(new Event('input'))
    await flushPromises()
    expect(document.body.querySelectorAll('[data-testid="shortcut-group"]')).toHaveLength(1)
    expect(document.body.textContent).toContain('录音纪要满屏通读直达')
    expect(document.body.querySelector('[data-testid="shortcuts-match-count"]')?.textContent).toContain('1 项')

    // 按按键字符搜索：⌘⇧B（命中老板键）
    input.value = '⌘⇧B'
    input.dispatchEvent(new Event('input'))
    await flushPromises()
    expect(document.body.querySelectorAll('[data-testid="shortcut-group"]')).toHaveLength(1)
    expect(document.body.textContent).toContain('微信读书阅读窗老板键')

    // 按分组名搜索：待办整理
    input.value = '待办整理'
    input.dispatchEvent(new Event('input'))
    await flushPromises()
    expect(document.body.querySelectorAll('[data-testid="shortcut-group"]')).toHaveLength(1)
    expect(document.body.textContent).toContain('4 秒内撤回')

    // 无命中空态 + 点击清空恢复全部 6 组
    input.value = '完全不存在的关键词xyz'
    input.dispatchEvent(new Event('input'))
    await flushPromises()
    expect(document.body.querySelector('[data-testid="shortcuts-empty-state"]')).not.toBeNull()
    document.body
      .querySelector<HTMLButtonElement>('[data-testid="shortcuts-empty-clear"]')!
      .click()
    await flushPromises()
    expect(input.value).toBe('')
    expect(document.body.querySelectorAll('[data-testid="shortcut-group"]')).toHaveLength(6)

    wrapper.unmount()
  })

  it('实时汇总回显 desktopHost quickShortcuts / desktopShortcuts 与 store 自定义键位并标记已自定义', async () => {
    const quickCfg = createDefaultQuickOpenConfig()
    quickCfg.todo = { shortcut: 'CommandOrControl+Shift+U', floating: true }
    const desktopList: DesktopCustomShortcutState[] = [
      {
        id: 'home',
        label: '快速打开 WAO 首页',
        description: '从任意应用唤起 WAO 主窗口并切换到首页',
        scope: 'global',
        scopeLabel: '全局',
        defaultShortcut: 'CommandOrControl+Shift+1',
        route: '/',
        shortcut: 'CommandOrControl+Shift+1',
      },
      {
        id: 'reading',
        label: '快速进入阅读状态',
        description: '从任意应用唤起 WAO 主窗口并进入阅读书房',
        scope: 'global',
        scopeLabel: '全局',
        defaultShortcut: 'CommandOrControl+Shift+2',
        route: '/reading',
        shortcut: 'CommandOrControl+Shift+9',
      },
      {
        id: 'chat_latest',
        label: '聊天滚动到最新消息',
        description: '在聊天窗口内滚动到最新消息',
        scope: 'chat_window',
        scopeLabel: '仅聊天窗口内',
        defaultShortcut: 'CommandOrControl+0',
        shortcut: 'CommandOrControl+9',
      },
    ]

    window.waoDesktop = {
      last: '',
      status: '',
      details: vi.fn(),
      update: { phase: 'idle', version: '1.0.0', notes: '', message: '' },
      restartUpdate: vi.fn().mockResolvedValue(undefined),
      bindUpdateGuard: vi.fn(),
      open: vi.fn(),
      taskRecord: vi.fn().mockResolvedValue(null),
      quickShortcuts: {
        read: () => buildQuickOpenItemStates(quickCfg),
        extraOccupied: () => [],
        save: vi.fn(),
        resetAll: vi.fn(),
        setRecordingPaused: vi.fn().mockResolvedValue(undefined),
      },
      desktopShortcuts: {
        read: () => desktopList,
        save: vi.fn(),
        reset: vi.fn(),
        setRecordingPaused: vi.fn().mockResolvedValue(undefined),
      },
    }

    const shortcutStore = useShortcutSettingsStore()
    shortcutStore.settings.window['new-note'] = 'Alt+Shift+N'

    const { wrapper } = await mountHelp()

    const badges = document.body.querySelectorAll('[data-testid="shortcut-custom-badge"]')
    expect(badges.length).toBeGreaterThanOrEqual(4)

    const readingRow = document.body.querySelector('[data-shortcut-id="reading-open"]')
    expect(readingRow?.textContent).toContain('已自定义')
    expect(readingRow?.textContent).toContain('9')

    const todoRow = document.body.querySelector('[data-shortcut-id="quick-todo"]')
    expect(todoRow?.textContent).toContain('已自定义')
    expect(todoRow?.textContent).toContain('U')
    expect(todoRow?.textContent).toContain('悬浮')

    // 切换「仅看已自定义」只展示已自定义项
    document.body
      .querySelector<HTMLButtonElement>('[data-testid="shortcuts-filter-custom"]')!
      .click()
    await flushPromises()
    const visibleRows = document.body.querySelectorAll('.shortcut-row')
    expect(visibleRows.length).toBe(badges.length)

    wrapper.unmount()
  })

  it('底部「自定义桌面快捷键」按钮关闭速查卡并直达 /settings?tab=shortcuts', async () => {
    const ui = useUiStore()
    ui.toggleHelp()
    expect(ui.helpOpen).toBe(true)
    const { wrapper, router } = await mountHelp()

    document.body
      .querySelector<HTMLButtonElement>('[data-testid="shortcuts-open-settings"]')!
      .click()
    await flushPromises()

    expect(ui.helpOpen).toBe(false)
    expect(router.currentRoute.value.fullPath).toBe('/settings?tab=shortcuts')

    wrapper.unmount()
  })
})
