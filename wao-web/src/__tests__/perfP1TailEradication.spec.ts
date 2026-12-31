import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { defineComponent, isProxy, isReactive, reactive, toRaw } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Doc, RichDocNode, Task } from '@/types'

const fetchDocsMock = vi.fn<() => Promise<Doc[]>>()
const fetchDocMock = vi.fn<(id: string) => Promise<Doc>>()
const inboxMock = vi.fn()

vi.mock('@/api/board', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/board')>()
  return {
    ...actual,
    fetchDocs: (...args: Parameters<typeof actual.fetchDocs>) => fetchDocsMock(...args),
    fetchDoc: (...args: Parameters<typeof actual.fetchDoc>) => fetchDocMock(...args),
  }
})

vi.mock('@/api/conversations', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/conversations')>()
  return {
    ...actual,
    inbox: (...args: Parameters<typeof actual.inbox>) => inboxMock(...args),
  }
})

import { useDataStore } from '@/stores/data'
import { useSessionStore } from '@/stores/session'
import { connectTaskChanges, type TaskChangeHint } from '@/api/taskChanges'
import { mergeServerList, sameJson } from '@/utils/mergeServerList'
import { resolvedRichContent, editorBlockImages } from '@/utils/richDoc'
import { repairFilePathLinks } from '@/components/ui/editorLink'
import { bindPageVisibilityPause } from '@/utils/pageVisibilityPause'
import { getCachedWaoLinksFromDoc, extractWaoLinksFromDoc } from '@/utils/wikiBacklinks'
import { useNow } from '@/composables/now'
import { useWaterRestReminder } from '@/stores/waterRestReminder'
import WaterRestReminderHost from '@/components/overlays/WaterRestReminderHost.vue'
import HomeOverviewCard from '@/components/home/HomeOverviewCard.vue'

function makeRichDoc(id: string, text: string, rev = 1, detailLoaded = false): Doc {
  const document: RichDocNode = {
    type: 'doc',
    content: [
      {
        type: 'paragraph',
        content: [{ type: 'text', text }],
      },
    ],
  }
  return {
    id,
    title: `标题-${id}`,
    author: 'wg',
    kbId: 'kb-notes',
    folderId: 'f-notes',
    created: '2026-12-31T08:00:00Z',
    updated: '2026-12-31T08:00:00Z',
    rev,
    detailLoaded,
    bodyLoaded: true,
    blocks: [{ p: text }],
    links: [],
    backlinks: [],
    content: {
      version: 1,
      markdown: text,
      document,
    },
  }
}

function setDocumentHidden(hidden: boolean) {
  Object.defineProperty(document, 'hidden', { configurable: true, value: hidden })
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    value: hidden ? 'hidden' : 'visible',
  })
  document.dispatchEvent(new Event('visibilitychange'))
}

