// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import DailyReminderSettingsPanel from '@/components/settings/DailyReminderSettingsPanel.vue'
import LookupSettingsPanel from '@/components/settings/LookupSettingsPanel.vue'
import WebhookConfigPanel from '@/components/settings/WebhookConfigPanel.vue'
import WaoAiCapabilitiesPanel from '@/components/settings/WaoAiCapabilitiesPanel.vue'
import ChatSyncConfigModal from '@/components/overlays/ChatSyncConfigModal.vue'
import { useSessionStore } from '@/stores/session'

const reminderApi = vi.hoisted(() => ({
  fetch: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
  remove: vi.fn(),
  test: vi.fn(),
}))

const aiApi = vi.hoisted(() => ({
  fetchAvailable: vi.fn(),
  fetchEnabled: vi.fn(),
  saveEnabled: vi.fn(),
}))

const systemApi = vi.hoisted(() => ({
  fetchWebhookEndpoints: vi.fn(),
  fetchWebhookActivity: vi.fn(),
  createWebhookEndpoint: vi.fn(),
  updateWebhookEndpoint: vi.fn(),
  deleteWebhookEndpoint: vi.fn(),
  testWebhookEndpoint: vi.fn(),
  fetchChatSyncConfig: vi.fn(),
  fetchQuickCollectConfig: vi.fn(),
  fetchFeishuChats: vi.fn(),
  fetchFeishuChatMembers: vi.fn(),
  saveChatSyncConfig: vi.fn(),
  saveQuickCollectConfig: vi.fn(),
}))

vi.mock('@/api/notificationReminders', () => ({
  fetchNotificationReminders: reminderApi.fetch,
  createNotificationReminder: reminderApi.create,
  updateNotificationReminder: reminderApi.update,
  deleteNotificationReminder: reminderApi.remove,
  testNotificationReminder: reminderApi.test,
}))

vi.mock('@/api/ai', () => ({
  fetchAvailableAiSkills: aiApi.fetchAvailable,
  fetchWaoApplicationSkills: aiApi.fetchEnabled,
  saveWaoApplicationSkills: aiApi.saveEnabled,
}))

vi.mock('@/api/system', () => systemApi)
vi.mock('@/composables/toast', () => ({ toast: vi.fn() }))

const targetFiles = [
  'components/settings/DailyReminderSettingsPanel.vue',
  'components/settings/LookupSettingsPanel.vue',
  'components/settings/WebhookConfigPanel.vue',
  'components/settings/WaoAiCapabilitiesPanel.vue',
  'components/overlays/ChatSyncConfigModal.vue',
] as const

