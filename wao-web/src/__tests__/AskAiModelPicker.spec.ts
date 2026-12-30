import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import AskAiModelPicker from '@/components/ai/AskAiModelPicker.vue'
import ChatAiAnswerView from '@/components/chat/ChatAiAnswerView.vue'
import {
  fetchAskAiModels,
  refreshAskAiModels,
  type AskAiModelCatalog,
} from '@/api/askAiModels'
import {
  ASK_AI_MODEL_STORAGE_KEY,
  AUTO_ASK_AI_MODEL,
  resetAskAiModelPoolForTests,
} from '@/composables/useAskAiModelPool'
import type { AiAsk } from '@/api/conversations'

vi.mock('@/api/askAiModels', () => ({
  fetchAskAiModels: vi.fn(),
  refreshAskAiModels: vi.fn(),
}))

const sampleCatalog: AskAiModelCatalog = {
  provider: 'orca',
  defaultSelection: 'auto',
  healthy: true,
  stale: false,
  updatedAt: '2026-12-30T03:00:00Z',
  statusMessage: '已连接 Orca 模型池（2 个厂商 · 3 个模型）',
  groups: [
    {
      agent: 'antigravity',
      label: 'Antigravity',
      isDefault: false,
      models: [
        {
          key: 'antigravity:gemini-4-neon',
          agent: 'antigravity',
          agentLabel: 'Antigravity',
          modelId: 'gemini-4-neon',
          label: 'Gemini Neon',
          description: '多模态深度推理模型',
          isDefault: true,
          defaultEffort: 'high',
          efforts: ['low', 'medium', 'high'],
          status: 'available',
          available: true,
          cooldownUntil: null,
          cooldownRemainingSeconds: 0,
          cooldownReason: null,
        },
        {
          key: 'antigravity:claude-sonnet-5-5',
          agent: 'antigravity',
          agentLabel: 'Antigravity',
          modelId: 'claude-sonnet-5-5',
          label: 'Claude Sonnet 5.5',
          description: '均衡快速写作与分析',
          isDefault: false,
          defaultEffort: 'medium',
          efforts: ['low', 'medium', 'high'],
          status: 'cooling_down',
          available: false,
          cooldownUntil: '2026-12-30T03:03:00Z',
          cooldownRemainingSeconds: 140,
          cooldownReason: '额度受限，冷却中',
        },
      ],
    },
    {
      agent: 'codex',
      label: 'Codex',
      isDefault: true,
      models: [
        {
          key: 'codex:gpt-6-luna',
          agent: 'codex',
          agentLabel: 'Codex',
          modelId: 'gpt-6-luna',
          label: 'GPT-6-Luna',
          description: 'Fast model',
          isDefault: true,
          defaultEffort: 'medium',
          efforts: ['low', 'medium', 'high'],
          status: 'available',
          available: true,
          cooldownUntil: null,
          cooldownRemainingSeconds: 0,
          cooldownReason: null,
        },
      ],
    },
  ],
}

