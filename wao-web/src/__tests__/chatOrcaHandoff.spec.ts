import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import type { Message, MessageAttachment } from '@/api/conversations'
import { http } from '@/api/http'
import OrcaHandoffDialog from '@/components/chat/OrcaHandoffDialog.vue'
import orcaHandoffDialogSource from '@/components/chat/OrcaHandoffDialog.vue?raw'
import {
  buildOrcaHandoffMarkdown,
  extractChatOrcaPayload,
  formatOrcaBatchRange,
  formatOrcaDispatchError,
  MAX_ORCA_ATTACHMENTS,
  ORCA_CONVERSION_LABEL_MAX_CHARS,
  ORCA_CONVERSION_TARGET_ID_PATTERN,
  parseOrcaBatchMeta,
  pickPrimaryOrcaConversion,
  recordOrcaConversion,
  resolveOrcaReceiptState,
  sanitizeOrcaDisplayLabel,
  sanitizeOrcaTargetId,
} from '@/utils/chatOrcaHandoff'
import type { WaoOrcaBridge } from '@/utils/desktopHost'

function msg(overrides: Partial<Message>): Message {
  return {
    seq: 1,
    senderId: 'alice',
    author: 'Alice',
    body: '',
    richBody: null,
    replySeq: null,
    quote: null,
    fileName: null,
    mediaType: null,
    createdAt: '2026-12-19T21:55:00',
    revision: 0,
    recalled: false,
    ...overrides,
  }
}

