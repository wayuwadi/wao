// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'

const fetchFeishuApiUsageMock = vi.hoisted(() => vi.fn())

vi.mock('@excalidraw/excalidraw', () => ({
  convertToExcalidrawElements: vi.fn(),
  newElementWith: vi.fn(),
}))

vi.mock('@/api/system', () => ({
  fetchFeishuApiUsage: (...args: unknown[]) => fetchFeishuApiUsageMock(...args),
}))

import FeishuApiUsagePanel from '@/components/FeishuApiUsagePanel.vue'
import DrawingTableDialog from '@/components/drawings/DrawingTableDialog.vue'
import DrawingTextLinkDialog from '@/components/drawings/DrawingTextLinkDialog.vue'
import DrawingHtmlDialog from '@/components/drawings/DrawingHtmlDialog.vue'
import MindMapOutlineDrawer from '@/components/drawings/MindMapOutlineDrawer.vue'
import { emptyTable, type TableData } from '@/utils/drawingTable'
import { createDefaultMindMapDoc } from '@/utils/mindmap/commands'

const TARGET_FILES = [
  'components/FeishuApiUsagePanel.vue',
  'components/drawings/DrawingTableDialog.vue',
  'components/drawings/DrawingTextLinkDialog.vue',
  'components/drawings/DrawingHtmlDialog.vue',
  'components/drawings/MindMapOutlineDrawer.vue',
] as const

const readSrc = (rel: string) => readFileSync(resolve(__dirname, '..', rel), 'utf8')

const shellStub = {
  props: ['title', 'description', 'closeDisabled', 'appearance'],
  emits: ['close'],
  template: `
    <div class="dialog-shell" :data-appearance="appearance" :data-description="description ?? ''">
      <h2>{{ title }}</h2>
      <p v-if="description" class="shell-desc">{{ description }}</p>
      <slot />
      <div class="shell-footer"><slot name="footer" /></div>
    </div>
  `,
}