describe('AskAiModelPicker & Orca model pool UX', () => {
  beforeEach(() => {
    localStorage.clear()
    resetAskAiModelPoolForTests()
    vi.clearAllMocks()
    document.body.innerHTML = ''
    vi.mocked(fetchAskAiModels).mockResolvedValue(sampleCatalog)
    vi.mocked(refreshAskAiModels).mockResolvedValue({
      ...sampleCatalog,
      statusMessage: '已手动刷新 Orca 模型池',
    })
  })

  afterEach(() => {
    document.body.innerHTML = ''
  })

  it('loads dynamic grouped models, shows auto-select & cooldown badges, supports manual refresh and persists choice', async () => {
    const wrapper = mount(AskAiModelPicker, { attachTo: document.body })
    expect(wrapper.get('.ask-model-trigger').text()).toContain('自动优选')

    await wrapper.get('.ask-model-trigger').trigger('click')
    await flushPromises()

    expect(fetchAskAiModels).toHaveBeenCalledOnce()
    const popoverText = document.body.textContent || ''
    expect(popoverText).toContain('自动优选（推荐）')
    expect(popoverText).toContain('Antigravity')
    expect(popoverText).toContain('Codex')
    expect(popoverText).toContain('Gemini Neon')
    expect(popoverText).toContain('GPT-6-Luna')
    expect(popoverText).toContain('冷却')
    expect(popoverText).toContain('额度受限，冷却中')

    // 手动刷新按钮触发 POST /refresh
    const refreshBtn = document.body.querySelector<HTMLButtonElement>('.ask-model-refresh')
    expect(refreshBtn).toBeTruthy()
    refreshBtn!.click()
    await flushPromises()
    expect(refreshAskAiModels).toHaveBeenCalledOnce()

    // 选择指定模型并持久化到 localStorage
    const options = [...document.body.querySelectorAll<HTMLButtonElement>('.ask-model-option')]
    const geminiOption = options.find((el) => el.textContent?.includes('Gemini Neon'))
    expect(geminiOption).toBeTruthy()
    geminiOption!.click()
    await flushPromises()

    expect(localStorage.getItem(ASK_AI_MODEL_STORAGE_KEY)).toBe('antigravity:gemini-4-neon')
    expect(wrapper.get('.ask-model-trigger').text()).toContain('Gemini Neon')
    expect(wrapper.emitted('change')?.[0]).toEqual(['antigravity:gemini-4-neon'])
    wrapper.unmount()
  })

  it('smoothly falls back to auto when persisted model is missing from latest catalog', async () => {
    localStorage.setItem(ASK_AI_MODEL_STORAGE_KEY, 'codex:gpt-removed-legacy')
    resetAskAiModelPoolForTests()

    const wrapper = mount(AskAiModelPicker, { attachTo: document.body })
    expect(wrapper.get('.ask-model-trigger').text()).toContain('gpt-removed-legacy')

    await wrapper.get('.ask-model-trigger').trigger('click')
    await flushPromises()

    expect(localStorage.getItem(ASK_AI_MODEL_STORAGE_KEY)).toBe(AUTO_ASK_AI_MODEL)
    expect(wrapper.get('.ask-model-trigger').text()).toContain('自动优选')
    wrapper.unmount()
  })

  it('renders fallback notice banner and multi-model failure message in ChatAiAnswerView', () => {
    const fallbackAsk: AiAsk = {
      id: 'ask-fb',
      targetSeq: 1,
      answerSeq: 2,
      requesterId: 'wg',
      requesterName: '娃哥',
      status: 'succeeded',
      webSearch: true,
      modelLabel: 'Gemini Neon',
      usedAgent: 'antigravity',
      usedModel: 'gemini-4-neon',
      usedModelLabel: 'Gemini Neon',
      fallbackTriggered: true,
      fallbackReason: 'quota_exhausted',
      fallbackNotice: '已自动切换至 Gemini Neon（原模型额度受限）',
      errorMessage: null,
      attemptCount: 1,
      canRetry: false,
      canCancel: false,
    }
    const okWrapper = mount(ChatAiAnswerView, {
      props: { body: '## 结论\n已通过备用模型完成回答', ask: fallbackAsk },
    })
    expect(okWrapper.find('.im-ai-fallback-notice').text()).toContain('已自动切换至 Gemini Neon（原模型额度受限）')
    expect(okWrapper.find('.im-ai-model').text()).toBe('Gemini Neon')

    const failedAsk: AiAsk = {
      ...fallbackAsk,
      status: 'failed',
      fallbackTriggered: false,
      fallbackNotice: null,
      canRetry: true,
      errorMessage: '已依次尝试 3 个可用模型（Gemini Neon、GPT-6-Luna、Gemini Carbon），均未能完成回答（额度受限/响应超时）。请稍后重试，或在模型选择器中切换其他可用模型。',
    }
    const failWrapper = mount(ChatAiAnswerView, {
      props: { body: 'AI 暂时未能回答', ask: failedAsk },
    })
    expect(failWrapper.find('.im-ai-error').text()).toContain('已依次尝试 3 个可用模型')
    expect(failWrapper.find('.im-ai-error').text()).not.toContain('ChatGPT 登录')
  })

  it('normalizes stale snapshot notice text to avoid mid-word wrapping', async () => {
    vi.mocked(fetchAskAiModels).mockResolvedValue({
      ...sampleCatalog,
      healthy: false,
      stale: true,
      statusMessage: 'Orca 模型目录暂时无法刷新，当前展示最近可用快照（服务重启中）',
    })
    const wrapper = mount(AskAiModelPicker, { attachTo: document.body })
    try {
      await wrapper.get('.ask-model-trigger').trigger('click')
      await flushPromises()
      const notice = document.body.querySelector('.ask-model-notice')
      expect(notice?.textContent).toContain('Orca 模型目录暂不可刷新，当前显示最近快照（服务重启中）')
    } finally {
      wrapper.unmount()
    }
  })
})
