import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import AppIconPreference from '@/components/settings/AppIconPreference.vue'
import PageLayoutPreference from '@/components/settings/PageLayoutPreference.vue'
import NotificationSoundPreference from '@/components/settings/NotificationSoundPreference.vue'
import VersionSettingsPanel from '@/components/settings/VersionSettingsPanel.vue'
import WaoAboutPanel from '@/components/settings/WaoAboutPanel.vue'
import OrcaRelayTokenPanel from '@/components/capabilities/OrcaRelayTokenPanel.vue'
import { usePreferenceStore } from '@/stores/preferences'
import { useSessionStore } from '@/stores/session'
import { resetAppIconStateForTest } from '@/utils/appIcon'
import { refreshNotificationSoundPreference } from '@/utils/notificationSound'
import * as orcaRelayApi from '@/api/orcaRelay'
import * as favoritesApi from '@/api/favorites'
import * as clipboardUtil from '@/utils/clipboard'

const TARGET_FILES = [
  'src/components/settings/AppIconPreference.vue',
  'src/components/settings/PageLayoutPreference.vue',
  'src/components/settings/NotificationSoundPreference.vue',
  'src/components/settings/VersionSettingsPanel.vue',
  'src/components/settings/WaoAboutPanel.vue',
  'src/components/capabilities/OrcaRelayTokenPanel.vue',
] as const

const FORBIDDEN_COPY = [
  '本地存储',
  '实时生效',
  '安全加密存储',
  '毫秒级',
  '实时作用',
  '当前设备立即生效',
  'Life OS',
]

