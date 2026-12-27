import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import {
  beginSpacePress,
  createImeGuardState,
  createSpacePressState,
  finishSpacePress,
  markCompositionEnd,
  markCompositionStart,
  markSpacePointerMoved,
  resolveMindMapKeyDown,
} from '@/utils/mindmap/keyboard'
import { addChild, createDefaultMindMapDoc, setStructure, toggleCollapse } from '@/utils/mindmap/commands'
import MindMapOverlay from '@/components/drawings/MindMapOverlay.vue'
import MindMapOutlineDrawer from '@/components/drawings/MindMapOutlineDrawer.vue'
import DrawingCardPreview from '@/components/drawings/DrawingCardPreview.vue'

describe('mindmap three-state keyboard, Space pan/edit and 80ms Mac WKWebView IME guard', () => {
  it('画布态 100% 透传 Excalidraw，导图焦点态与编辑态精准隔离', () => {
    const ime = createImeGuardState()
    // ① Canvas mode passes everything through
    expect(resolveMindMapKeyDown('canvas', { key: '1', now: 100 }, ime)).toEqual({ action: 'passthrough' })
    expect(resolveMindMapKeyDown('canvas', { key: 'Tab', now: 100 }, ime)).toEqual({ action: 'passthrough' })
    expect(resolveMindMapKeyDown('canvas', { key: 'Enter', now: 100 }, ime)).toEqual({ action: 'passthrough' })

    // ② Focus mode shortcuts
    expect(resolveMindMapKeyDown('focus', { key: 'Tab', now: 100 }, ime)).toEqual({ action: 'add-child' })
    expect(resolveMindMapKeyDown('focus', { key: 'Enter', now: 100 }, ime)).toEqual({ action: 'add-sibling-after' })
    expect(resolveMindMapKeyDown('focus', { key: 'Enter', shiftKey: true, now: 100 }, ime)).toEqual({ action: 'add-sibling-before' })
    expect(resolveMindMapKeyDown('focus', { key: 'Enter', metaKey: true, now: 100 }, ime)).toEqual({ action: 'add-parent' })
    expect(resolveMindMapKeyDown('focus', { key: 'ArrowRight', now: 100 }, ime)).toEqual({ action: 'navigate', direction: 'right' })
    expect(resolveMindMapKeyDown('focus', { key: 'ArrowUp', altKey: true, now: 100 }, ime)).toEqual({ action: 'reorder', delta: -1 })
    expect(resolveMindMapKeyDown('focus', { key: 'Backspace', now: 100 }, ime)).toEqual({ action: 'delete-subtree' })
    expect(resolveMindMapKeyDown('focus', { key: 'Backspace', metaKey: true, now: 100 }, ime)).toEqual({ action: 'delete-lift-children' })
    expect(resolveMindMapKeyDown('focus', { key: '/', metaKey: true, now: 100 }, ime)).toEqual({ action: 'toggle-collapse' })
    expect(resolveMindMapKeyDown('focus', { key: '/', metaKey: true, altKey: true, now: 100 }, ime)).toEqual({ action: 'toggle-collapse-all' })
    expect(resolveMindMapKeyDown('focus', { key: 'F2', now: 100 }, ime)).toEqual({ action: 'enter-edit' })
    expect(resolveMindMapKeyDown('focus', { key: 'Escape', now: 100 }, ime)).toEqual({ action: 'exit-focus' })
    // Direct typing preserves first printable char without swallowing
    expect(resolveMindMapKeyDown('focus', { key: 'a', now: 100 }, ime)).toEqual({ action: 'enter-edit', initialChar: 'a' })
    expect(resolveMindMapKeyDown('focus', { key: '1', now: 100 }, ime)).toEqual({ action: 'enter-edit', initialChar: '1' })

    // ③ Edit mode shortcuts
    expect(resolveMindMapKeyDown('edit', { key: 'Enter', now: 100 }, ime)).toEqual({ action: 'commit-edit' })
    expect(resolveMindMapKeyDown('edit', { key: 'Tab', now: 100 }, ime)).toEqual({ action: 'commit-and-add-child' })
    expect(resolveMindMapKeyDown('edit', { key: 'Enter', shiftKey: true, now: 100 }, ime)).toEqual({ action: 'insert-newline' })
    expect(resolveMindMapKeyDown('edit', { key: 'Enter', metaKey: true, now: 100 }, ime)).toEqual({ action: 'insert-newline' })
    expect(resolveMindMapKeyDown('edit', { key: 'Escape', now: 100 }, ime)).toEqual({ action: 'commit-edit' })
  })

  it('Space 短按 (<200ms 无拖拽) 进入编辑，长按或拖拽归还画布平移', () => {
    const space = createSpacePressState()

    // Short press without drag -> enter edit
    beginSpacePress(space, 1000)
    expect(finishSpacePress(space, 1140)).toBe(true)

    // Short press WITH pointer drag -> stays pan (false)
    beginSpacePress(space, 2000)
    markSpacePointerMoved(space)
    expect(finishSpacePress(space, 2080)).toBe(false)

    // Long press (>=200ms) -> stays pan (false)
    beginSpacePress(space, 3000)
    expect(finishSpacePress(space, 3260)).toBe(false)
  })

  it('中文 IME 三重守卫 + 80ms Mac WKWebView compositionend 选词回车防漏穿', () => {
    const ime = createImeGuardState()

    // isComposing / keyCode 229 / ime.composing all passthrough
    expect(resolveMindMapKeyDown('edit', { key: 'Enter', isComposing: true, now: 100 }, ime)).toEqual({ action: 'passthrough' })
    expect(resolveMindMapKeyDown('edit', { key: 'Enter', keyCode: 229, now: 100 }, ime)).toEqual({ action: 'passthrough' })

    markCompositionStart(ime)
    expect(resolveMindMapKeyDown('edit', { key: 'Enter', now: 500 }, ime)).toEqual({ action: 'passthrough' })
    expect(resolveMindMapKeyDown('focus', { key: 'Enter', now: 500 }, ime)).toEqual({ action: 'passthrough' })

    // compositionend at t=500 -> Enter at t=540 (< 80ms) MUST NOT trigger commit or addSibling!
    markCompositionEnd(ime, 500)
    expect(resolveMindMapKeyDown('edit', { key: 'Enter', now: 540 }, ime)).toEqual({ action: 'passthrough' })
    expect(resolveMindMapKeyDown('focus', { key: 'Enter', now: 579 }, ime)).toEqual({ action: 'passthrough' })

    // At t=580 (>= 80ms) -> Enter works normally again
    expect(resolveMindMapKeyDown('edit', { key: 'Enter', now: 580 }, ime)).toEqual({ action: 'commit-edit' })
    expect(resolveMindMapKeyDown('focus', { key: 'Enter', now: 580 }, ime)).toEqual({ action: 'add-sibling-after' })
  })

  it('MindMapOverlay 严格执行单侧单控件左右分侧防误触、平衡图左分支镜像、折叠态外侧唯一计数徽章及底部居中拖拽柄', async () => {
    let doc = createDefaultMindMapDoc(360, 260)
    const b1 = doc.root.children[0]! // idx 0 -> right side
    const b2 = doc.root.children[1]! // idx 1 -> left side in balanced mode
    doc = addChild(doc, b1.id, '右支子项 A')!.doc
    doc = addChild(doc, b1.id, '右支子项 B')!.doc
    doc = addChild(doc, b2.id, '左支子项 C')!.doc
    doc = setStructure(doc, 'balanced')

    // 1. Expanded right-growing branch (b1): '-' on inner LEFT side, '+' on outer RIGHT side, drag bar at BOTTOM
    const rightWrapper = mount(MindMapOverlay, {
      props: {
        doc,
        viewport: { scrollX: 0, scrollY: 0, zoom: 1 },
        selectedNodeId: b1.id,
        hoveredNodeId: b1.id,
        editingNodeId: null,
        editingInitialText: '',
        editingReplaceAll: true,
        outlineOpen: false,
        legacyDetected: false,
        imeGuard: createImeGuardState(),
      },
    })

    const b1Fold = rightWrapper.get(`.mm-fold-pill[data-node-id="${b1.id}"]`)
    const b1Add = rightWrapper.get(`.mm-add-handle[data-node-id="${b1.id}"]`)
    const b1Drag = rightWrapper.get(`.mm-drag-handle[data-node-id="${b1.id}"]`)
    expect(b1Fold.text()).toBe('−')
    expect(b1Fold.attributes('data-side')).toBe('left')
    expect(b1Fold.classes()).toContain('side-left')
    expect(b1Add.attributes('data-side')).toBe('right')
    expect(b1Add.classes()).toContain('side-right')
    expect(b1Drag.attributes('data-side')).toBe('bottom')
    rightWrapper.unmount()

    // 2. Expanded balanced left-growing branch (b2): mirrored -> '-' on inner RIGHT side, '+' on outer LEFT side, drag bar at BOTTOM
    const leftWrapper = mount(MindMapOverlay, {
      props: {
        doc,
        viewport: { scrollX: 0, scrollY: 0, zoom: 1 },
        selectedNodeId: b2.id,
        hoveredNodeId: b2.id,
        editingNodeId: null,
        editingInitialText: '',
        editingReplaceAll: true,
        outlineOpen: false,
        legacyDetected: false,
        imeGuard: createImeGuardState(),
      },
    })

    const b2Fold = leftWrapper.get(`.mm-fold-pill[data-node-id="${b2.id}"]`)
    const b2Add = leftWrapper.get(`.mm-add-handle[data-node-id="${b2.id}"]`)
    const b2Drag = leftWrapper.get(`.mm-drag-handle[data-node-id="${b2.id}"]`)
    expect(b2Fold.text()).toBe('−')
    expect(b2Fold.attributes('data-side')).toBe('right')
    expect(b2Fold.classes()).toContain('side-right')
    expect(b2Add.attributes('data-side')).toBe('left')
    expect(b2Add.classes()).toContain('side-left')
    expect(b2Drag.attributes('data-side')).toBe('bottom')
    leftWrapper.unmount()

    // 3. Collapsed state: '+' hidden, ONLY count badge on OUTER side (right for b1, left for b2), zero inner '-'
    const collapsedDoc = toggleCollapse(toggleCollapse(doc, b1.id)!, b2.id)!
    const collapsedWrapper = mount(MindMapOverlay, {
      props: {
        doc: collapsedDoc,
        viewport: { scrollX: 0, scrollY: 0, zoom: 1 },
        selectedNodeId: b1.id,
        hoveredNodeId: b2.id,
        editingNodeId: null,
        editingInitialText: '',
        editingReplaceAll: true,
        outlineOpen: false,
        legacyDetected: true,
        imeGuard: createImeGuardState(),
      },
    })

    const b1Badge = collapsedWrapper.get(`.mm-fold-pill.collapsed[data-node-id="${b1.id}"]`)
    const b2Badge = collapsedWrapper.get(`.mm-fold-pill.collapsed[data-node-id="${b2.id}"]`)
    expect(b1Badge.text()).toBe('2')
    expect(b1Badge.attributes('data-side')).toBe('right')
    expect(b2Badge.text()).toBe('1')
    expect(b2Badge.attributes('data-side')).toBe('left')
    // '+' strictly hidden on collapsed branches
    expect(collapsedWrapper.find(`.mm-add-handle[data-node-id="${b1.id}"]`).exists()).toBe(false)
    expect(collapsedWrapper.find(`.mm-add-handle[data-node-id="${b2.id}"]`).exists()).toBe(false)
    // Legacy upgrade banner still emits cleanly
    await collapsedWrapper.get('.mm-legacy-upgrade-btn').trigger('click')
    expect(collapsedWrapper.emitted('upgrade-legacy')).toHaveLength(1)
    collapsedWrapper.unmount()

    // 4. While activeDrag.moved is true (P1-1), hover micro-interaction handles hide so drag pill is unobstructed
    const draggingWrapper = mount(MindMapOverlay, {
      props: {
        doc,
        viewport: { scrollX: 0, scrollY: 0, zoom: 1 },
        selectedNodeId: b1.id,
        hoveredNodeId: b1.id,
        editingNodeId: null,
        editingInitialText: '',
        editingReplaceAll: true,
        outlineOpen: false,
        legacyDetected: false,
        imeGuard: createImeGuardState(),
        externalDragPreview: {
          nodeId: b1.id,
          nodeText: b1.text,
          pointerX: 500,
          pointerY: 320,
          moved: true,
          dropTarget: { nodeId: b2.id, position: 'after' },
        },
      },
    })
    expect(draggingWrapper.find('.mm-add-handle').exists()).toBe(false)
    expect(draggingWrapper.find('.mm-drag-handle').exists()).toBe(false)
    expect(draggingWrapper.find('.mm-fold-pill:not(.collapsed)').exists()).toBe(false)
    expect(draggingWrapper.find('.mm-drag-floating-pill').exists()).toBe(true)
    draggingWrapper.unmount()
  })

  it('MindMapOutlineDrawer 支持节点定位与原地改字双向同步', async () => {
    const doc = createDefaultMindMapDoc(240, 220)
    const b1 = doc.root.children[0]!
    const wrapper = mount(MindMapOutlineDrawer, {
      props: { doc, selectedNodeId: doc.root.id },
    })

    const rows = wrapper.findAll('.mm-outline-row')
    expect(rows).toHaveLength(3)
    await rows[1]!.trigger('click')
    expect(wrapper.emitted('select')?.[0]).toEqual([b1.id])

    await rows[1]!.trigger('dblclick')
    const input = wrapper.get('.mm-outline-input')
    await input.setValue('小狮达巡检')
    await input.trigger('keydown', { key: 'Enter' })
    expect(wrapper.emitted('rename')?.[0]).toEqual([b1.id, '小狮达巡检'])
    wrapper.unmount()
  })

  it('DrawingCardPreview 正确渲染 L2+ 透明无框节点（不产生黑色边框）', () => {
    const sceneJson = JSON.stringify({
      elements: [
        {
          id: 'l2-node',
          type: 'rectangle',
          x: 100,
          y: 100,
          width: 120,
          height: 30,
          strokeColor: 'transparent',
          backgroundColor: 'transparent',
          strokeWidth: 0,
        },
      ],
      appState: { viewBackgroundColor: '#ffffff' },
      files: {},
    })
    const wrapper = mount(DrawingCardPreview, { props: { sceneJson } })
    const group = wrapper.get('svg g')
    expect(group.attributes('stroke')).toBe('none')
    expect(group.attributes('stroke-width')).toBe('0')
    wrapper.unmount()
  })
})
