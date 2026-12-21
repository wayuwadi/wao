import { createPinia, setActivePinia } from 'pinia'
import { afterEach, expect, it, vi } from 'vitest'
import axios from 'axios'
import { http } from '@/api/http'
import { useSessionStore } from '@/stores/session'
import { connectDrawingWindow, serveDrawingWindow } from '@/components/drawings/drawingWindowBridge'
import { useDrawingWindow } from '@/stores/drawingWindow'
import { drawingWorkspace } from '@/utils/drawingWorkspace'
import { drawingViewport } from '@/utils/drawingViewport'

const account = { accountId: 'account', member: { id: 'm', name: '测试', initial: '测', role: '', color: '' }, identities: [], createdAt: '' }
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  sessionStorage.clear()
  localStorage.clear()
})

it('草图窗口只转发画板操作、保留乐观锁和冲突状态，不开放其他工作区能力', async () => {
  setActivePinia(createPinia())
  useSessionStore().accept(account)
  const token = crypto.randomUUID()
  const server = serveDrawingWindow(token, { drawing: 'file' }, vi.fn())
  const peer = connectDrawingWindow(token, vi.fn())
  const request = vi.spyOn(http, 'request').mockResolvedValueOnce({ data: { code: 0, data: { revision: 7 } } })
    .mockRejectedValueOnce(Object.assign(Error('版本冲突'), { status: 409 }))
  const api = axios.create({ adapter: peer.adapter })
  try {
    expect(await peer.context()).toEqual({ accountId: 'account', member: account.member, drawing: 'file' })
    const result = await api.get('/api/drawings/file', { params: { knownRevision: 7 } })
    expect(result.data.data.revision).toBe(7)
    expect(request).toHaveBeenCalledWith(expect.objectContaining({ params: { knownRevision: 7 } }))
    const scene = { sceneJson: '{}', revision: 7 }
    await expect(api.put('/api/drawings/file', scene)).rejects.toMatchObject({ status: 409 })
    expect(request).toHaveBeenLastCalledWith(expect.objectContaining({ method: 'put', data: scene }))
    for (const path of ['/api/auth/logout', '/api/drawings/../tasks', '/api/drawings/%2e%2e/tasks', '/api/trash', '/api/docs/other']) {
      await expect(api.get(path)).rejects.toThrow('无权访问')
    }
    expect(request).toHaveBeenCalledTimes(2)
  } finally { peer.close(); server.close() }
})

it('收回后使用独立窗口最新页签和视口，网页仍保留各窗口自己的状态', () => {
  const files = drawingWorkspace('a', 'm')
  files.write(['a'], 'a')
  const scope = JSON.stringify(['a', 'm', 'b'])
  const original = drawingViewport(scope)
  original.track({ scrollX: 10, scrollY: 20, zoom: { value: 1 } } as Parameters<typeof original.track>[0])
  original.flush()
  localStorage.setItem('wao:drawing-tabs:' + JSON.stringify(['a', 'm']), JSON.stringify({ ids: ['a', 'b'], active: 'b' }))
  localStorage.setItem('wao:drawing-viewport:' + scope, JSON.stringify({ scrollX: 50, scrollY: 70, zoom: { value: 2 } }))
  expect(files.read().active).toBe('a')
  expect(drawingViewport(scope).initial?.zoom.value).toBe(1)
  vi.stubGlobal('waoDesktop', {})
  expect(files.read()).toMatchObject({ ids: ['a', 'b'], active: 'b' })
  expect(drawingViewport(scope).initial).toEqual({ scrollX: 50, scrollY: 70, zoom: { value: 2 } })
  expect(drawingWorkspace('other', 'm').read().ids).toEqual([])
})

it('独立窗口阻止锁定时，保留当前会话以便重试保存', async () => {
  setActivePinia(createPinia())
  const session = useSessionStore()
  session.accept(account)
  vi.stubGlobal('waoDesktop', { drawingWindow: vi.fn() })
  vi.spyOn(http, 'post').mockRejectedValueOnce(Error('其他窗口有未保存的内容'))
  await expect(session.logout()).rejects.toThrow('未保存')
  expect(session.userId).toBe('m')
})

