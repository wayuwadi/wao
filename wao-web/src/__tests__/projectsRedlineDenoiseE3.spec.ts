import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import ProjectsView from '@/views/ProjectsView.vue'
import ProjectDetailView from '@/views/ProjectDetailView.vue'
import { useDataStore } from '@/stores/data'
import { useSessionStore } from '@/stores/session'
import { seedDataStore } from './helpers/seedDataStore'

enableAutoUnmount(afterEach)

vi.mock('@/api/favorites', async (original) => ({
  ...await original<typeof import('@/api/favorites')>(),
  fetchPreference: vi.fn().mockResolvedValue(''),
  savePreference: vi.fn().mockResolvedValue(undefined),
}))

const readSrc = (rel: string) => readFileSync(resolve(__dirname, '..', rel), 'utf8')

describe('晚间自进化 E3：项目空间与详情清红线减噪与工具栏瘦身', () => {
  beforeEach(() => {
    localStorage.clear()
    setActivePinia(createPinia())
    const data = seedDataStore()
    const session = useSessionStore()
    session.accept({
      accountId: 'acc-e3',
      member: { id: 'wg', name: '娃哥', initial: '哥', color: '#4358d6', role: '' },
      identities: [],
      createdAt: '2026-12-31T00:00:00Z',
    })
    session.members = [
      { id: 'wg', name: '娃哥', initial: '哥', color: '#4358d6', role: '' },
      { id: 'wd', name: '娃弟', initial: '弟', color: '#2c8a5b', role: '' },
    ]
    data.projects = [
      { ...data.projects[0]!, id: 'p1', name: '核心研发', area: 'career', goal: '推进核心能力交付' },
      { ...data.projects[0]!, id: 'p2', name: '已完成项目', area: 'career', goal: '全部任务已收尾' },
      { ...data.projects[0]!, id: 'p3', name: '空白项目', area: 'career', goal: '尚未拆解任务' },
    ]
    data.tasks = [
      { ...data.tasks[0]!, id: 't1', project: 'p1', title: '任务一', status: '已完成', owner: 'wg', createdBy: 'wg', subs: [] },
      { ...data.tasks[0]!, id: 't2', project: 'p1', title: '任务二', status: '进行中', owner: 'wd', createdBy: 'wg', subs: [] },
      { ...data.tasks[0]!, id: 't3', project: 'p1', title: '任务三', status: '待办', owner: 'wg', createdBy: 'wd', subs: [] },
      { ...data.tasks[0]!, id: 't4', project: 'p2', title: '完结任务', status: '已完成', owner: 'wg', createdBy: 'wg', subs: [] },
    ]
  })

  it('永久性能与减噪静态守卫：0 backdrop-filter、0 will-change、0 阴影脉冲动画、0 废话文案', () => {
    const projectsSrc = readSrc('views/ProjectsView.vue')
    const detailSrc = readSrc('views/ProjectDetailView.vue')

    for (const [name, src] of [
      ['ProjectsView.vue', projectsSrc],
      ['ProjectDetailView.vue', detailSrc],
    ] as const) {
      expect(src, `${name} 禁止 backdrop-filter`).not.toMatch(/backdrop-filter/i)
      expect(src, `${name} 禁止 will-change`).not.toMatch(/will-change\s*:/i)
      const keyframes = src.match(/@keyframes\s+[\w-]+\s*\{[\s\S]*?\}\s*\}/g) ?? []
      for (const block of keyframes) {
        expect(block, `${name} @keyframes 禁止动画化 box-shadow`).not.toContain('box-shadow')
      }
    }

    expect(projectsSrc).not.toContain('自定义分组只调整你的项目视图')
    expect(detailSrc).not.toContain('已同步到账号，其他设备打开时恢复')
    expect(detailSrc).not.toContain('登录后可同步到其他设备')
    expect(detailSrc).not.toContain('任务按全部子项判定收尾')
  })

  it('ProjectsView：清零常驻拖动排序与弹窗废话，卡片展示 3px 进度微条与 已完成/总数', async () => {
    const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/projects', component: ProjectsView }] })
    await router.push('/projects')
    const wrapper = mount(ProjectsView, { global: { plugins: [router] }, attachTo: document.body })
    await flushPromises()

    // 分组头不再渲染常驻「拖动排序」文字，仅保留悬停轻拖拽图标 ri-draggable
    expect(wrapper.find('.group-head').text()).not.toContain('拖动排序')
    expect(wrapper.find('.group-reorder-hint i.ri-draggable').exists()).toBe(true)

    // 3 张卡片对应展示 1/3、1/1（complete）、暂无任务（empty）
    const cards = wrapper.findAll('.proj-card')
    expect(cards).toHaveLength(3)
    expect(cards[0]!.get('.pc-progress-text').text()).toBe('1/3')
    expect(cards[0]!.get('.pc-progress-track').attributes('aria-valuenow')).toBe('33')
    expect(cards[1]!.get('.pc-progress').classes()).toContain('is-complete')
    expect(cards[1]!.get('.pc-progress-text').text()).toBe('1/1')
    expect(cards[2]!.get('.pc-progress').classes()).toContain('is-empty')
    expect(cards[2]!.get('.pc-progress-text').text()).toBe('暂无任务')

    // 新建/重命名分组弹窗不含自解释废话且支持 Esc 关闭
    await wrapper.get('[aria-label="修改分组名称：事业"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('.group-dialog').exists()).toBe(true)
    expect(wrapper.get('.group-dialog').text()).not.toContain('不会修改项目所属领域')
    await wrapper.get('.group-dialog-backdrop').trigger('keydown', { key: 'Escape' })
    expect(wrapper.find('.group-dialog').exists()).toBe(false)
  })

  it('ProjectDetailView：负责人与创建人合并进统一筛选浮层，激活态为可一键清除胶囊，外部点击与 Esc 可关闭', async () => {
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [{ path: '/projects/:id', component: { template: '<div />' } }],
    })
    await router.push('/projects/p1?view=list')
    const wrapper = mount(ProjectDetailView, { global: { plugins: [router] }, attachTo: document.body })
    await flushPromises()

    // 显示设置不含同步技术废话
    expect(wrapper.get('.display-settings-panel').text()).not.toContain('已同步到账号')
    expect(wrapper.get('.display-settings-panel').text()).not.toContain('登录后可同步到其他设备')

    // 工具栏仅有 1 枚统一筛选按钮
    expect(wrapper.findAll('.task-filter-btn')).toHaveLength(1)
    expect(wrapper.find('.task-filter-popover').exists()).toBe(false)

    // 打开筛选浮层，同时勾选负责人「娃弟」与创建人「娃哥」
    await wrapper.get('.task-filter-btn').trigger('click')
    const popover = wrapper.get('.task-filter-popover')
    expect(popover.text()).toContain('负责人')
    expect(popover.text()).toContain('创建人')

    const ownerOpt = popover.findAll('.filter-opt').find((btn) => btn.text().includes('娃弟'))!
    await ownerOpt.trigger('click')
    const creatorOpt = wrapper.findAll('.filter-section')[1]!.findAll('.filter-opt').find((btn) => btn.text().includes('娃哥'))!
    await creatorOpt.trigger('click')
    await flushPromises()

    // 激活态呈现紧凑胶囊，不含冗长括号解释
    const pills = wrapper.get('.active-filter-pills')
    expect(pills.text()).toContain('负责人：娃弟')
    expect(pills.text()).toContain('创建人：娃哥')
    expect(pills.text()).not.toContain('任务按全部子项判定收尾')
    expect(wrapper.findAll('.task-row')).toHaveLength(1)
    expect(wrapper.get('.task-row').text()).toContain('任务二')

    // Esc 关闭筛选浮层
    await wrapper.get('.task-filter-popover').trigger('keydown', { key: 'Escape' })
    expect(wrapper.find('.task-filter-popover').exists()).toBe(false)

    // 点击单个胶囊的 × 清除负责人筛选，仍保留创建人筛选
    await wrapper.get('[aria-label="清除负责人筛选"]').trigger('click')
    expect(wrapper.find('.active-filter-pills').text()).not.toContain('负责人：娃弟')
    expect(wrapper.find('.active-filter-pills').text()).toContain('创建人：娃哥')

    // 点击「清除」全部清空
    await wrapper.get('.filter-pills-clear').trigger('click')
    expect(wrapper.find('.active-filter-pills').exists()).toBe(false)

    // 更多菜单支持点击外部与 Esc 关闭
    await wrapper.get('[aria-label="项目更多操作"]').trigger('click')
    expect(wrapper.find('.project-more-menu').exists()).toBe(true)
    document.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    await flushPromises()
    expect(wrapper.find('.project-more-menu').exists()).toBe(false)

    await wrapper.get('[aria-label="项目更多操作"]').trigger('click')
    expect(wrapper.find('.project-more-menu').exists()).toBe(true)
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await flushPromises()
    expect(wrapper.find('.project-more-menu').exists()).toBe(false)
  })
})
