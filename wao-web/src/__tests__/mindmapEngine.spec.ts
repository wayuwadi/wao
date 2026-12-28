import { describe, expect, it, vi } from 'vitest'
import type { OrderedExcalidrawElement as Element } from '@excalidraw/excalidraw/element/types'
import {
  addChild,
  addParent,
  addSiblingAfter,
  addSiblingBefore,
  createDefaultMindMapDoc,
  deleteNodeLiftChildren,
  deleteSubtree,
  detectLegacyMindMap,
  findMindMapDropTarget,
  hitTestMindMapNode,
  insertSubtree,
  isStructuredMarkdownPaste,
  layoutMindMap,
  mindMapUnderlineId,
  navigateNode,
  parseMarkdownToNodes,
  projectMindMapToScene,
  readMindMapFromScene,
  reconcileMindMapSceneIntegrity,
  reorderSibling,
  reparentNode,
  serializeNodeToMarkdown,
  setColorMode,
  setStructure,
  syncDraggedRootOrigin,
  toggleCollapse,
  toggleCollapseAll,
  updateNodeText,
  upgradeLegacyMindMap,
  type MindMapDocumentV2,
  type MindMapNodeData,
} from '@/utils/mindmap'

vi.mock('@excalidraw/excalidraw', () => ({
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
          x: Number(sk.x ?? 0) + 8,
          y: Number(sk.y ?? 0) + 8,
          width: Math.max(24, Number(sk.width ?? 80) - 16),
          height: Math.max(18, Number(sk.height ?? 36) - 16),
          text: label.text ?? '',
          originalText: label.text ?? '',
          fontSize: label.fontSize ?? 16,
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
}))

function build200NodeDoc(): MindMapDocumentV2 {
  const doc = createDefaultMindMapDoc(400, 300)
  doc.root.children = []
  let count = 1
  for (let i = 0; i < 10; i++) {
    const l1: MindMapNodeData = { id: `l1-${i}`, text: `主分支 ${i + 1}`, children: [] }
    count++
    for (let j = 0; j < 4; j++) {
      const l2: MindMapNodeData = {
        id: `l2-${i}-${j}`,
        text: `二级主题 ${i + 1}.${j + 1} 较长说明文字用于测试自动折行与防碰撞`,
        children: [],
      }
      count++
      for (let k = 0; k < 4; k++) {
        if (count >= 200) break
        l2.children.push({ id: `l3-${i}-${j}-${k}`, text: `三级节点 ${k + 1}`, children: [] })
        count++
      }
      l1.children.push(l2)
    }
    doc.root.children.push(l1)
  }
  return doc
}

function assertNoOverlap(doc: MindMapDocumentV2) {
  const layout = layoutMindMap(doc)
  const items = layout.orderedNodes
  for (let i = 0; i < items.length; i++) {
    const a = items[i]!
    for (let j = i + 1; j < items.length; j++) {
      const b = items[j]!
      const overlapX = a.x < b.x + b.width && a.x + a.width > b.x
      const overlapY = a.y < b.y + b.height && a.y + a.height > b.y
      expect(overlapX && overlapY, `节点 ${a.node.id} 与 ${b.node.id} 发生重叠`).toBe(false)
    }
  }
}

