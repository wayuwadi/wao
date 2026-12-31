import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import GlobalSearch from '@/components/overlays/GlobalSearch.vue'
import { DEFAULT_BUILTIN_MENUS } from '@/config/nav'
import { useSessionStore } from '@/stores/session'
import { useConversations } from '@/stores/conversations'
import { useWeReadStore } from '@/stores/weread'
import { useTheme } from '@/composables/theme'
import { resetWaoTimeGlobalForTest } from '@/composables/waoTimeGlobal'
import { clearGlobalSearchSourcesCache } from '@/composables/useGlobalSearchSources'
import { fetchVoiceRecordingFolders, fetchVoiceRecordings } from '@/api/voiceRecordings'
import { fetchWeReadBinding, fetchWeReadBookNotes, fetchWeReadOverview } from '@/api/weread'
import { searchWords } from '@/api/lookup'
import { messages as fetchConversationMessages } from '@/api/conversations'
import {
  isCommandQuery,
  splitHighlightSegments,
  stripCommandPrefix,
} from '@/utils/globalSearchCommands'

const mockAutoEvolveOpen = vi.fn()
const mockPersonalRecapOpen = vi.fn()

vi.mock('@/api/board', () => ({
  fetchSearchDocuments: vi.fn(async () => []),
  fetchKbs: vi.fn(async () => []),
}))
vi.mock('@/api/navigationLayout', () => ({
  fetchNavigationLayout: vi.fn().mockResolvedValue({ revision: 'none', layout: null }),
}))
vi.mock('@/api/system', () => ({
  fetchBuiltinMenuRegistry: vi.fn(async () => ({ version: 1, menus: DEFAULT_BUILTIN_MENUS })),
  fetchExternalAppRegistry: vi.fn(async () => ({ version: 1, apps: [] })),
}))
vi.mock('@/composables/useAutoEvolve', () => ({
  useAutoEvolve: () => ({ openModal: mockAutoEvolveOpen }),
}))
vi.mock('@/composables/usePersonalRecap', () => ({
  usePersonalRecap: () => ({ openModal: mockPersonalRecapOpen }),
}))
vi.mock('@/api/voiceRecordings', () => ({
  fetchVoiceRecordings: vi.fn(async () => []),
  fetchVoiceRecordingFolders: vi.fn(async () => ({
    folders: [],
    totalCount: 0,
    uncategorizedCount: 0,
  })),
}))
vi.mock('@/api/weread', () => ({
  fetchWeReadBinding: vi.fn(async () => ({
    bound: false,
    keyHint: null,
    shareReadingEnabled: true,
    lastSyncedAt: null,
  })),
  fetchWeReadOverview: vi.fn(async () => null),
  fetchWeReadBookNotes: vi.fn(async () => ({
    book: { bookId: '', title: '', author: '', cover: '', progress: 0, readingTimeSec: 0, secret: 0, readerLink: '' },
    chapters: [],
  })),
  saveWeReadBinding: vi.fn(),
  deleteWeReadBinding: vi.fn(),
  importToWeRead: vi.fn(),
}))
vi.mock('@/api/lookup', () => ({
  searchWords: vi.fn(async () => []),
}))
vi.mock('@/api/conversations', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/conversations')>()
  return {
    ...actual,
    inbox: vi.fn(async () => ({ rooms: [], people: [], calls: [] })),
    messages: vi.fn(async () => ({ messages: [], reactions: [] })),
  }
})

const searchData = vi.hoisted(() => ({
  ensureDomainsLoaded: vi.fn(),
  files: [] as import('@/types').FileItem[],
  loadStates: { tasks: 'loaded', files: 'loaded', projects: 'loaded' },
  taskLoadState: 'loaded',
  areaColor: () => '',
  tasksByProject: () => [],
  projects: [] as import('@/types').Project[],
  tasks: [] as import('@/types').Task[],
  docs: {},
  kbs: [],
  projectById: vi.fn(),
}))
vi.mock('@/stores/data', () => ({ useDataStore: () => searchData }))

function makeRouter() {
  return createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/communication', name: 'communication', component: { template: '<div />' } },
      { path: '/voice-recordings', name: 'voice-recordings', component: { template: '<div />' } },
      { path: '/reading', name: 'reading', component: { template: '<div />' } },
      { path: '/lookup', name: 'lookup', component: { template: '<div />' } },
      { path: '/todo', name: 'todo', component: { template: '<div />' } },
      { path: '/notes', name: 'notes', component: { template: '<div />' } },
      { path: '/settings', name: 'settings', component: { template: '<div />' } },
      { path: '/:pathMatch(.*)*', component: { template: '<div />' } },
    ],
  })
}

