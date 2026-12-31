import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { flushPromises, mount } from '@vue/test-utils'
import { createMemoryHistory, createRouter } from 'vue-router'
import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import SystemAiCenter from '@/components/capabilities/SystemAiCenter.vue'
import ApplicationConnectionsPanel from '@/components/capabilities/ApplicationConnectionsPanel.vue'
import SkillPublishPanel from '@/components/capabilities/resources/SkillPublishPanel.vue'
import { useSessionStore } from '@/stores/session'
import { fetchSystemAiActivity, fetchSystemAiResources } from '@/api/systemAi'

vi.mock('@/api/systemAi', () => ({
  fetchSystemAiActivity: vi.fn(),
  fetchSystemAiResources: vi.fn(),
}))

const skillApi = vi.hoisted(() => ({
  createSkillDraft: vi.fn<() => Promise<unknown>>(),
  fetchMySkills: vi.fn<() => Promise<unknown>>(),
  fetchPublisher: vi.fn<() => Promise<unknown>>(),
  fetchSkillCategories: vi.fn<() => Promise<unknown>>(),
  inspectSkillPackage: vi.fn<() => Promise<unknown>>(),
  savePublisher: vi.fn<() => Promise<unknown>>(),
  submitSkill: vi.fn<() => Promise<unknown>>(),
}))
vi.mock('@/api/skills', () => skillApi)

async function mountSystemAi(path = '/capabilities?area=system-ai') {
  setActivePinia(createPinia())
  useSessionStore().accept({
    accountId: 'synthetic',
    member: { id: 'synthetic', name: '合成成员', initial: 'M', color: '', role: '成员' },
    identities: [],
    createdAt: '',
  })
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/capabilities', component: SystemAiCenter }],
  })
  await router.push(path)
  await router.isReady()
  const wrapper = mount(SystemAiCenter, {
    global: {
      plugins: [router],
      stubs: {
        NoteAiSettingsForm: true,
        TianrenAiSettingsDialog: true,
        NoteDiscoveryPreference: true,
        AiAccountPanel: true,
      },
    },
  })
  await flushPromises()
  return wrapper
}

async function mountSkillPublish(path = '/skills/publish') {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/skills/publish', component: SkillPublishPanel, meta: { skillBase: '/skills' } },
      { path: '/skills/manage', component: { template: '<div />' } },
    ],
  })
  await router.push(path)
  await router.isReady()
  const wrapper = mount(SkillPublishPanel, {
    attachTo: document.body,
    global: { plugins: [router], stubs: { RouterLink: false } },
  })
  await flushPromises()
  return wrapper
}

async function selectSampleFolder(wrapper: Awaited<ReturnType<typeof mountSkillPublish>>) {
  const file = new File(['---\nname: Sample Skill\ndescription: Clean summary\n---'], 'SKILL.md', {
    type: 'text/markdown',
  })
  Object.defineProperty(file, 'webkitRelativePath', { value: 'sample-skill/SKILL.md' })
  const input = wrapper.get('input[webkitdirectory]').element as HTMLInputElement
  Object.defineProperty(input, 'files', { configurable: true, value: [file] })
  await wrapper.get('input[webkitdirectory]').trigger('change')
  await flushPromises()
}

