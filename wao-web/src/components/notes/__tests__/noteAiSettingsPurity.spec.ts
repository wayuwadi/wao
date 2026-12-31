import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { createPinia, setActivePinia } from 'pinia'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import NoteAiSettingsForm from '@/components/notes/NoteAiSettingsForm.vue'
import NoteDiscoveryPreference from '@/components/notes/NoteDiscoveryPreference.vue'
import { fetchNoteAiSettings, saveNoteAiSettings } from '@/api/noteAiSettings'
import { fetchCodexModels } from '@/api/codexModels'
import { rememberNoteSettingsDraft } from '@/utils/noteAiSettingsDraft'
import { useSessionStore } from '@/stores/session'
import * as discoveryApi from '@/api/noteDiscoveries'

vi.mock('@/api/noteAiSettings', () => ({
  fetchNoteAiSettings: vi.fn(),
  saveNoteAiSettings: vi.fn(),
}))
vi.mock('@/api/codexModels', () => ({
  fetchCodexModels: vi.fn(),
}))
vi.mock('@/api/noteDiscoveries', () => ({
  fetchDiscoveryPreference: vi.fn(),
  saveDiscoveryPreference: vi.fn(),
  fetchDiscoveryCurrent: vi.fn(),
  discoveryHttpStatus: (error: { status?: number; response?: { status?: number } }) =>
    error?.status ?? error?.response?.status,
}))

const TARGET_FILES = [
  'components/notes/NoteAiSettingsForm.vue',
  'components/notes/NoteDiscoveryPreference.vue',
] as const

const readComponent = (rel: string) => readFileSync(resolve(__dirname, '../../..', rel), 'utf8')
const wrappers: VueWrapper[] = []

function sampleAiView() {
  return {
    version: 'v1',
    configured: true,
    availability: '',
    defaultPrompts: {
      titlePrompt: '默认标题提示词',
      polishPrompt: '默认正文提示词',
      imagePrompt: '默认配图提示词',
      thinkingPrompt: '默认洞察提示词',
      thinkingImagePrompt: '默认思考图样式提示词',
    },
    settings: {
      title: false,
      polish: true,
      image: false,
      thinking: true,
      executionMode: 'parallel' as const,
      maxConcurrent: 3 as const,
      model: '',
      reasoningEffort: 'medium',
      polishModel: 'gpt-6-luna',
      polishReasoningEffort: 'low',
      titlePrompt: '',
      polishPrompt: '',
      imagePrompt: '',
      thinkingPrompt: '',
      thinkingImagePrompt: '',
      titleEpoch: 1,
      imageEpoch: 1,
      polishEpoch: 0,
    },
  }
}

beforeEach(() => {
  setActivePinia(createPinia())
  localStorage.clear()
  rememberNoteSettingsDraft(useSessionStore().currentUser.id, null)
  vi.clearAllMocks()
  vi.mocked(fetchCodexModels).mockResolvedValue({
    models: [
      { id: 'gpt-6-astra', label: 'GPT-6 Astra', reasoningEfforts: ['low', 'medium', 'high'] },
      { id: 'gpt-6-luna', label: 'GPT-6 Luna', reasoningEfforts: ['low', 'medium'] },
    ],
    stale: false,
    updatedAt: null,
    message: '',
  })
  vi.mocked(fetchNoteAiSettings).mockResolvedValue(sampleAiView())
  vi.mocked(saveNoteAiSettings).mockResolvedValue(sampleAiView())
  vi.mocked(discoveryApi.fetchDiscoveryPreference).mockResolvedValue({
    enabled: false,
    available: true,
    version: 1,
    message: '',
  })
  vi.mocked(discoveryApi.saveDiscoveryPreference).mockResolvedValue({
    enabled: true,
    available: true,
    version: 2,
    message: '',
  })
  vi.mocked(discoveryApi.fetchDiscoveryCurrent).mockResolvedValue({
    discovery: null,
    automationState: 'OFF',
    lastOutcome: null,
    revision: '',
  })
})

afterEach(() => {
  for (const w of wrappers.splice(0)) w.unmount()
  vi.restoreAllMocks()
})

