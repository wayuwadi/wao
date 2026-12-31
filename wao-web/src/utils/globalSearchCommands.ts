import { nextTick } from 'vue'
import type { Router } from 'vue-router'
import { setCyberThemeActive, useTheme } from '@/composables/theme'
import { previewCyber } from '@/composables/waoTimeGlobal'
import { useAutoEvolve } from '@/composables/useAutoEvolve'
import { usePersonalRecap } from '@/composables/usePersonalRecap'
import { requestWritingFocus } from '@/composables/writingJourney'

export interface HighlightSegment {
  text: string
  match: boolean
}

export interface GlobalSearchCommand {
  id: string
  icon: string
  iconColor: string
  title: string
  description: string
  category: string
  locationPath: string
  keywords: string[]
  badge?: string
  execute: () => void
}

export interface CommandContext {
  router: Router
  close: () => void
}

/**
 * 判断输入是否进入 `>` / `》` 快捷指令模式。
 */
export function isCommandQuery(raw: string): boolean {
  const trimmed = raw.trimStart()
  return trimmed.startsWith('>') || trimmed.startsWith('》')
}

/**
 * 去掉开头的 `>` 或 `》` 及其后的空白，返回用于过滤快捷指令的关键词。
 */
export function stripCommandPrefix(raw: string): string {
  const trimmed = raw.trimStart()
  if (trimmed.startsWith('>') || trimmed.startsWith('》')) {
    return trimmed.slice(1).trim()
  }
  return trimmed.trim()
}

/**
 * 纯片段拆分高亮（零 HTML 拼接、严格防止 XSS）。
 */
export function splitHighlightSegments(text: string, query: string): HighlightSegment[] {
  if (!text) return []
  const kw = query.trim()
  if (!kw) return [{ text, match: false }]
  const lowerText = text.toLowerCase()
  const lowerKw = kw.toLowerCase()
  const segments: HighlightSegment[] = []
  let cursor = 0
  while (cursor < text.length) {
    const idx = lowerText.indexOf(lowerKw, cursor)
    if (idx === -1) {
      segments.push({ text: text.slice(cursor), match: false })
      break
    }
    if (idx > cursor) {
      segments.push({ text: text.slice(cursor, idx), match: false })
    }
    segments.push({ text: text.slice(idx, idx + kw.length), match: true })
    cursor = idx + kw.length
  }
  return segments.length ? segments : [{ text, match: false }]
}

function focusTodoQuickAdd(): void {
  const selectors = [
    '.todo-quick-add input',
    '.quick-add input',
    'input[aria-label*="待办"]',
    'input[placeholder*="添加待办"]',
    'input[placeholder*="新建待办"]',
    'input[placeholder*="快速添加"]',
  ]
  const tryFocus = () => {
    for (const selector of selectors) {
      const el = document.querySelector<HTMLInputElement>(selector)
      if (el && el.offsetParent !== null) {
        el.focus({ preventScroll: false })
        return true
      }
    }
    return false
  }
  void nextTick(() => {
    if (!tryFocus()) {
      setTimeout(() => {
        tryFocus()
      }, 120)
    }
  })
}

function openNotificationsOrOrcaCenter(router: Router): void {
  const trigger =
    document.querySelector<HTMLButtonElement>('[data-desktop-action="notifications"][aria-expanded="false"]') ??
    document.querySelector<HTMLButtonElement>('[data-desktop-action="notifications"]')
  if (trigger) {
    trigger.click()
    return
  }
  void router.push({ path: '/settings', query: { tab: 'reminders' } })
}

