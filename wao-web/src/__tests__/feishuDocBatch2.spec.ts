import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { nextTick } from 'vue'
import type { Editor } from '@tiptap/core'
import type { NodeViewProps } from '@tiptap/vue-3'
import { CellSelection } from '@tiptap/pm/tables'
import MarkdownEditor from '@/components/ui/MarkdownEditor.vue'
import MermaidNodeView from '@/components/ui/MermaidNodeView.vue'
import RichCardNodeView from '@/components/ui/RichCardNodeView.vue'
import {
  MERMAID_TEMPLATES,
  detectMermaidThemeMode,
  enhanceMermaidSvg,
  getMermaidThemeConfig,
} from '@/utils/mermaidTheme'
import {
  DRAWING_CARD_HEIGHT_MAX,
  DRAWING_CARD_HEIGHT_MIN,
  TABLE_CELL_BG_OPTIONS,
  normalizeTableCellAlign,
  normalizeTableCellBg,
  parseDrawingCardHeight,
} from '@/components/ui/tableCellStyle'
import {
  buildCodeLanguageOptions,
  filterCodeLanguageOptions,
} from '@/components/ui/codeHighlight'
import { fetchDrawing } from '@/api/drawings'

const mermaidInitializeMock = vi.fn()
const mermaidRenderMock = vi.fn(async (_id: string, source: string) => {
  if (source.includes('BROKEN_SYNTAX')) {
    throw new Error('Syntax error in text: unexpected token BROKEN_SYNTAX')
  }
  return {
    svg: `<svg viewBox="0 0 420 180" data-source-len="${source.length}"><rect width="420" height="180"/><text>${source.slice(0, 24)}</text></svg>`,
  }
})

vi.mock('mermaid', () => ({
  default: {
    initialize: mermaidInitializeMock,
    render: mermaidRenderMock,
  },
}))

vi.mock('@/api/drawings', () => ({
  fetchDrawing: vi.fn(),
  renameDrawing: vi.fn(),
  fetchDrawings: vi.fn(async () => []),
  createDrawing: vi.fn(),
}))

vi.mock('@excalidraw/excalidraw', () => ({
  exportToBlob: vi.fn(async () => new Blob(['png-data'], { type: 'image/png' })),
}))

enableAutoUnmount(afterEach)

function ensureJsdomRangeRects() {
  if (!Range.prototype.getClientRects) {
    Object.defineProperty(Range.prototype, 'getClientRects', {
      configurable: true,
      value: () => [],
    })
  }
  if (!Range.prototype.getBoundingClientRect) {
    Object.defineProperty(Range.prototype, 'getBoundingClientRect', {
      configurable: true,
      value: () => ({
        top: 100,
        right: 200,
        bottom: 120,
        left: 100,
        width: 100,
        height: 20,
        x: 100,
        y: 100,
        toJSON: () => ({}),
      }),
    })
  }
}

async function mountEditor(props: Record<string, unknown>) {
  ensureJsdomRangeRects()
  const w = mount(MarkdownEditor, {
    props: { modelValue: '', ...props } as never,
    attachTo: document.body,
  })
  await nextTick()
  await new Promise((resolve) => setTimeout(resolve, 0))
  return w
}

function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.replace('#', '')
  return [
    Number.parseInt(clean.slice(0, 2), 16),
    Number.parseInt(clean.slice(2, 4), 16),
    Number.parseInt(clean.slice(4, 6), 16),
  ]
}