describe('E74 小记 AI 配置与发现偏好纯净减噪门禁', () => {
  it('静态守卫：2 组件严守 0 backdrop-filter、0 will-change、0 无限动画、0 eyebrow 与 0 低对比 faint 文字', () => {
    for (const rel of TARGET_FILES) {
      const src = readComponent(rel)
      expect(src, `${rel} 严禁 backdrop-filter`).not.toMatch(/backdrop-filter/i)
      expect(src, `${rel} 严禁 will-change`).not.toMatch(/will-change\s*:/i)
      expect(src, `${rel} 严禁无限循环动画`).not.toMatch(/animation\s*:[^;]*\binfinite\b/i)
      expect(src, `${rel} 严禁 @keyframes 动画`).not.toMatch(/@keyframes\b/i)
      expect(src, `${rel} 严禁 eyebrow 类`).not.toMatch(/\b(eyebrow|section-kicker)\b/i)
      expect(src, `${rel} 严禁低对比 --wao-text-faint`).not.toContain('--wao-text-faint')
      expect(src, `${rel} 必须保留 onBeforeUnmount 清理`).toContain('onBeforeUnmount')
    }

    const aiSrc = readComponent('components/notes/NoteAiSettingsForm.vue')
    expect(aiSrc).not.toContain('默认在正文原位置直接嵌入显示图片')
    expect(aiSrc).not.toContain('轻淡的底色用于区分系统交付文章')
    expect(aiSrc).not.toContain('保存小记后，按你的选择继续处理')
    expect(aiSrc).not.toContain('实际调用仍以')

    const discoverySrc = readComponent('components/notes/NoteDiscoveryPreference.vue')
    expect(discoverySrc).not.toContain('读取本人小记，在后台寻找有原文依据的联系')
  })

  it('NoteAiSettingsForm：剔除冗余副标题，保持单焦点主按钮与中性刷新/关闭操作，完整保留配置切换与保存', async () => {
    const wrapper = mount(NoteAiSettingsForm, {
      props: { closable: true },
      global: { stubs: { RouterLink: true } },
    })
    wrappers.push(wrapper)
    await flushPromises()

    expect(wrapper.text()).not.toContain('保存小记后，按你的选择继续处理')
    expect(wrapper.findAll('button.primary')).toHaveLength(1)
    expect(wrapper.get('button.primary').text()).toBe('保存小记 AI 设置')
    expect(wrapper.get('.neutral-footer-action').text()).toContain('刷新设置')

    await wrapper.findAll('input[type="checkbox"]')[0]!.setValue(true)
    await wrapper.get('button.primary').trigger('click')
    await flushPromises()
    expect(saveNoteAiSettings).toHaveBeenCalledWith(expect.objectContaining({ title: true }), 'v1')

    const displayBtn = wrapper.findAll('aside nav button').find((b) => b.text().includes('显示与图片'))!
    await displayBtn.trigger('click')
    expect(wrapper.text()).not.toContain('默认在正文原位置直接嵌入显示图片')
    expect(wrapper.text()).not.toContain('轻淡的底色用于区分系统交付文章')
    expect(wrapper.findAll('button.primary')).toHaveLength(0)
    expect(wrapper.get('.system-color-field button.neutral-action').text()).toBe('恢复默认颜色')
  })

  it('NoteDiscoveryPreference：单焦点品牌蓝主按钮 + 中性次按钮，保留开关保存与冲突处理', async () => {
    const wrapper = mount(NoteDiscoveryPreference)
    wrappers.push(wrapper)
    await flushPromises()

    expect(wrapper.text()).not.toContain('读取本人小记，在后台寻找有原文依据的联系')
    expect(wrapper.findAll('button.discovery-btn-primary')).toHaveLength(1)
    expect(wrapper.get('button.discovery-btn-primary').text()).toBe('保存顺手发现设置')
    expect(wrapper.get('button.discovery-btn-neutral').text()).toBe('重新读取设置')

    await wrapper.get('input[type="checkbox"]').setValue(true)
    await wrapper.get('button.discovery-btn-primary').trigger('click')
    await flushPromises()
    expect(discoveryApi.saveDiscoveryPreference).toHaveBeenCalledWith(true, 1)
    expect(wrapper.text()).toContain('设置已保存')
  })
})
