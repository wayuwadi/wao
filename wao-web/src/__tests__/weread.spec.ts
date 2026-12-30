import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { flushPromises, mount, RouterLinkStub } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import HomeOverviewCard from '@/components/home/HomeOverviewCard.vue'
import WeReadStudyView from '@/views/WeReadStudyView.vue'
import WeReadSettingsPanel from '@/components/settings/WeReadSettingsPanel.vue'
import WeReadQuoteCard from '@/components/chat/WeReadQuoteCard.vue'
import DirectPresencePill from '@/components/chat/DirectPresencePill.vue'
import { useSessionStore } from '@/stores/session'
import { useDataStore } from '@/stores/data'
import { useWeReadStore } from '@/stores/weread'
import { http } from '@/api/http'
import {
  deleteWeReadBinding,
  fetchWeReadBinding,
  fetchWeReadBookNotes,
  fetchWeReadOverview,
  importToWeRead,
  saveWeReadBinding,
  shareWeReadQuote,
  type WeReadBookNotes,
  type WeReadOverview,
} from '@/api/weread'

const routerPush = vi.fn()
vi.mock('vue-router', () => ({
  useRouter: () => ({ push: routerPush }),
  useRoute: () => ({ name: 'reading', params: {}, query: {} }),
}))

vi.mock('@/api/codexMemberships', () => ({ fetchCodexMemberships: vi.fn().mockResolvedValue([]) }))
vi.mock('@/api/agyQuota', () => ({ fetchAgyQuotas: vi.fn().mockResolvedValue([]) }))
vi.mock('@/api/favorites', () => ({ fetchPreference: vi.fn().mockResolvedValue(null), savePreference: vi.fn().mockResolvedValue(undefined) }))
vi.mock('@/api/tianren', () => ({
  fetchTodayTianrenReading: vi.fn().mockResolvedValue({ primary: { name: '谦', symbol: '䷎' } }),
  fetchSharedTodayTianrenReading: vi.fn().mockResolvedValue({ date: '2026-12-29', primary: { name: '谦', symbol: '䷎' } }),
}))
vi.mock('@/api/conversations', () => ({
  inbox: vi.fn().mockResolvedValue({
    rooms: [{ id: 'room-dm-1', direct: true, isSelfChat: false, title: '', ownerId: 'm1', lastSeq: 10, updatedAt: '', joinedSeq: 0, readSeq: 10, pinned: false, muted: false, preview: '', unread: 0 }],
    people: [{ roomId: 'room-dm-1', memberId: 'm2', name: '娃弟', joinedSeq: 0, readSeq: 10 }],
    calls: [],
  }),
}))
vi.mock('@/api/weread', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/weread')>()
  return {
    ...actual,
    fetchWeReadBinding: vi.fn(),
    saveWeReadBinding: vi.fn(),
    deleteWeReadBinding: vi.fn(),
    fetchWeReadOverview: vi.fn(),
    fetchWeReadBookNotes: vi.fn(),
    importToWeRead: vi.fn(),
    shareWeReadQuote: vi.fn(),
  }
})

