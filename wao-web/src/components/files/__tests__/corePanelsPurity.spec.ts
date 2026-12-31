import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { createPinia, setActivePinia } from 'pinia'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import ChatHistoryPanel from '@/components/chat/ChatHistoryPanel.vue'
import WorkdayRhythmDailyPanel from '@/components/workday/WorkdayRhythmDailyPanel.vue'
import ProjectAssetsPanel from '@/components/files/ProjectAssetsPanel.vue'
import WeKnoraSyncPanel from '@/components/weknora/WeKnoraSyncPanel.vue'
import { messages } from '@/api/conversations'
import {
  fetchRhythmDashboard,
  setRhythmOccurrenceCompleted,
  setRhythmWorkdayStatus,
  updateRhythmTimer,
} from '@/api/workdayRhythm'
import {
  getSyncOverview,
  getSyncProgress,
  saveSyncSettings,
  runSync,
  runKnowledgeSync,
  getSyncSource,
} from '@/api/weknoraSync'
import { useDataStore } from '@/stores/data'

vi.mock('vue-router', () => ({ useRoute: () => ({ query: {} }) }))

vi.mock('@/api/conversations', () => ({
  messages: vi.fn(),
}))

vi.mock('@/api/workdayRhythm', () => ({
  fetchRhythmDashboard: vi.fn(),
  setRhythmOccurrenceCompleted: vi.fn(),
  setRhythmWorkdayStatus: vi.fn(),
  updateRhythmTimer: vi.fn(),
}))

vi.mock('@/api/weknoraSync', () => ({
  getSyncOverview: vi.fn(),
  getSyncProgress: vi.fn(),
  saveSyncSettings: vi.fn(),
  runSync: vi.fn(),
  runKnowledgeSync: vi.fn(),
  getSyncSource: vi.fn(),
}))

const TARGET_FILES = [
  'components/chat/ChatHistoryPanel.vue',
  'components/workday/WorkdayRhythmDailyPanel.vue',
  'components/files/ProjectAssetsPanel.vue',
  'components/weknora/WeKnoraSyncPanel.vue',
] as const

const readComponent = (rel: string) => readFileSync(resolve(__dirname, '../../..', rel), 'utf8')
const wrappers: VueWrapper[] = []

beforeEach(() => {
  vi.clearAllMocks()
  localStorage.clear()
  setActivePinia(createPinia())
})

