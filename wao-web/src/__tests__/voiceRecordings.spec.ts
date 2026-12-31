import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import VoiceRecapSandboxFrame from '@/components/voice/VoiceRecapSandboxFrame.vue'
import VoiceAnalysisCards from '@/components/voice/VoiceAnalysisCards.vue'
import VoiceRecordingsView from '@/views/VoiceRecordingsView.vue'
import {
  normalizeVoiceImportResult,
  normalizeVoiceSyncStatus,
  type WaoVoiceSyncEvent,
  type WaoVoiceSyncImportProgress,
  type WaoVoiceSyncImportResult,
} from '@/api/voiceRecordings'
import {
  buildSandboxedRecapHtml,
  htmlToCleanMarkdown,
  MAX_VOICE_TEMPLATES,
  parseResizeMessageHeight,
  parseWetypeJsonImport,
  splitHighlightSegments,
  validateTemplatesPayload,
  VOICE_SANDBOX_CSP,
} from '@/utils/voiceRecordingContent'

const apiMocks = vi.hoisted(() => ({
  fetchVoiceRecordingFolders: vi.fn(),
  fetchVoiceRecordings: vi.fn(),
  fetchVoiceRecordingDetail: vi.fn(),
  fetchVoiceAnalysisTemplates: vi.fn(),
  deleteVoiceRecordingFolder: vi.fn(),
  createVoiceRecordingFolder: vi.fn(),
  patchVoiceRecording: vi.fn(),
  toast: vi.fn(),
}))

vi.mock('@/composables/toast', () => ({
  toast: apiMocks.toast,
}))

vi.mock('@/api/voiceRecordings', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/voiceRecordings')>()
  return {
    ...actual,
    fetchVoiceRecordingFolders: apiMocks.fetchVoiceRecordingFolders,
    fetchVoiceRecordings: apiMocks.fetchVoiceRecordings,
    fetchVoiceRecordingDetail: apiMocks.fetchVoiceRecordingDetail,
    fetchVoiceAnalysisTemplates: apiMocks.fetchVoiceAnalysisTemplates,
    deleteVoiceRecordingFolder: apiMocks.deleteVoiceRecordingFolder,
    patchVoiceRecording: apiMocks.patchVoiceRecording,
    createVoiceRecordingFolder: apiMocks.createVoiceRecordingFolder,
    updateVoiceRecordingFolder: vi.fn(),
    createVoiceRecording: vi.fn(),
    deleteVoiceRecording: vi.fn(),
    analyzeVoiceRecording: vi.fn(),
    convertVoiceActionToTodo: vi.fn(),
    archiveVoiceRecording: vi.fn(),
    saveVoiceAnalysisTemplates: vi.fn(),
  }
})

vi.mock('vue-router', () => ({
  useRoute: () => ({ query: {}, params: {}, name: 'voice-recordings', fullPath: '/voice-recordings' }),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}))

describe('voiceRecordingContent utilities', () => {
  it('injects strict offline CSP and resize bridge into sandboxed recap HTML', () => {
    const html = buildSandboxedRecapHtml('<html><head><title>Recap</title></head><body><div>内容</div></body></html>')
    expect(html).toContain(VOICE_SANDBOX_CSP)
    expect(html).toContain('voice-recorder:resize')
  })

  it('validates voice-recorder:resize height strictly against iframe contentWindow', () => {
    const fakeWin = {} as Window
    const otherWin = {} as Window
    const iframe = { contentWindow: fakeWin } as unknown as HTMLIFrameElement

    expect(
      parseResizeMessageHeight({ source: otherWin, data: { type: 'voice-recorder:resize', height: 600 } }, iframe),
    ).toBeNull()
    expect(
      parseResizeMessageHeight({ source: fakeWin, data: { type: 'other', height: 600 } }, iframe),
    ).toBeNull()
    expect(
      parseResizeMessageHeight({ source: fakeWin, data: { type: 'voice-recorder:resize', height: -10 } }, iframe),
    ).toBeNull()
    expect(
      parseResizeMessageHeight({ source: fakeWin, data: { type: 'voice-recorder:resize', height: 720 } }, iframe),
    ).toBe(720)
    expect(
      parseResizeMessageHeight({ source: fakeWin, data: { type: 'voice-recorder:resize', height: 99999 } }, iframe),
    ).toBe(12000)
  })

  it('strips script/style/iframe tags when converting raw HTML to clean Markdown', () => {
    const md = htmlToCleanMarkdown(
      '<style>body{color:red}</style><script>alert(1)</script><h1>会议结论</h1><p>核心方案确认</p><ul><li>步骤一</li></ul><iframe src="https://evil.example"></iframe>',
    )
    expect(md).toContain('# 会议结论')
    expect(md).toContain('核心方案确认')
    expect(md).toContain('- 步骤一')
    expect(md).not.toContain('alert(1)')
    expect(md).not.toContain('color:red')
    expect(md).not.toContain('<iframe')
    expect(md).not.toContain('<script')
  })

  it('enforces max 8 custom templates and 4000 char preference limit', () => {
    const nineTemplates = Array.from({ length: MAX_VOICE_TEMPLATES + 1 }, (_, i) => ({
      id: `t${i}`,
      name: `模板 ${i}`,
      prompt: '提炼要点',
    }))
    const tooMany = validateTemplatesPayload(nineTemplates)
    expect(tooMany.ok).toBe(false)

    const tooLong = validateTemplatesPayload([
      { id: 't1', name: '超长模板', prompt: '字'.repeat(4010) },
    ])
    expect(tooLong.ok).toBe(false)

    const ok = validateTemplatesPayload([
      { id: 't1', name: '周会模板', prompt: '输出要点、分工与待办' },
    ])
    expect(ok.ok).toBe(true)
  })

  it('parses WeType JSON import and highlights transcript keywords safely', () => {
    const parsed = parseWetypeJsonImport(
      JSON.stringify({
        voiceID: 'v-99',
        version: 2,
        title: '测试纪要',
        asrText: '讨论了架构设计与Wao待办联动。',
        html: '<div>HTML</div>',
      }),
    )
    expect(parsed.externalVoiceId).toBe('v-99')
    expect(parsed.externalVersion).toBe(2)

    const { segments } = splitHighlightSegments('讨论 WAO 架构与 wao 闭环', 'wao')
    expect(segments.filter((s) => s.match)).toHaveLength(2)
  })
})