describe('E47 画板编辑弹窗/大纲抽屉与飞书用量面板减噪升级', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    document.body.innerHTML = ''
  })

  afterEach(() => {
    vi.restoreAllMocks()
    document.body.innerHTML = ''
  })

  it('源码红线：5 目标文件均 0 backdrop-filter、0 infinite 无限动画，3 弹窗均采用紧凑外壳且大纲选中退回中性态', () => {
    for (const rel of TARGET_FILES) {
      const src = readSrc(rel)
      expect(src, `${rel} 不得包含 backdrop-filter`).not.toMatch(/(?:-webkit-)?backdrop-filter\s*:/i)
      expect(src, `${rel} 不得包含 infinite 无限动画`).not.toMatch(/\binfinite\b/i)
    }

    for (const dialog of TARGET_FILES.slice(1, 4)) {
      expect(readSrc(dialog), `${dialog} 应使用 appearance="compact"`).toContain('appearance="compact"')
    }

    expect(readSrc(TARGET_FILES[1])).not.toContain('可从 Excel 或飞书表格直接粘贴')
    const outlineSrc = readSrc(TARGET_FILES[4])
    expect(outlineSrc).not.toContain('var(--wao-primary-soft)')
    expect(outlineSrc).not.toContain('var(--wao-primary-text)')
  })

  it('FeishuApiUsagePanel：紧凑 1 行抬头 + 1 行摘要，长篇说明默认折叠进 <details>', async () => {
    fetchFeishuApiUsageMock.mockResolvedValueOnce([
      {
        endpoint: 'GET /open-apis/im/v1/messages',
        requests: 28,
        firstObservedAt: '2026-12-30T08:00:00',
        lastObservedAt: '2026-12-31T10:00:00',
      },
    ])

    const wrapper = mount(FeishuApiUsagePanel)
    await flushPromises()

    expect(wrapper.get('.usage-title').text()).toBe('飞书 API 调用统计')
    expect(wrapper.get('.usage-refresh').text()).toBe('刷新统计')
    expect(wrapper.get('.usage-summary').text()).toContain('28 次出站尝试')
    expect(wrapper.findAll('.wao-button--primary')).toHaveLength(0)

    const details = wrapper.get('details.usage-notes').element as HTMLDetailsElement
    expect(details.open).toBe(false)
    expect(wrapper.get('details.usage-notes summary').text()).toBe('统计口径说明')
    expect(wrapper.findAll('details.usage-notes .usage-notes-body p')).toHaveLength(3)

    wrapper.unmount()
  })

  it('DrawingTableDialog：无冗余副标题、单焦点品牌蓝、自动聚焦、Esc 关闭、⌘/Ctrl+Enter 确认及卸载清理', async () => {
    const addSpy = vi.spyOn(window, 'addEventListener')
    const removeSpy = vi.spyOn(window, 'removeEventListener')
    const onClose = vi.fn()
    const onApply = vi.fn()
    const data = emptyTable()

    const wrapper = mount(DrawingTableDialog, {
      attachTo: document.body,
      props: {
        modelValue: data,
        start: [0, 0],
        editing: false,
        error: '',
        'onUpdate:modelValue': (value: TableData) => {
          void wrapper.setProps({ modelValue: value })
        },
        onClose,
        onApply,
      },
      global: { stubs: { SettingsDialogShell: shellStub } },
    })

    await flushPromises()
    expect(wrapper.find('.shell-desc').exists()).toBe(false)
    expect(wrapper.findAll('button.wao-button--primary')).toHaveLength(1)
    expect(document.activeElement).toBe(wrapper.get('textarea').element)

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, cancelable: true }))
    expect(onApply).toHaveBeenCalledTimes(1)

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }))
    expect(onClose).toHaveBeenCalledTimes(1)

    const added = addSpy.mock.calls.filter(([type]) => type === 'keydown').length
    wrapper.unmount()
    const removed = removeSpy.mock.calls.filter(([type]) => type === 'keydown').length
    expect(removed).toBeGreaterThanOrEqual(added)

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }))
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('DrawingTextLinkDialog：单焦点品牌蓝、打开自动聚焦链接输入、Esc 关闭与 ⌘/Ctrl+Enter 快捷确认', async () => {
    const onClose = vi.fn()
    const onApply = vi.fn()
    const wrapper = mount(DrawingTextLinkDialog, {
      attachTo: document.body,
      props: {
        styleValue: { source: '点击查看项目文档', runs: [] },
        start: 0,
        end: 8,
        onClose,
        onApply,
      },
      global: { stubs: { SettingsDialogShell: shellStub } },
    })

    await flushPromises()
    expect(wrapper.find('.shell-desc').exists()).toBe(false)
    expect(wrapper.findAll('button.wao-button--primary')).toHaveLength(1)
    expect(document.activeElement).toBe(wrapper.get('input[type="url"]').element)

    await wrapper.get('input[type="url"]').setValue('https://wao.example/docs')
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', metaKey: true, cancelable: true }))
    expect(onApply).toHaveBeenCalledWith(0, 8, 'https://wao.example/docs')

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }))
    expect(onClose).toHaveBeenCalledTimes(1)

    wrapper.unmount()
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }))
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('DrawingHtmlDialog：模式切换为中性态仅主确认按钮品牌蓝、自动聚焦、Esc 关闭与 ⌘/Ctrl+Enter 快捷确认', async () => {
    const onClose = vi.fn()
    const onApply = vi.fn()
    const wrapper = mount(DrawingHtmlDialog, {
      attachTo: document.body,
      props: {
        initial: { link: '' },
        onClose,
        onApply,
      },
      global: { stubs: { SettingsDialogShell: shellStub } },
    })

    await flushPromises()
    expect(wrapper.find('.shell-desc').exists()).toBe(false)
    // 严格单焦点：仅「嵌入画板」为品牌蓝
    const primaries = wrapper.findAll('button.wao-button--primary')
    expect(primaries).toHaveLength(1)
    expect(primaries[0]!.text()).toContain('嵌入画板')

    // 切换到「网址」模式自动聚焦地址输入框，并支持 ⌘/Ctrl + Enter 快捷确认
    const urlTab = wrapper.findAll('[role="tab"]').find((b) => b.text() === '网址')!
    await urlTab.trigger('click')
    await flushPromises()
    const urlInput = wrapper.get('input[placeholder*="https://"]')
    expect(document.activeElement).toBe(urlInput.element)

    await urlInput.setValue('https://demo.example/report#C01')
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, cancelable: true }))
    await flushPromises()
    expect(onApply).toHaveBeenCalledWith({ link: 'https://demo.example/report#C01' })

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }))
    expect(onClose).toHaveBeenCalledTimes(1)

    wrapper.unmount()
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }))
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('MindMapOutlineDrawer：精简筛选控件、Esc 关闭抽屉与卸载清理监听器', async () => {
    const addSpy = vi.spyOn(window, 'addEventListener')
    const removeSpy = vi.spyOn(window, 'removeEventListener')
    const doc = createDefaultMindMapDoc(240, 220)
    const onClose = vi.fn()

    const wrapper = mount(MindMapOutlineDrawer, {
      attachTo: document.body,
      props: {
        doc,
        selectedNodeId: doc.root.children[0]!.id,
        onClose,
      },
    })

    expect(wrapper.findAll('.mm-outline-row')).toHaveLength(3)

    // 搜索过滤节点
    const search = wrapper.get('.mm-outline-search-input')
    await search.setValue(doc.root.children[0]!.text)
    expect(wrapper.findAll('.mm-outline-row')).toHaveLength(1)
    await wrapper.get('.mm-outline-clear-btn').trigger('click')
    expect(wrapper.findAll('.mm-outline-row')).toHaveLength(3)

    // 原地编辑态按 Esc 先退出编辑，不关闭抽屉
    await wrapper.findAll('.mm-outline-row')[1]!.trigger('dblclick')
    expect(wrapper.find('.mm-outline-input').exists()).toBe(true)
    await wrapper.get('.mm-outline-input').trigger('keydown', { key: 'Escape' })
    expect(wrapper.find('.mm-outline-input').exists()).toBe(false)
    expect(onClose).not.toHaveBeenCalled()

    // 非编辑态按 Esc 关闭抽屉
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }))
    expect(onClose).toHaveBeenCalledTimes(1)

    const added = addSpy.mock.calls.filter(([type]) => type === 'keydown').length
    wrapper.unmount()
    const removed = removeSpy.mock.calls.filter(([type]) => type === 'keydown').length
    expect(removed).toBeGreaterThanOrEqual(added)

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }))
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})