function relativeLuminance(hex: string): number {
  const [r, g, b] = hexToRgb(hex).map((v) => {
    const s = v / 255
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!
}

function contrastRatio(fg: string, bg: string): number {
  const l1 = relativeLuminance(fg)
  const l2 = relativeLuminance(bg)
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05)
}

beforeEach(() => {
  vi.clearAllMocks()
  document.documentElement.removeAttribute('data-theme')
  document.documentElement.removeAttribute('data-wao-time')
  document.documentElement.removeAttribute('data-wao-theme')
})

afterEach(() => {
  vi.useRealTimers()
  document.documentElement.removeAttribute('data-theme')
  document.documentElement.removeAttribute('data-wao-time')
  document.documentElement.removeAttribute('data-wao-theme')
})

describe('Batch 2 · 1. Mermaid 左码右图实时预览、错误保底、三主题重绘与控制', () => {
  it('左码右图实时防抖预览、中文 IME 保护、语法错误保留上一帧可用图、三主题自动重绘', async () => {
    vi.useFakeTimers()
    const updateAttributes = vi.fn()
    const w = mount(MermaidNodeView, {
      props: {
        editor: { isEditable: true },
        node: { attrs: { source: 'flowchart LR\n  A[开始] --> B[完成]' } },
        updateAttributes,
      } as unknown as NodeViewProps,
      global: {
        stubs: {
          NodeViewWrapper: { template: '<div class="mermaid-wrap"><slot /></div>' },
        },
      },
      attachTo: document.body,
    })

    await flushPromises()
    expect(mermaidRenderMock).toHaveBeenCalledTimes(1)
    expect(w.find('.mermaid-svg svg').exists()).toBe(true)
    const firstSvgHtml = w.get('.mermaid-svg').html()

    // 进入左码右图分屏编辑态
    await w.get('button[aria-label="编辑 Mermaid 源码"]').trigger('click')
    await nextTick()
    const textarea = w.get<HTMLTextAreaElement>('textarea[aria-label="Mermaid 源码"]')

    // 中文 IME 组合输入期间不触发渲染
    await textarea.trigger('compositionstart')
    await textarea.setValue('flowchart LR\n  A[输入中] --> B[完成]')
    vi.advanceTimersByTime(400)
    await flushPromises()
    expect(mermaidRenderMock).toHaveBeenCalledTimes(1)

    // 组合结束后防抖渲染最新图形
    await textarea.trigger('compositionend')
    vi.advanceTimersByTime(300)
    await flushPromises()
    expect(mermaidRenderMock).toHaveBeenCalledTimes(2)
    expect(w.find('.mermaid-error-banner').exists()).toBe(false)
    const secondSvgHtml = w.get('.mermaid-svg').html()
    expect(secondSvgHtml).not.toBe(firstSvgHtml)

    // 输入语法错误时：展示内联提示，且严禁销毁上一帧可用图
    await textarea.setValue('flowchart LR\n  BROKEN_SYNTAX')
    vi.advanceTimersByTime(300)
    await flushPromises()
    expect(w.find('.mermaid-error-banner[role="alert"]').exists()).toBe(true)
    expect(w.get('.mermaid-error-banner').text()).toContain('已保留上一帧可用预览')
    expect(w.find('.mermaid-svg svg').exists()).toBe(true)
    expect(w.get('.mermaid-svg').html()).toBe(secondSvgHtml)

    // 切换三主题：深色 & 夜幕赛博自动重绘
    await textarea.setValue('flowchart LR\n  A[深色主题] --> B[高对比]')
    vi.advanceTimersByTime(300)
    await flushPromises()
    expect(w.find('.mermaid-error-banner').exists()).toBe(false)

    document.documentElement.dataset.theme = 'dark'
    await flushPromises()
    expect(detectMermaidThemeMode()).toBe('dark')
    expect(getMermaidThemeConfig('dark').darkMode).toBe(true)
    expect(mermaidInitializeMock).toHaveBeenLastCalledWith(
      expect.objectContaining({
        darkMode: true,
        themeVariables: expect.objectContaining({ background: '#181b22' }),
      }),
    )

    document.documentElement.dataset.waoTime = 'cyber'
    await flushPromises()
    expect(detectMermaidThemeMode()).toBe('cyber')
    expect(mermaidInitializeMock).toHaveBeenLastCalledWith(
      expect.objectContaining({
        darkMode: true,
        themeVariables: expect.objectContaining({ background: '#0d1428', primaryBorderColor: '#3ce6ff' }),
      }),
    )
    w.unmount()
  })

  it('支持缩放、全屏浮层（Esc 关闭并归还焦点）、导出 SVG 与 3 套模板单步撤销', async () => {
    const createObjectURL = vi.fn(() => 'blob:mermaid-svg')
    const revokeObjectURL = vi.fn()
    Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: createObjectURL })
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: revokeObjectURL })

    const w = await mountEditor({
      modelValue: '',
      document: {
        type: 'doc',
        content: [
          {
            type: 'mermaid',
            attrs: { source: 'flowchart TD\n  A[初版] --> B[节点]' },
          },
        ],
      },
      advanced: true,
      markdownLayout: true,
    })
    await flushPromises()
    const e = (w.vm as unknown as { editor: Editor }).editor

    // 缩放控制
    expect(w.get('button[aria-label="重置缩放为 100%"]').text()).toBe('100%')
    await w.get('button[aria-label="放大图表"]').trigger('click')
    expect(w.get('button[aria-label="重置缩放为 100%"]').text()).toBe('125%')
    await w.get('button[aria-label="缩小图表"]').trigger('click')
    expect(w.get('button[aria-label="重置缩放为 100%"]').text()).toBe('100%')

    // 导出 SVG
    await w.get('button[aria-label="导出 SVG"]').trigger('click')
    expect(createObjectURL).toHaveBeenCalledTimes(1)

    // 全屏查看 + Esc 关闭归还焦点
    const fullBtn = w.get('button[aria-label="全屏查看图表"]')
    ;(fullBtn.element as HTMLButtonElement).focus()
    await fullBtn.trigger('click')
    await nextTick()
    expect(document.querySelector('.mermaid-fullscreen-backdrop')).not.toBeNull()
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await nextTick()
    expect(document.querySelector('.mermaid-fullscreen-backdrop')).toBeNull()
    expect(document.activeElement).toBe(fullBtn.element)

    // 3 套模板下拉选择 + 单步撤销
    await w.get('button[aria-label="切换图表模板"]').trigger('click')
    await nextTick()
    const templateBtns = [...document.querySelectorAll<HTMLButtonElement>('.mermaid-template-item')]
    expect(templateBtns).toHaveLength(MERMAID_TEMPLATES.length)
    templateBtns[1]!.click() // 时序图
    await flushPromises()
    expect(e.getJSON().content?.[0]?.attrs?.source).toContain('sequenceDiagram')

    expect(e.commands.undo()).toBe(true)
    await flushPromises()
    expect(e.getJSON().content?.[0]?.attrs?.source).toContain('A[初版]')
    w.unmount()
  })
})