describe('mindmap layout, commands, projection, markdown and legacy upgrade', () => {
  it('200 节点确定性紧凑排版无碰撞且耗时 < 16ms', () => {
    const doc = build200NodeDoc()
    // Warm up JIT once
    layoutMindMap(doc)
    const start = performance.now()
    const result = layoutMindMap(doc)
    const elapsed = performance.now() - start

    expect(result.orderedNodes.length).toBeGreaterThanOrEqual(200)
    expect(elapsed).toBeLessThan(16)
    assertNoOverlap(doc)

    const balanced = setStructure(doc, 'balanced')
    assertNoOverlap(balanced)
  })

  it('无外层灰框三级去框投影、平滑渐细贝塞尔曲线、折叠隐藏与展开复原', () => {
    let doc = createDefaultMindMapDoc(300, 260)
    const branch1 = doc.root.children[0]!
    const added = addChild(doc, branch1.id, '三级去框无边界长文本节点用于验证自动换行宽度控制与底部细下划线')!
    doc = added.doc

    const { elements } = projectMindMapToScene([], doc, 2)
    // Zero outer Frame
    expect(elements.some((e) => e.type === 'frame')).toBe(false)

    // Root stores tree SSOT
    const rootEl = elements.find((e) => e.id === doc.root.id)!
    expect(rootEl.customData?.waoMindMapV2).toMatchObject({ version: 2, mapId: doc.mapId })
    expect(rootEl.roundness).toEqual({ type: 3, value: 12 })

    // L1 soft card
    const l1El = elements.find((e) => e.id === branch1.id)!
    expect(l1El.roundness).toEqual({ type: 3, value: 8 })
    expect(l1El.strokeWidth).toBe(1.5)

    // L2 borderless transparent container + underline element
    const l2El = elements.find((e) => e.id === added.newNodeId)!
    expect(l2El.strokeColor).toBe('transparent')
    expect(l2El.backgroundColor).toBe('transparent')
    expect(l2El.strokeWidth).toBe(0)
    expect(l2El.width).toBeLessThanOrEqual(300) // 280px max text width + padding

    const underline = elements.find(
      (e) => !e.isDeleted && e.customData?.waoMindMap?.role === 'underline' && e.customData?.waoMindMap?.nodeId === added.newNodeId,
    )
    expect(underline).toBeDefined()

    // Edges have smooth cubic Bézier metadata and depth-tapered stroke widths
    const rootToL1Edge = elements.find(
      (e) => !e.isDeleted && e.customData?.waoMindMap?.role === 'edge' && e.customData?.waoMindMap?.nodeId === branch1.id,
    )!
    const l1ToL2Edge = elements.find(
      (e) => !e.isDeleted && e.customData?.waoMindMap?.role === 'edge' && e.customData?.waoMindMap?.nodeId === added.newNodeId,
    )!
    expect(rootToL1Edge.strokeWidth).toBe(3)
    expect(l1ToL2Edge.strokeWidth).toBe(2)
    expect(rootToL1Edge.customData?.waoMindMap?.bezier).toHaveLength(6)
    expect(rootToL1Edge.customData?.waoMindMap?.taper).toEqual([3.4, 2.0])

    // Folding hides descendants in projected scene (so export/share won't show them)
    const collapsedDoc = toggleCollapse(doc, branch1.id)!
    const collapsedScene = projectMindMapToScene(elements, collapsedDoc, 2).elements
    expect(collapsedScene.find((e) => e.id === added.newNodeId)?.isDeleted).toBe(true)

    // Expanding restores exact same element ID
    const expandedDoc = toggleCollapse(collapsedDoc, branch1.id)!
    const expandedScene = projectMindMapToScene(collapsedScene, expandedDoc, 2).elements
    expect(expandedScene.find((e) => e.id === added.newNodeId)?.isDeleted).toBe(false)
  })

  it('外部手绘火柴人箭头绑定到导图节点后，在增删/折叠/切换结构/拖动根节点时始终紧随不脱绑', () => {
    let doc = createDefaultMindMapDoc(320, 260)
    const branch1 = doc.root.children[0]!
    const added = addChild(doc, branch1.id, '维修工单')!
    doc = added.doc
    const targetNodeId = added.newNodeId

    const initial = projectMindMapToScene([], doc, 2).elements
    const targetBox = initial.find((e) => e.id === targetNodeId)!

    // External hand-drawn stick figure "我" and an Excalidraw arrow bound to targetNodeId
    const stickFigure = {
      id: 'stick-me',
      type: 'ellipse',
      x: 40,
      y: 220,
      width: 36,
      height: 36,
      isDeleted: false,
      version: 1,
      boundElements: [{ id: 'ext-arrow', type: 'arrow' }],
    } as unknown as Element
    const externalArrow = {
      id: 'ext-arrow',
      type: 'arrow',
      x: 76,
      y: 238,
      width: targetBox.x - 76,
      height: Math.abs(targetBox.y - 238),
      points: [[0, 0], [targetBox.x - 82, targetBox.y + targetBox.height / 2 - 238]],
      startBinding: { elementId: 'stick-me', focus: 0, gap: 6 },
      endBinding: { elementId: targetNodeId, focus: 0, gap: 6 },
      isDeleted: false,
      version: 1,
    } as unknown as Element

    let scene = [stickFigure, ...initial, externalArrow]

    // 1. Add sibling & re-layout -> arrow stays bound & endpoint moves with node
    const withMore = addSiblingAfter(doc, targetNodeId, '巡检反馈')!
    doc = withMore.doc
    scene = projectMindMapToScene(scene, doc, 2).elements
    const movedNode = scene.find((e) => e.id === targetNodeId)!
    const arrowAfterAdd = scene.find((e) => e.id === 'ext-arrow') as Extract<Element, { type: 'arrow' }>
    expect(arrowAfterAdd.endBinding?.elementId).toBe(targetNodeId)
    expect(movedNode.boundElements?.some((b) => b.id === 'ext-arrow' && b.type === 'arrow')).toBe(true)

    // 2. Collapse parent branch -> arrow binding preserved and snaps visually to collapsed parent
    const folded = toggleCollapse(doc, branch1.id)!
    scene = projectMindMapToScene(scene, folded, 2).elements
    const arrowFolded = scene.find((e) => e.id === 'ext-arrow') as Extract<Element, { type: 'arrow' }>
    expect(arrowFolded.endBinding?.elementId).toBe(targetNodeId)

    // 3. Expand & switch to balanced structure -> arrow still bound and follows new position
    const expandedBalanced = setStructure(toggleCollapse(folded, branch1.id)!, 'balanced')
    scene = projectMindMapToScene(scene, expandedBalanced, 2).elements
    const arrowBalanced = scene.find((e) => e.id === 'ext-arrow') as Extract<Element, { type: 'arrow' }>
    expect(arrowBalanced.endBinding?.elementId).toBe(targetNodeId)

    // 4. Drag root node (+120, +60) -> whole mindmap translates and arrow endpoint moves accordingly
    const beforeTipX = arrowBalanced.x + arrowBalanced.points[arrowBalanced.points.length - 1]![0]
    const draggedScene = scene.map((e) =>
      e.id === expandedBalanced.root.id ? ({ ...e, x: e.x + 120, y: e.y + 60 } as Element) : e,
    )
    const synced = syncDraggedRootOrigin(draggedScene, expandedBalanced, 2)!
    expect(synced).not.toBeNull()
    const arrowAfterDrag = synced.elements.find((e) => e.id === 'ext-arrow') as Extract<Element, { type: 'arrow' }>
    const afterTipX = arrowAfterDrag.x + arrowAfterDrag.points[arrowAfterDrag.points.length - 1]![0]
    expect(arrowAfterDrag.endBinding?.elementId).toBe(targetNodeId)
    expect(afterTipX).toBeGreaterThan(beforeTipX + 90)
  })

  it('树命令完整闭环：增子/同级前后/插父/删子树/上提子级/调序/改挂防环/全折展/左右镜像导航', () => {
    let doc = createDefaultMindMapDoc(300, 260)
    const rootId = doc.root.id
    const b1 = doc.root.children[0]!.id
    const b2 = doc.root.children[1]!.id

    // Root Enter degrades to addChild; addParent on root returns null; delete root prohibited
    expect(addParent(doc, rootId)).toBeNull()
    expect(deleteSubtree(doc, rootId)).toBeNull()
    expect(deleteNodeLiftChildren(doc, rootId)).toBeNull()

    const sibBefore = addSiblingBefore(doc, b1, '前置分支')!
    doc = sibBefore.doc
    expect(doc.root.children[0]!.id).toBe(sibBefore.newNodeId)

    const wrapped = addParent(doc, b1, '归纳父级')!
    doc = wrapped.doc
    expect(doc.root.children[1]!.id).toBe(wrapped.newNodeId)
    expect(doc.root.children[1]!.children[0]!.id).toBe(b1)

    // Cycle prevention in reparentNode: cannot move parent under its own descendant
    expect(reparentNode(doc, wrapped.newNodeId, b1, 'child')).toBeNull()
    // Valid reparent
    const reparented = reparentNode(doc, b1, b2, 'child')!
    expect(reparented).not.toBeNull()
    doc = reparented

    // Lift children on deleteNodeLiftChildren
    const sub = addChild(doc, b1, '孙节点')!
    doc = sub.doc
    const lifted = deleteNodeLiftChildren(doc, b1)!
    doc = lifted.doc
    expect(lifted.nextFocusId).toBe(sub.newNodeId)

    // Reorder siblings
    const firstId = doc.root.children[0]!.id
    const reordered = reorderSibling(doc, firstId, 1)!
    expect(reordered.root.children[1]!.id).toBe(firstId)

    // Toggle collapse all
    const collapsedAll = toggleCollapseAll(doc)
    expect(collapsedAll.root.children.some((c) => c.children.length > 0 && c.collapsed)).toBe(true)
    const expandedAll = toggleCollapseAll(collapsedAll)
    expect(expandedAll.root.children.every((c) => !c.collapsed)).toBe(true)

    // Balanced structure left-side navigation mirroring
    const bal = setStructure(expandedAll, 'balanced')
    const leftBranch = bal.root.children[1]!
    const withLeftChild = addChild(bal, leftBranch.id, '左侧子节点')!
    expect(navigateNode(withLeftChild.doc, bal.root.id, 'left')).toBe(leftBranch.id)
    expect(navigateNode(withLeftChild.doc, leftBranch.id, 'left')).toBe(withLeftChild.newNodeId)
    expect(navigateNode(withLeftChild.doc, leftBranch.id, 'right')).toBe(bal.root.id)

    // Mono color mode & empty text placeholder preservation
    const mono = setColorMode(updateNodeText(withLeftChild.doc, leftBranch.id, '')!, 'mono')
    const projected = projectMindMapToScene([], mono, 2).elements
    expect(readMindMapFromScene(projected, leftBranch.id)?.doc.colorMode).toBe('mono')
  })

  it('Markdown 标题与缩进列表解析建树 + 分支复制输出缩进 Markdown 清单', () => {
    const md = [
      '# 产品规划',
      '  - 用户调研',
      '    - 访谈整理',
      '  - 原型验证',
      '## 工程落地',
      '  1. 排版引擎',
      '  2. 快捷键状态机',
    ].join('\n')

    expect(isStructuredMarkdownPaste(md)).toBe(true)
    const parsed = parseMarkdownToNodes(md)
    expect(parsed).toHaveLength(1)
    expect(parsed[0]!.text).toBe('产品规划')
    expect(parsed[0]!.children.map((c) => c.text)).toEqual(['用户调研', '原型验证', '工程落地'])
    expect(parsed[0]!.children[0]!.children[0]!.text).toBe('访谈整理')
    expect(parsed[0]!.children[2]!.children.map((c) => c.text)).toEqual(['排版引擎', '快捷键状态机'])

    const doc = createDefaultMindMapDoc(200, 200)
    const inserted = insertSubtree(doc, doc.root.id, parsed)!
    const exported = serializeNodeToMarkdown(inserted.doc.root.children[inserted.doc.root.children.length - 1]!)
    expect(exported).toContain('- 产品规划')
    expect(exported).toContain('  - 用户调研')
    expect(exported).toContain('    - 访谈整理')
  })

  it('旧版 waoMindMap 灰框导图零破坏检测与原地无损升级（保留节点 ID、外部连线，拆除灰框，支持单步撤销）', () => {
    const legacyFrame = {
      id: 'legacy-frame',
      type: 'frame',
      name: '思维导图',
      x: 100,
      y: 100,
      width: 500,
      height: 220,
      isDeleted: false,
      version: 1,
      customData: { waoMindMap: 'frame' },
    }
    const legacyRoot = {
      id: 'legacy-root',
      type: 'rectangle',
      frameId: 'legacy-frame',
      x: 120,
      y: 180,
      width: 144,
      height: 52,
      isDeleted: false,
      version: 1,
      boundElements: [
        { id: 'lbl-root', type: 'text' },
        { id: 'legacy-arrow-1', type: 'arrow' },
        { id: 'ext-link-arrow', type: 'arrow' },
      ],
      customData: { waoMindMap: 'root' },
    }
    const legacyTopic = {
      id: 'legacy-topic-1',
      type: 'rectangle',
      frameId: 'legacy-frame',
      x: 340,
      y: 180,
      width: 144,
      height: 52,
      isDeleted: false,
      version: 1,
      boundElements: [{ id: 'lbl-topic-1', type: 'text' }],
      customData: { waoMindMap: 'topic' },
    }
    const lblRoot = { id: 'lbl-root', type: 'text', containerId: 'legacy-root', text: '需求来源', originalText: '需求来源', isDeleted: false }
    const lblTopic = { id: 'lbl-topic-1', type: 'text', containerId: 'legacy-topic-1', text: '小狮达', originalText: '小狮达', isDeleted: false }
    const legacyArrow = {
      id: 'legacy-arrow-1',
      type: 'arrow',
      frameId: 'legacy-frame',
      x: 267,
      y: 206,
      width: 70,
      height: 1,
      points: [[0, 0], [70, 0]],
      startBinding: { elementId: 'legacy-root', focus: 0, gap: 4 },
      endBinding: { elementId: 'legacy-topic-1', focus: 0, gap: 4 },
      isDeleted: false,
    }
    const externalArrow = {
      id: 'ext-link-arrow',
      type: 'arrow',
      frameId: null,
      x: 40,
      y: 206,
      width: 76,
      height: 1,
      points: [[0, 0], [76, 0]],
      startBinding: null,
      endBinding: { elementId: 'legacy-root', focus: 0, gap: 6 },
      isDeleted: false,
    }

    const originalScene = [
      legacyRoot,
      lblRoot,
      legacyTopic,
      lblTopic,
      legacyArrow,
      legacyFrame,
      externalArrow,
    ] as unknown as Element[]
    const snapshotBefore = JSON.stringify(originalScene)

    // Detect legacy without mutating
    const detected = detectLegacyMindMap(originalScene, originalScene[2])!
    expect(detected).not.toBeNull()
    expect(detected.root.id).toBe('legacy-root')
    expect(JSON.stringify(originalScene)).toBe(snapshotBefore)

    // Upgrade losslessly
    const upgraded = upgradeLegacyMindMap(originalScene, detected, 2)
    expect(upgraded.selectedId).toBe('legacy-root')
    expect(upgraded.doc.root.id).toBe('legacy-root')
    expect(upgraded.doc.root.text).toBe('需求来源')
    expect(upgraded.doc.root.children[0]!.id).toBe('legacy-topic-1')
    expect(upgraded.doc.root.children[0]!.text).toBe('小狮达')

    // Old grey frame & old straight arrow marked deleted (supports single-step Cmd/Ctrl+Z undo)
    expect(upgraded.elements.find((e) => e.id === 'legacy-frame')?.isDeleted).toBe(true)
    expect(upgraded.elements.find((e) => e.id === 'legacy-arrow-1')?.isDeleted).toBe(true)

    // External arrow preserved & still bound to original root ID
    const keptExt = upgraded.elements.find((e) => e.id === 'ext-link-arrow') as Extract<Element, { type: 'arrow' }>
    expect(keptExt.isDeleted).toBe(false)
    expect(keptExt.endBinding?.elementId).toBe('legacy-root')
    const upgradedRoot = upgraded.elements.find((e) => e.id === 'legacy-root')!
    expect(upgradedRoot.frameId).toBeNull()
    expect(upgradedRoot.boundElements?.some((b) => b.id === 'ext-link-arrow')).toBe(true)
  })

  it('节点本体命中检测覆盖 L0/L1/L2+ 文字与下划线热区，且共享磁吸落点排除自身及子孙节点', () => {
    const doc: MindMapDocumentV2 = {
      version: 2,
      mapId: 'map-boss',
      structure: 'logic-right',
      colorMode: 'rainbow',
      origin: { x: 200, y: 260 },
      root: {
        id: 'root',
        text: '相关研发人员',
        children: [
          {
            id: 'biz',
            text: '业务模块',
            children: [
              {
                id: 'mkt',
                text: '营销中心',
                children: [
                  {
                    id: 'coupon',
                    text: '优惠券',
                    children: [{ id: 'tian', text: '田宗浩', children: [] }],
                  },
                ],
              },
            ],
          },
          { id: 'pub', text: '公共模块', children: [] },
        ],
      },
    }

    const { elements, layout } = projectMindMapToScene([], doc, 2)
    const rootBox = layout.nodes.get('root')!
    const bizBox = layout.nodes.get('biz')!
    const mktBox = layout.nodes.get('mkt')!
    const couponBox = layout.nodes.get('coupon')!
    const pubBox = layout.nodes.get('pub')!

    // L0 capsule hit
    expect(hitTestMindMapNode(elements, rootBox.x + 12, rootBox.y + 12)?.node.node.id).toBe('root')
    // L1 card hit
    expect(hitTestMindMapNode(elements, bizBox.x + 12, bizBox.y + 12)?.node.node.id).toBe('biz')
    // L2 borderless text & underline hit (including 3px below box on underline)
    expect(hitTestMindMapNode(elements, mktBox.x + mktBox.width / 2, mktBox.y + mktBox.height + 2)?.node.node.id).toBe('mkt')
    // Blank space miss
    expect(hitTestMindMapNode(elements, 10, 10)).toBeNull()

    // Magnetic drop target on 公共模块 center -> child
    expect(
      findMindMapDropTarget(doc, layout, 'mkt', pubBox.x + pubBox.width / 2, pubBox.y + pubBox.height / 2, 1),
    ).toEqual({ nodeId: 'pub', position: 'child' })
    // Top/bottom edge of 公共模块 -> before / after
    expect(findMindMapDropTarget(doc, layout, 'mkt', pubBox.x + pubBox.width / 2, pubBox.y + 2, 1)).toEqual({
      nodeId: 'pub',
      position: 'before',
    })
    expect(
      findMindMapDropTarget(doc, layout, 'mkt', pubBox.x + pubBox.width / 2, pubBox.y + pubBox.height - 2, 1),
    ).toEqual({ nodeId: 'pub', position: 'after' })
    // Self and descendants cannot be drop targets (cycle prevention)
    expect(
      findMindMapDropTarget(doc, layout, 'mkt', couponBox.x + couponBox.width / 2, couponBox.y + couponBox.height / 2, 1)?.nodeId,
    ).not.toBe('coupon')
    // Far blank space -> null
    expect(findMindMapDropTarget(doc, layout, 'mkt', 1800, 1800, 1)).toBeNull()
  })

  it('Layer 2 场景完整性兜底：单个文字/子节点/下划线/连线漂移立即原位还原，根节点与整图平移正常同步真源', () => {
    const doc: MindMapDocumentV2 = {
      version: 2,
      mapId: 'map-guard',
      structure: 'logic-right',
      colorMode: 'rainbow',
      origin: { x: 240, y: 240 },
      root: {
        id: 'root',
        text: '相关研发人员',
        children: [
          {
            id: 'biz',
            text: '业务模块',
            children: [
              {
                id: 'mkt',
                text: '营销中心',
                children: [{ id: 'coupon', text: '优惠券', children: [] }],
              },
            ],
          },
          { id: 'pub', text: '公共模块', children: [] },
        ],
      },
    }

    const { elements, layout } = projectMindMapToScene([], doc, 2)
    // Clean scene needs no reconciliation
    expect(reconcileMindMapSceneIntegrity(elements, 2)).toBeNull()

    // 1. Single text label dragged away (or detached) -> immediately restored
    const driftedTextScene = elements.map((el) =>
      el.type === 'text' && el.containerId === 'mkt'
        ? ({ ...el, x: el.x + 180, y: el.y + 90, containerId: null } as unknown as Element)
        : el,
    )
    const repairedText = reconcileMindMapSceneIntegrity(driftedTextScene, 2)!
    expect(repairedText).not.toBeNull()
    expect(repairedText.restoredMapIds).toEqual(['map-guard'])
    const mktBox = layout.nodes.get('mkt')!
    const fixedLabel = repairedText.elements.find(
      (e): e is Extract<Element, { type: 'text' }> => e.type === 'text' && e.containerId === 'mkt',
    )!
    expect(fixedLabel.containerId).toBe('mkt')
    expect(Math.abs(fixedLabel.x - (mktBox.x + 10))).toBeLessThanOrEqual(1)
    expect(reconcileMindMapSceneIntegrity(repairedText.elements, 2)).toBeNull()

    // 2. Single L2 node rectangle drifted -> immediately restored
    const driftedNodeScene = elements.map((el) =>
      el.id === 'mkt' ? ({ ...el, x: el.x + 140, y: el.y - 60 } as Element) : el,
    )
    const repairedNode = reconcileMindMapSceneIntegrity(driftedNodeScene, 2)!
    expect(repairedNode.restoredMapIds).toEqual(['map-guard'])
    expect(repairedNode.elements.find((e) => e.id === 'mkt')!.x).toBe(mktBox.x)
    expect(repairedNode.elements.find((e) => e.id === 'mkt')!.y).toBe(mktBox.y)

    // 3. Single underline or edge drifted -> immediately restored
    const ulId = mindMapUnderlineId('map-guard', 'mkt')
    const driftedUnderlineScene = elements.map((el) =>
      el.id === ulId ? ({ ...el, x: el.x + 50, y: el.y + 30 } as Element) : el,
    )
    const repairedUl = reconcileMindMapSceneIntegrity(driftedUnderlineScene, 2)!
    expect(repairedUl.restoredMapIds).toEqual(['map-guard'])
    expect(repairedUl.elements.find((e) => e.id === ulId)!.x).toBe(mktBox.x)

    // 4. Whole-map uniform multi-select shift: skipped while isDragging=true, synced on release
    const shiftedWholeScene = elements.map((el) => ({ ...el, x: el.x + 90, y: el.y + 45 }) as Element)
    expect(reconcileMindMapSceneIntegrity(shiftedWholeScene, 2, { isDragging: true })).toBeNull()
    const syncedWhole = reconcileMindMapSceneIntegrity(shiftedWholeScene, 2, { isDragging: false })!
    expect(syncedWhole.translatedMapIds).toEqual(['map-guard'])
    expect(syncedWhole.updatedDocs.get('map-guard')?.origin).toEqual({ x: 330, y: 285 })
  })
})
