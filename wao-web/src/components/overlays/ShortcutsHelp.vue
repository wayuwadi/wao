<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import SettingsDialogShell from '@/components/ui/SettingsDialogShell.vue'
import WaoButton from '@/components/ui/WaoButton.vue'
import { useUiStore } from '@/stores/ui'
import { useShortcutSettingsStore } from '@/stores/shortcuts'
import {
  desktopHost,
  type DesktopCustomShortcutId,
  type DesktopCustomShortcutState,
} from '@/utils/desktopHost'
import {
  QUICK_OPEN_CHANGED_EVENT,
  buildQuickOpenItemStates,
  formatQuickOpenShortcutDisplay,
  readQuickOpenConfig,
  shortcutBindingId,
  type QuickOpenShortcutId,
  type QuickOpenShortcutItemState,
} from '@/utils/globalQuickShortcuts'
import { DEFAULT_SHORTCUT_SETTINGS } from '@/utils/shortcutConfig'

interface ShortcutComboGroup {
  tokens: string[]
  disabled?: boolean
}

interface ShortcutEntry {
  id: string
  label: string
  hint?: string
  combos: ShortcutComboGroup[]
  customized?: boolean
  modeTag?: '悬浮' | '主窗'
  keywords: string
}

interface ShortcutSection {
  id: string
  title: string
  icon: string
  items: ShortcutEntry[]
}

const IN_APP_SHORTCUTS_CHANGED_EVENT = 'wao-in-app-shortcuts-changed'

const router = useRouter()
const ui = useUiStore()
const store = useShortcutSettingsStore()

const searchInput = ref<HTMLInputElement | null>(null)
const scrollBodyRef = ref<HTMLElement | null>(null)
const scrollInnerRef = ref<HTMLElement | null>(null)
const hasTopFade = ref(false)
const hasBottomFade = ref(false)
let scrollResizeObserver: ResizeObserver | null = null
const query = ref('')
const activeCategory = ref<string>('all')
const onlyCustomized = ref(false)
const quickOpenItems = ref<QuickOpenShortcutItemState[]>([])
const desktopItems = ref<DesktopCustomShortcutState[]>([])
const isMac = typeof navigator === 'undefined' ? true : !/Windows/i.test(navigator.userAgent)

function modKey(): string {
  return isMac ? '⌘' : 'Ctrl'
}

function shiftKey(): string {
  return isMac ? '⇧' : 'Shift'
}

function altKey(): string {
  return isMac ? '⌥' : 'Alt'
}

function formatAcceleratorTokens(raw: string): string[] {
  const formatted = formatQuickOpenShortcutDisplay(raw, isMac)
  return formatted ? formatted.split(' ').filter(Boolean) : []
}

function refreshCustomShortcuts() {
  const host = desktopHost()
  try {
    quickOpenItems.value = host?.quickShortcuts
      ? host.quickShortcuts.read()
      : buildQuickOpenItemStates(readQuickOpenConfig())
  } catch {
    quickOpenItems.value = buildQuickOpenItemStates(readQuickOpenConfig())
  }
  try {
    desktopItems.value = host?.desktopShortcuts ? host.desktopShortcuts.read() : []
  } catch {
    desktopItems.value = []
  }
}

function updateScrollFade() {
  const el = scrollBodyRef.value
  if (!el) {
    hasTopFade.value = false
    hasBottomFade.value = false
    return
  }
  const maxScroll = el.scrollHeight - el.clientHeight
  hasTopFade.value = el.scrollTop > 2
  hasBottomFade.value = maxScroll > 2 && maxScroll - el.scrollTop > 2
}

function bindScrollObserver() {
  scrollResizeObserver?.disconnect()
  scrollResizeObserver = null
  const el = scrollBodyRef.value
  if (!el) return
  updateScrollFade()
  if (typeof ResizeObserver === 'undefined') return
  scrollResizeObserver = new ResizeObserver(() => {
    updateScrollFade()
  })
  scrollResizeObserver.observe(el)
  if (scrollInnerRef.value) {
    scrollResizeObserver.observe(scrollInnerRef.value)
  }
}

refreshCustomShortcuts()
void store.load()

function onKeydown(event: KeyboardEvent) {
  if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing) return
  event.preventDefault()
  ui.closeHelp()
}

onMounted(() => {
  window.addEventListener('keydown', onKeydown)
  window.addEventListener(QUICK_OPEN_CHANGED_EVENT, refreshCustomShortcuts)
  window.addEventListener(IN_APP_SHORTCUTS_CHANGED_EVENT, refreshCustomShortcuts)
  window.addEventListener('storage', refreshCustomShortcuts)
  void nextTick(() => {
    searchInput.value?.focus({ preventScroll: true })
    bindScrollObserver()
  })
})

