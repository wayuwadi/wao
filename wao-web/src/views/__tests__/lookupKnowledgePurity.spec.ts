import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import { reactive } from 'vue'
import LookupView from '@/views/LookupView.vue'
import KnowledgeView from '@/views/KnowledgeView.vue'
import { lookup, searchWords, type Word } from '@/api/lookup'
import { useDataStore } from '@/stores/data'
import type { KnowledgeBase } from '@/types'

enableAutoUnmount(afterEach)

const mockRoute = reactive<{ path: string; fullPath: string; query: Record<string, string> }>({
  path: '/lookup',
  fullPath: '/lookup',
  query: {},
})

vi.mock('vue-router', async (original) => {
  const actual = await original<typeof import('vue-router')>()
  return {
    ...actual,
    useRoute: () => mockRoute,
  }
})

vi.mock('@/api/lookup', () => ({
  lookup: vi.fn(),
  bookmarkWord: vi.fn(),
  retryWord: vi.fn(),
  searchWords: vi.fn(),
  updateWord: vi.fn(),
}))

const sampleWord: Word = {
  id: 'w-purity-1',
  term: 'clarity',
  meaning: 'n. 清晰；明晰。搭配：visual clarity 视觉清晰度',
  hits: 4,
  mastered: false,
  lastSeen: '2026-12-31T10:00:00',
  firstSeen: '2026-12-20',
  revision: 1,
}

function makeKb(patch: Partial<KnowledgeBase> & Pick<KnowledgeBase, 'id' | 'name'>): KnowledgeBase {
  return {
    icon: 'ri-book-2-line',
    color: '#4358D6',
    project: null,
    desc: '团队设计规范与记录',
    group: 'g1',
    perm: '仅自己',
    folders: [{ id: `${patch.id}-f1`, name: '目录', docs: [] }],
    ...patch,
  }
}

