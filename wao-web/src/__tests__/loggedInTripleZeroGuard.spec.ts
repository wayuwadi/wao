import { readdirSync, readFileSync } from 'node:fs'
import { relative, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const SRC_ROOT = resolve(__dirname, '..')

const BACKDROP_BLUR_RE = /(?:^|[^\w-])(?:-webkit-)?backdrop-filter\s*:\s*[^;{}]*blur\s*\(/gi
const WILL_CHANGE_RE = /(?:^|[^\w-])will-change\s*:/gi
const INFINITE_ANIMATION_RE = /(?:^|[^\w-])animation(?:-iteration-count)?\s*:[^;{}]*\binfinite\b/gi

interface ExemptEntry {
  maxCount: number
  reason: string
}

/**
 * 唯一既有登录态 will-change 残余（彩蛋全屏舞台，常规工作流不挂载）。
 * 禁止任何其他登录态组件新增 will-change，也不得突破此上限。
 */
const KNOWN_EXEMPT_WILL_CHANGE_FILES: Readonly<Record<string, ExemptEntry>> = {
  'components/overlays/AllInWaoEasterEgg.vue': {
    maxCount: 1,
    reason: '全屏彩蛋舞台（仅主动触发时挂载，常规登录态不常驻）',
  },
}

/**
 * 既有合法 CSS infinite 动画白名单（加载态转圈、流式/录音态指示、交互画布与彩蛋）。
 * 仅允许后续继续清零（<= maxCount），严禁任何新增登录态文件引入 infinite 动画，
 * 亦严禁既有文件新增条数。
 */
const KNOWN_EXEMPT_INFINITE_FILES: Readonly<Record<string, ExemptEntry>> = {
  'components/ai/AiRunArchive.vue': { maxCount: 1, reason: '运行中任务圆点呼吸提示' },
  'components/ai/AiRunLauncher.vue': { maxCount: 1, reason: '启动按钮加载态旋转图标' },
  'components/ai/AiRunProgressTimeline.vue': { maxCount: 1, reason: '进行中节点脉冲指示' },
  'components/assistant/AiAssistantPanel.vue': { maxCount: 2, reason: '流式输出光标与加载态旋转图标' },
  'components/chat/ChatReviewPanel.vue': { maxCount: 1, reason: '复盘生成加载态旋转图标' },
  'components/chat/ChatShareDialog.vue': { maxCount: 1, reason: '分享加载态旋转图标' },
  'components/chat/OrcaHandoffDialog.vue': { maxCount: 1, reason: '转交加载态旋转图标' },
  'components/drawings/DrawioImportDialog.vue': { maxCount: 1, reason: '导入解析加载态旋转图标' },
  'components/home/HomePointerPlay.vue': { maxCount: 13, reason: '首页指针趣味交互画布特效' },
  'components/home/HomeRegiaDeck.vue': { maxCount: 1, reason: '卡片加载态旋转图标' },
  'components/home/HomeWaoTimeStage.vue': { maxCount: 3, reason: '首页时间舞台氛围动效（失焦/隐藏由全局暂停）' },
  'components/nav/GlobalToolsMenu.vue': { maxCount: 3, reason: '提醒铃铛活跃提示与刷新加载旋转图标' },
  'components/notifications/NotificationCenter.vue': { maxCount: 3, reason: '通知中心活跃提示与刷新加载旋转图标' },
  'components/overlays/AllInWaoEasterEgg.vue': { maxCount: 6, reason: '全屏彩蛋舞台动效（常规工作流不挂载）' },
  'components/overlays/GlobalSearch.vue': { maxCount: 1, reason: '搜索加载态旋转图标' },
  'components/overlays/ProjectSettingsModal.vue': { maxCount: 1, reason: '保存加载态旋转图标' },
  'components/task/TaskDrawer.vue': { maxCount: 1, reason: '任务详情加载态旋转图标' },
  'components/ui/MarkdownEditor.vue': { maxCount: 2, reason: '润色旋转图标与保存脉冲指示' },
  'components/ui/RichCardNodeView.vue': { maxCount: 1, reason: '白板卡片加载态旋转图标' },
  'components/voice/VoiceAnalysisCards.vue': { maxCount: 1, reason: '语音分析进行中脉冲指示' },
  'components/workday/WorkdayRhythmHexagramSummary.vue': { maxCount: 1, reason: '摘要生成加载态旋转图标' },
  'components/workday/WorkdayRhythmPage.vue': { maxCount: 1, reason: '页面加载态旋转图标' },
  'styles/communication.css': { maxCount: 6, reason: '沟通页 AI/加载旋转与脉冲状态指示' },
  'views/CalendarView.vue': { maxCount: 2, reason: '日历与节假日加载态旋转图标' },
  'views/ChatReviewsView.vue': { maxCount: 1, reason: '聊天复盘页加载态旋转图标' },
  'views/ChatView.vue': { maxCount: 1, reason: '会话加载态旋转图标' },
  'views/DashboardView.vue': { maxCount: 1, reason: '仪表盘加载态旋转图标' },
  'views/DrawingsGalleryView.vue': { maxCount: 1, reason: '白板画廊加载态旋转图标' },
  'views/DrawingsView.vue': { maxCount: 2, reason: '白板打开扫光与加载态旋转图标' },
  'views/FilesView.vue': { maxCount: 1, reason: '文件处理中脉冲指示' },
  'views/KbDetailView.vue': { maxCount: 2, reason: '知识库详情同步脉冲与加载旋转图标' },
  'views/LifeReviewView.vue': { maxCount: 1, reason: '复盘报告生成加载态旋转图标' },
  'views/PetWorldView.vue': { maxCount: 1, reason: '宠物世界加载态旋转图标' },
  'views/ProjectDetailView.vue': { maxCount: 1, reason: '项目详情加载态旋转图标' },
  'views/ProjectsView.vue': { maxCount: 1, reason: '项目列表加载态旋转图标' },
  'views/SettingsView.vue': { maxCount: 1, reason: '偏好设置加载态旋转图标' },
  'views/TextPolishView.vue': { maxCount: 2, reason: '润色进行中呼吸指示与加载旋转图标' },
  'views/TianrenView.vue': { maxCount: 1, reason: '天人合一页加载态旋转图标' },
  'views/TodoLegacyView.vue': { maxCount: 1, reason: '待办加载态旋转图标' },
  'views/WeReadStudyView.vue': { maxCount: 1, reason: '微信读书同步加载态旋转图标' },
}

function isExcludedFromLoggedInScope(relPath: string): boolean {
  if (relPath.includes('__tests__')) return true
  if (relPath === 'styles/tokens.css') return true
  if (relPath.startsWith('components/intro/') || relPath === 'views/IntroView.vue') return true
  if (relPath.startsWith('components/login/') || relPath === 'views/LoginView.vue') return true
  return false
}

function walkVueAndCssFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = resolve(dir, entry.name)
    if (entry.isDirectory()) {
      walkVueAndCssFiles(full, out)
    } else if (/\.(vue|css)$/i.test(entry.name)) {
      out.push(full)
    }
  }
  return out
}

