import { expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import DrawingCanvas from '@/components/drawings/DrawingCanvas.vue'
import type { ReactElement } from 'react'
import { ref } from 'vue'
import { pageVisibleKey } from '@/composables/pageVisibility'
import type { DrawingTidyCanvas } from '@/utils/drawingTidyClient'
const { render, calculate } = vi.hoisted(() => ({ render: vi.fn(), calculate: vi.fn() }))
vi.mock('@excalidraw/excalidraw', () => ({
  CaptureUpdateAction: { NEVER: 'NEVER', IMMEDIATELY: 'IMMEDIATELY' },
  Excalidraw: () => null,
  FONT_FAMILY: { Excalifont: 5, Nunito: 6 },
  newElementWith: (_element: unknown, update: unknown) => update,
  serializeAsJSON: vi.fn((elements: unknown[], appState: unknown, files: unknown) =>
    JSON.stringify({ elements, appState, files })),
}))
vi.mock('react-dom/client', () => ({ createRoot: () => ({ render, unmount: vi.fn() }) }))
vi.mock('@/utils/drawingTidyClient', () => ({ calculateDrawingTidy: calculate }))

it('空白文字聚焦即标记插入点，输入后交回系统光标，删空或撤销后恢复', () => {
  const wrapper = mount(DrawingCanvas, {
    props: { sceneJson: '{}', sceneKey: 'caret', name: '测试画布', snapMode: 'objects' },
  })
  const editor = document.createElement('div')
  editor.className = 'excalidraw-wysiwyg'
  editor.append(document.createElement('br'))
  wrapper.get('.drawing-host').element.append(editor)
  const empty = () => editor.hasAttribute('data-wao-empty')
  editor.dispatchEvent(new FocusEvent('focusin', { bubbles: true }))
  expect(empty()).toBe(true)
  expect(editor.textContent).toBe('')
  editor.prepend('中文\n')
  editor.dispatchEvent(new InputEvent('input', { bubbles: true, isComposing: true }))
  expect(empty()).toBe(false)
  editor.firstChild!.remove()
  editor.dispatchEvent(new Event('select'))
  expect(empty()).toBe(true)
  expect(wrapper.emitted('change')).toBeUndefined()
  wrapper.unmount()
})

it('预览不写入画布，过期结果被拒绝，应用时只生成一笔撤销记录', async () => {
  const wrapper = mount(DrawingCanvas, {
    props: { sceneJson: '{}', sceneKey: 'tidy', name: '测试画布', snapMode: 'objects' },
  })
  const { props } = render.mock.lastCall![0] as ReactElement<{
    excalidrawAPI: (api: object) => void
    onChange: (elements: unknown[], state: unknown, files: unknown) => void
  }>
  const initial = { id: 'shape', x: 12, version: 1, versionNonce: 2 }
  const state = { objectsSnapModeEnabled: true, selectedElementIds: { shape: true } }
  let elements = [initial]
  const updateScene = vi.fn()
  props.excalidrawAPI({
    getAppState: () => state, getFiles: () => ({}),
    getSceneElementsIncludingDeleted: () => elements, updateScene,
  })
  props.onChange(elements, state, {})
  const canvas = wrapper.emitted('ready')?.[0]?.[0] as DrawingTidyCanvas
  const signal = new AbortController().signal
  const changed = { ...initial, x: 0 }
  calculate.mockResolvedValue({ changed: [changed], moved: 1, routed: 0, skipped: 0 })
  const stale = await canvas.prepare({ mode: 'layout', scope: 'selection' }, signal)
  expect(updateScene).not.toHaveBeenCalled()
  elements = [{ ...initial, version: 2 }]
  expect(() => stale.apply()).toThrow('草图已发生变化')
  expect(updateScene).not.toHaveBeenCalled()
  const fresh = await canvas.prepare({ mode: 'light', scope: 'selection' }, signal)
  fresh.apply()
  expect(updateScene).toHaveBeenCalledExactlyOnceWith({ elements: [changed], captureUpdate: 'IMMEDIATELY' })
  wrapper.unmount()
})

it.each(['metaKey', 'ctrlKey'])('选择工具将 %s＋左键交给原有的多选逻辑', (modifier) => {
  const wrapper = mount(DrawingCanvas, {
    props: { sceneJson: '{}', sceneKey: 'test', name: '测试画布', snapMode: 'objects' },
  })
  const { props } = render.mock.lastCall![0] as ReactElement<{
    excalidrawAPI: (api: { getAppState: () => { activeTool: { type: string } } }) => void
  }>
  const activeTool = { type: 'selection' }
  props.excalidrawAPI({ getAppState: () => ({ activeTool }) })
  const canvas = document.createElement('canvas')
  canvas.className = 'excalidraw__canvas interactive'
  wrapper.element.append(canvas)

  function dispatch(type: string, options: PointerEventInit) {
    const event = new PointerEvent(type, { pointerId: 1, pointerType: 'mouse', bubbles: true, ...options })
    canvas.dispatchEvent(event)
    return event
  }

  const down = dispatch('pointerdown', { [modifier]: true })
  expect(down.shiftKey).toBe(true)
  expect(down.metaKey || down.ctrlKey).toBe(false)
  expect(dispatch('pointerup', {}).shiftKey).toBe(true)
  expect(dispatch('pointerdown', {}).shiftKey).toBe(false)

  activeTool.type = 'rectangle'
  const draw = dispatch('pointerdown', { [modifier]: true })
  expect(draw.shiftKey).toBe(false)
  expect(draw.metaKey || draw.ctrlKey).toBe(true)
  wrapper.unmount()
})

it.each(['ctrlKey', 'metaKey'] as const)('画布把 %s 的全选、撤销、重做各交给当前编辑器一次', async (modifier) => {
  const wrapper = mount(DrawingCanvas, {
    props: { sceneJson: '{}', sceneKey: 'shortcuts', name: '测试画布', snapMode: 'off' },
  })
  const canvas = document.createElement('div')
  canvas.className = 'excalidraw'
  wrapper.get('.drawing-host').element.append(canvas)
  const platformKey = modifier === 'ctrlKey' ? 'metaKey' : 'ctrlKey'
  const actions: string[] = []
  canvas.addEventListener('keydown', event => {
    if (!event[platformKey]) return
    event.preventDefault()
    actions.push(event.key === 'a' ? 'selectAll' : event.shiftKey ? 'redo' : 'undo')
  })
  const press = (key: string, options: KeyboardEventInit = {}) =>
    wrapper.get('.excalidraw').trigger('keydown', { key, [modifier]: true, ...options })
  await press('a')
  await press('z')
  await press('Z', { shiftKey: true })
  await press('a', { isComposing: true })
  await press('a', { shiftKey: true })
  await press('z', { altKey: true })
  await press('k')
  expect(actions).toEqual(['selectAll', 'undo', 'redo'])
  expect(wrapper.emitted('change')).toBeUndefined()
  wrapper.unmount()
})

it('桌面快捷键跟随画布焦点，画布文字独立全选，输入框和后台页签不接管', async () => {
  const visible = ref(true)
  const focus = vi.fn()
  vi.stubGlobal('waoDrawingFocus', focus)
  const wrapper = mount(DrawingCanvas, {
    attachTo: document.body,
    props: { sceneJson: '{}', sceneKey: 'focus', name: '内嵌画板', snapMode: 'off' },
    global: { provide: { [pageVisibleKey as symbol]: visible } },
  })
  try {
    wrapper.element.setAttribute('role', 'dialog')
    const canvas = document.createElement('div')
    canvas.className = 'excalidraw'
    canvas.tabIndex = 0
    const surface = document.createElement('canvas')
    surface.className = 'excalidraw__canvas interactive'
    const input = document.createElement('input')
    const editor = document.createElement('div')
    editor.tabIndex = 0
    editor.className = 'excalidraw-wysiwyg'
    editor.setAttribute('contenteditable', 'true')
    const select = vi.fn()
    Object.assign(editor, { select })
    canvas.append(surface, input, editor)
    wrapper.get('.drawing-host').element.append(canvas)
    const press = async (key: string) => {
      const focused = wrapper.get(':focus')
      const listener = vi.fn()
      focused.element.addEventListener('keydown', listener, { once: true })
      await focused.trigger('keydown', { key, ctrlKey: true })
      return listener.mock.calls[0]?.[0] as KeyboardEvent | undefined
    }
    surface.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerType: 'touch' }))
    expect(document.activeElement).toBe(canvas)
    expect(focus).toHaveBeenLastCalledWith(true)
    input.focus()
    expect(focus).toHaveBeenLastCalledWith(false)
    expect(await press('a')).toMatchObject({ defaultPrevented: false, metaKey: false })
    editor.focus()
    expect(focus).toHaveBeenLastCalledWith(true)
    expect(await press('a')).toBeUndefined()
    expect(select).toHaveBeenCalledOnce()
    expect(await press('z')).toMatchObject({ defaultPrevented: false, metaKey: false })
    canvas.focus()
    await wrapper.setProps({ inactive: true })
    expect(focus).toHaveBeenLastCalledWith(false)
    expect((await press('a'))?.metaKey).toBe(false)
    visible.value = false
    await wrapper.setProps({ inactive: false })
    expect((await press('z'))?.metaKey).toBe(false)
  } finally {
    wrapper.unmount()
    vi.unstubAllGlobals()
  }
})

