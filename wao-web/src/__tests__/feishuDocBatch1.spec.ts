import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { nextTick } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import type { Editor } from '@tiptap/core'
import { BubbleMenu } from '@tiptap/vue-3/menus'
import MarkdownEditor from '@/components/ui/MarkdownEditor.vue'
import QuickNoteModal from '@/components/overlays/QuickNoteModal.vue'
import NoteComposer from '@/components/notes/NoteComposer.vue'
import {
  DOC_HIGHLIGHT_COLORS,
  DOC_PASTE_COLORS,
  DOC_TEXT_COLORS,
  themedHighlightColor,
  themedTextColor,
} from '@/components/ui/docPalette'
import { looksLikeMarkdown, singleHttpUrl } from '@/utils/markdownPaste'
import { isBlockGripClick } from '@/utils/editorBlockActions'
import { useSessionStore } from '@/stores/session'

enableAutoUnmount(afterEach)
afterEach(() => {
  vi.useRealTimers()
})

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
      value: () => ({ top: 100, right: 200, bottom: 120, left: 100, width: 100, height: 20, x: 100, y: 100 }),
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

function makePasteEvent(data: Record<string, string>) {
  const clipboardData = {
    files: [] as File[],
    getData: (type: string) => data[type] ?? '',
  }
  const event = Object.assign(new Event('paste', { bubbles: true, cancelable: true }), {
    clipboardData,
  })
  return event as unknown as ClipboardEvent
}

