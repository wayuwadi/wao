import KnowledgeQuickLinks from '@/components/knowledge/KnowledgeQuickLinks.vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, onBeforeUnmount, ref, watch } from 'vue'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia } from 'pinia'
import { createMemoryHistory, createRouter, RouterView, useRoute, useRouter } from 'vue-router'
import TabWorkspace from '@/components/tabs/TabWorkspace.vue'
import SideNav from '@/components/nav/SideNav.vue'
import { useTabsStore } from '@/stores/tabs'
import { useSessionStore } from '@/stores/session'
import { useDrawingWindow } from '@/stores/drawingWindow'
import { connectDrawingWindow } from '@/components/drawings/drawingWindowBridge'
import { useFloatingTabsStore } from '@/stores/floatingTabs'
import { tabFromRoute } from '@/config/nav'
import tabWindowSource from '@/components/tabs/TabWindow.vue?raw'

it('普通页签独立于页面内容铺满可用宽度，草图叠层沿列布局伸展', () => {
  expect(tabWindowSource).toMatch(
    /\.tab-page-window:not\(\.floating\)\s*\{[^}]*flex:\s*1;[^}]*width:\s*100%/,
  )
  expect(tabWindowSource).toMatch(
    /\.window-content:has\([^)]*\.drawings-page[^)]*\)\s*\{[^}]*display:\s*flex;[^}]*flex-direction:\s*column/,
  )
})

