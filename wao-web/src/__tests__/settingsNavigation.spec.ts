import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createMemoryHistory, createRouter, type Router } from 'vue-router'
import { createPinia, setActivePinia } from 'pinia'
import SettingsView from '@/views/SettingsView.vue'
import { usePreferenceStore } from '@/stores/preferences'
import { normalizeSettingsTab, settingsCategory } from '@/utils/settingsNavigation'
import { fetchNoteAiSettings, saveNoteAiSettings } from '@/api/noteAiSettings'
import { rememberNoteSettingsDraft } from '@/utils/noteAiSettingsDraft'
import { useSessionStore } from '@/stores/session'

const api = vi.hoisted(() => ({ fetchPreference: vi.fn(), savePreference: vi.fn() }))
const mcp = vi.hoisted(() => ({ fetchWorkspaceMcpTokens: vi.fn().mockResolvedValue([]), createWorkspaceMcpToken: vi.fn(), revokeWorkspaceMcpToken: vi.fn() }))
vi.mock('@/api/workspaceMcp', () => mcp)
vi.mock('@/api/favorites', () => api)
vi.mock('@/api/homeDateReminders', () => ({
  fetchHomeDateSettings: vi.fn().mockResolvedValue({ enabled: true, solarTerms: true, revision: 1 }),
  saveHomeDateSettings: vi.fn(),
}))
vi.mock('@/api/noteAiSettings', () => ({
  fetchNoteAiSettings: vi.fn(),
  saveNoteAiSettings: vi.fn(),
}))
vi.mock('@/api/codexModels', () => ({
  fetchCodexModels: vi
    .fn()
    .mockResolvedValue({
      models: [{ id: 'gpt-6-astra', label: 'GPT-6-Astra', reasoningEfforts: ['medium', 'high'] }, { id: 'gpt-6-luna', label: 'GPT-6-Luna', reasoningEfforts: ['low', 'medium', 'high'] }],
    }),
}))
vi.mock('@/api/noteDiscoveries', () => ({
  fetchDiscoveryPreference: vi
    .fn()
    .mockResolvedValue({ enabled: false, available: true, version: 'v1' }),
  fetchDiscoveryCurrent: vi.fn().mockResolvedValue({ automationState: 'IDLE' }),
  saveDiscoveryPreference: vi.fn(),
  discoveryHttpStatus: vi.fn(),
}))
const savedAi = () => ({
  version: 'v1',
  configured: true,
  availability: '',
  settings: {
    title: false,
    polish: true,
    image: false,
    executionMode: 'parallel' as const,
    maxConcurrent: 3 as const,
    model: '',
    reasoningEffort: 'medium',
    titlePrompt: '',
    polishPrompt: '',
    imagePrompt: '',
    titleEpoch: 1,
    imageEpoch: 1,
    polishEpoch: 0,
  },
})

