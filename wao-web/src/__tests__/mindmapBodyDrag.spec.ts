import { afterEach, describe, expect, it, vi } from 'vitest'
import { mount, type VueWrapper } from '@vue/test-utils'
import { nextTick } from 'vue'
import type { ReactElement } from 'react'
import type { OrderedExcalidrawElement as Element } from '@excalidraw/excalidraw/element/types'
import DrawingCanvas from '@/components/drawings/DrawingCanvas.vue'
import {
  findNodeWithParent,
  layoutMindMap,
  projectMindMapToScene,
  type MindMapDocumentV2,
} from '@/utils/mindmap'

const { render } = vi.hoisted(() => ({ render: vi.fn() }))

vi.mock('@excalidraw/excalidraw', () => ({
  CaptureUpdateAction: { NEVER: 'NEVER', IMMEDIATELY: 'IMMEDIATELY' },
  Excalidraw: () => null,
  FONT_FAMILY: { Excalifont: 5, Nunito: 6 },
  viewportCoordsToSceneCoords: (
    { clientX, clientY }: { clientX: number; clientY: number },
    appState: { offsetLeft?: number; offsetTop?: number; scrollX?: number; scrollY?: number; zoom?: { value: number } },
  ) => {
    const zoom = appState.zoom?.value ?? 1
    return {
      x: (clientX - (appState.offsetLeft ?? 0)) / zoom - (appState.scrollX ?? 0),
      y: (clientY - (appState.offsetTop ?? 0)) / zoom - (appState.scrollY ?? 0),
    }
  },
  convertToExcalidrawElements: (skeletons: Array<Record<string, unknown>>) => {
    const out: Record<string, unknown>[] = []
    for (const sk of skeletons) {
      const id = String(sk.id ?? `mock-${out.length}`)
      const label = sk.label as { text?: string; fontSize?: number; fontFamily?: number; strokeColor?: string } | undefined
      const base: Record<string, unknown> = {
        ...sk,
        id,
        isDeleted: false,
        version: 1,
        versionNonce: 1,
        angle: 0,
        frameId: sk.frameId ?? null,
        groupIds: [],
        boundElements: label ? [{ id: `${id}-label`, type: 'text' }] : [],
      }
      delete base.label
      out.push(base)
      if (label) {
        out.push({
          id: `${id}-label`,
          type: 'text',
          containerId: id,
          isDeleted: false,
          version: 1,
          versionNonce: 1,
          angle: 0,
          x: Number(sk.x ?? 0) + 10,
          y: Number(sk.y ?? 0) + 6,
          width: Math.max(24, Number(sk.width ?? 80) - 20),
          height: Math.max(18, Number(sk.height ?? 30) - 12),
          text: label.text ?? '',
          originalText: label.text ?? '',
          fontSize: label.fontSize ?? 14,
          fontFamily: label.fontFamily ?? 2,
          strokeColor: label.strokeColor ?? '#1e293b',
          frameId: sk.frameId ?? null,
          groupIds: [],
        })
      }
    }
    return out
  },
  newElementWith: (element: Record<string, unknown>, update: Record<string, unknown>) => ({
    ...element,
    ...update,
    version: Number(element.version ?? 1) + 1,
  }),
  serializeAsJSON: vi.fn((elements: unknown[], appState: unknown, files: unknown) =>
    JSON.stringify({ elements, appState, files })),
}))

vi.mock('react-dom/client', () => ({ createRoot: () => ({ render, unmount: vi.fn() }) }))

function createBossScenarioDoc(): MindMapDocumentV2 {
  return {
    version: 2,
    mapId: 'boss-map',
    structure: 'logic-right',
    colorMode: 'rainbow',
    origin: { x: 220, y: 260 },
    root: {
      id: 'n-root',
      text: '相关研发人员',
      children: [
        {
          id: 'n-biz',
          text: '业务模块',
          children: [
            {
              id: 'n-mkt',
              text: '营销中心',
              children: [
                {
                  id: 'n-coupon',
                  text: '优惠券',
                  children: [{ id: 'n-tian', text: '田宗浩', children: [] }],
                },
              ],
            },
          ],
        },
        {
          id: 'n-pub',
          text: '公共模块',
          children: [],
        },
      ],
    },
  }
}

