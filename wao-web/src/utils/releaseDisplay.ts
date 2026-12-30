import type { ReleaseEdition, ReleaseHighlight } from '@/types/featureExplorer'

const SCOPE_LABELS: Record<string, string> = {
  notes: '小记',
  projects: '项目',
  todo: '待办',
  calendar: '日历',
  knowledge: '知识库',
  kb: '知识库',
  home: '首页',
  tianren: '天人一卦',
  breathe: '休息一下',
  changelog: '更新记录',
  automation: '自动化',
  'text-polish': '润色',
  'reference-images': '参考图库',
  settings: '设置',
  chat: '聊天',
  weread: '微信读书',
  'direct-call': '通话',
  web: '网页端',
  client: '桌面端',
  server: '服务端',
  gateway: '网关',
  drawings: '画板',
  drawing: '画板',
  canvas: '画板',
  mindmap: '思维导图',
  files: '文件与资源',
  assets: '文件与资源',
  notifications: '通知中心',
  notification: '通知中心',
  auth: '账号与登录',
  login: '账号与登录',
  ai: 'AI 助手',
  assistant: 'AI 助手',
  voice: '语音记录',
  recordings: '语音记录',
  vocab: '生词本',
}

const IOS_COMMIT_SUBJECT_RE = /^(?:feat|fix|perf)\(ios(?:[-_/][^)]+)?\)(?:!)?:/i
const PLACEHOLDER_SUMMARY_RE = /尚未附带(?:功能介绍|使用说明)|暂未附带(?:功能介绍|使用说明)/
const PLACEHOLDER_INTRO_RE = /尚未附带使用说明/

function normalizeSubject(subject: string): string {
  return subject.trim().replace(/\s*\(#\d+\)$/, '')
}

/** 前端侧兜底：识别纯 iOS 提交来源的亮点条目，避免混入 Web 更新弹窗。 */
export function isIosOnlyReleaseHighlight(
  item: Pick<ReleaseHighlight, 'sourceSubject'>,
): boolean {
  if (!item.sourceSubject) return false
  return IOS_COMMIT_SUBJECT_RE.test(normalizeSubject(item.sourceSubject))
}

export function isPlaceholderReleaseSummary(summary: string | undefined): boolean {
  return Boolean(summary && PLACEHOLDER_SUMMARY_RE.test(summary))
}

/** 为缺少手工摘要或残留旧占位文案的条目生成简洁、自然、克制的中文摘要。 */
export function buildNaturalHighlightSummary(
  item: Pick<ReleaseHighlight, 'sourceSubject' | 'eyebrow' | 'title' | 'featureId'>,
): string {
  const subjectMatch = item.sourceSubject
    ? /^(feat|fix|perf)(?:\(([^)]+)\))?!?:\s*(.+)$/i.exec(normalizeSubject(item.sourceSubject))
    : null
  const commitType = subjectMatch?.[1]?.toLowerCase()
    ?? (/修复|修正|问题/.test(item.eyebrow || '') ? 'fix' : /性能|优化/.test(item.eyebrow || '') ? 'perf' : 'feat')
  const scope = subjectMatch?.[2]?.trim().toLowerCase() || ''
  const cleaned = (item.title || subjectMatch?.[3] || '')
    .trim()
    .replace(/\s*\(#\d+\)$/, '')
    .replace(/[。.;；]+$/, '')
    .trim()
  const scopeLabel = (scope && SCOPE_LABELS[scope]) || (item.featureId !== 'changelog' ? SCOPE_LABELS[item.featureId] : '') || ''
  const prefix = scopeLabel && !cleaned.includes(scopeLabel) ? scopeLabel : ''

  if (!cleaned) {
    if (commitType === 'fix') return prefix ? `${prefix}已完成相关体验修复，刷新后即可生效。` : '已完成相关体验修复，刷新后即可生效。'
    if (commitType === 'perf') return prefix ? `${prefix}已完成响应与体验优化，刷新后即可生效。` : '已完成响应与体验优化，刷新后即可生效。'
    return prefix ? `${prefix}已随本次更新完成改进，刷新后即可使用。` : '已随本次更新完成改进，刷新后即可使用。'
  }
  if (commitType === 'fix') {
    if (/^(?:修复|修正|解决|处理)/.test(cleaned)) return `${prefix}已${cleaned}。`
    return prefix ? `${prefix}体验修复：${cleaned}。` : `已完成体验修复：${cleaned}。`
  }
  if (commitType === 'perf') {
    if (/^(?:优化|提升|减少|加快|缩短|改善)/.test(cleaned)) return `${prefix}已${cleaned}。`
    return prefix ? `${prefix}性能与体验优化：${cleaned}。` : `已完成性能与体验优化：${cleaned}。`
  }
  if (/^(?:新增|支持|实现|落地|完善|合并|接入|补齐|下线|重构|调整|升级|提供)/.test(cleaned)) {
    return `${prefix}已${cleaned}。`
  }
  return prefix ? `${prefix}已更新：${cleaned}。` : `本次更新包含：${cleaned}。`
}

export function sanitizeReleaseHighlight(item: ReleaseHighlight): ReleaseHighlight {
  const needsSummaryFix = isPlaceholderReleaseSummary(item.summary)
  const hasEmptySteps = Array.isArray(item.steps) && item.steps.length === 0
  if (!needsSummaryFix && !hasEmptySteps) return item

  const next: ReleaseHighlight = {
    ...item,
    ...(needsSummaryFix ? { summary: buildNaturalHighlightSummary(item) } : {}),
  }
  if (hasEmptySteps) {
    delete next.steps
  }
  return next
}

/** 过滤纯 iOS 提交并清理旧占位文案；若过滤后无 Web 亮点则收敛为维护更新。 */
export function sanitizeReleaseEdition(edition: ReleaseEdition): ReleaseEdition {
  const originalCount = edition.highlights.length
  const filtered = edition.highlights
    .filter((item) => !isIosOnlyReleaseHighlight(item))
    .map(sanitizeReleaseHighlight)
  const hadIosFiltered = filtered.length !== originalCount
  const introNeedsFix = PLACEHOLDER_INTRO_RE.test(edition.intro)

  if (!hadIosFiltered && !introNeedsFix && filtered.every((item, idx) => item === edition.highlights[idx])) {
    return edition
  }

  if (originalCount > 0 && filtered.length === 0) {
    return {
      ...edition,
      attention: 'maintenance',
      title: '日常维护更新',
      intro: '本次为维护更新。你可以按自己的节奏保存并刷新，完整记录保留在「最近更新」。',
      highlights: [],
    }
  }

  return {
    ...edition,
    ...(introNeedsFix ? { intro: '本次更新已完成发布，完整提交记录可在「最近更新」查看。' } : {}),
    ...(hadIosFiltered && filtered.length === 1 && edition.title === '本次发布的全部变化'
      ? { title: filtered[0]!.title }
      : {}),
    highlights: filtered,
  }
}