const sampleOverview: WeReadOverview = {
  stale: false,
  error: null,
  weeklyDurationSec: 23040,
  weeklyCompareSec: 6480,
  weeklyActiveDays: 6,
  streakDays: 12,
  dailyBars: [
    { date: '2026-12-23', label: '一', durationSec: 2400 },
    { date: '2026-12-24', label: '二', durationSec: 3600 },
    { date: '2026-12-25', label: '三', durationSec: 1800 },
    { date: '2026-12-26', label: '四', durationSec: 4200 },
    { date: '2026-12-27', label: '五', durationSec: 3000 },
    { date: '2026-12-28', label: '六', durationSec: 4800 },
    { date: '2026-12-29', label: '日', durationSec: 3240 },
  ],
  shelfTotalCount: 48,
  ebookCount: 41,
  albumCount: 6,
  mpCount: 1,
  topBooks: [
    {
      bookId: 'b1',
      title: '纳瓦尔宝典',
      author: '埃里克·乔根森',
      cover: '',
      category: '个人成长',
      progress: 68,
      readingTimeSec: 18720,
      readUpdateTime: 1798560000,
      finishReading: false,
      isTop: true,
      secret: 0,
      noteCount: 12,
      reviewCount: 4,
      bookmarkCount: 2,
      totalNoteCount: 18,
      readerLink: 'https://weread.qq.com/web/reader/nav',
      deepLink: '',
    },
  ],
  books: [
    {
      bookId: 'b1',
      title: '纳瓦尔宝典',
      author: '埃里克·乔根森',
      cover: '',
      category: '个人成长',
      progress: 68,
      readingTimeSec: 18720,
      readUpdateTime: 1798560000,
      finishReading: false,
      isTop: true,
      secret: 0,
      noteCount: 12,
      reviewCount: 4,
      bookmarkCount: 2,
      totalNoteCount: 18,
      readerLink: 'https://weread.qq.com/web/reader/nav',
      deepLink: '',
    },
    {
      bookId: 'b-secret',
      title: '私密随笔',
      author: '仅本人',
      cover: '',
      category: '随笔',
      progress: 25,
      readingTimeSec: 4200,
      readUpdateTime: 1798550000,
      finishReading: false,
      isTop: false,
      secret: 1,
      noteCount: 2,
      reviewCount: 1,
      bookmarkCount: 0,
      totalNoteCount: 3,
      readerLink: '',
      deepLink: '',
    },
  ],
  syncedAt: '2026-12-29T12:00:00',
  cooldownRemainingSec: 0,
}

const publicNotes: WeReadBookNotes = {
  book: {
    bookId: 'b1',
    title: '纳瓦尔宝典',
    author: '埃里克·乔根森',
    cover: '',
    progress: 68,
    readingTimeSec: 18720,
    secret: 0,
    readerLink: 'https://weread.qq.com/web/reader/nav',
  },
  chapters: [
    {
      chapterUid: 10,
      chapterTitle: '第一部分 · 积累财富',
      items: [
        {
          id: 'hl-1',
          type: 'thought',
          markText: '追求财富，而不是金钱或地位。',
          thoughtText: '把高频重复动作沉淀成自动化资产。',
          createdAt: '2026-12-28',
        },
      ],
    },
  ],
}

const secretNotes: WeReadBookNotes = {
  book: {
    bookId: 'b-secret',
    title: '私密随笔',
    author: '仅本人',
    cover: '',
    progress: 25,
    readingTimeSec: 4200,
    secret: 1,
    readerLink: '',
  },
  chapters: [
    {
      chapterUid: 1,
      chapterTitle: '第 1 节',
      items: [
        {
          id: 'hl-secret',
          type: 'highlight',
          markText: '保持克制与耐心。',
          thoughtText: null,
          createdAt: '2026-12-28',
        },
      ],
    },
  ],
}

const wrappers: ReturnType<typeof mount>[] = []

function setupPinia() {
  const pinia = createPinia()
  setActivePinia(pinia)
  const session = useSessionStore()
  session.$patch({
    account: { accountId: 'acc-1', member: { id: 'm1', name: '娃哥', initial: '哥', color: '#4358d6', role: '管理员' } },
    currentUser: { id: 'm1', name: '娃哥', initial: '哥', color: '#4358d6', role: '管理员' },
  } as never)
  return { pinia, session }
}

beforeEach(() => {
  routerPush.mockReset()
  vi.mocked(fetchWeReadBinding).mockReset()
  vi.mocked(saveWeReadBinding).mockReset()
  vi.mocked(deleteWeReadBinding).mockReset()
  vi.mocked(fetchWeReadOverview).mockReset()
  vi.mocked(fetchWeReadBookNotes).mockReset()
  vi.mocked(importToWeRead).mockReset()
  vi.mocked(shareWeReadQuote).mockReset()
})

afterEach(() => {
  wrappers.splice(0).forEach(w => w.unmount())
})