it('画布拦截 Ctrl/Cmd+S，卸载后恢复浏览器快捷键', () => {
  const wrapper = mount(DrawingCanvas, {
    props: { sceneJson: '{}', sceneKey: 'test', name: '测试画布', snapMode: 'objects' },
  })
  for (const modifier of ['ctrlKey', 'metaKey']) {
    const event = new KeyboardEvent('keydown', { key: 's', [modifier]: true, cancelable: true })
    window.dispatchEvent(event)
    expect(event.defaultPrevented).toBe(true)
  }
  const normal = new KeyboardEvent('keydown', { key: 's', cancelable: true })
  expect(wrapper.emitted('save')).toHaveLength(2)
  window.dispatchEvent(normal)
  expect(normal.defaultPrevented).toBe(false)
  wrapper.unmount()
  const after = new KeyboardEvent('keydown', { key: 's', ctrlKey: true, cancelable: true })
  window.dispatchEvent(after)
  expect(after.defaultPrevented).toBe(false)
})

it('初始化归一化仅报告就绪，后续真实编辑才触发保存', async () => {
  const wrapper = mount(DrawingCanvas, {
    props: { sceneJson: '{"elements":[{"id":"shape"}]}', sceneKey: 'one', name: '测试画布', snapMode: 'off' },
  })
  const element = render.mock.calls[render.mock.calls.length - 1]![0] as ReactElement<{
    onChange: (elements: unknown[], state: unknown, files: unknown) => void
    excalidrawAPI: (api: object) => void
  }>
  element.props.excalidrawAPI({})
  await new Promise<void>((resolve) => window.requestAnimationFrame(() => resolve()))
  const normalized = [{ id: 'shape', version: 1, isDeleted: false }]
  element.props.onChange(normalized, { viewBackgroundColor: '#ffffff' }, {})
  expect(wrapper.emitted('ready')).toHaveLength(1)
  expect(wrapper.emitted('change')).toBeUndefined()
  element.props.onChange(
    normalized,
    { viewBackgroundColor: '#ffffff', selectedElementIds: { shape: true } },
    {},
  )
  expect(wrapper.emitted('change')).toBeUndefined()
  element.props.onChange(
    [{ ...normalized[0], version: 2, x: 120 }],
    { viewBackgroundColor: '#ffffff' },
    {},
  )
  expect(wrapper.emitted('change')).toHaveLength(1)
  wrapper.unmount()
})

