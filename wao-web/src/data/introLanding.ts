export type IntroTheme = 'dark' | 'light' | 'cyber'

export type HeroTabId = 'chat' | 'kb' | 'board' | 'todo'
export type AiSceneId = 'mention' | 'receipt' | 'needsyou'
export type WorkflowId = 'im' | 'doc' | 'draw' | 'voice' | 'rhythm' | 'weread'

export interface IntroThemeOption {
  id: IntroTheme
  label: string
}

export interface NavAnchor {
  href: string
  label: string
}

export interface HeroTabItem {
  id: HeroTabId
  label: string
  shortBadge?: string
  badgeTone?: 'green' | 'brand' | 'teal' | 'amber'
  windowTitle: string
  statusText: string
}

export interface AiSceneItem {
  id: AiSceneId
  index: string
  title: string
  subtitle: string
  badge: string
  badgeTone: 'brand' | 'green' | 'amber'
}

export interface WorkflowModuleItem {
  id: WorkflowId
  title: string
  subtitle: string
  tag: string
  windowTitle: string
  statusLabel: string
  footerHint: string
  footerShortcut: string
}

export interface EcosystemIntegration {
  id: 'orca' | 'quota' | 'wetype' | 'weread'
  name: string
  tag: string
  tone: 'brand' | 'teal' | 'amber' | 'green'
  metric: string
  summary: string
}

export interface BentoDetailItem {
  id:
    | 'lookup'
    | 'dual-copy'
    | 'self-chat'
    | 'slash-cmd'
    | 'todo-backlink'
    | 'table-code'
    | 'png-export'
    | 'offline-draft'
    | 'three-themes'
    | 'vault-aes'
    | 'floating-windows'
    | 'gentle-rhythm'
  title: string
  category: string
  sliceLabel: string
  sliceMeta: string
  tileBadge: string
  inspectChips: string[]
  description: string
  highlights: string[]
}

export interface FaqItem {
  id: string
  question: string
  answer: string
}

export const INTRO_THEME_STORAGE_KEY = 'wao-intro-theme-v1'
export const BRAND_LOGO_URL = '/brand/wao-soft-loop-v4.svg'

export const INTRO_THEMES: IntroThemeOption[] = [
  { id: 'dark', label: '暗黑' },
  { id: 'light', label: '浅色' },
  { id: 'cyber', label: '赛博' },
]

export const NAV_ANCHORS: NavAnchor[] = [
  { href: '#ai-teammates', label: 'AI 协同' },
  { href: '#workflows', label: '核心流' },
  { href: '#details', label: '细节' },
  { href: '#faq', label: '常见问题' },
]

export const HERO_TABS: HeroTabItem[] = [
  {
    id: 'chat',
    label: '消息',
    shortBadge: 'Done',
    badgeTone: 'green',
    windowTitle: 'wao.wayuwa.cn — 私聊与 AI 协同',
    statusText: '2 条待办已回链',
  },
  {
    id: 'kb',
    label: '知识库',
    shortBadge: '块编辑',
    badgeTone: 'brand',
    windowTitle: 'wao.wayuwa.cn — 飞书级块级文档 & 知识库',
    statusText: '已同步本地草稿',
  },
  {
    id: 'board',
    label: '导图画板',
    shortBadge: '@2x',
    badgeTone: 'teal',
    windowTitle: 'wao.wayuwa.cn — 无框思维导图 & 流程图画板',
    statusText: 'Xmind 键盘流就绪',
  },
  {
    id: 'todo',
    label: '每日待办',
    shortBadge: '19:30',
    badgeTone: 'amber',
    windowTitle: 'wao.wayuwa.cn — 每日待办与节奏日历',
    statusText: '晨间整理已完成',
  },
]

export const AI_SCENES: AiSceneItem[] = [
  {
    id: 'mention',
    index: '01',
    title: '@数字分身 召唤与引用续聊',
    subtitle: '私聊、群聊与自我空间随时召唤，引用免重复 @',
    badge: '@数字分身',
    badgeTone: 'brand',
  },
  {
    id: 'receipt',
    index: '02',
    title: 'Orca 实时回执跃迁',
    subtitle: '✨ Orca → ● 待确认 → ✓ Done，双端同步变绿',
    badge: '✓ Orca Done',
    badgeTone: 'green',
  },
  {
    id: 'needsyou',
    index: '03',
    title: '双端同步 Needs you 拍板卡',
    subtitle: '关键分叉收敛成决策卡，等你亲自拍板再推进',
    badge: '● 待拍板',
    badgeTone: 'amber',
  },
]

