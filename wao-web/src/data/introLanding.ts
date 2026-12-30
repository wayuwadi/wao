export type IntroTheme = 'dark' | 'light' | 'cyber'

export type IntroActSnapMode = 'full' | 'entry' | 'free'

export type HeroTabId = 'chat' | 'kb' | 'voice' | 'read'

export type CoreHubNodeId = 'twin' | 'docs' | 'voice' | 'weread'

export type CoreFlowId = 'action' | 'visual' | 'memory' | 'rhythm'

export type ShowcaseSceneId =
  | 'cockpit'
  | 'chat-pip'
  | 'mindmap'
  | 'lookup-weread'
  | 'cross-device'

export interface ShowcaseSceneMeta {
  id: ShowcaseSceneId
  indexLabel: string
  tabLabel: string
  railTitle: string
  macUrl: string
  pilotTip: string
}

export interface ShowcaseTodoItem {
  id: number
  text: string
  source: string
  done: boolean
}

export interface IntroThemeOption {
  id: IntroTheme
  label: string
}

export interface IntroActMeta {
  index: number
  id: string
  code: string
  navLabel?: string
  snap: IntroActSnapMode
}

export interface HeroTabItem {
  id: HeroTabId
  label: string
  shortBadge: string
  badgeTone: 'green' | 'brand' | 'teal' | 'amber'
  windowTitle: string
  statusText: string
  stageBadge: string
  stageTag: string
  stageTitle: string
  stageDesc: string
  highlights: string[]
  footerRight: string
}

export interface HeroMetricItem {
  value: string
  label: string
}

export interface CoreHubNodeItem {
  id: CoreHubNodeId
  name: string
  tag: string
  title: string
  description: string
  chips: string[]
}

export interface CoreFlowItem {
  id: CoreFlowId
  num: string
  label: string
  badge: string
  title: string
  description: string
  chips: string[]
  previewHead: string
  previewLines: Array<{ tag: string; text: string; tone?: 'brand' | 'green' | 'teal' | 'amber' }>
}