describe('Batch 1 · 1.1 左缘 6 点手柄单击弹块操作菜单', () => {
  it('按位移阈值精准区分单击与拖拽', () => {
    expect(isBlockGripClick({ x: 10, y: 20 }, { x: 12, y: 23 })).toBe(true)
    expect(isBlockGripClick({ x: 10, y: 20 }, { x: 18, y: 20 })).toBe(false)
    expect(isBlockGripClick(null, { x: 100, y: 100 })).toBe(true)
  })

  it('单击 6 点手柄弹出块操作菜单，支持转类型、复制、上下移、删除与 Esc 关闭，拖拽不弹菜单', async () => {
    const w = await mountEditor({
      modelValue: '第一段正文\n\n第二段正文',
      advanced: true,
      allowH1: true,
    })
    const e = (w.vm as unknown as { editor: Editor }).editor
    const dragHandle = w.findComponent({ name: 'DragHandleVue' })
    dragHandle.props('onNodeChange')({ node: e.state.doc.child(0), pos: 0 })
    await nextTick()

    const grip = w.get('.block-grip')
    // 模拟大幅度拖拽移动：不应弹出菜单
    grip.element.dispatchEvent(new MouseEvent('pointerdown', { button: 0, clientX: 10, clientY: 10, bubbles: true }))
    grip.element.dispatchEvent(new MouseEvent('pointerup', { button: 0, clientX: 40, clientY: 10, bubbles: true }))
    await grip.trigger('click')
    await nextTick()
    expect(document.querySelector('.block-action-menu')).toBeNull()

    // 模拟单击（位移 ≤ 5px）：弹出块操作菜单
    grip.element.dispatchEvent(new MouseEvent('pointerdown', { button: 0, clientX: 10, clientY: 10, bubbles: true }))
    grip.element.dispatchEvent(new MouseEvent('pointerup', { button: 0, clientX: 11, clientY: 11, bubbles: true }))
    await grip.trigger('click')
    await nextTick()

    const menu = document.querySelector('.block-action-menu')
    expect(menu).not.toBeNull()
    // 第一块时「上移」禁用灰置，「下移」可用
    const moveUpBtn = [...document.querySelectorAll<HTMLButtonElement>('.block-op-item')].find((b) =>
      b.textContent?.includes('上移'),
    )!
    const moveDownBtn = [...document.querySelectorAll<HTMLButtonElement>('.block-op-item')].find((b) =>
      b.textContent?.includes('下移'),
    )!
    expect(moveUpBtn.disabled).toBe(true)
    expect(moveDownBtn.disabled).toBe(false)

    // 转换为二级标题
    const h2Btn = [...document.querySelectorAll<HTMLButtonElement>('.block-convert-item')].find((b) =>
      b.textContent?.includes('二级标题'),
    )!
    h2Btn.click()
    await nextTick()
    expect(e.state.doc.child(0).type.name).toBe('heading')
    expect(e.state.doc.child(0).attrs.level).toBe(2)
    expect(e.state.doc.child(0).textContent).toBe('第一段正文')

    // 单步撤销回到段落
    expect(e.commands.undo()).toBe(true)
    expect(e.state.doc.child(0).type.name).toBe('paragraph')

    // 下移第一块
    dragHandle.props('onNodeChange')({ node: e.state.doc.child(0), pos: 0 })
    await grip.trigger('click')
    await nextTick()
    const moveDown2 = [...document.querySelectorAll<HTMLButtonElement>('.block-op-item')].find((b) =>
      b.textContent?.includes('下移'),
    )!
    moveDown2.click()
    await nextTick()
    expect(e.state.doc.child(0).textContent).toBe('第二段正文')
    expect(e.state.doc.child(1).textContent).toBe('第一段正文')

    // 复制块
    dragHandle.props('onNodeChange')({ node: e.state.doc.child(0), pos: 0 })
    await grip.trigger('click')
    await nextTick()
    const dupBtn = [...document.querySelectorAll<HTMLButtonElement>('.block-op-item')].find((b) =>
      b.textContent?.includes('复制块'),
    )!
    dupBtn.click()
    await nextTick()
    expect(e.state.doc.childCount).toBe(3)
    expect(e.state.doc.child(1).textContent).toBe('第二段正文')

    // 删除块并可撤销
    dragHandle.props('onNodeChange')({ node: e.state.doc.child(0), pos: 0 })
    await grip.trigger('click')
    await nextTick()
    const delBtn = [...document.querySelectorAll<HTMLButtonElement>('.block-op-item.danger')][0]!
    delBtn.click()
    await nextTick()
    expect(e.state.doc.childCount).toBe(2)
    expect(e.commands.undo()).toBe(true)
    expect(e.state.doc.childCount).toBe(3)

    // Esc 关闭菜单
    dragHandle.props('onNodeChange')({ node: e.state.doc.child(0), pos: 0 })
    await grip.trigger('click')
    await nextTick()
    expect(document.querySelector('.block-action-menu')).not.toBeNull()
    document.querySelector('.wao-popover')?.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
    )
    await nextTick()
    expect(document.querySelector('.block-action-menu')).toBeNull()
  })
})

