import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { defineComponent, h } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { createMemoryHistory, createRouter, RouterView } from 'vue-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import KbDetailView from '@/views/KbDetailView.vue'
import { useDataStore } from '@/stores/data'
import { useSessionStore } from '@/stores/session'
import { clearToasts, useToastHost } from '@/composables/toast'
import type { Doc } from '@/types'

enableAutoUnmount(afterEach)

vi.mock('@/api/notePublicShare', async (original) => ({
  ...await original<object>(),
  listNoteShares: vi.fn().mockResolvedValue([]),
  createNoteShare: vi.fn(),
  revokeNoteShare: vi.fn(),
}))
vi.mock('@/api/drawingShare', async (importOriginal) => ({
  ...await importOriginal<object>(),
  listDrawingShares: vi.fn().mockResolvedValue([]),
}))
vi.mock('@/api/board', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/board')>()
  return {
    ...actual,
    fetchDoc: vi.fn().mockResolvedValue(null),
    fetchDocs: vi.fn().mockResolvedValue([]),
    fetchNoteTags: vi.fn().mockResolvedValue([]),
    fetchDocTemplates: vi.fn().mockResolvedValue([]),
    apiDocPresence: vi.fn().mockResolvedValue({ rev: 0, peers: [], doc: null }),
    apiLeaveDoc: vi.fn().mockResolvedValue(undefined),
  }
})

/**
 * Simulates MarkdownEditor's find-panel behavior:
 * if searchTerm is ever passed via props, it renders `.find-panel` just like the real editor,
 * allowing tests to verify backlink jump NEVER triggers auto-opening of the Find/Replace overlay.
 */
const EditorWithFindGuardStub = defineComponent({
  name: 'MarkdownEditor',
  props: {
    modelValue: { type: String, default: '' },
    searchTerm: { type: String, default: '' },
    searchRequest: { type: String, default: '' },
    readonly: Boolean,
  },
  emits: ['update:modelValue', 'character-count'],
  setup(props) {
    return () => {
      const lines = (props.modelValue || '').split(/\r?\n/).filter((line) => line.trim().length > 0)
      const children = lines.map((line, index) => {
        if (line.startsWith('### ')) return h('h3', { 'data-uid': `h-${index}` }, line.slice(4))
        if (line.startsWith('## ')) return h('h2', { 'data-uid': `h-${index}` }, line.slice(3))
        if (line.startsWith('# ')) return h('h1', { 'data-uid': `h-${index}` }, line.slice(2))
        return h('p', { 'data-uid': `p-${index}` }, line)
      })
      return h('div', { class: 'doc-editor-stub', 'data-search-term': props.searchTerm || '' }, [
        props.searchTerm
          ? h('form', { class: 'find-panel', role: 'search', 'aria-label': '文内查找' }, '查找替换浮层')
          : null,
        h('div', { class: 'tiptap' }, children),
      ])
    }
  },
})

function makeRouter() {
  return createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/kb/:id', name: 'kb', component: KbDetailView },
      { path: '/knowledge', name: 'knowledge', component: { template: '<div />' } },
      { path: '/notes', name: 'notes', component: { template: '<div />' } },
    ],
  })
}

function makeDoc(patch: Partial<Doc> & { id: string; title: string }): Doc {
  return {
    author: 'm1',
    created: '2026-12-30T10:00:00',
    updated: '2026-12-31T10:00:00',
    kbId: 'kb-arch',
    folderId: 'f-arch',
    rev: 1,
    bodyLoaded: true,
    detailLoaded: true,
    blocks: [{ p: patch.title }],
    links: [],
    backlinks: [],
    ...patch,
  }
}