interface Harness {
  wrapper: VueWrapper
  canvas: HTMLCanvasElement
  getElements: () => Element[]
  getAppState: () => Record<string, unknown>
  setTool: (type: string) => void
  triggerOnChange: (nextElements: Element[], statePatch?: Record<string, unknown>) => void
  undoHistory: Array<{ before: Element[]; after: Element[] }>
  undo: () => void
  updateCalls: Array<{ captureUpdate?: string; hasElements: boolean }>
}

let activeWrapper: VueWrapper | null = null

afterEach(() => {
  activeWrapper?.unmount()
  activeWrapper = null
})

function mountCanvasWithBossMap(): Harness {
  const doc = createBossScenarioDoc()
  const projected = projectMindMapToScene([], doc, 2)
  const mktEl = projected.elements.find((e) => e.id === 'n-mkt')!

  const stickFigure = {
    id: 'stick-me',
    type: 'ellipse',
    x: 40,
    y: 230,
    width: 36,
    height: 36,
    isDeleted: false,
    version: 1,
    boundElements: [{ id: 'ext-arrow', type: 'arrow' }],
  } as unknown as Element

  const extArrow = {
    id: 'ext-arrow',
    type: 'arrow',
    x: 76,
    y: 248,
    width: Math.max(1, mktEl.x - 76),
    height: Math.max(1, Math.abs(mktEl.y - 248)),
    points: [[0, 0], [mktEl.x - 82, mktEl.y + mktEl.height / 2 - 248]],
    startBinding: { elementId: 'stick-me', focus: 0, gap: 6 },
    endBinding: { elementId: 'n-mkt', focus: 0, gap: 6 },
    isDeleted: false,
    version: 1,
  } as unknown as Element

  let elements: Element[] = projectMindMapToScene([stickFigure, ...projected.elements, extArrow], doc, 2).elements
  let snapshotElements: Element[] = elements
  const undoHistory: Array<{ before: Element[]; after: Element[] }> = []
  const updateCalls: Array<{ captureUpdate?: string; hasElements: boolean }> = []

  const appState: Record<string, unknown> = {
    viewBackgroundColor: '#ffffff',
    activeTool: { type: 'selection' },
    selectedElementIds: {} as Record<string, boolean>,
    selectedGroupIds: {},
    editingGroupId: null,
    viewModeEnabled: false,
    isLoading: false,
    editingTextElement: null,
    editingLinearElement: null,
    croppingElementId: null,
    newElement: null,
    selectedElementsAreBeingDragged: false,
    isResizing: false,
    isRotating: false,
    offsetLeft: 0,
    offsetTop: 0,
    scrollX: 0,
    scrollY: 0,
    zoom: { value: 1 },
    width: 1280,
    height: 800,
    currentItemFontFamily: 2,
  }

  const wrapper = mount(DrawingCanvas, {
    attachTo: document.body,
    props: {
      sceneJson: '{}',
      sceneKey: `mm-body-drag-${Math.random().toString(36).slice(2)}`,
      name: '思维导图拖拽测试',
      snapMode: 'off',
    },
  })
  activeWrapper = wrapper

  const excalidrawDiv = document.createElement('div')
  excalidrawDiv.className = 'excalidraw'
  excalidrawDiv.tabIndex = 0
  const canvas = document.createElement('canvas')
  canvas.className = 'excalidraw__canvas interactive'
  excalidrawDiv.append(canvas)
  wrapper.get('.drawing-host').element.append(excalidrawDiv)

  const reactEl = render.mock.lastCall![0] as ReactElement<{
    excalidrawAPI: (api: Record<string, unknown>) => void
    onChange: (els: Element[], state: Record<string, unknown>, files: Record<string, unknown>) => void
  }>

  const api = {
    getAppState: () => appState,
    getFiles: () => ({}),
    getSceneElements: () => elements.filter((e) => !e.isDeleted),
    getSceneElementsIncludingDeleted: () => elements,
    setActiveTool: (tool: { type: string }) => {
      appState.activeTool = tool
    },
    scrollToContent: vi.fn(),
    updateScene: vi.fn((sceneData: { elements?: Element[]; appState?: Record<string, unknown>; captureUpdate?: string }) => {
      updateCalls.push({ captureUpdate: sceneData.captureUpdate, hasElements: Boolean(sceneData.elements) })
      if (sceneData.appState) {
        Object.assign(appState, sceneData.appState)
      }
      if (sceneData.elements) {
        if (sceneData.captureUpdate === 'IMMEDIATELY') {
          undoHistory.push({ before: snapshotElements, after: sceneData.elements })
          snapshotElements = sceneData.elements
        } else if (sceneData.captureUpdate === 'NEVER') {
          snapshotElements = sceneData.elements
        }
        elements = sceneData.elements
      }
      reactEl.props.onChange(elements.filter((e) => !e.isDeleted), appState, {})
    }),
  }

  reactEl.props.excalidrawAPI(api)
  // Trigger initial normalization so DrawingCanvas becomes ready
  reactEl.props.onChange(elements.filter((e) => !e.isDeleted), appState, {})

  return {
    wrapper,
    canvas,
    getElements: () => elements,
    getAppState: () => appState,
    setTool: (type: string) => {
      appState.activeTool = { type }
    },
    triggerOnChange: (nextElements: Element[], statePatch?: Record<string, unknown>) => {
      elements = nextElements
      if (statePatch) Object.assign(appState, statePatch)
      reactEl.props.onChange(elements.filter((e) => !e.isDeleted), appState, {})
    },
    undoHistory,
    undo: () => {
      const entry = undoHistory.pop()
      if (!entry) return
      elements = entry.before
      snapshotElements = entry.before
      reactEl.props.onChange(elements.filter((e) => !e.isDeleted), appState, {})
    },
    updateCalls,
  }
}

