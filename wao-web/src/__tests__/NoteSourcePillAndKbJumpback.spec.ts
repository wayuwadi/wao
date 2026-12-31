import { defineComponent, h } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { createMemoryHistory, createRouter, RouterView } from 'vue-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import NoteSourcePill, { extractNoteSources, type NoteWithSourceConversation } from '@/components/notes/NoteSourcePill.vue'
import NotesView from '@/views/NotesView.vue'
import KbDetailView from '@/views/KbDetailView.vue'
import { useDataStore } from '@/stores/data'
import { useSessionStore } from '@/stores/session'
import { useConversations } from '@/stores/conversations'
import type { Doc } from '@/types'

enableAutoUnmount(afterEach)

vi.mock('@/api/notePublicShare', async (original) => ({
  ...await original<object>(),
  listNoteShares: vi.fn().mockResolvedValue([]),
  createNoteShare: vi.fn(),
  revokeNoteShare: vi.fn(),
}))
vi.mock('@/api/noteDiscoveries', () => ({
  fetchDiscoveryCurrent: vi.fn().mockResolvedValue({ discovery: null, automationState: 'OFF', revision: '' }),
  fetchDiscoveryPage: vi.fn().mockResolvedValue({ items: [], nextCursor: null }),
  fetchDiscoverySource: vi.fn(),
  feedbackDiscovery: vi.fn(),
  clearDiscoveryLegacyCache: vi.fn(),
}))
vi.mock('@/api/noteAiWorkflows', () => ({
  fetchNoteAiWorkflows: vi.fn().mockResolvedValue([]),
  retryNoteAiWorkflow: vi.fn(),
  startSavedNoteStage: vi.fn(),
}))
vi.mock('@/api/noteAiCompanion', async (importOriginal) => ({
  ...await importOriginal<object>(),
  saveCompanionDraft: vi.fn(),
  fetchAiReceipts: vi.fn().mockResolvedValue([]),
  fetchAiResults: vi.fn().mockResolvedValue({ items: [], attempts: [] }),
}))
vi.mock('@/api/favorites', () => ({
  fetchPreference: vi.fn().mockResolvedValue('[]'),
  savePreference: vi.fn().mockResolvedValue(undefined),
}))
vi.mock('@/api/notePolishVersions', () => ({
  fetchNotePolishVersions: vi.fn().mockResolvedValue([]),
  saveNotePolishVersion: vi.fn(),
}))
vi.mock('@/api/noteOriginals', () => ({
  freezeNoteAiInput: vi.fn().mockResolvedValue({ snapshotId: 'snapshot', overviewImageUrl: null }),
  retainNoteAiResult: vi.fn().mockResolvedValue(undefined),
  fetchNoteOriginals: vi.fn().mockResolvedValue({ before: null, initial: null, explanation: '', appliedRev: null }),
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

/** Renders markdown lines as .tiptap headings/paragraphs so jump-scroll and outline highlight can be tested directly. */
const RichPreviewStub = defineComponent({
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
        if (line.startsWith('### ')) {
          return h('h3', { 'data-uid': `h-${index}` }, line.slice(4))
        }
        if (line.startsWith('## ')) {
          return h('h2', { 'data-uid': `h-${index}` }, line.slice(3))
        }
        if (line.startsWith('# ')) {
          return h('h1', { 'data-uid': `h-${index}` }, line.slice(2))
        }
        return h('p', { 'data-uid': `p-${index}` }, line)
      })
      return h('div', { class: 'doc-editor-stub' }, [
        h('div', { class: 'tiptap' }, children),
      ])
    }
  },
})

function makeRouter(kbComponent: object = { template: '<div />' }) {
  return createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/notes', name: 'notes', component: { template: '<div />' } },
      { path: '/kb/:id', name: 'kb', component: kbComponent },
      { path: '/knowledge', name: 'knowledge', component: { template: '<div />' } },
      { path: '/communication', name: 'communication', component: { template: '<div />' } },
      { path: '/reading', name: 'reading', component: { template: '<div />' } },
    ],
  })
}

