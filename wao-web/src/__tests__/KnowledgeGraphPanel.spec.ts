import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import KnowledgeGraphPanel from '@/components/knowledge/KnowledgeGraphPanel.vue'
import { buildGlobalSearchCommands, filterGlobalSearchCommands } from '@/utils/globalSearchCommands'
import type { Doc, KnowledgeBase, Task } from '@/types'

const mockData = vi.hoisted(() => ({
  docs: {} as Record<string, Doc>,
  tasks: [] as Task[],
  kbs: [] as KnowledgeBase[],
  archivedDocIds: {} as Record<string, string[]>,
  loadStates: { docs: 'loaded', knowledge: 'loaded', tasks: 'loaded' },
  ensureDomainsLoaded: vi.fn(async () => {}),
}))

vi.mock('@/stores/data', () => ({
  useDataStore: () => mockData,
}))

function makeDoc(overrides: Partial<Doc> & { id: string; title: string }): Doc {
  return {
    author: 'u1',
    created: '2026-12-30T08:00:00Z',
    updated: '2026-12-31T08:00:00Z',
    links: [],
    blocks: [],
    backlinks: [],
    kbId: 'kb-arch',
    ...overrides,
  }
}

function makeTask(id: string, title: string): Task {
  return {
    id,
    title,
    status: '进行中',
    pr: 'P1',
    project: null,
    owner: 'u1',
    due: '2026-12-31',
    desc: '',
    tags: [],
    subs: [],
    comments: [],
  } as unknown as Task
}

function seedConnectedGraph() {
  mockData.kbs = [
    { id: 'kb-arch', name: '系统架构', icon: 'ri-book-2-line', color: '', project: null, desc: '', folders: [] },
    { id: 'kb-notes', name: '小记', icon: 'ri-quill-pen-fill', color: '', project: null, desc: '', folders: [], notes: true },
  ]
  mockData.docs = {
    d1: makeDoc({
      id: 'd1',
      title: '双链图谱设计',
      updated: '2026-12-31T10:00:00Z',
      content: {
        version: 1,
        markdown: '关联 [架构原则小记](wao://note/n1) 与 [性能基线](wao://doc/d2) 与 [验证任务](wao://task/t1)',
      },
    }),
    d2: makeDoc({
      id: 'd2',
      title: '性能基线',
      updated: '2026-12-31T09:00:00Z',
      content: {
        version: 1,
        markdown: '引用 [深层扩展](wao://doc/d3)',
      },
    }),
    d3: makeDoc({
      id: 'd3',
      title: '深层扩展',
      updated: '2026-12-31T08:00:00Z',
      content: {
        version: 1,
        markdown: '引用 [最远节点](wao://doc/d4)',
      },
    }),
    d4: makeDoc({
      id: 'd4',
      title: '最远节点',
      updated: '2026-12-31T07:00:00Z',
      content: { version: 1, markdown: '' },
    }),
    n1: makeDoc({
      id: 'n1',
      title: '架构原则小记',
      kbId: 'kb-notes',
      updated: '2026-12-31T09:30:00Z',
      content: {
        version: 1,
        markdown: '回链 [双链图谱设计](wao://doc/d1)',
      },
    }),
  }
  mockData.tasks = [makeTask('t1', '验证三主题对比度')]
  mockData.archivedDocIds = {}
}

