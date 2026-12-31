import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { reactive } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const routeState = reactive({
  params: {
    id: 'doc-1',
    token: 'ns_' + 'a'.repeat(43),
    subId: undefined as string | undefined,
  },
  query: {} as Record<string, string | undefined>,
  hash: '#' + 'ds_' + 'a'.repeat(43),
})

const copyToClipboardMock = vi.fn(async (..._args: unknown[]) => true)
const readPublicNoteMock = vi.fn()
const apiShareTaskMock = vi.fn()
const apiShareSubMock = vi.fn()
const readSharedDrawingMock = vi.fn()
const fetchBundleMock = vi.fn()

vi.mock('vue-router', () => ({ useRoute: () => routeState }))
vi.mock('@/utils/clipboard', () => ({ copyToClipboard: (...args: unknown[]) => copyToClipboardMock(...args) }))
vi.mock('@/composables/toast', () => ({ toast: vi.fn() }))
vi.mock('@/api/notePublicShare', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/notePublicShare')>()
  return { ...actual, readPublicNote: (...args: unknown[]) => readPublicNoteMock(...args) }
})
vi.mock('@/api/board', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/board')>()
  return {
    ...actual,
    apiShareTask: (...args: unknown[]) => apiShareTaskMock(...args),
    apiShareSub: (...args: unknown[]) => apiShareSubMock(...args),
  }
})
vi.mock('@/api/publicDrawing', () => ({
  readSharedDrawing: (...args: unknown[]) => readSharedDrawingMock(...args),
}))
vi.mock('@/api/materials', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/materials')>()
  return { ...actual, fetchBundle: (...args: unknown[]) => fetchBundleMock(...args) }
})
vi.mock('@/components/drawings/SharedDrawingCanvas.vue', () => ({
  default: { template: '<div class="mock-canvas" />' },
}))

import ShareDocView from '@/views/ShareDocView.vue'
import ShareDrawingView from '@/views/ShareDrawingView.vue'
import ShareTaskView from '@/views/ShareTaskView.vue'
import MaterialShareView from '@/views/MaterialShareView.vue'

enableAutoUnmount(afterEach)

const SHARE_VIEWS = [
  'ShareDocView.vue',
  'ShareDrawingView.vue',
  'ShareTaskView.vue',
  'MaterialShareView.vue',
] as const