function seedSignedInSession() {
  const session = useSessionStore()
  session.account = {
    accountId: 'acc-1',
    member: { id: 'u1', name: '测试成员' },
  } as unknown as import('@/api/auth').AuthSession
}

beforeEach(() => {
  vi.clearAllMocks()
  clearGlobalSearchSourcesCache()
  resetWaoTimeGlobalForTest()
  localStorage.clear()
  sessionStorage.clear()
  setActivePinia(createPinia())
  searchData.files = []
  searchData.projects = []
  searchData.tasks = []
  vi.mocked(fetchVoiceRecordings).mockResolvedValue([])
  vi.mocked(fetchVoiceRecordingFolders).mockResolvedValue({
    folders: [],
    totalCount: 0,
    uncategorizedCount: 0,
  })
  vi.mocked(fetchWeReadBinding).mockResolvedValue({
    bound: false,
    keyHint: null,
    shareReadingEnabled: true,
    lastSyncedAt: null,
  })
  vi.mocked(searchWords).mockResolvedValue([])
  vi.mocked(fetchConversationMessages).mockResolvedValue({ messages: [], reactions: [] })
})

afterEach(() => {
  resetWaoTimeGlobalForTest()
})

describe('Wave 3B 辅助工具', () => {
  it('识别 > / 》 指令前缀并安全拆分高亮片段', () => {
    expect(isCommandQuery('>主题')).toBe(true)
    expect(isCommandQuery('  》自进化')).toBe(true)
    expect(isCommandQuery('普通搜索')).toBe(false)
    expect(stripCommandPrefix('》  主题 赛博 ')).toBe('主题 赛博')

    const segments = splitHighlightSegments('前端 <img onerror=alert(1)> 超级中枢', '超级中枢')
    expect(segments).toEqual([
      { text: '前端 <img onerror=alert(1)> ', match: false },
      { text: '超级中枢', match: true },
    ])
  })
})

