import { describe, expect, it, vi, beforeEach } from 'vitest'
import { mount } from '@vue/test-utils'
import type { ReactElement } from 'react'
import type { OrderedExcalidrawElement as Element } from '@excalidraw/excalidraw/element/types'

const { render, exportToBlobMock, toastMock } = vi.hoisted(() => ({
  render: vi.fn(),
  exportToBlobMock: vi.fn(),
  toastMock: vi.fn(),
}))

vi.mock('@excalidraw/excalidraw', () => ({
  CaptureUpdateAction: { NEVER: 'NEVER', IMMEDIATELY: 'IMMEDIATELY' },
  Excalidraw: () => null,
  FONT_FAMILY: { Excalifont: 5, Nunito: 6 },
  exportToBlob: exportToBlobMock,
  newElementWith: (element: Record<string, unknown>, update: Record<string, unknown>) => ({
    ...element,
    ...update,
  }),
  serializeAsJSON: vi.fn((elements: unknown[], appState: unknown, files: unknown) =>
    JSON.stringify({ elements, appState, files })),
  viewportCoordsToSceneCoords: ({ clientX, clientY }: { clientX: number; clientY: number }) => ({
    x: clientX,
    y: clientY,
  }),
}))
vi.mock('react-dom/client', () => ({ createRoot: () => ({ render, unmount: vi.fn() }) }))
vi.mock('@/composables/toast', () => ({ toast: toastMock }))

import DrawingCanvas from '@/components/drawings/DrawingCanvas.vue'
import {
  DRAWING_SEMANTIC_PRESETS,
  applySemanticPresetToSelection,
  applyUrlLinkToTextSelection,
  canShowSemanticPresetBar,
  detectActiveSemanticPreset,
  parseSingleLineHttpUrl,
} from '@/utils/drawingSemanticPresets'
import {
  collectSelectionExportElements,
  copyPngBlobToClipboard,
  renderSelectionPngBlob,
  resolveSelectionExportBackground,
} from '@/utils/drawingImageExport'

function makeEl(overrides: Partial<Element> & { id: string; type?: string }): Element {
  return {
    type: 'rectangle',
    x: 0,
    y: 0,
    width: 120,
    height: 56,
    angle: 0,
    strokeColor: '#1e293b',
    backgroundColor: '#ffffff',
    fillStyle: 'solid',
    strokeWidth: 1,
    roughness: 0,
    opacity: 100,
    isDeleted: false,
    locked: false,
    frameId: null,
    groupIds: [],
    boundElements: [],
    customData: {},
    ...overrides,
  } as unknown as Element
}

describe('D7：6 套飞书风语义配色预设与选词贴链', () => {
  it('6 套配色齐全，一键同步描边+柔和浅底+高对比绑定文字，严格不改写导图节点', () => {
    expect(DRAWING_SEMANTIC_PRESETS.map((p) => p.id)).toEqual([
      'gray',
      'blue',
      'green',
      'amber',
      'red',
      'purple',
    ])

    const shape = makeEl({ id: 's1', type: 'rectangle' })
    const boundText = makeEl({ id: 't1', type: 'text', containerId: 's1', text: '节点文案', originalText: '节点文案' } as never)
    const mindNode = makeEl({
      id: 'mm1',
      type: 'rectangle',
      customData: { waoMindMap: { mapId: 'm1', nodeId: 'mm1', role: 'node' } },
    })

    expect(canShowSemanticPresetBar([shape])).toBe(true)
    expect(canShowSemanticPresetBar([mindNode])).toBe(false)

    const applied = applySemanticPresetToSelection([shape, boundText, mindNode], { s1: true, mm1: true }, 'green')
    expect(applied.changedCount).toBe(2) // shape + its bound text, NOT mindNode
    const nextShape = applied.elements.find((e) => e.id === 's1')!
    const nextText = applied.elements.find((e) => e.id === 't1')!
    const nextMind = applied.elements.find((e) => e.id === 'mm1')!
    expect(nextShape.backgroundColor).toBe('#e8f7ee')
    expect(nextShape.strokeColor).toBe('#1f8a58')
    expect(nextText.strokeColor).toBe('#14532d')
    expect(nextMind).toBe(mindNode)
    expect(detectActiveSemanticPreset([nextShape])).toBe('green')
  })

  it('画板文字编辑态选词粘贴合法 URL 仅附加链接不覆盖原文，拒绝多行与非法协议', () => {
    expect(parseSingleLineHttpUrl('https://wao.wayuwa.cn/docs/1')).toBe('https://wao.wayuwa.cn/docs/1')
    expect(parseSingleLineHttpUrl('http://example.com/a?b=1')).toBe('http://example.com/a?b=1')
    expect(parseSingleLineHttpUrl('https://a.com\nhttps://b.com')).toBeUndefined()
    expect(parseSingleLineHttpUrl('javascript:alert(1)')).toBeUndefined()
    expect(parseSingleLineHttpUrl('普通文本')).toBeUndefined()

    const textEl = makeEl({
      id: 'txt1',
      type: 'text',
      text: '点击查看设计规范说明',
      originalText: '点击查看设计规范说明',
    } as never)

    const result = applyUrlLinkToTextSelection(textEl, '点击查看设计规范说明', 4, 8, 'https://wao.wayuwa.cn/spec')
    expect(result).not.toBeNull()
    expect(result!.href).toBe('https://wao.wayuwa.cn/spec')
    const waoStyle = result!.customData.waoTextStyle as { source: string; runs: { start: number; end: number; href: string }[] }
    expect(waoStyle.source).toBe('点击查看设计规范说明')
    expect(waoStyle.runs).toEqual([{ start: 4, end: 8, href: 'https://wao.wayuwa.cn/spec' }])
    // Collapsed selection rejected
    expect(applyUrlLinkToTextSelection(textEl, '点击查看设计规范说明', 4, 4, 'https://wao.wayuwa.cn/spec')).toBeNull()
  })
})