describe('chatOrcaHandoff 纯函数提取与脱敏', () => {
  const room = { id: '0123456789abcdef0123456789abcdef', direct: true }

  it('按图文混排 richBody 顺序提取多图并保留正文与附件标记', () => {
    const m = msg({
      seq: 10,
      body: '先看图一再看图二',
      richBody:
        '<p>开头说明</p><p><span data-chat-attachment="1"></span></p><p>中间说明</p><p><span data-chat-attachment="0"></span></p>',
      fileName: 'second.png',
      mediaType: 'image/png',
    })
    const extras: MessageAttachment[] = [
      { seq: 10, idx: 1, fileName: 'first.png', mediaType: 'image/png' },
    ]
    const payload = extractChatOrcaPayload({
      room,
      roomTitle: 'Bob',
      messages: [m],
      pageAttachments: extras,
      allRows: [m],
    })
    expect(payload.seqs).toEqual([10])
    expect(payload.attachments.map((a) => `${a.marker}:${a.fileName}`)).toEqual([
      '[图1]:first.png',
      '[图2]:second.png',
    ])
    expect(payload.messages[0]!.textWithMarkers).toContain('开头说明\n[图1]\n中间说明\n[图2]')
  })

  it('正确处理纯图片、纯文字、引用带图、非图文件大小上限与音视频禁用', () => {
    const quoted = msg({
      seq: 4,
      author: 'Bob',
      body: '原来的讨论',
      fileName: 'ref.png',
      mediaType: 'image/png',
    })
    const imageOnly = msg({
      seq: 5,
      fileName: 'shot.png',
      mediaType: 'image/png',
      replySeq: 4,
      quote: '旧摘录',
      quoteAuthor: 'Bob',
      quoteFileName: 'ref.png',
      quoteMediaType: 'image/png',
    })
    const textOnly = msg({ seq: 6, body: '纯文字需求' })
    const filesMsg = msg({
      seq: 7,
      body: '附带文件',
      fileName: 'spec.pdf',
      mediaType: 'application/pdf',
    })
    const extras: MessageAttachment[] = [
      { seq: 7, idx: 1, fileName: 'huge.zip', mediaType: 'application/zip' },
      { seq: 7, idx: 2, fileName: 'clip.mp4', mediaType: 'video/mp4' },
    ]
    const recalled = msg({ seq: 8, body: '已撤回', recalled: true })
    const unconfirmed = msg({ seq: 0, body: '发送中' })

    const payload = extractChatOrcaPayload({
      room,
      roomTitle: 'Bob',
      messages: [filesMsg, recalled, unconfirmed, imageOnly, textOnly],
      pageAttachments: extras,
      allRows: [quoted, imageOnly, textOnly, filesMsg],
      attachmentSizes: {
        '7:0': 1024,
        '7:1': 21 * 1024 * 1024,
      },
    })

    expect(payload.seqs).toEqual([5, 6, 7])
    expect(payload.quotes).toEqual([
      {
        seq: 5,
        replySeq: 4,
        author: 'Bob',
        text: '原来的讨论',
        hasImage: true,
      },
    ])
    const pdf = payload.attachments.find((a) => a.fileName === 'spec.pdf')!
    const huge = payload.attachments.find((a) => a.fileName === 'huge.zip')!
    const video = payload.attachments.find((a) => a.fileName === 'clip.mp4')!
    const quoteImg = payload.attachments.find((a) => a.isQuote)!
    expect(pdf.selectable).toBe(true)
    expect(huge.selectable).toBe(false)
    expect(huge.disabledReason).toContain('20 MB')
    expect(video.selectable).toBe(false)
    expect(video.disabledReason).toContain('音视频')
    expect(quoteImg.marker).toBe('[引用图]')

    const homeDoc = buildOrcaHandoffMarkdown(payload, {
      instruction: '先出方案',
      includeQuotes: true,
      selectedAttachmentIds: payload.attachments.filter((a) => a.selectable).map((a) => a.id),
      mode: 'home',
    })
    expect(homeDoc.body).toContain('补充指令：先出方案')
    expect(homeDoc.body).toContain('### 引用上下文')
    expect(homeDoc.body).not.toContain('无需调用 orca orchestration reply')
    expect(homeDoc.selectedAttachments.some((a) => a.fileName === 'huge.zip')).toBe(false)

    const newChatDoc = buildOrcaHandoffMarkdown(payload, {
      includeQuotes: false,
      selectedAttachmentIds: [quoteImg.id],
      mode: 'new_chat',
    })
    expect(newChatDoc.body).toContain('无需调用 orca orchestration reply')
    expect(newChatDoc.body).not.toContain('### 引用上下文')
    expect(newChatDoc.selectedAttachments).toEqual([])
  })

  it('纯图片消息自动生成截图主题', () => {
    const m = msg({ seq: 2, fileName: 'only.png', mediaType: 'image/png' })
    const payload = extractChatOrcaPayload({
      room,
      roomTitle: '研发群',
      messages: [m],
      pageAttachments: [],
      allRows: [m],
    })
    const doc = buildOrcaHandoffMarkdown(payload, {
      includeQuotes: false,
      selectedAttachmentIds: ['2:0'],
      mode: 'home',
    })
    expect(doc.subject).toBe('WAO 聊天截图需求（研发群）')
  })

  it('recordOrcaConversion 严格对齐 POST /conversions/batch 契约并拦截敏感字段泄漏', async () => {
    const post = vi.spyOn(http, 'post').mockResolvedValue({ data: { code: 0, data: [] } })
    const longBotName =
      '超长机器人名称测试超过二十四个字符截断保护机制ABCDEFGHIJKLMNOPQRSTUVWXYZ'
    const result = await recordOrcaConversion({
      roomId: room.id,
      seqs: [15, 12, 12],
      targetId: 'orca_session_id:secret-session-uuid',
      botName: `https://example.test/hook orcawh_secretkey /Users/alice/shot.png orca_session_id:abc msg_999 ${longBotName}`,
    })
    expect(result).toEqual({ synced: true, degraded: false, conversions: [] })
    expect(post).toHaveBeenCalledTimes(1)
    const [url, body] = post.mock.calls[0]!
    expect(url).toBe(`/api/conversations/${room.id}/conversions/batch`)
    expect(Object.keys(body as Record<string, unknown>).sort()).toEqual([
      'kind',
      'meta',
      'seqs',
      'status',
      'targetId',
    ])
    const typed = body as {
      seqs: number[]
      kind: string
      targetId: string
      status: string
      meta: { label: string }
    }
    expect(typed.seqs).toEqual([12, 15])
    expect(typed.kind).toBe('orca')
    expect(typed.status).toBe('succeeded')
    expect(typed.targetId).toMatch(ORCA_CONVERSION_TARGET_ID_PATTERN)
    expect(typed.targetId.startsWith('orca_session_id')).toBe(false)
    expect(Object.keys(typed.meta)).toEqual(['label'])
    expect(Array.from(typed.meta.label).length).toBeLessThanOrEqual(ORCA_CONVERSION_LABEL_MAX_CHARS)
    expect(typed.meta.label).not.toContain('http')
    expect(typed.meta.label).not.toContain('orcawh_')
    expect(typed.meta.label).not.toContain('/Users/')
    expect(typed.meta.label).not.toContain('orca_session_id')
    expect(typed.meta.label).not.toContain('msg_999')

    expect(sanitizeOrcaTargetId('wao_abc123')).toBe('wao_abc123')
    expect(sanitizeOrcaDisplayLabel('https://only-url.test orcawh_123')).toBe('Orca')
    expect(sanitizeOrcaDisplayLabel('task-helper desk-bot sk-secret123')).toBe('task-helper desk-bot')
  })

  it('recordOrcaConversion 在 404 或未启用时优雅降级不抛错，且业务 404 标记为 invalid 而非 degraded', async () => {
    vi.spyOn(http, 'post').mockRejectedValueOnce({ response: { status: 404 } })
    const res404 = await recordOrcaConversion({
      roomId: room.id,
      seqs: [1],
      targetId: 'wao_test123',
      botName: 'Demo Bot',
    })
    expect(res404).toEqual({ synced: false, degraded: true })

    vi.spyOn(http, 'post').mockRejectedValueOnce({
      response: { status: 404, data: { message: '消息已撤回或不存在' } },
    })
    const resRecalled = await recordOrcaConversion({
      roomId: room.id,
      seqs: [1],
      targetId: 'wao_test_recalled',
      botName: 'Demo Bot',
    })
    expect(resRecalled).toEqual({ synced: false, degraded: false, invalid: true })

    vi.spyOn(http, 'post').mockRejectedValueOnce({
      response: { status: 400, data: { message: '共享转存功能未启用' } },
    })
    const resDisabled = await recordOrcaConversion({
      roomId: room.id,
      seqs: [1],
      targetId: 'wao_test456',
      botName: 'Demo Bot',
    })
    expect(resDisabled).toEqual({ synced: false, degraded: true })
  })

  it('带 [图片 #N] 降级 body 的图文混排消息转 Orca 时主题干净且不与原位 [图1] 重复', () => {
    const m = msg({
      seq: 21,
      body: '1. 顶部栏留白调整 [图片 #1] 参考这里',
      richBody: '<p>1. 顶部栏留白调整 <span data-chat-attachment="0" aria-label="shot.png"></span> 参考这里</p>',
      fileName: 'shot.png',
      mediaType: 'image/png',
    })
    const payload = extractChatOrcaPayload({
      room,
      roomTitle: '研发评审群',
      messages: [m],
      pageAttachments: [],
      allRows: [m],
    })
    expect(payload.messages[0]!.textWithMarkers).toContain('[图1]')
    expect(payload.messages[0]!.textWithMarkers).not.toContain('[图片 #1]')
    const doc = buildOrcaHandoffMarkdown(payload, {
      includeQuotes: false,
      selectedAttachmentIds: ['21:0'],
      mode: 'home',
    })
    expect(doc.subject).toBe('1. 顶部栏留白调整 参考这里')
    expect(doc.subject).not.toContain('[图片 #1]')
  })
})