export interface BentoDetailItem {
  id:
    | 'companion-video'
    | 'phrase-lookup'
    | 'xmind-mindmap'
    | 'voice-reading'
    | 'dual-copy'
    | 'morning-rhythm'
  indexLabel: string
  title: string
  category: string
  sliceMeta: string
  tileBadge: string
  footTag: string
  inspectChips: string[]
  shortDesc: string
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

export const INTRO_ACTS: IntroActMeta[] = [
  { index: 0, id: 'top', code: '01 COCKPIT', navLabel: '驾驶舱', snap: 'full' },
  { index: 1, id: 'hub', code: '02 CORE HUB', navLabel: '智能光核', snap: 'full' },
  { index: 2, id: 'flows', code: '03 FLOWS', navLabel: '核心流', snap: 'full' },
  { index: 3, id: 'gallery', code: '04 DETAILS', navLabel: '实景演播', snap: 'entry' },
  { index: 4, id: 'start', code: '05 START', snap: 'full' },
  { index: 5, id: 'faq', code: '06 FAQ', snap: 'free' },
]

export const HERO_TABS: HeroTabItem[] = [
  {
    id: 'chat',
    label: '即时协同',
    shortBadge: 'LIVE',
    badgeTone: 'green',
    windowTitle: 'wao.wayuwa.cn — 即时协同',
    statusText: '私密隔离',
    stageBadge: '双人空间',
    stageTag: 'CHAT · TWIN',
    stageTitle: '对话直接 @数字分身，结单亮起 Orca Done',
    stageDesc: '富文本渲染与双模式复制，伴随视频可缩为 1 行隐私条。',
    highlights: ['引用免 @', '双向溯源', '双模式复制'],
    footerRight: '⌘ Enter 发送',
  },
  {
    id: 'kb',
    label: '文档画板',
    shortBadge: 'SYNC',
    badgeTone: 'brand',
    windowTitle: 'wao.wayuwa.cn — 块级文档与画板',
    statusText: '草稿同步',
    stageBadge: '块级编辑',
    stageTag: 'DOCS · BOARD',
    stageTitle: '飞书级块编辑与 Xmind 无框导图',
    stageDesc: '6 点块菜单、三主题 Mermaid 重绘与四向磁吸流程图。',
    highlights: ['智能粘贴', 'Mermaid', '@2x PNG'],
    footerRight: '⌥↑↓ 块调序',
  },
  {
    id: 'voice',
    label: '录音纪要',
    shortBadge: '⌘⇧Y',
    badgeTone: 'amber',
    windowTitle: 'wao.wayuwa.cn — AI 录音纪要',
    statusText: '静默同步',
    stageBadge: '单滚通读',
    stageTag: 'VOICE AI',
    stageTitle: '微信输入法录音笔静默同步，⌘⇧Y 满屏通读',
    stageDesc: '只读捕获本机录音总结与原文，一键归档知识库。',
    highlights: ['三视图切换', '一键归档', '只读零干扰'],
    footerRight: '⌘⇧Y 直达',
  },
  {
    id: 'read',
    label: '阅读书房',
    shortBadge: 'READ',
    badgeTone: 'teal',
    windowTitle: 'wao.wayuwa.cn — 微信读书书房',
    statusText: '书摘联动',
    stageBadge: '双向同步',
    stageTag: 'WEREAD',
    stageTitle: '微信读书书架与划线同步沉淀',
    stageDesc: '划线直转小记待办，长文一键送读微信读书。',
    highlights: ['划线转小记', '长文送读', '金句入聊'],
    footerRight: '本周阅读 6.4h',
  },
]

export const HERO_METRICS: HeroMetricItem[] = [
  { value: 'macOS · Web · iOS', label: '三端同源接力' },
  { value: 'AES-256-GCM', label: '密钥静态加密' },
  { value: '0 弹窗打扰', label: '克制日常节奏' },
]

export const CORE_HUB_NODES: CoreHubNodeItem[] = [
  {
    id: 'twin',
    name: '@数字分身',
    tag: 'ORCA',
    title: '@数字分身原生协同 · 结单自动回执',
    description: '对话中直接 @数字分身派单，完成后原气泡亮起绿色 Orca Done 回执。',
    chips: ['引用免 @', '✓ Orca Done', 'Needs you'],
  },
  {
    id: 'docs',
    name: '文档与画板',
    tag: 'DOCS',
    title: '飞书级块文档 · Xmind 无框共生导图',
    description: '6 色划词、三主题 Mermaid 重绘、磁吸流程图与分侧防误触导图。',
    chips: ['智能粘贴', 'Tab / Enter', '@2x PNG'],
  },
  {
    id: 'voice',
    name: 'AI 录音纪要',
    tag: 'VOICE',
    title: '本机录音笔静默同步 · ⌘⇧Y 满屏通读',
    description: '录完自动汇聚纪要库，原版总结、可编辑文档与原文自由切换。',
    chips: ['无感同步', '单滚动条', '一键归档'],
  },
  {
    id: 'weread',
    name: '微信读书',
    tag: 'READ',
    title: '微信读书双向飞轮 · 金句直达对话',
    description: '同步在读与划线笔记，把零散阅读沉淀进小记与知识库。',
    chips: ['书架联动', '划线转待办', '长文送读'],
  },
]

export const CORE_FLOWS: CoreFlowItem[] = [
  {
    id: 'action',
    num: '01',
    label: '沟通即行动',
    badge: 'FLOW 01',
    title: '消息一键转待办，待办一键跳回原消息',
    description: '敲斜杠唤起 /todo、/note、/twin，待办自带原消息溯源胶囊。',
    chips: ['双向溯源', '自我备忘', '双模式复制'],
    previewHead: '私聊与行动闭环',
    previewLines: [
      { tag: '/todo', text: '核对三主题对比度并完成终审', tone: 'brand' },
      { tag: '↩ 溯源', text: '点来源胶囊直跳回原始气泡', tone: 'teal' },
      { tag: '✓ Done', text: '结单回执同步点亮双端', tone: 'green' },
    ],
  },
  {
    id: 'visual',
    num: '02',
    label: '所思即成图',
    badge: 'FLOW 02',
    title: '块级文档与无框导图同布共生',
    description: '文档拖拽调序与 Mermaid 三主题重绘，画板快捷键拉出导图。',
    chips: ['Mermaid', 'Xmind 键盘流', '@2x PNG'],
    previewHead: '文档与画板',
    previewLines: [
      { tag: '⋮⋮ 块', text: '拖拽换序 · 6 色高亮 · 4 秒撤销', tone: 'brand' },
      { tag: 'Tab', text: '三级无框彩虹分支，内外分侧防误触', tone: 'teal' },
      { tag: '⌘⇧C', text: '框选结构一键写入 @2x 剪贴板', tone: 'amber' },
    ],
  },
  {
    id: 'memory',
    num: '03',
    label: '输入即沉淀',
    badge: 'FLOW 03',
    title: '录音、划词与书摘自动汇入资产',
    description: '本机录音只读同步、短语单词下钻回退、微信读书划线直入书房。',
    chips: ['⌘⇧Y 直达', '0ms 回退', '微信读书'],
    previewHead: '多源输入汇流',
    previewLines: [
      { tag: '⌘⇧Y', text: '捕获本机录音总结，满屏通读', tone: 'amber' },
      { tag: 'See →', text: '短语点词深入，0ms 回退上一级', tone: 'brand' },
      { tag: '书摘', text: '微信读书划线直转小记或待办', tone: 'green' },
    ],
  },
  {
    id: 'rhythm',
    num: '04',
    label: '轻盈日常节奏',
    badge: 'FLOW 04',
    title: '低侵入晨间轻胶囊与伴随视频',
    description: '早间浮现今日整理轻胶囊并自然退隐，伴随视频默认仅 WAO 内显示。',
    chips: ['晨间轻胶囊', '19:30 轻暮区', '隐私微胶囊'],
    previewHead: '克制日常节律',
    previewLines: [
      { tag: '09:30', text: '晨间轻胶囊静默浮现，零抢焦', tone: 'teal' },
      { tag: '19:30', text: '下班底线轻暮区与晚间柔和护眼', tone: 'amber' },
      { tag: '● 伴随', text: '一键缩为 1 行隐私微胶囊不断流', tone: 'green' },
    ],
  },
]

export const SHOWCASE_SCENES: ShowcaseSceneMeta[] = [
  {
    id: 'cockpit',
    indexLabel: '01',
    tabLabel: '01 驾驶舱与待办',
    railTitle: '驾驶舱与待办流',
    macUrl: 'wao.app / today / cockpit',
    pilotTip: '试玩：点击待办复选框实时更新完成计数，或切换「已就位 / 5 分钟闭眼冥想」节奏状态',
  },
  {
    id: 'chat-pip',
    indexLabel: '02',
    tabLabel: '02 私聊分身 · 视频微胶囊',
    railTitle: '私聊分身与伴随视频',
    macUrl: 'wao.app / chat / direct-linzhou',
    pilotTip: '试玩：点伴随视频「−」一键坍缩为 1 行隐私微胶囊，点「📌」切换悬浮范围，或体验双模式复制',
  },
  {
    id: 'mindmap',
    indexLabel: '03',
    tabLabel: '03 Xmind 无框导图',
    railTitle: 'Xmind 无框共生导图',
    macUrl: 'wao.app / board / mindmap-v2',
    pilotTip: '试玩：点节点内侧「−」折叠分支并显示计数徽章，点外侧「+」实时生长新子主题',
  },
  {
    id: 'lookup-weread',
    indexLabel: '04',
    tabLabel: '04 短语下钻 · 微信读书',
    railTitle: '短语下钻与微信读书',
    macUrl: 'wao.app / lookup & weread',
    pilotTip: '试玩：点击短语中的「announcement」0ms 下钻释义，再点左上「← See announcement」一键退回',
  },
  {
    id: 'cross-device',
    indexLabel: '05',
    tabLabel: '05 多端无缝联动',
    railTitle: '多端无缝联动',
    macUrl: 'wao.app / sync / mac-and-ios',
    pilotTip: '试玩：在左侧 Mac 窗推送读书金句或 Orca Done 回执，观察右侧叠层 iPhone 200ms 内高亮同步',
  },
]

export const SHOWCASE_INITIAL_TODOS: ShowcaseTodoItem[] = [
  { id: 1, text: '核对云帆协作 Q4 发布回滚方案', source: '来自私聊 · 林舟', done: false },
  { id: 2, text: '审阅新版知识库无框导图配色细节', source: '来自群聊 · 云帆评审', done: true },
  { id: 3, text: '沉淀陈禾分享的 2 条 Q4 发布复盘纪要', source: '来自录音纪要', done: false },
]

export const SHOWCASE_INITIAL_MM_LEAVES: string[] = [
  '方案评审结论',
  '接口契约冻结',
  '灰度发布节奏',
]

export const SHOWCASE_EXTRA_MM_LEAVES: string[] = [
  '陈禾联调验收',
  '三主题对比巡检',
  'Q4 发布复盘归档',
]

export const GALLERY_DETAILS: BentoDetailItem[] = [
  {
    id: 'companion-video',
    indexLabel: '01',
    title: '伴随视频 1 行隐私微胶囊',
    category: '伴随多媒体',
    sliceMeta: 'FaceTime 级悬浮',
    tileBadge: '仅 WAO 内',
    footTag: 'macOS',
    inspectChips: ['顶栏置顶悬浮', '− 缩为 1 行隐私条', '藏画面不断流'],
    shortDesc: '默认仅 WAO 内显示，顶栏置顶瞬切悬浮，一键缩为 1 行隐私条不断流。',
    description:
      '双人私聊主动开启伴随摄像头或共享屏幕时，默认克制停留在 WAO 内；需要对照协作时点置顶，一键 − 收起画面仅留 1 行静音隐私条。',
    highlights: [
      '全程手动开启与静音状态清晰可见，告别切屏忘关摄像头的焦虑',
      '支持独立悬浮窗平滑拖拽与边缘吸附，贴合 macOS 多屏习惯',
    ],
  },
  {
    id: 'phrase-lookup',
    indexLabel: '02',
    title: '短语单词下钻与 0ms 回退',
    category: '阅读查词',
    sliceMeta: '10 层 0ms 回退栈',
    tileBadge: '全局浮窗',
    footTag: '10-Level',
    inspectChips: ['See announcement', '→ announcement', '← 0ms 回退'],
    shortDesc: '查词浮窗轻点短语单词即可深入释义，顶栏左侧零增高就地回退。',
    description:
      '划词查英文整句或短语时，无需重开输入框，轻点释义里的生词就能原地深入查询，支持 10 层 0ms 回退栈与生词本沉淀。',
    highlights: [
      'macOS 全局独立浮窗随叫随查，不打断当前文档或阅读焦点',
      '单词与短语查询记录自动归集到个人生词本，随时复盘',
    ],
  },
  {
    id: 'xmind-mindmap',
    indexLabel: '03',
    title: 'Xmind 级无框共生导图',
    category: '无框画板',
    sliceMeta: 'Tab / Enter 思维流',
    tileBadge: '⌘⇧C @2x',
    footTag: 'Canvas',
    inspectChips: ['三级无框彩虹线', '内侧 − / 外侧 +', '⌘⇧C @2x PNG'],
    shortDesc: '去掉笨重灰框，支持三级彩虹线、Tab/Enter 键盘流与内外分侧防误触。',
    description:
      '思维导图与流程图在统一画布共生，中文输入法零吞字，支持 Markdown 列表一键粘贴生图、四向磁吸连线与 ⌘⇧C 复制 @2x PNG。',
    highlights: [
      '折叠按钮 − 居内侧、新增按钮 + 居外侧，高频编辑零误触',
      '6 套低饱和语义配色自动适配浅色、暗黑与夜幕赛博三主题',
    ],
  },
  {
    id: 'voice-reading',
    indexLabel: '04',
    title: '录音纪要满屏通读 + ⌘⇧Y',
    category: '本机 AI 录音',
    sliceMeta: '微信输入法同步',
    tileBadge: '单滚动条',
    footTag: 'Local Sync',
    inspectChips: ['三视图切换', '⌘⇧Y 全局直达', '一键归档知识库'],
    shortDesc: '静默同步本机微信输入法录音笔，左栏去噪、右栏满屏单滚动条通读。',
    description:
      '无需导出音频或手工搬运，本机录音总结静默汇聚到 WAO 录音纪要；保留原版结构并支持就地改写，一键存入知识库。',
    highlights: [
      '全局快捷键 ⌘⇧Y 秒开最新一条录音纪要，复盘会议零阻力',
      '去除冗余元信息与嵌套滚动条，专注长文通读体验',
    ],
  },
  {
    id: 'dual-copy',
    indexLabel: '05',
    title: '飞书级双模式精准复制',
    category: '聊天效率',
    sliceMeta: '纯文本 ｜ MD 原文',
    tileBadge: '0 符号污染',
    footTag: 'Web + iOS',
    inspectChips: ['纯文本：去 ** ###', 'MD 原文：保代码块'],
    shortDesc: '聊天支持 Markdown 渲染，一键选择复制去符号纯文本或原文。',
    description:
      '转发 AI 总结到微信时选「纯文本」，自动剥离星号与井号即刻干净；粘进知识库选「Markdown 原文」，完整保留标题与代码块。',
    highlights: [
      'Web、macOS 与 iOS 保持统一渲染层次与高可读对比度',
      '一键切换复制格式，告别粘贴后逐行手删 Markdown 符号',
    ],
  },
  {
    id: 'morning-rhythm',
    indexLabel: '06',
    title: '晨间低侵入节奏轻胶囊',
    category: '日常节奏',
    sliceMeta: '12 秒静默退隐',
    tileBadge: '0 弹窗打扰',
    footTag: 'Calm OS',
    inspectChips: ['晨间今日轻胶囊', '19:30 轻暮区', '晚间柔和护眼'],
    shortDesc: '早间温和浮现今日待办轻胶囊，零抢焦、12 秒退隐为侧边暖色微点。',
    description:
      '不以刺眼红点制造焦虑，顺着一天的工作节律提供晨间温和整理、下班底线轻暮区与晚间深空光学柔和模式。',
    highlights: [
      '从不抢夺输入焦点，点击轻胶囊即可勾选或调整今日重点',
      '私聊顶栏保留「冥想 / 喝水 / 已就位」轻节奏协作，随时与伙伴同步状态',
    ],
  },
]

export const FAQ_ITEMS: FaqItem[] = [
  {
    id: 'what-is-wao',
    question: 'WAO 是什么？与传统工具有何不同？',
    answer:
      '面向个人与亲密小团队的 AI 原生 Life OS，把聊天、块文档、导图、录音纪要、待办、微信读书与 @数字分身融于同一上下文。',
  },
  {
    id: 'privacy-security',
    question: '个人数据与密钥如何安全隔离？',
    answer:
      '密钥库与 API Key 采用服务端 AES-256-GCM 静态加密存库，绝不回传明文；私密内容按权限隔离并内置离线草稿守护。',
  },
  {
    id: 'platforms',
    question: '支持哪些平台与多端协同？',
    answer:
      '支持 Web、macOS 桌面端（伴随视频浮窗、全局查词、⌘⇧Y 录音直达与 Orca 中继）及 iOS 原生端实时接力。',
  },
  {
    id: 'orca-ai-connect',
    question: '如何接入本机 Orca 与数字分身？',
    answer:
      '登录后在桌面中继对接本机 Orca 并观察 Codex / AGY 额度，对话中直接 @数字分身派单并收绿色 Done 回执。',
  },
  {
    id: 'themes-and-motion',
    question: '支持三主题预览与减少动态效果吗？',
    answer:
      '支持暗黑、浅色与夜幕赛博三主题实时切换（不改工作区偏好），自动遵循系统减少动态效果并在后台停帧省电。',
  },
]
