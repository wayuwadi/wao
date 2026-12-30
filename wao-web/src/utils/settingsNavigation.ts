// 普通设置按这里的顺序连续浏览，独立编辑器只在进入时加载。
export const SETTINGS_SECTIONS = [
  { id: 'personal', label: '账号与安全', icon: 'ri-user-line' },
  { id: 'common', label: '通用', icon: 'ri-settings-3-line' },
  { id: 'appearance', label: '伙伴与动效', icon: 'ri-bear-smile-line' },
  { id: 'calendar', label: '日程', icon: 'ri-calendar-line' },
  { id: 'shortcuts', label: '快捷键', icon: 'ri-keyboard-line' },
  { id: 'reminders', label: '通知与提醒', icon: 'ri-notification-3-line' },
  { id: 'desktop', label: 'Mac 桌面端', icon: 'ri-mac-line' },
  { id: 'management', label: '管理与连接', icon: 'ri-links-line' },
] as const

export const SETTINGS_CATEGORIES = [
  ...SETTINGS_SECTIONS,
  { id: 'lookup', label: '查词与翻译', icon: 'ri-translate-2' },
  { id: 'notes', label: '小记与 AI', icon: 'ri-quill-pen-line' },
  { id: 'ai-accounts', label: 'AI 账号', icon: 'ri-robot-2-line' },
  { id: 'agent-memories', label: 'Agent 记忆', icon: 'ri-brain-line' },
  { id: 'members', label: '组织与成员', icon: 'ri-community-line' },
  { id: 'about', label: '关于 WAO', icon: 'ri-information-line' },
] as const

type Category = typeof SETTINGS_CATEGORIES[number]['id']
type Entry = readonly [id: string, label: string, description: string, icon: string]
export const SETTINGS_ENTRIES: Partial<Record<Category, Entry[]>> = {
  personal: [
    ['account', '账号与登录', '邮箱与密码、飞书绑定、设备与备份', 'ri-shield-user-line'],
  ],
  appearance: [['pet', '伙伴设置', '伙伴外观与互动', 'ri-bear-smile-line']],
  reminders: [
    ['notification-policy', '站内与共享通知', '我的通知偏好、免打扰与组织共享策略', 'ri-chat-3-line'],
    ['project-notifications', '项目通知', '按项目调整', 'ri-folder-3-line'],
    ['tianren-notifications', '天人提醒', '单独设置提醒方式', 'ri-leaf-line'],
  ],
  desktop: [
    ['mac-startup', '开机自动启动', '登录系统时启动 WAO', 'ri-shut-down-line'],
    ['mac-keys', '全局快捷键', '查看、修改或停用系统快捷键', 'ri-keyboard-line'],
    ['mac-orca', 'Orca 待我决定', '全局快捷键、菜单栏角标与待决定通知', 'ri-robot-2-line'],
    ['mac-capture', '截图与贴图', '录屏权限、辅助功能与截图设置', 'ri-screenshot-2-line'],
    ['mac-update', '软件更新', '安装包版本、界面版本与更新记录', 'ri-refresh-line'],
    ['mac-sync', '本机同步', '同步状态、本机副本与离线附件', 'ri-cloud-line'],
    ['mac-backup', '加密备份与恢复', '备份位置、恢复密钥与数据恢复', 'ri-hard-drive-3-line'],
  ],
  management: [
    ['capabilities', '能力中心', '能力、授权与外部连接', 'ri-box-3-line'],
    ['webhook', 'Webhook 配置', '前往能力中心管理机器人', 'ri-links-line'],
    ['jenkins', 'Jenkins 部署中心', '构建、部署记录与失败日志 · 新窗口打开', 'ri-hammer-line'],
    ['site', '网站信息 · 备案', '网站公开展示信息', 'ri-global-line'],
  ],
}

export const isSettingsSection = (id: string) => SETTINGS_SECTIONS.some(section => section.id === id)
const entryCategories = new Map<string, string>([['profile', 'personal']])
for (const [category, entries] of Object.entries(SETTINGS_ENTRIES)) {
  for (const [id] of entries) entryCategories.set(id, category)
}

export function normalizeSettingsTab(value: unknown, hash = ''): string {
  if (['network-outage', 'version', 'wao-ai-capabilities'].includes(value as string)) return 'members'
  if (value === 'prefs' || value === 'general') return 'common'
  if (['quick-links', 'navigation', 'capabilities', 'jenkins'].includes(value as string)) return 'management'
  if (value === 'notifications') return hash === '#tianren-notifications' ? 'tianren-notifications' : 'notification-policy'
  if (typeof value === 'string' && (SETTINGS_CATEGORIES.some(item => item.id === value) || entryCategories.has(value))) return value
  return 'personal'
}

export function settingsCategory(tab: string): string {
  return entryCategories.get(tab) ?? normalizeSettingsTab(tab)
}