describe('VoiceRecapSandboxFrame', () => {
  const RAW = '<html><body><svg><circle r="10"/></svg><p>原版内容</p></body></html>'

  it('renders iframe with sandbox="allow-scripts" (no allow-same-origin), offline CSP and no developer banner', () => {
    const wrapper = mount(VoiceRecapSandboxFrame, { props: { rawHtml: RAW, title: '评审纪要' } })
    const iframe = wrapper.find('iframe')
    expect(iframe.exists()).toBe(true)
    expect(iframe.attributes('sandbox')).toBe('allow-scripts')
    expect(iframe.attributes('sandbox')).not.toContain('allow-same-origin')
    expect(iframe.attributes('referrerpolicy')).toBe('no-referrer')
    expect(iframe.attributes('srcdoc')).toContain(VOICE_SANDBOX_CSP)
    expect(iframe.attributes('srcdoc')).toContain('ResizeObserver')
    expect(iframe.attributes('srcdoc')).toContain('voice-recorder:resize')
    // 产品界面零工程黑话
    expect(wrapper.find('.sandbox-banner').exists()).toBe(false)
    for (const jargon of ['CSP', '同源', 'sandbox', '沙箱', '兜底', 'v1008001']) {
      expect(wrapper.text()).not.toContain(jargon)
    }
    expect(wrapper.html()).not.toContain('v-html')
    wrapper.unmount()
  })

  it('syncs iframe height only from its own contentWindow, clamps to a sane maximum and never shrinks below the reading area', async () => {
    const wrapper = mount(VoiceRecapSandboxFrame, {
      props: { rawHtml: RAW, title: '评审纪要' },
      attachTo: document.body,
    })
    const iframe = wrapper.find('iframe').element as HTMLIFrameElement
    const heightOf = () => iframe.style.height

    const fromFrame = (height: unknown) =>
      window.dispatchEvent(
        new MessageEvent('message', {
          data: { type: 'voice-recorder:resize', height },
          source: iframe.contentWindow,
        }),
      )

    fromFrame(1800)
    await flushPromises()
    expect(heightOf()).toBe('1800px')

    // 外部窗口伪造的高度被忽略
    window.dispatchEvent(
      new MessageEvent('message', { data: { type: 'voice-recorder:resize', height: 3 }, source: window }),
    )
    await flushPromises()
    expect(heightOf()).toBe('1800px')

    // 非法值被忽略，极端值夹紧到上限
    fromFrame(-5)
    fromFrame('NaN')
    await flushPromises()
    expect(heightOf()).toBe('1800px')
    fromFrame(999999)
    await flushPromises()
    expect(heightOf()).toBe('12000px')

    // 内容切换时整体重建 iframe（避免原地替换 srcdoc 后空白），并重置高度
    await wrapper.setProps({ rawHtml: '<html><body><p>另一条总结</p></body></html>' })
    await flushPromises()
    const rebuilt = wrapper.find('iframe').element as HTMLIFrameElement
    expect(rebuilt).not.toBe(iframe)
    expect(rebuilt.getAttribute('srcdoc')).toContain('另一条总结')
    expect(rebuilt.getAttribute('sandbox')).toBe('allow-scripts')

    // 卸载后不再响应
    wrapper.unmount()
    fromFrame(500)
  })

  it('shows a gentle empty state without analysis entry when the recording has no original summary', async () => {
    const wrapper = mount(VoiceRecapSandboxFrame, { props: { rawHtml: null, title: '手动纪要' } })
    expect(wrapper.find('iframe').exists()).toBe(false)
    expect(wrapper.text()).toContain('这条纪要暂无总结')
    expect(wrapper.text()).not.toContain('WAO 定制分析')
    const buttons = wrapper.findAll('button')
    await buttons[0]!.trigger('click')
    await buttons[1]!.trigger('click')
    expect(wrapper.emitted('switchTab')).toEqual([['edit'], ['asr']])
  })
})