describe('Batch 2 · 2. 内嵌画板卡片（drawingCard）拖拽改高、悬停胶囊与 height 往返', () => {
  it('高度夹紧辅助函数在 180–960px 内精确约束', () => {
    expect(parseDrawingCardHeight(null)).toBeNull()
    expect(parseDrawingCardHeight(100)).toBe(DRAWING_CARD_HEIGHT_MIN)
    expect(parseDrawingCardHeight(1200)).toBe(DRAWING_CARD_HEIGHT_MAX)
    expect(parseDrawingCardHeight('420')).toBe(420)
  })

  it('底部拖拽改高持久化至 height 属性、支持单步撤销，且模板严禁 @mousedown.prevent', async () => {
    const richCardSource = readFileSync(
      resolve(__dirname, '../components/ui/RichCardNodeView.vue'),
      'utf8',
    )
    expect(richCardSource).not.toContain('@mousedown.prevent')
    expect(richCardSource).not.toContain('@mousedown.stop.prevent')

    vi.mocked(fetchDrawing).mockResolvedValue({
      id: 'dr-height',
      title: '架构图',
      sceneJson: '{"elements":[]}',
      revision: 1,
      createdAt: '',
      updatedAt: '',
    })
    Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: vi.fn(() => 'blob:dr-h') })
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: vi.fn() })

    const w = await mountEditor({
      modelValue: '',
      document: {
        type: 'doc',
        content: [
          {
            type: 'drawingCard',
            attrs: {
              id: 'dr-height',
              title: '架构图',
              snapshot: '/snap.png',
              url: '/drawings?drawing=dr-height',
            },
          },
        ],
      },
      advanced: true,
      markdownLayout: true,
    })
    await flushPromises()
    const e = (w.vm as unknown as { editor: Editor }).editor

    // 悬停轻操作胶囊 3 个按钮完整存在
    expect(w.find('button[aria-label="快速编辑画板"]').exists()).toBe(true)
    expect(w.find('button[aria-label="全屏放大画板"]').exists()).toBe(true)
    expect(w.find('button[aria-label="刷新画板预览"]').exists()).toBe(true)

    // 底部拖拽手柄平滑改高并持久化
    const preview = w.get('.drawing-preview').element as HTMLElement
    vi.spyOn(preview, 'getBoundingClientRect').mockReturnValue({
      top: 0,
      left: 0,
      right: 600,
      bottom: 260,
      width: 600,
      height: 260,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    })
    const handle = w.get('.drawing-resize-handle')
    handle.element.dispatchEvent(new MouseEvent('pointerdown', { button: 0, clientY: 260, bubbles: true }))
    window.dispatchEvent(new MouseEvent('pointermove', { clientY: 420, bubbles: true }))
    await nextTick()
    expect(w.get('.drawing-height-badge').text()).toContain('420 px')
    window.dispatchEvent(new MouseEvent('pointerup', { clientY: 420, bubbles: true }))
    await nextTick()

    expect(e.getJSON().content?.[0]?.attrs?.height).toBe(420)

    // Markdown + HTML 往返零丢失
    const serialized = e.getMarkdown()
    expect(serialized).toContain('data-height="420"')
    const html = e.getHTML()
    expect(html).toContain('data-height="420"')

    // 单步撤销回到默认高度
    expect(e.commands.undo()).toBe(true)
    await nextTick()
    expect(e.getJSON().content?.[0]?.attrs?.height).toBeNull()
    w.unmount()

    // 从序列化 Markdown 重开恢复 height = 420
    const reopened = await mountEditor({
      modelValue: serialized,
      advanced: true,
      markdownLayout: true,
    })
    await flushPromises()
    const reopenedEditor = (reopened.vm as unknown as { editor: Editor }).editor
    expect(reopenedEditor.getJSON().content?.[0]?.attrs?.height).toBe(420)
    expect(reopened.get('.drawing-preview').attributes('style')).toContain('420px')
    reopened.unmount()
  })

  it('悬停胶囊支持全屏放大查看与手动刷新', async () => {
    vi.mocked(fetchDrawing).mockResolvedValue({
      id: 'dr-cap',
      title: '胶囊画板',
      sceneJson: '{"elements":[]}',
      revision: 1,
      createdAt: '',
      updatedAt: '',
    })
    Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: vi.fn(() => 'blob:cap') })
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: vi.fn() })

    const w = mount(RichCardNodeView, {
      props: {
        editor: { isEditable: true },
        node: {
          attrs: { id: 'dr-cap', title: '胶囊画板', snapshot: '/cap.png', url: '/drawings?drawing=dr-cap' },
          type: { name: 'drawingCard' },
        },
        updateAttributes: vi.fn(),
      } as unknown as NodeViewProps,
      global: {
        stubs: {
          NodeViewWrapper: { template: '<div><slot /></div>' },
          SettingsDialogShell: { template: '<div class="dialog-stub"><slot /></div>' },
        },
      },
    })
    await flushPromises()
    expect(fetchDrawing).toHaveBeenCalledWith('dr-cap')
    vi.mocked(fetchDrawing).mockClear()

    await w.get('button[aria-label="刷新画板预览"]').trigger('click')
    await flushPromises()
    expect(vi.mocked(fetchDrawing).mock.calls).toEqual([['dr-cap']])

    await w.get('button[aria-label="全屏放大画板"]').trigger('click')
    await nextTick()
    expect(w.find('.dialog-stub img').attributes('src')).toBe('blob:cap')
    w.unmount()
  })
})

