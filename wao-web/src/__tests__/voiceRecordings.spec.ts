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
    createVoiceRecordingFolder: vi.fn(),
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
  it('renders iframe with sandbox="allow-scripts" (no allow-same-origin) and offline CSP srcdoc', () => {
    const wrapper = mount(VoiceRecapSandboxFrame, {
      props: {
        rawHtml: '<html><body><svg><circle r="10"/></svg><p>原版内容</p></body></html>',
        version: 2,
        title: '评审纪要',
      },
    })
    const iframe = wrapper.find('iframe')
    expect(iframe.exists()).toBe(true)
    expect(iframe.attributes('sandbox')).toBe('allow-scripts')
    expect(iframe.attributes('sandbox')).not.toContain('allow-same-origin')
    expect(iframe.attributes('referrerpolicy')).toBe('no-referrer')
    expect(iframe.attributes('srcdoc')).toContain(VOICE_SANDBOX_CSP)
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
})

describe('VoiceRecordingsView bridge, folders and drag behavior', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    delete window.waoVoiceSync
    localStorage.clear()
    apiMocks.fetchVoiceAnalysisTemplates.mockResolvedValue([])
    apiMocks.fetchVoiceRecordingFolders.mockResolvedValue({
      folders: [{ id: 'f-1', name: '需求评审', sortOrder: 0, count: 1 }],
      totalCount: 2,
      uncategorizedCount: 1,
    })
    apiMocks.fetchVoiceRecordings.mockResolvedValue([
      {
        id: 'vr-1',
        folderId: null,
        source: 'wetype_mac',
        externalVoiceId: 'v1',
        externalVersion: 2,
        title: '未分类新录音',
        recordedAt: Date.now(),
        durationMs: 180000,
        excerpt: '转写摘要',
        hasRawHtml: true,
        hasAnalysis: false,
        userEdited: true,
        waoTemplateId: null,
        archivedDocId: null,
      },
      {
        id: 'vr-2',
        folderId: 'f-1',
        source: 'wetype_mac',
        externalVoiceId: 'v2',
        externalVersion: 1,
        title: '已分类评审会',
        recordedAt: Date.now() - 3600_000,
        durationMs: 600000,
        excerpt: '需求评审摘要',
        hasRawHtml: true,
        hasAnalysis: false,
        userEdited: false,
        waoTemplateId: null,
        archivedDocId: null,
      },
    ])
    apiMocks.fetchVoiceRecordingDetail.mockResolvedValue({
      id: 'vr-1',
      folderId: null,
      source: 'wetype_mac',
      externalVoiceId: 'v1',
      externalVersion: 2,
      title: '未分类新录音',
      recordedAt: Date.now(),
      durationMs: 180000,
      transcriptText: '完整转写原文内容',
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

  it('hides Mac sync bar on pure Web, defaults to raw recap tab, and allows draggable cards without mousedown.prevent', async () => {
    const wrapper = mount(VoiceRecordingsView)
    await flushPromises()

    expect(wrapper.find('[data-testid="mac-voice-sync-bar"]').exists()).toBe(false)
    // Default tab is 原版总结 (iframe sandbox rendered)
    expect(wrapper.find('iframe.recap-iframe').exists()).toBe(true)
    // Protection banner shown for userEdited + version > 1
    expect(wrapper.find('.protection-banner').exists()).toBe(true)

    // Draggable card MUST NOT prevent default on mousedown (WKWebView dragstart compatibility)
    const card = wrapper.find('.rec-card')
    expect(card.attributes('draggable')).toBe('true')
    const mousedownEvent = new MouseEvent('mousedown', { bubbles: true, cancelable: true })
    card.element.dispatchEvent(mousedownEvent)
    expect(mousedownEvent.defaultPrevented).toBe(false)

    // Lossless folder delete opens confirmation mentioning 未分类
    await wrapper.find('.folder-op-btn.danger').trigger('click')
    expect(document.body.textContent).toContain('退回「未分类」')
    wrapper.unmount()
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

  it('shows compact single-line Mac sync bar without manual import buttons and rescan icon triggers fallback importHistory', async () => {
    const importHistoryMock = vi.fn().mockResolvedValue({
      total: 10,
      created: 6,
      updated: 2,
      skipped: 1,
      failed: 1,
    })
    window.waoVoiceSync = {
      getStatus: vi.fn().mockResolvedValue({
        available: true,
        enabled: true,
        totalFinal: 126,
        pendingCount: 0,
        syncing: false,
      }),
      setEnabled: vi.fn().mockResolvedValue(undefined),
      importHistory: importHistoryMock,
      onSynced: vi.fn().mockReturnValue(() => {}),
      onImportProgress: vi.fn().mockReturnValue(() => {}),
    }

    const wrapper = mount(VoiceRecordingsView)
    await flushPromises()

    const syncBar = wrapper.find('[data-testid="mac-voice-sync-bar"]')
    expect(syncBar.exists()).toBe(true)
    expect(syncBar.text()).toContain('微信输入法自动同步中 · 已同步 126 条')
    expect(syncBar.text()).not.toContain('导入最近 10 条')
    expect(syncBar.text()).not.toContain('导入全部')
    expect(syncBar.find('.mac-sync-actions').exists()).toBe(false)
    expect(syncBar.find('button.sync-toggle').text()).toBe('暂停')

    const rescanBtn = syncBar.find('button[aria-label="检查新录音"]')
    expect(rescanBtn.exists()).toBe(true)
    expect(rescanBtn.attributes('title')).toBe('检查新录音')
    await rescanBtn.trigger('click')
    await flushPromises()

    expect(importHistoryMock).toHaveBeenCalledWith(undefined)
    expect(apiMocks.toast).toHaveBeenCalledWith(
      '导入完成：新增 6 条，更新 2 条，跳过已同步 1 条，失败 1 条',
      'ri-download-cloud-2-line',
    )
    wrapper.unmount()
  })

  it('tracks background auto-sync progress, suppresses silent/auto onSynced toasts, and keeps live onSynced toast', async () => {
    const handlers: {
      synced: ((ev: WaoVoiceSyncEvent) => void) | null
      progress: ((p: WaoVoiceSyncImportProgress) => void) | null
    } = { synced: null, progress: null }
    const getStatusMock = vi
      .fn()
      .mockResolvedValueOnce({
        available: true,
        enabled: true,
        totalFinal: 12,
        pendingCount: 5,
        syncing: true,
      })
      .mockResolvedValue({
        available: true,
        enabled: true,
        totalFinal: 12,
        pendingCount: 0,
        syncing: false,
      })

    window.waoVoiceSync = {
      getStatus: getStatusMock,
      setEnabled: vi.fn().mockResolvedValue(undefined),
      importHistory: vi.fn().mockResolvedValue({
        total: 0,
        created: 0,
        updated: 0,
        skipped: 0,
        failed: 0,
      }),
      onSynced: vi.fn().mockImplementation((cb: (ev: WaoVoiceSyncEvent) => void) => {
        handlers.synced = cb
        return () => {
          handlers.synced = null
        }
      }),
      onImportProgress: vi.fn().mockImplementation((cb: (p: WaoVoiceSyncImportProgress) => void) => {
        handlers.progress = cb
        return () => {
          handlers.progress = null
        }
      }),
    }

    const wrapper = mount(VoiceRecordingsView)
    await flushPromises()

    const syncBar = wrapper.find('[data-testid="mac-voice-sync-bar"]')
    expect(syncBar.text()).toContain('正在自动同步…')

    // Background auto-sync progress updates single-line status text
    handlers.progress?.({ done: 2, total: 5 })
    await flushPromises()
    expect(syncBar.text()).toContain('正在自动同步微信输入法 (2/5)')

    // Silent / mode="auto" onSynced events do NOT spam per-item toast
    const listCallsBeforeAuto = apiMocks.fetchVoiceRecordings.mock.calls.length
    handlers.synced?.({
      id: 'vr-a1',
      title: '后台自动录音1',
      status: 'created',
      userEditedProtected: false,
      mode: 'auto',
      silent: true,
    })
    handlers.synced?.({
      id: 'vr-a2',
      title: '后台自动录音2',
      status: 'created',
      userEditedProtected: false,
      mode: 'auto',
      silent: true,
    })
    await flushPromises()
    expect(apiMocks.toast).not.toHaveBeenCalled()

    // Background auto-sync completes -> clears progress, refreshes status & list
    handlers.progress?.({ done: 5, total: 5 })
    await flushPromises()
    expect(syncBar.text()).not.toContain('正在自动同步微信输入法')
    expect(syncBar.text()).toContain('微信输入法自动同步中 · 已同步 12 条')
    expect(apiMocks.fetchVoiceRecordings.mock.calls.length).toBeGreaterThan(listCallsBeforeAuto)

    // Real-time live event keeps single light toast
    handlers.synced?.({
      id: 'vr-live',
      title: '实时录音',
      status: 'created',
      userEditedProtected: false,
      mode: 'live',
      silent: false,
    })
    await flushPromises()
    expect(apiMocks.toast).toHaveBeenCalledTimes(1)
    expect(apiMocks.toast).toHaveBeenCalledWith(
      'Mac 已自动同步新录音「实时录音」至未分类',
      'ri-mic-line',
    )
    wrapper.unmount()
  })

  it('disables toggle and shows subtle hint when available is false, and remembers last selected analysis template', async () => {
    localStorage.setItem('wao:voice-analysis-template:default', 'custom-weekly')
    apiMocks.fetchVoiceAnalysisTemplates.mockResolvedValue([
      { id: 'custom-weekly', name: '周会精简版', prompt: '提炼周会结论' },
    ])
    window.waoVoiceSync = {
      getStatus: vi.fn().mockResolvedValue({
        available: false,
        enabled: true,
        totalFinal: 0,
        pendingCount: 0,
        syncing: false,
      }),
      setEnabled: vi.fn().mockResolvedValue(undefined),
      importHistory: vi.fn(),
      onSynced: vi.fn().mockReturnValue(() => {}),
      onImportProgress: vi.fn().mockReturnValue(() => {}),
    }

    const wrapper = mount(VoiceRecordingsView)
    await flushPromises()

    const syncBar = wrapper.find('[data-testid="mac-voice-sync-bar"]')
    expect(syncBar.exists()).toBe(true)
    expect(syncBar.classes()).toContain('is-unavailable')
    expect(syncBar.text()).toContain('未检测到微信输入法目录')
    expect(wrapper.find('[data-testid="mac-voice-shortcut-hint"]').exists()).toBe(false)
    const toggle = syncBar.find('button.sync-toggle')
    expect(toggle.attributes('disabled')).toBeDefined()
    expect(toggle.text()).toBe('开启')
    expect(syncBar.find('button[aria-label="检查新录音"]').exists()).toBe(false)

    // Switch to WAO 定制分析 tab -> restored custom template is selected
    const tabs = wrapper.findAll('.v-tab')
    await tabs[1]!.trigger('click')
    await flushPromises()
    const select = wrapper.find('select.tpl-select')
    expect((select.element as HTMLSelectElement).value).toBe('custom-weekly')

    // Changing template persists to localStorage
    await select.setValue('retro')
    await flushPromises()
    expect(localStorage.getItem('wao:voice-analysis-template:default')).toBe('retro')
    wrapper.unmount()
  })

  it('falls back to first builtin template when remembered template no longer exists and remains backward-compatible with legacy status fields', async () => {
    localStorage.setItem('wao:voice-analysis-template:default', 'deleted-tpl-id')
    window.waoVoiceSync = {
      getStatus: vi.fn().mockResolvedValue({
        enabled: false,
        directoryFound: true,
        availableCount: 32,
        syncedCount: 20,
      }),
      setEnabled: vi.fn().mockResolvedValue(true),
      importHistory: vi.fn().mockResolvedValue({
        imported: 10,
        updated: 0,
        unchanged: 2,
        failed: 0,
      }),
      onSynced: vi.fn().mockReturnValue(() => {}),
    }

    const wrapper = mount(VoiceRecordingsView)
    await flushPromises()

    const syncBar = wrapper.find('[data-testid="mac-voice-sync-bar"]')
    expect(syncBar.exists()).toBe(true)
    expect(syncBar.text()).toContain('微信输入法自动同步已暂停')
    expect(syncBar.find('button.sync-toggle').text()).toBe('开启')

    const tabs = wrapper.findAll('.v-tab')
    await tabs[1]!.trigger('click')
    await flushPromises()
    const select = wrapper.find('select.tpl-select')
    expect((select.element as HTMLSelectElement).value).toBe('review')
    wrapper.unmount()
  })

  it('shows Fn + A shortcut hint and empty-state guidance only on Mac when directory is available', async () => {
    apiMocks.fetchVoiceRecordingFolders.mockResolvedValue({
      folders: [],
      totalCount: 0,
      uncategorizedCount: 0,
    })
    apiMocks.fetchVoiceRecordings.mockResolvedValue([])

    window.waoVoiceSync = {
      getStatus: vi.fn().mockResolvedValue({
        available: true,
        enabled: true,
        totalFinal: 0,
        pendingCount: 0,
        syncing: false,
      }),
      setEnabled: vi.fn().mockResolvedValue(undefined),
      importHistory: vi.fn(),
      onSynced: vi.fn().mockReturnValue(() => {}),
      onImportProgress: vi.fn().mockReturnValue(() => {}),
    }

    const wrapper = mount(VoiceRecordingsView)
    await flushPromises()

    const hint = wrapper.find('[data-testid="mac-voice-shortcut-hint"]')
    expect(hint.exists()).toBe(true)
    const kbds = hint.findAll('kbd').map((el) => el.text())
    expect(kbds).toEqual(['Fn', 'A'])
    expect(hint.text()).toContain('开始录音，定稿自动同步')
    expect(wrapper.text()).toContain('按 Fn + A 唤起微信输入法开始录音，定稿后自动静默同步至此处，或点右上角「导入」手动添加')
    wrapper.unmount()
  })

  it('hides Fn + A shortcut hint and empty-state guidance on pure Web and when Mac directory is unavailable', async () => {
    apiMocks.fetchVoiceRecordingFolders.mockResolvedValue({
      folders: [],
      totalCount: 0,
      uncategorizedCount: 0,
    })
    apiMocks.fetchVoiceRecordings.mockResolvedValue([])

    // Pure Web (no window.waoVoiceSync)
    const webWrapper = mount(VoiceRecordingsView)
    await flushPromises()
    expect(webWrapper.find('[data-testid="mac-voice-shortcut-hint"]').exists()).toBe(false)
    expect(webWrapper.text()).not.toContain('Fn + A')
    expect(webWrapper.text()).toContain('在 Mac 端开启微信输入法自动同步，或点击右上角「导入」粘贴转写原文 / 导入 JSON。')
    webWrapper.unmount()

    // Mac with available: false
    window.waoVoiceSync = {
      getStatus: vi.fn().mockResolvedValue({
        available: false,
        enabled: false,
        totalFinal: 0,
        pendingCount: 0,
        syncing: false,
      }),
      setEnabled: vi.fn().mockResolvedValue(undefined),
      importHistory: vi.fn(),
      onSynced: vi.fn().mockReturnValue(() => {}),
      onImportProgress: vi.fn().mockReturnValue(() => {}),
    }

    const unavailableWrapper = mount(VoiceRecordingsView)
    await flushPromises()
    expect(unavailableWrapper.find('[data-testid="mac-voice-shortcut-hint"]').exists()).toBe(false)
    expect(unavailableWrapper.text()).not.toContain('Fn + A')
    expect(unavailableWrapper.text()).toContain('在 Mac 端开启微信输入法自动同步，或点击右上角「导入」粘贴转写原文 / 导入 JSON。')
    unavailableWrapper.unmount()
  })
})
