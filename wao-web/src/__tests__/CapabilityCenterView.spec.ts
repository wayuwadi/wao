import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { createMemoryHistory, createRouter } from 'vue-router'
import { createPinia, setActivePinia } from 'pinia'
import CapabilityCenterView from '@/views/CapabilityCenterView.vue'
import { useSessionStore } from '@/stores/session'
import { clearSkillPackageDraft } from '@/utils/skillPackageDrafts'
const api = vi.hoisted(() => ({
  fetchWorkspaceCapabilities: vi.fn(),
  fetchWorkspaceMcpTokens: vi.fn(),
  fetchWorkspaceResources: vi.fn(),
  fetchSkills: vi.fn(),
  fetchMySkills: vi.fn(),
  fetchSkillCategories: vi.fn(),
  fetchPets: vi.fn(),
  fetchMyPets: vi.fn(),
  fetchPublisher: vi.fn(),
  inspectSkillPackage: vi.fn(),
  createSkillDraft: vi.fn(),
  savePublisher: vi.fn(),
  submitSkill: vi.fn(),
}))
vi.mock('@/api/workspaceMcp', () => ({
  ...api,
  createGranularWorkspaceToken: vi.fn(),
  revokeWorkspaceMcpToken: vi.fn(),
}))
vi.mock('@/api/skills', () => api)
vi.mock('@/api/pets', () => api)
async function render(path = '/capabilities', authed = true) {
  const pinia = createPinia()
  setActivePinia(pinia)
  if (authed)
    useSessionStore().accept({
      accountId: 'wd',
      member: { id: 'wd', name: 'wage', initial: 'W', color: '#fff', role: '成员' },
      identities: [],
      createdAt: '',
    })
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      ...['/capabilities', '/capabilities/publish/:kind', '/capabilities/skills/:handle/:slug'].map(
        (path) => ({ path, component: CapabilityCenterView }),
      ),
      { path: '/login', component: { template: '<p>登录</p>' } },
    ],
  })
  await router.push(path)
  await router.isReady()
  const wrapper = mount({ template: '<RouterView />' }, { global: { plugins: [pinia, router] } })
  await flushPromises()
  return { wrapper, router }
}
describe('能力中心真实目录与区域', () => {
  it('游客打开机器人管理仅提示登录，不读取成员配置', async () => {
    const { wrapper } = await render('/capabilities?area=bots', false)
    expect(wrapper.text()).toContain('登录后管理机器人')
    expect(wrapper.find('.webhook-panel').exists()).toBe(false)
    expect(api.fetchWorkspaceMcpTokens).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('游客打开系统 AI 时提示登录，不读取成员连接、发布或模型配置', async () => {
    const { wrapper } = await render('/capabilities?area=system-ai', false)
    expect(wrapper.text()).toContain('登录后管理系统 AI')
    expect(wrapper.find('.system-ai').exists()).toBe(false)
    expect(api.fetchWorkspaceMcpTokens).not.toHaveBeenCalled()
    expect(api.fetchMySkills).not.toHaveBeenCalled()
    wrapper.unmount()
  })
  beforeEach(async () => {
    vi.clearAllMocks()
    localStorage.clear()
    await clearSkillPackageDraft('wao-skill-publish-draft-v2:author:new')
    api.fetchWorkspaceCapabilities.mockResolvedValue({
      capabilities: [
        {
          name: 'get_task',
          title: '读取任务',
          description: '当前成员可见任务',
          group: 'tasks',
          readOnly: true,
          cli: 'wao tasks get ID',
          mcp: 'get_task',
        },
      ],
    })
    api.fetchSkills.mockResolvedValue({ items: [], total: 0 })
    api.fetchPets.mockResolvedValue({ items: [], hasMore: false })
    api.fetchMySkills.mockResolvedValue([])
    api.fetchMyPets.mockResolvedValue([])
    api.fetchWorkspaceMcpTokens.mockResolvedValue([])
    api.fetchWorkspaceResources.mockResolvedValue({ projects: [], knowledgeBases: [] })
    api.fetchSkillCategories.mockResolvedValue([])
    api.fetchPublisher.mockResolvedValue({ handle: 'author', displayName: '作者' })
    api.inspectSkillPackage.mockResolvedValue({
      name: '文件草稿',
      description: '真实选中内容',
      suggestedSlug: 'test',
      findings: [],
      fileCount: 1,
    })
  })
  it('显示后端目录的可见分组，应用接入保持规划状态', async () => {
    const { wrapper } = await render()
    const group = wrapper.get('.cap-capability-group')
    expect(group.attributes('style') ?? '').not.toContain('display: none')
    expect(group.text()).toContain('读取任务')
    expect(wrapper.text()).toContain('1 项业务操作')
    expect(wrapper.get('.cap-type-filters').text()).not.toContain('应用接入')
    expect(wrapper.get('.cap-entry-grid').text()).not.toContain('外部应用')
    expect(wrapper.get('.cap-planning').attributes('open')).toBeUndefined()
    wrapper.unmount()
  })
  it('按业务动作找到 CLI/MCP，展开并定位实际匹配能力；仅 CLI 能力不进入 MCP', async () => {
    api.fetchWorkspaceCapabilities.mockResolvedValue({
      capabilities: [
        {
          name: 'create_note',
          title: '创建小记',
          description: '创建本人小记',
          group: 'documents',
          readOnly: false,
          cli: 'wao notes create',
          mcp: 'create_note',
        },
        {
          name: 'publish_html',
          title: '发布 HTML 页面',
          description: '公开页面',
          group: 'pages',
          readOnly: false,
          cli: 'wao pages publish',
          mcp: null,
        },
      ],
    })
    const { wrapper } = await render()
    await wrapper.get('input[type="search"]').setValue('发小记')
    expect(wrapper.get('.cap-entry-grid').text()).toContain('WAO CLI')
    expect(wrapper.get('.cap-entry-grid').text()).toContain('WAO MCP')
    expect(wrapper.get('.cap-entry-grid').text()).toContain('匹配 1 项操作')
    expect(wrapper.get('.cap-capability-group').attributes('open')).toBeDefined()
    await wrapper.get('.cap-match-shortcuts button').trigger('click')
    expect(wrapper.find('#cap-operation-create_note').exists()).toBe(true)
    await wrapper.get('input[type="search"]').setValue('publish_html')
    expect(wrapper.get('.cap-entry-grid').text()).toContain('WAO CLI')
    expect(wrapper.get('.cap-entry-grid').text()).not.toContain('WAO MCP')
    await wrapper.get('input[type="search"]').setValue('并不存在的能力')
    expect(wrapper.text()).toContain('没有符合条件的条目')
    wrapper.unmount()
  })
  it('旧应用接入深链展开规划说明，同时保留真实能力列表', async () => {
    const { wrapper, router } = await render('/capabilities?type=应用接入')
    expect(wrapper.get('.cap-planning').attributes('open')).toBeDefined()
    expect(wrapper.get('.cap-planning').text()).toContain('目前没有可用的授权')
    expect(wrapper.get('.cap-entry-grid').text()).toContain('WAO CLI')
    expect(wrapper.get('.cap-entry-grid').text()).not.toContain('外部应用')
    await wrapper.get('.cap-planning a').trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.query.type).toBe('Skill')
    wrapper.unmount()
  })
  it('游客不能签发，目录失败可重试且不会显示虚假能力', async () => {
    api.fetchWorkspaceCapabilities.mockRejectedValueOnce(new Error('目录不可用'))
    const { wrapper } = await render('/capabilities?area=connections', false)
    expect(wrapper.text()).toContain('登录后管理连接与发布')
    expect(api.fetchWorkspaceMcpTokens).not.toHaveBeenCalled()
    wrapper.unmount()
    const view = await render()
    expect(view.wrapper.get('.cap-capability-group').text()).toContain('读取任务')
    view.wrapper.unmount()
  })
  it('目录加载后密码本授权仍需在 CLI 连接中逐项勾选', async () => {
    api.fetchWorkspaceCapabilities.mockResolvedValue({ capabilities: [
      { name: 'vault_lookup', title: '查找密码本条目', description: '条目状态', group: 'vault',
        readOnly: true, cli: 'wao vault find', mcp: null },
      { name: 'vault_save', title: '保存密码本凭据', description: '保存缺少的凭据', group: 'vault',
        readOnly: false, cli: 'wao vault save', mcp: null },
    ] })
    const { wrapper } = await render('/capabilities?area=connections')
    await wrapper.findAll('.cap-group-picker button').find((button) => button.text().includes('密码本'))!.trigger('click')
    const lookup = wrapper.get<HTMLInputElement>('input[aria-label="允许查找密码本条目"]')
    const save = wrapper.get<HTMLInputElement>('input[aria-label="允许保存密码本凭据"]')
    expect(lookup.element.checked).toBe(false)
    expect(save.element.checked).toBe(false)
    const type = wrapper.get('select')
    await type.setValue('MCP')
    expect(lookup.element.disabled).toBe(true)
    await type.setValue('CLI')
    expect(lookup.element.disabled).toBe(false)
    await lookup.setValue(true)
    expect(lookup.element.checked).toBe(true)
    expect(save.element.checked).toBe(false)
    wrapper.unmount()
  })
  it('仅星狮授权快捷方案只选择星狮的 CLI 权限', async () => {
    api.fetchWorkspaceCapabilities.mockResolvedValue({ capabilities: [
      { name: 'get_task', title: '读取任务', description: '', group: 'tasks',
        readOnly: true, cli: 'wao tasks get ID', mcp: 'get_task' },
      { name: 'vault_devops', title: '使用星狮 DevOps 设备授权', description: '', group: 'vault',
        readOnly: false, cli: 'wao connections devops status', mcp: null },
      { name: 'vault_applet', title: '使用小程序 Auth 设备授权', description: '', group: 'vault',
        readOnly: false, cli: 'wao connections applet status', mcp: null },
    ] })
    const { wrapper } = await render('/capabilities?area=connections')
    const type = wrapper.get('select')
    await type.setValue('MCP')
    expect(wrapper.text()).not.toContain('仅星狮授权')
    expect(wrapper.text()).not.toContain('仅小程序 Auth 授权')
    await type.setValue('CLI')
    await wrapper.findAll('.cap-presets button').find((button) => button.text() === '仅星狮授权')!.trigger('click')
    expect(wrapper.get('input[aria-label="允许使用星狮 DevOps 设备授权"]').element).toHaveProperty('checked', true)
    await wrapper.findAll('.cap-group-picker button').find((button) => button.text().includes('任务与子任务'))!.trigger('click')
    expect(wrapper.get('input[aria-label="允许读取任务"]').element).toHaveProperty('checked', false)
    await wrapper.findAll('.cap-presets button').find((button) => button.text() === '仅小程序 Auth 授权')!.trigger('click')
    expect(wrapper.get('input[aria-label="允许使用小程序 Auth 设备授权"]').element).toHaveProperty('checked', true)
    expect(wrapper.get('input[aria-label="允许使用星狮 DevOps 设备授权"]').element).toHaveProperty('checked', false)
    wrapper.unmount()
  })
  it('Skill 文件与输入在切换区域、刷新后恢复，目录路径仍完整', async () => {
    const { wrapper, router } = await render('/capabilities/publish/skill')
    await vi.waitFor(() => expect(wrapper.find('input[webkitdirectory]').exists()).toBe(true))
    const file = new File(['name: example'], 'SKILL.md', { type: 'text/markdown' })
    Object.defineProperty(file, 'webkitRelativePath', { value: 'draft/SKILL.md' })
    const input = wrapper.get('input[webkitdirectory]')
    Object.defineProperty(input.element, 'files', { value: [file], configurable: true })
    await input.trigger('change')
    await flushPromises()
    await wrapper.get('input[maxlength="80"]').setValue('修改后的标题')
    await wrapper
      .get('.cap-area-tabs')
      .findAll('button')
      .find((b) => b.text() === '发现能力')!
      .trigger('click')
    await flushPromises()
    await router.push('/capabilities/publish/skill')
    await flushPromises()
    expect(wrapper.text()).toContain('1 个文件')
    expect((wrapper.get('input[maxlength="80"]').element as HTMLInputElement).value).toBe(
      '修改后的标题',
    )
    wrapper.unmount()
    const restored = await render('/capabilities/publish/skill')
    await vi.waitFor(() => expect(restored.wrapper.text()).toContain('1 个文件'))
    expect(restored.wrapper.text()).toContain('1 个文件')
    expect((restored.wrapper.get('input[maxlength="80"]').element as HTMLInputElement).value).toBe(
      '修改后的标题',
    )
    expect(api.inspectSkillPackage.mock.calls.slice(-1)[0]![1][0].webkitRelativePath).toBe(
      'draft/SKILL.md',
    )
    restored.wrapper.unmount()
  })

  it('E7：顶栏去 eyebrow 与废话副标题，发现态仅「发布资源」一处品牌蓝主按钮', async () => {
    const { wrapper } = await render()
    const header = wrapper.get('.cap-center-header')
    expect(header.find('.cap-eyebrow').exists()).toBe(false)
    expect(header.find('p').exists()).toBe(false)
    expect(header.get('h1').text()).toBe('能力中心')
    expect(wrapper.text()).not.toContain('WAO · 开放与扩展')
    expect(wrapper.text()).not.toContain('发现、连接、分享与管理 WAO 的能力。')
    const primaryButtons = wrapper.findAll('.cap-button.primary')
    expect(primaryButtons).toHaveLength(1)
    expect(primaryButtons[0]!.text()).toContain('发布资源')
    wrapper.unmount()
  })

  it('E7：非输入态 / 聚焦搜索、Esc 清空恢复全量，卸载清理 keydown 监听', async () => {
    const removeSpy = vi.spyOn(window, 'removeEventListener')
    const { wrapper } = await render()
    const search = wrapper.get<HTMLInputElement>('input[type="search"]')
    const focusSpy = vi.spyOn(search.element, 'focus')

    const slashEvent = new KeyboardEvent('keydown', { key: '/', cancelable: true })
    window.dispatchEvent(slashEvent)
    expect(slashEvent.defaultPrevented).toBe(true)
    expect(focusSpy).toHaveBeenCalledTimes(1)

    // 输入态按 / 不劫持
    focusSpy.mockClear()
    const innerSlash = new KeyboardEvent('keydown', { key: '/', cancelable: true, bubbles: true })
    search.element.dispatchEvent(innerSlash)
    expect(focusSpy).not.toHaveBeenCalled()

    // 输入筛选后按 Esc 清空并恢复全量列表
    await search.setValue('不存在的关键词')
    expect(wrapper.findAll('.cap-entry')).toHaveLength(0)
    await search.trigger('keydown.esc')
    expect(search.element.value).toBe('')
    expect(wrapper.findAll('.cap-entry').length).toBeGreaterThanOrEqual(2)

    wrapper.unmount()
    expect(removeSpy).toHaveBeenCalledWith('keydown', expect.any(Function))
    removeSpy.mockRestore()
  })
})