export const WORKFLOW_MODULES: WorkflowModuleItem[] = [
  {
    id: 'im',
    title: '聊天与伴随多媒体',
    subtitle: '主动式摄像头 · 共享屏幕 · Markdown 双模式复制',
    tag: 'IM + Media',
    windowTitle: 'WAO · 聊天与伴随多媒体',
    statusLabel: '伴随条就绪',
    footerHint: '伴随条默认静音 · 切页悬浮防忘关',
    footerShortcut: '⌘C 去符号复制',
  },
  {
    id: 'doc',
    title: '飞书级文档与快捷小记',
    subtitle: '6 点块菜单 · 智能粘贴 · Mermaid 三主题实时预览',
    tag: 'Docs & Notes',
    windowTitle: 'WAO · 块级文档与快捷小记',
    statusLabel: '三主题同步',
    footerHint: '本地草稿自动落盘 · 4 秒撤销纯文本',
    footerShortcut: '⌥↑↓ 块调序',
  },
  {
    id: 'draw',
    title: '无框思维导图与流程图画板',
    subtitle: 'Xmind 键盘流 · 四向「+」生长柄 · 一键复制 @2x PNG',
    tag: 'Canvas',
    windowTitle: 'WAO · 无框导图与流程图画板',
    statusLabel: '⌘⇧C 高清复制',
    footerHint: '中文 IME 零吞字 · 四向磁吸连线',
    footerShortcut: 'Tab / Enter 生长',
  },
  {
    id: 'voice',
    title: '本机 AI 录音纪要',
    subtitle: '微信输入法静默同步 · 满屏通读 · ⌘⇧Y 全局直达',
    tag: 'Voice AI',
    windowTitle: 'WAO · 本机 AI 录音纪要',
    statusLabel: '⌘⇧Y 直达',
    footerHint: '保留原版分模块总结 · 一键转知识库文档',
    footerShortcut: '⌘⇧Y 最新纪要',
  },
  {
    id: 'rhythm',
    title: '每日待办、时间锚点与晨间节奏',
    subtitle: '呼吸刻度线 · 下班底线轻暮区 · 晨间整理胶囊',
    tag: 'Daily Rhythm',
    windowTitle: 'WAO · 每日待办与节奏日历',
    statusLabel: '0 弹窗打扰',
    footerHint: '早间浮现 12s 静默退隐 · 纯画布呼吸刻度',
    footerShortcut: '19:30 轻暮区',
  },
  {
    id: 'weread',
    title: '微信读书双向阅读飞轮',
    subtitle: '首页本周阅读微胶囊 · 划线转待办 · 长文一键送读',
    tag: 'WeRead Sync',
    windowTitle: 'WAO · 微信读书双向阅读飞轮',
    statusLabel: '双向同步',
    footerHint: '首页微胶囊实时联动 · 划线想法直转小记',
    footerShortcut: '/file/import',
  },
]

export const ECOSYSTEM_INTEGRATIONS: EcosystemIntegration[] = [
  {
    id: 'orca',
    name: 'Orca 桌面中继',
    tag: 'Native Relay',
    tone: 'brand',
    metric: 'SSE 实时回执',
    summary: '聊天消息一键派单到本机 Orca 工作流，执行态与脱敏结单摘要直连回流对话窗。',
  },
  {
    id: 'quota',
    name: 'Codex / AGY 额度监听',
    tag: 'Quota Pulse',
    tone: 'teal',
    metric: '多引擎状态',
    summary: '聚合展示个人 Codex 与 AGY 实时配额与任务队列，心里有底不靠切终端盲猜。',
  },
  {
    id: 'wetype',
    name: '微信输入法 AI 录音笔',
    tag: 'Local Sync',
    tone: 'amber',
    metric: '⌘⇧Y 静默归档',
    summary: '授权后静默同步本机语音速记与分段纪要，保留原版结构并一键转为知识库文档。',
  },
  {
    id: 'weread',
    name: '微信读书官方 API',
    tag: 'Read Loop',
    tone: 'green',
    metric: '书摘双向回流',
    summary: '划线想法转小记或待办，WAO 长文与录音纪要也可一键推送到微信读书通勤精读。',
  },
]