afterEach(() => {
  for (const w of wrappers.splice(0)) w.unmount()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('E67 核心业务面板纯净减噪与单焦点门禁', () => {
  it('静态守卫：4 面板清零 backdrop-filter、will-change、无限动画与冗余自嗨文案，保留 E40 定时器守卫', () => {
    for (const rel of TARGET_FILES) {
      const src = readComponent(rel)
      expect(src, `${rel} 严禁 backdrop-filter`).not.toMatch(/backdrop-filter/i)
      expect(src, `${rel} 严禁 will-change`).not.toMatch(/will-change\s*:/i)
      expect(src, `${rel} 严禁无限循环动画`).not.toMatch(/animation\s*:[^;]*\binfinite\b/i)
      expect(src, `${rel} 严禁 @keyframes 动画`).not.toMatch(/@keyframes\b/i)
    }

    const rhythmSrc = readComponent('components/workday/WorkdayRhythmDailyPanel.vue')
    expect(rhythmSrc).not.toContain('DAILY MUST-DO')
    expect(rhythmSrc).toContain('onWindowBlur')
    expect(rhythmSrc).toContain('onWindowFocus')
    expect(rhythmSrc).toContain('onVisibilityChange')
    expect(rhythmSrc).toContain('onBeforeUnmount')

    const assetsSrc = readComponent('components/files/ProjectAssetsPanel.vue')
    expect(assetsSrc).not.toContain('HTML 进入隔离托管')

    const syncSrc = readComponent('components/weknora/WeKnoraSyncPanel.vue')
    expect(syncSrc).not.toContain('WAO → WEKNORA')
    expect(syncSrc).not.toContain('当前为无需 Embedding 的 Wiki 模式')
    expect(syncSrc).not.toContain('在 WAO 维护原始内容')
    expect(syncSrc).toContain('onBeforeUnmount')
  })

  it('ChatHistoryPanel：搜索框支持清除按钮、Esc 分段清空/关闭与定位选中态', async () => {
    vi.useFakeTimers()
    vi.mocked(messages).mockResolvedValue({
      messages: [
        {
          seq: 10,
          senderId: 'u1',
          author: '林岚',
          body: '今天同步一下项目素材清单',
          createdAt: '2026-12-31T09:30:00Z',
          revision: 1,
          recalled: false,
        },
      ],
      attachments: [],
    } as never)

    const wrapper = mount(ChatHistoryPanel, {
      props: {
        room: { id: 'r1', lastSeq: 10, joinedSeq: 0 } as never,
        people: [{ memberId: 'u1', name: '林岚' }] as never,
        rows: [],
        member: 'me',
      },
    })
    wrappers.push(wrapper)
    await flushPromises()

    await wrapper.get('.history-hit').trigger('click')
    expect(wrapper.get('.history-hit').attributes('aria-current')).toBe('true')
    expect(wrapper.emitted('locate')).toEqual([[10]])

    const input = wrapper.get('input[type="search"]')
    await input.setValue('素材')
    expect(wrapper.find('.search-clear').exists()).toBe(true)

    await input.trigger('keydown', { key: 'Escape' })
    expect((input.element as HTMLInputElement).value).toBe('')
    expect(wrapper.emitted('close')).toBeUndefined()

    await input.trigger('keydown', { key: 'Escape' })
    expect(wrapper.emitted('close')).toHaveLength(1)

    await vi.advanceTimersByTimeAsync(250)
    await flushPromises()
    expect(wrapper.find('.history-hit').exists()).toBe(true)

    wrapper.unmount()
    wrappers.splice(wrappers.indexOf(wrapper), 1)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('WorkdayRhythmDailyPanel：移除英文 Eyebrow 且多倒计时仅保留单个主焦点按钮', async () => {
    vi.mocked(fetchRhythmDashboard).mockResolvedValue({
      date: '2026-12-31',
      workday: true,
      workdayOverride: null,
      workWeekLabel: '周一至周五',
      completedCount: 0,
      totalCount: 2,
      checklist: [
        {
          id: 'c1',
          itemId: 'i1',
          occurrenceDate: '2026-12-31',
          kind: 'CUSTOM',
          category: 'WORK',
          title: '晨间专注',
          itemType: 'COUNTDOWN',
          durationSeconds: 1500,
          timerRemainingSeconds: 1500,
          timerRunning: false,
          startTime: '09:00',
          dueTime: '12:00',
          dueNextDay: false,
          completedAt: null,
          completedOnTime: null,
          status: 'DUE',
        },
        {
          id: 'c2',
          itemId: 'i2',
          occurrenceDate: '2026-12-31',
          kind: 'CUSTOM',
          category: 'LIFE',
          title: '晚间复盘',
          itemType: 'COUNTDOWN',
          durationSeconds: 900,
          timerRemainingSeconds: 900,
          timerRunning: false,
          startTime: '20:00',
          dueTime: '22:00',
          dueNextDay: false,
          completedAt: null,
          completedOnTime: null,
          status: 'UPCOMING',
        },
      ],
    } as never)

    const wrapper = mount(WorkdayRhythmDailyPanel, {
      props: { date: '2026-12-31' },
    })
    wrappers.push(wrapper)
    await flushPromises()

    expect(wrapper.text()).not.toContain('DAILY MUST-DO')
    expect(wrapper.findAll('.timer-primary')).toHaveLength(1)
    expect(setRhythmOccurrenceCompleted).not.toHaveBeenCalled()
    expect(setRhythmWorkdayStatus).not.toHaveBeenCalled()
    expect(updateRhythmTimer).not.toHaveBeenCalled()
  })

  it('ProjectAssetsPanel：单品牌蓝主按钮、搜索过滤与清除交互正常且无隔离托管说教文案', async () => {
    const pinia = createPinia()
    const data = useDataStore(pinia)
    vi.spyOn(data, 'refreshFiles').mockResolvedValue(true)
    vi.spyOn(data, 'refreshImages').mockResolvedValue(true)
    vi.spyOn(data, 'refreshHostedPages').mockResolvedValue(true)
    data.fileLoadState = 'loaded'
    data.files = [
      {
        id: 'f1',
        name: '产品架构.md',
        size: '12 KB',
        icon: 'ri-file-text-line',
        time: '10:00',
        by: '林岚',
        link: '/api/files/f1/download',
        projectId: 'p1',
      },
      {
        id: 'f2',
        name: '接口清单.pdf',
        size: '48 KB',
        icon: 'ri-file-pdf-line',
        time: '10:05',
        by: '林岚',
        link: '/api/files/f2/download',
        projectId: 'p1',
      },
    ]

    const wrapper = mount(ProjectAssetsPanel, {
      props: { projectId: 'p1', projectName: 'WAO' },
      global: {
        plugins: [pinia],
        stubs: { AssetPreviewModal: true, AssetReplaceModal: true, teleport: true, RouterLink: true },
      },
    })
    wrappers.push(wrapper)
    await flushPromises()

    expect(wrapper.text()).not.toContain('HTML 进入隔离托管')
    expect(wrapper.findAll('.upload-button')).toHaveLength(1)
    expect(wrapper.findAll('.asset-row')).toHaveLength(2)

    const searchInput = wrapper.get('.asset-search input')
    await searchInput.setValue('架构')
    expect(wrapper.findAll('.asset-row')).toHaveLength(1)
    expect(wrapper.text()).toContain('产品架构.md')
    expect(wrapper.find('.asset-search-clear').exists()).toBe(true)

    await wrapper.get('.asset-search-clear').trigger('click')
    expect(wrapper.findAll('.asset-row')).toHaveLength(2)
  })

  it('WeKnoraSyncPanel：移除冗余说教横幅、单焦点品牌蓝主按钮且卸载清理轮询定时器', async () => {
    vi.useFakeTimers()
    vi.mocked(getSyncOverview).mockResolvedValue({
      ownerId: 'owner',
      configured: true,
      settings: {
        kbId: '8f7e78c1-4933-4dec-bce3-f35dd8f4e698',
        modules: ['docs'],
        batchLimit: 20,
        syncDeletes: true,
        enabled: true,
        liveSync: true,
        time: '02:00',
        revision: 1,
        hasKey: true,
      },
      catalog: [{ id: 'docs', label: '知识库文档', scope: '本人', count: 41 }],
      runs: [
        {
          id: 'run-1',
          created_at: '2026-12-31T02:00:00Z',
          trigger_type: 'manual',
          status: 'completed',
          uploaded: 12,
          skipped: 29,
          removed: 0,
          remaining: 0,
          failed: 0,
          message: '完成',
        },
      ],
      items: [],
      totals: { tracked: 41, transferred: 41, failed: 0 },
    } as never)
    vi.mocked(getSyncProgress).mockResolvedValue({ runs: [], items: [] })

    const wrapper = mount(WeKnoraSyncPanel)
    wrappers.push(wrapper)
    await flushPromises()

    expect(wrapper.text()).not.toContain('WAO → WEKNORA')
    expect(wrapper.text()).not.toContain('当前为无需 Embedding 的 Wiki 模式')
    expect(wrapper.findAll('button.primary')).toHaveLength(1)
    expect(wrapper.get('button.primary').text()).toContain('立即同步')
    expect(wrapper.get('.save-row button').classes()).not.toContain('primary')
    expect(saveSyncSettings).not.toHaveBeenCalled()
    expect(runSync).not.toHaveBeenCalled()
    expect(runKnowledgeSync).not.toHaveBeenCalled()
    expect(getSyncSource).not.toHaveBeenCalled()

    wrapper.unmount()
    wrappers.splice(wrappers.indexOf(wrapper), 1)
    expect(vi.getTimerCount()).toBe(0)
  })
})