describe('Batch 1 · 1.2 三主题 6 色柔和文字/荧光高亮与划词快切', () => {
  it('tokens.css 定义浅色/深色/夜幕赛博三套 6 色文字、6 色高亮、4 套提示块与智能粘贴胶囊 Token', () => {
    const css = readFileSync(resolve(process.cwd(), 'src/styles/tokens.css'), 'utf8')
    for (const key of ['gray', 'blue', 'green', 'amber', 'red', 'purple']) {
      expect(css.match(new RegExp(`--wao-doc-text-${key}:`, 'g'))?.length).toBeGreaterThanOrEqual(3)
      expect(css.match(new RegExp(`--wao-doc-highlight-${key}:`, 'g'))?.length).toBeGreaterThanOrEqual(3)
    }
    for (const kind of ['info', 'success', 'warning', 'danger']) {
      expect(css.match(new RegExp(`--wao-doc-callout-${kind}-bg:`, 'g'))?.length).toBeGreaterThanOrEqual(3)
    }
    expect(css.match(/--wao-doc-toast-bg:/g)?.length).toBeGreaterThanOrEqual(3)
  })

  it('划词浮条提供 6 色文字 + 6 色高亮色板与段落/标题快切，兼容 PASTE_COLORS 往返', async () => {
    expect(DOC_TEXT_COLORS).toHaveLength(6)
    expect(DOC_HIGHLIGHT_COLORS).toHaveLength(6)
    expect(themedTextColor('#245bdb')).toBe('var(--wao-doc-text-blue, #245bdb)')
    expect(themedHighlightColor('#dbeafe')).toBe('var(--wao-doc-highlight-blue, #dbeafe)')
    expect(DOC_PASTE_COLORS.has('#dbeafe')).toBe(true)
    expect(DOC_PASTE_COLORS.has('#245bdb')).toBe(true)

    setActivePinia(createPinia())
    const w = await mountEditor({
      modelValue: '这是一段需要标记重点的文档内容',
      advanced: true,
      allowH1: true,
      polishable: true,
      linkControls: true,
    })
    const e = (w.vm as unknown as { editor: Editor }).editor
    e.view.focus()
    e.commands.setTextSelection({ from: 1, to: 10 })
    await nextTick()
    await new Promise((r) => setTimeout(r, 320))

    // 不再存在旧版写死的单色粉红高亮按钮
    expect(document.querySelector('.selection-highlight')).toBeNull()

    // 打开 6 色色板并设置蓝色文字 + 琥珀荧光高亮
    const colorBtn = document.querySelector<HTMLButtonElement>('.selection-color-trigger')!
    expect(colorBtn).not.toBeNull()
    colorBtn.click()
    await nextTick()

    const blueTextBtn = document.querySelector<HTMLButtonElement>('[aria-label="文字颜色 蓝色"]')!
    const amberHlBtn = document.querySelector<HTMLButtonElement>('[aria-label="高亮颜色 琥珀"]')!
    expect(blueTextBtn).not.toBeNull()
    expect(amberHlBtn).not.toBeNull()
    blueTextBtn.click()
    amberHlBtn.click()
    await nextTick()

    const html = e.getHTML()
    expect(html).toContain('data-text-color="#245bdb"')
    expect(html).toContain('var(--wao-doc-text-blue, #245bdb)')
    expect(html).toContain('data-color="#feead2"')
    expect(html).toContain('var(--wao-doc-highlight-amber, #feead2)')

    // 划词左侧快切下拉切为 H2
    const blockBtn = document.querySelector<HTMLButtonElement>('.selection-block-trigger')!
    blockBtn.click()
    await nextTick()
    const h2Item = [...document.querySelectorAll<HTMLButtonElement>('.sel-block-item')].find((b) =>
      b.textContent?.includes('二级标题'),
    )!
    h2Item.click()
    await nextTick()
    expect(e.state.doc.child(0).type.name).toBe('heading')
    expect(e.state.doc.child(0).attrs.level).toBe(2)
  })
})

describe('Batch 1 · 1.3 Callout 斜杠收口与就地切换 4 套语义色', () => {
  it('/ 斜杠菜单只保留 1 项提示块，点击左上角图标就地切 4 色不丢正文且单步可撤销', async () => {
    const w = await mountEditor({
      modelValue: '',
      advanced: true,
      document: {
        type: 'doc',
        content: [
          {
            type: 'callout',
            attrs: { kind: 'info' },
            content: [{ type: 'paragraph', content: [{ type: 'text', text: '重要说明不可丢失' }] }],
          },
        ],
      },
    })
    const e = (w.vm as unknown as { editor: Editor }).editor
    const actions = (w.vm as unknown as { slashActions: { id: string; label: string }[] }).slashActions
    const calloutItems = actions.filter((a) => a.id.includes('callout'))
    expect(calloutItems).toHaveLength(1)
    expect(calloutItems[0]!.label).toBe('提示块')

    expect(w.get('aside[data-callout="info"]').text()).toContain('重要说明不可丢失')
    await w.get('.wao-callout-trigger').trigger('click')
    await nextTick()

    const choices = document.querySelectorAll<HTMLButtonElement>('.wao-callout-choice')
    expect(choices).toHaveLength(4)
    const warnChoice = [...choices].find((b) => b.textContent?.includes('注意'))!
    warnChoice.click()
    await nextTick()

    expect(w.get('aside[data-callout="warning"]').text()).toContain('重要说明不可丢失')
    expect(e.state.doc.child(0).attrs.kind).toBe('warning')
    expect(e.state.doc.child(0).textContent).toBe('重要说明不可丢失')

    // 单步撤销回到 info
    expect(e.commands.undo()).toBe(true)
    await nextTick()
    expect(e.state.doc.child(0).attrs.kind).toBe('info')
    expect(e.state.doc.child(0).textContent).toBe('重要说明不可丢失')
  })
})