// 只索引公开文案和同义词，不读取设置值、凭据或用户草稿。
const fields: Array<[id: string, tab: Category | 'account', label: string, keywords: string]> = [
  ['presence', 'personal', '在线状态', '隐私 电脑活跃 空闲 离开 隐藏 离线'],
  ['credentials', 'account', '设置邮箱与密码', '修改密码 登录密码 更换邮箱'],
  ['backup', 'account', '同步与服务器备份', '双人知识库 同步与备份'],
  ['reactions', 'account', '飞书个人表情', '表情授权'],
  ['theme', 'common', '主题模式', '深色 浅色 明亮 明暗 夜间模式 黑暗模式 暗色 跟随系统 外观'],
  ['surface', 'common', '工作区底色', '背景色 雾蓝灰 中性灰 外观'],
  ['app-icon', 'common', '应用图标', '图标 icon 桌面图标 预设 自定义 外观 dock favicon'],
  ['wao-time', 'common', '娃与娃Time', '夜幕赛博 赛博朋克 晚间模式 下班 18点 夜间风格 定时深色'],
  ['layout', 'common', '页面布局', '外观 统一外框 铺满 居中 页面宽度 宽屏'],
  ['controls', 'common', '界面控件风格', '极简 详细 标签 样式'],
  ['notification-sound', 'common', '通知声音', '提示音 布洛普 bloop 音量 静音 桌面通知 警报 玻璃 啵 叮咚 叮当'],
  ['quiet', 'appearance', '安静陪伴', '暂停 互动 关闭伙伴'],
  ['celebration', 'appearance', '庆祝动画', '纸屑 完成任务 创建项目'],
  ['week-start', 'calendar', '每周起始日', '一周开始 星期一 星期日 周一 周日 本周 周起始日 日历'],
  ['time-anchors', 'calendar', '个人时间锚点', '时间锚点 下班 DDL 出门时间 作息 边界 刻度线'],
  ['home-dates', 'reminders', '首页日期提醒', '首页轻提醒 生日 纪念日 二十四节气 日历'],
  ['daily-rituals', 'reminders', '个人每日节奏', '晨间开工 每日节奏 整理待办 TODO 午后小憩 晚间收工 轻提醒'],
  ['discovery', 'notes', '小记顺手发现', '自动发现 小记发现'],
  ['display', 'notes', '显示与图片', '系统文章颜色'],
  ['note-capabilities', 'notes', '小记 AI 能力', '自动整理 模型 思考深度 标签'],
  ['titlePrompt', 'notes', '标题提示词', '润色标题'],
  ['polishPrompt', 'notes', '正文润色', '润色提示词'],
  ['imagePrompt', 'notes', '配图提示词', '自动配图'],
  ['thinkingPrompt', 'notes', '思考洞察', '思考提示词'],
  ['thinkingImagePrompt', 'notes', '思考图样式', '思考图提示词'],
  ['execution', 'notes', '执行安排', '并行 并发 串行'],
  ['global-quick-shortcuts', 'shortcuts', '全局快捷打开与悬浮模式', '全局快捷键 悬浮打开 任务 待办 画板 草图 聊天 小记 密码本 日程 日历 查词 热键'],
  ['lookup-keys', 'lookup', '划词快捷键', '录制快捷键 全局快捷键'],
  ['collection', 'lookup', '自动收录到单词本', '英文短语 单词收集'],
  ['weread', 'management', '微信读书官方 Skill', '微信读书 阅读 书架 划线 书摘 在读 API Key'],
]
const aliases: Record<string, string> = {
  profile: '名字 昵称 头像 姓名', lookup: '划词 取词 翻译工具条',
  account: '第三方账号 解绑',
  'agent-memories': '迁移 换机 同步 恢复 Codex Agy',
  'notification-policy': '消息通知 静音 勿扰', 'ai-accounts': '模型 Codex Agy',
  members: '创建账号 新增成员 管理员', pet: '宠物', shortcuts: '键盘 快捷方式',
  'mac-sync': '版本冲突 自动保留 本机副本',
  'mac-startup': '开机启动 自启动 开机自启', 'mac-capture': '截屏 权限 OCR 贴图',
  'mac-update': '升级 版本更新 检查更新', 'mac-keys': '聊天快捷键 消息快捷键 画图快捷键 草图快捷键 便捷小记快捷键 快速小记快捷键 截图快捷键 贴图快捷键 热键 Orca 待决定快捷键',
  'mac-orca': 'Orca 待决定 待我决定 Needs you 角标 通知 快捷键',
  capabilities: 'MCP CLI', about: '品牌 故事',
}

const directory = SETTINGS_CATEGORIES.flatMap(({ id, label, icon }) => [
  { id, label, icon, category: '设置分类', keywords: '' },
  ...(SETTINGS_ENTRIES[id] ?? []).map(([key, name, keywords, image]) =>
    ({ id: key, label: name, category: label, icon: image, keywords })),
])
directory.push({ id: 'profile', label: '个人资料', category: '账号与安全', icon: 'ri-user-line', keywords: '' })
for (const [id, tab, label, keywords] of fields) {
  const parent = SETTINGS_CATEGORIES.find(item => item.id === settingsCategory(tab))!
  directory.push({ id, label, keywords, category: parent.label, icon: parent.icon })
}

export function settingsDestination(id: string) {
  const field = fields.find(item => item[0] === id)
  return { tab: field?.[1] ?? id, target: field?.[0] }
}

export function searchSettings(query: string, desktop = false) {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean)
  if (!words.length) return []
  const score = (entry: typeof directory[number]) => {
    const label = entry.label.toLowerCase()
    const terms = [entry.keywords, aliases[entry.id]].join(' ').toLowerCase().split(/\s+/)
    if (label === words.join(' ')) return 3
    if (words.every(word => terms.includes(word))) return 2
    return words.every(word => label.includes(word)) ? 1 : 0
  }
  return directory.filter(entry => {
    if (!desktop && (entry.id === 'desktop' || entry.id.startsWith('mac-'))) return false
    const text = [entry.label, entry.keywords, entry.category, aliases[entry.id]].join(' ').toLowerCase()
    return words.every(word => text.includes(word))
  }).sort((a, b) => score(b) - score(a))
}