describe('Wave 3B 跨模块秒搜（聊天 / 录音 / 书房 / 查词）与实时预览卡', () => {
  it('跨 4 大新数据源命中并在宽屏右侧预览卡同步高亮，回车精准直达', async () => {
    seedSignedInSession()

    // 1) Chat store
    const chats = useConversations()
    chats.ready = true
    chats.state = {
      ...chats.state,
      rooms: [
        {
          id: 'room-alpha',
          direct: false,
          title: '产品研发群',
          ownerId: 'u1',
          lastSeq: 42,
          updatedAt: '2026-12-30T10:00:00Z',
          joinedSeq: 1,
          readSeq: 40,
          pinned: false,
          muted: false,
          preview: '今晚确认星辰发布节奏',
          unread: 0,
        },
      ],
      people: [
        { roomId: 'room-alpha', memberId: 'u2', name: '林小星', joinedSeq: 1, readSeq: 40 },
      ],
    }
    chats.rememberPage(chats.state.rooms[0]!, {
      messages: [
        {
          seq: 41,
          senderId: 'u2',
          author: '林小星',
          body: '请大家确认星辰联调清单 <script>alert(1)</script>',
          replySeq: null,
          quote: null,
          fileName: null,
          mediaType: null,
          createdAt: '2026-12-30T09:50:00Z',
          revision: 1,
          recalled: false,
        },
      ],
      reactions: [],
    })

    // 2) Voice recordings
    vi.mocked(fetchVoiceRecordings).mockResolvedValue([
      {
        id: 'voice-9',
        folderId: 'vf-1',
        source: 'wechat',
        externalVoiceId: 'ext-9',
        externalVersion: 1,
        title: '星辰项目周会录音',
        recordedAt: Date.now(),
        durationMs: 120000,
        excerpt: '重点讨论星辰里程碑与风险控制',
        hasRawHtml: false,
        hasAnalysis: true,
        userEdited: false,
        waoTemplateId: null,
        archivedDocId: null,
      },
    ])
    vi.mocked(fetchVoiceRecordingFolders).mockResolvedValue({
      folders: [{ id: 'vf-1', name: '周会归档', sortOrder: 1, count: 1 }],
      totalCount: 1,
      uncategorizedCount: 0,
    })

    // 3) WeRead
    vi.mocked(fetchWeReadBinding).mockResolvedValue({
      bound: true,
      keyHint: 'wr_***',
      shareReadingEnabled: true,
      lastSyncedAt: '2026-12-30T08:00:00Z',
    })
    vi.mocked(fetchWeReadOverview).mockResolvedValue({
      stale: false,
      weeklyDurationSec: 3600,
      weeklyCompareSec: 600,
      weeklyActiveDays: 5,
      streakDays: 3,
      dailyBars: [],
      shelfTotalCount: 1,
      ebookCount: 1,
      albumCount: 0,
      mpCount: 0,
      topBooks: [],
      books: [
        {
          bookId: 'book-42',
          title: '星辰大海的产品方法论',
          author: '张三',
          cover: '',
          category: '商业',
          progress: 68,
          readingTimeSec: 7200,
          readUpdateTime: Date.now(),
          finishReading: false,
          isTop: true,
          secret: 0,
          noteCount: 2,
          reviewCount: 0,
          bookmarkCount: 1,
          totalNoteCount: 2,
          readerLink: '',
          deepLink: '',
        },
      ],
    })
    vi.mocked(fetchWeReadBookNotes).mockResolvedValue({
      book: {
        bookId: 'book-42',
        title: '星辰大海的产品方法论',
        author: '张三',
        cover: '',
        progress: 68,
        readingTimeSec: 7200,
        secret: 0,
        readerLink: '',
      },
      chapters: [
        {
          chapterUid: 1,
          chapterTitle: '第一章 系统思维',
          items: [
            {
              id: 'hl-1',
              type: 'highlight',
              markText: '星辰般的清晰目标能让团队少走弯路',
              createdAt: '2026-12-29',
            },
          ],
        },
      ],
    })

    // 4) Lookup wordbook
    vi.mocked(searchWords).mockResolvedValue([
      {
        id: 'word-1',
        term: 'astral',
        meaning: 'adj. 星辰的；星界的',
        hits: 4,
        revision: 1,
        mastered: false,
        firstSeen: '2026-12-01',
        lastSeen: '2026-12-30',
      },
    ])

    const router = makeRouter()
    await router.push('/todo')
    const wrapper = mount(GlobalSearch, {
      global: { plugins: [router], stubs: { teleport: true } },
    })
    await flushPromises()

    await wrapper.get('input').setValue('星辰')
    await flushPromises()

    // Chat hit & XSS-safe preview; distinguish room-level vs message-level hits
    await wrapper.get('[data-scope="chat"]').trigger('click')
    const chatRows = wrapper.findAll('.result')
    expect(chatRows.length).toBeGreaterThanOrEqual(2)
    expect(chatRows[0]!.get('.r-title').text()).toBe('产品研发群')
    expect(chatRows[0]!.get('.r-badge').text()).toContain('会话')
    expect(chatRows[0]!.get('.r-badge').classes()).not.toContain('is-message')
    expect(chatRows[1]!.get('.r-title').text()).toContain('林小星 · 产品研发群')
    expect(chatRows[1]!.get('.r-badge').text()).toBe('消息 #41')
    expect(chatRows[1]!.get('.r-badge').classes()).toContain('is-message')
    expect(wrapper.find('.preview-shortcuts').exists()).toBe(false)
    // Select the message result (second item)
    await wrapper.get('input').trigger('keydown', { key: 'ArrowDown' })
    await flushPromises()
    expect(wrapper.get('.preview-pane').text()).toContain('产品研发群')
    expect(wrapper.get('.preview-pane').text()).toContain('星辰')
    expect(wrapper.find('.preview-pane script').exists()).toBe(false)
    await wrapper.get('input').trigger('keydown', { key: 'Enter' })
    await flushPromises()
    expect(router.currentRoute.value.path).toBe('/communication')
    expect(router.currentRoute.value.query).toEqual({ room: 'room-alpha', message: '41' })

    // Voice hit
    await wrapper.get('[data-scope="voice"]').trigger('click')
    expect(wrapper.findAll('.result')).toHaveLength(1)
    expect(wrapper.get('.preview-pane').text()).toContain('周会归档')
    await wrapper.get('input').trigger('keydown', { key: 'Enter' })
    await flushPromises()
    expect(router.currentRoute.value.path).toBe('/voice-recordings')
    expect(router.currentRoute.value.query).toEqual({ id: 'voice-9' })

    // WeRead hit
    const weRead = useWeReadStore()
    const focusSpy = vi.spyOn(weRead, 'requestFocusNotes')
    await wrapper.get('[data-scope="weread"]').trigger('click')
    expect(wrapper.findAll('.result')).toHaveLength(1)
    expect(wrapper.get('.preview-pane').text()).toContain('第一章 系统思维')
    await wrapper.get('input').trigger('keydown', { key: 'Enter' })
    await flushPromises()
    expect(focusSpy).toHaveBeenCalledWith('book-42')
    expect(router.currentRoute.value.path).toBe('/reading')
    expect(router.currentRoute.value.query).toEqual({ book: 'book-42' })

    // Lookup hit
    await wrapper.get('[data-scope="lookup"]').trigger('click')
    expect(wrapper.findAll('.result')).toHaveLength(1)
    expect(wrapper.get('.result').text()).toContain('astral')
    await wrapper.get('input').trigger('keydown', { key: 'Enter' })
    await flushPromises()
    expect(router.currentRoute.value.path).toBe('/lookup')
    expect(router.currentRoute.value.query).toEqual({ q: 'astral' })

    wrapper.unmount()
  })

  it('未绑定微信读书或接口异常时静默跳过且 0 报错', async () => {
    seedSignedInSession()
    vi.mocked(fetchVoiceRecordings).mockRejectedValueOnce(new Error('network'))
    vi.mocked(searchWords).mockRejectedValueOnce(new Error('401'))
    vi.mocked(fetchWeReadBinding).mockResolvedValueOnce({
      bound: false,
      keyHint: null,
      shareReadingEnabled: true,
      lastSyncedAt: null,
    })

    const router = makeRouter()
    await router.push('/todo')
    const wrapper = mount(GlobalSearch, {
      global: { plugins: [router], stubs: { teleport: true } },
    })
    await flushPromises()
    await wrapper.get('input').setValue('不存在的词')
    await flushPromises()

    expect(wrapper.find('.search-alert').exists()).toBe(false)
    expect(wrapper.get('[data-scope="weread"]').classes()).toContain('is-empty')
    wrapper.unmount()
  })
})

