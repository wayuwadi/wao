import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'

import TianrenAiSettingsDialog from '@/components/tianren/TianrenAiSettingsDialog.vue'
import ProjectMemoryPanel from '@/components/ai/ProjectMemoryPanel.vue'
import CodexBenefitsPanel from '@/components/ai/CodexBenefitsPanel.vue'
import AttendancePanel from '@/components/calendar/AttendancePanel.vue'
import PetCreatePanel from '@/components/capabilities/resources/PetCreatePanel.vue'
import { useSessionStore } from '@/stores/session'

const tianrenMocks = vi.hoisted(() => ({
  fetchTianrenAiSettings: vi.fn(),
  saveTianrenAiSettings: vi.fn(),
  fetchTianrenPreference: vi.fn(),
  saveTianrenPreference: vi.fn(),
}))

const memoryMocks = vi.hoisted(() => ({
  fetchProjectMemories: vi.fn(),
  fetchProjectMemoryCandidates: vi.fn(),
  publishProjectMemoryCandidate: vi.fn(),
  rejectProjectMemoryCandidate: vi.fn(),
  createProjectMemory: vi.fn(),
  updateProjectMemory: vi.fn(),
  deleteProjectMemory: vi.fn(),
}))

const codexPrefMocks = vi.hoisted(() => ({
  fetchPreference: vi.fn(),
  savePreference: vi.fn(),
}))

const attendanceMocks = vi.hoisted(() => ({
  fetchAttendance: vi.fn(),
  syncAttendance: vi.fn(),
  saveAttendanceConfig: vi.fn(),
  saveAttendanceDay: vi.fn(),
  clearAttendanceDay: vi.fn(),
}))

vi.mock('@/api/tianren', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/tianren')>()
  return {
    ...actual,
    ...tianrenMocks,
  }
})
vi.mock('@/api/codexModels', () => ({
  fetchCodexModels: vi.fn().mockResolvedValue({
    models: [{ id: 'gpt-6-astra', label: 'GPT-6 Astra', reasoningEfforts: ['medium', 'high'] }],
    stale: false,
    updatedAt: null,
    message: '',
  }),
}))
vi.mock('@/api/system', () => ({
  fetchWebhookEndpoints: vi.fn().mockResolvedValue([]),
  fetchFeishuChats: vi.fn().mockResolvedValue([]),
}))
vi.mock('@/api/projectMemories', () => memoryMocks)
vi.mock('@/api/favorites', () => codexPrefMocks)
vi.mock('@/api/attendance', () => attendanceMocks)
vi.mock('@/api/skills', () => ({
  fetchPublisher: vi.fn().mockResolvedValue({ handle: 'author', displayName: '作者' }),
  savePublisher: vi.fn(),
}))
vi.mock('@/api/pets', () => ({ createPet: vi.fn() }))
vi.mock('@/utils/petDrafts', () => ({
  readPetDraft: vi.fn().mockResolvedValue(undefined),
  writePetDraft: vi.fn().mockResolvedValue(undefined),
  clearPetDraft: vi.fn().mockResolvedValue(undefined),
}))
vi.mock('@/composables/toast', () => ({ toast: vi.fn() }))

const wrappers: VueWrapper[] = []

function setupSession(pinia: ReturnType<typeof createPinia>) {
  setActivePinia(pinia)
  useSessionStore(pinia).accept({
    accountId: 'acc-e63',
    member: { id: 'member-e63', name: '测试成员', initial: '测', color: '#4358d6', role: '' },
    identities: [],
    createdAt: '2026-12-31T00:00:00',
  })
}