onBeforeUnmount(() => {
  scrollResizeObserver?.disconnect()
  scrollResizeObserver = null
  window.removeEventListener('keydown', onKeydown)
  window.removeEventListener(QUICK_OPEN_CHANGED_EVENT, refreshCustomShortcuts)
  window.removeEventListener(IN_APP_SHORTCUTS_CHANGED_EVENT, refreshCustomShortcuts)
  window.removeEventListener('storage', refreshCustomShortcuts)
})

function findQuickItem(id: QuickOpenShortcutId): QuickOpenShortcutItemState | undefined {
  return quickOpenItems.value.find((item) => item.id === id)
}

function findQuickByMatcher(pattern: RegExp): QuickOpenShortcutItemState | undefined {
  return quickOpenItems.value.find(
    (item) => pattern.test(item.id) || pattern.test(item.label) || pattern.test(item.route),
  )
}

function findDesktopItem(id: DesktopCustomShortcutId): DesktopCustomShortcutState | undefined {
  return desktopItems.value.find((item) => item.id === id)
}

function isShortcutModified(current: string, defaultValue: string): boolean {
  return shortcutBindingId(current) !== shortcutBindingId(defaultValue)
}

function buildQuickCombo(
  id: QuickOpenShortcutId,
  fallbackDefault: string,
): {
  combos: ShortcutComboGroup[]
  customized: boolean
  modeTag?: '悬浮' | '主窗'
} {
  const item = findQuickItem(id)
  const shortcut = item ? item.shortcut : fallbackDefault
  const defaultShortcut = item ? item.defaultShortcut : fallbackDefault
  const tokens = formatAcceleratorTokens(shortcut)
  return {
    combos: tokens.length ? [{ tokens }] : [{ tokens: [], disabled: true }],
    customized: item ? isShortcutModified(shortcut, defaultShortcut) : false,
    modeTag: item ? (item.floating ? '悬浮' : '主窗') : undefined,
  }
}

function buildDesktopCombo(
  id: DesktopCustomShortcutId,
  fallbackDefault: string,
): {
  combos: ShortcutComboGroup[]
  customized: boolean
} {
  const item = findDesktopItem(id)
  const shortcut = item ? item.shortcut : fallbackDefault
  const defaultShortcut = item ? item.defaultShortcut : fallbackDefault
  const tokens = formatAcceleratorTokens(shortcut)
  return {
    combos: tokens.length ? [{ tokens }] : [{ tokens: [], disabled: true }],
    customized: item ? isShortcutModified(shortcut, defaultShortcut) : false,
  }
}