function getLiveDoc(elements: Element[]): MindMapDocumentV2 {
  const rootEl = elements.find((e) => e.id === 'n-root' && !e.isDeleted)!
  return rootEl.customData!.waoMindMapV2 as MindMapDocumentV2
}

describe('DrawingCanvas mind map direct node-body drag & integrity safeguards', () => {
  it('直接按住 L2「营销中心」本体文字区域拖拽到「公共模块」：整棵子树（优惠券→田宗浩）一并改父迁移，0 散落文字', async () => {
    const h = mountCanvasWithBossMap()
    const startDoc = getLiveDoc(h.getElements())
    const layout = layoutMindMap(startDoc)
    const mkt = layout.nodes.get('n-mkt')!
    const pub = layout.nodes.get('n-pub')!

    // Press directly on L2 "营销中心" text body (no bottom grip!)
    const down = new PointerEvent('pointerdown', {
      pointerId: 11,
      button: 0,
      clientX: mkt.x + mkt.width / 2,
      clientY: mkt.y + mkt.height / 2,
      bubbles: true,
      cancelable: true,
    })
    h.canvas.dispatchEvent(down)
    expect(down.defaultPrevented).toBe(true)

    // Move past 5px threshold onto "公共模块" center
    window.dispatchEvent(
      new PointerEvent('pointermove', {
        pointerId: 11,
        clientX: pub.x + pub.width / 2,
        clientY: pub.y + pub.height / 2,
        bubbles: true,
      }),
    )
    await nextTick()

    // Floating drag pill shows subtree descendant count (+2) and hover handles hide
    const pill = h.wrapper.find('.mm-drag-floating-pill')
    expect(pill.exists()).toBe(true)
    expect(pill.text()).toContain('营销中心 (+2)')
    expect(h.wrapper.find('.mm-add-handle').exists()).toBe(false)
    expect(h.wrapper.find('.mm-drag-handle').exists()).toBe(false)
    expect(h.wrapper.find('.mm-drag-ghost-box').exists()).toBe(true)

    // Release -> reparent "营销中心" + its subtree ("优惠券" -> "田宗浩") under "公共模块"
    window.dispatchEvent(
      new PointerEvent('pointerup', {
        pointerId: 11,
        button: 0,
        clientX: pub.x + pub.width / 2,
        clientY: pub.y + pub.height / 2,
        bubbles: true,
      }),
    )
    await nextTick()

    const nextDoc = getLiveDoc(h.getElements())
    const pubNode = findNodeWithParent(nextDoc.root, 'n-pub')!.node
    const bizNode = findNodeWithParent(nextDoc.root, 'n-biz')!.node
    expect(bizNode.children.map((c) => c.id)).toEqual([])
    expect(pubNode.children.map((c) => c.id)).toEqual(['n-mkt'])
    expect(pubNode.children[0]!.children.map((c) => c.id)).toEqual(['n-coupon'])
    expect(pubNode.children[0]!.children[0]!.children.map((c) => c.id)).toEqual(['n-tian'])

    // Every non-deleted text element remains properly bound to its node (zero orphaned text)
    const liveTexts = h.getElements().filter((e): e is Extract<Element, { type: 'text' }> => !e.isDeleted && e.type === 'text')
    expect(liveTexts.every((t) => Boolean(t.containerId))).toBe(true)

    // External bound arrow remains attached to "营销中心"
    const arrow = h.getElements().find((e) => e.id === 'ext-arrow') as Extract<Element, { type: 'arrow' }>
    expect(arrow.endBinding?.elementId).toBe('n-mkt')
  })

  it('直接按住 L0 根节点「相关研发人员」本体拖拽：整棵导图、曲线与外部绑定箭头实时平移，松手原子提交且单步撤销', async () => {
    const h = mountCanvasWithBossMap()
    const startDoc = getLiveDoc(h.getElements())
    const startLayout = layoutMindMap(startDoc)
    const rootBox = startLayout.nodes.get('n-root')!
    const mktBefore = h.getElements().find((e) => e.id === 'n-mkt')!
    const arrowBefore = h.getElements().find((e) => e.id === 'ext-arrow') as Extract<Element, { type: 'arrow' }>
    const tipBeforeX = arrowBefore.x + arrowBefore.points[arrowBefore.points.length - 1]![0]

    const startX = rootBox.x + rootBox.width / 2
    const startY = rootBox.y + rootBox.height / 2

    const down = new PointerEvent('pointerdown', {
      pointerId: 21,
      button: 0,
      clientX: startX,
      clientY: startY,
      bubbles: true,
      cancelable: true,
    })
    h.canvas.dispatchEvent(down)
    expect(down.defaultPrevented).toBe(true)

    // Intermediate move frames use CaptureUpdateAction.NEVER
    window.dispatchEvent(
      new PointerEvent('pointermove', {
        pointerId: 21,
        clientX: startX + 60,
        clientY: startY + 30,
        bubbles: true,
      }),
    )
    expect(getLiveDoc(h.getElements()).origin).toEqual({ x: 280, y: 290 })
    expect(h.undoHistory).toHaveLength(0)

    window.dispatchEvent(
      new PointerEvent('pointermove', {
        pointerId: 21,
        clientX: startX + 140,
        clientY: startY + 70,
        bubbles: true,
      }),
    )
    expect(getLiveDoc(h.getElements()).origin).toEqual({ x: 360, y: 330 })
    expect(h.undoHistory).toHaveLength(0)

    // Pointerup commits atomically with single undo entry
    window.dispatchEvent(
      new PointerEvent('pointerup', {
        pointerId: 21,
        button: 0,
        clientX: startX + 140,
        clientY: startY + 70,
        bubbles: true,
      }),
    )

    expect(h.undoHistory).toHaveLength(1)
    expect(getLiveDoc(h.getElements()).origin).toEqual({ x: 360, y: 330 })
    const mktAfter = h.getElements().find((e) => e.id === 'n-mkt')!
    expect(mktAfter.x - mktBefore.x).toBe(140)
    expect(mktAfter.y - mktBefore.y).toBe(70)
    const arrowAfter = h.getElements().find((e) => e.id === 'ext-arrow') as Extract<Element, { type: 'arrow' }>
    const tipAfterX = arrowAfter.x + arrowAfter.points[arrowAfter.points.length - 1]![0]
    expect(arrowAfter.endBinding?.elementId).toBe('n-mkt')
    expect(tipAfterX - tipBeforeX).toBeGreaterThan(120)

    // Single-step Cmd/Ctrl+Z undo restores exact pre-drag origin (220, 260)
    h.undo()
    expect(getLiveDoc(h.getElements()).origin).toEqual({ x: 220, y: 260 })
    expect(h.getElements().find((e) => e.id === 'n-mkt')!.x).toBe(mktBefore.x)
  })

  it('拖至无效区或按 Esc 取消时平滑原位复原，0 散落文字', async () => {
    const h = mountCanvasWithBossMap()
    const startDoc = getLiveDoc(h.getElements())
    const layout = layoutMindMap(startDoc)
    const mkt = layout.nodes.get('n-mkt')!
    const pub = layout.nodes.get('n-pub')!

    // 1. Drag L2 to empty far area and release -> unchanged
    h.canvas.dispatchEvent(
      new PointerEvent('pointerdown', {
        pointerId: 31,
        button: 0,
        clientX: mkt.x + 12,
        clientY: mkt.y + 12,
        bubbles: true,
        cancelable: true,
      }),
    )
    window.dispatchEvent(
      new PointerEvent('pointermove', { pointerId: 31, clientX: 1180, clientY: 760, bubbles: true }),
    )
    await nextTick()
    expect(h.wrapper.find('.mm-drag-floating-pill').exists()).toBe(true)
    expect(h.wrapper.find('.mm-drag-ghost-box').exists()).toBe(false)

    window.dispatchEvent(
      new PointerEvent('pointerup', { pointerId: 31, button: 0, clientX: 1180, clientY: 760, bubbles: true }),
    )
    await nextTick()
    expect(h.wrapper.find('.mm-drag-floating-pill').exists()).toBe(false)
    expect(findNodeWithParent(getLiveDoc(h.getElements()).root, 'n-mkt')!.parent?.id).toBe('n-biz')

    // 2. Drag L2 over 公共模块 then press Escape -> cancels immediately
    h.canvas.dispatchEvent(
      new PointerEvent('pointerdown', {
        pointerId: 32,
        button: 0,
        clientX: mkt.x + 12,
        clientY: mkt.y + 12,
        bubbles: true,
        cancelable: true,
      }),
    )
    window.dispatchEvent(
      new PointerEvent('pointermove', {
        pointerId: 32,
        clientX: pub.x + pub.width / 2,
        clientY: pub.y + pub.height / 2,
        bubbles: true,
      }),
    )
    await nextTick()
    expect(h.wrapper.find('.mm-drag-ghost-box').exists()).toBe(true)

    const esc = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
    window.dispatchEvent(esc)
    await nextTick()
    expect(esc.defaultPrevented).toBe(true)
    expect(h.wrapper.find('.mm-drag-floating-pill').exists()).toBe(false)
    expect(findNodeWithParent(getLiveDoc(h.getElements()).root, 'n-mkt')!.parent?.id).toBe('n-biz')
  })

  it('onChange 兜底检测到单个 text / 子元素坐标漂移时用 CaptureUpdateAction.NEVER 自动还原不散架', () => {
    const h = mountCanvasWithBossMap()
    const origElements = h.getElements()
    const origMkt = origElements.find((e) => e.id === 'n-mkt')!
    const origLabel = origElements.find((e) => e.type === 'text' && e.containerId === 'n-mkt')!

    h.updateCalls.length = 0
    const drifted = origElements.map((el) =>
      el.id === origLabel.id ? ({ ...el, x: el.x + 220, y: el.y + 110 } as Element) : el,
    )
    h.triggerOnChange(drifted)

    expect(h.updateCalls.some((c) => c.captureUpdate === 'NEVER' && c.hasElements)).toBe(true)
    expect(h.undoHistory).toHaveLength(0)
    const repairedLabel = h.getElements().find((e) => e.type === 'text' && e.containerId === 'n-mkt')!
    expect(Math.abs(repairedLabel.x - (origMkt.x + 10))).toBeLessThanOrEqual(1)
  })

  it('单击选中、双击编辑、编辑态跳过拦截、Shift 多选、Space 平移与非选择工具均不回归', async () => {
    const h = mountCanvasWithBossMap()
    const layout = layoutMindMap(getLiveDoc(h.getElements()))
    const mkt = layout.nodes.get('n-mkt')!
    const cx = mkt.x + mkt.width / 2
    const cy = mkt.y + mkt.height / 2

    // 1. Shift+click passes through for Excalidraw multi-select
    const shiftDown = new PointerEvent('pointerdown', {
      pointerId: 41,
      button: 0,
      shiftKey: true,
      clientX: cx,
      clientY: cy,
      bubbles: true,
      cancelable: true,
    })
    h.canvas.dispatchEvent(shiftDown)
    expect(shiftDown.defaultPrevented).toBe(false)

    // 2. Non-selection tool (arrow) passes through so external arrows bind to "营销中心"
    h.setTool('arrow')
    const arrowDown = new PointerEvent('pointerdown', {
      pointerId: 42,
      button: 0,
      clientX: cx,
      clientY: cy,
      bubbles: true,
      cancelable: true,
    })
    h.canvas.dispatchEvent(arrowDown)
    expect(arrowDown.defaultPrevented).toBe(false)
    h.setTool('selection')

    // 3. Space held -> passes through for canvas panning
    window.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true }))
    const spaceDown = new PointerEvent('pointerdown', {
      pointerId: 43,
      button: 0,
      clientX: cx,
      clientY: cy,
      bubbles: true,
      cancelable: true,
    })
    h.canvas.dispatchEvent(spaceDown)
    expect(spaceDown.defaultPrevented).toBe(false)
    window.dispatchEvent(new KeyboardEvent('keyup', { key: ' ', bubbles: true }))

    // 4. Single click selects node & enters focus mode
    const click1Down = new PointerEvent('pointerdown', {
      pointerId: 44,
      button: 0,
      clientX: cx,
      clientY: cy,
      bubbles: true,
      cancelable: true,
    })
    h.canvas.dispatchEvent(click1Down)
    expect(click1Down.defaultPrevented).toBe(true)
    window.dispatchEvent(
      new PointerEvent('pointerup', { pointerId: 44, button: 0, clientX: cx, clientY: cy, bubbles: true }),
    )
    await nextTick()
    expect(h.getAppState().selectedElementIds).toEqual({ 'n-mkt': true })
    expect(h.wrapper.find('.mm-inline-editor').exists()).toBe(false)

    // 5. Second click within 320ms enters inline edit mode without triggering drag
    const click2Down = new PointerEvent('pointerdown', {
      pointerId: 45,
      button: 0,
      clientX: cx,
      clientY: cy,
      bubbles: true,
      cancelable: true,
    })
    h.canvas.dispatchEvent(click2Down)
    window.dispatchEvent(
      new PointerEvent('pointerup', { pointerId: 45, button: 0, clientX: cx, clientY: cy, bubbles: true }),
    )
    await nextTick()
    expect(h.wrapper.find('.mm-inline-editor').exists()).toBe(true)

    // 6. While editing, pointerdown skips Layer 1 capture
    const duringEditDown = new PointerEvent('pointerdown', {
      pointerId: 46,
      button: 0,
      clientX: cx,
      clientY: cy,
      bubbles: true,
      cancelable: true,
    })
    h.canvas.dispatchEvent(duringEditDown)
    expect(duringEditDown.defaultPrevented).toBe(false)
  })
})