describe('Batch 1 · 1.4 D1 纯文本 Markdown 智能粘贴与 4 秒改回纯文本', () => {
  it('精准识别 Markdown 结构特征，不误判普通短句与纯 URL', () => {
    expect(looksLikeMarkdown('## 发布清单\n- [ ] 检查三主题')).toBe(true)
    expect(looksLikeMarkdown('- 第一项\n- 第二项')).toBe(true)
    expect(looksLikeMarkdown('1. 步骤一\n2. 步骤二')).toBe(true)
    expect(looksLikeMarkdown('> 一段引用')).toBe(true)
    expect(looksLikeMarkdown('```ts\nconst a = 1\n```')).toBe(true)
    expect(looksLikeMarkdown('| 列1 | 列2 |\n| --- | --- |\n| A | B |')).toBe(true)
    expect(looksLikeMarkdown('请重点关注 **发布门禁**')).toBe(true)
    expect(looksLikeMarkdown('查看 [文档](https://wao.wayuwa.cn/kb)')).toBe(true)

    expect(looksLikeMarkdown('今天下午三点开会，记得带上文档。')).toBe(false)
    expect(looksLikeMarkdown('https://wao.wayuwa.cn/kb/spec')).toBe(false)
    expect(looksLikeMarkdown('- 好的')).toBe(false)
  })

  it('纯文本 Markdown 自动排版并弹出 4 秒轻胶囊，点击改回纯文本或单步撤销均无损退回，悬停暂停计时', async () => {
    const w = await mountEditor({ modelValue: '', advanced: true })
    vi.useFakeTimers()
    try {
      const e = (w.vm as unknown as { editor: Editor }).editor
      e.commands.focus()

      const md = '## 发布清单\n- [ ] 检查三主题\n- [x] 通过门禁'
      e.view.dom.dispatchEvent(makePasteEvent({ 'text/plain': md }))
      await nextTick()

      // 已渲染为结构化标题 + 任务列表
      expect(e.state.doc.child(0).type.name).toBe('heading')
      expect(e.state.doc.child(1).type.name).toBe('taskList')
      const toast = w.get('.smart-paste-toast')
      expect(toast.text()).toContain('已按 Markdown 排版')
      expect(toast.text()).toContain('改回纯文本')

      // 悬停暂停 4 秒计时
      await toast.trigger('mouseenter')
      vi.advanceTimersByTime(5000)
      await nextTick()
      expect(w.find('.smart-paste-toast').exists()).toBe(true)

      // 点击「改回纯文本」无损退回原纯文本
      await w.get('.smart-paste-revert').trigger('click')
      await nextTick()
      expect(w.find('.smart-paste-toast').exists()).toBe(false)
      expect(e.state.doc.child(0).type.name).toBe('paragraph')
      expect(e.state.doc.textBetween(0, e.state.doc.content.size, '\n')).toBe(md)

      // 重新粘贴一次，验证单步 Cmd/Ctrl+Z 也可直接退回原纯文本，以及 4 秒自动消隐
      e.commands.clearContent()
      e.view.dom.dispatchEvent(makePasteEvent({ 'text/plain': md }))
      await nextTick()
      expect(e.state.doc.child(0).type.name).toBe('heading')
      expect(w.find('.smart-paste-toast').exists()).toBe(true)

      vi.advanceTimersByTime(4100)
      await nextTick()
      expect(w.find('.smart-paste-toast').exists()).toBe(false)

      expect(e.commands.undo()).toBe(true)
      expect(e.state.doc.child(0).type.name).toBe('paragraph')
      expect(e.state.doc.textBetween(0, e.state.doc.content.size, '\n')).toBe(md)
    } finally {
      vi.useRealTimers()
    }
  })

  it('在代码块内或剪贴板含 text/html 时跳过智能粘贴', async () => {
    const w = await mountEditor({ modelValue: '```ts\ncode\n```', advanced: true })
    const e = (w.vm as unknown as { editor: Editor }).editor
    e.commands.setTextSelection(3)
    const event = makePasteEvent({ 'text/plain': '## 不应触发' })
    e.view.dom.dispatchEvent(event)
    await nextTick()
    expect(w.find('.smart-paste-toast').exists()).toBe(false)
    expect(e.state.doc.child(0).type.name).toBe('codeBlock')
    expect(e.state.doc.child(0).textContent).toContain('## 不应触发')
    expect(e.getHTML()).not.toContain('<h2')

    const w2 = await mountEditor({ modelValue: '', advanced: true })
    const e2 = (w2.vm as unknown as { editor: Editor }).editor
    const htmlEvent = makePasteEvent({
      'text/plain': '## 标题',
      'text/html': '<p>## 标题</p>',
    })
    e2.view.dom.dispatchEvent(htmlEvent)
    await nextTick()
    expect(w2.find('.smart-paste-toast').exists()).toBe(false)
  })
})

