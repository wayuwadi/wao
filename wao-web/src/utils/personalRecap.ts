import { toRaw } from 'vue'
import type { AutoEvolveDeliveredPr, AutoEvolveRun } from '@/api/autoEvolve'
import type { VoiceRecordingSummary } from '@/api/voiceRecordings'
import { formatWeReadHoursShort, type WeReadOverview } from '@/api/weread'
import type { Doc, KnowledgeBase, Priority, Task } from '@/types'

export type RecapPeriod = 'today' | 'week'

export interface RecapWindow {
  period: RecapPeriod
  startMs: number
  endMs: number
  startDateKey: string
  endDateKey: string
  weekKey: string
  title: string
  rangeLabel: string
}

export interface RecapTaskItem {
  id: string
  title: string
  pr: Priority
  project: string
  completedAtMs: number
}

export interface RecapDocItem {
  id: string
  title: string
  kind: 'note' | 'doc'
  action: 'created' | 'updated'
  kbName: string
  timestampMs: number
}

export interface RecapWeReadBookItem {
  bookId: string
  title: string
  progress: number
  readingTimeSec: number
  totalNoteCount: number
}

export interface RecapVoiceItem {
  id: string
  title: string
  durationMin: number
  excerpt: string
  actionItems: string[]
  recordedAtMs: number
}

export interface RecapAutoEvolveRunItem {
  id: string
  status: AutoEvolveRun['status']
  currentRound: number
  maxRounds: number
  deliveredCount: number
  startedAtMs: number
}

export interface PersonalRecapSnapshot {
  period: RecapPeriod
  window: RecapWindow
  metrics: {
    completedTasks: number
    writings: number
    readingSec: number
    readingLabel: string
    deliveries: number
  }
  tasks: {
    total: number
    items: RecapTaskItem[]
  }
  docs: {
    total: number
    noteCount: number
    docCount: number
    items: RecapDocItem[]
  }
  weread: {
    visible: boolean
    durationSec: number
    durationLabel: string
    streakDays: number
    activeDays: number
    noteCount: number
    books: RecapWeReadBookItem[]
  }
  voice: {
    total: number
    totalDurationMin: number
    actionItems: string[]
    items: RecapVoiceItem[]
  }
  autoEvolve: {
    visible: boolean
    runCount: number
    totalRounds: number
    deliveredPrs: AutoEvolveDeliveredPr[]
    runs: RecapAutoEvolveRunItem[]
  }
  hasAnyContent: boolean
}

export interface BuildPersonalRecapInput {
  period: RecapPeriod
  now?: Date | number
  memberId?: string | null
  tasks?: Task[]
  docs?: Record<string, Doc>
  kbs?: KnowledgeBase[]
  wereadBound?: boolean
  wereadOverview?: WeReadOverview | null
  voiceRecordings?: VoiceRecordingSummary[]
  autoEvolveActive?: AutoEvolveRun | null
  autoEvolveRecent?: AutoEvolveRun[]
}

function pad2(n: number): string {
  return String(n).padStart(2, '0')
}