export function buildGlobalSearchCommands(ctx: CommandContext): GlobalSearchCommand[] {
  const theme = useTheme()
  const isCyber = theme.cyberActive.value
  const isLight = !isCyber && theme.effective.value === 'light'
  const isDark = !isCyber && theme.effective.value === 'dark'

  return [
    {
      id: 'cmd:auto-evolve',
      icon: 'ri-sparkling-2-line',
      iconColor: 'var(--wao-primary)',
      title: '开启 / 查看自进化',
      description: '打开 Auto-Evolve 控制台，查看额度盈余窗口并管理自动深化迭代与急停开关。',
      category: '快捷指令',
      locationPath: '快捷指令 › Orca 中心 › 自进化',
      keywords: ['自进化', 'auto-evolve', 'autoevolve', 'evolve', 'zijinhua', 'jinhua', 'orca', '进化'],
      badge: 'Orca',
      execute: () => {
        ctx.close()
        useAutoEvolve().openModal()
      },
    },
    {
      id: 'cmd:recap-today',
      icon: 'ri-quill-pen-line',
      iconColor: 'var(--wao-primary)',
      title: '今日复盘',
      description: '打开个人复盘聚合卡并直切「今日」维度，一键存为复盘小记或发到自我对话。',
      category: '快捷指令',
      locationPath: '快捷指令 › 个人复盘 › 今日',
      keywords: ['今日复盘', '个人复盘', '复盘', '日报', '今日总结', 'recap', 'today', 'fupan', 'jinrifupan'],
      badge: '复盘',
      execute: () => {
        ctx.close()
        usePersonalRecap().openModal('today')
      },
    },
    {
      id: 'cmd:recap-week',
      icon: 'ri-calendar-check-line',
      iconColor: 'var(--wao-primary)',
      title: '本周复盘',
      description: '打开个人复盘聚合卡并直切「本周」维度，汇总一周待办、沉淀、阅读与自进化战报。',
      category: '快捷指令',
      locationPath: '快捷指令 › 个人复盘 › 本周',
      keywords: ['本周复盘', '个人复盘', '复盘', '周报', '本周总结', 'recap', 'week', 'weekly', 'fupan', 'benzhoufupan'],
      badge: '复盘',
      execute: () => {
        ctx.close()
        usePersonalRecap().openModal('week')
      },
    },
    {
      id: 'cmd:new-todo',
      icon: 'ri-add-circle-line',
      iconColor: 'var(--wao-primary)',
      title: '新建一条待办',
      description: '直达待办清单并自动聚焦快添栏，立即记录新任务。',
      category: '快捷指令',
      locationPath: '快捷指令 › 待办 › 快速添加',
      keywords: ['新建待办', '待办', '任务', 'todo', 'task', 'daiban', 'xinjian', 'renwu', 'add'],
      badge: '待办',
      execute: () => {
        ctx.close()
        void Promise.resolve(ctx.router.push('/todo')).then(() => {
          focusTodoQuickAdd()
        })
      },
    },
    {
      id: 'cmd:new-note',
      icon: 'ri-quill-pen-line',
      iconColor: 'var(--wao-primary)',
      title: '写一条小记',
      description: '跳转小记工作区并聚焦新建编辑器，随手记录灵感与片段。',
      category: '快捷指令',
      locationPath: '快捷指令 › 小记 › 新建',
      keywords: ['写小记', '新建小记', '小记', '笔记', '灵感', 'note', 'notes', 'xiaoji', 'biji', 'write'],
      badge: '小记',
      execute: () => {
        ctx.close()
        requestWritingFocus()
        const onNotes = ctx.router.currentRoute.value.path === '/notes'
        void Promise.resolve(ctx.router.push('/notes')).then(() => {
          if (onNotes && typeof window !== 'undefined') {
            window.dispatchEvent(new CustomEvent('wao-notes-focus-composer'))
          }
        })
      },
    },
    {
      id: 'cmd:theme-light',
      icon: 'ri-sun-line',
      iconColor: 'var(--wao-warning-strong)',
      title: '切换主题：浅色',
      description: '即时切换为明亮清晰的浅色主题，适合日间阅读与编辑。',
      category: '外观主题',
      locationPath: '快捷指令 › 外观 › 浅色主题',
      keywords: ['切换主题', '主题', '浅色', '日间', '白天', '明亮', 'theme', 'light', 'zhuti', 'qianse'],
      badge: isLight ? '当前' : '主题',
      execute: () => {
        setCyberThemeActive(false)
        theme.setTheme('light')
        ctx.close()
      },
    },
    {
      id: 'cmd:theme-dark',
      icon: 'ri-moon-line',
      iconColor: 'var(--wao-primary-text)',
      title: '切换主题：深色',
      description: '即时切换为低眩光深色主题，适合暗光环境专注工作。',
      category: '外观主题',
      locationPath: '快捷指令 › 外观 › 深色主题',
      keywords: ['切换主题', '主题', '深色', '暗色', '夜间', '黑暗', 'theme', 'dark', 'zhuti', 'shense'],
      badge: isDark ? '当前' : '主题',
      execute: () => {
        setCyberThemeActive(false)
        theme.setTheme('dark')
        ctx.close()
      },
    },
    {
      id: 'cmd:theme-cyber',
      icon: 'ri-flashlight-line',
      iconColor: 'var(--wao-primary)',
      title: '切换主题：夜幕赛博',
      description: '一键开启娃与娃Time 夜幕赛博视觉模式，立即进入沉浸夜航氛围。',
      category: '外观主题',
      locationPath: '快捷指令 › 外观 › 夜幕赛博',
      keywords: ['切换主题', '主题', '夜幕赛博', '赛博', '娃与娃time', 'cyber', 'theme', 'zhuti', 'saibo', 'yemusaibo'],
      badge: isCyber ? '当前' : '赛博',
      execute: () => {
        previewCyber()
        ctx.close()
      },
    },
    {
      id: 'cmd:app-icon',
      icon: 'ri-apps-2-line',
      iconColor: 'var(--wao-primary-text)',
      title: '切换应用图标',
      description: '直达「设置 › 通用 › 应用图标」外观区，快速更换桌面与浏览器图标。',
      category: '外观主题',
      locationPath: '设置 › 通用 › 应用图标',
      keywords: ['切换应用图标', '应用图标', '图标', '外观', 'icon', 'app-icon', 'tubiao', 'waiguan', 'dock'],
      badge: '设置',
      execute: () => {
        ctx.close()
        void ctx.router.push({ path: '/settings', query: { tab: 'common', field: 'app-icon' } })
      },
    },
    {
      id: 'cmd:notifications-orca',
      icon: 'ri-notification-3-line',
      iconColor: 'var(--wao-primary-text)',
      title: '打开通知与 Orca 中心',
      description: '展开左下角通知与 Orca 待决定中心，查看未读动态与 Bot 运行状态。',
      category: '高频入口',
      locationPath: '快捷指令 › 通知与 Orca 中心',
      keywords: ['通知', 'orca', '中心', '待决定', '提醒', '铃铛', 'notification', 'tongzhi', 'zhongxin'],
      badge: '通知',
      execute: () => {
        ctx.close()
        void nextTick(() => openNotificationsOrOrcaCenter(ctx.router))
      },
    },
    {
      id: 'cmd:knowledge-graph',
      icon: 'ri-mind-map',
      iconColor: 'var(--wao-primary-text)',
      title: '关系图谱',
      description: '打开知识库双向引用关系图谱，俯瞰文档、小记与待办之间的关联网络。',
      category: '高频入口',
      locationPath: '知识库 › 关系图谱',
      keywords: ['关系图谱', '知识图谱', '双向引用', '图谱', 'graph', 'knowledge-graph', 'guanxitupu', 'zhishitupu', 'tupu'],
      badge: '图谱',
      execute: () => {
        ctx.close()
        const current = ctx.router.currentRoute.value
        if (current.path === '/knowledge' || current.path.startsWith('/kb/') || current.path === '/notes') {
          void ctx.router.push({ path: current.path, query: { ...current.query, graph: '1' } })
          return
        }
        void ctx.router.push({ path: '/knowledge', query: { graph: '1' } })
      },
    },
    {
      id: 'cmd:reading',
      icon: 'ri-book-open-line',
      iconColor: 'var(--wao-primary-text)',
      title: '打开阅读书房',
      description: '进入微信读书书架与划线笔记书房，继续阅读或回看书摘。',
      category: '高频入口',
      locationPath: '知识库 › 阅读书房',
      keywords: ['阅读书房', '书房', '微信读书', '读书', '书摘', '划线', 'weread', 'reading', 'shufang', 'yuedu'],
      badge: '书房',
      execute: () => {
        ctx.close()
        void ctx.router.push('/reading')
      },
    },
    {
      id: 'cmd:voice-recordings',
      icon: 'ri-mic-line',
      iconColor: 'var(--wao-primary-text)',
      title: '打开录音纪要',
      description: '查看语音转写原文、AI 摘要与待办提取记录。',
      category: '高频入口',
      locationPath: '知识库 › 录音纪要',
      keywords: ['录音纪要', '录音', '语音', '转写', '纪要', 'voice', 'luyin', 'jiyao'],
      badge: '录音',
      execute: () => {
        ctx.close()
        void ctx.router.push('/voice-recordings')
      },
    },
    {
      id: 'cmd:lookup',
      icon: 'ri-translate-2',
      iconColor: 'var(--wao-primary-text)',
      title: '打开查词与生词本',
      description: '进入中英查词与个人生词本，查阅词条释义与收藏记录。',
      category: '高频入口',
      locationPath: '工具 › 查词与生词本',
      keywords: ['查词', '生词本', '词典', '单词', '翻译', 'lookup', 'wordbook', 'chaci', 'danci'],
      badge: '查词',
      execute: () => {
        ctx.close()
        void ctx.router.push('/lookup')
      },
    },
  ]
}

export function filterGlobalSearchCommands(
  commands: GlobalSearchCommand[],
  rawQuery: string,
): GlobalSearchCommand[] {
  const keyword = stripCommandPrefix(rawQuery).toLowerCase()
  if (!keyword) return commands
  const tokens = keyword.split(/\s+/).filter(Boolean)
  return commands.filter((cmd) => {
    const haystack = [cmd.title, cmd.description, cmd.category, cmd.locationPath, ...cmd.keywords]
      .join(' ')
      .toLowerCase()
    return tokens.every((token) => haystack.includes(token))
  })
}