describe('VoiceAnalysisCards', () => {
  const sampleAnalysis = JSON.stringify({
    category: '需求评审纪要',
    summary: '打通五类信息卡与待办闭环',
    sections: [
      { id: 's1', type: 'keypoints', title: '核心结论', items: [{ id: 'k1', text: '原位直编保覆盖' }] },
      {
        id: 's2',
        type: 'steps',
        title: '业务流转',
        steps: [
          { id: 'st1', label: '01 同步', detail: '定稿自动同步入未分类' },
          { id: 'st2', label: '02 归档', detail: '一键写入知识库' },
        ],
      },
      {
        id: 's3',
        type: 'columns',
        title: '角色分工',
        columns: [{ id: 'c1', name: '中台', tag: '服务端', desc: '幂等与权限隔离' }],
      },
      {
        id: 's4',
        type: 'metrics',
        title: '效率指标',
        metrics: [{ id: 'm1', label: '整理降幅', value: '-85%', pct: 85 }],
      },
      {
        id: 's5',
        type: 'actions',
        title: '行动项',
        actions: [
          { id: 'a1', text: '补齐单测', done: false, todoTaskId: null },
          { id: 'a2', text: '完成视觉审查', done: true, todoTaskId: 't_123' },
        ],
      },
    ],
  })

  it('renders all 5 card types, switches steps, emits inline edits and todo conversion', async () => {
    const wrapper = mount(VoiceAnalysisCards, {
      props: {
        title: '架构评审',
        metaLine: '今天 10:00 · 12 分钟',
        analysisJson: sampleAnalysis,
        selectedTemplateId: 'review',
        customTemplates: [],
        analyzing: false,
        analyzeError: '',
        savingInline: false,
        convertingActionId: '',
        userEdited: false,
      },
    })

    expect(wrapper.find('.num-list').exists()).toBe(true)
    expect(wrapper.find('.flow-strip').exists()).toBe(true)
    expect(wrapper.find('.role-grid').exists()).toBe(true)
    expect(wrapper.find('.bar-list').exists()).toBe(true)
    expect(wrapper.find('.action-list').exists()).toBe(true)

    // Switch step
    const stepBtns = wrapper.findAll('.fstep')
    await stepBtns[1]!.trigger('click')
    expect(wrapper.find('.fstep-pane').text()).toContain('一键写入知识库')

    // Inline edit blur emits updated JSON
    const editableKeypoint = wrapper.find('.num-row .editable-span')
    editableKeypoint.element.textContent = '修改后的核心结论'
    await editableKeypoint.trigger('blur')
    expect(wrapper.emitted('saveAnalysis')?.[0]?.[0]).toContain('修改后的核心结论')

    // Click convert todo on unconverted action
    const todoBtns = wrapper.findAll('.todo-convert-btn')
    expect(todoBtns[0]!.text()).toContain('转为 WAO 待办')
    expect(todoBtns[1]!.text()).toContain('已转待办')
    await todoBtns[0]!.trigger('click')
    expect(wrapper.emitted('convertTodo')?.[0]?.[0]).toMatchObject({ id: 'a1' })
  })

  it('reveals unconverted todo button on row hover/focus-within with touch fallback and zero heavy paint hints', () => {
    const src = readFileSync(resolve(__dirname, '../components/voice/VoiceAnalysisCards.vue'), 'utf8')
    expect(src).toContain('.todo-convert-btn:not(.converted)')
    expect(src).toContain('.action-row:hover .todo-convert-btn:not(.converted)')
    expect(src).toContain('.action-row:focus-within .todo-convert-btn:not(.converted)')
    expect(src).toMatch(/@media\s*\(hover:\s*none\),\s*\(pointer:\s*coarse\)/)
    expect(src).not.toMatch(/backdrop-filter:(?!\s*none\b)/i)
    expect(src).not.toContain('will-change:')
  })
})

const popoverStub = { name: 'WaoPopover', template: '<div class="popover-stub"><slot /></div>' }
const mountView = () => mount(VoiceRecordingsView, { global: { stubs: { WaoPopover: popoverStub } } })

function makeSummary(over: Record<string, unknown>) {
  return {
    folderId: null,
    source: 'wetype_mac',
    externalVoiceId: 'v1',
    externalVersion: 1008001,
    recordedAt: Date.now(),
    durationMs: 23 * 60_000,
    excerpt: '摘要',
    hasRawHtml: true,
    hasAnalysis: false,
    userEdited: false,
    waoTemplateId: null,
    archivedDocId: null,
    ...over,
  }
}

function makeBridge(statusOverride: Record<string, unknown> = {}) {
  return {
    getStatus: vi.fn().mockResolvedValue({
      available: true,
      enabled: true,
      totalFinal: 126,
      pendingCount: 0,
      syncing: false,
      ...statusOverride,
    }),
    setEnabled: vi.fn().mockResolvedValue(undefined),
    importHistory: vi.fn().mockResolvedValue({ total: 10, created: 6, updated: 2, skipped: 1, failed: 1 }),
    onSynced: vi.fn().mockReturnValue(() => {}),
    onImportProgress: vi.fn().mockReturnValue(() => {}),
  }
}