const sections = computed<ShortcutSection[]>(() => {
  const m = modKey()
  const s = shiftKey()
  const a = altKey()

  const homeDesktop = buildDesktopCombo('home', 'CommandOrControl+Shift+1')
  const readingDesktop = buildDesktopCombo('reading', 'CommandOrControl+Shift+2')
  const chatLatestDesktop = buildDesktopCombo('chat_latest', 'CommandOrControl+0')

  const quickTodo = buildQuickCombo('todo', 'CommandOrControl+Shift+T')
  const quickDrawing = buildQuickCombo('drawing', 'CommandOrControl+Shift+H')
  const quickChat = buildQuickCombo('toggle-chat', 'CommandOrControl+Shift+L')
  const quickNote = buildQuickCombo('note', 'CommandOrControl+Shift+J')
  const quickVault = buildQuickCombo('vault', 'CommandOrControl+Shift+M')
  const quickCalendar = buildQuickCombo('calendar', 'CommandOrControl+Shift+R')
  const quickLookup = buildQuickCombo('lookup', 'CommandOrControl+Shift+C')

  const windowNewTask = store.settings.window['new-task'] || DEFAULT_SHORTCUT_SETTINGS.window['new-task']
  const windowNewTaskCustom = isShortcutModified(
    windowNewTask,
    DEFAULT_SHORTCUT_SETTINGS.window['new-task'],
  )
  const windowNewNote = store.settings.window['new-note'] || DEFAULT_SHORTCUT_SETTINGS.window['new-note']
  const windowNewNoteCustom = isShortcutModified(
    windowNewNote,
    DEFAULT_SHORTCUT_SETTINGS.window['new-note'],
  )

  const bossQuick = findQuickByMatcher(/boss|weread/i)
  const bossShortcut = bossQuick ? bossQuick.shortcut : 'CommandOrControl+Shift+B'
  const bossCustom = bossQuick
    ? isShortcutModified(bossQuick.shortcut, bossQuick.defaultShortcut)
    : false
  const bossTokens = formatAcceleratorTokens(bossShortcut)

  const voiceQuick = findQuickByMatcher(/voice|record/i)
  const voiceShortcut = voiceQuick ? voiceQuick.shortcut : 'CommandOrControl+Shift+Y'
  const voiceCustom = voiceQuick
    ? isShortcutModified(voiceQuick.shortcut, voiceQuick.defaultShortcut)
    : false
  const voiceTokens = formatAcceleratorTokens(voiceShortcut)

  return [
    {
      id: 'global-hub',
      title: '全局中枢',
      icon: 'ri-compass-3-line',
      items: [
        {
          id: 'cmd-k',
          label: '全站超级中枢（跨模块搜索）',
          combos: [{ tokens: [m, 'K'] }],
          keywords: '搜索 全局搜索 超级中枢 search cmdk ⌘K Ctrl+K',
        },
        {
          id: 'cmd-k-gt',
          label: '快捷指令（主题 / 新建）',
          combos: [{ tokens: [m, 'K', '>'] }],
          keywords: '指令 命令 主题 自进化 新建 command palette >',
        },
        {
          id: 'cmd-slash',
          label: '打开 / 关闭快捷键速查卡',
          combos: [{ tokens: [m, '/'] }, { tokens: ['?'] }],
          keywords: '快捷键 帮助 速查卡 help shortcuts ⌘/ Ctrl+/ ?',
        },
        {
          id: 'orca-needs-you',
          label: 'Orca 待决定快捷直达',
          combos: [{ tokens: [m, s, '?'] }],
          keywords: 'orca 待决定 通知 拍板 桌面 ⌘⇧? Ctrl+Shift+?',
        },
        {
          id: 'go-nav',
          label: '快跳：首页 / 项目 / 知识库 / 文件 / 设置',
          combos: [{ tokens: ['G', 'H / P / K / F / S'] }],
          keywords: '跳转 导航 首页 项目 知识库 文件 设置 g h p k f s',
        },
        {
          id: 'desktop-home',
          label: '桌面全局回到 WAO 首页',
          combos: homeDesktop.combos,
          customized: homeDesktop.customized,
          keywords: '首页 桌面 全局 home ⌘⇧1',
        },
        {
          id: 'global-esc',
          label: '逐层关闭浮层、弹窗与抽屉',
          combos: [{ tokens: ['Esc'] }],
          keywords: '关闭 退出 浮层 弹窗 esc escape',
        },
      ],
    },
    {
      id: 'chat-branch',
      title: '聊天与分支',
      icon: 'ri-chat-3-line',
      items: [
        {
          id: 'chat-send',
          label: '发送消息 / 换行输入',
          combos: [{ tokens: ['Enter'] }, { tokens: [s, 'Enter'] }],
          keywords: '聊天 发送 换行 消息 enter shift',
        },
        {
          id: 'chat-branch-esc',
          label: '关闭分支回复抽屉',
          combos: [{ tokens: ['Esc'] }],
          keywords: '分支 回复 抽屉 关闭 thread branch esc',
        },
        {
          id: 'chat-latest',
          label: '聊天滚至最新消息（窗内）',
          combos: chatLatestDesktop.combos,
          customized: chatLatestDesktop.customized,
          keywords: '聊天 最新消息 滚动 底部 chat latest ⌘0',
        },
        {
          id: 'quick-chat',
          label: '全局快捷打开聊天',
          combos: quickChat.combos,
          customized: quickChat.customized,
          modeTag: quickChat.modeTag,
          keywords: '聊天 会话 悬浮 桌面 chat ⌘⇧L',
        },
      ],
    },
    {
      id: 'docs-board',
      title: '文档与画板',
      icon: 'ri-file-text-line',
      items: [
        {
          id: 'doc-slash',
          label: '文档斜杠菜单（插块 / 标题 / 代码）',
          combos: [{ tokens: ['/'] }],
          keywords: '文档 斜杠 菜单 知识库 插入块 slash /',
        },
        {
          id: 'doc-move-block',
          label: '块级内容上下移动',
          combos: [{ tokens: [a, '↑'] }, { tokens: [a, '↓'] }],
          keywords: '文档 块级 移动 排序 上移 下移 alt option',
        },
        {
          id: 'doc-code-find',
          label: '文档与代码块内搜索',
          combos: [{ tokens: [m, 'F'] }],
          keywords: '文档 代码块 搜索 查找 find ⌘F Ctrl+F',
        },
        {
          id: 'doc-save',
          label: '立即保存（拦截浏览器另存为）',
          combos: [{ tokens: [m, 'S'] }],
          keywords: '保存 自动保存 另存为 save ⌘S Ctrl+S',
        },
        {
          id: 'quick-drawing',
          label: '全局打开画板（草图）',
          combos: quickDrawing.combos,
          customized: quickDrawing.customized,
          modeTag: quickDrawing.modeTag,
          keywords: '画板 草图 白板 drawing whiteboard ⌘⇧H',
        },
        {
          id: 'quick-note',
          label: '快速新建小记',
          combos: [
            { tokens: formatAcceleratorTokens(windowNewNote) },
            ...quickNote.combos,
          ],
          customized: windowNewNoteCustom || quickNote.customized,
          modeTag: quickNote.modeTag,
          keywords: '小记 随手记 快速记录 窗口内 全局 note ⌥E ⌘⇧J',
        },
      ],
    },
    {
      id: 'todo-organize',
      title: '待办整理',
      icon: 'ri-checkbox-line',
      items: [
        {
          id: 'todo-nlp',
          label: '快添自然语言（日期 / 标签）',
          combos: [{ tokens: ['Enter'] }],
          keywords: '待办 快添 自然语言 nlp 日期 优先级 标签 todo',
        },
        {
          id: 'todo-batch',
          label: '批量多选任务行',
          combos: [{ tokens: ['Shift', 'Click'] }],
          keywords: '待办 批量 多选 任务 shift click',
        },
        {
          id: 'todo-esc',
          label: '退出多选或返回任务行',
          combos: [{ tokens: ['Esc'] }],
          keywords: '待办 退出 批量 取消 选择 esc',
        },
        {
          id: 'todo-undo',
          label: '完成 / 批量改期后 4 秒内撤回',
          combos: [{ tokens: [m, 'Z'] }],
          keywords: '待办 撤回 撤销 改期 4秒 undo ⌘Z Ctrl+Z',
        },
        {
          id: 'todo-nav',
          label: '移动任务行 / 空格勾选',
          combos: [{ tokens: ['↑', '↓'] }, { tokens: ['Space'] }],
          keywords: '待办 任务 列表 上下 空格 完成',
        },
        {
          id: 'quick-todo',
          label: '新建任务 / 全局待办',
          combos: [
            { tokens: formatAcceleratorTokens(windowNewTask) },
            ...quickTodo.combos,
          ],
          customized: windowNewTaskCustom || quickTodo.customized,
          modeTag: quickTodo.modeTag,
          keywords: '待办 新建任务 任务工作台 todo ⌥Q ⌘⇧T',
        },
      ],
    },
    {
      id: 'reading-voice',
      title: '阅读书房与录音',
      icon: 'ri-book-open-line',
      items: [
        {
          id: 'reading-open',
          label: '阅读书房全局直达',
          combos: readingDesktop.combos,
          customized: readingDesktop.customized,
          keywords: '阅读 书房 微信读书 reading weread ⌘⇧2',
        },
        {
          id: 'weread-boss',
          label: '微信读书阅读窗老板键（隐匿 / 恢复）',
          combos: bossTokens.length ? [{ tokens: bossTokens }] : [{ tokens: [], disabled: true }],
          customized: bossCustom,
          keywords: '老板键 微信读书 阅读窗 隐藏 书房 boss weread ⌘⇧B Ctrl+Shift+B',
        },
        {
          id: 'voice-recording',
          label: '录音纪要满屏通读直达',
          combos: voiceTokens.length ? [{ tokens: voiceTokens }] : [{ tokens: [], disabled: true }],
          customized: voiceCustom,
          keywords: '录音 录音笔 纪要 满屏通读 语音 voice recording ⌘⇧Y Ctrl+Shift+Y',
        },
        {
          id: 'quick-lookup',
          label: 'AI 查词与划词翻译入口',
          combos: quickLookup.combos,
          customized: quickLookup.customized,
          modeTag: quickLookup.modeTag,
          keywords: '查词 翻译 划词 生词本 lookup ⌘⇧C',
        },
      ],
    },
    {
      id: 'evolve-notify',
      title: '自进化与通知',
      icon: 'ri-sparkling-2-line',
      items: [
        {
          id: 'evolve-open',
          label: '打开自进化控制台（监控 / 急停）',
          combos: [{ tokens: [m, 'K', '>'] }, { tokens: ['自进化'] }],
          keywords: '自进化 auto evolve 急停 控制台 自主演进',
        },
        {
          id: 'theme-switch',
          label: '切换浅色 / 深色 / 夜幕赛博主题',
          combos: [{ tokens: [m, 'K', '>'] }, { tokens: ['主题'] }],
          keywords: '主题 浅色 深色 夜幕赛博 娃与娃time theme dark cyber',
        },
        {
          id: 'notify-orca',
          label: '打开通知与 Orca 待决中心',
          combos: [{ tokens: [m, s, '?'] }],
          keywords: '通知 动态 铃铛 orca 中心 待决定 ⌘⇧?',
        },
        {
          id: 'quick-calendar',
          label: '全局打开日程（日历）',
          combos: quickCalendar.combos,
          customized: quickCalendar.customized,
          modeTag: quickCalendar.modeTag,
          keywords: '日程 日历 排期 calendar ⌘⇧R',
        },
        {
          id: 'quick-vault',
          label: '全局打开密码本',
          combos: quickVault.combos,
          customized: quickVault.customized,
          modeTag: quickVault.modeTag,
          keywords: '密码 密码本 安全 vault ⌘⇧M',
        },
      ],
    },
  ]
})