describe('Batch 1 · 1.5 D2 键盘 Option/Alt+↑/↓ 调序、Cmd/Ctrl+Shift+D 复制块与 IME 保护', () => {
  it('顶层块与同级列表项无损换位、复制块单步可撤销，且严格保护中文 IME', async () => {
    const w = await mountEditor({
      modelValue: '块一\n\n块二\n\n- 项一\n- 项二',
      advanced: true,
    })
    const e = (w.vm as unknown as { editor: Editor }).editor
    const body = w.get('.md-body')

    // 光标在「块一」内
    e.commands.setTextSelection(2)
    // IME 组合期间（isComposing / keyCode 229）绝不拦截或改序
    await body.trigger('keydown', { key: 'ArrowDown', altKey: true, isComposing: true })
    expect(e.state.doc.child(0).textContent).toBe('块一')
    await body.trigger('keydown', { key: 'ArrowDown', altKey: true, keyCode: 229 })
    expect(e.state.doc.child(0).textContent).toBe('块一')

    // Alt+↓ 将「块一」与「块二」换位
    await body.trigger('keydown', { key: 'ArrowDown', altKey: true })
    expect(e.state.doc.child(0).textContent).toBe('块二')
    expect(e.state.doc.child(1).textContent).toBe('块一')
    // 单步撤销恢复原序
    expect(e.commands.undo()).toBe(true)
    expect(e.state.doc.child(0).textContent).toBe('块一')

    // Ctrl+Shift+D 在下方复制「块一」
    e.commands.setTextSelection(2)
    await body.trigger('keydown', { key: 'D', ctrlKey: true, shiftKey: true })
    expect(e.state.doc.child(0).textContent).toBe('块一')
    expect(e.state.doc.child(1).textContent).toBe('块一')
    expect(e.commands.undo()).toBe(true)
    expect(e.state.doc.child(1).textContent).toBe('块二')

    // 同级列表项 Alt+↓ 换位（不破坏列表结构）
    const listPos = e.state.doc.child(0).nodeSize + e.state.doc.child(1).nodeSize
    e.commands.setTextSelection(listPos + 3)
    await body.trigger('keydown', { key: 'ArrowDown', altKey: true })
    const bulletList = e.state.doc.child(2)
    expect(bulletList.type.name).toBe('bulletList')
    expect(bulletList.child(0).textContent).toBe('项二')
    expect(bulletList.child(1).textContent).toBe('项一')
  })
})