let wrapper: VueWrapper
const Page = defineComponent({
  setup() {
    const route = useRoute()
    const router = useRouter()
    const draft = ref('')
    const removeGuard = router.beforeEach(() => draft.value !== 'guarded')
    onBeforeUnmount(removeGuard)
    return { route, draft, filter: () => router.replace({ query: { filter: 'done' } }) }
  },
  template:
    '<article><b>{{ route.params.id || "home" }}</b><input v-model="draft" /><span>{{ route.query.filter }}</span><button class="filter" @click="filter">筛选</button></article>',
})
async function setup() {
  const pinia = createPinia()
  const tabs = useTabsStore(pinia)
  const session = useSessionStore(pinia)
  const windows = useFloatingTabsStore(pinia)
  const Shell = defineComponent({
    components: { TabWorkspace, SideNav, KnowledgeQuickLinks },
    setup() {
      const route = useRoute()
      watch(
        () => route.fullPath,
        () => {
          const tab = tabFromRoute(route)
          if (tab) tabs.open(tab)
        },
        { immediate: true },
      )
    },
    template: `<SideNav /><KnowledgeQuickLinks :shortcuts="[{ id: 'drawings', label: '草图', icon: 'ri-artboard-line' }]" /><main><TabWorkspace /></main>`,
  })
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      {
        path: '/',
        component: Shell,
        children: [
          { path: '', component: Page, meta: { module: 'home', tabKind: 'module' } },
          { path: 'kb/:id', name: 'kb', component: Page, meta: { tabKind: 'kb' } },
          { path: 'drawings', name: 'drawings', component: Page, meta: { module: 'drawings', tabKind: 'module' } },
          { path: 'communication', component: Page, meta: { module: 'communication', tabKind: 'module' } },
          { path: 'projects/:id', name: 'project', component: Page, meta: { tabKind: 'project' } },
        ],
      },
    ],
  })
  await router.push('/projects/one?filter=initial')
  wrapper = mount(RouterView, { attachTo: document.body, global: { plugins: [pinia, router] } })
  await flushPromises()
  return { router, tabs, windows, session }
}
async function floatFromMenu(label: string, keyboard = false) {
  const button = wrapper.get(`[aria-label="${label}"]`)
  if (keyboard) await button.trigger('keydown', { key: 'F10', shiftKey: true })
  else await button.trigger('contextmenu')
  await flushPromises()
  const action = document.querySelector<HTMLButtonElement>('[role="menuitem"][aria-label="设为悬浮"]')
  expect(action).toBeTruthy()
  action!.click()
  await flushPromises()
}
describe('悬浮页面工作区', () => {
  beforeEach(() => localStorage.clear())
  afterEach(() => {
    vi.unstubAllGlobals()
    wrapper?.unmount()
    document.body.innerHTML = ''
  })
  it('右键交接当前画板，重复点击复用窗口，收回后恢复主窗口', async () => {
    const { router, session, windows } = await setup()
    session.accept({ accountId: 'a', member: { id: 'm', name: '测试', initial: '测', color: '', role: '' }, identities: [], createdAt: '' })
    const drawings = useDrawingWindow()
    const save = vi.fn(async () => ({ drawing: 'current', sidebar: false }))
    drawings.bind(save)
    let peer: ReturnType<typeof connectDrawingWindow> | undefined
    const control = vi.fn(async (operation: string, token: string) => {
      if (operation === 'open') peer = connectDrawingWindow(token, vi.fn())
    })
    vi.stubGlobal('waoDesktop', { drawingWindow: control })
    await router.push('/drawings?drawing=old')
    await flushPromises()
    const tab = wrapper.get('[aria-label="草图"]')
    const original = wrapper.get('article input').element
    try {
      await floatFromMenu('草图')
      expect(save).toHaveBeenCalledOnce()
      expect(await peer!.context()).toMatchObject({ drawing: 'current', accountId: 'a', sidebar: false })
      expect(original.isConnected).toBe(true)
      peer!.signal('ready')
      await vi.waitFor(() => expect(drawings.detached).toBe(true))
      expect(windows.keys).toEqual([])
      expect(original.isConnected).toBe(false)
      expect(router.currentRoute.value.path).toBe('/')
      await tab.trigger('click')
      expect(control.mock.calls.map(call => call[0])).toEqual(['open', 'show', 'show'])
      expect(new Set(control.mock.calls.map(call => call[1])).size).toBe(1)
      peer!.signal('dock')
      await vi.waitFor(() => expect(drawings.detached).toBe(false))
      expect(control.mock.calls[3]?.[0]).toBe('close')
      await tab.trigger('click')
      await flushPromises()
      expect(router.currentRoute.value.fullPath).toBe('/drawings')
    } finally { peer?.close() }
  })

  it('草图保存失败留在原处，原生启动失败保留应用内悬浮及重试入口', async () => {
    const { router, session, windows } = await setup()
    session.accept({ accountId: 'a', member: { id: 'm', name: '测试', initial: '测', color: '', role: '' }, identities: [], createdAt: '' })
    const control = vi.fn().mockRejectedValue(new Error('启动失败'))
    vi.stubGlobal('waoDesktop', { drawingWindow: control })
    await router.push('/drawings')
    await flushPromises()
    const draft = wrapper.get('article input')
    await draft.setValue('尚未保存')
    const unbind = useDrawingWindow().bind(async () => { throw Error('保存失败') })
    const menu = () => floatFromMenu('草图')
    await menu()
    expect(control).not.toHaveBeenCalled()
    expect(windows.keys).toEqual([])
    expect(draft.element.isConnected).toBe(true)
    unbind()
    await menu()
    expect(windows.keys).toEqual(['drawings'])
    expect(document.querySelector('.floating input')).toBe(draft.element)
    expect(document.querySelector('.window-title')?.textContent).toContain('在独立窗口打开')
    expect((draft.element as HTMLInputElement).value).toBe('尚未保存')
  })

  it('浏览器中的草图保留应用内悬浮，不显示原生窗口按钮', async () => {
    const { router, windows } = await setup()
    await router.push('/drawings')
    await flushPromises()
    await floatFromMenu('草图')
    expect(windows.keys).toEqual(['drawings'])
    expect(document.querySelector('.window-title')?.textContent).not.toContain('在独立窗口打开')
  })

  it('消息悬浮窗从标题栏拖出可打开当前会话，失败时保留窗口和草稿供重试', async () => {
    const openCommunication = vi.fn().mockRejectedValueOnce(new Error('窗口不可用')).mockResolvedValueOnce(undefined)
    vi.stubGlobal('waoDesktop', { openCommunication })
    const { router, windows } = await setup()
    await router.push('/communication')
    await flushPromises()
    windows.float('communication')
    await flushPromises()
    const panel = document.querySelector<HTMLElement>('[aria-label="消息悬浮窗口"]')!
    const title = panel.querySelector<HTMLElement>('.window-title')!
    const input = panel.querySelector('input')!
    input.value = '草稿'
    panel.querySelector('article')!.dataset.activeRoom = 'room-visible'
    title.setPointerCapture = vi.fn()
    title.hasPointerCapture = () => false
    function pointer(type: string, x: number) {
      title.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 1, clientX: x, clientY: 100 }))
    }
    for (const [end, x] of [['pointerup', 200], ['pointercancel', -10], ['pointerup', -10]] as const) {
      pointer('pointerdown', 100)
      pointer('pointermove', x)
      pointer(end, x)
      await flushPromises()
    }
    expect(openCommunication.mock.calls).toEqual([['room-visible']])
    expect(panel.textContent).toContain('独立窗口打开失败')
    expect(input.value).toBe('草稿')
    panel.querySelector<HTMLButtonElement>('.window-title button')!.click()
    await flushPromises()
    expect(openCommunication).toHaveBeenCalledTimes(2)
    expect(windows.keys).toEqual([])
    expect(input.isConnected).toBe(true)
  })
  it('切回普通页签时后台画板仍挂载，但不再参与工作区高度计算', async () => {
    const { router } = await setup()
    await router.push('/drawings')
    await flushPromises()
    const board = wrapper.get('.tab-page-window.tab-visible').element
    await router.push('/projects/one')
    await flushPromises()
    expect(board.isConnected).toBe(true)
    expect(board.classList.contains('tab-visible')).toBe(false)
    expect(wrapper.findAll('.tab-page-window.tab-visible')).toHaveLength(1)
  })
  it('知识库切换页面保留实例，关闭页签才释放', async () => {
    const { router, tabs } = await setup()
    await router.push('/kb/one?filter=initial')
    await flushPromises()
    const input = wrapper.get('article input')
    await input.setValue('知识库未完成输入')
    const original = input.element
    await router.push('/')
    await flushPromises()
    expect(document.body.contains(original)).toBe(true)
    await router.push('/kb/one?filter=initial')
    await flushPromises()
    expect(wrapper.findAll('article input').some((item) => item.element === original)).toBe(true)
    expect((original as HTMLInputElement).value).toBe('知识库未完成输入')
    await router.push('/')
    tabs.close('kb:one')
    await flushPromises()
    expect(document.body.contains(original)).toBe(false)
  })
  it('草图切换其他页签时保留实例，关闭草图页签才释放', async () => {
    const { router, tabs } = await setup()
    await router.push('/drawings'); await flushPromises()
    const original = wrapper.get('article input').element
    await router.push('/'); await flushPromises()
    expect(document.body.contains(original)).toBe(true)
    await router.push('/drawings'); await flushPromises()
    expect(wrapper.findAll('article input').some(item => item.element === original)).toBe(true)
    await router.push('/'); tabs.close('drawings'); await flushPromises()
    expect(document.body.contains(original)).toBe(false)
  })
  it('切换成员时释放缓存的草图实例', async () => {
    const { router, session } = await setup()
    const signIn = (id: string) => session.accept({ accountId: `account-${id}`, member: { id, name: id, initial: id, color: '#64748b', role: '' }, identities: [], createdAt: '2026-01-01' })
    signIn('a'); await router.push('/drawings'); await flushPromises()
    const original = wrapper.get('article input').element
    await wrapper.get('article input').setValue('a 的草稿')
    signIn('b'); await flushPromises()
    expect(document.body.contains(original)).toBe(false)
    expect((wrapper.get('article input').element as HTMLInputElement).value).toBe('')
  })
  it('消息页签切走保留实例，关闭页签或切换账号时释放', async () => {
    const { router, tabs, session } = await setup()
    const signIn = (id: string) => session.accept({ accountId: `account-${id}`, member: { id, name: id, initial: id, color: '#64748b', role: '' }, identities: [], createdAt: '2026-01-01' })
    signIn('a')
    await router.push('/communication')
    await flushPromises()
    const input = wrapper.get('article input')
    await input.setValue('消息草稿')
    const original = input.element
    await router.push('/')
    await flushPromises()
    expect(document.body.contains(original)).toBe(true)
    await router.push('/communication')
    await flushPromises()
    expect(wrapper.findAll('article input').some((item) => item.element === original)).toBe(true)
    expect((original as HTMLInputElement).value).toBe('消息草稿')
    signIn('b')
    await flushPromises()
    expect(document.body.contains(original)).toBe(false)
    expect((wrapper.get('article input').element as HTMLInputElement).value).toBe('')
    await router.push('/')
    tabs.close('communication')
    await flushPromises()
    expect(wrapper.findAll('article').some((item) => item.text().includes('communication'))).toBe(false)
  })
  it('悬浮页保留本页离开确认，同时不阻止底层页面导航', async () => {
    const { router, windows } = await setup()
    await wrapper.get('article input').setValue('guarded')
    await router.push('/')
    expect(router.currentRoute.value.path).toBe('/projects/one')
    windows.float('proj:one')
    await flushPromises()
    expect(router.currentRoute.value.path).toBe('/')
    const panel = document.querySelector('.floating')!
    ;(panel.querySelector('.filter') as HTMLButtonElement).click()
    await flushPromises()
    expect(panel.querySelector('article span')?.textContent).toBe('initial')
    await router.push('/projects/two')
    expect(router.currentRoute.value.path).toBe('/projects/two')
  })
  it('悬浮、切换底层、修改筛选、收回均保留原输入和页面实例', async () => {
    const { router, windows } = await setup()
    const input = wrapper.get('article input')
    await input.setValue('不能丢失的草稿')
    const original = input.element
    windows.float('proj:one')
    await flushPromises()
    expect(router.currentRoute.value.path).toBe('/')
    const panel = document.querySelector('.floating')!
    expect(panel.querySelector('input')).toBe(original)
    await router.push('/projects/two')
    await flushPromises()
    expect(panel.querySelector('b')?.textContent).toBe('one')
    ;(panel.querySelector('.filter') as HTMLButtonElement).click()
    await flushPromises()
    expect(panel.textContent).toContain('done')
    expect(router.currentRoute.value.path).toBe('/projects/two')
    ;(panel.querySelector('.window-title button') as HTMLButtonElement).click()
    await flushPromises()
    expect(router.currentRoute.value.fullPath).toBe('/projects/one?filter=done')
    expect(document.querySelector('.floating')).toBeNull()
    expect(wrapper.get('article input').element).toBe(original)
    expect((original as HTMLInputElement).value).toBe('不能丢失的草稿')
  })
  it('首次从侧栏悬浮消息和草图无需切走当前页面，点击已悬浮项将其置前', async () => {
    const { router, tabs, windows } = await setup()
    const original = router.currentRoute.value.fullPath
    await floatFromMenu('消息')
    await floatFromMenu('草图', true)
    expect(windows.keys).toEqual(['communication', 'drawings'])
    expect(document.querySelectorAll('.floating')).toHaveLength(2)
    expect(tabs.activeKey).toBe('proj:one')
    await wrapper.get('[aria-label="消息"]').trigger('click')
    expect(windows.front).toBe('communication')
    expect(router.currentRoute.value.fullPath).toBe(original)
    tabs.close('communication')
    await flushPromises()
    expect(windows.keys).toEqual(['drawings'])
    expect(document.querySelectorAll('.floating')).toHaveLength(1)
  })
  it('右键消息优先独立打开可见会话，原生打开失败时回退到悬浮窗', async () => {
    const openCommunication = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(Error('打开失败'))
    vi.stubGlobal('waoDesktop', { openCommunication })
    const { router, windows } = await setup()
    await router.push('/communication?room=old')
    await flushPromises()
    const current = wrapper.get('article')
    current.element.setAttribute('data-active-room', 'current')
    await floatFromMenu('消息')
    expect(openCommunication).toHaveBeenCalledWith('current')
    expect(windows.keys).toEqual([])
    await floatFromMenu('消息')
    expect(windows.keys).toEqual(['communication'])
    expect(document.querySelector('.floating article')).toBe(current.element)
  })
})