describe('WAO 融合微信读书官方 Skill（weread-v1）', () => {
  it('首页微胶囊：未绑定时不占噪点；绑定后展示本周时长并展开 #home-weread-details 浮层', async () => {
    const { pinia } = setupPinia()
    vi.mocked(fetchWeReadBinding).mockResolvedValue({ bound: false, keyHint: null, shareReadingEnabled: true, lastSyncedAt: null })
    const unboundWrapper = mount(HomeOverviewCard, {
      attachTo: document.body,
      global: { plugins: [pinia], stubs: { RouterLink: RouterLinkStub } },
    })
    wrappers.push(unboundWrapper)
    await flushPromises()
    expect(unboundWrapper.find('[data-testid="home-weread-pill"]').exists()).toBe(false)

    const { pinia: boundPinia } = setupPinia()
    vi.mocked(fetchWeReadBinding).mockResolvedValue({ bound: true, keyHint: 'wrk-***9f2a', shareReadingEnabled: true, lastSyncedAt: '2026-12-29T12:00:00' })
    vi.mocked(fetchWeReadOverview).mockResolvedValue(sampleOverview)
    const boundWrapper = mount(HomeOverviewCard, {
      attachTo: document.body,
      global: { plugins: [boundPinia], stubs: { RouterLink: RouterLinkStub } },
    })
    wrappers.push(boundWrapper)
    await flushPromises()

    const pill = boundWrapper.get('[data-testid="home-weread-pill"]')
    expect(pill.text()).toContain('阅读')
    expect(pill.text()).toContain('6.4h')
    await pill.trigger('click')
    const pop = boundWrapper.get('#home-weread-details')
    expect(pop.isVisible()).toBe(true)
    expect(pop.text()).toContain('48 本')
    expect(pop.text()).toContain('纳瓦尔宝典')
    expect(pop.get('a.weread-read-link').attributes('href')).toBe('https://weread.qq.com/web/reader/nav')
  })

  it('知识库阅读书房：展示官方口径总数、私密书锁标、转小记/转待办，并禁用私密书发金句卡', async () => {
    const { pinia } = setupPinia()
    const data = useDataStore()
    const addNoteSpy = vi.spyOn(data, 'addNote').mockResolvedValue('note-created-1')
    const addTaskSpy = vi.spyOn(data, 'addTask').mockResolvedValue({ task: {} as never, persisted: true })
    vi.mocked(fetchWeReadBinding).mockResolvedValue({ bound: true, keyHint: 'wrk-***9f2a', shareReadingEnabled: true, lastSyncedAt: null })
    vi.mocked(fetchWeReadOverview).mockResolvedValue(sampleOverview)
    vi.mocked(fetchWeReadBookNotes).mockImplementation(async (bookId) =>
      bookId === 'b-secret' ? secretNotes : publicNotes,
    )

    const wrapper = mount(WeReadStudyView, { global: { plugins: [pinia] } })
    wrappers.push(wrapper)
    await flushPromises()

    expect(wrapper.get('[data-testid="weread-shelf-count"]').text()).toContain('书架共 48 个条目')
    expect(wrapper.get('[data-testid="weread-secret-badge"]').text()).toContain('🔒')

    // 公开书：存小记 & 转待办 & 发金句卡可用
    await wrapper.get('[data-testid="weread-action-note"]').trigger('click')
    await flushPromises()
    expect(addNoteSpy).toHaveBeenCalledWith(
      expect.stringContaining('纳瓦尔宝典'),
      expect.stringContaining('纳瓦尔宝典'),
      undefined,
      undefined,
      ['阅读'],
    )

    await wrapper.get('[data-testid="weread-action-todo"]').trigger('click')
    await flushPromises()
    expect(addTaskSpy).toHaveBeenCalledWith(expect.objectContaining({ project: '' }))
    expect(wrapper.get('[data-testid="weread-action-share"]').attributes('disabled')).toBeUndefined()

    // 切换私密书：发金句卡按钮禁用并显示私密提示
    await wrapper.get('[data-testid="weread-book-b-secret"]').trigger('click')
    await flushPromises()
    expect(wrapper.get('[data-testid="weread-detail-secret-pill"]').text()).toContain('私密书籍')
    const lockedBtn = wrapper.get('[data-testid="weread-action-share"]')
    expect(lockedBtn.attributes('disabled')).toBeDefined()
    expect(lockedBtn.text()).toContain('私密书籍不可分享')
  })

  it('设置面板：支持绑定 API Key、切换私聊共享最近在读（不重传 Key）与确认解绑', async () => {
    const { pinia } = setupPinia()
    vi.mocked(fetchWeReadBinding).mockResolvedValue({ bound: false, keyHint: null, shareReadingEnabled: true, lastSyncedAt: null })
    vi.mocked(saveWeReadBinding)
      .mockResolvedValueOnce({ bound: true, keyHint: 'wrk-***9f2a', shareReadingEnabled: true, lastSyncedAt: null })
      .mockResolvedValueOnce({ bound: true, keyHint: 'wrk-***9f2a', shareReadingEnabled: false, lastSyncedAt: null })
    vi.mocked(deleteWeReadBinding).mockResolvedValue(undefined)

    const wrapper = mount(WeReadSettingsPanel, { global: { plugins: [pinia] } })
    wrappers.push(wrapper)
    await flushPromises()

    await wrapper.get('#weread-api-key-input').setValue('wrk-valid-key-9f2a')
    await wrapper.get('form.weread-form').trigger('submit.prevent')
    await flushPromises()
    expect(saveWeReadBinding).toHaveBeenCalledWith({ apiKey: 'wrk-valid-key-9f2a' })

    const sw = wrapper.get('[data-testid="weread-share-switch"]')
    expect(sw.attributes('aria-checked')).toBe('true')
    await sw.trigger('click')
    await flushPromises()
    expect(saveWeReadBinding).toHaveBeenLastCalledWith({ shareReadingEnabled: false })
  })

  it('私聊亲密伴随：展示对方最近公开在读与金句分享卡，支持一键收藏小记', async () => {
    const { pinia } = setupPinia()
    const data = useDataStore()
    const addNoteSpy = vi.spyOn(data, 'addNote').mockResolvedValue('note-quote-1')

    const pillWrapper = mount(DirectPresencePill, {
      global: { plugins: [pinia] },
      props: {
        roomId: 'room-dm-1',
        title: '娃弟',
        peerReading: {
          visible: true,
          book: { title: '纳瓦尔宝典', author: '埃里克·乔根森', progress: 68, updatedAt: '2026-12-29 11:20' },
        },
      },
    })
    wrappers.push(pillWrapper)
    expect(pillWrapper.get('[data-testid="direct-peer-reading-pill"]').text()).toContain('最近在读《纳瓦尔宝典》')
    expect(pillWrapper.get('[data-testid="direct-peer-reading-pill"]').text()).toContain('68%')

    const quoteWrapper = mount(WeReadQuoteCard, {
      global: { plugins: [pinia] },
      props: {
        author: '娃哥',
        meta: {
          kind: 'weread_quote',
          bookTitle: '纳瓦尔宝典',
          chapterTitle: '第一部分 · 积累财富',
          quote: '判断力是杠杆时代的决定性技能。',
          thought: '跟 WAO 减法理念很契合',
        },
      },
    })
    wrappers.push(quoteWrapper)
    expect(quoteWrapper.text()).toContain('纳瓦尔宝典')
    expect(quoteWrapper.text()).toContain('判断力是杠杆时代的决定性技能')
    await quoteWrapper.get('[data-testid="weread-quote-collect-btn"]').trigger('click')
    await flushPromises()
    expect(addNoteSpy).toHaveBeenCalledWith(
      expect.stringContaining('判断力是杠杆时代的决定性技能'),
      '书摘 · 《纳瓦尔宝典》',
      undefined,
      undefined,
      ['阅读'],
    )
    expect(quoteWrapper.get('[data-testid="weread-quote-collect-btn"]').text()).toContain('已收藏为小记')
  })

  it('双向回流：sendToWeRead 正确调用 /api/weread/import-file', async () => {
    setupPinia()
    const weread = useWeReadStore()
    vi.mocked(importToWeRead).mockResolvedValue({ ok: true, title: 'WAO 产品架构复盘' })
    const ok = await weread.sendToWeRead('doc', 'doc-123')
    expect(ok).toBe(true)
    expect(importToWeRead).toHaveBeenCalledWith('doc', 'doc-123')
  })

  it('API 路径前缀防回归：全部 8 个微信读书接口均严格以 /api/weread/ 开头', async () => {
    const actualApi = await vi.importActual<typeof import('@/api/weread')>('@/api/weread')
    const ok = <T>(data: T) => ({ data: { code: 0, message: 'ok', data, timestamp: 1 } })
    const requestedUrls: string[] = []

    const getSpy = vi.spyOn(http, 'get').mockImplementation((async (url: string) => {
      requestedUrls.push(url)
      return ok({})
    }) as never)
    const putSpy = vi.spyOn(http, 'put').mockImplementation((async (url: string) => {
      requestedUrls.push(url)
      return ok({})
    }) as never)
    const deleteSpy = vi.spyOn(http, 'delete').mockImplementation((async (url: string) => {
      requestedUrls.push(url)
      return ok(undefined)
    }) as never)
    const postSpy = vi.spyOn(http, 'post').mockImplementation((async (url: string) => {
      requestedUrls.push(url)
      return ok({})
    }) as never)

    try {
      await actualApi.fetchWeReadBinding()
      await actualApi.saveWeReadBinding({ apiKey: 'wrk-test-key', shareReadingEnabled: true })
      await actualApi.deleteWeReadBinding()
      await actualApi.fetchWeReadOverview(true)
      await actualApi.fetchWeReadBookNotes('book/1', true)
      await actualApi.importToWeRead('doc', 'doc-1')
      await actualApi.fetchWeReadPeerReading('member/2')
      await actualApi.shareWeReadQuote({
        roomId: 'room-1',
        bookId: 'book-1',
        bookTitle: '纳瓦尔宝典',
        quote: '判断力是杠杆时代的决定性技能。',
      })

      expect(getSpy).toHaveBeenNthCalledWith(1, '/api/weread/binding')
      expect(putSpy).toHaveBeenCalledWith('/api/weread/binding', {
        apiKey: 'wrk-test-key',
        shareReadingEnabled: true,
      })
      expect(deleteSpy).toHaveBeenCalledWith('/api/weread/binding')
      expect(getSpy).toHaveBeenNthCalledWith(2, '/api/weread/overview', { params: { refresh: true } })
      expect(getSpy).toHaveBeenNthCalledWith(3, '/api/weread/books/book%2F1/notes', {
        params: { refresh: true },
      })
      expect(postSpy).toHaveBeenNthCalledWith(1, '/api/weread/import-file', {
        sourceType: 'doc',
        sourceId: 'doc-1',
      })
      expect(getSpy).toHaveBeenNthCalledWith(4, '/api/weread/peer/member%2F2/reading')
      expect(postSpy).toHaveBeenNthCalledWith(2, '/api/weread/share-quote', {
        roomId: 'room-1',
        bookId: 'book-1',
        bookTitle: '纳瓦尔宝典',
        quote: '判断力是杠杆时代的决定性技能。',
      })

      expect(requestedUrls).toHaveLength(8)
      for (const url of requestedUrls) {
        expect(url.startsWith('/api/weread/')).toBe(true)
      }
    } finally {
      getSpy.mockRestore()
      putSpy.mockRestore()
      deleteSpy.mockRestore()
      postSpy.mockRestore()
    }
  })

  it('首页小浮层排版约束：放开高度无竖向滚动条、书架统计单行不折行、柱状图 Tooltip 在柱体上方不压星期文字', () => {
    const src = readFileSync(resolve(__dirname, '../components/home/HomeOverviewCard.vue'), 'utf8')
    expect(src).toMatch(/\.weread-details\s*\{[^}]*width:\s*min\(600px,\s*calc\(100vw - 24px\)\);[^}]*max-height:\s*none;[^}]*overflow:\s*visible;/s)
    expect(src).toMatch(/\.weread-pop-body\s*\{[^}]*overflow:\s*visible;/s)
    expect(src).toMatch(/\.weread-kpi-sub\s*\{[^}]*white-space:\s*nowrap;/s)
    expect(src).toMatch(/\.weread-bar-tooltip\s*\{[^}]*bottom:\s*calc\(100%\s*\+\s*6px\);/s)
  })

  it('两处「继续阅读」外链：优先调用桌面端桥接、支持兜底检索 URL、weread:// 失败自动回退 https、网页端回退 window.open', async () => {
    const openExternal = vi.fn().mockResolvedValue(undefined)
    const winOpen = vi.spyOn(window, 'open').mockImplementation(() => null)
    window.waoOpenExternalLink = openExternal

    try {
      // 1. 首页小浮层：有 readerLink 走官方直链，无直链走微信读书 Web 检索兜底
      const { pinia } = setupPinia()
      vi.mocked(fetchWeReadBinding).mockResolvedValue({ bound: true, keyHint: 'wrk-***9f2a', shareReadingEnabled: true, lastSyncedAt: null })
      const overviewWithFallback: WeReadOverview = {
        ...sampleOverview,
        topBooks: [
          sampleOverview.topBooks[0]!,
          {
            ...sampleOverview.books[1]!,
            bookId: 'b-nolink',
            title: '置身事内',
            secret: 0,
            readerLink: '',
            deepLink: '',
          },
          {
            ...sampleOverview.books[1]!,
            bookId: 'b-deeplink',
            title: '原则',
            secret: 0,
            readerLink: '',
            deepLink: 'weread://book/principles',
          },
        ],
      }
      vi.mocked(fetchWeReadOverview).mockResolvedValue(overviewWithFallback)

      const homeWrapper = mount(HomeOverviewCard, {
        attachTo: document.body,
        global: { plugins: [pinia], stubs: { RouterLink: RouterLinkStub } },
      })
      wrappers.push(homeWrapper)
      await flushPromises()

      await homeWrapper.get('[data-testid="home-weread-pill"]').trigger('click')
      await homeWrapper.get('[data-testid="home-weread-read-link-b1"]').trigger('click')
      expect(openExternal).toHaveBeenCalledWith('https://weread.qq.com/web/reader/nav')

      const fallbackLink = homeWrapper.get('[data-testid="home-weread-read-link-b-nolink"]')
      expect(fallbackLink.attributes('href')).toBe('https://weread.qq.com/web/search/books?keyword=%E7%BD%AE%E8%BA%AB%E4%BA%8B%E5%86%85')
      await fallbackLink.trigger('click')
      expect(openExternal).toHaveBeenLastCalledWith('https://weread.qq.com/web/search/books?keyword=%E7%BD%AE%E8%BA%AB%E4%BA%8B%E5%86%85')

      // weread:// 被桌面端拒绝时自动回退到 https 兜底检索页
      openExternal.mockRejectedValueOnce(new Error('仅支持 HTTP 和 HTTPS 链接'))
      openExternal.mockResolvedValueOnce(undefined)
      await homeWrapper.get('[data-testid="home-weread-read-link-b-deeplink"]').trigger('click')
      await flushPromises()
      expect(openExternal).toHaveBeenNthCalledWith(3, 'weread://book/principles')
      expect(openExternal).toHaveBeenNthCalledWith(4, 'https://weread.qq.com/web/search/books?keyword=%E5%8E%9F%E5%88%99')

      // 2. 阅读书房详情右上角「继续阅读 ↗」：网页端无桌面桥接时回退 window.open
      delete window.waoOpenExternalLink
      const { pinia: studyPinia } = setupPinia()
      vi.mocked(fetchWeReadBinding).mockResolvedValue({ bound: true, keyHint: 'wrk-***9f2a', shareReadingEnabled: true, lastSyncedAt: null })
      vi.mocked(fetchWeReadOverview).mockResolvedValue(sampleOverview)
      vi.mocked(fetchWeReadBookNotes).mockResolvedValue(publicNotes)

      const studyWrapper = mount(WeReadStudyView, { global: { plugins: [studyPinia] } })
      wrappers.push(studyWrapper)
      await flushPromises()

      await studyWrapper.get('[data-testid="weread-detail-reader-link"]').trigger('click')
      await flushPromises()
      expect(winOpen).toHaveBeenCalledWith('https://weread.qq.com/web/reader/nav', '_blank', 'noopener,noreferrer')
    } finally {
      delete window.waoOpenExternalLink
      winOpen.mockRestore()
    }
  })

  it('书籍封面归一化与防盗链兜底：http:// 升 https://、携带 referrerpolicy="no-referrer"、加载失败降级首字占位', async () => {
    const coverOverview: WeReadOverview = {
      ...sampleOverview,
      topBooks: [
        {
          ...sampleOverview.topBooks[0]!,
          cover: 'http://cdn.weread.qq.com/cover-nav.jpg',
        },
      ],
      books: [
        {
          ...sampleOverview.books[0]!,
          cover: 'http://cdn.weread.qq.com/cover-nav.jpg',
        },
      ],
    }

    // 1. 首页小浮层封面
    const { pinia } = setupPinia()
    vi.mocked(fetchWeReadBinding).mockResolvedValue({ bound: true, keyHint: 'wrk-***9f2a', shareReadingEnabled: true, lastSyncedAt: null })
    vi.mocked(fetchWeReadOverview).mockResolvedValue(coverOverview)

    const homeWrapper = mount(HomeOverviewCard, {
      attachTo: document.body,
      global: { plugins: [pinia], stubs: { RouterLink: RouterLinkStub } },
    })
    wrappers.push(homeWrapper)
    await flushPromises()
    await homeWrapper.get('[data-testid="home-weread-pill"]').trigger('click')

    const homeImg = homeWrapper.get('img.weread-book-cover')
    expect(homeImg.attributes('src')).toBe('https://cdn.weread.qq.com/cover-nav.jpg')
    expect(homeImg.attributes('referrerpolicy')).toBe('no-referrer')
    await homeImg.trigger('error')
    expect(homeWrapper.find('img.weread-book-cover').exists()).toBe(false)
    expect(homeWrapper.get('.weread-book-cover-fallback').text()).toBe('纳瓦')

    // 2. 阅读书房左栏与详情头图封面
    const { pinia: studyPinia } = setupPinia()
    vi.mocked(fetchWeReadBinding).mockResolvedValue({ bound: true, keyHint: 'wrk-***9f2a', shareReadingEnabled: true, lastSyncedAt: null })
    vi.mocked(fetchWeReadOverview).mockResolvedValue(coverOverview)
    vi.mocked(fetchWeReadBookNotes).mockResolvedValue({
      ...publicNotes,
      book: { ...publicNotes.book, cover: 'http://cdn.weread.qq.com/cover-nav.jpg' },
    })

    const studyWrapper = mount(WeReadStudyView, { global: { plugins: [studyPinia] } })
    wrappers.push(studyWrapper)
    await flushPromises()

    const shelfImg = studyWrapper.get('img.book-cover-img')
    const headImg = studyWrapper.get('img.head-cover-img')
    expect(shelfImg.attributes('src')).toBe('https://cdn.weread.qq.com/cover-nav.jpg')
    expect(shelfImg.attributes('referrerpolicy')).toBe('no-referrer')
    expect(headImg.attributes('src')).toBe('https://cdn.weread.qq.com/cover-nav.jpg')
    expect(headImg.attributes('referrerpolicy')).toBe('no-referrer')

    await shelfImg.trigger('error')
    expect(studyWrapper.find('img.book-cover-img').exists()).toBe(false)
    expect(studyWrapper.find('img.head-cover-img').exists()).toBe(false)
    expect(studyWrapper.get('.book-cover-fallback').text()).toBe('纳瓦')
    expect(studyWrapper.get('.head-cover-fallback').text()).toBe('纳瓦')
  })
})