describe('D6：选区 @2x 高清 PNG 导出与三主题背景/剪贴板兜底', () => {
  beforeEach(() => {
    exportToBlobMock.mockReset()
    toastMock.mockReset()
  })

  it('选区导出自动携带容器内绑定文字与画框子元素，三主题导出背景正确映射', async () => {
    const box = makeEl({ id: 'b1' })
    const label = makeEl({ id: 'l1', type: 'text', containerId: 'b1', text: '标签', originalText: '标签' } as never)
    const other = makeEl({ id: 'o1' })
    const picked = collectSelectionExportElements([box, label, other], { b1: true })
    expect(picked.map((e) => e.id)).toEqual(['b1', 'l1'])

    expect(resolveSelectionExportBackground('#ffffff', 'light')).toEqual({
      viewBackgroundColor: '#ffffff',
      exportWithDarkMode: false,
    })
    expect(resolveSelectionExportBackground('#ffffff', 'dark')).toEqual({
      viewBackgroundColor: '#f8f8f8',
      exportWithDarkMode: true,
    })
    expect(resolveSelectionExportBackground('#ffffff', 'cyber')).toEqual({
      viewBackgroundColor: '#ebf4ff',
      exportWithDarkMode: true,
    })

    const fakeBlob = new Blob(['png-bytes'], { type: 'image/png' })
    exportToBlobMock.mockResolvedValue(fakeBlob)
    const out = await renderSelectionPngBlob({
      elements: [box, label, other],
      selectedElementIds: { b1: true },
      appState: { viewBackgroundColor: '#ffffff' },
      files: {},
      themeMode: 'cyber',
    })
    expect(out).toBe(fakeBlob)
    expect(exportToBlobMock).toHaveBeenCalledWith(
      expect.objectContaining({
        exportPadding: 24,
        mimeType: 'image/png',
        appState: expect.objectContaining({
          exportScale: 2,
          exportBackground: true,
          exportWithDarkMode: true,
          viewBackgroundColor: '#ebf4ff',
        }),
      }),
    )
  })

  it('剪贴板可用时直接写入 image/png，权限受限时优雅降级为下载 PNG', async () => {
    const blob = new Blob(['png'], { type: 'image/png' })
    const write = vi.fn().mockResolvedValue(undefined)
    class FakeClipboardItem {
      data: Record<string, Blob>
      constructor(data: Record<string, Blob>) {
        this.data = data
      }
    }
    vi.stubGlobal('ClipboardItem', FakeClipboardItem)
    Object.defineProperty(navigator, 'clipboard', { value: { write }, configurable: true })

    expect(await copyPngBlobToClipboard(blob, '架构图')).toBe('clipboard')
    expect(write).toHaveBeenCalledOnce()

    // Now simulate permission denied -> download fallback
    write.mockRejectedValueOnce(new Error('NotAllowedError'))
    const createObjectURL = vi.fn(() => 'blob:mock-png')
    const revokeObjectURL = vi.fn()
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL, revokeObjectURL }))
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
    expect(await copyPngBlobToClipboard(blob, '架构图')).toBe('downloaded')
    expect(clickSpy).toHaveBeenCalledOnce()
    clickSpy.mockRestore()
    vi.unstubAllGlobals()
  })
})