describe('VoiceRecordingsView minimal redesign', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    delete window.waoVoiceSync
    localStorage.clear()
    apiMocks.fetchVoiceRecordingFolders.mockResolvedValue({ folders: [], totalCount: 2, uncategorizedCount: 2 })
    apiMocks.fetchVoiceRecordings.mockResolvedValue([
      makeSummary({ id: 'vr-1', title: '新录音草稿', userEdited: true }),
      makeSummary({
        id: 'vr-2',
        externalVersion: 2,
        title: '一条很长很长的会议录音标题'.repeat(6),
        recordedAt: Date.now() - 3600_000,
      }),
    ])
    apiMocks.fetchVoiceRecordingDetail.mockResolvedValue({
      id: 'vr-1',
      folderId: null,
      source: 'wetype_mac',
      externalVoiceId: 'v1',
      externalVersion: 1008001,
      title: '新录音草稿',
      recordedAt: Date.now(),
      durationMs: 23 * 60_000,
      transcriptText: '第一段讨论 WAO 架构。\n第二段继续讨论 wao 闭环与待办。',
      rawHtml: '<html><body><p>原版 HTML</p></body></html>',
      shareToken: null,
      editableMarkdown: '# 手改文档',
      userEdited: true,
      waoAnalysisJson: null,
      waoTemplateId: null,
      archivedDocId: null,
    })
  })

  afterEach(() => {
    delete window.waoVoiceSync
    vi.clearAllMocks()
  })

  it('renders the 3-layer minimal sidebar on pure Web: title + total, search, flat list; no lock pill / import / version chips / drag hint / sync dot', async () => {
    const wrapper = mountView()
    await flushPromises()

    const sidebar = wrapper.find('aside.voice-sidebar')
    expect(sidebar.find('.sidebar-title strong').text()).toBe('录音纪要')
    expect(sidebar.find('[data-testid="voice-total"]').text()).toBe('2')
    expect(sidebar.find('input[type="search"]').attributes('placeholder')).toBe('搜索标题或原文...')

    const text = sidebar.text()
    for (const banned of ['仅本人可见', '导入', '拖拽', '全部', '未分类', 'v1008001', 'v2', '已保护']) {
      expect(text).not.toContain(banned)
    }
    expect(sidebar.find('.privacy-badge').exists()).toBe(false)
    expect(sidebar.find('.sidebar-foot').exists()).toBe(false)
    expect(sidebar.find('.bucket-strip').exists()).toBe(false)
    expect(wrapper.text()).not.toContain('导入')
    // 纯 Web 无桥接：不出现同步绿点，也不报错
    expect(sidebar.find('[data-testid="voice-sync-dot"]').exists()).toBe(false)
    expect(sidebar.find('[data-testid="voice-new-folder"]').exists()).toBe(true)

    // 双行卡片：标题 + 时间与时长
    const cards = sidebar.findAll('[data-testid="voice-rec-card"]')
    expect(cards).toHaveLength(2)
    expect(cards[0]!.findAll('span')).toHaveLength(2)
    expect(cards[0]!.text()).toMatch(/今天 \d{2}:\d{2} · 23 分钟/)
    expect(sidebar.find('[data-testid="voice-flat-list"]').exists()).toBe(true)
    expect(sidebar.find('.folder-head').exists()).toBe(false)

    // 拖拽保留，且绝不拦截 mousedown（Mac WKWebView dragstart 兼容）
    const card = cards[0]!
    expect(card.attributes('draggable')).toBe('true')
    const mousedown = new MouseEvent('mousedown', { bubbles: true, cancelable: true })
    card.element.dispatchEvent(mousedown)
    expect(mousedown.defaultPrevented).toBe(false)
    wrapper.unmount()
  })

  it('shows folder groups only when custom folders exist, and falls back to flat list after the last folder is deleted', async () => {
    apiMocks.createVoiceRecordingFolder.mockResolvedValue({ id: 'f-1', name: '需求评审', sortOrder: 0, count: 0 })
    const wrapper = mountView()
    await flushPromises()
    expect(wrapper.find('.folder-head').exists()).toBe(false)

    // 新建文件夹：弹层只有输入框与创建按钮
    apiMocks.fetchVoiceRecordingFolders.mockResolvedValue({
      folders: [{ id: 'f-1', name: '需求评审', sortOrder: 0, count: 1 }],
      totalCount: 2,
      uncategorizedCount: 1,
    })
    apiMocks.fetchVoiceRecordings.mockResolvedValue([
      makeSummary({ id: 'vr-1', title: '新录音草稿', userEdited: true }),
      makeSummary({ id: 'vr-2', folderId: 'f-1', title: '已分类评审会' }),
    ])
    await wrapper.get('[data-testid="voice-new-folder"]').trigger('click')
    const popover = wrapper.get('[data-testid="voice-folder-popover"]')
    await popover.get('input').setValue('需求评审')
    await popover.get('form').trigger('submit')
    await flushPromises()
    expect(apiMocks.createVoiceRecordingFolder).toHaveBeenCalledWith('需求评审')

    expect(wrapper.find('[data-testid="voice-flat-list"]').exists()).toBe(false)
    const groups = wrapper.findAll('.folder-group')
    expect(groups).toHaveLength(2)
    expect(wrapper.get('[data-testid="voice-group-uncategorized"]').text()).toContain('未分类')
    expect(wrapper.get('[data-testid="voice-group-folder"]').text()).toContain('需求评审')
    expect(wrapper.get('[data-testid="voice-group-folder"]').text()).toContain('已分类评审会')
    // 即使有文件夹，也不出现「全部」胶囊与底部拖拽灰字
    expect(wrapper.get('aside').text()).not.toContain('全部')
    expect(wrapper.get('aside').text()).not.toContain('拖拽')

    // 删除最后一个文件夹：无损退回未分类并恢复平铺
    apiMocks.deleteVoiceRecordingFolder.mockResolvedValue(undefined)
    await wrapper.get('.folder-op-btn.danger').trigger('click')
    expect(document.body.textContent).toContain('文件夹里的录音纪要会自动回到未分类')
    apiMocks.fetchVoiceRecordingFolders.mockResolvedValue({ folders: [], totalCount: 2, uncategorizedCount: 2 })
    apiMocks.fetchVoiceRecordings.mockResolvedValue([
      makeSummary({ id: 'vr-1', title: '新录音草稿' }),
      makeSummary({ id: 'vr-2', title: '已分类评审会' }),
    ])
    const confirmBtn = Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.trim() === '删除文件夹')
    expect(confirmBtn).toBeTruthy()
    confirmBtn!.click()
    await flushPromises()
    expect(apiMocks.deleteVoiceRecordingFolder).toHaveBeenCalledWith('f-1')
    expect(wrapper.find('.folder-head').exists()).toBe(false)
    expect(wrapper.find('[data-testid="voice-flat-list"]').exists()).toBe(true)
    expect(wrapper.findAll('[data-testid="voice-rec-card"]')).toHaveLength(2)
    wrapper.unmount()
  })

  it('collapses sync management into a dot popover: status, pause/resume, rescan and Fn + A hint', async () => {
    const bridge = makeBridge()
    window.waoVoiceSync = bridge
    const wrapper = mountView()
    await flushPromises()

    const dot = wrapper.get('[data-testid="voice-sync-dot"]')
    // 平时 0 文字占位
    expect(dot.text()).toBe('')
    expect(wrapper.find('[data-testid="voice-sync-popover"]').exists()).toBe(false)
    expect(wrapper.get('aside').text()).not.toContain('Fn')
    expect(dot.get('.sync-dot').classes()).toContain('active')

    await dot.trigger('click')
    const pop = wrapper.get('[data-testid="voice-sync-popover"]')
    expect(pop.text()).toContain('自动同步中 · 已同步 126 条')
    expect(pop.get('[data-testid="voice-sync-toggle"]').text()).toBe('暂停同步')
    expect(pop.get('[data-testid="voice-sync-rescan"]').text()).toBe('重新扫描本机')
    const hint = pop.get('[data-testid="voice-sync-hint"]')
    expect(hint.findAll('kbd').map((el) => el.text())).toEqual(['Fn', 'A'])
    expect(hint.text()).toContain('开始录音，定稿自动同步')

    // 暂停 → 恢复
    bridge.getStatus.mockResolvedValue({ available: true, enabled: false, totalFinal: 126, pendingCount: 0, syncing: false })
    await pop.get('[data-testid="voice-sync-toggle"]').trigger('click')
    await flushPromises()
    expect(bridge.setEnabled).toHaveBeenCalledWith(false)
    expect(wrapper.get('[data-testid="voice-sync-toggle"]').text()).toBe('恢复同步')
    expect(wrapper.get('[data-testid="voice-sync-popover"]').text()).toContain('自动同步已暂停')

    // 重新扫描本机（兜底）
    await wrapper.get('[data-testid="voice-sync-rescan"]').trigger('click')
    await flushPromises()
    expect(bridge.importHistory).toHaveBeenCalledWith(undefined)
    expect(apiMocks.toast).toHaveBeenCalledWith(
      '扫描完成：新增 6 条，更新 2 条，已是最新 1 条，失败 1 条',
      'ri-download-cloud-2-line',
    )
    wrapper.unmount()
  })

  it('disables sync actions and hides Fn + A when the WeChat IME directory is not found', async () => {
    apiMocks.fetchVoiceRecordings.mockResolvedValue([])
    apiMocks.fetchVoiceRecordingFolders.mockResolvedValue({ folders: [], totalCount: 0, uncategorizedCount: 0 })
    window.waoVoiceSync = makeBridge({ available: false, enabled: false })
    const wrapper = mountView()
    await flushPromises()
    await wrapper.get('[data-testid="voice-sync-dot"]').trigger('click')
    const pop = wrapper.get('[data-testid="voice-sync-popover"]')
    expect(pop.text()).toContain('未检测到微信输入法')
    expect(pop.get('[data-testid="voice-sync-toggle"]').attributes('disabled')).toBeDefined()
    expect(pop.get('[data-testid="voice-sync-rescan"]').attributes('disabled')).toBeDefined()
    expect(pop.find('[data-testid="voice-sync-hint"]').exists()).toBe(false)
    expect(wrapper.get('aside').text()).not.toContain('导入')
    wrapper.unmount()
  })

  it('tracks background sync progress without toast spam and keeps a single toast for live events', async () => {
    const handlers: {
      synced: ((ev: WaoVoiceSyncEvent) => void) | null
      progress: ((p: WaoVoiceSyncImportProgress) => void) | null
    } = { synced: null, progress: null }
    const bridge = makeBridge({ totalFinal: 12, pendingCount: 5, syncing: true })
    bridge.getStatus
      .mockResolvedValueOnce({ available: true, enabled: true, totalFinal: 12, pendingCount: 5, syncing: true })
      .mockResolvedValue({ available: true, enabled: true, totalFinal: 12, pendingCount: 0, syncing: false })
    bridge.onSynced.mockImplementation((cb: (ev: WaoVoiceSyncEvent) => void) => {
      handlers.synced = cb
      return () => { handlers.synced = null }
    })
    bridge.onImportProgress.mockImplementation((cb: (p: WaoVoiceSyncImportProgress) => void) => {
      handlers.progress = cb
      return () => { handlers.progress = null }
    })
    window.waoVoiceSync = bridge

    const wrapper = mountView()
    await flushPromises()
    await wrapper.get('[data-testid="voice-sync-dot"]').trigger('click')
    const pop = () => wrapper.get('[data-testid="voice-sync-popover"]')
    expect(pop().text()).toContain('正在同步…')

    handlers.progress?.({ done: 2, total: 5 })
    await flushPromises()
    expect(pop().text()).toContain('正在同步（2/5）')

    const before = apiMocks.fetchVoiceRecordings.mock.calls.length
    handlers.synced?.({ id: 'vr-a1', title: '后台自动录音', status: 'created', userEditedProtected: false, mode: 'auto', silent: true })
    await flushPromises()
    expect(apiMocks.toast).not.toHaveBeenCalled()

    handlers.progress?.({ done: 5, total: 5 })
    await flushPromises()
    expect(pop().text()).toContain('自动同步中 · 已同步 12 条')
    expect(apiMocks.fetchVoiceRecordings.mock.calls.length).toBeGreaterThan(before)

    handlers.synced?.({ id: 'vr-live', title: '实时录音', status: 'created', userEditedProtected: false, mode: 'live', silent: false })
    await flushPromises()
    expect(apiMocks.toast).toHaveBeenCalledTimes(1)
    expect(apiMocks.toast).toHaveBeenCalledWith('已自动同步新录音「实时录音」', 'ri-mic-line')
    wrapper.unmount()
  })

  it('keeps a single-row top bar with exactly 总结/可编辑/原文 tabs, compact meta without version and a … menu', async () => {
    const wrapper = mountView()
    await flushPromises()

    const bar = wrapper.get('[data-testid="voice-detail-bar"]')
    expect(bar.findAll('[role="tab"]').map((el) => el.text())).toEqual(['总结', '可编辑', '原文'])
    expect(bar.get('[data-testid="voice-detail-meta"]').text()).toMatch(/^今天 \d{2}:\d{2} · 23 分钟$/)
    expect(bar.text()).not.toContain('v1008001')
    expect(bar.text()).not.toContain('文件夹：')
    expect(bar.get('[data-testid="voice-archive"]').text()).toBe('归档')
    // 无自定义文件夹时不出现归类下拉
    expect(bar.find('select').exists()).toBe(false)

    const text = wrapper.text()
    for (const banned of ['WAO 定制分析', '模板', '运行', '粘贴', 'CSP', '沙箱', '兜底']) {
      expect(text).not.toContain(banned)
    }

    // 默认落在满屏「总结」，无绿条、无开发黑话
    expect(wrapper.find('iframe.recap-iframe').exists()).toBe(true)
    expect(wrapper.get('[data-testid="voice-detail-body"]').classes()).toContain('is-bleed')
    expect(wrapper.find('.sandbox-banner').exists()).toBe(false)
    expect(wrapper.find('.protection-banner').exists()).toBe(false)

    // … 更多菜单：重命名标题 / 复制原文 / 删除纪要
    expect(wrapper.find('[data-testid="voice-more-popover"]').exists()).toBe(false)
    await bar.get('[data-testid="voice-more"]').trigger('click')
    const items = wrapper.findAll('[data-testid="voice-more-popover"] [role="menuitem"]')
    expect(items.map((el) => el.text())).toEqual(['重命名标题', '复制原文', '删除纪要'])
    expect(items[2]!.classes()).toContain('danger')
    wrapper.unmount()
  })

  it('renames a recording from the … menu and shows the folder dropdown only when folders exist', async () => {
    apiMocks.fetchVoiceRecordingFolders.mockResolvedValue({
      folders: [{ id: 'f-1', name: '需求评审', sortOrder: 0, count: 0 }],
      totalCount: 2,
      uncategorizedCount: 2,
    })
    apiMocks.patchVoiceRecording.mockImplementation(async (_id: string, body: { title?: string }) => ({
      ...(await apiMocks.fetchVoiceRecordingDetail()),
      title: body.title ?? 'x',
    }))
    const wrapper = mountView()
    await flushPromises()
    const select = wrapper.get('[data-testid="voice-detail-bar"] select')
    expect(select.findAll('option').map((o) => o.text())).toEqual(['未分类', '需求评审'])

    await wrapper.get('[data-testid="voice-more"]').trigger('click')
    await wrapper.findAll('[role="menuitem"]')[0]!.trigger('click')
    const form = wrapper.get('[data-testid="voice-more-popover"] form')
    await form.get('input').setValue('新的标题')
    await form.trigger('submit')
    await flushPromises()
    expect(apiMocks.patchVoiceRecording).toHaveBeenCalledWith('vr-1', { title: '新的标题' })
    expect(wrapper.find('[data-testid="voice-more-popover"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('offers an editable tab prefilled from the summary with a gentle protection notice and keeps drafts on save failure', async () => {
    const wrapper = mountView()
    await flushPromises()
    await wrapper.findAll('[role="tab"]')[1]!.trigger('click')

    const notice = wrapper.get('.protection-banner')
    expect(notice.text()).toContain('你修改过的正文已保留')
    for (const banned of ['v1008001', 'v2', 'v1', '防覆盖保护', 'WAO 分析']) {
      expect(notice.text()).not.toContain(banned)
    }
    const textarea = wrapper.get('textarea.markdown-textarea')
    expect((textarea.element as HTMLTextAreaElement).value).toBe('# 手改文档')
    expect(wrapper.text()).toContain('保存正文')
    expect(wrapper.text()).not.toContain('从定制分析填充')

    await textarea.setValue('# 手改文档\n新增一行')
    expect(wrapper.text()).toContain('保存正文*')
    apiMocks.patchVoiceRecording.mockRejectedValueOnce(new Error('网络异常'))
    const saveBtn = wrapper.findAll('button').find((b) => b.text().startsWith('保存正文'))!
    await saveBtn.trigger('click')
    await flushPromises()
    expect((wrapper.get('textarea.markdown-textarea').element as HTMLTextAreaElement).value).toBe('# 手改文档\n新增一行')
    expect(apiMocks.toast).toHaveBeenCalledWith('网络异常', 'ri-error-warning-line')
    expect(wrapper.text()).toContain('保存正文*')
    wrapper.unmount()
  })

  it('highlights keywords in 原文 tab, jumps between matches and copies the whole transcript', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    const wrapper = mountView()
    await flushPromises()
    await wrapper.findAll('[role="tab"]')[2]!.trigger('click')

    expect(wrapper.findAll('.transcript-p')).toHaveLength(2)
    await wrapper.get('.transcript-search input').setValue('wao')
    const marks = wrapper.findAll('mark.asr-mark')
    expect(marks).toHaveLength(2)
    expect(marks.map((m) => m.text())).toEqual(['WAO', 'wao'])
    expect(wrapper.get('.match-count').text()).toBe('1 / 2')

    await wrapper.get('[data-testid="voice-copy-all"]').trigger('click')
    await flushPromises()
    expect(writeText).toHaveBeenCalledWith('第一段讨论 WAO 架构。\n第二段继续讨论 wao 闭环与待办。')
    wrapper.unmount()
  })

  it('refreshes the list and focuses the latest recording on the summary tab when the shortcut event fires', async () => {
    const older = makeSummary({ id: 'vr-old', title: '更早的录音', recordedAt: Date.now() - 86_400_000 })
    apiMocks.fetchVoiceRecordings.mockResolvedValue([older])
    apiMocks.fetchVoiceRecordingDetail.mockImplementation(async (id: string) => ({
      id,
      folderId: null,
      source: 'wetype_mac',
      externalVoiceId: id,
      externalVersion: 1,
      title: id === 'vr-new' ? '刚录完的新纪要' : '更早的录音',
      recordedAt: Date.now(),
      durationMs: 60_000,
      transcriptText: '原文',
      rawHtml: '<html><body><p>总结</p></body></html>',
      shareToken: null,
      editableMarkdown: null,
      userEdited: false,
      waoAnalysisJson: null,
      waoTemplateId: null,
      archivedDocId: null,
    }))
    const wrapper = mountView()
    await flushPromises()
    await wrapper.findAll('[role="tab"]')[2]!.trigger('click')
    expect(wrapper.find('iframe').exists()).toBe(false)

    const newest = makeSummary({ id: 'vr-new', title: '刚录完的新纪要', recordedAt: Date.now() + 1000 })
    apiMocks.fetchVoiceRecordings.mockResolvedValue([older, newest])
    window.dispatchEvent(new CustomEvent('wao-voice-recordings-focus-latest'))
    await flushPromises()

    expect(apiMocks.fetchVoiceRecordingDetail).toHaveBeenLastCalledWith('vr-new')
    expect(wrapper.find('iframe.recap-iframe').exists()).toBe(true)
    expect(wrapper.get('[role="tab"].active').text()).toBe('总结')
    const active = wrapper.findAll('[data-testid="voice-rec-card"]').find((c) => c.classes().includes('active'))
    expect(active?.text()).toContain('刚录完的新纪要')

    // 卸载后不再响应事件
    wrapper.unmount()
    const calls = apiMocks.fetchVoiceRecordings.mock.calls.length
    window.dispatchEvent(new CustomEvent('wao-voice-recordings-focus-latest'))
    await flushPromises()
    expect(apiMocks.fetchVoiceRecordings.mock.calls.length).toBe(calls)
  })

  it('normalizes both wao-client real fields and legacy fields for voice sync bridge', () => {
    expect(
      normalizeVoiceSyncStatus({
        available: true,
        enabled: true,
        totalFinal: 126,
        pendingCount: 40,
        syncing: true,
        lastSyncAt: 1700000000000,
        error: '网络波动',
      }),
    ).toEqual({
      available: true,
      directoryFound: true,
      enabled: true,
      totalFinal: 126,
      pendingCount: 40,
      syncing: true,
      lastSyncAt: 1700000000000,
      error: '网络波动',
    })

    expect(
      normalizeVoiceSyncStatus({
        directoryFound: true,
        enabled: false,
        availableCount: 20,
        syncedCount: 12,
        lastSyncedAt: 1699999999000,
        message: '旧错误提示',
      }),
    ).toEqual({
      available: true,
      directoryFound: true,
      enabled: false,
      totalFinal: 20,
      pendingCount: 8,
      syncing: false,
      lastSyncAt: 1699999999000,
      error: '旧错误提示',
    })

    expect(
      normalizeVoiceImportResult({ total: 10, created: 4, updated: 2, skipped: 3, failed: 1 }),
    ).toEqual({ total: 10, created: 4, updated: 2, skipped: 3, failed: 1 })

    expect(
      normalizeVoiceImportResult({ imported: 5, updated: 1, unchanged: 4, failed: 0 }),
    ).toEqual({ total: 10, created: 5, updated: 1, skipped: 4, failed: 0 })
  })

  it('shows Fn + A guidance in the empty state only on Mac when the IME directory is available', async () => {
    apiMocks.fetchVoiceRecordingFolders.mockResolvedValue({ folders: [], totalCount: 0, uncategorizedCount: 0 })
    apiMocks.fetchVoiceRecordings.mockResolvedValue([])

    const web = mountView()
    await flushPromises()
    expect(web.text()).not.toContain('Fn + A')
    expect(web.text()).toContain('在 Mac 版 WAO 中开启微信输入法录音同步后，录音会出现在这里。')
    web.unmount()

    window.waoVoiceSync = makeBridge()
    const mac = mountView()
    await flushPromises()
    expect(mac.text()).toContain('按 Fn + A 唤起微信输入法开始录音，定稿后会自动同步到这里。')
    mac.unmount()
  })

  it('fills the right pane on 可编辑/原文, toggles unified fullscreen across all 3 tabs, and handles Esc safely with IME and nested dialogs', async () => {
    const wrapper = mount(VoiceRecordingsView, {
      attachTo: document.body,
      global: { stubs: { WaoPopover: popoverStub } },
    })
    await flushPromises()

    const detailSection = () => document.body.querySelector<HTMLElement>('section.voice-detail')!
    const toggle = () => detailSection().querySelector<HTMLButtonElement>('[data-testid="voice-fullscreen-toggle"]')!
    const detailBody = () => detailSection().querySelector<HTMLElement>('[data-testid="voice-detail-body"]')!
    const tabs = () => Array.from(detailSection().querySelectorAll<HTMLButtonElement>('[role="tab"]'))

    // 默认「总结」为 is-bleed，且右上角展示统一「全屏展开」按钮；非全屏不显示顶栏标题，但显示元信息竖分割线
    expect(detailBody().classList.contains('is-bleed')).toBe(true)
    expect(detailBody().classList.contains('is-fill')).toBe(false)
    expect(toggle().textContent).toContain('全屏展开')
    expect(toggle().getAttribute('title')).toBe('全屏展开')
    expect(toggle().getAttribute('aria-pressed')).toBe('false')
    expect(toggle().querySelector('i')?.classList.contains('ri-fullscreen-line')).toBe(true)
    expect(detailSection().classList.contains('is-fullscreen')).toBe(false)
    expect(detailSection().querySelector('[data-testid="voice-fullscreen-title"]')).toBeNull()
    expect(detailSection().querySelector('[data-testid="voice-meta-divider"]')).toBeTruthy()

    // 切到「可编辑」：铺满右栏 is-fill，并保留预览排版与保存保护
    tabs()[1]!.click()
    await flushPromises()
    expect(detailBody().classList.contains('is-fill')).toBe(true)
    expect(detailBody().classList.contains('is-bleed')).toBe(false)
    expect(detailSection().querySelector('textarea.markdown-textarea')).toBeTruthy()

    // 点击「全屏展开」进入全屏（Teleport 到 body 避免被容器裁切），显示单行截断标题与 Esc title
    toggle().click()
    await flushPromises()
    expect(detailSection().classList.contains('is-fullscreen')).toBe(true)
    expect(detailSection().getAttribute('role')).toBe('dialog')
    expect(toggle().textContent).toContain('退出全屏')
    expect(toggle().getAttribute('title')).toBe('退出全屏 (Esc)')
    expect(toggle().getAttribute('aria-pressed')).toBe('true')
    expect(toggle().querySelector('i')?.classList.contains('ri-fullscreen-exit-line')).toBe(true)
    const fsTitle = detailSection().querySelector<HTMLElement>('[data-testid="voice-fullscreen-title"]')
    expect(fsTitle?.textContent?.trim()).toBe('新录音草稿')
    expect(fsTitle?.getAttribute('title')).toBe('新录音草稿')

    // 全屏下切换「预览排版」/「返回编辑」保持全屏不退出
    const previewBtn = () =>
      Array.from(detailSection().querySelectorAll<HTMLButtonElement>('button')).find(
        (b) => b.textContent?.trim() === '预览排版' || b.textContent?.trim() === '返回编辑',
      )!
    expect(previewBtn().textContent?.trim()).toBe('预览排版')
    previewBtn().click()
    await flushPromises()
    expect(detailSection().querySelector('.markdown-preview')).toBeTruthy()
    expect(previewBtn().textContent?.trim()).toBe('返回编辑')
    expect(detailSection().classList.contains('is-fullscreen')).toBe(true)
    previewBtn().click()
    await flushPromises()
    expect(detailSection().querySelector('textarea.markdown-textarea')).toBeTruthy()

    // 全屏下切换到「原文」仍维持全屏且 is-fill
    tabs()[2]!.click()
    await flushPromises()
    expect(detailBody().classList.contains('is-fill')).toBe(true)
    expect(detailSection().classList.contains('is-fullscreen')).toBe(true)
    expect(detailSection().querySelectorAll('.transcript-p')).toHaveLength(2)

    // IME 输入法组合态按 Esc 不退出全屏
    const imeEsc = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
    Object.defineProperty(imeEsc, 'isComposing', { value: true })
    document.dispatchEvent(imeEsc)
    await flushPromises()
    expect(detailSection().classList.contains('is-fullscreen')).toBe(true)

    // 嵌套弹窗（归档弹窗）打开时，按 Esc 仅关闭弹窗，不劫持/退出全屏
    detailSection().querySelector<HTMLButtonElement>('[data-testid="voice-archive"]')!.click()
    await flushPromises()
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    await flushPromises()
    expect(detailSection().classList.contains('is-fullscreen')).toBe(true)

    // 再次按 Esc 退出全屏
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    await flushPromises()
    expect(detailSection().classList.contains('is-fullscreen')).toBe(false)
    expect(detailSection().querySelector('[data-testid="voice-fullscreen-title"]')).toBeNull()
    expect(toggle().textContent).toContain('全屏展开')
    expect(toggle().getAttribute('title')).toBe('全屏展开')
    expect(toggle().getAttribute('aria-pressed')).toBe('false')

    // 再次进入全屏后卸载组件：完整清理监听且不留残留节点
    toggle().click()
    await flushPromises()
    expect(document.body.querySelector('section.voice-detail.is-fullscreen')).toBeTruthy()
    wrapper.unmount()
    expect(document.body.querySelector('section.voice-detail.is-fullscreen')).toBeNull()
  })

  it('preserves prefill hint and protection notice on save in 可编辑 tab', async () => {
    apiMocks.fetchVoiceRecordingDetail.mockResolvedValueOnce({
      id: 'vr-1',
      folderId: null,
      source: 'wetype_mac',
      externalVoiceId: 'v1',
      externalVersion: 1,
      title: '未手改录音',
      recordedAt: Date.now(),
      durationMs: 10 * 60_000,
      transcriptText: '录音原文内容',
      rawHtml: '<html><body><p>总结要点</p></body></html>',
      shareToken: null,
      editableMarkdown: null,
      userEdited: false,
      waoAnalysisJson: null,
      waoTemplateId: null,
      archivedDocId: null,
    })
    apiMocks.patchVoiceRecording.mockResolvedValueOnce({
      id: 'vr-1',
      folderId: null,
      source: 'wetype_mac',
      externalVoiceId: 'v1',
      externalVersion: 1,
      title: '未手改录音',
      recordedAt: Date.now(),
      durationMs: 10 * 60_000,
      transcriptText: '录音原文内容',
      rawHtml: '<html><body><p>总结要点</p></body></html>',
      shareToken: null,
      editableMarkdown: '# 未手改录音\n\n已修订内容',
      userEdited: true,
      waoAnalysisJson: null,
      waoTemplateId: null,
      archivedDocId: null,
    })

    const wrapper = mountView()
    await flushPromises()
    await wrapper.findAll('[role="tab"]')[1]!.trigger('click')

    expect(wrapper.text()).toContain('已根据总结预填，保存后你的修改将受到保护')
    const textarea = wrapper.get('textarea.markdown-textarea')
    await textarea.setValue('# 未手改录音\n\n已修订内容')
    const saveBtn = wrapper.findAll('button').find((b) => b.text().startsWith('保存正文'))!
    await saveBtn.trigger('click')
    await flushPromises()

    expect(apiMocks.patchVoiceRecording).toHaveBeenCalledWith('vr-1', {
      editableMarkdown: '# 未手改录音\n\n已修订内容',
    })
    expect(wrapper.text()).toContain('你的修改不会被后续更新覆盖')
    wrapper.unmount()
  })
})
