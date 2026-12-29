import { describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import type { OrderedExcalidrawElement as Element } from '@excalidraw/excalidraw/element/types'

vi.mock('@excalidraw/excalidraw', () => ({
  convertToExcalidrawElements: (skeletons: Record<string, unknown>[]) => {
    const out: Record<string, unknown>[] = []
    for (const sk of skeletons) {
      const id = (sk.id as string) ?? `gen-${out.length}`
      const boundElements: { id: string; type: string }[] = []
      const label = sk.label as { text: string; fontFamily?: number; fontSize?: number; strokeColor?: string } | undefined
      if (label) {
        const textId = `${id}-label`
        boundElements.push({ id: textId, type: 'text' })
        out.push({
          id: textId,
          type: 'text',
          containerId: id,
          text: label.text,
          originalText: label.text,
          fontFamily: label.fontFamily ?? 2,
          fontSize: label.fontSize ?? 16,
          strokeColor: label.strokeColor ?? '#1e293b',
          x: (sk.x as number) ?? 0,
          y: (sk.y as number) ?? 0,
          width: 60,
          height: 24,
          isDeleted: false,
          locked: false,
          groupIds: [],
          frameId: null,
          boundElements: null,
          customData: {},
        })
      }
      out.push({
        isDeleted: false,
        locked: false,
        groupIds: [],
        frameId: null,
        angle: 0,
        boundElements: boundElements.length ? boundElements : null,
        startBinding: sk.start ? { elementId: (sk.start as { id: string }).id } : null,
        endBinding: sk.end ? { elementId: (sk.end as { id: string }).id } : null,
        ...sk,
        id,
      })
    }
    return out
  },
  newElementWith: (element: Record<string, unknown>, update: Record<string, unknown>) => ({
    ...element,
    ...update,
  }),
}))

import {
  FLOW_GAP_H,
  FLOW_GAP_V,
  canConnectFlowTarget,
  canExtendFlow,
  computeDragPillPosition,
  computeFlowHandleSideGap,
  connectFlowNodes,
  extendFlowInDirection,
  findFlowSnapTarget,
  getIncomingArrowSides,
  isMindMapElement,
  nextDiamondBranchLabel,
} from '@/utils/drawingFlow'
import FlowOverlay from '@/components/drawings/FlowOverlay.vue'

function makeShape(overrides: Partial<Element> & { id: string }): Element {
  return {
    type: 'rectangle',
    x: 100,
    y: 100,
    width: 160,
    height: 64,
    angle: 0,
    strokeColor: '#3b5bfd',
    backgroundColor: '#eef2ff',
    fillStyle: 'solid',
    strokeWidth: 1.5,
    roughness: 0,
    opacity: 100,
    roundness: { type: 3, value: 15 },
    isDeleted: false,
    locked: false,
    frameId: null,
    groupIds: [],
    boundElements: [],
    customData: {},
    ...overrides,
  } as unknown as Element
}

describe('drawingFlow 四向生长、菱形分支标注、磁吸连线与导图零冲突', () => {
  it('严格排除思维导图 V2 元素、表格与锁定图形，仅放行普通流程图形', () => {
    const rect = makeShape({ id: 'r1', type: 'rectangle' })
    const diamond = makeShape({ id: 'd1', type: 'diamond' })
    const ellipse = makeShape({ id: 'e1', type: 'ellipse' })
    const mindMapNode = makeShape({
      id: 'mm1',
      customData: { waoMindMap: { mapId: 'm1', nodeId: 'mm1', role: 'node' } },
    })
    const mindMapRoot = makeShape({
      id: 'mm-root',
      customData: { waoMindMapV2: { version: 2, mapId: 'm1' } },
    })
    const tableCell = makeShape({ id: 'tb1', customData: { waoTable: { group: 'g1', row: 0, col: 0 } } })
    const locked = makeShape({ id: 'lk1', locked: true })

    expect(canExtendFlow(rect)).toBe(true)
    expect(canExtendFlow(diamond)).toBe(true)
    expect(canExtendFlow(ellipse)).toBe(true)
    expect(isMindMapElement(mindMapNode)).toBe(true)
    expect(isMindMapElement(mindMapRoot)).toBe(true)
    expect(canExtendFlow(mindMapNode)).toBe(false)
    expect(canExtendFlow(mindMapRoot)).toBe(false)
    expect(canConnectFlowTarget(mindMapNode, 'r1')).toBe(false)
    expect(canExtendFlow(tableCell)).toBe(false)
    expect(canExtendFlow(locked)).toBe(false)
  })

  it('支持上/右/下/左四向延展生成同风格节点与绑定正交箭头，并在同向冲突时自动扇形避让', () => {
    const source = makeShape({ id: 'src', x: 300, y: 300, width: 160, height: 64 })
    for (const dir of ['top', 'right', 'bottom', 'left'] as const) {
      const res = extendFlowInDirection([source], source, dir, 2)
      const child = res.elements.find((e) => e.id === res.selectedId)!
      const arrow = res.elements.find((e) => e.id === res.arrowId) as Element & {
        elbowed?: boolean
        startBinding?: { elementId: string }
        endBinding?: { elementId: string }
      }
      expect(child.strokeColor).toBe(source.strokeColor)
      expect(child.backgroundColor).toBe(source.backgroundColor)
      expect(arrow.type).toBe('arrow')
      expect(arrow.elbowed).toBe(true)
      expect(arrow.startBinding?.elementId).toBe('src')
      expect(arrow.endBinding?.elementId).toBe(child.id)
      if (dir === 'right') expect(child.x).toBeGreaterThan(source.x + source.width)
      if (dir === 'left') expect(child.x + child.width).toBeLessThan(source.x)
      if (dir === 'bottom') expect(child.y).toBeGreaterThan(source.y + source.height)
      if (dir === 'top') expect(child.y + child.height).toBeLessThan(source.y)
    }

    // Repeated right-direction growth should fan out vertically instead of overlapping first child
    const first = extendFlowInDirection([source], source, 'right', 2)
    const firstChild = first.elements.find((e) => e.id === first.selectedId)!
    const updatedSource = first.elements.find((e) => e.id === 'src')!
    const second = extendFlowInDirection(first.elements, updatedSource, 'right', 2)
    const secondChild = second.elements.find((e) => e.id === second.selectedId)!
    expect(secondChild.y).toBeGreaterThan(firstChild.y + firstChild.height)
  })

  it('菱形判断节点第 1 条延展分支自动标注「是」，第 2 条自动标注「否」，第 3 条不再强加标签', () => {
    const diamond = makeShape({ id: 'dec', type: 'diamond', x: 200, y: 200, width: 180, height: 112 })
    expect(nextDiamondBranchLabel([diamond], diamond)).toBe('是')

    const branch1 = extendFlowInDirection([diamond], diamond, 'right', 2)
    expect(branch1.branchLabel).toBe('是')
    const label1 = branch1.elements.find((e) => e.type === 'text' && e.containerId === branch1.arrowId)
    expect(label1?.type === 'text' && label1.text).toBe('是')

    const diamondAfter1 = branch1.elements.find((e) => e.id === 'dec')!
    expect(nextDiamondBranchLabel(branch1.elements, diamondAfter1)).toBe('否')
    const branch2 = extendFlowInDirection(branch1.elements, diamondAfter1, 'bottom', 2)
    expect(branch2.branchLabel).toBe('否')
    const label2 = branch2.elements.find((e) => e.type === 'text' && e.containerId === branch2.arrowId)
    expect(label2?.type === 'text' && label2.text).toBe('否')

    const diamondAfter2 = branch2.elements.find((e) => e.id === 'dec')!
    expect(nextDiamondBranchLabel(branch2.elements, diamondAfter2)).toBeUndefined()
    const branch3 = extendFlowInDirection(branch2.elements, diamondAfter2, 'left', 2)
    expect(branch3.branchLabel).toBeUndefined()
  })

  it('磁吸目标检测排除导图与源节点，拖拽连线同步更新双端 boundElements', () => {
    const source = makeShape({ id: 'src', x: 100, y: 100, width: 140, height: 60 })
    const target = makeShape({ id: 'dst', x: 400, y: 100, width: 140, height: 60 })
    const mindNode = makeShape({
      id: 'mm',
      x: 400,
      y: 220,
      width: 140,
      height: 50,
      customData: { waoMindMap: { mapId: 'm1', nodeId: 'mm', role: 'node' } },
    })
    const elements = [source, target, mindNode]

    // Near target -> snaps cleanly
    const hit = findFlowSnapTarget(elements, 'src', 392, 130, 'right', { x: 240, y: 130 }, 24)
    expect(hit?.element.id).toBe('dst')
    expect(hit?.entrySide).toBe('left')

    // Over mindmap node -> ignored!
    const missMind = findFlowSnapTarget(elements, 'src', 450, 240, 'right', { x: 240, y: 130 }, 24)
    expect(missMind).toBeNull()

    // Connect source -> target
    const connected = connectFlowNodes(elements, source, target, 'right', 2, 'left')
    const nextSrc = connected.elements.find((e) => e.id === 'src')!
    const nextDst = connected.elements.find((e) => e.id === 'dst')!
    const arrow = connected.elements.find((e) => e.id === connected.arrowId) as Element & { endArrowhead?: string }
    expect(nextSrc.boundElements?.some((b) => b.id === connected.arrowId)).toBe(true)
    expect(nextDst.boundElements?.some((b) => b.id === connected.arrowId)).toBe(true)
    expect(arrow.endArrowhead).toBe('triangle')
    expect(getIncomingArrowSides(connected.elements, nextDst).has('left')).toBe(true)
  })

  it('校验 FLOW_GAP_V/H、sideGap 缩放收敛与拖拽提示胶囊外侧定位/翻转/边距 clamp', () => {
    expect(FLOW_GAP_V).toBe(120)
    expect(FLOW_GAP_H).toBe(128)
    expect(computeFlowHandleSideGap(1)).toBe(22)
    expect(computeFlowHandleSideGap(0.75)).toBe(17)
    expect(computeFlowHandleSideGap(0.5)).toBe(16)
    expect(computeFlowHandleSideGap(1.5)).toBe(24)

    // 100% zoom: '+' handle bottom edge (22 + 11 = 33) vs diamond label top edge (~120/2 - 9 = 51) => 18px >= 14px
    const gap100 = FLOW_GAP_V / 2 - 9 - (computeFlowHandleSideGap(1) + 11)
    expect(gap100).toBeGreaterThanOrEqual(14)
    // 75% zoom: '+' handle bottom edge (17 + 11 = 28) vs scaled label top (~45 - 7 = 38) => zero collision
    const gap75 = (FLOW_GAP_V / 2) * 0.75 - 7 - (computeFlowHandleSideGap(0.75) + 11)
    expect(gap75).toBeGreaterThan(0)

    // Target box in middle: centered below targetBox with +10px gap
    const below = computeDragPillPosition({
      targetBox: { x: 400, y: 200, width: 180, height: 74 },
      pointer: { x: 460, y: 230 },
      containerWidth: 1200,
      containerHeight: 800,
      estimatedWidth: 180,
    })
    expect(below).toEqual({ left: 490, top: 284, flippedAbove: false })

    // Target box near bottom edge (< 44px remaining): auto-flips cleanly above targetBox
    const flipped = computeDragPillPosition({
      targetBox: { x: 400, y: 700, width: 180, height: 74 },
      pointer: { x: 460, y: 730 },
      containerWidth: 1200,
      containerHeight: 800,
      estimatedWidth: 180,
    })
    expect(flipped).toEqual({ left: 490, top: 664, flippedAbove: true })

    // Target box near left/right edge: horizontal clamp preserves >= 12px margin
    const clampedLeft = computeDragPillPosition({
      targetBox: { x: 4, y: 200, width: 80, height: 60 },
      pointer: { x: 40, y: 220 },
      containerWidth: 1000,
      containerHeight: 800,
      estimatedWidth: 200,
    })
    expect(clampedLeft.left).toBe(112) // 12 + 200/2

    const clampedRight = computeDragPillPosition({
      targetBox: { x: 930, y: 200, width: 80, height: 60 },
      pointer: { x: 960, y: 220 },
      containerWidth: 1000,
      containerHeight: 800,
      estimatedWidth: 200,
    })
    expect(clampedRight.left).toBe(888) // 1000 - 12 - 200/2

    // Free drag near bottom edge flips above pointer
    const freeFlipped = computeDragPillPosition({
      targetBox: null,
      pointer: { x: 500, y: 770 },
      containerWidth: 1000,
      containerHeight: 800,
      estimatedWidth: 160,
    })
    expect(freeFlipped.flippedAbove).toBe(true)
    expect(freeFlipped.top).toBe(732)
  })
})

describe('FlowOverlay.vue 交互与零冲突渲染', () => {
  it('单选流程图形渲染 4 个外侧 + 柄，单击触发 grow，拖拽吸附目标触发 connect，Esc 取消无副作用', async () => {
    const source = makeShape({ id: 's1', x: 100, y: 120, width: 160, height: 64 })
    const target = makeShape({ id: 't1', x: 420, y: 120, width: 160, height: 64 })
    const wrapper = mount(FlowOverlay, {
      attachTo: document.body,
      props: {
        elements: [source, target],
        viewport: { scrollX: 0, scrollY: 0, zoom: 1 },
        selectedFlowElement: source,
        showPresetBar: true,
        activePresetId: 'blue',
      },
    })

    const handles = wrapper.findAll('.flow-grow-handle')
    expect(handles).toHaveLength(4)
    // Top handle clears Excalidraw's top rotation knob (120 - 42 = 78px)
    const topHandle = wrapper.get('[data-flow-direction="top"]')
    expect((topHandle.element as HTMLElement).style.top).toBe('78px')

    // Click right '+' handle (pointerdown + pointerup < 6px) -> emits grow('right')
    const rightHandle = wrapper.get('[data-flow-direction="right"]')
    rightHandle.element.dispatchEvent(new PointerEvent('pointerdown', { button: 0, pointerId: 1, clientX: 284, clientY: 152, bubbles: true }))
    window.dispatchEvent(new PointerEvent('pointerup', { button: 0, pointerId: 1, clientX: 285, clientY: 152, bubbles: true }))
    expect(wrapper.emitted('grow')).toEqual([['right']])

    // Drag right '+' handle to target shape (x=450, y=150) -> magnetic snap preview + connect
    rightHandle.element.dispatchEvent(new PointerEvent('pointerdown', { button: 0, pointerId: 2, clientX: 284, clientY: 152, bubbles: true }))
    window.dispatchEvent(new PointerEvent('pointermove', { button: 0, pointerId: 2, clientX: 450, clientY: 150, bubbles: true }))
    await wrapper.vm.$nextTick()
    expect(wrapper.find('.flow-magnet-box').exists()).toBe(true)
    expect(wrapper.find('.flow-drag-path').exists()).toBe(true)
    // Verify magnetic hint pill is anchored outside below targetBox (targetBox y=115, h=74 -> top=199, centered at x=500)
    const pillEl = wrapper.get('.flow-drag-pill').element as HTMLElement
    expect(pillEl.style.top).toBe('199px')
    expect(pillEl.style.left).toBe('500px')
    window.dispatchEvent(new PointerEvent('pointerup', { button: 0, pointerId: 2, clientX: 450, clientY: 150, bubbles: true }))
    expect(wrapper.emitted('connect')).toEqual([['s1', 't1', 'right', 'left']])

    // Drag then press Escape -> cancels cleanly without emitting
    rightHandle.element.dispatchEvent(new PointerEvent('pointerdown', { button: 0, pointerId: 3, clientX: 284, clientY: 152, bubbles: true }))
    window.dispatchEvent(new PointerEvent('pointermove', { button: 0, pointerId: 3, clientX: 450, clientY: 150, bubbles: true }))
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    window.dispatchEvent(new PointerEvent('pointerup', { button: 0, pointerId: 3, clientX: 450, clientY: 150, bubbles: true }))
    await wrapper.vm.$nextTick()
    expect(wrapper.emitted('connect')).toHaveLength(1)

    // 6 semantic preset dots render & emit apply-preset
    const dots = wrapper.findAll('.flow-preset-dot')
    expect(dots).toHaveLength(6)
    await wrapper.get('[data-preset-id="green"]').trigger('click')
    expect(wrapper.emitted('apply-preset')).toEqual([['green']])

    wrapper.unmount()
  })
})