describe('OrcaHandoffDialog 交互与容错', () => {
  let wrapper: VueWrapper | undefined
  const basePayload = extractChatOrcaPayload({
    room: { id: '0123456789abcdef0123456789abcdef', direct: true },
    roomTitle: 'Bob',
    messages: [msg({ seq: 9, body: '优化知识库默认打开页', fileName: 'kb.png', mediaType: 'image/png' })],
    pageAttachments: [],
    allRows: [],
  })

  beforeEach(() => {
    localStorage.clear()
    vi.stubGlobal('matchMedia', vi.fn().mockReturnValue({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }))
  })

  afterEach(() => {
    wrapper?.unmount()
    wrapper = undefined
    document.body.replaceChildren()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('支持 Bot 预选、禁用已暂停 Bot、切换落点、⌘Enter 首次不传 retryRequestId 及超时安全重试', async () => {
    const send = vi
      .fn()
      .mockResolvedValueOnce({
        ok: false,
        retryable: true,
        retryRequestId: '640f5d34-70da-42ad-9ddb-f0c4e1d61911',
        handoffId: 'wao_retry123',
        stagedFiles: [{ marker: '[图1]', fileName: 'kb.png', localPath: '/tmp/wao_retry123/01-kb.png' }],
        error: '等待响应超时',
      })
      .mockResolvedValueOnce({
        ok: true,
        channel: 'agent_send',
        mode: 'new_chat',
        botId: 'bot-a',
        botName: 'Demo Dev',
        handoffId: 'wao_retry123',
      })

    const bridge: WaoOrcaBridge = {
      listBots: vi.fn().mockResolvedValue({
        installed: true,
        running: true,
        bots: [
          { id: 'bot-paused', name: 'Paused Bot', agent: 'antigravity', paused: true, specialty: 'paused', hasHomeChat: true, chatCount: 1 },
          { id: 'bot-a', name: 'Demo Dev', agent: 'antigravity', paused: false, specialty: '负责演示项目', hasHomeChat: true, chatCount: 1 },
        ],
      }),
      send,
      openBot: vi.fn().mockResolvedValue(true),
    }
    vi.stubGlobal('waoOrcaBridge', bridge)

    wrapper = mount(OrcaHandoffDialog, {
      attachTo: document.body,
      props: { payload: basePayload, memberId: 'member-1' },
    })
    await flushPromises()

    const botTrigger = document.body.querySelector<HTMLButtonElement>('#orca-bot-select')!
    expect(botTrigger.getAttribute('role')).toBe('combobox')
    expect(botTrigger.dataset.value).toBe('bot-a')
    expect(botTrigger.getAttribute('aria-expanded')).toBe('false')

    // 打开自定义 Bot 下拉，确认已暂停 Bot 禁用且支持键盘选择与 Esc 关闭
    botTrigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))
    await flushPromises()
    expect(botTrigger.getAttribute('aria-expanded')).toBe('true')
    const pausedOption = document.body.querySelector<HTMLButtonElement>(
      '[role="option"][data-value="bot-paused"]',
    )!
    expect(pausedOption.disabled).toBe(true)
    const activeOption = document.body.querySelector<HTMLButtonElement>(
      '[role="option"][data-value="bot-a"]',
    )!
    expect(activeOption.getAttribute('aria-selected')).toBe('true')

    // 下拉展开时按 ⌘Enter 不误触提交，Esc 收起下拉
    activeOption.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', metaKey: true, bubbles: true }))
    await flushPromises()
    expect(send).toHaveBeenCalledTimes(0)
    activeOption.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await flushPromises()
    expect(botTrigger.getAttribute('aria-expanded')).toBe('false')

    const newChatBtn = Array.from(document.body.querySelectorAll<HTMLButtonElement>('[role="radio"]')).find((b) =>
      b.textContent?.includes('新对话'),
    )!
    expect(newChatBtn.getAttribute('title')).toContain('新建独立对话')
    newChatBtn.click()
    await flushPromises()

    const textarea = document.body.querySelector<HTMLTextAreaElement>('#orca-instruction')!
    textarea.value = '先出方案'
    textarea.dispatchEvent(new Event('input'))
    textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', metaKey: true, bubbles: true }))
    await flushPromises()

    expect(send).toHaveBeenCalledTimes(1)
    expect(send.mock.calls[0]![0].retryRequestId).toBeUndefined()
    expect(send.mock.calls[0]![0].mode).toBe('new_chat')
    expect(document.body.textContent).toContain('等待响应超时')
    expect(document.body.textContent).toContain('安全重试（不重复发送）')

    const retryBtn = Array.from(document.body.querySelectorAll<HTMLButtonElement>('button')).find((b) =>
      b.textContent?.includes('安全重试'),
    )!
    retryBtn.click()
    await flushPromises()

    expect(send).toHaveBeenCalledTimes(2)
    expect(send.mock.calls[1]![0].retryRequestId).toBe('640f5d34-70da-42ad-9ddb-f0c4e1d61911')
    expect(send.mock.calls[1]![0].retryHandoffId).toBe('wao_retry123')
    expect(send.mock.calls[1]![0].retryStagedFiles).toEqual([
      { marker: '[图1]', fileName: 'kb.png', localPath: '/tmp/wao_retry123/01-kb.png' },
    ])
    expect(wrapper.emitted('sent')).toHaveLength(1)
  })

  it('未安装与未运行 Orca 时显示明确提示和兜底操作，附件失败禁止静默发送', async () => {
    const openBot = vi.fn().mockResolvedValue(true)
    const listBots = vi
      .fn()
      .mockResolvedValueOnce({ installed: false, running: false, bots: [], error: '未检测到本机 Orca' })
      .mockResolvedValueOnce({ installed: true, running: false, bots: [], error: 'Orca 当前未运行' })
      .mockResolvedValueOnce({
        installed: true,
        running: true,
        bots: [{ id: 'bot-1', name: 'Demo Dev', agent: 'antigravity', paused: false, specialty: '', hasHomeChat: true, chatCount: 1 }],
      })
    const send = vi.fn().mockResolvedValue({ ok: false, retryable: false, error: '未能读取附件「kb.png」：附件已撤回' })
    vi.stubGlobal('waoOrcaBridge', { listBots, send, openBot })

    wrapper = mount(OrcaHandoffDialog, {
      attachTo: document.body,
      props: { payload: basePayload, memberId: 'member-1' },
    })
    await flushPromises()
    expect(document.body.textContent).toContain('未检测到本机 Orca')
    expect(document.body.textContent).toContain('复制提示词')

    const retryDetect = Array.from(document.body.querySelectorAll<HTMLButtonElement>('button')).find((b) =>
      b.textContent?.includes('重新检测'),
    )!
    retryDetect.click()
    await flushPromises()
    expect(document.body.textContent).toContain('Orca 当前未运行')

    vi.useFakeTimers()
    const launchBtn = Array.from(document.body.querySelectorAll<HTMLButtonElement>('button')).find((b) =>
      b.textContent?.includes('打开 Orca 并重试'),
    )!
    launchBtn.click()
    await flushPromises()
    expect(openBot).toHaveBeenCalledWith({ launchOnly: true })
    await vi.advanceTimersByTimeAsync(1300)
    vi.useRealTimers()
    await flushPromises()

    const sendBtn = Array.from(document.body.querySelectorAll<HTMLButtonElement>('button')).find((b) =>
      b.textContent?.includes('发送到 Orca'),
    )!
    sendBtn.click()
    await flushPromises()
    expect(document.body.textContent).toContain('未能读取附件「kb.png」：附件已撤回')
    expect(wrapper.emitted('sent')).toBeUndefined()
  })

  it('多选预览展示条数与发件人摘要，并优先展示共享去重提示', async () => {
    const multiPayload = extractChatOrcaPayload({
      room: { id: '0123456789abcdef0123456789abcdef', direct: true },
      roomTitle: 'Bob',
      messages: [
        msg({ seq: 21, author: 'Alice', body: '第一条需求' }),
        msg({ seq: 22, author: 'Bob', body: '补充截图', fileName: 'extra.png', mediaType: 'image/png' }),
      ],
      pageAttachments: [],
      allRows: [],
    })
    vi.stubGlobal('waoOrcaBridge', {
      listBots: vi.fn().mockResolvedValue({
        installed: true,
        running: true,
        bots: [{ id: 'bot-1', name: 'Demo Dev', agent: 'antigravity', paused: false, specialty: '', hasHomeChat: true, chatCount: 1 }],
      }),
      send: vi.fn(),
      openBot: vi.fn().mockResolvedValue(true),
    })

    wrapper = mount(OrcaHandoffDialog, {
      attachTo: document.body,
      props: {
        payload: multiPayload,
        memberId: 'member-1',
        sharedConversions: [
          {
            id: 'conv-1',
            seq: 21,
            kind: 'orca',
            status: 'running',
            creatorId: 'bob',
            creatorName: 'Bob',
            mine: false,
            accessible: false,
            targetId: null,
            targetTitle: null,
            targetStatus: null,
            targetRoute: null,
            meta: { label: 'Demo Dev' },
            createdAt: '2026-12-19T22:00:00',
            updatedAt: '2026-12-19T22:01:00',
          },
        ],
      },
    })
    await flushPromises()

    expect(document.body.textContent).toContain('Bob 已将此内容转给 「Demo Dev」（执行中），仍可再次发送。')
    expect(document.body.textContent).toContain('已选 2 条消息')
    expect(document.body.querySelector('.orca-att-count')?.textContent).toContain('附件 1/1')
    expect(document.body.textContent).toContain('[#21] Alice')
    expect(document.body.textContent).toContain('[#22] Bob')
  })

  it('支持多条超长消息边界展示、禁用音视频附件不可勾选及底栏复制内容', async () => {
    const longToken = 'https://example.test/' + 'verylongsegment-'.repeat(12)
    const boundaryPayload = extractChatOrcaPayload({
      room: { id: '0123456789abcdef0123456789abcdef', direct: false },
      roomTitle: '研发联调群',
      messages: [
        msg({ seq: 31, author: '林墨', body: `第一条超长消息：${longToken}` }),
        msg({ seq: 32, author: '沈清', body: '附带规范与录屏', fileName: 'spec.pdf', mediaType: 'application/pdf' }),
        msg({ seq: 33, author: '周遥', body: '第三条补充说明' }),
      ],
      pageAttachments: [{ seq: 32, idx: 1, fileName: 'demo.mp4', mediaType: 'video/mp4' }],
      allRows: [],
    })
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(window, 'isSecureContext', {
      configurable: true,
      value: true,
    })
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    })
    const send = vi.fn().mockResolvedValue({
      ok: true,
      channel: 'agent_send',
      mode: 'home',
      botId: 'bot-1',
      botName: 'Demo Dev',
      handoffId: 'wao_boundary',
    })
    vi.stubGlobal('waoOrcaBridge', {
      listBots: vi.fn().mockResolvedValue({
        installed: true,
        running: true,
        bots: [{ id: 'bot-1', name: 'Demo Dev', agent: 'antigravity', paused: false, specialty: '负责样式审查', hasHomeChat: true, chatCount: 1 }],
      }),
      send,
      openBot: vi.fn().mockResolvedValue(true),
    })

    wrapper = mount(OrcaHandoffDialog, {
      attachTo: document.body,
      props: { payload: boundaryPayload, memberId: 'member-1' },
    })
    await flushPromises()

    expect(document.body.querySelectorAll('.orca-preview-item')).toHaveLength(3)
    expect(document.body.textContent).toContain(longToken)
    expect(document.body.textContent).toContain('暂不支持直接附带音视频文件')
    // 展开/收起长预览切换
    const expandBtn = document.body.querySelector<HTMLButtonElement>('.orca-preview-expand')!
    expect(expandBtn.textContent?.trim()).toBe('展开')
    expect(expandBtn.getAttribute('aria-expanded')).toBe('false')
    expandBtn.click()
    await flushPromises()
    expect(expandBtn.textContent?.trim()).toBe('收起')
    expect(expandBtn.getAttribute('aria-expanded')).toBe('true')
    expect(document.body.querySelector('.orca-preview-list')?.classList.contains('is-expanded')).toBe(true)

    // 附件横排芯片支持勾选/取消与不可选状态
    expect(document.body.querySelectorAll('.orca-att-chip')).toHaveLength(2)
    expect(document.body.querySelector('.orca-att-count')?.textContent).toContain('附件 1/2')
    const checkboxes = Array.from(document.body.querySelectorAll<HTMLInputElement>('.orca-att-check'))
    expect(checkboxes).toHaveLength(2)
    expect(checkboxes[0]!.disabled).toBe(false)
    expect(checkboxes[0]!.checked).toBe(true)
    expect(checkboxes[1]!.disabled).toBe(true)
    expect(checkboxes[1]!.checked).toBe(false)

    checkboxes[0]!.checked = false
    checkboxes[0]!.dispatchEvent(new Event('change', { bubbles: true }))
    await flushPromises()
    expect(document.body.querySelector('.orca-att-count')?.textContent).toContain('附件 0/2')
    expect(document.body.querySelectorAll('.orca-att-chip')[0]!.classList.contains('is-unchecked')).toBe(true)
    checkboxes[0]!.checked = true
    checkboxes[0]!.dispatchEvent(new Event('change', { bubbles: true }))
    await flushPromises()
    expect(document.body.querySelector('.orca-att-count')?.textContent).toContain('附件 1/2')

    const copyBtn = Array.from(document.body.querySelectorAll<HTMLButtonElement>('button')).find((b) =>
      b.textContent?.includes('复制内容'),
    )!
    copyBtn.click()
    await flushPromises()
    expect(writeText).toHaveBeenCalledTimes(1)
    expect(writeText.mock.calls[0]![0]).toContain(longToken)
    expect(document.body.textContent).not.toContain('⌘Enter 发送')
  })

  it('主按钮快捷键键帽按操作系统分别显示 Ctrl+↵ 与 ⌘↵', async () => {
    vi.stubGlobal('waoOrcaBridge', {
      listBots: vi.fn().mockResolvedValue({
        installed: true,
        running: true,
        bots: [{ id: 'bot-1', name: 'Demo Dev', agent: 'antigravity', paused: false, specialty: '', hasHomeChat: true, chatCount: 1 }],
      }),
      send: vi.fn(),
      openBot: vi.fn().mockResolvedValue(true),
    })

    const originalPlatform = Object.getOwnPropertyDescriptor(Navigator.prototype, 'platform')
    try {
      Object.defineProperty(navigator, 'platform', { configurable: true, value: 'Win32' })
      wrapper = mount(OrcaHandoffDialog, {
        attachTo: document.body,
        props: { payload: basePayload, memberId: 'member-1' },
      })
      await flushPromises()
      expect(document.body.querySelector('.orca-kbd')?.textContent?.trim()).toBe('Ctrl+↵')
      wrapper.unmount()
      document.body.replaceChildren()

      Object.defineProperty(navigator, 'platform', { configurable: true, value: 'MacIntel' })
      wrapper = mount(OrcaHandoffDialog, {
        attachTo: document.body,
        props: { payload: basePayload, memberId: 'member-1' },
      })
      await flushPromises()
      expect(document.body.querySelector('.orca-kbd')?.textContent?.trim()).toBe('⌘↵')
    } finally {
      if (originalPlatform) {
        Object.defineProperty(Navigator.prototype, 'platform', originalPlatform)
      }
      Reflect.deleteProperty(navigator, 'platform')
    }
  })

  it('目标 Bot 下拉支持多行长描述完整展示与切换选中，选项保持自适应高度且禁止被压缩重叠', async () => {
    const longHrDesc =
      '负责根据主人、各项目或其他 Bot 的角色需求，设计并提议创建新的专业角色 Bot（如 UI/UX 设计师、架构师等），并引导统一归集到「HR 新招收的机器人」文件夹。'
    const longWaoDesc = '负责 WAO 项目的开发协作、需求拆解、代码排查与性能优化。'
    const bridge: WaoOrcaBridge = {
      listBots: vi.fn().mockResolvedValue({
        installed: true,
        running: true,
        bots: [
          { id: 'bot-wd', name: '娃弟', agent: 'antigravity', paused: false, specialty: '主人的主要助理与默认入口', hasHomeChat: true, chatCount: 1 },
          { id: 'bot-wao', name: 'WAO 负责人-娃弟Mac', agent: 'antigravity', paused: false, specialty: longWaoDesc, hasHomeChat: true, chatCount: 1 },
          { id: 'bot-amer', name: 'Amer 轶轩分身', agent: 'codex', paused: false, specialty: 'Amer 项目的唯一统筹者与总入口，统一负责所有 Amer 相关事务。', hasHomeChat: true, chatCount: 1 },
          { id: 'bot-hr', name: 'HR bot', agent: 'antigravity', paused: false, specialty: longHrDesc, hasHomeChat: true, chatCount: 1 },
          { id: 'bot-elc', name: 'ELC 负责人', agent: 'antigravity', paused: false, specialty: '负责 ELC 项目的架构、运维排查、系统迁移与日常事务统筹。', hasHomeChat: true, chatCount: 1 },
        ],
      }),
      send: vi.fn(),
      openBot: vi.fn().mockResolvedValue(true),
    }
    vi.stubGlobal('waoOrcaBridge', bridge)

    wrapper = mount(OrcaHandoffDialog, {
      attachTo: document.body,
      props: { payload: basePayload, memberId: 'member-1' },
    })
    await flushPromises()

    // 减噪标杆断言：顶栏无副标题与大图标框、主面无 antigravity/推荐胶囊/常驻简介、补充指令 rows=3、附件为芯片
    const dialogEl = document.body.querySelector<HTMLElement>('[role="dialog"]')!
    expect(dialogEl.getAttribute('aria-label')).toBe('转到 Orca')
    expect(dialogEl.querySelector('.title-icon')).toBeNull()
    expect(dialogEl.querySelector('.dialog-title p')).toBeNull()
    expect(dialogEl.querySelector('.orca-mode-tag')).toBeNull()
    expect(dialogEl.querySelector('.orca-help')).toBeNull()
    expect(dialogEl.textContent).not.toContain('antigravity')
    expect(dialogEl.querySelector<HTMLTextAreaElement>('#orca-instruction')?.getAttribute('rows')).toBe('3')
    expect(dialogEl.querySelectorAll('.orca-att-chip')).toHaveLength(1)

    const trigger = document.body.querySelector<HTMLButtonElement>('#orca-bot-select')!
    expect(trigger.dataset.value).toBe('bot-wd')
    expect(trigger.querySelector('.orca-picker-pill')).toBeNull()

    trigger.click()
    await flushPromises()

    const options = Array.from(document.body.querySelectorAll<HTMLButtonElement>('.orca-picker-option[role="option"]'))
    expect(options).toHaveLength(5)
    expect(options[0]!.getAttribute('aria-selected')).toBe('true')
    expect(options[0]!.querySelector('.orca-option-check')).not.toBeNull()
    expect(options[3]!.querySelector('.orca-option-desc')?.getAttribute('title')).toBe(longHrDesc)
    expect(options[4]!.querySelector('.orca-option-title')?.textContent).toBe('ELC 负责人')
    expect(options[2]!.querySelector('.orca-option-title')?.textContent).toBe('Amer 轶轩分身')
    expect(options[2]!.querySelector('.orca-option-desc')?.textContent).toContain('Amer 项目的唯一统筹者与总入口')

    // 切换到最底部的 ELC 负责人，验证触发器文案、零工程胶囊、选中态与勾选图标同步更新
    options[4]!.click()
    await flushPromises()
    expect(trigger.dataset.value).toBe('bot-elc')
    expect(trigger.querySelector('.orca-picker-name')?.textContent).toBe('ELC 负责人')
    expect(trigger.querySelector('.orca-picker-pill')).toBeNull()
    expect(trigger.getAttribute('aria-expanded')).toBe('false')

    // 再次展开确认 ELC 负责人高亮并带勾选图标
    trigger.click()
    await flushPromises()
    const reopened = Array.from(document.body.querySelectorAll<HTMLButtonElement>('.orca-picker-option[role="option"]'))
    expect(reopened[4]!.getAttribute('aria-selected')).toBe('true')
    expect(reopened[4]!.querySelector('.orca-option-check')).not.toBeNull()
    expect(reopened[0]!.getAttribute('aria-selected')).toBe('false')
    expect(reopened[0]!.querySelector('.orca-option-check')).toBeNull()

    // 验证组件样式防止 flex 压缩导致多行选项文字溢出重叠，并具备滚动底缘渐隐与缓冲保护
    expect(orcaHandoffDialogSource).toMatch(/\.orca-picker-option\s*\{[^}]*flex:\s*0\s+0\s+auto/)
    expect(orcaHandoffDialogSource).toMatch(/\.orca-picker-option\s*\{[^}]*height:\s*auto/)
    expect(orcaHandoffDialogSource).toMatch(/\.orca-option-desc\s*\{[^}]*-webkit-line-clamp:\s*2/)
    expect(orcaHandoffDialogSource).toMatch(/\.orca-option-desc\s*\{[^}]*overflow:\s*hidden/)
    expect(orcaHandoffDialogSource).toMatch(/\.orca-picker-list\s*\{[^}]*padding:\s*4px\s+4px\s+8px/)
    expect(orcaHandoffDialogSource).toMatch(/\.orca-att-chips\s*\{[^}]*max-height:\s*148px/)
    expect(orcaHandoffDialogSource).toMatch(/\.orca-att-chips\.has-more-below\s*\{[^}]*mask-image:/)
    expect(orcaHandoffDialogSource).toMatch(/\.orca-preview-text\.is-expanded\.has-more-below\s*\{[^}]*padding-bottom:\s*12px/)
  })

  it('本机桥接抛出 Tauri 原始字符串错误时原样透出具体原因，绝不吞成笼统报错', async () => {
    const bridge: WaoOrcaBridge = {
      listBots: vi.fn().mockResolvedValue({
        installed: true,
        running: true,
        bots: [
          { id: 'bot-dev', name: '研发负责人', agent: 'codex', paused: false, specialty: '', hasHomeChat: true, chatCount: 1 },
        ],
      }),
      send: vi.fn().mockRejectedValue('单次最多附带 20 个图片或文件'),
      openBot: vi.fn().mockResolvedValue(true),
    }
    vi.stubGlobal('waoOrcaBridge', bridge)

    wrapper = mount(OrcaHandoffDialog, {
      attachTo: document.body,
      props: { payload: basePayload, memberId: 'member-1' },
    })
    await flushPromises()

    const submitBtn = Array.from(document.body.querySelectorAll<HTMLButtonElement>('button')).find(
      (b) => b.textContent?.includes('发送到 Orca'),
    )!
    submitBtn.click()
    await flushPromises()

    const errorEl = document.body.querySelector('.orca-error')
    expect(errorEl?.textContent).toContain('单次最多附带 20 个图片或文件')
    expect(errorEl?.textContent).not.toContain('发送到 Orca 失败，请重试。')
  })

  it('桌面端挂载时静默预热附件、未发送关闭时取消预热，多附件发送中展示准确进度并在失败后可重试', async () => {
    const warmAttachments = vi.fn().mockResolvedValue({ ok: true, generation: 42 })
    const cancelWarmAttachments = vi.fn().mockResolvedValue({ ok: true })
    let resolveSend!: (value: { ok: boolean; error?: string; botId?: string; botName?: string; handoffId?: string }) => void
    const send = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveSend = resolve
          }),
      )
      .mockResolvedValueOnce({
        ok: true,
        botId: 'bot-dev',
        botName: '研发负责人',
        handoffId: 'wao_retry_done',
      })
    vi.stubGlobal('waoOrcaBridge', {
      listBots: vi.fn().mockResolvedValue({
        installed: true,
        running: true,
        bots: [
          { id: 'bot-dev', name: '研发负责人', agent: 'codex', paused: false, specialty: '', hasHomeChat: true, chatCount: 1 },
        ],
      }),
      send,
      openBot: vi.fn().mockResolvedValue(true),
      warmAttachments,
      cancelWarmAttachments,
    })

    const multiPayload = extractChatOrcaPayload({
      room: { id: '0123456789abcdef0123456789abcdef', direct: true },
      roomTitle: 'Bob',
      messages: [
        msg({ seq: 11, body: '图1', fileName: 'a.png', mediaType: 'image/png' }),
        msg({ seq: 12, body: '图2', fileName: 'b.png', mediaType: 'image/png' }),
      ],
      pageAttachments: [],
      allRows: [],
    })

    // 1. 打开后未发送直接关闭 -> 触发 warmAttachments 与 cancelWarmAttachments
    wrapper = mount(OrcaHandoffDialog, {
      attachTo: document.body,
      props: { payload: multiPayload, memberId: 'member-1' },
    })
    await flushPromises()
    expect(warmAttachments).toHaveBeenCalledTimes(1)
    expect(warmAttachments).toHaveBeenCalledWith([
      '/api/conversations/0123456789abcdef0123456789abcdef/files/11',
      '/api/conversations/0123456789abcdef0123456789abcdef/files/12',
    ])
    wrapper.unmount()
    await flushPromises()
    expect(cancelWarmAttachments).toHaveBeenCalledWith(42)
    document.body.replaceChildren()

    // 2. 多附件发送挂起期间展示准确同步提示，失败后可重试并最终成功
    wrapper = mount(OrcaHandoffDialog, {
      attachTo: document.body,
      props: { payload: multiPayload, memberId: 'member-1' },
    })
    await flushPromises()

    const submitBtn = () =>
      Array.from(document.body.querySelectorAll<HTMLButtonElement>('button')).find(
        (b) => b.classList.contains('orca-submit-btn'),
      )!
    submitBtn().click()
    await flushPromises()
    expect(submitBtn().textContent).toContain('发送中…')
    expect(document.body.querySelector('.orca-sending-hint')?.textContent).toContain(
      '正在同步 2 个附件并投递至 Orca…',
    )

    resolveSend({ ok: false, error: '网络波动导致失败' })
    await flushPromises()
    expect(document.body.querySelector('.orca-sending-hint')).toBeNull()
    expect(document.body.querySelector('.orca-error')?.textContent).toContain('网络波动导致失败')

    submitBtn().click()
    await flushPromises()
    expect(wrapper.emitted('sent')).toHaveLength(1)
  })
})