const totalCustomizedCount = computed(() =>
  sections.value.reduce(
    (acc, sec) => acc + sec.items.filter((item) => item.customized).length,
    0,
  ),
)

const normalizedQuery = computed(() => query.value.trim().toLowerCase())

function itemMatches(section: ShortcutSection, item: ShortcutEntry, keyword: string): boolean {
  if (onlyCustomized.value && !item.customized) return false
  if (!keyword) return true
  const comboText = item.combos
    .flatMap((combo) => combo.tokens)
    .join(' ')
    .toLowerCase()
  const compactCombo = comboText.replace(/\s+/g, '')
  const haystack = `${section.title} ${item.label} ${item.hint ?? ''} ${item.keywords} ${comboText} ${compactCombo}`.toLowerCase()
  const parts = keyword.split(/\s+/).filter(Boolean)
  return parts.every((part) => haystack.includes(part))
}

const categoryOptions = computed(() => [
  { id: 'all', title: '全部' },
  ...sections.value.map((sec) => ({ id: sec.id, title: sec.title })),
])

const filteredSections = computed<ShortcutSection[]>(() => {
  const kw = normalizedQuery.value
  return sections.value
    .filter((sec) => activeCategory.value === 'all' || sec.id === activeCategory.value)
    .map((sec) => ({
      ...sec,
      items: sec.items.filter((item) => itemMatches(sec, item, kw)),
    }))
    .filter((sec) => sec.items.length > 0)
})