it('隐藏页签不抢占当前页面的保存快捷键', () => {
  const visible = ref(false)
  const wrapper = mount(DrawingCanvas, {
    props: { sceneJson: '{}', sceneKey: 'hidden', name: '后台草图', snapMode: 'objects' },
    global: { provide: { [pageVisibleKey as symbol]: visible } },
  })
  const event = new KeyboardEvent('keydown', { key: 's', ctrlKey: true, cancelable: true })
  window.dispatchEvent(event)
  expect(event.defaultPrevented).toBe(false)
  expect(wrapper.emitted('save')).toBeUndefined()
  wrapper.unmount()
})

it('吸附偏好优先于文件网格设置，切换时不修改草图或撤销栈', async () => {
  const wrapper = mount(DrawingCanvas, {
    props: {
      sceneJson: '{"appState":{"gridModeEnabled":true,"shouldCacheIgnoreZoom":true}}',
      sceneKey: 'legacy',
      name: '旧草图',
      snapMode: 'objects',
    },
  })
  const { props } = render.mock.lastCall![0] as ReactElement<{
    initialData: { appState: Record<string, boolean> }
    onChange: (elements: unknown[], state: Record<string, boolean>, files: object) => void
    excalidrawAPI: (api: { updateScene: ReturnType<typeof vi.fn> }) => void
  }>
  const updateScene = vi.fn()
  props.excalidrawAPI({ updateScene })
  expect(props.initialData.appState).toEqual({ objectsSnapModeEnabled: true, gridModeEnabled: false, shouldCacheIgnoreZoom: false })
  props.onChange([], props.initialData.appState, {})

  await wrapper.setProps({ snapMode: 'grid' })
  expect(updateScene).toHaveBeenCalledWith({
    appState: { objectsSnapModeEnabled: false, gridModeEnabled: true },
    captureUpdate: 'NEVER',
  })
  props.onChange([], { gridModeEnabled: true, objectsSnapModeEnabled: false }, {})
  props.onChange([], { gridModeEnabled: false, objectsSnapModeEnabled: false }, {})
  expect(wrapper.emitted('update:snapMode')).toEqual([['off']])
  expect(wrapper.emitted('change')).toBeUndefined()

  props.onChange([{ id: 'shape' }], { gridModeEnabled: false }, {})
  const [sceneJson] = wrapper.emitted('change')![0]!
  expect(JSON.parse(sceneJson as string).appState.gridModeEnabled).toBe(true)
  wrapper.unmount()
})

