import { onBeforeUnmount, onMounted, watch } from 'vue'
import { flushActiveEditors } from '@/utils/editorFlushRegistry'
import { provideContentTabClose } from './contentTabClose'
import { useRouter } from 'vue-router'
import { useUiStore } from '@/stores/ui'
import { useTabsStore } from '@/stores/tabs'
import { useSessionStore } from '@/stores/session'
import { useShortcutSettingsStore } from '@/stores/shortcuts'
import {
  SHORTCUT_ACTIONS,
  shortcutMatches,
  type ConfigurableShortcutAction,
} from '@/utils/shortcutConfig'

/** 「g 前缀」跳转表：先按 g，再按对应键跳转到模块。 */
const GO_ROUTES: Record<string, string> = {
  h: '/',
  p: '/projects',
  k: '/knowledge',
  f: '/files',
  a: '/automation',
  v: '/vault',
  s: '/settings',
}

/** 快捷键分组，供帮助浮层展示（label 与实现保持一致）。 */
export const SHORTCUT_GROUPS: { title: string; items: [keys: string, desc: string][] }[] = [
  {
    title: '固定快捷键',
    items: [
      ['⌘/Ctrl K', '打开 / 关闭搜索'],
      ['⌘/Ctrl S', '拦截浏览器另存为'],
      ['/', '打开搜索'],
      ['Shift N', '新建清单'],
      ['?', '显示 / 隐藏快捷键'],
      ['Esc', '逐层关闭浮层'],
    ],
  },
  {
    title: '任务列表（焦点在任务行）',
    items: [['↑ / ↓', '选择上一项 / 下一项'], ['Home / End', '选择首项 / 末项'], ['Enter', '编辑所选任务'], ['空格', '完成任务或批量选择'], ['⌘/Ctrl Enter', '完成所选任务'], ['Shift F10', '打开任务菜单'], ['Esc', '从详情返回任务行']],
  },
  {
    title: '页签',
    items: [['⌘/Ctrl W', '关闭当前页签']],
  },
  {
    title: '跳转（先按 G）',
    items: [
      ['G H', '首页'],
      ['G P', '项目'],
      ['G K', '知识库'],
      ['G F', '文件与图床'],
      ['G A', '自动化'],
      ['G V', '密码库'],
      ['G S', '设置'],
    ],
  },
]

function isEditable(el: EventTarget | null): boolean {
  const n = el as HTMLElement | null
  if (!n) return false
  return n.tagName === 'INPUT' || n.tagName === 'TEXTAREA' || n.isContentEditable
}

/**
 * 全局快捷键。挂在 AppLayout：
 * - ⌘/Ctrl+S 阻止浏览器打开「另存为」，正文仍沿用各编辑器自身的自动保存；
 * - ⌘/Ctrl+W 关闭当前页签（而非浏览器标签，尽力 preventDefault）；
 * - 可配置的组合键动作、单键 Shift+N / / / ?，以及 G 前缀跳转；
 * - 输入框内、弹窗 / 搜索开启时不触发单键动作，避免误伤打字。
 */