export function formatLocalDateKey(date: Date): string {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`
}

/** ISO-8601 周次（周一为每周起始，返回 YYYY-WXX）。 */
export function formatIsoWeekKey(date: Date): string {
  const target = new Date(date.getFullYear(), date.getMonth(), date.getDate())
  const dayNr = (target.getDay() + 6) % 7
  target.setDate(target.getDate() - dayNr + 3)
  const firstThursday = new Date(target.getFullYear(), 0, 4)
  const firstDayNr = (firstThursday.getDay() + 6) % 7
  firstThursday.setDate(firstThursday.getDate() - firstDayNr + 3)
  const weekNo = 1 + Math.round((target.getTime() - firstThursday.getTime()) / (7 * 86_400_000))
  return `${target.getFullYear()}-W${pad2(weekNo)}`
}

export function resolveRecapWindow(period: RecapPeriod, nowInput: Date | number = new Date()): RecapWindow {
  const now = nowInput instanceof Date ? new Date(nowInput.getTime()) : new Date(nowInput)
  const end = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59, 999)
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0, 0)
  if (period === 'week') {
    const mondayOffset = (start.getDay() + 6) % 7
    start.setDate(start.getDate() - mondayOffset)
  }
  const startDateKey = formatLocalDateKey(start)
  const endDateKey = formatLocalDateKey(end)
  const weekKey = formatIsoWeekKey(now)
  const title = period === 'today' ? `${endDateKey} 今日个人复盘` : `${weekKey} 本周个人复盘`
  const rangeLabel =
    period === 'today'
      ? endDateKey
      : `${weekKey} · ${startDateKey.slice(5)} ~ ${endDateKey.slice(5)}`
  return {
    period,
    startMs: start.getTime(),
    endMs: end.getTime(),
    startDateKey,
    endDateKey,
    weekKey,
    title,
    rangeLabel,
  }
}

export function parseRecapTimestamp(raw: string | number | null | undefined): number | null {
  if (raw === null || raw === undefined) return null
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw) || raw <= 0) return null
    return raw < 1e12 ? raw * 1000 : raw
  }
  const trimmed = raw.trim()
  if (!trimmed || trimmed === '—' || trimmed === '-') return null
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    const [y, m, d] = trimmed.split('-').map(Number)
    if (!y || !m || !d) return null
    return new Date(y, m - 1, d, 12, 0, 0, 0).getTime()
  }
  const normalized =
    /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/.test(trimmed) && !/(?:Z|[+-]\d{2}:\d{2})$/.test(trimmed)
      ? trimmed.replace(' ', 'T')
      : trimmed
  const parsed = Date.parse(normalized)
  return Number.isFinite(parsed) ? parsed : null
}

function inWindow(ms: number | null, window: RecapWindow): ms is number {
  return ms !== null && ms >= window.startMs && ms <= window.endMs
}

export function formatRecapReadingShort(seconds: number): string {
  const safe = Math.max(0, Math.round(seconds || 0))
  if (safe === 0) return '0h'
  if (safe < 3600) return `${Math.max(1, Math.round(safe / 60))}m`
  return formatWeReadHoursShort(safe)
}

function extractVoiceActionItems(excerpt: string): string[] {
  if (!excerpt) return []
  const lines = excerpt
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
  const actions: string[] = []
  for (const line of lines) {
    const cleaned = line.replace(/^[-*•\d.)\s]+/, '').trim()
    if (!cleaned) continue
    if (/^(?:待办|行动项|TODO|Action|后续|跟进)[：:\s]/i.test(cleaned)) {
      actions.push(cleaned.replace(/^(?:待办|行动项|TODO|Action)[：:\s]*/i, '').trim())
    }
  }
  return actions.slice(0, 3)
}

function stripMarkdownNoise(raw: string): string {
  return raw
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/[*_~>]+/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

export function buildPersonalRecap(input: BuildPersonalRecapInput): PersonalRecapSnapshot {
  const window = resolveRecapWindow(input.period, input.now)
  const memberId = input.memberId?.trim() || ''

  // 1. 已完成待办
  const taskItems: RecapTaskItem[] = []
  for (const task of toRaw(input.tasks ?? [])) {
    const rawTask = toRaw(task)
    if (rawTask.status !== '已完成') continue
    if (memberId && rawTask.owner && rawTask.owner !== memberId && !toRaw(rawTask.parts)?.includes(memberId)) {
      continue
    }
    const ts = parseRecapTimestamp(rawTask.completedAt ?? rawTask.updatedAt)
    if (!inWindow(ts, window)) continue
    taskItems.push({
      id: rawTask.id,
      title: rawTask.title.trim() || '未命名待办',
      pr: rawTask.pr || 'P2',
      project: rawTask.project || '',
      completedAtMs: ts,
    })
  }
  taskItems.sort((a, b) => b.completedAtMs - a.completedAtMs)

  // 2. 新增 / 更新小记与知识库文档
  const kbMap = new Map<string, KnowledgeBase>()
  for (const kb of toRaw(input.kbs ?? [])) {
    const rawKb = toRaw(kb)
    kbMap.set(rawKb.id, rawKb)
  }
  const docItems: RecapDocItem[] = []
  let noteCount = 0
  let docCount = 0
  for (const doc of Object.values(toRaw(input.docs ?? {}))) {
    const rawDoc = doc ? toRaw(doc) : null
    if (!rawDoc) continue
    const kb = rawDoc.kbId ? kbMap.get(rawDoc.kbId) : undefined
    const isNote = rawDoc.kbId === 'kb-notes' || Boolean(kb?.notes)
    if (isNote && memberId && rawDoc.author && rawDoc.author !== memberId) continue
    const createdMs = parseRecapTimestamp(rawDoc.created)
    const updatedMs = parseRecapTimestamp(rawDoc.updated)
    const createdIn = inWindow(createdMs, window)
    const updatedIn = inWindow(updatedMs, window)
    if (!createdIn && !updatedIn) continue
    const title = rawDoc.title?.trim() || (isNote ? '未命名小记' : '未命名文档')
    if (isNote) noteCount += 1
    else docCount += 1
    docItems.push({
      id: rawDoc.id,
      title,
      kind: isNote ? 'note' : 'doc',
      action: createdIn ? 'created' : 'updated',
      kbName: isNote ? '小记' : kb?.name || '知识库',
      timestampMs: (updatedIn ? updatedMs : createdMs) ?? window.startMs,
    })
  }
  docItems.sort((a, b) => b.timestampMs - a.timestampMs)

  // 3. 微信读书时长与书摘（未绑定静默隐藏）
  const wereadVisible = Boolean(input.wereadBound && input.wereadOverview)
  let wereadDurationSec = 0
  let wereadStreakDays = 0
  let wereadActiveDays = 0
  let wereadNoteCount = 0
  let wereadBooks: RecapWeReadBookItem[] = []
  if (wereadVisible && input.wereadOverview) {
    const ov = input.wereadOverview
    const bars = ov.dailyBars ?? []
    if (input.period === 'today') {
      const todayBar = bars.find((bar) => bar.date === window.endDateKey)
      wereadDurationSec = Math.max(0, todayBar?.durationSec ?? 0)
    } else {
      const weekBars = bars.filter(
        (bar) => bar.date >= window.startDateKey && bar.date <= window.endDateKey,
      )
      const barSum = weekBars.reduce((acc, bar) => acc + Math.max(0, bar.durationSec || 0), 0)
      wereadDurationSec = Math.max(0, ov.weeklyDurationSec || barSum)
    }
    wereadStreakDays = Math.max(0, ov.streakDays || 0)
    wereadActiveDays = Math.max(0, ov.weeklyActiveDays || 0)
    const sourceBooks = (ov.topBooks?.length ? ov.topBooks : ov.books ?? []).slice(0, 4)
    wereadBooks = sourceBooks.map((book) => ({
      bookId: book.bookId,
      title: book.title,
      progress: Math.max(0, Math.min(100, Math.round(book.progress || 0))),
      readingTimeSec: Math.max(0, book.readingTimeSec || 0),
      totalNoteCount: Math.max(0, book.totalNoteCount || book.noteCount || 0),
    }))
    wereadNoteCount = wereadBooks.reduce((acc, b) => acc + b.totalNoteCount, 0)
  }

  // 4. 录音纪要与行动项
  const voiceItems: RecapVoiceItem[] = []
  let voiceTotalDurationMs = 0
  const voiceActionItems: string[] = []
  for (const rec of toRaw(input.voiceRecordings ?? [])) {
    const ts =
      parseRecapTimestamp(rec.recordedAt) ??
      parseRecapTimestamp(rec.updatedAt) ??
      parseRecapTimestamp(rec.createdAt)
    if (!inWindow(ts, window)) continue
    const durationMs = Math.max(0, rec.durationMs || 0)
    voiceTotalDurationMs += durationMs
    const excerpt = stripMarkdownNoise(rec.excerpt || '').slice(0, 120)
    const extracted = extractVoiceActionItems(rec.excerpt || '')
    for (const action of extracted) {
      if (!voiceActionItems.includes(action)) voiceActionItems.push(action)
    }
    voiceItems.push({
      id: rec.id,
      title: rec.title?.trim() || '未命名录音纪要',
      durationMin: Math.max(1, Math.round(durationMs / 60_000)),
      excerpt,
      actionItems: extracted,
      recordedAtMs: ts,
    })
  }
  voiceItems.sort((a, b) => b.recordedAtMs - a.recordedAtMs)

  // 5. 自进化交付战报（0 记录静默隐藏）
  const runMap = new Map<string, AutoEvolveRun>()
  if (input.autoEvolveActive) {
    const rawActive = toRaw(input.autoEvolveActive)
    runMap.set(rawActive.id, rawActive)
  }
  for (const run of toRaw(input.autoEvolveRecent ?? [])) {
    const rawRun = run ? toRaw(run) : null
    if (rawRun?.id && !runMap.has(rawRun.id)) runMap.set(rawRun.id, rawRun)
  }
  const matchedRuns: RecapAutoEvolveRunItem[] = []
  const deliveredPrMap = new Map<string, AutoEvolveDeliveredPr>()
  let totalRounds = 0
  for (const run of runMap.values()) {
    const startedMs = parseRecapTimestamp(run.startedAt)
    const updatedMs = parseRecapTimestamp(run.updatedAt)
    const endedMs = parseRecapTimestamp(run.endedAt)
    const matched =
      inWindow(startedMs, window) || inWindow(updatedMs, window) || inWindow(endedMs, window)
    if (!matched) continue
    totalRounds += Math.max(0, run.currentRound || 0)
    const prs = Array.isArray(run.deliveredPrs) ? run.deliveredPrs : []
    for (const pr of prs) {
      const key = pr.url || `#${pr.number}-${pr.title}`
      if (!deliveredPrMap.has(key)) deliveredPrMap.set(key, pr)
    }
    matchedRuns.push({
      id: run.id,
      status: run.status,
      currentRound: Math.max(0, run.currentRound || 0),
      maxRounds: Math.max(1, run.maxRounds || 1),
      deliveredCount: prs.length,
      startedAtMs: startedMs ?? updatedMs ?? window.startMs,
    })
  }
  matchedRuns.sort((a, b) => b.startedAtMs - a.startedAtMs)
  const deliveredPrs = [...deliveredPrMap.values()]
  const autoEvolveVisible = matchedRuns.length > 0 || deliveredPrs.length > 0

  const readingLabel = formatRecapReadingShort(wereadDurationSec)
  const hasAnyContent =
    taskItems.length > 0 ||
    docItems.length > 0 ||
    (wereadVisible && (wereadDurationSec > 0 || wereadBooks.length > 0)) ||
    voiceItems.length > 0 ||
    autoEvolveVisible

  return {
    period: input.period,
    window,
    metrics: {
      completedTasks: taskItems.length,
      writings: docItems.length,
      readingSec: wereadVisible ? wereadDurationSec : 0,
      readingLabel: wereadVisible ? readingLabel : '0h',
      deliveries: deliveredPrs.length,
    },
    tasks: {
      total: taskItems.length,
      items: taskItems,
    },
    docs: {
      total: docItems.length,
      noteCount,
      docCount,
      items: docItems,
    },
    weread: {
      visible: wereadVisible,
      durationSec: wereadDurationSec,
      durationLabel: readingLabel,
      streakDays: wereadStreakDays,
      activeDays: wereadActiveDays,
      noteCount: wereadNoteCount,
      books: wereadBooks,
    },
    voice: {
      total: voiceItems.length,
      totalDurationMin: Math.round(voiceTotalDurationMs / 60_000),
      actionItems: voiceActionItems.slice(0, 6),
      items: voiceItems,
    },
    autoEvolve: {
      visible: autoEvolveVisible,
      runCount: matchedRuns.length,
      totalRounds,
      deliveredPrs,
      runs: matchedRuns,
    },
    hasAnyContent,
  }
}

