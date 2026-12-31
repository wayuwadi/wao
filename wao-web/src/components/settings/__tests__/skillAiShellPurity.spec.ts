import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import SkillDetailPanel from '@/components/capabilities/resources/SkillDetailPanel.vue'
import AiAccountPanel from '@/components/settings/AiAccountPanel.vue'
import SettingsDialogShell from '@/components/ui/SettingsDialogShell.vue'
import { fetchSkill, fetchSkillFile, type SkillDetail } from '@/api/skills'
import type { AiAccount } from '@/api/aiAccount'

const fetchAiAccountsMock = vi.fn<() => Promise<AiAccount[]>>()

vi.mock('vue-router', () => ({
  useRoute: () => ({
    params: { handle: '@skill-hub', slug: 'archery-sql-check' },
    fullPath: '/skills/@skill-hub/archery-sql-check',
  }),
}))

vi.mock('@/stores/session', () => ({
  useSessionStore: () => ({ authed: true, currentUser: { id: 'u-1' } }),
}))

vi.mock('@/api/skills', async (original) => {
  const actual = await original<typeof import('@/api/skills')>()
  return {
    ...actual,
    fetchSkill: vi.fn<(typeof import('@/api/skills'))['fetchSkill']>(),
    fetchSkillFile: vi.fn<(typeof import('@/api/skills'))['fetchSkillFile']>(),
    setSkillFavorite: vi.fn(),
  }
})

vi.mock('@/api/aiAccount', () => ({
  fetchAiAccounts: () => fetchAiAccountsMock(),
  createAiAccount: vi.fn(),
  updateAiAccount: vi.fn(),
  deleteAiAccount: vi.fn(),
  syncAiAccount: vi.fn(),
  startAiAccountLogin: vi.fn(),
  completeAiAccountLogin: vi.fn(),
  fetchAiAccountLoginStatus: vi.fn(),
}))

vi.mock('@/utils/clipboard', () => ({ copyText: vi.fn() }))
vi.mock('@/composables/toast', () => ({ toast: vi.fn() }))

const readComponent = (rel: string) => readFileSync(resolve(__dirname, '../../..', rel), 'utf8')

const sampleLatest = {
  id: 'sv-latest',
  version: '1.2.0',
  displayName: 'Archery SQL 检查',
  summary: '区分本地检查与生产门禁。',
  state: 'PUBLISHED',
  changelog: '优化规则输出',
  license: 'MIT',
  testedPlatforms: ['codex'],
  compatiblePlatforms: ['agent-skills', 'codex'],
  packageSize: 2048,
  unpackedSize: 4096,
  fileCount: 2,
  sha256: 'a'.repeat(64),
  files: [
    { path: 'SKILL.md', size: 128 },
    { path: 'references/guide.md', size: 64 },
  ],
  findings: [],
  scanOverrideConfirmed: false,
  skillMd: '---\nname: archery-sql-check\n---\n# Archery SQL 检查\n\n安全检查说明。',
  reviewNote: '',
  submittedAt: '2026-08-25T10:00:00',
  reviewedAt: '2026-08-26T10:00:00',
}

const sampleOld = {
  ...sampleLatest,
  id: 'sv-old',
  version: '1.0.0',
  changelog: '首个公开版本',
  sha256: 'b'.repeat(64),
}

const sampleDetail: SkillDetail = {
  skill: {
    id: 'skill-1',
    slug: 'archery-sql-check',
    displayName: 'Archery SQL 检查',
    summary: '区分本地检查与生产门禁。',
    category: 'dev-programming',
    tags: ['sql'],
    status: 'PUBLISHED',
    downloads: 12,
    favorites: 3,
    updatedAt: '2026-08-26T10:00:00',
    publisher: { handle: 'skill-hub', displayName: 'wage' },
    version: '1.2.0',
    compatiblePlatforms: ['agent-skills', 'codex'],
  },
  publishedVersion: sampleLatest,
  versions: [sampleLatest, sampleOld],
  favorite: false,
}

const sampleAccount: AiAccount = {
  id: 'acc-1',
  provider: 'deepseek',
  label: 'DeepSeek 文档润色',
  email: null,
  enabled: true,
  authMethod: 'api_key',
  plan: null,
  baseUrl: 'https://api.deepseek.com',
  model: 'deepseek-v4-flash',
  apiProtocol: 'chat_completions',
  quotaStatus: 'SYNCED',
  quotaMessage: '连接正常',
  quotaWindow: null,
  quotaPercent: null,
  quotaResetsAt: null,
  quotaRawJson: null,
  tokenExpiresAt: null,
  lastSyncedAt: '2026-12-31T10:00:00',
  createdAt: '2026-12-31T08:00:00',
}