describe('Batch 1 · 1.6 D3 QuickNoteModal 斜杠菜单与 NoteComposer 划词浮条', () => {
  beforeEach(() => {
    localStorage.clear()
    sessionStorage.clear()
    setActivePinia(createPinia())
    useSessionStore().accept({
      member: { id: 'wg', name: '娃哥', initial: '哥', color: '#4358D6', role: '成员' },
    } as never)
  })

  it('QuickNoteModal 传入 slash-commands 且输入 / 正常弹出斜杠菜单', async () => {
    ensureJsdomRangeRects()
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [{ path: '/', component: { template: '<div />' } }],
    })
    await router.push('/')
    await router.isReady()

    const w = mount(QuickNoteModal, {
      attachTo: document.body,
      global: { plugins: [router] },
    })
    await vi.dynamicImportSettled()
    await flushPromises()
    await new Promise((r) => setTimeout(r, 0))

    const editorComp = w.findComponent(MarkdownEditor)
    expect(editorComp.exists()).toBe(true)
    expect(editorComp.props('slashCommands')).toBe(true)

    const e = (editorComp.vm as unknown as { editor: Editor }).editor
    e.commands.focus()
    e.commands.insertContent('/')
    await nextTick()
    expect(document.querySelector('.slash-menu')).not.toBeNull()
  })

  it('NoteComposer 保持 hide-toolbar 极简无顶栏外观，同时解除划词浮条限制并优先向上定位', async () => {
    ensureJsdomRangeRects()
    const w = mount(NoteComposer, { attachTo: document.body })
    await vi.dynamicImportSettled()
    await flushPromises()
    await new Promise((r) => setTimeout(r, 0))

    const editorComp = w.findComponent(MarkdownEditor)
    expect(editorComp.props('hideToolbar')).toBe(true)
    expect(editorComp.props('disableSelectionMenu')).toBe(false)
    expect(editorComp.props('selectionMenuPlacement')).toBe('top')
    expect(w.find('.advanced-toolbar').exists()).toBe(false)

    const menu = editorComp.findAllComponents(BubbleMenu).find((m) => m.props('pluginKey') === 'documentSelectionMenu')!
    expect(menu).toBeTruthy()
    expect((menu.props('options') as { placement?: string }).placement).toBe('top')

    const e = (editorComp.vm as unknown as { editor: Editor }).editor
    e.commands.setContent('记录一条需要高亮的小记重点')
    e.view.focus()
    e.commands.setTextSelection({ from: 1, to: 8 })
    await nextTick()
    await new Promise((r) => setTimeout(r, 260))

    const bubbleWrapper = menu.element as HTMLElement
    expect(bubbleWrapper.querySelector('.selection-menu')).not.toBeNull()
    expect(bubbleWrapper.querySelector('.selection-color-trigger')).not.toBeNull()
  })
})