describe('E37 剩余设置面板与同步弹窗收官组纯净减噪与键盘收口', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    localStorage.clear()
    sessionStorage.clear()
    setActivePinia(createPinia())
    useSessionStore().accept({
      accountId: 'acc-e37',
      identities: [],
      createdAt: '2026-12-31T00:00:00',
      member: { id: 'admin-e37', name: '管理员', initial: '管', color: '#4358D6', role: '管理员' },
    })
  })

  afterEach(() => {
    delete window.waoDesktop
    vi.restoreAllMocks()
  })

  it('DailyReminderSettingsPanel：去除冗余副标题与横幅，新增提醒按钮为中性态，仅行内保存为主操作', async () => {
    reminderApi.fetch.mockResolvedValue({
      canManageSystem: true,
      reminders: [
        {
          id: 'r1',
          title: '早间打卡提醒',
          content: '记得打卡',
          time: '08:50',
          enabled: true,
          workdayOnly: false,
          lastResult: '尚未运行',
          nextFireAt: null,
        },
      ],
    })

    const wrapper = mount(DailyReminderSettingsPanel)
    await flushPromises()

    expect(wrapper.find('.visibility-notice').exists()).toBe(false)
    expect(wrapper.find('.reminder-head p').exists()).toBe(false)
    expect(wrapper.get('.reminder-head button').classes()).not.toContain('primary')
    expect(wrapper.findAll('.actions .primary')).toHaveLength(1)
    wrapper.unmount()
  })

  it('LookupSettingsPanel：去除冗余首尾长说明，无竞争主色按钮', () => {
    const wrapper = mount(LookupSettingsPanel, { props: { owner: 'admin-e37' } })

    expect(wrapper.text()).not.toContain('设置即时生效')
    expect(wrapper.text()).not.toContain('整句、追问和解释不会自动收录')
    expect(wrapper.findAll('.wao-button--primary')).toHaveLength(0)
    wrapper.unmount()
  })

  it('WebhookConfigPanel：编辑态单焦点品牌蓝、Esc 顺畅关闭接收子弹层并在卸载时清理监听器', async () => {
    const addSpy = vi.spyOn(window, 'addEventListener')
    const removeSpy = vi.spyOn(window, 'removeEventListener')
    const bot = {
      id: 'fw1',
      name: '任务待办',
      description: '个人收集',
      urlMask: '••••1234',
      urlSet: true,
      enabled: true,
      systemDefault: true,
      createdAt: '2026-12-31T10:00:00',
      updatedAt: '2026-12-31T10:00:00',
      captureKind: 'TASK' as const,
      mentionId: 'bot-task',
      mentionName: '任务待办',
      appId: 'app',
      chatId: 'chat',
      revision: 1,
    }
    systemApi.fetchWebhookEndpoints.mockResolvedValue([bot])
    systemApi.fetchWebhookActivity.mockResolvedValue({
      usages: [],
      recentSends: [],
      recentCaptures: [],
      canDelete: true,
      receiver: {
        enabled: true,
        appConfigured: true,
        chatConfigured: true,
        callbackVerified: true,
        appId: 'app',
        chatId: 'chat',
        chatName: '主群',
        eventUrl: '/api/feishu/events',
        pollIntervalMinutes: 10,
      },
    })

    const router = createRouter({
      history: createMemoryHistory(),
      routes: [{ path: '/capabilities', component: WebhookConfigPanel }],
    })
    await router.push('/capabilities?area=bots')
    await router.isReady()

    const pinia = createPinia()
    setActivePinia(pinia)
    useSessionStore().accept({
      accountId: 'acc-e37',
      identities: [],
      createdAt: '2026-12-31T00:00:00',
      member: { id: 'admin-e37', name: '管理员', initial: '管', color: '#4358D6', role: '管理员' },
    })

    const wrapper = mount(
      { template: '<RouterView />' },
      {
        global: {
          plugins: [pinia, router],
          stubs: {
            FeishuReceiverSettings: {
              template: '<div class="receiver-stub">接收配置子弹层</div>',
              methods: { confirmLeave: () => true },
            },
          },
        },
      },
    )
    await flushPromises()

    expect(wrapper.find('.bot-header p').exists()).toBe(false)
    // 编辑态仅主保存按钮为实心品牌蓝
    expect(wrapper.findAll('button.primary')).toHaveLength(1)
    expect(wrapper.get('button.primary').text()).toContain('保存机器人配置')

    // 打开接收子弹层并按 Esc 返回配置页
    const receiverBtn = wrapper.findAll('button').find((b) => b.text() === '接收应用与群')!
    await receiverBtn.trigger('click')
    await flushPromises()
    expect(wrapper.find('.receiver-stub').exists()).toBe(true)

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }))
    await flushPromises()
    expect(wrapper.find('.receiver-stub').exists()).toBe(false)
    expect(wrapper.find('form.editor').exists()).toBe(true)

    const keydownAdds = addSpy.mock.calls.filter(([type]) => type === 'keydown').length
    wrapper.unmount()
    const keydownRemoves = removeSpy.mock.calls.filter(([type]) => type === 'keydown').length
    expect(keydownRemoves).toBeGreaterThanOrEqual(keydownAdds)
  })

  it('WaoAiCapabilitiesPanel：去除冗余说明盒与 MCP 虚线说明，保留单焦点保存按钮', async () => {
    aiApi.fetchAvailable.mockResolvedValue([
      {
        skillId: 's1',
        versionId: 'v1',
        displayName: '代码审查',
        summary: '检查改动风险',
        version: '1.0.0',
        sha256: '1234567890abcdef',
        compatiblePlatforms: ['codex'],
      },
    ])
    aiApi.fetchEnabled.mockResolvedValue([])

    const wrapper = mount(WaoAiCapabilitiesPanel)
    await flushPromises()

    expect(wrapper.find('.scope-note').exists()).toBe(false)
    expect(wrapper.find('aside').exists()).toBe(false)
    expect(wrapper.text()).not.toContain('MCP 运行接入尚未开放')
    expect(wrapper.findAll('button.save')).toHaveLength(1)
    wrapper.unmount()
  })

  it('ChatSyncConfigModal：去除冗余副标题与冗长说明，支持 Esc 关闭且卸载时清理监听器', async () => {
    const addSpy = vi.spyOn(window, 'addEventListener')
    const removeSpy = vi.spyOn(window, 'removeEventListener')
    systemApi.fetchChatSyncConfig.mockResolvedValue({
      appId: 'cli-app',
      appSecretMask: 'secr••••cret',
      appSecretSet: true,
      chatId: 'oc-chat',
      chatName: 'WAO 群',
      kbId: '',
      senders: [],
    })
    systemApi.fetchQuickCollectConfig.mockResolvedValue({
      enabled: true,
      projectId: '',
      verificationToken: 'toke••••••oken',
      hasVerificationToken: true,
      encryptKey: '',
      hasEncryptKey: false,
      mentionOpenIds: [],
      receivedEmoji: 'GET',
      triggerEmoji: 'StatusInFlight',
      completedEmoji: 'DONE',
    })

    const wrapper = mount(ChatSyncConfigModal, {
      global: { plugins: [createPinia()], stubs: { FeishuApiUsagePanel: true } },
    })
    await flushPromises()

    expect(wrapper.find('.head-tip').exists()).toBe(false)
    expect(wrapper.findAll('.btn-primary')).toHaveLength(1)

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }))
    expect(wrapper.emitted('close')).toHaveLength(1)

    const keydownAdds = addSpy.mock.calls.filter(([type]) => type === 'keydown').length
    wrapper.unmount()
    const keydownRemoves = removeSpy.mock.calls.filter(([type]) => type === 'keydown').length
    expect(keydownRemoves).toBeGreaterThanOrEqual(keydownAdds)
  })

  it('性能红线：5 个目标组件源码均 0 backdrop-filter 且 0 infinite 无限动画', () => {
    for (const rel of targetFiles) {
      const src = readFileSync(resolve(__dirname, '..', rel), 'utf8')
      expect(src, `${rel} 不得包含 backdrop-filter`).not.toMatch(
        /(?:-webkit-)?backdrop-filter\s*:/i,
      )
      expect(src, `${rel} 不得包含 infinite 无限动画`).not.toMatch(/\binfinite\b/i)
    }
  })
})
