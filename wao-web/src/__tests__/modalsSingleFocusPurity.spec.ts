import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { defineComponent } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import QuickNoteModal from '@/components/overlays/QuickNoteModal.vue'
import FileSettingsModal from '@/components/overlays/FileSettingsModal.vue'
import HttpPerformanceConfigModal from '@/components/overlays/HttpPerformanceConfigModal.vue'
import HttpInspectionHistoryModal from '@/components/overlays/HttpInspectionHistoryModal.vue'
import { useDataStore } from '@/stores/data'
import { useSessionStore } from '@/stores/session'
import { useUiStore } from '@/stores/ui'
import type { AutomationJob, JobRun } from '@/types'

const systemApi = vi.hoisted(() => ({
  fetchFileSettings: vi.fn(),
  saveFileSettings: vi.fn(),
  fetchWebhookEndpoints: vi.fn(),
}))

const boardApi = vi.hoisted(() => ({
  fetchHttpPerformanceInspectionConfig: vi.fn(),
  saveHttpPerformanceInspectionConfig: vi.fn(),
  fetchAutomationJob: vi.fn(),
}))

vi.mock('@/api/system', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/system')>()
  return {
    ...actual,
    fetchFileSettings: (...args: Parameters<typeof actual.fetchFileSettings>) =>
      systemApi.fetchFileSettings(...args),
    saveFileSettings: (...args: Parameters<typeof actual.saveFileSettings>) =>
      systemApi.saveFileSettings(...args),
    fetchWebhookEndpoints: (...args: Parameters<typeof actual.fetchWebhookEndpoints>) =>
      systemApi.fetchWebhookEndpoints(...args),
  }
})

vi.mock('@/api/board', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/board')>()
  return {
    ...actual,
    fetchHttpPerformanceInspectionConfig: (
      ...args: Parameters<typeof actual.fetchHttpPerformanceInspectionConfig>
    ) => boardApi.fetchHttpPerformanceInspectionConfig(...args),
    saveHttpPerformanceInspectionConfig: (
      ...args: Parameters<typeof actual.saveHttpPerformanceInspectionConfig>
    ) => boardApi.saveHttpPerformanceInspectionConfig(...args),
    fetchAutomationJob: (...args: Parameters<typeof actual.fetchAutomationJob>) =>
      boardApi.fetchAutomationJob(...args),
  }
})

const MarkdownEditorStub = defineComponent({
  props: { modelValue: { type: String, default: '' }, readonly: Boolean },
  emits: ['update:modelValue'],
  template:
    '<textarea class="editor-stub" :value="modelValue" :readonly="readonly" @input="$emit(\'update:modelValue\', $event.target.value)" />',
})

function makeRouter() {
  return createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/', component: { template: '<div />' } },
      { path: '/kb/:id', component: { template: '<div />' } },
    ],
  })
}

function makeJob(runs: JobRun[]): AutomationJob {
  return {
    id: 'job-http-performance-ai-run',
    name: 'HTTP 请求性能夜间 AI 巡检',
    icon: 'ri-speed-up-line',
    schedule: '每日 06:30',
    status: '正常',
    last: runs[0]?.result ?? '尚未运行',
    desc: '',
    source: '',
    target: '',
    steps: [],
    handler: 'http-performance-ai-run',
    runs,
  }
}