describe('formatOrcaDispatchError 错误原因透出与状态码映射', () => {
  it('优先透出后端中文原因、Tauri 字符串拒絶与结构化错误码，并将 HTTP 状态码与超时/断网映射为具体可行动中文提示', () => {
    expect(formatOrcaDispatchError('单次最多附带 20 个图片或文件')).toBe('单次最多附带 20 个图片或文件')
    expect(
      formatOrcaDispatchError({
        response: {
          status: 400,
          data: { message: '附件数量超限（最多 60 个，当前 61 个），请减少勾选后重试' },
        },
      }),
    ).toBe('附件数量超限（最多 60 个，当前 61 个），请减少勾选后重试')

    expect(
      formatOrcaDispatchError({
        status: 400,
        message: 'Request failed with status code 400',
        errorCode: 'ORCA_ATTACHMENTS_LIMIT_EXCEEDED',
        errorData: { max: 60, current: 65 },
      }),
    ).toContain('最多 60 个，当前 65 个')

    expect(
      formatOrcaDispatchError({
        status: 400,
        message: '请求失败',
        errorCode: 'ORCA_ATTACHMENTS_SIZE_EXCEEDED',
        errorData: { maxMb: 200, currentMb: 245 },
      }),
    ).toContain('200 MB')

    expect(
      formatOrcaDispatchError({ code: 'ECONNABORTED', message: 'timeout of 10000ms exceeded' }),
    ).toBe('请求超时，请稍后重试或减少附件数量。')

    expect(formatOrcaDispatchError({ code: 'ERR_NETWORK', message: 'Network Error' })).toBe(
      '网络连接异常或已断网，请检查网络后重试。',
    )

    const statusCases: Array<[number, string]> = [
      [400, '请求参数无效'],
      [401, '登录状态已过期'],
      [403, '权限不足'],
      [404, '不存在'],
      [413, '总大小超出上限'],
      [422, '校验未通过'],
      [429, '过于频繁'],
      [502, '网关'],
      [503, '暂不可用'],
      [504, '响应超时'],
    ]
    for (const [status, expectedFragment] of statusCases) {
      const msg = formatOrcaDispatchError({
        response: { status },
        message: `Request failed with status code ${status}`,
      })
      expect(msg).toContain(expectedFragment)
    }

    expect(formatOrcaDispatchError(new TypeError("Cannot read properties of undefined (reading 'id')"), '自定义兜底')).toBe(
      '自定义兜底',
    )
    expect(MAX_ORCA_ATTACHMENTS).toBe(60)
  })
})

