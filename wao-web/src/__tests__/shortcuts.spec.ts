import { defineComponent } from 'vue'
import { mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import { SHORTCUT_GROUPS, useShortcuts } from '@/composables/shortcuts'
import { useUiStore } from '@/stores/ui'
import { useTabsStore } from '@/stores/tabs'
import { moduleTab } from '@/config/nav'

const ShortcutHost = defineComponent({
  setup() {
    useShortcuts()
  },
  template: '<main><textarea aria-label="正文"></textarea></main>',
})

async function mountHost() {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/:pathMatch(.*)*', component: { template: '<div />' } }],
  })
  router.push('/')
  await router.isReady()
  return mount(ShortcutHost, {
    attachTo: document.body,
    global: { plugins: [router] },
  })
}

describe('全局快捷键', () => {
  beforeEach(() => {
    localStorage.clear()
    setActivePinia(createPinia())
  })

  it('Mac 主窗口仅在页签已关闭时拦截原生关闭，选中首页时保留其他页签', async () => {
    const wrapper = await mountHost()
    const tabs = useTabsStore()
    tabs.open(moduleTab('todo'))
    tabs.open(moduleTab('notes'))
    const close = () => window.dispatchEvent(new Event('wao-close-active-tab', { cancelable: true }))
    expect(close()).toBe(false)
    expect(tabs.activeKey).toBe('todo')
    tabs.activate('home')
    expect(close()).toBe(true)
    expect(tabs.tabs.map(tab => tab.key)).toEqual(['home', 'todo'])
    wrapper.unmount()
  })

  it.each([
    ['Windows / Linux', { ctrlKey: true }],
    ['macOS', { metaKey: true }],
  ])('%s 的保存组合键不会触发浏览器另存为', async (_platform, modifier) => {
    const wrapper = await mountHost()
    const event = new KeyboardEvent('keydown', {
      key: 's',
      bubbles: true,
      cancelable: true,
      ...modifier,
    })

    wrapper.find('textarea').element.dispatchEvent(event)

    expect(event.defaultPrevented).toBe(true)
    wrapper.unmount()
  })

  it('普通输入 s 不受影响', async () => {
    const wrapper = await mountHost()
    const event = new KeyboardEvent('keydown', {
      key: 's',
      bubbles: true,
      cancelable: true,
    })

    wrapper.find('textarea').element.dispatchEvent(event)

    expect(event.defaultPrevented).toBe(false)
    wrapper.unmount()
  })

  it('默认组合键打开任务和小记，旧聊天快捷键不再触发', async () => {
    const wrapper = await mountHost()
    const ui = useUiStore()

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'q', altKey: true, cancelable: true }))
    expect(ui.modal).toBe('task')
    ui.closeModal()

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'e', altKey: true, cancelable: true }))
    expect(ui.modal).toBe('note')
    ui.closeModal()

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', altKey: true, cancelable: true }))
    expect(ui.chatOpen).toBe(false)
    wrapper.unmount()
  })

  it('快捷键帮助列表移除 ⌘/Ctrl J 与 AI 助手项，且 J 快捷键不再打开 AI 助手', async () => {
    const wrapper = await mountHost()
    const ui = useUiStore()
    for (const init of [
      { key: 'J', metaKey: true, shiftKey: true, cancelable: true },
      { key: 'j', metaKey: true, cancelable: true },
      { key: 'J', ctrlKey: true, shiftKey: true, cancelable: true },
      { key: 'j', ctrlKey: true, cancelable: true },
    ]) {
      const event = new KeyboardEvent('keydown', init)
      window.dispatchEvent(event)
      expect(ui.assistantOpen).toBe(false)
      expect(event.defaultPrevented).toBe(false)
    }
    const fixedItems = SHORTCUT_GROUPS[0]!.items
    expect(fixedItems.some(([keys, desc]) => keys.includes('J') || desc.includes('AI 助手'))).toBe(false)
    expect(fixedItems.some(([keys]) => keys === '⌘/Ctrl K')).toBe(true)
    wrapper.unmount()
  })

  it('系统级全局热键刚触发后的短窗口内抑制 WebView 修饰键 keydown，防止双触发', async () => {
    const wrapper = await mountHost()
    const ui = useUiStore()
    window.__WAO_LAST_GLOBAL_SHORTCUT_AT__ = Date.now()
    try {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'q', altKey: true, cancelable: true }))
      expect(ui.modal).toBeNull()

      // 超过防抖窗口后恢复正常触发
      window.__WAO_LAST_GLOBAL_SHORTCUT_AT__ = Date.now() - 400
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'q', altKey: true, cancelable: true }))
      expect(ui.modal).toBe('task')
    } finally {
      delete window.__WAO_LAST_GLOBAL_SHORTCUT_AT__
      wrapper.unmount()
    }
  })
})