describe('设置连续分区与独立表单', () => {
  let wrapper: VueWrapper, router: Router
  beforeEach(async () => {
    localStorage.clear()
    setActivePinia(createPinia())
    rememberNoteSettingsDraft(useSessionStore().currentUser.id, null)
    vi.clearAllMocks()
    api.fetchPreference.mockResolvedValue('')
    api.savePreference.mockResolvedValue(undefined)
    vi.mocked(fetchNoteAiSettings).mockResolvedValue(savedAi())
    vi.mocked(saveNoteAiSettings).mockResolvedValue(savedAi())
    await usePreferenceStore().load()
    router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/settings', component: { template: '<div />' } },
        { path: '/capabilities', component: { template: '<div />' } },
        { path: '/other', component: { template: '<div />' } },
      ],
    })
    await router.push('/settings')
    await router.isReady()
    wrapper = mount(SettingsView, { global: { plugins: [router] } })
  })
  afterEach(() => {
    wrapper.unmount()
    vi.restoreAllMocks()
  })

  async function notes() {
    await wrapper
      .findAll('.snav-item')
      .find((button) => button.text() === '小记与 AI')!
      .trigger('click')
    await flushPromises()
  }

  it('账号、通用和提醒连续展示，独立编辑器按需加载', () => {
    expect(wrapper.get('.snav-item[aria-current="page"]').text()).toBe('账号与安全')
    expect(wrapper.findAll('.settings-section h2.s-h1').map(h => h.text())).toEqual([
      '账号与安全', '通用', '伙伴与动效', '日历', '快捷键', '通知与提醒', '管理与连接',
    ])
    expect(wrapper.findAll('.page-layout-preference')).toHaveLength(1)
    expect(wrapper.get('[data-section="calendar"]').text()).toContain('每周起始日')
    expect(wrapper.get('[data-section="shortcuts"]').text()).toContain('查看快捷键')
    expect(wrapper.findAll('.snav-item').map(item => item.text())).toEqual(expect.arrayContaining([
      '查词与翻译', '小记与 AI', 'AI 账号', 'Agent 记忆', '组织与成员',
    ]))
    expect(wrapper.find('.note-ai-settings-form').exists()).toBe(false)
    expect(fetchNoteAiSettings).not.toHaveBeenCalled()
  })

  it('搜索可用键盘定位到具体选项，同一分区重复定位也能清空结果', async () => {
    const input = wrapper.get<HTMLInputElement>('[aria-label="查找设置"]')
    for (const term of ['周一', '每周']) {
      await input.setValue(term)
      await input.trigger('keydown', { key: 'Enter', isComposing: true })
      expect(input.element.value).toBe(term)
      await input.trigger('keydown', { key: 'Enter' })
      await flushPromises()
      expect(router.currentRoute.value.query.tab).toBe('calendar')
      expect(wrapper.get('[data-field="week-start"]').attributes('tabindex')).toBe('-1')
      expect(input.element.value).toBe('')
    }
    await input.setValue('全屏提醒')
    await input.trigger('keydown', { key: 'Enter' })
    await flushPromises()
    expect(wrapper.get<HTMLDetailsElement>('[data-field="note-reminder"]').element.open).toBe(true)
  })

  it('离开被取消时保留搜索和未保存表单', async () => {
    await notes()
    await wrapper.get('[aria-label="小记全屏提醒间隔"]').setValue(5)
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
    const input = wrapper.get<HTMLInputElement>('[aria-label="查找设置"]')
    await input.setValue('夜间模式')
    await input.trigger('keydown', { key: 'Enter' })
    await flushPromises()
    expect(confirm).toHaveBeenCalledOnce()
    expect(input.element.value).toBe('夜间模式')
    expect(wrapper.get<HTMLSelectElement>('[aria-label="小记全屏提醒间隔"]').element.value).toBe('5')
  })

  it('连续分区切换保留首页提醒表单，切到独立面板检查未保存状态', async () => {
    await flushPromises()
    const toggle = wrapper.get<HTMLInputElement>('[aria-label="首页轻提醒"]')
    await toggle.setValue(false)
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
    await router.replace('/settings?tab=calendar')
    expect(confirm).not.toHaveBeenCalled()
    expect(wrapper.get('[aria-label="首页轻提醒"]').element).toBe(toggle.element)
    expect(toggle.element.checked).toBe(false)
    await router.replace('/settings?tab=lookup')
    expect(confirm).toHaveBeenCalledOnce()
    expect(router.currentRoute.value.query.tab).toBe('calendar')
  })

  it('搜索提示词切换小记分项，保留同一表单的修改', async () => {
    await notes()
    await wrapper.get('.note-ai-settings-form input').setValue(true)
    const input = wrapper.get('[aria-label="查找设置"]')
    for (const term of ['正文润色', '思考图样式', 'AI 能力']) {
      await input.setValue(term)
      await input.trigger('keydown', { key: 'Enter' })
      await flushPromises()
      expect(wrapper.get('[aria-label="设置项目"] button[aria-pressed="true"]').text()).toContain(term)
    }
    expect(wrapper.get<HTMLInputElement>('.note-ai-settings-form input').element.checked).toBe(true)
    expect(saveNoteAiSettings).not.toHaveBeenCalled()
  })

  it('桌面偏好只在有桌面宿主时出现，搜索结果直达本机设置', async () => {
    const input = wrapper.get('[aria-label="查找设置"]')
    await input.setValue('开机自启')
    expect(wrapper.text()).toContain('没有匹配项')
    wrapper.unmount()
    await router.push('/settings')
    const details = vi.fn()
    vi.stubGlobal('waoDesktop', { details })
    try {
      wrapper = mount(SettingsView, { global: { plugins: [router] } })
      expect(wrapper.get('[data-section="desktop"]').text()).toContain('软件更新')
      const search = wrapper.get('[aria-label="查找设置"]')
      await search.setValue('开机自启')
      await search.trigger('keydown', { key: 'Enter' })
      expect(details).toHaveBeenCalledWith('mac-startup')
      expect(router.currentRoute.value.fullPath).toBe('/settings')
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('设置不再提供 CLI 和 MCP 弹层入口', async () => {
    await router.replace('/settings?tab=management')
    await flushPromises()
    expect(wrapper.text()).not.toContain('WAO CLI 与 MCP')
    expect(wrapper.find('[role="dialog"]').exists()).toBe(false)
    expect(mcp.createWorkspaceMcpToken).not.toHaveBeenCalled()
  })

  it.each([
    ['prefs', 'common', 'common'],
    ['quick-links', 'management', 'management'],
    ['navigation', 'management', 'management'],
    ['pet', 'pet', 'appearance'],
    ['members', 'members', 'members'],
    ['notifications', 'notification-policy', 'reminders'],
    ['invalid', 'personal', 'personal'],
    ['network-outage', 'members', 'members'],
    ['version', 'members', 'members'],
    ['wao-ai-capabilities', 'members', 'members'],
  ])('兼容旧链接 %s', (old, panel, category) => {
    expect(normalizeSettingsTab(old)).toBe(panel)
    expect(settingsCategory(panel)).toBe(category)
  })

  it('旧天人通知锚点准确映射，分类切换会清除旧锚点', async () => {
    expect(normalizeSettingsTab('notifications', '#tianren-notifications')).toBe(
      'tianren-notifications',
    )
    await router.replace('/settings?tab=prefs#tianren-notifications')
    await wrapper
      .findAll('.snav-item')
      .find((button) => button.text() === '账号与安全')!
      .trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.fullPath).toBe('/settings')
  })

  it('管理与连接提供能力中心和 Jenkins，旧菜单设置链接回到管理页', async () => {
    await router.replace('/settings?tab=navigation'); await flushPromises()
    expect(wrapper.text()).not.toContain('我的导航')
    const entries = wrapper.findAll('.settings-entry')
    const open = vi.spyOn(window, 'open').mockReturnValue(null)
    await entries.find(b => b.text().includes('Jenkins'))!.trigger('click')
    expect(open).toHaveBeenCalledWith('/jenkins/job/wao-main-cd/', '_blank', 'noopener,noreferrer')
    open.mockRestore()
    await entries.find(b => b.text().includes('能力中心') && !b.text().includes('Webhook'))!.trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.path).toBe('/capabilities')
  })

  it('提醒干净表单随最新配置刷新，未保存草稿不被刷新覆盖', async () => {
    await notes()
    const preferences = usePreferenceStore()
    preferences.noteFullscreenReminder = { enabled: true, delayMinutes: 3 }
    await flushPromises()
    expect(wrapper.get<HTMLSelectElement>('[aria-label="小记全屏提醒间隔"]').element.value).toBe(
      '3',
    )
    await wrapper.get('[aria-label="小记全屏提醒间隔"]').setValue(5)
    preferences.noteFullscreenReminder = { enabled: false, delayMinutes: 10 }
    await flushPromises()
    expect(wrapper.get<HTMLSelectElement>('[aria-label="小记全屏提醒间隔"]').element.value).toBe(
      '5',
    )
    expect(wrapper.get('.note-reminder-preferences').text()).toContain('有未保存修改')
  })

  it('AI 与提醒独立保存，失败保留提醒草稿并可重试', async () => {
    await notes()
    const reminder = wrapper.get('[aria-label="小记全屏提醒间隔"]')
    await reminder.setValue(5)
    const ai = wrapper.get('.note-ai-settings-form')
    await ai.get('[aria-label="保存后润色标题"]').setValue(true)
    await ai.get('footer button.primary').trigger('click')
    await flushPromises()
    expect(saveNoteAiSettings).toHaveBeenCalledOnce()
    expect(api.savePreference).not.toHaveBeenCalled()
    expect(wrapper.get<HTMLSelectElement>('[aria-label="小记全屏提醒间隔"]').element.value).toBe(
      '5',
    )
    api.savePreference.mockRejectedValueOnce(new Error('网络不可用'))
    await wrapper.get('.note-reminder-preferences .preference-actions button').trigger('click')
    await flushPromises()
    expect(wrapper.get('.note-reminder-preferences').text()).toContain('网络不可用')
    expect(wrapper.get<HTMLSelectElement>('[aria-label="小记全屏提醒间隔"]').element.value).toBe(
      '5',
    )
    await wrapper
      .findAll('.note-reminder-preferences button')
      .find((button) => button.text() === '重试保存')!
      .trigger('click')
    await flushPromises()
    expect(usePreferenceStore().noteFullscreenReminder.delayMinutes).toBe(5)
    expect(wrapper.get('.note-reminder-preferences').text()).toContain('已保存')
  })

  it('提醒草稿取消离开后保留，重建页面可恢复而不在进入时误确认', async () => {
    await notes()
    await wrapper.get('[aria-label="小记全屏提醒间隔"]').setValue(5)
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
    await router.push('/other')
    expect(router.currentRoute.value.path).toBe('/settings')
    expect(confirm).toHaveBeenCalledOnce()
    wrapper.unmount()
    confirm.mockClear()
    wrapper = mount(SettingsView, { global: { plugins: [router] } })
    await flushPromises()
    expect(wrapper.get<HTMLSelectElement>('[aria-label="小记全屏提醒间隔"]').element.value).toBe(
      '5',
    )
    expect(confirm).not.toHaveBeenCalled()
    expect(api.savePreference).not.toHaveBeenCalled()
  })

  it('小记使用分项设置，AI 草稿切换分类再回来仍保留', async () => {
    await notes()
    expect(wrapper.get('[aria-label="设置项目"] button[aria-pressed="true"]').text()).toBe(
      'AI 能力',
    )
    await wrapper.get('.note-ai-settings-form input').setValue(true)
    await wrapper
      .findAll('.snav-item')
      .find((button) => button.text() === '账号与安全')!
      .trigger('click')
    await flushPromises()
    await notes()
    expect(wrapper.get<HTMLInputElement>('.note-ai-settings-form input').element.checked).toBe(true)
    expect(saveNoteAiSettings).not.toHaveBeenCalled()
  })

  it('浏览器无法保留提醒草稿时明确提示，保存过程中阻止离开', async () => {
    await notes()
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('存储受限')
    })
    await wrapper.get('[aria-label="小记全屏提醒间隔"]').setValue(3)
    expect(wrapper.get('.note-reminder-preferences').text()).toContain('浏览器暂不能保留提醒草稿')
    let resolveSave!: () => void
    api.savePreference.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          resolveSave = resolve
        }),
    )
    await wrapper.get('.note-reminder-preferences .preference-actions button').trigger('click')
    await router.push('/other')
    expect(router.currentRoute.value.path).toBe('/settings')
    resolveSave()
    await flushPromises()
    expect(usePreferenceStore().noteFullscreenReminder.delayMinutes).toBe(3)
  })
})
