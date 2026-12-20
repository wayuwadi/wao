import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { defineComponent, h, nextTick } from 'vue'
import { useTheme } from '@/composables/theme'
import {
  clearWaoTimeOverride,
  pauseCurrentWindow,
  previewCyber,
  resetWaoTimeGlobalForTest,
  setWaoTimeIsolated,
  useWaoTimeGlobal,
} from '@/composables/waoTimeGlobal'
import { waoTimeWindowKey } from '@/components/home/waoTime'
import { clearToasts, useToastHost } from '@/composables/toast'
import { usePreferenceStore } from '@/stores/preferences'
import { useSessionStore } from '@/stores/session'
import WaoTimeStatusPill from '@/components/waoTime/WaoTimeStatusPill.vue'

vi.mock('@/api/favorites', () => ({
  fetchPreference: vi.fn().mockResolvedValue(''),
  savePreference: vi.fn().mockResolvedValue(undefined),
}))

function mountRoot() {
  const Host = defineComponent({
    setup() {
      const state = useWaoTimeGlobal({ rootHost: true })
      return () => h('div', { 'data-cyber': String(state.globalCyberActive.value) })
    },
  })
  return mount(Host)
}

describe('娃与娃Time 全局夜幕赛博模式', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    localStorage.clear()
    sessionStorage.clear()
    clearToasts()
    document.documentElement.removeAttribute('data-theme')
    document.documentElement.removeAttribute('data-wao-time')
    setActivePinia(createPinia())
    resetWaoTimeGlobalForTest()
    delete window.waoDesktop
    delete window.waoChatSyncAppearance
    window.matchMedia = vi.fn().mockReturnValue({
      matches: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })
    useTheme().setTheme('light')
    useSessionStore().account = {
      accountId: 'acc-1',
      member: { id: 'm-1', name: '测试成员', initial: '测', color: '#4358d6', role: 'member' },
      identities: [],
      createdAt: '',
    }
  })

  afterEach(() => {
    resetWaoTimeGlobalForTest()
    clearToasts()
    vi.useRealTimers()
    vi.restoreAllMocks()
    document.body.innerHTML = ''
    delete window.waoDesktop
    delete window.waoChatSyncAppearance
  })

  it('跨午夜时段凌晨段锚定前一天窗口键，保证同一次夜场标识稳定', () => {
    const cfg = { startMinute: 22 * 60, endMinute: 2 * 60 }
    expect(waoTimeWindowKey(cfg, new Date(2026, 11, 20, 23, 15))).toBe('2026-12-20|1320-120')
    expect(waoTimeWindowKey(cfg, new Date(2026, 11, 21, 1, 10))).toBe('2026-12-20|1320-120')
    expect(waoTimeWindowKey(cfg, new Date(2026, 11, 21, 22, 0))).toBe('2026-12-21|1320-120')
  })

  it('18:00 整分自动切入全局夜幕赛博、不覆写基础主题偏好并弹出防重 5 秒轻提示', async () => {
    vi.setSystemTime(new Date(2026, 11, 20, 17, 59, 50))
    const wrapper = mountRoot()

    expect(document.documentElement.dataset.theme).toBe('light')
    expect(document.documentElement.dataset.waoTime).toBeUndefined()

    await vi.advanceTimersByTimeAsync(10_000)
    await nextTick()

    expect(document.documentElement.dataset.theme).toBe('dark')
    expect(document.documentElement.dataset.waoTime).toBe('cyber')
    expect(localStorage.getItem('wao-theme-mode-v1')).toBe('light')
    expect(useToastHost().items.some((item) => item.key === 'wao-time-enter')).toBe(true)

    // 5 秒后轻提示自动收起，且同一时段内重新挂载不再重复弹
    await vi.advanceTimersByTimeAsync(5_000)
    expect(useToastHost().items.some((item) => item.key === 'wao-time-enter')).toBe(false)

    wrapper.unmount()
    const second = mountRoot()
    await nextTick()
    expect(useToastHost().items.some((item) => item.key === 'wao-time-enter')).toBe(false)
    second.unmount()
  })

  it('支持白天预览、晚间暂回日间、跨时段自动清除覆盖及关闭 globalCyber 仅首页生效', async () => {
    vi.setSystemTime(new Date(2026, 11, 20, 10, 0, 0))
    const wrapper = mountRoot()
    expect(document.documentElement.dataset.waoTime).toBeUndefined()

    previewCyber()
    await nextTick()
    expect(document.documentElement.dataset.theme).toBe('dark')
    expect(document.documentElement.dataset.waoTime).toBe('cyber')

    clearWaoTimeOverride()
    await nextTick()
    expect(document.documentElement.dataset.theme).toBe('light')
    expect(document.documentElement.dataset.waoTime).toBeUndefined()

    // 切到晚间并暂停今晚覆盖
    vi.setSystemTime(new Date(2026, 11, 20, 19, 0, 0))
    window.dispatchEvent(new Event('focus'))
    await nextTick()
    expect(document.documentElement.dataset.waoTime).toBe('cyber')

    pauseCurrentWindow()
    await nextTick()
    expect(document.documentElement.dataset.theme).toBe('light')
    expect(document.documentElement.dataset.waoTime).toBeUndefined()

    // 次日 18:00 自动恢复
    vi.setSystemTime(new Date(2026, 11, 21, 18, 0, 0))
    window.dispatchEvent(new Event('focus'))
    await nextTick()
    expect(document.documentElement.dataset.waoTime).toBe('cyber')

    // 关闭 globalCyber 后全局退出赛博
    usePreferenceStore().homeWaoTime.globalCyber = false
    await nextTick()
    expect(document.documentElement.dataset.waoTime).toBeUndefined()
    expect(document.documentElement.dataset.theme).toBe('light')

    wrapper.unmount()
  })

  it('晚间赛博激活期间显式切换主题模式时自动暂停当晚覆盖并隔离公开路由', async () => {
    vi.setSystemTime(new Date(2026, 11, 20, 20, 0, 0))
    const wrapper = mountRoot()
    expect(document.documentElement.dataset.waoTime).toBe('cyber')

    useTheme().setTheme('light')
    await nextTick()
    expect(document.documentElement.dataset.theme).toBe('light')
    expect(document.documentElement.dataset.waoTime).toBeUndefined()
    expect(useToastHost().items.some((item) => item.key === 'wao-time-paused-by-theme')).toBe(true)

    clearWaoTimeOverride()
    await nextTick()
    expect(document.documentElement.dataset.waoTime).toBe('cyber')

    setWaoTimeIsolated(true)
    await nextTick()
    expect(document.documentElement.dataset.waoTime).toBeUndefined()
    expect(document.documentElement.dataset.theme).toBe('light')

    setWaoTimeIsolated(false)
    await nextTick()
    expect(document.documentElement.dataset.waoTime).toBe('cyber')
    wrapper.unmount()
  })

  it('同步 Mac 原生外观桥接，并响应对端 wao-appearance-sync 事件', async () => {
    const syncAppearance = vi.fn().mockResolvedValue(undefined)
    window.waoDesktop = {
      last: '',
      status: '',
      details: () => {},
      update: { phase: 'idle', version: '', notes: '', message: '' },
      restartUpdate: async () => {},
      bindUpdateGuard: () => {},
      taskRecord: async () => null,
      open: async () => ({
        accountId: 'acc-1',
        member: { id: 'm-1', name: '测试成员', initial: '测', color: '#4358d6', role: 'member' },
        identities: [],
        createdAt: '',
      }),
      syncAppearance,
    }

    vi.setSystemTime(new Date(2026, 11, 20, 10, 0, 0))
    const wrapper = mountRoot()
    previewCyber()
    await nextTick()

    expect(syncAppearance).toHaveBeenLastCalledWith(
      expect.objectContaining({
        theme: 'dark',
        waoTimeCyber: true,
        bgHex: '#090e1d',
        titlebarHex: '#0b1226',
        manualOverride: { mode: 'force-on' },
      }),
    )

    // 对端回传取消覆盖，应同步恢复浅色且不回环再调 syncAppearance
    syncAppearance.mockClear()
    window.dispatchEvent(
      new CustomEvent('wao-appearance-sync', {
        detail: {
          theme: 'light',
          waoTimeCyber: false,
          themeMode: 'light',
          surface: 'mist',
          manualOverride: null,
        },
      }),
    )
    await nextTick()
    expect(document.documentElement.dataset.waoTime).toBeUndefined()
    expect(document.documentElement.dataset.theme).toBe('light')
    expect(syncAppearance).toHaveBeenCalledTimes(1)

    wrapper.unmount()
  })

  it('状态胶囊浮层支持预览与暂回日间一键切换', async () => {
    vi.setSystemTime(new Date(2026, 11, 20, 10, 0, 0))
    const wrapper = mount(WaoTimeStatusPill, {
      props: { placement: 'chat-header' },
      attachTo: document.body,
    })
    await wrapper.get('button.wao-time-pill').trigger('click')
    await nextTick()

    const previewBtn = Array.from(document.body.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('预览夜幕赛博'),
    )
    expect(previewBtn).toBeTruthy()
    previewBtn!.click()
    await nextTick()
    expect(document.documentElement.dataset.waoTime).toBe('cyber')
    wrapper.unmount()
  })
})
