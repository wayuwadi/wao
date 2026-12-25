import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { reactive } from 'vue'
import LookupCard from '@/components/lookup/LookupCard.vue'
import LookupHost from '@/components/lookup/LookupHost.vue'
import LookupWindow from '@/components/lookup/LookupWindow.vue'
import LookupView from '@/views/LookupView.vue'
import { lookup, searchWords, type LookupResult, type Word } from '@/api/lookup'
import { listenLookupOpenPanel, openLookup } from '@/composables/lookup'
import {
  countEnglishLookupTokens,
  isSameLookupWord,
  splitLookupTokens,
} from '@/utils/lookupTokens'

const session = reactive({ readOwner: 'u1' })
const mockRoute = reactive<{ path: string; fullPath: string; query: Record<string, string> }>({
  path: '/notes',
  fullPath: '/notes',
  query: {},
})
const routerPush = vi.fn()
const routerReplace = vi.fn()

vi.mock('@/stores/session', () => ({ useSessionStore: () => session }))
vi.mock('vue-router', () => ({
  useRoute: () => mockRoute,
  useRouter: () => ({ push: routerPush, replace: routerReplace }),
}))
vi.mock('@/api/lookup', () => ({
  lookup: vi.fn(),
  bookmarkWord: vi.fn(),
  searchWords: vi.fn(),
  updateWord: vi.fn(),
  retryWord: vi.fn(),
}))

function makeWord(term: string, meaning: string, hits = 3): Word {
  return {
    id: `w-${term.toLowerCase().replace(/\s+/g, '-')}`,
    term,
    meaning,
    hits,
    revision: 1,
    mastered: false,
    firstSeen: '2026-12-01T08:00:00',
    lastSeen: '2026-12-25T10:00:00',
  }
}

beforeEach(() => {
  vi.resetAllMocks()
  session.readOwner = 'u1'
  mockRoute.path = '/notes'
  mockRoute.fullPath = '/notes'
  mockRoute.query = {}
  localStorage.clear()
  localStorage.setItem('wao-lookup-disclosure:u1', '1')
  vi.mocked(searchWords).mockResolvedValue([])
})