function makeDoc(patch: Partial<NoteWithSourceConversation> & { id: string; title: string }): NoteWithSourceConversation {
  return {
    author: 'm1',
    created: '2026-12-30T10:00:00',
    updated: '2026-12-31T10:00:00',
    kbId: 'kb-notes',
    folderId: 'f-notes',
    rev: 1,
    bodyLoaded: true,
    detailLoaded: true,
    blocks: [{ p: patch.title }],
    links: [],
    backlinks: [],
    ...patch,
  }
}

describe('NoteSourcePill 小记来源回跳胶囊', () => {
  beforeEach(() => {
    localStorage.clear()
    sessionStorage.clear()
    const pinia = createPinia()
    setActivePinia(pinia)
    useSessionStore(pinia).accept({
      accountId: 'acc-1',
      member: { id: 'm1', name: '娃哥', initial: '娃', color: '#4358d6', role: '' },
      identities: [],
      createdAt: '2026-12-01T00:00:00',
    })
  })

  it('无来源时不渲染任何节点也不占用空间', async () => {
    const router = makeRouter()
    await router.push('/notes')
    await router.isReady()

    const plainNote = makeDoc({
      id: 'n-plain',
      title: '普通随手小记',
      content: { version: 1, document: null, markdown: '今天记录一条普通想法' },
    })

    const wrapper = mount(NoteSourcePill, {
      props: { note: plainNote },
      global: { plugins: [router] },
    })
    await flushPromises()

    expect(wrapper.find('[data-testid="note-source-pill-row"]').exists()).toBe(false)
    expect(wrapper.html()).toBe('<!--v-if-->')
  })

  it('识别 sourceConversation 来源并点击跳转 /communication?room=&message=', async () => {
    const conversations = useConversations()
    conversations.state = {
      ...conversations.state,
      rooms: [
        {
          id: 'room-team-1',
          title: '产品架构讨论',
          kind: 'group',
          unread: 0,
          lastSeq: 120,
          members: ['m1'],
        } as never,
      ],
    }

    const router = makeRouter()
    await router.push('/notes')
    await router.isReady()

    const chatNote = makeDoc({
      id: 'n-chat',
      title: '聊天转存小记',
      sourceConversation: { roomId: 'room-team-1', seqs: [88, 89] },
      content: { version: 1, document: null, markdown: '确认本周上线前先完成回归验证' },
    })

    const wrapper = mount(NoteSourcePill, {
      props: { note: chatNote },
      global: { plugins: [router] },
    })
    await flushPromises()

    const btn = wrapper.find('[data-testid="note-source-pill-conversation"]')
    expect(btn.exists()).toBe(true)
    expect(btn.text()).toContain('产品架构讨论')
    expect(btn.text()).toContain('跳回上下文')

    await btn.trigger('click')
    await flushPromises()

    expect(wrapper.emitted('navigate')).toHaveLength(1)
    expect(router.currentRoute.value.path).toBe('/communication')
    expect(router.currentRoute.value.query).toEqual({
      room: 'room-team-1',
      message: '88',
    })
  })

  it('识别正文中的 /reading?book=&note= 书摘链接并点击跳转书摘定位', async () => {
    const router = makeRouter()
    await router.push('/notes')
    await router.isReady()

    const readingNote = makeDoc({
      id: 'n-reading',
      title: '书摘 · 《原则》',
      content: {
        version: 1,
        document: null,
        markdown: '> 痛苦 + 反思 = 进步\n\n——摘自[《原则》 · 生活原则](/reading?book=book-901&note=excerpt-42)',
      },
    })

    const wrapper = mount(NoteSourcePill, {
      props: { note: readingNote },
      global: { plugins: [router] },
    })
    await flushPromises()

    const btn = wrapper.find('[data-testid="note-source-pill-reading"]')
    expect(btn.exists()).toBe(true)
    expect(btn.text()).toContain('《原则》 · 生活原则')
    expect(btn.text()).toContain('回到书摘')

    await btn.trigger('click')
    await flushPromises()

    expect(router.currentRoute.value.path).toBe('/reading')
    expect(router.currentRoute.value.query).toEqual({
      book: 'book-901',
      note: 'excerpt-42',
    })
  })

  it('同时支持富文本文档 link mark 提取与聊天/书摘双来源去重', () => {
    const sources = extractNoteSources({
      sourceConversation: { roomId: 'room-1', seqs: [15], roomTitle: '娃弟' },
      markdown: '同步记录 [原消息](/communication?room=room-1&message=15)',
      document: {
        type: 'doc',
        content: [
          {
            type: 'paragraph',
            content: [
              {
                type: 'text',
                text: '《深度工作》 · 第一章',
                marks: [{ type: 'link', attrs: { href: '/reading?book=bk-7&note=ex-3' } }],
              },
            ],
          },
        ],
      },
    })

    expect(sources).toHaveLength(2)
    expect(sources[0]).toMatchObject({ kind: 'conversation', roomId: 'room-1', seq: 15, roomTitle: '娃弟' })
    expect(sources[1]).toMatchObject({ kind: 'reading', bookId: 'bk-7', noteId: 'ex-3', label: '《深度工作》 · 第一章' })
  })
})

