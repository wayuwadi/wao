// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import WorkspaceConnectionPanel from '@/components/capabilities/WorkspaceConnectionPanel.vue'
import FeishuReceiverSettings from '@/components/capabilities/FeishuReceiverSettings.vue'
import GlobalQuickShortcutsPanel from '@/components/settings/GlobalQuickShortcutsPanel.vue'
import WebPetSettingsPanel from '@/components/settings/WebPetSettingsPanel.vue'
import { useSessionStore } from '@/stores/session'
import type { WorkspaceCapability, WorkspaceMcpToken } from '@/api/workspaceMcp'
import {
  buildQuickOpenItemStates,
  createDefaultQuickOpenConfig,
} from '@/utils/globalQuickShortcuts'

const mcpApi = vi.hoisted(() => ({
  createGranularWorkspaceToken: vi.fn(),
  fetchWorkspaceResources: vi.fn(),
  revokeWorkspaceMcpToken: vi.fn(),
  fetchWorkspaceMcpTokens: vi.fn(),
}))
const feishuApi = vi.hoisted(() => ({
  fetchChatSyncConfig: vi.fn(),
  fetchQuickCollectConfig: vi.fn(),
  saveChatSyncConfig: vi.fn(),
  saveQuickCollectConfig: vi.fn(),
  fetchFeishuChats: vi.fn(),
}))
const prefApi = vi.hoisted(() => ({
  fetchPreference: vi.fn<() => Promise<string>>(),
  savePreference: vi.fn<() => Promise<void>>(),
}))

vi.mock('@/api/workspaceMcp', () => mcpApi)
vi.mock('@/api/system', () => feishuApi)
vi.mock('@/api/favorites', () => prefApi)

const sampleCapabilities: WorkspaceCapability[] = [
  {
    name: 'get_task',
    title: '读取任务',
    description: '读取任务详情',
    group: 'tasks',
    readOnly: true,
    cli: 'wao tasks get',
    mcp: 'get_task',
  },
  {
    name: 'update_task',
    title: '更新任务',
    description: '更新任务状态',
    group: 'tasks',
    readOnly: false,
    cli: 'wao tasks update',
    mcp: 'update_task',
  },
]

function seedSession(id = 'e43-member') {
  useSessionStore().accept({
    accountId: id,
    member: { id, name: '合成成员', initial: '合', color: '#4358d6', role: '成员' },
    identities: [],
    createdAt: '',
  })
}