function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/<!--[\s\S]*?-->/g, '')
}

function collectLoggedInSources(): Array<{ relPath: string; cleaned: string }> {
  return walkVueAndCssFiles(SRC_ROOT)
    .sort()
    .map((fullPath) => ({
      fullPath,
      relPath: relative(SRC_ROOT, fullPath).replace(/\\/g, '/'),
    }))
    .filter(({ relPath }) => !isExcludedFromLoggedInScope(relPath))
    .map(({ fullPath, relPath }) => ({
      relPath,
      cleaned: stripComments(readFileSync(fullPath, 'utf8')),
    }))
}

describe('E92 全站登录态三零永久防回退守卫（backdrop-filter: blur / will-change / CSS infinite）', () => {
  const loggedInFiles = collectLoggedInSources()

  it('扫描范围有效，覆盖全部登录态 .vue 与 .css 文件', () => {
    expect(loggedInFiles.length).toBeGreaterThanOrEqual(400)
  })

  it('红线 1：全站登录态源码保持 0 处 backdrop-filter: blur / -webkit-backdrop-filter: blur', () => {
    const violations: string[] = []
    for (const { relPath, cleaned } of loggedInFiles) {
      const matches = cleaned.match(BACKDROP_BLUR_RE)
      if (matches && matches.length > 0) {
        violations.push(`${relPath} (${matches.length})`)
      }
    }
    expect(violations, `检测到登录态新增 backdrop-filter: blur: ${violations.join(', ')}`).toEqual([])
  })

  it('红线 2：全站登录态源码禁止新增 will-change（仅允许白名单内既有一处彩蛋舞台且不得超限）', () => {
    const violations: string[] = []
    for (const { relPath, cleaned } of loggedInFiles) {
      const count = cleaned.match(WILL_CHANGE_RE)?.length ?? 0
      if (count === 0) continue
      const exempt = KNOWN_EXEMPT_WILL_CHANGE_FILES[relPath]
      if (!exempt) {
        violations.push(`${relPath} (${count}，未在白名单)`)
      } else if (count > exempt.maxCount) {
        violations.push(`${relPath} (${count} > 上限 ${exempt.maxCount})`)
      }
    }
    expect(violations, `检测到登录态新增或超限 will-change: ${violations.join(', ')}`).toEqual([])
  })

  it('红线 3：全站登录态源码禁止新增 CSS infinite 动画（白名单外严格为 0，白名单内只减不增）', () => {
    const violations: string[] = []
    for (const { relPath, cleaned } of loggedInFiles) {
      const count = cleaned.match(INFINITE_ANIMATION_RE)?.length ?? 0
      if (count === 0) continue
      const exempt = KNOWN_EXEMPT_INFINITE_FILES[relPath]
      if (!exempt) {
        violations.push(`${relPath} (${count}，未在白名单)`)
      } else if (count > exempt.maxCount) {
        violations.push(`${relPath} (${count} > 上限 ${exempt.maxCount})`)
      }
    }
    expect(violations, `检测到登录态新增或超限 CSS infinite 动画: ${violations.join(', ')}`).toEqual([])
  })
})
