// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import AgentMemoryPanel from '@/components/settings/AgentMemoryPanel.vue'
import DeepSeekPolicyPanel from '@/components/settings/DeepSeekPolicyPanel.vue'
import TianrenNotificationSettingsPanel from '@/components/settings/TianrenNotificationSettingsPanel.vue'
import WeReadSettingsPanel from '@/components/settings/WeReadSettingsPanel.vue'
import { DEFAULT_WORKDAY_RHYTHM } from '@/utils/workdayRhythm'

const agentApi = vi.hoisted(() => ({
  list: vi.fn(),
  history: vi.fn(),
  propose: vi.fn(),
  review: vi.fn(),
}))
const policyApi = vi.hoisted(() => ({
  fetch: vi.fn(),
  save: vi.fn(),
}))
const tianrenApi = vi.hoisted(() => ({
  fetch: vi.fn(),
  save: vi.fn(),
}))
const wereadApi = vi.hoisted(() => ({
  fetchBinding: vi.fn(),
  saveBinding: vi.fn(),
  deleteBinding: vi.fn(),
}))

vi.mock('@/api/agentMemories', () => ({
  listAgentMemories: agentApi.list,
  agentMemoryHistory: agentApi.history,
  proposeAgentMemory: agentApi.propose,
  reviewAgentMemory: agentApi.review,
}))
vi.mock('@/api/deepSeekPolicy', () => ({
  fetchDeepSeekPolicy: policyApi.fetch,
  saveDeepSeekPolicy: policyApi.save,
}))
vi.mock('@/api/tianren', () => ({
  fetchTianrenPreference: tianrenApi.fetch,
  saveTianrenPreference: tianrenApi.save,
}))
vi.mock('@/api/weread', () => ({
  fetchWeReadBinding: wereadApi.fetchBinding,
  saveWeReadBinding: wereadApi.saveBinding,
  deleteWeReadBinding: wereadApi.deleteBinding,
  fetchWeReadOverview: vi.fn(),
  fetchWeReadBookNotes: vi.fn(),
  importToWeRead: vi.fn(),
  shareWeReadQuote: vi.fn(),
}))
vi.mock('vue-router', () => ({
  useRouter: () => ({ push: vi.fn() }),
}))
vi.mock('@/stores/session', () => ({
  useSessionStore: () => ({
    userId: 'member-purity',
    readOwner: 'member-purity',
    account: { accountId: 'acc-1' },
    currentUser: { id: 'member-purity' },
  }),
}))

const panelFiles = [
  'AgentMemoryPanel.vue',
  'DeepSeekPolicyPanel.vue',
  'TianrenNotificationSettingsPanel.vue',
  'WeReadSettingsPanel.vue',
] as const