describe('E43 能力连接与快捷设置子面板纯净减噪 (#CAPSET-01 R1)', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    seedSession()
    vi.clearAllMocks()
    localStorage.clear()
    delete window.waoDesktop

    mcpApi.fetchWorkspaceResources.mockResolvedValue({
      projects: [{ id: 'p1', name: '示例项目' }],
      knowledgeBases: [{ id: 'kb1', name: '示例知识库' }],
    })
    mcpApi.createGranularWorkspaceToken.mockResolvedValue({
      secret: 'wao-one-time-token',
      token: {
        id: 'tok-new',
        name: '我的连接',
        tokenPrefix: 'wao_',
        createdAt: '2026-12-31',
        permissionMode: 'granular',
      },
    })
    feishuApi.fetchChatSyncConfig.mockResolvedValue({
      appId: 'cli_demo',
      appSecretMask: '••••',
      appSecretSet: true,
      chatId: 'oc_demo',
      chatName: '产品研发群',
      kbId: 'kb1',
      senders: [],
    })
    feishuApi.fetchQuickCollectConfig.mockResolvedValue({
      enabled: true,
      projectId: 'p1',
      verificationToken: '••••',
      hasVerificationToken: true,
      encryptKey: '',
      hasEncryptKey: false,
      mentionOpenIds: [],
      receivedEmoji: 'GET',
      triggerEmoji: 'StatusInFlight',
      completedEmoji: 'DONE',
    })
    prefApi.fetchPreference.mockResolvedValue(
      JSON.stringify({ showTaskNotices: true, idleAnimation: true }),
    )
    prefApi.savePreference.mockResolvedValue(undefined)
  })

  afterEach(() => {
    vi.restoreAllMocks()
    delete window.waoDesktop
    localStorage.clear()
  })

  it('WorkspaceConnectionPanel：去除冗余副标题与常驻草稿提示，保持单焦点主按钮并支持 Esc 关闭吊销确认且卸载清理监听', async () => {
    const addSpy = vi.spyOn(window, 'addEventListener')
    const removeSpy = vi.spyOn(window, 'removeEventListener')

    const fresh = mount(WorkspaceConnectionPanel, {
      props: { capabilities: sampleCapabilities },
    })
    await flushPromises()

    expect(fresh.text()).not.toContain('连接与授权')
    expect(fresh.text()).not.toContain('逐项选择操作，再限定项目或知识库范围')
    expect(fresh.text()).not.toContain('草稿已保存在本机')
    expect(fresh.text()).not.toContain('范围只收窄账号权限')
    expect(fresh.findAll('.cap-button.primary')).toHaveLength(1)
    expect(fresh.get('.cap-button.primary').text()).toBe('生成连接指令')
    fresh.unmount()

    const existingToken = {
      id: 'tok-1',
      name: 'MacBook Codex',
      tokenPrefix: 'wao_1234',
      canWrite: true,
      canPublishHostedPage: false,
      createdAt: '2026-12-30',
      lastUsedAt: '2026-12-31',
      permissionMode: 'granular',
      permissions: ['get_task'],
    } as WorkspaceMcpToken
    const existing = mount(WorkspaceConnectionPanel, {
      props: { capabilities: sampleCapabilities, token: existingToken },
    })
    await flushPromises()

    expect(existing.findAll('.cap-button.primary')).toHaveLength(1)
    await existing
      .findAll('button')
      .find((b) => b.text() === '吊销连接')!
      .trigger('click')
    expect(existing.find('.cap-revoke-confirm').exists()).toBe(true)

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await existing.vm.$nextTick()
    expect(existing.find('.cap-revoke-confirm').exists()).toBe(false)

    const keydownAdds = addSpy.mock.calls.filter(([type]) => type === 'keydown').length
    existing.unmount()
    const keydownRemoves = removeSpy.mock.calls.filter(([type]) => type === 'keydown').length
    expect(keydownRemoves).toBeGreaterThanOrEqual(keydownAdds)
  })

  it('FeishuReceiverSettings：去除冗余副标题与多段长废话，复制按钮中性态且仅主保存按钮为品牌蓝，卸载清理监听', async () => {
    const addSpy = vi.spyOn(window, 'addEventListener')
    const removeSpy = vi.spyOn(window, 'removeEventListener')

    const wrapper = mount(FeishuReceiverSettings)
    await flushPromises()

    expect(wrapper.text()).not.toContain('应用和目标群用于 @ 快捷记录')
    expect(wrapper.text()).not.toContain('仅通过事件接收，不定时读取群消息或表情')
    expect(wrapper.text()).not.toContain('不使用这里的群昵称映射')
    expect(wrapper.find('.text-button').exists()).toBe(false)
    expect(wrapper.find('.copy-btn.ghost').exists()).toBe(true)
    expect(wrapper.findAll('button.primary')).toHaveLength(1)
    expect(wrapper.get('button.primary').text()).toBe('保存接收配置')

    const keydownAdds = addSpy.mock.calls.filter(([type]) => type === 'keydown').length
    const unloadAdds = addSpy.mock.calls.filter(([type]) => type === 'beforeunload').length
    wrapper.unmount()
    const keydownRemoves = removeSpy.mock.calls.filter(([type]) => type === 'keydown').length
    const unloadRemoves = removeSpy.mock.calls.filter(([type]) => type === 'beforeunload').length
    expect(keydownRemoves).toBeGreaterThanOrEqual(keydownAdds)
    expect(unloadRemoves).toBeGreaterThanOrEqual(unloadAdds)
  })

  it('GlobalQuickShortcutsPanel：桌面端去除冗长说明废话，窗口级 Esc 顺畅退出录制态并卸载清理全部监听', async () => {
    const setRecordingPaused = vi.fn(async () => {})
    const defaultCfg = createDefaultQuickOpenConfig()
    window.waoDesktop = {
      last: '',
      status: '',
      details: vi.fn(),
      update: { phase: 'idle', version: '', notes: '', message: '' },
      restartUpdate: vi.fn(),
      bindUpdateGuard: vi.fn(),
      open: vi.fn(),
      taskRecord: vi.fn(),
      quickShortcuts: {
        read: () => buildQuickOpenItemStates(defaultCfg),
        extraOccupied: () => [],
        save: vi.fn(),
        resetAll: vi.fn(),
        setRecordingPaused,
      },
      desktopShortcuts: {
        read: () => [
          {
            id: 'home',
            label: '快速打开 WAO 首页',
            description: '唤起 WAO 主窗口并切换到首页',
            scope: 'global',
            scopeLabel: '全局',
            defaultShortcut: 'CommandOrControl+Shift+1',
            route: '/',
            shortcut: 'CommandOrControl+Shift+1',
          },
        ],
        save: vi.fn(),
        reset: vi.fn(),
        setRecordingPaused: vi.fn(async () => {}),
      },
    }

    const addSpy = vi.spyOn(window, 'addEventListener')
    const removeSpy = vi.spyOn(window, 'removeEventListener')

    const wrapper = mount(GlobalQuickShortcutsPanel, { attachTo: document.body })
    await flushPromises()

    expect(wrapper.text()).not.toContain('点击快捷键按钮录制新组合键，保存后立即生效')
    expect(wrapper.text()).not.toContain('自定义首页、阅读书房与聊天跳最新快捷键')
    expect(wrapper.findAll('.wao-button--primary')).toHaveLength(0)

    const todoRecordBtn = wrapper.get('[aria-label="录制任务（待办）快捷键"]')
    await todoRecordBtn.trigger('click')
    expect(todoRecordBtn.text()).toContain('请按组合键')
    expect(setRecordingPaused).toHaveBeenLastCalledWith(true)

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await flushPromises()
    expect(todoRecordBtn.text()).not.toContain('请按组合键')
    expect(setRecordingPaused).toHaveBeenLastCalledWith(false)

    const keydownAdds = addSpy.mock.calls.filter(([type]) => type === 'keydown').length
    wrapper.unmount()
    const keydownRemoves = removeSpy.mock.calls.filter(([type]) => type === 'keydown').length
    expect(keydownRemoves).toBeGreaterThanOrEqual(keydownAdds)
  })

  it('WebPetSettingsPanel：去除冗余副标题与卡片套娃边框，仅主保存按钮为品牌蓝', async () => {
    const wrapper = mount(WebPetSettingsPanel)
    await flushPromises()

    expect(wrapper.text()).not.toContain('按当前成员跨设备保存')
    expect(wrapper.text()).not.toContain('任务动态仅提示一次，8 秒后收起')
    expect(wrapper.findAll('button.primary')).toHaveLength(1)
    expect(wrapper.findAll('.switch-list label')).toHaveLength(2)
    wrapper.unmount()
  })

  it('4 个目标面板源码严守 0 backdrop-filter、0 infinite 无限动画、0 常驻草稿自嗨文案', () => {
    const targets = [
      'src/components/capabilities/WorkspaceConnectionPanel.vue',
      'src/components/capabilities/FeishuReceiverSettings.vue',
      'src/components/settings/GlobalQuickShortcutsPanel.vue',
      'src/components/settings/WebPetSettingsPanel.vue',
    ]
    for (const rel of targets) {
      const source = readFileSync(resolve(process.cwd(), rel), 'utf8')
      expect(source, `${rel} 不得包含 backdrop-filter`).not.toMatch(
        /(?:-webkit-)?backdrop-filter\s*:/i,
      )
      expect(source, `${rel} 不得包含 infinite 无限动画`).not.toMatch(/\binfinite\b/i)
      expect(source, `${rel} 不得包含常驻草稿自嗨提示`).not.toContain('草稿已保存在本机')
    }
  })
})