describe('Wave 3B `>` / `》` 快捷指令模式', () => {
  it('输入 > 或 》 瞬切指令模式，支持中文与拼音过滤、三主题即时切换与自进化唤起', async () => {
    const router = makeRouter()
    await router.push('/todo')
    const wrapper = mount(GlobalSearch, {
      global: { plugins: [router], stubs: { teleport: true } },
    })
    await flushPromises()

    await wrapper.get('input').setValue('>')
    expect(wrapper.find('#global-search-filters').exists()).toBe(false)
    expect(wrapper.find('.command-bar').exists()).toBe(true)
    expect(wrapper.find('.preview-shortcuts').exists()).toBe(false)
    expect(wrapper.get('.footer-hints').text()).toContain('⌫')
    expect(wrapper.get('.footer-hints').text()).toContain('返回搜索')
    expect(wrapper.get('.footer-hints').text()).not.toContain('> 指令')
    expect(wrapper.findAll('.result').length).toBeGreaterThanOrEqual(10)

    // 1) 拼音过滤自进化并执行
    await wrapper.get('input').setValue('》zijinhua')
    expect(wrapper.findAll('.result')).toHaveLength(1)
    expect(wrapper.get('.result').text()).toContain('自进化')
    await wrapper.get('input').trigger('keydown', { key: 'Enter' })
    expect(mockAutoEvolveOpen).toHaveBeenCalledOnce()

    // 2) 过滤主题并一键切换夜幕赛博 / 深色 / 浅色
    const theme = useTheme()
    await wrapper.get('input').setValue('>赛博')
    expect(wrapper.findAll('.result')).toHaveLength(1)
    await wrapper.get('input').trigger('keydown', { key: 'Enter' })
    expect(theme.cyberActive.value).toBe(true)
    expect(document.documentElement.dataset.waoTime).toBe('cyber')

    await wrapper.get('input').setValue('>浅色')
    await wrapper.get('input').trigger('keydown', { key: 'Enter' })
    expect(theme.cyberActive.value).toBe(false)
    expect(theme.mode.value).toBe('light')
    expect(document.documentElement.dataset.theme).toBe('light')

    await wrapper.get('input').setValue('>深色')
    await wrapper.get('input').trigger('keydown', { key: 'Enter' })
    expect(theme.cyberActive.value).toBe(false)
    expect(theme.mode.value).toBe('dark')
    expect(document.documentElement.dataset.theme).toBe('dark')

    // 3) 切换应用图标直达设置通用外观图标区
    await wrapper.get('input').setValue('>图标')
    expect(wrapper.get('.result').text()).toContain('切换应用图标')
    await wrapper.get('input').trigger('keydown', { key: 'Enter' })
    await flushPromises()
    expect(router.currentRoute.value.path).toBe('/settings')
    expect(router.currentRoute.value.query).toEqual({ tab: 'common', field: 'app-icon' })

    // 4) 今日复盘与本周复盘直达对应时间维度
    await wrapper.get('input').setValue('>今日复盘')
    expect(wrapper.findAll('.result')).toHaveLength(1)
    expect(wrapper.get('.result').text()).toContain('今日复盘')
    await wrapper.get('input').trigger('keydown', { key: 'Enter' })
    expect(mockPersonalRecapOpen).toHaveBeenCalledWith('today')

    await wrapper.get('input').setValue('>本周复盘')
    expect(wrapper.findAll('.result')).toHaveLength(1)
    expect(wrapper.get('.result').text()).toContain('本周复盘')
    await wrapper.get('input').trigger('keydown', { key: 'Enter' })
    expect(mockPersonalRecapOpen).toHaveBeenCalledWith('week')

    wrapper.unmount()
  })
})