describe('E29 设置高频子面板组纯净减噪与单焦点约束', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    localStorage.clear()
    sessionStorage.clear()
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('TianrenNotificationSettingsPanel：脏状态不显示常驻「本机草稿已保留」，仅真实报错与「已保存」可见，且仅主保存按钮为品牌蓝', async () => {
    tianrenApi.fetch.mockResolvedValue(JSON.stringify(DEFAULT_WORKDAY_RHYTHM))
    tianrenApi.save.mockResolvedValue(undefined)
    const stub = {
      props: ['modelValue'],
      emits: ['update:modelValue'],
      template:
        '<button class="change" @click="$emit(\'update:modelValue\', { ...modelValue, notifyTianren: true })">change</button>',
    }
    const wrapper = mount(TianrenNotificationSettingsPanel, {
      global: { stubs: { WorkdayNotificationRoutes: stub } },
    })
    await flushPromises()

    await wrapper.get('.change').trigger('click')
    await flushPromises()

    expect(wrapper.text()).not.toContain('本机草稿已保留')
    const dirtyEvents = wrapper.emitted('dirty-change') ?? []
    expect(dirtyEvents[dirtyEvents.length - 1]).toEqual([true])
    expect(localStorage.getItem('wao-tianren-notification-draft:member-purity')).toContain(
      '"notifyTianren":true',
    )

    const primaryButtons = wrapper.findAll('.wao-button--primary')
    expect(primaryButtons).toHaveLength(1)
    expect(primaryButtons[0]!.text()).toContain('保存卦象通知')

    await primaryButtons[0]!.trigger('click')
    await flushPromises()
    expect(wrapper.get('[role="status"]').text()).toBe('已保存')
    wrapper.unmount()
  })

  it('DeepSeekPolicyPanel：仅主保存按钮为实心品牌蓝，@dirty 契约与保存反馈完整', async () => {
    const policy = {
      revision: 1,
      enabled: true,
      dailyTokenLimit: 1000000,
      lookupEnabled: true,
      polishEnabled: true,
      assistantEnabled: false,
      tianrenEnabled: false,
      backgroundEnabled: false,
    }
    policyApi.fetch.mockResolvedValue({ policy, day: '2026-12-31', usage: [] })
    policyApi.save.mockResolvedValue({
      policy: { ...policy, dailyTokenLimit: 2000000, revision: 2 },
      day: '2026-12-31',
      usage: [],
    })

    const wrapper = mount(DeepSeekPolicyPanel, { props: { owner: 'member-purity' } })
    await flushPromises()

    const primaryButtons = wrapper.findAll('.wao-button--primary')
    expect(primaryButtons).toHaveLength(1)
    expect(primaryButtons[0]!.text()).toContain('保存额度设置')
    expect(wrapper.text()).not.toContain('本机草稿已保留')

    await wrapper.get('input[type="number"]').setValue(2000000)
    const policyDirtyEvents = wrapper.emitted('dirty') ?? []
    expect(policyDirtyEvents[policyDirtyEvents.length - 1]).toEqual([true])

    await wrapper.get('form').trigger('submit')
    await flushPromises()
    expect(wrapper.text()).toContain('已保存')
    wrapper.unmount()
  })

  it('AgentMemoryPanel：列表与编辑器仅主提交按钮为品牌蓝，副标题精简无废话', async () => {
    agentApi.list.mockResolvedValue({
      items: [
        {
          id: 'mem-1',
          revisionId: 'rev-1',
          version: 1,
          state: 'draft',
          kind: 'preference',
          title: '回复直接给结论',
          content: '先给结果再给细节',
          project: '',
          source: 'codex',
          sourceSummary: '',
          startup: false,
          createdAt: '2026-12-31T10:00:00',
          updatedAt: '2026-12-31T10:00:00',
        },
      ],
      hasMore: false,
    })

    const wrapper = mount(AgentMemoryPanel, {
      props: { memberId: 'member-purity' },
      global: { stubs: ['RouterLink'] },
    })
    await flushPromises()

    expect(wrapper.findAll('.wao-button--primary')).toHaveLength(0)
    expect(wrapper.get('.memory-subtitle').text().length).toBeLessThanOrEqual(24)

    await wrapper.get('.memory-list-item').trigger('click')
    await flushPromises()

    const primaryButtons = wrapper.findAll('.wao-button--primary')
    expect(primaryButtons).toHaveLength(1)
    expect(primaryButtons[0]!.text()).toContain('确认并生效')
    wrapper.unmount()
  })

  it('WeReadSettingsPanel：去除嵌套引导盒与冗长文案，仅绑定提交按钮为品牌蓝', async () => {
    const pinia = createPinia()
    setActivePinia(pinia)
    wereadApi.fetchBinding.mockResolvedValue({
      bound: false,
      keyHint: null,
      shareReadingEnabled: true,
      lastSyncedAt: null,
    })

    const unbound = mount(WeReadSettingsPanel, { global: { plugins: [pinia] } })
    await flushPromises()

    expect(unbound.find('.weread-guide').exists()).toBe(false)
    expect(unbound.get('.weread-desc').text().length).toBeLessThanOrEqual(24)
    expect(unbound.findAll('.wao-button--primary')).toHaveLength(1)
    expect(unbound.findAll('.wao-button--primary')[0]!.text()).toContain('校验并绑定')
    unbound.unmount()

    const boundPinia = createPinia()
    setActivePinia(boundPinia)
    wereadApi.fetchBinding.mockResolvedValue({
      bound: true,
      keyHint: 'wrk-***9f2a',
      shareReadingEnabled: true,
      lastSyncedAt: '2026-12-31T12:00:00',
    })

    const bound = mount(WeReadSettingsPanel, { global: { plugins: [boundPinia] } })
    await flushPromises()

    expect(bound.find('.weread-guide').exists()).toBe(false)
    expect(bound.find('.weread-hint').exists()).toBe(false)
    expect(bound.findAll('.wao-button--primary')).toHaveLength(0)
    expect(bound.get('.weread-toggle-desc').text()).not.toContain('secret=1')
    bound.unmount()
  })

  it('性能与纯净红线：4 个子面板均零 backdrop-filter、零无限动画、零常驻本机草稿技术提示', () => {
    const settingsDir = resolve(__dirname, '../components/settings')
    for (const file of panelFiles) {
      const src = readFileSync(resolve(settingsDir, file), 'utf8')
      expect(src, `${file} must not use backdrop-filter`).not.toMatch(
        /(?:-webkit-)?backdrop-filter\s*:/i,
      )
      expect(src, `${file} must not define infinite CSS animations`).not.toMatch(/\binfinite\b/i)
      expect(src, `${file} must not render 本机草稿已保留`).not.toContain('本机草稿已保留')
    }
  })
})