it('独立入口只加载草图，关闭前等待编辑器保存，失败后可用 ⌘W 重试', async () => {
  setActivePinia(createPinia())
  useSessionStore().accept(account)
  const token = crypto.randomUUID()
  const signal = vi.fn()
  const server = serveDrawingWindow(token, { drawing: 'selected', sidebar: false }, signal)
  const prepare = vi.fn().mockRejectedValueOnce(Error('版本冲突')).mockResolvedValue({})
  vi.doMock('@/views/DrawingsGalleryView.vue', () => ({ default: {
    props: ['detachedWindow', 'initialDrawingId'],
    setup(_: unknown, { expose }: { expose: (value: object) => void }) {
      expose({ prepareWindowMove: prepare })
    },
    template: '<div class="editor">{{ $route.query.drawing }} {{ detachedWindow }}</div>',
  } }))
  const adapter = http.defaults.adapter
  const title = document.title
  document.body.innerHTML = '<div id="app"></div>'
  try {
    const { mountDrawingWindow } = await import('@/components/drawings/drawingWindowEntry')
    await mountDrawingWindow(token, vi.fn())
    await vi.waitFor(() => expect(signal).toHaveBeenCalledWith('ready'))
    expect(document.querySelector('.editor')?.textContent).toBe('selected true')
    expect(document.querySelector('.tabbar')).toBeNull()
    window.dispatchEvent(new Event('wao-dock-drawings'))
    await vi.waitFor(() => expect(document.body.inert).toBe(false))
    expect(prepare).toHaveBeenCalledOnce()
    expect(signal).not.toHaveBeenCalledWith('dock')
    const close = new Event('wao-close-active-tab', { cancelable: true })
    window.dispatchEvent(close)
    expect(close.defaultPrevented).toBe(true)
    await vi.waitFor(() => expect(signal).toHaveBeenCalledWith('dock'))
    expect(prepare).toHaveBeenCalledTimes(2)
  } finally {
    window.dispatchEvent(new Event('pagehide'))
    server.close()
    http.defaults.adapter = adapter
    document.title = title
    document.body.inert = false
    document.body.innerHTML = ''
    vi.doUnmock('@/views/DrawingsGalleryView.vue')
  }
})

it('独立窗口保存失败时弹出逃生确认并允许保留本机草稿后安全收回，且透传修订同步事件', async () => {
  vi.resetModules()
  setActivePinia(createPinia())
  useSessionStore().accept(account)
  const token = crypto.randomUUID()
  const signal = vi.fn()
  const server = serveDrawingWindow(token, { drawing: 'selected', sidebar: false }, signal)
  const prepare = vi.fn().mockRejectedValue(Object.assign(Error('内容已修改，请刷新后重试'), { status: 409 }))
  let pendingDockProceed: (() => void) | undefined
  const openDockEscape = vi.fn((proceed: () => void) => {
    pendingDockProceed = proceed
    return true
  })
  const receivedRevisions: unknown[] = []
  const onRevisions = (event: Event) => {
    receivedRevisions.push((event as CustomEvent).detail)
  }
  window.addEventListener('wao-drawing-revisions', onRevisions)
  vi.doMock('@/views/DrawingsGalleryView.vue', () => ({ default: {
    props: ['detachedWindow', 'initialDrawingId'],
    setup(_: unknown, { expose }: { expose: (value: object) => void }) {
      expose({ prepareWindowMove: prepare, openDockEscape })
    },
    template: '<div class="editor">detached</div>',
  } }))
  const adapter = http.defaults.adapter
  const title = document.title
  document.body.innerHTML = '<div id="app"></div>'
  try {
    const { mountDrawingWindow } = await import('@/components/drawings/drawingWindowEntry')
    await mountDrawingWindow(token, vi.fn())
    await vi.waitFor(() => expect(signal).toHaveBeenCalledWith('ready'))

    // 1. 主窗口广播修订对齐事件，应桥接到独立窗口
    window.dispatchEvent(new CustomEvent('wao-drawing-revisions', {
      detail: { selected: { revision: 11, syncedFromRevision: 12 } },
    }))
    await vi.waitFor(() => expect(receivedRevisions.length).toBeGreaterThanOrEqual(2))
    expect(receivedRevisions[receivedRevisions.length - 1]).toEqual({ selected: { revision: 11, syncedFromRevision: 12 } })

    // 2. 点击收回且保存冲突时，先触发逃生弹窗，用户确认保留草稿后再发送 dock 信号收回窗口
    window.dispatchEvent(new Event('wao-dock-drawings'))
    await vi.waitFor(() => expect(openDockEscape).toHaveBeenCalledOnce())
    expect(document.body.inert).toBe(false)
    expect(signal).not.toHaveBeenCalledWith('dock')

    pendingDockProceed?.()
    await vi.waitFor(() => expect(signal).toHaveBeenCalledWith('dock'))
  } finally {
    window.removeEventListener('wao-drawing-revisions', onRevisions)
    window.dispatchEvent(new Event('pagehide'))
    server.close()
    http.defaults.adapter = adapter
    document.title = title
    document.body.inert = false
    document.body.innerHTML = ''
    vi.doUnmock('@/views/DrawingsGalleryView.vue')
    vi.resetModules()
  }
})