describe('Batch 1 · 1.7 D7 选词粘贴合法 URL 自动包成超链接', () => {
  it('singleHttpUrl 仅接受单行合法 http/https 网址', () => {
    expect(singleHttpUrl('https://wao.wayuwa.cn/kb/doc-1')).toBe('https://wao.wayuwa.cn/kb/doc-1')
    expect(singleHttpUrl('  http://localhost:5173/test  ')).toBe('http://localhost:5173/test')
    expect(singleHttpUrl('javascript:alert(1)')).toBeNull()
    expect(singleHttpUrl('ftp://example.com')).toBeNull()
    expect(singleHttpUrl('https://a.com https://b.com')).toBeNull()
    expect(singleHttpUrl('普通文字')).toBeNull()
  })

  it('非代码块选中文字直接粘贴合法 URL 自动包成超链接不覆盖原文，单步可撤销；非法文本或代码块内保持原样', async () => {
    const w = await mountEditor({
      modelValue: '请查看飞书文档规范再评审',
      advanced: true,
      linkControls: true,
    })
    const e = (w.vm as unknown as { editor: Editor }).editor
    e.commands.focus()
    // 选中「飞书文档规范」(pos 4..10)
    e.commands.setTextSelection({ from: 4, to: 10 })

    const pasteEvent = makePasteEvent({ 'text/plain': 'https://wao.wayuwa.cn/kb/feishu-spec' })
    e.view.dom.dispatchEvent(pasteEvent)
    await nextTick()

    expect(pasteEvent.defaultPrevented).toBe(true)
    expect(e.state.doc.textContent).toBe('请查看飞书文档规范再评审')
    expect(e.getHTML()).toContain('href="https://wao.wayuwa.cn/kb/feishu-spec"')
    expect(e.getHTML()).toContain('>飞书文档规范</a>')

    // 单步撤销还原为普通文字
    expect(e.commands.undo()).toBe(true)
    expect(e.state.doc.textContent).toBe('请查看飞书文档规范再评审')
    expect(e.getHTML()).not.toContain('href="https://wao.wayuwa.cn/kb/feishu-spec"')

    // 粘贴非 URL 字符串不会生成超链接
    e.commands.setTextSelection({ from: 4, to: 10 })
    const badEvent = makePasteEvent({ 'text/plain': 'javascript:alert(1)' })
    e.view.dom.dispatchEvent(badEvent)
    await nextTick()
    expect(e.getHTML()).not.toContain('href=')

    // 代码块内选中文字贴 URL 不会生成超链接
    const wCode = await mountEditor({ modelValue: '```ts\nconst url = "demo"\n```', advanced: true })
    const eCode = (wCode.vm as unknown as { editor: Editor }).editor
    eCode.commands.setTextSelection({ from: 2, to: 7 })
    const codePaste = makePasteEvent({ 'text/plain': 'https://wao.wayuwa.cn/kb/feishu-spec' })
    eCode.view.dom.dispatchEvent(codePaste)
    await nextTick()
    expect(eCode.getHTML()).not.toContain('href=')
  })
})