export function useShortcuts() {
  const router = useRouter()
  const ui = useUiStore()
  const tabs = useTabsStore()
  const session = useSessionStore()
  const shortcutSettings = useShortcutSettingsStore()

  let goPending = false
  let goTimer: ReturnType<typeof setTimeout> | null = null

  const closeContentTab = provideContentTabClose()
  // WebKit 不一定会把点击过的按钮设为 activeElement，鼠标和键盘都要跟踪。
  let selected: HTMLElement | null = null
  function selectScope(event: Event) {
    if (!(event.target instanceof Element)) return
    const scope = event.target.closest<HTMLElement>('[data-wao-page], [data-wao-frame]')
    if (scope) selected = scope
  }
  watch(router.currentRoute, () => { selected = null })

  function closeActiveTab(event?: Event) {
    const scope = selected?.isConnected ? selected : null
    if (scope?.hasAttribute('data-wao-frame')) return
    const floatingKey = scope?.classList.contains('floating') ? scope.dataset.waoPage : undefined
    // 原生窗口同步读取取消状态，不能等保存或路由守卫完成。
    if (closeContentTab(floatingKey ?? tabs.activeKey) || floatingKey) {
      event?.preventDefault()
      return
    }
    const next = tabs.close(tabs.activeKey)
    if (!next) return
    // Mac 主窗口收到取消信号后保留窗口；首页没有可关闭的页签。
    event?.preventDefault()
    void router.push(next.path)
  }

  function runConfiguredAction(action: ConfigurableShortcutAction) {
    if (action === 'new-task') ui.openModal('task')
    else if (action === 'new-note') ui.openModal('note')
  }

  function onKey(e: KeyboardEvent) {
    // 刚由系统级全局热键触发后的短窗口内忽略同修饰键 WebView keydown，防双触发闪烁。
    if (
      (e.metaKey || e.ctrlKey || e.altKey) &&
      typeof window !== 'undefined' &&
      typeof window.__WAO_LAST_GLOBAL_SHORTCUT_AT__ === 'number' &&
      Date.now() - window.__WAO_LAST_GLOBAL_SHORTCUT_AT__ < 250
    ) {
      return
    }
    // WAO 的编辑内容各自自动保存；只拦截浏览器「另存为」，不额外触发重复写入。
    // 这条必须早于输入框判断，确保光标在 Tiptap、textarea 或 input 内时同样生效。
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
      e.preventDefault()
      flushActiveEditors()
      return
    }
    // ⌘/Ctrl+W：关闭当前页签，替代关闭浏览器标签页。
    if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'w') {
      if (e.defaultPrevented || e.isComposing) return
      e.preventDefault()
      if (!e.repeat) closeActiveTab()
      return
    }
    if (!ui.modal && !ui.searchOpen && !ui.helpOpen) {
      const configured = SHORTCUT_ACTIONS.find((item) =>
        shortcutMatches(e, shortcutSettings.settings.window[item.id]),
      )
      if (configured) {
        e.preventDefault()
        runConfiguredAction(configured.id)
        return
      }
    }
    // ? 帮助：即使在其它浮层上也可切换（但不在输入框中）。
    if (e.key === '?' && !isEditable(e.target)) {
      e.preventDefault()
      ui.toggleHelp()
      return
    }
    // 其余单键动作：避开修饰键、输入框与已开启的浮层。
    if (e.metaKey || e.ctrlKey || e.altKey) return
    if (isEditable(e.target)) return
    if (ui.modal || ui.searchOpen || ui.helpOpen) return

    if (goPending) {
      goPending = false
      if (goTimer) clearTimeout(goTimer)
      const path = GO_ROUTES[e.key.toLowerCase()]
      if (path) {
        e.preventDefault()
        router.push(path)
      }
      return
    }

    switch (e.key) {
      case 'g':
      case 'G':
        goPending = true
        goTimer = setTimeout(() => (goPending = false), 900)
        break
      case 'N':
        e.preventDefault()
        ui.openModal('project')
        break
      case '/':
        e.preventDefault()
        ui.openSearch()
        break
      default:
        break
    }
  }

  onMounted(() => {
    window.addEventListener('pointerdown', selectScope, true)
    window.addEventListener('focusin', selectScope, true)
    window.addEventListener('keydown', onKey)
  })
  onMounted(() => window.addEventListener('wao-close-active-tab', closeActiveTab))
  onMounted(() => void shortcutSettings.load())
  const stopMemberWatch = watch(
    () => session.userId,
    () => void shortcutSettings.load(true),
  )
  onBeforeUnmount(() => {
    window.removeEventListener('pointerdown', selectScope, true)
    window.removeEventListener('focusin', selectScope, true)
    window.removeEventListener('keydown', onKey)
    window.removeEventListener('wao-close-active-tab', closeActiveTab)
    stopMemberWatch()
  })
}