const totalVisibleItems = computed(() =>
  filteredSections.value.reduce((acc, sec) => acc + sec.items.length, 0),
)

const isSingleGroupResult = computed(() => filteredSections.value.length === 1)

watch(
  () => [normalizedQuery.value, activeCategory.value, onlyCustomized.value, filteredSections.value.length] as const,
  () => {
    void nextTick(() => {
      if (scrollBodyRef.value) {
        scrollBodyRef.value.scrollTop = 0
      }
      updateScrollFade()
    })
  },
)

function clearSearch() {
  query.value = ''
  activeCategory.value = 'all'
  onlyCustomized.value = false
  void nextTick(() => {
    searchInput.value?.focus({ preventScroll: true })
  })
}

function toggleOnlyCustomized() {
  onlyCustomized.value = !onlyCustomized.value
}

function openQuickShortcutSettings() {
  ui.closeHelp()
  void router.push({ path: '/settings', query: { tab: 'shortcuts' } })
}
</script>

<template>
  <SettingsDialogShell
    title="键盘快捷键"
    appearance="compact"
    width="980px"
    height="auto"
    @close="ui.closeHelp()"
  >
    <div class="shortcuts-shell" data-shortcuts-help-dialog data-testid="shortcuts-help-dialog">
      <!-- 顶部实时搜索与分类筛选 -->
      <div class="shortcuts-toolbar">
        <div class="shortcuts-toolbar-top">
          <div class="search-field">
            <i class="ri-search-line search-icon" aria-hidden="true"></i>
            <input
              ref="searchInput"
              v-model="query"
              type="search"
              autofocus
              class="search-input"
              placeholder="搜索快捷键或功能，如：录音、自进化、主题…"
              aria-label="搜索快捷键或功能"
              data-testid="shortcuts-search-input"
            />
            <button
              v-if="query"
              type="button"
              class="search-clear"
              aria-label="清空搜索"
              title="清空搜索"
              data-testid="shortcuts-search-clear"
              @click="clearSearch"
            >
              <i class="ri-close-circle-line" aria-hidden="true"></i>
            </button>
          </div>

          <div class="toolbar-meta">
            <span
              v-if="normalizedQuery || onlyCustomized || activeCategory !== 'all'"
              class="match-count wao-tabular"
              data-testid="shortcuts-match-count"
            >
              {{ totalVisibleItems }} 项
            </span>
            <WaoButton
              variant="secondary"
              size="small"
              class="custom-filter-btn"
              :class="{ 'is-active': onlyCustomized }"
              :aria-pressed="onlyCustomized"
              data-testid="shortcuts-filter-custom"
              @click="toggleOnlyCustomized"
            >
              {{ onlyCustomized ? '显示全部' : totalCustomizedCount > 0 ? `已自定义 (${totalCustomizedCount})` : '全部键位' }}
            </WaoButton>
          </div>
        </div>

        <div class="category-bar" role="group" aria-label="快捷键分类筛选" data-testid="shortcuts-category-filter">
          <button
            v-for="cat in categoryOptions"
            :key="cat.id"
            type="button"
            class="category-chip"
            :class="{ 'is-active': activeCategory === cat.id }"
            :aria-pressed="activeCategory === cat.id"
            :data-category-id="cat.id"
            @click="activeCategory = cat.id"
          >
            {{ cat.title }}
          </button>
        </div>
      </div>

      <!-- 6 大分组速查网格（底部 22px 留白 + 动态渐隐防键帽腰斩） -->
      <div
        class="shortcuts-scroll-wrap"
        :class="{ 'has-top-fade': hasTopFade, 'has-bottom-fade': hasBottomFade }"
        data-testid="shortcuts-scroll-wrap"
      >
        <div
          ref="scrollBodyRef"
          class="shortcuts-body"
          :class="{ 'is-single-result': isSingleGroupResult }"
          data-testid="shortcuts-scroll-body"
          @scroll.passive="updateScrollFade"
        >
          <div ref="scrollInnerRef" class="shortcuts-body-inner">
            <div
              v-if="filteredSections.length"
              class="groups-grid"
              :class="{ 'is-single': isSingleGroupResult }"
              data-testid="shortcuts-groups-grid"
            >
          <section
            v-for="sec in filteredSections"
            :key="sec.id"
            class="shortcut-group"
            :data-group-id="sec.id"
            data-testid="shortcut-group"
          >
            <header class="group-head">
              <span class="group-title">
                <i :class="sec.icon" aria-hidden="true"></i>
                <span>{{ sec.title }}</span>
              </span>
              <span class="group-count wao-tabular">{{ sec.items.length }}</span>
            </header>

            <ul class="group-list">
              <li
                v-for="item in sec.items"
                :key="item.id"
                class="shortcut-row"
                :class="{ 'is-custom': item.customized }"
                :data-shortcut-id="item.id"
              >
                <span class="shortcut-desc">
                  <span class="shortcut-label">{{ item.label }}</span>
                  <span v-if="item.customized" class="meta-pill is-custom" data-testid="shortcut-custom-badge">
                    已自定义
                  </span>
                  <span v-if="item.modeTag" class="meta-pill">
                    {{ item.modeTag }}
                  </span>
                </span>

                <span class="shortcut-keys">
                  <template v-for="(combo, cIdx) in item.combos" :key="cIdx">
                    <span v-if="cIdx > 0" class="combo-sep" aria-hidden="true">/</span>
                    <span v-if="combo.disabled" class="key-disabled">未启用</span>
                    <span v-else class="combo-cluster">
                      <kbd
                        v-for="(token, tIdx) in combo.tokens"
                        :key="tIdx"
                        class="keycap"
                        :class="{ 'is-custom': item.customized }"
                      >
                        {{ token }}
                      </kbd>
                    </span>
                  </template>
                </span>
              </li>
            </ul>
          </section>
        </div>

        <!-- 克制空态 -->
        <div v-else class="shortcuts-empty" role="status" data-testid="shortcuts-empty-state">
          <i class="ri-search-eye-line empty-icon" aria-hidden="true"></i>
          <p class="empty-title">
            {{
              onlyCustomized && !normalizedQuery
                ? '当前还没有已自定义的快捷键'
                : `未找到与「${query.trim()}」匹配的快捷键`
            }}
          </p>
          <p class="empty-sub">试试搜索功能名称或按键字符（如 ⌘K、Esc）</p>
          <WaoButton variant="secondary" size="small" data-testid="shortcuts-empty-clear" @click="clearSearch">
            清空筛选
          </WaoButton>
        </div>
          </div>
        </div>
      </div>
    </div>

    <template #footer>
      <div class="shortcuts-footer">
        <span class="foot-hint">
          按 <kbd class="keycap keycap-inline">Esc</kbd> 关闭
        </span>
        <div class="footer-actions">
          <WaoButton
            variant="secondary"
            size="small"
            data-testid="shortcuts-open-settings"
            @click="openQuickShortcutSettings"
          >
            自定义桌面快捷键
          </WaoButton>
          <WaoButton variant="secondary" size="small" @click="ui.closeHelp()">关闭</WaoButton>
        </div>
      </div>
    </template>
  </SettingsDialogShell>