describe('E25 快捷小记与系统配置弹窗组单焦点减噪与键盘闭环', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    localStorage.clear()
    sessionStorage.clear()
    setActivePinia(createPinia())
    useSessionStore().accept({
      member: { id: 'wg', name: '娃哥', initial: '娃', color: '#4358D6', role: '成员' },
    } as never)
  })

  afterEach(() => {
    document.body.innerHTML = ''
    vi.restoreAllMocks()
  })

  it('QuickNoteModal 去除冗余归档长句，支持自动聚焦、Esc 一键关闭、Ctrl+Enter 提交与卸载清理', async () => {
    const addSpy = vi.spyOn(window, 'addEventListener')
    const removeSpy = vi.spyOn(window, 'removeEventListener')
    const router = makeRouter()
    await router.push('/')
    await router.isReady()

    const ui = useUiStore()
    const data = useDataStore()
    const addNote = vi.spyOn(data, 'addNote').mockResolvedValue('note-1')
    ui.openModal('note')

    const wrapper = mount(QuickNoteModal, {
      attachTo: document.body,
      global: { plugins: [router], stubs: { MarkdownEditor: MarkdownEditorStub } },
    })
    await flushPromises()

    // 去除长句废话，保留紧凑归档标识
    expect(wrapper.text()).not.toContain('将归档到')
    expect(wrapper.text()).not.toContain('稍后可以再整理')
    expect(wrapper.get('.archive-tag').text()).toBe('小记 / 娃哥')
    expect(wrapper.get('.btn-primary').text()).toBe('保存小记')

    // 自动聚焦主输入框
    const editorEl = wrapper.get('.editor-stub').element as HTMLTextAreaElement
    expect(document.activeElement).toBe(editorEl)

    // Ctrl + Enter 快捷提交
    await wrapper.get('.editor-stub').setValue('单焦点小记快捷键提交')
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, cancelable: true }))
    await flushPromises()
    expect(addNote).toHaveBeenCalledTimes(1)
    expect(ui.modal).toBeNull()

    // Esc 一键关闭（非提交态）
    ui.openModal('note')
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }))
    expect(ui.modal).toBeNull()

    const keydownAdds = addSpy.mock.calls.filter(([type]) => type === 'keydown').length
    wrapper.unmount()
    const keydownRemoves = removeSpy.mock.calls.filter(([type]) => type === 'keydown').length
    expect(keydownRemoves).toBeGreaterThanOrEqual(keydownAdds)
  })

  it('FileSettingsModal 去除冗余副标题与多行说明，支持自动聚焦、Ctrl+Enter 提交与卸载清理', async () => {
    const addSpy = vi.spyOn(window, 'addEventListener')
    const removeSpy = vi.spyOn(window, 'removeEventListener')
    systemApi.fetchFileSettings.mockResolvedValue({
      fileMaxMb: 120,
      imageMaxMb: 8,
      downloadCaptchaEnabled: true,
    })
    systemApi.saveFileSettings.mockResolvedValue({
      fileMaxMb: 120,
      imageMaxMb: 8,
      downloadCaptchaEnabled: true,
    })

    const wrapper = mount(FileSettingsModal, {
      attachTo: document.body,
      global: { stubs: { Teleport: true } },
    })
    await flushPromises()

    expect(wrapper.text()).not.toContain('管理上传上限与公开下载验证')
    expect(wrapper.text()).not.toContain('网关与服务端请求体基线为 1GB')
    expect(wrapper.text()).not.toContain('两分钟内有效')
    expect(wrapper.findAll('small')).toHaveLength(0)

    // 自动聚焦首个主输入框
    const firstInput = wrapper.get('input[type="number"]').element as HTMLInputElement
    expect(document.activeElement).toBe(firstInput)

    // Ctrl + Enter 快捷保存
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, cancelable: true }))
    await flushPromises()
    expect(systemApi.saveFileSettings).toHaveBeenCalledTimes(1)
    expect(wrapper.emitted('close')).toHaveLength(1)

    const keydownAdds = addSpy.mock.calls.filter(([type]) => type === 'keydown').length
    wrapper.unmount()
    const keydownRemoves = removeSpy.mock.calls.filter(([type]) => type === 'keydown').length
    expect(keydownRemoves).toBeGreaterThanOrEqual(keydownAdds)
  })

  it('HttpPerformanceConfigModal 去除装饰英文眉标与冗余小字，支持自动聚焦、Esc 关闭与 Cmd/Ctrl+Enter 保存', async () => {
    const addSpy = vi.spyOn(window, 'addEventListener')
    const removeSpy = vi.spyOn(window, 'removeEventListener')
    boardApi.fetchHttpPerformanceInspectionConfig.mockResolvedValue({
      enabled: true,
      frequency: 'DAILY',
      time: '06:30',
      windowHours: 24,
      topN: 10,
      maxEndpointsPerRun: 5,
      notificationWebhookId: null,
    })
    boardApi.saveHttpPerformanceInspectionConfig.mockResolvedValue({
      enabled: true,
      frequency: 'DAILY',
      time: '06:30',
      windowHours: 24,
      topN: 10,
      maxEndpointsPerRun: 5,
      notificationWebhookId: null,
    })
    systemApi.fetchWebhookEndpoints.mockResolvedValue([])

    const wrapper = mount(HttpPerformanceConfigModal, { attachTo: document.body })
    await flushPromises()

    expect(wrapper.text()).not.toContain('REAL METRICS')
    expect(wrapper.findAll('small')).toHaveLength(0)
    expect(wrapper.get('.primary').text()).toBe('保存设置')

    const timeInput = wrapper.get('input[type="time"]').element as HTMLInputElement
    expect(document.activeElement).toBe(timeInput)

    // Cmd + Enter 快捷保存
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', metaKey: true, cancelable: true }))
    await flushPromises()
    expect(boardApi.saveHttpPerformanceInspectionConfig).toHaveBeenCalledTimes(1)
    expect(wrapper.emitted('close')).toHaveLength(1)

    // Esc 一键关闭
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }))
    expect(wrapper.emitted('close')).toHaveLength(2)

    const keydownAdds = addSpy.mock.calls.filter(([type]) => type === 'keydown').length
    wrapper.unmount()
    const keydownRemoves = removeSpy.mock.calls.filter(([type]) => type === 'keydown').length
    expect(keydownRemoves).toBeGreaterThanOrEqual(keydownAdds)
  })

  it('HttpInspectionHistoryModal 去除冗余副标题，提供中性状态筛选、自动聚焦搜索框、准确本地时间与 Esc 关闭', async () => {
    const addSpy = vi.spyOn(window, 'addEventListener')
    const removeSpy = vi.spyOn(window, 'removeEventListener')
    const localDate = new Date(2026, 11, 31, 9, 5, 0)
    const pad = (n: number) => String(n).padStart(2, '0')
    const expectedLocal = `${localDate.getFullYear()}-${pad(localDate.getMonth() + 1)}-${pad(localDate.getDate())} ${pad(localDate.getHours())}:${pad(localDate.getMinutes())}`

    boardApi.fetchAutomationJob.mockResolvedValue(
      makeJob([
        {
          id: 'r1',
          time: localDate.toISOString(),
          runAt: localDate.toISOString(),
          executor: '定时任务',
          result: '成功 · 已创建 AI Run ar1',
          durationMs: 1200,
        },
        {
          id: 'r2',
          time: '昨天 06:30',
          executor: '手动触发',
          result: '失败 · 接口超时',
          durationMs: 900,
        },
      ]),
    )

    const wrapper = mount(HttpInspectionHistoryModal, { attachTo: document.body })
    await flushPromises()

    expect(wrapper.text()).not.toContain('REAL AUTOMATION RUNS')
    expect(wrapper.text()).not.toContain('这里展示自动与手动巡检的真实运行记录')

    // 自动聚焦筛选输入框
    const searchEl = wrapper.get('.filter-input').element as HTMLInputElement
    expect(document.activeElement).toBe(searchEl)

    // ISO 时间按本地时区展示
    expect(wrapper.get('.run-list').text()).toContain(expectedLocal)

    // 中性分段筛选
    const segButtons = wrapper.findAll('.status-seg .seg-btn')
    expect(segButtons.map((b) => b.text())).toEqual(['全部', '已创建', '失败', '已跳过'])
    await segButtons[2]!.trigger('click')
    expect(wrapper.findAll('.run-list > button')).toHaveLength(1)
    expect(wrapper.get('.run-list').text()).toContain('失败 · 接口超时')

    // Esc 一键关闭
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }))
    expect(wrapper.emitted('close')).toHaveLength(1)

    const keydownAdds = addSpy.mock.calls.filter(([type]) => type === 'keydown').length
    wrapper.unmount()
    const keydownRemoves = removeSpy.mock.calls.filter(([type]) => type === 'keydown').length
    expect(keydownRemoves).toBeGreaterThanOrEqual(keydownAdds)
  })

  it('4 枚弹窗源码均严守 0 backdrop-filter 与 0 infinite 无限动画性能红线', () => {
    const files = [
      'components/overlays/QuickNoteModal.vue',
      'components/overlays/FileSettingsModal.vue',
      'components/overlays/HttpPerformanceConfigModal.vue',
      'components/overlays/HttpInspectionHistoryModal.vue',
    ]
    for (const rel of files) {
      const src = readFileSync(resolve(__dirname, '..', rel), 'utf8')
      expect(src, `${rel} 不得包含 backdrop-filter`).not.toMatch(/backdrop-filter/i)
      expect(src, `${rel} 不得包含 infinite 动画`).not.toMatch(/\binfinite\b/i)
    }
  })
})