describe('E79 四大对外分享落地页纯净阅读与性能守卫', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    routeState.params.id = 'doc-1'
    routeState.params.token = 'ns_' + 'a'.repeat(43)
    routeState.params.subId = undefined
    routeState.query = {}
    routeState.hash = '#' + 'ds_' + 'a'.repeat(43)
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('静态守卫：4 个分享页 0 backdrop-filter、0 will-change、0 无限动画、去冗余文案且使用高对比度文本令牌', () => {
    for (const file of SHARE_VIEWS) {
      const src = readFileSync(resolve(__dirname, '..', file), 'utf8')
      expect(src, `${file} 不得包含 backdrop-filter`).not.toMatch(/backdrop-filter/i)
      expect(src, `${file} 不得包含 will-change`).not.toMatch(/will-change/i)
      expect(src, `${file} 不得包含无限循环动画`).not.toMatch(/@keyframes|\binfinite\b/i)
      expect(src, `${file} 应统一使用 WaoLogo`).toContain('WaoLogo')
      expect(src, `${file} 应在 onBeforeUnmount 清理 copyTimer`).toContain('clearTimeout(copyTimer)')
      expect(src, `${file} 不得残留冗余自嗨/免责横幅文案`).not.toMatch(
        /要交给 AI|它一次请求就能读到全文|请确认来源可信后再打开文件|分享人可随时停用此链接/,
      )
      expect(src, `${file} 不得使用低对比度 weak/faint 文本令牌`).not.toMatch(/--wao-text-(?:weak|faint)\b/)
    }
  })

  it('ShareDocView：单焦点顶栏、复制反馈定时清理与友好失效态', async () => {
    vi.useFakeTimers()
    const clearTimeoutSpy = vi.spyOn(globalThis, 'clearTimeout')
    readPublicNoteMock.mockResolvedValueOnce({
      doc: {
        id: 'd-1',
        title: '季度复盘文档',
        note: false,
        kbId: 'kb-1',
        updated: '2026-12-30T10:00:00Z',
        md: '## 结论\n保持聚焦与克制。',
      },
      expiresAt: new Date(Date.now() + 3600_000).toISOString(),
    })

    const wrapper = mount(ShareDocView)
    await flushPromises()

    expect(wrapper.findAll('.share-primary-link, .wao-button--primary')).toHaveLength(1)
    expect(wrapper.text()).not.toContain('要交给 AI')
    expect(wrapper.get('.title').text()).toBe('季度复盘文档')

    const copyBtn = wrapper.findAll('button').find((b) => b.text().includes('复制 Markdown'))
    expect(copyBtn).toBeDefined()
    await copyBtn!.trigger('click')
    await flushPromises()
    expect(copyBtn!.text()).toContain('已复制')

    wrapper.unmount()
    expect(clearTimeoutSpy).toHaveBeenCalled()

    readPublicNoteMock.mockRejectedValueOnce(Object.assign(new Error('HTTP 404 Not Found'), { status: 404 }))
    const expired = mount(ShareDocView)
    await flushPromises()
    expect(expired.get('[role="alert"]').text()).toContain('已撤销或已到期')
    expect(expired.get('[role="alert"]').text()).not.toContain('404')
  })

  it('ShareTaskView：单焦点顶栏、中性元信息标签、无加载旋转动画与友好失效态', async () => {
    vi.useFakeTimers()
    const clearTimeoutSpy = vi.spyOn(globalThis, 'clearTimeout')
    apiShareTaskMock.mockResolvedValueOnce({
      kind: 'task',
      id: 't-1',
      subId: null,
      title: '完成分享页视觉收口',
      status: '进行中',
      pr: 'P1',
      due: '2026-12-31',
      projectId: 'p-1',
      project: 'WAO 体验优化',
      desc: '统一四个公开落地页的顶栏与排版。',
      images: [],
      subs: [{ id: 's-1', text: '核验双主题对比度', done: true }],
      pdcaCycles: [],
    })

    const wrapper = mount(ShareTaskView)
    await flushPromises()

    expect(wrapper.findAll('.share-primary-link, .wao-button--primary')).toHaveLength(1)
    expect(wrapper.findAll('.share-meta-tag').length).toBeGreaterThanOrEqual(4)
    expect(wrapper.text()).not.toContain('要交给 AI')

    const copyBtn = wrapper.findAll('button').find((b) => b.text().includes('复制 Markdown'))
    await copyBtn!.trigger('click')
    await flushPromises()
    expect(copyBtn!.text()).toContain('已复制')

    wrapper.unmount()
    expect(clearTimeoutSpy).toHaveBeenCalled()

    apiShareTaskMock.mockRejectedValueOnce(Object.assign(new Error('HTTP 410 Gone'), { status: 410 }))
    const expired = mount(ShareTaskView)
    await flushPromises()
    expect(expired.get('[role="alert"]').text()).toContain('分享链接已失效')
    expect(expired.get('[role="alert"]').text()).not.toContain('410')
  })

  it('ShareDrawingView：统一顶栏、复制链接定时清理与失效空态', async () => {
    vi.useFakeTimers()
    const clearTimeoutSpy = vi.spyOn(globalThis, 'clearTimeout')
    vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
    readSharedDrawingMock.mockResolvedValueOnce({
      title: '系统拓扑草图',
      revision: 1,
      updatedAt: '2026-12-31T08:00:00Z',
      expiresAt: null,
      scene: {
        type: 'wao-drawio',
        version: 1,
        xml: '<mxfile><diagram id="p1" name="Page-1"><mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/></root></mxGraphModel></diagram></mxfile>',
        previewSvg: '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="60"><rect width="120" height="60"/></svg>',
        previewPng: '',
        stats: { nodeCount: 1, edgeCount: 0, pageCount: 1 },
        extractedText: [],
        appState: {},
        elements: [],
        files: {},
      },
    })

    const wrapper = mount(ShareDrawingView)
    await flushPromises()

    expect(wrapper.findAll('.wao-button--primary').length).toBeLessThanOrEqual(1)
    expect(wrapper.get('h1').text()).toBe('系统拓扑草图')

    const copyBtn = wrapper.findAll('button').find((b) => b.text().includes('复制链接'))
    expect(copyBtn).toBeDefined()
    await copyBtn!.trigger('click')
    await flushPromises()
    expect(copyBtn!.text()).toContain('已复制')

    wrapper.unmount()
    expect(clearTimeoutSpy).toHaveBeenCalled()

    routeState.hash = '#invalid-token'
    const invalid = mount(ShareDrawingView)
    await flushPromises()
    expect(invalid.get('h1').text()).toBe('草图链接已失效')
  })

  it('MaterialShareView：单焦点主按钮、列表行中性描边、无免责横幅与失效空态', async () => {
    vi.useFakeTimers()
    const clearTimeoutSpy = vi.spyOn(globalThis, 'clearTimeout')
    routeState.params.token = 'a'.repeat(64)
    fetchBundleMock.mockResolvedValueOnce({
      title: '设计评审资料包',
      followLatest: true,
      expiresAt: '2027-01-10T12:00:00Z',
      items: [
        { position: 1, name: '视觉规范.pdf', revision: 2, byteSize: 1024 * 512 },
        { position: 2, name: '架构图.png', revision: 1, byteSize: 1024 * 256 },
      ],
    })

    const wrapper = mount(MaterialShareView)
    await flushPromises()

    expect(wrapper.findAll('.wao-button--primary')).toHaveLength(1)
    expect(wrapper.findAll('.delivery-row .wao-button--primary')).toHaveLength(0)
    expect(wrapper.text()).not.toContain('请确认来源可信后再打开文件')
    expect(wrapper.get('.delivery-title').text()).toBe('设计评审资料包')

    const copyBtn = wrapper.findAll('button').find((b) => b.text().includes('复制链接'))
    await copyBtn!.trigger('click')
    await flushPromises()
    expect(copyBtn!.text()).toContain('已复制')

    wrapper.unmount()
    expect(clearTimeoutSpy).toHaveBeenCalled()

    fetchBundleMock.mockRejectedValueOnce(Object.assign(new Error('HTTP 404'), { status: 404 }))
    const expired = mount(MaterialShareView)
    await flushPromises()
    expect(expired.get('[role="alert"]').text()).toContain('链接已过期、已停用或不存在')
    expect(expired.get('[role="alert"]').text()).not.toContain('404')
  })
})