beforeEach(() => {
  setActivePinia(createPinia())
  vi.clearAllMocks()
  seedConnectedGraph()
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('KnowledgeGraphPanel 关系图谱工作区', () => {
  it('渲染全局图谱节点与边，支持单击浮出预览卡、双击直达与关闭返回', async () => {
    const wrapper = mount(KnowledgeGraphPanel, {
      props: { focusKey: 'doc:d1' },
    })

    const nodes = wrapper.findAll('[data-graph-node]')
    expect(nodes.length).toBe(6)
    expect(wrapper.findAll('.graph-edge').length).toBe(6)

    // 单击节点浮出右下角预览卡
    await wrapper.get('[data-graph-node="doc:d1"]').trigger('click')
    const card = wrapper.get('.node-preview-card')
    expect(card.text()).toContain('双链图谱设计')
    expect(card.text()).toContain('文档')
    expect(card.text()).toContain('入链')
    expect(card.text()).toContain('出链')

    // 点击预览卡「打开」按钮触发 open-node
    await card.findAll('.preview-actions button')[0]!.trigger('click')
    expect(wrapper.emitted('open-node')?.[0]?.[0]).toEqual({
      type: 'doc',
      id: 'd1',
      kbId: 'kb-arch',
    })

    // 双击待办节点直接触发 open-node
    await wrapper.get('[data-graph-node="task:t1"]').trigger('dblclick')
    expect(wrapper.emitted('open-node')?.[1]?.[0]).toEqual({
      type: 'task',
      id: 't1',
      kbId: undefined,
    })

    // 点击返回阅读触发 close
    await wrapper.get('button[aria-label="返回阅读"]').trigger('click')
    expect(wrapper.emitted('close')).toBeTruthy()
    wrapper.unmount()
  })

  it('支持全局 / 当前 2 跳局部切换、类型筛选、Hover 邻居高亮与搜索自动选中', async () => {
    const wrapper = mount(KnowledgeGraphPanel, {
      props: { focusKey: 'doc:d1' },
    })

    // 切换至当前 2 跳局部：d4 距离 d1 为 3 跳，应被裁剪
    const localBtn = wrapper.findAll('.scope-btn').find((b) => b.text().includes('2 跳局部'))!
    await localBtn.trigger('click')
    expect(wrapper.find('[data-graph-node="doc:d1"]').exists()).toBe(true)
    expect(wrapper.find('[data-graph-node="doc:d3"]').exists()).toBe(true)
    expect(wrapper.find('[data-graph-node="doc:d4"]').exists()).toBe(false)

    // 切回全局图谱
    const globalBtn = wrapper.findAll('.scope-btn').find((b) => b.text().includes('全局图谱'))!
    await globalBtn.trigger('click')
    expect(wrapper.find('[data-graph-node="doc:d4"]').exists()).toBe(true)

    // 类型筛选关闭「待办」
    const taskChip = wrapper.findAll('.type-chip').find((b) => b.text().includes('待办'))!
    await taskChip.trigger('click')
    expect(wrapper.find('[data-graph-node="task:t1"]').exists()).toBe(false)

    // Hover d1 高亮直接邻居 d2 / n1，其余节点淡出
    await wrapper.get('[data-graph-node="doc:d1"]').trigger('mouseenter')
    expect(wrapper.get('[data-graph-node="doc:d2"]').classes()).not.toContain('dimmed')
    expect(wrapper.get('[data-graph-node="doc:d4"]').classes()).toContain('dimmed')
    await wrapper.get('[data-graph-node="doc:d1"]').trigger('mouseleave')

    // 实时搜索命中自动选中并显示预览卡
    const input = wrapper.get('input[aria-label="搜索图谱节点"]')
    await input.setValue('架构原则')
    expect(wrapper.get('[data-graph-node="note:n1"]').classes()).toContain('matched')
    expect(wrapper.get('.node-preview-card').text()).toContain('架构原则小记')

    // #W7B-P1-2: 搜索命中时仅高亮与命中节点直接相连的边，其余无关边同步淡化（dimmed）
    const edges = wrapper.findAll('.graph-edge')
    const relatedEdges = edges.filter(
      (e) =>
        e.attributes('data-edge-source') === 'note:n1' ||
        e.attributes('data-edge-target') === 'note:n1',
    )
    const unrelatedEdges = edges.filter(
      (e) =>
        e.attributes('data-edge-source') !== 'note:n1' &&
        e.attributes('data-edge-target') !== 'note:n1',
    )
    expect(relatedEdges.length).toBeGreaterThan(0)
    expect(unrelatedEdges.length).toBeGreaterThan(0)
    expect(relatedEdges.every((e) => e.classes().includes('highlighted') && !e.classes().includes('dimmed'))).toBe(true)
    expect(unrelatedEdges.every((e) => e.classes().includes('dimmed') && !e.classes().includes('highlighted'))).toBe(true)

    // #W7B-P2-2: 预览卡「打开」为柔和主色按钮，「2 跳局部」为中性次级样式
    const previewBtns = wrapper.findAll('.preview-actions button')
    expect(previewBtns[0]!.classes()).toContain('preview-open-btn')
    expect(previewBtns[1]!.classes()).toContain('wao-button--secondary')
    expect(previewBtns[1]!.classes()).toContain('preview-local-btn')

    wrapper.unmount()
  })

  it('Wave 7C：超长标题默认画布按 11 字截断，Hover 展示完整标题', async () => {
    mockData.docs.d1!.title = '知识库双向引用关系图谱核心架构规范全称'
    const wrapper = mount(KnowledgeGraphPanel, {
      props: { focusKey: 'doc:d1' },
    })
    const node = wrapper.get('[data-graph-node="doc:d1"]')
    expect(node.get('.node-label').text()).toBe('知识库双向引用关系图…')
    expect(node.get('title').text()).toBe('知识库双向引用关系图谱核心架构规范全称')

    await node.trigger('mouseenter')
    expect(node.get('.node-label').text()).toBe('知识库双向引用关系图谱核心架构规范全称')
    await node.trigger('mouseleave')
    expect(node.get('.node-label').text()).toBe('知识库双向引用关系图…')
    wrapper.unmount()
  })

  it('滚轮缩放严格限制在 0.5x–2.2x 且卸载时清理 window 监听', async () => {
    const removeSpy = vi.spyOn(window, 'removeEventListener')
    const wrapper = mount(KnowledgeGraphPanel, {
      props: { focusKey: 'doc:d1' },
    })
    const stage = wrapper.get('.graph-stage')

    for (let i = 0; i < 20; i++) {
      await stage.trigger('wheel', { deltaY: -120 })
    }
    expect(wrapper.get('.zoom-readout').text()).toBe('220%')

    for (let i = 0; i < 30; i++) {
      await stage.trigger('wheel', { deltaY: 120 })
    }
    expect(wrapper.get('.zoom-readout').text()).toBe('50%')

    await wrapper.get('button[aria-label="居中适应画布"]').trigger('click')
    wrapper.unmount()
    expect(removeSpy).toHaveBeenCalledWith('keydown', expect.any(Function))
    expect(removeSpy).toHaveBeenCalledWith('pointermove', expect.any(Function))
  })

  it('0 连接时展示温和空态、禁用搜索/缩放/居中适应控件并将主按钮提权为柔和主色', async () => {
    mockData.docs = {
      d1: makeDoc({ id: 'd1', title: '最近一篇文档', content: { version: 1, markdown: '纯文本无双链' } }),
    }
    mockData.tasks = []

    const wrapper = mount(KnowledgeGraphPanel)
    expect(wrapper.text()).toContain('在任意文档或小记输入 [[ 引用另一篇内容，即可自动织就你的知识图谱')

    // #W7B-P2-3: 空态禁用搜索框、缩放与居中适应，保留返回阅读可用
    expect(wrapper.get('.graph-search').classes()).toContain('disabled')
    expect(wrapper.get('input[aria-label="搜索图谱节点"]').attributes('disabled')).toBeDefined()
    expect(wrapper.get('button[aria-label="缩小画布"]').attributes('disabled')).toBeDefined()
    expect(wrapper.get('.zoom-readout').classes()).toContain('disabled')
    expect(wrapper.get('button[aria-label="放大画布"]').attributes('disabled')).toBeDefined()
    expect(wrapper.get('button[aria-label="居中适应画布"]').attributes('disabled')).toBeDefined()
    expect(wrapper.get('button[aria-label="返回阅读"]').attributes('disabled')).toBeUndefined()

    const primaryEmptyBtn = wrapper.get('.graph-empty button')
    expect(primaryEmptyBtn.classes()).toContain('empty-primary-btn')
    await primaryEmptyBtn.trigger('click')
    expect(wrapper.emitted('open-node')?.[0]?.[0]).toEqual({
      type: 'doc',
      id: 'd1',
      kbId: 'kb-arch',
    })
    wrapper.unmount()
  })

  it('全局搜索快捷指令注册 > 关系图谱 并直达图谱视图', async () => {
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/todo', component: { template: '<div />' } },
        { path: '/knowledge', component: { template: '<div />' } },
      ],
    })
    await router.push('/todo')
    await router.isReady()

    const close = vi.fn()
    const commands = buildGlobalSearchCommands({ router, close })
    const matched = filterGlobalSearchCommands(commands, '> 关系图谱')
    expect(matched.some((c) => c.id === 'cmd:knowledge-graph')).toBe(true)

    matched.find((c) => c.id === 'cmd:knowledge-graph')!.execute()
    await flushPromises()
    expect(close).toHaveBeenCalledTimes(1)
    expect(router.currentRoute.value.path).toBe('/knowledge')
    expect(router.currentRoute.value.query.graph).toBe('1')
  })
})