describe('Batch 2 · 3. D4 表格单元格 6 档柔色底纹 + 左/中/右对齐 + HTML 往返', () => {
  it('三主题 tokens.css 全部 5 档柔色底纹与正文文字对比度均 ≥ 4.5:1', () => {
    const css = readFileSync(resolve(__dirname, '../styles/tokens.css'), 'utf8')
    const blocks = [
      { name: 'light', fg: '#1a1c23', match: /\/\* Batch 2：表格 6 档柔色底纹[^*]*浅色[\s\S]*?--wao-table-cell-danger:\s*(#[0-9a-f]{6})/i },
      { name: 'dark', fg: '#e8e8e8', match: /\/\* Batch 2：表格 6 档柔色底纹[^*]*标准深色[\s\S]*?--wao-table-cell-danger:\s*(#[0-9a-f]{6})/i },
      { name: 'cyber', fg: '#edf4ff', match: /\/\* Batch 2：表格 6 档柔色底纹[^*]*夜幕赛博[\s\S]*?--wao-table-cell-danger:\s*(#[0-9a-f]{6})/i },
    ]
    const tokens = ['neutral', 'info', 'success', 'warning', 'danger'] as const
    for (const block of blocks) {
      const m = block.match.exec(css)
      expect(m, `${block.name} block`).not.toBeNull()
      for (const token of tokens) {
        const val = new RegExp(`--wao-table-cell-${token}:\\s*(#[0-9a-f]{6})`, 'i').exec(m![0])
        expect(val, `${block.name}:${token}`).not.toBeNull()
        const ratio = contrastRatio(block.fg, val![1]!)
        expect(ratio, `${block.name}:${token} (${val![1]}) contrast`).toBeGreaterThanOrEqual(4.5)
      }
    }
  })

  it('支持右键菜单与多选单元格浮条设置 6 档底纹和左/中/右对齐，HTML/Markdown 往返零丢失且可单步撤销', async () => {
    expect(TABLE_CELL_BG_OPTIONS).toHaveLength(6)
    expect(normalizeTableCellBg('blue')).toBe('blue')
    expect(normalizeTableCellBg('var(--wao-table-cell-success)')).toBe('green')
    expect(normalizeTableCellAlign('center')).toBe('center')

    const w = await mountEditor({ modelValue: '', advanced: true, markdownLayout: true })
    const e = (w.vm as unknown as { editor: Editor }).editor
    e.commands.insertTable({ rows: 2, cols: 3, withHeaderRow: true })
    await nextTick()

    const cellPositions: number[] = []
    e.state.doc.descendants((node, pos) => {
      if (node.type.name === 'tableCell' || node.type.name === 'tableHeader') {
        cellPositions.push(pos)
      }
    })
    expect(cellPositions).toHaveLength(6)

    // 1. 右键表头单元格设置柔和灰底纹 + 居中对齐
    await w.findAll('th')[0]!.trigger('contextmenu', { clientX: 120, clientY: 120 })
    await flushPromises()
    const ctxGray = document.querySelector<HTMLButtonElement>('.table-context-menu button[aria-label="单元格底纹：柔和灰"]')
    expect(ctxGray).not.toBeNull()
    ctxGray!.click()
    await nextTick()
    expect(w.findAll('th')[0]!.attributes('data-cell-bg')).toBe('gray')

    await w.findAll('th')[0]!.trigger('contextmenu', { clientX: 120, clientY: 120 })
    await flushPromises()
    const ctxCenter = document.querySelector<HTMLButtonElement>('.table-context-menu button[aria-label="居中对齐"]')
    expect(ctxCenter).not.toBeNull()
    ctxCenter!.click()
    await nextTick()
    expect(w.findAll('th')[0]!.attributes('data-cell-align')).toBe('center')

    // 2. 多选数据行单元格通过浮条展开 6 色底纹面板并设浅海蓝 + 右对齐
    e.view.focus()
    e.commands.setCellSelection({ anchorCell: cellPositions[3]!, headCell: cellPositions[4]! })
    await nextTick()
    await new Promise((r) => setTimeout(r, 320))

    const bgTrigger = document.querySelector<HTMLButtonElement>('button[aria-label="单元格底纹"]')
    expect(bgTrigger).not.toBeNull()
    bgTrigger!.click()
    await nextTick()
    const blueSwatch = document.querySelector<HTMLButtonElement>('.selection-style-panel button[aria-label="单元格底纹：浅海蓝"]')
    expect(blueSwatch).not.toBeNull()
    blueSwatch!.click()
    await nextTick()

    const rightAlignBtn = document.querySelector<HTMLButtonElement>('.selection-menu button[aria-label="右对齐"]')
    expect(rightAlignBtn).not.toBeNull()
    rightAlignBtn!.click()
    await nextTick()

    expect(w.findAll('td')[0]!.attributes('data-cell-bg')).toBe('blue')
    expect(w.findAll('td')[1]!.attributes('data-cell-bg')).toBe('blue')
    expect(w.findAll('td')[0]!.attributes('data-cell-align')).toBe('right')
    expect(w.findAll('td')[1]!.attributes('data-cell-align')).toBe('right')

    // 3. 验证 HTML 与 Markdown 往返零丢失
    const markdown = e.getMarkdown()
    expect(markdown).toContain('data-cell-bg="gray"')
    expect(markdown).toContain('data-cell-bg="blue"')
    expect(markdown).toContain('data-cell-align="center"')
    expect(markdown).toContain('data-cell-align="right"')

    // 单步撤销撤销右对齐
    expect(e.commands.undo()).toBe(true)
    await nextTick()
    expect(w.findAll('td')[0]!.attributes('data-cell-align')).toBeUndefined()
    expect(w.findAll('td')[0]!.attributes('data-cell-bg')).toBe('blue')
    w.unmount()

    // 从序列化 Markdown 重开恢复全部底纹与对齐
    const reopened = await mountEditor({ modelValue: markdown, advanced: true, markdownLayout: true })
    expect(reopened.findAll('th')[0]!.attributes('data-cell-bg')).toBe('gray')
    expect(reopened.findAll('th')[0]!.attributes('data-cell-align')).toBe('center')
    expect(reopened.findAll('td')[0]!.attributes('data-cell-bg')).toBe('blue')
    expect(reopened.findAll('td')[1]!.attributes('data-cell-bg')).toBe('blue')
    expect(reopened.findAll('td')[0]!.attributes('data-cell-align')).toBe('right')
    expect(reopened.findAll('td')[1]!.attributes('data-cell-align')).toBe('right')
    reopened.unmount()
  })
})

describe('Batch 2 · 4. D5 代码块可搜索语言下拉、单行折叠与纯视觉行号', () => {
  it('语言关键词搜索精准命中 ts / sql / sh / java / py / json，且短词 ts 不误命中 kotlin', () => {
    const options = buildCodeLanguageOptions()
    const tsHits = filterCodeLanguageOptions(options, 'ts')
    expect(tsHits[0]?.value).toBe('typescript')
    expect(tsHits.some((item) => item.value === 'kotlin')).toBe(false)
    expect(filterCodeLanguageOptions(options, 'sql')[0]?.value).toBe('sql')
    expect(filterCodeLanguageOptions(options, 'sh')[0]?.value).toBe('bash')
    expect(filterCodeLanguageOptions(options, 'java')[0]?.value).toBe('java')
    expect(filterCodeLanguageOptions(options, 'py')[0]?.value).toBe('python')
    expect(filterCodeLanguageOptions(options, 'json')[0]?.value).toBe('json')
  })

  it('L3 整改回归：SVG 边标签隔断、Mermaid 禁拖拽角标、表格选区防串色与展开激活态、折叠态点击行号/换行自动展开、语言滚动渐隐', async () => {
    // P1-1: Mermaid SVG 内联隔断样式（导出 SVG 同步生效）
    const sampleSvg = '<svg viewBox="0 0 200 100" style="max-width:200px"><g class="edgeLabel"><rect class="background" opacity="0.5"/><text>是</text></g></svg>'
    const enhancedDark = enhanceMermaidSvg(sampleSvg, 'dark')
    expect(enhancedDark).toContain('fill:#181b22')
    expect(enhancedDark).toContain('paint-order:stroke')
    expect(enhancedDark).toContain('fill-opacity="1"')
    const enhancedCyber = enhanceMermaidSvg(sampleSvg, 'cyber')
    expect(enhancedCyber).toContain('fill:#0d1428')

    // P2-1: Mermaid 代码输入框禁用原生 resize 角标
    const mermaidSrc = readFileSync(resolve(__dirname, '../components/ui/MermaidNodeView.vue'), 'utf8')
    expect(mermaidSrc).toContain('resize: none;')
    expect(mermaidSrc).not.toContain('resize: vertical;')

    // P0-1 & P1-2: 表格多选防 ::selection 串色、带底纹格使用内描边选框、浮条展开态激活高亮
    const mdSrc = readFileSync(resolve(__dirname, '../components/ui/MarkdownEditor.vue'), 'utf8')
    expect(mdSrc).toContain('.md-body :deep(.selectedCell *::selection) { background: transparent; color: var(--wao-text); }')
    expect(mdSrc).toContain('.md-body :deep(.selectedCell:not([data-cell-bg]))::after')
    expect(mdSrc).toContain('.md-body :deep(.selectedCell[data-cell-bg])::after')
    expect(mdSrc).toContain('box-shadow:var(--wao-table-selected-ring)')
    expect(mdSrc).toContain('.selection-menu button[aria-expanded="true"]')

    // P2-3 & P1-3: 折叠态点击自动换行 / 行号自动展开；未过滤语言列表挂载溢出渐隐包装
    const w = await mountEditor({
      modelValue: '```ts\nconst longLine = "abc"\nconst second = "def"\n```',
      advanced: true,
    })
    await w.get('button[aria-label="折叠代码块"]').trigger('click')
    await nextTick()
    expect(w.find('.code-collapsed-bar').exists()).toBe(true)

    await w.get('button[aria-label="自动换行"]').trigger('click')
    await nextTick()
    expect(w.find('.code-collapsed-bar').exists()).toBe(false)
    expect(w.get('.wao-code-block').classes()).toContain('code-wrap')

    await w.get('button[aria-label="折叠代码块"]').trigger('click')
    await nextTick()
    expect(w.find('.code-collapsed-bar').exists()).toBe(true)

    await w.get('button[aria-label="显示行号"]').trigger('click')
    await nextTick()
    expect(w.find('.code-collapsed-bar').exists()).toBe(false)
    expect(w.findAll('.code-line-number')).toHaveLength(2)

    // 打开未过滤语言列表，模拟可滚动高度并触发滚动提示更新
    await w.get('button[aria-label="代码语言"]').trigger('click')
    await nextTick()
    const listEl = document.querySelector<HTMLElement>('.code-lang-list')!
    const wrapEl = document.querySelector<HTMLElement>('.code-lang-list-wrap')!
    expect(listEl).not.toBeNull()
    expect(wrapEl).not.toBeNull()
    Object.defineProperty(listEl, 'scrollHeight', { configurable: true, value: 640 })
    Object.defineProperty(listEl, 'clientHeight', { configurable: true, value: 190 })
    Object.defineProperty(listEl, 'scrollTop', { configurable: true, value: 0 })
    listEl.dispatchEvent(new Event('scroll'))
    await nextTick()
    expect(wrapEl.classList.contains('has-more-below')).toBe(true)

    Object.defineProperty(listEl, 'scrollTop', { configurable: true, value: 450 })
    listEl.dispatchEvent(new Event('scroll'))
    await nextTick()
    expect(wrapEl.classList.contains('has-more-below')).toBe(false)
    w.unmount()
  })

  it('支持可搜索语言下拉（含 IME/Esc/外部点击）、单行折叠不破序列化、纯视觉行号且复制绝对不带行号', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })

    const code = 'const a = 1\nconst b = 2\nconst c = a + b\nconsole.log(c)'
    const w = await mountEditor({
      modelValue: `\`\`\`javascript\n${code}\n\`\`\``,
      advanced: true,
    })
    const e = (w.vm as unknown as { editor: Editor }).editor
    const originalJson = e.getJSON()
    const originalMd = e.getMarkdown()

    // 1. 打开可搜索语言下拉，IME 期间按 Enter 不误选，输入 ts 回车切为 typescript
    const langTrigger = w.get('button[aria-label="代码语言"]')
    expect(langTrigger.text()).toContain('JavaScript')
    await langTrigger.trigger('click')
    await nextTick()

    const searchInput = document.querySelector<HTMLInputElement>('.code-lang-search')!
    expect(searchInput).not.toBeNull()

    // IME 保护
    searchInput.dispatchEvent(new Event('compositionstart', { bubbles: true }))
    searchInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    await nextTick()
    expect(document.querySelector('.code-lang-dropdown')).not.toBeNull()
    searchInput.dispatchEvent(new Event('compositionend', { bubbles: true }))

    // 输入 ts 过滤并用方向键 + 回车秒选 TypeScript
    searchInput.value = 'ts'
    searchInput.dispatchEvent(new Event('input', { bubbles: true }))
    await nextTick()
    const filtered = [...document.querySelectorAll('.code-lang-option')]
    expect(filtered[0]?.textContent).toContain('TypeScript')
    searchInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    await nextTick()
    expect(document.querySelector('.code-lang-dropdown')).toBeNull()
    expect(e.getJSON().content?.[0]?.attrs?.language).toBe('typescript')
    expect(w.get('button[aria-label="代码语言"]').text()).toContain('TypeScript')

    // Esc 关闭下拉并归还焦点
    await langTrigger.trigger('click')
    await nextTick()
    document.querySelector<HTMLInputElement>('.code-lang-search')!.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
    )
    await nextTick()
    expect(document.querySelector('.code-lang-dropdown')).toBeNull()
    expect(document.activeElement).toBe(langTrigger.element)

    // 撤销语言改动回到 javascript
    expect(e.commands.undo()).toBe(true)
    await nextTick()
    expect(e.getJSON()).toEqual(originalJson)

    // 2. 开启纯视觉行号：4 行代码对应 4 个行号，复制绝对不带行号
    await w.get('button[aria-label="显示行号"]').trigger('click')
    await nextTick()
    const lineNums = w.findAll('.code-line-number').map((el) => el.text().trim())
    expect(lineNums).toEqual(['1', '2', '3', '4'])

    await w.get('button[aria-label="复制代码"]').trigger('click')
    await flushPromises()
    expect(writeText).toHaveBeenCalledWith(code)
    expect(writeText.mock.calls[0]?.[0]).not.toMatch(/^\s*1\s/)
    expect(e.getMarkdown()).toBe(originalMd)
    expect(e.getHTML()).not.toContain('code-line-number')

    // 3. 长代码块单行折叠与展开：显示「语言 · 共 4 行 · 展开查看」，不破坏序列化
    await w.get('button[aria-label="折叠代码块"]').trigger('click')
    await nextTick()
    const bar = w.get('.code-collapsed-bar')
    expect(bar.text()).toContain('JavaScript · 共 4 行 · 展开查看')
    expect(e.getMarkdown()).toBe(originalMd)
    expect(e.getJSON()).toEqual(originalJson)

    // 点击摘要条流畅展开
    await bar.trigger('click')
    await nextTick()
    expect(w.find('.code-collapsed-bar').exists()).toBe(false)
    expect(w.get('pre code').text()).toBe(code)
    w.unmount()
  })
})