export function formatRecapOverviewLine(snapshot: PersonalRecapSnapshot): string {
  const { completedTasks, writings, readingLabel, deliveries } = snapshot.metrics
  return `完成 ${completedTasks} 项待办 · 记 ${writings} 篇沉淀 · 读 ${readingLabel} · 交付 ${deliveries} 项`
}

export function formatRecapMarkdown(snapshot: PersonalRecapSnapshot): string {
  const lines: string[] = [
    `# ${snapshot.window.title}`,
    '',
    `> ${formatRecapOverviewLine(snapshot)}`,
    '',
  ]

  if (snapshot.tasks.total > 0) {
    lines.push(`## 已完成待办（${snapshot.tasks.total}）`)
    for (const item of snapshot.tasks.items.slice(0, 10)) {
      lines.push(`- [${item.pr}] ${item.title}`)
    }
    if (snapshot.tasks.total > 10) {
      lines.push(`- …以及其余 ${snapshot.tasks.total - 10} 项已完成待办`)
    }
    lines.push('')
  }

  if (snapshot.docs.total > 0) {
    lines.push(
      `## 小记与知识库沉淀（小记 ${snapshot.docs.noteCount} · 文档 ${snapshot.docs.docCount}）`,
    )
    for (const item of snapshot.docs.items.slice(0, 10)) {
      const actionText = item.action === 'created' ? '新建' : '更新'
      lines.push(`- [${item.kbName} · ${actionText}] ${item.title}`)
    }
    lines.push('')
  }

  if (snapshot.weread.visible && (snapshot.weread.durationSec > 0 || snapshot.weread.books.length > 0)) {
    lines.push(
      `## 微信读书（${snapshot.weread.durationLabel} · 连续 ${snapshot.weread.streakDays} 天 · ${snapshot.weread.noteCount} 条笔记）`,
    )
    for (const book of snapshot.weread.books.slice(0, 4)) {
      lines.push(`- 《${book.title}》进度 ${book.progress}%（${book.totalNoteCount} 条笔记）`)
    }
    lines.push('')
  }

  if (snapshot.voice.total > 0) {
    lines.push(`## 录音纪要与行动项（${snapshot.voice.total} 条 · 共 ${snapshot.voice.totalDurationMin} 分钟）`)
    for (const rec of snapshot.voice.items.slice(0, 6)) {
      lines.push(`- ${rec.title}（${rec.durationMin} 分钟）${rec.excerpt ? `：${rec.excerpt}` : ''}`)
    }
    if (snapshot.voice.actionItems.length > 0) {
      lines.push('')
      lines.push('### 提炼行动项')
      for (const action of snapshot.voice.actionItems) {
        lines.push(`- [ ] ${action}`)
      }
    }
    lines.push('')
  }

  if (snapshot.autoEvolve.visible) {
    lines.push(
      `## 自进化交付战报（${snapshot.autoEvolve.runCount} 轮会话 · ${snapshot.autoEvolve.totalRounds} 轮演进 · ${snapshot.autoEvolve.deliveredPrs.length} 项交付）`,
    )
    for (const pr of snapshot.autoEvolve.deliveredPrs.slice(0, 8)) {
      lines.push(`- #${pr.number} ${pr.title}`)
    }
    lines.push('')
  }

  lines.push('## 个人思考与明日重点')
  lines.push('')
  lines.push('- 今日最有价值的一件事：')
  lines.push('- 明日最重要的一件事：')

  return lines.join('\n')
}