describe('E78 LookupView & KnowledgeView 纯净减噪与单焦点聚焦', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    localStorage.clear()
    setActivePinia(createPinia())
    mockRoute.path = '/lookup'
    mockRoute.fullPath = '/lookup'
    mockRoute.query = {}
    vi.mocked(searchWords).mockResolvedValue([sampleWord])
    vi.mocked(lookup).mockResolvedValue({
      word: sampleWord,
      ipa: '/ˈklærəti/',
      answer: sampleWord.meaning,
      pending: false,
    })
  })

  afterEach(() => {
    document.body.innerHTML = ''
  })

  it('LookupView 移除技术自嗨提示条与冗余隐私文案，仅保留唯一品牌蓝主按钮', async () => {
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/lookup', component: LookupView },
        { path: '/settings', component: { template: '<div />' } },
      ],
    })
    await router.push('/lookup')
    await router.isReady()

    const wrapper = mount(LookupView, {
      attachTo: document.body,
      global: { plugins: [router] },
    })
    await flushPromises()

    expect(wrapper.find('.page-head .hint').exists()).toBe(false)
    expect(wrapper.find('.book-head .privacy').exists()).toBe(false)
    expect(wrapper.text()).not.toContain('AI 翻译 · 自动收录')
    expect(wrapper.text()).not.toContain('仅自己可见')

    const primaryButtons = wrapper.findAll('.wao-button--primary')
    expect(primaryButtons).toHaveLength(1)
    expect(primaryButtons[0]!.text()).toContain('查询')
  })

  it('LookupView 支持 / 快捷聚焦（不劫持输入框）与查词/单词本搜索一键清空', async () => {
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [{ path: '/lookup', component: LookupView }],
    })
    await router.push('/lookup')
    await router.isReady()

    const wrapper = mount(LookupView, {
      attachTo: document.body,
      global: { plugins: [router] },
    })
    await flushPromises()

    const textarea = wrapper.get<HTMLTextAreaElement>('textarea').element
    const wordbookSearch = wrapper.get<HTMLInputElement>('.search input[type="search"]').element

    // 非输入态按 / 聚焦主查词框
    document.body.focus()
    window.dispatchEvent(new KeyboardEvent('keydown', { key: '/', cancelable: true }))
    expect(document.activeElement).toBe(textarea)

    // 在单词本搜索框中输入 / 时绝不劫持焦点
    wordbookSearch.focus()
    wordbookSearch.dispatchEvent(
      new KeyboardEvent('keydown', { key: '/', bubbles: true, cancelable: true }),
    )
    expect(document.activeElement).toBe(wordbookSearch)

    // 主输入框一键清空
    await wrapper.get('textarea').setValue('focus test')
    await wrapper.get('[aria-label="清空输入"]').trigger('click')
    expect(textarea.value).toBe('')

    // 单词本搜索框一键清空
    await wrapper.get('.search input[type="search"]').setValue('clarity')
    await wrapper.get('.search [aria-label="清空搜索"]').trigger('click')
    expect(wordbookSearch.value).toBe('')
  })

  it('KnowledgeView 顶栏单行紧凑（左标题 + 中检索 + 右唯一主按钮），去除复述副标题与嵌套检索壳', async () => {
    const data = useDataStore()
    data.loadStates.knowledge = 'loaded'
    data.myGroups = [
      { id: 'g1', name: '常用资料' },
      { id: 'g2', name: '空分组' },
    ]
    data.kbs = [
      makeKb({ id: 'kb-1', name: '前端工程手册', perm: '成员可编辑' }),
      makeKb({ id: 'kb-2', name: '个人读书笔记', perm: '仅自己' }),
    ]

    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/knowledge', component: KnowledgeView },
        { path: '/kb/:id', component: { template: '<div />' } },
      ],
    })
    await router.push('/knowledge')
    await router.isReady()

    const wrapper = mount(KnowledgeView, {
      attachTo: document.body,
      global: { plugins: [router] },
    })
    await flushPromises()

    expect(wrapper.find('.ktip').exists()).toBe(false)
    expect(wrapper.find('.kb-discovery').exists()).toBe(false)
    expect(wrapper.text()).not.toContain('按知识库组织文档；任务可关联具体文档')

    const topBar = wrapper.get('header.ktop')
    expect(topBar.get('h1.ktitle').text()).toBe('知识库')
    expect(topBar.find('.kb-search input').exists()).toBe(true)
    expect(topBar.findAll('.btn-primary')).toHaveLength(1)
    expect(topBar.get('.btn-primary').text()).toContain('新建知识库')

    expect(wrapper.get('.kgroup-empty').text()).toBe('当前分组暂无知识库')

    // 搜索 + 一键清空 + 范围切换不回归
    await topBar.get('.kb-search input').setValue('读书')
    expect(wrapper.findAll('.kb-card')).toHaveLength(1)
    await topBar.get('.kb-search [aria-label="清空搜索"]').trigger('click')
    expect(wrapper.findAll('.kb-card')).toHaveLength(2)

    await wrapper.findAll('.kb-scopes button')[1]!.trigger('click')
    expect(wrapper.findAll('.kb-card')).toHaveLength(1)
    expect(wrapper.get('.kb-result-count').text()).toBe('1 个知识库')
  })

  it('双视图严守性能与生命周期红线：0 backdrop-filter、0 will-change、0 无限动画、卸载清理监听与定时器', () => {
    const lookupSrc = readFileSync(resolve(__dirname, '../LookupView.vue'), 'utf8')
    const knowledgeSrc = readFileSync(resolve(__dirname, '../KnowledgeView.vue'), 'utf8')

    for (const src of [lookupSrc, knowledgeSrc]) {
      expect(src).not.toMatch(/backdrop-filter\s*:/i)
      expect(src).not.toMatch(/will-change\s*:/i)
      expect(src).not.toMatch(/animation[^;{}]*infinite/i)
    }

    expect(lookupSrc).toContain('onBeforeUnmount')
    expect(lookupSrc).toContain('clearTimeout(timer)')
    expect(lookupSrc).toContain("window.removeEventListener('keydown', onSlashFocusKeydown)")
  })
})