it('刷新及页签重新挂载时分别恢复视野，后台事件和缩放平移不会修改文档', async () => {
  sessionStorage.clear()
  const open = (scope: string) => mount(DrawingCanvas, {
    props: { sceneJson: '{}', sceneKey: scope, viewportScope: scope, name: scope, snapMode: 'off' },
  })
  const editor = () => (render.mock.lastCall![0] as ReactElement<{
    initialData: { scrollToContent: boolean; appState: object }
    onChange: (elements: unknown[], state: object, files: object) => void
  }>).props
  const aView = { zoom: { value: 1.8 }, scrollX: 345.25, scrollY: -250 }
  const bView = { zoom: { value: 0.4 }, scrollX: -830, scrollY: 1200.5 }
  const a = open('account:member:a')
  const aEditor = editor()
  expect(aEditor.initialData.scrollToContent).toBe(true)
  aEditor.onChange([], aView, {})
  await a.setProps({ inactive: true })
  aEditor.onChange([], bView, {})
  const b = open('account:member:b')
  editor().onChange([], aView, {})
  editor().onChange([], bView, {})
  expect(b.emitted('change')).toBeUndefined()
  window.dispatchEvent(new Event('pagehide'))
  a.unmount()
  b.unmount()
  sessionStorage.clear() // Closing the browser tab discards its window storage.
  for (const [id, view] of [['a', aView], ['b', bView]] as const) {
    const restored = open('account:member:' + id)
    expect(editor().initialData.scrollToContent).toBe(false)
    expect(editor().initialData.appState).toMatchObject(view)
    restored.unmount()
  }
  const other = open('account:other:a')
  expect(editor().initialData.scrollToContent).toBe(true)
  other.unmount()
})