describe('Batch 1 · L3 整改回归（容器边界约束、1x7 顶栏色板、compact 斜杠高度与滚动线索）', () => {
  it('P0-1: 390px 窄容器下划词浮条自动施加容器 maxWidth、启用折行模式并传递容器 boundary', async () => {
    setActivePinia(createPinia())
    const w = await mountEditor({
      modelValue: '窄屏小记选区防破框与双行折行回归测试文本',
      advanced: true,
      polishable: true,
      linkControls: true,
      selectionMenuPlacement: 'top',
    })
    const shell = w.get('.md').element as HTMLElement
    vi.spyOn(shell, 'getBoundingClientRect').mockReturnValue(new DOMRect(800, 100, 350, 420))
    window.dispatchEvent(new Event('resize'))
    await nextTick()

    const e = (w.vm as unknown as { editor: Editor }).editor
    e.view.focus()
    e.commands.setTextSelection({ from: 1, to: 10 })
    await nextTick()
    await new Promise((r) => setTimeout(r, 280))

    const menu = w.findAllComponents(BubbleMenu).find((m) => m.props('pluginKey') === 'documentSelectionMenu')!
    const options = menu.props('options') as {
      shift?: { boundary?: { x: number; width: number }; padding?: { left?: number; right?: number } }
      flip?: { boundary?: { x: number; width: number } }
    }
    expect(options.shift?.boundary?.x).toBe(800)
    expect(options.shift?.boundary?.width).toBeLessThanOrEqual(350)
    expect(options.flip?.boundary?.x).toBe(800)

    const selectionEl = (menu.element as HTMLElement).querySelector<HTMLElement>('.selection-menu')!
    expect(selectionEl.classList.contains('is-narrow-wrap')).toBe(true)
    expect(selectionEl.style.maxWidth).toContain('334px')
  })

  it('P1-1: 顶部格式工具栏色板采用 1x7 网格，带当前激活色高亮环并支持右缘防溢出', async () => {
    setActivePinia(createPinia())
    const w = await mountEditor({
      modelValue: '测试顶部工具栏色板激活状态',
      advanced: true,
    })
    // 展开浮动编辑工具栏
    await w.get('.toolbar-toggle').trigger('click')
    await nextTick()

    const e = (w.vm as unknown as { editor: Editor }).editor
    e.commands.setTextSelection({ from: 1, to: 5 })
    e.commands.setColor('#245bdb')
    e.commands.setHighlight({ color: '#feead2' })
    await nextTick()

    const palettes = w.findAll('details.tool-palette')
    expect(palettes).toHaveLength(2)
    expect(palettes[0]!.findAll('button.tool-swatch')).toHaveLength(7)
    expect(palettes[1]!.findAll('button.tool-swatch')).toHaveLength(7)
    expect(palettes[0]!.get('[aria-label="文字颜色 蓝色"]').classes()).toContain('active')
    expect(palettes[1]!.get('[aria-label="高亮颜色 琥珀"]').classes()).toContain('active')

    // 模拟靠右边缘打开色板：通过 fixed 定位夹紧在容器右缘内，避免溢出或被工具栏裁切
    const shell = w.get('.md').element as HTMLElement
    vi.spyOn(shell, 'getBoundingClientRect').mockReturnValue(new DOMRect(100, 40, 400, 300))
    const detailsEl = palettes[0]!.element as HTMLDetailsElement
    vi.spyOn(detailsEl, 'getBoundingClientRect').mockReturnValue(new DOMRect(420, 50, 32, 32))
    detailsEl.open = true
    detailsEl.dispatchEvent(new Event('toggle'))
    await nextTick()
    const panelEl = detailsEl.querySelector<HTMLElement>(':scope > div')!
    expect(Number.parseInt(panelEl.style.left, 10) + 248).toBeLessThanOrEqual(492)
  })

  it('P1-2: compact 模式斜杠菜单高度上限收紧至 <= 248px，溢出时展示底部渐隐滚动线索', async () => {
    const w = await mountEditor({
      modelValue: '',
      advanced: true,
      slashCommands: true,
      compact: true,
    })
    const e = (w.vm as unknown as { editor: Editor }).editor
    e.commands.focus()
    e.commands.insertContent('/')
    await nextTick()

    const menuEl = document.querySelector<HTMLElement>('.slash-menu')!
    expect(menuEl).not.toBeNull()
    expect(menuEl.classList.contains('is-compact')).toBe(true)
    expect(Number.parseInt(menuEl.style.maxHeight, 10)).toBeLessThanOrEqual(248)

    const optionsEl = document.querySelector<HTMLElement>('.slash-options')!
    const wrapEl = document.querySelector<HTMLElement>('.slash-options-wrap')!
    Object.defineProperty(optionsEl, 'scrollHeight', { configurable: true, value: 520 })
    Object.defineProperty(optionsEl, 'clientHeight', { configurable: true, value: 180 })
    Object.defineProperty(optionsEl, 'scrollTop', { configurable: true, writable: true, value: 0 })
    optionsEl.dispatchEvent(new Event('scroll'))
    await nextTick()
    expect(wrapEl.classList.contains('has-more-below')).toBe(true)

    // 滚到底部后收起渐隐提示
    optionsEl.scrollTop = 340
    optionsEl.dispatchEvent(new Event('scroll'))
    await nextTick()
    expect(wrapEl.classList.contains('has-more-below')).toBe(false)
  })
})

