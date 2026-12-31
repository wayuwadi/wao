import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import PersonalRecapModal from '@/components/home/PersonalRecapModal.vue'
import NewTaskModal from '@/components/overlays/NewTaskModal.vue'
import { resetPersonalRecapStateForTest, usePersonalRecap } from '@/composables/usePersonalRecap'
import { resetAutoEvolveStateForTest } from '@/composables/useAutoEvolve'
import { clearToasts } from '@/composables/toast'
import { useDataStore } from '@/stores/data'
import { useSessionStore } from '@/stores/session'
import { useUiStore } from '@/stores/ui'
import { apiPutTask } from '@/api/board'
import type { Task } from '@/types'

vi.mock('@/components/ui/MarkdownEditor.vue', () => ({
  default: { name: 'MarkdownEditor', props: ['modelValue', 'readonly'], template: '<div />' },
}))

vi.mock('@/api/board', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/board')>()),
  apiPutTask: vi.fn<typeof apiPutTask>(),
}))

vi.mock('@/api/voiceRecordings', () => ({
  fetchVoiceRecordings: vi.fn(async () => []),
}))

vi.mock('@/api/autoEvolve', () => ({
  fetchAutoEvolveCurrent: vi.fn(async () => ({
    active: null,
    recent: [],
    quotaHint: { agyWeeklyRemainPct: null, agyFiveHourRemainPct: null, codexRemainPct: null },
    orcaOnline: false,
  })),
  startAutoEvolveRun: vi.fn(),
  stopAutoEvolveRun: vi.fn(),
}))

vi.mock('@/api/conversationEvents', () => ({
  connectConversationEvents: vi.fn(() => () => undefined),
}))

vi.mock('@/api/weread', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/weread')>()
  return {
    ...actual,
    fetchWeReadBinding: vi.fn(async () => ({
      bound: false,
      keyHint: null,
      shareReadingEnabled: true,
      lastSyncedAt: null,
    })),
    fetchWeReadOverview: vi.fn(async () => null),
  }
})

const TARGET_FILES = [
  '../PersonalRecapModal.vue',
  '../../overlays/NewTaskModal.vue',
] as const

function readComponentSource(relativePath: string): string {
  return readFileSync(resolve(__dirname, relativePath), 'utf8')
}

function extractStyleBlocks(source: string): string {
  const matches = source.match(/<style\b[^>]*>[\s\S]*?<\/style>/gi) ?? []
  return matches.join('\n')
}

function makeRouter() {
  return createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/', component: { template: '<div />' } },
      { path: '/notes', component: { template: '<div />' } },
      { path: '/communication', component: { template: '<div />' } },
    ],
  })
}