describe('KbDetailView 清红线与反链纯净回跳高亮（E10）', () => {
  let pinia: ReturnType<typeof createPinia>

  beforeEach(() => {
    vi.useFakeTimers()
    clearToasts()
    localStorage.clear()
    sessionStorage.clear()
    pinia = createPinia()
    setActivePinia(pinia)
    useSessionStore(pinia).accept({
      accountId: 'acc-1',
      member: { id: 'm1', name: '娃哥', initial: '娃', color: '#4358d6', role: '' },
      identities: [],
      createdAt: '2026-12-01T00:00:00',
    })
  })

  afterEach(() => {
    vi.useRealTimers()
    document.body.innerHTML = ''
  })

  it('源码门禁：KbDetailView.vue 全文件有效 backdrop-filter 计数为 0 且保留暗遮罩', () => {
    const src = readFileSync(join(process.cwd(), 'src/views/KbDetailView.vue'), 'utf8')
    expect(src).not.toMatch(/backdrop-filter\s*:(?!\s*none\b)/i)
    expect(src).toMatch(/\.modal-backdrop\s*\{[^}]*rgba\(13,\s*17,\s*35,\s*\.56\)/)
  })

  it('反链跳入命中段落后触发纯净 kb-backlink-jump-highlight，绝不自动弹出查找/替换浮层，1.8s 后自动清除', async () => {
    const data = useDataStore()
    data.loadStates.docs = 'loaded'
    data.loadStates.knowledge = 'loaded'
    data.kbs = [
      {
        id: 'kb-arch',
        name: '架构库',
        icon: 'ri-book-2-line',
        color: '#4358d6',
        project: null,
        desc: '',
        notes: false,
        folders: [{ id: 'f-arch', name: '设计', docs: ['d-target', 'd-source'] }],
      },
    ]
    data.docs['d-target'] = makeDoc({
      id: 'd-target',
      title: '零漂移渲染协议',
      content: { version: 1, document: null, markdown: '# 零漂移渲染协议\n\n核心原则正文。' },
    })
    data.docs['d-source'] = makeDoc({
      id: 'd-source',
      title: '聊天流改造方案',
      content: {
        version: 1,
        document: null,
        markdown: '# 聊天流改造方案\n\n第一段概述。\n\n具体约束详见 [零漂移渲染协议](wao://doc/d-target) 第二章。',
      },
    })

    const router = makeRouter()
    await router.push({
      path: '/kb/kb-arch',
      query: { doc: 'd-source', find: '零漂移渲染协议', findRequest: '1700000000123' },
    })
    await router.isReady()

    const wrapper = mount(RouterView, {
      attachTo: document.body,
      global: {
        plugins: [pinia, router],
        stubs: { MarkdownEditor: EditorWithFindGuardStub },
      },
    })
    await flushPromises()
    vi.advanceTimersByTime(50)
    await flushPromises()

    // 1. 严禁自动弹出查找/替换浮层
    expect(wrapper.find('.find-panel').exists()).toBe(false)
    expect(wrapper.get('.doc-editor-stub').attributes('data-search-term')).toBe('')

    // 2. 命中段落触发纯净轻高亮与 data-jump-highlighted 属性
    const highlighted = wrapper.find('.kb-backlink-jump-highlight')
    expect(highlighted.exists()).toBe(true)
    expect(highlighted.attributes('data-jump-highlighted')).toBe('true')
    expect(highlighted.text()).toContain('零漂移渲染协议')

    // 3. 1.8s 后自动淡出并清理 DOM 属性
    vi.advanceTimersByTime(1850)
    await flushPromises()
    expect(wrapper.find('.kb-backlink-jump-highlight').exists()).toBe(false)
    expect(wrapper.find('[data-jump-highlighted]').exists()).toBe(false)
  })

  it('极端兜底：未命中精确段落节点时不弹出查找/替换浮层，仅给出无干扰轻提示', async () => {
    const data = useDataStore()
    const toastHost = useToastHost()
    data.loadStates.docs = 'loaded'
    data.loadStates.knowledge = 'loaded'
    data.kbs = [
      {
        id: 'kb-arch',
        name: '架构库',
        icon: 'ri-book-2-line',
        color: '#4358d6',
        project: null,
        desc: '',
        notes: false,
        folders: [{ id: 'f-arch', name: '设计', docs: ['d-fallback'] }],
      },
    ]
    data.docs['d-fallback'] = makeDoc({
      id: 'd-fallback',
      title: '兜底测试文档',
      content: { version: 1, document: null, markdown: '# 兜底测试文档\n\n正文已重构，不含旧引用词。' },
    })

    const router = makeRouter()
    await router.push({
      path: '/kb/kb-arch',
      query: { doc: 'd-fallback', find: '不存在的旧段落关键词', findRequest: '1700000000456' },
    })
    await router.isReady()

    const wrapper = mount(RouterView, {
      attachTo: document.body,
      global: {
        plugins: [pinia, router],
        stubs: { MarkdownEditor: EditorWithFindGuardStub },
      },
    })
    await flushPromises()

    // 走完重试周期
    for (let i = 0; i < 32; i++) {
      vi.advanceTimersByTime(45)
      await flushPromises()
    }

    expect(wrapper.find('.find-panel').exists()).toBe(false)
    expect(wrapper.find('.kb-backlink-jump-highlight').exists()).toBe(false)
    expect(toastHost.items.some((item) => item.text.includes('未找到完全匹配的引用段落'))).toBe(true)
  })

  it('切换文档与组件卸载时统一清理反链与大纲高亮定时器及 DOM 残留，并支持 Esc 收起大纲浮层', async () => {
    const data = useDataStore()
    data.loadStates.docs = 'loaded'
    data.loadStates.knowledge = 'loaded'
    data.kbs = [
      {
        id: 'kb-arch',
        name: '架构库',
        icon: 'ri-book-2-line',
        color: '#4358d6',
        project: null,
        desc: '',
        notes: false,
        folders: [{ id: 'f-arch', name: '设计', docs: ['d-1', 'd-2'] }],
      },
    ]
    data.docs['d-1'] = makeDoc({
      id: 'd-1',
      title: '文档一',
      content: {
        version: 1,
        document: {
          type: 'doc',
          content: [
            { type: 'heading', attrs: { level: 1 }, content: [{ type: 'text', text: '第一章 架构总览' }] },
            { type: 'paragraph', content: [{ type: 'text', text: '这里提及了关键协议内容。' }] },
          ],
        },
        markdown: '# 第一章 架构总览\n\n这里提及了关键协议内容。',
      },
    })
    data.docs['d-2'] = makeDoc({
      id: 'd-2',
      title: '文档二',
      content: { version: 1, document: null, markdown: '# 文档二\n\n另一篇文档正文。' },
    })

    const router = makeRouter()
    await router.push({
      path: '/kb/kb-arch',
      query: { doc: 'd-1', find: '关键协议内容', findRequest: '1700000000789' },
    })
    await router.isReady()

    const wrapper = mount(RouterView, {
      attachTo: document.body,
      global: {
        plugins: [pinia, router],
        stubs: { MarkdownEditor: EditorWithFindGuardStub },
      },
    })
    await flushPromises()
    vi.advanceTimersByTime(50)
    await flushPromises()

    expect(wrapper.find('.kb-backlink-jump-highlight').exists()).toBe(true)

    // 打开大纲并通过工作区 Esc 收起
    const outlineBtn = wrapper.find('[aria-label="文档大纲"]')
    if (outlineBtn.exists() && !wrapper.find('.toc').exists()) {
      await outlineBtn.trigger('click')
      await flushPromises()
    }
    expect(wrapper.find('.toc').exists()).toBe(true)

    const tocItems = wrapper.findAll('.toc-item')
    expect(tocItems.length).toBeGreaterThanOrEqual(1)
    await tocItems[0]!.trigger('click')
    await flushPromises()
    expect(wrapper.find('.kb-outline-jump-highlight').exists()).toBe(true)

    // 工作区按 Esc 收起大纲栏
    await wrapper.get('.kb-detail').trigger('keydown', { key: 'Escape' })
    await flushPromises()
    expect(wrapper.find('.toc').exists()).toBe(false)

    // 切换文档时应彻底清理反链与大纲高亮及定时器
    const clearTimeoutSpy = vi.spyOn(globalThis, 'clearTimeout')
    await router.push({ path: '/kb/kb-arch', query: { doc: 'd-2' } })
    await flushPromises()
    expect(clearTimeoutSpy).toHaveBeenCalled()
    expect(wrapper.find('.kb-backlink-jump-highlight').exists()).toBe(false)
    expect(wrapper.find('.kb-outline-jump-highlight').exists()).toBe(false)

    // 卸载时无残留报错
    wrapper.unmount()
    vi.advanceTimersByTime(2500)
  })
})