describe('E63 二级业务面板与天人设置弹窗减噪收官与定时器修复', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    localStorage.clear()
    tianrenMocks.fetchTianrenAiSettings.mockResolvedValue({
      version: 1,
      autoImage: true,
      model: 'gpt-6-astra',
      reasoningEffort: 'medium',
      interpretationPrompt: '解读提示词',
      imagePrompt: '配图提示词',
      defaultInterpretationPrompt: '解读提示词',
      defaultImagePrompt: '配图提示词',
    })
    memoryMocks.fetchProjectMemories.mockResolvedValue([])
    memoryMocks.fetchProjectMemoryCandidates.mockResolvedValue([])
    memoryMocks.createProjectMemory.mockResolvedValue({
      id: 'pm-new',
      projectId: 'p1',
      category: 'context',
      title: '测试记忆',
      content: '已验证正文',
      evidenceLinks: [],
      updatedAt: '2026-12-31T20:00:00',
    })
    codexPrefMocks.fetchPreference.mockResolvedValue(
      JSON.stringify({ resetCards: 2, proExpiresOn: '2027-01-15' }),
    )
    attendanceMocks.fetchAttendance.mockResolvedValue({
      from: '2026-12-01',
      to: '2026-12-31',
      config: {
        enabled: true,
        username: 'member@example.com',
        vaultItemId: 'v1',
        status: 'OK',
        lastError: null,
        lastSyncedAt: '2026-12-31T18:00:00',
        historySyncedFrom: '2026-01-01',
        historyTargetFrom: '2026-01-01',
        historyComplete: true,
      },
      days: [],
      totalHours: 168.5,
      monthDailyAverageHours: 10.2,
      validDays: 16,
      weeks: [],
    })
  })

  afterEach(() => {
    while (wrappers.length) wrappers.pop()!.unmount()
    vi.useRealTimers()
    vi.restoreAllMocks()
    document.body.innerHTML = ''
  })

  it('TianrenAiSettingsDialog 支持 Esc 关闭并在卸载时清理 keydown 监听，且移除冗余说明', async () => {
    const pinia = createPinia()
    setupSession(pinia)
    const addSpy = vi.spyOn(window, 'addEventListener')
    const removeSpy = vi.spyOn(window, 'removeEventListener')

    const onClose = vi.fn()
    const wrapper = mount(TianrenAiSettingsDialog, {
      attachTo: document.body,
      props: { onClose } as Record<string, unknown>,
      global: { plugins: [pinia], stubs: { Teleport: true } },
    })
    wrappers.push(wrapper)
    await flushPromises()

    expect(wrapper.text()).not.toContain('把解读、配图和飞书通知，在这里一起安排')
    expect(wrapper.text()).not.toContain('文字保存后，图片继续在后台生成')
    expect(wrapper.text()).not.toContain('只影响之后的新解读，已有解读与配图保留')

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await flushPromises()
    expect(onClose).toHaveBeenCalledTimes(1)

    wrapper.unmount()
    wrappers.pop()

    expect(removeSpy.mock.calls.filter(([e]) => e === 'keydown').length).toBe(
      addSpy.mock.calls.filter(([e]) => e === 'keydown').length,
    )
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('ProjectMemoryPanel 在 onBeforeUnmount 中清理保存关闭定时器，且移除冗余副标题', async () => {
    vi.useFakeTimers()
    const setSpy = vi.spyOn(window, 'setTimeout')
    const clearSpy = vi.spyOn(window, 'clearTimeout')
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [{ path: '/:p(.*)*', component: { template: '<div />' } }],
    })
    await router.push('/projects/p1')
    await router.isReady()

    const wrapper = mount(ProjectMemoryPanel, {
      props: { projectId: 'p1' },
      global: { plugins: [router] },
    })
    wrappers.push(wrapper)
    await flushPromises()

    expect(wrapper.text()).not.toContain('只保存可复用、已验证的项目经验')

    await wrapper.get('.memory-toolbar .primary').trigger('click')
    expect(wrapper.text()).not.toContain('保存后由项目授权成员共享')
    await wrapper.get('.editor input').setValue('测试记忆')
    await wrapper.get('.editor textarea').setValue('已验证正文')
    setSpy.mockClear()
    clearSpy.mockClear()
    await wrapper.get('.editor footer .primary').trigger('click')
    await flushPromises()

    const closeTimerCallIndex = setSpy.mock.calls.findIndex(([, delay]) => delay === 350)
    expect(closeTimerCallIndex).toBeGreaterThanOrEqual(0)
    const scheduledHandle = setSpy.mock.results[closeTimerCallIndex]?.value

    wrapper.unmount()
    wrappers.pop()

    expect(clearSpy).toHaveBeenCalledWith(scheduledHandle)
  })

  it('CodexBenefitsPanel、AttendancePanel 与 PetCreatePanel 去冗余文案且保留核心业务能力', async () => {
    const pinia = createPinia()
    setupSession(pinia)
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/', component: { template: '<div />' } },
        { path: '/capabilities', component: { template: '<div />' } },
      ],
    })
    await router.push('/')
    await router.isReady()

    const benefits = mount(CodexBenefitsPanel, {
      props: { neutral: true },
      global: { plugins: [pinia] },
    })
    wrappers.push(benefits)
    await flushPromises()
    expect(benefits.text()).not.toContain('让额度变成成果')
    await benefits.get('[aria-label="编辑 Codex 权益"]').trigger('click')
    expect(benefits.text()).not.toContain('手动记录；使用重置卡或续费后可修改')

    const attendance = mount(AttendancePanel, {
      props: { active: true, from: '2026-12-01', to: '2026-12-31', selectedDate: null },
      global: { plugins: [pinia, router] },
    })
    wrappers.push(attendance)
    await flushPromises()
    expect(attendance.text()).toContain('168.50')
    await attendance.get('.attendance-actions button').trigger('click')
    await flushPromises()
    expect(attendance.text()).not.toContain('密码留在密码本，考勤页只读取账号并引用密码条目')
    expect(attendance.text()).not.toContain('WAO 会加密缓存 Moka 会话')

    const pet = mount(PetCreatePanel, {
      global: { plugins: [pinia, router] },
    })
    wrappers.push(pet)
    await flushPromises()
    expect(pet.text()).not.toContain('已有宠物包可以直接导入')
    expect(pet.text()).not.toContain('保留所有权利不等于拥有他人素材的分享权')
  })

  it('源码门禁：5 个改造组件 0 backdrop-filter、0 will-change、0 无限循环动画，且保留 E38 守卫', () => {
    const files = [
      '../../tianren/TianrenAiSettingsDialog.vue',
      '../ProjectMemoryPanel.vue',
      '../CodexBenefitsPanel.vue',
      '../../calendar/AttendancePanel.vue',
      '../../capabilities/resources/PetCreatePanel.vue',
    ].map((rel) => ({
      rel,
      src: readFileSync(resolve(__dirname, rel), 'utf8'),
    }))

    for (const { rel, src } of files) {
      expect(src, `${rel} 不得使用 backdrop-filter`).not.toMatch(/backdrop-filter\s*:/i)
      expect(src, `${rel} 不得使用 will-change`).not.toMatch(/will-change\s*:/i)
      expect(src, `${rel} 不得使用无限循环动画`).not.toMatch(/animation\s*:[^;]*infinite/i)
      expect(src, `${rel} 不得使用大面积彩色渐变`).not.toMatch(/linear-gradient\s*\(/i)
    }

    const codexSrc = files.find((f) => f.rel.includes('CodexBenefitsPanel'))!.src
    expect(codexSrc).toContain('onWindowBlur')
    expect(codexSrc).toContain('onWindowFocus')
    expect(codexSrc).toContain('visibilitychange')
    expect(codexSrc).toContain('createVisibilityPoller')

    const memorySrc = files.find((f) => f.rel.includes('ProjectMemoryPanel'))!.src
    expect(memorySrc).toContain('onBeforeUnmount')
    expect(memorySrc).toContain('clearTimeout')

    const tianrenSrc = files.find((f) => f.rel.includes('TianrenAiSettingsDialog'))!.src
    expect(tianrenSrc).toContain("window.addEventListener('keydown', onKeydown)")
    expect(tianrenSrc).toContain("window.removeEventListener('keydown', onKeydown)")
  })
})
