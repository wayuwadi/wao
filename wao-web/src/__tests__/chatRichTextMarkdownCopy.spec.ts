import { afterEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import { flushPromises, mount } from '@vue/test-utils'
import ChatMessageText from '@/components/chat/ChatMessageText.vue'
import ChatRichEditor from '@/components/chat/ChatRichEditor.vue'
import RoomThread from '@/components/chat/RoomThread.vue'
import * as api from '@/api/conversations'
import { useSessionStore } from '@/stores/session'
import {
  CHAT_COLOR_VALUES,
  CHAT_SIZE_VALUES,
  hasRichOrMarkdownFormat,
  looksLikeMarkdown,
  renderChatMarkdown,
  safeChatHtml,
  stripMarkdownForPreview,
  toMarkdownSource,
  toPlainTextWithoutMarkdown,
} from '@/utils/chatFormatting'
import {
  copyChatMarkdownWithToast,
  copyChatPlainTextWithToast,
  extractChatMessageCopyPlan,
} from '@/utils/chatMessageClipboard'
import { buildMessageSegments, prepareForwardPayload } from '@/utils/chatMessageSegments'
import { buildChatNotePayload, buildChatTodoPayload } from '@/utils/chatNotePayload'
import { extractChatOrcaPayload } from '@/utils/chatOrcaHandoff'
import type { Message } from '@/api/conversations'

const { toastMock, copyTextMock } = vi.hoisted(() => ({
  toastMock: vi.fn(),
  copyTextMock: vi.fn().mockResolvedValue(undefined),
}))

vi.mock('@/composables/toast', () => ({ toast: toastMock }))
vi.mock('@/utils/clipboard', () => ({ copyText: copyTextMock }))

const makeMsg = (patch: Partial<Message> = {}): Message => ({
  seq: 10,
  author: '娃哥',
  senderId: 'u_wg',
  createdAt: '2026-12-30T09:00:00',
  revision: 0,
  recalled: false,
  body: '',
  richBody: null,
  replySeq: null,
  quote: null,
  fileName: null,
  mediaType: null,
  ...patch,
})

afterEach(() => {
  vi.restoreAllMocks()
  document.body.innerHTML = ''
  toastMock.mockReset()
  copyTextMock.mockReset().mockResolvedValue(undefined)
})

describe('chat-richtext-md-v1: Markdown 识别、白名单清洗与双模式文本转换', () => {
  it('准确识别明确 Markdown 语法，且对日常短句与代码变量零误判', () => {
    const shouldMatch = [
      '### 本轮升级结论',
      '请重点确认 **双模式复制**',
      '这个字 **好**',
      '请注意 *斜体强调* 效果',
      '检查 `safeChatHtml` 白名单',
      '保留 ~~旧方案~~ 已废弃',
      '- 第一项\n- 第二项',
      '1. 看清楚\n2. 复制原文',
      '> 这是一段引用说明',
      '```ts\nconst a = 1\n```',
      '上一段内容\n---\n下一段内容',
      '请查阅 [飞书文档](https://example.com/doc)',
    ]
    for (const sample of shouldMatch) {
      expect(looksLikeMarkdown(sample), `应识别为 Markdown: ${sample}`).toBe(true)
    }

    const shouldNotMatch = [
      '- 好的',
      '1. 先这样',
      '---',
      'foo_bar_baz',
      'REQ_26120_A 与 snake_case_name',
      '5 * 3 = 15，2 * 4 = 8',
      '2*3*4 = 24',
      'https://example.com/path_with_underscore',
      '收到，明天上午 10:00 同步',
      '',
      '   ',
    ]
    for (const sample of shouldNotMatch) {
      expect(looksLikeMarkdown(sample), `绝不应误判为 Markdown: ${sample}`).toBe(false)
    }
  })

  it('safeChatHtml 严格执行 chat-richtext-md-v1 白名单，剥离 XSS/style/非法枚举并保留芯片与表情', () => {
    const dirty =
      '<h1>一</h1><h2>二</h2><h3>三</h3>' +
      '<p style="color:red" onclick="alert(1)">' +
      '<span data-chat-size="lg" data-chat-color="blue">大蓝</span>' +
      '<span data-chat-size="sm" data-chat-color="purple">小紫</span>' +
      '<span data-chat-size="xl" data-chat-color="#ff0000">非法枚举</span>' +
      '<span data-chat-attachment="0" aria-label="shot.png"></span>' +
      '<span data-chat-emoji="BLUSH" aria-label="呲牙">😁</span>' +
      '</p>' +
      '<hr>' +
      '<script>alert(1)</script><iframe src="https://evil.test"></iframe>' +
      '<a href="javascript:alert(2)">坏链</a>' +
      '<a href="https://example.com/ok">好链</a>'

    const safe = safeChatHtml(dirty)
    const root = document.createElement('div')
    root.innerHTML = safe

    expect(root.querySelector('script, iframe')).toBeNull()
    expect(root.querySelector('[style], [onclick]')).toBeNull()
    expect(root.querySelector('h1')?.textContent).toBe('一')
    expect(root.querySelector('h2')?.textContent).toBe('二')
    expect(root.querySelector('h3')?.textContent).toBe('三')
    expect(root.querySelector('hr')).not.toBeNull()
    expect(root.querySelector('span[data-chat-size="lg"][data-chat-color="blue"]')?.textContent).toBe('大蓝')
    expect(root.querySelector('span[data-chat-size="sm"][data-chat-color="purple"]')?.textContent).toBe('小紫')
    expect(root.querySelector('[data-chat-size="xl"]')).toBeNull()
    expect(root.querySelector('[data-chat-color="#ff0000"]')).toBeNull()
    expect(root.querySelector('span[data-chat-attachment="0"]')?.getAttribute('aria-label')).toBe('shot.png')
    expect(root.querySelector('span[data-chat-emoji="BLUSH"]')?.textContent).toBe('😁')
    const links = root.querySelectorAll('a')
    expect(links[0]?.getAttribute('href')).toBeNull()
    expect(links[1]?.getAttribute('href')).toBe('https://example.com/ok')
  })

  it('双模式文本生成：纯 Markdown 原样保真、富文本无损序列化、去符号纯文本干净保留段落与编号', () => {
    const rawMd = [
      '### 本轮体验升级结论',
      '请重点确认 **双模式复制** 与 *三主题对比度*，并检查 `safeChatHtml` 白名单：',
      '1. **看清楚**：粘贴过来的 Markdown 自动清晰渲染，不裸露星号。',
      '2. **复制原文**：贴给 AI 或知识库时一字不差保留 Markdown 符号。',
      '---',
      '> 提示：查看 [设计文档](https://example.com/prd)',
    ].join('\n')

    expect(hasRichOrMarkdownFormat({ body: rawMd, richBody: null })).toBe(true)
    expect(toMarkdownSource({ body: rawMd, richBody: null })).toBe(rawMd)

    const plain = toPlainTextWithoutMarkdown({ body: rawMd, richBody: null })
    expect(plain).toBe(
      [
        '本轮体验升级结论',
        '请重点确认 双模式复制 与 三主题对比度，并检查 safeChatHtml 白名单：',
        '1. 看清楚：粘贴过来的 Markdown 自动清晰渲染，不裸露星号。',
        '2. 复制原文：贴给 AI 或知识库时一字不差保留 Markdown 符号。',
        '提示：查看 设计文档',
      ].join('\n'),
    )
    expect(plain).not.toContain('**')
    expect(plain).not.toContain('###')
    expect(plain).not.toContain('---')

    const richHtml =
      '<p><span data-chat-size="lg" data-chat-color="blue">重点同步</span></p>' +
      '<p>请确认 <strong>加粗</strong>、<em>斜体</em>、<s>废弃</s> 与 <code>chat-richtext-md-v1</code></p>' +
      '<ol><li>第一项</li><li>第二项</li></ol>' +
      '<blockquote>引用一句</blockquote><hr>'
    expect(hasRichOrMarkdownFormat({ body: '重点同步', richBody: richHtml })).toBe(true)
    const serializedMd = toMarkdownSource({ body: '重点同步', richBody: richHtml })
    expect(serializedMd).toContain('### 重点同步')
    expect(serializedMd).toContain('**加粗**')
    expect(serializedMd).toContain('*斜体*')
    expect(serializedMd).toContain('~~废弃~~')
    expect(serializedMd).toContain('`chat-richtext-md-v1`')
    expect(serializedMd).toContain('1. 第一项\n2. 第二项')
    expect(serializedMd).toContain('> 引用一句')
    expect(serializedMd).toContain('---')

    const richPlain = toPlainTextWithoutMarkdown({ body: '重点同步', richBody: richHtml })
    expect(richPlain).toBe('重点同步\n请确认 加粗、斜体、废弃 与 chat-richtext-md-v1\n1. 第一项\n2. 第二项\n引用一句')

    // 普通无格式消息与仅有纯文本+图片芯片的富文本不触发双模式菜单
    expect(hasRichOrMarkdownFormat({ body: '- 好的', richBody: null })).toBe(false)
    expect(hasRichOrMarkdownFormat({ body: 'foo_bar_baz', richBody: null })).toBe(false)
    expect(
      hasRichOrMarkdownFormat({
        body: '看图',
        richBody: '<p>看图 <span data-chat-attachment="0"></span></p>',
      }),
    ).toBe(false)

    // 引用预览 / 会话摘要去符号
    expect(stripMarkdownForPreview('### 本轮 **升级** `v1`')).toBe('本轮 升级 v1')
  })

  it('renderChatMarkdown 将 h4 降级为 h3、del 转为 s 并剥离危险脚本', () => {
    const html = renderChatMarkdown('#### 四级标题\n~~划掉~~ <script>alert(1)</script>')
    expect(html).toContain('<h3>四级标题</h3>')
    expect(html).toContain('<s>划掉</s>')
    expect(html).not.toContain('<script')
    expect(html).not.toContain('alert(1)')
  })
})

describe('ChatMessageText.vue: Markdown 清晰渲染、3 字号 6 语义色、防误判与划选复制', () => {
  it('无 richBody 的 Markdown 消息清晰渲染，同时保留 @提及、外链和防误判普通文本', () => {
    const mdWrapper = mount(ChatMessageText, {
      props: {
        segment: {
          kind: 'text',
          text: '### 结论\n请 @娃弟 确认 **双模式复制** 与 https://example.com/spec',
        },
      },
    })
    expect(mdWrapper.find('.im-formatted.im-markdown-rendered').exists()).toBe(true)
    expect(mdWrapper.find('h3').text()).toBe('结论')
    expect(mdWrapper.find('strong').text()).toBe('双模式复制')
    expect(mdWrapper.text()).toContain('@娃弟')
    expect(mdWrapper.find('a[href="https://example.com/spec"]').exists()).toBe(true)
    expect(mdWrapper.find('button.im-link-options').exists()).toBe(true)
    mdWrapper.unmount()

    for (const plain of ['- 好的', '1. 先这样', 'foo_bar_baz']) {
      const plainWrapper = mount(ChatMessageText, {
        props: { segment: { kind: 'text', text: plain } },
      })
      expect(plainWrapper.find('.im-body').exists()).toBe(true)
      expect(plainWrapper.find('ul, ol, em, strong, h3').exists()).toBe(false)
      expect(plainWrapper.text()).toBe(plain)
      plainWrapper.unmount()
    }
  })

  it('渲染 richBody 的 3 档字号、6 语义色、标题、分隔线、#1 图片芯片与自定义表情', () => {
    const colorSpans = CHAT_COLOR_VALUES.map(
      (c) => `<span data-chat-color="${c}">${c}</span>`,
    ).join(' ')
    const sizeSpans = CHAT_SIZE_VALUES.map(
      (s) => `<span data-chat-size="${s}">${s}</span>`,
    ).join(' ')
    const wrapper = mount(ChatMessageText, {
      props: {
        segment: {
          kind: 'html',
          html:
            `<h3>周报</h3><p>${sizeSpans}</p><p>${colorSpans}</p><hr>` +
            '<p><span data-chat-attachment="0" aria-label="1:shot.png"></span>' +
            '<span data-chat-emoji="BLUSH" aria-label="呲牙">😁</span></p>',
        },
      },
    })

    for (const c of CHAT_COLOR_VALUES) {
      expect(wrapper.find(`[data-chat-color="${c}"]`).exists()).toBe(true)
    }
    for (const s of CHAT_SIZE_VALUES) {
      expect(wrapper.find(`[data-chat-size="${s}"]`).exists()).toBe(true)
    }
    expect(wrapper.find('h3').text()).toBe('周报')
    expect(wrapper.find('hr').exists()).toBe(true)
    expect(wrapper.find('button.im-bubble-image-chip').text()).toContain('#1')
    expect(wrapper.find('span[data-chat-emoji="BLUSH"]').text()).toBe('😁')
    wrapper.unmount()
  })

  it('气泡内划选触发 copy 时输出所见即所得无星号纯文本与 text/html', () => {
    const wrapper = mount(ChatMessageText, {
      attachTo: document.body,
      props: {
        segment: {
          kind: 'text',
          text: '### 结论\n请确认 **双模式复制** 与 `safeChatHtml`',
        },
      },
    })
    const range = document.createRange()
    range.selectNodeContents(wrapper.element)
    const selection = window.getSelection()!
    selection.removeAllRanges()
    selection.addRange(range)

    const setData = vi.fn()
    const event = new Event('copy', { bubbles: true, cancelable: true }) as ClipboardEvent
    Object.defineProperty(event, 'clipboardData', { value: { setData } })
    wrapper.element.dispatchEvent(event)

    expect(event.defaultPrevented).toBe(true)
    expect(setData).toHaveBeenCalledWith('text/plain', '结论\n请确认 双模式复制 与 safeChatHtml')
    const htmlCall = setData.mock.calls.find(([type]) => type === 'text/html')
    expect(htmlCall?.[1]).toContain('<h3>结论</h3>')
    expect(htmlCall?.[1]).toContain('<strong>双模式复制</strong>')

    selection.removeAllRanges()
    wrapper.unmount()
  })
})

describe('ChatRichEditor.vue: 3 档字号、6 语义色、一键清除格式与编辑回填', () => {
  it('默认折叠不占空间；展开工具栏支持 3 字号、6 语义色、清除格式与回填保真', async () => {
    const collapsed = mount(ChatRichEditor, {
      props: { text: '你好', html: '', toolbar: false, placeholder: '输入消息' },
    })
    expect(collapsed.find('[role="toolbar"]').exists()).toBe(false)
    collapsed.unmount()

    const initialHtml =
      '<p><span data-chat-size="lg" data-chat-color="blue">重点通知</span> 普通正文</p>'
    const wrapper = mount(ChatRichEditor, {
      props: { text: '重点通知 普通正文', html: initialHtml, toolbar: true, placeholder: '输入消息' },
    })
    await flushPromises()
    await nextTick()

    // 校验工具栏完整项：3 档字号 + 默认与 6 色圆点 + 清除格式
    expect(wrapper.findAll('[data-chat-size-btn]')).toHaveLength(3)
    expect(wrapper.findAll('[data-chat-color-btn]')).toHaveLength(7)
    expect(wrapper.find('[data-chat-clear-format]').exists()).toBe(true)

    // 校验回填保真
    expect(wrapper.find('.tiptap span[data-chat-size="lg"][data-chat-color="blue"]').text()).toBe(
      '重点通知',
    )

    // 选中文本套用小号字与警示红，再一键清除格式
    const vm = wrapper.vm as unknown as {
      selectPlainRange: (from: number, to: number) => void
      setSize: (size: 'sm' | 'md' | 'lg') => void
      setColor: (color: 'gray' | 'red' | 'orange' | 'green' | 'blue' | 'purple' | null) => void
      clearFormatting: () => void
    }
    vm.selectPlainRange(0, 4)
    await wrapper.get('[data-chat-size-btn="sm"]').trigger('click')
    await wrapper.get('[data-chat-color-btn="red"]').trigger('click')
    await nextTick()
    const emitted = wrapper.emitted('change') ?? []
    const latestHtml = emitted[emitted.length - 1]?.[1] as string
    expect(latestHtml).toContain('data-chat-size="sm"')
    expect(latestHtml).toContain('data-chat-color="red"')

    // 点击一键清除格式移除字号与颜色标记
    vm.selectPlainRange(0, 4)
    await wrapper.get('[data-chat-clear-format]').trigger('click')
    await nextTick()
    const afterClear = wrapper.emitted('change')?.slice(-1)[0]?.[1] as string
    expect(afterClear).not.toContain('data-chat-size')
    expect(afterClear).not.toContain('data-chat-color')

    wrapper.unmount()
  })
})

describe('双模式复制计划与下游零破坏兼容', () => {
  it('按消息类型准确区分普通复制、双模式复制与图文+双模式复制', async () => {
    const plainPlan = extractChatMessageCopyPlan({
      message: makeMsg({ body: '- 好的' }),
      segments: [{ kind: 'text', text: '- 好的' }],
    })
    expect(plainPlan.mode).toBe('text')
    expect(plainPlan.hasFormattedText).toBe(false)
    expect(plainPlan.label).toBe('复制文字')

    const rawMd = '### 发布清单\n1. **后端白名单**\n2. *前端渲染*'
    const mdPlan = extractChatMessageCopyPlan({
      message: makeMsg({ body: rawMd }),
      segments: [{ kind: 'text', text: rawMd }],
    })
    expect(mdPlan.mode).toBe('text')
    expect(mdPlan.hasFormattedText).toBe(true)
    expect(mdPlan.label).toBe('复制纯文本（去符号）')
    expect(mdPlan.plainText).toBe('发布清单\n1. 后端白名单\n2. 前端渲染')
    expect(mdPlan.markdownText).toBe(rawMd)

    await copyChatPlainTextWithToast(mdPlan)
    expect(copyTextMock).toHaveBeenLastCalledWith('发布清单\n1. 后端白名单\n2. 前端渲染')
    expect(toastMock).toHaveBeenLastCalledWith('已复制纯文本（去符号）', 'ri-file-text-line')

    await copyChatMarkdownWithToast(mdPlan)
    expect(copyTextMock).toHaveBeenLastCalledWith(rawMd)
    expect(toastMock).toHaveBeenLastCalledWith('已复制 Markdown 原文', 'ri-markdown-line')

    // 含图 + 富文本消息保留复制图文并开启双模式文字复制
    const mixedMsg = makeMsg({
      body: '重点结论 [图片 #1]',
      richBody: '<p><strong>重点结论</strong> <span data-chat-attachment="0"></span></p>',
    })
    const mixedSegments = buildMessageSegments({
      body: mixedMsg.body,
      richBody: mixedMsg.richBody,
      attachments: [
        { idx: 0, fileName: 'shot.png', mediaType: 'image/png', source: '/api/conversations/r/files/10' },
      ],
    })
    const mixedPlan = extractChatMessageCopyPlan({
      message: mixedMsg,
      segments: mixedSegments,
    })
    expect(mixedPlan.mode).toBe('rich')
    expect(mixedPlan.label).toBe('复制图文')
    expect(mixedPlan.hasFormattedText).toBe(true)
    expect(mixedPlan.plainText).toBe('重点结论')
    expect(mixedPlan.markdownText).toBe('**重点结论**')
  })

  it('转待办去 Markdown 符号、转小记保留结构、转发透传 richBody、转 Orca 透传原始 Markdown', () => {
    const mdMsg = makeMsg({
      seq: 21,
      body: '### **修复登录态**\n1. 校验 `token`\n2. 回归测试',
    })
    const todo = buildChatTodoPayload({
      roomId: 'r1',
      roomTitle: '研发群',
      messages: [mdMsg],
      attachmentsFor: () => [],
    })
    expect(todo.title).toBe('修复登录态')
    expect(todo.title).not.toContain('###')
    expect(todo.title).not.toContain('**')

    const richMsg = makeMsg({
      seq: 22,
      body: '架构结论\n核心点',
      richBody: '<h3>架构结论</h3><p><strong>核心点</strong></p>',
    })
    const note = buildChatNotePayload({
      roomId: 'r1',
      roomTitle: '研发群',
      messages: [richMsg],
      attachmentsFor: () => [],
    })
    expect(note.markdown).toContain('### 架构结论')
    expect(note.markdown).toContain('**核心点**')

    const fwd = prepareForwardPayload({ body: richMsg.body, richBody: richMsg.richBody })
    expect(fwd.body).toBe(richMsg.body)
    expect(fwd.richBody).toBe(richMsg.richBody)

    const orca = extractChatOrcaPayload({
      room: { id: 'r1', direct: false },
      roomTitle: '研发群',
      messages: [mdMsg],
      pageAttachments: [],
      allRows: [mdMsg],
    })
    expect(orca.messages[0]?.rawBody).toBe(mdMsg.body)
    expect(orca.messages[0]?.textWithMarkers).toBe(mdMsg.body)
  })
})

describe('RoomThread 右键/更多菜单双模式复制条件显隐与引用去符号', () => {
  it('普通纯文本维持单一复制文字，Markdown 与含图富文本按约定顺序直达双模式复制', async () => {
    setActivePinia(createPinia())
    const session = useSessionStore()
    session.account = {
      accountId: 'acc-dual',
      member: { id: 'wg', name: '娃哥', initial: '娃', color: '#4358d6', role: 'OWNER' },
      identities: [],
      createdAt: '2026-01-01T00:00:00Z',
    }
    vi.spyOn(Element.prototype, 'getClientRects').mockReturnValue({
      length: 1,
      item: () => new DOMRect(0, 0, 800, 600),
      0: new DOMRect(0, 0, 800, 600),
      [Symbol.iterator]: function* () {
        yield new DOMRect(0, 0, 800, 600)
      },
    } as unknown as DOMRectList)
    Element.prototype.scrollIntoView = vi.fn()
    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      configurable: true,
      value: vi.fn().mockImplementation((query: string) => ({
        matches: false,
        media: query,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      })),
    })

    const room: api.Room = {
      id: 'room-dual-copy',
      direct: true,
      title: '娃弟',
      ownerId: 'wg',
      lastSeq: 3,
      updatedAt: '2026-12-30T09:00:00+08:00',
      joinedSeq: 0,
      readSeq: 3,
      pinned: false,
      muted: false,
      preview: null,
      unread: 0,
    }
    const people: api.Participant[] = [
      { roomId: room.id, memberId: 'wg', name: '娃哥', joinedSeq: 0, readSeq: 3, groupAdmin: true },
      { roomId: room.id, memberId: 'wd', name: '娃弟', joinedSeq: 0, readSeq: 3, groupAdmin: false },
    ]
    const rawMd = '### 结论\n请重点确认 **双模式复制**\n1. 第一项\n2. 第二项'
    const messages: api.Message[] = [
      makeMsg({ seq: 1, senderId: 'wd', author: '娃弟', body: '- 好的' }),
      makeMsg({
        seq: 2,
        senderId: 'wd',
        author: '娃弟',
        body: rawMd,
        replySeq: 1,
        quoteAuthor: '娃弟',
        quote: '### **旧引用标题**',
      }),
      makeMsg({
        seq: 3,
        senderId: 'wg',
        author: '娃哥',
        body: '重点截图 [图片 #1]',
        richBody: '<p><strong>重点截图</strong> <span data-chat-attachment="0" aria-label="shot.png"></span></p>',
        fileName: 'shot.png',
        mediaType: 'image/png',
      }),
    ]
    vi.spyOn(api, 'messages').mockResolvedValue({
      messages,
      reactions: [],
      attachments: [],
      conversions: [],
      aiAsks: [],
    })
    vi.spyOn(api, 'read').mockResolvedValue(undefined as never)

    const router = createRouter({
      history: createMemoryHistory(),
      routes: [{ path: '/communication', name: 'communication', component: { template: '<div />' } }],
    })
    await router.push('/communication')
    await router.isReady()

    const wrapper = mount(RoomThread, {
      props: { room, people, title: room.title, contacts: [], visible: true },
      global: { plugins: [router] },
      attachTo: document.body,
    })
    await flushPromises()

    // 引用预览已去 Markdown 符号
    expect(wrapper.find('[data-seq="2"] .im-quote-excerpt').text()).toBe('旧引用标题')

    const readMenuLabels = () =>
      Array.from(document.querySelectorAll('.wao-context-menu button[role="menuitem"]')).map((el) =>
        el.textContent?.trim(),
      )

    // 1. 普通消息（- 好的）：单一「复制文字」，不出现双模式选项
    await wrapper.get('[data-seq="1"] .im-bubble').trigger('contextmenu', { clientX: 120, clientY: 120 })
    await nextTick()
    const plainLabels = readMenuLabels()
    expect(plainLabels[0]).toBe('复制文字')
    expect(plainLabels).not.toContain('复制 Markdown 原文')

    // 2. Markdown 消息：置顶「复制纯文本（去符号）」，紧邻「复制 Markdown 原文」
    await wrapper.get('[data-seq="2"] .im-bubble').trigger('contextmenu', { clientX: 120, clientY: 160 })
    await nextTick()
    const mdLabels = readMenuLabels()
    expect(mdLabels[0]).toBe('复制纯文本（去符号）')
    expect(mdLabels[1]).toBe('复制 Markdown 原文')

    // 点击「复制 Markdown 原文」原样输出一字不差
    const mdBtn = Array.from(document.querySelectorAll<HTMLButtonElement>('.wao-context-menu button[role="menuitem"]'))[1]!
    mdBtn.click()
    await flushPromises()
    expect(copyTextMock).toHaveBeenLastCalledWith(rawMd)

    // 3. 含图富文本消息：保留「复制图文」并紧邻两项文字复制
    await wrapper.get('[data-seq="3"] .im-bubble').trigger('contextmenu', { clientX: 120, clientY: 220 })
    await nextTick()
    const richImgLabels = readMenuLabels()
    expect(richImgLabels[0]).toBe('复制图文')
    expect(richImgLabels[1]).toBe('复制纯文本（去符号）')
    expect(richImgLabels[2]).toBe('复制 Markdown 原文')

    wrapper.unmount()
  })
})
