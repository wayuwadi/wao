import { describe, expect, it } from 'vitest'
import {
  buildPersonalRecap,
  formatIsoWeekKey,
  formatRecapMarkdown,
  formatRecapOverviewLine,
  formatRecapPlainText,
  formatRecapSelfChatSummary,
  resolveRecapWindow,
} from '@/utils/personalRecap'
import type { AutoEvolveRun } from '@/api/autoEvolve'
import type { VoiceRecordingSummary } from '@/api/voiceRecordings'
import type { WeReadOverview } from '@/api/weread'
import type { Doc, KnowledgeBase, Task } from '@/types'

const NOW = new Date('2026-12-30T20:30:00+08:00')

function makeTask(overrides: Partial<Task> & { id: string; title: string }): Task {
  return {
    project: 'p1',
    status: '已完成',
    pr: 'P1',
    owner: 'u1',
    parts: [],
    due: '2026-12-30',
    desc: '',
    steps: [],
    subs: [],
    files: [],
    docs: [],
    linkTasks: [],
    comments: [],
    custom: [],
    activity: [],
    completedAt: '2026-12-30T11:20:00+08:00',
    ...overrides,
  }
}

function makeDoc(overrides: Partial<Doc> & { id: string; title: string }): Doc {
  return {
    author: 'u1',
    created: '2026-12-30T09:15:00+08:00',
    updated: '2026-12-30T09:15:00+08:00',
    links: [],
    blocks: [],
    backlinks: [],
    kbId: 'kb-notes',
    ...overrides,
  }
}

const kbs: KnowledgeBase[] = [
  { id: 'kb-notes', name: '小记', icon: 'ri-quill-pen-line', color: '#4358d6', project: null, desc: '', folders: [], notes: true },
  { id: 'kb-arch', name: '架构手册', icon: 'ri-book-2-line', color: '#2c8a5b', project: null, desc: '', folders: [] },
]

const wereadOverview: WeReadOverview = {
  stale: false,
  weeklyDurationSec: 15_120, // 4.2h
  weeklyCompareSec: 1_800,
  weeklyActiveDays: 3,
  streakDays: 9,
  dailyBars: [
    { date: '2026-12-28', label: '周一', durationSec: 5_400 },
    { date: '2026-12-29', label: '周二', durationSec: 4_320 },
    { date: '2026-12-30', label: '周三', durationSec: 5_400 },
  ],
  shelfTotalCount: 24,
  ebookCount: 20,
  albumCount: 4,
  mpCount: 0,
  topBooks: [
    {
      bookId: 'b1',
      title: '系统之美',
      author: '梅多斯',
      cover: '',
      category: '',
      progress: 68,
      readingTimeSec: 12_600,
      readUpdateTime: 1798620000,
      finishReading: false,
      isTop: true,
      secret: 0,
      noteCount: 14,
      reviewCount: 3,
      bookmarkCount: 2,
      totalNoteCount: 17,
      readerLink: '',
      deepLink: '',
    },
  ],
  books: [],
}

const voiceList: VoiceRecordingSummary[] = [
  {
    id: 'v1',
    folderId: null,
    source: 'mac',
    externalVoiceId: 'ext-1',
    externalVersion: 1,
    title: 'Wave 5A 评审纪要',
    recordedAt: new Date('2026-12-30T15:00:00+08:00').getTime(),
    durationMs: 18 * 60_000,
    excerpt: '对齐复盘聚合卡方案。\n行动项：补充三主题实拍验收',
    hasRawHtml: false,
    hasAnalysis: true,
    userEdited: false,
    waoTemplateId: null,
    archivedDocId: null,
  },
  {
    id: 'v-old',
    folderId: null,
    source: 'mac',
    externalVoiceId: 'ext-2',
    externalVersion: 1,
    title: '上周旧录音',
    recordedAt: new Date('2026-12-20T15:00:00+08:00').getTime(),
    durationMs: 10 * 60_000,
    excerpt: '不应计入本周',
    hasRawHtml: false,
    hasAnalysis: false,
    userEdited: false,
    waoTemplateId: null,
    archivedDocId: null,
  },
]

const evolveRuns: AutoEvolveRun[] = [
  {
    id: 'run-1',
    ownerMemberId: 'u1',
    status: 'COMPLETED',
    scope: 'pc',
    focusPrompt: null,
    autoDecide: true,
    stopAt: '2026-12-30T22:00:00+08:00',
    maxRounds: 5,
    currentRound: 3,
    minQuotaPct: 15,
    dispatchId: null,
    stopReason: 'COMPLETED',
    deliveredPrs: [
      { number: 433, title: 'Wave 3D 首屏按需切割', url: 'https://example.test/pr/433', sha: '6d3ae4d0' },
      { number: 434, title: 'macOS 托盘快捷中控', url: 'https://example.test/pr/434', sha: '219f6b66' },
    ],
    events: [],
    summaryMarkdown: null,
    startedAt: '2026-12-30T14:00:00+08:00',
    endedAt: '2026-12-30T17:00:00+08:00',
    updatedAt: '2026-12-30T17:00:00+08:00',
    orcaOnline: true,
    notice: null,
  },
]

