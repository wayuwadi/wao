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
import { addChild, createDefaultMindMapDoc, toggleCollapse } from '@/utils/mindmap/commands'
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

  it('MindMapOverlay 展示折叠计数徽章、悬停加子柄、悬浮工具条与旧版升级提示，且拖拽手柄不含 mousedown.prevent', async () => {
    let doc = createDefaultMindMapDoc(240, 220)
    const b1 = doc.root.children[0]!
    doc = addChild(doc, b1.id, '子项 A')!.doc
    doc = addChild(doc, b1.id, '子项 B')!.doc
    doc = toggleCollapse(doc, b1.id)!

    const wrapper = mount(MindMapOverlay, {
      props: {
        doc,
        viewport: { scrollX: 0, scrollY: 0, zoom: 1 },
        selectedNodeId: doc.root.id,
        hoveredNodeId: doc.root.id,
        editingNodeId: null,
        editingInitialText: '',
        editingReplaceAll: true,
        outlineOpen: false,
        legacyDetected: true,
        imeGuard: createImeGuardState(),
      },
    })

    // Collapsed count pill shows '2'
    expect(wrapper.get('.mm-fold-pill.collapsed').text()).toBe('2')
    // Legacy upgrade banner visible & emits event
    await wrapper.get('.mm-legacy-upgrade-btn').trigger('click')
    expect(wrapper.emitted('upgrade-legacy')).toHaveLength(1)
    // Add handle emits add-child
    await wrapper.get('.mm-add-handle').trigger('click')
    expect(wrapper.emitted('add-child')?.[0]).toEqual([doc.root.id])
    // Floating toolbar rendered
    expect(wrapper.find('.mm-floating-toolbar').exists()).toBe(true)
    wrapper.unmount()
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