it('新文字字体按账号成员保存，同成员打开的画布同步默认字体', async () => {
  const mountCanvas = (sceneKey: string, fontScope: string) => mount(DrawingCanvas, {
    props: { sceneJson: '{}', sceneKey, fontScope, name: '字体示例', snapMode: 'off' },
  })
  const first = mountCanvas('one', 'font-member-A')
  const second = mountCanvas('two', 'font-member-A')
  const secondProps = render.mock.lastCall![0].props
  const updateScene = vi.fn()
  secondProps.excalidrawAPI({ updateScene })
  await first.trigger('wao-default-font', { detail: 6 })
  expect(updateScene).toHaveBeenCalledWith({ appState: { currentItemFontFamily: 6 }, captureUpdate: 'NEVER' })
  expect(localStorage.getItem('wao:drawing-font:font-member-A')).toBe('6')
  expect(first.emitted('change')).toBeUndefined()
  const third = mountCanvas('three', 'font-member-B')
  expect(render.mock.lastCall![0].props.initialData.appState.currentItemFontFamily).toBeUndefined()
  localStorage.setItem('wao:drawing-font:font-member-C', '6')
  const restored = mountCanvas('reload', 'font-member-C')
  expect(render.mock.lastCall![0].props.initialData.appState.currentItemFontFamily).toBe(6)
  for (const wrapper of [first, second, third, restored]) wrapper.unmount()
})

it('平移和选择不重复序列化图片，原地换图和编辑仍保存', async () => {
  const { serializeAsJSON } = await import('@excalidraw/excalidraw')
  const wrapper = mount(DrawingCanvas, {
    props: { sceneJson: '{}', sceneKey: 'large', name: '图片画布', snapMode: 'off' },
  })
  const { onChange } = render.mock.lastCall![0].props
  const files = { image: { dataURL: 'data:image/png;base64,' + 'a'.repeat(6000000) } }
  const elements = [{ id: 'shape', x: 1 }]
  onChange(elements, {}, files)
  vi.mocked(serializeAsJSON).mockClear()
  onChange(elements, { scrollX: 80, selectedElementIds: { shape: true } }, files)
  expect(serializeAsJSON).not.toHaveBeenCalled()
  files.image.dataURL = 'data:image/png;base64,AA=='
  onChange(elements, {}, files)
  elements[0]!.x = 9
  onChange(elements, {}, files)
  expect(wrapper.emitted('change')).toHaveLength(2)
  wrapper.unmount()
})

it('缩放和缓存访问不重写 HTML，等长源码替换仍保存', () => {
  const wrapper = mount(DrawingCanvas, {
    props: { sceneJson: '{}', sceneKey: 'embed', name: '嵌入页', snapMode: 'off' },
  })
  const { onChange } = render.mock.lastCall![0].props
  const waoHtml = { name: 'demo.html', source: '<p>A</p>' }
  const elements = [{ type: 'embeddable', link: 'https://wao-html.invalid/page', customData: { waoHtml } }]
  onChange(elements, {}, { pic: { lastRetrieved: 1 } })
  onChange(elements, { zoom: { value: 2 } }, { pic: { lastRetrieved: 2 } })
  expect(wrapper.emitted('change')).toBeUndefined()
  waoHtml.source = '<p>B</p>'
  onChange(elements, {}, { pic: { lastRetrieved: 2 } })
  expect(wrapper.emitted('change')).toHaveLength(1)
  wrapper.unmount()
})

it('场景标记不变时平移缩放不读取图形，拖动结束立即保存最终位置', () => {
  const wrapper = mount(DrawingCanvas, {
    props: { sceneJson: '{}', sceneKey: 'perf', name: '大图', snapMode: 'off' },
  })
  const { onChange } = render.mock.lastCall![0].props
  const read = vi.fn(() => 'rectangle')
  const elements = Array.from({ length: 1000 }, (_, x) => ({ x, get type() { return read() } }))
  onChange(elements, {}, {}, 1)
  read.mockClear()
  for (let i = 0; i < 60; i++) onChange(elements, { scrollX: i, zoom: { value: 1 + i / 60 } }, {}, 1)
  expect(read).not.toHaveBeenCalled()
  for (let i = 2; i <= 10; i++) {
    elements[0]!.x = i
    onChange(elements, { selectedElementsAreBeingDragged: true }, {}, i)
  }
  expect(wrapper.emitted('change')).toBeUndefined()
  onChange(elements, {}, {}, 10)
  expect(wrapper.emitted('change')).toHaveLength(1)
  expect(JSON.parse(String(wrapper.emitted('change')![0]![0])).elements[0].x).toBe(10)
  onChange(elements, { viewBackgroundColor: '#fff000' }, {}, 10)
  expect(wrapper.emitted('change')).toHaveLength(2)
  wrapper.unmount()
})