describe('E71 技能详情、AI 账号与设置弹窗外壳纯净减噪门禁', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    sessionStorage.clear()
    vi.mocked(fetchSkill).mockResolvedValue(sampleDetail)
    vi.mocked(fetchSkillFile).mockResolvedValue({
      version: '1.2.0',
      path: 'references/guide.md',
      size: 64,
      previewable: true,
      content: '# 指南',
      message: null,
    })
    fetchAiAccountsMock.mockResolvedValue([sampleAccount])
  })

  it('3 个目标组件严格满足 0 backdrop-filter、0 will-change、0 无限循环动画与去英文 Eyebrow', () => {
    const files = [
      'components/capabilities/resources/SkillDetailPanel.vue',
      'components/settings/AiAccountPanel.vue',
      'components/ui/SettingsDialogShell.vue',
    ]
    for (const file of files) {
      const src = readComponent(file)
      expect(src, `${file} 不得使用 backdrop-filter`).not.toMatch(/backdrop-filter/i)
      expect(src, `${file} 不得使用 will-change`).not.toMatch(/will-change/i)
      expect(src, `${file} 不得包含 infinite 动画`).not.toMatch(/animation\s*:[^;]*\binfinite\b/i)
    }

    const skillSrc = readComponent('components/capabilities/resources/SkillDetailPanel.vue')
    expect(skillSrc).not.toContain('README ·')
    expect(skillSrc).not.toContain('所有条目均为已通过审核的不可变版本')
    expect(skillSrc).toContain('onBeforeUnmount')
    expect(skillSrc).not.toMatch(/\.action-card\s+\.download\s*\{[^}]*--market-blue/)

    const aiSrc = readComponent('components/settings/AiAccountPanel.vue')
    expect(aiSrc).not.toContain('MODEL GATEWAY')
    expect(aiSrc).not.toContain('DEEPSEEK API')
    expect(aiSrc).not.toContain('CUSTOM ENDPOINT')
    expect(aiSrc).not.toContain('CREDENTIAL FILE')
    expect(aiSrc).toContain('onBeforeUnmount')

    const shellSrc = readComponent('components/ui/SettingsDialogShell.vue')
    expect(shellSrc).toContain('overflow-x: hidden')
    expect(shellSrc).toContain('useOverlayDismiss')
  })

  it('SkillDetailPanel 仅保留唯一实心品牌蓝主按钮，支持 Esc 快捷返回并在卸载时清理监听', async () => {
    const removeSpy = vi.spyOn(window, 'removeEventListener')
    const wrapper = mount(SkillDetailPanel, { attachTo: document.body })
    await flushPromises()

    expect(wrapper.findAll('.market-button.primary')).toHaveLength(1)
    expect(wrapper.text()).not.toContain('README ·')

    // 切换到文件标签并选中文件后按 Esc，应退回概述
    await wrapper.findAll('.detail-tabs button')[1]!.trigger('click')
    await flushPromises()
    expect(wrapper.find('.files-panel').exists()).toBe(true)

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await flushPromises()
    expect(wrapper.find('.overview-panel').exists()).toBe(true)

    // 切换到历史版本后按 Esc，应返回最新版
    await wrapper.findAll('.detail-tabs button')[2]!.trigger('click')
    await flushPromises()
    expect(wrapper.text()).not.toContain('所有条目均为已通过审核的不可变版本')
    await wrapper.findAll('.version-actions button')[1]!.trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('历史版本')

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await flushPromises()
    expect(wrapper.text()).not.toContain('历史版本')

    wrapper.unmount()
    expect(removeSpy).toHaveBeenCalledWith('keydown', expect.any(Function))
    removeSpy.mockRestore()
  })

  it('AiAccountPanel 卡片启用态使用中性高亮与轻绿点，编辑表单无英文 Eyebrow', async () => {
    const wrapper = mount(AiAccountPanel, {
      attachTo: document.body,
      props: { owner: 'wage' },
      global: { stubs: { DeepSeekPolicyPanel: true } },
    })
    await flushPromises()

    await wrapper.findAll('nav button')[1]!.trigger('click')
    await flushPromises()

    const card = wrapper.find('.account-card')
    expect(card.classes()).toContain('enabled')
    expect(card.find('.state-pill.on').text()).toBe('启用')

    await wrapper.find('.deepseek-btn').trigger('click')
    await flushPromises()
    const editor = wrapper.find('.editor-card')
    expect(editor.exists()).toBe(true)
    expect(editor.text()).not.toContain('DEEPSEEK API')
    expect(editor.find('.editor-head h2').text()).toBe('添加 DeepSeek API')

    wrapper.unmount()
  })

  it('SettingsDialogShell 自动抑制复述标题的冗余副标题并支持 Esc 关闭', async () => {
    const wrapper = mount(SettingsDialogShell, {
      attachTo: document.body,
      props: {
        title: 'AI 账号设置',
        description: 'AI 账号设置',
      },
      slots: {
        default: '<div class="slot-body">内容</div>',
      },
    })
    await flushPromises()

    expect(wrapper.find('.dialog-title p').exists()).toBe(false)

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await flushPromises()
    expect(wrapper.emitted('close')).toHaveLength(1)

    wrapper.unmount()
  })
})