export function formatRecapPlainText(snapshot: PersonalRecapSnapshot): string {
  const lines: string[] = [
    snapshot.window.title,
    formatRecapOverviewLine(snapshot),
  ]

  if (snapshot.tasks.total > 0) {
    lines.push('')
    lines.push(`【已完成待办 · ${snapshot.tasks.total} 项】`)
    snapshot.tasks.items.slice(0, 8).forEach((item, idx) => {
      lines.push(`${idx + 1}. ${item.title}`)
    })
    if (snapshot.tasks.total > 8) {
      lines.push(`…等共 ${snapshot.tasks.total} 项`)
    }
  }

  if (snapshot.docs.total > 0) {
    lines.push('')
    lines.push(`【小记与知识库 · ${snapshot.docs.total} 篇】`)
    snapshot.docs.items.slice(0, 8).forEach((item, idx) => {
      const actionText = item.action === 'created' ? '新建' : '更新'
      lines.push(`${idx + 1}. ${item.title}（${item.kbName}${actionText}）`)
    })
  }

  if (snapshot.weread.visible && (snapshot.weread.durationSec > 0 || snapshot.weread.books.length > 0)) {
    lines.push('')
    lines.push(
      `【微信读书 · ${snapshot.weread.durationLabel} / 连续 ${snapshot.weread.streakDays} 天】`,
    )
    for (const book of snapshot.weread.books.slice(0, 3)) {
      lines.push(`· 《${book.title}》进度 ${book.progress}%（${book.totalNoteCount} 条笔记）`)
    }
  }

  if (snapshot.voice.total > 0) {
    lines.push('')
    lines.push(`【录音纪要 · ${snapshot.voice.total} 条 / ${snapshot.voice.totalDurationMin} 分钟】`)
    for (const rec of snapshot.voice.items.slice(0, 5)) {
      lines.push(`· ${rec.title}（${rec.durationMin} 分钟）`)
    }
    if (snapshot.voice.actionItems.length > 0) {
      lines.push(`行动项：${snapshot.voice.actionItems.join('；')}`)
    }
  }

  if (snapshot.autoEvolve.visible) {
    lines.push('')
    lines.push(
      `【自进化战报 · ${snapshot.autoEvolve.totalRounds} 轮 / ${snapshot.autoEvolve.deliveredPrs.length} 项交付】`,
    )
    for (const pr of snapshot.autoEvolve.deliveredPrs.slice(0, 6)) {
      lines.push(`· PR ${pr.number} ${pr.title}`)
    }
  }

  if (!snapshot.hasAnyContent) {
    lines.push('')
    lines.push('当前周期暂无可汇总记录。')
  }

  return lines.join('\n')
}