export const BENTO_DETAILS: BentoDetailItem[] = [
  {
    id: 'lookup',
    title: '快捷查词浮窗与短语下钻',
    category: '阅读查词',
    sliceLabel: 'See phrase → 单击下钻',
    sliceMeta: '10 层 0ms 回退',
    tileBadge: '全局浮窗',
    inspectChips: ['See announcement', '→ announcement', 'n. 公告 · 10 层回退栈'],
    description:
      '划词查整句或英文短语时，点击释义卡片中的任意单词即可原地继续下钻查词，支持 10 层 0ms 返回栈与一键跳转主查词面板。',
    highlights: [
      'macOS 全局独立浮窗随叫随查，不打断当前文档或阅读焦点',
      '单词与短语查询记录自动沉淀到个人生词本，便于周期复盘',
    ],
  },
  {
    id: 'dual-copy',
    title: '双模式复制（原文 / 去符号）',
    category: '聊天效率',
    sliceLabel: '去符号纯文本 ｜ MD 原文',
    sliceMeta: '一键切换',
    tileBadge: '0 符号污染',
    inspectChips: ['纯文本：剥离 ** 与 ###', 'MD 原文：保留代码块与列表'],
    description:
      '聊天气泡原生呈现飞书风富文本，复制时提供「纯文本去符号」与「保留 Markdown 原文」双模式，贴微信不带星号井号，贴文档完整保真。',
    highlights: [
      '自动剥离 **粗体**、### 标题与多余符号，对外粘贴即刻干净',
      '保留代码块、列表层级与链接的 Markdown 原文，方便二次编辑',
    ],
  },
  {
    id: 'self-chat',
    title: '自我对话备忘空间',
    category: '灵感捕获',
    sliceLabel: '随手发给自己 · @分身整理',
    sliceMeta: '零心理负担',
    tileBadge: '私密独享',
    inspectChips: ['碎片想法', '→ @数字分身', '→ 沉淀 3 条待办'],
    description:
      '像给文件传输助手发消息一样随手记录链接、截图和碎片想法，随时在同一条消息流里 @ 自己的数字分身整理归档。',
    highlights: [
      '独立私密消息流，不打扰任何协作成员，零群聊噪音',
      '任意一条自我备忘都支持一键转待办、转小记或派单给 Orca',
    ],
  },
  {
    id: 'slash-cmd',
    title: '聊天斜杠命令',
    category: '键盘工作流',
    sliceLabel: '/todo  /note  /twin  /code',
    sliceMeta: '键盘直达',
    tileBadge: '4+ 命令',
    inspectChips: ['/todo 建待办', '/note 记小记', '/twin 召唤分身'],
    description:
      '在聊天输入框键入 / 即可秒速唤起动作面板，双手不离键盘即可从对话现场创建待办、沉淀快捷小记、召唤分身或插入代码块。',
    highlights: [
      '支持方向键快速筛选与回车确认，高频动作 1 秒内完成',
      '命令触发后自动携带当前会话上下文，减少重复粘贴',
    ],
  },
  {
    id: 'todo-backlink',
    title: '消息转待办一键跳回原消息',
    category: '上下文闭环',
    sliceLabel: '↩ 定位到原始讨论消息',
    sliceMeta: '0 语境丢失',
    tileBadge: '双向回链',
    inspectChips: ['待办来源胶囊', '↩ 跳回原聊天气泡', '高亮定位上下文'],
    description:
      '任何由聊天消息转成的待办都自带原消息回链胶囊，三天后再推进任务时，点一下直接跳回当初拍板的那条聊天上下文。',
    highlights: [
      '同时保留发起人、时间戳与会话来源，无需翻找冗长记录',
      '支持从待办面板直接跳转到对应私聊或群聊气泡并高亮闪烁',
    ],
  },
  {
    id: 'table-code',
    title: '表格 6 色柔底与长代码折叠',
    category: '块级文档',
    sliceLabel: '6 色柔底 · 折叠',
    sliceMeta: '三主题自适应',
    tileBadge: '80 行折叠',
    inspectChips: ['6 档语义单元格底纹', '语言搜索', '长代码折叠 + 行号'],
    description:
      '知识库文档表格支持 6 档低饱和语义柔色底纹与精准对齐；长代码块支持语言搜索、纯视觉行号与一键折叠收起。',
    highlights: [
      '浅色、深色、夜幕赛博三套主题下文字与底纹均保持高对比度',
      '超过 80 行代码自动提供折叠入口，让长篇技术文档始终清爽易读',
    ],
  },
  {
    id: 'png-export',
    title: '选区一键复制 @2x 高清 PNG',
    category: '无框画板',
    sliceLabel: '⌘⇧C → 剪贴板 @2x PNG',
    sliceMeta: '告别糊截图',
    tileBadge: '@2x 视网膜',
    inspectChips: ['框选局部架构', '⌘⇧C 导出', '自动留白 @2x PNG'],
    description:
      '在思维导图或流程图画板中框选任意局部结构，按下 ⌘⇧C 直接将 @2x 视网膜高清 PNG 写入剪贴板，秒贴聊天或周报。',
    highlights: [
      '自动裁剪选区外缘并保留舒适留白，不再需要系统截图二次修边',
      '兼容浅色与深色背景输出，架构图与流程图字迹锐利清晰',
    ],
  },
  {
    id: 'offline-draft',
    title: '离线优先与本地草稿守护',
    category: '可靠底层',
    sliceLabel: '本地即时落盘 · 断网续写',
    sliceMeta: '幂等同步',
    tileBadge: '断网可写',
    inspectChips: ['本地草稿实时保存', '弱网队列冲洗', '并发冲突保护'],
    description:
      '文档、小记、画板与 iOS 原生端内置本地草稿守护与离线队列，弱网或离线照常记录与编辑，恢复联网后自动幂等同步。',
    highlights: [
      '页面切换、刷新或应用升级前自动守护未保存输入，拒绝丢字',
      '服务端并发修改冲突清晰提示，绝不静默覆盖你的最新思考',
    ],
  },
  {
    id: 'three-themes',
    title: '三套语义主题',
    category: '视觉系统',
    sliceLabel: '浅色 · 深色 · 夜幕赛博',
    sliceMeta: '全站 Token 同源',
    tileBadge: 'AA ≥ 4.5:1',
    inspectChips: ['白昼浅色', '标准暗黑', '夜幕赛博 · Mermaid 联动'],
    description:
      '全站基于统一语义 Design Token 构建，聊天、文档、Mermaid 图表、画板配色与表格底纹在浅色、深色与夜幕赛博间无缝联动。',
    highlights: [
      '白昼清爽通透、标准暗黑护眼、夜幕赛博带克制深空光学质感',
      '核心正文、按钮与状态胶囊全面校验 WCAG AA ≥ 4.5:1 对比度',
    ],
  },
  {
    id: 'vault-aes',
    title: '个人密钥库 AES-256-GCM 加密',
    category: '隐私安全',
    sliceLabel: 'AES-256-GCM 静态加密',
    sliceMeta: '明文永不回传',
    tileBadge: '零日志留痕',
    inspectChips: ['AES-256-GCM', '服务端静态加密', '私密书架强制隔离'],
    description:
      '个人密码库条目与第三方 API Key 均在服务端经 AES-256-GCM 静态加密存库，绝不回传明文、绝不写入日志，私密数据强制隔离。',
    highlights: [
      '微信读书与 AI 个人密钥仅在当前用户授权上下文内服务端使用',
      '私密小记、私密书架与跨人 Orca 结单摘要按权限服务端强制过滤',
    ],
  },
  {
    id: 'floating-windows',
    title: '独立浮动聊天与画板窗口',
    category: 'macOS 桌面',
    sliceLabel: '独立聊天窗 · 独立画板窗',
    sliceMeta: '多窗并行',
    tileBadge: '置顶不抢焦',
    inspectChips: ['独立聊天窗', '独立画板窗', '全局查词浮窗'],
    description:
      'macOS 原生桌面端支持将高频对话、思维导图画板与查词浮窗拆出为独立窗口，边看设计稿或代码边沟通画图，零来回切 Tab。',
    highlights: [
      '独立窗口共享实时状态与草稿保护，关闭或升级前自动校验保存',
      '配合全局快捷键与伴随共享屏幕浮窗，贴合桌面多屏习惯',
    ],
  },
  {
    id: 'gentle-rhythm',
    title: '喝水、冥想与娃与娃Time 轻陪伴',
    category: '生活节奏',
    sliceLabel: '喝水打卡 · 冥想 · 夜间柔和',
    sliceMeta: '低侵入陪伴',
    tileBadge: '0 弹窗打扰',
    inspectChips: ['喝水节奏打卡', '5 分钟闭眼静息', '晚间深空光学柔和'],
    description:
      '没有刺眼红点与强迫式弹窗，只有克制的喝水提醒、5 分钟闭眼呼吸冥想与晚间「娃与娃Time」深空光学柔和模式，照顾效率也照顾人。',
    highlights: [
      '下班底线轻暮区温柔提醒收尾，不以焦虑驱动生产力',
      '独立保留「呼吸片刻」公开放松空间，随时停下来深呼吸一分钟',
    ],
  },
]