</template>

<style scoped>
@media (min-width: 651px) {
  :global(.settings-dialog-shell:has([data-shortcuts-help-dialog])) {
    height: auto;
    min-height: 420px;
    max-height: min(760px, 84vh);
  }
}

.shortcuts-shell {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
  overflow: hidden;
  color: var(--wao-text);
}

.shortcuts-toolbar {
  flex-shrink: 0;
  z-index: 3;
  display: flex;
  flex-direction: column;
  gap: var(--wao-space-1);
  padding: 10px var(--wao-space-3);
  border-bottom: 1px solid var(--wao-divider);
  background: var(--wao-bg-card);
}

.shortcuts-toolbar-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--wao-space-1);
}

.category-bar {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
}

.category-chip {
  display: inline-flex;
  align-items: center;
  min-height: 26px;
  padding: 2px 10px;
  border: 1px solid transparent;
  border-radius: var(--wao-radius-pill);
  background: transparent;
  color: var(--wao-text-2);
  font: inherit;
  font-size: var(--wao-font-caption);
  line-height: 1.4;
  cursor: pointer;
  white-space: nowrap;
  transition: background-color 0.14s ease, border-color 0.14s ease, color 0.14s ease;
}

.category-chip:hover {
  background: var(--wao-bg-hover);
  color: var(--wao-text);
}