describe('E91 个人回顾与新建任务双弹窗纯净减噪守卫 (#RECAP-01)', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-31T20:00:00+08:00'))
    localStorage.clear()
    vi.clearAllMocks()
    clearToasts()
    resetPersonalRecapStateForTest()
    resetAutoEvolveStateForTest()
    setActivePinia(createPinia())
    const session = useSessionStore()
    session.account = {
      accountId: 'acc-e91',
      member: { id: 'u1', name: '测试成员' },
    } as never
    const data = useDataStore()
    data.apiLive = false
    vi.spyOn(data, 'ensureDomainsLoaded').mockResolvedValue(undefined)
  })

  afterEach(() => {
    vi.clearAllTimers()
    vi.useRealTimers()
    clearToasts()
    resetPersonalRecapStateForTest()
    resetAutoEvolveStateForTest()
    document.body.innerHTML = ''
  })

  it('双弹窗源码严格满足 0 infinite、0 backdrop-filter、0 will-change 并彻底清除旧旋转动画', () => {
    for (const rel of TARGET_FILES) {
      const source = readComponentSource(rel)
      const style = extractStyleBlocks(source)

      expect(style, `${rel} 不得包含 infinite 动画`).not.toMatch(/\binfinite\b/i)
      expect(source, `${rel} 不得包含 backdrop-filter`).not.toMatch(/backdrop-filter/i)
      expect(style, `${rel} 不得包含 will-change`).not.toMatch(/will-change/i)
    }

    const recapSrc = readComponentSource('../PersonalRecapModal.vue')
    expect(recapSrc).not.toContain('recapSpin')
    expect(recapSrc).not.toContain('is-spinning')
    expect(recapSrc).not.toContain('description="汇总今日或本周')

    const newTaskSrc = readComponentSource('../../overlays/NewTaskModal.vue')
    expect(newTaskSrc).not.toContain('waoSpin')
    expect(newTaskSrc).not.toContain('ri-loader-4-line')
  })

  it('PersonalRecapModal 无冗余副标题、加载态使用静态语义图标并支持 Esc 关闭与 Ctrl+Enter 保存', async () => {
    const data = useDataStore()
    data.kbs = [
      { id: 'kb-notes', name: '小记', icon: 'ri-quill-pen-line', color: '#4358d6', project: null, desc: '', folders: [{ id: 'f-notes', name: '默认', docs: [] }], notes: true },
    ]
    const router = makeRouter()
    const wrapper = mount(PersonalRecapModal, {
      global: { plugins: [router], stubs: { teleport: true } },
    })

    const recap = usePersonalRecap()
    recap.openModal('today')
    await flushPromises()

    // 标题下无冗余副标题
    expect(wrapper.find('.dialog-title p').exists()).toBe(false)

    // 仅 1 个实心主按钮
    expect(wrapper.findAll('.wao-button--primary, button.primary')).toHaveLength(1)

    // 加载态使用静态 ri-time-line，不含旋转类
    recap.loading.value = true
    await wrapper.vm.$nextTick()
    const refreshBtn = wrapper.get('[data-testid="recap-refresh-btn"]')
    expect(refreshBtn.find('.ri-time-line').exists()).toBe(true)
    expect(refreshBtn.find('.is-spinning').exists()).toBe(false)
    recap.loading.value = false
    await wrapper.vm.$nextTick()

    // Ctrl+Enter 触发保存复盘小记
    const addNoteSpy = vi.spyOn(data, 'addNote')
    await wrapper.get('.recap-shell').trigger('keydown', { key: 'Enter', ctrlKey: true })
    await flushPromises()
    expect(addNoteSpy).toHaveBeenCalledOnce()

    // Esc 关闭弹窗
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await wrapper.vm.$nextTick()
    expect(recap.modalOpen.value).toBe(false)

    wrapper.unmount()
  })

  it('NewTaskModal 加载态使用静态语义图标、支持 Esc 与 Ctrl+Enter 提交并在卸载时清理定时器与监听', async () => {
    const data = useDataStore()
    data.apiLive = true
    const ui = useUiStore()
    ui.openNewTask()

    let resolvePut!: (task: Task) => void
    vi.mocked(apiPutTask).mockImplementationOnce(
      (_id, task) => new Promise((resolve) => { resolvePut = resolve; void task }),
    )

    const removeSpy = vi.spyOn(window, 'removeEventListener')
    const clearTimeoutSpy = vi.spyOn(globalThis, 'clearTimeout')
    const wrapper = mount(NewTaskModal, {
      global: { stubs: { MarkdownEditor: true } },
    })

    // 仅 1 个实心品牌蓝主按钮
    expect(wrapper.findAll('.btn-primary')).toHaveLength(1)

    // 输入标题触发草稿保存中态：静态 ri-time-line，无 .spin
    await wrapper.get('.title-input').setValue('纯净减噪验证任务')
    await wrapper.vm.$nextTick()
    expect(wrapper.find('.spin').exists()).toBe(false)
    expect(wrapper.find('.draft-state .ri-time-line').exists()).toBe(true)

    // Esc 关闭弹窗并保留草稿，卸载时清理草稿定时器与窗口监听
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await wrapper.vm.$nextTick()
    expect(ui.modal).toBeNull()
    clearTimeoutSpy.mockClear()
    wrapper.unmount()
    expect(clearTimeoutSpy).toHaveBeenCalled()
    expect(removeSpy).toHaveBeenCalledWith('wao-task-screenshot', expect.any(Function))

    // 重开后草稿恢复，Ctrl+Enter 提交中态同样为静态 ri-time-line，无 .spin
    ui.openNewTask()
    const wrapper2 = mount(NewTaskModal, {
      global: { stubs: { MarkdownEditor: true } },
    })
    await wrapper2.get('[role="dialog"]').trigger('keydown', { key: 'Enter', ctrlKey: true })
    await wrapper2.vm.$nextTick()
    expect(wrapper2.find('.btn-primary .ri-time-line').exists()).toBe(true)
    expect(wrapper2.find('.spin').exists()).toBe(false)

    resolvePut({ ...data.tasks[0]! })
    await flushPromises()
    expect(ui.modal).toBeNull()
    wrapper2.unmount()
  })
})