describe('personalRecap 工具', () => {
  it('正确计算今日与本周时间窗口及 ISO 周次', () => {
    expect(formatIsoWeekKey(NOW)).toBe('2026-W53')
    const todayWin = resolveRecapWindow('today', NOW)
    expect(todayWin.title).toBe('2026-12-30 今日个人复盘')
    expect(todayWin.startDateKey).toBe('2026-12-30')
    expect(todayWin.endDateKey).toBe('2026-12-30')

    const weekWin = resolveRecapWindow('week', NOW)
    expect(weekWin.title).toBe('2026-W53 本周个人复盘')
    expect(weekWin.startDateKey).toBe('2026-12-28')
    expect(weekWin.endDateKey).toBe('2026-12-30')
  })

  it('聚合 5 维实数据并在今日/本周切换时精准统计', () => {
    const tasks: Task[] = [
      makeTask({ id: 't1', title: '完成个人复盘聚合卡', pr: 'P0', completedAt: '2026-12-30T18:00:00+08:00' }),
      makeTask({ id: 't2', title: '周一已收口任务', pr: 'P2', completedAt: '2026-12-28T10:00:00+08:00' }),
      makeTask({ id: 't3', title: '未完成任务', status: '进行中', completedAt: null }),
      makeTask({ id: 't4', title: '他人任务', owner: 'u2', completedAt: '2026-12-30T12:00:00+08:00' }),
    ]
    const docs: Record<string, Doc> = {
      d1: makeDoc({ id: 'd1', title: '今日灵感小记', kbId: 'kb-notes' }),
      d2: makeDoc({
        id: 'd2',
        title: 'Wave 5A 架构设计',
        kbId: 'kb-arch',
        created: '2026-12-20T10:00:00+08:00',
        updated: '2026-12-30T16:00:00+08:00',
      }),
      d3: makeDoc({
        id: 'd3',
        title: '周一旧笔记',
        kbId: 'kb-notes',
        created: '2026-12-28T09:00:00+08:00',
        updated: '2026-12-28T09:00:00+08:00',
      }),
    }

    const todaySnap = buildPersonalRecap({
      period: 'today',
      now: NOW,
      memberId: 'u1',
      tasks,
      docs,
      kbs,
      wereadBound: true,
      wereadOverview,
      voiceRecordings: voiceList,
      autoEvolveActive: null,
      autoEvolveRecent: evolveRuns,
    })

    expect(todaySnap.tasks.total).toBe(1)
    expect(todaySnap.docs.total).toBe(2)
    expect(todaySnap.docs.noteCount).toBe(1)
    expect(todaySnap.docs.docCount).toBe(1)
    expect(todaySnap.weread.visible).toBe(true)
    expect(todaySnap.weread.durationSec).toBe(5_400)
    expect(todaySnap.voice.total).toBe(1)
    expect(todaySnap.voice.actionItems).toEqual(['补充三主题实拍验收'])
    expect(todaySnap.autoEvolve.visible).toBe(true)
    expect(todaySnap.autoEvolve.deliveredPrs).toHaveLength(2)
    expect(formatRecapOverviewLine(todaySnap)).toBe('完成 1 项待办 · 记 2 篇沉淀 · 读 1.5h · 交付 2 项')

    const weekSnap = buildPersonalRecap({
      period: 'week',
      now: NOW,
      memberId: 'u1',
      tasks,
      docs,
      kbs,
      wereadBound: true,
      wereadOverview,
      voiceRecordings: voiceList,
      autoEvolveActive: null,
      autoEvolveRecent: evolveRuns,
    })
    expect(weekSnap.tasks.total).toBe(2)
    expect(weekSnap.docs.total).toBe(3)
    expect(weekSnap.weread.durationSec).toBe(15_120)
    expect(weekSnap.voice.total).toBe(1)
  })

  it('未绑定微信读书与 0 记录自进化静默隐藏', () => {
    const snap = buildPersonalRecap({
      period: 'today',
      now: NOW,
      memberId: 'u1',
      tasks: [],
      docs: {},
      kbs,
      wereadBound: false,
      wereadOverview: null,
      voiceRecordings: [],
      autoEvolveActive: null,
      autoEvolveRecent: [],
    })
    expect(snap.weread.visible).toBe(false)
    expect(snap.autoEvolve.visible).toBe(false)
    expect(snap.hasAnyContent).toBe(false)
    expect(formatRecapOverviewLine(snap)).toBe('完成 0 项待办 · 记 0 篇沉淀 · 读 0h · 交付 0 项')
  })

  it('生成结构化 Markdown、无冗余符号纯文本与自我对话摘要', () => {
    const snap = buildPersonalRecap({
      period: 'today',
      now: NOW,
      memberId: 'u1',
      tasks: [makeTask({ id: 't1', title: '收敛 Wave 5A 复盘卡片', pr: 'P0' })],
      docs: { d1: makeDoc({ id: 'd1', title: '夜间架构随笔' }) },
      kbs,
      wereadBound: true,
      wereadOverview,
      voiceRecordings: voiceList,
      autoEvolveActive: null,
      autoEvolveRecent: evolveRuns,
    })

    const md = formatRecapMarkdown(snap)
    expect(md).toContain('# 2026-12-30 今日个人复盘')
    expect(md).toContain('## 已完成待办（1）')
    expect(md).toContain('## 个人思考与明日重点')

    const plain = formatRecapPlainText(snap)
    expect(plain).toContain('2026-12-30 今日个人复盘')
    expect(plain).toContain('收敛 Wave 5A 复盘卡片')
    expect(plain).not.toMatch(/^#{1,6}\s/m)
    expect(plain).not.toContain('**')
    expect(plain).not.toContain('```')

    const chat = formatRecapSelfChatSummary(snap)
    expect(chat).toContain('2026-12-30 今日个人复盘')
    expect(chat).toContain('完成 1 项待办')
  })
})