.category-chip.is-active {
  border-color: var(--wao-line-strong);
  background: var(--wao-bg-hover-2);
  color: var(--wao-text);
  font-weight: var(--wao-weight-heading);
}

.category-chip:focus-visible {
  outline: 2px solid var(--wao-primary);
  outline-offset: 1px;
}

.custom-filter-btn.is-active {
  border-color: var(--wao-line-strong);
  background: var(--wao-bg-hover-2);
  color: var(--wao-text);
  font-weight: var(--wao-weight-heading);
}

.search-field {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: var(--wao-space-1);
  min-height: 36px;
  padding: 0 10px;
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-sub);
  transition: border-color 0.15s ease, background-color 0.15s ease;
}

.search-field:focus-within {
  border-color: var(--wao-primary);
  background: var(--wao-bg-card);
}

.search-icon {
  flex: none;
  color: var(--wao-text-3);
  font-size: var(--wao-font-body);
}

.search-input {
  flex: 1;
  min-width: 0;
  border: 0;
  outline: none;
  background: transparent;
  color: var(--wao-text);
  font: inherit;
  font-size: var(--wao-font-body);
  line-height: 1.4;
}

.search-input::placeholder {
  color: var(--wao-text-3);
}

.search-input::-webkit-search-cancel-button {
  -webkit-appearance: none;
}

.search-clear {
  flex: none;
  display: inline-grid;
  place-items: center;
  width: 24px;
  height: 24px;
  padding: 0;
  border: 0;
  border-radius: var(--wao-radius-control);
  background: transparent;
  color: var(--wao-text-3);
  font-size: var(--wao-font-body);
  cursor: pointer;
}

.search-clear:hover {
  background: var(--wao-bg-hover);
  color: var(--wao-text);
}

.search-clear:focus-visible {
  outline: 2px solid var(--wao-primary);
  outline-offset: 1px;
}

.toolbar-meta {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.match-count {
  padding: 2px 8px;
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-pill);
  background: var(--wao-bg-sub);
  color: var(--wao-text-2);
  font-size: var(--wao-font-caption);
  font-weight: var(--wao-weight-heading);
  white-space: nowrap;
}

.shortcuts-scroll-wrap {
  position: relative;
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
}

.shortcuts-scroll-wrap::before,
.shortcuts-scroll-wrap::after {
  content: '';
  position: absolute;
  left: 0;
  right: 0;
  height: 20px;
  pointer-events: none;
  z-index: 2;
  opacity: 0;
  transition: opacity 0.16s ease;
}

.shortcuts-scroll-wrap::before {
  top: 0;
  background: linear-gradient(to bottom, var(--wao-bg-card) 0%, transparent 100%);
}

.shortcuts-scroll-wrap::after {
  bottom: 0;
  background: linear-gradient(to top, var(--wao-bg-card) 0%, var(--wao-bg-card) 24%, transparent 100%);
}

.shortcuts-scroll-wrap.has-top-fade::before,
.shortcuts-scroll-wrap.has-bottom-fade::after {
  opacity: 1;
}

.shortcuts-body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  overscroll-behavior: contain;
  padding: 10px var(--wao-space-3) 22px;
}

.shortcuts-body.is-single-result {
  padding-top: 16px;
}

.shortcuts-body-inner {
  min-width: 0;
}

.groups-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 10px;
}

.groups-grid.is-single {
  grid-template-columns: 1fr;
  max-width: 720px;
  width: 100%;
  margin: 0 auto;
}

.groups-grid.is-single .shortcut-row {
  padding: 7px 8px;
  border-radius: var(--wao-radius-control-inner);
  transition: background-color 0.14s ease;
}