describe('NotesView 与 KbDetailView 反链定位及大纲轻高亮', () => {
  let pinia: ReturnType<typeof createPinia>

  beforeEach(() => {
    vi.useFakeTimers()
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

  it('NotesView 渲染小记来源胶囊，点击反链自动携带 find + findRequest 跳转', async () => {
    const data = useDataStore()
    data.loadStates.docs = 'loaded'
    data.loadStates.knowledge = 'loaded'
    data.kbs = [
      { id: 'kb-notes', name: '小记', icon: 'ri-sticky-note-line', color: '#4358d6', project: null, desc: '', notes: true, folders: [{ id: 'f-notes', name: '默认', docs: ['n-target'] }] },
      { id: 'kb-arch', name: '架构库', icon: 'ri-book-2-line', color: '#4358d6', project: null, desc: '', notes: false, folders: [{ id: 'f-arch', name: '设计', docs: ['d-ref'] }] },
    ]
    const targetNote = makeDoc({
      id: 'n-target',
      title: '缓存架构笔记',
      sourceConversation: { roomId: 'room-dev', seqs: [204], roomTitle: '前端联调群' },
      content: { version: 1, document: null, markdown: '缓存分层策略总结\n\n——摘自[《数据密集型应用系统设计》](/reading?book=ddia&note=hl-9)' },
    })
    const referencingDoc = makeDoc({
      id: 'd-ref',
      kbId: 'kb-arch',
      folderId: 'f-arch',
      title: '性能优化总览',
      content: { version: 1, document: null, markdown: '背景说明\n\n详见 [缓存架构笔记](wao://note/n-target) 的关键结论。' },
    })
    data.docs['n-target'] = targetNote as Doc
    data.docs['d-ref'] = referencingDoc as Doc

    const router = makeRouter()
    await router.push('/notes')
    await router.isReady()

    const wrapper = mount(NotesView, {
      attachTo: document.body,
      global: {
        plugins: [pinia, router],
        stubs: { MarkdownEditor: RichPreviewStub },
      },
    })
    await flushPromises()

    expect(wrapper.find('[data-testid="note-source-pill-conversation"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="note-source-pill-reading"]').exists()).toBe(true)

    const backlinkBtn = wrapper.find('.note-bl-item')
    expect(backlinkBtn.exists()).toBe(true)
    await backlinkBtn.trigger('click')
    await flushPromises()

    expect(router.currentRoute.value.path).toBe('/kb/kb-arch')
    expect(router.currentRoute.value.query.doc).toBe('d-ref')
    expect(router.currentRoute.value.query.find).toBe('缓存架构笔记')
    expect(typeof router.currentRoute.value.query.findRequest).toBe('string')
    expect(String(router.currentRoute.value.query.findRequest).length).toBeGreaterThan(0)
  })

  it('NotesView 接收 find + findRequest 跳入时轻高亮引用段落 1.8s 后清除', async () => {
    const data = useDataStore()
    data.loadStates.docs = 'loaded'
    data.loadStates.knowledge = 'loaded'
    data.kbs = [
      { id: 'kb-notes', name: '小记', icon: 'ri-sticky-note-line', color: '#4358d6', project: null, desc: '', notes: true, folders: [{ id: 'f-notes', name: '默认', docs: ['n-jump'] }] },
    ]
    data.docs['n-jump'] = makeDoc({
      id: 'n-jump',
      title: '反链跳入小记',
      content: {
        version: 1,
        document: null,
        markdown: '首段背景记录。\n\n这里引用了 [零漂移渲染协议](wao://doc/d-a) 的完整约束。',
      },
    }) as Doc

    const router = makeRouter()
    await router.push({
      path: '/notes',
      query: { note: 'n-jump', find: '零漂移渲染协议', findRequest: '1700000000000' },
    })
    await router.isReady()

    const wrapper = mount(NotesView, {
      attachTo: document.body,
      global: {
        plugins: [pinia, router],
        stubs: { MarkdownEditor: RichPreviewStub },
      },
    })
    await flushPromises()
    vi.advanceTimersByTime(50)
    await flushPromises()

    const highlighted = wrapper.find('.note-backlink-jump-highlight')
    expect(highlighted.exists()).toBe(true)
    expect(highlighted.attributes('data-jump-highlighted')).toBe('true')
    expect(highlighted.text()).toContain('零漂移渲染协议')

    vi.advanceTimersByTime(1850)
    await flushPromises()
    expect(wrapper.find('.note-backlink-jump-highlight').exists()).toBe(false)
  })

  it('KbDetailView 点击反链携带 find + findRequest，跳入文档后段落轻高亮 1.8s 并自动清除', async () => {
    const data = useDataStore()
    data.loadStates.docs = 'loaded'
    data.loadStates.knowledge = 'loaded'
    data.kbs = [
      { id: 'kb-arch', name: '架构库', icon: 'ri-book-2-line', color: '#4358d6', project: null, desc: '', notes: false, folders: [{ id: 'f-arch', name: '设计', docs: ['d-a', 'd-b'] }] },
    ]
    data.docs['d-a'] = makeDoc({
      id: 'd-a',
      kbId: 'kb-arch',
      folderId: 'f-arch',
      title: '零漂移渲染协议',
      content: { version: 1, document: null, markdown: '# 零漂移渲染协议\n\n核心原则正文。' },
    }) as Doc
    data.docs['d-b'] = makeDoc({
      id: 'd-b',
      kbId: 'kb-arch',
      folderId: 'f-arch',
      title: '聊天流改造方案',
      content: {
        version: 1,
        document: null,
        markdown: '# 聊天流改造方案\n\n第一段普通说明。\n\n具体落地方案参考 [零漂移渲染协议](wao://doc/d-a) 第三节。',
      },
    }) as Doc

    const router = makeRouter(KbDetailView)
    await router.push({ path: '/kb/kb-arch', query: { doc: 'd-a' } })
    await router.isReady()

    const wrapper = mount(RouterView, {
      attachTo: document.body,
      global: {
        plugins: [pinia, router],
        stubs: { MarkdownEditor: RichPreviewStub },
      },
    })
    await flushPromises()

    const backlinkBtn = wrapper.find('.bl-row')
    expect(backlinkBtn.exists()).toBe(true)
    await backlinkBtn.trigger('click')
    await flushPromises()

    expect(router.currentRoute.value.path).toBe('/kb/kb-arch')
    expect(router.currentRoute.value.query.doc).toBe('d-b')
    expect(router.currentRoute.value.query.find).toBe('零漂移渲染协议')
    expect(router.currentRoute.value.query.findRequest).toBeTruthy()

    await flushPromises()
    vi.advanceTimersByTime(50)
    await flushPromises()

    const highlighted = wrapper.find('.kb-backlink-jump-highlight')
    expect(highlighted.exists()).toBe(true)
    expect(highlighted.attributes('data-jump-highlighted')).toBe('true')
    expect(highlighted.text()).toContain('零漂移渲染协议')

    vi.advanceTimersByTime(1850)
    await flushPromises()
    expect(wrapper.find('.kb-backlink-jump-highlight').exists()).toBe(false)
  })

  it('KbDetailView 大纲点击跳转标题提供 1.5s 轻高亮，重复点击重置且卸载零泄漏', async () => {
    const data = useDataStore()
    data.loadStates.docs = 'loaded'
    data.loadStates.knowledge = 'loaded'
    data.kbs = [
      { id: 'kb-arch', name: '架构库', icon: 'ri-book-2-line', color: '#4358d6', project: null, desc: '', notes: false, folders: [{ id: 'f-arch', name: '设计', docs: ['d-outline'] }] },
    ]
    data.docs['d-outline'] = makeDoc({
      id: 'd-outline',
      kbId: 'kb-arch',
      folderId: 'f-arch',
      title: '大纲高亮测试文档',
      content: {
        version: 1,
        document: {
          type: 'doc',
          content: [
            { type: 'heading', attrs: { level: 1 }, content: [{ type: 'text', text: '一、背景目标' }] },
            { type: 'paragraph', content: [{ type: 'text', text: '背景说明段落' }] },
            { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: '二、性能红线' }] },
            { type: 'paragraph', content: [{ type: 'text', text: '性能红线段落' }] },
          ],
        },
        markdown: '# 一、背景目标\n\n背景说明段落\n\n## 二、性能红线\n\n性能红线段落',
      },
    }) as Doc

    const router = makeRouter(KbDetailView)
    await router.push({ path: '/kb/kb-arch', query: { doc: 'd-outline' } })
    await router.isReady()

    const wrapper = mount(RouterView, {
      attachTo: document.body,
      global: {
        plugins: [pinia, router],
        stubs: { MarkdownEditor: RichPreviewStub },
      },
    })
    await flushPromises()
    vi.advanceTimersByTime(50)
    await flushPromises()

    // Ensure outline panel is open if not already
    if (!wrapper.findAll('.toc-item').length) {
      const toggle = wrapper.find('.outline-toggle')
      if (toggle.exists()) {
        await toggle.trigger('click')
        await flushPromises()
      }
    }
    const tocButtons = wrapper.findAll('.toc-item')
    expect(tocButtons.length).toBeGreaterThanOrEqual(2)

    await tocButtons[0]!.trigger('click')
    await flushPromises()

    let highlightedHeading = wrapper.find('.kb-outline-jump-highlight')
    expect(highlightedHeading.exists()).toBe(true)
    expect(highlightedHeading.attributes('data-outline-highlighted')).toBe('true')
    expect(highlightedHeading.text()).toContain('一、背景目标')

    // Repeat click on second heading after 800ms should switch immediately and reset timer
    vi.advanceTimersByTime(800)
    await tocButtons[1]!.trigger('click')
    await flushPromises()

    const allHighlighted = wrapper.findAll('.kb-outline-jump-highlight')
    expect(allHighlighted).toHaveLength(1)
    expect(allHighlighted[0]!.text()).toContain('二、性能红线')

    // Still highlighted at +1000ms (1800ms since first click, 1000ms since second click)
    vi.advanceTimersByTime(1000)
    expect(wrapper.find('.kb-outline-jump-highlight').exists()).toBe(true)

    // Cleared after 1500ms from second click
    vi.advanceTimersByTime(600)
    expect(wrapper.find('.kb-outline-jump-highlight').exists()).toBe(false)

    // Trigger again and unmount before timer fires -> should clear cleanly without errors
    const clearTimeoutSpy = vi.spyOn(globalThis, 'clearTimeout')
    await tocButtons[0]!.trigger('click')
    await flushPromises()
    expect(wrapper.find('.kb-outline-jump-highlight').exists()).toBe(true)
    wrapper.unmount()
    expect(clearTimeoutSpy).toHaveBeenCalled()
    vi.advanceTimersByTime(2000)
  })
})