afterEach(() => {
  window.getSelection()?.removeAllRanges()
  document.body.replaceChildren()
  delete (window as { __TAURI__?: unknown }).__TAURI__
  delete (window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__
})

describe('lookupTokens 纯函数', () => {
  it('准确拆分短语、连字符词与直/弯撇号词，不做中文分词', () => {
    expect(splitLookupTokens("Don't miss real-time user’s announcement！")).toEqual([
      { text: "Don't", word: "Don't" },
      { text: ' ' },
      { text: 'miss', word: 'miss' },
      { text: ' ' },
      { text: 'real-time', word: 'real-time' },
      { text: ' ' },
      { text: 'user’s', word: 'user’s' },
      { text: ' ' },
      { text: 'announcement', word: 'announcement' },
      { text: '！' },
    ])
    expect(splitLookupTokens('查看公告 See announcement')).toEqual([
      { text: '查看公告 ' },
      { text: 'See', word: 'See' },
      { text: ' ' },
      { text: 'announcement', word: 'announcement' },
    ])
    expect(countEnglishLookupTokens('See announcement')).toBe(2)
    expect(countEnglishLookupTokens('announcement')).toBe(1)
    expect(countEnglishLookupTokens('仅中文')).toBe(0)
    expect(isSameLookupWord('Announcement', ' announcement ')).toBe(true)
  })
})

describe('LookupCard 下钻、拖选保护、回退栈与竞态安全', () => {
  const phraseWord = makeWord(
    'See announcement',
    'phr. 查看公告。\n音标：/siː əˈnaʊnsmənt/\n搭配：official announcement 官方公告',
    4,
  )
  const announcementResult: LookupResult = {
    word: makeWord('announcement', 'n. 公告；通告。\n音标：/əˈnaʊnsmənt/\n搭配：make an official statement 发表正式声明', 2),
    answer: 'n. 公告；通告。\n音标：/əˈnaʊnsmənt/\n搭配：make an official statement 发表正式声明',
    ipa: '/əˈnaʊnsmənt/',
    pending: false,
  }
  const officialResult: LookupResult = {
    word: makeWord('official', 'adj. 官方的；正式的。\n音标：/əˈfɪʃl/', 1),
    answer: 'adj. 官方的；正式的。\n音标：/əˈfɪʃl/',
    ipa: '/əˈfɪʃl/',
    pending: false,
  }

  it('拖选非空静默放行，干净单击下钻并携带父短语 context，单词态词头不可点', async () => {
    vi.mocked(lookup).mockResolvedValueOnce(announcementResult)
    const card = mount(LookupCard, {
      attachTo: document.body,
      props: {
        input: { text: 'See announcement', word: phraseWord, owner: 'u1' },
        pinned: false,
      },
    })
    await flushPromises()

    const tokens = card.findAll('.headword .lookup-tok')
    expect(tokens.map((t) => t.text())).toEqual(['See', 'announcement'])
    expect(tokens[1]!.attributes('title')).toBe('点击查「announcement」')

    // 模拟拖选文本（非空选区）：点击绝不触发下钻
    const textNode = tokens[1]!.element.firstChild!
    const range = new Range()
    range.setStart(textNode, 0)
    range.setEnd(textNode, 5)
    window.getSelection()!.removeAllRanges()
    window.getSelection()!.addRange(range)
    await tokens[1]!.trigger('click')
    await flushPromises()
    expect(lookup).not.toHaveBeenCalled()

    // 清空选区后干净单击：压栈并携带父级短语作为 context 下钻
    window.getSelection()!.removeAllRanges()
    await tokens[1]!.trigger('click')
    await flushPromises()
    expect(lookup).toHaveBeenCalledTimes(1)
    expect(lookup).toHaveBeenCalledWith(
      expect.objectContaining({
        text: 'announcement',
        context: 'See announcement',
      }),
    )

    // 下钻后词头变为单词 announcement，不再渲染可下钻词元；顶栏左侧变为 ← See announcement
    expect(card.findAll('.headword .lookup-tok')).toHaveLength(0)
    expect(card.get('.back-btn.is-drill').text()).toContain('See announcement')
    card.unmount()
  })

  it('多级下钻与 0ms 回退不重发请求，完整还原快照，且支持 Alt+← 与 Cmd+[', async () => {
    vi.mocked(lookup)
      .mockResolvedValueOnce({ word: null, answer: '这是追问回复', pending: false })
      .mockResolvedValueOnce(announcementResult)
      .mockResolvedValueOnce(officialResult)
    const card = mount(LookupCard, {
      attachTo: document.body,
      props: {
        input: { text: 'See announcement', word: phraseWord, owner: 'u1' },
        pinned: false,
        backLabel: '继续查词',
      },
    })
    await flushPromises()

    // 在顶层发起一次追问，验证回退后追问回复也完整保留
    await card.get('input[aria-label="继续提问"]').setValue('常见场景？')
    await card.get('form').trigger('submit')
    await flushPromises()
    expect(card.text()).toContain('这是追问回复')

    // 第 1 次下钻：See announcement -> announcement
    await card.findAll('.headword .lookup-tok')[1]!.trigger('click')
    await flushPromises()
    expect(card.get('.back-btn.is-drill').text()).toContain('See announcement')
    expect(card.find('.new-query-btn').text()).toBe('新查')

    // 第 2 次下钻（从搭配例句词元）：announcement -> official
    const officialToken = card.get('.collocation [data-lookup-word="official"]')
    await officialToken.trigger('click')
    await flushPromises()
    expect(card.get('.back-btn.is-drill').text()).toContain('announcement')
    expect(lookup).toHaveBeenCalledTimes(3)

    // 用 Alt+ArrowLeft 回退到 announcement（0ms，不重调 lookup）
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', altKey: true, cancelable: true }))
    await flushPromises()
    expect(card.get('.source.term').text()).toBe('announcement')
    expect(card.get('.back-btn.is-drill').text()).toContain('See announcement')
    expect(lookup).toHaveBeenCalledTimes(3)

    // 用 Cmd+[ 回退到 See announcement，追问回复与释义完好
    window.dispatchEvent(new KeyboardEvent('keydown', { key: '[', metaKey: true, cancelable: true }))
    await flushPromises()
    expect(card.get('.source.term').text()).toBe('See announcement')
    expect(card.text()).toContain('这是追问回复')
    expect(card.get('.back-btn').text()).toContain('继续查词')
    expect(lookup).toHaveBeenCalledTimes(3)
    card.unmount()
  })

  it('历史栈上限 10 层，超限时丢弃最早一层', async () => {
    vi.mocked(lookup).mockImplementation(async (q) => ({
      word: makeWord(q.text, `n. ${q.text} 释义。\n搭配：next${q.text.length} alpha beta`),
      answer: `n. ${q.text} 释义。\n搭配：next${q.text.length} alpha beta`,
      pending: false,
    }))
    const card = mount(LookupCard, {
      attachTo: document.body,
      props: {
        input: {
          text: 'root phrase',
          word: makeWord('root phrase', 'phr. 根短语。\n搭配：stepA stepB'),
          owner: 'u1',
        },
        pinned: false,
      },
    })
    await flushPromises()

    const chain = [
      'alpha',
      'bravo',
      'charlie',
      'delta',
      'echo',
      'foxtrot',
      'golf',
      'hotel',
      'india',
      'juliet',
      'kilo',
      'lima',
    ]
    // 连续下钻 11 次（总计访问 12 层，栈深上限 10 => 最多回退 9 次）
    for (let i = 0; i < 11; i++) {
      const nextWord = chain[i]!
      const afterWord = chain[i + 1]!
      vi.mocked(lookup).mockResolvedValueOnce({
        word: makeWord(nextWord, `n. ${nextWord}。\n搭配：${afterWord} extra`),
        answer: `n. ${nextWord}。\n搭配：${afterWord} extra`,
        pending: false,
      })
      const targetToken =
        i === 0
          ? card.findAll('.headword .lookup-tok')[0]!
          : card.get(`.collocation [data-lookup-word="${nextWord}"]`)
      await targetToken.trigger('click')
      await flushPromises()
    }

    let popCount = 0
    while (card.vm.popHistory()) {
      popCount++
      await flushPromises()
    }
    expect(popCount).toBe(9)
    // 最早的 root phrase 已被丢弃，停留在第 2 次进入的节点
    expect(card.get('.source.term').text()).not.toBe('root phrase')
    card.unmount()
  })

  it('下钻请求在途立即点返回时丢弃迟到响应，失败态也可一键无损返回', async () => {
    let resolveStale!: (v: LookupResult) => void
    vi.mocked(lookup).mockImplementationOnce(
      () => new Promise<LookupResult>((resolve) => (resolveStale = resolve)),
    )
    const card = mount(LookupCard, {
      attachTo: document.body,
      props: {
        input: { text: 'See announcement', word: phraseWord, owner: 'u1' },
        pinned: false,
      },
    })
    await flushPromises()

    await card.findAll('.headword .lookup-tok')[1]!.trigger('click')
    await flushPromises()
    expect(card.text()).toContain('正在查询')

    // 请求尚未返回时立即点返回
    await card.get('.back-btn.is-drill').trigger('click')
    await flushPromises()
    expect(card.get('.source.term').text()).toBe('See announcement')
    expect(card.text()).toContain('查看公告')

    // 迟到的旧响应到达后不得覆盖当前页面
    resolveStale(announcementResult)
    await flushPromises()
    expect(card.get('.source.term').text()).toBe('See announcement')
    expect(card.text()).not.toContain('公告；通告')

    // 下钻网络失败后一键返回，上一级快照保持完好
    vi.mocked(lookup).mockRejectedValueOnce(new Error('网络超时'))
    await card.findAll('.headword .lookup-tok')[1]!.trigger('click')
    await flushPromises()
    expect(card.text()).toContain('网络超时')
    await card.get('.back-btn.is-drill').trigger('click')
    await flushPromises()
    expect(card.get('.source.term').text()).toBe('See announcement')
    expect(card.text()).not.toContain('网络超时')
    expect(card.text()).toContain('查看公告')
    card.unmount()
  })
})

describe('Esc 分层与 Web / Mac 主面板跳转联动', () => {
  const phraseWord = makeWord('See announcement', 'phr. 查看公告。', 5)
  const announcementResult: LookupResult = {
    word: makeWord('announcement', 'n. 公告。', 2),
    answer: 'n. 公告。',
    pending: false,
  }

  it('LookupHost 下钻态按 Esc 仅弹栈不关浮窗，顶层按 Esc 才关闭；点击图标或已收录行跳转 /lookup?q=', async () => {
    const hasFocusSpy = vi.spyOn(document, 'hasFocus').mockReturnValue(true)
    vi.mocked(lookup).mockResolvedValueOnce(announcementResult)
    const host = mount(LookupHost)
    openLookup({ text: 'See announcement', word: phraseWord })
    await flushPromises()

    // 下钻到 announcement
    const tok = document.querySelector<HTMLElement>('.headword .lookup-tok[data-lookup-word="announcement"]')!
    tok.click()
    await flushPromises()
    expect(document.querySelector('.back-btn.is-drill')?.textContent).toContain('See announcement')

    // 下钻态按 Esc：仅回退到 See announcement，不关闭浮窗
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    await flushPromises()
    expect(document.querySelector('.lookup-card')).not.toBeNull()
    expect(document.querySelector('.source.term')?.textContent).toBe('See announcement')

    // 点击顶栏跳转主面板按钮
    document.querySelector<HTMLButtonElement>('button[aria-label="在主窗口打开查词面板"]')!.click()
    await flushPromises()
    expect(routerPush).toHaveBeenCalledWith({ path: '/lookup', query: { q: 'See announcement' } })
    expect(document.querySelector('.lookup-card')).toBeNull()

    // 再次打开并点击「已收录 · 查过 5 次」行
    routerPush.mockClear()
    openLookup({ text: 'See announcement', word: phraseWord })
    await flushPromises()
    document.querySelector<HTMLButtonElement>('.meta-bar .saved')!.click()
    await flushPromises()
    expect(routerPush).toHaveBeenCalledWith({ path: '/lookup', query: { q: 'See announcement' } })
    expect(document.querySelector('.lookup-card')).toBeNull()

    // 顶层按 Esc 正常关闭
    openLookup({ text: 'See announcement', word: phraseWord })
    await flushPromises()
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    await flushPromises()
    expect(document.querySelector('.lookup-card')).toBeNull()

    hasFocusSpy.mockRestore()
    host.unmount()
  })

  it('LookupWindow 下钻态按 Esc 先弹栈不关窗；按 !pinned 调用 lookup_open_panel 且 compose 态同步可达', async () => {
    const hasFocusSpy = vi.spyOn(document, 'hasFocus').mockReturnValue(true)
    const tauriInvoke = vi.fn().mockResolvedValue(undefined)
    ;(window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ = { invoke: tauriInvoke }
    vi.mocked(lookup)
      .mockResolvedValueOnce({ word: phraseWord, answer: phraseWord.meaning, pending: false })
      .mockResolvedValueOnce(announcementResult)

    const close = vi.fn<() => Promise<void>>().mockResolvedValue(undefined)
    const pin = vi.fn<(v: boolean) => Promise<void>>().mockResolvedValue(undefined)
    const openPanel = vi.fn<(text: string, closeSelf: boolean) => Promise<void>>().mockResolvedValue(undefined)
    const win = mount(LookupWindow, {
      attachTo: document.body,
      props: {
        read: async () => ({
          text: 'See announcement',
          permission: true,
          action: 'translate',
          owner: 'u1',
        }),
        close,
        pin,
        openPanel,
        initialPinned: true,
      },
    })
    await flushPromises()

    // 下钻 -> Esc 仅弹栈不关闭窗口
    await win.get('.headword [data-lookup-word="announcement"]').trigger('click')
    await flushPromises()
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }))
    await flushPromises()
    expect(close).not.toHaveBeenCalled()
    expect(win.get('.source.term').text()).toBe('See announcement')

    // 已置顶态点跳转主面板：优先走 openPanel(text, false)
    await win.get('button[aria-label="在主窗口打开查词面板"]').trigger('click')
    await flushPromises()
    expect(openPanel).toHaveBeenLastCalledWith('See announcement', false)

    // 取消置顶后再点跳转主面板：closeSelf = true
    await win.get('button[aria-label="取消固定"]').trigger('click')
    await flushPromises()
    await win.get('button[aria-label="在主窗口打开查词面板"]').trigger('click')
    await flushPromises()
    expect(openPanel).toHaveBeenLastCalledWith('See announcement', true)

    // 返回 compose 输入页，同样具备跳转主面板入口
    await win.get('.back-btn').trigger('click')
    await flushPromises()
    await win.get('textarea').setValue('announcement')
    await win.get('button[aria-label="在主窗口打开查词面板"]').trigger('click')
    await flushPromises()
    expect(openPanel).toHaveBeenLastCalledWith('announcement', true)
    win.unmount()

    // 未传 openPanel prop 时回退到 Tauri invoke('lookup_open_panel', { text, closeSelf })
    const fallbackWin = mount(LookupWindow, {
      attachTo: document.body,
      props: {
        read: async () => ({
          text: 'See announcement',
          permission: true,
          action: 'translate',
          owner: 'u1',
        }),
        close,
        pin,
        initialPinned: false,
      },
    })
    await flushPromises()
    await fallbackWin.get('button[aria-label="在主窗口打开查词面板"]').trigger('click')
    await flushPromises()
    expect(tauriInvoke).toHaveBeenLastCalledWith('lookup_open_panel', {
      text: 'See announcement',
      closeSelf: true,
    })

    hasFocusSpy.mockRestore()
    fallbackWin.unmount()
  })

  it('LookupView 消费 route.query.q 一次后不反复覆盖用户输入，且支持重复定位事件', async () => {
    const announcementWord = makeWord('announcement', 'n. 公告；通告。', 3)
    vi.mocked(searchWords).mockResolvedValue([announcementWord])
    mockRoute.path = '/lookup'
    mockRoute.fullPath = '/lookup?q=announcement'
    mockRoute.query = { q: 'announcement' }

    const view = mount(LookupView)
    await flushPromises()

    expect(view.get<HTMLTextAreaElement>('textarea').element.value).toBe('announcement')
    expect(view.get('.entry.is-highlighted').attributes('aria-label')).toBe('announcement')
    expect(routerReplace).toHaveBeenCalledWith({ path: '/lookup', query: {} })

    // 用户后续编辑输入框，不会被残留 query 覆盖
    await view.get('textarea').setValue('custom input')
    await flushPromises()
    expect(view.get<HTMLTextAreaElement>('textarea').element.value).toBe('custom input')

    // 收到新的定位事件时可再次预填并高亮
    window.dispatchEvent(new CustomEvent('wao-lookup-locate', { detail: { text: 'announcement' } }))
    await flushPromises()
    expect(view.get<HTMLTextAreaElement>('textarea').element.value).toBe('announcement')

    // 验证主窗口 wao-lookup-open-panel DOM 桥接事件与兼容监听
    const received: string[] = []
    const stop = listenLookupOpenPanel(({ text }) => received.push(text))
    window.dispatchEvent(new CustomEvent('wao-lookup-open-panel', { detail: { text: 'See announcement' } }))
    window.dispatchEvent(new CustomEvent('lookup-open-panel', { detail: { text: 'announcement' } }))
    expect(received).toEqual(['See announcement', 'announcement'])
    stop()
    window.dispatchEvent(new CustomEvent('wao-lookup-open-panel', { detail: { text: 'ignored' } }))
    expect(received).toEqual(['See announcement', 'announcement'])
    view.unmount()
  })
})