describe('E28 能力中心子面板组去 Eyebrow 与草稿自嗨减噪', () => {
  beforeEach(() => {
    localStorage.clear()
    vi.clearAllMocks()
    vi.mocked(fetchSystemAiResources).mockResolvedValue({
      capabilities: {
        value: [
          {
            id: 'local-codex',
            label: '本机 Codex',
            provider: 'codex',
            executionMode: 'LOCAL_CODEX',
            available: true,
            message: '已就绪',
          },
        ],
        error: '',
      },
      models: {
        value: {
          models: [{ id: 'synthetic-model', label: '合成模型', reasoningEfforts: ['medium'] }],
          stale: false,
          updatedAt: '2026-12-31T10:00:00Z',
          message: '已同步',
        },
        error: '',
      },
    })
    vi.mocked(fetchSystemAiActivity).mockResolvedValue({
      summary: '合成记录',
      items: [],
      note: '',
    })
    Object.values(skillApi).forEach((mock) => mock.mockReset())
    skillApi.fetchPublisher.mockResolvedValue({ handle: 'wao-author', displayName: 'WAO 作者' })
    skillApi.fetchSkillCategories.mockResolvedValue([
      { key: 'office-efficiency', name: '办公效率' },
    ])
    skillApi.fetchMySkills.mockResolvedValue([])
    skillApi.inspectSkillPackage.mockResolvedValue({
      name: 'Sample Skill',
      description: 'Clean summary',
      suggestedSlug: 'sample-skill',
      unpackedSize: 80,
      fileCount: 1,
      sha256: 'a'.repeat(64),
      findings: [],
    })
  })

  it('SystemAiCenter 移除全部 3 处冗余 eyebrow 与重复说明，保留功能清单与模型依赖总览并清理监听', async () => {
    const addSpy = vi.spyOn(window, 'addEventListener')
    const removeSpy = vi.spyOn(window, 'removeEventListener')
    const wrapper = await mountSystemAi()

    expect(wrapper.find('.eyebrow').exists()).toBe(false)
    expect(wrapper.text()).not.toContain('系统 AI · 按功能管理')
    expect(wrapper.text()).not.toContain('原来的功能入口继续保留，这里管理同一份账号配置')
    expect(wrapper.get('.ai-heading h2').text()).toBe('系统 AI')

    const runtimeBtn = wrapper.findAll('button').find((b) => b.text() === '模型与执行')!
    await runtimeBtn.trigger('click')
    expect(wrapper.find('.eyebrow').exists()).toBe(false)
    expect(wrapper.text()).not.toContain('模型与执行 · 依赖总览')
    expect(wrapper.text()).toContain('系统 AI 执行器')
    expect(wrapper.text()).toContain('可用模型目录')

    const keydownAdds = addSpy.mock.calls.filter(([type]) => type === 'keydown')
    const resizeAdds = addSpy.mock.calls.filter(([type]) => type === 'resize')
    wrapper.unmount()
    const keydownRemoves = removeSpy.mock.calls.filter(([type]) => type === 'keydown')
    const resizeRemoves = removeSpy.mock.calls.filter(([type]) => type === 'resize')
    expect(keydownRemoves.length).toBeGreaterThanOrEqual(keydownAdds.length)
    expect(resizeRemoves.length).toBeGreaterThanOrEqual(resizeAdds.length)

    addSpy.mockRestore()
    removeSpy.mockRestore()
  })

  it('ApplicationConnectionsPanel 移除冗余 eyebrow/kicker，紧凑单层展示规划状态与单一主链接', async () => {
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/skill-connections', component: ApplicationConnectionsPanel },
        { path: '/wao/skills', component: { template: '<div />' } },
      ],
    })
    await router.push('/skill-connections')
    await router.isReady()

    const wrapper = mount(ApplicationConnectionsPanel, { global: { plugins: [router] } })

    expect(wrapper.find('.eyebrow').exists()).toBe(false)
    expect(wrapper.find('.section-kicker').exists()).toBe(false)
    expect(wrapper.text()).not.toContain('规划中 · 尚未开放授权')
    expect(wrapper.text()).not.toContain('两种 Skill，各有职责')
    expect(wrapper.get('h1').text()).toBe('应用 Skill 接入')
    expect(wrapper.text()).toContain('外部应用接入尚未开放')
    expect(wrapper.get('.market-link').attributes('href')).toBe('/wao/skills')
    wrapper.unmount()
  })

  it('SkillPublishPanel 移除常驻草稿自嗨提示，保留真实 draftStorageError，支持 Esc 收起并清理监听', async () => {
    const addSpy = vi.spyOn(window, 'addEventListener')
    const removeSpy = vi.spyOn(window, 'removeEventListener')
    const wrapper = await mountSkillPublish()

    await selectSampleFolder(wrapper)
    expect(wrapper.find('input[maxlength="80"]').exists()).toBe(true)
    expect(wrapper.text()).not.toContain('创建前会再次安全检查；表单已自动保存在本机')
    expect(wrapper.text()).not.toContain('表单已自动保存在本机')
    expect(wrapper.findAll('.market-button.primary')).toHaveLength(1)

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await wrapper.vm.$nextTick()
    expect(wrapper.find('input[maxlength="80"]').exists()).toBe(false)
    expect(wrapper.text()).toContain('尚未选择')

    const setItemSpy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('QuotaExceededError')
    })
    await selectSampleFolder(wrapper)
    await wrapper.get('input[placeholder="1.0.0"]').setValue('1.0.1')
    await flushPromises()
    expect(wrapper.text()).toContain('本机草稿保存失败')
    expect(wrapper.text()).toContain('本机草稿尚未保存')
    setItemSpy.mockRestore()

    const keydownAdds = addSpy.mock.calls.filter(([type]) => type === 'keydown')
    wrapper.unmount()
    const keydownRemoves = removeSpy.mock.calls.filter(([type]) => type === 'keydown')
    expect(keydownAdds.length).toBeGreaterThanOrEqual(1)
    expect(keydownRemoves.length).toBeGreaterThanOrEqual(keydownAdds.length)

    addSpy.mockRestore()
    removeSpy.mockRestore()
  })

  it('3 个目标子面板源码严守无 backdrop-filter、无 infinite 无限动画、无 eyebrow', () => {
    const targets = [
      'src/components/capabilities/SystemAiCenter.vue',
      'src/components/capabilities/ApplicationConnectionsPanel.vue',
      'src/components/capabilities/resources/SkillPublishPanel.vue',
    ]
    for (const rel of targets) {
      const source = readFileSync(resolve(process.cwd(), rel), 'utf8')
      expect(source, `${rel} 不得包含 backdrop-filter`).not.toMatch(/backdrop-filter/i)
      expect(source, `${rel} 不得包含 infinite 动画`).not.toMatch(/\binfinite\b/i)
      expect(source, `${rel} 不得包含 eyebrow 类`).not.toMatch(/\beyebrow\b/i)
    }
  })
})