describe('Orca 6 态细粒度与单/多条批次元数据解析', () => {
  it('按 6 态映射状态并按 needs_you > failed > running > queued > delivered > done 选取最高关注态', () => {
    expect(resolveOrcaReceiptState('queued')).toBe('queued')
    expect(resolveOrcaReceiptState('delivered')).toBe('delivered')
    expect(resolveOrcaReceiptState('succeeded')).toBe('delivered')
    expect(resolveOrcaReceiptState('running')).toBe('running')
    expect(resolveOrcaReceiptState('needs_you')).toBe('needs_you')
    expect(resolveOrcaReceiptState('done')).toBe('done')
    expect(resolveOrcaReceiptState('failed')).toBe('failed')
    expect(resolveOrcaReceiptState(undefined)).toBe('delivered')

    const picked1 = pickPrimaryOrcaConversion([
      { status: 'done' },
      { status: 'delivered' },
      { status: 'queued' },
    ])
    expect(picked1?.status).toBe('queued')

    const picked2 = pickPrimaryOrcaConversion([
      { status: 'running' },
      { status: 'failed' },
      { status: 'queued' },
    ])
    expect(picked2?.status).toBe('failed')

    const picked3 = pickPrimaryOrcaConversion([
      { status: 'failed' },
      { status: 'needs_you' },
      { status: 'running' },
    ])
    expect(picked3?.status).toBe('needs_you')
  })

  it('旧记录缺省按 batchCount = 1 兼容，多条合并按升序去重格式化范围文案', () => {
    expect(parseOrcaBatchMeta(null)).toEqual({ batchCount: 1, sourceSeqs: [] })
    expect(parseOrcaBatchMeta({ label: 'LegacyBot' })).toEqual({ batchCount: 1, sourceSeqs: [] })
    expect(formatOrcaBatchRange({ label: 'LegacyBot' })).toBe('')

    expect(parseOrcaBatchMeta({ batchCount: 3, sourceSeqs: [6316, 6314, 6315, 6314] })).toEqual({
      batchCount: 3,
      sourceSeqs: [6314, 6315, 6316],
    })
    expect(formatOrcaBatchRange({ batchCount: 3, sourceSeqs: [6314, 6315, 6316] })).toBe(
      '合并转交 3 条消息（#6314–#6316）',
    )
    expect(formatOrcaBatchRange({ batchCount: 2 })).toBe('合并转交 2 条消息')
  })
})