.groups-grid.is-single .shortcut-row:hover {
  background: var(--wao-bg-hover);
}

.shortcut-group {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 10px 10px;
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-card);
  background: var(--wao-bg-sub);
  min-width: 0;
}

.group-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--wao-space-1);
  padding-bottom: 5px;
  border-bottom: 1px solid var(--wao-divider);
}

.group-title {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  color: var(--wao-text);
  font-size: var(--wao-font-help);
  font-weight: var(--wao-weight-heading);
  line-height: 1.4;
}

.group-title i {
  color: var(--wao-text-2);
  font-size: var(--wao-font-body);
}

.group-count {
  color: var(--wao-text-2);
  font-size: var(--wao-font-caption);
}

.group-list {
  margin: 0;
  padding: 0;
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.shortcut-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  padding: 3px 0;
  border-bottom: 1px solid var(--wao-divider-2);
  min-width: 0;
}

.shortcut-row:last-child {
  border-bottom: 0;
  padding-bottom: 0;
}

.shortcut-desc {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 5px;
  font-size: var(--wao-font-help);
  color: var(--wao-text-2);
  line-height: 1.45;
}

.shortcut-label {
  min-width: 0;
  overflow-wrap: anywhere;
}

.meta-pill {
  flex: none;
  display: inline-flex;
  align-items: center;
  padding: 1px 6px;
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-pill);
  background: var(--wao-bg-card);
  color: var(--wao-text-2);
  font-size: var(--wao-font-caption);
  line-height: 1.3;
  white-space: nowrap;
}

.meta-pill.is-custom {
  border-color: var(--wao-primary-line);
  background: var(--wao-bg-card);
  color: var(--wao-primary-text);
  font-weight: var(--wao-weight-heading);
}

.shortcut-keys {
  flex: none;
  display: inline-flex;
  align-items: center;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: 4px;
  max-width: 52%;
}

.combo-cluster {
  display: inline-flex;
  align-items: center;
  gap: 3px;
}

.combo-sep {
  color: var(--wao-text-weak);
  font-size: var(--wao-font-caption);
  font-weight: 400;
  padding: 0 2px;
  user-select: none;
}

.key-disabled {
  color: var(--wao-text-2);
  font-size: var(--wao-font-caption);
}

kbd.keycap {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 24px;
  min-height: 22px;
  padding: 1px 6px;
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-checkbox);
  background: var(--wao-bg-card);
  color: var(--wao-text);
  font-family: var(--wao-font-mono);
  font-variant-numeric: tabular-nums;
  font-size: var(--wao-font-caption);
  font-weight: var(--wao-weight-heading);
  line-height: 1.25;
  white-space: nowrap;
}

kbd.keycap.is-custom {
  border-color: var(--wao-primary-line);
  background: var(--wao-bg-card);
  color: var(--wao-primary-text);
}

kbd.keycap-inline {
  min-width: 20px;
  min-height: 20px;
  margin: 0 2px;
  padding: 0 5px;
}

.shortcuts-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: var(--wao-space-1);
  padding: var(--wao-space-4) var(--wao-space-2);
  text-align: center;
}

.empty-icon {
  font-size: var(--wao-font-title);
  color: var(--wao-text-3);
}

.empty-title {
  margin: 0;
  color: var(--wao-text);
  font-size: var(--wao-font-body);
  font-weight: var(--wao-weight-heading);
}

.empty-sub {
  margin: 0 0 4px;
  color: var(--wao-text-2);
  font-size: var(--wao-font-caption);
  line-height: 1.5;
}

.shortcuts-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: var(--wao-space-1);
  width: 100%;
}

.foot-hint {
  display: inline-flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 2px;
  font-size: var(--wao-font-caption);
  color: var(--wao-text-2);
}

.footer-actions {
  display: inline-flex;
  align-items: center;
  gap: var(--wao-space-1);
}

@media (max-width: 960px) {
  .groups-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

@media (max-width: 720px) {
  .shortcuts-toolbar {
    padding: 10px var(--wao-space-2);
  }
  .shortcuts-toolbar-top {
    flex-wrap: wrap;
  }
  .shortcuts-body {
    padding: 12px var(--wao-space-2) 22px;
  }
  .groups-grid {
    grid-template-columns: 1fr;
  }
  .shortcut-keys {
    max-width: 100%;
  }
}

@media (max-width: 520px) {
  .shortcut-row {
    flex-direction: column;
    align-items: flex-start;
    gap: 6px;
  }
  .shortcut-keys {
    justify-content: flex-start;
  }
  .shortcuts-footer {
    justify-content: flex-end;
  }
  .foot-hint {
    display: none;
  }
}

@media (prefers-reduced-motion: reduce) {
  .search-field {
    transition: none;
  }
}
</style>