describe('P0/P1 性能拔根回归测试', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    localStorage.clear()
    setDocumentHidden(false)
  })

  afterEach(() => {
    setDocumentHidden(false)
    vi.useRealTimers()
    vi.restoreAllMocks()
    document.body.innerHTML = ''
    document.documentElement.classList.remove('wao-bg-paused', 'wao-window-blurred')
  })

  it('data.docs 对重型 content/blocks/links/backlinks 保持原始对象且 refreshDocs 保留未变引用', async () => {
    const pinia = createPinia()
    setActivePinia(pinia)
    const session = useSessionStore()
    session.accept({
      accountId: 'acc-perf',
      member: { id: 'wg', name: '娃哥', initial: '娃', color: '#4358d6', role: '' },
      identities: [],
      createdAt: '2026-12-31T00:00:00Z',
    })
    const data = useDataStore()
    const firstSnapshot = [makeRichDoc('n1', '第一条长正文', 3, false)]
    fetchDocsMock.mockResolvedValueOnce(firstSnapshot)

    await data.ensureDocsLoaded()
    const stored = data.docs.n1!
    const versionAfterLoad = data.docsCatalogVersion
    expect(stored).toBeDefined()
    expect(isProxy(stored)).toBe(false)
    expect(isProxy(stored.content)).toBe(false)
    expect(isProxy(stored.content?.document)).toBe(false)
    expect(isProxy(stored.blocks)).toBe(false)
    expect(isProxy(stored.links)).toBe(false)
    expect(isProxy(stored.backlinks)).toBe(false)

    // 以相同快照刷新目录（即使 detailLoaded=false）：必须保留原对象引用，避免击穿 WeakMap 缓存
    const weakCache = new WeakMap<Doc, string>()
    weakCache.set(toRaw(stored), 'cached-token')
    fetchDocsMock.mockResolvedValueOnce([makeRichDoc('n1', '第一条长正文', 3, false)])
    await data.refreshDocs()
    expect(toRaw(data.docs.n1!)).toBe(toRaw(stored))
    expect(weakCache.get(toRaw(data.docs.n1!))).toBe('cached-token')
    expect(data.docsCatalogVersion).toBe(versionAfterLoad)

    // 当 rev 或正文实际变化时才替换对象并递增 docsCatalogVersion
    fetchDocsMock.mockResolvedValueOnce([makeRichDoc('n1', '更新后的正文', 4, false)])
    await data.refreshDocs()
    expect(data.docs.n1!.rev).toBe(4)
    expect(data.docs.n1!.content?.markdown).toBe('更新后的正文')
    expect(isProxy(data.docs.n1!)).toBe(false)
    expect(isProxy(data.docs.n1!.content?.document)).toBe(false)
    expect(data.docsCatalogVersion).toBeGreaterThan(versionAfterLoad)

    // applyRemoteDoc / cacheDoc 同样保持重型子树非代理
    data.applyRemoteDoc(makeRichDoc('n2', '远端小记', 2, true))
    expect(isProxy(data.docs.n2!.content)).toBe(false)
    expect(isProxy(data.docs.n2!.content?.document)).toBe(false)

    const cached = data.cacheDoc(makeRichDoc('n3', '聊天缓存文档', 1, true))
    expect(isProxy(cached.content?.document)).toBe(false)
    expect(isProxy(data.docs.n3!.content?.document)).toBe(false)
  })

  it('mergeServerList 与 sameJson 在数据未变时不触发深层 Proxy 追踪且变更时精准更新', () => {
    const rawTasks: Task[] = [
      {
        id: 't1',
        title: '性能排查',
        desc: 'desc',
        project: 'p1',
        owner: 'wg',
        parts: ['wg'],
        status: '进行中',
        pr: 'P0',
        due: '2026-12-31',
        tags: ['perf'],
        subs: [{ id: 's1', title: '子任务1', done: false }],
        docs: [],
        files: [],
        comments: [],
      } as unknown as Task,
    ]
    const reactiveTasks = reactive(rawTasks)
    expect(isReactive(reactiveTasks)).toBe(true)

    // 先验证未读过的 nested subs 不因未变化的 mergeServerList 而被创建 Proxy
    const identicalRemote: Task[] = JSON.parse(JSON.stringify(rawTasks))
    mergeServerList(reactiveTasks, identicalRemote)
    expect(isProxy(toRaw(rawTasks[0]!).subs)).toBe(false)
    expect(sameJson(reactiveTasks[0], identicalRemote[0])).toBe(true)

    // 当某个字段发生真实变化时才经由 Proxy 更新
    const changedRemote: Task[] = JSON.parse(JSON.stringify(rawTasks))
    changedRemote[0]!.title = '性能根治完成'
    mergeServerList(reactiveTasks, changedRemote)
    expect(reactiveTasks[0]!.title).toBe('性能根治完成')
  })

  it('resolvedRichContent 命中 WeakMap 缓存且 repairFilePathLinks/editorBlockImages 无改动返回原引用', () => {
    const doc = reactive(makeRichDoc('r1', '普通文本段落', 1, true))
    const first = resolvedRichContent(doc)
    const second = resolvedRichContent(doc)
    expect(second).toBe(first)
    expect(isProxy(first)).toBe(false)

    const rawDocNode = toRaw(doc.content!.document!)
    expect(repairFilePathLinks(doc.content!.document!)).toBe(rawDocNode)
    expect(editorBlockImages(doc.content!.document!)).toBe(rawDocNode)
  })

  it('connectTaskChanges 跳过首次无变更 ready 全量强拉，重连 ready 仍补一次全量刷新', async () => {
    vi.useFakeTimers()
    const listeners = new Map<string, (e?: Event) => void>()
    const hints: TaskChangeHint[] = []
    vi.stubGlobal(
      'EventSource',
      class {
        addEventListener(name: string, handler: (e?: Event) => void) {
          listeners.set(name, handler)
        }
        close() {}
      },
    )
    const stop = connectTaskChanges((hint) => {
      if (hint) hints.push(hint)
    })

    // 首次建连 ready 不应强拉全量 tasks + projects
    listeners.get('ready')!()
    await vi.advanceTimersByTimeAsync(200)
    expect(hints).toEqual([])

    // 发生断线 error 后再次 ready 必须触发 full: true 补偿
    listeners.get('error')!()
    listeners.get('ready')!()
    await vi.advanceTimersByTimeAsync(200)
    expect(hints).toEqual([{ full: true }])

    stop()
    vi.unstubAllGlobals()
  })

  it('bindPageVisibilityPause 在隐藏/失焦时正确切换根元素 pause/inactive 类并清理', () => {
    const cleanup = bindPageVisibilityPause()
    expect(document.documentElement.classList.contains('wao-bg-paused')).toBe(false)
    expect(document.documentElement.classList.contains('wao-window-inactive')).toBe(false)
    setDocumentHidden(true)
    expect(document.documentElement.classList.contains('wao-bg-paused')).toBe(true)
    expect(document.documentElement.classList.contains('wao-window-inactive')).toBe(true)
    setDocumentHidden(false)
    expect(document.documentElement.classList.contains('wao-bg-paused')).toBe(false)
    expect(document.documentElement.classList.contains('wao-window-inactive')).toBe(false)
    window.dispatchEvent(new Event('blur'))
    expect(document.documentElement.classList.contains('wao-window-blurred')).toBe(true)
    expect(document.documentElement.classList.contains('wao-window-inactive')).toBe(true)
    window.dispatchEvent(new Event('focus'))
    expect(document.documentElement.classList.contains('wao-window-blurred')).toBe(false)
    expect(document.documentElement.classList.contains('wao-window-inactive')).toBe(false)
    cleanup()
    expect(document.documentElement.classList.contains('wao-bg-paused')).toBe(false)
    expect(document.documentElement.classList.contains('wao-window-blurred')).toBe(false)
    expect(document.documentElement.classList.contains('wao-window-inactive')).toBe(false)
  })

  it('useNow 在后台隐藏时不推进时钟，恢复可见后立即对时', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-31T10:00:00Z'))
    let exposedNow!: ReturnType<typeof useNow>
    const Host = defineComponent({
      setup() {
        exposedNow = useNow(30_000)
        return () => null
      },
    })
    const wrapper = mount(Host)
    const initial = exposedNow.value.getTime()

    setDocumentHidden(true)
    vi.advanceTimersByTime(120_000)
    expect(exposedNow.value.getTime()).toBe(initial)

    setDocumentHidden(false)
    expect(exposedNow.value.getTime()).toBe(initial + 120_000)
    wrapper.unmount()
  })

  it('HomeOverviewCard 关弹窗静置态不执行 1 秒高频时钟，仅在打开详情弹窗后切至 1 秒', async () => {
    vi.useFakeTimers()
    const setIntervalSpy = vi.spyOn(globalThis, 'setInterval')
    const pinia = createPinia()
    setActivePinia(pinia)
    const wrapper = mount(HomeOverviewCard, {
      attachTo: document.body,
      global: {
        plugins: [pinia],
        stubs: {
          RouterLink: true,
          HomeTianrenGlance: defineComponent({
            setup(_, { expose }) {
              expose({ close: () => {} })
              return () => null
            },
          }),
        },
      },
    })
    await flushPromises()
    const mountedIntervals = setIntervalSpy.mock.calls.map(call => call[1])
    expect(mountedIntervals).toContain(60_000)
    expect(mountedIntervals).not.toContain(1000)

    setIntervalSpy.mockClear()
    const agyButton = wrapper.find('button[aria-controls="home-agy-details"]')
    if (agyButton.exists()) {
      await agyButton.trigger('click')
      await flushPromises()
      expect(setIntervalSpy.mock.calls.some(call => call[1] === 1000)).toBe(true)
    }
    wrapper.unmount()
  })

  it('WaterRestReminderHost 在 hidden 态不挂载 document.body MutationObserver，显示后再挂载', async () => {
    const observeSpy = vi.fn()
    const disconnectSpy = vi.fn()
    const originalMO = globalThis.MutationObserver
    globalThis.MutationObserver = class {
      constructor() {}
      observe = observeSpy
      disconnect = disconnectSpy
      takeRecords = () => []
    } as unknown as typeof MutationObserver
    try {
      const pinia = createPinia()
      setActivePinia(pinia)
      const reminder = useWaterRestReminder()
      reminder.mode = 'hidden'
      const wrapper = mount(WaterRestReminderHost, { global: { plugins: [pinia] } })
      await flushPromises()
      expect(observeSpy).not.toHaveBeenCalled()

      reminder.mode = 'prompt'
      await flushPromises()
      expect(observeSpy).toHaveBeenCalledWith(document.body, { childList: true, subtree: true })

      disconnectSpy.mockClear()
      reminder.mode = 'hidden'
      await flushPromises()
      expect(disconnectSpy).toHaveBeenCalled()
      wrapper.unmount()
    } finally {
      globalThis.MutationObserver = originalMO
    }
  })

  it('静态守卫：无限动画无 box-shadow、MarkdownEditor 无深层 document watch、无启动期 Excalidraw 预热', () => {
    const readSrc = (rel: string) => readFileSync(resolve(__dirname, '..', rel), 'utf8')

    // 1) 5 处常驻脉冲动画不再在 @keyframes 内动画化 box-shadow
    for (const file of [
      'components/nav/GlobalToolsMenu.vue',
      'components/notifications/NotificationCenter.vue',
      'components/notifications/OrcaHubBucket.vue',
      'components/autoEvolve/AutoEvolveModal.vue',
      'components/nav/SideNav.vue',
    ]) {
      const src = readSrc(file)
      const keyframeBlocks = src.match(/@keyframes\s+[\w-]+\s*\{[\s\S]*?\}\s*\}/g) ?? []
      for (const block of keyframeBlocks) {
        expect(block, `${file} 不应动画化 box-shadow`).not.toContain('box-shadow')
      }
    }

    // 2) MarkdownEditor 严禁对 props.document 使用 { deep: true }
    const editorSrc = readSrc('components/ui/MarkdownEditor.vue')
    expect(editorSrc).toContain('watch(() => props.document, applyExternalDocument)')
    expect(editorSrc).not.toMatch(/watch\(\(\) => props\.document,\s*applyExternalDocument,\s*\{\s*deep:\s*true/)

    // 3) TabWorkspace 与 DrawingsGalleryView 不再在启动/画廊空闲期后台预热 Excalidraw/WASM
    const tabSrc = readSrc('components/tabs/TabWorkspace.vue')
    expect(tabSrc).not.toContain("router.resolve('/drawings')")
    const gallerySrc = readSrc('views/DrawingsGalleryView.vue')
    expect(gallerySrc).not.toMatch(/setTimeout[\s\S]{0,120}DrawingCanvas\.vue/)

    // 4) base.css 包含后台隐藏与窗口失焦动画暂停规则
    const baseCss = readSrc('assets/base.css')
    expect(baseCss).toContain('html.wao-bg-paused')
    expect(baseCss).toContain('html.wao-window-inactive')

    // 5) 内存缓存上限与启动预热止血守卫
    expect(readSrc('stores/conversations.ts')).toContain('MAX_MEMORY_IMAGE_URLS = 48')
    expect(readSrc('utils/resourceThumbCache.ts')).toContain('MAX_MEMORY_THUMBS = 120')
    expect(tabSrc).toContain('MAX_RETAINED_INACTIVE_TABS = 2')
    const layoutSrc = readSrc('layouts/AppLayout.vue')
    expect(layoutSrc).not.toContain('preloadThumbUrls')
    expect(layoutSrc).not.toMatch(/setTimeout\([\s\S]{0,120}ensureDocsLoaded\(\)/)
    expect(layoutSrc).not.toMatch(/setTimeout\([\s\S]{0,120}refreshImages\(\)/)
  })

  it('Step-2 wikiBacklinks 按 doc.id 缓存跨外壳命中，且非空无 wao:// 文档 O(1) 短路不访问 document', () => {
    let documentReads = 0
    const nonLinkDoc = {
      ...makeRichDoc('wl-plain', '普通文档正文不含双链', 5, true),
      content: {
        version: 1 as const,
        markdown: '普通文档正文不含双链',
        get document(): RichDocNode {
          documentReads++
          throw new Error('不应访问非 wao:// 文档的深层 document 树')
        },
      },
    }
    expect(extractWaoLinksFromDoc(nonLinkDoc)).toEqual([])
    expect(getCachedWaoLinksFromDoc(nonLinkDoc)).toEqual([])
    expect(documentReads).toBe(0)

    let linkedDocReads = 0
    const makeVersionedLinkedDoc = (rev: number, target: string): Doc => ({
      ...makeRichDoc('wl-cached', `引用 [目标](wao://doc/${target})`, rev, true),
      updated: `2026-12-31T08:0${rev}:00Z`,
      content: {
        version: 1,
        markdown: `引用 [目标](wao://doc/${target})`,
        get document(): RichDocNode | null {
          linkedDocReads++
          return null
        },
      },
    })
    const firstLinks = getCachedWaoLinksFromDoc(makeVersionedLinkedDoc(1, 'd-100'))
    expect(firstLinks).toHaveLength(1)
    expect(firstLinks[0]).toMatchObject({ type: 'doc', id: 'd-100' })
    const readsAfterFirst = linkedDocReads

    // 后端重新 JSON 反序列化出全新 Doc/content 对象壳，但 id/rev/updated/markdownLen 一致 -> 命中 Map 缓存
    const clonedShellLinks = getCachedWaoLinksFromDoc(makeVersionedLinkedDoc(1, 'd-100'))
    expect(clonedShellLinks).toBe(firstLinks)
    expect(linkedDocReads).toBe(readsAfterFirst)

    // 修订版本变化 -> 缓存失效并重新提取
    const updatedLinks = getCachedWaoLinksFromDoc(makeVersionedLinkedDoc(2, 'd-200'))
    expect(updatedLinks).not.toBe(firstLinks)
    expect(updatedLinks[0]).toMatchObject({ type: 'doc', id: 'd-200' })
  })

  it('Step-2 静态守卫：图谱复用双链缓存、GlobalSearch 去 DOMParser、Notes/KbDetail/DesktopPet 守卫齐备', () => {
    const readSrc = (rel: string) => readFileSync(resolve(__dirname, '..', rel), 'utf8')

    const graphSrc = readSrc('utils/knowledgeGraph.ts')
    expect(graphSrc).toContain('getCachedWaoLinksFromDoc')
    expect(graphSrc).not.toContain('extractWaoLinksFromDoc')

    const searchSrc = readSrc('components/overlays/GlobalSearch.vue')
    expect(searchSrc).not.toContain('documentSearchText')
    expect(searchSrc).toContain('if (!q.value.trim()) return []')
    expect(searchSrc).toContain('stripMarkdownForSearch')

    const notesSrc = readSrc('views/NotesView.vue')
    expect(notesSrc).toContain('workflowWindowBlurred')
    expect(notesSrc).toContain("window.addEventListener('blur', onWorkflowBlur)")
    expect(notesSrc).toContain("window.removeEventListener('blur', onWorkflowBlur)")

    const kbSrc = readSrc('views/KbDetailView.vue')
    expect(kbSrc).toContain('richHeadings(toRaw(doc.value.content))')

    const petSrc = readSrc('views/DesktopPetView.vue')
    expect(petSrc).toContain('fetchSharedChatMessages(chatCursor)')
    expect(petSrc).toContain('() => null')
  })
})