it('toggle 首次默认弹出画板墙悬浮窗，再次触发切换显隐并支持隐藏保活，移交冲突时唤起主窗提示', async () => {
  setActivePinia(createPinia())
  useSessionStore().accept(account)
  let openedToken = ''
  let openedContext: unknown
  const control = vi.fn(async (operation: string, token: string) => {
    if (operation === 'open') {
      openedToken = token
      const peer = connectDrawingWindow(token, vi.fn())
      openedContext = await peer.context()
      peer.signal('ready')
      peer.close()
    }
  })
  const focusWorkspace = vi.fn(async () => {})
  vi.stubGlobal('waoDesktop', { drawingWindow: control, focusWorkspace })

  const store = useDrawingWindow()
  // 主窗恰好有保存冲突阻断移交时，应主动唤起主窗避免静默无反应
  const unbindConflict = store.bind(async () => { throw Error('版本冲突，请先处理') })
  await store.toggle()
  expect(store.detached).toBe(false)
  expect(control).not.toHaveBeenCalled()
  expect(focusWorkspace).toHaveBeenCalledOnce()
  unbindConflict()

  // 主窗草图正常刷盘时，toggle 首次打开应以画板墙为默认落点（drawing 为 undefined）
  const unbindReady = store.bind(async () => ({ drawing: 'existing-file', sidebar: false }))
  await store.toggle()
  expect(store.detached).toBe(true)
  expect(control).toHaveBeenNthCalledWith(1, 'open', openedToken)
  expect(control).toHaveBeenNthCalledWith(2, 'show', openedToken)
  expect(openedContext).toMatchObject({ accountId: 'account', member: account.member, drawing: undefined })
  expect(focusWorkspace).toHaveBeenCalledOnce()

  // 已打开时再次 toggle 直接交给原生显隐切换，不重建窗口；hide 保持 detached 保活
  await store.toggle()
  expect(control).toHaveBeenNthCalledWith(3, 'toggle', openedToken)
  expect(store.detached).toBe(true)
  await store.hide()
  expect(control).toHaveBeenNthCalledWith(4, 'hide', openedToken)
  expect(store.detached).toBe(true)
  unbindReady()
})