export const COMPARE_TRADITIONAL: string[] = [
  '聊完想法要切去另一个待办 App 手动复制粘贴，过三天再看彻底忘了当初的讨论语境',
  '画流程图开白板、记灵感开备忘录、录音总结困在输入法里无法二次编辑与归档',
  '聊天贴进一段 AI 回复满屏星号与井号，想干净转发给别人还得手工逐行删符号',
  'AI 对话散落在十几个浏览器标签页，与真实待办、文档和书摘彻底脱节',
  '多端体验各唱各调，手机端只能勉强查看，难随时推进待办与拍板',
]

export const COMPARE_WAO: string[] = [
  '一条聊天消息直接转待办、转小记或派单 Orca，每条待办都能一键跳回原消息气泡',
  '飞书级文档、快捷小记、无框导图画板、AI 录音纪要与微信读书书摘同源沉淀在一处',
  '聊天原生渲染 Markdown 与清晰富文本，一键选择「去符号纯文本」或「Markdown 原文」',
  'AI 数字分身就在对话流里，从 @ 召唤到 ✨ Orca → ● 待确认 → ✓ Orca Done 双端实时可见',
  'Web、macOS 原生桌面多窗与 iOS 原生端同源接力，离线草稿守护，随时轻快继续',
]

export const FAQ_ITEMS: FaqItem[] = [
  {
    id: 'what-is-wao',
    question: 'WAO 是什么？和普通聊天或笔记工具有什么区别？',
    answer:
      'WAO 是为个人与亲密小团队打造的 AI 原生工作与生活空间（Life OS）。它不是把几个工具硬塞进侧边栏，而是让聊天、飞书级块文档、无框思维导图、本机 AI 录音纪要、每日待办节奏、微信读书书摘与 Orca 数字分身在同一套上下文里自然流转。',
  },
  {
    id: 'privacy-security',
    question: '个人数据、API Key 和私密内容的隐私安全如何保障？',
    answer:
      '个人密码库与第三方 API Key 全部采用服务端 AES-256-GCM 静态加密存库，绝不回传前端明文、绝不写入运行日志；私密小记、私密书架与跨人 Orca 结单摘要均在服务端强制鉴权与脱敏隔离，且支持离线草稿本地守护。',
  },
  {
    id: 'platforms',
    question: '目前支持哪些平台？桌面端与手机端体验如何？',
    answer:
      'WAO 支持现代 Web 浏览器、macOS 原生桌面端（支持独立浮动聊天窗、独立画板窗、全局查词浮窗与 ⌘⇧Y 录音直达）以及 iOS 原生手机端，三端实时同步并内置离线优先草稿守护。',
  },
  {
    id: 'orca-ai-connect',
    question: '如何接入本机 Orca 与我自己的 AI 能力？',
    answer:
      'WAO 坚持开放接入而非生态绑架：登录工作台后可在能力连接与桌面中继中对接你本机的 Orca 服务，同时聚合观察 Codex / AGY 配额状态。派单、拍板与完成回执均通过既有安全通道实时回流到聊天框。',
  },
  {
    id: 'themes',
    question: '是否支持浅色、深色和夜间柔和模式？',
    answer:
      '支持。WAO 内置浅色、标准深色与「夜幕赛博」三套全站语义主题，完整覆盖聊天、文档块、Mermaid 图表、画板节点与表格色板。你现在就可以点击本页右上角的主题切换器实时预览。',
  },
  {
    id: 'offline-drafts',
    question: '网络不稳定或临时断网时，写到一半的文档和小记会丢吗？',
    answer:
      '不会。小记、块级文档与画板均具备本地即时落盘与草稿守护机制，遇到断网或刷新时会保留本地编辑状态并在恢复联网后自动同步；遇到并发修改也会清晰提示而非静默覆盖。',
  },
  {
    id: 'how-to-start',
    question: '如何开始使用或下载 WAO 桌面端？',
    answer:
      '已受邀或已有账号的成员可直接点击页面上的「登录」进入 Web 工作台；如需体验多窗协作、全局快捷键与本机中继，可前往桌面端下载页获取最新签名的 macOS 客户端。',
  },
]