export function formatRecapSelfChatSummary(snapshot: PersonalRecapSnapshot): string {
  const lines: string[] = [
    `${snapshot.window.title}`,
    formatRecapOverviewLine(snapshot),
  ]

  if (snapshot.tasks.total > 0) {
    const topTitles = snapshot.tasks.items
      .slice(0, 3)
      .map((item) => item.title)
      .join('、')
    lines.push(`待办（${snapshot.tasks.total}）：${topTitles}${snapshot.tasks.total > 3 ? ' 等' : ''}`)
  }

  if (snapshot.docs.total > 0) {
    const topDocs = snapshot.docs.items
      .slice(0, 3)
      .map((item) => item.title)
      .join('、')
    lines.push(`沉淀（${snapshot.docs.total}）：${topDocs}${snapshot.docs.total > 3 ? ' 等' : ''}`)
  }

  if (snapshot.weread.visible && snapshot.weread.durationSec > 0) {
    const firstBook = snapshot.weread.books[0]
    lines.push(
      `阅读：${snapshot.weread.durationLabel}${firstBook ? `（《${firstBook.title}》${firstBook.progress}%）` : ''}`,
    )
  }

  if (snapshot.voice.total > 0) {
    lines.push(`录音纪要：${snapshot.voice.total} 条（共 ${snapshot.voice.totalDurationMin} 分钟）`)
  }

  if (snapshot.autoEvolve.visible) {
    lines.push(
      `自进化：${snapshot.autoEvolve.totalRounds} 轮演进，交付 ${snapshot.autoEvolve.deliveredPrs.length} 项`,
    )
  }

  return lines.join('\n')
}