describe('E51 偏好与中继令牌子面板纯净与性能门禁', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
    localStorage.clear()
    setActivePinia(createPinia())
    resetAppIconStateForTest()
    refreshNotificationSoundPreference()
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('6 个目标组件源码严守 0 backdrop-filter、0 will-change、0 无限动画与 0 自嗨文案', () => {
    const webRoot = resolve(import.meta.dirname, '../../../..')
    for (const rel of TARGET_FILES) {
      const source = readFileSync(resolve(webRoot, rel), 'utf8')
      expect(source, `${rel} 不得使用 backdrop-filter`).not.toMatch(/backdrop-filter|blur\(/i)
      expect(source, `${rel} 不得使用 will-change`).not.toMatch(/will-change/i)
      expect(source, `${rel} 不得使用无限循环动画`).not.toMatch(/animate-pulse|\binfinite\b/i)
      for (const phrase of FORBIDDEN_COPY) {
        expect(source, `${rel} 不得包含冗余/自嗨文案「${phrase}」`).not.toContain(phrase)
      }
    }
  })

  it('AppIconPreference 渲染紧凑图标网格、选中勾选态且卸载清理定时动画', async () => {
    vi.useFakeTimers()
    const clearSpy = vi.spyOn(globalThis, 'clearTimeout')
    const wrapper = mount(AppIconPreference)
    const tiles = wrapper.findAll('.preset-tile')
    expect(tiles).toHaveLength(5)
    expect(tiles[0]!.classes()).toContain('active')
    expect(tiles[0]!.find('.preset-check').exists()).toBe(true)

    await tiles[1]!.trigger('click')
    await flushPromises()
    expect(tiles[1]!.classes()).toContain('active')
    expect(wrapper.get('.preset-name').text()).toBe('品牌蓝底白标')

    wrapper.unmount()
    expect(clearSpy).toHaveBeenCalled()
  })

  it('PageLayoutPreference 精简卡片展示无冗长说明且保持选中态切换', async () => {
    vi.spyOn(favoritesApi, 'fetchPreference').mockResolvedValue('')
    vi.spyOn(favoritesApi, 'savePreference').mockResolvedValue(undefined)
    const session = useSessionStore()
    session.account = {
      accountId: 'u1',
      member: { id: 'u1', name: '测试成员', initial: '测', color: '', role: '成员' },
      identities: [],
      createdAt: '',
    }
    const prefs = usePreferenceStore()
    prefs.prepareForMember('u1')
    await prefs.load()

    const wrapper = mount(PageLayoutPreference)
    const choices = wrapper.findAll('.layout-choice')
    expect(choices).toHaveLength(3)
    expect(wrapper.findAll('.layout-choice small')).toHaveLength(0)
    expect(choices[0]!.classes()).toContain('selected')
    wrapper.unmount()
  })

  it('NotificationSoundPreference、VersionSettingsPanel 与 WaoAboutPanel 保持减噪单焦点布局', () => {
    const soundWrapper = mount(NotificationSoundPreference)
    expect(soundWrapper.find('.sound-desc').exists()).toBe(false)
    expect(soundWrapper.find('.sound-preview-btn').exists()).toBe(true)
    soundWrapper.unmount()

    const versionWrapper = mount(VersionSettingsPanel, { global: { stubs: { RouterLink: true } } })
    expect(versionWrapper.findAll('.btn-primary')).toHaveLength(1)
    expect(versionWrapper.find('.version-kv').exists()).toBe(true)
    expect(versionWrapper.text()).not.toContain('这里只维护浏览器版 WAO')
    versionWrapper.unmount()

    const aboutWrapper = mount(WaoAboutPanel, { global: { stubs: { CompanionAvatar: true } } })
    expect(aboutWrapper.text()).not.toContain('Life OS')
    expect(aboutWrapper.find('a[href="/design"]').exists()).toBe(true)
    aboutWrapper.unmount()
  })

  it('OrcaRelayTokenPanel 单焦点主按钮、一键复制瞬时反馈、Esc 取消确认且卸载清理定时器与监听', async () => {
    vi.useFakeTimers()
    vi.spyOn(clipboardUtil, 'copyText').mockResolvedValue(undefined)
    vi.spyOn(orcaRelayApi, 'fetchOrcaRelayTokens').mockResolvedValue([
      {
        id: 'tok_1',
        name: 'Mac-Studio',
        tokenPrefix: 'wao_orca_relay_abc1',
        scopes: ['relay:node'],
        createdAt: '2026-12-30T10:00:00',
        lastUsedAt: null,
      },
    ])
    vi.spyOn(orcaRelayApi, 'fetchOrcaNodes').mockResolvedValue({
      serverNow: '2026-12-31T10:00:00',
      nodes: [],
    })
    vi.spyOn(orcaRelayApi, 'createOrcaRelayToken').mockResolvedValue({
      token: {
        id: 'tok_2',
        name: 'Home-Win32G',
        tokenPrefix: 'wao_orca_relay_xyz9',
        scopes: ['relay:node'],
        createdAt: '2026-12-31T10:01:00',
        lastUsedAt: null,
      },
      secret: 'wao_orca_relay_secret_token_value',
    })

    const removeListenerSpy = vi.spyOn(window, 'removeEventListener')
    const clearTimeoutSpy = vi.spyOn(globalThis, 'clearTimeout')

    const wrapper = mount(OrcaRelayTokenPanel)
    await flushPromises()

    // 签发令牌后整个面板仍仅有 1 个实心主色按钮
    await wrapper.get('#orca-relay-token-name').setValue('Home-Win32G')
    await wrapper.get('form').trigger('submit')
    await flushPromises()

    expect(wrapper.findAll('button.primary')).toHaveLength(1)
    expect(wrapper.text()).toContain('仅显示一次，请妥善保存')
    expect(wrapper.find('.relay-secret').text()).toBe('wao_orca_relay_secret_token_value')

    // 复制令牌触发轻量「已复制」反馈
    const copySecretBtn = wrapper.findAll('.relay-copy-btn')[0]!
    await copySecretBtn.trigger('click')
    await flushPromises()
    expect(copySecretBtn.text()).toBe('已复制')

    // 触发吊销确认后按 Esc 可取消
    const revokeBtn = wrapper.findAll('button').find((b) => b.text() === '吊销')!
    await revokeBtn.trigger('click')
    expect(wrapper.text()).toContain('确认吊销')
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    await flushPromises()
    expect(wrapper.text()).not.toContain('确认吊销')

    // 卸载清理定时器与 Esc 监听
    wrapper.unmount()
    expect(clearTimeoutSpy).toHaveBeenCalled()
    expect(removeListenerSpy).toHaveBeenCalledWith('keydown', expect.any(Function))
  })
})