it('独立窗口升级保护遇到冲突时静默落盘不阻断升级，打开收尾阶段收到 dock 信号立即补发收回', async () => {
  vi.resetModules()
  setActivePinia(createPinia())
  useSessionStore().accept(account)
  const { clearToasts, useToastHost } = await import('@/composables/toast')
  clearToasts()
  const token = crypto.randomUUID()
  const signal = vi.fn()
  const server = serveDrawingWindow(token, { drawing: 'selected', sidebar: false }, signal)
  const prepare = vi.fn().mockRejectedValue(Object.assign(Error('版本冲突'), { status: 409 }))
  const ensureAllLocalDrafts = vi.fn().mockResolvedValue(true)
  let registeredProtect: ((upgrade?: boolean) => Promise<boolean>) | undefined
  vi.doMock('@/views/DrawingsGalleryView.vue', () => ({ default: {
    props: ['detachedWindow', 'initialDrawingId'],
    setup(_: unknown, { expose }: { expose: (value: object) => void }) {
      expose({ prepareWindowMove: prepare, ensureAllLocalDrafts })
    },
    template: '<div class="editor">detached</div>',
  } }))
  const adapter = http.defaults.adapter
  const title = document.title
  document.body.innerHTML = '<div id="app"></div>'
  try {
    const { mountDrawingWindow } = await import('@/components/drawings/drawingWindowEntry')
    await mountDrawingWindow(token, save => { registeredProtect = save })
    await vi.waitFor(() => expect(signal).toHaveBeenCalledWith('ready'))

    // 升级保护（upgrade=true）遇到版本冲突时不弹报错 Toast，落盘后直接返回 true
    expect(await registeredProtect?.(true)).toBe(true)
    expect(ensureAllLocalDrafts).toHaveBeenCalledOnce()
    expect(useToastHost().items).toEqual([])
  } finally {
    window.dispatchEvent(new Event('pagehide'))
    server.close()
    http.defaults.adapter = adapter
    document.title = title
    document.body.inert = false
    document.body.innerHTML = ''
    vi.doUnmock('@/views/DrawingsGalleryView.vue')
    vi.resetModules()
  }

  // 打开收尾阶段（show 尚未完成）提前收到 dock 信号时，不丢弃，open 结束后立即关闭窗口
  setActivePinia(createPinia())
  useSessionStore().accept(account)
  const store = useDrawingWindow()
  let peer: ReturnType<typeof connectDrawingWindow> | undefined
  let releaseShow!: () => void
  const showDeferred = new Promise<void>(resolve => { releaseShow = resolve })
  const control = vi.fn(async (operation: string, currentToken: string) => {
    if (operation === 'open') peer = connectDrawingWindow(currentToken, vi.fn())
    if (operation === 'show') await showDeferred
  })
  vi.stubGlobal('waoDesktop', { drawingWindow: control })
  try {
    const opening = store.open('d1')
    await vi.waitFor(() => expect(peer).toBeDefined())
    peer!.signal('ready')
    peer!.signal('dock')
    releaseShow()
    await opening
    await vi.waitFor(() => expect(control).toHaveBeenCalledWith('close', expect.any(String)))
    expect(store.detached).toBe(false)
  } finally {
    peer?.close()
  }
})

it('支持指定单个画板以置顶悬浮模式打开，并在已打开独立窗时切换目标画板且保持冲突拦截', async () => {
  setActivePinia(createPinia())
  useSessionStore().accept(account)
  const receivedActions: unknown[] = []
  let openedContext: unknown
  let activePeer: ReturnType<typeof connectDrawingWindow> | undefined
  const control = vi.fn(async (operation: string, token: string) => {
    if (operation === 'open') {
      activePeer = connectDrawingWindow(token, (action) => receivedActions.push(action))
      openedContext = await activePeer.context()
      activePeer.signal('ready')
    }
  })
  const focusWorkspace = vi.fn(async () => {})
  vi.stubGlobal('waoDesktop', { drawingWindow: control, focusWorkspace })

  const store = useDrawingWindow()
  try {
    // 1. 存在未解决保存冲突时阻止悬浮打开，不产生双窗竞态
    const unbindConflict = store.bind(async () => {
      throw Error('版本冲突，请先处理')
    })
    await store.open('drawing-b', { floating: true, revealOnFailure: true })
    expect(store.detached).toBe(false)
    expect(control).not.toHaveBeenCalled()
    expect(focusWorkspace).toHaveBeenCalledOnce()
    unbindConflict()

    // 2. 正常情况下指定 drawing-b 以 floating: true 打开，直接定位到 drawing-b
    const unbindClean = store.bind(async () => ({ drawing: 'drawing-a', sidebar: false }))
    await store.open('drawing-b', { floating: true, revealOnFailure: true })
    expect(store.detached).toBe(true)
    expect(store.alwaysOnTop).toBe(true)
    expect(control).toHaveBeenNthCalledWith(1, 'open', expect.any(String), { floating: true })
    expect(control).toHaveBeenNthCalledWith(2, 'show', expect.any(String), { floating: true })
    expect(openedContext).toMatchObject({ drawing: 'drawing-b' })

    // 3. 独立窗口已打开时，再次右键对另一张画板 drawing-c 执行悬浮打开，应切换过去而非忽略
    await store.open('drawing-c', { floating: true })
    expect(control).toHaveBeenNthCalledWith(3, 'show', expect.any(String), { floating: true })
    await vi.waitFor(() =>
      expect(receivedActions).toContainEqual({ type: 'show', drawing: 'drawing-c' }),
    )
    unbindClean()
  } finally {
    activePeer?.close()
  }
})
