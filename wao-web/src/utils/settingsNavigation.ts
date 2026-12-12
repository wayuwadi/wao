export const SETTINGS_CATEGORIES = [
  { id: 'common', label: '常用设置', icon: 'ri-star-smile-line', description: '常用的放在手边，偶尔才用的收进分类。' },
  { id: 'appearance', label: '外观与陪伴', icon: 'ri-palette-line', description: '主题、伙伴和界面习惯。' },
  { id: 'notes', label: '小记与 AI', icon: 'ri-quill-pen-line', description: '记录之后，让 AI 按你的习惯帮忙。' },
  { id: 'reminders', label: '通知与提醒', icon: 'ri-notification-3-line', description: '先选提醒来源，再调整具体内容。' },
  { id: 'personal', label: '个人与账号', icon: 'ri-user-smile-line', description: '资料与登录方式。' },
  { id: 'management', label: '管理与连接', icon: 'ri-settings-4-line', description: '组织、AI 账号和外部连接。' },
  { id: 'about', label: '关于 WAO', icon: 'ri-information-line', description: '认识 WAO 与四位伙伴，了解品牌、使用方式和产品故事。' },
] as const

export const SETTINGS_ENTRIES = {
  common: [['lookup', '查词与翻译', '划词工具条、全局快捷键与单词本收录', 'ri-translate-2']],
  appearance: [['pet', '伙伴设置', '外观与互动', 'ri-bear-smile-line']],
  reminders: [
    ['notification-policy', '站内与共享通知', '我的站内偏好 · 组织共享策略', 'ri-chat-3-line'],
    ['project-notifications', '项目通知', '按项目调整', 'ri-folder-3-line'],
    ['tianren-notifications', '天人提醒', '独立设置提醒方式', 'ri-leaf-line'],
  ],
  personal: [
    ['profile', '个人资料', '名称与头像文字', 'ri-user-smile-line'],
    ['agent-memories', 'Agent 记忆', 'Codex 与 Agy 的习惯、经验和换机恢复', 'ri-brain-line'],
    ['account', '账号与登录', '登录方式、邮箱与密码', 'ri-shield-user-line'],
  ],
  management: [
    ['capabilities', '能力中心', '能力、授权与外部连接', 'ri-box-3-line'],
    ['jenkins', 'Jenkins 部署中心', '构建、部署记录与失败日志', 'ri-hammer-line'],
    ['members', '组织与成员', '组织资料与真实成员', 'ri-community-line'],
    ['ai-accounts', 'AI 账号', '已连接的 AI 服务', 'ri-robot-2-line'],
    ['webhook', 'Webhook 配置', '前往能力中心统一管理机器人', 'ri-links-line'],
    ['site', '网站信息 · 备案', '网站公开展示信息', 'ri-global-line'],
  ],
} as const

const categoryIds = new Set<string>(SETTINGS_CATEGORIES.map(category => category.id))
const entryCategories = new Map<string, string>(Object.entries(SETTINGS_ENTRIES)
  .flatMap(([category, entries]) => entries.map(entry => [entry[0], category] as [string, string])))

/** Keep published settings links usable while moving their panels into categories. */
export function normalizeSettingsTab(value: unknown, hash = ''): string {
  if (['network-outage', 'version', 'wao-ai-capabilities'].includes(value as string)) return 'members'
  if (value === 'prefs') return 'appearance'
  if (['quick-links', 'navigation', 'capabilities', 'jenkins'].includes(value as string)) return 'management'
  if (value === 'notifications') return hash === '#tianren-notifications' ? 'tianren-notifications' : 'notification-policy'
  if (typeof value === 'string' && (categoryIds.has(value) || entryCategories.has(value))) return value
  return 'common'
}

export function settingsCategory(tab: string): string {
  return entryCategories.get(tab) ?? normalizeSettingsTab(tab)
}

export interface SettingsSearchResult {
  id: string
  label: string
  description: string
  category: string
  icon: string
}

const searchKeywords: Record<string, string> = {
  common: '首页 日期 提醒 庆祝 动画', appearance: '主题 深色 浅色 明暗 陪伴 每周 起始日 周一 周日 日历 本周 快捷键 界面 控件 风格 布局',
  notes: '润色 提示词 标签 配图 发现 小记 AI', account: '密码 邮箱 登录 飞书',
  'agent-memories': '记忆 迁移 换机 同步 恢复 Codex Agy',
  'notification-policy': '消息 免打扰 通知', 'ai-accounts': '模型 Codex AI',
}

/** 搜索目录元数据，不读取设置值、凭据或用户草稿。 */
export function searchSettings(query: string): SettingsSearchResult[] {
  const words = query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean)
  if (!words.length) return []
  const entries: SettingsSearchResult[] = SETTINGS_CATEGORIES.flatMap(category => [
    { id: category.id, label: category.label, description: category.description, category: '设置分类', icon: category.icon },
    ...(SETTINGS_ENTRIES[category.id as keyof typeof SETTINGS_ENTRIES] ?? []).map(entry => ({
      id: entry[0], label: entry[1], description: entry[2], category: category.label, icon: entry[3],
    })),
  ])
  return entries.filter(entry => {
    const text = `${entry.label} ${entry.description} ${entry.category} ${searchKeywords[entry.id] ?? ''}`.toLocaleLowerCase()
    return words.every(word => text.includes(word))
  }).sort((a, b) => Number(words.every(word => b.label.toLocaleLowerCase().includes(word))) - Number(words.every(word => a.label.toLocaleLowerCase().includes(word))))
}