describe('TabPage 页面渲染错误边界', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    wrapper?.unmount()
    document.body.innerHTML = ''
  })

  it('路由视图 render 期抛出异常时显示可重试错误态，重试和切路由均可恢复', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    const shouldCrash = ref(true)
    const CrashPage = defineComponent({
      render() {
        if (shouldCrash.value) throw new TypeError("Cannot read properties of null (reading 'trim')")
        return '已恢复渲染'
      },
    })
    const pinia = createPinia()
    const tabs = useTabsStore(pinia)
    const Shell = defineComponent({
      components: { TabWorkspace },
      setup() {
        const route = useRoute()
        watch(
          () => route.fullPath,
          () => {
            const tab = tabFromRoute(route)
            if (tab) tabs.open(tab)
          },
          { immediate: true },
        )
      },
      template: '<main><TabWorkspace /></main>',
    })
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        {
          path: '/',
          component: Shell,
          children: [
            { path: '', component: Page, meta: { module: 'home', tabKind: 'module' } },
            { path: 'vault', component: CrashPage, meta: { module: 'vault', tabKind: 'module' } },
          ],
        },
      ],
    })
    await router.push('/vault')
    wrapper = mount(RouterView, { attachTo: document.body, global: { plugins: [pinia, router] } })
    await flushPromises()

    expect(wrapper.get('[role="alert"]').text()).toContain('页面加载异常')
    expect(wrapper.get('[role="alert"]').text()).toContain('重试加载')
    expect(consoleError).toHaveBeenCalled()

    // 修复后点击「重试加载」恢复渲染
    shouldCrash.value = false
    await wrapper.get('[role="alert"] button').trigger('click')
    await flushPromises()
    expect(wrapper.find('[role="alert"]').exists()).toBe(false)
    expect(wrapper.text()).toContain('已恢复渲染')

    // 再次崩溃后切到其他路由自动恢复正常页
    shouldCrash.value = true
    await router.push('/')
    await flushPromises()
    await router.push('/vault')
    await flushPromises()
    expect(wrapper.get('[role="alert"]').text()).toContain('页面加载异常')
    await router.push('/')
    await flushPromises()
    expect(wrapper.find('[role="alert"]').exists()).toBe(false)
    expect(wrapper.text()).toContain('home')
  })

  it('普通点击事件处理器抛错不会卸载健康页面或丢失用户草稿', async () => {
    const errorHandler = vi.fn<(...args: unknown[]) => void>()
    const EventErrorPage = defineComponent({
      setup() {
        const draft = ref('未保存草稿')
        const boom = () => {
          throw new Error('click failure')
        }
        return { draft, boom }
      },
      template: '<div><input v-model="draft" /><button class="boom" @click="boom">触发</button></div>',
    })
    const pinia = createPinia()
    const tabs = useTabsStore(pinia)
    const Shell = defineComponent({
      components: { TabWorkspace },
      setup() {
        const route = useRoute()
        watch(
          () => route.fullPath,
          () => {
            const tab = tabFromRoute(route)
            if (tab) tabs.open(tab)
          },
          { immediate: true },
        )
      },
      template: '<main><TabWorkspace /></main>',
    })
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        {
          path: '/',
          component: Shell,
          children: [{ path: '', component: EventErrorPage, meta: { module: 'home', tabKind: 'module' } }],
        },
      ],
    })
    await router.push('/')
    wrapper = mount(RouterView, {
      attachTo: document.body,
      global: { plugins: [pinia, router], config: { errorHandler } },
    })
    await flushPromises()

    await wrapper.get('button.boom').trigger('click')
    await flushPromises()

    expect(errorHandler).toHaveBeenCalledOnce()
    expect(wrapper.find('[role="alert"]').exists()).toBe(false)
    expect((wrapper.get('input').element as HTMLInputElement).value).toBe('未保存草稿')
  })
})