describe('DrawingCanvas 集成：多选 6 向对齐 + ≥3 等距分布、Cmd/Ctrl+Shift+C 与选词贴链', () => {
  beforeEach(() => {
    render.mockReset()
    exportToBlobMock.mockReset()
    toastMock.mockReset()
  })

  function mountDrawingWithElements(elements: Element[], stateOverrides: Record<string, unknown> = {}) {
    const updateScene = vi.fn()
    const wrapper = mount(DrawingCanvas, {
      attachTo: document.body,
      props: { sceneJson: '{}', sceneKey: `b3-${Math.random()}`, name: '测试画布', snapMode: 'off' },
    })
    const props = (render.mock.lastCall![0] as ReactElement<{
      excalidrawAPI: (api: object) => void
      onChange: (elements: Element[], state: Record<string, unknown>, files: Record<string, unknown>) => void
      renderTopRightUI: (mobile: boolean, state: Record<string, unknown>, execute: (action: string) => void) => ReactElement
    }>).props
    const state: Record<string, unknown> = {
      activeTool: { type: 'selection' },
      viewModeEnabled: false,
      viewBackgroundColor: '#ffffff',
      selectedElementIds: {},
      zoom: { value: 1 },
      scrollX: 0,
      scrollY: 0,
      ...stateOverrides,
    }
    const api = {
      getAppState: () => state,
      getFiles: () => ({}),
      getSceneElements: () => elements,
      getSceneElementsIncludingDeleted: () => elements,
      updateScene,
      setActiveTool: vi.fn(),
    }
    props.excalidrawAPI(api)
    props.onChange(elements, state, {})
    return { wrapper, props, state, api, updateScene }
  }

  it('2 个图形选中时等距分布禁用，3 个图形选中时 6 向对齐与水平/垂直等距分布全部可用', () => {
    const a = makeEl({ id: 'a', x: 0 })
    const b = makeEl({ id: 'b', x: 200 })
    const c = makeEl({ id: 'c', x: 500 })
    const { wrapper, props, state } = mountDrawingWithElements([a, b, c], {
      selectedElementIds: { a: true, b: true },
    })
    const execute = vi.fn()

    const bar2 = props.renderTopRightUI(false, state, execute) as unknown as {
      props: { children: Array<ReactElement<{ 'aria-label'?: string; disabled?: boolean; onClick?: () => void }> | false | null> }
    }
    const btns2 = bar2.props.children.filter((ch): ch is ReactElement<{ 'aria-label'?: string; disabled?: boolean; onClick?: () => void }> =>
      Boolean(ch && typeof ch === 'object' && 'type' in ch && ch.type === 'button'),
    )
    const labels2 = btns2.map((btn) => btn.props['aria-label'])
    expect(labels2).toEqual(
      expect.arrayContaining(['左对齐', '列居中', '右对齐', '顶对齐', '行居中', '底对齐', '水平等距分布', '垂直等距分布', '复制为图']),
    )
    expect(btns2.find((btn) => btn.props['aria-label'] === '水平等距分布')?.props.disabled).toBe(true)
    expect(btns2.find((btn) => btn.props['aria-label'] === '垂直等距分布')?.props.disabled).toBe(true)

    // Now select 3 elements -> distribute enabled & invokes execute
    state.selectedElementIds = { a: true, b: true, c: true }
    const bar3 = props.renderTopRightUI(false, state, execute) as unknown as {
      props: { children: Array<ReactElement<{ 'aria-label'?: string; disabled?: boolean; onClick?: () => void }> | false | null> }
    }
    const btns3 = bar3.props.children.filter((ch): ch is ReactElement<{ 'aria-label'?: string; disabled?: boolean; onClick?: () => void }> =>
      Boolean(ch && typeof ch === 'object' && 'type' in ch && ch.type === 'button'),
    )
    const distH = btns3.find((btn) => btn.props['aria-label'] === '水平等距分布')!
    const alignLeft = btns3.find((btn) => btn.props['aria-label'] === '左对齐')!
    expect(distH.props.disabled).toBe(false)
    alignLeft.props.onClick?.()
    distH.props.onClick?.()
    expect(execute).toHaveBeenCalledWith('alignLeft')
    expect(execute).toHaveBeenCalledWith('distributeHorizontally')
    wrapper.unmount()
  })

  it('Cmd/Ctrl+Shift+C 触发 @2x PNG 复制，IME 组合输入或文字编辑态严格放行不误触', async () => {
    const box = makeEl({ id: 'box1' })
    const { wrapper, state } = mountDrawingWithElements([box], { selectedElementIds: { box1: true } })
    const fakeBlob = new Blob(['png'], { type: 'image/png' })
    exportToBlobMock.mockResolvedValue(fakeBlob)
    class FakeClipboardItem {
      constructor(public data: Record<string, Blob>) {}
    }
    vi.stubGlobal('ClipboardItem', FakeClipboardItem)
    Object.defineProperty(navigator, 'clipboard', {
      value: { write: vi.fn().mockResolvedValue(undefined) },
      configurable: true,
    })

    // IME composing -> must NOT trigger
    const imeEvent = new KeyboardEvent('keydown', { key: 'C', ctrlKey: true, shiftKey: true, isComposing: true, cancelable: true })
    window.dispatchEvent(imeEvent)
    expect(imeEvent.defaultPrevented).toBe(false)
    expect(exportToBlobMock).not.toHaveBeenCalled()

    // Normal Cmd/Ctrl+Shift+C -> triggers PNG export
    const copyEvent = new KeyboardEvent('keydown', { key: 'C', ctrlKey: true, shiftKey: true, cancelable: true })
    window.dispatchEvent(copyEvent)
    expect(copyEvent.defaultPrevented).toBe(true)
    await new Promise((r) => setTimeout(r, 10))
    expect(exportToBlobMock).toHaveBeenCalledOnce()

    // While editing text -> must NOT trigger
    exportToBlobMock.mockClear()
    state.editingTextElement = box
    const editingEvent = new KeyboardEvent('keydown', { key: 'C', ctrlKey: true, shiftKey: true, cancelable: true })
    window.dispatchEvent(editingEvent)
    expect(editingEvent.defaultPrevented).toBe(false)
    expect(exportToBlobMock).not.toHaveBeenCalled()

    wrapper.unmount()
    vi.unstubAllGlobals()
  })

  it('文字编辑态 .excalidraw-wysiwyg 选词粘贴 URL 自动挂链且不覆盖原文', () => {
    const txt = makeEl({ id: 't-edit', type: 'text', text: '阅读飞书文档指南', originalText: '阅读飞书文档指南' } as never)
    const { wrapper, updateScene } = mountDrawingWithElements([txt], { editingTextElement: txt })

    const editor = document.createElement('div') as HTMLDivElement & {
      value: string
      selectionStart: number
      selectionEnd: number
    }
    editor.className = 'excalidraw-wysiwyg'
    editor.value = '阅读飞书文档指南'
    editor.selectionStart = 2
    editor.selectionEnd = 6
    wrapper.get('.drawing-host').element.append(editor)

    const pasteEvent = new Event('paste', { bubbles: true, cancelable: true }) as ClipboardEvent
    Object.defineProperty(pasteEvent, 'clipboardData', {
      value: { getData: (type: string) => (type === 'text/plain' ? 'https://wao.wayuwa.cn/guide' : '') },
    })
    editor.dispatchEvent(pasteEvent)

    expect(pasteEvent.defaultPrevented).toBe(true)
    expect(updateScene).toHaveBeenCalledOnce()
    const updatedEl = updateScene.mock.calls[0]![0].elements[0] as Element
    expect(updatedEl.customData?.waoTextStyle).toMatchObject({
      source: '阅读飞书文档指南',
      runs: [{ start: 2, end: 6, href: 'https://wao.wayuwa.cn/guide' }],
    })
    expect(toastMock).toHaveBeenCalledWith('已将选中文字转为链接', 'ri-link')
    wrapper.unmount()
  })
})
